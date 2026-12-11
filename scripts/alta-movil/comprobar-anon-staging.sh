#!/bin/bash
# Lectura REAL con la clave pública (anon) del Supabase de PRUEBAS, por la
# API REST, de las tablas de la 016 y de las nuevas del alta móvil.
# Tras el ensayo de la 016 todas tienen que dar 401 (permiso denegado).
#
#   SUPABASE_ANON_KEY_STAGING=<clave pública de staging> bash scripts/alta-movil/comprobar-anon-staging.sh
#
# Solo staging: el proyecto está fijado y se niega con el de producción.
set -euo pipefail
REF=roninkyaqspavnggmdfm
[ "$REF" = "qhbtpebfkckzmtdcutvv" ] && { echo "Esto es producción: no"; exit 1; }
K="${SUPABASE_ANON_KEY_STAGING:?Falta SUPABASE_ANON_KEY_STAGING}"
malas=0
for t in whatsapp_messages whatsapp_capture_messages whatsapp_capture_sessions assistance_drafts \
         assist_capturas assist_captura_archivados assist_capturav2_registro assist_altas_idempotentes; do
  c=$(curl -s -o /dev/null -w '%{http_code}' -H "apikey: $K" -H "authorization: Bearer $K" \
      "https://$REF.supabase.co/rest/v1/$t?select=*&limit=1")
  case "$c" in
    401|403) echo "OK   $t → $c (denegado)";;
    404)     echo "OK   $t → 404 (no expuesta)";;
    *)       echo "MAL  $t → $c (se puede leer)"; malas=$((malas+1));;
  esac
done
echo "malas: $malas"; [ "$malas" = 0 ]
