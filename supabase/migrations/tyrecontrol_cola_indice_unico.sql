-- ============================================================
-- Mobilink TyreControl — Idempotencia de la cola garantizada por la base
--
-- QUÉ HACE
--
-- Un índice único parcial en integration_operations: para los tipos de
-- TyreControl (TC_*), una sola operación NO CANCELADA por (tipo, correlación).
-- Incluye las completadas: lo que ya se registró en TyreControl no se puede
-- volver a encolar nunca, ni por una carrera entre dos cierres simultáneos.
--
-- La correlación ya identifica el hecho (assist:<asistencia>:tc:repair:<rueda>)
-- y es la misma venga el cierre de Assist o de Central (ver
-- server/tyrecontrol/identidadIntervencion.ts).
--
-- NO HACE FALTA PEGARLA: el servidor crea el mismo índice al arrancar
-- (asegurarIndiceUnicoCola en server/tyrecontrol/schema.ts). Está aquí para
-- quien prefiera crearlo antes del despliegue y para que quede versionado.
--
-- ES SEGURO
--   · Solo crea un índice. No toca filas ni columnas.
--   · CONCURRENTLY: no bloquea las escrituras del Integration Hub mientras se
--     construye. Por eso NO va dentro de una transacción: en el SQL Editor de
--     Supabase, ejecutar los bloques de uno en uno.
--   · Idempotente.
--
-- Comprobado el 8/12/2026 en producción (solo lectura): 38.939 operaciones,
-- 25 MB, y NINGUNA de tipo TC_*. No puede haber duplicados.
-- ============================================================

-- 1 · Comprobación previa: debe devolver CERO filas.
select operation_type, correlation_id, count(*)
  from integration_operations
 where operation_type like 'TC\_%' and status <> 'CANCELLED'
 group by 1, 2
having count(*) > 1;

-- 2 · El índice (fuera de transacción).
create unique index concurrently if not exists ihop_tc_correlacion_unica
  on integration_operations (operation_type, correlation_id)
  where operation_type like 'TC\_%' and status <> 'CANCELLED';

-- 3 · Comprobación: debe devolver una fila con indisvalid = true.
--     Si sale false, la creación se interrumpió: ejecutar
--       drop index concurrently if exists ihop_tc_correlacion_unica;
--     y repetir el paso 2.
select c.relname, i.indisvalid, i.indisunique
  from pg_class c join pg_index i on i.indexrelid = c.oid
 where c.relname = 'ihop_tc_correlacion_unica';
