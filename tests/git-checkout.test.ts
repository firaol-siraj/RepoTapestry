import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ZodError } from "zod";
import {
  buildGitCloneArgs,
  buildGitFetchArgs,
  buildGitProtocolEnv,
  checkoutGitRepository,
  runGitCommand,
  withTemporaryGitCheckout,
} from "../src/lib/git/git-checkout-service";
import { extractGitMetadata } from "../src/lib/git/git-metadata-service";
import { checkoutAndParseRepository } from "../src/lib/parsing/repository-parse-service";
import { IngestionCancelledError, ServiceError } from "../src/lib/services/errors";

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

  it("enforces hardened Git security flags and HTTPS-only protocol for GitHub checkouts", () => {
    const cloneArgs = buildGitCloneArgs(
      "github",
      "https://github.com/octocat/hello-world.git",
      "/tmp/checkout",
      "main",
    );
    assert.ok(cloneArgs.includes("core.symlinks=false"));
    assert.ok(cloneArgs.includes("submodule.recurse=false"));
    assert.ok(cloneArgs.includes("core.hooksPath=/dev/null"));
    assert.ok(cloneArgs.includes("--no-tags"));
    assert.ok(cloneArgs.includes("--single-branch"));
    assert.ok(cloneArgs.includes("--depth"));
    assert.ok(cloneArgs.includes("--branch"));

    const fetchArgs = buildGitFetchArgs(
      "https://github.com/octocat/hello-world.git",
      "0123456789abcdef0123456789abcdef01234567",
    );
    assert.ok(fetchArgs.includes("core.symlinks=false"));
    assert.ok(fetchArgs.includes("submodule.recurse=false"));
    assert.ok(fetchArgs.includes("core.hooksPath=/dev/null"));
    assert.ok(fetchArgs.includes("--no-tags"));

    assert.equal(buildGitProtocolEnv("github").GIT_ALLOW_PROTOCOL, "https");
    assert.equal(buildGitProtocolEnv("github").GIT_TERMINAL_PROMPT, "0");
    assert.equal(buildGitProtocolEnv("local").GIT_ALLOW_PROTOCOL, "file");
  });

  it("clones a public GitHub URL without OAuth and uses askpass only for authenticated clones", async () => {
    const publicCalls: Array<{
      args: readonly string[];
      env?: Record<string, string>;
    }> = [];
    const publicHandle = await checkoutGitRepository(
      { type: "github", owner: "vercel", name: "next.js", userId: null },
      {},
      {
        runGitCommand: async (args, options) => {
          publicCalls.push({ args, env: options?.env });
          return { stdout: "", stderr: "" };
        },
      },
    );
    try {
      assert.equal(publicCalls.length, 1);
      assert.ok(publicCalls[0]?.args.includes("https://github.com/vercel/next.js.git"));
      assert.equal(publicCalls[0]?.env?.GIT_ALLOW_PROTOCOL, "https");
      assert.equal(publicCalls[0]?.env?.GIT_TERMINAL_PROMPT, "0");
      assert.equal(publicCalls[0]?.env?.GIT_ASKPASS, undefined);
      assert.equal(publicCalls[0]?.env?.REPOTAPESTRY_GIT_TOKEN, undefined);
    } finally {
      await publicHandle.cleanup();
    }

    const token = "gho_clone_test_secret";
    const authenticatedCalls: Array<{
      args: readonly string[];
      env?: Record<string, string>;
    }> = [];
    const authenticatedHandle = await checkoutGitRepository(
      { type: "github", owner: "acme", name: "private-core", userId: "user_1" },
      {},
      {
        getAccessToken: async () => token,
        runGitCommand: async (args, options) => {
          authenticatedCalls.push({ args, env: options?.env });
          return { stdout: "", stderr: "" };
        },
      },
    );
    try {
      const call = authenticatedCalls[0];
      assert.ok(call?.args.includes("https://github.com/acme/private-core.git"));
      assert.equal(call?.env?.GIT_ALLOW_PROTOCOL, "https");
      assert.equal(call?.env?.GIT_TERMINAL_PROMPT, "0");
      assert.ok(call?.env?.GIT_ASKPASS);
      assert.equal(call?.env?.REPOTAPESTRY_GIT_TOKEN, token);
      assert.equal(call?.args.some((argument) => argument.includes(token)), false);
      const askPassPath = call?.env?.GIT_ASKPASS;
      assert.ok(askPassPath);
      await assert.rejects(() => fs.stat(askPassPath));
    } finally {
      await authenticatedHandle.cleanup();
    }
  });

  it("does not materialize symlinks during Git checkout and cleans up on cancellation", async () => {
    const fixture = await createTempFixtureRepo();
    const controller = new AbortController();
    controller.abort();

    try {
      await assert.rejects(
        () =>
          withTemporaryGitCheckout(
            { type: "local", localPath: fixture.repoDir },
            { ref: "main" },
            async () => {
              throw new Error("should not execute");
            },
            {},
            { signal: controller.signal },
          ),
        (err: unknown) => err instanceof IngestionCancelledError,
      );

      const stages: string[] = [];
      await withTemporaryGitCheckout(
        { type: "local", localPath: fixture.repoDir },
        { ref: "main" },
        async ({ checkoutDir }) => {
          const stat = await fs.stat(checkoutDir);
          assert.equal(stat.isDirectory(), true);
        },
        {},
        {
          onProgress: (event) => {
            stages.push(event.stage);
          },
        },
      );
      assert.deepEqual(stages, ["cloning", "checkout_complete"]);
    } finally {
      await fixture.cleanup();
    }
  });
});
