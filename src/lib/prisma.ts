import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { PrismaClient } from "@/generated/prisma/client";
import { getDatabaseEnv } from "@/lib/env";

type GlobalPrismaState = typeof globalThis & {
  __repoTapestryPgPool?: Pool;
  __repoTapestryPrisma?: PrismaClient;
};

const globalForPrisma = globalThis as GlobalPrismaState;

function createPgPool(connectionString: string): Pool {
  const isProduction = process.env.NODE_ENV === "production";

  const pool = new Pool({
    connectionString,

    // Keep connection usage low with Supabase transaction pooling.
    max: isProduction ? 1 : 3,

    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,

    statement_timeout: 10_000,

    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  });

  pool.on("error", (error) => {
    console.error("[pg] Unexpected idle client error:", error.message);
  });

  return pool;
}

function createPrismaClient(
  pool: Pool,
  isDevelopment: boolean,
): PrismaClient {
  const adapter = new PrismaPg(pool);

  return new PrismaClient({
    adapter,
    log: isDevelopment ? ["error", "warn"] : ["error"],
  });
}

function getOrCreatePrismaClient(): PrismaClient {
  if (globalForPrisma.__repoTapestryPrisma) {
    return globalForPrisma.__repoTapestryPrisma;
  }

  const env = getDatabaseEnv();
  const isDevelopment = env.nodeEnv === "development";

  const pool =
    globalForPrisma.__repoTapestryPgPool ??
    createPgPool(env.databaseUrl);

  const client = createPrismaClient(pool, isDevelopment);

  if (env.nodeEnv !== "production") {
    globalForPrisma.__repoTapestryPgPool = pool;
    globalForPrisma.__repoTapestryPrisma = client;
  }

  return client;
}

export const prisma: PrismaClient = getOrCreatePrismaClient();
