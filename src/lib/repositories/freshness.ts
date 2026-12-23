/** A repository is out of date only when both revisions are known and differ. */
export function isRepositoryOutOfDate(
  indexedCommitSha: string | null | undefined,
  remoteHeadSha: string | null | undefined,
): boolean {
  return Boolean(
    indexedCommitSha &&
    remoteHeadSha &&
    indexedCommitSha.toLowerCase() !== remoteHeadSha.toLowerCase(),
  );
}
