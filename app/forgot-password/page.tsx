import { Navbar } from "@/components/layout/Navbar";
import { ForgotPasswordForm } from "@/components/auth/ForgotPasswordForm";
import { isSupabaseAuthConfigured } from "@/lib/env";

export const dynamic = "force-dynamic";

export default function ForgotPasswordPage() {
  const authConfigured = isSupabaseAuthConfigured();

  return (
    <div className="min-h-screen flex flex-col bg-[#FAFAFA]">
      <Navbar />
      <main className="flex-1 flex items-center justify-center p-6">
        <ForgotPasswordForm authConfigured={authConfigured} />
      </main>
    </div>
  );
}
