# Configuración de un FMC650 para Mobilink

Con **Teltonika Configurator**, por cable USB, en banco, antes de ir al
vehículo. Mobilink no envía configuración al equipo: ni por SMS, ni por FOTA,
ni por Codec 12.

Estado: **sin validar con un equipo real.** Los identificadores de parámetro
salen de la lista oficial
(<https://wiki.teltonika-gps.com/view/FMC650_Parameter_list>, que remite a la
de la familia FMC640) y de la revisión técnica. Los valores marcados
**propuesta** se ajustarán en la etapa A del piloto.

## 1. Antes de empezar

- Firmware **03.01.01.rev.23** o posterior (el último publicado a 6 de
  diciembre de 2026). TLS exige al menos 03.01.00.Rev.09; TrailerCAN,
  03.01.01.rev.15.
- Anotar IMEI, número de serie, firmware y operador de la SIM.
- El IMEI dado de alta en Mobilink (`tel_dispositivos`) y **autorizado**; si no,
  el receptor contestará `00`.
- Guardar la configuración final como fichero `.cfg` con el nombre del
  perfil y la fecha. Es la referencia para todos los equipos del mismo perfil.

## 2. Comunicación con Mobilink

| Ajuste en el configurador | Parámetro | Valor |
|---|---|---|
| APN de la SIM 1 | 2001 | El del operador |
| Usuario y contraseña del APN | 2002, 2003 | Los del operador, si los pide |
| Dominio del servidor 1 | 2004 | `<DOMINIO_DEL_RECEPTOR>` — **pendiente**: el subdominio definitivo no está decidido. En pruebas, la dirección que dé el proveedor |
| Puerto del servidor 1 | 2005 | `<PUERTO>` (el receptor usa 5027 por defecto; valor de prueba) |
| Protocolo del servidor 1 | 2006 | TCP |
| Cifrado del servidor 1 | 2020 | 0 (ninguno) hasta validar TLS. Con TLS: 1 y cargar `root.pem` en la pestaña Security |
| Servidor 2 | 2007–2009 | Vacío en el piloto |
| Protocolo de datos | 113 | **1 – Codec 8 Extended** (lo exigen los identificadores de más de 255 y los datos variables) |
| Open Link Timeout | 1000 | **Propuesta: 300 s.** Cuánto tiempo deja el equipo la conexión abierta después de enviar |
| Response Timeout | 1001 | 30 s (fábrica) |
| Ping mode | 1007 | **Propuesta: 2 (0xFF)**. El receptor entiende el `0xFF` como latido. Con 1 (Codec 12 vacío) el receptor guardaría cada latido como paquete |
| Ping timeout | 1003 | **Propuesta**: a probar con el proveedor elegido; en minutos |

## 3. Adquisición de datos

Seis grupos: red propia, itinerancia y desconocida, cada uno con el vehículo
parado y en movimiento. Parámetros de periodo mínimo, periodo de envío y
mínimo de registros guardados:

| Grupo | Periodo mínimo | Periodo de envío | Mínimo de registros |
|---|---|---|---|
| Red propia, parado | 10000 | 10005 | 10004 |
| Red propia, en movimiento | 10050 | 10055 | 10054 |
| Itinerancia, parado | 10100 | 10105 | 10104 |
| Itinerancia, en movimiento | 10150 | 10155 | 10154 |
| Desconocida, parado | 10200 | 10205 | 10204 |
| Desconocida, en movimiento | 10250 | 10255 | 10254 |

**Propuesta inicial**, a ajustar con el consumo de datos real:

- En movimiento: un registro cada 30 s (la medida de almacenamiento de la
  revisión técnica se hizo con este valor), más los que se disparen por
  distancia y ángulo si se activan.
- Parado: un registro cada 15 minutos.
- Envío cada 120 s y desde 1 registro.

Fuente de movimiento (100): contacto o sensor de movimiento, según la
instalación. Ajuste de navegación estática (106): activado.

## 4. Elementos de E/S

### Perfil básico (todos los equipos)

| AVL | Qué es | Por qué |
|---|---|---|
| 239 | Contacto | Horas de uso, estado |
| 240 | Movimiento | Estado |
| 21 | Cobertura móvil | Diagnóstico |
| 200 | Modo de reposo | Diagnóstico |
| 24 | Velocidad | Contraste |
| 66 | Tensión de alimentación | Diagnóstico de la instalación |
| 67, 68 | Batería interna | Diagnóstico |
| 181, 182 | PDOP, HDOP | Calidad de la posición |
| 199 | Odómetro del trayecto | Contraste |
| 216 | Odómetro total del equipo | Kilometraje de respaldo (acumulado del equipo) |

Para el 216 y el 199: prioridad del Total Odometer (50160) y del Trip
Odometer (50150) a 1. Origen del odómetro (117) = **0 (GPS)** hasta que
Teltonika aclare los demás valores. En la instalación, `odoset` con la lectura
del cuadro; **la unidad de `odoset` (m o km) es contradictoria en la
documentación**: comprobarla en banco antes del primer vehículo.

No se activan los identificadores de conductor ni de tarjeta de tacógrafo
(`FASE_0_1_REVISION_TECNICA.md` §8).

### Perfil FMS (autobús con toma FMS), además del básico

| Ajuste | Parámetro | Valor |
|---|---|---|
| Fuente de datos FMS | 210 | 0 – CAN1 |
| Prioridad FMS en «Vehicle Data Priority» | 71093 | 1 (de fábrica 0: sin esto no llega el odómetro) |
| Prioridad K-Line | 71090 | 0, o 2 si hay tacógrafo con K-Line cableada |
| Incluir datos del tacógrafo en el registro normal | 232 | 1 |
| Enviar el último valor bueno | 231 | 1 |
| Elementos 192 (odómetro) y 48 (origen) | — | Activados |
| Contraste: un elemento Manual CAN | — | 29 bits, `FFFEC1FF`, bytes 1–4, CAN1 |

## 5. CAN: perfil seguro

**No se habilita ninguna escritura en el CAN.** En todos los perfiles:

| Ajuste | Parámetro | Valor |
|---|---|---|
| Velocidad del CAN1 | 205 | La del bus del vehículo (250 kbps en FMS), fijada a mano, nunca autodetección |
| Modo del CAN1 | 206 | **0 – Silent** |
| Modo del CAN2 | 208 | 0 – Silent, y **nada conectado a CAN2** |
| Terminación de 120 Ω | — (configurador) | Según la medida del bus: si ya mide 60 Ω, desactivada. **De fábrica viene activada** |
| Manual CAN Requests | — (configurador) | Todos los periodos a 0 |
| Manual CAN Commands | — (configurador) | Ninguno; «Run On Startup» desactivado |
| DM1/DM2 | — (configurador) | Sin fuente |
| TachoCAN, ALLCAN | 71092, 71091 | 0 |
| ContiPressureCheck, TrailerCAN | — (configurador) | Desactivados (fases 4 y EBS) |

Configurar y comprobar en banco con analizador antes de conectar al vehículo
(`FASE_0_1_REVISION_TECNICA.md` §5.3).

## 6. Reposo

Parámetro 102: 0 desactivado, 1 GPS Sleep, 2 Deep Sleep (fábrica), 3 Online
Deep Sleep.

- En Deep Sleep el equipo deja de enviar y RS485 se apaga.
- **Propuesta para el piloto: 1 (GPS Sleep)**, para seguir conectado con el
  vehículo parado y ver el comportamiento real. Se ajustará con el consumo
  medido en la etapa A.

## 7. Seguridad del equipo

En la pestaña Security y en los ajustes de SMS:

- **Usuario y contraseña de SMS.** Obligatorio: sin ellos, cualquiera que sepa
  el número de la SIM puede redirigir el equipo a otro servidor.
- Números autorizados para SMS.
- Palabra clave (keyword) del configurador.
- PIN de la SIM.

Estos valores no se guardan en el repositorio ni en Mobilink en claro.

## 8. TLS (cuando se valide)

1. Generar la CA privada de Mobilink (una por entorno).
2. En el configurador, Security → Certificates → subir la CA como `root.pem`.
3. GPRS → cifrado del servidor 1 (2020) = TLS/DTLS.
4. El receptor, con `TEL_TLS_CERTIFICADO` y `TEL_TLS_CLAVE` firmados por esa CA.

Sin validar: si el equipo rechaza de verdad un certificado de otra CA, qué
versión de TLS usa y qué hace al caducar el certificado
(`PRUEBAS_ACEPTACION.md`, H7).
