import { DashboardClient } from "@/components/dashboard/DashboardClient";
import { requireAuthenticatedUser } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await requireAuthenticatedUser("/dashboard");
  return <DashboardClient userEmail={user.email} userName={user.fullName} />;
}
