export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

const COMMON_PASSWORDS = new Set([
  "password", "password1", "password123", "qwerty123", "letmein123",
  "welcome123", "admin123", "iloveyou1", "abc12345", "changeme1",
]);

export interface PasswordChecks {
  length: boolean;
  uppercase: boolean;
  number: boolean;
  common: boolean;
}

export function getPasswordChecks(password: string): PasswordChecks {
  return {
    length: password.length >= PASSWORD_MIN_LENGTH && password.length <= PASSWORD_MAX_LENGTH,
    uppercase: /[A-Z]/.test(password),
    number: /\d/.test(password),
    common: !COMMON_PASSWORDS.has(password.trim().toLowerCase()),
  };
}

export function validatePassword(password: string): string | null {
  const checks = getPasswordChecks(password);
  if (!checks.length) return password.length > PASSWORD_MAX_LENGTH
    ? "Use 128 characters or fewer."
    : "Use at least 8 characters.";
  if (!checks.uppercase) return "Add at least one uppercase letter.";
  if (!checks.number) return "Add at least one number.";
  if (!checks.common) return "Choose a less common password.";
  return null;
}
