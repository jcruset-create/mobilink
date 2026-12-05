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
