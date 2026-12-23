const READ_ONLY_SCOPES = new Set([
  "read:user",
  "user:email",
  "read:org",
  "read:public_key",
  "read:gpg_key",
  "read:enterprise",
  "read:project",
]);

const SCOPE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "read:user": "Read your basic GitHub profile to identify the connected account.",
  "user:email": "Read your GitHub email addresses for account association.",
  "read:org": "Read organization membership and team information.",
  "repo": "Full control of private repositories, including write operations.",
  "public_repo": "Access public repositories, including write operations.",
  "repo:status": "Read and write commit statuses.",
  "repo_deployment": "Read and write deployment statuses.",
  "admin:org": "Read and write organization and team membership.",
  "workflow": "Update GitHub Actions workflow files.",
};

export function describeGitHubScope(scope: string): string {
  return SCOPE_DESCRIPTIONS[scope] ?? (
    READ_ONLY_SCOPES.has(scope)
      ? `Read ${scope.replace(/^read:/, "").replaceAll(":", " ")} information.`
      : "GitHub reports this scope for the connected account. Review it in GitHub authorization settings."
  );
}

/** Unknown scopes are treated conservatively as broader than read-only. */
export function hasBroaderThanReadOnlyGitHubScopes(
  scopes: readonly string[],
): boolean {
  return scopes.some((scope) => !READ_ONLY_SCOPES.has(scope));
}
