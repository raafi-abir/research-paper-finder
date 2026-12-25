import { redirect } from "next/navigation";
import { getAppUrl, getSupabaseConfigStatus } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isEmailVerified, sanitizeReturnTo } from "./validation";
import { createLogger } from "@/lib/logger";

const authLogger = createLogger("auth.server");

export interface VerifiedAuthUser {
  id: string;
  email: string;
  emailVerified: true;
  fullName: string | null;
}

export interface UnverifiedAuthUser {
  id: string;
  email: string | null;
  emailVerified: false;
  fullName: string | null;
}

export type AuthUserResult =
  | { status: "authenticated"; user: VerifiedAuthUser }
  | { status: "unverified"; user: UnverifiedAuthUser }
  | { status: "unauthenticated" }
  | { status: "unconfigured" }
  | { status: "error" };

export interface AuthClientLike {
  auth: {
    getUser: () => Promise<{
      data: {
        user: {
          id: string;
          email?: string | null;
          email_confirmed_at?: string | null;
          confirmed_at?: string | null;
          user_metadata?: Record<string, unknown> | null;
        } | null;
      };
      error: { message: string; status?: number } | null;
    }>;
  };
}

function extractFullName(metadata: Record<string, unknown> | null | undefined): string | null {
  if (!metadata) return null;
  const candidate = metadata.full_name ?? metadata.name;
  return typeof candidate === "string" && candidate.trim() ? candidate.trim() : null;
}

/**
 * Verifies the current Supabase Auth session server-side using getUser().
 * Never trusts client-supplied user IDs, emails, or unverified cookie payloads.
 */
export async function getAuthUserResult(
  clientOverride?: AuthClientLike
): Promise<AuthUserResult> {
  if (!clientOverride) {
    const config = getSupabaseConfigStatus();
    if (!config.configured) {
      return { status: "unconfigured" };
    }
  }

  try {
    const client = clientOverride ?? (await createSupabaseServerClient());
    const {
      data: { user },
      error,
    } = await client.auth.getUser();

    if (error) {
      const msg = error.message.toLowerCase();
      if (msg.includes("auth session missing") || msg.includes("session_not_found")) {
        return { status: "unauthenticated" };
      }
      authLogger.warn("Server auth verification failed", { status: error.status });
      return { status: "error" };
    }

    if (!user || !user.id) {
      return { status: "unauthenticated" };
    }

    const fullName = extractFullName(user.user_metadata);

    if (!isEmailVerified(user)) {
      return {
        status: "unverified",
        user: {
          id: user.id,
          email: user.email ?? null,
          emailVerified: false,
          fullName,
        },
      };
    }

    if (!user.email) {
      return { status: "unverified", user: { id: user.id, email: null, emailVerified: false, fullName } };
    }

    return {
      status: "authenticated",
      user: {
        id: user.id,
        email: user.email,
        emailVerified: true,
        fullName,
      },
    };
  } catch {
    authLogger.error("Unexpected server auth helper failure");
    return { status: "error" };
  }
}

export async function getAuthenticatedUser(
  clientOverride?: AuthClientLike
): Promise<VerifiedAuthUser | null> {
  const result = await getAuthUserResult(clientOverride);
  return result.status === "authenticated" ? result.user : null;
}

/**
 * Enforces verified authentication inside Server Components.
 * Redirects unverified users to /verify-email and unauthenticated/unconfigured
 * users to /login with a validated return URL.
 */
export async function requireAuthenticatedUser(
  returnTo = "/dashboard"
): Promise<VerifiedAuthUser> {
  const result = await getAuthUserResult();

  if (result.status === "authenticated") {
    return result.user;
  }

  if (result.status === "unverified") {
    redirect("/verify-email");
  }

  const safeNext = sanitizeReturnTo(returnTo, "/dashboard");
  const params = new URLSearchParams();
  params.set("next", safeNext);
  if (result.status === "unconfigured") {
    params.set("error", "auth_unconfigured");
  } else if (result.status === "error") {
    params.set("error", "session_error");
  }
  redirect(`/login?${params.toString()}`);
}

export type ApiAuthResult =
  | { ok: true; user: VerifiedAuthUser }
  | { ok: false; status: 401 | 403 | 503; error: string };

/**
 * Reusable server-side authentication guard prepared for P0-4 API route hardening.
 * Not yet wired into existing API routes (deferred to P0-4).
 */
export async function requireApiAuth(
  clientOverride?: AuthClientLike
): Promise<ApiAuthResult> {
  const result = await getAuthUserResult(clientOverride);

  if (result.status === "authenticated") {
    return { ok: true, user: result.user };
  }
  if (result.status === "unverified") {
    return {
      ok: false,
      status: 403,
      error: "Email verification required before accessing this resource.",
    };
  }
  if (result.status === "unconfigured") {
    return {
      ok: false,
      status: 503,
      error: "Authentication service is not configured.",
    };
  }
  return {
    ok: false,
    status: 401,
    error: "Authentication required.",
  };
}

/**
 * Builds an absolute redirect URL for email verification or password recovery links.
 */
export function getAuthRedirectUrl(path: string, requestOrigin?: string): string {
  const safePath = path.startsWith("/") ? path : `/${path}`;
  const base = (requestOrigin || getAppUrl()).replace(/\/$/, "");
  return `${base}${safePath}`;
}
