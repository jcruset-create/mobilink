# Assist · asistencias sin taller (`tallerId`): diagnóstico, corrección y propuesta

## Situación en producción

Consulta de solo lectura del 05/12/2026:

| | Asistencias | La última |
|---|---|---|
| Con taller 1 | 84 (78 del panel, 6 de Central) | 27/07/2026 |
| Sin taller | 136 (129 del panel, 7 de Central) | 05/12/2026 |

- Talleres (`assist_talleres`): 2.
- **`assist_panel_users`: vacía.** No hay ningún usuario con taller fijo ni
  ningún administrador definido por esa tabla. Hoy todo el mundo entra como
  superadministrador o con el token del panel y **ve todas las asistencias**.
  Que falte el taller no oculta nada a nadie todavía.
- Técnicos con taller: 9 (4 sin taller). Furgonetas: 6 en el taller 1, 4 en el 2 y 4 sin taller.
- De las 136 sin taller, 132 tienen un técnico con taller y 130 una furgoneta
  con taller.

## Por qué se crean sin taller

Solo hay dos caminos que crean asistencias en `roadside_assistances`:

1. `POST /api/roadside-assistances` (panel): el `INSERT` no lleva `tallerId`.
2. `injectIntoCore` (`connect/service.ts`, cuando Central manda la asistencia a
   Assist): tampoco. Pone `workshopId` (el texto heredado), no el taller.

Las 84 con taller son todas anteriores al 28/07: lo más probable es una
carga única al introducir el multitaller. El historial de git de este clon no
llega tan atrás para confirmarlo.

## Qué se corrige en este PR (regla inequívoca)

Al crear desde el panel, **si quien crea tiene un taller fijo y no es
administrador**, la asistencia es de su taller. Es el único taller en el que
puede trabajar; sin esto, la asistencia desaparece de su lista en cuanto la
crea.

- Administrador, superadministrador o token del panel: sin taller, como hoy.
  No se adivina.
- Hoy **no tiene ningún efecto en producción**, porque no hay usuarios con
  taller fijo. Evita el problema el día que se den de alta.
- No se toca ninguna asistencia existente.
- La creación desde Central no se toca: no hay una regla inequívoca (ver más
  abajo).

## Qué NO se decide aquí (propuesta para aprobar)

### Cuándo y de dónde debe salir el taller en el resto de casos

| Caso | Fuente candidata | Por qué no es inequívoca |
|---|---|---|
| Admin crea desde el panel | El selector de taller del panel (`?tallerId=`) | Hoy no viaja en el alta; habría que añadirlo al formulario |
| Central → Assist | `connect_workshops.coreWorkshopId` | Es el `workshopId` de texto heredado, sin correspondencia con `assist_talleres` |
| Al asignar técnico o furgoneta | `techs.tallerId` / `roadside_vehicles.tallerId` | Un taller puede prestar técnico o furgoneta a otro |

**Propuesta:** un campo «Taller» obligatorio en el alta del panel cuando haya
más de un taller y el usuario sea administrador (por defecto, el del selector),
y una tabla de correspondencias `connect_workshops` → `assist_talleres` para
Central.

### Quién ve las que no tienen taller

Hoy, con la tabla de usuarios vacía, las ve todo el mundo. Cuando se den de
alta usuarios con taller fijo, **no las verán**: la lista y Mobilink Driver
aplican «solo tu taller». **Propuesta:** solo administradores, más una bandeja
«Sin taller» para asignarlas.

### Regularizar las 136 antiguas (sin actualización masiva automática)

1. **Informe de solo lectura** con las 136: técnico, furgoneta y el taller de
   cada uno, señalando las que coinciden (técnico y furgoneta del mismo
   taller) y las que no.
2. **Revisión humana**: el responsable confirma el taller en las que coinciden
   y decide a mano las demás.
3. **Migración versionada** con la lista confirmada de ids, que el usuario
   pega a mano: `UPDATE … SET "tallerId" = X WHERE id = ANY(…) AND "tallerId"
   IS NULL`. Idempotente, sin tocar las que ya tienen taller, y anotada en el
   diario.

### Multiempresa

`assist_talleres` cuelga de la empresa. La regla de este PR solo usa el
taller del propio usuario, así que no cruza empresas. Asignar por técnico o
furgoneta podría hacerlo si se prestan entre empresas: es otro motivo para no
asignar automáticamente.

## Fase 1.2: informe de posibles asignaciones (solo lectura, 05/12/2026)

Consulta de solo lectura contra producción. **No se ha modificado ninguna
asistencia.** Solo se sacan ids, sin datos personales.

### Evidencias disponibles y grado de certeza

| Evidencia | Fiabilidad | Comentario |
|---|---|---|
| Taller del técnico asignado (`techs.tallerId`, por `assignedTechName`) | Media | Un técnico puede atender una asistencia de otro taller |
| Taller de la furgoneta (`roadside_vehicles.tallerId`, por Webfleet o nombre) | Media | Una furgoneta se puede prestar |
| **Técnico y furgoneta del mismo taller** | **Alta** | Las dos evidencias independientes coinciden |
| Usuario que la creó | — | No sirve hoy: `assist_panel_users` está vacía |
| Origen Central (`origen = central`) | — | No dice el taller (ver la tabla de correspondencias propuesta) |

Clases:

- **A alta**: técnico y furgoneta del mismo taller.
- **B media**: solo hay una de las dos evidencias.
- **C conflicto**: técnico y furgoneta de talleres distintos.
- **D sin evidencia**: no hay ninguna de las dos.

### Resultado

| Clase | Taller propuesto | Asistencias | Ids |
|---|---|---|---|
| A alta | 1 | 132 | 85,86,87,88,89,90,91,92,93,94,95,96,99,100,101,102,103,104,105,106,107,108,109,110,111,112,113,114,115,116,117,118,119,120,121,122,123,124,125,126,127,128,129,130,131,132,133,134,135,136,138,139,140,141,142,143,144,145,146,147,148,149,150,151,152,153,154,155,156,157,158,159,160,161,162,163,164,165,166,167,168,169,170,171,172,173,174,175,176,177,178,179,180,181,182,183,184,185,186,187,188,189,190,191,192,193,194,195,196,197,198,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215,216,217,218,219,220 |
| B media | 1 | 1 | 199 |
| D sin evidencia | - | 3 | 97,98,137 |

No hay ningún caso de conflicto. Hoy todo apunta al taller 1. Es coherente
con que las 84 que ya tienen taller son todas del 1.

## Herramienta administrativa de revisión y asignación (diseño, sin implementar)

**Dónde.** Panel de Assist → Configuración → «Asistencias sin taller». Solo
para administradores (`esAdmin` o superadministrador).

**Qué enseña.** Una fila por asistencia sin taller, con:

- fecha, matrícula, cliente, técnico y furgoneta;
- la **propuesta** y su **clase** (A, B, C o D);
- la evidencia: «técnico → taller 1», «furgoneta → taller 1».

Filtros por clase. Las de clase A salen marcadas por defecto; las demás, no.

**Qué hace.**

- «Asignar seleccionadas al taller X» o «Asignar esta a…» (desplegable de
  talleres activos).
- Cada asignación es un `UPDATE … SET "tallerId" = X WHERE id = $1 AND
  "tallerId" IS NULL` en su propia transacción. Nunca pisa un taller ya
  puesto, y repetirla no hace nada.
- Exige confirmación con el número de asistencias y el taller.

**Trazabilidad.** Cada asignación deja:

- una línea en el diario común (`assistance_events`) con quién, cuándo, el
  taller, la clase y la evidencia;
- un registro en `app_auditoria` (`registrarAuditoria`) con la acción
  `assist.taller_asignado`.

**Deshacer.** Desde la misma pantalla, «Quitar taller» en las asignadas por
esta herramienta en las últimas 24 h. Queda registrado igual.

**No hace.**

- No asigna nada sola.
- No toca las que ya tienen taller.
- No cambia el técnico, la furgoneta ni el estado.
- No se ejecuta en producción sin la autorización de esta propuesta.

**Alternativa sin herramienta (una sola vez).** Una migración versionada con
los 132 ids de clase A, que el usuario pega a mano tras revisarlos, con la
misma condición `"tallerId" IS NULL` y una línea en el diario por asistencia.
Las clases B y D quedan para decidir a mano.
