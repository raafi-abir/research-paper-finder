import { NextRequest, NextResponse } from "next/server";
import { analyzePaper } from "@/lib/ai/services/paperAnalysisService";
import { createLogger } from "@/lib/logger";
import {
  apiErrorResponse,
  handleApiError,
  requireAuthenticatedApiRequest,
  ResourceIdSchema,
  validateSameOrigin,
} from "@/lib/auth/apiGuards";

const analyzeLogger = createLogger("api.ai.analyze");

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const originCheck = validateSameOrigin(request);
  if (!originCheck.ok) {
    return originCheck.response;
  }

  const auth = await requireAuthenticatedApiRequest();
  if (!auth.ok) {
    return auth.response;
  }

  const { id } = await context.params;
  const idValidation = ResourceIdSchema.safeParse(id);
  if (!idValidation.success) {
    return apiErrorResponse(400, "Invalid paper ID.", {
      code: "INVALID_ID",
    });
  }

  try {
    const analysis = await analyzePaper(idValidation.data, { forceRefresh: false });

    return NextResponse.json({
      success: true,
      paperId: idValidation.data,
      ...analysis,
    });
  } catch (error) {
    return handleApiError(analyzeLogger, "Failed to analyze paper.", error, {
      method: "POST",
    });
  }
}
