#!/usr/bin/env bash
# Instalación de la pasarela en un VPS Ubuntu 24.04. Idempotente: se puede
# repetir. Ejecutar como root desde la carpeta del repositorio clonado:
#
#   sudo bash mobilink-access-server/deployment/instalar.sh
#
# Qué hace:
#   1. actualiza el sistema e instala Node 22, OpenVPN, Caddy, ufw,
#      fail2ban y actualizaciones automáticas de seguridad;
#   2. crea el usuario de servicio «mobilink-access» (sin shell ni sudo);
#   3. copia la pasarela a /opt/mobilink-access-server;
#   4. crea /etc/mobilink-access (config y secretos, 0750/0640) y
#      /var/lib/mobilink-access (datos);
#   5. instala los servicios de systemd y la copia de seguridad diaria.
#
# Qué NO hace (a mano, siguiendo la guía): copiar el .ovpn, poner secretos,
# fijar certificados, editar el dominio de Caddy, activar el cortafuegos y
# cerrar el acceso SSH por contraseña.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then echo "Ejecutar como root" >&2; exit 1; fi
ORIGEN="$(cd "$(dirname "$0")/.." && pwd)"
DESTINO=/opt/mobilink-access-server

echo "== 1. Sistema y paquetes"
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get -y upgrade
apt-get -y install ca-certificates curl gnupg openssl openvpn ufw fail2ban unattended-upgrades debian-keyring debian-archive-keyring apt-transport-https

if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get -y install nodejs
fi
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<22||(a===22&&b<6)) { console.error("Hace falta Node >= 22.6"); process.exit(1) }'

if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update
  apt-get -y install caddy
fi
dpkg-reconfigure -f noninteractive unattended-upgrades

echo "== 2. Usuario de servicio"
id mobilink-access >/dev/null 2>&1 || useradd --system --home /var/lib/mobilink-access --shell /usr/sbin/nologin mobilink-access

echo "== 3. Código"
install -d -m 0755 "$DESTINO"
cp -r "$ORIGEN/src" "$ORIGEN/scripts" "$ORIGEN/package.json" "$ORIGEN/README.md" "$DESTINO/"
chown -R root:root "$DESTINO"

echo "== 4. Configuración y datos"
install -d -m 0750 -o root -g mobilink-access /etc/mobilink-access /etc/mobilink-access/certificados
install -d -m 0750 -o mobilink-access -g mobilink-access /var/lib/mobilink-access
[[ -f /etc/mobilink-access/pasarela.env ]] || install -m 0640 -o root -g mobilink-access "$ORIGEN/.env.example" /etc/mobilink-access/pasarela.env
[[ -f /etc/mobilink-access/secretos.env ]] || install -m 0640 -o root -g mobilink-access /dev/null /etc/mobilink-access/secretos.env
[[ -f /etc/mobilink-access/dispositivos.json ]] || install -m 0640 -o root -g mobilink-access "$ORIGEN/deployment/dispositivos.ejemplo.json" /etc/mobilink-access/dispositivos.json

echo "== 5. Servicios"
install -m 0644 "$ORIGEN/deployment/mobilink-access-server.service" /etc/systemd/system/mobilink-access-server.service
install -m 0755 "$ORIGEN/deployment/copia-seguridad.sh" /usr/local/sbin/mobilink-access-copia
install -m 0755 "$ORIGEN/deployment/comprobar-caducidades.sh" /usr/local/sbin/mobilink-access-caducidades
cat > /etc/cron.d/mobilink-access <<'CRON'
# Copia diaria de la configuración y el registro de operaciones (03:17).
17 3 * * * root /usr/local/sbin/mobilink-access-copia >> /var/log/mobilink-access-copia.log 2>&1
# Aviso de certificados (VPN y routers) que caducan en menos de 30 días (lunes 08:23).
23 8 * * 1 root /usr/local/sbin/mobilink-access-caducidades >> /var/log/mobilink-access-caducidades.log 2>&1
CRON
systemctl daemon-reload
systemctl enable mobilink-access-server.service

echo
echo "Instalado. Siguientes pasos (guía, docs/GUIA-VPS.md):"
echo "  · VPN: /etc/openvpn/client/mobilink-rms.conf  y  systemctl enable --now openvpn-client@mobilink-rms"
echo "  · Secretos: /etc/mobilink-access/pasarela.env y secretos.env"
echo "  · Certificado de cada router: scripts/fijar-certificado.ts"
echo "  · Caddy: dominio en /etc/caddy/Caddyfile"
echo "  · Cortafuegos: deployment/cortafuegos.sh"
echo "  · Arrancar: systemctl start mobilink-access-server && journalctl -u mobilink-access-server -f"
