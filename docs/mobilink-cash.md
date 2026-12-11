# Mobilink Cash — mapa técnico y decisiones

Módulo de caja física: cobros, pagos, denominaciones, cambio, arqueo y cierre.
Se integra opcionalmente con una ERP externa; **sin ERP el módulo es
completamente funcional**.

## 1. Lo que ya había en Mobilink (y que se reutiliza)

El análisis previo a programar. Nada de esto se ha reinventado.

| Pieza | Dónde está | Cómo se usa en Cash |
|---|---|---|
| Stack web | React 18 + TS + Vite 5 + Tailwind 4 + react-router 7 + lucide | Igual, sin librerías nuevas |
| Backend | Express 5 (`server/index.ts`) + `pg` Pool (`server/db.ts`) | Router propio montado en `/api/cash` |
| Esquema | SQL crudo idempotente (`initDb()`) + `supabase/migrations/*.sql` | `server/cash/schema.ts` + `supabase/migrations/cash_fase1.sql` |
| Autenticación | `server/core/auth.ts` → `authenticate` (Bearer Supabase) | Mismo middleware, sin sistema de usuarios nuevo |
| Licencias | `app_licencias` + `requireModule("modulo")` | Se añade el módulo `cash` al CHECK |
| Permisos | `app_usuario_modulos (modulo, rol, pantallas)` | Rol + pantallas de Cash, mismo mecanismo |
| Auditoría | `app_auditoria` + `registrarAuditoria()` | Toda operación sensible de caja |
| Front sesión | `src/modules/sessionHeaders.ts` | `Authorization: Bearer` en cada fetch |
| Dominio puro + tests | `server/connect/pricing/*` (money.ts, engine.ts, vitest) | Mismo patrón para el motor de caja |
| Conectores externos | `server/integration-hub/` (`Connector`, `ConnectorRegistry`, `integration_operations` con `retry_count`) | Mismo contrato para `ICashErpConnector` |
| Numeración | `nextDocumentNumber()` sobre `integration_document_counters` | `MC-C-YYYY-NNNNNN` / `MC-P-YYYY-NNNNNN` |
| Lenguaje visual | `src/modules/administracion/components/ui.tsx` (slate-900/800, acento sky) | Se reutilizan `Card`, `Modal`, `TableWrap`, `Pill`, `inputCls`… |

Decisión de arquitectura clave: **el backend de Cash va en Node/Express con
`pg`**, no en funciones RPC de Postgres como TyreControl. Motivo: las
credenciales de la ERP no pueden vivir en el navegador (§46), el motor de
cambio tiene que ser testeable con vitest como `pricing/`, y el worker de
outbox necesita proceso Node. Las transacciones y los bloqueos siguen siendo
de Postgres (`BEGIN` / `SELECT … FOR UPDATE`).

## 2. Dinero

`server/cash/domain/money.ts`. Dinero = **entero de céntimos** (`Centimos`),
nunca `float`. `pricing/money.ts` usa `bigint` escalado a diezmilésimas porque
allí hay precios por km y porcentajes; en caja no existe nada por debajo del
céntimo (no hay moneda de menos de 1 c), así que el entero de céntimos es
exacto y hace el algoritmo de cambio directamente indexable.

## 3. Modelo de datos (tablas `cash_*`)

```
cash_denominations        catálogo (valor en céntimos, tipo billete/moneda, cartucho)
cash_registers            cajas físicas (centro + nombre)
cash_sessions             jornada: DRAFT|OPEN|PENDING_CLOSE|CLOSED|REOPENED|CANCELLED
cash_operations           operación normalizada (COLLECTION|PAYMENT|MANUAL_IN|…)
                          source = MANUAL|ERP|API|IMPORT|POS|OTHER
                          erp_sync_status = NOT_APPLICABLE|PENDING|SYNCING|SYNCED|ERROR|…
cash_operation_payments   formas de pago por operación (soporta mixtos)
cash_denomination_movements  libro mayor inmutable de piezas (IN/OUT + reason)
cash_counts               arqueo: cabecera
cash_count_lines          arqueo: piezas contadas por denominación
cash_external_documents   caché local de documentos ERP (externalSystem+externalId únicos)
cash_erp_configs          integración por empresa/centro (sin secretos en claro)
cash_erp_outbox           eventos pendientes de enviar a la ERP (patrón outbox)
```

Lo que se ha ido añadiendo después, por bloques (§7 bis y siguientes):

```
cash_payment_methods      formas de cobro por empresa (§7 bis)
cash_payment_rules        reglas por forma de cobro (comercio, recargo…)
cash_sections             secciones de negocio: taller, gasolinera… (§7 septies)
cash_change_orders        pedidos de cambio al banco     ┐
cash_change_order_lines   sus líneas                     │ tesorería
cash_advances             entregas de dinero a personas  ┘ (§7 ter)
cash_float_topups         reposiciones: del montón pendiente al cajón
cash_operation_documents  justificantes; operation_id NULL = de la jornada (§7 quater)
cash_invoice_scans        rastro de cada escaneo; operation_id NULL si no hubo cobro
cash_bank_deposits        ingresos bancarios             ┐
cash_bank_deposit_sessions  qué cierres van en cada uno  │ (§7 quinquies)
cash_deposit_swaps        canjes de moneda contra el montón
cash_deposit_swap_sessions  ídem, por cierre             ┘
cash_banks / cash_bank_accounts  catálogo de bancos y cuentas
cash_expense_concepts     catálogo de conceptos de gasto ┐ (§7 novies)
cash_expense_targets      destinos: personas y centros   ┘
cash_autoscan_devices     PCs con agente                 ┐
cash_autoscan_activation_codes  altas de un solo uso     │ (§7 undecies)
cash_autoscan_inbox       lo escaneado, pendiente        ┘
cash_transfers / cash_transfer_lines  traslados de dinero entre cajas
cash_duplicate_overrides  pagos repetidos aceptados a propósito
cash_event_outbox         eventos de dominio hacia MC Central
cash_reauth               reautenticación para acciones sensibles
cash_settings             ajustes por empresa
cash_document_counters    numeración por serie y año
cash_erp_logs             traza de las llamadas a la ERP
```

El **stock teórico se reconstruye siempre** sumando
`cash_denomination_movements` de la jornada. Es la única fuente de verdad; no
hay saldo acumulado que se pueda desincronizar.

## 4. Motor de dominio (`server/cash/domain/`, sin dependencias de BD ni UI)

- `money.ts` — céntimos, formateo, parseo.
- `denominations.ts` — catálogo y cartuchos.
- `inventory.ts` — inventario por denominación: sumar, restar, validar, total.
- `change.ts` — cambio con **stock limitado**: programación dinámica exacta,
  minimiza piezas, `NO_SOLUTION` explícito cuando no hay combinación.
- `operations.ts` — invariantes de la operación (recibido − cambio = cobrado,
  mixtos, parciales). En un pago el cuadre es el mismo del revés, y por eso
  admite **vuelta**: pagar 19,50 € con un billete de 20 € y recibir 0,50 € son
  dos movimientos —sale el billete, entra la moneda— y el pago es la
  diferencia. Registrarlo como "salen 19,50 €" sería mentir sobre las piezas.
- `arqueo.ts` — teórico vs contado por denominación, doble cuadre, reparto
  cambio final / ingreso bancario.
- Cambio de moneda en mostrador (`EXCHANGE`, serie `MC-DC-…`): entra dinero y
  sale el mismo importe en otras piezas, en los dos sentidos — un billete por
  monedas o monedas por un billete. Es el único tipo con efectivo neto CERO, y
  el cambio sale del cajón, no de lo que el cliente acaba de dar: se valida
  contra el stock sin sumar lo recibido. Pantalla propia («Dar cambio»), con la
  propuesta del motor excluyendo las denominaciones que entran.
- `cartridges.ts` — cartuchos de monedas. Un tubo **se abre y no se vuelve a
  cerrar**. La regla que manda es **dar siempre las piezas de mayor valor**: si
  la moneda que toca está encartuchada, el tubo se abre. El precinto solo se
  respeta DENTRO de cada denominación — si de esa misma moneda hay sueltas
  suficientes, se gastan las sueltas. Lo que no se hace es esquivar la apertura
  a base de piezas más pequeñas: devolver 19,50 € con nueve monedas de 0,50 €
  teniendo un tubo de 2 € deja la caja sin calderilla, que es justo lo que hay
  que conservar. El stock distingue sueltas de encartuchadas y abrir un tubo
  deja su propio par de asientos (`CARTRIDGE_OPENED`).

  Desde la versión 1.8.8 hay un **tercer formato: la bolsa**, que es el precinto
  grande con el que el banco sirve las monedas a granel (500 monedas de 1 €, por
  ejemplo). Funciona igual que el cartucho: se cuenta aparte, viaja aparte y el
  motor la puede abrir sola cuando hace falta, con su propio par de asientos
  (`BAG_OPENED`). Dentro de una denominación el orden es **sueltas → bolsas →
  cartuchos**, siempre, sin mirar tamaños: la bolsa es lo que llega del banco y
  se deshace nada más abrirla, y el cartucho es lo que se guarda ordenado para
  el cajón. Cuántas monedas trae una bolsa se configura por denominación
  (`piezas_por_bolsa`), porque cada banco sirve el suyo, y **puede ser menos que
  un cartucho** — hubo una validación que lo prohibía y rechazaba la
  configuración real de un taller con bolsas de veinte y cartuchos de cincuenta.

  Un asiento es de un solo formato: la restricción `cash_mov_un_formato` impide
  que una fila lleve `cartuchos > 0` y `bolsas > 0` a la vez, porque entonces no
  se sabría qué precinto se rompió al abrirla.

  Los tubos **entran y salen precintados** —la aportación de cambio del banco
  llega en tubos y se le devuelve igual— y solo se abren cuando un cobro o un
  pago necesita monedas sueltas que no hay. Sacar un tubo cerrado no es abrirlo:
  se comprueba que existe, y no se rompe nada.

  **Abrir a mano.** En «Stock de caja», cada moneda con cartuchos o bolsas
  cerrados tiene un botón «Abrir cartucho» / «Abrir bolsa»
  (`POST /sessions/:id/open-container`, `servicio.abrirEnvaseAMano`). Deja el
  mismo asiento que la apertura automática (`CARTRIDGE_OPENED` / `BAG_OPENED`:
  sale el envase, entran sus monedas sueltas) colgado de una operación
  `ADJUSTMENT` de neto cero con concepto «Cartucho abierto a mano» o «Bolsa
  abierta a mano», con su número y su auditoría. **No se puede anular**: un
  envase roto no se vuelve a cerrar. Si se abrió por error y sigue entero, el
  arqueo del cierre lo vuelve a precintar (`conciliarFormato`).

## 5. Integración ERP

`server/cash/erp/`: interfaz `ICashErpConnector` (`getReceivables`,
`getPayables`, `registerCollection`, `registerPayment`, `cancel*`,
`healthCheck`) + `MockCashErpConnector` para desarrollo y tests. El dominio
**no conoce ninguna ERP**: recibe siempre una `CashOperation` normalizada,
venga de un documento externo o de una alta manual.

Fiabilidad: el evento de sincronización se escribe en `cash_erp_outbox`
**dentro de la misma transacción** que la operación y sus movimientos. Un
worker lo envía después con reintentos e `idempotencyKey =` número de
operación. Una ERP caída nunca revierte un movimiento físico que ya ocurrió.

## 6. Frontend (`src/modules/cash/`)

Rutas `/cash/*`, layout propio con la misma topbar+sidebar que Administración.
Pantallas: Jornada actual · Cobros · Pagos · Movimientos · Stock de caja ·
Arqueo · Cierre · Histórico · Informes · Ingresos bancarios · Cambio del banco ·
Dar cambio · Entregas · Gasto (por concepto y por proveedor) · Integración ERP · Configuración.

Componente central reutilizable: `DenominationGrid`, la rejilla de −/+ por
denominación pensada para tablet, que se usa igual en cobro, pago, movimiento,
arqueo y cierre.

Lo común (`Card`, `Modal`, `TableWrap`, `Pill`, `inputCls`…) se **reexporta**
de `administracion/components/ui.tsx` en vez de copiarse; en
`cash/components/ui.tsx` solo vive lo que no existía (botones de 56 px para el
mostrador, distintivos de origen ERP/manual y de estado de sincronización).

## 7. Permisos

`server/cash/permissions.ts` traduce el rol de `app_usuario_modulos` (módulo
`cash`) a permisos finos. No hay tabla de permisos nueva: sería un mecanismo
paralelo que mantener.

| Rol | Puede |
|---|---|
| `consulta` | ver |
| `cajero` | cobrar, pagar, mover efectivo, arquear, adjuntar justificantes |
| `responsable` | además abrir/cerrar/reabrir, ajustar, anular, reintentar ERP, dar de alta cajas, pedir cambio al banco y entregar dinero |
| `admin` | además configurar la integración |
| superadministrador | además el catálogo de denominaciones, que es de toda la instalación |

Las liquidaciones de gastos de trabajadores (§7 quaterdecies) tienen sus cuatro
permisos: `cash.expense_claim.view` (consulta en adelante),
`.create` (cajero: prepararlas y presentarlas), `.approve` y `.pay`
(responsable). Pagar es de responsable porque es un pago manual, y el cajero
tampoco tiene `cash.payment.create_manual`.

`cash.configure` (cajas) y `cash.denominations.configure` (catálogo) van
separados **porque su alcance es distinto**: las cajas son de la empresa, pero
`cash_denominations` no tiene columna de empresa — es el catálogo de toda la
instalación. Si un responsable pudiera desactivar la moneda de 1 c, se la
estaría desactivando también a las demás empresas. La pantalla lo advierte. Por eso
`cash.denominations.configure` solo lo tiene el **superadministrador**: al
admin de una empresa se le quita en `cargarPermisosCaja`, y lo ve en solo
lectura.

Los cobros y pagos distinguen permiso ERP de permiso manual
(`cash.collection.create` vs `cash.collection.create_manual`), que era lo que
pedía el encargo: se puede dejar cobrar facturas de la ERP a quien no debe
poder inventarse un cobro.

### Ámbito: de quién es cada cosa

Además del rol, cada usuario tiene un **ámbito**: su empresa y, si
`app_usuario_modulos.centro_id` lo limita, un taller. Todo lo que se pide por
número en la URL —`/registers/:id`, `/sessions/:id`, `/bank-deposits/:id`,
`/operations/:id`, `/documents/:id`, `/change-orders/:id`, `/advances/:id`,
`/bank-deposits/swap/:id`, `/autoscan/inbox/:id`, `/autoscan/devices/:id`—
pasa por una puerta (`PUERTAS` en `server/cash/router.ts`) **antes** de llegar
a su ruta. La puerta busca de qué caja (o, en AutoScan, de qué taller) es y
llama a `exigirAcceso` (`server/cash/hierarchy.ts`):

- De otra empresa: **404 «no existe»**, no 403. Los números son correlativos y
  un 403 confirmaría que el que se está probando existe.
- De otro taller, si el usuario está limitado a uno: **403
  `CAJA_FUERA_DE_AMBITO`**.

Está delante de todas y no repetida en cada ruta para que una ruta nueva quede
protegida sin acordarse de nada. Se puso al auditar las rutas: seis lecturas
de jornada (detalle, movimientos, stock, cambio, propuesta de cierre y jornada
abierta de una caja) no comprobaban ni la empresa. Los ids que llegan en el
cuerpo (`registerId` de ingresos, canjes y reposiciones; `operationId` de
AutoScan y del escáner de facturas) se comprueban en su ruta con la misma
función. Las altas y cambios de caja se quedan en el taller del usuario: no se
puede mover la caja de otro taller al suyo. Y el dinero de un pedido de cambio
o de una entrega vuelve a **su** caja (`OTRA_CAJA` si se intenta cerrar desde
la jornada de otra).

Prueba: `server/cash/ambito.http.integration.test.ts`, por Express y con
usuarios de otra empresa y de otro taller.

### Usuarios y cajas: el taller y las cajas de cada uno

Configuración → **Usuarios y cajas** (permiso `cash.access.manage`, solo
admin) fija, por usuario, su **taller** (`app_usuario_modulos.centro_id`) y,
dentro de él, sus **cajas** (`cash_usuario_cajas`). Servidor en
`server/cash/asignaciones.ts`, rutas `GET /api/cash/access`,
`PUT /api/cash/access/users/:userId` y `PUT /api/cash/access/enforce`.

| Rol | Qué cajas ve y toca |
|---|---|
| Superadmin | Todas |
| Admin, responsable | Todas las de su taller (o de la empresa, sin taller) |
| Cajero, consulta | Solo las asignadas, que tienen que ser de su taller |

- **Un taller por usuario.** Las cajas asignadas tienen que ser de ese taller
  (`CAJA_DE_OTRO_TALLER`). Para que alguien cubra dos talleres, se le deja sin
  taller y con las cajas de los dos.
- **El límite por caja va detrás de un interruptor por empresa**
  (`exigir_asignacion_caja` en `cash_settings`), apagado al desplegar. Con el
  interruptor apagado, todo el mundo ve las cajas de su taller, como antes.
  Encenderlo con cajeros o consulta sin ninguna caja se para
  (`USUARIOS_SIN_CAJA`) salvo que se fuerce: si no, el lunes nadie podría
  abrir su caja.
- **Con el interruptor encendido**, la caja no asignada responde 403
  `CAJA_NO_ASIGNADA`, en la puerta y en el servicio. Las listas se recortan a
  las cajas asignadas: selector de caja, posición global (y su PDF y Excel),
  histórico y traslados. Quien no tiene ninguna ve «No tienes ninguna caja
  asignada».
- **Un admin limitado a un taller** solo gestiona a la gente de su taller y
  dentro de él. El interruptor, que es de toda la empresa, lo cambia un admin
  sin taller.
- **Sin caché:** quitarle una caja a alguien surte efecto en su siguiente
  petición. Cada cambio de asignación queda en la auditoría
  (`cash.access.assigned`), dentro de la misma transacción.

**Quién entra en Configuración.** En la misma pantalla, la columna
«Configuración»: el admin entra siempre (si se le pudiera quitar, nadie podría
devolvérselo), cajero y consulta nunca, y cada **responsable** según su
interruptor. Viene encendido —se guarda la excepción, en
`cash_usuario_sin_configuracion`— para que al desplegar nadie pierda nada.
Apagado, el servidor le retira `cash.configure`: el menú no enseña
Configuración y sus rutas responden 403. Reclasificar la sección de un cobro
en Jornada actual tiene su propio permiso (`cash.operation.reclassify`) y lo
conserva. Ruta `PUT /api/cash/access/users/:userId/configuration`.

Las casillas de «pantallas» de Cash en Administración → Usuarios se quitaron:
no se aplicaban en ningún sitio.

## 7 bis. Formas de cobro

`cash_payment_methods`, por empresa. Cada fila activa es un botón en Cobros y
en Pagos, por su `orden`; si tiene `imagen_url` el botón enseña la imagen y si
no, el nombre.

`codigo` es lo que se guarda en `cash_operation_payments.forma_pago` desde el
primer día, así que **la baja es lógica**: un cobro por AMEX de hace un año
sigue diciendo AMEX aunque hoy ya no se acepte. El código no se puede cambiar
—es la clave del histórico— pero el nombre sí, y ese cambio arrastra a las
pantallas a propósito.

Dos reglas que el backend impone dentro de la transacción, no en la pantalla:

- **El efectivo no se da de baja ni se duplica.** Un índice único parcial
  (`WHERE afecta_efectivo`) impide que haya dos formas que muevan el cajón: con
  dos, el desglose por denominación de cada operación dejaría de ser
  interpretable. Y sin ninguna no habría arqueo ni cierre que hacer.
- **Una forma dada de baja no admite cobros nuevos**, ni aunque la pantalla la
  tuviera pintada de antes. Es la misma razón por la que el stock se relee con
  la jornada bloqueada.

`pide_referencia` obliga a introducirla al cobrar. Viene activada en todo lo
que no es efectivo, porque es lo que luego permite cuadrar con el banco.

`en_cobros` y `en_pagos` deciden en qué pantalla sale cada botón, porque **no
son la misma lista**: se cobra por tarjeta, Bizum o transferencia, pero a un
proveedor se le paga del cajón. De salida solo el efectivo aparece en pagos, y
el resto se marca desde Configuración el día que haga falta. El efectivo no se
puede quitar de ninguna de las dos: es el único que mueve el cajón. Se valida
en la transacción, como todo lo demás del catálogo.

Esto obligó a **abrir `FormaPago` en el dominio**: era una unión cerrada y
`afectaAlEfectivo()` comparaba con el literal `"CASH"`. Ahora es un código y las
funciones del motor reciben el conjunto de códigos que son efectivo. El motor
sigue sin saber nada de base de datos: quien consulta el catálogo es el
servicio y se lo pasa hecho.

La imagen del botón se sube a Supabase Storage y de ella se guarda la URL, igual
que el avatar de técnicos. En disco local no: el contenedor de Render es
efímero y la imagen se perdería en el siguiente despliegue.

Lo que se guarda no es el fichero que sube el usuario, sino una miniatura de
160 px de alto que hace `server/cash/images.ts` con `sharp`. El botón la pinta
a 32 px, así que guardar una foto de móvil de 4000 px solo serviría para que la
pantalla de cobros tarde en cargar. El usuario sube lo que tenga a mano y no
tiene que saber nada de píxeles.

Los errores de multer —el fichero pasa del límite, el campo no es el esperado—
se disparan **antes** que el manejador `ruta()`, así que sin envolverlos acaban
en el 500 genérico de `server/index.ts` ("Error interno del servidor"), que no
dice nada. `subida()` los traduce a un 400 con un mensaje que se entiende. Si
aparece otra ruta con `multer` en este módulo, tiene que pasar por ahí.

## 7 ter. Tesorería: cambio del banco y entregas de dinero

Dos documentos para el mismo problema: **dinero que sale hoy de la caja y
vuelve más tarde**. Ese hueco era lo que el módulo no sabía representar, y es
lo que hace que un arqueo descuadre 200 € sin que nadie recuerde por qué.

`cash_change_orders` — se va al banco con billetes y se vuelve con calderilla.
`cash_advances` — se le dan 50 € a alguien para que compre algo.

Tres decisiones sostienen lo demás:

- **Los asientos se hacen cuando el dinero se mueve**, no cuando se planea. Al
  crear el pedido salen los billetes; al recibirlo entra la calderilla. En
  medio, el stock teórico ya no cuenta ese dinero, así que el arqueo de la
  tarde cuadra sin trucos, y las pantallas de jornada y cierre dicen cuánto hay
  fuera y de quién.
- **Cruzan jornadas.** El banco no contesta el mismo día y el empleado vuelve
  en el turno siguiente. Cada asiento pertenece a la jornada en la que ocurrió.
  Era el encargo: que un billete de 50 € no desaparezca en un cambio de turno.
- **La liquidación de una entrega registra el pago REAL y no vuelve a mover
  piezas.** Si se entregan 50 €, la factura es de 40 € y devuelve 10 €, en el
  listado hay un pago de 40 € y en el libro mayor dos asientos: sale un billete
  de 50 y entra uno de 10. Volver a asentar las piezas del pago sacaría 90 € de
  una caja de la que solo salieron 50. Es la única excepción a "todo efectivo
  lleva su detalle de piezas" (`liquidaEntregaId` en el dominio), y no la
  rompe: las piezas existen y están asentadas, solo que en la entrega.

Si las cuentas no cuadran —factura de 40 € y solo devuelve 8— no se bloquea: el
dinero ya no está y negarse a registrarlo solo esconde el problema. Se exige un
motivo y queda auditado con el nombre de quien lo tenía. Lo mismo con el banco
cuando da algo distinto de lo pedido.

### Qué pedirle al banco

`domain/restock.ts`, y **sin ningún modelo de lenguaje**, a propósito: el libro
mayor registra cada moneda que ha salido al dar cambio, así que el consumo es
un dato y no una estimación. Una fórmula da siempre la misma respuesta, se
prueba y se audita; un modelo daría respuestas distintas para el mismo caso, y
en dinero eso es un defecto.

Consumo medio diario por denominación de las últimas jornadas → objetivo por
días de colchón → resta de lo que hay → redondeo a cartucho (al banco las
monedas se piden en tubos) → ajuste al importe que se cambia, priorizando lo
que antes se va a agotar. Cada línea sale con su porqué —"gastas unas 40
monedas de 1 € al día y te quedan 20"— porque una propuesta que no se entiende
no se corrige: se ignora.

Los billetes que salen a pagar el pedido se componen con los **más grandes**
que haya, que es lo contrario de dar un cambio: son justo los que sobran.

### El banco no sirve bolsas

El banco da **cartuchos y piezas sueltas**, nada más. La pantalla de cambio ya
no tiene casilla de bolsas, y `tesoreria.exigirSinBolsas` rechaza con
`ENTRADA_NO_VALIDA` cualquier pedido o recepción que traiga una, venga de
donde venga. Las bolsas siguen existiendo en la caja para lo demás (traspasos,
aperturas). Los pedidos antiguos que llevaban bolsa se ven igual que antes en
su informe.

### La hoja para el banco

Un PDF que genera el servidor (`server/cash/hojaCambio.ts`) con la ropa del
informe de cierre: banda azul con el logotipo, títulos de sección en gris,
fotos del catálogo y el total en su recuadro. Antes era la pantalla impresa
con `window.print()`, y salía el menú con los botones.

- **Cabecera:** «Petición de cambio al banco», taller · caja · fecha, y una fila
  con el número de pedido, la empresa, su CIF y quién lo pide.
- **Entregamos al banco:** los billetes que salen de la caja, en rejilla.
- **El banco nos da:** TODAS las piezas activas hasta el billete de 50 €, las
  no pedidas a cero y en gris. Columnas pieza · cartuchos («1 de 25»; raya en
  los billetes) · sueltas · piezas · importe. Las cuentas están en
  `domain/hojaCambio.ts`, aparte y con sus pruebas.
- **Firmas:** entregado por (taller), recibido por (banco) y el sello.

Dos rutas: `GET /change-orders/:id/sheet.pdf` para un pedido ya confirmado, y
`POST /sessions/:id/change-sheet.pdf` para imprimirla **antes** de sacar el
dinero, con lo que hay en pantalla en el cuerpo (no guarda nada).

## 7 quater. Justificantes e informe de cierre

El escáner del mostrador saca un PDF y ese PDF se cuelga del cobro o del pago
(`cash_operation_documents`). Al cerrar, un solo fichero reúne el papeleo del
día: portada con el cierre y el arqueo, listado de operaciones, y **los
escaneados detrás**.

**El cierre de Genes.** Cada jornada puede llevar el PDF del cierre de caja
que saca Genes: un documento de jornada (`operation_id` NULL) con
`clase = 'CIERRE_ERP'` (`supabase/migrations/cash_cierre_genes.sql`, también al
arrancar). Se adjunta desde el Histórico, columna «Cierre Genes»
(`POST /sessions/:id/erp-close`, solo PDF), **con la jornada cerrada**: Genes
cierra después que nosotros y solo cuelga un papel. Uno vivo por jornada
(índice único): subir otro anula el anterior con el motivo «Sustituido por otro
cierre de Genes». No sale entre los justificantes: en el informe completo va
entero **detrás del arqueo** (`intercalarCierreErp`), y si falta, en su sitio
sale una página «Falta el cierre de Genes de este día». La hoja que se imprime
sola al cerrar (`?justificantes=0`) no cambia.

**Las anulaciones en el cierre.** Anular una operación la deja en `REVERSED` y
asienta una reversión del mismo tipo, `CONFIRMED`, con el importe en positivo
y `reversa_de_id`. Los totales de la jornada (`resumenJornada`: cobros, por
forma de pago, por sección) y el cotejo con el ERP cuentan solo lo **vivo**:
ni la anulada ni su reversión. Antes la reversión se contaba como un cobro más
y un cobro anulado seguía saliendo en el cierre. Lo anulado sale en su propia
sección del informe, **«Anulaciones»**: número, reversión, importe, cliente y
motivo.

- **El fichero no va en la base de datos**: vive en un bucket de Supabase
  Storage y aquí solo queda la ruta. La URL tampoco se guarda: se firma al
  pedirla y caduca a los 15 minutos.
- **El bucket es privado**, a diferencia del que el proyecto usa para avatares
  y logotipos. Un logo puede verlo cualquiera; estas son las facturas de los
  clientes. Con un bucket público, una URL reenviada abriría la facturación del
  día a quien la reciba, sin sesión y para siempre. El bucket se crea solo la
  primera vez que se adjunta algo.
- **El documento se sube DESPUÉS de registrar la operación**, en otra petición.
  Si el almacenamiento falla, el dinero ya está contado y solo queda volver a
  adjuntar. Al revés —subir dentro de la transacción— un fallo de red dejaría
  sin registrar un cobro que ya ha ocurrido, y eso sí se paga dos veces.
- **No se borra: se anula**, con motivo y auditoría. Deja de salir en el
  informe pero consta que existió. Retirar es permiso de responsable, adjuntar
  lo tiene el cajero: quitar la factura que respalda una salida de caja no debe
  poder hacerlo quien la registró.

El informe usa **dos herramientas**: pdfkit para la portada y los listados, que
es lo que ya usa el proyecto en los partes de taller; y **pdf-lib** para el
montaje, porque pdfkit sabe dibujar pero no sabe incrustar las páginas de otro
PDF, y los justificantes vienen del escáner en PDF. Es la única dependencia
nueva del módulo y entra por eso.

Un justificante ilegible o que ya no esté **no rompe el informe**: sale una
página diciéndolo, con su número de operación. Un cierre sin informe por una
factura corrupta sería peor que un informe con un hueco señalado.


**Los tickets van juntos en A4, al final.** Las facturas y todo lo que no es un
ticket siguen como siempre, enteros y en su orden. Los tickets van detrás, en
hojas A4 agrupadas:
- En la liquidación, por concepto (dietas, peajes…).
- En el cierre, por concepto de gasto o por tipo de operación (cobros, pagos,
  abonos).
- En el ingreso, los comprobantes del banco.

Van a tamaño real, reduciendo hasta el 80 % solo si con eso sobra una hoja, en
orden de lectura y con un rótulo encima (número, día e importe) que no tapa el
escaneo. Cada hoja lleva cabecera con el grupo, cuántos tickets son y su suma.
Para que quepan se recorta el blanco que deja el escáner (`recorteTicket.ts`,
con `mupdf`); el reparto es dominio puro (`domain/mosaico.ts`). Con los tickets
reales de una semana caben 4 dietas o 6 peajes por hoja.

Hay tres salvaguardas:
- Una página girada, una que no se deja leer o una foto van como antes.
- Un recorte que se come más del 40 % de un ticket no se aplica. Pasó con un
  peaje desvaído, que se quedaba en el código de barras.
- El fichero guardado no se toca.

Diseño en `docs/PROMPT_tickets_en_a4.md`.

**Al cerrar, la hoja del cierre se imprime sola.** Sin los justificantes, que
ya están en papel en el cajón (`/sessions/:id/report.pdf?justificantes=0`); el
informe completo sigue en su botón. Se carga en un iframe invisible y sale el
diálogo de impresión del navegador. Imprimir sin diálogo lo tiene que activar
quien administra el PC (Chrome con `--kiosk-printing`); una página web no puede.

## 7 quinquies. Ingresos bancarios

El cierre de cada jornada aparta un importe "para el banco"
(`ingreso_bancario_centimos`), pero al banco no se va cada día: se acumulan
cierres y un solo ingreso los agrupa (`cash_bank_deposits` +
`cash_bank_deposit_sessions`). El banco solo admite billetes, así que las
monedas que no se cambian por billetes **siguen pendientes de ingresar** y
entran en el ingreso siguiente. Cuánto se ingresa de verdad lo decide el
usuario: se propone todo lo que hay en billetes, y puede poner menos para
dejar más pendiente para otro día. El sistema no puede saber cuántas monedas
se convirtieron.

Antes eso se llamaba **remanente en tienda** y salía en un total aparte. Era
el mismo dinero con otro nombre, y obligaba a sumar dos totales de cabeza.
Desde la 1.85 la pantalla y el resguardo lo cuentan como pendiente de
ingresar, con su línea en la lista («Sin ingresar del TAR1-IB-26-002»).
Por debajo la tabla no cambia: sigue guardándose en `remanente_*`.

La ecuación es un `CHECK` de la tabla, no una validación de código:

    remanente_anterior + total_cierres − importe = remanente_nuevo

Decisiones que sostienen el resto:

- **El remanente no es una columna de saldo**: es el `remanente_nuevo` del
  último ingreso confirmado. Derivado, como el stock teórico — no existe un
  contador que pueda desincronizarse.
- **Concurrencia en dos capas**: crear o anular bloquea la fila de la caja
  (`FOR UPDATE`), que serializa la cadena de remanentes; y un índice único
  parcial sobre los cierres vigentes impide a nivel de base de datos que el
  mismo cierre entre en dos ingresos, incluso si el bloqueo fallara.
- **Solo se anula el último** ingreso confirmado de cada caja: los siguientes
  arrancaron de su remanente, y anular uno del medio dejaría la cadena
  apuntando a un número que ya no existe. Se deshace en orden, y cada paso
  restaura exactamente (cierres a pendientes, remanente anterior).
- **Una jornada conciliada no se puede reabrir** sin anular antes su ingreso:
  al recerrarla cambiaría el importe y el ingreso conciliaría un número que ya
  no existe (`JORNADA_CONCILIADA` en `reabrirJornada`).
- Aislamiento por caja en todas las consultas, numeración `MC-IB-YYYY-NNNNNN`,
  anulación lógica con quién/cuándo/por qué, y auditoría en `app_auditoria`.

**En qué piezas queda lo no ingresado** (`remanente_piezas`, 1.86). Al crear
el ingreso se guardan las piezas que se quedan en la bolsa. Se calculan
restando a la bolsa (con lo que quedó la vez anterior) las piezas que forman
el importe. Esas piezas se buscan primero solo entre billetes y, si no sale
exacto, con monedas (`domain/remanente.ts`). Es programación dinámica,
porque el voraz falla con cantidades limitadas. Si la bolsa no cuadra con la
cuenta, se guarda `NULL` en vez de inventarse unas monedas. Los ingresos
anteriores también tienen `NULL`, y se ven como «sin desglose» con un botón
**Contar**, que apunta las piezas una vez y exige que sumen justo lo
pendiente (`desglosarRemanente`). Con las piezas conocidas, la bolsa las
suma a sus monedas, y un canje o una reposición las pueden usar.

**Lo pendiente, pieza a pieza, y el cambio con el cajón** (1.89). En Ingresos
bancarios, lo pendiente de ingresar se ve siempre desglosado en billetes y
monedas, aunque no haya ningún cierre marcado. Incluye lo que quedó del
último ingreso; si esa parte no tiene desglose, sale con «Contar». Debajo,
«Cambiar con el cajón» hace el canje con cualquier pieza y en los dos
sentidos: lo que sale de lo pendiente entra en el cajón, y al revés, por el
mismo importe. Tiene tres modos:

- «Monedas → billete»: la propuesta de `mejorCanje`.
- «Cambio para el cajón»: el cajón da un billete grande y recibe piezas
  menores de lo pendiente (`utils/cambioConCajon.ts`).
- «A mano».

Por debajo es el canje de siempre: `registrarCanje` contra todos los cierres
pendientes, o sin ninguno si solo hay lo que quedó del último ingreso. Se
deshace desde «Canjes preparados».

**Dar cambio a un cliente** (1.96.6). Debajo, el mismo cambio pero con un
cliente al otro lado: el cliente da un billete de 20 € y se le devuelve el
cambio con piezas de lo pendiente. Al marcar lo que da, se propone devolverle
**todas las monedas posibles** (`cambioParaCliente`), que es para lo que
sirve: el banco no las admite y entra un billete que sí. El ejemplo real:
pendiente 45,13 € (1 × 20, 1 × 10, 2 × 5 y 5,13 € en monedas); el cliente da
20 € y se lleva 10 + 5 + 5 € en monedas; quedan 2 × 20, 1 × 5 y 0,13 €.

El cajón no se toca, así que no hace falta jornada abierta ni hay operación
en el libro mayor. Va en `cash_deposit_swaps` con `tipo = 'CLIENTE'` y
`operation_id` NULL, y sus piezas en `cash_deposit_swap_lines` (`ENTRA` lo
del cliente, `SALE` el cambio). Cuenta contra los mismos cierres que el
canje, se lo lleva el mismo ingreso y se deshace igual desde «Cambios
preparados» (deshacer solo lo deja de contar). Ruta
`POST /api/cash/bank-deposits/customer-change`.

### Posición global

Pantalla `/cash/posicion`, la primera del menú. Enseña todo el efectivo que
hay ahora mismo, pieza a pieza, en dos columnas:

- **en la caja**: el efectivo teórico de la jornada abierta o, con la caja
  cerrada, el cambio del último cierre;
- **pendiente de ingresar**: la misma bolsa de Ingresos bancarios.

El total pendiente sale de la cuenta (cierres + remanente − repuesto) y el
desglose, de las piezas. Si no coinciden, se avisa con las piezas que
faltan. El selector cambia entre la caja elegida y la suma de todas las que
ve el usuario (su taller, o toda la empresa). No cuenta lo que está fuera de
la tienda (cambio pedido al banco, entregas a personas): para eso está la
posición de MC Central. Servidor en `server/cash/posicion.ts`, ruta
`GET /api/cash/posicion`.

Cada pieza sale con la foto del catálogo, en la pantalla y en el **informe
PDF** (`server/cash/posicionReport.ts`, `GET /api/cash/posicion/report.pdf`,
con `?caja=ID` o `?caja=todas`). El informe es la misma pantalla en papel,
con la cabecera de los demás informes de caja. En la pantalla hay dos botones:
«Descargar PDF» y «Enviar». «Enviar» abre el menú de compartir del sistema con
el PDF adjunto, y solo sale donde el navegador sabe compartir ficheros.

El botón «Excel» descarga las mismas cifras en hoja de cálculo
(`GET /api/cash/posicion/report.xlsx`, mismos parámetros). Los importes van
como números con formato de euros, no como texto, para poder sumar y filtrar:
el resumen, el desglose pieza a pieza (en la caja, pendiente y total, en
unidades y en euros) y de dónde sale lo pendiente de ingresar. Con «todas las
cajas» lleva una segunda hoja, «Por caja».

## 7 sexies. Días atrasados (arranque del módulo)

Al poner la caja en marcha hay días que ya se llevaron a mano en papel y que
hay que meter en el sistema. La fecha del cobro tiene que ser **la del día en
que se cobró**, no la del día en que se teclea.

El modelo ya lo permitía sin tocar nada, y conviene saber por qué: las
operaciones **no llevan fecha propia**. Cuelgan de una jornada
(`cash_operations.session_id`) y la fecha contable es la de la jornada
(`cash_sessions.fecha`). Hasta la numeración sale de ahí —el año de
`MC-CO-2026-000001` es el de la jornada, no el del reloj—. `created_at_ms`
sigue guardando cuándo se tecleó de verdad, que es información de auditoría y
no debe confundirse con la fecha contable.

Lo que se añadió es la fecha en la pantalla de apertura y tres reglas:

- **Nunca al futuro** (`FECHA_EN_FUTURO`), y la fecha tiene que existir de
  verdad: `2026-02-31` pasa el patrón `AAAA-MM-DD` y no es un día
  (`FECHA_NO_VALIDA`). Una jornada fechada por delante rompería la herencia del
  fondo hasta que alguien la encontrase.
- **La herencia se acota por fecha.** `ultimaSesionCerrada(client, caja, hasta)`
  busca la última cerrada **con fecha ≤ la de la nueva**. Si alguien mete el 13
  después de haber cerrado el 14, el 13 tiene que heredar del 12, no del 14,
  que para él está en el futuro. Abriendo el día de hoy no cambia nada.
- **Repetir un día pasado avisa** (`FECHA_YA_TIENE_JORNADA`, con el `id` de la
  que ya hay) y se puede confirmar con `permitirFechaRepetida`. Solo para
  fechas pasadas: abrir un segundo turno HOY es operación normal y preguntar
  ahí sería un estorbo diario a cambio de nada.

El orden recomendado al meter atrasados es de más antiguo a más reciente, para
que el cambio final de cada día sea el fondo inicial del siguiente, igual que
pasó en el mostrador.

## 7 septies. Secciones de negocio (taller y gasolinera, un solo cajón)

Este taller lleva **dos negocios que liquidan por separado pero comparten un
único cajón**. Las dos salidas evidentes son malas:

- **Dos cajas** → cada una con su jornada y su arqueo. Pero solo hay un montón
  de billetes: no se puede arquear dos veces el mismo dinero, y el arqueo
  dejaría de significar nada.
- **Una sola caja** → el arqueo cuadra, pero se pierde la liquidación separada,
  que es justo lo que hacía falta.

La salida es partir **la liquidación, no el inventario**:

- **El cajón, la jornada, el arqueo y el cierre siguen siendo uno solo.** Esto
  no es negociable: es lo que garantiza que el módulo cuadra.
- Cada operación lleva su sección (`cash_operations.section_id`), y el resumen
  de la jornada trae `porSeccion` con cobros, pagos y efectivo neto de cada una.
  Es un **dato informativo**: ese dinero no está separado físicamente.

Decisiones que conviene no reabrir sin pensarlas:

- **Una operación pertenece a una sola sección.** Un cliente que reposta y deja
  el coche se registra como dos operaciones, no como una repartida. Repartir
  una operación entre secciones obligaría a repartir también sus piezas de
  efectivo, y ahí se acaba la trazabilidad.
- **Los pagos no preguntan la sección**: van todos al negocio principal. Pero
  **el campo se guarda igual**, relleno con la sección por defecto. Tenerlo
  desde el primer día ahorra una migración con datos reales dentro el día que
  se quiera imputar el gasto a cada negocio. Consecuencia conocida: el efectivo
  neto por sección sirve para saber **lo que ha entrado** por cada una, no para
  calcular un margen.
- **Lo anterior al catálogo sale como «Sin sección»**, agrupado aparte y no
  repartido a ojo entre las que hay: un número inventado es peor que un hueco
  declarado.
- **Una sola sección por defecto**, garantizado con un índice único parcial y
  no con una comprobación en el código. Y no se puede dar de baja: es la que
  rellena los pagos.
- El catálogo es **por empresa y configurable** (`cash_sections`), como las
  formas de cobro: mañana puede haber una tercera —tienda, lavadero— sin tocar
  código.
- **Cada caja tiene sus secciones** (`cash_register_sections`), desde
  Configuración → Cajas físicas: la de Agro Reus, solo Taller. Una caja sin
  ninguna marcada tiene todas, que es lo de antes; marcar todas las activas se
  guarda como «todas». Al cobrar solo salen las de la caja y, con una, no hay
  selector. El servidor rechaza cobrar o reclasificar en una sección que la
  caja no tiene (`SECCION_NO_DE_ESTA_CAJA`). Ruta
  `PUT /api/cash/registers/:id/sections`.

## 7 octies. El descuadre del arqueo

El arqueo compara lo contado con el teórico. Cuando no coinciden, la diferencia
**se asienta como un ajuste con su operación propia, pieza a pieza**: nunca se
disuelve en un total.

Hay **dos momentos** en que puede asentarse, y los dos comparten el mismo
código (`asentarAjusteDeArqueo`) para que no diverjan:

1. **Al regularizar** (`regularizarArqueo`), que es el camino recomendado: se
   cuenta, se recuenta, se acepta el descuadre con su motivo y a partir de ahí
   la caja cuadra. El cierre va después sobre limpio.
2. **Al cerrar**, como red de seguridad: si nadie regularizó, el cierre lo hace
   solo. Una caja ya regularizada no vuelve a asentar nada, porque para
   entonces el teórico y lo contado son el mismo número.

**El cambio que se deja al cerrar es el del inicio del día**
(`fondo_inicial_centimos` de la jornada). El cierre lo trae puesto y propone la
composición solo al entrar; lo que hay que retirar sale de la resta —contado
menos cambio inicial— y va a pendiente de ingresar. Sigue siendo editable. Si
el día empezó sin cambio, se usa el **fondo fijo de la caja**
(`cash_registers.fondo_objetivo_centimos`); si tampoco lo hay, se pregunta.
Dejar la caja a 0 € cuando el día empezó con cambio pide confirmación
(`CIERRE_DEJA_CAJA_VACIA`).

**Lo repuesto ese día cuenta como cambio.** La reposición del fondo es siempre
manual: en *Ingresos bancarios*, alguien autoriza la propuesta de «Reponer» y
el dinero pasa de pendiente de ingresar al cajón. El cierre nunca repone nada
por su cuenta. Lo que hace es dejar como cambio el del inicio del día **más** lo
repuesto en esa jornada (`fondoRepuestoCentimos` del resumen). Sin sumarlo,
el cierre devolvía lo repuesto a pendiente de ingresar y la caja no llegaba
nunca a su fondo fijo.

**Reabrir un día pasado y cambiar su cambio final.** Si una jornada posterior
ya heredó ese cambio, recerrar con otro importe se para
(`CAMBIO_YA_HEREDADO`), porque dejaría a la otra con un fondo que no existe.
Es lo que pasó en Tarragona el 26 y el 28/09: el 28 abrió con 350 € que ya no
estaban. El arreglo se hace desde la aplicación:
1. Se anula la jornada que heredó. Si está cerrada, antes se reabre.
2. Se recierra el día pasado con su cambio bueno.
3. La siguiente jornada hereda ese cambio.

Una jornada reabierta se puede anular aunque tenga arqueo, porque ese arqueo
es de un cierre ya deshecho. Lo que no se puede es anularla si tiene
operaciones vivas.

Todo lo que suma piezas de un cierre cuenta el **neto**: salidas menos
entradas del mismo motivo, porque la reapertura revierte con entradas. Eso
incluye la bolsa de Ingresos bancarios, el informe de cierre y la herencia. Si
se sumaran solo las salidas, un día reabierto contaría sus dos cierres.

**Informes** reúne el papeleo de cada jornada en un sitio: el informe de cierre
en PDF —que existía pero solo aparecía en la pantalla de confirmación y en el
detalle del histórico, o sea que quien cerraba y cerraba la pestaña lo perdía de
vista—, la hoja del ingreso bancario (total y referencia; el desglose pieza a
pieza ya va en el informe y repetirlo daría dos papeles que se contradicen) y
los escaneos de la jornada.

**Escaneos de jornada**: `cash_operation_documents.operation_id` admite NULL, y
eso significa «de la jornada entera, no de una operación» — el taco de facturas
del día o el resguardo del banco, que no son de ningún cobro concreto. Se
admiten varios porque en el mostrador no sale todo en un PDF. La consulta del
informe usa LEFT JOIN: con un JOIN a secas desaparecían del informe justo los
que no tienen operación, que es lo que los define.

**Canje de monedas para el ingreso** (`domain/depositswap.ts`): el banco solo
admite billetes, y el montón que espera para ir al banco tiene una composición
concreta que sale del libro mayor —los asientos `BANK_DEPOSIT` de los cierres
pendientes—, no de redondear el total. Las monedas se convierten cambiándolas
por billetes del cajón, con una operación `EXCHANGE` de la jornada abierta.

La cuenta que define qué optimizar: un canje entrega `x` en monedas más `y` en
billetes propios y recibe `x + y` en billetes de la caja, así que los billetes
finales del montón son `billetes − y + (x + y) = billetes + x`. **El ingreso
sube exactamente `x`, y `y` no influye.** Meter billetes propios en el canje no
ingresa un euro más: lo que hace es desbloquear un billete más grande de la caja
cuando no hay uno pequeño —sin billete de 10 no se pueden convertir 10 € en
monedas, pero entregando además dos de 20 sí se puede coger el de 50—. De ahí
que el objetivo sea uno solo: maximizar `x`, con la cantidad de piezas que se
dejan en el cajón como desempate.

`cash_deposit_swaps` anota qué canjes van contra el montón, y `bank_deposit_id`
a NULL significa «todavía cuenta»: al registrar el ingreso se rellenan y dejan
de afectar al montón siguiente. Sin eso el ajuste se arrastraría para siempre.

Detalles que costaron un fallo en producción:

- **El cierre reparte LO CONTADO, no el teórico.** La pantalla usaba
  `jornada.totalStockCentimos` (el teórico). Con la caja cuadrada son el mismo
  número y no se nota; con un faltante pedía repartir un dinero que no estaba y
  **el cierre no se podía completar**. El resumen expone ahora `ultimoArqueo`
  con las piezas contadas.
- **Las monedas de los envases son monedas.** Al regularizar hay que sumar
  `cartuchos_contados × piezas_por_cartucho` y `bolsas_contadas ×
  piezas_por_bolsa` a las sueltas; si no, un precinto sin abrir se lee como un
  faltante que no existe.
- **Un CHECK lo recrea un único bloque de migración.** Dos bloques recreaban
  `cash_denomination_movements_motivo_check`, y el de arriba llevaba la lista
  vieja: en cuanto existió el primer asiento `BAG_OPENED`, arrancar el servidor
  fallaba con «check constraint … is violated by some row» y el proceso moría
  antes de escuchar. Ahora la lista de motivos vive en un solo sitio.
- **El importe del ajuste nunca es cero** (`|diferencia| || 1`): un descuadre
  solo de composición —sobra un billete de 10 y falta otro de 10— mueve piezas
  sin mover el total, y una operación de 0 € desaparecería de los listados.
- **El motivo es obligatorio** en la pantalla. Un ajuste sin explicación no lo
  entiende nadie un mes después.

## 7 novies. Conceptos de gasto y estadísticas

Un pago llevaba un `concepto` de texto libre, y el texto libre no se puede
sumar: «gasoil», «Gasoil», «gasóleo» y «combustible» son cuatro conceptos
distintos para cualquier informe. Así que hay catálogo
(`cash_expense_concepts`, por empresa) y el texto libre se queda como estaba,
al lado, para el detalle que no cabe en una etiqueta.

Dos decisiones que sostienen lo demás:

- **Clasificar no es obligatorio.** Obligar pararía el mostrador el día que
  falte una entrada del catálogo, y lo que se rellenaría entonces sería lo
  primero que hubiera a mano — que es peor que no clasificar, porque parece un
  dato. Lo sin clasificar sale **aparte y contado** en las estadísticas, no
  repartido a ojo.
- **`codigo` no se puede cambiar**, igual que en las formas de cobro: es lo que
  queda escrito en las operaciones. El nombre sí, y arrastra a las pantallas a
  propósito.

Cada concepto declara `tipo_destino` (`NINGUNO` | `PERSONA` | `CENTRO_COSTE`),
que es **qué segundo desplegable pide**. Los destinos van en **una sola tabla**
(`cash_expense_targets`) con su tipo, no en dos: un operario y un centro de
coste se manejan igual —nombre, activo, orden— y dos tablas gemelas serían dos
CRUD, dos pantallas y dos sitios donde arreglar el mismo fallo.

El destino **cuelga del concepto**: cambiar el concepto invalida el destino
elegido y la pantalla lo limpia. Dejarlo puesto guardaría un operario bajo un
concepto que no imputa a nadie.

**Gasto por concepto** (`server/cash/expensestats.ts`, pantalla del mismo
nombre) es lo que justifica todo esto: gasto por concepto y por periodo,
desglose por destino, comparación contra el periodo anterior de la misma
longitud, por centro y consolidado por empresa. Sin gráficas de librería: las
barras son CSS, porque una dependencia nueva por cuatro rectángulos no se paga.

El periodo por defecto es el mes en curso, y calcularlo tiene una trampa que
está probada aparte (`utils/periodo.ts`): el servidor va en UTC y el taller en
Madrid, así que en verano el día 1 a las 00:30 de Madrid son todavía las 22:30
del día anterior en UTC. Un `mesEnCurso` ingenuo enseñaría el mes pasado
durante dos horas cada noche de cambio de mes.

**Por proveedor.** La misma pantalla (en el menú, «Gasto») tiene una segunda
pestaña: a quién se le paga. Usa las mismas filas de gasto que el reparto por
concepto (mismo corte por fecha de jornada, anulaciones fuera, una liquidación
contada por sus tickets) y solo cambia por qué se agrupa. El proveedor no es
un campo de la operación, así que se reconoce con lo más fiable que haya:

1. El **código de proveedor de la ERP**, si el pago salda una factura suya.
2. El **NIF del emisor**, en los tickets de una liquidación: el proveedor es el
   restaurante o la autopista, no el trabajador, que ya es el destino.
3. El **nombre escrito**, en un pago a mano, sin mayúsculas, tildes,
   puntuación ni forma jurídica: «Repsol» y «REPSOL, S.A.» son uno.
   «Gasolinera Repsol Valls» no se une, y la pantalla lo dice.

Lo que no trae nada sale como **«Sin proveedor»**, para que el total cuadre
con el del reparto por concepto (hay una prueba que lo comprueba). Cada fila
dice por dónde se ha reconocido y, al abrirla, enseña sus pagos con la
operación de caja y el documento: la factura o la liquidación. La normalización es
código sin base (`server/cash/domain/proveedores.ts`, con sus pruebas); la
agrupación se hace en el servidor y no en SQL, porque son las filas de un
periodo de una empresa.

**Clasificar desde aquí** (`server/cash/clasificarGasto.ts`). Responsable y
admin (`cash.operation.reclassify`, el mismo permiso que reclasificar la
sección) pueden ponerle concepto a lo que quedó sin clasificar:

- **«Clasificar como…»** en la fila de un proveedor rellena **solo** sus
  gastos sin concepto del periodo; lo ya clasificado no se pisa. Con
  «Recordar para este proveedor» se guarda además una regla de concepto
  (por NIF, o por el nombre limpio de forma jurídica) para que los próximos
  tickets de ese establecimiento lo propongan. Un proveedor de la ERP no tiene
  regla: ya viene identificado. Un nombre de menos de 4 letras tampoco: «bar»
  casaría con medio país.
- **Pago a pago** en el detalle, también para corregir uno ya clasificado.

El pago de una liquidación no tiene concepto propio: se clasifica **ticket a
ticket**. Si el concepto nuevo no admite el destino que tenía (de «Dietas», a
una persona, a «Ferretería», a un centro de coste), el destino se quita y se
dice. Lo anulado no se toca, ni se mueve dinero: vale también en jornadas
cerradas. Cada cambio queda en la auditoría (`cash.expense.classify`), con el
concepto de antes y el de después. El ámbito de taller se comprueba operación
a operación sobre la misma lista que se clasifica.

## 7 decies. Reabrir una jornada

Se cierra la caja y aparece una factura que se cobró y no se apuntó. El
histórico deja **reabrir** la jornada, corregir y volver a cerrar.

Es la acción más delicada del módulo, porque permite recerrar con otras cifras
—y con ellas cambia el importe que va al banco y lo que se le contó a la
gestoría—. De ahí las cinco puertas, todas dentro de la transacción:

- **Exige motivo**, que queda auditado.
- **Solo una jornada `CLOSED`.**
- **Separación de funciones**: quien cerró no reabre. Es la otra mitad del
  camino que abre la anulación.
- **Ninguna otra jornada abierta en esa caja** (`JORNADA_YA_ABIERTA`).
- **Ninguna conciliación viva**: si el importe ya forma parte de un ingreso
  bancario confirmado, primero se anula el ingreso (`JORNADA_CONCILIADA`).

Y **es permiso de admin, no de responsable** — el superadministrador entra como
admin. Un responsable corrige dentro de su jornada; deshacer una ya cerrada
sube un escalón.

Lo que hace por dentro: **deshacer lo que el cierre asentó**, en orden inverso
(`id DESC`) y con el mismo código que la anulación manual (`asentarReversion`),
sin la comprobación de separación de funciones, que ya se hizo arriba. Se
revierten el cambio final, el ingreso bancario y los ajustes del cierre; y se
limpian del `cash_sessions` las cifras del cierre.

Los ajustes del cierre se reconocen **por su concepto**, no por la marca de
tiempo, y los tres textos viven en `CONCEPTOS_DEL_CIERRE` junto al código que
los escribe. Si esa lista y quien los pone se separan, el ajuste dejaría de
deshacerse. Lo que **no** se toca es «Regularización de arqueo»: ése lo tecleó
una persona a media mañana y responde a un descuadre real.

### Tres fallos que costaron dinero de verdad

Los tres salieron de la misma caja, en cascada, y cada uno tapaba al siguiente.
Vale la pena que queden escritos.

1. **`reabrir` solo cambiaba el estado.** No deshacía nada. El cambio final
   quedaba asentado dos veces y aparecía un descuadre de arqueo fantasma por el
   importe exacto del cambio. Es también lo que encendía el aviso
   `denominaciones ≠`.

2. **Las consultas sumaban salidas en vez de netear.** `composicionDeCierre` y
   dos de `bankdeposits.ts` filtraban `direccion = 'OUT'`, así que una reversión
   —que entra por `IN` con el mismo motivo— no restaba nada. Afectaba también a
   anular un cambio final a mano desde el histórico, no solo a reabrir. Y era
   lo que hacía desaparecer una reposición de fondo de los ingresos bancarios.

3. **La reversión perdía los precintos.** `movimientosDeOperacion` leía
   `direccion, motivo, valor, cantidad` y **no leía `cartuchos` ni `bolsas`**.
   Esas filas son las que usa la reversión para asentar el movimiento
   contrario, así que toda reversión devolvía las monedas **como sueltas**
   aunque hubieran salido precintadas. En el neteo por columnas eso no se
   compensa jamás: los cartuchos de la original se quedaban dentro (+2 contra
   −0) mientras las sueltas netean en negativo y las descartaba el filtro. Cada
   vuelta de reabrir y recerrar dejaba los suyos.

   Lo que despistó: como el sobrante estaba en **moneda precintada**, los
   importes dejaron de ser múltiplos del cambio. Sobre 337 € de cierre, la
   primera herencia mala fue 674 € —el cambio exacto dos veces, que señalaba al
   fallo 1—, pero una vez arreglado ése vinieron 485,70 y 567,10, que no se
   parecen a nada. Ahí se acabaron las hipótesis fáciles y hubo que pedir el
   detalle de operaciones de la jornada: sus cuatro cierres anulados con sus
   cuatro reversiones neteaban los 337 € correctos **en euros**, lo que
   demostraba que la fuga estaba en una columna que no netea.

Y la lección de método, que es la que se repite: **una sola vuelta de reabrir
no destapa el fallo 3**. Las sueltas de más tapan exactamente los cartuchos que
se quedan dentro, el total sale redondo y la prueba pasa en verde con el fallo
puesto. La primera versión del test lo hacía y no valía nada. Hay que **cerrar
dos veces con precintos**, que es lo que hizo el mostrador.

### Y la reparación de lo ya escrito

Arreglar los tres sirve para lo que venga. Las filas que ya están en el libro
con los precintos a cero siguen ahí — y el libro es inmutable, no se toca.

La reparación está en **quién manda al leer**. `cantidad` guarda siempre las
piezas totales, precintadas incluidas, y es de donde sale el stock teórico, que
por eso **nunca se equivocó**: daba el número correcto sobre las mismas filas
que la composición del cierre leía mal. Esa discrepancia era la señal.

Así que `composicionDeCierre` parte de las piezas netas y los contadores de
envase solo **reparten**, recortados para no pasarse: primero la bolsa —que
contiene varios cartuchos— y lo que sobra queda suelto. Si la jornada lo
devolvió todo, las piezas netas son cero y no se hereda nada por mucho cartucho
que digan las columnas. Sobre datos sanos no cambia nada, porque el recorte no
recorta; sobre los rotos, se reparan solos al leerlos.

## 7 undecies. AutoScan (agente de Windows)

El justificante se escanea en el mostrador y tiene que aparecer en Mobilink sin
que nadie suba nada a mano. El escáner deja el PDF en una carpeta vigilada y un
agente lo sube.

Reparto: `cash_autoscan_devices` (un PC dado de alta),
`cash_autoscan_activation_codes` (alta por código de un solo uso) y
`cash_autoscan_inbox` (lo subido, a la espera de que alguien lo enganche a un
cobro o a un pago desde la bandeja).

Decisiones que conviene no reabrir:

- **Del dispositivo solo se guarda el hash del secreto.** Una copia de la base
  de datos no debe permitir subir nada.
- **El dispositivo no elige su centro**: lo hereda del código con el que se
  activó, y ese código lo creó una persona. Si pudiera declararlo, un PC
  cualquiera subiría documentos a cualquier centro.
- **No se sube en cuanto salta el evento del sistema de ficheros.** El escáner
  todavía está escribiendo: hay que esperar a que el tamaño se estabilice. Un
  PDF a medias sube igual de bien y no se puede leer.
- **Nada se borra**: lo entregado se mueve a `Sent`, lo rechazado a `Failed`.
- **Se apunta en SQLite ANTES de subir**, así que un corte de luz no pierde el
  documento: al arrancar se rescata lo que quedó a medias y se termina de
  archivar lo entregado, y eso pasa **antes** de subir nada nuevo, para no
  duplicar.
- **Una sola instancia, y el portero es el puerto.** Dos agentes sobre la misma
  carpeta se pisarían al archivar. No hace falta fichero de bloqueo con su PID
  y su limpieza tras un cuelgue: el panel ya ocupa un puerto y el sistema
  operativo no deja ocuparlo dos veces.
- **Sin credencial no se para: se espera.** Un agente recién instalado no tiene
  credencial y ése es su estado normal hasta que alguien pega el código. Salir
  con error dejaría al técnico sin bandeja donde escribirlo.
- **Tarea programada al iniciar sesión, no servicio.** DPAPI cifra la
  credencial con ámbito `CurrentUser`; como servicio no podría leerla.

El agente vive en `autoscan_agent/` (Node + TypeScript, sin Electron ni Tauri),
con su bandeja en PowerShell y su instalador. **Los `.ps1` no se han ejecutado
nunca**: en el entorno de desarrollo no hay PowerShell. Están tipados y
revisados, que no es lo mismo que probados.

De ahí el único pendiente de AutoScan: **probarlo en un PC del mostrador**. El
guion, paso a paso y con qué mirar cuando algo falle, está en
`docs/autoscan/PRUEBA-EN-WINDOWS.md`. Hasta pasarlo, no se instala en más de un
mostrador.

## 7 duodecies. Cotejar la caja del ERP con la de Mobilink

Se copia la pantalla de arqueo del ERP (Genes), se pega en «Cotejar con el ERP»
con Ctrl+V, y sale la comparación línea a línea: qué cuadra, qué falta en
Mobilink, qué sobra y qué no se ha podido emparejar con seguridad.

Cuatro piezas, y solo la primera habla con el modelo:

| Pieza | Dónde | Qué decide |
|---|---|---|
| Lectura | `domain/lecturaErp.ts` | Qué de lo que el modelo dice haber leído se puede usar |
| Equivalencias | `cash_erp_payment_map` | Qué etiqueta del ERP es qué forma de cobro de aquí |
| Cotejo | `domain/cotejo.ts` | Qué línea del ERP es qué operación de Mobilink |
| Pegamento | `cotejoErp.ts` | Junta las tres. No decide nada |

**No registra nada.** Ni un INSERT: los cobros se siguen metiendo por Cobros,
con sus validaciones y su detalle de piezas. Un botón que creara movimientos a
partir de una captura es la automatización que sale mal en silencio el día que
el modelo lea 377,24 como 377,74.

**La captura no se guarda.** Se manda al modelo, se lee y se tira. Lleva
nombres de clientes y números de factura.

**La comprobación que lo sostiene.** El ERP imprime su propia suma («Sum =
887,40»); se le pide al modelo que la lea también y se contrasta con la suma de
las líneas. Si no cuadran, la lectura no vale y no se enseña ningún cotejo:
diría «falta este cobro» por una línea que el modelo no supo leer, y alguien
acabaría metiéndola dos veces. Ojo con lo que esta red **no** caza: contrasta
importes, así que un error en la *forma de pago* pasa por debajo.

**El emparejamiento manda la referencia.** Tres pasadas, de más segura a menos:
referencia, importe+forma, y mismo importe con forma distinta. La tercera va la
última a propósito —antes le robaría la pareja buena a otra línea— y su
resultado **no cuenta como cuadrado**. Con dos candidatos del mismo importe no
se elige: se declara ambiguo. Un emparejamiento inventado es peor que un hueco
señalado, porque el hueco se ve y el invento no.

**Lo de la gasolinera no se coteja.** Taller y gasolinera comparten cajón
pero en Genes son dos cajas, y el arqueo del taller no trae los cobros del
surtidor. Las operaciones de una sección marcada «Se arquea aparte»
(Configuración → Secciones de negocio) se dejan fuera del cotejo, y la pantalla
dice cuántas y por cuánto, para que nadie las dé por perdidas.

**El pago de una liquidación casa con Genes partido.** En Mobilink es un solo
pago por el total; en Genes se apunta una línea por concepto («DIETAS IVAN
66,40», «AUTOPISTAS IVAN 15,88» por un pago de 82,28). Ese pago llega al cotejo
con su desglose por concepto (solo si salió por una forma y las partes suman el
pago), y una pasada después de la de importe entero casa cada parte con su
línea: mismo tipo, importe y forma, tantas líneas de cada importe como partes,
y todas o ninguna.

### Las etiquetas que el ERP corta

El ERP recorta la columna de forma de pago según la resolución del monitor: la
misma etiqueta se lee `Datáfono Clearon...` en un PC y `Datáfono Clearone
ta...` en otro. Compararlas letra a letra hace que el cotejo dependa de con qué
ordenador se hizo la captura, que no tiene nada que ver con la caja.

Por eso la comparación va en dos capas, y **son dos funciones distintas a
propósito**:

- `etiquetaNormalizada` es cómo se **guarda**: mayúsculas y espacios
  colapsados, nada más. Lo que se ve en Configuración se parece a lo que se
  tecleó.
- `claveDeCotejo` es cómo se **compara**: además quita acentos y los puntos del
  recorte final. El modelo lee «Datafono» tan a menudo como «Datáfono».

Y encima, `resolverFormaErp`: igual → una es prefijo de la otra (**en los dos
sentidos**, porque la etiqueta guardada también puede venir recortada de la
pantalla de quien la configuró) → nada. Con **varias que encajan no se elige
ninguna**, y eso se dice como «ambigua», que no es lo mismo que «sin
configurar»: mandar a alguien a crear una equivalencia que ya existe es hacerle
perder la tarde. El mínimo de cuatro letras evita que un «TP...» empareje con
cualquier cosa.

Lo resuelto por prefijo **se enseña en la pantalla**, con qué equivalencia ha
casado. Es una deducción, no un dato, y el día que empareje mal tiene que haber
dónde verlo.

### No se cierra sin haber cotejado

Regla de caja, no de pantalla: `cerrarJornada` la comprueba, igual que ya
comprobaba que hubiera arqueo. Y es **puerta con llave, no muro**.

**Por caja, y apagado por defecto** (`cash_registers.exigir_cotejo_erp`). Hay
mostradores que no facturan contra Genes; encenderlo para todos los dejaría sin
poder cerrar por una regla que no les toca, y su única salida sería escribir un
motivo falso cada tarde. Una regla que obliga a mentir para trabajar deja de
vigilar nada.

**Se puede forzar, pero firmando.** El parámetro es el MOTIVO, no un booleano
—un `true` se manda sin pensar— y queda escrito en las notas de la jornada y en
la auditoría. Hace falta que se pueda: si el servicio que lee la captura está
caído, no hay manera humana de cotejar y la caja tiene que cerrarse igual.

**Un cotejo caduca**, y es la mitad de su valor. Cotejar a las seis, meter dos
cobros a las siete y cerrar a las ocho enseñando el OK de las seis es peor que
no cotejar: da por revisado algo que nadie ha mirado. Cada cotejo se guarda con
una **huella** de la jornada —último id de operación y suma de importes, de las
vivas— y si al cerrar no coincide, el OK no vale.

El número de operaciones estuvo en la huella y se quitó: ninguna prueba podía
matarlo, porque todo importe es mayor que cero y cualquier cambio en cuántas hay
mueve la suma por fuerza.

De cada cotejo se guardan **solo cifras** (`cash_erp_reconciliations`): cuántas
líneas, cuántas cuadraron, por cuánto. Ni la captura, ni las líneas, ni un
nombre de cliente.

## 7 terdecies. Abonos: un cobro devuelto

Llegó como una factura rectificativa escaneada —`P0020000021`, −59,90 €— y la
pantalla intentaba **cobrarla** con el importe en negativo. El motor la
rechazaba, y con razón.

**No hay importes negativos en la caja, y no es una limitación: es el diseño.**
El dinero es siempre un importe positivo más una dirección. Un −59,90 rompería
las sumas por forma de cobro, el inventario de piezas (no existen −2 billetes
de 20) y el arqueo. Un cobro negativo no es un cobro: es dinero que sale.

Por eso el abono es un **tipo de operación propio**, `REFUND`:

- **Sale dinero como un pago**, con sus piezas si es en efectivo (motivo
  `CUSTOMER_REFUND`, distinto de `SUPPLIER_PAYMENT` para que el libro mayor no
  confunda devolver a un cliente con pagar a un proveedor).
- **Pero es un cobro en todo lo demás**: lleva sección, se devuelve por una
  forma de **cobro** (BBVA vale para devolver una venta hecha por BBVA aunque no
  valga para pagar proveedores), no admite concepto de gasto, y en los totales
  **resta de los cobros** de su sección en vez de sumar a los pagos.
- Numera con `AB` (`TAR1-AB-26-001`): la `A` a secas ya era el ajuste.
- El control de duplicados busca **abonos**, no cobros: que la factura esté
  cobrada no impide abonarla; lo que no se puede es devolver dos veces el
  mismo abono.

**Se registra desde Pagos en modo abono** (`/cash/pagos?modo=abono`), que es la
pantalla que ya sabe sacar dinero del cajón y aceptar la vuelta. El escáner lo
detecta en Cobros —total en negativo, o el papel diciendo ser un abono— y en
vez de dejar cobrar enseña el camino, llevándose la lectura ya hecha.

Sin papel que escanear se entra con el botón **«Abono / devolución»** de
Jornada actual, o el del mismo nombre en la cabecera de Cobros; los dos piden
el permiso de cobrar a mano, que es el que exige el servidor. Pagos y abonos
comparten pantalla pero no formulario: la ruta la monta con una clave por modo,
para que la forma elegida en uno (CLEARONE, que solo vale para cobros) no se
arrastre al otro.

**El cotejo con Genes** lo entiende porque Genes lo imprime así: en la columna
de cobros, **con signo negativo**, y el «Sum» ya restado. Un cobro en negativo
en la lectura se convierte en tipo `ABONO` con el importe en positivo; los
totales de cobros van netos a los dos lados; y un abono **solo empareja con
abonos** — 59,90 devueltos y 59,90 cobrados no son la misma operación por mucho
que coincidan en cifra.

Lo que queda fuera: sincronizar abonos con la ERP por el outbox. Hoy solo
COLLECTION y PAYMENT generan evento; el abono se registra en modo autónomo.

## 7 quaterdecies. Liquidaciones de gastos de trabajadores

Un trabajador trae sus tickets —dietas, peajes, parking— y se le devuelve lo
que adelantó. Es el simétrico de las entregas de dinero (§7 ter): allí se da
dinero y vuelven tickets; aquí vienen tickets y sale dinero. Diseño completo,
con cada decisión razonada, en `docs/PROMPT_gastos_trabajadores.md`.

**La liquidación vive en Cash pero NO es un movimiento de caja.** Se prepara,
se revisa y se aprueba sin tocar el cajón, a veces durante días. Solo al pagar
una aprobada aparecerá un `PAYMENT`, por `registrarOperacion` como todo lo
demás. Tablas: `cash_expense_claims` (cabecera), `cash_expense_claim_lines`
(un ticket por línea), `cash_expense_claim_duplicates` (evidencias) y
`cash_expense_rules` (reglas de concepto, para la lectura automática).

```
BORRADOR ─► PRESENTADA ─► APROBADA ─► PAGADA
                │
                └─► RECHAZADA ─► (reabrir) BORRADOR
ANULADA desde cualquiera menos PAGADA (para esa, se anula el pago en la caja)
```

Decisiones que conviene no reabrir:

- **Quién cobra es `sea_employees.id`, sin clave foránea.** Esa tabla la crean
  las migraciones de Supabase y no existe en una base recién creada, como ya
  pasó con `techs.employee_id`. Y no tiene `empresa_id`, así que el
  aislamiento lo da el destino PERSONA de `cash_expense_targets`, que pasa a
  ser la **proyección única** del empleado en Cash (`employee_id`, índice
  único por empresa). Una persona suelta con el mismo nombre no se enlaza sola:
  se pregunta (`DESTINO_SIN_VINCULAR`).
- **Numeración por empresa: `LG-26-001`**, con `siguienteNumeroDeEmpresa`. Una
  liquidación no tiene caja hasta que se paga, y el taller no tiene código.
- **Dos estados por ticket**: `analisis` (lo mueve la máquina) y `situacion`
  (INCLUIDA/EXCLUIDA, lo mueve una persona). **La IA nunca es requisito**:
  presentar exige fecha, importe, concepto, euros y que alguien lo haya
  **revisado**; no mira si se leyó solo. Hoy todo se pone a mano (`OMITIDO`).
- **Categoría y persona son dos cosas.** Vale cualquier concepto activo. El
  reembolso es siempre al trabajador; la imputación la dice el concepto
  (PERSONA → el trabajador, CENTRO_COSTE → el de la línea, NINGUNO → nadie).
- **Cada coincidencia de duplicado es una fila**, con su resolución: ACEPTADA
  (con motivo, solo un responsable), EXCLUIDA o, en el futuro, DESCARTADA. El
  mismo fichero se busca en otras liquidaciones no anuladas y en los
  justificantes de la caja —incluido lo ya liquidado por Entregas—. Detectar no
  impide subir; impide presentar sin decidir.
- **Presentar congela** las líneas y fija total y periodo en el servidor.
- **Aprobar lo hace otra persona** si la separación de funciones está
  encendida (`exigirOtraPersona`, caso nuevo «aprobar esta liquidación»). Es la
  primera bandeja de aprobación del módulo: `sod.ts` explica por qué no había
  ninguna, y esta es una acción que sí puede esperar.
- **El PDF sale en cualquier estado**, con el estado en grande y los tickets
  incluidos detrás (`montar` de `report.ts`, ahora exportado). Antes de pagar es
  el papel que se firma.

### El pago

**Solo al pagar una aprobada sale dinero**, y por `registrarOperacion`:
`pagarLiquidacion` (`expenseclaims/pago.ts`) no repite ninguna regla de la
caja —piezas, forma de pago, jornada, taller— porque las comprueba el motor.

- **Un `PAYMENT` por el total**, con la liquidación como `referencia` y sin
  concepto: una operación solo admite uno. El cajón ve una salida de 82,28 €
  con una composición de piezas; el desglose sigue en las líneas.
- **Se paga lo aprobado.** El importe lo manda la pantalla y se compara con el
  aprobado y con la suma de las líneas incluidas; si no coincide, no sale
  dinero (`IMPORTE_NO_COINCIDE`). Los conceptos se revalidan con el catálogo de
  ahora: uno desactivado tras aprobar para el pago.
- **Dos llaves contra el pago doble**: la fila bloqueada, y una clave de
  idempotencia obligatoria que el navegador genera al abrir la ventana y repite
  al reintentar. Misma clave → el mismo pago, sin sacar nada; otra clave sobre
  una pagada → `LIQUIDACION_YA_PAGADA`.
- **Los tickets pasan a ser justificantes del pago sin copiar el fichero**
  (misma ruta, como AutoScan), así que salen en el informe de cierre del día.
  Los excluidos no.
- **Anular el pago** en el Histórico devuelve la liquidación a APROBADA en la
  MISMA transacción (gancho en `anularOperacion`): los justificantes del pago se
  anulan, y las coincidencias de duplicado que apuntaban a ellos pasan a
  DESCARTADA. Se puede volver a pagar con una clave nueva.
- **La estadística de gasto cuenta los tickets, no la operación**: el pago de
  una liquidación aporta una fila por ticket incluido con su concepto y su
  destino derivado. El total no cambia y las operaciones se cuentan distintas.

De paso se arregló un fallo anterior: **un pago anulado seguía sumando como
gasto «sin clasificar»**. La anulación crea una operación inversa del mismo
tipo, confirmada y en positivo, y la estadística la contaba. Ahora las
inversas (`reversa_de_id`) no entran.

### La lectura automática

Con clave de IA en el servidor, cada ticket nace PENDIENTE y un worker
(`expenseclaims/analisis.ts`, misma forma que el de AutoScan: lote de 3 cada
15 s, `FOR UPDATE SKIP LOCKED`) lo lee con **el mismo escáner** de Cobros y
Pagos (`escanearFactura`, sentido PAGO). Sin clave, nace OMITIDO y no se
intenta.

- **Solo rellena huecos.** Lo escrito por una persona no se pisa; una línea ya
  REVISADA no se toca; en una liquidación que ya no está en borrador, tampoco.
  Lo leído se guarda aparte (`leido`) y no cambia; lo que corrige la persona
  queda en `campos_corregidos`, que es la medida del acierto.
- **Leer no es revisar**: una línea leída sigue necesitando que alguien la dé
  por buena antes de presentar.
- **El concepto lo deciden las reglas de la empresa** (`cash_expense_rules`,
  Configuración → «Reglas de concepto»). El modelo solo dice qué clase de
  negocio emite el ticket (`tipo_establecimiento`: RESTAURANTE, PEAJE,
  GASOLINERA, PARKING…). Sin regla que lo reconozca no se propone nada: no hay
  concepto por defecto. Una regla rellena sola si es segura (≥ 0,8, contando la
  seguridad con la que se leyó el emisor) y las cifras del ticket cuadran; si
  no, solo propone y la pantalla ofrece «Usar».
- **Aprende de lo que se elige a mano.** Si ninguna regla reconoció el ticket
  y alguien elige el concepto, quien puede configurar ve «¿Siempre así? …
  Recordar». Guarda la regla por tipo de establecimiento (o por NIF si el tipo
  no dice nada; por nombre nunca, «Bar» casaría con cualquiera) y la vuelve a
  pasar por los tickets ya leídos de esa liquidación sin llamar otra vez a la
  IA (`aplicarReglasDeConcepto`, `POST /expense-claims/:id/apply-rules`), con
  las mismas reglas: solo conceptos vacíos de tickets sin revisar.
- **Un abono no rellena el importe**, y **un ticket en otra moneda se marca**
  y no se presenta hasta pasarlo a euros.
- **Si falla**, la línea queda FALLIDA con el fichero; se rellena a mano y se
  paga igual. «Volver a leer» la pone otra vez en cola. Una lectura colgada
  (proceso muerto) vuelve a la cola a los 10 minutos, y tras 3 intentos queda
  FALLIDA.

Probado con una semana real de un trabajador (cuatro menús de un bar y
cuatro peajes de Autopistes de Catalunya, escaneados en PDF sin texto). De
ahí salieron tres arreglos: el «5,03 EUR.» con punto no se entendía como
importe; la tarjeta que el peaje imprime con los seis primeros dígitos
(«494000XXXXXX1743») se guardaba así en el texto del recibo, y ahora queda en
los cuatro últimos; y las instrucciones del modelo aclaran que el «ID» del
peaje o el «Nº Op.» de la caja del bar son el número del ticket, que un «FACTURA
PROFORMA» de bar es un ticket y que el papel puede venir en catalán. Esos
ajustes del modelo no se han podido contrastar aquí contra la IA de verdad:
se comprueban subiendo los tickets.

### Duplicados

Tres detecciones, todas como evidencias con su resolución:

- **Mismo fichero** (sha256), al subir.
- **Mismo ticket con otro fichero**: mismo emisor —el NIF sin puntuación si lo
  hay, si no el nombre sin tildes—, mismo día y mismo importe. Al leerlo, al
  corregirlo, al presentar y al pagar.
- **Mismo número ya pagado** en la caja (Pagos, o una entrega liquidada),
  con la misma consulta que usa Pagos. Mismos momentos.

**Mismo emisor, día e importe con distinto número no es un duplicado**: la ida
y la vuelta por el mismo peaje cuestan lo mismo. Si los dos traen número y no
coincide (sin espacios ni signos), son dos gastos; si falta en cualquiera de
los dos, se pregunta como siempre.

Solo se marca el ticket **posterior**: el original no se bloquea por culpa de
la copia. Lo que deja de aplicar —la otra línea se excluyó, su liquidación se
anuló, el pago se anuló, o al corregir el ticket ya no coincide— pasa solo a
DESCARTADA. Al presentar y al pagar se vuelve a mirar **en una transacción
aparte**, para que lo encontrado quede guardado aunque presentar o pagar se
niegue por ello. Una liquidación aprobada con un duplicado aparecido después
se rechaza (APROBADA → RECHAZADA, con motivo), se reabre y se decide.

De paso, otro fallo anterior: **una factura cobrada y anulada no se podía
volver a cobrar sin autorización**. `cobroPrevioDeFactura` encontraba la
operación inversa de la anulación —mismo tipo, CONFIRMED, misma referencia— y
la daba por el cobro previo. Igual con los pagos. Ahora las inversas no
cuentan (`anulaciones.integration.test.ts`).

### Personas y fichas de empleado

En **Configuración → Personas y fichas de empleado** se ata cada persona de
Cash (destino PERSONA) a su ficha de `sea_employees`, o se desata. El
emparejado por nombre es `proponerVinculos` de `core/vinculoTecnicos.ts`, el
mismo de los técnicos del taller: **se propone con su grado de certeza y lo
aplica una persona**, porque atribuir los gastos de un José a otro es peor que
preguntar. «García, José» se prueba también como «José García».

- Un empleado solo puede estar atado a una persona de Cash (índice único;
  el choque se traduce a `EMPLEADO_YA_VINCULADO`).
- Al atar, las liquidaciones de esa persona que aún no tenían empleado lo
  reciben. Al desatar o re-atar **no se reescribe ninguna**: lo tramitado con
  una identidad se queda con ella.
- Al crear una liquidación se elige el trabajador de la lista de empleados
  (con las personas de Cash sin ficha aparte). Si el empleado no tiene persona
  de Cash, se crea; si hay una suelta con el mismo nombre, se pregunta antes de
  atarla (`DESTINO_SIN_VINCULAR`).
- Sin `sea_employees` (una base sin las migraciones de Supabase) la pantalla lo
  dice y todo sigue funcionando con personas de Cash. `sea_employees` no tiene
  empresa: se enseñan los empleados que no estén ligados a un usuario de otra
  empresa (`app_usuarios.employee_id`).

Endpoints: `GET /employees` (ver liquidaciones), `GET
/expense-targets/employee-links` y `PUT /expense-targets/:id/employee`
(configurar).

Por fases (plan completo en el prompt): PR1 preparar, revisar, aprobar y PDF;
PR2 el pago; PR3 la lectura automática; PR4 los otros dos duplicados (mismo
ticket con otro escaneo, mismo número ya pagado); PR5 el vínculo de empleados
en Configuración. Las cinco están entregadas.

## 8. Estado de la entrega

El módulo está **en producción y en uso diario**. Implementado y probado:

- Motor de dominio completo, con contraste contra búsqueda exhaustiva.
- Esquema, migración y alta del módulo `cash` en `app_licencias`.
- Servicio transaccional, API `/api/cash/*` y montaje en `server/index.ts`.
- Conector ERP + mock + **conector real de Business Central** + outbox con
  reintentos e idempotencia.
- Las dieciséis pantallas del módulo, dadas de alta en `/inicio` y en
  `modulosApp`.
- Configuración: cajas físicas, catálogo de denominaciones con cartuchos y
  bolsas y la foto de cada pieza, formas de cobro, secciones de negocio,
  conceptos de gasto y destinos. Con dos protecciones que evitan dejar el
  módulo en un estado sin salida: no se toca una caja con la jornada abierta
  (quedaría dinero contado en una caja invisible que nadie podría cerrar), y no
  se desactiva una denominación que aún tiene piezas en una caja abierta (el
  arqueo no podría contarla ni el cierre sacarla).
- Tesorería (cambio del banco y entregas), ingresos bancarios con su remanente,
  justificantes e informes en PDF, días atrasados, reabrir jornada,
  estadísticas de gasto y el agente de AutoScan.

**755 pruebas** cubren Mobilink Cash, sus pantallas y el agente, dentro de una
suite de **3.035 en verde** (`npm test`). Las de integración corren contra
PostgreSQL real (`RUN_DB_TESTS=1`): escenario completo del encargo sin ERP,
concurrencia sobre la última pieza, ERP caída y reintento idempotente, y los
casos de reabrir que se cuentan en §7 decies.

> Al validar, **crear la base de datos desde cero** (`DROP DATABASE ci_test;
> CREATE DATABASE ci_test`). La base de desarrollo persistida esconde los
> fallos de esquema, que es justo lo que hay que ver. Y `npx tsc -b` **no**
> comprueba `server/`: hacen falta los tres —`tsconfig.server.json`, el del
> panel y el de `autoscan_agent/`—.

Para estrenarlo hace falta, una sola vez, y los tres pasos se hacen desde la
interfaz —no hace falta tocar la base de datos a mano:

1. **Licencia**: Administración → Empresas → licencias, módulo `cash`. El
   esquema (tablas `cash_*` y el catálogo de denominaciones) se aplica solo al
   arrancar el servidor; la licencia no, porque es una decisión comercial.
2. **Permisos**: Administración → Usuarios, una fila por usuario en el módulo
   Mobilink Cash con su rol (`cajero` para mostrador, `responsable` para quien
   abre y cierra, `admin` para quien puede reabrir).
3. **La primera caja**: Mobilink Cash → Configuración. Sin ninguna caja dada de
   alta no se puede abrir jornada, así que este paso no es opcional.

**Una caja en otro taller.** El taller de la caja se elige de `app_centros`.
Al crear la empresa solo se da de alta uno, el «Centro principal». Los demás
se añaden en **Empresas y licencias → la empresa → Talleres** (SuperAdmin,
`server/core/centros.ts`): alta, cambio de nombre y baja. Al renombrar un
taller se renombra también `cash_registers.centro`, que es lo que leen los
informes. Un taller con cajas activas no se puede dar de baja. Después, en
Mobilink Cash → Configuración → Cajas, se crea la caja y se elige ese taller.

Y dos que no son obligatorios pero que la gente echa de menos si faltan: los
**conceptos de gasto** —sin ninguno dado de alta, el desplegable de Pagos no
aparece, a propósito— y las **credenciales de Business Central** por variables
de entorno, sin las cuales el conector ni siquiera se registra.

## 9. Lo que queda fuera, y por qué

> Antes de nada, lo que NO queda fuera sino **pendiente**: la prueba de AutoScan
> en un PC del mostrador (`docs/autoscan/PRUEBA-EN-WINDOWS.md`). Es lo único
> entregado que todavía no se ha visto funcionar en su sitio.


- **Webhooks de entrada** (`invoice.created`, `invoice.updated`…). El modelo los
  admite —`cash_external_documents` ya hace upsert por `(empresa, sistema, id)`—
  pero no hay endpoint de recepción: hoy los documentos externos solo llegan
  cuando alguien los consulta. Es lo que más valor tiene si se va en serio con
  Business Central.
- **Exportar a la ERP una operación tecleada a mano.** Solo se sincroniza lo que
  viene de un documento externo (`sincronizable` lo exige). El modelo lo permite
  (`source = MANUAL` + `erp_sync_status`); faltan la decisión de negocio y el
  botón.
- **Autoactualización del agente de AutoScan.** El `actualizar.ps1` está
  escrito y el dispositivo ya reporta su `version` en el latido, pero no hay
  canal de publicación: nadie ha decidido de dónde se baja la versión nueva.
- **Conectores de otras ERP** (Sage, A3, Odoo). Es implementar
  `ICashErpConnector` y apuntarlo en `erp/registry.ts`; el motor de caja no
  cambia. Business Central sirve de plantilla.
