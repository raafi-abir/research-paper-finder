import { z } from "zod";

const emptyToUndefined = (value: unknown): unknown => {
  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }
  return value;
};

const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());

const optionalUrl = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .url("Must be a valid absolute URL")
    .optional()
);

const optionalPostgresUrl = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .refine(
      (val) => {
        try {
          const parsed = new URL(val);
          return parsed.protocol === "postgresql:" || parsed.protocol === "postgres:";
        } catch {
          return false;
        }
      },
      { message: "Must be a valid postgresql:// or postgres:// connection URL" }
    )
    .optional()
);

const optionalHttpUrl = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .refine(
      (val) => {
        try {
          const parsed = new URL(val);
          return parsed.protocol === "https:" || parsed.protocol === "http:";
        } catch {
          return false;
        }
      },
      { message: "Must be a valid http:// or https:// URL" }
    )
    .optional()
);

const optionalEmail = z.preprocess(
  emptyToUndefined,
  z.string().email("Must be a valid email address").optional()
);

export const PublicEnvSchema = z.object({
  NEXT_PUBLIC_APP_URL: optionalUrl,
  NEXT_PUBLIC_SUPABASE_URL: optionalHttpUrl,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: optionalString,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: optionalString,
});

export const ServerEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  NEXT_PHASE: optionalString,
  LOG_LEVEL: z.preprocess(
    emptyToUndefined,
    z.enum(["debug", "info", "warn", "error"]).optional()
  ),
  DATABASE_URL: optionalPostgresUrl,
  AI_PROVIDER: z.preprocess(
    (val) => {
      const cleaned = emptyToUndefined(val);
      return typeof cleaned === "string" ? cleaned.toLowerCase().trim() : cleaned;
    },
    z.enum(["gemini", "google", "mock"]).optional()
  ),
  AI_API_KEY: optionalString,
  GEMINI_API_KEY: optionalString,
  AI_MODEL: optionalString,
  RESEND_API_KEY: optionalString,
  RESEND_FROM_NAME: optionalString,
  RESEND_FROM_EMAIL: optionalEmail,
  OPENALEX_API_URL: optionalUrl,
  OPENALEX_MAILTO: optionalString,
});

const DatabaseEnvSchema = z.object({
  DATABASE_URL: optionalPostgresUrl,
});

const AIEnvSchema = z.object({
  AI_PROVIDER: ServerEnvSchema.shape.AI_PROVIDER,
  AI_API_KEY: optionalString,
  GEMINI_API_KEY: optionalString,
  AI_MODEL: optionalString,
});

const ResendEnvSchema = z.object({
  RESEND_API_KEY: optionalString,
  RESEND_FROM_NAME: optionalString,
  RESEND_FROM_EMAIL: optionalEmail,
});

const OpenAlexEnvSchema = z.object({
  OPENALEX_API_URL: optionalUrl,
  OPENALEX_MAILTO: optionalString,
});

export type PublicEnv = z.infer<typeof PublicEnvSchema>;
export type ServerEnv = z.infer<typeof ServerEnvSchema>;

let cachedServerEnv: ServerEnv | null = null;
let cachedPublicEnv: PublicEnv | null = null;

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

function isNextBuildPhase(): boolean {
  return process.env.NEXT_PHASE === "phase-production-build";
}

function assertServerContext(): void {
  if (typeof window !== "undefined") {
    throw new Error(
      "Attempted to access server-only environment variables from a client bundle."
    );
  }
}

/**
 * Validated public environment variables (safe for client and server use).
 * Reads only NEXT_PUBLIC_* keys.
 */
export function getPublicEnv(): PublicEnv {
  if (cachedPublicEnv) return cachedPublicEnv;

  const result = PublicEnvSchema.safeParse({
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });

  if (!result.success) {
    throw new Error(
      `Invalid public environment configuration: ${formatZodIssues(result.error)}`
    );
  }

  cachedPublicEnv = result.data;
  return cachedPublicEnv;
}

export type SupabaseConfigStatus =
  | { configured: true; url: string; anonKey: string }
  | { configured: false; missing: string[]; error?: string };

/**
 * Inspects public Supabase Auth configuration without throwing.
 * Accepts either NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (recommended) or
 * NEXT_PUBLIC_SUPABASE_ANON_KEY. Never includes secret/key values in errors.
 */
export function getSupabaseConfigStatus(): SupabaseConfigStatus {
  const result = PublicEnvSchema.safeParse({
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });

  if (!result.success) {
    const supabaseIssues = result.error.issues.filter((issue) =>
      String(issue.path[0] ?? "").startsWith("NEXT_PUBLIC_SUPABASE_")
    );
    if (supabaseIssues.length > 0) {
      return {
        configured: false,
        missing: [],
        error: supabaseIssues
          .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
          .join("; "),
      };
    }
  }

  const rawUrl = emptyToUndefined(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const rawPubKey = emptyToUndefined(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
  const rawAnonKey = emptyToUndefined(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);

  const url = typeof rawUrl === "string" ? rawUrl.trim().replace(/\/$/, "") : undefined;
  const anonKey =
    typeof rawPubKey === "string"
      ? rawPubKey.trim()
      : typeof rawAnonKey === "string"
      ? rawAnonKey.trim()
      : undefined;

  const missing: string[] = [];
  if (!url) missing.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!anonKey) {
    missing.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY or NEXT_PUBLIC_SUPABASE_ANON_KEY");
  }

  if (missing.length > 0 || !url || !anonKey) {
    return { configured: false, missing };
  }

  return { configured: true, url, anonKey };
}

export function isSupabaseAuthConfigured(): boolean {
  return getSupabaseConfigStatus().configured;
}

/**
 * Validated public Supabase Auth configuration for browser and SSR cookie clients.
 * Throws a clear error when required public configuration is missing or invalid.
 */
export function getSupabasePublicConfig(): { url: string; anonKey: string } {
  const status = getSupabaseConfigStatus();
  if (!status.configured) {
    if (status.error) {
      throw new Error(`Invalid Supabase Auth configuration: ${status.error}`);
    }
    throw new Error(
      `Missing required Supabase Auth environment variable(s): ${status.missing.join(", ")}.`
    );
  }
  return { url: status.url, anonKey: status.anonKey };
}

/**
 * Validated server-only environment variables.
 * Uses lazy validation so static builds are not broken by optional runtime vars.
 * Never includes secret values in thrown error messages.
 */
export function getServerEnv(options?: { requireDatabase?: boolean }): ServerEnv {
  assertServerContext();

  if (!cachedServerEnv) {
    const result = ServerEnvSchema.safeParse({
      NODE_ENV: process.env.NODE_ENV,
      NEXT_PHASE: process.env.NEXT_PHASE,
      LOG_LEVEL: process.env.LOG_LEVEL,
      DATABASE_URL: process.env.DATABASE_URL,
      AI_PROVIDER: process.env.AI_PROVIDER,
      AI_API_KEY: process.env.AI_API_KEY,
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      AI_MODEL: process.env.AI_MODEL,
      RESEND_API_KEY: process.env.RESEND_API_KEY,
      RESEND_FROM_NAME: process.env.RESEND_FROM_NAME,
      RESEND_FROM_EMAIL: process.env.RESEND_FROM_EMAIL,
      OPENALEX_API_URL: process.env.OPENALEX_API_URL,
      OPENALEX_MAILTO: process.env.OPENALEX_MAILTO,
    });

    if (!result.success) {
      throw new Error(
        `Invalid server environment configuration: ${formatZodIssues(result.error)}`
      );
    }

    cachedServerEnv = result.data;
  }

  if (
    options?.requireDatabase &&
    !cachedServerEnv.DATABASE_URL &&
    cachedServerEnv.NODE_ENV === "production" &&
    !isNextBuildPhase()
  ) {
    throw new Error(
      "Missing required server environment variable: DATABASE_URL must be set in production."
    );
  }

  return cachedServerEnv;
}

export function getAppUrl(): string {
  const pub = getPublicEnv();
  return (pub.NEXT_PUBLIC_APP_URL || "https://paperscout.app").replace(/\/$/, "");
}

/**
 * Validate and return only DATABASE_URL without validating unrelated optional services.
 */
export function getDatabaseUrl(options?: {
  requiredInProduction?: boolean;
}): string | undefined {
  assertServerContext();
  const result = DatabaseEnvSchema.safeParse({
    DATABASE_URL: process.env.DATABASE_URL,
  });
  if (!result.success) {
    throw new Error(
      `Invalid database environment configuration: ${formatZodIssues(result.error)}`
    );
  }
  if (
    options?.requiredInProduction &&
    !result.data.DATABASE_URL &&
    isProductionEnv() &&
    !isNextBuildPhase()
  ) {
    throw new Error(
      "Missing required server environment variable: DATABASE_URL must be set in production."
    );
  }
  return result.data.DATABASE_URL;
}

/**
 * Validate and return only AI configuration without validating unrelated optional services.
 */
export function getAIConfig(): {
  provider: "gemini" | "mock" | undefined;
  apiKey: string | undefined;
  geminiApiKey: string | undefined;
  aiApiKey: string | undefined;
  model: string | undefined;
} {
  assertServerContext();
  const result = AIEnvSchema.safeParse({
    AI_PROVIDER: process.env.AI_PROVIDER,
    AI_API_KEY: process.env.AI_API_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    AI_MODEL: process.env.AI_MODEL,
  });
  if (!result.success) {
    throw new Error(
      `Invalid AI environment configuration: ${formatZodIssues(result.error)}`
    );
  }
  const normalizedProvider =
    result.data.AI_PROVIDER === "google" ? "gemini" : result.data.AI_PROVIDER;
  return {
    provider: normalizedProvider,
    apiKey: result.data.AI_API_KEY || result.data.GEMINI_API_KEY,
    geminiApiKey: result.data.GEMINI_API_KEY,
    aiApiKey: result.data.AI_API_KEY,
    model: result.data.AI_MODEL,
  };
}

/**
 * Validate and return only Resend configuration without validating unrelated optional services.
 */
export function getResendEnvConfig(): {
  apiKey: string | undefined;
  fromName: string;
  fromEmail: string;
} {
  assertServerContext();
  const result = ResendEnvSchema.safeParse({
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    RESEND_FROM_NAME: process.env.RESEND_FROM_NAME,
    RESEND_FROM_EMAIL: process.env.RESEND_FROM_EMAIL,
  });
  if (!result.success) {
    throw new Error(
      `Invalid email environment configuration: ${formatZodIssues(result.error)}`
    );
  }
  return {
    apiKey: result.data.RESEND_API_KEY,
    fromName: result.data.RESEND_FROM_NAME || "PaperScout",
    fromEmail: result.data.RESEND_FROM_EMAIL || "onboarding@resend.dev",
  };
}

/**
 * Validate and return only OpenAlex configuration without validating unrelated optional services.
 */
export function getOpenAlexEnvConfig(): {
  apiUrl: string;
  mailto: string;
} {
  assertServerContext();
  const result = OpenAlexEnvSchema.safeParse({
    OPENALEX_API_URL: process.env.OPENALEX_API_URL,
    OPENALEX_MAILTO: process.env.OPENALEX_MAILTO,
  });
  if (!result.success) {
    throw new Error(
      `Invalid OpenAlex environment configuration: ${formatZodIssues(result.error)}`
    );
  }
  return {
    apiUrl: (result.data.OPENALEX_API_URL || "https://api.openalex.org").replace(
      /\/$/,
      ""
    ),
    mailto: result.data.OPENALEX_MAILTO || "researcher@paperscout.internal",
  };
}

export function isProductionEnv(): boolean {
  return process.env.NODE_ENV === "production";
}

export function isDevelopmentEnv(): boolean {
  return process.env.NODE_ENV === "development";
}

export function isTestEnv(): boolean {
  return process.env.NODE_ENV === "test";
}

/**
 * Reset cached env values (intended exclusively for unit tests).
 */
export function resetEnvCacheForTests(): void {
  cachedServerEnv = null;
  cachedPublicEnv = null;
}
