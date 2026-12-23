import { z } from "zod";

const branchSchema = z.string().trim().min(1).max(255).refine((value) => !value.includes("\0"), "Invalid branch.");

export const evolutionPageQuerySchema = z.object({
  branch: branchSchema.optional(),
  range: z.string().trim().max(256).default("14d").refine((value) => value === "14d" || value === "30d" || /^since:[^\s]{1,240}$/.test(value), "Invalid evolution range."),
  module: z.string().trim().max(160).optional(),
  cursor: z.string().trim().max(1024).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  commit: z.string().trim().min(7).max(64).optional(),
}).strict();

export const evolutionSyncBodySchema = z.object({
  branch: branchSchema.optional(),
}).strict();

export const evolutionCommitParamsSchema = z.object({
  sha: z.string().trim().min(7).max(64).regex(/^[0-9a-f]+$/i),
}).strict();

export const evolutionDiffQuerySchema = z.object({
  path: z.string().trim().min(1).max(1024).optional(),
}).strict();

export const evolutionSearchQuerySchema = z.object({
  q: z.string().trim().max(200).default(""),
  branch: branchSchema.optional(),
  limit: z.coerce.number().int().min(1).max(25).default(10),
}).strict();
