// lib/email/service.ts
import * as React from "react";
import { Prisma } from "@prisma/client";
import { prisma as defaultPrisma } from "@/lib/prisma";
import { getAppUrl, isProductionEnv } from "@/lib/env";
import { createLogger, type Logger } from "@/lib/logger";
import { getResendClient, getSenderEmail, isResendConfigured } from "./resend";
import { ResearchDigestEmail } from "./templates/ResearchDigestEmail";
import { TestEmail } from "./templates/TestEmail";
import { EmailDeliveryResult, SendDigestOptions } from "./types";
import { buildResearchDigest } from "./digestBuilder";
import { normalizeAndValidateRecipientEmail } from "./recipient";

const defaultEmailLogger = createLogger("email.service");

const MAX_IDEMPOTENCY_KEY_LENGTH = 200;
const MAX_PROVIDER_MESSAGE_ID_LENGTH = 256;
const CONTROL_CHAR_PATTERN = /[\r\n\u0000-\u001F\u007F]/;
const SAFE_TOKEN_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const RESERVED_KEY_PREFIXES = ["research-digest/", "test-email/"] as const;

/** Fixed cooldown and retry-deduplication window for user-initiated test emails (10 minutes). */
export const TEST_EMAIL_COOLDOWN_MS = 10 * 60 * 1000;
/** Unresolved PENDING/UNCERTAIN test-email attempts block new sends for 24 hours. */
export const TEST_EMAIL_BLOCKING_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface ResendSendOptions {
  idempotencyKey?: string;
}

export interface ResendLikeClient {
  emails: {
    send: (
      payload: {
        from: string;
        to: string;
        subject: string;
        react: React.ReactElement;
      },
      requestOptions?: ResendSendOptions
    ) => Promise<unknown>;
  };
}

export interface EmailServiceDeps {
  db?: typeof defaultPrisma;
  resendClient?: ResendLikeClient | null;
  resendConfigured?: boolean;
  isProduction?: boolean;
  logger?: Logger;
  buildDigest?: typeof buildResearchDigest;
  senderFrom?: string;
  appUrl?: string;
  now?: () => number;
}

export interface SendTestEmailOptions {
  /** Optional caller-scoped idempotency key; strictly validated, bounded, and namespaced per user. */
  idempotencyKey?: string;
}

function sanitizeProviderToken(raw: unknown): string {
  if (typeof raw === "string" && SAFE_TOKEN_PATTERN.test(raw)) {
    return raw;
  }
  return "PROVIDER_ERROR";
}

function getErrorName(error: unknown): string {
  if (error instanceof Error) {
    return sanitizeProviderToken(error.name);
  }
  return typeof error;
}

function getErrorCode(error: unknown): string | undefined {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return sanitizeProviderToken(error.code);
  }
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
  ) {
    return sanitizeProviderToken((error as { code: string }).code);
  }
  return undefined;
}

/**
 * Checks strictly whether a Prisma error is a P2002 unique-constraint violation
 * specifically targeting `idempotencyKey` (handling both array and string targets).
 * Unexpected P2002 errors on other columns must NOT be treated as idempotency races.
 */
export function isIdempotencyKeyUniqueError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; meta?: { target?: unknown } };
  if (record.code !== "P2002") return false;

  const target = record.meta?.target;
  const matchesKey = (value: string): boolean => {
    const lower = value.toLowerCase();
    return (
      lower === "idempotencykey" ||
      lower === "idempotency_key" ||
      /(?:^|_)idempotency_?key(?:_key)?$/.test(lower)
    );
  };

  if (Array.isArray(target)) {
    return target.length === 1 && typeof target[0] === "string" && matchesKey(target[0]);
  }
  if (typeof target === "string") {
    return matchesKey(target);
  }
  return false;
}

function buildSanitizedProviderErrorLabel(error: unknown): string {
  if (error && typeof error === "object") {
    const record = error as { statusCode?: unknown; name?: unknown };
    const statusCode =
      typeof record.statusCode === "number" && Number.isInteger(record.statusCode)
        ? `HTTP_${record.statusCode}`
        : null;
    const safeName =
      typeof record.name === "string" && SAFE_TOKEN_PATTERN.test(record.name)
        ? record.name
        : null;
    if (statusCode && safeName) return `Provider error (${safeName}, ${statusCode})`;
    if (statusCode) return `Provider error (${statusCode})`;
    if (safeName) return `Provider error (${safeName})`;
  }
  return "Provider delivery failed.";
}

/**
 * Classifies a structured Resend `response.error`:
 * - Confirmed HTTP 4xx (excluding 408 Request Timeout and 409 Conflict/concurrent
 *   idempotent request): definite provider rejection -> `FAILED`.
 * - HTTP 408, 409, 5xx, or missing/ambiguous statusCode: acceptance unknown -> `UNCERTAIN`.
 */
function isDefinitiveProviderRejection(error: { statusCode?: unknown } | null | undefined): boolean {
  if (!error || typeof error.statusCode !== "number" || !Number.isInteger(error.statusCode)) {
    return false;
  }
  if (error.statusCode === 408 || error.statusCode === 409) {
    return false;
  }
  return error.statusCode >= 400 && error.statusCode < 500;
}

function extractProviderError(
  response: unknown
): { message?: string; name?: string; statusCode?: unknown } | null {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    return null;
  }
  const err = (response as { error?: unknown }).error;
  if (!err || typeof err !== "object" || Array.isArray(err)) {
    return null;
  }
  return err as { message?: string; name?: string; statusCode?: unknown };
}

/**
 * Validates that a provider acceptance response has the expected shape
 * `{ data: { id: nonEmptyString } }` without control characters.
 * Malformed or incomplete responses return null and MUST be treated as UNCERTAIN.
 */
export function extractValidProviderMessageId(response: unknown): string | null {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    return null;
  }
  const data = (response as { data?: unknown }).data;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return null;
  }
  const rawId = (data as { id?: unknown }).id;
  if (typeof rawId !== "string" || CONTROL_CHAR_PATTERN.test(rawId)) {
    return null;
  }
  const trimmed = rawId.trim();
  if (!trimmed || trimmed.length > MAX_PROVIDER_MESSAGE_ID_LENGTH) {
    return null;
  }
  return trimmed;
}

function resolveEffectiveProvider(resendConfiguredOverride?: boolean): "resend" | "mock" {
  if (resendConfiguredOverride === false) return "mock";
  if (resendConfiguredOverride === true || isResendConfigured()) return "resend";
  return "resend";
}

function validateSafeUserId(rawUserId: unknown): string | null {
  if (typeof rawUserId !== "string") return null;
  if (CONTROL_CHAR_PATTERN.test(rawUserId)) return null;
  const trimmed = rawUserId.trim();
  if (!trimmed || trimmed.length > 128) return null;
  if (trimmed.includes("/") || trimmed.includes("\\")) return null;
  return trimmed;
}

function validateAndNamespaceCustomKey(
  namespace: "research-digest" | "test-email",
  userId: string,
  customKey: unknown
): { ok: true; key: string } | { ok: false; error: string } {
  if (typeof customKey !== "string" || CONTROL_CHAR_PATTERN.test(customKey)) {
    return { ok: false, error: "Invalid idempotency key format." };
  }
  const trimmed = customKey.trim();
  if (!trimmed) {
    return { ok: false, error: "Idempotency key cannot be empty or whitespace." };
  }
  const lower = trimmed.toLowerCase();
  if (
    RESERVED_KEY_PREFIXES.some((prefix) => lower.startsWith(prefix)) ||
    trimmed.includes("..")
  ) {
    return {
      ok: false,
      error: "Custom idempotency keys cannot use reserved internal namespaces.",
    };
  }
  const namespaced = `${namespace}/${userId}/custom/${trimmed}`;
  if (namespaced.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    return {
      ok: false,
      error: `Idempotency key must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters after namespacing.`,
    };
  }
  return { ok: true, key: namespaced };
}

/**
 * Resolves and namespaces the digest idempotency key by `userId`.
 * Rejects whitespace-only, control-character, reserved-prefix, or oversized
 * custom keys so callers cannot collide with daily/internal or cross-user keys.
 */
function resolveNamespacedIdempotencyKey(
  userId: string,
  customKey: unknown,
  nowMs: number
): { ok: true; key: string } | { ok: false; error: string } {
  if (customKey === undefined) {
    const todayDate = new Date(nowMs).toISOString().slice(0, 10);
    const defaultKey = `research-digest/${userId}/${todayDate}`;
    if (defaultKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      return { ok: false, error: "Generated idempotency key exceeds maximum length." };
    }
    return { ok: true, key: defaultKey };
  }

  return validateAndNamespaceCustomKey("research-digest", userId, customKey);
}

function resolveTestEmailIdempotencyKey(
  userId: string,
  customKey: unknown,
  nowMs: number
): { ok: true; key: string } | { ok: false; error: string } {
  if (customKey === undefined) {
    const bucket = Math.floor(nowMs / TEST_EMAIL_COOLDOWN_MS);
    const windowKey = `test-email/${userId}/window/${bucket}`;
    if (windowKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      return { ok: false, error: "Generated idempotency key exceeds maximum length." };
    }
    return { ok: true, key: windowKey };
  }

  return validateAndNamespaceCustomKey("test-email", userId, customKey);
}

function mapExistingDelivery(existing: {
  id: string;
  status: string;
  provider: string;
  providerMessageId: string | null;
  paperIds: unknown;
}): EmailDeliveryResult {
  const papersIncluded = Array.isArray(existing.paperIds)
    ? (existing.paperIds as string[]).length
    : 0;

  if (existing.status === "SENT") {
    return {
      success: true,
      deliveryId: existing.id,
      status: "SENT",
      code: "ALREADY_SENT",
      provider: existing.provider,
      providerMessageId: existing.providerMessageId,
      papersIncluded,
    };
  }

  if (existing.status === "PENDING" || existing.status === "UNCERTAIN") {
    return {
      success: false,
      deliveryId: existing.id,
      status: existing.status === "UNCERTAIN" ? "UNCERTAIN" : "PENDING_CONFLICT",
      code: "DELIVERY_IN_PROGRESS_OR_UNCERTAIN",
      provider: existing.provider,
      providerMessageId: existing.providerMessageId,
      papersIncluded,
      error: "A delivery for this cycle is already in progress or its status is uncertain.",
    };
  }

  return {
    success: false,
    deliveryId: existing.id,
    status: "FAILED",
    code: "PREVIOUS_DELIVERY_FAILED",
    provider: existing.provider,
    providerMessageId: existing.providerMessageId,
    papersIncluded,
    error: "A previous delivery attempt for this cycle failed and requires explicit retry handling.",
  };
}

/**
 * Conditionally transitions an EmailDelivery row strictly from `PENDING` to
 * `targetStatus` using `updateMany({ where: { id, status: "PENDING" } })`.
 * Prevents delayed failure handlers from overwriting `SENT` or reconciled rows.
 */
async function transitionFromPending(
  prisma: typeof defaultPrisma,
  emailLogger: Logger,
  operation: string,
  userId: string,
  deliveryId: string,
  targetStatus: "SENT" | "FAILED" | "UNCERTAIN",
  updateData: {
    providerMessageId?: string | null;
    sentAt?: Date;
    error?: string;
  }
): Promise<
  | { kind: "transitioned" }
  | {
      kind: "not_pending";
      existing: {
        id: string;
        status: string;
        provider: string;
        providerMessageId: string | null;
        paperIds: unknown;
      } | null;
    }
  | { kind: "error" }
> {
  try {
    const res = await prisma.emailDelivery.updateMany({
      where: { id: deliveryId, status: "PENDING" },
      data: {
        status: targetStatus,
        ...updateData,
      },
    });

    if (res.count === 1) {
      return { kind: "transitioned" };
    }

    emailLogger.warn("Conditional delivery status transition matched zero PENDING rows", {
      operation,
      userId,
      deliveryId,
      targetStatus,
      matchedCount: res.count,
    });

    try {
      const current = await prisma.emailDelivery.findUnique({
        where: { id: deliveryId },
      });
      return { kind: "not_pending", existing: current };
    } catch (readErr) {
      emailLogger.error("Failed to re-read delivery state after zero-count conditional update", {
        operation,
        userId,
        deliveryId,
        errorName: getErrorName(readErr),
        errorCode: getErrorCode(readErr),
      });
      return { kind: "not_pending", existing: null };
    }
  } catch (err) {
    emailLogger.error("Conditional delivery status update failed", {
      operation,
      userId,
      deliveryId,
      targetStatus,
      errorName: getErrorName(err),
      errorCode: getErrorCode(err),
    });
    return { kind: "error" };
  }
}

/**
 * Checks persisted `emailDigestEnabled` directly inside the delivery service
 * immediately before creating a PENDING record / invoking the provider.
 * Ensures injected or refactored `buildDigest` helpers cannot bypass opt-out.
 */
async function isDigestOptedIn(
  prisma: typeof defaultPrisma,
  emailLogger: Logger,
  userId: string
): Promise<"opted_in" | "opted_out" | "error"> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        profile: {
          select: {
            emailDigestEnabled: true,
          },
        },
      },
    });
    if (!user?.profile) {
      return "opted_out";
    }
    return user.profile.emailDigestEnabled === true ? "opted_in" : "opted_out";
  } catch (err) {
    emailLogger.error("Final opt-out check failed; aborting digest send", {
      operation: "sendResearchDigest",
      userId,
      errorName: getErrorName(err),
      errorCode: getErrorCode(err),
    });
    return "error";
  }
}

/**
 * Send a structured research digest to a user with fail-closed idempotency,
 * conditional `PENDING -> SENT|FAILED|UNCERTAIN` transitions, provider-level
 * `Idempotency-Key` support (resend v6.51.2), authoritative verified recipient
 * enforcement, final-boundary opt-out verification, and PII-free logging.
 *
 * Manual reconciliation procedure for stale `PENDING` / `UNCERTAIN` rows:
 * - Never auto-retry or blindly clear stale `PENDING` / `UNCERTAIN` rows.
 * - Look up the record's `id`, `providerMessageId`, and timestamp in Resend's
 *   delivery logs using the stored `idempotencyKey`.
 * - If Resend confirms acceptance/delivery, transition to `SENT` with the
 *   verified `providerMessageId` and `sentAt`.
 * - If Resend confirms no record exists and the provider idempotency window
 *   has passed, mark the record `FAILED` with an operator reconciliation note
 *   before issuing a new attempt under a new key.
 * - Strict exactly-once delivery is NOT guaranteed across PostgreSQL + Resend
 *   without a shared transaction; uncertain outcomes fail closed.
 */
export async function sendResearchDigest(
  userId: string,
  options: SendDigestOptions,
  deps?: EmailServiceDeps
): Promise<EmailDeliveryResult> {
  const prisma = deps?.db ?? defaultPrisma;
  const emailLogger = deps?.logger ?? defaultEmailLogger;
  const digestBuilder = deps?.buildDigest ?? buildResearchDigest;
  const isProd = deps?.isProduction ?? isProductionEnv();
  const nowMs = (deps?.now ?? Date.now)();

  // 1. Validate safe userId, authoritative recipient, and namespaced idempotency key.
  const safeUserId = validateSafeUserId(userId);
  if (!safeUserId) {
    return {
      success: false,
      status: "FAILED",
      code: "INVALID_USER_ID",
      provider: "internal",
      papersIncluded: 0,
      error: "A valid user identifier is required.",
    };
  }

  const verifiedRecipientEmail = normalizeAndValidateRecipientEmail(
    options.verifiedRecipientEmail
  );

  const keyResolution = resolveNamespacedIdempotencyKey(
    safeUserId,
    options.idempotencyKey,
    nowMs
  );
  if (!keyResolution.ok) {
    return {
      success: false,
      status: "FAILED",
      code: "INVALID_IDEMPOTENCY_KEY",
      provider: "internal",
      papersIncluded: 0,
      error: keyResolution.error,
    };
  }
  const idempotencyKey = keyResolution.key;

  // 2. Build digest (enforces opt-out & throws ProfileNotFoundError if missing profile).
  const digest = await digestBuilder(
    safeUserId,
    {
      verifiedRecipientEmail,
      maxPapers: options.maxPapers,
      forceIncludeAll: options.forceIncludeAll,
    },
    { db: prisma }
  );

  if (!digest || digest.papers.length === 0) {
    return {
      success: true,
      status: "SKIPPED",
      code: "DIGEST_SKIPPED",
      provider: "internal",
      papersIncluded: 0,
      error: "Digest skipped due to preferences or no new qualifying papers.",
    };
  }

  // 3. Final delivery-boundary opt-out check (protects against injected buildDigest & TOCTOU).
  const optInState = await isDigestOptedIn(prisma, emailLogger, safeUserId);
  if (optInState === "error") {
    return {
      success: false,
      status: "FAILED",
      code: "OPT_OUT_CHECK_FAILED",
      provider: "internal",
      papersIncluded: 0,
      error: "Unable to verify email digest preferences. Digest was not sent.",
    };
  }
  if (optInState === "opted_out") {
    emailLogger.info("Digest blocked by final-boundary opt-out check", {
      operation: "sendResearchDigest",
      userId: safeUserId,
    });
    return {
      success: true,
      status: "SKIPPED",
      code: "DIGEST_OPTED_OUT",
      provider: "internal",
      papersIncluded: 0,
      error: "Digest delivery is disabled in user preferences.",
    };
  }

  // 4. Fail closed if Resend is not configured BEFORE creating any delivery record.
  const resend =
    deps && "resendClient" in deps ? deps.resendClient ?? null : getResendClient();
  const paperIds = digest.papers.map((p) => p.id);

  if (!resend) {
    if (isProd) {
      emailLogger.error("Email provider is not configured in production; aborting digest send", {
        operation: "sendResearchDigest",
        userId: safeUserId,
      });
      return {
        success: false,
        status: "FAILED",
        code: "PROVIDER_NOT_CONFIGURED",
        provider: "resend",
        papersIncluded: 0,
        error: "Email delivery service is not configured.",
      };
    }

    emailLogger.info("RESEND_API_KEY not set; skipping actual digest send (simulated mock mode)", {
      operation: "sendResearchDigest",
      userId: safeUserId,
      provider: "mock",
      paperCount: paperIds.length,
    });
    return {
      success: true,
      status: "SKIPPED",
      code: "SIMULATED_MOCK_PROVIDER",
      provider: "mock",
      papersIncluded: paperIds.length,
    };
  }

  const from = deps?.senderFrom ?? getSenderEmail().from;
  const providerName = resolveEffectiveProvider(deps?.resendConfigured);

  const subject = `PaperScout Research Briefing — ${digest.papers[0]?.title.slice(0, 60)}...`;

  // 5. Fail-closed idempotency lookup — NEVER send if delivery state cannot be verified.
  try {
    const existing = await prisma.emailDelivery.findUnique({
      where: { idempotencyKey },
    });

    if (existing) {
      emailLogger.info("Duplicate research digest attempt blocked by idempotency record", {
        operation: "sendResearchDigest",
        userId: safeUserId,
        deliveryId: existing.id,
        status: existing.status,
      });
      return mapExistingDelivery(existing);
    }
  } catch (err) {
    emailLogger.error("Idempotency lookup failed; aborting digest send", {
      operation: "sendResearchDigest",
      userId: safeUserId,
      errorName: getErrorName(err),
      errorCode: getErrorCode(err),
    });
    return {
      success: false,
      status: "FAILED",
      code: "IDEMPOTENCY_CHECK_FAILED",
      provider: "internal",
      papersIncluded: 0,
      error: "Unable to verify delivery idempotency. Digest was not sent.",
    };
  }

  // 6. Fail-closed PENDING record creation — NEVER invoke provider if record cannot be persisted.
  let deliveryRecord: { id: string };
  try {
    deliveryRecord = await prisma.emailDelivery.create({
      data: {
        userId: safeUserId,
        emailType: "RESEARCH_DIGEST",
        recipientEmail: verifiedRecipientEmail,
        status: "PENDING",
        provider: providerName,
        idempotencyKey,
        paperIds,
      },
    });
  } catch (err) {
    if (isIdempotencyKeyUniqueError(err)) {
      try {
        const raced = await prisma.emailDelivery.findUnique({
          where: { idempotencyKey },
        });
        if (raced) {
          emailLogger.info("Concurrent digest attempt resolved via idempotency record", {
            operation: "sendResearchDigest",
            userId: safeUserId,
            deliveryId: raced.id,
            status: raced.status,
          });
          return mapExistingDelivery(raced);
        }
      } catch (lookupErr) {
        emailLogger.error("Failed to re-read delivery record after idempotency conflict", {
          operation: "sendResearchDigest",
          userId: safeUserId,
          errorName: getErrorName(lookupErr),
          errorCode: getErrorCode(lookupErr),
        });
      }

      return {
        success: false,
        status: "PENDING_CONFLICT",
        code: "DELIVERY_IN_PROGRESS_OR_UNCERTAIN",
        provider: "internal",
        papersIncluded: 0,
        error: "A concurrent delivery attempt is already in progress.",
      };
    }

    emailLogger.error("Failed to create PENDING EmailDelivery record; aborting digest send", {
      operation: "sendResearchDigest",
      userId: safeUserId,
      errorName: getErrorName(err),
      errorCode: getErrorCode(err),
    });
    return {
      success: false,
      status: "FAILED",
      code: "DELIVERY_RECORD_CREATE_FAILED",
      provider: "internal",
      papersIncluded: 0,
      error: "Unable to initialize delivery record. Digest was not sent.",
    };
  }

  // 7. Invoke Resend with provider-level Idempotency-Key (supported in resend v6.51.2).
  let providerMessageId: string | null = null;
  try {
    const response = await resend.emails.send(
      {
        from,
        to: verifiedRecipientEmail,
        subject,
        react: React.createElement(ResearchDigestEmail, {
          ...digest,
          recipientEmail: verifiedRecipientEmail,
        }),
      },
      { idempotencyKey }
    );

    const providerError = extractProviderError(response);
    if (providerError) {
      const safeLabel = buildSanitizedProviderErrorLabel(providerError);
      const safeErrorCode =
        typeof providerError.statusCode === "number" &&
        Number.isInteger(providerError.statusCode)
          ? `HTTP_${providerError.statusCode}`
          : sanitizeProviderToken(providerError.name);
      const definitive = isDefinitiveProviderRejection(providerError);
      const targetStatus: "FAILED" | "UNCERTAIN" = definitive ? "FAILED" : "UNCERTAIN";

      emailLogger.error(
        definitive
          ? "Email provider definitively rejected research digest"
          : "Email provider returned ambiguous error for research digest",
        {
          operation: "sendResearchDigest",
          userId: safeUserId,
          deliveryId: deliveryRecord.id,
          provider: providerName,
          paperCount: paperIds.length,
          status: targetStatus,
          errorCode: safeErrorCode,
        }
      );

      const transition = await transitionFromPending(
        prisma,
        emailLogger,
        "sendResearchDigest",
        safeUserId,
        deliveryRecord.id,
        targetStatus,
        { error: safeLabel }
      );

      if (transition.kind === "not_pending") {
        if (transition.existing) {
          return mapExistingDelivery(transition.existing);
        }
        return {
          success: false,
          deliveryId: deliveryRecord.id,
          status: "UNCERTAIN",
          code: "DELIVERY_STATE_CONFLICT",
          provider: providerName,
          papersIncluded: paperIds.length,
          error: "Delivery state changed unexpectedly; manual review required.",
        };
      }

      if (transition.kind === "error") {
        return {
          success: false,
          deliveryId: deliveryRecord.id,
          status: "UNCERTAIN",
          code: "PROVIDER_FAILURE_STATUS_UNPERSISTED",
          provider: providerName,
          papersIncluded: paperIds.length,
          error: "Digest delivery outcome is uncertain and status persistence failed; manual review required.",
        };
      }

      return {
        success: false,
        deliveryId: deliveryRecord.id,
        status: targetStatus,
        code: definitive ? "PROVIDER_SEND_FAILED" : "PROVIDER_OUTCOME_UNCERTAIN",
        provider: providerName,
        papersIncluded: paperIds.length,
        error: safeLabel,
      };
    }

    const validatedId = extractValidProviderMessageId(response);
    if (!validatedId) {
      emailLogger.error("Email provider returned malformed acceptance response for research digest", {
        operation: "sendResearchDigest",
        userId: safeUserId,
        deliveryId: deliveryRecord.id,
        provider: providerName,
        paperCount: paperIds.length,
        status: "UNCERTAIN",
        errorCode: "MALFORMED_PROVIDER_RESPONSE",
      });

      const transition = await transitionFromPending(
        prisma,
        emailLogger,
        "sendResearchDigest",
        safeUserId,
        deliveryRecord.id,
        "UNCERTAIN",
        { error: "Provider returned an incomplete acceptance response." }
      );

      if (transition.kind === "not_pending" && transition.existing) {
        return mapExistingDelivery(transition.existing);
      }

      return {
        success: false,
        deliveryId: deliveryRecord.id,
        status: "UNCERTAIN",
        code:
          transition.kind === "error"
            ? "PROVIDER_FAILURE_STATUS_UNPERSISTED"
            : "PROVIDER_MALFORMED_RESPONSE",
        provider: providerName,
        papersIncluded: paperIds.length,
        error: "Provider returned an incomplete acceptance response; automatic resend is blocked.",
      };
    }

    providerMessageId = validatedId;
  } catch (sendError) {
    // Transport errors, aborts, timeouts, and dropped responses have unknown acceptance.
    const safeLabel = buildSanitizedProviderErrorLabel(sendError);
    emailLogger.error("Ambiguous error during research digest send; marking UNCERTAIN", {
      operation: "sendResearchDigest",
      userId: safeUserId,
      deliveryId: deliveryRecord.id,
      provider: providerName,
      paperCount: paperIds.length,
      status: "UNCERTAIN",
      errorName: getErrorName(sendError),
      errorCode: getErrorCode(sendError),
    });

    const transition = await transitionFromPending(
      prisma,
      emailLogger,
      "sendResearchDigest",
      safeUserId,
      deliveryRecord.id,
      "UNCERTAIN",
      { error: safeLabel }
    );

    if (transition.kind === "not_pending" && transition.existing) {
      return mapExistingDelivery(transition.existing);
    }

    return {
      success: false,
      deliveryId: deliveryRecord.id,
      status: "UNCERTAIN",
      code:
        transition.kind === "error"
          ? "PROVIDER_FAILURE_STATUS_UNPERSISTED"
          : "PROVIDER_OUTCOME_UNCERTAIN",
      provider: providerName,
      papersIncluded: paperIds.length,
      error: "Digest delivery outcome is uncertain; automatic resend is blocked.",
    };
  }

  // 8. Provider accepted with valid message ID — conditionally transition PENDING -> SENT.
  const sentTransition = await transitionFromPending(
    prisma,
    emailLogger,
    "sendResearchDigest",
    safeUserId,
    deliveryRecord.id,
    "SENT",
    { providerMessageId, sentAt: new Date(nowMs) }
  );

  if (sentTransition.kind === "not_pending") {
    if (sentTransition.existing) {
      return mapExistingDelivery(sentTransition.existing);
    }
    return {
      success: false,
      deliveryId: deliveryRecord.id,
      status: "UNCERTAIN",
      code: "STATUS_UPDATE_FAILED_AFTER_ACCEPTANCE",
      provider: providerName,
      providerMessageId,
      papersIncluded: paperIds.length,
      error: "Email was accepted by the provider, but final delivery state could not be confirmed.",
    };
  }

  if (sentTransition.kind === "error") {
    return {
      success: false,
      deliveryId: deliveryRecord.id,
      status: "UNCERTAIN",
      code: "STATUS_UPDATE_FAILED_AFTER_ACCEPTANCE",
      provider: providerName,
      providerMessageId,
      papersIncluded: paperIds.length,
      error: "Email was accepted by the provider, but delivery status could not be recorded. Automatic resend is blocked.",
    };
  }

  await recordUserPaperDeliveries(prisma, emailLogger, safeUserId, deliveryRecord.id, paperIds);

  emailLogger.info("Research digest sent", {
    operation: "sendResearchDigest",
    userId: safeUserId,
    deliveryId: deliveryRecord.id,
    provider: providerName,
    paperCount: paperIds.length,
    providerMessageId,
  });

  return {
    success: true,
    deliveryId: deliveryRecord.id,
    status: "SENT",
    provider: providerName,
    providerMessageId,
    papersIncluded: paperIds.length,
  };
}

/**
 * Send a verification test email strictly to a validated, server-verified recipient.
 *
 * User-scoped retry & cooldown policy (schema-free, using existing EmailDelivery columns):
 * - Automatic calls derive a deterministic bucketed idempotency key:
 *   `test-email/${userId}/window/${Math.floor(nowMs / TEST_EMAIL_COOLDOWN_MS)}`.
 *   Separate HTTP retries within the same 10-minute window reuse the exact same
 *   DB key and Resend `Idempotency-Key` header.
 * - Optional custom keys are validated, bounded, reserved-prefix-blocked, and
 *   namespaced under `test-email/${userId}/custom/${key}`.
 * - Before creating a PENDING record, checks both exact `idempotencyKey` AND recent
 *   `TEST` deliveries for this user:
 *   - Any `PENDING` within 24 hours (or with missing timestamp) -> `PENDING_CONFLICT`.
 *   - Any `UNCERTAIN` within 24 hours (or with missing timestamp) -> `UNCERTAIN`.
 *   - Any `SENT` within 10 minutes -> `TEST_EMAIL_COOLDOWN` (no resend).
 *   - Any `FAILED` within 10 minutes -> `PREVIOUS_DELIVERY_FAILED` (no blind retry).
 * - All terminal transitions remain conditional on `status: "PENDING"`.
 * - Malformed acceptance responses (missing/blank `data.id`) become `UNCERTAIN`.
 */
export async function sendTestEmail(
  userId: string,
  verifiedRecipientEmail: string,
  recipientName = "Researcher",
  deps?: EmailServiceDeps,
  options?: SendTestEmailOptions
): Promise<EmailDeliveryResult> {
  const prisma = deps?.db ?? defaultPrisma;
  const emailLogger = deps?.logger ?? defaultEmailLogger;
  const isProd = deps?.isProduction ?? isProductionEnv();
  const nowMs = (deps?.now ?? Date.now)();

  const safeUserId = validateSafeUserId(userId);
  if (!safeUserId) {
    return {
      success: false,
      status: "FAILED",
      code: "INVALID_USER_ID",
      provider: "internal",
      papersIncluded: 0,
      error: "A valid user identifier is required.",
    };
  }

  const normalizedRecipient = normalizeAndValidateRecipientEmail(verifiedRecipientEmail);

  const keyResolution = resolveTestEmailIdempotencyKey(
    safeUserId,
    options?.idempotencyKey,
    nowMs
  );
  if (!keyResolution.ok) {
    return {
      success: false,
      status: "FAILED",
      code: "INVALID_IDEMPOTENCY_KEY",
      provider: "internal",
      papersIncluded: 0,
      error: keyResolution.error,
    };
  }
  const idempotencyKey = keyResolution.key;

  const resend =
    deps && "resendClient" in deps ? deps.resendClient ?? null : getResendClient();

  if (!resend) {
    if (isProd) {
      emailLogger.error("Email provider is not configured in production; aborting test email", {
        operation: "sendTestEmail",
        userId: safeUserId,
      });
      return {
        success: false,
        status: "FAILED",
        code: "PROVIDER_NOT_CONFIGURED",
        provider: "resend",
        papersIncluded: 0,
        error: "Email delivery service is not configured.",
      };
    }

    emailLogger.info("RESEND_API_KEY not set; skipping actual test email (simulated mock mode)", {
      operation: "sendTestEmail",
      userId: safeUserId,
      provider: "mock",
    });
    return {
      success: true,
      status: "SKIPPED",
      code: "SIMULATED_MOCK_PROVIDER",
      provider: "mock",
      papersIncluded: 0,
    };
  }

  const from = deps?.senderFrom ?? getSenderEmail().from;
  const appUrl = deps?.appUrl ?? getAppUrl();
  const providerName = resolveEffectiveProvider(deps?.resendConfigured);
  const subject = "PaperScout — Email Delivery Verification";

  // 1. Fail-closed exact idempotency lookup for same retry key / window bucket.
  try {
    const existing = await prisma.emailDelivery.findUnique({
      where: { idempotencyKey },
    });
    if (existing) {
      emailLogger.info("Duplicate test email attempt blocked by idempotency record", {
        operation: "sendTestEmail",
        userId: safeUserId,
        deliveryId: existing.id,
        status: existing.status,
      });
      return mapExistingDelivery(existing);
    }
  } catch (err) {
    emailLogger.error("Test email idempotency lookup failed; aborting send", {
      operation: "sendTestEmail",
      userId: safeUserId,
      errorName: getErrorName(err),
      errorCode: getErrorCode(err),
    });
    return {
      success: false,
      status: "FAILED",
      code: "IDEMPOTENCY_CHECK_FAILED",
      provider: "internal",
      papersIncluded: 0,
      error: "Unable to verify test email status. Email was not sent.",
    };
  }

  // 2. Fail-closed cross-window user guard: block on active PENDING/UNCERTAIN or recent SENT/FAILED.
  try {
    const recentTests = await prisma.emailDelivery.findMany({
      where: {
        userId: safeUserId,
        emailType: "TEST",
      },
      orderBy: { createdAt: "desc" },
      take: 20,
    });

    for (const row of recentTests) {
      const createdMs = row.createdAt instanceof Date ? row.createdAt.getTime() : NaN;
      const sentMs =
        row.sentAt instanceof Date ? row.sentAt.getTime() : createdMs;

      if (row.status === "PENDING") {
        const withinBlockingWindow =
          !Number.isFinite(createdMs) || nowMs - createdMs < TEST_EMAIL_BLOCKING_WINDOW_MS;
        if (withinBlockingWindow) {
          return {
            success: false,
            deliveryId: row.id,
            status: "PENDING_CONFLICT",
            code: "TEST_EMAIL_ACTIVE_ATTEMPT",
            provider: row.provider,
            providerMessageId: row.providerMessageId,
            papersIncluded: 0,
            error: "A test email attempt is already in progress for your account.",
          };
        }
      }

      if (row.status === "UNCERTAIN") {
        const withinBlockingWindow =
          !Number.isFinite(createdMs) || nowMs - createdMs < TEST_EMAIL_BLOCKING_WINDOW_MS;
        if (withinBlockingWindow) {
          return {
            success: false,
            deliveryId: row.id,
            status: "UNCERTAIN",
            code: "TEST_EMAIL_UNCERTAIN_ATTEMPT",
            provider: row.provider,
            providerMessageId: row.providerMessageId,
            papersIncluded: 0,
            error: "A previous test email outcome is uncertain; automatic resend is blocked.",
          };
        }
      }

      if (row.status === "SENT") {
        if (Number.isFinite(sentMs) && nowMs - sentMs < TEST_EMAIL_COOLDOWN_MS) {
          return {
            success: false,
            deliveryId: row.id,
            status: "FAILED",
            code: "TEST_EMAIL_COOLDOWN",
            provider: row.provider,
            providerMessageId: row.providerMessageId,
            papersIncluded: 0,
            error: "A verification test email was sent recently. Please wait before requesting another.",
          };
        }
      }

      if (row.status === "FAILED") {
        if (Number.isFinite(createdMs) && nowMs - createdMs < TEST_EMAIL_COOLDOWN_MS) {
          return {
            success: false,
            deliveryId: row.id,
            status: "FAILED",
            code: "PREVIOUS_DELIVERY_FAILED",
            provider: row.provider,
            providerMessageId: row.providerMessageId,
            papersIncluded: 0,
            error: "A recent test email attempt failed. Please wait before retrying.",
          };
        }
      }
    }
  } catch (err) {
    emailLogger.error("Recent test email history lookup failed; aborting send", {
      operation: "sendTestEmail",
      userId: safeUserId,
      errorName: getErrorName(err),
      errorCode: getErrorCode(err),
    });
    return {
      success: false,
      status: "FAILED",
      code: "IDEMPOTENCY_CHECK_FAILED",
      provider: "internal",
      papersIncluded: 0,
      error: "Unable to verify recent test email attempts. Email was not sent.",
    };
  }

  let deliveryRecord: { id: string };
  try {
    deliveryRecord = await prisma.emailDelivery.create({
      data: {
        userId: safeUserId,
        emailType: "TEST",
        recipientEmail: normalizedRecipient,
        status: "PENDING",
        provider: providerName,
        idempotencyKey,
      },
    });
  } catch (err) {
    if (isIdempotencyKeyUniqueError(err)) {
      try {
        const raced = await prisma.emailDelivery.findUnique({
          where: { idempotencyKey },
        });
        if (raced) {
          emailLogger.info("Concurrent test email attempt resolved via idempotency record", {
            operation: "sendTestEmail",
            userId: safeUserId,
            deliveryId: raced.id,
            status: raced.status,
          });
          return mapExistingDelivery(raced);
        }
      } catch (lookupErr) {
        emailLogger.error("Failed to re-read test delivery record after idempotency conflict", {
          operation: "sendTestEmail",
          userId: safeUserId,
          errorName: getErrorName(lookupErr),
          errorCode: getErrorCode(lookupErr),
        });
      }

      return {
        success: false,
        status: "PENDING_CONFLICT",
        code: "DELIVERY_IN_PROGRESS_OR_UNCERTAIN",
        provider: "internal",
        papersIncluded: 0,
        error: "A concurrent test email attempt is already in progress.",
      };
    }

    emailLogger.error("Failed to create test EmailDelivery PENDING record; aborting send", {
      operation: "sendTestEmail",
      userId: safeUserId,
      errorName: getErrorName(err),
      errorCode: getErrorCode(err),
    });
    return {
      success: false,
      status: "FAILED",
      code: "DELIVERY_RECORD_CREATE_FAILED",
      provider: "internal",
      papersIncluded: 0,
      error: "Unable to initialize delivery record. Test email was not sent.",
    };
  }

  let providerMessageId: string | null = null;
  try {
    const response = await resend.emails.send(
      {
        from,
        to: normalizedRecipient,
        subject,
        react: React.createElement(TestEmail, { recipientName, appUrl }),
      },
      { idempotencyKey }
    );

    const providerError = extractProviderError(response);
    if (providerError) {
      const safeLabel = buildSanitizedProviderErrorLabel(providerError);
      const safeErrorCode =
        typeof providerError.statusCode === "number" &&
        Number.isInteger(providerError.statusCode)
          ? `HTTP_${providerError.statusCode}`
          : sanitizeProviderToken(providerError.name);
      const definitive = isDefinitiveProviderRejection(providerError);
      const targetStatus: "FAILED" | "UNCERTAIN" = definitive ? "FAILED" : "UNCERTAIN";

      emailLogger.error(
        definitive
          ? "Email provider definitively rejected test email"
          : "Email provider returned ambiguous error for test email",
        {
          operation: "sendTestEmail",
          userId: safeUserId,
          deliveryId: deliveryRecord.id,
          provider: providerName,
          status: targetStatus,
          errorCode: safeErrorCode,
        }
      );

      const transition = await transitionFromPending(
        prisma,
        emailLogger,
        "sendTestEmail",
        safeUserId,
        deliveryRecord.id,
        targetStatus,
        { error: safeLabel }
      );

      if (transition.kind === "not_pending") {
        if (transition.existing) {
          return mapExistingDelivery(transition.existing);
        }
        return {
          success: false,
          deliveryId: deliveryRecord.id,
          status: "UNCERTAIN",
          code: "DELIVERY_STATE_CONFLICT",
          provider: providerName,
          papersIncluded: 0,
          error: "Test email state changed unexpectedly; manual review required.",
        };
      }

      if (transition.kind === "error") {
        return {
          success: false,
          deliveryId: deliveryRecord.id,
          status: "UNCERTAIN",
          code: "PROVIDER_FAILURE_STATUS_UNPERSISTED",
          provider: providerName,
          papersIncluded: 0,
          error: "Test email outcome is uncertain and status could not be persisted.",
        };
      }

      return {
        success: false,
        deliveryId: deliveryRecord.id,
        status: targetStatus,
        code: definitive ? "PROVIDER_SEND_FAILED" : "PROVIDER_OUTCOME_UNCERTAIN",
        provider: providerName,
        papersIncluded: 0,
        error: safeLabel,
      };
    }

    const validatedId = extractValidProviderMessageId(response);
    if (!validatedId) {
      emailLogger.error("Email provider returned malformed acceptance response for test email", {
        operation: "sendTestEmail",
        userId: safeUserId,
        deliveryId: deliveryRecord.id,
        provider: providerName,
        status: "UNCERTAIN",
        errorCode: "MALFORMED_PROVIDER_RESPONSE",
      });

      const transition = await transitionFromPending(
        prisma,
        emailLogger,
        "sendTestEmail",
        safeUserId,
        deliveryRecord.id,
        "UNCERTAIN",
        { error: "Provider returned an incomplete acceptance response." }
      );

      if (transition.kind === "not_pending" && transition.existing) {
        return mapExistingDelivery(transition.existing);
      }

      return {
        success: false,
        deliveryId: deliveryRecord.id,
        status: "UNCERTAIN",
        code:
          transition.kind === "error"
            ? "PROVIDER_FAILURE_STATUS_UNPERSISTED"
            : "PROVIDER_MALFORMED_RESPONSE",
        provider: providerName,
        papersIncluded: 0,
        error: "Provider returned an incomplete acceptance response; automatic resend is blocked.",
      };
    }

    providerMessageId = validatedId;
  } catch (err) {
    const safeLabel = buildSanitizedProviderErrorLabel(err);
    emailLogger.error("Ambiguous error during test email send; marking UNCERTAIN", {
      operation: "sendTestEmail",
      userId: safeUserId,
      deliveryId: deliveryRecord.id,
      provider: providerName,
      status: "UNCERTAIN",
      errorName: getErrorName(err),
      errorCode: getErrorCode(err),
    });

    const transition = await transitionFromPending(
      prisma,
      emailLogger,
      "sendTestEmail",
      safeUserId,
      deliveryRecord.id,
      "UNCERTAIN",
      { error: safeLabel }
    );

    if (transition.kind === "not_pending" && transition.existing) {
      return mapExistingDelivery(transition.existing);
    }

    return {
      success: false,
      deliveryId: deliveryRecord.id,
      status: "UNCERTAIN",
      code:
        transition.kind === "error"
          ? "PROVIDER_FAILURE_STATUS_UNPERSISTED"
          : "PROVIDER_OUTCOME_UNCERTAIN",
      provider: providerName,
      papersIncluded: 0,
      error: "Test email outcome is uncertain.",
    };
  }

  const sentTransition = await transitionFromPending(
    prisma,
    emailLogger,
    "sendTestEmail",
    safeUserId,
    deliveryRecord.id,
    "SENT",
    { providerMessageId, sentAt: new Date(nowMs) }
  );

  if (sentTransition.kind === "not_pending") {
    if (sentTransition.existing) {
      return mapExistingDelivery(sentTransition.existing);
    }
    return {
      success: false,
      deliveryId: deliveryRecord.id,
      status: "UNCERTAIN",
      code: "STATUS_UPDATE_FAILED_AFTER_ACCEPTANCE",
      provider: providerName,
      providerMessageId,
      papersIncluded: 0,
      error: "Email was accepted by the provider, but final delivery state could not be confirmed.",
    };
  }

  if (sentTransition.kind === "error") {
    return {
      success: false,
      deliveryId: deliveryRecord.id,
      status: "UNCERTAIN",
      code: "STATUS_UPDATE_FAILED_AFTER_ACCEPTANCE",
      provider: providerName,
      providerMessageId,
      papersIncluded: 0,
      error: "Email was accepted by the provider, but delivery status could not be recorded.",
    };
  }

  emailLogger.info("Test email sent", {
    operation: "sendTestEmail",
    userId: safeUserId,
    deliveryId: deliveryRecord.id,
    provider: providerName,
    providerMessageId,
  });

  return {
    success: true,
    deliveryId: deliveryRecord.id,
    status: "SENT",
    provider: providerName,
    providerMessageId,
    papersIncluded: 0,
  };
}

/**
 * Record delivered paper IDs in UserPaperDelivery to prevent future duplicates.
 */
async function recordUserPaperDeliveries(
  prisma: typeof defaultPrisma,
  emailLogger: Logger,
  userId: string,
  deliveryId: string,
  paperIds: string[]
) {
  try {
    for (const paperId of paperIds) {
      await prisma.userPaperDelivery.upsert({
        where: {
          userId_paperId: { userId, paperId },
        },
        create: {
          userId,
          paperId,
        },
        update: {
          sentAt: new Date(),
        },
      });
    }
  } catch (err) {
    emailLogger.warn("Failed to record UserPaperDelivery records", {
      operation: "recordUserPaperDeliveries",
      userId,
      deliveryId,
      paperCount: paperIds.length,
      errorName: getErrorName(err),
      errorCode: getErrorCode(err),
    });
  }
}
