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

## Cómo comprobarlo en Render (sin tocar variables)

1. Desplegar el PR. El comportamiento no cambia.
2. Esperar a que salgan WhatsApp reales de seguimiento, cita o recobro, que ya
   salen hoy sin que haya que forzar nada.
3. En los logs de Render, buscar `[Twilio] firma de callbacks`.
   - **Bien**: líneas con «N válidas, 0 inválidas», con N > 0.
   - **Mal**: «0 válidas, M inválidas». Buscar entonces
     `firma ausente o inválida`: la línea dice qué URLs se probaron. Comparar
     con la URL del `statusCallback` que muestra la consola de Twilio para ese
     SID. Si no coinciden, añadir ese host a `urlsDeFirma`
     (`core/twilio.ts`) en un PR aparte.
4. Criterio para pasar a `exigir`: al menos **3 días** con N > 0 y **0
   inválidas** procedentes de Twilio. Las inválidas cuyo SID no aparece en la
   consola de Twilio no son de Twilio; son justo las que hay que rechazar.

## Paso a `exigir` (cuando se autorice)

1. En Render: `TWILIO_FIRMA_ESTADO=exigir`. Render reinicia el servicio.
2. Durante 24 h, vigilar que el resumen siga dando «N válidas» y que el panel
   siga actualizando los estados (entregado o leído) de los WhatsApp de
   seguimiento.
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

Pruebas del recuento: 1 más (14 en total). Regresión: 1076 pruebas de `server/citasWhatsapp`, `server/satisfaction`,
`server/recepciones`, `server/core` y `server/administracion`, todas en verde.
