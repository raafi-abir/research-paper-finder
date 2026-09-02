# Email Delivery with Resend (Phase 6)

## 1. Architecture Overview

PaperScout's Email Delivery system compiles personalized, ranked academic intelligence into structured briefings and delivers them directly to users via **Resend** and **React Email**.

```text
User Profile (Interests, Goals, Preferences)
                     │
                     ▼
┌─────────────────────────────────────────────────────────────┐
│                 Digest Builder Pipeline                     │
│                                                             │
│  1. Check User Preferences (emailDigestEnabled)             │
│  2. Exclude previously sent papers (UserPaperDelivery)      │
│  3. Retrieve new candidate papers                           │
│  4. Run Phase 4 Relevance Ranking (rankAndDiversifyPapers)  │
│  5. Select Top 3–5 Ranked Papers                            │
│  6. Attach Phase 5 AI Analysis (PaperAnalysis)              │
│  7. Skip send if 0 qualifying papers                        │
└────────────────────────────┬────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────┐
│                  Email Delivery Service                     │
│                                                             │
│  - Deterministic Idempotency Key Check                      │
│  - Render React Email Template (ResearchDigestEmail)        │
│  - Resend Node.js SDK (Server-Side)                         │
│  - Record Delivery Status (EmailDelivery: PENDING -> SENT)  │
│  - Register Paper IDs in UserPaperDelivery                  │
└────────────────────────────┬────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────┐
│                   User Inbox Briefing                       │
│                                                             │
│  - "Your research, kept current."                           │
│  - 3–5 Ranked papers with % relevance badges                │
│  - Why this paper explanation                               │
│  - Executive AI summaries & key findings                    │
│  - Direct "Read paper →" link                               │
└─────────────────────────────────────────────────────────────┘
```

Official Resend Documentation Reference: [https://resend.com/nextjs](https://resend.com/nextjs)

---

## 2. Environment Configuration

The following environment variables configure email delivery:

```env
# Resend API Key (Server-side ONLY; NEVER prefix with NEXT_PUBLIC_)
RESEND_API_KEY=re_your_api_key_here

# Sender Configuration
RESEND_FROM_EMAIL=onboarding@resend.dev
RESEND_FROM_NAME=PaperScout

# Application Base URL for deep links in email
NEXT_PUBLIC_APP_URL=https://paperscout.app
```

> [!IMPORTANT]
> - For local development, `onboarding@resend.dev` delivers to the email associated with your Resend account.
> - For production, verify your custom domain in Resend and configure `RESEND_FROM_EMAIL=briefing@yourdomain.com`.
> - If `RESEND_API_KEY` is not provided in development, the system seamlessly uses a safe mock delivery provider to prevent crashes during offline testing.

---

## 3. Database Schema for Email Delivery

Two dedicated models track email history and prevent duplicate paper recommendations:

### `EmailDelivery`
Tracks the lifecycle of every email send operation:
- `id`: Unique identifier
- `userId`: Recipient user ID
- `emailType`: `"RESEARCH_DIGEST"` | `"TEST"` | `"WELCOME"`
- `recipientEmail`: Destination email address
- `status`: `"PENDING"` | `"SENT"` | `"FAILED"`
- `provider`: `"resend"` | `"mock"`
- `providerMessageId`: Message ID returned by Resend
- `idempotencyKey`: Unique string preventing duplicate sends on retries
- `paperIds`: List of paper IDs included in this digest
- `sentAt`: Timestamp when send succeeded

### `UserPaperDelivery`
Compound unique record `(userId, paperId)` ensuring that once a paper has been included in a user's research digest, it is permanently excluded from that user's subsequent digests.

---

## 4. Digest Generation Pipeline (`buildResearchDigest`)

Located at `lib/email/digestBuilder.ts`:

1. **User Eligibility**: Validates that `emailDigestEnabled === true` (unless explicitly overridden for a manual preview).
2. **Fresh Paper Isolation**: Queries `UserPaperDelivery` to find all papers already emailed to this user and excludes them from the candidate query (`{ id: { notIn: deliveredIds } }`).
3. **Relevance Scoring**: Applies the Phase 4 deterministic ranking engine (`rankAndDiversifyPapers`) to score and diversify candidates against the user's active research profile.
4. **AI Intelligence Integration**: Enriches the top 3–5 papers with Phase 5 structured summaries (`summary`, `keyFindings`, `limitations`).
5. **Zero Empty Emails**: If no qualifying new papers are available, returns `null` to prevent spamming users with empty notifications.

---

## 5. Email Delivery Service (`sendResearchDigest`)

Located at `lib/email/service.ts`:

1. **Idempotency Guarantee**: Automatically constructs a deterministic key (`research-digest/{userId}/{YYYY-MM-DD}`). If a digest has already been sent for that cycle, the duplicate send is skipped.
2. **Delivery Record**: Creates a `PENDING` record in `EmailDelivery`.
3. **Render & Send**: Renders the React Email component and executes `resend.emails.send()`.
4. **Post-Delivery Bookkeeping**: Updates the status to `SENT`, stores the Resend `messageId`, and commits delivered paper IDs to `UserPaperDelivery`.

---

## 6. API Endpoints

### `POST /api/email/research-digest`
Triggers the compilation and delivery of a research digest for the authenticated user.
```json
{
  "maxPapers": 5,
  "forceSend": false
}
```

### `POST /api/email/test`
Sends a verification test email to the authenticated user's address.

### `GET /api/email/history`
Returns recent delivery logs for the authenticated user.

---

## 7. Email Template Design

The email template (`lib/email/templates/ResearchDigestEmail.tsx`) is built with React Email and strictly reflects PaperScout's **Apple-like, editorial, calm, and minimal** design language:
- Clean off-white background (`#FAFAFA`) with crisp white card containers (`#FFFFFF`, border `#E2E8F0`).
- Slate typography (`#0F172A`, `#475569`, `#64748B`).
- Prominent `% relevant` score badge and "Why this paper" rationale.
- Clean bulleted key findings and methodological scope limitations.
- Direct link to paper source / DOI.
- Uncluttered footer with research profile management links.

---

## 8. Future Scheduler Integration

Phase 6 provides stateless, idempotent serverless functions. In Phase 7 / production deployment:
- A cloud cron trigger (such as Vercel Cron Jobs, AWS EventBridge, or QStash) can invoke a secured endpoint (e.g. `/api/cron/digest`) every 2–3 days.
- The job queries users due for briefings, calls `buildResearchDigest(user.id)`, and invokes `sendResearchDigest(user.id)` without requiring a persistent daemon process.
