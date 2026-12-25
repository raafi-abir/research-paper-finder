"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import React, { useState } from "react";
import { LogOut, Loader2 } from "lucide-react";

interface NavbarProps {
  userEmail?: string | null;
  userName?: string | null;
}

function getInitials(name?: string | null, email?: string | null): string {
  if (name && name.trim()) {
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    return parts[0].slice(0, 2).toUpperCase();
  }
  if (email && email.trim()) {
    return email.trim().slice(0, 2).toUpperCase();
  }
  return "PS";
}

const AUTH_PATHS = new Set([
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
]);

export const Navbar: React.FC<NavbarProps> = ({ userEmail, userName }) => {
  const pathname = usePathname();
  const router = useRouter();
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const isAuthPage = AUTH_PATHS.has(pathname);
  const isDashboard = pathname === "/dashboard" || pathname.startsWith("/dashboard/");
  const isProfile = pathname === "/profile" || pathname.startsWith("/profile/");
  const isAppPage = isDashboard || isProfile;

  const handleSignOut = async () => {
    setSignOutError(null);
    setIsSigningOut(true);
    try {
      const res = await fetch("/auth/logout", { method: "POST" });
      if (res.ok) {
        router.push("/login");
        router.refresh();
      } else {
        setSignOutError("Sign out failed");
      }
    } catch {
      setSignOutError("Sign out failed");
    } finally {
      setIsSigningOut(false);
    }
  };

  const initials = getInitials(userName, userEmail);

  return (
    <header className="sticky top-0 z-50 w-full border-b border-slate-200/60 bg-[#FAFAFA]/90 backdrop-blur-md transition-all">
      <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
        {/* Brand Logo */}
        <Link
          href="/"
          className="group flex items-center gap-2 text-slate-900 font-semibold tracking-tight text-lg"
        >
          <span className="w-2 h-2 rounded-full bg-slate-900 group-hover:scale-125 transition-transform duration-200" />
          <span>PaperScout</span>
        </Link>

        {/* Center Nav for Public Pages */}
        {!isAppPage && !isAuthPage && (
          <nav className="hidden md:flex items-center gap-8 text-sm text-slate-600 font-normal">
            <a
              href="#how-it-works"
              className="hover:text-slate-900 transition-colors"
            >
              How it works
            </a>
            <a
              href="#research-example"
              className="hover:text-slate-900 transition-colors"
            >
              Research
            </a>
            <a
              href="#about"
              className="hover:text-slate-900 transition-colors"
            >
              About
            </a>
          </nav>
        )}

        {/* Authenticated App Nav Links */}
        {isAppPage && (
          <nav className="hidden md:flex items-center gap-8 text-sm text-slate-600">
            <Link
              href="/dashboard"
              className={
                isDashboard
                  ? "text-slate-900 font-medium border-b border-slate-900 pb-0.5"
                  : "hover:text-slate-900 transition-colors"
              }
            >
              Dashboard
            </Link>
            <Link
              href="/profile"
              className={
                isProfile
                  ? "text-slate-900 font-medium border-b border-slate-900 pb-0.5"
                  : "hover:text-slate-900 transition-colors"
              }
            >
              Research profile
            </Link>
          </nav>
        )}

        {/* Right CTAs */}
        <div className="flex items-center gap-4 text-sm">
          {isAppPage ? (
            <div className="flex items-center gap-3">
              <div
                title={userEmail ?? undefined}
                aria-label={userEmail ? `Signed in as ${userEmail}` : "Account"}
                className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 flex items-center justify-center font-medium text-xs border border-slate-300"
              >
                {initials}
              </div>
              <button
                type="button"
                onClick={handleSignOut}
                disabled={isSigningOut}
                aria-label="Sign out"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 px-2.5 py-1.5 rounded-md border border-transparent hover:border-slate-200 hover:bg-white transition-colors cursor-pointer disabled:opacity-50"
              >
                {isSigningOut ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <LogOut className="w-3.5 h-3.5" />
                )}
                <span className="hidden sm:inline">
                  {isSigningOut ? "Signing out…" : "Sign out"}
                </span>
              </button>
              {signOutError && (
                <span role="alert" className="text-[11px] font-medium text-red-600">
                  {signOutError}
                </span>
              )}
            </div>
          ) : isAuthPage ? (
            <Link
              href="/"
              className="text-xs text-slate-500 hover:text-slate-900 transition-colors"
            >
              Back to home →
            </Link>
          ) : (
            <>
              <Link
                href="/login"
                className="text-slate-600 hover:text-slate-900 transition-colors font-medium text-sm"
              >
                Sign in
              </Link>
              <Link
                href="/signup"
                className="bg-slate-900 text-white text-xs px-3.5 py-2 rounded-md font-medium hover:bg-slate-800 transition-all active:scale-[0.98]"
              >
                Get started
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
};
