/*
 * VUELTA ATRÁS del ensayo de la 016 en STAGING · SOLO STAGING
 *
 * Usa la foto que guardó el ensayo en ensayo_016 (solo metadatos):
 *   - 'antes':    estado y permisos completos antes del PRIMER ensayo.
 *   - 'tras_016': estado y permisos justo después del ÚLTIMO ensayo.
 *
 * Reglas, para no pisar cambios de otras sesiones:
 *   - Solo toca un objeto si sigue EXACTAMENTE como lo dejó la 016 (mismo
 *     RLS, 0 políticas y la misma lista de permisos de todos los roles que en
 *     'tras_016'). Si alguien lo ha cambiado después, NO se toca y sale como
 *     «CAMBIADO DESPUÉS» para revisarlo a mano.
 *   - Solo DEVUELVE lo que quitó la 016: los permisos de anon y
 *     authenticated que había en 'antes', con su opción de concesión si la
 *     tenían. Nunca quita ningún permiso a nadie.
 *   - El RLS se desactiva solo si antes estaba desactivado.
 *   - Las cuatro tablas se bloquean mientras dura (menos de un segundo).
 *
 * La consulta final compara, permiso por permiso (quién lo concedió y opción
 * de concesión incluidos), el estado de ahora con 'antes' y dice «IGUAL QUE
 * ANTES» o qué difiere. Un permiso devuelto queda concedido por el usuario
 * que ejecuta este fichero: si el original lo concedió otro rol, saldrá como
 * diferencia y así se verá.
 *
 * Reabrir es VOLVER A EXPONER estas tablas a la clave pública: solo tiene
 * sentido en staging para repetir el ensayo, o si una pantalla deja de
 * funcionar y se demuestra que leía por la API.
 */

BEGIN;

DO $$
DECLARE marca text;
BEGIN
  IF to_regclass('mobilink_meta.entorno') IS NULL THEN
    RAISE EXCEPTION 'PARADO: no existe mobilink_meta.entorno; esta no es la base de pruebas';
  END IF;
  EXECUTE 'SELECT coalesce((SELECT valor FROM mobilink_meta.entorno LIMIT 1), '''')' INTO marca;
  IF marca <> 'pruebas' THEN RAISE EXCEPTION 'PARADO: la base no está marcada como de pruebas'; END IF;
  IF coalesce(current_setting('request.jwt.claims', true), '') ILIKE '%qhbtpebfkckzmtdcutvv%'
     OR current_user ILIKE '%qhbtpebfkckzmtdcutvv%' THEN
    RAISE EXCEPTION 'PARADO: sesión de producción';
  END IF;
  IF to_regclass('ensayo_016.estado') IS NULL OR to_regclass('ensayo_016.permisos') IS NULL THEN
    RAISE EXCEPTION 'PARADO: no hay foto del ensayo (ensayo_016); no se sabe a qué estado volver';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ensayo_016.estado WHERE momento = 'tras_016') THEN
    RAISE EXCEPTION 'PARADO: no hay foto de después de la 016 (o ya se volvió atrás); no se toca nada';
  END IF;
END $$;

SET LOCAL lock_timeout = '10s';
LOCK TABLE public.whatsapp_messages, public.whatsapp_capture_messages,
           public.whatsapp_capture_sessions, public.assistance_drafts
  IN ACCESS EXCLUSIVE MODE;

CREATE TABLE IF NOT EXISTS ensayo_016.vuelta (
  objeto text, accion text, detalle text, hecho_at timestamptz DEFAULT now());
REVOKE ALL ON ALL TABLES IN SCHEMA ensayo_016 FROM PUBLIC, anon, authenticated;
TRUNCATE ensayo_016.vuelta;

-- Permisos de un objeto tal como están AHORA (misma forma que la foto).
CREATE OR REPLACE FUNCTION pg_temp.vuelta_permisos(obj oid)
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

DO $$
DECLARE
  o record; g record; cambiado text; ahora_rls boolean; ahora_pol int; obj oid; saltados int := 0;
BEGIN
  FOR o IN SELECT e.relname, e.tipo, e.rls AS rls_antes, t.rls AS rls_tras
             FROM ensayo_016.estado e JOIN ensayo_016.estado t ON t.relname = e.relname AND t.momento = 'tras_016'
            WHERE e.momento = 'antes' ORDER BY e.tipo DESC, e.relname
  LOOP
    obj := to_regclass('public.' || quote_ident(o.relname));
    IF obj IS NULL THEN
      INSERT INTO ensayo_016.vuelta (objeto, accion, detalle) VALUES (o.relname, 'NO EXISTE', 'no se toca');
      saltados := saltados + 1;
      CONTINUE;
    END IF;

    -- ¿Sigue como lo dejó la 016? Todos los permisos de ahora frente a 'tras_016'.
    SELECT string_agg(format('%s %s %s%s', d.s, d.rol, d.permiso, coalesce(' (' || d.columna || ')', '')), '; ') INTO cambiado
      FROM ((SELECT 'nuevo' s, p.* FROM pg_temp.vuelta_permisos(obj) p
             EXCEPT SELECT 'nuevo', columna, otorgante, rol, permiso, con_opcion FROM ensayo_016.permisos
                     WHERE momento = 'tras_016' AND relname = o.relname)
            UNION ALL
            (SELECT 'quitado', columna, otorgante, rol, permiso, con_opcion FROM ensayo_016.permisos
              WHERE momento = 'tras_016' AND relname = o.relname
             EXCEPT SELECT 'quitado', p.* FROM pg_temp.vuelta_permisos(obj) p)) d;

    SELECT c.relrowsecurity INTO ahora_rls FROM pg_class c WHERE c.oid = obj;
    SELECT count(*) INTO ahora_pol FROM pg_policies WHERE schemaname = 'public' AND tablename = o.relname;
    IF o.tipo = 'r' AND (ahora_rls IS DISTINCT FROM o.rls_tras OR ahora_pol <> 0) THEN
      cambiado := concat_ws('; ', cambiado, format('RLS=%s políticas=%s', ahora_rls, ahora_pol));
    END IF;

    IF cambiado IS NOT NULL THEN
      INSERT INTO ensayo_016.vuelta (objeto, accion, detalle) VALUES (o.relname, 'CAMBIADO DESPUÉS: no se toca', cambiado);
      saltados := saltados + 1;
      CONTINUE;
    END IF;

    IF o.tipo = 'r' AND o.rls_antes IS FALSE AND ahora_rls THEN
      EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', o.relname);
      INSERT INTO ensayo_016.vuelta (objeto, accion, detalle) VALUES (o.relname, 'RLS desactivado', 'como antes');
    END IF;

    -- Solo anon y authenticated, solo lo que había antes y quitó la 016.
    FOR g IN SELECT p.rol, p.permiso, p.columna, bool_or(p.con_opcion) AS con_opcion
               FROM ensayo_016.permisos p
              WHERE p.momento = 'antes' AND p.relname = o.relname AND p.rol IN ('anon','authenticated')
                AND NOT EXISTS (SELECT 1 FROM ensayo_016.permisos q
                                 WHERE q.momento = 'tras_016' AND q.relname = p.relname AND q.rol = p.rol
                                   AND q.permiso = p.permiso AND q.columna IS NOT DISTINCT FROM p.columna
                                   AND q.con_opcion >= p.con_opcion)
              GROUP BY p.rol, p.permiso, p.columna
    LOOP
      EXECUTE format('GRANT %s%s ON %s public.%I TO %I%s',
                     g.permiso, CASE WHEN g.columna IS NULL THEN '' ELSE format(' (%I)', g.columna) END,
                     CASE WHEN o.tipo = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, o.relname, g.rol,
                     CASE WHEN g.con_opcion THEN ' WITH GRANT OPTION' ELSE '' END);
      INSERT INTO ensayo_016.vuelta (objeto, accion, detalle)
      VALUES (o.relname, 'devuelto', g.rol || ' ' || g.permiso || coalesce(' (' || g.columna || ')', '')
                                     || CASE WHEN g.con_opcion THEN ' con opción de concesión' ELSE '' END);
    END LOOP;
  END LOOP;

  -- Si se volvió atrás TODO, la foto de después ya no vale: borrarla evita
  -- que una segunda ejecución por error haga nada.
  IF saltados = 0 THEN
    DELETE FROM ensayo_016.estado   WHERE momento = 'tras_016';
    DELETE FROM ensayo_016.permisos WHERE momento = 'tras_016';
  END IF;
END $$;

COMMIT;

-- Comparación final con 'antes': una fila por diferencia, o una sola fila
-- «IGUAL QUE ANTES». Debajo, lo que se hizo.
WITH objetos AS (
  SELECT DISTINCT relname, to_regclass('public.' || quote_ident(relname)) AS obj FROM ensayo_016.estado WHERE momento = 'antes'
), ahora AS (
  SELECT o.relname, p.columna, p.otorgante, p.rol, p.permiso, p.con_opcion
    FROM objetos o CROSS JOIN LATERAL pg_temp.vuelta_permisos(o.obj) p WHERE o.obj IS NOT NULL
), antes AS (
  SELECT relname, columna, otorgante, rol, permiso, con_opcion FROM ensayo_016.permisos WHERE momento = 'antes'
), dif AS (
  -- Una fila por objeto, tipo de diferencia y rol: «falta anon: SELECT*, INSERT…»
  -- (* = con opción de concesión).
  SELECT relname, format('%s %s%s (concedido por %s): %s', que, rol, coalesce(' en ' || columna, ''), otorgante,
                         string_agg(permiso || CASE WHEN con_opcion THEN '*' ELSE '' END, ', ' ORDER BY permiso)) AS diferencia
    FROM (SELECT 'falta' AS que, * FROM (SELECT * FROM antes EXCEPT SELECT * FROM ahora) x
          UNION ALL
          SELECT 'sobra', * FROM (SELECT * FROM ahora EXCEPT SELECT * FROM antes) y) z
   GROUP BY relname, que, rol, columna, otorgante
  UNION ALL
  SELECT e.relname, format('RLS antes=%s ahora=%s', e.rls, c.relrowsecurity)
    FROM ensayo_016.estado e JOIN pg_class c ON c.oid = to_regclass('public.' || quote_ident(e.relname))
   WHERE e.momento = 'antes' AND e.rls IS DISTINCT FROM c.relrowsecurity
)
SELECT '1 · comparación con antes' AS tipo, relname AS objeto, diferencia AS detalle FROM dif
UNION ALL
SELECT '1 · comparación con antes', 'todas', 'IGUAL QUE ANTES' WHERE NOT EXISTS (SELECT 1 FROM dif)
UNION ALL
SELECT '2 · lo que se hizo', objeto, string_agg(hecho, ' · ' ORDER BY hecho)
  FROM (SELECT objeto, accion || coalesce(': ' || string_agg(detalle, ', ' ORDER BY detalle), '') AS hecho
          FROM ensayo_016.vuelta GROUP BY objeto, accion) v GROUP BY objeto
ORDER BY 1, 2, 3;

-- Cuando ya no haga falta repetir el ensayo ni volver atrás, borrar la foto
-- (solo son metadatos, pero no hace falta guardarlos):
--   DROP SCHEMA ensayo_016 CASCADE;
