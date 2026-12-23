export const DATABASE_MIGRATIONS_PENDING_MESSAGE =
  "Database migrations are pending. Run `npx prisma migrate deploy`.";

export class DatabaseMigrationsPendingError extends Error {
  constructor() {
    super(DATABASE_MIGRATIONS_PENDING_MESSAGE);
    this.name = "DatabaseMigrationsPendingError";
  }
}
