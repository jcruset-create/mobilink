import PDFDocument from "pdfkit";
import { describe, expect, it } from "vitest";

import { dibujarMovimientos, duracion, lugarConocido, movimientosDeViajes, type ViajeWebfleet } from "./movimientos.ts";

// Un día como el de la 011 el 10/12: vueltas por el polígono de la base, un
// viaje a Reus con una parada corta por el camino y vuelta.
const E6 = 1_000_000;
function viaje(desde: string, hasta: string, de: [number, number, string], a: [number, number, string], km: number, durMin: number, max = 80): ViajeWebfleet {
  return {
    start_time: `2026-12-10T${desde}:00+01:00`,
    end_time: `2026-12-10T${hasta}:00+01:00`,
    start_latitude: de[0] * E6, start_longitude: de[1] * E6, start_postext: de[2],
    end_latitude: a[0] * E6, end_longitude: a[1] * E6, end_postext: a[2],
    distance: km * 1000, duration: durMin * 60, max_speed: max,
  };
}
const BASE: [number, number, string] = [41.1425, 1.2290, "Calle del Coure, 43006 Tarragona, ES"];
const FERRO: [number, number, string] = [41.1440, 1.2330, "Calle del Ferro, 43006 Tarragona, ES"];
const GASOLINERA: [number, number, string] = [41.1500, 1.1700, "Autovía T-11, 43204 Reus, ES"];
const REUS: [number, number, string] = [41.1294, 1.1853, "Avinguda de Riudoms, 43204 Reus, ES"];
const DIA = [
  viaje("08:32", "08:46", [41.10, 1.20, "Carrer Major, 43003 Tarragona, ES"], BASE, 9.2, 14),
  viaje("09:41", "09:44", BASE, FERRO, 0.6, 3, 30),
  viaje("09:53", "09:56", FERRO, BASE, 0.6, 3, 30),
  // A Reus con una parada de 1 min en la gasolinera: es UN movimiento.
  viaje("10:30", "10:42", BASE, GASOLINERA, 7.5, 12, 95),
  viaje("10:43", "10:49", GASOLINERA, REUS, 2.1, 6, 60),
  viaje("12:10", "12:32", REUS, BASE, 10.0, 22, 100),
];

describe("movimientos de la furgoneta: salida, viaje, llegada y tiempo parado", () => {
  const lugares = [{ nombre: "Parking Inflamables Riu Clar", lat: 41.142102, lng: 1.229619 }];
  const movs = movimientosDeViajes(DIA, { minParadaSec: 180, lugares });

  it("junta los viajes separados por menos de 3 min y cuenta la parada corta", () => {
    expect(movs).toHaveLength(5);
    const aReus = movs[3];
    expect(aReus.paradasCortas).toBe(1);
    expect(aReus.km).toBeCloseTo(9.6, 5);
    expect(duracion(aReus.viajeSec)).toBe("19 min"); // 10:30 → 10:49, en reloj
    expect(aReus.conduccionSec).toBe(18 * 60);
    expect(aReus.velMaxKmh).toBe(95);
    expect(aReus.llegadaLugar).toBe("Avinguda de Riudoms, 43204 Reus");
  });

  it("el tiempo parado es hasta la salida siguiente; el último, hasta el fin del periodo", () => {
    expect(movs.map((m) => m.paradoSec == null ? null : m.paradoSec / 60)).toEqual([55, 9, 34, 81, null]);
  });

  it("nombra la salida y la llegada con el lugar conocido más cercano (a menos de 200 m)", () => {
    expect(movs[0].llegadaLugar).toBe("Parking Inflamables Riu Clar");
    expect(movs[1].salidaLugar).toBe("Parking Inflamables Riu Clar");
    expect(movs[1].llegadaLugar).toBe("Calle del Ferro, 43006 Tarragona"); // a más de 200 m
    expect(lugarConocido(41.2, 1.2, lugares)).toBeNull();
  });

  it("sin viajes, sin movimientos; y los viajes desordenados se ordenan", () => {
    expect(movimientosDeViajes([])).toEqual([]);
    const al = movimientosDeViajes([...DIA].reverse());
    expect(al.map((m) => m.n)).toEqual([1, 2, 3, 4, 5]);
    expect(al[0].salidaMs).toBeLessThan(al[4].salidaMs);
  });

  it("la tabla del PDF sale entera aunque ocupe varias páginas", async () => {
    // 60 movimientos: no caben en una página.
    const muchos = Array.from({ length: 60 }, (_, k) => {
      const h = (x: number) => `${String(6 + Math.floor(x / 4)).padStart(2, "0")}:${String((x % 4) * 15).padStart(2, "0")}`;
      return viaje(h(k), h(k).replace(/:(\d\d)$/, (_m, mm) => `:${String(Number(mm) + 5).padStart(2, "0")}`), BASE, FERRO, 1, 5);
    });
    const ms = movimientosDeViajes(muchos);
    const doc = new PDFDocument({ margin: 40, size: "A4" });
    const trozos: Buffer[] = [];
    doc.on("data", (c) => trozos.push(c));
    const fin = new Promise<Buffer>((ok) => doc.on("end", () => ok(Buffer.concat(trozos))));
    dibujarMovimientos(doc, ms);
    doc.end();
    const pdf = await fin;
    const { PDFParse } = await import("pdf-parse");
    const r = await new PDFParse({ data: pdf }).getText();
    expect(r.total).toBeGreaterThan(1);
    expect(r.text).toContain("Salida");
    // La cabecera se repite en cada página, y están todas las filas.
    expect(r.text.match(/Parado/g)?.length).toBe(r.total);
    expect(r.text).toContain("60");
    expect(r.text).toContain("fin del periodo");
  });
});

describe("adelgazarTrack", () => {
  it("deja como mucho max puntos, con el primero y el último", async () => {
    const { adelgazarTrack } = await import("./movimientos.ts");
    const pts = Array.from({ length: 10_001 }, (_, i) => i);
    const r = adelgazarTrack(pts, 4000);
    expect(r.length).toBeLessThanOrEqual(4000);
    expect(r[0]).toBe(0);
    expect(r[r.length - 1]).toBe(10_000);
    expect(adelgazarTrack([1, 2, 3], 4000)).toEqual([1, 2, 3]);
  });
});
