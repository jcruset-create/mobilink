import { describe, expect, it, vi } from "vitest";

vi.mock("./roadsideAssistanceApi", () => ({ geocodeAddress: vi.fn() }));
vi.mock("./ubicacionPegadaApi", () => ({ resolverUbicacionPegada: vi.fn(), UBICACION_PEGADA: false }));

import { geocodificarAlta, pisaCoordenadas } from "./geocodificarAlta";

function deps(activo = true) {
  return {
    geocodificar: vi.fn(async () => ({ lat: 1.5, lng: 2.5 })),
    resolver: vi.fn(async () => ({ lat: 40.51234, lng: -3.40123 })),
    resolverActivo: activo,
  };
}

describe("Geocodificar en el alta: el mismo lector que la ubicación pegada", () => {
  it("un enlace corto escrito a mano lo expande el servidor; no se busca como dirección", async () => {
    const d = deps();
    expect(await geocodificarAlta("https://maps.app.goo.gl/AbC123", "Calle Mayor 1", d)).toEqual({ lat: 40.51234, lng: -3.40123, fuente: "enlace_maps" });
    expect(d.geocodificar).not.toHaveBeenCalled();
  });

  it("enlace corto con la interpretación apagada: se explica, no se busca como dirección", async () => {
    const d = deps(false);
    await expect(geocodificarAlta("https://maps.app.goo.gl/AbC123", "", d)).rejects.toThrow(/enlace corto/);
    expect(d.geocodificar).not.toHaveBeenCalled();
  });

  it("enlace largo, decimales y grados: sin red", async () => {
    const d = deps();
    expect(await geocodificarAlta("https://www.google.com/maps/@41.3879,2.16992,17z", "", d)).toMatchObject({ fuente: "enlace_maps", lat: 41.3879 });
    expect(await geocodificarAlta("40.4168, -3.7038", "", d)).toMatchObject({ fuente: "coordenadas" });
    expect(await geocodificarAlta(`40°25'00.5"N 3°42'13.7"W`, "", d)).toMatchObject({ fuente: "dms" });
    expect(d.resolver).not.toHaveBeenCalled();
    expect(d.geocodificar).not.toHaveBeenCalled();
  });

  it("sin enlace: la dirección, como siempre", async () => {
    const d = deps();
    expect(await geocodificarAlta("", "A-2 km 30, Guadalajara", d)).toEqual({ lat: 1.5, lng: 2.5, fuente: "direccion" });
    await expect(geocodificarAlta("", "  ", d)).rejects.toThrow(/Indica una dirección/);
  });

  it("dos ubicaciones en el campo: no se elige ninguna", async () => {
    await expect(geocodificarAlta("40.4168, -3.7038 y 41.3879, 2.1699", "", deps())).rejects.toThrow(/más de una/);
  });

  it("no pisar coordenadas sin preguntar (30 m de margen)", () => {
    expect(pisaCoordenadas("", "", { lat: 40, lng: -3 })).toBe(false);
    expect(pisaCoordenadas("40.0000", "-3.0000", { lat: 40.0001, lng: -3 })).toBe(false);
    expect(pisaCoordenadas("40,0", "-3,0", { lat: 41, lng: -3 })).toBe(true);
  });
});
