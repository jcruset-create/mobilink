# Protocolo TCP de Teltonika en el receptor

Fuente: <https://wiki.teltonika-gps.com/view/Codec> y
<https://wiki.teltonika-gps.com/view/Teltonika_Data_Sending_Protocols>.
Implementación: `server/telematica/protocolo/`.

Estado: **probado con los ejemplos oficiales y con el simulador. Sin validar
con un FMC650 real.**

## 1. Saludo

| Sentido | Bytes |
|---|---|
| Equipo → servidor | 2 bytes de longitud (`000F`) + 15 dígitos ASCII del IMEI |
| Servidor → equipo | `01` aceptado · `00` rechazado |

El receptor contesta `01` solo si el IMEI está en `tel_dispositivos` con
estado `autorizado`. `alta`, `bloqueado`, `baja` o desconocido reciben `00`, se
anotan en `tel_conexiones` y se cierra la conexión. Un IMEI con longitud
distinta de 15 o con caracteres que no son dígitos cierra la conexión sin
consultar la base. El receptor no comprueba el dígito de control (Luhn):
manda la lista de equipos autorizados. La comprobación existe
(`imeiTieneControlValido`) para usarla al dar de alta un equipo y detectar un
IMEI mal tecleado.

**El IMEI no es una credencial**: ver `SEGURIDAD.md`.

## 2. Paquete AVL

```
00000000  LLLLLLLL  CC  N1  [registros…]  N2  0000CRCC
preámbulo longitud  códec               nº    CRC-16/IBM
```

| Campo | Tamaño | Notas |
|---|---|---|
| Preámbulo | 4 | Ceros. Otro valor: cierre con `protocolo_preambulo` |
| Longitud de datos | 4 | De códec a N2. Por encima de `TEL_MAX_DATOS_PAQUETE` (8192 por defecto): cierre |
| Códec | 1 | `08` Codec 8, `8E` Codec 8 Extended |
| N1 / N2 | 1 | Número de registros; tienen que coincidir |
| CRC | 4 | CRC-16/IBM (polinomio 0xA001 reflejado, inicio 0) sobre los datos, en los 2 bytes bajos |

El tamaño máximo documentado de un paquete AVL es 1280 bytes (512 en la
familia FMx640). El límite de 8192 deja margen sin abrir la puerta a
paquetes enormes.

### Registro

| Campo | Bytes | Interpretación |
|---|---|---|
| Hora | 8 | ms desde 1970, UTC, hora del equipo |
| Prioridad | 1 | 0 baja, 1 alta, 2 pánico |
| Longitud, latitud | 4 + 4 | Con signo, × 10⁻⁷ grados |
| Altitud | 2 | Con signo, metros |
| Rumbo | 2 | Grados |
| Satélites | 1 | |
| Velocidad | 2 | km/h (0 si la posición no es válida) |
| Evento | 1 (8) / 2 (8E) | AVL que provocó el registro; 0 si es periódico |
| Total de E/S | 1 / 2 | Si no cuadra con la suma se guarda un aviso, no se rechaza |
| E/S de 1, 2, 4 y 8 bytes | identificadores de 1 B (8) o 2 B (8E) | Se guardan **sin signo y sin multiplicador**, agrupados por tamaño |
| E/S variables (solo 8E) | 2 de id + 2 de longitud + datos | En hexadecimal |

Los enteros de 8 bytes que no caben en un número seguro de JavaScript se
guardan como texto decimal.

## 3. Respuesta

**4 bytes con el número de registros**, solo después del COMMIT.

| Caso | Respuesta | Qué se guarda | La conexión |
|---|---|---|---|
| Paquete correcto | Nº de registros, **también los repetidos** | Registros nuevos, paquete, estado | Sigue |
| CRC incorrecto | `00000000` | Muestra en `tel_paquetes` (`crc_invalido`, limitado por minuto) | Sigue; se cierra al tercero seguido |
| Códec 12–15 u otro | Nada (no tienen ACK) | El paquete entero (`otro_codec`, `no_aplica`) | Sigue |
| CRC correcto pero ilegible | Nada | Muestra (`malformado`) | Se cierra |
| La base falla | Nada | Nada | Se cierra (`bd_error`) |
| Latido (`FF`) | Nada | Nada | Sigue |

Que el paquete ilegible con CRC correcto no se confirme es una decisión
abierta: ver `DECISIONES_TECNICAS.md` §6.

## 4. Repetidos y fuera de orden

- El equipo reenvía lo que no se confirmó. Cada registro se identifica por
  `(dispositivo, hora del equipo, huella)`, donde la huella son los 16 primeros
  bytes del SHA-256 del registro tal y como llegó. Un repetido se ignora con
  `ON CONFLICT DO NOTHING`, también si cae en otra partición, porque la hora
  forma parte de la clave de partición.
- Los registros fuera de orden se guardan igual. `tel_estado_actual` solo
  avanza: un registro más antiguo que el último no lo pisa.
- Hora imposible (posterior al año 2200): se guarda en 1970 con el aviso
  `hora_fuera_de_rango=<ms>`, para no perderlo. Hora más de 24 h en el futuro:
  se guarda pero no actualiza el estado.
- Limitación conocida: el mismo registro enviado en Codec 8 y luego en 8E da
  huellas distintas (bytes distintos). Solo pasaría si se cambia el códec con
  registros pendientes en el equipo.

## 5. Varias conexiones del mismo equipo

Si llega una conexión nueva de un IMEI que ya está conectado en la misma
instancia, la anterior se cierra con motivo `sustituida`. Lo normal es que la
antigua estuviera muerta sin saberlo (cambio de celda). Si se repite mucho
puede ser una suplantación: se ve en el diagnóstico.

## 6. Tiempos y límites

Todos configurables (`DESPLIEGUE.md`):

| Límite | Por defecto | Al superarlo |
|---|---|---|
| Espera del saludo | 15 s | Cierre `sin_saludo` |
| Inactividad | 30 min | Cierre `inactividad` |
| Conexiones totales | 2000 | Se rechaza la nueva |
| Conexiones por IP | 500 | Cierre `limite_por_ip` |
| Saludos por IP y minuto | 600 | Cierre `demasiados_saludos` |
| Bytes por conexión y minuto | 2 MiB | Se **pausa** la lectura, no se corta |

Los límites por IP son altos a propósito: las SIM M2M salen por la NAT del
operador y muchos equipos comparten IP.

## 7. Lo que no está implementado

- Codec 12 de salida (comandos): excluido de la Fase 1.
- Codec 16, UDP: no se usan.
- Decodificación de Codec 12–15 entrantes (datos serie): fase posterior.
