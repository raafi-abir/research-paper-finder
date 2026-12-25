"use client";

import Link from "next/link";
import React, { useState } from "react";
import { Loader2, MailCheck } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { PasswordInput } from "./PasswordInput";
import { AuthStatusBanner } from "./AuthStatusBanner";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { mapAuthErrorMessage, SignupSchema } from "@/lib/auth/validation";

interface SignupFormProps {
  authConfigured: boolean;
}

export const SignupForm: React.FC<SignupFormProps> = ({ authConfigured }) => {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{
    name?: string;
    email?: string;
    password?: string;
  }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [resendMessage, setResendMessage] = useState<string | null>(null);
  const [resendError, setResendError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFieldErrors({});
    setFormError(null);

    if (!authConfigured) {
      setFormError(
        "Supabase Auth is not configured for this environment yet. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or NEXT_PUBLIC_SUPABASE_ANON_KEY) to enable registration."
      );
      return;
    }

    const parsed = SignupSchema.safeParse({ name, email, password });
    if (!parsed.success) {
      const flattened = parsed.error.flatten().fieldErrors;
      setFieldErrors({
        name: flattened.name?.[0],
        email: flattened.email?.[0],
        password: flattened.password?.[0],
      });
      return;
    }

    setIsSubmitting(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const emailRedirectTo = `${window.location.origin}/auth/callback?next=/profile`;

      const { error } = await supabase.auth.signUp({
        email: parsed.data.email,
        password: parsed.data.password,
        options: {
          emailRedirectTo,
          data: {
            full_name: parsed.data.name,
          },
        },
      });

      if (error) {
        const lower = error.message.toLowerCase();
        if (lower.includes("already registered") || lower.includes("already exists")) {
          // Non-enumerating confirmation state: avoid revealing account existence.
          setPendingEmail(parsed.data.email);
          return;
        }
        setFormError(mapAuthErrorMessage(error, "signup"));
        return;
      }

      // Do not automatically grant protected access or create Prisma User records here.
      // Users must verify their email first; Supabase may also return an obfuscated user
      // object with empty identities when email confirmation is enabled for existing emails.
      setPendingEmail(parsed.data.email);
      setPassword("");
    } catch (err) {
      setFormError(mapAuthErrorMessage(err, "signup"));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResend = async () => {
    if (!pendingEmail || !authConfigured) return;
    setIsResending(true);
    setResendMessage(null);
    setResendError(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.resend({
        type: "signup",
        email: pendingEmail,
        options: {
          emailRedirectTo: `${window.location.origin}/auth/callback?next=/profile`,
        },
      });
      if (error) {
        setResendError(mapAuthErrorMessage(error, "verify"));
        return;
      }
      setResendMessage("Verification email requested. Please check your inbox and spam folder.");
    } catch (err) {
      setResendError(mapAuthErrorMessage(err, "verify"));
    } finally {
      setIsResending(false);
    }
  };

  if (pendingEmail) {
    return (
      <div className="w-full max-w-md bg-white border border-slate-200/80 rounded-2xl p-8 md:p-10 shadow-sm space-y-6 text-center">
        <div className="w-12 h-12 mx-auto rounded-full bg-slate-100 flex items-center justify-center text-slate-700">
          <MailCheck className="w-6 h-6" />
        </div>
        <div className="space-y-2">
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Check your inbox.
          </h1>
          <p className="text-xs text-slate-600 leading-relaxed">
            If <span className="font-semibold text-slate-900">{pendingEmail}</span> is eligible for
            registration, we&apos;ve sent a verification link. Open it to activate your account
            before accessing PaperScout.
          </p>
        </div>

        {resendMessage && <AuthStatusBanner variant="success" message={resendMessage} />}
        {resendError && <AuthStatusBanner variant="error" message={resendError} />}

        <div className="space-y-3">
          <Button
            type="button"
            variant="outline"
            className="w-full py-2.5 gap-2"
            onClick={handleResend}
            disabled={isResending}
          >
            {isResending ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Sending…
              </>
            ) : (
              "Resend verification email"
            )}
          </Button>
          <Link
            href="/login"
            className="block text-xs text-slate-600 hover:text-slate-900 font-medium underline underline-offset-4"
          >
            Return to sign in
          </Link>
        </div>

        <p className="text-[11px] text-slate-400">
          Already have an account? Try signing in or using password recovery.
        </p>
      </div>
    );
  }

  return (
    <div className="w-full max-w-md bg-white border border-slate-200/80 rounded-2xl p-8 md:p-10 shadow-sm space-y-7">
      <div className="space-y-2 text-center">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Start your research feed.
        </h1>
        <p className="text-xs text-slate-500 leading-relaxed">
          Create your account and verify your email to get started.
        </p>
      </div>

      {!authConfigured && (
        <AuthStatusBanner
          variant="error"
          title="Authentication unavailable"
          message="Supabase Auth is not configured for this environment yet. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or NEXT_PUBLIC_SUPABASE_ANON_KEY) to enable registration."
        />
      )}

      {formError && <AuthStatusBanner variant="error" message={formError} />}

      <form onSubmit={handleSubmit} className="space-y-5" noValidate>
        <Input
          label="Name"
          name="name"
          autoComplete="name"
          placeholder="Your name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={fieldErrors.name}
          disabled={isSubmitting || !authConfigured}
          required
        />

        <Input
          label="Email"
          type="email"
          name="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={fieldErrors.email}
          disabled={isSubmitting || !authConfigured}
          required
        />

        <PasswordInput
          label="Password"
          name="password"
          autoComplete="new-password"
          placeholder="Create a password"
          helperText="At least 8 characters with letters and numbers."
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={fieldErrors.password}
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
              Creating account…
            </>
          ) : (
            "Create account"
          )}
        </Button>
      </form>

      <p className="text-center text-xs text-slate-500">
        Already have an account?{" "}
        <Link href="/login" className="text-slate-900 font-semibold hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  );
};
