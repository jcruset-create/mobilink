/**
 * La hoja que se lleva al banco para pedir cambio, en PDF.
 *
 * Antes era una ventana de la pantalla que se imprimía con `window.print()`, y
 * lo que salía por la impresora era la pantalla entera: el menú, los botones y,
 * en medio, una tabla pequeña. Ahora la genera el servidor con la misma ropa
 * que el informe de cierre —banda azul con el logotipo, títulos de sección en
 * gris, fotos de billetes y monedas, el total en su recuadro— porque los dos
 * papeles salen de la misma impresora y se archivan juntos.
 *
 * El banco NO sirve bolsas, sirve cartuchos. Así que la hoja habla de
 * cartuchos y sueltas y de nada más. Un pedido antiguo que llevara bolsas sale
 * con sus piezas bien contadas y una nota debajo; no se reescribe la historia.
 *
 * Salen TODAS las denominaciones activas, también las que no se piden, a cero
 * y en gris: el de la ventanilla ve de un vistazo que de 10 céntimos no se ha
 * pedido nada, en vez de preguntarse si se ha olvidado una línea.
 */

import PDFDocument from "pdfkit";
import pool from "../db.ts";
import { formatearEuros } from "./domain/money.ts";
import { filasDeHoja, type FilaHoja, type LineaSolicitada } from "./domain/hojaCambio.ts";
import type { LineaDenominacion } from "./domain/inventory.ts";
import { ErrorCaja, cargarDenominaciones } from "./repository.ts";
import { GRIS, M, M_LOGO, TINTA, imagenesDelCatalogo, logoMobilink } from "./report.ts";

const eur = (c: number) => `${formatearEuros(c)} €`;
/** El gris de lo que no se pide: se lee, pero no compite con lo que sí. */
const APAGADO = "#b6c0cc";
const NAVY = "#101a33";
const FONDO = "#eef2f7";
const BORDE = "#94a3b8";

/** Lo que hace falta para pintar la hoja, venga de un pedido o de una propuesta. */
export type DatosHojaCambio = {
  /** Número del pedido; `null` mientras es solo una propuesta sin confirmar. */
  numero: string | null;
  registerId: number;
  fechaMs: number;
  /** Quién lo pide: el que creó el pedido, o el que imprime la propuesta. */
  pedidoPor: string | null;
  /** Los billetes que salen de la caja hacia el banco. */
  entregado: readonly LineaDenominacion[];
  solicitado: readonly LineaSolicitada[];
  /** Lo que se cambia: lo que sale de la caja. */
  importeCentimos: number;
};

const fechaCorta = (ms: number) =>
  new Date(ms).toLocaleDateString("es-ES", {
    timeZone: "Europe/Madrid",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });

/** La hoja de un pedido ya confirmado. */
export async function hojaDePedido(empresaId: string, pedidoId: number): Promise<Buffer> {
  const { rows } = await pool.query<{
    numero: string;
    register_id: number;
    creado_por: string | null;
    creado_at_ms: string;
    importe_centimos: string;
  }>(
    `SELECT numero, register_id, creado_por::text AS creado_por, creado_at_ms, importe_centimos
       FROM cash_change_orders WHERE id = $1 AND empresa_id = $2`,
    [pedidoId, empresaId]
  );
  const p = rows[0];
  if (!p) throw new ErrorCaja("PEDIDO_NO_ENCONTRADO", "El pedido de cambio no existe.", 404);

  const { rows: lineas } = await pool.query<{
    rol: string;
    valor_centimos: number;
    cantidad: number;
    cartuchos: number;
    bolsas: number | null;
  }>(
    `SELECT rol, valor_centimos, cantidad, cartuchos, bolsas
       FROM cash_change_order_lines WHERE change_order_id = $1
      ORDER BY valor_centimos DESC, id`,
    [pedidoId]
  );
  const de = (rol: string) => lineas.filter((l) => l.rol === rol);

  return hojaCambio(empresaId, {
    numero: p.numero,
    registerId: p.register_id,
    fechaMs: Number(p.creado_at_ms),
    pedidoPor: p.creado_por,
    entregado: de("ENVIADO").map((l) => ({ valor: l.valor_centimos, cantidad: l.cantidad })),
    solicitado: de("SOLICITADO").map((l) => ({
      valor: l.valor_centimos,
      cantidad: l.cantidad,
      cartuchos: l.cartuchos,
      bolsas: l.bolsas ?? 0,
    })),
    importeCentimos: Number(p.importe_centimos),
  });
}

/** Pinta la hoja. `pedidoPor` es el id del usuario; aquí se pone su nombre. */
export async function hojaCambio(empresaId: string, d: DatosHojaCambio): Promise<Buffer> {
  const [cajas, empresas, usuarios, denominaciones] = await Promise.all([
    pool.query<{ centro: string | null; nombre: string | null }>(
      `SELECT centro, nombre FROM cash_registers WHERE id = $1 AND empresa_id = $2`,
      [d.registerId, empresaId]
    ),
    /*
     * La empresa y quién lo pide son datos de cortesía para el banco: si la
     * consulta falla, la hoja sale con una raya en esa casilla. Una hoja sin
     * CIF sirve; una hoja que no se genera, no.
     */
    pool
      .query<{ nombre: string | null; cif: string | null }>(
        `SELECT nombre, cif FROM app_empresas WHERE id::text = $1`,
        [empresaId]
      )
      .catch(() => ({ rows: [] as { nombre: string | null; cif: string | null }[] })),
    d.pedidoPor
      ? pool
          .query<{ nombre: string | null }>(`SELECT nombre FROM app_usuarios WHERE id::text = $1`, [
            d.pedidoPor,
          ])
          .catch(() => ({ rows: [] as { nombre: string | null }[] }))
      : Promise.resolve({ rows: [] as { nombre: string | null }[] }),
    cargarDenominaciones(pool, false),
  ]);
  const caja = cajas.rows[0] ?? { centro: "", nombre: "" };
  const empresa = empresas.rows[0] ?? { nombre: null, cif: null };
  const pedidoPor = usuarios.rows[0]?.nombre ?? null;

  const { billetes, monedas } = filasDeHoja(denominaciones, d.solicitado);
  const totalPedido = [...billetes, ...monedas].reduce((a, f) => a + f.importe, 0);
  const etiqueta = new Map(denominaciones.map((x) => [x.valor, x.etiqueta]));
  const entregado = d.entregado
    .filter((l) => l.cantidad > 0)
    .slice()
    .sort((a, b) => b.valor - a.valor);
  const totalEntregado = entregado.reduce((a, l) => a + l.valor * l.cantidad, 0);

  // Fotos solo de lo que sale en la hoja: no hace falta bajar el catálogo entero.
  const enHoja = new Set([...billetes, ...monedas].map((f) => f.valor).concat(entregado.map((l) => l.valor)));
  const imagenes = await imagenesDelCatalogo(denominaciones.filter((x) => enHoja.has(x.valor)));

  const doc = new PDFDocument({ margin: M, size: "A4", bufferPages: true });
  const trozos: Buffer[] = [];
  doc.on("data", (c: Buffer) => trozos.push(c));
  const listo = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(trozos))));
  const ancho = doc.page.width - M * 2;
  const lugar = [caja.centro, caja.nombre].filter(Boolean).join(" · ");

  // ── Cabecera ── la misma banda que el cierre y el ingreso.
  doc.rect(0, 0, doc.page.width, 58).fill(NAVY);
  let xCab = M;
  try {
    const logo = logoMobilink();
    if (logo) {
      doc.image(logo, M_LOGO, 12, { height: 34 });
      xCab = M + 132;
    }
  } catch {
    /* sin logotipo: manda el texto */
  }
  doc
    .fillColor("#ffffff")
    .font("Helvetica-Bold")
    .fontSize(15)
    .text("Petición de cambio al banco", xCab, 16, { lineBreak: false });
  doc
    .font("Helvetica-Bold")
    .fontSize(13)
    .fillColor("#ffffff")
    .text([lugar, fechaCorta(d.fechaMs)].filter(Boolean).join(" · "), xCab, 34, { lineBreak: false });

  // ── Datos ── lo que el banco anota: quién pide, para qué empresa y con qué número.
  const yDatos = 72;
  const datos: [string, string][] = [
    ["Pedido", d.numero ?? "Sin confirmar"],
    ["Empresa", empresa.nombre || "—"],
    ["CIF", empresa.cif || "—"],
    ["Pedido por", pedidoPor || "—"],
  ];
  const anchos = [0.22, 0.38, 0.17, 0.23];
  let xDato = M;
  for (const [i, [rotulo, valor]] of datos.entries()) {
    const w = ancho * anchos[i];
    doc
      .font("Helvetica-Bold")
      .fontSize(7.5)
      .fillColor(GRIS)
      .text(rotulo.toUpperCase(), xDato, yDatos, { width: w - 8, lineBreak: false });
    doc
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor(TINTA)
      .text(valor, xDato, yDatos + 11, { width: w - 8, lineBreak: false, ellipsis: true });
    xDato += w;
  }
  doc
    .moveTo(M, yDatos + 30)
    .lineTo(M + ancho, yDatos + 30)
    .lineWidth(0.8)
    .strokeColor("#cbd5e1")
    .stroke();
  doc.y = yDatos + 36;

  const titulo = (texto: string) => {
    const y = doc.y + 6;
    doc.rect(M, y, ancho, 18).fill(FONDO);
    doc.rect(M, y, 3, 18).fill(NAVY);
    doc
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor(TINTA)
      .text(texto.toUpperCase(), M + 10, y + 5, { width: ancho - 20, lineBreak: false });
    doc.y = y + 26;
  };

  const foto = (valor: number, x: number, y: number) => {
    const img = imagenes.get(valor);
    if (!img) return;
    try {
      doc.image(img, x, y, { fit: [30, 18] });
    } catch {
      /* PNG corrupto: manda la etiqueta */
    }
  };

  const recuadroTotal = (rotulo: string, importe: number) => {
    const y = doc.y;
    doc.roundedRect(M + ancho - 240, y, 240, 32, 4).fill(FONDO);
    doc
      .font("Helvetica-Bold")
      .fontSize(11)
      .fillColor(GRIS)
      .text(rotulo, M + ancho - 228, y + 10, { lineBreak: false });
    doc
      .font("Helvetica-Bold")
      .fontSize(15)
      .fillColor(TINTA)
      .text(eur(importe), M + ancho - 240, y + 9, { width: 228, align: "right", lineBreak: false });
    doc.y = y + 38;
  };

  // ── Entregamos al banco ── los billetes que salen de la caja, en rejilla.
  titulo("Entregamos al banco");
  if (entregado.length === 0) {
    doc.font("Helvetica").fontSize(9).fillColor(GRIS).text("Sin desglose de billetes.", M, doc.y);
    doc.y += 14;
  } else {
    const colAncho = (ancho - 24) / 2;
    const yInicio = doc.y;
    for (const [i, l] of entregado.entries()) {
      const x = M + (i % 2) * (colAncho + 24);
      const y = yInicio + Math.floor(i / 2) * 26;
      foto(l.valor, x, y + 2);
      doc
        .font("Helvetica-Bold")
        .fontSize(10)
        .fillColor(TINTA)
        .text(etiqueta.get(l.valor) ?? eur(l.valor), x + 36, y + 6, { width: 48, lineBreak: false });
      const cx = x + 88;
      doc.roundedRect(cx, y + 1, 44, 20, 3).lineWidth(0.8).strokeColor(BORDE).stroke();
      doc
        .font("Helvetica-Bold")
        .fontSize(11)
        .text(String(l.cantidad), cx, y + 6, { width: 44, align: "center", lineBreak: false });
      doc.font("Helvetica").fontSize(10).fillColor(GRIS).text("=", cx + 50, y + 6, { lineBreak: false });
      doc
        .font("Helvetica-Bold")
        .fontSize(10)
        .fillColor(TINTA)
        .text(eur(l.valor * l.cantidad), cx + 60, y + 6, {
          width: colAncho - (cx - x) - 60,
          align: "right",
          lineBreak: false,
        });
    }
    doc.y = yInicio + Math.ceil(entregado.length / 2) * 26 + 4;
  }
  recuadroTotal("Entregado:", entregado.length > 0 ? totalEntregado : d.importeCentimos);

  // ── El banco nos da ── todas las piezas: cartuchos y sueltas.
  titulo("El banco nos da");
  const col = {
    pieza: M,
    cartuchos: M + 150,
    sueltas: M + 270,
    piezas: M + 350,
    importe: M + 420,
  };
  const anchoImporte = M + ancho - col.importe;
  {
    const y = doc.y;
    doc.font("Helvetica-Bold").fontSize(8).fillColor(GRIS);
    doc.text("PIEZA", col.pieza, y, { lineBreak: false });
    doc.text("CARTUCHOS", col.cartuchos, y, { width: 100, lineBreak: false });
    doc.text("SUELTAS", col.sueltas, y, { width: 60, align: "center", lineBreak: false });
    doc.text("PIEZAS", col.piezas, y, { width: 50, align: "right", lineBreak: false });
    doc.text("IMPORTE", col.importe, y, { width: anchoImporte, align: "right", lineBreak: false });
    doc
      .moveTo(M, y + 12)
      .lineTo(M + ancho, y + 12)
      .lineWidth(0.8)
      .strokeColor("#cbd5e1")
      .stroke();
    doc.y = y + 16;
  }

  const subtitulo = (texto: string) => {
    doc
      .font("Helvetica-Bold")
      .fontSize(8.5)
      .fillColor(GRIS)
      .text(texto.toUpperCase(), M, doc.y + 2, { lineBreak: false });
    doc.y += 14;
  };

  const filaBanco = (f: FilaHoja) => {
    const y = doc.y;
    const tinta = (n: number) => (n > 0 ? TINTA : APAGADO);
    foto(f.valor, col.pieza, y + 1);
    doc
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor(tinta(f.piezas))
      .text(f.etiqueta, col.pieza + 36, y + 5, { width: 70, lineBreak: false });

    if (f.porCartucho) {
      doc.roundedRect(col.cartuchos, y, 38, 18, 3).lineWidth(0.8).strokeColor(BORDE).stroke();
      doc
        .font("Helvetica-Bold")
        .fontSize(10.5)
        .fillColor(tinta(f.cartuchos))
        .text(String(f.cartuchos), col.cartuchos, y + 5, { width: 38, align: "center", lineBreak: false });
      doc
        .font("Helvetica")
        .fontSize(8.5)
        .fillColor(GRIS)
        .text(`de ${f.porCartucho}`, col.cartuchos + 44, y + 6, { lineBreak: false });
    } else {
      doc
        .font("Helvetica")
        .fontSize(10)
        .fillColor(APAGADO)
        .text("—", col.cartuchos, y + 5, { width: 38, align: "center", lineBreak: false });
    }

    doc.roundedRect(col.sueltas + 11, y, 38, 18, 3).lineWidth(0.8).strokeColor(BORDE).stroke();
    doc
      .font("Helvetica-Bold")
      .fontSize(10.5)
      .fillColor(tinta(f.sueltas))
      .text(String(f.sueltas), col.sueltas + 11, y + 5, { width: 38, align: "center", lineBreak: false });

    doc
      .font("Helvetica")
      .fontSize(10)
      .fillColor(tinta(f.piezas))
      .text(String(f.piezas), col.piezas, y + 5, { width: 50, align: "right", lineBreak: false });
    doc
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor(tinta(f.piezas))
      .text(eur(f.importe), col.importe, y + 5, { width: anchoImporte, align: "right", lineBreak: false });

    // Solo pedidos de antes: las bolsas no se piden ya, pero las que hubo cuentan.
    if (f.bolsas > 0) {
      doc
        .font("Helvetica")
        .fontSize(7)
        .fillColor(GRIS)
        .text(`incluye ${f.bolsas} ${f.bolsas === 1 ? "bolsa" : "bolsas"} (pedido anterior al cambio)`, col.pieza + 36, y + 17, {
          lineBreak: false,
        });
      doc.y = y + 30;
    } else {
      doc.y = y + 23;
    }
  };

  if (billetes.length > 0) {
    subtitulo("Billetes");
    billetes.forEach(filaBanco);
  }
  if (monedas.length > 0) {
    subtitulo("Monedas");
    monedas.forEach(filaBanco);
  }
  doc.y += 4;
  recuadroTotal("Total a cambiar:", totalPedido);

  /*
   * Lo pedido puede quedarse por debajo de lo que se lleva —«el resto, en lo
   * que el banco tenga»—. Si no se dice, el de la ventanilla ve dos totales
   * distintos y no sabe cuál vale.
   */
  if (totalPedido !== d.importeCentimos) {
    const resto = d.importeCentimos - totalPedido;
    doc
      .font("Helvetica")
      .fontSize(8.5)
      .fillColor(GRIS)
      .text(
        resto > 0
          ? `Se entregan ${eur(d.importeCentimos)}: el resto (${eur(resto)}), en el cambio que tenga el banco.`
          : `Lo pedido pasa ${eur(-resto)} de lo que se entrega.`,
        M,
        doc.y,
        { width: ancho, align: "right" }
      );
    doc.y += 4;
  }

  // ── Firmas y sello ── abajo del todo; si no caben, en una hoja aparte.
  const altoFirmas = 70;
  const yFirmasIdeal = doc.page.height - M - altoFirmas - 6;
  if (doc.y + 12 > yFirmasIdeal) doc.addPage();
  const yF = Math.max(doc.y + 12, doc.page.height - M - altoFirmas - 6);
  const anchoSello = 130;
  const anchoF = (ancho - anchoSello - 32) / 2;
  for (const [i, texto] of ["Entregado por (taller)", "Recibido por (banco)"].entries()) {
    const x = M + i * (anchoF + 16);
    doc.roundedRect(x, yF, anchoF, altoFirmas, 4).lineWidth(0.8).strokeColor("#cbd5e1").stroke();
    doc
      .font("Helvetica-Bold")
      .fontSize(8)
      .fillColor(GRIS)
      .text(texto, x + 8, yF + 6, { width: anchoF - 16, lineBreak: false });
    doc
      .moveTo(x + 8, yF + altoFirmas - 18)
      .lineTo(x + anchoF - 8, yF + altoFirmas - 18)
      .strokeColor("#cbd5e1")
      .stroke();
    doc
      .font("Helvetica")
      .fontSize(7)
      .fillColor(GRIS)
      .text("Nombre y firma", x + 8, yF + altoFirmas - 14, { width: anchoF - 16, lineBreak: false });
  }
  const xSello = M + ancho - anchoSello;
  doc
    .roundedRect(xSello, yF, anchoSello, altoFirmas, 4)
    .lineWidth(0.8)
    .dash(3, { space: 3 })
    .strokeColor(BORDE)
    .stroke()
    .undash();
  doc
    .font("Helvetica-Bold")
    .fontSize(8)
    .fillColor(GRIS)
    .text("Sello del banco", xSello, yF + altoFirmas / 2 - 4, { width: anchoSello, align: "center", lineBreak: false });

  // ── Pie ── el número y la página en todas las hojas.
  const rango = doc.bufferedPageRange();
  for (let i = 0; i < rango.count; i++) {
    doc.switchToPage(rango.start + i);
    const margenAbajo = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const yPie = doc.page.height - 26;
    doc
      .font("Helvetica")
      .fontSize(8)
      .fillColor(GRIS)
      .text([d.numero ?? "Propuesta sin confirmar", lugar].filter(Boolean).join(" · "), M, yPie, {
        width: ancho / 2,
        lineBreak: false,
      });
    doc.text(`Página ${i + 1} de ${rango.count}`, M + ancho / 2, yPie, {
      width: ancho / 2,
      align: "right",
      lineBreak: false,
    });
    doc.page.margins.bottom = margenAbajo;
  }
  doc.flushPages();

  doc.end();
  return listo;
}
