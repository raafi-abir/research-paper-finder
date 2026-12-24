// lib/email/resend.ts
import { Resend } from "resend";
import { getResendEnvConfig } from "@/lib/env";

let resendInstance: Resend | null = null;

/**
 * Get or initialize the singleton Resend client.
 */
export function getResendClient(): Resend | null {
  if (resendInstance) return resendInstance;

  const { apiKey } = getResendEnvConfig();
  if (!apiKey || apiKey.trim() === "") {
    return null;
  }

  resendInstance = new Resend(apiKey);
  return resendInstance;
}

/**
 * Get the configured sender email address and name.
 */
export function getSenderEmail(): { from: string; senderName: string } {
  const { fromName: senderName, fromEmail } = getResendEnvConfig();

  return {
    from: `${senderName} <${fromEmail}>`,
    senderName,
  };
}

/**
 * Check whether Resend is configured with a valid API key.
 */
export function isResendConfigured(): boolean {
  const { apiKey } = getResendEnvConfig();
  return Boolean(apiKey && apiKey.trim().length > 0);
}
