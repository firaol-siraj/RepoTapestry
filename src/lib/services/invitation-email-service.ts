import "server-only";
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

export type OutboundEmail = InvitationEmail | PasswordChangedEmail;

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
    const workspace = isPasswordChanged ? "" : escapeHtml(message.workspaceName);
    const url = isPasswordChanged ? "" : escapeHtml(message.invitationUrl);
    const subject = isPasswordChanged
      ? "Your RepoTapestry password was changed"
      : `Invitation to ${message.workspaceName}`;
    const text = isPasswordChanged
      ? "Your RepoTapestry password was changed. If this was not you, sign out of other devices and use the recovery options provided by your sign-in provider."
      : `You have been invited to join ${message.workspaceName} on RepoTapestry. Accept the invitation: ${message.invitationUrl}`;
    const html = isPasswordChanged
      ? "<p>Your RepoTapestry password was changed.</p><p>If this was not you, sign out of other devices and use the recovery options provided by your sign-in provider.</p>"
      : `<p>You have been invited to join <strong>${workspace}</strong> on RepoTapestry.</p><p><a href="${url}">Accept invitation</a></p>`;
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

