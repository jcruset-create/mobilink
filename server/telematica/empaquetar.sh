#!/usr/bin/env bash
# Empaqueta el receptor de Telemática en UN fichero: receptor.mjs.
#
#   bash server/telematica/empaquetar.sh [carpeta de salida]     (por defecto: dist-telematica)
#
# Lo usan el Dockerfile y la CI, para que lo que se prueba sea lo mismo que lo
# que se despliega. El fichero resultante solo necesita Node: lleva dentro el
# cliente de PostgreSQL y nada más. No incluye las migraciones (el receptor no
# las aplica), ni el simulador, ni el catálogo AVL (el receptor guarda los
# valores crudos y no los interpreta).
set -euo pipefail

cd "$(dirname "$0")/../.."
SALIDA="${1:-dist-telematica}"
mkdir -p "$SALIDA"

# `pg` hace un require() opcional de `pg-native`, que no usamos: se deja fuera.
# El banner da un require() al paquete ESM, porque `pg` es CommonJS y lo
# necesita para los módulos de Node.
npx esbuild server/telematica/receptor/principal.ts \
  --bundle --platform=node --format=esm --target=node22 \
  --external:pg-native \
  --banner:js="import { createRequire as __crearRequire } from 'node:module'; const require = __crearRequire(import.meta.url);" \
  --legal-comments=none \
  --outfile="$SALIDA/receptor.mjs"

# Comprobación mínima: sin configuración tiene que negarse a arrancar con el
# código 78 (configuración no válida) y sin tocar ninguna base de datos.
set +e
env -i PATH="$PATH" node "$SALIDA/receptor.mjs" >/dev/null 2>&1
CODIGO=$?
set -e
if [ "$CODIGO" -ne 78 ]; then
  echo "El paquete no se comporta como se espera sin configuración (salió con $CODIGO, se esperaba 78)" >&2
  exit 1
fi
echo "Paquete listo: $SALIDA/receptor.mjs ($(wc -c < "$SALIDA/receptor.mjs") bytes)"
