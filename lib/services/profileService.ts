import { DeliveryFrequency, ResearchLevel } from "@prisma/client";
import { prisma as defaultPrisma } from "@/lib/prisma";
import type { ProfileUpdatePayload } from "@/lib/validations";
import { ProfileUserNotFoundError, ProfileValidationError } from "./errors";

export const MAX_INTEREST_SLUGS = 30;

export interface ProfileTransactionClient {
  user: {
    findUnique: (args: {
      where: { id: string };
      select: { id: true; name: true };
    }) => Promise<{ id: string; name: string } | null>;
    update: (args: {
      where: { id: string };
      data: { name: string };
    }) => Promise<unknown>;
  };
  interest: {
    findMany: (args: {
      where: { slug: { in: string[] } };
      select?: { id: true; slug: true };
    }) => Promise<Array<{ id: string; slug: string }>>;
  };
  researchProfile: {
    findUnique: (args: {
      where: { userId: string };
      select: { id: true };
    }) => Promise<{ id: string } | null>;
    create: (args: {
      data: {
        userId: string;
        academicField: string;
        researchLevel: ResearchLevel;
        researchContext: string;
        researchGoals: string[];
        deliveryFrequency: DeliveryFrequency;
        papersPerDigest: number;
        emailDigestEnabled: boolean;
      };
    }) => Promise<{ id: string }>;
    update: (args: {
      where: { userId: string };
      data: Partial<{
        academicField: string;
        researchLevel: ResearchLevel;
        researchContext: string;
        researchGoals: string[];
        deliveryFrequency: DeliveryFrequency;
        papersPerDigest: number;
        emailDigestEnabled: boolean;
      }>;
    }) => Promise<{ id: string }>;
  };
  researchProfileInterest: {
    findMany?: (args: {
      where: { researchProfileId: string };
      select: { interestId: string };
    }) => Promise<Array<{ interestId: string }>>;
    deleteMany: (args: {
      where: { researchProfileId: string };
    }) => Promise<unknown>;
    createMany: (args: {
      data: Array<{ researchProfileId: string; interestId: string }>;
    }) => Promise<unknown>;
  };
}

export interface ProfilePrismaLike {
  $transaction: <T>(
    fn: (tx: ProfileTransactionClient) => Promise<T>
  ) => Promise<T>;
}

export interface UpdateProfileResult {
  profileId: string;
  userId: string;
  interestCount?: number;
}

/**
 * Normalizes, deduplicates, and bounds requested interest slugs.
 * Enforces MAX_INTEREST_SLUGS directly at the service layer (not just route Zod).
 */
export function normalizeInterestSlugs(rawSlugs: string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of rawSlugs) {
    if (typeof raw !== "string") continue;
    const slug = raw.trim().toLowerCase();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    normalized.push(slug);
    if (normalized.length > MAX_INTEREST_SLUGS) {
      throw new ProfileValidationError(
        "INVALID_INTERESTS",
        `At most ${MAX_INTEREST_SLUGS} interest topics may be selected.`
      );
    }
  }
  return normalized;
}

/**
 * Atomically updates a mapped Prisma user's display name, research profile,
 * and selected interest associations inside a single database transaction.
 *
 * Partial-update & security invariants:
 * - Omitted fields (`undefined`) are NEVER overwritten with defaults, `""`, or `[]`.
 * - Explicit values (`emailDigestEnabled: false`, `researchContext: ""`, `researchGoals: []`)
 *   ARE persisted as intentional updates.
 * - Defaults are applied ONLY when creating a new ResearchProfile.
 * - Rejects empty, oversized (>30), or unknown interest slugs BEFORE any mutation.
 * - Executes every query strictly through the transaction client `tx`.
 */
export async function updateUserProfileAtomic(
  prismaUserId: string,
  input: ProfileUpdatePayload,
  db?: ProfilePrismaLike
): Promise<UpdateProfileResult> {
  const userId = typeof prismaUserId === "string" ? prismaUserId.trim() : "";
  if (!userId) {
    throw new ProfileValidationError(
      "INVALID_USER_ID",
      "A verified Prisma userId is required to update a profile."
    );
  }

  if (input.academicField !== undefined) {
    if (typeof input.academicField !== "string" || !input.academicField.trim()) {
      throw new ProfileValidationError(
        "INVALID_ACADEMIC_FIELD",
        "Academic field cannot be empty or whitespace."
      );
    }
  }

  let requestedSlugs: string[] | undefined;
  if (input.interestSlugs !== undefined) {
    if (!Array.isArray(input.interestSlugs)) {
      throw new ProfileValidationError(
        "INVALID_INTERESTS",
        "Interest topics must be provided as an array."
      );
    }
    requestedSlugs = normalizeInterestSlugs(input.interestSlugs);
    if (requestedSlugs.length === 0) {
      throw new ProfileValidationError(
        "INVALID_INTERESTS",
        "At least one interest topic must be selected."
      );
    }
  }

  const client = db ?? (defaultPrisma as unknown as ProfilePrismaLike);

  return client.$transaction(async (tx) => {
    const existingUser = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true },
    });

    if (!existingUser) {
      throw new ProfileUserNotFoundError();
    }

    // Validate all replacement interest slugs BEFORE any mutation or deletion.
    let resolvedInterests: Array<{ id: string; slug: string }> | undefined;
    if (requestedSlugs !== undefined) {
      resolvedInterests = await tx.interest.findMany({
        where: { slug: { in: requestedSlugs } },
        select: { id: true, slug: true },
      });

      const foundSlugs = new Set(resolvedInterests.map((i) => i.slug.toLowerCase()));
      const unknownSlugs = requestedSlugs.filter((slug) => !foundSlugs.has(slug));
      if (unknownSlugs.length > 0) {
        throw new ProfileValidationError(
          "UNKNOWN_INTEREST_SLUGS",
          "One or more selected interest topics are invalid.",
          { unknownSlugs }
        );
      }
    }

    const existingProfile = await tx.researchProfile.findUnique({
      where: { userId: existingUser.id },
      select: { id: true },
    });

    if (!existingProfile) {
      if (!input.academicField || !input.academicField.trim()) {
        throw new ProfileValidationError(
          "INVALID_INTERESTS",
          "Academic field is required when creating a research profile."
        );
      }
      if (!resolvedInterests || resolvedInterests.length === 0) {
        throw new ProfileValidationError(
          "INVALID_INTERESTS",
          "At least one interest topic must be selected when creating a research profile."
        );
      }
    }

    if (input.name !== undefined && input.name.trim()) {
      await tx.user.update({
        where: { id: existingUser.id },
        data: { name: input.name.trim() },
      });
    }

    let profile: { id: string };
    if (!existingProfile) {
      profile = await tx.researchProfile.create({
        data: {
          userId: existingUser.id,
          academicField: input.academicField!.trim(),
          researchLevel: (input.researchLevel as ResearchLevel) ?? ResearchLevel.GRADUATE,
          researchContext: input.researchContext ?? "",
          researchGoals: input.researchGoals ?? [],
          deliveryFrequency:
            (input.deliveryFrequency as DeliveryFrequency) ?? DeliveryFrequency.EVERY_3_DAYS,
          papersPerDigest: input.papersPerDigest ?? 5,
          emailDigestEnabled: input.emailDigestEnabled ?? true,
        },
      });
    } else {
      const updateData: Partial<{
        academicField: string;
        researchLevel: ResearchLevel;
        researchContext: string;
        researchGoals: string[];
        deliveryFrequency: DeliveryFrequency;
        papersPerDigest: number;
        emailDigestEnabled: boolean;
      }> = {};

      if (input.academicField !== undefined) {
        updateData.academicField = input.academicField.trim();
      }
      if (input.researchLevel !== undefined) {
        updateData.researchLevel = input.researchLevel as ResearchLevel;
      }
      if (input.researchContext !== undefined) {
        updateData.researchContext = input.researchContext;
      }
      if (input.researchGoals !== undefined) {
        updateData.researchGoals = input.researchGoals;
      }
      if (input.deliveryFrequency !== undefined) {
        updateData.deliveryFrequency = input.deliveryFrequency as DeliveryFrequency;
      }
      if (input.papersPerDigest !== undefined) {
        updateData.papersPerDigest = input.papersPerDigest;
      }
      if (input.emailDigestEnabled !== undefined) {
        updateData.emailDigestEnabled = input.emailDigestEnabled;
      }

      if (Object.keys(updateData).length > 0) {
        profile = await tx.researchProfile.update({
          where: { userId: existingUser.id },
          data: updateData,
        });
      } else {
        profile = existingProfile;
      }
    }

    if (resolvedInterests !== undefined) {
      await tx.researchProfileInterest.deleteMany({
        where: { researchProfileId: profile.id },
      });

      await tx.researchProfileInterest.createMany({
        data: resolvedInterests.map((interest) => ({
          researchProfileId: profile.id,
          interestId: interest.id,
        })),
      });
    }

    return {
      profileId: profile.id,
      userId: existingUser.id,
      ...(resolvedInterests !== undefined ? { interestCount: resolvedInterests.length } : {}),
    };
  });
}
