import { describe, expect, it } from "vitest";
import { LARGO_MATERIAL, aQuienSeAvisa, cuerpoPlantilla, cuerpoPlantillaFaltaAlbaran, motivoParaNoAvisarFalta, textoFaltaAlbaran, variablesFaltaAlbaran, motivoParaNoAvisar, saludo, textoAviso, textoMaterial, variablesPlantilla, type Ajustes, type DatosAviso } from "./aviso.ts";
import { LARGO_SMS, debeAplicarseEstado, esEntregaFallida, explicarErrorTwilio, telefonoManual, textoSms } from "./aviso.ts";

const datos = (extra: Partial<DatosAviso> = {}): DatosAviso => ({
  destinatario: "JORGE PLANA",
  telefono: "629862105",
  centroNombre: "Taller Tarragona",
  resultado: "OK",
  empresaNombre: "COMERCIAL SEA",
  lineas: [{ descripcion: "245/70 R17.5 HANKOOK AH35 136M", cantidad: 2 }],
  albaranNumero: "2028450459",
  ...extra,
});
const ajustes = (extra: Partial<Ajustes> = {}): Ajustes => ({ activado: true, hayCredenciales: true, ...extra });

describe("motivoParaNoAvisar", () => {
  it("con todo en su sitio, toca avisar", () => {
    expect(motivoParaNoAvisar(datos(), ajustes())).toBeNull();
  });

  it("apagado no se manda nada, aunque lo demás esté", () => {
    expect(motivoParaNoAvisar(datos(), ajustes({ activado: false }))).toMatch(/apagado/);
  });

  it("con incidencia no se avisa: «ha llegado tu material» sería mentira", () => {
    expect(motivoParaNoAvisar(datos({ resultado: "CON_INCIDENCIA" }), ajustes())).toMatch(/incidencia/);
  });

  it("sin móvil en el albarán no hay a quién escribir", () => {
    expect(motivoParaNoAvisar(datos({ telefono: null }), ajustes())).toMatch(/móvil/);
  });

  it("sin credenciales se dice eso, no otra cosa", () => {
    expect(motivoParaNoAvisar(datos(), ajustes({ hayCredenciales: false }))).toMatch(/Twilio/);
  });

  it("el motivo que se guarda es el más general: apagado tapa a los demás", () => {
    const todoMal = motivoParaNoAvisar(datos({ telefono: null, resultado: "CON_INCIDENCIA" }), ajustes({ activado: false }));
    expect(todoMal).toMatch(/apagado/);
  });

  it("lo de esta recepción va antes que la fontanería: sin credenciales Y con incidencia, manda la incidencia", () => {
    const m = motivoParaNoAvisar(datos({ resultado: "CON_INCIDENCIA" }), ajustes({ hayCredenciales: false }));
    expect(m).toMatch(/incidencia/);
  });

  it("y un albarán sin móvil se dice tal cual, no como un problema de configuración", () => {
    expect(motivoParaNoAvisar(datos({ telefono: null }), ajustes({ hayCredenciales: false }))).toMatch(/móvil/);
  });
});

describe("a quién se saluda", () => {
  it("el nombre de la observación, tal cual", () => {
    expect(aQuienSeAvisa("JORGE PLANA")).toBe("JORGE PLANA");
    expect(aQuienSeAvisa("TALLER")).toBe("TALLER");
  });

  it("nada que saludar cuando no hay observación", () => {
    expect(aQuienSeAvisa(null)).toBeNull();
    expect(aQuienSeAvisa("   ")).toBeNull();
  });

  it("«PEDRO» no es un «PED.»: detrás de PED tiene que venir un espacio", () => {
    expect(aQuienSeAvisa("PEDRO")).toBe("PEDRO");
  });

  it("en el albarán de INSA se saluda a quien pidió, no al montón de recados", () => {
    const observacion =
      "CASCOS HANKOOK o CONTINENTAL, PED. ALBERTO · PRECIO AUTORIZADO PACO MACIÁ · TALLER RIU CLAR · CUBIERTAS PARA TMA, PRECIO ESPECIAL";
    expect(aQuienSeAvisa(observacion)).toBe("ALBERTO");
    expect(saludo(observacion)).toBe("Hola ALBERTO");
  });

  it("«PED JORDI» sin punto también cuenta, y «PEDIDO 12345» no", () => {
    expect(aQuienSeAvisa("AGENCIA TRANSAHER A RIU CLAR. PED JORDI")).toBe("JORDI");
    expect(aQuienSeAvisa("PEDIDO 12345")).toBeNull();
  });

  it("un párrafo entero no se saluda: no es el nombre de nadie", () => {
    expect(aQuienSeAvisa("FACTURAR SÓLO EL NOMINATIVO, CASCOS EN COMPENSACIÓN, BOLSA CATALUÑA, AUTORIZA QUIEN SEA")).toBeNull();
    expect(saludo("FACTURAR SÓLO EL NOMINATIVO, CASCOS EN COMPENSACIÓN, BOLSA CATALUÑA, AUTORIZA QUIEN SEA")).toBe("Hola");
  });
});

describe("textoMaterial", () => {
  it("dice qué ha llegado y cuántas unidades", () => {
    expect(textoMaterial(datos())).toBe("245/70 R17.5 HANKOOK AH35 136M (2 uds.)");
  });

  it("una sola unidad se dice en singular", () => {
    expect(textoMaterial(datos({ lineas: [{ descripcion: "BATERIA 12V 74AH", cantidad: 1 }] }))).toBe("BATERIA 12V 74AH (1 ud.)");
  });

  it("varias líneas van seguidas en una sola línea, que es lo que admite una variable", () => {
    const t = textoMaterial(
      datos({
        lineas: [
          { descripcion: "245/70 R17.5 HANKOOK AH35 136M", cantidad: 2 },
          { descripcion: "315/80 R22.5 SAILUN STR1 156K", cantidad: 4 },
        ],
      })
    );
    expect(t).toBe("245/70 R17.5 HANKOOK AH35 136M (2 uds.) · 315/80 R22.5 SAILUN STR1 156K (4 uds.)");
  });

  it("una cantidad con decimales se escribe con coma", () => {
    expect(textoMaterial(datos({ lineas: [{ descripcion: "ACEITE 15W40", cantidad: 2.5 }] }))).toBe("ACEITE 15W40 (2,5 uds.)");
  });

  it("lo que no ha llegado no se enumera: un «(0 uds.)» sólo confunde", () => {
    const t = textoMaterial(
      datos({
        lineas: [
          { descripcion: "LLEGÓ", cantidad: 3 },
          { descripcion: "NO LLEGÓ", cantidad: 0 },
        ],
      })
    );
    expect(t).toBe("LLEGÓ (3 uds.)");
  });

  it("sin líneas se dice el albarán: la variable no puede ir vacía", () => {
    expect(textoMaterial(datos({ lineas: [] }))).toBe("Albarán 2028450459");
    expect(textoMaterial(datos({ lineas: [], albaranNumero: "" }))).toBe("Material recibido");
    expect(textoMaterial(datos({ lineas: [{ descripcion: "X", cantidad: 0 }] }))).toBe("Albarán 2028450459");
  });

  it("un albarán de muchas líneas se corta y cuenta las que faltan", () => {
    const lineas = Array.from({ length: 40 }, (_, i) => ({ descripcion: `NEUMATICO MODELO NUMERO ${i} DE PRUEBA`, cantidad: 2 }));
    const t = textoMaterial(datos({ lineas }));
    expect(t.length).toBeLessThanOrEqual(LARGO_MATERIAL + 20);
    expect(t).toMatch(/ y \d+ más$/);
  });

  it("y una sola línea desmesurada se recorta, no se manda un mensaje que Meta rechaza", () => {
    const t = textoMaterial(datos({ lineas: [{ descripcion: "A".repeat(2000), cantidad: 1 }] }));
    expect(t.length).toBeLessThanOrEqual(LARGO_MATERIAL);
    expect(t.endsWith("…")).toBe(true);
  });
});

describe("las variables de la plantilla", () => {
  /** Lo que Meta rechaza en el valor de una variable. */
  const prohibido = (v: string) => /[\n\r\t]/.test(v) || /\s{4,}/.test(v) || v.trim() === "";

  it("ninguna lleva salto de línea, tabulador, cuatro espacios seguidos, ni va vacía", () => {
    const casos = [
      datos(),
      datos({ destinatario: null }),
      datos({ destinatario: "PEDRO\nGARCIA", centroNombre: "TALLER\tTARRAGONA" }),
      datos({ lineas: [] }),
      datos({ lineas: [{ descripcion: "NEUMATICO    CON     ESPACIOS", cantidad: 1 }] }),
      datos({ lineas: [{ descripcion: "SIGUE\nABAJO", cantidad: 3 }] }),
    ];
    for (const d of casos) {
      for (const [clave, valor] of Object.entries(variablesPlantilla(d))) {
        expect(prohibido(valor), `variable {{${clave}}}: ${JSON.stringify(valor)}`).toBe(false);
      }
    }
  });

  it("van en su orden: saludo, centro y material", () => {
    expect(variablesPlantilla(datos())).toEqual({
      "1": "Hola JORGE PLANA",
      "2": "Taller Tarragona",
      "3": "245/70 R17.5 HANKOOK AH35 136M (2 uds.)",
    });
  });

  it("un centro sin nombre no deja la variable vacía", () => {
    expect(variablesPlantilla(datos({ centroNombre: "  " }))["2"]).toBe("el centro");
  });

  it("el cuerpo de la plantilla y el texto plano dicen lo mismo, con las variables puestas", () => {
    const d = datos();
    const puesto = cuerpoPlantilla(d.empresaNombre)
      .replace("{{1}}", variablesPlantilla(d)["1"])
      .replace("{{2}}", variablesPlantilla(d)["2"])
      .replace("{{3}}", variablesPlantilla(d)["3"]);
    expect(puesto).toBe(textoAviso(d));
  });
});

describe("textoAviso", () => {
  it("dice lo justo: que ha llegado, dónde y qué", () => {
    expect(textoAviso(datos())).toBe("Hola JORGE PLANA: ha llegado tu material a Taller Tarragona.\n245/70 R17.5 HANKOOK AH35 136M (2 uds.)\n— COMERCIAL SEA");
  });

  it("sin nombre no se inventa uno", () => {
    expect(saludo(null)).toBe("Hola");
    expect(saludo("  ")).toBe("Hola");
    expect(textoAviso(datos({ destinatario: null }))).toContain("Hola: ha llegado tu material a Taller Tarragona.");
  });

  it("no se cuela en el mensaje ni un precio ni un importe", () => {
    const t = textoAviso(datos({ lineas: [{ descripcion: "245/70 R17.5 HANKOOK AH35 136M", cantidad: 2 }] }));
    expect(t).not.toMatch(/€/);
    expect(t).not.toMatch(/\d+,\d{2}\b/);
  });
});

describe("el aviso a recepción cuando falta el PDF del albarán", () => {
  const datos = { albaranNumero: "B/2028490953", proveedorNombre: "NEUMÁTICOS SOLEDAD", empresaNombre: "COMERCIAL SEA, S.A." };

  it("el teléfono de recepción es el interruptor: sin él no se avisa a nadie", () => {
    expect(motivoParaNoAvisarFalta(null, true)).toMatch(/teléfono/);
    expect(motivoParaNoAvisarFalta("", true)).toMatch(/teléfono/);
    expect(motivoParaNoAvisarFalta("610473077", true)).toBeNull();
  });

  it("con teléfono pero sin credenciales se dice eso", () => {
    expect(motivoParaNoAvisarFalta("610473077", false)).toMatch(/Twilio/);
  });

  it("el mensaje dice qué falta y qué hay que hacer", () => {
    expect(textoFaltaAlbaran(datos)).toBe(
      "Albarán B/2028490953 de NEUMÁTICOS SOLEDAD: ha entrado SIN el PDF. Súbelo a mano en Mobilink para poder recepcionarlo. — COMERCIAL SEA, S.A."
    );
  });

  it("sus variables no llevan nada de lo que Meta rechaza, ni van vacías", () => {
    const prohibido = (v: string) => /[\n\r\t]/.test(v) || /\s{4,}/.test(v) || v.trim() === "";
    for (const d of [datos, { ...datos, albaranNumero: "", proveedorNombre: "  " }, { ...datos, proveedorNombre: "SOLEDAD\nDISTRIBUCIÓN" }]) {
      for (const [clave, valor] of Object.entries(variablesFaltaAlbaran(d))) {
        expect(prohibido(valor), `variable {{${clave}}}: ${JSON.stringify(valor)}`).toBe(false);
      }
    }
  });

  it("el cuerpo de la plantilla con las variables puestas es el texto plano", () => {
    const puesto = cuerpoPlantillaFaltaAlbaran(datos.empresaNombre)
      .replace("{{1}}", variablesFaltaAlbaran(datos)["1"])
      .replace("{{2}}", variablesFaltaAlbaran(datos)["2"]);
    expect(puesto).toBe(textoFaltaAlbaran(datos));
  });
});

describe("telefonoManual: el móvil que se escribe a mano", () => {
  it("acepta un móvil español, con o sin prefijo, y lo deja en nueve cifras", () => {
    expect(telefonoManual("603 47 28 09")).toBe("603472809");
    expect(telefonoManual("+34 603472809")).toBe("603472809");
    expect(telefonoManual("0034603472809".replace(/^00/, "+"))).toBe("603472809");
    expect(telefonoManual("712345678")).toBe("712345678");
  });

  it("un número de fuera, con su «+», se respeta", () => {
    expect(telefonoManual("+351 912 345 678")).toBe("+351912345678");
  });

  it("vacío es quitarlo", () => {
    expect(telefonoManual("")).toBeNull();
    expect(telefonoManual("   ")).toBeNull();
    expect(telefonoManual(null)).toBeNull();
  });

  it("un fijo o un número cortado se rechaza en el momento, no al fallar el envío", () => {
    expect(() => telefonoManual("977 123 456")).toThrow(/móvil/);
    expect(() => telefonoManual("60347")).toThrow(/móvil/);
  });
});

describe("estado de entrega que cuenta Twilio", () => {
  it("avanza, pero un estado atrasado no tapa uno posterior", () => {
    expect(debeAplicarseEstado(null, "sent")).toBe(true);
    expect(debeAplicarseEstado("sent", "delivered")).toBe(true);
    expect(debeAplicarseEstado("delivered", "sent")).toBe(false);
    expect(debeAplicarseEstado("delivered", "read")).toBe(true);
  });

  it("un fallo es final: se apunta siempre y después nada lo mueve", () => {
    expect(debeAplicarseEstado("sent", "undelivered")).toBe(true);
    expect(debeAplicarseEstado("failed", "delivered")).toBe(false);
  });

  it("lo que no es un estado de Twilio no se apunta", () => {
    expect(debeAplicarseEstado(null, "inventado")).toBe(false);
  });

  it("explica los errores que se ven de verdad", () => {
    expect(explicarErrorTwilio("63016")).toMatch(/24 horas/);
    expect(explicarErrorTwilio("63003")).toMatch(/no tiene WhatsApp/);
    expect(explicarErrorTwilio("99999")).toBe("Error 99999 de Twilio.");
    expect(explicarErrorTwilio(null)).toBeNull();
    expect(esEntregaFallida("undelivered")).toBe(true);
    expect(esEntregaFallida("read")).toBe(false);
  });
});

describe("textoSms: el respaldo cuando el WhatsApp no llega", () => {
  it("dice lo esencial y cabe en un SMS", () => {
    const t = textoSms(datos());
    expect(t).toContain("ha llegado tu material");
    expect(t.length).toBeLessThanOrEqual(LARGO_SMS);
  });

  it("aunque el centro o la empresa sean largos, no pasa del límite", () => {
    const t = textoSms(datos({ centroNombre: "X".repeat(300), empresaNombre: "Y".repeat(100) }));
    expect(t.length).toBeLessThanOrEqual(LARGO_SMS);
    expect(t.endsWith("…")).toBe(true);
  });
});
