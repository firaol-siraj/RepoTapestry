import "server-only";
import { parseTypeScriptFiles } from "@/lib/parsing/ts-ast-parser";
import type { DiscoveredSourceFile } from "@/lib/parsing/source-discovery-service";
import type { ParsedGraphNode } from "@/lib/parsing/graph-types";
import { classifyFileLayer, classifyModuleForFilePath } from "@/lib/architecture/module-classifier";
import type { EvolutionDiff, EvolutionDiffLine, EvolutionInvestigationImpact, EvolutionLayer, EvolutionModule } from "@/lib/evolution/types";

const SYMBOL_KINDS = new Set(["FUNCTION", "METHOD", "CLASS", "INTERFACE", "STRUCT", "ENUM", "VARIABLE", "CONSTANT", "TYPE_ALIAS", "PROPERTY"]);
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const SOURCE_SIZE_LIMIT = 250_000;
const SYMBOL_FILE_LIMIT = 20;
const SYMBOL_TOTAL_SIZE_LIMIT = 1_000_000;

export interface AnalyzedSymbolChange {
  readonly path: string;
  readonly name: string;
  readonly kind: string;
  readonly changeType: "ADDED" | "MODIFIED" | "DELETED";
}

export interface AnalyzedDependencyChange {
  readonly packageName: string;
  readonly changeType: "ADDED" | "REMOVED" | "UPDATED";
  readonly beforeVersion: string | null;
  readonly afterVersion: string | null;
  readonly manifestPath: string;
}

export interface DependencyAnalysis {
  readonly status: "CHECKED" | "UNAVAILABLE";
  readonly changes: readonly AnalyzedDependencyChange[];
}

export function classifyEvolutionModule(filePath: string): EvolutionModule | null {
  const classification = classifyModuleForFilePath(filePath);
  const layer = classifyFileLayer(filePath);
  if (layer === "Unassigned") return null;
  return { name: classification.moduleName, layer: layer as EvolutionLayer };
}

export function summaryGrounded(text: string, files: readonly string[], symbols: readonly string[]): boolean {
  const allowed = new Set([...files, ...symbols]);
  const tokens = [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]!.trim());
  if (tokens.some((token) => !allowed.has(token) && !symbols.some((symbol) => token.endsWith(`.${symbol}`)))) return false;
  const paths = text.match(/(?:[\w.-]+\/)+[\w.-]+\.[\w]+/g) ?? [];
  return paths.every((path) => allowed.has(path));
}

/** Compare the source lines at the citation's original location. A matching
 * snippet elsewhere in the file is not evidence that the cited range stayed
 * unchanged. */
export function citedRangeMatches(
  source: string,
  startLine: number,
  endLine: number,
  snippet: string,
): boolean {
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) return false;
  const normalize = (value: string) => value.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const lines = normalize(source).split("\n");
  return lines.slice(startLine - 1, endLine).join("\n") === normalize(snippet);
}

export function classifyEvolutionInvestigationImpact(input: {
  readonly investigationId: string;
  readonly title: string;
  readonly relevantCitations: readonly { readonly id: string; readonly filePath: string; readonly startLine: number; readonly endLine: number }[];
  readonly changedCitation?: { readonly id: string; readonly filePath: string; readonly startLine: number; readonly endLine: number } | null;
  readonly unavailableCitation?: { readonly id: string; readonly filePath: string; readonly startLine: number; readonly endLine: number } | null;
  readonly unchangedCitation?: { readonly id: string; readonly filePath: string; readonly startLine: number; readonly endLine: number } | null;
  readonly moduleOnlyCitation?: { readonly id: string; readonly filePath: string; readonly startLine: number; readonly endLine: number } | null;
  readonly citationModules: readonly string[];
  readonly changedModules: readonly string[];
}): EvolutionInvestigationImpact | null {
  const changedCitation = input.changedCitation ?? null;
  if (changedCitation) {
    const pathBase = changedCitation.filePath.split("/").at(-1) ?? changedCitation.filePath;
    return {
      id: input.investigationId,
      title: input.title,
      detail: `${pathBase} L${changedCitation.startLine}–${changedCitation.endLine} modified`,
      status: "EVIDENCE_CHANGED",
      citeId: changedCitation.id,
    };
  }
  if (!input.relevantCitations.length) return null;
  if (input.unavailableCitation) {
    return {
      id: input.investigationId,
      title: input.title,
      detail: "Citation content could not be verified at this revision",
      status: "MAY_BE_AFFECTED",
      citeId: input.unavailableCitation.id,
    };
  }
  if (input.moduleOnlyCitation) {
    const moduleName = input.citationModules.find((name) => input.changedModules.includes(name));
    if (moduleName) {
      return {
        id: input.investigationId,
        title: input.title,
        detail: `Cited ranges unchanged; ${moduleName} changed (historical callers not traced)`,
        status: "MAY_BE_AFFECTED",
        citeId: input.moduleOnlyCitation.id,
      };
    }
  }
  if (input.unchangedCitation) {
    return {
      id: input.investigationId,
      title: input.title,
      detail: "Cited source ranges unchanged",
      status: "CITED_CODE_UNCHANGED",
      citeId: input.unchangedCitation.id,
    };
  }
  const relatedModule = input.citationModules.find((name) => input.changedModules.includes(name));
  if (relatedModule) {
    return {
      id: input.investigationId,
      title: input.title,
      detail: `Cited ranges unchanged; ${relatedModule} changed (historical callers not traced)`,
      status: "MAY_BE_AFFECTED",
      citeId: input.relevantCitations[0]?.id,
    };
  }
  return {
    id: input.investigationId,
    title: input.title,
    detail: "Cited source ranges unchanged",
    status: "CITED_CODE_UNCHANGED",
    citeId: input.relevantCitations[0]?.id,
  };
}

function normalizedLines(text: string): string[] {
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
}

function parsePatch(patch: string): { start: number; end: number; lines: EvolutionDiffLine[] }[] {
  const hunks: { start: number; end: number; lines: EvolutionDiffLine[] }[] = [];
  let oldLine = 0;
  let newLine = 0;
  let current: { start: number; end: number; lines: EvolutionDiffLine[] } | null = null;
  for (const row of patch.split(/\r?\n/)) {
    const header = row.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:\s?(.*))?$/);
    if (header) {
      if (current) hunks.push(current);
      oldLine = Number(header[1]);
      newLine = Number(header[3]);
      current = { start: oldLine, end: oldLine + Math.max(0, Number(header[2] ?? 1) - 1), lines: [{ kind: "hunk", text: `@@${header[5] ? ` ${header[5]}` : ""}` }] };
      continue;
    }
    if (!current || row === "\\ No newline at end of file") continue;
    if (row.startsWith("+")) {
      current.lines.push({ kind: "added", newLine, text: row.slice(1) });
      newLine += 1;
    } else if (row.startsWith("-")) {
      current.lines.push({ kind: "deleted", oldLine, text: row.slice(1) });
      oldLine += 1;
    } else if (row.startsWith(" ")) {
      current.lines.push({ kind: "context", oldLine, newLine, text: row.slice(1) });
      oldLine += 1;
      newLine += 1;
    }
  }
  if (current) hunks.push(current);
  return hunks.map((hunk) => ({ ...hunk, lines: hunk.lines.map((line) => ({ ...line })) }));
}

export function relevantDiff(
  files: readonly { path: string; additions: number; deletions: number; patch: string | null }[],
  preferredPath?: string | null,
  preferredRange?: { startLine: number; endLine: number } | null,
): EvolutionDiff | null {
  const ordered = [...files].filter((file) => file.patch).sort((a, b) => (b.additions + b.deletions) - (a.additions + a.deletions));
  const preferred = preferredPath ? ordered.find((file) => file.path === preferredPath) : null;
  const chosen = preferred ?? ordered.find((file) => SOURCE_EXTENSIONS.has(file.path.slice(file.path.lastIndexOf(".")).toLowerCase())) ?? ordered[0];
  if (!chosen?.patch) return null;
  const hunks = parsePatch(chosen.patch);
  const citedHunks = preferredRange ? hunks.filter((hunk) => hunk.start <= preferredRange.endLine && hunk.end >= preferredRange.startLine) : [];
  const lines = (citedHunks.length ? citedHunks : hunks.slice(0, 1)).flatMap((hunk) => hunk.lines);
  return lines.length ? { path: chosen.path, lines } : null;
}

function packageVersions(path: string, text: string): Map<string, string> | null {
  try {
    if (path.endsWith("package.json")) {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      const root = parsed as Record<string, unknown>;
      const result = new Map<string, string>();
      for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
        const group = root[field];
        if (group && typeof group === "object" && !Array.isArray(group)) {
          for (const [name, version] of Object.entries(group)) if (typeof version === "string") result.set(name, version);
        }
      }
      return result;
    }
    if (path.endsWith("package-lock.json") || path.endsWith("npm-shrinkwrap.json")) {
      const parsed: unknown = JSON.parse(text);
      const root = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
      if (!root) return null;
      const result = new Map<string, string>();
      const packages = root.packages;
      if (packages && typeof packages === "object" && !Array.isArray(packages)) {
        for (const [key, value] of Object.entries(packages)) {
          const record = value && typeof value === "object" ? value as Record<string, unknown> : null;
          const match = key.match(/(?:^|\/)node_modules\/(.+)$/);
          if (match && typeof record?.version === "string") result.set(match[1]!, record.version);
        }
      } else {
        const dependencies = root.dependencies;
        if (dependencies && typeof dependencies === "object" && !Array.isArray(dependencies)) {
          for (const [name, value] of Object.entries(dependencies)) {
            const record = value && typeof value === "object" ? value as Record<string, unknown> : null;
            if (typeof record?.version === "string") result.set(name, record.version);
          }
        }
      }
      return result;
    }
    if (path.endsWith("pnpm-lock.yaml")) {
      const result = new Map<string, string>();
      for (const row of text.split(/\r?\n/)) {
        const match = row.match(/^\s{2}['"]?((?:@[^/\s]+\/)?[^@\s:'"]+)@([^:\s]+):\s*$/);
        if (match) result.set(match[1]!, match[2]!);
      }
      return result;
    }
    if (path.endsWith("yarn.lock")) {
      const result = new Map<string, string>();
      let names: string[] = [];
      for (const row of text.split(/\r?\n/)) {
        if (!row.startsWith(" ") && row.endsWith(":")) {
          names = row.slice(0, -1).split(", ").map((entry) => entry.trim().replace(/^['"]|['"]$/g, "").replace(/@[^@]+$/, "")).filter(Boolean);
        } else {
          const version = row.match(/^\s+version\s+['"]?([^'"\s]+)['"]?/);
          if (version) for (const name of names) result.set(name, version[1]!);
        }
      }
      return result;
    }
    return null;
  } catch {
    return null;
  }
}

export function compareDependencyManifests(
  manifests: readonly { path: string; before: string | null; after: string | null }[],
): DependencyAnalysis {
  const supported = manifests.filter((item) => /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(item.path));
  if (!supported.length) return { status: "CHECKED", changes: [] };
  const changes = new Map<string, AnalyzedDependencyChange>();
  for (const manifest of supported) {
    const before = manifest.before === null ? new Map<string, string>() : packageVersions(manifest.path, manifest.before);
    const after = manifest.after === null ? new Map<string, string>() : packageVersions(manifest.path, manifest.after);
    if (!before || !after) return { status: "UNAVAILABLE", changes: [] };
    const names = new Set([...before.keys(), ...after.keys()]);
    for (const packageName of names) {
      const beforeVersion = before.get(packageName) ?? null;
      const afterVersion = after.get(packageName) ?? null;
      if (beforeVersion === afterVersion) continue;
      const changeType = beforeVersion === null ? "ADDED" : afterVersion === null ? "REMOVED" : "UPDATED";
      changes.set(`${packageName}\0${beforeVersion ?? ""}\0${afterVersion ?? ""}`, {
        packageName,
        changeType,
        beforeVersion,
        afterVersion,
        manifestPath: manifest.path,
      });
    }
  }
  return { status: "CHECKED", changes: [...changes.values()] };
}

function sourceFile(path: string, content: string): DiscoveredSourceFile | null {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  if (!SOURCE_EXTENSIONS.has(extension)) return null;
  const byteSize = Buffer.byteLength(content, "utf8");
  return {
    relativePath: path,
    language: extension.includes("js") ? "javascript" : "typescript",
    extension,
    byteSize,
    lineCount: normalizedLines(content).length,
    contentHash: "",
    content,
  };
}

function symbolNodes(nodes: readonly ParsedGraphNode[]): Map<string, ParsedGraphNode> {
  const result = new Map<string, ParsedGraphNode>();
  for (const node of nodes) {
    if (!SYMBOL_KINDS.has(node.kind)) continue;
    const exported = node.metadata?.exported === true;
    const topLevel = !node.qualifiedName.includes(".");
    if (!exported && !topLevel) continue;
    result.set(`${node.filePath}\0${node.qualifiedName}\0${node.kind}`, node);
  }
  return result;
}

export async function compareSourceSymbols(
  files: readonly { path: string; status: "ADDED" | "MODIFIED" | "DELETED"; before: string | null; after: string | null }[],
): Promise<{ readonly status: "CHECKED" | "UNAVAILABLE"; readonly changes: readonly AnalyzedSymbolChange[] }> {
  const sourceFiles = files.filter((file) => sourceFile(file.path, file.before ?? file.after ?? "") !== null);
  if (sourceFiles.length > SYMBOL_FILE_LIMIT) return { status: "UNAVAILABLE", changes: [] };
  if (sourceFiles.some((file) => (file.before ? Buffer.byteLength(file.before, "utf8") : 0) > SOURCE_SIZE_LIMIT || (file.after ? Buffer.byteLength(file.after, "utf8") : 0) > SOURCE_SIZE_LIMIT)) {
    return { status: "UNAVAILABLE", changes: [] };
  }
  const totalBytes = sourceFiles.reduce((sum, file) => sum + Buffer.byteLength(file.before ?? "", "utf8") + Buffer.byteLength(file.after ?? "", "utf8"), 0);
  if (totalBytes > SYMBOL_TOTAL_SIZE_LIMIT) return { status: "UNAVAILABLE", changes: [] };
  const beforeInputs = sourceFiles.flatMap((file) => file.before !== null ? [sourceFile(file.path, file.before)!] : []);
  const afterInputs = sourceFiles.flatMap((file) => file.after !== null ? [sourceFile(file.path, file.after)!] : []);
  const before = symbolNodes((await parseTypeScriptFiles(beforeInputs)).nodes);
  const after = symbolNodes((await parseTypeScriptFiles(afterInputs)).nodes);
  const changes: AnalyzedSymbolChange[] = [];
  for (const [key, node] of after) {
    const previous = before.get(key);
    if (!previous) changes.push({ path: node.filePath, name: node.qualifiedName, kind: node.kind, changeType: "ADDED" });
    else if (previous.contentHash !== node.contentHash) changes.push({ path: node.filePath, name: node.qualifiedName, kind: node.kind, changeType: "MODIFIED" });
  }
  for (const [key, node] of before) if (!after.has(key)) changes.push({ path: node.filePath, name: node.qualifiedName, kind: node.kind, changeType: "DELETED" });
  return { status: "CHECKED", changes };
}
