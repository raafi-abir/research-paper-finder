// lib/email/service.ts
import * as React from "react";
import { prisma } from "@/lib/prisma";
import { getAppUrl } from "@/lib/env";
import { createLogger } from "@/lib/logger";
import { getResendClient, getSenderEmail, isResendConfigured } from "./resend";
import { ResearchDigestEmail } from "./templates/ResearchDigestEmail";
import { TestEmail } from "./templates/TestEmail";
import { ResearchDigestData, EmailDeliveryResult, SendDigestOptions } from "./types";
import { buildResearchDigest } from "./digestBuilder";

const emailLogger = createLogger("email.service");

/**
 * Send a structured research digest to a user with idempotency and delivery logging.
 */
export async function sendResearchDigest(
  userId: string,
  options: SendDigestOptions = {}
): Promise<EmailDeliveryResult> {
  // 1. Build digest
  const digest = await buildResearchDigest(userId, options);

  if (!digest || digest.papers.length === 0) {
    return {
      success: true,
      status: "SKIPPED",
      provider: "internal",
      papersIncluded: 0,
      error: "No new qualifying research papers found for this user.",
    };
  }

  // 2. Generate deterministic idempotency key for this send cycle if not specified
  const todayDate = new Date().toISOString().slice(0, 10);
  const idempotencyKey =
    options.idempotencyKey || `research-digest/${userId}/${todayDate}`;

  // Check if already sent under this idempotency key
  try {
    const existing = await prisma.emailDelivery.findUnique({
      where: { idempotencyKey },
    });

    if (existing && existing.status === "SENT") {
      return {
        success: true,
        deliveryId: existing.id,
        status: "SENT",
        provider: existing.provider,
        providerMessageId: existing.providerMessageId,
        papersIncluded: Array.isArray(existing.paperIds)
          ? (existing.paperIds as string[]).length
          : 0,
      };
    }
  } catch (err) {
    emailLogger.warn("Idempotency check query failed, proceeding with send", { error: err });
  }

  const { from } = getSenderEmail();
  const subject = `PaperScout Research Briefing — ${digest.papers[0]?.title.slice(0, 60)}...`;
  const paperIds = digest.papers.map((p) => p.id);

  // 3. Create delivery record in database
  let deliveryRecord;
  try {
    deliveryRecord = await prisma.emailDelivery.create({
      data: {
        userId,
        emailType: "RESEARCH_DIGEST",
        recipientEmail: digest.recipientEmail,
        status: "PENDING",
        provider: isResendConfigured() ? "resend" : "mock",
        idempotencyKey,
        paperIds,
      },
    });
  } catch (err) {
    emailLogger.warn("Failed to create EmailDelivery PENDING record", { error: err });
  }

  // 4. Send email via Resend (or Mock provider in offline/dev mode)
  const resend = getResendClient();

  if (resend) {
    try {
      const response = await resend.emails.send({
        from,
        to: digest.recipientEmail,
        subject,
        react: React.createElement(ResearchDigestEmail, digest),
      });

      if (response.error) {
        throw new Error(response.error.message || "Resend email delivery failed.");
      }

      const messageId = response.data?.id || null;

      // Update delivery record to SENT
      if (deliveryRecord) {
        await prisma.emailDelivery.update({
          where: { id: deliveryRecord.id },
          data: {
            status: "SENT",
            providerMessageId: messageId,
            sentAt: new Date(),
          },
        });
      }

      // Record delivered papers in UserPaperDelivery
      await recordUserPaperDeliveries(userId, paperIds);

      emailLogger.info("Research digest sent", {
        recipientEmail: digest.recipientEmail,
        paperCount: paperIds.length,
        providerMessageId: messageId,
      });

      return {
        success: true,
        deliveryId: deliveryRecord?.id,
        status: "SENT",
        provider: "resend",
        providerMessageId: messageId,
        papersIncluded: paperIds.length,
      };
    } catch (sendError) {
      const errMessage = sendError instanceof Error ? sendError.message : "Unknown send error";
      emailLogger.error("Resend send failure", { error: sendError });

      if (deliveryRecord) {
        await prisma.emailDelivery.update({
          where: { id: deliveryRecord.id },
          data: {
            status: "FAILED",
            error: errMessage,
          },
        });
      }

      return {
        success: false,
        deliveryId: deliveryRecord?.id,
        status: "FAILED",
        provider: "resend",
        papersIncluded: paperIds.length,
        error: errMessage,
      };
    }
  } else {
    // Development / Mock mode when RESEND_API_KEY is unset
    emailLogger.info("RESEND_API_KEY not set; simulating research digest delivery", {
      recipientEmail: digest.recipientEmail,
      paperCount: paperIds.length,
    });

    if (deliveryRecord) {
      await prisma.emailDelivery.update({
        where: { id: deliveryRecord.id },
        data: {
          status: "SENT",
          providerMessageId: `mock_${Date.now()}`,
          sentAt: new Date(),
        },
      });
    }

    // Record delivered papers in UserPaperDelivery
    await recordUserPaperDeliveries(userId, paperIds);

    return {
      success: true,
      deliveryId: deliveryRecord?.id,
      status: "SENT",
      provider: "mock",
      providerMessageId: `mock_${Date.now()}`,
      papersIncluded: paperIds.length,
    };
  }
}

/**
 * Send a verification test email to a user.
 */
export async function sendTestEmail(
  userId: string,
  recipientEmail: string,
  recipientName = "Researcher"
): Promise<EmailDeliveryResult> {
  const { from } = getSenderEmail();
  const subject = "PaperScout — Email Delivery Verification";
  const appUrl = getAppUrl();

  let deliveryRecord;
  try {
    deliveryRecord = await prisma.emailDelivery.create({
      data: {
        userId,
        emailType: "TEST",
        recipientEmail,
        status: "PENDING",
        provider: isResendConfigured() ? "resend" : "mock",
      },
    });
  } catch (err) {
    emailLogger.warn("Failed to create test EmailDelivery record", { error: err });
  }

  const resend = getResendClient();

  if (resend) {
    try {
      const response = await resend.emails.send({
        from,
        to: recipientEmail,
        subject,
        react: React.createElement(TestEmail, { recipientName, appUrl }),
      });

      if (response.error) {
        throw new Error(response.error.message || "Test email delivery failed.");
      }

      const messageId = response.data?.id || null;

      if (deliveryRecord) {
        await prisma.emailDelivery.update({
          where: { id: deliveryRecord.id },
          data: {
            status: "SENT",
            providerMessageId: messageId,
            sentAt: new Date(),
          },
        });
      }

      return {
        success: true,
        deliveryId: deliveryRecord?.id,
        status: "SENT",
        provider: "resend",
        providerMessageId: messageId,
        papersIncluded: 0,
      };
    } catch (err) {
      const errMessage = err instanceof Error ? err.message : "Failed to send test email";
      if (deliveryRecord) {
        await prisma.emailDelivery.update({
          where: { id: deliveryRecord.id },
          data: {
            status: "FAILED",
            error: errMessage,
          },
        });
      }

      return {
        success: false,
        deliveryId: deliveryRecord?.id,
        status: "FAILED",
        provider: "resend",
        papersIncluded: 0,
        error: errMessage,
      };
    }
  } else {
    // Mock test email
    emailLogger.info("Simulating test email delivery", { recipientEmail });

    if (deliveryRecord) {
      await prisma.emailDelivery.update({
        where: { id: deliveryRecord.id },
        data: {
          status: "SENT",
          providerMessageId: `mock_test_${Date.now()}`,
          sentAt: new Date(),
        },
      });
    }

    return {
      success: true,
      deliveryId: deliveryRecord?.id,
      status: "SENT",
      provider: "mock",
      providerMessageId: `mock_test_${Date.now()}`,
      papersIncluded: 0,
    };
  }
}

/**
 * Record delivered paper IDs in UserPaperDelivery to prevent future duplicates.
 */
async function recordUserPaperDeliveries(userId: string, paperIds: string[]) {
  try {
    for (const paperId of paperIds) {
      await prisma.userPaperDelivery.upsert({
        where: {
          userId_paperId: { userId, paperId },
        },
        create: {
          userId,
          paperId,
        },
        update: {
          sentAt: new Date(),
        },
      });
    }
  } catch (err) {
    emailLogger.warn("Failed to record UserPaperDelivery records", { error: err });
  }
}
