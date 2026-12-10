import { describe, expect, it } from "vitest";

import { maxPool } from "./db.ts";

describe("PG_POOL_MAX", () => {
  it("sin la variable, 10 como hasta ahora", () => {
    expect(maxPool(undefined)).toBe(10);
    expect(maxPool("")).toBe(10);
  });
  it("un entero razonable se respeta", () => {
    expect(maxPool("6")).toBe(6);
    expect(maxPool("2")).toBe(2);
  });
  it("valores absurdos vuelven al defecto", () => {
    for (const v of ["0", "1", "-3", "abc", "6.5", "1000"]) expect(maxPool(v)).toBe(10);
  });
});
