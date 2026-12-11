/**
 * F2-8 · Lo puro de `hojaApi.ts` (sin red ni sesión, para probarlo con
 * vitest): qué puede hacer cada cliente, cómo se adapta lo que recibe el
 * técnico a la forma del panel y qué acciones se enseñan.
 */
import type { KindFoto, OperacionHoja } from "../../../shared/hojaRuedas";
import type { RuedaPanel } from "./ruedasLogica";

export type Capacidades = {
  /** Puede editar lo que está PENDIENTE_VALIDAR (la oficina sí; el técnico, solo BORRADOR). */
  editarPendiente: boolean;
  recomprobar: boolean;
  anular: boolean;
  /** Ve el almacén de la empresa del vehículo para elegir el neumático que entra. */
  stock: boolean;
  /** Recibe el testigo de montaje (`montajeActualId`) en el plano y en las operaciones. */
  testigo: boolean;
};

/** Un vehículo del bloque «Ruedas», con la forma del panel (el del técnico se adapta). */
export type VehiculoRuedas = {
  rol: "tractora" | "remolque"; matricula: string;
  vinculo: { estado: string; restringido: boolean };
  vehiculo: {
    matricula: string; marca: string | null; modelo: string | null; tipo: string | null;
    kmTc?: number | null; kmTcActualizadoAt?: string | null;
  } | null;
  plano: {
    imagenUrl: string | null; configuracion: string | null; coordenadas: "tc" | "configuracion" | "ninguna";
    calibrado: boolean; cuadra: boolean; faltan: string[]; sobran: string[]; posiciones: RuedaPanel[];
  } | null;
  error?: string;
};
export type RespuestaRuedas = { vehiculos: VehiculoRuedas[]; hoja?: boolean; fueraDePiloto?: boolean };

export const CAPACIDADES_PANEL: Capacidades = { editarPendiente: true, recomprobar: true, anular: true, stock: true, testigo: true };

export const CAPACIDADES_TECNICO: Capacidades = { editarPendiente: false, recomprobar: false, anular: false, stock: false, testigo: false };

/** Lo que manda `GET /api/roadside-operator/assistances/:id/ruedas` (lista blanca de D3, `planoParaTecnico`). */
type PosicionTecnico = {
  codigo: string; eje: number | null; lado: string | null; interiorExterior: string | null;
  x: number | null; y: number | null; w: number | null; h: number | null;
  neumatico: {
    marca: string | null; modelo: string | null; medida: string | null; dot: string | null;
    identificacion?: { serie: string | null; rfid: string | null };
  } | null;
  ultimaProfundidad: { mm: number; origen: "tc" | "revision"; fecha: string | null } | null;
};
type VehiculoTecnico = {
  rol: "tractora" | "remolque"; matricula: string;
  plano: { imagenUrl: string | null; calibrado: boolean; cuadra: boolean; posiciones: PosicionTecnico[] } | null;
  error?: string;
};

/** Una rueda del técnico con la forma del panel. Sin ids de TC: no hay testigo de montaje. */
export function ruedaDeTecnico(p: PosicionTecnico): RuedaPanel {
  const u = p.ultimaProfundidad;
  return {
    posicionId: null, codigo: p.codigo, nombre: null, eje: p.eje, lado: p.lado, interiorExterior: p.interiorExterior,
    x: p.x, y: p.y, w: p.w, h: p.h, montajeActualId: null,
    neumatico: p.neumatico ? {
      marca: p.neumatico.marca, modelo: p.neumatico.modelo, medida: p.neumatico.medida, dot: p.neumatico.dot,
      serie: p.neumatico.identificacion?.serie ?? null, rfid: p.neumatico.identificacion?.rfid ?? null, estado: null,
      profActualMm: u?.origen === "tc" ? u.mm : null,
    } : null,
    revision: u?.origen === "revision"
      ? { profMm: u.mm, presionBar: null, fecha: u.fecha, alerta: false, neumaticoAusente: false, noAccesible: false } : null,
  };
}

/** La respuesta del técnico con la forma del panel. */
export function ruedasDeTecnico(b: unknown): RespuestaRuedas {
  const x = (b ?? {}) as { vehiculos?: VehiculoTecnico[]; hoja?: boolean };
  return {
    hoja: x.hoja === true,
    vehiculos: (x.vehiculos ?? []).map((v) => ({
      rol: v.rol, matricula: v.matricula, vinculo: { estado: "VINCULADO", restringido: false }, vehiculo: null, error: v.error,
      plano: v.plano ? {
        imagenUrl: v.plano.imagenUrl, configuracion: null, coordenadas: "tc", calibrado: v.plano.calibrado, cuadra: v.plano.cuadra,
        faltan: [], sobran: [], posiciones: v.plano.posiciones.map(ruedaDeTecnico),
      } : null,
    })),
  };
}

/** Las operaciones del técnico no traen sincronización ni testigo: se dejan en null, no en «sin testigo». */
export const opDeTecnico = (o: OperacionHoja): OperacionHoja => ({ ...o, estadoSync: o.estadoSync ?? null });

/**
 * Acciones de una operación según quién mira. La oficina, las de siempre
 * (`accionesOperacion`); el técnico, solo editar y enviar su BORRADOR (D3).
 */
export function accionesSegun(
  cap: Capacidades, base: { editar: boolean; enviar: boolean; recomprobar: boolean; anular: boolean }, op: Pick<OperacionHoja, "estado" | "aviso">,
) {
  if (cap.editarPendiente) return base;
  const suyo = op.estado === "BORRADOR" && op.aviso !== "vehiculo_cambiado";
  return { editar: suyo, enviar: suyo, recomprobar: false, anular: false };
}

export type ProductoStock = { productoId: string; marca: string | null; modelo: string | null; medida: string | null; nuevo: number; usado: number };
export type Evidencia = { id: number; clientOpId: string; rol: string; kind: KindFoto; createdAtMs: number; subidoPor: string };

/** UUID v4 generado en el cliente (el `clientOpId` de cada operación y el id de cada subida). */
export function nuevoUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
