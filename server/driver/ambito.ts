/**
 * Mobilink Driver · de qué expedientes puede ocuparse quien pregunta.
 *
 * Puro y aparte de `index.ts` para poder probarlo sin base de datos. Las dos
 * funciones reciben lo que YA ha resuelto la guarda a partir de la sesión;
 * nunca nada que venga en el cuerpo o en la consulta.
 */

import type { Ambito } from "./adaptadores.ts";

export type PanelUser = { userId: string; username: string | null; esAdmin: boolean; tallerId: number | null } | null;

export function ambitoAssist(panel: PanelUser): Ambito | null {
  if (!panel) return { todos: true };
  if (panel.esAdmin) return { todos: true };
  if (panel.tallerId != null) return { todos: false, tenantId: panel.tallerId };
  return null;
}

export function ambitoCentral(u: { role: string; controlCenterId: number | null } | undefined): Ambito | null {
  if (!u) return null;
  if (u.role === "superadmin") return { todos: true };
  if (u.controlCenterId == null) return null;
  return { todos: false, tenantId: u.controlCenterId };
}

