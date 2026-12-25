import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  requireApiAuth,
  type ApiAuthResult,
  type AuthClientLike,
  type VerifiedAuthUser,
} from "./server";
import { resolveSafePublicOrigin } from "./redirect";
import { createLogger } from "@/lib/logger";

type ApiLogger = ReturnType<typeof createLogger>;

const guardLogger = createLogger("auth.apiGuards");

export interface MappedPrismaUser {
  id: string;
  authUserId: string;
  email: string;
  name: string;
}

export type MappedUserResolver = (
  authUser: VerifiedAuthUser
) => Promise<MappedPrismaUser | null>;

export type ApiGuardFailure = {
  ok: false;
  response: NextResponse;
};

export type ApiAuthGuardResult =
  | { ok: true; user: VerifiedAuthUser }
  | ApiGuardFailure;

export type ApiMappedUserGuardResult =
  | { ok: true; authUser: VerifiedAuthUser; prismaUser: MappedPrismaUser }
  | ApiGuardFailure;

export function apiErrorResponse(
  status: number,
  error: string,
  options?: { code?: string; details?: unknown }
): NextResponse {
  const body: Record<string, unknown> = {
    success: false,
    error,
  };
  if (options?.code) {
    body.code = options.code;
  }
  if (options?.details !== undefined) {
    body.details = options.details;
  }
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * Logs unexpected errors safely via the structured secret-redacting logger
 * and returns a consistent generic JSON error without leaking internals.
 */
export function handleApiError(
  logger: ApiLogger,
  publicMessage: string,
  error: unknown,
  meta?: Record<string, unknown>
): NextResponse {
  logger.error(publicMessage, {
    ...meta,
    errorName: error instanceof Error ? error.name : typeof error,
    errorMessage: error instanceof Error ? error.message : String(error),
  });
  return apiErrorResponse(500, publicMessage, { code: "INTERNAL_ERROR" });
}

/**
 * Enforces verified Supabase authentication for API routes.
 * Preserves existing requireApiAuth() semantics:
 * - 401: missing, invalid, or expired session
 * - 403: authenticated but unverified email
 * - 503: authentication service unconfigured
 */
export async function requireAuthenticatedApiRequest(
  clientOverride?: AuthClientLike
): Promise<ApiAuthGuardResult> {
  const result: ApiAuthResult = await requireApiAuth(clientOverride);
  if (!result.ok) {
    const code =
      result.status === 401
        ? "AUTH_REQUIRED"
        : result.status === 403
        ? "EMAIL_NOT_VERIFIED"
        : "AUTH_UNAVAILABLE";
    return {
      ok: false,
      response: apiErrorResponse(result.status, result.error, { code }),
    };
  }
  return { ok: true, user: result.user };
}

/**
 * Fail-closed Prisma identity mapping guard.
 *
 * The current Prisma User model does NOT have an `authUserId` column yet, and
 * auto-linking accounts by email or falling back to demo users is unsafe.
 * Until an approved schema migration adds `User.authUserId` and populates
 * verified mappings, the default resolver ALWAYS returns null, causing this
 * guard to fail closed with HTTP 409 (IDENTITY_MAPPING_UNAVAILABLE).
 */
export async function requireMappedPrismaUser(
  authUser: VerifiedAuthUser,
  options?: { resolver?: MappedUserResolver }
): Promise<ApiMappedUserGuardResult> {
  const resolver = options?.resolver;
  if (!resolver) {
    return {
      ok: false,
      response: apiErrorResponse(
        409,
        "Your account profile mapping is not yet available. Access to user-specific records is temporarily disabled while identity linking is completed.",
        { code: "IDENTITY_MAPPING_UNAVAILABLE" }
      ),
    };
  }

  let prismaUser: MappedPrismaUser | null;
  try {
    prismaUser = await resolver(authUser);
  } catch (error) {
    guardLogger.error("Prisma identity mapping lookup failed", {
      authUserId: authUser.id,
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return {
      ok: false,
      response: apiErrorResponse(
        503,
        "Account verification service is temporarily unavailable.",
        { code: "MAPPING_SERVICE_UNAVAILABLE" }
      ),
    };
  }

  if (!prismaUser || prismaUser.authUserId !== authUser.id) {
    return {
      ok: false,
      response: apiErrorResponse(
        409,
        "Your account profile mapping is not yet available. Access to user-specific records is temporarily disabled while identity linking is completed.",
        { code: "IDENTITY_MAPPING_UNAVAILABLE" }
      ),
    };
  }

  return { ok: true, authUser, prismaUser };
}

/**
 * Convenience helper combining verified Supabase auth + fail-closed Prisma mapping.
 */
export async function requireAuthenticatedMappedUser(options?: {
  authClient?: AuthClientLike;
  resolver?: MappedUserResolver;
}): Promise<ApiMappedUserGuardResult> {
  const auth = await requireAuthenticatedApiRequest(options?.authClient);
  if (!auth.ok) {
    return auth;
  }
  return requireMappedPrismaUser(auth.user, { resolver: options?.resolver });
}

export interface SameOriginOptions {
  appUrl?: string | null;
  isProduction?: boolean;
  allowedHosts?: readonly string[];
}

export type SameOriginResult =
  | { ok: true; reason: "matched" | "missing_origin_allowed" }
  | { ok: false; response: NextResponse };

function normalizeHostHeader(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const first = raw.split(",")[0]?.trim().toLowerCase();
  if (!first || /[\s/\\?#@%;\u0000-\u001F\u007F]/.test(first)) return null;
  if (first === "0.0.0.0" || first.startsWith("0.0.0.0:") || first === "::" || first === "[::]") {
    return null;
  }
  return first;
}

/**
 * CSRF protection for cookie-authenticated state-changing requests (POST/PUT/PATCH/DELETE).
 *
 * Missing `Origin` policy:
 * - Browsers always send `Origin` on cross-origin POST requests and modern browsers
 *   also send `Sec-Fetch-Site`.
 * - Legitimate non-browser server-to-server calls often omit `Origin`; they are
 *   allowed to proceed *only* when `Sec-Fetch-Site` is not `cross-site`, and they
 *   still must pass `requireApiAuth()`.
 * - Any present `Origin` that is `null`, malformed, or does not match the trusted
 *   application origin (or request Host when matching same-origin preview) is rejected
 *   with HTTP 403.
 */
export function validateSameOrigin(
  request: Request | NextRequest,
  options?: SameOriginOptions
): SameOriginResult {
  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    return {
      ok: false,
      response: apiErrorResponse(403, "Cross-site state-changing requests are not allowed.", {
        code: "CSRF_ORIGIN_MISMATCH",
      }),
    };
  }

  const originHeader = request.headers.get("origin");
  if (originHeader === null || originHeader === "") {
    return { ok: true, reason: "missing_origin_allowed" };
  }

  const trimmedOrigin = originHeader.trim();
  if (trimmedOrigin.toLowerCase() === "null") {
    return {
      ok: false,
      response: apiErrorResponse(403, "Invalid request origin.", {
        code: "CSRF_ORIGIN_MISMATCH",
      }),
    };
  }

  let originUrl: URL;
  try {
    originUrl = new URL(trimmedOrigin);
  } catch {
    return {
      ok: false,
      response: apiErrorResponse(403, "Invalid request origin.", {
        code: "CSRF_ORIGIN_MISMATCH",
      }),
    };
  }

  if (originUrl.protocol !== "https:" && originUrl.protocol !== "http:") {
    return {
      ok: false,
      response: apiErrorResponse(403, "Invalid request origin.", {
        code: "CSRF_ORIGIN_MISMATCH",
      }),
    };
  }

  const isProduction = options?.isProduction ?? process.env.NODE_ENV === "production";
  const appUrl = options?.appUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? null;
  const hostHeader = normalizeHostHeader(request.headers.get("host"));
  const fwdHostHeader = normalizeHostHeader(request.headers.get("x-forwarded-host"));
  const fwdProtoHeader = request.headers.get("x-forwarded-proto");

  const trustedOrigin = resolveSafePublicOrigin({
    requestUrl: request.url,
    forwardedHost: fwdHostHeader,
    forwardedProto: fwdProtoHeader,
    host: hostHeader,
    appUrl,
    isProduction,
    allowedHosts: options?.allowedHosts,
  });

  if (trustedOrigin && originUrl.origin.toLowerCase() === trustedOrigin.toLowerCase()) {
    return { ok: true, reason: "matched" };
  }

  if (!isProduction && !appUrl) {
    const effectiveHost = hostHeader ?? fwdHostHeader;
    if (effectiveHost && originUrl.host.toLowerCase() === effectiveHost) {
      return { ok: true, reason: "matched" };
    }
  }

  if (isProduction && !appUrl && originUrl.protocol === "https:") {
    const effectiveHost = hostHeader ?? fwdHostHeader;
    if (effectiveHost && originUrl.host.toLowerCase() === effectiveHost) {
      return { ok: true, reason: "matched" };
    }
  }

  return {
    ok: false,
    response: apiErrorResponse(403, "Cross-origin state-changing requests are not allowed.", {
      code: "CSRF_ORIGIN_MISMATCH",
    }),
  };
}

/**
 * Safely parses and Zod-validates a JSON request body.
 * Returns 400 with generic validation details when invalid.
 */
export async function parseJsonBody<T extends z.ZodTypeAny>(
  request: Request | NextRequest,
  schema: T,
  options?: { optional?: boolean }
): Promise<
  | { ok: true; data: z.infer<T> }
  | { ok: false; response: NextResponse }
> {
  const rawText = await request.text().catch(() => "");
  if (!rawText.trim()) {
    if (options?.optional) {
      const parsed = schema.safeParse({});
      if (parsed.success) {
        return { ok: true, data: parsed.data };
      }
      return {
        ok: false,
        response: apiErrorResponse(400, "Invalid request payload.", {
          code: "VALIDATION_ERROR",
        }),
      };
    }
    return {
      ok: false,
      response: apiErrorResponse(400, "A valid JSON request body is required.", {
        code: "INVALID_JSON",
      }),
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      response: apiErrorResponse(400, "Malformed JSON request body.", {
        code: "INVALID_JSON",
      }),
    };
  }

  const validated = schema.safeParse(parsedJson);
  if (!validated.success) {
    return {
      ok: false,
      response: apiErrorResponse(400, "Validation failed.", {
        code: "VALIDATION_ERROR",
        details: validated.error.flatten().fieldErrors,
      }),
    };
  }

  return { ok: true, data: validated.data };
}

/**
 * Extensible rate-limiting interface.
 *
 * NOTE: No persistent/distributed rate-limit backend (e.g. Redis / Upstash) is
 * currently provisioned in this repository. Do not replace this with an
 * in-memory Map and claim multi-instance protection. Operation-level bounds and
 * strict input caps are enforced directly on routes until a distributed backend
 * is approved and configured.
 */
export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds?: number;
}

export interface ApiRateLimiter {
  check(key: string, scope: string): Promise<RateLimitResult>;
}

export const RATE_LIMIT_BACKEND_CONFIGURED = false;

export const ResourceIdSchema = z
  .string()
  .trim()
  .min(1, "Resource ID is required")
  .max(128, "Resource ID is too long")
  .regex(/^[A-Za-z0-9_-]+$/, "Invalid resource ID format");
