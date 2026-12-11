/*
 * VUELTA ATRÁS del ensayo de la 016 en STAGING · SOLO STAGING
 *
 * Deja las cuatro tablas y sus secuencias exactamente como estaban antes del
 * ensayo, con la copia que este guardó en ensayo_016 (RLS y permisos de anon
 * y authenticated). Las filas no se tocan: la 016 no cambia datos.
 *
 * Reabrir es VOLVER A EXPONER estas tablas a la clave pública: solo tiene
 * sentido en staging para repetir el ensayo, o si una pantalla deja de
 * funcionar y se demuestra que leía por la API.
 */

BEGIN;

DO $$
DECLARE marca text; f record;
BEGIN
  IF to_regclass('mobilink_meta.entorno') IS NULL THEN
    RAISE EXCEPTION 'PARADO: no existe mobilink_meta.entorno; esta no es la base de pruebas';
  END IF;
  EXECUTE 'SELECT coalesce((SELECT valor FROM mobilink_meta.entorno LIMIT 1), '''')' INTO marca;
  IF marca <> 'pruebas' THEN RAISE EXCEPTION 'PARADO: la base no está marcada como de pruebas'; END IF;
  IF to_regclass('ensayo_016.copia_estado') IS NULL OR to_regclass('ensayo_016.copia_permisos') IS NULL THEN
    RAISE EXCEPTION 'PARADO: no hay copia del ensayo (ensayo_016); no se sabe a qué estado volver';
  END IF;

  FOR f IN SELECT relname, rls FROM ensayo_016.copia_estado WHERE tipo = 'r' LOOP
    IF f.rls THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', f.relname);
    ELSE
      EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', f.relname);
    END IF;
  END LOOP;

  FOR f IN SELECT relname, tipo, rol, permiso FROM ensayo_016.copia_permisos LOOP
    EXECUTE format('GRANT %s ON %s public.%I TO %I',
                   f.permiso, CASE WHEN f.tipo = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, f.relname, f.rol);
  END LOOP;
END $$;

COMMIT;

-- Comprobación: el estado vuelve a ser el de la copia.
SELECT e.relname, e.rls AS rls_antes, c.relrowsecurity AS rls_ahora,
       (SELECT count(*) FROM ensayo_016.copia_permisos p WHERE p.relname = e.relname) AS permisos_antes,
       (SELECT count(*) FROM aclexplode(coalesce(c.relacl, acldefault(CASE WHEN c.relkind = 'S' THEN 's' ELSE 'r' END::"char", c.relowner))) a
          JOIN pg_roles r ON r.oid = a.grantee AND r.rolname IN ('anon','authenticated')) AS permisos_ahora
  FROM ensayo_016.copia_estado e
  JOIN pg_class c ON c.relname = e.relname
  JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
 ORDER BY 1;


-- Para repetir el ensayo desde cero, después de volver atrás:
--   DROP SCHEMA ensayo_016 CASCADE;
