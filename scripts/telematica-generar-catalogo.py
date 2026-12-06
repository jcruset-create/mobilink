"""Genera server/telematica/catalogo/fmc650.generado.ts.

Uso:
    python3 scripts/telematica-generar-catalogo.py tabla.tsv server/telematica/catalogo/fmc650.generado.ts

`tabla.tsv` es la tabla de identificadores AVL del FMC650 de la wiki de
Teltonika, pasada a TSV con estas columnas (las demás se ignoran):

    section  id  name  bytes  type  min  max  mult  unit

El TSV no se guarda en el repositorio: se vuelve a descargar de la página de
origen cada vez. Si un identificador aparece dos veces con datos distintos, el
script se para: eso se revisa a mano, no se elige uno al azar.

Tras regenerar: cambiar la fecha de consulta de la cabecera y pasar
`npx vitest run server/telematica/catalogo`.
"""
import csv, json, re, sys
origen, destino = sys.argv[1], sys.argv[2]
filas = list(csv.DictReader(open(origen, encoding="utf-8"), delimiter="\t"))
TIPOS = {"unsigned": "sin_signo", "unsiged": "sin_signo", "unisgned": "sin_signo", "signed": "con_signo", "hex": "hex", "ascii": "ascii"}

def limpio(v):
    v = (v or "").strip()
    return None if v in ("", "-") else v

def factor(m):
    if m is None: return None
    t = m.replace(",", ".")
    return float(t) if re.fullmatch(r"\d+(\.\d+)?", t) else None

def bytes_fijos(b):
    return int(b) if b and re.fullmatch(r"\d+", b) and int(b) > 0 else None

vistos = {}
orden = []
for f in filas:
    if f["id"].strip().isdigit():
        ids, etiquetas = [f["id"].strip()], [None]
    else:
        pares = re.findall(r"(COM\d)\s*-\s*(\d+)", f["id"])
        if not pares: raise SystemExit("Identificador ilegible: " + f["id"])
        etiquetas, ids = [p[0] for p in pares], [p[1] for p in pares]
    for i, etiqueta in zip(ids, etiquetas):
        nombre = f["name"].strip() + (f" ({etiqueta})" if etiqueta else "")
        b = limpio(f["bytes"]); m = limpio(f["mult"])
        e = {
            "id": int(i), "nombre": nombre, "bytes": b, "bytesFijos": bytes_fijos(b),
            "tipo": TIPOS.get((f["type"] or "").strip().lower(), "desconocido"),
            "minimo": limpio(f["min"]), "maximo": limpio(f["max"]),
            "multiplicador": m, "factor": factor(m), "unidad": limpio(f["unit"]),
            "secciones": [f["section"].strip()],
        }
        clave = e["id"]
        if clave in vistos:
            a = vistos[clave]
            mismos = all(a[k] == e[k] for k in e if k not in ("secciones", "multiplicador"))  # 0.4 y 0,4 son lo mismo
            if not mismos:
                raise SystemExit(f"El identificador {clave} aparece dos veces con datos distintos: revisar a mano")
            for s in e["secciones"]:
                if s not in a["secciones"]: a["secciones"].append(s)
        else:
            vistos[clave] = e; orden.append(clave)

orden.sort()
# Un identificador AVL viaja en 1 byte (Codec 8) o en 2 (Codec 8 Extended). Lo
# que no cabe en 2 bytes es una errata de la página: se aparta, no se corrige.
apartados = [k for k in orden if k > 0xFFFF]
orden = [k for k in orden if k <= 0xFFFF]
def lit(v): return json.dumps(v, ensure_ascii=False)
lineas = []
for k in orden:
    e = vistos[k]
    lineas.append("  [" + ", ".join(lit(e[c]) for c in ("id","nombre","bytes","bytesFijos","tipo","minimo","maximo","multiplicador","factor","unidad","secciones")) + "],")
cab = '''/**
 * Tabla oficial de identificadores AVL del FMC650. FICHERO GENERADO: no se
 * edita a mano.
 *
 * Origen: «FMC650 Teltonika Data Sending Parameters ID», wiki de Teltonika
 *   https://wiki.teltonika-gps.com/view/FMC650_Teltonika_Data_Sending_Parameters_ID
 * Consultada el 6 de diciembre de 2026. %d identificadores (más las erratas apartadas, al final).
 *
 * Qué contiene: identificador, nombre, tamaño, tipo, rango, multiplicador y
 * unidad, TAL Y COMO los publica el fabricante (con sus erratas: p. ej. el
 * «EBS Odometer» figura en km/h). No se copian las descripciones; para el
 * detalle de cada valor hay que ir a la página de origen.
 *
 * Qué NO es: una garantía. Ningún identificador está validado todavía con un
 * FMC650 real. Las correcciones y la interpretación viven en `catalogo.ts`,
 * nunca aquí, para que al regenerar este fichero no se pierdan.
 *
 * Cada fila: [id, nombre, bytes publicados, bytes si es un entero fijo, tipo,
 * mínimo, máximo, multiplicador publicado, factor numérico si es inequívoco,
 * unidad, secciones de la tabla donde aparece].
 */

export type FilaOficial = readonly [
  id: number,
  nombre: string,
  bytes: string | null,
  bytesFijos: number | null,
  tipo: "sin_signo" | "con_signo" | "hex" | "ascii" | "desconocido",
  minimo: string | null,
  maximo: string | null,
  multiplicador: string | null,
  factor: number | null,
  unidad: string | null,
  secciones: readonly string[],
];

export const ORIGEN_FMC650 = {
  url: "https://wiki.teltonika-gps.com/view/FMC650_Teltonika_Data_Sending_Parameters_ID",
  consultado: "2026-12-06",
} as const;

// prettier-ignore
export const FILAS_FMC650: readonly FilaOficial[] = [
''' % len(orden)
erratas = "\n".join(
    "  { id: %d, nombre: %s, motivo: \"no cabe en 2 bytes\" }," % (k, lit(vistos[k]["nombre"])) for k in apartados
)
pie = """];

/**
 * Filas de la página de origen que NO se han incorporado porque su
 * identificador es imposible. Se dejan a la vista para preguntarlas al
 * fabricante; no se adivina cuál quiso escribir.
 */
// prettier-ignore
export const ERRATAS_FMC650: readonly { id: number; nombre: string; motivo: string }[] = [
""" + erratas + "\n];\n"
open(destino, "w", encoding="utf-8").write(cab + "\n".join(lineas) + "\n" + pie)
print(len(orden), "identificadores")
