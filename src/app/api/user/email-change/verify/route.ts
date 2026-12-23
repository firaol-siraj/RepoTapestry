import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuth } from "@/lib/auth";
import { getCurrentSession } from "@/lib/auth-session";
import { consumeAuthEmailChangeSubmitLimits } from "@/lib/auth/signup-limiter";
import { enforceEmailChangeRateLimit } from "@/lib/auth/request-rate-limit";
import { normalizeEmail } from "@/lib/auth/signup-input";
import { prisma } from "@/lib/prisma";
import { ServiceError, toHttpErrorResponse } from "@/lib/services/errors";

const requestSchema = z.object({
  newEmail: z.string().trim().email().max(254),
  otp: z.string().regex(/^\d{6}$/, "Enter the six-digit verification code."),
}).strict();

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const session = await getCurrentSession();
    if (!session) throw new ServiceError("UNAUTHORIZED", 401, "Authentication required.");
    let body: unknown;
    try { body = await request.json(); } catch {
      throw new ServiceError("BAD_REQUEST", 400, "Send a valid email verification request.");
    }
    const input = requestSchema.parse(body);
    const newEmail = normalizeEmail(input.newEmail)!;
    await enforceEmailChangeRateLimit(request, newEmail, consumeAuthEmailChangeSubmitLimits);
    const result = await getAuth().api.changeEmailEmailOTP({
      headers: request.headers,
      body: { newEmail, otp: input.otp },
      asResponse: true,
    });
    if (!result.ok) {
      const status = result.status === 401 || result.status === 403 ? result.status : result.status === 429 ? 429 : 400;
      return NextResponse.json(
        { error: { code: status === 429 ? "RATE_LIMITED" : status === 401 || status === 403 ? "UNAUTHORIZED" : "BAD_REQUEST", message: status === 429 ? "Too many attempts. Try again in a few minutes." : status === 401 || status === 403 ? "Sign in again before changing your email." : "The code could not be verified. Check it and try again." } },
        { status },
      );
    }

    // Keep this session and invalidate other sessions that still carry the old
    // account email in their signed cookie cache.
    await prisma.session.deleteMany({
      where: { userId: session.user.id, id: { not: session.session.id } },
    });

    const response = NextResponse.json({ status: true });
    const headers = result.headers as Headers & { getSetCookie?: () => string[] };
    for (const cookie of headers.getSetCookie?.() ?? []) response.headers.append("set-cookie", cookie);
    return response;
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
