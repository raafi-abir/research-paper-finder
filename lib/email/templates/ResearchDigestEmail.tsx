// lib/email/templates/ResearchDigestEmail.tsx
import * as React from "react";
import {
  Html,
  Head,
  Body,
  Container,
  Section,
  Text,
  Heading,
  Link,
  Hr,
  Preview,
} from "@react-email/components";
import { ResearchDigestData } from "../types";

export function ResearchDigestEmail({
  recipientName = "Researcher",
  userInterests = ["Power Systems", "Renewable Energy"],
  papers = [],
  generatedAt = "Today",
  appUrl = "https://paperscout.app",
}: Partial<ResearchDigestData>) {
  const previewText = `PaperScout Research Briefing — ${papers.length} new papers in ${userInterests.slice(0, 2).join(", ")}`;

  return (
    <Html lang="en">
      <Head />
      <Preview>{previewText}</Preview>
      <Body style={main}>
        <Container style={container}>
          {/* HEADER */}
          <Section style={headerSection}>
            <Text style={logoText}>PaperScout</Text>
            <Text style={taglineText}>Your research, kept current.</Text>
          </Section>

          <Hr style={divider} />

          {/* GREETING & INTRO */}
          <Section style={introSection}>
            <Heading as="h2" style={greetingHeading}>
              {`Good morning, ${recipientName}.`}
            </Heading>
            <Text style={introText}>
              Here&apos;s what&apos;s worth your attention in your research areas.
            </Text>
            {userInterests.length > 0 && (
              <Text style={interestsText}>
                <span style={interestsLabel}>MONITORED TOPICS: </span>
                {userInterests.join(" · ")}
              </Text>
            )}
          </Section>

          <Hr style={divider} />

          {/* PAPERS SECTION */}
          {papers.map((paper, index) => {
            const paperNumber = (index + 1).toString().padStart(2, "0");
            const paperLink =
              paper.url || (paper.doi ? `https://doi.org/${paper.doi}` : `${appUrl}/dashboard`);

            return (
              <Section key={paper.id || index} style={paperSection}>
                {/* Number & Score Badge */}
                <Section style={paperHeaderRow}>
                  <Text style={paperNumberText}>{paperNumber}</Text>
                  <Text style={scoreBadge}>{`${paper.relevanceScore}% relevant`}</Text>
                </Section>

                {/* Title */}
                <Heading as="h3" style={paperTitle}>
                  {paper.title}
                </Heading>

                {/* Metadata */}
                <Text style={paperMeta}>
                  {paper.journal ? `${paper.journal} · ` : ""}
                  {paper.authors.slice(0, 3).join(", ")}
                  {paper.authors.length > 3 ? " et al." : ""}
                  {paper.publicationDate ? ` · ${paper.publicationDate}` : ""}
                </Text>

                {/* Why this paper */}
                {paper.explanation && (
                  <Section style={whyCard}>
                    <Text style={whyLabel}>WHY THIS PAPER</Text>
                    <Text style={whyText}>{paper.explanation}</Text>
                  </Section>
                )}

                {/* Summary */}
                {paper.summary && (
                  <Section style={summarySection}>
                    <Text style={subheading}>Summary</Text>
                    <Text style={paragraph}>{paper.summary}</Text>
                  </Section>
                )}

                {/* Key Findings */}
                {paper.keyFindings && paper.keyFindings.length > 0 && (
                  <Section style={findingsSection}>
                    <Text style={subheading}>Key Findings</Text>
                    {paper.keyFindings.map((finding, fIdx) => (
                      <Text key={fIdx} style={bulletPoint}>
                        {`• ${finding}`}
                      </Text>
                    ))}
                  </Section>
                )}

                {/* Limitations */}
                {paper.limitations && paper.limitations.length > 0 && (
                  <Section style={limitationsSection}>
                    <Text style={subheading}>Scope & Limitations</Text>
                    {paper.limitations.slice(0, 2).map((lim, lIdx) => (
                      <Text key={lIdx} style={limitationsText}>
                        {`• ${lim}`}
                      </Text>
                    ))}
                  </Section>
                )}

                {/* Read Paper CTA */}
                <Section style={ctaRow}>
                  <Link href={paperLink} style={ctaLink}>
                    Read paper →
                  </Link>
                </Section>

                {index < papers.length - 1 && <Hr style={lightDivider} />}
              </Section>
            );
          })}

          <Hr style={divider} />

          {/* VIEW FEED FOOTER CTA */}
          <Section style={footerCtaSection}>
            <Link href={`${appUrl}/dashboard`} style={feedButton}>
              View complete research feed →
            </Link>
          </Section>

          {/* FOOTER */}
          <Section style={footerSection}>
            <Text style={footerText}>
              You&apos;re receiving this briefing because PaperScout is monitoring research based on your profile.
            </Text>
            <Text style={footerLinks}>
              <Link href={`${appUrl}/profile`} style={footerLink}>
                Manage research interests
              </Link>
              {" · "}
              <Link href={`${appUrl}/dashboard`} style={footerLink}>
                PaperScout Dashboard
              </Link>
            </Text>
            <Text style={footerCopyright}>{`PaperScout · ${generatedAt}`}</Text>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}

// STYLES (Apple-like, clean editorial palette)
const main: React.CSSProperties = {
  backgroundColor: "#FAFAFA",
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  margin: "0",
  padding: "40px 0",
};

const container: React.CSSProperties = {
  backgroundColor: "#FFFFFF",
  border: "1px solid #E2E8F0",
  borderRadius: "16px",
  margin: "0 auto",
  maxWidth: "580px",
  padding: "40px 32px",
};

const headerSection: React.CSSProperties = {
  marginBottom: "16px",
};

const logoText: React.CSSProperties = {
  color: "#0F172A",
  fontSize: "20px",
  fontWeight: "700",
  letterSpacing: "-0.5px",
  margin: "0",
};

const taglineText: React.CSSProperties = {
  color: "#64748B",
  fontSize: "13px",
  margin: "4px 0 0 0",
};

const divider: React.CSSProperties = {
  borderColor: "#E2E8F0",
  margin: "24px 0",
};

const lightDivider: React.CSSProperties = {
  borderColor: "#F1F5F9",
  margin: "32px 0 24px 0",
};

const introSection: React.CSSProperties = {
  marginBottom: "8px",
};

const greetingHeading: React.CSSProperties = {
  color: "#0F172A",
  fontSize: "22px",
  fontWeight: "700",
  letterSpacing: "-0.5px",
  margin: "0 0 8px 0",
};

const introText: React.CSSProperties = {
  color: "#475569",
  fontSize: "14px",
  lineHeight: "22px",
  margin: "0 0 12px 0",
};

const interestsText: React.CSSProperties = {
  color: "#64748B",
  fontSize: "12px",
  lineHeight: "18px",
  margin: "0",
};

const interestsLabel: React.CSSProperties = {
  color: "#0F172A",
  fontFamily: "monospace",
  fontSize: "10px",
  fontWeight: "700",
};

const paperSection: React.CSSProperties = {
  marginBottom: "8px",
};

const paperHeaderRow: React.CSSProperties = {
  marginBottom: "8px",
};

const paperNumberText: React.CSSProperties = {
  color: "#94A3B8",
  display: "inline-block",
  fontFamily: "monospace",
  fontSize: "14px",
  fontWeight: "700",
  margin: "0 12px 0 0",
};

const scoreBadge: React.CSSProperties = {
  backgroundColor: "#F0FDF4",
  border: "1px solid #BBF7D0",
  borderRadius: "6px",
  color: "#166534",
  display: "inline-block",
  fontSize: "11px",
  fontWeight: "600",
  padding: "2px 8px",
  margin: "0",
};

const paperTitle: React.CSSProperties = {
  color: "#0F172A",
  fontSize: "17px",
  fontWeight: "600",
  letterSpacing: "-0.3px",
  lineHeight: "24px",
  margin: "0 0 6px 0",
};

const paperMeta: React.CSSProperties = {
  color: "#64748B",
  fontSize: "12px",
  lineHeight: "18px",
  margin: "0 0 16px 0",
};

const whyCard: React.CSSProperties = {
  backgroundColor: "#F8FAFC",
  border: "1px solid #F1F5F9",
  borderRadius: "10px",
  padding: "12px 14px",
  margin: "0 0 16px 0",
};

const whyLabel: React.CSSProperties = {
  color: "#475569",
  fontFamily: "monospace",
  fontSize: "10px",
  fontWeight: "700",
  letterSpacing: "0.5px",
  margin: "0 0 4px 0",
};

const whyText: React.CSSProperties = {
  color: "#334155",
  fontSize: "12px",
  lineHeight: "18px",
  margin: "0",
};

const summarySection: React.CSSProperties = {
  margin: "0 0 14px 0",
};

const subheading: React.CSSProperties = {
  color: "#0F172A",
  fontSize: "13px",
  fontWeight: "600",
  margin: "0 0 6px 0",
};

const paragraph: React.CSSProperties = {
  color: "#334155",
  fontSize: "13px",
  lineHeight: "20px",
  margin: "0",
};

const findingsSection: React.CSSProperties = {
  margin: "0 0 14px 0",
};

const bulletPoint: React.CSSProperties = {
  color: "#334155",
  fontSize: "12px",
  lineHeight: "18px",
  margin: "0 0 4px 0",
};

const limitationsSection: React.CSSProperties = {
  margin: "0 0 16px 0",
};

const limitationsText: React.CSSProperties = {
  color: "#64748B",
  fontSize: "12px",
  lineHeight: "18px",
  margin: "0 0 4px 0",
};

const ctaRow: React.CSSProperties = {
  marginTop: "12px",
};

const ctaLink: React.CSSProperties = {
  color: "#0F172A",
  fontSize: "13px",
  fontWeight: "600",
  textDecoration: "none",
};

const footerCtaSection: React.CSSProperties = {
  textAlign: "center",
  margin: "24px 0",
};

const feedButton: React.CSSProperties = {
  backgroundColor: "#0F172A",
  borderRadius: "10px",
  color: "#FFFFFF",
  display: "inline-block",
  fontSize: "13px",
  fontWeight: "600",
  padding: "10px 20px",
  textDecoration: "none",
};

const footerSection: React.CSSProperties = {
  textAlign: "center",
  paddingTop: "8px",
};

const footerText: React.CSSProperties = {
  color: "#94A3B8",
  fontSize: "11px",
  lineHeight: "16px",
  margin: "0 0 8px 0",
};

const footerLinks: React.CSSProperties = {
  color: "#64748B",
  fontSize: "11px",
  margin: "0 0 8px 0",
};

const footerLink: React.CSSProperties = {
  color: "#475569",
  textDecoration: "underline",
};

const footerCopyright: React.CSSProperties = {
  color: "#CBD5E1",
  fontSize: "10px",
  margin: "0",
};
