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
