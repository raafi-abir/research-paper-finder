import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";
import {
  apiErrorResponse,
  handleApiError,
  requireAuthenticatedMappedUser,
  ResourceIdSchema,
} from "@/lib/auth/apiGuards";

const reportDetailLogger = createLogger("api.reports.detail");

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const access = await requireAuthenticatedMappedUser();
  if (!access.ok) {
    return access.response;
  }

  const { id } = await params;
  const idValidation = ResourceIdSchema.safeParse(id);
  if (!idValidation.success) {
    return apiErrorResponse(400, "Invalid report ID.", {
      code: "INVALID_ID",
    });
  }

  try {
    const report = await prisma.report.findFirst({
      where: {
        id: idValidation.data,
        userId: access.prismaUser.id,
      },
      include: {
        papers: {
          include: {
            paper: {
              include: {
                interests: {
                  include: {
                    interest: true,
                  },
                },
              },
            },
          },
          orderBy: { position: "asc" },
        },
      },
    });

    if (!report) {
      return apiErrorResponse(404, "Report not found.", {
        code: "NOT_FOUND",
      });
    }

    return NextResponse.json({
      success: true,
      report,
    });
  } catch (error) {
    return handleApiError(reportDetailLogger, "Failed to fetch report details.", error, {
      method: "GET",
    });
  }
}
