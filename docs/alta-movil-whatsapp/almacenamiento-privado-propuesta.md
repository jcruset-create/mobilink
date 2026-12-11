# Fotos y documentos: migración progresiva a almacenamiento privado

**Estado: PROPUESTA. No se ha implementado nada y no se ha tocado ningún
bucket.** Hace falta autorización expresa para cada fase, y en producción
cada cambio irá por su propio PR y su propia migración.

Fecha: 11/12/2026. Origen: auditoría de solo lectura del repositorio (rama
`claude/optimistic-albattani-gew2f3-c2`, con `main` integrado), con
referencias de fichero y línea en el anexo.

## 1. El problema

El bucket `roadside` es **público**. Quien tenga la dirección de un
fichero lo abre sin sesión, para siempre. Las direcciones no se pueden
adivinar (la ruta lleva el id de la asistencia y una marca de tiempo, y las
capturas v2 el `MessageSid` de Twilio), pero se filtran fácilmente: van en
PDF, en WhatsApp, en el historial del navegador y en los registros de
terceros (Twilio y OpenAI las descargan).

Contiene:

- fotos de asistencias;
- firmas de clientes y técnicos;
- matrículas;
- adjuntos de WhatsApp (v1 y v2), entre ellos fotos de documentos;
- informes PDF;
- fotos de OTF, de taller y de recepción;
- evidencias y firmas de Central/Lite;
- fotos de talleres y unidades móviles.

Hay más buckets públicos (`avatars`, `safety-docs`, `toolcontrol-fotos` y los
`tc-*` de TyreControl), fuera del alcance de esta propuesta salvo para
acordar un patrón común (§6).

## 2. Qué rompería si se hiciera privado hoy (por eso NO se hace)

Ya funcionan con un bucket privado, porque firman al leer (6 h):

- la ficha y la lista de asistencias del panel;
- la app del técnico (`flutter_app`) en asistencias y capturas;
- el seguimiento público `/seguimiento/:token`;
- las capturas v1 y v2 en el panel;
- la recepción de vehículos;
- las fotos de trabajos del panel.

**Romperían**:

| # | Sitio | Por qué |
|---|---|---|
| 1 | PDF de asistencia, de OTF y de Central | descargan la URL guardada con `fetch` sin firmar |
| 2 | WhatsApp con el informe (`send-report`) | manda la URL pública a Twilio |
| 3 | IA: matrícula, captura v1 y captura v2 | OpenAI descarga la URL pública |
| 4 | Página pública `/informe/:token` (enlace que recibe el cliente) | devuelve `files` sin firmar |
| 5 | `taller_app`: fotos del trabajo | `GET /api/taller-operator/jobs/:id/files` no firma |
| 6 | OTF en el panel y en la tablet | `otfWithDetails` no firma |
| 7 | Central y Lite | evidencias, firmas, fotos de talleres y unidades, `reportUrl` |
| 8 | Catálogo de documentos (`assistance_documents`), también entre empresas | devuelve la URL sin firmar |
| 9 | Respuestas de las subidas y `GET /api/roadside-assistances/:id` | riesgo bajo: no se pintan |

Mobilink Driver **no** usa `roadside`: usa un bucket privado y sirve los
bytes desde el servidor. TyreControl tampoco usa `roadside`.

## 3. Principios

1. **Se guarda la ruta, no la URL.** En base de datos, `bucket` + `ruta` (o
   una referencia estable, §4.1). La URL firmada se genera al servir y no se
   guarda nunca. Así la deduplicación por URL (cierre de captura v1) sigue
   funcionando.
2. **Autorización por asistencia en el servidor, antes de firmar.** Cada
   ruta que firma comprueba que quien pide puede ver esa asistencia:
   - operador del panel: su empresa y su taller;
   - técnico: asignado a la asistencia;
   - Central: su tenant o la contraparte, con la visibilidad del documento;
   - enlace público: el token de esa asistencia y solo sus ficheros.

   Ante la duda, no se firma.
3. **Caducidad corta y según el uso:**

   | Uso | Caducidad |
   |---|---|
   | panel y apps | 15–60 min, renovada al refrescar |
   | IA (OpenAI) | 10 min |
   | Twilio (informe por WhatsApp) | 1 h, tiempo de sobra para que lo descargue |
   | enlace público del cliente | firmado en cada visita, 1 h |

   Hoy son 6 h.
4. **Los PDF y la IA no dependen de URLs**: el servidor descarga los bytes
   con la API de Storage (`download`) y los incrusta, o firma justo antes.
5. **Nada que rompa lo antiguo**: lo ya guardado como URL pública sigue
   leyéndose mientras exista, y `firmarUrls` lo firma igual que ahora.
6. **Por fases, cada una con su interruptor, reversible y probada primero
   en staging.**

## 4. Fases

### Fase 1 · Capturas v2 directamente a un bucket privado (piloto)

**Respuesta a la pregunta: sí, los adjuntos nuevos de la captura v2 pueden
ir a un bucket privado sin tocar las fotos antiguas**, con estas
condiciones:

- **Bucket nuevo** `assist-privado` (privado, límite de tamaño y tipos
  permitidos: JPEG, PNG, WEBP, HEIC, PDF, audio OGG/MP4/AMR). `roadside` no
  se toca.
- **Interruptor** `ASSIST_ADJUNTOS_PRIVADOS=1`. Solo afecta a los adjuntos
  que se guarden a partir de entonces; con el interruptor apagado, todo como
  hoy.
- **Referencia estable** guardada en `media_stored_url` y, al vincular, en
  `roadside_assistance_files.url`:

  ```
  privado://assist-privado/capturav2/<MessageSid>.<ext>
  ```

  No es una URL abrible: si algún sitio olvidado la usa, falla de forma
  visible en lugar de filtrar nada.
- **Cambios necesarios** para que lo que hoy lee `roadside_assistance_files`
  no se rompa con estas filas:
  1. `server/core/fotosFirmadas.ts`: `rutaEnBucket`/`firmarUrls` reconocen
     también `privado://<bucket>/<ruta>` y lo firman en su bucket. Esto
     cubre de golpe el panel, `flutter_app`, el seguimiento y las capturas.
  2. Una función única `bytesDeFichero(ref)`: si la referencia es privada,
     usa `storage.download`; si no, `fetch` como hoy. Se usa en los tres
     generadores de PDF (asistencia, OTF y Central).
  3. IA v2 (`capturaV2/analisis.ts`): firma a 10 min justo antes de
     `extraer`, o manda los bytes en base64.
  4. `capturaV2/dependencias.ts`: `guardarAdjunto` sube al bucket privado y
     devuelve la referencia; `borrarAdjuntos` reconoce la referencia.
  5. `/informe/:token` y su PDF: firmar `files` con el token de la propia
     asistencia (también arregla las fotos antiguas si `roadside` se hace
     privado más adelante).
  6. Documentos (`assistance_documents`) y Central: firmar al listar (si la
     captura v2 llega allí; hay que confirmarlo en la implementación).
- **Pruebas**:
  - un adjunto v2 en staging con el interruptor encendido aparece en el
    panel, en `flutter_app`, en el seguimiento, en el PDF y en
    `/informe/:token`;
  - la URL firmada caduca;
  - un operador de otro taller recibe 404;
  - la dirección cruda `privado://…` no abre nada.
- **Vuelta atrás**: apagar el interruptor. Los adjuntos ya guardados en
  privado se siguen leyendo, porque los lectores ya los entienden.

### Fase 2 · Todo lo nuevo de Assist al bucket privado

Las mismas piezas, aplicadas a:

- subidas del técnico;
- matrícula;
- firma;
- remolque;
- OTF;
- taller;
- recepción;
- WhatsApp v1;
- informe PDF.

Además:

- `send-report` firma a 1 h para Twilio;
- `taller_app` y OTF pasan a firmar al leer: hoy no firman y ya es un
  defecto con el bucket público, porque las URL son eternas;
- interruptor propio por grupo para poder ir uno a uno.

### Fase 3 · Central y Lite

Sus tablas ya guardan `storagePath`, así que el cambio es firmar al leer y
subir lo nuevo al privado. Se coordina con la línea de seguridad de Central
(#874).

### Fase 4 · Mover lo antiguo y cerrar `roadside`

1. Script de copia (solo lectura de `roadside`, escritura en el privado con
   la misma ruta) y actualización de las referencias en la base, por lotes,
   con informe.
2. Periodo de convivencia: `roadside` sigue público para enlaces ya
   enviados (PDF y WhatsApp antiguos).
3. Decisión explícita: hacer `roadside` privado (los enlaces públicos
   antiguos dejan de abrirse) o borrar las copias públicas.

**Requiere autorización aparte y aviso a clientes si hay enlaces enviados
que dejarán de funcionar.**

## 5. Riesgos y cómo se cubren

| Riesgo | Cobertura |
|---|---|
| Un lector olvidado muestra la foto rota | la referencia `privado://` falla de forma visible; batería de pruebas por consumidor (tabla del §2) en staging antes de cada fase |
| URL firmada reenviada por un operador | caducidad corta; no se guarda |
| Coste de firmar en listas largas | `createSignedUrls` en lote (ya se usa) |
| OpenAI o Twilio tardan en descargar | caducidad específica (10 min y 1 h) o bytes en lugar de URL |
| Dos sistemas distintos con TyreControl | patrón común (§6) |

## 6. Coordinación con TyreControl (para no hacer dos sistemas)

TyreControl ya firma en el servidor:

1. comprueba permiso con `puedeVerEmpresa`;
2. firma 1 h con `createSignedUrl`;
3. guarda la **ruta** (`storage_path`, `ruta`).

Es el mismo patrón que se propone aquí. Para no divergir:

- **Una sola utilidad** en `server/core/` (por ejemplo `almacenPrivado.ts`)
  con:
  - `firmar(bucket, ruta, segundos)`;
  - `firmarLote`;
  - `bytesDeFichero(ref)`;
  - el formato de referencia `privado://bucket/ruta`.

  TyreControl puede seguir con sus columnas `storage_path` y llamar a la
  misma utilidad.
- **La autorización sigue siendo de cada dominio**: `puedeVerEmpresa` en
  TyreControl y «puede ver la asistencia» en Assist. La utilidad no decide
  permisos; solo firma lo que el dominio ya ha autorizado.
- **Mismas caducidades** por tipo de uso (§3.3).
- TyreControl dejó `tc-revisiones-fotos` y `tc-operaciones` públicos a
  propósito (`tyrecontrol_seguridad_fase0_fotos.sql`). Esta propuesta no
  los toca. Si deciden cerrarlos, la utilidad común ya les sirve.
- **Posible defecto suyo (sin verificar)**: `albaranesOr` guarda una ruta de
  `tc-revisiones-fotos` y `HistorialMovimientos.tsx` la firma contra
  `almacen-documentos`. Se les comunica para que lo revisen.

## 7. Qué hace falta del usuario

- Autorizar (o no) la **fase 1 en staging** con el interruptor.
- Crear el bucket privado en staging: es un cambio de configuración de
  Supabase de pruebas; se puede hacer desde el arranque de staging, como los
  demás buckets.
- Decidir más adelante las fases 2–4 y su paso a producción.

## Anexo: referencias de la auditoría

- Subidas a `roadside` con `getPublicUrl`:
  - `server/index.ts`: 10999-11010, 11143-11151, 12642-12653, 18975-18994,
    21409-21417, 21544-21557, 21836, 24559-24564, 5024-5044;
  - `server/core/medioTwilio.ts:83`;
  - `server/assist/capturaV2/dependencias.ts:58-61`;
  - `server/connect/lite.ts:1217-1236, 1298-1320`;
  - `server/connect/backoffice.ts:290-320`;
  - `server/connect/report.ts:441-480`.
- Lecturas que ya firman (6 h):
  - `server/index.ts`: 4940, 6900, 7407, 8998, 9149, 11198, 19498;
  - `capturaV2/capturas.ts:229, 378`;
  - `recepcionVehiculos/router.ts:85`.
- Lecturas sin firmar:
  - `server/index.ts`: 4958 (taller), 7448 (informe público), 9655,
    20223 (OTF);
  - `server/documentos/servicio.ts:136-200`;
  - `server/connect/evidence.ts:76-175`, `lite.ts:442-456`,
    `backoffice.ts:993-1001, 1054-1061`.
- PDF con `fetch` directo:
  - `server/index.ts:11663-11675` (y sus llamadas en 12084, 12153, 21632,
    21792);
  - `server/connect/report.ts:66-68`.
- IA con URL:
  - `server/core/openaiService.ts:156-158`;
  - `server/core/whatsappCapture.ts:94-97`;
  - `server/assist/capturaV2/analisis.ts:98-108`.
- Firma de TyreControl:
  - `server/tyrecontrol/empresaAcceso.ts:54-140`;
  - `parte/index.ts:331-353`;
  - `informeIntervencion/index.ts:66-84`;
  - `albaranesOr/index.ts:150-166`;
  - `server/index.ts:22553-22557`;
  - `tacografo/escribir.ts:494-497`.
