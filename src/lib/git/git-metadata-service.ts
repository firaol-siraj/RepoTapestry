import "server-only";
import { runGitCommand } from "@/lib/git/git-checkout-service";

export interface ExtractedGitMetadata {
  readonly commitSha: string;
  readonly branch: string | null;
  readonly requestedRef: string | null;
  readonly isDetachedHead: boolean;
  readonly message: string | null;
  readonly authorName: string | null;
  readonly authorEmail: string | null;
  readonly committedAt: Date | null;
  readonly rootDir: string;
}

/**
 * Extracts commit and branch metadata from a checked-out Git working tree.
 * Handles detached HEAD states safely (`branch: null, isDetachedHead: true`).
 */
export async function extractGitMetadata(
  checkoutDir: string,
  requestedRef: string | null = null,
  timeoutMs = 10_000,
): Promise<ExtractedGitMetadata> {
  const [shaResult, branchResult, logResult, rootResult] = await Promise.all([
    runGitCommand(["rev-parse", "HEAD"], { cwd: checkoutDir, timeoutMs }),
    runGitCommand(["symbolic-ref", "--quiet", "--short", "HEAD"], {
      cwd: checkoutDir,
      timeoutMs,
    }).catch(() => null),
    runGitCommand(["log", "-1", "--format=%B%x00%an%x00%ae%x00%aI", "HEAD"], {
      cwd: checkoutDir,
      timeoutMs,
    }),
    runGitCommand(["rev-parse", "--show-toplevel"], {
      cwd: checkoutDir,
      timeoutMs,
    }),
  ]);

  const commitSha = shaResult.stdout.trim();
  const branch = branchResult?.stdout.trim() || null;
  const [rawMessage, rawAuthorName, rawAuthorEmail, rawCommittedAt] =
    logResult.stdout.split("\0");

  const parsedDate =
    rawCommittedAt && rawCommittedAt.trim()
      ? new Date(rawCommittedAt.trim())
      : null;
  const committedAt =
    parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null;

  return {
    commitSha,
    branch,
    requestedRef,
    isDetachedHead: branch === null,
    message: rawMessage?.trim() || null,
    authorName: rawAuthorName?.trim() || null,
    authorEmail: rawAuthorEmail?.trim() || null,
    committedAt,
    rootDir: rootResult.stdout.trim(),
  };
}
