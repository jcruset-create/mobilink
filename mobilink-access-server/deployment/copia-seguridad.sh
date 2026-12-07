#!/usr/bin/env bash
# Copia diaria de la pasarela (cron, 03:17): configuración, secretos,
# registro de operaciones, certificados de los routers y configuración de la
# VPN. Lleva SECRETOS (contraseñas de routers, secreto de firma, clave de la
# VPN), así que:
#   · la carpeta es 0700 y cada copia 0600, de root;
#   · si algo falla, se dice y se sale con error (no se esconde);
#   · se comprueba que la copia se puede leer antes de dar por buena;
#   · se guardan 14 días en el propio VPS.
#
# Llevarla fuera del VPS (recomendado) SOLO cifrada, por ejemplo:
#   sudo tar -C /var/backups -cf - mobilink-access | gpg --symmetric --cipher-algo AES256 -o copia.tar.gpg
# No se automatiza aquí para no dejar otra credencial en el VPS.
set -euo pipefail
if [[ $EUID -ne 0 ]]; then echo "Ejecutar como root" >&2; exit 1; fi
umask 077
DIR=/var/backups/mobilink-access
install -d -m 0700 -o root -g root "$DIR"
chmod 0700 "$DIR"
exec 9>"$DIR/.bloqueo"
flock -n 9 || { echo "$(date -Is) ya hay otra copia en marcha" >&2; exit 1; }

FECHA=$(date -u +%Y%m%d-%H%M%S)
DESTINO="$DIR/pasarela-$FECHA.tar.gz"
rutas=()
for r in /etc/mobilink-access /var/lib/mobilink-access /etc/mobilink/certs /etc/openvpn/client; do
  if [[ -e "$r" ]]; then rutas+=("${r#/}"); else echo "$(date -Is) AVISO: no existe $r (no se copia)" >&2; fi
done
[[ ${#rutas[@]} -gt 0 ]] || { echo "$(date -Is) ERROR: nada que copiar" >&2; exit 1; }

# El registro de operaciones puede crecer mientras se copia: eso no es un error.
# 0 = bien; 1 = algún fichero cambió durante la copia (aceptable); otro = fallo.
rc=0
tar --warning=no-file-changed -C / -czf "$DESTINO.parcial" "${rutas[@]}" || rc=$?
if [[ $rc -gt 1 ]]; then
  rm -f "$DESTINO.parcial"
  echo "$(date -Is) ERROR: la copia ha fallado (tar salió con $rc)" >&2
  exit 1
fi
if ! tar -tzf "$DESTINO.parcial" >/dev/null; then
  rm -f "$DESTINO.parcial"
  echo "$(date -Is) ERROR: la copia no se puede leer; se descarta" >&2
  exit 1
fi
chmod 0600 "$DESTINO.parcial"
mv -f "$DESTINO.parcial" "$DESTINO"
find "$DIR" -maxdepth 1 -name 'pasarela-*.tar.gz' -mtime +14 -delete
echo "$(date -Is) copia hecha: $DESTINO ($(du -h "$DESTINO" | cut -f1))"
