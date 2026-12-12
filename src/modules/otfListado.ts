/**
 * El listado de OTF del diseño nuevo: búsqueda y agrupación por fecha. Puro,
 * probado en otfListado.test.ts.
 */

import type { PestanaOtf } from "../components/MenuOtf";

export type OtfDeLista = {
  id: number;
  clientName?: string | null; baseName?: string | null; direccion?: string | null;
  assignedTechName?: string | null; assignedVehicleName?: string | null;
  status?: string | null;
  fechaProgramadaMs?: number | null; createdAtMs?: number | null; updatedAtMs?: number | null;
  /** Si el servidor las manda algún día, también se buscan (hoy el listado no las trae). */
  matriculas?: string[] | null;
};

const sinAcentos = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Cliente, ubicación, operario, furgoneta y matrícula (sin espacios ni guiones). */
export function coincideBusqueda(o: OtfDeLista, texto: string): boolean {
  const t = sinAcentos(texto.trim());
  if (!t) return true;
  const campos = [o.clientName, o.baseName, o.direccion, o.assignedTechName, o.assignedVehicleName]
    .filter(Boolean).map((s) => sinAcentos(String(s)));
  if (campos.some((c) => c.includes(t))) return true;
  const compacto = t.replace(/[\s-]/g, "");
  return compacto.length > 0 && (o.matriculas ?? []).some((m) => sinAcentos(m).replace(/[\s-]/g, "").includes(compacto));
}

/** La fecha por la que se agrupa cada OTF según la pestaña. */
export function fechaDeGrupo(o: OtfDeLista, pestana: PestanaOtf | null): number | null {
  if (pestana === "cerradas") return o.updatedAtMs ?? o.createdAtMs ?? null;
  return o.fechaProgramadaMs ?? (pestana === "programadas" ? null : o.createdAtMs ?? null);
}

function inicioDia(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** «Hoy · sábado, 12 de diciembre», «Mañana · …», «Sábado, 19 de diciembre». */
export function tituloDia(ms: number, ahora = Date.now()): string {
  const d = new Date(ms);
  const base = d.toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" });
  const dif = Math.round((inicioDia(ms) - inicioDia(ahora)) / 86_400_000);
  const año = d.getFullYear() !== new Date(ahora).getFullYear() ? ` de ${d.getFullYear()}` : "";
  if (dif === 0) return `Hoy · ${base}${año}`;
  if (dif === 1) return `Mañana · ${base}${año}`;
  if (dif === -1) return `Ayer · ${base}${año}`;
  return `${base.charAt(0).toUpperCase()}${base.slice(1)}${año}`;
}

export type GrupoOtf<T> = { clave: string; titulo: string; otf: T[] };

/** Agrupa respetando el orden que ya trae la lista (cada pestaña ordena a su manera). */
export function agruparPorDia<T extends OtfDeLista>(lista: T[], pestana: PestanaOtf | null, ahora = Date.now()): GrupoOtf<T>[] {
  const grupos: GrupoOtf<T>[] = [];
  const porClave = new Map<string, GrupoOtf<T>>();
  for (const o of lista) {
    const f = fechaDeGrupo(o, pestana);
    const clave = f == null ? "sin-fecha" : String(inicioDia(f));
    let g = porClave.get(clave);
    if (!g) {
      g = { clave, titulo: f == null ? "Sin fecha" : tituloDia(f, ahora), otf: [] };
      porClave.set(clave, g);
      grupos.push(g);
    }
    g.otf.push(o);
  }
  return grupos;
}
