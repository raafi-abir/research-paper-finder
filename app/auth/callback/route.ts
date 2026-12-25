import { NextRequest, NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { getSupabaseConfigStatus } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isEmailVerified, sanitizeReturnTo } from "@/lib/auth/validation";
import { buildSafeRelativeCallbackLocation } from "@/lib/auth/redirect";
import { createLogger } from "@/lib/logger";

const callbackLogger = createLogger("auth.callback");

const ALLOWED_OTP_TYPES = new Set<EmailOtpType>([
  "signup",
  "invite",
  "magiclink",
  "recovery",
  "email_change",
  "email",
]);

function buildRedirect(destination: string): NextResponse {
  const safeDestination = buildSafeRelativeCallbackLocation(destination);

  return new NextResponse(null, {
    status: 307,
    headers: {
      Location: safeDestination,
      "Cache-Control": "no-store",
    },
  });
}

/**
 * Handles Supabase Auth email verification, PKCE code exchange, and password
 * recovery callback redirects on the server.
 *
 * Uses relative 307 Location headers so reverse proxies and -H 0.0.0.0 dev
 * servers never leak internal bind addresses (e.g. http://0.0.0.0:3000) or
 * trust spoofable Host/X-Forwarded-Host headers.
 * Never logs authorization codes, token hashes, or session tokens.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams } = request.nextUrl;
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const rawType = searchParams.get("type");
  const errorParam = searchParams.get("error");
  const isRecovery = rawType === "recovery" || searchParams.get("next") === "/reset-password";
  const safeNext = sanitizeReturnTo(searchParams.get("next"), "/dashboard");

  const config = getSupabaseConfigStatus();
  if (!config.configured) {
    return buildRedirect("/login?error=auth_unconfigured");
  }

  if (errorParam) {
    callbackLogger.warn("Auth callback returned provider error", {
      flow: isRecovery ? "recovery" : "verify",
    });
    return buildRedirect(
      isRecovery ? "/reset-password?error=invalid_link" : "/login?error=verification_failed"
    );
  }

  try {
    const supabase = await createSupabaseServerClient();

    if (code) {
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        callbackLogger.warn("PKCE code exchange failed", {
          flow: isRecovery ? "recovery" : "verify",
          status: error.status,
        });
        return buildRedirect(
          isRecovery ? "/reset-password?error=invalid_link" : "/login?error=verification_failed"
        );
      }

      if (isRecovery) {
        return buildRedirect("/reset-password");
      }

      if (data.user && !isEmailVerified(data.user)) {
        return buildRedirect("/verify-email");
      }

      return buildRedirect(safeNext);
    }

    if (tokenHash && rawType && ALLOWED_OTP_TYPES.has(rawType as EmailOtpType)) {
      const otpType = rawType as EmailOtpType;
      const { data, error } = await supabase.auth.verifyOtp({
        type: otpType,
        token_hash: tokenHash,
      });

      if (error) {
        callbackLogger.warn("OTP verification failed", {
          flow: otpType,
          status: error.status,
        });
        return buildRedirect(
          otpType === "recovery"
            ? "/reset-password?error=invalid_link"
            : "/login?error=verification_failed"
        );
      }

      if (otpType === "recovery") {
        return buildRedirect("/reset-password");
      }

      if (data.user && !isEmailVerified(data.user)) {
        return buildRedirect("/verify-email");
      }

      return buildRedirect(safeNext);
    }

    return buildRedirect(
      isRecovery ? "/reset-password?error=invalid_link" : "/login?error=verification_failed"
    );
  } catch {
    callbackLogger.error("Unexpected auth callback failure", {
      flow: isRecovery ? "recovery" : "verify",
    });
    return buildRedirect(
      isRecovery ? "/reset-password?error=invalid_link" : "/login?error=verification_failed"
    );
  }
}
