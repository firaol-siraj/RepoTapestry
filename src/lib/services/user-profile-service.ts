import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/prisma";

export const updateProfileNameSchema = z.object({
  name: z.string().trim().min(1, "Enter your name.").max(80, "Name must be 80 characters or fewer."),
}).strict();

export type UpdateProfileNameInput = z.infer<typeof updateProfileNameSchema>;

export interface UserProfileDb {
  user: {
    update(args: {
      where: { id: string };
      data: { name: string };
      select: { name: true };
    }): Promise<{ name: string | null }>;
  };
}

/** Only the authenticated user's name is mutable through this service. */
export async function updateOwnProfileName(
  userId: string,
  input: unknown,
  db: UserProfileDb = prisma as unknown as UserProfileDb,
): Promise<{ name: string }> {
  const { name } = updateProfileNameSchema.parse(input);
  const user = await db.user.update({
    where: { id: userId },
    data: { name },
    select: { name: true },
  });

  return { name: user.name ?? name };
}
