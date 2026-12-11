/*
 * ENSAYO de la migración 016 en la base de STAGING · SOLO STAGING
 *
 * Se pega entero en el editor SQL de Supabase del proyecto de PRUEBAS
 * (roninkyaqspavnggmdfm) y se pulsa «Run». Si la base no es la de pruebas,
 * el primer bloque se para con un error y no se cambia nada.
 *
 *   0. Identidad: tiene que existir la marca mobilink_meta.entorno = 'pruebas'
 *      y no puede ser el proyecto de producción.
 *   1. Bloqueo de las cuatro tablas mientras dura el ensayo (menos de un
 *      segundo), para que ninguna escritura concurrente falsee las
 *      comprobaciones. Si no consigue el bloqueo en 10 s, se para sin cambiar
 *      nada.
 *   2. Foto del estado anterior SIN DATOS: RLS, políticas, dueño y la lista
 *      COMPLETA de permisos de las tablas y sus secuencias (todos los roles,
 *      PUBLIC incluido, por tabla y por columna, con quién los concedió y si
 *      llevan opción de concesión). No se copia ninguna fila: de los datos
 *      solo se calcula, en una tabla temporal que desaparece al terminar, el
 *      número de filas y una huella md5 por tabla.
 *   3. La migración 016 tal cual, DOS veces (idempotencia).
 *   4. Comprobaciones. Si alguna sale MAL, se deshace todo el ensayo.
 *
 * Al terminar con todo OK, la migración QUEDA APLICADA en staging. En el
 * esquema ensayo_016 quedan solo metadatos (nombres de tablas, roles y
 * permisos; ni mensajes ni datos personales), cerrados a la API pública.
 * Vuelta atrás: ensayo-016-staging-vuelta-atras.sql.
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
  -- Una versión anterior de este ensayo guardaba copias de filas. Si llegó a
  -- ejecutarse, primero hay que volver atrás con aquella versión y borrar su
  -- esquema: no se mezclan dos fotos del «antes».
  IF to_regclass('ensayo_016.copia_estado') IS NOT NULL OR to_regclass('ensayo_016.copia_permisos') IS NOT NULL THEN
    RAISE EXCEPTION 'PARADO: hay restos de una versión anterior del ensayo en ensayo_016';
  END IF;
END $$;

-- ── 1. Bloqueo ──────────────────────────────────────────────────────────
-- ACCESS EXCLUSIVE es el mismo bloqueo que tomaría ENABLE ROW LEVEL SECURITY;
-- se toma al principio para que la huella de antes y la de después vean
-- exactamente lo mismo. El servidor espera ese instante y sigue.
SET LOCAL lock_timeout = '10s';
LOCK TABLE public.whatsapp_messages, public.whatsapp_capture_messages,
           public.whatsapp_capture_sessions, public.assistance_drafts
  IN ACCESS EXCLUSIVE MODE;

-- ── 2. Foto del estado anterior (sin datos) ─────────────────────────────
CREATE SCHEMA IF NOT EXISTS ensayo_016;

-- momento 'antes': se guarda SOLO la primera vez (si se repite el ensayo, el
-- «antes» bueno es el original). 'tras_016': se rehace en cada ensayo; la
-- vuelta atrás lo usa para saber si alguien ha cambiado algo después.
CREATE TABLE IF NOT EXISTS ensayo_016.estado (
  momento text, relname text, tipo text, dueno text, rls boolean, force_rls boolean,
  politicas int, acl text, tomado_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS ensayo_016.permisos (
  momento text, relname text, tipo text, columna text, otorgante text, rol text,
  permiso text, con_opcion boolean);
CREATE TABLE IF NOT EXISTS ensayo_016.resultado (
  comprobacion text, valor text, estado text, ejecutado_at timestamptz DEFAULT now());

-- Nada de ensayo_016 se ve desde la API (ni el esquema ni sus tablas), aunque
-- haya privilegios por defecto que se lo concedan a los roles de la API.
REVOKE ALL ON SCHEMA ensayo_016 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA ensayo_016 FROM PUBLIC, anon, authenticated;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'REVOKE ALL ON SCHEMA ensayo_016 FROM service_role';
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA ensayo_016 FROM service_role';
  END IF;
END $$;

-- Las cuatro tablas y las secuencias que dependen de ellas.
CREATE TEMP TABLE ensayo_objetos ON COMMIT DROP AS
SELECT c.oid, c.relname, c.relkind::text AS tipo
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public'
   AND c.relkind IN ('r','S')
   AND (c.relname IN ('whatsapp_messages','whatsapp_capture_messages','whatsapp_capture_sessions','assistance_drafts')
        OR c.oid IN (SELECT d.objid FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
                       JOIN pg_namespace tn ON tn.oid = t.relnamespace AND tn.nspname = 'public'
                      WHERE d.deptype IN ('a','i')
                        AND t.relname IN ('whatsapp_messages','whatsapp_capture_messages','whatsapp_capture_sessions','assistance_drafts')));

-- Permisos de un objeto tal como están AHORA (tabla/secuencia y columnas).
-- grantee 0 = PUBLIC. Sin permisos explícitos, los de por defecto del dueño.
CREATE OR REPLACE FUNCTION pg_temp.ensayo_permisos(obj oid)
RETURNS TABLE (columna text, otorgante text, rol text, permiso text, con_opcion boolean)
LANGUAGE sql STABLE AS $f$
  SELECT NULL::text, pg_get_userbyid(a.grantor),
         CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
         a.privilege_type, a.is_grantable
    FROM pg_class c
   CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault(CASE WHEN c.relkind = 'S' THEN 's' ELSE 'r' END::"char", c.relowner))) a
   WHERE c.oid = obj
  UNION ALL
  SELECT at.attname::text, pg_get_userbyid(a.grantor),
         CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
         a.privilege_type, a.is_grantable
    FROM pg_attribute at CROSS JOIN LATERAL aclexplode(at.attacl) a
   WHERE at.attrelid = obj AND at.attnum > 0 AND NOT at.attisdropped AND at.attacl IS NOT NULL
$f$;

CREATE OR REPLACE FUNCTION pg_temp.ensayo_fotografiar(m text) RETURNS void LANGUAGE sql AS $f$
  DELETE FROM ensayo_016.estado   WHERE momento = m;
  DELETE FROM ensayo_016.permisos WHERE momento = m;
  INSERT INTO ensayo_016.estado (momento, relname, tipo, dueno, rls, force_rls, politicas, acl)
  SELECT m, o.relname, o.tipo, pg_get_userbyid(c.relowner), c.relrowsecurity, c.relforcerowsecurity,
         (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = o.relname),
         c.relacl::text
    FROM ensayo_objetos o JOIN pg_class c ON c.oid = o.oid;
  INSERT INTO ensayo_016.permisos (momento, relname, tipo, columna, otorgante, rol, permiso, con_opcion)
  SELECT m, o.relname, o.tipo, p.columna, p.otorgante, p.rol, p.permiso, p.con_opcion
    FROM ensayo_objetos o CROSS JOIN LATERAL pg_temp.ensayo_permisos(o.oid) p;
$f$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ensayo_016.estado WHERE momento = 'antes') THEN
    PERFORM pg_temp.ensayo_fotografiar('antes');
  END IF;
  -- Foto de ESTE ensayo justo antes de aplicar (para comparar enseguida).
  PERFORM pg_temp.ensayo_fotografiar('ahora_antes');
END $$;

-- Huella de los datos: filas y md5 por tabla. Solo vive en esta transacción;
-- no se guarda ninguna fila ni ningún valor.
CREATE TEMP TABLE ensayo_huellas (momento text, tabla text, filas bigint, huella text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.ensayo_huella(m text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE t text; n bigint; h text;
BEGIN
  FOREACH t IN ARRAY ARRAY['whatsapp_messages','whatsapp_capture_messages','whatsapp_capture_sessions','assistance_drafts'] LOOP
    EXECUTE format('SELECT count(*), coalesce(md5(string_agg(md5(x::text), '''' ORDER BY md5(x::text))), ''vacía'') FROM public.%I x', t)
      INTO n, h;
    INSERT INTO ensayo_huellas VALUES (m, t, n, h);
  END LOOP;
END $f$;
SELECT pg_temp.ensayo_huella('antes');

-- ── 3. La migración 016, dos veces ──────────────────────────────────────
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

SELECT pg_temp.ensayo_huella('despues');
SELECT pg_temp.ensayo_fotografiar('tras_016');

-- ── 4. Comprobaciones (se para si algo no cuadra) ───────────────────────
TRUNCATE ensayo_016.resultado;

DO $$
DECLARE
  t text; un_rol text; v text; leido boolean; puede boolean; malas int;
  -- Usuario de DATABASE_URL del servidor de staging: postgres.<ref> en el
  -- pooler de Supabase, que es el rol «postgres».
  servidor constant text := 'postgres';
  tablas constant text[] := ARRAY['whatsapp_messages','whatsapp_capture_messages','whatsapp_capture_sessions','assistance_drafts'];
BEGIN
  FOREACH t IN ARRAY tablas LOOP
    INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
    SELECT t || ' · RLS', c.relrowsecurity::text, CASE WHEN c.relrowsecurity THEN 'OK' ELSE 'MAL' END
      FROM pg_class c WHERE c.oid = ('public.' || t)::regclass;
    INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
    SELECT t || ' · políticas', count(*)::text, CASE WHEN count(*) = 0 THEN 'OK' ELSE 'MAL' END
      FROM pg_policies WHERE schemaname = 'public' AND tablename = t;

    -- Permisos EFECTIVOS: has_table_privilege cuenta los concedidos a PUBLIC
    -- y los heredados de cualquier rol del que anon/authenticated sean
    -- miembros. Se mira cada permiso por separado.
    FOREACH un_rol IN ARRAY ARRAY['anon','authenticated'] LOOP
      SELECT string_agg(x, ',') INTO v FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) x
       WHERE has_table_privilege(un_rol, ('public.' || t)::regclass, x);
      INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
      VALUES (t || ' · permisos efectivos de ' || un_rol || ' (con PUBLIC y heredados)', coalesce(v, 'ninguno'),
              CASE WHEN v IS NULL THEN 'OK' ELSE 'MAL' END);

      -- Por columna (REVOKE ALL de tabla también quita los de columna; se
      -- comprueba igualmente, no se da por supuesto).
      SELECT string_agg(x, ',') INTO v FROM unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) x
       WHERE has_any_column_privilege(un_rol, ('public.' || t)::regclass, x);
      INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
      VALUES (t || ' · permisos por columna de ' || un_rol, coalesce(v, 'ninguno'), CASE WHEN v IS NULL THEN 'OK' ELSE 'MAL' END);

      -- Lectura real con el rol. Primero se mira si este usuario PUEDE
      -- hacerse pasar por él: si no, la prueba no vale y sale AVISO (la
      -- lectura con la clave pública se prueba aparte).
      BEGIN
        EXECUTE format('SET LOCAL ROLE %I', un_rol);
        puede := true;
        RESET ROLE;
      EXCEPTION WHEN OTHERS THEN
        puede := false;
      END;
      IF puede THEN
        BEGIN
          EXECUTE format('SET LOCAL ROLE %I', un_rol);
          EXECUTE format('SELECT true FROM public.%I LIMIT 1', t) INTO leido;
          leido := true;
        EXCEPTION WHEN insufficient_privilege THEN
          leido := false;
        END;
        RESET ROLE;
        INSERT INTO ensayo_016.resultado (comprobacion, valor, estado) VALUES (t || ' · lectura real como ' || un_rol,
          CASE WHEN leido THEN 'leído' ELSE 'denegado' END, CASE WHEN leido THEN 'MAL' ELSE 'OK' END);
      ELSE
        INSERT INTO ensayo_016.resultado (comprobacion, valor, estado) VALUES (t || ' · lectura real como ' || un_rol,
          'no comprobable desde aquí (no se puede cambiar de rol)', 'AVISO');
      END IF;
    END LOOP;

    -- El servidor conserva leer y escribir (cada permiso por separado) y
    -- RLS no le afecta (es el dueño sin FORCE, o tiene BYPASSRLS).
    SELECT string_agg(x, ',') INTO v FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) x
     WHERE NOT has_table_privilege(servidor, ('public.' || t)::regclass, x);
    INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
    VALUES (t || ' · el servidor (' || servidor || ') lee y escribe',
            coalesce('le falta ' || v, 'SELECT,INSERT,UPDATE,DELETE'), CASE WHEN v IS NULL THEN 'OK' ELSE 'MAL' END);
    INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
    SELECT t || ' · RLS no afecta al servidor',
           format('dueño=%s force=%s bypassrls=%s', pg_get_userbyid(c.relowner), c.relforcerowsecurity, r.rolbypassrls),
           CASE WHEN r.rolsuper OR r.rolbypassrls OR (r.oid = c.relowner AND NOT c.relforcerowsecurity) THEN 'OK' ELSE 'MAL' END
      FROM pg_class c, pg_roles r WHERE c.oid = ('public.' || t)::regclass AND r.rolname = servidor;
  END LOOP;

  -- Secuencias: anon/authenticated sin ningún permiso efectivo; el servidor
  -- con USAGE (nextval), SELECT (currval) y UPDATE (setval).
  INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
  SELECT 'secuencia ' || o.relname || ' · permisos efectivos de ' || rr.rol,
         coalesce(string_agg(x, ',') FILTER (WHERE has_sequence_privilege(rr.rol, o.oid, x)), 'ninguno'),
         CASE WHEN bool_or(has_sequence_privilege(rr.rol, o.oid, x)) THEN 'MAL' ELSE 'OK' END
    FROM ensayo_objetos o CROSS JOIN (VALUES ('anon'), ('authenticated')) rr(rol)
   CROSS JOIN unnest(ARRAY['USAGE','SELECT','UPDATE']) x
   WHERE o.tipo = 'S'
   GROUP BY o.relname, rr.rol;
  INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
  SELECT 'secuencia ' || o.relname || ' · el servidor la usa',
         coalesce('le falta ' || string_agg(x, ',') FILTER (WHERE NOT has_sequence_privilege(servidor, o.oid, x)), 'USAGE,SELECT,UPDATE'),
         CASE WHEN bool_and(has_sequence_privilege(servidor, o.oid, x)) THEN 'OK' ELSE 'MAL' END
    FROM ensayo_objetos o CROSS JOIN unnest(ARRAY['USAGE','SELECT','UPDATE']) x
   WHERE o.tipo = 'S'
   GROUP BY o.relname;

  -- La 016 solo cambia los permisos de anon y authenticated. Todo lo demás
  -- (PUBLIC, service_role, postgres, otros roles, por tabla y por columna,
  -- quién los concedió y la opción de concesión) tiene que quedar IDÉNTICO.
  SELECT string_agg(format('%s %s %s%s', d.relname, d.rol, d.permiso, coalesce(' (' || d.columna || ')', '')), '; ') INTO v
    FROM ((SELECT relname, columna, otorgante, rol, permiso, con_opcion FROM ensayo_016.permisos
            WHERE momento = 'ahora_antes' AND rol NOT IN ('anon','authenticated')
           EXCEPT
           SELECT relname, columna, otorgante, rol, permiso, con_opcion FROM ensayo_016.permisos WHERE momento = 'tras_016')
          UNION ALL
          (SELECT relname, columna, otorgante, rol, permiso, con_opcion FROM ensayo_016.permisos
            WHERE momento = 'tras_016' AND rol NOT IN ('anon','authenticated')
           EXCEPT
           SELECT relname, columna, otorgante, rol, permiso, con_opcion FROM ensayo_016.permisos WHERE momento = 'ahora_antes')) d;
  INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
  VALUES ('permisos de los demás roles (PUBLIC, service_role, postgres…) sin cambios, con quién los concedió y su opción de concesión',
          coalesce('cambiados: ' || v, 'idénticos'), CASE WHEN v IS NULL THEN 'OK' ELSE 'MAL' END);

  -- Datos: mismas filas y misma huella antes y después, en las CUATRO tablas.
  INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
  SELECT a.tabla || ' · filas intactas', a.filas || ' filas, huella igual: ' || (a.huella = d.huella),
         CASE WHEN a.filas = d.filas AND a.huella = d.huella THEN 'OK' ELSE 'MAL' END
    FROM ensayo_huellas a JOIN ensayo_huellas d ON d.tabla = a.tabla AND d.momento = 'despues'
   WHERE a.momento = 'antes';

  -- ensayo_016 no se ve desde la API pública ni guarda datos personales.
  SELECT string_agg(x, ',') INTO v FROM (
      SELECT 'esquema:' || r AS x FROM unnest(ARRAY['anon','authenticated']) r
       WHERE has_schema_privilege(r, 'ensayo_016', 'USAGE')
      UNION ALL
      SELECT c.relname || ':' || r FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'ensayo_016'
       CROSS JOIN unnest(ARRAY['anon','authenticated']) r
       WHERE c.relkind = 'r'
         AND (has_table_privilege(r, c.oid, 'SELECT') OR has_table_privilege(r, c.oid, 'INSERT')
              OR has_table_privilege(r, c.oid, 'UPDATE') OR has_table_privilege(r, c.oid, 'DELETE'))) s;
  INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
  VALUES ('ensayo_016 cerrado a anon y authenticated', coalesce('abierto: ' || v, 'cerrado'), CASE WHEN v IS NULL THEN 'OK' ELSE 'MAL' END);
  SELECT string_agg(c.relname || '.' || a.attname, ',') INTO v
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'ensayo_016'
   WHERE a.attnum > 0 AND NOT a.attisdropped
     AND a.attname::text NOT IN ('momento','relname','tipo','dueno','rls','force_rls','politicas','acl','tomado_at',
                                 'columna','otorgante','rol','permiso','con_opcion','comprobacion','valor','estado','ejecutado_at',
                                 'objeto','accion','detalle','hecho_at');
  INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
  VALUES ('ensayo_016 solo guarda metadatos (ni mensajes ni datos personales)', coalesce('columnas de más: ' || v, 'solo metadatos'),
          CASE WHEN v IS NULL THEN 'OK' ELSE 'MAL' END);

  INSERT INTO ensayo_016.resultado (comprobacion, valor, estado)
  VALUES ('migración aplicada dos veces sin error (idempotente)', '2 pasadas', 'OK');

  SELECT count(*) INTO malas FROM ensayo_016.resultado WHERE estado = 'MAL';
  IF malas > 0 THEN
    RAISE EXCEPTION 'ENSAYO 016: % comprobación(es) MAL; se deshace todo: %', malas,
      (SELECT string_agg(comprobacion || '=' || valor, '; ') FROM ensayo_016.resultado WHERE estado = 'MAL');
  END IF;
END $$;

-- La foto intermedia de este ensayo ya no hace falta.
DELETE FROM ensayo_016.estado   WHERE momento = 'ahora_antes';
DELETE FROM ensayo_016.permisos WHERE momento = 'ahora_antes';

COMMIT;

-- Lo último que se ejecuta es esta consulta, para que el editor de Supabase
-- enseñe la tabla de comprobaciones (solo muestra el resultado del final).
SELECT comprobacion, valor, estado FROM ensayo_016.resultado
 ORDER BY CASE estado WHEN 'MAL' THEN 0 WHEN 'AVISO' THEN 1 ELSE 2 END, comprobacion;
