import { z } from "zod";

const emailSchema = z.string().trim().toLowerCase().email("Enter a valid email address.").max(254);

export const createInvitationSchema = z.object({
  email: emailSchema,
  role: z.enum(["ADMIN", "MEMBER"]).default("MEMBER"),
});

export const memberDirectoryQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  role: z.enum(["OWNER", "ADMIN", "MEMBER"]).optional(),
  cursor: z.string().trim().min(1).max(128).optional(),
});

export const invitationStatusSchema = z.enum(["ALL", "PENDING", "EXPIRED", "REVOKED"]).default("ALL");

export const acceptInvitationSchema = z.object({ token: z.string().min(32).max(128) });

export type MemberDirectoryQuery = z.infer<typeof memberDirectoryQuerySchema>;
