-- deploy: backward-compatible
-- Only live events after deploy. No historical messages or appointments are replayed.
CREATE TABLE IF NOT EXISTS agenda_entradas (
  mensaje_id INTEGER PRIMARY KEY REFERENCES lead_mensajes(id) ON DELETE CASCADE,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','procesado','vencido')),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  proximo_intento TIMESTAMPTZ NOT NULL DEFAULT now() + interval '30 seconds',
  intentos INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_agenda_entradas ON agenda_entradas(proximo_intento) WHERE estado = 'pendiente';
CREATE TABLE IF NOT EXISTS agenda_solicitudes (
  id SERIAL PRIMARY KEY,
  codigo TEXT NOT NULL UNIQUE,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  mensaje_id INTEGER NOT NULL UNIQUE REFERENCES lead_mensajes(id) ON DELETE CASCADE,
  estado TEXT NOT NULL CHECK (estado IN ('pendiente','agendada','descartada','vencida')),
  motivo TEXT NOT NULL,
  requiere_revision BOOLEAN NOT NULL DEFAULT false,
  fecha_propuesta TIMESTAMPTZ,
  cita_id INTEGER REFERENCES citas(id) ON DELETE SET NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  vence_en TIMESTAMPTZ NOT NULL DEFAULT now() + interval '24 hours'
);
CREATE INDEX IF NOT EXISTS idx_agenda_solicitudes ON agenda_solicitudes(lead_id, estado);
CREATE TABLE IF NOT EXISTS agenda_ordenes (
  wa_id TEXT PRIMARY KEY,
  codigo TEXT NOT NULL,
  accion TEXT NOT NULL CHECK (accion IN ('agendar','descartar','cancelar')),
  horario TEXT,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','procesado','vencido')),
  fecha_evento TIMESTAMPTZ NOT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agenda_avisos (
  id SERIAL PRIMARY KEY,
  solicitud_id INTEGER NOT NULL REFERENCES agenda_solicitudes(id) ON DELETE CASCADE,
  clase TEXT NOT NULL CHECK (clase IN ('consulta','resultado')),
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','enviando','enviado','incierto','omitido')),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (solicitud_id, clase)
);
CREATE TABLE IF NOT EXISTS cita_recordatorio_intentos (
  cita_id INTEGER NOT NULL REFERENCES citas(id) ON DELETE CASCADE,
  fecha_hora TIMESTAMPTZ NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('enviando','enviado','incierto')),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(cita_id,fecha_hora)
);
INSERT INTO config (clave, valor) VALUES ('auto_agenda_whatsapp', 'true') ON CONFLICT DO NOTHING;
