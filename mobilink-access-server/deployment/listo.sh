#!/usr/bin/env bash
# ¿La pasarela está LISTA, no sólo arrancada? (INC-11)
#
#   sudo mobilink-access listo            (espera hasta 30 s)
#   sudo mobilink-access listo 60         (espera hasta 60 s)
#
# systemd dice «active» en cuanto lanza el proceso, ANTES de que la pasarela
# cargue su configuración y abra el puerto. Aquí se distinguen:
#   PARADO     el servicio no está activo
#   ARRANCADO  activo, pero /health aún no contesta (cargando, o fallando)
#   LISTO      /health contesta en 127.0.0.1 con su versión
# Sólo lee: no arranca, no reinicia y no cambia nada. Sale con 0 sólo si LISTO.
set -uo pipefail
ESPERA="${1:-30}"
[[ "$ESPERA" =~ ^[0-9]{1,3}$ ]] || { echo "Uso: listo [segundos]" >&2; exit 2; }
PUERTO=$(set -a; . /etc/mobilink-access/pasarela.env 2>/dev/null; echo "${PASARELA_PUERTO:-8787}")
if ! systemctl is-active --quiet mobilink-access-server; then
  echo "PARADO: el servicio mobilink-access-server no está activo ($(systemctl is-active mobilink-access-server 2>/dev/null))."
  echo "        Mira por qué: journalctl -u mobilink-access-server -n 50 --no-pager"
  exit 1
fi
t0=$(date +%s)
for ((i = 0; i <= ESPERA; i++)); do
  if r=$(curl -fsS --max-time 2 "http://127.0.0.1:$PUERTO/health" 2>/dev/null); then
    v=$(printf '%s' "$r" | jq -r '.version // "?"' 2>/dev/null || echo "?")
    m=$(printf '%s' "$r" | jq -r '.modo // "?"' 2>/dev/null || echo "?")
    echo "LISTO: /health contesta en 127.0.0.1:$PUERTO tras $(( $(date +%s) - t0 )) s · versión $v · modo $m"
    exit 0
  fi
  # Si el proceso se cae mientras esperamos, no tiene sentido seguir.
  systemctl is-active --quiet mobilink-access-server || { echo "PARADO: el servicio se ha parado mientras arrancaba. journalctl -u mobilink-access-server -n 50 --no-pager"; exit 1; }
  sleep 1
done
echo "ARRANCADO pero NO LISTO: el servicio está activo y /health no contesta en 127.0.0.1:$PUERTO tras ${ESPERA} s."
echo "        journalctl -u mobilink-access-server -n 50 --no-pager"
exit 1
