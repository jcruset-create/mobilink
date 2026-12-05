# Mobilink Driver — portal de solicitud de datos al conductor

Estado: **Fase 1.2 en la rama `claude/mobilink-assist-qa9wfr` (PR #867). Sin
desplegar y apagado por defecto. Envío real desactivado.**

Índice:

1. Resumen y principio de no regresión
2. Activación controlada
3. Arquitectura
4. Modelo de datos
5. Contratos de la API
6. Flujos
7. Seguridad (segunda auditoría)
8. Fotos y almacenamiento
9. Almacenamiento en el dispositivo
10. Información estructurada del conductor
11. Experiencia de uso
12. WhatsApp y SMS: configuración, plantillas y prueba controlada
13. Pruebas
14. Compatibilidad y no regresión
15. Riesgos residuales y pendientes
16. Fase 2 (diseño, sin implementar)
17. Auditoría inicial (Fase 0)
18. Decisiones tomadas sin aprobación expresa

Documentos aparte: piloto, activación y reversión probada, y guion de pruebas
físicas en `docs/mobilink-driver-piloto.md`; rendimiento del portal en
`docs/mobilink-driver-rendimiento.md` (PR #872).

---

## 1. Resumen y principio de no regresión

Desde la ficha de una asistencia de **Assist** o de **Central Pro**, el operador
manda al conductor un enlace. El conductor rellena en el móvil solo lo que se
le ha pedido. La central revisa cada dato y decide qué entra en el expediente.

El módulo es una **ampliación**:

- no cambia tablas, columnas, estados ni contratos existentes;
- **apagado, el sistema se comporta exactamente como antes** (comprobado en el §14);
- las correcciones de seguridad de funcionalidades existentes van en PRs
  separados: #868, #869, #870 y #871.

---

## 2. Activación controlada

Se reutiliza lo que ya existe en cada producto; no hay un sistema de
configuración paralelo. `app_licencias` da de alta módulos por empresa y tiene
la lista de módulos cerrada con un `CHECK`: usarla exigiría una migración en
producción y no permitiría encender el módulo solo para un taller o una central
de pruebas.

| Capa | Dónde | Por defecto | Efecto |
|---|---|---|---|
| Interruptor general (servidor) | `DRIVER_ACTIVO=1` | apagado | Apagado: no se monta ninguna ruta, no se crean las tablas y no corre el barrido de fotos. |
| Interruptor del panel (build) | `VITE_DRIVER_ACTIVO=1` | apagado | Apagado: no se pinta el botón, el bloque, la pestaña de Central ni la ruta `/conductor`, y no sale ni una petición al módulo. |
| Talleres de Assist | `DRIVER_ASSIST_TALLERES` = ids separados por comas, `sin` (asistencias sin taller) o `todos` | vacío, ninguno | Fuera de la lista: 404 en el panel y los enlaces dejan de valer. |
| Centrales de Central Pro | `connect_control_centers.settings.mobilinkDriver.activo = true` (mismo sitio y misma forma que `assistMirror`) | sin ajuste, apagado | Igual que arriba, por centro de control. |
| Envío real | `DRIVER_ENVIO_REAL=1` | apagado | Apagado: todo se simula y el panel lo dice. |
| URL del enlace (solo entornos de pruebas) | `DRIVER_URL_PUBLICA=https://…` | sin definir | Sin definir, el enlace sale de la URL pública de siempre. En un entorno de pruebas en `*.onrender.com` hace falta: si no, el enlace apuntaría al dominio de producción. Solo lo lee el enlace del conductor; solo https. |
| Canal WhatsApp / SMS | `DRIVER_CANAL_WHATSAPP=1` / `DRIVER_CANAL_SMS=1` | apagados | Con el envío real encendido y el canal apagado: 422, no se finge el envío. |
| Canal por central | `settings.mobilinkDriver.whatsapp/sms = false` | encendidos (manda el general) | Apaga un canal solo para esa central. |

### Despliegue progresivo propuesto

1. Merge con todo apagado. No cambia nada.
2. `DRIVER_ACTIVO=1` y `VITE_DRIVER_ACTIVO=1`, sin talleres ni centrales: se
   crean las 4 tablas y no aparece nada en ninguna ficha.
3. `DRIVER_ASSIST_TALLERES=<id del taller de pruebas>` o el ajuste en **una**
   central de pruebas. Con el canal «Copiar enlace», sin envío real.
4. Prueba controlada con un número autorizado (§12.5).
5. `DRIVER_ENVIO_REAL=1` + `DRIVER_CANAL_SMS=1`. WhatsApp, cuando Meta apruebe
   la plantilla.
6. Ampliar talleres y centrales.

**Marcha atrás**: quitar el taller o la central (sus enlaces dejan de valer en
el acto) o quitar `DRIVER_ACTIVO`. Las tablas se quedan; no molestan.

Ajuste de una central (lo aplica un superadministrador; es el mismo patrón que `assistMirror`):

```sql
-- MIGRACIÓN MANUAL, solo cuando se autorice. Ejemplo para la central 7.
UPDATE connect_control_centers
   SET settings = jsonb_set(COALESCE(NULLIF(settings,'')::jsonb, '{}'::jsonb),
                            '{mobilinkDriver}', '{"activo": true}'::jsonb)::text
 WHERE id = 7;
```

---

## 3. Arquitectura

```
Panel Assist  ── /api/driver/assist ───────┐   (requireSupervisorRole; ámbito = taller del usuario)
Central Pro   ── /api/connect/bo/driver ───┤   (requireConnectRole operator; ámbito = centro de control)
                                           ▼
                                driver/servicio.ts ── registrarEvento (diario común)
                                           │
                  adaptadorAssist ─────────┴───────── adaptadorCentral
               roadside_assistances                connect_assistances
                                           │
                 driver_solicitudes / respuestas / archivos / eventos

Conductor ── /conductor#<token> ── /api/public/driver (cabecera x-driver-token)
```

| Fichero | Qué hace |
|---|---|
| `server/driver/activacion.ts` | Interruptores y canales (puro) |
| `server/driver/ambito.ts` | Ámbito a partir de la sesión (puro) |
| `server/driver/campos.ts` | Catálogo cerrado, presets y validación (puro) |
| `server/driver/tokens.ts` | Token, hash, estados, caducidad (puro) |
| `server/driver/comparar.ts` | Comparación con el expediente y revisión de decisiones (puro) |
| `server/driver/mensaje.ts` | Texto del mensaje en 10 idiomas (puro) |
| `server/driver/adaptadores.ts` | Lectura y escritura de cada sistema, con el ámbito en el WHERE |
| `server/driver/servicio.ts` | Casos de uso y barrido de fotos huérfanas |
| `server/driver/envio.ts` | Envío simulado o por Twilio |
| `server/driver/almacen.ts` | Validación por contenido, limpieza de EXIF, almacén privado |
| `server/driver/router.ts`, `index.ts`, `schema.ts` | Rutas, montaje y tablas |
| `src/pages/DriverPortalPage.tsx` | Portal del conductor |
| `src/modules/driver/*` | Idiomas, borrador, etiquetas del panel, interruptor del panel |
| `src/components/driver/DatosConductor.tsx` | Bloque de la ficha (Assist y Central) |

---

## 4. Modelo de datos

Cuatro tablas **nuevas** (`CREATE TABLE IF NOT EXISTS`): aditivas, idempotentes
y compatibles con la versión anterior. Solo se crean con `DRIVER_ACTIVO=1`. No
se añade ni se cambia ninguna columna existente.

| Tabla | Para qué |
|---|---|
| `driver_solicitudes` | Una por enlace. Guarda el hash del token, el sistema, el expediente, el tenant copiado del expediente, los campos pedidos, el teléfono, el idioma, el canal, el estado, las fechas de cada paso, la revocación y el resultado del envío |
| `driver_respuestas` | La respuesta **original** del conductor (`datos`, nunca se modifica), lo que se ignoró por no haberse pedido, y las `decisiones` del operador (quién y cuándo) |
| `driver_archivos` | Fotos: ruta en el bucket privado, tamaño y huella del original |
| `driver_eventos` | Vida del enlace: creado, enviado, abierto, reenviado, revocado, respondido e incorporado. Solo se añaden filas |

Los hitos van además al diario común (`assistance_events`):

- `INFORMATION_REQUESTED`, que ya existía;
- `DRIVER_INFO_RECEIVED` y `DRIVER_INFO_INCORPORATED`, tipos nuevos añadidos al vocabulario interno sin tocar los existentes.

---

## 5. Contratos de la API

### Operador

Las mismas rutas en `/api/driver/assist` y en `/api/connect/bo/driver`. Lo que
queda fuera del ámbito de quien pregunta, o en un taller o central apagados,
devuelve **404**.

| Método | Ruta | Notas |
|---|---|---|
| GET | `/expedientes/:id/contexto` | referencia, firma, teléfono, presets, `idiomasActivos`, `envioReal`, `canalesReales` |
| POST | `/expedientes/:id/vista-previa` | `{idioma, mensaje, horas}` → `{texto}`, con el enlace tapado |
| GET | `/expedientes/:id/solicitudes` | historial, con el teléfono enmascarado y sin hash |
| POST | `/expedientes/:id/solicitudes` | `{campos \| preset, telefono, nombreContacto, idioma, canal, mensaje, horas}` → 201 `{solicitud, enlace, envio}`. Devuelve 422 si: `sin_campos`, `telefono_invalido`, `falta_telefono`, `idioma_no_disponible` o `canal_desactivado`. Devuelve 409 si `expediente_cerrado` y 429 si se pasa del límite diario |
| POST | `/solicitudes/:sid/revocar` | 409 si el conductor ya ha respondido |
| POST | `/solicitudes/:sid/reenviar` | genera un **enlace nuevo** e invalida el anterior |
| GET | `/solicitudes/:sid/revision` | `filas[{campo, marca, actual, aportado, tieneColumna}]`, fotos y eventos |
| GET | `/solicitudes/:sid/fotos/:fid` | la imagen, con `Cache-Control: private, no-store` |
| POST | `/solicitudes/:sid/incorporar` | `{decisiones[{campo, accion, valor?, actualVisto}]}`. Devuelve 422 si las decisiones no valen y 409 si el expediente ha cambiado o la solicitud ya está incorporada |
| GET | `/pendientes` | expedientes con respuestas por revisar |

### Conductor

Ruta base `/api/public/driver`, con la cabecera `x-driver-token`.

| Método | Ruta | Notas |
|---|---|---|
| GET | `/solicitud` | Solo los campos pedidos, la referencia, quién firma y las matrículas a confirmar. Marca la solicitud como «abierta». |
| POST | `/fotos` | multipart `foto`. 403 si no se pidieron fotos; 415 si no es una imagen o es HEIC; 413 si pasa de 8 MB. |
| POST | `/respuesta` | `Idempotency-Key` obligatoria. Devuelve `{ok, recibidaAtMs, repetida}`. 409 si ya se respondió con otra clave. |

Un token que no existe, que ha caducado, que está revocado o cuyo taller o central está apagado devuelve **el mismo 404**.

---

## 6. Flujos

1. **Solicitar**:
   - el operador abre «Datos del conductor» y pulsa «Solicitar información al conductor»;
   - elige teléfono, idioma (solo los 5 traducidos), canal, preset o campos sueltos, mensaje y caducidad;
   - antes de enviar ve la vista previa con el texto exacto;
   - el envío sale simulado (por defecto) o real;
   - el enlace se muestra una sola vez, para copiarlo.
2. **Conductor**:
   - pantalla de seguridad: «solo en un lugar seguro» y botón al 112;
   - responde solo las preguntas que le han hecho;
   - el borrador se guarda en el móvil;
   - la confirmación aparece solo cuando el servidor ha guardado los datos.
   - **Solo ubicación**: el GPS se pide automáticamente, se confirma en el mapa y se envía con un botón. Son 2 pulsaciones en total.
3. **Revisar e incorporar**:
   - cada campo sale como confirmado, aportado, discrepancia o sin respuesta;
   - las discrepancias llegan **sin decisión** y hay que resolverlas a mano;
   - si el expediente ha cambiado desde que se abrió la revisión, 409;
   - todo se aplica en una sola transacción y queda en el diario.

---

## 7. Seguridad (segunda auditoría)

Una fila por punto revisado. Junto a cada uno, la prueba que lo cubre:

| Punto | Estado | Cómo se comprueba |
|---|---|---|
| Entropía | 256 bits (`randomBytes(32)`, base64url) | `tokens.test.ts` |
| Almacenamiento | Solo SHA-256. El token en claro se devuelve una vez, al crearlo | Integración: el panel nunca devuelve `tokenHash` |
| Caducidad | 12 h por defecto y 72 h como máximo; se calcula al leer, sin depender de un barrido | Integración: caducado → 404 |
| Revocación | Inmediata; no se puede revocar lo ya respondido | Integración |
| Reenvío | Genera un token nuevo; el anterior deja de valer en el mismo UPDATE | Integración |
| Uso único | Una respuesta por solicitud (UNIQUE). Otra clave → 409 | Integración |
| Concurrencia | `SELECT … FOR UPDATE` al responder y al incorporar | Integración: dos respuestas a la vez → 200 + 409; dos incorporaciones a la vez → 200 + 409 y la nota se escribe una vez |
| Idempotencia | `Idempotency-Key` obligatoria. El reintento con la misma clave devuelve la misma confirmación | Integración: el reintento simultáneo recibe el mismo `recibidaAtMs` |
| Confirmación tras perder la conexión | El móvil reintenta con la misma clave (guardada en el borrador) y recibe «ya lo tengo» | Integración y punta a punta |
| Otro navegador o dispositivo | Ve «datos recibidos» y la hora, pero **no** los datos enviados, y no puede volver a enviar | Integración |
| Fuerza bruta | 60 lecturas y 30 escrituras por IP cada 10 min, y 40 por solicitud; 256 bits de espacio | Integración: 429 |
| Tokens en logs | El token va en el fragmento (`#`) y en una cabecera; el log `[REQ]` solo escribe la ruta | Punta a punta: 0 apariciones en el log |
| Datos en la URL | Ninguno: la URL pública es `/conductor#<token>` | — |
| Aislamiento | Ámbito sacado de la sesión, en el WHERE del adaptador **y** en la solicitud (tenant copiado). Fuera de ámbito → 404 | Integración: comprobado que fallan si se quita el filtro del adaptador |
| Tenant desde el cliente | Ignorado: sale del expediente | Integración: `tallerId` en el cuerpo no cambia nada |
| Respuesta pública | Sin costes, notas, cliente, ids internos ni tenant | Integración: busca una lista de valores prohibidos en el JSON |
| Cabeceras | `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex`, `nosniff` | Integración |

---

## 8. Fotos y almacenamiento

- **Privadas**. Bucket de documentos (`SUPABASE_DOCS_BUCKET`, o `DRIVER_BUCKET`).
  Nunca se copian a un bucket público. Se sirven **a través del servidor**, con la
  guarda y el ámbito del operador; no hay URLs firmadas que puedan circular.
- **Validación por contenido**: los primeros bytes deben ser JPEG, PNG o WEBP. No
  vale con la extensión ni con lo que diga el navegador.
- **HEIC/HEIF (Fase 1.2)**: la foto se prepara **en el móvil** antes de
  subirla (`src/modules/driver/fotoCliente.ts`). El navegador la decodifica, la
  endereza, la reduce a 2000 px y la pasa a JPEG con un canvas, que no copia el
  EXIF. Safari (iPhone) sabe decodificar HEIC, así que **sale convertida**. Si
  el navegador no sabe (Chrome en Android con fotos HEIF), aviso y propuesta de
  usar «Hacer foto», que siempre da JPEG. El servidor sigue rechazando HEIC
  crudo: `sharp` no lo lee y no se guarda nada sin limpiar.
  - **Alternativa en servidor, no incorporada**: `heic-convert`/`libheif-js`
    (libheif en WebAssembly, unos 2–3 MB, sin binarios nativos). Permitiría
    aceptar HEIC de cualquier navegador. No se añade sin autorización: es una
    dependencia nueva. Sube la memoria del proceso al convertir; el servicio de
    producción es plan Standard (2 GB de RAM, 1 CPU; confirmado el 05/12/2026),
    así que la capacidad no es el impedimento, pero sí lo sería en un servicio
    gratuito de 512 MB como el de staging.
  - **No probado en un iPhone físico** (§4 del documento del piloto, fila 10).
- **Limpieza y compresión**: se gira según el EXIF, se reduce a 2000 px de lado
  como mucho y se guarda en JPEG **sin metadatos** (sin GPS, sin modelo de móvil
  y sin fecha). Comprobado con una foto que llevaba GPS y modelo en el EXIF.
- **Límites**: 8 MB por foto y 6 por solicitud. Una foto repetida (misma huella
  del original) devuelve la que ya estaba.
- **Huérfanas**: cada 6 horas se borran las fotos de solicitudes **sin respuesta**
  revocadas o caducadas hace más de 7 días.
- **Acceso desde otro tenant**: 404 (integración).

**Política de conservación (pendiente de decidir).** Propuesta:

- conservar las fotos de solicitudes contestadas mientras exista el expediente;
- borrarlas a los 2 años del cierre, igual que la documentación del expediente;
- borrar a los 30 días las fotos de respuestas descartadas por completo.

Implementarlo es un barrido como el de huérfanas.

**Almacenamiento público existente (auditoría, sin cambios).** Las fotos de las
asistencias (`roadside/…` en `SUPABASE_ROADSIDE_BUCKET`) se suben con URL
pública. El panel ya las sirve firmadas (`firmarEnFilas`), pero la URL pública
sigue funcionando para quien la tenga. Propuesta compatible:

1. Hacer el bucket privado en Supabase. Lo que ya se sirve firmado no cambia.
2. Revisar antes los sitios que guardan o mandan la URL pública: informes PDF,
   WhatsApp de seguimiento y la IA de lectura de matrícula.
3. Migrarlos a URL firmada, uno por PR.

---

## 9. Almacenamiento en el dispositivo

| Requisito | Cómo se cumple |
|---|---|
| Caducidad | Cada borrador caduca a las 24 h o con el enlace, lo que llegue antes. Al leerlo caducado, se borra |
| Al completar | Se borra en cuanto el servidor confirma (también con «ya respondida») |
| Sin mezclar solicitudes | Una clave por solicitud (`mobilink-driver:` + 12 caracteres del token) |
| Datos mínimos | Valores escritos, clave de idempotencia e **ids** de foto. Ni imágenes ni nombres de fichero |
| Dispositivos compartidos | Al abrir cualquier enlace se barren los borradores caducados de **todas** las solicitudes |
| Preferencia de tema | `mobilinkDriverTema` (sol o noche). No es un dato personal |

Lo prueban las pruebas de `src/modules/driver/driver.test.ts`.

---

## 10. Información estructurada del conductor

### Los cuatro niveles

| Nivel | Dónde vive |
|---|---|
| 1. Lo que aporta el conductor (original) | `driver_respuestas.datos`. **No se modifica nunca**, aunque se corrija después |
| 2. Lo validado por el operador | `driver_respuestas.decisiones`: aceptar, corregir con su valor, o descartar; quién y cuándo |
| 3. Datos operativos del expediente | Las columnas existentes de cada sistema, solo para lo aceptado |
| 4. Información interna de Mobilink | No pasa por este módulo; ni se lee ni se publica |

### Correspondencia con los campos existentes

No se crea ninguna columna nueva en las tablas de negocio.

| Dato del conductor | Assist (`roadside_assistances`) | Central (`connect_assistances`) |
|---|---|---|
| Ubicación y precisión GPS | `latitude`, `longitude`, `address`, `googleMapsUrl` (la precisión queda en el nivel 1) | `latitude`, `longitude`, `address` |
| Carretera, km y sentido | — (nota) | **`locationDetails.road/km/direction`**, el campo que ya existe; se conserva `placeRef` |
| Matrícula de la tractora | `plate` | `vehicle.plate` |
| Matrícula del remolque | `plateRemolque` | `vehicle.trailerPlate` |
| Nombre del conductor | `conductorNombre` | — (nota) |
| Tipo de vehículo, tipo de incidencia, estado de movilidad, zona peligrosa, heridos, carga, ADR, posición de rueda, simple o gemela, medida, observaciones | — (nota en `notes`) | — (nota en `description`) |

### Propuesta definitiva (Fase 1.2, pendiente de autorizar: es una tabla nueva)

**Tabla `driver_datos_expediente`.** Es del módulo; no toca las tablas de
negocio. Guarda una fila por dato y expediente: lo que dijo el conductor, lo
que decidió el operador y su procedencia.

| Columna | Contenido |
|---|---|
| `sistema`, `expedienteId`, `tenantId` | De qué expediente es (igual que en `driver_solicitudes`) |
| `campo` | Del catálogo cerrado: `tipoIncidencia`, `tipoVehiculo`, `puedeCircular`, `zonaPeligrosa`, `heridos`, `vehiculoCargado`, `mercanciasPeligrosas`, `posicionNeumatico`, `ruedaGemela`, `medidaNeumatico`, `ubicacion`, `puntoCarretera`, `matricula`, `matriculaRemolque`, `nombreConductor`, `observaciones` |
| `valorAportado` jsonb | **Lo que dijo el conductor**, tal cual. Copia de `driver_respuestas.datos`, que sigue siendo la fuente original |
| `valorValidado` jsonb | **Lo que dio por bueno el operador**: lo mismo, o su corrección |
| `codigoCatalogo` | Cuando hay catálogo: el código de `connect_service_types` o `connect_vehicle_types` (Central), o el de los tipos de asistencia del back office (Assist) |
| `estado` | `aceptado`, `corregido` o `descartado` |
| `origen` | `conductor` (Fase 1). Preparado para `operador` y `llamada` (Fase 2) |
| `solicitudId`, `respuestaId` | Procedencia exacta |
| `validadoPor`, `validadoAtMs` | Quién y cuándo |
| `vigente` boolean | El último valor validado de ese campo en ese expediente. Al validar uno nuevo, el anterior pasa a `false`, sin borrarse |

**Por qué una tabla y no una vista.** Una vista sobre
`driver_respuestas.decisiones` no se puede indexar por campo. Una tabla
permite filtrar («asistencias con ADR», «con remolque cargado») sin leer jsonb,
y guardar `codigoCatalogo` y `vigente`.

**Qué se deja de escribir en la nota.** Con la tabla, la nota de `notes` o
`description` pasa a ser **un resumen legible y opcional** (configurable). La
fuente de verdad estructurada es la tabla.

**Fotos y documentos.** Siguen en `driver_archivos`, privados. La propuesta
añade `driver_archivos.validada` (aceptada o descartada en la revisión) y su
procedencia (`solicitudId`), para que el expediente enseñe solo las aceptadas.

**Los cuatro niveles quedan así:**

1. `valorAportado` — lo que aportó el conductor.
2. `valorValidado` y `estado` — lo validado por el operador.
3. Las columnas de siempre del expediente (ubicación, matrícula…) —
   los datos operativos, solo con lo aceptado.
4. Nada interno de Mobilink entra en esta tabla; el portal no la lee.

**Migración.** `CREATE TABLE IF NOT EXISTS` en `server/driver/schema.ts`,
aditiva y solo con el módulo encendido. **No se crea hasta autorizarla.**

---

## 11. Experiencia de uso

Revisada con emulación de iPhone 13 (Safari/WebKit no disponible: Chromium con
el perfil del iPhone) y de Pixel 7 (Chrome Android). **No se ha probado en
dispositivos físicos.**

| Punto | Resultado |
|---|---|
| Botones | Al menos 56 px de alto, a lo ancho y con la acción principal abajo (al alcance del pulgar) |
| Luz solar | **Modo sol**: fondo blanco, texto negro y bordes de 2–3 px. Se recuerda en el móvil |
| Pulsaciones y tiempos (Fase 1.2, automatizado, sin tiempo de pensar) | Solo ubicación: **2 pulsaciones**, 0,3 s con buena red y 4,7 s en 3G rápida. Solo matrícula (confirmar): **3**, 0,2 s / 4,7 s. Solo foto (cámara, 12 MP): **3**, 0,5 s / 5,9 s. El GPS se pide sin pulsar nada |
| GPS denegado | Aviso claro y campo para escribir la ubicación |
| Ubicación manual | Texto libre, más carretera, km y sentido si se piden |
| Conexión lenta | Antes, ~19–24 s en 3G lenta. Con la entrada propia (PR #872): **3,4 s en 3G rápida** y 10,9 s en 3G lenta, sin compresión. Producción comprime con Brotli (ver `docs/mobilink-driver-rendimiento.md`) |
| Recuperación | Borrador y clave de idempotencia: corte de red → datos intactos → reintento seguro |
| Fotos | «Hacer foto» abre la **cámara directamente** (`capture`). «Elegir de la galería» va aparte |
| Campos | Solo los pedidos. Sin pasos intermedios |
| Idiomas | es, ca, en, fr, pt. Los otros cinco no se ofrecen, ni en el portal ni en el panel |

---

## 12. WhatsApp y SMS: configuración, plantillas y prueba controlada

> **Nada de esto está activado.** `DRIVER_ENVIO_REAL` sigue sin definir.

### 12.1 Variables

| Variable | Valor | Notas |
|---|---|---|
| `DRIVER_ENVIO_REAL` | `1` | Freno general del envío real |
| `DRIVER_CANAL_SMS` | `1` | Activa el SMS |
| `DRIVER_CANAL_WHATSAPP` | `1` | Activa WhatsApp. Necesita la plantilla |
| `DRIVER_WHATSAPP_CONTENT_SID` | `HX…` | SID de la plantilla aprobada (Twilio Content API) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | — | Ya existen |
| Remitente de WhatsApp | — | El de siempre (`numeroWhatsAppEmisor()`, `core/twilio.ts`) |
| `TWILIO_SMS_FROM` | — | Remitente de SMS (ya existe; lo usan las altas de operario). Un alfanumérico tipo «Mobilink» solo si el país lo permite; en España sí, con registro |
| `PUBLIC_APP_URL` | `https://mobilink-solutions.com` | Dominio de los enlaces. Si no es un dominio propio, se usa ese canónico |
| `DRIVER_FIRMA_ASSIST` | `Mobilink Assist` | Quién firma en Assist. En Central firma el nombre del centro |

### 12.2 Plantillas para Meta

Para cada idioma activo hay que crear una plantilla con el mismo nombre en Twilio
Content Template Builder y mandarla a aprobar.

- Nombre: `mobilink_driver_solicitud`. Categoría **Utility**.
- Variables: `{{1}}` quién lo pide y `{{2}}` el enlace completo.

| Idioma | Cuerpo propuesto |
|---|---|
| es | `{{1}} necesita unos datos de tu asistencia en carretera. Rellénalos aquí: {{2}}` <br> `Solo cuando estés en un lugar seguro. Emergencias: 112.` |
| ca | `{{1}} necessita unes dades de la teva assistència en carretera. Omple-les aquí: {{2}}` <br> `Només quan siguis en un lloc segur. Emergències: 112.` |
| en | `{{1}} needs some details about your roadside assistance. Fill them in here: {{2}}` <br> `Only when you are somewhere safe. Emergencies: 112.` |
| fr | `{{1}} a besoin de quelques informations sur votre assistance routière. Complétez-les ici : {{2}}` <br> `Uniquement lorsque vous êtes en sécurité. Urgences : 112.` |
| pt | `{{1}} precisa de alguns dados da sua assistência em estrada. Preencha-os aqui: {{2}}` <br> `Apenas quando estiver num local seguro. Emergências: 112.` |

Hoy el código usa **un** `DRIVER_WHATSAPP_CONTENT_SID`. Con varios idiomas habrá
que pasar a un SID por idioma (`DRIVER_WHATSAPP_CONTENT_SID_ES`, `…_CA`, …).
Es un cambio pequeño, pendiente para cuando estén aprobadas.

Meta rechaza las plantillas «Utility» con un enlace acortado o genérico.
`{{2}}` debe ser el dominio propio, no `onrender.com`.

### 12.3 Callbacks de entrega

Hoy el módulo **no** pide `statusCallback`: el panel enseña «Enviado» con el
SID de Twilio, no «Entregado».

- Opción A: añadir `statusCallback` a `/api/whatsapp/status`. Va unida al PR
  #870 (firma) y a una columna de estado en `driver_solicitudes`.
- Opción B: consultar el estado a Twilio, como ya hace `core/entregaSms.ts`
  con los SMS de alta.

Se recomienda la B: no depende de la firma ni toca el webhook existente.

### 12.4 Entorno de pruebas

- **Simulación** (por defecto): todo funciona salvo el envío; el enlace se copia
  desde el panel.
- **Sandbox de WhatsApp de Twilio**: solo para números que se hayan unido al
  sandbox. Permite texto libre sin plantilla. Requiere apuntar el remitente al
  número del sandbox **solo en un entorno de pruebas**, nunca en producción.

### 12.5 Procedimiento de prueba controlada (NO ejecutado)

1. Elegir **un** número de móvil autorizado y apuntarlo aquí:
   `______________`.
2. En producción, con autorización: `DRIVER_ACTIVO=1`,
   `VITE_DRIVER_ACTIVO=1` y `DRIVER_ASSIST_TALLERES=<taller de pruebas>`.
   Sin envío real.
3. Crear una asistencia de prueba en ese taller y una solicitud con el canal
   «Copiar enlace». Abrir el enlace en el móvil autorizado y recorrer el flujo.
4. `DRIVER_ENVIO_REAL=1` + `DRIVER_CANAL_SMS=1`. Mandar **un** SMS al número
   autorizado y comprobar la recepción, el enlace y el registro.
5. Con la plantilla aprobada: `DRIVER_CANAL_WHATSAPP=1` y repetir con WhatsApp.
6. Volver a `DRIVER_ENVIO_REAL` sin definir hasta decidir la activación
   general.

---

## 13. Pruebas

Todas ejecutadas en esta rama.

| Fichero | Tipo | Pruebas |
|---|---|---|
| `server/driver/campos.test.ts` | unitaria | catálogo, validación, campos estructurados |
| `server/driver/tokens.test.ts` | unitaria | token, estados, mensaje, imágenes, ámbito |
| `server/driver/comparar.test.ts` | unitaria | marcas y decisiones |
| `server/driver/activacion.test.ts` | unitaria | interruptores y canales |
| `server/driver/aislamiento.http.integration.test.ts` | integración HTTP contra PostgreSQL de pruebas | aislamiento, público, activación, canales, concurrencia, fotos (EXIF, HEIC, huérfanas), `locationDetails`, idiomas, límite de peticiones |
| `src/modules/driver/driver.test.ts` | unitaria del frontend | borrador (caducidad, barrido, no mezclar), idiomas, decisiones |

Total del módulo: **95 pruebas** (79 de servidor, de ellas 27 de integración
por HTTP, y 16 del frontend), todas en verde.

**Punta a punta, con emulación (Playwright)**:

- servidor real contra la base de pruebas;
- portal en iPhone 13 y Pixel 7: solo ubicación, datos completos con el GPS
  denegado, modo sol, foto, catalán y 3G lenta;
- componente real del operador: historial, solicitar con vista previa y revisión.

---

## 14. Compatibilidad y no regresión

Comprobado, no supuesto:

| Comprobación | Resultado |
|---|---|
| Rutas del módulo con `DRIVER_ACTIVO` sin definir | Misma respuesta que `main` (*fallback* SPA) en las tres rutas probadas |
| Capturas del panel (`/`, `/conductor#…`, `/seguimiento/:token`, `/connect-pro`), `main` frente a la rama apagada | **Idénticas píxel a píxel**, y 0 peticiones al módulo |
| Esquema con el módulo apagado | No se crean las tablas `driver_*` |
| Suite completa, `main` (referencia, sin cambios) | 9288 pasan, 3 fallan: 2 de caja (*timeout* de PDF y Excel) y 1 de Self Storage (intermitente) |
| Suite completa, esta rama | 9384 pasan, 2 fallan: las mismas 2 de caja |
| Pruebas que pasan en `main` y no en la rama | **0** |

Cambios fuera de `server/driver` y `src/*/driver`, todos inertes con el módulo apagado:

- `server/index.ts`: montaje y esquema, condicionados a `DRIVER_ACTIVO`.
- `server/eventlog/tipos.ts`: dos tipos nuevos en el vocabulario. Aditivo.
- `src/components/TimelineAsistencia.tsx`: el color de esos dos tipos.
- `src/App.tsx`, `RoadsideAssistanceView.tsx` y `connectpro/pages/FichaAsistencia.tsx`:
  piezas condicionadas a `VITE_DRIVER_ACTIVO`.
- `tsconfig.server.json`: añade `server/driver/**`.

**Límite de la comprobación.** Las vistas del panel que exigen sesión no se han
podido capturar en `main` frente a la rama: no hay Supabase en este entorno. Su
equivalencia se apoya en que cada pieza nueva está detrás de `DRIVER_UI &&`.

---

### Fallos preexistentes de caja (no se tocan)

`server/cash/cash.integration.test.ts`, el bloque «ingresos bancarios»:
- «posición global: la caja más lo pendiente de ingresar, pieza a pieza»;
- «posición global en PDF: las mismas cifras que la pantalla…»;
- «posición global en Excel: las mismas cifras…».

Las tres se quedan sin tiempo (límite de 5 s por prueba).

- **Fallan igual en `main` puro**: comprobado el 05/12/2026 ejecutando solo
  ese fichero sobre `origin/main` (3 fallan, 251 pasan).
- Ni Mobilink Driver ni los PR de seguridad tocan `server/cash`.
- Lo más probable es la base de pruebas: acumula datos de ejecuciones
  anteriores y esas consultas recorren todas las cajas. **No se ha
  investigado ni modificado** el módulo de caja: queda para su responsable.

**Integración conjunta de la Fase 1.3** (05/12/2026, local, sin subir): main +
#868 + #869 + #875 + #876 + #871 + #873 + #870 + #867 + #872 + #874.
- Solo dos conflictos, de líneas `import` en `server/index.ts`. Se
  conservaron las dos.
- Tipos del panel y del servidor, build apagado (sin `conductor.html`) y
  build encendido (con él): en verde.
- **Suite completa: 9482 pasan, 3 fallan** (las tres de caja de arriba) y 54
  se omiten.

## 15. Riesgos residuales y pendientes

1. **Carga en 3G**: resuelta en el PR **#872** (entrada propia, 336 kB en lugar
   de ~2,3 MB), **pendiente de autorizar** porque toca `vite.config.ts`. Sin él,
   el portal sigue cargando el panel entero (unos 7 s en 3G rápida).
2. **Dispositivos físicos**: no probados. Falta una prueba con Safari real en
   iPhone y con Chrome en Android, sobre todo de la cámara y del GPS.
3. **HEIC**: convertido en el móvil cuando el navegador sabe leerlo (Safari).
   Si no, aviso y cámara. Falta comprobarlo en dispositivos físicos.
4. **Assist sin taller**: con `DRIVER_ASSIST_TALLERES=<id>`, las asistencias sin
   taller (hoy la mayoría, PR #871) quedan fuera salvo que se añada `sin`.
5. **Seguimiento público de Assist**: mientras no se mergee el #868, lo que se
   anote en `notes` se ve en el enlace de seguimiento. **Recomendación: no
   activar Mobilink Driver en Assist hasta mergear el #868.**
6. **WhatsApp**: hace falta la plantilla aprobada; hay un solo SID de plantilla (§12.2).
7. **Conservación de fotos**: pendiente de decidir (§8).
8. **Estado de entrega del mensaje**: no se consulta (§12.3).

---

## 16. Fase 2 (diseño, sin implementar)

**Objetivo.** El conductor llama, el operador escribe su teléfono y le manda
el enlace **sin crear antes la asistencia**. La asistencia se crea después,
revisada y con los servicios de siempre.

### ¿Sirve `driver_solicitudes`?

Sí, sin un modelo paralelo de «presolicitudes». Cambios aditivos:

- `expedienteId` pasa a admitir NULL. Hay que quitar el NOT NULL, lo que requiere
  una migración versionada; es compatible porque solo se relaja.
- Columna `origen`: `expediente` (Fase 1) o `llamada` (Fase 2).
- Columna `expedienteCreadoId`: la asistencia que se creó a partir de ella.
- El **tenant** se fija al crear la solicitud, a partir de la sesión del
  operador (su taller o su centro). Nunca lo decide el conductor.
- Permiso `crear` en la solicitud.

### Flujo

1. **Panel → «Nueva solicitud por teléfono»**: teléfono, idioma, preset (por
   defecto ubicación + matrícula + incidencia). Se crea la solicitud con
   `origen=llamada`.
2. El conductor responde con el mismo portal y el mismo token.
3. **Bandeja**: en la lista de activas de cada producto, marcada «Por validar»,
   como en el boceto aprobado. No es una bandeja aparte.
4. **Revisión**: los mismos campos con sus marcas. «Crear asistencia» llama al
   **servicio de creación existente**:
   - Assist: la misma lógica de `POST /api/roadside-assistances`, extraída a una
     función sin cambiar su comportamiento;
   - Central: la misma que `POST /assistances` del backoffice.
   En los dos casos queda en **borrador o pendiente**, sin asignar proveedor ni
   técnico: crear la solicitud **no** moviliza a nadie.
5. Tras crearla, la solicitud pasa a `incorporada` con `expedienteCreadoId`.

### Casos previstos

| Caso | Tratamiento |
|---|---|
| Abandonadas | Caducan como hoy. A las 24 h salen de la bandeja; sus fotos, por el barrido de huérfanas |
| Duplicadas | Al revisar, aviso si hay otra solicitud abierta o una asistencia activa con el mismo teléfono o la misma matrícula en las últimas 24 h, con opción de **vincular** en lugar de crear |
| Identificar al cliente | Por el teléfono contra los clientes y contactos de Central (`connect_clients`, `connect_workshop_contacts`) y por el `solicitante` de Assist. Se **propone**; el operador confirma |
| Identificar el vehículo | Por la matrícula contra la flota conocida (TyreControl `tc_vehiculos`, en solo lectura). Se propone |
| Vincular a una asistencia existente | «Vincular a…»: la solicitud pasa a `origen=expediente` con ese `expedienteId` y sigue el flujo de la Fase 1 |
| Conversión idempotente | `UNIQUE (expedienteCreadoId)` más un bloqueo `FOR UPDATE` de la solicitud: dos pulsaciones crean **una** asistencia |
| Trazabilidad | `driver_eventos` (creada, respondida, convertida o vinculada) y `ASSISTANCE_CREATED` en el diario, con `via: mobilink_driver` |

---

## 17. Auditoría inicial (Fase 0)

Resumen; el detalle está en el historial de este documento.

- **Reutilizado**:
  - el patrón de adaptadores (`dispatch/fuentes.ts`);
  - el diario común (`eventlog`);
  - el diseño de enlace seguro de las encuestas;
  - el limitador de peticiones e `ipDe`;
  - Twilio (`core/twilio.ts`);
  - las guardas de cada producto;
  - `getPublicAppBaseUrl`;
  - la paleta de la casa.
- **No reutilizado**:
  - el `trackingToken`, porque no caduca, no se revoca y su seguimiento exponía la fila;
  - la sesión global de captura de WhatsApp, que es una sola a la vez.
- **Hallazgos de seguridad corregidos en PRs separados**:
  - **#868**: el seguimiento y el informe públicos devolvían la fila completa → lista blanca.
  - **#869**: el historial y otras 22 rutas de Central Pro no comprobaban el centro de control.
  - **#870**: dos callbacks de estado de Twilio sin firma → firma en modo registro, con paso a exigir.
  - **#871**: asistencias creadas sin taller → regla inequívoca y propuesta de regularización.

---

## 18. Decisiones tomadas sin aprobación expresa

1. **Activación**: variables de entorno, ajuste por centro en `settings` y
   lista de talleres. No `app_licencias`, que exigiría una migración (§2).
2. **Interruptor del panel en build** (`VITE_DRIVER_ACTIVO`), además del del
   servidor, para que apagado no salga ni una petición.
3. **HEIC rechazado**, en lugar de guardarlo con sus metadatos.
4. **Fotos a 2000 px en JPEG calidad 82**, sin EXIF.
5. **Barrido de huérfanas** a los 7 días de caducar, cada 6 h.
6. **Borrador**: caduca a las 24 h como mucho.
7. **Campos nuevos**: carretera/km/sentido, tipo de vehículo, rueda simple o
   gemela y zona peligrosa. El punto kilométrico va a `locationDetails` en
   Central, el campo equivalente que ya existía.
8. **Idioma no traducido** → 422 en el servidor; además, no se ofrece.
9. **Envío real con un canal apagado** → 422, no se simula en silencio.
10. **Expediente cerrado**: no se piden ni se incorporan datos.
11. **Lo ya respondido no se revoca**: se revisa o se descarta campo a campo.
