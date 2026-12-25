// In-memory mock Prisma client used when DATABASE_URL is not configured.
// Data is pre-seeded from prisma/seed.ts and resets on container restart.

import crypto from "crypto";

interface MockInterest {
  id: string;
  name: string;
  slug: string;
  category: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockResearchProfile {
  id: string;
  userId: string;
  academicField: string;
  researchLevel: string;
  researchContext: string | null;
  researchGoals: unknown;
  deliveryFrequency: string;
  papersPerDigest: number;
  emailDigestEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface MockResearchProfileInterest {
  researchProfileId: string;
  interestId: string;
  createdAt: Date;
}

interface MockPaper {
  id: string;
  title: string;
  abstract: string | null;
  authors: unknown;
  journal: string | null;
  conference: string | null;
  publicationDate: Date | null;
  doi: string | null;
  url: string | null;
  source: string | null;
  citationCount: number;
  externalId: string | null;
  summary: string | null;
  methodology: string | null;
  keyFindings: string | null;
  contributions: string | null;
  limitations: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockPaperInterest {
  paperId: string;
  interestId: string;
  relevanceScore: number | null;
  createdAt: Date;
}

interface MockPaperAnalysis {
  id: string;
  paperId: string;
  summary: string;
  keyPoints: unknown;
  methodology: unknown;
  findings: unknown;
  limitations: unknown;
  researchGaps: unknown;
  analysisSource: string;
  model: string;
  promptVersion: string;
  createdAt: Date;
  updatedAt: Date;
}

interface MockEmailDelivery {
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
  createdAt: Date;
  updatedAt: Date;
}

interface MockUserPaperDelivery {
  id: string;
  userId: string;
  paperId: string;
  sentAt: Date;
}

interface MockReport {
  id: string;
  userId: string;
  title: string;
  summary: string | null;
  status: string;
  periodStart: Date | null;
  periodEnd: Date | null;
  generatedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

interface MockReportPaper {
  reportId: string;
  paperId: string;
  position: number;
  createdAt: Date;
}

interface MockResearchGap {
  id: string;
  paperId: string;
  title: string;
  description: string;
  potentialDirection: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockResearchIdea {
  id: string;
  paperId: string;
  title: string;
  description: string;
  difficulty: string;
  novelty: string;
  createdAt: Date;
  updatedAt: Date;
}

const slugify = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

const uuid = () => crypto.randomUUID();

function createSeededStore() {
  const now = new Date();

  const seedInterestsDef = [
    { name: "Power Systems", category: "Power & Energy", description: "Generation, transmission, distribution, and grid dynamics." },
    { name: "Renewable Energy", category: "Power & Energy", description: "Solar, wind, hydro, and sustainable power integration." },
    { name: "Smart Grid", category: "Power & Energy", description: "Intelligent grid monitoring, metering, and decentralized control." },
    { name: "Energy Storage", category: "Power & Energy", description: "Batteries, supercapacitors, and energy management systems." },
    { name: "Microgrids", category: "Power & Energy", description: "Autonomous power networks and islanded operation." },
    { name: "Power Quality", category: "Power & Energy", description: "Harmonics, voltage stability, and grid compliance." },
    { name: "HVDC", category: "Power & Energy", description: "High-voltage direct current transmission systems." },
    { name: "Analog Electronics", category: "Electronics", description: "Amplifiers, filter design, and analog signal processing." },
    { name: "Digital Electronics", category: "Electronics", description: "Logic circuits, microcontrollers, and FPGA architectures." },
    { name: "Power Electronics", category: "Electronics", description: "Inverters, converters, and high-efficiency power switching." },
    { name: "Semiconductor Devices", category: "Electronics", description: "MOSFET, IGBT, SiC, and GaN device physics." },
    { name: "VLSI", category: "Electronics", description: "Very Large Scale Integration chip design and layout." },
    { name: "Embedded Systems", category: "Electronics", description: "Real-time operating systems and microcontroller hardware." },
    { name: "Sensors", category: "Electronics", description: "Transducers, smart sensing, and signal conditioning." },
    { name: "Wireless Communication", category: "Communications", description: "Radio frequency links, cellular systems, and protocols." },
    { name: "RF Engineering", category: "Communications", description: "High-frequency circuit design and impedance matching." },
    { name: "Antennas", category: "Communications", description: "Electromagnetic wave propagation and phased arrays." },
    { name: "Signal Processing", category: "Communications", description: "Fourier analysis, filtering, and digital communication." },
    { name: "5G / 6G", category: "Communications", description: "Next-generation high-bandwidth cellular networks." },
    { name: "Control Systems", category: "Control & Automation", description: "Feedback loops, PID, and optimal control theory." },
    { name: "Robotics", category: "Control & Automation", description: "Kinematics, autonomous navigation, and mechatronics." },
    { name: "Industrial Automation", category: "Control & Automation", description: "PLC systems, SCADA, and manufacturing control." },
    { name: "Intelligent Control", category: "Control & Automation", description: "Neural network and fuzzy logic-based control strategies." },
  ];

  const interests: MockInterest[] = seedInterestsDef.map((item) => ({
    id: `interest-${slugify(item.name)}`,
    name: item.name,
    slug: slugify(item.name),
    category: item.category,
    description: item.description,
    createdAt: now,
    updatedAt: now,
  }));

  const interestBySlug = new Map(interests.map((i) => [i.slug, i]));

  const users: MockUser[] = [
    {
      id: "user-demo-alex",
      name: "Alex Chen",
      email: "alex.chen@university.edu",
      passwordHash: null,
      createdAt: now,
      updatedAt: now,
    },
  ];

  const profiles: MockResearchProfile[] = [
    {
      id: "profile-demo-alex",
      userId: "user-demo-alex",
      academicField: "Electrical & Electronic Engineering",
      researchLevel: "GRADUATE",
      researchContext:
        "I'm interested in machine learning applications in power systems, especially fault detection, renewable energy integration, and smart grids.",
      researchGoals: ["Stay updated with research", "Find research gaps", "Find project ideas"],
      deliveryFrequency: "EVERY_3_DAYS",
      papersPerDigest: 5,
      emailDigestEnabled: true,
      createdAt: now,
      updatedAt: now,
    },
  ];

  const profileInterests: MockResearchProfileInterest[] = [
    "power-systems",
    "renewable-energy",
    "power-electronics",
    "smart-grid",
  ]
    .map((slug) => interestBySlug.get(slug))
    .filter((i): i is MockInterest => Boolean(i))
    .map((interest) => ({
      researchProfileId: "profile-demo-alex",
      interestId: interest.id,
      createdAt: now,
    }));

  const papers: MockPaper[] = [
    {
      id: "paper-1",
      title: "Physics-Informed Neural Networks for Power System State Estimation",
      abstract:
        "State estimation in modern power grids faces significant scalability challenges due to high-frequency renewable fluctuations. We propose a physics-informed neural network (PINN) architecture embedding Kirchhoff laws directly into loss functions.",
      authors: ["A. Rahman", "J. Chen", "M. Patel"],
      journal: "IEEE Transactions on Power Systems",
      conference: null,
      publicationDate: new Date("2026-08-08"),
      doi: "10.1109/TPWRS.2026.3190123",
      url: "https://doi.org/10.1109/TPWRS.2026.3190123",
      source: "IEEE",
      citationCount: 14,
      externalId: null,
      summary: "Combines physical power flow equations with deep neural networks for state estimation.",
      methodology: "PINNs with custom loss formulation tested on IEEE 118-bus system.",
      keyFindings: "Achieves 4.2x faster convergence and 18% higher estimation accuracy under noisy telemetry.",
      contributions: null,
      limitations: "Primarily validated on simulated synthetic telemetry.",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "paper-2",
      title: "Grid-Forming Inverters Under High Renewable Penetration",
      abstract:
        "The replacement of synchronous generators with inverter-based renewables reduces grid inertia. This paper analyzes virtual synchronous machine control for grid-forming inverters.",
      authors: ["S. Kim", "R. Williams", "T. Nakamura"],
      journal: "IEEE Transactions on Energy Conversion",
      conference: null,
      publicationDate: new Date("2026-08-06"),
      doi: "10.1109/TEC.2026.3184510",
      url: "https://doi.org/10.1109/TEC.2026.3184510",
      source: "IEEE",
      citationCount: 8,
      externalId: null,
      summary: "Evaluates stability metrics of grid-forming inverter topologies under 80%+ renewable penetration.",
      methodology: "Small-signal stability modeling and real-time digital simulator (RTDS) testing.",
      keyFindings: "Grid-forming control prevents voltage collapse during low-inertia trip events.",
      contributions: null,
      limitations: "Does not evaluate hybrid battery-solar coupling.",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "paper-3",
      title: "Wide-Bandgap Semiconductor Devices for Next-Generation Power Electronics",
      abstract:
        "Silicon Carbide (SiC) and Gallium Nitride (GaN) power switches offer unprecedented efficiency for high-frequency converters. We present comparative thermal and switching performance.",
      authors: ["L. Zhang", "P. Singh", "H. Müller"],
      journal: "IEEE Journal of Emerging and Selected Topics in Power Electronics",
      conference: null,
      publicationDate: new Date("2026-08-04"),
      doi: "10.1109/JESTPE.2026.3179811",
      url: "https://doi.org/10.1109/JESTPE.2026.3179811",
      source: "IEEE",
      citationCount: 22,
      externalId: null,
      summary: "Comparative benchmark of 1200V SiC MOSFETs and 650V GaN HEMTs.",
      methodology: "Double-pulse switching measurements up to 500 kHz.",
      keyFindings: "GaN demonstrates 35% lower switching loss at high frequencies.",
      contributions: null,
      limitations: "Long-term thermal aging under high dv/dt stress requires further empirical testing.",
      createdAt: now,
      updatedAt: now,
    },
  ];

  const paperInterests: MockPaperInterest[] = [
    { paperId: "paper-1", interestId: "interest-power-systems", relevanceScore: 0.94, createdAt: now },
    { paperId: "paper-2", interestId: "interest-renewable-energy", relevanceScore: 0.91, createdAt: now },
    { paperId: "paper-3", interestId: "interest-power-electronics", relevanceScore: 0.88, createdAt: now },
  ];

  const researchGaps: MockResearchGap[] = [
    {
      id: "gap-1",
      paperId: "paper-1",
      title: "Real-world validation of AI-based grid protection",
      description:
        "Many recent studies demonstrate strong results using simulated datasets, but comparatively fewer evaluate their methods with real-time or utility-scale measurements.",
      potentialDirection: "Deploy PINN estimator on distribution feeder PMU stream.",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "gap-2",
      paperId: "paper-3",
      title: "Thermal reliability of wide-bandgap devices",
      description:
        "Higher switching frequencies improve converter performance but introduce thermal and reliability challenges that remain active areas of research.",
      potentialDirection: "Develop adaptive gate driver with real-time junction temperature feedback.",
      createdAt: now,
      updatedAt: now,
    },
  ];

  const researchIdeas: MockResearchIdea[] = [
    {
      id: "idea-1",
      paperId: "paper-1",
      title: "Physics-Guided Transfer Learning for Microgrid Fault Detection",
      description: "Apply pre-trained transmission grid PINNs to microgrids with sparse PMU coverage.",
      difficulty: "MODERATE",
      novelty: "HIGH",
      createdAt: now,
      updatedAt: now,
    },
  ];

  const reports: MockReport[] = [
    {
      id: "report-1",
      userId: "user-demo-alex",
      title: "PaperScout Research Digest — August 12, 2026",
      summary:
        "Curated research pulse covering Physics-Informed Neural Networks, Grid-Forming Inverters, and Wide-Bandgap Devices.",
      status: "COMPLETED",
      periodStart: new Date("2026-08-01"),
      periodEnd: new Date("2026-08-12"),
      generatedAt: new Date("2026-08-12"),
      createdAt: now,
      updatedAt: now,
    },
  ];

  const reportPapers: MockReportPaper[] = [
    { reportId: "report-1", paperId: "paper-1", position: 1, createdAt: now },
    { reportId: "report-1", paperId: "paper-2", position: 2, createdAt: now },
    { reportId: "report-1", paperId: "paper-3", position: 3, createdAt: now },
  ];

  const paperAnalyses: MockPaperAnalysis[] = [];
  const emailDeliveries: MockEmailDelivery[] = [];
  const userPaperDeliveries: MockUserPaperDelivery[] = [];

  return {
    interests,
    users,
    profiles,
    profileInterests,
    papers,
    paperInterests,
    researchGaps,
    researchIdeas,
    reports,
    reportPapers,
    paperAnalyses,
    emailDeliveries,
    userPaperDeliveries,
  };
}

type Row = Record<string, unknown>;
type OrderRule = Record<string, "asc" | "desc">;
type OrderByArg = OrderRule | OrderRule[] | undefined;
type WhereArg = Record<string, unknown> | undefined;
type IncludeArg = Record<string, unknown> | undefined;

interface QueryArgs {
  where?: WhereArg;
  include?: IncludeArg;
  orderBy?: OrderByArg;
  take?: number;
  select?: Record<string, boolean>;
}

interface UpsertArgs {
  where?: WhereArg;
  update?: Row;
  create?: Row;
}

interface CreateArgs {
  data: Row;
}

interface CreateManyArgs {
  data: Row[];
}

interface UpdateArgs {
  where?: WhereArg;
  data: Row;
}

function asObj(value: unknown): Row | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : undefined;
}

function sortByOrder<T extends object>(items: T[], orderBy: OrderByArg): T[] {
  if (!orderBy) return items;
  const rules = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...items].sort((a, b) => {
    const recA = a as Row;
    const recB = b as Row;
    for (const rule of rules) {
      const [key, dir] = Object.entries(rule)[0] || [];
      if (!key) continue;
      const av = recA[key];
      const bv = recB[key];
      if (av === bv) continue;
      if (av == null) return dir === "desc" ? 1 : -1;
      if (bv == null) return dir === "desc" ? -1 : 1;
      const aVal = av instanceof Date ? av.getTime() : String(av);
      const bVal = bv instanceof Date ? bv.getTime() : String(bv);
      if (av instanceof Date && bv instanceof Date) {
        if ((aVal as number) < (bVal as number)) return dir === "desc" ? 1 : -1;
        if ((aVal as number) > (bVal as number)) return dir === "desc" ? -1 : 1;
      } else if (typeof av === "number" && typeof bv === "number") {
        if (av < bv) return dir === "desc" ? 1 : -1;
        if (av > bv) return dir === "desc" ? -1 : 1;
      } else {
        if (aVal < bVal) return dir === "desc" ? 1 : -1;
        if (aVal > bVal) return dir === "desc" ? -1 : 1;
      }
    }
    return 0;
  });
}

function matchesFieldCondition(val: unknown, cond: unknown): boolean {
  if (cond === undefined) return true;
  if (cond === null || typeof cond !== "object" || cond instanceof Date) {
    return val === cond;
  }
  const c = cond as Row;
  if ("in" in c && Array.isArray(c.in)) {
    return c.in.includes(val);
  }
  if ("notIn" in c && Array.isArray(c.notIn)) {
    return !c.notIn.includes(val);
  }
  if ("contains" in c) {
    if (typeof val !== "string") return false;
    return c.mode === "insensitive"
      ? val.toLowerCase().includes(String(c.contains).toLowerCase())
      : val.includes(String(c.contains));
  }
  return val === cond;
}

function matchesObjectWhere(item: object, where?: WhereArg): boolean {
  if (!where) return true;
  const rec = item as Row;
  return Object.entries(where).every(([k, v]) => matchesFieldCondition(rec[k], v));
}

export function createMockPrismaClient() {
  const store = createSeededStore();

  const hydrateInterest = (i: MockInterest): MockInterest => ({ ...i });

  const hydratePaper = (p: MockPaper, include?: IncludeArg): Row => {
    const out: Row = { ...p };
    if (include?.interests) {
      const interestsInc = asObj(include.interests);
      const innerInc = asObj(interestsInc?.include);
      const withInterest = Boolean(innerInc?.interest);
      out.interests = store.paperInterests
        .filter((pi) => pi.paperId === p.id)
        .map((pi) => {
          const interest = store.interests.find((i) => i.id === pi.interestId);
          return withInterest
            ? { ...pi, interest: interest ? hydrateInterest(interest) : null }
            : { ...pi };
        });
    }
    if (include?.gaps) {
      out.gaps = store.researchGaps.filter((g) => g.paperId === p.id);
    }
    if (include?.ideas) {
      out.ideas = store.researchIdeas.filter((id) => id.paperId === p.id);
    }
    if (include?.analyses) {
      const analysesInc = asObj(include.analyses);
      let list = store.paperAnalyses.filter((a) => a.paperId === p.id);
      if (analysesInc?.orderBy) {
        list = sortByOrder(list, analysesInc.orderBy as OrderByArg);
      }
      if (typeof analysesInc?.take === "number") {
        list = list.slice(0, analysesInc.take);
      }
      out.analyses = list;
    }
    return out;
  };

  const hydrateProfile = (prof: MockResearchProfile, include?: IncludeArg): Row => {
    const out: Row = { ...prof };
    if (include?.interests) {
      const interestsInc = asObj(include.interests);
      const innerInc = asObj(interestsInc?.include);
      const withInterest = Boolean(innerInc?.interest);
      out.interests = store.profileInterests
        .filter((pi) => pi.researchProfileId === prof.id)
        .map((pi) => {
          const interest = store.interests.find((i) => i.id === pi.interestId);
          return withInterest
            ? { ...pi, interest: interest ? hydrateInterest(interest) : null }
            : { ...pi };
        });
    }
    return out;
  };

  const hydrateUser = (u: MockUser, include?: IncludeArg): Row => {
    const out: Row = { ...u };
    if (include?.profile) {
      const profileInc = asObj(include.profile);
      const prof = store.profiles.find((p) => p.userId === u.id) || null;
      out.profile = prof ? hydrateProfile(prof, asObj(profileInc?.include)) : null;
    }
    return out;
  };

  const hydrateReport = (r: MockReport, include?: IncludeArg): Row => {
    const out: Row = { ...r };
    if (include?.papers) {
      const papersInc = asObj(include.papers);
      const innerInc = asObj(papersInc?.include);
      const paperInc = asObj(innerInc?.paper);
      let rps = store.reportPapers.filter((rp) => rp.reportId === r.id);
      if (papersInc?.orderBy) {
        rps = sortByOrder(rps, papersInc.orderBy as OrderByArg);
      }
      out.papers = rps.map((rp) => {
        const paper = store.papers.find((p) => p.id === rp.paperId);
        return paperInc
          ? { ...rp, paper: paper ? hydratePaper(paper, asObj(paperInc.include)) : null }
          : { ...rp };
      });
    }
    return out;
  };

  const matchesPaperWhere = (p: MockPaper, where?: WhereArg): boolean => {
    if (!where) return true;
    const pRec = p as unknown as Row;
    for (const [k, v] of Object.entries(where)) {
      if (k === "OR" && Array.isArray(v)) {
        if (!v.some((sub) => matchesPaperWhere(p, asObj(sub)))) return false;
      } else if (k === "interests" && asObj(v) && "some" in (v as Row)) {
        const cond = asObj((v as Row).some);
        const interestCond = asObj(cond?.interest);
        const linked = store.paperInterests.filter((pi) => pi.paperId === p.id);
        const match = linked.some((pi) => {
          const interest = store.interests.find((i) => i.id === pi.interestId);
          if (!interest) return false;
          if (Array.isArray(interestCond?.OR)) {
            return interestCond.OR.some((sub) => matchesObjectWhere(interest, asObj(sub)));
          }
          if (interestCond) {
            return matchesObjectWhere(interest, interestCond);
          }
          return true;
        });
        if (!match) return false;
      } else {
        if (!matchesFieldCondition(pRec[k], v)) return false;
      }
    }
    return true;
  };

  const mock = {
    user: {
      findUnique: async ({ where, include }: QueryArgs) => {
        const u = store.users.find(
          (item) =>
            (where?.id !== undefined && item.id === where.id) ||
            (where?.email !== undefined && item.email === where.email)
        );
        return u ? hydrateUser(u, include) : null;
      },
      findFirst: async ({ where, include }: QueryArgs) => {
        const u = store.users.find((item) => matchesObjectWhere(item, where));
        return u ? hydrateUser(u, include) : null;
      },
      upsert: async ({ where, update, create }: UpsertArgs) => {
        const existing = store.users.find(
          (item) =>
            (where?.id !== undefined && item.id === where.id) ||
            (where?.email !== undefined && item.email === where.email)
        );
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return { ...existing };
        }
        const c = create ?? {};
        const created: MockUser = {
          id: typeof c.id === "string" ? c.id : uuid(),
          name: typeof c.name === "string" ? c.name : "PaperScout User",
          email: String(c.email ?? ""),
          passwordHash: typeof c.passwordHash === "string" ? c.passwordHash : null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.users.push(created);
        return { ...created };
      },
    },

    researchProfile: {
      findUnique: async ({ where }: QueryArgs) => {
        const existing = store.profiles.find(
          (item) =>
            (where?.id !== undefined && item.id === where.id) ||
            (where?.userId !== undefined && item.userId === where.userId)
        );
        return existing ? { ...existing } : null;
      },
      create: async ({ data }: CreateArgs) => {
        const created: MockResearchProfile = {
          id: typeof data.id === "string" ? data.id : uuid(),
          userId: String(data.userId ?? ""),
          academicField: String(data.academicField ?? ""),
          researchLevel: typeof data.researchLevel === "string" ? data.researchLevel : "GRADUATE",
          researchContext: typeof data.researchContext === "string" ? data.researchContext : null,
          researchGoals: data.researchGoals ?? [],
          deliveryFrequency:
            typeof data.deliveryFrequency === "string" ? data.deliveryFrequency : "EVERY_3_DAYS",
          papersPerDigest: typeof data.papersPerDigest === "number" ? data.papersPerDigest : 5,
          emailDigestEnabled:
            typeof data.emailDigestEnabled === "boolean" ? data.emailDigestEnabled : true,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.profiles.push(created);
        return { ...created };
      },
      update: async ({ where, data }: UpdateArgs) => {
        const existing = store.profiles.find(
          (item) =>
            (where?.id !== undefined && item.id === where.id) ||
            (where?.userId !== undefined && item.userId === where.userId)
        );
        if (!existing) throw new Error(`ResearchProfile not found`);
        Object.assign(existing, data, { updatedAt: new Date() });
        return { ...existing };
      },
      upsert: async ({ where, update, create }: UpsertArgs) => {
        const existing = store.profiles.find(
          (item) =>
            (where?.id !== undefined && item.id === where.id) ||
            (where?.userId !== undefined && item.userId === where.userId)
        );
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return { ...existing };
        }
        const c = create ?? {};
        const created: MockResearchProfile = {
          id: typeof c.id === "string" ? c.id : uuid(),
          userId: String(c.userId ?? ""),
          academicField: String(c.academicField ?? ""),
          researchLevel: typeof c.researchLevel === "string" ? c.researchLevel : "GRADUATE",
          researchContext: typeof c.researchContext === "string" ? c.researchContext : null,
          researchGoals: c.researchGoals ?? [],
          deliveryFrequency:
            typeof c.deliveryFrequency === "string" ? c.deliveryFrequency : "EVERY_3_DAYS",
          papersPerDigest: typeof c.papersPerDigest === "number" ? c.papersPerDigest : 5,
          emailDigestEnabled:
            typeof c.emailDigestEnabled === "boolean" ? c.emailDigestEnabled : true,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.profiles.push(created);
        return { ...created };
      },
    },

    interest: {
      findMany: async ({ where, orderBy }: QueryArgs = {}) => {
        let list = store.interests.filter((item) => matchesObjectWhere(item, where));
        if (orderBy) list = sortByOrder(list, orderBy);
        return list.map(hydrateInterest);
      },
      upsert: async ({ where, update, create }: UpsertArgs) => {
        const existing = store.interests.find((i) => i.slug === where?.slug);
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return hydrateInterest(existing);
        }
        const c = create ?? {};
        const slug = String(c.slug ?? "");
        const created: MockInterest = {
          id: typeof c.id === "string" ? c.id : `interest-${slug}`,
          name: String(c.name ?? ""),
          slug,
          category: String(c.category ?? ""),
          description: typeof c.description === "string" ? c.description : null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.interests.push(created);
        return hydrateInterest(created);
      },
    },

    researchProfileInterest: {
      deleteMany: async ({ where }: QueryArgs = {}) => {
        const before = store.profileInterests.length;
        store.profileInterests = store.profileInterests.filter(
          (pi) =>
            !(where?.researchProfileId !== undefined && pi.researchProfileId === where.researchProfileId)
        );
        return { count: before - store.profileInterests.length };
      },
      createMany: async ({ data }: CreateManyArgs) => {
        const rows = Array.isArray(data) ? data : [];
        let count = 0;
        for (const row of rows) {
          const researchProfileId = String(row.researchProfileId ?? "");
          const interestId = String(row.interestId ?? "");
          const exists = store.profileInterests.some(
            (pi) => pi.researchProfileId === researchProfileId && pi.interestId === interestId
          );
          if (!exists) {
            store.profileInterests.push({
              researchProfileId,
              interestId,
              createdAt: new Date(),
            });
            count++;
          }
        }
        return { count };
      },
      upsert: async ({ where, create }: UpsertArgs) => {
        const key = asObj(where?.researchProfileId_interestId);
        const existing = store.profileInterests.find(
          (pi) =>
            pi.researchProfileId === key?.researchProfileId && pi.interestId === key?.interestId
        );
        if (existing) return existing;
        const c = create ?? {};
        const created: MockResearchProfileInterest = {
          researchProfileId: String(c.researchProfileId ?? ""),
          interestId: String(c.interestId ?? ""),
          createdAt: new Date(),
        };
        store.profileInterests.push(created);
        return created;
      },
    },

    paper: {
      findMany: async ({ where, include, orderBy, take }: QueryArgs = {}) => {
        let list = store.papers.filter((p) => matchesPaperWhere(p, where));
        if (orderBy) list = sortByOrder(list, orderBy);
        if (typeof take === "number") list = list.slice(0, take);
        return list.map((p) => hydratePaper(p, include));
      },
      findUnique: async ({ where, include }: QueryArgs) => {
        const p = store.papers.find(
          (item) =>
            (where?.id !== undefined && item.id === where.id) ||
            (where?.doi !== undefined && item.doi === where.doi)
        );
        return p ? hydratePaper(p, include) : null;
      },
      findFirst: async ({ where, include }: QueryArgs) => {
        const p = store.papers.find((item) => matchesPaperWhere(item, where));
        return p ? hydratePaper(p, include) : null;
      },
      create: async ({ data }: CreateArgs) => {
        const created: MockPaper = {
          id: typeof data.id === "string" ? data.id : uuid(),
          title: String(data.title ?? ""),
          abstract: typeof data.abstract === "string" ? data.abstract : null,
          authors: data.authors ?? [],
          journal: typeof data.journal === "string" ? data.journal : null,
          conference: typeof data.conference === "string" ? data.conference : null,
          publicationDate:
            data.publicationDate instanceof Date || typeof data.publicationDate === "string"
              ? new Date(data.publicationDate)
              : null,
          doi: typeof data.doi === "string" ? data.doi : null,
          url: typeof data.url === "string" ? data.url : null,
          source: typeof data.source === "string" ? data.source : null,
          citationCount: typeof data.citationCount === "number" ? data.citationCount : 0,
          externalId: typeof data.externalId === "string" ? data.externalId : null,
          summary: typeof data.summary === "string" ? data.summary : null,
          methodology: typeof data.methodology === "string" ? data.methodology : null,
          keyFindings: typeof data.keyFindings === "string" ? data.keyFindings : null,
          contributions: typeof data.contributions === "string" ? data.contributions : null,
          limitations: typeof data.limitations === "string" ? data.limitations : null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.papers.push(created);
        return { ...created };
      },
      update: async ({ where, data }: UpdateArgs) => {
        const existing = store.papers.find((p) => p.id === where?.id);
        if (!existing) throw new Error(`Paper ${String(where?.id)} not found`);
        Object.assign(existing, data, { updatedAt: new Date() });
        return { ...existing };
      },
      delete: async ({ where }: QueryArgs) => {
        const idx = store.papers.findIndex((p) => p.id === where?.id);
        if (idx === -1) return null;
        return store.papers.splice(idx, 1)[0];
      },
    },

    paperInterest: {
      upsert: async ({ where, update, create }: UpsertArgs) => {
        const key = asObj(where?.paperId_interestId);
        const existing = store.paperInterests.find(
          (pi) => pi.paperId === key?.paperId && pi.interestId === key?.interestId
        );
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const c = create ?? {};
        const created: MockPaperInterest = {
          paperId: String(c.paperId ?? ""),
          interestId: String(c.interestId ?? ""),
          relevanceScore: typeof c.relevanceScore === "number" ? c.relevanceScore : null,
          createdAt: new Date(),
        };
        store.paperInterests.push(created);
        return created;
      },
    },

    paperAnalysis: {
      findFirst: async ({ where, orderBy }: QueryArgs = {}) => {
        let list = store.paperAnalyses.filter((a) => matchesObjectWhere(a, where));
        if (orderBy) list = sortByOrder(list, orderBy);
        return list[0] ? { ...list[0] } : null;
      },
      create: async ({ data }: CreateArgs) => {
        const created: MockPaperAnalysis = {
          id: typeof data.id === "string" ? data.id : uuid(),
          paperId: String(data.paperId ?? ""),
          summary: String(data.summary ?? ""),
          keyPoints: data.keyPoints ?? [],
          methodology: data.methodology ?? {},
          findings: data.findings ?? {},
          limitations: data.limitations ?? {},
          researchGaps: data.researchGaps ?? [],
          analysisSource: typeof data.analysisSource === "string" ? data.analysisSource : "ABSTRACT",
          model: typeof data.model === "string" ? data.model : "mock",
          promptVersion: typeof data.promptVersion === "string" ? data.promptVersion : "v1",
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.paperAnalyses.push(created);
        return { ...created };
      },
    },

    emailDelivery: {
      findUnique: async ({ where }: QueryArgs) => {
        const item = store.emailDeliveries.find(
          (d) =>
            (where?.id !== undefined && d.id === where.id) ||
            (where?.idempotencyKey !== undefined && d.idempotencyKey === where.idempotencyKey)
        );
        return item ? { ...item } : null;
      },
      findMany: async ({ where, orderBy, take }: QueryArgs = {}) => {
        let list = store.emailDeliveries.filter((d) => matchesObjectWhere(d, where));
        if (orderBy) list = sortByOrder(list, orderBy);
        if (typeof take === "number") list = list.slice(0, take);
        return list.map((d) => ({ ...d }));
      },
      create: async ({ data }: CreateArgs) => {
        const created: MockEmailDelivery = {
          id: typeof data.id === "string" ? data.id : uuid(),
          userId: String(data.userId ?? ""),
          emailType: typeof data.emailType === "string" ? data.emailType : "RESEARCH_DIGEST",
          recipientEmail: String(data.recipientEmail ?? ""),
          status: typeof data.status === "string" ? data.status : "PENDING",
          provider: typeof data.provider === "string" ? data.provider : "mock",
          providerMessageId:
            typeof data.providerMessageId === "string" ? data.providerMessageId : null,
          idempotencyKey: typeof data.idempotencyKey === "string" ? data.idempotencyKey : null,
          paperIds: data.paperIds ?? [],
          error: typeof data.error === "string" ? data.error : null,
          sentAt: data.sentAt instanceof Date ? data.sentAt : null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.emailDeliveries.push(created);
        return { ...created };
      },
      update: async ({ where, data }: UpdateArgs) => {
        const existing = store.emailDeliveries.find((d) => d.id === where?.id);
        if (!existing) throw new Error(`EmailDelivery ${String(where?.id)} not found`);
        Object.assign(existing, data, { updatedAt: new Date() });
        return { ...existing };
      },
      updateMany: async ({ where, data }: UpdateArgs) => {
        let count = 0;
        for (const existing of store.emailDeliveries) {
          if (matchesObjectWhere(existing, where)) {
            Object.assign(existing, data, { updatedAt: new Date() });
            count++;
          }
        }
        return { count };
      },
    },

    userPaperDelivery: {
      findMany: async ({ where, select }: QueryArgs = {}) => {
        const list = store.userPaperDeliveries.filter((d) => matchesObjectWhere(d, where));
        if (select) {
          return list.map((d) => {
            const dRec = d as unknown as Row;
            const out: Row = {};
            for (const key of Object.keys(select)) {
              if (select[key]) out[key] = dRec[key];
            }
            return out;
          });
        }
        return list.map((d) => ({ ...d }));
      },
      upsert: async ({ where, update, create }: UpsertArgs) => {
        const key = asObj(where?.userId_paperId);
        const existing = store.userPaperDeliveries.find(
          (d) => d.userId === key?.userId && d.paperId === key?.paperId
        );
        if (existing) {
          Object.assign(existing, update);
          return { ...existing };
        }
        const c = create ?? {};
        const created: MockUserPaperDelivery = {
          id: uuid(),
          userId: String(c.userId ?? ""),
          paperId: String(c.paperId ?? ""),
          sentAt: c.sentAt instanceof Date ? c.sentAt : new Date(),
        };
        store.userPaperDeliveries.push(created);
        return { ...created };
      },
    },

    report: {
      findMany: async ({ where, include, orderBy }: QueryArgs = {}) => {
        let list = store.reports.filter((r) => matchesObjectWhere(r, where));
        if (orderBy) list = sortByOrder(list, orderBy);
        return list.map((r) => hydrateReport(r, include));
      },
      findUnique: async ({ where, include }: QueryArgs) => {
        const r = store.reports.find((item) => item.id === where?.id);
        return r ? hydrateReport(r, include) : null;
      },
    },

    $transaction: async <T>(fn: (tx: Record<string, unknown>) => Promise<T>): Promise<T> => {
      const snapshot = structuredClone(store);
      try {
        return await fn(mock as Record<string, unknown>);
      } catch (err) {
        Object.assign(store, snapshot);
        throw err;
      }
    },
    $disconnect: async () => {},
    $connect: async () => {},
  };

  return mock;
}
