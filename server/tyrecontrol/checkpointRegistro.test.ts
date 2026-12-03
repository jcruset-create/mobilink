import { describe, expect, it } from "vitest";
import { faltaLaColumna, registrarEjecucion, type ErrorDeBase } from "./checkpointRegistro.ts";

/** Una base de mentira que contesta lo que se le diga, en orden. */
function base(respuestas: Array<ErrorDeBase | null>) {
  const filas: Record<string, unknown>[] = [];
  const insertar = async (fila: Record<string, unknown>) => {
    filas.push(fila);
    return { error: respuestas[filas.length - 1] ?? null };
  };
  return { insertar, filas };
}

const FILA = { message_id: "m-1", mediciones: 10, sin_medir: 2 };
const LISTAS = { sin_medir_matriculas: ["5871NMK", "5872NMK"], de_baja: [{ matricula: "0570FSW", medido: "2025-09-21" }] };
const SIN_COLUMNA: ErrorDeBase = {
  code: "PGRST204",
  message: "Could not find the 'de_baja' column of 'tc_checkpoint_ejecuciones' in the schema cache",
};

describe("registrarEjecucion", () => {
  it("con la migración puesta, la fila va con las listas y de una vez", async () => {
    const b = base([null]);
    expect(await registrarEjecucion(b.insertar, FILA, LISTAS)).toEqual({ apuntada: true, conListas: true, error: null });
    expect(b.filas).toEqual([{ ...FILA, ...LISTAS }]);
  });

  it("SIN la migración, la fila se apunta igual, sin las listas: lo que no se puede perder es la fila", async () => {
    const b = base([SIN_COLUMNA, null]);
    expect(await registrarEjecucion(b.insertar, FILA, LISTAS)).toEqual({ apuntada: true, conListas: false, error: null });
    expect(b.filas).toEqual([{ ...FILA, ...LISTAS }, FILA]);
  });

  it("otro error no se reintenta: repetir la misma fila no lo arregla", async () => {
    const b = base([{ code: "23505", message: "duplicate key value violates unique constraint" }]);
    const r = await registrarEjecucion(b.insertar, FILA, LISTAS);
    expect(r).toEqual({ apuntada: false, conListas: false, error: "duplicate key value violates unique constraint" });
    expect(b.filas).toHaveLength(1);
  });

  it("si el segundo intento también falla, se dice", async () => {
    const b = base([SIN_COLUMNA, { code: "57014", message: "statement timeout" }]);
    expect(await registrarEjecucion(b.insertar, FILA, LISTAS)).toEqual({ apuntada: false, conListas: false, error: "statement timeout" });
  });
});

describe("faltaLaColumna", () => {
  it("reconoce el aviso de PostgREST y el de PostgreSQL", () => {
    expect(faltaLaColumna(SIN_COLUMNA)).toBe(true);
    expect(faltaLaColumna({ code: "42703", message: "x" })).toBe(true);
    expect(faltaLaColumna({ message: 'column "de_baja" of relation "tc_checkpoint_ejecuciones" does not exist' })).toBe(true);
  });

  it("no confunde otros errores con ese", () => {
    expect(faltaLaColumna({ code: "23505", message: "duplicate key value" })).toBe(false);
    expect(faltaLaColumna({ message: "fetch failed" })).toBe(false);
    expect(faltaLaColumna(null)).toBe(false);
  });
});
