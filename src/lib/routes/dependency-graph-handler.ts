import { NextResponse } from "next/server";
import type { getDependencyGraphForWorkspace } from "@/lib/graph/dependency-graph-service";
import { toHttpErrorResponse } from "@/lib/services/errors";

export interface DependencyGraphRouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string }>;
}

export interface DependencyGraphHandlerDeps {
  authenticate: () => Promise<string>;
  enforceRateLimit: (
    userId: string,
    scope: string,
    maxRequests: number,
    windowMs: number,
  ) => void;
  getGraph: typeof getDependencyGraphForWorkspace;
}

/**
 * Handles `GET /api/workspaces/[workspaceId]/repositories/[repositoryId]/graph`
 * with injectable dependencies for direct route-handler unit testing.
 */
export async function handleDependencyGraphGet(
  request: Request,
  context: DependencyGraphRouteContext,
  deps: DependencyGraphHandlerDeps,
): Promise<NextResponse> {
  try {
    const userId = await deps.authenticate();
    deps.enforceRateLimit(userId, "dependency-graph", 60, 60_000);

    const { workspaceId, repositoryId } = await context.params;
    const sp = new URL(request.url).searchParams;

    const rawQuery = {
      kind: sp.get("kind") ?? undefined,
      edgeType: sp.get("edgeType") ?? undefined,
      confidence: sp.get("confidence") ?? undefined,
      resolutionStatus: sp.get("resolutionStatus") ?? undefined,
      filePath: sp.get("filePath") ?? undefined,
      focusNodeId: sp.get("focusNodeId") ?? undefined,
      direction: sp.get("direction") ?? undefined,
      depth: sp.get("depth") ?? undefined,
      cursor: sp.get("cursor") ?? undefined,
      limit: sp.get("limit") ?? undefined,
    };

    const graph = await deps.getGraph(
      userId,
      workspaceId,
      repositoryId,
      rawQuery as Parameters<typeof getDependencyGraphForWorkspace>[3],
    );

    return NextResponse.json(graph, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
