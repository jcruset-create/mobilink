# Seguridad · firma de Twilio en los callbacks de estado de WhatsApp

## Inventario de webhooks de Twilio

| Ruta | Qué mueve | Firma antes | Firma ahora |
|---|---|---|---|
| `POST /api/whatsapp/inbound` | Mensajes entrantes, captura, borradores, citas, recobros | Exigida | Sin cambios |
| `POST /api/satisfaction/whatsapp/status` | Entrega de encuestas | Exigida | Sin cambios |
| `POST /api/recepciones-aviso/estado` | Entrega de avisos de recepción | Exigida | Sin cambios |
| `POST /api/whatsapp/status` | `waStatus` de asistencias y estado del mensaje de las citas | **No** | Comprobada (ver modos) |
| `POST /api/administracion/whatsapp-status` | `twilio_status` de los avisos de recobros | **No** | Comprobada (ver modos) |

No hay webhooks de voz ni de SMS entrantes. El estado de los SMS se consulta a
Twilio (`core/entregaSms.ts`); no llega por callback.

## Riesgo de los dos que no comprobaban

Cualquiera podía marcar como «entregado» o «leído» un WhatsApp de una
asistencia, de una cita o de un recobro, o marcarlo como «fallido». No da
acceso a datos, pero falsea lo que ve la oficina.

## Por qué hay dos modos y se empieza registrando

Twilio firma sobre la URL exacta a la que llama. En estos dos callbacks esa
URL no está en la consola de Twilio: la pone nuestro código al enviar
(`statusCallback`), unas veces con `PUBLIC_APP_URL`, otras con el
`.onrender.com` y otras con el dominio canónico.

El validador (`urlsDeFirma`) prueba el host que llegó además de los
conocidos, así que debería casar siempre. Pero **en producción no hay ninguna
prueba de que un callback de estado firmado se valide bien**. Consulta de solo
lectura del 05/12/2026: el callback de encuestas, que ya lo exige, tiene 0
entregas registradas, mientras que el de asistencias, sin firma, ha
actualizado 43 asistencias (la última, el mismo día).

Si la validación fallara para Twilio de verdad, los estados dejarían de
actualizarse sin que nada fallara a la vista. Por eso:

| `TWILIO_FIRMA_ESTADO` | Comportamiento |
|---|---|
| sin definir (por defecto) | **registrar**: se comprueba la firma, se escribe en el log si es inválida (SID y URLs probadas) y se procesa igual que hoy. Cero cambio de comportamiento. |
| `exigir` | Sin firma válida, 403 y no se toca nada. |

## Esto es temporal

El modo `registrar` **no es la corrección de seguridad**: solo permite
comprobar, sin riesgo, que la validación funciona. La corrección es `exigir`.
Propuesta: no más de **14 días** en `registrar` tras el despliegue.

## Qué se escribe en el log (y qué no)

- **Cada hora**, si hubo llamadas, una línea por callback:
  `[Twilio] firma de callbacks (estado de WhatsApp (asistencias/citas)), última hora: N válidas, M inválidas · modo registrar`
- **Por cada firma inválida**, una línea con:
  - el modo;
  - si falta `TWILIO_AUTH_TOKEN` o la cabecera;
  - los **últimos 6 caracteres** del SID del mensaje, para cruzarlo con la
    consola de Twilio;
  - las URLs probadas.
- **Nunca** se escribe la firma, el token, el cuerpo, el teléfono ni el SID
  completo.

## Procedimiento de verificación en Render (sin tocar variables)

Todo se hace leyendo: los logs de Render, la consola de Twilio y
`scripts/consulta-prod.sh`, que es de solo lectura. No se cambia ninguna
variable.

### Qué escribe el servidor

| Línea | Cuándo | Qué dice |
|---|---|---|
| `[Twilio] firma de callbacks (…), última hora: N válidas, M inválidas · modo registrar · URL que casó: https://… (n) · llegaron con: host=… x-forwarded-host=… (n)` | Cada hora, si hubo llamadas | Recuento, **URL pública con la que casó la firma** y **cabeceras de host que dejaron pasar los proxies** |
| `[Twilio][ALERTA] …: M callbacks con firma inválida en la última hora` | Cada hora, si M > 0 | La alerta. Sale por `console.warn` |
| `[Twilio] …: firma ausente o inválida (…) SID …XXXXXX. URLs probadas: …` | Por cada inválida | Últimos 6 caracteres del SID y las URLs probadas |

Ninguna lleva la firma, el token, el cuerpo ni el teléfono. Los nombres de
host no son datos personales. Aparte, el manejador de siempre ya escribía
`WhatsApp status update: <SID> → <estado>` con el SID completo: es
comportamiento previo y este PR no lo toca.

### Pasos

1. **Desplegar** (cuando se autorice). El comportamiento no cambia.
2. **Firmas válidas.** En los logs de Render, buscar
   `[Twilio] firma de callbacks`. Lo esperado: N > 0 válidas en las horas con
   WhatsApp de seguimiento, cita o recobro.
3. **Firmas inválidas.** Buscar `[Twilio][ALERTA]`.
   - Si no sale, no hubo ninguna.
   - Si sale, buscar `firma ausente o inválida` y tomar el final del SID
     (`…XXXXXX`). Buscarlo en la consola de Twilio (Monitor → Messaging).
     - **Está en Twilio**: es una llamada legítima que no casa. Comparar el
       `statusCallback` de ese mensaje con las «URLs probadas». Es un fallo
       nuestro y bloquea el paso a `exigir`.
     - **No está en Twilio**: no es de Twilio. Es exactamente lo que `exigir`
       rechazará.
4. **URL pública utilizada.** En el resumen, `URL que casó:` dice qué origen
   usa Twilio de verdad: `PUBLIC_APP_URL`, el dominio propio o el
   `.onrender.com`. Tiene que ser uno de los que pone nuestro código en
   `statusCallback`.
5. **Proxies.** `llegaron con:` enseña el `host` y el `x-forwarded-host` que
   llegan a Express por detrás de Cloudflare y Render. La validación prueba el
   `x-forwarded-host` (o el `host`) **y** los dominios conocidos, así que
   aunque un proxy reescriba el host, casa con el conocido. Si la URL que casa
   es siempre la de un dominio conocido, el `host` reescrito no afecta.
6. **Estados de entrega.** Comprobar que los estados se siguen guardando con
   esta consulta de solo lectura
   (`bash scripts/consulta-prod.sh consulta.sql`):

   ```sql
   -- Asistencias: estados de WhatsApp recibidos en las últimas 24 h.
   SELECT "waStatus", count(*) FROM roadside_assistances
   WHERE "waStatusAtMs" > (extract(epoch from now()) * 1000)::bigint - 86400000
   GROUP BY 1;
   -- Recobros: notificaciones con estado de Twilio.
   SELECT twilio_status, count(*) FROM adm_notificaciones
   WHERE twilio_sid IS NOT NULL GROUP BY 1;
   ```

   Lo esperado: siguen llegando `delivered` y `read` igual que antes del
   despliegue.

### Criterios verificables para pedir el paso a `exigir`

Todos a la vez, medidos sobre producción:

| # | Criterio | Cómo se mide |
|---|---|---|
| 1 | Al menos **3 días naturales** desplegado en `registrar` | Fecha del despliegue |
| 2 | En esos días, **≥ 20 callbacks válidos** en total, con al menos uno de asistencias | Suma de los resúmenes horarios |
| 3 | **0 inválidas procedentes de Twilio**: ningún SID de una `ALERTA` aparece en la consola de Twilio | Paso 3 |
| 4 | Todas las válidas casan con un origen conocido (`PUBLIC_APP_URL`, `app.mobilink.es` o `sea-tarragona.onrender.com`) | `URL que casó:` |
| 5 | Los estados se siguen guardando (consulta del paso 6) | SQL de solo lectura |

Plazo: **no más de 14 días** en `registrar`. Si a los 14 días no hay
suficientes WhatsApp para cumplir el criterio 2, se informa y se decide. No
se pasa a `exigir` por el simple paso del tiempo. Cuando se cumplan, **se
pide autorización** para cambiar la variable de producción.

### Limitaciones

- La «alerta» es una línea de log. No he podido comprobar si el plan de
  Render del servicio permite reglas de alerta sobre los logs: desde este
  entorno no hay acceso a la documentación ni al panel de Render. Hay que
  mirarla a mano o con un filtro de logs.
- Los contadores viven en memoria: un reinicio dentro de la hora pierde ese
  tramo. No afecta al criterio, que se mide en días.

## Paso a `exigir` (cuando se autorice)

1. En Render: `TWILIO_FIRMA_ESTADO=exigir`. Render reinicia el servicio.
2. Durante 24 h:
   - el resumen tiene que seguir dando «N válidas»;
   - cada `ALERTA` dice ahora «RECHAZADOS»: sus SID tienen que no estar en
     Twilio;
   - la consulta del paso 6 tiene que seguir dando estados nuevos.
3. **Marcha atrás**: quitar la variable. Render reinicia y vuelve a
   `registrar`. No hace falta desplegar.

## Pruebas

`server/core/firmaCallbackEstado.test.ts`: 13 pruebas, con firmas calculadas
por la librería oficial de Twilio y sin enviar nada.

- **Aceptación**: el dominio propio, el `.onrender.com`, `PUBLIC_APP_URL` y
  `x-forwarded-host`.
- **Rechazo en modo exigir**: sin firma, firma inventada, cuerpo alterado y
  otro token.
- **Modo registrar**: procesa igual que hoy.
- **Por HTTP**: con `express.urlencoded`, como en `index.ts`.
- **Estructura**: los dos endpoints de `index.ts` llevan la comprobación.

Pruebas del recuento, la URL que casa, las cabeceras y la alerta: 4 (17 en total). Regresión (05/12/2026, Fase 1.3): 1080 pruebas de `server/citasWhatsapp`, `server/satisfaction`,
`server/recepciones`, `server/core` y `server/administracion`, todas en verde.
