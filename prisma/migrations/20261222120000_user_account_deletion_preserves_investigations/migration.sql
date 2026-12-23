-- Preserve workspace-scoped investigations when an account is deleted.
-- Existing creator IDs remain intact; deleting a user anonymizes the creator
-- reference so the application can render "Former member".
ALTER TABLE "Investigation"
  DROP CONSTRAINT "Investigation_createdById_fkey";

ALTER TABLE "Investigation"
  ALTER COLUMN "createdById" DROP NOT NULL;

ALTER TABLE "Investigation"
  ADD CONSTRAINT "Investigation_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "User"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
