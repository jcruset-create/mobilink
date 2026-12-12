/**
 * Registro del receptor: una línea JSON por suceso, a la salida estándar.
 *
 * Reglas que cumple quien lo llama:
 *  - Nunca se registra la URL de la base de datos ni ningún secreto.
 *  - Nunca se vuelca el contenido de un paquete: los bytes están en
 *    `tel_paquetes`, protegidos por los permisos de la base. Aquí va, como
 *    mucho, su tamaño.
 *  - De un error se registra el código y el mensaje, no el objeto entero.
 */

export type Nivel = "debug" | "info" | "aviso" | "error";

export type Registro = {
  debug(mensaje: string, campos?: Record<string, unknown>): void;
  info(mensaje: string, campos?: Record<string, unknown>): void;
  aviso(mensaje: string, campos?: Record<string, unknown>): void;
  error(mensaje: string, campos?: Record<string, unknown>): void;
};

const ORDEN: Record<Nivel, number> = { debug: 10, info: 20, aviso: 30, error: 40 };

export function describirError(e: unknown): { codigo?: string; error: string } {
  if (e instanceof Error) {
    const codigo = (e as { code?: unknown }).code;
    return { ...(typeof codigo === "string" ? { codigo } : {}), error: e.message.slice(0, 300) };
  }
  return { error: String(e).slice(0, 300) };
}

export function crearRegistro(minimo: Nivel = "info", escribir: (linea: string) => void = (l) => process.stdout.write(l + "\n")): Registro {
  const emitir = (nivel: Nivel, mensaje: string, campos?: Record<string, unknown>) => {
    if (ORDEN[nivel] < ORDEN[minimo]) return;
    escribir(JSON.stringify({ t: new Date().toISOString(), nivel, msg: mensaje, ...campos }));
  };
  return {
    debug: (m, c) => emitir("debug", m, c),
    info: (m, c) => emitir("info", m, c),
    aviso: (m, c) => emitir("aviso", m, c),
    error: (m, c) => emitir("error", m, c),
  };
}

export const registroMudo: Registro = { debug() {}, info() {}, aviso() {}, error() {} };
