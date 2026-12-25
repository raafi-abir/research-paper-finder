// lib/auth/__tests__/auth.test.ts
import {
  getDatabaseUrl,
  getSupabaseConfigStatus,
  getSupabasePublicConfig,
  isSupabaseAuthConfigured,
  resetEnvCacheForTests,
} from "../../env";
import {
  ForgotPasswordSchema,
  isEmailVerified,
  LoginSchema,
  mapAuthErrorMessage,
  ResetPasswordSchema,
  sanitizeReturnTo,
  SignupSchema,
} from "../validation";
import { evaluateRouteAccess } from "../routePolicy";
import {
  getAuthenticatedUser,
  getAuthRedirectUrl,
  getAuthUserResult,
  requireApiAuth,
  type AuthClientLike,
} from "../server";
import {
  buildSafeRelativeCallbackLocation,
  resolveCallbackLocation,
  resolveSafePublicOrigin,
} from "../redirect";

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Assertion Failed: ${message}`);
  }
}

async function withEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => T | Promise<T>
): Promise<T> {
  const previous: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    previous[key] = process.env[key];
    if (overrides[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = overrides[key];
    }
  }
  resetEnvCacheForTests();
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(overrides)) {
      if (previous[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
    resetEnvCacheForTests();
  }
}

function makeMockClient(
  response: Awaited<ReturnType<AuthClientLike["auth"]["getUser"]>>
): AuthClientLike {
  return {
    auth: {
      getUser: async () => response,
    },
  };
}

async function runTests() {
  console.log("▶ Running P0-3 Supabase Auth Tests...");

  // 1. Environment configuration tests
  console.log("  Testing Supabase public env configuration...");
  await withEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: undefined,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: undefined,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: undefined,
    },
    () => {
      assert(!isSupabaseAuthConfigured(), "Unset Supabase vars report unconfigured");
      const status = getSupabaseConfigStatus();
      assert(!status.configured && status.missing.length === 2, "Reports both missing keys");
      let threw = false;
      try {
        getSupabasePublicConfig();
      } catch (err) {
        threw = true;
        const msg = err instanceof Error ? err.message : String(err);
        assert(msg.includes("NEXT_PUBLIC_SUPABASE_URL"), "Error names missing URL var");
      }
      assert(threw, "getSupabasePublicConfig throws when env vars are missing");
    }
  );

  await withEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co/",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "legacy_anon_synthetic",
    },
    () => {
      const cfg = getSupabasePublicConfig();
      assert(cfg.url === "https://example.supabase.co", "Trailing slash trimmed from URL");
      assert(
        cfg.anonKey === "sb_publishable_synthetic",
        "Publishable key takes precedence over legacy anon key"
      );
    }
  );

  await withEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: undefined,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "legacy_anon_synthetic",
    },
    () => {
      const cfg = getSupabasePublicConfig();
      assert(cfg.anonKey === "legacy_anon_synthetic", "Falls back cleanly to legacy anon key");
    }
  );

  await withEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: "javascript:alert('SUPER_SECRET_VALUE')",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "synthetic_key_value",
      DATABASE_URL: "postgresql://synthetic:synthetic@127.0.0.1:5432/paperscout",
    },
    () => {
      const status = getSupabaseConfigStatus();
      assert(!status.configured, "Invalid scheme rejected");
      if (status.configured) {
        throw new Error("Assertion Failed: Expected unconfigured status for invalid URL scheme");
      }
      assert(Boolean(status.error), "Invalid scheme reports an error message");
      assert(
        !(status.error ?? "").includes("SUPER_SECRET_VALUE"),
        "Invalid URL error never leaks input value"
      );
      assert(
        getDatabaseUrl() === "postgresql://synthetic:synthetic@127.0.0.1:5432/paperscout",
        "Existing DATABASE_URL validation remains unaffected"
      );
    }
  );

  // 2. Validation schemas (signup, login, forgot/reset password)
  console.log("  Testing auth form validation schemas...");
  assert(
    SignupSchema.safeParse({
      name: "Ada Lovelace",
      email: "ADA@University.EDU",
      password: "Password123",
    }).success,
    "Valid signup input passes"
  );
  const normalizedSignup = SignupSchema.parse({
    name: "  Ada Lovelace  ",
    email: "  ADA@University.EDU ",
    password: "Password123",
  });
  assert(normalizedSignup.email === "ada@university.edu", "Signup email normalized lowercase");
  assert(normalizedSignup.name === "Ada Lovelace", "Signup name trimmed");
  assert(
    !SignupSchema.safeParse({ name: "A", email: "bad", password: "short" }).success,
    "Invalid signup input rejected"
  );
  assert(
    !SignupSchema.safeParse({
      name: "Ada",
      email: "ada@example.com",
      password: "onlyletters",
    }).success,
    "Password without numbers rejected"
  );

  assert(
    LoginSchema.safeParse({ email: "ada@example.com", password: "x" }).success,
    "Valid login input passes"
  );
  assert(
    !LoginSchema.safeParse({ email: "not-an-email", password: "secret" }).success,
    "Invalid login email rejected"
  );
  assert(
    !LoginSchema.safeParse({ email: "ada@example.com", password: "" }).success,
    "Empty login password rejected"
  );

  assert(
    ForgotPasswordSchema.safeParse({ email: "ada@example.com" }).success,
    "Valid forgot-password email passes"
  );
  assert(
    !ForgotPasswordSchema.safeParse({ email: "" }).success,
    "Empty forgot-password email rejected"
  );

  assert(
    ResetPasswordSchema.safeParse({
      password: "NewPassword1",
      confirmPassword: "NewPassword1",
    }).success,
    "Matching strong reset passwords pass"
  );
  assert(
    !ResetPasswordSchema.safeParse({
      password: "NewPassword1",
      confirmPassword: "DifferentPassword2",
    }).success,
    "Mismatched reset passwords rejected"
  );

  // 3. Open-redirect protection
  console.log("  Testing sanitizeReturnTo open-redirect protection...");
  assert(sanitizeReturnTo("/dashboard") === "/dashboard", "Allows /dashboard");
  assert(
    sanitizeReturnTo("/dashboard?sort=recent&interest=smart-grid") ===
      "/dashboard?sort=recent&interest=smart-grid",
    "Allows safe query params on /dashboard"
  );
  assert(sanitizeReturnTo("/profile") === "/profile", "Allows /profile");
  assert(sanitizeReturnTo("//evil.com") === "/dashboard", "Blocks protocol-relative URL");
  assert(sanitizeReturnTo("https://evil.com/phish") === "/dashboard", "Blocks external URL");
  assert(sanitizeReturnTo("/\\evil.com") === "/dashboard", "Blocks backslash URL");
  assert(sanitizeReturnTo("/%2f%2fevil.com") === "/dashboard", "Blocks encoded // URL");
  assert(sanitizeReturnTo("javascript:alert(1)") === "/dashboard", "Blocks javascript: URI");
  assert(sanitizeReturnTo("/login") === "/dashboard", "Prevents /login redirect loop");
  assert(sanitizeReturnTo("/signup") === "/dashboard", "Prevents /signup redirect loop");
  assert(sanitizeReturnTo("/auth/callback?code=abc") === "/dashboard", "Prevents /auth/ loop");
  assert(sanitizeReturnTo("/api/profile") === "/dashboard", "Prevents /api/ redirect");

  // 4. Email verification & error mapping
  console.log("  Testing email verification checks & error mapping...");
  assert(!isEmailVerified(null), "Null user is not verified");
  assert(!isEmailVerified({ email_confirmed_at: null }), "Unconfirmed user is not verified");
  assert(
    isEmailVerified({ email_confirmed_at: "2026-12-25T00:00:00Z" }),
    "Confirmed user is verified"
  );
  const dupSignupMsg = mapAuthErrorMessage(
    { message: "User already registered" },
    "signup"
  );
  assert(
    dupSignupMsg.toLowerCase().includes("if this email"),
    "Duplicate signup error avoids account enumeration"
  );
  const loginErr = mapAuthErrorMessage(
    { message: "Invalid login credentials with internal detail 12345" },
    "login"
  );
  assert(!loginErr.includes("12345"), "Login error never leaks raw provider details");
  assert(
    mapAuthErrorMessage({ message: "anything" }, "recovery").includes("If an account exists"),
    "Recovery message is non-enumerating"
  );

  // 5. Server-side auth helpers (verified, unverified, missing, invalid, unconfigured)
  console.log("  Testing server-side auth helpers...");
  await withEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: undefined,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: undefined,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: undefined,
    },
    async () => {
      const res = await getAuthUserResult();
      assert(res.status === "unconfigured", "Reports unconfigured when env vars unset");
      const apiRes = await requireApiAuth();
      assert(!apiRes.ok && apiRes.status === 503, "requireApiAuth returns 503 when unconfigured");
    }
  );

  const verifiedRes = await getAuthUserResult(
    makeMockClient({
      data: {
        user: {
          id: "auth-uuid-1",
          email: "researcher@example.edu",
          email_confirmed_at: "2026-12-25T00:00:00Z",
          user_metadata: { full_name: "Ada Lovelace" },
        },
      },
      error: null,
    })
  );
  assert(verifiedRes.status === "authenticated", "Verified user authenticated");
  if (verifiedRes.status === "authenticated") {
    assert(verifiedRes.user.fullName === "Ada Lovelace", "Extracts fullName metadata");
    assert(verifiedRes.user.email === "researcher@example.edu", "Extracts verified email");
  }

  const unverifiedClient = makeMockClient({
    data: {
      user: {
        id: "auth-uuid-2",
        email: "pending@example.edu",
        email_confirmed_at: null,
      },
    },
    error: null,
  });
  const unverifiedRes = await getAuthUserResult(unverifiedClient);
  assert(unverifiedRes.status === "unverified", "Unverified user flagged unverified");
  assert(
    (await getAuthenticatedUser(unverifiedClient)) === null,
    "getAuthenticatedUser returns null for unverified user"
  );
  const unverifiedApi = await requireApiAuth(unverifiedClient);
  assert(!unverifiedApi.ok && unverifiedApi.status === 403, "requireApiAuth returns 403 for unverified");

  const missingSessionClient = makeMockClient({
    data: { user: null },
    error: { message: "Auth session missing!", status: 400 },
  });
  assert(
    (await getAuthUserResult(missingSessionClient)).status === "unauthenticated",
    "Missing session treated as unauthenticated"
  );
  const missingApi = await requireApiAuth(missingSessionClient);
  assert(!missingApi.ok && missingApi.status === 401, "requireApiAuth returns 401 when missing session");

  const invalidSessionClient = makeMockClient({
    data: { user: null },
    error: { message: "JWT expired", status: 401 },
  });
  assert(
    (await getAuthUserResult(invalidSessionClient)).status === "error",
    "Invalid/expired JWT treated as error (fail-closed)"
  );
  const invalidApi = await requireApiAuth(invalidSessionClient);
  assert(!invalidApi.ok && invalidApi.status === 401, "requireApiAuth returns 401 for invalid JWT");

  // 6. Protected route policy matrix
  console.log("  Testing route access policy...");
  assert(
    evaluateRouteAccess({ pathname: "/dashboard", authStatus: "unauthenticated" }).action === "redirect",
    "Unauthenticated /dashboard redirects"
  );
  const unauthProfile = evaluateRouteAccess({
    pathname: "/profile",
    search: "?step=2",
    authStatus: "unauthenticated",
  });
  assert(
    unauthProfile.action === "redirect" &&
      unauthProfile.destination === "/login?next=%2Fprofile%3Fstep%3D2",
    "Unauthenticated /profile preserves safe return URL"
  );
  const unverifiedDash = evaluateRouteAccess({
    pathname: "/dashboard",
    authStatus: "unverified",
  });
  assert(
    unverifiedDash.action === "redirect" && unverifiedDash.destination === "/verify-email",
    "Unverified /dashboard redirects to /verify-email"
  );
  const unconfigDash = evaluateRouteAccess({
    pathname: "/dashboard",
    authStatus: "unconfigured",
  });
  assert(
    unconfigDash.action === "redirect" &&
      unconfigDash.destination.includes("error=auth_unconfigured"),
    "Unconfigured /dashboard fails closed to login with auth_unconfigured"
  );
  assert(
    evaluateRouteAccess({ pathname: "/dashboard", authStatus: "authenticated" }).action === "allow",
    "Authenticated /dashboard allowed"
  );
  assert(
    evaluateRouteAccess({ pathname: "/profile", authStatus: "authenticated" }).action === "allow",
    "Authenticated /profile allowed"
  );
  const authOnLogin = evaluateRouteAccess({
    pathname: "/login",
    search: "?next=%2Fprofile",
    authStatus: "authenticated",
  });
  assert(
    authOnLogin.action === "redirect" && authOnLogin.destination === "/profile",
    "Authenticated /login redirects to safe next destination"
  );
  const authOnLoginEvil = evaluateRouteAccess({
    pathname: "/login",
    search: "?next=https://evil.com",
    authStatus: "authenticated",
  });
  assert(
    authOnLoginEvil.action === "redirect" && authOnLoginEvil.destination === "/dashboard",
    "Authenticated /login neutralizes open-redirect next param"
  );
  assert(
    evaluateRouteAccess({ pathname: "/", authStatus: "unauthenticated" }).action === "allow",
    "Public landing page stays accessible"
  );
  assert(
    evaluateRouteAccess({ pathname: "/auth/callback", authStatus: "unauthenticated" }).action === "allow",
    "Auth callback stays accessible"
  );
  assert(
    evaluateRouteAccess({ pathname: "/api/profile", authStatus: "unauthenticated" }).action === "allow",
    "API routes left to P0-4"
  );
  assert(
    evaluateRouteAccess({ pathname: "/verify-email", authStatus: "authenticated" }).action === "redirect",
    "Verified user on /verify-email redirected to /dashboard"
  );

  // 7. Redirect URL builder
  assert(
    getAuthRedirectUrl("/auth/callback?next=/reset-password", "http://localhost:3000/") ===
      "http://localhost:3000/auth/callback?next=/reset-password",
    "Auth redirect URL normalizes trailing slash"
  );

  // 8. P0-3.1 callback redirect-origin & relative redirect regression tests
  console.log("  Testing P0-3.1 callback redirect-origin safety...");
  const PUBLIC_DEV_HOST = "ais-dev-frzqj774fyd4a6yamzr5ia-914900698613.asia-southeast1.run.app";

  // (1) 0.0.0.0:3000 request URL with valid trusted forwarded public host
  const fwdOrigin = resolveSafePublicOrigin({
    requestUrl: "http://0.0.0.0:3000/auth/callback?code=abc",
    forwardedHost: PUBLIC_DEV_HOST,
    forwardedProto: "https",
    host: "0.0.0.0:3000",
    appUrl: `https://${PUBLIC_DEV_HOST}`,
    isProduction: true,
  });
  assert(
    fwdOrigin === `https://${PUBLIC_DEV_HOST}`,
    "0.0.0.0 request URL resolves to trusted forwarded public host"
  );
  assert(
    fwdOrigin !== null && !fwdOrigin.includes("0.0.0.0"),
    "Resolved origin never contains 0.0.0.0"
  );

  // (2) Forwarded HTTPS protocol handling (production rejects http downgrade)
  const httpDowngrade = resolveSafePublicOrigin({
    requestUrl: "http://0.0.0.0:3000/auth/callback",
    forwardedHost: PUBLIC_DEV_HOST,
    forwardedProto: "http",
    appUrl: `https://${PUBLIC_DEV_HOST}`,
    isProduction: true,
  });
  assert(
    httpDowngrade === `https://${PUBLIC_DEV_HOST}`,
    "Production refuses http downgrade and enforces HTTPS origin"
  );

  // (3) Normal localhost development
  const localOrigin = resolveSafePublicOrigin({
    requestUrl: "http://localhost:3000/auth/callback",
    host: "localhost:3000",
    isProduction: false,
  });
  assert(localOrigin === "http://localhost:3000", "Localhost allowed in non-production");
  const localBlockedInProd = resolveSafePublicOrigin({
    requestUrl: "http://localhost:3000/auth/callback",
    host: "localhost:3000",
    isProduction: true,
  });
  assert(localBlockedInProd === null, "Localhost blocked in production");

  // (4) Valid configured NEXT_PUBLIC_APP_URL fallback
  const fallbackOrigin = resolveSafePublicOrigin({
    requestUrl: "http://0.0.0.0:3000/auth/callback",
    host: "0.0.0.0:3000",
    appUrl: "https://paperscout.app/",
    isProduction: true,
  });
  assert(
    fallbackOrigin === "https://paperscout.app",
    "Valid NEXT_PUBLIC_APP_URL used as fallback when request host is 0.0.0.0"
  );

  // (5) Invalid forwarded hostname
  const invalidFwdHost = resolveSafePublicOrigin({
    requestUrl: "http://0.0.0.0:3000/auth/callback",
    forwardedHost: "evil.com/phish@trusted.com",
    forwardedProto: "https",
    appUrl: `https://${PUBLIC_DEV_HOST}`,
    isProduction: true,
  });
  assert(
    invalidFwdHost === `https://${PUBLIC_DEV_HOST}`,
    "Invalid forwarded hostname rejected in favor of configured origin"
  );

  // (6) Malicious external Host header
  const maliciousHost = resolveSafePublicOrigin({
    requestUrl: "http://0.0.0.0:3000/auth/callback",
    host: "attacker.example.com",
    appUrl: `https://${PUBLIC_DEV_HOST}`,
    isProduction: true,
  });
  assert(
    maliciousHost === `https://${PUBLIC_DEV_HOST}`,
    "Malicious external Host header rejected"
  );
  const untrustedHostNoFallback = resolveSafePublicOrigin({
    requestUrl: "http://0.0.0.0:3000/auth/callback",
    forwardedHost: "attacker.example.com",
    forwardedProto: "https",
    isProduction: true,
  });
  assert(
    untrustedHostNoFallback === null,
    "Untrusted forwarded host without allowlist/appUrl returns null"
  );

  // (7) Malformed forwarded protocol
  const malformedProto = resolveSafePublicOrigin({
    requestUrl: "http://0.0.0.0:3000/auth/callback",
    forwardedHost: PUBLIC_DEV_HOST,
    forwardedProto: "javascript\r\nX-Injected: 1",
    appUrl: `https://${PUBLIC_DEV_HOST}`,
    isProduction: true,
  });
  assert(
    malformedProto === `https://${PUBLIC_DEV_HOST}`,
    "Malformed forwarded protocol rejected"
  );

  // (8) Missing origin information (never emits 0.0.0.0)
  const missingOrigin = resolveSafePublicOrigin({
    requestUrl: "http://0.0.0.0:3000/auth/callback",
    isProduction: true,
  });
  assert(missingOrigin === null, "Missing origin with 0.0.0.0 returns null");
  const missingFallbackLocation = resolveCallbackLocation("/login?error=verification_failed", {
    absoluteOrigin: {
      requestUrl: "http://0.0.0.0:3000/auth/callback",
      isProduction: true,
    },
  });
  assert(
    missingFallbackLocation === "/login?error=verification_failed" &&
      !missingFallbackLocation.includes("0.0.0.0"),
    "Missing origin falls back to safe relative location without 0.0.0.0"
  );

  // (9) Email verification error redirect
  const verifyErrLoc = resolveCallbackLocation("/login?error=verification_failed");
  assert(
    verifyErrLoc === "/login?error=verification_failed" && !verifyErrLoc.includes("0.0.0.0"),
    "Email verification error redirect is clean relative path without 0.0.0.0"
  );

  // (10) Password recovery error redirect
  const recoveryErrLoc = resolveCallbackLocation("/reset-password?error=invalid_link");
  assert(
    recoveryErrLoc === "/reset-password?error=invalid_link" && !recoveryErrLoc.includes("0.0.0.0"),
    "Password recovery error redirect is clean relative path without 0.0.0.0"
  );

  // (11) Existing safe next parameter behavior
  const safeNextLoc = resolveCallbackLocation(sanitizeReturnTo("/dashboard?tab=saved", "/dashboard"));
  assert(
    safeNextLoc === "/dashboard?tab=saved",
    "Safe next parameter preserved on callback redirect"
  );
  const safeNextAbsolute = resolveCallbackLocation(sanitizeReturnTo("/profile", "/dashboard"), {
    absoluteOrigin: {
      requestUrl: "http://0.0.0.0:3000/auth/callback",
      forwardedHost: PUBLIC_DEV_HOST,
      forwardedProto: "https",
      allowedHosts: [PUBLIC_DEV_HOST],
      isProduction: true,
    },
  });
  assert(
    safeNextAbsolute === `https://${PUBLIC_DEV_HOST}/profile` &&
      !safeNextAbsolute.includes("0.0.0.0"),
    "Allowlisted forwarded host produces correct absolute HTTPS callback redirect"
  );

  // (12) External redirect attempts
  assert(
    buildSafeRelativeCallbackLocation("https://evil.com/phish") === "/login?error=verification_failed",
    "Blocks absolute external URL in callback redirect"
  );
  assert(
    buildSafeRelativeCallbackLocation("//evil.com/phish") === "/login?error=verification_failed",
    "Blocks protocol-relative URL in callback redirect"
  );
  assert(
    buildSafeRelativeCallbackLocation("/\\evil.com") === "/login?error=verification_failed",
    "Blocks backslash URL in callback redirect"
  );
  assert(
    resolveCallbackLocation(sanitizeReturnTo("https://evil.com/phish", "/dashboard")) === "/dashboard",
    "sanitizeReturnTo neutralizes external next parameter to /dashboard"
  );

  console.log("✔ All P0-3 Supabase Auth unit tests passed successfully!\n");
}

runTests().catch((err) => {
  console.error("Supabase Auth Unit Tests Failed:", err);
  process.exit(1);
});
