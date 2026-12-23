export function authProviderErrorMessage(code: string | undefined): string | null {
  if (!code) return null;
  const normalized = code.toLowerCase();
  if (normalized.includes("access_denied") || normalized.includes("denied") || normalized.includes("cancel")) {
    return "GitHub sign-in was cancelled. You can try again or use email and password.";
  }
  if (normalized.includes("email_not_found") || normalized.includes("email")) {
    return "GitHub did not return a verified email. Sign in with email and password, then connect GitHub from Settings.";
  }
  return "GitHub sign-in could not be completed. Try again or use email and password.";
}
