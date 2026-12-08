# Latencia de una apertura

Desde que el cliente pulsa «Abrir» hasta que ve «Orden enviada correctamente», la orden recorre este camino:

```text
Navegador ──HTTPS──▶ Mobilink (Render) ──HTTPS + firma──▶ pasarela (VPS, Singapur)
                                                            │
                                          VPN de RMS (Hub) ─┘
                                                            ▼
                                                  RUT241 (España, LTE)
```

Cada tramo cuesta viajes de ida y vuelta (RTT). El VPS está en **Singapur** y el router en **España**, unidos por la VPN de RMS (su Hub) y la red móvil del router (LTE).

## Lo medido (7/12/2026)

**Ping VPS → RUT241** por la VPN (`192.168.255.14` → `192.168.255.6`), media de cada una de cuatro series:

| Serie | Media |
|---|---|
| 1 | 487,22 ms |
| 2 | 439,44 ms |
| 3 | 399,56 ms |
| 4 | 354,30 ms |

En resumen: **un viaje de ida y vuelta VPS ↔ router cuesta entre ~350 y ~490 ms**, y varía bastante de una serie a otra (LTE y Hub de RMS).

Desde el VPS también se comprobó, sin `curl -k`, que la API del router contesta con el certificado verificado (HTTP 200), que la autenticación funciona y que `dout1` se activa 2000 ms y vuelve a 0.

## Ping ≠ tiempo de apertura

El ping es **un** viaje de ida y vuelta, sin TLS ni HTTP. Una apertura desde la app hace bastantes más:

| Tramo | Viajes | Con lo medido |
|---|---|---|
| Navegador → Render | 1 (HTTPS ya abierto) | Depende del cliente; en España, ~30–60 ms |
| Render (Frankfurt) → pasarela (Singapur), con la conexión reutilizada | 1 | ~160–200 ms (estimación por distancia; con Cloudflare Tunnel, decenas de ms más) |
| Render → pasarela con conexión nueva (TCP + TLS) | +2 | +~350–400 ms |
| Pasarela → router, **sesión y conexión reutilizadas**: solo la orden | 1 | **~350–490 ms** |
| Pasarela → router, **sesión nueva**: TCP + TLS 1.3 + login + orden | 4 | **~1,4–2,0 s** |

Estimaciones de una apertura completa, sin contar el navegador:

- **en caliente** (alguien ha abierto o probado hace poco): **~0,5–0,7 s**;
- **en frío** (conexiones y sesión caducadas): **~2–3 s**.

Son **estimaciones** hechas con los pings. Los tiempos reales de cada apertura quedan en el registro de operaciones y en el panel; se miden como dice [Medir](#medir). La prueba 9 de [PRUEBAS-LABORATORIO.md](PRUEBAS-LABORATORIO.md) los apunta.

Apunta aquí los valores medidos en laboratorio:

| Medida | Valor |
|---|---|
| `diagnostico latencia` · primera consulta | — |
| `diagnostico latencia` · siguientes: mediana / p95 | — |
| Panel, «Probar conexión» (completo) | — |
| Panel, apertura de la prueba 11 (completo) | — |

## Qué se ha hecho para recortarla

| Medida | Efecto |
|---|---|
| **Sesión del router reutilizada** | El token de `POST /api/login` dura lo que diga el router (~5 min). Se guarda en memoria con 30 s de margen. La mayoría de aperturas se ahorran el login (`tiempos.sesionNueva = false`) |
| **Conexión TLS reutilizada** (`PASARELA_CONEXION_LIBRE_MS`, 4000 ms por defecto) | La orden que sigue al login va por la misma conexión. Se ahorra un saludo TLS completo, 1–2 RTT más TCP (`tiempos.conexionReutilizada = true`) |
| **Una sola orden** | `change_state` con `time` en ms: el router vuelve la salida a 0 solo. No hay «activar, esperar, desactivar» |
| **Sin reintentos** | Solo se repite ante un `401` (sesión caducada; el router no ejecutó nada). Cualquier otra duda acaba en «sin confirmar», nunca en una segunda orden |
| **Caducidad** (`caducaEn`, 10 s) | Una orden que llega tarde a la pasarela se descarta sin enviarla. Una puerta no se abre 30 s después de pulsar |

## La carrera de la conexión reutilizada

Si el router cierra una conexión libre justo cuando la pasarela manda la orden por ella, no se sabe si la orden llegó. En ese caso la apertura queda como **desconocido** (en la app, «Error de comunicación», sin confirmar) y **no se reintenta**. Para que sea muy improbable, la pasarela suelta las conexiones libres a los 4 s, bastante antes de lo que suelen guardarlas los servidores web de los routers.

Si en el registro de operaciones aparecen aperturas `desconocido` con `conexionReutilizada: true`, pon `PASARELA_CONEXION_LIBRE_MS=0` en `pasarela.env` y reinicia. Cada petición irá por una conexión nueva: algo más lenta y sin esa carrera.

## Medir

**En el VPS** (solo lectura, no activa la salida):

```bash
sudo mobilink-access diagnostico latencia reus-puerta-01 20
```

Da mínimo, mediana, p95 y máximo de `login + GET status`. Separa la primera consulta (saludo TLS y sesión nuevos) de las siguientes (conexión y sesión reutilizadas).

**En cada apertura real**, la respuesta de la pasarela y su registro de operaciones llevan:

- `latenciaMs`: router (ida y vuelta completa desde la pasarela);
- `enPasarelaMs`: tiempo total dentro de la pasarela;
- `tiempos`: `sesionMs`, `ordenMs`, `conexionReutilizada` y `sesionNueva`.

Para verlos:

```bash
sudo tail -n 5 /var/lib/mobilink-access/operaciones-$(date +%Y-%m).jsonl | jq '.detalle'
```

**En el panel de Mobilink**, cada dispositivo muestra la **última latencia** completa (servidor → pasarela → router → vuelta) de su última prueba o apertura:

- verde: menos de 1,5 s;
- ámbar: menos de 4 s;
- rojo: 4 s o más.

## Límites de tiempo

| Tramo | Límite | Si se pasa |
|---|---|---|
| Pasarela → router | 8 s por petición. Con sesión nueva son dos peticiones, login y orden: hasta 16 s en el peor caso | `error_comunicacion` si no salió, `desconocido` si salió y no contestó |
| Mobilink → pasarela | 15 s | «Error de comunicación», sin confirmar. No se reintenta. Si no se pudo conectar, «Dispositivo desconectado». Si contesta un intermediario (Cloudflare) en lugar de la pasarela, «sin confirmar», salvo que el túnel no llegara a conectar |
| Orden en la pasarela (`caducaEn`) | 10 s desde que sale de Mobilink | Si llega más tarde, se descarta sin enviarla |

En el peor caso, la pasarela puede tardar más que los 15 s de Mobilink (login lento y luego orden lenta). Entonces Mobilink dice «sin confirmar» aunque la orden acabe llegando. Es lo correcto: no se reintenta, y el resultado real queda en `GET /operations`.
| Botón del portal | Desactivado mientras espera, y 4 s después de una orden confirmada | No hay dobles pulsaciones |

## Recomendación: un VPS en la UE

Mover la pasarela a un VPS en la UE (por ejemplo, OVHcloud en Francia o Alemania), con el Hub de RMS también en la UE, quitaría dos travesías intercontinentales por apertura. Además resolvería la cuestión de protección de datos: los teléfonos de los clientes pasan por la pasarela y Singapur no tiene decisión de adecuación de la UE. Ver el informe del PR.

La pasarela no depende de dónde esté: se instala igual (GUIA-VPS.md, pasos 1 a 7).
