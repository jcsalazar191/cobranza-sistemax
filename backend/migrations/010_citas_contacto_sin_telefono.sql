-- deploy: backward-compatible
-- Un lead puede tener identidad estable de WhatsApp (@lid) aunque WhatsApp no
-- exponga su número. Nunca se genera un teléfono ficticio.
ALTER TABLE leads ALTER COLUMN telefono DROP NOT NULL;

-- La ruta de inserción por LID usa ON CONFLICT (lid). Asegura que el índice
-- único legado siga presente en las bases registradas como baseline.
DO $$ DECLARE lid_att SMALLINT; BEGIN
  SELECT attnum INTO lid_att FROM pg_attribute
   WHERE attrelid = 'leads'::regclass AND attname = 'lid' AND NOT attisdropped;
  IF lid_att IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'leads'::regclass AND contype = 'u' AND conkey = ARRAY[lid_att]
  ) THEN
    ALTER TABLE leads ADD CONSTRAINT leads_lid_key UNIQUE (lid);
  END IF;
END $$;

DO $$ BEGIN
  ALTER TABLE leads ADD CONSTRAINT leads_identidad_contacto_chk
    CHECK (telefono IS NOT NULL OR lid IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
