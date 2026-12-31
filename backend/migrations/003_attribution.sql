-- deploy: backward-compatible
-- New evidence only. No campaign/source is inferred for historical messages.
ALTER TABLE leads
 ADD COLUMN IF NOT EXISTS fuente TEXT,
 ADD COLUMN IF NOT EXISTS pagina_entrada TEXT,
 ADD COLUMN IF NOT EXISTS pagina_origen TEXT,
 ADD COLUMN IF NOT EXISTS anuncio_previo BOOLEAN NOT NULL DEFAULT FALSE,
 ADD COLUMN IF NOT EXISTS atribucion_fecha TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS atribucion_mensaje_id INTEGER REFERENCES lead_mensajes(id) ON DELETE SET NULL,
 ADD COLUMN IF NOT EXISTS atribucion_tipo TEXT CHECK (atribucion_tipo IN ('mensaje','manual'));

CREATE TABLE IF NOT EXISTS lead_atribuciones (
 id BIGSERIAL PRIMARY KEY,
 lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
 mensaje_id INTEGER UNIQUE REFERENCES lead_mensajes(id) ON DELETE SET NULL,
 fuente TEXT,
 pagina_entrada TEXT,
 pagina_origen TEXT,
 anuncio_previo BOOLEAN NOT NULL DEFAULT FALSE,
 fecha TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 tipo TEXT NOT NULL CHECK(tipo IN ('mensaje','manual')),
 actor TEXT
);
CREATE INDEX IF NOT EXISTS idx_lead_atribuciones_lead_fecha ON lead_atribuciones(lead_id,fecha,id);
CREATE INDEX IF NOT EXISTS idx_leads_fuente ON leads(fuente);
