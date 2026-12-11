/**
 * F2-2 · D2 — Bucket privado, rutas y almacén. Sin base y sin Supabase real:
 * el cliente de Supabase es un doble.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => {
  const llamadas: { metodo: string; args: unknown[] }[] = [];
  const anota = (metodo: string, res: unknown) => (...args: unknown[]) => { llamadas.push({ metodo, args }); return Promise.resolve(res); };
  const bucket = {
    upload: anota("upload", { data: {}, error: null }),
    createSignedUrl: anota("createSignedUrl", { data: { signedUrl: "https://firmada" }, error: null }),
    remove: anota("remove", { data: [], error: null }),
    getPublicUrl: (...args: unknown[]) => { llamadas.push({ metodo: "getPublicUrl", args }); return { data: { publicUrl: "https://publica" } }; },
  };
  return {
    llamadas,
    storage: {
      getBucket: anota("getBucket", { data: { public: false }, error: null }),
      createBucket: anota("createBucket", { data: {}, error: null }),
      updateBucket: anota("updateBucket", { data: {}, error: null }),
      from: (b: string) => { llamadas.push({ metodo: "from", args: [b] }); return bucket; },
    },
  };
});
vi.mock("../supabase.ts", () => ({ supabase: { storage: storage.storage } }));

import {
  almacenSupabase, asegurarBucket, bucketEvidencias, CADUCIDAD_URL_S, coincideFirma, evidenciasEncendidas, OPCIONES_BUCKET,
  rutaEvidencia, type AlmacenEvidencias,
} from "./evidenciasTc.ts";

const OP = "3f2b8c1e-9a4d-4e7f-8b2a-1c3d5e7f9a0b";

/** Doble del almacén con estado: un mapa de buckets. */
function almacenDoble(inicial: Record<string, { public: boolean }> = {}, opts: { ignoraUpdate?: boolean } = {}) {
  const buckets = new Map(Object.entries(inicial));
  const llamadas: string[] = [];
  const a: AlmacenEvidencias = {
    getBucket: async (id) => { llamadas.push(`get:${id}`); const b = buckets.get(id); return { data: b ? { ...b } : null, error: b ? null : { message: "not found" } }; },
    createBucket: async (id, o) => { llamadas.push(`create:${id}:${o.public}`); buckets.set(id, { public: o.public }); return { error: null }; },
    updateBucket: async (id, o) => { llamadas.push(`update:${id}:${o.public}`); if (!opts.ignoraUpdate) buckets.set(id, { public: o.public }); return { error: null }; },
    subir: async () => ({ error: null }),
    firmar: async () => ({ url: "x", error: null }),
    borrar: async () => ({ error: null }),
  };
  return { a, buckets, llamadas };
}

describe("D2 · llave y bucket", () => {
  it("las rutas solo existen con las DOS llaves", () => {
    expect(evidenciasEncendidas({})).toBe(false);
    expect(evidenciasEncendidas({ TC_RUEDAS_EVIDENCIAS: "1" })).toBe(false);
    expect(evidenciasEncendidas({ TC_VINCULO_EMPRESA: "1" })).toBe(false);
    expect(evidenciasEncendidas({ TC_RUEDAS_EVIDENCIAS: "1", TC_VINCULO_EMPRESA: "1" })).toBe(true);
  });

  it("el bucket es el nuevo y nunca el público de siempre", () => {
    expect(bucketEvidencias({})).toBe("assist-tc-evidencias");
    expect(() => bucketEvidencias({ SUPABASE_TC_EVIDENCIAS_BUCKET: "roadside" })).toThrow();
    expect(() => bucketEvidencias({ SUPABASE_TC_EVIDENCIAS_BUCKET: "fotos", SUPABASE_ROADSIDE_BUCKET: "fotos" })).toThrow();
  });

  it("se pide privado, solo imágenes y con tamaño máximo", () => {
    expect(OPCIONES_BUCKET.public).toBe(false);
    expect([...OPCIONES_BUCKET.allowedMimeTypes].every((m) => m.startsWith("image/"))).toBe(true);
    expect(OPCIONES_BUCKET.fileSizeLimit).toBeLessThanOrEqual(10 * 1024 * 1024);
  });

  it("la caducidad de la URL firmada es corta (≤ 10 min)", () => {
    expect(CADUCIDAD_URL_S).toBeGreaterThan(0);
    expect(CADUCIDAD_URL_S).toBeLessThanOrEqual(600);
  });

  it("asegurarBucket: lo crea privado si no existe; repetirlo no lo duplica", async () => {
    const d = almacenDoble();
    await asegurarBucket(d.a, "assist-tc-evidencias");
    await asegurarBucket(d.a, "assist-tc-evidencias");
    expect(d.llamadas.filter((x) => x.startsWith("create:"))).toEqual(["create:assist-tc-evidencias:false"]);
    expect(d.buckets.get("assist-tc-evidencias")).toEqual({ public: false });
  });

  it("asegurarBucket: si alguien lo dejó público, lo vuelve privado; si no puede, se niega", async () => {
    const d = almacenDoble({ "assist-tc-evidencias": { public: true } });
    await asegurarBucket(d.a, "assist-tc-evidencias");
    expect(d.buckets.get("assist-tc-evidencias")).toEqual({ public: false });
    const terco = almacenDoble({ "assist-tc-evidencias": { public: true } }, { ignoraUpdate: true });
    await expect(asegurarBucket(terco.a, "assist-tc-evidencias")).rejects.toThrow(/no es privado/);
  });
});

describe("D2 · ruta y tipo", () => {
  it("<assistanceId>/<clientOpId>/<kind>_<ts>.<ext>", () => {
    expect(rutaEvidencia(42, OP, "tc_dot", 1700000000000, "image/jpeg")).toBe(`42/${OP}/tc_dot_1700000000000.jpg`);
    expect(rutaEvidencia(42, OP.toUpperCase(), "tc_antes", 1, "image/png")).toBe(`42/${OP}/tc_antes_1.png`);
  });

  it("nada sin validar entra en la ruta", () => {
    expect(() => rutaEvidencia(0, OP, "tc_dot", 1, "image/jpeg")).toThrow();
    expect(() => rutaEvidencia(42, "../../roadside", "tc_dot", 1, "image/jpeg")).toThrow();
    expect(() => rutaEvidencia(42, OP, "../x" as never, 1, "image/jpeg")).toThrow();
    expect(() => rutaEvidencia(42, OP, "tc_dot", 1, "application/pdf")).toThrow();
  });

  it("la firma de los bytes tiene que coincidir con el tipo declarado", () => {
    expect(coincideFirma("image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]))).toBe(true);
    expect(coincideFirma("image/jpeg", Buffer.from("%PDF-1.7"))).toBe(false);
    expect(coincideFirma("image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe(true);
    expect(coincideFirma("image/webp", Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe(true);
    expect(coincideFirma("image/heic", Buffer.from("\0\0\0\x18ftypheic\0\0"))).toBe(true);
    expect(coincideFirma("image/gif", Buffer.from("GIF89a"))).toBe(false);
  });
});

describe("D2 · almacén real (cliente de Supabase simulado)", () => {
  beforeEach(() => { storage.llamadas.length = 0; });

  it("sube y firma con createSignedUrl; NUNCA getPublicUrl", async () => {
    const a = await almacenSupabase();
    await a.subir("assist-tc-evidencias", `1/${OP}/tc_dot_1.jpg`, Buffer.from([1]), "image/jpeg");
    const f = await a.firmar("assist-tc-evidencias", `1/${OP}/tc_dot_1.jpg`, CADUCIDAD_URL_S);
    expect(f.url).toBe("https://firmada");
    const firma = storage.llamadas.find((x) => x.metodo === "createSignedUrl");
    expect(firma?.args).toEqual([`1/${OP}/tc_dot_1.jpg`, CADUCIDAD_URL_S]);
    expect(storage.llamadas.find((x) => x.metodo === "upload")?.args[2]).toMatchObject({ upsert: false });
    expect(storage.llamadas.some((x) => x.metodo === "getPublicUrl")).toBe(false);
    expect(storage.llamadas.filter((x) => x.metodo === "from").map((x) => x.args[0])).not.toContain("roadside");
  });

  it("crea el bucket pidiéndolo privado", async () => {
    const a = await almacenSupabase();
    await a.createBucket("assist-tc-evidencias", OPCIONES_BUCKET);
    expect(storage.llamadas.find((x) => x.metodo === "createBucket")?.args[1]).toMatchObject({ public: false });
  });

  it("ningún fichero de evidencias llama a getPublicUrl", () => {
    for (const f of ["evidenciasTc.ts", "routerEvidencias.ts", "permisosRuedas.ts", "vistaTecnico.ts"]) {
      const src = readFileSync(fileURLToPath(new URL(`./${f}`, import.meta.url)), "utf8");
      expect(src, f).not.toMatch(/getPublicUrl\s*\(/);
    }
  });
});
