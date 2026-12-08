# Migración 0019 y despliegue de la app (PR #893)

Orden exacto para llevar a producción la parte de Mobilink (Render + Supabase) de este PR **sin que ninguna petición encuentre columnas que faltan**. Nada de esto se ha ejecutado. Cada paso marcado con ⛔ necesita autorización expresa.

## Lo que hay hoy en producción

Consultado en solo lectura el 7/12/2026:

| Comprobación | Resultado |
|---|---|
| Migración 0018 (`gateway_key`, `gateway_door_key`, `simulation`, `status`) | Aplicada |
| Migración 0019 (`stage`, `last_latency_ms`, `client_request_id`, restricciones e índices) | **No aplicada** |
| Dispositivos, salidas, puertas, eventos de acceso y accesos temporales | **0 en todos** |

## Qué hace la 0019

`supabase/migrations/self_storage/0019_accesos_laboratorio.sql`:

- `self_storage_devices.stage text NOT NULL DEFAULT 'lab'`, con un CHECK para que solo valga `lab` o `production`;
- `self_storage_devices.last_latency_ms integer NULL`, con un CHECK de 0 a 600 000;
- `self_storage_access_events.client_request_id uuid NULL`, con un índice único parcial `(empresa_id, client_request_id)`;
- un índice parcial para las aperturas fallidas.

Revisión:

- **No destructiva.** Solo añade cosas. No borra, no renombra y no cambia tipos.
- **Idempotente.** Se ha aplicado dos veces sobre una base igual que producción (0001 a 0018): la segunda pasada no hace nada.
- **Compatible con el código actual de `main`.** Las columnas nuevas tienen valor por defecto o admiten NULL, así que las consultas e inserciones de hoy funcionan igual.
- **Bloqueos.** `ALTER TABLE … ADD COLUMN` con un valor por defecto constante no reescribe la tabla en PostgreSQL ≥ 11. Los índices se crean sobre tablas vacías. El bloqueo dura milisegundos.
- **El valor por defecto `lab`.**
  - **Dispositivos que ya existen:** ninguno. No cambia nada para nadie.
  - **Dispositivos que se creen después:** nacen en laboratorio. Ningún cliente puede usarlos hasta que alguien los pase a producción a propósito, y ese cambio pide confirmación y queda auditado. Es lo que se busca.
  - **Ojo:** el código **anterior** no sabe qué es `stage`. Un dispositivo dado de alta con el código viejo, entre la migración y el despliegue, quedaría en `lab` en la base pero **abierto a clientes** mientras siga el código viejo. Por eso: **no dar de alta dispositivos hasta que el código nuevo esté desplegado** (paso 5).

## Render despliega solo, y aplica las migraciones al arrancar

- `render.yaml`: `autoDeploy: true`, `branch: main`. **Un merge a `main` despliega.** Hay que confirmarlo en el panel de Render: Settings → Build & Deploy → Auto-Deploy.
- Al arrancar, el servidor ejecuta en orden todos los `.sql` de `supabase/migrations/self_storage/` (`server/self-storage/schema.ts`): cada fichero en su transacción y con un cerrojo consultivo.
- Si una migración falla al arrancar, **el servidor arranca igualmente** (`prepararEsquema` solo deja el error en el registro).

Con esto, mergear sin migrar antes tiene un riesgo: si la aplicación automática de la 0019 fallara (permisos, cerrojo, tiempo), el código nuevo arrancaría sin las columnas y las pantallas de accesos darían error 500. **Por eso la migración va primero, aplicada a mano y comprobada**: cuando arranque el código nuevo, la aplicación automática no tiene nada que hacer.

## Orden exacto

| # | Dónde | Qué | Cómo se comprueba |
|---|---|---|---|
| 1 | Supabase, SQL Editor | **Comprobación previa** (solo lectura): pega `mobilink-access-server/docs/sql/verificar-0019.sql` | `todo_ok: false` y `dispositivos: 0`. Si `todo_ok` ya es `true`, la migración ya está: salta al 3 |
| 2 | Supabase, SQL Editor ⛔ | **Migración**: pega `supabase/migrations/self_storage/0019_accesos_laboratorio.sql` **completa** y ejecuta | «Success. No rows returned» |
| 3 | Supabase, SQL Editor | **Verificación**: vuelve a pegar `verificar-0019.sql` | `todo_ok: true`, `indices_invalidos: 0` |
| 4 | GitHub ⛔ | **Merge del PR #893**, con la CI verde sobre el commit de código y el diff contra `main` revisado (CLAUDE.md §4) | El PR queda «Merged» |
| 5 | Render | Esperar al **despliegue automático**. Events → el deploy del commit del merge en «Live» | Logs: **no** aparece `No se ha podido preparar el esquema de Self Storage`. El panel de Mobilink carga Control de accesos |
| 6 | Render | Variables de la pasarela (`ACCESS_GATEWAY_*`), **solo** cuando la pasarela esté publicada ([RENDER-VPS.md](RENDER-VPS.md)). Guardar variables provoca un despliegue nuevo | Control de accesos enseña «SIMULACIÓN» y las claves de la pasarela |
| 7 | Mobilink | Alta del dispositivo **en laboratorio** ([asistente](INSTALACION-PUERTA-01.md), sección «Panel de Mobilink») | Distintivo LABORATORIO |

La pasarela del VPS es independiente de esta secuencia: se puede instalar y probar en simulación (pasos U1 a U9 del asistente) antes, durante o después.

## Si algo sale mal

Ninguna recuperación borra datos.

| Situación | Qué hacer |
|---|---|
| El paso 2 da error a medias | La migración es idempotente: se corrige la causa (por ejemplo, un tiempo de espera) y **se vuelve a ejecutar entera**. El paso 3 dice qué falta |
| `indices_invalidos` > 0 | Un índice quedó inválido (creación interrumpida). Se borra **ese índice** (`DROP INDEX IF EXISTS <nombre>`; un índice no guarda datos) y se repite el paso 2. Con autorización |
| El despliegue nuevo falla o da errores | En Render, Events → el deploy anterior → **Rollback**. El código anterior funciona con las columnas nuevas, así que **no se toca la base**. Mientras tanto, no se dan de alta dispositivos |
| Se pasó un dispositivo a producción por error | En el panel: Editar → Etapa → Laboratorio (queda auditado) **y** `etapa: "laboratorio"` en el registro del VPS (`sudo systemctl restart mobilink-access-server`). Los clientes dejan de abrir desde la app al momento |
| Hay que «deshacer» la 0019 | **No se deshace.** Las columnas nuevas no molestan al código anterior. Quitarlas sería destructivo (se pierde la etapa y el historial de identificadores) y además la aplicación automática las volvería a crear al arrancar. Si alguna vez hiciera falta, iría en una migración versionada nueva, revisada y con copia previa |
| Render no despliega solo (auto-deploy apagado) | Manual Deploy → «Deploy latest commit» después del merge |
