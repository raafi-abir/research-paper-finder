import { NextResponse } from "next/server";
import { getSupabaseConfigStatus } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createLogger } from "@/lib/logger";

const logoutLogger = createLogger("auth.logout");

/**
 * Clears the authenticated Supabase SSR session cookies server-side.
 * Uses POST to avoid CSRF-prone GET logouts triggered by link prefetching.
 */
export async function POST(): Promise<NextResponse> {
  const config = getSupabaseConfigStatus();
  if (!config.configured) {
    return NextResponse.json({ success: true });
  }

  try {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.signOut();
    if (error) {
      logoutLogger.warn("Supabase signOut returned an error", { status: error.status });
      return NextResponse.json(
        { success: false, error: "Unable to sign out right now. Please try again." },
        { status: 500 }
      );
    }
    return NextResponse.json({ success: true });
  } catch {
    logoutLogger.error("Unexpected error during signOut");
    return NextResponse.json(
      { success: false, error: "Unable to sign out right now. Please try again." },
      { status: 500 }
    );
  }
}
