# Plantillas de WhatsApp · Alta móvil y WhatsApp (A0)

**Línea de trabajo:** «Mobilink Assist — Creación móvil y WhatsApp».
**Fecha:** 10/12/2026.
**Estado:** propuesta para enviar a aprobación de Meta. No hay ninguna plantilla dada de alta ni ninguna variable puesta en Render.

Estas plantillas sustituyen a los textos libres de hoy. Meta bloquea cualquier mensaje de texto libre fuera de la ventana de 24 h, y por eso, entre octubre y diciembre, **todos** los WhatsApp de seguimiento enviados acabaron en `undelivered`.

---

## 1. Reglas que se han seguido

### 1.1 Sobre el contenido

- **Categoría UTILITY.** Son mensajes de un servicio que el conductor ha pedido.
- **Nada promocional.** No hay agradecimientos de marca ni invitaciones a volver.
- **No se promete nada que el sistema no garantice:**
  - nada de «en tiempo real»;
  - nada de «te avisaremos»;
  - nada de «sigue su llegada».

  Dicen lo que hay detrás del enlace (el estado de la asistencia) y nada más.
- **Cuerpo con texto fijo suficiente** frente al número de variables.
- **Mismo contrato de variables que el código actual** (`server/index.ts` y `server/assist/notificaciones/plantillas.ts`), para no cambiar el envío:

| Plantilla | Variable de Render | {{1}} | {{2}} | {{3}} | {{4}} |
|---|---|---|---|---|---|
| T1 Seguimiento | `TWILIO_ROADSIDE_CONTENT_SID` | nombre | matrícula | URL de seguimiento | técnico |
| T2 Asignada | `TWILIO_TEMPLATE_ASIGNADA` | nombre | matrícula | técnico | — |
| T3 En camino | `TWILIO_TEMPLATE_EN_CAMINO` | nombre | matrícula | URL de seguimiento | técnico |
| T4 Finalizada | `TWILIO_TEMPLATE_FINALIZADA` | nombre | matrícula | URL del informe | — |
| T5 Driver (×5 idiomas) | `DRIVER_WHATSAPP_CONTENT_SID_<IDIOMA>` | quién lo pide | URL del portal | — | — |

### 1.2 Sobre las variables

- **Numeradas sin saltos y en orden de aparición.** {{1}} aparece antes que {{2}}, {{2}} antes que {{3}}, y así sucesivamente.
  - La versión anterior de T3 ponía {{4}} antes que {{2}} y {{3}}. Se ha reescrito para que el orden sea 1-2-3-4 **sin cambiar qué significa cada número**, así que el código no cambia.
- **Ninguna variable al principio ni al final del cuerpo.**
- **Ninguna variable pegada a otra.**
- **Un espacio antes del punto que sigue a una URL** (`{{3}} .`), para que el punto no acabe dentro del enlace en algunos clientes.

### 1.3 Reglas de Meta sin verificar hoy

Desde este entorno no se puede abrir la documentación de Twilio ni la de Meta: la red bloquea `twilio.com` y `developers.facebook.com`. Las reglas de 1.2 son las que Meta aplicaba según mi conocimiento, **no las he podido contrastar hoy**. Si al enviarlas Meta rechaza alguna, el motivo del rechazo manda sobre este documento.

### 1.4 Valores de reserva que pone el código

Cuando falta un dato, el servidor (A1) no deja la variable vacía, porque Meta rechaza variables vacías:

| Dato | Valor que se envía |
|---|---|
| Nombre | `cliente` |
| Matrícula | `indicado en la solicitud` |
| Técnico | `pendiente de asignar` |

Si falta la URL que la plantilla necesita, el aviso **no sale** y queda `omitida` con su motivo.

---

## 2. Las cuatro plantillas operativas (castellano)

### T1 · Seguimiento

- **Nombre:** `mobilink_asistencia_seguimiento_es`
- **Variable:** `TWILIO_ROADSIDE_CONTENT_SID`

> Hola {{1}}, hemos registrado tu solicitud de asistencia en carretera para el vehículo {{2}}. Puedes consultar el estado de la asistencia en este enlace: {{3}} . Técnico asignado: {{4}}. Este es un mensaje automático de Mobilink.

**Ejemplo completo:**

> Hola Transportes Ejemplo, hemos registrado tu solicitud de asistencia en carretera para el vehículo 1234ABC. Puedes consultar el estado de la asistencia en este enlace: https://mobilink-solutions.com/seguimiento/ejemplo . Técnico asignado: pendiente de asignar. Este es un mensaje automático de Mobilink.

Cambio respecto a la propuesta anterior: se ha quitado «en tiempo real».

### T2 · Técnico asignado

- **Nombre:** `mobilink_asistencia_asignada_es`
- **Variable:** `TWILIO_TEMPLATE_ASIGNADA`

> Hola {{1}}, hemos asignado un técnico a la asistencia del vehículo {{2}}: {{3}}. Puedes responder a este mensaje si necesitas indicarnos algo. Este es un mensaje automático de Mobilink.

**Ejemplo completo:**

> Hola Ana, hemos asignado un técnico a la asistencia del vehículo 1234ABC: Jordi Puig. Puedes responder a este mensaje si necesitas indicarnos algo. Este es un mensaje automático de Mobilink.

Cambios respecto a la propuesta anterior:
- Se ha quitado «Te avisaremos en cuanto salga». El aviso de «en camino» puede no salir (sin plantilla, sin teléfono, número que no ha autorizado…), así que no se promete.
- La invitación a responder abre la ventana de 24 h si el conductor contesta, y es útil para la recepción por WhatsApp (fase D).

### T3 · En camino

- **Nombre:** `mobilink_asistencia_en_camino_es`
- **Variable:** `TWILIO_TEMPLATE_EN_CAMINO`

> Hola {{1}}, el técnico que atenderá el vehículo {{2}} ha salido hacia el lugar de la asistencia. Puedes consultar el estado en este enlace: {{3}} . Técnico: {{4}}. Por tu seguridad, espera en un lugar protegido y fuera de la calzada.

**Ejemplo completo:**

> Hola Ana, el técnico que atenderá el vehículo 1234ABC ha salido hacia el lugar de la asistencia. Puedes consultar el estado en este enlace: https://mobilink-solutions.com/seguimiento/ejemplo . Técnico: Jordi Puig. Por tu seguridad, espera en un lugar protegido y fuera de la calzada.

Cambios respecto a la propuesta anterior:
- Orden de variables 1-2-3-4 (antes 1-4-2-3).
- Se ha quitado «sigue su llegada»: el enlace no garantiza posición en directo.

### T4 · Finalizada

- **Nombre:** `mobilink_asistencia_finalizada_es`
- **Variable:** `TWILIO_TEMPLATE_FINALIZADA`

> Hola {{1}}, hemos finalizado la asistencia del vehículo {{2}}. Puedes consultar el informe del servicio en este enlace: {{3}} . Este es un mensaje automático de Mobilink.

**Ejemplo completo:**

> Hola Ana, hemos finalizado la asistencia del vehículo 1234ABC. Puedes consultar el informe del servicio en este enlace: https://mobilink-solutions.com/informe/ejemplo . Este es un mensaje automático de Mobilink.

Cambio respecto a la propuesta anterior: se ha quitado «Gracias por confiar en Mobilink», que es la frase que más fácilmente lleva a Meta a reclasificarla como *Marketing*.

> **En camino sin plantilla propia.** En el modo antiguo, si faltaba `TWILIO_TEMPLATE_EN_CAMINO`, «en camino» salía con la plantilla de seguimiento. En el outbox (A1) **no**: queda `omitida` con el motivo «falta la plantilla de WhatsApp aprobada». Así se evita mandar un texto que dice «hemos registrado tu solicitud» cuando el técnico ya ha salido.

---

## 3. Mobilink Driver · enlace privado del conductor (T5, cinco idiomas)

La plantilla actual de Driver es **una sola** (`DRIVER_WHATSAPP_CONTENT_SID`), y el texto de `server/driver/mensaje.ts` **empieza por una variable**, algo que Meta no admite. Se propone una plantilla por idioma activo.

Variables, iguales para todos los idiomas (`server/driver/envio.ts`):
- {{1}}: quién lo pide, por ejemplo «Mobilink Assist» o el nombre de la empresa.
- {{2}}: URL del portal.

La caducidad no va en el texto, para no añadir una variable; el portal la muestra al abrirse. Tampoco se promete que alguien vaya a contestar ni en cuánto tiempo.

| Idioma | Nombre | Variable de Render propuesta |
|---|---|---|
| es | `mobilink_driver_datos_es` | `DRIVER_WHATSAPP_CONTENT_SID_ES` |
| ca | `mobilink_driver_datos_ca` | `DRIVER_WHATSAPP_CONTENT_SID_CA` |
| en | `mobilink_driver_datos_en` | `DRIVER_WHATSAPP_CONTENT_SID_EN` |
| fr | `mobilink_driver_datos_fr` | `DRIVER_WHATSAPP_CONTENT_SID_FR` |
| pt | `mobilink_driver_datos_pt` | `DRIVER_WHATSAPP_CONTENT_SID_PT` |

**es · castellano**
> Hola. {{1}} necesita algunos datos de tu asistencia en carretera. Puedes enviarlos de forma segura en este enlace: {{2}} . Hazlo solo cuando estés en un lugar seguro. En caso de emergencia, llama al 112.

Ejemplo:
> Hola. Mobilink Assist necesita algunos datos de tu asistencia en carretera. Puedes enviarlos de forma segura en este enlace: https://mobilink-solutions.com/driver/ejemplo . Hazlo solo cuando estés en un lugar seguro. En caso de emergencia, llama al 112.

**ca · català**
> Hola. {{1}} necessita algunes dades de la teva assistència en carretera. Les pots enviar de manera segura en aquest enllaç: {{2}} . Fes-ho només quan siguis en un lloc segur. En cas d'emergència, truca al 112.

Ejemplo:
> Hola. Mobilink Assist necessita algunes dades de la teva assistència en carretera. Les pots enviar de manera segura en aquest enllaç: https://mobilink-solutions.com/driver/ejemplo . Fes-ho només quan siguis en un lloc segur. En cas d'emergència, truca al 112.

**en · English**
> Hello. {{1}} needs some details about your roadside assistance. You can send them securely using this link: {{2}} . Please only do this when you are in a safe place. In an emergency, call 112.

Ejemplo:
> Hello. Mobilink Assist needs some details about your roadside assistance. You can send them securely using this link: https://mobilink-solutions.com/driver/ejemplo . Please only do this when you are in a safe place. In an emergency, call 112.

**fr · français**
> Bonjour. {{1}} a besoin de quelques informations concernant votre assistance routière. Vous pouvez les transmettre en toute sécurité via ce lien : {{2}} . Ne le faites que lorsque vous êtes en lieu sûr. En cas d'urgence, appelez le 112.

Ejemplo:
> Bonjour. Mobilink Assist a besoin de quelques informations concernant votre assistance routière. Vous pouvez les transmettre en toute sécurité via ce lien : https://mobilink-solutions.com/driver/ejemplo . Ne le faites que lorsque vous êtes en lieu sûr. En cas d'urgence, appelez le 112.

**pt · português (Portugal)**
> Olá. {{1}} precisa de alguns dados da sua assistência em estrada. Pode enviá-los em segurança através desta ligação: {{2}} . Faça-o apenas quando estiver num local seguro. Em caso de emergência, ligue 112.

Ejemplo:
> Olá. Mobilink Assist precisa de alguns dados da sua assistência em estrada. Pode enviá-los em segurança através desta ligação: https://mobilink-solutions.com/driver/ejemplo . Faça-o apenas quando estiver num local seguro. Em caso de emergência, ligue 112.

### Revisión de las traducciones

Respecto a la propuesta anterior:

- **ca.** Se cambia «Pots enviar-les» por «Les pots enviar», más natural en el registro oral. «Quan siguis» es correcto: subjuntivo de *ser* para ubicación temporal.
- **en.** Se cambia «somewhere safe» por «in a safe place» y se añade «Please», que suena menos seco.
- **fr.**
  - «sur votre assistance» pasa a «concernant votre assistance».
  - Se usa «transmettre … via ce lien».
  - Se pone «Ne le faites que lorsque vous êtes en lieu sûr», que es la forma habitual.
  - Se respeta el espacio antes de los dos puntos, como manda la tipografía francesa.
- **pt.**
  - Es portugués europeo: «ligação» y no «link», «em estrada».
  - Se pone «em segurança» en vez de «com segurança».
  - Si los conductores fueran brasileños, haría falta una variante `pt_BR` aparte («link», «na estrada», «você»).
- **Todas.** «Emergencias: 112» pasa a una frase completa, para que no parezca un pie de página publicitario.

**Antes de enviarlas a Meta, conviene que las revise una persona nativa de cada idioma.** El idioma elegido en Twilio tiene que coincidir con el del texto (`es`, `ca`, `en`, `fr`, `pt_PT`); si no, Meta lo rechaza.

> *Cambio de código asociado (fase B, no en este PR).* El SID se elegirá por `idioma`, con el de `es` como respaldo. `DRIVER_WHATSAPP_CONTENT_SID` seguirá valiendo como SID de `es`, por compatibilidad.

---

## 4. Los nueve mensajes de ejemplo, de un vistazo

| # | Plantilla | Mensaje completo |
|---|---|---|
| 1 | T1 es | Hola Transportes Ejemplo, hemos registrado tu solicitud de asistencia en carretera para el vehículo 1234ABC. Puedes consultar el estado de la asistencia en este enlace: https://mobilink-solutions.com/seguimiento/ejemplo . Técnico asignado: pendiente de asignar. Este es un mensaje automático de Mobilink. |
| 2 | T2 es | Hola Ana, hemos asignado un técnico a la asistencia del vehículo 1234ABC: Jordi Puig. Puedes responder a este mensaje si necesitas indicarnos algo. Este es un mensaje automático de Mobilink. |
| 3 | T3 es | Hola Ana, el técnico que atenderá el vehículo 1234ABC ha salido hacia el lugar de la asistencia. Puedes consultar el estado en este enlace: https://mobilink-solutions.com/seguimiento/ejemplo . Técnico: Jordi Puig. Por tu seguridad, espera en un lugar protegido y fuera de la calzada. |
| 4 | T4 es | Hola Ana, hemos finalizado la asistencia del vehículo 1234ABC. Puedes consultar el informe del servicio en este enlace: https://mobilink-solutions.com/informe/ejemplo . Este es un mensaje automático de Mobilink. |
| 5 | T5 es | Hola. Mobilink Assist necesita algunos datos de tu asistencia en carretera. Puedes enviarlos de forma segura en este enlace: https://mobilink-solutions.com/driver/ejemplo . Hazlo solo cuando estés en un lugar seguro. En caso de emergencia, llama al 112. |
| 6 | T5 ca | Hola. Mobilink Assist necessita algunes dades de la teva assistència en carretera. Les pots enviar de manera segura en aquest enllaç: https://mobilink-solutions.com/driver/ejemplo . Fes-ho només quan siguis en un lloc segur. En cas d'emergència, truca al 112. |
| 7 | T5 en | Hello. Mobilink Assist needs some details about your roadside assistance. You can send them securely using this link: https://mobilink-solutions.com/driver/ejemplo . Please only do this when you are in a safe place. In an emergency, call 112. |
| 8 | T5 fr | Bonjour. Mobilink Assist a besoin de quelques informations concernant votre assistance routière. Vous pouvez les transmettre en toute sécurité via ce lien : https://mobilink-solutions.com/driver/ejemplo . Ne le faites que lorsque vous êtes en lieu sûr. En cas d'urgence, appelez le 112. |
| 9 | T5 pt | Olá. Mobilink Assist precisa de alguns dados da sua assistência em estrada. Pode enviá-los em segurança através desta ligação: https://mobilink-solutions.com/driver/ejemplo . Faça-o apenas quando estiver num local seguro. Em caso de emergência, ligue 112. |

---

## 5. Procedimiento de aprobación

Lo haces tú: desde aquí no hay acceso ni a Twilio ni a Meta.

1. Abrir Twilio Console → **Messaging → Content Template Builder → Create new**.
   - Tipo *Text*, con el nombre de arriba y el idioma del texto.
   - En el cuerpo, `{{1}}`, `{{2}}`…, con los **valores de ejemplo** de este documento.
2. Pulsar **«Save and submit for WhatsApp approval»** y elegir la categoría **Utility**. Comprobar que el remitente (`TWILIO_WHATSAPP_NUMBER`) es de la misma cuenta de WhatsApp Business.
3. Esperar a que la plantilla esté **Approved**: suele tardar entre unos minutos y 48 h. Si Meta la reclasifica como *Marketing* o la rechaza, apuntar el motivo exacto, ajustar el texto y reenviarla.
4. Copiar el **Content SID** (`HX` seguido de 32 caracteres hexadecimales). El servidor descarta cualquier valor con otro formato.
5. **No ponerlo todavía en Render.** Se pone en el paso de activación de A1 (ver `plan-tecnico.md`), primero en modo `simulado`.

---

## 6. Variables de Render

Solo inventario: **no se ha modificado ninguna**.

| Variable | Hoy en producción | Uso | Cuándo |
|---|---|---|---|
| `TWILIO_ROADSIDE_CONTENT_SID` | No existe | T1 | Activación de A1 |
| `TWILIO_TEMPLATE_ASIGNADA` | No existe | T2 | Activación de A1 |
| `TWILIO_TEMPLATE_EN_CAMINO` | No existe | T3 | Activación de A1 |
| `TWILIO_TEMPLATE_FINALIZADA` | No existe | T4 | Activación de A1 |
| `ASSIST_WHATSAPP_MODO` *(nueva, A1)* | — | `legado` (por defecto: como hoy) · `simulado` · `real` | Activación de A1 |
| `ASSIST_WHATSAPP_TELEFONOS_PRUEBA` *(nueva, A1)* | — | En `real`, los únicos teléfonos a los que se envía. Vacía = ninguno. `todos` = sin filtro | Activación de A1 |
| `ASSIST_WHATSAPP_MAX_HORA` *(nueva, A1)* | — | Tope de envíos reales por hora (30 por defecto) | Opcional |
| `ASSIST_WHATSAPP_CADUCIDAD_MIN` *(nueva, A1)* | — | Minutos que un aviso puede esperar en cola antes de caducar (15 por defecto) | Opcional |
| `TWILIO_FIRMA_ESTADO` *(del #870)* | — | `registrar` / `exigir` para la ruta antigua. El outbox exige firma siempre | Cuando entre #870 |
| `DRIVER_WHATSAPP_CONTENT_SID_{ES,CA,EN,FR,PT}` *(nuevas, B)* | — | T5 por idioma | Fase 2 del piloto de Driver |
| `TWILIO_WHATSAPP_NUMBER`, `PUBLIC_APP_URL`, `TWILIO_AUTH_TOKEN` | Existen | Remitente, base de los enlaces y de la URL de estado, firma de callbacks | Sin cambio |

---

## 7. Alternativa para una versión 2

Un botón «Ver estado» con URL dinámica (`https://mobilink-solutions.com/seguimiento/{{n}}`) en vez del enlace en el cuerpo. Meta lo revisa mejor y queda más limpio. A cambio, la variable de la URL pasaría a ser solo el token, lo que cambia el contrato de variables. Queda fuera de la v1.
