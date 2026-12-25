import { NextRequest, NextResponse } from "next/server";
import { summarizePaper } from "@/lib/ai/services/paperAnalysisService";
import { createLogger } from "@/lib/logger";
import {
  apiErrorResponse,
  handleApiError,
  requireAuthenticatedApiRequest,
  ResourceIdSchema,
  validateSameOrigin,
} from "@/lib/auth/apiGuards";

const summarizeLogger = createLogger("api.ai.summarize");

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
    const summary = await summarizePaper(idValidation.data, { forceRefresh: false });

    return NextResponse.json({
      success: true,
      paperId: idValidation.data,
      ...summary,
    });
  } catch (error) {
    return handleApiError(summarizeLogger, "Failed to generate paper summary.", error, {
      method: "POST",
    });
  }
}
