/**
 * Dónde están las gomas, en las tarjetas del dashboard del superadministrador
 * (Jordi, 03/12/2026). Los demás usuarios solo ven los montados.
 *
 * La base da cuántas hay en cada estado (tc_inventario_neumaticos) y aquí se
 * agrupan en lo que una persona reconoce. Todas las gomas caen en un grupo
 * (lo que no se conoce va a «Otros»), así que las tarjetas suman el total:
 * antes «En almacén» solo contaba el estado antiguo 'almacen' y daba 0 con
 * 42 usadas en el almacén.
 */

export type GrupoInventario =
  | "montados" | "almacen" | "papelera" | "no_localizados" | "clasificar"
  | "reparacion" | "recauchutado" | "descartados" | "otros";

export const GRUPOS: Record<GrupoInventario, { nombre: string; estados: string[]; ayuda: string; siempre?: boolean }> = {
  montados: { nombre: "Montados", estados: ["montado"], ayuda: "Puestas en un vehículo", siempre: true },
  almacen: { nombre: "En almacén", estados: ["almacen", "reservado", "stock_nuevo", "stock_usado", "stock_recauchutado"], ayuda: "Nuevas y usadas, listas para montar", siempre: true },
  papelera: { nombre: "Papelera de reciclaje", estados: ["pendiente_reciclaje"], ayuda: "Quitadas para tirar", siempre: true },
  no_localizados: { nombre: "No localizadas", estados: ["no_localizado", "extraviado"], ayuda: "Ficha sin sitio: salió de un vehículo por una corrección", siempre: true },
  clasificar: { nombre: "Por clasificar", estados: ["pendiente_clasificacion", "cuarentena"], ayuda: "Quitadas, falta decidir a dónde van" },
  reparacion: { nombre: "En reparación", estados: ["reparacion", "en_reparacion", "pendiente_reparacion"], ayuda: "En el taller o esperando" },
  recauchutado: { nombre: "Recauchutado", estados: ["en_recauchutado", "pendiente_recauchutado"], ayuda: "Carcasas fuera o esperando" },
  descartados: { nombre: "Descartados", estados: ["descartado", "vendido"], ayuda: "Dadas de baja" },
  otros: { nombre: "Otros", estados: [], ayuda: "Estados sin grupo" },
};

const ORDEN = Object.keys(GRUPOS) as GrupoInventario[];

export interface TarjetaInventario { grupo: GrupoInventario; nombre: string; n: number; ayuda: string }

/** Las tarjetas a enseñar (las fijas siempre; las demás si tienen alguna) y el total. */
export function agruparInventario(porEstado: Record<string, number>): { total: number; tarjetas: TarjetaInventario[] } {
  const cuenta = Object.fromEntries(ORDEN.map((g) => [g, 0])) as Record<GrupoInventario, number>;
  let total = 0;
  for (const [estado, nRaw] of Object.entries(porEstado ?? {})) {
    const n = Number(nRaw) || 0;
    total += n;
    const g = ORDEN.find((k) => GRUPOS[k].estados.includes(estado)) ?? "otros";
    cuenta[g] += n;
  }
  const tarjetas = ORDEN.filter((g) => GRUPOS[g].siempre || cuenta[g] > 0)
    .map((g) => ({ grupo: g, nombre: GRUPOS[g].nombre, n: cuenta[g], ayuda: GRUPOS[g].ayuda }));
  return { total, tarjetas };
}

/** Un vehículo cuyas gomas no cuadran con sus ruedas. */
export interface VehiculoRuedas {
  id: string;
  matricula: string;
  numero_unidad: string | null;
  empresa: string | null;
  posiciones: number;
  montadas: number;
  vacias: string[];
}

export interface InventarioNeumaticos {
  por_estado: Record<string, number>;
  vehiculos: VehiculoRuedas[];
  sin_gomas: number;
}

/** Qué le pasa, dicho para una persona. */
export function problemaRuedas(v: VehiculoRuedas): string {
  const ruedas = (v.vacias ?? []).map((c) => c.replace(/_/g, " ")).join(", ");
  if (v.montadas > v.posiciones) {
    return `${v.montadas} gomas para ${v.posiciones} ruedas${ruedas ? `; vacías: ${ruedas}` : ""}: hay gomas en posiciones que no son de su tipo de vehículo`;
  }
  const n = v.posiciones - v.montadas;
  return `${n} ${n === 1 ? "rueda vacía" : "ruedas vacías"}: ${ruedas || "—"}`;
}
