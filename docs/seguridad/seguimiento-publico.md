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

## Pendiente de autorización (no se ha tocado)

1. **El botón «Llamar» del seguimiento** (actualizado en la Fase 1.2).

   **Situación.** Marcaba `customerPhone`, el teléfono del propio cliente,
   es decir, el de quien abre el enlace. La página ya tiene otro botón,
   «Llamar al técnico», con política aprobada: teléfono de empresa o del
   taller, nunca el personal (`core/telefonoEmpresa.ts`).

   **Cambio.** El botón marca `telefonoAtencion`, que es:
   - el teléfono del **taller** de la asistencia (`assist_talleres.telefono`),
     un número de empresa;
   - si no hay ninguno, el de siempre.

   **Impacto hoy: ninguno.** Consulta de producción del 05/12/2026: ningún
   taller tiene teléfono (0 de 2), así que el botón marca lo mismo que antes.
   Comprobado por HTTP: con teléfono de taller devuelve el del taller; sin
   él, el de siempre.

   **Pendiente de autorización.**
   - Rellenar el teléfono de cada taller (panel de talleres).
   - Decidir si, sin teléfono de taller, el botón debe desaparecer en lugar
     de marcar `customerPhone`.
   - Después, quitar `customerPhone` de la lista blanca.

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
