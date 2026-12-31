/** Deterministic lexical and graph-aware source selection. */
const STOP_WORDS = new Set([
  "about", "after", "again", "also", "and", "are", "as", "at", "be", "by", "can", "code", "could", "does",
  "explain", "file", "files", "for", "from", "give", "have", "here", "how", "identify", "in",
  "into", "is", "its", "more", "of", "on", "or", "part", "please", "provide", "show",
  "simple", "simpler", "source", "that", "the", "their", "then", "this", "those", "to",
  "repository", "repo", "use", "used", "uses", "using", "what", "when", "where", "which", "why", "with", "work", "works",
  "would", "exact", "evidence",
]);

// Restore silent e only for common code verbs. Keeping other words intact
// avoids conflating unrelated identifiers such as rate/rat or code/cod.
const SILENT_E_VERBS = new Set([
  "cache", "change", "close", "code", "create", "define", "delete", "disable", "enable", "file",
  "generate", "handle", "include", "initialize", "invoice", "make", "move", "name", "parse", "provide", "quote",
  "rate", "remove", "replace", "resolve", "retrieve", "save", "serialize", "state", "store", "type",
  "update", "use", "validate", "write",
]);

function words(value: string): string[] {
  return value.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z][a-z0-9]{1,}/g) ?? [];
}

/** Conservative normalization for common source-query word forms. */
export function normalizeInvestigationTerm(word: string): string {
  word = word.toLowerCase();
  if (/configur(ation|ations|e|ed|es|ing)$/.test(word)) return word.replace(/configur(ation|ations|e|ed|es|ing)$/, "config");
  if (/authentic(ation|ate|ated|ates|ating)$/.test(word)) return "auth";
  if (word === "settings" || word === "setting") return "setting";
  if (word === "using" || word === "used" || word === "uses") return "use";
  if (word === "starts" || word === "started" || word === "starting") return "start";
  let base = word;
  if (word.length > 5 && word.endsWith("ies")) base = word.slice(0, -3) + "y";
  else if (word.length >= 6 && word.endsWith("ing") && !["string", "spring", "during"].includes(word)) {
    base = word.slice(0, -3).replace(/([bdgmnprt])\1$/, "$1");
  } else if (word.length >= 5 && word.endsWith("ed") && !word.endsWith("eed") && word !== "hundred") {
    base = word.slice(0, -2).replace(/([bdgmnprt])\1$/, "$1");
  }
  else if (word.length > 5 && /(?:ss|sh|ch|x|z|us)es$/.test(word)) base = word.slice(0, -2);
  else if (word.length > 4 && word.endsWith("s") && !/(?:ss|us|is)$/.test(word)) base = word.slice(0, -1);
  return base !== word && SILENT_E_VERBS.has(base + "e") ? base + "e" : base;
}

const stem = normalizeInvestigationTerm;

export function isTestInvestigation(question: string): boolean {
  return /\b(test|tests|testing|coverage|assertions?|asserts?|specs?|specifications?)\b/i.test(question);
}

export function isGeneratedSourcePath(path: string): boolean {
  return /(?:^|\/)(?:__generated__|generated)(?:\/|$)/i.test(path)
    || /\.(?:generated|g)\.[^/]+$/i.test(path);
}

export function isTestSourcePath(path: string): boolean {
  return /(?:^|\/)(?:__tests__|tests?|specs?)(?:\/|$)/i.test(path)
    || /\.(?:test|spec)\.[^/]+$/i.test(path)
    || /(?:^|\/)(?:test[_-][^/]+|[^/]+[_-](?:test|spec))\.[^/]+$/i.test(path)
    || /(?:Test|Tests|Spec)\.(?:java|kt|cs)$/.test(path);
}

export function investigationTerms(question: string): string[] {
  return [...new Set(words(question).filter((word) => !STOP_WORDS.has(word)))].slice(0, 12);
}

export const MAX_SOURCE_WINDOW_LINES = 60;
export const DEFAULT_WINDOW_OVERLAP_LINES = 10;

export function normalizeScopePrefix(scope: string | null | undefined): string | null {
  if (!scope) return null;
  const normalized = scope
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/|\/)+/, "")
    .replace(/\/+$/, "");
  return normalized.length > 0 ? normalized : null;
}

export function isFileInScope(filePath: string, scope: string | null | undefined): boolean {
  const normalizedScope = normalizeScopePrefix(scope);
  if (!normalizedScope) return true;
  const normalizedPath = filePath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/|\/)+/, "");
  return normalizedPath === normalizedScope || normalizedPath.startsWith(`${normalizedScope}/`);
}

export type InvestigationQuestionKind =
  | "location"
  | "implementation"
  | "workflow"
  | "architecture"
  | "why";

export interface QuestionClassification {
  readonly kind: InvestigationQuestionKind;
  readonly complexity: "simple" | "moderate" | "complex";
  readonly expectedPhases: readonly string[];
}

export function classifyInvestigationQuestion(question: string): QuestionClassification {
  const normalized = question.trim().toLowerCase();
  const isArchitecture = /\b(overall\s+architecture|architecture|major\s+modules|modules\s+interact|system\s+design|codebase\s+structure)\b/i.test(normalized);
  const isWorkflow = /\b(trace|end[\s-]to[\s-]end|workflow|lifecycle|from\s+.+\s+to\s+|from\s+.+\s+until|when\s+a\s+user|processes\s+a\s+request|request\s+flow)\b/i.test(normalized);
  const isWhy = /^\s*why\b|\b(why\s+does|why\s+is|reason\s+for|rationale)\b/i.test(normalized);
  const isLocation = (/^\s*(which|where)\b/i.test(normalized))
    && !isWorkflow && !isArchitecture && !/\b(how|why|explain|trace)\b/i.test(normalized);

  if (isArchitecture) {
    return { kind: "architecture", complexity: "complex", expectedPhases: ["overview", "modules", "interactions"] };
  }
  if (isWorkflow) {
    return {
      kind: "workflow",
      complexity: "complex",
      expectedPhases: ["entry", "auth", "validation", "service", "database", "response"],
    };
  }
  if (isWhy) {
    return { kind: "why", complexity: "moderate", expectedPhases: ["implementation", "rationale"] };
  }
  if (isLocation) {
    return { kind: "location", complexity: "simple", expectedPhases: ["location"] };
  }
  return { kind: "implementation", complexity: "moderate", expectedPhases: ["entry", "implementation"] };
}

export function extractApiRouteHints(text: string): string[] {
  // Match both static /api/... paths and template-literal /api/.../${expr}/... paths.
  const matches = text.match(/\/api\/(?:[a-zA-Z0-9_[\]/-]+|\$\{[^}]+\})+/g) ?? [];
  const candidates = new Set<string>();
  for (const raw of matches) {
    const normalized = raw
      .replace(/\$\{[^}]+\}/g, "[id]")
      .replace(/\/{2,}/g, "/")
      .replace(/\/+$/, "")
      .replace(/^\/+/, "");
    if (!normalized) continue;
    candidates.add(`src/app/${normalized}/route.ts`);
    candidates.add(`src/app/${normalized}/route.tsx`);
    candidates.add(`src/app/${normalized}/route.js`);
    candidates.add(`app/${normalized}/route.ts`);
    candidates.add(`src/pages/${normalized}.ts`);
    candidates.add(`pages/${normalized}.ts`);
  }
  return [...candidates];
}

export interface InvestigationQuery {
  readonly terms: readonly string[];
  readonly searchTerms: readonly string[];
  readonly configuration: boolean;
  readonly dependency: boolean;
  readonly testing: boolean;
  readonly startup?: boolean;
  readonly authentication?: boolean;
  readonly database?: boolean;
  readonly apiFlow?: boolean;
  readonly architecture?: boolean;
}

export function buildInvestigationQuery(question: string): InvestigationQuery {
  const terms = investigationTerms(question);
  const normalized = terms.map(stem);
  const configuration = normalized.some((term) => ["config", "setting", "setup", "configure"].includes(term));
  const dependency = normalized.some((term) => ["library", "dependency", "package", "module"].includes(term));
  const startup = normalized.some((term) => ["start", "startup", "boot", "bootstrap", "listen", "launch", "entrypoint"].includes(term))
    || (normalized.includes("server") && normalized.some((term) => ["start", "entry", "run", "main", "script", "dev"].includes(term)))
    || /\bentry\s*point\b/i.test(question);
  const authentication = normalized.some((term) => ["auth", "authorize", "authorization", "login", "signin", "signup", "session", "oauth", "jwt"].includes(term));
  const database = normalized.some((term) => ["database", "db", "prisma", "sql", "postgres", "postgresql", "mysql", "sqlite", "mongodb", "schema", "datasource", "orm"].includes(term));
  const apiFlow = normalized.some((term) => ["api", "route", "endpoint", "request", "response", "handler", "middleware", "validation", "service"].includes(term));
  const architecture = normalized.some((term) => ["architecture", "module", "interact", "overview", "structure", "layer"].includes(term));
  const searchTerms = [...new Set([
    ...terms, ...normalized,
    ...(configuration ? ["config", "settings", "setup"] : []),
    ...(dependency ? ["dependencies", "package", "import"] : []),
    ...(startup ? ["server", "start", "listen", "dev", "scripts", "main", "createServer"] : []),
    ...(authentication ? ["auth", "session", "login", "NextAuth"] : []),
    ...(database ? ["prisma", "db", "database", "PrismaClient", "Pool"] : []),
    ...(apiFlow ? ["route", "handler", "request", "validate", "service"] : []),
    ...(architecture ? ["app", "lib", "services", "components"] : []),
  ])].slice(0, 24);
  return {
    terms, searchTerms, configuration, dependency, testing: isTestInvestigation(question),
    startup, authentication, database, apiFlow, architecture,
  };
}

export function isContextualFollowUp(question: string): boolean {
  return /\b(it|its|this|that|those|they|them|these|previous|above|again|simpler|deeper|continue|next)\b/i.test(question);
}

export interface SourceCandidate {
  readonly filePath: string;
  readonly commitSha: string;
  readonly content: string;
}

export type GraphAnchorRole = "entry" | "execution" | "component" | "import-fallback";

export interface SourceAnchor {
  readonly filePath: string;
  readonly name: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly graphRole?: GraphAnchorRole;
}

export interface SourceRanking {
  readonly score: number;
  readonly reasons: readonly string[];
  readonly anchorLine?: number;
  readonly anchorName?: string;
  readonly preferred?: boolean;
  readonly termWeights?: Readonly<Record<string, number>>;
}

export interface SourceWindow {
  readonly filePath: string;
  readonly commitSha: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly lines: readonly string[];
  readonly ranking?: SourceRanking;
}

export interface RetrievalDecision {
  readonly filePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly score: number;
  readonly reasons: readonly string[];
  readonly decision: "selected" | "overlap" | "file-limit" | "size-limit" | "subject-mismatch";
}

export function matchingInvestigationTerms(text: string, terms: readonly string[]): string[] {
  const tokens = new Set(words(text).map(stem));
  return [...new Set(terms.filter((term) => tokens.has(stem(term))))];
}

const matching = matchingInvestigationTerms;

// Question framing is not a repository subject. Keep domain terms such as
// "invoice" or "date" so unrelated configuration files still require evidence.
const INTENT_WORDS = new Set([
  "config", "configure", "setting", "setup", "library", "dependency", "package", "module",
  "application", "app", "load", "read", "find", "locate", "location", "handle", "it", "its", "do", "we", "our",
  "initialize", "initialise", "initialization", "initialisation", "define", "declare", "use", "store", "set", "keep", "kept",
  "server", "start", "startup", "boot", "bootstrap", "listen", "launch", "entry", "entrypoint", "run",
  "auth", "login", "signin", "signup", "session",
  "database", "db", "schema",
  "trace", "workflow", "flow", "overall", "happen", "until",
]);

export function startupPath(path: string): boolean {
  if (isTestSourcePath(path) || isGeneratedSourcePath(path)) return false;
  if (/(?:^|\/)(?:env|config)(?:\/|$)/i.test(path)) return false;
  return manifestPath(path)
    || /(?:^|\/)(?:server|main|bootstrap|entry|instrumentation|cli)(?:[._-][^/]+)?\.[^/]+$/i.test(path)
    || /^(?:src\/)?(?:index|app)\.[^/]+$/i.test(path);
}

export function startupContent(text: string): boolean {
  return /"scripts"\s*:/.test(text)
    || /\b(?:next\s+(?:dev|start)|\.listen\s*\(|createServer\s*\(|Bun\.serve\s*\(|Deno\.serve\s*\(|fastify\s*\(|express\s*\()/.test(text);
}

export function authPath(path: string): boolean {
  if (isTestSourcePath(path) || isGeneratedSourcePath(path)) return false;
  return /(?:^|\/)(?:auth|login|signin|signup|session|oauth|middleware|proxy)(?:[._-][^/]+)?\.[^/]+$/i.test(path)
    || /(?:^|\/)auth\/[^/]+$/i.test(path);
}

export function databasePath(path: string): boolean {
  if (isTestSourcePath(path) || isGeneratedSourcePath(path)) return false;
  return /(?:^|\/)(?:prisma|db|database|datasource|schema|pool)(?:[._-][^/]+)?\.[^/]+$/i.test(path)
    || /(?:^|\/)prisma\/schema\.prisma$/i.test(path);
}

export function databaseContent(text: string): boolean {
  return /\b(?:PrismaClient|PrismaPg|createPool|new\s+Pool|pg\.Pool|drizzle|sequelize|mongoose\.connect|datasource\s+db)\b/.test(text)
    || /@prisma\/adapter/.test(text);
}

export function databaseInitContent(text: string): boolean {
  return /\bnew\s+(?:PrismaClient|PrismaPg|Pool)\b|\b(?:createPrismaClient|getOrCreatePrismaClient|createPgPool|createPool|mongoose\.connect)\b/.test(text);
}

export function hasInvestigationSubject(
  filePath: string,
  text: string,
  terms: readonly string[],
  query: InvestigationQuery,
  symbol = "",
): boolean {
  const subjects = terms.filter((term) => !INTENT_WORDS.has(stem(term)) && !(query.database && stem(term) === "client"));
  if (subjects.length) return matching(`${filePath}\n${symbol}\n${text}`, subjects).length > 0;
  // A general intent question has no domain subject. Require a recognizable
  // file or declaration rather than admitting every candidate.
  const name = filePath.split("/").at(-1) ?? filePath;
  const generalConfigPath = /^(?:(?:app|application|next|nuxt|vite|astro|svelte)[._-])?(?:config|configuration|settings|setup)(?:[._-]|$)/i.test(name)
    || /^(?:(?:app|application)[._-])?(?:env|environment)(?:[._-]|$)/i.test(name);
  const generalDeclaration = /\b(?:const|let|var|function|class)\s+(?:(?:app|application))?(?:config(?:uration)?|settings|setup)\b/i
    .test(`${symbol}\n${text}`);
  if (query.configuration && (generalConfigPath || (!configurationPath(filePath) && generalDeclaration))) return true;
  if (query.dependency && manifestPath(filePath)) return true;
  if (query.startup && (startupPath(filePath) || startupContent(text))) return true;
  if (query.authentication && (authPath(filePath) || matching(`${filePath}\n${symbol}\n${text}`, ["auth", "login", "signin", "signup", "session", "oauth", "nextauth", "jwt"]).length > 0)) return true;
  if (query.database && !isGeneratedSourcePath(filePath) && (databasePath(filePath) || databaseContent(text))) return true;
  return false;
}

/** Score the actual excerpt, so a fragment can be ranked independently. */
export function scoreInvestigationExcerpt(input: {
  filePath: string;
  lines: readonly string[];
  terms: readonly string[];
  query: InvestigationQuery;
  anchorName?: string;
  hasAnchor?: boolean;
  graphRole?: GraphAnchorRole;
  preferred?: boolean;
  weight?: (matches: readonly string[]) => number;
}): { score: number; reasons: string[]; matches: string[] } {
  const { filePath, lines, terms, query } = input;
  const weight = input.weight ?? ((matches: readonly string[]) => matches.length);
  const text = lines.join("\n");
  const pathMatches = matching(filePath, terms);
  const contentMatches = matching(text, terms);
  const symbolMatches = matching(input.anchorName ?? "", terms);
  const subjectPresent = hasInvestigationSubject(filePath, text, terms, query, input.anchorName);
  const reasons: string[] = [];
  let score = 0;
  if (pathMatches.length) { score += 3 * weight(pathMatches); reasons.push("path terms"); }
  if (contentMatches.length) { score += 2 * weight(contentMatches); reasons.push("source terms"); }
  if (symbolMatches.length) { score += 4 * weight(symbolMatches); reasons.push("symbol terms"); }
  if (query.configuration && configurationPath(filePath) && subjectPresent) { score += 5; reasons.push("configuration file"); }
  if (query.dependency && manifestPath(filePath) && subjectPresent) { score += 4; reasons.push("dependency manifest"); }
  if (query.dependency && contentMatches.length && subjectPresent && /\b(import|require|from)\b/.test(text)) {
    score += 2; reasons.push("import syntax");
  }
  if (query.startup && startupPath(filePath) && subjectPresent) { score += 5; reasons.push("server entry point"); }
  if (query.startup && startupContent(text) && subjectPresent) { score += 4; reasons.push("server startup evidence"); }
  if (query.authentication && authPath(filePath) && subjectPresent) { score += 5; reasons.push("authentication module"); }
  if (query.database && !isGeneratedSourcePath(filePath) && databasePath(filePath) && subjectPresent) {
    score += 5; reasons.push("database module");
  }
  if (query.database && !isGeneratedSourcePath(filePath) && databaseContent(text) && subjectPresent) {
    score += 4; reasons.push("database initialization");
  }
  if (query.database && !isGeneratedSourcePath(filePath) && databaseInitContent(text) && subjectPresent) {
    score += 8; reasons.push("database client instantiation");
  }
  const nonEmptyLines = lines.filter((line) => line.trim().length > 0);
  if (!query.dependency && nonEmptyLines.length > 0
    && nonEmptyLines.every((line) => /^\s*(?:import\b|type\b|\}|from\b)/.test(line))
    && !databaseInitContent(text)) {
    score *= 0.4; reasons.push("import-only fragment");
  }
  if (input.preferred) { score += 3; reasons.push("prior citation"); }
  if (input.graphRole === "entry") { score += 7; reasons.push("entry point"); }
  else if (input.graphRole === "execution") { score += 6; reasons.push("execution path"); }
  else if (input.graphRole === "component") { score += 4; reasons.push("component reference"); }
  else if (input.graphRole === "import-fallback") { score += 1; reasons.push("import fallback"); }
  if (input.hasAnchor && !symbolMatches.length) { score += 0.5; reasons.push("source location"); }
  if (isTestSourcePath(filePath) && score > 0) {
    score *= query.testing ? 1.5 : 0.5;
    reasons.push(query.testing ? "testing question" : "test source deprioritized");
  }
  if (isGeneratedSourcePath(filePath) && score > 0) {
    score *= 0.25;
    reasons.push("generated source deprioritized");
  }
  return { score, reasons, matches: contentMatches };
}

function configurationPath(path: string): boolean {
  if (/(?:^|\/)components\//i.test(path) || /\.(?:tsx|jsx)$/i.test(path)) return false;
  const name = path.split("/").at(-1) ?? path;
  return /(^|[._-])(config|configuration|settings|setup)([._-]|$)/i.test(name)
    || /^(?:(?:app|application)[._-])?(?:env|environment)(?:[._-]|$)/i.test(name);
}

function manifestPath(path: string): boolean {
  return /(^|\/)(package\.json|pyproject\.toml|requirements[^/]*\.txt|cargo\.toml|go\.mod|gemfile|pom\.xml|build\.gradle(?:\.kts)?)$/i.test(path);
}

export function expandSourceWindowsForRange(
  lines: readonly string[],
  rawStartLine: number,
  rawEndLine: number,
  maxLines = MAX_SOURCE_WINDOW_LINES,
  overlap = DEFAULT_WINDOW_OVERLAP_LINES,
): Array<{ startLine: number; endLine: number; lines: string[] }> {
  if (!lines.length) return [];
  const boundedMax = Math.max(1, Math.min(maxLines, MAX_SOURCE_WINDOW_LINES));
  const safeStart = Math.max(1, Math.min(rawStartLine, lines.length));
  const safeEnd = Math.max(safeStart, Math.min(rawEndLine, lines.length));
  const totalSpan = safeEnd - safeStart + 1;
  if (totalSpan <= boundedMax) {
    return [{
      startLine: safeStart,
      endLine: safeEnd,
      lines: lines.slice(safeStart - 1, safeEnd),
    }];
  }
  const safeOverlap = Math.max(0, Math.min(overlap, Math.floor(boundedMax / 3)));
  const step = Math.max(1, boundedMax - safeOverlap);
  const windows: Array<{ startLine: number; endLine: number; lines: string[] }> = [];
  for (let start = safeStart; start <= safeEnd; start += step) {
    const end = Math.min(safeEnd, start + boundedMax - 1);
    windows.push({
      startLine: start,
      endLine: end,
      lines: lines.slice(start - 1, end),
    });
    if (end >= safeEnd) break;
  }
  return windows;
}

export function rankSourceWindows(
  candidates: readonly SourceCandidate[],
  terms: readonly string[],
  anchors: readonly SourceAnchor[],
  preferredPaths: readonly string[],
  query: InvestigationQuery = { terms, searchTerms: terms, configuration: false, dependency: false,
    testing: isTestInvestigation(terms.join(" ")) },
): { windows: SourceWindow[]; decisions: RetrievalDecision[] } {
  const preferred = new Set(preferredPaths);
  const frequencies = new Map(terms.map((term) => [term, 0]));
  for (const file of candidates) {
    for (const term of matching(file.filePath + "\n" + file.content, terms)) {
      frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    }
  }
  const termWeights = Object.fromEntries(terms.map((term) =>
    [term, Math.log(1 + (candidates.length + 1) / ((frequencies.get(term) ?? 0) + 1))]));
  const weight = (matches: readonly string[]) => matches.reduce((sum, term) => sum + (termWeights[term] ?? 1), 0);
  const ranked: SourceWindow[] = [];
  const decisions: RetrievalDecision[] = [];
  for (const file of candidates) {
    const lines = file.content.split(/\r?\n/);
    const fileAnchors = anchors.filter((anchor) => anchor.filePath === file.filePath
      && anchor.startLine !== null && anchor.startLine >= 1 && anchor.startLine <= lines.length);
    const hitBuckets = new Map<number, { line: number; name: string; hits: number }>();
    lines.forEach((line, index) => {
      const hits = matching(line, query.searchTerms).length;
      if (!hits) return;
      const bucket = Math.floor(index / 12);
      if (!hitBuckets.has(bucket) || hits > hitBuckets.get(bucket)!.hits) {
        hitBuckets.set(bucket, { line: index + 1, name: "", hits });
      }
    });
    const centers: Array<{ line: number; endLine?: number | null; name: string; graphRole?: GraphAnchorRole }> = [
      ...fileAnchors.map((anchor) => ({
        line: anchor.startLine!, endLine: anchor.endLine, name: anchor.name, graphRole: anchor.graphRole,
      })),
      ...[...hitBuckets.values()].sort((a, b) => b.hits - a.hits || a.line - b.line).slice(0, 96),
      ...(preferred.has(file.filePath) && !fileAnchors.length ? [{ line: 1, name: "" }] : []),
      ...(query.configuration && configurationPath(file.filePath)
        || query.dependency && manifestPath(file.filePath)
        || query.startup && startupPath(file.filePath)
        || query.authentication && authPath(file.filePath)
        || query.database && databasePath(file.filePath)
        ? [{ line: 1, name: "" }] : []),
    ];
    const seen = new Set<string>();
    for (const center of centers) {
      const hasMultiLineBounds = center.endLine !== null && center.endLine !== undefined && center.endLine > center.line;
      const slices = hasMultiLineBounds
        ? expandSourceWindowsForRange(
            lines,
            Math.max(1, center.line - 2),
            Math.min(lines.length, center.endLine! + 2),
            MAX_SOURCE_WINDOW_LINES,
            DEFAULT_WINDOW_OVERLAP_LINES,
          )
        : (() => {
            const startLine = Math.max(1, center.line - 4);
            const endLine = Math.min(lines.length, startLine + 23);
            return [{ startLine, endLine, lines: lines.slice(startLine - 1, endLine) }];
          })();
      for (const slice of slices) {
        const rangeKey = `${slice.startLine}:${slice.endLine}`;
        if (seen.has(rangeKey)) continue;
        seen.add(rangeKey);
        const { startLine, endLine, lines: excerpt } = slice;
        const isExecutionGraphAnchor = center.graphRole === "entry" || center.graphRole === "execution" || center.graphRole === "component";
        const subjectPresent = hasInvestigationSubject(file.filePath, excerpt.join("\n"), terms, query, center.name);
        const subjectFiltered = query.configuration || query.dependency || query.startup || query.authentication || query.database;
        if (!subjectPresent && subjectFiltered && !preferred.has(file.filePath) && !isExecutionGraphAnchor) {
          decisions.push({ filePath: file.filePath, startLine, endLine, score: 0,
            reasons: ["no matching subject or applicable domain evidence"], decision: "subject-mismatch" });
          continue;
        }
        const { score, reasons } = scoreInvestigationExcerpt({ filePath: file.filePath, lines: excerpt, terms, query,
          anchorName: center.name, hasAnchor: Boolean(center.name), graphRole: center.graphRole,
          preferred: preferred.has(file.filePath), weight });
        if (!score) continue;
        ranked.push({ filePath: file.filePath, commitSha: file.commitSha, startLine, endLine,
          lines: excerpt, ranking: { score, reasons, anchorLine: center.line, anchorName: center.name,
            preferred: preferred.has(file.filePath), termWeights } });
      }
    }
  }
  ranked.sort((a, b) => (b.ranking?.score ?? 0) - (a.ranking?.score ?? 0)
    || a.filePath.localeCompare(b.filePath) || a.startLine - b.startLine);
  const windows: SourceWindow[] = [];
  const ranges = new Map<string, Array<{ start: number; end: number }>>();
  let bytes = 0;
  let lineCount = 0;
  for (const window of ranked) {
    const previous = ranges.get(window.filePath) ?? [];
    const size = Buffer.byteLength(window.lines.join("\n"), "utf8");
    const decision: RetrievalDecision["decision"] = previous.some((range) =>
      window.startLine <= range.end && window.endLine >= range.start) ? "overlap"
      : (!ranges.has(window.filePath) && ranges.size >= 12) || previous.length >= 2 ? "file-limit"
      : bytes + size > 40 * 1024 || lineCount + window.lines.length > 1200 ? "size-limit" : "selected";
    decisions.push({ filePath: window.filePath, startLine: window.startLine, endLine: window.endLine,
      score: Number((window.ranking?.score ?? 0).toFixed(2)), reasons: window.ranking?.reasons ?? [], decision });
    if (decision !== "selected") continue;
    windows.push(window);
    previous.push({ start: window.startLine, end: window.endLine });
    ranges.set(window.filePath, previous);
    bytes += size;
    lineCount += window.lines.length;
  }
  return { windows, decisions };
}

export function selectSourceWindows(
  candidates: readonly SourceCandidate[], terms: readonly string[], anchors: readonly SourceAnchor[],
  preferredPaths: readonly string[], query?: InvestigationQuery,
): SourceWindow[] {
  return rankSourceWindows(candidates, terms, anchors, preferredPaths, query).windows;
}
