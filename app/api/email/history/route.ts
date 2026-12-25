import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";
import {
  apiErrorResponse,
  handleApiError,
  requireAuthenticatedMappedUser,
} from "@/lib/auth/apiGuards";

const emailHistoryLogger = createLogger("api.email.history");

const LimitQuerySchema = z
  .string()
  .regex(/^\d+$/, "limit must be a positive integer")
  .transform((v) => Number(v))
  .refine((v) => v >= 1 && v <= 20, "limit must be between 1 and 20");

export async function GET(request: NextRequest) {
  const access = await requireAuthenticatedMappedUser();
  if (!access.ok) {
    return access.response;
  }

  const rawLimit = request.nextUrl.searchParams.get("limit");
  let limit = 10;
  if (rawLimit !== null) {
    const parsedLimit = LimitQuerySchema.safeParse(rawLimit);
    if (!parsedLimit.success) {
      return apiErrorResponse(400, "Invalid limit parameter (expected integer 1 to 20).", {
        code: "VALIDATION_ERROR",
      });
    }
    limit = parsedLimit.data;
  }

  try {
    const deliveries = await prisma.emailDelivery.findMany({
      where: { userId: access.prismaUser.id },
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    return NextResponse.json({
      success: true,
      deliveries,
    });
  } catch (error) {
    return handleApiError(emailHistoryLogger, "Failed to fetch email delivery history.", error, {
      method: "GET",
    });
  }
}
