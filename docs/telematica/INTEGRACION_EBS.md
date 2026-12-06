# Integración de EBS y TrailerCAN

Estado: **en estudio. Fase independiente: no bloquea el resto.** Nada
desarrollado.

## Regla

**No se realiza ni se recomienda ninguna conexión física que pueda alterar el
sistema de frenado** sin documentación específica del fabricante del EBS y de
Teltonika para ese modelo concreto. **No se habilita ninguna escritura** en el
CAN del vehículo ni del EBS. Las conexiones las hace un taller autorizado.

## 1. Lo que hay

| Vía | Qué da | Estado |
|---|---|---|
| TrailerCAN del FMC650 (AVL 13651–14132) | Datos del remolque leídos desde la tractora: detección de remolque, VIN, velocidad de rueda (13652), presiones, cargas por eje | Documentada desde 03.01.01.rev.15. **Sin odómetro.** Esquemas de conexión «in progress» |
| «EBS Odometer» (AVL 13412) | Odómetro del EBS | Solo a través de un termógrafo Apache por RS-232, en frigoríficos que lo lleven. Unidad publicada «km/h» (errata); la real no está documentada |
| Odómetro interno del EBS (WABCO, Knorr-Bremse, Haldex) | Kilometraje del remolque | Existe y se lee en el propio equipo o en diagnosis de taller. Acceso por telemática: protocolos propietarios no públicos |
| Pasarelas ISO 11992 → telemática de terceros | — | No se han encontrado |

Fuente: <https://wiki.teltonika-gps.com/view/FMC650_TrailerCAN>,
<https://wiki.teltonika-gps.com/view/FMC650_Thermograph>.

## 2. Dudas que impiden conectar

1. **Capa física.** El CAN del FMC650 es ISO 11898 (niveles de 5 V). La línea
   de la toma ISO 7638 (pines 6 y 7) es ISO 11992-1, referida a la tensión de a
   bordo (24 V), punto a punto. Teltonika dice que «se pueden conectar» sin
   explicar cómo.
2. **¿Transmite?** No está documentado que TrailerCAN funcione en modo Silent;
   la captura oficial lo muestra en Normal. Tampoco si pide el VIN.
3. **Conexión directa al modulador** con cable OEM: «being developed» según
   Teltonika.

## 3. Vías sin riesgo para el kilometraje del semirremolque

| # | Vía | Toca el frenado | Estado |
|---|---|---|---|
| 1 | FMC650 en el propio semirremolque, odómetro GNSS (216) con `odoset` | No | Documentada; precisión por probar. Hay que resolver la alimentación |
| 2 | Atribuir al remolque los km de la tractora mientras van enganchados (VIN del remolque por TrailerCAN, leído con ECAN02 sin contacto) | No, si la lectura es sin contacto y en escucha | Pendiente de esquemas y de probar |
| 3 | Baliza BLE en el remolque y equipo en la tractora | No | Requiere hardware; solo atribución |
| 4 | Lectura manual del odómetro del EBS en cada inspección de neumáticos | No | Disponible hoy; sirve de contraste para 1 y 2 |

Recomendación: 1 o 2 según dónde vaya el equipo, con 4 como contraste. Antes,
inventario de marca y generación de EBS (y de termógrafos) de los 87
semirremolques.

## 4. Pruebas (etapa E del piloto)

Solo cuando estén las respuestas de Teltonika y del fabricante del EBS
(`CONSULTAS_FABRICANTES.md`): en banco primero, con analizador CAN, y en el
vehículo con taller autorizado. La etapa F (semirremolque sin EBS) usa solo la
vía 1.
