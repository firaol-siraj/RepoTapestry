import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ZodError } from "zod";
import {
  checkoutGitRepository,
  runGitCommand,
  withTemporaryGitCheckout,
} from "../src/lib/git/git-checkout-service";
import { extractGitMetadata } from "../src/lib/git/git-metadata-service";
import { checkoutAndParseRepository } from "../src/lib/parsing/repository-parse-service";
import { ServiceError } from "../src/lib/services/errors";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    shell: false,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "RepoTapestry Test",
      GIT_AUTHOR_EMAIL: "test@repotapestry.local",
      GIT_COMMITTER_NAME: "RepoTapestry Test",
      GIT_COMMITTER_EMAIL: "test@repotapestry.local",
    },
  });
  return stdout.trim();
}

async function createTempFixtureRepo(): Promise<{
  repoDir: string;
  firstCommitSha: string;
  secondCommitSha: string;
  cleanup: () => Promise<void>;
}> {
  const repoDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "repotapestry-fixture-"),
  );

  await git(repoDir, ["init", "-b", "main"]);
  await fs.mkdir(path.join(repoDir, "src"), { recursive: true });
  await fs.writeFile(
    path.join(repoDir, "src", "math.ts"),
    [
      "export function add(a: number, b: number): number {",
      "  return a + b;",
      "}",
      "",
    ].join("\n"),
  );
  await git(repoDir, ["add", "."]);
  await git(repoDir, ["commit", "-m", "Initial commit"]);
  const firstCommitSha = await git(repoDir, ["rev-parse", "HEAD"]);

  await git(repoDir, ["checkout", "-b", "feature/greeter"]);
  await fs.writeFile(
    path.join(repoDir, "src", "greeter.ts"),
    [
      'import { add } from "./math";',
      "export class Greeter {",
      "  greet(count: number): number {",
      "    return add(count, 1);",
      "  }",
      "}",
      "",
    ].join("\n"),
  );
  await git(repoDir, ["add", "."]);
  await git(repoDir, ["commit", "-m", "Add Greeter class"]);
  const secondCommitSha = await git(repoDir, ["rev-parse", "HEAD"]);
  await git(repoDir, ["checkout", "main"]);

  return {
    repoDir,
    firstCommitSha,
    secondCommitSha,
    cleanup: async () => {
      await fs.rm(repoDir, { recursive: true, force: true });
    },
  };
}

describe("git-checkout-service & git-metadata-service", () => {
  it("checks out a local repo branch and cleans up temp directory afterwards", async () => {
    const fixture = await createTempFixtureRepo();
    let capturedCheckoutDir = "";

    try {
      const metadata = await withTemporaryGitCheckout(
        { type: "local", localPath: fixture.repoDir },
        { ref: "feature/greeter" },
        async ({ checkoutDir, requestedRef }) => {
          capturedCheckoutDir = checkoutDir;
          const stat = await fs.stat(checkoutDir);
          assert.equal(stat.isDirectory(), true);
          return extractGitMetadata(checkoutDir, requestedRef);
        },
      );

      assert.equal(metadata.commitSha, fixture.secondCommitSha);
      assert.equal(metadata.branch, "feature/greeter");
      assert.equal(metadata.requestedRef, "feature/greeter");
      assert.equal(metadata.isDetachedHead, false);
      assert.equal(metadata.message, "Add Greeter class");
      assert.equal(metadata.authorName, "RepoTapestry Test");
      assert.equal(metadata.authorEmail, "test@repotapestry.local");
      assert.ok(metadata.committedAt instanceof Date);

      await assert.rejects(() => fs.stat(capturedCheckoutDir));
    } finally {
      await fixture.cleanup();
    }
  });

  it("handles detached HEAD commit SHA checkouts", async () => {
    const fixture = await createTempFixtureRepo();

    try {
      const metadata = await withTemporaryGitCheckout(
        { type: "local", localPath: fixture.repoDir },
        { ref: fixture.firstCommitSha },
        async ({ checkoutDir, requestedRef }) =>
          extractGitMetadata(checkoutDir, requestedRef),
      );

      assert.equal(metadata.commitSha, fixture.firstCommitSha);
      assert.equal(metadata.branch, null);
      assert.equal(metadata.isDetachedHead, true);
      assert.equal(metadata.message, "Initial commit");
    } finally {
      await fixture.cleanup();
    }
  });

  it("rejects invalid paths, unsafe refs, and cleans up temp dir on failure", async () => {
    const fixture = await createTempFixtureRepo();

    try {
      await assert.rejects(
        () =>
          checkoutGitRepository({
            type: "local",
            localPath: path.join(fixture.repoDir, "does-not-exist"),
          }),
        (err: unknown) =>
          err instanceof ServiceError &&
          err.code === "NOT_FOUND" &&
          err.statusCode === 404,
      );

      await assert.rejects(
        () =>
          checkoutGitRepository(
            { type: "local", localPath: fixture.repoDir },
            { ref: "--upload-pack=evil" },
          ),
        ZodError,
      );

      await assert.rejects(
        () =>
          checkoutGitRepository(
            { type: "local", localPath: fixture.repoDir },
            { ref: "nonexistent-branch" },
          ),
        (err: unknown) =>
          err instanceof ServiceError &&
          err.code === "BAD_REQUEST" &&
          err.statusCode === 400,
      );

      let failedCheckoutDir = "";
      await assert.rejects(() =>
        withTemporaryGitCheckout(
          { type: "local", localPath: fixture.repoDir },
          {},
          async ({ checkoutDir }) => {
            failedCheckoutDir = checkoutDir;
            throw new Error("Simulated parsing failure");
          },
        ),
      );
      await assert.rejects(() => fs.stat(failedCheckoutDir));
    } finally {
      await fixture.cleanup();
    }
  });

  it("enforces command timeouts and never leaks credentials in errors", async () => {
    await assert.rejects(
      () =>
        runGitCommand(["-c", "alias.wait=!sleep 1", "wait"], {
          timeoutMs: 25,
          secretValues: ["gho_top_secret_token"],
        }),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "BAD_GATEWAY" &&
        err.message.toLowerCase().includes("timed out") &&
        !err.message.includes("gho_top_secret_token"),
    );

    const secretToken = "gho_never_leak_this_token";
    await assert.rejects(
      () =>
        checkoutGitRepository(
          {
            type: "github",
            owner: "nonexistent-owner",
            name: "nonexistent-repo",
            userId: "user_1",
          },
          { timeoutMs: 2_000 },
          {
            getAccessToken: async () => secretToken,
          },
        ),
      (err: unknown) => {
        assert.ok(err instanceof ServiceError);
        assert.equal(err.message.includes(secretToken), false);
        return true;
      },
    );
  });

  it("runs checkoutAndParseRepository end-to-end on a local Git fixture", async () => {
    const fixture = await createTempFixtureRepo();

    try {
      const snapshot = await checkoutAndParseRepository(
        { type: "local", localPath: fixture.repoDir },
        { checkout: { ref: "feature/greeter" } },
      );

      assert.equal(snapshot.metadata.commitSha, fixture.secondCommitSha);
      assert.equal(snapshot.discoveredFileCount, 2);
      assert.equal(snapshot.diagnostics.length, 0);
      assert.ok(
        snapshot.graph.nodes.some(
          (n) => n.externalKey === "src/greeter.ts::Greeter.greet",
        ),
      );
      assert.ok(
        snapshot.graph.edges.some(
          (e) =>
            e.sourceExternalKey === "src/greeter.ts::Greeter.greet" &&
            e.targetExternalKey === "src/math.ts::add" &&
            e.type === "CALLS",
        ),
      );
    } finally {
      await fixture.cleanup();
    }
  });
});
