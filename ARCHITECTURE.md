# Arquitectura de Mobilink Assist y Central

Este documento existe para que quien llegue —persona o agente— no tenga que
deducir la arquitectura leyendo el código y adivinando por qué está así. Lo que
cuenta no es qué hace cada fichero, sino **qué decisiones se tomaron y qué
problema resolvía cada una**. Las decisiones son lo que no se puede deducir de
un `grep`.

Regla al ampliarlo: si cambias una decisión de las de aquí, cambia también su
explicación. Un documento que describe una arquitectura que ya no existe es
peor que no tenerlo.

---

## 1. Las dos aplicaciones, y por qué van en el mismo paquete

En el mismo repositorio y el mismo despliegue conviven dos productos:

| | **Mobilink Assist** | **Central (Connect Pro)** |
|---|---|---|
| Rutas web | `/asistencias/*` | `/connect/*` |
| API | `/api/...` | `/api/connect/...` |
| Autenticación | cabecera `x-admin-token` | Supabase, `Authorization: Bearer` |
| Usuarios | `usuarios` del core | `connect_users` |
| Guarda | `requireSupervisorRole` | `requireConnectRole(rol)` |
| Asistencias | `roadside_assistances` | `connect_assistances` |
| Quién lo usa | un taller que atiende averías | una central que coordina talleres |

Van juntos porque comparten servidor, base de datos y buena parte del dominio
(vehículos, talleres, documentos, correo). No comparten **tablas de negocio**:
una asistencia de Assist y una de Central son dos expedientes distintos aunque
describan el mismo servicio, y eso es deliberado —ver §5.

Cuidado con el nombre: **`src/modules/central` NO es Central**. Es MC Central,
el módulo de supervisión de caja. Central (el producto) vive en
`src/modules/connectpro`.

## 2. Multiempresa: qué es un tenant aquí

Hay **dos** conceptos de tenant, por razones históricas, y conviene no
confundirlos:

- **`app_empresas`** (UUID) — el cimiento SaaS antiguo. Lo usa `core/auth.ts`
  (`ctx.empresaId`), la caja y la auditoría.
- **`connect_control_centers`** (SERIAL) — la **plataforma/central**. Es el
  tenant del que habla todo lo nuevo: acuerdos, enrutado, envíos, documentos.

Cuando en el código nuevo se lee «tenant», «centro» o `controlCenterId`, es el
segundo. En Assist el equivalente es el **taller** (`tallerId`).

La **empresa** (`connect_provider_companies`) es una entidad maestra separada
del tenant: una empresa es una sola ficha —una razón social, un CIF, un
domicilio— y puede ser proveedora de una plataforma y cliente de otra a la vez.
Lo que es «de cada plataforma» vive en la **relación**:

- `connect_tenant_companies` — la cartera: qué papeles juega esa empresa para
  esta central (`CUSTOMER`, `PROVIDER`, `PARTNER`, `WORKSHOP_OWNER`), su código
  interno, condiciones de pago, límites.
- `connect_provider_authorizations` — el **acuerdo comercial** con un
  proveedor: servicios, zonas, horarios, SLA, tarifas, límites, vigencia.

> **Por qué no se duplicó la identidad en cada tenant:** porque entonces
> corregir el domicilio de una empresa habría que hacerlo N veces, y a la
> tercera ya no coincidirían. Una empresa, una ficha; N relaciones.

## 3. Aislamiento: dónde vive de verdad

**El aislamiento está en las consultas, no en el panel.** Un panel se salta con
`curl`. Las reglas que se siguen sin excepción:

1. **El id nunca viaja solo.** Toda consulta que lee o escribe un recurso lleva
   el centro en el `WHERE`. No hay `SELECT ... WHERE id = $1` suelto en los
   módulos multiempresa.
2. **El tenant sale del usuario autenticado o de la credencial, nunca del
   cuerpo de la petición.** Un tenant que se puede mandar es un tenant que se
   puede falsificar.
3. **404, no 403.** «No existe» y «no es tuyo» contestan igual. Un 403
   confirmaría que el expediente existe, y quien va probando números no tiene
   por qué averiguarlo.
4. **El superadministrador atraviesa las plataformas.** `centroDe(req)`
   devuelve `null` para él; `centroPedido(req)` le obliga a decir en cuál
   trabaja cuando la operación necesita una concreta.

Estas reglas se comprueban con pruebas de integración por HTTP contra
PostgreSQL real, no llamando a funciones internas —eso no demostraría nada de
lo que importa. Ver `server/dispatch/aislamiento.integration.test.ts`, que
existe por **tres agujeros reales** encontrados en revisión: reintentar el
envío de otro, listar sus envíos y republicar sus documentos.

## 4. Permisos

**Hay un solo sistema de permisos**, y no se estrena otro por módulo.

Jerarquía de Central (`server/connect/rbac.ts`):

```
superadmin > cc_admin > supervisor > operator > analyst
```

`provider_user` es lateral: es el taller entrando a ver sus propias ofertas, no
un escalón de la jerarquía.

Criterio para elegir el rol de un endpoint: **leer es de operador; lo que
compromete dinero o cambia cómo se elige partner es de supervisor; lo que
cambia el comportamiento del sistema entero es de `cc_admin`.** Por eso aceptar
un presupuesto es de supervisor y pasar el enrutado a automático es de
`cc_admin`.

Las credenciales de partner (`connect_api_keys`) llevan **scopes**; las
equivalencias entre scopes viejos y nuevos están en **un solo sitio**
(`server/connect/auth.ts`, `expandirScopes`) y se resuelven en las dos
direcciones. Tenerlas en dos sitios fue un error que ya costó un 403 en
producción.

## 5. Subcontratación: dos expedientes, nunca una fila compartida

Cuando Assist o una Central subcontrata a otra plataforma, **cada lado
mantiene su propio expediente**. No se comparte la fila de base de datos. Cada
uno tiene su id, sus costes, sus márgenes, sus documentos privados, su
facturación y sus estados internos.

Lo que los une es el **`correlationId`**: viaja en el sobre, vuelve en cada
aviso y es lo que permite seguir la cadena entera de punta a punta.

### Central A → Central B pasa por HTTP

Los dos tenants viven en la misma aplicación y en la misma base. Sería
técnicamente trivial que A escribiera directamente en las asistencias de B con
un `INSERT`.

**No se hace, y es la decisión que gobierna todo el módulo.** A llama a la API
pública de B por HTTP, con su credencial, igual que si B estuviera en otra
empresa y otro servidor. Con eso:

- el aislamiento no depende de que nadie se acuerde de filtrar por tenant;
- la privacidad económica la garantiza el propio sobre, que no lleva costes;
- el día que un tenant se lleve su Central a su servidor, no cambia nada;
- la trazabilidad es la misma para todos los caminos.

La abstracción que lo permite es `server/dispatch/fuentes.ts`: cada sistema
aporta un adaptador que sabe leer su asistencia, decir su expediente y anotar
la referencia del destino. El servicio de envío no nombra ninguna tabla.

## 6. Estados: dos vocabularios, a propósito

Assist y Central **no comparten estados**, y forzarlos a compartirlos sería el
primer paso para no poder cambiar ninguno de los dos: en cuanto Central
añadiera un estado propio, Assist tendría que desplegar a la vez.

En medio hay un **vocabulario de eventos** (`server/dispatch/estados.ts`), y es
lo único que viaja por la red:

```
REQUESTED · RECEIVED · ACCEPTED · REJECTED · INFO_REQUESTED
QUOTED · QUOTE_ACCEPTED · QUOTE_REJECTED
ASSIGNED · EN_ROUTE · ON_SITE · IN_PROGRESS · COMPLETED · CANCELLED
DOCUMENTED · BILLABLE
```

Regla al ampliarlo: **un evento describe qué ha pasado, no en qué pantalla está
nadie.** `ACCEPTED` es un hecho; «pendiente de revisar» es una bandeja, y las
bandejas no se exportan.

Dos detalles que parecen olvidos y no lo son:

- **`ACCEPTED` no mueve el estado de Assist.** Que Central se haga cargo no
  significa que haya nadie conduciendo; pintar «asignada» haría creer al
  cliente que el servicio arrancó. Se espera a `ASSIGNED`.
- **`QUOTED` deja el envío en `RECEIVED`, no en `ACCEPTED`.** Ofrecer precio no
  es comprometerse a ir.

Aparte está el **estado técnico del envío** (`PENDING`, `SENDING`, `SENT`,
`RECEIVED`, `ACCEPTED`, `REJECTED`, `COMPLETED`, `CANCELLED`, `ERROR`), que no
es el estado de la asistencia. Se separan porque «la asistencia va de camino» y
«no consigo hablar con Central» son dos cosas distintas y hay que poder verlas
a la vez; sin la separación, un fallo de red se disfraza de asistencia parada.

El envío **solo avanza**: un `ASSIGNED` que llega tarde tras un `COMPLETED` no
lo hace retroceder. Los rechazos y cancelaciones sí mandan siempre, porque son
decisiones y no progreso.

## 7. Privacidad económica

Requisito crítico y transversal. Si A subcontrata a B por 155 €:

- **A puede saber**: 155 €, lo que le cobran.
- **A no puede saber**: los 120 € que a B le cuesta el taller, ni su margen.
- **B no puede saber**: lo que A le cobra a su cliente final.

Cómo se aplica, y en qué capas —porque taparlo solo en la pantalla no sirve:

| Capa | Mecanismo |
|---|---|
| Sobre saliente | `construirSobre` es **lista blanca**: se construye campo a campo. Además hay una lista `PROHIBIDOS` que las pruebas verifican. |
| Respuesta del destino | `respuestaDeCentral` lee tres campos y nada más. Lo que no se lee no puede entrar. |
| Webhook de facturación | entra el **importe**; el coste interno y el margen del otro lado no se leen aunque vengan en el mismo sobre. |
| Documentos | la factura del proveedor nace **`interno`** por defecto (`visibilidadPorDefecto`). |
| Métricas | `server/enrutado/metricas.ts` **no calcula ningún importe**. Un «coste medio del partner» es justo el dato que su competencia no puede leer. |
| Notas internas | la fuente de Central devuelve `notes: null`: pueden llevar el margen y las condiciones con el taller, así que no existe ni la opción de mandarlas. |

## 8. Acuerdos comerciales

`connect_provider_authorizations` **ya era** el acuerdo: centro + empresa
proveedora + servicios + SLA + vigencia, con las tarifas en
`connect_tariff_lines`. Se le añadieron zonas, horarios, límites, documentación
y política de cancelación **encima**, no en una tabla nueva: dos tablas de
acuerdos serían dos sitios donde mirar quién trabaja con quién.

Las reglas viven en `server/acuerdos/dominio.ts`, **código puro sin base de
datos**, porque decidir si un acuerdo cubre un servicio es negocio y no una
consulta: intervienen zona, horario, servicio, importe y vigencia a la vez, y
el resultado tiene que **poder explicarse**, no solo devolver sí o no.

Decisiones que se olvidan siempre y aquí están fijadas con pruebas:

- **La guardia que cruza la medianoche** (22:00–06:00) es el caso normal en
  carretera.
- **La exclusión de un CP gana sobre la inclusión** de la provincia: se pacta
  justo para recortar una zona ya incluida.
- **Provincia y CP son alternativas, no requisitos simultáneos**: quien pactó
  «Tarragona» y quien pactó «43» dicen lo mismo.
- **Pedir presupuesto NO descarta al partner.** Es un paso más antes de
  encargar; confundirlo con una incompatibilidad dejaría fuera justo a aquéllos
  con los que aún no hay tarifa cerrada.
- **Un acuerdo antiguo, sin ninguno de estos campos, cubre todo a cualquier
  hora.** Nadie acordó una restricción que nadie escribió.

### Presupuestos

`connect_quotes`, con flujo `REQUESTED → QUOTED → ACCEPTED | REJECTED |
EXPIRED`. Tabla propia y no columnas en la asistencia porque se pide precio a
**varios** partners y hay que conservar los que no se aceptaron: es lo que
justifica la elección seis meses después. Un aceptado no vuelve atrás —
desaceptar dejaría un servicio en marcha sin precio.

La oferta entra por **`correlationId`**, no por nuestro id de presupuesto: el
partner no conoce nuestros ids, y dárselo sería regalarle una forma de escribir
en un presupuesto que no es suyo.

## 9. Enrutado

Tres pasos, **siempre en este orden**:

1. **Quién puede** — `acuerdos/dominio.ts`.
2. **Qué dice la central** — `enrutado/reglas.ts`. Las excepciones explícitas.
3. **Quién es mejor** — `enrutado/dominio.ts`. Ocho criterios ponderados.

Las reglas van **antes** de puntuar porque una exclusión no es un peso: no se
compensa siendo barato.

Decisiones del motor de puntuación:

- **Lo que no se sabe puntúa 0,6, no 0 ni 1.** Con 0 se hundiría cualquier
  partner nuevo y el sistema no lo probaría nunca; con 1 ganaría siempre justo
  por no tener historial.
- **El precio se juzga contra la media de los candidatos**, no contra una
  escala fija: 200 € es caro para una batería y barato para un rescate.
- **Llegar pronto pesa más que costar poco** en los pesos por defecto. Es una
  postura, no un descuido: hay alguien esperando en el arcén. Los pesos son
  configurables por central justo para poder opinar distinto.
- **Cada resultado se explica** con los dos criterios que más pesaron. «Lo dijo
  el algoritmo» no es una respuesta cuando preguntan por qué se mandó al
  segundo más caro.
- **El ajuste de una regla se suma después de puntuar y se declara en el
  motivo.** Meterlo en los pesos lo escondería.
- **Orden estable** (desempate por nombre): la misma consulta da siempre la
  misma respuesta, y eso es lo que permite reproducir una queja.

El motor de reglas es **deliberadamente sencillo**: cinco campos comparados por
igualdad o pertenencia, sin expresiones ni anidamiento. En cuanto se admiten,
alguien escribe una regla que nadie sabe leer seis meses después. Cuando cinco
campos se queden cortos, se amplía la lista.

**Por defecto el motor sugiere; una persona encarga.** El automático existe
pero se enciende con `cc_admin` y queda auditado: una central no debería
descubrir que sus reglas están mal porque una grúa fue a Teruel.

Cada decisión se guarda en `connect_routing_decisions` con sus candidatos, sus
pesos y las reglas que dispararon. Es la única forma de contestar «por qué se
mandó a éste» un mes después. **Si no se puede guardar, el enrutado sigue**:
perder la traza es malo, dejar a alguien tirado es peor.

Nada de esto se calcula en el frontend. Si se calculara, el panel enseñaría un
orden y la API aplicaría otro en cuanto uno de los dos cambiara.

## 10. Integraciones salientes: destinos y credenciales

Un **destino** (`external_destinations`) es una plataforma a la que se puede
subcontratar. Se distingue por `ownerSystem` (`assist` / `central`) y
`ownerTenantId`, así que los destinos de una central no se mezclan con los de
Assist ni con los de otra central.

**Las credenciales nunca se guardan en base de datos.** El destino guarda
únicamente el **nombre de la variable de entorno** donde vive el secreto
(`secretName`). En consecuencia:

- La API **rechaza** (422 `secret_not_allowed`) cualquier credencial que venga
  en el cuerpo del alta, incluida la pegada por error en el campo del nombre.
- `destinoParaApi` es lista blanca y expone el **nombre** de la variable, nunca
  su valor.
- `resolverSecreto` es la única función que ve el valor.
- `sanearError` limpia `Bearer`, `Basic`, claves `mkc_*`, credenciales en la
  URL y ecos de `Authorization` antes de guardar o registrar cualquier error.

Un destino tiene **seis estados de configuración**, y distinguirlos importa
porque llevan a sitios distintos: `NO_DESTINATIONS` (dar de alta uno) y
`MISCONFIGURED` (crear una variable en Render) confundidos hacen perder media
hora buscando donde no es. Los otros: `AUTH_ERROR`, `UNREACHABLE`,
`AVAILABLE`, `DISABLED`.

La **prueba de conexión** comprueba en este orden: variable de entorno →
endpoint → autenticación, usando siempre un endpoint de **lectura**.

### Capacidades y degradación elegante

`external_destinations.capabilities` declara qué sabe hacer cada plataforma
(`supports_status_updates`, `supports_documents`, `supports_live_tracking`,
`supports_quotes`, `supports_invoice_sync`, `supports_cancellation`,
`supports_eta`).

Si el destino no sabe hacer algo, **se deja de pedir y se dice en la pantalla lo
que no habrá**. Nunca se falsea —no se inventa una posición ni un ETA— y nunca
se rompe el envío por una capacidad que falta. Un destino sin capacidades
declaradas se trata como el mínimo común (recibe asistencias y comunica
estados), que es lo único que puede darse por supuesto de algo recién
conectado.

## 11. Idempotencia, reintentos y entrega

- **Entrada**: cabecera `Idempotency-Key` → `connect_assistances.idempotencyKey`
  con `UNIQUE (partnerId, idempotencyKey)`. Si Assist reenvía la misma
  asistencia, Central **no crea dos**.
- **Salida**: `external_dispatches` tiene `UNIQUE (sourceSystem,
  sourceTenantId, sourceAssistanceId, destinationId)`, más un índice parcial
  para el caso de `sourceTenantId` nulo.
- **Reintentos**: solo desde `PENDING`, `ERROR` o `SENDING`. Reintentar algo ya
  aceptado crearía un segundo expediente allí si fallara la idempotencia del
  otro lado: **dos cerrojos para el mismo error**.
- **El `correlationId` se conserva entre reintentos**: es lo que hace que el
  destino reconozca el segundo intento como el mismo servicio.
- **Webhooks entrantes**: firma HMAC en tiempo constante con ventana temporal,
  para que un aviso capturado no valga eternamente. Se contesta **200 aunque no
  se aplique**: el emisor reintenta ante cualquier no-2xx, y un aviso que aquí
  no significa nada no se arregla reintentándolo.
- **Webhooks salientes**: outbox transaccional
  (`connect_webhook_deliveries`), heredando el patrón que ya existía en
  `cash_event_outbox`. El estado terminal de fallo es `dead`, no `failed`.

## 12. Diario de asistencias (event log)

`assistance_events` es el registro **inmutable** de todo lo que le pasa a una
asistencia. La inmutabilidad se impone en la **base de datos**, no en el
servidor: un trigger calcula una huella SHA-256 y otro `BEFORE UPDATE OR
DELETE` lanza excepción. (RLS no serviría: el servidor se conecta con `pg` y un
solo usuario.)

Hay **21 tipos de evento de diario**, que son un vocabulario **distinto** de los
eventos de cable de §6. No es duplicación: los de cable son el contrato
externo, que hay que mantener estable; los de diario son internos y se amplían
cuando hace falta.

`registrarEvento` **nunca lanza** (devuelve booleano): que falle el diario no
puede tumbar una operación. `registrarEnTransaccion` **sí lanza**, porque ahí
se pidió expresamente atomicidad.

`transition()` (`server/connect/service.ts`) escribe en **una sola
transacción**: estado + historial + diario + encolado del webhook. Si se
partiera, quedarían asistencias avanzadas sin aviso al partner.

## 13. Bandeja de excepciones

No es un listado de asistencias. Un listado obliga a mirarlas una a una para
encontrar las tres que necesitan algo; aquí **cada línea es una cosa que se
puede resolver**, con lo que le pasa escrito al lado. Siete cajones:
`sin_aceptar`, `sla_vencido`, `error_integracion`, `documentacion_pendiente`,
`coste_desviado`, `webhook_fallido`, `facturacion_bloqueada`.

Lo operativo va antes que lo administrativo: una grúa sin coger tiene a alguien
esperando en la carretera. Y una bandeja vacía es una buena noticia: se dice
con palabras, no con una tabla en blanco.

Una desviación grande de coste **bloquea la facturación** hasta que alguien la
aprueba, y la aprobación queda con nombre y fecha.

## 14. Convenciones que hay que respetar

**Migraciones.** No hay herramienta de migraciones. El esquema se crea y se
amplía al **arrancar**, con `CREATE TABLE IF NOT EXISTS` y `ADD COLUMN IF NOT
EXISTS`, orquestado por `prepararEsquema(nombre, fn)` en `server/index.ts`.
Consecuencias que no son opcionales:

- Toda columna nueva **necesita un valor por defecto que deje válidos los
  registros antiguos**. Si el defecto cambia el significado de una fila vieja,
  el defecto está mal.
- Las migraciones tienen que ser **idempotentes**: se ejecutan en cada
  arranque.
- Un índice que puede fallar (por datos preexistentes) va con `.catch()` y un
  aviso, no tumbando el arranque.

**`tsconfig.server.json`.** Un módulo que no esté en `include` **no se
comprueba**. Ya pasó dos veces: se escribió código que no compilaba y, peor, una
función local tapó a una importada del mismo nombre y los eventos se escribieron
en la tabla equivocada en silencio. **Al crear un módulo nuevo bajo `server/`,
añádelo al `include` en el mismo commit.**

**Nombres.** El dominio se escribe en castellano (`acuerdos`, `enrutado`,
`excepciones`, `despacho`), las columnas en `camelCase` entrecomillado
(`"controlCenterId"`), y los valores de estado que cruzan el cable en inglés y
mayúsculas. No es capricho: el castellano es la lengua de quien usa esto, y el
inglés la del contrato con otros sistemas.

**Pruebas.** Las de dominio son puras y no tocan base de datos —así se prueban
casos concretos en vez de sembrar media base. Las de aislamiento van **por
HTTP contra PostgreSQL real**, porque el aislamiento vive en las consultas.
Se activan con `RUN_DB_TESTS=1` y `DATABASE_URL` apuntando a una base
**desechable**.

Una prueba que no falla cuando se rompe lo que dice proteger no protege nada:
al añadir una de seguridad, **comprueba que falla sin el arreglo**.

**Lint.** No está verde y nunca lo ha estado (~2 250 avisos, casi todos
`catch (e: any)`). No lo tomes como referencia de si algo está bien; sí revisa
que tu código no añada categorías nuevas de problema.

**Versiones.** Varias sesiones tocan el repositorio a la vez. Antes de cada
commit: `bash scripts/check-versions.sh`. Si marca `CONFLICTO`, se hace
`git merge origin/main` y se sube la versión **por encima** de la de `main`.

## 15. Recepciones: control de la recepción física, no del stock

`server/recepciones/` (tablas `rcp_*`, API `/api/recepciones`, panel en
`src/modules/recepciones/`). Controla el ciclo **pedido a proveedor → albarán
del proveedor (en tránsito) → recepción física → albarán recepcionado**. El
primer proveedor es Neumáticos Soledad; el modelo no sabe nada de él salvo su
fila en `rcp_proveedores`.

La decisión que gobierna el módulo: **no gestiona existencias.** No escribe
en `movimientos_stock`, no conoce el saldo de ningún artículo, no integra con
GENES. La entrada del albarán en el ERP la sigue haciendo una persona,
después, con el papel que sale de aquí. Hay una prueba de integración que
recorre el código del módulo y falla si aparece una referencia a una tabla
del almacén; no es decorativa: es lo que impide que «ya que estamos» meta una
entrada de stock por la puerta de atrás.

Decisiones fijadas con pruebas:

- **Tres cantidades, tres tablas.** `pedida` (`rcp_pedido_lineas`),
  `expedida` (`rcp_albaran_lineas`), `recibida` (`rcp_recepcion_lineas`).
  `pedida ≠ expedida` es pendiente de suministro, no incidencia;
  `expedida ≠ recibida` sí lo es. Los estados de pedido y albarán se
  **derivan** de las cantidades con funciones puras (`domain/estados.ts`) y
  se recalculan en la misma transacción que las cambia; nunca los fija una
  pantalla.
- **Expedir no es recibir.** Un albarán nace `EN_TRANSITO`; sólo
  `cerrarRecepcion()` con un usuario autenticado lo mueve de ahí. Usuario,
  fecha y hora los pone el servidor: el operario no escribe ninguno.
- **El cierre es una transacción con cerrojo.** `SELECT … FOR UPDATE` sobre
  el albarán; lo pendiente se recalcula dentro, con lo que hay en la base, no
  con lo que vio la pantalla. Dos operarios a la vez: uno crea, el otro 409.
  Además una `Idempotency-Key` generada al abrir la pantalla: el doble toque
  devuelve la misma recepción.
- **Una recepción cerrada no se edita.** Corregir es una `rcp_rectificaciones`
  numerada (`RECT-…`) con quién, cuándo, por qué y de qué cantidad a cuál.
  `rcp_eventos` es inmutable por trigger, como `thf_eventos`.
- **Dos ficheros, nunca uno encima de otro.** El PDF original del proveedor
  se guarda byte a byte por hash (`…_ORIGINAL.pdf`, un único por albarán, un
  segundo es 409). El recepcionado (`…_<REC-…>.pdf`) copia sus páginas con
  pdf-lib y añade la hoja del sello (pdfkit); una rectificación genera otro
  y conserva el anterior. Ambos con SHA-256 y verificación bajo demanda.
- **El mapeo de artículos nunca bloquea.** Sin artículo Mobilink, la línea
  dice «sin mapear» y se recepciona por la descripción del proveedor.
- **El documento se genera DESPUÉS del COMMIT.** Que falle el PDF no deshace
  una recepción hecha en el muelle: queda `documento_estado = ERROR` y se
  regenera desde la ficha.
- **Impresión:** no hay infraestructura silenciosa en el proyecto; el panel
  abre el PDF con la sesión en un iframe y lanza `window.print()`. Un agente
  por centro, si llega, colgará de aquí sin tocar el cierre.

**El correo del proveedor (fase 2).** Los avisos de pedido y de albarán de
Soledad entran solos por un buzón IMAP (`server/recepciones/buzon.ts`, molde
de `therefore/buzon.ts`: sólo lo no leído y posterior a la activación, lo que
falla se queda sin leer, lo que no es de un proveedor conocido se ignora). El
parser (`domain/correo/`) es puro y no se inventa nada: lo que no reconoce va
a `avisos`. La ingesta (`ingesta.ts`) crea pedidos y albaranes por las MISMAS
funciones que el alta manual, con `origen = 'CORREO'` y el Message-ID en
`external_message_id`. Decisiones fijadas con pruebas:

- **La idempotencia es el UNIQUE de `(empresa_id, message_id)` en
  `rcp_correos`**, y detrás los UNIQUE por número normalizado: el mismo pedido
  con dos Message-ID es `DUPLICADO` y queda enlazado al que ya existe.
- **El albarán que llega antes que el pedido no se inventa un pedido**: queda
  `PENDIENTE_REVISION` con el número que buscaba y se reprocesa solo cuando el
  pedido entra. Lo que el sistema no sabe decidir lo enseña, no lo adivina.
- **El buzón se lee sin escribir en él.** El buzón (`pedidos@comercialsea.com`,
  en cdmon) es dedicado, y aun así el módulo **no toca ninguna bandera**: el
  avance va en `rcp_config` (`buzon.progreso.<carpeta>`: hasta qué UID se miró,
  con el UIDVALIDITY de la carpeta). Con `\Seen` el progreso dependería de un
  estado que puede cambiar cualquiera que abra el webmail —un vistazo deja
  «leído» lo no procesado, y un «marcar como no leído» lo reprocesa entero—;
  el UID sólo lo mueve este módulo. Si el servidor renumera, la marca se
  descarta y se vuelve a mirar desde la activación, que es inofensivo porque
  el Message-ID reconoce lo ya procesado. Un correo que falla no deja avanzar
  la marca.
- **Los remitentes admitidos viven en la ficha del proveedor**
  (`rcp_proveedores.remitentes_correo`), no en el buzón: es el proveedor
  quien manda, y el mismo buzón puede recibir de varios. **Sin ninguno
  configurado el buzón automático no procesa nada**, y lo dice en la pasada:
  a un buzón dedicado también le llega publicidad, y guardarla sería meter en
  la base el cuerpo de correos que no son de nadie de aquí. El `.eml`
  importado a mano sí se acepta sin lista, porque lo trae una persona a
  propósito.
- **El PDF del albarán se guarda como ORIGINAL desde el adjunto o, si no,
  descargándolo del enlace del correo** (HTTP acotado en tiempo y tamaño, y
  sólo si lo que vuelve empieza por `%PDF-`). Si no se puede, el albarán se
  crea igual, lo dice, y el enlace queda para reintentarlo desde la ficha.
- **Sin cantidades en el correo de albarán se da por expedido todo lo
  pendiente** (configurable, `correo.asumir_expedicion_completa`): es lo que
  hace Soledad en la práctica, y el operario corrige en el muelle si no cuadra.

## 16. Self Storage: un dominio con clientes propios

`server/self-storage/` (tablas `self_storage_*`, API
`/api/self-storage/admin`, panel en `src/modules/self-storage/`). Alquiler de
trasteros: centros → zonas → trasteros, clientes, contratos, facturación con
Stripe, accesos físicos con Teltonika RUT241. Se construye por fases; la
arquitectura completa y las decisiones confirmadas están en
`docs/self-storage/ARQUITECTURA.md`.

La decisión que gobierna el módulo: **sus clientes son suyos.**
`self_storage_customers` no se relaciona con ninguna otra tabla de clientes de
Mobilink, y ninguna tabla de fuera apunta a las suyas. De la plataforma sólo
usa lo transversal: la empresa (`empresa_id`), la sesión de los empleados y su
rol en `app_usuario_modulos`. Si algún día hay que relacionar entidades de
módulos distintos, será con una tabla de enlaces opcional, nunca reutilizando
la del otro módulo. Dos pruebas lo vigilan: una recorre el código y otra mira
las FKs en la base.

Decisiones fijadas con pruebas:

- **El esquema vive en `supabase/migrations/self_storage/*.sql`** y el
  servidor aplica esos mismos ficheros al arrancar. Es una sola fuente, no
  un `.sql` gemelo que se desincroniza.
- **`empresa_id` en todas las tablas, con FKs compuestas.** Un contrato no
  puede unir un cliente de una empresa con un trastero de otra, ni una zona
  de un centro colarse en un trastero de otro, aunque el servidor se
  equivoque.
- **La doble contratación es imposible en la base**: un índice único parcial
  de reserva activa por trastero y otro de contrato vivo por trastero.
  Probado también con dos transacciones a la vez.
- **El estado del trastero lo mueve quien debe.** A mano sólo se pasa entre
  disponible, mantenimiento y bloqueado, y nunca con un contrato vivo o una
  reserva activa. «Reservado» y «Alquilado» los ponen las reservas y los
  contratos.
- **RLS como segunda barrera.** El servidor entra como propietario; por
  PostgREST, `anon` no ve nada y un cliente sólo lee lo suyo. Fuera de
  Supabase el RLS se activa sin políticas, y la prueba de RLS crea un
  `auth.uid()` equivalente para comprobarlo.
- **El SVG del plano se guarda saneado con lista blanca** y se pinta con
  `DOMParser`, nunca como HTML. La vista pública de un trastero también es
  lista blanca: se construye campo a campo, no quitando campos a la del
  panel.
- **Facturas propias, con instantánea.** Las de Stripe se reflejan como
  facturas nuestras, con nuestra numeración (serie y año por empresa, con
  `INSERT … ON CONFLICT DO UPDATE`). Una emitida no se borra ni se cambia: lo
  impide un trigger, y se anula con rectificativa.
- **Un pago lo confirma Stripe, no el navegador.** El webhook verifica la
  firma y es idempotente: `self_storage_stripe_events` con el evento
  bloqueado en la misma transacción que su efecto. Los eventos de otros
  módulos quedan `ignored`.
- **Bloqueos independientes por motivo.** Cobrar levanta sólo el de impago;
  seguridad y manual nunca se levantan solos. Una suscripción cancelada en
  Stripe no finaliza el contrato.
- **Portal del cliente** en `/trasteros/portal` y `/api/self-storage/portal`.
  Es otra guarda (`self_storage_customers.auth_user_id`), no la del panel.
  Detalle de la fase 2 en `docs/self-storage/ARQUITECTURA.md` §16.
- **Accesos físicos (fase 3): Mobilink decide, el dispositivo ejecuta.**
  Un único motor puro (`evaluateAccess`) para la app, la persona
  autorizada, el enlace temporal, la apertura administrativa y la lista de
  teléfonos del RUT241. El hardware va detrás de `AccessDeviceAdapter`
  (mock con simulador, RUT241 por HTTPS directo o VPN, RMS preparado). Las
  credenciales del equipo viven en una variable de entorno cuyo NOMBRE
  guarda el dispositivo. Registro de aperturas append-only, límite de
  frecuencia y sin «abierto» sin confirmación del equipo. Detalle en
  `docs/self-storage/ARQUITECTURA.md` §18.
- **Call Center (atención telefónica) dentro de Self Storage.** Gestiona la
  llamada y su ciclo de vida, la atienda una persona, una IA o las dos; no sabe
  de proveedores de telefonía ni de IA. Interruptor global por entorno
  (`SELF_STORAGE_CALL_CENTER_ENABLED`) y activación por empresa. Incidencias:
  `self_storage_incidents`, la única entidad de incidencias del módulo. Rol
  `call_center` con mínimo privilegio. El superadministrador elige empresa
  (`X-SS-Empresa`, validada en el servidor). Detalle en `docs/CALL_CENTER.md`.
- **Asistente IA, capa opcional sobre el Call Center.** El dominio depende de
  `AIProvider` (OpenAI delega en `core/openaiService.ts`, la capa única; hay
  un simulado sin coste); voz y telefonía, interfaces con simulados. Datos
  dinámicos sólo por herramientas de Mobilink (READ_ONLY / WRITE_SAFE
  activables / SENSITIVE bloqueadas), registradas y saneadas. Interruptor
  global `SELF_STORAGE_AI_ASSISTANT_ENABLED` y activación por empresa.
  Detalle en `docs/AI_ASSISTANT.md`.

## 17. Mobilink Driver: el conductor rellena, la central decide

`server/driver/` (tablas `driver_*`), portal público en `/conductor`
(`src/pages/DriverPortalPage.tsx`) y bloque «Datos del conductor» en las dos
fichas (`src/components/driver/DatosConductor.tsx`). Detalle completo en
`docs/mobilink-driver.md`.

Módulo **transversal**: trabaja con Assist (`roadside_assistances`) y con
Central Pro (`connect_assistances`) por adaptadores (`driver/adaptadores.ts`,
mismo patrón que `dispatch/fuentes.ts`), sin unificar tablas ni máquinas de
estado. La solicitud apunta al expediente con (`sistema`, `expedienteId`) y
copia el tenant —taller o centro de control— del propio expediente.

Reglas que vigilan las pruebas (`driver/aislamiento.http.integration.test.ts`):

- **Credencial propia.** No se reutiliza el `trackingToken`: el enlace lleva un
  token de 256 bits que va en el fragmento (`#`) y en la cabecera
  `x-driver-token`; en la base solo su SHA-256. Caduca, se revoca, y
  «reenviar» lo cambia.
- **Ámbito desde la sesión.** Assist: taller de `assist_panel_users`; Central:
  `controlCenterId` del usuario Connect. El ámbito va en el WHERE del adaptador
  y, además, en el de la solicitud. Fuera de ámbito es 404.
- **El público no ve el expediente.** Solo los campos pedidos, la referencia,
  quién firma y las matrículas a confirmar. Nunca costes, notas ni cliente.
- **Nada se pisa solo.** Lo que manda el conductor se guarda aparte; la central
  decide campo a campo. Una discrepancia exige decisión explícita, y si el
  expediente cambió mientras se revisaba, 409.
- **Apagado por defecto.** Sin `DRIVER_ACTIVO=1` no se monta ninguna ruta ni
  se crean las tablas; sin `VITE_DRIVER_ACTIVO=1` el panel no pinta nada ni hace
  peticiones. Encendido, cada taller (`DRIVER_ASSIST_TALLERES`) y cada central
  (`settings.mobilinkDriver.activo`) se activa aparte.
- **Envío simulado por defecto** (`DRIVER_ENVIO_REAL=1` y, además, el canal:
  `DRIVER_CANAL_SMS` / `DRIVER_CANAL_WHATSAPP`). No usa la sesión global de
  captura de WhatsApp.
- **Fotos privadas y sin EXIF**: se reprocesan con `sharp` y se sirven por el
  servidor con la guarda del operador.
