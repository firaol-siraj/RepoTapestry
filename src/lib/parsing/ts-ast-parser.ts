import "server-only";
import { createHash } from "node:crypto";
import path from "node:path";
import ts from "typescript";
import type { GraphNodeKind } from "@/generated/prisma/enums";
import type {
  ParsedFileDiagnostic,
  ParsedGraphEdge,
  ParsedGraphNode,
} from "@/lib/parsing/graph-types";
import type { DiscoveredSourceFile } from "@/lib/parsing/source-discovery-service";

export interface TsAstParseResult {
  readonly nodes: readonly ParsedGraphNode[];
  readonly edges: readonly ParsedGraphEdge[];
  readonly diagnostics: readonly ParsedFileDiagnostic[];
}

interface ParsedImportBinding {
  readonly localName: string;
  readonly importedName: string; // "default" for default import, "*" for namespace, or named export
  readonly targetExternalKey: string;
  readonly targetFilePath: string | null;
}

interface FileSymbolIndex {
  readonly filePath: string;
  readonly topLevelByName: Map<string, string>; // symbolName -> externalKey
  readonly exportedByName: Map<string, string>; // exportedName -> externalKey
  readonly defaultExportKey: string | null;
  readonly importsByLocalName: Map<string, ParsedImportBinding>;
  readonly classMethodsByClassKey: Map<string, Map<string, string>>; // classKey -> (methodName -> methodKey)
}

interface PendingBodyAnalysis {
  readonly filePath: string;
  readonly ownerExternalKey: string;
  readonly ownerClassKey: string | null;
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
  const raw = node.getText(sourceFile).trim();
  if (!raw) {
    return null;
  }
  const firstLine = raw.split(/\r?\n/)[0]?.trim() ?? raw;
  const header = firstLine.replace(/\{[\s\S]*$/, "").trim() || firstLine;
  return header.length > 240 ? `${header.slice(0, 237)}...` : header;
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

function resolveImportTarget(
  fromFilePath: string,
  specifier: string,
  knownFilePaths: ReadonlySet<string>,
): { externalKey: string; filePath: string | null; isExternal: boolean } {
  if (!specifier.startsWith(".")) {
    return {
      externalKey: `external::${specifier}`,
      filePath: null,
      isExternal: true,
    };
  }

  const fromDir = path.posix.dirname(fromFilePath);
  const joined = path.posix.normalize(path.posix.join(fromDir, specifier));

  if (knownFilePaths.has(joined)) {
    return { externalKey: joined, filePath: joined, isExternal: false };
  }

  const withoutJsExt = joined.replace(/\.(mjs|cjs|js|jsx)$/i, "");
  for (const ext of RESOLVABLE_EXTENSIONS) {
    const candidate = `${withoutJsExt}${ext}`;
    if (knownFilePaths.has(candidate)) {
      return { externalKey: candidate, filePath: candidate, isExternal: false };
    }
  }

  for (const ext of RESOLVABLE_EXTENSIONS) {
    const indexCandidate = path.posix.join(joined, `index${ext}`);
    if (knownFilePaths.has(indexCandidate)) {
      return {
        externalKey: indexCandidate,
        filePath: indexCandidate,
        isExternal: false,
      };
    }
  }

  return {
    externalKey: `external::${joined}`,
    filePath: null,
    isExternal: true,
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

/**
 * Parses discovered TypeScript and JavaScript source files using the TypeScript compiler API
 * into normalized graph nodes and edges.
 */
export function parseTypeScriptFiles(
  files: readonly DiscoveredSourceFile[],
): TsAstParseResult {
  const nodes: ParsedGraphNode[] = [];
  const edges: ParsedGraphEdge[] = [];
  const diagnostics: ParsedFileDiagnostic[] = [];

  const knownFilePaths = new Set(files.map((f) => f.relativePath));
  const externalModuleKeys = new Set<string>();
  const fileIndexMap = new Map<string, FileSymbolIndex>();

  const pendingBodies: PendingBodyAnalysis[] = [];
  const pendingHeritage: PendingHeritageAnalysis[] = [];
  const pendingTypeRefs: PendingTypeReferenceAnalysis[] = [];

  function ensureExternalModuleNode(externalKey: string, specifier: string) {
    if (externalModuleKeys.has(externalKey)) {
      return;
    }
    externalModuleKeys.add(externalKey);
    nodes.push({
      externalKey,
      kind: "MODULE",
      name: specifier,
      qualifiedName: specifier,
      filePath: externalKey,
      language: "external",
      startLine: null,
      endLine: null,
      startColumn: null,
      endColumn: null,
      signature: null,
      contentHash: null,
      metadata: { external: true, specifier },
    });
  }

  // Pass 1: Parse each file, emit FILE and declaration nodes, CONTAINS & IMPORTS edges, and index symbols.
  for (const file of files) {
    try {
      const sourceFile = ts.createSourceFile(
        file.relativePath,
        file.content,
        ts.ScriptTarget.Latest,
        true,
        getScriptKind(file.extension),
      );

      const parseDiagnostics = (
        sourceFile as ts.SourceFile & {
          parseDiagnostics?: readonly ts.DiagnosticWithLocation[];
        }
      ).parseDiagnostics;

      if (parseDiagnostics && parseDiagnostics.length > 0) {
        for (const diag of parseDiagnostics.slice(0, 5)) {
          const message = ts.flattenDiagnosticMessageText(diag.messageText, " ");
          diagnostics.push({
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
      };
      let defaultExportKey: string | null = null;

      const fileImportsMetadata: Array<{
        specifier: string;
        resolvedTarget: string;
        isExternal: boolean;
      }> = [];

      const usedKeysInFile = new Set<string>([file.relativePath]);

      function allocateExternalKey(qualifiedName: string, startLine: number): string {
        const base = `${file.relativePath}::${qualifiedName}`;
        if (!usedKeysInFile.has(base)) {
          usedKeysInFile.add(base);
          return base;
        }
        const disambiguated = `${base}#${startLine}`;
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
        const span = getLineSpan(sourceFile, params.astNode);
        const externalKey = allocateExternalKey(
          params.qualifiedName,
          span.startLine,
        );
        const nodeText = params.astNode.getText(sourceFile);

        nodes.push({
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
            ...params.extraMeta,
          },
        });

        edges.push({
          sourceExternalKey: params.parentExternalKey,
          targetExternalKey: externalKey,
          type: "CONTAINS",
          metadata: null,
        });

        if (params.parentExternalKey === file.relativePath) {
          if (!fileIndex.topLevelByName.has(params.name)) {
            fileIndex.topLevelByName.set(params.name, externalKey);
          }
          if (params.isExported && !fileIndex.exportedByName.has(params.name)) {
            fileIndex.exportedByName.set(params.name, externalKey);
          }
          if (params.isDefault && !defaultExportKey) {
            defaultExportKey = externalKey;
          }
        }

        return externalKey;
      }

      function visitStatements(
        container: ts.Node,
        parentExternalKey: string,
        parentQualifiedName: string | null,
      ) {
        ts.forEachChild(container, (stmt) => {
          if (ts.isImportDeclaration(stmt)) {
            if (!ts.isStringLiteral(stmt.moduleSpecifier)) return;
            const specifier = stmt.moduleSpecifier.text;
            const resolved = resolveImportTarget(
              file.relativePath,
              specifier,
              knownFilePaths,
            );

            if (resolved.isExternal) {
              ensureExternalModuleNode(resolved.externalKey, specifier);
            }

            fileImportsMetadata.push({
              specifier,
              resolvedTarget: resolved.externalKey,
              isExternal: resolved.isExternal,
            });

            edges.push({
              sourceExternalKey: file.relativePath,
              targetExternalKey: resolved.externalKey,
              type: "IMPORTS",
              metadata: {
                specifier,
                isTypeOnly: stmt.importClause?.isTypeOnly ?? false,
                sourceFilePath: file.relativePath,
                sourceLine: getLineSpan(sourceFile, stmt).startLine,
                confidence: "verified",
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

          if (ts.isExportDeclaration(stmt)) {
            if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
              const specifier = stmt.moduleSpecifier.text;
              const resolved = resolveImportTarget(
                file.relativePath,
                specifier,
                knownFilePaths,
              );
              if (resolved.isExternal) {
                ensureExternalModuleNode(resolved.externalKey, specifier);
              }
              edges.push({
                sourceExternalKey: file.relativePath,
                targetExternalKey: resolved.externalKey,
                type: "IMPORTS",
                metadata: {
                  specifier,
                  reExport: true,
                  sourceFilePath: file.relativePath,
                  sourceLine: getLineSpan(sourceFile, stmt).startLine,
                  confidence: "verified",
                },
              });
            } else if (
              stmt.exportClause &&
              ts.isNamedExports(stmt.exportClause)
            ) {
              for (const el of stmt.exportClause.elements) {
                const localName = el.propertyName?.text ?? el.name.text;
                const exportedName = el.name.text;
                const targetKey = fileIndex.topLevelByName.get(localName);
                if (targetKey) {
                  fileIndex.exportedByName.set(exportedName, targetKey);
                }
              }
            }
            return;
          }

          if (ts.isExportAssignment(stmt)) {
            if (ts.isIdentifier(stmt.expression)) {
              const targetKey = fileIndex.topLevelByName.get(
                stmt.expression.text,
              );
              if (targetKey && !defaultExportKey) {
                defaultExportKey = targetKey;
              }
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

            const classKey = addDeclarationNode({
              kind: "CLASS",
              name,
              qualifiedName,
              parentExternalKey,
              astNode: stmt,
              isExported,
              isDefault,
              extraMeta: {
                abstract: hasModifier(stmt, ts.SyntaxKind.AbstractKeyword),
              },
            });

            const methodMap = new Map<string, string>();
            fileIndex.classMethodsByClassKey.set(classKey, methodMap);

            if (stmt.heritageClauses) {
              for (const clause of stmt.heritageClauses) {
                pendingHeritage.push({
                  filePath: file.relativePath,
                  sourceKey: classKey,
                  clause,
                });
              }
            }

            for (const member of stmt.members) {
              if (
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
                  },
                });
                methodMap.set(memberName, methodKey);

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
                const propKey = addDeclarationNode({
                  kind: "PROPERTY",
                  name: propName,
                  qualifiedName: `${qualifiedName}.${propName}`,
                  parentExternalKey: classKey,
                  astNode: member,
                  isExported: false,
                  isDefault: false,
                });
                pendingTypeRefs.push({
                  filePath: file.relativePath,
                  sourceKey: propKey,
                  node: member,
                });
              }
            }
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
            const fnKey = addDeclarationNode({
              kind: "FUNCTION",
              name,
              qualifiedName,
              parentExternalKey,
              astNode: stmt,
              isExported,
              isDefault,
              extraMeta: {
                async: hasModifier(stmt, ts.SyntaxKind.AsyncKeyword),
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
              if (!ts.isIdentifier(decl.name)) continue;
              const name = decl.name.text;
              const qualifiedName = parentQualifiedName
                ? `${parentQualifiedName}.${name}`
                : name;

              const isFnInitializer =
                decl.initializer !== undefined &&
                (ts.isArrowFunction(decl.initializer) ||
                  ts.isFunctionExpression(decl.initializer));

              const kind: GraphNodeKind = isFnInitializer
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
                extraMeta: isFnInitializer
                  ? {
                      async: hasModifier(
                        decl.initializer!,
                        ts.SyntaxKind.AsyncKeyword,
                      ),
                    }
                  : undefined,
              });

              if (isFnInitializer && decl.initializer) {
                pendingBodies.push({
                  filePath: file.relativePath,
                  ownerExternalKey: varKey,
                  ownerClassKey: null,
                  node: decl.initializer,
                  sourceFile,
                });
                pendingTypeRefs.push({
                  filePath: file.relativePath,
                  sourceKey: varKey,
                  node: decl.initializer,
                });
              } else if (decl.type) {
                pendingTypeRefs.push({
                  filePath: file.relativePath,
                  sourceKey: varKey,
                  node: decl.type,
                });
              }
            }
          }
        });
      }

      visitStatements(sourceFile, file.relativePath, null);

      nodes.push({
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
          imports: fileImportsMetadata,
        },
      });

      fileIndexMap.set(file.relativePath, {
        ...fileIndex,
        defaultExportKey,
      });
    } catch (error) {
      diagnostics.push({
        filePath: file.relativePath,
        message:
          error instanceof Error
            ? error.message
            : "Failed to parse source file.",
      });
    }
  }

  function resolveSymbolKey(
    filePath: string,
    symbolName: string,
  ): string | null {
    const fileIndex = fileIndexMap.get(filePath);
    if (!fileIndex) return null;

    const localKey = fileIndex.topLevelByName.get(symbolName);
    if (localKey) return localKey;

    const imported = fileIndex.importsByLocalName.get(symbolName);
    if (!imported || !imported.targetFilePath) return null;

    const targetFile = fileIndexMap.get(imported.targetFilePath);
    if (!targetFile) return null;

    if (imported.importedName === "default") {
      return targetFile.defaultExportKey;
    }

    if (imported.importedName === "*") {
      return targetFile.filePath;
    }

    return (
      targetFile.exportedByName.get(imported.importedName) ??
      targetFile.topLevelByName.get(imported.importedName) ??
      null
    );
  }

  // Pass 2: Resolve EXTENDS and IMPLEMENTS heritage clauses.
  for (const item of pendingHeritage) {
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
          edges.push({
            sourceExternalKey: item.sourceKey,
            targetExternalKey: targetKey,
            type: edgeType,
            metadata: null,
          });
        }
      }
    }
  }

  // Pass 3: Resolve statically identifiable CALLS inside function/method bodies.
  for (const body of pendingBodies) {
    const fileIndex = fileIndexMap.get(body.filePath);
    if (!fileIndex) continue;

    function walkCalls(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        const expr = node.expression;
        if (ts.isIdentifier(expr)) {
          const calleeKey = resolveSymbolKey(body.filePath, expr.text);
          if (calleeKey && calleeKey !== body.ownerExternalKey) {
            edges.push({
              sourceExternalKey: body.ownerExternalKey,
              targetExternalKey: calleeKey,
              type: "CALLS",
              metadata: {
                sourceFilePath: body.filePath,
                sourceLine: getLineSpan(body.sourceFile, node).startLine,
                confidence: "verified",
              },
            });
          }
        } else if (
          ts.isPropertyAccessExpression(expr) &&
          expr.expression.kind === ts.SyntaxKind.ThisKeyword &&
          body.ownerClassKey
        ) {
          const methodMap = fileIndex!.classMethodsByClassKey.get(
            body.ownerClassKey,
          );
          const calleeKey = methodMap?.get(expr.name.text);
          if (calleeKey && calleeKey !== body.ownerExternalKey) {
            edges.push({
              sourceExternalKey: body.ownerExternalKey,
              targetExternalKey: calleeKey,
              type: "CALLS",
              metadata: {
                sourceFilePath: body.filePath,
                sourceLine: getLineSpan(body.sourceFile, node).startLine,
                confidence: "verified",
              },
            });
          }
        }
      }
      ts.forEachChild(node, walkCalls);
    }

    walkCalls(body.node);
  }

  // Pass 4: Resolve REFERENCES for known type references.
  for (const refItem of pendingTypeRefs) {
    function walkTypeRefs(node: ts.Node) {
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
              confidence: "verified",
            },
          });
        }
      }
      ts.forEachChild(node, walkTypeRefs);
    }

    walkTypeRefs(refItem.node);
  }

  return { nodes, edges, diagnostics };
}
