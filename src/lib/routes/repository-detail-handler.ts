import { NextResponse } from "next/server";
import { ServiceError, toHttpErrorResponse } from "@/lib/services/errors";

export interface RepositoryDetailRouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string }>;
}

export interface RepositoryDetailRouteDependencies<TRepository> {
  authenticate: () => Promise<string>;
  getRepository: (
    actorUserId: string,
    workspaceId: string,
    repositoryId: string,
  ) => Promise<TRepository>;
}

/** Shared handler body so the API route's auth and response contract are testable. */
export async function handleRepositoryDetailGet<TRepository>(
  context: RepositoryDetailRouteContext,
  dependencies: RepositoryDetailRouteDependencies<TRepository>,
): Promise<NextResponse> {
  try {
    const actorUserId = await dependencies.authenticate();
    const { workspaceId, repositoryId } = await context.params;
    if (!workspaceId || !repositoryId) {
      throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
    }

    const repository = await dependencies.getRepository(
      actorUserId,
      workspaceId,
      repositoryId,
    );
    return NextResponse.json({ repository });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
