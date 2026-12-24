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

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Assertion Failed: ${message}`);
  }
}

function withEnv(overrides: Record<string, string | undefined>, fn: () => void) {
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
    fn();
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

console.log("▶ Running P0-1 Foundation Tests (env validation & structured logging)...");

// 1. Public env defaults and validation
withEnv({ NEXT_PUBLIC_APP_URL: undefined }, () => {
  const pub = getPublicEnv();
  assert(pub.NEXT_PUBLIC_APP_URL === undefined, "Empty public app URL stays undefined");
  assert(getAppUrl() === "https://paperscout.app", "Fallback app URL applied");
});

withEnv({ NEXT_PUBLIC_APP_URL: "http://localhost:3000/" }, () => {
  assert(getAppUrl() === "http://localhost:3000", "Trailing slash stripped from app URL");
});

// 2. Invalid DATABASE_URL rejected WITHOUT leaking the secret value
withEnv({ DATABASE_URL: "mysql://admin:supersecretpw@example.com/db" }, () => {
  let caughtMessage = "";
  try {
    getServerEnv();
  } catch (err) {
    caughtMessage = err instanceof Error ? err.message : String(err);
  }
  assert(caughtMessage.includes("DATABASE_URL"), "Error names invalid DATABASE_URL key");
  assert(!caughtMessage.includes("supersecretpw"), "Error never leaks secret value");
});

// 3. Production fails fast when DATABASE_URL is required and missing (outside build phase)
withEnv(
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
withEnv(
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
withEnv(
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
withEnv({ AI_PROVIDER: "google" }, () => {
  assert(
    getAIConfig().provider === "gemini",
    "AI_PROVIDER='google' normalizes to 'gemini'"
  );
});

// 5. Structured logger redacts secrets, connection URLs, and email addresses
{
  const captured: string[] = [];
  const origWarn = console.warn;
  console.warn = (msg?: unknown) => {
    captured.push(String(msg ?? ""));
  };
  try {
    const testLogger = createLogger({ scope: "foundation.test", requestId: "req-1" });
    testLogger.warn("Sensitive test log for user@example.com", {
      password: "my-secret-password",
      apiKey: "AIzaFakeSecretKey123456789012345",
      nested: {
        authorization: "Bearer secret-token-value",
        databaseUrl: "postgresql://user:pass@db.example.com:5432/postgres",
        recipientEmail: "researcher@university.edu",
      },
      rawConnection: "postgresql://user:pass2@db.example.com:5432/postgres",
    });
  } finally {
    console.warn = origWarn;
  }

  assert(captured.length === 1, "Captured single JSON log entry");
  const raw = captured[0];
  assert(!raw.includes("my-secret-password"), "Password redacted");
  assert(!raw.includes("AIzaFakeSecretKey123456789012345"), "API key redacted");
  assert(!raw.includes("secret-token-value"), "Bearer token redacted");
  assert(!raw.includes("pass@db.example.com"), "Nested DB URL redacted");
  assert(!raw.includes("pass2@db.example.com"), "Inline DB URL redacted");
  assert(!raw.includes("researcher@university.edu"), "Recipient email masked");
  assert(!raw.includes("user@example.com"), "Inline email masked");

  const parsed = JSON.parse(raw) as Record<string, unknown>;
  assert(parsed.level === "warn", "Log level preserved");
  assert(parsed.scope === "foundation.test", "Log scope preserved");
  assert(parsed.requestId === "req-1", "Request ID preserved");
  assert(typeof parsed.timestamp === "string", "ISO timestamp included");
}

console.log("✔ All P0-1 Foundation unit tests passed successfully!\n");
