/**
 * El informe de revisión, dibujado (pdf-lib). Una o varias revisiones, cada
 * una empezando en hoja nueva. Solo pinta: qué sale lo decide `armar.ts`.
 *
 * El plano es la imagen del tipo de vehículo (la misma que la tablet) con
 * una etiqueta por rueda donde el técnico la colocó al calibrar: se usan las
 * mismas coordenadas y la misma conversión que el parte (`puntoCoordEnImagen`).
 */

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { puntoCoordEnImagen } from "../../../shared/planoMargen.ts";
import { limpiarParaPdf } from "../informes/texto.ts";
import { estadoRevisionLegible, type EstadoRueda, type Informe } from "./armar.ts";

const A4 = { ancho: 595.28, alto: 841.89 };
const M = 40;
const ANCHO = A4.ancho - 2 * M;

const TINTA = rgb(0.06, 0.09, 0.16);
const SUAVE = rgb(0.28, 0.33, 0.41);
const LINEA = rgb(0.8, 0.84, 0.88);
const MARCA = rgb(0.01, 0.41, 0.63);
const FONDO_INC = rgb(0.996, 0.95, 0.95);
const BORDE_INC = rgb(0.99, 0.79, 0.79);

const COLOR: Record<EstadoRueda, ReturnType<typeof rgb>> = {
  ok: rgb(0.09, 0.64, 0.29), aviso: rgb(0.85, 0.47, 0.02), bajo_minimo: rgb(0.86, 0.15, 0.15), sin_medir: rgb(0.58, 0.64, 0.72),
};
const FONDO_TAG: Record<EstadoRueda, ReturnType<typeof rgb>> = {
  ok: rgb(1, 1, 1), aviso: rgb(1, 0.98, 0.92), bajo_minimo: rgb(1, 0.95, 0.95), sin_medir: rgb(0.97, 0.98, 0.99),
};

interface Fuentes { n: PDFFont; b: PDFFont }

/** Escribe recortando al ancho, sin reventar con caracteres raros. Y medido desde ARRIBA de la hoja. */
function t(p: PDFPage, f: PDFFont, s: string | null | undefined, x: number, yArriba: number, tam: number,
  o: { color?: ReturnType<typeof rgb>; ancho?: number; derecha?: boolean } = {}) {
  let txt = limpiarParaPdf(s ?? "");
  if (o.ancho) while (txt.length > 1 && f.widthOfTextAtSize(txt, tam) > o.ancho) txt = `${txt.slice(0, -2)}…`;
  if (txt === "…") txt = "";
  const w = f.widthOfTextAtSize(txt, tam);
  p.drawText(txt, { x: o.derecha ? x - w : x, y: A4.alto - yArriba - tam, size: tam, font: f, color: o.color ?? TINTA });
}

const linea = (p: PDFPage, x1: number, y: number, x2: number, grosor = 0.6, color = LINEA) =>
  p.drawLine({ start: { x: x1, y: A4.alto - y }, end: { x: x2, y: A4.alto - y }, thickness: grosor, color });

const caja = (p: PDFPage, x: number, yArriba: number, w: number, h: number,
  o: { borde?: ReturnType<typeof rgb>; fondo?: ReturnType<typeof rgb>; grosor?: number } = {}) =>
  p.drawRectangle({ x, y: A4.alto - yArriba - h, width: w, height: h, borderColor: o.borde, borderWidth: o.borde ? (o.grosor ?? 0.8) : 0, color: o.fondo });

const coma = (v: number | null, dec = 1) => (v == null ? "—" : v.toFixed(dec).replace(".", ","));
const fechaEs = (iso: string) => { const [a, m, d] = iso.split("-"); return a && m && d ? `${d}/${m}/${a}` : iso; };

function cabecera(p: PDFPage, F: Fuentes, inf: Informe): number {
  const c = inf.cabecera;
  t(p, F.b, "Mobilink TyreControl", M, M, 13, { color: MARCA });
  t(p, F.b, (c.empresa ?? "").toUpperCase(), M, M + 16, 7, { color: SUAVE, ancho: 220 });
  t(p, F.b, "Informe de revisión de neumáticos", A4.ancho - M, M, 12, { derecha: true });
  t(p, F.n, `${fechaEs(c.fecha)}${c.hora ? ` · ${c.hora}` : ""}`, A4.ancho - M, M + 16, 8.5, { color: SUAVE, derecha: true });
  linea(p, M, M + 30, A4.ancho - M, 1.6, MARCA);

  const datos: Array<[string, string]> = [
    ["MATRÍCULA", c.matricula ?? "—"], ["Nº UNIDAD", c.unidad ?? "—"], ["CLIENTE", c.empresa ?? "—"], ["BASE", c.base ?? "—"],
    ["CONFIGURACIÓN", c.configuracion ?? "—"], ["KM", c.km != null ? c.km.toLocaleString("es-ES") : "—"],
    ["OPERARIO", c.operario ?? "—"], ["ESTADO", estadoRevisionLegible(c.estado)],
  ];
  const col = ANCHO / 4;
  datos.forEach(([k, v], i) => {
    const x = M + (i % 4) * col;
    const y = M + 40 + Math.floor(i / 4) * 30;
    p.drawLine({ start: { x, y: A4.alto - y }, end: { x, y: A4.alto - y - 24 }, thickness: 1.2, color: LINEA });
    t(p, F.n, k, x + 6, y, 6.5, { color: SUAVE });
    t(p, F.b, v, x + 6, y + 10, 9.5, { ancho: col - 12 });
  });
  return M + 40 + 60 + 6;
}

/** El plano. Devuelve la Y (desde arriba) donde acaba. */
function plano(p: PDFPage, F: Fuentes, inf: Informe, img: PDFImage | null, y: number): number {
  const conCaja = inf.ruedas.filter((r) => r.caja);
  if (!img || !conCaja.length) return y;
  const alto = 250;
  caja(p, M, y, ANCHO, alto, { borde: LINEA });
  // La imagen, tan grande como quepa dejando a los lados sitio para las
  // etiquetas (un 22 % por lado, como la tablet).
  const dentroW = ANCHO * (1 - 2 * 0.2), dentroH = alto - 16;
  const esc = Math.min(dentroW / img.width, dentroH / img.height);
  const an = img.width * esc, al = img.height * esc;
  const x0 = M + (ANCHO - an) / 2, y0 = y + (alto - al) / 2;
  p.drawImage(img, { x: x0, y: A4.alto - y0 - al, width: an, height: al });

  const TW = 92, TH = 27;
  // Cada etiqueta donde la dejó el técnico. En la hoja son más anchas que en
  // la tablet (se tienen que leer en papel), así que las de las gemelas se
  // pisarían: la que choca con otra ya puesta se aparta hacia abajo (o hacia
  // arriba si no cabe), pegada a su sitio.
  const puestas: Array<{ x: number; y: number }> = [];
  const choca = (x: number, yy: number) => puestas.some((q) => Math.abs(q.x - x) < TW + 2 && Math.abs(q.y - yy) < TH + 2);
  const orden = [...conCaja].sort((a, b) => (Math.round(a.caja!.y / 5) - Math.round(b.caja!.y / 5)) || (a.caja!.x - b.caja!.x));
  for (const r of orden) {
    const c = r.caja!;
    const f = puntoCoordEnImagen(c.x + c.w / 2, c.y + c.h / 2);
    const cx = x0 + f.fx * an, cy = y0 + f.fy * al;
    const tx = Math.min(Math.max(cx - TW / 2, M + 3), M + ANCHO - TW - 3);
    let ty = Math.min(Math.max(cy - TH / 2, y + 3), y + alto - TH - 3);
    for (let i = 0; i < 6 && choca(tx, ty); i++) ty += TH + 3;
    if (ty > y + alto - TH - 3) {
      ty = Math.min(Math.max(cy - TH / 2, y + 3), y + alto - TH - 3);
      for (let i = 0; i < 6 && choca(tx, ty); i++) ty -= TH + 3;
    }
    puestas.push({ x: tx, y: ty });
    caja(p, tx, ty, TW, TH, { borde: COLOR[r.estado], fondo: FONDO_TAG[r.estado], grosor: 1.2 });
    t(p, F.b, r.codigo.replace(/_/g, " "), tx + 4, ty + 3, 6.8, { ancho: TW - 8 });
    t(p, F.n, r.marcaModelo ?? "—", tx + 4, ty + 11, 5.8, { color: SUAVE, ancho: TW - 8 });
    const linea2 = r.estado === "sin_medir" && r.profundidad == null ? "sin medir" : `${coma(r.profundidad)} mm · ${coma(r.presion)} bar`;
    t(p, F.b, linea2, tx + 4, ty + 18.5, 6.3, { color: COLOR[r.estado], ancho: TW - 8 });
  }
  return y + alto + 4;
}

const COLS: Array<{ k: string; w: number; der?: boolean }> = [
  { k: "POSICIÓN", w: 80 }, { k: "NEUMÁTICO", w: 64 }, { k: "MARCA Y MODELO", w: 88 }, { k: "MEDIDA", w: 56 },
  { k: "INT.", w: 24, der: true }, { k: "EXT.", w: 24, der: true }, { k: "PROF.", w: 40, der: true }, { k: "PRESIÓN", w: 38, der: true },
  { k: "OBSERVACIONES", w: 101 },
];

function tablaCabecera(p: PDFPage, F: Fuentes, y: number): number {
  let x = M;
  for (const c of COLS) {
    t(p, F.b, c.k, c.der ? x + c.w - 3 : x + 3, y, 6.3, { color: SUAVE, derecha: c.der });
    x += c.w;
  }
  linea(p, M, y + 10, M + ANCHO, 1.1, TINTA);
  return y + 13;
}

export async function generarInformesRevision(
  informes: Informe[], imagenes: Array<Uint8Array | null>,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const F: Fuentes = { n: await doc.embedFont(StandardFonts.Helvetica), b: await doc.embedFont(StandardFonts.HelveticaBold) };
  const generado = new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", dateStyle: "short", timeStyle: "short" }).format(new Date());
  const cacheImg = new Map<Uint8Array, PDFImage | null>();
  const paginasDe: PDFPage[][] = [];

  for (let n = 0; n < informes.length; n++) {
    const inf = informes[n];
    const bytes = imagenes[n] ?? null;
    let img: PDFImage | null = null;
    if (bytes) {
      if (!cacheImg.has(bytes)) {
        try { cacheImg.set(bytes, bytes[0] === 0x89 ? await doc.embedPng(bytes) : await doc.embedJpg(bytes)); }
        catch { cacheImg.set(bytes, null); }
      }
      img = cacheImg.get(bytes) ?? null;
    }
    const mias: PDFPage[] = [];
    let p = doc.addPage([A4.ancho, A4.alto]);
    mias.push(p);
    let y = cabecera(p, F, inf);
    y = plano(p, F, inf, img, y);
    y = tablaCabecera(p, F, y + 4);

    const FIRMAS = 70; // sitio reservado al pie para firmas y pie de página
    for (const r of inf.ruedas) {
      if (y + 15 > A4.alto - M - FIRMAS) {
        p = doc.addPage([A4.ancho, A4.alto]); mias.push(p);
        t(p, F.b, `Informe de revisión · ${inf.cabecera.matricula ?? ""} (continuación)`, M, M, 10);
        y = tablaCabecera(p, F, M + 22);
      }
      let x = M;
      const celdas = [
        r.nombre, r.neumatico ?? "—", r.marcaModelo ?? "—", r.medida ?? "—",
        coma(r.int), coma(r.ext), r.profundidad == null ? "—" : `${coma(r.profundidad)} mm`, r.presion == null ? "—" : `${coma(r.presion)} bar`,
        r.observaciones ?? "—",
      ];
      celdas.forEach((v, i) => {
        const c = COLS[i];
        if (i === 0) {
          p.drawCircle({ x: x + 6, y: A4.alto - y - 4.6, size: 2.8, color: COLOR[r.estado] });
          t(p, F.n, v, x + 12, y + 1, 7.6, { ancho: c.w - 14 });
        } else {
          t(p, i === 6 ? F.b : F.n, v, c.der ? x + c.w - 3 : x + 3, y + 1, 7.6, { derecha: c.der, ancho: c.w - 6 });
        }
        x += c.w;
      });
      y += 13;
      linea(p, M, y - 1.5, M + ANCHO, 0.5);
    }

    // Leyenda
    y += 4;
    const leyenda: Array<[EstadoRueda, string]> = [["ok", "correcto"], ["aviso", "a vigilar"], ["bajo_minimo", "cambiar / bajo mínimo"]];
    let lx = M;
    for (const [e, txt] of leyenda) {
      p.drawCircle({ x: lx + 3, y: A4.alto - y - 4, size: 2.8, color: COLOR[e] });
      t(p, F.n, txt, lx + 9, y, 7, { color: SUAVE });
      lx += 9 + F.n.widthOfTextAtSize(txt, 7) + 14;
    }
    t(p, F.n, "Profundidad = la menor de las dos bandas. Umbrales de la empresa.", lx + 6, y, 7, { color: SUAVE });
    y += 16;

    const bloques: Array<{ titulo: string; lineas: string[]; rojo: boolean }> = [];
    if (inf.incidencias.length) {
      bloques.push({ titulo: "Incidencias", rojo: true,
        lineas: inf.incidencias.map((i) => `${i.posicion}${i.gravedad ? ` (${i.gravedad})` : ""}: ${i.texto}`) });
    }
    if (inf.cabecera.observaciones) bloques.push({ titulo: "Observaciones", rojo: false, lineas: [inf.cabecera.observaciones] });
    for (const b of bloques) {
      const h = 14 + b.lineas.length * 11;
      if (y + h > A4.alto - M - FIRMAS) { p = doc.addPage([A4.ancho, A4.alto]); mias.push(p); y = M; }
      caja(p, M, y, ANCHO, h, b.rojo ? { borde: BORDE_INC, fondo: FONDO_INC } : { borde: LINEA });
      t(p, F.b, `${b.titulo}:`, M + 8, y + 5, 8, { color: b.rojo ? COLOR.bajo_minimo : TINTA });
      b.lineas.forEach((l, i) => t(p, F.n, l, M + 8, y + 16 + i * 11, 7.8, { ancho: ANCHO - 16 }));
      y += h + 8;
    }

    // Firmas, al pie de la última hoja de esta revisión.
    const yf = A4.alto - M - 52;
    linea(p, M, yf, M + ANCHO / 2 - 14, 0.7, SUAVE);
    linea(p, M + ANCHO / 2 + 14, yf, M + ANCHO, 0.7, SUAVE);
    t(p, F.n, `Firma del operario${inf.cabecera.operario ? ` · ${inf.cabecera.operario}` : ""}`, M, yf + 4, 7, { color: SUAVE });
    t(p, F.n, "Recibí · cliente", M + ANCHO / 2 + 14, yf + 4, 7, { color: SUAVE });
    paginasDe.push(mias);
  }

  // Pie: «Página n de N» dentro de cada revisión, que es lo que se entrega.
  for (const mias of paginasDe) {
    mias.forEach((p, i) => {
      linea(p, M, A4.alto - M - 14, A4.ancho - M, 0.5);
      t(p, F.n, `Mobilink TyreControl · informe generado el ${generado}`, M, A4.alto - M - 10, 6.8, { color: SUAVE });
      t(p, F.n, `Página ${i + 1} de ${mias.length}`, A4.ancho - M, A4.alto - M - 10, 6.8, { color: SUAVE, derecha: true });
    });
  }
  if (!informes.length) {
    const p = doc.addPage([A4.ancho, A4.alto]);
    t(p, F.b, "No hay revisiones que imprimir.", M, M, 12);
  }
  return doc.save();
}
