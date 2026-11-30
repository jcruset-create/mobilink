/**
 * La cola de impresión, lo que se puede probar sin base: qué PDF tiene que
 * pedir el PC para cada trabajo y si una impresora está «conectada».
 */

export interface Trabajo {
  id: string;
  tipo: "revision" | "dia";
  revision_id: string | null;
  tecnico_id: string | null;
  fecha: string | null;
  filtro_empresa_id: string | null;
  descripcion: string | null;
}

/** Sin latido en este tiempo, la impresora se da por apagada. */
export const LATIDO_VIVO_MS = 45_000;
/** Un trabajo recogido que no se ha confirmado en este tiempo vuelve a la cola (el PC se cerró). */
export const RECOGIDO_CADUCA_MS = 3 * 60_000;

export function enLinea(ultimoLatido: string | null | undefined, ahora = Date.now()): boolean {
  if (!ultimoLatido) return false;
  const t = Date.parse(ultimoLatido);
  return Number.isFinite(t) && ahora - t < LATIDO_VIVO_MS;
}

/** La ruta del PDF que el PC baja con su sesión (las mismas que usa la web). */
export function rutaPdf(t: Trabajo): string | null {
  if (t.tipo === "revision" && t.revision_id) {
    return `/api/tyrecontrol/informes/revision/${encodeURIComponent(t.revision_id)}/pdf`;
  }
  if (t.tipo === "dia" && t.tecnico_id && t.fecha) {
    const q = new URLSearchParams({ tecnico: t.tecnico_id, fecha: t.fecha });
    if (t.filtro_empresa_id) q.set("empresa", t.filtro_empresa_id);
    return `/api/tyrecontrol/informes/revisiones-dia/pdf?${q}`;
  }
  return null;
}
