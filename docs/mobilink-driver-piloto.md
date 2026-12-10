# Mobilink Driver · piloto, activación y reversión

> **Nada de esto se ha ejecutado en producción.** Es el procedimiento para
> cuando se autorice. Envíos reales: **desactivados**.

## 1. Entorno del piloto (Fase 1.3: sin tocar producción)

**Hoy no existe ningún entorno de pruebas accesible desde un móvil.** Lo
comprobé el 05/12/2026:

- Render tiene un único servicio, el de producción (`render.yaml`, con
  `autoDeploy` sobre `main`).
- El procedimiento de staging (`scripts/staging/`) está escrito pero **nunca
  se ha ejecutado** (`REGISTRO.md`).
- Desde el entorno de Claude no se puede abrir un túnel público: el proxy lo
  bloquea.

Dos requisitos condicionan las opciones:

- **HTTPS es obligatorio.** En el móvil, el GPS y la cámara solo funcionan
  en una página segura. Una IP local con `http://` no sirve.
- **El panel solo deja entrar con un usuario de Supabase.** Vale para Central
  Pro (`supabase.auth.getUser`) y también para la lista de asistencias de
  Assist (`sessionHeaders`), aunque el acceso clásico `/panel` deje entrar con
  la contraseña. Y el acceso unificado (`/acceso`) necesita las tablas y
  funciones de las migraciones de Supabase (`app_usuarios`,
  `app_login_email`), que el arranque del servidor **no** crea.

### Alternativas (nada se ha contratado ni desplegado)

| | A · Entorno de pruebas en la nube (**recomendada**) | B · En tu ordenador con túnel HTTPS | C · Producción con taller y central de prueba |
|---|---|---|---|
| Qué es | Proyecto **Supabase de pruebas** (base, usuarios y fotos) + **segundo servicio Render**, sin despliegue automático, sobre la rama del piloto | Servidor y Postgres en tu ordenador + túnel `cloudflared` (`https://…trycloudflare.com`) | Lo de §2 con un taller y una central «PRUEBAS» |
| Toca producción | **No** | **No** | Sí (datos de prueba) |
| Panel (Assist y Central) | Sí (usuario del Supabase de pruebas) | Solo con un Supabase de pruebas como el de A | Sí |
| Coste | 0 € en planes gratuitos. **No he podido verificar los límites actuales de Render**: desde aquí no se llega a su web | 0 € | 0 € |
| Inconvenientes | Hay que crear los dos servicios a mano. El plan gratuito de Render se duerme sin uso: el primer acceso tarda | El ordenador tiene que estar encendido. El túnel cambia de URL cada vez | **Descartada por ahora**: no se autoriza crear talleres ficticios en producción |
| Reutiliza | Los controles de `scripts/staging` (marca `mobilink.entorno = 'pruebas'`) | Los mismos scripts del piloto | — |

**Recomendación: A.** Es la única que prueba Assist y Central de verdad sin
tocar producción. Usa el procedimiento de staging que ya existe
(`scripts/staging/README.md`), porque **hace falta el esquema completo**:

- **No basta** con una base vacía y el arranque del servidor. El arranque
  crea las tablas del servidor (comprobado en local el 05/12/2026: base
  nueva, arranque con el módulo encendido, semilla y circuito completo por
  API), pero no las del acceso unificado. Sin ellas no se puede entrar al
  panel.
- El volcado **solo del esquema** de producción lo tiene que lanzar una
  persona autorizada (`01-volcar-esquema.sh`). Yo no leo producción para
  eso.

### Preparación de A (una vez, cuando se autorice)

Lo hace una persona con acceso a Supabase y Render. **Ninguna clave pasa por
el chat.** Pasos 1 a 4 de `scripts/staging/REGISTRO.md` y luego lo propio del
piloto:

1. **Supabase → New project** (plan gratuito), por ejemplo
   `mobilink-piloto`, con `pgcrypto` habilitada.
2. Marcar y preparar la base con los scripts que ya existen:
   - `00-inicializar-destino.sh`: marca `mobilink.entorno = 'pruebas'` y se
     niega con producción;
   - `01-volcar-esquema.sh`: **solo el esquema** de producción;
   - `02-revisar-ddl.sh`;
   - `03-levantar-staging.sh`.
3. **Usuario de pruebas** (Supabase → Authentication → Add user):
   - correo: `piloto@usuarios.sea`;
   - contraseña: la que quieras **seguida de `#SEA`**. El acceso añade ese
     sufijo (`claveInterna`), así que en `/acceso` se escribe sin él;
   - «Auto confirm user»;
   - apuntar su **UID**.
4. **Supabase → Storage**: crear un bucket **privado** para las fotos.
5. **Render → New → Web Service**, desde este repositorio:
   - rama: la de integración del piloto;
   - **Auto-Deploy: No**;
   - plan gratuito;
   - build `npm ci && npm run build`;
   - arranque `npm start`.
6. Variables del servicio de pruebas (nunca las de producción; la plantilla
   base es `scripts/staging/variables-staging.env.example`):

| Variable | Valor |
|---|---|
| `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Las del proyecto **de pruebas** |
| `ADMIN_PASSWORD`, `ADMIN_TOKEN` | Valores **nuevos** |
| `DRIVER_ACTIVO` | `1` |
| `VITE_DRIVER_ACTIVO` | `1` |
| `DRIVER_ASSIST_TALLERES` | El id que devuelve la semilla (paso 8). No cambia al resembrar |
| `DRIVER_URL_PUBLICA` | `https://<servicio>.onrender.com`. **Sin ella, el enlace del conductor apunta al dominio de producción**, porque `*.onrender.com` se trata como interno (comprobado) |
| `SUPABASE_DOCS_BUCKET` | El bucket privado del paso 4 |
| `DRIVER_ENVIO_REAL`, Twilio, SMTP y demás integraciones | **Sin definir**. Sin credencial, cada integración se apaga sola |

7. Desplegar a mano. El arranque completa las tablas del servidor.
8. Sembrar los datos de prueba:
   `psql "$DATABASE_URL" -v operador_uid=<UID del paso 3> -f scripts/piloto/semilla-piloto-driver.sql`.
   - Se niega si la base no tiene la marca (comprobado).
   - Crea el taller «PRUEBAS Mobilink Driver» y su asistencia «PRUEBAS
     Conductor» (matrícula `0000PIL`, teléfono `000000000`, que no existe).
   - Crea la central «PRUEBAS Mobilink Driver» con el módulo activado solo
     para ella, y su asistencia.
   - Da de alta el usuario `piloto`: superadministrador **de este entorno**,
     y operador `cc_admin` de la central de pruebas.
   - Devuelve el id del taller: ponerlo en `DRIVER_ASSIST_TALLERES` y
     reiniciar.

## 2. Activación: qué hace falta para cada cosa

| Ajuste | Dónde | Efecto | ¿Cuándo surte efecto? |
|---|---|---|---|
| `DRIVER_ACTIVO=1` | Render, variable de entorno | Monta rutas, crea tablas y arranca el barrido de fotos | **Reinicio** del servidor (Render reinicia al cambiar una variable) |
| `DRIVER_ASSIST_TALLERES` | Render | Talleres de Assist con el módulo | **Reinicio** |
| `DRIVER_ENVIO_REAL`, `DRIVER_CANAL_SMS`, `DRIVER_CANAL_WHATSAPP`, `DRIVER_WHATSAPP_CONTENT_SID` | Render | Envío real | **Reinicio**. No activar en el piloto |
| `VITE_DRIVER_ACTIVO=1` | Render, variable **de build** | El panel muestra el botón, el bloque y la pestaña; se compila `conductor.html` (con el #872) | **Nuevo build y despliegue** |
| `settings.mobilinkDriver` de una central | Base de datos, `connect_control_centers.settings` | Activa la central y apaga canales para ella | **Al instante**, en la siguiente petición (probado en la integración) |

Para ver el módulo hacen falta las dos variables: con `DRIVER_ACTIVO` sin
`VITE_DRIVER_ACTIVO`, el panel no enseña nada; con `VITE_DRIVER_ACTIVO` sin
`DRIVER_ACTIVO`, el panel lo intenta, recibe la SPA en lugar de JSON y no pinta
el bloque.

### Pasos del piloto

1. Preparar el entorno de pruebas A (§1). **Producción no se toca**: allí el
   módulo sigue apagado aunque se mergee.
2. Seguir la guía del §5 con un iPhone y un Android **físicos**, y marcar el
   guion del §4.

## 3. Reversión (comprobada en pruebas)

Ejecutada el 05/12/2026 contra la base de pruebas
(`scratchpad/reversion.sh`) con el servidor del #867:

| Paso | Resultado comprobado |
|---|---|
| Encendido: un enlace pendiente y otro contestado con foto | Los dos responden; la foto se sirve al operador |
| **Apagado** (`DRIVER_ACTIVO` sin definir) y reinicio | Las rutas del módulo dejan de existir: `/api/public/driver/…` y `/api/driver/…` devuelven la SPA, como antes del módulo. **Los datos se conservan: 23 solicitudes, 16 respuestas y 9 fotos antes y después.** El alta de asistencias funciona igual |
| Encendido otra vez | El enlace pendiente **vuelve a funcionar**; la revisión y la foto siguen disponibles |
| Taller fuera de `DRIVER_ASSIST_TALLERES` | Su enlace y su panel dan **404 en el acto**; el resto sigue |

### Qué pasa con cada cosa al desactivar

| | Módulo apagado | Taller o central fuera |
|---|---|---|
| **Solicitudes pendientes** | Siguen en la base; nadie puede verlas ni contestarlas | Igual, solo las de ese taller o central |
| **Enlaces ya enviados** | El conductor ve la página del panel (SPA) en lugar del portal, o «enlace no válido» si está compilado con el #872. No se guarda nada | «Enlace no válido» (404) |
| Al volver a encender | Los enlaces **no caducados** vuelven a funcionar | Igual |
| **Fotos guardadas** | Se quedan en el bucket privado. **El barrido de huérfanas no corre** mientras el módulo esté apagado | Se quedan; el barrido sigue para el resto |
| **Respuestas ya incorporadas** | Lo incorporado al expediente se queda (son las columnas de siempre y la nota) | Igual |

### Volver exactamente a como estaba antes del módulo

1. Quitar `DRIVER_ACTIVO` y `VITE_DRIVER_ACTIVO` en Render y desplegar.
   Comportamiento idéntico al previo (comprobado: mismas respuestas HTTP y
   capturas idénticas píxel a píxel).
2. Opcional, para borrar los datos: las tablas `driver_*` no las usa nada más.
   Borrarlas es una migración manual aparte, **no recomendada** mientras haya
   respuestas incorporadas que quieran conservar su traza.

## 4. Guion de pruebas físicas (por hacer)

Ninguna de estas pruebas se ha hecho en un dispositivo físico; las de
emulación están en `docs/mobilink-driver.md`. Marcar cada fila al hacerla, con
modelo, versión del sistema y del navegador.

| # | Prueba | iPhone · Safari | Android · Chrome | Esperado |
|---|---|---|---|---|
| 1 | Abrir el enlace copiado | ☐ | ☐ | Pantalla de seguridad en menos de 3 s con buena cobertura |
| 2 | Solo ubicación, GPS activado | ☐ | ☐ | Pide permiso, encuentra la posición y la envía en 2 pulsaciones |
| 3 | GPS **desactivado** en el sistema | ☐ | ☐ | Aviso «no hemos podido leer el GPS» y campo de texto |
| 4 | Permiso de ubicación **denegado** | ☐ | ☐ | Aviso de permiso y campo de texto; se puede enviar escribiendo |
| 5 | Corregir el punto tocando el mapa | ☐ | ☐ | El punto se mueve y la fuente pasa a «mapa» |
| 6 | Matrícula: confirmar la existente | ☐ | ☐ | «¿Es esta?» → Sí → Enviar |
| 7 | Matrícula: «No» y escribirla | ☐ | ☐ | Teclado en mayúsculas; se envía la escrita |
| 8 | Foto con **cámara** («Hacer foto») | ☐ | ☐ | Abre la cámara directamente; la foto sube y cuenta 1/6 |
| 9 | Foto desde la **galería** | ☐ | ☐ | Abre la galería; varias a la vez, hasta 6 |
| 10 | Foto HEIC desde la galería (iPhone) | ☐ | — | Sube convertida a JPEG |
| 11 | Foto HEIC en Android (si el móvil guarda HEIF) | — | ☐ | Aviso y propuesta de usar la cámara |
| 12 | Cobertura limitada (zona con 1 raya o modo «3G») | ☐ | ☐ | Carga en menos de 5 s; el envío termina |
| 13 | **Cortar la red** (modo avión) al pulsar Enviar | ☐ | ☐ | Aviso de sin conexión; los datos se quedan |
| 14 | Volver a tener red y reintentar | ☐ | ☐ | Confirmación; en el panel, **una** respuesta |
| 15 | Cerrar el navegador a medias y volver a abrir el enlace | ☐ | ☐ | «Hemos recuperado lo que habías escrito» |
| 16 | Abrir el enlace ya contestado en **otro** móvil | ☐ | ☐ | «Datos recibidos»; no deja reenviar ni enseña los datos |
| 17 | Enlace **caducado** (crear uno de 1 h y esperar) | ☐ | ☐ | «Este enlace no es válido o ha caducado» |
| 18 | Enlace **revocado** desde el panel | ☐ | ☐ | Mismo mensaje, en el acto |
| 19 | **Reenviar** desde el panel y abrir el enlace viejo | ☐ | ☐ | El viejo, no válido; el nuevo, válido |
| 20 | **Solicitud duplicada**: dos solicitudes al mismo conductor | ☐ | ☐ | Cada enlace va con lo suyo; el panel muestra las dos |
| 21 | Modo sol a pleno sol | ☐ | ☐ | Legible sin buscar sombra |
| 22 | Uso con una sola mano (pulgar) | ☐ | ☐ | Botones principales al alcance, abajo |
| 23 | Cambiar de idioma (ca, en, fr, pt) | ☐ | ☐ | Todo traducido, sin textos en castellano |
| 24 | **Recepción en Assist**: revisar, discrepancia, incorporar | ☐ (panel) | | Las marcas son correctas; la discrepancia exige decidir; el expediente se actualiza |
| 25 | **Recepción en Central Pro**: pestaña Conductor, incorporar | ☐ (panel) | | Igual, y el punto kilométrico va a la ubicación detallada |
| 26 | Fotos en la revisión del operador | ☐ (panel) | | Se ven; sin EXIF (comprobar con un visor de metadatos) |
| 27 | Enviar con datos en blanco (p. ej. solo la ubicación) | ☐ | ☐ | Antes de enviar, aviso con la lista de lo que falta: «Completar los datos» marca cada campo con «Falta» y lleva al primero; «Enviar así» envía |
| 28 | Añadir después lo que faltaba, con el mismo enlace | ☐ | ☐ | En «Datos recibidos», «Añadir los datos que faltan» enseña solo esos campos; lo ya enviado no se puede cambiar. Deja de ofrecerse cuando la central incorpora la respuesta o el enlace caduca |
| 29 | Revisión abierta en el panel mientras el conductor añade datos | ☐ (panel) | | Al incorporar: «El conductor ha añadido datos mientras revisabas». Al reabrir, lo añadido sale indicado con su hora |

Criterio para dar el piloto por bueno: las 29 filas en verde en los dos móviles,
o anotada y aceptada cada excepción.

## 5. Guía para probarlo personalmente desde el móvil

Con el entorno A preparado (§1). Necesitas un ordenador para el panel y los
dos móviles. **No sale ningún WhatsApp ni SMS**: el único canal es «Solo
copiar enlace».

**1. URL del entorno de pruebas.** `https://<servicio-piloto>.onrender.com`
(el nombre que se le dé al servicio en Render). Si lleva un rato sin uso,
tarda en despertar: la primera carga puede ser lenta, y no cuenta para la
prueba de velocidad.

**2. Entrar como operador.** En el ordenador, abrir la URL y entrar por
**`/acceso`** con el usuario **`piloto`** y su contraseña, sin el `#SEA` (§1,
paso 3).
- **Assist**: desde el inicio, «Asistencias» → «Activas».
- **Central Pro**: desde el inicio, Central. La central que verás es
  «PRUEBAS Mobilink Driver».
- El acceso clásico `/panel` con la contraseña de administrador **no sirve**:
  la lista de asistencias exige la sesión de Supabase (comprobado en el
  ensayo: da 401).

**3. La asistencia de prueba.** Ya la crea la semilla: en Assist, la
asistencia de **«PRUEBAS Conductor»** (matrícula `0000PIL`), y en Central, la
de la central de pruebas. Para hacer más, crear una asistencia normal en
Central de pruebas. En Assist, el alta no deja elegir taller (PR #871): una
asistencia nueva no tendrá el taller de pruebas y el módulo no aparecerá en
ella. Para más asistencias de Assist, se vuelve a ejecutar la semilla después
de limpiar.

**4. Pedir información al conductor.**
- Assist: en la tarjeta de la asistencia, **«📲 Datos del conductor»**, o
  dentro de la ficha, el bloque de Mobilink Driver. Luego **«Solicitar
  información al conductor»**.
- Central: ficha de la asistencia → pestaña **«Conductor»** → «Solicitar
  información al conductor».
- En **Canal**, «Solo copiar enlace». En **Qué pedir**, una de estas
  combinaciones, una solicitud por prueba:
  - solo ubicación;
  - solo matrícula;
  - solo fotos;
  - todo junto (ubicación, matrícula, fotos y observaciones).
- **«Crear enlace»**.

**5. Copiar el enlace.** En la lista de solicitudes, **«Copiar enlace»**
(cambia a «Copiado ✓»). El enlace empieza por la URL del entorno de pruebas.
Si empieza por `mobilink-solutions.com`, falta `DRIVER_URL_PUBLICA`: **no lo
abras** y avisa.

**6. Abrirlo en el móvil.** Mándatelo a ti mismo por un canal que no sea el
del módulo (correo propio, nota compartida, AirDrop, o un QR generado en el
ordenador). Ábrelo en **Safari** (iPhone) o **Chrome** (Android), no dentro
de la vista previa de otra app. En la solicitud completa, la ubicación se
pide con «Usar mi ubicación (GPS)». En la de solo ubicación se busca sola y
basta con «Enviar mi ubicación». Sigue el guion del §4 y anota modelo,
versión del sistema y versión del navegador.

**7. Comprobar los datos recibidos.** En el panel, en la solicitud,
**«Revisar»**. Verás, dato a dato, lo que hay en la asistencia y lo que dice
el conductor. Si no coinciden, elige «Aceptar», «Corregir» o «Descartar».
Luego **«Incorporar a la asistencia»**. Comprueba que la asistencia se ha
actualizado, que el historial lo anota y que las fotos se ven, y descarga una
para ver que no lleva EXIF ni GPS.

**8. Cerrar y borrar los datos de prueba.**
- Durante la prueba: **«Revocar»** deja sin validez un enlace en el acto.
- Al terminar, desde el ordenador con acceso a la base de pruebas:
  `psql "$DATABASE_URL" -f scripts/piloto/limpiar-piloto-driver.sql`.
  - Borra las asistencias y el operador de Central de pruebas, y todas sus
    solicitudes, respuestas, fotos registradas y eventos.
  - **Desactiva** la central de pruebas en vez de borrarla, porque el
    servidor le cuelga filas en otras 25 tablas.
  - **Conserva** el taller de pruebas, para que su id no cambie.
  - Se niega si la base no está marcada como de pruebas.
- Para volver a empezar, se repite la semilla (§1, paso 8).
- Para cerrar el entorno entero: suspender el servicio de Render y pausar o
  borrar el proyecto de Supabase de pruebas.

### Ensayo de esta guía (05/12/2026, en emulación)

Base local nueva y marcada como de pruebas, semilla, servidor con el módulo
encendido (`DRIVER_ASSIST_TALLERES` = taller de pruebas) y panel compilado
con `VITE_DRIVER_ACTIVO=1`.

| Paso | Resultado |
|---|---|
| Semilla sin la marca de pruebas | **Se niega**, sin escribir nada |
| Semilla con la marca, dos veces | Crea taller, asistencias, central activada y operador. La segunda vez no duplica nada |
| Error a mitad de la semilla | Se deshace entera (es una transacción) |
| 2 · Entrar | `/panel` con contraseña entra, pero la lista de asistencias da **401** sin sesión de Supabase. Por eso la guía usa `/acceso` |
| 4 · Solicitudes con «copiar» | Solo ubicación, solo matrícula, solo fotos y completa: las cuatro creadas |
| Canal WhatsApp con el teléfono `000000000` | Rechazado: no sale nada |
| Asistencia de otro taller | 404: el módulo no aparece |
| 5 · Enlace | Sin `DRIVER_URL_PUBLICA`, `https://mobilink-solutions.com/conductor`: **producción**. Con ella, el del entorno de pruebas |
| 6 · Conductor (iPhone 13 emulado) | Las cuatro solicitudes llegan a «Datos recibidos». En la completa: GPS, matrícula corregida, una foto de 3000 × 2000 con EXIF y observaciones |
| 7 · Revisión e incorporación (por API, la misma que usa el panel) | La revisión marca las discrepancias de matrícula y ubicación. Al incorporar, la asistencia queda con `1234PIL` y la posición. La foto descargada mide **2000 px y no lleva EXIF** |
| 8 · Limpieza y resiembra | Borra solicitudes, asistencias y operador, desactiva la central y conserva el taller. La resiembra la reactiva con el mismo id de taller |

**No ensayado:**
- el acceso por `/acceso` y la pantalla de Central, porque necesitan el
  Supabase de pruebas;
- cualquier prueba en un móvil físico.

Eso es justo lo que queda para la prueba personal.
