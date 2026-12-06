#!/usr/bin/env bash
# Cortafuegos del VPS (ufw). Ejecutar como root DESPUÉS de comprobar que
# entras por SSH con tu clave.
#
#   ADMIN_IP=203.0.113.10 bash cortafuegos.sh
#
# Entrante: sólo SSH (desde tu IP si la das; si no, con límite de intentos) y
# 80/443 para Caddy (80 hace falta para el certificado de Let's Encrypt).
# El puerto de la pasarela (8787) NO se abre: sólo escucha en 127.0.0.1.
# La VPN es saliente (el VPS se conecta al Hub de RMS): no abre nada.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then echo "Ejecutar como root" >&2; exit 1; fi

ufw --force reset
ufw default deny incoming
ufw default allow outgoing

if [[ -n "${ADMIN_IP:-}" ]]; then
  ufw allow from "$ADMIN_IP" to any port 22 proto tcp comment "SSH administracion"
else
  ufw limit 22/tcp comment "SSH con limite de intentos"
fi
ufw allow 80/tcp comment "Caddy: certificado Let's Encrypt"
ufw allow 443/tcp comment "Caddy: API de la pasarela"

ufw --force enable
ufw status verbose
