#!/usr/bin/env bash
# Instalación de la pasarela en el VPS que YA está preparado (Ubuntu 24.04 o
# 26.04, acceso SSH con clave, UFW activo y la VPN de RMS funcionando como
# openvpn-client@mobilink). Idempotente: se puede repetir.
#
#   sudo NODE=/opt/nodejs/actual/bin/node COMMIT=<sha> bash mobilink-access-server/deployment/instalar.sh [--con-caddy]
#
# NODE: el Node OFICIAL que ejecutará la pasarela (deployment/instalar-node.sh).
# El de Ubuntu 26.04 NO vale: se compila sin TypeScript. Si no se da, se usa
# la línea NODE= de /etc/mobilink-access/pasarela.env o el node del PATH, y
# si ése no ejecuta TypeScript, el instalador SE PARA sin instalar nada.
#
# COMMIT: el commit revisado que se instala (ver actualizar.sh). Sin él, o si
# el código no es ese commit, no se instala nada.
#
# Qué hace:
#   1. comprueba el sistema y AVISA (no cambia) del estado de la VPN;
#   2. instala lo mínimo que falte (curl, openssl, jq) SIN actualizar el
#      resto del sistema, y comprueba que el Node elegido ejecuta TypeScript;
#   3. crea el usuario de servicio «mobilink-access» (sin shell ni sudo);
#   4. crea /etc/mobilink-access (configuración y secretos, 0750/0640) y
#      /var/lib/mobilink-access (datos), sin pisar lo que ya haya;
#   5. copia la primera versión a /opt/mobilink-access-server/versiones y
#      enlaza «actual»; instala el servicio, la herramienta `mobilink-access`
#      y las tareas diarias (copia, caducidades, vigilancia).
#   6. con --con-caddy, instala Caddy del repositorio de Ubuntu y deja un
#      Caddyfile de ejemplo al lado (no sustituye el que haya).
#
# Qué NO hace, a propósito:
#   · no instala, reconfigura ni reinicia OpenVPN (ya funciona);
#   · no toca el cortafuegos (deployment/cortafuegos.sh lo propone y sólo lo
#     aplica con autorización expresa);
#   · no hace «apt upgrade» ni cambia SSH;
#   · no arranca el servicio: antes hay que poner secretos y registro.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then echo "Ejecutar como root" >&2; exit 1; fi
ORIGEN="$(cd "$(dirname "$0")/.." && pwd)"
CON_CADDY=0
[[ "${1:-}" == "--con-caddy" ]] && CON_CADDY=1
if [[ -z "${COMMIT:-}" ]]; then
  echo "Falta COMMIT=<sha>: el commit revisado que se instala (docs/GUIA-VPS.md, paso 2)." >&2
  exit 2
fi

echo "== 1. Sistema"
. /etc/os-release
echo "   $PRETTY_NAME"
case "$VERSION_ID" in 24.04|26.04) ;; *) echo "   AVISO: probado en Ubuntu 24.04/26.04; esta es $VERSION_ID." ;; esac
if systemctl is-active --quiet openvpn-client@mobilink; then
  echo "   VPN: openvpn-client@mobilink activa"
else
  echo "   AVISO: openvpn-client@mobilink no está activa. No se toca; la pasarela no llegará a los routers sin ella."
fi
if ip -4 -o addr show 2>/dev/null | grep -q ' 192\.168\.255\.'; then
  echo "   VPN: este VPS tiene dirección en 192.168.255.0/24"
else
  echo "   AVISO: no hay ninguna interfaz en 192.168.255.0/24 (¿VPN caída o red distinta?)."
fi

echo "== 2. Paquetes mínimos (sin actualizar el sistema) y Node"
export DEBIAN_FRONTEND=noninteractive
faltan=()
for p in curl openssl jq ca-certificates; do dpkg -s "$p" >/dev/null 2>&1 || faltan+=("$p"); done
if [[ ${#faltan[@]} -gt 0 ]]; then
  apt-get update
  apt-get -y install --no-upgrade "${faltan[@]}"
fi
# El Node que usará la pasarela: NODE=… al llamar, o el de pasarela.env, o el del PATH.
NODE_PASARELA="${NODE:-}"
if [[ -z "$NODE_PASARELA" && -f /etc/mobilink-access/pasarela.env ]]; then
  NODE_PASARELA="$(sed -n 's/^NODE=//p' /etc/mobilink-access/pasarela.env | tail -n 1)"
fi
NODE_PASARELA="${NODE_PASARELA:-$(command -v node || true)}"
# Prueba de verdad (un .ts con un tipo). El paquete «nodejs» de Ubuntu 26.04 no la pasa.
if [[ -z "$NODE_PASARELA" ]] || ! NODE="$NODE_PASARELA" sh "$ORIGEN/deployment/mobilink-node" --comprobar | sed 's/^/   /'; then
  echo "   No se instala nada: hace falta un Node que ejecute TypeScript." >&2
  echo "   1) sudo bash $ORIGEN/deployment/instalar-node.sh v24.23.0   (docs/GUIA-VPS.md, «1. Node»)" >&2
  echo "   2) repite con: sudo NODE=/opt/nodejs/actual/bin/node COMMIT=$COMMIT bash $ORIGEN/deployment/instalar.sh" >&2
  exit 1
fi

echo "== 2b. Comprobaciones previas (no se cambia nada si alguna falla)"
previas=()
# Puerto local: si el servicio NO está en marcha y alguien ya escucha en él, la pasarela no podría arrancar.
PUERTO_LOCAL="$( (set -a; . /etc/mobilink-access/pasarela.env 2>/dev/null; echo "${PASARELA_PUERTO:-8787}") )"
if ! systemctl is-active --quiet mobilink-access-server 2>/dev/null && command -v ss >/dev/null && ss -ltnH "sport = :$PUERTO_LOCAL" 2>/dev/null | grep -q .; then
  previas+=("el puerto local $PUERTO_LOCAL ya está ocupado por otro proceso (ss -ltnp 'sport = :$PUERTO_LOCAL')")
fi
# Ficheros de configuración que ya existan: formato y permisos (los secretos no pueden ser legibles por todos).
if [[ -f /etc/mobilink-access/dispositivos.json ]] && ! jq empty /etc/mobilink-access/dispositivos.json 2>/dev/null; then
  previas+=("/etc/mobilink-access/dispositivos.json no es JSON válido")
fi
for f in /etc/mobilink-access/secretos.env /etc/mobilink-access/pasarela.env; do
  if [[ -f "$f" ]] && [[ "$(stat -c '%a' "$f")" =~ [1-7]$ ]]; then
    previas+=("$f es legible por cualquier usuario (sudo chmod 0640 $f)")
  fi
done
for p in systemctl runuser install jq curl; do command -v "$p" >/dev/null || previas+=("falta la orden «$p»"); done
if [[ ${#previas[@]} -gt 0 ]]; then
  for x in "${previas[@]}"; do echo "   NO: $x" >&2; done
  echo "   No se ha instalado nada. Corrige lo anterior y repite." >&2
  exit 1
fi
echo "   puerto $PUERTO_LOCAL libre (o en uso por la propia pasarela), formato y permisos correctos"

echo "== 3. Usuario de servicio"
id mobilink-access >/dev/null 2>&1 || useradd --system --home /var/lib/mobilink-access --shell /usr/sbin/nologin mobilink-access
echo "   mobilink-access ($(id mobilink-access))"

echo "== 4. Configuración y datos"
install -d -m 0750 -o root -g mobilink-access /etc/mobilink-access
install -d -m 0750 -o mobilink-access -g mobilink-access /var/lib/mobilink-access
[[ -f /etc/mobilink-access/pasarela.env ]] || install -m 0640 -o root -g mobilink-access "$ORIGEN/.env.example" /etc/mobilink-access/pasarela.env
# Que el servicio y las herramientas usen el MISMO Node que se acaba de comprobar.
if ! grep -q '^NODE=' /etc/mobilink-access/pasarela.env; then
  printf '\n# Node que ejecuta la pasarela (comprobado por el instalador).\nNODE=%s\n' "$NODE_PASARELA" >> /etc/mobilink-access/pasarela.env
  echo "   pasarela.env: NODE=$NODE_PASARELA"
elif [[ "$(sed -n 's/^NODE=//p' /etc/mobilink-access/pasarela.env | tail -n 1)" != "$NODE_PASARELA" ]]; then
  echo "   AVISO: pasarela.env ya tiene otro NODE=; no se cambia. El comprobado es $NODE_PASARELA." >&2
fi
if ! runuser -u mobilink-access -- "$NODE_PASARELA" -v >/dev/null 2>&1; then
  echo "   AVISO: el usuario mobilink-access no puede ejecutar $NODE_PASARELA (permisos de la carpeta)." >&2
fi
[[ -f /etc/mobilink-access/secretos.env ]] || install -m 0640 -o root -g mobilink-access /dev/null /etc/mobilink-access/secretos.env
[[ -f /etc/mobilink-access/dispositivos.json ]] || install -m 0640 -o root -g mobilink-access "$ORIGEN/deployment/dispositivos.ejemplo.json" /etc/mobilink-access/dispositivos.json
# Los certificados de los routers (públicos) tienen que poder leerse con el usuario del servicio.
jq -r '.dispositivos[].certificado' /etc/mobilink-access/dispositivos.json 2>/dev/null | while read -r c; do
  if [[ ! -f "$c" ]]; then
    echo "   AVISO: el registro apunta a $c, que no existe."
  elif ! runuser -u mobilink-access -- test -r "$c"; then
    echo "   AVISO: mobilink-access no puede leer $c. Es un certificado público:"
    echo "          sudo chgrp mobilink-access '$c' && sudo chmod 0640 '$c'   (y o+x en sus carpetas)"
  else
    echo "   certificado legible: $c"
  fi
done

echo "== 5. Código, servicio y tareas"
bash "$ORIGEN/deployment/actualizar.sh" --solo-copiar
install -m 0644 "$ORIGEN/deployment/mobilink-access-server.service" /etc/systemd/system/mobilink-access-server.service
install -m 0755 "$ORIGEN/deployment/mobilink-access" /usr/local/bin/mobilink-access
install -m 0755 "$ORIGEN/deployment/copia-seguridad.sh" /usr/local/sbin/mobilink-access-copia
install -m 0755 "$ORIGEN/deployment/comprobar-caducidades.sh" /usr/local/sbin/mobilink-access-caducidades
install -m 0755 "$ORIGEN/deployment/vigilar.sh" /usr/local/sbin/mobilink-access-vigilar
cat > /etc/cron.d/mobilink-access <<'CRON'
# Copia diaria de la configuración y el registro de operaciones (03:17).
17 3 * * * root /usr/local/sbin/mobilink-access-copia >> /var/log/mobilink-access-copia.log 2>&1
# Aviso de certificados (VPN y routers) que caducan en menos de 30 días (lunes 08:23).
23 8 * * 1 root /usr/local/sbin/mobilink-access-caducidades >> /var/log/mobilink-access-caducidades.log 2>&1
# Vigilancia cada 5 minutos: servicio, /health y VPN. Sólo escribe si algo falla.
*/5 * * * * root /usr/local/sbin/mobilink-access-vigilar
CRON
systemctl daemon-reload
systemctl enable mobilink-access-server.service >/dev/null

if [[ $CON_CADDY -eq 1 ]]; then
  echo "== 6. Caddy (repositorio de Ubuntu)"
  dpkg -s caddy >/dev/null 2>&1 || apt-get -y install --no-upgrade caddy
  install -m 0644 "$ORIGEN/deployment/Caddyfile" /etc/caddy/Caddyfile.mobilink-ejemplo
  echo "   Ejemplo en /etc/caddy/Caddyfile.mobilink-ejemplo (no se ha tocado /etc/caddy/Caddyfile)."
fi

echo
echo "Instalado (sin arrancar). Siguientes pasos (docs/GUIA-VPS.md):"
echo "  1. Secretos:  /etc/mobilink-access/pasarela.env  y  secretos.env"
echo "  2. Registro:  /etc/mobilink-access/dispositivos.json (huella: mobilink-access fijar-certificado huella <pem>)"
echo "  3. Comprobar: sudo mobilink-access diagnostico config  y  diagnostico tls <dispositivo>"
echo "  4. Arrancar:  sudo systemctl start mobilink-access-server && sudo mobilink-access listo"
echo "               («active» en systemd sólo es ARRANCADO; LISTO es cuando /health contesta)"
echo "  5. Publicar la API (Caddy y puerto 443): necesita autorización; ver deployment/cortafuegos.sh"
