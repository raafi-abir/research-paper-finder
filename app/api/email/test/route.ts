import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendTestEmail } from "@/lib/email/service";
import { mapEmailDeliveryToHttpResponse } from "@/lib/email/httpStatus";
import { InvalidRecipientError } from "@/lib/services/errors";
import { createLogger } from "@/lib/logger";
import {
  apiErrorResponse,
  handleApiError,
  requireAuthenticatedMappedUser,
  validateSameOrigin,
} from "@/lib/auth/apiGuards";

const testEmailLogger = createLogger("api.email.test");

export async function POST(request: NextRequest) {
  const originCheck = validateSameOrigin(request);
  if (!originCheck.ok) {
    return originCheck.response;
  }

  const access = await requireAuthenticatedMappedUser();
  if (!access.ok) {
    return access.response;
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: access.prismaUser.id },
      select: { id: true, name: true },
    });

    if (!user) {
      return apiErrorResponse(404, "Authenticated user record not found.", {
        code: "USER_NOT_FOUND",
      });
    }

    const result = await sendTestEmail(user.id, access.authUser.email, user.name);

    return mapEmailDeliveryToHttpResponse(
      result,
      "Test email delivery could not be completed."
    );
  } catch (error) {
    if (error instanceof InvalidRecipientError) {
      return apiErrorResponse(400, error.message, { code: error.code });
    }
    return handleApiError(testEmailLogger, "Failed to send test email.", error, {
      method: "POST",
    });
  }
}
