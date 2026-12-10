import { describe, expect, it } from "vitest";

import { aplicarAccion, ErrorCampo, faltan, fusionarCampo, fusionarPropuestas, pendientesDeRevision, type Datos, type Propuesta } from "./campos.ts";

const T = 1_000;
const ia = (valor: unknown, estado: Propuesta["estado"] = "recibido", evidencia = ["SM1"]): Propuesta => ({ valor, estado, origen: "ia_captura", evidencia });

describe("campos con origen y estado", () => {
  it("rellena un campo vacío con su estado y origen", () => {
    const c = fusionarCampo("plate", undefined, ia("1234ABC"), T);
    expect(c).toMatchObject({ valor: "1234ABC", estado: "recibido", origen: "ia_captura", evidencia: ["SM1"] });
  });

  it("lo mismo escrito de otra forma no es discrepancia: suma evidencia", () => {
    const a = fusionarCampo("plate", undefined, ia("1234-abc", "interpretado"), T);
    const b = fusionarCampo("plate", a, ia("1234ABC", "recibido", ["SM2"]), T + 1);
    expect(b.estado).toBe("recibido");
    expect(b.evidencia).toEqual(["SM1", "SM2"]);
    const t1 = fusionarCampo("conductorTelefono", undefined, ia("600111222"), T);
    expect(fusionarCampo("conductorTelefono", t1, ia("+34 600 11 12 22"), T).estado).toBe("recibido");
  });

  it("NUNCA pisa un dato confirmado: lo distinto queda en discrepancia con revisión obligatoria", () => {
    const confirmado = aplicarAccion("descripcionAveria", undefined, { accion: "escribir", valor: "Pinchazo" }, T)!;
    const c = fusionarCampo("descripcionAveria", confirmado, ia("Rotura de correa"), T + 1);
    expect(c.valor).toBe("Pinchazo");
    expect(c.estado).toBe("discrepante");
    expect(c.base).toBe("confirmado");
    expect(c.revisionObligatoria).toBe(true);
    expect(c.propuestas?.map((p) => p.valor)).toEqual(["Rotura de correa"]);
  });

  it("teléfonos, matrículas y ubicaciones en conflicto exigen revisión aunque no estuvieran confirmados", () => {
    for (const [campo, a, b] of [
      ["conductorTelefono", "600111222", "611222333"],
      ["plate", "1234ABC", "9999ZZZ"],
      ["ubicacion", { lat: 40.4, lng: -3.7, direccion: null }, { lat: 41.38, lng: 2.17, direccion: null }],
    ] as const) {
      const x = fusionarCampo(campo, undefined, ia(a), T);
      const y = fusionarCampo(campo, x, ia(b, "recibido", ["SM2"]), T);
      expect(y.estado, campo).toBe("discrepante");
      expect(y.revisionObligatoria, campo).toBe(true);
    }
    // Dos ubicaciones a menos de 150 m son la misma.
    const u = fusionarCampo("ubicacion", undefined, ia({ lat: 40.4, lng: -3.7, direccion: null }), T);
    expect(fusionarCampo("ubicacion", u, ia({ lat: 40.4005, lng: -3.7005, direccion: null }), T).estado).toBe("recibido");
  });

  it("un texto no sensible en conflicto se marca pero no bloquea", () => {
    const x = fusionarCampo("carga", undefined, ia("Fruta"), T);
    const y = fusionarCampo("carga", x, ia("Vacío"), T);
    expect(y.estado).toBe("discrepante");
    expect(y.revisionObligatoria).toBe(false);
    expect(pendientesDeRevision({ carga: y })).toEqual([]);
  });

  it("la IA no puede proponer campos solo manuales (destinatario, operario, furgoneta)", () => {
    expect(fusionarCampo("destinatarioSeguimiento", undefined, ia("+34600111222"), T)).toBeUndefined();
    const { datos, cambiados } = fusionarPropuestas({}, { assignedTechName: ia("Pepe"), assignedVehicleName: ia("F1") }, T);
    expect(datos).toEqual({});
    expect(cambiados).toEqual([]);
  });

  it("repetir el mismo análisis no cambia nada ni duplica propuestas", () => {
    const p = { plate: ia("1234ABC"), carga: ia("Fruta") };
    const a = fusionarPropuestas({}, p, T);
    const b = fusionarPropuestas(a.datos, p, T + 5);
    expect(b.cambiados).toEqual([]);
    const conflicto = fusionarPropuestas(a.datos, { plate: ia("9999ZZZ", "recibido", ["SM2"]) }, T);
    const otraVez = fusionarPropuestas(conflicto.datos, { plate: ia("9999ZZZ", "recibido", ["SM2"]) }, T);
    expect(otraVez.cambiados).toEqual([]);
    expect(otraVez.datos.plate.propuestas).toHaveLength(1);
  });

  it("sumar evidencia a una propuesta repetida no altera el borrador anterior", () => {
    const a = fusionarPropuestas({}, { plate: ia("1234ABC") }, T);
    const b = fusionarPropuestas(a.datos, { plate: ia("9999ZZZ", "recibido", ["SM2"]) }, T);
    const antes = JSON.stringify(b.datos);
    const c = fusionarPropuestas(b.datos, { plate: ia("9999ZZZ", "recibido", ["SM3"]) }, T);
    expect(JSON.stringify(b.datos)).toBe(antes);
    expect(c.cambiados).toEqual(["plate"]);
    expect(c.datos.plate.propuestas![0].evidencia).toEqual(["SM2", "SM3"]);
  });

  it("acciones del operador: elegir propuesta, confirmar, escribir y vaciar dejan confirmado", () => {
    const x = fusionarCampo("plate", undefined, ia("1234ABC"), T);
    const y = fusionarCampo("plate", x, ia("9999ZZZ", "recibido", ["SM2"]), T);
    expect(aplicarAccion("plate", y, { accion: "elegir", indice: 0 }, T)).toMatchObject({ valor: "9999ZZZ", estado: "confirmado" });
    expect(aplicarAccion("plate", y, { accion: "confirmar" }, T)).toMatchObject({ valor: "1234ABC", estado: "confirmado" });
    expect(aplicarAccion("plate", y, { accion: "escribir", valor: "77-77 kkk" }, T)).toMatchObject({ valor: "7777KKK", origen: "manual" });
    expect(aplicarAccion("plate", y, { accion: "vaciar" }, T)).toBeNull();
    expect(() => aplicarAccion("plate", y, { accion: "elegir", indice: 5 }, T)).toThrow(ErrorCampo);
    expect(() => aplicarAccion("noExiste", y, { accion: "confirmar" }, T)).toThrow(ErrorCampo);
  });

  it("faltan: avisa de lo recomendado vacío", () => {
    const d: Datos = { plate: fusionarCampo("plate", undefined, ia("1234ABC"), T) };
    expect(faltan(d)).toEqual(["ubicacion", "descripcionAveria", "conductorTelefono"]);
  });
});
