# Seguridad · Central Pro: toda ruta por asistencia respeta el centro de control

## Qué pasaba

En `server/connect/backoffice.ts`, de las 24 rutas `/assistances/:id…` solo
la ficha (`GET /assistances/:id`) filtraba por el centro de control de quien
llama. Las otras leían o escribían por id sin mirar de qué central era la
asistencia.

Las pantallas no lo dejaban ver: la lista y la ficha sí filtran, así que el
panel nunca enlaza un id ajeno. Pero llamando a la API con un id de otra
central se podía:

- **leer** el historial de estados, el back office, las asignaciones, las
  comunicaciones, el recorrido, el PDF del informe y los candidatos;
- **escribir**: cambiar el estado a mano, editar la asistencia, el vehículo o
  los costes, cancelarla, asignarla, reasignarla y añadir comunicaciones.

Comprobado en la prueba de integración: sin la guarda, las 22 rutas aceptan
el id ajeno y la asistencia de la otra central **acaba modificada**.

## Qué cambia

Una sola guarda, `deMiCentro`, se añade después de `requireConnectRole` en
las 23 rutas por id. La ficha también la lleva, por uniformidad; ya filtraba.

Aplica la regla que ya tenía la ficha:

- superadministrador → pasa (`centroDe` devuelve `null`);
- resto de roles → solo las asistencias de su centro;
- ajeno o inexistente → **404**, para no confirmar que existe;
- un id que no es un entero positivo → la ruta responde como antes.

Son dos commits separables: el primero arregla solo el historial (lo
pedido); el segundo, el resto.

## Compatibilidad

- Nada de lo que se hace desde el panel cambia. El panel solo llega a estas
  rutas desde la ficha, y la ficha ya exigía la misma condición.
- Un usuario de Connect sin centro y que no es superadministrador conserva
  el comportamiento anterior (`centroDe` = `null`). Es el mismo criterio que
  tienen hoy la lista y la ficha.
- Cambio visible por API: el historial de un id inexistente pasa de
  `200 {data: []}` a 404 para quien tiene centro.
- La app Lite (proveedores) no se toca: ya acotaba cada asistencia a la
  sesión del proveedor (`loadAssistance`) y responde con lista blanca.

## Pruebas

`server/connect/aislamientoAsistencia.http.integration.test.ts`, por HTTP
contra PostgreSQL de pruebas, con el router real (30 pruebas):

- historial: expediente propio, ajeno, inexistente y superadministrador;
- las 23 rutas con un id ajeno → 404, y la asistencia ajena intacta después;
- con un expediente propio, las lecturas siguen dando 200.

Regresión: 923 pruebas de `server/connect`, `server/dispatch`,
`server/acuerdos`, `server/enrutado`, `server/documentos` y
`src/modules/connectpro`, todas en verde.

## Reversión

Revertir el segundo commit devuelve el resto de rutas a como estaban;
revertir los dos, también el historial. No hay cambios de datos ni de esquema.

## Fase 1.2: tablero, mapa y barrido del resto de Central

### Tablero y mapa (tercer commit, separable)

`GET /control-center` (tablero del Centro de control) y `GET /map` (Mapa
operativo) listaban las asistencias activas **de todas las centrales**. Con la
guarda de las rutas por id, las filas de otra central darían 404 al pulsar sus
botones. Ahora estas dos listas aplican la misma regla: el superadministrador ve
todas y el resto solo las de su centro. Los talleres del mapa son la red común
y se siguen viendo todos.

**Impacto hoy en producción: ninguno.** Consulta de solo lectura del
05/12/2026: hay **una** central, con sus 119 asistencias, y **un** usuario de
Connect, que es superadministrador. Ni la guarda ni el filtro cambian nada
hasta que haya una segunda central.

Uso legítimo revisado: las pantallas que llaman a las rutas por id son la
ficha, el tablero, el mapa y sus pestañas. La ficha ya filtraba; el tablero y
el mapa, ahora también. Los proveedores (app Lite) van por su propio router,
acotado a su sesión. La API de partners (`/api/connect/v1`) acota por partner.
Las rutas de `/api/connect/admin` llevan `requireAdmin` para todo el router.

### Barrido del resto del backoffice (pendiente de PR propio)

Hay 60 rutas por id autenticadas que no comprueban el centro. Clasificación:

| Riesgo | Rutas | Por qué |
|---|---|---|
| **Alto**: datos económicos o de cartera de cada central | `/pricing/:id` (y `/lock`, `/finalize`, `/explain`, `/tire`, `/overrides`); `/tariffs/versions/:versionId` (y `/duplicate`, `/check`, `/publish`, `/archive`, `/rules`, `/extras`); `/tariffs/calendars/:calendarId/days`; `/clients/:id`; `/authorizations/:id` | `connect_tariff_*`, `connect_clients` y `connect_provider_authorizations` son **por centro**; la tarificación de una asistencia lleva costes y margen |
| **Medio**: operación sobre asistencias o incidentes | `/assignments/:id/accept` y `/reject`; `/incidents/:id` y `/events`; `/alerts/:id/read`; `/whatsapp-capture/:id` (y `/close`, `/link`, `/analyze`, `/workshops`) | Actúan sobre algo que cuelga de una asistencia o de un centro |
| **De gobierno**: red común | `/workshops/:id…`, `/mobile-units/:id…`, `/providers/:id`, `/techs/:id`, `/lite-users/:id`, `/lite-devices/:id/revoke`, `/workshop-contacts/:id`, `/catalogs/*/:id`, `/oi/*` | Son tablas compartidas a propósito. La duda no es el aislamiento sino **quién puede editar la red común** (hoy, cualquier `cc_admin`). Lo tiene que decidir el negocio |

Propuesta: un PR con una guarda por recurso (`deMiCentro` para lo que cuelga
de una asistencia y `delCentro(tabla)` para tarifas, clientes y
autorizaciones), en el orden de la tabla y con las mismas pruebas de lectura y
escritura ajenas. Hoy tampoco tendría efecto en producción, porque solo hay una
central.
