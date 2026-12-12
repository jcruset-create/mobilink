# Compatibilidad del Teltonika FMC650

Matriz de lo que sabemos del equipo. Tres niveles, y **nada está todavía en el
tercero**:

- **Documentado**: lo publica Teltonika (se cita la página).
- **Pendiente de validar**: documentado pero con dudas, o deducido; hay que
  probarlo en banco o en vehículo.
- **No documentado / no soportado**: buscado y no encontrado, o la
  documentación dice que no.

La columna «Validado con hardware» queda vacía hasta el piloto
(`PLAN_PILOTO.md`).

Fuente principal: <https://wiki.teltonika-gps.com/view/FMC650_General_description>
y las páginas citadas en `FASE_0_1_REVISION_TECNICA.md`. Consultadas el 5 y 6
de diciembre de 2026.

## 1. Comunicación con Mobilink

| Función | Nivel | Detalle | Validado con hardware |
|---|---|---|---|
| TCP con Codec 8 y 8 Extended | Documentado | Lo que implementa el receptor (`PROTOCOLO_TCP.md`) | — |
| Saludo con IMEI y ACK por número de registros | Documentado | | — |
| Reenvío de lo no confirmado | Documentado | Los registros se borran del equipo solo tras el ACK | — |
| Almacenamiento sin cobertura | Documentado | 16 MB de flash (10 MB para registros) o tarjeta SD. Desde 03.01.01.rev.15 se guardan primero en RAM; `setparam 199:0` fuerza la escritura previa en flash | — |
| Tamaño máximo de paquete | Documentado | 1280 B (512 en la familia FMx640) | — |
| TLS | Pendiente de validar | Desde 03.01.00.Rev.09, parámetro 2020. Versión, suites, verificación efectiva del certificado, mTLS y caducidad: no documentados para el FMC650 | — |
| Comprobación del servidor de respaldo con TLS | No documentado | El parámetro 2020 es solo del servidor 1 | — |

## 2. Datos del vehículo

| Función | Nivel | Detalle | Validado con hardware |
|---|---|---|---|
| FMS por CAN (elementos del grupo FMS) | Documentado | 55 elementos en la tabla oficial | — |
| Odómetro del vehículo por FMS (AVL 192 + 48 = 4) | Pendiente de validar | Requiere 71093 = 1 y 232 = 1. Contradicción en la propia documentación. No consta que funcione sin tacógrafo | — |
| Odómetro por Manual CAN IO (PGN 65217) | Pendiente de validar | Filtro de recepción documentado; orden de bytes no | — |
| Odómetro por tacógrafo (K-Line) | Documentado | Solo con tacógrafo cableado | — |
| Odómetro por adaptador (AVL 36) | Documentado, según modelo | LV-CAN200, ALL-CAN300, ECAN02. Scania sin kilometraje de cuadro en el Excel oficial | — |
| Total Odometer (216) | Documentado como acumulado | Con origen FMS o K-Line (117 = 2/3): efecto no documentado | — |
| Modo Silent del CAN | Pendiente de validar | Existe (206/208 = 0); qué hace exactamente no está documentado. CAN2 sin selector en el configurador | — |
| Terminación de 120 Ω | Documentado | Activada de fábrica: revisar en cada instalación | — |
| Datos de diagnóstico DM1/DM2 | Documentado | Transmiten peticiones: desactivados en los perfiles seguros | — |
| Escritura en el CAN (Manual CAN Commands) | Documentado | **No se usa.** Desactivado en todos los perfiles | — |

## 3. Neumáticos

| Función | Nivel | Detalle | Validado con hardware |
|---|---|---|---|
| ContiPressureCheck por CAN | Documentado | Exige CAN1 en Normal y Codec 8 Extended | — |
| Sensores BLE, modo sensor | Documentado | 4 ranuras (AVL 701–744) | — |
| Sensores BLE por Beacon List (AVL 548) | Pendiente de validar | Hasta 25 por registro. Riesgo: sensores no conectables | — |
| Conexión BLE activa (GATT) a sensores | No documentado | | — |
| Receptor TPMS por RS232/RS485 | Pendiente de validar | Los datos serie no tienen las garantías de los AVL | — |
| ARVOV | Pendiente | Falta su documentación (`INTEGRACION_TPMS.md`) | — |

## 4. Semirremolque

| Función | Nivel | Detalle | Validado con hardware |
|---|---|---|---|
| TrailerCAN | Documentado | Firmware 03.01.01.rev.15 o posterior. Esquemas de conexión «in progress» | — |
| Odómetro del remolque por TrailerCAN | No documentado | No hay ningún elemento de distancia | — |
| «EBS Odometer» (AVL 13412) | Pendiente de validar | Solo con termógrafo Apache por RS-232. Unidad publicada errónea (km/h) | — |
| Compatibilidad eléctrica con ISO 11992 (toma ISO 7638) | No documentado | Ver `INTEGRACION_EBS.md` | — |

## 5. Puertos serie

| Función | Nivel | Detalle | Validado con hardware |
|---|---|---|---|
| Envío de datos serie al servidor (Codec 12–17) | Documentado | Sin ACK, sin puerto de origen | — |
| Búfer sin cobertura («Buffered») | Documentado, sin garantías | Tamaño «512» sin unidad; persistencia no documentada | — |
| RS485 en reposo | Documentado | Se apaga en Sleep y Deep Sleep | — |
| Datos serie como AVL (10611/10612) | No documentado | Cómo activarlo | — |

## 6. Otros

| Función | Nivel | Detalle |
|---|---|---|
| Bluetooth | Documentado, con contradicciones | 4.0, 5.0 o 5.2 según la página; chip «Blue NRG232»; antena interna |
| Consumo | Documentado | 12 V: 60 mA con GPRS, 4 mA en Deep Sleep. 24 V: 35 mA y 2,9 mA |
| Firmware de referencia | Documentado | 03.01.01.rev.23 (28-10-2026) en la fecha de consulta |
| Configuración remota | Documentado | FOTA WEB y SMS. **Fuera del alcance**: Mobilink no envía configuración |

## 7. Cómo se rellena la columna «Validado con hardware»

Solo con una prueba hecha con un FMC650 real, anotando fecha, firmware,
vehículo (tipo y marca, sin matrícula) y resultado, y enlazando la prueba de
`PRUEBAS_ACEPTACION.md`. Una prueba con el simulador no cuenta.
