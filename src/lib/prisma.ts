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
  const pool = new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 10_000,
  });

  pool.on("error", (err) => {
    console.error("[pg] Unexpected idle client error:", err.message);
  });

  return pool;
}

function createPrismaClient(pool: Pool, isDevelopment: boolean): PrismaClient {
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
    globalForPrisma.__repoTapestryPgPool ?? createPgPool(env.databaseUrl);
  const client = createPrismaClient(pool, isDevelopment);

  if (env.nodeEnv !== "production") {
    globalForPrisma.__repoTapestryPgPool = pool;
    globalForPrisma.__repoTapestryPrisma = client;
  }

  return client;
}

export const prisma: PrismaClient = getOrCreatePrismaClient();
