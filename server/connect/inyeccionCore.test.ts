import { describe, expect, it } from "vitest";
import { filaParaCore, lineaConcepto } from "./inyeccionCore.ts";

const EXTRAS = { coreWorkshopId: "taller-1", trackingToken: "tk", now: 1_000 };

/** Una asistencia de Central tal como sale de connect_assistances (JSON en texto). */
function asistencia(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 7, uuid: "uuid-7", priority: "urgente", serviceType: "tyres",
    description: "Pinchazo rueda delantera", externalReference: "REF-9",
    expedientNumber: "AS-2026-00007",
    latitude: 41.1, longitude: 1.2, address: "AP-7 km 250",
    customerName: "Juan Conductor", customerPhone: "600111222",
    vehicle: JSON.stringify({
      type: "truck", make: "MAN", model: "TGX", plate: " 1234 abc ", trailerPlate: "r-5678-bbb",
      vin: "WMA123", fuel: "diesel", weight: "40 t", cargo: "fruta", dangerousGoods: true, trailer: true,
    }),
    requester: JSON.stringify({ name: "Ana Tráfico", phone: "933000000", email: "ana@flota.es", language: "es", notes: "llamar antes" }),
    locationDetails: JSON.stringify({ road: "AP-7", km: "250", direction: "Barcelona", placeRef: "área Montseny" }),
    clientId: 12, clientName: null, billingClientId: 13, slaMinutes: 60,
    externalMetadata: JSON.stringify({ secreto: "no debe pasar" }),
    ...extra,
  };
}

describe("inyección de Central en Assist: qué se copia", () => {
  it("copia cliente final, ubicación, prioridad y expediente", () => {
    const f = filaParaCore(asistencia(), EXTRAS);
    expect(f).toMatchObject({
      workshopId: "taller-1", status: "pendiente", priority: "urgente", origen: "central",
      customerName: "Juan Conductor", customerPhone: "600111222",
      address: "AP-7 km 250", latitude: 41.1, longitude: 1.2,
      expedienteCentral: "AS-2026-00007", trackingToken: "tk", createdAtMs: 1_000, updatedAtMs: 1_000,
    });
  });

  it("copia la tractora y el remolque, y el «marca modelo»", () => {
    const f = filaParaCore(asistencia(), EXTRAS);
    expect(f.plate).toBe("1234 ABC");
    expect(f.plateRemolque).toBe("R-5678-BBB");
    expect(f.vehicleDescription).toBe("MAN TGX");
  });

  it("sin remolque, plateRemolque es null y no cadena vacía", () => {
    const f = filaParaCore(asistencia({ vehicle: JSON.stringify({ plate: "1234ABC" }) }), EXTRAS);
    expect(f.plateRemolque).toBeNull();
  });

  it("el solicitante es la misma ficha de cliente: id, nombre y quién llamó", () => {
    const f = filaParaCore(asistencia(), { ...EXTRAS, clienteNombre: "Transportes Uno" });
    expect(f).toMatchObject({
      solicitanteClienteId: 12, solicitanteEmpresa: "Transportes Uno",
      solicitanteNombre: "Ana Tráfico", solicitanteTelefono: "933000000",
      clienteFacturacionId: 13,
    });
  });

  it("el nombre escrito en Central manda sobre el de la ficha", () => {
    const f = filaParaCore(asistencia({ clientName: "Escrito a mano" }), { ...EXTRAS, clienteNombre: "Ficha" });
    expect(f.solicitanteEmpresa).toBe("Escrito a mano");
  });

  it("sin cliente ni solicitante, todo a null (el alta no depende de ellos)", () => {
    const f = filaParaCore(asistencia({ clientId: null, billingClientId: null, requester: "{}" }), EXTRAS);
    expect(f).toMatchObject({
      solicitanteClienteId: null, solicitanteEmpresa: null, solicitanteNombre: null,
      solicitanteTelefono: null, clienteFacturacionId: null,
    });
  });

  it("tipo de servicio, descripción, referencia y mercancía peligrosa van a la avería", () => {
    const f = filaParaCore(asistencia(), { ...EXTRAS, servicioNombre: "Neumáticos" });
    expect(f.descripcionAveria).toBe(
      "Servicio: Neumáticos\nPinchazo rueda delantera\nRef. externa: REF-9\nATENCIÓN: mercancía peligrosa");
  });

  it("el tipo «other» sin nombre de catálogo no ensucia la avería", () => {
    const f = filaParaCore(asistencia({ serviceType: "other", externalReference: null,
      vehicle: "{}" }), EXTRAS);
    expect(f.descripcionAveria).toBe("Pinchazo rueda delantera");
  });

  it("lo pactado de antemano va a trabajos a realizar", () => {
    const f = filaParaCore(asistencia(), {
      ...EXTRAS,
      conceptos: [
        { kind: "TIRE", size: "315/70R22.5", brand: "Michelin", position: "STEER", quantity: 2 },
        { kind: "MATERIAL", conceptCode: "VALVULA", quantity: 1 },
      ],
    });
    expect(f.trabajosARealizar).toBe("Montar 2 × 315/70R22.5 Michelin (eje de dirección)\nMaterial VALVULA × 1");
    expect(filaParaCore(asistencia(), EXTRAS).trabajosARealizar).toBeNull();
  });

  it("lo que Assist no tiene como columna va a las notas, sin perderse", () => {
    const n = String(filaParaCore(asistencia(), EXTRAS).notes).split("\n");
    expect(n[0]).toBe("Connect Pro · uuid-7");
    expect(n).toContain("Solicitante: email ana@flota.es · obs. llamar antes");
    expect(n).toContain("Ubicación: carretera AP-7 · km 250 · sentido Barcelona · ref. área Montseny");
    expect(n).toContain("SLA: 60 min");
    expect(n).toContain("Vehículo: tipo truck · VIN WMA123 · combustible diesel · peso 40 t · carga fruta");
  });

  it("nunca copia externalMetadata ni importes", () => {
    const f = filaParaCore(asistencia({ estimatedCost: 300 }), EXTRAS);
    expect(JSON.stringify(f)).not.toContain("no debe pasar");
    expect(Object.keys(f)).not.toContain("costePrevisto");
    expect(Object.keys(f)).not.toContain("importeVenta");
  });

  it("no toca el taller ni el técnico: eso es de los disparadores", () => {
    const k = Object.keys(filaParaCore(asistencia(), EXTRAS));
    for (const c of ["tallerId", "tallerOrigen", "assignedTechName", "assignedVehicleName", "webfleetVehicleId"]) {
      expect(k).not.toContain(c);
    }
  });

  it("acepta el vehículo ya como objeto y JSON roto", () => {
    expect(filaParaCore(asistencia({ vehicle: { plate: "x1" } }), EXTRAS).plate).toBe("X1");
    expect(filaParaCore(asistencia({ vehicle: "{roto" }), EXTRAS).plate).toBe("");
  });

  it("lineaConcepto: neumático sin posición ni marca", () => {
    expect(lineaConcepto({ kind: "TIRE", size: "295/80R22.5", position: "ANY" })).toBe("Montar 1 × 295/80R22.5");
  });
});
