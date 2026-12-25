import "server-only";
import { createHash } from "node:crypto";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import ts from "typescript";
import type { GraphNodeKind } from "@/generated/prisma/enums";
import type {
  EdgeConfidence,
  ParsedFileDiagnostic,
  ParsedGraphEdge,
  ParsedGraphNode,
  ResolutionStatus,
} from "@/lib/parsing/graph-types";
import type { DiscoveredSourceFile } from "@/lib/parsing/source-discovery-service";
import { isCancellationError, throwIfAborted } from "@/lib/services/errors";

export interface TsAstParseResult {
  readonly nodes: readonly ParsedGraphNode[];
  readonly edges: readonly ParsedGraphEdge[];
  readonly diagnostics: readonly ParsedFileDiagnostic[];
  readonly diagnosticsOmittedCount: number;
}

export interface TypeScriptParserOptions {
  readonly signal?: AbortSignal;
  readonly baseUrl?: string;
  readonly pathAliases?: Readonly<Record<string, readonly string[]>>;
  readonly maxAstNodesPerFile?: number;
  readonly maxAstDepth?: number;
  readonly maxTotalAstNodes?: number;
}

interface ParsedImportBinding {
  readonly localName: string;
  readonly importedName: string; // "default" for default import, "*" for namespace, or named export
  readonly targetExternalKey: string;
  readonly targetFilePath: string | null;
  readonly commonJs?: boolean;
}

interface FileSymbolIndex {
  readonly filePath: string;
  readonly topLevelByName: Map<string, string[]>; // symbolName -> external keys
  readonly exportedByName: Map<string, string[]>; // exportedName -> external keys
  readonly defaultExportKey: string | null;
  readonly importsByLocalName: Map<string, ParsedImportBinding>;
  readonly classMethodsByClassKey: Map<string, Map<string, string[]>>;
  readonly namespaceExports: Map<string, string>;
  readonly objectMethodsByObjectKey: Map<string, Map<string, string[]>>;
  readonly objectPropertiesByObjectKey: Map<string, Map<string, string>>;
  readonly classInstanceTypeNames: Map<string, string>;
  readonly classInstanceClassKeys: Map<string, string>;
  readonly nestedByParent: Map<string, Map<string, string[]>>;
}

interface PendingReExport {
  readonly filePath: string;
  readonly targetFilePath: string | null;
  readonly importedName: string;
  readonly exportedName: string;
  readonly sourceLine: number;
  readonly local?: boolean;
  readonly namespaceExport?: boolean;
  readonly exportAll?: boolean;
}

export class SourceAnalysisBudgetError extends Error {
  constructor(message: string, readonly scope: "file" | "repository" = "file") {
    super(message);
    this.name = "SourceAnalysisBudgetError";
  }
}

interface PendingBodyAnalysis {
  readonly filePath: string;
  readonly ownerExternalKey: string;
  readonly ownerClassKey: string | null;
  readonly ownerObjectKey?: string;
  readonly node: ts.Node;
  readonly sourceFile: ts.SourceFile;
}

interface PendingHeritageAnalysis {
  readonly filePath: string;
  readonly sourceKey: string;
  readonly clause: ts.HeritageClause;
}

interface PendingTypeReferenceAnalysis {
  readonly filePath: string;
  readonly sourceKey: string;
  readonly node: ts.Node;
}

const RESOLVABLE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

function getScriptKind(extension: string): ts.ScriptKind {
  switch (extension.toLowerCase()) {
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".jsx":
      return ts.ScriptKind.JSX;
    case ".js":
    case ".mjs":
    case ".cjs":
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TS;
  }
}

function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function boundedText(text: string, maxLength: number): string {
  return text.length <= maxLength ? text : `${text.slice(0, Math.max(0, maxLength - 1))}…`;
}

function compareStableText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function addKeyToNameMap(map: Map<string, string[]>, name: string, key: string) {
  const current = map.get(name) ?? [];
  if (!current.includes(key)) current.push(key);
  map.set(name, current);
}

function chooseStaticTarget(keys: readonly string[] | undefined, nodes: readonly ParsedGraphNode[]): string | null {
  if (!keys?.length) return null;
  if (keys.length === 1) return keys[0]!;
  const implemented = keys.filter((key) => {
    const node = nodes.find((candidate) => candidate.externalKey === key);
    return node?.metadata?.hasImplementation === true;
  });
  return implemented.length === 1 ? implemented[0]! : null;
}

async function assertAstWithinBudget(
  root: ts.Node,
  options: {
    readonly signal?: AbortSignal;
    readonly maxNodes: number;
    readonly maxDepth: number;
  },
): Promise<number> {
  const stack: Array<{ node: ts.Node; depth: number }> = [
    { node: root, depth: 0 },
  ];
  let visited = 0;
  while (stack.length > 0) {
    if ((visited & 0x1ff) === 0) {
      await setImmediate();
      throwIfAborted(options.signal, "Repository parsing was cancelled.");
    }
    const current = stack.pop()!;
    visited += 1;
    if (visited > options.maxNodes) {
      throw new SourceAnalysisBudgetError("Source file exceeded the AST node safety limit.");
    }
    if (current.depth > options.maxDepth) {
      throw new SourceAnalysisBudgetError("Source file exceeded the AST nesting safety limit.");
    }
    const children: ts.Node[] = [];
    ts.forEachChild(current.node, (child) => {
      children.push(child);
    });
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push({ node: children[index]!, depth: current.depth + 1 });
    }
  }
  return visited;
}

async function visitAstCooperatively(
  root: ts.Node,
  signal: AbortSignal | undefined,
  visitor: (node: ts.Node) => boolean | void,
): Promise<void> {
  const stack: ts.Node[] = [root];
  let visited = 0;
  while (stack.length > 0) {
    if ((visited & 0x1ff) === 0) {
      await setImmediate();
      throwIfAborted(signal, "Repository parsing was cancelled.");
    }
    const node = stack.pop()!;
    visited += 1;
    if (visitor(node) === false) continue;
    const children: ts.Node[] = [];
    ts.forEachChild(node, (child) => { children.push(child); });
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push(children[index]!);
    }
  }
}

function getLineSpan(sourceFile: ts.SourceFile, node: ts.Node) {
  const start = sourceFile.getLineAndCharacterOfPosition(
    node.getStart(sourceFile),
  );
  const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd());
  return {
    startLine: start.line + 1,
    startColumn: start.character + 1,
    endLine: end.line + 1,
    endColumn: end.character + 1,
  };
}

function extractConciseSignature(
  sourceFile: ts.SourceFile,
  node: ts.Node,
): string | null {
  const body = "body" in node ? (node as ts.FunctionLikeDeclaration).body : undefined;
  const start = node.getStart(sourceFile);
  const end = body ? body.getStart(sourceFile) : node.getEnd();
  const raw = sourceFile.text.slice(start, end).trim();
  if (!raw) {
    return null;
  }
  const header = raw.replace(/\s+/g, " ").trim();
  return header.length > 512 ? `${header.slice(0, 509)}...` : header;
}

function extractStructuredSignature(node: ts.Node): Record<string, unknown> {
  const callable = node as ts.FunctionLikeDeclaration;
  const parameters = Array.isArray(callable.parameters)
    ? callable.parameters.slice(0, 32).map((parameter) => ({
        name: parameter.name.getText().slice(0, 128),
        type: parameter.type?.getText().slice(0, 240) ?? null,
        optional: Boolean(parameter.questionToken || parameter.initializer),
        rest: Boolean(parameter.dotDotDotToken),
      }))
    : [];
  return {
    parameters,
    parametersTruncated: Array.isArray(callable.parameters) && callable.parameters.length > 32,
    returnType: callable.type?.getText().slice(0, 240) ?? null,
  };
}

function hasModifier(
  node: ts.Node,
  kind: ts.SyntaxKind,
): boolean {
  if (!ts.canHaveModifiers(node)) {
    return false;
  }
  const modifiers = ts.getModifiers(node);
  return Boolean(modifiers?.some((m) => m.kind === kind));
}

function isJsxNode(node: ts.Node | undefined): boolean {
  if (!node) return false;
  if (
    ts.isJsxElement(node) ||
    ts.isJsxSelfClosingElement(node) ||
    ts.isJsxFragment(node)
  ) {
    return true;
  }
  if (ts.isParenthesizedExpression(node)) {
    return isJsxNode(node.expression);
  }
  if (ts.isConditionalExpression(node)) {
    return isJsxNode(node.whenTrue) || isJsxNode(node.whenFalse);
  }
  if (ts.isBinaryExpression(node) && (
    node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
    node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
    node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
  )) {
    return isJsxNode(node.right) || isJsxNode(node.left);
  }
  return false;
}

function containsJsxReturn(body: ts.Node | undefined): boolean {
  if (!body) return false;
  if (!ts.isBlock(body)) {
    return isJsxNode(body);
  }
  const stack: ts.Node[] = [body];
  let visited = 0;
  while (stack.length > 0 && visited < 2_000) {
    const current = stack.pop()!;
    visited += 1;
    if (ts.isReturnStatement(current) && isJsxNode(current.expression)) {
      return true;
    }
    if (current !== body && (ts.isFunctionLike(current) || ts.isClassLike(current))) {
      continue;
    }
    ts.forEachChild(current, (child) => {
      stack.push(child);
    });
  }
  return false;
}

function isComponentIdentifierName(name: string | undefined, isDefault = false): boolean {
  if (!name) return isDefault;
  if (isDefault && name === "default") return true;
  return /^[A-Z][A-Za-z0-9_]*$/.test(name);
}

function isReactComponentClass(stmt: ts.ClassDeclaration | ts.ClassExpression): boolean {
  const heritage = stmt.heritageClauses ?? [];
  for (const clause of heritage) {
    if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
    for (const typeExpr of clause.types) {
      const exprText = typeExpr.expression.getText();
      if (
        exprText === "Component" ||
        exprText === "PureComponent" ||
        exprText === "React.Component" ||
        exprText === "React.PureComponent"
      ) {
        return true;
      }
    }
  }
  for (const member of stmt.members) {
    if (
      ts.isMethodDeclaration(member) &&
      ts.isIdentifier(member.name) &&
      member.name.text === "render" &&
      containsJsxReturn(member.body)
    ) {
      return true;
    }
  }
  return false;
}

function getRuntimeFunctionLike(node: ts.Node): ts.FunctionLikeDeclaration | null {
  return ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) || ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)
    ? node
    : null;
}

interface ModuleResolutionOptions {
  readonly baseUrl?: string;
  readonly pathAliases?: Readonly<Record<string, readonly string[]>>;
}

function resolveImportTarget(
  fromFilePath: string,
  specifier: string,
  knownFilePaths: ReadonlySet<string>,
  options: ModuleResolutionOptions = {},
): { externalKey: string; filePath: string | null; isExternal: boolean } {
  if (specifier.length > 512) {
    const key = `unresolved::${fromFilePath}::${hashText(specifier).slice(0, 24)}`;
    return { externalKey: key, filePath: null, isExternal: false };
  }
  let candidates: string[] = [];
  let internalSpecifier = specifier.startsWith(".");
  if (specifier.startsWith(".")) {
    candidates = [path.posix.normalize(path.posix.join(path.posix.dirname(fromFilePath), specifier))];
  } else {
    const aliases = Object.entries(options.pathAliases ?? {})
      .map(([pattern, targets]) => {
        const starAt = pattern.indexOf("*");
        if (starAt < 0) {
          return pattern === specifier
            ? { pattern, targets, wildcard: null as string | null, score: pattern.length }
            : null;
        }
        if (pattern.indexOf("*", starAt + 1) >= 0) return null;
        const prefix = pattern.slice(0, starAt);
        const suffix = pattern.slice(starAt + 1);
        if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) return null;
        if (specifier.length < prefix.length + suffix.length) return null;
        return {
          pattern,
          targets,
          wildcard: specifier.slice(prefix.length, specifier.length - suffix.length),
          score: prefix.length + suffix.length,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      .sort((a, b) => b.score - a.score || compareStableText(a.pattern, b.pattern));

    if (aliases.length > 0) {
      internalSpecifier = true;
      const bestScore = aliases[0]!.score;
      const best = aliases.filter((entry) => entry.score === bestScore);
      if (best.length === 1) {
        const match = best[0]!;
        candidates = match.targets.map((target) => {
          const expanded = match.wildcard === null
            ? target
            : target.replace("*", match.wildcard);
          return path.posix.normalize(path.posix.join(options.baseUrl ?? ".", expanded));
        });
      }
    } else if (options.baseUrl) {
      candidates = [path.posix.normalize(path.posix.join(options.baseUrl, specifier))];
    }
  }

  if (candidates.length === 0) {
    return {
      externalKey: internalSpecifier ? `unresolved::${fromFilePath}::${specifier}` : `external::${specifier}`,
      filePath: null,
      isExternal: !internalSpecifier,
    };
  }

  const resolved = new Set<string>();
  for (const candidate of candidates) {
    if (knownFilePaths.has(candidate)) resolved.add(candidate);
    const withoutJsExt = candidate.replace(/\.(mjs|cjs|js|jsx)$/i, "");
    const hasExtension = /\.[A-Za-z0-9]+$/.test(candidate);
    if (!hasExtension || withoutJsExt !== candidate) {
      for (const ext of RESOLVABLE_EXTENSIONS) {
        const moduleCandidate = `${withoutJsExt}${ext}`;
        if (knownFilePaths.has(moduleCandidate)) resolved.add(moduleCandidate);
      }
    }
    for (const ext of RESOLVABLE_EXTENSIONS) {
      const indexCandidate = path.posix.join(candidate, `index${ext}`);
      if (knownFilePaths.has(indexCandidate)) resolved.add(indexCandidate);
    }
  }

  if (resolved.size === 1) {
    const filePath = [...resolved][0]!;
    return { externalKey: filePath, filePath, isExternal: false };
  }

  const unresolvedInternal = internalSpecifier || (Boolean(options.baseUrl) && resolved.size > 0);

  return {
    externalKey: unresolvedInternal ? `unresolved::${fromFilePath}::${specifier}` : `external::${specifier}`,
    filePath: null,
    isExternal: !unresolvedInternal,
  };
}

function getPropertyNameText(
  name: ts.PropertyName | ts.BindingName | undefined,
  sourceFile: ts.SourceFile,
): string | null {
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name)) {
    return name.getText(sourceFile);
  }
  return null;
}

function getBindingIdentifiers(
  name: ts.BindingName,
  sourceFile: ts.SourceFile,
  pathParts: readonly string[] = [],
): Array<{ identifier: ts.Identifier; bindingPath: string[] }> {
  if (ts.isIdentifier(name)) return [{ identifier: name, bindingPath: [...pathParts] }];
  const result: Array<{ identifier: ts.Identifier; bindingPath: string[] }> = [];
  if (ts.isObjectBindingPattern(name)) {
    for (const element of name.elements) {
      const property = element.propertyName
        ? getPropertyNameText(element.propertyName, sourceFile)
        : ts.isIdentifier(element.name)
          ? element.name.text
          : null;
      result.push(...getBindingIdentifiers(
        element.name,
        sourceFile,
        property ? [...pathParts, property] : [...pathParts],
      ));
    }
  } else if (ts.isArrayBindingPattern(name)) {
    for (const [index, element] of name.elements.entries()) {
      if (ts.isOmittedExpression(element)) continue;
      result.push(...getBindingIdentifiers(element.name, sourceFile, [...pathParts, String(index)]));
    }
  }
  return result;
}

/**
 * Parses discovered TypeScript and JavaScript source files using the TypeScript compiler API
 * into normalized graph nodes and edges.
 */
export async function parseTypeScriptFiles(
  files: readonly DiscoveredSourceFile[],
  options: TypeScriptParserOptions = {},
): Promise<TsAstParseResult> {
  throwIfAborted(options.signal, "Repository parsing was cancelled.");
  const maxAstNodesPerFile = Math.min(250_000, Math.max(1, Math.floor(options.maxAstNodesPerFile ?? 100_000)));
  const maxAstDepth = Math.min(1_024, Math.max(1, Math.floor(options.maxAstDepth ?? 512)));
  const maxTotalAstNodes = Math.min(3_000_000, Math.max(1, Math.floor(options.maxTotalAstNodes ?? 1_500_000)));
  const nodes: ParsedGraphNode[] = [];
  const edges: ParsedGraphEdge[] = [];
  const diagnostics: ParsedFileDiagnostic[] = [];
  const pendingReExports: PendingReExport[] = [];
  let diagnosticsOmittedCount = 0;
  let totalAstNodes = 0;

  function addDiagnostic(diagnostic: ParsedFileDiagnostic) {
    const bounded = { ...diagnostic, message: boundedText(diagnostic.message, 500) };
    if (diagnostics.length < 1_000) diagnostics.push(bounded);
    else diagnosticsOmittedCount += 1;
  }

  const knownFilePaths = new Set(files.map((f) => f.relativePath));
  const externalModuleKeys = new Set<string>();
  const fileIndexMap = new Map<string, FileSymbolIndex>();
  const graphNodeByKey = new Map<string, ParsedGraphNode>();
  const parentBySymbolKey = new Map<string, string>();
  const callableDeclarationByKey = new Map<string, ts.FunctionLikeDeclaration>();
  const invokedCallbackParameters = new Map<string, ReadonlySet<string>>();

  const pendingBodies: PendingBodyAnalysis[] = [];
  const pendingHeritage: PendingHeritageAnalysis[] = [];
  const pendingTypeRefs: PendingTypeReferenceAnalysis[] = [];

  function ensureExternalModuleNode(externalKey: string, specifier: string) {
    if (externalModuleKeys.has(externalKey)) {
      return;
    }
    externalModuleKeys.add(externalKey);
    const externalNode: ParsedGraphNode = {
      externalKey,
      kind: "MODULE",
      name: boundedText(specifier, 256),
      qualifiedName: boundedText(specifier, 256),
      filePath: externalKey,
      language: "external",
      startLine: null,
      endLine: null,
      startColumn: null,
      endColumn: null,
      signature: null,
      contentHash: null,
      metadata: { external: !externalKey.startsWith("unresolved::"), unresolved: externalKey.startsWith("unresolved::"), specifier: boundedText(specifier, 512) },
    };
    nodes.push(externalNode);
    graphNodeByKey.set(externalKey, externalNode);
  }

  // Pass 1: Parse each file, emit FILE and declaration nodes, CONTAINS & IMPORTS edges, and index symbols.
  for (const file of [...files].sort((a, b) => compareStableText(a.relativePath, b.relativePath))) {
    throwIfAborted(options.signal, "Repository parsing was cancelled.");
    try {
      const sourceFile = ts.createSourceFile(
        file.relativePath,
        file.content,
        ts.ScriptTarget.Latest,
        true,
        getScriptKind(file.extension),
      );

      const astNodeCount = await assertAstWithinBudget(sourceFile, {
        signal: options.signal,
        maxNodes: maxAstNodesPerFile,
        maxDepth: maxAstDepth,
      });
      totalAstNodes += astNodeCount;
      if (totalAstNodes > maxTotalAstNodes) {
      throw new SourceAnalysisBudgetError("Repository exceeded the total AST node safety limit.", "repository");
      }

      const parseDiagnostics = (
        sourceFile as ts.SourceFile & {
          parseDiagnostics?: readonly ts.DiagnosticWithLocation[];
        }
      ).parseDiagnostics;

      if (parseDiagnostics && parseDiagnostics.length > 0) {
        for (const diag of parseDiagnostics.slice(0, 5)) {
          const message = ts.flattenDiagnosticMessageText(diag.messageText, " ");
          addDiagnostic({
            filePath: file.relativePath,
            message,
          });
        }
      }

      const fileIndex: FileSymbolIndex = {
        filePath: file.relativePath,
        topLevelByName: new Map(),
        exportedByName: new Map(),
        defaultExportKey: null,
        importsByLocalName: new Map(),
        classMethodsByClassKey: new Map(),
        namespaceExports: new Map(),
        objectMethodsByObjectKey: new Map(),
        objectPropertiesByObjectKey: new Map(),
        classInstanceTypeNames: new Map(),
        classInstanceClassKeys: new Map(),
        nestedByParent: new Map(),
      };
      let defaultExportKey: string | null = null;

      const fileImportsMetadata: Array<{
        specifier: string;
        resolvedTarget: string;
        isExternal: boolean;
      }> = [];
      let importsOmittedCount = 0;
      const recordFileImport = (item: { specifier: string; resolvedTarget: string; isExternal: boolean }) => {
        if (fileImportsMetadata.length < 2_000) {
          fileImportsMetadata.push({ ...item, specifier: boundedText(item.specifier, 512) });
        } else {
          importsOmittedCount += 1;
        }
      };
      const moduleKinds = new Set<"esm" | "commonjs">();

      const usedKeysInFile = new Set<string>([file.relativePath]);

      function allocateExternalKey(qualifiedName: string, kind: GraphNodeKind, nodeText: string): string {
        const base = `${file.relativePath}::${qualifiedName}`;
        if (!usedKeysInFile.has(base)) {
          usedKeysInFile.add(base);
          return base;
        }
        const collisionBase = `${base}#${kind}:${hashText(nodeText).slice(0, 16)}`;
        let disambiguated = collisionBase;
        let ordinal = 2;
        while (usedKeysInFile.has(disambiguated)) {
          disambiguated = `${collisionBase}:${ordinal}`;
          ordinal += 1;
        }
        usedKeysInFile.add(disambiguated);
        return disambiguated;
      }

      function addDeclarationNode(params: {
        kind: GraphNodeKind;
        name: string;
        qualifiedName: string;
        parentExternalKey: string;
        astNode: ts.Node;
        isExported: boolean;
        isDefault: boolean;
        extraMeta?: Record<string, unknown>;
      }): string {
        if (params.isExported) moduleKinds.add("esm");
        const span = getLineSpan(sourceFile, params.astNode);
        const nodeText = params.astNode.getText(sourceFile);
        const externalKey = allocateExternalKey(
          params.qualifiedName,
          params.kind,
          nodeText,
        );
        const graphNode: ParsedGraphNode = {
          externalKey,
          kind: params.kind,
          name: params.name,
          qualifiedName: params.qualifiedName,
          filePath: file.relativePath,
          language: file.language,
          startLine: span.startLine,
          endLine: span.endLine,
          startColumn: span.startColumn,
          endColumn: span.endColumn,
          signature: extractConciseSignature(sourceFile, params.astNode),
          contentHash: hashText(nodeText),
          metadata: {
            exported: params.isExported,
            defaultExport: params.isDefault,
            hasImplementation: "body" in params.astNode && Boolean((params.astNode as ts.FunctionLikeDeclaration).body),
            ...extractStructuredSignature(params.astNode),
            ...params.extraMeta,
          },
        };
        nodes.push(graphNode);
        graphNodeByKey.set(externalKey, graphNode);
        parentBySymbolKey.set(externalKey, params.parentExternalKey);
        const callable = getRuntimeFunctionLike(params.astNode)
          ? getRuntimeFunctionLike(params.astNode)
          : ts.isVariableDeclaration(params.astNode) && params.astNode.initializer &&
              (ts.isArrowFunction(params.astNode.initializer) || ts.isFunctionExpression(params.astNode.initializer))
            ? params.astNode.initializer
            : ts.isPropertyAssignment(params.astNode) &&
                (ts.isArrowFunction(params.astNode.initializer) || ts.isFunctionExpression(params.astNode.initializer))
              ? params.astNode.initializer
              : null;
        if (callable) callableDeclarationByKey.set(externalKey, callable);

        edges.push({
          sourceExternalKey: params.parentExternalKey,
          targetExternalKey: externalKey,
          type: "CONTAINS",
          metadata: {
            sourceFilePath: file.relativePath,
            sourceLine: span.startLine,
            confidence: "confirmed" satisfies EdgeConfidence,
            resolutionStatus: "resolved" satisfies ResolutionStatus,
          },
        });

        if (params.parentExternalKey === file.relativePath) {
          addKeyToNameMap(fileIndex.topLevelByName, params.name, externalKey);
          const exportedName = params.isDefault ? "default" : params.name;
          if (params.isExported) {
            addKeyToNameMap(fileIndex.exportedByName, exportedName, externalKey);
            edges.push({
              sourceExternalKey: file.relativePath,
              targetExternalKey: externalKey,
              type: "EXPORTS",
              metadata: {
                exportedName,
                sourceFilePath: file.relativePath,
                sourceLine: span.startLine,
                default: params.isDefault,
                confidence: "confirmed" satisfies EdgeConfidence,
                resolutionStatus: "resolved" satisfies ResolutionStatus,
              },
            });
          }
          if (params.isDefault && !defaultExportKey) {
            defaultExportKey = externalKey;
          }
        } else {
          const children = fileIndex.nestedByParent.get(params.parentExternalKey) ?? new Map<string, string[]>();
          addKeyToNameMap(children, params.name, externalKey);
          fileIndex.nestedByParent.set(params.parentExternalKey, children);
        }

        return externalKey;
      }

      function addObjectLiteralMembers(
        object: ts.ObjectLiteralExpression,
        objectKey: string,
        qualifiedName: string,
      ) {
        const objectMethodMap = fileIndex.objectMethodsByObjectKey.get(objectKey) ?? new Map<string, string[]>();
        fileIndex.objectMethodsByObjectKey.set(objectKey, objectMethodMap);
        const objectPropertyMap = fileIndex.objectPropertiesByObjectKey.get(objectKey) ?? new Map<string, string>();
        fileIndex.objectPropertiesByObjectKey.set(objectKey, objectPropertyMap);
        for (const member of object.properties) {
          const memberName = "name" in member ? getPropertyNameText(member.name, sourceFile) : null;
          if (!memberName) continue;
          const memberQualifiedName = `${qualifiedName}.${memberName}`;
          if (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) {
            const methodKey = addDeclarationNode({
              kind: "METHOD",
              name: memberName,
              qualifiedName: memberQualifiedName,
              parentExternalKey: objectKey,
              astNode: member,
              isExported: false,
              isDefault: false,
              extraMeta: { objectMethod: true, hasImplementation: Boolean(member.body) },
            });
            addKeyToNameMap(objectMethodMap, memberName, methodKey);
            if (member.body) pendingBodies.push({
              filePath: file.relativePath,
              ownerExternalKey: methodKey,
              ownerClassKey: null,
              ownerObjectKey: objectKey,
              node: member.body,
              sourceFile,
            });
          } else if (ts.isPropertyAssignment(member)) {
            const isCallable = ts.isArrowFunction(member.initializer) || ts.isFunctionExpression(member.initializer);
            const propertyKey = addDeclarationNode({
              kind: isCallable ? "FUNCTION" : "PROPERTY",
              name: memberName,
              qualifiedName: memberQualifiedName,
              parentExternalKey: objectKey,
              astNode: member,
              isExported: false,
              isDefault: false,
              extraMeta: isCallable ? { objectMethod: true, hasImplementation: true } : undefined,
            });
            objectPropertyMap.set(memberName, propertyKey);
            if (isCallable) addKeyToNameMap(objectMethodMap, memberName, propertyKey);
            if (isCallable) pendingBodies.push({
              filePath: file.relativePath,
              ownerExternalKey: propertyKey,
              ownerClassKey: null,
              ownerObjectKey: objectKey,
              node: member.initializer,
              sourceFile,
            });
            if (ts.isObjectLiteralExpression(member.initializer)) {
              addObjectLiteralMembers(member.initializer, propertyKey, memberQualifiedName);
            }
          } else if (ts.isShorthandPropertyAssignment(member)) {
            addDeclarationNode({
              kind: "PROPERTY",
              name: memberName,
              qualifiedName: memberQualifiedName,
              parentExternalKey: objectKey,
              astNode: member,
              isExported: false,
              isDefault: false,
              extraMeta: { shorthand: true },
            });
          }
        }
      }

      function recordCommonJsImport(decl: ts.VariableDeclaration, name: string, importedName: string, scopeParentKey: string) {
        if (scopeParentKey !== file.relativePath || !decl.initializer || !ts.isCallExpression(decl.initializer)) return;
        if (!ts.isIdentifier(decl.initializer.expression) || decl.initializer.expression.text !== "require") return;
        const firstArgument = decl.initializer.arguments[0];
        if (!firstArgument || !ts.isStringLiteral(firstArgument)) return;
        const specifier = firstArgument.text;
        moduleKinds.add("commonjs");
        const resolved = resolveImportTarget(file.relativePath, specifier, knownFilePaths, options);
        if (resolved.filePath === null) ensureExternalModuleNode(resolved.externalKey, specifier);
        recordFileImport({ specifier, resolvedTarget: resolved.externalKey, isExternal: resolved.isExternal });
        const unresolvedImport = resolved.externalKey.startsWith("unresolved::");
        edges.push({
          sourceExternalKey: file.relativePath,
          targetExternalKey: resolved.externalKey,
          type: "IMPORTS",
          metadata: {
            specifier: boundedText(specifier, 512),
            commonJs: true,
            sourceFilePath: file.relativePath,
            sourceLine: getLineSpan(sourceFile, decl).startLine,
            confidence: (unresolvedImport ? "possible" : "confirmed") satisfies EdgeConfidence,
            resolutionStatus: (unresolvedImport ? "unresolved" : "resolved") satisfies ResolutionStatus,
          },
        });
        fileIndex.importsByLocalName.set(name, {
          localName: name,
          importedName,
          targetExternalKey: resolved.externalKey,
          targetFilePath: resolved.filePath,
          commonJs: true,
        });
      }

      function recordCommonJsExports(stmt: ts.Statement): boolean {
        if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression)) return false;
        const assignment = stmt.expression;
        if (assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isPropertyAccessExpression(assignment.left)) return false;
        const left = assignment.left;
        let exportedName: string | null = null;
        let isDefault = false;
        if (ts.isIdentifier(left.expression) && left.expression.text === "exports") {
          exportedName = left.name.text;
        } else if (
          ts.isPropertyAccessExpression(left.expression) &&
          ts.isIdentifier(left.expression.expression) && left.expression.expression.text === "module" &&
          left.expression.name.text === "exports"
        ) {
          exportedName = left.name.text;
        } else if (
          ts.isIdentifier(left.expression) && left.expression.text === "module" &&
          left.name.text === "exports"
        ) {
          exportedName = "default";
          isDefault = true;
        }
        if (!exportedName) return false;
        moduleKinds.add("commonjs");

        const addLocalExport = (localName: string, targetName: string) => pendingReExports.push({
          filePath: file.relativePath,
          targetFilePath: null,
          importedName: localName,
          exportedName: targetName,
          sourceLine: getLineSpan(sourceFile, assignment).startLine,
          local: true,
        });
        if (isDefault && ts.isObjectLiteralExpression(assignment.right)) {
          for (const property of assignment.right.properties) {
            if (ts.isShorthandPropertyAssignment(property)) addLocalExport(property.name.text, property.name.text);
            else if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.initializer)) {
              const name = getPropertyNameText(property.name, sourceFile);
              if (name) addLocalExport(property.initializer.text, name);
            } else if (
              ts.isMethodDeclaration(property) ||
              ts.isGetAccessorDeclaration(property) ||
              ts.isSetAccessorDeclaration(property) ||
              (ts.isPropertyAssignment(property) &&
                (ts.isArrowFunction(property.initializer) || ts.isFunctionExpression(property.initializer)))
            ) {
              const name = getPropertyNameText(property.name, sourceFile);
              if (!name) continue;
              const callable = ts.isPropertyAssignment(property) ? property.initializer : property;
              const key = addDeclarationNode({
                kind: "FUNCTION",
                name,
                qualifiedName: name,
                parentExternalKey: file.relativePath,
                astNode: property,
                isExported: true,
                isDefault: false,
                extraMeta: { commonJs: true, objectMethod: true, hasImplementation: "body" in callable ? Boolean(callable.body) : true },
              });
              const body = "body" in callable ? callable.body : undefined;
              if (body) pendingBodies.push({ filePath: file.relativePath, ownerExternalKey: key, ownerClassKey: null, node: body, sourceFile });
            }
          }
          return true;
        }
        if (ts.isIdentifier(assignment.right)) {
          addLocalExport(assignment.right.text, exportedName);
          return true;
        }
        if (ts.isArrowFunction(assignment.right) || ts.isFunctionExpression(assignment.right)) {
          const key = addDeclarationNode({
            kind: "FUNCTION",
            name: exportedName,
            qualifiedName: exportedName,
            parentExternalKey: file.relativePath,
            astNode: assignment.right,
            isExported: true,
            isDefault,
            extraMeta: { commonJs: true, anonymous: !assignment.right.name, hasImplementation: true },
          });
          if (assignment.right.body) pendingBodies.push({
            filePath: file.relativePath,
            ownerExternalKey: key,
            ownerClassKey: null,
            node: assignment.right.body,
            sourceFile,
          });
          return true;
        }
        return false;
      }

      function registerClassMembers(
        classNode: ts.ClassDeclaration | ts.ClassExpression,
        classKey: string,
        qualifiedName: string,
      ) {
        const methodMap = new Map<string, string[]>();
        fileIndex.classMethodsByClassKey.set(classKey, methodMap);

        if (classNode.heritageClauses) {
          for (const clause of classNode.heritageClauses) {
            pendingHeritage.push({
              filePath: file.relativePath,
              sourceKey: classKey,
              clause,
            });
          }
        }

        for (const member of classNode.members) {
          if (ts.isConstructorDeclaration(member)) {
            const methodKey = addDeclarationNode({
              kind: "METHOD",
              name: "constructor",
              qualifiedName: `${qualifiedName}.constructor`,
              parentExternalKey: classKey,
              astNode: member,
              isExported: false,
              isDefault: false,
              extraMeta: { constructor: true, hasImplementation: Boolean(member.body) },
            });
            addKeyToNameMap(methodMap, "constructor", methodKey);
            if (member.body) {
              pendingBodies.push({
                filePath: file.relativePath,
                ownerExternalKey: methodKey,
                ownerClassKey: classKey,
                node: member.body,
                sourceFile,
              });
            }
            pendingTypeRefs.push({ filePath: file.relativePath, sourceKey: methodKey, node: member });
          } else if (
            ts.isMethodDeclaration(member) ||
            ts.isGetAccessorDeclaration(member) ||
            ts.isSetAccessorDeclaration(member)
          ) {
            const memberName = getPropertyNameText(member.name, sourceFile);
            if (!memberName) continue;
            const memberQualified = `${qualifiedName}.${memberName}`;
            const methodKey = addDeclarationNode({
              kind: "METHOD",
              name: memberName,
              qualifiedName: memberQualified,
              parentExternalKey: classKey,
              astNode: member,
              isExported: false,
              isDefault: false,
              extraMeta: {
                static: hasModifier(member, ts.SyntaxKind.StaticKeyword),
                async: hasModifier(member, ts.SyntaxKind.AsyncKeyword),
                hasImplementation: Boolean(member.body),
              },
            });
            addKeyToNameMap(methodMap, memberName, methodKey);

            if (member.body) {
              pendingBodies.push({
                filePath: file.relativePath,
                ownerExternalKey: methodKey,
                ownerClassKey: classKey,
                node: member.body,
                sourceFile,
              });
            }
            pendingTypeRefs.push({
              filePath: file.relativePath,
              sourceKey: methodKey,
              node: member,
            });
          } else if (ts.isPropertyDeclaration(member)) {
            const propName = getPropertyNameText(member.name, sourceFile);
            if (!propName) continue;
            const callableInitializer = member.initializer &&
              (ts.isArrowFunction(member.initializer) || ts.isFunctionExpression(member.initializer));
            const propKey = addDeclarationNode({
              kind: callableInitializer ? "METHOD" : "PROPERTY",
              name: propName,
              qualifiedName: `${qualifiedName}.${propName}`,
              parentExternalKey: classKey,
              astNode: member,
              isExported: false,
              isDefault: false,
              extraMeta: callableInitializer ? { functionProperty: true, static: hasModifier(member, ts.SyntaxKind.StaticKeyword), hasImplementation: true } : undefined,
            });
            if (callableInitializer) {
              addKeyToNameMap(methodMap, propName, propKey);
              pendingBodies.push({ filePath: file.relativePath, ownerExternalKey: propKey, ownerClassKey: classKey, node: member.initializer!, sourceFile });
            }
            pendingTypeRefs.push({
              filePath: file.relativePath,
              sourceKey: propKey,
              node: member,
            });
          }
        }
        if (!methodMap.has("constructor")) {
          const implicitConstructorKey = addDeclarationNode({
            kind: "METHOD",
            name: "constructor",
            qualifiedName: `${qualifiedName}.constructor`,
            parentExternalKey: classKey,
            astNode: classNode,
            isExported: false,
            isDefault: false,
            extraMeta: { constructor: true, implicit: true, hasImplementation: true },
          });
          addKeyToNameMap(methodMap, "constructor", implicitConstructorKey);
        }
      }

      function visitStatements(
        container: ts.Node,
        parentExternalKey: string,
        parentQualifiedName: string | null,
      ) {
        ts.forEachChild(container, (stmt) => {
          if (parentExternalKey === file.relativePath && ts.isStatement(stmt) && recordCommonJsExports(stmt)) return;
          if (ts.isImportDeclaration(stmt)) {
            if (!ts.isStringLiteral(stmt.moduleSpecifier)) return;
            const specifier = stmt.moduleSpecifier.text;
            moduleKinds.add("esm");
            const resolved = resolveImportTarget(
              file.relativePath,
              specifier,
              knownFilePaths,
              options,
            );

            if (resolved.filePath === null) {
              ensureExternalModuleNode(resolved.externalKey, specifier);
            }

            recordFileImport({
              specifier,
              resolvedTarget: resolved.externalKey,
              isExternal: resolved.isExternal,
            });

            const unresolvedImport = resolved.externalKey.startsWith("unresolved::");
            edges.push({
              sourceExternalKey: file.relativePath,
              targetExternalKey: resolved.externalKey,
              type: "IMPORTS",
              metadata: {
                specifier: boundedText(specifier, 512),
                isTypeOnly: stmt.importClause?.isTypeOnly ?? false,
                sourceFilePath: file.relativePath,
                sourceLine: getLineSpan(sourceFile, stmt).startLine,
                confidence: (unresolvedImport ? "possible" : "confirmed") satisfies EdgeConfidence,
                resolutionStatus: (unresolvedImport ? "unresolved" : "resolved") satisfies ResolutionStatus,
              },
            });

            const clause = stmt.importClause;
            if (clause?.name) {
              fileIndex.importsByLocalName.set(clause.name.text, {
                localName: clause.name.text,
                importedName: "default",
                targetExternalKey: resolved.externalKey,
                targetFilePath: resolved.filePath,
              });
            }
            if (clause?.namedBindings) {
              if (ts.isNamespaceImport(clause.namedBindings)) {
                fileIndex.importsByLocalName.set(
                  clause.namedBindings.name.text,
                  {
                    localName: clause.namedBindings.name.text,
                    importedName: "*",
                    targetExternalKey: resolved.externalKey,
                    targetFilePath: resolved.filePath,
                  },
                );
              } else if (ts.isNamedImports(clause.namedBindings)) {
                for (const el of clause.namedBindings.elements) {
                  const localName = el.name.text;
                  const importedName = el.propertyName?.text ?? localName;
                  fileIndex.importsByLocalName.set(localName, {
                    localName,
                    importedName,
                    targetExternalKey: resolved.externalKey,
                    targetFilePath: resolved.filePath,
                  });
                }
              }
            }
            return;
          }

          if (ts.isImportEqualsDeclaration(stmt) && ts.isExternalModuleReference(stmt.moduleReference)) {
            const expression = stmt.moduleReference.expression;
            if (!expression || !ts.isStringLiteral(expression)) return;
            const specifier = expression.text;
            moduleKinds.add("commonjs");
            const resolved = resolveImportTarget(file.relativePath, specifier, knownFilePaths, options);
            if (resolved.filePath === null) ensureExternalModuleNode(resolved.externalKey, specifier);
            recordFileImport({ specifier, resolvedTarget: resolved.externalKey, isExternal: resolved.isExternal });
            const unresolvedImport = resolved.externalKey.startsWith("unresolved::");
            edges.push({
              sourceExternalKey: file.relativePath,
              targetExternalKey: resolved.externalKey,
              type: "IMPORTS",
              metadata: {
                specifier,
                commonJs: true,
                sourceFilePath: file.relativePath,
                sourceLine: getLineSpan(sourceFile, stmt).startLine,
                confidence: (unresolvedImport ? "possible" : "confirmed") satisfies EdgeConfidence,
                resolutionStatus: (unresolvedImport ? "unresolved" : "resolved") satisfies ResolutionStatus,
              },
            });
            fileIndex.importsByLocalName.set(stmt.name.text, {
              localName: stmt.name.text,
              importedName: "*",
              targetExternalKey: resolved.externalKey,
              targetFilePath: resolved.filePath,
              commonJs: true,
            });
            return;
          }

          if (ts.isExportDeclaration(stmt)) {
            moduleKinds.add("esm");
            if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
              const specifier = stmt.moduleSpecifier.text;
              const resolved = resolveImportTarget(
                file.relativePath,
                specifier,
                knownFilePaths,
                options,
              );
              if (resolved.filePath === null) {
                ensureExternalModuleNode(resolved.externalKey, specifier);
              }
              const unresolvedImport = resolved.externalKey.startsWith("unresolved::");
              edges.push({
                sourceExternalKey: file.relativePath,
                targetExternalKey: resolved.externalKey,
                type: "IMPORTS",
                metadata: {
                  specifier: boundedText(specifier, 512),
                  reExport: true,
                  sourceFilePath: file.relativePath,
                  sourceLine: getLineSpan(sourceFile, stmt).startLine,
                  confidence: (unresolvedImport ? "possible" : "confirmed") satisfies EdgeConfidence,
                  resolutionStatus: (unresolvedImport ? "unresolved" : "resolved") satisfies ResolutionStatus,
                },
              });
              const sourceLine = getLineSpan(sourceFile, stmt).startLine;
              if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
                for (const element of stmt.exportClause.elements) {
                  pendingReExports.push({
                    filePath: file.relativePath,
                    targetFilePath: resolved.filePath,
                    importedName: element.propertyName?.text ?? element.name.text,
                    exportedName: element.name.text,
                    sourceLine,
                  });
                }
              } else if (stmt.exportClause && ts.isNamespaceExport(stmt.exportClause)) {
                pendingReExports.push({
                  filePath: file.relativePath,
                  targetFilePath: resolved.filePath,
                  importedName: "*",
                  exportedName: stmt.exportClause.name.text,
                  sourceLine,
                  namespaceExport: true,
                });
              } else if (!stmt.exportClause) {
                pendingReExports.push({
                  filePath: file.relativePath,
                  targetFilePath: resolved.filePath,
                  importedName: "*",
                  exportedName: "*",
                  sourceLine,
                  exportAll: true,
                });
              }
            } else if (
              stmt.exportClause &&
              ts.isNamedExports(stmt.exportClause)
            ) {
              for (const el of stmt.exportClause.elements) {
                const localName = el.propertyName?.text ?? el.name.text;
                const exportedName = el.name.text;
                pendingReExports.push({
                  filePath: file.relativePath,
                  targetFilePath: null,
                  importedName: localName,
                  exportedName,
                  sourceLine: getLineSpan(sourceFile, stmt).startLine,
                  local: true,
                });
              }
            }
            return;
          }

          if (ts.isExportAssignment(stmt)) {
            moduleKinds.add(stmt.isExportEquals ? "commonjs" : "esm");
            if (ts.isIdentifier(stmt.expression)) {
              pendingReExports.push({
                filePath: file.relativePath,
                targetFilePath: null,
                importedName: stmt.expression.text,
                exportedName: "default",
                sourceLine: getLineSpan(sourceFile, stmt).startLine,
                local: true,
              });
            } else if (ts.isArrowFunction(stmt.expression) || ts.isFunctionExpression(stmt.expression)) {
              const name = "default";
              const isComponent = (file.extension === ".tsx" || file.extension === ".jsx") && containsJsxReturn(stmt.expression.body);
              const key = addDeclarationNode({
                kind: isComponent ? "COMPONENT" : "FUNCTION",
                name,
                qualifiedName: name,
                parentExternalKey: file.relativePath,
                astNode: stmt.expression,
                isExported: true,
                isDefault: true,
                extraMeta: {
                  anonymous: true,
                  hasImplementation: true,
                  ...(isComponent ? { component: true } : {}),
                },
              });
              defaultExportKey = key;
              if (stmt.expression.body) {
                pendingBodies.push({
                  filePath: file.relativePath,
                  ownerExternalKey: key,
                  ownerClassKey: null,
                  node: stmt.expression.body,
                  sourceFile,
                });
              }
              pendingTypeRefs.push({ filePath: file.relativePath, sourceKey: key, node: stmt.expression });
            } else if (ts.isClassExpression(stmt.expression)) {
              const name = stmt.expression.name?.text ?? "default";
              const isComponent = isComponentIdentifierName(stmt.expression.name?.text, true) && isReactComponentClass(stmt.expression);
              const key = addDeclarationNode({
                kind: isComponent ? "COMPONENT" : "CLASS",
                name,
                qualifiedName: name,
                parentExternalKey: file.relativePath,
                astNode: stmt.expression,
                isExported: true,
                isDefault: true,
                extraMeta: {
                  anonymous: !stmt.expression.name,
                  ...(isComponent ? { component: true } : {}),
                },
              });
              registerClassMembers(stmt.expression, key, name);
              defaultExportKey = key;
            }
            return;
          }

          const isExported = hasModifier(stmt, ts.SyntaxKind.ExportKeyword);
          const isDefault = hasModifier(stmt, ts.SyntaxKind.DefaultKeyword);

          if (ts.isClassDeclaration(stmt)) {
            const name = stmt.name?.text ?? (isDefault ? "default" : "AnonymousClass");
            const qualifiedName = parentQualifiedName
              ? `${parentQualifiedName}.${name}`
              : name;
            const isComponent = isComponentIdentifierName(stmt.name?.text, isDefault) && isReactComponentClass(stmt);

            const classKey = addDeclarationNode({
              kind: isComponent ? "COMPONENT" : "CLASS",
              name,
              qualifiedName,
              parentExternalKey,
              astNode: stmt,
              isExported,
              isDefault,
              extraMeta: {
                abstract: hasModifier(stmt, ts.SyntaxKind.AbstractKeyword),
                ...(!stmt.name ? { anonymous: true } : {}),
                ...(isComponent ? { component: true } : {}),
              },
            });

            registerClassMembers(stmt, classKey, qualifiedName);
            return;
          }

          if (ts.isInterfaceDeclaration(stmt)) {
            const name = stmt.name.text;
            const qualifiedName = parentQualifiedName
              ? `${parentQualifiedName}.${name}`
              : name;

            const ifaceKey = addDeclarationNode({
              kind: "INTERFACE",
              name,
              qualifiedName,
              parentExternalKey,
              astNode: stmt,
              isExported,
              isDefault,
            });

            if (stmt.heritageClauses) {
              for (const clause of stmt.heritageClauses) {
                pendingHeritage.push({
                  filePath: file.relativePath,
                  sourceKey: ifaceKey,
                  clause,
                });
              }
            }

            for (const member of stmt.members) {
              if (ts.isPropertySignature(member)) {
                const propName = getPropertyNameText(member.name, sourceFile);
                if (!propName) continue;
                const propKey = addDeclarationNode({
                  kind: "PROPERTY",
                  name: propName,
                  qualifiedName: `${qualifiedName}.${propName}`,
                  parentExternalKey: ifaceKey,
                  astNode: member,
                  isExported: false,
                  isDefault: false,
                });
                pendingTypeRefs.push({
                  filePath: file.relativePath,
                  sourceKey: propKey,
                  node: member,
                });
              } else if (ts.isMethodSignature(member)) {
                const methodName = getPropertyNameText(member.name, sourceFile);
                if (!methodName) continue;
                const methodKey = addDeclarationNode({
                  kind: "METHOD",
                  name: methodName,
                  qualifiedName: `${qualifiedName}.${methodName}`,
                  parentExternalKey: ifaceKey,
                  astNode: member,
                  isExported: false,
                  isDefault: false,
                });
                pendingTypeRefs.push({
                  filePath: file.relativePath,
                  sourceKey: methodKey,
                  node: member,
                });
              }
            }
            return;
          }

          if (ts.isEnumDeclaration(stmt)) {
            const name = stmt.name.text;
            const qualifiedName = parentQualifiedName
              ? `${parentQualifiedName}.${name}`
              : name;
            addDeclarationNode({
              kind: "ENUM",
              name,
              qualifiedName,
              parentExternalKey,
              astNode: stmt,
              isExported,
              isDefault,
            });
            return;
          }

          if (ts.isTypeAliasDeclaration(stmt)) {
            const name = stmt.name.text;
            const qualifiedName = parentQualifiedName
              ? `${parentQualifiedName}.${name}`
              : name;
            const typeKey = addDeclarationNode({
              kind: "TYPE_ALIAS",
              name,
              qualifiedName,
              parentExternalKey,
              astNode: stmt,
              isExported,
              isDefault,
            });
            pendingTypeRefs.push({
              filePath: file.relativePath,
              sourceKey: typeKey,
              node: stmt.type,
            });
            return;
          }

          if (ts.isFunctionDeclaration(stmt)) {
            const name = stmt.name?.text ?? (isDefault ? "default" : "anonymous");
            const qualifiedName = parentQualifiedName
              ? `${parentQualifiedName}.${name}`
              : name;
            const isComponent =
              (file.extension === ".tsx" || file.extension === ".jsx") &&
              isComponentIdentifierName(stmt.name?.text, isDefault) &&
              containsJsxReturn(stmt.body);
            const fnKey = addDeclarationNode({
              kind: isComponent ? "COMPONENT" : "FUNCTION",
              name,
              qualifiedName,
              parentExternalKey,
              astNode: stmt,
              isExported,
              isDefault,
              extraMeta: {
                async: hasModifier(stmt, ts.SyntaxKind.AsyncKeyword),
                ...(!stmt.name ? { anonymous: true } : {}),
                ...(isComponent ? { component: true } : {}),
              },
            });

            if (stmt.body) {
              pendingBodies.push({
                filePath: file.relativePath,
                ownerExternalKey: fnKey,
                ownerClassKey: null,
                node: stmt.body,
                sourceFile,
              });
            }
            pendingTypeRefs.push({
              filePath: file.relativePath,
              sourceKey: fnKey,
              node: stmt,
            });
            return;
          }

          if (ts.isModuleDeclaration(stmt)) {
            const name = ts.isIdentifier(stmt.name)
              ? stmt.name.text
              : stmt.name.text;
            const isModuleKeyword = (stmt.flags & ts.NodeFlags.Namespace) === 0;
            const kind: GraphNodeKind = isModuleKeyword ? "MODULE" : "NAMESPACE";
            const qualifiedName = parentQualifiedName
              ? `${parentQualifiedName}.${name}`
              : name;

            const modKey = addDeclarationNode({
              kind,
              name,
              qualifiedName,
              parentExternalKey,
              astNode: stmt,
              isExported,
              isDefault,
            });

            if (stmt.body && ts.isModuleBlock(stmt.body)) {
              visitStatements(stmt.body, modKey, qualifiedName);
            }
            return;
          }

          if (ts.isVariableStatement(stmt)) {
            const isConst =
              (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0;

            for (const decl of stmt.declarationList.declarations) {
              const bindings = getBindingIdentifiers(decl.name, sourceFile);
              for (const binding of bindings) {
                const name = binding.identifier.text;
                const qualifiedName = parentQualifiedName
                  ? `${parentQualifiedName}.${name}`
                  : name;
                const directBinding = bindings.length === 1 && ts.isIdentifier(decl.name);
                const isFnInitializer = directBinding && decl.initializer !== undefined &&
                  (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer));
                const isComponent =
                  isFnInitializer &&
                  decl.initializer !== undefined &&
                  (file.extension === ".tsx" || file.extension === ".jsx") &&
                  isComponentIdentifierName(name, false) &&
                  containsJsxReturn((decl.initializer as ts.ArrowFunction | ts.FunctionExpression).body);
                const kind: GraphNodeKind = isComponent
                  ? "COMPONENT"
                  : isFnInitializer
                    ? "FUNCTION"
                    : isConst
                      ? "CONSTANT"
                      : "VARIABLE";
                const varKey = addDeclarationNode({
                  kind,
                  name,
                  qualifiedName,
                  parentExternalKey,
                  astNode: decl,
                  isExported,
                  isDefault: false,
                  extraMeta: {
                    ...(isFnInitializer && decl.initializer
                      ? { async: hasModifier(decl.initializer, ts.SyntaxKind.AsyncKeyword), hasImplementation: true }
                      : {}),
                    ...(isComponent ? { component: true } : {}),
                    ...(binding.bindingPath.length ? { destructured: true, bindingPath: binding.bindingPath } : {}),
                  },
                });
                if (bindings.length === 1 && ts.isIdentifier(decl.name)) {
                  recordCommonJsImport(decl, name, "*", parentExternalKey);
                } else if (binding.bindingPath.length === 1) {
                  recordCommonJsImport(decl, name, binding.bindingPath[0]!, parentExternalKey);
                }
                if (isFnInitializer && decl.initializer) {
                  pendingBodies.push({ filePath: file.relativePath, ownerExternalKey: varKey, ownerClassKey: null, node: decl.initializer, sourceFile });
                  pendingTypeRefs.push({ filePath: file.relativePath, sourceKey: varKey, node: decl.initializer });
                } else if (decl.type) {
                  pendingTypeRefs.push({ filePath: file.relativePath, sourceKey: varKey, node: decl.type });
                }
                if (directBinding && decl.initializer && ts.isNewExpression(decl.initializer) && ts.isIdentifier(decl.initializer.expression)) {
                  fileIndex.classInstanceTypeNames.set(varKey, decl.initializer.expression.text);
                } else if (directBinding && decl.type && ts.isTypeReferenceNode(decl.type) && ts.isIdentifier(decl.type.typeName)) {
                  fileIndex.classInstanceTypeNames.set(varKey, decl.type.typeName.text);
                }
                if (directBinding && decl.initializer && ts.isObjectLiteralExpression(decl.initializer)) {
                  addObjectLiteralMembers(decl.initializer, varKey, qualifiedName);
                }
              }
            }
          }
        });
      }

      const bodyStartIndex = pendingBodies.length;
      visitStatements(sourceFile, file.relativePath, null);

      // Revisit bounded function bodies to extract declarations nested inside
      // ordinary blocks. Each discovered nested callable is queued once and
      // handled by this same worklist rather than recursively walking unboundedly.
      let bodyCursor = bodyStartIndex;
      while (bodyCursor < pendingBodies.length) {
        const body = pendingBodies[bodyCursor]!;
        bodyCursor += 1;
        const ownerQualifiedName = graphNodeByKey.get(body.ownerExternalKey)?.qualifiedName ?? body.ownerExternalKey;
        visitStatements(body.node, body.ownerExternalKey, ownerQualifiedName);
        await visitAstCooperatively(body.node, options.signal, (nested) => {
          if (nested !== body.node && (ts.isFunctionLike(nested) || ts.isClassLike(nested))) return false;
          if (nested !== body.node && (ts.isBlock(nested) || ts.isCaseBlock(nested))) {
            visitStatements(nested, body.ownerExternalKey, ownerQualifiedName);
          }
        });
      }

      pendingBodies.push({
        filePath: file.relativePath,
        ownerExternalKey: file.relativePath,
        ownerClassKey: null,
        node: sourceFile,
        sourceFile,
      });

      const fileNode: ParsedGraphNode = {
        externalKey: file.relativePath,
        kind: "FILE",
        name: path.posix.basename(file.relativePath),
        qualifiedName: file.relativePath,
        filePath: file.relativePath,
        language: file.language,
        startLine: 1,
        endLine: Math.max(1, file.lineCount),
        startColumn: 1,
        endColumn: 1,
        signature: null,
        contentHash: file.contentHash,
        metadata: {
          byteSize: file.byteSize,
          lineCount: file.lineCount,
            moduleFormat: moduleKinds.size > 1 ? "mixed" : [...moduleKinds][0] ?? "script",
          imports: fileImportsMetadata,
            importsOmittedCount,
        },
      };
      nodes.push(fileNode);
      graphNodeByKey.set(file.relativePath, fileNode);

      fileIndexMap.set(file.relativePath, {
        ...fileIndex,
        defaultExportKey,
      });
      // Let cancellation and progress requests run between bounded source files.
      await setImmediate();
      throwIfAborted(options.signal, "Repository parsing was cancelled.");
    } catch (error) {
      if (isCancellationError(error)) throw error;
      if (error instanceof SourceAnalysisBudgetError && error.scope === "repository") throw error;
      addDiagnostic({
        filePath: file.relativePath,
        message:
          error instanceof Error
            ? error.message
            : "Failed to parse source file.",
      });
    }
  }

  const classBaseTargets = new Map<string, string>();

  function resolveSymbolTarget(
    filePath: string,
    symbolName: string,
    scopeKey?: string,
  ): { readonly key: string; readonly confidence: EdgeConfidence } | null {
    const fileIndex = fileIndexMap.get(filePath);
    if (!fileIndex) return null;

    let currentScope = scopeKey;
    while (currentScope && currentScope !== filePath) {
      const nested = chooseStaticTarget(fileIndex.nestedByParent.get(currentScope)?.get(symbolName), nodes);
      if (nested) return { key: nested, confidence: "confirmed" };
      currentScope = parentBySymbolKey.get(currentScope);
    }

    const localKey = chooseStaticTarget(fileIndex.topLevelByName.get(symbolName), nodes);
    if (localKey) return { key: localKey, confidence: "confirmed" };

    const imported = fileIndex.importsByLocalName.get(symbolName);
    if (!imported || !imported.targetFilePath) return null;

    const targetFile = fileIndexMap.get(imported.targetFilePath);
    if (!targetFile) return null;

    if (imported.importedName === "default") {
      const key = targetFile.defaultExportKey ?? chooseStaticTarget(targetFile.exportedByName.get("default"), nodes);
      if (!key) return null;
      const targetNode = graphNodeByKey.get(key);
      const viaBarrel = targetNode !== undefined && targetNode.filePath !== imported.targetFilePath;
      return { key, confidence: viaBarrel ? "inferred" : "confirmed" };
    }

    if (imported.importedName === "*") {
      if (!imported.commonJs) return null;
      const key = targetFile.defaultExportKey ?? chooseStaticTarget(targetFile.exportedByName.get("default"), nodes);
      if (!key) return null;
      const targetNode = graphNodeByKey.get(key);
      const viaBarrel = targetNode !== undefined && targetNode.filePath !== imported.targetFilePath;
      return { key, confidence: viaBarrel ? "inferred" : "confirmed" };
    }

    const namespaceTarget = targetFile.namespaceExports.get(imported.importedName);
    if (namespaceTarget) return { key: namespaceTarget, confidence: "inferred" };
    const key = chooseStaticTarget(targetFile.exportedByName.get(imported.importedName), nodes);
    if (!key) return null;
    const targetNode = graphNodeByKey.get(key);
    const viaBarrel = targetNode !== undefined && targetNode.filePath !== imported.targetFilePath;
    return { key, confidence: viaBarrel ? "inferred" : "confirmed" };
  }

  function resolveSymbolKey(
    filePath: string,
    symbolName: string,
    scopeKey?: string,
  ): string | null {
    return resolveSymbolTarget(filePath, symbolName, scopeKey)?.key ?? null;
  }

  function resolvePropertyCallTarget(
    filePath: string,
    receiver: ts.Expression,
    memberName: string,
    ownerClassKey: string | null,
    scopeKey?: string,
    ownerObjectKey?: string,
  ): { readonly key: string; readonly confidence: EdgeConfidence } | null {
    const fileIndex = fileIndexMap.get(filePath);
    if (!fileIndex) return null;
    if (receiver.kind === ts.SyntaxKind.ThisKeyword && ownerClassKey) {
      let classKey: string | undefined = ownerClassKey;
      while (classKey) {
        const method = chooseStaticTarget(fileIndex.classMethodsByClassKey.get(classKey)?.get(memberName), nodes);
        if (method) return { key: method, confidence: "confirmed" };
        classKey = classBaseTargets.get(classKey);
      }
      return null;
    }
    if (receiver.kind === ts.SyntaxKind.SuperKeyword && ownerClassKey) {
      let baseClassKey = classBaseTargets.get(ownerClassKey);
      while (baseClassKey) {
        const method = chooseStaticTarget(fileIndex.classMethodsByClassKey.get(baseClassKey)?.get(memberName), nodes);
        if (method) return { key: method, confidence: "confirmed" };
        baseClassKey = classBaseTargets.get(baseClassKey);
      }
      return null;
    }
    if (receiver.kind === ts.SyntaxKind.ThisKeyword && ownerObjectKey) {
      const key = chooseStaticTarget(fileIndex.objectMethodsByObjectKey.get(ownerObjectKey)?.get(memberName), nodes);
      return key ? { key, confidence: "confirmed" } : null;
    }

    if (ts.isIdentifier(receiver)) {
      const namespaceBinding = fileIndex.importsByLocalName.get(receiver.text);
      if (namespaceBinding?.targetFilePath) {
        if (namespaceBinding.importedName === "*") {
          const namespaceFile = fileIndexMap.get(namespaceBinding.targetFilePath);
          const key = chooseStaticTarget(namespaceFile?.exportedByName.get(memberName), nodes);
          if (!key) return null;
          const targetNode = graphNodeByKey.get(key);
          const viaBarrel = targetNode !== undefined && targetNode.filePath !== namespaceBinding.targetFilePath;
          return { key, confidence: viaBarrel ? "inferred" : "confirmed" };
        }
        const importedTargetFile = fileIndexMap.get(namespaceBinding.targetFilePath);
        const namespacePath = importedTargetFile?.namespaceExports.get(namespaceBinding.importedName);
        const key = namespacePath
          ? chooseStaticTarget(fileIndexMap.get(namespacePath)?.exportedByName.get(memberName), nodes)
          : null;
        return key ? { key, confidence: "inferred" } : null;
      }
    }

    let usedPropertyChain = false;
    const getReceiverKey = (expression: ts.Expression): string | null => {
      if (ts.isIdentifier(expression)) return resolveSymbolKey(filePath, expression.text, scopeKey);
      if (ts.isPropertyAccessExpression(expression)) {
        usedPropertyChain = true;
        const parentKey = getReceiverKey(expression.expression);
        return parentKey ? fileIndex.objectPropertiesByObjectKey.get(parentKey)?.get(expression.name.text) ?? null : null;
      }
      return null;
    };
    const receiverKey = getReceiverKey(receiver);
    if (!receiverKey) return null;
    const objectMethod = chooseStaticTarget(fileIndex.objectMethodsByObjectKey.get(receiverKey)?.get(memberName), nodes);
    if (objectMethod) {
      return { key: objectMethod, confidence: usedPropertyChain ? "inferred" : "confirmed" };
    }
    const inferredClassKey = fileIndex.classInstanceClassKeys?.get(receiverKey);
    const classKey = inferredClassKey ?? receiverKey;
    const methodKey = chooseStaticTarget(fileIndex.classMethodsByClassKey.get(classKey)?.get(memberName), nodes);
    if (!methodKey) return null;
    return {
      key: methodKey,
      confidence: inferredClassKey || usedPropertyChain ? "inferred" : "confirmed",
    };
  }

  function resolvePropertyTarget(
    filePath: string,
    receiver: ts.Expression,
    memberName: string,
    ownerClassKey: string | null,
    scopeKey?: string,
    ownerObjectKey?: string,
  ): string | null {
    return resolvePropertyCallTarget(filePath, receiver, memberName, ownerClassKey, scopeKey, ownerObjectKey)?.key ?? null;
  }

  function getInvokedCallbackParameterNames(calleeKey: string): ReadonlySet<string> {
    const cached = invokedCallbackParameters.get(calleeKey);
    if (cached) return cached;
    const declaration = callableDeclarationByKey.get(calleeKey);
    const body = declaration?.body;
    if (!declaration || !body) {
      const none = new Set<string>();
      invokedCallbackParameters.set(calleeKey, none);
      return none;
    }
    const parameterNames = new Set(
      declaration.parameters.flatMap((parameter) => ts.isIdentifier(parameter.name) ? [parameter.name.text] : []),
    );
    const invoked = new Set<string>();
    if (parameterNames.size === 0) {
      invokedCallbackParameters.set(calleeKey, invoked);
      return invoked;
    }
    const stack: ts.Node[] = [body];
    let visited = 0;
    while (stack.length > 0 && visited < 5_000) {
      const node = stack.pop()!;
      visited += 1;
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && parameterNames.has(node.expression.text)) {
        invoked.add(node.expression.text);
      }
      if (node !== body && getRuntimeFunctionLike(node)) continue;
      const children: ts.Node[] = [];
      ts.forEachChild(node, (child) => { children.push(child); });
      for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]!);
    }
    const result = visited >= 5_000 && stack.length > 0 ? new Set<string>() : invoked;
    invokedCallbackParameters.set(calleeKey, result);
    return result;
  }

  // Resolve local exports and barrel re-exports only after every file index exists.
  // Iterate to a fixed point so chains such as index.ts -> public.ts -> impl.ts resolve.
  let exportsChanged = true;
  let exportPass = 0;
  while (exportsChanged && exportPass <= fileIndexMap.size) {
    exportsChanged = false;
    exportPass += 1;
    for (const item of pendingReExports) {
      const sourceFile = fileIndexMap.get(item.filePath);
      const targetFile = item.local
        ? sourceFile
        : item.targetFilePath
          ? fileIndexMap.get(item.targetFilePath)
          : null;
      if (!sourceFile || !targetFile) continue;

      if (item.namespaceExport) {
        if (item.targetFilePath && !sourceFile.namespaceExports.has(item.exportedName)) {
          sourceFile.namespaceExports.set(item.exportedName, item.targetFilePath);
          addKeyToNameMap(sourceFile.exportedByName, item.exportedName, item.targetFilePath);
          edges.push({
            sourceExternalKey: item.filePath,
            targetExternalKey: item.targetFilePath,
            type: "EXPORTS",
            metadata: {
              exportedName: item.exportedName,
              namespace: true,
              sourceFilePath: item.filePath,
              sourceLine: item.sourceLine,
              confidence: "confirmed" satisfies EdgeConfidence,
              resolutionStatus: "resolved" satisfies ResolutionStatus,
            },
          });
          exportsChanged = true;
        }
        continue;
      }

      let localKeys: string[] = [];
      if (item.local) {
        localKeys = targetFile.topLevelByName.get(item.importedName) ?? [];
        if (localKeys.length === 0) {
          const importedBinding = targetFile.importsByLocalName.get(item.importedName);
          if (importedBinding?.targetFilePath) {
            const importedTargetFile = fileIndexMap.get(importedBinding.targetFilePath);
            if (importedTargetFile) {
              if (importedBinding.importedName === "default") {
                const defaultKey = importedTargetFile.defaultExportKey;
                localKeys = defaultKey ? [defaultKey] : [];
              } else if (importedBinding.importedName === "*") {
                localKeys = [importedBinding.targetExternalKey];
              } else if (importedBinding.importedName !== "*") {
                localKeys = importedTargetFile.exportedByName.get(importedBinding.importedName) ?? [];
              }
            }
          } else if (importedBinding) {
            localKeys = [importedBinding.targetExternalKey];
          }
        }
      }

      const namesToAdd = item.exportAll
        ? [...targetFile.exportedByName.entries()].filter(([name]) => name !== "default")
        : [[item.exportedName, item.local
            ? localKeys
            : targetFile.exportedByName.get(item.importedName) ?? []] as [string, string[]]];

      for (const [exportedName, keys] of namesToAdd) {
        for (const key of keys) {
          const current = sourceFile.exportedByName.get(exportedName) ?? [];
          if (current.includes(key)) continue;
          addKeyToNameMap(sourceFile.exportedByName, exportedName, key);
          edges.push({
            sourceExternalKey: item.filePath,
            targetExternalKey: key,
            type: "EXPORTS",
            metadata: {
              exportedName,
              reExport: !item.local,
              sourceFilePath: item.filePath,
              sourceLine: item.sourceLine,
              confidence: (item.local ? "confirmed" : "inferred") satisfies EdgeConfidence,
              resolutionStatus: "resolved" satisfies ResolutionStatus,
              ...(item.exportAll ? { exportAll: true } : {}),
            },
          });
          exportsChanged = true;
        }
      }
    }
  }

  for (const [filePath, fileIndex] of fileIndexMap) {
    for (const [instanceKey, className] of fileIndex.classInstanceTypeNames) {
      const classKey = resolveSymbolKey(filePath, className);
      if (classKey) fileIndex.classInstanceClassKeys.set(instanceKey, classKey);
    }
  }

  // Pass 2: Resolve EXTENDS and IMPLEMENTS heritage clauses.
  for (const item of pendingHeritage) {
    throwIfAborted(options.signal, "Repository parsing was cancelled.");
    const edgeType =
      item.clause.token === ts.SyntaxKind.ExtendsKeyword
        ? "EXTENDS"
        : item.clause.token === ts.SyntaxKind.ImplementsKeyword
          ? "IMPLEMENTS"
          : null;
    if (!edgeType) continue;

    for (const typeExpr of item.clause.types) {
      if (ts.isIdentifier(typeExpr.expression)) {
        const targetKey = resolveSymbolKey(
          item.filePath,
          typeExpr.expression.text,
        );
        if (targetKey) {
          if (edgeType === "EXTENDS") classBaseTargets.set(item.sourceKey, targetKey);
          edges.push({
            sourceExternalKey: item.sourceKey,
            targetExternalKey: targetKey,
            type: edgeType,
            metadata: {
              sourceFilePath: item.filePath,
              sourceLine: getLineSpan(typeExpr.getSourceFile(), typeExpr).startLine,
              confidence: "confirmed" satisfies EdgeConfidence,
              resolutionStatus: "resolved" satisfies ResolutionStatus,
            },
          });
        }
      }
    }
  }

  pendingHeritage.length = 0;

  // Pass 3: Resolve statically identifiable CALLS inside function/method bodies.
  for (const body of pendingBodies) {
    throwIfAborted(options.signal, "Repository parsing was cancelled.");
    const fileIndex = fileIndexMap.get(body.filePath);
    if (!fileIndex) continue;

    await visitAstCooperatively(body.node, options.signal, (node) => {
      if (node !== body.node && (ts.isFunctionLike(node) || ts.isClassLike(node))) return false;
      if (ts.isCallExpression(node)) {
        const expr = node.expression;
        let resolvedCall: { readonly key: string; readonly confidence: EdgeConfidence } | null = null;
        if (ts.isIdentifier(expr)) {
          resolvedCall = resolveSymbolTarget(body.filePath, expr.text, body.ownerExternalKey);
        } else if (ts.isPropertyAccessExpression(expr)) {
          resolvedCall = resolvePropertyCallTarget(body.filePath, expr.expression, expr.name.text, body.ownerClassKey, body.ownerExternalKey, body.ownerObjectKey);
        }
        const calleeKey = resolvedCall?.key ?? null;
        if (calleeKey && calleeKey !== body.ownerExternalKey) {
          edges.push({
            sourceExternalKey: body.ownerExternalKey,
            targetExternalKey: calleeKey,
            type: "CALLS",
            metadata: {
              sourceFilePath: body.filePath,
              sourceLine: getLineSpan(body.sourceFile, node).startLine,
              confidence: (resolvedCall?.confidence ?? "confirmed") satisfies EdgeConfidence,
              resolutionStatus: "resolved" satisfies ResolutionStatus,
            },
          });
          const invokedCallbackParams = getInvokedCallbackParameterNames(calleeKey);
          const calleeDeclaration = callableDeclarationByKey.get(calleeKey);
          for (const [argumentIndex, argument] of node.arguments.entries()) {
            if (!ts.isIdentifier(argument)) continue;
            const parameter = calleeDeclaration?.parameters[argumentIndex];
            if (!parameter || !ts.isIdentifier(parameter.name) || !invokedCallbackParams.has(parameter.name.text)) continue;
            const callbackKey = resolveSymbolKey(body.filePath, argument.text, body.ownerExternalKey);
            const callbackNode = callbackKey ? graphNodeByKey.get(callbackKey) : null;
            if (
              callbackKey && callbackKey !== calleeKey && callbackKey !== body.ownerExternalKey &&
              (callbackNode?.kind === "FUNCTION" || callbackNode?.kind === "METHOD" || callbackNode?.kind === "COMPONENT") &&
              callbackNode.metadata?.hasImplementation === true
            ) {
              edges.push({
                sourceExternalKey: body.ownerExternalKey,
                targetExternalKey: callbackKey,
                type: "CALLS",
                metadata: {
                  sourceFilePath: body.filePath,
                  sourceLine: getLineSpan(body.sourceFile, node).startLine,
                  confidence: "inferred" satisfies EdgeConfidence,
                  resolutionStatus: "resolved" satisfies ResolutionStatus,
                  callbackArgument: true,
                },
              });
            }
          }
        }
      } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
        const classKey = resolveSymbolKey(body.filePath, node.expression.text, body.ownerExternalKey);
        const constructorKey = classKey
          ? chooseStaticTarget(fileIndex?.classMethodsByClassKey.get(classKey)?.get("constructor"), nodes)
          : null;
        if (constructorKey && constructorKey !== body.ownerExternalKey) {
          edges.push({
            sourceExternalKey: body.ownerExternalKey,
            targetExternalKey: constructorKey,
            type: "CALLS",
            metadata: {
              sourceFilePath: body.filePath,
              sourceLine: getLineSpan(body.sourceFile, node).startLine,
              confidence: "confirmed" satisfies EdgeConfidence,
              resolutionStatus: "resolved" satisfies ResolutionStatus,
              constructorCall: true,
            },
          });
        }
      } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName;
        let componentKey: string | null = null;
        if (ts.isIdentifier(tag) && isComponentIdentifierName(tag.text, false)) {
          componentKey = resolveSymbolKey(body.filePath, tag.text, body.ownerExternalKey);
        } else if (ts.isPropertyAccessExpression(tag)) {
          componentKey = resolvePropertyTarget(body.filePath, tag.expression, tag.name.text, body.ownerClassKey, body.ownerExternalKey, body.ownerObjectKey);
        }
        if (componentKey && componentKey !== body.ownerExternalKey) {
          edges.push({
            sourceExternalKey: body.ownerExternalKey,
            targetExternalKey: componentKey,
            type: "REFERENCES",
            metadata: {
              componentUsage: true,
              sourceFilePath: body.filePath,
              sourceLine: getLineSpan(body.sourceFile, node).startLine,
              confidence: "confirmed" satisfies EdgeConfidence,
              resolutionStatus: "resolved" satisfies ResolutionStatus,
            },
          });
        }
      }
    });
  }

  pendingBodies.length = 0;

  // Pass 4: Resolve REFERENCES for known type references.
  for (const refItem of pendingTypeRefs) {
    throwIfAborted(options.signal, "Repository parsing was cancelled.");
    await visitAstCooperatively(refItem.node, options.signal, (node) => {
      if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
        const targetKey = resolveSymbolKey(
          refItem.filePath,
          node.typeName.text,
        );
        if (targetKey && targetKey !== refItem.sourceKey) {
          edges.push({
            sourceExternalKey: refItem.sourceKey,
            targetExternalKey: targetKey,
            type: "REFERENCES",
            metadata: {
              sourceFilePath: refItem.filePath,
              sourceLine: getLineSpan(node.getSourceFile(), node).startLine,
              confidence: "confirmed" satisfies EdgeConfidence,
              resolutionStatus: "resolved" satisfies ResolutionStatus,
            },
          });
        }
      }
    });
  }

  pendingTypeRefs.length = 0;
  fileIndexMap.clear();

  nodes.sort((a, b) => compareStableText(a.externalKey, b.externalKey));
  edges.sort((a, b) =>
    compareStableText(a.sourceExternalKey, b.sourceExternalKey) ||
    compareStableText(a.targetExternalKey, b.targetExternalKey) ||
    compareStableText(a.type, b.type) ||
    compareStableText(JSON.stringify(a.metadata ?? null), JSON.stringify(b.metadata ?? null)),
  );
  diagnostics.sort((a, b) => compareStableText(a.filePath, b.filePath) || compareStableText(a.message, b.message));
  return { nodes, edges, diagnostics, diagnosticsOmittedCount };
}
