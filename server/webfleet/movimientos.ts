/**
 * Los movimientos de una furgoneta en un periodo, a partir de los viajes de
 * Webfleet, para el informe de seguimiento.
 *
 * Cada fila es un movimiento: lugar y hora de SALIDA, tiempo de VIAJE (y km),
 * lugar y hora de LLEGADA y tiempo PARADO allí hasta la salida siguiente.
 *
 * Webfleet parte un viaje cada vez que se apaga el contacto, aunque sea un
 * minuto (repostar, abrir una barrera). Si se pintara tal cual, un trayecto de
 * Reus a Valls saldría en tres filas con «parado 1 min» entre ellas. Por eso
 * los viajes separados por menos de `minParadaSec` se juntan en un solo
 * movimiento, y se dice cuántas paradas cortas lleva dentro.
 */

export type ViajeWebfleet = {
  start_time: string;
  end_time: string;
  start_latitude: number;
  start_longitude: number;
  end_latitude: number;
  end_longitude: number;
  start_postext?: string;
  end_postext?: string;
  distance: number;
  duration: number;
  max_speed?: number;
};

export type Movimiento = {
  n: number;
  salidaMs: number;
  salidaLugar: string;
  salidaLat: number;
  salidaLng: number;
  llegadaMs: number;
  llegadaLugar: string;
  llegadaLat: number;
  llegadaLng: number;
  /** Desde que sale hasta que llega, en reloj (incluye las paradas cortas). */
  viajeSec: number;
  /** Lo que Webfleet cuenta como en marcha. */
  conduccionSec: number;
  km: number;
  paradasCortas: number;
  velMaxKmh: number | null;
  /** Parado en la llegada hasta el movimiento siguiente; null si es el último del periodo. */
  paradoSec: number | null;
};

export type LugarConocido = { nombre: string; lat: number; lng: number };

const ms = (iso: string) => new Date(iso).getTime();
const coord = (v: number) => Number(v) / 1_000_000;

export function distanciaM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = 6_371_000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(a));
}

/** El lugar conocido más cercano a menos de `radioM` (taller, cliente, base…), o null. */
export function lugarConocido(lat: number, lng: number, lugares: LugarConocido[], radioM = 200): string | null {
  let mejor: { nombre: string; d: number } | null = null;
  for (const l of lugares) {
    const d = distanciaM(lat, lng, l.lat, l.lng);
    if (d <= radioM && (!mejor || d < mejor.d)) mejor = { nombre: l.nombre, d };
  }
  return mejor?.nombre ?? null;
}

/** Webfleet da «Calle del Coure, 43006 Tarragona, ES»: el país sobra. */
function limpiarDireccion(t: string | undefined): string {
  return String(t ?? "").replace(/,\s*ES$/i, "").trim();
}

export function movimientosDeViajes(
  viajes: ViajeWebfleet[],
  opts: { minParadaSec?: number; lugares?: LugarConocido[] } = {}
): Movimiento[] {
  const minParada = opts.minParadaSec ?? 180;
  const lugares = opts.lugares ?? [];
  const orden = viajes
    .filter((v) => Number.isFinite(ms(v.start_time)) && Number.isFinite(ms(v.end_time)))
    .sort((a, b) => ms(a.start_time) - ms(b.start_time));

  // Grupos de viajes seguidos sin una parada de verdad entre ellos.
  const grupos: ViajeWebfleet[][] = [];
  for (const v of orden) {
    const ultimo = grupos[grupos.length - 1];
    const anterior = ultimo?.[ultimo.length - 1];
    if (anterior && (ms(v.start_time) - ms(anterior.end_time)) / 1000 < minParada) ultimo.push(v);
    else grupos.push([v]);
  }

  const nombre = (lat: number, lng: number, texto?: string) =>
    lugarConocido(lat, lng, lugares) ?? (limpiarDireccion(texto) || `${lat.toFixed(5)}, ${lng.toFixed(5)}`);

  return grupos.map((g, i) => {
    const a = g[0];
    const z = g[g.length - 1];
    const salidaLat = coord(a.start_latitude);
    const salidaLng = coord(a.start_longitude);
    const llegadaLat = coord(z.end_latitude);
    const llegadaLng = coord(z.end_longitude);
    const siguiente = grupos[i + 1]?.[0];
    const velocidades = g.map((v) => Number(v.max_speed)).filter((x) => Number.isFinite(x) && x > 0);
    return {
      n: i + 1,
      salidaMs: ms(a.start_time),
      salidaLugar: nombre(salidaLat, salidaLng, a.start_postext),
      salidaLat,
      salidaLng,
      llegadaMs: ms(z.end_time),
      llegadaLugar: nombre(llegadaLat, llegadaLng, z.end_postext),
      llegadaLat,
      llegadaLng,
      viajeSec: Math.max(0, Math.round((ms(z.end_time) - ms(a.start_time)) / 1000)),
      conduccionSec: g.reduce((s, v) => s + (Number(v.duration) || 0), 0),
      km: g.reduce((s, v) => s + (Number(v.distance) || 0), 0) / 1000,
      paradasCortas: g.length - 1,
      velMaxKmh: velocidades.length ? Math.max(...velocidades) : null,
      paradoSec: siguiente ? Math.max(0, Math.round((ms(siguiente.start_time) - ms(z.end_time)) / 1000)) : null,
    };
  });
}

export function duracion(sec: number): string {
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

export function horaEs(msHora: number): string {
  return new Date(msHora).toLocaleTimeString("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit" });
}

/**
 * La tabla «Movimientos» en el PDF: # · Salida · Viaje · Llegada · Parado.
 * Salta de página cuando hace falta y repite la cabecera.
 */
export function dibujarMovimientos(doc: PDFKit.PDFDocument, movs: Movimiento[]): void {
  const x0 = doc.page.margins.left;
  const ancho = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const cols = [
    { t: "#", w: 18 },
    { t: "Salida", w: 0 },
    { t: "Viaje", w: 74 },
    { t: "Llegada", w: 0 },
    { t: "Parado", w: 66 },
  ];
  const libre = (ancho - cols.reduce((s, c) => s + c.w, 0)) / 2;
  cols[1].w = libre;
  cols[3].w = libre;
  const pad = 4;
  const fondo = () => doc.page.height - doc.page.margins.bottom;

  const cabecera = () => {
    const y = doc.y;
    doc.rect(x0, y, ancho, 16).fill("#0f1b33");
    let x = x0;
    doc.fontSize(8.5).font("Helvetica-Bold").fillColor("#ffffff");
    for (const c of cols) {
      doc.text(c.t, x + pad, y + 4, { width: c.w - pad * 2, lineBreak: false });
      x += c.w;
    }
    doc.fillColor("#000000");
    doc.y = y + 16;
  };

  if (movs.length === 0) {
    doc.fontSize(10).font("Helvetica").fillColor("#000000").text("Sin movimientos en el periodo.", x0, doc.y);
    return;
  }

  if (doc.y + 16 + 30 > fondo()) doc.addPage();
  cabecera();

  movs.forEach((m, i) => {
    const celdas: { negrita: string; texto: string; color?: string }[] = [
      { negrita: String(m.n), texto: "" },
      { negrita: horaEs(m.salidaMs), texto: m.salidaLugar },
      {
        negrita: duracion(m.viajeSec),
        texto: `${m.km.toFixed(1)} km` + (m.paradasCortas ? `\n${m.paradasCortas} parada${m.paradasCortas > 1 ? "s" : ""} corta${m.paradasCortas > 1 ? "s" : ""}` : ""),
      },
      { negrita: horaEs(m.llegadaMs), texto: m.llegadaLugar },
      m.paradoSec == null
        ? { negrita: "—", texto: "fin del periodo", color: "#64748b" }
        : { negrita: duracion(m.paradoSec), texto: `hasta ${horaEs(m.llegadaMs + m.paradoSec * 1000)}` },
    ];
    // Alto de la fila: la celda más alta.
    const alto =
      Math.max(
        ...celdas.map((c, k) => {
          doc.fontSize(8.5).font("Helvetica-Bold");
          const h1 = doc.heightOfString(c.negrita, { width: cols[k].w - pad * 2 });
          doc.fontSize(8).font("Helvetica");
          const h2 = c.texto ? doc.heightOfString(c.texto, { width: cols[k].w - pad * 2 }) : 0;
          return h1 + h2 + 1;
        })
      ) +
      pad * 2;

    if (doc.y + alto > fondo()) {
      // Sin fijar la y: la cabecera de la página (si la hay) ya la deja
      // debajo de ella. Ponerla en el margen superior escribía encima.
      doc.addPage();
      cabecera();
    }
    const y = doc.y;
    if (i % 2 === 1) doc.rect(x0, y, ancho, alto).fill("#f1f5f9");
    let x = x0;
    celdas.forEach((c, k) => {
      doc.fontSize(8.5).font("Helvetica-Bold").fillColor(c.color ?? "#000000");
      doc.text(c.negrita, x + pad, y + pad, { width: cols[k].w - pad * 2 });
      if (c.texto) {
        doc.fontSize(8).font("Helvetica").fillColor(c.color ?? "#334155");
        doc.text(c.texto, x + pad, doc.y + 1, { width: cols[k].w - pad * 2 });
      }
      x += cols[k].w;
    });
    doc.moveTo(x0, y + alto).lineTo(x0 + ancho, y + alto).lineWidth(0.3).strokeColor("#cbd5e1").stroke();
    doc.fillColor("#000000");
    doc.x = x0;
    doc.y = y + alto;
  });
}

/**
 * Un día de Webfleet son miles de puntos. Para el mapa sobran: se queda uno de
 * cada N, siempre con el primero y el último, hasta `max` como mucho.
 */
export function adelgazarTrack<T>(puntos: T[], max: number): T[] {
  if (puntos.length <= max) return puntos;
  const paso = Math.ceil(puntos.length / (max - 1));
  const out: T[] = [];
  for (let i = 0; i < puntos.length - 1; i += paso) out.push(puntos[i]);
  out.push(puntos[puntos.length - 1]);
  return out;
}
