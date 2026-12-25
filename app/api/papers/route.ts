import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";
import {
  apiErrorResponse,
  handleApiError,
  requireAuthenticatedApiRequest,
} from "@/lib/auth/apiGuards";

const papersLogger = createLogger("api.papers");

const PositiveIntString = z.string().regex(/^\d+$/).transform((v) => Number(v));
const SortEnum = z.enum(["recent", "oldest", "cited"]);

export async function GET(request: NextRequest) {
  const auth = await requireAuthenticatedApiRequest();
  if (!auth.ok) {
    return auth.response;
  }

  const { searchParams } = request.nextUrl;
  const interestSlug = searchParams.get("interest")?.trim() || null;
  const query = searchParams.get("q")?.trim() || null;

  if (interestSlug && interestSlug.length > 100) {
    return apiErrorResponse(400, "Interest filter is too long.", {
      code: "VALIDATION_ERROR",
    });
  }
  if (query && query.length > 200) {
    return apiErrorResponse(400, "Search query is too long (maximum 200 characters).", {
      code: "VALIDATION_ERROR",
    });
  }

  let page = 1;
  const rawPage = searchParams.get("page");
  if (rawPage !== null) {
    const parsedPage = PositiveIntString.safeParse(rawPage);
    if (!parsedPage.success || parsedPage.data < 1 || parsedPage.data > 1000) {
      return apiErrorResponse(400, "Invalid page parameter (expected integer 1 to 1000).", {
        code: "VALIDATION_ERROR",
      });
    }
    page = parsedPage.data;
  }

  let limit = 20;
  const rawLimit = searchParams.get("limit");
  if (rawLimit !== null) {
    const parsedLimit = PositiveIntString.safeParse(rawLimit);
    if (!parsedLimit.success || parsedLimit.data < 1 || parsedLimit.data > 50) {
      return apiErrorResponse(400, "Invalid limit parameter (expected integer 1 to 50).", {
        code: "VALIDATION_ERROR",
      });
    }
    limit = parsedLimit.data;
  }

  let sortBy: "recent" | "oldest" | "cited" = "recent";
  const rawSort = searchParams.get("sort");
  if (rawSort !== null) {
    const parsedSort = SortEnum.safeParse(rawSort);
    if (!parsedSort.success) {
      return apiErrorResponse(400, "Invalid sort parameter (expected recent, oldest, or cited).", {
        code: "VALIDATION_ERROR",
      });
    }
    sortBy = parsedSort.data;
  }

  const orderBy =
    sortBy === "oldest"
      ? [{ publicationDate: "asc" as const }, { createdAt: "asc" as const }]
      : sortBy === "cited"
      ? [{ citationCount: "desc" as const }, { publicationDate: "desc" as const }]
      : [{ publicationDate: "desc" as const }, { createdAt: "desc" as const }];

  const whereCondition: Record<string, unknown> = {};
  if (interestSlug) {
    whereCondition.interests = {
      some: {
        interest: {
          slug: interestSlug,
        },
      },
    };
  }
  if (query) {
    whereCondition.OR = [
      { title: { contains: query, mode: "insensitive" } },
      { summary: { contains: query, mode: "insensitive" } },
      { abstract: { contains: query, mode: "insensitive" } },
    ];
  }

  try {
    const skip = (page - 1) * limit;
    const papers = await prisma.paper.findMany({
      where: whereCondition,
      include: {
        interests: {
          include: {
            interest: true,
          },
        },
      },
      orderBy,
      skip,
      take: limit,
    });

    return NextResponse.json({
      success: true,
      source: "database",
      page,
      limit,
      count: papers.length,
      papers: papers.map((p, index) => ({
        id: p.id,
        number: String(skip + index + 1).padStart(2, "0"),
        title: p.title,
        abstract: p.abstract,
        authors: Array.isArray(p.authors) ? (p.authors as string[]) : [],
        journal: p.journal,
        conference: p.conference,
        publication: p.journal || p.conference || null,
        publicationDate: p.publicationDate ? p.publicationDate.toISOString() : null,
        date: p.publicationDate
          ? new Date(p.publicationDate).toLocaleDateString("en-US", {
              month: "short",
              day: "numeric",
              year: "numeric",
            })
          : null,
        citationCount: p.citationCount,
        doi: p.doi,
        url: p.url || (p.doi ? `https://doi.org/${p.doi}` : null),
        source: p.source,
        externalId: p.externalId,
        interests: p.interests.map((pi) => ({
          id: pi.interest.id,
          name: pi.interest.name,
          slug: pi.interest.slug,
          category: pi.interest.category,
        })),
      })),
    });
  } catch (error) {
    return handleApiError(papersLogger, "Failed to load papers.", error, {
      method: "GET",
    });
  }
}
