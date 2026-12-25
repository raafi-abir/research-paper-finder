import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";
import {
  handleApiError,
  requireAuthenticatedMappedUser,
} from "@/lib/auth/apiGuards";

const reportsLogger = createLogger("api.reports");

export async function GET() {
  const access = await requireAuthenticatedMappedUser();
  if (!access.ok) {
    return access.response;
  }

  try {
    const reports = await prisma.report.findMany({
      where: { userId: access.prismaUser.id },
      include: {
        papers: {
          include: {
            paper: true,
          },
          orderBy: { position: "asc" },
        },
      },
      orderBy: { generatedAt: "desc" },
    });

    return NextResponse.json({
      success: true,
      source: "database",
      count: reports.length,
      reports: reports.map((r) => ({
        id: r.id,
        title: r.title,
        summary: r.summary,
        status: r.status,
        generatedAt: r.generatedAt,
        papers: r.papers.map((rp) => ({
          position: rp.position,
          id: rp.paper.id,
          title: rp.paper.title,
          doi: rp.paper.doi,
        })),
      })),
    });
  } catch (error) {
    return handleApiError(reportsLogger, "Failed to fetch reports.", error, {
      method: "GET",
    });
  }
}
