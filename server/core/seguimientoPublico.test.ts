/**
 * El seguimiento y el informe públicos de Assist solo enseñan su lista blanca.
 *
 * Tres comprobaciones, y cada una falla por un motivo distinto:
 *
 *   1. Con una fila que lleva TODOS los datos sensibles conocidos, no sale
 *      ninguno.
 *   2. Cada campo que leen las páginas públicas está en la lista (si una
 *      página empieza a usar uno nuevo, esta prueba avisa antes de que se vea
 *      en blanco en producción).
 *   3. Los dos endpoints de `index.ts` pasan por la lista blanca: si alguien
 *      vuelve a escribir `res.json({ assistance, …` falla.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  asistenciaParaInforme, asistenciaParaSeguimiento, CAMPOS_INFORME, CAMPOS_SEGUIMIENTO, ficherosParaSeguimiento,
} from "./seguimientoPublico.ts";

const raiz = path.resolve(__dirname, "../..");
const leer = (f: string) => readFileSync(path.join(raiz, f), "utf8");

/** Columnas de `roadside_assistances` que nunca deben salir por un enlace público. */
const SENSIBLES: Record<string, string> = {
  notes: "NOTA-INTERNA",
  trackingToken: "TOKEN-SEGUIMIENTO",
  reportToken: "TOKEN-INFORME",
  solicitanteEmpresa: "EMPRESA-SOLICITANTE",
  solicitanteNombre: "NOMBRE-SOLICITANTE",
  solicitanteTelefono: "TELEFONO-SOLICITANTE",
  solicitanteAutorizacion: "AUTORIZACION",
  expedienteCentral: "EXPEDIENTE-CENTRAL",
  expedienteDestino: "EXPEDIENTE-DESTINO",
  despachoExternoId: "DESPACHO-ID",
  descripcionAveria: "AVERIA-INTERNA",
  trabajosARealizar: "TRABAJOS",
  tallerId: "TALLER-ID",
  workshopId: "WORKSHOP-ID",
  webfleetVehicleId: "WEBFLEET-ID",
  trackingWhatsappSid: "TWILIO-SID",
  origen: "ORIGEN",
  kmRecorridos: "KM-FACTURABLES",
  importe: "IMPORTE",
  coste: "COSTE",
  tarifa: "TARIFA",
  facturado: "FACTURA",
};

const filaCompleta = {
  id: 7, status: "en_camino", plate: "6088FRG", plateRemolque: "R1234BBB", esRemolque: false,
  vehicleDescription: "Tractora", address: "AP-7 km 148", latitude: 41.1, longitude: 1.2,
  googleMapsUrl: "https://maps", assignedTechName: "Anthoni", assignedVehicleName: "Furgoneta 010",
  sinSeguimiento: false, createdAtMs: 1, assignedAtMs: 2, departedAtMs: 3, arrivedAtPointMs: 4,
  finishedAtMs: 5, arrivedAtWorkshopMs: 6, cancelledAtMs: null, updatedAtMs: 7, etaMinutos: 12,
  etaKm: 9, etaActualizadoAt: 8, customerPhone: "600000000", customerName: "Cliente",
  conductorNombre: "Ana", conductorDni: "12345678Z",
  ...SENSIBLES,
};

describe("lista blanca del seguimiento y del informe públicos", () => {
  for (const [nombre, fn] of [["seguimiento", asistenciaParaSeguimiento], ["informe", asistenciaParaInforme]] as const) {
    it(`${nombre}: no sale ninguna columna sensible`, () => {
      const json = JSON.stringify(fn(filaCompleta));
      for (const [col, centinela] of Object.entries(SENSIBLES)) {
        expect(json, col).not.toContain(centinela);
      }
    });
  }

  it("una columna nueva de la tabla no se publica sola", () => {
    const r = asistenciaParaSeguimiento({ ...filaCompleta, columnaQueAunNoExiste: "SECRETO" });
    expect(JSON.stringify(r)).not.toContain("SECRETO");
    expect(Object.keys(r).sort()).toEqual([...CAMPOS_SEGUIMIENTO].sort());
  });

  it("el informe sí lleva los datos del informe oficial", () => {
    const r = asistenciaParaInforme(filaCompleta);
    expect(r.conductorDni).toBe("12345678Z");
    expect(r.customerName).toBe("Cliente");
  });

  it("los adjuntos que la página no pinta no se mandan", () => {
    const f = ficherosParaSeguimiento([
      { kind: "foto_llegada" }, { kind: "firma" }, { kind: "whatsapp_audio" },
      { kind: "whatsapp_video" }, { kind: "whatsapp_document" },
    ]);
    expect(f.map((x) => x.kind)).toEqual(["foto_llegada", "firma"]);
  });
});

/** Los campos `assistance.X` / `a.X` que lee un fichero del frontend. */
function camposUsados(fichero: string, variables: string[]): string[] {
  const src = leer(fichero);
  const out = new Set<string>();
  for (const v of variables) {
    for (const m of src.matchAll(new RegExp(`\\b${v}\\??\\.([a-zA-Z]+)`, "g"))) out.add(m[1]);
  }
  return [...out];
}

describe("las páginas públicas tienen todo lo que leen", () => {
  it("RoadsideTrackingPage", () => {
    for (const c of camposUsados("src/pages/RoadsideTrackingPage.tsx", ["assistance"])) {
      expect(CAMPOS_SEGUIMIENTO as readonly string[], c).toContain(c);
    }
  });
  it("SeguimientoAsistenciaCard (lo que lee de la respuesta)", () => {
    for (const c of camposUsados("src/components/SeguimientoAsistenciaCard.tsx", ["a"])) {
      expect(CAMPOS_SEGUIMIENTO as readonly string[], c).toContain(c);
    }
  });
  it("RoadsideReportPage", () => {
    for (const c of camposUsados("src/pages/RoadsideReportPage.tsx", ["assistance"])) {
      expect(CAMPOS_INFORME as readonly string[], c).toContain(c);
    }
  });
});

describe("index.ts pasa por la lista blanca", () => {
  const src = leer("server/index.ts");
  const cuerpo = (ruta: string) => {
    const i = src.indexOf(`app.get("${ruta}"`);
    expect(i, ruta).toBeGreaterThan(0);
    const fin = src.indexOf("\napp.", i + 10);
    return src.slice(i, fin);
  };

  it("/api/roadside-tracking/:token", () => {
    const c = cuerpo("/api/roadside-tracking/:token");
    expect(c).toContain("asistenciaParaSeguimiento(");
    expect(c).not.toMatch(/res\.json\(\{\s*assistance\s*,/);
    expect(c).toContain("ficherosParaSeguimiento(");
  });

  it("/api/roadside-report/:token", () => {
    const c = cuerpo("/api/roadside-report/:token");
    expect(c).toContain("asistenciaParaInforme(");
    expect(c).not.toMatch(/res\.json\(\{\s*assistance\s*,/);
  });
});

describe("teléfono del botón «Llamar»", () => {
  it("el del taller si está configurado", async () => {
    const { telefonoDeAtencion } = await import("./seguimientoPublico.ts");
    expect(telefonoDeAtencion("977 000 000")).toBe("977 000 000");
  });
  it("sin teléfono de taller no hay teléfono (y el botón se oculta)", async () => {
    const { telefonoDeAtencion } = await import("./seguimientoPublico.ts");
    expect(telefonoDeAtencion(null)).toBeNull();
    expect(telefonoDeAtencion("  ")).toBeNull();
  });
  it("el teléfono del cliente no sale en el seguimiento ni lo usa el botón", () => {
    expect(CAMPOS_SEGUIMIENTO as readonly string[]).not.toContain("customerPhone");
    expect(JSON.stringify(asistenciaParaSeguimiento(filaCompleta))).not.toContain("600000000");
    const pagina = leer("src/pages/RoadsideTrackingPage.tsx");
    expect(pagina).not.toMatch(/customerPhone/);
  });
});
