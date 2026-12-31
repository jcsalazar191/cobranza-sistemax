-- deploy: backward-compatible
-- Explicit links only; no inference from phones or historical pipeline labels.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS cliente_id INTEGER REFERENCES clientes(id) ON DELETE SET NULL;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS origen TEXT NOT NULL DEFAULT 'historico'
 CHECK (origen IN ('historico','manual','ia'));
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_cliente_unico ON leads(cliente_id) WHERE cliente_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS lead_cliente_eventos (
 id BIGSERIAL PRIMARY KEY,
 lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
 cliente_anterior_id INTEGER REFERENCES clientes(id) ON DELETE SET NULL,
 cliente_id INTEGER REFERENCES clientes(id) ON DELETE SET NULL,
 fecha TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 actor TEXT
);
