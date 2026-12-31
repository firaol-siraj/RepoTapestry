import { ServiceError } from "@/lib/services/errors";

export type GenerationFailureKind =
  | "timeout" | "http" | "unavailable" | "invalid-output" | "context";

export class GenerationError extends ServiceError {
  constructor(
    readonly kind: GenerationFailureKind,
    message: string,
    readonly details: { httpStatus?: number; issueCount?: number; category?: string } = {},
  ) {
    super("BAD_GATEWAY", 502, message);
    this.name = "GenerationError";
  }
}
