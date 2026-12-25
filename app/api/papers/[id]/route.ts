import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";
import {
  apiErrorResponse,
  handleApiError,
  requireAuthenticatedApiRequest,
  ResourceIdSchema,
} from "@/lib/auth/apiGuards";

const paperDetailLogger = createLogger("api.papers.detail");

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthenticatedApiRequest();
  if (!auth.ok) {
    return auth.response;
  }

  const { id } = await params;
  const idValidation = ResourceIdSchema.safeParse(id);
  if (!idValidation.success) {
    return apiErrorResponse(400, "Invalid paper ID.", {
      code: "INVALID_ID",
    });
  }

  try {
    const paper = await prisma.paper.findUnique({
      where: { id: idValidation.data },
      include: {
        interests: {
          include: {
            interest: true,
          },
        },
        gaps: true,
        ideas: true,
      },
    });

    if (!paper) {
      return apiErrorResponse(404, "Paper not found.", {
        code: "NOT_FOUND",
      });
    }

    return NextResponse.json({
      success: true,
      paper,
    });
  } catch (error) {
    return handleApiError(paperDetailLogger, "Failed to fetch paper details.", error, {
      method: "GET",
    });
  }
}
