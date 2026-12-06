# Guía de instalación del VPS (OVHcloud VPS-1, Ubuntu 24.04)

Esta guía va paso a paso desde un ordenador con **Windows** hasta la pasarela funcionando en el VPS, conectada a la VPN de RMS.

Hay órdenes que se ejecutan en tu **Windows** y otras en el **VPS**. Cada bloque dice dónde.

> **No pegues en ningún chat** contraseñas, el fichero `.ovpn`, secretos ni claves privadas. Todo eso va directo del sitio donde lo tengas al VPS.

**Datos que usaremos**

- IP pública del VPS: la del correo de OVHcloud (aquí, `IP_DEL_VPS`).
- Usuario inicial: el que indique OVHcloud (en Ubuntu suele ser `ubuntu`).
- Router: `Mobilink - Puerta 01`, IP VPN `192.168.255.6`, puerto 443.
- Cliente VPN del servidor: `Mobilink-API-Server`.

---

## 1. Primer acceso por SSH

**Windows** (PowerShell): Windows 10 y 11 ya traen `ssh`.

```powershell
ssh ubuntu@IP_DEL_VPS
```

La primera vez te pedirá confirmar la huella del servidor (`yes`) y la contraseña del correo de OVHcloud.

## 2. Actualizar el sistema

**VPS:**

```bash
sudo apt update && sudo apt -y upgrade
sudo reboot
```

Vuelve a entrar al cabo de un minuto.

## 3. Usuario de servicio

La pasarela no corre como `root` ni como tu usuario. El instalador del paso 11 crea `mobilink-access`: sin shell, sin `sudo` y sin contraseña.

Para administrar, usa tu usuario (`ubuntu`).

## 4. Claves SSH (y cerrar la entrada por contraseña)

**Windows** (PowerShell):

1. Crea tu clave, si no tienes. Ponle una frase de paso.

   ```powershell
   ssh-keygen -t ed25519 -C "admin-mobilink"
   ```

2. Cópiala al VPS:

   ```powershell
   type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh ubuntu@IP_DEL_VPS "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
   ```

3. Comprueba que entras **sin contraseña** (solo la frase de tu clave):

   ```powershell
   ssh ubuntu@IP_DEL_VPS
   ```

**VPS** (solo después de comprobar que entras con la clave):

```bash
sudo tee /etc/ssh/sshd_config.d/10-mobilink.conf >/dev/null <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
EOF
sudo sshd -t && sudo systemctl reload ssh
```

> Deja abierta la sesión actual y prueba a entrar desde **otra** ventana antes de cerrarla. Si algo falla, sigues dentro para deshacerlo.

## 5. Instalar OpenVPN

Lo instala el paso 11. Si quieres hacerlo ya:

```bash
sudo apt -y install openvpn
```

## 6. Pasar el fichero `.ovpn` al VPS sin exponerlo

**Windows** (PowerShell), desde la carpeta donde descargaste el `.ovpn` del cliente `Mobilink-API-Server`:

```powershell
scp .\Mobilink-API-Server.ovpn ubuntu@IP_DEL_VPS:/tmp/mobilink-rms.ovpn
```

**VPS:**

```bash
sudo install -m 0600 -o root -g root /tmp/mobilink-rms.ovpn /etc/openvpn/client/mobilink-rms.conf
shred -u /tmp/mobilink-rms.ovpn
```

Después, borra la copia del `.ovpn` de la carpeta de descargas de tu Windows o guárdala en un sitio cifrado.

## 7. Proteger las claves de la VPN

- El fichero queda como `root:root` con permisos 0600: solo `root` lo puede leer.
- Si el `.ovpn` pide usuario y contraseña (`auth-user-pass` sin fichero), crea uno:

  ```bash
  sudo install -m 0600 /dev/null /etc/openvpn/client/mobilink-rms.auth
  sudo nano /etc/openvpn/client/mobilink-rms.auth     # línea 1: usuario · línea 2: contraseña
  sudo sed -i 's|^auth-user-pass.*|auth-user-pass /etc/openvpn/client/mobilink-rms.auth|' /etc/openvpn/client/mobilink-rms.conf
  ```

- La copia diaria del paso 17 incluye `/etc/openvpn/client` y queda en una carpeta solo de `root` (0600).

## 8. VPN permanente con systemd

**VPS:**

```bash
sudo systemctl enable --now openvpn-client@mobilink-rms
systemctl status openvpn-client@mobilink-rms --no-pager
ip -brief addr | grep tun
```

Debe aparecer una interfaz `tun0` con una IP `192.168.255.x`. Para comprobar que vuelve sola tras un reinicio:

```bash
sudo reboot
# … al volver a entrar:
systemctl is-active openvpn-client@mobilink-rms
```

## 9. Conectividad con el router

**VPS:**

```bash
ping -c 3 192.168.255.6
```

Si el ping está bloqueado en el router, no pasa nada: lo importante es el paso 10.

## 10. Puerto HTTPS 443 del router

**VPS:**

```bash
timeout 5 bash -c '</dev/tcp/192.168.255.6/443' && echo "443 abierto"
```

## 11. Instalar la pasarela

**VPS:**

```bash
sudo apt -y install git
sudo git clone https://github.com/jcruset-create/mobilink.git /opt/mobilink-repo
sudo bash /opt/mobilink-repo/mobilink-access-server/deployment/instalar.sh
```

El repositorio es privado. Para clonarlo hace falta un acceso de solo lectura, por ejemplo una deploy key de GitHub.

Si no quieres dar acceso a GitHub desde el VPS, puedes copiar la carpeta `mobilink-access-server` con `scp -r` desde tu ordenador.

## 12. Variables de entorno y secretos

**VPS:**

1. Genera el secreto de firma que compartirán Mobilink y la pasarela:

   ```bash
   openssl rand -hex 32
   ```

2. Ponlo en `PASARELA_SECRETOS` y deja `PASARELA_MODO=simulacion` de momento:

   ```bash
   sudo nano /etc/mobilink-access/pasarela.env
   ```

   El **mismo** secreto va en Render como variable `ACCESS_GATEWAY_SECRET`. Escríbelo allí directamente, nunca en un chat.

3. Fija el certificado del router y compara la huella:

   ```bash
   cd /opt/mobilink-access-server
   sudo node --experimental-strip-types scripts/fijar-certificado.ts 192.168.255.6 443 /etc/mobilink-access/certificados/reus-puerta-01.pem
   ```

   Compara la huella SHA-256 que sale con la del certificado en la web del router, entrando por la VPN desde tu Windows (Sistema → Administración → Certificados, o el candado del navegador). **Si no coincide, para.**

4. Registro de dispositivos: pon la huella y los teléfonos administrativos protegidos (los que ya tiene el router).

   ```bash
   sudo nano /etc/mobilink-access/dispositivos.json
   ```

5. Credenciales del router: mejor un usuario de servicio (el paso 18 de la lista de comprobaciones) que `admin`.

   ```bash
   sudo nano /etc/mobilink-access/secretos.env
   #   RUT_REUS_PUERTA_01={"usuario":"…","contrasena":"…"}
   ```

## 13. HTTPS con certificado válido (Caddy)

1. Crea un registro DNS `A` (por ejemplo `accesos.tudominio.es`) apuntando a `IP_DEL_VPS`.
2. **VPS:**

   ```bash
   sudo cp /opt/mobilink-repo/mobilink-access-server/deployment/Caddyfile /etc/caddy/Caddyfile
   sudo sed -i 's/accesos.ejemplo-mobilink.es/accesos.tudominio.es/' /etc/caddy/Caddyfile
   sudo systemctl reload caddy
   ```

Caddy pide y renueva solo el certificado de Let's Encrypt.

## 14. Cortafuegos

**VPS** (con tu IP fija de administración, si la tienes):

```bash
sudo ADMIN_IP=TU_IP_PUBLICA bash /opt/mobilink-repo/mobilink-access-server/deployment/cortafuegos.sh
```

Solo entran SSH, 80 y 443. El puerto de la pasarela (8787) no se abre: escucha en 127.0.0.1.

## 15. Servicio automático

**VPS:**

```bash
sudo systemctl start mobilink-access-server
systemctl status mobilink-access-server --no-pager
curl -s https://accesos.tudominio.es/health
```

Debe contestar `{"modo":"simulacion","ok":true,…}`.

Para probar con firma desde el propio VPS, sin mostrar el secreto en pantalla:

```bash
cd /opt/mobilink-access-server
sudo bash -c 'set -a; . /etc/mobilink-access/pasarela.env; PASARELA_SECRETO=${PASARELA_SECRETOS%%,*} PASARELA_URL=http://127.0.0.1:8787 node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/llamar-pasarela.ts GET /devices'
```

**Paso a modo REAL.** Hazlo solo después de la lista de comprobaciones, con alguien delante de la puerta:

1. Cambia a `PASARELA_MODO=real` en `/etc/mobilink-access/pasarela.env`.
2. Reinicia el servicio y comprueba que ha arrancado bien:

   ```bash
   sudo systemctl restart mobilink-access-server
   journalctl -u mobilink-access-server -n 20 --no-pager
   ```

3. Lee el estado y la lista de teléfonos. No abre nada.
4. Haz una primera apertura con `--abrir-de-verdad`.

## 16. Vigilancia y registros

| Qué | Orden |
|---|---|
| Servicio | `journalctl -u mobilink-access-server -f` |
| VPN | `journalctl -u openvpn-client@mobilink-rms -f` |
| Operaciones | `sudo tail -f /var/lib/mobilink-access/operaciones-$(date +%Y-%m).jsonl` |
| Certificados que caducan | `sudo /usr/local/sbin/mobilink-access-caducidades` (también cada lunes, por cron) |

Mobilink vigila la pasarela desde fuera: consulta `/health` y el estado de cada dispositivo. Si se desconectan, la puerta y el dispositivo salen como desconectados en el panel.

## 17. Copias de seguridad

- **OVHcloud:** copia diaria del VPS entero (contratada).
- **Pasarela:** `/usr/local/sbin/mobilink-access-copia` cada noche guarda la configuración, el registro de operaciones y la VPN en `/var/backups/mobilink-access` (14 días, solo `root`).
- **Copia fuera del VPS:** llévala periódicamente a un sitio cifrado (por ejemplo, con `scp` a tu ordenador y guardada en un volumen cifrado).

## 18. Recuperación

| Si… | Qué hacer |
|---|---|
| Se reinicia el VPS | VPN y pasarela arrancan solas (pasos 8 y 15). Comprobar con `systemctl is-active openvpn-client@mobilink-rms mobilink-access-server` |
| Cae la VPN | systemd la reinicia. Mientras tanto la app muestra las puertas «sin conexión», las aperturas desde la app fallan con un mensaje claro y **las llamadas al router siguen abriendo** con los teléfonos ya autorizados |
| Se reinicia el router | La pasarela renueva sola el token y la sesión. Si cambió su certificado (actualización), la conexión se corta: vuelve a fijarlo (paso 12.3) tras comprobar la huella |
| Se pierde el VPS | Nuevo VPS desde la copia de OVHcloud, o instalación limpia (pasos 1 a 15) restaurando `/etc/mobilink-access` y `/etc/openvpn/client` desde la última copia |
| Se filtra un secreto | Generar uno nuevo y ponerlo en `PASARELA_SECRETOS` junto al viejo. Ponerlo en Render. Cuando Render use el nuevo, quitar el viejo. Cambiar la contraseña del usuario del router si fue esa |
