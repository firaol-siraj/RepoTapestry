import { createHash } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { PrismaClient } from "../src/generated/prisma/client";

const databaseUrl = process.env.DATABASE_URL;
const email = process.env.E2E_USER_EMAIL;
if (!databaseUrl || !email) throw new Error("DATABASE_URL and E2E_USER_EMAIL are required");

const pool = new Pool({ connectionString: databaseUrl });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const now = new Date();
const headSha = "a4f9c21" + "0".repeat(33);
const changedSha = "9c3d81e" + "0".repeat(33);
const oldSnippet = "export async function verifyWebhook(payload: string) {\n  return parseWebhook(payload);";
const currentContent = [
  "import { ledger } from './ledger';",
  "export async function verifyWebhook(payload: string) {",
  "  assertWebhookFreshness(payload);",
  "  return parseWebhook(payload);",
  "}",
  "export async function refund(id: string) {",
  "  return ledger.createEntry(id);",
  "}",
].join("\n");
const ledgerContent = [
  "export async function createEntry(id: string) {",
  "  return db.insert(id);",
  "}",
].join("\n");
const moduleGraph = {
  nodes: [
    { id: "billing-engine", name: "billing-engine", layer: "Service", bandLayer: "Service", fileCount: 2, path: "services/billing-engine", truncated: false },
    { id: "ledger-postgres", name: "ledger-postgres", layer: "Data", bandLayer: "Data", fileCount: 1, path: "services/ledger-postgres", truncated: false },
  ],
  edges: [{ id: "billing-to-ledger", from: "billing-engine", to: "ledger-postgres", type: "DEPENDS_ON", confidence: "verified", count: 1 }],
  edgeEvidence: { "billing-to-ledger": [{ path: "services/billing-engine/src/ledger.ts", line: 2 }] },
};

async function main() {
try {
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  const workspaceSlug = `evo-verification-${user.id.toLowerCase()}`;
  let workspace = await prisma.workspace.findUnique({ where: { slug: workspaceSlug } });
  if (!workspace) workspace = await prisma.workspace.create({ data: { name: "Evolution Verification", slug: workspaceSlug } });
  await prisma.workspaceMember.upsert({
    where: { workspaceId_userId: { workspaceId: workspace.id, userId: user.id } },
    update: { role: "OWNER" },
    create: { workspaceId: workspace.id, userId: user.id, role: "OWNER" },
  });
  await prisma.account.upsert({
    where: { providerId_accountId: { providerId: "github", accountId: `verify-${user.id}` } },
    update: { accessToken: "verification-only-token", scope: "read:user,repo" },
    create: { providerId: "github", accountId: `verify-${user.id}`, userId: user.id, accessToken: "verification-only-token", scope: "read:user,repo" },
  });

  let repository = await prisma.repository.findFirst({ where: { workspaceId: workspace.id, fullName: "acme/checkout-platform" } });
  if (!repository) {
    repository = await prisma.repository.create({
      data: {
        workspaceId: workspace.id,
        owner: "acme",
        name: "checkout-platform",
        fullName: "acme/checkout-platform",
        externalId: null,
        defaultBranch: "main",
        visibility: "PRIVATE",
        indexingStatus: "READY",
        contentIndexedAt: now,
        lastIndexedAt: now,
        contentCommitSha: headSha,
      },
    });
  } else {
    repository = await prisma.repository.update({ where: { id: repository.id }, data: { indexingStatus: "READY", contentIndexedAt: now, lastIndexedAt: now, contentCommitSha: headSha } });
  }

  const revisions = [];
  for (const [commitSha, message, hoursAgo] of [[headSha, "Indexed workspace head", 2], [changedSha, "Historical webhook change", 6]] as const) {
    let revision = await prisma.repositoryRevision.findUnique({ where: { repositoryId_commitSha: { repositoryId: repository.id, commitSha } } });
    if (!revision) revision = await prisma.repositoryRevision.create({
      data: { repositoryId: repository.id, commitSha, branch: "main", message, authorName: "Maya Lin", committedAt: new Date(now.getTime() - hoursAgo * 3_600_000), indexingStatus: "READY", indexedAt: now },
    });
    await prisma.graphSnapshot.upsert({
      where: { revisionId: revision.id },
      update: { metadata: { moduleGraph } },
      create: { repositoryId: repository.id, revisionId: revision.id, storageKey: `evo-verify/${repository.id}/${commitSha}`, nodeCount: 2, edgeCount: 1, metadata: { moduleGraph } },
    });
    revisions.push(revision);
  }
  await prisma.repository.update({ where: { id: repository.id }, data: { currentRevisionId: revisions[0]!.id } });

  await prisma.repositoryFile.deleteMany({ where: { repositoryId: repository.id } });
  await prisma.repositoryFile.createMany({ data: [
    { repositoryId: repository.id, commitSha: headSha, filePath: "services/billing-engine/src/refund.ts", language: "typescript", lineCount: currentContent.split("\n").length, byteSize: Buffer.byteLength(currentContent), contentHash: sha(currentContent), content: currentContent },
    { repositoryId: repository.id, commitSha: headSha, filePath: "services/billing-engine/src/ledger.ts", language: "typescript", lineCount: ledgerContent.split("\n").length, byteSize: Buffer.byteLength(ledgerContent), contentHash: sha(ledgerContent), content: ledgerContent },
  ] });

  await prisma.commit.deleteMany({ where: { repositoryId: repository.id } });
  const commits = [];
  for (let i = 0; i < 22; i++) {
    const commitSha = i === 0 ? headSha : i === 1 ? changedSha : `${(0x1000000 + i).toString(16)}${"0".repeat(33)}`;
    const commit = await prisma.commit.create({ data: {
      repositoryId: repository.id,
      sha: commitSha,
      message: i === 1 ? "Require HMAC timestamp tolerance window in Stripe webhook verifier\nRejects stale webhook payloads before dispatch." : i === 2 ? "<img src=x onerror=alert(1)> unsafe test commit" : `Verification change ${i + 1}`,
      authorName: i === 2 ? "<img src=x onerror=alert(1)>" : i === 1 ? "Devon Park" : "Maya Lin",
      authorLogin: i === 1 ? "devonpark" : "mayalin",
      committedAt: new Date(now.getTime() - (2 + i * 18) * 3_600_000),
      parentShas: i === 0 ? [changedSha] : [`parent-${i}`],
      branchRefs: ["main"],
      additions: i === 1 ? 12 : 2,
      deletions: i === 1 ? 2 : 1,
      filesChangedCount: i === 1 ? 2 : 1,
      dependencyStatus: i === 1 ? "CHECKED" : "UNAVAILABLE",
      symbolStatus: "CHECKED",
      files: { create: i === 1 ? [
        { path: "services/billing-engine/src/refund.ts", status: "MODIFIED", additions: 12, deletions: 2, moduleName: "billing-engine", moduleLayer: "Service" },
        { path: "package.json", status: "MODIFIED", additions: 1, deletions: 0, moduleName: "checkout-platform", moduleLayer: "UI" },
      ] : [{ path: "services/billing-engine/src/refund.ts", status: "MODIFIED", additions: 2, deletions: 1, moduleName: "billing-engine", moduleLayer: "Service" }] },
      ...(i === 1 ? { dependencyChanges: { create: [{ packageName: "decimal.js-light", changeType: "UPDATED", beforeVersion: "2.4.0", afterVersion: "2.5.0", manifestPath: "package.json" }] } } : {}),
    } });
    commits.push(commit);
  }
  await prisma.repositoryTag.upsert({
    where: { repositoryId_name: { repositoryId: repository.id, name: "v2.14.0" } },
    update: { targetSha: commits[18]!.sha, targetCommittedAt: commits[18]!.committedAt },
    create: { repositoryId: repository.id, name: "v2.14.0", targetSha: commits[18]!.sha, targetCommittedAt: commits[18]!.committedAt },
  });
  await prisma.evolutionSyncCursor.upsert({
    where: { repositoryId_branch: { repositoryId: repository.id, branch: "main" } },
    update: { lastSyncedSha: headSha, oldestSyncedSha: commits.at(-1)!.sha, backfillComplete: true, lastSyncedAt: now },
    create: { repositoryId: repository.id, branch: "main", lastSyncedSha: headSha, oldestSyncedSha: commits.at(-1)!.sha, backfillComplete: true, lastSyncedAt: now },
  });

  await prisma.investigation.deleteMany({ where: { repositoryId: repository.id } });
  const citations = [
    { title: "Webhook signature verification", path: "services/billing-engine/src/refund.ts", start: 2, end: 3, snippet: oldSnippet, sha: changedSha },
    { title: "Refund processing flow", path: "services/billing-engine/src/ledger.ts", start: 1, end: 2, snippet: "export async function createEntry(id: string) {\n  return db.insert(id);", sha: headSha },
    { title: "Ledger entry creation", path: "services/billing-engine/src/refund.ts", start: 6, end: 7, snippet: "export async function refund(id: string) {\n  return ledger.createEntry(id);", sha: headSha },
  ];
  for (const [index, citation] of citations.entries()) {
    await prisma.investigation.create({ data: {
      workspaceId: workspace.id,
      repositoryId: repository.id,
      revisionId: revisions[0]!.id,
      createdById: user.id,
      title: citation.title,
      scope: citation.path,
      branch: "main",
      commitSha: headSha,
      status: "ANSWERED",
      stage: "completed",
      shortAnswer: { text: "Verification fixture answer" },
      citations: { create: [{ index: 1, filePath: citation.path, startLine: citation.start, endLine: citation.end, commitSha: citation.sha, snippet: citation.snippet, contentHash: sha(citation.snippet), symbol: null }] },
    } });
  }
  console.log(JSON.stringify({ userId: user.id, workspaceId: workspace.id, repositoryId: repository.id, headSha, changedSha, commits: commits.length }));
} finally {
  await prisma.$disconnect();
  await pool.end();
}
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
