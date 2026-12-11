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

**Mobilink Driver**: `DRIVER_ACTIVO` y `VITE_DRIVER_ACTIVO` están
encendidos en staging por otra sesión (sus pruebas). **No se tocan.** El alta
con captura WhatsApp no depende de Driver: las dos baterías del iPhone pasan
con Driver encendido y con Driver apagado.

Apagar = quitar la variable y volver a desplegar. Con todo apagado el panel
es el de antes.

## 3. Lo que tiene que hacer la persona (una vez)

| # | Acción | Dónde |
|---|---|---|
| 1 | Clave de OpenAI **aparte** (proyecto propio de pruebas con límite de gasto), en `OPENAI_API_KEY`. Nunca la de producción. Sin ella el piloto funciona igual, sin IA | platform.openai.com → nuevo proyecto → límite; Render → mobilink-staging → Environment |
| 2 | Crear el usuario `operador.assist2@usuarios.sea` (contraseña a elegir) | Supabase de **pruebas** → Authentication → Add user |
| 3 | Ensayo de la 016 (§3.1) | Supabase de **pruebas** → SQL Editor |

La semilla del piloto (operarios, furgonetas `SIM-…`, segundo operador) se
aplica sola al arrancar staging. Si el usuario 2 se crea después, se enlaza
en el siguiente arranque de staging (al terminar las tres acciones, se reinicia y queda enlazado).

### 3.1 Ensayo de la migración 016

**Antes de pegar, comprobar que es el proyecto de PRUEBAS:**

1. La dirección del navegador tiene que contener
   `supabase.com/dashboard/project/roninkyaqspavnggmdfm`. Producción es
   `qhbtpebfkckzmtdcutvv`: si se ve esa, **parar**.
2. Project Settings → General → «Reference ID» = `roninkyaqspavnggmdfm`.
3. En el SQL Editor, ejecutar sola esta línea:
   `select valor from mobilink_meta.entorno;` → tiene que salir `pruebas`.
   En producción esa tabla no existe (comprobado en solo lectura) y da error.

Además, el propio ensayo se para solo si la base no tiene esa marca.

**Qué hace** `scripts/alta-movil/ensayo-016-staging.sql`, en una sola
transacción:

1. **Identidad**: se para si no está la marca `pruebas` o si faltan tablas.
2. **Copia**: RLS, políticas y permisos de `anon` y `authenticated` de las
   cuatro tablas y sus secuencias, y sus filas, en el esquema `ensayo_016`.
3. **La 016 dos veces** (idempotencia).
4. **Comprobación**: RLS activo, 0 políticas, sin permisos y **lectura real**
   como `anon` y `authenticated`. Si el editor no puede hacerse pasar por
   esos roles, esa fila sale «AVISO» (no «OK») y la lectura real se prueba
   desde fuera con la clave pública (`comprobar-anon-staging.sh`).

**Al terminar, la 016 QUEDA APLICADA en staging** (es un ensayo de la
migración real, no una simulación). Si alguna comprobación sale MAL, se
deshace todo y no queda nada aplicado. La tabla del final se ve en el
resultado del editor y queda guardada en `ensayo_016.resultado`.

Vuelta atrás: `scripts/alta-movil/ensayo-016-staging-vuelta-atras.sql`
(restaura exactamente lo de la copia; solo staging).

Comprobado en local: se niega sin la marca; sale todo OK; una segunda pasada
igual; la vuelta atrás reabre (anon vuelve a leer); si se omite la
aplicación, detecta las 21 comprobaciones malas y no deja nada a medias; y si
quien lo ejecuta no puede cambiar de rol, salen AVISO y no OK. Ninguna otra
rama toca los permisos de estas tablas, ninguna las lee con la clave pública
(Central Pro incluida) y el servidor es su dueño, así que no le afecta.

Antes del ensayo (11/12/2026), con la clave pública de staging: las cuatro
tablas de la 016 **se pueden leer** (200) y las nuevas del piloto ya dan 401.
Después tienen que dar 401 todas.

## 4. Acceso desde el iPhone

- **Entrar**: https://mobilink-staging.onrender.com/acceso (arriba pone
  «ENTORNO DE PRUEBAS — NO PRODUCCIÓN»). Usuario `operador.assist` y su
  contraseña.
- **Nueva asistencia (enlace directo)**:
  https://mobilink-staging.onrender.com/asistencias?tab=nueva
- **Simulador de WhatsApp (enlace directo)**:
  https://mobilink-staging.onrender.com/pruebas/simulador-whatsapp

Tras entrar, el panel va a «Inicio»: abrir entonces el enlace de Nueva
asistencia. El simulador usa la misma sesión: si dice «No hay sesión», entrar
primero en el panel en ese mismo Safari. Sugerencia: añadir los dos enlaces a
favoritos o a la pantalla de inicio (Compartir → Añadir a pantalla de inicio).

Staging está en el plan gratuito: si lleva un rato sin uso, la primera carga
tarda hasta un minuto (sale una pantalla de «SERVICE WAKING UP»). Esperar y
recargar.

## 5. Datos ficticios para copiar y pegar

Teléfono de reenvío (el que se registra en «Captura WhatsApp»):

    +34 600 000 101

Para el segundo operador:

    +34 600 000 102

Texto reenviado completo (simulador → «Texto libre» → marcar «reenviado»):

    Avería en AP-7 km 245 sentido Barcelona. Tractora 0000 PRB, remolque R 0000 BBC. Conductor Pedro Ficticio, teléfono 600 000 222. Pinchazo rueda delantera derecha 315/80 R22.5. Cliente: PRUEBAS Cliente Logística Inventada. Referencia PRUEBA-0001.

Corrección contradictoria (para ver discrepancias):

    Perdón, la tractora es 0000 PRZ y el teléfono 600 000 333.

Dirección escrita:

    Área de servicio de pruebas, Polígono Ficticio 12, Tarragona

Cliente para el campo «Cliente»: `PRUEBAS Cliente Logística Inventada`.
Operario: `PRUEBAS Técnico Bruno`. Furgoneta: `PRUEBAS Furgoneta 1`.
Webfleet: `SIM-0001 — PRUEBAS Furgoneta 1 (simulada)`.

Nada de esto existe: matrículas `0000…`, teléfonos `+34 600 000 …`.

## 6. Prueba de fotografías y documentos

Dos maneras, las dos desde el simulador y sin comandos:

1. **Ficheros de prueba ya preparados**: «Foto tractora», «Foto remolque»,
   «Documento PDF» o «Ráfaga completa (6)». Son imágenes y un PDF de verdad,
   marcados «PRUEBA / datos ficticios».
2. **Tus propios ficheros**: sección «Tu foto o documento» → tocar el campo
   → «Hacer foto», «Fototeca» o «Seleccionar archivo» → opcionalmente un
   texto → «Enviar mi foto o PDF». JPEG, PNG o PDF de hasta 7 MB; otro tipo
   de fichero se rechaza. **Solo fotos sin personas, matrículas reales ni
   documentos reales** (por ejemplo, un neumático, una pared, un folio en
   blanco).

Qué comprobar:

- en el alta, los contadores suben (fotos y documentos por separado);
- tocar la foto en el resultado de la captura: se abre la imagen;
- crear la asistencia y, en la ficha, las fotos y el PDF aparecen en sus
  ficheros (pueden tardar hasta un minuto: los incorpora un proceso
  periódico);
- con la captura en pausa, un fichero que llega va a «pendientes de
  asignar», con su miniatura.

Todo se guarda en el almacén de **pruebas** (`roadside/simulador/…`), nunca en
el de producción.

## 7. Prueba desde el iPhone (20 pasos, ≈ 30 min)

Dos pestañas de Safari: **A** el panel (enlace de Nueva asistencia), **S** el
simulador (enlace del simulador, o el botón naranja «Abrir simulador
(pruebas)» del propio alta).

1. **A**: entrar con `operador.assist` y abrir Nueva asistencia. Arriba,
   «Captura WhatsApp»; abajo, «Crear asistencia» fijo.
2. **A**: en «Captura WhatsApp», escribir `+34 600 000 101` → «Pedir
   código». Sale un código de 6 cifras.
3. **A**: «Abrir simulador (pruebas)» → se abre **S** con el teléfono ya
   elegido. Escribir el código y pulsar «Enviar «MOBILINK VERIFICAR …»».
   Volver a **A**: «Empezar captura» se habilita solo, sin recargar.
4. **A**: «Empezar captura». El botón ahora dice «Abrir simulador».
5. **S**: «Ráfaga completa (6)»: texto, avería, ubicación GPS, foto de la
   tractora, foto del remolque y un PDF.
6. **A**: los contadores suben solos (6 mensajes, 2 fotos, 1 documento, 1
   ubicación).
7. **S**: «Tu foto o documento» → hacer una foto a algo neutro → «Enviar mi
   foto o PDF». **A**: una foto más.
8. **S**: en «Enlace de Google Maps», pegar un enlace corto creado en el
   propio iPhone (Maps → un sitio público → Compartir → Copiar) y «Enviar
   enlace». **A**: la ubicación se resuelve.
9. **S**: «Datos contradictorios». **A**: «Terminar y analizar». Los campos
   en conflicto salen en rojo y «Crear» queda bloqueado hasta elegir.
   Elegir uno de cada.
10. **A**: revisar cada campo: su origen (mensaje original) y su estado. La
    IA no inventa: lo que no está en los mensajes queda vacío. (Sin clave de
    OpenAI sale «IA no disponible» y se rellena a mano.)
11. **A**: Operario → `PRUEBAS Técnico Bruno`; Furgoneta → `PRUEBAS Furgoneta
    1`; Furgoneta Webfleet → `SIM-0001 — PRUEBAS Furgoneta 1 (simulada)`.
12. **A**: confirmar el seguimiento si lo pide y **pulsar «Crear» dos veces
    seguidas**: se crea **una** asistencia. La ficha muestra operario,
    furgoneta, la posición **SIMULADA** y el WhatsApp «simulado · no sale
    nada».
13. **A**: en la ficha, las fotos y el PDF (en menos de un minuto).
14. **S**: abajo, «Avisos push al técnico (simulados)»: el aviso a Bruno. No
    sale ningún push real.
15. **A**: Nueva otra vez. En Operario, Bruno sale «· en la #N»: ocupado.
16. **A**: «Empezar captura» y luego «Pausar». **S**: «Foto tractora». **A**:
    «1 mensaje pendiente de asignar · Revisar»; no se ha añadido solo.
    «Revisar»: texto, hora y foto. «A este alta» → confirmar: entra.
17. **S**: «Texto libre» → «Enviar texto». **A**: «Revisar» → «Descartar» →
    confirmar: desaparece (queda registrado). Otro → «Dejar sin asignar»: se
    queda.
18. **A**: «Reanudar». **S**: «Mensaje duplicado»: **A** cuenta uno.
    «Programar mensaje retrasado» a 30 s: llega solo al cabo de ese tiempo.
19. **A**: cerrar Safari del todo y abrir el enlace otra vez: la captura y lo
    escrito siguen. Modo avión al pulsar «Crear»: nunca dice «no se ha
    creado»; al volver la cobertura la recupera **sin duplicar**.
20. **Aislamiento**: en una ventana privada, entrar con `operador.assist2`,
    abrir Nueva asistencia y el simulador: no ve el teléfono, los mensajes
    ni los borradores del primero; si intenta enviar desde `+34 600 000 101`,
    el simulador lo rechaza.

Si algo no cuadra: captura de pantalla y número de paso.

## 8. Vuelta atrás de staging

La rama `staging` es compartida y otras sesiones integran encima. **No se
vuelve a un commit anterior** sin comprobar antes qué cambios posteriores de
otras sesiones se perderían (`git log <punto>..origin/staging`).

- Quitar el piloto sin tocar a nadie: apagar sus variables (§2) y volver a
  desplegar el mismo commit.
- Punto anterior al piloto: `6663d7eb`. Desde el 10/12 por la noche hay
  commits de otras sesiones encima: volver ahí los borraría.
- Si se hizo el ensayo de la 016: `ensayo-016-staging-vuelta-atras.sql`.

## 9. Pruebas automáticas

- `scripts/alta-movil/comprobar-captura-iphone.mjs`: 38 comprobaciones,
  iPhone 13, servidor local con WhatsApp configurado.
- `scripts/alta-movil/comprobar-piloto-staging.mjs`: 43 comprobaciones,
  iPhone 13, servidor local **en modo staging** (simulador, almacén, push y
  Webfleet simulados, sin asignar, duplicados, retrasos, fotos y PDF propios).
- `scripts/alta-movil/comprobar-anon-staging.sh`: lectura real con la clave
  pública del Supabase de pruebas.
- Cómo lanzarlas: cabecera de cada script. Las del iPhone se niegan a correr
  contra Render, Supabase o mobilink.es.
