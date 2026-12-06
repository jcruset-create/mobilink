# Kilometraje: auditoría de escrituras y modo paralelo

Estado: **auditoría hecha, sistema de comparación diseñado y sin construir.**
La integración de Teltonika no escribe `tc_vehiculos.km_actual` y no lo hará
hasta que se autorice el cambio de fuente.

Fecha de la auditoría: 6 de diciembre de 2026, sobre `main` en `4522542`.

## 1. Qué se ha auditado

Todas las vías que escriben el kilometraje de un vehículo de TyreControl: el
servidor, las funciones de la base de datos, el panel web y las apps. No solo
Webfleet y Movertis.

La columna es `tc_vehiculos.km_actual` (`numeric not null default 0`), con
`origen_km` (texto sin `CHECK`) y `updated_at`. No existe una columna con la
fecha de la lectura: se deduce de `updated_at`, que también cambia al editar
cualquier otro campo.

## 2. Las once vías de escritura

| # | Vía | Fichero | Quién la dispara | ¿Puede bajar el km? | Histórico |
|---|---|---|---|---|---|
| 1 | Barrido de Webfleet | `server/webfleetSync.ts:287` y `:311` | Trabajo periódico cada 5 min y botón | **Sí**: escribe si el valor es distinto, también si es menor | No. Tampoco actualiza `updated_at` |
| 2 | Ficha en vivo (Hub: Movertis y Webfleet) | `server/tyrecontrol/kilometrajeActual/router.ts:192` | Un usuario abre la ficha | No: `update … where km_actual < nuevo`, atómico | No |
| 3 | Alta por CheckPoint | `server/tyrecontrol/checkpointImport.ts:230` | Importación | Alta con 0 | — |
| 4 | Alta desde la conciliación | `server/tyrecontrol/conciliacion/acciones.ts:396` | Usuario | Alta con 0 | — |
| 5 | `tc_inventario_inicial_finalizar` | `tyrecontrol_inventario_inicial.sql:278`, redefinida en `tyrecontrol_duracion_neumatico.sql:192` | Web y tablet | No, pero compara sin bloquear la fila | Queda en la revisión |
| 6 | `tc_guardar_parte_guiado` | `tyrecontrol_parte_guiado_guardar.sql:410`, redefinida en `tyrecontrol_parte_sin_cuentakilometros.sql:304` | Web, tablet y albaranes | No, pero compara sin bloquear la fila | Queda en la revisión |
| 7 | `tc_alta_vehiculo_desde_parte` | `tyrecontrol_parte_guiado_alta_vehiculo.sql:173`, `tyrecontrol_alta_desde_revision.sql:247` | Tablet y OTF | Alta con el km indicado o 0 | — |
| 8 | Editor de vehículo | `src/modules/tyrecontrol/components/EditorVehiculo.tsx:158` | Administrador | **Sí**: guarda el borrador entero; si la telemática subió el km mientras tanto, lo devuelve atrás | No |
| 9 | Botón «guardar km de Webfleet» | `src/modules/tyrecontrol/components/WebfleetVehiculo.tsx:57` | Administrador | **Sí**: no compara | No |
| 10 | Importador Excel de vehículos | `src/modules/tyrecontrol/services/importVehiculos.ts:145` | Administrador | **Sí**: una celda vacía pone 0 en un vehículo existente | No |
| 11 | Tablet, escritura directa | `tyrecontrol_app/lib/services/supabase_service.dart:353` | Técnico | **Sí**: no compara, y si RLS la rechaza falla en silencio | No |

Credenciales: las vías 1 a 4 usan la clave de servicio (sin RLS); las 5 a 7
son funciones `security definer`; las 8 a 11 usan el JWT del usuario, y RLS
solo deja escribir a un administrador de la empresa.

Lo que **no** escribe `km_actual`: el Integration Hub, el tacógrafo, las
operaciones de montaje y desmontaje, y las Edge Functions.

## 3. Por qué importa para los neumáticos

El kilometraje por neumático es la suma de tramos `km_desmontaje − km_montaje`.
El tramo del neumático que sigue montado se cierra con
`greatest(tc_vehiculos.km_actual, última revisión no anulada)`
(`tyrecontrol_km_montaje_complemento.sql:40`). Si `km_actual` baja, baja el
recorrido de todas las gomas montadas; el `greatest` con las revisiones solo lo
amortigua. Los planes de mantenimiento por kilómetros leen la misma columna.

## 4. Riesgos encontrados

1. **Retrocesos.** Cuatro vías pueden bajar el valor: Webfleet, el editor, el
   Excel y la tablet.
2. **Carreras.** Webfleet, la ficha, la tablet y las funciones escriben sin
   coordinarse. Solo la vía 2 compara y escribe en una sola sentencia.
3. **Origen poco fiable.** El parte guiado pone siempre `manual`, aunque el km
   venga de la telemática. `origen_km` no tiene `CHECK`.
4. **Fecha del dato.** No hay columna propia. Webfleet y la tablet no tocan
   `updated_at`, y editar otro campo sí.
5. **Sin histórico.** No hay tabla de cambios de `km_actual`.
6. **Fallos silenciosos.** La tablet ignora el rechazo de RLS; Webfleet ignora
   el error del `update`.
7. **El cero como dato.** Las altas ponen 0 y no todas las consultas lo tratan
   como «sin dato».
8. **Funciones redefinidas en varios ficheros** sin registro de qué versión
   está en producción.

Nada de esto se corrige en la Fase 1. Se documenta para el servicio único de
escritura, que es un trabajo posterior y necesita autorización.

## 5. Modo paralelo: observar y comparar sin escribir

### Principio

Teltonika entra como **una fuente más que se observa**. Sus lecturas se guardan
en tablas propias y se comparan con las demás. `tc_vehiculos.km_actual` no se
toca.

### Fuentes que se comparan

| Fuente | De dónde sale | Naturaleza |
|---|---|---|
| Teltonika, odómetro del vehículo | Pendiente de validar la vía (ver `FASE_0_1_REVISION_TECNICA.md`, apartado del odómetro) | Real, si se confirma |
| Teltonika, odómetro del equipo | AVL 216 con origen GNSS | Acumulado por el dispositivo desde su instalación |
| Teltonika, GPS | Distancia entre posiciones | Calculada |
| Movertis | Integration Hub, `VehicleOdometerService` | Según el proveedor |
| Webfleet | Integration Hub y `tc_vehiculo_webfleet_estado` | Según el proveedor |
| Manual | `revisiones_vehiculo.km_vehiculo` con origen manual | Leída por una persona |
| Cuadro del vehículo | Lectura manual marcada como «cuadro», con foto | Referencia de la prueba |
| Oficial | `tc_vehiculos.km_actual` | Lo que hoy usa TyreControl |

### Datos que hacen falta (Fase 3, no ahora)

Una sola tabla nueva, `tel_km_observaciones`:

| Columna | Para qué |
|---|---|
| `vehiculo_id`, `empresa_id` | A quién pertenece la lectura |
| `fuente` | Una de las de la tabla anterior |
| `naturaleza` | `real`, `acumulado_equipo`, `trayecto`, `gps` |
| `valor_km` | Valor absoluto |
| `leido_en` | Hora de la lectura según la fuente |
| `recibido_en` | Hora en que llegó a Mobilink |
| `dispositivo_id` | Si viene de un equipo |
| `referencia` | Identificador del registro o de la revisión de origen |

Con clave única `(vehiculo_id, fuente, leido_en)` para que reprocesar no
duplique. Es de solo inserción: no se corrige, se añade otra lectura.

Necesita saber qué vehículo llevaba cada equipo en cada momento, es decir,
`tel_asignaciones` (Fase 2). Por eso no entra en la Fase 1.

### Qué muestra la pantalla de comparación

Por vehículo y periodo, una fila por fuente:

- Valor absoluto y antigüedad de la lectura.
- Kilómetros recorridos en el periodo.
- Diferencia absoluta y porcentual frente a la fuente de referencia elegida.
- Saltos anómalos: incremento incompatible con el tiempo transcurrido (más de
  150 km/h de media) o superior a un umbral configurable.
- Retrocesos y reinicios: lectura menor que la anterior de la misma fuente, o
  vuelta a un valor cercano a cero.
- Huecos: periodo sin lecturas de una fuente.

### Criterio para proponer el cambio de fuente

No es automático. Se propone cuando, en un vehículo, la fuente candidata lleva
al menos 30 días con diferencia inferior al 1 % frente al cuadro y sin saltos
ni retrocesos. La decisión es vuestra y se registra.

## 6. Lo que queda fuera de esta entrega

- La tabla `tel_km_observaciones` y la pantalla: Fase 3.
- El servicio único de escritura de kilometraje: posterior, con autorización.
- La corrección de las cuatro vías que pueden bajar el km: propuesta aparte,
  porque toca el panel, la tablet y `webfleetSync.ts`.
