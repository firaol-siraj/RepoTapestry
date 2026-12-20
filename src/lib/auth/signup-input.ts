import { validatePassword } from "./password-policy";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type SignUpValidation =
  | { ok: true; name: string; email: string; password: string }
  | { ok: false; message: string };

export function normalizeEmail(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function validateSignUpInput(value: unknown): SignUpValidation {
  if (!value || typeof value !== "object") return { ok: false, message: "Enter valid account details." };
  const body = value as Record<string, unknown>;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const email = normalizeEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  if (!name || name.length > 80) return { ok: false, message: "Enter a name between 1 and 80 characters." };
  if (!EMAIL_PATTERN.test(email) || email.length > 254) return { ok: false, message: "Enter a valid email address." };
  const passwordError = validatePassword(password);
  if (passwordError) return { ok: false, message: passwordError };
  return { ok: true, name, email, password };
}
