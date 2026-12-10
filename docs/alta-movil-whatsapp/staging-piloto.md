# Alta móvil y WhatsApp · probar todo junto en staging antes del piloto

Procedimiento para probar **A1, A2, A3, C1, C3a, C2 y C3b** juntos (más las
correcciones previas al piloto) en el staging del #877, desde un iPhone, sin
tocar producción y **sin mandar ni un WhatsApp real**.

> **Nada de esto se ha ejecutado en Render.** Las acciones marcadas con 🔒
> necesitan autorización expresa: cambian Render (variables, rama o
> despliegue) o el Supabase de pruebas. Lo que sí se ha hecho es **leer**
> el estado de staging (§1), probar los scripts en local y la batería del
> iPhone contra un servidor local (§6).

---

## 1. Qué hay ya en staging (comprobado el 10/12/2026, solo lectura)

| Qué | Estado | Consecuencia |
|---|---|---|
| Servicio `mobilink-staging` | existe, `https://mobilink-staging.onrender.com` | — |
| Rama que despliega | `staging` (compartida: lleva ramas de TyreControl de otras sesiones) | hay que **coordinar** antes de meter la nuestra |
| Despliegue automático | **apagado** | nada llega solo: se despliega a mano |
| `MOBILINK_ENTORNO` | `staging` | el bloqueo de salidas del #877 está **activo** |
| Bloqueo de salidas (`server/core/entornoPruebas.ts`) | **está** en el código desplegado | corta Twilio, FCM, OpenAI, correo… aunque algo intentase enviar |
| Base y Supabase | proyecto propio (no es el de producción) | aislado |
| `PUBLIC_APP_URL` | la de staging | la firma de Twilio se calcula con la URL de staging |
| `TWILIO_AUTH_TOKEN` | **presente** (valor no leído) | según el #877 es «de pruebas»: **hay que confirmarlo** (§3, acción 1) |
| `TWILIO_WHATSAPP_FROM` | no está | el botón «Abrir WhatsApp» no sale en staging (correcto, ver §4) |
| `OPENAI_API_KEY` | no está | el análisis con IA **fallará** en staging (ver §3, acción 4) |
| Código de esta línea (A1…C3b) | **no está** en la rama `staging` | hay que integrarlo (§3, acción 2) |

## 2. Reglas que no se saltan

- **No se conecta staging al webhook de producción.** El número de WhatsApp
  de Mobilink sigue apuntando a producción. En staging **todo lo entrante
  es simulado** (`scripts/alta-movil/simular-whatsapp.mjs`).
- **No se usan credenciales reales de Twilio** ni se envía nada: el modo de
  avisos es `simulado` y el bloqueo de salidas corta `api.twilio.com`.
- **Desde el iPhone no se manda ningún WhatsApp a Mobilink durante la
  prueba**: llegaría a producción. Lo que «manda el conductor» lo hace el
  simulador.
- Datos **ficticios** siempre (matrículas `0000…`, teléfonos `+34 600 000…`).
- Interruptores en staging solo; en producción siguen **apagados**.

## 3. Acciones que necesitan autorización 🔒

| # | Acción | Dónde | Por qué |
|---|---|---|---|
| 1 | Confirmar que `TWILIO_AUTH_TOKEN` de staging **no es el de producción**; si hay duda, sustituirlo por uno inventado (32 caracteres al azar) | Render → mobilink-staging → Environment | el simulador firma con ese token; con el de producción, quien lo tenga podría firmar mensajes falsos para producción |
| 2 | Integrar la rama de integración de esta línea en `staging` (merge, sin tocar las ramas ajenas que ya lleva) y **desplegar a mano** | GitHub (rama `staging`) + Render → Manual Deploy | la rama `staging` es compartida con otras sesiones: avisar antes |
| 3 | Añadir variables (todas reversibles quitándolas): `ASSIST_ALTA_IDEMPOTENTE=1`, `ASSIST_WHATSAPP_MODO=simulado`, `ASSIST_CAPTURA_V2=1`, `ASSIST_ALTA_RAPIDA_UBICACION=1`, `VITE_ALTA_MOVIL_V2=1`, `VITE_ALTA_RAPIDA_UBICACION=1`, `VITE_AVISOS_PANEL=1` | Render → mobilink-staging → Environment | encender la línea solo en staging (las `VITE_*` necesitan recompilar: van con el despliegue de la acción 2) |
| 4 | IA en staging: **(a)** dejarla sin IA (el análisis sale «ha fallado» y se prueba todo lo demás), o **(b)** permitir `api.openai.com` (`STAGING_HOSTS_PERMITIDOS`) con una clave **aparte**, de cupo bajo, solo con datos ficticios | Render | (b) es una salida real a un tercero: decide la persona |
| 5 | Crear el usuario `operador.assist2@usuarios.sea` y ejecutar `scripts/alta-movil/semilla-staging-alta-movil.sql` | Supabase de **pruebas** → Authentication y SQL Editor | segundo operador para el aislamiento (la semilla se para si la base no está marcada como de pruebas) |
| 6 | Aplicar en staging, **antes que en producción**, `supabase/migraciones-preparadas/016_alta_movil_whatsapp_contencion.sql` | Supabase de **pruebas** → SQL Editor | ensayar la contención de RLS (comprobación previa, cambios, comprobación posterior y vuelta atrás) |

Vuelta atrás de todo: quitar las variables de la acción 3 y volver a
desplegar la rama `staging` anterior (commit `6a2a436c`).

## 4. Prueba desde el iPhone (≈ 30 min)

Antes, en el ordenador, el token de pruebas en una variable (nunca en el
chat ni en un fichero):

```bash
export TWILIO_AUTH_TOKEN_FICTICIO='<token de staging, del gestor de contraseñas>'
S="node scripts/alta-movil/simular-whatsapp.mjs --url https://mobilink-staging.onrender.com --token $TWILIO_AUTH_TOKEN_FICTICIO"
```

El simulador **se niega** a mandar a producción (app.mobilink.es,
sea-tarragona.onrender.com).

1. **Entrar**: Safari → `https://mobilink-staging.onrender.com/acceso` con
   `operador.assist` → Asistencias → Nueva. Debe verse el bloque «Captura
   WhatsApp» arriba y «Crear asistencia» fijo abajo.
2. **Registrar el teléfono**: en el bloque, «+34 600 000 101» → «Pedir
   código». Sale «MOBILINK VERIFICAR 123456». Simularlo desde ese teléfono:
   `$S --desde +34600000101 verificar 123456`. En unos segundos «Empezar
   captura» se habilita **sin recargar**.
3. **Captura**: «Empezar captura». Simular lo que reenviaría el operador:
   ```bash
   $S --desde +34600000101 reenviado "Camión averiado AP-7 km 245. Matrícula 0000 PRX, remolque R-0000-BBC. Conductor Pedro Prueba, teléfono 600 000 222. Pinchazo 315/80R22.5"
   $S --desde +34600000101 ubicacion 41.1234 1.2345 "AP-7 km 245"
   $S --desde +34600000101 foto
   $S --desde +34600000101 documento
   ```
   Los contadores suben solos (4 mensajes, 1 foto, 1 doc., 1 ubic.).
4. **Cambio de app**: pasar a otra app 20 s, simular otro mensaje y volver a
   Safari: aparece al momento, sin recargar.
5. **Cerrar Safari** del todo y volver a abrir la URL: la misma captura y lo
   escrito siguen ahí.
6. **Sin cobertura**: modo avión → aviso «Sin cobertura»; simular un mensaje;
   quitar modo avión → se pone al día.
7. **Terminar y analizar con IA** (con la acción 4a, saldrá «ha fallado»: lo
   determinista —la ubicación por GPS— sí llega). Revisar en «Resultado de
   la captura» cada campo con su estado y el mensaje original.
8. **Reabrir y reanalizar con discrepancias**: «Reabrir», simular
   «Corrijo: matrícula 0000 PRZ y teléfono 600 000 333» y otra ubicación
   lejana; analizar. Matrícula, teléfono y ubicación salen en rojo y
   «Crear» queda bloqueado hasta elegir.
9. **Seguimiento**: si el teléfono del conductor lo ha puesto la captura,
   pide confirmación antes de crear. Confirmar.
10. **Crear** con doble toque: una sola asistencia. La ficha muestra el
    paso actual en una línea, sin desbordar, y el estado real del WhatsApp
    («modo simulado · no sale nada»).
11. **Alta incierta**: con la pantalla de alta rellena, poner modo avión
    justo al pulsar «Crear»: nunca dice «no se ha creado»; al volver la
    cobertura, la recupera sin duplicar.
12. **Aislamiento**: entrar en otro navegador con `operador.assist2`,
    registrar otro teléfono (+34 600 000 102) y empezar una captura. Los
    mensajes del primer teléfono no le llegan y no ve los borradores del
    primero.
13. **Alta manual sin captura** y **escritorio** (desde un ordenador): todo
    como siempre.
14. **Salidas** (WorkPlanner) y **bandeja de WhatsApp**: crear una salida
    con doble clic y una asistencia desde un borrador de la bandeja dos
    veces: una sola de cada.

Qué mirar en los logs de Render durante la prueba: líneas `[STAGING]
bloqueado` (lo que se ha cortado: es lo esperado) y **ninguna** llamada a
`api.twilio.com` que no esté bloqueada.

## 5. Datos ficticios

- Los del #877 (empresa «PRUEBAS Mobilink», talleres Norte y Sur, técnicos,
  furgonetas y asistencias `0000PR*`).
- `operador.assist2` (acción 5).
- Teléfonos de reenvío: `+34 600 000 1xx`. Conductores: `+34 600 000 2xx`.
- Lo que crean las pruebas se queda en staging; no hay nada que limpiar en
  producción.

## 6. Lo que ya está probado en local (con dobles, sin red)

`scripts/alta-movil/comprobar-captura-iphone.mjs`: 38 comprobaciones con
pantalla de iPhone 13 y capturas reales, contra un servidor local con base
propia, dobles de Supabase Auth, IA y enlaces cortos
(`scripts/alta-movil/dobles-locales.mjs`) y el simulador de WhatsApp. Todas
en verde. Cómo lanzarla: cabecera del propio script.
