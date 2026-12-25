import { sanitizeReturnTo } from "./validation";

export type AuthStatus =
  | "authenticated"
  | "unverified"
  | "unauthenticated"
  | "unconfigured"
  | "error";

export const PROTECTED_ROUTE_PREFIXES = ["/dashboard", "/profile"] as const;
export const GUEST_ONLY_AUTH_ROUTES = ["/login", "/signup"] as const;

export function isProtectedRoute(pathname: string): boolean {
  return PROTECTED_ROUTE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export function isGuestOnlyAuthRoute(pathname: string): boolean {
  return GUEST_ONLY_AUTH_ROUTES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export type RouteAccessDecision =
  | { action: "allow" }
  | { action: "redirect"; destination: string };

/**
 * Pure route access policy evaluated by both Next.js proxy and unit tests.
 * API routes (/api/*) are intentionally excluded here and left to P0-4.
 */
export function evaluateRouteAccess(input: {
  pathname: string;
  search?: string;
  authStatus: AuthStatus;
}): RouteAccessDecision {
  const { pathname, search = "", authStatus } = input;
  const fullPath = `${pathname}${search}`;

  if (pathname.startsWith("/api/") || pathname.startsWith("/auth/")) {
    return { action: "allow" };
  }

  if (isProtectedRoute(pathname)) {
    if (authStatus === "authenticated") {
      return { action: "allow" };
    }
    if (authStatus === "unverified") {
      return { action: "redirect", destination: "/verify-email" };
    }
    const safeNext = sanitizeReturnTo(fullPath, "/dashboard");
    const params = new URLSearchParams();
    params.set("next", safeNext);
    if (authStatus === "unconfigured") {
      params.set("error", "auth_unconfigured");
    } else if (authStatus === "error") {
      params.set("error", "session_error");
    }
    return { action: "redirect", destination: `/login?${params.toString()}` };
  }

  if (isGuestOnlyAuthRoute(pathname)) {
    if (authStatus === "authenticated") {
      const searchParams = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
      const next = sanitizeReturnTo(searchParams.get("next"), "/dashboard");
      return { action: "redirect", destination: next };
    }
    return { action: "allow" };
  }

  if (pathname === "/verify-email" && authStatus === "authenticated") {
    return { action: "redirect", destination: "/dashboard" };
  }

  return { action: "allow" };
}
