#!/usr/bin/env bash
# Cortafuegos de la pasarela. El VPS YA tiene UFW activo con SSH limitado:
# este script NO lo reinicia ni quita ninguna regla. Sólo AÑADE lo que hace
# falta para publicar la API de la pasarela por HTTPS (Caddy):
#
#   443/tcp  la API (el servidor de Mobilink en Render llama aquí)
#   80/tcp   sólo para que Let's Encrypt emita y renueve el certificado
#
# Abrir puertos en producción NECESITA AUTORIZACIÓN. Por eso, sin
# argumentos sólo enseña lo que haría:
#
#   bash cortafuegos.sh                      # enseña el plan, no cambia nada
#   sudo bash cortafuegos.sh --aplicar       # lo aplica (con autorización)
#   ORIGENES="1.2.3.0/24 5.6.7.8" sudo bash cortafuegos.sh --aplicar
#        # 443 sólo desde esas IP (las de salida de Render), recomendado
#
# El puerto de la pasarela (8787) NO se abre nunca: sólo escucha en 127.0.0.1.
# La VPN es saliente (el VPS se conecta al Hub de RMS): no abre nada.
# Alternativa sin abrir puertos: un túnel saliente (docs/GUIA-VPS.md, «Publicar la API»).
set -euo pipefail

reglas=()
if [[ -n "${ORIGENES:-}" ]]; then
  for o in $ORIGENES; do reglas+=("ufw allow proto tcp from $o to any port 443 comment 'Mobilink pasarela: API desde Render'"); done
else
  reglas+=("ufw allow 443/tcp comment 'Mobilink pasarela: API (HTTPS, Caddy)'")
fi
reglas+=("ufw allow 80/tcp comment 'Mobilink pasarela: certificado Lets Encrypt'")

if [[ "${1:-}" != "--aplicar" ]]; then
  echo "Plan (no se ha cambiado nada). Reglas que se AÑADIRÍAN, sin tocar las existentes:"
  printf '  %s\n' "${reglas[@]}"
  echo
  echo "Estado actual:"
  (ufw status numbered 2>/dev/null || echo "  (ufw status necesita sudo)") | sed 's/^/  /'
  exit 0
fi

if [[ $EUID -ne 0 ]]; then echo "Ejecutar como root" >&2; exit 1; fi
if ! ufw status | grep -q "Status: active"; then echo "UFW no está activo: no se aplica nada (revisar a mano)." >&2; exit 1; fi
if ! ufw status | grep -qE '^22(/tcp)? +(LIMIT|ALLOW)'; then echo "No veo la regla de SSH (22): no se aplica nada para no perder el acceso." >&2; exit 1; fi
for r in "${reglas[@]}"; do eval "$r"; done
ufw status verbose
