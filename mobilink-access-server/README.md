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
| Adaptador RUT241: REST (login, `change_state` con `time` en ms, `status`) y JSON-RPC (`uci` get/set/delete/commit/revert, `reload_config`) | **Implementado y probado contra el simulador.** Las rutas y formatos coinciden con lo comprobado en el equipo real |
| Certificado del router fijado (SHA-256), sin `-k` ni `NODE_TLS_REJECT_UNAUTHORIZED` | **Implementado y probado** (simulador con certificado autofirmado) |
| Teléfonos: cerrojo por dispositivo, protegidos, desconocidos conservados, comprobación por relectura, lista vacía | **Implementado y probado contra el simulador** |
| Normalización a formato nacional (+34 → 9 cifras) | **Implementado.** El formato nacional está comprobado en el equipo con Orange; los números extranjeros se rechazan por defecto |
| Firma HMAC, idempotencia, límites, caducidad de aperturas, auditoría | **Implementado y probado** |
| Modo SIMULACIÓN | **Implementado y probado** (arranca un RUT241 simulado por dispositivo) |
| Instalación en el VPS (systemd, OpenVPN, Caddy, ufw, copias, caducidades) | **Preparado, sin probar en el VPS:** OVHcloud aún no lo ha activado |
| Comunicación real con el RUT241 desde el VPS | **Pendiente** |
| Accionamiento físico de la puerta en su instalación definitiva | **Pendiente** |
| Sensor de puerta (din1) para saber si está abierta | **No existe todavía.** «Impulso confirmado» no significa «puerta abierta» |
| Registro de las llamadas telefónicas que abren la puerta | **No implementado.** Hace falta que el router envíe sus eventos; no se inventan |

## Arrancar

Requisito: Node 22.6 o superior. No tiene dependencias de ejecución (`npm install` no hace falta).

```bash
cp .env.example .env        # y edítalo
set -a; . ./.env; set +a
node --experimental-strip-types src/arrancar.ts
```

- `PASARELA_MODO=simulacion`: levanta un RUT241 simulado en 127.0.0.1 por cada dispositivo del registro. **No se envía nada a ningún equipo físico.** Todas las respuestas llevan `"modo": "simulacion"`.
- `PASARELA_MODO=real`: habla con los routers por la VPN. Al arrancar comprueba que cada router tiene su certificado fijado (con la huella del registro) y sus credenciales.

## API

Todas las rutas, salvo `/health`, exigen firma HMAC (`src/security/firma.ts`). Las órdenes que cambian algo exigen además la cabecera `Idempotency-Key`.

| Método y ruta | Para qué |
|---|---|
| `GET /health` | Sin firma. Solo `ok`, `version` y `modo` |
| `GET /devices` | Dispositivos y puertas del registro, sin IPs ni nombres de credenciales |
| `GET /devices/:clave/status` | Latido y valor de la salida (0 o 1) |
| `GET /devices/:clave/phones` | Lista del grupo, leída del router |
| `POST /devices/:clave/phones` | `{telefonos:[…]}` para añadir |
| `DELETE /devices/:clave/phones/:tel` | Quitar uno |
| `POST /devices/:clave/sync` | `{asegurar, quitar, protegidos}`. Es la que usa la app |
| `POST /doors/:clave/open` | `{caducaEn, solicitante}`. Una orden con impulso temporizado |
| `GET /operations/:id` | Una operación reciente |

### Firma

```text
X-Mobilink-Timestamp   ms desde 1970 (margen ±60 s)
X-Mobilink-Request-Id  uuid; no se acepta dos veces
X-Mobilink-Signature   v1=hex(HMAC-SHA256(secreto, ts\nMÉTODO\nruta\nrequest-id\nsha256(cuerpo)))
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
- **Registro de operaciones** (`/var/lib/mobilink-access/operaciones-AAAA-MM.jsonl`). Sin contraseñas, tokens ni sesiones; los teléfonos aparecen con sus tres últimas cifras.
- **Exposición.** La pasarela escucha en 127.0.0.1, con Caddy delante (HTTPS de Let's Encrypt) y ufw dejando entrar solo SSH, 80 y 443. El panel del RUT241 no se publica.

## Pruebas

Las ejecuta el vitest de la raíz del repositorio:

```bash
npx vitest run mobilink-access-server
npx tsc -p mobilink-access-server/tsconfig.json --noEmit
```

Los certificados de prueba se generan al vuelo con `openssl`. No hay ninguna clave privada en el repositorio.

## Documentación

- [Guía de instalación del VPS](docs/GUIA-VPS.md) (Windows y Ubuntu)
- [Lista de comprobaciones antes de producción](docs/CHECKLIST-PRODUCCION.md)
- [Ampliaciones: otro router u otro fabricante](docs/AMPLIACIONES.md)
