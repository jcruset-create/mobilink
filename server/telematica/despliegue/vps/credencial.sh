#!/usr/bin/env bash
# Crea la credencial del receptor SIN que la contraseña salga del VPS.
#
#   sudo bash credencial.sh --ref <REF_DEL_PROYECTO> --pooler <HOST_DEL_POOLER>
#
# Qué hace:
#   1. Genera una contraseña aleatoria de 64 caracteres hexadecimales.
#   2. La escribe en TEL_DATABASE_URL de /etc/mobilink-telematica/receptor.env
#      (0640 root:mobilink-tel). No la enseña en pantalla.
#   3. Calcula su huella SCRAM-SHA-256 (la forma en que PostgreSQL guarda las
#      contraseñas) y escribe en /root/tel_receptor_produccion.sql la orden que
#      se pega en el editor SQL de Supabase. Esa orden lleva la HUELLA, no la
#      contraseña: con ella no se puede iniciar sesión, y Supabase nunca ve la
#      contraseña en claro.
#
# Si ya hay una credencial en el fichero, no hace nada salvo con --rotar
# (genera una nueva y la orden pasa a ser «alter role … password …»).
#
# Necesita: el instalador ya ejecutado (crea receptor.env) y Node en
# /opt/nodejs/actual/bin/node (o NODE=/ruta/a/node).
set -euo pipefail

CONF=/etc/mobilink-telematica/receptor.env
SALIDA_SQL=/root/tel_receptor_produccion.sql
USUARIO=tel_receptor_produccion
NODE="${NODE:-/opt/nodejs/actual/bin/node}"
REF="" POOLER="" ROTAR=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ref) REF="${2:-}"; shift 2 ;;
    --pooler) POOLER="${2:-}"; shift 2 ;;
    --rotar) ROTAR=1; shift ;;
    *) echo "Opción desconocida: $1" >&2; exit 2 ;;
  esac
done

[[ $EUID -eq 0 ]] || { echo "Ejecutar como root (sudo)" >&2; exit 1; }
[[ "$REF" =~ ^[a-z0-9]{20}$ ]] || { echo "--ref debe ser la referencia del proyecto (20 letras y números)" >&2; exit 2; }
[[ "$POOLER" =~ ^[a-z0-9.-]+\.pooler\.supabase\.com$ ]] || {
  echo "--pooler debe ser el host del pooler de Supabase (…pooler.supabase.com), sin usuario ni puerto" >&2; exit 2; }
[[ -f "$CONF" ]] || { echo "Falta $CONF: ejecuta antes instalar.sh" >&2; exit 1; }
[[ -x "$NODE" ]] || { echo "No encuentro Node en $NODE" >&2; exit 1; }

if grep -qE '^TEL_DATABASE_URL=.*CONTRASEÑA' "$CONF"; then
  ORDEN=create
elif grep -qE '^TEL_DATABASE_URL=' "$CONF"; then
  [[ $ROTAR -eq 1 ]] || { echo "Ya hay una credencial en $CONF. Para cambiarla: --rotar" >&2; exit 1; }
  ORDEN=alter
else
  ORDEN=create
fi

umask 077
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Contraseña y huella en el mismo proceso de Node; la contraseña va a un
# fichero 0600 y nunca a la salida estándar ni a la línea de órdenes.
"$NODE" -e '
const c = require("node:crypto"), fs = require("node:fs");
const clave = c.randomBytes(32).toString("hex");
const sal = c.randomBytes(16), iter = 4096;
const salada = c.pbkdf2Sync(clave, sal, iter, 32, "sha256");
const hmac = (k, t) => c.createHmac("sha256", k).update(t).digest();
const almacenada = c.createHash("sha256").update(hmac(salada, "Client Key")).digest();
const servidor = hmac(salada, "Server Key");
fs.writeFileSync(process.argv[1] + "/clave", clave, { mode: 0o600 });
fs.writeFileSync(process.argv[1] + "/huella",
  `SCRAM-SHA-256$${iter}:${sal.toString("base64")}$${almacenada.toString("base64")}:${servidor.toString("base64")}`,
  { mode: 0o600 });
' "$TMP"

CLAVE="$(cat "$TMP/clave")"
HUELLA="$(cat "$TMP/huella")"
URL="postgresql://${USUARIO}.${REF}:${CLAVE}@${POOLER}:5432/postgres"

# Sustituye solo la línea TEL_DATABASE_URL, conservando el resto y los permisos.
awk -v linea="TEL_DATABASE_URL=${URL}" '
  /^TEL_DATABASE_URL=/ { if (!hecho) print linea; hecho = 1; next }
  { print }
  END { if (!hecho) print linea }
' "$CONF" > "$TMP/env"
install -m 0640 -o root -g mobilink-tel "$TMP/env" "$CONF"
unset CLAVE URL

if [[ "$ORDEN" == create ]]; then
  SQL="create role ${USUARIO} login nosuperuser nocreatedb nocreaterole noreplication nobypassrls
  connection limit 8 password '${HUELLA}' in role tel_receptor;"
else
  SQL="alter role ${USUARIO} password '${HUELLA}';"
fi
printf '%s\n' "-- Pegar en el editor SQL de Supabase (producción). Lleva la HUELLA SCRAM," \
  "-- no la contraseña. Generado el $(date -u +%FT%TZ) en $(hostname)." "$SQL" > "$SALIDA_SQL"
chmod 0600 "$SALIDA_SQL"

echo "Credencial escrita en $CONF (la contraseña no se enseña)."
echo
echo "Orden para el editor SQL de Supabase (también en $SALIDA_SQL):"
echo
cat "$SALIDA_SQL"
