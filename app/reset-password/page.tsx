import { Navbar } from "@/components/layout/Navbar";
import { ResetPasswordForm } from "@/components/auth/ResetPasswordForm";
import { isSupabaseAuthConfigured } from "@/lib/env";
import { getAuthUserResult } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

interface ResetPasswordPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function firstParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export default async function ResetPasswordPage({ searchParams }: ResetPasswordPageProps) {
  const params = await searchParams;
  const errorParam = firstParam(params.error);
  const authConfigured = isSupabaseAuthConfigured();

  let hasRecoverySession = false;
  if (authConfigured && errorParam !== "invalid_link") {
    const auth = await getAuthUserResult();
    hasRecoverySession = auth.status === "authenticated" || auth.status === "unverified";
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#FAFAFA]">
      <Navbar />
      <main className="flex-1 flex items-center justify-center p-6">
        <ResetPasswordForm
          authConfigured={authConfigured}
          hasRecoverySession={hasRecoverySession}
          invalidLink={errorParam === "invalid_link"}
        />
      </main>
    </div>
  );
}
