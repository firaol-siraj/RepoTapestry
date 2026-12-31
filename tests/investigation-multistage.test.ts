import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  modelInvestigationOutputSchema,
  runInvestigationPipeline,
  verifyModelOutput,
} from "../src/lib/services/investigation-pipeline-service";

const originalFetch = globalThis.fetch;
const envKeys = ["AI_PROVIDER", "AI_MODEL", "OLLAMA_BASE_URL", "OLLAMA_CONTEXT_TOKENS", "OLLAMA_INVESTIGATION_OUTPUT_TOKENS", "AI_MAX_OUTPUT_TOKENS"] as const;
const originalEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of envKeys) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

function configureOllama() {
  process.env.AI_PROVIDER = "ollama";
  process.env.AI_MODEL = "qwen2.5-coder:3b";
  process.env.OLLAMA_BASE_URL = "http://127.0.0.1:11434";
  process.env.OLLAMA_CONTEXT_TOKENS = "4096";
  process.env.OLLAMA_INVESTIGATION_OUTPUT_TOKENS = "1024";
  process.env.AI_MAX_OUTPUT_TOKENS = "4096";
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function createPipelineFixture(files: Array<{ filePath: string; content: string }>, options?: {
  nodes?: Array<{ id: string; name: string; qualifiedName: string; kind: string; filePath: string; startLine: number; endLine: number }>;
  edges?: Array<{ id: string; sourceNodeId: string; targetNodeId: string; type: string; metadata: Record<string, unknown> }>;
  scope?: string | null;
}) {
  const sha = "a".repeat(40);
  const nodes = options?.nodes ?? [];
  const edges = options?.edges ?? [];
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const result: {
    status?: string;
    stage?: string;
    errorMessage?: string | null;
    shortAnswer?: unknown;
    steps: unknown[];
    citations: unknown[];
    markers: unknown[];
  } = { steps: [], citations: [], markers: [] };

  const matchesClause = (
    item: { filePath: string; name?: string; content?: string },
    clause: Record<string, unknown>,
  ): boolean => {
    if (Array.isArray(clause.AND)) {
      return (clause.AND as Array<Record<string, unknown>>).every((sub) => matchesClause(item, sub));
    }
    if (Array.isArray(clause.OR)) {
      return (clause.OR as Array<Record<string, unknown>>).some((sub) => matchesClause(item, sub));
    }
    if (typeof clause.filePath === "string") return item.filePath === clause.filePath;
    if (clause.filePath && typeof clause.filePath === "object") {
      const fp = clause.filePath as { startsWith?: string; contains?: string; in?: string[] };
      if (fp.startsWith !== undefined && !item.filePath.startsWith(fp.startsWith)) return false;
      if (fp.contains !== undefined && !item.filePath.toLowerCase().includes(fp.contains.toLowerCase())) return false;
      if (fp.in !== undefined && !fp.in.includes(item.filePath)) return false;
    }
    if (clause.name && typeof clause.name === "object") {
      const nm = clause.name as { contains?: string; in?: string[] };
      if (nm.contains !== undefined && !(item.name ?? "").toLowerCase().includes(nm.contains.toLowerCase())) return false;
      if (nm.in !== undefined && !nm.in.includes(item.name ?? "")) return false;
    }
    if (clause.content && typeof clause.content === "object") {
      const ct = clause.content as { contains?: string };
      if (ct.contains !== undefined && !(item.content ?? "").toLowerCase().includes(ct.contains.toLowerCase())) return false;
    }
    return true;
  };

  const db = {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
    investigation: {
      findUnique: async () => ({
        repositoryId: "repo-1",
        workspaceId: "ws-1",
        revisionId: "rev-1",
        commitSha: sha,
        status: "QUEUED",
        parentId: null,
      }),
      findFirst: async () => null,
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        if (typeof data.status === "string") result.status = data.status;
        if (typeof data.stage === "string") result.stage = data.stage;
        if ("errorMessage" in data) result.errorMessage = data.errorMessage as string | null;
        if ("shortAnswer" in data) result.shortAnswer = data.shortAnswer;
        return { count: 1 };
      },
    },
    repository: {
      findUnique: async () => ({
        aiExcluded: false,
        currentRevisionId: "rev-1",
        contentCommitSha: sha,
        currentRevision: { commitSha: sha },
        exclusionPatternsOverride: null,
        workspace: { exclusionPatterns: "", skipBuiltIns: true },
      }),
    },
    graphSnapshot: { findUnique: async () => null },
    graphNode: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => nodes.filter((node) => {
        const kindFilter = where.kind as { notIn?: string[] } | undefined;
        if (kindFilter?.notIn?.includes(node.kind)) return false;
        return matchesClause(node, where);
      }),
    },
    graphEdge: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        const srcFilter = where.sourceNodeId as { in?: string[] } | undefined;
        return edges
          .filter((e) => !srcFilter?.in || srcFilter.in.includes(e.sourceNodeId))
          .map((e) => ({
            ...e,
            sourceNode: nodeById.get(e.sourceNodeId)!,
            targetNode: nodeById.get(e.targetNodeId)!,
          }))
          .filter((e) => e.sourceNode && e.targetNode);
      },
    },
    repositoryFile: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => files
        .map((f) => ({ ...f, commitSha: sha, byteSize: Buffer.byteLength(f.content) }))
        .filter((f) => {
          if (where.commitSha && f.commitSha !== where.commitSha) return false;
          return matchesClause(f, where);
        }),
    },
    investigationStep: {
      deleteMany: async () => ({ count: 0 }),
      createMany: async ({ data }: { data: unknown[] }) => { result.steps = data; },
    },
    investigationCitation: {
      deleteMany: async () => ({ count: 0 }),
      createMany: async ({ data }: { data: unknown[] }) => { result.citations = data; },
    },
    investigationMarker: {
      deleteMany: async () => ({ count: 0 }),
      createMany: async ({ data }: { data: unknown[] }) => { result.markers = data; },
    },
  };

  return { sha, db, result };
}

describe("Phase 3: multi-stage investigation pipeline", () => {
  it("routes simple location questions through the lightweight 1-call path", async () => {
    configureOllama();
    const { db, result, sha } = createPipelineFixture([
      { filePath: "src/lib/auth.ts", content: "export function initAuth() {\n  return configureAuth();\n}" },
    ]);
    let chatCalls = 0;
    globalThis.fetch = (async (url, init) => {
      if (String(url).endsWith("/api/show")) {
        return json({ model_info: { "general.architecture": "qwen2", "qwen2.context_length": 4096 } });
      }
      chatCalls += 1;
      const body = JSON.parse(String(init?.body)) as { options: { num_predict: number } };
      assert.equal(body.options.num_predict, 1024);
      return json({
        message: {
          content: JSON.stringify({
            shortAnswer: [{ text: "initAuth initializes authentication by calling configureAuth in src/lib/auth.ts.", citationIndex: 1, claim: { kind: "source" } }],
            steps: [],
            citations: [{ index: 1, filePath: "src/lib/auth.ts", startLine: 1, endLine: 3 }],
          }),
        },
        prompt_eval_count: 100,
        eval_count: 40,
      });
    }) as typeof fetch;

    await runInvestigationPipeline("inv-simple", "repo-1", "Which file initializes authentication?", null, { db: db as never });
    assert.equal(chatCalls, 1);
    assert.equal(result.status, "ANSWERED");
    assert.equal((result.citations[0] as { commitSha: string }).commitSha, sha);
  });

  it("runs bounded multi-stage extraction, gap resolution, and natural-language synthesis for workflow questions", async () => {
    configureOllama();
    const { db, result, sha } = createPipelineFixture([
      {
        filePath: "src/app/api/login/route.ts",
        content: [
          "import { authenticateUser } from '@/lib/auth';",
          "export async function POST(req: Request) {",
          "  const body = await req.json();",
          "  return authenticateUser(body.email);",
          "}",
        ].join("\n"),
      },
      {
        filePath: "src/lib/store.ts",
        content: [
          "export async function createAccountSession(accountId: string) {",
          "  return prisma.session.create({ data: { accountId } });",
          "}",
        ].join("\n"),
      },
    ]);

    const chatCalls: Array<{ numPredict: number; user: string }> = [];
    globalThis.fetch = (async (url, init) => {
      if (String(url).endsWith("/api/show")) {
        return json({ model_info: { "general.architecture": "qwen2", "qwen2.context_length": 4096 } });
      }
      const body = JSON.parse(String(init?.body)) as { options: { num_predict: number }; messages: Array<{ content: string }> };
      const userPrompt = body.messages[1]!.content;
      chatCalls.push({ numPredict: body.options.num_predict, user: userPrompt });

      // Stage 1 extraction (initial route window -> discovers createAccountSession lead)
      if (chatCalls.length === 1) {
        assert.equal(body.options.num_predict, 512);
        return json({
          message: {
            content: JSON.stringify({
              findings: [{
                summary: "POST parses the login request JSON and delegates credential verification to authenticateUser.",
                roleInFlow: "API entry point",
                citationIndex: 1,
                symbol: "POST",
              }],
              citations: [{ index: 1, filePath: "src/app/api/login/route.ts", startLine: 2, endLine: 5, symbol: "POST" }],
              unresolvedLeads: [{ target: "createAccountSession", reason: "session persistence after auth" }],
              inferred: [],
            }),
          },
          prompt_eval_count: 150,
          eval_count: 60,
        });
      }

      // Stage 2 extraction (targeted retrieval of createAccountSession)
      if (chatCalls.length === 2) {
        assert.equal(body.options.num_predict, 512);
        assert.match(userPrompt, /VERIFIED NOTES FROM PRIOR STAGES/);
        assert.match(userPrompt, /createAccountSession/);
        return json({
          message: {
            content: JSON.stringify({
              findings: [{
                summary: "createAccountSession persists a new session record in the database via prisma.session.create.",
                roleInFlow: "Database persistence",
                citationIndex: 1,
                symbol: "createAccountSession",
              }],
              citations: [{ index: 1, filePath: "src/lib/store.ts", startLine: 1, endLine: 3, symbol: "createAccountSession" }],
              unresolvedLeads: [],
              inferred: [],
            }),
          },
          prompt_eval_count: 180,
          eval_count: 55,
        });
      }

      // Stage 5 synthesis
      assert.equal(body.options.num_predict, 1024);
      assert.match(userPrompt, /\[1\] src\/app\/api\/login\/route\.ts/);
      assert.match(userPrompt, /\[2\] src\/lib\/store\.ts/);
      return json({
        message: {
          content: JSON.stringify({
            shortAnswer: [
              {
                text: "The POST handler in src/app/api/login/route.ts parses the incoming login request and delegates authentication to authenticateUser.",
                citationIndex: 1,
                claim: { kind: "source" },
              },
              {
                text: "Once authenticated, createAccountSession in src/lib/store.ts persists the account session using prisma.session.create.",
                citationIndex: 2,
                claim: { kind: "source" },
              },
            ],
            steps: [
              {
                phase: "API entry",
                heading: "Handle login POST request",
                description: "POST reads the JSON payload and invokes authenticateUser.",
                citationIndices: [1],
                claim: { kind: "source" },
              },
              {
                phase: "Database",
                heading: "Persist session in database",
                description: "createAccountSession calls prisma.session.create with accountId.",
                citationIndices: [2],
                claim: { kind: "source" },
              },
            ],
            citations: [],
          }),
        },
        prompt_eval_count: 200,
        eval_count: 90,
      });
    }) as typeof fetch;

    await runInvestigationPipeline(
      "inv-workflow",
      "repo-1",
      "Trace what happens when a user signs in from the login route.",
      null,
      { db: db as never },
    );

    assert.equal(chatCalls.length, 3);
    assert.equal(result.status, "ANSWERED");
    const answers = result.shortAnswer as Array<{ text: string; citationIndex: number }>;
    assert.equal(answers.length, 2);
    assert.doesNotMatch(answers[0]!.text, /indexed source contains/);
    assert.doesNotMatch(answers[1]!.text, /indexed source contains/);
    assert.equal(result.steps.length, 2);
    assert.equal(result.citations.length, 2);
    assert.equal((result.citations[0] as { commitSha: string }).commitSha, sha);
    assert.equal((result.citations[1] as { commitSha: string }).commitSha, sha);
  });

  it("enforces bounded stage limit even when model keeps emitting unresolved leads", async () => {
    configureOllama();
    const { db, result } = createPipelineFixture([
      { filePath: "src/a.ts", content: "export function stepA() { return stepB(); }" },
      { filePath: "src/b.ts", content: "export function stepB() { return stepC(); }" },
      { filePath: "src/c.ts", content: "export function stepC() { return stepD(); }" },
      { filePath: "src/d.ts", content: "export function stepD() { return 1; }" },
    ]);

    let extractionCalls = 0;
    let synthesisCalled = false;
    globalThis.fetch = (async (url, init) => {
      if (String(url).endsWith("/api/show")) {
        return json({ model_info: { "general.architecture": "qwen2", "qwen2.context_length": 4096 } });
      }
      const body = JSON.parse(String(init?.body)) as { options: { num_predict: number } };
      if (body.options.num_predict === 512) {
        extractionCalls += 1;
        const targets = ["stepB", "stepC", "stepD", "stepE"];
        const fileMap = ["src/a.ts", "src/b.ts", "src/c.ts"];
        return json({
          message: {
            content: JSON.stringify({
              findings: [{ summary: `Observed ${fileMap[extractionCalls - 1]} execution.`, roleInFlow: "step", citationIndex: 1 }],
              citations: [{ index: 1, filePath: fileMap[extractionCalls - 1], startLine: 1, endLine: 1 }],
              unresolvedLeads: [{ target: targets[extractionCalls - 1], reason: "next hop" }],
            }),
          },
        });
      }
      synthesisCalled = true;
      return json({
        message: {
          content: JSON.stringify({
            shortAnswer: [{ text: "stepA delegates through stepB and stepC in sequence.", citationIndex: 1, claim: { kind: "source" } }],
            steps: [],
            citations: [],
          }),
        },
      });
    }) as typeof fetch;

    await runInvestigationPipeline("inv-bounded", "repo-1", "Trace the workflow from stepA to stepD.", null, { db: db as never });
    assert.ok(extractionCalls <= 3, `Expected at most 3 extraction stages, got ${extractionCalls}`);
    assert.equal(synthesisCalled, true);
    assert.equal(result.status, "ANSWERED");
  });

  it("reports insufficient evidence without synthesizing when extraction citations fail verification", async () => {
    configureOllama();
    const { db, result } = createPipelineFixture([
      { filePath: "src/app/api/orders/route.ts", content: "export async function POST() { return Response.json({ order: true }); }" },
    ]);
    let chatCalls = 0;
    globalThis.fetch = (async (url) => {
      if (String(url).endsWith("/api/show")) {
        return json({ model_info: { "general.architecture": "qwen2", "qwen2.context_length": 4096 } });
      }
      chatCalls += 1;
      // Model cites a non-existent file
      return json({
        message: {
          content: JSON.stringify({
            findings: [{ summary: "Orders are saved in fake.ts.", roleInFlow: "db", citationIndex: 1 }],
            citations: [{ index: 1, filePath: "src/fake.ts", startLine: 1, endLine: 1 }],
            unresolvedLeads: [],
          }),
        },
      });
    }) as typeof fetch;

    await runInvestigationPipeline("inv-unverified", "repo-1", "Trace how orders are created and saved.", null, { db: db as never });
    assert.equal(chatCalls, 1);
    assert.equal(result.status, "ANSWERED");
    assert.deepEqual(result.shortAnswer, []);
    assert.ok((result.markers as Array<{ kind: string }>).some((m) => m.kind === "not_found"));
  });

  it("fails explicitly on Ollama truncation during multi-stage extraction without marking ANSWERED", async () => {
    configureOllama();
    const { db, result } = createPipelineFixture([
      { filePath: "src/app/api/orders/route.ts", content: "export async function POST() { return Response.json({ order: true }); }" },
    ]);
    globalThis.fetch = (async (url) => {
      if (String(url).endsWith("/api/show")) {
        return json({ model_info: { "general.architecture": "qwen2", "qwen2.context_length": 4096 } });
      }
      return json({ done_reason: "length", message: { content: '{"findings":[' } });
    }) as typeof fetch;

    await runInvestigationPipeline("inv-truncated", "repo-1", "Trace how orders are processed end to end.", null, { db: db as never });
    assert.equal(result.status, "FAILED");
    assert.match(result.errorMessage ?? "", /truncated/i);
  });

  it("preserves grounded natural-language explanations >260 chars and grounded RELATIONSHIP prose", () => {
    const files = new Map([
      ["src/app/api/login/route.ts", {
        commitSha: "sha-1",
        lines: [
          "export async function POST(req: Request) {",
          "  return authenticateUser(req);",
          "}",
        ],
        ranges: [{ start: 1, end: 3 }],
      }],
    ]);
    const longProse = "The POST route handler receives the incoming login Request object and immediately delegates credential validation to authenticateUser, ensuring request parsing and authentication remain cleanly separated across layers while returning the authentication response directly to the caller.";
    assert.ok(longProse.length > 260 && longProse.length < 600);

    const output = modelInvestigationOutputSchema.parse({
      shortAnswer: [
        {
          text: longProse,
          citationIndex: 1,
          claim: { kind: "source", quote: "return authenticateUser(req);" },
        },
        {
          text: "POST calls authenticateUser to verify user credentials before establishing a session.",
          citationIndex: 2,
          claim: { kind: "relationship" },
        },
      ],
      steps: [],
      citations: [
        { index: 1, filePath: "src/app/api/login/route.ts", startLine: 1, endLine: 3, symbol: "POST" },
        {
          index: 2,
          filePath: "src/app/api/login/route.ts",
          startLine: 2,
          endLine: 2,
          quote: "return authenticateUser(req);",
          edge: { source: "POST", target: "authenticateUser", type: "CALLS" },
        },
      ],
    });

    const verified = verifyModelOutput(output, files, ["login"], new Set([2]), "Trace how login works.");
    assert.equal(verified.shortAnswer.length, 2);
    assert.ok(verified.shortAnswer[0]!.text.startsWith("The POST route handler receives"));
    assert.ok(verified.shortAnswer[1]!.text.startsWith("POST calls authenticateUser"));
  });

  it("retries Stage 5 synthesis at most once on recoverable citation verification failure and recovers", async () => {
    configureOllama();
    const { db, result } = createPipelineFixture([
      {
        filePath: "src/app/api/orders/route.ts",
        content: "export async function POST(req: Request) {\n  return createOrder(req);\n}",
      },
    ]);

    let synthesisCalls = 0;
    let sawCorrection = false;
    globalThis.fetch = (async (url, init) => {
      if (String(url).endsWith("/api/show")) {
        return json({ model_info: { "general.architecture": "qwen2", "qwen2.context_length": 4096 } });
      }
      const body = JSON.parse(String(init?.body)) as { options: { num_predict: number }; messages: Array<{ content: string }> };
      if (body.options.num_predict === 512) {
        return json({
          message: {
            content: JSON.stringify({
              findings: [{ summary: "POST delegates order creation to createOrder.", roleInFlow: "API", citationIndex: 1, symbol: "POST" }],
              citations: [{ index: 1, filePath: "src/app/api/orders/route.ts", startLine: 1, endLine: 3, symbol: "POST" }],
              unresolvedLeads: [],
            }),
          },
        });
      }
      synthesisCalls += 1;
      const userPrompt = body.messages[1]!.content;
      if (synthesisCalls === 1) {
        return json({
          message: {
            content: JSON.stringify({
              shortAnswer: [{ text: "POST handles order creation by calling createOrder.", citationIndex: 99, claim: { kind: "source" } }],
              steps: [],
              citations: [],
            }),
          },
        });
      }
      sawCorrection = /CORRECTION: Previous synthesis failed citation verification \(unresolved-citation-index\)/.test(userPrompt);
      return json({
        message: {
          content: JSON.stringify({
            shortAnswer: [{ text: "POST in src/app/api/orders/route.ts handles order creation by calling createOrder.", citationIndex: 1, claim: { kind: "source" } }],
            steps: [],
            citations: [],
          }),
        },
      });
    }) as typeof fetch;

    await runInvestigationPipeline("inv-retry-synth", "repo-1", "Trace how orders are processed.", null, { db: db as never });
    assert.equal(synthesisCalls, 2);
    assert.equal(sawCorrection, true);
    assert.equal(result.status, "ANSWERED");
    assert.equal((result.shortAnswer as unknown[]).length, 1);
  });

  it("stops after one Stage 5 verification retry and keeps honest not_found when retry also fails verification", async () => {
    configureOllama();
    const { db, result } = createPipelineFixture([
      {
        filePath: "src/app/api/orders/route.ts",
        content: "export async function POST(req: Request) {\n  return createOrder(req);\n}",
      },
    ]);

    let synthesisCalls = 0;
    globalThis.fetch = (async (url, init) => {
      if (String(url).endsWith("/api/show")) {
        return json({ model_info: { "general.architecture": "qwen2", "qwen2.context_length": 4096 } });
      }
      const body = JSON.parse(String(init?.body)) as { options: { num_predict: number } };
      if (body.options.num_predict === 512) {
        return json({
          message: {
            content: JSON.stringify({
              findings: [{ summary: "POST delegates order creation to createOrder.", roleInFlow: "API", citationIndex: 1, symbol: "POST" }],
              citations: [{ index: 1, filePath: "src/app/api/orders/route.ts", startLine: 1, endLine: 3, symbol: "POST" }],
              unresolvedLeads: [],
            }),
          },
        });
      }
      synthesisCalls += 1;
      return json({
        message: {
          content: JSON.stringify({
            shortAnswer: [{ text: "POST handles order creation.", citationIndex: 99, claim: { kind: "source" } }],
            steps: [],
            citations: [],
          }),
        },
      });
    }) as typeof fetch;

    await runInvestigationPipeline("inv-retry-fail", "repo-1", "Trace how orders are processed.", null, { db: db as never });
    assert.equal(synthesisCalls, 2);
    assert.equal(result.status, "ANSWERED");
    assert.deepEqual(result.shortAnswer, []);
    assert.ok((result.markers as Array<{ kind: string }>).some((m) => m.kind === "not_found"));
  });
});
