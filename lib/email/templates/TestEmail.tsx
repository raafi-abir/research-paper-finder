// lib/email/templates/TestEmail.tsx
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

export function TestEmail({
  recipientName = "Researcher",
  appUrl = "https://paperscout.app",
}: {
  recipientName?: string;
  appUrl?: string;
}) {
  return (
    <Html lang="en">
      <Head />
      <Preview>PaperScout email delivery verification</Preview>
      <Body style={main}>
        <Container style={container}>
          <Section style={headerSection}>
            <Text style={logoText}>PaperScout</Text>
            <Text style={taglineText}>Your research, kept current.</Text>
          </Section>

          <Hr style={divider} />

          <Section style={contentSection}>
            <Heading as="h2" style={greetingHeading}>
              Email delivery is working.
            </Heading>
            <Text style={paragraph}>
              Hello {recipientName}, this is a verification message confirming that your PaperScout email delivery pipeline is configured and active.
            </Text>
            <Text style={paragraph}>
              When new research matching your profile is discovered and ranked, your briefings will arrive at this address.
            </Text>
          </Section>

          <Hr style={divider} />

          <Section style={ctaSection}>
            <Link href={`${appUrl}/dashboard`} style={ctaButton}>
              Open PaperScout Dashboard →
            </Link>
          </Section>

          <Section style={footerSection}>
            <Text style={footerText}>
              PaperScout · Research Intelligence Delivery
            </Text>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}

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
  maxWidth: "540px",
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

const contentSection: React.CSSProperties = {
  margin: "0 0 16px 0",
};

const greetingHeading: React.CSSProperties = {
  color: "#0F172A",
  fontSize: "20px",
  fontWeight: "700",
  letterSpacing: "-0.4px",
  margin: "0 0 12px 0",
};

const paragraph: React.CSSProperties = {
  color: "#334155",
  fontSize: "14px",
  lineHeight: "22px",
  margin: "0 0 12px 0",
};

const ctaSection: React.CSSProperties = {
  textAlign: "center",
  margin: "24px 0",
};

const ctaButton: React.CSSProperties = {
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
  margin: "0",
};
