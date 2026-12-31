-- deploy: backward-compatible
-- Enable the requested keyword responder. Admins can turn it off in config.
INSERT INTO config (clave, valor) VALUES ('auto_responder_claves', 'true')
ON CONFLICT (clave) DO NOTHING;
