import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { localInvestigationOutputSchema, modelInvestigationOutputSchema, verifyModelOutput } from "../src/lib/services/investigation-pipeline-service";

const files = new Map([["src/invoice.ts", {
  commitSha: "abc",
  lines: ["export function createInvoice() {", "  return saveInvoice();", "}"],
}]]);
const citation = {
  index: 1, filePath: "src/invoice.ts", startLine: 1, endLine: 3,
  symbol: "createInvoice", quote: "return saveInvoice();",
};

describe("investigation claim verification", () => {
  it("resolves citation IDs by value across reordered citations", () => {
    const output = localInvestigationOutputSchema.parse({
      shortAnswer: [
        { text: "First", citationIndex: 7, claim: { kind: "source" } },
        { text: "Second", citationIndex: 2, claim: { kind: "source" } },
      ],
      steps: [], citations: [
        { index: 2, filePath: "src/invoice.ts", startLine: 1, endLine: 1, quote: "export function createInvoice() {" },
        { ...citation, index: 7 },
      ],
    });
    const result = verifyModelOutput(output, files, []);
    assert.deepEqual(result.shortAnswer.map((answer) => answer.citationIndex), [7, 2]);
    assert.match(result.shortAnswer[0]?.text ?? "", /return saveInvoice/);
    assert.match(result.shortAnswer[1]?.text ?? "", /createInvoice/);
  });

  it("matches line endings without collapsing significant whitespace", () => {
    const quote = "export function createInvoice() {\r\n  return saveInvoice();";
    const output = modelInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Observation", citationIndex: 1, claim: { kind: "source", quote } }], steps: [],
      citations: [{ index: 1, filePath: "src/invoice.ts", startLine: 1, endLine: 2, quote }],
    });
    assert.equal(verifyModelOutput(output, files, []).shortAnswer.length, 1);
    const altered = modelInvestigationOutputSchema.parse({
      ...output, citations: [{ ...output.citations[0], quote: quote.replace("  return", "    return") }],
    });
    const rejected = verifyModelOutput(altered, files, []);
    assert.equal(rejected.shortAnswer.length, 0);
    assert.equal(rejected.rejectionReasons["quote-mismatch"], 1);
    assert.equal(rejected.rejectionReasons["unresolved-citation-index"], 1);
  });

  it("resolves a local source claim from its citation quote and verifies the source", () => {
    const output = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Observation", citationIndex: 1, claim: { kind: "source" } }],
      steps: [{ phase: "Read", heading: "Read", description: "Read", citationIndices: [1], claim: { kind: "source" } }],
      citations: [citation],
    });
    assert.deepEqual(output.shortAnswer[0]?.claim, { kind: "source", quote: "return saveInvoice();" });
    const result = verifyModelOutput(output, files, []);
    assert.equal(result.shortAnswer.length, 1);
    assert.equal(result.resolvedSteps.length, 1);
  });

  it("rejects missing references and invented or conflicting local quotes", () => {
    const answer = { text: "Observation", citationIndex: 1, claim: { kind: "source" } };
    assert.throws(() => localInvestigationOutputSchema.parse({ shortAnswer: [answer], steps: [], citations: [] }));
    const invented = localInvestigationOutputSchema.parse({ shortAnswer: [answer], steps: [],
      citations: [{ ...citation, quote: "invented();" }] });
    assert.equal(verifyModelOutput(invented, files, []).shortAnswer.length, 0);
    assert.throws(() => localInvestigationOutputSchema.parse({
      shortAnswer: [{ ...answer, claim: { kind: "source", quote: "invented();" } }], steps: [], citations: [citation],
    }));
  });

  it("drops plausible claims even when the citation contains the named symbol", () => {
    const output = modelInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "`createInvoice` retries failed writes three times.", citationIndex: 1 }],
      steps: [{ phase: "Retry", heading: "Retry writes", description: "createInvoice retries three times.",
        citationIndices: [1], symbol: "createInvoice" }],
      citations: [citation],
    });
    const result = verifyModelOutput(output, files, ["invoice"]);
    assert.equal(result.verifiedCitations.length, 1);
    assert.deepEqual(result.shortAnswer, []);
    assert.deepEqual(result.resolvedSteps, []);
    assert.ok(result.markers.some((marker) => marker.kind === "not_found"));
  });

  it("renders observations from exact source and ignores invented model prose", () => {
    const output = modelInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "It retries forever.", citationIndex: 1,
        claim: { kind: "source", quote: "export function createInvoice() {" } }],
      steps: [{ phase: "Retry", heading: "Retry", description: "It retries forever.", citationIndices: [1],
        claim: { kind: "source", quote: "return saveInvoice();" } }],
      citations: [citation],
    });
    const result = verifyModelOutput(output, files, []);
    assert.equal(result.shortAnswer[0]?.basis, "SOURCE");
    assert.match(result.shortAnswer[0]?.text ?? "", /indexed source contains/);
    assert.match(result.resolvedSteps[0]?.description ?? "", /return saveInvoice/);
    assert.doesNotMatch(JSON.stringify(result), /retries forever/);
  });

  it("requires the matching confirmed edge for relationship statements", () => {
    const output = modelInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "It calls another service.", citationIndex: 1, claim: { kind: "relationship" } }],
      steps: [{ phase: "Trace", heading: "Trace", description: "Trace", citationIndices: [1], claim: { kind: "relationship" } }],
      citations: [{ ...citation, edge: { source: "createInvoice", target: "saveInvoice", type: "CALLS" } }],
    });
    assert.equal(verifyModelOutput(output, files, []).shortAnswer.length, 0);
    const confirmed = verifyModelOutput(output, files, [], new Set([1]));
    assert.equal(confirmed.shortAnswer[0]?.basis, "RELATIONSHIP");
    assert.match(confirmed.shortAnswer[0]?.text ?? "", /createInvoice.*calls.*saveInvoice/);
  });

  it("rejects invented quotes and labels grounded interpretations as inferred", () => {
    const output = modelInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Retries.", citationIndex: 1, claim: { kind: "source", quote: "retry(3)" } }],
      steps: [], citations: [citation],
      inferred: [
        { title: "Possible delegation", body: "The write may be delegated.",
          premises: [{ citationIndex: 1, quote: "return saveInvoice();" }] },
        { title: "Retries", body: "Three retries.", premises: [{ citationIndex: 1, quote: "retry(3)" }] },
      ],
    });
    const result = verifyModelOutput(output, files, []);
    assert.equal(result.shortAnswer.length, 0);
    assert.deepEqual(result.markers.filter((marker) => marker.kind === "inferred").map((marker) => marker.title), ["Possible delegation"]);
    assert.deepEqual(result.markers[0]?.searches, ["citation:1"]);
  });

  it("rejects authentic but question-irrelevant quotations and reports insufficient evidence", () => {
    const authFiles = new Map([["src/auth.ts", {
      commitSha: "abc",
      lines: ["export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);"],
    }]]);
    const output = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Auth handler.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [{ phase: "Inspect", heading: "Inspect", description: "Auth", citationIndices: [1], claim: { kind: "source" } }],
      citations: [{
        index: 1, filePath: "src/auth.ts", startLine: 1, endLine: 1,
        quote: "export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);",
      }],
    });
    const result = verifyModelOutput(output, authFiles, ["server", "start"], new Set(), "in which file the server start?");
    assert.deepEqual(result.shortAnswer, []);
    assert.deepEqual(result.resolvedSteps, []);
    assert.ok((result.rejectionReasons["irrelevant-evidence"] ?? 0) >= 1);
    assert.ok(result.markers.some((m) => m.kind === "not_found" && /unrelated citations were excluded/i.test(m.body)));
  });

  it("eliminates duplicate evidence steps while preserving distinct claims", () => {
    const startupFiles = new Map([
      ["package.json", { commitSha: "abc", lines: ['  "scripts": { "dev": "next dev" }'] }],
      ["src/server.ts", { commitSha: "abc", lines: ["export const server = createServer().listen(3000);"] }],
    ]);
    const duplicateSteps = modelInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Starts via dev script.", citationIndex: 1,
        claim: { kind: "source", quote: '"scripts": { "dev": "next dev" }' } }],
      steps: [
        { phase: "Script", heading: "Dev script", description: "One", citationIndices: [1],
          claim: { kind: "source", quote: '"scripts": { "dev": "next dev" }' } },
        { phase: "Script", heading: "Dev script again", description: "Two", citationIndices: [1],
          claim: { kind: "source", quote: '"scripts": { "dev": "next dev" }' } },
        { phase: "Server", heading: "HTTP server", description: "Three", citationIndices: [2],
          claim: { kind: "source", quote: "export const server = createServer().listen(3000);" } },
      ],
      citations: [
        { index: 1, filePath: "package.json", startLine: 1, endLine: 1, quote: '"scripts": { "dev": "next dev" }' },
        { index: 2, filePath: "src/server.ts", startLine: 1, endLine: 1, quote: "export const server = createServer().listen(3000);" },
      ],
    });
    const result = verifyModelOutput(duplicateSteps, startupFiles, ["server", "start"], new Set(), "in which file the server start?");
    assert.equal(result.shortAnswer.length, 1);
    assert.equal(result.resolvedSteps.length, 2);
    assert.equal(result.rejectionReasons["duplicate-evidence"], 1);
  });

  it("strips matching commitSha header suffix from filePath and rejects mismatched suffix or invented path", () => {
    const pkgFiles = new Map([["package.json", {
      commitSha: "abc1234",
      lines: ['{', '  "scripts": {', '    "start": "next start"', '  }', '}'],
      ranges: [{ start: 1, end: 5 }],
    }]]);
    const valid = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Starts via next start.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [],
      citations: [{ index: 1, filePath: "package.json (abc1234)", startLine: 3, endLine: 3, quote: '"start": "next start"' }],
    });
    const ok = verifyModelOutput(valid, pkgFiles, ["start"], new Set(), "Which file starts the application server?");
    assert.equal(ok.shortAnswer.length, 1);
    assert.equal(ok.verifiedCitations[0]?.filePath, "package.json");

    const wrongSha = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Starts via next start.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [],
      citations: [{ index: 1, filePath: "package.json (wrongsha)", startLine: 3, endLine: 3, quote: '"start": "next start"' }],
    });
    const rejectedSha = verifyModelOutput(wrongSha, pkgFiles, ["start"], new Set(), "Which file starts the application server?");
    assert.equal(rejectedSha.shortAnswer.length, 0);
    assert.equal(rejectedSha.rejectionReasons["file-not-retrieved"], 1);

    const invented = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Invented.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [],
      citations: [{ index: 1, filePath: "src/invented.ts", startLine: 1, endLine: 1, quote: "start()" }],
    });
    const rejectedPath = verifyModelOutput(invented, pkgFiles, ["start"], new Set(), "Which file starts the application server?");
    assert.equal(rejectedPath.shortAnswer.length, 0);
    assert.equal(rejectedPath.rejectionReasons["file-not-retrieved"], 1);
  });

  it("resolves space-collapsed multiline citations within retrieved ranges while rejecting wrong line numbers", () => {
    const configFiles = new Map([["next.config.ts", {
      commitSha: "abc1234",
      lines: [
        "import type { NextConfig } from 'next';",
        "const nextConfig: NextConfig = {",
        "  cacheComponents: true,",
        "  partialPrefetching: true,",
        "};",
      ],
      ranges: [{ start: 1, end: 5 }],
    }]]);
    const multiline = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Loaded in next.config.ts.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [],
      citations: [{
        index: 1, filePath: "next.config.ts", startLine: 2, endLine: 5,
        quote: "const nextConfig: NextConfig = { cacheComponents: true, partialPrefetching: true, };",
      }],
    });
    const ok = verifyModelOutput(multiline, configFiles, ["config"], new Set(), "Where is application configuration loaded?");
    assert.equal(ok.shortAnswer.length, 1);
    assert.match(ok.shortAnswer[0]?.text ?? "", /next\.config\.ts:2/);

    const badRange = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Bad line.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [],
      citations: [{ index: 1, filePath: "next.config.ts", startLine: 10, endLine: 12, quote: "cacheComponents: true" }],
    });
    const rejected = verifyModelOutput(badRange, configFiles, ["config"], new Set(), "Where is application configuration loaded?");
    assert.equal(rejected.shortAnswer.length, 0);
    assert.equal(rejected.rejectionReasons["range-out-of-bounds"], 1);
  });

  it("resolves single-line JSON key-value citations with unquoted key while rejecting altered values", () => {
    const pkgFiles = new Map([["package.json", {
      commitSha: "abc1234",
      lines: ['{', '  "scripts": {', '    "start": "next start",', '  }', '}'],
      ranges: [{ start: 1, end: 5 }],
    }]]);
    const valid = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Starts via next start.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [],
      citations: [{ index: 1, filePath: "package.json", startLine: 3, endLine: 3, quote: 'start: "next start"' }],
    });
    const ok = verifyModelOutput(valid, pkgFiles, ["start"], new Set(), "Where does the application server start?");
    assert.equal(ok.shortAnswer.length, 1);
    assert.match(ok.shortAnswer[0]?.text ?? "", /next start/);

    const altered = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Wrong value.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [],
      citations: [{ index: 1, filePath: "package.json", startLine: 3, endLine: 3, quote: 'start: "node server.js"' }],
    });
    const rejected = verifyModelOutput(altered, pkgFiles, ["start"], new Set(), "Where does the application server start?");
    assert.equal(rejected.shortAnswer.length, 0);
    assert.equal(rejected.rejectionReasons["quote-mismatch"], 1);
  });

  it("resolves exact source-line references for local models without trusting fabricated quotes", () => {
    const prismaFiles = new Map([["src/lib/prisma.ts", {
      commitSha: "abc1234",
      lines: [
        "function createPrismaClient(pool: Pool, isDevelopment: boolean): PrismaClient {",
        "  const adapter = new PrismaPg(pool);",
        "  return new PrismaClient({ adapter });",
        "}",
      ],
      ranges: [{ start: 1, end: 4 }],
    }]]);
    const output = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Instantiates PrismaClient with PrismaPg.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [
        { phase: "Adapter", heading: "Create PrismaPg adapter", description: "Wraps pool.", citationIndices: [2], claim: { kind: "source" } },
        { phase: "Client", heading: "Instantiate PrismaClient", description: "Creates client.", citationIndices: [1], claim: { kind: "source" } },
      ],
      citations: [
        { index: 1, filePath: "src/lib/prisma.ts", startLine: 3, endLine: 3 },
        { index: 2, filePath: "src/lib/prisma.ts", startLine: 2, endLine: 2 },
      ],
    });
    const ok = verifyModelOutput(output, prismaFiles, ["prisma", "client"], new Set(), "How is the database client initialized?");
    assert.equal(ok.shortAnswer.length, 1);
    assert.equal(ok.resolvedSteps.length, 2);
    assert.match(ok.shortAnswer[0]?.text ?? "", /new PrismaClient/);
    assert.match(ok.resolvedSteps[0]?.description ?? "", /new PrismaPg/);

    // Out-of-bounds line number and unretrieved file remain rejected.
    const bad = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Bad line.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [{ phase: "Missing", heading: "Missing", description: "Missing", citationIndices: [2], claim: { kind: "source" } }],
      citations: [
        { index: 1, filePath: "src/lib/prisma.ts", startLine: 99, endLine: 99 },
        { index: 2, filePath: "src/other.ts", startLine: 1, endLine: 1 },
      ],
    });
    const rejected = verifyModelOutput(bad, prismaFiles, ["prisma"], new Set(), "How is the database client initialized?");
    assert.equal(rejected.shortAnswer.length, 0);
    assert.equal(rejected.resolvedSteps.length, 0);
    assert.equal(rejected.rejectionReasons["range-out-of-bounds"], 1);
    assert.equal(rejected.rejectionReasons["file-not-retrieved"], 1);
  });

  it("preserves valid shortAnswer when a step has a dangling citation index in local schema", () => {
    const prismaFiles = new Map([["src/lib/prisma.ts", {
      commitSha: "abc1234",
      lines: [
        "export const prisma = new PrismaClient({ adapter });",
      ],
      ranges: [{ start: 1, end: 1 }],
    }]]);
    const parsed = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Initializes PrismaClient.", citationIndex: 24, claim: { kind: "source" } }],
      steps: [{ phase: "Init", heading: "Init", description: "Line 1", citationIndices: [1], claim: { kind: "source" } }],
      citations: [{ index: 24, filePath: "src/lib/prisma.ts", startLine: 1, endLine: 1 }],
    });
    const verified = verifyModelOutput(parsed, prismaFiles, ["prisma"], new Set(), "How is the database client initialized?");
    assert.equal(verified.shortAnswer.length, 1);
    assert.match(verified.shortAnswer[0]?.text ?? "", /new PrismaClient/);
    assert.equal(verified.resolvedSteps.length, 0);
    assert.equal(verified.rejectionReasons["missing-structured-claim"], 1);
  });

  it("resolves line-based citations spanning >12 lines within retrieved ranges and rejects blank-line citations", () => {
    const devshelfPrisma = new Map([["src/lib/prisma.ts", {
      commitSha: "a994232",
      lines: [
        'import "server-only";',
        "",
        'import { PrismaClient } from "@/generated/prisma/client";',
        'import { PrismaPg } from "@prisma/adapter-pg";',
        'import { serverEnv } from "@/lib/env/server";',
        "",
        "const globalForPrisma = globalThis as unknown as {",
        "  prisma: PrismaClient | undefined;",
        "};",
        "",
        "const adapter = new PrismaPg({",
        "  connectionString: serverEnv.DATABASE_URL,",
        "});",
        "",
        "export const prisma =",
        "  globalForPrisma.prisma ??",
        "  new PrismaClient({",
        "    adapter,",
        "    log:",
        '      serverEnv.NODE_ENV === "development"',
        '        ? ["query", "warn", "error"]',
        '        : ["error"],',
        "  });",
      ],
      ranges: [{ start: 1, end: 23 }],
    }]]);
    const parsed = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Creates PrismaPg and PrismaClient.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [{ phase: "Init", heading: "Initialize", description: "Adapter + client", citationIndices: [1], claim: { kind: "source" } }],
      citations: [{ index: 1, filePath: "src/lib/prisma.ts", startLine: 11, endLine: 23 }],
    });
    const ok = verifyModelOutput(parsed, devshelfPrisma, ["database", "client", "prisma"], new Set(), "How is the database client initialized?");
    assert.equal(ok.shortAnswer.length, 1);
    assert.equal(ok.resolvedSteps.length, 1);
    assert.equal(ok.verifiedCitations.length, 1);
    assert.deepEqual(ok.rejectionReasons, {});

    // Blank line alone must still be rejected as missing-quote-or-symbol.
    const blank = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Blank.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [],
      citations: [{ index: 1, filePath: "src/lib/prisma.ts", startLine: 10, endLine: 10 }],
    });
    const rejectedBlank = verifyModelOutput(blank, devshelfPrisma, ["prisma"], new Set(), "How is the database client initialized?");
    assert.equal(rejectedBlank.shortAnswer.length, 0);
    assert.equal(rejectedBlank.rejectionReasons["missing-quote-or-symbol"], 1);
  });

  it("rejects export-header-only citation for database initialization while accepting complete initialization sequence", () => {
    const devshelfPrisma = new Map([["src/lib/prisma.ts", {
      commitSha: "a994232",
      lines: [
        'import "server-only";',
        "",
        'import { PrismaClient } from "@/generated/prisma/client";',
        'import { PrismaPg } from "@prisma/adapter-pg";',
        'import { serverEnv } from "@/lib/env/server";',
        "",
        "const globalForPrisma = globalThis as unknown as {",
        "  prisma: PrismaClient | undefined;",
        "};",
        "",
        "const adapter = new PrismaPg({",
        "  connectionString: serverEnv.DATABASE_URL,",
        "});",
        "",
        "export const prisma =",
        "  globalForPrisma.prisma ??",
        "  new PrismaClient({",
        "    adapter,",
        "    log:",
        '      serverEnv.NODE_ENV === "development"',
        '        ? ["query", "warn", "error"]',
        '        : ["error"],',
        "  });",
      ],
      ranges: [{ start: 1, end: 23 }],
    }]]);

    // Case 1: Trivial export-header-only citation ("export const prisma =") must be rejected.
    const trivial = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Exports prisma.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [],
      citations: [{ index: 1, filePath: "src/lib/prisma.ts", startLine: 15, endLine: 15 }],
    });
    const rejectedTrivial = verifyModelOutput(trivial, devshelfPrisma, ["database", "client", "prisma"], new Set(), "How is the database client initialized?");
    assert.deepEqual(rejectedTrivial.shortAnswer, []);
    assert.ok((rejectedTrivial.rejectionReasons["incomplete-evidence"] ?? 0) >= 1);
    assert.ok(rejectedTrivial.markers.some((m) => m.kind === "not_found" && /complete implementation/i.test(m.body)));

    // Case 2: Complete initialization sequence (PrismaPg adapter + PrismaClient instantiation) passes.
    const complete = localInvestigationOutputSchema.parse({
      shortAnswer: [
        { text: "Creates PrismaPg adapter.", citationIndex: 1, claim: { kind: "source" } },
        { text: "Instantiates PrismaClient with singleton fallback.", citationIndex: 2, claim: { kind: "source" } },
      ],
      steps: [
        { phase: "Adapter", heading: "Create adapter", description: "PrismaPg", citationIndices: [1], claim: { kind: "source" } },
        { phase: "Client", heading: "Create client", description: "PrismaClient", citationIndices: [2], claim: { kind: "source" } },
      ],
      citations: [
        { index: 1, filePath: "src/lib/prisma.ts", startLine: 11, endLine: 13 },
        { index: 2, filePath: "src/lib/prisma.ts", startLine: 15, endLine: 23 },
      ],
    });
    const accepted = verifyModelOutput(complete, devshelfPrisma, ["database", "client", "prisma"], new Set(), "How is the database client initialized?");
    assert.equal(accepted.shortAnswer.length, 2);
    assert.equal(accepted.resolvedSteps.length, 2);
    assert.match(accepted.shortAnswer[0]?.text ?? "", /new PrismaPg/);
    assert.match(accepted.shortAnswer[1]?.text ?? "", /new PrismaClient/);
  });

  it("requires both adapter and client evidence when the retrieved initialization flow constructs both, and rejects unrelated files", () => {
    const devshelfSources = new Map([
      ["src/lib/prisma.ts", {
        commitSha: "a994232",
        lines: [
          'import "server-only";',
          "",
          'import { PrismaClient } from "@/generated/prisma/client";',
          'import { PrismaPg } from "@prisma/adapter-pg";',
          'import { serverEnv } from "@/lib/env/server";',
          "",
          "const globalForPrisma = globalThis as unknown as {",
          "  prisma: PrismaClient | undefined;",
          "};",
          "",
          "const adapter = new PrismaPg({",
          "  connectionString: serverEnv.DATABASE_URL,",
          "});",
          "",
          "export const prisma =",
          "  globalForPrisma.prisma ??",
          "  new PrismaClient({",
          "    adapter,",
          "    log:",
          '      serverEnv.NODE_ENV === "development"',
          '        ? ["query", "warn", "error"]',
          '        : ["error"],',
          "  });",
        ],
        ranges: [{ start: 1, end: 23 }],
      }],
      ["src/lib/signup-limiter.ts", {
        commitSha: "a994232",
        lines: [
          'import { Pool } from "pg";',
          "const limiterPool = new Pool({ connectionString: process.env.DATABASE_URL });",
        ],
        ranges: [{ start: 1, end: 2 }],
      }],
    ]);

    // 1. PrismaClient alone (lines 15-18) is rejected when PrismaPg is also in src/lib/prisma.ts.
    const clientOnly = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Instantiates PrismaClient.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [],
      citations: [{ index: 1, filePath: "src/lib/prisma.ts", startLine: 15, endLine: 18 }],
    });
    const resClientOnly = verifyModelOutput(clientOnly, devshelfSources, ["database", "client", "prisma"], new Set(), "How is the database client initialized?");
    assert.deepEqual(resClientOnly.shortAnswer, []);
    assert.ok((resClientOnly.rejectionReasons["incomplete-evidence"] ?? 0) >= 1);
    assert.ok(resClientOnly.markers.some((m) => m.kind === "not_found" && m.title === "Insufficient verified evidence"));

    // 2. PrismaPg alone (lines 11-13) is also insufficient without PrismaClient.
    const adapterOnly = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Constructs PrismaPg adapter.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [],
      citations: [{ index: 1, filePath: "src/lib/prisma.ts", startLine: 11, endLine: 13 }],
    });
    const resAdapterOnly = verifyModelOutput(adapterOnly, devshelfSources, ["database", "client", "prisma"], new Set(), "How is the database client initialized?");
    assert.deepEqual(resAdapterOnly.shortAnswer, []);
    assert.ok((resAdapterOnly.rejectionReasons["incomplete-evidence"] ?? 0) >= 1);

    // 3. Unrelated Pool from signup-limiter.ts + PrismaClient from prisma.ts cannot satisfy the prisma.ts flow.
    const crossFileUnrelated = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Instantiates PrismaClient.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [{ phase: "Pool", heading: "Pool", description: "Uses Pool.", citationIndices: [2], claim: { kind: "source" } }],
      citations: [
        { index: 1, filePath: "src/lib/prisma.ts", startLine: 15, endLine: 18 },
        { index: 2, filePath: "src/lib/signup-limiter.ts", startLine: 2, endLine: 2 },
      ],
    });
    const resCrossFile = verifyModelOutput(crossFileUnrelated, devshelfSources, ["database", "client", "prisma"], new Set(), "How is the database client initialized?");
    assert.deepEqual(resCrossFile.shortAnswer, []);
    assert.ok((resCrossFile.rejectionReasons["incomplete-evidence"] ?? 0) >= 1);

    // 4. Adapter in steps + Client in shortAnswer from the same initialization file passes.
    const splitFlow = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Instantiates PrismaClient.", citationIndex: 2, claim: { kind: "source" } }],
      steps: [{ phase: "Adapter", heading: "Create adapter", description: "Creates PrismaPg.", citationIndices: [1], claim: { kind: "source" } }],
      citations: [
        { index: 1, filePath: "src/lib/prisma.ts", startLine: 11, endLine: 13 },
        { index: 2, filePath: "src/lib/prisma.ts", startLine: 15, endLine: 18 },
      ],
    });
    const resSplitFlow = verifyModelOutput(splitFlow, devshelfSources, ["database", "client", "prisma"], new Set(), "How is the database client initialized?");
    assert.equal(resSplitFlow.shortAnswer.length, 1);
    assert.equal(resSplitFlow.resolvedSteps.length, 1);
    assert.equal(resSplitFlow.verifiedCitations.length, 2);
    assert.doesNotMatch(resSplitFlow.shortAnswer[0]?.text ?? "", /\\n|\\"/);

    // 5. Existing single-step database initialization without a separate adapter still passes.
    const simplePrisma = new Map([["src/lib/prisma.ts", {
      commitSha: "b111111",
      lines: [
        'import { PrismaClient } from "@prisma/client";',
        "export const prisma = new PrismaClient();",
      ],
      ranges: [{ start: 1, end: 2 }],
    }]]);
    const simpleOutput = localInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "Creates PrismaClient.", citationIndex: 1, claim: { kind: "source" } }],
      steps: [],
      citations: [{ index: 1, filePath: "src/lib/prisma.ts", startLine: 2, endLine: 2 }],
    });
    const resSimple = verifyModelOutput(simpleOutput, simplePrisma, ["database", "client", "prisma"], new Set(), "How is the database client initialized?");
    assert.equal(resSimple.shortAnswer.length, 1);
    assert.deepEqual(resSimple.rejectionReasons, {});
  });

  it("renders concise grounded explanations and step headings while still rejecting ungrounded prose", () => {
    const loginFiles = new Map([["src/app/(auth)/login/login-form.tsx", {
      commitSha: "c123456",
      lines: [
        "export function LoginForm() {",
        '  return <Input id="password" name="password" type="password" autoComplete="current-password" />;',
        "}",
      ],
      ranges: [{ start: 1, end: 3 }],
    }]]);

    const grounded = localInvestigationOutputSchema.parse({
      shortAnswer: [{
        text: "LoginForm renders the password Input field with current-password autoComplete for user sign-in.",
        citationIndex: 1,
        claim: { kind: "source" },
      }],
      steps: [{
        phase: "Form rendering",
        heading: "Render password Input in LoginForm",
        description: "LoginForm renders the password Input with autoComplete set to current-password.",
        citationIndices: [1],
        claim: { kind: "source" },
      }],
      citations: [{ index: 1, filePath: "src/app/(auth)/login/login-form.tsx", startLine: 1, endLine: 3 }],
    });

    const verified = verifyModelOutput(grounded, loginFiles, ["login", "password"], new Set(), "How does the login form render the password field?");
    assert.equal(verified.shortAnswer.length, 1);
    assert.match(verified.shortAnswer[0]?.text ?? "", /^LoginForm renders the password Input/);
    assert.doesNotMatch(verified.shortAnswer[0]?.text ?? "", /indexed source contains/);
    assert.equal(verified.resolvedSteps[0]?.heading, "Render password Input in LoginForm");
    assert.match(verified.resolvedSteps[0]?.description ?? "", /^LoginForm renders the password Input/);

    // Invented numeric claims not present in source must still fall back to exact source observation.
    const ungroundedNumber = localInvestigationOutputSchema.parse({
      shortAnswer: [{
        text: "LoginForm renders the password Input with 99 validation retries.",
        citationIndex: 1,
        claim: { kind: "source" },
      }],
      steps: [],
      citations: [{ index: 1, filePath: "src/app/(auth)/login/login-form.tsx", startLine: 1, endLine: 3 }],
    });
    const fallback = verifyModelOutput(ungroundedNumber, loginFiles, ["login", "password"], new Set(), "How does the login form render the password field?");
    assert.match(fallback.shortAnswer[0]?.text ?? "", /indexed source contains/);
    assert.doesNotMatch(fallback.shortAnswer[0]?.text ?? "", /99 validation retries/);
  });
});
