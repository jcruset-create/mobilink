# Fase 2 · Unidad 7 — Escrituras seguras en TyreControl

> **Estado: implementado en la rama `claude/f2-7-escrituras-seguras`, sin
> aplicar en ninguna base remota.** Las escrituras siguen apagadas en todas
> partes. La migración `supabase/migrations/tyrecontrol_assist_escrituras_seguras_f2_7.sql`
> hay que pegarla a mano en TC de **staging** antes de la prueba de
> `f2-escrituras-staging.md` (sin ella, la cola de Assist no puede enviar
> sustituciones ni desmontajes: las RPC no existen).

Responde a las tres decisiones del usuario:

- **D1** — destino del neumático retirado: estado + ubicación física + destino previsto.
- **D2** — neumático aportado por el cliente: reutilizar su identidad si ya existe, sin duplicar nunca.
- **D3** — sustitución fuera de almacén: atómica, sin estados a medias.

## 1. Lo que hay hoy en TyreControl (investigación)

**Fuente.** Las migraciones de TC de `supabase/migrations/tyrecontrol_*.sql`.
La consulta de solo lectura a staging (`information_schema`, `pg_constraint`,
`pg_get_functiondef`) **no se pudo hacer** desde esta sesión: el host del
pooler de Supabase no resuelve (DNS) desde el contenedor. Antes de aplicar la
migración hay que confirmar en staging lo de §6.1 (son lecturas).

### 1.1 Estados de `tc_neumaticos.estado` (CHECK `tc_neumaticos_estado_check`)

Último CHECK (`tyrecontrol_papelera_reciclaje.sql`), 20 estados:

| Grupo | Estados |
|---|---|
| Originales (fase4) | `almacen`, `reservado`, `montado`, `reparacion`, `descartado` |
| Operaciones fase 1 | `stock_nuevo`, `stock_usado`, `stock_recauchutado`, `pendiente_desmontaje`, `pendiente_reparacion`, `en_reparacion`, `pendiente_recauchutado`, `en_recauchutado`, `cuarentena`, `pendiente_clasificacion`, `pendiente_validar`, `no_localizado`, `vendido`, `extraviado` |
| Papelera | `pendiente_reciclaje` |

No existe ningún estado para «fuera del vehículo, ni en almacén ni en un
proceso» (custodia del taller, entregado al cliente, sin decidir).
`pendiente_clasificacion` se parece, pero en TC significa «goma del almacén de
usados pendiente de clasificar» (`tyrecontrol_almacen_usados_clasificar.sql`):
usarla diría a la oficina que la goma está en su almacén cuando no lo está.

### 1.2 Destinos que admite `tc_desmontar_neumatico`

`p_nuevo_estado in ('almacen','reparacion','descartado','pendiente_reciclaje')`;
cualquier otro → `Estado destino no válido`. `tc_sustituir_neumatico` **no
valida** `p_destino_retirado` (solo el CHECK de la tabla), y
`operaciones_neumaticos.destino` ya no tiene CHECK (se quitó en
`tyrecontrol_operaciones_fase1.sql`; el catálogo `tc_cat_destinos` no se impone).

### 1.3 Ubicación física / custodia

No hay columna. Lo único es `vehiculo_id`/`posicion_id` (montada) y
`almacen_ubicacion_id`/`almacen_producto_id` (enlace con el módulo de almacén,
sin uso para usados). El «dónde está» se deduce hoy del estado.

### 1.4 Efecto de cada RPC en stock e historial

| RPC | `tc_historial_montajes` | `operaciones_neumaticos` | Stock |
|---|---|---|---|
| `tc_desmontar_neumatico` | 1 fila (desmontaje) | 1 `desmontaje` | `almacen` → `tc_devolver_usado_a_stock` (**NO-OP** desde la Decisión 1); el usado se cuenta por **ficha** en `almacen`/`reservado` (`tc_stock_almacen_empresa`) → +1 usado. Resto, nada |
| `tc_sustituir_neumatico` | 1 fila | 2 `sustitucion` | Retirado igual que arriba; entrante desde almacén: SALIDA del nuevo en `movimientos_stock`, o consume una ficha usada |
| `tc_montar_fuera_almacen` | — | 1 `montaje` + `autorizaciones_operaciones` | **Ninguno**. Y siempre INSERTA ficha nueva (no busca la existente) |

`tc_stock_almacen_empresa(p_empresa)`: nuevo = suma de `movimientos_stock`
(condición `nuevo`) del cliente de almacén; usado = número de fichas activas de
la empresa en `almacen`/`reservado`. La pantalla de almacén de usados cuenta
además `stock_usado`/`stock_recauchutado`.

### 1.5 Identidad: búsqueda e índices únicos

- `uq_tc_neu_rfid`: `unique (rfid_epc) where rfid_epc is not null` → **GLOBAL**.
- `uq_tc_neu_serie`: `unique (empresa_id, numero_serie) where numero_serie is not null` → por empresa.
- Trigger `trg_tc_neumaticos_normaliza_vacios`: `''` → `NULL` en RFID, serie y DOT.
- `tc_buscar_neumatico_identificado(empresa, datos)` (`tyrecontrol_montar_buscar_o_crear.sql`):
  RFID global, luego serie en la empresa; lanza `IDENTIDAD_OTRA_EMPRESA`,
  `IDENTIDAD_DE_BAJA`, `IDENTIDAD_YA_MONTADA`, `IDENTIDAD_DISCREPANTE`. La usan
  `tc_montar_desde_almacen` y `tc_montar_desde_catalogo`, **no**
  `tc_montar_fuera_almacen`.
- El DOT no tiene índice ni se busca por él en ningún sitio.

**Consecuencia para Assist antes de esta unidad:** el aportado por el cliente
con un RFID/serie ya existente hacía chocar el INSERT de
`tc_montar_fuera_almacen` con el índice único **después** de que
`tc_desmontar_neumatico` ya hubiera desmontado el saliente (dos RPC, dos
transacciones): rueda vacía en TC y operación a medias.

## 2. D1 — Equivalencias exactas

Tres conceptos separados:

- **Estado** del neumático (`tc_neumaticos.estado`): su ciclo de vida.
- **Ubicación física** (`tc_neumaticos.ubicacion_fisica`, **nueva**): dónde está ahora.
- **Destino previsto** (`tc_neumaticos.destino_previsto`, **nueva**): a dónde tiene que acabar.

| Destino Assist | Condición | Estado TC | Ubicación | Destino previsto | ¿Stock? | Nuevo en TC |
|---|---|---|---|---|---|---|
| Almacén (`almacen_cliente`) | recepción confirmada (`confirmaAlmacenCliente`) | `almacen` | `almacen_empresa` | — | **Sí**: +1 usado (la ficha entra en `almacen`) | columnas |
| Almacén | sin confirmar (*) | `desmontado` | `transito` | `almacen` | No | **estado** + columnas |
| Recauchutado | pendiente de envío | `pendiente_recauchutado` | `taller` | `recauchutado` | No | columnas |
| Recauchutado | entrega confirmada (`confirmaDestino`) | `en_recauchutado` | `recauchutador` | `recauchutado` | No | columnas |
| Recogido por el taller | — | `desmontado` | `taller` | — | No | **estado** + columnas |
| Entregado al cliente | — | `desmontado` | `cliente` | — | No | **estado** + columnas |
| Reciclaje / desecho | pendiente | `pendiente_reciclaje` | `taller` | `reciclaje` | No | columnas |
| Reciclaje / desecho | baja confirmada (`confirmaDestino`) | `descartado` (`activo = false`) | `gestor_residuos` | — | No | columnas |
| Pendiente | — | `desmontado` | `sin_determinar` | — | No | **estado** + columnas |

(*) La validación de Assist sigue exigiendo `confirmaAlmacenCliente` para enviar
a validar un destino «almacén»; la fila existe para que el envío nunca invente
una entrada en almacén si llegara sin confirmar.

**Qué se usa de TC sin cambios:** `almacen`, `pendiente_recauchutado`,
`en_recauchutado`, `pendiente_reciclaje`, `descartado` (ya en el CHECK). No se
hace ningún movimiento en `movimientos_stock`: la única variación de stock es
la de la ficha que entra en `almacen` (así cuenta TC el usado desde la
Decisión 1). Ningún destino crea entradas ficticias.

**Qué es nuevo en TC (migración):**

1. Estado **`desmontado`**: «fuera del vehículo, ni en almacén ni en un
   proceso». El CHECK se amplía **leyendo el vigente** y añadiendo solo ese
   valor (si en algún entorno hubiera más estados, se conservan). No cuenta en
   ningún stock (`tc_stock_almacen_empresa` y el almacén de usados miran
   `almacen`/`reservado`/`stock_*`).
2. Columnas nullable `ubicacion_fisica`, `destino_previsto`,
   `ubicacion_actualizada_en`, con CHECK de valores. `NULL` = «lo que diga el
   estado» (todo lo existente). Un trigger las vacía si otra vía (APK, panel)
   cambia el estado sin tocarlas, para que no queden afirmando algo viejo.
3. `tc_assist_validar_retirada` admite **solo** las nueve combinaciones de la
   tabla; cualquier otra → `RETIRADA_NO_VALIDA` y no se aplica nada.

En Assist: `retiradaTc()` en `server/tyrecontrol/operacionesRuedas/envio.ts` y
el campo opcional `confirmaDestino` en `datos` (dominio). La hoja del técnico
aún no lo envía: hasta entonces, recauchutado y reciclaje van como pendientes.

## 3. D2 — Neumático aportado por el cliente

Se resuelve **dentro de la transacción de TC** (`tc_assist_identificar_entrante`),
antes de escribir nada, con cerrojos consultivos por RFID y por empresa+serie
(dos altas simultáneas de la misma goma se ordenan) y la ficha encontrada
bloqueada (`FOR UPDATE`):

1. Sin RFID ni nº de serie → goma genérica nueva. **El DOT nunca identifica.**
2. Buscar por RFID (**global**, como el índice) y por serie **en la empresa**.
3. RFID y serie apuntan a fichas distintas → `IDENTIDAD_DISCREPANTE`.
4. No hay ficha en la empresa:
   - si la misma serie (y marca) existe en **otra empresa** → `IDENTIDAD_OTRA_EMPRESA`;
   - si no → alta nueva (`origen = 'montaje_directo_cliente'`).
5. Hay ficha. Se detiene, con su código, si:
   - es de otra empresa → `IDENTIDAD_OTRA_EMPRESA`;
   - es el mismo neumático que se desmonta → `IDENTIDAD_ES_EL_SALIENTE`;
   - está de baja (`activo = false`) → `IDENTIDAD_DE_BAJA`;
   - tiene montaje vigente (en otro vehículo o posición) → `IDENTIDAD_YA_MONTADA`;
   - consta `montado` sin montaje → `IDENTIDAD_DESCUADRADA`;
   - su estado no es reutilizable → `IDENTIDAD_ESTADO_NO_REUTILIZABLE`
     (reutilizables: `almacen`, `stock_nuevo`, `stock_usado`,
     `stock_recauchutado`, `pendiente_clasificacion`, `desmontado`);
   - no cuadra con lo leído: serie, RFID, marca, medida base (`tc_medida_base`)
     o los 4 dígitos del DOT, cuando ambos lados lo tienen → `IDENTIDAD_DISCREPANTE`.
6. Si todo cuadra → se **reutiliza** la ficha: pasa a `montado` en el
   vehículo, conserva historial, coste y km, y solo se rellenan huecos
   (RFID/serie/DOT/medida que no tuviera). Si venía del almacén, sale del stock
   de usados (es la misma ficha). Nunca se crea otra.
7. Permisos: los de la RPC (empresa del vehículo; §4).

Cualquier `IDENTIDAD_*` (o un choque con `uq_tc_neu_rfid`/`uq_tc_neu_serie`)
deshace la transacción: **nada escrito**. En Assist la cola lo deja en
`CONFLICTO` / `REVISION_IDENTIDAD` (código de cola `tc_identidad_revision`,
evento `cola.revision_identidad`). La oficina lo revisa en TC y, si procede,
vuelve a validar: la misma fila de la cola vuelve a empezar.

## 4. D3 — Sustitución fuera de almacén atómica

**Se ha podido hacer atómica**: una función PL/pgSQL es una sola transacción, y
PostgREST ejecuta cada RPC en la suya. `tc_sustituir_fuera_almacen_atomica`:

1. **Idempotencia**: cerrojo consultivo por correlación; si
   `tc_assist_aplicaciones` ya tiene esa correlación, devuelve lo aplicado
   (`ya_aplicada = true`) sin tocar nada. Si la tiene con otra «huella»
   (tipo, montaje, vehículo, posición, neumático) → `CORRELACION_REUTILIZADA`.
2. Valida motivo y la combinación de retirada de D1.
3. **Permisos**: los de `tc_desmontar_neumatico` (superadmin, admin de la
   empresa u operador asignado) **y** los de `tc_montar_fuera_almacen`
   (`puede_montar_fuera_almacen`, nunca un cliente).
4. **Testigo**: bloquea el montaje esperado (`FOR UPDATE`) y exige que siga con
   ese vehículo, posición y neumático; si no → `MONTAJE_CAMBIADO`. Una
   operación concurrente de la APK sobre ese montaje espera o, si llegó antes,
   hace fallar el testigo.
5. **D2** (sin escribir).
6. Desmonta el saliente (historial, estado/ubicación/destino de D1, operación `sustitucion`).
7. Da de alta o reutiliza el entrante, lo monta, operación `sustitucion` y
   autorización `montaje_fuera_almacen` (como `tc_montar_fuera_almacen`).
8. Registra la aplicación (`tc_assist_aplicaciones`) en la misma transacción.

Si falla cualquier paso, PostgreSQL deshace todo: **no existe «desmontado y no
montado»**. Las pruebas lo comprueban inyectando el fallo entre el desmontaje
y el montaje y en el último paso.

Mismo patrón para las otras dos escrituras de Assist:

- `tc_assist_desmontar_neumatico` (DESMONTAJE, con los estados de D1 que
  `tc_desmontar_neumatico` no admite);
- `tc_assist_sustituir_desde_almacen`: envuelve `tc_sustituir_neumatico` (que
  ya era una transacción) para añadir testigo bloqueado, idempotencia y la
  ubicación del retirado.

**Lectura**: `tc_assist_aplicacion(correlacion)` devuelve la aplicación (o
`null`) a quien ve la empresa.

### En Assist (cola)

- Una sola RPC por operación (`envio.ts`); el envío de dos pasos desaparece.
- `CONFIRMADA` exige la aplicación registrada en TC para esa correlación. El
  plano **nunca** basta para confirmar (otra persona pudo cambiar la rueda);
  solo sirve para saber que **no** se aplicó.
- Reintento tras respuesta perdida o tras caída del worker: si el testigo ya no
  cuadra pero TC tiene la aplicación de esa correlación → `COMPLETED`
  (`cola.ya_aplicada`), sin volver a escribir. Si TC no la tiene y el montaje
  cambió → conflicto.
- Errores de TC: `IDENTIDAD_*` → CONFLICTO `REVISION_IDENTIDAD`;
  `MONTAJE_CAMBIADO` → CONFLICTO `MONTAJE_CAMBIADO`; `CORRELACION_REUTILIZADA`
  → revisión manual; el resto, como antes (reintento si es de red, si no ERROR).
- Se mantienen: una sola en vuelo por rueda, orden por secuencia, puerta del
  conector, lista blanca y relectura.

## 5. Pruebas

`server/tyrecontrol/operacionesRuedas/escriturasSeguras.integration.test.ts`
(44 casos) ejecuta las RPC **reales** de la migración en una base de TC
desechable (`tcFixtureSql.ts`: subconjunto fiel del esquema de TC y la
`tc_stock_almacen_empresa` literal de TC), y la cola de Assist de punta a
punta contra ellas con el conector real:

- migración idempotente; CHECK con los 20 estados + `desmontado`; ayudantes internos no ejecutables;
- D1: las nueve combinaciones (estado, ubicación, destino, `activo`, historial,
  operación y stock); combinaciones inventadas rechazadas sin aplicar nada;
  coherencia de la ubicación cuando otra vía cambia el estado;
- idempotencia y `CORRELACION_REUTILIZADA`; doble envío simultáneo (3 a la vez → 1);
- D3: fallo entre desmontaje y montaje y fallo en el último paso → nada
  aplicado; reintento → una sola aplicación; cambio concurrente de montaje
  (cerrojo); testigo con otro neumático, vehículo o posición; permisos;
- D2: montada en otro vehículo, otra empresa (RFID y serie), RFID y serie de
  gomas distintas, otra medida, otro DOT, de baja, en reparación, descuadrada,
  el mismo saliente → revisión sin escribir ni duplicar; reutilización (sin
  ficha nueva, sale del stock de usados si estaba en almacén); el DOT solo no identifica;
- cola: CONFIRMADA solo por la aplicación; fallo a medias → ERROR, nunca
  CONFIRMADA, y el reintento la aplica una vez; respuesta perdida tras aplicar;
  worker caído tras aplicar; tres workers a la vez; D2 → CONFLICTO
  `REVISION_IDENTIDAD`; montaje cambiado tras el testigo de Assist; los seis
  destinos de D1 por la cola.

## 6. Aplicación y riesgos

### 6.1 Antes de aplicar en staging (solo lectura)

```sql
-- El CHECK vigente (la migración lo amplía a partir de este).
SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'tc_neumaticos_estado_check';
-- Versiones de lo que la migración usa.
SELECT p.oid::regprocedure FROM pg_proc p WHERE p.proname IN
  ('tc_sustituir_neumatico','tc_medida_base','tc_devolver_usado_a_stock','tc_operador_ve_empresa','tc_generar_numero_interno');
SELECT pg_get_functiondef('tc_devolver_usado_a_stock(uuid,uuid)'::regprocedure);  -- debe ser el NO-OP (Decisión 1)
SELECT indexdef FROM pg_indexes WHERE indexname IN ('uq_tc_neu_rfid','uq_tc_neu_serie');
SELECT column_name FROM information_schema.columns WHERE table_name = 'tc_neumaticos'
   AND column_name IN ('ubicacion_fisica','destino_previsto','vehiculo_id','numero_interno','profundidad_actual_mm');
```

Después, pegar `supabase/migrations/tyrecontrol_assist_escrituras_seguras_f2_7.sql`
en staging (`roninkyaqspavnggmdfm`). Es idempotente y no borra nada; termina con
`NOTICE OK: escrituras seguras de Assist (F2-7) instaladas`.

### 6.2 Riesgos que quedan

1. **Staging no verificado**: el esquema real se ha deducido de las
   migraciones. §6.1 lo confirma antes de aplicar; la migración avisa
   (`WARNING`) si falta `tc_sustituir_neumatico` con `p_condicion` o `tc_medida_base`.
2. **Estado nuevo `desmontado` en las apps de TC**: la APK y el panel no lo
   conocen; lo enseñarán como texto o no lo filtrarán en sus listas. Hay que
   darle etiqueta y decidir en qué pantalla aparece (p. ej. «gomas fuera del
   vehículo»). Lo mismo para las columnas de ubicación.
3. **`confirmaDestino`** no lo envía aún la hoja: recauchutado y reciclaje van
   siempre como «pendientes»; el paso a `en_recauchutado` / `descartado` lo hace la oficina en TC.
4. Ubicación `taller` para «pendiente de recauchutado/reciclaje» es una
   suposición (el taller hace la logística); si no, hay que pedírselo al técnico.
5. **`tc_assist_sustituir_desde_almacen`** se ha probado con un doble de
   `tc_sustituir_neumatico`, no con el real (que depende de medio esquema de TC).
6. D2 en otra empresa por **nº de serie** compara también la marca: dos gomas
   distintas de la misma marca con la misma serie en empresas distintas
   paran la operación (falso positivo aceptable: revisión, no escritura).
7. Las RPC son `SECURITY DEFINER`: se revoca `EXECUTE` a `PUBLIC`/`anon` y a
   `authenticated` en los ayudantes; las cuatro RPC quedan para `authenticated`
   y cada una comprueba el permiso sobre la empresa.
