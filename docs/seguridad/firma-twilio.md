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

## Activación recomendada

1. Desplegar este PR. El comportamiento no cambia.
2. Esperar a que se envíen y entreguen unos cuantos WhatsApp de seguimiento.
3. Buscar en el log de Render `[Twilio] estado de WhatsApp`. Si **no** aparece
   ninguna línea de firma inválida para llamadas reales de Twilio, la
   validación funciona.
4. Poner `TWILIO_FIRMA_ESTADO=exigir` en Render.
5. Para volver atrás, quitar la variable. No hace falta desplegar.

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

Regresión: 1076 pruebas de `server/citasWhatsapp`, `server/satisfaction`,
`server/recepciones`, `server/core` y `server/administracion`, todas en verde.
