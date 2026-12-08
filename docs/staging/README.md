# Mobilink Staging — entorno permanente de pruebas

Un entorno **aislado de producción** para probar cualquier desarrollo de
Mobilink antes de llevarlo a `main`: Assist, Central Pro, Mobilink Driver,
Assist Lite, apps móviles, integraciones, facturación, comunicaciones y
módulos nuevos.

| | Producción | **Staging** |
|---|---|---|
| Servicio Render | `mobilink` (plan `standard`, rama `main`, despliegue automático) | **`mobilink-staging`** (plan **gratuito**, rama **`staging`**, **sin** despliegue automático) |
| URL | `https://sea-tarragona.onrender.com` | **`https://mobilink-staging.onrender.com`** |
| Base y Supabase | proyecto `qhbtpebfkckzmtdcutvv` | proyecto **propio**, en una organización **gratuita** aparte |
| Datos | reales | **ficticios** (`scripts/staging/semilla-mobilink-staging.sql`) |
| Salidas (WhatsApp, SMS, correo, push, webhooks, ERP…) | reales | **bloqueadas en el código** (`server/core/entornoPruebas.ts`) |
| Aviso visual | ninguno | marco rojo y «ENTORNO DE PRUEBAS — NO PRODUCCIÓN» en todas las páginas |

Este documento sustituye, para el día a día, al procedimiento del PR #492
(`scripts/staging/README.md`), del que reutiliza:

- los controles de destino (la marca `mobilink.entorno = 'pruebas'`);
- la semilla del catálogo (`semilla-staging.sql`);
- la norma de que el volcado del esquema no va al repositorio.

## 1. Lo que hay que hacer una sola vez (lo hace una persona)

El servicio de Render ya está creado. Falta el proyecto de Supabase, porque
la credencial de Supabase que hay en el entorno de Claude solo permite **leer**
producción, no crear proyectos. **Ninguna clave se escribe en el chat.**

### 1.1 Supabase: organización y proyecto gratuitos

1. Entra en <https://supabase.com/dashboard>.
2. **New organization**:
   - nombre `Mobilink Staging`;
   - plan **Free**.

   Importante: **no** crees el proyecto dentro de la organización de
   producción. Si esa organización es de pago, un proyecto más cuesta unos
   10 $ al mes, y en una organización gratuita, 0 €.
   - El plan gratuito permite **2 proyectos gratuitos en total**, contando
     todas las organizaciones donde seas propietario o administrador. Si ya
     tienes dos, avísame antes de seguir.
3. En esa organización, **New project**:
   - nombre `mobilink-staging`;
   - región **Central EU (Frankfurt)**;
   - una contraseña de base fuerte, guardada en tu gestor de contraseñas.
4. Espera a que diga *Project is ready* (1–2 minutos).

### 1.2 Supabase: los cinco usuarios de prueba

**Authentication → Users → Add user → Create new user**, cinco veces, con
«Auto Confirm User» marcado:

| Correo (exacto) | Usuario para entrar | Perfil | Qué es |
|---|---|---|---|
| `admin.staging@usuarios.sea` | `admin.staging` | Administración | Superadministrador **solo de staging** (y superadmin de TyreControl) |
| `oficina.staging@usuarios.sea` | `oficina.staging` | **Oficina** | Admin del panel de Assist (ve todos los talleres) y administrador de TyreControl de MOBILINK TEST. No es superadmin |
| `operador.assist@usuarios.sea` | `operador.assist` | **Taller** | Supervisor del panel con taller fijo «PRUEBAS Taller Norte»: solo ve lo suyo |
| `operador.central@usuarios.sea` | `operador.central` | **Central** | Operador de Central, solo «PRUEBAS Central A» |
| `tecnico.tc@usuarios.sea` | `PRUEBAS Técnico TC` (en la tablet) | **Técnico TyreControl** | Operario de la APK de TyreControl, solo MOBILINK TEST |

Los técnicos de **Assist** (APK) no son usuarios de Supabase: entran con su
nombre y su código de operario (§7).

**La contraseña** de los cuatro primeros es la que elijas **seguida de `#SEA`**. Por ejemplo, si
quieres entrar con `Prueba-2026`, en Supabase escribes `Prueba-2026#SEA`. El
acceso de Mobilink añade ese sufijo por su cuenta (`claveInterna`), así que
en la pantalla de acceso se escribe **sin** él. Usa contraseñas distintas de
las de producción.

**`tecnico.tc` es distinto**: en la tablet de TyreControl se entra con un
**PIN**. Si el PIN tiene menos de 6 cifras, en Supabase la contraseña es el
PIN **seguido de `#TC`** (PIN `4321` → `4321#TC`); con 6 o más, el PIN tal
cual (`server/tyrecontrol/pinApk.ts`).

Recomendado: **Authentication → Sign In / Providers → desactiva «Allow new
users to sign up»**, para que nadie más pueda crearse una cuenta en staging.

### 1.3 Copiar las cinco credenciales a Render

En Supabase, del proyecto **de pruebas**:

- **Project Settings → API Keys**: la clave publicable (`sb_publishable_…`) y
  la secreta (`sb_secret_…`). Las claves nuevas son compatibles: producción
  usa ya esos dos formatos con el mismo código (comprobado el 8/12/2026); las
  antiguas `anon`/`service_role` en formato JWT también valen.
- **Project Settings → Data API**: la *Project URL* (`https://<ref>.supabase.co`).
- **Connect → Connection string → Session pooler**: la URI, cambiando
  `[YOUR-PASSWORD]` por la contraseña de la base. Tiene que ser el **Session
  pooler**: la conexión directa es solo IPv6 y Render no llega.

En Render → **mobilink-staging** → **Environment** → *Add environment
variable*, cinco:

| Variable | Valor |
|---|---|
| `DATABASE_URL` | la URI del Session pooler (**imprescindible**: sin ella el arranque se para en el primer paso) |
| `SUPABASE_URL` | la Project URL |
| `VITE_SUPABASE_URL` | la misma Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | la secreta (`sb_secret_…`) |
| `VITE_SUPABASE_ANON_KEY` | la publicable (`sb_publishable_…`) |

`SUPABASE_ANON_KEY`, si la has puesto, sobra (el código no la lee) y no
molesta.

### 1.3 b Subir el esquema (fichero secreto)

El primer arranque carga el esquema de producción —solo la estructura, sin
una fila— desde un **fichero secreto** del servicio:

1. Render → **mobilink-staging** → **Environment** → **Secret Files** →
   *Add Secret File*.
2. Nombre (exacto): `esquema-produccion.jsonl.gz.b64`.
3. Contenido: el del fichero que te paso (o el que sale de los dos comandos
   de §4 «regenerar el fichero secreto»). Si ya había uno con ese nombre,
   sustitúyelo: el nuevo (8/12/2026) lleva además los **permisos exactos de
   producción** (1.043 GRANT/REVOKE) y las **24 políticas de Storage**.
4. *Save Changes*. **No despliegues todavía**: el despliegue va al final,
   cuando estén los usuarios (§1.2) y lo autorices.

Qué contiene, comprobado al restaurarlo sobre una base vacía que imita un
proyecto Supabase nuevo: 8.146 de 8.146 sentencias, 0 fallos — 544 tablas,
295 funciones, 108 disparadores, 345 tablas con RLS, 458 políticas, los
permisos de anon/authenticated/service_role idénticos a producción y las
políticas de `storage.objects`.

### 1.3 c Ajustes de autenticación en Supabase

- **Authentication → URL Configuration → Site URL**:
  `https://mobilink-staging.onrender.com`.
- **Redirect URLs**: añade `https://mobilink-staging.onrender.com/**`.
- **Authentication → Sign In / Providers**: «Allow new users to sign up»
  **desactivado** (§1.2).

No hace falta nada en **Storage**: los 18 buckets (mismos nombres y
configuración que producción, sin ficheros) los crea el arranque. Si el log
dijera «no se han podido crear los buckets», créalos a mano en Storage → New
bucket con los nombres de `scripts/staging/arranque-staging.mjs`.

### 1.4 Avisarme

Dime «hecho» y el **subdominio** del proyecto (`<ref>` en
`https://<ref>.supabase.co`; no es secreto). Yo compruebo el despliegue y el
aislamiento con la API de Render y por HTTP, y te confirmo cuándo está listo.

**Qué pasa en ese primer arranque**, solo, en este orden:

1. `arranque-staging.mjs` se niega si algo apunta a producción.
2. Carga el esquema desde el fichero secreto (7049 sentencias, alrededor de
   un minuto).
3. Marca la base como de pruebas.
4. Siembra los datos ficticios y enlaza los tres usuarios por su correo.
5. Crea los buckets de almacenamiento.
6. Arranca el servidor con el bloqueo activado.

## 2. Acceso

| Qué | Dónde |
|---|---|
| Panel (Assist, Central, administración) | `https://mobilink-staging.onrender.com/acceso`, con `admin.staging`, `operador.assist` u `operador.central` y tu contraseña **sin** `#SEA` |
| Portal del conductor | lo abre el **enlace** que genera el panel: `https://mobilink-staging.onrender.com/conductor#…` |
| Logs | Render → mobilink-staging → Logs. Cada intento de salida cortado sale como `[STAGING] bloqueado` |

El plan gratuito **se duerme tras 15 minutos sin tráfico**. La primera visita
después tarda alrededor de un minuto en despertar, con una página de carga de
Render.

### Credenciales: procedimiento seguro

- Las contraseñas de los usuarios **solo las conoces tú**: las pones en
  Supabase (§1.2) y se cambian allí mismo (Users → el usuario → *Reset
  password*, o editando la contraseña).
- Las contraseñas internas del panel (`ADMIN_PASSWORD`, `ADMIN_TOKEN`…) las
  **generó Render** al crear el servicio: no han pasado por el chat ni están
  en el repositorio. Si alguna vez se necesitan, están en Render →
  Environment.
- El token de Twilio de staging es **de pruebas**, aleatorio: solo sirve para
  simular firmas. No hay cuenta de Twilio en staging (`TWILIO_ACCOUNT_SID`
  sin definir).
- **Nunca** se copian a staging credenciales de producción: Twilio, SMTP,
  IMAP, Webfleet, Movertis, Business Central, Stripe, Firebase, OpenAI ni
  Google Maps. Sin credencial, cada integración se apaga sola; y con
  credencial, el bloqueo la cortaría igualmente.

## 3. Aislamiento y bloqueo de efectos reales

**Separación física.** Base, Supabase (autenticación y ficheros), servicio de
Render, variables, credenciales y URL son propios. Del proyecto de producción
solo se ha **leído el esquema**, con `scripts/consulta-prod.sh`, que es de
solo lectura; ni una fila de datos.

**Bloqueo en el código** (`server/core/entornoPruebas.ts`): se activa con
`MOBILINK_ENTORNO=staging` y, aunque alguien quitara la variable, también
con la marca de la base.

- Corta toda conexión saliente que no vaya a la base o al Supabase de
  pruebas: `fetch`, `http`, `https`, `net` y `tls`. Con eso cubre:
  - WhatsApp y SMS (API de Twilio), correo (SMTP), lectura de buzones (IMAP)
    y notificaciones push (Firebase);
  - webhooks a partners y APIs de plataformas de asistencia;
  - Webfleet, Movertis, el ERP (Business Central), Stripe y OpenAI;
  - las **tareas programadas y procesos en segundo plano** que llamen a
    cualquiera de ellos.
- **Una asistencia de pruebas no puede movilizar a un proveedor real**: no
  hay por dónde avisarle.
- Si `DATABASE_URL` o `SUPABASE_URL` son de producción, el servidor **no
  arranca**. Y el arranque de staging se niega en cualquier servicio que no
  tenga `MOBILINK_ENTORNO=staging`.
- No se restauran trabajos de `pg_cron` ni la extensión `pg_net`: la base de
  staging no puede llamar a nada por su cuenta.

**Pruebas que lo demuestran**: `server/core/entornoPruebas.test.ts`, 12
pruebas, entre ellas el cliente real de Twilio y nodemailer. Y con el servidor
real en modo staging, el WhatsApp de seguimiento se corta en
`api.twilio.com` sin tumbar nada.

**Excepción controlada**: `STAGING_HOSTS_PERMITIDOS` deja pasar a un simulador
o un sandbox **de pruebas**. Nunca a un host de producción, aunque se ponga en
la lista.

## 4. Mantener staging al día sin pisar a nadie

La rama `staging` es **`main` + los PR en prueba**. Nunca se mergea `staging`
en `main`: lo que va a `main` es cada PR por su cuenta, cuando se autorice.

**Añadir un PR a staging:**

```bash
git fetch origin
git checkout staging && git pull origin staging
git merge --no-edit origin/<rama-del-PR>     # resolver solo lo necesario
npx tsc --noEmit -p tsconfig.server.json && npx tsc --noEmit -p tsconfig.app.json
git push origin staging
```

Después, Render → mobilink-staging → **Manual Deploy**. No hay despliegue
automático, así que un push a `staging` **no** cambia el entorno hasta que
alguien lo despliega.

**Traer `main`** (cuando otras sesiones mergean): `git merge origin/main` en
`staging`, con el mismo procedimiento. **Rehacer staging desde cero**, si se
ensucia: `git checkout -B staging origin/main` y mergear de nuevo los PR
vivos, en su orden.

**Varias sesiones a la vez:**

- Siempre `git pull origin staging` antes de mergear.
- Nunca `push --force` a `staging`.
- Si `git push` se rechaza porque otra sesión ha subido antes, `git pull` y
  repetir.

**Orden actual** (dependencias): #868 → #869 → #875 → #876 → #879 → #880 →
#871 → #873 → #870 → #867 → #872 → #874 → #877 → #878.

**La base de staging no se resetea al desplegar.** El esquema solo se carga
la primera vez. Si un PR cambia el esquema, lo hace el arranque del servidor
(`prepararEsquema`), como en producción. Si el esquema de producción cambia
por una migración manual, regenerar el fichero secreto:

```bash
python3 scripts/staging/esquema-por-catalogo.py esquema.jsonl
gzip -9 -c esquema.jsonl | base64 -w0 > esquema-produccion.jsonl.gz.b64
```

Subirlo en Render → Environment → Secret Files, y aplicar a mano solo lo
nuevo. Para empezar de cero: borrar y crear de nuevo el proyecto de Supabase.

## 5. Coste y recursos (comprobado el 05/12/2026 en la documentación oficial)

**Producción, para comparar** (no se toca): servicio `mobilink`, **plan
Standard, 1 CPU y 2 GB de RAM, unos 25 USD al mes**, confirmado en el panel
el 05/12/2026. Compila en el *build pipeline* del workspace: la API dice
`buildPlan: starter`, que según la documentación son 2 CPU y 8 GB, pero falta
confirmarlo en el panel.

**Ejecución y compilación son recursos distintos.** El servicio ejecuta la
aplicación con la RAM de su plan. El build se hace en otras máquinas, las del
*build pipeline*, que no comparten memoria con el servicio. Staging y
producción comparten el *build pipeline* y sus minutos, porque están en el
mismo workspace.

| Recurso | Plan | Coste | Límites |
|---|---|---|---|
| Render `mobilink-staging` | Free | **0 €** | 512 MB de RAM y 0,1 CPU. Se duerme tras 15 min sin tráfico (≈1 min para despertar). **750 horas gratuitas al mes por workspace**: si se agotan, Render suspende los servicios gratuitos hasta el mes siguiente. Disco efímero: lo subido al disco se pierde al reiniciar (las fotos van a Supabase Storage, no al disco) |
| Build de Render | el del workspace (nivel *Starter*: 2 CPU, 8 GB) | **comparte los minutos de build incluidos con producción** (Hobby 500, Pro 1000 al mes) | Cada despliegue de staging gasta ~3–4 min. Si se agotan los minutos y hay forma de pago, Render **compra más automáticamente** salvo que haya un límite de gasto (Workspace → Settings → Build Pipeline → *Set spend limit*). **Recomendado: poner un límite de gasto** |
| Supabase `mobilink-staging` | Free, en organización aparte | **0 €** | 500 MB de base, 1 GB de ficheros, 5 GB de tráfico al mes, 50.000 usuarios activos al mes. **Se pausa tras 1 semana sin uso**: se reanuda desde el panel de Supabase. Sin copias de seguridad |

**Coste mensual previsto: 0 €**, si se respetan dos condiciones: el proyecto
de Supabase va en una organización **gratuita**, y no se agotan los minutos
de build del workspace.

**Memoria en ejecución.** Medido en local, el servidor arranca con unos
445 MB y en reposo baja a unos 320 MB.
- **En producción (2 GB)** hay margen holgado: cuatro o cinco veces lo
  medido.
- **En staging (plan gratuito, 512 MB)** cabe, pero con poco margen.
Si en staging se ven reinicios por memoria (*out of memory* en los logs), las
alternativas son:

- plan *Starter*: unos 7 $ al mes, pero con la **misma** RAM, así que no
  arregla esto;
- plan *Standard*: unos 25 USD al mes y 2 GB, el mismo que producción.

**No se contrata nada sin autorización.**

## 6. Twilio en staging

- Staging tiene `TWILIO_FIRMA_ESTADO=exigir` y un token **de pruebas**, para
  probar lo que todavía no está activo en producción.
- Para simular callbacks firmados y falsos:

  ```bash
  STAGING_TWILIO_TOKEN=<Render → Environment → TWILIO_AUTH_TOKEN del servicio de STAGING> \
  node scripts/staging/simular-callback-twilio.mjs https://mobilink-staging.onrender.com
  ```

- Esperado: 200 solo para el bien firmado y 403 para sin firma, firma
  inventada, cuerpo cambiado y otro token. Cada inválida deja en los logs
  `firma ausente o inválida`, y el resumen horario, la línea
  `[Twilio][ALERTA]`.
- **Marcha atrás en staging**: quitar `TWILIO_FIRMA_ESTADO`, que vuelve a
  `registrar`.
- Probado en local: en `registrar` todo 200; en `exigir`, 200 y cuatro 403.

## 7. Datos ficticios que hay

- **Empresa**: «PRUEBAS Mobilink», con todos los módulos licenciados.
- **Assist**: talleres «PRUEBAS Taller Norte» y «Sur», con teléfonos `000…`
  que no existen.
  - Técnicos «PRUEBAS Técnico Ana/Bruno/Carla», con códigos de operario
    9101, 9102 y 9201.
  - Tres furgonetas.
  - Tres asistencias con taller: matrículas `0000PRA`, `0000PRB` y `0000PRC`.
  - **Tres sin taller** (`0000SNA/SNB/SND`, clases A, B y D), para la
    herramienta del #873.
- **Central**: «PRUEBAS Central A», con Mobilink Driver activado, y «PRUEBAS
  Central B», sin él, para probar el aislamiento entre centrales.
  - Un cliente ficticio en cada una.
  - Dos asistencias en A y una en B.
- **Mobilink Driver**: activo en staging para todos los talleres ficticios
  (`DRIVER_ASSIST_TALLERES=todos`) y en la Central A.
  - Los enlaces salen con `DRIVER_URL_PUBLICA=https://mobilink-staging.onrender.com`.
  - Envío real **apagado** (`DRIVER_ENVIO_REAL` sin definir).

- **TyreControl · MOBILINK TEST** (`semilla-tyrecontrol-staging.sql`):
  - empresa «MOBILINK TEST» con su base «MOBILINK TEST · Base Pruebas»;
  - tipos «Tractora 4x2» (2 + 4 gemelas) y «Semirremolque 3 ejes» (2 + 2 + 2);
  - tractoras `1111TST` y `2222TST`, semirremolques `R1111TST` y
    `R2222TST`, con un neumático montado en cada posición (24 en total,
    Continental y Michelin, uno por debajo de 5 mm para ver avisos);
  - `3333TST` existe en MOBILINK TEST **y** en la flota sintética: sirve para
    probar la matrícula ambigua;
  - `9999TST` **no** existe en TyreControl: vehículo no registrado;
  - cliente de facturación de Assist «MOBILINK TEST» **mapeado** a la
    empresa (en los dos talleres y sin taller);
  - asistencias de MOBILINK TEST en el taller Norte: `1111TST` con el
    remolque `R1111TST` (en el punto), `2222TST` (asignada), `9999TST`
    (pendiente, no registrado) y una finalizada **que no es de neumáticos**;
  - una asistencia de `3333TST` con un cliente sin mapeo (ambigua).
- **Escritura en TyreControl apagada**: ni `TYRE_CONTROL_*` ni
  `TC_SERVICE_USER_*` están definidas en staging. Se encienden solo cuando
  toque probar la sincronización, con autorización.

## 8. Guía para probar desde el iPhone y el Android

**Qué funciona hoy desde el móvil y qué no**:

| Qué | Android | iPhone | Ordenador |
|---|---|---|---|
| Panel (Assist, Central, TyreControl web), en el navegador | Sí (Chrome) | Sí (Safari) | Sí |
| Portal del conductor (Mobilink Driver) | Sí | Sí | Sí |
| **APK de Assist, Taller, Lite y TyreControl** | **No todavía** | **No todavía** | — |

Las apps nativas tienen la dirección de **producción** fija en el código
(`flutter_app/lib/config.dart`, `tyrecontrol_app/lib/config.dart`…). Una APK
instalada desde la tienda o desde TestFlight habla siempre con producción,
**nunca** con staging. Para probarlas contra staging hace falta una
compilación de pruebas (propuesta en el informe de Fase 0: dirección
configurable al compilar, igual a producción por defecto, y una APK Android
de pruebas instalable aparte). **No uses las apps nativas para las pruebas de
staging hasta que exista esa compilación.**


Los 26 casos están en `docs/mobilink-driver-piloto.md` §4. Aquí, los flujos
que quieres hacer tú, en staging.

**Mobilink Assist** (en el ordenador, como `operador.assist`):

1. Entrar en `/acceso` → Asistencias → **Activas**.
2. Abrir «PRUEBAS Cliente Transportes Ficticios» (`0000PRA`).
3. **«📲 Datos del conductor» → «Solicitar información al conductor»**.
4. Canal **«Solo copiar enlace»**, qué pedir: **Ubicación** → «Crear
   enlace».
5. **«Copiar enlace»**. Comprueba que empieza por
   `https://mobilink-staging.onrender.com/conductor`.
6. Mándatelo al móvil por tu correo o con un QR, y ábrelo en Safari o
   Chrome.
7. «Estoy en un lugar seguro» → acepta el permiso de ubicación → «Enviar mi
   ubicación».
8. En el panel, **«Revisar»**: aparece la posición. **«Incorporar a la
   asistencia»**, y comprueba que la asistencia la tiene.

**Central Pro** (como `operador.central`): Central → asistencia «PRUEBAS
Conductor Central A1» → pestaña **«Conductor»** → el mismo proceso.
- **Comprobación de aislamiento**: este usuario no debe ver las asistencias
  de la Central B.

**Fotos**:

- Pide «Fotos» y, desde cada móvil, prueba:
  - **Hacer foto** (cámara);
  - **Galería**;
  - en iPhone, una foto **HEIC** de la galería;
  - una foto de un **neumático** y otra de una **matrícula**.
- En el panel, abre las fotos y comprueba que se ven bien y que no llevan
  la ubicación GPS en los metadatos.

**Conectividad**:

- **Cobertura limitada**: activa el modo 3G o busca una zona con poca señal.
- **Cortar la red**: pon el modo avión justo al pulsar Enviar; vuelve a
  tener red y reintenta.
- **Recuperar el formulario**: cierra el navegador a medias y vuelve a abrir
  el enlace.
- **GPS desactivado** en el sistema.
- **Permiso de ubicación denegado**.
- **Enlace caducado**: en «Caduca en», elige la duración más corta.
- **Enlace revocado**: «Revocar» en el panel.

Anota cada caso en el guion (§4 del documento del piloto), con modelo,
versión del sistema y versión del navegador. **Ninguna prueba física se da
por superada hasta que la hayas hecho tú.**

**Herramienta de asistencias sin taller (#873)**, como `admin.staging`:

1. Asistencias → Talleres → «Asistencias sin taller».
2. Asigna en bloque la de clase A, asigna una a una la B y la D, y comprueba
   la traza.
3. **Deshacer**.

**Teléfono del taller (#878 y #868)**, como `admin.staging`:

1. Asistencias → Talleres → pon un teléfono a «PRUEBAS Taller Norte».
2. Abre el seguimiento público de `0000PRA`: el botón «Llamar» marca ese
   número.
3. Quita el teléfono: el botón desaparece.
4. El teléfono del cliente no sale nunca.

## 9. Cerrar o pausar staging

- **Pausar**: Render → mobilink-staging → *Suspend*. Supabase se pausa solo
  tras una semana sin uso.
- **Borrar**: borrar el servicio en Render y el proyecto en Supabase.
  Producción no se ve afectada en ningún caso.

## 10. TyreControl + Assist en staging (Fase 0)

La rama `staging` lleva, además de lo anterior, la Fase 0 de la integración:
#894 (ya en producción), #895 (cola robusta) y #897 (aislamiento). Todo en el
navegador; la escritura en TyreControl sigue apagada.

**Ficha TC en la asistencia** (como `oficina.staging`):

1. Asistencias → abrir la de `1111TST` (MOBILINK TEST): sale la tarjeta
   🛞 TyreControl con la tractora, 6 ruedas montadas y la profundidad mínima.
2. La de `9999TST`: no sale tarjeta (no está en TyreControl).
3. La de `3333TST` (cliente sin mapeo): como oficina, «Esa matrícula está en
   2 empresas de TyreControl».

**Aislamiento** (como `operador.assist`, taller fijo Norte):

1. La de `1111TST`: ve la ficha (su cliente está mapeado).
2. La de `3333TST`: «El cliente no tiene asignada una empresa de
   TyreControl», **nunca** vehículos de otra empresa.
3. Una asistencia del taller Sur (`0000PRC`): no la ve.

**Mapeo** (como `oficina.staging`): Asistencias → Clientes → «MOBILINK TEST»
→ TyreControl: aparece mapeado a «MOBILINK TEST».

**TyreControl web** (como `oficina.staging` o `admin.staging`): TyreControl →
Vehículos → `1111TST`, `R1111TST`: plano con las ruedas montadas.

**Seguimiento público**: el enlace de seguimiento de la asistencia de
`1111TST` no muestra ningún dato de TyreControl.
