import "server-only";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  IngestionCancelledError,
  isCancellationError,
  ServiceError,
  throwIfAborted,
} from "@/lib/services/errors";
import { getGitHubAccessTokenForUser } from "@/lib/services/github-integration-service";
import {
  gitCheckoutOptionsSchema,
  gitCheckoutSourceSchema,
  type GitCheckoutOptions,
  type GitCheckoutSource,
} from "@/lib/validation/git-checkout";

const execFileAsync = promisify(execFile);

const COMMIT_SHA_REGEX = /^[0-9a-f]{7,40}$/i;
const MAX_GIT_OUTPUT_BYTES = 2 * 1024 * 1024;

export interface GitCommandResult {
  readonly stdout: string;
  readonly stderr: string;
}

export interface GitCheckoutHandle {
  readonly checkoutDir: string;
  readonly requestedRef: string | null;
  readonly cleanup: () => Promise<void>;
}

export interface GitCheckoutDeps {
  readonly getAccessToken?: (userId: string) => Promise<string>;
  /** Test seam for asserting the exact checkout command and child environment. */
  readonly runGitCommand?: typeof runGitCommand;
}

export interface GitCheckoutRuntimeOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (event: {
    readonly stage: "cloning" | "checkout_complete";
  }) => void;
}

const GIT_SECURITY_CONFIG_ARGS: readonly string[] = [
  "-c",
  "core.symlinks=false",
  "-c",
  "submodule.recurse=false",
  "-c",
  "core.hooksPath=/dev/null",
];

export function buildGitProtocolEnv(
  sourceType: GitCheckoutSource["type"],
  extraEnv: Record<string, string> = {},
): Record<string, string> {
  return {
    ...extraEnv,
    GIT_TERMINAL_PROMPT: "0",
    // Restrict Git transport protocols: only HTTPS for remote GitHub checkouts,
    // and only local file transport for explicit local test fixtures.
    GIT_ALLOW_PROTOCOL: sourceType === "github" ? "https" : "file",
  };
}

export function buildGitCloneArgs(
  sourceType: GitCheckoutSource["type"],
  remoteLocation: string,
  checkoutDir: string,
  ref: string | null,
): string[] {
  return [
    ...GIT_SECURITY_CONFIG_ARGS,
    "clone",
    "--quiet",
    "--depth",
    "1",
    "--single-branch",
    "--no-tags",
    ...(sourceType === "local" ? ["--no-local"] : []),
    ...(ref ? ["--branch", ref] : []),
    "--",
    remoteLocation,
    checkoutDir,
  ];
}

export function buildGitFetchArgs(
  remoteLocation: string,
  ref: string,
): string[] {
  return [
    ...GIT_SECURITY_CONFIG_ARGS,
    "fetch",
    "--depth",
    "1",
    "--no-tags",
    "--",
    remoteLocation,
    ref,
  ];
}

function sanitizeGitMessage(message: string, secretValues: string[]): string {
  let sanitized = message;
  for (const secret of secretValues) {
    if (secret) {
      sanitized = sanitized.split(secret).join("[REDACTED]");
    }
  }
  sanitized = sanitized.replace(/https:\/\/[^@\s]+@github\.com/gi, "https://github.com");
  return sanitized;
}

export async function runGitCommand(
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly timeoutMs?: number;
    readonly env?: Record<string, string>;
    readonly secretValues?: string[];
    readonly signal?: AbortSignal;
  } = {},
): Promise<GitCommandResult> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const secretValues = options.secretValues ?? [];

  throwIfAborted(options.signal, "Git checkout was cancelled.");

  try {
    const { stdout, stderr } = await execFileAsync("git", [...args], {
      cwd: options.cwd,
      timeout: timeoutMs,
      maxBuffer: MAX_GIT_OUTPUT_BYTES,
      shell: false,
      signal: options.signal,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        ...options.env,
      },
    });

    return {
      stdout: typeof stdout === "string" ? stdout : String(stdout),
      stderr: typeof stderr === "string" ? stderr : String(stderr),
    };
  } catch (error) {
    if (options.signal?.aborted || isCancellationError(error)) {
      throw new IngestionCancelledError("Git checkout was cancelled.");
    }

    const err = error as {
      killed?: boolean;
      signal?: string | null;
      code?: string | number | null;
      stderr?: string;
      message?: string;
    };

    if (err.killed || err.code === "ETIMEDOUT" || err.signal === "SIGTERM") {
      throw new ServiceError(
        "BAD_GATEWAY",
        502,
        "Git operation timed out before completion.",
      );
    }

    const rawDetail = sanitizeGitMessage(
      `${err.stderr ?? ""} ${err.message ?? ""}`.toLowerCase(),
      secretValues,
    );

    if (
      rawDetail.includes("could not find remote branch") ||
      rawDetail.includes("remote branch") && rawDetail.includes("not found") ||
      rawDetail.includes("couldn't find remote ref") ||
      rawDetail.includes("pathspec") && rawDetail.includes("did not match")
    ) {
      throw new ServiceError(
        "BAD_REQUEST",
        400,
        "The requested Git reference was not found in the repository.",
      );
    }

    if (
      rawDetail.includes("repository not found") ||
      rawDetail.includes("does not appear to be a git repository") ||
      rawDetail.includes("could not read from remote repository")
    ) {
      throw new ServiceError(
        "NOT_FOUND",
        404,
        "The Git repository could not be found or accessed.",
      );
    }

    if (
      rawDetail.includes("authentication failed") ||
      rawDetail.includes("permission denied")
    ) {
      throw new ServiceError(
        "FORBIDDEN",
        403,
        "Permission denied while accessing the Git repository.",
      );
    }

    throw new ServiceError(
      "BAD_GATEWAY",
      502,
      "Git command failed while preparing repository checkout.",
    );
  }
}

async function createAskPassHelper(token: string): Promise<{
  askPassDir: string;
  askPassPath: string;
  env: Record<string, string>;
}> {
  const askPassDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "repotapestry-askpass-"),
  );
  const askPassPath = path.join(askPassDir, "askpass.sh");

  // Reads credentials strictly from child-process env; never embeds tokens in files, URLs, or CLI args.
  const scriptContent = [
    "#!/bin/sh",
    'case "$1" in',
    '  *Username*) printf "%s\\n" "x-access-token" ;;',
    '  *) printf "%s\\n" "$REPOTAPESTRY_GIT_TOKEN" ;;',
    "esac",
    "",
  ].join("\n");

  await fs.writeFile(askPassPath, scriptContent, { mode: 0o700 });

  return {
    askPassDir,
    askPassPath,
    env: {
      GIT_ASKPASS: askPassPath,
      REPOTAPESTRY_GIT_TOKEN: token,
    },
  };
}

async function resolveLocalSourceUrl(localPath: string): Promise<string> {
  const resolved = path.resolve(localPath);
  let stats;
  try {
    stats = await fs.stat(resolved);
  } catch {
    throw new ServiceError(
      "NOT_FOUND",
      404,
      "Local repository path does not exist.",
    );
  }

  if (!stats.isDirectory()) {
    throw new ServiceError(
      "BAD_REQUEST",
      400,
      "Local repository path must be a directory.",
    );
  }

  return resolved;
}

/**
 * Checks out a Git repository into an unpredictable temporary directory.
 * Callers must invoke `handle.cleanup()` in a `finally` block (or use `withTemporaryGitCheckout`).
 */
export async function checkoutGitRepository(
  rawSource: GitCheckoutSource,
  rawOptions: Partial<GitCheckoutOptions> = {},
  deps: GitCheckoutDeps = {},
  runtimeOptions: GitCheckoutRuntimeOptions = {},
): Promise<GitCheckoutHandle> {
  const source = gitCheckoutSourceSchema.parse(rawSource);
  const options = gitCheckoutOptionsSchema.parse(rawOptions);
  const signal = runtimeOptions.signal;
  const runCommand = deps.runGitCommand ?? runGitCommand;

  throwIfAborted(signal, "Git checkout was cancelled.");

  const checkoutDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "repotapestry-checkout-"),
  );

  let askPassDir: string | null = null;
  let gitEnv: Record<string, string> = {};
  const secretValues: string[] = [];
  let remoteLocation: string;

  try {
    if (source.type === "github") {
      if (source.userId) {
        const getAccessToken = deps.getAccessToken ?? getGitHubAccessTokenForUser;
        const token = await getAccessToken(source.userId);
        throwIfAborted(signal, "Git checkout was cancelled.");
        secretValues.push(token);

        const askPass = await createAskPassHelper(token);
        askPassDir = askPass.askPassDir;
        gitEnv = buildGitProtocolEnv("github", askPass.env);
      } else {
        gitEnv = buildGitProtocolEnv("github", { GIT_TERMINAL_PROMPT: "0" });
      }
      remoteLocation = `https://github.com/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.name)}.git`;
    } else {
      gitEnv = buildGitProtocolEnv("local");
      remoteLocation = await resolveLocalSourceUrl(source.localPath);
    }

    const ref = options.ref ?? null;
    runtimeOptions.onProgress?.({ stage: "cloning" });

    if (ref && COMMIT_SHA_REGEX.test(ref)) {
      await runCommand(
        [...GIT_SECURITY_CONFIG_ARGS, "init", "--quiet", "--", checkoutDir],
        {
          timeoutMs: options.timeoutMs,
          env: gitEnv,
          secretValues,
          signal,
        },
      );
      await runCommand(buildGitFetchArgs(remoteLocation, ref), {
        cwd: checkoutDir,
        timeoutMs: options.timeoutMs,
        env: gitEnv,
        secretValues,
        signal,
      });
      await runCommand(
        [
          ...GIT_SECURITY_CONFIG_ARGS,
          "checkout",
          "--quiet",
          "--detach",
          "FETCH_HEAD",
        ],
        {
          cwd: checkoutDir,
          timeoutMs: options.timeoutMs,
          env: gitEnv,
          secretValues,
          signal,
        },
      );
    } else {
      const cloneArgs = buildGitCloneArgs(
        source.type,
        remoteLocation,
        checkoutDir,
        ref,
      );

      await runCommand(cloneArgs, {
        timeoutMs: options.timeoutMs,
        env: gitEnv,
        secretValues,
        signal,
      });
    }

    if (askPassDir) {
      await fs.rm(askPassDir, { recursive: true, force: true });
      askPassDir = null;
    }

    runtimeOptions.onProgress?.({ stage: "checkout_complete" });

    return {
      checkoutDir,
      requestedRef: ref,
      cleanup: async () => {
        await fs.rm(checkoutDir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (askPassDir) {
      await fs.rm(askPassDir, { recursive: true, force: true }).catch(() => {});
    }
    await fs.rm(checkoutDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Executes `callback` with an isolated temporary Git checkout and guarantees cleanup.
 */
export async function withTemporaryGitCheckout<T>(
  rawSource: GitCheckoutSource,
  rawOptions: Partial<GitCheckoutOptions>,
  callback: (handle: Omit<GitCheckoutHandle, "cleanup">) => Promise<T>,
  deps: GitCheckoutDeps = {},
  runtimeOptions: GitCheckoutRuntimeOptions = {},
): Promise<T> {
  const handle = await checkoutGitRepository(
    rawSource,
    rawOptions,
    deps,
    runtimeOptions,
  );
  try {
    return await callback({
      checkoutDir: handle.checkoutDir,
      requestedRef: handle.requestedRef,
    });
  } finally {
    await handle.cleanup();
  }
}
