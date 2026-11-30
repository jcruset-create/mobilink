/**
 * El informe de intervención, dibujado (pdf-lib). Solo pinta: qué sale lo
 * decide `armar.ts`. Los planos usan la imagen del vehículo y las mismas
 * coordenadas que la tablet (`puntoCoordEnImagen`), igual que el informe de
 * revisión.
 */

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { puntoCoordEnImagen } from "../../../shared/planoMargen.ts";
import { limpiarParaPdf } from "../informes/texto.ts";
import { coma, type ColorRueda, type InformeIntervencion, type RuedaPlano } from "./armar.ts";

const A4 = { ancho: 595.28, alto: 841.89 };
const M = 40;
const ANCHO = A4.ancho - 2 * M;
const PIE = 26;

type Color = ReturnType<typeof rgb>;
const TINTA = rgb(0.06, 0.09, 0.16);
const SUAVE = rgb(0.33, 0.38, 0.46);
const LINEA = rgb(0.8, 0.84, 0.88);
const MARCA = rgb(0.01, 0.41, 0.63);
const ROJO = rgb(0.7, 0.15, 0.12);
const VERDE = rgb(0.18, 0.54, 0.24);

const COLOR: Record<ColorRueda, Color> = { cambio: rgb(0.85, 0.47, 0.02), nuevo: VERDE, igual: rgb(0.58, 0.64, 0.72) };
const FONDO: Record<ColorRueda, Color> = { cambio: rgb(1, 0.97, 0.9), nuevo: rgb(0.93, 0.98, 0.94), igual: rgb(0.98, 0.98, 0.99) };

interface F { n: PDFFont; b: PDFFont }

function t(p: PDFPage, f: PDFFont, s: string | null | undefined, x: number, yArriba: number, tam: number,
  o: { color?: Color; ancho?: number; derecha?: boolean } = {}) {
  let txt = limpiarParaPdf(s ?? "");
  if (o.ancho) while (txt.length > 1 && f.widthOfTextAtSize(txt, tam) > o.ancho) txt = `${txt.slice(0, -2)}…`;
  if (txt === "…") txt = "";
  const w = f.widthOfTextAtSize(txt, tam);
  p.drawText(txt, { x: o.derecha ? x - w : x, y: A4.alto - yArriba - tam, size: tam, font: f, color: o.color ?? TINTA });
}

/** Parte un texto en líneas que quepan en `ancho`. */
function partir(f: F["n"], s: string, tam: number, ancho: number): string[] {
  const out: string[] = [];
  for (const parrafo of limpiarParaPdf(s).split(/\n+/)) {
    let l = "";
    for (const w of parrafo.split(/\s+/).filter(Boolean)) {
      const prueba = l ? `${l} ${w}` : w;
      if (f.widthOfTextAtSize(prueba, tam) > ancho && l) { out.push(l); l = w; } else l = prueba;
    }
    if (l) out.push(l);
  }
  return out.length ? out : ["—"];
}

const linea = (p: PDFPage, x1: number, y: number, x2: number, grosor = 0.6, color = LINEA) =>
  p.drawLine({ start: { x: x1, y: A4.alto - y }, end: { x: x2, y: A4.alto - y }, thickness: grosor, color });

const caja = (p: PDFPage, x: number, yArriba: number, w: number, h: number,
  o: { borde?: Color; fondo?: Color; grosor?: number } = {}) =>
  p.drawRectangle({ x, y: A4.alto - yArriba - h, width: w, height: h, borderColor: o.borde, borderWidth: o.borde ? (o.grosor ?? 0.8) : 0, color: o.fondo });

function titulo(p: PDFPage, f: F, s: string, y: number): number {
  t(p, f.b, s.toUpperCase(), M, y, 7.5, { color: MARCA });
  return y + 12;
}

function plano(p: PDFPage, f: F, ruedas: RuedaPlano[], img: PDFImage | null, x: number, y: number, w: number, h: number, rotulo: string) {
  caja(p, x, y, w, h, { borde: LINEA });
  t(p, f.b, rotulo, x + 6, y + 5, 7.5, { color: SUAVE });
  const conCaja = ruedas.filter((r) => r.caja);
  if (!img || !conCaja.length) {
    // Sin imagen o sin coordenadas: la lista, que dice lo mismo.
    ruedas.forEach((r, i) => {
      const yy = y + 20 + i * 11;
      if (yy > y + h - 10) return;
      p.drawCircle({ x: x + 10, y: A4.alto - yy - 3.5, size: 2.6, color: COLOR[r.color] });
      t(p, f.n, `${r.codigo.replace(/_/g, " ")} · ${r.marca ?? "—"} · ${coma(r.mm)} mm`, x + 16, yy, 7.2, { ancho: w - 22 });
    });
    return;
  }
  const dentroW = w * 0.56, dentroH = h - 22;
  const esc = Math.min(dentroW / img.width, dentroH / img.height);
  const an = img.width * esc, al = img.height * esc;
  const x0 = x + (w - an) / 2, y0 = y + 14 + (h - 14 - al) / 2;
  p.drawImage(img, { x: x0, y: A4.alto - y0 - al, width: an, height: al });

  const TW = 74, TH = 26;
  const puestas: Array<{ x: number; y: number }> = [];
  const choca = (xx: number, yy: number) => puestas.some((q) => Math.abs(q.x - xx) < TW + 2 && Math.abs(q.y - yy) < TH + 2);
  const orden = [...conCaja].sort((a, b) => (Math.round(a.caja!.y / 5) - Math.round(b.caja!.y / 5)) || (a.caja!.x - b.caja!.x));
  for (const r of orden) {
    const c = r.caja!;
    const pt = puntoCoordEnImagen(c.x + c.w / 2, c.y + c.h / 2);
    const cx = x0 + pt.fx * an, cy = y0 + pt.fy * al;
    // Las de la izquierda, hacia el borde izquierdo; las de la derecha, al derecho.
    const tx = cx < x + w / 2 ? Math.max(x + 3, Math.min(cx - TW / 2, x0 - TW * 0.35)) : Math.min(x + w - TW - 3, Math.max(cx - TW / 2, x0 + an - TW * 0.65));
    let ty = Math.min(Math.max(cy - TH / 2, y + 16), y + h - TH - 3);
    for (let i = 0; i < 6 && choca(tx, ty); i++) ty += TH + 3;
    if (ty > y + h - TH - 3) {
      ty = Math.min(Math.max(cy - TH / 2, y + 16), y + h - TH - 3);
      for (let i = 0; i < 6 && choca(tx, ty); i++) ty -= TH + 3;
    }
    puestas.push({ x: tx, y: ty });
    caja(p, tx, ty, TW, TH, { borde: COLOR[r.color], fondo: FONDO[r.color], grosor: 1.2 });
    t(p, f.b, r.codigo.replace(/_/g, " "), tx + 4, ty + 3, 6.5, { ancho: TW - 8 });
    t(p, f.n, [r.marca ?? "—", ...r.etiquetas].join(" · "), tx + 4, ty + 10.5, 5.8, { color: SUAVE, ancho: TW - 8 });
    t(p, f.b, `${coma(r.mm)} mm${r.presion != null ? ` · ${coma(r.presion)} bar` : ""}`, tx + 4, ty + 18, 6.2, { color: COLOR[r.color], ancho: TW - 8 });
  }
}

interface Col { k: string; w: number; der?: boolean }

export async function generarInformeIntervencion(
  inf: InformeIntervencion, imagen: Uint8Array | null,
  firmas: { tecnico: Uint8Array | null; cliente: Uint8Array | null } = { tecnico: null, cliente: null },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Informe de intervención ${inf.titulo}`);
  const f: F = { n: await doc.embedFont(StandardFonts.Helvetica), b: await doc.embedFont(StandardFonts.HelveticaBold) };
  const incrustar = async (bytes: Uint8Array | null): Promise<PDFImage | null> => {
    if (!bytes) return null;
    try { return bytes[0] === 0x89 ? await doc.embedPng(bytes) : await doc.embedJpg(bytes); } catch { return null; }
  };
  const img = await incrustar(imagen);
  const generado = new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", dateStyle: "short", timeStyle: "short" }).format(new Date());
  const paginas: PDFPage[] = [];
  const sub = `${inf.titulo} · ${inf.fecha}`;

  const cabecera = (p: PDFPage, completa: boolean): number => {
    t(p, f.b, "Mobilink TyreControl", M, M, 13, { color: MARCA });
    t(p, f.n, "SERVICIO DE NEUMÁTICOS", M, M + 16, 7, { color: SUAVE });
    t(p, f.b, "Informe de intervención", A4.ancho - M, M, 12, { derecha: true });
    t(p, f.n, completa ? sub : `${sub} · ${inf.matricula ?? ""} (continuación)`, A4.ancho - M, M + 16, 8.5, { color: SUAVE, derecha: true });
    linea(p, M, M + 30, A4.ancho - M, 1.6, MARCA);
    return M + 40;
  };
  const nueva = (): { p: PDFPage; y: number } => {
    const p = doc.addPage([A4.ancho, A4.alto]);
    paginas.push(p);
    return { p, y: cabecera(p, paginas.length === 1) };
  };
  let { p, y } = nueva();
  const cabe = (h: number) => { if (y + h > A4.alto - M - PIE) ({ p, y } = nueva()); };

  // ── Datos ──
  const col = ANCHO / 4;
  inf.datos.forEach(([k, v], i) => {
    const x = M + (i % 4) * col;
    const yy = y + Math.floor(i / 4) * 30;
    p.drawLine({ start: { x, y: A4.alto - yy }, end: { x, y: A4.alto - yy - 24 }, thickness: 1.2, color: LINEA });
    t(p, f.n, k, x + 6, yy, 6.5, { color: SUAVE });
    t(p, f.b, v, x + 6, yy + 10, 9.2, { ancho: col - 12 });
  });
  y += 66;

  // ── Avería de origen ──
  if (inf.averias.length) {
    y = titulo(p, f, "Avería de origen", y);
    const ls = inf.averias.flatMap((a) => partir(f.n, a, 8, ANCHO - 16));
    const h = 10 + ls.length * 11;
    caja(p, M, y, ANCHO, h, { borde: rgb(0.99, 0.79, 0.79), fondo: rgb(0.996, 0.95, 0.95) });
    ls.forEach((l, i) => t(p, f.n, l, M + 8, y + 6 + i * 11, 8, { color: ROJO }));
    y += h + 10;
  }

  // ── Informe ──
  {
    const ls = partir(f.n, inf.informe, 8.6, ANCHO - 16);
    const h = 10 + ls.length * 12;
    cabe(h + 14);
    y = titulo(p, f, "Informe", y);
    caja(p, M, y, ANCHO, h, { borde: rgb(0.75, 0.88, 0.77), fondo: rgb(0.93, 0.97, 0.94) });
    ls.forEach((l, i) => t(p, f.n, l, M + 8, y + 6 + i * 12, 8.6));
    y += h + 10;
  }

  // ── Planos antes / después ──
  if (inf.antes.length || inf.despues.length) {
    const h = 270;
    cabe(h + 30);
    const w = (ANCHO - 12) / 2;
    plano(p, f, inf.antes, img, M, y, w, h, "ANTES");
    plano(p, f, inf.despues, img, M + w + 12, y, w, h, "DESPUÉS");
    y += h + 6;
    let lx = M;
    for (const [c, txt] of [["cambio", "con avería o cambiado"], ["nuevo", "montado en esta intervención"], ["igual", "sin cambios"]] as Array<[ColorRueda, string]>) {
      p.drawCircle({ x: lx + 3, y: A4.alto - y - 4, size: 2.8, color: COLOR[c] });
      t(p, f.n, txt, lx + 9, y, 7, { color: SUAVE });
      lx += 9 + f.n.widthOfTextAtSize(txt, 7) + 16;
    }
    y += 16;
  }

  // ── Resumen ──
  {
    cabe(52);
    const r = inf.resumen;
    const w = (ANCHO - 16) / 3;
    const tarjetas: Array<[string, string, string]> = [
      ["NEUMÁTICOS MONTADOS", String(r.montados), r.montadosTexto || "—"],
      ["NEUMÁTICOS RETIRADOS", String(r.retirados), r.retiradosTexto || "—"],
      ["PROFUNDIDAD MEDIA (CAMBIADAS)", r.mmAntes != null || r.mmDespues != null ? `${coma(r.mmAntes)} > ${coma(r.mmDespues)} mm` : "—", "antes > después"],
    ];
    tarjetas.forEach(([k, v, d], i) => {
      const x = M + i * (w + 8);
      caja(p, x, y, w, 44, { borde: LINEA });
      t(p, f.n, k, x + 7, y + 5, 6.3, { color: SUAVE, ancho: w - 14 });
      t(p, f.b, v, x + 7, y + 14, 13, { ancho: w - 14 });
      t(p, f.n, d, x + 7, y + 32, 7, { color: SUAVE, ancho: w - 14 });
    });
    y += 56;
  }

  // ── Tablas ──
  const tabla = (nombre: string, cols: Col[], filas: string[][], colorFila?: (i: number, c: number) => Color | undefined) => {
    const cab = (): void => {
      let x = M;
      for (const c of cols) { t(p, f.b, c.k, c.der ? x + c.w - 3 : x + 3, y, 6.3, { color: SUAVE, derecha: c.der }); x += c.w; }
      linea(p, M, y + 10, M + ANCHO, 1.1, TINTA);
      y += 13;
    };
    // Una tabla corta no se parte: si no cabe entera, a la hoja siguiente.
    cabe(filas.length <= 12 ? 28 + filas.length * 13 : 40);
    y = titulo(p, f, nombre, y);
    cab();
    filas.forEach((fila, i) => {
      if (y + 14 > A4.alto - M - PIE) { ({ p, y } = nueva()); y = titulo(p, f, `${nombre} (sigue)`, y); cab(); }
      let x = M;
      fila.forEach((v, c) => {
        const cc = cols[c];
        t(p, c === 1 ? f.b : f.n, v, cc.der ? x + cc.w - 3 : x + 3, y + 1, 7.4, { derecha: cc.der, ancho: cc.w - 6, color: colorFila?.(i, c) });
        x += cc.w;
      });
      y += 13;
      linea(p, M, y - 1.5, M + ANCHO, 0.5);
    });
    y += 10;
  };

  if (inf.operaciones.length) {
    tabla("Operaciones",
      [{ k: "HORA", w: 32 }, { k: "OPERACIÓN", w: 62 }, { k: "POS.", w: 56 }, { k: "NEUMÁTICO", w: 130 },
       { k: "Nº SERIE · DOT", w: 86 }, { k: "MM", w: 30, der: true }, { k: "MOTIVO · DESTINO", w: ANCHO - 396 }],
      inf.operaciones.map((o) => [o.hora, o.tipo, o.posicion.replace(/_/g, " "), o.neumatico, o.serieDot, coma(o.mm), o.motivoDestino]),
      (i, c) => (c === 1 ? (inf.operaciones[i].desmonta ? ROJO : VERDE) : undefined));
  }
  if (inf.servicios.length) {
    tabla("Servicios", [{ k: "SERVICIO", w: ANCHO - 80 }, { k: "CANTIDAD", w: 80, der: true }],
      inf.servicios.map((s) => [s.nombre, s.cantidad]));
  }

  // ── Mediciones al acabar: en bloques de 8 posiciones ──
  if (inf.mediciones.length) {
    const POR = 8, wk = 40, wc = (ANCHO - wk) / POR;
    const bloques = Math.ceil(inf.mediciones.length / POR);
    cabe(14 + bloques * 42 + 14);
    y = titulo(p, f, "Mediciones al acabar", y);
    for (let b = 0; b < bloques; b++) {
      const trozo = inf.mediciones.slice(b * POR, (b + 1) * POR);
      cabe(42);
      t(p, f.b, "POS.", M + 3, y, 6.3, { color: SUAVE });
      trozo.forEach((m, i) => t(p, f.b, m.codigo.replace(/_/g, " "), M + wk + i * wc + wc - 3, y, 6.3, { color: SUAVE, derecha: true, ancho: wc - 4 }));
      linea(p, M, y + 10, M + ANCHO, 1.1, TINTA);
      t(p, f.n, "mm", M + 3, y + 14, 7.4, { color: SUAVE });
      trozo.forEach((m, i) => t(p, f.b, coma(m.mm), M + wk + i * wc + wc - 3, y + 14, 7.6, { derecha: true }));
      t(p, f.n, "bar", M + 3, y + 26, 7.4, { color: SUAVE });
      trozo.forEach((m, i) => t(p, f.n, coma(m.presion), M + wk + i * wc + wc - 3, y + 26, 7.6, { derecha: true }));
      linea(p, M, y + 37, M + ANCHO, 0.5);
      y += 42;
    }
    if (!inf.medicionesDeRevision) {
      t(p, f.n, "Sin revisión en el parte: profundidad y presión de la ficha de cada neumático al cerrar. «—» = sin dato.", M, y, 7, { color: SUAVE });
      y += 12;
    }
    y += 6;
  }

  // ── Firmas: al pie de la última hoja ──
  {
    const H = 78;
    if (y + H > A4.alto - M - PIE) ({ p, y } = nueva());
    const yf = A4.alto - M - PIE - H;
    const w = (ANCHO - 16) / 2;
    const [ft, fc] = await Promise.all([incrustar(firmas.tecnico), incrustar(firmas.cliente)]);
    ([[M, "TÉCNICO", ft, inf.firmas.tecnico, null], [M + w + 16, "CONFORME CLIENTE", fc, inf.firmas.cliente, inf.firmas.clienteDetalle]] as
      Array<[number, string, PDFImage | null, string | null, string | null]>).forEach(([x, k, im, nombre, detalle]) => {
      caja(p, x, yf, w, H, { borde: LINEA });
      t(p, f.n, k, x + 7, yf + 5, 6.5, { color: SUAVE });
      if (im) {
        const esc = Math.min((w - 20) / im.width, 36 / im.height);
        p.drawImage(im, { x: x + 10, y: A4.alto - yf - 16 - im.height * esc, width: im.width * esc, height: im.height * esc });
      }
      t(p, f.b, nombre ?? "", x + 7, yf + H - 24, 8.2, { ancho: w - 14 });
      if (detalle) t(p, f.n, detalle, x + 7, yf + H - 12, 7, { color: SUAVE, ancho: w - 14 });
    });
  }

  paginas.forEach((pg, i) => {
    linea(pg, M, A4.alto - M - 14, A4.ancho - M, 0.5);
    t(pg, f.n, `Mobilink TyreControl · informe generado el ${generado}`, M, A4.alto - M - 10, 6.8, { color: SUAVE });
    t(pg, f.n, `${inf.titulo} · página ${i + 1} de ${paginas.length}`, A4.ancho - M, A4.alto - M - 10, 6.8, { color: SUAVE, derecha: true });
  });
  return doc.save();
}
