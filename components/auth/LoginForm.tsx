"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import React, { useState } from "react";
import { Loader2 } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { PasswordInput } from "./PasswordInput";
import { AuthStatusBanner } from "./AuthStatusBanner";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import {
  isEmailVerified,
  LoginSchema,
  mapAuthErrorMessage,
  sanitizeReturnTo,
} from "@/lib/auth/validation";

interface LoginFormProps {
  authConfigured: boolean;
  nextPath?: string | null;
  initialError?: string | null;
}

const INITIAL_ERROR_MESSAGES: Record<string, { title: string; message: string }> = {
  auth_unconfigured: {
    title: "Authentication unavailable",
    message:
      "Supabase Auth is not configured for this environment yet. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or NEXT_PUBLIC_SUPABASE_ANON_KEY) to enable sign-in.",
  },
  session_error: {
    title: "Session could not be verified",
    message: "Please sign in again to continue.",
  },
  verification_failed: {
    title: "Verification link expired or invalid",
    message:
      "That confirmation link could not be verified. Sign in or request a new verification email.",
  },
};

export const LoginForm: React.FC<LoginFormProps> = ({
  authConfigured,
  nextPath,
  initialError,
}) => {
  const router = useRouter();
  const safeNext = sanitizeReturnTo(nextPath, "/dashboard");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [needsVerification, setNeedsVerification] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const bannerFromQuery = initialError ? INITIAL_ERROR_MESSAGES[initialError] : undefined;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFieldErrors({});
    setFormError(null);
    setNeedsVerification(false);

    if (!authConfigured) {
      setFormError(INITIAL_ERROR_MESSAGES.auth_unconfigured.message);
      return;
    }

    const parsed = LoginSchema.safeParse({ email, password });
    if (!parsed.success) {
      const flattened = parsed.error.flatten().fieldErrors;
      setFieldErrors({
        email: flattened.email?.[0],
        password: flattened.password?.[0],
      });
      return;
    }

    setIsSubmitting(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase.auth.signInWithPassword({
        email: parsed.data.email,
        password: parsed.data.password,
      });

      if (error) {
        const lower = error.message.toLowerCase();
        if (lower.includes("email not confirmed")) {
          setNeedsVerification(true);
        }
        setFormError(mapAuthErrorMessage(error, "login"));
        return;
      }

      if (!data.user || !isEmailVerified(data.user)) {
        setNeedsVerification(true);
        setFormError("Please verify your email address before accessing your research feed.");
        router.push("/verify-email");
        router.refresh();
        return;
      }

      router.push(safeNext);
      router.refresh();
    } catch (err) {
      setFormError(mapAuthErrorMessage(err, "login"));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="w-full max-w-md bg-white border border-slate-200/80 rounded-2xl p-8 md:p-10 shadow-sm space-y-7">
      <div className="space-y-2 text-center">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Welcome back.
        </h1>
        <p className="text-xs text-slate-500 leading-relaxed">
          Sign in to access your personalized research feed.
        </p>
      </div>

      {!authConfigured && (
        <AuthStatusBanner
          variant="error"
          title={INITIAL_ERROR_MESSAGES.auth_unconfigured.title}
          message={INITIAL_ERROR_MESSAGES.auth_unconfigured.message}
        />
      )}

      {authConfigured && bannerFromQuery && !formError && (
        <AuthStatusBanner
          variant="error"
          title={bannerFromQuery.title}
          message={bannerFromQuery.message}
        />
      )}

      {formError && (
        <AuthStatusBanner variant="error" message={formError} />
      )}

      {needsVerification && (
        <div className="text-center">
          <Link
            href="/verify-email"
            className="text-xs font-semibold text-slate-900 underline underline-offset-4 hover:text-slate-700"
          >
            Go to email verification →
          </Link>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-5" noValidate>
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

        <div className="space-y-1.5">
          <PasswordInput
            label="Password"
            name="password"
            autoComplete="current-password"
            placeholder="Enter your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={fieldErrors.password}
            disabled={isSubmitting || !authConfigured}
            required
          />
          <div className="text-right">
            <Link
              href="/forgot-password"
              className="text-xs text-slate-500 hover:text-slate-900 transition-colors"
            >
              Forgot password?
            </Link>
          </div>
        </div>

        <Button
          type="submit"
          variant="primary"
          className="w-full py-3 gap-2"
          disabled={isSubmitting || !authConfigured}
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Signing in…
            </>
          ) : (
            "Sign in"
          )}
        </Button>
      </form>

      <p className="text-center text-xs text-slate-500">
        Don&apos;t have an account?{" "}
        <Link href="/signup" className="text-slate-900 font-semibold hover:underline">
          Create one
        </Link>
      </p>
    </div>
  );
};
