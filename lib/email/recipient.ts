import { z } from "zod";
import { InvalidRecipientError } from "@/lib/services/errors";

const CONTROL_CHAR_PATTERN = /[\r\n\u0000-\u001F\u007F]/;

const RecipientEmailSchema = z
  .string()
  .refine((value) => !CONTROL_CHAR_PATTERN.test(value), {
    message: "Recipient email contains invalid control characters.",
  })
  .transform((value) => value.trim())
  .pipe(z.string().min(1).max(254).email())
  .transform((value) => value.toLowerCase());

/**
 * Validates and normalizes a trusted server-side verified recipient email.
 * Rejects raw CR/LF/NUL/ASCII control characters/DEL BEFORE trimming, then
 * enforces length, email syntax, and lowercasing.
 */
export function normalizeAndValidateRecipientEmail(raw: unknown): string {
  const parsed = RecipientEmailSchema.safeParse(raw);
  if (!parsed.success) {
    throw new InvalidRecipientError();
  }
  return parsed.data;
}
