import { connection, NextResponse } from "next/server";
import { checkDatabaseHealth } from "@/lib/db";

export async function GET(): Promise<NextResponse> {
  await connection();

  const db = await checkDatabaseHealth();
  const timestamp = new Date().toISOString();

  if (!db.ok) {
    return NextResponse.json(
      {
        status: "error",
        timestamp,
        checks: {
          database: {
            status: "down",
          },
        },
      },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  return NextResponse.json(
    {
      status: "ok",
      timestamp,
      checks: {
        database: {
          status: "up",
          latencyMs: db.latencyMs,
        },
      },
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
