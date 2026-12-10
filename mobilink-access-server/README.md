# Mobilink Access Server

Pasarela de control de accesos de **Mobilink Self Storage**. Recibe órdenes firmadas del servidor de Mobilink y las ejecuta en los routers **Teltonika RUT241** a través de la VPN de **Teltonika RMS**.

```text
Cliente / administración
   → app Mobilink (navegador)
   → servidor Mobilink (Render)      ← decide QUIÉN puede abrir QUÉ (contrato, bloqueos, horario)
   → HTTPS + firma HMAC
   → Mobilink Access Server (VPS)    ← este servicio: ejecuta y comprueba
   → VPN RMS (OpenVPN)
   → RUT241 (192.168.255.x)          ← salida dout1 → relé → cerradura
```

**Por qué hay un VPS.** Las IPs de la VPN (192.168.255.x) son privadas. Ni Render ni Supabase Edge Functions pueden llegar a ellas. El VPS está dentro de la VPN con un cliente OpenVPN permanente. Es el único que habla con los routers y el único que guarda sus credenciales.

**Reparto de responsabilidades.** La autorización de personas sigue en el servidor de Mobilink, con el motor `evaluateAccess`, que ya existe y tiene pruebas. La pasarela no decide quién entra:

- acepta solo peticiones firmadas por Mobilink;
- solo actúa sobre puertas y dispositivos de su propio registro;
- usa siempre el impulso definido en ese registro.

El navegador nunca habla con la pasarela.

## Estado

| Pieza | Estado |
|---|---|
| Adaptador RUT241: REST (login, `change_state` con `time` en ms, `status`) y JSON-RPC (`uci` get/set/delete/commit/revert, `reload_config`) | **Implementado y probado contra el simulador.** Las rutas y formatos coinciden con lo comprobado en el equipo real (RUT2M_R_00.07.24.5) |
| HTTPS verificado: el PEM como única CA, huella SHA-256 fijada, redes permitidas, cadena con CA ([CERTIFICADOS.md](docs/CERTIFICADOS.md)) | **Implementado y probado** (certificados autofirmados y firmados por CA, generados al vuelo) |
| Conexión TLS y sesión del router reutilizadas, tiempos por apertura ([LATENCIA.md](docs/LATENCIA.md)) | **Implementado y probado** |
| Sección del grupo «Puerta» buscada por nombre (`seccion: "auto"`) | **Implementado y probado.** No se da por hecho que sea siempre «1» |
| Teléfonos: cerrojo por dispositivo, protegidos, desconocidos conservados, comprobación por relectura, lista vacía | **Implementado y probado contra el simulador** |
| Normalización a formato nacional (+34 → 9 cifras) | **Implementado.** Comprobado en el equipo con Orange. Los extranjeros se rechazan por defecto |
| Firma HMAC (con la consulta), idempotencia, límites, caducidad de aperturas, auditoría | **Implementado y probado** |
| Repeticiones de firma e idempotencia de aperturas **persistentes**: aguantan un reinicio. Una apertura interrumpida por un reinicio no se repite | **Implementado y probado** |
| Segunda llave de laboratorio: con `etapa: laboratorio` en el registro, solo el personal abre | **Implementado y probado** |
| 1.2.0: una apertura interrumpida o repetida conserva el modo con que EMPEZÓ; una clave de idempotencia no vale para otra ruta (422); líneas dañadas del fichero de idempotencia se avisan y se saltan | **Implementado y probado** |
| 1.2.0: registro de operaciones con cadena de huellas (`diagnostico registro`), más campos enmascarados y teléfonos dentro de textos | **Implementado y probado** |
| 1.2.0: instalador con comprobaciones previas (nada se instala si fallan) y `mobilink-access listo` (ARRANCADO ≠ LISTO) | **Preparado y con pruebas estáticas. Sin ejecutar en el VPS** |
| Modo SIMULACIÓN | **Implementado y probado** (un RUT241 simulado por dispositivo) |
| Despliegue en el VPS ya preparado: instalador sin tocar OpenVPN ni el cortafuegos, versiones con vuelta atrás, diagnóstico, vigilancia, copias | **Preparado y con pruebas estáticas. Sin ejecutar en el VPS:** necesita autorización |
| Comunicación real con el RUT241 desde el VPS | **Comprobada a mano** (7/12/2026): `curl` con el certificado verificado da HTTP 200, la API autentica, y `dout1` se activa 2000 ms y vuelve a 0. La pasarela aún no está instalada |
| Accionamiento físico de la puerta | **Pendiente.** El equipo está en laboratorio, sin conectar a la puerta |
| Sensor de puerta (din1) | **No existe.** «Orden de apertura confirmada por el dispositivo» o «impulso confirmado» **no** significa «puerta abierta»: el panel y el portal dicen «apertura física no verificada». `GET /doors/:clave/status` responde `estadoPuerta: "desconocido"` |
| Registro de las llamadas telefónicas que abren la puerta | **No implementado.** Hace falta que el router envíe sus eventos; no se inventan |

## Arrancar

Requisito: un Node 22.6 o superior **que ejecute TypeScript** (en el VPS, el oficial de nodejs.org: el paquete `nodejs` de Ubuntu 26.04 viene compilado sin TypeScript; ver [docs/GUIA-VPS.md](docs/GUIA-VPS.md), «1. Node»). No tiene dependencias de ejecución (`npm install` no hace falta).

```bash
cp .env.example .env        # y edítalo
set -a; . ./.env; set +a
deployment/mobilink-node src/arrancar.ts      # añade --experimental-strip-types si hace falta; NODE=… elige el Node
```

En el VPS se instala como servicio: [docs/GUIA-VPS.md](docs/GUIA-VPS.md).

- `PASARELA_MODO=simulacion`: levanta un RUT241 simulado en 127.0.0.1 por cada dispositivo del registro. **No se envía nada a ningún equipo físico.** Todas las respuestas llevan `"modo": "simulacion"`.
- `PASARELA_MODO=real`: habla con los routers por la VPN. Al arrancar comprueba, para cada router:
  - que el certificado se puede leer, su huella y su cadena;
  - que sus credenciales existen;
  - que hay redes permitidas (`PASARELA_REDES_PERMITIDAS`).

## API

Todas las rutas, salvo `/health`, exigen firma HMAC (`src/security/firma.ts`). Las órdenes que cambian algo exigen además la cabecera `Idempotency-Key`. **Todas las rutas existen también con el prefijo `/api`** (`/api/health`, `/api/doors/:clave/open`…).

| Método y ruta | Para qué |
|---|---|
| `GET /health` | Sin firma. Solo `ok`, `version` y `modo` |
| `GET /devices` | Dispositivos (con su `etapa`) y puertas del registro, sin IPs ni nombres de credenciales |
| `GET /devices/:clave/status` | Latido y valor de la salida (0 o 1) |
| `GET /devices/:clave/phones` | Lista del grupo, leída del router |
| `POST /devices/:clave/phones` | `{telefonos:[…]}` para añadir |
| `DELETE /devices/:clave/phones/:tel` | Quitar uno |
| `POST /devices/:clave/sync` | `{asegurar, quitar, protegidos}`. Es la que usa la app |
| `POST /doors/:clave/open` | `{caducaEn, solicitante}`. Una orden con impulso temporizado. Responde `aperturaFisica: "sin_sensor"`, `latenciaMs`, `enPasarelaMs` y `tiempos` |
| `GET /doors/:clave/status` | Salida y conexión del dispositivo. `estadoPuerta: "desconocido"`, `motivoEstadoPuerta: "sin_sensor"` |
| `GET /operations?tipo&dispositivo&puerta&limite` | Últimas operaciones (aperturas, sincronizaciones), sin secretos |
| `GET /operations/:id` | Una operación reciente |

### Correspondencia con la API de la app

El navegador **nunca** habla con la pasarela. Las rutas de la especificación están en el servidor de Mobilink (`/api/self-storage/admin` para el panel y `/api/self-storage/portal` para el portal), que decide y llama a la pasarela firmando:

| Especificación | Servidor de Mobilink (panel o portal) | Pasarela |
|---|---|---|
| `GET /health` | — | `GET /health` |
| `GET /api/devices` | `GET /devices` | `GET /devices` |
| `GET /api/devices/:id/status` | `POST /devices/:id/test` | `GET /devices/:clave/status` |
| `POST /api/doors/:id/open` | `POST /doors/:id/open` (personal) · `POST /access/open` del portal (cliente) · `POST /access/temporary/open` del portal (enlace) | `POST /doors/:clave/open` |
| `GET /api/doors/:id/status` | `GET /doors` (estado por puerta) | `GET /doors/:clave/status` |
| Teléfonos: alta, baja y sincronización | `POST /devices/:id/phones`, `…/phones/:id/remove`, `POST /devices/:id/sync` | `POST /devices/:clave/sync` |
| `GET /api/access-logs` | `GET /access-events` · `GET /access-incidents` | `GET /operations` |

Los `:id` de la app son identificadores internos de Mobilink. La pasarela solo acepta las **claves** de su propio registro. Nadie puede pedirle una IP, una URL, una salida o un comando.

### Firma

```text
X-Mobilink-Timestamp   ms desde 1970 (margen ±60 s)
X-Mobilink-Request-Id  uuid; no se acepta dos veces
X-Mobilink-Signature   v1=hex(HMAC-SHA256(secreto, ts\nMÉTODO\nruta?consulta\nrequest-id\nsha256(cuerpo)))
```

`PASARELA_SECRETOS` admite varios secretos separados por comas, para rotarlos sin cortar el servicio.

### Resultado de una apertura

| `estado` | HTTP | Significado |
|---|---|---|
| `impulso_confirmado` | 200 | El router aceptó y devolvió la salida a 1. Vuelve sola a 0 al cabo del impulso. **No confirma que la puerta se abriera.** |
| `rechazada` | 502 | El router contestó que no. No se ejecutó |
| `error_comunicacion` | 503 | No se llegó a mandar la orden (sin VPN, router apagado, credenciales, certificado). No se ejecutó |
| `desconocido` | 504 | Se mandó y no hubo respuesta. Puede haberse abierto. **No se reintenta.** |
| `caducada` | 410 | Llegó después de `caducaEn` y se descartó sin enviarla |
| `limitada` | 429 | Otra orden a la misma puerta durante su impulso (más 1 s) |

Una apertura nunca se pone en cola para más tarde. Solo un `401` del router (token caducado, orden no ejecutada) se repite una vez con sesión nueva.

### Teléfonos

Cada cambio sigue estos pasos, en fila por dispositivo:

1. Leer el grupo y comprobar que la sección es el grupo `Puerta`.
2. Calcular `final = (actual − quitar) ∪ asegurar`.
3. `uci set` (o `uci delete` si queda vacía y el firmware no admite `[]`).
4. `uci commit`. Si falla, `uci revert`.
5. `file exec reload_config`, con un reintento.
6. Releer y comprobar.

Solo es `completado` si lo releído cumple el plan.

- **Protegidos.** Los del registro del VPS más los que mande la app no se quitan nunca, aunque se pida.
- **Desconocidos.** Los números del router que no están en el plan se dejan como están y se informa de ellos.
- **`parcial`.** Significa que la lista se guardó pero el router no confirmó que la aplicara, o que lo releído no cuadra. Hay que revisarlo.

## Seguridad

- **Credenciales de los routers.** Viven solo en `/etc/mobilink-access/secretos.env` (0640), cargadas por systemd. No van en el registro, en el código, en GitHub ni en los registros. Conviene usar un usuario de servicio del router con permisos mínimos en lugar de `admin`.
- **Certificado de cada router.** Se fija una vez con `scripts/fijar-certificado.ts`, comparando la huella a mano con la web del router. A partir de ahí se exige en cada conexión, y un certificado distinto corta la conexión antes de enviar nada.
- **`file.exec`.** Solo se usa con el comando fijo `reload_config` y no se expone.
- **Peticiones de la app.** No llevan IPs, rutas internas, comandos ni duraciones: solo la clave de una puerta o un dispositivo.
- **Registro de operaciones** (`/var/lib/mobilink-access/operaciones-AAAA-MM.jsonl`). Sin contraseñas, tokens, sesiones, firmas, cookies ni claves; los teléfonos aparecen con sus tres últimas cifras, también dentro de mensajes de texto. Cada línea lleva una huella encadenada con la anterior: `sudo mobilink-access diagnostico registro` detecta líneas borradas, cambiadas o ilegibles.
- **Registros del servicio.** JSON, una línea por petición (método, ruta, estado, duración), sin cuerpos, cabeceras de firma ni credenciales.
- **Destinos.** Cada router tiene que resolver dentro de `redesPermitidas` (la VPN). Un DNS o un `/etc/hosts` cambiados no pueden sacar las credenciales de la VPN.
- **Ejecución.** Usuario de servicio `mobilink-access`, sin shell ni sudo, con el endurecimiento de systemd (`NoNewPrivileges`, `ProtectSystem=strict`…). El servicio OpenVPN existente no se toca.
- **Exposición.** La pasarela escucha en 127.0.0.1. Para publicarla se pone Caddy delante (HTTPS de Let's Encrypt, solo las rutas de la API) y se abre el 443, idealmente solo a las IP de Render. **Abrir el puerto necesita autorización** (`deployment/cortafuegos.sh` solo enseña el plan sin `--aplicar`). El panel del RUT241 no se publica.

## Pruebas

Las ejecuta el vitest de la raíz del repositorio:

```bash
npx vitest run mobilink-access-server
npx tsc -p mobilink-access-server/tsconfig.json --noEmit
```

Los certificados de prueba se generan al vuelo con `openssl`. No hay ninguna clave privada en el repositorio.

## Documentación

- [**Asistente de instalación de Puerta 01**](docs/INSTALACION-PUERTA-01.md): paso a paso por Windows, VPS, Supabase, Render y Mobilink
- [**Pruebas de laboratorio**](docs/PRUEBAS-LABORATORIO.md): las 15 pruebas, de la simulación a la recuperación
- [Render ↔ VPS](docs/RENDER-VPS.md): opciones para publicar la pasarela y recomendación
- [Migración 0019 y despliegue de la app](docs/DESPLIEGUE-APP.md): orden exacto, verificación y recuperación
- [Guía de despliegue en el VPS ya preparado](docs/GUIA-VPS.md): instalar, secretos, certificado, publicar la API, actualizar y volver atrás, recuperación
- [Certificado del router](docs/CERTIFICADOS.md): verificación, CA y renovación
- [Latencia](docs/LATENCIA.md): de dónde sale, lo medido el 8/12/2026 y cómo medirla
- [Propuesta de migración a la UE](docs/MIGRACION-UE.md): beneficios, riesgos, procedimiento y vuelta atrás (no ejecutada)
- [Lista de comprobaciones antes de producción](docs/CHECKLIST-PRODUCCION.md): laboratorio → producción
- [Manual del panel «Control de accesos»](docs/MANUAL-PANEL.md): distintivos, aperturas, incidencias, teléfonos
- [Ampliaciones: otro router u otro fabricante](docs/AMPLIACIONES.md)
