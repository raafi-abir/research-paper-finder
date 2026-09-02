// lib/email/resend.ts
import { Resend } from "resend";

let resendInstance: Resend | null = null;

/**
 * Get or initialize the singleton Resend client.
 */
export function getResendClient(): Resend | null {
  if (resendInstance) return resendInstance;

  const apiKey = process.env.RESEND_API_KEY;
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
  const senderName = process.env.RESEND_FROM_NAME || "PaperScout";
  const fromEmail = process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev";

  return {
    from: `${senderName} <${fromEmail}>`,
    senderName,
  };
}

/**
 * Check whether Resend is configured with a valid API key.
 */
export function isResendConfigured(): boolean {
  const apiKey = process.env.RESEND_API_KEY;
  return Boolean(apiKey && apiKey.trim().length > 0);
}
