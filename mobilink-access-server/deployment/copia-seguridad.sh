#!/usr/bin/env bash
# Copia diaria de la pasarela: configuración (incluidos los secretos, por eso
# la copia es 0600 y sólo de root) y registro de operaciones. Se guardan 14
# días en el propio VPS; la copia diaria de OVHcloud cubre la pérdida del VPS.
#
# Para llevarla fuera (recomendado), copiar /var/backups/mobilink-access a
# otro sitio cifrado; no se automatiza aquí para no dejar otra credencial.
set -euo pipefail
umask 077
DIR=/var/backups/mobilink-access
mkdir -p "$DIR"
FECHA=$(date -u +%Y%m%d-%H%M%S)
tar -czf "$DIR/pasarela-$FECHA.tar.gz" \
  /etc/mobilink-access \
  /var/lib/mobilink-access \
  /etc/mobilink/certs \
  /etc/openvpn/client 2>/dev/null || true
find "$DIR" -name 'pasarela-*.tar.gz' -mtime +14 -delete
echo "$(date -Is) copia hecha: $DIR/pasarela-$FECHA.tar.gz"
