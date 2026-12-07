#!/usr/bin/env bash
# Instala una versión nueva de la pasarela, con vuelta atrás.
#
#   sudo bash deployment/actualizar.sh            # desde la carpeta del repositorio actualizado
#   sudo bash deployment/actualizar.sh --volver   # vuelve a la versión anterior
#   sudo bash deployment/actualizar.sh --lista    # versiones instaladas
#
# Cada versión va en /opt/mobilink-access-server/versiones/<fecha>-<commit>
# y «actual» es un enlace a la que está en marcha. Al actualizar:
#   1. se copia la versión nueva (propiedad de root, sólo lectura para el servicio);
#   2. se comprueba la configuración CON la versión nueva (diagnostico config);
#      si falla, no se cambia nada;
#   3. se cambia el enlace y se reinicia el servicio;
#   4. se espera a que /health conteste; si no contesta en 20 s, se vuelve
#      sola a la versión anterior y se reinicia.
# Se guardan las 5 últimas versiones. La configuración (/etc/mobilink-access)
# y los datos (/var/lib/mobilink-access) no se tocan.
set -euo pipefail
if [[ $EUID -ne 0 ]]; then echo "Ejecutar como root" >&2; exit 1; fi

BASE=/opt/mobilink-access-server
VERSIONES=$BASE/versiones
ACTUAL=$BASE/actual
SERVICIO=mobilink-access-server
ORIGEN="$(cd "$(dirname "$0")/.." && pwd)"
SOLO_COPIAR=0

puerto() { (set -a; . /etc/mobilink-access/pasarela.env 2>/dev/null; echo "${PASARELA_PUERTO:-8787}"); }

esperar_salud() {
  local p; p=$(puerto)
  for _ in $(seq 1 20); do
    if curl -fsS --max-time 2 "http://127.0.0.1:$p/health" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

cambiar_a() { # $1 = carpeta de la versión
  ln -sfn "$1" "$ACTUAL.nuevo"
  mv -Tf "$ACTUAL.nuevo" "$ACTUAL"
}

case "${1:-}" in
  --lista)
    ls -1 "$VERSIONES" 2>/dev/null | sed "s|^|  |"
    echo "actual → $(readlink "$ACTUAL" 2>/dev/null || echo '(ninguna)')"
    exit 0 ;;
  --volver)
    actual=$(readlink -f "$ACTUAL")
    anterior=$(ls -1d "$VERSIONES"/*/ 2>/dev/null | sed 's|/$||' | sort | grep -B1 -x "$actual" | head -1)
    if [[ -z "$anterior" || "$anterior" == "$actual" ]]; then echo "No hay versión anterior a $(basename "$actual")." >&2; exit 1; fi
    echo "Volviendo de $(basename "$actual") a $(basename "$anterior")"
    cambiar_a "$anterior"
    systemctl restart "$SERVICIO"
    if esperar_salud; then echo "OK: en marcha con $(basename "$anterior")."; else echo "La pasarela no contesta: journalctl -u $SERVICIO -n 50" >&2; exit 1; fi
    exit 0 ;;
  --solo-copiar) SOLO_COPIAR=1 ;;
  "") ;;
  *) echo "Uso: actualizar.sh [--volver|--lista]" >&2; exit 2 ;;
esac

commit=$(git -C "$ORIGEN" rev-parse --short HEAD 2>/dev/null || echo sin-git)
nueva="$VERSIONES/$(date -u +%Y%m%d-%H%M%S)-$commit"
install -d -m 0755 "$VERSIONES"
install -d -m 0755 "$nueva"
cp -r "$ORIGEN/src" "$ORIGEN/scripts" "$ORIGEN/deployment" "$ORIGEN/docs" "$ORIGEN/package.json" "$ORIGEN/README.md" "$nueva/"
[[ -f "$ORIGEN/.env.example" ]] && cp "$ORIGEN/.env.example" "$nueva/"
chown -R root:root "$nueva"
chmod -R go-w "$nueva"
chmod 0755 "$nueva/deployment/mobilink-node" "$nueva/deployment/mobilink-access"
echo "Copiada $(basename "$nueva")"

if [[ $SOLO_COPIAR -eq 1 ]]; then
  [[ -e "$ACTUAL" ]] || cambiar_a "$nueva"
  exit 0
fi

# 2. Configuración comprobada con el código nuevo, como el usuario del servicio.
echo "Comprobando la configuración con la versión nueva…"
if ! (set -a; . /etc/mobilink-access/pasarela.env; . /etc/mobilink-access/secretos.env; set +a; cd "$nueva" && runuser -u mobilink-access -- "$nueva/deployment/mobilink-node" scripts/diagnostico.ts config); then
  echo "La configuración no pasa con la versión nueva: NO se cambia nada (se borra la copia)." >&2
  rm -rf "$nueva"
  exit 1
fi

anterior=$(readlink -f "$ACTUAL" 2>/dev/null || true)
cambiar_a "$nueva"
install -m 0644 "$nueva/deployment/mobilink-access-server.service" /etc/systemd/system/$SERVICIO.service
install -m 0755 "$nueva/deployment/mobilink-access" /usr/local/bin/mobilink-access
systemctl daemon-reload
systemctl restart "$SERVICIO"
if esperar_salud; then
  echo "OK: en marcha con $(basename "$nueva")."
else
  echo "La versión nueva no contesta en /health." >&2
  if [[ -n "$anterior" && -d "$anterior" ]]; then
    echo "Volviendo a $(basename "$anterior")…" >&2
    cambiar_a "$anterior"
    systemctl restart "$SERVICIO"
    esperar_salud && echo "Restaurada $(basename "$anterior")." >&2
  fi
  echo "Revisa: journalctl -u $SERVICIO -n 50" >&2
  exit 1
fi

# Se guardan las 5 últimas.
ls -1d "$VERSIONES"/*/ | sed 's|/$||' | sort | head -n -5 | while read -r vieja; do
  [[ "$vieja" == "$(readlink -f "$ACTUAL")" ]] || rm -rf "$vieja"
done
