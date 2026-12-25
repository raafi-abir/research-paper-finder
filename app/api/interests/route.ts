import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ACADEMIC_FIELDS } from "@/lib/mockData";
import { createLogger } from "@/lib/logger";

const interestsLogger = createLogger("api.interests");

/**
 * Intentionally public read-only taxonomy endpoint.
 * Returns only shared academic interest categories/names/slugs — never user data or PII.
 */
export async function GET() {
  try {
    const dbInterests = await prisma.interest.findMany({
      orderBy: { category: "asc" },
      select: {
        id: true,
        name: true,
        slug: true,
        category: true,
      },
    });

    if (dbInterests.length > 0) {
      const categories: Record<string, Array<{ id: string; name: string; slug: string }>> = {};
      for (const item of dbInterests) {
        if (!categories[item.category]) {
          categories[item.category] = [];
        }
        categories[item.category].push({
          id: item.id,
          name: item.name,
          slug: item.slug,
        });
      }

      return NextResponse.json({
        success: true,
        source: "database",
        categories,
      });
    }
  } catch (error) {
    interestsLogger.warn("Database unavailable for public interest taxonomy; using static catalog", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }

  return NextResponse.json({
    success: true,
    source: "fallback",
    fields: ACADEMIC_FIELDS,
  });
}
