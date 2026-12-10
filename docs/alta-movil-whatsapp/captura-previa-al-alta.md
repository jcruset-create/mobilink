# Captura de WhatsApp antes de crear la asistencia — propuesta técnica

**Línea de trabajo:** «Mobilink Assist — Creación móvil y WhatsApp».
**Fecha:** 10/12/2026.
> **Superado en parte:** la arquitectura definitiva está en `c3a-arquitectura.md`. Donde se contradigan, manda ese documento.

**Estado:** propuesta para revisar. **No hay nada implementado**: falta tu revisión, y también la pantalla real que aparece después del análisis con IA.

> La recepción por WhatsApp es una parte central del alta, no un complemento. La propuesta conserva tu forma de trabajar actual y la adelanta a antes de crear la asistencia.

---

## 1. Lo que funciona hoy y se conserva

Tu procedimiento real desde el iPhone (captura documentada: 44 s, 12 mensajes, 1 adjunto):

1. Crear la asistencia.
2. Abrir la asistencia activa.
3. Pulsar «Captura WhatsApp» y abrir la captura.
4. Pasar de Safari a WhatsApp y reenviar los mensajes.
5. Volver a Safari y comprobar lo recibido.
6. Pulsar «Finalizar captura + Analizar IA».
7. Revisar e incorporar los datos.

Lo que hay detrás:

| Pieza | Dónde | Qué hace |
|---|---|---|
| Webhook de entrada | `POST /api/whatsapp/inbound` (`server/index.ts`) | Firma de Twilio, deduplicación por `MessageSid` en `whatsapp_messages`, y luego citas, recobros, **captura activa** o borrador suelto |
| Sesión de captura | `whatsapp_capture_sessions` | `job_id` (Assist), `connect_assistance_id` (Central) o **las dos a null** (alta que aún no existe, ya lo usa Central) |
| Mensajes | `whatsapp_capture_messages` | Texto, ubicación, imagen, documento, audio (transcrito), vCard, con copia del adjunto en Supabase |
| Cierre | `POST /api/whatsapp-capture/sessions/:id/close` | Pasa los adjuntos a `roadside_assistance_files` sin repetir URL, añade textos y ubicaciones a `notes` y lanza la IA |
| IA | `analyzeCaptureSession` (`server/core/whatsappCapture.ts`) | Lee la sesión entera, incluidas imágenes y audios, y deja sugerencias en `ai_suggestions` |
| Aplicar | `POST /api/whatsapp-capture/sessions/:id/apply` | UPDATE campo a campo **sin comparar** |
| Central Pro | `/api/connect/bo/whatsapp-capture/start` sin asistencia + `/link` | Ya existe la captura **antes** del alta y su vínculo después |

**Este procedimiento no se toca.** Todo lo nuevo va detrás de un interruptor y convive con él hasta que lo des por validado.

## 2. Problemas de seguridad que no se pueden heredar

1. **Una sola captura activa en todo el sistema**, compartida entre Assist y Central Pro. Con dos operadores a la vez, la segunda recibe un 409 o se lleva mensajes que no son suyos.
2. **La captura activa se queda con cualquier remitente.** Un conductor que escribe por su cuenta mientras tienes una captura abierta acaba dentro de tu asistencia.
3. **Al aplicar las sugerencias se sobrescribe sin comparar**. El teléfono de contacto puede acabar en `customerPhone`, que es el destinatario de todos los WhatsApp.
4. **El teléfono de quien reenvía no se distingue del del conductor.** El 98 % de los entrantes vienen de un solo número de oficina.
5. **Si la IA falla después de cerrar**, los mensajes se conservan, pero el estado de la sesión no deja claro qué falta.

## 3. Propuesta: captura v2, ligada a un borrador o a una asistencia

### 3.1 La pieza nueva: el borrador del alta en el servidor

Para capturar antes de crear hace falta algo a lo que colgar la captura. Un borrador solo local (en Safari) no basta:
- WhatsApp necesita un destino en el servidor;
- se perdería al cambiar de dispositivo;
- y no se podría vincular de forma segura.

Tabla nueva `assist_borradores_alta`:

| Campo | Para qué |
|---|---|
| `id`, `usuario`, `ambito` | De quién es: misma identidad y ámbito que la clave de A2 |
| `claveAlta` | **La clave de idempotencia de A2**. Crear la asistencia desde el borrador es idempotente: un reintento no crea otra y la captura se vincula una sola vez |
| `datos` (JSONB) | Cada campo con su **valor y su origen** (manual, IA de captura, IA de texto pegado, Driver, confirmado) |
| `estado` | `abierto` → `convertido` (con `asistenciaId`) o `descartado` |
| `caducaAtMs` | 72 h sin tocar: caduca y sus datos personales se purgan (plazo a decidir, ver §7) |

El borrador local de A2 se mantiene como caché: si se cae la red, lo escrito no se pierde.

### 3.2 La sesión de captura v2

Columnas nuevas en `whatsapp_capture_sessions`. Son aditivas: las sesiones actuales siguen igual.

| Columna | Valor |
|---|---|
| `version` | `2`. Las actuales quedan en `1` (o null) y siguen la regla de siempre |
| `sistema` | `assist` o `central`. Cada producto solo ve y cierra las suyas |
| `operador` | Quién la abrió (identidad de A2) |
| `borradorId` / `job_id` | A qué pertenece: un borrador (antes del alta) o una asistencia (después) |
| `remitentes` | Lista de teléfonos **autorizados** a alimentar esta captura (ver 3.3) |
| `caducaAtMs` | 30 min sin mensajes y deja de aceptar; se puede reabrir |

### 3.3 A qué captura va cada mensaje (la regla clave)

En el webhook de entrada, **antes** de la regla antigua de la sesión activa única:

1. **Candidatas:** capturas v2 activas, no caducadas, del producto que corresponda, cuyo `remitentes` incluye el `From` del mensaje.
2. **Exactamente una** → el mensaje va a esa.
3. **Más de una** → **no se asigna**. Queda «pendiente de asignar» y se muestra en las candidatas para elegir a mano. Nunca se adivina.
   - Una respuesta que cita un mensaje nuestro (`OriginalRepliedMessageSid`) **solo** sirve para desempatar entre candidatas en las que el remitente ya está autorizado. Por sí sola no autoriza a nadie.
4. **Ninguna** → sigue el camino de siempre: la captura v1 activa, si la hay, o el borrador suelto. Así, con el interruptor encendido, tu captura actual funciona igual.

**Quién es remitente autorizado.** En tu forma de trabajar, el que reenvía eres tú, desde tu WhatsApp. Por eso:

- Cada operador tiene en su perfil sus **«teléfonos de reenvío»**: el suyo y, si quieres, el de la oficina. Al iniciar una captura, esos teléfonos quedan autorizados.
- **Un teléfono solo puede estar autorizado en una captura activa a la vez.** Si inicias otra desde el mismo teléfono, se te pide cerrar o pausar la anterior. Esto evita la ambigüedad desde el principio.
  - Dos operadores con teléfonos distintos pueden capturar a la vez sin mezclarse.
- Opcionalmente, el **teléfono del conductor** se puede añadir a la captura, para que escriba directamente.

**Números de oficina que reenvían.** Se marcan como reenviadores: **nunca** rellenan «teléfono del conductor». Se le dice expresamente a la IA: «el remitente +34… es la oficina que reenvía; no es el conductor». El teléfono del conductor se busca en el contenido (texto, vCard, firma) y se muestra como sugerencia con su origen.

**Mensajes duplicados.** Se mantiene la deduplicación por `MessageSid`. Además, el mismo adjunto reenviado dos veces (mismo hash del fichero) se marca como repetido y no se incorpora dos veces.

**Correcciones.** Un mensaje mal asignado se puede **mover** a otra captura o borrador. Queda registro de quién lo movió, cuándo y de dónde a dónde (tabla `assist_captura_movimientos`).

### 3.4 Flujo en el iPhone

```
Nueva asistencia
  └─ [Captura WhatsApp]         ← botón destacado arriba
       · crea el borrador en el servidor (si no existe) y la captura v2
       · muestra: «Reenvía los mensajes a +34 …» con botón para abrir WhatsApp
  └─ (WhatsApp) reenviar mensajes, fotos, ubicación…
  └─ (vuelta a Safari)          ← la captura sigue activa, el contador al día
       · «12 mensajes · 1 archivo · último 09:03:27»
  └─ [Analizar con IA]          ← se puede repetir; no duplica nada
  └─ Revisar: cada dato con su origen, pendientes y contradicciones
  └─ Completar a mano lo que falte
  └─ [Crear asistencia]          ← A2: idempotente; vincula captura y adjuntos
```

- **Contador sin pulsar «Actualizar».** Se consulta cada 3 s mientras la captura está activa y la página visible (`visibilitychange`), y se para al salir a WhatsApp. Reutiliza el sondeo actual de `WhatsAppCaptureSection`.
  - Se puede pasar a SSE más adelante: Central Pro ya lo tiene. En Safari, el sondeo con la página visible es lo más fiable.
- **Captura activa al cambiar de app**: está en el servidor y no depende de Safari.
- **Recarga o cierre de Safari**: el borrador guarda el id de la captura. Al volver se recuperan la captura y el contador (el mismo mecanismo de A2: revisar al abrir y al volver).
- **La IA falla**: mensajes y archivos siguen en la captura. Cada análisis guarda su resultado con la **huella** de los mensajes analizados. Reintentar con los mismos mensajes no crea sugerencias repetidas, y con mensajes nuevos crea un análisis nuevo que se compara con el anterior.
- **Crear aunque falten datos**: se permite. Los campos vacíos quedan como «pendientes» en la ficha y en el diario.

### 3.5 Al crear la asistencia: vincular sin duplicar

En la misma transacción del alta de A2, o como paso posterior idempotente marcado en la reserva:

1. `job_id` de la captura = la asistencia nueva. Si ya estaba vinculada, no se hace nada.
2. Los adjuntos pasan a `roadside_assistance_files` con una clave única **(asistencia, MessageSid, índice del adjunto)**. Repetir el paso no duplica.
3. Textos y ubicaciones a `notes` **una vez**, con una marca de bloque.
4. El borrador pasa a `convertido` con `asistenciaId`.

Si el proceso se corta a mitad, el reintento del alta (misma clave) termina el vínculo sin duplicar nada.

### 3.6 Aplicar las sugerencias de la IA sin pisar nada

Se reutiliza la comparación de Mobilink Driver (`server/driver/comparar.ts`), que ya distingue `confirmado`, `aportado`, `discrepancia` y `pendiente`. Por campo:

- **Vacío en el borrador** → se rellena y se marca «IA (captura)», con el mensaje de origen.
- **Igual** → se marca confirmado.
- **Distinto** → **no se toca**: se muestra la contradicción y decides tú.

Atención especial a cuatro datos:
- **Teléfono**: nunca del remitente reenviador.
- **Matrícula**: tractora y remolque por separado, con país.
- **Ubicación**: se distingue la del vehículo (mensaje de ubicación o enlace de Maps del conductor) de la del dispositivo que crea el alta. Esta última solo se usa si se pulsa a propósito, con su etiqueta.
- **Posición del neumático**: eje, lado e interior o exterior se guardan como texto descriptivo, **sin** códigos de posición de TyreControl (D4 se coordina con su sesión).

### 3.7 Datos personales

- Los borradores y capturas solo los ve quien los creó, dentro de su ámbito. Assist y Central Pro están separados por `sistema`.
- Las capturas que no se vinculan a ninguna asistencia se purgan a los N días: borrar mensajes y adjuntos y conservar solo contadores para las métricas. Plazo a decidir.
- Los adjuntos siguen en el bucket de Supabase actual, con la URL pública que ya usa la captura. Es un riesgo existente que conviene revisar aparte: URL firmadas.

### 3.8 Interruptores (todo apagado por defecto)

| Interruptor | Apagado |
|---|---|
| `ASSIST_CAPTURA_V2=1` | Ni columnas nuevas, ni rutas, ni regla de remitentes: el webhook se comporta como hoy |
| `VITE_ALTA_RAPIDA` / `ASSIST_ALTA_RAPIDA` (C2) | Sin pantalla nueva |

## 4. ¿Hace falta adelantar algo de D1-D3?

**Sí, una parte acotada, y no el enrutado automático.**

| Pieza de D | ¿Se adelanta? | Por qué |
|---|---|---|
| Captura con sistema, operador, remitentes y caducidad (D, punto 7 de tu aprobación) | **Sí, en C3a** | Sin esto, dos capturas simultáneas mezclan mensajes; es la condición para capturar antes del alta |
| Tratamiento de ambiguos y «pendientes de asignar» | **Sí, la versión mínima** | Con más de una candidata no se asigna; se elige a mano |
| Mover mensajes con trazabilidad | **Sí** | Corregir asociaciones erróneas |
| Validar remitente aunque haya SID citado | **Sí** | Ya forma parte de la regla 3.3 |
| Enrutado automático por teléfono del conductor a asistencias abiertas (D1 sombra → D2) | **No** | Sigue en modo sombra cuando toque, con sus métricas |
| Bandeja general de pendientes (D2) y comparación avanzada (D3) | **No** | Se construyen encima más adelante |

## 5. Orden propuesto

1. Revisar A2 (este informe).
2. **A3** (estados reales en el panel) y **C1** (interpretar ubicaciones pegadas), en paralelo.
3. **C3a — captura v2 en el servidor**: borrador en servidor, sesión v2, regla de remitentes, vínculo idempotente. Apagada y probada con el simulador de webhooks: mensajes firmados con un token de prueba y **ningún envío**.
4. **C2 + C3b — pantalla de alta rápida** con la captura arriba, pegar WhatsApp, revisión por origen y formulario completo a un toque.
5. Piloto de la captura v2 contigo, en paralelo a la v1. Se activa solo cuando lo autorices.
6. B (Driver en modo copiar enlace) y D1 sombra.

El cambio respecto a tu orden: **C3a va antes que C2**. La pantalla de alta rápida tiene la captura como bloque principal y no tiene sentido sacarla sin ella. Si prefieres no esperar, C2 puede salir con el botón de captura llevando a la captura actual después de crear, que es tu procedimiento de hoy.

## 6. Pruebas previstas (sin WhatsApp real)

- **Webhook con mensajes firmados con un token de prueba:**
  - dos operadores capturando a la vez;
  - un remitente no autorizado;
  - un SID citado de otra captura;
  - un mismo teléfono en dos capturas;
  - duplicados de `MessageSid`;
  - el mismo adjunto dos veces.
- **Alta desde un borrador con captura:**
  - doble pulsación;
  - respuesta perdida, con A2;
  - corte a mitad del vínculo;
  - los adjuntos aparecen una sola vez.
- **IA con un doble:**
  - fallo y reintento;
  - nuevos mensajes después del análisis;
  - contradicciones sin sobrescribir;
  - reenviador ≠ conductor.
- **Navegador con la pantalla de un iPhone** (como `scripts/alta-movil/comprobar-alta-iphone.mjs`):
  - ir y volver de WhatsApp;
  - recargar con la captura activa;
  - el contador se actualiza solo.

## 7. Decisiones que necesito de ti

1. **Teléfonos de reenvío:** ¿el tuyo, el de la oficina o ambos? ¿Se configuran en el perfil de cada usuario?
2. **Conservación de capturas no vinculadas:** ¿cuántos días? Propongo 30.
3. **Borrador en el servidor:** ¿de acuerdo con guardarlo en el servidor (necesario para capturar antes del alta) además del local?
4. **Orden:** ¿C3a antes que C2, o C2 primero con la captura actual?
5. **Pantalla de resultados de la IA:** me falta ver la pantalla real después de «Finalizar captura + Analizar IA» para cerrar el diseño de la revisión.
