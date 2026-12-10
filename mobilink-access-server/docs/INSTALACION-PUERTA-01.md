# Asistente de instalación · Mobilink Reus · Puerta 01 (laboratorio)

Instala la pasarela en el VPS que **ya funciona**, la conecta con Mobilink y deja el RUT241 «Puerta 01» dado de alta **en laboratorio**. Después siguen las [pruebas de laboratorio](PRUEBAS-LABORATORIO.md).

Cada paso dice:

- **dónde** se ejecuta;
- **qué** se ejecuta;
- **qué** debe salir;
- **qué** hacer si falla;
- un **✅ punto de control** que tiene que cumplirse antes de seguir.

Los pasos con ⛔ **necesitan tu autorización expresa** antes de ejecutarse: publicar la pasarela, migrar producción, mergear, modo real y activar hardware.

> **Nunca** se pegan en un chat, un ticket o GitHub: contraseñas, el secreto de firma, el token de Cloudflare, el `.ovpn` ni claves privadas. Se escriben **directamente** en el fichero del VPS o en el panel correspondiente.

## Lo que YA funciona y no se repite

| Ya está | Comprobado con |
|---|---|
| VPS OVHcloud `139.99.44.60`, Ubuntu 26.04.1 LTS, usuario `ubuntu`, SSH solo con clave | Acceso actual |
| UFW activo | `ufw status` |
| VPN `openvpn-client@mobilink`: VPS `192.168.255.14`, RUT241 `192.168.255.6` | `ping` y `curl` |
| `Teltonika209727BE89D0` resuelve a `192.168.255.6` por `/etc/hosts` | `curl` por nombre |
| Certificado `/etc/mobilink/certs/rut241-puerta01.pem`, huella `ED:F9:18:68:…:3B:7F`, caduca el 6/4/2036 | `openssl` |
| `curl` **con** validación del certificado → HTTP 200 y autenticación de la API | Prueba manual |
| `dout1` leído, activado 2000 ms y vuelto a 0, **sin** `curl -k` | Prueba manual |

Ninguno de estos pasos toca OpenVPN, SSH ni UFW.

**Qué es `<COMMIT>`:** el identificador completo (40 caracteres) del commit revisado que se instala. Es un commit de `main` (el del merge del PR que se instala). Se apunta una vez y se usa en W2, U2 y U3.

---

## WINDOWS POWERSHELL

### W1 · Abrir la sesión SSH con el VPS

```powershell
ssh ubuntu@139.99.44.60
```

- **Debe salir:** el indicador `ubuntu@…:~$`, sin pedir contraseña.
- **Si falla:** es la misma clave de siempre. No generes claves nuevas ni toques `authorized_keys`: revisa que usas el perfil o la clave habituales.
- ✅ Estás dentro del VPS. Todos los pasos «UBUNTU VPS» se escriben en esta sesión.

### W2 · (Solo si eliges la descarga **B**, sin acceso del VPS a GitHub) Empaquetar el commit y copiarlo

Desde la carpeta del repositorio `mobilink` en Windows. Hace falta **Git 2.39 o posterior** (`git --version`).

```powershell
git fetch origin main
$C = "<COMMIT>"
git log -1 --format="%H  %an  %ad  %s" $C
$P = "$env:TEMP\pasarela-$($C.Substring(0,12)).tar.gz"
git archive --format=tar.gz --prefix=mobilink-access-server/ --add-virtual-file="mobilink-access-server/COMMIT:$C" -o $P "$($C):mobilink-access-server"
Get-FileHash $P -Algorithm SHA256
scp $P ubuntu@139.99.44.60:/tmp/
```

- **Debe salir:**
  - `git log` enseña ese commit, con su autor y su mensaje;
  - `Get-FileHash` da un hash de 64 caracteres. **Apúntalo**;
  - `scp` termina en 100 %.
- **Si falla:**
  - «unknown option add-virtual-file»: actualiza Git para Windows;
  - «not a valid object name»: falta el `git fetch` o el commit está mal copiado.
- ✅ Hash apuntado y fichero copiado a `/tmp` del VPS.

---

## UBUNTU VPS

### U1 · Comprobación previa (solo lectura)

```bash
systemctl is-active openvpn-client@mobilink
ip -4 -o addr show | grep -c 192.168.255.14
getent hosts Teltonika209727BE89D0
sudo openssl x509 -in /etc/mobilink/certs/rut241-puerta01.pem -noout -fingerprint -sha256 -enddate
uname -m
node -v 2>/dev/null || echo "sin node"
sudo ufw status numbered
```

**Debe salir:**

- `active`;
- `1`;
- `192.168.255.6   Teltonika209727BE89D0`;
- `sha256 Fingerprint=ED:F9:18:68:73:48:7B:5D:CF:40:9D:15:E0:C9:9C:0E:80:40:99:AA:BF:44:E4:7A:EC:4C:49:B3:BA:B0:3B:7F` y `notAfter=Apr  6 … 2036 GMT`;
- `x86_64` (con `aarch64`, el paso U2b descarga la versión `arm64`);
- lo que sea, o `sin node`: **no** se usa el Node de Ubuntu (viene sin TypeScript); el oficial se instala en U2b;
- las reglas de UFW. **Haz una captura**: al final se comprueba que siguen iguales.

**Si falla:**

- la VPN no está `active`: **para**. Esta guía no la toca;
- la huella no coincide: **para**. Puede que el router haya cambiado de certificado. Ver [CERTIFICADOS.md](CERTIFICADOS.md).

✅ Las siete salidas coinciden.

### U2 · Descargar el código fijado a `<COMMIT>`

Elige **una** de las dos opciones.

#### Opción A · Deploy key de GitHub, solo lectura

Es una clave **nueva y exclusiva** para leer este repositorio. **No** es la clave con la que administras el VPS: esa no sale de tu PC.

1. Crea la clave en el VPS, en `/root/.ssh`, solo para root:

   ```bash
   sudo install -d -m 0700 /root/.ssh
   sudo ssh-keygen -t ed25519 -N '' -C 'vps-ovh-pasarela-solo-lectura' -f /root/.ssh/mobilink_deploy_ro
   sudo cat /root/.ssh/mobilink_deploy_ro.pub
   ```

2. En el navegador: GitHub → `jcruset-create/mobilink` → **Settings → Deploy keys → Add deploy key**.
   - Título: `VPS OVH pasarela (solo lectura)`.
   - Clave: la línea `ssh-ed25519 …` que ha salido. Es la **pública**, puede verse.
   - **NO** marques «Allow write access».

3. Fija la clave de GitHub y compárala:

   ```bash
   ssh-keyscan -t ed25519 github.com 2>/dev/null | sudo tee /root/.ssh/known_hosts_github >/dev/null
   sudo ssh-keygen -lf /root/.ssh/known_hosts_github
   ```

   Debe decir `SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU github.com (ED25519)`. Compárala con la página de GitHub «GitHub's SSH key fingerprints». **Si no coincide, para.**

4. Clona solo `mobilink-access-server` y fíjalo al commit:

   ```bash
   sudo -i
   SSHGIT="ssh -i /root/.ssh/mobilink_deploy_ro -o IdentitiesOnly=yes -o UserKnownHostsFile=/root/.ssh/known_hosts_github -o StrictHostKeyChecking=yes"
   GIT_SSH_COMMAND="$SSHGIT" git clone --filter=blob:none --no-checkout --sparse git@github.com:jcruset-create/mobilink.git /opt/mobilink-repo
   cd /opt/mobilink-repo
   git config core.sshCommand "$SSHGIT"
   git sparse-checkout set mobilink-access-server
   git fetch origin main
   git checkout --detach <COMMIT>
   git log -1 --format='%H %s'
   exit
   ORIGEN=/opt/mobilink-repo/mobilink-access-server
   ```

#### Opción B · Paquete copiado desde Windows (W2)

```bash
sha256sum /tmp/pasarela-*.tar.gz
sudo rm -rf /opt/mobilink-paquete && sudo install -d -m 0755 /opt/mobilink-paquete
sudo tar -xzf /tmp/pasarela-*.tar.gz -C /opt/mobilink-paquete --no-same-owner
cat /opt/mobilink-paquete/mobilink-access-server/COMMIT; echo
rm /tmp/pasarela-*.tar.gz
ORIGEN=/opt/mobilink-paquete/mobilink-access-server
```

**Debe salir (A o B):**

- A: el `git log` con `<COMMIT>`;
- B: el `sha256sum` **igual** al de `Get-FileHash` (no importan mayúsculas o minúsculas) y `COMMIT` igual a `<COMMIT>`.

**Si falla:**

- A, «Permission denied (publickey)»: la deploy key no está añadida o tiene otra clave;
- B, el hash no coincide: borra el fichero y repite W2. **No se instala** un paquete con otro hash.

✅ `$ORIGEN` apunta al código de `<COMMIT>`.

> No se guarda **ningún** token de GitHub en el VPS ni se pide en el chat. Si un día hay que quitar el acceso: GitHub → Deploy keys → Delete. Y en el VPS, `sudo rm /root/.ssh/mobilink_deploy_ro*`.

### U2b · Node oficial (el de Ubuntu no ejecuta TypeScript)

El paquete `nodejs` de Ubuntu 26.04 viene compilado **sin TypeScript** y la pasarela no arranca con él (`ERR_NO_TYPESCRIPT`). Se instala el Node oficial de nodejs.org en `/opt/nodejs`, verificado, sin tocar el de Ubuntu ni el `PATH`:

```bash
sudo bash "$ORIGEN/deployment/instalar-node.sh" v24.23.0
```

**Debe salir:**

- `gpgv: Good signature from …` (alguien del equipo de publicación de Node) y `node-v24.23.0-linux-x64.tar.xz: OK`;
- `Node v24.23.0 (/opt/nodejs/node-v24.23.0-linux-x64/bin/node) · TypeScript: sí`;
- `El usuario mobilink-access puede ejecutarlo.` (solo si ya existe; en la primera instalación aún no);
- `Ahora: v24.23.0`.

**Si falla:**

- «FIRMA NO VÁLIDA» o «EL SHA-256 NO COINCIDE»: **para**. No se ha instalado nada;
- error de `curl` (403, 404): pega la línea.

> Si lo instalaste a mano (pasos N1–N5) en `/opt/nodejs/actual`, este paso no hace falta: `/opt/nodejs/actual/bin/node -p 'process.features.typescript'` tiene que dar `strip`.

✅ `/opt/nodejs/actual/bin/node -v` da `v24.23.0`.

### U3 · Instalar (sin arrancar)

```bash
sudo NODE=/opt/nodejs/actual/bin/node COMMIT=<COMMIT> bash "$ORIGEN/deployment/instalar.sh"
```

**Debe salir:**

- `Ubuntu 26.04.1 LTS`;
- `VPN: openvpn-client@mobilink activa` y la red `192.168.255.0/24`;
- `Node v24.23.0 (/opt/nodejs/actual/bin/node) · TypeScript: sí`;
- `pasarela.env: NODE=/opt/nodejs/actual/bin/node` (la primera vez);
- `Copiada <fecha>-<12 primeros del commit>`;
- `Instalado (sin arrancar)`.

**Si falla:**

- «Falta COMMIT» o «El código es el commit …, no el pedido»: el código no es `<COMMIT>`. Repite U2;
- «no ejecuta TypeScript» o «No se instala nada: hace falta un Node que ejecute TypeScript»: falta U2b, o falta `NODE=` en la orden;
- «AVISO: mobilink-access no puede leer …rut241-puerta01.pem»: el certificado es público. Dale lectura al grupo del servicio, sin tocar nada más:

  ```bash
  sudo chgrp mobilink-access /etc/mobilink/certs/rut241-puerta01.pem
  sudo chmod 0640 /etc/mobilink/certs/rut241-puerta01.pem
  sudo chmod o+x /etc/mobilink /etc/mobilink/certs
  ```

✅ `systemctl is-enabled mobilink-access-server` dice `enabled` y `systemctl is-active mobilink-access-server` dice `inactive`.

### U4 · Registro de Puerta 01

```bash
sudo install -m 0640 -o root -g mobilink-access "$ORIGEN/deployment/puerta-01.dispositivos.json" /etc/mobilink-access/dispositivos.json
sudo nano /etc/mobilink-access/dispositivos.json
```

En `nano`, sustituye **solo** los marcadores de `telefonosProtegidos`:

```json
"telefonosProtegidos": ["<TELEFONO_PROTEGIDO_1>", "<TELEFONO_PROTEGIDO_2>"],
```

Pon los números administrativos que el router **ya tiene** en el grupo «Puerta». Míralos en la web del router (por la VPN): Services → Mobile Utilities → User groups → Puerta. Pon tantos como haya, **cada uno entre comillas**, en formato nacional (`"6XXXXXXXX"`), o `[]` si no hay ninguno. Por ejemplo (números inventados):

```json
"telefonosProtegidos": ["600000001", "20999"],
```

**Número corto corporativo.** El registro de Puerta 01 ya admite cortos de **5 cifras** (`"numerosCortos": {"cifras": [5]}`) y de ninguna otra longitud. Ponlo en la lista entre comillas, como en el ejemplo. Si el corto tuviera otra longitud, cambia el `5` por la suya; no añadas longitudes «por si acaso».

El resto del registro ya está hecho para Puerta 01:

- host `Teltonika209727BE89D0`;
- huella real del certificado;
- grupo «Puerta», sección `auto`;
- `dout1` con 2000 ms;
- etapa `laboratorio`.

**Debe salir:** nada; el fichero se guarda.

**Si falla:** si ya tenías un `dispositivos.json` con datos reales, no lo pises: compáralo antes con `sudo diff`.

✅ `sudo grep -c '<TELEFONO' /etc/mobilink-access/dispositivos.json` da `0`.

### U5 · Secretos

1. Genera el secreto de firma **directamente** en el fichero, sin que pase por la pantalla:

   ```bash
   S=$(openssl rand -hex 32); sudo sed -i "s/^PASARELA_SECRETOS=.*/PASARELA_SECRETOS=$S/" /etc/mobilink-access/pasarela.env; unset S
   sudo grep -E '^(PASARELA_MODO|PASARELA_HOST|PASARELA_REDES_PERMITIDAS|DISPOSITIVOS_FICHERO)=' /etc/mobilink-access/pasarela.env
   ```

2. Pon las credenciales del usuario de la API del router:

   ```bash
   sudo nano /etc/mobilink-access/secretos.env
   ```

   Una sola línea, entre comillas simples:

   ```text
   RUT_REUS_PUERTA_01='{"usuario":"<USUARIO_API_ROUTER>","contrasena":"<CONTRASENA_ROUTER>"}'
   ```

   - Usa el usuario con el que la API ya funcionó.
   - La contraseña no puede llevar comillas simples.

3. Comprueba los permisos:

   ```bash
   sudo stat -c '%a %U:%G %n' /etc/mobilink-access/*
   ```

**Debe salir:**

- `PASARELA_MODO=simulacion`, `PASARELA_HOST=127.0.0.1`, `PASARELA_REDES_PERMITIDAS=192.168.255.0/24` y `DISPOSITIVOS_FICHERO=/etc/mobilink-access/dispositivos.json`;
- todos los ficheros `640 root:mobilink-access`.

**Si falla:** si `PASARELA_MODO` no es `simulacion`, ponlo con `nano`. **No se arranca en modo real.**

✅ Simulación, solo en 127.0.0.1, ficheros 0640.

### U6 · Comprobar la configuración (sin red)

```bash
sudo mobilink-access diagnostico config
```

- **Debe salir:** `Configuración OK.`. En simulación también avisa de que no se ha hablado con ningún router.
- **Si falla:** el mensaje dice el campo exacto. Lo típico:
  - «marcador sin rellenar»: vuelve a U4;
  - «telefonosProtegidos, entrada N está escrita como número, sin comillas»: en U4, pon esa entrada entre comillas;
  - «telefonosProtegidos, entrada N (***XYZ): … no admite números cortos» o «… sólo admite números cortos de 5 cifras»: esa entrada es un corto y falta `numerosCortos` o tiene otra longitud (U4);
  - «no ejecuta TypeScript»: falta `NODE=/opt/nodejs/actual/bin/node` en `/etc/mobilink-access/pasarela.env` (U2b y U3);
  - «PASARELA_SECRETOS tiene el valor de ejemplo»: vuelve a U5.1.
- ✅ `Configuración OK.`

### U7 · Saludo TLS verificado con el router real (solo lectura; no manda órdenes)

```bash
sudo mobilink-access diagnostico tls reus-puerta-01
```

- **Debe salir:**
  - `Teltonika209727BE89D0 → 192.168.255.6 (dentro de 192.168.255.0/24)`;
  - `OK · TLSv1.3 · … · saludo en … ms`.
- **Si falla:**
  - `DESTINO_NO_PERMITIDO`: `/etc/hosts` apunta fuera de la VPN. **Para**;
  - «falta la CA»: ver [CERTIFICADOS.md](CERTIFICADOS.md);
  - error de huella: el certificado del router no es el fijado. **Para**.
- ✅ `OK · TLSv1.3`.

### U8 · Arrancar en SIMULACIÓN

```bash
sudo systemctl start mobilink-access-server
systemctl is-active mobilink-access-server
curl -s http://127.0.0.1:8787/health; echo
```

- **Debe salir:** `active` y `{"ok":true,"modo":"simulacion",…}`.
- **Si falla:** `journalctl -u mobilink-access-server -n 50 --no-pager` dice por qué. Está en simulación: no se ha mandado nada al router.
- ✅ Activo y en simulación. Siguen las pruebas 1 a 3 de [PRUEBAS-LABORATORIO.md](PRUEBAS-LABORATORIO.md).

### U9 · ⛔ Publicar la pasarela con Cloudflare Tunnel (opción recomendada)

Por qué esta opción: [RENDER-VPS.md](RENDER-VPS.md). **No abre ningún puerto ni toca UFW**, pero publica la pasarela: necesita tu autorización.

Requisitos:

- un dominio con el DNS en Cloudflare;
- que tu plan de Zero Trust permita crear tokens de servicio.

1. **Navegador · panel de Cloudflare Zero Trust**
   - Networks → Tunnels → **Create a tunnel** (Cloudflared), nombre `mobilink-accesos`.
   - Elige «Debian / 64-bit». El panel enseña cómo instalar `cloudflared` y la orden `sudo cloudflared service install <TOKEN>`.
   - Public Hostname: subdominio `accesos`, tu dominio, servicio **HTTP** `127.0.0.1:8787`.

2. **VPS:** pega **tal cual**, en la sesión SSH, las órdenes de instalación que te da el panel, incluida la del token. El token **no** se copia a ningún otro sitio.

3. **Navegador · Zero Trust:**
   - Access → Service Auth → **Service Tokens → Create**, nombre `render-mobilink`.
   - Copia el **Client ID** y el **Client Secret** directamente al panel de Render (R3). El secreto solo se enseña una vez.

4. **Navegador · Zero Trust:**
   - Access → Applications → **Add an application → Self-hosted**, dominio `accesos.<dominio>`.
   - Una sola política: acción **Service Auth**, incluir **Service Token = render-mobilink**.
   - Ninguna otra regla.

5. **VPS:**

   ```bash
   systemctl is-active cloudflared
   sudo ss -ltnp | grep -v -E '127\.0\.0\.|\[::1\]|sshd'
   sudo ufw status numbered
   ```

6. **Windows PowerShell:**

   ```powershell
   curl.exe -s -o NUL -w "%{http_code}`n" https://accesos.<dominio>/health
   ```

**Debe salir:**

- `active`;
- ninguna escucha nueva hacia fuera (solo lo que ya había, como `sshd`);
- **las mismas** reglas de UFW que en U1;
- desde Windows, `302` o `403`. Access bloquea a quien no lleva el token: **es lo correcto**.

**Si falla:**

- Windows recibe `200`: la aplicación de Access no cubre ese dominio. **Para** y revísala;
- si no puedes crear tokens de servicio, usa la opción A de [GUIA-VPS.md, paso 8](GUIA-VPS.md#8-publicar-la-api), también con autorización.

✅ Túnel activo, sin puertos nuevos y bloqueado sin token.

---

## PANEL DE SUPABASE

Orden y razones: [DESPLIEGUE-APP.md](DESPLIEGUE-APP.md).

### S1 · Comprobación previa (solo lectura)

En SQL Editor → New query, pega `mobilink-access-server/docs/sql/verificar-0019.sql` y pulsa Run.

- **Debe salir:** `todo_ok: false` y `dispositivos: 0`.
- **Si falla:** si `todo_ok` ya es `true`, la migración ya está aplicada: salta a S3.
- ✅ Antes de migrar y sin dispositivos.

### S2 · ⛔ Migración 0019

Pega **entero** `supabase/migrations/self_storage/0019_accesos_laboratorio.sql` y pulsa Run.

- **Debe salir:** `Success. No rows returned`.
- **Si falla:** es idempotente: corrige la causa y vuelve a ejecutarla entera.
- ✅ Sin errores.

### S3 · Verificación

Vuelve a pegar `verificar-0019.sql`.

- **Debe salir:** `todo_ok: true` e `indices_invalidos: 0`.
- **Si falla:** mira qué campo sale `false` y sigue la tabla «Si algo sale mal» de [DESPLIEGUE-APP.md](DESPLIEGUE-APP.md).
- ✅ `todo_ok: true`.

---

## PANEL DE RENDER

### R1 · Comprobar el servicio (solo mirar)

En el servicio `sea-tarragona`:

| Dónde | Qué mirar | Qué debe decir |
|---|---|---|
| Settings → Instance type | El plan de la instancia | **No** «Free». Una instancia gratuita se duerme: la primera apertura tras un rato tardaría decenas de segundos |
| Settings → Region | La región | Frankfurt |
| Settings → Build & Deploy | Auto-Deploy | «On Commit»: un merge despliega solo (R2) |
| Connect → Outbound | Las IP de salida | Solo se anotan. Con la opción B no se usan para nada |

**Si falla:** si es «Free», dímelo antes de seguir: se decide si se cambia la instancia.

✅ Datos anotados.

### R2 · ⛔ Merge del PR #893 y despliegue

Solo después de S3, con la CI verde y el diff contra `main` revisado.

- Merge en GitHub.
- En Render → Events, espera al despliegue del commit del merge.

**Debe salir:**

- el deploy en **Live**;
- en Logs, **no** aparece `No se ha podido preparar el esquema de Self Storage`.

**Si falla:** Events → deploy anterior → **Rollback**. La base no se toca.

✅ Desplegado y sin errores de esquema.

### R3 · Variables de la pasarela

Solo con U9 hecho. Settings → Environment → Add:

| Variable | Valor |
|---|---|
| `ACCESS_GATEWAY_URL` | `https://accesos.<dominio>` |
| `ACCESS_GATEWAY_SECRET` | Lo que da en el VPS `sudo sed -n 's/^PASARELA_SECRETOS=//p' /etc/mobilink-access/pasarela.env`. Se copia de la terminal al panel, sin pasar por ningún otro sitio |
| `ACCESS_GATEWAY_CF_CLIENT_ID` | El Client ID del token de servicio (U9.3) |
| `ACCESS_GATEWAY_CF_CLIENT_SECRET` | El Client Secret del token de servicio (U9.3) |

**No** añadas `SS_ACCESS_DIRECT_DEVICES`: las conexiones directas con routers se quedan apagadas.

Guardar provoca un despliegue nuevo.

**Debe salir:** el deploy nuevo en Live.

✅ Live.

---

## PANEL DE MOBILINK

### M1 · La pasarela se ve

Ve a Control de accesos → **Puertas y dispositivos**.

- **Debe salir:** la pasarela con el distintivo **SIMULACIÓN** y la clave `reus-puerta-01`.
- **Si falla:**
  - «no configurada»: revisa R3;
  - «la pasarela rechazó la firma»: el secreto de Render no es el del VPS, o el reloj del VPS va mal (`timedatectl`);
  - «Cloudflare Access rechazó al servidor»: revisa el token y la política de U9.
- ✅ SIMULACIÓN y la clave a la vista.

### M2 · Alta del dispositivo en LABORATORIO

**Nuevo dispositivo:**

- Centro: Reus.
- Nombre: `Mobilink Reus - Puerta 01`.
- **Conexión: Pasarela VPS.**
- **Clave en la pasarela:** `reus-puerta-01`.
- Salida `dout1`, con **Clave de su puerta en la pasarela** `reus-principal`.
- **Etapa: Laboratorio.**

Guarda y pulsa **Probar conexión**.

- **Debe salir:** «En línea», con su latencia, y los distintivos **LABORATORIO** y **SIMULACIÓN**.
- **Si falla:** «La pasarela no tiene ese dispositivo»: la clave no coincide con `reus-puerta-01`.
- ✅ En línea, en laboratorio.

### M3 · La puerta

**Nueva puerta:**

- Centro: Reus.
- Nombre: `Puerta 01 (laboratorio)`.
- **Salida del dispositivo:** `Mobilink Reus - Puerta 01 · dout1`.

Guarda. **No** pulses «Sincronizar» en Gestionar teléfonos.

- **Debe salir:** en la lista, la puerta con «Dispositivo · salida» rellenado.
- ✅ Puerta enlazada.

**Fin de la instalación.** Siguen las [pruebas de laboratorio](PRUEBAS-LABORATORIO.md), desde la 4.
