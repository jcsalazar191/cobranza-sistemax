-- deploy: backward-compatible
-- Sin backfill: estado legacy, notas y memoria IA no prueban una decision comercial.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS etapa_comercial TEXT
  CHECK (etapa_comercial IN ('nuevo','contactado','atendido','demo','cotizado','por_pagar','convertido','descartado'));
ALTER TABLE leads ADD COLUMN IF NOT EXISTS etapa_actualizada_en TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS lead_etapas (
  id BIGSERIAL PRIMARY KEY,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  etapa_anterior TEXT,
  etapa TEXT CHECK (etapa IN ('nuevo','contactado','atendido','demo','cotizado','por_pagar','convertido','descartado')),
  fecha TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  actor TEXT,
  nota TEXT,
  origen TEXT NOT NULL DEFAULT 'manual' CHECK (origen = 'manual')
);
CREATE INDEX IF NOT EXISTS idx_lead_etapas_fecha ON lead_etapas(fecha, lead_id);
CREATE INDEX IF NOT EXISTS idx_lead_etapas_lead ON lead_etapas(lead_id, fecha, id);

CREATE TABLE IF NOT EXISTS cita_eventos (
  id BIGSERIAL PRIMARY KEY,
  cita_id INTEGER NOT NULL REFERENCES citas(id) ON DELETE CASCADE,
  fecha TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  estado_anterior TEXT,
  estado TEXT NOT NULL,
  fecha_hora TIMESTAMPTZ NOT NULL,
  recordatorio_minutos INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cita_eventos_cita ON cita_eventos(cita_id, fecha, id);

-- Audita cambios futuros tambien si los hace el sincronizador de memoria existente.
-- No crea eventos ni altera resultados de citas historicas al migrar.
CREATE OR REPLACE FUNCTION registrar_cita_evento() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO cita_eventos(cita_id, estado, fecha_hora, recordatorio_minutos)
      VALUES (NEW.id, NEW.estado, NEW.fecha_hora, NEW.recordatorio_minutos);
  ELSIF ROW(OLD.estado, OLD.fecha_hora, OLD.recordatorio_minutos)
      IS DISTINCT FROM ROW(NEW.estado, NEW.fecha_hora, NEW.recordatorio_minutos) THEN
    INSERT INTO cita_eventos(cita_id, estado_anterior, estado, fecha_hora, recordatorio_minutos)
      VALUES (NEW.id, OLD.estado, NEW.estado, NEW.fecha_hora, NEW.recordatorio_minutos);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_cita_evento ON citas;
CREATE TRIGGER trg_cita_evento AFTER INSERT OR UPDATE ON citas
  FOR EACH ROW EXECUTE FUNCTION registrar_cita_evento();
