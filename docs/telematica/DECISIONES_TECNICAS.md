# Decisiones técnicas

Registro de las decisiones de la Fase 1, con el porqué. Cada una puede
revisarse; las que necesitan vuestra confirmación están marcadas **[abierta]**.

## 1. Tablas: solo las de esta fase

La Fase 0 proponía 24 tablas. La Fase 1 crea **cinco** y el registro de
migraciones. Cada una se justifica por algo que el receptor necesita hoy.

| Tabla | Para qué la necesita la Fase 1 | Particionada | Quién escribe |
|---|---|---|---|
| `tel_migraciones` | Saber qué migraciones de Telemática están aplicadas y negarse a arrancar si falta alguna | No | Las migraciones |
| `tel_dispositivos` | La lista de equipos autorizados: sin ella cualquier IMEI entraría | No | Administración (a mano en la Fase 1) |
| `tel_conexiones` | Diagnóstico: quién conectó, desde qué IP, por qué se cerró, intentos rechazados | No (volumen bajo) | Receptor |
| `tel_paquetes` | El paquete tal cual llegó, para auditar y reprocesar, y la **cola** del procesador | Sí, por `recibido_en` | Receptor |
| `tel_registros` | Los registros decodificados, con la clave que deduplica | Sí, por `momento` | Receptor |
| `tel_estado_actual` | Una fila por equipo con lo último: el diagnóstico y el futuro panel no tienen que buscar en millones de registros | No | Receptor |

Aplazadas, con motivo:

| Tabla | Por qué no ahora | Cuándo |
|---|---|---|
| `tel_asignaciones` | Asignar equipo ↔ vehículo solo hace falta para interpretar los datos por vehículo, y eso lo hace el procesador. El receptor no la necesita. Diseño ya decidido: el vehículo **no se copia** en cada registro; se resuelve por el rango `[desde, hasta)` de la asignación vigente en la hora del registro, así que una asignación corregida corrige el histórico | Fase 2 |
| `tel_avl_catalogo` | El catálogo es un fichero versionado (`server/telematica/catalogo/`), con pruebas y revisable en un PR. En una tabla podría cambiarse sin dejar rastro. Si el panel necesita consultarlo con SQL, se volcará a una tabla desde el fichero | Cuando lo pida el panel |
| `tel_km_observaciones` | Necesita asignaciones | Fase 3 (`KILOMETRAJE_PARALELO.md`) |
| TPMS, EBS, comandos, instalaciones | Fuera del alcance de la Fase 1 | Sus fases |

## 2. Identidad de un registro y deduplicación

Clave primaria de `tel_registros`: `(dispositivo_id, momento, huella)`.

- `momento` es la hora del equipo y también la clave de partición. Por eso la
  clave única funciona **entre particiones**: PostgreSQL exige que la clave
  única de una tabla particionada incluya la columna de partición, y un
  registro repetido siempre cae en la misma partición que el original.
- `huella`: 16 primeros bytes del SHA-256 de los bytes del registro, guardados
  como `uuid`. Dos registros distintos con la misma hora (un evento y un
  periódico en el mismo milisegundo) no chocan.
- Inserción con `ON CONFLICT DO NOTHING`. El ACK cuenta todos los registros del
  paquete, también los repetidos: si no, el equipo los reenviaría sin fin.

Alternativa descartada: particionar por `recibido_en`. Un reenvío días después
caería en otra partición y la clave no podría detectarlo sin una tabla de
huellas aparte.

## 3. El ACK, después del COMMIT

Los registros, el paquete y el estado se escriben en una sola transacción. El
ACK sale cuando el COMMIT ha vuelto. Si algo falla, no hay ACK y se cierra la
conexión: el equipo conserva sus registros y los reenvía. Probado con un
almacén que falla a propósito y con uno que retiene la transacción: no sale
ACK hasta el COMMIT y, al reconectar, no se pierde nada
(`receptor.integration.test.ts`).

## 4. La cola: `FOR UPDATE SKIP LOCKED`, no un cursor

El encargo pide que el procesamiento no pueda perder registros. Un cursor
(«procesado hasta la fila X») pierde filas cuando dos transacciones confirman
fuera de orden: la que confirma después puede tener un identificador menor
que el cursor ya avanzado.

Por eso la cola es el propio `tel_paquetes.estado_proceso`:

```sql
select id, recibido_en from tel_paquetes
 where estado_proceso = 'pendiente'
   and (proximo_intento_en is null or proximo_intento_en <= now())
 order by recibido_en
 limit 100
 for update skip locked;
```

Cada paquete se marca `hecho` o `error` (con `intentos` y
`proximo_intento_en`) en la misma transacción en la que se procesa. Es el
patrón que ya usa Mobilink en `server/cash/erp/worker.ts` y en el
`IntegrationWorker` del Hub. No añade infraestructura. El índice parcial
`tel_paquetes_cola_idx` solo contiene los pendientes. El procesador es de la
Fase 2; la prueba de que la cola reparte sin repetir ni perder está en
`esquema.integration.test.ts`.

## 5. Particiones

- Mensuales, nombre `tel_registros_aAAAAmMM`. Una partición `_resto` por
  defecto recoge lo que no tenga partición (horas absurdas, meses futuros).
- `tel_asegurar_particiones(meses)` crea las de los próximos meses. La llama el
  receptor al arrancar y cada 12 horas, con un cerrojo consultivo para que dos
  instancias no choquen. Es `SECURITY DEFINER`: el receptor puede crear
  particiones sin ser propietario de las tablas.
- Al crear un mes, la función mueve a él las filas que hubieran caído en
  `_resto`. Hoy no hay métrica de lo que queda en `_resto`: está en
  `PENDIENTES.md`.
- Cada partición nueva se crea con RLS y sin permisos para `anon` ni
  `authenticated` (Supabase concede permisos por defecto a las tablas nuevas).
- Alternativa: `pg_cron` (está en producción, 1.6.4) llamando a la misma
  función. Opcional: ver `DESPLIEGUE.md`. `pg_partman` no está instalado y no
  hace falta.
- La retención no está decidida (`FASE_0_1_REVISION_TECNICA.md` §8). Cuando lo
  esté, borrar un mes será `drop table` de su partición.

## 6. Paquete con CRC correcto pero ilegible **[abierta]**

Hoy: se guarda una muestra, **no se confirma** y se cierra la conexión. Si el
equipo insiste, lo reenviará y no avanzará nunca: es intencionado, porque
señala un fallo nuestro (códec que no entendemos) y se ve en las métricas.

Alternativa: confirmarlo después de guardar el bruto, para reprocesarlo cuando
se corrija el decodificador. Ventaja: el equipo no se atasca. Inconveniente:
se confirma algo que no sabemos leer. Necesito que elijáis.

## 7. Valores de E/S crudos

El receptor guarda cada valor sin signo y sin multiplicador, agrupado por su
tamaño en el cable (`{"1":{…},"2":{…},"4":{…},"8":{…},"x":{…}}`). El tamaño
hace falta para el signo. Así una corrección del catálogo (como la del AVL 67)
reinterpreta todo el histórico sin tocar un registro.

## 8. Migraciones

Convenciones de Mobilink que se respetan: SQL en `supabase/migrations/`,
idempotente, aplicado a mano por vosotros. Lo nuevo:

- **Subcarpeta numerada** `supabase/migrations/telematica/NNNN_nombre.sql`, como
  `self_storage/`. Números consecutivos; nunca se reutiliza ni se edita una
  migración aplicada: se añade otra.
- **Registro de aplicadas:** `tel_migraciones`. Cada fichero empieza con
  `select tel_exigir_migracion(N-1)` (falla si falta la anterior: dependencias)
  y termina con `select tel_registrar_migracion(N, 'nombre')`.
- **Verificación de versión:** el receptor comprueba al arrancar que están
  todas las que necesita (`ESQUEMA_REQUERIDO` en `server/telematica/esquema.ts`)
  y, si no, sale con código 78 sin abrir el puerto.
- **No destructivas:** solo `create … if not exists`, `add constraint` dentro de
  comprobaciones y `drop policy if exists` antes de recrear la misma política.
  Ningún `drop table` ni `drop column`. Aplicar dos veces no cambia nada
  (probado).
- **Pruebas:** en local con PostgreSQL 16 y en la CI con 16 y 17
  (`.github/workflows/tests-telematica.yml`). Producción es 17.6. En la CI, un
  job aplica los ficheros con `psql` tal y como se aplicarán a mano.
- Procedimiento de aplicación y de recuperación: `DESPLIEGUE.md`.

## 9. Configuración

Todo por variables de entorno `TEL_*`; ningún secreto en el código. El
receptor no lee `DATABASE_URL` a propósito, para que no pueda arrancar por
error con la conexión administrativa de Mobilink. Lista completa en
`DESPLIEGUE.md`.

## 10. Lo que no se ha tocado

Ninguna tabla existente, `server/index.ts`, `server/db.ts`,
`tc_vehiculos.km_actual`, el Integration Hub ni las apps. El único fichero de
Mobilink modificado es `tsconfig.server.json` (para que la CI compruebe los
tipos del módulo nuevo) y `.gitignore`.
