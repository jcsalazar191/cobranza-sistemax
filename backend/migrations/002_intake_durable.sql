-- deploy: backward-compatible
-- Historical receipt times remain unknown (NULL); no mass rewrite.
ALTER TABLE lead_mensajes ADD COLUMN IF NOT EXISTS fecha_recepcion TIMESTAMPTZ;
ALTER TABLE lead_mensajes ALTER COLUMN fecha_recepcion SET DEFAULT now();
CREATE TABLE IF NOT EXISTS wa_inbox (
  id BIGSERIAL PRIMARY KEY,
  dedup_key TEXT NOT NULL UNIQUE,
  payload JSONB NOT NULL,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','procesado')),
  intentos INTEGER NOT NULL DEFAULT 0,
  recibido_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  proximo_intento TIMESTAMPTZ NOT NULL DEFAULT now(),
  procesado_en TIMESTAMPTZ,
  ultimo_error TEXT
);
CREATE INDEX IF NOT EXISTS wa_inbox_pendientes ON wa_inbox(proximo_intento, id) WHERE estado = 'pendiente';
