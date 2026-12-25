import { NextRequest, NextResponse } from "next/server";
import { ResearchLevel, DeliveryFrequency } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ProfileUpdateSchema } from "@/lib/validations";
import { createLogger } from "@/lib/logger";
import {
  apiErrorResponse,
  handleApiError,
  parseJsonBody,
  requireAuthenticatedMappedUser,
  validateSameOrigin,
} from "@/lib/auth/apiGuards";

const profileLogger = createLogger("api.profile");

export async function GET() {
  const access = await requireAuthenticatedMappedUser();
  if (!access.ok) {
    return access.response;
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

    if (!user) {
      return apiErrorResponse(404, "Research profile not found.", {
        code: "PROFILE_NOT_FOUND",
      });
    }

    if (!user.profile) {
      return NextResponse.json({
        success: true,
        source: "database",
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
        },
        profile: null,
      });
    }

    return NextResponse.json({
      success: true,
      source: "database",
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
      },
      profile: {
        id: user.profile.id,
        academicField: user.profile.academicField,
        researchLevel: user.profile.researchLevel,
        researchContext: user.profile.researchContext,
        researchGoals: user.profile.researchGoals,
        deliveryFrequency: user.profile.deliveryFrequency,
        papersPerDigest: user.profile.papersPerDigest,
        emailDigestEnabled: user.profile.emailDigestEnabled,
        interests: user.profile.interests.map((pi) => ({
          id: pi.interest.id,
          name: pi.interest.name,
          slug: pi.interest.slug,
          category: pi.interest.category,
        })),
      },
    });
  } catch (error) {
    return handleApiError(profileLogger, "Failed to fetch profile.", error, {
      method: "GET",
    });
  }
}

export async function POST(request: NextRequest) {
  const originCheck = validateSameOrigin(request);
  if (!originCheck.ok) {
    return originCheck.response;
  }

  const access = await requireAuthenticatedMappedUser();
  if (!access.ok) {
    return access.response;
  }

  const parsed = await parseJsonBody(request, ProfileUpdateSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const data = parsed.data;

  try {
    const existingUser = await prisma.user.findUnique({
      where: { id: access.prismaUser.id },
      select: { id: true, name: true },
    });

    if (!existingUser) {
      return apiErrorResponse(404, "Authenticated user record not found.", {
        code: "USER_NOT_FOUND",
      });
    }

    const updatedName = data.name || existingUser.name;
    const researchLevel = (data.researchLevel as ResearchLevel) || ResearchLevel.GRADUATE;
    const deliveryFrequency =
      (data.deliveryFrequency as DeliveryFrequency) || DeliveryFrequency.EVERY_3_DAYS;

    await prisma.user.update({
      where: { id: existingUser.id },
      data: { name: updatedName },
    });

    const profile = await prisma.researchProfile.upsert({
      where: { userId: existingUser.id },
      update: {
        academicField: data.academicField,
        researchLevel,
        researchContext: data.researchContext || "",
        researchGoals: data.researchGoals || [],
        deliveryFrequency,
        papersPerDigest: data.papersPerDigest,
        emailDigestEnabled: data.emailDigestEnabled,
      },
      create: {
        userId: existingUser.id,
        academicField: data.academicField,
        researchLevel,
        researchContext: data.researchContext || "",
        researchGoals: data.researchGoals || [],
        deliveryFrequency,
        papersPerDigest: data.papersPerDigest,
        emailDigestEnabled: data.emailDigestEnabled,
      },
    });

    await prisma.researchProfileInterest.deleteMany({
      where: { researchProfileId: profile.id },
    });

    const interestRecords = await prisma.interest.findMany({
      where: { slug: { in: data.interestSlugs } },
    });

    if (interestRecords.length > 0) {
      await prisma.researchProfileInterest.createMany({
        data: interestRecords.map((i) => ({
          researchProfileId: profile.id,
          interestId: i.id,
        })),
      });
    }

    return NextResponse.json({
      success: true,
      message: "Research profile updated successfully",
      profileId: profile.id,
      userId: existingUser.id,
    });
  } catch (error) {
    return handleApiError(profileLogger, "Failed to save profile.", error, {
      method: "POST",
    });
  }
}
