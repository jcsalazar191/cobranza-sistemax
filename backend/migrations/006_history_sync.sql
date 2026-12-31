-- deploy: backward-compatible
-- Explicit, resumable imports only. Does not fetch or rewrite any history.
ALTER TABLE leads
 ADD COLUMN IF NOT EXISTS historial_sync_estado TEXT,
 ADD COLUMN IF NOT EXISTS historial_sync_actualizado TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS historial_sync_error TEXT,
 ADD COLUMN IF NOT EXISTS historial_sync_cursores JSONB NOT NULL DEFAULT '{}'::jsonb;
