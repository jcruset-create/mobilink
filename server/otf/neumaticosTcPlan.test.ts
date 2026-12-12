/**
 * Lo que no es cambio (pinchazo, rayar, presión, permutar…) se registra en
 * TyreControl como UNA operación de plan de trabajo. TyreControl simulado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = {
  yaRegistrado: false,
  montajes: [] as { id: string; posicion_id: string }[],
  consultas: [] as string[],
};

vi.mock("../db.ts", () => ({ default: { query: async () => ({ rows: [] }) } }));
vi.mock("../tyrecontrol/sesion.ts", () => ({ clienteTyreControl: async () => ({}), olvidarSesionTc: () => {} }));
vi.mock("../supabase.ts", () => {
  const consulta = (tabla: string) => {
    const filtros: string[] = [];
    const q: any = {
      select: () => q,
      eq: (c: string, v: string) => { filtros.push(`${c}=${v}`); return q; },
      ilike: (c: string, v: string) => { filtros.push(`${c}~${v}`); return q; },
      limit: () => q,
      then: (ok: any) => {
        estado.consultas.push(`${tabla}:${filtros.join(",")}`);
        if (tabla === "operaciones_neumaticos") return ok({ data: estado.yaRegistrado ? [{ id: "op-vieja" }] : [], error: null });
        if (tabla === "tc_montajes_actuales") return ok({ data: estado.montajes, error: null });
        return ok({ data: [], error: null });
      },
    };
    return q;
  };
  return { supabase: { from: consulta } };
});

const { registrarPlan } = await import("./neumaticosTcServicio.ts");
const { limpiarNeumaticos } = await import("./neumaticosTc.ts");

const pos = (codigo: string, eje: number, lado: string) => ({
  id: `p-${codigo}`, codigo, nombre: codigo, eje, lado, interiorExterior: null, x: null, y: null, w: null, h: null, montado: null,
});

const trabajo = (intervenciones: unknown[]) => limpiarNeumaticos({
  tcEmpresaId: "emp", tcVehiculoId: "veh", tcTipoVehiculoId: "tipo", medida: "315/70R22.5", referenciaId: "ref",
  posiciones: [pos("E1_IZQ", 1, "izq"), pos("E1_DER", 1, "der"), pos("E2_IZQ", 2, "izq")],
  intervenciones,
});

const cliente = (error: string | null = null) => {
  const llamadas: any[] = [];
  return {
    llamadas,
    rpc: async (nombre: string, args: any) => {
      llamadas.push({ nombre, args });
      return error ? { data: null, error: { message: error } } : { data: "op-nueva", error: null };
    },
  };
};

beforeEach(() => {
  estado.yaRegistrado = false;
  estado.consultas = [];
  estado.montajes = [{ id: "m1", posicion_id: "p-E1_IZQ" }, { id: "m2", posicion_id: "p-E1_DER" }];
});

describe("registrar el plan en TyreControl", () => {
  it("todo lo que no es cambio va en una sola llamada, con la marca del trabajo", async () => {
    const c = cliente();
    const n = trabajo([
      { codigo: "E1_IZQ", tipo: "pinchazo", zona: "banda", reparacion: "mecha" },
      { codigo: "E1_IZQ", tipo: "presion", barDejada: 9 },
      { codigo: "E1_DER", tipo: "rayar", mmAntes: 5, mmDespues: 8 },
      { codigo: "E1_DER", tipo: "revisar", nota: "corte en el flanco" },
    ]);
    const r = await registrarPlan(c as any, "veh", n, "[OTF-7 T-9]", "[OTF-7 T-9] OTF #7", new Set());
    expect(c.llamadas).toHaveLength(1);
    expect(c.llamadas[0].nombre).toBe("tc_aplicar_plan_trabajo");
    expect(c.llamadas[0].args.p_vehiculo).toBe("veh");
    expect(c.llamadas[0].args.p_acciones).toEqual([
      { tipo: "pinchazo", montaje: "m1", posicion: null, valor: null },
      { tipo: "presion", montaje: "m1", posicion: null, valor: 9 },
      { tipo: "reescultura", montaje: "m2", posicion: null, valor: 8 },
    ]);
    expect(c.llamadas[0].args.p_obs).toContain("[OTF-7 T-9]");
    expect(c.llamadas[0].args.p_obs).toContain("E1 IZQ: reparar pinchazo en la banda · mecha");
    expect(r.operacionId).toBe("op-nueva");
    expect(r.ruedas.every((x) => x.ok)).toBe(true);
    // Lo ya registrado se busca por vehículo, tipo y marca del trabajo.
    expect(estado.consultas[0]).toBe("operaciones_neumaticos:vehiculo_id=veh,tipo_operacion=plan_trabajo,observaciones~%[OTF-7 T-9]%");
  });

  it("al reintentar, si ya se registró, no se vuelve a llamar", async () => {
    estado.yaRegistrado = true;
    const c = cliente();
    const r = await registrarPlan(c as any, "veh", trabajo([{ codigo: "E1_IZQ", tipo: "pinchazo" }]), "[OTF-7 T-9]", "x", new Set());
    expect(c.llamadas).toHaveLength(0);
    expect(r).toMatchObject({ operacionId: "op-vieja", ruedas: [{ codigo: "E1_IZQ", ok: true, que: "pinchazo" }] });
  });

  it("una rueda vacía en TyreControl, o cuyo cambio falló, se apunta como fallo y no se manda", async () => {
    const c = cliente();
    const n = trabajo([
      { codigo: "E2_IZQ", tipo: "presion", barDejada: 9 },
      { codigo: "E1_DER", tipo: "cambio" },
      { codigo: "E1_DER", tipo: "presion", barDejada: 9 },
      { codigo: "E1_IZQ", tipo: "girar" },
    ]);
    const r = await registrarPlan(c as any, "veh", n, "[OTF-7 T-9]", "x", new Set(["E1_DER"]));
    expect(c.llamadas[0].args.p_acciones).toEqual([{ tipo: "giro", montaje: "m1", posicion: null, valor: null }]);
    expect(r.ruedas.filter((x) => !x.ok).map((x) => x.codigo).sort()).toEqual(["E1_DER", "E2_IZQ"]);
  });

  it("si TyreControl lo rechaza, todas las del plan quedan con su error", async () => {
    const c = cliente("Hay dos ruedas asignadas a la misma posicion");
    const r = await registrarPlan(c as any, "veh", trabajo([{ codigo: "E1_IZQ", tipo: "pinchazo" }, { codigo: "E1_DER", tipo: "valvula" }]), "t", "x", new Set());
    expect(r.operacionId).toBeNull();
    expect(r.ruedas).toEqual([
      { codigo: "E1_IZQ", ok: false, que: "pinchazo", error: "Hay dos ruedas asignadas a la misma posicion" },
      { codigo: "E1_DER", ok: false, que: "valvula", error: "Hay dos ruedas asignadas a la misma posicion" },
    ]);
  });

  it("solo revisiones: ni se consulta ni se llama", async () => {
    const c = cliente();
    const r = await registrarPlan(c as any, "veh", trabajo([{ codigo: "E1_IZQ", tipo: "revisar" }]), "t", "x", new Set());
    expect(c.llamadas).toHaveLength(0);
    expect(estado.consultas).toEqual([]);
    expect(r).toEqual({ ruedas: [], operacionId: null });
  });
});
