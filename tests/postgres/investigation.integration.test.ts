import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../../src/lib/prisma";
import { runInvestigationPipeline } from "../../src/lib/services/investigation-pipeline-service";

describe("PostgreSQL investigation source evidence", { skip: !process.env.INVESTIGATION_PG_TEST_URL }, () => {
  const suffix = randomUUID();
  const userId = `inv-test-${suffix}`;
  let userCreated = false;
  let workspaceId = "";
  let repositoryId = "";
  let revisionId = "";
  const commitSha = "a".repeat(40);
  const filePath = "src/invoice.ts";

  before(async () => {
    const target = new URL(process.env.INVESTIGATION_PG_TEST_URL!);
    if (process.env.NODE_ENV !== "test" || process.env.DATABASE_URL !== process.env.INVESTIGATION_PG_TEST_URL
      || !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)
      || !["postgres:", "postgresql:"].includes(target.protocol)
      || target.pathname !== "/repotapestry_investigation_test" || target.search || target.hash) {
      throw new Error("Use the dedicated local repotapestry_investigation_test database with NODE_ENV=test.");
    }
    const actual = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (actual[0]?.name !== "repotapestry_investigation_test") {
      throw new Error("Unexpected database name.");
    }
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    userCreated = true;
    const workspace = await prisma.workspace.create({ data: {
      id: `ws-${suffix}`, name: "Investigation test", slug: `inv-${suffix}`,
      members: { create: { userId, role: "OWNER" } },
    } });
    workspaceId = workspace.id;
    const repo = await prisma.repository.create({ data: {
      id: `repo-${suffix}`, workspaceId, owner: "test", name: "invoices", fullName: "test/invoices",
      defaultBranch: "main", indexingStatus: "READY", contentIndexedAt: new Date(), contentCommitSha: commitSha,
    } });
    repositoryId = repo.id;
    const revision = await prisma.repositoryRevision.create({ data: {
      id: `rev-${suffix}`, repositoryId, commitSha, branch: "main", indexingStatus: "READY",
    } });
    revisionId = revision.id;
    await prisma.repository.update({ where: { id: repositoryId }, data: { currentRevisionId: revisionId } });
    const content = "export function createInvoice() {\n  return saveInvoice();\n}\nexport function saveInvoice() { return 1; }";
    await prisma.repositoryFile.create({ data: {
      id: `file-${suffix}`, repositoryId, commitSha, filePath, language: "typescript", lineCount: 4,
      byteSize: Buffer.byteLength(content), contentHash: "test", content,
    } });
    const nodes = await Promise.all(["createInvoice", "saveInvoice"].map((name, index) =>
      prisma.graphNode.create({ data: {
        id: `${name}-${suffix}`, repositoryId, externalKey: name, name, qualifiedName: name, kind: "FUNCTION", filePath,
        language: "typescript", startLine: index ? 4 : 1, endLine: index ? 4 : 3,
      } }),
    ));
    await prisma.graphEdge.create({ data: {
      id: `edge-${suffix}`, repositoryId, sourceNodeId: nodes[0]!.id, targetNodeId: nodes[1]!.id, type: "CALLS",
      metadata: { confidence: "confirmed", resolutionStatus: "resolved", sourceFilePath: filePath, sourceLine: 2 },
    } });
  });

  after(async () => {
    try {
      if (repositoryId) {
        await prisma.investigation.deleteMany({ where: { repositoryId } });
        await prisma.graphEdge.deleteMany({ where: { repositoryId } });
        await prisma.graphNode.deleteMany({ where: { repositoryId } });
        await prisma.repository.update({ where: { id: repositoryId }, data: { currentRevisionId: null } });
        await prisma.repositoryRevision.deleteMany({ where: { repositoryId } });
        await prisma.repository.delete({ where: { id: repositoryId } });
      }
      if (workspaceId) await prisma.workspace.delete({ where: { id: workspaceId } });
      if (userCreated) await prisma.user.deleteMany({ where: { id: userId } });
    } finally {
      await prisma.$disconnect();
    }
  });

  it("retrieves indexed source and confirmed edges, then reuses context for a follow-up", async () => {
    const createRun = (title: string, parentId?: string) => prisma.investigation.create({ data: {
      workspaceId, repositoryId, revisionId, commitSha, title, parentId, branch: "main", status: "QUEUED",
    } });
    const first = await createRun("Where does createInvoice call saveInvoice?");
    const prompts: string[] = [];
    const stubGenerator = ({ user }: { system: string; user: string }) => {
      prompts.push(user);
      return {
        shortAnswer: [{ text: "createInvoice calls saveInvoice.", citationIndex: 1, claim: { kind: "relationship" } }],
        steps: [{ phase: "Trace", heading: "Create invoice", description: "Calls saveInvoice.", citationIndices: [1], claim: { kind: "relationship" } }],
        citations: [{ index: 1, filePath, startLine: 2, endLine: 2, quote: "return saveInvoice();",
          edge: { source: "createInvoice", target: "saveInvoice", type: "CALLS" } }],
      };
    };
    await runInvestigationPipeline(first.id, repositoryId, first.title, null, { stubGenerator });
    const saved = await prisma.investigation.findUniqueOrThrow({ where: { id: first.id }, include: { citations: true } });
    assert.equal(saved.status, "ANSWERED", saved.errorMessage ?? "");
    assert.equal(saved.citations[0]?.commitSha, commitSha);
    assert.equal(saved.citations[0]?.evidenceType, "RELATIONSHIP");
    assert.deepEqual(saved.citations[0]?.relationship, { source: "createInvoice", target: "saveInvoice", type: "CALLS" });
    const next = await createRun("Can you explain that more simply?", first.id);
    await runInvestigationPipeline(next.id, repositoryId, next.title, null, { stubGenerator });
    const followUp = await prisma.investigation.findUniqueOrThrow({ where: { id: next.id } });
    assert.equal(followUp.status, "ANSWERED", followUp.errorMessage ?? "");
    assert.ok(prompts[1]?.includes(`PREVIOUS QUESTION: ${first.title}`));
    assert.ok(prompts[1]?.includes("return saveInvoice();"));
  });

  it("reports insufficient evidence when the requested revision is no longer indexed", async () => {
    const oldCommit = "b".repeat(40);
    const old = await prisma.repositoryRevision.create({ data: { repositoryId, commitSha: oldCommit, branch: "main" } });
    const run = await prisma.investigation.create({ data: {
      workspaceId, repositoryId, revisionId: old.id, commitSha: oldCommit,
      title: "Where is createInvoice?", status: "QUEUED",
    } });
    let called = false;
    await runInvestigationPipeline(run.id, repositoryId, run.title, null, {
      stubGenerator: () => { called = true; return {}; },
    });
    const result = await prisma.investigation.findUniqueOrThrow({
      where: { id: run.id }, include: { citations: true, markers: true },
    });
    assert.equal(called, false);
    assert.equal(result.citations.length, 0);
    assert.ok(result.markers.some((marker) => marker.kind === "not_found"));
  });

  it("records a provider failure without publishing an answer", async () => {
    const run = await prisma.investigation.create({ data: {
      workspaceId, repositoryId, revisionId, commitSha,
      title: "Where is createInvoice?", status: "QUEUED",
    } });
    await runInvestigationPipeline(run.id, repositoryId, run.title, null, {
      stubGenerator: () => { throw new Error("Provider unavailable"); },
    });
    const result = await prisma.investigation.findUniqueOrThrow({
      where: { id: run.id }, include: { citations: true },
    });
    assert.equal(result.status, "FAILED");
    assert.match(result.errorMessage ?? "", /AI provider/);
    assert.equal(result.citations.length, 0);
  });
});
