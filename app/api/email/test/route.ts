import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendTestEmail } from "@/lib/email/service";

export async function POST(request: NextRequest) {
  try {
    let email = "star@paperscout.internal";

    try {
      const body = await request.json();
      if (body?.email) email = body.email;
    } catch {
      // Body is optional
    }

    const user = await prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      return NextResponse.json(
        { success: false, error: `User with email "${email}" not found.` },
        { status: 404 }
      );
    }

    const result = await sendTestEmail(user.id, user.email, user.name);

    return NextResponse.json({
      success: result.success,
      status: result.status,
      deliveryId: result.deliveryId,
      providerMessageId: result.providerMessageId,
      error: result.error,
    });
  } catch (error) {
    console.error("API /api/email/test error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to send test email",
      },
      { status: 500 }
    );
  }
}
