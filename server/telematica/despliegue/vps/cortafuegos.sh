#!/usr/bin/env bash
# Abre el puerto del receptor de Telemática (5027/tcp) en UFW.
#
# El VPS YA tiene UFW activo y lo usa la pasarela de Accesos: este script NO
# lo reinicia ni quita ninguna regla, solo AÑADE una.
#
#   bash cortafuegos.sh              # enseña el plan, no cambia nada
#   sudo bash cortafuegos.sh --aplicar
#
# Por qué abierto a cualquier origen: los FMC650 salen a Internet por la red
# móvil (Orange) con IP dinámica y compartida, así que no hay una lista de
# orígenes que se pueda fijar. La protección está en el receptor: solo acepta
# IMEI dados de alta y autorizados, limita conexiones y saludos por IP, el
# tamaño de los paquetes y el caudal (docs/telematica/SEGURIDAD.md).
#
# Abrir un puerto en producción NECESITA AUTORIZACIÓN.
set -euo pipefail
PUERTO="${PUERTO:-5027}"
REGLA="ufw allow ${PUERTO}/tcp comment 'Mobilink telematica: receptor Teltonika'"

if [[ "${1:-}" != "--aplicar" ]]; then
  echo "Plan (no se ha cambiado nada). Regla que se AÑADIRÍA, sin tocar las existentes:"
  echo "  $REGLA"
  echo
  echo "Estado actual:"
  (ufw status numbered 2>/dev/null || echo "  (ufw status necesita sudo)") | sed 's/^/  /'
  echo
  echo "Para retirarla después:  sudo ufw delete allow ${PUERTO}/tcp"
  exit 0
fi

[[ $EUID -eq 0 ]] || { echo "Ejecutar como root" >&2; exit 1; }
ufw status | grep -q "Status: active" || { echo "UFW no está activo: no se aplica nada (revisar a mano)." >&2; exit 1; }
ufw status | grep -qE '^22(/tcp)? +(LIMIT|ALLOW)' || { echo "No veo la regla de SSH (22): no se aplica nada para no perder el acceso." >&2; exit 1; }
systemctl is-active --quiet mobilink-telematica || { echo "El receptor no está en marcha: no tiene sentido abrir el puerto todavía." >&2; exit 1; }
eval "$REGLA"
ufw status verbose
