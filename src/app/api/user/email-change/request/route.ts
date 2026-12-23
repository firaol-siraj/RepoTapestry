import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuth } from "@/lib/auth";
import { getCurrentSession } from "@/lib/auth-session";
import { consumeAuthEmailChangeRequestLimits } from "@/lib/auth/signup-limiter";
import { enforceEmailChangeRateLimit } from "@/lib/auth/request-rate-limit";
import { normalizeEmail } from "@/lib/auth/signup-input";
import { authEmailDeliveryAvailable } from "@/lib/services/invitation-email-service";
import { ServiceError, toHttpErrorResponse } from "@/lib/services/errors";

const requestSchema = z.object({ newEmail: z.string().trim().email().max(254) }).strict();

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const session = await getCurrentSession();
    if (!session) throw new ServiceError("UNAUTHORIZED", 401, "Authentication required.");
    if (!authEmailDeliveryAvailable()) {
      throw new ServiceError("SERVICE_UNAVAILABLE", 503, "Email delivery is not configured for this deployment.");
    }
    let body: unknown;
    try { body = await request.json(); } catch {
      throw new ServiceError("BAD_REQUEST", 400, "Send a valid email change request.");
    }
    const input = requestSchema.parse(body);
    const newEmail = normalizeEmail(input.newEmail)!;
    await enforceEmailChangeRateLimit(request, newEmail, consumeAuthEmailChangeRequestLimits);
    const result = await getAuth().api.requestEmailChangeEmailOTP({
      headers: request.headers,
      body: { newEmail },
      asResponse: true,
    });
    if (!result.ok && (result.status === 429 || result.status === 503 || result.status === 401 || result.status === 403)) {
      return NextResponse.json(
        { error: { code: result.status === 429 ? "RATE_LIMITED" : result.status === 503 ? "SERVICE_UNAVAILABLE" : "UNAUTHORIZED", message: result.status === 429 ? "Too many attempts. Try again in a few minutes." : result.status === 503 ? "Email change is temporarily unavailable. Try again shortly." : "Sign in again before changing your email." } },
        { status: result.status },
      );
    }
    if (!result.ok && result.status < 500) {
      throw new ServiceError("BAD_REQUEST", 400, "Email change could not be started. Check the address and try again.");
    }
    // Provider failures are intentionally normalized so delivery errors cannot
    // reveal whether the destination email belongs to another account.
    return NextResponse.json({ status: true, message: "If this address can be changed, a verification code will arrive shortly." });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
