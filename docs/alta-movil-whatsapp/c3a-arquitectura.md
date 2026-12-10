# C3a · Captura WhatsApp v2 antes del alta: arquitectura definitiva

**Línea de trabajo:** «Mobilink Assist — Creación móvil y WhatsApp».
**Fecha:** 10/12/2026.
**Estado:** **implementado en el servidor** (rama `claude/optimistic-albattani-gew2f3-c3a`), apagado por defecto. Decisiones aprobadas el 10/12/2026: ver §13. Lo que se hizo de verdad y lo que queda, en §14 y §15. Sustituye a `captura-previa-al-alta.md` §3 donde se contradigan; las secciones 1 y 2 de ese documento (lo que hay hoy y sus problemas) siguen valiendo.

**Lo que ya has confirmado:**
- borradores en el servidor, con caducidad inicial configurable de 72 h;
- capturas conservadas 30 días;
- teléfonos autorizados configurables por operador;
- C3a antes de C2;
- la captura WhatsApp es la vía principal del alta rápida desde el iPhone;
- la captura tradicional se mantiene;
- se reutiliza Central Pro donde sea compatible, sin interferir.

---

## 1. Principios

1. **Nada se adivina.** Un mensaje solo entra en una captura si su remitente está autorizado en ella en el momento en que llegó. Si no, se queda sin asignar y lo asigna una persona.
2. **Nada se pierde.** Cada escritura que deba ir con otra va en su misma transacción, o se puede reconstruir siempre a partir de algo ya guardado. No hay estado solo en memoria.
3. **Cada operador ve lo suyo.** Borradores, capturas y mensajes sin asignar se filtran por usuario y ámbito en el servidor, no en el panel.
4. **La v1 no cambia.** Con el interruptor apagado, el webhook, la captura de Assist y la de Central Pro hacen exactamente lo de hoy. Con el interruptor encendido, cambian solo los mensajes de teléfonos de reenvío registrados.
5. **Depende de A2.** Crear la asistencia desde un borrador es el alta idempotente de A2. Sin `ASSIST_ALTA_IDEMPOTENTE=1`, la v2 no arranca.

## 2. Hallazgo que condiciona el diseño

Todo el código v1 toma **cualquier** sesión con `status = 'ACTIVE'`:
- el webhook (`SELECT … WHERE status = 'ACTIVE' LIMIT 1`);
- `activeCaptureSession()`;
- el inicio de captura de Assist, que da 409 si hay otra;
- el inicio de captura de Central Pro (`server/connect/backoffice.ts`).

Si una captura v2 usara `ACTIVE`, la v1 le metería mensajes de cualquiera y bloquearía las capturas de Central Pro. Por eso:

- **Una captura v2 abierta tiene `status = 'V2'`.** Es invisible para todo el código v1:
  - el webhook v1 no la ve;
  - Central Pro no recibe un 409 por ella;
  - `reconcileCaptureAiStatus` no la toca, porque solo mira las `CLOSED`;
  - «Reanalizar» de la v1 la rechaza por estar abierta.
- **Al cerrarla pasa a `CLOSED`**, como las de siempre. A partir de ahí, el análisis, el reanálisis, la reconciliación y la vista de la ficha son los de la v1, sin código nuevo.
- Hace falta **ampliar el CHECK** `whatsapp_capture_sessions_status_check` a `('ACTIVE','CLOSED','V2')`. Es un cambio en una tabla compartida, aditivo, que no altera ninguna fila existente. Va como DDL en el arranque, solo con el interruptor encendido. **Necesita tu autorización expresa** (decisión 5).
- **Alternativa sin tocar el CHECK:** tablas propias para sesiones y mensajes v2. El aislamiento es total, pero hay que adaptar la IA, las transcripciones y la copia de adjuntos, y se reutiliza mucho menos de Central Pro. No la recomiendo.

## 3. Modelo de datos

Todas las tablas se crean al arrancar con `CREATE … IF NOT EXISTS`, **solo** con `ASSIST_CAPTURA_V2=1`, igual que A1 y A2.

| Tabla | Para qué | Claves y restricciones |
|---|---|---|
| `assist_telefonos_reenvio` | Teléfonos desde los que cada operador reenvía | `usuario`, `ambito`, `telefono` (E.164), `etiqueta`, `estado` (`pendiente`, `verificado` o `baja`), resumen del código, fechas. **`UNIQUE (telefono) WHERE estado <> 'baja'`**: un teléfono es de un solo operador |
| `assist_borradores_alta` | El alta en preparación | `id` (UUID), `usuario`, `ambito`, `claveAlta` (la de A2, única), `datos` JSONB (valor y origen por campo), `revision` (concurrencia optimista), `estado`, `asistenciaId`, `creadoAtMs`, `actualizadoAtMs`, `caducaAtMs`, `purgadoAtMs` |
| `assist_capturas` | Lo propio de la v2 sobre `whatsapp_capture_sessions` | `sesionId` (PK y FK), `borradorId` o `asistenciaId`, `usuario`, `ambito`, `estado` (`activa`, `pausada` o `cerrada`), `ultimoMensajeAtMs` |
| `assist_captura_autorizaciones` | **Qué teléfono alimenta qué captura y desde cuándo** | `sesionId`, `telefono`, `tipo` (`reenvio` o `conductor`), `desdeMs`, `hastaMs` (null mientras dura). **`UNIQUE (telefono) WHERE hastaMs IS NULL`** |
| `assist_captura_sin_asignar` | Mensajes que no se pueden asignar sin una persona | `messageSid` (PK), `whatsappMessageId`, `telefono`, `recibidoAtMs`, `motivo`, `candidatas`, `resueltoAtMs`, `resueltoPor`, `sesionDestino` |
| `assist_captura_movimientos` | Trazabilidad de cada asignación a mano o movimiento | `mensaje`, `deSesion`, `aSesion`, `usuario`, `atMs`, `motivo` |
| `assist_captura_archivados` | Qué adjunto ya pasó a la asistencia | PK `(asistenciaId, messageSid, indice)`. Evita duplicar ficheros sin tocar `roadside_assistance_files` |

**Columna aditiva** en `whatsapp_capture_messages`: `media_sha256`. Las inserciones de la v1 y de Central Pro no la rellenan, y no pasa nada.

## 4. Aislamiento entre operadores (punto 5)

- **Identidad:** la de A2 (`usuario` y `ambito`). La v2 **exige sesión personal**. Con la contraseña compartida del panel todos serían el mismo usuario, así que las rutas v2 responden 403 con «La captura v2 necesita iniciar sesión con tu usuario» (decisión 1).
- **Todas las rutas** de `/api/assist/captura-v2/*` filtran por `usuario` y `ambito` en la consulta SQL. Un id ajeno da **404**, nunca 403, para no revelar que existe.
- **Teléfonos de reenvío:**
  - cada operador da de alta los suyos;
  - un teléfono solo puede ser de un operador (índice único);
  - se **verifica sin enviar nada**: el panel muestra un código de 6 cifras y el operador lo manda **desde ese teléfono** al número de la empresa. El webhook lo reconoce y marca el teléfono como verificado. Así nadie puede registrar el teléfono de otro;
  - hasta verificarlo no autoriza ninguna captura.
- **Mensajes sin asignar:** solo los ve el dueño del teléfono que los mandó.
- **Assist y Central Pro:** la v2 es solo de Assist (`assist_capturas`). Central Pro sigue con sus capturas v1 sin cambios.

## 5. A qué captura va cada mensaje (punto 6)

### 5.1 Unicidad por construcción

Un teléfono solo puede estar autorizado en **una** captura abierta a la vez (`UNIQUE … WHERE hastaMs IS NULL`).

- Al iniciar una captura con un teléfono que ya está en otra, el servidor pide **pausar la anterior**. La anterior se cierra con `hastaMs = ahora` y la nueva empieza con `desdeMs = ahora`. Las dos cosas van en una transacción.
- Dos operadores con teléfonos distintos capturan a la vez sin poder mezclarse.
- **El mismo operador con dos altas a la vez:** una sola captura recibe en cada momento. La otra está pausada y se reanuda con un toque.

### 5.2 Regla del webhook (con el interruptor encendido)

Va **justo antes** del bloque v1 de «captura activa». El orden previo (deduplicación por `MessageSid`, citas y recobros) no cambia.

1. ¿El `From` es un teléfono de reenvío verificado? Si no → camino v1 de siempre.
2. Se busca la autorización con `desdeMs ≤ recibido < hastaMs` (o `hastaMs` null) **para la hora en que llegó el mensaje**, no para la hora en que se procesa. Así, reprocesar un mensaje más tarde da el mismo resultado.
3. **Exactamente una** → a esa captura.
4. **Ninguna, pero ese teléfono tuvo una captura que se cerró o pausó hace menos de 10 min** → `sin_asignar`, con esa captura como candidata y el motivo «llegó después de cerrar». Cubre el retraso de entrega de WhatsApp; se asigna con un toque.
5. **Ninguna** → camino v1 de siempre. La captura tradicional sigue funcionando para quien no use la v2.

Reglas adicionales:
- **Más de una** no puede ocurrir por el índice. Si ocurriera por un fallo, el mensaje va a `sin_asignar` con todas como candidatas. Nunca se elige.
- **Un mensaje citado** (`OriginalRepliedMessageSid`) **nunca autoriza** ni cambia la asignación. Se guarda para auditoría.
- **El mismo `MessageSid` dos veces:** se descarta antes, como hoy, en `whatsapp_messages`. Además, el INSERT en la captura lleva `ON CONFLICT (message_sid) DO NOTHING`.
- **El mismo fichero reenviado dos veces:** el mismo `media_sha256` en la misma captura se marca como repetido y no se archiva dos veces.

### 5.3 Sin pérdida en el webhook

Hoy, si algo falla después de guardar en `whatsapp_messages`, el webhook responde 200 y el mensaje no llega a la captura: Twilio no lo reintenta. En la v2:

- Primero se copia el adjunto, igual que en la v1: si falla, se guarda `media_error` y el mensaje sigue adelante.
- Después, en **una transacción**: el INSERT en `whatsapp_capture_messages` (o en `sin_asignar`) y el `processed = true` de `whatsapp_messages`.
- Si la transacción falla, el mensaje queda con `processed = false`. Un **reconciliador** (cada minuto, con `SKIP LOCKED`) reprocesa los mensajes no procesados de teléfonos de reenvío de las últimas 24 h, con la regla del 5.2. Como la regla usa la hora de llegada, el resultado es el mismo.

### 5.4 Corregir

- **Asignar:** un mensaje sin asignar se asigna a una captura propia.
- **Mover:** un mensaje de una captura propia se mueve a otra captura propia.
- Cada cambio queda en `assist_captura_movimientos`, con quién, cuándo, de dónde a dónde y el motivo.
- No se puede mover a capturas ajenas.

## 6. Flujo y vínculo con el alta

```
[Captura WhatsApp] ─ crea borrador (si no hay) + captura v2 + autorizaciones   (1 transacción)
   │                 «Reenvía a +34 …» · contador cada 3 s con la página visible
   ├─ WhatsApp → reenviar → volver a Safari (todo está en el servidor)
[Cerrar y analizar] ─ status V2 → CLOSED, hastaMs de las autorizaciones        (1 transacción)
   │                 análisis con la IA de siempre (saveCaptureAnalysis); reintentable
[Revisar] ─ cada campo con su origen; lo distinto no se pisa (comparar.ts de Driver) → C2/C3b
[Crear asistencia] ─ alta de A2 con la claveAlta del borrador
```

**Dentro de la transacción del alta de A2.** Se hace con un único enganche nuevo en el módulo de A2: un `enTransaccion(cliente, asistencia)` opcional. Ahí:

1. El borrador pasa de `abierto` o `enviando` a `convertido`, con el `asistenciaId`.
2. `job_id = asistencia` en las capturas del borrador que aún no lo tengan.
3. `assist_capturas.asistenciaId` = la asistencia.

Si el alta se repite con la misma clave, A2 responde antes de cualquier efecto. Si el proceso muere después del COMMIT, el vínculo **ya está guardado**.

**Después, como paso idempotente de `completarAltaAsistencia`.** Lo repite el worker de recuperación de A2:
- los adjuntos pasan a `roadside_assistance_files`; la PK de `assist_captura_archivados` impide duplicarlos;
- los textos y ubicaciones van a `notes` una sola vez, con una marca de bloque.

Todo se reconstruye a partir del vínculo guardado en la transacción: **no se pierde nada**.

**Captura todavía abierta al crear el alta.** Sigue abierta y ya vinculada. Lo que llegue después va directamente a la asistencia, como en la v1.

## 7. Caducidad, conservación e incertidumbre (punto 7)

| Qué | Plazo | Cómo |
|---|---|---|
| Borrador sin tocar | **72 h** (`ASSIST_BORRADOR_CADUCIDAD_H`) | Pasa a `caducado`: sale de «en curso», pero **se puede recuperar** hasta que pasa el plazo de conservación |
| Borrador `enviando` (alta en vuelo) | **Nunca caduca solo** | Antes de caducar cualquier borrador se consulta su `claveAlta` en A2. Si hay asistencia → `convertido`. Si hay reserva sin completar → se queda `enviando` y lo resuelve el worker de A2. Solo un borrador sin reserva puede caducar |
| Captura sin vincular | **30 días** (`ASSIST_CAPTURA_RETENCION_DIAS`) | Se purgan los mensajes y las copias de los adjuntos. Quedan solo contadores para las métricas. Se borra con el borrador caducado |
| Captura vinculada | La de la asistencia | Es parte del expediente, como hoy |
| Captura abierta sin mensajes | 30 min (`ASSIST_CAPTURA_INACTIVIDAD_MIN`) | Pasa a `pausada`: cierra sus autorizaciones y se reanuda con un toque. No se pierde nada |

- **Cerrar sesión** no toca nada del servidor. El borrador local de A2 sigue siendo la caché del dispositivo, por usuario.
- **Descartar** un borrador anula también su `claveAlta` en A2. Es el mismo mecanismo de A2 que evita duplicados al descartar un alta incierta.

## 8. Central Pro: qué se reutiliza y qué no se toca

**Se reutiliza sin modificarlo:**
- las tablas `whatsapp_capture_sessions` y `whatsapp_capture_messages`;
- la copia de adjuntos (`descargarMedioTwilio` y el almacén);
- `parseVCard` y las transcripciones;
- `saveCaptureAnalysis` y `analyzeCaptureSession` (tras cerrar, la sesión es `CLOSED` como cualquier otra);
- `reconcileCaptureAiStatus`;
- el patrón de `archivarCaptura`.

**No se toca:**
- `server/connect/*`;
- las rutas v1 de Assist;
- la regla de sesión activa única de la v1.

**Riesgo residual:** las rutas de Central Pro `/whatsapp-capture/:id/close` y `/link` actúan sobre **cualquier id** sin comprobar de quién es, porque no lo hacían ni antes. Un operador de Central Pro que escribiera a mano el id de una captura v2 podría cerrarla o vincularla.
- **No se pierden datos:** los mensajes siguen ahí.
- La v2 lo detecta en su comprobación periódica y lo anota como «cerrada desde fuera».
- La corrección de raíz es una guarda de una línea en Central Pro. Necesita tu autorización y coordinarse con quien lleve Central Pro (decisión 6).

## 9. Interruptores

| Interruptor | Encendido | Apagado (por defecto) |
|---|---|---|
| `ASSIST_CAPTURA_V2=1` (servidor) | Tablas, rutas `/api/assist/captura-v2/*`, regla v2 del webhook, reconciliador y caducidades | Nada de lo anterior: el webhook es el de hoy |
| `VITE_CAPTURA_V2=1` (panel, llega con C2) | El bloque «Captura WhatsApp» en «Nueva asistencia» | La pantalla de siempre |
| Requisito | `ASSIST_ALTA_IDEMPOTENTE=1` | Sin A2, la v2 responde 409 «necesita el alta segura» |

## 10. Pruebas (sin WhatsApp real)

Webhook simulado con firma de prueba, PostgreSQL de pruebas y dobles de IA y almacén. **Ningún envío.**

| Grupo | Casos |
|---|---|
| Aislamiento | dos operadores, cada uno con su teléfono, capturando a la vez → cero mezclas; id ajeno → 404; sin asignar ajeno invisible; contraseña compartida → 403 |
| Unicidad | mismo teléfono en dos capturas → la segunda pausa la primera; carrera de dos inicios simultáneos → uno gana por el índice y el otro recibe 409 |
| Asignación | remitente no autorizado → v1; teléfono no verificado → v1; mensaje 1 s después de pausar → sin asignar con candidata; SID citado de otra captura → no cambia nada; reproceso tardío → mismo destino |
| Duplicados | mismo `MessageSid` dos veces; mismo fichero dos veces; archivo repetido al reintentar el alta |
| Sin pérdida | fallo forzado de la transacción del webhook → el reconciliador lo asigna; caída después del COMMIT del alta → la recuperación de A2 archiva una sola vez |
| Caducidad | 72 h → caducado y recuperable; borrador `enviando` con reserva sin completar → no caduca; 30 días → purga solo de lo no vinculado |
| Central Pro | con la v2 encendida, Central Pro inicia, recibe, cierra y vincula como hoy; una captura v2 abierta no le da 409 |
| Apagado | sin tablas, sin rutas, webhook idéntico (guarda de cableado como en A1, A2 y C1) |
| iPhone (Playwright) | ir y volver de WhatsApp, recargar con la captura abierta, contador automático, pausar y reanudar |

## 11. Reversión

- **Apagar `ASSIST_CAPTURA_V2`:** las rutas y la regla del webhook dejan de existir. Los mensajes vuelven al camino v1.
- **Las capturas v2 abiertas** se quedan en `V2`, invisibles para la v1. Un script de una línea, que pegarías tú, las pasa a `CLOSED` si se quiere verlas en la ficha.
- **Las tablas nuevas** se quedan, sin uso. No se borra nada.
- **El CHECK ampliado** no afecta a ninguna fila v1.

## 12. Entrega propuesta

Un PR en borrador, «Alta móvil y WhatsApp · C3a», apilado sobre A2, con cuatro commits revisables por separado:

1. Esquema, teléfonos de reenvío y verificación por código entrante.
2. Borradores en el servidor y caducidades.
3. Capturas v2, regla del webhook, sin asignar, movimientos y reconciliador.
4. Vínculo en la transacción del alta y archivado idempotente.

El panel (C2 y C3b) va después, en su propio PR.

## 13. Decisiones aprobadas (10/12/2026)

1. **Sesión personal obligatoria.** Sin ella, 403. La contraseña compartida no sirve para la v2.
2. **Verificación del teléfono por un código que manda el operador** desde ese teléfono. El sistema no envía ningún WhatsApp.
3. **Margen de 10 min**, configurable (`ASSIST_CAPTURA_MARGEN_MIN`), tras cerrar o pausar. Lo que llega dentro del margen va a «sin asignar»; no bloquea citas, recobros, Satisfaction, Driver ni la captura tradicional, porque solo afecta a teléfonos de reenvío verificados.
4. **Borradores en el servidor:** caducan a las 72 h (`ASSIST_BORRADOR_CADUCIDAD_H`) y se pueden recuperar durante 30 días (`ASSIST_CAPTURA_RETENCION_DIAS`, plazo provisional); después se purgan. Un borrador con una operación incierta («enviando» o con una reserva de A2 sin resolver) no caduca ni se purga nunca.
5. **CHECK ampliado con `V2`**, comprobado contra Assist y Central Pro: todas sus consultas de captura abierta filtran por `status = 'ACTIVE'`.
6. **Guarda mínima en Central Pro:** una línea en sus cinco rutas por id. La sesión de Central contestó que no es la dueña del plan #874 y que esto no choca con su trabajo. La rama `claude/seguridad-aislamiento-central` no toca estas rutas.
7. **Supervisor en solo lectura** sobre su ámbito, con cada consulta registrada. No puede modificar ni quedarse nada.

## 14. Implementación

**Módulo:** `server/assist/capturaV2/`

| Fichero | Qué hace |
|---|---|
| `config.ts` | Interruptor, plazos y normalización y enmascarado de teléfonos |
| `esquema.ts` | CHECK con `V2` (lo comprueba antes; si el CHECK no es el esperado, no se activa) y diez tablas propias, con RLS y sin permisos para `anon` y `authenticated` |
| `identidad.ts`, `registro.ts` | Operador y ámbito; registro de accesos, cambios, vínculos, reaperturas y descartes, sin datos personales |
| `telefonos.ts` | Alta, código entrante (caduca a los 15 min y se anula al 5.º intento fallido) y revocación (pausa la captura al momento) |
| `destino.ts` | La regla pura de a qué captura va cada mensaje |
| `entrada.ts` | El gancho del webhook y el reconciliador |
| `capturas.ts` | Iniciar, pausar, reanudar o reabrir, cerrar, sin asignar, mover y lecturas del supervisor |
| `borradores.ts`, `campos.ts` | Borradores con revisión optimista; campos con valor, estado, origen, evidencia y propuestas |
| `analisis.ts` | IA |
| `vinculo.ts` | Vínculo en la transacción del alta y paso al expediente persistente e idempotente |
| `guardas.ts` | Guarda de las rutas antiguas |
| `router.ts` | Rutas bajo `/api/assist/captura-v2` |
| `index.ts` | Proceso de cada minuto y purga de cada hora |

**IA (`analisis.ts`):**
- Los mensajes van como datos no confiables, entre delimitadores que se quitan del propio texto.
- Cada dato debe citar los mensajes de los que sale. Lo que no se encuentra en ellos se descarta: teléfonos, matrículas y coordenadas. Lo leído en una imagen entra como «interpretado».
- El teléfono del operador nunca se acepta como conductor ni como solicitante.
- La IA no rellena el destinatario del seguimiento, el operario ni la furgoneta.
- Repetir el análisis con los mismos mensajes no crea sugerencias nuevas.

**Ganchos fuera del módulo:**

`server/index.ts`:
- el esquema, solo con el interruptor;
- una línea en el webhook, después de citas y recobros y antes de la captura tradicional;
- el montaje de las rutas;
- el alta con `borradorCapturaId`: exige A2 y sesión personal, o devuelve 409 sin crear nada;
- guardas 409 en `close`, `reopen`, `reanalyze` y `apply` de la v1.

Otros ficheros:
- `server/assist/altaIdempotente/alta.ts`: `enTransaccion` opcional. Si se pide fuera del camino idempotente, lanza un error en vez de crear la asistencia sin vínculo.
- `server/connect/backoffice.ts`: cinco líneas de guarda.

**Pruebas:** 65 de 65 en `server/assist/capturaV2`.
- Unitarias: regla de destino, campos, mensaje e IA.
- Cableado.
- HTTP del router: sesión personal, lo ajeno da 404 y el supervisor solo lee su ámbito.
- Integración con PostgreSQL, que cubre todas las del §9 del encargo salvo la del iPhone:
  - dos operadores a la vez;
  - el mismo teléfono en dos capturas, también en carrera;
  - v2, v1 y Central a la vez;
  - mensajes desordenados y dentro del margen;
  - reabrir;
  - duplicados de mensaje y de fichero;
  - reinicio (reconciliador);
  - alta repetida y simultánea con la misma clave;
  - vínculo que falla, con lo que no se crea asistencia;
  - caída durante el paso de archivos;
  - borradores ajenos y supervisor fuera de su ámbito;
  - revocar un teléfono;
  - caducidad, recuperación y purga, también con el almacén caído;
  - IA sin pisar lo confirmado;
  - interruptor apagado.

Además se arrancó el servidor real con la v2 encendida y apagada: el esquema se preparó bien, las guardas devolvieron 409 y el alta desde borrador con la v2 apagada devolvió 409.

## 15. Pendiente (antes del piloto)

**De C3a:**
- **Pruebas en el navegador del iPhone:** C3a no tiene pantalla, así que llegan con C3b.
- **El lector de coordenadas** de `mensaje.ts` es mínimo: decimales y enlaces con `@lat,lng` o `q=lat,lng`. Cuando C1 entre en `main`, debe pasar a usar el de C1 (grados, minutos y segundos, y enlaces cortos).
- ~~Un mensaje reenviado que sea solo un número de 6 cifras se toma por un intento de código~~ **Resuelto en la revisión:** la verificación exige el prefijo «MOBILINK VERIFICAR 123456». Un número suelto es contenido normal. El código es de un solo uso (se borra el hash al verificar), caduca, admite 5 intentos y un segundo uso se rechaza y queda registrado (`telefono_codigo_reutilizado`).
- **La conservación de lo ya incorporado a un expediente** es la del expediente, no la de 30 días.

**Arrastrado de A1, A2, A3 y C1:**
- Recuperación de los push.
- Envío de seguimiento que falla después de haber obtenido el permiso.
- Idempotencia de la bandeja y de Salidas.
- Enlaces cortos escritos a mano en «Enlace Google Maps».
- Pruebas de mapas reales en un entorno autorizado.
- Verificación de los códigos de error de Twilio.
- Desbordamiento de la tarjeta en el iPhone.
- **RLS en las tablas de A1** (`assist_notificacion*`) **y de A2** (`assist_altas_idempotentes`), que hoy nacen sin cerrar a la API pública de Supabase. **Resuelto** en #902 y #903; lo comprueba `server/assist/tablasPrivadas.integration.test.ts` con los roles `anon` y `authenticated` reales y los permisos por defecto de Supabase.
- **Tablas anteriores abiertas a la API pública** (hallazgo de solo lectura en producción): `whatsapp_messages`, `whatsapp_capture_messages`, `whatsapp_capture_sessions` y `assistance_drafts` no tienen RLS y `anon` las lee. Contención preparada, **sin aplicar**, en `supabase/migraciones-preparadas/016_alta_movil_whatsapp_contencion.sql` (verificación previa, cambios, verificación posterior y vuelta atrás; probada en local, idempotente). Es **requisito previo del piloto**. `roadside_assistances` y sus tablas hijas están en la misma situación, pero son de la Fase 3 de la línea de seguridad (#874) y no se tocan aquí.
