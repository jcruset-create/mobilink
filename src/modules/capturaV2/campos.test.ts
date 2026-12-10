import { describe, expect, it } from "vitest";

import type { RoadsideAssistanceDraft } from "../roadsideAssistanceTypes";
import type { CampoBorrador } from "./api";
import { bloqueantes, insigniaDe, lineaObservacion, rellenoDesdeCaptura, seguimientoPideConfirmacion } from "./campos";

const VACIO: RoadsideAssistanceDraft = {
  solicitanteEmpresa: "", solicitanteClienteId: null, solicitanteContactoId: null, solicitanteNombre: "", solicitanteTelefono: "",
  solicitanteAutorizacion: "", customerName: "", customerPhone: "", conductorNombre: "", address: "", googleMapsUrl: "",
  latitude: "", longitude: "", plate: "", plateRemolque: "", esRemolque: false, descripcionAveria: "", trabajosARealizar: "",
  vehicleDescription: "", webfleetVehicleId: "", assignedTechName: "", assignedVehicleName: "", priority: "normal", notes: "",
  sendTrackingWhatsapp: true,
};

const c = (valor: unknown, estado: CampoBorrador["estado"] = "recibido", extra: Partial<CampoBorrador> = {}): CampoBorrador =>
  ({ valor, estado, origen: "ia_captura", evidencia: ["SM1"], actualizadoAtMs: 1, ...extra });

describe("captura → formulario", () => {
  it("rellena lo vacío y no pisa lo escrito (lo enseña como distinto)", () => {
    const r = rellenoDesdeCaptura({ ...VACIO, plate: "9999ZZZ" }, {
      plate: c("1234ABC"), descripcionAveria: c("Pinchazo", "interpretado"), conductorTelefono: c("+34611223344"),
    }, []);
    expect(r.cambios).toEqual({ descripcionAveria: "Pinchazo", customerPhone: "+34611223344" });
    expect(r.distintos).toEqual([{ campo: "plate", formulario: "9999ZZZ", captura: "1234ABC" }]);
  });

  it("el teléfono de reenvío del operador nunca va al del conductor", () => {
    const r = rellenoDesdeCaptura(VACIO, { conductorTelefono: c("611 22 33 44") }, ["+34611223344"]);
    expect(r.cambios.customerPhone).toBeUndefined();
    expect(r.rechazados[0].campo).toBe("conductorTelefono");
  });

  it("una discrepancia no se rellena; las críticas bloquean y las demás no", () => {
    const datos = {
      plate: c("1234ABC", "discrepante", { revisionObligatoria: true, propuestas: [] }),
      descripcionAveria: c("Pinchazo", "discrepante"),
    };
    expect(rellenoDesdeCaptura(VACIO, datos, []).cambios).toEqual({});
    expect(bloqueantes(datos)).toEqual(["plate"]);
  });

  it("ubicación: rellena las coordenadas solo si no hay ninguna, con su fuente", () => {
    const u = c({ lat: 40.5, lng: -3.4, direccion: "A-2 km 30", fuente: "whatsapp_gps" });
    const r = rellenoDesdeCaptura(VACIO, { ubicacion: u }, []);
    expect(r.cambios).toMatchObject({ latitude: "40.5", longitude: "-3.4", address: "A-2 km 30" });
    expect(r.fuenteUbicacion).toBe("ubicación enviada por WhatsApp");
    const r2 = rellenoDesdeCaptura({ ...VACIO, latitude: "41", longitude: "2" }, { ubicacion: u }, []);
    expect(r2.cambios.latitude).toBeUndefined();
    expect(r2.distintos[0].campo).toBe("ubicacion");
  });

  it("lo aplicado y luego borrado por el operador no vuelve", () => {
    expect(rellenoDesdeCaptura(VACIO, { plate: c("1234ABC") }, [], new Set(["plate"])).cambios).toEqual({});
  });

  it("insignias", () => {
    expect(insigniaDe(undefined)).toBe("pendiente");
    expect(insigniaDe(c("x"))).toBe("recibido");
    expect(insigniaDe(c("x", "interpretado"))).toBe("ia");
    expect(insigniaDe(c("x", "confirmado"))).toBe("confirmado");
    expect(insigniaDe(c("x", "discrepante"))).toBe("discrepancia");
  });

  it("datos sin campo en el formulario van a las observaciones", () => {
    expect(lineaObservacion("adr", "si")).toBe("Mercancía peligrosa (ADR): Sí");
    expect(lineaObservacion("plate", "1234ABC")).toBeNull();
  });

  it("seguimiento: si el teléfono lo puso la captura, hay que confirmarlo", () => {
    const f = { customerPhone: "+34611223344", sendTrackingWhatsapp: true };
    expect(seguimientoPideConfirmacion(f, new Set(["conductorTelefono"]), null)).toBe(true);
    expect(seguimientoPideConfirmacion(f, new Set(["conductorTelefono"]), "611223344")).toBe(false);
    expect(seguimientoPideConfirmacion(f, new Set(), null)).toBe(false);
    expect(seguimientoPideConfirmacion({ ...f, sendTrackingWhatsapp: false }, new Set(["conductorTelefono"]), null)).toBe(false);
  });
});

describe("rellenoDesdeCaptura · decisiones en el bloque de la captura", () => {
  const VACIO2 = { ...VACIO };
  const conf = (valor: unknown) => ({ valor, estado: "confirmado" as const, origen: "manual" as const, evidencia: [] as string[], actualizadoAtMs: 1 });

  it("si el formulario sigue con lo que puso la captura, la elección del operador lo actualiza", () => {
    const r = rellenoDesdeCaptura({ ...VACIO2, plate: "5555BCD" }, { plate: conf("7777XYZ") }, [], new Set(["plate"]), { plate: "5555BCD" });
    expect(r.cambios.plate).toBe("7777XYZ");
    expect(r.puestos.plate).toBe("7777XYZ");
    expect(r.distintos).toEqual([]);
  });

  it("lo escrito a mano no se pisa nunca", () => {
    const r = rellenoDesdeCaptura({ ...VACIO2, plate: "1111AAA" }, { plate: conf("7777XYZ") }, [], new Set(["plate"]), { plate: "5555BCD" });
    expect(r.cambios.plate).toBeUndefined();
    expect(r.distintos.map((d) => d.campo)).toEqual(["plate"]);
  });

  it("el teléfono del operador tampoco entra por esta vía", () => {
    const r = rellenoDesdeCaptura({ ...VACIO2, customerPhone: "+34622999888" }, { conductorTelefono: conf("+34611223344") }, ["+34611223344"], new Set(["conductorTelefono"]), { conductorTelefono: "+34622999888" });
    expect(r.cambios.customerPhone).toBeUndefined();
    expect(r.rechazados).toHaveLength(1);
  });

  it("coordenadas: se actualizan si nadie las ha tocado; si se tocaron, se enseña la diferencia", () => {
    const u = conf({ lat: 40.4168, lng: -3.7038, direccion: "Madrid", fuente: "whatsapp_gps" });
    const sin = rellenoDesdeCaptura({ ...VACIO2, latitude: "41.1", longitude: "1.2" }, { ubicacion: u }, [], new Set(["ubicacion"]), { ubicacion: "41.1,1.2" });
    expect(sin.cambios.latitude).toBe("40.4168");
    const tocadas = rellenoDesdeCaptura({ ...VACIO2, latitude: "41.15", longitude: "1.2" }, { ubicacion: u }, [], new Set(["ubicacion"]), { ubicacion: "41.1,1.2" });
    expect(tocadas.cambios.latitude).toBeUndefined();
    expect(tocadas.distintos.map((d) => d.campo)).toEqual(["ubicacion"]);
  });
});
