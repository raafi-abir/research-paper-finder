import { z } from "zod";

export const PasswordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters long")
  .max(128, "Password must be 128 characters or fewer")
  .regex(/[A-Za-z]/, "Password must include at least one letter")
  .regex(/[0-9]/, "Password must include at least one number");

export const EmailSchema = z
  .string()
  .trim()
  .min(1, "Email address is required")
  .email("Please enter a valid email address")
  .max(254, "Email address is too long")
  .transform((value) => value.toLowerCase());

export const SignupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Please enter your name (at least 2 characters)")
    .max(100, "Name must be 100 characters or fewer"),
  email: EmailSchema,
  password: PasswordSchema,
});

export const LoginSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1, "Password is required").max(128, "Password is too long"),
});

export const ForgotPasswordSchema = z.object({
  email: EmailSchema,
});

export const ResetPasswordSchema = z
  .object({
    password: PasswordSchema,
    confirmPassword: z.string().min(1, "Please confirm your password"),
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ["confirmPassword"],
    message: "Passwords do not match",
  });

export type SignupInput = z.infer<typeof SignupSchema>;
export type LoginInput = z.infer<typeof LoginSchema>;
export type ForgotPasswordInput = z.infer<typeof ForgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof ResetPasswordSchema>;

const AUTH_LOOP_PREFIXES = [
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/auth/",
  "/api/",
];

/**
 * Validates a return/redirect URL to prevent open-redirect vulnerabilities
 * and redirect loops back into authentication routes.
 * Only relative single-slash application paths are allowed.
 */
export function sanitizeReturnTo(
  raw: string | null | undefined,
  fallback = "/dashboard"
): string {
  if (!raw || typeof raw !== "string") {
    return fallback;
  }

  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return fallback;
  }

  // Reject backslashes, control characters, and schemes.
  if (trimmed.includes("\\") || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    return fallback;
  }

  // Guard against percent-encoded protocol-relative prefixes (e.g., /%2f/evil.com or /%5cevil.com).
  let decodedPrefix = trimmed;
  try {
    decodedPrefix = decodeURIComponent(trimmed);
  } catch {
    return fallback;
  }

  if (
    !decodedPrefix.startsWith("/") ||
    decodedPrefix.startsWith("//") ||
    decodedPrefix.includes("\\") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decodedPrefix.slice(1))
  ) {
    return fallback;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, "http://paperscout.local");
  } catch {
    return fallback;
  }

  if (parsed.origin !== "http://paperscout.local") {
    return fallback;
  }

  const normalizedPath = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  if (AUTH_LOOP_PREFIXES.some((prefix) => parsed.pathname === prefix || parsed.pathname.startsWith(prefix))) {
    return fallback;
  }

  return normalizedPath;
}

export function isEmailVerified(
  user: { email_confirmed_at?: string | null; confirmed_at?: string | null } | null | undefined
): boolean {
  if (!user) return false;
  return Boolean(user.email_confirmed_at || user.confirmed_at);
}

export type AuthErrorContext = "login" | "signup" | "recovery" | "reset" | "verify";

/**
 * Converts Supabase / network errors into safe, non-enumerating user-facing messages.
 * Never exposes internal stack traces, tokens, or raw provider payloads.
 */
export function mapAuthErrorMessage(error: unknown, context: AuthErrorContext): string {
  const rawMessage =
    error && typeof error === "object" && "message" in error && typeof error.message === "string"
      ? error.message.toLowerCase()
      : "";

  if (
    rawMessage.includes("rate limit") ||
    rawMessage.includes("too many requests") ||
    rawMessage.includes("email rate limit")
  ) {
    return "Too many attempts right now. Please wait a few minutes and try again.";
  }

  if (
    rawMessage.includes("network") ||
    rawMessage.includes("fetch failed") ||
    rawMessage.includes("timeout")
  ) {
    return "Unable to reach the authentication service. Please check your connection and try again.";
  }

  if (context === "login") {
    if (rawMessage.includes("email not confirmed")) {
      return "Please verify your email address before signing in.";
    }
    if (
      rawMessage.includes("invalid login credentials") ||
      rawMessage.includes("invalid credentials")
    ) {
      return "Incorrect email or password. Please try again.";
    }
    return "We couldn't sign you in right now. Please verify your credentials and try again.";
  }

  if (context === "signup") {
    if (rawMessage.includes("password")) {
      return "Please choose a stronger password (at least 8 characters with letters and numbers).";
    }
    if (rawMessage.includes("already registered") || rawMessage.includes("already exists")) {
      // Avoid unnecessary account enumeration.
      return "If this email can be registered, we sent a verification link. If you already have an account, try signing in or resetting your password.";
    }
    return "We couldn't complete registration right now. Please try again.";
  }

  if (context === "recovery") {
    return "If an account exists for that email address, you'll receive a password reset link shortly.";
  }

  if (context === "reset") {
    if (rawMessage.includes("same password") || rawMessage.includes("different from the old")) {
      return "Please choose a new password that differs from your current password.";
    }
    if (rawMessage.includes("expired") || rawMessage.includes("session missing")) {
      return "This recovery link has expired or is invalid. Please request a new password reset email.";
    }
    return "We couldn't update your password right now. Please try again.";
  }

  return "Unable to resend the verification email right now. Please try again shortly.";
}
