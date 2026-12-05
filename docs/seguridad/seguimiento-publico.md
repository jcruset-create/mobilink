# Seguridad · seguimiento e informe públicos de Assist con lista blanca

## Qué pasaba

`GET /api/roadside-tracking/:token` (seguimiento) y `GET /api/roadside-report/:token`
(informe) devolvían la asistencia **entera**. Comprobado por HTTP contra la base de
pruebas con una asistencia de ejemplo: la respuesta de `main` llevaba

- las notas internas;
- la empresa, el nombre y el teléfono del solicitante;
- la descripción interna de la avería;
- el propio `trackingToken` y el `reportToken`;
- el resto de columnas: expediente de la central, ids de despacho, taller, Webfleet…

Los dos enlaces se mandan al cliente por WhatsApp y no caducan.

## Qué cambia

- `server/core/seguimientoPublico.ts`: listas blancas `CAMPOS_SEGUIMIENTO` y
  `CAMPOS_INFORME`. Contienen exactamente los campos que leen hoy
  `RoadsideTrackingPage`, `SeguimientoAsistenciaCard` y `RoadsideReportPage`.
- Los dos endpoints responden con `asistenciaParaSeguimiento(...)` /
  `asistenciaParaInforme(...)`. El resto de la respuesta (posición de la
  furgoneta, ETA, ruta, eventos, km) no cambia.
- El seguimiento deja de mandar los adjuntos que su página no pinta:
  `whatsapp_audio`, `whatsapp_video` y `whatsapp_document`.
- La lógica interna del endpoint no se toca: el cálculo de ETA, la escritura
  de `etaMinutos` y el resto siguen igual.

## Qué NO cambia (comprobado)

Capturas de `/seguimiento/:token` y `/informe/:token` con el servidor de
`main` y con el de esta rama, contra la misma fila:

- **Informe**: capturas idénticas byte a byte.
- **Seguimiento**: visualmente idénticas. Solo varían unos bytes porque el
  mosaico del mapa carga a destiempo.

## Botón «Llamar» y `customerPhone` (autorizado en la Fase 1.3)

**Antes.** El botón «Llamar» de la sección de ubicación marcaba
`customerPhone`, el teléfono del propio cliente, que es quien abre el enlace.
La respuesta pública llevaba ese teléfono.

**Ahora.**
- El botón marca `telefonoAtencion`: el teléfono del **taller** que presta
  la asistencia (`assist_talleres.telefono`), un número de empresa.
- **Si el taller no tiene teléfono, el botón no se pinta.** Nunca se usa el
  del cliente como alternativa.
- `customerPhone` **ya no sale** en `GET /api/roadside-tracking/:token`. El
  informe público nunca lo llevó.
- El botón «Llamar al técnico» no cambia: sigue con su política
  (`core/telefonoEmpresa.ts`, solo teléfono de empresa o del taller).
- Las asistencias de Assist no tienen un teléfono de «central» propio: el
  único teléfono autorizado de quien presta la asistencia es el del taller.

**Consumidores revisados del endpoint** (05/12/2026):

| Consumidor | ¿Lee `customerPhone` de esta respuesta? |
|---|---|
| `RoadsideTrackingPage` (`/seguimiento/:token`, `/track/:token`) | Solo en el botón «Llamar», que ya no lo usa |
| `SeguimientoAsistenciaCard` (Salidas y pantalla de operarios) | No: lee estado, posición y ETA |
| App web «técnicos» (Capacitor, `android-tecnicos`; bundle `dist-tecnicos` del 31/10/2026) | Lleva una copia antigua de la página de seguimiento: `customerPhone && <Llamar>`. Sin el campo, ese botón no se pinta y lo demás sigue igual (lee `status`, `plate`, `address`, técnico, furgoneta y tiempos, que siguen saliendo). Compatible: el botón se oculta, como se ha decidido |
| Apps Flutter (Assist, Lite, Taller, TyreControl) | No llaman a este endpoint |

**Efecto en producción al desplegar.** Hoy ningún taller tiene teléfono
(0 de 2), así que **el botón «Llamar» de la sección de ubicación desaparece
para todos** hasta que se rellene el teléfono de cada taller en el panel de
talleres. Rellenarlos no se hace sin autorización.

**Comprobado** con el servidor y la base de pruebas: sin teléfono de taller,
`telefonoAtencion` es `null`, la página no tiene ningún enlace `tel:` en esa
sección y el teléfono del cliente no aparece ni en la respuesta ni en la
página; con teléfono de taller, el botón marca el del taller.

**Reversión.** Revertir el commit «Seguimiento: el botón Llamar solo usa el
teléfono del taller». Vuelve a publicar `customerPhone` y a usarlo de
respaldo.

## Pendiente de autorización (no se ha tocado)

1. Rellenar el teléfono de cada taller (panel de talleres).
2. **Adjuntos del informe público.** Se siguen listando todos, sin firmar la
   URL. El informe es para el cliente y puede llevar el albarán. Propuesta:
   firmarlos como en el seguimiento y filtrar los audios.
3. **PDF del informe** (`/api/roadside-report/:token/pdf`): no se ha revisado
   su contenido en este PR.
4. **Caducidad** de `trackingToken` y `reportToken`: no tienen. Cambiarlo
   afecta a enlaces ya enviados; requiere decisión.

## Otros endpoints públicos revisados

| Endpoint | Estado |
|---|---|
| `/api/otf-tracking/:token` | Ya tenía lista blanca (`seguimientoDeOtf`) |
| `/api/public/satisfaction/*` | Ya tenía lista blanca |
| `/api/roadside-report/:token/pdf` | Pendiente (punto 3) |

## Pruebas

`server/core/seguimientoPublico.test.ts` (10 pruebas):

- Una fila con todas las columnas sensibles conocidas no deja salir ninguna.
- Una columna nueva no se publica sola.
- Cada campo que leen las tres páginas está en la lista.
- Los dos endpoints de `index.ts` pasan por la lista blanca. Si se deshace el
  cambio en `index.ts`, fallan 2 pruebas (comprobado).

## Reversión

Basta con revertir el commit: un único cambio en `index.ts` y un módulo nuevo,
sin datos ni esquema.
