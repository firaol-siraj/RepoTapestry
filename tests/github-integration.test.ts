import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decryptOAuthToken, setTokenUtil } from "better-auth/oauth2";
import {
  EnvConfigurationError,
  validateGitHubOAuthEnv,
} from "../src/lib/env";
import { mapGitHubOAuthError } from "../src/lib/integrations/github-errors";
import { ServiceError, toHttpErrorResponse } from "../src/lib/services/errors";
import {
  getGitHubAccessTokenForUser,
  getGitHubConnectionStatus,
  type GitHubAccountQueryRow,
  type GitHubIntegrationDb,
} from "../src/lib/services/github-integration-service";

interface MockAccountRow extends GitHubAccountQueryRow {
  userId: string;
  accountId: string;
  accessToken: string | null;
  refreshToken: string | null;
  idToken: string | null;
  password: string | null;
}

function createMockAccountDb(rows: MockAccountRow[]) {
  const capturedSelects: Array<Record<string, boolean>> = [];

  const db: GitHubIntegrationDb = {
    account: {
      findMany: async ({ where, select }) => {
        capturedSelects.push(select);
        return rows
          .filter((row) => row.userId === where.userId)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .map((row) => ({
            id: row.id,
            providerId: row.providerId,
            scope: row.scope,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          }));
      },
    },
  };

  return { db, capturedSelects };
}

describe("validateGitHubOAuthEnv", () => {
  it("returns null when both GitHub OAuth variables are omitted or blank", () => {
    assert.equal(validateGitHubOAuthEnv(undefined, undefined), null);
    assert.equal(validateGitHubOAuthEnv("", "   "), null);
  });

  it("throws EnvConfigurationError when only one credential is provided", () => {
    assert.throws(
      () => validateGitHubOAuthEnv("gh_client_id", undefined),
      EnvConfigurationError,
    );
    assert.throws(
      () => validateGitHubOAuthEnv("", "gh_client_secret"),
      EnvConfigurationError,
    );
  });

  it("throws EnvConfigurationError when credentials contain whitespace", () => {
    assert.throws(
      () => validateGitHubOAuthEnv("client id", "client_secret"),
      EnvConfigurationError,
    );
    assert.throws(
      () => validateGitHubOAuthEnv("client_id", "client\nsecret"),
      EnvConfigurationError,
    );
  });

  it("returns trimmed credentials when both are valid", () => {
    assert.deepEqual(
      validateGitHubOAuthEnv("  gh_client_id  ", "  gh_client_secret  "),
      {
        clientId: "gh_client_id",
        clientSecret: "gh_client_secret",
      },
    );
  });
});

describe("getGitHubConnectionStatus", () => {
  it("returns disconnected status when user only has a credential account", async () => {
    const { db, capturedSelects } = createMockAccountDb([
      {
        id: "acc_cred_1",
        userId: "user_1",
        providerId: "credential",
        accountId: "user_1",
        scope: null,
        accessToken: null,
        refreshToken: null,
        idToken: null,
        password: "hashed-password",
        createdAt: new Date("2026-12-01T10:00:00.000Z"),
        updatedAt: new Date("2026-12-01T10:00:00.000Z"),
      },
    ]);

    const status = await getGitHubConnectionStatus("user_1", {
      db,
      configured: true,
    });

    assert.deepEqual(status, {
      configured: true,
      connected: false,
      canDisconnect: false,
      account: null,
    });
    assert.equal(capturedSelects.length, 1);
    assert.deepEqual(capturedSelects[0], {
      id: true,
      providerId: true,
      scope: true,
      createdAt: true,
      updatedAt: true,
    });
  });

  it("returns safe GitHub account metadata without tokens or secrets when connected", async () => {
    const { db } = createMockAccountDb([
      {
        id: "acc_cred_1",
        userId: "user_1",
        providerId: "credential",
        accountId: "user_1",
        scope: null,
        accessToken: null,
        refreshToken: null,
        idToken: null,
        password: "hashed-password",
        createdAt: new Date("2026-12-01T10:00:00.000Z"),
        updatedAt: new Date("2026-12-01T10:00:00.000Z"),
      },
      {
        id: "acc_gh_1",
        userId: "user_1",
        providerId: "github",
        accountId: "12345678",
        scope: "read:user, user:email, read:user",
        accessToken: "gho_secret_access_token",
        refreshToken: "ghr_secret_refresh_token",
        idToken: "secret_id_token",
        password: null,
        createdAt: new Date("2026-12-10T12:00:00.000Z"),
        updatedAt: new Date("2026-12-11T08:30:00.000Z"),
      },
    ]);

    const status = await getGitHubConnectionStatus("user_1", {
      db,
      configured: true,
    });

    assert.deepEqual(status, {
      configured: true,
      connected: true,
      canDisconnect: true,
      account: {
        id: "acc_gh_1",
        scopes: ["read:user", "user:email"],
        connectedAt: "2026-12-10T12:00:00.000Z",
        updatedAt: "2026-12-11T08:30:00.000Z",
      },
    });

    const serialized = JSON.stringify(status);
    assert.equal(serialized.includes("gho_secret_access_token"), false);
    assert.equal(serialized.includes("ghr_secret_refresh_token"), false);
    assert.equal(serialized.includes("secret_id_token"), false);
    assert.equal(serialized.includes("12345678"), false);
    assert.equal(serialized.includes("hashed-password"), false);
  });

  it("sets canDisconnect to false when GitHub is the user's only account", async () => {
    const { db } = createMockAccountDb([
      {
        id: "acc_gh_only",
        userId: "user_2",
        providerId: "github",
        accountId: "99999",
        scope: "read:user",
        accessToken: "gho_only_token",
        refreshToken: null,
        idToken: null,
        password: null,
        createdAt: new Date("2026-12-11T09:00:00.000Z"),
        updatedAt: new Date("2026-12-11T09:00:00.000Z"),
      },
    ]);

    const status = await getGitHubConnectionStatus("user_2", {
      db,
      configured: true,
    });

    assert.equal(status.connected, true);
    assert.equal(status.canDisconnect, false);
  });
});

describe("mapGitHubOAuthError", () => {
  it("maps known OAuth linking error codes to clear messages", () => {
    assert.match(mapGitHubOAuthError("access_denied"), /cancelled/i);
    assert.match(mapGitHubOAuthError("email_does_not_match"), /match/i);
    assert.match(
      mapGitHubOAuthError("account_already_linked_to_different_user"),
      /already linked/i,
    );
    assert.match(mapGitHubOAuthError("unable_to_link_account"), /verified/i);
  });

  it("falls back to a safe generic message for unknown or missing codes", () => {
    assert.equal(
      mapGitHubOAuthError(null),
      "GitHub account linking failed. Please try again.",
    );
    assert.equal(
      mapGitHubOAuthError("unexpected_code"),
      "GitHub account linking failed. Please try again.",
    );
  });
});

describe("GitHub status API unauthorized response", () => {
  it("formats UNAUTHORIZED ServiceError as standard 401 JSON response", async () => {
    const response = toHttpErrorResponse(
      new ServiceError("UNAUTHORIZED", 401, "Authentication required."),
    );

    assert.equal(response.status, 401);
    const body = (await response.json()) as {
      error: { code: string; message: string };
    };
    assert.deepEqual(body, {
      error: {
        code: "UNAUTHORIZED",
        message: "Authentication required.",
      },
    });
  });

  it("encrypts new OAuth tokens and still handles legacy plaintext tokens when encryptOAuthTokens is enabled", async () => {
    const ctx = {
      secretConfig: "test-secret-at-least-32-characters-long-1234",
      options: { account: { encryptOAuthTokens: true } },
    } as never;
    const rawToken = "gho_exampleTokenForEncryptionTest12345";
    const stored = await setTokenUtil(rawToken, ctx);
    assert.ok(stored && stored !== rawToken);
    assert.equal(await decryptOAuthToken(stored, ctx), rawToken);
    // Legacy plaintext token already stored before encryption was enabled still resolves.
    assert.equal(await decryptOAuthToken(rawToken, ctx), rawToken);

    // If token decryption/resolution fails, user is asked to reconnect (401).
    const mockDb = {
      account: {
        findMany: async () => [
          { id: "acc_gh", providerId: "github", scope: "read:user", createdAt: new Date(), updatedAt: new Date() },
        ],
      },
    };
    await assert.rejects(
      () => getGitHubAccessTokenForUser("user_1", { db: mockDb, resolveToken: async () => null }),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 401 && /reconnect/i.test(err.message),
    );
  });
});
