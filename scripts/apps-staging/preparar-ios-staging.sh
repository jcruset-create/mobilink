#!/usr/bin/env bash
# Convierte el proyecto iOS de una app en su versión de STAGING, para compilarla
# con `flutter build ipa --dart-define=ENTORNO=staging …` y que conviva en el
# iPhone con la de producción. Ver docs/apps-staging.md.
#
#   bash scripts/apps-staging/preparar-ios-staging.sh assist
#   bash scripts/apps-staging/preparar-ios-staging.sh tyrecontrol
#
# Cambia, SOLO en la copia de trabajo:
#   - PRODUCT_BUNDLE_IDENTIFIER del target Runner (Debug, Release y Profile)
#     → <bundle de producción>.staging (RunnerTests no se toca);
#   - CFBundleDisplayName del Info.plist → «… STAGING»;
#   - icono: genera Assets.xcassets/AppIcon-Staging.appiconset (el de producción
#     con una banda naranja «STAGING», scripts/apps-staging/generar-iconos-staging.py)
#     y pone ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon-Staging en el target
#     Runner. El AppIcon.appiconset de producción no se toca.
#
# Necesita python3 con Pillow >= 10.1 para el icono.
#
# Por qué un script y no un xcconfig o un esquema nuevo: en el proyecto el bundle
# id está escrito en los ajustes del target, que mandan sobre cualquier
# xcconfig. Para que un xcconfig pudiera cambiarlo habría que convertir esa línea
# de PRODUCCIÓN en una variable, y la firma de Codemagic («xcode-project
# use-profiles») lee esa línea para elegir el perfil: tocarla es arriesgar la
# entrega de producción. Así, los ficheros del repositorio no cambian y
# producción compila exactamente igual que antes.
#
# Lo usa el workflow manual «ios-*-staging» de codemagic.yaml sobre su checkout
# de usar y tirar. En local deja cambios en ficheros versionados: NO se
# commitean. Para deshacerlo:
#   git checkout -- <app>/ios/Runner.xcodeproj/project.pbxproj <app>/ios/Runner/Info.plist
#   rm -rf <app>/ios/Runner/Assets.xcassets/AppIcon-Staging.appiconset
set -euo pipefail

case "${1:-}" in
  assist)      DIR=flutter_app;     BUNDLE=com.mobilink.assist;             NOMBRE="Mobilink Assist" ;;
  tyrecontrol) DIR=tyrecontrol_app; BUNDLE=com.seatarragona.tyrecontrolApp; NOMBRE="Mobilink TyreControl" ;;
  *) echo "Uso: $0 assist|tyrecontrol" >&2; exit 2 ;;
esac

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
PBX="$RAIZ/$DIR/ios/Runner.xcodeproj/project.pbxproj"
PLIST="$RAIZ/$DIR/ios/Runner/Info.plist"
ICONOS="$RAIZ/$DIR/ios/Runner/Assets.xcassets"

# Primero el icono: si falta Pillow, se para aquí sin haber tocado nada más.
python3 "$RAIZ/scripts/apps-staging/generar-iconos-staging.py" ios \
  "$ICONOS/AppIcon.appiconset" "$ICONOS/AppIcon-Staging.appiconset"

python3 - "$PBX" "$PLIST" "$BUNDLE" "$NOMBRE" <<'PY'
import re, sys
pbx, plist, bundle, nombre = sys.argv[1:]

s = open(pbx, encoding="utf-8").read()
prod = f"PRODUCT_BUNDLE_IDENTIFIER = {bundle};"
stg = f"PRODUCT_BUNDLE_IDENTIFIER = {bundle}.staging;"
icono_prod = "ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;"
icono_stg = "ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon-Staging;"
# Las tres configuraciones (Debug, Release, Profile) del target Runner; el de
# tests no lleva ninguna de las dos líneas. Si el proyecto no es como se
# espera, no se toca nada.
for viejo, nuevo in ((prod, stg), (icono_prod, icono_stg)):
    n_viejo, n_nuevo = s.count(viejo), s.count(nuevo)
    if n_viejo == 3 and n_nuevo == 0:
        s = s.replace(viejo, nuevo)
    elif not (n_viejo == 0 and n_nuevo == 3):
        sys.exit(f"{pbx}: se esperaban 3 «{viejo}» (Debug, Release, Profile) y hay "
                 f"{n_viejo} (+{n_nuevo} ya en staging). No se toca nada.")
open(pbx, "w", encoding="utf-8").write(s)

p = open(plist, encoding="utf-8").read()
patron = re.compile(r"(<key>CFBundleDisplayName</key>\s*<string>)([^<]*)(</string>)")
m = patron.search(p)
if not m:
    sys.exit(f"{plist}: no encuentro CFBundleDisplayName.")
p = patron.sub(lambda m: m.group(1) + f"{nombre} STAGING" + m.group(3), p, count=1)
open(plist, "w", encoding="utf-8").write(p)
PY

echo "iOS de $DIR preparado para STAGING:"
grep -n "PRODUCT_BUNDLE_IDENTIFIER = $BUNDLE" "$PBX"
grep -n "ASSETCATALOG_COMPILER_APPICON_NAME" "$PBX"
grep -n -A1 "CFBundleDisplayName" "$PLIST"
