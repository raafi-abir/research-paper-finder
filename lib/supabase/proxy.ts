import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getSupabaseConfigStatus } from "@/lib/env";
import { evaluateRouteAccess, type AuthStatus } from "@/lib/auth/routePolicy";
import { isEmailVerified } from "@/lib/auth/validation";
import { createLogger } from "@/lib/logger";

const authProxyLogger = createLogger("auth.proxy");

function copyCookies(source: NextResponse, target: NextResponse): void {
  for (const cookie of source.cookies.getAll()) {
    target.cookies.set(cookie);
  }
}

/**
 * Refreshes Supabase SSR auth cookies and enforces optimistic page-level
 * route protection via Next.js 16 proxy.ts.
 *
 * Server Components on protected pages independently call requireAuthenticatedUser()
 * as defense-in-depth. API routes (/api/*) are excluded and deferred to P0-4.
 */
export async function updateSession(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;

  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const config = getSupabaseConfigStatus();
  if (!config.configured) {
    const decision = evaluateRouteAccess({
      pathname,
      search,
      authStatus: "unconfigured",
    });
    if (decision.action === "redirect") {
      return NextResponse.redirect(new URL(decision.destination, request.url));
    }
    return response;
  }

  let authStatus: AuthStatus = "unauthenticated";

  try {
    const supabase = createServerClient(config.url, config.anonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({
            request: {
              headers: request.headers,
            },
          });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    });

    // Always verify with getUser() (server round-trip), never trust getSession() alone.
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    if (error) {
      const msg = error.message.toLowerCase();
      if (msg.includes("auth session missing") || msg.includes("session_not_found")) {
        authStatus = "unauthenticated";
      } else {
        authStatus = "error";
        authProxyLogger.warn("Supabase auth verification failed in proxy", {
          pathname,
          status: error.status,
        });
      }
    } else if (!user) {
      authStatus = "unauthenticated";
    } else if (!isEmailVerified(user)) {
      authStatus = "unverified";
    } else {
      authStatus = "authenticated";
    }
  } catch {
    authStatus = "error";
    authProxyLogger.error("Unexpected auth proxy error", { pathname });
  }

  const decision = evaluateRouteAccess({
    pathname,
    search,
    authStatus,
  });

  if (decision.action === "redirect") {
    const redirectResponse = NextResponse.redirect(new URL(decision.destination, request.url));
    copyCookies(response, redirectResponse);
    return redirectResponse;
  }

  return response;
}
