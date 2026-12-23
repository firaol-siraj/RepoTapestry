import "server-only";
import { prisma } from "@/lib/prisma";

export function memberActivityUpdate(userId: string, now = new Date()) {
  return {
    where: {
      userId,
      OR: [
        { lastActiveAt: null },
        { lastActiveAt: { lte: new Date(now.getTime() - 5 * 60_000) } },
      ],
    },
    data: { lastActiveAt: now },
  };
}

/** Records per-workspace member activity, throttled by one atomic update. */
export async function touchWorkspaceMemberActivity(userId: string, now = new Date()): Promise<void> {
  await prisma.workspaceMember.updateMany(memberActivityUpdate(userId, now));
}
