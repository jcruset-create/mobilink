# Assist · herramienta de revisión de asistencias sin taller

Complementa al PR #871, que corrige las asistencias **nuevas** cuando el taller
es inequívoco. Esta herramienta es para las **históricas** sin `tallerId` (136
en producción el 05/12/2026). **No modifica nada sola**: solo escribe cuando un
administrador confirma, asistencia a asistencia, con un motivo.

## Dónde

Panel → Asistencias → **Talleres** → sección «Asistencias sin taller», al
final de la página. Solo la ven los **administradores**
(`requireAdminRole`). A un supervisor, el servidor le contesta 403 y la
sección no se pinta.

## Qué enseña

Una fila por asistencia sin taller, con:

- número, fecha, matrícula y dirección (ni teléfonos ni datos del conductor);
- el técnico y el taller de su ficha, y la furgoneta y su taller (las
  **evidencias**);
- la **propuesta** y el **grado de certeza**:

| Clase | Regla | En pantalla |
|---|---|---|
| A, alta | Técnico y furgoneta del mismo taller | Tabla, **marcadas** como propuesta |
| B, media | Solo una de las dos evidencias | Revisión una a una |
| C, conflicto | Técnico y furgoneta de talleres distintos (sin propuesta) | Revisión una a una |
| D, sin evidencia | Ninguna | Revisión una a una |

Las reglas son las del informe de la Fase 1.2
(`docs/assist-taller-de-asistencias.md` en el PR #871).

## Qué hace

- **Clase A**: «Revisar y asignar las N marcadas…» abre una confirmación que
  dice cuántas y a qué taller, y exige un motivo. Hasta confirmar no se
  guarda nada. Se puede desmarcar cualquiera.
- **B, C y D**: «Revisar» en cada una. Se elige el taller (propuesto, o
  cualquier taller activo) y se escribe el motivo. «Confirmar asignación».
- **Deshacer**: en «Asignadas con esta herramienta», con motivo.

## Garantías (comprobadas por prueba)

- `UPDATE … WHERE id = $1 AND "tallerId" IS NULL`: nunca pisa un taller ya
  puesto. Repetir da 409 y no cambia nada.
- Exige `confirmar: true`, un motivo de 5 a 500 caracteres y un taller
  **activo**.
- La asignación y su línea en `app_auditoria` van en la **misma
  transacción**. Esa línea guarda usuario, fecha, taller, motivo, clase,
  propuesta, si coincide con la propuesta y las evidencias vistas.
  `app_auditoria` ya existía y es inmutable: **no se crea ninguna tabla**.
- Deshacer solo funciona sobre lo que asignó esta herramienta, y solo si el
  taller sigue siendo el asignado. Si alguien lo cambió después, da 409. Deja
  su propia línea de auditoría.
- No toca el técnico, la furgoneta, el estado ni `updatedAtMs`.
- Las asignaciones en bloque son una petición y una transacción por
  asistencia: si una falla, las demás no se deshacen y el resultado lo dice.

## Pruebas

- `server/assist/asistenciasSinTaller.http.integration.test.ts`: 14 pruebas
  contra la base de pruebas. Cubren clasificación, solo administradores, la
  lista sin teléfonos, confirmación y motivo, taller inactivo, no pisar,
  traza, asignar distinto de la propuesta, deshacer, deshacer dos veces, no
  deshacer lo ajeno y no deshacer si cambió.
- En navegador (Playwright, escritorio) contra el servidor real y la base de
  pruebas: la pantalla carga, la propuesta A sale marcada, el botón de
  confirmar está desactivado sin motivo, y se ha probado asignar una con
  traza y deshacerla.

## En producción

- **Desplegar esta herramienta no cambia ninguna asistencia.**
- Usarla sí: cada confirmación escribe. Las 132 de clase A **no se asignan**
  sin que un administrador las confirme expresamente, y las 4 restantes
  (1 B y 3 D: ids 199, 97, 98 y 137) se revisan una a una.

## Reversión

- **De una asignación**: «Deshacer» en la propia pantalla.
- **De la herramienta**: revertir el PR. Quita la sección y las tres rutas
  (`GET /api/assist-sin-taller`, `POST …/:id/asignar` y `POST
  …/:id/deshacer`). Lo ya asignado se queda asignado y su traza sigue en
  `app_auditoria`.
