import { describe, expect, it } from "vitest";
import {
  leerEntero, leerUltimasMediciones, lotesPorFecha, medicionesAEscribir, neumaticoMedido, repartirDesconocidos,
  ultimaDelInforme, type MedicionGuardada,
} from "./checkpointCarga";

const dia = (iso: string) => new Date(iso);

describe("leerEntero", () => {
  /** Una «tabla» de n filas servida a páginas, apuntando qué se pidió. */
  function tabla(n: number) {
    const pedidas: Array<[number, number]> = [];
    const traer = async (desde: number, hasta: number) => {
      pedidas.push([desde, hasta]);
      return Array.from({ length: Math.max(0, Math.min(n, hasta + 1) - desde) }, (_, i) => desde + i);
    };
    return { traer, pedidas };
  }

  it("cabe en una página: una sola petición", async () => {
    const t = tabla(3);
    expect(await leerEntero(t.traer, "x", { pagina: 5 })).toEqual([0, 1, 2]);
    expect(t.pedidas).toEqual([[0, 4]]);
  });

  it("más de una página: se recorren TODAS, que es el fallo que esto arregla", async () => {
    const t = tabla(12);
    expect(await leerEntero(t.traer, "x", { pagina: 5 })).toHaveLength(12);
    expect(t.pedidas).toEqual([[0, 4], [5, 9], [10, 14]]);
  });

  it("una página exactamente llena pide la siguiente y no se queda corta", async () => {
    const t = tabla(10);
    expect(await leerEntero(t.traer, "x", { pagina: 5 })).toHaveLength(10);
    expect(t.pedidas).toHaveLength(3);   // la tercera vuelve vacía: ahí se sabe que no hay más
  });

  it("si no se llega al final, LANZA en vez de devolver la lista a medias", async () => {
    const t = tabla(1000);
    await expect(leerEntero(t.traer, "los vehículos", { pagina: 5, maximo: 20 }))
      .rejects.toThrow(/Demasiadas filas al leer los vehículos/);
  });

  it("vacía: no hay nada y no pasa nada", async () => {
    expect(await leerEntero(tabla(0).traer, "x")).toEqual([]);
  });
});

describe("lotesPorFecha", () => {
  const v = (iso: string) => ({ primera: dia(iso) });

  it("los de fechas parecidas van juntos", () => {
    const lotes = lotesPorFecha([v("2026-12-02"), v("2026-12-01"), v("2026-11-28")], 200, 14);
    expect(lotes).toHaveLength(1);
  });

  it("uno medido hace meses NO arrastra a los recientes: va en su lote", () => {
    const lotes = lotesPorFecha([v("2026-12-02"), v("2026-12-01"), v("2026-03-10"), v("2026-03-05")], 200, 14);
    expect(lotes.map((l) => l.length)).toEqual([2, 2]);
  });

  it("la distancia se mide desde el primero del lote, no desde el anterior", () => {
    // 1, 10 y 19 de diciembre: de dos en dos distan 9 días, pero el tercero
    // está a 18 del primero.
    const lotes = lotesPorFecha([v("2026-12-19"), v("2026-12-10"), v("2026-12-01")], 200, 14);
    expect(lotes.map((l) => l.length)).toEqual([2, 1]);
  });

  it("tampoco pasa del máximo por lote", () => {
    const muchos = Array.from({ length: 5 }, () => v("2026-12-02"));
    expect(lotesPorFecha(muchos, 2, 14).map((l) => l.length)).toEqual([2, 2, 1]);
  });

  it("sin vehículos no hay lotes", () => {
    expect(lotesPorFecha([], 200, 14)).toEqual([]);
  });
});

describe("leerUltimasMediciones", () => {
  const ids = new Map([["AAA", "id-a"], ["BBB", "id-b"], ["CCC", "id-c"]]);

  /** Una base de mentira: filtra por vehículo y por fecha, y pagina. */
  function base(guardadas: MedicionGuardada[]) {
    const consultas: Array<{ vehIds: string[]; desdeIso: string }> = [];
    const consultar = async (vehIds: string[], desdeIso: string, desde: number, hasta: number) => {
      if (desde === 0) consultas.push({ vehIds, desdeIso });
      return guardadas
        .filter((g) => vehIds.includes(g.vehiculo_id) && g.medido_at != null && g.medido_at >= desdeIso)
        .slice(desde, hasta + 1);
    };
    return { consultar, consultas };
  }

  it("devuelve la última guardada de cada vehículo", async () => {
    const b = base([
      { vehiculo_id: "id-a", medido_at: "2026-12-01T08:00:00.000Z" },
      { vehiculo_id: "id-a", medido_at: "2026-12-02T08:00:00.000Z" },
    ]);
    const u = await leerUltimasMediciones([{ matricula: "AAA", medidoAt: dia("2026-12-01T07:00:00Z") }], ids, b.consultar);
    expect(u.get("AAA")?.toISOString()).toBe("2026-12-02T08:00:00.000Z");
  });

  it("EL FALLO: con más revisiones que una página, la última sigue saliendo", async () => {
    // 1.200 revisiones del mismo vehículo; la más reciente es la última fila.
    const muchas: MedicionGuardada[] = Array.from({ length: 1200 }, (_, i) => ({
      vehiculo_id: "id-a", medido_at: new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString(),
    }));
    const b = base(muchas);
    const u = await leerUltimasMediciones([{ matricula: "AAA", medidoAt: dia("2026-01-01T00:00:00Z") }], ids, b.consultar);
    expect(u.get("AAA")?.toISOString()).toBe(muchas[1199].medido_at);
  });

  it("se pregunta DESDE la medición del informe, no toda la historia", async () => {
    const b = base([]);
    await leerUltimasMediciones([
      { matricula: "AAA", medidoAt: dia("2026-12-02T10:00:05Z") },
      { matricula: "AAA", medidoAt: dia("2026-12-02T10:00:01Z") },   // otra rueda, cuatro segundos antes
    ], ids, b.consultar);
    expect(b.consultas).toEqual([{ vehIds: ["id-a"], desdeIso: "2026-12-02T10:00:01.000Z" }]);
  });

  it("un vehículo antiguo se pregunta aparte, con su fecha, y no ensancha la de los recientes", async () => {
    const b = base([]);
    await leerUltimasMediciones([
      { matricula: "AAA", medidoAt: dia("2026-12-02T10:00:00Z") },
      { matricula: "BBB", medidoAt: dia("2026-12-01T10:00:00Z") },
      { matricula: "CCC", medidoAt: dia("2025-08-25T10:00:00Z") },
    ], ids, b.consultar);
    expect(b.consultas).toEqual([
      { vehIds: ["id-a", "id-b"], desdeIso: "2026-12-01T10:00:00.000Z" },
      { vehIds: ["id-c"], desdeIso: "2025-08-25T10:00:00.000Z" },
    ]);
  });

  it("del que no hay nada guardado desde entonces no dice nada: su medición es nueva", async () => {
    const b = base([{ vehiculo_id: "id-a", medido_at: "2026-11-01T08:00:00.000Z" }]);   // anterior a la del informe
    const u = await leerUltimasMediciones([{ matricula: "AAA", medidoAt: dia("2026-12-02T10:00:00Z") }], ids, b.consultar);
    expect(u.has("AAA")).toBe(false);
  });

  it("los que no conocemos y las ruedas sin momento no se preguntan", async () => {
    const b = base([]);
    const u = await leerUltimasMediciones([
      { matricula: "ZZZ", medidoAt: dia("2026-12-02T10:00:00Z") },
      { matricula: "AAA", medidoAt: null },
    ], ids, b.consultar);
    expect(b.consultas).toEqual([]);
    expect(u.size).toBe(0);
  });

  it("si un lote no se puede leer entero, LANZA", async () => {
    const muchas: MedicionGuardada[] = Array.from({ length: 50 }, () => ({ vehiculo_id: "id-a", medido_at: "2026-12-02T10:00:00.000Z" }));
    await expect(leerUltimasMediciones(
      [{ matricula: "AAA", medidoAt: dia("2026-12-01T00:00:00Z") }], ids, base(muchas).consultar, { pagina: 5, maximo: 20 },
    )).rejects.toThrow(/Demasiadas filas/);
  });
});

describe("neumaticoMedido", () => {
  const TEC = "tecnico-1";

  it("montado antes de medir: la medición es suya", () => {
    expect(neumaticoMedido({ neumatico_id: "n1", fecha_montaje: "2026-08-10", tecnico_id: TEC }, "2026-12-02")).toBe("n1");
  });

  it("EL FALLO: lo montó un técnico DESPUÉS de medir, la medición era de la goma anterior", () => {
    expect(neumaticoMedido({ neumatico_id: "nueva", fecha_montaje: "2026-11-02", tecnico_id: TEC }, "2026-10-14")).toBeNull();
  });

  it("EL OTRO FALLO: en un montaje de inventario la fecha es la del registro, y no desmiente nada", () => {
    // Sin técnico: nadie montó nada el 10/08, se apuntó lo que el autobús ya
    // llevaba. Una medición de junio es de esa misma goma.
    expect(neumaticoMedido({ neumatico_id: "n1", fecha_montaje: "2026-08-10", tecnico_id: null }, "2026-06-15")).toBe("n1");
    expect(neumaticoMedido({ neumatico_id: "n1", fecha_montaje: "2026-08-10" }, "2026-06-15")).toBe("n1");
  });

  it("el mismo día cuenta como suya: la fecha no da para más", () => {
    expect(neumaticoMedido({ neumatico_id: "n1", fecha_montaje: "2026-12-02", tecnico_id: TEC }, "2026-12-02")).toBe("n1");
  });

  it("vale que el montaje venga con hora", () => {
    expect(neumaticoMedido({ neumatico_id: "n1", fecha_montaje: "2026-12-02T09:30:00+00:00", tecnico_id: TEC }, "2026-12-02")).toBe("n1");
    expect(neumaticoMedido({ neumatico_id: "n1", fecha_montaje: "2026-12-03T00:10:00+00:00", tecnico_id: TEC }, "2026-12-02")).toBeNull();
  });

  it("sin fecha de montaje no se puede dudar: se cuelga, como siempre", () => {
    expect(neumaticoMedido({ neumatico_id: "n1", fecha_montaje: null, tecnico_id: TEC }, "2026-12-02")).toBe("n1");
  });

  it("sin nada montado no hay neumático", () => {
    expect(neumaticoMedido(undefined, "2026-12-02")).toBeNull();
    expect(neumaticoMedido(null, "2026-12-02")).toBeNull();
  });
});

describe("medicionesAEscribir", () => {
  const cand = (pos: string, neumatico: string | null, prof: number | null = 9.5, pres: number | null = 8.2) =>
    ({ revision_id: "rev-1", posicion_id: pos, neumatico_id: neumatico, profundidad_mm: prof, presion_bar: pres, otro: "se conserva" });
  const ya = (pos: string, neumatico: string | null, prof: number | string | null = 9.5, pres: number | string | null = 8.2) =>
    ({ revision_id: "rev-1", posicion_id: pos, neumatico_id: neumatico, profundidad_mm: prof, presion_bar: pres });

  it("lo que no estaba guardado se escribe tal cual", () => {
    const r = medicionesAEscribir([cand("p1", "A")], []);
    expect(r.escribir).toEqual([cand("p1", "A")]);
    expect(r.sinCambios).toBe(0);
  });

  it("EL FALLO: lo que ya está guardado igual NO se vuelve a escribir", () => {
    const r = medicionesAEscribir([cand("p1", "A"), cand("p2", "B")], [ya("p1", "A"), ya("p2", "B")]);
    expect(r.escribir).toEqual([]);
    expect(r.sinCambios).toBe(2);
  });

  it("los números iguales lo son aunque la base los devuelva como texto", () => {
    expect(medicionesAEscribir([cand("p1", "A", 9.5, 8.2)], [ya("p1", "A", "9.50", "8.2")]).escribir).toEqual([]);
    expect(medicionesAEscribir([cand("p1", "A", null, 8.2)], [ya("p1", "A", null, 8.2)]).escribir).toEqual([]);
  });

  it("EL FALLO: guardada igual pero la goma se cambió después: ni se escribe ni se le cambia el neumático", () => {
    // El informe repite la medición; lo que hay montado hoy es otra goma (B),
    // o ya no se puede saber (null). La medición era y sigue siendo de A.
    expect(medicionesAEscribir([cand("p1", "B")], [ya("p1", "A")])).toEqual({ escribir: [], sinCambios: 1 });
    expect(medicionesAEscribir([cand("p1", null)], [ya("p1", "A")])).toEqual({ escribir: [], sinCambios: 1 });
  });

  it("la segunda pasada del día cambia los VALORES y deja el neumático que había", () => {
    const r = medicionesAEscribir([cand("p1", "B", 9.1, 8.0)], [ya("p1", "A", 9.5, 8.2)]);
    expect(r.escribir).toEqual([{ ...cand("p1", "A", 9.1, 8.0) }]);
  });

  it("la que estaba SIN neumático y ahora se sabe de cuál es, se completa", () => {
    const r = medicionesAEscribir([cand("p1", "A")], [ya("p1", null)]);
    expect(r.escribir).toEqual([cand("p1", "A")]);
    expect(r.sinCambios).toBe(0);
  });

  it("sin neumático antes y sin neumático ahora, e igual: no se toca", () => {
    expect(medicionesAEscribir([cand("p1", null)], [ya("p1", null)])).toEqual({ escribir: [], sinCambios: 1 });
  });

  it("cada medición se compara con la SUYA: misma posición de otra revisión no cuenta", () => {
    const otra = { revision_id: "rev-2", posicion_id: "p1", neumatico_id: "Z", profundidad_mm: 9.5, presion_bar: 8.2 };
    expect(medicionesAEscribir([cand("p1", "A")], [otra]).escribir).toEqual([cand("p1", "A")]);
  });

  it("deja pasar los demás campos de la medición sin tocarlos", () => {
    const r = medicionesAEscribir([cand("p1", "B", 9.1, 8.0)], [ya("p1", "A")]);
    expect(r.escribir[0].otro).toBe("se conserva");
  });
});

describe("repartirDesconocidos", () => {
  const ahora = new Date(2026, 11, 3, 13, 35);   // 3/12/2026, hora local
  const local = (a: number, m: number, d: number) => new Date(a, m - 1, d, 8, 0);

  it("el que no existe se da de alta, como siempre", () => {
    const r = repartirDesconocidos([{ matricula: "NUEVO" }], new Set(), new Map(), ahora);
    expect(r.aCrear).toEqual([{ matricula: "NUEVO" }]);
    expect(r.deBaja).toEqual([]);
    expect(r.avisos).toEqual([]);
  });

  it("EL FALLO: el que está de baja NO se intenta dar de alta, ni avisa cada día", () => {
    // Medido hace más de un año: el informe solo repite su última medición.
    const r = repartirDesconocidos(
      [{ matricula: "0570FSW" }], new Set(["0570FSW"]), new Map([["0570FSW", local(2025, 9, 21)]]), ahora,
    );
    expect(r.aCrear).toEqual([]);
    expect(r.deBaja).toEqual([{ matricula: "0570FSW", medido: "2025-09-21" }]);
    expect(r.avisos).toEqual([]);
  });

  it("de baja pero medido esta semana: eso sí es noticia", () => {
    const r = repartirDesconocidos(
      [{ matricula: "5192GTN" }], new Set(["5192GTN"]), new Map([["5192GTN", local(2026, 12, 1)]]), ahora,
    );
    expect(r.aCrear).toEqual([]);
    expect(r.deBaja).toEqual([{ matricula: "5192GTN", medido: "2026-12-01" }]);
    expect(r.avisos).toHaveLength(1);
    expect(r.avisos[0]).toContain("5192GTN: está dado de baja, pero el arco lo midió el 01/12/2026");
  });

  it("el aviso se apaga solo a los siete días de no pasar", () => {
    const m = (d: Date) => repartirDesconocidos([{ matricula: "X" }], new Set(["X"]), new Map([["X", d]]), ahora).avisos.length;
    expect(m(new Date(2026, 10, 27, 13, 35))).toBe(1);   // seis días justos
    expect(m(new Date(2026, 10, 25, 8, 0))).toBe(0);     // ocho días
  });

  it("mezclados: cada uno a lo suyo, y la lista de bajas sale ordenada", () => {
    const r = repartirDesconocidos(
      [{ matricula: "ZZZ" }, { matricula: "NUEVO" }, { matricula: "AAA" }],
      new Set(["ZZZ", "AAA"]), new Map([["ZZZ", local(2025, 1, 1)], ["AAA", local(2025, 1, 2)]]), ahora,
    );
    expect(r.aCrear.map((v) => v.matricula)).toEqual(["NUEVO"]);
    expect(r.deBaja.map((v) => v.matricula)).toEqual(["AAA", "ZZZ"]);
  });

  it("de baja y sin fecha de medición: a la lista, sin aviso y sin romperse", () => {
    const r = repartirDesconocidos([{ matricula: "X" }], new Set(["X"]), new Map(), ahora);
    expect(r.deBaja).toEqual([{ matricula: "X", medido: "" }]);
    expect(r.avisos).toEqual([]);
  });
});

describe("ultimaDelInforme", () => {
  it("se queda con la rueda medida más tarde de cada vehículo", () => {
    const m = ultimaDelInforme([
      { matricula: "AAA", medidoAt: dia("2026-12-02T10:00:01Z") },
      { matricula: "AAA", medidoAt: dia("2026-12-02T10:00:05Z") },
      { matricula: "BBB", medidoAt: null },
    ]);
    expect(m.get("AAA")?.toISOString()).toBe("2026-12-02T10:00:05.000Z");
    expect(m.has("BBB")).toBe(false);
  });
});
