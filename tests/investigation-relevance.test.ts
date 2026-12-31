import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildInvestigationQuery, rankSourceWindows } from "../src/lib/investigations/retrieval";
import { budgetInvestigationContext } from "../src/lib/investigations/context-budget";
import { localInvestigationOutputSchema, verifyModelOutput, modelInvestigationOutputSchema } from "../src/lib/services/investigation-pipeline-service";

const question = "Which library handles date formatting and where is it configured?";
const candidates = [
  { filePath: "src/other.config.ts", commitSha: "abc", content: "export const settings = { retries: 3 };" },
  { filePath: "src/date-format.config.ts", commitSha: "abc",
    content: 'export const mode = "short";\nimport { format } from "date-fns";\nexport const formatDate = format;' },
  { filePath: "src/date-utils.ts", commitSha: "abc", content: "export const date = new Date();" },
];

describe("investigation relevance and provenance", () => {
  it("preserves retrieval weights when selecting chunks over repetitive matches", () => {
    const question = "How does invoice processing persist ledger entries?";
    const query = buildInvestigationQuery(question);
    const pad = (first: string) => [first, ...Array<string>(11).fill(`// ${".".repeat(32)}`)].join("\n");
    const files = [
      { filePath: "src/ledger.ts", commitSha: "a".repeat(40), content: pad("export const ledger = writeLedger();") },
      ...Array.from({ length: 100 }, (_, i) => ({ filePath: `src/common${String(i).padStart(3, "0")}.ts`,
        commitSha: "a".repeat(40), content: pad("// invoice processing persist entries") })),
    ];
    const { windows } = rankSourceWindows(files, query.terms, [], [], query);
    assert.equal(windows[0]?.filePath, "src/ledger.ts");
    assert.ok((windows[0]?.ranking?.score ?? 0) > (windows[1]?.ranking?.score ?? 0));
    const budget = budgetInvestigationContext({ system: "s".repeat(957), question, terms: query.terms,
      windows, relationships: [], contextTokens: 4096, outputTokens: 1024 });
    assert.equal(budget.windows[0]?.filePath, "src/ledger.ts");
    assert.equal(budget.decisions.find((d) => d.filePath === "src/ledger.ts")?.decision, "selected");
  });

  it("ranks fragments independently using the retrieval term weights", () => {
    const question = "How does invoice processing persist ledger entries?";
    const query = buildInvestigationQuery(question);
    const pad = (line: string) => [line, ...Array<string>(11).fill(`// ${".".repeat(32)}`)];
    const lines = [...pad("// invoice processing persist entries"), ...pad("export const ledger = writeLedger();")];
    const files = [{ filePath: "src/worker.ts", commitSha: "abc", content: lines.join("\n") },
      ...Array.from({ length: 100 }, (_, i) => ({ filePath: `src/common${i}.ts`, commitSha: "abc",
        content: "// invoice processing persist entries" }))];
    const weights = rankSourceWindows(files, query.terms, [], [], query).windows[0]?.ranking?.termWeights;
    assert.ok(weights);
    const budget = budgetInvestigationContext({ system: "s".repeat(957), question, terms: query.terms,
      windows: [{ filePath: "src/worker.ts", commitSha: "abc", startLine: 1, endLine: 24, lines,
        ranking: { score: 999, reasons: [], anchorLine: 1, termWeights: weights } }],
      relationships: [], contextTokens: 4096, outputTokens: 1024 });
    assert.equal(budget.windows[0]?.startLine, 13);
    assert.ok((budget.decisions.find((d) => d.startLine === 13)?.score ?? 0)
      > (budget.decisions.find((d) => d.startLine === 1)?.score ?? 0));
  });

  it("finds configuration despite incidental wording and records genuine subject exclusions", () => {
    const files = [
      { filePath: "src/config.ts", commitSha: "abc", content: "export const config = {\n  port: Number(process.env.PORT)\n};" },
      { filePath: "src/invoice.config.ts", commitSha: "abc", content: "export const invoiceConfig = { currency: 'USD' };" },
      { filePath: "src/theme.config.ts", commitSha: "abc", content: "export const themeConfig = { color: 'blue' };" },
      { filePath: "src/dashboard.ts", commitSha: "abc", content: "export const title = 'Dashboard';" },
    ];
    for (const question of ["Where is application configuration loaded?", "How are application settings read?",
      "Where are application settings stored?", "How do we set application configuration?"]) {
      const query = buildInvestigationQuery(question);
      const result = rankSourceWindows(files, query.terms, [], [], query);
      assert.ok(result.windows.some((w) => w.filePath === "src/config.ts"));
      assert.ok(!result.windows.some((w) => w.filePath === "src/dashboard.ts"));
      assert.ok(!result.windows.some((w) => w.filePath === "src/theme.config.ts"));
    }
    const general = buildInvestigationQuery("Where is application configuration loaded?");
    for (const filePath of ["src/application.config.ts", "src/app-settings.ts", "src/runtime.ts"]) {
      const result = rankSourceWindows([{ filePath, commitSha: "abc", content: "export const config = {};" }],
        general.terms, [], [], general);
      assert.equal(result.windows[0]?.filePath, filePath);
    }
    const query = buildInvestigationQuery("Where is invoice configuration loaded?");
    const result = rankSourceWindows(files, query.terms, [], [], query);
    assert.ok(result.windows.some((w) => w.filePath === "src/invoice.config.ts"));
    assert.ok(!result.windows.some((w) => w.filePath === "src/theme.config.ts"));
    assert.ok(result.decisions.some((d) => d.filePath === "src/theme.config.ts" && d.decision === "subject-mismatch"));
  });

  it("prioritizes app/env configuration over generated code and keeps lint config excluded", () => {
    const query = buildInvestigationQuery("Where is application configuration loaded");
    const files = [
      { filePath: "src/generated/prisma/internal/class.ts", commitSha: "abc",
        content: "export const config = { runtime: true };" },
      { filePath: "next.config.ts", commitSha: "abc",
        content: "const nextConfig = { images: { unoptimized: true } };\nexport default nextConfig;" },
      { filePath: "src/lib/env.ts", commitSha: "abc",
        content: "export const databaseUrl = process.env.DATABASE_URL ?? '';" },
      { filePath: "eslint.config.mjs", commitSha: "abc",
        content: "export default [{ ignores: ['.next/**'] }];" },
    ];
    const result = rankSourceWindows(files, query.terms, [], [], query);
    assert.ok(result.windows.some((w) => w.filePath === "next.config.ts"));
    assert.ok(result.windows.some((w) => w.filePath === "src/lib/env.ts"));
    assert.ok(!result.windows.some((w) => w.filePath === "eslint.config.mjs"));
    assert.ok(result.decisions.some((d) => d.filePath === "eslint.config.mjs" && d.decision === "subject-mismatch"));
    const generatedScore = result.windows.find((w) => w.filePath === "src/generated/prisma/internal/class.ts")?.ranking?.score ?? 0;
    const nextConfigScore = result.windows.find((w) => w.filePath === "next.config.ts")?.ranking?.score ?? 0;
    const envScore = result.windows.find((w) => w.filePath === "src/lib/env.ts")?.ranking?.score ?? 0;
    assert.ok(nextConfigScore > generatedScore);
    assert.ok(envScore > generatedScore);
  });

  it("prioritizes server startup entry points over authentication handlers for startup questions", () => {
    const query = buildInvestigationQuery("in which file the server start?");
    const files = [
      { filePath: "src/auth.ts", commitSha: "abc",
        content: "// server auth\nexport const { handlers, auth, signIn, signOut } = NextAuth(authConfig);" },
      { filePath: "src/lib/env/server.ts", commitSha: "abc",
        content: "export const serverEnv = { port: process.env.PORT };" },
      { filePath: "package.json", commitSha: "abc",
        content: '{\n  "scripts": {\n    "dev": "next dev",\n    "start": "next start"\n  }\n}' },
      { filePath: "src/server.ts", commitSha: "abc",
        content: "import { createServer } from 'node:http';\nexport const server = createServer().listen(3000);" },
    ];
    const result = rankSourceWindows(files, query.terms, [], [], query);
    assert.ok(result.windows.some((w) => w.filePath === "package.json"));
    assert.ok(result.windows.some((w) => w.filePath === "src/server.ts"));
    assert.ok(!result.windows.some((w) => w.filePath === "src/lib/env/server.ts"));
    assert.ok(!result.windows.some((w) => w.filePath === "src/auth.ts"));
    assert.ok(result.decisions.some((d) => d.filePath === "src/auth.ts" && d.decision === "subject-mismatch"));
  });

  it("prioritizes authentication modules over unrelated server startup for auth questions", () => {
    const query = buildInvestigationQuery("How is authentication configured?");
    const files = [
      { filePath: "src/auth.ts", commitSha: "abc",
        content: "// server auth\nexport const { handlers, auth, signIn, signOut } = NextAuth(authConfig);" },
      { filePath: "src/server.ts", commitSha: "abc",
        content: "import { createServer } from 'node:http';\ncreateServer().listen(3000);" },
    ];
    const result = rankSourceWindows(files, query.terms, [], [], query);
    assert.equal(result.windows[0]?.filePath, "src/auth.ts");
    assert.ok(!result.windows.some((w) => w.filePath === "src/server.ts"));
  });

  it("prioritizes database client initialization over generated ORM files", () => {
    const query = buildInvestigationQuery("Where is the database initialized?");
    const files = [
      { filePath: "src/generated/prisma/internal/class.ts", commitSha: "abc",
        content: "export class PrismaClientInternal {}" },
      { filePath: "src/lib/prisma.ts", commitSha: "abc",
        content: "import { PrismaClient } from '@/generated/prisma/client';\nexport const prisma = new PrismaClient();" },
      { filePath: "src/auth.ts", commitSha: "abc",
        content: "export const auth = () => null;" },
    ];
    const result = rankSourceWindows(files, query.terms, [], [], query);
    assert.equal(result.windows[0]?.filePath, "src/lib/prisma.ts");
    assert.ok(!result.windows.some((w) => w.filePath === "src/auth.ts"));
  });

  it("ranks database client module ahead of rate-limiter files that also use pg Pool", () => {
    const query = buildInvestigationQuery("How is the database client initialized?");
    const files = [
      { filePath: "src/lib/auth/signup-limiter.ts", commitSha: "abc",
        content: "import { Pool } from 'pg';\nexport const limiterPool = new Pool({ connectionString: process.env.DATABASE_URL });" },
      { filePath: "src/lib/db.ts", commitSha: "abc",
        content: "import { PrismaClient } from '@/generated/prisma/client';\nimport { PrismaPg } from '@prisma/adapter-pg';\nexport const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });" },
    ];
    const result = rankSourceWindows(files, query.terms, [], [], query);
    assert.equal(result.windows[0]?.filePath, "src/lib/db.ts");
    const dbScore = result.windows.find((w) => w.filePath === "src/lib/db.ts")?.ranking?.score ?? 0;
    const limiterScore = result.windows.find((w) => w.filePath === "src/lib/auth/signup-limiter.ts")?.ranking?.score ?? 0;
    assert.ok(dbScore > limiterScore);
  });

  it("prioritizes database client instantiation chunk over import lines in src/lib/prisma.ts", () => {
    const query = buildInvestigationQuery("How is the database client initialized?");
    const lines = [
      'import "server-only";',
      'import { PrismaPg } from "@prisma/adapter-pg";',
      'import { Pool } from "pg";',
      'import { PrismaClient } from "@/generated/prisma/client";',
      'import { getDatabaseEnv } from "@/lib/env";',
      ...Array<string>(34).fill("// helper"),
      "function createPrismaClient(pool: Pool) {",
      "  const adapter = new PrismaPg(pool);",
      "  return new PrismaClient({ adapter });",
      "}",
    ];
    const result = rankSourceWindows([{ filePath: "src/lib/prisma.ts", commitSha: "abc", content: lines.join("\n") }],
      query.terms, [], [], query);
    assert.ok(result.windows.length >= 1);
    assert.ok(result.windows[0]!.startLine > 20);
    assert.ok(result.windows[0]!.lines.some((line) => line.includes("new PrismaClient")));

    const budget = budgetInvestigationContext({
      system: "Answer concisely.",
      question: "How is the database client initialized?",
      windows: result.windows,
      relationships: [],
      terms: query.terms,
      contextTokens: 4096,
      outputTokens: 1024,
    });
    assert.ok(budget.windows.some((w) => w.lines.some((l) => l.includes("new PrismaClient"))));
  });

  it("retains complementary server startup evidence within the context budget", () => {
    const query = buildInvestigationQuery("Where does the server start?");
    const files = [
      { filePath: "package.json", commitSha: "abc",
        content: '{\n  "scripts": { "dev": "next dev" }\n}' },
      { filePath: "src/server.ts", commitSha: "abc",
        content: "export function startServer() {\n  return app.listen(3000);\n}" },
    ];
    const { windows } = rankSourceWindows(files, query.terms, [], [], query);
    const budget = budgetInvestigationContext({
      system: "Answer concisely.",
      question: "Where does the server start?",
      windows,
      relationships: [],
      terms: query.terms,
      contextTokens: 4096,
      outputTokens: 1024,
    });
    assert.ok(budget.windows.some((w) => w.filePath === "package.json"));
    assert.ok(budget.windows.some((w) => w.filePath === "src/server.ts"));
  });

  it("ranks an architecture entry point and its referenced implementation", () => {
    const query = buildInvestigationQuery("How does invoice processing call the ledger?");
    const { windows } = rankSourceWindows([
      { filePath: "src/ledger.ts", commitSha: "abc", content: "export function writeLedger() {}" },
      { filePath: "src/invoice-worker.ts", commitSha: "abc", content: "export function processInvoice() {\n  return writeLedger();\n}" },
      { filePath: "src/theme.ts", commitSha: "abc", content: "export const color = 'blue';" },
    ], query.terms, [
      { filePath: "src/invoice-worker.ts", name: "processInvoice", startLine: 1, endLine: 3 },
      { filePath: "src/ledger.ts", name: "writeLedger", startLine: 1, endLine: 1 },
    ], [], query);
    assert.equal(windows[0]?.filePath, "src/invoice-worker.ts");
    assert.ok(windows.some((window) => window.filePath === "src/ledger.ts"));
    assert.ok(!windows.some((window) => window.filePath === "src/theme.ts"));
  });

  it("retains independent dependency and configuration evidence", () => {
    const query = buildInvestigationQuery(question);
    const { windows } = rankSourceWindows([
      ...candidates,
      { filePath: "package.json", commitSha: "abc", content: '{\n  "dependencies": { "date-fns": "^4" }\n}' },
    ], query.terms, [], [], query);
    const budget = budgetInvestigationContext({ system: "Return JSON.", question, windows,
      relationships: [], terms: query.terms, contextTokens: 4096, outputTokens: 1024 });
    assert.match(budget.user, /FILE: src\/date-format\.config\.ts/);
    assert.match(budget.user, /2: import \{ format \} from "date-fns"/);
    assert.match(budget.user, /FILE: package\.json/);
    assert.match(budget.user, /2:.*date-fns/);
  });

  it("rejects a quote outside the retrieved ranges even when it exists elsewhere in the file", () => {
    const output = modelInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Observation", citationIndex: 1, claim: { kind: "source", quote: "hidden()" } }],
      steps: [], citations: [{ index: 1, filePath: "src/a.ts", startLine: 2, endLine: 2, quote: "hidden()" }],
    });
    const result = verifyModelOutput(output, new Map([["src/a.ts", {
      commitSha: "abc", lines: ["visible()", "hidden()"], ranges: [{ start: 1, end: 1 }],
    }]]), []);
    assert.deepEqual(result.shortAnswer, []);
    assert.equal(result.rejectionReasons["range-not-retrieved"], 1);
    assert.ok(result.markers.some((marker) => marker.kind === "not_found"));
  });

  it("expands intent and ranks a relevant configuration above unrelated configuration", () => {
    const query = buildInvestigationQuery(question);
    assert.equal(query.configuration, true);
    assert.equal(query.dependency, true);
    assert.ok(query.searchTerms.includes("format"));
    const { windows, decisions } = rankSourceWindows(candidates, query.terms, [], [], query);
    assert.equal(windows[0]?.filePath, "src/date-format.config.ts");
    assert.ok(windows[0]?.ranking?.reasons.includes("configuration file"));
    assert.ok(!windows.some((window) => window.filePath === "src/other.config.ts"));
    assert.ok(decisions.some((decision) => decision.decision === "selected"));
  });

  it("retains original line numbers and ranking in a limited context", () => {
    const query = buildInvestigationQuery(question);
    const { windows } = rankSourceWindows(candidates, query.terms, [], [], query);
    const budget = budgetInvestigationContext({
      system: "Return structured claims.", question, windows, relationships: [], terms: query.terms,
      contextTokens: 4096, outputTokens: 1024,
    });
    assert.match(budget.user, /2: import \{ format \} from "date-fns"/);
    assert.ok(budget.decisions.some((decision) => decision.reasons.includes("configuration file")));
    assert.ok(budget.estimatedInputTokens <= budget.inputLimit);
  });

  it("resolves matching citation IDs and rejects fabricated references and quotes", () => {
    const files = new Map([["src/date-format.config.ts", {
      commitSha: "abc", lines: candidates[1]!.content.split("\n"), ranges: [{ start: 1, end: 3 }],
    }]]);
    const quote = 'import { format } from "date-fns";';
    const output = localInvestigationOutputSchema.parse({
      shortAnswer: [
        { text: "Source observation", citationIndex: 1, claim: { kind: "source" } },
        { text: "Unsupported", citationIndex: 2, claim: { kind: "source" } },
      ],
      steps: [],
      citations: [
        { index: 1, filePath: "src/date-format.config.ts", startLine: 2, endLine: 2, quote },
        { index: 2, filePath: "src/date-format.config.ts", startLine: 1, endLine: 1, quote: "invented()" },
      ],
    });
    const result = verifyModelOutput(output, files, queryTerms());
    assert.equal(result.shortAnswer.length, 1);
    assert.match(result.shortAnswer[0]?.text ?? "", /date-format\.config\.ts:2/);
    assert.equal(result.rejectionReasons["quote-mismatch"], 1);
    assert.equal(result.rejectionReasons["unresolved-citation-index"], 1);
  });

  it("does not promote prose without a structured claim", () => {
    const output = modelInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Unsupported conclusion", citationIndex: 1 }], steps: [],
      citations: [{ index: 1, filePath: "src/a.ts", startLine: 1, endLine: 1, quote: "const value = 1;" }],
    });
    const result = verifyModelOutput(output, new Map([["src/a.ts", { commitSha: "abc", lines: ["const value = 1;"] }]]), []);
    assert.deepEqual(result.shortAnswer, []);
    assert.equal(result.rejectionReasons["missing-structured-claim"], 1);
    assert.ok(result.markers.some((marker) => marker.kind === "not_found"));
    assert.throws(() => localInvestigationOutputSchema.parse(output));
  });
});

function queryTerms() { return buildInvestigationQuery(question).terms; }
