import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { comparePapers } from "@/lib/ai/services/paperComparisonService";
import { createLogger } from "@/lib/logger";
import {
  handleApiError,
  parseJsonBody,
  requireAuthenticatedApiRequest,
  ResourceIdSchema,
  validateSameOrigin,
} from "@/lib/auth/apiGuards";

const compareLogger = createLogger("api.ai.compare");

const CompareRequestSchema = z.object({
  paperIds: z
    .array(ResourceIdSchema)
    .min(1, "An array of 1 to 5 paperIds is required.")
    .max(5, "A maximum of 5 papers can be compared simultaneously.")
    .transform((ids) => [...new Set(ids)]),
});

export async function POST(request: NextRequest) {
  const originCheck = validateSameOrigin(request);
  if (!originCheck.ok) {
    return originCheck.response;
  }

  const auth = await requireAuthenticatedApiRequest();
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await parseJsonBody(request, CompareRequestSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  try {
    const comparison = await comparePapers(parsed.data.paperIds);

    return NextResponse.json({
      success: true,
      comparison,
    });
  } catch (error) {
    return handleApiError(compareLogger, "Failed to compare papers.", error, {
      method: "POST",
      paperCount: parsed.data.paperIds.length,
    });
  }
}
