import { z } from "zod";

const GIT_REF_REGEX = /^[A-Za-z0-9._/-]+$/;
const REPO_SEGMENT_REGEX = /^[A-Za-z0-9_.-]+$/;

export const gitRefSchema = z
  .string()
  .trim()
  .min(1, "Git reference cannot be empty.")
  .max(200, "Git reference must be 200 characters or fewer.")
  .regex(GIT_REF_REGEX, "Git reference contains invalid characters.")
  .refine(
    (ref) =>
      !ref.startsWith("-") &&
      !ref.startsWith("/") &&
      !ref.endsWith("/") &&
      !ref.endsWith(".lock") &&
      !ref.includes("..") &&
      !ref.includes("//") &&
      !ref.includes("@{"),
    "Git reference is not a valid branch, tag, or commit SHA.",
  );

export const gitCheckoutOptionsSchema = z.object({
  ref: gitRefSchema.optional(),
  timeoutMs: z
    .number()
    .int()
    .min(100, "Timeout must be at least 100ms.")
    .max(300_000, "Timeout must be 300000ms or less.")
    .default(30_000),
});

export const gitCheckoutSourceSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("github"),
    owner: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(REPO_SEGMENT_REGEX, "Invalid GitHub repository owner."),
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(REPO_SEGMENT_REGEX, "Invalid GitHub repository name."),
    userId: z
      .string()
      .trim()
      .min(1, "User ID cannot be empty for GitHub checkout.")
      .nullable()
      .optional(),
  }),
  z.object({
    type: z.literal("local"),
    localPath: z
      .string()
      .trim()
      .min(1, "Local repository path is required.")
      .max(1024, "Local repository path is too long."),
  }),
]);

export const DEFAULT_MAX_TOTAL_DISCOVERY_BYTES = 50 * 1024 * 1024;

export const sourceDiscoveryOptionsSchema = z.object({
  maxFiles: z.number().int().min(1).max(20_000).default(2_000),
  maxEntries: z.number().int().min(1).max(500_000).default(100_000),
  maxDepth: z.number().int().min(1).max(256).default(64),
  maxFileSizeBytes: z
    .number()
    .int()
    .min(1)
    .max(512 * 1024)
    .default(512 * 1024),
  maxTotalBytes: z
    .number()
    .int()
    .min(1)
    .max(200 * 1024 * 1024)
    .default(DEFAULT_MAX_TOTAL_DISCOVERY_BYTES),
  skipBuiltIns: z.boolean().default(true),
  exclusionPatterns: z.string().max(40_000).default(""),
});

export type GitCheckoutSource = z.infer<typeof gitCheckoutSourceSchema>;
export type GitCheckoutOptions = z.infer<typeof gitCheckoutOptionsSchema>;
export type SourceDiscoveryOptions = z.infer<typeof sourceDiscoveryOptionsSchema>;
