/**
 * El importador del CheckPoint de punta a punta, contra una base de mentira
 * que hace lo que hace PostgREST y que es lo que lo rompía: CORTAR EN MIL
 * FILAS SIN DAR ERROR.
 *
 * Las pruebas de `leerExistentes` ya cubrían una lectura. Las otras tres del
 * importador se quedaron sin paginar, y dos estaban fallando en producción
 * sin que nada lo dijera. Estas pruebas fallan con aquel código: son la
 * razón de que la base de mentira tenga tope.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FilaCheckpoint, LecturaCheckpoint, VehiculoCheckpoint } from "../../src/modules/tyrecontrol/services/checkpoint.ts";

const { db, fake } = vi.hoisted(() => {
  /** Lo que PostgREST devuelve como mucho, se pida lo que se pida. */
  const TOPE = 1000;
  const tablas = new Map<string, any[]>();
  const cuenta = { ids: 0, upserts: 0, altasIntentadas: [] as string[] };
  const tabla = (t: string) => { if (!tablas.has(t)) tablas.set(t, []); return tablas.get(t)!; };

  class Consulta {
    private op: "select" | "insert" | "upsert" | "update" = "select";
    private filtros: Array<(f: any) => boolean> = [];
    private orden: Array<[string, boolean]> = [];
    private rango: [number, number] | null = null;
    private cuerpo: any = null;
    private conflicto: string[] = [];
    constructor(private t: string) {}

    select() { return this; }
    eq(c: string, v: any) { this.filtros.push((f) => f[c] === v); return this; }
    in(c: string, vs: any[]) { this.filtros.push((f) => vs.includes(f[c])); return this; }
    gte(c: string, v: any) { this.filtros.push((f) => f[c] != null && String(f[c]) >= String(v)); return this; }
    lte(c: string, v: any) { this.filtros.push((f) => f[c] != null && String(f[c]) <= String(v)); return this; }
    not(c: string, _op: string, v: any) { this.filtros.push((f) => f[c] !== v); return this; }
    order(c: string, o?: { ascending?: boolean }) { this.orden.push([c, o?.ascending !== false]); return this; }
    range(a: number, b: number) { this.rango = [a, b]; return this; }
    insert(filas: any) { this.op = "insert"; this.cuerpo = Array.isArray(filas) ? filas : [filas]; return this; }
    upsert(filas: any[], o: { onConflict: string }) {
      this.op = "upsert"; this.cuerpo = filas; this.conflicto = o.onConflict.split(","); return this;
    }
    update(parche: any) { this.op = "update"; this.cuerpo = parche; return this; }

    private ejecutar(): { data: any; error: any } {
      const filas = tabla(this.t);
      if (this.op === "insert") {
        const nuevas: any[] = [];
        for (const f of this.cuerpo) {
          if (this.t === "tc_vehiculos") {
            cuenta.altasIntentadas.push(f.matricula);
            if (filas.some((x) => x.empresa_id === f.empresa_id && x.matricula === f.matricula)) {
              return { data: null, error: { message: 'duplicate key value violates unique constraint "tc_vehiculos_empresa_id_matricula_key"' } };
            }
          }
          const fila = { id: f.id ?? `${this.t}-${String(++cuenta.ids).padStart(7, "0")}`, ...f };
          filas.push(fila); nuevas.push(fila);
        }
        return { data: nuevas, error: null };
      }
      if (this.op === "upsert") {
        for (const f of this.cuerpo) {
          cuenta.upserts++;
          const ya = filas.find((x) => this.conflicto.every((c) => x[c] === f[c]));
          if (ya) Object.assign(ya, f);
          else filas.push({ id: `${this.t}-${String(++cuenta.ids).padStart(7, "0")}`, ...f });
        }
        return { data: null, error: null };
      }
      let r = filas.filter((f) => this.filtros.every((p) => p(f)));
      if (this.op === "update") { for (const f of r) Object.assign(f, this.cuerpo); return { data: null, error: null }; }
      for (const [c, asc] of [...this.orden].reverse()) {
        r = [...r].sort((a, b) => (String(a[c]) < String(b[c]) ? -1 : String(a[c]) > String(b[c]) ? 1 : 0) * (asc ? 1 : -1));
      }
      if (this.rango) r = r.slice(this.rango[0], this.rango[1] + 1);
      // El corte silencioso. Sin esto, estas pruebas no probarían nada.
      return { data: r.slice(0, TOPE), error: null };
    }
    then(bien: (v: any) => any, mal?: (e: any) => any) { return Promise.resolve(this.ejecutar()).then(bien, mal); }
  }

  return {
    db: { tablas, tabla, cuenta, TOPE },
    fake: { from: (t: string) => new Consulta(t) },
  };
});

vi.mock("../supabase.ts", () => ({ supabase: fake }));
// El arco no lee kilómetros; aquí la telemática no contesta nunca.
vi.mock("./kilometrajeRevision.ts", () => ({
  kilometrajeParaRevision: async () => ({ km: null, nota: "sin telemática en la prueba" }),
}));
// El lector del Excel tiene sus propias pruebas: aquí entra ya leído.
vi.mock("../../src/modules/tyrecontrol/services/checkpoint.ts", async (original) => ({
  ...(await original<typeof import("../../src/modules/tyrecontrol/services/checkpoint.ts")>()),
  leerCheckpoint: (lectura: unknown) => lectura,
}));

import { importarCheckpoint } from "./checkpointImport.ts";

const EMPRESA = "emp-1";
const TIPO = "tipo-bus";
const POSICIONES: Array<[string, number, "izq" | "der", "int" | "ext" | null]> = [
  ["E1_IZQ", 1, "izq", null], ["E1_DER", 1, "der", null],
  ["E2_IZQ_EXT", 2, "izq", "ext"], ["E2_IZQ_INT", 2, "izq", "int"],
  ["E2_DER_INT", 2, "der", "int"], ["E2_DER_EXT", 2, "der", "ext"],
];
const DIA = 86_400_000;
const hace = (dias: number) => new Date(Date.now() - dias * DIA);
const fecha = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function vehiculo(matricula: string, activo = true, empresa = EMPRESA) {
  const v = { id: `veh-${matricula}`, matricula, empresa_id: empresa, tipo_vehiculo_id: TIPO, activo };
  db.tabla("tc_vehiculos").push(v);
  return v;
}
/**
 * Sus seis ruedas montadas, todas el mismo día. Sin técnico es un montaje de
 * la carga de inventario; con técnico, uno que alguien hizo ese día. Montar
 * otra vez una posición es un cambio de goma.
 */
function montar(matricula: string, fechaMontaje: string, soloPosicion?: string, tecnico: string | null = null) {
  for (const [codigo] of POSICIONES) {
    if (soloPosicion && codigo !== soloPosicion) continue;
    const ya = db.tabla("tc_montajes_actuales").find((m) => m.vehiculo_id === `veh-${matricula}` && m.posicion_id === `pos-${codigo}`);
    if (ya) { ya.fecha_montaje = fechaMontaje; ya.neumatico_id = `neu-${matricula}-${codigo}-NUEVA`; ya.tecnico_id = tecnico; continue; }
    db.tabla("tc_montajes_actuales").push({
      id: `mon-${matricula}-${codigo}`, vehiculo_id: `veh-${matricula}`, posicion_id: `pos-${codigo}`,
      neumatico_id: `neu-${matricula}-${codigo}`, fecha_montaje: fechaMontaje, tecnico_id: tecnico,
    });
  }
}
/** Una revisión ya guardada, con sus seis mediciones. */
function yaGuardada(matricula: string, medido: Date, n: number) {
  const id = `rev-${matricula}-${String(n).padStart(5, "0")}`;
  db.tabla("revisiones_vehiculo").push({
    id, empresa_id: EMPRESA, vehiculo_id: `veh-${matricula}`, fecha_revision: fecha(medido),
    estado_revision: "completada", medido_at: medido.toISOString(),
  });
  return id;
}
/** El informe del arco, ya leído: cada vehículo con sus seis ruedas. */
function informe(vehiculos: Array<{ matricula: string; medido: Date }>, sinMedir: string[] = []): any {
  const filas: FilaCheckpoint[] = [];
  const vs: VehiculoCheckpoint[] = [];
  for (const v of vehiculos) {
    vs.push({ matricula: v.matricula, idFlota: null, tipoCheckpoint: "BUS 2x4", ejes: [2, 4], medida: null, medidoAt: v.medido, ruedasMedidas: 6 });
    for (const [codigoPosicion, eje, lado, interiorExterior] of POSICIONES) {
      filas.push({
        matricula: v.matricula, idFlota: null, tipoCheckpoint: "BUS 2x4", ejes: [2, 4],
        codigoPosicion, eje, lado, interiorExterior, medidoAt: v.medido, profundidadMm: 9.5, presionBar: 8.2,
      });
    }
  }
  const lectura: LecturaCheckpoint = { filas, vehiculos: vs, sinMedir, avisos: [] };
  return lectura;
}

beforeEach(() => {
  db.tablas.clear();
  db.cuenta.ids = 0; db.cuenta.upserts = 0; db.cuenta.altasIntentadas = [];
  db.tabla("tc_tipos_vehiculo").push({ id: TIPO, nombre: "autobus", configuracion_ejes: "2x4", activo: true });
  POSICIONES.forEach(([codigo, eje, lado, io], i) => db.tabla("tc_posiciones_vehiculo").push({
    id: `pos-${codigo}`, tipo_vehiculo_id: TIPO, codigo_posicion: codigo, eje, lado, interior_exterior: io,
    orden_visual: i, activo: true,
  }));
});

describe("lo ya cargado no se vuelve a escribir", () => {
  it("EL FALLO: con miles de revisiones guardadas, la última medición sigue contando como ya cargada", async () => {
    // Cinco autobuses con 400 pasadas cada uno: 2.000 revisiones, el doble de
    // lo que la base devuelve de una vez. La más reciente de cada uno es la
    // última que se guardó, o sea la que queda FUERA del corte.
    const ultima = hace(1);
    const flota = ["AAA", "BBB", "CCC", "DDD", "EEE"];
    for (const m of flota) { vehiculo(m); montar(m, "2026-01-01"); }
    for (let n = 399; n >= 0; n--) for (const m of flota) yaGuardada(m, new Date(ultima.getTime() - n * DIA), 399 - n);
    expect(db.tabla("revisiones_vehiculo").length).toBeGreaterThan(db.TOPE);

    const r = await importarCheckpoint(informe(flota.map((matricula) => ({ matricula, medido: ultima }))));

    expect(r.yaCargados).toEqual(flota);
    expect(r.revisiones).toBe(0);
    expect(r.mediciones).toBe(0);
    expect(db.cuenta.upserts).toBe(0);   // antes: 30 mediciones reescritas, cada día
  });

  it("y una medición nueva de verdad entra, con su neumático", async () => {
    const flota = ["AAA", "BBB"];
    const ayer = hace(1);
    for (const m of flota) { vehiculo(m); montar(m, "2026-01-01"); }
    // 1.400 revisiones guardadas; la más reciente de cada uno es la de ayer.
    for (let n = 699; n >= 0; n--) for (const m of flota) yaGuardada(m, new Date(ayer.getTime() - n * DIA), 699 - n);

    // AAA ha vuelto a pasar hace un rato; BBB no: el informe repite la de ayer.
    const r = await importarCheckpoint(informe([{ matricula: "AAA", medido: hace(0.1) }, { matricula: "BBB", medido: ayer }]));

    expect(r.revisiones).toBe(1);
    expect(r.mediciones).toBe(6);
    expect(r.yaCargados).toEqual(["BBB"]);
    const detalles = db.tabla("revisiones_neumaticos_detalle");
    expect(detalles).toHaveLength(6);
    expect(detalles.every((d) => d.neumatico_id?.startsWith("neu-AAA-"))).toBe(true);
    expect(detalles.every((d) => d.metodo_profundidad === "checkpoint")).toBe(true);
  });
});

describe("cada medición, colgada de su neumático", () => {
  it("EL FALLO: con más de mil ruedas montadas, ninguna medición se queda sin neumático", async () => {
    // 180 autobuses de seis ruedas: 1.080 montajes para un solo lote.
    const flota = Array.from({ length: 180 }, (_, i) => `B${String(i).padStart(4, "0")}`);
    for (const m of flota) { vehiculo(m); montar(m, "2026-01-01"); }
    expect(db.tabla("tc_montajes_actuales").length).toBeGreaterThan(db.TOPE);

    const r = await importarCheckpoint(informe(flota.map((matricula) => ({ matricula, medido: hace(1) }))));

    expect(r.mediciones).toBe(1080);
    const sinNeumatico = db.tabla("revisiones_neumaticos_detalle").filter((d) => d.neumatico_id == null);
    expect(sinNeumatico).toHaveLength(0);   // antes: las 80 de fuera del corte
  });

  it("EL FALLO: una medición anterior al montaje no se cuelga de la goma nueva", async () => {
    vehiculo("AAA");
    montar("AAA", "2026-01-01");
    // Un técnico cambió la delantera izquierda hace tres días; el arco no ha
    // vuelto a medir al autobús desde hace diez. El informe repite aquella
    // medición.
    montar("AAA", fecha(hace(3)), "E1_IZQ", "tecnico-1");

    await importarCheckpoint(informe([{ matricula: "AAA", medido: hace(10) }]));

    const detalles = db.tabla("revisiones_neumaticos_detalle");
    expect(detalles).toHaveLength(6);
    const delantera = detalles.find((d) => d.posicion_id === "pos-E1_IZQ");
    expect(delantera.neumatico_id).toBeNull();          // la medida era de la goma anterior
    expect(delantera.profundidad_mm).toBe(9.5);         // pero la medición no se pierde
    expect(detalles.filter((d) => d.neumatico_id != null)).toHaveLength(5);
  });
});

describe("lo que salió al día siguiente: la segunda pasada del día", () => {
  /** Un autobús con la pasada de las 8:00 de ayer ya cargada, con sus seis mediciones. */
  function conLaDeLasOcho() {
    vehiculo("AAA"); montar("AAA", "2026-01-01");
    const ayer = hace(1);
    const las8 = new Date(ayer); las8.setHours(8, 0, 0, 0);
    const las18 = new Date(ayer); las18.setHours(18, 0, 0, 0);
    const rev = yaGuardada("AAA", las8, 1);
    for (const [codigo] of POSICIONES) {
      db.tabla("revisiones_neumaticos_detalle").push({
        id: `det-${codigo}`, revision_id: rev, empresa_id: EMPRESA, vehiculo_id: "veh-AAA", posicion_id: `pos-${codigo}`,
        neumatico_id: `neu-AAA-${codigo}`, profundidad_mm: 9.9, presion_bar: 8.5,
        metodo_profundidad: "checkpoint", metodo_presion: "checkpoint",
      });
    }
    return { las18 };
  }
  const delantera = () => db.tabla("revisiones_neumaticos_detalle").find((d) => d.posicion_id === "pos-E1_IZQ");

  it("EL FALLO: la segunda pasada se escribe UNA vez, no en cada importación", async () => {
    const { las18 } = conLaDeLasOcho();
    const elInforme = () => informe([{ matricula: "AAA", medido: las18 }]);

    const primera = await importarCheckpoint(elInforme());
    expect(primera.mediciones).toBe(6);                       // los valores de las 18:00 pisan los de las 8:00
    expect(delantera().profundidad_mm).toBe(9.5);
    expect(db.tabla("revisiones_vehiculo")).toHaveLength(1);  // sigue siendo una revisión por día

    db.cuenta.upserts = 0;
    const segunda = await importarCheckpoint(elInforme());    // al día siguiente, el mismo informe
    const tercera = await importarCheckpoint(elInforme());
    expect(segunda.mediciones).toBe(0);                       // antes: 6, y 6, y 6…
    expect(tercera.mediciones).toBe(0);
    expect(db.cuenta.upserts).toBe(0);
  });

  it("EL FALLO: reescribir no le cambia el neumático a una medición, aunque la goma se cambie después", async () => {
    const { las18 } = conLaDeLasOcho();
    await importarCheckpoint(informe([{ matricula: "AAA", medido: las18 }]));
    expect(delantera().neumatico_id).toBe("neu-AAA-E1_IZQ");

    // Hoy un técnico cambia esa rueda. El informe de mañana repite la misma
    // medición de ayer.
    montar("AAA", fecha(hace(0)), "E1_IZQ", "tecnico-1");
    await importarCheckpoint(informe([{ matricula: "AAA", medido: las18 }]));

    // Ni pasa a la goma nueva ni se queda sin goma: era de la que era.
    expect(delantera().neumatico_id).toBe("neu-AAA-E1_IZQ");
  });

  it("EL FALLO: una medición anterior a la carga de inventario conserva su neumático", async () => {
    // Montajes de inventario (sin técnico) registrados hace 100 días; la
    // última medición del arco es de hace 200 y vuelve en cada informe.
    vehiculo("AAA"); montar("AAA", fecha(hace(100)));

    await importarCheckpoint(informe([{ matricula: "AAA", medido: hace(200) }]));

    const detalles = db.tabla("revisiones_neumaticos_detalle");
    expect(detalles).toHaveLength(6);
    expect(detalles.every((d) => d.neumatico_id?.startsWith("neu-AAA-"))).toBe(true);
  });

  it("la que se quedó sin neumático lo recupera sola en la siguiente importación", async () => {
    const { las18 } = conLaDeLasOcho();
    await importarCheckpoint(informe([{ matricula: "AAA", medido: las18 }]));
    // Como las que rompió la importación del 4/12: guardada, pero sin goma.
    delantera().neumatico_id = null;

    const r = await importarCheckpoint(informe([{ matricula: "AAA", medido: las18 }]));

    expect(r.mediciones).toBe(1);                              // solo esa
    expect(delantera().neumatico_id).toBe("neu-AAA-E1_IZQ");
  });
});

describe("los vehículos, todos", () => {
  it("EL FALLO: con más de mil vehículos activos, el de fuera del corte se reconoce", async () => {
    for (let i = 0; i < 1100; i++) vehiculo(`V${String(i).padStart(4, "0")}`);
    montar("V1050", "2026-01-01");

    const r = await importarCheckpoint(informe([{ matricula: "V1050", medido: hace(1) }]));

    expect(db.cuenta.altasIntentadas).toEqual([]);   // antes: se intentaba dar de alta y chocaba
    expect(r.avisos).toEqual([]);
    expect(r.revisiones).toBe(1);
    expect(r.mediciones).toBe(6);
  });
});

describe("los que el arco mide y no están entre los activos", () => {
  it("EL FALLO: el dado de baja ni se da de alta ni avisa cada día; el nuevo sí se crea", async () => {
    vehiculo("AAA"); montar("AAA", "2026-01-01");
    vehiculo("VIEJO", false);     // de baja, medido por última vez hace un año
    vehiculo("CIRCULA", false);   // de baja, pero el arco lo midió ayer

    const r = await importarCheckpoint(informe([
      { matricula: "AAA", medido: hace(1) },
      { matricula: "VIEJO", medido: hace(400) },
      { matricula: "CIRCULA", medido: hace(1) },
      { matricula: "NUEVO", medido: hace(1) },
    ]));

    expect(db.cuenta.altasIntentadas).toEqual(["NUEVO"]);
    expect(r.altas).toEqual(["NUEVO"]);
    expect(r.deBaja.map((v) => v.matricula)).toEqual(["CIRCULA", "VIEJO"]);
    expect(r.deBaja.find((v) => v.matricula === "VIEJO")?.medido).toBe(fecha(hace(400)));
    // Ni un «duplicate key»: ese era el aviso que se repetía a diario.
    expect(r.avisos.join("\n")).not.toMatch(/duplicate key|no se ha podido dar de alta/);
    // Solo avisa el que sigue circulando.
    expect(r.avisos).toHaveLength(1);
    expect(r.avisos[0]).toMatch(/^CIRCULA: está dado de baja, pero el arco lo midió el /);
    // Y las mediciones de los de baja no se cargan.
    const cargados = new Set(db.tabla("revisiones_vehiculo").map((x) => x.vehiculo_id));
    expect([...cargados].sort()).toEqual(["veh-AAA", db.tabla("tc_vehiculos").find((v) => v.matricula === "NUEVO").id].sort());
  });

  it("de baja en OTRA empresa no impide el alta en esta, como hasta ahora", async () => {
    vehiculo("AAA"); montar("AAA", "2026-01-01");
    vehiculo("XXX", false, "emp-otra");

    const r = await importarCheckpoint(informe([{ matricula: "AAA", medido: hace(1) }, { matricula: "XXX", medido: hace(1) }]));

    expect(r.altas).toEqual(["XXX"]);
    expect(r.deBaja).toEqual([]);
  });

  it("las matrículas sin medir pasan tal cual al resultado, para el registro", async () => {
    vehiculo("AAA"); montar("AAA", "2026-01-01");
    const r = await importarCheckpoint(informe([{ matricula: "AAA", medido: hace(1) }], ["5871NMK", "5872NMK"]));
    expect(r.sinMedir).toEqual(["5871NMK", "5872NMK"]);
  });
});
