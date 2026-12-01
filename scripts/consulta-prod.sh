#!/usr/bin/env bash
# Consulta de SOLO LECTURA a la base de producción de Supabase (TyreControl).
#
#   bash scripts/consulta-prod.sh consulta.sql      la consulta en un fichero
#   bash scripts/consulta-prod.sh < consulta.sql    o por la entrada estándar
#
# Devuelve en JSON el resultado de la ÚLTIMA sentencia.
#
# Solo lectura de verdad, no de palabra: delante de la consulta va
# `set session characteristics as transaction read only`, y la base rechaza
# cualquier escritura («cannot execute ... in a read-only transaction»). Y se
# niega a mandar nada que intente quitar esa protección.
#
# El token NO está aquí: es un secreto de red del entorno de Claude Code, y el
# proxy lo pone en la cabecera Authorization (el «Bearer x» es de relleno).
# Los cambios en producción siguen yendo por migración que se pega a mano.
#
# Permitido sin preguntar en .claude/settings.json; para quitarlo, borrar
# allí la regla «Bash(bash scripts/consulta-prod.sh:*)».
set -euo pipefail

PROYECTO="qhbtpebfkckzmtdcutvv"

if [[ $# -ge 1 ]]; then
  consulta="$(cat -- "$1")"
else
  consulta="$(cat)"
fi

if [[ -z "${consulta//[[:space:]]/}" ]]; then
  echo "Falta la consulta (fichero o entrada estándar)" >&2
  exit 2
fi

# Lo que podría quitar el «solo lectura» no se manda.
if grep -qiE 'read[[:space:]]+write|session[[:space:]]+characteristics|default_transaction_read_only|transaction_read_only|set[[:space:]]+role|set[[:space:]]+session[[:space:]]+authorization|\breset\b|\bcommit\b|\brollback\b|\bbegin\b|start[[:space:]]+transaction' <<<"$consulta"; then
  echo "Rechazada: la consulta intenta tocar el modo de solo lectura o las transacciones" >&2
  exit 3
fi

sql="set session characteristics as transaction read only;
${consulta}"

python3 -c 'import json,sys; print(json.dumps({"query": sys.stdin.read()}))' <<<"$sql" |
  curl -sS -m 90 -X POST "https://api.supabase.com/v1/projects/${PROYECTO}/database/query" \
    -H "Authorization: Bearer x" -H "Content-Type: application/json" --data-binary @-
echo
