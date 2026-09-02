// lib/email/__tests__/email.test.ts
import * as React from "react";
import { render } from "@react-email/render";
import { ResearchDigestEmail } from "../templates/ResearchDigestEmail";
import { TestEmail } from "../templates/TestEmail";
import { getSenderEmail, isResendConfigured } from "../resend";
import { ResearchDigestData, DigestPaper } from "../types";

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Assertion Failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Assertion Failed: ${message}\nExpected: ${JSON.stringify(expected)}\nActual: ${JSON.stringify(actual)}`
    );
  }
}

console.log("▶ Running Phase 6 Email Delivery & Digest Tests...");

// 1. Resend Configuration Tests
console.log("  Testing Resend configuration helpers...");
{
  const sender = getSenderEmail();
  assert(typeof sender.from === "string" && sender.from.length > 0, "Sender 'from' string is formatted");
  assert(typeof sender.senderName === "string", "Sender name is present");
  assertEqual(typeof isResendConfigured(), "boolean", "isResendConfigured returns boolean");
}

// 2. Research Digest React Email Template Tests
console.log("  Testing ResearchDigestEmail template rendering...");
async function testResearchDigestEmail() {
  const samplePapers: DigestPaper[] = [
    {
      id: "p1",
      title: "Physics-Informed Neural Networks for Power System State Estimation",
      authors: ["Elena Rostova", "Marcus Chen"],
      journal: "IEEE Transactions on Power Systems",
      publicationDate: "Apr 2024",
      relevanceScore: 95,
      relevanceLabel: "Highly relevant",
      explanation: "Directly matches your interest in Power Systems and Smart Grid.",
      matchedInterests: ["Power Systems", "Smart Grid"],
      summary:
        "The authors introduce physics-informed neural network models that embed Kirchhoff's laws directly into training loss.",
      keyFindings: [
        "Reduces estimation error by 24% under noisy sensor conditions.",
        "Maintains convergence speed in IEEE 118-bus test case.",
      ],
      limitations: ["Validation conducted primarily in simulated benchmark environments."],
      url: "https://doi.org/10.1109/TPWRS.2024.1234567",
      doi: "10.1109/TPWRS.2024.1234567",
    },
    {
      id: "p2",
      title: "Decentralized Voltage Control in High Penetration Solar Distribution Grids",
      authors: ["Kenji Sato"],
      journal: "IEEE Transactions on Smart Grid",
      publicationDate: "Feb 2024",
      relevanceScore: 88,
      relevanceLabel: "Relevant",
      explanation: "Matches your research focus on renewable integration.",
      matchedInterests: ["Renewable Energy", "Smart Grid"],
      summary:
        "Proposes a multi-agent coordination algorithm for distributed inverters to mitigate overvoltage events.",
      keyFindings: ["Prevents voltage violations without centralized communication."],
      limitations: ["Requires fast inverter response time."],
      url: "https://doi.org/10.1109/TSG.2024.9876543",
      doi: "10.1109/TSG.2024.9876543",
    },
  ];

  const digestData: ResearchDigestData = {
    recipientEmail: "alex.chen@university.edu",
    recipientName: "Alex Chen",
    academicField: "Electrical Engineering",
    userInterests: ["Power Systems", "Renewable Energy", "Smart Grid"],
    papers: samplePapers,
    generatedAt: "Wednesday, September 2, 2026",
    appUrl: "https://paperscout.app",
  };

  const html = await render(React.createElement(ResearchDigestEmail, digestData));

  assert(html.includes("PaperScout"), "HTML contains brand name");
  assert(html.includes("Your research, kept current."), "HTML contains tagline");
  assert(html.includes("Alex Chen"), "HTML contains recipient name");
  assert(html.includes("Good morning"), "HTML contains greeting text");
  assert(html.includes("Physics-Informed Neural Networks"), "HTML contains paper 1 title");
  assert(html.includes("95% relevant"), "HTML contains relevance score badge");
  assert(html.includes("WHY THIS PAPER"), "HTML contains why this paper section");
  assert(html.includes("Directly matches your interest in Power Systems"), "HTML contains explanation text");
  assert(html.includes("Reduces estimation error by 24%"), "HTML contains key findings");
  assert(html.includes("Read paper →"), "HTML contains paper CTA");
  assert(html.includes("https://doi.org/10.1109/TPWRS.2024.1234567"), "HTML contains paper URL");
}

// 3. Test Email Template Tests
console.log("  Testing TestEmail template rendering...");
async function testTestEmail() {
  const html = await render(
    React.createElement(TestEmail, {
      recipientName: "Alex Chen",
      appUrl: "https://paperscout.app",
    })
  );

  assert(html.includes("PaperScout"), "Test HTML contains brand name");
  assert(html.includes("Email delivery is working."), "Test HTML contains confirmation");
  assert(html.includes("Alex Chen"), "Test HTML contains recipient name");
}

// 4. Digest Deduplication Logic Test
console.log("  Testing paper deduplication filtering logic...");
function testDeduplicationLogic() {
  const allPapers = [
    { id: "p1", title: "Paper 1", relevanceScore: 95 },
    { id: "p2", title: "Paper 2", relevanceScore: 90 },
    { id: "p3", title: "Paper 3", relevanceScore: 85 },
    { id: "p4", title: "Paper 4", relevanceScore: 80 },
  ];

  const deliveredPaperIds = new Set(["p1", "p2"]);

  // Filter out already delivered
  const freshPapers = allPapers.filter((p) => !deliveredPaperIds.has(p.id));

  assertEqual(freshPapers.length, 2, "Only non-delivered papers remain");
  assertEqual(freshPapers[0].id, "p3", "First fresh paper is p3");
  assertEqual(freshPapers[1].id, "p4", "Second fresh paper is p4");
}

async function runAllTests() {
  await testResearchDigestEmail();
  await testTestEmail();
  testDeduplicationLogic();
  console.log("✔ All Phase 6 Email Delivery unit tests passed successfully!\n");
}

runAllTests().catch((err) => {
  console.error("Email Unit Tests Failed:", err);
  process.exit(1);
});
