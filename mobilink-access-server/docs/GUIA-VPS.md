# Guía de despliegue en el VPS (ya preparado)

> **Para Puerta 01, sigue el [asistente paso a paso](INSTALACION-PUERTA-01.md)** y después las [pruebas de laboratorio](PRUEBAS-LABORATORIO.md). Esta guía es la referencia de cada pieza.

El VPS **ya existe y funciona**: OVHcloud (`139.99.44.60`), Ubuntu 26.04.1 LTS, acceso SSH como `ubuntu` con clave ED25519, UFW activo con el 22 limitado y la VPN de RMS como servicio `openvpn-client@mobilink` (`/etc/openvpn/client/mobilink.conf`). Dentro de la VPN, el VPS es `192.168.255.14` y el RUT241 «Mobilink - Puerta 01» es `192.168.255.6`.

Esta guía **no** reinstala ni toca nada de eso:

- no instala ni reconfigura OpenVPN;
- no hace `apt upgrade`;
- no cambia SSH;
- no abre puertos sin autorización (paso 8).

En las órdenes, «**VPS**» quiere decir una sesión SSH en el VPS. «**Windows**» quiere decir el PC de administración (`192.168.255.10` en la VPN).

> **Nunca** se pegan contraseñas, el `.ovpn`, la clave SSH privada ni el secreto de firma en un chat, un ticket o GitHub. Se escriben directamente en el fichero o en el panel de Render.

## Índice

0. [Antes de empezar](#0-antes-de-empezar)
1. [Node](#1-node)
2. [Traer el código](#2-traer-el-código)
3. [Instalar](#3-instalar)
4. [Secretos](#4-secretos)
5. [Certificado del router](#5-certificado-del-router)
6. [Registro de dispositivos](#6-registro-de-dispositivos)
7. [Comprobar y arrancar (en SIMULACIÓN)](#7-comprobar-y-arrancar-en-simulación)
8. [Publicar la API](#8-publicar-la-api)
9. [Conectar Mobilink (Render)](#9-conectar-mobilink-render)
10. [Modo REAL en laboratorio](#10-modo-real-en-laboratorio)
11. [Actualizar y volver atrás](#11-actualizar-y-volver-atrás)
12. [Registros, vigilancia y copias](#12-registros-vigilancia-y-copias)
13. [Recuperación](#13-recuperación)

## 0. Antes de empezar

**VPS:**

```bash
systemctl is-active openvpn-client@mobilink        # active
ip -4 addr | grep 192.168.255.                      # la dirección del VPS en la VPN
timeout 5 bash -c '</dev/tcp/192.168.255.6/443' && echo "443 del router accesible"
sudo ufw status verbose                             # anota las reglas actuales
```

Si la VPN no está activa, **se arregla antes**. Esta guía no lo hace.

## 1. Node

La pasarela necesita un Node que **ejecute TypeScript** (22.6 o superior, sin compilar) y no tiene dependencias: no hay `npm install` en el VPS.

> **El paquete `nodejs` de Ubuntu 26.04 NO sirve.** Comprobado en `nodejs 22.22.1+dfsg+~cs22.19.15-1ubuntu1`: su `debian/rules` lo compila con `--without-amaro` («disables the ability to execute TypeScript files»). Con él la pasarela falla con `ERR_NO_TYPESCRIPT`, también con `--experimental-strip-types`. Ese Node se deja instalado tal cual: no se usa ni se toca.

Se usa el **Node oficial de nodejs.org**, LTS (hoy, **v24.23.0**; la CI del repositorio prueba en Node 24). Va en `/opt/nodejs`, sin tocar el `PATH` ni `apt`, y la pasarela lo usa por la línea `NODE=` de `pasarela.env`.

**VPS** (instalar o actualizar; comprueba la firma GPG de `SHASUMS256.txt` con las claves de [nodejs/release-keys](https://github.com/nodejs/release-keys) y el SHA-256 del paquete, prueba que ejecuta TypeScript y solo entonces cambia `/opt/nodejs/actual`):

```bash
sudo bash "$ORIGEN/deployment/instalar-node.sh" v24.23.0
/opt/nodejs/actual/bin/node -v                          # v24.23.0
/opt/nodejs/actual/bin/node -p 'process.features.typescript'   # strip
```

El instalador de la pasarela (paso 3) **se para sin instalar nada** si el Node que va a usar no ejecuta un fichero `.ts` de prueba, y deja `NODE=…` en `/etc/mobilink-access/pasarela.env`. El lanzador `deployment/mobilink-node` hace la misma comprobación cada vez que arranca y, si falla, dice qué hacer en lugar de un error de Node.

**Actualizar Node** (parches de seguridad: este Node no se actualiza con `apt`). Mirar de vez en cuando [nodejs.org/en/blog/vulnerability](https://nodejs.org/en/blog/vulnerability) y, cuando haya una 24.x nueva:

```bash
sudo bash /opt/mobilink-access-server/actual/deployment/instalar-node.sh v24.X.Y
sudo mobilink-access diagnostico config
sudo systemctl restart mobilink-access-server     # sólo si estaba en marcha
curl -s http://127.0.0.1:8787/health
```

La versión anterior se queda en `/opt/nodejs`. Para volver: `sudo ln -sfn /opt/nodejs/node-v24.23.0-linux-x64 /opt/nodejs/actual` y reiniciar el servicio.

## 2. Traer el código

El repositorio es privado. Lo que se instala es siempre **un commit concreto y revisado** (`<COMMIT>`, 40 caracteres). El instalador y `actualizar.sh` se niegan a instalar si el código no es ese commit o tiene cambios locales.

Hay dos opciones. Las órdenes exactas, con lo que debe salir y qué hacer si falla, están en el [asistente, paso U2](INSTALACION-PUERTA-01.md#u2--descargar-el-código-fijado-a-commit).

**A · Deploy key de solo lectura** (el VPS lee el repositorio):

- Clave ED25519 **nueva**, creada en el VPS en `/root/.ssh/mobilink_deploy_ro`.
- Se añade en GitHub → Settings → Deploy keys, **sin** «Allow write access».
- **No es la clave de administración del VPS**: esa se queda en el PC de Windows y nunca se usa para GitHub.
- La huella de GitHub se fija en `/root/.ssh/known_hosts_github` y se compara con la publicada por GitHub.
- Clon parcial (`--sparse`, solo `mobilink-access-server/`) por **SSH**, en `/opt/mobilink-repo`, y `git checkout --detach <COMMIT>`.

**B · Paquete revisado copiado desde Windows** (el VPS no tiene acceso a GitHub):

- En Windows, `git archive` del commit, con un fichero `COMMIT` dentro (`--add-virtual-file`).
- Se calcula `Get-FileHash` y se copia con `scp`.
- En el VPS se compara `sha256sum` y se descomprime en `/opt/mobilink-paquete`.

En ninguna de las dos se usa un token personal de GitHub ni se pide en un chat.

## 3. Instalar

**VPS:**

```bash
sudo NODE=/opt/nodejs/actual/bin/node COMMIT=<COMMIT> bash "$ORIGEN/deployment/instalar.sh"     # $ORIGEN: /opt/mobilink-repo/… o /opt/mobilink-paquete/…
```

Es idempotente: se puede repetir sin miedo. Hace esto:

- Comprueba Ubuntu, la VPN y la red `192.168.255.0/24`. Solo **avisa**; no cambia nada de eso.
- **Comprobaciones previas** (desde la 1.2.0), antes de crear nada: el puerto local ocupado por otro proceso con el servicio parado, un `dispositivos.json` que no es JSON válido, `secretos.env` o `pasarela.env` legibles por cualquiera, o comandos que faltan. Si alguna falla, **se para sin instalar nada** y dice cuál.
- Instala lo mínimo que falte: `curl`, `openssl` y `jq`, con `--no-upgrade`. **No** instala `nodejs` de Ubuntu (viene sin TypeScript).
- Comprueba que el Node elegido (`NODE=`, o el de `pasarela.env`, o el del `PATH`) ejecuta un fichero `.ts` de prueba. Si no, **se para sin instalar nada** y dice qué hacer (paso 1). Deja `NODE=…` en `pasarela.env`.
- Crea el usuario de servicio `mobilink-access`, sin shell y sin sudo.
- Crea las carpetas:
  - `/etc/mobilink-access` (0750): `pasarela.env`, `secretos.env` (0640) y `dispositivos.json`;
  - `/var/lib/mobilink-access`: el registro de operaciones.
- Comprueba que el código es `<COMMIT>` y lo copia a `/opt/mobilink-access-server/versiones/<fecha>-<commit>` (con un fichero `COMMIT`). La enlaza como `actual`.
- Instala el servicio `mobilink-access-server` (habilitado, **sin arrancar**).
- Instala la herramienta `mobilink-access`.
- Programa las tareas: copia diaria, aviso de caducidades los lunes y vigilancia cada 5 minutos.

Si avisa de que `mobilink-access` no puede leer el certificado del router, sigue su indicación. Es un certificado público; puede leerlo el grupo del servicio:

```bash
sudo chgrp mobilink-access /etc/mobilink/certs/rut241-puerta01.pem
sudo chmod 0640 /etc/mobilink/certs/rut241-puerta01.pem
sudo chmod o+x /etc/mobilink /etc/mobilink/certs
```

## 4. Secretos

**VPS:**

1. Genera el secreto de firma que compartirán Mobilink y la pasarela:

   ```bash
   openssl rand -hex 32
   ```

2. Ponlo en `PASARELA_SECRETOS`. Deja `PASARELA_MODO=simulacion` y `PASARELA_REDES_PERMITIDAS=192.168.255.0/24`:

   ```bash
   sudo nano /etc/mobilink-access/pasarela.env
   ```

   El **mismo** secreto va en Render como `ACCESS_GATEWAY_SECRET`. Escríbelo allí directamente.

3. Credenciales del router, en un JSON entre **comillas simples** (systemd y `mobilink-access` lo leen igual):

   ```bash
   sudo nano /etc/mobilink-access/secretos.env
   #   RUT_REUS_PUERTA_01='{"usuario":"mobilink-api","contrasena":"…"}'
   ```

   - La contraseña no puede llevar comillas simples.
   - Mejor un usuario de servicio del router con permisos mínimos que `admin`.
   - El fichero es 0640 y de `root:mobilink-access`. No lo copies a ningún otro sitio.

## 5. Certificado del router

La pasarela solo habla con el router por HTTPS **verificado**:

- el PEM es la única CA de confianza;
- la huella SHA-256 está fijada;
- nunca se usa `-k`, `rejectUnauthorized: false` ni `NODE_TLS_REJECT_UNAUTHORIZED`.

Los detalles, en [CERTIFICADOS.md](CERTIFICADOS.md).

**VPS:**

```bash
sudo mobilink-access fijar-certificado huella /etc/mobilink/certs/rut241-puerta01.pem
```

Enseña el sujeto, el emisor, la caducidad, la huella y si el fichero basta para verificar la cadena.

**Compara la huella** con la que enseña el router en su web: entra por la VPN desde Windows, en System → Administration → Certificates, o mira el candado del navegador. **Si no coincide, para.**

Si dice «FIRMADO POR UNA CA QUE NO ESTÁ EN EL FICHERO», añade la CA al final del PEM (ver [CERTIFICADOS.md](CERTIFICADOS.md)).

## 6. Registro de dispositivos

**VPS:**

```bash
sudo nano /etc/mobilink-access/dispositivos.json
```

Para Puerta 01 hay un registro hecho: `deployment/puerta-01.dispositivos.json`. Lleva el host `Teltonika209727BE89D0`, la huella real, `dout1` con 2000 ms, el grupo «Puerta» con sección `auto` y la etapa `laboratorio`. Solo hay que sustituir los **marcadores** de `telefonosProtegidos`: la pasarela no arranca con un marcador sin rellenar. Para otros equipos, parte de `deployment/dispositivos.ejemplo.json`:

| Campo | Qué poner |
|---|---|
| `host` | `192.168.255.6`, o el nombre del router si lo tienes en `/etc/hosts` (tiene que resolver dentro de `redesPermitidas`) |
| `certificado` | `/etc/mobilink/certs/rut241-puerta01.pem` |
| `huellaSha256` | La del paso 5 |
| `credenciales` | `RUT_REUS_PUERTA_01`, el nombre de la variable de `secretos.env` |
| `grupo` | `{"config":"user_groups","seccion":"auto","nombre":"Puerta","campo":"tel"}`. Con `auto` busca la sección por nombre; no se da por hecho que sea siempre «1» |
| `telefonosProtegidos` | Los teléfonos administrativos que ya tiene el router, **entre comillas** (`"+34 6XX XXX XXX"`, `"20999"`). **Se rellenan aquí, en el VPS; nunca en el repositorio**. Se comprueban al arrancar con las mismas reglas que al escribir en el router; el error dice la entrada (1, 2…) y el motivo, sin enseñar el número entero |
| `numerosCortos` | Solo si el grupo tiene un **número corto corporativo** (p. ej. una extensión de 5 cifras): `{"cifras": [5]}`. Sin este campo el dispositivo no admite ningún corto; con él, solo de esas longitudes (de 3 a 8), así un móvil al que le falta una cifra no pasa por «corto». Un corto nunca puede ser el acceso de un cliente: solo va como protegido o para quitar |
| `redesPermitidas` | `["192.168.255.0/24"]` |
| `etapa` | `laboratorio` mientras el equipo no esté conectado a la puerta. Es la **segunda llave** del laboratorio: con `laboratorio`, la pasarela solo acepta aperturas del personal (`admin`) y de la herramienta `mobilink-access`, diga lo que diga la base de datos de la app. Para producción hay que cambiarla aquí **y** en el panel |

Las puertas (`puertas[]`) llevan la salida (`dout1`) y el impulso (`impulsoMs`, 2000). Mobilink nunca los decide: solo manda la clave de la puerta.

## 7. Comprobar y arrancar (en SIMULACIÓN)

**VPS:**

```bash
sudo mobilink-access diagnostico config      # registro, certificados y credenciales; sin red
sudo systemctl start mobilink-access-server
systemctl status mobilink-access-server --no-pager
sudo mobilink-access listo                    # LISTO (contesta /health) ≠ ARRANCADO (systemd lo ve activo)
curl -s http://127.0.0.1:8787/health         # {"ok":true,"modo":"simulacion",…}
sudo mobilink-access llamar GET /devices
```

`systemctl status` en verde solo dice que el proceso **arrancó**. `mobilink-access listo` espera (30 s por defecto) a que `/health` conteste y dice **PARADO**, **ARRANCADO** (el proceso vive pero no contesta) o **LISTO** con la versión y el modo; solo sale con 0 si está LISTO. No cambia nada.

`diagnostico config` funciona en cualquier modo y no usa la red: comprueba el registro, que cada certificado se puede leer (huella, CA y caducidad), que las credenciales existen y tienen forma (sin enseñarlas) y las redes permitidas. En simulación, que falten las credenciales es solo un aviso.

Las demás comprobaciones (`tls`, `latencia`, `telefonos`) son **de solo lectura** y hablan con el router **real** por la VPN, también con la pasarela en simulación. Así se puede comprobar el certificado antes de pasar a modo real. `tls` comprueba antes que el host resuelve dentro de las redes permitidas.

En **SIMULACIÓN** no se manda nada a ningún router: la pasarela levanta un RUT241 simulado en 127.0.0.1.

## 8. Publicar la API

El servidor de Mobilink (Render) tiene que llegar a la pasarela. Hoy solo escucha en `127.0.0.1:8787`. **Publicarla necesita autorización expresa.**

La comparación completa está en [RENDER-VPS.md](RENDER-VPS.md). **Recomendación: opción B, Cloudflare Tunnel con un token de servicio de Access, además de la firma HMAC.** No abre ningún puerto ni toca UFW. Los pasos están en el [asistente, U9](INSTALACION-PUERTA-01.md#u9--publicar-la-pasarela-con-cloudflare-tunnel-opción-recomendada).

La opción A (Caddy en el 443) queda como alternativa si no se puede usar Cloudflare. Tiene dos límites que hay que asumir:

- las IP de salida de Render son **compartidas** por todos los clientes de la región y **han cambiado** alguna vez, así que el filtro por IP no identifica a Mobilink;
- Let's Encrypt necesita el **80 abierto a todo el mundo** (HTTP-01), o un token de la API del DNS en el VPS y un Caddy con el módulo DNS-01.

Para ver qué reglas añadiría el script, sin aplicar nada:

```bash
bash /opt/mobilink-access-server/actual/deployment/cortafuegos.sh     # solo enseña lo que haría
```

### Opción A (alternativa): Caddy con HTTPS en el 443

1. Crea un registro DNS `A` (por ejemplo `accesos.tudominio.es`) que apunte a la IP pública del VPS.
2. Instala Caddy:

   ```bash
   sudo NODE=/opt/nodejs/actual/bin/node COMMIT=<COMMIT> bash /opt/mobilink-repo/mobilink-access-server/deployment/instalar.sh --con-caddy
   ```

3. Pon el ejemplo como Caddyfile con tu dominio:

   ```bash
   sudo cp /etc/caddy/Caddyfile.mobilink-ejemplo /etc/caddy/Caddyfile
   sudo sed -i 's/accesos.ejemplo-mobilink.es/accesos.tudominio.es/' /etc/caddy/Caddyfile
   ```

4. **Con la autorización**, abre el 443 (y el 80, que Let's Encrypt necesita abierto a todos). Limita el 443 a las IP que muestre ese día el panel de Render (Connect → Outbound), sabiendo que pueden cambiar:

   ```bash
   ORIGENES="IP_SALIDA_RENDER_1 IP_SALIDA_RENDER_2" sudo bash /opt/mobilink-access-server/actual/deployment/cortafuegos.sh --aplicar
   ```

5. Recarga Caddy y comprueba la salud:

   ```bash
   sudo systemctl reload caddy
   curl -s https://accesos.tudominio.es/health
   ```

El script **no reinicia UFW ni quita ninguna regla**: solo añade estas. Caddy publica únicamente las rutas de la API, con y sin `/api`. Todo lo demás da 404. El panel del RUT241 no se publica.

### Opción B (recomendada): Cloudflare Tunnel + Access

Ver [RENDER-VPS.md](RENDER-VPS.md) y el [asistente, U9](INSTALACION-PUERTA-01.md#u9--publicar-la-pasarela-con-cloudflare-tunnel-opción-recomendada).

## 9. Conectar Mobilink (Render)

En Render (servicio de Mobilink):

| Variable | Valor |
|---|---|
| `ACCESS_GATEWAY_URL` | `https://accesos.tudominio.es` |
| `ACCESS_GATEWAY_SECRET` | El secreto del paso 4 |
| `ACCESS_GATEWAY_CF_CLIENT_ID` y `ACCESS_GATEWAY_CF_CLIENT_SECRET` | Solo con la opción B: el token de servicio de Cloudflare Access. Van las dos o ninguna |

`SS_ACCESS_DIRECT_DEVICES` **no** se pone. Sin ella, las conexiones directas de Render con routers (`direct_http` y `vpn_http`) están apagadas y todo va por la pasarela. Antes de dar de alta nada, la migración 0019 tiene que estar aplicada y el PR desplegado: ver [DESPLIEGUE-APP.md](DESPLIEGUE-APP.md).

En el panel de Mobilink, ve a Control de accesos → Puertas y dispositivos → Nuevo dispositivo:

- **Conexión:** «Pasarela VPS».
- **Clave en la pasarela:** `reus-puerta-01`.
- **Clave de su puerta:** `reus-principal`.
- **Etapa:** **Laboratorio**.

En laboratorio:

- los clientes no ven la puerta y no pueden abrirla;
- sus teléfonos no se mandan al router;
- solo el personal puede probarla, abrirla y sincronizarla a mano.

## 10. Modo REAL en laboratorio

Solo **con autorización expresa** para activar hardware real. El equipo aún no está conectado a la puerta: activar `dout1` **no** es abrir ninguna puerta.

**VPS:**

1. Pasa a modo real y reinicia:

   ```bash
   sudo sed -i 's/^PASARELA_MODO=.*/PASARELA_MODO=real/' /etc/mobilink-access/pasarela.env
   sudo systemctl restart mobilink-access-server
   journalctl -u mobilink-access-server -n 30 --no-pager
   ```

2. Haz las comprobaciones, de **solo lectura**:

   ```bash
   sudo mobilink-access diagnostico tls reus-puerta-01         # saludo TLS verificado; no manda nada
   sudo mobilink-access diagnostico latencia reus-puerta-01 20 # GET status x20; no activa la salida
   sudo mobilink-access diagnostico telefonos reus-puerta-01   # cuántos números tiene y en qué sección
   sudo mobilink-access llamar GET /devices/reus-puerta-01/status
   ```

3. **Primera activación**, con alguien mirando el LED o el relé:

   ```bash
   sudo mobilink-access llamar POST /doors/reus-principal/open --abrir-de-verdad
   ```

   Sin `--abrir-de-verdad`, la herramienta se niega a abrir en modo real.

Después sigue las [pruebas de laboratorio](PRUEBAS-LABORATORIO.md) y la [lista de comprobaciones](CHECKLIST-PRODUCCION.md).

Pasar a **producción** se hace solo cuando el equipo esté conectado a la puerta y probado. Exige dos cambios:

- **Etapa → Producción** en el panel, que pide confirmación y queda auditado;
- `"etapa": "produccion"` en el registro del VPS, y reiniciar el servicio.

Con solo uno de los dos, los clientes **no** pueden abrir.

## 11. Actualizar y volver atrás

**VPS**, con el código del commit nuevo ya descargado:

- **A:** `sudo git -C /opt/mobilink-repo fetch origin main && sudo git -C /opt/mobilink-repo checkout --detach <COMMIT>`;
- **B:** un paquete nuevo de W2, comprobado con `sha256sum` y descomprimido en `/opt/mobilink-paquete`.

Luego:

```bash
sudo COMMIT=<COMMIT> bash "$ORIGEN/deployment/actualizar.sh"
```

Pasos que sigue:

1. Comprueba que el código es exactamente `<COMMIT>` y que no tiene cambios locales; si no, no instala nada. Después copia la versión nueva.
2. Comprueba la configuración **con ella**. Si falla, no cambia nada.
3. Cambia el enlace `actual` y reinicia.
4. Espera a `/health`. Si no contesta en 20 s, vuelve sola a la anterior.

Para volver atrás a mano o ver las versiones (se guardan las 5 últimas):

```bash
sudo bash /opt/mobilink-access-server/actual/deployment/actualizar.sh --volver
sudo bash /opt/mobilink-access-server/actual/deployment/actualizar.sh --lista
```

`/etc/mobilink-access` y `/var/lib/mobilink-access` no se tocan nunca al actualizar.

**De la 1.0.0/1.1.0 a la 1.2.0** (compatible, sin cambios de configuración):

- el registro de operaciones empieza a llevar la cadena de huellas en las líneas nuevas; las antiguas se cuentan como «sin cadena», no como error;
- el fichero de idempotencia se lee igual; las entradas «en curso» nuevas guardan el modo con que empezaron;
- tras actualizar: `sudo mobilink-access listo` (debe decir LISTO y `1.2.0`) y `sudo mobilink-access diagnostico registro`;
- vuelta atrás: `actualizar.sh --volver`. La 1.1.0 ignora los campos nuevos (`cadena`, `m`) de los ficheros.

## 12. Registros, vigilancia y copias

| Qué | Orden |
|---|---|
| Servicio (JSON, una línea por petición) | `journalctl -u mobilink-access-server -f` |
| Solo errores | `journalctl -u mobilink-access-server -p err` |
| VPN | `journalctl -u openvpn-client@mobilink -f` |
| Operaciones | `sudo tail -f /var/lib/mobilink-access/operaciones-$(date +%Y-%m).jsonl` |
| Vigilancia (servicio, `/health`, VPN) | `journalctl -t mobilink-access-vigilancia` |
| ¿Listo de verdad? | `sudo mobilink-access listo` |
| Integridad del registro de operaciones | `sudo mobilink-access diagnostico registro` |
| Certificados que caducan | `sudo /usr/local/sbin/mobilink-access-caducidades` |

Los registros nunca llevan contraseñas, tokens, firmas, cookies ni claves. Los teléfonos aparecen con sus tres últimas cifras, también dentro de mensajes. Si el servicio avisa de líneas ilegibles en `idempotencia.jsonl` (un corte de luz a mitad de escritura), las salta y sigue; no hay que borrar el fichero.

Copias:

- **Cada noche:** `/usr/local/sbin/mobilink-access-copia` guarda en `/var/backups/mobilink-access`. La carpeta es 0700 y cada copia 0600, solo `root`; se guardan 14 días. Si algo falla, lo dice en `/var/log/mobilink-access-copia.log` y sale con error; antes de dar una copia por buena, comprueba que se puede leer. Copia esto:
  - `/etc/mobilink-access`;
  - `/etc/mobilink/certs`;
  - la configuración de la VPN;
  - el registro de operaciones.
- **Lleva secretos:** las contraseñas de los routers, el secreto de firma y la clave de la VPN.
- **Fuera del VPS:** solo **cifrada**. Por ejemplo, `sudo tar -C /var/backups -cf - mobilink-access | gpg --symmetric --cipher-algo AES256 -o copia.tar.gpg`. La contraseña de `gpg` no se guarda en el VPS.

## 13. Recuperación

| Si… | Qué hacer |
|---|---|
| Se reinicia el VPS | VPN y pasarela arrancan solas. Compruébalo con `systemctl is-active openvpn-client@mobilink mobilink-access-server` |
| Cae la VPN | systemd la reinicia. Mientras tanto, el panel y el portal dicen «Dispositivo desconectado», las aperturas desde la app fallan con un mensaje claro y **las llamadas al router siguen abriendo** con los teléfonos ya autorizados |
| Se reinicia el router | La pasarela renueva sola la sesión. Si cambió el certificado (actualización de firmware), la conexión se corta: compara la huella nueva y vuelve a fijarla (paso 5) |
| Una actualización falla | Vuelve sola a la anterior. A mano: `actualizar.sh --volver` |
| Se pierde el VPS | Restaura la copia de OVHcloud, o haz una instalación limpia (pasos 1 a 7) restaurando `/etc/mobilink-access` y `/etc/mobilink/certs` desde la copia. La VPN se restaura como estaba, con su propio procedimiento |
| Se filtra el secreto de firma | Genera uno nuevo y ponlo en `PASARELA_SECRETOS` **junto** al viejo (separado por comas). Cámbialo en Render. Cuando Render use el nuevo, quita el viejo |
| Se filtra la contraseña del router | Cámbiala en el router y en `secretos.env`, y reinicia el servicio |
