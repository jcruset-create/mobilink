# Mobilink Driver — portal de solicitud de datos al conductor

Estado: **Fase 1 (MVP) implementada en rama, sin desplegar.** Envío de mensajes
en **modo simulado** por defecto.

Índice:

1. Auditoría (Fase 0)
2. Arquitectura
3. Decisiones
4. Modelo de datos
5. Contratos de la API
6. Flujos
7. Seguridad
8. Integraciones y configuración
9. Pruebas
10. Estado, pendientes y riesgos
11. Plan para las fases siguientes y la APK

---

## 1. Auditoría (Fase 0)

Qué había antes de empezar. Todo verificado leyendo el código y, para las
cifras, con consultas de solo lectura a producción.

### Lo que existía y se ha reutilizado

| Pieza | Dónde | Cómo se usa aquí |
|---|---|---|
| Patrón de adaptadores por sistema | `server/dispatch/fuentes.ts` | Mismo patrón en `driver/adaptadores.ts` |
| Diario común de la asistencia | `server/eventlog/` (`registrarEvento`) | Hitos de la solicitud. Se añaden dos tipos: `DRIVER_INFO_RECEIVED` y `DRIVER_INFO_INCORPORATED`. La creación usa `INFORMATION_REQUESTED`, que ya existía |
| Enlace público seguro | Encuestas: `satisfaction/servicio.ts`, `publico.ts` | Mismo diseño de token (aleatorio, hash en la base, caducidad) |
| Limitador de peticiones e IP fiable | `satisfaction/rateLimit.ts`, `satisfaction/ipCliente.ts` | Se reutilizan tal cual, con claves propias (`drv:`) |
| Cliente de Twilio | `server/core/twilio.ts` | Envío real de SMS y WhatsApp |
| Subida de ficheros | `multer`, Supabase Storage | Fotos a un bucket **privado** (el de documentos) |
| Guardas | `requireSupervisorRole` + `getAssistPanelUser` (Assist), `requireConnectRole` (Central) | Una por producto |
| URL pública | `getPublicAppBaseUrl` (`index.ts`) | Construye el enlace |
| Estilo del portal público | `SatisfactionPublicPage.tsx` y la paleta de `flutter_app/lib/theme/app_theme.dart` | Portal móvil oscuro con amarillo de marca |

### Lo que existía y NO se ha usado, y por qué

- **`trackingToken`** de `roadside_assistances`: es un UUID sin caducidad ni
  revocación, y `GET /api/roadside-tracking/:token` devuelve casi toda la fila
  (notas, solicitante, teléfono). Darle además permiso de escritura juntaría
  dos permisos en un valor que ya circula sin fecha de fin.
- **Sesión global de captura de WhatsApp** (`core/whatsappCapture.ts`): es una
  sola a la vez. No sirve para varias solicitudes simultáneas y no se toca.
- **`assistance_drafts`** (bandeja de WhatsApp): no tiene conversión a
  asistencia. Es de la Fase 2.

### Hallazgos que NO se han tocado (fuera de alcance, para decidir)

1. `GET /api/roadside-tracking/:token` devuelve la fila casi entera de la
   asistencia: notas internas, solicitante y teléfono.
2. `POST /api/whatsapp/status` (callback de Twilio) no valida la firma.
3. `GET /api/connect/bo/assistances/:id/timeline` no filtra por centro de
   control. Cualquier usuario de Connect puede leer el historial de estados de
   una asistencia de otra central si conoce el id.
4. `POST /api/roadside-assistances` no fija `tallerId` ni `origen`. Muchas
   asistencias quedan con `tallerId` nulo, y entonces solo las ve un
   administrador.

### Lo que no existía

No había portal para el conductor, ni i18n en ningún sitio, ni uso de
`navigator.geolocation`, ni tablas de conductores, flotas o pólizas.

---

## 2. Arquitectura

```
                 ┌───────────── Panel Assist ─────────────┐   ┌──────── Central Pro ────────┐
                 │ DatosConductor (sistema="assist")      │   │ pestaña «Conductor»          │
                 └──────────────┬─────────────────────────┘   └──────────────┬──────────────┘
                   /api/driver/assist (requireSupervisorRole)   /api/connect/bo/driver (requireConnectRole operator)
                                └───────────────┬────────────────────────────┘
                                       createDriverOperadorRouter
                                                │  ámbito = sesión
                                       driver/servicio.ts ── registrarEvento (diario común)
                                                │
                          ┌─────────────────────┴────────────────────┐
                 adaptadorAssist                            adaptadorCentral
               roadside_assistances                      connect_assistances
                                                │
                             driver_solicitudes / respuestas / archivos / eventos

 Conductor (móvil) ── /conductor#<token> ── /api/public/driver (x-driver-token, sin sesión)
```

| Fichero | Qué hace |
|---|---|
| `server/driver/campos.ts` | Catálogo cerrado de campos, presets y validación de la respuesta (puro) |
| `server/driver/tokens.ts` | Token, hash, permisos, estados y caducidad (puro) |
| `server/driver/comparar.ts` | Compara lo del conductor con el expediente y revisa las decisiones (puro) |
| `server/driver/mensaje.ts` | Texto del mensaje en 10 idiomas y URL del portal (puro) |
| `server/driver/ambito.ts` | Ámbito a partir de la sesión (puro) |
| `server/driver/adaptadores.ts` | Lectura y escritura de cada expediente, con el ámbito en el WHERE |
| `server/driver/servicio.ts` | Casos de uso del operador y del conductor |
| `server/driver/envio.ts` | Envío simulado o por Twilio |
| `server/driver/almacen.ts` | Validación de imágenes por contenido y almacenamiento privado |
| `server/driver/router.ts` | Rutas públicas y de operador |
| `server/driver/index.ts` | Montaje y guardas de cada producto |
| `server/driver/schema.ts` | Tablas (`prepararEsquema("Mobilink Driver")`) |
| `src/pages/DriverPortalPage.tsx` | Portal del conductor |
| `src/modules/driver/i18n.ts` | Diccionarios del portal |
| `src/modules/driver/borrador.ts` | Borrador local y clave de idempotencia |
| `src/modules/driver/campos.ts` | Etiquetas y lógica de decisiones del panel |
| `src/components/driver/DatosConductor.tsx` | Bloque de la ficha, con los modales de solicitar y revisar |

---

## 3. Decisiones

Las tomé yo, sin aprobación previa. Todas se pueden cambiar.

1. **Rama de desarrollo**: `claude/mobilink-assist-qa9wfr`. PR abierto y **sin
   merge**.
2. **El token va en el fragmento (`#`), no en la ruta.** No llega a los logs de
   Render ni al `Referer`. La página lo manda en la cabecera `x-driver-token`.
3. **Enlace de un solo uso**: una respuesta por solicitud. Si falta algo, se
   crea otra solicitud.
4. **Reenviar genera un enlace nuevo** e invalida el anterior. Al guardar solo
   el hash, no existe «el mismo enlace» que reenviar.
5. **Caducidad**: 12 h por defecto, entre 1 h y 72 h.
6. **Dónde se incorpora cada dato**:

   | Campo | Assist | Central |
   |---|---|---|
   | ubicación | `latitude`, `longitude`, `address`, `googleMapsUrl` | `latitude`, `longitude`, `address` |
   | matrícula | `plate` | `vehicle.plate` |
   | matrícula del remolque | `plateRemolque` | `vehicle.trailerPlate` |
   | nombre del conductor | `conductorNombre` | — (va a la nota) |
   | resto de campos | se añaden a `notes` en un bloque con fecha | se añaden a `description` |

   En Central, la nota va a la descripción porque es lo que lee el taller
   asignado, y lo que trae el conductor (avería, si puede circular…) es
   operativo.
7. **Las fotos se quedan en el módulo**, en un bucket privado. Se ven desde la
   revisión y **no se copian** a `roadside_assistance_files`, porque esos
   ficheros están en un bucket público.
8. **Expediente cerrado** (finalizada, cancelada o llegada a taller en Assist;
   finished o cancelled en Central): no se pueden crear solicitudes ni
   incorporar datos.
9. **Ámbito de Assist**, con el mismo criterio que la lista de asistencias:
   - administrador: ve todas;
   - con taller: solo las de su taller;
   - sin taller y sin ser administrador: ninguna;
   - token de administrador del panel sin sesión: todas.
10. **Ámbito de Central**: el superadministrador ve todo. El resto, solo su
    centro. Un usuario sin centro no ve nada, que es más estricto que algunas
    rutas antiguas del backoffice.
11. **Idiomas activos en el portal**: es, ca, en, fr y pt. Los otros cinco (de,
    it, ro, pl, ar) están declarados y caen al inglés. El árabe se maquetará
    RTL cuando tenga su diccionario. El SMS sí sale en los 10 idiomas.
12. **Mensaje mínimo**: el SMS o WhatsApp no lleva matrícula, dirección ni
    cliente.
13. **Límite**: 20 solicitudes por expediente cada 24 h.

---

## 4. Modelo de datos

Son tablas nuevas. No se ha añadido ninguna columna a las tablas de negocio.

**`driver_solicitudes`**

| Columna | Contenido |
|---|---|
| `id` | |
| `tokenHash` | único |
| `sistema` | assist o central |
| `expedienteId` | |
| `tenantId` | taller o centro de control |
| `campos`, `permisos` | jsonb |
| `telefono`, `nombreContacto`, `idioma`, `canal`, `mensaje` | |
| `estado` | pendiente, abierta, respondida, incorporada o cancelada. «Caducada» se calcula al leer, no se guarda |
| `creadaPor`, `creadaPorId` | |
| `creadaAtMs`, `expiraAtMs`, `abiertaAtMs`, `respondidaAtMs`, `incorporadaAtMs` | |
| `revocadaAtMs`, `revocadaPor` | |
| `envioEstado`, `envioSid`, `envioError`, `envioAtMs` | |
| `versionToken` | |

**`driver_respuestas`**: `solicitudId` (único), `idempotencyKey`, `datos`
(jsonb, solo los campos pedidos), `ignorados`, `recibidaAtMs`, `decisiones`,
`incorporadaPor`, `incorporadaAtMs`.

**`driver_archivos`**: `solicitudId`, `ruta` (en el bucket privado), `mime`,
`bytes`, `sha256`. La pareja (`solicitudId`, `sha256`) es única.

**`driver_eventos`**: `solicitudId`, `tipo`, `actor`, `detalle`, `atMs`.
Solo se añaden filas.

---

## 5. Contratos de la API

### Operador

Las rutas son las mismas en `/api/driver/assist` y en `/api/connect/bo/driver`.
Todo lo que queda fuera del ámbito de quien pregunta devuelve **404**.

| Método | Ruta | Cuerpo / respuesta |
|---|---|---|
| GET | `/expedientes/:id/contexto` | referencia, firma, teléfono, nombre, cerrado, presets, idiomas activos, envío real activado |
| POST | `/expedientes/:id/vista-previa` | `{idioma, mensaje, horas}` → `{texto}`, con el enlace tapado |
| GET | `/expedientes/:id/solicitudes` | `{data: Solicitud[]}`, con el teléfono enmascarado y sin hash |
| POST | `/expedientes/:id/solicitudes` | `{campos \| preset, telefono, nombreContacto, idioma, canal, mensaje, horas}` → 201 `{solicitud, enlace, envio}`. El enlace en claro solo se devuelve aquí |
| POST | `/solicitudes/:sid/revocar` | 409 si el conductor ya ha respondido |
| POST | `/solicitudes/:sid/reenviar` | `{canal?, horas?}` → `{solicitud, enlace, envio}` |
| GET | `/solicitudes/:sid/revision` | `{solicitud, respuesta, filas[{campo, marca, actual, aportado, tieneColumna}], fotos, eventos}` |
| GET | `/solicitudes/:sid/fotos/:fid` | La imagen, con `Cache-Control: private, no-store` |
| POST | `/solicitudes/:sid/incorporar` | `{decisiones[{campo, accion: aceptar \| corregir \| descartar, valor?, actualVisto}]}`. Devuelve 422 si las decisiones no valen y 409 si el expediente ha cambiado o ya estaba incorporado |
| GET | `/pendientes` | `{expedientes: id[]}` con respuestas por revisar |

### Público

Ruta base `/api/public/driver`, con la cabecera `x-driver-token`.

| Método | Ruta | Cuerpo / respuesta |
|---|---|---|
| GET | `/solicitud` | `{estado, campos, idioma, firma, referencia, mensaje, confirmar{matricula?, matriculaRemolque?}, expiraAtMs, recibidaAtMs, maxFotos}`. La primera lectura marca la solicitud como «abierta» |
| POST | `/fotos` | multipart con el campo `foto` → `{id, repetida}`. Devuelve 403 si no se pidieron fotos, 415 si no es una imagen y 413 si pasa de 8 MB |
| POST | `/respuesta` | cabecera `Idempotency-Key` y cuerpo `{datos}` → `{ok, recibidaAtMs, repetida}`. Devuelve 409 si ya se respondió con otra clave y 422 si los datos no valen |

Un token que no existe, que ha caducado o que está revocado devuelve **el
mismo 404** (`enlace_no_valido`).

---

## 6. Flujos

1. **Solicitar.** El operador abre la ficha y pulsa «Solicitar información al
   conductor». El teléfono y el nombre ya vienen rellenos con los del
   expediente. Elige el idioma, el canal (WhatsApp, SMS o solo copiar el
   enlace) y un preset (o marca los datos a mano), y puede añadir un mensaje.
   Ve la vista previa con el texto exacto que se enviará. Se crea la solicitud
   y se envía, o se simula el envío. El panel enseña el enlace una sola vez,
   para copiarlo.
2. **El conductor responde.**
   - Abre el enlace y ve la pantalla de seguridad (lugar seguro, llamar al 112).
   - Rellena solo las preguntas que se le han hecho: GPS con mapa y toque para
     corregir, confirmar la matrícula, botones grandes y fotos.
   - El borrador se guarda en el móvil mientras escribe.
   - Al enviar, la confirmación solo aparece cuando el servidor ha guardado los
     datos. Si se corta la red, los datos se quedan y el reintento usa la misma
     clave de idempotencia.
3. **Revisar e incorporar.** La ficha marca la solicitud como «Datos recibidos
   · por revisar».
   - La revisión muestra cada campo como confirmado, aportado, discrepancia o
     sin respuesta.
   - Por defecto se acepta lo confirmado y lo aportado, y se descarta lo que no
     se contestó. Las discrepancias llegan sin decisión y hay que resolverlas a
     mano.
   - Todo se incorpora en una sola transacción.
   - Queda anotado en el diario común de la asistencia y en `driver_eventos`.

---

## 7. Seguridad

- **Token**: 256 bits, en la base solo su SHA-256, con caducidad, revocación y
  rotación al reenviar. Lo que no tiene el formato exacto ni se busca en la
  base.
- **Permisos (alcance)**: `completar` siempre; `fotos` y `actualizar_ubicacion`
  solo si se piden esos campos. `seguimiento` y `crear` están reservados para
  fases posteriores. Lo que no se pidió se ignora y queda registrado en
  `ignorados`.
- **Tenant**: siempre sale del servidor. Se copia del expediente al crear la
  solicitud y se filtra dos veces, en la solicitud y en el expediente. El
  cuerpo de la petición nunca lo decide (hay prueba).
- **Minimización**: la respuesta pública solo lleva lo imprescindible. El
  mensaje no lleva datos del expediente. El panel enmascara el teléfono.
- **Límites de peticiones**:
  - lectura: 60 por IP cada 10 minutos;
  - escritura: 30 por IP cada 10 minutos;
  - 40 por solicitud cada 10 minutos.
- **Idempotencia**: `Idempotency-Key` obligatoria en la respuesta. Una foto
  repetida (mismo sha256) devuelve la que ya estaba.
- **Ficheros**: se validan por los primeros bytes (JPEG, PNG, WEBP o HEIC),
  con un máximo de 8 MB y 6 fotos. Van a un bucket privado y solo se sirven a
  través de la guarda del operador.
- **Cabeceras**: `Referrer-Policy: no-referrer`, `Cache-Control: no-store`,
  `X-Robots-Tag: noindex` y `nosniff`. Además, el portal pone
  `<meta name="referrer" content="no-referrer">`.
- **Logs**: el registro `[REQ]` solo escribe la ruta, y el token no va en
  ella. Comprobado en la prueba de punta a punta: el token aparece 0 veces en
  el log. El envío registra solo el teléfono tapado y el SID, nunca el texto.
- **Nada se sobrescribe sin decidirlo**:
  - las discrepancias exigen una decisión;
  - si el valor del expediente ha cambiado desde que se abrió la revisión
    (`actualVisto`), la incorporación da 409;
  - una solicitud solo se incorpora una vez.

---

## 8. Integraciones y configuración

| Variable | Para qué | Por defecto |
|---|---|---|
| `DRIVER_ENVIO_REAL` | `1` para enviar de verdad | sin definir, es decir, **simulado** |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` | Credenciales de Twilio (ya existen) | — |
| `TWILIO_SMS_FROM` | Remitente de los SMS (ya existe) | — |
| `DRIVER_WHATSAPP_CONTENT_SID` | Plantilla de WhatsApp aprobada por Meta, con dos variables: {{1}} quién lo pide y {{2}} el enlace | **pendiente**: sin ella, el WhatsApp real se rechaza con un motivo claro |
| `DRIVER_FIRMA_ASSIST` | Nombre que firma el mensaje en Assist | «Mobilink Assist» |
| `DRIVER_BUCKET` | Bucket privado para las fotos | `SUPABASE_DOCS_BUCKET` |
| `DRIVER_ALMACEN=disco` | Guarda las fotos en una carpeta temporal, solo para desarrollo sin Supabase | No se usa en producción |
| `PUBLIC_APP_URL` | Dominio del enlace (ya existe) | `https://mobilink-solutions.com` |

WhatsApp solo deja escribir texto libre a quien ha escrito en las últimas 24
horas. Por eso un conductor nuevo necesita la plantilla. El SMS no tiene esta
restricción.

---

## 9. Pruebas

Todas las cifras son de pruebas ejecutadas en esta rama.

| Fichero | Tipo | Qué cubre |
|---|---|---|
| `server/driver/campos.test.ts` | unitaria | Catálogo, validación, ignorados, fotos ajenas, límites |
| `server/driver/tokens.test.ts` | unitaria | Token, estados, caducidad, mensaje, imágenes por contenido, ámbito |
| `server/driver/comparar.test.ts` | unitaria | Marcas, discrepancias, conflicto por cambio, decisiones |
| `server/driver/aislamiento.http.integration.test.ts` | integración HTTP contra PostgreSQL de pruebas (16 casos) | Aislamiento entre talleres, entre centrales y entre productos; tenant que no se acepta del cuerpo; respuesta pública sin costes ni notas; 404 idéntico; rotación al reenviar; apertura; idempotencia; fotos; incorporación con conflicto; Central sin tocar los costes; límite de peticiones |
| `src/modules/driver/driver.test.ts` | unitaria del frontend | Borrador, clave de idempotencia, idiomas, decisiones del panel |

**Comprobación de las pruebas de aislamiento**: se quitó el filtro de tenant
del adaptador y fallaron las dos pruebas de expediente ajeno. Las de solicitud
ajena siguieron pasando porque las frena la segunda barrera, el tenant
guardado en la propia solicitud.

**Prueba de punta a punta** (manual, con Playwright): servidor real contra la
base de pruebas y portal en un iPhone 13 emulado. Recorrido completo:
seguridad, GPS, matrícula, foto, corte de red, recuperación del borrador,
confirmación, reapertura que vuelve a mostrar la confirmación (sin poder repetir el envío) y enlace falso.

Comando:

```bash
RUN_DB_TESTS=1 DATABASE_URL=postgres://…/mobilink_test SUPABASE_URL=https://dummy.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=dummy npx vitest run server/driver src/modules/driver
```

---

## 10. Estado, pendientes y riesgos

Hecho: la Fase 1 completa en la rama, sin desplegar y sin enviar ningún
mensaje real.

Pendiente:

- La plantilla de WhatsApp (`DRIVER_WHATSAPP_CONTENT_SID`) y decidir cuándo
  activar `DRIVER_ENVIO_REAL`.
- Los diccionarios de, it, ro, pl y ar del portal.
- Avisar a la lista de activas cuando llegue una respuesta (`/pendientes` ya
  existe; falta pintarlo en las listas).
- Mapa en la revisión: hoy se compara con enlaces a Google Maps.
- Decidir qué se hace con los 4 hallazgos de la auditoría (§1).

Riesgos:

- La primera vez que arranque en producción se crearán 4 tablas nuevas
  (`CREATE TABLE IF NOT EXISTS`, sin tocar las existentes).
- Assist: una asistencia sin `tallerId` solo la ve un administrador. Es el
  criterio de la lista, pero es un caso frecuente.
- La nota se añade a `notes` en Assist. El seguimiento público de Assist
  devuelve hoy `notes` (hallazgo 1), así que lo que aporte el conductor se
  vería en su propio enlace de seguimiento.

---

## 11. Plan para las fases siguientes y la APK

- **Fase 2 — solicitud sin expediente.** Un enlace o QR general crea un
  borrador «por validar» en la misma lista de activas, nunca en una bandeja
  aparte. Hace falta el permiso `crear` y que el tenant salga del enlace, no
  del conductor.
- **Fase 3 — seguimiento.** Permiso `seguimiento` en el mismo token, con una
  respuesta de lista blanca como la del seguimiento de OTF. No reutiliza
  `roadside-tracking`.
- **Fase 4 — QR del vehículo y enlaces permanentes.** Token por vehículo con
  rotación y revocación. Al usarse, emite un token de solicitud de un solo uso.
- **Fase 5 — APK Flutter.** Usará la misma API pública. Lo que se reutiliza:
  - el contrato de la API, tal cual;
  - las claves de `src/modules/driver/i18n.ts`, exportables a ARB;
  - la idempotencia por clave en el dispositivo.
