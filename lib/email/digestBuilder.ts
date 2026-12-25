// lib/email/digestBuilder.ts
import { prisma as defaultPrisma } from "@/lib/prisma";
import { getAppUrl } from "@/lib/env";
import { rankAndDiversifyPapers } from "@/lib/ranking/engine";
import { UserProfileContext, PaperCandidate } from "@/lib/ranking/types";
import { ProfileNotFoundError } from "@/lib/services/errors";
import { normalizeAndValidateRecipientEmail } from "./recipient";
import { DigestPaper, ResearchDigestData } from "./types";

export interface BuildDigestOptions {
  /** Authoritative verified recipient email from server-side auth context (never client input). */
  verifiedRecipientEmail: string;
  maxPapers?: number;
  forceIncludeAll?: boolean; // ignore already-sent paper filter for previewing content
}

export interface DigestBuilderDeps {
  db?: typeof defaultPrisma;
}

/**
 * Build a structured, personalized research digest for a specific user.
 * Combines Phase 4 relevance ranking and Phase 5 AI summaries.
 * Returns null if the user has opted out of digests or no new qualifying papers exist.
 *
 * Security invariants:
 * - Always requires and validates an authoritative server-side recipient email;
 *   never silently falls back to stale Prisma `user.email`.
 * - User-triggered digest generation ALWAYS respects `emailDigestEnabled === false`.
 *   Any future automated/scheduled digest bypass must use a separate explicitly
 *   authorized server-side mechanism.
 */
export async function buildResearchDigest(
  userId: string,
  options: BuildDigestOptions,
  deps?: DigestBuilderDeps
): Promise<ResearchDigestData | null> {
  const verifiedRecipientEmail = normalizeAndValidateRecipientEmail(
    options.verifiedRecipientEmail
  );
  const prisma = deps?.db ?? defaultPrisma;

  // 1. Load user profile and interests
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      profile: {
        include: {
          interests: {
            include: { interest: true },
          },
        },
      },
    },
  });

  if (!user || !user.profile) {
    throw new ProfileNotFoundError("Research profile not found for the authenticated user.");
  }

  // Unconditionally enforce digest opt-out (forceSend bypass is strictly disallowed).
  if (!user.profile.emailDigestEnabled) {
    return null;
  }

  // 2. Fetch previously delivered papers to exclude them
  let excludedPaperIds: string[] = [];
  if (!options.forceIncludeAll) {
    const delivered = await prisma.userPaperDelivery.findMany({
      where: { userId },
      select: { paperId: true },
    });
    excludedPaperIds = delivered.map((d) => d.paperId);
  }

  // 3. Query candidate papers from database
  const candidates = await prisma.paper.findMany({
    where: {
      ...(excludedPaperIds.length > 0 ? { id: { notIn: excludedPaperIds } } : {}),
    },
    include: {
      interests: {
        include: { interest: true },
      },
      analyses: {
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
    take: 50,
  });

  if (candidates.length === 0) {
    return null; // Empty digest: skip sending
  }

  // 4. Build Phase 4 user ranking context
  const userProfileContext: UserProfileContext = {
    academicField: user.profile.academicField,
    researchLevel: user.profile.researchLevel as UserProfileContext["researchLevel"],
    researchContext: user.profile.researchContext,
    researchGoals: Array.isArray(user.profile.researchGoals)
      ? (user.profile.researchGoals as string[])
      : [],
    interests: user.profile.interests.map((pi) => ({
      id: pi.interest.id,
      name: pi.interest.name,
      slug: pi.interest.slug,
      category: pi.interest.category,
    })),
  };

  // Convert DB papers to ranking candidates
  const candidateList: PaperCandidate[] = candidates.map((p) => ({
    id: p.id,
    title: p.title,
    abstract: p.abstract,
    publicationDate: p.publicationDate,
    citationCount: p.citationCount,
    interests: p.interests.map((pi) => ({
      interest: {
        id: pi.interest.id,
        name: pi.interest.name,
        slug: pi.interest.slug,
      },
    })),
  }));

  // 5. Run Phase 4 ranking & diversity engine
  const { papers: rankedCandidates } = rankAndDiversifyPapers(candidateList, userProfileContext);

  if (rankedCandidates.length === 0) {
    return null;
  }

  // Determine paper count (default: 3–5)
  const maxPapers = Math.min(
    5,
    Math.max(1, options.maxPapers || user.profile.papersPerDigest || 5)
  );
  const selectedRanked = rankedCandidates.slice(0, maxPapers);

  // 6. Map to DigestPaper structure including Phase 5 AI insights
  const digestPapers: DigestPaper[] = selectedRanked.map((ranked) => {
    const rawPaper = candidates.find((c) => c.id === ranked.id);
    const analysis = rawPaper?.analyses?.[0];

    // Extract authors array safely
    let authorsList: string[] = [];
    if (rawPaper && Array.isArray(rawPaper.authors)) {
      authorsList = rawPaper.authors as string[];
    }

    // Extract key findings
    let keyFindings: string[] = [];
    if (analysis?.findings && typeof analysis.findings === "object") {
      const findingsObj = analysis.findings as { mainFindings?: unknown };
      if (Array.isArray(findingsObj.mainFindings)) {
        keyFindings = findingsObj.mainFindings as string[];
        keyFindings = keyFindings.slice(0, 3);
      }
    }

    // Extract limitations
    let limitations: string[] = [];
    if (analysis?.limitations && typeof analysis.limitations === "object") {
      const limObj = analysis.limitations as {
        authorStated?: unknown;
        inferred?: unknown;
      };
      if (Array.isArray(limObj.authorStated) && limObj.authorStated.length > 0) {
        limitations = (limObj.authorStated as string[]).slice(0, 2);
      } else if (Array.isArray(limObj.inferred)) {
        limitations = (limObj.inferred as string[]).slice(0, 2);
      }
    }

    // Format publication date string
    const pubDateStr = rawPaper?.publicationDate
      ? new Date(rawPaper.publicationDate).toLocaleDateString("en-US", {
          year: "numeric",
          month: "short",
        })
      : null;

    return {
      id: ranked.id,
      title: rawPaper?.title || ranked.title,
      authors: authorsList,
      journal: rawPaper?.journal || rawPaper?.conference || null,
      publicationDate: pubDateStr,
      relevanceScore: ranked.relevanceScore,
      relevanceLabel: ranked.relevanceLabel,
      explanation: ranked.explanation,
      matchedInterests: ranked.matchedInterests,
      summary:
        analysis?.summary ||
        rawPaper?.abstract?.slice(0, 280) ||
        "Key empirical and theoretical study within your monitored research area.",
      keyFindings:
        keyFindings.length > 0
          ? keyFindings
          : [
              "Presents empirical results validated against standard baseline configurations.",
              "Provides structured insights directly applicable to ongoing research in this area.",
            ],
      limitations:
        limitations.length > 0
          ? limitations
          : ["Evaluation is focused on standard benchmark test scenarios."],
      url: rawPaper?.url || null,
      doi: rawPaper?.doi || null,
    };
  });

  const appUrl = getAppUrl();

  return {
    recipientEmail: verifiedRecipientEmail,
    recipientName: user.name,
    academicField: user.profile.academicField,
    userInterests: userProfileContext.interests.map((i) => i.name),
    papers: digestPapers,
    generatedAt: new Date().toLocaleDateString("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    }),
    appUrl,
  };
}
