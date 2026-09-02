// lib/email/types.ts

export interface DigestPaper {
  id: string;
  title: string;
  authors: string[];
  journal?: string | null;
  publicationDate?: string | null;
  relevanceScore: number;
  relevanceLabel: string;
  explanation: string;
  matchedInterests: string[];
  summary: string;
  keyFindings: string[];
  limitations: string[];
  url?: string | null;
  doi?: string | null;
}

export interface ResearchDigestData {
  recipientEmail: string;
  recipientName: string;
  academicField?: string;
  userInterests: string[];
  papers: DigestPaper[];
  generatedAt: string;
  appUrl: string;
}

export interface EmailDeliveryResult {
  success: boolean;
  deliveryId?: string;
  status: "SENT" | "FAILED" | "SKIPPED";
  provider: string;
  providerMessageId?: string | null;
  papersIncluded: number;
  error?: string;
}

export interface SendDigestOptions {
  forceSend?: boolean;
  idempotencyKey?: string;
  maxPapers?: number;
}
