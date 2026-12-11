import { describe, expect, it, vi } from "vitest";
import { nuevoClienteImap } from "./imapCliente";

describe("nuevoClienteImap", () => {
  it("un error del socket no se convierte en excepción que tumbe el proceso", () => {
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cliente = nuevoClienteImap({ host: "imap.invalid", port: 993, secure: true, logger: false }, "prueba");
    // Sin oyente, emit("error") lanza: es exactamente lo que cerró producción.
    expect(() => cliente.emit("error", new Error("Socket timeout"))).not.toThrow();
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining("Socket timeout"));
    aviso.mockRestore();
  });
});
