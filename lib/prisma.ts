import { Prisma, PrismaClient } from "@prisma/client";
import { getDatabaseUrl, isDevelopmentEnv, isProductionEnv } from "./env";
import { createLogger } from "./logger";
import { createMockPrismaClient } from "./mockPrisma";

const prismaLogger = createLogger("prisma");

function isNextBuildPhase(): boolean {
  return process.env.NEXT_PHASE === "phase-production-build";
}

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

const TRANSIENT_ERROR_CODES = new Set(["P1001", "P1002", "P1017"]);

const TRANSIENT_MESSAGE_PATTERNS = [
  "connection reset by peer",
  "connectionreset",
  "os { code: 104",
  "econnreset",
  "server has closed the connection",
  "error in postgresql connection",
];

const IDEMPOTENT_READ_OPERATIONS = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
]);

function isTransientConnectionMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return TRANSIENT_MESSAGE_PATTERNS.some((pattern) => lower.includes(pattern));
}

function isTransientConnectionError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (TRANSIENT_ERROR_CODES.has(error.code)) return true;
  }
  if (error instanceof Prisma.PrismaClientInitializationError) {
    if (error.errorCode && TRANSIENT_ERROR_CODES.has(error.errorCode)) return true;
  }
  if (error instanceof Error && isTransientConnectionMessage(error.message)) {
    return true;
  }
  return false;
}

function buildDatabaseUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const isPostgres =
      parsed.protocol === "postgresql:" || parsed.protocol === "postgres:";
    if (!isPostgres) return rawUrl;

    const isLocalHost =
      parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";

    if (!isLocalHost && !parsed.searchParams.has("sslmode")) {
      parsed.searchParams.set("sslmode", "require");
    }
    if (!parsed.searchParams.has("connection_limit")) {
      parsed.searchParams.set("connection_limit", "5");
    }
    if (!parsed.searchParams.has("pool_timeout")) {
      parsed.searchParams.set("pool_timeout", "15");
    }
    if (!parsed.searchParams.has("connect_timeout")) {
      parsed.searchParams.set("connect_timeout", "15");
    }
    if (!parsed.searchParams.has("socket_timeout")) {
      parsed.searchParams.set("socket_timeout", "30");
    }
    if (parsed.port === "6543" && !parsed.searchParams.has("pgbouncer")) {
      parsed.searchParams.set("pgbouncer", "true");
    }

    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function createPrismaClient(): PrismaClient {
  let rawUrl: string | undefined;
  try {
    rawUrl = getDatabaseUrl({ requiredInProduction: true });
  } catch (err) {
    prismaLogger.error("DATABASE_URL configuration error", { error: err });
    if (isProductionEnv() && !isNextBuildPhase()) {
      throw err;
    }
  }

  if (!rawUrl) {
    if (isProductionEnv() && !isNextBuildPhase()) {
      throw new Error(
        "Missing required server environment variable: DATABASE_URL must be set in production."
      );
    }
    prismaLogger.warn("DATABASE_URL not set; using seeded in-memory mock store.");
    return createMockPrismaClient() as unknown as PrismaClient;
  }

  try {
    const baseClient = new PrismaClient({
      datasources: {
        db: { url: buildDatabaseUrl(rawUrl) },
      },
      log: isDevelopmentEnv()
        ? [
            { emit: "event", level: "error" },
            { emit: "event", level: "warn" },
          ]
        : [{ emit: "event", level: "error" }],
    });

    baseClient.$on("error", (event) => {
      if (isTransientConnectionMessage(event.message)) {
        prismaLogger.warn(
          "Idle PostgreSQL connection reset; pool will reconnect automatically."
        );
        return;
      }
      prismaLogger.error("Database error", { detail: event.message });
    });

    if (isDevelopmentEnv()) {
      baseClient.$on("warn", (event) => {
        prismaLogger.warn("Prisma warning", { detail: event.message });
      });
    }

    const resilientClient = baseClient.$extends({
      query: {
        $allModels: {
          async $allOperations({ operation, args, query }) {
            if (!IDEMPOTENT_READ_OPERATIONS.has(operation)) {
              return query(args);
            }
            try {
              return await query(args);
            } catch (error) {
              if (!isTransientConnectionError(error)) {
                throw error;
              }
              await new Promise((resolve) => setTimeout(resolve, 150));
              return query(args);
            }
          },
        },
      },
    });

    return resilientClient as unknown as PrismaClient;
  } catch (err) {
    if (isProductionEnv() && !isNextBuildPhase()) {
      prismaLogger.error("Database client initialization failed in production", {
        error: err,
      });
      throw err;
    }
    prismaLogger.warn(
      "Database client initialization failed; using seeded in-memory mock store.",
      { error: err }
    );
    return createMockPrismaClient() as unknown as PrismaClient;
  }
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (!isProductionEnv()) globalForPrisma.prisma = prisma;

