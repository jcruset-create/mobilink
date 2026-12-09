# Despliegue de las correcciones de laboratorio (pasarela 1.2.0 + migración 0020)

> **Instrucciones preparadas, NO ejecutadas.** Cada paso con ⛔ necesita tu autorización expresa. El dispositivo sigue en **LABORATORIO**, sin cerradura. No se activa DOUT1, no se sincronizan teléfonos de clientes y no se tocan las listas del router.

## Orden

1. **Supabase**: migración 0020 (o dejar que la aplique Render al arrancar; ver S2).
2. **Render**: merge del PR y despliegue de la app.
3. **VPS**: pasarela 1.0.0 → 1.2.0 (directa), con la copia previa V0.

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

## UBUNTU VPS (de la 1.0.0 instalada a la 1.2.0)

La 1.2.0 se instala **directamente** sobre la 1.0.0 (no hace falta pasar por la 1.1.0). Cambios que afectan a la actualización:

| Qué | 1.0.0 | 1.2.0 | Qué hacer |
|---|---|---|---|
| Números cortos | `formato.permitirCortos` | `numerosCortos: {"cifras": [5]}`; `permitirCortos` se **rechaza** | V2 |
| Protegidos en el registro | Solo se comprueba que sean cifras | Se comprueban con las reglas del router: un corto de 5 cifras sin `numerosCortos` **no pasa** | V2 |
| `idempotencia.jsonl` | Sin modo guardado al empezar | Guarda el modo (`m`). Lee las líneas de la 1.0.0 tal cual | Nada (ver «Claves de idempotencia») |
| `operaciones-AAAA-MM.jsonl` | Sin cadena | Cadena de huellas en las líneas nuevas | Nada |
| `firmas-vistas.jsonl` | — | Mismo formato | Nada |
| Lanzador `mobilink-node` | `NODE` o el `node` del PATH | Igual, y avisa si ese Node no ejecuta TypeScript | Nada: el Node que hoy arranca la 1.0.0 vale (24.23.0 lo trae de serie) |
| Servicio systemd | — | Sin cambios | Nada |
| `/usr/local/bin/mobilink-access` | Sin `listo` | Con `listo` y `diagnostico registro`; lo instala `actualizar.sh` | Nada |

### V0 · ⛔ Copia previa (REQUISITO; preparada, no ejecutada)

Con la pasarela sin uso (nadie probando aperturas). No para el servicio.

```bash
# 1. Qué hay ahora (solo lectura)
sudo mobilink-access llamar GET /health                       # versión y modo
readlink -f /opt/mobilink-access-server/actual                   # carpeta de la 1.0.0
sudo bash /opt/mobilink-access-server/actual/deployment/actualizar.sh --lista
sudo sha256sum /etc/mobilink-access/dispositivos.json /etc/mobilink-access/pasarela.env /etc/mobilink-access/secretos.env

# 2. Copia completa: /etc/mobilink-access, /var/lib/mobilink-access (idempotencia,
#    firmas vistas, registro de operaciones), certificados y VPN. Lleva SECRETOS:
#    0600 de root en /var/backups/mobilink-access.
sudo /usr/local/sbin/mobilink-access-copia

# 3. Comprobar que se puede leer y que lleva lo importante
sudo bash -c 'f=$(ls -1t /var/backups/mobilink-access/pasarela-*.tar.gz | head -1); echo "$f"; tar -tzf "$f" | grep -E "dispositivos.json|idempotencia.jsonl|firmas-vistas.jsonl|operaciones-" '

# 4. Copia aparte del registro, para devolverlo tal cual si se vuelve a la 1.0.0
sudo cp -p /etc/mobilink-access/dispositivos.json /etc/mobilink-access/dispositivos.json.antes-1.2.0
```

- **Debe salir:** la ruta de la copia, y en el listado `dispositivos.json`, `idempotencia.jsonl`, `firmas-vistas.jsonl` y los `operaciones-…jsonl`. Si alguno de los dos últimos no existe todavía, es normal (no ha habido operaciones).
- Sacarla del VPS solo **cifrada** ([GUIA-VPS.md](GUIA-VPS.md), §12). No pegar su contenido en ningún chat.

### V1 · Comprobar el registro con el código NUEVO, sin instalar nada (solo lectura)

Con el código del commit del merge descargado en `$ORIGEN` (como en [GUIA-VPS.md](GUIA-VPS.md), §11):

```bash
sudo bash -c 'set -a; . /etc/mobilink-access/pasarela.env; . /etc/mobilink-access/secretos.env; set +a; cd "'"$ORIGEN"'" && runuser -u mobilink-access -- ./deployment/mobilink-node scripts/diagnostico.ts config'
sudo grep -n "permitirCortos\|numerosCortos" /etc/mobilink-access/dispositivos.json || echo "ni permitirCortos ni numerosCortos"
```

- **Configuración OK:** pasa a V3 (no hace falta V2).
- **«los números cortos ya no van en formato»** o **«es un número corto y este dispositivo no admite números cortos»**: hace falta V2.
- **Permiso denegado** al leer `$ORIGEN`: sáltalo; `actualizar.sh` hace la misma comprobación en V3 **antes** de cambiar nada.

### V2 · ⛔ Ajustar el registro (solo si V1 lo pide)

Solo hace falta si en `telefonosProtegidos` está el corto corporativo de 5 cifras o si el registro tiene `permitirCortos`. **No se toca ningún teléfono, ni aquí ni en el router.**

En `/etc/mobilink-access/dispositivos.json`, dentro de `reus-puerta-01`:

- quitar `"permitirCortos": …` de `formato`, si está;
- añadir, al mismo nivel que `telefonosProtegidos`:

```json
"numerosCortos": { "cifras": [5] },
```

- el corto, **entre comillas** en `telefonosProtegidos` (como el resto).

La 1.0.0 que sigue en marcha ignora `numerosCortos` y no relee el fichero hasta reiniciarse. Vuelve a lanzar V1: debe decir «Configuración OK».

### V3 · ⛔ Actualizar

```bash
sudo COMMIT=<COMMIT> bash "$ORIGEN/deployment/actualizar.sh"
sudo mobilink-access listo            # LISTO · 1.2.0 · el MISMO modo que antes (simulacion)
sudo mobilink-access diagnostico config
sudo mobilink-access diagnostico registro
```

- No cambia `pasarela.env` ni `secretos.env`: el modo sigue siendo SIMULACIÓN y la etapa del registro, laboratorio.
- `diagnostico registro`: las líneas de la 1.0.0 salen como «de versiones sin cadena»; no es un error.
- **Si falla:** `actualizar.sh` no cambia nada si la configuración no pasa, y vuelve sola a la 1.0.0 si `/health` no contesta en 20 s.

### V4 · Medir la latencia con la 1.2.0 (solo lectura; no activa la salida)

```bash
sudo mobilink-access diagnostico latencia reus-puerta-01 20
```

Apunta cuántas consultas reutilizaron la conexión TLS y la mediana de cada grupo. Es lo que decide el siguiente paso de [LATENCIA.md](LATENCIA.md) y de [MIGRACION-UE.md](MIGRACION-UE.md).

### Claves de idempotencia anteriores

- Duran **15 minutos**. Pasado ese tiempo desde la última apertura, el fichero ya no influye en nada.
- Una apertura que la 1.0.0 **terminó** se repite con su resultado y su modo de entonces (la 1.0.0 ya guardaba el modo en la respuesta).
- Una que quedó **a medias** (la pasarela se paró en mitad de la orden) contesta `INTERRUMPIDA` con modo `null` («desconocido» en el panel). No se repite nunca y no se le pone el modo actual.
- Una clave de la 1.0.0 usada para otra puerta o ruta se rechaza con 422.
- Para no depender de nada de esto: actualizar cuando lleve más de 15 minutos sin aperturas.

## Vuelta atrás sin perder operaciones ni historial

| Dónde | Cómo | Qué se conserva |
|---|---|---|
| **VPS** | `sudo bash /opt/mobilink-access-server/actual/deployment/actualizar.sh --volver` y, si se hizo V2, `sudo cp -p /etc/mobilink-access/dispositivos.json.antes-1.2.0 /etc/mobilink-access/dispositivos.json` + `sudo systemctl restart mobilink-access-server` | `/var/lib/mobilink-access` no se toca: la 1.0.0 lee el fichero de idempotencia de la 1.2.0 (ignora `m`) y el registro de operaciones (ignora `cadena`). Si todo fallara: la copia de V0 |
| **Render** | Events → el deploy anterior → **Rollback** | La base no cambia. El código anterior lee los eventos nuevos (usa `code` y `message`, que siguen) |
| **Supabase** | **No** se deshace la 0020: el código anterior no usa la tabla y se conserva el historial de incidencias. Solo si hiciera falta de verdad, exportarla antes y `DROP TABLE IF EXISTS self_storage_access_incidents` | Eventos de apertura, dispositivos y teléfonos: la 0020 no los toca |

## Mientras tanto (app actual en Render, sin #898)

El código que está hoy en Render manda al router los cambios de teléfonos que se hagan en «Gestionar teléfonos» **también en laboratorio** (es el INC-06). Mientras la pasarela siga en **SIMULACIÓN**, esas escrituras van al router simulado del VPS y no llegan al RUT241 real. Hasta desplegar #898: no dar de alta, importar ni retirar teléfonos en el panel, no pulsar «Sincronizar», y no pasar la pasarela a modo real.

## Lo que queda pendiente de verificar a mano (no lo dan por bueno las pruebas automáticas)

- **Doble clic** en «Abrir puerta» en un navegador real, comprobado por otra persona (INC-07).
- La **apertura física** de la puerta: sin sensor no se puede verificar desde Mobilink.
- La clasificación por capas con **fallos reales** (pasarela parada, túnel caído, VPN caída), con autorización: [CHECKLIST-PRODUCCION.md](CHECKLIST-PRODUCCION.md).
