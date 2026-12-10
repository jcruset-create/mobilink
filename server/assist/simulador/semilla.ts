/**
 * Alta móvil y WhatsApp · semilla del piloto en STAGING, al arrancar.
 *
 * Ejecuta `scripts/alta-movil/semilla-staging-alta-movil.sql`: segundo
 * operador (si ya existe su usuario en el Supabase de pruebas), furgonetas de
 * pruebas con Webfleet simulado y técnicos de pruebas aptos para carretera.
 *
 * Doble cierre: solo se llama con `simuladorPermitido()`, y el propio SQL se
 * para si la base no lleva la marca `mobilink.entorno = 'pruebas'`. Repetible.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import db from "../../db.ts";
import { simuladorPermitido } from "./index.ts";

export const RUTA_SEMILLA = join(dirname(fileURLToPath(import.meta.url)), "../../../scripts/alta-movil/semilla-staging-alta-movil.sql");

export async function sembrarPiloto(): Promise<void> {
  if (!simuladorPermitido()) return;
  const r = await db.query(readFileSync(RUTA_SEMILLA, "utf8"));
  const filas = (Array.isArray(r) ? r[r.length - 1] : r).rows as { que: string; cuantos: string }[];
  console.log(`[simulador] semilla del piloto: ${filas.map((f) => `${f.que}=${f.cuantos}`).join(", ")}`);
}
