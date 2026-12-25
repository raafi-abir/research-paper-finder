import { NextRequest, NextResponse } from "next/server";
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
import { updateUserProfileAtomic } from "@/lib/services/profileService";
import { ProfileUserNotFoundError, ProfileValidationError } from "@/lib/services/errors";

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
          email: access.authUser.email,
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
        email: access.authUser.email,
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

  try {
    const updated = await updateUserProfileAtomic(access.prismaUser.id, parsed.data);

    return NextResponse.json({
      success: true,
      message: "Research profile updated successfully",
      profileId: updated.profileId,
      userId: updated.userId,
    });
  } catch (error) {
    if (error instanceof ProfileUserNotFoundError) {
      return apiErrorResponse(404, error.message, {
        code: error.code,
      });
    }
    if (error instanceof ProfileValidationError) {
      return apiErrorResponse(400, error.message, {
        code: error.code,
        details: error.details,
      });
    }
    return handleApiError(profileLogger, "Failed to save profile.", error, {
      method: "POST",
    });
  }
}
