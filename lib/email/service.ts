// lib/email/service.ts
import * as React from "react";
import { randomUUID } from "crypto";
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
const CONTROL_CHAR_PATTERN = /[\r\n\u0000-\u001F\u007F]/;
const SAFE_TOKEN_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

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
    ) => Promise<{
      data?: { id?: string | null } | null;
      error?: { message?: string; name?: string; statusCode?: number } | null;
    }>;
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

function validateSafeUserId(rawUserId: unknown): string | null {
  if (typeof rawUserId !== "string") return null;
  if (CONTROL_CHAR_PATTERN.test(rawUserId)) return null;
  const trimmed = rawUserId.trim();
  if (!trimmed || trimmed.length > 128) return null;
  return trimmed;
}

/**
 * Resolves and namespaces the delivery idempotency key by `userId`.
 * Rejects whitespace-only, control-character, or oversized custom keys so one
 * user cannot collide with another user's idempotency namespace.
 */
function resolveNamespacedIdempotencyKey(
  userId: string,
  customKey: unknown
): { ok: true; key: string } | { ok: false; error: string } {
  const todayDate = new Date().toISOString().slice(0, 10);
  if (customKey === undefined) {
    const defaultKey = `research-digest/${userId}/${todayDate}`;
    if (defaultKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      return { ok: false, error: "Generated idempotency key exceeds maximum length." };
    }
    return { ok: true, key: defaultKey };
  }

  if (typeof customKey !== "string" || CONTROL_CHAR_PATTERN.test(customKey)) {
    return { ok: false, error: "Invalid idempotency key format." };
  }

  const trimmed = customKey.trim();
  if (!trimmed) {
    return { ok: false, error: "Idempotency key cannot be empty or whitespace." };
  }

  const prefix = `research-digest/${userId}/`;
  const namespaced = trimmed.startsWith(prefix) ? trimmed : `${prefix}custom/${trimmed}`;
  if (namespaced.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    return {
      ok: false,
      error: `Idempotency key must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters after namespacing.`,
    };
  }
  return { ok: true, key: namespaced };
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

  const keyResolution = resolveNamespacedIdempotencyKey(safeUserId, options.idempotencyKey);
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
  const providerName =
    deps?.resendConfigured === false
      ? "mock"
      : deps?.resendConfigured === true || isResendConfigured() || Boolean(resend)
      ? "resend"
      : "mock";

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

    if (response.error) {
      const safeLabel = buildSanitizedProviderErrorLabel(response.error);
      const safeErrorCode =
        typeof response.error.statusCode === "number" &&
        Number.isInteger(response.error.statusCode)
          ? `HTTP_${response.error.statusCode}`
          : sanitizeProviderToken(response.error.name);
      const definitive = isDefinitiveProviderRejection(response.error);
      const targetStatus: "FAILED" | "UNCERTAIN" = definitive ? "FAILED" : "UNCERTAIN";

      emailLogger.error(
        definitive
          ? "Email provider definitively rejected research digest"
          : "Email provider returned ambiguous error for research digest",
        {
          operation: "sendResearchDigest",
          userId: safeUserId,
          deliveryId: deliveryRecord.id,
          provider: "resend",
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
          provider: "resend",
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
          provider: "resend",
          papersIncluded: paperIds.length,
          error: "Digest delivery outcome is uncertain and status persistence failed; manual review required.",
        };
      }

      return {
        success: false,
        deliveryId: deliveryRecord.id,
        status: targetStatus,
        code: definitive ? "PROVIDER_SEND_FAILED" : "PROVIDER_OUTCOME_UNCERTAIN",
        provider: "resend",
        papersIncluded: paperIds.length,
        error: safeLabel,
      };
    }

    providerMessageId = response.data?.id ?? null;
  } catch (sendError) {
    // Transport errors, aborts, timeouts, and dropped responses have unknown acceptance.
    const safeLabel = buildSanitizedProviderErrorLabel(sendError);
    emailLogger.error("Ambiguous error during research digest send; marking UNCERTAIN", {
      operation: "sendResearchDigest",
      userId: safeUserId,
      deliveryId: deliveryRecord.id,
      provider: "resend",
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
      provider: "resend",
      papersIncluded: paperIds.length,
      error: "Digest delivery outcome is uncertain; automatic resend is blocked.",
    };
  }

  // 8. Provider accepted — conditionally transition PENDING -> SENT.
  const sentTransition = await transitionFromPending(
    prisma,
    emailLogger,
    "sendResearchDigest",
    safeUserId,
    deliveryRecord.id,
    "SENT",
    { providerMessageId, sentAt: new Date() }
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
      provider: "resend",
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
      provider: "resend",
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
    provider: "resend",
    paperCount: paperIds.length,
    providerMessageId,
  });

  return {
    success: true,
    deliveryId: deliveryRecord.id,
    status: "SENT",
    provider: "resend",
    providerMessageId,
    papersIncluded: paperIds.length,
  };
}

/**
 * Send a verification test email strictly to a validated, server-verified recipient.
 * Applies the same fail-closed provider-config, 4xx-vs-ambiguous classification,
 * conditional PENDING transition, provider-level Idempotency-Key, and PII-free logging.
 */
export async function sendTestEmail(
  userId: string,
  verifiedRecipientEmail: string,
  recipientName = "Researcher",
  deps?: EmailServiceDeps
): Promise<EmailDeliveryResult> {
  const prisma = deps?.db ?? defaultPrisma;
  const emailLogger = deps?.logger ?? defaultEmailLogger;
  const isProd = deps?.isProduction ?? isProductionEnv();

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
  const providerName =
    deps?.resendConfigured === false
      ? "mock"
      : deps?.resendConfigured === true || isResendConfigured() || Boolean(resend)
      ? "resend"
      : "mock";

  const idempotencyKey = `test-email/${safeUserId}/${randomUUID()}`;
  const subject = "PaperScout — Email Delivery Verification";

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

    if (response.error) {
      const safeLabel = buildSanitizedProviderErrorLabel(response.error);
      const safeErrorCode =
        typeof response.error.statusCode === "number" &&
        Number.isInteger(response.error.statusCode)
          ? `HTTP_${response.error.statusCode}`
          : sanitizeProviderToken(response.error.name);
      const definitive = isDefinitiveProviderRejection(response.error);
      const targetStatus: "FAILED" | "UNCERTAIN" = definitive ? "FAILED" : "UNCERTAIN";

      emailLogger.error(
        definitive
          ? "Email provider definitively rejected test email"
          : "Email provider returned ambiguous error for test email",
        {
          operation: "sendTestEmail",
          userId: safeUserId,
          deliveryId: deliveryRecord.id,
          provider: "resend",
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
          provider: "resend",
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
          provider: "resend",
          papersIncluded: 0,
          error: "Test email outcome is uncertain and status could not be persisted.",
        };
      }

      return {
        success: false,
        deliveryId: deliveryRecord.id,
        status: targetStatus,
        code: definitive ? "PROVIDER_SEND_FAILED" : "PROVIDER_OUTCOME_UNCERTAIN",
        provider: "resend",
        papersIncluded: 0,
        error: safeLabel,
      };
    }

    providerMessageId = response.data?.id ?? null;
  } catch (err) {
    const safeLabel = buildSanitizedProviderErrorLabel(err);
    emailLogger.error("Ambiguous error during test email send; marking UNCERTAIN", {
      operation: "sendTestEmail",
      userId: safeUserId,
      deliveryId: deliveryRecord.id,
      provider: "resend",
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
      provider: "resend",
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
    { providerMessageId, sentAt: new Date() }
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
      provider: "resend",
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
      provider: "resend",
      providerMessageId,
      papersIncluded: 0,
      error: "Email was accepted by the provider, but delivery status could not be recorded.",
    };
  }

  emailLogger.info("Test email sent", {
    operation: "sendTestEmail",
    userId: safeUserId,
    deliveryId: deliveryRecord.id,
    provider: "resend",
    providerMessageId,
  });

  return {
    success: true,
    deliveryId: deliveryRecord.id,
    status: "SENT",
    provider: "resend",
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
