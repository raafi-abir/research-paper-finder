import { redirect } from "next/navigation";
import { Navbar } from "@/components/layout/Navbar";
import { VerifyEmailCard } from "@/components/auth/VerifyEmailCard";
import { isSupabaseAuthConfigured } from "@/lib/env";
import { getAuthUserResult } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

export default async function VerifyEmailPage() {
  const authConfigured = isSupabaseAuthConfigured();
  let initialEmail: string | null = null;
  let hasUnverifiedSession = false;

  if (authConfigured) {
    const auth = await getAuthUserResult();
    if (auth.status === "authenticated") {
      redirect("/dashboard");
    }
    if (auth.status === "unverified") {
      initialEmail = auth.user.email;
      hasUnverifiedSession = true;
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#FAFAFA]">
      <Navbar />
      <main className="flex-1 flex items-center justify-center p-6">
        <VerifyEmailCard
          authConfigured={authConfigured}
          initialEmail={initialEmail}
          hasUnverifiedSession={hasUnverifiedSession}
        />
      </main>
    </div>
  );
}
