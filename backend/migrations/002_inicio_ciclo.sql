-- deploy: backward-compatible
-- Permite separar la fecha real del cobro del inicio del ciclo contratado.
ALTER TABLE clientes
  ADD COLUMN IF NOT EXISTS inicio_ciclo DATE;

ALTER TABLE clientes
  ADD COLUMN IF NOT EXISTS mes_prueba BOOLEAN NOT NULL DEFAULT FALSE;
