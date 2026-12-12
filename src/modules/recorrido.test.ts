import { describe, expect, it } from "vitest";
import {
  moverDia, paradasDeMovimientos, partirLugar, duracion,
  urlStreetView, urlStreetViewIncrustado, type MovimientoRecorrido,
} from "./recorrido";

const mov = (n: number, over: Partial<MovimientoRecorrido> = {}): MovimientoRecorrido => ({
  n, salidaMs: n * 1000, salidaLugar: `S${n}`, salidaLat: 41, salidaLng: 1, salidaConocida: false,
  llegadaMs: n * 1000 + 500, llegadaLugar: `L${n}`, llegadaLat: 41.1, llegadaLng: 1.1, llegadaConocida: n === 1,
  viajeSec: 600, conduccionSec: 600, km: 5, paradasCortas: 0, velMaxKmh: 80, paradoSec: 300, ...over,
});

describe("paradas del recorrido", () => {
  it("la salida del día y una parada por llegada; la última sin salida", () => {
    const p = paradasDeMovimientos([mov(1), mov(2, { paradoSec: null })]);
    expect(p.map((x) => x.n)).toEqual([0, 1, 2]);
    expect(p[0]).toMatchObject({ lugar: "S1", llegaMs: null, saleMs: 1000, viaje: null });
    expect(p[1]).toMatchObject({ lugar: "L1", conocido: true, llegaMs: 1500, saleMs: 2000, paradoSec: 300, ultima: false });
    expect(p[2]).toMatchObject({ lugar: "L2", saleMs: null, paradoSec: null, ultima: true });
  });

  it("sin movimientos no hay paradas", () => {
    expect(paradasDeMovimientos([])).toEqual([]);
  });
});

describe("textos", () => {
  it("parte la dirección por la primera coma", () => {
    expect(partirLugar("Calle del Coure, 43006 Tarragona")).toEqual({ titulo: "Calle del Coure", detalle: "43006 Tarragona" });
    expect(partirLugar("Parking Inflamables Riu Clar")).toEqual({ titulo: "Parking Inflamables Riu Clar", detalle: "" });
  });
  it("duraciones", () => {
    expect(duracion(300)).toBe("5 min");
    expect(duracion(4200)).toBe("1 h 10 min");
    expect(duracion(7200)).toBe("2 h");
  });
  it("cambia de día y de mes", () => {
    expect(moverDia("2026-12-10", 1)).toBe("2026-12-11");
    expect(moverDia("2026-12-01", -1)).toBe("2026-11-30");
  });
});

describe("Street View", () => {
  it("sin clave: enlace de Google Maps al panorama del punto", () => {
    expect(urlStreetView(41.142102, 1.229619)).toBe(
      "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=41.142102,1.229619");
    expect(urlStreetViewIncrustado(41.1, 1.2, undefined)).toBeNull();
    expect(urlStreetViewIncrustado(41.1, 1.2, "")).toBeNull();
  });
  it("con clave: la vista incrustada de la Embed API", () => {
    const u = urlStreetViewIncrustado(41.1, 1.2, "ABC");
    expect(u).toContain("https://www.google.com/maps/embed/v1/streetview?key=ABC");
    expect(u).toContain("location=41.100000,1.200000");
  });
});
