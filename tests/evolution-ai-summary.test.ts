import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ServiceError } from "../src/lib/services/errors";
import { generateRepositoryEvolutionCommitSummary } from "../src/lib/services/repository-evolution-history-service";

function authorization({ enabled, excluded }: { enabled: boolean; excluded: boolean }) {
  return {
    requireMembership: async () => ({ id: "member-a", role: "MEMBER" }),
    canRead: async () => ({ allowed: true, revoked: false }),
    db: {
      repository: {
        findUnique: async () => ({
          id: "repo-a",
          owner: "acme",
          name: "platform",
          fullName: "acme/platform",
          externalId: "repo-1",
          defaultBranch: "main",
          indexingStatus: "READY",
          aiExcluded: excluded,
          contentCommitSha: "a4f9c21",
          currentRevision: { commitSha: "a4f9c21" },
          workspace: { slug: "acme-eng", aiInvestigationsEnabled: enabled },
        }),
      },
    },
  } as never;
}

describe("Evolution AI summary eligibility", () => {
  it("blocks lazy summaries when workspace AI Investigations are paused", async () => {
    await assert.rejects(
      generateRepositoryEvolutionCommitSummary("user-a", "ws-a", "repo-a", "a4f9c21", {
        authorization: authorization({ enabled: false, excluded: false }),
      }),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 403 && /turned off/.test(error.message),
    );
  });

  it("blocks lazy summaries for AI-excluded repositories", async () => {
    await assert.rejects(
      generateRepositoryEvolutionCommitSummary("user-a", "ws-a", "repo-a", "a4f9c21", {
        authorization: authorization({ enabled: true, excluded: true }),
      }),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 403 && /excluded/.test(error.message),
    );
  });

  it("checks GitHub repository access before exposing exclusion state", async () => {
    const deps = authorization({ enabled: true, excluded: true }) as unknown as {
      requireMembership: () => Promise<unknown>;
      canRead: () => Promise<{ allowed: boolean; revoked: boolean }>;
      db: { repository: { findUnique: () => Promise<unknown> } };
    };
    deps.canRead = async () => ({ allowed: false, revoked: false });
    await assert.rejects(
      generateRepositoryEvolutionCommitSummary("user-b", "ws-a", "repo-a", "a4f9c21", {
        authorization: deps as never,
      }),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 403 && /GitHub read access/.test(error.message),
    );
  });
});
