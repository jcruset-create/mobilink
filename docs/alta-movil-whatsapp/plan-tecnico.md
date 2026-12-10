# Plan técnico — Recuperación de WhatsApp, Mobilink Driver y alta rápida desde iPhone

**Línea de trabajo:** «Mobilink Assist — Creación móvil y WhatsApp» · rama base `claude/optimistic-albattani-gew2f3`
**Fecha:** 10/12/2026 · **`main` de referencia:** `2726710` (#897), un commit por delante de la auditoría (#897 es de TyreControl y no toca nada de esta línea).
**Estado:** plan aprobado con correcciones (secciones T, S y R; manda la más reciente). A0 y A1 implementados en el PR «Alta móvil y WhatsApp · A0 + A1». Sin merge, despliegue ni cambios en Render, y sin ningún WhatsApp real enviado.

> Reglas que se mantienen durante todo el trabajo:
> - Nada se mergea sin tu autorización expresa.
> - No se toca Render.
> - Mobilink Driver no se activa en producción.
> - No se envía ningún WhatsApp real.
> - Cada PR de esta línea lleva en el título el prefijo **«Alta móvil y WhatsApp ·»** y en la descripción «No mergear sin autorización».

---

## T. Tercera revisión: correcciones de A1 y A2, A3 y C1 (10/12/2026)

**Donde contradiga a S o a R, manda T.** Se aplican tus confirmaciones:
- borradores en el servidor, con caducidad inicial configurable de 72 h;
- capturas conservadas 30 días;
- teléfonos autorizados configurables por operador;
- C3a antes de C2;
- la captura WhatsApp es la vía principal del alta rápida desde el iPhone, y la captura tradicional se mantiene;
- se reutiliza Central Pro donde sea compatible, sin interferir con ella.

### T.1 Estado de los siete puntos

| # | Punto | Estado | Dónde |
|---|---|---|---|
| 1 | Recuperación automática de altas incompletas tras una caída | **Resuelto** (A2) | T.4 |
| 2 | Duplicados al descartar un alta incierta | **Resuelto** (A2) | T.4 |
| 3 | Avisos guardados solo en memoria | **Resuelto** (A1): transacción real, sin memoria | T.3 |
| 4 | Compatibilidad entre los interruptores de A1 y A2 | **Resuelto** y probado en las cuatro combinaciones | T.5 |
| 5 | Aislamiento de capturas y borradores entre operadores | **Diseñado** (C3a, sin implementar) | `c3a-arquitectura.md` §4 |
| 6 | Identificación inequívoca con capturas simultáneas | **Diseñado** (C3a, sin implementar) | `c3a-arquitectura.md` §5 |
| 7 | Operaciones inciertas conservadas aunque caduque el borrador o se cierre sesión | **Resuelto para el alta** (A2); **diseñado para los borradores** (C3a) | T.4 y `c3a-arquitectura.md` §7 |

### T.2 Criterio aplicado

Un mecanismo que puede perder información **no** se ha tratado como equivalente a una transacción atómica. Cada vez que hay dos escrituras que deben ir juntas se usa una de estas dos opciones:
- las dos van en la misma transacción;
- la segunda se puede reconstruir siempre a partir de algo ya guardado en la primera, con un proceso que la repite sin duplicar y que sobrevive a un reinicio.

### T.3 A1 · Estado y aviso en una transacción (#902)

`cambiarEstadoConAviso` (`server/assist/notificaciones/avisos.ts`):

1. `BEGIN`.
2. El UPDATE de estado.
3. Si la asistencia pasa a finalizada y no tiene token de informe, el token se genera dentro de la transacción. El aviso lleva así un enlace válido.
4. `SAVEPOINT`.
5. Se encola el aviso (clave única por asistencia y tipo).
6. Si encolar falla: `ROLLBACK TO SAVEPOINT` y se guarda `encolado_fallido`, también dentro de la transacción. El worker lo reencola después.
7. Si ni eso se puede guardar, la transacción entera se deshace: **el estado no cambia** y la ruta responde error.
8. `COMMIT`. El worker se despierta.

Lo que queda:
- El respaldo en memoria **se ha eliminado**.
- En modo legado (sin outbox) la ruta usa el pool como siempre.
- Una guarda (`cableado.test.ts`) exige que los cuatro UPDATE de estado con aviso usen la transacción.

### T.4 A2 · Recuperación, descarte e inciertas (#903)

**Recuperación tras una caída (punto 1).**
- La reserva de la clave guarda, **en la misma transacción del INSERT**, el contexto del alta: taller del creador, país de matrícula, backoffice, redirección, autor y ámbito.
- Todos los pasos posteriores al INSERT están en `completarAltaAsistencia`. Ahí se incluyen evento, backoffice, diario, push y ocupación. Cada paso es idempotente: lleva una guarda `IS NULL` o `NOT EXISTS`, o una marca de paso hecho.
- Un worker (cada 60 s, solo con el interruptor encendido) reclama con `FOR UPDATE SKIP LOCKED` las altas con asistencia, sin marca de completada y con más de 2 min. Repite `completarAltaAsistencia` con el contexto guardado y las marca completadas.
- El push se envía **como mucho una vez**: la marca se pone antes de enviarlo. Si el proceso muere justo después de marcarlo, ese push se pierde. Se prefiere eso a un push repetido.

**Descarte sin duplicados (punto 2).**
- Descartar un alta incierta **anula la clave en el servidor** (`POST /clave/:clave/anular`).
- Si la petición original llega tarde, encuentra la clave anulada y no crea nada (409 `ALTA_ANULADA`).
- Si el alta ya existía, el descarte la recupera en vez de perderla.
- Sin conexión no se descarta nada: los datos se quedan en el dispositivo.

**Operaciones inciertas (punto 7).**
- Las claves se conservan 30 días (`ASSIST_ALTA_IDEMPOTENTE_RETENCION_DIAS`, mínimo 2).
- Mientras el servidor puede comprobar la clave (retención menos un día), un pendiente antiguo se resuelve **con la misma clave**:
  - si existe, se recupera;
  - si no consta, se crea con esa misma clave.
- Solo pasado ese plazo se pide confirmación para usar una clave nueva.
- Sin conexión, el pendiente **nunca caduca**.
- **Cerrar sesión ya no borra nada.** Los pendientes son por usuario: otro usuario del mismo dispositivo no los ve.

### T.5 Compatibilidad A1 × A2 (punto 4)

El seguimiento al cliente lo enviaba el panel después del alta. Si un alta se recuperaba o se repetía, se podía mandar dos veces. Ahora el panel **reclama** el envío en el servidor (`POST /clave/:clave/seguimiento`), que concede como mucho una reclamación por clave.

| A1 | A2 | Quién manda el seguimiento | Probado |
|---|---|---|---|
| legado | apagado | El panel, como siempre | sí |
| legado | encendido | El panel, solo si gana la reclamación (una vez) | sí |
| simulado o real | apagado | El outbox, dentro del alta | sí |
| simulado o real | encendido | El outbox. La reclamación responde «no enviar» | sí |

Si el envío reclamado falla, el panel lo dice y se reenvía a mano: no se reintenta solo.

### T.6 A3 · Estado real de los WhatsApp en la ficha (PR aparte, apilado sobre A2)

Interruptor del panel: `VITE_AVISOS_PANEL=1`.

- Una ruta por lotes (`GET /api/assist/avisos?asistenciaIds=…`) da a la lista el último estado de cada aviso, con el teléfono enmascarado.
- **Verde solo para «entregado» y «leído».** «Aceptado por Twilio» y «enviado» van en azul.
- Un aviso incierto se ve en ámbar y solo se puede resolver a mano: «le llegó» o «no le llegó».
- El reenvío solo existe para el seguimiento, en modo real, y pide confirmación.
- En legado, el bloque dice la verdad: «enviado desde el panel, sin confirmación de entrega».

**Códigos de error de Twilio: SIN verificar.** Desde este entorno no se llega a `twilio.com`. El panel enseña el código tal cual, con el enlace a su página oficial, y no se ha escrito ninguna explicación de cosecha propia.

### T.7 C1 · Interpretar la ubicación pegada (PR aparte, sobre `main`)

Interruptores: `ASSIST_ALTA_RAPIDA_UBICACION=1` (servidor) y `VITE_ALTA_RAPIDA_UBICACION=1` (panel).

- **Sin red, en el panel:**
  - coordenadas en grados (N/S/E/O/W);
  - decimales;
  - enlaces largos de Google Maps.
- **Si hay dos ubicaciones distintas, no se elige ninguna.**
- **En el servidor:**
  - expansión de enlaces cortos con `fetchSeguro` (lista blanca de mapas, 5 saltos, 5 s, 2 MB);
  - propuesta de dirección aproximada.
- **En el formulario:**
  - se enseña el origen;
  - se rellena lo vacío;
  - se pide confirmación antes de sustituir coordenadas, dirección o enlace.
- El webhook de WhatsApp no se toca. Unificarlo con este intérprete queda para la Fase D.
- **Aplazado:** resolver en el servidor un enlace corto guardado en «Google Maps» al crear el alta. Obligaría a tocar la ruta del alta.

### T.8 Riesgos que siguen abiertos

- El reenvío manual de «en camino» (`send-eta`) no cambia el estado y no va en transacción. Su aviso usa la misma clave idempotente.
- Con la contraseña compartida del panel, todos los que la usan son **el mismo usuario** para A2 (y lo serían para C3a). C3a exige sesión personal (ver `c3a-arquitectura.md` §4).
- SalidasPage y el alta desde la bandeja de WhatsApp aún no usan clave de idempotencia.
- La tarjeta de la ficha se desborda en el móvil: el problema es anterior y se corrige en C2.

---

## S. Segunda revisión: A2 aprobado y la captura como centro del alta (10/12/2026)

Esta sección recoge la segunda aprobación. **Donde contradiga a R o al resto del plan, manda S.**

### S.1 Cierre técnico de A0 y A1 (#902, en borrador y sin mergear)

| Comprobación | Resultado | Dónde se prueba |
|---|---|---|
| Un callback sin firma válida no cambia nada en modo real | Cumple: anotado como `firma_invalida` y sin efecto | `notificaciones.integration.test.ts` («callback sin firma válida…») |
| Un envío incierto no se reintenta nunca solo | Cumple, también tras varias vueltas del worker y tras una caída | «modo real: un error incierto…», «una caída con la petición ya hecha…» |
| Un cambio de teléfono posterior no cambia el destinatario | Cumple: el aviso no sale a ninguno de los dos | «si el teléfono de la asistencia cambia…» |
| Activar el modo real no envía avisos antiguos ni simulados | Cumple: los simulados no se reclaman en real y caducan; los antiguos caducan | «al activar el modo real no sale nada simulado ni antiguo», «el tope por hora frena…» |
| Lista restrictiva de teléfonos para el piloto | Cumple: `ASSIST_WHATSAPP_TELEFONOS_PRUEBA`; vacía = nadie | «modo real con la lista de prueba vacía» |
| Reinicio o caída sin envíos duplicados | Cumple: con la petición hecha → `incierta`; sin petición → vuelve a la cola | «un aviso enviando abandonado…», «una caída con la petición…» |
| Fallo al encolar un aviso de estado: no se pierde | **Rehecho en la tercera revisión (ver T.3)**: el cambio de estado y el aviso van en **una transacción**. Si encolar falla, el fallo se guarda como `encolado_fallido` en la misma transacción y el worker lo reencola. Si tampoco se puede guardar el fallo, la transacción entera se deshace y el estado no cambia. **Ya no hay nada en memoria** | «cambio de estado y aviso en una transacción…», «si ninguna de las dos tablas responde, el estado no cambia…», `cableado.test.ts` |
| Apagado no crea tablas ni procesos ni cambia nada | Cumple | `cableado.test.ts`, «en modo legado el alta es el INSERT de siempre» |

**Transacción atómica para los avisos de estado (hecha en la tercera revisión).** La versión anterior de esta sección proponía una «recuperación persistente equivalente» con un respaldo en memoria. **No era equivalente**: lo que estaba en memoria se perdía si el proceso moría con la base caída. Se ha sustituido por una transacción real (ver T.3). Son **cuatro** los UPDATE de estado que llevan aviso: «En camino» desde el panel, el estado del técnico, el estado de la oficina y el «en camino» automático de Webfleet. `send-eta` no cambia el estado y no lleva transacción (ver T.8).

**Otro fallo corregido en esta revisión.** `send-eta`, de la app del técnico, pide «en camino» sin enlace de seguimiento. En modo outbox ese aviso nacía omitido y, al ser uno por asistencia, bloqueaba el bueno. Ahora el enlace se construye con el token de la asistencia.

### S.2 Documentación oficial de Twilio

Contrastada por ti. Es la referencia para la máquina de estados y las plantillas:

- Estados en los callbacks y su orden: <https://www.twilio.com/docs/messaging/guides/outbound-message-status-in-status-callbacks>. Twilio advierte que **los callbacks pueden llegar desordenados**: se conserva entregado o leído ante uno contradictorio y se registra la discrepancia (lo que hace A1).
- Seguimiento del estado de los mensajes salientes: <https://www.twilio.com/docs/messaging/guides/track-outbound-message-status>
- Recurso Message de la API (estados, códigos de error): <https://www.twilio.com/docs/messaging/api/message-resource>
- Variables en plantillas (numeración sin saltos, valores de ejemplo, posición): <https://www.twilio.com/docs/content/using-variables-with-content-api>
- Crear plantillas con el Content Template Builder: <https://www.twilio.com/docs/content/create-templates-with-the-content-template-builder>

**Sigue pendiente de verificar:**
- los códigos de error concretos (para los textos de A3);
- el texto definitivo de las plantillas y su aprobación efectiva por Meta;
- la revisión de las traducciones de Driver por personas nativas antes de pedir la aprobación.

### S.3 A2 · Idempotencia del alta (implementado; PR aparte, apilado sobre #902)

Interruptor `ASSIST_ALTA_IDEMPOTENTE=1`; apagado por defecto.

> **Actualizado en T.4.** Ya no es así: las claves se guardan 30 días, no se borra nada al cerrar sesión, y un pendiente se resuelve con la misma clave mientras el servidor pueda comprobarlo.

**Servidor** (`server/assist/altaIdempotente/`):
- La clave (`Idempotency-Key`) va ligada al **usuario** (sesión, o resumen de la contraseña del panel) y a su **ámbito** (taller).
- La reserva de la clave, el INSERT y el aviso de seguimiento van en **una transacción**. Dos peticiones simultáneas con la misma clave: la segunda espera y recibe la misma asistencia.
- Un reintento con la misma clave y los mismos datos responde **antes de cualquier efecto**: sin segundo evento, diario, push, aviso, taller ni ocupación.
- Con la misma clave y **otros datos** responde 409 con la asistencia que se creó, para corregirla editando.
- La recuperación (`GET /api/assist/alta-idempotente/clave/:clave`) solo responde a quien usó la clave y desde su ámbito. En cualquier otro caso devuelve 404. Tiene límite de consultas.
- Las claves se borran a las 48 h. Una **marca de completada** detecta un alta que quedó a medias, si el proceso murió entre el COMMIT y los pasos posteriores.
- **Se conserva el taller asignado** del cambio reciente de `main` (#873): el bloque `tallerAlCrear` sigue igual en el alta nueva, y una guarda lo comprueba.

**Panel** (`src/modules/altaSegura.ts`, `useAltaSegura.ts`): solo actúa si el servidor la tiene activa; si no, el formulario de siempre.
- La clave y el borrador se guardan en el dispositivo, por usuario, **antes de enviar**.
- Un envío sin respuesta queda **incierto**: no dice «no se ha creado», consulta por la clave y recupera la asistencia si existe. Los datos nunca se pierden.
- Al abrir, recargar o volver a Safari se revisa el alta pendiente.
- La doble pulsación se corta antes de que se pinte el botón desactivado.
- Un borrador con clave de más de 24 h exige confirmación antes de crearse.
- Al cerrar sesión se borran los pendientes del dispositivo.

**Pruebas:**
- unitarias;
- de punta a punta por HTTP con el módulo real del navegador y PostgreSQL;
- en navegador con la pantalla de un iPhone (`scripts/alta-movil/comprobar-alta-iphone.mjs`, en local).

### S.4 Las cuatro vías para obtener la información

| Vía | Estado | Fase |
|---|---|---|
| 1. **Captura WhatsApp por reenvío** (mensajes y archivos) | Existe después del alta; **se adelanta a antes del alta** | C3a (servidor) + C2 (pantalla) |
| 2. Pegar texto de WhatsApp y analizarlo con IA | Existe solo en el Back Office | C3b |
| 3. Pedir datos al conductor con Mobilink Driver | Apagado | B |
| 4. Introducción manual | Existe (formulario completo) | Se mantiene siempre |

- La captura por reenvío ocupa la **posición destacada** de la pantalla de alta desde el iPhone.
- La captura manual funciona **con o sin Driver** activado.
- Propuesta técnica completa de la captura previa al alta: **`captura-previa-al-alta.md`**, en esta misma carpeta.

### S.5 Seguridad de la captura y la recepción

La versión 2 de la captura cubre los puntos de tu aprobación. El detalle está en `captura-previa-al-alta.md` §3:
- la captura va ligada a un borrador o a una asistencia;
- registra qué operador la abrió;
- solo admite los teléfonos autorizados para reenviar;
- separa Assist de Central Pro;
- permite varias capturas a la vez sin mezclar mensajes;
- deja los mensajes ambiguos sin asignar;
- usa `MessageSid` y el hash del adjunto contra duplicados;
- las capturas caducan;
- el vínculo con la asistencia es idempotente;
- los datos personales se purgan.

Las reglas que no cambian:
- **No se asigna nada con dudas.**
- **No se sustituye el procedimiento actual hasta probar y validar el nuevo.**

### S.6 Análisis con IA

- **Se reutilizan:** `analyzeCaptureSession` para la captura, el extractor del Back Office para el texto pegado y `comparar.ts` de Driver para comparar.
- **Campos que la IA debe identificar cuando estén:**
  - empresa solicitante y cliente;
  - nombre y teléfono internacional del conductor;
  - matrícula de tractora y de remolque, y país;
  - coordenadas, dirección y enlace de Maps;
  - tipo y descripción de la avería, y trabajos necesarios;
  - medida del neumático;
  - eje, posición, y gemela interior o exterior;
  - información del Back Office;
  - fotos y documentos.
- **Lo que falta en el extractor de la captura:** trabajos, eje, posición y gemela.
  - Medida, eje y posición están hoy en el extractor del Back Office; se unifica el vocabulario (D4, coordinado con TyreControl, sin escribir códigos de posición).
  - Se amplía el prompt de la captura con los campos que faltan.
- **Marcas visuales por dato:** manual, IA, confirmado, pendiente, contradictorio y Driver.
- **Reglas:** no inventar nada, no modificar contradicciones solas y atención especial a teléfono, matrícula, ubicación y posición del neumático.
- **Pendiente:** ver la pantalla real después de «Finalizar captura + Analizar IA». El diseño de esta parte no se cierra sin eso.

### S.7 Pantalla de creación desde el iPhone (C2)

Sustituye al diseño de R.4 en lo que cambie.

- **Uso con una mano, en Safari y con cobertura irregular.** Objetivo: **menos de 60 s** cuando se tienen los datos.
- **Arriba, «Obtener información»:** Captura WhatsApp (destacada), Pegar mensaje de WhatsApp, Introducción manual.
- **Bloque 1 · Solicitante y cliente:** empresa solicitante, cliente, persona de contacto, teléfono y nombre del conductor.
- **Bloque 2 · Vehículo, ubicación y avería:**
  - matrícula de tractora y de remolque, y país;
  - ubicación del vehículo, con origen, fecha y precisión;
  - tipo y descripción de la avería;
  - neumático cuando corresponda.
- **Bloque 3 · Asignación y comunicación:**
  - operario, furgoneta y Webfleet;
  - prioridad Normal o Urgente, a un toque;
  - enviar seguimiento por WhatsApp;
  - pedir pendientes con Driver, solo si está autorizado.
- **Más datos:** trabajos, subcontratación, facturación, observaciones, Back Office y el resto del formulario actual.
- **Botón inferior fijo** «Crear asistencia», que respeta `safe-area-inset-bottom`.
- **Detalles de interfaz:**
  - estilo oscuro de Assist y cabecera reducida;
  - objetivos táctiles de 44 px o más;
  - campos con `font-size` de 16 px o más, para evitar el zoom automático de Safari;
  - `inputmode="tel"` y `autocomplete="tel"` en los teléfonos, y `autocapitalize="characters"` en las matrículas;
  - pendientes señalados;
  - borrador guardado automáticamente;
  - paso al formulario completo sin perder datos.
- **Sin cambios en escritorio** al principio, y sin quitar ninguna función.

### S.8 Ficha de la asistencia activa en el iPhone (C2, solo en móvil)

- **A la vista:** Captura WhatsApp, Mensaje al operario, Seguimiento, Editar, Fotos y Back Office.
- **En «Más acciones»:**
  - copiar enlace, informe PDF y enviar informe;
  - seguimiento de la furgoneta y recorrido de la tablet;
  - enviar WhatsApp y «En camino + ETA»;
  - cancelar asistencia, **manteniendo su confirmación**.
- **Resumen de la última captura:** estado, número de mensajes y archivos, hora, estado del análisis de IA y datos pendientes de revisar.
- **Se mantienen** todas las funciones y permisos. En escritorio no cambia nada.

### S.9 Estados reales de WhatsApp (A3)

Hoy la ficha enseña en verde «WhatsApp seguimiento: enviado 09:02», y eso no garantiza que haya llegado. A3 muestra el estado del outbox:

| Estado | Texto | Color |
|---|---|---|
| `pendiente` | Pendiente | gris |
| `simulada` | Simulado (no se ha enviado) | gris |
| `aceptada` | Aceptado por Twilio | azul |
| `enviada` | Enviado | azul |
| `entregada` | Entregado | verde |
| `leida` | Leído | verde |
| `no_entregada` | No entregado + motivo | rojo |
| `fallida` | Fallido + motivo | rojo |
| `omitida` | No enviado + motivo | ámbar |
| `incierta` | **Envío incierto**: no se sabe si salió | ámbar |

- **Verde solo para entregado o leído.**
- **Sin «Reenviar» cuando el envío es incierto:** se ofrece «Resolver», que lleva a la decisión de A1.
- Textos de error por código, según la documentación de Twilio de S.2.

### S.10 Orden revisado de las fases

1. **A2**: revisión conjunta (ahora).
2. **A3 + C1**, en paralelo.
3. **C3a**: captura v2 en el servidor (borrador en servidor, remitentes autorizados, varias capturas, vínculo idempotente). Adelanta una parte acotada de D, sin enrutado automático. Ver `captura-previa-al-alta.md` §4.
4. **C2 + C3b**: pantalla de alta rápida con la captura arriba, pegar WhatsApp, revisión por origen y ficha compacta en el móvil.
5. Piloto de la captura v2 en paralelo con la actual.
6. **B1-B3** (Driver en modo copiar enlace, preferiblemente en staging) y **D1** en modo sombra.
7. **D2-D3**, y **D4** coordinado con TyreControl.

**Cambio respecto a lo que pediste:** C3a va antes que C2, porque la pantalla de alta rápida tiene la captura como bloque principal. Alternativa si prefieres no esperar: C2 primero, con el botón de captura llevando a la captura actual después de crear.

### S.11 Interruptores (actualización de R.10)

| Fase | Interruptor | Sin definir |
|---|---|---|
| A1 | `ASSIST_WHATSAPP_MODO` | `legado`: nada nuevo |
| A2 | `ASSIST_ALTA_IDEMPOTENTE` | Cabecera ignorada, sin tabla, panel como siempre |
| A3 | `VITE_AVISOS_PANEL` | Textos de hoy |
| C1 | `VITE_ALTA_RAPIDA_UBICACION` | Sin interpretar ubicaciones pegadas |
| C2 | `VITE_ALTA_RAPIDA` / `ASSIST_ALTA_RAPIDA` | Sin pantalla nueva ni ficha compacta |
| C3a | `ASSIST_CAPTURA_V2` | Webhook y captura como hoy |
| B | `DRIVER_ACTIVO`, `DRIVER_ASSIST_PILOTO` | Rutas no montadas |
| D1 | `ASSIST_WHATSAPP_RUTEO=sombra` | Nada se registra |

---

## R. Revisión con las condiciones aprobadas (10/12/2026)

Esta sección recoge las correcciones de la aprobación. **Donde contradiga al resto del plan, manda esta sección.**

### R.0 Reglas de la línea

- Cada PR lleva el prefijo **«Alta móvil y WhatsApp ·»** y el aviso «No mergear sin autorización».
- No se hace merge, no se despliega, no se toca Render, no se activa Driver en producción y no se envía ninguna comunicación real.
- Antes de cada fase se revisan `main` y los PR abiertos, y se integra `main` en la rama.
- No se tocan ramas de otras sesiones.
- **Todos los interruptores nuevos nacen apagados.** Se comprueba de forma explícita en A1, A2, A3, C1 y C2 (tabla R.10).
- **A2 no empieza hasta revisar juntos los resultados de A0 y A1.**

### R.1 Plantillas (A0)

Las plantillas están en `docs/alta-movil-whatsapp/plantillas.md`: las cuatro operativas, las cinco variantes de Driver y los nueve mensajes completos de ejemplo.

- T3 se ha reordenado a 1-2-3-4 manteniendo el contrato de variables.
- T4 ya no lleva frases promocionales.
- T1 y T3 no prometen «tiempo real», y T2 no promete avisos posteriores.
- Las reglas de Meta que no se han podido verificar hoy están señaladas como tales.

### R.2 Outbox y envío seguro (A1, implementado en este PR)

Módulo `server/assist/notificaciones/`. Se activa con `ASSIST_WHATSAPP_MODO`:

| Modo | Qué hace |
|---|---|
| `legado` (sin definir, o cualquier valor desconocido) | **El código nuevo no se ejecuta:** ni tablas, ni worker, ni encolado. El alta hace el mismo INSERT con el mismo pool. Todo es idéntico a antes del PR. |
| `simulado` | Encola y decide como en real, pero **nunca llama a Twilio**. Cada aviso acaba `simulada` (con la plantilla y las variables que habría usado) u `omitida` (con su motivo). |
| `real` | Envía con plantilla y con tres frenos: lista de teléfonos de prueba, tope por hora y caducidad. |

**Alta atómica.** El INSERT de la asistencia y el del aviso de seguimiento van en la **misma transacción** (`altaConSeguimiento`): o existen los dos, o ninguno. El envío lo hace el servidor, así que cerrar la pestaña justo después del alta ya no impide el aviso.

> Los avisos de cambio de estado **no** son atómicos con el cambio de estado. Ese UPDATE está repartido por seis sitios de `index.ts`, y meterlo en transacción supondría tocarlos todos. Si el encolado falla, el cambio de estado sigue adelante y el fallo queda en el log, igual que hoy. Se puede reforzar en A3.

**Concurrencia.**
- `reclamar` usa `FOR UPDATE SKIP LOCKED`: dos workers (dos instancias, o el disparo inmediato y el del intervalo) nunca se llevan el mismo aviso.
- La clave `clave UNIQUE` impide encolar dos veces el mismo aviso.
- El índice único parcial `("asistenciaId", tipo) WHERE estado IN (pendiente, enviando, incierta)` impide que haya dos del mismo tipo en curso, aunque las peticiones lleguen a la vez, por ejemplo con una doble pulsación de «reenviar».

**Recuperación.** Un aviso que se queda `enviando` más de 2 minutos (el proceso ha muerto o Render ha reiniciado) se recupera así:
- **sin** marca de petición (`peticionAtMs`) → vuelve a `pendiente`: seguro que no se llegó a pedir a Twilio;
- **con** marca de petición → pasa a `incierta`.

**Estado incierto.** Se usa cuando Twilio pudo haber aceptado el mensaje sin que nos llegara la respuesta: corte de red, 5xx, tiempo agotado o proceso interrumpido.
- **No se reintenta automáticamente nunca.** La API de mensajes de Twilio no tiene clave de idempotencia (comprobado en el SDK `twilio` 6.0.2), así que reintentar podría mandar el WhatsApp dos veces.
- Se resuelve de dos formas:
  - con un **callback tardío** de Twilio con ese SID, si el SID llegó a guardarse;
  - con la **decisión de una persona** (`POST /api/assist/avisos-whatsapp/:id/resolver`, con rol de supervisión): `reintentar`, `dar_por_enviada` o `descartar`. La decisión queda anotada con el autor y la nota.
- **Pendiente para más adelante:** reconciliación automática consultando a Twilio los mensajes enviados a ese número en la ventana del intento (`messages.list({to, dateSentAfter})`). Se hará cuando se pueda verificar contra la API real en staging.
- Clasificación de errores (`enviador.ts`):

| Error | Clasificación | Qué pasa |
|---|---|---|
| 429 | reintentable | Hasta 3 intentos, con esperas de 30 s, 2 min y 5 min |
| Error de red antes de conectar (DNS, conexión rechazada) | reintentable | Igual que el 429 |
| Otro 4xx | rechazado | Queda `fallida` con su código |
| 5xx, tiempo agotado, conexión cortada o error desconocido | incierto | Queda `incierta` |

**Destinatario autorizado.**
- El aviso guarda en `telefonoE164` el número **tal como estaba cuando una persona lo autorizó**: al crear la asistencia con «enviar seguimiento», o al pulsar «reenviar». También guarda quién lo autorizó (`autorizadoPor`).
- Justo antes de enviar, el worker compara ese número con el actual de la asistencia. **Si no coinciden, no se envía a ninguno de los dos**: el aviso queda `omitida` con el motivo «el teléfono de la asistencia ha cambiado desde que se pidió el aviso».
- Se envía siempre al número autorizado, nunca al que haya en ese momento.
- En los avisos de estado (asignada, en camino, finalizada) autoriza el sistema, con el número que había al producirse el cambio.

**Máquina de estados y callbacks** (`estados.ts`, `aplicarEstadoTwilio`):
- Equivalencias con Twilio:

| Twilio | Aviso |
|---|---|
| accepted, scheduled, queued, sending | `aceptada` |
| sent | `enviada` |
| delivered | `entregada` |
| read | `leida` |
| undelivered | `no_entregada` |
| failed, canceled | `fallida` |

- Un **callback duplicado** no hace nada.
- Un **callback atrasado** (por ejemplo `sent` cuando ya está `entregada`) no rebaja el estado.
- Un **callback contradictorio** se trata así:
  - un `failed` o `undelivered` cuando ya está `entregada` o `leida` **no se aplica**: se conserva el estado positivo y el aviso se marca `contradictorio`;
  - un positivo (`delivered` o `read`) después de un negativo **sí se aplica**, porque es la confirmación más fuerte de que llegó, y también se marca `contradictorio`.
  - **No se supone que `failed` gane siempre.** No he podido verificar la semántica exacta de Twilio en su documentación (red bloqueada), y la regla elegida es la conservadora: lo que el teléfono confirma (entregado o leído) no lo borra un estado anterior del canal. Se revisará con datos reales de staging.
- Cada callback queda en `assist_notificacion_eventos`, se aplique o no.
- **Firma obligatoria.** Un callback solo cambia el estado de un aviso si trae una firma de Twilio válida, **independientemente de `TWILIO_FIRMA_ESTADO`** (#870). Los callbacks con firma inválida se anotan para diagnóstico y no cambian nada.

**Arranque controlado del modo real.**
- `ASSIST_WHATSAPP_TELEFONOS_PRUEBA` es la lista de teléfonos a los que se permite enviar. Vacía significa ninguno, así que **poner `real` sin lista no envía nada**. Para quitar el filtro hay que escribir `todos` a propósito.
- `ASSIST_WHATSAPP_MAX_HORA` (30 por defecto) es el tope de peticiones reales a Twilio por hora.
- `ASSIST_WHATSAPP_CADUCIDAD_MIN` (15 por defecto): un aviso que lleva más de ese tiempo en cola **caduca y no sale**. Activar el modo real no dispara avisos viejos.
- El worker en `real` solo coge avisos **encolados en modo real**. Los encolados en `simulado` nunca salen después.
- Un cambio de modo requiere reiniciar el servicio.

**Lo que el outbox no toca, y sigue por el camino antiguo:**
- el envío del informe en PDF;
- `/api/whatsapp/send` (texto libre desde el chat de oficina);
- las citas;
- los recobros.

En modo outbox ya no hay texto libre de respaldo para los avisos de asistencia: sin plantilla, el aviso queda `omitida` con su motivo.

### R.3 Idempotencia del alta (A2)

**No se empieza hasta la revisión conjunta.** Cambios sobre el diseño de la sección A2:

**La clave va ligada al usuario y al ámbito.**
- La tabla `assist_altas_idempotentes` guarda:
  - `clave`;
  - `usuarioId` y su tipo (usuario del panel, token o admin);
  - `ambito` (taller o empresa del usuario cuando lo tenga);
  - `huellaCuerpo` y `asistenciaId`.
- La unicidad es por **(usuario, clave)**: la misma clave enviada por otro usuario es otra clave distinta, y no devuelve la asistencia del primero.

**Recuperar por clave** (`GET /api/roadside-assistances/por-clave/:clave`):
- solo devuelve la asistencia si la clave la registró **el mismo usuario** y la asistencia sigue dentro de su ámbito de lectura;
- en cualquier otro caso responde **404** (no 403), para no revelar que la clave existe;
- tiene límite de peticiones por usuario.

**Sin efectos repetidos.** Una petición repetida devuelve la asistencia ya creada **sin repetir nada**: ni evento del diario, ni push, ni notificación de WhatsApp, ni solicitud de Driver. La reserva de la clave va en la misma transacción que el INSERT y que el aviso (R.2).

**Claves caducadas** (se limpian a las 48 h). Un borrador local que guarda una clave caducada no puede recuperar nada.
- El cliente, antes de reenviar un borrador de más de 24 h, **consulta primero** si ya existe una asistencia con su matrícula o teléfono creada en las últimas 48 h (búsqueda normal, ya existe) y avisa del posible duplicado.
- Si el usuario confirma, el reenvío va con una **clave nueva**.

### R.4 Alta rápida desde el iPhone (C)

**Dos opciones destacadas arriba:**
1. «Pegar WhatsApp y extraer con IA».
2. «Alta manual rápida».

Las dos escriben en **el mismo borrador** y dan paso al formulario completo sin perder datos.

**La IA solo rellena campos vacíos.**
- Cada valor extraído muestra su **origen** (el fragmento del mensaje del que sale).
- Nunca inventa datos.
- Si el valor contradice algo ya escrito, **no lo sobrescribe**: lo muestra como sugerencia en conflicto.

**Roles distintos:** solicitante, cliente y conductor son tres bloques separados.

**Ubicación del vehículo:**
- Muestra **origen** (enlace de Maps pegado, coordenadas escritas, GPS del dispositivo o dirección), **fecha** y **precisión**.
- El GPS del dispositivo solo se usa si se pulsa a propósito, y se etiqueta como «ubicación de quien crea el alta», que no tiene por qué ser la del vehículo.

**Prioridad** Normal o Urgente, accesible directamente sin desplegar el formulario.

**Borradores locales:**
- aislados por usuario (la clave de almacenamiento incluye el id de usuario);
- se borran al cerrar sesión y al terminar el alta.

**Apagada por defecto:** `VITE_ALTA_RAPIDA=1` en el cliente y `ASSIST_ALTA_RAPIDA=1` en el servidor (el endpoint de extracción responde 404 si está apagado).

### R.5 Mobilink Driver (B)

**Piloto por asistencia,** primero en modo «copiar enlace» y preferiblemente en staging (R.9).

**El interruptor del servidor bloquea de verdad.**
- Sin `DRIVER_ACTIVO=1` y `DRIVER_ASSIST_PILOTO=1`, las rutas de crear solicitud responden 404, sea cual sea la interfaz.
- Con el piloto activo, solo se admite la solicitud si la asistencia está marcada como piloto (columna o lista `DRIVER_ASSIST_PILOTO_IDS`) y quien la crea tiene permiso sobre ella.

**Verificaciones antes de abrir el piloto:**
- caducidad del enlace;
- revocación;
- enlace protegido: token largo, sin datos en la URL y con límite de intentos;
- autorización del operador;
- aislamiento entre Assist y Central, de modo que una solicitud de un sistema no puede leer ni escribir en otro.

### R.6 Recepción por WhatsApp (D)

**D1 (modo sombra) se puede adelantar** en cuanto A1 esté en `main`, en paralelo y sin retrasar C ni B. Solo registra a qué asistencia **asignaría** cada mensaje entrante, sin cambiar nada.

**No se activa el enrutado automático.**

**La captura evoluciona:**
- En modo activo, la captura global abierta **no absorbe** mensajes de remitentes desconocidos por el mero hecho de estar abierta.
- La sesión de captura pasa a tener sistema (Assist o Central), usuario, expediente, **remitentes autorizados** y **caducidad**.

**Asignación de mensajes:**
- **Números de oficina que reenvían** (el 98 % de los entrantes de los últimos 90 días viene de un solo número de oficina): se tratan como reenviadores, nunca como conductores, y sus mensajes requieren elegir el expediente.
- **El remitente se valida aunque haya un SID citado.** Responder a un mensaje nuestro no basta si el número no es el autorizado del expediente.
- **Los adjuntos quedan pendientes** si la asignación no es fiable.
- **Corregir una asociación** errónea es posible y queda trazado (quién, cuándo, de qué expediente a cuál).

**Métricas para decidir la activación:**
- aciertos;
- **falsos positivos**;
- **ambiguos**;
- **sin asignar**.

**No se activa por calendario** («dos semanas»): se activa cuando las métricas lo justifiquen y lo autorices.

### R.7 TyreControl

- Se mantiene el aislamiento (#897).
- El vocabulario de neumáticos se coordina con la sesión de TC **antes de D4**.
- No se modifican ficheros de TC ni se escriben códigos de posición automáticamente.

### R.8 Coordinación y orden

- Se mantienen las dependencias de la sección 1.5.
- A1 está escrito para convivir con:
  - **#870**: la firma de `/api/whatsapp/status`. El outbox exige firma por su cuenta y no depende del middleware de #870.
  - **#871**: ya está en `main` a través de #873. Su bloque del alta se conserva intacto.
  - **#877**: el error `STAGING_BLOQUEADO` del bloqueador de salida se clasifica como `bloqueado` y nunca se reintenta.

### R.9 Staging accesible desde el iPhone (preparación, sin tocar Render)

Antes de cambiar nada se presentará:

- **Recursos.**
  - El servicio `mobilink-staging`, que ya existe, sigue la rama `staging`.
  - Una base de datos de pruebas aparte: Postgres de Render, o un proyecto Supabase de pruebas.
- **Configuración.**
  - `MOBILINK_ENTORNO=staging`, con el bloqueador de salida de #877.
  - `ASSIST_WHATSAPP_MODO=simulado`.
  - `DRIVER_ACTIVO=1` y `DRIVER_ASSIST_PILOTO=1` en modo copiar enlace.
  - **Sin** credenciales reales de Twilio, o con las de una subcuenta de pruebas.
- **Aislamiento.**
  - Ningún secreto de producción.
  - Base distinta.
  - Webhooks de Twilio que no apuntan a staging.
  - Callbacks simulados con `scripts/staging/simular-callback-twilio.mjs` (#877).
- **Base de pruebas.** Esquema creado al arrancar, con datos sintéticos y sin copia de producción.
- **Coste mensual extra.** Se calculará con los planes actuales de la cuenta, leyendo la API de Render (solo lectura), antes de pedir autorización.

### R.10 Interruptores: todos apagados por defecto

| Fase | Interruptor | Sin definir | Comprobado por |
|---|---|---|---|
| A1 | `ASSIST_WHATSAPP_MODO` | `legado`: nada nuevo se ejecuta | `notificaciones.test.ts` (modo), `cableado.test.ts`, prueba de integración «modo legado» |
| A1 | `ASSIST_WHATSAPP_TELEFONOS_PRUEBA` | Vacía: en `real` no se envía a nadie | `notificaciones.test.ts`, integración «lista vacía» |
| A2 | Cabecera `Idempotency-Key` | Sin cabecera: igual que hoy | (A2) |
| A3 | `VITE_AVISOS_PANEL` | El panel enseña los textos de hoy | (A3) |
| C1 | `VITE_ALTA_RAPIDA_UBICACION` | Sin interpretar ubicaciones pegadas | (C1) |
| C2 | `VITE_ALTA_RAPIDA` / `ASSIST_ALTA_RAPIDA` | Sin pantalla de alta rápida; endpoint 404 | (C2) |
| B | `DRIVER_ACTIVO`, `DRIVER_ASSIST_PILOTO` | Rutas no montadas | Pruebas existentes de Driver + (B1) |
| D1 | `ASSIST_WHATSAPP_RUTEO=sombra` | Nada se registra | (D1) |

---

## 0. Principios de diseño

1. **Ficheros nuevos antes que tocar los grandes.** La lógica nueva va a módulos propios:
   - `server/assist/notificaciones/` (Fase A).
   - `server/assist/altaIdempotente.ts` (Fase A).
   - `server/assist/ubicacionDeTexto.ts` (Fase C).
   - `server/whatsapp/enrutado/` (Fase D).
   - `src/components/assist/altaRapida/` (Fase C).

   `server/index.ts` y `RoadsideAssistanceView.tsx` solo reciben las líneas de enganche imprescindibles.
2. **Cero cambio de comportamiento al mergear.** Todo lo nuevo entra apagado o en modo «sombra» con un interruptor de entorno. Encenderlo es un paso aparte que autorizas tú.
3. **Nada sale de verdad en pruebas.** Hay tres capas:
   - Un **enviador doble** en las pruebas automáticas, el mismo patrón que `usarEnviador` de Driver y el adaptador de Satisfaction.
   - Un **modo simulado** propio de Assist.
   - En staging, el **bloqueo de salidas del #877**, que corta `api.twilio.com` aunque algo fallase.
4. **Tablas solo aditivas.** Se crean al arrancar con `CREATE TABLE IF NOT EXISTS`, como hacen Driver y Satisfaction, y ninguna columna existente cambia de significado. Cualquier corrección de **datos** de producción va por migración versionada que pegas tú a mano.
5. **Separación Assist / Central Pro.** Toda fila nueva lleva `sistema` (`assist` | `central`) y su expediente. Ninguna consulta cruza los dos productos sin filtrar por `sistema`.
6. **TyreControl no se toca.** No se modifica nada de `server/tyrecontrol/*` ni las columnas `tc*`. La información de neumático que se recoja es una **pista** para quien opera; el código de posición de TC lo sigue eligiendo quien lo elige hoy (`server/tyrecontrol/router.ts:290`).

---

## 1. Coordinación: mapa de los PR abiertos

### 1.1 Qué hace cada uno y qué toca de esta línea

Comprobado sobre `main` `2726710`.

| PR | Qué hace | Ficheros que se cruzan con esta línea | Relación con este plan |
|---|---|---|---|
| **#870** firma de Twilio en los callbacks de estado | Añade `firmaTwilioEnEstado(...)` como *middleware* en `POST /api/whatsapp/status` y `/api/administracion/whatsapp-status`. Modo `registrar` por defecto; `exigir` con `TWILIO_FIRMA_ESTADO=exigir`. Nuevo `server/core/firmaCallbackEstado.ts` | `server/index.ts` (import y la ruta `/api/whatsapp/status`) | **Dependencia de A1**: el estado real de entrega llega por esa ruta. A1 la reutiliza tal cual y no duplica la firma |
| **#868** lista blanca del seguimiento público | `server/core/seguimientoPublico.ts`; cambia `GET /api/roadside-tracking/:token` y `RoadsideTrackingPage.tsx` | `server/index.ts` (import y ruta de seguimiento), `src/modules/roadsideAssistanceTypes.ts` | El enlace de las plantillas apunta a esa página. Sin conflicto funcional; conviene que entre antes de dar a conocer el enlace masivamente (Fase A activa) |
| **#871** taller del creador al crear | `server/assist/tallerAlCrear.ts`; tras el INSERT de `POST /api/roadside-assistances` escribe `tallerId` si quien crea tiene taller fijo | `server/index.ts` (**el mismo handler de alta**, unas líneas después del INSERT) | **Dependencia de A2 y del piloto B**: ver 1.3 |
| **#872** entrada propia `/conductor` | `conductor.html`, `src/conductor.tsx`, `vite.config.ts`, `server/driver/index.ts` (servir `dist/conductor.html`). Mejora la carga del portal (0,67 s → 0,14 s; 3G lenta 24 s → 10,9 s) | `server/driver/*`, `vite.config.ts` | **No bloquea**: el portal funciona sin él, por la SPA y `/conductor`. Pero **choca en 19 ficheros con `main`** (ver 1.2) |
| **#877** entorno de pruebas aislado | `server/core/entornoPruebas.ts` (primer import de `server/index.ts`, corta toda salida en staging), aviso visual, scripts de esquema y semilla, `simular-callback-twilio.mjs` | `server/index.ts` (una línea de import), `vite.config.ts`, `tsconfig.server.json` | **Base de las pruebas de extremo a extremo** (ver 1.4) |
| **#900** aviso «el conductor ha respondido» | `GET /api/driver/.../resumen`, `src/modules/driver/{llamar,resumen}.ts`, etiqueta y banner en la lista, recarga cada 30 s | `server/driver/{router,servicio}.ts`, `src/components/RoadsideAssistanceView.tsx` (lista), `src/components/driver/DatosConductor.tsx` | **Dependencia de B3**: B3 se monta encima de su resumen, sin rehacerlo |

Otros PR abiertos que no se cruzan, pero se vigilan: **#873** (asistencias sin taller; toca `server/index.ts` y `TalleresPage.tsx`, no el alta), los de seguridad de Central (#869, #874-#876, #879, #880: tocan `server/connect/*`, y la Fase D lee `connect_assistances`), **#886** (ralentí) y **#535**.

### 1.2 Conflictos comprobados

Simulación de integración en un árbol temporal sobre `main` `2726710`, ya borrado. No se ha tocado ninguna rama ajena.

- **Cada PR por separado contra `main`:** #868, #870, #871, #877 y #900 → **limpios**. **#872 → 19 ficheros en conflicto**: 15 add/add en `server/driver/*`, `src/modules/driver/*`, `DriverPortalPage.tsx` y `DatosConductor.tsx`, más `server/index.ts`, `server/eventlog/tipos.ts`, `TimelineAsistencia.tsx` y `docs/mobilink-driver-piloto.md`.
  - Motivo: la rama lleva una copia anterior de Driver, no la que entró en #867.
  - Su diferencia real con `main` es de unos 6 ficheros, pero el diff contra `main` sale con **209 ficheros** y −20.326 líneas, porque la rama no tiene lo mergeado después.
  - **Necesita que su sesión la rebase sobre `main`**: no la toco.
- **Integrándolos en secuencia** (#870 → #868 → #877 → #871 → #900):
  - #868 y #871 chocan con #870 **solo en una línea de `import`** al principio de `server/index.ts`. Es trivial: se conservan las dos líneas.
  - #877 y #900 entran limpios.

### 1.3 Hallazgo que condiciona el piloto de Driver

`activoEnAssist(tallerId)` (`server/driver/activacion.ts:39`) decide por **`tallerId`** de la asistencia. En producción, **las 92 asistencias de los últimos 90 días tienen `tallerId` nulo** (`workshopId = 'sea-tarragona'`). Según el #871, `assist_panel_users` está vacía y todos entran como superadministrador o con token. Consecuencias:

- `DRIVER_ASSIST_TALLERES=<id>` **no activaría nada**.
- `DRIVER_ASSIST_TALLERES=sin` **lo activaría para todas**.

No hay forma de hacer hoy un piloto «para un taller» con el interruptor existente. La propuesta para B1 (ver Fase B) es un piloto **por asistencia y con interruptor de entorno**, sin depender de `tallerId`. Cuando #871 y #873 resuelvan el taller, se podrá acotar por taller.

### 1.4 Compatibilidad con el simulador del #877

- **Compatible y útil.**
  - El bloqueo de salidas (`entornoPruebas.ts`) garantiza que en staging ningún envío llega a Twilio, aunque el código intentase enviar.
  - `simular-callback-twilio.mjs` manda callbacks firmados y sin firmar a `/api/whatsapp/status`, que es exactamente la ruta por la que A1 recibirá los estados de entrega.
- **Lo que le falta para esta línea** (se añadirá en **ficheros nuevos**, sin editar los del #877):
  - callbacks con el **SID de una notificación real del outbox** y los estados `queued/sent/delivered/read/failed/undelivered` con `ErrorCode`;
  - **mensajes entrantes firmados** a `/api/whatsapp/inbound` (texto, ubicación, `OriginalRepliedMessageSid`) para la Fase D.
- **Limitación:** el servicio de staging existe en Render (`mobilink-staging`, rama `staging`), pero según el propio #872 el procedimiento de staging **no se ha ejecutado nunca** (`REGISTRO.md`). Montarlo es decisión y acción tuya; sin él, las pruebas de extremo a extremo se hacen en local, en este contenedor, con Postgres y el servidor en modo simulado.

### 1.5 Orden recomendado de integración (los ajenos los decides tú)

```
#870 (firma estados) ──┐
#868 (seguimiento)  ───┼─ ajenos; resolver la línea de import ──┐
#871 (taller al crear) ┘                                       │
#877 (staging) ── independiente, cuanto antes para probar ─────┤
#900 (aviso conductor) ── antes de B3 ─────────────────────────┤
#872 (portal ligero) ── tras rebase de su sesión; opcional ────┘
                                   ▼
A0 → A1 → A2 → A3 → (A4 Flutter) → C1 → C2 → C3 → B1 → B2 → B3 → D1 → D2 → D3 → D4
```

Si algún PR ajeno no está mergeado cuando toque, el PR de esta línea **se basa en `main` y no en la rama ajena**, y lo indica en su descripción. No se apilan PR sobre ramas de otras sesiones.

### 1.6 Ficheros compartidos y cómo se protegen

| Fichero | Quién más lo toca | Regla en esta línea |
|---|---|---|
| `server/index.ts` | #868, #870, #871, #873, #877 y casi todas las sesiones | Solo enganches de 1 a 5 líneas por punto: el alta, `send-tracking`, `sendRoadsideStatusWhatsApp`, `/api/whatsapp/status` y `/api/whatsapp/inbound`. La lógica va en módulos nuevos |
| `src/components/RoadsideAssistanceView.tsx` | #900 | Solo montar componentes nuevos y sustituir los mensajes del log. Nada de reordenar el formulario existente |
| `src/modules/useRoadside.ts` | — | Cambio pequeño en A1 (deja de enviar desde el navegador) |
| `server/driver/*` | #872, #900 | Cambios mínimos y aditivos; esperar a #900 |
| `server/core/twilio.ts` | Satisfaction, Driver, citas | Solo lectura (se reutilizan sus funciones) |
| `flutter_app/` | sesión principal de Assist | Un único PR aparte (A4), porque **cada merge dispara versión, APK y TestFlight** |
| `server/tyrecontrol/*` | sesión de TyreControl | **No se toca** |

---

## FASE A — Recuperación de WhatsApp

### A0 · Plantillas y variables (documentación, sin código) — PR `docs/assist-whatsapp-plantillas.md`

#### Plantillas

Versión revisada en **`docs/alta-movil-whatsapp/plantillas.md`**, que sustituye a la de este plan: T3 reordenada, T4 sin frases promocionales, sin promesas de tiempo real y traducciones revisadas.

#### Procedimiento de aprobación y variables de Render

Ver `docs/alta-movil-whatsapp/plantillas.md`, secciones 5 y 6.

### A1 · Envío centralizado en el servidor y estados reales — implementado

El diseño final y sus decisiones están en **R.2**. Respecto a la primera versión de este plan:

- **El teléfono se guarda en claro** (`telefonoE164`) en lugar de hash y máscara. Hace falta para comprobar el destinatario autorizado y para enviar. En la API del panel solo se devuelve enmascarado.
- **No hay texto libre de respaldo** cuando la ventana de 24 h está abierta: sin plantilla, el aviso queda `omitida`.
- **`failed` no gana siempre** (ver R.2, máquina de estados).
- **Estados nuevos:**
  - `incierta`, sin reintento automático;
  - `caducada`, el aviso esperó demasiado en cola;
  - `descartada`, por decisión de una persona.
- `errores.ts` (traducción de códigos de Twilio a castellano) **se aplaza a A3**, donde se muestra en el panel. Los códigos exactos se verificarán contra la documentación de Twilio.

**Pruebas:**
- `server/assist/notificaciones/notificaciones.test.ts` (unitarias);
- `notificaciones.integration.test.ts` (PostgreSQL real con un enviador doble, sin Twilio);
- `cableado.test.ts` (guardas sobre `server/index.ts`).

**Activación (cuando la autorices; nada de esto está hecho):**
1. Poner los SID de las plantillas aprobadas y `ASSIST_WHATSAPP_MODO=simulado`. Reiniciar. Comprobar en `GET /api/assist/avisos-whatsapp?asistenciaId=…` que los avisos quedan `simulada` con la plantilla y las variables correctas.
2. Poner `ASSIST_WHATSAPP_MODO=real` y `ASSIST_WHATSAPP_TELEFONOS_PRUEBA=<un teléfono tuyo>`. Reiniciar. Crear una asistencia de prueba con ese teléfono.
3. Vigilar estados y eventos. Ampliar la lista, o poner `todos`, solo con tu autorización.

**Reversión:**
- **Inmediata, sin desplegar:** quitar `ASSIST_WHATSAPP_MODO`, o ponerlo a `legado`, y reiniciar. Vuelve el comportamiento anterior. Los avisos pendientes se quedan en la tabla sin salir.
- **Del código:** revertir el commit del PR. Las tablas `assist_notificaciones` y `assist_notificacion_eventos` son aditivas y no las lee nada más; pueden quedarse o borrarse con una migración aparte.

### A2 · Idempotencia del alta — PR «A2»

**Problema:** el cliente corta a los 8 s (`src/modules/workshopApi.ts:13-58`) y el servidor no reconoce los reintentos, así que se crean asistencias duplicadas con mala cobertura.

**Diseño:**
- `server/assist/altaIdempotente.ts` y la tabla `assist_altas_idempotentes`: `clave` PK, `usuario`, `huellaCuerpo` (SHA-256 del cuerpo normalizado), `asistenciaId`, `creadaAtMs`; limpieza a las 48 h.
- `POST /api/roadside-assistances` acepta la cabecera `Idempotency-Key`, opcional para no romper ningún cliente:
  - misma clave y mismo cuerpo → **200 con la asistencia ya creada**, sin efectos secundarios: ni evento, ni push, ni notificación;
  - misma clave y cuerpo distinto → **409**;
  - sin clave → como hoy.
- La clave se reserva **antes** del INSERT, dentro de la misma transacción, para cubrir dos peticiones simultáneas. Va en el mismo handler que toca **#871**: se integra después de #871 o se resuelve con él.
- Cliente: la clave (UUID) se genera al abrir el formulario y se guarda con el borrador. El alta gana un tiempo de espera propio más largo y, si se agota, **consulta por la clave** antes de mostrar un error (`GET /api/roadside-assistances/por-clave/:clave`).

**Pruebas:**
- Unitarias de la huella: el orden de los campos y los espacios no cuentan.
- Integración: dos POST simultáneos con la misma clave → 1 asistencia, 1 evento y 1 notificación; misma clave con otro cuerpo → 409; sin clave → igual que hoy; un tiempo de espera simulado en el cliente → recupera la asistencia por la clave.

**Criterios de aceptación:**
- Es imposible crear dos asistencias con la misma clave, también con peticiones concurrentes.
- Los clientes que no envían la clave no notan nada.

**Reversión:** revertir el PR. La cabecera es opcional y la tabla aditiva.

### A3 · Panel honesto — PR «A3»

- Sustituir los mensajes «WhatsApp seguimiento enviado a…» (`useRoadside.ts:220, 273, 308, 332`): «enviado» significa hoy *aceptado por Twilio*, aunque luego no se entregue. Se muestra el estado real del outbox: *Pendiente · Simulado · Aceptado · Entregado · Leído · No entregado (motivo) · Omitido (motivo)*.
- Etiqueta de estado de los avisos en la ficha y en la lista. Se integra **después de #900**, que también toca la lista.
- «Reenviar» solo se ofrece si el motivo lo permite.

**Criterio de aceptación:** ningún texto del panel afirma que se ha enviado o notificado algo sin un estado del outbox que lo respalde.

**Reversión:** revertir el PR, que es solo de interfaz.

### A4 · App del técnico (Flutter) — PR aparte «A4»

- `assistance_detail_screen.dart:148` dice «se notificará al cliente por WhatsApp» siempre. `send-eta` ya devuelve `whatsapp.status`: el aviso debe depender de él («Aviso enviado al cliente» / «No se ha podido avisar al cliente: motivo»).
- **Va en un PR propio** porque, según `CLAUDE.md` §5, cada merge que toca `flutter_app` sube la versión y compila la APK y la versión de iOS en TestFlight. Antes de cada commit hay que pasar `scripts/check-versions.sh`.

**Criterio de aceptación:** la app nunca confirma un aviso que no ha salido. `flutter analyze` y `flutter test` en verde.

**Reversión:** revertir el PR (y la versión siguiente vuelve a publicar el texto anterior).

---

## FASE B — Mobilink Driver

### B0 · Dependencias

- **#900** debe entrar antes de B3, que se construye sobre su `resumen`.
- **#872** es opcional: mejora la carga del portal en 3G, pero su sesión tiene que rebasarlo antes sobre `main`. El piloto puede empezar sin él.
- **#871** no es necesario para el piloto propuesto (ver 1.3), y lo será para acotar por taller más adelante.

### B1 · Piloto controlado e integración en el alta — PR «B1»

- **Interruptor de piloto que no depende de `tallerId`:** `DRIVER_ASSIST_PILOTO=1` (junto con `DRIVER_ACTIVO=1`).
  - El bloque «Pedir datos al conductor» aparece **solo** en las asistencias en las que quien crea marca la casilla «Piloto Mobilink Driver».
  - En el resto, Driver no se ofrece.
  - Si en el futuro hay `tallerId`, se usa la lista de talleres que ya existe.
- **Dos fases de piloto:**
  1. **Sin plantillas ni envío real:** canal **«copiar enlace»**, que ya existe. Quien atiende copia el enlace y se lo manda al conductor desde su propio WhatsApp. Valida el portal, los 5 idiomas, las fotos, la comparación y la incorporación **sin que el sistema mande nada**. Requiere tu autorización para activar `DRIVER_ACTIVO`, `DRIVER_ASSIST_PILOTO` y `VITE_DRIVER_ACTIVO` en producción, o se hace en staging.
  2. **WhatsApp real:** con las plantillas T5 aprobadas, `DRIVER_ENVIO_REAL=1` y `DRIVER_CANAL_WHATSAPP=1`. Autorización aparte.
- **Integración en el alta:** el cuerpo del alta acepta un campo opcional `solicitarConductor: { campos[], idioma, canal }`. Después del INSERT, el servidor llama a `servicio.crear` de Driver y registra el envío en `assist_notificaciones` (`tipo = driver_enlace`).
  - Si Driver falla, **la asistencia sigue creada** y el fallo se ve.
  - Con la idempotencia de A2, un reintento no crea dos solicitudes.
- **Envío de Driver con estados:** añadir `statusCallback` al envío (hoy no lo pide, `docs/mobilink-driver.md:428-440`) y actualizar `envioEstado` de `driver_solicitudes` desde `/api/whatsapp/status`.
- **Plantilla por idioma:** `DRIVER_WHATSAPP_CONTENT_SID_<IDIOMA>` con respaldo en `es` (ver A0).

### B2 · Qué datos se piden

**Lo que ya existe:** el operador marca los campos, 17 en `CAMPOS_DRIVER`, y el enlace solo enseña y solo acepta esos (minimización ya implementada).

**Mejora propuesta (estudio e implementación ligera):**
- **Preselección según lo que falta en el alta:**
  - sin ubicación → `ubicacion` + `puntoCarretera`;
  - sin matrícula → `matricula`;
  - sin teléfono de contacto alternativo → `telefonoContacto`.
- **Plantillas por tipo de avería**, alineadas con `TIPOS_INCIDENCIA`:
  - *pinchazo* → `posicionNeumatico`, `ruedaGemela`, `medidaNeumatico`, `fotos`, `puedeCircular`, `zonaPeligrosa`;
  - *batería o arranque* → `ubicacion`, `fotos`, `puedeCircular`;
  - *accidente* → `zonaPeligrosa`, `mercanciasPeligrosas`, `fotos`, `vehiculoCargado`.
- El operador siempre puede quitar o añadir campos antes de enviar. Sin campos nuevos en el portal: solo cambia qué se marca.

### B3 · Pendientes y recibidos en Assist — PR «B3» (después de #900)

- En la ficha, un bloque «Datos del conductor» con tres listas, sobre `server/driver/comparar.ts` sin cambiar su lógica:
  - **Pendientes:** pedidos y aún sin respuesta.
  - **Recibidos:** marcas `confirmado` o `aportado`.
  - **Discrepancias:** marca `discrepancia`, con botón para revisar.
- En la lista: reutilizar la etiqueta y el banner del #900. En el alta rápida (Fase C), los campos pedidos se muestran como «Pendiente · conductor».

### Pruebas de la Fase B

- Las pruebas existentes de Driver (`server/driver/*.test.ts`, aislamiento, complemento) en verde, sin modificarlas.
- Nuevas:
  - gating por `DRIVER_ASSIST_PILOTO` y la casilla de la asistencia;
  - alta con `solicitarConductor` → solicitud creada con los campos pedidos;
  - alta idempotente → una sola solicitud;
  - Driver caído → asistencia creada y fallo visible;
  - elección de plantilla por idioma con respaldo en `es`;
  - callback de estado → `envioEstado` actualizado.
- Portal con Playwright y emulación de iPhone (GPS simulado, foto de prueba) en los 5 idiomas.
- Comparación: los 4 casos de marca y el 409 por `actualVisto` (ya cubiertos en `comparar.test.ts`; se añaden los nuevos campos preseleccionados).

### Criterios de aceptación de la Fase B

- Con los interruptores apagados (producción hoy), **nada cambia**: ni rutas, ni build, ni interfaz.
- Con el piloto en canal «copiar», una asistencia de prueba recorre todo el circuito sin ningún envío desde el sistema:
  - alta con la petición;
  - enlace;
  - respuesta del conductor en otro idioma;
  - pendientes, recibidos y discrepancias en la ficha;
  - incorporación campo a campo.
- Una discrepancia nunca se aplica sin decisión del operador.

### Reversión de la Fase B

- `DRIVER_ACTIVO` o `DRIVER_ASSIST_PILOTO` sin definir: el módulo se apaga y las rutas no se montan (`server/index.ts:24425`).
- `VITE_DRIVER_ACTIVO` exige recompilar para retirar el portal.
- Las tablas `driver_*` se quedan, aditivas.
- Las notas ya incorporadas a una asistencia permanecen, porque forman parte del expediente.

---

## FASE C — Alta rápida desde el iPhone (web móvil)

### C1 · Interpretar ubicaciones pegadas — PR «C1»

- `server/assist/ubicacionDeTexto.ts`: función pura con lo que el webhook ya sabe hacer, en un módulo nuevo:
  - enlaces de Google Maps (`extraerEnlaceMapa` + `fetchSeguro` con `HOSTS_MAPAS`, 5 redirecciones, 5 s);
  - coordenadas DMS;
  - coordenadas decimales.
  - **El webhook no se modifica en esta fase**, para no chocar con nada. Se unifica en la Fase D.
- `POST /api/assist/ubicacion/resolver { texto }` → `{ lat, lng, direccion, origen: 'enlace_maps'|'coordenadas'|'dms' }`, con geocodificación inversa.
- El alta también resuelve `googleMapsUrl` en el servidor si llega sin coordenadas (hoy solo se guarda, `index.ts:10011`).

### C2 · Pantalla «Alta rápida» — PR «C2»

- **Componente nuevo:** `src/components/assist/altaRapida/AltaRapida.tsx`, más sus bloques.
  - Se abre por defecto en pantallas estrechas, con un interruptor «Usar el formulario completo» que **se recuerda**.
  - Produce el **mismo `RoadsideAssistanceDraft`** que el formulario actual: «Formulario completo» abre el existente **con todo lo ya escrito**, sin perder nada.
- **Bloque 1 · Quién**
  - Solicitante: `BuscadorCliente` + persona + autorización o cita, todo reutilizado.
  - Cliente (empresa del servicio).
  - **Teléfono del conductor**, el destinatario del WhatsApp: `type="tel"`, `inputMode="tel"`, `autoComplete="tel"`, botón **«Pegar»** y normalización a E.164 con aviso si no es válido.
  - Casilla «el servicio es para el solicitante», la que ya existe.
  - **Aviso de duplicado:** si ese teléfono o esa matrícula tienen una asistencia abierta, se muestra antes de crear.
- **Bloque 2 · Vehículo, ubicación y avería**
  - Matrícula y remolque: `autoCapitalize="characters"`, `autoCorrect="off"`, `spellCheck=false`, validación de formato **como aviso, no como bloqueo** (hay matrículas extranjeras). País de la matrícula.
  - **Ubicación del vehículo averiado**, con el **origen siempre visible**:
    - «Pegar enlace o coordenadas» (C1);
    - «Buscar dirección» (`/api/geocode`, ya existe);
    - «Marcar en el mapa»;
    - «Lugar conocido»;
    - **«Pedir la ubicación al conductor»** (Bloque 3), la opción recomendada cuando quien crea no está con el vehículo.
  - **«Estoy junto al vehículo: usar mi ubicación»**, como **opción secundaria y explícita**:
    - nunca se rellena sola;
    - pide confirmación;
    - guarda `ubicacionOrigen = 'dispositivo_creador'`.

    Así **no se confunde la ubicación de quien crea con la del vehículo**: cada coordenada queda con su origen (`maps`, `coordenadas`, `direccion`, `mapa`, `lugar_conocido`, `dispositivo_creador`, `conductor_whatsapp`, `conductor_driver`). El origen se guarda en una tabla nueva `assist_alta_origenes` (sin tocar `roadside_assistances`) o, si no, en el backoffice. Se decide al implementar con la opción menos invasiva.
  - Avería: **chips** alineados con los tipos de Driver (pinchazo, mecánica, batería, combustible, bloqueo, accidente, otro) + texto. Los chips se guardan en la descripción y en el Back Office (`tiposAsistencia`), sin columnas nuevas.
- **Bloque 3 · Qué pedimos por WhatsApp**
  - «Enviar seguimiento por WhatsApp» (T1), con el estado real de la Fase A.
  - «Pedir datos al conductor (Mobilink Driver)», visible solo con el piloto activo: campos preseleccionados según lo que falta (B2), idioma y canal.
  - Los campos pedidos aparecen en los bloques 1 y 2 como **«Pendiente · conductor»**, no como vacíos.
- **Resto del formulario:** operario, furgoneta Webfleet, cola, prioridad, trabajos, subcontratación, observaciones y Back Office quedan **a un toque**, en «Más datos» o el formulario completo, con su funcionamiento actual.

### C3 · Pegar WhatsApp y borradores — PR «C3»

- **«Pega aquí el mensaje»** (WhatsApp, correo o texto): reutiliza `POST /api/roadside-backoffice/ai-extract`, que ya está en producción.
  - Los resultados llegan como **sugerencias con la etiqueta «IA»**: se aplican solas solo en campos **vacíos**; si el campo ya tiene valor, se muestra la discrepancia para decidir.
  - Si el texto trae un enlace de Maps, pasa por C1.
  - Los datos de Back Office (neumático, ADR, carga…) van a su sitio.
- **Borradores:**
  - guardado automático local en el iPhone (IndexedDB, con `localStorage` de respaldo) cada pocos segundos, con la **clave de idempotencia** de A2;
  - al volver aparece «Tienes un alta sin terminar»;
  - se borra al crear.
  - Limitación conocida: Safari puede vaciar el almacenamiento de webs que no se visitan en 7 días. Un borrador en el servidor se deja como mejora posterior.

### Pruebas de la Fase C

- Unitarias:
  - `ubicacionDeTexto` con enlaces largos y cortos (fijados como texto de prueba, **sin red**), DMS, decimales y hosts falsos (`maps.app.goo.gl.atacante.tld` debe rechazarse);
  - normalización E.164;
  - validación de matrícula;
  - paso del borrador al formulario completo **sin perder ningún campo** (prueba que recorre todas las claves de `RoadsideAssistanceDraft`).
- Playwright con **emulación de iPhone** (`devices['iPhone 13']`):
  - alta con 4 datos en menos de 60 s;
  - pegar un enlace de Maps;
  - pegar un mensaje y revisar las sugerencias;
  - recargar a mitad y recuperar el borrador;
  - corte de red al crear → sin duplicado (A2);
  - «Formulario completo» conserva todo;
  - teclado correcto (`inputmode`, `type`).
- Regresión: el formulario de escritorio sin cambios (las pruebas existentes) y el alta desde la bandeja de WhatsApp y desde redirección.

### Criterios de aceptación de la Fase C

- Desde un iPhone se crea una asistencia válida con teléfono del conductor + matrícula + ubicación (o «pedir al conductor») + avería en **menos de 60 s**.
- Ninguna funcionalidad del formulario actual queda inaccesible: lista de comprobación del informe de auditoría, §22.
- Ninguna coordenada se guarda sin origen, y la del dispositivo de quien crea solo con confirmación explícita.
- Un borrador sobrevive a una recarga y a un cierre de Safari.

### Reversión de la Fase C

- El interruptor de usuario «Usar el formulario completo» y una variable de build `VITE_ALTA_RAPIDA=0` devuelven la pantalla de hoy.
- El endpoint C1 es aditivo.
- Revertir los PR no afecta a las asistencias creadas, que son asistencias normales.

---

## FASE D — Recepción inteligente por asistencia

### D1 · Enrutado individual en modo sombra — PR «D1»

- `server/whatsapp/enrutado/asignar.ts` (puro): dado un mensaje entrante y unos candidatos, devuelve `{ tipo: 'asignado', sistema, expedienteId, via } | { tipo: 'ambiguo', candidatos } | { tipo: 'sin_coincidencia' }`. Orden de prioridad:
  1. **Mensaje citado:** `OriginalRepliedMessageSid` contra el `sid` de `assist_notificaciones` (Fase A) y `driver_solicitudes.envioSid`. Es el patrón que ya usan las citas (`citasCandidatas` / `eligeCitaParaRespuesta`).
  2. **Referencia en el texto:** el número de asistencia o la matrícula de una asistencia abierta **de ese mismo remitente**.
  3. **Teléfono:** `From` en E.164 contra las asistencias **abiertas** de Assist (`customerPhone`, teléfono de Driver) y, **por separado**, las de Central Pro.
     - Una sola coincidencia → asignado.
     - Más de una, o coincidencias en los dos sistemas → **ambiguo: no se asigna**.
  4. Si hay una **captura manual activa** y nada de lo anterior coincide → la captura, como hoy, para no romper el uso real de reenvío desde la oficina.
- **Modo sombra** (`WHATSAPP_ENRUTADO=sombra`): el webhook calcula la asignación y la **guarda** en `whatsapp_asignaciones` (`mensajeId`, `sistema`, `expedienteId`, `via`, `estado`, `decididoPor`), pero **sigue enrutando como hoy**. Así se mide con mensajes reales cuánto acierta antes de que decida nada.
- **Enganche en `/api/whatsapp/inbound`:** una llamada después de guardar el mensaje en bruto. Citas y recobros, que se procesan antes, **no se tocan**.

### D2 · Bandeja «Pendientes de asignar» y volcado al llegar — PR «D2»

- Los mensajes `ambiguo` o `sin_coincidencia` (que no sean de citas, recobros ni captura) aparecen en una bandeja para asignarlos a mano a una asistencia de Assist o Central. Sustituye a la bandeja de borradores, que hoy acumula ruido: 234 pendientes y ninguno convertido. La bandeja antigua se mantiene hasta que se compruebe la nueva.
- Asignado un mensaje (automática o manualmente):
  - los adjuntos van **al momento** a `roadside_assistance_files` o `connect_assistance_files`, según el `sistema`;
  - la ubicación y los datos leídos por la IA quedan como **sugerencias**.
- **Contaminación cero:** cada operación lleva `sistema` y comprueba que el expediente existe en ese sistema; hay pruebas de aislamiento como las de `server/driver/aislamiento.http.integration.test.ts`.

### D3 · Sugerencias con comparación, sin sobrescribir — PR «D3»

- La IA pasa a **incremental**: analiza cada mensaje asignado con el contexto de su asistencia, sin esperar a cerrar una sesión.
- Cada dato sugerido se compara con lo que consta, con **la misma lógica de marcas que Driver** (`server/driver/comparar.ts`: `confirmado|aportado|discrepancia`, misma regla de 150 m para ubicaciones):
  - `aportado` en un campo vacío → se puede aplicar con un toque;
  - `discrepancia` → nunca se aplica sin decisión;
  - la aplicación exige `actualVisto` y devuelve 409 si el campo cambió mientras se revisaba;
  - **`customerPhone` nunca se sobrescribe desde la IA sin confirmación explícita**: es el destinatario de todos los avisos.
- Se corrige de paso el modal actual de captura: «Aplicar todos» deja de pisar campos ya rellenos y muestra la discrepancia.

### D4 · Vocabulario único de neumáticos — PR «D4»

- `shared/neumaticos.ts` (puro, compartido por el servidor y el panel):
  - `eje`: dirección | tracción | arrastre | remolque, con número de eje opcional;
  - `lado`: izquierda | derecha;
  - `rueda`: simple | gemela interior | gemela exterior;
  - `medida` normalizada (por ejemplo `315/80 R22.5`), con validación por expresión regular;
  - **traducciones** desde los tres vocabularios actuales: `POSICIONES_NEUMATICO` + `ruedaGemela` de Driver, `ejeAfectado` + `posicionRueda` del Back Office y el texto de la IA.
- **Relación con TyreControl:** se define cómo traducir la pista unificada a una **sugerencia** de posición de TC, pero **no se escribe `tcPosicionCodigo`**. Ese código depende de la configuración del vehículo en TC y lo sigue fijando el flujo actual (`server/tyrecontrol/router.ts:290`). Antes de implementar D4 se revisa con la sesión de TyreControl para no duplicar su modelo ni interferir con su Fase 0.

### Pruebas de la Fase D

- Unitarias de `asignar.ts`:
  - mensaje citado con el SID de seguimiento, de estado y de Driver;
  - referencia en el texto;
  - teléfono con una, dos y cero asistencias abiertas;
  - mismo teléfono en Assist y en Central → ambiguo;
  - captura activa + teléfono desconocido → captura (como hoy);
  - números con y sin prefijo y con `whatsapp:`.
- Integración con **entrantes firmados simulados** (script nuevo, que no envía nada a WhatsApp):
  - citas y recobros siguen igual;
  - en modo sombra, el enrutado observable es idéntico al de hoy;
  - adjuntos al expediente correcto y nunca al del otro sistema.
- Duplicados y desorden: el mismo `MessageSid` dos veces → una asignación; mensajes que llegan desordenados → las sugerencias usan la hora de WhatsApp cuando esté disponible, si no la de llegada, y una ubicación posterior no pisa una ya decidida.
- Neumáticos: tabla de equivalencias completa en los dos sentidos y medidas válidas y no válidas.

### Criterios de aceptación de la Fase D

- En modo sombra, con al menos 2 semanas de mensajes reales (tú decides cuándo):
  - % de asignaciones automáticas que coinciden con lo que hizo la oficina;
  - **cero asignaciones a un sistema equivocado**.
  - Solo con esos números se propone pasar a `activo`.
- Ningún dato contradictorio se escribe sin validación.
- La captura manual sigue funcionando como hoy mientras exista.

### Reversión de la Fase D

- `WHATSAPP_ENRUTADO=off` (o sin definir): el webhook vuelve exactamente al enrutado actual.
- Las tablas `whatsapp_asignaciones` y de sugerencias se quedan, aditivas.
- Los adjuntos ya volcados permanecen en su expediente, que es el correcto por diseño.

---

## 2. Estrategia de pruebas sin WhatsApp real

| Capa | Qué garantiza | Dónde |
|---|---|---|
| Enviador doble (patrón `usarEnviador` de Driver y `adaptadorWhatsApp` de Satisfaction) | Las pruebas automáticas nunca llaman a Twilio | vitest, CI |
| `ASSIST_WHATSAPP_MODO=simulado` y `DRIVER_ENVIO_REAL` sin definir | El servidor arrancado no envía | Local y staging |
| Bloqueo de salidas del #877 (`MOBILINK_ENTORNO=staging`) | Aunque algo fallase, `api.twilio.com` está cortado | Staging |
| Callbacks y entrantes **firmados simulados** (scripts nuevos, con el token de pruebas, y que se niegan a correr contra producción como `simular-callback-twilio.mjs`) | Prueba de firma, estados y enrutado sin Meta | Local y staging |
| Playwright con emulación de iPhone | Alta rápida, portal del conductor, teclados y GPS simulado | Local y CI |
| Consultas de solo lectura a producción (`consulta-prod.sh`) | Medir antes y después: `waStatus`, duplicados, asignaciones en sombra | Producción (solo lectura) |

Antes de cada commit: `bash scripts/check-versions.sh`. Antes de proponer un merge: CI verde **sobre el commit de código** y diff completo contra `main` revisado (`CLAUDE.md` §4), y siempre **con tu autorización expresa**.

---

## 3. Orden de ejecución

| # | PR | Depende de | Toca ficheros compartidos | Interruptor | Riesgo |
|---|---|---|---|---|---|
| 1 | **A0** documentación de plantillas y variables | — | No | — | Nulo |
| 2 | **A1** outbox y envío en el servidor | #870 (recomendado), #871 (mismo handler) | `server/index.ts` (4 enganches), `useRoadside.ts` | `ASSIST_WHATSAPP_MODO` | Bajo (`legado` = como hoy) |
| 3 | **A2** idempotencia del alta | #871 | `server/index.ts` (alta), cliente del alta | Cabecera opcional | Bajo |
| 4 | **A3** panel honesto | A1, #900 | `RoadsideAssistanceView.tsx`, `useRoadside.ts` | — | Bajo |
| 5 | **A4** texto de la app del técnico | A1 | `flutter_app` (versión + TestFlight) | — | Bajo, con publicación |
| 6 | **C1** ubicación desde texto | — | Mínimo (alta: `googleMapsUrl`) | — | Bajo |
| 7 | **C2** alta rápida | A1, A2, C1 | `RoadsideAssistanceView.tsx` (montaje) | `VITE_ALTA_RAPIDA` + preferencia | Bajo |
| 8 | **C3** pegar mensaje y borradores | C2 | No | — | Bajo |
| 9 | **B1** piloto Driver en el alta | A1, A2, C2 | `server/driver/*` (envío e idioma), alta | `DRIVER_ACTIVO` + `DRIVER_ASSIST_PILOTO` | Bajo (apagado) |
| 10 | **B2** preselección de campos | B1 | `DatosConductor.tsx` | — | Bajo |
| 11 | **B3** pendientes y recibidos | B1, #900 | Ficha | — | Bajo |
| 12 | **D1** enrutado en sombra | A1 | `/api/whatsapp/inbound` (1 enganche) | `WHATSAPP_ENRUTADO` | Bajo (sombra) |
| 13 | **D2** bandeja y volcado | D1 | `/inbound`, `server/connect` (solo lectura y archivo) | Ídem | Medio: comparte el número con Central |
| 14 | **D3** sugerencias con comparación | D2 | Modal de captura | Ídem | Medio |
| 15 | **D4** vocabulario de neumáticos | Revisión con la sesión de TC | `shared/` | — | Bajo |

C va antes que B porque el bloque 3 del alta rápida es donde se integra Driver, y porque A + C ya dan valor sin activar nada nuevo en producción.

**Puntos en los que necesito tu autorización:**
- cada merge;
- crear y aprobar las plantillas;
- cada cambio de variable en Render (activación de A1, piloto B fase 1 y fase 2, Fase D en `activo`);
- montar staging si se quiere probar de extremo a extremo allí;
- el teléfono de prueba para el primer envío real.

---

## 4. Riesgos y cómo se cubren

| Riesgo | Mitigación |
|---|---|
| Cambiar el webhook único rompe citas, recobros o Central | Citas y recobros quedan antes y no se tocan; modo sombra primero; pruebas de regresión de los tres caminos |
| Meta rechaza o reclasifica una plantilla | Textos sin promoción, con ejemplos; `legado` y `simulado` mientras tanto; sin plantilla, el aviso queda `omitido` con motivo, no en silencio |
| Conflictos en `server/index.ts` con otras sesiones | Enganches de pocas líneas, ramas cortas, `git merge origin/main` antes de empezar cada PR (`CLAUDE.md` §1) |
| Confundir la ubicación de quien crea con la del vehículo | Origen obligatorio en cada coordenada; «mi ubicación» solo con confirmación |
| Asignar un mensaje a la asistencia equivocada | Ambiguo = no se asigna; sombra con medición antes de activar |
| Interferir con TyreControl | No se toca `server/tyrecontrol/*` ni las columnas `tc*`; D4 se revisa con su sesión |
| Duplicar el trabajo de #900 o #872 | B3 se monta sobre #900; el portal ligero sigue siendo cosa del #872 |
