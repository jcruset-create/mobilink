/**
 * Una sola regla de fotos obligatorias: la tabla de `shared/hojaRuedas.ts`,
 * las clases de evidencia de la unidad 2 y un único filtro (clientOpId, papel
 * y empresa de TC). Estas pruebas fallan si la hoja y el módulo divergen.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../db.ts", () => ({ default: {} }));

import * as H from "../../../shared/hojaRuedas.ts";
import { KINDS_EVIDENCIA } from "../evidenciasTc.ts";
import * as F from "./fotosObligatorias.ts";
import * as Hoja from "./hoja.ts";

type Fila = { assistance_id: number; client_op_id: string; rol: string; tc_empresa_id: string | null; kind: string };

/** Ejecutor de mentira que aplica de verdad el WHERE que recibe (solo las formas que usa el módulo). */
type Ejecutor = NonNullable<Parameters<typeof F.clasesDeFoto>[1]>;
function falsa(filas: Fila[]): Ejecutor & { sql: string[] } {
  const sql: string[] = [];
  const c = {
    sql,
    query: async (q: string, p: unknown[]) => {
      sql.push(q);
      if (q.includes("ANY($1::uuid[])")) {
        const ids = p[0] as string[];
        return { rows: filas.filter((f) => ids.includes(f.client_op_id))
          .map((f) => ({ op: f.client_op_id, assistance_id: f.assistance_id, rol: f.rol, empresa: f.tc_empresa_id, kind: f.kind })) };
      }
      const [a, op, rol, emp] = p;
      const ks = filas.filter((f) => f.assistance_id === a && f.client_op_id === op && f.rol === rol
        && (f.tc_empresa_id == null || f.tc_empresa_id === emp)).map((f) => f.kind);
      return { rows: [...new Set(ks)].map((kind) => ({ kind })) };
    },
  };
  return c as unknown as Ejecutor & { sql: string[] };
}

const OP = { assistanceId: 7, clientOpId: "11111111-1111-4111-8111-111111111111", rol: "tractora" as const, tcEmpresaId: "e1", tipo: "SUSTITUCION" as const };

describe("una sola tabla", () => {
  it("las clases de la hoja son EXACTAMENTE las de evidencia (KINDS_EVIDENCIA)", () => {
    expect(Object.keys(H.ROTULO_FOTO).sort()).toEqual([...KINDS_EVIDENCIA].sort());
    for (const t of H.TIPOS_OPERACION) for (const k of F.FOTOS_OBLIGATORIAS[t]) expect(KINDS_EVIDENCIA).toContain(k);
  });
  it("el módulo del servidor y la hoja reexportan la tabla compartida, no una copia", () => {
    expect(F.FOTOS_OBLIGATORIAS).toBe(H.FOTOS_OBLIGATORIAS);
    expect(F.fotosQueFaltan).toBe(H.fotosQueFaltan);
    expect(Hoja.FOTOS_OBLIGATORIAS).toBe(H.FOTOS_OBLIGATORIAS);
  });
  it("la tabla acordada (diseño §6.3)", () => {
    expect(F.FOTOS_OBLIGATORIAS).toEqual({
      REPARACION: ["tc_antes", "tc_despues"],
      SUSTITUCION: ["tc_antes", "tc_dot", "tc_serie", "tc_despues"],
      DESMONTAJE: ["tc_antes", "tc_profundimetro"],
    });
  });
});

describe("un solo filtro", () => {
  const filas: Fila[] = [
    { assistance_id: 7, client_op_id: OP.clientOpId, rol: "tractora", tc_empresa_id: "e1", kind: "tc_antes" },
    { assistance_id: 7, client_op_id: OP.clientOpId, rol: "tractora", tc_empresa_id: null, kind: "tc_dot" },
    // No cuentan: otra empresa (vínculo anterior), otro papel, otra asistencia.
    { assistance_id: 7, client_op_id: OP.clientOpId, rol: "tractora", tc_empresa_id: "e2", kind: "tc_serie" },
    { assistance_id: 7, client_op_id: OP.clientOpId, rol: "remolque", tc_empresa_id: "e1", kind: "tc_despues" },
    { assistance_id: 8, client_op_id: OP.clientOpId, rol: "tractora", tc_empresa_id: "e1", kind: "tc_despues" },
  ];

  it("por operación y por página dan lo mismo", async () => {
    const c = falsa(filas);
    expect((await F.clasesDeFoto(OP, c)).sort()).toEqual(["tc_antes", "tc_dot"]);
    expect((await F.clasesDeFotoPorOperacion([OP], c)).get(OP.clientOpId)!.sort()).toEqual(["tc_antes", "tc_dot"]);
    expect(await F.fotosQueFaltanDe(OP, c)).toEqual(["tc_serie", "tc_despues"]);
  });

  it("la comprobación de envío de la hoja es la regla del módulo", async () => {
    const c = falsa(filas);
    const errores = await Hoja.comprobarFotos(OP as never, c as never);
    expect(errores).toEqual([
      { campo: "fotos.tc_serie", codigo: "foto_obligatoria" }, { campo: "fotos.tc_despues", codigo: "foto_obligatoria" },
    ]);
    expect(c.sql.every((q) => q.includes("tc_empresa_id IS NULL OR tc_empresa_id = $4"))).toBe(true);
  });

  it("sin tabla de evidencias falta todo", async () => {
    const c = { query: async () => { throw Object.assign(new Error("no existe"), { code: "42P01" }); } } as unknown as Ejecutor;
    expect(await F.fotosQueFaltanDe({ ...OP, tipo: "DESMONTAJE" }, c)).toEqual(["tc_antes", "tc_profundimetro"]);
  });
});
