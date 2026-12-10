# Alta móvil y WhatsApp · piloto en staging

Cómo se prueban **A1, A2, A3, C1, C3a, C2 y C3b** juntos en el staging del
#877, desde un iPhone, sin tocar producción y **sin mandar ni un WhatsApp
real**. Todo lo que «manda el conductor» lo genera el **simulador**, una
página de staging que se abre en el mismo iPhone.

Autorizado por la persona el 10/12/2026 («Autorización del piloto en
staging»): despliegue manual y variables **solo en staging**. No autoriza:
merge a `main`, producción, migraciones en producción, WhatsApp reales,
Mobilink Driver, TyreControl ni Webfleet reales, ni tocar ramas de otras
sesiones.

---

## 1. Aislamiento de staging (comprobado antes de desplegar)

| Qué | Estado | Cómo se ha comprobado |
|---|---|---|
| Base de datos | propia (`roninkyaqspavnggmdfm`), no la de producción (`qhbtpebfkckzmtdcutvv`) | usuario de `DATABASE_URL` en Render (sin leer la contraseña) |
| Supabase y almacén | proyecto de pruebas | `SUPABASE_URL` y `VITE_SUPABASE_URL` |
| Marca de pruebas | `mobilink_meta.entorno = 'pruebas'` | el arranque de staging se para sin ella |
| `TWILIO_AUTH_TOKEN` | **distinto** del de producción (huella comparada, valor no mostrado) | sin `TWILIO_ACCOUNT_SID` ni número: con él no se puede enviar nada |
| WhatsApp / SMS | sin número de envío, modo `simulado` y Twilio cortado por el bloqueo | tres barreras independientes |
| Push (FCM) | sin credenciales de Firebase; con el simulador, el push **no sale**: se anota y se ve en el simulador | `sendFcmNotification` |
| Correo | sin SMTP | variables |
| Webfleet | sin credenciales; posiciones **simuladas** de furgonetas `SIM-…` | `WEBFLEET_SIMULADO=1` |
| TyreControl real | sin credenciales TC de producción; `webfleetCredenciales.ts` de TyreControl sin tocar | prueba automática |
| Webhook de WhatsApp | el número de Mobilink sigue apuntando a **producción**; staging no recibe nada de Twilio | la consola de Twilio no se toca |
| Salidas a internet | bloqueo de `server/core/entornoPruebas.ts`: solo base, Supabase y los hosts de `STAGING_HOSTS_PERMITIDOS` | log `[STAGING] bloqueado` |
| Simulador | solo existe si `MOBILINK_ENTORNO=staging` **y** `ALTA_SIMULADOR=1` **y** ninguna URL es de producción; en producción la ruta no se monta | prueba automática |

`STAGING_HOSTS_PERMITIDOS = api.openai.com,maps.app.goo.gl,goo.gl,maps.google.com,www.google.com,google.com`
(IA con la clave aparte y enlaces cortos de Google Maps; nada más).

## 2. Interruptores en staging

Servidor:

| Fase | Variable | Valor |
|---|---|---|
| A1 avisos por outbox | `ASSIST_WHATSAPP_MODO` | `simulado` (nunca `real`) |
| A2 alta idempotente | `ASSIST_ALTA_IDEMPOTENTE` | `1` |
| C1 ubicación pegada | `ASSIST_ALTA_RAPIDA_UBICACION` | `1` |
| C3a captura v2 | `ASSIST_CAPTURA_V2` | `1` |
| Simulador de WhatsApp entrante | `ALTA_SIMULADOR` | `1` |
| Webfleet simulado | `WEBFLEET_SIMULADO` | `1` |
| Salidas permitidas | `STAGING_HOSTS_PERMITIDOS` | la lista de §1 |

Compilación del panel (necesitan volver a desplegar):

| Fase | Variable | Valor |
|---|---|---|
| A3 estados de WhatsApp en el panel | `VITE_AVISOS_PANEL` | `1` |
| C1 ubicación pegada | `VITE_ALTA_RAPIDA_UBICACION` | `1` |
| C2 + C3b alta rápida iPhone | `VITE_ALTA_MOVIL_V2` | `1` |

**Mobilink Driver sigue apagado** (`DRIVER_ACTIVO` y `VITE_DRIVER_ACTIVO`
no se tocan).

Apagar = quitar la variable y volver a desplegar. Con todo apagado el panel
es el de antes.

## 3. Lo que tiene que hacer la persona

| # | Acción | Dónde |
|---|---|---|
| 1 | Clave de OpenAI **aparte** (proyecto propio de pruebas con límite de gasto), en `OPENAI_API_KEY`. Nunca la de producción. Sin ella el piloto funciona igual, sin IA | platform.openai.com → nuevo proyecto → límite; Render → mobilink-staging → Environment |
| 2 | Crear el usuario `operador.assist2@usuarios.sea` (contraseña a elegir) | Supabase de **pruebas** → Authentication → Add user |
| 3 | Ensayo de la 016: pegar `scripts/alta-movil/ensayo-016-staging.sql` y pulsar Run. Debe salir una tabla con todo «OK» | Supabase de **pruebas** → SQL Editor |

La semilla del piloto (operarios, furgonetas `SIM-…`, segundo operador) se
aplica sola al arrancar staging. Si el usuario 2 se crea después, se enlaza
en el siguiente arranque.

### Ensayo de la migración 016

`scripts/alta-movil/ensayo-016-staging.sql`, en una sola transacción:

1. **Identidad**: se para si no está la marca `pruebas` o si faltan tablas.
2. **Copia**: RLS, políticas y permisos de `anon` y `authenticated` de las
   cuatro tablas y sus secuencias, y sus filas, en el esquema `ensayo_016`.
3. **La 016 dos veces** (idempotencia).
4. **Comprobación**: RLS activo, 0 políticas, sin permisos, y **lectura
   real** como `anon` y `authenticated` (tiene que fallar). Si algo no
   cuadra, se deshace todo y dice qué.

Vuelta atrás: `scripts/alta-movil/ensayo-016-staging-vuelta-atras.sql`
(restaura exactamente lo de la copia).

Comprobado en local: se niega sin la marca, sale todo OK, segunda pasada
igual, la vuelta atrás reabre (anon vuelve a leer) y, si se omite la
aplicación, detecta las 21 comprobaciones malas y no deja nada a medias.
Ninguna otra rama toca los permisos de estas tablas, ninguna las lee con la
clave pública (Central Pro incluida) y el servidor es su dueño, así que no
le afecta.

## 4. Prueba desde el iPhone (20 pasos, ≈ 30 min)

Dos pestañas de Safari: **A** el panel, **S** el simulador. El simulador
se abre con el botón naranja «Abrir simulador (pruebas)» del propio alta.

1. **A**: `https://mobilink-staging.onrender.com` → entrar con
   `operador.assist` → Asistencias → Nueva. Arriba, «Captura WhatsApp»;
   abajo, «Crear asistencia» fijo.
2. **A**: en «Captura WhatsApp», escribir `+34 600 000 101` → «Pedir
   código». Sale un código de 6 cifras.
3. **A**: «Abrir simulador (pruebas)» → se abre **S** con el teléfono ya
   elegido. Pulsar «Enviar «MOBILINK VERIFICAR …»». Volver a **A**:
   «Empezar captura» se habilita solo, sin recargar.
4. **A**: «Empezar captura». El botón ahora dice «Abrir simulador» (en
   staging no hay WhatsApp).
5. **S**: «Ráfaga completa (6)»: texto reenviado, avería, ubicación GPS,
   foto de la tractora, foto del remolque y un PDF.
6. **A**: los contadores suben solos (6 mensajes, 2 fotos, 1 documento, 1
   ubicación). Las fotos son imágenes de verdad, marcadas «PRUEBA».
7. **S**: en «Enlace de Google Maps», pegar un enlace corto creado en el
   propio iPhone (Maps → un sitio público cualquiera → Compartir → Copiar)
   y «Enviar enlace». **A**: la ubicación se resuelve.
8. **S**: «Datos contradictorios» (otra matrícula y otro teléfono). **A**:
   «Terminar y analizar». Los campos en conflicto salen en rojo y «Crear»
   queda bloqueado hasta elegir. Elegir uno de cada.
9. **A**: revisar cada campo: su origen (mensaje original) y su estado. La
   IA no inventa: lo que no está en los mensajes queda vacío. (Sin clave de
   OpenAI el análisis dice que la IA no está disponible y se rellena a mano.)
10. **A**: Operario → `PRUEBAS Técnico Bruno` (Ana ya está ocupada con una asistencia de la semilla); Furgoneta → `PRUEBAS Furgoneta
    1`; Furgoneta Webfleet → `SIM-0001 — PRUEBAS Furgoneta 1 (simulada)`.
11. **A**: confirmar el seguimiento si lo pide y **pulsar «Crear» dos veces
    seguidas**: se crea **una** asistencia.
12. **A**: la ficha muestra operario, furgoneta, la posición **SIMULADA** de
    la furgoneta y el estado del WhatsApp «simulado · no sale nada». Las
    fotos y el PDF pasan a la asistencia (en menos de un minuto).
13. **S**: abajo, «Avisos push al técnico (simulados)»: aparece el aviso a
    Bruno. No ha salido ningún push real.
14. **A**: Nueva otra vez. En Operario, Bruno sale «· en la #N»: está ocupado.
15. **A**: «Empezar captura» en esta alta y luego «Pausar». **S**: «Foto
    tractora». **A**: sale «1 mensaje pendiente de asignar · Revisar» y
    **no** se ha añadido solo.
16. **A**: «Revisar»: se ve el mensaje, la hora y la foto. «A este alta» →
    pide confirmación → confirmar: entra en la captura.
17. **S**: «Enviar texto». **A**: «Revisar» → «Descartar» → confirmar:
    desaparece (queda registrado, no borrado). Otro texto → «Dejar sin
    asignar»: se queda donde estaba.
18. **A**: «Reanudar». **S**: «Mensaje duplicado» (el mismo mensaje dos
    veces): **A** cuenta uno. «Programar mensaje retrasado» a 30 s: llega
    solo al cabo de ese tiempo.
19. **A**: cerrar Safari del todo y abrir de nuevo la URL: la captura y lo
    escrito siguen. Modo avión al pulsar «Crear» en un alta: nunca dice «no
    se ha creado»; al volver la cobertura, la recupera **sin duplicar**.
20. **Aislamiento**: en una ventana privada, entrar con `operador.assist2`
    y abrir el simulador: no ve el teléfono ni los mensajes del primero, y
    si intenta enviar desde `+34 600 000 101`, el simulador lo rechaza.

Si algo no cuadra: captura de pantalla y número de paso.

## 5. Datos ficticios

- Del #877: empresa «PRUEBAS Mobilink», talleres, técnicos y asistencias
  `0000PR*`; usuarios `operador.assist`, `operador.central`, `admin.staging`.
- Del piloto: técnicos `PRUEBAS Técnico …` con código de operario y aptos
  para asistencia; furgonetas `PRUEBAS Furgoneta 1/2` con Webfleet
  `SIM-0001/2`; `operador.assist2` (acción 2).
- Teléfonos de reenvío `+34 600 000 1xx`, conductores `+34 600 000 2xx`;
  matrículas `0000…` y `…BBC`; fotos y PDF marcados «PRUEBA / datos
  ficticios».
- Todo se queda en staging.

## 6. Vuelta atrás de staging

1. Render → mobilink-staging → Deploys → el despliegue anterior (`6663d7eb`)
   → «Rollback»; o devolver la rama `staging` a ese commit y Manual Deploy.
2. Quitar las variables de §2.
3. Si se hizo el ensayo de la 016: `ensayo-016-staging-vuelta-atras.sql`.

## 7. Pruebas automáticas

- `scripts/alta-movil/comprobar-captura-iphone.mjs`: 38 comprobaciones,
  iPhone 13, servidor local con WhatsApp configurado.
- `scripts/alta-movil/comprobar-piloto-staging.mjs`: 38 comprobaciones,
  iPhone 13, servidor local **en modo staging** (simulador, almacén, push y
  Webfleet simulados, sin asignar, duplicados y retrasos).
- Cómo lanzarlas: cabecera de cada script. Ambas se niegan a correr contra
  Render, Supabase o mobilink.es.
