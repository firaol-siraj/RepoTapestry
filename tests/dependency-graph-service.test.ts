import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getDependencyGraphForWorkspace,
  MAX_TRAVERSAL_DEPTH,
} from "../src/lib/graph/dependency-graph-service";
import { ServiceError } from "../src/lib/services/errors";

function createFakeGraphDb() {
  const nodes = [
    {
      id: "node_1",
      repositoryId: "repo_1",
      externalKey: "src/App.tsx",
      kind: "FILE",
      name: "App.tsx",
      qualifiedName: "src/App.tsx",
      filePath: "src/App.tsx",
      language: "typescript",
      startLine: 1,
      endLine: 20,
      signature: null,
    },
    {
      id: "node_2",
      repositoryId: "repo_1",
      externalKey: "src/App.tsx::Dashboard",
      kind: "COMPONENT",
      name: "Dashboard",
      qualifiedName: "Dashboard",
      filePath: "src/App.tsx",
      language: "typescript",
      startLine: 3,
      endLine: 18,
      signature: "function Dashboard()",
    },
    {
      id: "node_3",
      repositoryId: "repo_1",
      externalKey: "src/utils.ts::formatName",
      kind: "FUNCTION",
      name: "formatName",
      qualifiedName: "formatName",
      filePath: "src/utils.ts",
      language: "typescript",
      startLine: 1,
      endLine: 5,
      signature: "function formatName(name: string)",
    },
    {
      id: "node_4",
      repositoryId: "repo_1",
      externalKey: "unresolved::src/App.tsx::./missing",
      kind: "MODULE",
      name: "./missing",
      qualifiedName: "./missing",
      filePath: "unresolved::src/App.tsx::./missing",
      language: "external",
      startLine: null,
      endLine: null,
      signature: null,
    },
  ];

  const edges = [
    {
      id: "edge_1",
      repositoryId: "repo_1",
      sourceNodeId: "node_2",
      targetNodeId: "node_3",
      type: "CALLS",
      metadata: {
        confidence: "confirmed",
        resolutionStatus: "resolved",
        sourceFilePath: "src/App.tsx",
        sourceLine: 8,
        evidenceSites: [
          { filePath: "src/App.tsx", line: 8 },
          { filePath: "src/App.tsx", line: 12 },
        ],
      },
      targetNode: { externalKey: "src/utils.ts::formatName" },
    },
    {
      id: "edge_2",
      repositoryId: "repo_1",
      sourceNodeId: "node_1",
      targetNodeId: "node_4",
      type: "IMPORTS",
      metadata: {
        confidence: "possible",
        resolutionStatus: "unresolved",
        sourceFilePath: "src/App.tsx",
        sourceLine: 2,
      },
      targetNode: { externalKey: "unresolved::src/App.tsx::./missing" },
    },
  ];

  return {
    workspaceMember: {
      findUnique: async ({ where }: { where: { workspaceId_userId: { workspaceId: string; userId: string } } }) =>
        where.workspaceId_userId.workspaceId === "ws_1" && where.workspaceId_userId.userId === "user_1"
          ? { id: "wm_1", role: "MEMBER" }
          : null,
    },
    repository: {
      findUnique: async ({ where }: { where: { id_workspaceId: { id: string; workspaceId: string } } }) =>
        where.id_workspaceId.id === "repo_1" && where.id_workspaceId.workspaceId === "ws_1"
          ? {
              id: "repo_1",
              workspaceId: "ws_1",
              provider: "GITHUB",
              externalId: "123",
              owner: "acme",
              name: "web",
              fullName: "acme/web",
              visibility: "PUBLIC",
            }
          : null,
    },
    graphNode: {
      count: async () => nodes.length,
      findFirst: async ({ where }: { where: { id: string; repositoryId: string } }) =>
        nodes.find((n) => n.id === where.id && n.repositoryId === where.repositoryId) ?? null,
      findMany: async ({
        where,
        take,
      }: {
        where: { kind?: string; filePath?: { startsWith: string }; id?: { gt?: string; in?: string[] } };
        take?: number;
      }) => {
        let filtered = [...nodes];
        if (where.kind) filtered = filtered.filter((n) => n.kind === where.kind);
        if (where.filePath?.startsWith) {
          filtered = filtered.filter((n) => n.filePath.startsWith(where.filePath!.startsWith));
        }
        if (where.id?.gt) filtered = filtered.filter((n) => n.id > where.id!.gt!);
        if (where.id?.in) filtered = filtered.filter((n) => where.id!.in!.includes(n.id));
        return take ? filtered.slice(0, take) : filtered;
      },
    },
    graphEdge: {
      count: async () => edges.length,
      findMany: async ({
        where,
      }: {
        where: {
          type?: string;
          sourceNodeId?: { in: string[] };
          targetNodeId?: { in: string[] };
          OR?: Array<{ sourceNodeId?: { in: string[] }; targetNodeId?: { in: string[] } }>;
        };
      }) => {
        return edges.filter((e) => {
          if (where.type && e.type !== where.type) return false;
          if (where.sourceNodeId?.in && !where.sourceNodeId.in.includes(e.sourceNodeId)) return false;
          if (where.targetNodeId?.in && !where.targetNodeId.in.includes(e.targetNodeId)) return false;
          if (where.OR) {
            const matched = where.OR.some(
              (clause) =>
                (clause.sourceNodeId?.in && clause.sourceNodeId.in.includes(e.sourceNodeId)) ||
                (clause.targetNodeId?.in && clause.targetNodeId.in.includes(e.targetNodeId)),
            );
            if (!matched) return false;
          }
          return true;
        });
      },
    },
  };
}

const allowAccessDeps = {
  skipCache: true,
  getAccessToken: async () => "token",
  githubClient: {
    listAccessibleRepositories: async () => {
      throw new Error("unused");
    },
    getRepositoryByFullName: async () => {
      throw new Error("unused");
    },
    getRepositoryById: async () => ({
      externalId: "123",
      owner: "acme",
      name: "web",
      fullName: "acme/web",
      description: null,
      visibility: "PUBLIC" as const,
      defaultBranch: "main",
      url: "https://github.com/acme/web",
    }),
  },
};

describe("dependency-graph-service", () => {
  it("supports node/edge/confidence/resolutionStatus filters and cursor pagination", async () => {
    const db = createFakeGraphDb();

    const page1 = await getDependencyGraphForWorkspace(
      "user_1",
      "ws_1",
      "repo_1",
      { limit: 2 },
      { db: db as never, ...allowAccessDeps },
    );
    assert.equal(page1.nodes.length, 2);
    assert.equal(page1.nextCursor, "node_2");
    assert.equal(page1.summary.totalNodes, 4);
    assert.equal(page1.summary.totalEdges, 2);

    const components = await getDependencyGraphForWorkspace(
      "user_1",
      "ws_1",
      "repo_1",
      { kind: "COMPONENT" },
      { db: db as never, ...allowAccessDeps },
    );
    assert.equal(components.nodes.length, 1);
    assert.equal(components.nodes[0]?.name, "Dashboard");

    const unresolved = await getDependencyGraphForWorkspace(
      "user_1",
      "ws_1",
      "repo_1",
      { confidence: "possible", resolutionStatus: "unresolved" },
      { db: db as never, ...allowAccessDeps },
    );
    assert.equal(unresolved.edges.length, 1);
    assert.equal(unresolved.edges[0]?.id, "edge_2");
  });

  it("supports focusNodeId neighborhood traversal with direction and depth bounds", async () => {
    const db = createFakeGraphDb();

    const outgoing = await getDependencyGraphForWorkspace(
      "user_1",
      "ws_1",
      "repo_1",
      { focusNodeId: "node_2", direction: "outgoing", depth: 1 },
      { db: db as never, ...allowAccessDeps },
    );
    assert.deepEqual(
      outgoing.nodes.map((n) => n.id).sort(),
      ["node_2", "node_3"],
    );
    assert.equal(outgoing.edges[0]?.evidenceSites.length, 2);

    await assert.rejects(
      () =>
        getDependencyGraphForWorkspace(
          "user_1",
          "ws_1",
          "repo_1",
          { depth: MAX_TRAVERSAL_DEPTH + 1 },
          { db: db as never, ...allowAccessDeps },
        ),
    );
  });

  it("returns 404 for cross-workspace or non-member access", async () => {
    const db = createFakeGraphDb();
    await assert.rejects(
      () =>
        getDependencyGraphForWorkspace(
          "outsider",
          "ws_1",
          "repo_1",
          {},
          { db: db as never, ...allowAccessDeps },
        ),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 404,
    );
    await assert.rejects(
      () =>
        getDependencyGraphForWorkspace(
          "user_1",
          "ws_other",
          "repo_1",
          {},
          { db: db as never, ...allowAccessDeps },
        ),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 404,
    );
  });

  it("normalizes legacy verified confidence to possible on unresolved edges without modifying snapshots", async () => {
    const db = createFakeGraphDb();
    const res = await getDependencyGraphForWorkspace(
      "user_1",
      "ws_1",
      "repo_1",
      {},
      {
        db: {
          ...db,
          graphEdge: {
            ...db.graphEdge,
            findMany: async () => [
              {
                id: "edge_legacy_resolved",
                repositoryId: "repo_1",
                sourceNodeId: "node_2",
                targetNodeId: "node_3",
                type: "CALLS",
                metadata: {
                  confidence: "verified",
                  resolutionStatus: "resolved",
                  sourceFilePath: "src/App.tsx",
                  sourceLine: 8,
                },
                targetNode: { externalKey: "src/utils.ts::formatName" },
              },
              {
                id: "edge_legacy_unresolved",
                repositoryId: "repo_1",
                sourceNodeId: "node_1",
                targetNodeId: "node_4",
                type: "IMPORTS",
                metadata: {
                  confidence: "verified",
                  resolutionStatus: "unresolved",
                  sourceFilePath: "src/App.tsx",
                  sourceLine: 2,
                },
                targetNode: { externalKey: "unresolved::src/App.tsx::./missing" },
              },
            ],
          },
        } as never,
        ...allowAccessDeps,
      },
    );

    const resolved = res.edges.find((e) => e.id === "edge_legacy_resolved");
    const unresolved = res.edges.find((e) => e.id === "edge_legacy_unresolved");
    assert.equal(resolved?.confidence, "confirmed");
    assert.equal(unresolved?.confidence, "possible");
  });

  it("sets truncated=true in focus traversal when >400 edges exist even if filtered out, and false at exactly 400", async () => {
    const db = createFakeGraphDb();
    const makeEdges = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `edge_${idx}`,
        repositoryId: "repo_1",
        sourceNodeId: "node_2",
        targetNodeId: "node_3",
        type: "CALLS",
        metadata: {
          confidence: "possible",
          resolutionStatus: "resolved",
          sourceFilePath: "src/App.tsx",
          sourceLine: idx + 1,
        },
        targetNode: { externalKey: "src/utils.ts::formatName" },
      }));

    const overLimitDb = {
      ...db,
      graphEdge: {
        ...db.graphEdge,
        findMany: async () => makeEdges(401),
      },
    };
    const truncatedRes = await getDependencyGraphForWorkspace(
      "user_1",
      "ws_1",
      "repo_1",
      { focusNodeId: "node_2", direction: "outgoing", depth: 1, confidence: "confirmed" },
      { db: overLimitDb as never, ...allowAccessDeps },
    );
    assert.equal(truncatedRes.edges.length, 0);
    assert.equal(truncatedRes.summary.truncated, true);

    const exactLimitDb = {
      ...db,
      graphEdge: {
        ...db.graphEdge,
        findMany: async () => makeEdges(400),
      },
    };
    const exactRes = await getDependencyGraphForWorkspace(
      "user_1",
      "ws_1",
      "repo_1",
      { focusNodeId: "node_2", direction: "outgoing", depth: 1, confidence: "confirmed" },
      { db: exactLimitDb as never, ...allowAccessDeps },
    );
    assert.equal(exactRes.edges.length, 0);
    assert.equal(exactRes.summary.truncated, false);
  });

  it("falls back to sourceFilePath and sourceLine when evidenceSites is an empty array", async () => {
    const db = createFakeGraphDb();
    const res = await getDependencyGraphForWorkspace(
      "user_1",
      "ws_1",
      "repo_1",
      {},
      {
        db: {
          ...db,
          graphEdge: {
            ...db.graphEdge,
            findMany: async () => [
              {
                id: "edge_empty_sites",
                repositoryId: "repo_1",
                sourceNodeId: "node_2",
                targetNodeId: "node_3",
                type: "CALLS",
                metadata: {
                  confidence: "confirmed",
                  resolutionStatus: "resolved",
                  sourceFilePath: "src/App.tsx",
                  sourceLine: 42,
                  evidenceSites: [],
                },
                targetNode: { externalKey: "src/utils.ts::formatName" },
              },
            ],
          },
        } as never,
        ...allowAccessDeps,
      },
    );

    const edge = res.edges.find((e) => e.id === "edge_empty_sites");
    assert.ok(edge);
    assert.deepEqual(edge.evidenceSites, [
      {
        filePath: "src/App.tsx",
        line: 42,
        confidence: "confirmed",
        resolutionStatus: "resolved",
      },
    ]);
  });

  it("sets truncated=false at exact MAX_TRAVERSAL_NODES when no unvisited nodes remain, and true when unvisited nodes remain", async () => {
    const baseDb = createFakeGraphDb();
    // 200 nodes total: focus node ("n_0") + 199 neighbors ("n_1".."n_199"), plus an optional 201st node ("n_200")
    const makeNodes = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `n_${idx}`,
        repositoryId: "repo_1",
        externalKey: `src/f${idx}.ts`,
        kind: "FILE",
        name: `f${idx}.ts`,
        qualifiedName: `src/f${idx}.ts`,
        filePath: `src/f${idx}.ts`,
        language: "typescript",
        startLine: 1,
        endLine: 10,
        signature: null,
      }));

    const buildDbForNodes = (nodesList: ReturnType<typeof makeNodes>, includeExtraHopEdge: boolean) => {
      const hop1Edges = Array.from({ length: 199 }, (_, idx) => ({
        id: `e_hop1_${idx + 1}`,
        repositoryId: "repo_1",
        sourceNodeId: "n_0",
        targetNodeId: `n_${idx + 1}`,
        type: "IMPORTS",
        metadata: {
          confidence: "confirmed",
          resolutionStatus: "resolved",
          sourceFilePath: "src/f0.ts",
          sourceLine: idx + 1,
        },
        targetNode: { externalKey: `src/f${idx + 1}.ts` },
      }));
      const allEdges = includeExtraHopEdge
        ? [
            ...hop1Edges,
            {
              id: "e_hop2_extra",
              repositoryId: "repo_1",
              sourceNodeId: "n_1",
              targetNodeId: "n_200",
              type: "IMPORTS",
              metadata: {
                confidence: "confirmed",
                resolutionStatus: "resolved",
                sourceFilePath: "src/f1.ts",
                sourceLine: 1,
              },
              targetNode: { externalKey: "src/f200.ts" },
            },
          ]
        : hop1Edges;

      return {
        ...baseDb,
        graphNode: {
          count: async () => nodesList.length,
          findFirst: async ({ where }: { where: { id: string } }) =>
            nodesList.find((n) => n.id === where.id) ?? null,
          findMany: async ({ where }: { where: { id?: { in?: string[] } } }) =>
            where.id?.in ? nodesList.filter((n) => where.id!.in!.includes(n.id)) : nodesList,
        },
        graphEdge: {
          count: async () => allEdges.length,
          findMany: async ({ where }: { where: { sourceNodeId?: { in: string[] } } }) =>
            where.sourceNodeId?.in
              ? allEdges.filter((e) => where.sourceNodeId!.in.includes(e.sourceNodeId))
              : allEdges,
        },
      };
    };

    // Exact 200 nodes reached at depth 2 with no additional unvisited nodes -> truncated: false
    const exact200Res = await getDependencyGraphForWorkspace(
      "user_1",
      "ws_1",
      "repo_1",
      { focusNodeId: "n_0", direction: "outgoing", depth: 2 },
      { db: buildDbForNodes(makeNodes(200), false) as never, ...allowAccessDeps },
    );
    assert.equal(exact200Res.nodes.length, 200);
    assert.equal(exact200Res.summary.truncated, false);

    // 200 nodes reached on hop 1 while an unvisited node ("n_200") remains on hop 2 -> truncated: true
    const over200Res = await getDependencyGraphForWorkspace(
      "user_1",
      "ws_1",
      "repo_1",
      { focusNodeId: "n_0", direction: "outgoing", depth: 2 },
      { db: buildDbForNodes(makeNodes(201), true) as never, ...allowAccessDeps },
    );
    assert.equal(over200Res.nodes.length, 200);
    assert.equal(over200Res.summary.truncated, true);
  });
});
