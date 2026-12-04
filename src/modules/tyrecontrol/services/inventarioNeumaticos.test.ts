import { describe, expect, it } from "vitest";

import { agruparInventario, problemaRuedas } from "./inventarioNeumaticos";

describe("dónde están las gomas (Plana, 03/12/2026)", () => {
  const plana = { montado: 4814, pendiente_reciclaje: 1574, no_localizado: 51, stock_usado: 42 };

  it("las tarjetas suman el total y las usadas cuentan como almacén", () => {
    const { total, tarjetas } = agruparInventario(plana);
    expect(total).toBe(6481);
    expect(tarjetas.reduce((a, t) => a + t.n, 0)).toBe(6481);
    expect(Object.fromEntries(tarjetas.map((t) => [t.grupo, t.n]))).toEqual({
      montados: 4814, almacen: 42, papelera: 1574, no_localizados: 51,
    });
  });

  it("los grupos sin gomas solo salen si son de los fijos; un estado desconocido va a Otros", () => {
    const { total, tarjetas } = agruparInventario({ montado: 10, descartado: 2, raro: 1 });
    expect(total).toBe(13);
    expect(tarjetas.map((t) => t.grupo)).toEqual(["montados", "almacen", "papelera", "no_localizados", "descartados", "otros"]);
  });
});

describe("vehículos con las ruedas que no cuadran", () => {
  const v = { id: "x", matricula: "3823KMZ", numero_unidad: "1744", empresa: "Plana", posiciones: 6 };
  it("ruedas vacías", () => {
    expect(problemaRuedas({ ...v, montadas: 5, vacias: ["E2_DER_EXT"] })).toBe("1 rueda vacía: E2 DER EXT");
    expect(problemaRuedas({ ...v, montadas: 4, vacias: ["E2_DER_INT", "E2_DER_EXT"] })).toBe("2 ruedas vacías: E2 DER INT, E2 DER EXT");
  });
  it("más gomas que ruedas (0069HYY: 14 en 8)", () => {
    expect(problemaRuedas({ ...v, posiciones: 8, montadas: 14, vacias: [] })).toContain("14 gomas para 8 ruedas");
  });
});
