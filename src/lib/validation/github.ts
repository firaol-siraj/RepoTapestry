import { z } from "zod";

const REPO_SEGMENT_REGEX = /^[A-Za-z0-9_.-]+$/;

export function parseGitHubRepositoryUrl(
  rawUrl: string,
): { readonly owner: string; readonly name: string } | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500 || /\s/.test(trimmed)) {
    return null;
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed) || /%2f|%2e|%5c|\\/i.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.hostname.toLowerCase() !== "github.com" ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return null;
  }

  // Keep the URL parser's canonical path shape. Filtering empty path segments
  // would silently accept malformed values such as /owner//repo or /owner/repo//.
  const path = parsed.pathname;
  if (!path.startsWith("/") || path.includes("//")) {
    return null;
  }
  const normalizedPath = path.endsWith("/") ? path.slice(0, -1) : path;
  const segments = normalizedPath.slice(1).split("/");
  if (segments.length !== 2) {
    return null;
  }

  const [rawOwner, rawRepo] = segments;
  if (!rawOwner || !rawRepo) {
    return null;
  }

  const owner = rawOwner;
  const name = rawRepo.endsWith(".git") ? rawRepo.slice(0, -4) : rawRepo;

  if (
    owner === "." ||
    owner === ".." ||
    name === "." ||
    name === ".." ||
    owner.length > 100 ||
    name.length < 1 ||
    name.length > 100 ||
    !REPO_SEGMENT_REGEX.test(owner) ||
    !REPO_SEGMENT_REGEX.test(name)
  ) {
    return null;
  }

  return { owner, name };
}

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

export const importGitHubRepositoryByNameSchema = z.object({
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

export const importGitHubRepositoryByUrlSchema = z.object({
  url: z
    .string()
    .trim()
    .min(1, "GitHub repository URL is required.")
    .max(500, "GitHub repository URL must be 500 characters or fewer.")
    .refine(
      (value) => parseGitHubRepositoryUrl(value) !== null,
      "Enter a valid GitHub repository HTTPS URL (e.g. https://github.com/owner/repo).",
    ),
});

export const importGitHubRepositorySchema = z.union([
  importGitHubRepositoryByNameSchema,
  importGitHubRepositoryByUrlSchema,
]);

export type ListGitHubRepositoriesQuery = z.infer<
  typeof listGitHubRepositoriesQuerySchema
>;
export type ImportGitHubRepositoryInput = z.infer<
  typeof importGitHubRepositorySchema
>;
