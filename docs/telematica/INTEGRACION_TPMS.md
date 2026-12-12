# Integración de TPMS

Estado: **en estudio. No se desarrolla en la Fase 1.** Fase prevista: 4.

## 1. Objetivo

Presión y temperatura de cada rueda en TyreControl, asociadas a la posición y
al neumático montado, para alertas y para el historial del neumático. Es el
centro de la especialización de Mobilink.

## 2. Qué se reutiliza de TyreControl (no se duplica)

| Necesidad | Existe | Falta |
|---|---|---|
| Neumático y posición | `tc_neumaticos`, `tc_posiciones_vehiculo`, `tc_montajes_actuales`, `tc_historial_montajes` | Sensor asociado a la posición y al neumático, con fechas |
| Presión objetivo | `tc_presiones_objetivo` (tipo, vehículo, eje, margen) | Por posición, carga, frío/caliente |
| Alertas de presión | `tc_alertas_presion` (una abierta por rueda, severidad, resolución) | Reglas con histéresis, temperatura, sensor mudo |
| Esquema de ruedas | `PlanoMiniVehiculo` (web), `vehicle_schema.dart` (app) | Presión, temperatura y antigüedad de la lectura por rueda |

Tablas nuevas previstas para la Fase 4 (no se crean ahora): `tel_tpms_sensores`,
`tel_tpms_asignaciones` (sensor ↔ vehículo ↔ posición ↔ neumático, con fechas)
y `tel_tpms_lecturas` (particionada, con marca de simulado).

## 3. Opciones

Resumen; el detalle de cada una está en `FASE_0_1_REVISION_TECNICA.md` §2.

| | A. BLE directo | B. Receptor por RS232/RS485 | C. Por CAN |
|---|---|---|---|
| Candidatos | Sensores BLE de ARVOV | Receptor ARVOV TDS300 **[buscador]** u otro | Continental ContiPressureCheck; receptor J1939 ARVOV TDS200 **[buscador]** |
| Ruedas | Hasta 25 por registro (pendiente de validar) | Hasta 46 **[buscador]** | 24 (Continental) |
| Lo interpreta | Mobilink, desde el AVL 548 | Mobilink, desde Codec 12–15 | El FMC650 (Continental) |
| Riesgo principal | Que el FMC650 no vea anuncios no conectables | Datos serie sin ACK ni garantías | CAN1 en modo Normal |
| Documentación que falta | Protocolo BLE de ARVOV | Protocolo RS232/RS485 de ARVOV | Presupuesto y hardware de Continental |

**Recomendación provisional:** validar primero con la opción que antes tenga
documentación completa. Hoy esa es **C con Continental** (los elementos AVL
de ContiPressureCheck están publicados), con la condición de conectarla al bus
propio del sistema TPMS y no al de tracción. ARVOV **no se descarta**: se
decide entre A y B cuando lleguen sus documentos.

## 4. ARVOV: documentos pendientes

Se iban a proporcionar y **no han llegado**:

1. *Truck Bluetooth TPMS Communication Protocol*
2. *Valve Sensor Specification*
3. *Bandage Sensor Specification*

Según el buscador, en <https://arvov.com/support/> hay dos PDF públicos: «Truck
Bluetooth TPMS Protocol» (185 KB) y «Truck TPMS RS232 & RS485 Protocol»
(189 KB). Desde esta sesión no se pudieron descargar.

Con el protocolo BLE delante hay que contestar:

1. Tipo de anuncio: ADV_IND, ADV_NONCONN_IND o ADV_SCAN_IND; normal o
   extendido; PHY 1M o Coded.
2. ¿El dato va en el anuncio o en la respuesta al escaneo?
3. Estructuras del anuncio, su orden y si son fijas (Flags, Manufacturer
   Specific Data con su Company ID, Service Data, nombre).
4. ¿Hay de 1 a 4 bytes constantes en una posición fija? El filtro del FMC650
   lo necesita.
5. Longitud total: ¿≤ 31 bytes y constante?
6. Identificador del sensor: ¿MAC fija o cambiante? ¿Hay un ID dentro de los
   datos?
7. Intervalo de anuncio en marcha, parado y en alarma. ¿Deja de anunciar en
   reposo?
8. ¿Cifrado, suma de control, contador de secuencia?
9. Campos y escalas: presión (unidad, resolución, absoluta o relativa),
   temperatura, batería, bits de estado, orden de bytes.
10. Potencia y alcance de los sensores de válvula y de banda. ¿Hay repetidor
    BLE para pesados?
11. Revisión del documento y modelos que cubre.

## 5. Prueba de banco (cuando haya sensores)

Medio día. FMC650 con 03.01.01.rev.23 o posterior y módulo BLE ≥ 0.1.5;
Codec 8 Extended; Beacon List en modo Advanced, detección «All», una regla con
la firma del fabricante, identificador = MAC, datos adicionales = el anuncio
completo; registro periódico cada 30 s con prioridad alta. Con 6 y luego 12
sensores.

Criterios: aparecen todos; el dato cambia al variar la presión; qué pasa al
acercarse a 25; qué pasa con el vehículo de al lado. El receptor de la Fase 1
ya guarda el AVL 548 en crudo, así que la prueba se puede hacer antes de tener
el decodificador.

## 6. Reglas

- Ningún dato TPMS simulado sirve como prueba de compatibilidad.
- La asignación sensor ↔ posición vive en TyreControl, no en el sensor.
- El servidor filtra por la lista de sensores del vehículo (los vecinos
  también anuncian).
- La ausencia de lecturas no es por sí sola un «sensor perdido»: se cruza con
  el estado de conexión del equipo.
