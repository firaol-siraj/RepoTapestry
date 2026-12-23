import "server-only";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/lib/prisma";

let cached: { expiresAt: number; pending: string[] } | null = null;
const CACHE_TTL_MS = 5_000;

export function findPendingMigrations(
  localMigrations: readonly string[],
  appliedMigrations: readonly string[],
): string[] {
  const applied = new Set(appliedMigrations);
  return localMigrations.filter((migration) => !applied.has(migration));
}

/**
 * Development-only check used before rendering authenticated application pages.
 * Reads only migration metadata; it does not introspect application tables.
 */
export async function getPendingDatabaseMigrations(): Promise<string[]> {
  if (process.env.NODE_ENV !== "development") return [];
  if (cached && cached.expiresAt > Date.now()) return cached.pending;

  const migrationRoot = path.join(process.cwd(), "prisma", "migrations");
  const entries = await readdir(migrationRoot, { withFileTypes: true });
  const localMigrations = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  const migrationTable = await prisma.$queryRaw<
    { table_name: string | null }[]
  >`SELECT to_regclass('public._prisma_migrations')::text AS table_name`;

  let appliedMigrations: string[] = [];
  if (migrationTable[0]?.table_name) {
    const rows = await prisma.$queryRaw<
      { migration_name: string }[]
    >`SELECT migration_name FROM public."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    appliedMigrations = rows.map((row) => row.migration_name);
  }

  const pending = findPendingMigrations(localMigrations, appliedMigrations);
  cached = { expiresAt: Date.now() + CACHE_TTL_MS, pending };
  return pending;
}
