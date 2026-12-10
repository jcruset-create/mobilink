#!/usr/bin/env bash
# Instala (o actualiza) el Node OFICIAL de nodejs.org que usa la pasarela, en
# /opt/nodejs, verificado. No toca el Node de Ubuntu, ni el PATH, ni apt.
#
#   sudo bash mobilink-access-server/deployment/instalar-node.sh v24.23.0
#
# Por qué: el paquete «nodejs» de Ubuntu 26.04 se compila sin TypeScript
# (--without-amaro) y la pasarela no puede arrancar con él.
#
# Qué hace, en orden, y para en cuanto algo no cuadra:
#   1. descarga el paquete, SHASUMS256.txt y su firma (.sig) de nodejs.org,
#      y las claves de quien publica Node (github.com/nodejs/release-keys);
#   2. comprueba la FIRMA de SHASUMS256.txt y el SHA-256 del paquete;
#   3. lo descomprime en /opt/nodejs/node-<versión>-linux-<arq> (root, 0755);
#   4. comprueba que ese Node ejecuta TypeScript (mobilink-node --comprobar);
#   5. sólo entonces apunta /opt/nodejs/actual a la versión nueva.
#
# No reinicia la pasarela: eso se hace a mano, cuando se decida
# (sudo systemctl restart mobilink-access-server). Las versiones anteriores
# se quedan en /opt/nodejs para poder volver (ln -sfn … /opt/nodejs/actual).
set -euo pipefail

if [[ $EUID -ne 0 ]]; then echo "Ejecutar como root (sudo)" >&2; exit 1; fi
V="${1:-}"
if ! [[ "$V" =~ ^v(2[2-9]|[3-9][0-9])\.[0-9]{1,3}\.[0-9]{1,3}$ ]]; then
  echo "Uso: sudo bash $0 v24.23.0   (una versión exacta de Node 22 o superior, con la «v»)" >&2
  exit 2
fi
case "$(uname -m)" in
  x86_64) ARQ=x64 ;;
  aarch64) ARQ=arm64 ;;
  *) echo "Arquitectura no prevista: $(uname -m)" >&2; exit 2 ;;
esac
for p in curl gpgv sha256sum tar xz; do
  command -v "$p" >/dev/null || { echo "Falta «$p» (sudo apt install curl gpgv coreutils tar xz-utils)" >&2; exit 1; }
done
LANZADOR="$(cd "$(dirname "$0")" && pwd)/mobilink-node"
PAQUETE="node-$V-linux-$ARQ.tar.xz"
DESTINO="/opt/nodejs/node-$V-linux-$ARQ"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"

echo "== 1. Descarga ($PAQUETE)"
curl -fsSLO "https://nodejs.org/dist/$V/$PAQUETE"
curl -fsSLO "https://nodejs.org/dist/$V/SHASUMS256.txt"
curl -fsSLO "https://nodejs.org/dist/$V/SHASUMS256.txt.sig"
curl -fsSLo claves-node.kbx "https://raw.githubusercontent.com/nodejs/release-keys/HEAD/gpg-only-active-keys/pubring.kbx"

echo "== 2. Firma y SHA-256"
if ! gpgv --keyring "$TMP/claves-node.kbx" SHASUMS256.txt.sig SHASUMS256.txt; then
  echo "FIRMA NO VÁLIDA: no se instala nada." >&2
  exit 1
fi
if ! grep " $PAQUETE\$" SHASUMS256.txt | sha256sum -c -; then
  echo "EL SHA-256 NO COINCIDE: no se instala nada." >&2
  exit 1
fi

echo "== 3. Descomprimir en $DESTINO"
install -d -m 0755 /opt/nodejs
if [[ -d "$DESTINO" ]]; then
  echo "   Ya existe: se deja como está."
else
  tar -xJf "$PAQUETE" -C "$TMP" --no-same-owner
  chmod -R go-w "$TMP/node-$V-linux-$ARQ"
  mv "$TMP/node-$V-linux-$ARQ" "$DESTINO"
fi

echo "== 4. ¿Ejecuta la pasarela?"
NODE="$DESTINO/bin/node" sh "$LANZADOR" --comprobar
if id mobilink-access >/dev/null 2>&1; then
  runuser -u mobilink-access -- "$DESTINO/bin/node" -v >/dev/null && echo "   El usuario mobilink-access puede ejecutarlo."
fi

echo "== 5. /opt/nodejs/actual → $DESTINO"
antes="$(readlink -f /opt/nodejs/actual 2>/dev/null || echo 'ninguna')"
ln -sfn "$DESTINO" /opt/nodejs/actual
echo "   Antes: $antes"
echo "   Ahora: $(/opt/nodejs/actual/bin/node -v)"
echo
echo "Hecho. La pasarela usa este Node si /etc/mobilink-access/pasarela.env tiene:"
echo "   NODE=/opt/nodejs/actual/bin/node"
echo "Para que el servicio lo use YA: sudo systemctl restart mobilink-access-server (sólo si estaba en marcha y se decide)."
