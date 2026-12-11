# Fase 2 · Unidad 6 — Prueba de escrituras en TyreControl de STAGING

> **Estado: NO ejecutado.** Este documento sirve para **pedir autorización**.
> Nada de lo que describe se ha lanzado, y nada se lanza solo. Las escrituras
> siguen apagadas en todas partes (`TYRE_CONTROL_WRITE_ENABLED` no se ha
> encendido en ningún entorno). En producción **no se enciende nada**.

## 1. Qué se quiere probar

Que una operación de neumáticos **validada** en Assist (reparación, sustitución
o desmontaje de una rueda) llega a TyreControl de staging **una sola vez**, con
lo que tiene que llevar, y que la cola de Assist refleja de verdad lo que pasó:

| Estado de sincronización | Cuándo |
|---|---|
| `SIMULADA` | Validada con las escrituras apagadas. No se ha encolado y **no sale sola** al encender. |
| `PENDIENTE` | En la cola (esperando, enviándose o aparcada sin intentos). |
| `ENVIADA` | TC aceptó la llamada. **Enviada no significa registrada** (D10). |
| `CONFIRMADA` | La **relectura** de TC encuentra lo enviado. |
| `ERROR` | Falló (reintentando, al tope, revisión manual, conector cerrado o TC no lo registró). |
| `CONFLICTO` | La rueda cambió en TC (D9) o quedó a medias. Hay que volver a validar. |

Protecciones que se comprueban (todas en código y cubiertas por las pruebas de
integración `server/tyrecontrol/operacionesRuedas/cola.integration.test.ts`):

1. **Idempotencia** (D1): la clave es la correlación nueva
   `assist:<asistencia>:tc:<repair|replace|remove>:<rol>:<posición>:<secuencia>`;
   cerrojo por correlación + comprobación de la correlación antigua de Fase 0 +
   índice único de la cola + una fila de cola por operación.
2. **Antes de enviar**, con la operación bloqueada: sigue `VALIDADA`, sin
   rectificación, con el vínculo en el mismo vehículo; si no, la fila se
   **neutraliza** (CANCELLED) sin enviar. Una sola operación en vuelo por rueda
   y en orden de secuencia.
3. **Testigo de montaje** (D9) contra TC justo antes de escribir; además, las RPC
   reciben el montaje esperado, así que TC rechaza si cambió entre medias.
4. **Puerta del conector** (toda escritura pasa por ella, `server/tyrecontrol/conector.ts`):
   - `TYRE_CONTROL_WRITE_ENABLED=true`;
   - la URL de Supabase/TC **no** es la de producción (`qhbtpebfkckzmtdcutvv`):
     **falla cerrado** (sin URL o con una URL que no se entiende, tampoco escribe).
     No hay variable para saltárselo;
   - **lista blanca** `TC_ESCRITURA_EMPRESAS=<uuid,…>`: si está puesta y la
     empresa de la operación no está en ella, no escribe y la operación queda
     `ERROR` con `empresa_no_autorizada`. Si no está puesta, el comportamiento
     de antes (el conector no filtra por empresa). **En staging se pone siempre.**
5. **Relectura**: `CONFIRMADA` solo si TC tiene lo enviado.
6. **Rectificación**: si cambia el vehículo de algo ya enviado, no se toca lo
   enviado; se abre una rectificación pendiente para la oficina.

## 2. Requisitos

- **TC de staging = la base de staging `roninkyaqspavnggmdfm`** (Assist y TC
  comparten proyecto de Supabase). Antes de nada, el procedimiento de
  `scripts/staging/README.md` (★B `00-comprobar-destino.sh`) sobre ese proyecto.
- Servidor de **staging** desplegado con esta rama (o con lo que se mergee de
  ella) y con `SUPABASE_URL` apuntando a `https://roninkyaqspavnggmdfm.supabase.co`.
- Las unidades 4 (hoja de la operación) y 5 (validación de oficina) en el
  mismo despliegue: la validación es la que deja la operación `VALIDADA` con
  `estado_sync = PENDIENTE` (llaves encendidas) o `SIMULADA` (apagadas), con
  `estadoSyncAlValidar()` de esta unidad, y con PENDIENTE la encola en la
  MISMA transacción (`encolarAlValidar()`): si encolar falla, no se valida.
- Migraciones pegadas a mano en staging, en orden:
  `supabase/migrations/assist_tc_ruedas_f2_1.sql` y
  `supabase/migrations/assist_tc_ruedas_f2_6.sql` (las dos idempotentes).
- **Empresas ficticias** en TC de staging: **MOBILINK TEST** (la única que se
  autoriza para escribir) y una de **PRUEBAS · …** (para comprobar que la lista
  blanca la rechaza). Anotar sus UUID:
  - `UUID_MOBILINK_TEST = ………………`
  - `UUID_PRUEBAS = ………………`
- En MOBILINK TEST: una **tractora** (y, si se quiere probar el remolque, un
  semirremolque) con tipo de vehículo, plano y **neumáticos montados** en todas
  las posiciones que se vayan a usar; stock en su almacén de al menos un
  producto (para la sustitución desde almacén).
- **Asistencia de prueba** en Assist de staging, con la matrícula de esa
  tractora y un cliente mapeado a MOBILINK TEST, y su vínculo en
  `VINCULADO_AUTO` o `VINCULADO_OFICINA`.
- **Usuario de integración** de TC de staging (`TC_SERVICE_USER_*`): operador
  con MOBILINK TEST asignada en `tc_operador_empresas`, **sin** superadmin. Para
  la sustitución fuera de almacén necesita `puede_montar_fuera_almacen = true`
  (si no, el caso C3–C5 acaba en `ERROR`/revisión manual y eso también es un
  resultado válido de la prueba).
- Un **superadmin de TC** en el panel de staging (para *Encolar* y *Reintentar*
  a mano) y un usuario con permiso de validación.
- Copia de seguridad de staging hecha (`scripts/staging/06-respaldo-y-restauracion.sh`).

## 3. Variables en el servidor de STAGING (y solo ahí)

| Variable | Valor en la prueba | Para qué |
|---|---|---|
| `TC_VINCULO_EMPRESA` | `1` | Vínculos (requisito de todo lo demás) |
| `TC_RUEDAS_OPERACIONES` | `1` | Operaciones de ruedas (unidad 1) |
| `TC_RUEDAS_COLA` | `1` | **Esta unidad**: cola, worker, relectura, rutas |
| `TYRE_CONTROL_WRITE_ENABLED` | `true` | Cerrojo general del conector |
| `TYRE_CONTROL_REPAIR_SYNC_ENABLED` | `true` (solo en C1) | Reparaciones |
| `TYRE_CONTROL_REPLACEMENT_SYNC_ENABLED` | `true` (solo en C2–C5) | Sustituciones |
| `TYRE_CONTROL_REMOVAL_SYNC_ENABLED` | `true` (solo en C6–C9) | Desmontajes (llave nueva) |
| `TYRE_CONTROL_SYNC_COMPANIES` | `UUID_MOBILINK_TEST` | Despliegue: fuera de esta lista no se encola |
| `TC_ESCRITURA_EMPRESAS` | `UUID_MOBILINK_TEST` | **Lista blanca dura del conector** |

Se encienden **por tipo**, un caso cada vez: lo que no se esté probando, apagado.
Cambiar una variable en Render reinicia el servicio: esperar a que arranque
antes de seguir.

Comprobación previa (solo lectura, en la consola del servidor de staging):

```bash
printf '%s\n' "$SUPABASE_URL" | grep -q roninkyaqspavnggmdfm && echo "staging OK" || echo "NO ES STAGING: PARAR"
printf '%s\n' "$SUPABASE_URL $VITE_SUPABASE_URL" | grep -q qhbtpebfkckzmtdcutvv && echo "PRODUCCIÓN: PARAR"
```

## 4. Casos

En cada caso: crear la operación en la ficha de la asistencia de prueba,
enviarla a validar y validarla. Con las llaves del tipo encendidas la
validación la deja `PENDIENTE` y ya encolada, y el worker (cada minuto) la envía;
si se valida con ellas apagadas queda `SIMULADA` y hay que pulsar **Encolar**
(superadmin de TC) después de encenderlas. Anotar en `scripts/staging/REGISTRO.md`
el id de la operación, el estado final y lo comprobado en TC.

| # | Caso | Resultado esperado en Assist | Qué mirar en TC staging |
|---|---|---|---|
| C1 | **Reparación** en sitio (`pinchazo`, `reparado`) | `ENVIADA` → `CONFIRMADA` | `tc_incidencias` nueva de MOBILINK TEST, su problema, y `operaciones_neumaticos` de tipo `reparacion` enlazada a la incidencia. El montaje **no** cambia |
| C2 | **Sustitución** desde el **almacén de la empresa** | `CONFIRMADA` | Montaje nuevo en la posición; saliente fuera del vehículo con el estado del destino; stock de **MOBILINK TEST** −1 en ese producto (de ninguna otra empresa) |
| C3 | Sustitución con **stock del taller** | `CONFIRMADA` | Desmontaje del saliente + **neumático nuevo** con `origen = 'montaje_directo_cliente'`, marca/medida/serie/DOT de la hoja; el **stock de TC no cambia** |
| C4 | Sustitución **aportada por el cliente** | Igual que C3 | Igual que C3; comprobar que **no se duplica** un neumático que ya existiera en TC con esa serie/RFID (ver §7) |
| C5 | Sustitución de **proveedor externo** | Igual que C3 | Igual que C3; el motivo lleva proveedor y documento |
| C6 | **Desmontaje** a **almacén del cliente** (confirmado) | `CONFIRMADA` | Posición vacía; neumático en estado `almacen`; stock de usados de MOBILINK TEST +1; fila en `tc_historial_montajes` |
| C7 | Desmontaje a **reciclaje/desecho** | `CONFIRMADA` | Posición vacía; estado `pendiente_reciclaje` (no se da de baja); stock sin cambios |
| C8 | Desmontaje a **recauchutado**, **recogido por el taller**, **entregado al cliente** y **pendiente** | **No se encola**: `sync_detalle = BLOQUEADA:destino_sin_equivalente_tc` | **Nada** en TC |
| C9 | **Conflicto**: validar con la llave del tipo apagada (`SIMULADA`), cambiar esa rueda desde la app de TC, encender y pulsar *Encolar* | `CONFLICTO` / `MONTAJE_CAMBIADO`, cola `FAILED tc_montaje_cambiado` | **Nada** escrito por Assist |
| C10 | **Reintento**: con `TC_ESCRITURA_EMPRESAS` sin MOBILINK TEST, validar un desmontaje; después poner MOBILINK TEST y pulsar *Reintentar* | Primero `ERROR` / `EMPRESA_NO_AUTORIZADA` sin escribir; tras reintentar, `CONFIRMADA` | Nada tras el primer intento; el desmontaje tras el reintento |
| C11 | **Duplicado**: pulsar *Encolar* dos veces seguidas / validar y encolar a mano | Una sola fila en la cola; la segunda respuesta `ya_en_cola` | **Un** solo movimiento |
| C12a | **Cambio de vehículo** antes de enviar: validar con la llave apagada (`SIMULADA`) y cambiar la matrícula de la asistencia | La operación vuelve a `BORRADOR` con aviso `vehiculo_cambiado`; si tenía fila en la cola, `CANCELLED tc_op_neutralizada` | **Nada** |
| C12b | **Cambio de vehículo** después de `CONFIRMADA` | Sigue `CONFIRMADA`; `requiere_rectificacion = true`; **rectificación PENDIENTE** con lo enviado | **Nada** nuevo: lo enviado no se toca. La oficina la resuelve a mano (*Resolver*, con nota) |
| C13 | **Lista blanca**: operación de la empresa **PRUEBAS · …** (con su asistencia y vínculo), incluida en `TYRE_CONTROL_SYNC_COMPANIES` pero **no** en `TC_ESCRITURA_EMPRESAS` | `ERROR` / `EMPRESA_NO_AUTORIZADA` | **Nada** en PRUEBAS · … |

No se prueba en staging (lo cubren las pruebas de integración, sin red): el
cierre por URL de producción, el doble worker simultáneo, el backoff y el tope
de intentos, la relectura que no encuentra lo enviado y la sustitución a medias.

## 5. Qué verificar

Todo **solo lectura**. En la base de staging (Assist y TC son la misma).

Assist, por asistencia de prueba (`:A`):

```sql
SELECT id, tipo, codigo_posicion, secuencia, estado, estado_sync, sync_detalle, requiere_rectificacion, integration_operation_id
  FROM asistencia_tc_operaciones WHERE assistance_id = :A ORDER BY id;
SELECT id, operation_type, status, retry_count, error_code, completed_at_ms
  FROM integration_operations WHERE source_system = 'assist-ruedas' AND work_order_id = :A::text ORDER BY id;
SELECT operacion_id, evento, estado_sync_antes, estado_sync_despues, detalle, intento, respuesta
  FROM asistencia_tc_op_eventos WHERE assistance_id = :A ORDER BY id;
SELECT id, operacion_id, motivo, estado, enviado, contexto FROM asistencia_tc_rectificaciones WHERE assistance_id = :A;
-- Duplicados (C11): debe devolver 0 filas.
SELECT correlation_id, count(*) FROM integration_operations
 WHERE source_system = 'assist-ruedas' AND status <> 'CANCELLED' GROUP BY 1 HAVING count(*) > 1;
```

Lo mismo por HTTP: `GET /api/tyrecontrol/asistencias/:A/ruedas/sincronizacion`
y `GET /api/tyrecontrol/asistencias/:A/ruedas/operaciones/:opId/historial`.

TC staging, del vehículo de prueba (`:V`) y de MOBILINK TEST (`:E`). Todo lo que
escribe Assist lleva en las observaciones `Assist · asistencia <A> · operación <id>`:

```sql
SELECT m.id, p.codigo_posicion, m.neumatico_id FROM tc_montajes_actuales m
  JOIN tc_posiciones_vehiculo p ON p.id = m.posicion_id WHERE m.vehiculo_id = :V ORDER BY p.codigo_posicion;
SELECT id, tipo_operacion, neumatico_id, estado_anterior, estado_nuevo, destino, km_vehiculo, observaciones, created_at
  FROM operaciones_neumaticos WHERE vehiculo_id = :V OR observaciones LIKE 'Assist · asistencia ' || :A || ' %' ORDER BY created_at;
SELECT neumatico_id, posicion_id, fecha_desmontaje, km_desmontaje, motivo_desmontaje FROM tc_historial_montajes
 WHERE vehiculo_id = :V ORDER BY fecha_desmontaje DESC;
SELECT id, estado, origen, marca, medida, numero_serie, rfid_epc, activo FROM tc_neumaticos
 WHERE empresa_id = :E AND updated_at > now() - interval '1 day' ORDER BY updated_at;
SELECT id, estado, created_at FROM tc_incidencias WHERE vehiculo_id = :V ORDER BY created_at DESC LIMIT 5;
-- Stock: antes y después de C2 y C6 (con la sesión del usuario de integración o desde la app de TC).
SELECT * FROM tc_stock_almacen_empresa(:E);
-- Ninguna otra empresa tocada: debe devolver 0.
SELECT count(*) FROM operaciones_neumaticos
 WHERE observaciones LIKE 'Assist · asistencia %' AND empresa_id <> :E;
```

## 6. Reversión

1. **Apagar las llaves** en staging: `TYRE_CONTROL_WRITE_ENABLED=false` y
   `TC_RUEDAS_COLA=0` (con eso el worker no hace nada). Dejar las de tipo en `false`.
2. **Vaciar lo que quede en la cola** (solo la base de staging, solo filas de esta fuente):
   ```sql
   UPDATE integration_operations SET status = 'CANCELLED', error_code = 'tc_op_neutralizada',
          error_message = 'fin de la prueba de staging', updated_at_ms = (extract(epoch from now()) * 1000)::bigint
    WHERE source_system = 'assist-ruedas' AND status IN ('RECEIVED','RETRY_PENDING','PROCESSING','MANUAL_REVIEW');
   ```
3. **Deshacer en TC staging** lo escrito (identificado por la marca de las observaciones):
   - Lo más limpio: **restaurar la copia** de staging hecha antes
     (`scripts/staging/06-respaldo-y-restauracion.sh`).
   - Si no, a mano desde la app de TC de staging, por caso: volver a montar el
     neumático retirado en su posición (desde almacén para C6; desde
     `pendiente_reciclaje` para C7), desmontar el entrante de C3–C5 y darlo de
     baja (sustituir para C2 devolviendo el producto al almacén), y cerrar o
     borrar las incidencias de C1. Comprobar después con las consultas de §5
     que el vehículo vuelve a tener los mismos `neumatico_id` por posición que
     antes de empezar.
4. **Assist**: las operaciones de prueba se pueden anular desde la ficha; las
   tablas nuevas (`asistencia_tc_op_sync`, `asistencia_tc_op_eventos`,
   `asistencia_tc_rectificaciones`) se conservan como registro de la prueba.
   Su eliminación completa, si se quiere, está al principio de
   `supabase/migrations/assist_tc_ruedas_f2_6.sql`.

## 7. Riesgos y preguntas abiertas (decisión del usuario)

1. **Destinos sin equivalente exacto** en `tc_desmontar_neumatico` (que solo
   admite `almacen`, `reparacion`, `descartado`, `pendiente_reciclaje`):
   *recauchutado*, *recogido por el taller*, *entregado al cliente* y
   *pendiente* **no se envían**. ¿A qué estado de TC debe ir cada uno?
   (`recauchutado` → ¿`reparacion`? ¿hace falta un estado nuevo en TC?).
2. **Reparación que exige desmontar** (`llanta`, etc.): no se sincroniza
   (`reparacion_exige_desmontar`), igual que en Fase 0.
3. **Montaje fuera de almacén** crea siempre un neumático nuevo. Si el
   «aportado por el cliente» ya existe en TC (misma serie/RFID), saldría
   duplicado. C4 lo comprueba; si pasa, hay que decidir si se busca antes la
   ficha (como hace `tc_sustituir_neumatico` con `p_control_individual`).
4. **Sustitución fuera de almacén = dos RPC** (desmontar + montar): no es
   atómica en TC. Si falla la segunda, la operación queda `ERROR`/`PARCIAL` en
   revisión manual y **no se reintenta sola**.
5. La comprobación del testigo y la escritura van en la **misma transacción de
   Assist** (nada de Assist cambia en medio) y las RPC llevan el montaje
   esperado. La reparación en sitio (incidencia) no lleva montaje: entre el
   testigo y la escritura pasan milisegundos, pero no es atómico en TC.
6. **Facturación**: no cambia (D10). `CONFIRMADA` no condiciona nada todavía.

## 8. Autorización

- [ ] Autorizo encender en **staging** (`roninkyaqspavnggmdfm`) las variables de §3,
      con `TC_ESCRITURA_EMPRESAS = UUID_MOBILINK_TEST`.
- [ ] Autorizo ejecutar los casos C1–C13 sobre MOBILINK TEST y PRUEBAS · ….
- [ ] Autorizo la reversión de §6 al terminar.
- Producción: **no** forma parte de esta autorización.

Firma / fecha: ……………………
