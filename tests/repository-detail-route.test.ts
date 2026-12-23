import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ServiceError } from "../src/lib/services/errors";
import {
  handleRepositoryDetailGet,
  type RepositoryDetailRouteContext,
} from "../src/lib/routes/repository-detail-handler";

const context: RepositoryDetailRouteContext = {
  params: Promise.resolve({ workspaceId: "workspace-a", repositoryId: "repository-a" }),
};

describe("repository detail API handler", () => {
  it("returns the authorized repository using the authenticated user and route IDs", async () => {
    const calls: unknown[][] = [];
    const response = await handleRepositoryDetailGet(context, {
      authenticate: async () => "user-a",
      getRepository: async (...args) => {
        calls.push(args);
        return { id: args[2], workspaceId: args[1], fullName: "acme/service" };
      },
    });

    assert.equal(response.status, 200);
    assert.deepEqual(calls, [["user-a", "workspace-a", "repository-a"]]);
    assert.deepEqual(await response.json(), {
      repository: {
        id: "repository-a",
        workspaceId: "workspace-a",
        fullName: "acme/service",
      },
    });
  });

  it("does not return repository metadata when the service denies GitHub access", async () => {
    const response = await handleRepositoryDetailGet(context, {
      authenticate: async () => "user-b",
      getRepository: async () => {
        throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
      },
    });

    assert.equal(response.status, 404);
    const body = await response.json();
    assert.deepEqual(body, {
      error: { code: "NOT_FOUND", message: "Repository not found." },
    });
    assert.equal("repository" in body, false);
  });

  it("preserves workspace membership denials from the service", async () => {
    const response = await handleRepositoryDetailGet(context, {
      authenticate: async () => "non-member",
      getRepository: async () => {
        throw new ServiceError("FORBIDDEN", 403, "You do not have access to this workspace.");
      },
    });

    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, "FORBIDDEN");
  });

  it("denies unauthenticated callers before invoking the repository service", async () => {
    let repositoryServiceCalled = false;
    const response = await handleRepositoryDetailGet(context, {
      authenticate: async () => {
        throw new ServiceError("UNAUTHORIZED", 401, "Authentication required.");
      },
      getRepository: async () => {
        repositoryServiceCalled = true;
        return { id: "repository-a" };
      },
    });

    assert.equal(response.status, 401);
    assert.equal(repositoryServiceCalled, false);
  });
});
