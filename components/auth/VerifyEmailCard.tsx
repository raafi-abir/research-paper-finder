"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import React, { useState } from "react";
import { Loader2, MailCheck } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { AuthStatusBanner } from "./AuthStatusBanner";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { EmailSchema, mapAuthErrorMessage } from "@/lib/auth/validation";

interface VerifyEmailCardProps {
  authConfigured: boolean;
  initialEmail?: string | null;
  hasUnverifiedSession: boolean;
}

export const VerifyEmailCard: React.FC<VerifyEmailCardProps> = ({
  authConfigured,
  initialEmail,
  hasUnverifiedSession,
}) => {
  const router = useRouter();
  const [email, setEmail] = useState(initialEmail ?? "");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isResending, setIsResending] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);

  const handleResend = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMessage(null);
    setErrorMessage(null);

    if (!authConfigured) {
      setErrorMessage("Supabase Auth is not configured for this environment yet.");
      return;
    }

    const parsed = EmailSchema.safeParse(email);
    if (!parsed.success) {
      setErrorMessage(parsed.error.issues[0]?.message || "Please enter a valid email address.");
      return;
    }

    setIsResending(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.resend({
        type: "signup",
        email: parsed.data,
        options: {
          emailRedirectTo: `${window.location.origin}/auth/callback?next=/dashboard`,
        },
      });
      if (error) {
        setErrorMessage(mapAuthErrorMessage(error, "verify"));
        return;
      }
      setStatusMessage(
        "If this email address is awaiting verification, a fresh link has been sent."
      );
    } catch (err) {
      setErrorMessage(mapAuthErrorMessage(err, "verify"));
    } finally {
      setIsResending(false);
    }
  };

  const handleSignOut = async () => {
    setErrorMessage(null);
    setIsSigningOut(true);
    try {
      const res = await fetch("/auth/logout", { method: "POST" });
      if (!res.ok) {
        setErrorMessage("Unable to sign out right now. Please try again.");
        return;
      }
      router.push("/login");
      router.refresh();
    } catch {
      setErrorMessage("Unable to sign out right now. Please try again.");
    } finally {
      setIsSigningOut(false);
    }
  };

  return (
    <div className="w-full max-w-md bg-white border border-slate-200/80 rounded-2xl p-8 md:p-10 shadow-sm space-y-6">
      <div className="text-center space-y-3">
        <div className="w-12 h-12 mx-auto rounded-full bg-slate-100 flex items-center justify-center text-slate-700">
          <MailCheck className="w-6 h-6" />
        </div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Verify your email.
        </h1>
        <p className="text-xs text-slate-500 leading-relaxed">
          Your email address must be verified before you can access PaperScout&apos;s research
          dashboard and profile settings.
        </p>
      </div>

      {!authConfigured && (
        <AuthStatusBanner
          variant="error"
          title="Authentication unavailable"
          message="Supabase Auth is not configured for this environment yet."
        />
      )}
      {statusMessage && <AuthStatusBanner variant="success" message={statusMessage} />}
      {errorMessage && <AuthStatusBanner variant="error" message={errorMessage} />}

      <form onSubmit={handleResend} className="space-y-4" noValidate>
        <Input
          label="Email address"
          type="email"
          name="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={isResending || !authConfigured}
          required
        />
        <Button
          type="submit"
          variant="primary"
          className="w-full py-2.5 gap-2"
          disabled={isResending || !authConfigured}
        >
          {isResending ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Sending link…
            </>
          ) : (
            "Resend verification email"
          )}
        </Button>
      </form>

      <div className="flex items-center justify-between pt-2 text-xs">
        <Link
          href="/login"
          className="text-slate-600 hover:text-slate-900 font-medium underline underline-offset-4"
        >
          Back to sign in
        </Link>
        {hasUnverifiedSession && (
          <button
            type="button"
            onClick={handleSignOut}
            disabled={isSigningOut}
            className="text-slate-500 hover:text-slate-900 transition-colors cursor-pointer disabled:opacity-50"
          >
            {isSigningOut ? "Signing out…" : "Use a different account"}
          </button>
        )}
      </div>
    </div>
  );
};
