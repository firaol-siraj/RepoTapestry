import "server-only";
import { getServerEnv } from "@/lib/env";

export interface InvitationEmail {
  readonly to: string;
  readonly workspaceName: string;
  readonly invitationUrl: string;
  readonly idempotencyKey: string;
}

export interface EmailSender {
  readonly configured: boolean;
  send(message: InvitationEmail): Promise<void>;
}

export class ResendEmailSender implements EmailSender {
  readonly configured = true;

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async send(message: InvitationEmail): Promise<void> {
    const workspace = escapeHtml(message.workspaceName);
    const url = escapeHtml(message.invitationUrl);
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
        subject: `Invitation to ${message.workspaceName}`,
        text: `You have been invited to join ${message.workspaceName} on RepoTapestry. Accept the invitation: ${message.invitationUrl}`,
        html: `<p>You have been invited to join <strong>${workspace}</strong> on RepoTapestry.</p><p><a href="${url}">Accept invitation</a></p>`,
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

  async send(message: InvitationEmail): Promise<void> {
    // This adapter is never selected in production. The link is emitted only in
    // development so the invitation flow can be exercised without credentials.
    if (process.env.NODE_ENV === "development") {
      console.info(`[development email] Invitation to ${message.to} for ${message.workspaceName}: ${message.invitationUrl}`);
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

