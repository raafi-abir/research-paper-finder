// lib/services/discoveryService.ts
import { prisma as defaultPrisma } from "@/lib/prisma";
import { createLogger, type Logger } from "@/lib/logger";
import { searchOpenAlexWorks as defaultSearchOpenAlexWorks, DEFAULT_RESULTS_PER_INTEREST } from "@/lib/openalex/client";
import { mapOpenAlexWorkToNormalizedPaper } from "@/lib/openalex/mapper";
import { ProfileNotFoundError } from "./errors";

const defaultDiscoveryLogger = createLogger("discovery.service");
const SAFE_DIAGNOSTIC_TOKEN = /^[A-Za-z0-9_.-]{1,64}$/;

function sanitizeDiagnosticToken(raw: unknown, fallback = "UNKNOWN_ERROR"): string {
  if (typeof raw === "string" && SAFE_DIAGNOSTIC_TOKEN.test(raw)) {
    return raw;
  }
  return fallback;
}

function extractSafeErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const record = err as { code?: unknown; status?: unknown; statusCode?: unknown };
  if (typeof record.code === "string" && SAFE_DIAGNOSTIC_TOKEN.test(record.code)) {
    return record.code;
  }
  const numericStatus =
    typeof record.statusCode === "number"
      ? record.statusCode
      : typeof record.status === "number"
      ? record.status
      : undefined;
  if (numericStatus !== undefined && Number.isInteger(numericStatus) && numericStatus >= 100 && numericStatus <= 599) {
    return `HTTP_${numericStatus}`;
  }
  return undefined;
}

export const MIN_RESULTS_PER_INTEREST = 1;
export const MAX_RESULTS_PER_INTEREST = 20;

export interface DiscoveryOptions {
  /** Trusted, server-resolved Prisma User.id (never from untrusted client input). */
  prismaUserId: string;
  resultsPerInterest?: number;
}

export interface DiscoveryDeps {
  db?: typeof defaultPrisma;
  searchWorks?: typeof defaultSearchOpenAlexWorks;
  logger?: Logger;
}

export interface DiscoverySummary {
  interestsProcessed: number;
  papersFound: number;
  newPapersSaved: number;
  existingPapers: number;
  errors: { interest: string; code: string; error: string }[];
}

/**
 * Service that discovers academic papers for a user from OpenAlex based on their research interests.
 *
 * Security invariant: requires an explicitly resolved Prisma User.id and NEVER
 * accepts caller-supplied emails or falls back to demo/default accounts.
 */
export async function discoverPapersForUser(
  options: DiscoveryOptions,
  deps?: DiscoveryDeps
): Promise<DiscoverySummary> {
  const prisma = deps?.db ?? defaultPrisma;
  const searchOpenAlexWorks = deps?.searchWorks ?? defaultSearchOpenAlexWorks;
  const discoveryLogger = deps?.logger ?? defaultDiscoveryLogger;

  const prismaUserId = typeof options.prismaUserId === "string" ? options.prismaUserId.trim() : "";
  if (!prismaUserId) {
    throw new Error("A verified Prisma userId is required for research discovery.");
  }

  const rawResults = options.resultsPerInterest ?? DEFAULT_RESULTS_PER_INTEREST;
  if (
    !Number.isInteger(rawResults) ||
    rawResults < MIN_RESULTS_PER_INTEREST ||
    rawResults > MAX_RESULTS_PER_INTEREST
  ) {
    throw new Error(
      `resultsPerInterest must be an integer between ${MIN_RESULTS_PER_INTEREST} and ${MAX_RESULTS_PER_INTEREST}.`
    );
  }
  const resultsPerInterest = rawResults;

  // 1. Locate user & profile strictly by trusted Prisma userId (no email fallback)
  const user = await prisma.user.findUnique({
    where: { id: prismaUserId },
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

  if (!user || !user.profile) {
    throw new ProfileNotFoundError("Research profile not found for the authenticated user.");
  }

  const profileInterests = user.profile.interests.map((pi) => pi.interest);
  if (profileInterests.length === 0) {
    return {
      interestsProcessed: 0,
      papersFound: 0,
      newPapersSaved: 0,
      existingPapers: 0,
      errors: [],
    };
  }

  const summary: DiscoverySummary = {
    interestsProcessed: 0,
    papersFound: 0,
    newPapersSaved: 0,
    existingPapers: 0,
    errors: [],
  };

  // In-memory query deduplication within this discovery run
  const processedInterestSlugs = new Set<string>();

  for (const interest of profileInterests) {
    if (processedInterestSlugs.has(interest.slug)) {
      continue;
    }
    processedInterestSlugs.add(interest.slug);
    summary.interestsProcessed++;

    try {
      // Respectful pacing between sequential queries
      await new Promise((resolve) => setTimeout(resolve, 100));

      const response = await searchOpenAlexWorks(interest.name, {
        perPage: resultsPerInterest,
      });

      const works = response.results || [];
      summary.papersFound += works.length;

      for (const work of works) {
        if (!work.id) continue;

        const normalized = mapOpenAlexWorkToNormalizedPaper(work);

        // Deduplication Step:
        // 1. Match by source + externalId
        let existingPaper = await prisma.paper.findFirst({
          where: {
            source: "OPENALEX",
            externalId: normalized.externalId,
          },
        });

        // 2. If not found by externalId, match by DOI if DOI is present
        if (!existingPaper && normalized.doi) {
          existingPaper = await prisma.paper.findFirst({
            where: {
              doi: normalized.doi,
            },
          });
        }

        let paperId: string;

        if (existingPaper) {
          paperId = existingPaper.id;
          summary.existingPapers++;

          // Update citation count if higher or if missing fields can be enriched
          if (
            normalized.citationCount > existingPaper.citationCount ||
            (!existingPaper.abstract && normalized.abstract)
          ) {
            await prisma.paper.update({
              where: { id: existingPaper.id },
              data: {
                citationCount: Math.max(existingPaper.citationCount, normalized.citationCount),
                abstract: existingPaper.abstract || normalized.abstract,
                journal: existingPaper.journal || normalized.journal,
                conference: existingPaper.conference || normalized.conference,
              },
            });
          }
        } else {
          const createdPaper = await prisma.paper.create({
            data: {
              title: normalized.title,
              abstract: normalized.abstract,
              authors: normalized.authors,
              journal: normalized.journal,
              conference: normalized.conference,
              publicationDate: normalized.publicationDate,
              doi: normalized.doi,
              url: normalized.url,
              citationCount: normalized.citationCount,
              source: normalized.source,
              externalId: normalized.externalId,
            },
          });
          paperId = createdPaper.id;
          summary.newPapersSaved++;
        }

        // Link Paper to Interest
        await prisma.paperInterest.upsert({
          where: {
            paperId_interestId: {
              paperId: paperId,
              interestId: interest.id,
            },
          },
          update: {},
          create: {
            paperId: paperId,
            interestId: interest.id,
            relevanceScore: null,
          },
        });
      }
    } catch (err: unknown) {
      // Never log or expose raw error objects, messages, URLs, hostnames, stacks, or secrets.
      const safeErrorName =
        err instanceof Error
          ? sanitizeDiagnosticToken(err.name, "Error")
          : sanitizeDiagnosticToken(typeof err, "UNKNOWN_ERROR");
      const safeUpstreamCode = extractSafeErrorCode(err);

      discoveryLogger.error("Error discovering papers for interest", {
        operation: "discoverPapersForUser",
        userId: prismaUserId,
        interestSlug: sanitizeDiagnosticToken(interest.slug, "unknown-interest"),
        errorCode: "DISCOVERY_INTEREST_FAILED",
        errorName: safeErrorName,
        ...(safeUpstreamCode ? { upstreamCode: safeUpstreamCode } : {}),
      });
      summary.errors.push({
        interest: interest.name,
        code: "DISCOVERY_INTEREST_FAILED",
        error: "Unable to fetch papers for this interest right now.",
      });
      // Do not crash the entire process if one interest fails
    }
  }

  return summary;
}

