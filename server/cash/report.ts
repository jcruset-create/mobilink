/**
 * Informe de cierre de jornada en PDF.
 *
 * Un solo fichero con todo el papeleo del día: el cierre, el arqueo, el
 * listado de operaciones y **los justificantes escaneados detrás**. Es lo que
 * se archiva y lo que se le enseña a quien pregunte, sin tener que juntar a
 * mano un PDF del sistema con una carpeta de escaneos.
 *
 * Dos herramientas, cada una en lo suyo:
 *
 * · **pdfkit** para la portada y los listados. Es lo que ya usa el proyecto en
 *   los partes de taller, con la misma cabecera de marca.
 * · **pdf-lib** para el montaje final, porque pdfkit sabe dibujar pero no sabe
 *   incrustar las páginas de otro PDF, y los justificantes vienen del escáner
 *   en PDF. Es la única forma de que la factura entre entera en el informe en
 *   vez de quedarse en un enlace que mañana no abre nadie.
 *
 * Un documento ilegible o que ya no está en el almacenamiento **no rompe el
 * informe**: sale una página diciendo que ese justificante no se ha podido
 * incrustar, con su número de operación. Un cierre sin informe por una factura
 * corrupta sería peor que un informe con un hueco señalado.
 */

import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import PDFDocument from "pdfkit";
import { PDFDocument as PDFLib, type PDFPage, StandardFonts, rgb } from "pdf-lib";
import pool from "../db.ts";
import { formatearEuros } from "./domain/money.ts";
import { logoDeSemilla } from "./domain/banks.ts";
import type { LineaDenominacion } from "./domain/inventory.ts";
import { ErrorCaja, cargarDenominaciones } from "./repository.ts";
import { detalleJornada } from "./service.ts";
import { conteoPorOperacion, documentosDeJornada, rutaCierreErp } from "./documents.ts";
import { pendientes } from "./treasury.ts";
import { repartirArqueo } from "./domain/erpsplit.ts";
import { composicionDeIngreso } from "./bankdeposits.ts";
import { formatearIban } from "./domain/bankaccount.ts";
import { leerDocumento } from "./storage.ts";
import { PT_POR_MM, repartir, type Zona } from "./domain/mosaico.ts";
import { paginasDeTicket, type PaginaDeTicket } from "./recorteTicket.ts";

export const M = 40;
export const GRIS = "#64748b";
export const TINTA = "#0f172a";

const ETIQUETA_TIPO: Record<string, string> = {
  COLLECTION: "Cobro",
  REFUND: "Abono",
  PAYMENT: "Pago",
  MANUAL_IN: "Entrada",
  MANUAL_OUT: "Salida",
  CASH_DELIVERY: "Entrega",
  BANK_DEPOSIT: "Ingreso banco",
  ADJUSTMENT: "Ajuste",
  OPENING_FLOAT: "Fondo inicial",
  CLOSING_FLOAT: "Cambio final",
};

const eur = (c: number) => `${formatearEuros(c)} €`;

/**
 * Composición de un motivo del libro mayor, para poder imprimir el cambio
 * final y el ingreso bancario pieza a pieza y no solo su importe.
 */
async function composicionPorMotivo(
  sessionId: number,
  motivo: string
): Promise<Composicion> {
  // Consulta propia y no `movimientosDeSesion` porque aquí hacen falta las
  // columnas `cartuchos` y `bolsas`: es lo que distingue un envase precintado
  // de las monedas sueltas del mismo valor, y sin eso el ingreso saldría
  // descuadrado en el papel aunque el dinero estuviera bien.
  /*
   * Con las ENTRADAS del mismo motivo restando: son las reversiones de un
   * cierre deshecho al reabrir la jornada. Sumando solo las salidas, el
   * informe de un día reabierto y recerrado enseñaba el cambio final y el
   * ingreso de los dos cierres, el deshecho y el bueno.
   */
  const { rows } = await pool.query(
    `SELECT valor_unitario_centimos AS valor, cantidad, cartuchos, bolsas,
            CASE WHEN direccion = 'OUT' THEN 1 ELSE -1 END AS signo
       FROM cash_denomination_movements
      WHERE session_id = $1 AND motivo = $2
      ORDER BY valor_unitario_centimos DESC`,
    [sessionId, motivo]
  );

  const sueltas = new Map<number, number>();
  const tubos = new Map<number, number>();
  const sacos = new Map<number, number>();
  /* eslint-disable @typescript-eslint/no-explicit-any */
  for (const m of rows as any[]) {
    const signo = Number(m.signo);
    if (m.bolsas > 0) sacos.set(m.valor, (sacos.get(m.valor) ?? 0) + signo * m.bolsas);
    else if (m.cartuchos > 0) tubos.set(m.valor, (tubos.get(m.valor) ?? 0) + signo * m.cartuchos);
    else sueltas.set(m.valor, (sueltas.get(m.valor) ?? 0) + signo * m.cantidad);
  }
  /* eslint-enable @typescript-eslint/no-explicit-any */

  const aLineas = (m: Map<number, number>) =>
    [...m.entries()]
      .filter(([, cantidad]) => cantidad > 0)
      .map(([valor, cantidad]) => ({ valor, cantidad }))
      .sort((a, b) => b.valor - a.valor);

  return { sueltas: aLineas(sueltas), tubos: aLineas(tubos), sacos: aLineas(sacos) };
}

/** Composición de un montón de dinero, separada por formato. */
type Composicion = {
  sueltas: LineaDenominacion[];
  tubos: LineaDenominacion[];
  sacos: LineaDenominacion[];
};

/**
 * Fotos del catálogo, descargadas para incrustar.
 *
 * Las fotos de billetes y monedas viven en Storage como PNG públicos; aquí se
 * bajan una vez por informe y se pintan en la hoja del arqueo, que así queda
 * con la misma pinta que el formulario de Genes donde se van a teclear los
 * números. Cualquier fallo —foto borrada, red caída, URL vieja— deja esa
 * denominación con su etiqueta de texto y el informe sale igual: un PDF sin
 * fotos es útil; un PDF que no se genera, no.
 */
export async function imagenesDelCatalogo(
  denominaciones: readonly { valor: number; imagenUrl: string | null }[]
): Promise<Map<number, Buffer>> {
  const imagenes = new Map<number, Buffer>();
  await Promise.all(
    denominaciones
      .filter((d) => d.imagenUrl && /^https?:/.test(d.imagenUrl))
      .map(async (d) => {
        try {
          const r = await fetch(d.imagenUrl!, { signal: AbortSignal.timeout(4000) });
          if (!r.ok) return;
          imagenes.set(d.valor, Buffer.from(await r.arrayBuffer()));
        } catch {
          /* sin foto: la etiqueta manda */
        }
      })
  );
  return imagenes;
}

/** Genera el informe entero. Devuelve el PDF listo para descargar. */
/*
 * Los logotipos de la cabecera se arriman más al borde que el texto.
 *
 * La banda azul llega de canto a canto de la hoja, así que el margen del
 * cuerpo —pensado para que el texto no se coma la encuadernación— aquí solo
 * deja a los dos logotipos apretados contra el centro. Con este, cada uno se
 * va a su esquina y el título respira en medio.
 */
export const M_LOGO = 24;

/**
 * El logotipo de Mobilink Cash para la cabecera de los informes.
 *
 * Va el de FONDO TRANSPARENTE. El fichero de siempre trae dentro su propio
 * azul marino, parecido al de la banda pero no igual, y sobre el papel se le
 * veía el recuadro alrededor. La versión recortada se apoya directamente en la
 * banda, sea del color que sea.
 *
 * Si faltara, se usa el de siempre: un recuadro se aguanta, quedarse sin
 * cabecera no.
 */
export function logoMobilink(): string | null {
  for (const nombre of ["logo-cash-fondo-oscuro.png", "logo-cash.png"]) {
    const fichero = path.join(process.cwd(), "public", nombre);
    if (fs.existsSync(fichero)) return fichero;
  }
  return null;
}

/**
 * El informe de cierre: la hoja del cierre y, detrás, los justificantes del día.
 *
 * `conJustificantes: false` da solo la hoja. Es la que se imprime sola al
 * cerrar: los justificantes de un día pueden ser treinta páginas de tickets
 * que ya están en papel en el cajón, y mandarlos a la impresora cada noche
 * sería gastar un paquete de folios por semana para nada.
 */
export async function informeCierre(
  empresaId: string,
  sessionId: number,
  { conJustificantes = true }: { conJustificantes?: boolean } = {}
): Promise<Buffer> {
  const detalle = await detalleJornada(sessionId);
  if (detalle.sesion.empresaId !== empresaId) {
    throw new ErrorCaja("JORNADA_DE_OTRA_EMPRESA", "La jornada no pertenece a tu empresa.", 403);
  }

  const [denominaciones, documentos, conteos, fuera, cambioFinal, ingreso, caja] =
    await Promise.all([
      cargarDenominaciones(pool),
      documentosDeJornada(sessionId),
      conteoPorOperacion(sessionId),
      pendientes(empresaId, detalle.sesion.registerId),
      composicionPorMotivo(sessionId, "CLOSING_FLOAT"),
      composicionPorMotivo(sessionId, "BANK_DEPOSIT"),
      pool.query(`SELECT centro, nombre FROM cash_registers WHERE id = $1`, [
        detalle.sesion.registerId,
      ]),
    ]);

  const etiquetaDe = (valor: number) =>
    denominaciones.find((d) => d.valor === valor)?.etiqueta ?? `${valor} c`;
  const piezasDe = (valor: number) =>
    denominaciones.find((d) => d.valor === valor)?.piezasPorCartucho ?? 0;
  const piezasBolsaDe = (valor: number) =>
    denominaciones.find((d) => d.valor === valor)?.piezasPorBolsa ?? 0;

  const imagenes = await imagenesDelCatalogo(denominaciones);

  const { pdf: hojas, paginaTrasArqueo } = await construirPortada({
    detalle,
    caja: caja.rows[0] ?? null,
    fuera,
    cambioFinal,
    ingreso,
    conteos,
    documentos: documentos.length,
    documentosDetras: conJustificantes,
    denominaciones,
    imagenes,
    etiquetaDe,
    piezasDe,
    piezasBolsaDe,
  });

  /*
   * Los tickets del día van al final, juntos en A4 y agrupados por concepto o
   * por tipo de operación, cada uno con su número de operación e importe.
   */
  const cajaFila = caja.rows[0] as { centro?: string; nombre?: string } | undefined;
  const fecha = String(detalle.sesion.fecha ?? "").slice(0, 10);

  /*
   * El cierre de Genes, detrás de nuestro arqueo. Solo en el informe completo:
   * la hoja que se imprime sola al cerrar sigue siendo la de siempre, y a esa
   * hora Genes aún no ha cerrado.
   */
  const portada = conJustificantes
    ? await intercalarCierreErp(hojas, {
        sessionId,
        cerrada: detalle.sesion.estado === "CLOSED",
        en: paginaTrasArqueo,
      })
    : hojas;

  return montar(
    portada,
    conJustificantes
      ? documentos.map((d) => ({
          ...d,
          rotulo: d.importeCentimos != null ? `${d.operacionNumero} · ${eur(d.importeCentimos)}` : d.operacionNumero,
          claveImporte: d.importeTicket ? `documento-${d.id}` : `operacion-${d.operacionNumero}`,
        }))
      : [],
    {
      titulo: `Cierre ${[cajaFila?.centro, cajaFila?.nombre].filter(Boolean).join(" · ")} · ${fecha.split("-").reverse().join("/")}`,
    }
  );
}

// ── Portada y listados ─────────────────────────────────────────────────────

/* eslint-disable @typescript-eslint/no-explicit-any */
async function construirPortada(d: {
  detalle: Awaited<ReturnType<typeof detalleJornada>>;
  caja: { centro: string; nombre: string } | null;
  fuera: Awaited<ReturnType<typeof pendientes>>;
  cambioFinal: Composicion;
  ingreso: Composicion;
  conteos: Map<number, number>;
  documentos: number;
  /** Si los justificantes van detrás en este mismo PDF. */
  documentosDetras: boolean;
  denominaciones: import("./domain/denominations.ts").Denominacion[];
  imagenes: Map<number, Buffer>;
  etiquetaDe: (valor: number) => string;
  piezasDe: (valor: number) => number;
  piezasBolsaDe: (valor: number) => number;
}): Promise<{ pdf: Buffer; paginaTrasArqueo: number | null }> {
  const { detalle, caja, fuera, conteos } = d;
  /*
   * Dónde empieza el listado de operaciones, cuando empieza en hoja limpia
   * (detrás de las hojas del arqueo). Es el sitio del cierre de Genes: justo
   * después de nuestro arqueo, para comparar una cifra con la otra.
   */
  let paginaTrasArqueo: number | null = null;
  const s = detalle.sesion;

  /*
   * `bufferPages` deja volver atrás al terminar para numerar las hojas. Sin
   * él, la página 1 se cierra antes de saber cuántas van a ser y no se puede
   * escribir «1 de 5».
   */
  const doc = new PDFDocument({ margin: M, size: "A4", bufferPages: true });
  const trozos: Buffer[] = [];
  doc.on("data", (c: Buffer) => trozos.push(c));
  const listo = new Promise<Buffer>((resolve) =>
    doc.on("end", () => resolve(Buffer.concat(trozos)))
  );

  const ancho = doc.page.width - M * 2;
  const subtitulo = `${caja ? `${caja.centro ? `${caja.centro} · ` : ""}${caja.nombre} · ` : ""}${s.fecha}`;

  /*
   * La cabecera va en TODAS las hojas del informe, no solo en la primera.
   *
   * Este PDF se imprime y se archiva en papel, y las hojas se separan: una
   * hoja suelta sin marca ni fecha no se sabe de qué caja ni de qué día es.
   * Con el logotipo, la caja, la fecha y el número de página, cada hoja se
   * identifica sola.
   *
   * Los justificantes escaneados NO la llevan: se incrustan tal cual vienen
   * del escáner, en `montar()`, y pintarles encima taparía la factura.
   */
  const cabecera = () => {
    doc.rect(0, 0, doc.page.width, 58).fill("#101a33");

    // El logotipo si está; si no, el nombre escrito. Un fichero que falta no
    // puede dejar sin informe a quien cierra la caja.
    let x = M;
    try {
      const logo = logoMobilink();
      if (logo) {
        doc.image(logo, M_LOGO, 12, { height: 34 });
        x = M + 132;
      }
    } catch {
      /* sin logotipo: manda el texto */
    }

    doc
      .fillColor("#ffffff")
      .font("Helvetica-Bold")
      .fontSize(15)
      .text("Cierre de caja", x, 16, { lineBreak: false });
    /*
     * La caja y la fecha, en blanco y del mismo tamaño que en el resguardo del
     * ingreso: los dos papeles se archivan juntos y tienen que verse igual. En
     * gris pequeño se perdían contra el azul, y son justo el dato que
     * identifica una hoja suelta cuando el taco se separa.
     */
    doc
      .font("Helvetica-Bold")
      .fontSize(13)
      .fillColor("#ffffff")
      .text(subtitulo, x, 34, { lineBreak: false });

    doc.fillColor(TINTA).font("Helvetica").fontSize(10);
    doc.x = M;
    doc.y = 78;
  };

  // En la primera a mano, y en las siguientes por el evento: `addPage()` se
  // llama desde media docena de sitios y acordarse en cada uno es cuestión de
  // tiempo que se olvide en el que se añada mañana.
  cabecera();
  doc.on("pageAdded", cabecera);

  /*
   * Título de sección: una banda gris con una pestaña azul marino delante, el
   * mismo azul de la cabecera. La rayita fina de antes se perdía entre las
   * filas de las tablas y el informe parecía un único listado sin cortes.
   */
  const titulo = (texto: string) => {
    if (doc.y > doc.page.height - 120) doc.addPage();
    doc.moveDown(0.6);
    const y = doc.y;
    doc.rect(M, y, ancho, 18).fill("#eef2f7");
    doc.rect(M, y, 3, 18).fill("#101a33");
    doc
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor(TINTA)
      .text(texto.toUpperCase(), M + 10, y + 5, { width: ancho - 20, lineBreak: false });
    doc.y = y + 24;
    doc.font("Helvetica").fontSize(10).fillColor(TINTA);
  };

  const fila = (izq: string, der: string, destacado = false) => {
    const y = doc.y;
    doc
      .font(destacado ? "Helvetica-Bold" : "Helvetica")
      .fillColor(destacado ? TINTA : GRIS)
      .text(izq, M, y, { width: ancho * 0.62, lineBreak: false });
    doc
      .font("Helvetica-Bold")
      .fillColor(TINTA)
      .text(der, M + ancho * 0.62, y, { width: ancho * 0.38, align: "right", lineBreak: false });
    doc.y = y + 14;
  };

  // ── Resumen del día ──
  titulo("Resumen de la jornada");
  fila("Fondo inicial", eur(s.fondoInicialCentimos));
  fila("Cobros", eur(detalle.cobros.totalCentimos));
  // Solo cuando los hay: una línea de «Abonos 0,00 €» en cada cierre es ruido.
  if (detalle.abonos.totalCentimos > 0) {
    fila("Abonos (cobros devueltos)", `−${eur(detalle.abonos.totalCentimos)}`);
  }
  fila("Pagos", eur(detalle.pagos.totalCentimos));
  fila("Salidas y entregas", eur(detalle.salidasCentimos + detalle.entregasCentimos));
  /*
   * `.length`, no el objeto. `detalleJornada` devuelve la LISTA de operaciones
   * y pisa el contador que traía el resumen, así que esto imprimía
   * «[object Object],[object Object]…» en el papel del cierre.
   */
  fila("Operaciones registradas", String(detalle.operaciones.length));
  // Sin justificantes no se dice nada: un «0» en el informe solo hace pensar
  // que falta algo que buscar.
  if (d.documentos > 0) {
    fila(d.documentosDetras ? "Justificantes adjuntos" : "Justificantes (en el informe completo)", String(d.documentos));
  }

  if (detalle.porFormaPago.length > 0) {
    titulo("Por forma de pago");
    for (const f of detalle.porFormaPago) fila(f.forma, eur(f.importeCentimos));
  }

  /*
   * Reparto por sección de negocio: taller y gasolinera comparten cajón, y
   * este es el desglose que dice cuánto ha puesto cada uno. Es informativo —el
   * arqueo es del cajón entero— pero es lo que se mira para liquidar.
   */
  if (detalle.porSeccion.length > 0) {
    titulo("Por sección");
    for (const sec of detalle.porSeccion) {
      fila(
        `${sec.nombre} · ${sec.operaciones} ${sec.operaciones === 1 ? "operación" : "operaciones"}`,
        eur(sec.efectivoNetoCentimos)
      );
    }
  }

  /*
   * Lo anulado en la jornada, cada cosa con la reversión que la deshizo. Los
   * totales de arriba ya no la cuentan; sin esta sección, un cobro anulado
   * desaparecía del papel sin dejar dicho que existió.
   */
  if (detalle.anulaciones.length > 0) {
    titulo("Anulaciones");
    const NOMBRE_TIPO: Record<string, string> = {
      COLLECTION: "Cobro",
      REFUND: "Abono",
      PAYMENT: "Pago",
      MANUAL_IN: "Entrada",
      MANUAL_OUT: "Salida",
      CASH_DELIVERY: "Entrega",
      EXCHANGE: "Cambio",
      ADJUSTMENT: "Ajuste",
    };
    for (const a of detalle.anulaciones) {
      fila(
        `${NOMBRE_TIPO[a.tipo] ?? a.tipo} ${a.numero} anulado · reversión ${a.reversionNumero}`,
        `−${eur(a.importeCentimos)}`
      );
      const detalleAnulacion = [a.partyNombre, a.motivo ? `Motivo: ${a.motivo}` : null]
        .filter(Boolean)
        .join(" · ");
      if (detalleAnulacion) {
        doc.font("Helvetica").fontSize(8).fillColor(GRIS).text(detalleAnulacion, M + 8, doc.y - 2, {
          width: ancho - 8,
        });
        doc.fontSize(10);
        doc.moveDown(0.3);
      }
    }
  }

  // ── Arqueo y cierre ──
  titulo("Arqueo");
  if (s.contadoCentimos == null) {
    doc.fillColor(GRIS).text("La jornada todavía no se ha cerrado.", { width: ancho });
    doc.moveDown(0.5);
  } else {
    fila("Contado", eur(s.contadoCentimos));
    fila(
      "Diferencia",
      s.diferenciaCentimos === 0 ? "cuadra" : eur(s.diferenciaCentimos ?? 0),
      s.diferenciaCentimos !== 0
    );
    fila(
      "Denominaciones",
      s.denominacionesCuadran === false ? "no coinciden con el teórico" : "coinciden"
    );
  }

  /*
   * El desglose va en tabla, con UNA fila por denominación y una columna por
   * formato: unidades, cartuchos y bolsas de la misma moneda juntos, y el
   * importe de la fila es el total de esa denominación.
   *
   * Antes cada formato era una fila («0,05 € · cartucho de 50 · 1») y la misma
   * moneda aparecía dos o tres veces, en trozos separados de la tabla: para
   * saber cuánto hay de 2 € había que buscarla y sumar de cabeza. Así es como
   * se cuenta un cajón de verdad: moneda a moneda, no formato a formato.
   */
  const columnasPiezas = [
    { t: "Denominación", x: M, w: ancho * 0.24, derecha: false },
    { t: "Unidades", x: M + ancho * 0.24, w: ancho * 0.15, derecha: true },
    { t: "Cartuchos", x: M + ancho * 0.41, w: ancho * 0.15, derecha: true },
    { t: "Bolsas", x: M + ancho * 0.58, w: ancho * 0.15, derecha: true },
    { t: "Importe", x: M + ancho * 0.75, w: ancho * 0.25, derecha: true },
  ];

  const filaPiezas = (celdas: string[], negrita = false) => {
    const y = doc.y;
    doc.font(negrita ? "Helvetica-Bold" : "Helvetica").fontSize(9).fillColor(TINTA);
    celdas.forEach((c, i) => {
      doc.text(c, columnasPiezas[i].x, y, {
        width: columnasPiezas[i].w,
        align: columnasPiezas[i].derecha ? "right" : "left",
        lineBreak: false,
      });
    });
    doc.y = y + 12;
    doc.font("Helvetica").fontSize(10);
  };

  const composicion = (
    etiqueta: string,
    total: number | null,
    piezas: Composicion
  ) => {
    titulo(etiqueta);

    const vacio =
      piezas.sueltas.length === 0 && piezas.tubos.length === 0 && piezas.sacos.length === 0;
    if (vacio) {
      fila("Total", total == null ? "—" : eur(total), true);
      doc.fillColor(GRIS).fontSize(9).text("   sin desglose registrado", M);
      doc.fontSize(10);
      doc.moveDown(0.3);
      return;
    }

    const y = doc.y;
    doc.font("Helvetica-Bold").fontSize(8).fillColor(GRIS);
    for (const c of columnasPiezas) {
      doc.text(c.t.toUpperCase(), c.x, y, {
        width: c.w,
        align: c.derecha ? "right" : "left",
        lineBreak: false,
      });
    }
    doc.y = y + 12;
    doc.font("Helvetica").fontSize(10).fillColor(TINTA);

    // Los tres formatos, agrupados por denominación.
    const porValor = new Map<number, { sueltas: number; tubos: number; sacos: number }>();
    const de = (valor: number) => {
      if (!porValor.has(valor)) porValor.set(valor, { sueltas: 0, tubos: 0, sacos: 0 });
      return porValor.get(valor)!;
    };
    for (const l of piezas.sueltas) de(l.valor).sueltas += l.cantidad;
    for (const t of piezas.tubos) de(t.valor).tubos += t.cantidad;
    for (const b of piezas.sacos) de(b.valor).sacos += b.cantidad;

    let par = false;
    for (const [valor, f] of [...porValor.entries()].sort((a, b) => b[0] - a[0])) {
      const importe =
        valor * f.sueltas +
        valor * f.tubos * d.piezasDe(valor) +
        valor * f.sacos * d.piezasBolsaDe(valor);
      // Cebra: sin ella, en una tabla de quince filas el ojo se cambia de
      // renglón entre la denominación y su importe.
      if (par) {
        doc.rect(M, doc.y - 1.5, ancho, 12).fill("#f5f7fa");
        doc.fillColor(TINTA);
      }
      par = !par;
      // La celda a cero va en blanco, como en una hoja hecha a mano: el ojo
      // salta directo a lo que hay, sin vadear ceros.
      filaPiezas([
        d.etiquetaDe(valor),
        f.sueltas > 0 ? String(f.sueltas) : "",
        f.tubos > 0 ? String(f.tubos) : "",
        f.sacos > 0 ? String(f.sacos) : "",
        eur(importe),
      ]);
    }

    doc.moveDown(0.2);
    filaPiezas(["Total", "", "", "", total == null ? "—" : eur(total)], true);
  };

  composicion("Cambio final que se queda en caja", s.cambioFinalCentimos, d.cambioFinal);
  composicion("Ingreso bancario", s.ingresoBancarioCentimos, d.ingreso);

  // ── Lo que está fuera de la caja ──
  if (fuera.pedidos.length > 0 || fuera.entregas.length > 0) {
    titulo("Fuera de la caja al cerrar");
    for (const p of fuera.pedidos) {
      fila(`Cambio en el banco · ${p.numero}`, eur(p.importeCentimos));
    }
    for (const e of fuera.entregas) {
      fila(`${e.persona} · ${e.motivo} · ${e.numero}`, eur(e.importeCentimos));
    }
    fila("Total fuera", eur(fuera.totalFueraCentimos), true);
  }

  /*
   * Hoja aparte: lo que había en el cajón ANTES de repartirlo, en la
   * distribución del formulario «Nuevo Arqueo» de Genes.
   *
   * Monedas a la izquierda y billetes a la derecha, de menor a mayor, cada una
   * con su foto, su casilla de piezas y su importe. Si el papel va en otro
   * orden que la pantalla, el que transcribe salta de fila en fila y ahí es
   * donde se cuela un dedo.
   *
   * Y una rejilla POR CAJA de la ERP. Taller y gasolinera comparten cajón pero
   * son dos cierres distintos en Genes: con una sola rejilla de 429,69 € no
   * cuadra ninguno de los dos. El reparto de piezas es una propuesta —el cajón
   * es uno solo— pero los importes salen del libro mayor y son exactos.
   */
  const arqueo = detalle.ultimoArqueo;
  if (arqueo) {
    // Piezas totales por denominación: sueltas + lo que hay dentro de envases.
    // Genes pide contar TODO el dinero, así que el número que se teclea es el
    // total; el desglose de precintos va debajo en pequeño.
    const piezasTotales = new Map<number, number>();
    const envasesDe = new Map<number, string[]>();
    const sumar = (valor: number, n: number) =>
      piezasTotales.set(valor, (piezasTotales.get(valor) ?? 0) + n);
    for (const l of arqueo.sueltas) sumar(l.valor, l.cantidad);
    for (const t of arqueo.cartuchos) {
      sumar(t.valor, t.cantidad * d.piezasDe(t.valor));
      const nota = envasesDe.get(t.valor) ?? [];
      nota.push(`${t.cantidad} ${t.cantidad === 1 ? "cartucho" : "cartuchos"} de ${d.piezasDe(t.valor)}`);
      envasesDe.set(t.valor, nota);
    }
    for (const b of arqueo.bolsas) {
      sumar(b.valor, b.cantidad * d.piezasBolsaDe(b.valor));
      const nota = envasesDe.get(b.valor) ?? [];
      nota.push(`${b.cantidad} ${b.cantidad === 1 ? "bolsa" : "bolsas"} de ${d.piezasBolsaDe(b.valor)}`);
      envasesDe.set(b.valor, nota);
    }

    const contado = [...piezasTotales.entries()]
      .map(([valor, cantidad]) => ({ valor, cantidad }))
      .filter((l) => l.cantidad > 0);

    const seccionesAparte = detalle.porSeccion.filter(
      (sec) => sec.arqueaAparte && sec.efectivoNetoCentimos !== 0
    );
    const reparto = repartirArqueo(contado, d.caja?.nombre || "Caja principal", seccionesAparte);
    const cajas = [reparto.principal, ...reparto.aparte];

    const activas = d.denominaciones.filter((den) => den.activa);
    const monedas = activas.filter((den) => den.tipo === "MONEDA").sort((a, b) => a.valor - b.valor);
    const billetes = activas.filter((den) => den.tipo === "BILLETE").sort((a, b) => a.valor - b.valor);
    const colAncho = (ancho - 24) / 2;

    /** Una rejilla completa, con el reparto de piezas que le toca. */
    const rejillaGenes = (caja: (typeof cajas)[number], conEnvases: boolean) => {
      const suyas = new Map(caja.piezas.map((l) => [l.valor, l.cantidad]));

      const filaGenes = (den: (typeof activas)[number], x: number, y: number): number => {
        const piezas = suyas.get(den.valor) ?? 0;
        const importe = piezas * den.valor;

        const foto = d.imagenes.get(den.valor);
        if (foto) {
          try {
            doc.image(foto, x, y + 2, { fit: [34, 22] });
          } catch {
            /* PNG corrupto: manda la etiqueta */
          }
        }
        doc
          .font("Helvetica-Bold")
          .fontSize(10)
          .fillColor(TINTA)
          .text(den.etiqueta, x + 40, y + 8, { width: 44, lineBreak: false });

        // La casilla con el número de piezas, como la celda donde se teclea.
        const cx = x + 88;
        doc.roundedRect(cx, y + 2, 44, 20, 3).lineWidth(0.8).strokeColor("#94a3b8").stroke();
        doc
          .font("Helvetica-Bold")
          .fontSize(11)
          .fillColor(piezas > 0 ? TINTA : "#b6c0cc")
          .text(String(piezas), cx, y + 8, { width: 44, align: "center", lineBreak: false });

        doc.font("Helvetica").fontSize(10).fillColor(GRIS).text("=", cx + 50, y + 8, { lineBreak: false });

        doc
          .font("Helvetica-Bold")
          .fontSize(10)
          .fillColor(piezas > 0 ? TINTA : "#b6c0cc")
          .text(eur(importe), cx + 60, y + 8, {
            width: colAncho - (cx - x) - 60,
            align: "right",
            lineBreak: false,
          });

        /*
         * El desglose de precintos solo en la rejilla del cajón entero: en las
         * repartidas las piezas son una propuesta y no hay envase que citar.
         *
         * Va DEBAJO de la casilla, no pegado a ella. La casilla ocupa de `y+2`
         * a `y+22`, así que el renglón anterior —en `y+21`— se le metía dentro
         * y se leían las dos cosas encima. Y cuando hay nota la fila crece: si
         * no, la nota se comía la casilla de la denominación siguiente en
         * cuanto el texto se alargaba («incluye 1 cartucho de 50 y 1 bolsa de
         * 30»).
         */
        const notas = conEnvases ? envasesDe.get(den.valor) : undefined;
        const hayNota = Boolean(notas && piezas > 0);
        if (hayNota) {
          doc
            .font("Helvetica")
            .fontSize(7)
            .fillColor(GRIS)
            .text(`incluye ${notas!.join(" y ")}`, x + 40, y + 26, {
              width: colAncho - 40,
              lineBreak: false,
            });
        }
        return y + (hayNota ? 40 : 30);
      };

      const cabeceraCol = (texto: string, x: number, y: number) => {
        doc
          .font("Helvetica-Bold")
          .fontSize(9)
          .fillColor(GRIS)
          .text(texto.toUpperCase(), x, y, { lineBreak: false });
        doc
          .moveTo(x, y + 13)
          .lineTo(x + colAncho, y + 13)
          .lineWidth(0.8)
          .strokeColor("#cbd5e1")
          .stroke();
      };

      const yInicio = doc.y;
      cabeceraCol("Monedas", M, yInicio);
      cabeceraCol("Billetes", M + colAncho + 24, yInicio);

      let yMon = yInicio + 20;
      for (const den of monedas) yMon = filaGenes(den, M, yMon);
      let yBil = yInicio + 20;
      for (const den of billetes) yBil = filaGenes(den, M + colAncho + 24, yBil);
      doc.y = Math.max(yMon, yBil) + 10;

      /*
       * El total en grande, como el «Total:» del formulario. Es el de las
       * PIEZAS de arriba (`logradoCentimos`), no el teórico del libro mayor:
       * la ERP suma el desglose que se teclea, así que una hoja cuyo total no
       * coincida con su propia rejilla es una hoja que no cierra.
       */
      const yTotal = doc.y;
      doc.roundedRect(M + ancho - 240, yTotal, 240, 34, 4).fill("#eef2f7");
      doc
        .font("Helvetica-Bold")
        .fontSize(12)
        .fillColor(GRIS)
        .text("Total:", M + ancho - 228, yTotal + 10, { lineBreak: false });
      doc
        .font("Helvetica-Bold")
        .fontSize(16)
        .fillColor(TINTA)
        .text(eur(caja.logradoCentimos), M + ancho - 240, yTotal + 9, {
          width: 228,
          align: "right",
          lineBreak: false,
        });
      doc.y = yTotal + 42;
      doc.font("Helvetica").fontSize(10).fillColor(TINTA);
    };

    for (const [i, caja] of cajas.entries()) {
      doc.addPage();
      doc
        .font("Helvetica-Bold")
        .fontSize(16)
        .fillColor(TINTA)
        .text(`Arqueo para Genes · ${caja.nombre}`, M, doc.y);
      doc.moveDown(0.2);

      const soloUna = cajas.length === 1;
      doc
        .font("Helvetica")
        .fontSize(10)
        .fillColor(GRIS)
        .text(
          soloUna
            ? "Lo que había en el cajón al arquear, antes de apartar el cambio de mañana y el ingreso bancario. En el mismo orden que el formulario de arqueo de Genes."
            : i === 0
              ? `Lo que le toca a esta caja del arqueo, con el fondo incluido. Del cajón entero (${eur(arqueo.totalCentimos)}) se ha apartado lo de las secciones que cierran por su cuenta.`
              : "Esta sección cierra en su propia caja de Genes. Su dinero estaba en el mismo cajón, así que sale de aquí y no del arqueo de la caja principal.",
          { width: ancho }
        );

      if (!soloUna) {
        doc.moveDown(0.3);
        doc
          .font("Helvetica-Oblique")
          .fontSize(8)
          .fillColor(GRIS)
          .text(
            "El importe es exacto: sale del libro mayor, operación a operación. El reparto de PIEZAS es una propuesta —el cajón es uno solo y este dinero no está separado físicamente—, pensada para que al teclearlo las dos cajas de Genes cuadren.",
            { width: ancho }
          );
      }
      doc.moveDown(0.6);
      doc.font("Helvetica").fontSize(10).fillColor(TINTA);

      /*
       * El cajón no siempre da para apartar el importe clavado —el billete de
       * la sección pudo irse en un cambio— y entonces se aparta lo más
       * parecido que se pueda formar. La rejilla y su total SIEMPRE cuadran
       * entre sí, que es lo que necesita la ERP; lo que se explica aquí es en
       * qué se diferencia del libro mayor.
       */
      if (caja.desvioCentimos !== 0) {
        const falta = caja.desvioCentimos > 0;
        doc
          .font("Helvetica-Bold")
          .fontSize(10)
          .fillColor("#b45309")
          .text(
            `El libro mayor dice ${eur(caja.importeCentimos)}, pero con las piezas del cajón solo se puede apartar ${eur(caja.logradoCentimos)}: ` +
              `${eur(Math.abs(caja.desvioCentimos))} ${falta ? "de más se quedan" : "de más van"} en la otra caja. ` +
              "Teclea el total de abajo, que es el que cuadra con este desglose.",
            { width: ancho }
          );
        doc.moveDown(0.5);
        doc.font("Helvetica").fontSize(10).fillColor(TINTA);
      }

      rejillaGenes(caja, soloUna);

      /*
       * El resumen del reparto, solo en la hoja de la caja principal. La resta
       * se hace con lo APARTADO de verdad, para que cierre contra el total que
       * se teclea; cuando eso no coincide con el libro mayor, la línea lo dice
       * en lugar de dejar una resta que no sale.
       */
      if (i === 0 && !soloUna) {
        titulo("Reparto del cajón");
        fila("Arqueo del cajón entero", eur(arqueo.totalCentimos));
        for (const c of reparto.aparte) {
          const etiqueta =
            c.desvioCentimos === 0
              ? `${c.nombre} · cierra en su caja`
              : `${c.nombre} · cierra en su caja (libro mayor ${eur(c.importeCentimos)})`;
          fila(etiqueta, `-${eur(c.logradoCentimos)}`);
        }
        fila(
          `Queda para ${reparto.principal.nombre}`,
          eur(reparto.principal.logradoCentimos),
          true
        );
      }

      /*
       * En qué se repartió el cajón entero. Solo en la hoja principal y con la
       * jornada cerrada: con el reparto sin hacer saldrían tres ceros y
       * parecería que el cajón se quedó vacío.
       */
      const cambio = s.cambioFinalCentimos;
      const ingresoB = s.ingresoBancarioCentimos;
      if (i === 0 && (cambio != null || ingresoB != null)) {
        titulo("De ahí salieron");
        fila("Cambio que se queda en caja", eur(cambio ?? 0));
        fila("Ingreso bancario", eur(ingresoB ?? 0));
        fila("Total repartido", eur((cambio ?? 0) + (ingresoB ?? 0)), true);
        // Si no cuadra con lo contado se dice, en vez de dejar que el lector
        // haga la resta y se pregunte si el informe está mal.
        const resto = arqueo.totalCentimos - ((cambio ?? 0) + (ingresoB ?? 0));
        if (resto !== 0) fila("Sin repartir", eur(resto), true);
      }
    }

    // El listado de operaciones empieza en hoja limpia, no debajo de esto.
    doc.addPage();
    paginaTrasArqueo = doc.bufferedPageRange().count - 1;
  }

  // ── Listado de operaciones ──
  /*
   * Avisos de integridad, si los hay.
   *
   * Un saldo de formato en negativo significa que salió un envase que el libro
   * mayor nunca vio entrar: normalmente, monedas que alguien embolsó y que el
   * arqueo contó como bolsa sin que quedara apuntado el cambio de formato.
   *
   * Sale impreso y no callado. El informe es el papel que se archiva, y un
   * descuadre de formato que no se escribe en ningún sitio no lo arregla
   * nadie: dentro de tres meses ya no habrá quien recuerde ese día.
   */
  if (detalle.incidenciasStock.length > 0) {
    titulo("Avisos");
    doc
      .font("Helvetica")
      .fontSize(9)
      .fillColor("#b45309")
      .text(
        "El recuento por formato de estas denominaciones no cuadra: salió más envase precintado del que consta que entró. Los importes del informe son correctos —salen de las piezas—; lo que no cuadra es el reparto entre suelto, cartuchos y bolsas.",
        M,
        doc.y,
        { width: ancho }
      );
    doc.moveDown(0.4);
    doc.fontSize(10);
    for (const i of detalle.incidenciasStock) {
      const partes = [
        i.sueltas < 0 ? `${i.sueltas} sueltas` : null,
        i.cartuchos < 0 ? `${i.cartuchos} cartuchos` : null,
        i.bolsas < 0 ? `${i.bolsas} bolsas` : null,
      ].filter(Boolean);
      fila(d.etiquetaDe(i.valor), partes.join(" · "), true);
    }
    doc.fillColor(TINTA);
  }

  titulo("Operaciones");
  // La sección va en su columna: con taller y gasolinera compartiendo cajón,
  // saber de cuál es cada operación es la mitad de la lectura del listado.
  /*
   * Las anchuras dejan un hueco entre columnas a propósito. Sin él, «IMPORTE»
   * —que va alineado a la derecha— acababa pegado a «JUST.» y se leía
   * «IMPORTEJUST.» en la cabecera.
   */
  const cols = [
    { x: M, w: ancho * 0.21, t: "Número" },
    { x: M + ancho * 0.22, w: ancho * 0.12, t: "Tipo" },
    { x: M + ancho * 0.35, w: ancho * 0.13, t: "Sección" },
    { x: M + ancho * 0.49, w: ancho * 0.23, t: "Concepto" },
    { x: M + ancho * 0.73, w: ancho * 0.15, t: "Importe" },
    { x: M + ancho * 0.91, w: ancho * 0.09, t: "Just." },
  ];

  const cabeceraTabla = () => {
    const y = doc.y;
    doc.font("Helvetica-Bold").fontSize(8).fillColor(GRIS);
    for (const c of cols) {
      doc.text(c.t.toUpperCase(), c.x, y, {
        width: c.w,
        align: c.t === "Importe" ? "right" : "left",
        lineBreak: false,
      });
    }
    doc.y = y + 12;
    doc.font("Helvetica").fontSize(9).fillColor(TINTA);
  };
  cabeceraTabla();

  for (const o of detalle.operaciones as any[]) {
    if (doc.y > doc.page.height - 60) {
      doc.addPage();
      cabeceraTabla();
    }
    const y = doc.y;
    const n = conteos.get(o.id) ?? 0;
    const valores = [
      o.numero,
      ETIQUETA_TIPO[o.tipo] ?? o.tipo,
      String(o.seccionNombre ?? "—").slice(0, 14),
      String(o.concepto || o.partyNombre || "").slice(0, 30),
      eur(o.importeCentimos),
      n > 0 ? String(n) : "—",
    ];
    valores.forEach((v, i) => {
      /*
       * `height` con `ellipsis` recorta de verdad: solo con `lineBreak: false`
       * un concepto largo seguía desbordando su columna y se pisaba con el
       * importe de al lado.
       */
      doc.fillColor(o.estado === "REVERSED" ? GRIS : TINTA).text(v, cols[i].x, y, {
        width: cols[i].w,
        height: 11,
        align: i === 4 ? "right" : "left",
        lineBreak: false,
        ellipsis: true,
      });
    });
    doc.y = y + 12;
  }

  /*
   * El número de página, al final y de una pasada: hasta aquí no se sabía
   * cuántas iban a ser. `bufferPages` mantiene las hojas abiertas para esto.
   *
   * Se estampa solo sobre las hojas de ESTE documento; los justificantes que
   * se pegan después en `montar()` no llevan nada encima, que taparía la
   * factura escaneada.
   */
  const rango = doc.bufferedPageRange();
  for (let i = 0; i < rango.count; i++) {
    doc.switchToPage(rango.start + i);
    doc
      .font("Helvetica")
      .fontSize(9)
      .fillColor("#ffffff")
      .text(`${i + 1} de ${rango.count}`, M, 38, {
        width: doc.page.width - M * 2,
        align: "right",
        lineBreak: false,
      });
  }
  doc.flushPages();

  doc.end();
  return { pdf: await listo, paginaTrasArqueo };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ── Montaje con los justificantes ──────────────────────────────────────────

/**
 * Lo mínimo que hace falta para incrustar un justificante detrás de una
 * portada. Lo cumplen los de la jornada y los tickets de una liquidación.
 */
export type Anexo = {
  ruta: string;
  mime: string;
  nombre: string;
  operacionNumero: string;
  /** Con qué otros tickets va en la hoja: «Dietas», «Peajes», «Cobros»… */
  grupo?: string;
  /** Lo que se escribe encima del ticket. Por defecto, el número de operación. */
  rotulo?: string;
  /** Lo que suma en la cabecera de su grupo. */
  importeCentimos?: number | null;
  /**
   * Qué importe es. Dos justificantes de la misma operación (el albarán y el
   * ticket del datáfono) llevan el mismo importe y suman una vez, no dos.
   */
  claveImporte?: string;
};

/**
 * Mete el PDF del cierre de Genes en el informe, entero, en `en` (la hoja
 * donde empieza el listado de operaciones, o al final si no hay arqueo).
 *
 * Sin PDF, en su sitio va una página que lo dice —solo con la jornada
 * cerrada: con ella abierta, Genes aún no ha cerrado—. Un PDF que no se puede
 * leer deja también su página de aviso: el informe sale siempre.
 */
export async function intercalarCierreErp(
  portada: Buffer,
  o: { sessionId: number; cerrada: boolean; en: number | null }
): Promise<Buffer> {
  const adjunto = await rutaCierreErp(o.sessionId);
  if (!adjunto && !o.cerrada) return portada;

  const final = await PDFLib.load(portada);
  const posicion = Math.min(o.en ?? final.getPageCount(), final.getPageCount());

  const aviso = async (titulo: string, mensaje: string) => {
    const fuente = await final.embedFont(StandardFonts.HelveticaBold);
    const normal = await final.embedFont(StandardFonts.Helvetica);
    const pagina = final.insertPage(posicion, [A4.ancho, A4.alto]);
    pagina.drawRectangle({ x: 0, y: A4.alto - 58, width: A4.ancho, height: 58, color: rgb(0.063, 0.102, 0.2) });
    pagina.drawText("Cierre de Genes", { x: 40, y: A4.alto - 36, size: 15, font: fuente, color: rgb(1, 1, 1) });
    pagina.drawText(escribible(titulo), { x: 40, y: A4.alto - 110, size: 14, font: fuente, color: rgb(0.06, 0.09, 0.16) });
    pagina.drawText(escribible(mensaje), { x: 40, y: A4.alto - 132, size: 10, font: normal, color: rgb(0.39, 0.45, 0.55) });
  };

  if (!adjunto) {
    await aviso(
      "Falta el cierre de Genes de este día",
      "Se adjunta desde el Histórico, en la columna «Cierre Genes»."
    );
    return Buffer.from(await final.save());
  }

  const contenido = await leerDocumento(adjunto.ruta);
  try {
    if (!contenido) throw new Error("no está en el almacenamiento");
    const genes = await PDFLib.load(contenido, { ignoreEncryption: true });
    const paginas = await final.copyPages(genes, genes.getPageIndices());
    paginas.forEach((p, i) => final.insertPage(posicion + i, p));
  } catch (e) {
    console.warn("Mobilink Cash: cierre de Genes no incrustable:", adjunto.nombre, e);
    await aviso(
      "El cierre de Genes no se ha podido incrustar",
      `${adjunto.nombre.slice(0, 70)}: ábrelo desde el Histórico.`
    );
  }
  return Buffer.from(await final.save());
}

/** A4, en puntos. */
const A4 = { ancho: 595.28, alto: 841.89 };
/** Márgenes de las hojas de tickets: 8 mm a los lados y abajo; la cabecera arriba. */
const MARGEN_TICKETS = 8 * PT_POR_MM;
const CABECERA_TICKETS = 14 * PT_POR_MM;
const ZONA_TICKETS: Zona = {
  ancho: A4.ancho - 2 * MARGEN_TICKETS,
  alto: A4.alto - CABECERA_TICKETS - MARGEN_TICKETS,
  separacion: 8,
  rotulo: 11,
};

/**
 * La Helvetica de los PDF solo sabe escribir Latin-1 (y el €): un nombre con
 * otra letra haría fallar el informe entero por un rótulo.
 */
const escribible = (t: string) => t.replace(/[^\x20-\x7E\u00A0-\u00FF€·–—…‘’“”]/g, "?");

type TicketSuelto = {
  anexo: Anexo;
  /** El orden del anexo, para sumar su importe una sola vez aunque tenga varias páginas. */
  anexoIndice: number;
  pagina: PDFPage;
  caja: PaginaDeTicket["caja"];
  tamano: PaginaDeTicket["tamano"];
};

/**
 * La portada y, detrás, los justificantes.
 *
 * Las facturas y todo lo que no es un ticket van primero, en su orden y
 * enteras, como siempre. Los tickets van **al final, juntos en hojas A4**,
 * agrupados (por concepto, por tipo de operación…) y en el orden en que
 * llegan: al 100 %, reduciendo hasta el 80 % si con eso sobra una hoja. Cada
 * uno con un rótulo encima, fuera del escaneo, y cada hoja con cabecera.
 * Diseño en `docs/PROMPT_tickets_en_a4.md`.
 */
export async function montar(
  portada: Buffer,
  documentos: readonly Anexo[],
  { titulo = "Justificantes" }: { titulo?: string } = {}
): Promise<Buffer> {
  const final = await PDFLib.load(portada);
  const tickets: TicketSuelto[] = [];

  for (const [anexoIndice, d] of documentos.entries()) {
    const contenido = await leerDocumento(d.ruta);
    if (!contenido) {
      await paginaDeAviso(final, d, "No se ha podido recuperar este justificante.");
      continue;
    }

    try {
      if (d.mime === "application/pdf") {
        const adjunto = await PDFLib.load(contenido, { ignoreEncryption: true });
        const deTicket = new Map(paginasDeTicket(contenido, adjunto, ZONA_TICKETS).map((t) => [t.indice, t]));
        const enteras = adjunto.getPageIndices().filter((i) => !deTicket.has(i));
        for (const p of await final.copyPages(adjunto, enteras)) final.addPage(p);
        for (const t of deTicket.values()) {
          tickets.push({ anexo: d, anexoIndice, pagina: adjunto.getPage(t.indice), caja: t.caja, tamano: t.tamano });
        }
      } else {
        const imagen =
          d.mime === "image/png"
            ? await final.embedPng(contenido)
            : await final.embedJpg(contenido);
        // A4 con margen, respetando la proporción de la imagen.
        const pagina = final.addPage([595.28, 841.89]);
        const max = { w: 595.28 - 60, h: 841.89 - 90 };
        const escala = Math.min(max.w / imagen.width, max.h / imagen.height, 1);
        pagina.drawImage(imagen, {
          x: (595.28 - imagen.width * escala) / 2,
          y: (841.89 - imagen.height * escala) / 2 - 10,
          width: imagen.width * escala,
          height: imagen.height * escala,
        });
      }
    } catch (e) {
      console.warn("Mobilink Cash: justificante no incrustable:", d.nombre, e);
      await paginaDeAviso(final, d, "Este justificante no se ha podido incrustar.");
    }
  }

  if (tickets.length > 0) await hojasDeTickets(final, tickets, titulo);
  return Buffer.from(await final.save());
}

/** Los tickets, agrupados, en hojas A4. */
async function hojasDeTickets(final: PDFLib, tickets: readonly TicketSuelto[], titulo: string): Promise<void> {
  const grupos = new Map<string, TicketSuelto[]>();
  for (const t of tickets) {
    const g = t.anexo.grupo?.trim() || "Tickets";
    grupos.set(g, [...(grupos.get(g) ?? []), t]);
  }
  const normal = await final.embedFont(StandardFonts.Helvetica);
  const negrita = await final.embedFont(StandardFonts.HelveticaBold);

  const planes = [...grupos].map(([grupo, suyos]) => ({
    grupo,
    suyos,
    reparto: repartir(suyos.map((t) => t.tamano), ZONA_TICKETS),
  }));
  const totalHojas = planes.reduce((a, p) => a + (p.reparto?.hojas.length ?? 0), 0);
  let hojaNumero = 0;

  for (const { grupo, suyos, reparto } of planes) {
    if (!reparto) continue; // No pasa: `paginasDeTicket` ya dejó fuera lo que no cabe ni al 80 %.

    // El total del grupo, si todos sus justificantes dicen su importe. Un PDF de varias páginas cuenta una vez.
    const importes = new Map(suyos.map((t) => [t.anexo.claveImporte ?? `anexo-${t.anexoIndice}`, t.anexo.importeCentimos]));
    const justificantes = new Set(suyos.map((t) => t.anexoIndice)).size;
    const conImporte = [...importes.values()].every((v) => typeof v === "number");
    const total = conImporte ? [...importes.values()].reduce<number>((a, v) => a + (v as number), 0) : null;
    const resumen =
      `${grupo}: ${justificantes} ${justificantes === 1 ? "ticket" : "tickets"}` +
      (total != null ? ` · ${eur(total)}` : "") +
      (reparto.escala < 1 ? ` · al ${Math.round(reparto.escala * 100)} %` : "");

    for (const hoja of reparto.hojas) {
      hojaNumero++;
      const pagina = final.addPage([A4.ancho, A4.alto]);
      pagina.drawRectangle({ x: 0, y: A4.alto - 34, width: A4.ancho, height: 34, color: rgb(0.063, 0.102, 0.2) });
      pagina.drawText("Mobilink Cash", { x: MARGEN_TICKETS, y: A4.alto - 22, size: 11, font: negrita, color: rgb(1, 1, 1) });
      const derecha = `tickets ${hojaNumero} de ${totalHojas}`;
      const anchoDerecha = normal.widthOfTextAtSize(derecha, 8);
      let cabecera = escribible(`${titulo} · ${resumen}`);
      const sitio = A4.ancho - 2 * MARGEN_TICKETS - 90 - anchoDerecha - 12;
      while (normal.widthOfTextAtSize(cabecera, 9) > sitio && cabecera.length > 4) cabecera = cabecera.slice(0, -2) + "…";
      pagina.drawText(cabecera, { x: MARGEN_TICKETS + 90, y: A4.alto - 22, size: 9, font: normal, color: rgb(0.85, 0.88, 0.92) });
      pagina.drawText(derecha, { x: A4.ancho - MARGEN_TICKETS - anchoDerecha, y: A4.alto - 22, size: 8, font: normal, color: rgb(0.85, 0.88, 0.92) });

      for (const c of hoja) {
        const t = suyos[c.indice]!;
        const x = MARGEN_TICKETS + c.x;
        const arriba = A4.alto - CABECERA_TICKETS - c.y;
        let rotulo = escribible(t.anexo.rotulo ?? t.anexo.operacionNumero);
        while (negrita.widthOfTextAtSize(rotulo, 7) > c.ancho && rotulo.length > 4) rotulo = rotulo.slice(0, -2) + "…";
        pagina.drawText(rotulo, { x, y: arriba - 8, size: 7, font: negrita, color: rgb(0.25, 0.28, 0.33) });

        const incrustada = await final.embedPage(t.pagina, t.caja);
        const abajo = arriba - ZONA_TICKETS.rotulo - c.alto;
        pagina.drawPage(incrustada, { x, y: abajo, width: c.ancho, height: c.alto });
        pagina.drawRectangle({ x, y: abajo, width: c.ancho, height: c.alto, borderColor: rgb(0.78, 0.8, 0.83), borderWidth: 0.6 });
      }
    }
  }
}

export async function paginaDeAviso(
  pdf: PDFLib,
  d: { operacionNumero: string; nombre: string },
  mensaje: string
): Promise<void> {
  const pagina = pdf.addPage([595.28, 841.89]);
  pagina.drawText(`Justificante de ${d.operacionNumero}`, { x: 50, y: 780, size: 14 });
  pagina.drawText(d.nombre.slice(0, 70), { x: 50, y: 758, size: 10 });
  pagina.drawText(mensaje, { x: 50, y: 730, size: 10 });
}

// ── Resguardo del ingreso bancario ─────────────────────────────────────────

/**
 * La hoja que va DENTRO de la bolsa, con el dinero.
 *
 * No es un informe de archivo: es el papel que se le da a quien coge el coche
 * y se planta en el banco. Por eso está pensado para leerse de pie y en dos
 * segundos —el importe en grande arriba, el desglose de billetes debajo— y por
 * eso lleva las dos casillas de firma del final: quién se lleva el dinero y
 * qué dijo el banco al recibirlo. Ese hueco entre «salió de la caja» y «está
 * en la cuenta» es donde se pierde el dinero, y hasta ahora no lo cubría nada.
 *
 * El desglose son los billetes del montón. Si el importe que se lleva no
 * coincide con ellos —se puede ingresar solo una parte— se dice en su línea en
 * vez de dejar que los números no cuadren y que quien lo lea se lo imagine.
 */
/**
 * Trae el logotipo del banco, venga de donde venga.
 *
 * Los que trae la aplicación son ficheros de `public/` y se leen del disco;
 * los que sube el usuario viven en Storage y se bajan. Ningún fallo se
 * propaga: sin logotipo el resguardo pone el nombre del banco y se imprime
 * igual, que es lo que importa.
 */
type Logotipo = { datos: Buffer; ancho: number; alto: number };

async function bajarLogotipo(url: string): Promise<Logotipo | null> {
  const datos = await leerLogotipo(url);
  if (!datos) return null;
  try {
    const { width, height } = await sharp(datos).metadata();
    if (!width || !height) return null;
    return { datos, ancho: width, alto: height };
  } catch {
    // No se ha podido leer como imagen: mejor el nombre que un PDF roto.
    return null;
  }
}

async function leerLogotipo(url: string): Promise<Buffer | null> {
  try {
    if (/^https?:/.test(url)) {
      const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
      return r.ok ? Buffer.from(await r.arrayBuffer()) : null;
    }
    if (url.startsWith("/")) {
      const fichero = path.join(process.cwd(), "public", url.replace(/^\/+/, ""));
      // Que una ruta con «..» no saque nada de fuera de public/.
      const raiz = path.join(process.cwd(), "public");
      if (!fichero.startsWith(raiz + path.sep)) return null;
      return fs.existsSync(fichero) ? fs.readFileSync(fichero) : null;
    }
  } catch {
    /* sin logotipo: manda el nombre */
  }
  return null;
}

export async function informeIngreso(empresaId: string, depositId: number): Promise<Buffer> {
  const datos = await composicionDeIngreso(empresaId, depositId);
  if (!datos) {
    throw new ErrorCaja("INGRESO_NO_ENCONTRADO", "El ingreso no existe.", 404);
  }
  const { ingreso, billetes, monedas } = datos;

  const { rows: cajas } = await pool.query(
    `SELECT centro, nombre, codigo FROM cash_registers WHERE id = $1`,
    [ingreso.registerId]
  );
  const caja = cajas[0] ?? { centro: "", nombre: "", codigo: "" };

  /*
   * Los comprobantes del banco, que van INCRUSTADOS detrás del resguardo.
   *
   * Y mandan sobre las firmas: el papel sellado del banco prueba el ingreso
   * mucho mejor que dos garabatos, así que cuando hay comprobante las casillas
   * de firma sobran y se quitan. Sin comprobante siguen saliendo, porque
   * entonces son lo único que cubre el trayecto hasta el banco.
   */
  const { rows: comprobantes } = await pool.query<{
    id: number;
    nombre: string;
    mime: string;
    ruta: string;
  }>(
    `SELECT id, nombre, mime, ruta FROM cash_operation_documents
      WHERE empresa_id = $1 AND deposit_id = $2 AND NOT anulado
      ORDER BY id`,
    [empresaId, depositId]
  );
  const hayComprobante = comprobantes.length > 0;

  /*
   * El logotipo del banco.
   *
   * Sale UNO solo, el primero que haya de estos tres: el subido a la cuenta,
   * el subido al banco y el que trae la aplicación en `public/bancos/`. Antes
   * salían dos porque la imagen que se había subido traía dentro las dos
   * versiones de la marca, la de fondo claro y la de fondo oscuro; quitando el
   * fichero subido vuelve a mandar el de la aplicación, que es una sola.
   *
   * Cualquier fallo al conseguirlo deja el nombre en su sitio: un resguardo
   * sin logotipo sirve, uno que no se genera no.
   */
  let logoBanco: Logotipo | null = null;
  if (ingreso.bankAccountId != null) {
    const { rows: logos } = await pool.query<{ logo_url: string | null; codigo: string | null }>(
      `SELECT COALESCE(c.logo_url, b.logo_url) AS logo_url, b.codigo AS codigo
         FROM cash_bank_accounts c
         LEFT JOIN cash_banks b ON b.id = c.bank_id
        WHERE c.id = $1`,
      [ingreso.bankAccountId]
    );
    const url = logos[0]?.logo_url ?? logoDeSemilla(logos[0]?.codigo);
    logoBanco = url ? await bajarLogotipo(url) : null;
  }

  const denominaciones = await cargarDenominaciones(pool, false);
  const etiqueta = new Map(denominaciones.map((d) => [d.valor, d.etiqueta]));
  const etiquetaDe = (v: number) => etiqueta.get(v) ?? `${formatearEuros(v)} €`;

  const doc = new PDFDocument({ margin: M, size: "A4" });
  const trozos: Buffer[] = [];
  doc.on("data", (c: Buffer) => trozos.push(c));
  const listo = new Promise<Buffer>((resolve) =>
    doc.on("end", () => resolve(Buffer.concat(trozos)))
  );
  const ancho = doc.page.width - M * 2;

  // ── Cabecera ── misma marca que el informe de cierre: se archivan juntos.
  doc.rect(0, 0, doc.page.width, 58).fill("#101a33");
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
    .text("Ingreso bancario", xCab, 16, { lineBreak: false });
  /*
   * La caja, en blanco y más grande: es el dato que identifica el papel cuando
   * hay varios encima de la mesa, y en gris pequeño se perdía contra el azul.
   * La fecha no se repite aquí —ya va en «Datos del ingreso»— para no quitarle
   * sitio a lo único que distingue un resguardo de otro de un vistazo.
   */
  doc
    .font("Helvetica-Bold")
    .fontSize(13)
    .fillColor("#ffffff")
    .text(`${caja.centro ? `${caja.centro} · ` : ""}${caja.nombre}`, xCab, 34, {
      lineBreak: false,
    });
  /*
   * Y el logotipo del banco a la derecha: de un vistazo se sabe a qué entidad
   * fue ese dinero, sin leer el IBAN. Si no hay logotipo subido se pone el
   * nombre, que cumple lo mismo aunque luzca menos.
   */
  if (logoBanco) {
    try {
      /*
       * Lo más grande que cabe en la banda sin deformarlo: se calcula con el
       * tamaño real de la imagen, se pega al margen derecho y se centra en el
       * alto. Un logotipo cuadrado y uno alargado quedan así los dos bien, sin
       * dejar el hueco a medias como hacía la caja fija de antes.
       */
      const ALTO = 38;
      const ANCHO = 210;
      const escala = Math.min(ANCHO / logoBanco.ancho, ALTO / logoBanco.alto);
      const ancho = logoBanco.ancho * escala;
      const alto = logoBanco.alto * escala;
      doc.image(logoBanco.datos, doc.page.width - M_LOGO - ancho, (58 - alto) / 2, {
        width: ancho,
        height: alto,
      });
    } catch {
      /* logotipo ilegible: manda el nombre */
    }
  } else if (ingreso.banco) {
    doc
      .font("Helvetica-Bold")
      .fontSize(12)
      .fillColor("#ffffff")
      .text(ingreso.banco, doc.page.width - M_LOGO - 200, 22, {
        width: 200,
        align: "right",
        lineBreak: false,
      });
  }
  doc.fillColor(TINTA).font("Helvetica").fontSize(10);
  doc.x = M;
  doc.y = 78;

  // Mismo título de banda que el informe de cierre: los dos papeles salen de
  // la misma impresora y se archivan juntos, así que visten igual.
  const titulo = (texto: string) => {
    doc.moveDown(0.6);
    const y = doc.y;
    doc.rect(M, y, ancho, 18).fill("#eef2f7");
    doc.rect(M, y, 3, 18).fill("#101a33");
    doc
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor(TINTA)
      .text(texto.toUpperCase(), M + 10, y + 5, { width: ancho - 20, lineBreak: false });
    doc.y = y + 24;
    doc.font("Helvetica").fontSize(10).fillColor(TINTA);
  };

  const fila = (izq: string, der: string, destacado = false) => {
    const y = doc.y;
    doc
      .font(destacado ? "Helvetica-Bold" : "Helvetica")
      .fillColor(destacado ? TINTA : GRIS)
      .text(izq, M, y, { width: ancho * 0.62, lineBreak: false });
    doc
      .font("Helvetica-Bold")
      .fillColor(TINTA)
      .text(der, M + ancho * 0.62, y, { width: ancho * 0.38, align: "right", lineBreak: false });
    doc.y = y + 14;
  };

  /*
   * El número y el importe, en un recuadro y en grande. Es lo que se dicta por
   * teléfono y lo que se compara contra el extracto: si hay que buscarlo entre
   * el texto, se busca mal.
   */
  const alto = 62;
  doc.roundedRect(M, doc.y, ancho, alto, 6).fillAndStroke("#f1f5f9", "#cbd5e1");
  const yCaja = doc.y;
  doc
    .fillColor(GRIS)
    .font("Helvetica-Bold")
    .fontSize(8)
    .text("NÚMERO DE INGRESO", M + 14, yCaja + 12, { lineBreak: false });
  doc
    .fillColor(TINTA)
    .font("Helvetica-Bold")
    .fontSize(18)
    .text(ingreso.numero, M + 14, yCaja + 26, { lineBreak: false });
  doc
    .fillColor(GRIS)
    .font("Helvetica-Bold")
    .fontSize(8)
    .text("IMPORTE A INGRESAR", M + ancho / 2, yCaja + 12, {
      width: ancho / 2 - 14,
      align: "right",
      lineBreak: false,
    });
  doc
    .fillColor(TINTA)
    .font("Helvetica-Bold")
    .fontSize(18)
    .text(eur(ingreso.importeCentimos), M + ancho / 2, yCaja + 26, {
      width: ancho / 2 - 14,
      align: "right",
      lineBreak: false,
    });
  doc.y = yCaja + alto + 6;
  doc.font("Helvetica").fontSize(10);

  if (ingreso.estado === "ANULADO") {
    doc
      .font("Helvetica-Bold")
      .fontSize(12)
      .fillColor("#b91c1c")
      .text("INGRESO ANULADO — este resguardo no vale", M, doc.y, { width: ancho });
    doc.moveDown(0.4);
    if (ingreso.anuladoMotivo) {
      doc.font("Helvetica").fontSize(9).fillColor(GRIS).text(ingreso.anuladoMotivo, { width: ancho });
    }
    doc.fillColor(TINTA).font("Helvetica").fontSize(10);
  }

  // ── Los billetes que van dentro ──
  const totalBilletes = billetes.reduce((a, l) => a + l.valor * l.cantidad, 0);
  const totalMonedas = monedas.reduce((a, l) => a + l.valor * l.cantidad, 0);

  titulo("Billetes que van al banco");
  if (billetes.length === 0) {
    doc.fillColor(GRIS).text("Sin desglose registrado.", M, doc.y, { width: ancho });
    doc.moveDown(0.4);
  } else {
    const cols = [
      { t: "Denominación", x: M, w: ancho * 0.4, derecha: false },
      { t: "Cantidad", x: M + ancho * 0.4, w: ancho * 0.25, derecha: true },
      { t: "Importe", x: M + ancho * 0.65, w: ancho * 0.35, derecha: true },
    ];
    const linea = (celdas: string[], negrita = false) => {
      const y = doc.y;
      doc.font(negrita ? "Helvetica-Bold" : "Helvetica").fontSize(10).fillColor(TINTA);
      celdas.forEach((c, i) =>
        doc.text(c, cols[i].x, y, {
          width: cols[i].w,
          align: cols[i].derecha ? "right" : "left",
          lineBreak: false,
        })
      );
      doc.y = y + 14;
    };

    const yc = doc.y;
    doc.font("Helvetica-Bold").fontSize(8).fillColor(GRIS);
    for (const c of cols) {
      doc.text(c.t.toUpperCase(), c.x, yc, {
        width: c.w,
        align: c.derecha ? "right" : "left",
        lineBreak: false,
      });
    }
    doc.y = yc + 12;

    for (const l of billetes) {
      linea([etiquetaDe(l.valor), `${l.cantidad}`, eur(l.valor * l.cantidad)]);
    }
    doc.moveDown(0.2);
    linea(["Total en billetes", "", eur(totalBilletes)], true);

    /*
     * Si lo que se lleva no son todos los billetes del montón, la diferencia
     * va escrita. Sin esta línea, el que cuenta la bolsa en el banco encuentra
     * un importe que no coincide con el desglose y no sabe si falta dinero o
     * si es que se ingresa a propósito solo una parte.
     */
    if (ingreso.importeCentimos !== totalBilletes) {
      const resto = totalBilletes - ingreso.importeCentimos;
      fila(
        resto > 0 ? "Se queda en la caja, no va al banco" : "Se ingresa además, en efectivo de caja",
        eur(Math.abs(resto)),
        true
      );
    }
  }

  if (monedas.length > 0) {
    titulo("Monedas que NO van al banco");
    doc
      .fillColor(GRIS)
      .fontSize(9)
      .text(
        "El banco solo admite billetes. Estas monedas siguen pendientes de ingresar: entran en el ingreso siguiente o se cambian antes por billetes.",
        M,
        doc.y,
        { width: ancho }
      );
    doc.moveDown(0.4);
    doc.fontSize(10);
    for (const l of monedas) {
      fila(`${etiquetaDe(l.valor)} × ${l.cantidad}`, eur(l.valor * l.cantidad));
    }
    fila("Total en monedas", eur(totalMonedas), true);
  }

  // ── De dónde sale ──
  titulo("Cierres que componen el ingreso");
  for (const c of ingreso.cierres) {
    fila(`Cierre del ${c.fecha}`, eur(c.importeCentimos));
  }
  fila("Pendiente de ingresos anteriores", eur(ingreso.remanenteAnteriorCentimos));
  /*
   * Lo que volvió al cajón a reponer su fondo sale en el papel, en negativo.
   * Sin esta línea el resguardo no cuadra: quien lo lea sumará los cierres y
   * el remanente y le sobrará justo esa cantidad, sin nada que la explique.
   */
  if (ingreso.repuestoCentimos > 0) {
    fila("Repuesto al cajón (fondo de caja)", `-${eur(ingreso.repuestoCentimos)}`);
  }
  fila(
    "Total pendiente de ingresar",
    eur(
      ingreso.remanenteAnteriorCentimos +
        ingreso.totalCierresCentimos -
        ingreso.repuestoCentimos
    ),
    true
  );
  fila("Se ingresa", eur(ingreso.importeCentimos), true);
  fila("Sigue pendiente de ingresar", eur(ingreso.remanenteNuevoCentimos), true);

  /*
   * A qué cuenta va, en el papel que se lleva al banco. Es media razón de ser
   * del resguardo: con dos bancos abiertos, quien hace el viaje tiene que
   * saber en cuál ingresar, y quien concilia después, contra qué extracto.
   */
  {
    titulo("Datos del ingreso");
    /*
     * El banco y la cuenta salen SIEMPRE, incluso vacíos. Si no se sabe a
     * dónde fue el dinero, eso es justo lo que hay que ver en el papel: un
     * hueco en blanco se rellena, un dato que no aparece no se echa en falta.
     */
    fila("Banco", ingreso.banco || "— sin especificar —", true);
    fila("Cuenta", ingreso.iban ? formatearIban(ingreso.iban) : "— sin especificar —", true);
    if (ingreso.fechaIngreso) fila("Fecha del ingreso", ingreso.fechaIngreso);
    if (ingreso.referencia) fila("Referencia bancaria", ingreso.referencia);
    if (ingreso.observaciones) {
      doc.fillColor(GRIS).fontSize(9).text(ingreso.observaciones, M, doc.y, { width: ancho });
      doc.fontSize(10);
    }
  }

  /*
   * Las dos firmas, SOLO si no hay comprobante del banco.
   *
   * Cuando el resguardo sellado viene detrás incrustado, las casillas sobran:
   * el papel del banco prueba el ingreso mejor que dos garabatos, y dejarlas
   * en blanco al lado de la prueba buena solo invita a preguntarse si falta
   * algo. Sin comprobante siguen saliendo, porque entonces son lo único que
   * cubre el trayecto de la tienda al banco.
   */
  if (!hayComprobante) {
    const yFirmas = doc.page.height - M - 96;
    doc.y = Math.max(doc.y + 20, yFirmas);
    titulo("Firmas");
    const yF = doc.y + 4;
    const anchoF = (ancho - 20) / 2;
    for (const [i, texto] of [
      "Recibe el dinero y lo lleva al banco",
      "Conforme del banco / nº de resguardo",
    ].entries()) {
      const x = M + i * (anchoF + 20);
      doc.roundedRect(x, yF, anchoF, 60, 4).strokeColor("#cbd5e1").stroke();
      doc
        .font("Helvetica")
        .fontSize(8)
        .fillColor(GRIS)
        .text(texto, x + 8, yF + 6, { width: anchoF - 16, lineBreak: false });
      doc
        .moveTo(x + 8, yF + 46)
        .lineTo(x + anchoF - 8, yF + 46)
        .strokeColor("#cbd5e1")
        .stroke();
      doc
        .fontSize(7)
        .fillColor(GRIS)
        .text("Nombre y firma", x + 8, yF + 49, { width: anchoF - 16, lineBreak: false });
    }
  } else {
    // Y se dice cuántos vienen detrás, para que se note si falta alguno.
    titulo("Comprobante del banco");
    doc
      .font("Helvetica")
      .fontSize(9)
      .fillColor(GRIS)
      .text(
        comprobantes.length === 1
          ? "El comprobante sellado por el banco va en la página siguiente."
          : `Los ${comprobantes.length} comprobantes del banco van en las páginas siguientes.`,
        M,
        doc.y,
        { width: ancho }
      );
    doc.fillColor(TINTA).fontSize(10);
  }

  doc.end();

  /*
   * Y el comprobante sellado detrás, incrustado. Se reutiliza el mismo montaje
   * que el informe de cierre: un escaneo ilegible o que ya no está en el
   * almacenamiento no tumba el resguardo, sale una página diciéndolo.
   */
  const portada = await listo;
  if (comprobantes.length === 0) return portada;
  return montar(
    portada,
    comprobantes.map((c) => ({
      ...c,
      operacionNumero: ingreso.numero,
      // El montaje pinta estos dos en la página de aviso si algo falla.
      operacionTipo: "Ingreso bancario",
      operationId: null,
      sessionId: null,
      depositId,
      tamanoBytes: 0,
      anulado: false,
      anuladoMotivo: null,
      subidoAtMs: 0,
      url: null,
      // Si el banco da un ticket pequeño, va en hoja de tickets con los demás.
      grupo: "Comprobantes del banco",
      rotulo: `Ingreso ${ingreso.numero}`,
    })),
    { titulo: `Ingreso ${ingreso.numero}` }
  );
}
