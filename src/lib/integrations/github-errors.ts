const GITHUB_OAUTH_ERROR_MESSAGES: Record<string, string> = {
  access_denied:
    "GitHub authorization was cancelled. No account changes were made.",
  email_does_not_match:
    "Your verified GitHub email must match your RepoTapestry account email to link accounts.",
  account_already_linked_to_different_user:
    "This GitHub account is already linked to another RepoTapestry user.",
  unable_to_link_account:
    "Unable to link your GitHub account. Ensure your GitHub email is verified and try again.",
  state_mismatch:
    "Your GitHub authorization session expired or did not match. Please try again.",
  invalid_callback_request:
    "Invalid GitHub callback request. Please try connecting again.",
  please_restart_the_process:
    "Your GitHub authorization session expired. Please try connecting again.",
};

/**
 * Maps Better Auth / GitHub OAuth callback error codes to safe, user-facing messages.
 */
export function mapGitHubOAuthError(
  errorCode: string | null | undefined,
): string {
  if (!errorCode) {
    return "GitHub account linking failed. Please try again.";
  }

  const normalized = errorCode.trim().toLowerCase();
  return (
    GITHUB_OAUTH_ERROR_MESSAGES[normalized] ??
    "GitHub account linking failed. Please try again."
  );
}
