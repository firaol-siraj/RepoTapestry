import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { getDependencyGraphForWorkspace } from "@/lib/graph/dependency-graph-service";
import {
  handleDependencyGraphGet,
  type DependencyGraphRouteContext,
} from "@/lib/routes/dependency-graph-handler";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

export async function GET(
  request: Request,
  context: DependencyGraphRouteContext,
): Promise<NextResponse> {
  return handleDependencyGraphGet(request, context, {
    authenticate: requireApiUserId,
    enforceRateLimit: enforceUserRateLimit,
    getGraph: getDependencyGraphForWorkspace,
  });
}
