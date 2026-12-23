CREATE OR REPLACE FUNCTION enforce_workspace_has_owner()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  workspace_ids text[];
  target_workspace_id text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."workspaceId" <> NEW."workspaceId" THEN
    workspace_ids := ARRAY[OLD."workspaceId", NEW."workspaceId"];
  ELSIF TG_OP = 'DELETE' THEN
    workspace_ids := ARRAY[OLD."workspaceId"];
  ELSE
    workspace_ids := ARRAY[NEW."workspaceId"];
  END IF;

  FOREACH target_workspace_id IN ARRAY workspace_ids LOOP
    PERFORM 1
    FROM "Workspace"
    WHERE "id" = target_workspace_id
    FOR UPDATE;

    IF FOUND AND NOT EXISTS (
      SELECT 1
      FROM "WorkspaceMember"
      WHERE "workspaceId" = target_workspace_id
        AND "role" = 'OWNER'
    ) THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        CONSTRAINT = 'workspace_member_owner_required',
        MESSAGE = 'Workspace must retain at least one owner.';
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER workspace_member_owner_required
AFTER UPDATE OR DELETE ON "WorkspaceMember"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION enforce_workspace_has_owner();
