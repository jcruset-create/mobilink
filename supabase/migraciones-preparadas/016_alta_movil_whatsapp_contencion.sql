/*
 * Alta móvil y WhatsApp · contención de las tablas de WhatsApp y borradores
 * PREPARADA, **SIN APLICAR**
 *
 * ── QUÉ CIERRA ────────────────────────────────────────────────────────────
 *
 * Consulta de solo lectura a producción (10-12-2026): estas cuatro tablas
 * existen desde antes de la línea «Alta móvil y WhatsApp», no tienen RLS y
 * los roles `anon` y `authenticated` tienen SELECT (y el resto de permisos)
 * por los privilegios por defecto de Supabase. Con la clave pública del
 * proyecto, que va dentro de las apps, se pueden leer por la API REST:
 *
 *   whatsapp_messages           mensajes de WhatsApp (teléfonos, textos)
 *   whatsapp_capture_messages   mensajes de las capturas (fotos, ubicaciones)
 *   whatsapp_capture_sessions   sesiones de captura (teléfonos de conductor)
 *   assistance_drafts           borradores de alta (cliente, matrícula, avería)
 *
 * `docs/FASE0_tablas_sin_rls.md` (línea de seguridad) clasifica las dos
 * primeras como «Contención» y las dos últimas como «Fase 3». Esta migración
 * adelanta las cuatro porque el piloto de captura WhatsApp v2 hace crecer
 * precisamente su contenido. Las tablas nuevas de A1, A2 y C3a ya nacen
 * cerradas (RLS sin políticas y REVOKE en su propio init).
 *
 * ── POR QUÉ NO ROMPE NADA ─────────────────────────────────────────────────
 *
 * - El servidor se conecta con `DATABASE_URL` como dueño de las tablas: el
 *   dueño no está sujeto a RLS (no se usa FORCE) ni a estos REVOKE.
 * - Ningún cliente las lee con supabase-js: búsqueda en `src/`, las apps
 *   Flutter y `supabase/functions/` sin resultados (solo se leen así tablas
 *   `tc_*`). `scripts/reparar-fotos-twilio.ts` usa `pg` directo y Storage.
 * - No hay suscripciones Realtime (`postgres_changes`) a estas tablas.
 * - `service_role` no se toca.
 *
 * ── CÓMO APLICARLA ────────────────────────────────────────────────────────
 *
 * 1. Ejecutar la VERIFICACIÓN PREVIA (abajo, solo lectura) y mirar la salida.
 * 2. Ejecutar el bloque de CAMBIOS (una transacción).
 * 3. Ejecutar la VERIFICACIÓN POSTERIOR: las cuatro con RLS = true, 0
 *    políticas y ningún privilegio para anon/authenticated.
 * 4. Probar en el panel: bandeja de WhatsApp, captura v1, alta desde
 *    borrador. Deben seguir igual (van por el servidor).
 *
 * Coordinación: avisar a la línea de seguridad (plan #874) para que marque
 * estas cuatro como cerradas en su inventario y no las repita.
 */

-- ═══ VERIFICACIÓN PREVIA (solo lectura) ═════════════════════════════════
-- SELECT c.relname, c.relrowsecurity AS rls,
--        (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS politicas,
--        has_table_privilege('anon', c.oid, 'SELECT') AS anon_select,
--        has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_select,
--        pg_get_userbyid(c.relowner) AS dueno
--   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
--  WHERE n.nspname = 'public'
--    AND c.relname IN ('whatsapp_messages','whatsapp_capture_messages','whatsapp_capture_sessions','assistance_drafts')
--  ORDER BY 1;
-- Esperado hoy: rls=false, politicas=0, anon_select=true, auth_select=true.
-- Si alguna ya tiene políticas, PARAR: alguien la usa por la API y hay que
-- revisar quién antes de cerrarla.

-- ═══ CAMBIOS ════════════════════════════════════════════════════════════
BEGIN;

ALTER TABLE public.whatsapp_messages          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_capture_messages  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_capture_sessions  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assistance_drafts          ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.whatsapp_messages          FROM anon, authenticated;
REVOKE ALL ON public.whatsapp_capture_messages  FROM anon, authenticated;
REVOKE ALL ON public.whatsapp_capture_sessions  FROM anon, authenticated;
REVOKE ALL ON public.assistance_drafts          FROM anon, authenticated;

-- Las secuencias de esas tablas tampoco tienen por qué ser de la API.
DO $$
DECLARE s record;
BEGIN
  FOR s IN
    SELECT seq.relname
      FROM pg_class seq
      JOIN pg_depend d ON d.objid = seq.oid AND d.deptype IN ('a','i')
      JOIN pg_class t ON t.oid = d.refobjid
      JOIN pg_namespace n ON n.oid = seq.relnamespace
     WHERE seq.relkind = 'S' AND n.nspname = 'public'
       AND t.relname IN ('whatsapp_messages','whatsapp_capture_messages','whatsapp_capture_sessions','assistance_drafts')
  LOOP
    EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM anon, authenticated', s.relname);
  END LOOP;
END $$;

COMMIT;

-- ═══ VERIFICACIÓN POSTERIOR (solo lectura) ══════════════════════════════
-- La misma consulta de la verificación previa. Esperado: rls=true,
-- politicas=0, anon_select=false, auth_select=false.

-- ═══ VUELTA ATRÁS (comentada a propósito) ═══════════════════════════════
-- Reabrir estas tablas es RESTAURAR la exposición. Solo si una pantalla deja
-- de funcionar y se demuestra que leía por la API; y solo la tabla afectada:
--
-- ALTER TABLE public.<tabla> DISABLE ROW LEVEL SECURITY;
-- GRANT SELECT, INSERT, UPDATE, DELETE ON public.<tabla> TO anon, authenticated;
