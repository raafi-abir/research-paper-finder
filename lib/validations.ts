import { z } from "zod";

export const ResearchLevelEnum = z.enum([
  "UNDERGRADUATE",
  "GRADUATE",
  "PHD",
  "RESEARCHER",
  "PROFESSIONAL",
]);

export const DeliveryFrequencyEnum = z.enum([
  "EVERY_2_DAYS",
  "EVERY_3_DAYS",
  "WEEKLY",
]);

export const ProfileSubmissionSchema = z.object({
  name: z.string().min(1, "Name is required").optional(),
  email: z.string().email("Valid email is required"),
  academicField: z.string().min(1, "Academic field is required"),
  researchLevel: ResearchLevelEnum.default("GRADUATE"),
  researchContext: z.string().optional(),
  researchGoals: z.array(z.string()).optional(),
  deliveryFrequency: DeliveryFrequencyEnum.default("EVERY_3_DAYS"),
  papersPerDigest: z.number().int().min(1).max(20).default(5),
  emailDigestEnabled: z.boolean().default(true),
  interestSlugs: z.array(z.string()).min(1, "At least one interest topic must be selected"),
});

export const ProfileUpdateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(100, "Name is too long").optional(),
  academicField: z.string().trim().min(1, "Academic field is required").max(120).optional(),
  researchLevel: ResearchLevelEnum.optional(),
  researchContext: z.string().max(2000).optional(),
  researchGoals: z.array(z.string().trim().min(1).max(120)).max(10).optional(),
  deliveryFrequency: DeliveryFrequencyEnum.optional(),
  papersPerDigest: z.number().int().min(1).max(20).optional(),
  emailDigestEnabled: z.boolean().optional(),
  interestSlugs: z
    .array(z.string().trim().min(1).max(100))
    .min(1, "At least one interest topic must be selected")
    .max(30, "Too many interest topics selected")
    .optional(),
});

export type ProfileSubmissionPayload = z.infer<typeof ProfileSubmissionSchema>;
export type ProfileUpdatePayload = z.infer<typeof ProfileUpdateSchema>;
