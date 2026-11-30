import { describe, expect, it } from "vitest";

import { armarInformeIntervencion, dniCorto, etiqueta, type IntervencionLeida, type OperacionLeida } from "./armar.ts";
import { generarInformeIntervencion } from "./pdf.ts";

const base: IntervencionLeida = {
  numero: "P-2026-01482", fecha: "2026-11-30", inicio_at: "2026-11-30T18:42:00Z", fin_at: "2026-11-30T19:31:00Z",
  duracion_seg: 2940, pausa_seg: 0, cliente: "Empresa Plana", matricula: "R4821BDF", unidad: "214",
  tipoVehiculo: "Semirremolque 3 ejes", kmVehiculo: null, tecnico: "Marc", lugar: "taller", ordenFlota: null,
  resumen: "4 cambios", resumenIa: "Se cambiaron los cuatro neumáticos de los ejes 1 y 2.",
  incidencias: [{ codigo: "INC-1", averias: ["Desgaste al límite"], gravedad: "alta" }],
  antes: [
    { posicion_id: "p1", codigo: "E1_IZQ", x: 10, y: 20, w: 16, h: 10, marca: "Annaite", medida: "385/65R22.5", mm: 4.9, averias: ["Desgaste"] },
    { posicion_id: "p2", codigo: "E1_DER", x: 74, y: 20, w: 16, h: 10, marca: "Antire", medida: "385/65R22.5", mm: 4.5 },
    { posicion_id: "p3", codigo: "E3_IZQ", x: 10, y: 80, w: 16, h: 10, marca: "Hankook", medida: "385/65R22.5", mm: 15.8 },
  ],
  despues: [
    { posicion_id: "p1", codigo: "E1_IZQ", x: 10, y: 20, w: 16, h: 10, marca: "Hankook", medida: "385/65R22.5", mm: 15.8, presion: 9 },
    { posicion_id: "p2", codigo: "E1_DER", x: 74, y: 20, w: 16, h: 10, marca: "Hankook", medida: "385/65R22.5", mm: 15.8, presion: 9 },
    { posicion_id: "p3", codigo: "E3_IZQ", x: 10, y: 80, w: 16, h: 10, marca: "Hankook", medida: "385/65R22.5", mm: 15.8, presion: 9 },
  ],
  firmaClienteNombre: "Joan Plana", firmaClienteDni: "39123454K", firmaTecnicoNombre: null, firmadoAt: "2026-11-30T19:31:00Z",
};

const op = (o: Partial<OperacionLeida>): OperacionLeida => ({
  tipo_operacion: "desmontaje", motivo: null, destino: null, estado_anterior: null, observaciones: null,
  is_anulada: false, status: "completada", created_at: "2026-11-30T19:19:00Z", km_vehiculo: null,
  neumatico: null, origen: null, destinoPos: null, ...o,
});

const ops = [
  op({ tipo_operacion: "desmontaje", origen: "E1_IZQ", motivo: "fin_vida", destino: "desecho", neumatico: { marca: "Annaite", medida: "385/65R22.5", numero_serie: "AN1", dot: "2321" } }),
  op({ tipo_operacion: "desmontaje", origen: "E1_DER", motivo: "desgaste", destino: "almacen_usados", neumatico: { marca: "Antire", medida: "385/65R22.5" } }),
  op({ tipo_operacion: "montaje", destinoPos: "E1_IZQ", neumatico: { marca: "Hankook", modelo: "TL20", medida: "385/65R22.5" } }),
  op({ tipo_operacion: "montaje", destinoPos: "E1_DER", neumatico: { marca: "Hankook", modelo: "TL20", medida: "385/65R22.5" } }),
  op({ tipo_operacion: "montaje", destinoPos: "E3_IZQ", is_anulada: true }),
];

describe("informe de intervención", () => {
  const inf = armarInformeIntervencion(base, ops, [{ nombre: "Equilibrado", cantidad: 2, unidad: "unidad" }], null,
    { destinos: { desecho: "Desecho" } });

  it("las operaciones: las anuladas no salen y cada fila con sus mm y su destino", () => {
    expect(inf.operaciones).toHaveLength(4);
    expect(inf.operaciones[0]).toMatchObject({ tipo: "Desmontaje", desmonta: true, posicion: "E1_IZQ", mm: 4.9, motivoDestino: "Fin vida · Desecho", serieDot: "AN1 · 2321" });
    expect(inf.operaciones[1].motivoDestino).toBe("Desgaste · Almacen usados");
    expect(inf.operaciones[2]).toMatchObject({ tipo: "Montaje", desmonta: false, mm: 15.8, neumatico: "Hankook TL20 385/65R22.5" });
  });

  it("los planos: lo cambiado, naranja antes y verde después; lo demás, gris", () => {
    expect(inf.antes.map((r) => r.color)).toEqual(["cambio", "cambio", "igual"]);
    expect(inf.despues.map((r) => r.color)).toEqual(["nuevo", "nuevo", "igual"]);
  });

  it("el resumen cuenta montados, retirados por destino y la media de lo cambiado", () => {
    expect(inf.resumen).toMatchObject({ montados: 2, retirados: 2, mmAntes: 4.7, mmDespues: 15.8 });
    expect(inf.resumen.retiradosTexto).toBe("1 a desecho · 1 a almacen usados");
  });

  it("la cabecera lleva el Nº de unidad y el horario; el DNI va recortado", () => {
    expect(inf.datos.find(([k]) => k === "VEHÍCULO")?.[1]).toBe("R4821BDF · Nº 214");
    expect(inf.datos.find(([k]) => k === "HORARIO")?.[1]).toBe("19:42 - 20:31 · 49 min");
    expect(inf.firmas.clienteDetalle).toContain("DNI 39*****4K");
    expect(inf.averias).toEqual(["INC-1: Desgaste al límite (alta)"]);
  });

  it("sin revisión, las mediciones salen del plano de después", () => {
    expect(inf.medicionesDeRevision).toBe(false);
    expect(inf.mediciones[0]).toEqual({ codigo: "E1_IZQ", mm: 15.8, presion: 9 });
    const conRev = armarInformeIntervencion(base, ops, [], { E1_IZQ: { mm: 15.5, presion: 8.8 } });
    expect(conRev.mediciones[0]).toEqual({ codigo: "E1_IZQ", mm: 15.5, presion: 8.8 });
  });

  it("utilidades", () => {
    expect(dniCorto("12")).toBe("12");
    expect(dniCorto(null)).toBeNull();
    expect(etiqueta("fin_vida")).toBe("Fin vida");
    expect(etiqueta("x", { x: "Equis" })).toBe("Equis");
  });

  it("dibuja el PDF aunque no haya imagen ni firmas", async () => {
    const pdf = await generarInformeIntervencion(inf, null);
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
  });
});
