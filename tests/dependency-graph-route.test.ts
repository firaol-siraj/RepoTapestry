import assert from "node:assert/strict";
import test from "node:test";
import { getDependencyGraphForWorkspace } from "../src/lib/graph/dependency-graph-service";
import { handleDependencyGraphGet } from "../src/lib/routes/dependency-graph-handler";
import { ServiceError } from "../src/lib/services/errors";

const routeContext = {
  params: Promise.resolve({
    workspaceId: "ws_route_1",
    repositoryId: "repo_route_1",
  }),
};

test("GET dependency graph route returns 401 when unauthenticated", async () => {
  let getGraphCalled = false;
  const response = await handleDependencyGraphGet(
    new Request("http://localhost:3000/api/workspaces/ws_route_1/repositories/repo_route_1/graph"),
    routeContext,
    {
      authenticate: async () => {
        throw new ServiceError("UNAUTHORIZED", 401, "Authentication required.");
      },
      enforceRateLimit: () => {},
      getGraph: (async () => {
        getGraphCalled = true;
        throw new Error("should not run");
      }) as typeof getDependencyGraphForWorkspace,
    },
  );

  assert.equal(response.status, 401);
  assert.equal(getGraphCalled, false);
});

test("GET dependency graph route returns 429 when rate limited", async () => {
  let getGraphCalled = false;
  const response = await handleDependencyGraphGet(
    new Request("http://localhost:3000/api/workspaces/ws_route_1/repositories/repo_route_1/graph"),
    routeContext,
    {
      authenticate: async () => "user_1",
      enforceRateLimit: () => {
        throw new ServiceError("RATE_LIMITED", 429, "Too many requests.");
      },
      getGraph: (async () => {
        getGraphCalled = true;
        throw new Error("should not run");
      }) as typeof getDependencyGraphForWorkspace,
    },
  );

  assert.equal(response.status, 429);
  assert.equal(getGraphCalled, false);
});

test("GET dependency graph route returns 400 on invalid query parameters", async () => {
  const response = await handleDependencyGraphGet(
    new Request(
      "http://localhost:3000/api/workspaces/ws_route_1/repositories/repo_route_1/graph?kind=INVALID_KIND&depth=99",
    ),
    routeContext,
    {
      authenticate: async () => "user_1",
      enforceRateLimit: () => {},
      getGraph: getDependencyGraphForWorkspace,
    },
  );

  assert.equal(response.status, 400);
  const body = (await response.json()) as { error?: { code?: string } };
  assert.equal(body.error?.code, "BAD_REQUEST");
});

test("GET dependency graph route returns 404 for unauthorized or cross-workspace access", async () => {
  const response = await handleDependencyGraphGet(
    new Request("http://localhost:3000/api/workspaces/ws_route_1/repositories/repo_route_1/graph"),
    routeContext,
    {
      authenticate: async () => "user_other",
      enforceRateLimit: () => {},
      getGraph: (async () => {
        throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
      }) as typeof getDependencyGraphForWorkspace,
    },
  );

  assert.equal(response.status, 404);
});

test("GET dependency graph route returns 200 with Cache-Control: no-store and passes filters", async () => {
  let capturedArgs: unknown[] = [];
  const response = await handleDependencyGraphGet(
    new Request(
      "http://localhost:3000/api/workspaces/ws_route_1/repositories/repo_route_1/graph?kind=COMPONENT&edgeType=REFERENCES&confidence=inferred&resolutionStatus=resolved&filePath=src/App.tsx&focusNodeId=node_1&direction=both&depth=2&cursor=cur_1&limit=25",
    ),
    routeContext,
    {
      authenticate: async () => "user_1",
      enforceRateLimit: () => {},
      getGraph: (async (...args: unknown[]) => {
        capturedArgs = args;
        return {
          repositoryId: "repo_route_1",
          workspaceId: "ws_route_1",
          summary: {
            totalNodes: 1,
            totalEdges: 0,
            returnedNodes: 0,
            returnedEdges: 0,
            truncated: false,
          },
          nodes: [],
          edges: [],
          nextCursor: null,
          focus: {
            focusNodeId: "node_1",
            direction: "both",
            depth: 2,
          },
        };
      }) as unknown as typeof getDependencyGraphForWorkspace,
    },
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(capturedArgs, [
    "user_1",
    "ws_route_1",
    "repo_route_1",
    {
      kind: "COMPONENT",
      edgeType: "REFERENCES",
      confidence: "inferred",
      resolutionStatus: "resolved",
      filePath: "src/App.tsx",
      focusNodeId: "node_1",
      direction: "both",
      depth: "2",
      cursor: "cur_1",
      limit: "25",
    },
  ]);
});
