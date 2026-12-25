import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabasePublicConfig } from "@/lib/env";

/**
 * Creates a cookie-backed Supabase SSR client for Server Components,
 * Server Actions, and Route Handlers.
 *
 * Refreshes are persisted cleanly when invoked in Route Handlers / Server Actions;
 * Server Component cookie-write attempts are safely ignored because proxy.ts
 * handles session cookie refresh before rendering.
 */
export async function createSupabaseServerClient(): Promise<SupabaseClient> {
  const { url, anonKey } = getSupabasePublicConfig();
  const cookieStore = await cookies();

  return createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component where response headers are immutable.
          // Session cookie refresh is handled by proxy.ts on page requests.
        }
      },
    },
  });
}
