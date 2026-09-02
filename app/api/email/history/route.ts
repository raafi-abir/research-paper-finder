import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const email = searchParams.get("email") || "star@paperscout.internal";
    const limit = Math.min(20, Math.max(1, Number(searchParams.get("limit") || 10)));

    const user = await prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      return NextResponse.json(
        { success: false, error: `User with email "${email}" not found.` },
        { status: 404 }
      );
    }

    const deliveries = await prisma.emailDelivery.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    return NextResponse.json({
      success: true,
      deliveries,
    });
  } catch (error) {
    console.error("API /api/email/history error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to fetch email delivery history",
      },
      { status: 500 }
    );
  }
}
