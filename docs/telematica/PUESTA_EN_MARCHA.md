# Puesta en marcha del receptor en el VPS de OVH (piloto FMC650)

Procedimiento paso a paso, autorizado el 11 de diciembre de 2026 (bloques A a
D de `PRIMERA_CONEXION_REAL.md` §4, con condiciones). **Cada paso se da por
hecho solo cuando se ha comprobado**, no cuando se ha mandado. Columna
«Comprueba»: «Claude» = con la consulta de solo lectura a producción
(`scripts/consulta-prod.sh`); «Tú» = en el VPS, en Supabase o en el equipo.

Claude no tiene acceso SSH al VPS ni escribe en producción: los comandos los
ejecutas tú y me pegas la salida. **Nunca pegues en el chat** la contraseña de
la base, el contenido de `receptor.env` ni el `.cfg` del equipo.

## Datos del piloto

| | |
|---|---|
| Equipo | Teltonika FMC650, firmware 03.00.15 Rev:13 |
| IMEI | `864636067514394` (Configurator; dígito de control correcto). **Confirmar con la etiqueta antes del paso 6** |
| SIM | Orange España, APN `orangeworld` |
| Servidor | VPS OVH `139.99.44.60`, puerto **5027/tcp**, sin TLS (solo piloto) |
| Proyecto Supabase | `qhbtpebfkckzmtdcutvv` (producción) |
| Comandos Codec 12 | **Apagados** (`TEL_COMANDOS=0`) |

## Decisión del 12/12/2026: piloto en Singapur, después todo a la UE

El VPS de OVH está en Singapur. El piloto, con un solo equipo en banco, se hace
allí para no retrasar la primera conexión. Después se pasará **todo** a un VPS
en la UE, el receptor y la pasarela de Accesos, con su propia autorización de
contratación y su procedimiento (`mobilink-access-server/docs/MIGRACION-UE.md`
para Accesos). Ningún cliente se conecta al receptor de Singapur.

## Condiciones que se mantienen en todos los pasos

- No se modifica ni se reinicia `mobilink-access-server`. El receptor es un
  servicio aparte (`mobilink-telematica`), con su usuario, su puerto y topes de
  memoria y de procesos.
- Solo se autoriza el IMEI del piloto.
- No se toca `tc_vehiculos.km_actual`, ni Movertis, ni Webfleet.
- Ningún comando CAN ni de escritura; sin descarga remota del tacógrafo; sin
  actualizar el firmware. Los TPMS ARVOV, en espera del fabricante.
- Sin TLS solo en este piloto (ver «Paso a la versión comercial» al final).

## Estado

| # | Paso | Hace | Comprueba | Estado |
|---|---|---|---|---|
| 1 | Revisar el VPS (solo lectura) | Tú | Claude, con tu salida | **Hecho** el 12/12/2026: 4 CPU, 7 GiB libres, 69 GB de disco libres, 5027 y 9090 libres, UFW activo con el 22 en LIMIT, Node 24.23, sin `unzip` (se usa `python3`). **El VPS está en Singapur**: decidido usarlo **solo para el piloto**. Después, todo a la UE (receptor y Accesos) |
| 2 | Migraciones 0001–0005 en producción | Tú | Claude | **Hecho** el 12/12/2026 (08:51 UTC), comprobado |
| 3 | Instalar el receptor, sin arrancarlo | Tú | Tú y Claude | **Hecho** el 12/12/2026 (14:19 UTC): paquete `3ae403bc` con huellas comprobadas, versión `20261212-141909-3ae403bc7de7`, habilitado y sin arrancar |
| 4 | Credencial del receptor y rol en Supabase | Tú | Claude | **Hecho** el 12/12/2026: contraseña generada en el VPS; rol con login, sin superusuario y sin saltarse RLS, tope de 8 conexiones, miembro solo de `tel_receptor`. Pooler `aws-0-eu-west-1.pooler.supabase.com` (sesión, 5432) |
| 5 | Certificado de Supabase en el VPS | Tú | Paso 7 | **Hecho** el 12/12/2026: «Supabase Root 2021 CA», caduca el 26/04/2031, 640 root:mobilink-tel |
| 6 | Autorizar el IMEI del piloto | Tú | Claude | **Hecho** el 12/12/2026 (09:53 UTC), comprobado: único equipo, `autorizado`, no simulado, sin empresa |
| 7 | Arrancar el receptor | Tú | Tú y Claude | **Hecho** el 12/12/2026 (14:38 UTC): `/salud` ok con esquema 5; base lista en 2,4 s con el certificado verificado; escucha en 0.0.0.0:5027 y 127.0.0.1:9090; 19 MB; Accesos activo. En Supabase, sesión de `tel_receptor_produccion` por Supavisor |
| 8 | Abrir el 5027 | Tú | Tú | **Hecho** el 12/12/2026: `ufw limit 5027/tcp` (IPv4 e IPv6), reglas del 22 intactas. Network Firewall de OVH sin comprobar (se verá en el paso 9) |
| 9 | Prueba desde Internet | Tú | Claude | **Hecho** el 12/12/2026 (14:45 UTC): `probar-puerto.ps1` desde la red de la oficina → `0x00`. En Supabase, fila `imei_no_autorizado` del IMEI de prueba con la IP de origen y la hora. Network Firewall de OVH: no bloquea |
| 10 | Configurar el FMC650 | Tú | Claude | **Autorizado**: el 9 está en verde |

---

## Paso 1 · Revisar el VPS (solo lectura, no cambia nada)

```bash
hostnamectl | grep -E 'Operating|Kernel'; uptime
nproc; free -h; df -h / /opt /var /tmp
systemctl is-active mobilink-access-server
systemctl show mobilink-access-server -p MemoryCurrent -p MemoryPeak -p NRestarts
systemctl list-units --type=service --state=running --no-pager --plain | head -40
sudo ss -ltnup
sudo ufw status verbose
/opt/nodejs/actual/bin/node -v
command -v unzip python3 curl sha256sum
id mobilink-tel 2>&1; ls -la /opt/mobilink-telematica /etc/mobilink-telematica 2>&1
ip -br addr
```

Y en el panel de OVH: si la IP `139.99.44.60` tiene activado el **Network
Firewall** (Bare Metal Cloud → IP). Si está activo, habrá que añadirle el 5027
en el paso 8.

Qué se busca: memoria libre de sobra para 512 MB, disco libre, que nada use ya
el 5027 ni el 9090, que UFW esté activo con SSH permitido y que el usuario y las
carpetas del receptor todavía no existan.

## Paso 2 · Migraciones en producción (bloque A)

1. **Copia de seguridad**: en Supabase, Database → Backups, confirmar que hay
   una copia de hoy o de anoche (y si el proyecto tiene PITR). Las migraciones
   no tocan nada existente, pero es la red de seguridad.
2. En el **SQL Editor** de Supabase, pegar y ejecutar **uno a uno y en orden**:
   `0001_registro_de_migraciones.sql`, `0002_fase1_tablas.sql`,
   `0003_fase1_particiones.sql`, `0004_fase1_permisos.sql`,
   `0005_comandos_de_lectura.sql` (carpeta `supabase/migrations/telematica/`
   del commit del PR). Si una da error, **parar** y pasarme el mensaje.
3. Claude comprueba: 5 filas en `tel_migraciones`; RLS activo en todas las
   `tel_*`; ningún permiso para `anon` ni `authenticated`; el rol
   `tel_receptor` sin login; la clave ajena hacia `tc_empresas`; y que no ha
   cambiado nada fuera de `tel_*`.

Qué crean: 7 tablas `tel_*` (`tel_paquetes` y `tel_registros`, particionadas por mes), funciones `tel_*` y el rol sin
login `tel_receptor`. Lo único que toca fuera de `tel_*` es una clave ajena
de `tel_dispositivos.empresa_id` a `tc_empresas(id)`, que no altera
`tc_empresas`.

Vuelta atrás: `DESPLIEGUE.md` §4.6. Las tablas vacías no molestan a nada.

**Resultado del 12/12/2026.** Copia de seguridad previa del mismo día, a las
04:39 UTC. El SQL Editor avisó de que la 0002 creaba tablas sin RLS y se eligió
«Run and enable RLS». El estado final es el mismo (la 0004 blinda todas las
tablas), pero así ninguna tabla quedó expuesta entre la 0002 y la 0004.
Comprobado con la consulta de solo lectura:

- 5 migraciones registradas, cada una una sola vez.
- 7 tablas, más 12 particiones mensuales (de noviembre de 2026 a marzo de
  2027) y las de resto. Todas con RLS y ningún permiso para `anon` ni
  `authenticated`.
- 10 políticas, todas solo para `tel_receptor`, que solo tiene los permisos de
  la 0004 y la 0005: en dispositivos lee `id`, `imei` y `estado`; en comandos
  lee y anota por columnas.
- `tel_receptor`: sin login, sin superusuario y sin saltarse RLS.
- Ningún trabajo de `pg_cron` y 0 filas en todas las tablas.
- **Fuera de `tel_*`, nada ha cambiado** (foto de antes y de después): 549
  tablas, 350 con RLS, 297 funciones, 486 políticas, 2.066 restricciones, y las
  mismas huellas de columnas, permisos y políticas. Solo hay un rol más,
  `tel_receptor`.

## Paso 3 · Instalar el receptor, sin arrancarlo (bloque C, parte 1)

1. En Windows, descargar el artefacto `receptor-telematica-<commit>` de la
   ejecución de «Tests Telemática» del commit que te indique (GitHub → Actions).
   Trae el receptor, su huella, el commit y la carpeta `despliegue/` con los
   scripts.
2. Copiarlo al VPS y descomprimirlo:

```powershell
scp .\receptor-telematica-<commit>.zip ubuntu@139.99.44.60:/tmp/
```

```bash
rm -rf /tmp/receptor-paquete && mkdir /tmp/receptor-paquete
cd /tmp/receptor-paquete && unzip -q /tmp/receptor-telematica-<commit>.zip   # o: python3 -m zipfile -e … .
sha256sum -c receptor.mjs.sha256 && cat COMMIT
sudo PAQUETE=/tmp/receptor-paquete bash /tmp/receptor-paquete/despliegue/instalar.sh
```

El instalador comprueba la huella, crea el usuario `mobilink-tel`, copia la
versión a `/opt/mobilink-telematica/versiones/…`, crea
`/etc/mobilink-telematica/receptor.env` desde la plantilla (con los límites del
piloto y `TEL_COMANDOS=0`) e instala el servicio **sin arrancarlo**.

Comprobar: `systemctl is-enabled mobilink-telematica` → `enabled`;
`systemctl is-active mobilink-telematica` → `inactive`;
`systemctl is-active mobilink-access-server` → `active`.

## Paso 4 · Credencial del receptor (bloque B)

La contraseña se genera **en el VPS** y no sale de él. A Supabase solo llega su
huella SCRAM, con la que no se puede iniciar sesión.

1. En Supabase → Connect → **Session pooler**: copiar solo el **host** (algo
   como `aws-0-eu-….pooler.supabase.com`). No hace falta la contraseña.
2. En el VPS:

```bash
sudo bash /tmp/receptor-paquete/despliegue/credencial.sh \
  --ref qhbtpebfkckzmtdcutvv --pooler <HOST_DEL_POOLER>
```

3. El script escribe `TEL_DATABASE_URL` en `receptor.env` y enseña una orden
   `create role tel_receptor_produccion … password 'SCRAM-SHA-256$…' in role tel_receptor;`.
   Copiarla del terminal y ejecutarla en el SQL Editor de Supabase.
4. Claude comprueba el rol: con login, sin superusuario, **sin saltarse RLS**,
   tope de 8 conexiones, miembro solo de `tel_receptor`.

Si la orden se pierde: `sudo cat /root/tel_receptor_produccion.sql`. Para
cambiar la contraseña más adelante: el mismo script con `--rotar`.

## Paso 5 · Certificado de Supabase en el VPS

1. Supabase → Project Settings → Database → SSL Configuration → **Download
   certificate**.
2. Copiarlo y dejarlo legible solo para el receptor:

```powershell
scp .\<certificado descargado>.crt ubuntu@139.99.44.60:/tmp/supabase-ca.pem
```

```bash
sudo install -m 0640 -o root -g mobilink-tel /tmp/supabase-ca.pem /etc/mobilink-telematica/supabase-ca.pem
rm /tmp/supabase-ca.pem
```

El receptor comprueba el certificado de la base (`TEL_BD_SSL=verificar`). Si
en el paso 7 falla por el certificado, **no se desactiva la comprobación**: se
para y se revisa.

## Paso 6 · Autorizar solo el IMEI del piloto

Con el IMEI **confirmado con la etiqueta**, en el SQL Editor de Supabase:

```sql
insert into tel_dispositivos (imei, modelo, firmware, estado, simulado, notas)
values ('864636067514394', 'FMC650', '03.00.15 Rev:13', 'autorizado', false,
        'Piloto. Configurator 1.7.77, configuración 4.39.4.8. SIM Orange. Autorizado el 11/12/2026.')
on conflict (imei) do nothing
returning id, imei, estado, simulado;
```

Sin empresa a propósito: se asigna desde el panel cuando se decida el
vehículo. Claude comprueba que es el único equipo y que no está marcado como
simulado.

## Paso 7 · Arrancar el receptor

```bash
sudo systemctl start mobilink-telematica
sleep 5
systemctl is-active mobilink-telematica
curl -s http://127.0.0.1:9090/salud; echo
sudo journalctl -u mobilink-telematica -n 40 --no-pager
systemctl is-active mobilink-access-server
systemctl show mobilink-telematica -p MemoryCurrent
sudo ss -ltnp | grep -E ':5027|:9090'
```

Esperado: `active`; `/salud` con `"estado":"ok"` y `"esquema":5`; en el
registro, la configuración sin secretos y las particiones creadas; Accesos
sigue `active`; el receptor escucha en `0.0.0.0:5027` y `127.0.0.1:9090`.

Si sale con código 78 es configuración (lo dice el registro). Parar con
`sudo systemctl stop mobilink-telematica` y pasarme el registro **sin** la
línea de la URL de la base.

## Paso 8 · Abrir el 5027

```bash
sudo bash /tmp/receptor-paquete/despliegue/cortafuegos.sh            # plan: no cambia nada
sudo bash /tmp/receptor-paquete/despliegue/cortafuegos.sh --aplicar
```

Añade **una** regla, `ufw limit 5027/tcp`, sin tocar las demás: UFW corta a
la IP que abra 6 conexiones o más en 30 s. El script se niega si UFW no está
activo, si no ve la regla de SSH o si el receptor no está en marcha. Si el
Network Firewall de OVH está activo (paso 1), añadir allí el 5027/tcp.

Vuelta atrás: `sudo ufw delete limit 5027/tcp`.

## Paso 9 · Prueba desde Internet

Desde Windows, **conectado a otra red** (el móvil compartiendo datos), con el
script del paquete:

```powershell
powershell -ExecutionPolicy Bypass -File .\despliegue\probar-puerto.ps1
```

Manda el saludo de un IMEI de prueba **no autorizado** (`000000000005027`) y
espera `0x00`. Eso demuestra tres cosas: que el puerto es accesible desde
Internet, que contesta nuestro receptor y que el receptor consulta la base.
Después, Claude comprueba en Supabase la fila del rechazo, con tu IP móvil y la
hora. No se manda ningún dato AVL.

Si solo quieres saber si el puerto está abierto:
`Test-NetConnection 139.99.44.60 -Port 5027` (`TcpTestSucceeded : True`).

**Solo con este paso en verde** se configura el FMC650
(`PRIMERA_CONEXION_REAL.md` §6) y se sigue con la validación del §7.

## Vuelta atrás completa

```bash
sudo ufw delete limit 5027/tcp
sudo systemctl disable --now mobilink-telematica
```

En Supabase: `update tel_dispositivos set estado = 'bloqueado' where imei = '864636067514394';`
y, si hiciera falta, `drop role tel_receptor_produccion;`. Las tablas y los
datos se quedan: borrarlos sería destructivo y necesita autorización aparte.

## Protección del puerto durante el piloto

| Amenaza | Defensa |
|---|---|
| Conexiones de IMEI no autorizados | Solo se acepta un IMEI dado de alta y `autorizado`. Respuesta `0x00` y cierre. Se guarda una muestra de los rechazos (como mucho 10 por minuto) |
| Barrido de IMEI | 12 saludos por IP y minuto; cada IMEI rechazado cierra su conexión |
| Saturación del puerto | UFW `limit` (6 conexiones nuevas en 30 s por IP); el receptor admite como mucho 20 conexiones en total y 4 por IP; espera máxima de 15 s para el saludo; caudal por conexión limitado |
| Paquetes malformados | Formato y longitudes comprobados: un paquete malformado se guarda en bruto con su motivo y se cierra la conexión. Con CRC incorrecto se contesta ACK 0 (el equipo lo reenvía) y se cierra tras 3 seguidos. Tamaño máximo de 8 KB por paquete |
| Saturación de la base | Como mucho 4 conexiones a la base y un tope de 8 en el propio rol |
| Afectar a Accesos | Servicio aparte con `MemoryMax=512M` y `TasksMax=256`, otro usuario y otro puerto |

## Paso a la versión comercial (TLS)

El firmware 03.00.15 no cifra. Antes de instalar en clientes:

1. **Firmware** ≥ 03.01.00.Rev.09, que añade TLS sobre TCP. Necesita tu
   autorización y probarlo primero en este equipo.
2. **Subdominio propio** para el receptor (cambio de DNS, con autorización) y
   un **certificado** público para él. El receptor ya admite TLS
   (`TEL_TLS_CERTIFICADO` y `TEL_TLS_CLAVE`, probado en la CI).
3. **Puerto TLS aparte** (por ejemplo, 5028) mientras convivan equipos con y
   sin cifrado. El 5027 sin TLS se cierra al terminar el piloto.
4. Revisar en el Configurator cómo valida el equipo el certificado del
   servidor. No está comprobado con este modelo y no se da por hecho.
