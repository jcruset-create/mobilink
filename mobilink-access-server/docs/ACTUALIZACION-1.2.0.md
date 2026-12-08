# Despliegue de las correcciones de laboratorio (pasarela 1.2.0 + migración 0020)

> **Instrucciones preparadas, NO ejecutadas.** Cada paso con ⛔ necesita tu autorización expresa. El dispositivo sigue en **LABORATORIO**, sin cerradura. No se activa DOUT1, no se sincronizan teléfonos de clientes y no se tocan las listas del router.

## Orden

1. **Supabase**: migración 0020 (o dejar que la aplique Render al arrancar; ver S2).
2. **Render**: merge del PR y despliegue de la app.
3. **VPS**: pasarela 1.1.0 → 1.2.0.

La app nueva funciona con la pasarela 1.0.0/1.1.0 (los campos nuevos de la pasarela son opcionales), y la pasarela 1.2.0 con la app anterior. Se pueden desplegar en cualquier orden; este es el recomendado.

## PANEL DE SUPABASE

### S1 · Comprobación previa (solo lectura)

SQL Editor → pega `mobilink-access-server/docs/sql/verificar-0020.sql` → Run.

- **Debe salir:** `todo_ok: false`, `tabla: false`, `stage_0019: true` (comprobado el 8/12/2026 por consulta de solo lectura).
- **Si `stage_0019` es `false`:** falta la 0019. Para aquí.

### S2 · ⛔ Migración 0020

Pega **entero** `supabase/migrations/self_storage/0020_accesos_incidencias.sql` → Run.

- No es destructiva: crea una tabla nueva con sus índices, con RLS y sin permisos para `anon` ni `authenticated`. No toca datos existentes.
- Es idempotente. Si no se pega a mano, el servidor la aplica sola al arrancar tras el despliegue (como las demás de `self_storage`).
- **Vuelta atrás** (solo si hiciera falta, tras exportar la tabla): `DROP TABLE IF EXISTS self_storage_access_incidents;`. La versión anterior de la app no la usa.

### S3 · Verificación

Vuelve a pegar `verificar-0020.sql`. **Debe salir:** `todo_ok: true`, `indices_invalidos: 0`.

## PANEL DE RENDER

### R1 · ⛔ Merge del PR y despliegue

Con la CI verde y el diff contra `main` revisado. Render → Events: el despliegue del merge en **Live**, sin `No se ha podido preparar el esquema de Self Storage` en Logs.

**Vuelta atrás:** Events → deploy anterior → Rollback. La tabla de incidencias puede quedarse (no molesta).

### R2 · Comprobación en el panel (solo mirar)

- La tarjeta de «Mobilink - Puerta 01» enseña: estado actual, última comprobación correcta, pasarela, incidencias activas, última apertura con su modo y su latencia.
- El `last_error` antiguo que tiene hoy el dispositivo sale en gris como **resuelto** (el equipo está en línea después), no en rojo.
- «Probar conexión» dice la capa si algo falla.
- «Sincronizar (ver plan)» enseña la vista previa. **No confirmar** ninguna sincronización (está prohibido tocar las listas reales sin autorización).
- Variables de entorno: ninguna nueva.

## UBUNTU VPS

### V1 · Estado actual (solo lectura)

```bash
sudo mobilink-access listo
sudo bash /opt/mobilink-access-server/actual/deployment/actualizar.sh --lista
```

- **Debe salir:** LISTO, con la versión instalada (1.0.0 o 1.1.0) y el modo.

### V2 · ⛔ Actualizar a la 1.2.0

Con el código del commit del merge descargado como en [GUIA-VPS.md](GUIA-VPS.md), paso 11:

```bash
sudo COMMIT=<COMMIT> bash "$ORIGEN/deployment/actualizar.sh"
sudo mobilink-access listo            # LISTO · 1.2.0 · el mismo modo que antes
sudo mobilink-access diagnostico config
sudo mobilink-access diagnostico registro
```

- No cambia la configuración: `/etc/mobilink-access` y `/var/lib/mobilink-access` no se tocan. El modo sigue siendo el que era.
- `diagnostico registro`: las líneas antiguas salen como «de versiones sin cadena»; no es un error.
- **Si falla:** `actualizar.sh` vuelve sola a la anterior si `/health` no contesta. A mano: `actualizar.sh --volver`.

### V3 · Medir la latencia con la 1.2.0 (solo lectura; no activa la salida)

```bash
sudo mobilink-access diagnostico latencia reus-puerta-01 20
```

Apunta cuántas consultas reutilizaron la conexión TLS y la mediana de cada grupo. Es lo que decide el siguiente paso de [LATENCIA.md](LATENCIA.md) y de [MIGRACION-UE.md](MIGRACION-UE.md).

## Lo que queda pendiente de verificar a mano (no lo dan por bueno las pruebas automáticas)

- **Doble clic** en «Abrir puerta» en un navegador real, comprobado por otra persona (INC-07).
- La **apertura física** de la puerta: sin sensor no se puede verificar desde Mobilink.
- La clasificación por capas con **fallos reales** (pasarela parada, túnel caído, VPN caída), con autorización: [CHECKLIST-PRODUCCION.md](CHECKLIST-PRODUCCION.md).
