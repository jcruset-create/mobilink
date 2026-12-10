#!/usr/bin/env bash
# Vigilancia de la pasarela (cron cada 5 minutos). Comprueba, sin tocar nada:
#   · que el servicio está activo y /health contesta;
#   · que la VPN (openvpn-client@mobilink) está activa y hay dirección en la red de RMS.
# Si algo falla lo escribe en el registro del sistema (logger, etiqueta
# «mobilink-access-vigilancia») y sale con 1; si todo va bien, no escribe nada.
#   journalctl -t mobilink-access-vigilancia --since today
set -uo pipefail
PUERTO=$(set -a; . /etc/mobilink-access/pasarela.env 2>/dev/null; echo "${PASARELA_PUERTO:-8787}")
RED="${RED_VPN:-192.168.255.}"
fallos=()
systemctl is-active --quiet mobilink-access-server || fallos+=("servicio mobilink-access-server parado")
curl -fsS --max-time 3 "http://127.0.0.1:$PUERTO/health" >/dev/null 2>&1 || fallos+=("/health no contesta en 127.0.0.1:$PUERTO")
systemctl is-active --quiet openvpn-client@mobilink || fallos+=("VPN openvpn-client@mobilink parada")
ip -4 -o addr show 2>/dev/null | grep -q " ${RED//./\\.}" || fallos+=("sin dirección en la red de la VPN (${RED}x)")
if [[ ${#fallos[@]} -gt 0 ]]; then
  for f in "${fallos[@]}"; do logger -t mobilink-access-vigilancia -p user.err "$f"; done
  exit 1
fi
exit 0
