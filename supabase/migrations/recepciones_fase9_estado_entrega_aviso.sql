-- Recepciones · fase 9: lo que pasó con el aviso después de mandarlo.
-- Gemela de server/recepciones/schema.ts (se aplica sola al arrancar).
-- «ENVIADO» sólo es que Twilio aceptó el mensaje; aquí queda si llegó al
-- móvil, si se leyó o por qué no llegó, según el callback de estado.

ALTER TABLE rcp_avisos ADD COLUMN IF NOT EXISTS estado_entrega TEXT;
ALTER TABLE rcp_avisos ADD COLUMN IF NOT EXISTS error_entrega TEXT;
ALTER TABLE rcp_avisos ADD COLUMN IF NOT EXISTS entrega_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS rcp_avisos_ref_idx ON rcp_avisos(referencia_externa) WHERE referencia_externa IS NOT NULL;
