import { z } from "zod";
import type { CodeSearchResponse } from "@/lib/search/types";

const searchResponseSchema = z.object({
  query: z.string(),
  tookMs: z.number(),
  totalMatches: z.number(),
  totalFiles: z.number(),
  truncated: z.boolean().optional(),
  partial: z.object({
    repos: z.array(z.object({
      repositoryId: z.string(),
      repo: z.string(),
      status: z.enum(["PENDING", "INDEXING", "FAILED", "NEEDS_REFRESH"]),
    })),
  }),
  groups: z.array(z.object({
    repositoryId: z.string(),
    workspaceId: z.string(),
    repo: z.string(),
    branch: z.string(),
    path: z.string(),
    language: z.string(),
    commit: z.string().nullable(),
    indexedAt: z.string().nullable(),
    stale: z.string().nullable(),
    matchCount: z.number(),
    matches: z.array(z.object({
      line: z.number(),
      isDefinition: z.boolean(),
      snippet: z.string(),
      ranges: z.array(z.tuple([z.number(), z.number()])),
    })),
  })),
  nextCursor: z.string().nullable(),
  githubAccessRevoked: z.boolean().optional(),
});

/** The search route returns the response directly, with groups grouped by file. */
export function parseCodeSearchResponse(
  payload: unknown,
): CodeSearchResponse & { readonly githubAccessRevoked?: boolean } {
  const result = searchResponseSchema.safeParse(payload);
  if (!result.success) throw new Error("Invalid search response");
  return result.data;
}
