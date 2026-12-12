/**
 * La sincronización mensual, con el proveedor y la base fingidos.
 *
 * Lo que se fija es lo que separa una sincronización que cuida al proveedor de
 * una que lo tumba: varios vehículos por petición, un mes por ventana, no
 * volver a pedir lo cerrado, seguir tras un lote que falla y PARAR cuando la
 * credencial está rechazada. Y que lo que se guarda es idempotente: la misma
 * fila, no una nueva.
 */

import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("../../connectors/ConnectorRegistry.ts", () => ({ resolveTelematicsConnectors: vi.fn() }));
vi.mock("../../infrastructure/repositories.ts", () => ({
  listVehicleMappings: vi.fn(),
  listVehiclesWithClosedMonth: vi.fn(),
  mapFinalOdometersOfMonth: vi.fn(),
  nextCorrelationId: vi.fn(async () => "COR-1"),
  upsertMonthlyMileage: vi.fn(),
  upsertSyncState: vi.fn(),
}));
vi.mock("../../infrastructure/ritmo.ts", async () => {
  const real: any = await vi.importActual("../../infrastructure/ritmo.ts");
  const turnos: Array<number | undefined> = [];
  return {
    ...real,
    // El limitador de verdad ya tiene sus pruebas; aquí solo interesa QUÉ se
    // le pide, no que duerma. Salvo cuando la prueba pone su propio doble.
    limitadorDe: vi.fn((_clave: string, ritmo?: any) => ({
      ritmo,
      turno: async (esperaMaximaMs?: number) => { turnos.push(esperaMaximaMs); },
    })),
    __turnos: turnos,
  };
});

const { resolveTelematicsConnectors } = await import("../../connectors/ConnectorRegistry.ts");
const { listVehicleMappings, listVehiclesWithClosedMonth, mapFinalOdometersOfMonth, upsertMonthlyMileage, upsertSyncState } =
  await import("../../infrastructure/repositories.ts");
const { IntegrationError } = await import("../../domain/errors.ts");
const { syncMonthlyMileage, mesesQueTocan, entidadSyncDe } = await import("./MonthlyMileageSyncService.ts");

const AHORA = new Date("2026-09-12T10:00:00Z");

/** Enlaces v1..vN ↔ E1..EN. */
function enlaces(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: i + 1, tenant_id: "empresa-A", entity_type: "vehicle", system: "movertis", account_key: "buses",
    mobilink_id: `v${i + 1}`, external_code: `E${i + 1}`, active: true, metadata: null,
  }));
}

/** Un conector que resume lo que se le pida, o revienta. */
function cuenta(opciones: {
  config?: Record<string, unknown>;
  responder?: (ids: string[], w: { from: Date; to: Date }) => any[];
  fallo?: unknown;
  sinCapacidad?: boolean;
}) {
  const llamadas: Array<{ ids: string[]; from: Date; to: Date }> = [];
  const connector: any = opciones.sinCapacidad ? {} : {
    getTripSummary: vi.fn(async (_ctx: any, ids: string[], w: { from: Date; to: Date }) => {
      llamadas.push({ ids, from: w.from, to: w.to });
      if (opciones.fallo) throw opciones.fallo;
      return (opciones.responder ?? ((ids2) => ids2.map((id) => ({
        provider: "movertis", accountKey: "buses", providerVehicleId: id, window: w, distanceKm: 100,
      }))))(ids, w);
    }),
  };
  vi.mocked(resolveTelematicsConnectors).mockResolvedValue([{
    key: "movertis", accountKey: "buses", nombre: "Autobuses", usingDefault: false,
    config: opciones.config ?? {}, connector,
  }] as any);
  return llamadas;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listVehiclesWithClosedMonth).mockResolvedValue(new Set());
  vi.mocked(mapFinalOdometersOfMonth).mockResolvedValue(new Map());
  vi.mocked(upsertMonthlyMileage).mockResolvedValue(undefined);
  vi.mocked(upsertSyncState).mockResolvedValue(undefined);
});

describe("lotes y ventanas", () => {
  it("agrupa varios vehículos en UNA petición, según el tamaño configurado", async () => {
    const llamadas = cuenta({ config: { unidadesPorPeticion: 10 } });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(23) as any);

    const r = await syncMonthlyMileage({
      tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA,
    });

    expect(llamadas.map((l) => l.ids.length)).toEqual([10, 10, 3]);
    expect(r.cuentas[0].peticiones).toBe(3);
    expect(r.cuentas[0].lotes).toBe(3);
    expect(r.cuentas[0].vehiculosProcesados).toBe(23);
  });

  it("sin configurar, 25 por petición; con un valor absurdo, tope de 100", async () => {
    const l1 = cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(30) as any);
    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });
    expect(l1.map((l) => l.ids.length)).toEqual([25, 5]);

    const l2 = cuenta({ config: { unidadesPorPeticion: 5000 } });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(150) as any);
    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });
    expect(l2.map((l) => l.ids.length)).toEqual([100, 50]);
  });

  it("cada mes es UNA ventana, cortada en la zona de la cuenta", async () => {
    const llamadas = cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);

    await syncMonthlyMileage({
      tenantId: "empresa-A", forzar: true,
      meses: [{ year: 2026, month: 1 }, { year: 2026, month: 2 }, { year: 2026, month: 3 }], ahora: AHORA,
    });

    expect(llamadas).toHaveLength(3);
    expect(llamadas[0].from.toISOString()).toBe("2025-12-31T23:00:00.000Z");
    expect(llamadas[0].to.toISOString()).toBe("2026-01-31T23:00:00.000Z");
    // Nunca un rango de tres meses: cada llamada dura como mucho un mes.
    for (const l of llamadas) {
      expect(l.to.getTime() - l.from.getTime()).toBeLessThanOrEqual(31 * 24 * 3_600_000 + 3_600_000);
    }
  });

  it("respeta la zona horaria de la config de la cuenta", async () => {
    const llamadas = cuenta({ config: { zonaHoraria: "UTC" } });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);
    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });
    expect(llamadas[0].from.toISOString()).toBe("2026-09-01T00:00:00.000Z");
  });

  it("el ritmo sale de la config de la cuenta: se puede bajar sin desplegar", async () => {
    cuenta({ config: { ritmo: { maximo: 1, ventanaMs: 300_000 }, unidadesPorPeticion: 20 } });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(20) as any);
    const ritmo: any = await import("../../infrastructure/ritmo.ts");

    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });

    expect(vi.mocked(ritmo.limitadorDe).mock.calls[0][1]).toEqual({ maximo: 1, ventanaMs: 300_000 });
    expect(r.cuentas[0].ritmo).toEqual({ maximo: 1, ventanaMs: 300_000 });
    expect(r.cuentas[0].unidadesPorPeticion).toBe(20);
  });

  it("`mesesHistorico` de la config manda cuando no lo pide quien llama", async () => {
    cuenta({ config: { mesesHistorico: 0 } });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);

    const r = await syncMonthlyMileage({ tenantId: "empresa-A", ahora: AHORA });

    // Solo el mes en curso: ni el anterior ni el histórico.
    expect(r.cuentas[0].meses).toEqual(["2026-09"]);
  });

  it("sin cupo a tiempo se contesta con lo hecho y NO se marca error en las filas", async () => {
    // Con alguien delante: el proveedor ni se entera, así que escribir «error»
    // en los vehículos diría que Movertis falló, y no ha fallado nadie.
    const ritmo: any = await import("../../infrastructure/ritmo.ts");
    vi.mocked(ritmo.limitadorDe).mockReturnValueOnce({
      ritmo: { maximo: 1, ventanaMs: 300_000 },
      turno: async () => { throw new ritmo.ErrorRitmo(240_000); },
    });
    cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(3) as any);

    const r = await syncMonthlyMileage({
      tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA, esperaMaximaMs: 45_000,
    });

    expect(r.cuentas[0].abandonada).toContain("Cupo agotado");
    expect(r.cuentas[0].abandonada).toContain("240 s");
    expect(upsertMonthlyMileage).not.toHaveBeenCalled();
    // Ni auditoría: no se preguntó nada, así que no hay nada que informar y
    // el informe de la pasada anterior sigue siendo el bueno. Ver la prueba
    // «una pasada sin cupo y sin peticiones NO pisa el informe de la anterior».
    expect(upsertSyncState).not.toHaveBeenCalled();
  });

  it("una pasada sin cupo y sin peticiones NO pisa el informe de la anterior", async () => {
    // Dos clics seguidos: el segundo no tiene turno y no pregunta nada. Si
    // escribiera su auditoría, taparía los veinte vehículos del primero.
    const ritmo: any = await import("../../infrastructure/ritmo.ts");
    vi.mocked(ritmo.limitadorDe).mockReturnValueOnce({
      ritmo: { maximo: 1, ventanaMs: 300_000 },
      turno: async () => { throw new ritmo.ErrorRitmo(241_000); },
    });
    cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(626) as any);

    const r = await syncMonthlyMileage({
      tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA, esperaMaximaMs: 45_000,
    });

    expect(r.cuentas[0].peticiones).toBe(0);
    expect(r.cuentas[0].sinCupo).toBe(true);
    expect(upsertSyncState).not.toHaveBeenCalled();
  });

  it("pero si llegó a preguntar algo, aunque se quede sin cupo, sí informa", async () => {
    const ritmo: any = await import("../../infrastructure/ritmo.ts");
    let n = 0;
    vi.mocked(ritmo.limitadorDe).mockReturnValueOnce({
      ritmo: { maximo: 1, ventanaMs: 300_000 },
      turno: async () => { if (++n > 1) throw new ritmo.ErrorRitmo(300_000); },
    });
    cuenta({ config: { unidadesPorPeticion: 20 } });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(626) as any);

    const r = await syncMonthlyMileage({
      tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA, esperaMaximaMs: 45_000,
    });

    expect(r.cuentas[0].peticiones).toBe(1);
    expect(r.cuentas[0].vehiculosProcesados).toBe(20);
    expect(upsertSyncState).toHaveBeenCalledTimes(1);
  });

  it("el job NO pone espera máxima: él sí puede esperar", async () => {
    cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);
    const ritmo: any = await import("../../infrastructure/ritmo.ts");
    const antes = ritmo.__turnos.length;

    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });

    expect(ritmo.__turnos.slice(antes)).toEqual([undefined]);
  });

  it("pide turno al limitador antes de CADA petición", async () => {
    cuenta({ config: { unidadesPorPeticion: 1 } });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(4) as any);
    const ritmo: any = await import("../../infrastructure/ritmo.ts");
    const antes = ritmo.__turnos.length;
    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });
    expect(ritmo.__turnos.length - antes).toBe(4);
  });
});

describe("meses cerrados", () => {
  it("un mes terminado no se vuelve a pedir a quien ya lo tiene cerrado", async () => {
    const llamadas = cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(3) as any);
    vi.mocked(listVehiclesWithClosedMonth).mockResolvedValue(new Set(["v1", "v2"]));

    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 8 }], ahora: AHORA });

    expect(llamadas).toHaveLength(1);
    expect(llamadas[0].ids).toEqual(["E3"]);
  });

  it("si todos lo tienen cerrado, no se hace ninguna petición", async () => {
    const llamadas = cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(2) as any);
    vi.mocked(listVehiclesWithClosedMonth).mockResolvedValue(new Set(["v1", "v2"]));
    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 8 }], ahora: AHORA });
    expect(llamadas).toHaveLength(0);
    expect(r.cuentas[0].peticiones).toBe(0);
  });

  it("el mes en curso se pide siempre y NO se marca cerrado", async () => {
    cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);
    vi.mocked(listVehiclesWithClosedMonth).mockResolvedValue(new Set(["v1"]));

    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });

    expect(listVehiclesWithClosedMonth).not.toHaveBeenCalled();
    expect(vi.mocked(upsertMonthlyMileage).mock.calls[0][0]).toMatchObject({ year: 2026, month: 9, closed: false });
  });

  it("un mes «sin datos» se cierra si el proveedor SÍ contestó a otros del lote", async () => {
    // El vehículo no se movió en agosto: es un cero legítimo y no hay que
    // volver a preguntarlo nunca.
    cuenta({ responder: (ids, w) => [{ provider: "movertis", accountKey: "buses", providerVehicleId: ids[0], window: w, distanceKm: 500 }] });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(2) as any);

    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 8 }], ahora: AHORA });

    const porVehiculo = new Map(vi.mocked(upsertMonthlyMileage).mock.calls.map((c) => [c[0].mobilinkId, c[0]]));
    expect(porVehiculo.get("v1")).toMatchObject({ syncStatus: "ok", closed: true });
    expect(porVehiculo.get("v2")).toMatchObject({ syncStatus: "empty", closed: true });
  });

  it("pero un lote entero vacío NO cierra nada: eso huele a mal momento del proveedor", async () => {
    // Cerrarlo dejaría el mes en blanco para siempre sin que nadie lo reintente.
    cuenta({ responder: () => [] });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(3) as any);

    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 8 }], ahora: AHORA });

    for (const [fila] of vi.mocked(upsertMonthlyMileage).mock.calls) {
      expect(fila).toMatchObject({ syncStatus: "empty", closed: false });
    }
  });

  it("un mes terminado, pedido después del margen, se guarda cerrado", async () => {
    cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);
    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 8 }], ahora: AHORA });
    expect(vi.mocked(upsertMonthlyMileage).mock.calls[0][0]).toMatchObject({ month: 8, closed: true, syncStatus: "ok" });
  });

  it("con `forzar` se vuelve a pedir aunque esté cerrado", async () => {
    const llamadas = cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);
    vi.mocked(listVehiclesWithClosedMonth).mockResolvedValue(new Set(["v1"]));
    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 8 }], forzar: true, ahora: AHORA });
    expect(llamadas).toHaveLength(1);
  });

  it("mesesQueTocan() la primera semana del mes: el anterior PRIMERO, para cerrarlo", () => {
    const dia1 = new Date("2026-11-01T01:30:00Z"); // 02:30 en Madrid, día 1
    expect(mesesQueTocan(dia1, "Europe/Madrid", 2)).toEqual([
      { year: 2026, month: 10 }, { year: 2026, month: 11 }, { year: 2026, month: 9 },
    ]);
  });

  it("la madrugada del día 1 el mes anterior ya se pide y se guarda CERRADO", async () => {
    cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);
    const dia1 = new Date("2026-11-01T01:30:00Z"); // 02:30 en Madrid
    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 10 }], ahora: dia1 });
    expect(vi.mocked(upsertMonthlyMileage).mock.calls[0][0]).toMatchObject({ month: 10, closed: true, syncStatus: "ok" });
  });

  it("mesesQueTocan(): el anterior (para cerrarlo), el en curso y el histórico, en ese orden", () => {
    const m = mesesQueTocan(AHORA, "Europe/Madrid", 3);
    expect(m).toEqual([
      { year: 2026, month: 8 }, { year: 2026, month: 9 }, { year: 2026, month: 7 }, { year: 2026, month: 6 },
    ]);
  });
});

describe("lo que se guarda", () => {
  it("una fila por vehículo y mes, con la unidad de la que salió", async () => {
    cuenta({
      responder: (ids, w) => [{
        provider: "movertis", accountKey: "buses", providerVehicleId: "E1", window: w,
        distanceKm: 7842.1234, initialOdometerKm: 512480, finalOdometerKm: 520322, trips: 41,
      }],
    });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);

    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });

    expect(upsertMonthlyMileage).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: "empresa-A", system: "movertis", accountKey: "buses", mobilinkId: "v1", externalCode: "E1",
      year: 2026, month: 9, distanceKm: 7842.123, initialOdometerKm: 512480, finalOdometerKm: 520322, trips: 41,
      source: "summarytrips", syncStatus: "ok", timezone: "Europe/Madrid",
      periodStartMs: 1788213600000, periodEndMs: 1790805600000,
    }));
  });

  it("un vehículo del que el proveedor no dice nada queda como «sin datos», NO como 0 km", async () => {
    cuenta({ responder: () => [] });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);

    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });

    expect(upsertMonthlyMileage).toHaveBeenCalledWith(expect.objectContaining({ distanceKm: null, syncStatus: "empty" }));
    expect(r.cuentas[0].vehiculosSinDatos).toBe(1);
    expect(r.cuentas[0].vehiculosConKm).toBe(0);
  });

  it("solo los vehículos pedidos, cuando se acota", async () => {
    const llamadas = cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(5) as any);
    await syncMonthlyMileage({
      tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], mobilinkIds: ["v2", "v4"], ahora: AHORA,
    });
    expect(llamadas[0].ids).toEqual(["E2", "E4"]);
  });

  it("los enlaces desactivados no se preguntan", async () => {
    const llamadas = cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue([
      ...enlaces(1), { ...enlaces(2)[1], active: false },
    ] as any);
    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });
    expect(llamadas[0].ids).toEqual(["E1"]);
  });

  it("suma los km de la flota y lo deja en la auditoría, sin tokens", async () => {
    cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(3) as any);

    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });

    expect(r.cuentas[0].kmTotales).toBe(300);
    const audit = vi.mocked(upsertSyncState).mock.calls[0][0];
    expect(audit.entity).toBe(entidadSyncDe("movertis", "buses"));
    expect(audit.status).toBe("ok");
    const detalle = JSON.parse(audit.detail!);
    expect(detalle).toMatchObject({ vehiculosEnlazados: 3, peticiones: 1, kmTotales: 300, errores: 0 });
    expect(JSON.stringify(detalle)).not.toMatch(/token|secret/i);
  });
});

describe("errores", () => {
  it("un lote que falla se anota en sus vehículos y se sigue con el siguiente", async () => {
    let n = 0;
    cuenta({ config: { unidadesPorPeticion: 2 } });
    const conector: any = (await vi.mocked(resolveTelematicsConnectors).mock.results[0]?.value) ?? null;
    void conector;
    vi.mocked(resolveTelematicsConnectors).mockResolvedValue([{
      key: "movertis", accountKey: "buses", nombre: null, usingDefault: false, config: { unidadesPorPeticion: 2 },
      connector: {
        getTripSummary: vi.fn(async (_c: any, ids: string[], w: any) => {
          if (++n === 1) throw IntegrationError.transient("MOVERTIS_UNAVAILABLE", "HTTP 503");
          return ids.map((id) => ({ provider: "movertis", accountKey: "buses", providerVehicleId: id, window: w, distanceKm: 1 }));
        }),
      },
    }] as any);
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(4) as any);

    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });

    expect(r.cuentas[0].peticiones).toBe(2);
    expect(r.cuentas[0].errores).toBe(2);           // dos vehículos del lote caído
    expect(r.cuentas[0].vehiculosConKm).toBe(2);
    expect(r.cuentas[0].abandonada).toBeUndefined();
    const errores = vi.mocked(upsertMonthlyMileage).mock.calls.filter((c) => c[0].syncStatus === "error");
    expect(errores).toHaveLength(2);
    expect(errores[0][0].lastError).toContain("503");
    expect(errores[0][0].closed).toBe(false);
    expect(vi.mocked(upsertSyncState).mock.calls[0][0].status).toBe("partial");
  });

  it("cinco lotes seguidos rechazados: se abandona la pasada en vez de martillear", async () => {
    // Lo visto en producción: «Core Error: 4» a todo. Sin cortacircuito, las
    // 400 peticiones restantes habrían salido igual, fallando todas.
    const llamadas = cuenta({
      config: { unidadesPorPeticion: 1 },
      fallo: IntegrationError.permanent("MOVERTIS_PETICION", "Movertis rechazó la petición: Core Error: 4"),
    });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(40) as any);

    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });

    expect(llamadas).toHaveLength(5);
    expect(r.cuentas[0].abandonada).toContain("5 lotes seguidos");
    expect(r.cuentas[0].abandonada).toContain("Core Error: 4");
    expect(r.cuentas[0].vehiculosProcesados).toBe(5);
    expect(vi.mocked(upsertSyncState).mock.calls[0][0].status).toBe("error");
  });

  it("un lote bueno entre medias reinicia la cuenta de fallos seguidos", async () => {
    let n = 0;
    vi.mocked(resolveTelematicsConnectors).mockResolvedValue([{
      key: "movertis", accountKey: "buses", nombre: null, usingDefault: false, config: { unidadesPorPeticion: 1 },
      connector: {
        getTripSummary: vi.fn(async (_c: any, ids: string[], w: any) => {
          // Falla 4, acierta 1, falla 4, acierta 1: nunca cinco seguidos.
          if (++n % 5 !== 0) throw IntegrationError.permanent("MOVERTIS_PETICION", "Core Error: 4");
          return ids.map((id) => ({ provider: "movertis", accountKey: "buses", providerVehicleId: id, window: w, distanceKm: 1 }));
        }),
      },
    }] as any);
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(10) as any);

    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });

    expect(r.cuentas[0].abandonada).toBeUndefined();
    expect(r.cuentas[0].peticiones).toBe(10);
    expect(r.cuentas[0].vehiculosConKm).toBe(2);
  });

  it("un lote rechazado por UNA unidad se parte hasta aislarla: los demás sí tienen km", async () => {
    // Lo de octubre de 2026: «Cannot read properties of undefined» a todo el
    // lote por culpa de una unidad.
    const llamadas = cuenta({
      config: { unidadesPorPeticion: 8 },
      responder: (ids, w) => {
        if (ids.includes("E3")) throw IntegrationError.permanent("MOVERTIS_PETICION", "Movertis rechazó la petición: Cannot read properties of undefined (reading 'toString')");
        return ids.map((id) => ({ provider: "movertis", accountKey: "buses", providerVehicleId: id, window: w, distanceKm: 10 }));
      },
    });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(8) as any);

    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 8 }], ahora: AHORA, presupuestoPartes: 0 });

    expect(r.cuentas[0].vehiculosConKm).toBe(7);
    expect(r.cuentas[0].errores).toBe(1);
    expect(r.cuentas[0].abandonada).toBeUndefined();
    // 1 (lote) + 2 (mitades de 4) + 2 (de 2) + 2 (de 1) = 7, todas contadas.
    expect(llamadas).toHaveLength(7);
    expect(r.cuentas[0].peticiones).toBe(7);
    const malo = vi.mocked(upsertMonthlyMileage).mock.calls.find((c) => c[0].mobilinkId === "v3");
    expect(malo?.[0]).toMatchObject({ syncStatus: "error", closed: false });
  });

  it("si las dos mitades fallan enteras es el proveedor: no se sigue partiendo", async () => {
    const llamadas = cuenta({
      config: { unidadesPorPeticion: 8 },
      fallo: IntegrationError.permanent("MOVERTIS_PETICION", "Movertis rechazó la petición: Core Error: 4"),
    });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(8) as any);
    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 8 }], ahora: AHORA, presupuestoPartes: 0 });
    expect(llamadas).toHaveLength(3);
  });

  it("un fallo pasajero (503) no se parte: partir no lo arregla", async () => {
    const llamadas = cuenta({ config: { unidadesPorPeticion: 8 }, fallo: IntegrationError.transient("MOVERTIS_UNAVAILABLE", "HTTP 503") });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(8) as any);
    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 8 }], ahora: AHORA });
    expect(llamadas).toHaveLength(1);
  });

  it("un mes cerrado que falla entero se pide POR PARTES y se cierra (día roto con el odómetro)", async () => {
    // Como 0179JDJ: cualquier ventana con el 12 de agosto falla; el resto va.
    // 10 km cada día y el odómetro avanzando con ellos.
    const inicioAgo = Date.UTC(2026, 6, 31, 22); // 1/8 00:00 Madrid
    const diaDe = (t: Date) => Math.floor((t.getTime() - inicioAgo) / 86_400_000) + 1;
    const llamadas = cuenta({
      config: { unidadesPorPeticion: 25 },
      responder: (ids, w) => {
        const d1 = diaDe(w.from);
        const d2 = diaDe(new Date(w.to.getTime() - 1));
        if (ids.includes("E2") && d1 <= 12 && d2 >= 12) {
          throw IntegrationError.permanent("MOVERTIS_PETICION", "Movertis rechazó la petición: Cannot read properties of undefined (reading 'toString')");
        }
        return ids.map((id) => ({
          provider: "movertis", accountKey: "buses", providerVehicleId: id, window: w,
          distanceKm: (d2 - d1 + 1) * 10, initialOdometerKm: 1000 + (d1 - 1) * 10, finalOdometerKm: 1000 + d2 * 10, trips: d2 - d1 + 1,
        }));
      },
    });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(2) as any);

    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 8 }], ahora: AHORA });

    const fila = vi.mocked(upsertMonthlyMileage).mock.calls.map((c) => c[0]).filter((f) => f.mobilinkId === "v2").at(-1)!;
    expect(fila).toMatchObject({ syncStatus: "ok", closed: true, distanceKm: 310, source: "summarytrips_partes_odometro" });
    expect(fila.initialOdometerKm).toBe(1000);
    expect(fila.finalOdometerKm).toBe(1310);
    expect(r.cuentas[0].porPartes).toMatchObject({ intentados: 1, cerrados: 1, conOdometro: 1 });
    expect(r.cuentas[0].peticiones).toBe(llamadas.length);
  });

  it("tras abandonar por lotes rechazados, los meses cerrados que fallaron se piden POR PARTES", async () => {
    // Producción, 26/11/2026: los ~150 de octubre con un día roto van juntos
    // en los lotes, caen cinco seguidos y la pasada se abandonaba sin llegar
    // nunca a la fase por partes.
    const inicioAgo = Date.UTC(2026, 6, 31, 22);
    const diaDe = (t: Date) => Math.floor((t.getTime() - inicioAgo) / 86_400_000) + 1;
    cuenta({
      config: { unidadesPorPeticion: 1 },
      responder: (ids, w) => {
        const d1 = diaDe(w.from);
        const d2 = diaDe(new Date(w.to.getTime() - 1));
        if (d1 <= 12 && d2 >= 12) {
          throw IntegrationError.permanent("MOVERTIS_PETICION", "Movertis rechazó la petición: Cannot read properties of undefined (reading 'toString')");
        }
        return ids.map((id) => ({
          provider: "movertis", accountKey: "buses", providerVehicleId: id, window: w,
          distanceKm: (d2 - d1 + 1) * 10, initialOdometerKm: 1000 + (d1 - 1) * 10, finalOdometerKm: 1000 + d2 * 10,
        }));
      },
    });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(8) as any);

    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 8 }], ahora: AHORA });

    expect(r.cuentas[0].abandonada).toContain("5 lotes seguidos");
    expect(r.cuentas[0].porPartes?.intentados).toBe(5);
    expect(r.cuentas[0].porPartes?.cerrados).toBe(5);
    const cerradas = vi.mocked(upsertMonthlyMileage).mock.calls.map((c) => c[0]).filter((f) => f.source === "summarytrips_partes_odometro");
    expect(cerradas).toHaveLength(5);
    expect(cerradas[0]).toMatchObject({ closed: true, syncStatus: "ok", distanceKm: 310 });
    expect(vi.mocked(upsertSyncState).mock.calls[0][0].status).toBe("error");
  });

  it("el mes en curso NO se pide por partes (cambia cada día: sería gastar cupo)", async () => {
    const llamadas = cuenta({
      config: { unidadesPorPeticion: 1 },
      fallo: IntegrationError.permanent("MOVERTIS_PETICION", "Cannot read properties of undefined"),
    });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);
    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });
    expect(llamadas).toHaveLength(1);
    expect(r.cuentas[0].porPartes).toBeUndefined();
  });

  it("si por partes no sale ni una parte buena, es el proveedor: no se sigue gastando", async () => {
    const llamadas = cuenta({
      config: { unidadesPorPeticion: 1 },
      fallo: IntegrationError.permanent("MOVERTIS_PETICION", "Core Error: 4"),
    });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(3) as any);
    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 8 }], ahora: AHORA });
    // 3 peticiones normales + las de UNA sola unidad por partes, y se para.
    expect(r.cuentas[0].porPartes?.intentados).toBe(1);
    expect(llamadas.length).toBeLessThanOrEqual(3 + 16);
  });

  it("con la credencial rechazada se abandona la cuenta: seguir es quemar cupo", async () => {
    const llamadas = cuenta({ config: { unidadesPorPeticion: 1 }, fallo: IntegrationError.auth("MOVERTIS_AUTH", "HTTP 401") });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(5) as any);

    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });

    expect(llamadas).toHaveLength(1);
    expect(r.cuentas[0].abandonada).toContain("401");
    expect(vi.mocked(upsertSyncState).mock.calls[0][0].status).toBe("error");
  });

  it("una cuenta sin capacidad de resumen se salta y lo dice", async () => {
    cuenta({ sinCapacidad: true });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);
    const r = await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });
    expect(r.cuentas[0].abandonada).toContain("trip-summary");
    expect(upsertMonthlyMileage).not.toHaveBeenCalled();
  });

  it("sin enlaces no hay peticiones", async () => {
    const llamadas = cuenta({});
    vi.mocked(listVehicleMappings).mockResolvedValue([]);
    const r = await syncMonthlyMileage({ tenantId: "empresa-A", ahora: AHORA });
    expect(llamadas).toHaveLength(0);
    expect(r.cuentas[0].vehiculosEnlazados).toBe(0);
  });

  it("acotar a una cuenta deja fuera a las demás", async () => {
    vi.mocked(resolveTelematicsConnectors).mockResolvedValue([
      { key: "movertis", accountKey: "buses", nombre: null, config: {}, connector: { getTripSummary: vi.fn(async () => []) } },
      { key: "movertis", accountKey: "auxiliar", nombre: null, config: {}, connector: { getTripSummary: vi.fn(async () => []) } },
    ] as any);
    vi.mocked(listVehicleMappings).mockResolvedValue([]);
    const r = await syncMonthlyMileage({ tenantId: "empresa-A", connectorKey: "movertis", accountKey: "auxiliar", ahora: AHORA });
    expect(r.cuentas.map((c) => c.accountKey)).toEqual(["auxiliar"]);
  });
});

describe("viajes cortos frente al odómetro (mes entero)", () => {
  const resumen = (id: string, w: unknown, km: number, ini: number, fin: number) => ({
    provider: "movertis", accountKey: "buses", providerVehicleId: id, window: w,
    distanceKm: km, initialOdometerKm: ini, finalOdometerKm: fin, trips: 38,
  });

  it("5038JXX: 427 km de viajes con el odómetro avanzando 5.511 se guarda con el odómetro", async () => {
    cuenta({ responder: (ids, w) => ids.map((id) => resumen(id, w, 427, 835_434, 840_946)) });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);
    vi.mocked(mapFinalOdometersOfMonth).mockResolvedValue(new Map([[enlaces(1)[0].mobilink_id, 835_352]]));

    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });

    const fila = vi.mocked(upsertMonthlyMileage).mock.calls[0][0] as any;
    expect(fila).toMatchObject({ distanceKm: 5512, source: "summarytrips_odometro", syncStatus: "ok" });
  });

  it("si el mes no empieza donde acabó el anterior, se queda con los viajes", async () => {
    cuenta({ responder: (ids, w) => ids.map((id) => resumen(id, w, 427, 835_434, 840_946)) });
    vi.mocked(listVehicleMappings).mockResolvedValue(enlaces(1) as any);
    vi.mocked(mapFinalOdometersOfMonth).mockResolvedValue(new Map([[enlaces(1)[0].mobilink_id, 820_000]]));

    await syncMonthlyMileage({ tenantId: "empresa-A", meses: [{ year: 2026, month: 9 }], ahora: AHORA });

    const fila = vi.mocked(upsertMonthlyMileage).mock.calls[0][0] as any;
    expect(fila).toMatchObject({ distanceKm: 427, source: "summarytrips" });
  });
});
