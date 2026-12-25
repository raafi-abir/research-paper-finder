"use client";

import Link from "next/link";
import React, { useState } from "react";
import { Loader2 } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { AuthStatusBanner } from "./AuthStatusBanner";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { ForgotPasswordSchema, mapAuthErrorMessage } from "@/lib/auth/validation";

interface ForgotPasswordFormProps {
  authConfigured: boolean;
}

export const ForgotPasswordForm: React.FC<ForgotPasswordFormProps> = ({
  authConfigured,
}) => {
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFieldError(null);
    setErrorMessage(null);

    if (!authConfigured) {
      setErrorMessage("Supabase Auth is not configured for this environment yet.");
      return;
    }

    const parsed = ForgotPasswordSchema.safeParse({ email });
    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message || "Please enter a valid email address.");
      return;
    }

    setIsSubmitting(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const redirectTo = `${window.location.origin}/auth/callback?next=/reset-password`;
      const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email, {
        redirectTo,
      });

      if (error) {
        const lower = error.message.toLowerCase();
        if (lower.includes("rate limit") || lower.includes("network") || lower.includes("timeout")) {
          setErrorMessage(mapAuthErrorMessage(error, "recovery"));
          return;
        }
      }

      // Always show non-enumerating success copy unless rate-limited or unreachable.
      setSubmitted(true);
    } catch (err) {
      setErrorMessage(mapAuthErrorMessage(err, "recovery"));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="w-full max-w-md bg-white border border-slate-200/80 rounded-2xl p-8 md:p-10 shadow-sm space-y-7">
      <div className="space-y-2 text-center">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Reset your password.
        </h1>
        <p className="text-xs text-slate-500 leading-relaxed">
          Enter your email address and we&apos;ll send you a secure recovery link.
        </p>
      </div>

      {!authConfigured && (
        <AuthStatusBanner
          variant="error"
          title="Authentication unavailable"
          message="Supabase Auth is not configured for this environment yet."
        />
      )}

      {errorMessage && <AuthStatusBanner variant="error" message={errorMessage} />}

      {submitted ? (
        <div className="space-y-5">
          <AuthStatusBanner
            variant="success"
            title="Check your email"
            message="If an account exists for that email address, you'll receive a password reset link shortly."
          />
          <Link
            href="/login"
            className="block text-center text-xs font-semibold text-slate-900 underline underline-offset-4 hover:text-slate-700"
          >
            Back to sign in
          </Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-5" noValidate>
          <Input
            label="Email"
            type="email"
            name="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={fieldError ?? undefined}
            disabled={isSubmitting || !authConfigured}
            required
          />

          <Button
            type="submit"
            variant="primary"
            className="w-full py-3 gap-2"
            disabled={isSubmitting || !authConfigured}
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Sending reset link…
              </>
            ) : (
              "Send reset link"
            )}
          </Button>
        </form>
      )}

      {!submitted && (
        <p className="text-center text-xs text-slate-500">
          Remembered your password?{" "}
          <Link href="/login" className="text-slate-900 font-semibold hover:underline">
            Sign in
          </Link>
        </p>
      )}
    </div>
  );
};
