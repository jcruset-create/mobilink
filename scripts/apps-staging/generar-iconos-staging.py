#!/usr/bin/env python3
"""Iconos de STAGING a partir de los de producción (ver docs/apps-staging.md).

Lee los iconos que ya hay en el proyecto, les pinta una banda naranja con la
palabra «STAGING» y deja el resultado en OTRA carpeta. Los iconos de
producción no se tocan nunca: esta carpeta de salida es la única que escribe.

    # Android: la carpeta res/ de producción → una carpeta res/ extra que el
    # build de staging (android/app/build.gradle.kts) pone por encima.
    python3 generar-iconos-staging.py android <app>/android/app/src/main/res <salida>

    # iOS: el AppIcon.appiconset de producción → un AppIcon-Staging.appiconset
    # (lo llama scripts/apps-staging/preparar-ios-staging.sh).
    python3 generar-iconos-staging.py ios <AppIcon.appiconset> <AppIcon-Staging.appiconset>

Necesita Pillow >= 10.1 (pip install "pillow>=10.1"): solo para compilar la
versión de STAGING; la de producción no ejecuta este script.
"""
import json
import shutil
import sys
from pathlib import Path

try:
    from PIL import Image, ImageDraw, ImageFont
    ImageFont.load_default(size=20)  # Pillow < 10.1 no admite «size».
except Exception as e:  # noqa: BLE001
    sys.exit(
        "Los iconos de STAGING necesitan Pillow >= 10.1 con FreeType:\n"
        '    python3 -m pip install "pillow>=10.1"\n'
        f"({e})"
    )

NARANJA = (255, 109, 0, 255)   # #FF6D00: no se parece a ningún icono de Mobilink
OSCURO = (20, 20, 20, 255)
BLANCO = (255, 255, 255, 255)
TEXTO = "STAGING"
# Por debajo de este tamaño la palabra no se lee: se deja solo la banda.
MIN_PX_TEXTO = 58


def _fuente_que_cabe(texto, ancho_max, alto_max):
    tam, mejor = 4, None
    while True:
        f = ImageFont.load_default(size=tam)
        trazo = max(1, tam // 14)
        x0, y0, x1, y1 = f.getbbox(texto, stroke_width=trazo)
        if x1 - x0 > ancho_max or y1 - y0 > alto_max:
            return mejor
        mejor = (f, trazo)
        tam += 1


def marcar(img, y0_rel, y1_rel, ancho_texto_rel):
    """Banda horizontal naranja entre y0_rel e y1_rel (fracción del alto)."""
    modo = img.mode
    im = img.convert("RGBA")
    w, h = im.size
    d = ImageDraw.Draw(im)
    y0, y1 = round(h * y0_rel), round(h * y1_rel)
    borde = max(1, round(h * 0.012))
    d.rectangle([0, y0 - borde, w, y1 + borde], fill=OSCURO)
    d.rectangle([0, y0, w, y1], fill=NARANJA)
    if min(w, h) >= MIN_PX_TEXTO:
        ajuste = _fuente_que_cabe(TEXTO, w * ancho_texto_rel, (y1 - y0) * 0.72)
        if ajuste:
            f, trazo = ajuste
            d.text(
                (w / 2, (y0 + y1) / 2), TEXTO, font=f, anchor="mm",
                fill=BLANCO, stroke_width=trazo, stroke_fill=BLANCO,
            )
    # Mismo modo que el original: el de 1024 de iOS no puede llevar alfa.
    if modo in ("RGB", "L"):
        return im.convert("RGB")
    return im


def android(res_main, salida):
    res_main, salida = Path(res_main), Path(salida)
    if salida.exists():
        shutil.rmtree(salida)
    hechos = 0
    # Icono clásico (cuadrado completo): banda abajo, como en iOS.
    for png in sorted(res_main.glob("mipmap-*/ic_launcher*.png")):
        destino = salida / png.relative_to(res_main)
        destino.parent.mkdir(parents=True, exist_ok=True)
        marcar(Image.open(png), 0.66, 0.86, 0.84).save(destino)
        hechos += 1
    # Icono adaptativo (Android 8+): el primer plano se recorta en círculo o
    # en «squircle», así que la banda va más arriba y el texto más estrecho
    # para que quede dentro de la zona visible.
    for png in sorted(res_main.glob("drawable-*/ic_launcher_foreground.png")):
        destino = salida / png.relative_to(res_main)
        destino.parent.mkdir(parents=True, exist_ok=True)
        marcar(Image.open(png), 0.60, 0.80, 0.66).save(destino)
        hechos += 1
    if hechos == 0:
        sys.exit(f"{res_main}: no hay ic_launcher*.png ni ic_launcher_foreground.png.")
    # Y el fondo del adaptativo, naranja: el borde que rodea al logo ya dice
    # que es la de pruebas aunque el recorte se coma la banda.
    valores = salida / "values"
    valores.mkdir(parents=True, exist_ok=True)
    (valores / "ic_launcher_staging.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        "<!-- Generado por scripts/apps-staging/generar-iconos-staging.py: solo\n"
        "     en la compilación de STAGING. No editar a mano. -->\n"
        "<resources>\n"
        '    <color name="ic_launcher_background">#FF6D00</color>\n'
        "</resources>\n",
        encoding="utf-8",
    )
    print(f"Iconos de STAGING (Android): {hechos} PNG en {salida}")


def ios(origen, salida):
    origen, salida = Path(origen), Path(salida)
    contenido = json.loads((origen / "Contents.json").read_text(encoding="utf-8"))
    if salida.exists():
        shutil.rmtree(salida)
    salida.mkdir(parents=True)
    hechos = 0
    for entrada in contenido.get("images", []):
        nombre = entrada.get("filename")
        if not nombre:
            continue
        marcar(Image.open(origen / nombre), 0.66, 0.86, 0.84).save(salida / nombre)
        hechos += 1
    if hechos == 0:
        sys.exit(f"{origen}: Contents.json no tiene iconos.")
    (salida / "Contents.json").write_text(json.dumps(contenido), encoding="utf-8")
    print(f"Iconos de STAGING (iOS): {hechos} PNG en {salida}")


if __name__ == "__main__":
    if len(sys.argv) != 4 or sys.argv[1] not in ("android", "ios"):
        sys.exit(__doc__)
    {"android": android, "ios": ios}[sys.argv[1]](sys.argv[2], sys.argv[3])
