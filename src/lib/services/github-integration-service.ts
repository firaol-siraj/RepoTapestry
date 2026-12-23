import "server-only";
import { getAuth } from "@/lib/auth";
import { validateGitHubOAuthEnv } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/lib/services/errors";

export interface SafeGitHubAccountStatus {
  readonly id: string;
  readonly scopes: readonly string[];
  readonly connectedAt: string;
  readonly updatedAt: string;
}

export interface GitHubConnectionStatus {
  readonly configured: boolean;
  readonly connected: boolean;
  readonly canDisconnect: boolean;
  readonly account: SafeGitHubAccountStatus | null;
}

export interface GitHubAccountQueryRow {
  readonly id: string;
  readonly providerId: string;
  readonly scope: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface GitHubIntegrationDb {
  account: {
    findMany(args: {
      where: { userId: string };
      select: {
        id: true;
        providerId: true;
        scope: true;
        createdAt: true;
        updatedAt: true;
      };
      orderBy: { createdAt: "asc" };
    }): Promise<GitHubAccountQueryRow[]>;
  };
}

export interface GetGitHubConnectionStatusOptions {
  readonly db?: GitHubIntegrationDb;
  readonly configured?: boolean;
}

function parseScopes(scope: string | null): string[] {
  if (!scope) {
    return [];
  }

  const seen = new Set<string>();
  const result: string[] = [];

  for (const part of scope.split(/[,\s]+/)) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }

  return result;
}

function resolveGitHubOAuthConfigured(): boolean {
  try {
    return (
      validateGitHubOAuthEnv(
        process.env.GITHUB_CLIENT_ID,
        process.env.GITHUB_CLIENT_SECRET,
      ) !== null
    );
  } catch {
    return false;
  }
}

/**
 * Returns safe GitHub connection status metadata for an authenticated user.
 * Never selects or returns OAuth tokens, secrets, or full Account records.
 */
export async function getGitHubConnectionStatus(
  userId: string,
  options: GetGitHubConnectionStatusOptions = {},
): Promise<GitHubConnectionStatus> {
  const db = options.db ?? prisma;
  const configured = options.configured ?? resolveGitHubOAuthConfigured();

  const accounts = await db.account.findMany({
    where: { userId },
    select: {
      id: true,
      providerId: true,
      scope: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { createdAt: "asc" },
  });

  const githubAccount =
    accounts.find((account) => account.providerId === "github") ?? null;

  if (!githubAccount) {
    return {
      configured,
      connected: false,
      canDisconnect: false,
      account: null,
    };
  }

  return {
    configured,
    connected: true,
    canDisconnect: accounts.length > 1,
    account: {
      id: githubAccount.id,
      scopes: parseScopes(githubAccount.scope),
      connectedAt: githubAccount.createdAt.toISOString(),
      updatedAt: githubAccount.updatedAt.toISOString(),
    },
  };
}

export interface GetGitHubAccessTokenOptions {
  readonly db?: GitHubIntegrationDb;
  readonly resolveToken?: (params: {
    accountId: string;
    userId: string;
  }) => Promise<string | null | undefined>;
}

async function defaultResolveToken(params: {
  accountId: string;
  userId: string;
}): Promise<string | null> {
  try {
    const result = await getAuth().api.getAccessToken({
      body: {
        accountId: params.accountId,
        userId: params.userId,
      },
    });
    return result?.accessToken ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolves a valid server-side GitHub OAuth access token for an authenticated user.
 * Never expose the returned token to client code or API responses.
 */
export async function getGitHubAccessTokenForUser(
  userId: string,
  options: GetGitHubAccessTokenOptions = {},
): Promise<string> {
  const db = options.db ?? prisma;
  const resolveToken = options.resolveToken ?? defaultResolveToken;

  const accounts = await db.account.findMany({
    where: { userId },
    select: {
      id: true,
      providerId: true,
      scope: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { createdAt: "asc" },
  });

  const githubAccount =
    accounts.find((account) => account.providerId === "github") ?? null;

  if (!githubAccount) {
    throw new ServiceError(
      "BAD_REQUEST",
      400,
      "No GitHub account is linked to your profile. Connect GitHub before discovering or importing repositories.",
    );
  }

  const accessToken = await resolveToken({
    accountId: githubAccount.id,
    userId,
  });

  if (!accessToken || !accessToken.trim()) {
    throw new ServiceError(
      "UNAUTHORIZED",
      401,
      "Your GitHub authorization is missing or expired. Please reconnect GitHub.",
    );
  }

  return accessToken;
}
