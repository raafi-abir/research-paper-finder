"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import React, { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { PasswordInput } from "./PasswordInput";
import { AuthStatusBanner } from "./AuthStatusBanner";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { mapAuthErrorMessage, ResetPasswordSchema } from "@/lib/auth/validation";

interface ResetPasswordFormProps {
  authConfigured: boolean;
  hasRecoverySession: boolean;
  invalidLink: boolean;
}

export const ResetPasswordForm: React.FC<ResetPasswordFormProps> = ({
  authConfigured,
  hasRecoverySession,
  invalidLink,
}) => {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{
    password?: string;
    confirmPassword?: string;
  }>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!authConfigured) {
    return (
      <div className="w-full max-w-md bg-white border border-slate-200/80 rounded-2xl p-8 md:p-10 shadow-sm space-y-6">
        <div className="space-y-2 text-center">
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Update password.
          </h1>
        </div>
        <AuthStatusBanner
          variant="error"
          title="Authentication unavailable"
          message="Supabase Auth is not configured for this environment yet."
        />
        <Link
          href="/login"
          className="block text-center text-xs font-semibold text-slate-900 underline underline-offset-4"
        >
          Back to sign in
        </Link>
      </div>
    );
  }

  if (invalidLink || !hasRecoverySession) {
    return (
      <div className="w-full max-w-md bg-white border border-slate-200/80 rounded-2xl p-8 md:p-10 shadow-sm space-y-6">
        <div className="space-y-2 text-center">
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Link expired or invalid.
          </h1>
          <p className="text-xs text-slate-500 leading-relaxed">
            For your security, password recovery links can only be used once and expire after a
            short window.
          </p>
        </div>
        <AuthStatusBanner
          variant="error"
          message="Please request a fresh password reset email to continue."
        />
        <Link
          href="/forgot-password"
          className="block w-full text-center bg-slate-900 text-white text-sm font-medium py-3 rounded-md hover:bg-slate-800 transition-colors"
        >
          Request a new reset link
        </Link>
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFieldErrors({});
    setErrorMessage(null);

    const parsed = ResetPasswordSchema.safeParse({ password, confirmPassword });
    if (!parsed.success) {
      const flattened = parsed.error.flatten().fieldErrors;
      setFieldErrors({
        password: flattened.password?.[0],
        confirmPassword: flattened.confirmPassword?.[0],
      });
      return;
    }

    setIsSubmitting(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.updateUser({
        password: parsed.data.password,
      });

      if (error) {
        setErrorMessage(mapAuthErrorMessage(error, "reset"));
        return;
      }

      setPassword("");
      setConfirmPassword("");
      setSuccess(true);
    } catch (err) {
      setErrorMessage(mapAuthErrorMessage(err, "reset"));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="w-full max-w-md bg-white border border-slate-200/80 rounded-2xl p-8 md:p-10 shadow-sm space-y-7">
      <div className="space-y-2 text-center">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Choose a new password.
        </h1>
        <p className="text-xs text-slate-500 leading-relaxed">
          Enter a strong password to secure your PaperScout account.
        </p>
      </div>

      {errorMessage && <AuthStatusBanner variant="error" message={errorMessage} />}

      {success ? (
        <div className="space-y-5">
          <AuthStatusBanner
            variant="success"
            title="Password updated"
            message="Your password has been changed successfully."
          />
          <Button
            type="button"
            variant="primary"
            className="w-full py-3"
            onClick={() => {
              router.push("/dashboard");
              router.refresh();
            }}
          >
            Continue to dashboard
          </Button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-5" noValidate>
          <PasswordInput
            label="New password"
            name="password"
            autoComplete="new-password"
            placeholder="Create a new password"
            helperText="At least 8 characters with letters and numbers."
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={fieldErrors.password}
            disabled={isSubmitting}
            required
          />

          <PasswordInput
            label="Confirm password"
            name="confirmPassword"
            autoComplete="new-password"
            placeholder="Re-enter your new password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            error={fieldErrors.confirmPassword}
            disabled={isSubmitting}
            required
          />

          <Button
            type="submit"
            variant="primary"
            className="w-full py-3 gap-2"
            disabled={isSubmitting}
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Updating password…
              </>
            ) : (
              "Update password"
            )}
          </Button>
        </form>
      )}
    </div>
  );
};
