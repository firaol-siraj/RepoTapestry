import "server-only";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/lib/services/errors";

export interface AccountManagementDb {
  workspaceMember: {
    findFirst(args: Record<string, unknown>): Promise<{ id: string } | null>;
  };
}

/** Owners must transfer workspace ownership before their personal account can be removed. */
export async function assertAccountDeletionAllowed(
  userId: string,
  db: AccountManagementDb = prisma as unknown as AccountManagementDb,
): Promise<void> {
  const ownedWorkspace = await db.workspaceMember.findFirst({
    where: { userId, role: "OWNER" },
    select: { id: true },
  });
  if (ownedWorkspace) {
    throw new ServiceError(
      "CONFLICT",
      409,
      "Transfer workspace ownership before deleting this account.",
    );
  }
}
