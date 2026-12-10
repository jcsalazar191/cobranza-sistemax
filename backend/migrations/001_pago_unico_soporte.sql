-- deploy: backward-compatible
-- Agrega modalidad de pago unico y clasifica compras/renovaciones sin alterar
-- los pagos historicos, que continúan siendo cuotas.
ALTER TABLE clientes
  ADD COLUMN IF NOT EXISTS modalidad TEXT NOT NULL DEFAULT 'RECURRENTE',
  ADD COLUMN IF NOT EXISTS precio_soporte NUMERIC(10,2) NOT NULL DEFAULT 250,
  ADD COLUMN IF NOT EXISTS soporte_hasta DATE;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clientes_modalidad_check') THEN
    ALTER TABLE clientes ADD CONSTRAINT clientes_modalidad_check
      CHECK (modalidad IN ('RECURRENTE', 'PAGO_UNICO'));
  END IF;
END $$;

ALTER TABLE pagos
  ADD COLUMN IF NOT EXISTS concepto TEXT NOT NULL DEFAULT 'CUOTA';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pagos_concepto_check') THEN
    ALTER TABLE pagos ADD CONSTRAINT pagos_concepto_check
      CHECK (concepto IN ('CUOTA', 'PAGO_UNICO', 'RENOVACION_SOPORTE'));
  END IF;
END $$;
