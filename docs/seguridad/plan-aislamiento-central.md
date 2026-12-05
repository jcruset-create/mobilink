# Central Pro · plan de seguridad del aislamiento entre centrales

Independiente de Mobilink Driver. Parte del barrido del PR #869, que ya aísla
las 23 rutas `/assistances/:id*`, el tablero del Centro de control y el Mapa
operativo.

> **Situación en producción (05/12/2026, solo lectura):** 1 central y 1 usuario
> de Central, superadministrador. **Hoy ningún dato cruza**, porque no hay a
> quién. El riesgo se materializa el día que se dé de alta una **segunda
> central** o un usuario no superadministrador de otra.
>
> **Condición:** no dar de alta nuevas centrales en Central Pro hasta tener
> mergeados al menos los PR 1 a 6 de este plan.

## Cómo se ha hecho

- Se listaron con un script todas las rutas de `server/connect/backoffice.ts`
  con id en la ruta: hay 113. De ellas, 72 no tienen `deMiCentro` ni usan
  `centroDe`, `centroPedido` o `controlCenterId` en el manejador.
- Se leyó cada manejador y las funciones a las que llama (en el commit
  `eac55239` del PR #869).
- Comprobado a mano además: `GET /assistances/queues`, `GET /pricing/:id`
  (`etapasDe(id)` sin centro) y `PATCH /clients/:id` (`WHERE id = $9` sin
  centro).
- **No es una prueba por HTTP**: cada PR del plan lleva la suya, que es la
  que confirma.

Hechos que afectan a todas:

- El router se monta sin middleware de centro (`connect/index.ts`).
- `requireConnectRole` solo mira el rango del rol: un `cc_admin` de la central
  B pasa igual que uno de la A.
- `requireProviderUser` deja pasar a supervisores y roles superiores de
  **cualquier** central. Solo al `provider_user` se le comprueba la empresa.

## Resultado de las 72 rutas

| Veredicto | Rutas | Qué significa |
|---|---|---|
| **Cruza** | 26 (15 de escritura) | Un usuario de la central B lee o modifica un recurso de la A por su id |
| **Aislada** | 12 | Ya filtra por centro (las de `/tariffs/…`, salvo `/check`) |
| **Compartida** | 32 | Tabla de red común sin centro (talleres, unidades, catálogos…). El problema es **quién puede editarla** |
| **Duda** | 2 | `/whatsapp-capture/:id/workshops` y `/workshops/:id/kpis` |

### Por categoría

| Categoría | Rutas que cruzan (método y ruta) | Acceso |
|---|---|---|
| **Modificación de datos de otros tenants** | `POST /pricing/:id/lock` y `/finalize`; `POST /assignments/:id/accept` y `/reject`; `POST /provider/offers/:id/accept` y `/reject` (para supervisor y superiores); `PATCH /authorizations/:id`; `PATCH /clients/:id`; `PATCH /workshop-contacts/:id` (contactos de cliente); `POST /whatsapp-capture/:id/close`, `/link` y `/analyze`; `PATCH /incidents/:id`; `POST /alerts/:id/read` | Escritura |
| **Acceso a datos de otros tenants** | `GET /assistances/queues` (sin id, ver abajo); `GET /reports/:kind`; `GET /providers/:id`; `GET /incidents/:id/events`; `GET /whatsapp-capture/:id`; `GET /workshops/:id/mobile-units` y `/operators`; `GET /tariffs/versions/:versionId/check` | Lectura |
| **Tarifas** | `POST /pricing/:id/estimate`, `/lock` y `/tire`; `GET /pricing/:id/explain`; `GET /tariffs/versions/:id/check` (códigos de reglas huérfanas) | Lectura y escritura |
| **Costes y márgenes** | `GET /pricing/:id`, `/explain` y `/overrides`; `POST /pricing/:id/estimate`, `/lock`, `/finalize` y `/tire` (este último enseña `grossMargin` también al operador, que no tiene `ver_margen`); `GET /reports/:kind` (proveedores, con `revenue`); `GET /providers/:id` (suma de costes) | Lectura y escritura |
| **Clientes** | `PATCH /clients/:id`; `PATCH /workshop-contacts/:id` (contactos de cliente); `GET` y `POST /contacts` con `ownerType=client` | Escritura |
| **Autorizaciones** | `PATCH /authorizations/:id`; `GET /providers/:id` (última autorización de cualquier centro) | Lectura y escritura |
| **Datos personales** | **`GET /assistances/queues`** (nombre, teléfono, dirección y coordenadas del cliente de todas las centrales); `GET /whatsapp-capture/:id` (mensajes, teléfono, ubicación y transcripciones); `GET /workshops/:id/operators`; `GET /pricing/:id/overrides` (`authorizedByName`); `GET /provider/offers` (cliente y dirección); `GET /incidents/:id/events` | Lectura |
| **Otros riesgos (gobierno de la red común)** | `PATCH /providers/:id` (estado, NIF y condiciones de pago); `PATCH /workshops/:id` (afecta al enrutado de todas); `PATCH /lite-users/:id` (**reset del PIN de un operario Lite**: con él se entra en la APK y se ven asistencias de cualquier central asignadas a ese taller); `PATCH /techs/:id` (mueve técnicos del core); `PATCH /mobile-units/:id/share` y `/status`; `POST /lite-devices/:id/revoke`; catálogos; KPIs | Escritura por cualquier `cc_admin` u operador |

### Fuera de las 72 (sin id en la ruta), igual de importantes

- **`GET /assistances/queues`**: la cola principal del operador. No filtra
  por centro y devuelve `customerName`, `customerPhone`, dirección y
  coordenadas de todas las centrales. **Es lo más grave**: es la pantalla
  que usa todo operador.
- `GET /stats/overview` y `/stats/providers`: agregados de todas.
- `GET /incidents` no filtra, y `POST /incidents` acepta cualquier
  `assistanceId`.
- `POST /whatsapp-capture/start` acepta cualquier `assistanceId`.
- `GET /provider/offers`: para supervisor y superiores, todas las ofertas.
- `GET /mobile-units`: el expediente de asistencias de otras centrales.

## PR propuestos (pequeños, independientes, en este orden)

Cada uno:

- reutiliza `deMiCentro`, `centroDe` o el filtro
  `($n::int IS NULL OR "controlCenterId" = $n)` del PR #869, que deja pasar
  al superadministrador (`centroDe = null`) tal como hoy;
- lleva una prueba por HTTP contra la base de pruebas con dos centrales:
  - B recibe 404 o no ve nada, y la fila de A **no cambia**;
  - A y el superadministrador siguen recibiendo 200 con los mismos datos;
- no mezcla nada de Mobilink Driver;
- se revierte solo.

| # | PR | Rutas | Técnica | Prioridad |
|---|---|---|---|---|
| 1 | `aislamiento-colas` · **#875, preparado** | `GET /assistances/queues` | Filtro por `centroDe(req)`, como el tablero en el #869 | **Crítica**: datos personales en la pantalla principal |
| 2 | `aislamiento-tarificacion` · **#876, preparado** | 7 rutas `/pricing/:id*` | `deMiCentro` (el `:id` es la asistencia) | **Alta**: escritura, costes y márgenes |
| 3 | `aislamiento-asignaciones` | `/assignments/:id/accept` y `/reject`; `/provider/offers/:id/*` para roles no proveedor; `GET /provider/offers` | Guarda nueva `asignacionDeMiCentro` (asignación → asistencia → centro) | **Alta**: escritura que cambia el taller, bloquea la tarifa y avisa al partner |
| 4 | `aislamiento-clientes-autorizaciones` | `PATCH /clients/:id`, `PATCH /authorizations/:id`, contactos de cliente | Filtro por centro en el `UPDATE`, como ya hace `GET /clients/:id` | **Alta**: clientes y autorizaciones |
| 5 | `aislamiento-whatsapp` | `/whatsapp-capture/:id*`, `/start` | Guarda por la asistencia de la sesión; las de `job_id` del core, solo superadmin. **Decisión de producto** para las sesiones sin asistencia | **Alta**: mensajes y datos personales |
| 6 | `aislamiento-informes-incidencias` | `GET /reports/:kind` (5 informes), `/incidents*`, `/stats/overview` y `/stats/providers` | Filtro por centro en cada consulta | Media-alta |
| 7 | `aislamiento-fugas-leves` | `GET /providers/:id`, `/workshops/:id/mobile-units` y `/operators`, `GET /mobile-units`, alertas, `/tariffs/versions/:id/check` y validación de ids de zona, franja y suplemento | Recortar campos de otras centrales | Media |
| 8 | `gobierno-red-comun` | Catálogos, KPIs, `PATCH /providers/:id`, `PATCH /workshops/:id`, PIN Lite, técnicos, unidades | **Necesita decisión de negocio**: solo superadmin, o exigir una autorización activa con esa empresa | Media (alta el PIN Lite) |

## Decisiones que necesita (antes de los PR 5 y 8)

1. Las sesiones de captura de WhatsApp sin asistencia: ¿son de la red o de una
   central? Si son de una central, hace falta una columna nueva (migración
   versionada).
2. ¿Quién edita la red común (talleres, empresas, unidades, catálogos, PIN
   Lite)? Propuesta: solo superadmin, o la central con una autorización
   activa con esa empresa.
3. `/workshops/:id/kpis`: ¿rendimiento del taller en toda la red o «mi
   rendimiento con este taller»?

## Fuera de aislamiento, anotado

- `/pricing/:id/tire` devuelve el margen a un operador, que no tiene `ver_margen`. **No se corrige en el PR 2**: cambiaría lo que ve hoy el operador con sus propias asistencias. Necesita decisión.
- Fotos y eventos de unidades no respetan `sharedWithCentral`.
- `liteCode` sale en `GET /workshops/:id` y `/providers/:id/workshops`.
