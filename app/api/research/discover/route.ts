import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  discoverPapersForUser,
  MAX_RESULTS_PER_INTEREST,
  MIN_RESULTS_PER_INTEREST,
} from "@/lib/services/discoveryService";
import { createLogger } from "@/lib/logger";
import {
  apiErrorResponse,
  handleApiError,
  parseJsonBody,
  requireAuthenticatedMappedUser,
  validateSameOrigin,
} from "@/lib/auth/apiGuards";
import { ProfileNotFoundError } from "@/lib/services/errors";

const discoverLogger = createLogger("api.research.discover");

const DiscoverRequestSchema = z.object({
  resultsPerInterest: z
    .number()
    .int("resultsPerInterest must be an integer")
    .finite()
    .min(MIN_RESULTS_PER_INTEREST)
    .max(MAX_RESULTS_PER_INTEREST)
    .default(10),
});

export async function POST(request: NextRequest) {
  const originCheck = validateSameOrigin(request);
  if (!originCheck.ok) {
    return originCheck.response;
  }

  const access = await requireAuthenticatedMappedUser();
  if (!access.ok) {
    return access.response;
  }

  const parsed = await parseJsonBody(request, DiscoverRequestSchema, { optional: true });
  if (!parsed.ok) {
    return parsed.response;
  }

  try {
    const summary = await discoverPapersForUser({
      prismaUserId: access.prismaUser.id,
      resultsPerInterest: parsed.data.resultsPerInterest,
    });

    return NextResponse.json({
      success: true,
      message: `Research discovery complete. Found ${summary.papersFound} papers (${summary.newPapersSaved} newly saved, ${summary.existingPapers} already present).`,
      summary,
    });
  } catch (error) {
    if (error instanceof ProfileNotFoundError) {
      return apiErrorResponse(404, error.message, { code: error.code });
    }
    return handleApiError(discoverLogger, "Research discovery could not be completed.", error, {
      method: "POST",
    });
  }
}
