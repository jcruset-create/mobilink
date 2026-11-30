-- Recepciones · fase 10: SMS de respaldo cuando el WhatsApp no llega.
-- Gemela de server/recepciones/schema.ts (se aplica sola al arrancar).

ALTER TABLE rcp_avisos DROP CONSTRAINT IF EXISTS rcp_avisos_canal_check;
ALTER TABLE rcp_avisos ADD CONSTRAINT rcp_avisos_canal_check CHECK (canal IN ('WHATSAPP','SMS'));
