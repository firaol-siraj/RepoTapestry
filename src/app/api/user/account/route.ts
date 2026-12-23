import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuth } from "@/lib/auth";
import { getCurrentSession } from "@/lib/auth-session";
import { prisma } from "@/lib/prisma";
import { ServiceError, toHttpErrorResponse } from "@/lib/services/errors";
import { assertAccountDeletionAllowed } from "@/lib/services/account-management-service";

const deleteAccountSchema = z.object({
  confirmation: z.literal("DELETE", { error: "Type DELETE to confirm account removal." }),
  password: z.string().max(128).optional(),
}).strict();

export async function DELETE(request: Request): Promise<NextResponse> {
  try {
    const session = await getCurrentSession();
    if (!session) throw new ServiceError("UNAUTHORIZED", 401, "Authentication required.");
    let body: unknown;
    try { body = await request.json(); } catch {
      throw new ServiceError("BAD_REQUEST", 400, "Send a valid account deletion confirmation.");
    }
    const input = deleteAccountSchema.parse(body);
    await assertAccountDeletionAllowed(session.user.id);

    const credential = await prisma.account.findFirst({
      where: { userId: session.user.id, providerId: "credential" },
      select: { id: true },
    });
    if (credential && !input.password) {
      throw new ServiceError("BAD_REQUEST", 400, "Enter your current password to delete this account.");
    }

    let result: Response;
    try {
      result = await getAuth().api.deleteUser({
        headers: request.headers,
        body: input.password ? { password: input.password } : {},
        asResponse: true,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("workspace_member_owner_required") || message.includes("Workspace must retain at least one owner")) {
        throw new ServiceError("CONFLICT", 409, "Transfer workspace ownership before deleting this account.");
      }
      throw error;
    }
    if (!result.ok) {
      const responseBody = await result.clone().json().catch(() => null) as { message?: unknown; error?: { message?: unknown } } | null;
      const failureMessage = [responseBody?.message, responseBody?.error?.message].filter((value): value is string => typeof value === "string").join(" ");
      if (failureMessage.includes("workspace_member_owner_required") || failureMessage.includes("Workspace must retain at least one owner")) {
        throw new ServiceError("CONFLICT", 409, "Transfer workspace ownership before deleting this account.");
      }
      const status = result.status === 401 || result.status === 403 ? result.status : 400;
      throw new ServiceError(
        status === 401 ? "UNAUTHORIZED" : status === 403 ? "FORBIDDEN" : "PRECONDITION_FAILED",
        status === 401 ? 401 : status === 403 ? 403 : 412,
        status === 401 || status === 403
          ? "Sign in again before deleting this account."
          : "Account deletion could not be confirmed. Check your password and try again.",
      );
    }

    const response = NextResponse.json({ success: true });
    const headers = result.headers as Headers & { getSetCookie?: () => string[] };
    for (const cookie of headers.getSetCookie?.() ?? []) response.headers.append("set-cookie", cookie);
    return response;
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
