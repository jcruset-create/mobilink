# Fase 0.1: revisión técnica

Fecha: 6 de diciembre de 2026. Prevalece sobre `FASE_0_AUDITORIA.md` donde
discrepan.

Tres niveles de certeza, en todo el documento:

- **Documentado**: lo dice el fabricante en su documentación, leída en esta
  revisión (se cita la página).
- **Probado con simulador**: lo hemos ejecutado contra nuestro receptor con un
  equipo simulado. Prueba nuestro software, no el FMC650.
- **Validado con hardware**: comprobado con un FMC650 real. **Hoy no hay nada
  en este nivel.**

Cuando un dato sale de un extracto de buscador y no de la página del
fabricante, se marca **[buscador]**: hay que confirmarlo antes de decidir nada
con él.

## 0. Qué cambia respecto a la Fase 0

| La Fase 0 decía | Ahora | Apartado |
|---|---|---|
| FMS no da el odómetro del vehículo | **No descartado.** La distancia total por FMS se publica como AVL 192 «Odometer» (grupo Tacógrafo) con AVL 48 = 4 (origen FMS). Hay que activar el parámetro 71093. Falta probarlo en un autobús | 1 |
| AVL 67 en voltios | Llega en **milivoltios**, igual que el 66 | 1.4 |
| Bluetooth limitado a 4 conexiones: no sirve para 6 o más ruedas | El 4 son ranuras de sensor por Advertising, no conexiones. La lista de balizas en modo Advanced admite **hasta 25 por registro**. Pendiente de validar con los sensores reales | 2 |
| La mayor flota de autobuses reúne 725 vehículos | La mayor empresa tiene 725 vehículos, de los que **671** son autobuses y autocares | 6 |
| 808 vehículos activos (suma de la tabla) | **826** activos: faltaban 18 sin tipo | 6 |
| Todas las tablas de telemática particionadas | Solo `tel_registros` y `tel_paquetes` | 6 |
| Unos 20 MB al mes por vehículo | Medido: **26 MB** (perfil básico) y **58 MB** (perfil FMS) por vehículo y mes, más 6 y 10 MB de paquetes brutos | 7 |
| Posiciones resumidas durante 5 años | No aprobado. Propuesta de retención por tipo de dato | 8 |
| 146 tablas sin RLS | Hoy son **199** de 543. No se tocan en esta fase | 6 |

## 1. Odómetro real del vehículo

Para neumáticos, el dato que importa es el kilometraje real del vehículo. Se
distinguen cuatro clases y no se mezclan:

| Clase | Qué es | Sirve para el km de neumáticos |
|---|---|---|
| **(a) Real** | El odómetro del vehículo: lo que marca el cuadro | Sí, es el objetivo |
| **(b) Acumulado del equipo** | Distancia que suma el FMC650 desde su instalación (o desde un `odoset`) | Como respaldo, declarándolo |
| **(c) Trayecto** | Distancia de un viaje o entre registros | No |
| **(d) GPS** | Distancia calculada entre posiciones | Como contraste |

### 1.1 Los identificadores de distancia del FMC650

| AVL | Nombre oficial | Bytes | Tipo | Unidad | Clase | De qué depende |
|---|---|---|---|---|---|---|
| 192 | Odometer | 4 | sin signo | m | (a) | Grupo Tacógrafo. Se rellena desde el tacógrafo (K-Line o CAN) o desde FMS si se activa la prioridad FMS (71093 = 1) |
| 48 | Tacho Data Source | 1 | sin signo | — | — | Dice de dónde viene el 192. **4 = FMS** |
| 216 | Total Odometer | 4 | sin signo | m | (b) | Parámetro 117 «Odometer Source» (0 GPS, 1 LVCAN, 2 FMS, 3 KLINE). **Qué hace con 2 o 3 no está documentado** |
| 199 | Trip Odometer | 4 | sin signo | m | (c) | Modo de viaje configurado |
| 36 | Total Mileage | 4 | sin signo | m | (a) | Solo con adaptador LV-CAN200, ALL-CAN300 o ECAN02, y según el modelo de vehículo |
| 16 | Total Mileage (Counted) | 4 | sin signo | m | (b) | Lo cuenta el adaptador |

Fuente: <https://wiki.teltonika-gps.com/view/FMC650_Teltonika_Data_Sending_Parameters_ID>,
<https://wiki.teltonika-gps.com/view/FMC650_Parameter_list>,
<https://wiki.teltonika-gps.com/view/FMC650_CAN_%5C_Tachograph>.

### 1.2 Por qué el FMS no está descartado

La página de Manual CAN IO del FMC650 dice «The FMS interface exposes no
vehicle-odometer IO». Es cierto solo para el grupo «FMS elements». En otras
tres páginas del mismo equipo, la distancia total del vehículo que llega por
FMS se publica en el grupo Tacógrafo como **AVL 192**, con **AVL 48 = 4** como
marca de origen FMS. Es una contradicción de la documentación, no una
limitación demostrada del equipo.

Condiciones documentadas para que llegue:

- Parámetro **71093** (prioridad FMS en «Vehicle Data Priority») a 1. **De
  fábrica es 0**: con la configuración de fábrica no llega nada.
- Parámetro **232** («Include Tachograph data into regular record») a 1.
- Elementos 192 y 48 activados.

No documentado, y por eso hay que probarlo en vehículo:

- Que funcione en un autobús **sin tacógrafo**.
- Que el dato salga de la PGN 65217 del FMS.

### 1.3 Otras vías

| Vía | Dato | Clase | Estado |
|---|---|---|---|
| Manual CAN IO sobre la PGN 65217 (0xFEC1) con el filtro `FFFEC1FF` | Bytes crudos, ×5 m | (a) | La función está documentada: es un filtro de **recepción** de hasta 70 elementos, no transmite. El orden de bytes no está documentado. Contraste independiente del 192 |
| K-Line del tacógrafo (parámetro 71090 = 1) | 192 con 48 = 1 | (a) | Solo vehículos con tacógrafo y K-Line cableada |
| Adaptador LV-CAN200 / ALL-CAN300, mejor con ECAN02 (sin contacto) | 36 | (a) | Depende del modelo. En el Excel oficial de vehículos soportados, Scania no da kilometraje de cuadro (0 de 5 modelos) |
| Odómetro GNSS calibrado con `odoset` | 216 con 117 = 0 | (b)+(d) | Siempre disponible. Deriva. **La unidad de `odoset` es contradictoria** en la documentación (m o km): comprobar en banco |

Sobre la PGN 65217: periodo de 1000 ms, resolución 5 m/bit, SPN 917
**[buscador]** (no se pudo abrir el estándar FMS). La PGN 65248 no aparece en
el estándar FMS.

### 1.4 Unidades de 66, 67, 68, 216 y 199

| AVL | Nombre | Bytes | Tipo | Llega en | Multiplicador | Se entrega en |
|---|---|---|---|---|---|---|
| 66 | External Voltage | 2 | sin signo | mV | 0,001 | V |
| 67 | Battery Voltage | 2 | sin signo | **mV** | 0,001 | V |
| 68 | Battery Current | 2 | sin signo | mA | — | mA |
| 216 | Total Odometer | 4 | sin signo | m | — | km (÷1000) |
| 199 | Trip Odometer | 4 | sin signo | m | — | km (÷1000) |

La Fase 0 decía que el 67 llega en voltios. Era un error: la tabla oficial da
rango 0–30000 y multiplicador 0,001, igual que el 66. Corregido en
`server/telematica/catalogo/catalogo.ts`, con prueba.

### 1.5 Conclusión y propuesta

- Kilometraje real candidato: **192 junto con 48**. Contraste: Manual CAN sobre
  la PGN 65217.
- El 216 se trata como **acumulado del equipo** hasta que Teltonika aclare el
  parámetro 117. No se promueve a kilometraje real.
- Nada de esto modifica `tc_vehiculos.km_actual`: se observa y se compara en
  paralelo (`KILOMETRAJE_PARALELO.md`).

Prueba que resuelve las dudas sin esperar al soporte (etapa B del piloto,
`PLAN_PILOTO.md`): en un autobús, `scanfms` con el motor en marcha; activar
71093 = 1, 232 = 1 y los elementos 192, 48, 216 y 199; un elemento Manual CAN
sobre `FFFEC1FF`; `odoset` con la lectura del cuadro; unos 20 km; comparar
cuadro, 192, Manual CAN × 5 m y 216 con 117 = 0 y luego con 117 = 2. Repetir
tras un ciclo de contacto y un corte de alimentación.

## 2. Bluetooth y TPMS

### 2.1 Tres cosas distintas

| Mecanismo | Qué es | Límite documentado |
|---|---|---|
| Conexión BLE activa (GATT) | El equipo se conecta al sensor y lee sus servicios | **No hay cliente GATT documentado** para sensores en el FMC650 |
| Sensor BLE por Advertising (modo «Advanced») | El equipo escucha los anuncios de una MAC configurada y vuelca campos a AVL fijos | **4 ranuras** (AVL 701–744). Cada ranura: una MAC y hasta 10 reglas |
| Lista de balizas (Beacon List) en modo Advanced | Captura anuncios que cumplan una firma de hasta 4 bytes y los envía en el AVL 548 | **Hasta 25 balizas por registro**, AVL 548 de longitud variable (máx. 1024 B). El ejemplo oficial lleva los 31 bytes del anuncio |

El «límite de 4 conexiones» de la Fase 0 eran las 4 ranuras de sensor. El
propio configurador las agrupa bajo «BLE connectionless functionalities».

Fuentes: <https://wiki.teltonika-gps.com/view/FMC650_Bluetooth_4.0_settings>,
<https://wiki.teltonika-gps.com/view/FMC650_Beacon_List>.

### 2.2 ¿Cuántos sensores caben?

| Escenario | Clasificación |
|---|---|
| Hasta 4 con el modo sensor (o el preset «BLE TPMS») | Documentado |
| 6 o más con el modo sensor | No compatible: solo hay 4 ranuras |
| 6, 10 o 12 con Beacon List (AVL 548) | **Pendiente de validar**: el mecanismo está documentado; falta probarlo con los anuncios de los sensores reales |
| 13 a 25 por la misma vía | Pendiente de validar, con menos margen (1024 B por registro) |
| Más de 25 | No compatible según la documentación |

Riesgos que impiden darlo por bueno:

1. **Sensores no conectables.** Un hilo de la comunidad de Teltonika dice que
   el FMC650 no veía sensores que anuncian como «non-connectable» **[buscador]**
   (<https://community.teltonika.lt/t/fmc650-ble-search-ble-support/5129>). Los
   TPMS suelen anunciar así. Es el riesgo número uno.
2. Escaneo activo o pasivo: si el dato va en el «scan response», no está
   documentado que el equipo lo pida.
3. Anuncios extendidos de BLE 5: toda la documentación trabaja con 31 bytes.
4. Alcance: no documentado; la antena es interna. Un semirremolque pasa de
   12 m con chasis metálico.
5. Vecinos: con filtro por firma se capturan los sensores de los vehículos de
   al lado. El servidor tiene que filtrar por la lista de sensores del vehículo.
6. Posición de rueda: el anuncio no la lleva. La asignación sensor ↔ posición
   vive en TyreControl.
7. Refresco: el registro periódico es una foto cada N segundos.

Versión de Bluetooth: la documentación dice 4.0, 5.0 y 5.2 según la página
(datasheet de 2026: «Blue NRG232, 5.2 + LE»). Para nuestro caso importa poco.
Consumo del BLE y su comportamiento en reposo: no documentados.

### 2.3 Tres arquitecturas para el TPMS

| | A. BLE directo al FMC650 | B. Receptor externo por RS232/RS485 | C. Receptor por CAN |
|---|---|---|---|
| Hardware | Sensores BLE (válvula o banda) | Sensores de 433,92 MHz o BLE + receptor con salida serie (p. ej. ARVOV TDS300 **[buscador]**) | ContiPressureCheck, o receptor J1939 (p. ej. ARVOV TDS200 **[buscador]**) |
| Ruedas | Hasta 25 por registro (pendiente) | Hasta 46 según ARVOV **[buscador]** | Continental: 24 (Fase 0). TDS200: 4 a 18 **[buscador]** |
| Cómo llega a Mobilink | AVL 548 crudo; se decodifica en el servidor | Codec 12/13/14/15 por TCP (ver 3); se decodifica en el servidor | AVL propios de ContiPressureCheck (documentados). TDS200: no hay elementos AVL documentados; habría que usar Manual CAN |
| Protocolo del sensor | Hace falta el de ARVOV | Hace falta el de ARVOV | Continental: lo interpreta el FMC650. TDS200: no documentado |
| Firmware | 03.01.01.rev.23 o posterior; módulo BLE ≥ 0.1.5 | Cualquiera con modo TCP Binary Buffered | ContiPressureCheck con Codec 8 Extended |
| Limitación principal | Que el FMC650 vea anuncios no conectables | Los datos serie **no tienen las garantías de los registros AVL** (apartado 3) | ContiPressureCheck exige **CAN1 en modo Normal**: deja de ser solo escucha (apartado 5) |
| Toca el CAN del vehículo | No | No | Sí, salvo que vaya al bus propio del sistema TPMS |
| Coste | Pendiente de presupuesto. Listado de un sistema BLE de ARVOV para pesados: 230–251 USD, mínimo 20 **[buscador]** | Pendiente de presupuesto | Pendiente de presupuesto (Continental) |
| Consumo | No documentado | El del receptor; RS485 se apaga en reposo | El de la centralita TPMS |
| Pruebas | Banco de medio día con 6 y 12 sensores (`INTEGRACION_TPMS.md`) | Banco con el receptor y su protocolo | Banco y autobús, con analizador CAN |

**ARVOV no se descarta.** Faltan los tres documentos que se iban a
proporcionar: *Truck Bluetooth TPMS Communication Protocol*, *Valve Sensor
Specification* y *Bandage Sensor Specification*. Sin ellos no se puede decidir
entre A y B. Según el buscador, la página de soporte de ARVOV
(<https://arvov.com/support/>) ofrece como PDF públicos el «Truck Bluetooth TPMS
Protocol» y el «Truck TPMS RS232 & RS485 Protocol»; esta sesión no pudo
descargarlos (dominio bloqueado). Las preguntas que hay que contestar con
ellos están en `INTEGRACION_TPMS.md` y en `CONSULTAS_FABRICANTES.md`.

## 3. Puertos serie RS232 y RS485

| Aspecto | Lo documentado |
|---|---|
| Puertos | COM1 (parámetros 151/152), COM2 (173/174), RS485 (160/161) |
| Modos que envían al servidor | TCP/UDP Ascii, Binary, Ascii Buffered, Binary Buffered |
| Códec | 12 por defecto; 13 con hora; 14 con IMEI; 15 con los dos; 17 en Ascii Buffered (con posición) |
| Delimitación | 30 ms de silencio (binario) o CR LF (ASCII) |
| Puerto de origen | **No hay campo de puerto.** Un «CMD ID» configurable puede usarse como tal |
| Longitud | Búfer «512» sin unidad. Tramas mayores: no documentado |
| Confirmación | **Ninguna para los datos serie.** Codec 13, 15 y 17 no tienen ACK ni reenvío |
| Sin cobertura | Sin «Buffered» se pierde. Con «Buffered» se guarda y se envía después de los registros AVL |
| Persistencia del búfer | **No documentada**: ni si sobrevive a un reinicio ni qué se descarta al llenarse |
| Reposo | RS485 se apaga en Sleep y Deep Sleep. RS232: no documentado |
| AVL 10611/10612 «RS232_COMxData to IO» | Existen en la tabla (200 B, hex). **Cómo se activan no está documentado** |

Fuente: <https://wiki.teltonika-gps.com/view/FMC650_RS-232_and_RS-485>,
<https://wiki.teltonika-gps.com/view/Codec>. El ejemplo de nACK de Codec 14 de
la wiki tiene el CRC mal calculado.

**Conclusión: los datos serie NO tienen las garantías de almacenamiento de los
registros AVL.** Los registros AVL se guardan en memoria interna o SD, se
borran solo tras el ACK del servidor y se reenvían. Los datos serie son de
mejor esfuerzo: la plataforma tiene que detectar huecos y no dar un sensor por
perdido solo porque falten tramas. Si Teltonika explica cómo activar 10611 y
10612, esa sería la vía con garantías.

El receptor de la Fase 1 ya guarda los paquetes de Codec 12 a 15 sin
interpretarlos (resultado `otro_codec`) y sin confirmarlos, porque esos códecs
no tienen ACK. Su decodificación es de una fase posterior.

## 4. EBS y TrailerCAN

Fase independiente: no bloquea nada. Detalle en `INTEGRACION_EBS.md`.

- TrailerCAN (firmware 03.01.01.rev.15 o posterior) publica datos del
  semirremolque (AVL 13651–14132), pero **ningún odómetro**. El único dato de
  movimiento es la velocidad de rueda (13652).
- El único «EBS Odometer» con AVL publicado es el **13412**, que llega por
  RS-232 desde un termógrafo Apache, solo en frigoríficos que lo lleven. La
  tabla oficial le da unidad «km/h»: es una errata, y la unidad real no está
  documentada.
- Las tres formas de conexión que describe Teltonika (por la tractora, directa
  al modulador EBS, por la toma ISO 7638) están «in progress» o sin esquemas
  publicados.
- **Duda eléctrica abierta:** el CAN del FMC650 es de alta velocidad
  convencional (ISO 11898, niveles de 5 V). La línea ISO 7638 pines 6/7 usa la
  capa física de ISO 11992-1, referida a la tensión de a bordo (24 V). La wiki
  dice que se «pueden conectar» sin explicar cómo se salva la diferencia.

**No se recomienda ninguna conexión física** que pueda alterar el sistema de
frenado sin documentación específica del fabricante del EBS y de Teltonika.
Vía sin riesgo para empezar: el odómetro GNSS del propio equipo en el
semirremolque (216 con `odoset`), contrastado con la lectura manual del
odómetro del EBS en cada inspección.

## 5. Seguridad del CAN

### 5.1 Lo documentado

| Aspecto | Dato |
|---|---|
| Velocidad | 205 (CAN1) y 207 (CAN2), de fábrica 250 kbps |
| Modo | 206 (CAN1) y 208 (CAN2): 0 Silent (fábrica) o 1 Normal |
| Qué hace Silent | **No documentado** (si hace ACK, si emite tramas de error) |
| CAN2 | En las capturas oficiales del configurador **no tiene selector de modo** |
| Terminación de 120 Ω | **Activada de fábrica** en CAN1 y CAN2; se cambia por configurador |
| Funciones que transmiten | Manual CAN Requests y Commands, DM1/DM2, TachoCAN/descarga DDD, el comando `tachocheck` |
| ContiPressureCheck | Exige CAN1 en **Normal** |

Fuente: <https://wiki.teltonika-gps.com/view/FMC650_CAN_%5C_Tachograph>,
<https://wiki.teltonika-gps.com/view/FMC650Manual_CAN_Requests>,
<https://wiki.teltonika-gps.com/view/FMC650Manual_CAN_Commands>.

Nada de esto permite afirmar «el equipo no transmite» sin medirlo.

### 5.2 Perfiles seguros

Común a todos: Manual CAN Requests con todos los periodos a 0; ningún Manual
CAN Command y «Run On Startup» desactivado; DM1/DM2 sin fuente; sin TachoSync,
TachoCAN ni descarga DDD; velocidad fijada a mano; terminación según la
medida del bus; **nada conectado a CAN2** mientras no se confirme que su modo
Silent tiene efecto; configurar y comprobar en banco antes del vehículo;
conectar y desconectar sin contacto; no usar `tachocheck` en vehículo.

| Perfil | Conexión | CAN1 | Notas |
|---|---|---|---|
| 1. Autobús con FMS | Toma FMS → CAN1, preferible con ECAN02 | Silent | Si la pasarela FMS no recibe ACK de nadie puede quedar en error pasivo y registrar avería: comprobarlo con analizador. Si pasa, ECAN02 o aceptar Normal, que ya no es solo escucha |
| 2. Autobús sin FMS | **Ninguna** al CAN | — | El único «solo escucha» garantizado. Kilometraje clase (b)+(d) |
| 3. Con ContiPressureCheck | Al bus propio del sistema TPMS, nunca al de tracción | Normal (exigido) | Probar primero en Silent. Si hace falta Normal, capturar lo que emite y archivarlo |
| 4. Semirremolque (TrailerCAN) | ECAN02 o cable OEM del fabricante, cuando exista | Silent como objetivo (la captura oficial lo muestra en Normal) | No se conecta hasta tener la documentación del apartado 4 |

**No se habilita ninguna función de escritura sobre el CAN del vehículo ni del
EBS.** El receptor de Mobilink no envía comandos al equipo (no implementa
Codec 12 de salida).

### 5.3 Comprobación con analizador

Material: analizador con modo de solo escucha real y contador de errores,
osciloscopio de dos canales, multímetro, resistencias de 120 Ω y un segundo
nodo que simule el vehículo.

1. **Banco, sin vehículo.** Anotar firmware y `can_info`. Medir la resistencia
   entre CAN-H y CAN-L, sin alimentar, alimentado y en reposo profundo.
2. **¿Emite?** Bus de dos nodos (FMC650 y analizador). Diez minutos cubriendo
   arranque, contacto, más de 14 s (DM1/DM2), reposo, reinicio, `scanfms`.
   Esperado: cero tramas y cero errores. Repetir con la velocidad mal puesta.
3. **¿Hace ACK?** Bus con solo el simulador y el FMC650. Si el simulador
   transmite sin errores, el FMC650 está haciendo ACK y no es solo escucha.
   Repetir en CAN2 y, como referencia, con CAN1 en Normal.
4. **Capturas.** Buscar direcciones de origen nuevas, peticiones J1939
   (`xxEAxxxx`), Address Claimed (`xxEExxxx`), transporte, DM2/DM3/DM11, tramas
   de 11 bits nuevas y tráfico de diagnóstico hacia el tacógrafo.
5. **Vehículo.** Línea base de 5 minutos sin el equipo; conectar sin contacto;
   ciclo completo; comparar direcciones, errores y carga; comprobar que no
   aparecen averías. Archivar capturas, `can_info`, firmware y configuración
   por tipo de vehículo, y repetir tras cada actualización de firmware.

## 6. Discrepancias resueltas

Consultas de **solo lectura** a producción el 6 de diciembre de 2026
(`scripts/consulta-prod.sh`). No se ha modificado ningún dato.

### 6.1 Vehículos

826 activos (917 contando los dados de baja):

| Tipo | Activos |
|---|---|
| Autobús | 546 |
| Autocar | 120 |
| Autocar 2x4x4 | 5 |
| Semirremolque | 87 |
| Furgoneta | 28 |
| Turismo | 15 |
| Tractora 2x4 | 4 |
| Tractora 2x2x4 | 1 |
| Camión de 3 ejes | 1 |
| Camión de 2 ejes | 1 |
| **Sin tipo** | **18** |
| **Total** | **826** |

La Fase 0 sumaba 808 porque su tabla no mostraba los 18 vehículos sin tipo.

### 6.2 Telemática

78 vehículos reciben kilometraje de telemática: 68 con origen `telematica`
(Movertis) y 10 con `webfleet`. De esos 78, **56** son autobuses (38) o
autocares (18); uno más es «autocar 2x4x4». La Fase 0 daba 78 en un sitio y 56
en otro: las dos cifras eran ciertas, con distinto filtro.

### 6.3 La empresa más grande

Tiene **725 vehículos**: 671 autobuses y autocares y 54 de otros tipos. No son
725 autobuses. Solo 4 de las 11 empresas activas tienen vehículos; la segunda
tiene 85 de los 87 semirremolques.

### 6.4 Tablas

- 543 tablas en `public`; **199 sin RLS** hoy. El documento
  `docs/FASE0_tablas_sin_rls.md` contaba 146 el 26 de septiembre de 2026: han
  aparecido más desde entonces. **No se tocan en esta fase**; el riesgo y la
  propuesta independiente están en `SEGURIDAD.md`.
- No existe ninguna tabla, función ni rol con prefijo `tel_` en producción:
  el espacio de nombres está libre.
- Se particionan solo `tel_registros` y `tel_paquetes`. En la Fase 4 se añadirá
  `tel_tpms_lecturas` si el volumen lo pide.
- Producción tiene PostgreSQL 17.6 y `pg_cron` 1.6.4; no tiene `pg_partman`.

## 7. Almacenamiento medido

### 7.1 Método

PostgreSQL 16 local, con las tablas reales de la Fase 1. 45.000 registros =
un vehículo durante un mes, registrando cada 30 s durante 12 h al día, en
paquetes de 10 registros. Dos perfiles de E/S: **básico** (14 elementos:
contacto, movimiento, tensiones, odómetros, cobertura…) y **FMS** (40
elementos: el básico más los del bus FMS). Tamaños con `pg_total_relation_size`
tras `VACUUM`.

### 7.2 Resultado por vehículo y mes

| | Perfil básico | Perfil FMS |
|---|---|---|
| `tel_registros`, datos | 23,1 MB | 52,7 MB |
| `tel_registros`, índices | 2,7 MB | 4,8 MB |
| Por registro | ≈ 574 B (`io` medio 361 B) | ≈ 1.277 B (`io` medio 917 B) |
| `tel_paquetes` (bruto + índices) | 6,2 MB | 9,9 MB |
| **Total** | **≈ 32 MB** | **≈ 67 MB** |

**No incluye** el WAL, las copias de seguridad ni el espacio que deja el
`autovacuum`: no se han medido. La estimación de 20 MB de la Fase 0 se queda
corta incluso para el perfil básico.

### 7.3 Proyección (no medida)

Multiplicando lo anterior, sin WAL ni copias:

| Vehículos | Básico, al mes | FMS, al mes | Básico, al año | FMS, al año |
|---|---|---|---|---|
| 50 | 1,6 GB | 3,4 GB | 19 GB | 40 GB |
| 200 | 6,4 GB | 13,5 GB | 77 GB | 162 GB |
| 826 | 26 GB | 56 GB | 317 GB | 668 GB |

Hoy la base entera ocupa 626 MB. Conclusiones:

- Guardar el paquete bruto **y** el registro decodificado duplica la
  información. El bruto solo hace falta para reprocesar y auditar: se propone
  conservarlo **30 a 90 días**.
- El registro completo cada 30 s no hace falta mucho tiempo para neumáticos y
  mantenimiento; lo que dura es el kilometraje. Ver el apartado 8.
- Las particiones mensuales permiten borrar un mes entero sin coste
  (`drop table` de la partición), que es la razón de particionar.

## 8. Protección de datos y retención

**Nada de lo que sigue está aprobado.** Es una propuesta para decidir con
quien lleve la protección de datos en Mobilink. No se citan plazos legales:
hay que consultarlos.

### 8.1 Qué hace falta de verdad

El objetivo es neumáticos, kilometraje y mantenimiento. Para eso hace falta:

| Dato | Para qué | ¿Hace falta la posición? |
|---|---|---|
| Kilometraje diario por vehículo | Desgaste, planes de mantenimiento | No |
| Horas de motor, contacto | Mantenimiento | No |
| Presiones y temperaturas | Neumáticos | No |
| Velocidad y aceleraciones agregadas | Desgaste | No, basta el agregado |
| Posición | Diagnóstico de la instalación, contraste del km por GPS, «dónde está» | Sí, pero poco tiempo |

### 8.2 Propuesta

| Dato | Retención propuesta | Configurable por cliente |
|---|---|---|
| Paquete bruto (`tel_paquetes.bruto`) | 30–90 días | No (técnico) |
| Registro completo con posición (`tel_registros`) | 3–12 meses | Sí, dentro de un máximo |
| Kilometraje diario y lecturas de odómetro | Mientras exista el vehículo | No: es el dato del negocio |
| Agregados sin posición (km, horas, eventos) | Mientras exista el vehículo | — |
| Conexiones (`tel_conexiones`, con IP) | 90 días | No |

- **Minimización:** el perfil del equipo solo activa los elementos que se usan.
  No se activan identificadores de conductor (tacógrafo, tarjeta, nombre:
  AVL 10518–10521 y similares) mientras no haya una finalidad aprobada.
- **Conductores:** la posición de un autobús en horario de servicio puede
  identificar al conductor. Hay que decidir si se informa a los conductores,
  quién es responsable y quién encargado del tratamiento (Mobilink trata los
  datos por cuenta de la empresa cliente), y documentarlo en el contrato.
- **Permisos:** hoy nadie lee telemática desde el navegador; RLS cerrado en
  todas las tablas `tel_*`. Cuando llegue el panel, la posición solo la ve
  quien la necesite, por empresa.
- **Eliminación:** por particiones vencidas. Al dar de baja un cliente,
  borrado o anonimización de sus registros (quitar `dispositivo_id` o
  redondear la posición) según lo que se decida.
- **Kilometraje separado de posiciones:** el kilometraje se conserva en tablas
  propias (Fase 3) precisamente para poder borrar las posiciones sin perderlo.

Nada de esto se implementa en la Fase 1: el borrado de particiones vencidas
llegará con la decisión de retención. Hasta entonces, en staging y en el
piloto solo hay datos de equipos de prueba.

## 9. Preguntas abiertas

Redactadas, sin enviar, en `CONSULTAS_FABRICANTES.md`. Lo que queda pendiente
de nuestro lado, en `PENDIENTES.md`.
