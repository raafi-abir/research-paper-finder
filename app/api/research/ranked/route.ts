import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { rankAndDiversifyPapers } from "@/lib/ranking/engine";
import { UserProfileContext, PaperCandidate } from "@/lib/ranking/types";
import { createLogger } from "@/lib/logger";
import {
  apiErrorResponse,
  handleApiError,
  requireAuthenticatedMappedUser,
} from "@/lib/auth/apiGuards";

const rankedLogger = createLogger("api.research.ranked");

const PositiveIntString = z.string().regex(/^\d+$/).transform((v) => Number(v));
const SortEnum = z.enum(["relevance", "recent", "cited"]);

export async function GET(request: NextRequest) {
  const access = await requireAuthenticatedMappedUser();
  if (!access.ok) {
    return access.response;
  }

  const { searchParams } = request.nextUrl;

  let limit = 20;
  const rawLimit = searchParams.get("limit");
  if (rawLimit !== null) {
    const parsedLimit = PositiveIntString.safeParse(rawLimit);
    if (!parsedLimit.success || parsedLimit.data < 1 || parsedLimit.data > 100) {
      return apiErrorResponse(400, "Invalid limit parameter (expected integer 1 to 100).", {
        code: "VALIDATION_ERROR",
      });
    }
    limit = parsedLimit.data;
  }

  let offset = 0;
  const rawOffset = searchParams.get("offset");
  if (rawOffset !== null) {
    const parsedOffset = PositiveIntString.safeParse(rawOffset);
    if (!parsedOffset.success || parsedOffset.data < 0 || parsedOffset.data > 10000) {
      return apiErrorResponse(400, "Invalid offset parameter.", {
        code: "VALIDATION_ERROR",
      });
    }
    offset = parsedOffset.data;
  }

  let sortBy: "relevance" | "recent" | "cited" = "relevance";
  const rawSort = searchParams.get("sort");
  if (rawSort !== null) {
    const parsedSort = SortEnum.safeParse(rawSort);
    if (!parsedSort.success) {
      return apiErrorResponse(400, "Invalid sort parameter.", {
        code: "VALIDATION_ERROR",
      });
    }
    sortBy = parsedSort.data;
  }

  const interestFilter = searchParams.get("interest")?.trim() || null;
  if (interestFilter && interestFilter.length > 100) {
    return apiErrorResponse(400, "Interest filter is too long.", {
      code: "VALIDATION_ERROR",
    });
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: access.prismaUser.id },
      include: {
        profile: {
          include: {
            interests: {
              include: {
                interest: true,
              },
            },
          },
        },
      },
    });

    if (!user || !user.profile) {
      return apiErrorResponse(404, "Research profile not found for your account.", {
        code: "PROFILE_NOT_FOUND",
      });
    }

    const userProfileContext: UserProfileContext = {
      userId: user.id,
      academicField: user.profile.academicField,
      researchLevel: user.profile.researchLevel,
      researchContext: user.profile.researchContext || "",
      researchGoals: Array.isArray(user.profile.researchGoals)
        ? (user.profile.researchGoals as string[])
        : [],
      interests: user.profile.interests.map((pi) => ({
        id: pi.interest.id,
        name: pi.interest.name,
        slug: pi.interest.slug,
        category: pi.interest.category,
      })),
    };

    const whereCondition: Record<string, unknown> = {};
    if (interestFilter) {
      whereCondition.interests = {
        some: {
          interest: {
            OR: [{ slug: interestFilter }, { name: interestFilter }],
          },
        },
      };
    }

    const candidatePapers = await prisma.paper.findMany({
      where: whereCondition,
      include: {
        interests: {
          include: {
            interest: true,
          },
        },
      },
      take: 250,
    });

    const candidates: PaperCandidate[] = candidatePapers.map((p) => ({
      id: p.id,
      title: p.title,
      abstract: p.abstract,
      authors: Array.isArray(p.authors) ? (p.authors as string[]) : [],
      journal: p.journal,
      conference: p.conference,
      publicationDate: p.publicationDate,
      citationCount: p.citationCount,
      doi: p.doi,
      url: p.url,
      source: p.source,
      externalId: p.externalId,
      interests: p.interests.map((pi) => ({
        interest: {
          id: pi.interest.id,
          name: pi.interest.name,
          slug: pi.interest.slug,
        },
      })),
    }));

    const rankingResult = rankAndDiversifyPapers(candidates, userProfileContext, {
      limit,
      offset,
      sortBy,
    });

    return NextResponse.json({
      success: true,
      source: "ranking_engine",
      total: rankingResult.total,
      count: rankingResult.papers.length,
      papers: rankingResult.papers.map((p) => ({
        id: p.id,
        number: p.number,
        title: p.title,
        abstract: p.abstract,
        authors: p.authors,
        publication: p.journal || p.conference || null,
        journal: p.journal,
        conference: p.conference,
        publicationDate: p.publicationDate
          ? new Date(p.publicationDate).toISOString()
          : null,
        date: p.publicationDate
          ? new Date(p.publicationDate).toLocaleDateString("en-US", {
              month: "short",
              day: "numeric",
              year: "numeric",
            })
          : null,
        citationCount: p.citationCount ?? 0,
        doi: p.doi,
        url: p.url || (p.doi ? `https://doi.org/${p.doi}` : null),
        source: p.source,
        externalId: p.externalId,
        relevanceScore: p.relevanceScore,
        relevanceLevel: p.relevanceLevel,
        relevanceLabel: p.relevanceLabel,
        explanation: p.explanation,
        scoreBreakdown: p.scoreBreakdown,
        matchedInterests: p.matchedInterests,
        interests: p.interests?.map((i) => ({
          id: i.interest.id,
          name: i.interest.name,
          slug: i.interest.slug,
        })),
      })),
    });
  } catch (error) {
    return handleApiError(rankedLogger, "Failed to rank research papers.", error, {
      method: "GET",
    });
  }
}
