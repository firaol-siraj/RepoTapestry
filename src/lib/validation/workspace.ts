import { z } from "zod";

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPO_SEGMENT_REGEX = /^[A-Za-z0-9_.-]+$/;
const BRANCH_REGEX = /^[A-Za-z0-9._/-]+$/;

export function slugifyWorkspaceName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

  return base || "workspace";
}

export const workspaceSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, "Workspace slug must be at least 2 characters.")
  .max(64, "Workspace slug must be 64 characters or fewer.")
  .regex(
    SLUG_REGEX,
    "Workspace slug may only contain lowercase letters, numbers, and hyphens.",
  );

export const createWorkspaceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Workspace name must be at least 2 characters.")
    .max(80, "Workspace name must be 80 characters or fewer."),
  slug: workspaceSlugSchema.optional(),
});

export const updateWorkspaceSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Workspace name must be at least 2 characters.")
      .max(80, "Workspace name must be 80 characters or fewer.")
      .optional(),
    slug: workspaceSlugSchema.optional(),
  })
  .refine((data) => data.name !== undefined || data.slug !== undefined, {
    message: "Provide at least one field to update.",
  });

export const workspaceRoleSchema = z.enum(["OWNER", "ADMIN", "MEMBER"]);

export const addMemberSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Please enter a valid member email address."),
  role: workspaceRoleSchema.default("MEMBER"),
});

export const updateMemberRoleSchema = z.object({
  role: workspaceRoleSchema,
});

export const transferOwnershipSchema = z.object({
  targetMemberId: z
    .string()
    .trim()
    .min(1, "Target member ID is required."),
  demoteCurrentOwnerTo: z.literal("ADMIN").default("ADMIN"),
  confirmationSlug: z.string().trim().min(2).max(64),
});

export const repositoryProviderSchema = z.enum(["GITHUB"]);
export const repositoryVisibilitySchema = z.enum([
  "PUBLIC",
  "PRIVATE",
  "INTERNAL",
]);

export const createRepositorySchema = z.object({
  provider: repositoryProviderSchema.default("GITHUB"),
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
  defaultBranch: z
    .string()
    .trim()
    .min(1, "Default branch is required.")
    .max(120, "Default branch must be 120 characters or fewer.")
    .regex(BRANCH_REGEX, "Default branch contains invalid characters.")
    .default("main"),
  visibility: repositoryVisibilitySchema.default("PRIVATE"),
  externalId: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional(),
});

export const updateRepositorySchema = z
  .object({
    owner: z
      .string()
      .trim()
      .min(1, "Repository owner cannot be empty.")
      .max(100)
      .regex(
        REPO_SEGMENT_REGEX,
        "Repository owner contains invalid characters.",
      )
      .optional(),
    name: z
      .string()
      .trim()
      .min(1, "Repository name cannot be empty.")
      .max(100)
      .regex(REPO_SEGMENT_REGEX, "Repository name contains invalid characters.")
      .optional(),
    defaultBranch: z
      .string()
      .trim()
      .min(1, "Default branch cannot be empty.")
      .max(120)
      .regex(BRANCH_REGEX, "Default branch contains invalid characters.")
      .optional(),
    visibility: repositoryVisibilitySchema.optional(),
  })
  .refine(
    (data) =>
      data.owner !== undefined ||
      data.name !== undefined ||
      data.defaultBranch !== undefined ||
      data.visibility !== undefined,
    {
      message: "Provide at least one repository field to update.",
    },
  );

export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;
export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceSchema>;
export type AddMemberInput = z.infer<typeof addMemberSchema>;
export type UpdateMemberRoleInput = z.infer<typeof updateMemberRoleSchema>;
export type TransferOwnershipInput = z.infer<typeof transferOwnershipSchema>;
export type CreateRepositoryInput = z.infer<typeof createRepositorySchema>;
export type UpdateRepositoryInput = z.infer<typeof updateRepositorySchema>;
