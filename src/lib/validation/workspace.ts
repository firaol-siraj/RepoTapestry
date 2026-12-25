import { z } from "zod";

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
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

export const updateRepositorySchema = z
  .object({
    aiExcluded: z.boolean().optional(),
    trackedBranchOverride: z
      .string()
      .trim()
      .min(1, "Default branch cannot be empty.")
      .max(120)
      .regex(BRANCH_REGEX, "Default branch contains invalid characters.")
      .nullable()
      .optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.aiExcluded !== undefined ||
      data.trackedBranchOverride !== undefined,
    {
      message: "Provide at least one repository setting to update.",
    },
  );

export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;
export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceSchema>;
export type AddMemberInput = z.infer<typeof addMemberSchema>;
export type UpdateMemberRoleInput = z.infer<typeof updateMemberRoleSchema>;
export type TransferOwnershipInput = z.infer<typeof transferOwnershipSchema>;
export type UpdateRepositoryInput = z.infer<typeof updateRepositorySchema>;
