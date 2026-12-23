import { z } from "zod";

const REPO_SEGMENT_REGEX = /^[A-Za-z0-9_.-]+$/;

export const listGitHubRepositoriesQuerySchema = z.object({
  page: z.coerce
    .number()
    .int("Page must be a whole number.")
    .min(1, "Page must be at least 1.")
    .max(100, "Page must be 100 or less.")
    .default(1),
  perPage: z.coerce
    .number()
    .int("perPage must be a whole number.")
    .min(1, "perPage must be at least 1.")
    .max(100, "perPage must be 100 or less.")
    .default(30),
});

export const importGitHubRepositorySchema = z.object({
  owner: z
    .string()
    .trim()
    .min(1, "Repository owner is required.")
    .max(100, "Repository owner must be 100 characters or fewer.")
    .regex(
      REPO_SEGMENT_REGEX,
      "Repository owner contains invalid characters.",
    ),
  name: z
    .string()
    .trim()
    .min(1, "Repository name is required.")
    .max(100, "Repository name must be 100 characters or fewer.")
    .regex(REPO_SEGMENT_REGEX, "Repository name contains invalid characters."),
});

export type ListGitHubRepositoriesQuery = z.infer<
  typeof listGitHubRepositoriesQuerySchema
>;
export type ImportGitHubRepositoryInput = z.infer<
  typeof importGitHubRepositorySchema
>;
