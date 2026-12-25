import { ProfileClient } from "@/components/profile/ProfileClient";
import { requireAuthenticatedUser } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const user = await requireAuthenticatedUser("/profile");
  return <ProfileClient userEmail={user.email} userName={user.fullName} />;
}
