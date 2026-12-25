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

export type EmailDeliveryStatus =
  | "SENT"
  | "FAILED"
  | "SKIPPED"
  | "PENDING_CONFLICT"
  | "UNCERTAIN";

export interface EmailDeliveryResult {
  success: boolean;
  deliveryId?: string;
  status: EmailDeliveryStatus;
  code?: string;
  provider: string;
  providerMessageId?: string | null;
  papersIncluded: number;
  error?: string;
}

export interface SendDigestOptions {
  /** Authoritative verified recipient email supplied strictly from server-side auth context. */
  verifiedRecipientEmail: string;
  idempotencyKey?: string;
  maxPapers?: number;
  forceIncludeAll?: boolean;
}
