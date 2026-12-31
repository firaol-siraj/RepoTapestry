import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { runInvestigationPipeline } from "../src/lib/services/investigation-pipeline-service";

const keys = ["AI_PROVIDER", "AI_MODEL", "AI_TIMEOUT_MS", "AI_MAX_OUTPUT_TOKENS", "OLLAMA_CONTEXT_TOKENS", "OLLAMA_INVESTIGATION_OUTPUT_TOKENS", "OLLAMA_BASE_URL"];
const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

function setup() {
  for (const key of keys) delete process.env[key];
  process.env.AI_PROVIDER = "ollama";
  process.env.AI_MODEL = "qwen2.5-coder:3b";
  process.env.AI_TIMEOUT_MS = "1000";
}
function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}
function fixture(content = "export function createInvoice() {\n  return saveInvoice();\n}") {
  let status = "QUEUED";
  let errorMessage: string | null = null;
  let answer: unknown;
  let markers: unknown[] = [];
  let citations: unknown[] = [];
  const sha = "a".repeat(40);
  const db = {
    investigation: {
      findUnique: async () => ({ repositoryId: "repo", workspaceId: "ws", revisionId: "rev", commitSha: sha, status, parentId: null }),
      updateMany: async ({ where, data }: { where: { status: string | { in: string[] } }; data: { status: string; errorMessage?: string; shortAnswer?: unknown } }) => {
        const matches = typeof where.status === "string" ? where.status === status : where.status.in.includes(status);
        if (!matches) return { count: 0 };
        status = data.status;
        if (data.errorMessage) errorMessage = data.errorMessage;
        if (data.shortAnswer) answer = data.shortAnswer;
        return { count: 1 };
      },
    },
    repository: { findUnique: async () => ({
      aiExcluded: false, currentRevisionId: "rev", contentCommitSha: sha,
      currentRevision: { commitSha: sha }, workspace: { exclusionPatterns: "", skipBuiltIns: true },
    }) },
    graphNode: { findMany: async () => [] },
    repositoryFile: { findMany: async () => [{ filePath: "src/invoice.ts", commitSha: sha, content, byteSize: Buffer.byteLength(content) }] },
    investigationStep: { deleteMany: async () => {}, createMany: async () => {} },
    investigationCitation: { deleteMany: async () => {}, createMany: async ({ data }: { data: unknown[] }) => { citations = data; } },
    investigationMarker: { deleteMany: async () => {}, createMany: async ({ data }: { data: unknown[] }) => { markers = data; } },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  return { db, sha, get result() { return { status, errorMessage, answer, markers, citations }; },
    cancel: () => { status = "CANCELLED"; } };
}

function mockOllama(chat: (init: RequestInit) => Response | Promise<Response>) {
  globalThis.fetch = (async (url, init) => {
    if (String(url).endsWith("/api/show")) return json({
      model_info: { "general.architecture": "qwen2", "qwen2.context_length": 32768 },
    });
    if (String(url).endsWith("/api/chat")) return chat(init!);
    throw new Error("Unexpected request");
  }) as typeof fetch;
}

describe("Ollama investigation workflow", () => {
  it("persists separate diagnostics for budget and relevance exclusions", async () => {
    setup();
    const f = fixture();
    const long = ["export const invoice = 1;", `// ${"x".repeat(1800)}`, ...Array<string>(22).fill("// other")].join("\n");
    const sources = [
      { filePath: "src/invoice.ts", content: "export function createInvoice() { return saveInvoice(); }" },
      { filePath: "src/long.ts", content: long },
    ];
    f.db.repositoryFile.findMany = async () => sources.map((source) => ({ ...source, commitSha: f.sha,
      byteSize: Buffer.byteLength(source.content) }));
    mockOllama(() => json({ message: { content: JSON.stringify({
      shortAnswer: [{ text: "Delegates.", citationIndex: 1, claim: { kind: "source" } }], steps: [],
      citations: [{ index: 1, filePath: "src/invoice.ts", startLine: 1, endLine: 1, quote: "return saveInvoice();" }],
    }) } }));
    await runInvestigationPipeline("inv", "repo", "Where is invoice saved?", null, { db: f.db as never });
    assert.equal(f.result.status, "ANSWERED");
    assert.equal((f.result.answer as unknown[]).length, 1);
    const markers = f.result.markers as Array<{ title: string; body: string }>;
    assert.match(markers.find((m) => m.title === "Context budget limited")?.body ?? "", /^1 of /);
    assert.match(markers.find((m) => m.title === "Low-relevance chunks omitted")?.body ?? "", /^1 of /);
  });

  it("generates and verifies against the selected revision", async () => {
    setup();
    const f = fixture();
    mockOllama((init) => {
      const body = JSON.parse(String(init.body));
      assert.equal(body.options.num_ctx, 4096);
      assert.equal(body.options.num_predict, 1024);
      assert.match(body.messages[1].content, /2:   return saveInvoice/);
      return json({ message: { content: JSON.stringify({
        shortAnswer: [{ text: "Delegates.", citationIndex: 1, claim: { kind: "source" } }],
        steps: [], citations: [{ index: 1, filePath: "src/invoice.ts", startLine: 2, endLine: 2, quote: "return saveInvoice();" }],
      }) }, prompt_eval_count: 250, eval_count: 80 });
    });
    await runInvestigationPipeline("inv", "repo", "Where is invoice saved?", null, { db: f.db as never });
    assert.equal(f.result.status, "ANSWERED");
    assert.equal(f.result.citations.length, 1);
    assert.equal((f.result.citations[0] as { commitSha: string }).commitSha, f.sha);
    assert.equal((f.result.answer as unknown[]).length, 1);
  });

  it("fails before chat when a complete source chunk exceeds the budget", async () => {
    setup();
    const f = fixture("invoice " + "x".repeat(5000));
    let calls = 0;
    mockOllama(() => { calls++; return json({}); });
    await runInvestigationPipeline("inv", "repo", "Where is invoice saved?", null, { db: f.db as never });
    assert.equal(calls, 0);
    assert.equal(f.result.status, "FAILED");
    assert.match(f.result.errorMessage ?? "", /context cannot fit/);
  });

  it("reports HTTP 500, invalid JSON and schema failures without source contents", async () => {
    for (const [response, expected] of [
      [() => json({ error: "runner out of memory private source" }, 500), /HTTP 500.*memory/],
      [() => json({ message: { content: "broken private source" } }), /invalid structured/],
      [() => json({ message: { content: '{"shortAnswer":42}' } }), /invalid structured/],
    ] as const) {
      setup();
      const f = fixture();
      mockOllama(response);
      await runInvestigationPipeline("inv", "repo", "Where is invoice saved?", null, { db: f.db as never });
      assert.equal(f.result.status, "FAILED");
      assert.match(f.result.errorMessage ?? "", expected);
      assert.doesNotMatch(f.result.errorMessage ?? "", /private source/);
      assert.equal(f.result.citations.length, 0);
    }
  });

  it("reports timeouts and propagates cancellation to the running request", async () => {
    setup();
    process.env.AI_TIMEOUT_MS = "15";
    const f = fixture();
    mockOllama((init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));
    await runInvestigationPipeline("inv", "repo", "Where is invoice saved?", null, { db: f.db as never });
    assert.equal(f.result.status, "FAILED");
    assert.match(f.result.errorMessage ?? "", /timed out/);

    setup();
    process.env.AI_TIMEOUT_MS = "5000";
    const cancelled = fixture();
    let aborted = false;
    mockOllama((init) => new Promise((_resolve, reject) => {
      cancelled.cancel();
      init.signal?.addEventListener("abort", () => { aborted = true; reject(init.signal?.reason); }, { once: true });
    }));
    await runInvestigationPipeline("cancel", "repo", "Where is invoice saved?", null, { db: cancelled.db as never });
    assert.equal(aborted, true);
    assert.equal(cancelled.result.status, "CANCELLED");
    assert.equal(cancelled.result.citations.length, 0);
  });

  it("drops unsupported claims and handles missing evidence", async () => {
    setup();
    const f = fixture();
    mockOllama(() => json({ message: { content: JSON.stringify({
      shortAnswer: [{ text: "Invented", citationIndex: 1, claim: { kind: "source" } }],
      steps: [], citations: [{ index: 1, filePath: "src/invoice.ts", startLine: 2, endLine: 2, quote: "retryForever()" }],
    }) } }));
    await runInvestigationPipeline("inv", "repo", "Where is invoice saved?", null, { db: f.db as never });
    assert.equal(f.result.status, "ANSWERED");
    assert.deepEqual(f.result.answer, []);
    assert.ok(f.result.markers.some((m) => (m as { kind: string }).kind === "not_found"));
  });

  it("does not call the model when retrieval finds no source windows", async () => {
    setup();
    const f = fixture("unrelated text");
    globalThis.fetch = (async () => { throw new Error("Unexpected model request"); }) as typeof fetch;
    await runInvestigationPipeline("inv", "repo", "Where is invoice saved?", null, { db: f.db as never });
    assert.equal(f.result.status, "ANSWERED");
    assert.deepEqual(f.result.answer, []);
    assert.ok(f.result.markers.some((m) => (m as { kind: string }).kind === "not_found"));
  });

  it("retries at most once on invalid structured output and recovers when retry is valid", async () => {
    setup();
    const f = fixture();
    let calls = 0;
    mockOllama(() => {
      calls++;
      if (calls === 1) return json({ message: { content: '{"shortAnswer":[{"text":"Bad","citationIndex":99,"claim":{"kind":"source"}}],"steps":[],"citations":[]}' } });
      return json({ message: { content: JSON.stringify({
        shortAnswer: [{ text: "Saves invoice.", citationIndex: 1, claim: { kind: "source" } }],
        steps: [],
        citations: [{ index: 1, filePath: "src/invoice.ts", startLine: 2, endLine: 2, quote: "return saveInvoice();" }],
      }) } });
    });
    await runInvestigationPipeline("inv", "repo", "Where is invoice saved?", null, { db: f.db as never });
    assert.equal(calls, 2);
    assert.equal(f.result.status, "ANSWERED");
    assert.equal((f.result.answer as unknown[]).length, 1);
  });

  it("retries once on recoverable quote-mismatch and still rejects fabricated evidence if retry also fails", async () => {
    setup();
    const f = fixture();
    let calls = 0;
    mockOllama(() => {
      calls++;
      if (calls === 1) return json({ message: { content: JSON.stringify({
        shortAnswer: [{ text: "Wrong quote.", citationIndex: 1, claim: { kind: "source" } }],
        steps: [],
        citations: [{ index: 1, filePath: "src/invoice.ts", startLine: 2, endLine: 2, quote: "inventedCall()" }],
      }) } });
      return json({ message: { content: JSON.stringify({
        shortAnswer: [{ text: "Recovered.", citationIndex: 1, claim: { kind: "source" } }],
        steps: [],
        citations: [{ index: 1, filePath: "src/invoice.ts", startLine: 2, endLine: 2, quote: "return saveInvoice();" }],
      }) } });
    });
    await runInvestigationPipeline("inv", "repo", "Where is invoice saved?", null, { db: f.db as never });
    assert.equal(calls, 2);
    assert.equal(f.result.status, "ANSWERED");
    assert.equal((f.result.answer as unknown[]).length, 1);
  });

  it("stops after one bounded retry and fails honestly when retry also returns invalid JSON", async () => {
    setup();
    const f = fixture();
    let calls = 0;
    mockOllama(() => {
      calls++;
      return json({ done_reason: "length", message: { content: '{"shortAnswer":[{"text":"cut' } });
    });
    await runInvestigationPipeline("inv", "repo", "Where is invoice saved?", null, { db: f.db as never });
    assert.equal(calls, 2);
    assert.equal(f.result.status, "FAILED");
    assert.match(f.result.errorMessage ?? "", /truncated/);
  });

  it("retries once when first attempt triggers missing-quote-or-symbol and recovers on valid line reference", async () => {
    setup();
    const f = fixture("export function createInvoice() {\n\n  return saveInvoice();\n}");
    let calls = 0;
    mockOllama(() => {
      calls++;
      if (calls === 1) {
        return json({ message: { content: JSON.stringify({
          shortAnswer: [{ text: "Blank line.", citationIndex: 1, claim: { kind: "source" } }],
          steps: [],
          citations: [{ index: 1, filePath: "src/invoice.ts", startLine: 2, endLine: 2 }],
        }) } });
      }
      return json({ message: { content: JSON.stringify({
        shortAnswer: [{ text: "Saves invoice.", citationIndex: 1, claim: { kind: "source" } }],
        steps: [{ phase: "Save", heading: "Save", description: "Calls saveInvoice", citationIndices: [1], claim: { kind: "source" } }],
        citations: [{ index: 1, filePath: "src/invoice.ts", startLine: 3, endLine: 3 }],
      }) } });
    });
    await runInvestigationPipeline("inv", "repo", "Where is invoice saved?", null, { db: f.db as never });
    assert.equal(calls, 2);
    assert.equal(f.result.status, "ANSWERED");
    assert.equal((f.result.answer as unknown[]).length, 1);
  });
});
