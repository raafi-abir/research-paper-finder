// lib/services/__tests__/hardening.test.ts
import {
  MAX_INTEREST_SLUGS,
  updateUserProfileAtomic,
  type ProfilePrismaLike,
  type ProfileTransactionClient,
} from "../profileService";
import {
  InvalidRecipientError,
  ProfileNotFoundError,
  ProfileUserNotFoundError,
  ProfileValidationError,
} from "../errors";
import { discoverPapersForUser } from "../discoveryService";
import { buildResearchDigest } from "../../email/digestBuilder";
import {
  extractValidProviderMessageId,
  isIdempotencyKeyUniqueError,
  sendResearchDigest,
  sendTestEmail,
  TEST_EMAIL_BLOCKING_WINDOW_MS,
  TEST_EMAIL_COOLDOWN_MS,
  type ResendLikeClient,
} from "../../email/service";
import { mapEmailDeliveryResultToHttp } from "../../email/httpStatus";
import { normalizeAndValidateRecipientEmail } from "../../email/recipient";
import { ProfileUpdateSchema } from "../../validations";
import { createLogger, type Logger } from "../../logger";
import { prisma as globalPrisma } from "../../prisma";
import type { PrismaClient } from "@prisma/client";
import type { EmailDeliveryResult, ResearchDigestData } from "../../email/types";

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Assertion Failed: ${message}`);
  }
}

interface FakeProfileState {
  user: { id: string; name: string } | null;
  interestsCatalog: Array<{ id: string; slug: string }>;
  profile: {
    id: string;
    userId: string;
    academicField: string;
    researchLevel: string;
    researchContext: string;
    researchGoals: string[];
    deliveryFrequency: string;
    papersPerDigest: number;
    emailDigestEnabled: boolean;
  } | null;
  profileInterests: Array<{ researchProfileId: string; interestId: string }>;
}

function makeTransactionalFakeDb(
  initial: FakeProfileState,
  failOn?: { step: "profile.update" | "profile.create" | "interest.deleteMany" | "interest.createMany"; error?: Error }
) {
  let state: FakeProfileState = structuredClone(initial);
  let txCalls = 0;
  const opsUsedOnTx: string[] = [];

  const db: ProfilePrismaLike = {
    async $transaction<T>(fn: (tx: ProfileTransactionClient) => Promise<T>): Promise<T> {
      txCalls++;
      const snapshot = structuredClone(state);
      const tx: ProfileTransactionClient = {
        user: {
          async findUnique({ where }) {
            opsUsedOnTx.push("user.findUnique");
            return state.user && state.user.id === where.id ? { ...state.user } : null;
          },
          async update({ where, data }) {
            opsUsedOnTx.push("user.update");
            if (!state.user || state.user.id !== where.id) throw new Error("User not found");
            state.user.name = data.name;
            return { ...state.user };
          },
        },
        interest: {
          async findMany({ where }) {
            opsUsedOnTx.push("interest.findMany");
            const wanted = new Set(where.slug.in.map((s) => s.toLowerCase()));
            return state.interestsCatalog.filter((i) => wanted.has(i.slug.toLowerCase()));
          },
        },
        researchProfile: {
          async findUnique({ where }) {
            opsUsedOnTx.push("researchProfile.findUnique");
            return state.profile && state.profile.userId === where.userId
              ? { id: state.profile.id }
              : null;
          },
          async create({ data }) {
            opsUsedOnTx.push("researchProfile.create");
            if (failOn?.step === "profile.create") {
              throw failOn.error ?? new Error("Simulated profile create failure");
            }
            state.profile = { id: "profile-new", ...data };
            return { id: state.profile.id };
          },
          async update({ where, data }) {
            opsUsedOnTx.push("researchProfile.update");
            if (failOn?.step === "profile.update") {
              throw failOn.error ?? new Error("Simulated profile update failure");
            }
            if (!state.profile || state.profile.userId !== where.userId) {
              throw new Error("Profile not found");
            }
            state.profile = { ...state.profile, ...data };
            return { id: state.profile.id };
          },
        },
        researchProfileInterest: {
          async deleteMany({ where }) {
            opsUsedOnTx.push("researchProfileInterest.deleteMany");
            if (failOn?.step === "interest.deleteMany") {
              throw failOn.error ?? new Error("Simulated delete failure");
            }
            state.profileInterests = state.profileInterests.filter(
              (pi) => pi.researchProfileId !== where.researchProfileId
            );
            return { count: 1 };
          },
          async createMany({ data }) {
            opsUsedOnTx.push("researchProfileInterest.createMany");
            if (failOn?.step === "interest.createMany") {
              throw failOn.error ?? new Error("Simulated createMany failure");
            }
            state.profileInterests.push(...data);
            return { count: data.length };
          },
        },
      };

      try {
        return await fn(tx);
      } catch (err) {
        state = snapshot;
        throw err;
      }
    },
  };

  return {
    db,
    opsUsedOnTx,
    get state() {
      return state;
    },
    get txCalls() {
      return txCalls;
    },
  };
}

interface CapturedLog {
  level: string;
  message: string;
  meta?: Record<string, unknown>;
}

function makeCapturingLogger(): { logger: Logger; logs: CapturedLog[] } {
  const logs: CapturedLog[] = [];
  const logger: Logger = {
    debug: (message, meta) => logs.push({ level: "debug", message, meta }),
    info: (message, meta) => logs.push({ level: "info", message, meta }),
    warn: (message, meta) => logs.push({ level: "warn", message, meta }),
    error: (message, meta) => logs.push({ level: "error", message, meta }),
    child: () => logger,
  };
  return { logger, logs };
}

function makeSampleDigest(recipientEmail: string): ResearchDigestData {
  return {
    recipientEmail,
    recipientName: "Ada Lovelace",
    academicField: "EEE",
    userInterests: ["Power Systems"],
    generatedAt: "Friday, December 25, 2026",
    appUrl: "https://paperscout.example.com",
    papers: [
      {
        id: "paper-1",
        title: "Grid Stability Under High Inverter Penetration",
        authors: ["A. Lovelace"],
        journal: "IEEE TPWRS",
        publicationDate: "Dec 2026",
        relevanceScore: 95,
        relevanceLabel: "Highly relevant",
        explanation: "Matches Power Systems.",
        matchedInterests: ["Power Systems"],
        summary: "Study of grid stability.",
        keyFindings: ["Stable under 80% renewables."],
        limitations: ["Simulation only."],
        url: "https://doi.org/10.1109/test",
        doi: "10.1109/test",
      },
    ],
  };
}

interface FakeDeliveryRow {
  id: string;
  userId: string;
  emailType: string;
  recipientEmail: string;
  status: string;
  provider: string;
  providerMessageId: string | null;
  idempotencyKey: string | null;
  paperIds: unknown;
  error: string | null;
  sentAt: Date | null;
  createdAt?: Date;
}

function makeFakeEmailDb(options?: {
  existingByKey?: FakeDeliveryRow[];
  failLookup?: Error;
  failCreate?: Error;
  failUpdateMany?: Error;
  failPaperDeliveryUpsert?: Error;
  failProfileCheck?: Error;
  onLookupBarrier?: () => Promise<void>;
  onUpdateMany?: (args: { where: { id?: string; status?: string }; data: Partial<FakeDeliveryRow> }) => void;
  user?: {
    id: string;
    name: string;
    email: string;
    profile: {
      academicField: string;
      researchLevel: string;
      researchContext: string | null;
      researchGoals: string[];
      papersPerDigest: number;
      emailDigestEnabled: boolean;
      interests: Array<{ interest: { id: string; name: string; slug: string; category: string } }>;
    } | null;
  } | null;
}) {
  const rows: FakeDeliveryRow[] = structuredClone(options?.existingByKey ?? []);
  const createCalls = { count: 0 };
  const updateManyCalls = { count: 0 };
  const paperDeliveryUpserts = { count: 0 };

  const defaultOptedInUser = {
    id: "u1",
    name: "Ada Lovelace",
    email: "ada@example.edu",
    profile: {
      academicField: "EEE",
      researchLevel: "GRADUATE",
      researchContext: "Grid",
      researchGoals: ["Stay updated"],
      papersPerDigest: 5,
      emailDigestEnabled: true,
      interests: [
        { interest: { id: "int-1", name: "Power Systems", slug: "power-systems", category: "Power & Energy" } },
      ],
    },
  };

  const resolvedUser = options && "user" in options ? options.user : defaultOptedInUser;

  const db = {
    user: {
      async findUnique({ select }: { select?: { profile?: { select?: { emailDigestEnabled?: boolean } } } }) {
        if (options?.failProfileCheck && select?.profile?.select?.emailDigestEnabled) {
          throw options.failProfileCheck;
        }
        return resolvedUser ?? null;
      },
    },
    emailDelivery: {
      async findUnique({ where }: { where: { idempotencyKey?: string; id?: string } }) {
        if (options?.onLookupBarrier) {
          await options.onLookupBarrier();
        }
        if (options?.failLookup) throw options.failLookup;
        if (where.idempotencyKey) {
          return rows.find((r) => r.idempotencyKey === where.idempotencyKey) ?? null;
        }
        return rows.find((r) => r.id === where.id) ?? null;
      },
      async findMany({
        where,
        take,
      }: {
        where?: { userId?: string; emailType?: string };
        take?: number;
      } = {}) {
        const filtered = rows
          .filter((r) => {
            if (where?.userId !== undefined && r.userId !== where.userId) return false;
            if (where?.emailType !== undefined && r.emailType !== where.emailType) return false;
            return true;
          })
          .sort((a, b) => {
            const ta = a.createdAt instanceof Date ? a.createdAt.getTime() : 0;
            const tb = b.createdAt instanceof Date ? b.createdAt.getTime() : 0;
            return tb - ta;
          });
        return typeof take === "number" ? filtered.slice(0, take) : filtered;
      },
      async create({ data }: { data: Omit<FakeDeliveryRow, "id" | "providerMessageId" | "error" | "sentAt"> }) {
        createCalls.count++;
        if (options?.failCreate) throw options.failCreate;
        if (data.idempotencyKey && rows.some((r) => r.idempotencyKey === data.idempotencyKey)) {
          const dupErr = Object.assign(new Error("Unique constraint failed"), {
            code: "P2002",
            meta: { target: ["idempotencyKey"] },
          });
          throw dupErr;
        }
        const created: FakeDeliveryRow = {
          id: `deliv-${rows.length + 1}`,
          userId: data.userId,
          emailType: data.emailType,
          recipientEmail: data.recipientEmail,
          status: data.status,
          provider: data.provider,
          providerMessageId: null,
          idempotencyKey: data.idempotencyKey ?? null,
          paperIds: data.paperIds ?? [],
          error: null,
          sentAt: null,
          createdAt: data.createdAt ?? new Date(),
        };
        rows.push(created);
        return { ...created };
      },
      async updateMany({
        where,
        data,
      }: {
        where: { id?: string; status?: string };
        data: Partial<FakeDeliveryRow>;
      }) {
        updateManyCalls.count++;
        options?.onUpdateMany?.({ where, data });
        if (options?.failUpdateMany) throw options.failUpdateMany;
        let count = 0;
        for (let i = 0; i < rows.length; i++) {
          const matchesId = where.id === undefined || rows[i].id === where.id;
          const matchesStatus = where.status === undefined || rows[i].status === where.status;
          if (matchesId && matchesStatus) {
            rows[i] = { ...rows[i], ...data };
            count++;
          }
        }
        return { count };
      },
    },
    userPaperDelivery: {
      async findMany() {
        return [];
      },
      async upsert() {
        paperDeliveryUpserts.count++;
        if (options?.failPaperDeliveryUpsert) throw options.failPaperDeliveryUpsert;
        return {};
      },
    },
    paper: {
      async findMany() {
        return [
          {
            id: "paper-1",
            title: "Grid Stability Under High Inverter Penetration",
            abstract: "Abstract text.",
            authors: ["A. Lovelace"],
            journal: "IEEE TPWRS",
            conference: null,
            publicationDate: new Date("2026-12-01"),
            citationCount: 12,
            doi: "10.1109/test",
            url: "https://doi.org/10.1109/test",
            interests: [
              {
                interest: {
                  id: "int-1",
                  name: "Power Systems",
                  slug: "power-systems",
                  category: "Power & Energy",
                },
              },
            ],
            analyses: [],
          },
        ];
      },
    },
  };

  return {
    db: db as unknown as PrismaClient,
    rows,
    createCalls,
    updateManyCalls,
    paperDeliveryUpserts,
  };
}

function makeFakeResend(behavior?: {
  error?: { message?: string; name?: string; statusCode?: number };
  throwError?: Error;
  id?: string;
  rawResponse?: unknown;
  hasRawResponse?: boolean;
  onSend?: () => Promise<void>;
}) {
  const sent: Array<{ to: string; from: string; subject: string; idempotencyKey?: string }> = [];
  const client: ResendLikeClient = {
    emails: {
      async send(payload, requestOptions) {
        sent.push({
          to: payload.to,
          from: payload.from,
          subject: payload.subject,
          idempotencyKey: requestOptions?.idempotencyKey,
        });
        if (behavior?.onSend) {
          await behavior.onSend();
        }
        if (behavior?.throwError) throw behavior.throwError;
        if (behavior?.hasRawResponse) return behavior.rawResponse;
        if (behavior?.error) return { data: null, error: behavior.error };
        return { data: { id: behavior?.id ?? "resend_msg_123" }, error: null };
      },
    },
  };
  return { client, sent };
}

const BASE_PROFILE_STATE: FakeProfileState = {
  user: { id: "user-1", name: "Original Name" },
  interestsCatalog: Array.from({ length: 35 }, (_, idx) => ({
    id: `int-${idx + 1}`,
    slug: idx === 0 ? "power-systems" : idx === 1 ? "smart-grid" : `topic-${idx + 1}`,
  })),
  profile: {
    id: "profile-1",
    userId: "user-1",
    academicField: "Original Field",
    researchLevel: "PHD",
    researchContext: "Saved research context",
    researchGoals: ["Original Goal"],
    deliveryFrequency: "WEEKLY",
    papersPerDigest: 3,
    emailDigestEnabled: false,
  },
  profileInterests: [{ researchProfileId: "profile-1", interestId: "int-1" }],
};

async function runTests() {
  console.log("▶ Running P0-4.5 Remediation & Service Hardening Tests...");

  const stubDigest = async (
    _userId: string,
    opts: { verifiedRecipientEmail: string }
  ): Promise<ResearchDigestData | null> => makeSampleDigest(opts.verifiedRecipientEmail);

  // =========================================================================
  // 1. PROFILE PARTIAL-UPDATE, BOUNDS, TRANSACTION-CLIENT TRAP & ROLLBACK
  // =========================================================================
  console.log("  Testing profile partial updates, bounds, rollback, and tx isolation...");

  // Trap global prisma to prove updateUserProfileAtomic uses ONLY tx
  const origUserFind = globalPrisma.user.findUnique;
  const origProfileUpsert = globalPrisma.researchProfile.upsert;
  let globalPrismaTouched = false;
  (globalPrisma.user as unknown as { findUnique: unknown }).findUnique = async () => {
    globalPrismaTouched = true;
    throw new Error("Global prisma.user.findUnique must NOT be called inside transaction!");
  };
  (globalPrisma.researchProfile as unknown as { upsert: unknown }).upsert = async () => {
    globalPrismaTouched = true;
    throw new Error("Global prisma.researchProfile.upsert must NOT be called inside transaction!");
  };

  try {
    // 19-21: Partial payload omitting emailDigestEnabled, researchContext, researchGoals, etc.
    const partialPayload = ProfileUpdateSchema.parse({ academicField: "Control Systems" });
    assert(!("emailDigestEnabled" in partialPayload), "ProfileUpdateSchema does not inject default emailDigestEnabled");
    assert(!("researchLevel" in partialPayload), "ProfileUpdateSchema does not inject default researchLevel");
    assert(!("deliveryFrequency" in partialPayload), "ProfileUpdateSchema does not inject default deliveryFrequency");

    const fake = makeTransactionalFakeDb(BASE_PROFILE_STATE);
    await updateUserProfileAtomic("user-1", partialPayload, fake.db);
    assert(fake.txCalls === 1, "Executes in single transaction");
    assert(fake.state.profile?.academicField === "Control Systems", "Updates explicit field");
    assert(fake.state.profile?.emailDigestEnabled === false, "Preserves omitted emailDigestEnabled=false");
    assert(fake.state.profile?.researchContext === "Saved research context", "Preserves omitted researchContext");
    assert(
      JSON.stringify(fake.state.profile?.researchGoals) === JSON.stringify(["Original Goal"]),
      "Preserves omitted researchGoals"
    );
    assert(fake.state.profile?.researchLevel === "PHD", "Preserves omitted researchLevel");
    assert(fake.state.profile?.deliveryFrequency === "WEEKLY", "Preserves omitted deliveryFrequency");
    assert(fake.state.profile?.papersPerDigest === 3, "Preserves omitted papersPerDigest");
    assert(fake.state.profileInterests.length === 1, "Preserves omitted interest selections");
    assert(!globalPrismaTouched, "Global prisma client never touched during transaction");

    // 22-23: Explicit empty context, empty goals, and emailDigestEnabled: false ARE persisted
    const explicitFake = makeTransactionalFakeDb({
      ...BASE_PROFILE_STATE,
      profile: { ...BASE_PROFILE_STATE.profile!, emailDigestEnabled: true },
    });
    await updateUserProfileAtomic(
      "user-1",
      {
        researchContext: "",
        researchGoals: [],
        emailDigestEnabled: false,
      },
      explicitFake.db
    );
    assert(explicitFake.state.profile?.researchContext === "", "Explicit empty researchContext persisted");
    assert(
      JSON.stringify(explicitFake.state.profile?.researchGoals) === "[]",
      "Explicit empty researchGoals persisted"
    );
    assert(explicitFake.state.profile?.emailDigestEnabled === false, "Explicit emailDigestEnabled=false persisted");

    // 24: Service-level MAX_INTEREST_SLUGS (>30) rejected directly even bypassing Zod
    const tooManySlugs = Array.from({ length: MAX_INTEREST_SLUGS + 1 }, (_, i) =>
      i === 0 ? "power-systems" : i === 1 ? "smart-grid" : `topic-${i + 1}`
    );
    const maxFake = makeTransactionalFakeDb(BASE_PROFILE_STATE);
    let threwMax = false;
    try {
      await updateUserProfileAtomic("user-1", { interestSlugs: tooManySlugs }, maxFake.db);
    } catch (err) {
      threwMax = err instanceof ProfileValidationError && err.code === "INVALID_INTERESTS";
    }
    assert(threwMax && maxFake.txCalls === 0, "Service rejects >30 interest slugs before opening transaction");

    // 25: Empty / unknown slugs & rollback on createMany / update failures
    const unknownFake = makeTransactionalFakeDb(BASE_PROFILE_STATE);
    let threwUnknown = false;
    try {
      await updateUserProfileAtomic(
        "user-1",
        { name: "Blocked", interestSlugs: ["power-systems", "does-not-exist"] },
        unknownFake.db
      );
    } catch (err) {
      threwUnknown = err instanceof ProfileValidationError && err.code === "UNKNOWN_INTEREST_SLUGS";
    }
    assert(threwUnknown && unknownFake.state.user?.name === "Original Name", "Unknown slug aborts before writes");

    const rollbackFake = makeTransactionalFakeDb(BASE_PROFILE_STATE, { step: "interest.createMany" });
    let threwCreateMany = false;
    try {
      await updateUserProfileAtomic(
        "user-1",
        { name: "Rolled Back", academicField: "New", interestSlugs: ["smart-grid"] },
        rollbackFake.db
      );
    } catch {
      threwCreateMany = true;
    }
    assert(
      threwCreateMany &&
        rollbackFake.state.user?.name === "Original Name" &&
        rollbackFake.state.profile?.academicField === "Original Field" &&
        rollbackFake.state.profileInterests[0]?.interestId === "int-1",
      "Transaction rollback preserves user, profile, and existing interests"
    );

    const missingUserFake = makeTransactionalFakeDb({ ...BASE_PROFILE_STATE, user: null });
    let threwUser = false;
    try {
      await updateUserProfileAtomic("missing", { academicField: "EEE" }, missingUserFake.db);
    } catch (err) {
      threwUser = err instanceof ProfileUserNotFoundError && err.status === 404;
    }
    assert(threwUser, "Missing user throws 404 ProfileUserNotFoundError");
    assert(!globalPrismaTouched, "Global prisma remained untouched across all profile tests");
  } finally {
    (globalPrisma.user as unknown as { findUnique: unknown }).findUnique = origUserFind;
    (globalPrisma.researchProfile as unknown as { upsert: unknown }).upsert = origProfileUpsert;
  }

  // =========================================================================
  // 2. EMAIL STATE MACHINE, P2002 TARGETS, CONDITIONAL UPDATES, OPT-OUT, KEYS
  // =========================================================================
  console.log("  Testing email state machine, P2002 target validation, and conditional updates...");

  // 1 & 2: Ambiguous network timeout / ECONNRESET / AbortError produce UNCERTAIN (NOT FAILED)
  for (const errObj of [
    Object.assign(new Error("Request timed out"), { name: "AbortError" }),
    Object.assign(new Error("read ECONNRESET"), { name: "Error", code: "ECONNRESET" }),
  ]) {
    const fakeDb = makeFakeEmailDb();
    const resend = makeFakeResend({ throwError: errObj });
    const { logger } = makeCapturingLogger();
    const res = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: "timeout-k" },
      { db: fakeDb.db, resendClient: resend.client, buildDigest: stubDigest, logger, senderFrom: "PS <a@b.c>" }
    );
    assert(res.status === "UNCERTAIN" && !res.success, `Thrown ${errObj.name} returns UNCERTAIN`);
    assert(fakeDb.rows[0]?.status === "UNCERTAIN", `DB row persisted as UNCERTAIN (never FAILED) for ${errObj.name}`);
  }

  // 3: Definitive 4xx provider rejection produces FAILED
  {
    const fakeDb = makeFakeEmailDb();
    const resend = makeFakeResend({
      error: { statusCode: 422, name: "validation_error", message: "bad domain" },
    });
    const res = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: "def-422" },
      { db: fakeDb.db, resendClient: resend.client, buildDigest: stubDigest, senderFrom: "PS <a@b.c>" }
    );
    assert(!res.success && res.status === "FAILED" && res.code === "PROVIDER_SEND_FAILED", "422 produces definite FAILED");
    assert(fakeDb.rows[0]?.status === "FAILED", "DB row persisted as FAILED for 422");
  }

  // 4: Ambiguous 5xx & 409 responses produce UNCERTAIN (NOT FAILED)
  for (const code of [500, 503, 408, 409]) {
    const fakeDb = makeFakeEmailDb();
    const resend = makeFakeResend({
      error: { statusCode: code, name: "service_unavailable", message: "upstream issue" },
    });
    const res = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: `ambig-${code}` },
      { db: fakeDb.db, resendClient: resend.client, buildDigest: stubDigest, senderFrom: "PS <a@b.c>" }
    );
    assert(!res.success && res.status === "UNCERTAIN", `HTTP ${code} treated as UNCERTAIN`);
    assert(fakeDb.rows[0]?.status === "UNCERTAIN", `DB row persisted as UNCERTAIN for HTTP ${code}`);
  }

  // 5: Failure to persist provider rejection produces UNCERTAIN
  {
    const fakeDb = makeFakeEmailDb({ failUpdateMany: new Error("DB down during failure write") });
    const resend = makeFakeResend({ error: { statusCode: 422, name: "validation_error" } });
    const res = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: "persist-fail" },
      { db: fakeDb.db, resendClient: resend.client, buildDigest: stubDigest, senderFrom: "PS <a@b.c>" }
    );
    assert(
      !res.success && res.status === "UNCERTAIN" && res.code === "PROVIDER_FAILURE_STATUS_UNPERSISTED",
      "Failure to persist rejection returns UNCERTAIN"
    );
  }

  // 6: Unexpected P2002 target produces DELIVERY_RECORD_CREATE_FAILED (NOT PENDING_CONFLICT)
  {
    assert(isIdempotencyKeyUniqueError({ code: "P2002", meta: { target: ["idempotencyKey"] } }), "Recognizes array idempotencyKey target");
    assert(isIdempotencyKeyUniqueError({ code: "P2002", meta: { target: "EmailDelivery_idempotencyKey_key" } }), "Recognizes string index target");
    assert(!isIdempotencyKeyUniqueError({ code: "P2002", meta: { target: ["id"] } }), "Rejects unrelated id target");
    assert(!isIdempotencyKeyUniqueError({ code: "P2002", meta: {} }), "Rejects missing meta.target");

    const fakeDb = makeFakeEmailDb({
      failCreate: Object.assign(new Error("Unexpected P2002"), {
        code: "P2002",
        meta: { target: ["id"] },
      }),
    });
    const resend = makeFakeResend();
    const res = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: "bad-p2002" },
      { db: fakeDb.db, resendClient: resend.client, buildDigest: stubDigest, senderFrom: "PS <a@b.c>" }
    );
    assert(
      !res.success && res.status === "FAILED" && res.code === "DELIVERY_RECORD_CREATE_FAILED",
      "Unexpected P2002 target returns DELIVERY_RECORD_CREATE_FAILED"
    );
    assert(resend.sent.length === 0, "Provider not called on unexpected P2002");
  }

  // 7: Real async concurrency barrier on idempotencyKey P2002 race — only 1 send + Idempotency-Key passed
  {
    let entered = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    const fakeDb = makeFakeEmailDb({
      onLookupBarrier: async () => {
        entered++;
        if (entered === 2) releaseBarrier();
        if (entered <= 2) await barrier;
      },
    });
    const resend = makeFakeResend();
    const [r1, r2] = await Promise.all([
      sendResearchDigest(
        "u1",
        { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: "barrier-key" },
        { db: fakeDb.db, resendClient: resend.client, buildDigest: stubDigest, senderFrom: "PS <a@b.c>" }
      ),
      sendResearchDigest(
        "u1",
        { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: "barrier-key" },
        { db: fakeDb.db, resendClient: resend.client, buildDigest: stubDigest, senderFrom: "PS <a@b.c>" }
      ),
    ]);
    assert(resend.sent.length === 1, "Concurrent barrier race invokes provider strictly once");
    assert(
      resend.sent[0].idempotencyKey === "research-digest/u1/custom/barrier-key",
      "Passes namespaced Idempotency-Key option to Resend SDK"
    );
    const statuses = [r1.status, r2.status];
    assert(statuses.includes("SENT"), "Winner reports SENT");
    assert(
      statuses.includes("PENDING_CONFLICT") || statuses.filter((s) => s === "SENT").length === 2,
      "Loser respects winner's state without double send"
    );
  }

  // 8 & 9: Delayed failure handler cannot overwrite an already SENT row; count=0 never falsely reports SENT
  {
    const fakeDb = makeFakeEmailDb();
    const resend = makeFakeResend({
      error: { statusCode: 422, name: "validation_error" },
      onSend: async () => {
        // Simulate another worker marking the row SENT before this handler tries to mark FAILED.
        fakeDb.rows[0].status = "SENT";
        fakeDb.rows[0].providerMessageId = "winner-msg-1";
      },
    });
    const res = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: "no-overwrite" },
      { db: fakeDb.db, resendClient: resend.client, buildDigest: stubDigest, senderFrom: "PS <a@b.c>" }
    );
    assert(fakeDb.rows[0].status === "SENT", "Already SENT row is NEVER overwritten by delayed FAILED handler");
    assert(res.status === "SENT" && res.providerMessageId === "winner-msg-1", "Returns actual SENT row state");

    const zeroSentDb = makeFakeEmailDb();
    const resendAccepted = makeFakeResend({
      id: "accepted-late",
      onSend: async () => {
        zeroSentDb.rows[0].status = "UNCERTAIN";
      },
    });
    const resZero = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: "zero-count-sent" },
      { db: zeroSentDb.db, resendClient: resendAccepted.client, buildDigest: stubDigest, senderFrom: "PS <a@b.c>" }
    );
    assert(
      !resZero.success && resZero.status === "UNCERTAIN",
      "Zero-count conditional update on accept path NEVER falsely reports SENT"
    );
  }

  // 10 & 11: Missing RESEND_API_KEY in prod fails closed with zero DB writes; non-prod returns SKIPPED
  {
    const prodDb = makeFakeEmailDb();
    const prodRes = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu" },
      { db: prodDb.db, resendClient: null, isProduction: true, buildDigest: stubDigest }
    );
    assert(
      !prodRes.success && prodRes.status === "FAILED" && prodRes.code === "PROVIDER_NOT_CONFIGURED",
      "Production without Resend fails closed"
    );
    assert(
      prodDb.createCalls.count === 0 && prodDb.paperDeliveryUpserts.count === 0,
      "Production missing Resend does NOT create delivery or paper-delivery records"
    );

    const devDb = makeFakeEmailDb();
    const devRes = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu" },
      { db: devDb.db, resendClient: null, isProduction: false, buildDigest: stubDigest }
    );
    assert(
      devRes.success && devRes.status === "SKIPPED" && devRes.code === "SIMULATED_MOCK_PROVIDER",
      "Non-production mock returns SKIPPED, never SENT"
    );
    assert(
      devDb.createCalls.count === 0 && devDb.paperDeliveryUpserts.count === 0,
      "Non-production mock does NOT persist fake SENT or UserPaperDelivery records"
    );
  }

  // 12 & 13: Injected buildDigest cannot bypass persisted opt-out
  {
    const optedOutDb = makeFakeEmailDb({
      user: {
        id: "u1",
        name: "Ada",
        email: "ada@example.edu",
        profile: {
          academicField: "EEE",
          researchLevel: "GRADUATE",
          researchContext: null,
          researchGoals: [],
          papersPerDigest: 5,
          emailDigestEnabled: false,
          interests: [],
        },
      },
    });
    const resend = makeFakeResend();
    const res = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu" },
      // Injecting a stubDigest that ignores opt-out must still be stopped by final boundary check.
      { db: optedOutDb.db, resendClient: resend.client, buildDigest: stubDigest, senderFrom: "PS <a@b.c>" }
    );
    assert(
      res.success && res.status === "SKIPPED" && res.code === "DIGEST_OPTED_OUT",
      "Final-boundary opt-out blocks even injected buildDigest"
    );
    assert(optedOutDb.createCalls.count === 0 && resend.sent.length === 0, "Zero DB writes / sends on final opt-out");
  }

  // 14, 15, 16: Empty userId, whitespace/control/oversized idempotencyKey, namespacing by userId
  {
    const fakeDb = makeFakeEmailDb();
    const resend = makeFakeResend();
    const emptyUser = await sendResearchDigest(
      "   ",
      { verifiedRecipientEmail: "ada@example.edu" },
      { db: fakeDb.db, resendClient: resend.client, buildDigest: stubDigest }
    );
    assert(!emptyUser.success && emptyUser.code === "INVALID_USER_ID", "Rejects whitespace-only userId");

    for (const badKey of ["   ", "", "bad\r\nkey", "x".repeat(205)]) {
      const badRes = await sendResearchDigest(
        "u1",
        { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: badKey },
        { db: fakeDb.db, resendClient: resend.client, buildDigest: stubDigest }
      );
      assert(!badRes.success && badRes.code === "INVALID_IDEMPOTENCY_KEY", `Rejects invalid key (${badKey.slice(0, 12)})`);
    }
    assert(resend.sent.length === 0 && fakeDb.createCalls.count === 0, "No DB/provider calls on invalid keys");
  }

  // 17: Existing SENT / PENDING / UNCERTAIN / FAILED replay policy
  for (const [existingStatus, expectedStatus, expectedCode] of [
    ["SENT", "SENT", "ALREADY_SENT"],
    ["PENDING", "PENDING_CONFLICT", "DELIVERY_IN_PROGRESS_OR_UNCERTAIN"],
    ["UNCERTAIN", "UNCERTAIN", "DELIVERY_IN_PROGRESS_OR_UNCERTAIN"],
    ["FAILED", "FAILED", "PREVIOUS_DELIVERY_FAILED"],
  ] as const) {
    const fakeDb = makeFakeEmailDb({
      existingByKey: [
        {
          id: `d-${existingStatus}`,
          userId: "u1",
          emailType: "RESEARCH_DIGEST",
          recipientEmail: "ada@example.edu",
          status: existingStatus,
          provider: "resend",
          providerMessageId: existingStatus === "SENT" ? "m1" : null,
          idempotencyKey: "research-digest/u1/custom/replay",
          paperIds: ["paper-1"],
          error: null,
          sentAt: existingStatus === "SENT" ? new Date() : null,
        },
      ],
    });
    const resend = makeFakeResend();
    const res = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: "replay" },
      { db: fakeDb.db, resendClient: resend.client, buildDigest: stubDigest }
    );
    assert(
      res.status === expectedStatus && res.code === expectedCode && resend.sent.length === 0,
      `Replay policy safe for ${existingStatus}`
    );
  }

  // 18: sendTestEmail handles ambiguous errors, missing prod config, and non-prod SKIPPED
  {
    const testProdDb = makeFakeEmailDb();
    const testProdRes = await sendTestEmail("u1", "ada@example.edu", "Ada", {
      db: testProdDb.db,
      resendClient: null,
      isProduction: true,
    });
    assert(
      !testProdRes.success && testProdRes.code === "PROVIDER_NOT_CONFIGURED" && testProdDb.createCalls.count === 0,
      "sendTestEmail fails closed without Resend in production"
    );

    const testDevDb = makeFakeEmailDb();
    const testDevRes = await sendTestEmail("u1", "ada@example.edu", "Ada", {
      db: testDevDb.db,
      resendClient: null,
      isProduction: false,
    });
    assert(
      testDevRes.success && testDevRes.status === "SKIPPED" && testDevDb.createCalls.count === 0,
      "sendTestEmail returns SKIPPED in non-production mock mode"
    );

    const testTimeoutDb = makeFakeEmailDb();
    const testTimeoutRes = await sendTestEmail("u1", "ada@example.edu", "Ada", {
      db: testTimeoutDb.db,
      resendClient: makeFakeResend({ throwError: new Error("socket hang up") }).client,
      senderFrom: "PS <a@b.c>",
      appUrl: "https://paperscout.example.com",
    });
    assert(
      !testTimeoutRes.success && testTimeoutRes.status === "UNCERTAIN" && testTimeoutDb.rows[0]?.status === "UNCERTAIN",
      "sendTestEmail marks ambiguous thrown errors UNCERTAIN"
    );
  }

  // =========================================================================
  // 3. DISCOVERY SANITIZATION, LOG SANITIZATION & RECIPIENT CRLF
  // =========================================================================
  console.log("  Testing discovery error sanitization, provider error names, and recipient CRLF...");

  // 26 & 27: Raw discovery exception messages never appear in response summaries
  {
    const discDb = makeFakeEmailDb();
    const { logger, logs } = makeCapturingLogger();
    const summary = await discoverPapersForUser(
      { prismaUserId: "u1", resultsPerInterest: 5 },
      {
        db: discDb.db,
        logger,
        searchWorks: async () => {
          throw new Error("GET https://internal-openalex.secret?api_key=TOPSECRET failed postgres://db:pw@host/db");
        },
      }
    );
    assert(summary.errors.length === 1, "Records per-interest failure");
    assert(summary.errors[0].code === "DISCOVERY_INTEREST_FAILED", "Uses stable sanitized code");
    const serializedSummary = JSON.stringify(summary);
    assert(
      !serializedSummary.includes("TOPSECRET") &&
        !serializedSummary.includes("internal-openalex.secret") &&
        !serializedSummary.includes("postgres://db:pw"),
      "Discovery summary never leaks raw URLs, secrets, or DB details"
    );
    assert(logs.length === 1 && logs[0].meta?.interestSlug === "power-systems", "Logs structured diagnostic context");
  }

  // Missing profile in discoveryService with explicit profile: null user
  {
    const noProfileDb = makeFakeEmailDb({
      user: { id: "u-no-prof", name: "New", email: "new@example.edu", profile: null },
    });
    let threwMissing = false;
    try {
      await discoverPapersForUser({ prismaUserId: "u-no-prof" }, { db: noProfileDb.db });
    } catch (err) {
      threwMissing = err instanceof ProfileNotFoundError && err.code === "PROFILE_NOT_FOUND";
    }
    assert(threwMissing, "Explicit profile:null throws ProfileNotFoundError");

    let digestMissing = false;
    try {
      await buildResearchDigest("u-no-prof", { verifiedRecipientEmail: "new@example.edu" }, { db: noProfileDb.db });
    } catch (err) {
      digestMissing = err instanceof ProfileNotFoundError && err.code === "PROFILE_NOT_FOUND";
    }
    assert(digestMissing, "buildResearchDigest throws ProfileNotFoundError for profile:null");
  }

  // 28: Malicious provider error.name is never logged unsanitized
  {
    const fakeDb = makeFakeEmailDb();
    const { logger, logs } = makeCapturingLogger();
    const maliciousName = "INJECTED_LOG\nsecret=re_99999999999999999999 ada@example.edu";
    await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: "malicious-err-name" },
      {
        db: fakeDb.db,
        resendClient: makeFakeResend({ error: { name: maliciousName } }).client,
        buildDigest: stubDigest,
        logger,
        senderFrom: "PS <a@b.c>",
      }
    );
    const serialized = JSON.stringify(logs);
    assert(
      !serialized.includes("INJECTED_LOG") &&
        !serialized.includes("re_99999999999999999999") &&
        !serialized.includes("ada@example.edu"),
      "Malicious provider error.name and email never appear in structured logs"
    );
    assert(serialized.includes("PROVIDER_ERROR"), "Falls back to sanitized PROVIDER_ERROR token");
  }

  // 29: Leading/trailing CRLF and control characters rejected BEFORE trim
  for (const badEmail of [
    "\r\nada@example.edu",
    "ada@example.edu\r\n",
    "ada@example.edu\n",
    "ada\u0000@example.edu",
    "ada@example.edu\u007F",
    "ada@example.com\r\nBcc:evil@attacker.com",
  ]) {
    let threw = false;
    try {
      normalizeAndValidateRecipientEmail(badEmail);
    } catch (err) {
      threw = err instanceof InvalidRecipientError;
    }
    assert(threw, `Rejects control-char recipient (${JSON.stringify(badEmail)})`);
  }
  assert(
    normalizeAndValidateRecipientEmail("  Ada@University.EDU  ") === "ada@university.edu",
    "Still trims benign spaces and lowercases valid recipient"
  );

  // =========================================================================
  // 4. P0-4.7 TARGETED REMEDIATION REGRESSION TESTS (A-F)
  // =========================================================================
  console.log("  Testing P0-4.7 malformed provider responses, test-email retries, real logger, HTTP mapping, and validation...");

  // A. Malformed provider acceptance responses NEVER become SENT
  const malformedResponses: Array<{ label: string; value: unknown }> = [
    { label: "{ data: null, error: null }", value: { data: null, error: null } },
    { label: "{ data: {}, error: null }", value: { data: {}, error: null } },
    { label: "missing data", value: { error: null } },
    { label: "empty string data.id", value: { data: { id: "" }, error: null } },
    { label: "whitespace data.id", value: { data: { id: "   " }, error: null } },
    { label: "control char data.id", value: { data: { id: "msg\r\n123" }, error: null } },
    { label: "non-object null", value: null },
    { label: "array response", value: ["bad"] },
    { label: "primitive string", value: "ok" },
  ];
  for (const sample of malformedResponses) {
    assert(extractValidProviderMessageId(sample.value) === null, `extractValidProviderMessageId rejects ${sample.label}`);

    const dDb = makeFakeEmailDb();
    const dRes = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: "malformed-d" },
      {
        db: dDb.db,
        resendClient: makeFakeResend({ hasRawResponse: true, rawResponse: sample.value }).client,
        buildDigest: stubDigest,
        senderFrom: "PS <a@b.c>",
      }
    );
    assert(
      !dRes.success && dRes.status === "UNCERTAIN" && dRes.code === "PROVIDER_MALFORMED_RESPONSE",
      `Digest rejects malformed response (${sample.label}) as UNCERTAIN`
    );
    assert(dDb.rows[0]?.status === "UNCERTAIN", `Digest DB row is UNCERTAIN for ${sample.label}`);

    const tDb = makeFakeEmailDb();
    const tRes = await sendTestEmail(
      "u1",
      "ada@example.edu",
      "Ada",
      {
        db: tDb.db,
        resendClient: makeFakeResend({ hasRawResponse: true, rawResponse: sample.value }).client,
        senderFrom: "PS <a@b.c>",
        appUrl: "https://paperscout.example.com",
      }
    );
    assert(
      !tRes.success && tRes.status === "UNCERTAIN" && tRes.code === "PROVIDER_MALFORMED_RESPONSE",
      `Test email rejects malformed response (${sample.label}) as UNCERTAIN`
    );
    assert(tDb.rows[0]?.status === "UNCERTAIN", `Test email DB row is UNCERTAIN for ${sample.label}`);
  }

  // Malformed response with failing status persistence MUST NOT falsely report SENT
  {
    const persistFailDb = makeFakeEmailDb({ failUpdateMany: new Error("DB write error") });
    const res = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: "malformed-persist-fail" },
      {
        db: persistFailDb.db,
        resendClient: makeFakeResend({ hasRawResponse: true, rawResponse: { data: null, error: null } }).client,
        buildDigest: stubDigest,
        senderFrom: "PS <a@b.c>",
      }
    );
    assert(
      !res.success && res.status === "UNCERTAIN" && res.code === "PROVIDER_FAILURE_STATUS_UNPERSISTED",
      "Malformed response + failed status persistence returns UNCERTAIN"
    );
  }

  // Valid acceptance response with non-empty data.id still transitions to SENT
  {
    const validDb = makeFakeEmailDb();
    const res = await sendTestEmail(
      "u1",
      "ada@example.edu",
      "Ada",
      {
        db: validDb.db,
        resendClient: makeFakeResend({ id: "re_msg_valid_99" }).client,
        senderFrom: "PS <a@b.c>",
        appUrl: "https://paperscout.example.com",
      }
    );
    assert(res.success && res.status === "SENT" && res.providerMessageId === "re_msg_valid_99", "Valid test email acceptance produces SENT");
  }

  // B. Test-email cross-request retry deduplication, cooldown, blocking window, isolation, and concurrency
  {
    const t0 = Date.UTC(2026, 11, 25, 12, 0, 0);

    // 1. Two separate requests in same window share deterministic idempotency key (no duplicate send)
    const retryDb = makeFakeEmailDb();
    const retryResend = makeFakeResend({ id: "test_sent_1" });
    const first = await sendTestEmail("u1", "ada@example.edu", "Ada", {
      db: retryDb.db,
      resendClient: retryResend.client,
      senderFrom: "PS <a@b.c>",
      appUrl: "https://paperscout.example.com",
      now: () => t0,
    });
    const second = await sendTestEmail("u1", "ada@example.edu", "Ada", {
      db: retryDb.db,
      resendClient: retryResend.client,
      senderFrom: "PS <a@b.c>",
      appUrl: "https://paperscout.example.com",
      now: () => t0 + 30_000,
    });
    assert(first.success && first.status === "SENT", "First test email succeeds");
    assert(second.status === "SENT" && second.code === "ALREADY_SENT", "Retry in same window deduplicated as ALREADY_SENT");
    assert(retryResend.sent.length === 1, "Provider called strictly once across retries in same window");
    assert(
      Boolean(retryResend.sent[0].idempotencyKey?.startsWith("test-email/u1/window/")),
      "Uses deterministic bucketed window key"
    );

    // 2. First attempt ending UNCERTAIN blocks retry both in same window AND in next window (<24h)
    const uncDb = makeFakeEmailDb();
    const uncResend = makeFakeResend({ throwError: new Error("timeout") });
    const unc1 = await sendTestEmail("u1", "ada@example.edu", "Ada", {
      db: uncDb.db,
      resendClient: uncResend.client,
      senderFrom: "PS <a@b.c>",
      appUrl: "https://paperscout.example.com",
      now: () => t0,
    });
    const unc2Same = await sendTestEmail("u1", "ada@example.edu", "Ada", {
      db: uncDb.db,
      resendClient: uncResend.client,
      senderFrom: "PS <a@b.c>",
      appUrl: "https://paperscout.example.com",
      now: () => t0 + 60_000,
    });
    const unc3NextBucket = await sendTestEmail("u1", "ada@example.edu", "Ada", {
      db: uncDb.db,
      resendClient: uncResend.client,
      senderFrom: "PS <a@b.c>",
      appUrl: "https://paperscout.example.com",
      now: () => t0 + TEST_EMAIL_COOLDOWN_MS + 10_000,
    });
    assert(unc1.status === "UNCERTAIN" && unc2Same.status === "UNCERTAIN" && unc3NextBucket.status === "UNCERTAIN", "UNCERTAIN test email blocks retries across windows");
    assert(unc3NextBucket.code === "TEST_EMAIL_UNCERTAIN_ATTEMPT", "Cross-window block reports TEST_EMAIL_UNCERTAIN_ATTEMPT");
    assert(uncResend.sent.length === 1, "Provider NOT retried after UNCERTAIN attempt");

    // 3. Existing PENDING attempt blocks new send even across bucket boundary
    const pendingDb = makeFakeEmailDb({
      existingByKey: [
        {
          id: "pending-test-1",
          userId: "u1",
          emailType: "TEST",
          recipientEmail: "ada@example.edu",
          status: "PENDING",
          provider: "resend",
          providerMessageId: null,
          idempotencyKey: "test-email/u1/window/prior",
          paperIds: [],
          error: null,
          sentAt: null,
          createdAt: new Date(t0),
        },
      ],
    });
    const pendingResend = makeFakeResend();
    const pendingRes = await sendTestEmail("u1", "ada@example.edu", "Ada", {
      db: pendingDb.db,
      resendClient: pendingResend.client,
      senderFrom: "PS <a@b.c>",
      appUrl: "https://paperscout.example.com",
      now: () => t0 + TEST_EMAIL_COOLDOWN_MS + 5_000,
    });
    assert(pendingRes.status === "PENDING_CONFLICT" && pendingRes.code === "TEST_EMAIL_ACTIVE_ATTEMPT", "Existing PENDING test blocks new send");
    assert(pendingResend.sent.length === 0, "Provider not called while PENDING test exists");

    // 4. Existing SENT inside cooldown (different window bucket) -> TEST_EMAIL_COOLDOWN; after cooldown -> allowed
    const cooldownSentAt = t0 + TEST_EMAIL_COOLDOWN_MS - 10_000;
    const cooldownDb = makeFakeEmailDb({
      existingByKey: [
        {
          id: "sent-test-1",
          userId: "u1",
          emailType: "TEST",
          recipientEmail: "ada@example.edu",
          status: "SENT",
          provider: "resend",
          providerMessageId: "m-old",
          idempotencyKey: "test-email/u1/window/old",
          paperIds: [],
          error: null,
          sentAt: new Date(cooldownSentAt),
          createdAt: new Date(cooldownSentAt),
        },
      ],
    });
    const cooldownResend = makeFakeResend({ id: "m-new" });
    const insideCooldown = await sendTestEmail("u1", "ada@example.edu", "Ada", {
      db: cooldownDb.db,
      resendClient: cooldownResend.client,
      senderFrom: "PS <a@b.c>",
      appUrl: "https://paperscout.example.com",
      now: () => cooldownSentAt + 30_000,
    });
    assert(
      !insideCooldown.success && insideCooldown.code === "TEST_EMAIL_COOLDOWN" && cooldownResend.sent.length === 0,
      "Recent SENT inside cooldown blocks new send with TEST_EMAIL_COOLDOWN"
    );

    const afterCooldown = await sendTestEmail("u1", "ada@example.edu", "Ada", {
      db: cooldownDb.db,
      resendClient: cooldownResend.client,
      senderFrom: "PS <a@b.c>",
      appUrl: "https://paperscout.example.com",
      now: () => cooldownSentAt + TEST_EMAIL_COOLDOWN_MS + 1_000,
    });
    assert(afterCooldown.success && afterCooldown.status === "SENT" && cooldownResend.sent.length === 1, "New test email allowed after cooldown elapses");

    // 5. Isolation between two different users (u1 UNCERTAIN does not block u2)
    const user2Res = await sendTestEmail("u2", "grace@example.edu", "Grace", {
      db: uncDb.db,
      resendClient: makeFakeResend({ id: "u2-msg" }).client,
      senderFrom: "PS <a@b.c>",
      appUrl: "https://paperscout.example.com",
      now: () => t0 + 1_000,
    });
    assert(user2Res.success && user2Res.status === "SENT" && user2Res.providerMessageId === "u2-msg", "Different user is NOT blocked by u1 UNCERTAIN test");
    assert(TEST_EMAIL_BLOCKING_WINDOW_MS > TEST_EMAIL_COOLDOWN_MS, "Blocking window exceeds cooldown window");

    // 6. Concurrent test-email requests racing in same window invoke provider strictly once
    let tEntered = 0;
    let releaseT!: () => void;
    const tBarrier = new Promise<void>((resolve) => {
      releaseT = resolve;
    });
    const raceDb = makeFakeEmailDb({
      onLookupBarrier: async () => {
        tEntered++;
        if (tEntered === 2) releaseT();
        if (tEntered <= 2) await tBarrier;
      },
    });
    const raceResend = makeFakeResend({ id: "race-test-1" });
    const [tr1, tr2] = await Promise.all([
      sendTestEmail("u1", "ada@example.edu", "Ada", {
        db: raceDb.db,
        resendClient: raceResend.client,
        senderFrom: "PS <a@b.c>",
        appUrl: "https://paperscout.example.com",
        now: () => t0,
      }),
      sendTestEmail("u1", "ada@example.edu", "Ada", {
        db: raceDb.db,
        resendClient: raceResend.client,
        senderFrom: "PS <a@b.c>",
        appUrl: "https://paperscout.example.com",
        now: () => t0,
      }),
    ]);
    assert(raceResend.sent.length === 1, "Concurrent test email race invokes provider strictly once");
    assert([tr1.status, tr2.status].includes("SENT"), "Concurrent test email winner reports SENT");
  }

  // C. Real createLogger() test for discovery logging (malicious name, code, message, URL, arbitrary param, hostname, stack, nested cause)
  {
    const emitted: string[] = [];
    const realLogger = createLogger("discovery.service", {
      sink: (_level, line) => {
        emitted.push(line);
      },
    });
    const discDb = makeFakeEmailDb();
    const maliciousErr = Object.assign(
      new Error(
        "GET https://internal-openalex.corp.local/works?custom_secret=SUPERSECRET99&api_key=RAWKEY failed ada@example.edu"
      ),
      {
        name: "EvilName\nBearer eyJhbGciOi.fake.token",
        code: "BAD_CODE\r\npassword=Hunter2",
        stack: "EvilStack at /secret/internal/path.ts:42:9\nhttps://internal-db.corp.local:5432",
        cause: new Error("nested postgres://admin:secretpw@internal-db.corp.local/prod"),
      }
    );
    await discoverPapersForUser(
      { prismaUserId: "u1", resultsPerInterest: 5 },
      {
        db: discDb.db,
        logger: realLogger,
        searchWorks: async () => {
          throw maliciousErr;
        },
      }
    );
    assert(emitted.length === 1, "Real logger emitted exactly one discovery error line");
    const line = emitted[0];
    for (const forbidden of [
      "EvilName",
      "eyJhbGciOi",
      "BAD_CODE",
      "Hunter2",
      "SUPERSECRET99",
      "RAWKEY",
      "internal-openalex.corp.local",
      "internal-db.corp.local",
      "EvilStack",
      "secretpw",
      "ada@example.edu",
      "postgres://",
    ]) {
      assert(!line.includes(forbidden), `Real logger output must NOT contain "${forbidden}"`);
    }
    assert(line.includes("DISCOVERY_INTEREST_FAILED"), "Real logger preserves stable errorCode");
    assert(line.includes("power-systems"), "Real logger preserves sanitized interestSlug");
  }

  // D. Exact HTTP status mapping table via shared mapper
  {
    const base: EmailDeliveryResult = {
      success: false,
      status: "FAILED",
      provider: "resend",
      papersIncluded: 0,
    };
    const expectations: Array<[EmailDeliveryResult, number, boolean]> = [
      [{ ...base, code: "INVALID_USER_ID" }, 400, false],
      [{ ...base, code: "INVALID_IDEMPOTENCY_KEY" }, 400, false],
      [{ ...base, code: "INVALID_RECIPIENT" }, 400, false],
      [{ ...base, success: true, status: "SKIPPED", code: "DIGEST_OPTED_OUT" }, 409, false],
      [{ ...base, code: "TEST_EMAIL_COOLDOWN" }, 429, false],
      [{ ...base, code: "PROVIDER_NOT_CONFIGURED" }, 503, false],
      [{ ...base, code: "OPT_OUT_CHECK_FAILED" }, 503, false],
      [{ ...base, code: "IDEMPOTENCY_CHECK_FAILED" }, 503, false],
      [{ ...base, code: "DELIVERY_RECORD_CREATE_FAILED" }, 503, false],
      [{ ...base, status: "PENDING_CONFLICT", code: "TEST_EMAIL_ACTIVE_ATTEMPT" }, 409, false],
      [{ ...base, code: "PREVIOUS_DELIVERY_FAILED" }, 409, false],
      [{ ...base, status: "UNCERTAIN", code: "PROVIDER_OUTCOME_UNCERTAIN" }, 502, false],
      [{ ...base, status: "UNCERTAIN", code: "PROVIDER_MALFORMED_RESPONSE" }, 502, false],
      [{ ...base, status: "UNCERTAIN", code: "STATUS_UPDATE_FAILED_AFTER_ACCEPTANCE" }, 502, false],
      [{ ...base, code: "PROVIDER_SEND_FAILED" }, 502, false],
      [{ ...base, success: true, status: "SENT", providerMessageId: "m1" }, 200, true],
      [{ ...base, success: true, status: "SENT", code: "ALREADY_SENT", providerMessageId: "m1" }, 200, true],
      [{ ...base, success: true, status: "SKIPPED", code: "DIGEST_SKIPPED" }, 200, true],
      [{ ...base, success: true, status: "SKIPPED", code: "SIMULATED_MOCK_PROVIDER" }, 200, true],
    ];
    for (const [input, expectedStatus, expectedSuccess] of expectations) {
      const mapped = mapEmailDeliveryResultToHttp(input, "fallback");
      assert(
        mapped.status === expectedStatus && mapped.body.success === expectedSuccess,
        `HTTP mapping for ${input.code ?? input.status} -> ${expectedStatus} (success=${expectedSuccess}), got ${mapped.status} (success=${mapped.body.success})`
      );
    }
  }

  // E. Whitespace-only academicField rejected at profile service layer before opening transaction
  {
    for (const badField of ["", "   ", "\t\n"]) {
      const fDb = makeTransactionalFakeDb(BASE_PROFILE_STATE);
      let threw = false;
      try {
        await updateUserProfileAtomic("user-1", { academicField: badField }, fDb.db);
      } catch (err) {
        threw = err instanceof ProfileValidationError && err.code === "INVALID_ACADEMIC_FIELD";
      }
      assert(threw && fDb.txCalls === 0, `Rejects empty/whitespace academicField (${JSON.stringify(badField)}) before tx`);
    }
  }

  // F. userId path separators, reserved custom key prefixes, and providerName consistency
  {
    const fDb = makeFakeEmailDb();
    const fResend = makeFakeResend({ id: "ok-1" });
    for (const badUid of ["u1/u2", "u1\\u2"]) {
      const r = await sendResearchDigest(
        badUid,
        { verifiedRecipientEmail: "ada@example.edu" },
        { db: fDb.db, resendClient: fResend.client, buildDigest: stubDigest }
      );
      assert(!r.success && r.code === "INVALID_USER_ID", `Rejects path separator in userId (${badUid})`);
    }
    for (const reservedKey of [
      "research-digest/u1/2026-12-25",
      "test-email/u1/window/123",
      "../escape",
    ]) {
      const r = await sendResearchDigest(
        "u1",
        { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: reservedKey },
        { db: fDb.db, resendClient: fResend.client, buildDigest: stubDigest }
      );
      assert(!r.success && r.code === "INVALID_IDEMPOTENCY_KEY", `Rejects reserved/traversal custom key (${reservedKey})`);
    }

    const mockProvDb = makeFakeEmailDb();
    const mockProvRes = await sendResearchDigest(
      "u1",
      { verifiedRecipientEmail: "ada@example.edu", idempotencyKey: "prov-consistent" },
      {
        db: mockProvDb.db,
        resendClient: makeFakeResend({ id: "m-consistent" }).client,
        resendConfigured: false,
        buildDigest: stubDigest,
        senderFrom: "PS <a@b.c>",
      }
    );
    assert(
      mockProvDb.rows[0]?.provider === "mock" && mockProvRes.provider === "mock",
      "Persisted and returned providerName remain consistent when resendConfigured=false"
    );
  }

  console.log("✔ All P0-4.5 / P0-4.7 Remediation & Service Hardening unit tests passed successfully!\n");
}

runTests().catch((err) => {
  console.error("P0-4.5 / P0-4.7 Remediation Tests Failed:", err);
  process.exit(1);
});
