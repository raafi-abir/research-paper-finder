// lib/auth/__tests__/apiGuards.test.ts
import { z } from "zod";
import { NextRequest } from "next/server";
import {
  parseJsonBody,
  requireAuthenticatedApiRequest,
  requireAuthenticatedMappedUser,
  requireMappedPrismaUser,
  ResourceIdSchema,
  validateSameOrigin,
} from "../apiGuards";
import { ProfileUpdateSchema } from "../../validations";
import {
  discoverPapersForUser,
  MAX_RESULTS_PER_INTEREST,
  MIN_RESULTS_PER_INTEREST,
} from "../../services/discoveryService";
import { resetEnvCacheForTests } from "../../env";
import type { AuthClientLike, VerifiedAuthUser } from "../server";

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Assertion Failed: ${message}`);
  }
}

async function withEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => T | Promise<T>
): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    prev[key] = process.env[key];
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  resetEnvCacheForTests();
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(overrides)) {
      if (prev[key] === undefined) delete process.env[key];
      else process.env[key] = prev[key];
    }
    resetEnvCacheForTests();
  }
}

function makeMockAuthClient(
  response: Awaited<ReturnType<AuthClientLike["auth"]["getUser"]>>
): AuthClientLike {
  return {
    auth: {
      getUser: async () => response,
    },
  };
}

const VERIFIED_USER: VerifiedAuthUser = {
  id: "supabase-auth-uuid-1234",
  email: "verified@example.edu",
  emailVerified: true,
  fullName: "Ada Lovelace",
};

async function runTests() {
  console.log("▶ Running P0-4.2 API Security Containment Tests...");

  // 1. Authentication semantics
  console.log("  Testing authenticated API access guard...");
  await withEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: undefined,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: undefined,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: undefined,
    },
    async () => {
      const res = await requireAuthenticatedApiRequest();
      assert(!res.ok && res.response.status === 503, "Unconfigured auth returns 503");
    }
  );

  const missingSession = await requireAuthenticatedApiRequest(
    makeMockAuthClient({
      data: { user: null },
      error: { message: "Auth session missing!", status: 400 },
    })
  );
  assert(!missingSession.ok && missingSession.response.status === 401, "Missing session returns 401");

  const invalidJwt = await requireAuthenticatedApiRequest(
    makeMockAuthClient({
      data: { user: null },
      error: { message: "JWT expired", status: 401 },
    })
  );
  assert(!invalidJwt.ok && invalidJwt.response.status === 401, "Invalid/expired JWT returns 401");

  const unverified = await requireAuthenticatedApiRequest(
    makeMockAuthClient({
      data: {
        user: {
          id: "u-unverified",
          email: "pending@example.edu",
          email_confirmed_at: null,
        },
      },
      error: null,
    })
  );
  assert(!unverified.ok && unverified.response.status === 403, "Unverified user returns 403");

  const verifiedClient = makeMockAuthClient({
    data: {
      user: {
        id: VERIFIED_USER.id,
        email: VERIFIED_USER.email,
        email_confirmed_at: "2026-12-25T00:00:00Z",
        user_metadata: { full_name: VERIFIED_USER.fullName },
      },
    },
    error: null,
  });
  const okAuth = await requireAuthenticatedApiRequest(verifiedClient);
  assert(okAuth.ok && okAuth.user.id === VERIFIED_USER.id, "Verified session passes auth guard");

  // 2. Fail-closed Prisma identity mapping guard
  console.log("  Testing fail-closed Prisma identity mapping guard...");
  const unmappedDefault = await requireMappedPrismaUser(VERIFIED_USER);
  assert(!unmappedDefault.ok, "Default resolver fails closed when authUserId column does not exist");
  if (!unmappedDefault.ok) {
    assert(unmappedDefault.response.status === 409, "Unmapped user receives HTTP 409");
    const body = await unmappedDefault.response.json();
    assert(
      body.code === "IDENTITY_MAPPING_UNAVAILABLE",
      "Returns structured IDENTITY_MAPPING_UNAVAILABLE code"
    );
  }

  const combinedUnmapped = await requireAuthenticatedMappedUser({ authClient: verifiedClient });
  assert(!combinedUnmapped.ok && combinedUnmapped.response.status === 409, "Combined guard returns 409");

  const mismatchedMapping = await requireMappedPrismaUser(VERIFIED_USER, {
    resolver: async () => ({
      id: "prisma-uuid-other",
      authUserId: "different-supabase-uuid",
      email: VERIFIED_USER.email,
      name: "Other User",
    }),
  });
  assert(
    !mismatchedMapping.ok && mismatchedMapping.response.status === 409,
    "Mismatched authUserId mapping rejected with 409"
  );

  const dbFailureMapping = await requireMappedPrismaUser(VERIFIED_USER, {
    resolver: async () => {
      throw new Error("Connection refused postgres://secret@internal");
    },
  });
  assert(!dbFailureMapping.ok, "Mapping lookup DB error fails closed");
  if (!dbFailureMapping.ok) {
    assert(dbFailureMapping.response.status === 503, "DB mapping failure returns 503");
    const body = await dbFailureMapping.response.json();
    assert(
      !JSON.stringify(body).includes("postgres://secret"),
      "DB mapping error never leaks connection details"
    );
  }

  const validMapping = await requireMappedPrismaUser(VERIFIED_USER, {
    resolver: async (authUser) => ({
      id: "prisma-uuid-123",
      authUserId: authUser.id,
      email: authUser.email,
      name: "Ada Lovelace",
    }),
  });
  assert(
    validMapping.ok && validMapping.prismaUser.id === "prisma-uuid-123",
    "Verified matching mapping succeeds"
  );

  // 3. CSRF same-origin validation
  console.log("  Testing CSRF same-origin validation...");
  const PUBLIC_HOST = "ais-dev-frzqj774fyd4a6yamzr5ia-914900698613.asia-southeast1.run.app";

  const sameOriginReq = new NextRequest("http://0.0.0.0:3000/api/profile", {
    method: "POST",
    headers: {
      Origin: `https://${PUBLIC_HOST}`,
      "X-Forwarded-Host": PUBLIC_HOST,
      "X-Forwarded-Proto": "https",
      "Sec-Fetch-Site": "same-origin",
    },
  });
  const sameOriginOk = validateSameOrigin(sameOriginReq, {
    appUrl: `https://${PUBLIC_HOST}`,
    isProduction: true,
  });
  assert(sameOriginOk.ok && sameOriginOk.reason === "matched", "Trusted same-origin POST allowed");

  const mismatchedOriginReq = new NextRequest("http://0.0.0.0:3000/api/profile", {
    method: "POST",
    headers: {
      Origin: "https://attacker.example.com",
      "X-Forwarded-Host": PUBLIC_HOST,
      "X-Forwarded-Proto": "https",
    },
  });
  const mismatchedOrigin = validateSameOrigin(mismatchedOriginReq, {
    appUrl: `https://${PUBLIC_HOST}`,
    isProduction: true,
  });
  assert(!mismatchedOrigin.ok && mismatchedOrigin.response.status === 403, "Mismatched Origin rejected with 403");

  const nullOriginReq = new NextRequest("http://localhost:3000/api/profile", {
    method: "POST",
    headers: { Origin: "null", Host: "localhost:3000" },
  });
  const nullOrigin = validateSameOrigin(nullOriginReq, { isProduction: false });
  assert(!nullOrigin.ok && nullOrigin.response.status === 403, "Origin: null rejected with 403");

  const crossSiteFetchReq = new NextRequest("http://localhost:3000/api/profile", {
    method: "POST",
    headers: { "Sec-Fetch-Site": "cross-site" },
  });
  const crossSiteFetch = validateSameOrigin(crossSiteFetchReq, { isProduction: false });
  assert(!crossSiteFetch.ok && crossSiteFetch.response.status === 403, "Sec-Fetch-Site: cross-site rejected");

  const missingOriginReq = new NextRequest("http://localhost:3000/api/profile", {
    method: "POST",
    headers: { Host: "localhost:3000" },
  });
  const missingOrigin = validateSameOrigin(missingOriginReq, { isProduction: false });
  assert(
    missingOrigin.ok && missingOrigin.reason === "missing_origin_allowed",
    "Missing Origin follows documented non-browser policy (still gated by auth)"
  );

  // 4. Discovery service rejects missing/invalid identity & oversized bounds without fallback
  console.log("  Testing discovery service identity & bounds...");
  let threwMissingId = false;
  try {
    await discoverPapersForUser({ prismaUserId: "" });
  } catch {
    threwMissingId = true;
  }
  assert(threwMissingId, "discoverPapersForUser rejects empty prismaUserId (no email fallback)");

  for (const bad of [0, -5, 1.5, NaN, Infinity, MAX_RESULTS_PER_INTEREST + 1]) {
    let threwBounds = false;
    try {
      await discoverPapersForUser({ prismaUserId: "trusted-id", resultsPerInterest: bad });
    } catch {
      threwBounds = true;
    }
    assert(
      threwBounds,
      `discoverPapersForUser rejects invalid resultsPerInterest (${String(bad)}; allowed ${MIN_RESULTS_PER_INTEREST}-${MAX_RESULTS_PER_INTEREST})`
    );
  }

  // 5. Validation & JSON parsing guards
  console.log("  Testing payload & ID validation...");
  assert(ResourceIdSchema.safeParse("abc-123_def").success, "Valid ID accepted");
  assert(!ResourceIdSchema.safeParse("../admin").success, "Path traversal ID rejected");
  assert(!ResourceIdSchema.safeParse("").success, "Empty ID rejected");
  assert(!ResourceIdSchema.safeParse("a".repeat(200)).success, "Oversized ID rejected");

  const profileNoEmail = ProfileUpdateSchema.safeParse({
    email: "victim@university.edu",
    academicField: "EEE",
    interestSlugs: ["power-systems"],
  });
  assert(profileNoEmail.success, "ProfileUpdateSchema parses valid fields");
  if (profileNoEmail.success) {
    assert(
      !("email" in profileNoEmail.data),
      "ProfileUpdateSchema strips forged email identity field"
    );
  }

  const badJsonReq = new NextRequest("http://localhost:3000/api/ai/compare", {
    method: "POST",
    body: "{not-json",
    headers: { "Content-Type": "application/json" },
  });
  const badJson = await parseJsonBody(badJsonReq, z.object({ paperIds: z.array(ResourceIdSchema) }));
  assert(!badJson.ok && badJson.response.status === 400, "Malformed JSON rejected with 400");

  const badIdsReq = new NextRequest("http://localhost:3000/api/ai/compare", {
    method: "POST",
    body: JSON.stringify({ paperIds: ["valid-1", "bad/id", "valid-2"] }),
    headers: { "Content-Type": "application/json" },
  });
  const badIds = await parseJsonBody(
    badIdsReq,
    z.object({ paperIds: z.array(ResourceIdSchema).min(1).max(5) })
  );
  assert(!badIds.ok && badIds.response.status === 400, "Invalid paperIds rejected with 400");

  // 6. Route-handler containment assertions (unauthenticated -> 503 when unconfigured, 403 on CSRF)
  console.log("  Testing route handlers fail closed when unauthenticated...");
  const { GET: getProfile, POST: postProfile } = await import("../../../app/api/profile/route");
  const { GET: getReports } = await import("../../../app/api/reports/route");
  const { GET: getReportById } = await import("../../../app/api/reports/[id]/route");
  const { GET: getEmailHistory } = await import("../../../app/api/email/history/route");
  const { POST: postDigest } = await import("../../../app/api/email/research-digest/route");
  const { POST: postTestEmail } = await import("../../../app/api/email/test/route");
  const { POST: postDiscover } = await import("../../../app/api/research/discover/route");
  const { GET: getRanked } = await import("../../../app/api/research/ranked/route");
  const { GET: getPapers } = await import("../../../app/api/papers/route");
  const { GET: getPaperById } = await import("../../../app/api/papers/[id]/route");
  const { POST: postCompare } = await import("../../../app/api/ai/compare/route");
  const { POST: postAnalyze } = await import("../../../app/api/ai/papers/[id]/analyze/route");
  const { POST: postSummarize } = await import("../../../app/api/ai/papers/[id]/summarize/route");
  const { GET: getInterests } = await import("../../../app/api/interests/route");

  await withEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: undefined,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: undefined,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: undefined,
    },
    async () => {
      const checks: Array<[string, Response]> = [
        ["GET /api/profile", await getProfile()],
        [
          "POST /api/profile",
          await postProfile(
            new NextRequest("http://localhost:3000/api/profile", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ email: "victim@university.edu", academicField: "EEE", interestSlugs: ["power-systems"] }),
            })
          ),
        ],
        ["GET /api/reports", await getReports()],
        [
          "GET /api/reports/[id]",
          await getReportById(
            new NextRequest("http://localhost:3000/api/reports/report-1"),
            { params: Promise.resolve({ id: "report-1" }) }
          ),
        ],
        [
          "GET /api/email/history",
          await getEmailHistory(new NextRequest("http://localhost:3000/api/email/history?email=victim@university.edu")),
        ],
        [
          "POST /api/email/research-digest",
          await postDigest(
            new NextRequest("http://localhost:3000/api/email/research-digest", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ email: "victim@university.edu", forceSend: true }),
            })
          ),
        ],
        [
          "POST /api/email/test",
          await postTestEmail(
            new NextRequest("http://localhost:3000/api/email/test", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ email: "victim@university.edu" }),
            })
          ),
        ],
        [
          "POST /api/research/discover",
          await postDiscover(
            new NextRequest("http://localhost:3000/api/research/discover", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ email: "victim@university.edu", resultsPerInterest: 99999 }),
            })
          ),
        ],
        [
          "GET /api/research/ranked",
          await getRanked(new NextRequest("http://localhost:3000/api/research/ranked?email=victim@university.edu")),
        ],
        ["GET /api/papers", await getPapers(new NextRequest("http://localhost:3000/api/papers"))],
        [
          "GET /api/papers/[id]",
          await getPaperById(
            new NextRequest("http://localhost:3000/api/papers/paper-1"),
            { params: Promise.resolve({ id: "paper-1" }) }
          ),
        ],
        [
          "POST /api/ai/compare",
          await postCompare(
            new NextRequest("http://localhost:3000/api/ai/compare", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ paperIds: ["paper-1"] }),
            })
          ),
        ],
        [
          "POST /api/ai/papers/[id]/analyze",
          await postAnalyze(
            new NextRequest("http://localhost:3000/api/ai/papers/paper-1/analyze", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ forceRefresh: true }),
            }),
            { params: Promise.resolve({ id: "paper-1" }) }
          ),
        ],
        [
          "POST /api/ai/papers/[id]/summarize",
          await postSummarize(
            new NextRequest("http://localhost:3000/api/ai/papers/paper-1/summarize", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ forceRefresh: true }),
            }),
            { params: Promise.resolve({ id: "paper-1" }) }
          ),
        ],
      ];

      for (const [label, res] of checks) {
        assert(res.status === 503, `${label} fails closed (503) when auth unconfigured`);
      }

      const interestsRes = await getInterests();
      assert(interestsRes.status === 200, "GET /api/interests remains public read-only");
      const interestsJson = await interestsRes.json();
      assert(interestsJson.success === true, "GET /api/interests returns success payload");
      assert(!("users" in interestsJson) && !("email" in interestsJson), "No user PII in /api/interests");

      const csrfRes = await postProfile(
        new NextRequest("http://localhost:3000/api/profile", {
          method: "POST",
          headers: {
            Origin: "https://attacker.example.com",
            Host: "localhost:3000",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ academicField: "EEE", interestSlugs: ["power-systems"] }),
        })
      );
      assert(csrfRes.status === 403, "Cross-origin POST /api/profile rejected with 403");
    }
  );

  console.log("✔ All P0-4.2 API Security Containment unit tests passed successfully!\n");
}

runTests().catch((err) => {
  console.error("P0-4.2 API Security Containment Tests Failed:", err);
  process.exit(1);
});
