import { z } from "zod";

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const VALID_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const RESERVED_WORKSPACE_SLUGS = new Set([
  "settings",
  "api",
  "dashboard",
  "login",
  "signup",
  "admin",
  "app",
  "www",
  "new",
  "workspaces",
  "static",
  "assets",
]);

export const settingsWorkspaceSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Workspace slug must be at least 3 characters.")
  .max(40, "Workspace slug must be 40 characters or fewer.")
  .regex(
    VALID_SLUG,
    "Use lowercase letters, numbers, and single hyphens only.",
  )
  .refine((slug) => !RESERVED_WORKSPACE_SLUGS.has(slug), {
    message: "That workspace slug is reserved.",
  });

const identityFields = {
  name: z
    .string()
    .trim()
    .min(2, "Workspace name must be at least 2 characters.")
    .max(60, "Workspace name must be 60 characters or fewer.")
    .refine((value) => !CONTROL_CHARACTERS.test(value), {
      message: "Workspace name contains unsupported control characters.",
    })
    .optional(),
  slug: settingsWorkspaceSlugSchema.optional(),
  description: z
    .string()
    .trim()
    .max(280, "Description must be 280 characters or fewer.")
    .refine((value) => !CONTROL_CHARACTERS.test(value), {
      message: "Description contains unsupported control characters.",
    })
    .optional(),
};

export const updateWorkspaceGeneralSchema = z
  .object({
    ...identityFields,
    version: z.iso.datetime({ message: "Workspace version is required." }),
  })
  .strict()
  .refine(
    (input) =>
      input.name !== undefined ||
      input.slug !== undefined ||
      input.description !== undefined,
    { message: "Provide at least one field to update." },
  );

export const updateWorkspacePreferencesSchema = z
  .object({
    defaultLandingPage: z
      .enum([
        "OVERVIEW",
        "REPOSITORIES",
        "CODE_SEARCH",
        "ARCHITECTURE",
        "EVOLUTION",
        "INVESTIGATIONS",
      ])
      .optional(),
    defaultRepositoryId: z.string().trim().min(1).nullable().optional(),
    version: z.iso.datetime({ message: "Workspace version is required." }),
  })
  .strict()
  .refine(
    (input) =>
      input.defaultLandingPage !== undefined ||
      input.defaultRepositoryId !== undefined,
    { message: "Provide at least one preference to update." },
  );

export const deleteWorkspaceConfirmationSchema = z
  .object({ name: z.string().min(1, "Type the workspace name to confirm.") })
  .strict();

export type UpdateWorkspaceGeneralInput = z.infer<
  typeof updateWorkspaceGeneralSchema
>;
export type UpdateWorkspacePreferencesInput = z.infer<
  typeof updateWorkspacePreferencesSchema
>;
