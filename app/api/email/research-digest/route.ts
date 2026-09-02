import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendResearchDigest } from "@/lib/email/service";

export async function POST(request: NextRequest) {
  try {
    let email = "star@paperscout.internal";
    let maxPapers = 5;
    let forceSend = false;

    try {
      const body = await request.json();
      if (body?.email) email = body.email;
      if (body?.maxPapers) maxPapers = Number(body.maxPapers);
      if (body?.forceSend) forceSend = Boolean(body.forceSend);
    } catch {
      // Body is optional
    }

    // Resolve authenticated user
    const user = await prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      return NextResponse.json(
        { success: false, error: `User with email "${email}" not found.` },
        { status: 404 }
      );
    }

    const result = await sendResearchDigest(user.id, {
      maxPapers,
      forceSend,
    });

    return NextResponse.json({
      success: result.success,
      status: result.status,
      papersIncluded: result.papersIncluded,
      deliveryId: result.deliveryId,
      providerMessageId: result.providerMessageId,
      error: result.error,
    });
  } catch (error) {
    console.error("API /api/email/research-digest error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to deliver research digest",
      },
      { status: 500 }
    );
  }
}
