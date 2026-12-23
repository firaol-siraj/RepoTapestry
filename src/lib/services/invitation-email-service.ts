import "server-only";
import { createHash } from "node:crypto";
import { getServerEnv } from "@/lib/env";

export interface InvitationEmail {
  readonly kind?: "invitation";
  readonly to: string;
  readonly workspaceName: string;
  readonly invitationUrl: string;
  readonly idempotencyKey: string;
}

export interface PasswordChangedEmail {
  readonly kind: "password-changed";
  readonly to: string;
  readonly idempotencyKey: string;
}

export interface PasswordResetEmail {
  readonly kind: "password-reset";
  readonly to: string;
  readonly resetUrl: string;
  readonly idempotencyKey: string;
}

export interface EmailVerificationCodeEmail {
  readonly kind: "email-verification-code";
  readonly to: string;
  readonly code: string;
  readonly purpose?: "email-verification" | "sign-in" | "forget-password" | "change-email";
  readonly idempotencyKey: string;
}

export type OutboundEmail = InvitationEmail | PasswordChangedEmail | PasswordResetEmail | EmailVerificationCodeEmail;

export interface EmailSender {
  readonly configured: boolean;
  send(message: OutboundEmail): Promise<void>;
}

export class ResendEmailSender implements EmailSender {
  readonly configured = true;

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async send(message: OutboundEmail): Promise<void> {
    const isPasswordChanged = message.kind === "password-changed";
    const isPasswordReset = message.kind === "password-reset";
    const isVerificationCode = message.kind === "email-verification-code";
    const isEmailChangeCode = isVerificationCode && message.purpose === "change-email";
    const subject = isPasswordChanged
      ? "Your RepoTapestry password was changed"
      : isPasswordReset
        ? "Reset your RepoTapestry password"
        : isEmailChangeCode
          ? "Verify your new RepoTapestry email"
        : isVerificationCode
          ? "Verify your RepoTapestry email"
          : `Invitation to ${message.workspaceName}`;
    const text = isPasswordChanged
      ? "Your RepoTapestry password was changed. If this was not you, sign out of other devices and use the recovery options provided by your sign-in provider."
      : isPasswordReset
        ? `Use this link to reset your RepoTapestry password. The link expires in one hour: ${message.resetUrl}`
        : isEmailChangeCode
          ? `Your RepoTapestry email-change verification code is ${message.code}. It expires in ten minutes.`
        : isVerificationCode
          ? `Your RepoTapestry email verification code is ${message.code}. It expires in ten minutes.`
          : `You have been invited to join ${message.workspaceName} on RepoTapestry. Accept the invitation: ${message.invitationUrl}`;
    const html = isPasswordChanged
      ? "<p>Your RepoTapestry password was changed.</p><p>If this was not you, sign out of other devices and use the recovery options provided by your sign-in provider.</p>"
      : isPasswordReset
        ? `<p>Use this link to reset your RepoTapestry password. The link expires in one hour.</p><p><a href="${escapeHtml(message.resetUrl)}">Reset password</a></p>`
        : isEmailChangeCode
          ? `<p>Use this code to verify your new RepoTapestry email address:</p><p style="font-size:24px;font-weight:600;letter-spacing:6px">${escapeHtml(message.code)}</p><p>It expires in ten minutes.</p>`
        : isVerificationCode
          ? `<p>Your RepoTapestry email verification code is:</p><p style="font-size:24px;font-weight:600;letter-spacing:6px">${escapeHtml(message.code)}</p><p>It expires in ten minutes.</p>`
          : `<p>You have been invited to join <strong>${escapeHtml(message.workspaceName)}</strong> on RepoTapestry.</p><p><a href="${escapeHtml(message.invitationUrl)}">Accept invitation</a></p>`;
    const response = await this.fetcher("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": message.idempotencyKey,
      },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject,
        text,
        html,
      }),
    });
    if (!response.ok) {
      // Do not include response bodies: they can contain recipient or message data.
      throw new Error(`Email provider returned HTTP ${response.status}.`);
    }
  }
}

class DevelopmentConsoleEmailSender implements EmailSender {
  readonly configured = false;

  async send(message: OutboundEmail): Promise<void> {
    // This adapter is never selected in production. The link is emitted only in
    // development so the invitation flow can be exercised without credentials.
    if (process.env.NODE_ENV === "development") {
      if (message.kind === "password-changed") {
        console.info(`[development email] Password-change security notice to ${message.to}`);
      } else if (message.kind === "password-reset") {
        console.info(`[development email] Password reset for ${message.to}: ${message.resetUrl}`);
      } else if (message.kind === "email-verification-code") {
        const label = message.purpose === "change-email" ? "Email-change code" : "Verification code";
        console.info(`[development email] ${label} to ${message.to}: ${message.code}`);
      } else {
        console.info(`[development email] Invitation to ${message.to} for ${message.workspaceName}: ${message.invitationUrl}`);
      }
    }
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

export function createInvitationEmailSender(env = getServerEnv()): EmailSender {
  if (env.email) return new ResendEmailSender(env.email.resendApiKey, env.email.from);
  if (env.nodeEnv === "development") return new DevelopmentConsoleEmailSender();
  return {
    configured: false,
    async send() {},
  };
}

export function emailIdempotencyKey(scope: string, value: string): string {
  const digest = createHash("sha256").update(value).digest("hex");
  return `repotapestry-${scope}-${digest}`;
}

export function authEmailDeliveryAvailable(env = getServerEnv()): boolean {
  return Boolean(env.email) || env.nodeEnv === "development";
}

