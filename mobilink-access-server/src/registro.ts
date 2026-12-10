/**
 * Registro de la pasarela en JSON, una línea por evento (journald lo guarda;
 * `journalctl -u mobilink-access-server -o cat | jq` lo lee). Nunca lleva
 * cuerpos de petición, cabeceras, tokens ni contraseñas: sólo lo que se pasa
 * aquí, y los campos con nombre de secreto se tapan igualmente.
 */

import { sanear } from "./audit/auditoria.ts";

export type Nivel = "info" | "aviso" | "error";

export function registrar(nivel: Nivel, mensaje: string, datos: Record<string, unknown> = {}): void {
  if (process.env.VITEST && nivel !== "error") return; // las pruebas, sin ruido
  const linea = JSON.stringify({ ts: new Date().toISOString(), nivel, msg: mensaje, ...(sanear(datos) as object) });
  if (nivel === "error") console.error(linea);
  else console.log(linea);
}
