import { describe, expect, it } from "vitest";

import { matriculasPorOtf } from "./matriculas.ts";

describe("matriculasPorOtf", () => {
  it("agrupa por OTF, con la del remolque, sin repetir y en mayúsculas", () => {
    const m = matriculasPorOtf([
      { otfId: "15", plate: "2427mlk", plateRemolque: "R4455BCD" },
      { otfId: 15, plate: "2427MLK", plateRemolque: null },
      { otfId: 16, plate: " 1234 ABC ", plateRemolque: "" },
    ]);
    expect(m.get(15)).toEqual(["2427MLK", "R4455BCD"]);
    expect(m.get(16)).toEqual(["1234 ABC"]);
  });

  it("una OTF con trabajos sin matrícula da lista vacía", () => {
    expect(matriculasPorOtf([{ otfId: 3, plate: null, plateRemolque: null }]).get(3)).toEqual([]);
    expect(matriculasPorOtf([]).size).toBe(0);
  });
});
