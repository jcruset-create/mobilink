import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createUbicacionPegadaRouter, resolverUbicacion, ubicacionPegadaActiva, type Dependencias } from "./index.ts";

/** Dobles: ninguna prueba sale a la red. */
const llamadas: string[] = [];
const deps: Dependencias = {
  expandir: async (url) => {
    llamadas.push(url);
    if (url.includes("roto")) throw new Error("ENOTFOUND");
    if (url.includes("sinCoords")) return "https://www.google.com/maps/place/Algun+sitio";
    return "https://www.google.com/maps/place/X/@41.11868,1.24548,17z";
  },
  inversa: async (lat) => (lat > 41 ? "Av. Roma, Tarragona" : null),
};

describe("C1 · ubicación pegada (servidor)", () => {
  it("apagada por defecto", () => {
    expect(ubicacionPegadaActiva({})).toBe(false);
    expect(ubicacionPegadaActiva({ ASSIST_ALTA_RAPIDA_UBICACION: "0" })).toBe(false);
    expect(ubicacionPegadaActiva({ ASSIST_ALTA_RAPIDA_UBICACION: "1" })).toBe(true);
  });

  it("coordenadas escritas: no expande nada y propone la dirección", async () => {
    llamadas.length = 0;
    const r = await resolverUbicacion(`41°04'55.2"N 1°08'54.6"E`, deps);
    expect(r).toEqual({ ok: true, ubicacion: { lat: 41.082, lng: 1.1485, direccion: "Av. Roma, Tarragona", origen: "dms", enlace: null } });
    expect(llamadas).toEqual([]);
  });

  it("enlace corto: se expande y se guarda el enlace pegado", async () => {
    const r = await resolverUbicacion("mira https://maps.app.goo.gl/abc123 gracias", deps);
    expect(r).toEqual({ ok: true, ubicacion: { lat: 41.11868, lng: 1.24548, direccion: "Av. Roma, Tarragona", origen: "enlace_maps", enlace: "https://maps.app.goo.gl/abc123" } });
  });

  it("enlace largo con coordenadas: sin red", async () => {
    llamadas.length = 0;
    const r = await resolverUbicacion("https://www.google.com/maps/@40.41677,-3.70379,15z", deps);
    expect(r).toMatchObject({ ok: true, ubicacion: { lat: 40.41677, lng: -3.70379, direccion: null, enlace: "https://www.google.com/maps/@40.41677,-3.70379,15z" } });
    expect(llamadas).toEqual([]);
  });

  it("errores claros: enlace roto, sin coordenadas, ambiguo, nada, vacío", async () => {
    expect(await resolverUbicacion("https://maps.app.goo.gl/roto", deps)).toMatchObject({ ok: false, http: 422 });
    expect(await resolverUbicacion("https://maps.app.goo.gl/sinCoords", deps)).toMatchObject({ ok: false, http: 422, error: expect.stringMatching(/no trae coordenadas/) });
    expect(await resolverUbicacion("41.11868, 1.24548 y 41.20000, 1.30000", deps)).toMatchObject({ ok: false, http: 422 });
    expect(await resolverUbicacion("hola", deps)).toMatchObject({ ok: false, http: 422 });
    expect(await resolverUbicacion("", deps)).toMatchObject({ ok: false, http: 400 });
    expect(await resolverUbicacion(42, deps)).toMatchObject({ ok: false, http: 400 });
  });

  it("un enlace de otro dominio no se abre nunca", async () => {
    llamadas.length = 0;
    expect(await resolverUbicacion("https://maps.app.goo.gl.atacante.tld/x", deps)).toMatchObject({ ok: false });
    expect(await resolverUbicacion("https://atacante.tld/?u=https://maps.app.goo.gl", deps)).toMatchObject({ ok: false });
    expect(llamadas).toEqual([]);
  });

  it("si la geocodificación inversa falla, las coordenadas siguen valiendo", async () => {
    const r = await resolverUbicacion("41.11868, 1.24548", { ...deps, inversa: async () => { throw new Error("caído"); } });
    expect(r).toMatchObject({ ok: true, ubicacion: { lat: 41.11868, direccion: null } });
  });

  describe("ruta", () => {
    let base = "";
    let cerrar = () => {};
    beforeAll(async () => {
      const app = express();
      app.use(express.json());
      const proteger: express.RequestHandler = (req, res, next) =>
        req.headers["x-admin-token"] === "ok" ? next() : res.status(401).json({ error: "no" });
      app.use("/api/assist/ubicacion", createUbicacionPegadaRouter(proteger, deps));
      const srv = app.listen(0);
      await new Promise((r) => srv.once("listening", r));
      base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/assist/ubicacion`;
      cerrar = () => srv.close();
    });
    afterAll(() => cerrar());

    const post = (texto: unknown, token = "ok") =>
      fetch(`${base}/resolver`, { method: "POST", headers: { "content-type": "application/json", "x-admin-token": token }, body: JSON.stringify({ texto }) });

    it("exige credencial de supervisor", async () => {
      expect((await post("41.11868, 1.24548", "mal")).status).toBe(401);
    });

    it("devuelve la ubicación o el error", async () => {
      const ok = await post("41.11868, 1.24548");
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ lat: 41.11868, lng: 1.24548, direccion: "Av. Roma, Tarragona", origen: "coordenadas", enlace: null });
      const mal = await post("nada útil");
      expect(mal.status).toBe(422);
      expect(((await mal.json()) as { error?: string }).error).toBeTruthy();
    });

    it("tope de 30 consultas por minuto", async () => {
      let ultimo = 0;
      for (let i = 0; i < 32; i++) ultimo = (await post("41.11868, 1.24548")).status;
      expect(ultimo).toBe(429);
    });
  });

  it("el enganche en server/index.ts es mínimo y condicionado", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../index.ts", import.meta.url), "utf8");
    expect(src.match(/createUbicacionPegadaRouter\(/g)?.length).toBe(1);
    expect(src).toContain('if (ubicacionPegadaActiva()) app.use("/api/assist/ubicacion", createUbicacionPegadaRouter(requireSupervisorRole));');
  });

  it("en el panel, solo con VITE_ALTA_RAPIDA_UBICACION=1 y un único enganche", async () => {
    const { readFileSync } = await import("node:fs");
    const api = readFileSync(new URL("../../../src/modules/ubicacionPegadaApi.ts", import.meta.url), "utf8");
    expect(api).toContain('export const UBICACION_PEGADA = import.meta.env.VITE_ALTA_RAPIDA_UBICACION === "1";');
    const vista = readFileSync(new URL("../../../src/components/RoadsideAssistanceView.tsx", import.meta.url), "utf8");
    expect(vista.match(/<UbicacionPegada /g)?.length).toBe(1);
    expect(vista).toMatch(/\{UBICACION_PEGADA && \(\s*(?:<div className=\{o\(4\)\}>)?<UbicacionPegada /);
  });
});
