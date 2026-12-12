/**
 * Geometría del plano SVG del vehículo (vista superior, delante a la
 * izquierda). Pura, sin React: la usa `components/otf/VehiculoSvg.tsx` y se
 * prueba en vehiculoSvg.test.ts.
 *
 * Se dibuja a partir de las posiciones reales de TyreControl (eje, lado,
 * interior/exterior), no de una imagen: sirve para cualquier configuración
 * (2 ejes, 3 ejes, gemelas, remolques…).
 *
 * Mirando desde arriba con el morro a la izquierda, el lado IZQUIERDO del
 * vehículo queda ABAJO en la pantalla y el derecho arriba.
 */

export type PosicionGeo = {
  codigo: string; eje: number | null; lado: string | null; interiorExterior: string | null;
};

export type RuedaGeo = {
  codigo: string; eje: number | null; lado: "izq" | "der"; ie: "int" | "ext" | null;
  x: number; y: number; w: number; h: number;
};

export type EjeGeo = { eje: number; x: number; gemelas: boolean };

export type GeometriaVehiculo = {
  ancho: number; alto: number;
  /** Con cabina (tractora, rígido, furgoneta…) o sin ella (remolque). */
  cabina: boolean;
  cabinaX: number; cabinaW: number;
  chasisX: number; chasisW: number;
  /** Mitad superior e inferior del chasis (y de los largueros). */
  chasisY1: number; chasisY2: number;
  ejes: EjeGeo[];
  ruedas: RuedaGeo[];
};

const ALTO = 200;
const CENTRO = ALTO / 2;
const RUEDA_W = 38;
const RUEDA_H = 18;
const SEP_GEMELA = 3;
const MEDIO_CHASIS = 22;

export function esRemolque(tipo: string | null | undefined): boolean {
  return /remolque|semi|trailer|dolly|plataforma/i.test(tipo ?? "");
}

function lado(p: PosicionGeo): "izq" | "der" {
  if (p.lado) return /^d/i.test(p.lado) ? "der" : "izq";
  return /DER/i.test(p.codigo) ? "der" : "izq";
}

function ie(p: PosicionGeo): "int" | "ext" | null {
  const v = `${p.interiorExterior ?? ""}`;
  if (/^int/i.test(v) || (!v && /_INT\b|INT$/i.test(p.codigo))) return "int";
  if (/^ext/i.test(v) || (!v && /_EXT\b|EXT$/i.test(p.codigo))) return "ext";
  return null;
}

/**
 * Dónde va cada eje. Con cabina, el primero (direccional) va bajo ella y hay
 * un hueco largo hasta el siguiente; los de detrás van juntos (tándem). Sin
 * cabina, todos atrás, juntos, con el pivote delante.
 */
function posicionesEjes(n: number, cabina: boolean): { xs: number[]; ancho: number } {
  if (n === 0) return { xs: [], ancho: cabina ? 320 : 300 };
  const xs: number[] = [];
  if (cabina) {
    xs.push(78);
    let x = 78 + (n === 2 ? 180 : 170);
    for (let i = 1; i < n; i++) { xs.push(x); x += 56; }
    return { xs, ancho: xs[xs.length - 1] + 70 };
  }
  let x = 260;
  for (let i = 0; i < n; i++) { xs.push(x); x += 56; }
  return { xs, ancho: xs[xs.length - 1] + 70 };
}

export function geometriaVehiculo(posiciones: PosicionGeo[], tipo?: string | null): GeometriaVehiculo {
  const cabina = !esRemolque(tipo);
  const numEjes = [...new Set(posiciones.map((p) => p.eje).filter((e): e is number => e != null))].sort((a, b) => a - b);
  const { xs, ancho } = posicionesEjes(numEjes.length, cabina);
  const ejes: EjeGeo[] = numEjes.map((eje, i) => ({
    eje, x: xs[i],
    gemelas: posiciones.some((p) => p.eje === eje && ie(p) != null),
  }));
  const xDeEje = new Map(ejes.map((e) => [e.eje, e.x]));

  const ruedas: RuedaGeo[] = [];
  const sueltas = posiciones.filter((p) => p.eje == null || !xDeEje.has(p.eje));
  // Repuesto u otra posición sin eje: en columna, al final del chasis.
  const anchoTotal = sueltas.length ? ancho + 50 : ancho;
  sueltas.forEach((p, k) => {
    const y = CENTRO - RUEDA_H / 2 + (k - (sueltas.length - 1) / 2) * (RUEDA_H + 4);
    ruedas.push({ codigo: p.codigo, eje: p.eje, lado: lado(p), ie: ie(p), x: anchoTotal - 58, y, w: RUEDA_W, h: RUEDA_H });
  });
  const hayGemelas = ejes.some((e) => e.gemelas);
  for (const p of posiciones) {
    if (p.eje == null || !xDeEje.has(p.eje)) continue;
    const l = lado(p);
    const i = ie(p);
    const cx = xDeEje.get(p.eje)!;
    // Distancia del centro del vehículo al borde interior de la rueda.
    const dentro = MEDIO_CHASIS + 14;
    // Las sencillas, alineadas con el centro de las gemelas si las hay.
    const paso = i === "ext" ? RUEDA_H + SEP_GEMELA : i == null && hayGemelas ? (RUEDA_H + SEP_GEMELA) / 2 : 0;
    const off = dentro + paso;
    // IZQ abajo, DER arriba.
    const y = l === "izq" ? CENTRO + off : CENTRO - off - RUEDA_H;
    ruedas.push({ codigo: p.codigo, eje: p.eje, lado: l, ie: i, x: cx - RUEDA_W / 2, y, w: RUEDA_W, h: RUEDA_H });
  }

  return {
    ancho: anchoTotal, alto: ALTO, cabina,
    cabinaX: 8, cabinaW: cabina ? 112 : 0,
    chasisX: cabina ? 96 : 24, chasisW: anchoTotal - (cabina ? 96 : 24) - 16,
    chasisY1: CENTRO - MEDIO_CHASIS, chasisY2: CENTRO + MEDIO_CHASIS,
    ejes, ruedas,
  };
}

/** «E1 IZQ», «E2 DER EXT»… */
export function etiquetaRueda(r: Pick<RuedaGeo, "codigo" | "eje" | "lado" | "ie">): string {
  if (r.eje == null) return r.codigo.replace(/_/g, " ");
  return `E${r.eje} ${r.lado === "der" ? "DER" : "IZQ"}${r.ie ? ` ${r.ie.toUpperCase()}` : ""}`;
}

/** «Eje 1 · Izquierda», «Eje 2 · Derecha exterior». */
export function textoPosicion(r: Pick<RuedaGeo, "codigo" | "eje" | "lado" | "ie">): string {
  if (r.eje == null) return r.codigo.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());
  const ladoTxt = r.lado === "der" ? "Derecha" : "Izquierda";
  return `Eje ${r.eje} · ${ladoTxt}${r.ie ? (r.ie === "int" ? " interior" : " exterior") : ""}`;
}
