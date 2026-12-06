#!/usr/bin/env bash
# Avisa de los certificados que caducan en menos de 30 días: el de cliente
# de la VPN (dentro del .ovpn) y los fijados de cada router. Un certificado
# caducado corta la VPN o la conexión con el router sin avisar.
#
# Escribe en su registro y sale con código 1 si hay algo por caducar (para
# que una herramienta de vigilancia lo pueda recoger).
#
#   OVPN=… CERTIFICADOS=… comprobar-caducidades.sh   (rutas cambiables para probar)
set -uo pipefail
LIMITE=$((30 * 24 * 3600))
OVPN="${OVPN:-/etc/openvpn/client/mobilink-rms.conf}"
CERTIFICADOS="${CERTIFICADOS:-/etc/mobilink-access/certificados}"
PROBLEMAS=0

revisar() { # $1 = descripción, $2 = certificado en PEM
  local fin
  fin=$(printf '%s\n' "$2" | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
  if [[ -z "$fin" ]]; then
    echo "$(date -Is) AVISO: $1 no se puede leer"
    PROBLEMAS=1
  elif printf '%s\n' "$2" | openssl x509 -noout -checkend "$LIMITE" >/dev/null 2>&1; then
    echo "$(date -Is) ok: $1 hasta $fin"
  else
    echo "$(date -Is) AVISO: $1 caduca el $fin"
    PROBLEMAS=1
  fi
}

if [[ -f "$OVPN" ]]; then
  pem=$(sed -n '/<cert>/,/<\/cert>/p' "$OVPN" | sed '1d;$d')
  if [[ -n "$pem" ]]; then revisar "certificado de cliente de la VPN" "$pem"; fi
fi
for c in "$CERTIFICADOS"/*.pem; do
  [[ -f "$c" ]] || continue
  revisar "certificado del router $(basename "$c" .pem)" "$(cat "$c")"
done
exit $PROBLEMAS
