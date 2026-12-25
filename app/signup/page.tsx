import { redirect } from "next/navigation";
import { Navbar } from "@/components/layout/Navbar";
import { SignupForm } from "@/components/auth/SignupForm";
import { isSupabaseAuthConfigured } from "@/lib/env";
import { getAuthUserResult } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

export default async function SignupPage() {
  const authConfigured = isSupabaseAuthConfigured();

  if (authConfigured) {
    const auth = await getAuthUserResult();
    if (auth.status === "authenticated") {
      redirect("/dashboard");
    }
    if (auth.status === "unverified") {
      redirect("/verify-email");
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#FAFAFA]">
      <Navbar />
      <main className="flex-1 flex items-center justify-center p-6">
        <SignupForm authConfigured={authConfigured} />
      </main>
    </div>
  );
}
