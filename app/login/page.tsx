import { redirect } from "next/navigation";
import { Navbar } from "@/components/layout/Navbar";
import { LoginForm } from "@/components/auth/LoginForm";
import { isSupabaseAuthConfigured } from "@/lib/env";
import { getAuthUserResult } from "@/lib/auth/server";
import { sanitizeReturnTo } from "@/lib/auth/validation";

export const dynamic = "force-dynamic";

interface LoginPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function firstParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const nextPath = firstParam(params.next);
  const errorParam = firstParam(params.error);
  const authConfigured = isSupabaseAuthConfigured();

  if (authConfigured) {
    const auth = await getAuthUserResult();
    if (auth.status === "authenticated") {
      redirect(sanitizeReturnTo(nextPath, "/dashboard"));
    }
    if (auth.status === "unverified") {
      redirect("/verify-email");
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#FAFAFA]">
      <Navbar />
      <main className="flex-1 flex items-center justify-center p-6">
        <LoginForm
          authConfigured={authConfigured}
          nextPath={nextPath}
          initialError={errorParam}
        />
      </main>
    </div>
  );
}
