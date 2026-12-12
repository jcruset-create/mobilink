#!/usr/bin/env bash
# Instala (o actualiza) el receptor de Telemática en el VPS. Idempotente.
#
#   sudo PAQUETE=/tmp/receptor-paquete bash /tmp/receptor-paquete/despliegue/instalar.sh
#
# La carpeta es la del artefacto «receptor-telematica-<commit>» de la CI
# (Actions → Tests Telemática), descomprimido: receptor.mjs,
# receptor.mjs.sha256, COMMIT y la carpeta despliegue/ con estos scripts. La
# huella cubre el receptor y los scripts.
#
# Lo que HACE:
#   - comprueba la huella SHA-256 del paquete y que Node ejecuta el receptor;
#   - crea el usuario de servicio «mobilink-tel» (sin shell, sin sudo);
#   - copia el paquete a /opt/mobilink-telematica/versiones/<fecha>-<commit>
#     y lo enlaza como «actual» (la versión anterior se queda, para volver);
#   - crea /etc/mobilink-telematica/receptor.env desde la plantilla SI NO EXISTE;
#   - instala el servicio systemd, habilitado.
#
# Lo que NO hace (cada cosa necesita autorización y es un paso aparte):
#   - no abre el puerto 5027 en el cortafuegos (cortafuegos.sh);
#   - no arranca el servicio la primera vez; si ya estaba en marcha, lo reinicia
#     con la versión nueva;
#   - no toca la pasarela de Accesos, la VPN, SSH ni ningún otro servicio;
#   - no instala Node: usa el que ya hay en /opt/nodejs/actual.
set -euo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
NODE="${NODE:-/opt/nodejs/actual/bin/node}"
PAQUETE="${PAQUETE:?Indica PAQUETE=/carpeta/con/receptor.mjs}"
DESTINO=/opt/mobilink-telematica
CONF=/etc/mobilink-telematica

[[ $EUID -eq 0 ]] || { echo "Ejecutar como root (sudo)." >&2; exit 1; }
for f in receptor.mjs receptor.mjs.sha256 COMMIT; do
  [[ -f "$PAQUETE/$f" ]] || { echo "Falta $PAQUETE/$f" >&2; exit 1; }
done
COMMIT="$(tr -dc '0-9a-f' < "$PAQUETE/COMMIT")"
[[ ${#COMMIT} -eq 40 ]] || { echo "COMMIT no es un hash de 40 caracteres" >&2; exit 1; }

echo "→ Huella del paquete"
(cd "$PAQUETE" && sha256sum -c receptor.mjs.sha256)

echo "→ Node"
[[ -x "$NODE" ]] || { echo "No encuentro Node en $NODE (el de la pasarela: mobilink-access-server/docs/GUIA-VPS.md, paso 1)." >&2; exit 1; }
"$NODE" -v
# Sin configuración el receptor tiene que negarse a arrancar con 78, sin tocar nada.
set +e
env -i PATH=/usr/bin:/bin "$NODE" "$PAQUETE/receptor.mjs" >/dev/null 2>&1
CODIGO=$?
set -e
[[ $CODIGO -eq 78 ]] || { echo "El paquete no responde como se espera sin configuración (salió con $CODIGO, se esperaba 78)." >&2; exit 1; }

echo "→ Usuario y carpetas"
id mobilink-tel >/dev/null 2>&1 || useradd --system --no-create-home --home /nonexistent --shell /usr/sbin/nologin mobilink-tel
install -d -m 0755 -o root -g root "$DESTINO" "$DESTINO/versiones"
install -d -m 0750 -o root -g mobilink-tel "$CONF"

VERSION="$DESTINO/versiones/$(date -u +%Y%m%d-%H%M%S)-${COMMIT:0:12}"
install -d -m 0755 -o root -g root "$VERSION"
install -m 0644 -o root -g root "$PAQUETE/receptor.mjs" "$PAQUETE/receptor.mjs.sha256" "$PAQUETE/COMMIT" "$VERSION/"
ANTERIOR=""
[[ -L "$DESTINO/actual" ]] && ANTERIOR="$(readlink -f "$DESTINO/actual")"
ln -sfn "$VERSION" "$DESTINO/actual"
echo "   versión: $VERSION"
[[ -n "$ANTERIOR" ]] && echo "   anterior (para volver): $ANTERIOR"

if [[ ! -f "$CONF/receptor.env" ]]; then
  install -m 0640 -o root -g mobilink-tel "$AQUI/receptor.env.ejemplo" "$CONF/receptor.env"
  echo "   creada $CONF/receptor.env desde la plantilla: HAY QUE RELLENARLA antes de arrancar."
fi
PERMISOS="$(stat -c '%a %U:%G' "$CONF/receptor.env")"
[[ "$PERMISOS" == "640 root:mobilink-tel" ]] || echo "   ⚠ $CONF/receptor.env tiene $PERMISOS; debería ser 640 root:mobilink-tel"

echo "→ Servicio"
install -m 0644 -o root -g root "$AQUI/mobilink-telematica.service" /etc/systemd/system/mobilink-telematica.service
systemctl daemon-reload
systemctl enable mobilink-telematica.service >/dev/null
if systemctl is-active --quiet mobilink-telematica; then
  systemctl restart mobilink-telematica
  echo "   estaba en marcha: reiniciado con la versión nueva."
else
  echo "   instalado y habilitado, SIN arrancar."
fi

cat <<FIN

Siguiente (cada paso, con autorización):
  1. Rellenar $CONF/receptor.env (TEL_DATABASE_URL del usuario tel_receptor_produccion y la CA).
  2. Arrancar:   sudo systemctl start mobilink-telematica
                 curl -s http://127.0.0.1:9090/salud
                 journalctl -u mobilink-telematica -n 50 --no-pager
  3. Abrir 5027: sudo bash $AQUI/cortafuegos.sh            (enseña el plan)
                 sudo bash $AQUI/cortafuegos.sh --aplicar
Volver a la versión anterior:
  sudo ln -sfn <carpeta anterior> $DESTINO/actual && sudo systemctl restart mobilink-telematica
Retirarlo del todo (no borra datos de la base):
  sudo systemctl disable --now mobilink-telematica && sudo ufw delete limit 5027/tcp
FIN
