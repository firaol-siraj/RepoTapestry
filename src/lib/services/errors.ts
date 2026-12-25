import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { DATABASE_MIGRATIONS_PENDING_MESSAGE } from "@/lib/migration-errors";

export type ServiceErrorCode =
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "BAD_GATEWAY"
  | "SERVICE_UNAVAILABLE"
  | "PRECONDITION_FAILED";

export class ServiceError extends Error {
  readonly code: ServiceErrorCode;
  readonly statusCode: number;
  readonly field?: string;

  constructor(code: ServiceErrorCode, statusCode: number, message: string, field?: string) {
    super(message);
    this.name = "ServiceError";
    this.code = code;
    this.statusCode = statusCode;
    this.field = field;
  }
}

export function isServiceError(error: unknown): error is ServiceError {
  return error instanceof ServiceError;
}

export class IngestionCancelledError extends Error {
  readonly code = "INGESTION_CANCELLED";

  constructor(message = "Repository ingestion was cancelled.") {
    super(message);
    this.name = "IngestionCancelledError";
  }
}

export function isCancellationError(error: unknown): boolean {
  if (error instanceof IngestionCancelledError) {
    return true;
  }
  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "ABORT_ERR"
  ) {
    return true;
  }
  return false;
}

export function throwIfAborted(signal?: AbortSignal, message?: string): void {
  if (!signal?.aborted) {
    return;
  }
  if (signal.reason instanceof IngestionCancelledError) {
    throw signal.reason;
  }
  throw new IngestionCancelledError(message);
}

export function toHttpErrorResponse(error: unknown): NextResponse {
  if (error instanceof ServiceError) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
        ...(error.field ? { field: error.field } : {}),
        },
      },
      { status: error.statusCode },
    );
  }

  if (error instanceof ZodError) {
    const firstIssue = error.issues[0];
    return NextResponse.json(
      {
        error: {
          code: "BAD_REQUEST",
          message: firstIssue?.message ?? "Invalid request payload.",
          ...(typeof firstIssue?.path[0] === "string"
            ? { field: firstIssue.path[0] }
            : {}),
        },
      },
      { status: 400 },
    );
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2021" || error.code === "P2022") {
      return NextResponse.json(
        {
          error: {
            code: "SERVICE_UNAVAILABLE",
            message: DATABASE_MIGRATIONS_PENDING_MESSAGE,
          },
        },
        { status: 503 },
      );
    }

    if (error.code === "P2002") {
      return NextResponse.json(
        {
          error: {
            code: "CONFLICT",
            message: "A record with the same unique identifier already exists.",
          },
        },
        { status: 409 },
      );
    }

    if (error.code === "P2025") {
      return NextResponse.json(
        {
          error: {
            code: "NOT_FOUND",
            message: "The requested resource was not found.",
          },
        },
        { status: 404 },
      );
    }
  }

  // Error messages from provider SDKs and validators can contain user code or
  // model output. Keep server logs free of investigation content.
  console.error("[api] Unexpected request failure");

  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected internal error occurred.",
      },
    },
    { status: 500 },
  );
}
