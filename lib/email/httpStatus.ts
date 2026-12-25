import { NextResponse } from "next/server";
import type { EmailDeliveryResult } from "./types";

export interface EmailHttpMapping {
  status: number;
  body: {
    success: boolean;
    status: EmailDeliveryResult["status"];
    code?: string;
    papersIncluded?: number;
    deliveryId?: string;
    providerMessageId?: string | null;
    error?: string;
  };
}

/**
 * Deliberately maps EmailDeliveryResult outcomes and stable service error codes
 * to accurate HTTP status codes.
 *
 * Security invariants:
 * - Never maps UNCERTAIN outcomes to HTTP 200.
 * - Never collapses input errors, opt-out state, DB failures, or prior-attempt
 *   conflicts into HTTP 502 provider failures.
 * - Keeps error messages sanitized and stable.
 */
export function mapEmailDeliveryResultToHttp(
  result: EmailDeliveryResult,
  fallbackError: string,
  options?: { includePapersIncluded?: boolean }
): EmailHttpMapping {
  const includePapers = options?.includePapersIncluded ?? false;

  const buildBody = (success: boolean, error?: string): EmailHttpMapping["body"] => ({
    success,
    status: result.status,
    code: result.code,
    ...(includePapers ? { papersIncluded: result.papersIncluded } : {}),
    deliveryId: result.deliveryId,
    providerMessageId: result.providerMessageId,
    ...(success ? {} : { error: error ?? result.error ?? fallbackError }),
  });

  // 1. Input validation errors -> 400
  if (
    result.code === "INVALID_USER_ID" ||
    result.code === "INVALID_IDEMPOTENCY_KEY" ||
    result.code === "INVALID_RECIPIENT"
  ) {
    return { status: 400, body: buildBody(false) };
  }

  // 2. Explicit opt-out client-preference state -> 409 (not a provider failure or false send)
  if (result.code === "DIGEST_OPTED_OUT") {
    return {
      status: 409,
      body: buildBody(false, "Digest delivery is disabled in user preferences."),
    };
  }

  // 3. Cooldown on repeated test emails -> 429
  if (result.code === "TEST_EMAIL_COOLDOWN") {
    return { status: 429, body: buildBody(false) };
  }

  // 4. Service / database / provider configuration unavailability -> 503
  if (
    result.code === "PROVIDER_NOT_CONFIGURED" ||
    result.code === "OPT_OUT_CHECK_FAILED" ||
    result.code === "IDEMPOTENCY_CHECK_FAILED" ||
    result.code === "DELIVERY_RECORD_CREATE_FAILED"
  ) {
    return { status: 503, body: buildBody(false) };
  }

  // 5. Existing active/failed delivery conflicts -> 409 (not a fresh 502)
  if (
    result.status === "PENDING_CONFLICT" ||
    result.code === "TEST_EMAIL_ACTIVE_ATTEMPT" ||
    result.code === "PREVIOUS_DELIVERY_FAILED"
  ) {
    return { status: 409, body: buildBody(false) };
  }

  // 6. Ambiguous/uncertain outcomes and provider rejections -> 502 (NEVER 200)
  if (
    result.status === "UNCERTAIN" ||
    result.code === "TEST_EMAIL_UNCERTAIN_ATTEMPT" ||
    result.code === "PROVIDER_OUTCOME_UNCERTAIN" ||
    result.code === "PROVIDER_MALFORMED_RESPONSE" ||
    result.code === "STATUS_UPDATE_FAILED_AFTER_ACCEPTANCE" ||
    result.code === "PROVIDER_FAILURE_STATUS_UNPERSISTED" ||
    result.code === "DELIVERY_STATE_CONFLICT" ||
    result.code === "PROVIDER_SEND_FAILED" ||
    result.status === "FAILED"
  ) {
    return { status: 502, body: buildBody(false) };
  }

  // 7. Verified successful SENT (or ALREADY_SENT) and non-opt-out SKIPPED (no papers / non-prod mock) -> 200
  if (result.success && (result.status === "SENT" || result.status === "SKIPPED")) {
    return { status: 200, body: buildBody(true) };
  }

  // Fail closed for any unexpected result combination.
  return { status: 502, body: buildBody(false) };
}

export function mapEmailDeliveryToHttpResponse(
  result: EmailDeliveryResult,
  fallbackError: string,
  options?: { includePapersIncluded?: boolean }
): NextResponse {
  const mapped = mapEmailDeliveryResultToHttp(result, fallbackError, options);
  return NextResponse.json(mapped.body, {
    status: mapped.status,
    ...(mapped.status >= 400 ? { headers: { "Cache-Control": "no-store" } } : {}),
  });
}
