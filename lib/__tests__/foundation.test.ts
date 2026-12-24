// lib/__tests__/foundation.test.ts
import {
  getAIConfig,
  getAppUrl,
  getDatabaseUrl,
  getPublicEnv,
  getServerEnv,
  resetEnvCacheForTests,
} from "../env";
import { createLogger } from "../logger";
import { createPrismaClient } from "../prisma";

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Assertion Failed: ${message}`);
  }
}

async function withEnvAsync<T>(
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

function captureWarn(fn: () => void): string[] {
  const captured: string[] = [];
  const origWarn = console.warn;
  console.warn = (msg?: unknown) => {
    captured.push(String(msg ?? ""));
  };
  try {
    fn();
  } finally {
    console.warn = origWarn;
  }
  return captured;
}

function captureError(fn: () => void): string[] {
  const captured: string[] = [];
  const origError = console.error;
  console.error = (msg?: unknown) => {
    captured.push(String(msg ?? ""));
  };
  try {
    fn();
  } finally {
    console.error = origError;
  }
  return captured;
}

async function runTests() {
  console.log("▶ Running P0-1 Foundation Tests (env, Prisma fail-fast, logger redaction)...");

  // 1. Public env defaults and validation
  await withEnvAsync({ NEXT_PUBLIC_APP_URL: undefined }, () => {
    const pub = getPublicEnv();
    assert(pub.NEXT_PUBLIC_APP_URL === undefined, "Empty public app URL stays undefined");
    assert(getAppUrl() === "https://paperscout.app", "Fallback app URL applied");
  });

  await withEnvAsync({ NEXT_PUBLIC_APP_URL: "http://localhost:3000/" }, () => {
    assert(getAppUrl() === "http://localhost:3000", "Trailing slash stripped from app URL");
  });

  // 2. Invalid DATABASE_URL rejected WITHOUT leaking the secret value
  await withEnvAsync(
    { DATABASE_URL: "mysql://admin:supersecretpw@example.com/db" },
    () => {
      let caughtMessage = "";
      try {
        getServerEnv();
      } catch (err) {
        caughtMessage = err instanceof Error ? err.message : String(err);
      }
      assert(caughtMessage.includes("DATABASE_URL"), "Error names invalid DATABASE_URL key");
      assert(!caughtMessage.includes("supersecretpw"), "Error never leaks secret value");
    }
  );

  // 3. Production fails fast when DATABASE_URL is required and missing (outside build phase)
  await withEnvAsync(
    { NODE_ENV: "production", NEXT_PHASE: undefined, DATABASE_URL: undefined },
    () => {
      let threw = false;
      try {
        getServerEnv({ requireDatabase: true });
      } catch {
        threw = true;
      }
      assert(threw, "Production requires DATABASE_URL when requireDatabase is true");
    }
  );

  // 4. Static build phase does not fail when DATABASE_URL is unset
  await withEnvAsync(
    {
      NODE_ENV: "production",
      NEXT_PHASE: "phase-production-build",
      DATABASE_URL: undefined,
    },
    () => {
      const env = getServerEnv({ requireDatabase: true });
      assert(env.DATABASE_URL === undefined, "Build phase allows missing DATABASE_URL");
    }
  );

  // 4b. Domain-scoped validation ignores unrelated invalid optional services
  await withEnvAsync(
    {
      DATABASE_URL: "postgresql://user:pass@localhost:5432/paperscout",
      AI_PROVIDER: "invalid-provider",
    },
    () => {
      const dbUrl = getDatabaseUrl();
      assert(
        dbUrl === "postgresql://user:pass@localhost:5432/paperscout",
        "getDatabaseUrl succeeds even if unrelated AI_PROVIDER is invalid"
      );
    }
  );

  // 4c. Legacy AI_PROVIDER='google' normalizes cleanly to 'gemini'
  await withEnvAsync({ AI_PROVIDER: "google" }, () => {
    assert(
      getAIConfig().provider === "gemini",
      "AI_PROVIDER='google' normalizes to 'gemini'"
    );
  });

  // 5. Production Prisma fail-fast regression tests (zero DB connections)
  console.log("  Testing production Prisma fail-fast initialization...");
  for (const [label, value] of [
    ["missing", undefined],
    ["empty", ""],
    ["whitespace-only", "   \t\n  "],
  ] as const) {
    await withEnvAsync(
      { NODE_ENV: "production", NEXT_PHASE: undefined, DATABASE_URL: value },
      () => {
        let caughtMessage = "";
        captureError(() => {
          try {
            createPrismaClient();
          } catch (err) {
            caughtMessage = err instanceof Error ? err.message : String(err);
          }
        });
        assert(
          caughtMessage.includes("DATABASE_URL"),
          `Production Prisma throws when DATABASE_URL is ${label}`
        );
      }
    );
  }

  // Invalid DATABASE_URL in production must throw without leaking password
  await withEnvAsync(
    {
      NODE_ENV: "production",
      NEXT_PHASE: undefined,
      DATABASE_URL: "mysql://admin:prod_secret_pw@db.example.com/paperscout",
    },
    () => {
      let caughtMessage = "";
      captureError(() => {
        try {
          createPrismaClient();
        } catch (err) {
          caughtMessage = err instanceof Error ? err.message : String(err);
        }
      });
      assert(
        caughtMessage.includes("DATABASE_URL"),
        "Production Prisma throws on invalid DATABASE_URL"
      );
      assert(
        !caughtMessage.includes("prod_secret_pw"),
        "Production Prisma error does not leak DATABASE_URL password"
      );
    }
  );

  // Build phase allows missing DATABASE_URL (returns mock store without throwing)
  await withEnvAsync(
    {
      NODE_ENV: "production",
      NEXT_PHASE: "phase-production-build",
      DATABASE_URL: undefined,
    },
    async () => {
      let client;
      captureWarn(() => {
        client = createPrismaClient();
      });
      assert(client !== undefined, "Build phase creates mock Prisma client without throwing");
    }
  );

  // Valid DATABASE_URL in production creates real PrismaClient (never connects until queried)
  await withEnvAsync(
    {
      NODE_ENV: "production",
      NEXT_PHASE: undefined,
      DATABASE_URL: "postgresql://synthetic:synthetic@127.0.0.1:5432/paperscout",
    },
    async () => {
      const client = createPrismaClient();
      try {
        assert(
          typeof (client as unknown as { $extends?: unknown }).$extends === "function",
          "Valid DATABASE_URL in production initializes real PrismaClient (not mock)"
        );
      } finally {
        await client.$disconnect();
      }
    }
  );

  // Development/test without DATABASE_URL still supports mock Prisma fallback
  await withEnvAsync(
    { NODE_ENV: "development", NEXT_PHASE: undefined, DATABASE_URL: undefined },
    () => {
      let client: unknown;
      captureWarn(() => {
        client = createPrismaClient();
      });
      assert(
        typeof client === "object" && client !== null && !("$extends" in client),
        "Development without DATABASE_URL uses mock Prisma fallback"
      );
    }
  );

  // 6. Structured logger redaction regression tests (synthetic values only)
  console.log("  Testing structured logger secret redaction...");
  {
    const circular: Record<string, unknown> = { label: "node" };
    circular.self = circular;

    const nestedCause = new Error(
      "upstream fail postgresql://dbuser:cause_secret_pw@db.example.com:5432/app"
    );
    const wrappedError = new Error(
      "request failed with ?apiKey=ERR_QUERY_KEY_999&page=2",
      { cause: nestedCause }
    );
    (wrappedError as { code?: string }).code = "ECONNRESET";

    const captured = captureWarn(() => {
      const testLogger = createLogger({
        scope: "foundation.test?api_key=SCOPE_KEY_123",
        requestId: "req-1-Bearer synthetic_req_bearer_token",
      });
      testLogger.warn("Sensitive test log for user@example.com", {
        password: "synthetic-password-001",
        smtpPass: "synthetic-smtp-pass-002",
        dbPassword: "synthetic-db-password-003",
        authHeader: "Basic c3ludGhldGljOnBhc3M=",
        jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c3ludGhldGljU2ln",
        accessKey: "AKIAIOSFODNN7EXAMPLE",
        clientSecret: "synthetic-client-secret-004",
        dsn: "https://synthetic@o0.ingest.example.com/123",
        sessionId: "synthetic-session-id-005",
        apiKey: "AIzaFakeSecretKey123456789012345",
        resendKey: "re_1234567890abcdefghijklmnop",
        openaiKey: "sk-1234567890abcdefghijklmnop",
        authors: ["Elena Rostova", "Marcus Chen"],
        safeStatus: "ok",
        safeUrl: "https://api.openalex.org/works?search=power+systems&page=2&per_page=10",
        queryUrl:
          "https://api.example.com/v1/items?page=2&apiKey=Q_APIKEY_1&access_token=Q_ACCESS_2&password=Q_PASS_3&client_secret=Q_CSECRET_4&sort=recent#top",
        arr: [
          {
            api_key: "ARRAY_API_KEY_555",
            standaloneJwt:
              "eyJhbGciOiJSUzI1NiJ9.eyJyb2xlIjoidGVzdCJ9.c3ludGhldGljQXJyU2ln",
          },
          "Bearer synthetic_array_bearer_token_666",
          "Basic c3ludGhldGljQXJyYXk6cGFzcw==",
        ],
        nested: {
          authorization: "Bearer synthetic_nested_bearer_token_777",
          databaseUrl: "postgresql://user:nested_db_pw@db.example.com:5432/postgres",
          recipientEmail: "researcher@university.edu",
        },
        rawConnection: "postgresql://user:inline_db_pw@db.example.com:5432/postgres",
        error: wrappedError,
        circular,
        deep: { a: { b: { c: { d: { e: { f: { g: "too-deep-value" } } } } } } },
        bigIntValue: BigInt(99),
        dateValue: new Date("2026-01-01T00:00:00.000Z"),
      });
    });

    assert(captured.length === 1, "Captured single JSON log entry");
    const raw = captured[0];

    // Secrets that MUST be redacted
    const forbidden = [
      "synthetic-password-001",
      "synthetic-smtp-pass-002",
      "synthetic-db-password-003",
      "c3ludGhldGljOnBhc3M=",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c3ludGhldGljU2ln",
      "AKIAIOSFODNN7EXAMPLE",
      "synthetic-client-secret-004",
      "ingest.example.com",
      "synthetic-session-id-005",
      "AIzaFakeSecretKey123456789012345",
      "re_1234567890abcdefghijklmnop",
      "sk-1234567890abcdefghijklmnop",
      "Q_APIKEY_1",
      "Q_ACCESS_2",
      "Q_PASS_3",
      "Q_CSECRET_4",
      "ARRAY_API_KEY_555",
      "c3ludGhldGljQXJyU2ln",
      "synthetic_array_bearer_token_666",
      "c3ludGhldGljQXJyYXk6cGFzcw==",
      "synthetic_nested_bearer_token_777",
      "nested_db_pw",
      "inline_db_pw",
      "cause_secret_pw",
      "ERR_QUERY_KEY_999",
      "SCOPE_KEY_123",
      "synthetic_req_bearer_token",
      "researcher@university.edu",
      "user@example.com",
      "too-deep-value",
    ];
    for (const secret of forbidden) {
      assert(!raw.includes(secret), `Secret value must be redacted: ${secret}`);
    }

    // Non-sensitive diagnostic info that MUST remain readable
    const parsed = JSON.parse(raw) as {
      level: string;
      scope: string;
      requestId: string;
      timestamp: string;
      meta: Record<string, unknown>;
    };
    assert(parsed.level === "warn", "Log level preserved");
    assert(parsed.scope.includes("foundation.test"), "Scope prefix preserved");
    assert(parsed.requestId.includes("req-1"), "Request ID prefix preserved");
    assert(typeof parsed.timestamp === "string", "ISO timestamp included");
    assert(raw.includes("Elena Rostova"), "Harmless 'authors' field is not over-redacted");
    assert(parsed.meta.safeStatus === "ok", "Ordinary status field preserved");
    assert(
      parsed.meta.safeUrl ===
        "https://api.openalex.org/works?search=power+systems&page=2&per_page=10",
      "Safe non-sensitive URL query params preserved"
    );
    const queryUrl = String(parsed.meta.queryUrl);
    assert(queryUrl.startsWith("https://api.example.com/v1/items?page=2"), "URL path & safe param preserved");
    assert(queryUrl.includes("&sort=recent#top"), "Trailing safe param & fragment preserved");
    assert(raw.includes("[CIRCULAR]"), "Circular reference handled safely");
    assert(raw.includes("[MAX_DEPTH]"), "Maximum depth capped safely");
    assert(raw.includes("ECONNRESET"), "Error code preserved");
    assert(parsed.meta.bigIntValue === "99", "BigInt serialized safely");
  }

  // 6b. Encoded query parameter names & nested percent-encoded redirect URL regression tests
  console.log("  Testing encoded query parameter names & nested redirect URL redaction...");
  {
    const sixLayerEncodedRedirect = (() => {
      let v = "https://deep.example?token=OVER_DEPTH_TOK&ok=1";
      for (let i = 0; i < 6; i++) {
        v = encodeURIComponent(v);
      }
      return `https://example.com?redirect=${v}&outer=kept`;
    })();

    const captured = captureWarn(() => {
      const urlLogger = createLogger({ scope: "logger.url-hardening" });
      urlLogger.warn("Redirect and encoded query test", {
        caseEncodedName: "https://example.com?%61piKey=ENCNAME_SECRET&safe=keep1",
        caseEncodedAccess:
          "https://example.com?%61ccess%5ftoken=ENC_ACCESS_TOK&page=4",
        caseDoubleEncodedName:
          "https://example.com?%2561piKey=DOUBLE_ENC_PARAM_SECRET&mode=list",
        caseMixedCaseEncoded:
          "https://example.com?%41pi%4b%65y=MIXED_API_KEY&%43lient%5F%53ecret=MIXED_CLIENT_SECRET&tab=overview",
        caseNestedRedirect1:
          "https://example.com?redirect=https%3A%2F%2Fx.com%3Ftoken%3DNESTED_TOK%26page%3D2",
        caseNestedRedirect2:
          "https://example.com?return_to=https%3A%2F%2Fy.example%2Foauth%3Fclient_secret%3DNESTED_CLIENT_SECRET%26view%3Dcompact",
        caseEncodedRedirectName:
          "https://example.com?%72edirect=https%3A%2F%2Fx.com%3Ftoken%3DENC_REDIR_PARAM_TOK%26safe%3Dyes",
        caseMultiLevelNested:
          "https://example.com?redirect=https%3A%2F%2Fmid.example%2Fgo%3Fnext%3Dhttps%253A%252F%252Fleaf.example%253FreturnTo%253Dhttps%25253A%25252F%25252Fend.example%25253Ftoken%25253DMULTI_LEVEL_TOK%252526lang%25253Den%26step%3D3",
        caseDoubleEncodedRedirect:
          "https://example.com?redirect=https%253A%252F%252Fz.example%253Ftoken%253DDOUBLE_ENC_TOK%2526section%253Drefs",
        caseOverDepthRedirect: sixLayerEncodedRedirect,
        caseMalformedQueryName:
          "https://example.com?%E0%A4%A=harmless&%61piKey=MALFORMED_SIBLING_SECRET&note=%ZZ",
        caseMalformedNestedRedirect:
          "https://example.com?redirect=https%3A%2F%2Fx.com%3Ftoken%3DMALFORMED_TOK%E0%A4%A%26ok%3Dyes&trail=%ZZ",
        caseMalformedRedirectValue: "https://example.com?redirect=%E0%A4%A%ZZ&state=ready",
        caseSafeNestedRedirect:
          "https://example.com?redirect=https%3A%2F%2Fdocs.example%2Fguide%3Fpage%3D7%26lang%3Den",
        caseTwoUrlsInOneString:
          "from https://example.com?redirect=https%3A%2F%2Fx.com%3Ftoken%3DFIRST_URL_TOK%26a%3D1 to https://other.example?%61piKey=SECOND_URL_KEY&b=2",
      });
    });

    assert(captured.length === 1, "Captured single JSON log entry for URL hardening tests");
    const raw = captured[0];

    const forbidden = [
      "ENCNAME_SECRET",
      "ENC_ACCESS_TOK",
      "DOUBLE_ENC_PARAM_SECRET",
      "MIXED_API_KEY",
      "MIXED_CLIENT_SECRET",
      "NESTED_TOK",
      "NESTED_CLIENT_SECRET",
      "ENC_REDIR_PARAM_TOK",
      "MULTI_LEVEL_TOK",
      "DOUBLE_ENC_TOK",
      "OVER_DEPTH_TOK",
      "MALFORMED_SIBLING_SECRET",
      "MALFORMED_TOK",
      "FIRST_URL_TOK",
      "SECOND_URL_KEY",
    ];
    for (const secret of forbidden) {
      assert(!raw.includes(secret), `Encoded/nested secret must be redacted: ${secret}`);
    }

    const parsed = JSON.parse(raw) as { meta: Record<string, string> };

    // Safe parameters preserved and readable
    assert(parsed.meta.caseEncodedName.includes("safe=keep1"), "Safe sibling preserved for %61piKey");
    assert(
      parsed.meta.caseEncodedAccess.includes("page=4"),
      "Safe sibling preserved for encoded access_token"
    );
    assert(
      parsed.meta.caseDoubleEncodedName.includes("mode=list"),
      "Safe sibling preserved for double-encoded param name"
    );
    assert(
      parsed.meta.caseMixedCaseEncoded.includes("tab=overview"),
      "Safe sibling preserved for mixed-case encoded param names"
    );
    assert(
      parsed.meta.caseNestedRedirect1.includes("page=2"),
      "Safe nested param preserved alongside redacted token"
    );
    assert(
      parsed.meta.caseNestedRedirect2.includes("view=compact"),
      "Safe nested param preserved alongside redacted client_secret"
    );
    assert(
      parsed.meta.caseEncodedRedirectName.includes("safe=yes"),
      "Safe nested param preserved for encoded redirect param name"
    );
    assert(
      parsed.meta.caseMultiLevelNested.includes("lang=en") &&
        parsed.meta.caseMultiLevelNested.includes("step=3"),
      "Safe params preserved across multi-level nested redirects"
    );
    assert(
      parsed.meta.caseDoubleEncodedRedirect.includes("section=refs"),
      "Safe nested param preserved for double-encoded redirect URL"
    );
    assert(
      parsed.meta.caseOverDepthRedirect.includes("outer=kept"),
      "Outer safe param preserved when over-depth redirect fails closed"
    );
    assert(
      parsed.meta.caseMalformedQueryName.includes("%E0%A4%A=harmless") &&
        parsed.meta.caseMalformedQueryName.includes("note=%ZZ"),
      "Malformed percent sequences outside sensitive params preserved without throwing"
    );
    assert(
      parsed.meta.caseMalformedNestedRedirect.includes("ok=yes") &&
        parsed.meta.caseMalformedNestedRedirect.includes("trail=%ZZ"),
      "Safe params preserved alongside malformed nested redirect URL"
    );
    assert(
      parsed.meta.caseMalformedRedirectValue.includes("state=ready"),
      "Malformed redirect value does not throw or break sibling params"
    );
    assert(
      parsed.meta.caseSafeNestedRedirect ===
        "https://example.com?redirect=https%3A%2F%2Fdocs.example%2Fguide%3Fpage%3D7%26lang%3Den",
      "Completely safe nested redirect URL preserved verbatim"
    );
    assert(
      parsed.meta.caseTwoUrlsInOneString.includes("a=1") &&
        parsed.meta.caseTwoUrlsInOneString.includes("b=2"),
      "Both URLs sanitized independently in a single log string"
    );
  }

  console.log("✔ All P0-1 Foundation unit tests passed successfully!\n");
}

runTests().catch((err) => {
  console.error("Foundation Unit Tests Failed:", err);
  process.exit(1);
});
