import { describe, expect, it } from "vitest";

import { coordenadasDeTexto, coordenadasDeUrl, distanciaM, leerUbicacionPegada, planDeUbicacion, valida } from "./ubicacionPegada";

describe("C1 · ubicación pegada", () => {
  it("DMS como lo comparte Google Maps (y con espacios o comillas tipográficas)", () => {
    expect(leerUbicacionPegada(`41°04'55.2"N 1°08'54.6"E`)).toEqual({ tipo: "coordenadas", lat: 41.082, lng: 1.1485, origen: "dms" });
    expect(leerUbicacionPegada(`Está aquí: 41° 4′ 55,2″ N, 1° 8′ 54,6″ E gracias`)).toMatchObject({ tipo: "coordenadas", lat: 41.082, lng: 1.1485 });
    // Oeste y sur, en español (O) y en inglés (W)
    expect(leerUbicacionPegada(`40°25'01.0"N 3°42'12.0"O`)).toMatchObject({ lat: 40.416944, lng: -3.703333 });
    expect(leerUbicacionPegada(`33°52'04.0"S 151°12'36.0"E`)).toMatchObject({ lat: -33.867778, lng: 151.21 });
  });

  it("decimales, con coma, espacio o punto y coma", () => {
    expect(leerUbicacionPegada("41.11868, 1.24548")).toEqual({ tipo: "coordenadas", lat: 41.11868, lng: 1.24548, origen: "coordenadas" });
    expect(leerUbicacionPegada("ubicación 41.118680 1.245480")).toMatchObject({ lat: 41.11868, lng: 1.24548 });
    expect(leerUbicacionPegada("40.416775;-3.703790")).toMatchObject({ lat: 40.416775, lng: -3.70379 });
  });

  it("no confunde otros números con coordenadas", () => {
    expect(leerUbicacionPegada("Matrícula 1234ABC, teléfono 600111222")).toEqual({ tipo: "nada" });
    expect(leerUbicacionPegada("Importe 41,50 € y 1,25 €")).toEqual({ tipo: "nada" });
    expect(leerUbicacionPegada("km 41.5 de la AP-7")).toEqual({ tipo: "nada" });
    expect(leerUbicacionPegada("")).toEqual({ tipo: "nada" });
  });

  it("fuera de rango o (0, 0) no es una ubicación", () => {
    expect(valida({ lat: 91, lng: 1 })).toBe(false);
    expect(valida({ lat: 0, lng: 0 })).toBe(false);
    expect(leerUbicacionPegada("95.12345, 1.12345")).toEqual({ tipo: "nada" });
  });

  it("dos ubicaciones distintas: no se elige ninguna", () => {
    const r = leerUbicacionPegada("Estoy en 41.11868, 1.24548 y la grúa en 41.20000, 1.30000");
    expect(r.tipo).toBe("ambiguo");
  });

  it("DMS y decimales del MISMO punto (Maps pone los dos) cuentan como una", () => {
    expect(leerUbicacionPegada(`41°04'55.2"N 1°08'54.6"E\n41.082000, 1.148500`)).toMatchObject({ tipo: "coordenadas", origen: "dms" });
  });

  it("enlace largo de Google Maps: coordenadas sin red", () => {
    expect(leerUbicacionPegada("https://www.google.com/maps/@41.1186800,1.2454800,17z")).toEqual({ tipo: "coordenadas", lat: 41.11868, lng: 1.24548, origen: "enlace_maps" });
    expect(leerUbicacionPegada("https://maps.google.com/?q=41.11868,1.24548")).toMatchObject({ lat: 41.11868, lng: 1.24548 });
    expect(coordenadasDeUrl("https://www.google.com/maps/place/X/data=!3d41.11868!4d1.24548")).toEqual({ lat: 41.11868, lng: 1.24548 });
    expect(coordenadasDeUrl("https://www.google.com/maps/place/41%C2%B004'55.2%22N+1%C2%B008'54.6%22E")).toEqual({ lat: 41.082, lng: 1.1485 });
  });

  it("enlace corto: se pide al servidor que lo expanda", () => {
    expect(leerUbicacionPegada("mira https://maps.app.goo.gl/AbCdEf123 ahí")).toEqual({ tipo: "enlace", url: "https://maps.app.goo.gl/AbCdEf123" });
  });

  it("dominios parecidos no son enlaces de mapa", () => {
    expect(leerUbicacionPegada("https://maps.app.goo.gl.atacante.tld/x")).toEqual({ tipo: "nada" });
    expect(leerUbicacionPegada("https://evil.com/maps/@41.1,1.2")).toEqual({ tipo: "nada" });
  });

  it("coordenadasDeTexto y distancia", () => {
    expect(coordenadasDeTexto("nada").tipo).toBe("nada");
    expect(Math.round(distanciaM({ lat: 41, lng: 1 }, { lat: 41.001, lng: 1 }))).toBe(111);
  });
});

describe("C1 · qué se rellena y qué se pregunta", () => {
  const vacio = { address: "", googleMapsUrl: "", latitude: "", longitude: "" };
  const p = { lat: 41.11868, lng: 1.24548, direccion: "Av. Roma, Tarragona", enlace: "https://maps.app.goo.gl/abc" };

  it("formulario vacío: se rellena todo sin preguntar", () => {
    expect(planDeUbicacion(vacio, p)).toEqual({
      cambios: { latitude: "41.11868", longitude: "1.24548", address: "Av. Roma, Tarragona", googleMapsUrl: "https://maps.app.goo.gl/abc" },
      pisaria: {},
    });
  });

  it("lo escrito no se pisa: va a «pisaría» para confirmarlo", () => {
    const r = planDeUbicacion({ address: "Polígono Riu Clar, nave 4", googleMapsUrl: "https://maps.app.goo.gl/otro", latitude: "41.2", longitude: "1.3" }, p);
    expect(r.cambios).toEqual({});
    expect(r.pisaria).toEqual({ latitude: "41.11868", longitude: "1.24548", address: "Av. Roma, Tarragona", googleMapsUrl: "https://maps.app.goo.gl/abc" });
  });

  it("las mismas coordenadas (a menos de 30 m) no cuentan como cambio", () => {
    const r = planDeUbicacion({ ...vacio, latitude: "41,11870", longitude: "1.24550" }, { ...p, direccion: null, enlace: null });
    expect(r).toEqual({ cambios: {}, pisaria: {} });
  });

  it("coordenadas basura en el formulario se tratan como vacías", () => {
    expect(planDeUbicacion({ ...vacio, latitude: "abc", longitude: "" }, { ...p, direccion: null, enlace: null }).cambios)
      .toEqual({ latitude: "41.11868", longitude: "1.24548" });
  });
});
