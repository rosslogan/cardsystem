-- Enforce the append-only contract of "AuditLog" at the database level.
--
-- The application never updates or deletes audit rows; this trigger makes that
-- a hard guarantee rather than a convention, so a compromised code path (or a
-- careless operator) cannot rewrite compliance history. INSERTs and TRUNCATE
-- during test resets are unaffected (row-level BEFORE triggers do not fire on
-- TRUNCATE).
CREATE OR REPLACE FUNCTION cardsystem_audit_log_immutable()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only: % is not permitted', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_append_only ON "AuditLog";

CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION cardsystem_audit_log_immutable();
