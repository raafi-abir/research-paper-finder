import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { sendResearchDigest } from "@/lib/email/service";
import { InvalidRecipientError, ProfileNotFoundError } from "@/lib/services/errors";
import { createLogger } from "@/lib/logger";
import {
  apiErrorResponse,
  handleApiError,
  parseJsonBody,
  requireAuthenticatedMappedUser,
  validateSameOrigin,
} from "@/lib/auth/apiGuards";

const digestLogger = createLogger("api.email.researchDigest");

const DigestRequestSchema = z.object({
  maxPapers: z.number().int().min(1).max(5).default(5),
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

  const parsed = await parseJsonBody(request, DigestRequestSchema, { optional: true });
  if (!parsed.ok) {
    return parsed.response;
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: access.prismaUser.id },
      select: { id: true },
    });

    if (!user) {
      return apiErrorResponse(404, "Authenticated user record not found.", {
        code: "USER_NOT_FOUND",
      });
    }

    const result = await sendResearchDigest(user.id, {
      verifiedRecipientEmail: access.authUser.email,
      maxPapers: parsed.data.maxPapers,
    });

    const httpStatus =
      result.code === "PROVIDER_NOT_CONFIGURED"
        ? 503
        : result.status === "PENDING_CONFLICT"
        ? 409
        : result.status === "UNCERTAIN" || result.status === "FAILED"
        ? 502
        : 200;

    return NextResponse.json(
      {
        success: result.success,
        status: result.status,
        code: result.code,
        papersIncluded: result.papersIncluded,
        deliveryId: result.deliveryId,
        providerMessageId: result.providerMessageId,
        error: result.success ? undefined : result.error ?? "Digest delivery could not be completed.",
      },
      { status: httpStatus }
    );
  } catch (error) {
    if (error instanceof ProfileNotFoundError) {
      return apiErrorResponse(404, error.message, { code: error.code });
    }
    if (error instanceof InvalidRecipientError) {
      return apiErrorResponse(400, error.message, { code: error.code });
    }
    return handleApiError(digestLogger, "Failed to deliver research digest.", error, {
      method: "POST",
    });
  }
}
