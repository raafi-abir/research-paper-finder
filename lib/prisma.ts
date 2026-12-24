import { PrismaClient } from "@prisma/client";
import { createMockPrismaClient } from "./mockPrisma";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function createPrismaClient(): PrismaClient {
  if (!process.env.DATABASE_URL) {
    console.warn("[AI Studio] DATABASE_URL not set — using seeded in-memory mock store.");
    return createMockPrismaClient() as unknown as PrismaClient;
  }

  try {
    return new PrismaClient({
      log: process.env.NODE_ENV === "development" ? ["query", "error", "warn"] : ["error"],
    });
  } catch {
    console.warn("[AI Studio] Database not connected — using seeded in-memory mock store.");
    return createMockPrismaClient() as unknown as PrismaClient;
  }
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
