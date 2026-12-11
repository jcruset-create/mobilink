/*
 * ENSAYO de la migración 016 en la base de STAGING · SOLO STAGING
 *
 * Se pega entero en el editor SQL de Supabase del proyecto de PRUEBAS
 * (roninkyaqspavnggmdfm) y se pulsa «Run». Si la base no es la de pruebas,
 * el primer bloque se para con un error y no se toca nada.
 *
 *   0. Identidad: tiene que existir la marca mobilink_meta.entorno = 'pruebas'
 *      y no puede ser el proyecto de producción.
 *   1. Copia: estado de RLS, políticas y permisos de las cuatro tablas y sus
 *      secuencias, y una copia de sus filas, en el esquema ensayo_016.
 *   2. La migración 016 tal cual (mismo bloque que
 *      supabase/migraciones-preparadas/016_alta_movil_whatsapp_contencion.sql).
 *   3. La misma migración OTRA VEZ: tiene que pasar sin error (idempotencia).
 *   4. Comprobación: RLS activo, 0 políticas, sin permisos para anon ni
 *      authenticated, y prueba EFECTIVA (SET ROLE anon / authenticated y leer).
 *      Si algo no cuadra, se para con error y se deshace todo el ensayo.
 *
 * La salida final es una tabla con una fila por comprobación: todas «OK»
 * (o «AVISO» en la lectura real si el editor no puede hacerse pasar por anon;
 * esa prueba se hace también desde fuera con la clave pública).
 * Al terminar, la migración QUEDA APLICADA en staging. Si alguna comprobación
 * sale MAL, se deshace todo y no queda nada aplicado.
 * Vuelta atrás: ensayo-016-staging-vuelta-atras.sql (usa la copia del paso 1).
 *
 * NO es para producción: en producción la 016 se aplica con su fichero, y la
 * marca de pruebas no existe allí, así que este ensayo se negaría a correr.
 */

BEGIN;

-- ── 0. Identidad ────────────────────────────────────────────────────────
DO $$
DECLARE marca text;
BEGIN
  IF to_regclass('mobilink_meta.entorno') IS NULL THEN
    RAISE EXCEPTION 'PARADO: no existe mobilink_meta.entorno; esta no es la base de pruebas';
  END IF;
  EXECUTE 'SELECT coalesce((SELECT valor FROM mobilink_meta.entorno LIMIT 1), '''')' INTO marca;
  IF marca <> 'pruebas' THEN
    RAISE EXCEPTION 'PARADO: la base no está marcada como de pruebas (marca=%)', marca;
  END IF;
  IF coalesce(current_setting('request.jwt.claims', true), '') ILIKE '%qhbtpebfkckzmtdcutvv%'
     OR current_user ILIKE '%qhbtpebfkckzmtdcutvv%' THEN
    RAISE EXCEPTION 'PARADO: sesión de producción';
  END IF;
  IF (SELECT count(*) FROM pg_tables WHERE schemaname = 'public'
        AND tablename IN ('whatsapp_messages','whatsapp_capture_messages','whatsapp_capture_sessions','assistance_drafts')) <> 4 THEN
    RAISE EXCEPTION 'PARADO: faltan tablas de la 016 en esta base';
  END IF;
END $$;

-- ── 1. Copia del estado anterior ────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS ensayo_016;
REVOKE ALL ON SCHEMA ensayo_016 FROM PUBLIC;

-- Solo la PRIMERA vez: si se repite el ensayo, la copia buena es la de antes.
CREATE TABLE IF NOT EXISTS ensayo_016.copia_estado AS
SELECT c.relname, c.relkind::text AS tipo, c.relrowsecurity AS rls,
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS politicas,
       pg_get_userbyid(c.relowner) AS dueno, now() AS copiado_at
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public'
   AND (c.relname IN ('whatsapp_messages','whatsapp_capture_messages','whatsapp_capture_sessions','assistance_drafts')
        OR c.oid IN (SELECT d.objid FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
                      WHERE d.deptype IN ('a','i')
                        AND t.relname IN ('whatsapp_messages','whatsapp_capture_messages','whatsapp_capture_sessions','assistance_drafts')))
   AND c.relkind IN ('r','S');

CREATE TABLE IF NOT EXISTS ensayo_016.copia_permisos AS
SELECT c.relname, c.relkind::text AS tipo, r.rolname AS rol, a.privilege_type AS permiso
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault(CASE WHEN c.relkind = 'S' THEN 's' ELSE 'r' END::"char", c.relowner))) a
  JOIN pg_roles r ON r.oid = a.grantee
 WHERE n.nspname = 'public'
   AND c.relname IN (SELECT relname FROM ensayo_016.copia_estado)
   AND r.rolname IN ('anon','authenticated');

CREATE TABLE IF NOT EXISTS ensayo_016.datos_whatsapp_messages         AS TABLE public.whatsapp_messages;
CREATE TABLE IF NOT EXISTS ensayo_016.datos_whatsapp_capture_messages AS TABLE public.whatsapp_capture_messages;
CREATE TABLE IF NOT EXISTS ensayo_016.datos_whatsapp_capture_sessions AS TABLE public.whatsapp_capture_sessions;
CREATE TABLE IF NOT EXISTS ensayo_016.datos_assistance_drafts         AS TABLE public.assistance_drafts;

-- ── 2 y 3. La migración 016, dos veces ──────────────────────────────────
-- (Sin su BEGIN/COMMIT: todo el ensayo va en una sola transacción.)
DO $$
DECLARE pasada int; s record;
BEGIN
  FOR pasada IN 1..2 LOOP
    ALTER TABLE public.whatsapp_messages          ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.whatsapp_capture_messages  ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.whatsapp_capture_sessions  ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.assistance_drafts          ENABLE ROW LEVEL SECURITY;

    REVOKE ALL ON public.whatsapp_messages          FROM anon, authenticated;
    REVOKE ALL ON public.whatsapp_capture_messages  FROM anon, authenticated;
    REVOKE ALL ON public.whatsapp_capture_sessions  FROM anon, authenticated;
    REVOKE ALL ON public.assistance_drafts          FROM anon, authenticated;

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
  END LOOP;
END $$;

-- ── 4. Comprobación (se para si algo no cuadra) ─────────────────────────
CREATE TABLE IF NOT EXISTS ensayo_016.resultado (comprobacion text, valor text, estado text, ejecutado_at timestamptz DEFAULT now());
TRUNCATE ensayo_016.resultado;

DO $$
DECLARE t text; rol text; leido boolean; puede boolean; malas int := 0;
BEGIN
  FOREACH t IN ARRAY ARRAY['whatsapp_messages','whatsapp_capture_messages','whatsapp_capture_sessions','assistance_drafts'] LOOP
    INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
    SELECT t || ' · RLS', c.relrowsecurity::text, CASE WHEN c.relrowsecurity THEN 'OK' ELSE 'MAL' END
      FROM pg_class c WHERE c.oid = ('public.' || t)::regclass;
    INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
    SELECT t || ' · políticas', count(*)::text, CASE WHEN count(*) = 0 THEN 'OK' ELSE 'MAL' END
      FROM pg_policies WHERE schemaname = 'public' AND tablename = t;
    FOREACH rol IN ARRAY ARRAY['anon','authenticated'] LOOP
      INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
      SELECT t || ' · permisos de ' || rol,
             (has_table_privilege(rol, ('public.' || t)::regclass, 'SELECT,INSERT,UPDATE,DELETE'))::text,
             CASE WHEN has_table_privilege(rol, ('public.' || t)::regclass, 'SELECT,INSERT,UPDATE,DELETE') THEN 'MAL' ELSE 'OK' END;
      -- Prueba efectiva: leer con ese rol tiene que fallar. Primero se mira
      -- si este usuario PUEDE hacerse pasar por el rol: si no puede, la prueba
      -- no vale (un «permiso denegado» al cambiar de rol no es un OK) y sale
      -- como AVISO; la lectura real con la clave pública se prueba aparte.
      BEGIN
        EXECUTE format('SET LOCAL ROLE %I', rol);
        puede := true;
        RESET ROLE;
      EXCEPTION WHEN OTHERS THEN
        puede := false;
      END;
      IF puede THEN
        BEGIN
          EXECUTE format('SET LOCAL ROLE %I', rol);
          EXECUTE format('SELECT true FROM public.%I LIMIT 1', t) INTO leido;
          leido := true;
        EXCEPTION WHEN insufficient_privilege THEN
          leido := false;
        END;
        RESET ROLE;
        INSERT INTO ensayo_016.resultado (comprobacion, valor, estado) VALUES (t || ' · lectura real como ' || rol,
          CASE WHEN leido THEN 'leído' ELSE 'denegado' END, CASE WHEN leido THEN 'MAL' ELSE 'OK' END);
      ELSE
        INSERT INTO ensayo_016.resultado (comprobacion, valor, estado) VALUES (t || ' · lectura real como ' || rol,
          'no comprobable desde aquí (no se puede cambiar de rol)', 'AVISO');
      END IF;
    END LOOP;
  END LOOP;

  INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
  SELECT 'secuencias · permisos de anon/authenticated', count(*)::text, CASE WHEN count(*) = 0 THEN 'OK' ELSE 'MAL' END
    FROM ensayo_016.copia_estado e
    JOIN pg_class c ON c.relname = e.relname AND c.relkind = 'S'
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
   CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('s', c.relowner))) a
    JOIN pg_roles r ON r.oid = a.grantee AND r.rolname IN ('anon','authenticated');

  -- El servidor (dueño) sigue leyendo y escribiendo como siempre.
  INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
  SELECT 'dueño de las tablas (el servidor) no queda afectado',
         string_agg(DISTINCT pg_get_userbyid(c.relowner), ','),
         CASE WHEN bool_and(NOT c.relforcerowsecurity) THEN 'OK' ELSE 'MAL' END
    FROM pg_class c
   WHERE c.oid IN ('public.whatsapp_messages'::regclass, 'public.whatsapp_capture_messages'::regclass,
                   'public.whatsapp_capture_sessions'::regclass, 'public.assistance_drafts'::regclass);

  INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
  SELECT 'filas intactas (copia = tabla)', format('%s/%s/%s/%s',
           (SELECT count(*) FROM public.whatsapp_messages), (SELECT count(*) FROM public.whatsapp_capture_messages),
           (SELECT count(*) FROM public.whatsapp_capture_sessions), (SELECT count(*) FROM public.assistance_drafts)),
         CASE WHEN (SELECT count(*) FROM public.whatsapp_messages) >= (SELECT count(*) FROM ensayo_016.datos_whatsapp_messages)
               AND (SELECT count(*) FROM public.assistance_drafts) >= (SELECT count(*) FROM ensayo_016.datos_assistance_drafts)
              THEN 'OK' ELSE 'MAL' END;

  INSERT INTO ensayo_016.resultado (comprobacion, valor, estado) VALUES ('migración aplicada dos veces sin error (idempotente)', '2 pasadas', 'OK');

  SELECT count(*) INTO malas FROM ensayo_016.resultado WHERE estado = 'MAL';
  IF malas > 0 THEN
    RAISE EXCEPTION 'ENSAYO 016: % comprobación(es) MAL; se deshace todo: %', malas,
      (SELECT string_agg(comprobacion || '=' || valor, '; ') FROM ensayo_016.resultado WHERE estado = 'MAL');
  END IF;
END $$;

COMMIT;

-- Lo último que se ejecuta es esta consulta, para que el editor de Supabase
-- enseñe la tabla de comprobaciones (solo muestra el resultado del final).
SELECT comprobacion, valor, estado FROM ensayo_016.resultado
 ORDER BY CASE estado WHEN 'MAL' THEN 0 WHEN 'AVISO' THEN 1 ELSE 2 END, comprobacion;
