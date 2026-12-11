/**
 * F2-4 · Llamadas de la hoja de ruedas: operaciones (unidad 1), evidencias en
 * el bucket privado (unidad 2) y stock de la empresa del vehículo (unidad 4).
 * Devuelven siempre `{ ok, status, body }`: los errores los traduce
 * `errorEnClaro` (shared/hojaRuedas.ts).
 *
 * F2-8 · Dos clientes con la MISMA forma:
 *  · `hojaApi` (panel): `/api/tyrecontrol/asistencias/:id/…` con la sesión del
 *    panel (`getAdminHeaders` + `apiFetch`).
 *  · `crearHojaApiOperario(sesion)` (web del técnico, /operario/asistencias):
 *    `/api/roadside-operator/assistances/:id/…` con las cabeceras
 *    `x-roadside-operator-*`, como el resto de esa web.
 * Los componentes (`RuedasTyreControl`, `HojaRueda`, `OperacionesRuedas`) lo
 * toman del contexto (`useHojaApi`); sin proveedor, el del panel.
 *
 * `capacidades` dice lo que el servidor deja hacer a cada uno: el técnico solo
 * toca BORRADOR (D3), no recomprueba ni anula, y no ve el almacén de la
 * empresa ni los ids de TC (no hay testigo de montaje en lo que recibe).
 */
import { createContext, useContext } from "react";

import { apiFetch } from "../../modules/apiFetch";
import type { RoadsideOperatorSession } from "../../modules/roadsideOperatorApi";
import { API_BASE, getAdminHeaders } from "../../modules/workshopApi";
import type { KindFoto, OperacionHoja } from "../../../shared/hojaRuedas";
import {
  CAPACIDADES_PANEL, CAPACIDADES_TECNICO, nuevoUuid, opDeTecnico, ruedasDeTecnico,
  type Capacidades, type Evidencia, type ProductoStock, type RespuestaRuedas,
} from "./hojaApiLogica";

export * from "./hojaApiLogica";

export type Respuesta<T> = { ok: boolean; status: number; body: T & { error?: string } };

type Transporte = {
  /** Cabeceras de autenticación (sin Content-Type). */
  cabeceras: () => Record<string, string>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Prefijo de la asistencia: `/api/tyrecontrol/asistencias/7` o `/api/roadside-operator/assistances/7`. */
  base: (id: number) => string;
  /** Ruta de las evidencias, relativa a `base`. */
  evidencias: string;
};

type ConOp = { operacion: OperacionHoja; creada?: boolean };

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- cuerpo JSON del servidor
async function llamar<T = any>(t: Transporte, ruta: string, init: { method?: string; body?: unknown } = {}): Promise<Respuesta<T>> {
  try {
    const r = await t.fetch(`${API_BASE}${ruta}`, {
      method: init.method ?? "GET",
      headers: { ...t.cabeceras(), ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const body = (await r.json().catch(() => ({}))) as T & { error?: string };
    return { ok: r.ok, status: r.status, body };
  } catch {
    return { ok: false, status: 0, body: { error: "sin_conexion" } as T & { error?: string } };
  }
}

const noPermitido = <T>(): Promise<Respuesta<T>> =>
  Promise.resolve({ ok: false, status: 403, body: { error: "sin_permiso" } as T & { error?: string } });

function crearCliente(t: Transporte, capacidades: Capacidades, adaptarOp: (o: OperacionHoja) => OperacionHoja,
  adaptarRuedas: (b: unknown) => RespuestaRuedas) {
  const ops = (id: number, resto = "") => `${t.base(id)}/ruedas/operaciones${resto}`;
  const conOp = (r: Respuesta<ConOp>): Respuesta<ConOp> => (r.ok && r.body.operacion ? { ...r, body: { ...r.body, operacion: adaptarOp(r.body.operacion) } } : r);

  const cliente = {
    capacidades,
    /** El plano de los vehículos vinculados. 404 = llaves apagadas o asistencia ajena: no se pinta nada. */
    async ruedas(id: number): Promise<Respuesta<RespuestaRuedas>> {
      const r = await llamar(t, `${t.base(id)}/ruedas`);
      return r.ok ? { ...r, body: adaptarRuedas(r.body) } : r;
    },
    async listar(id: number) {
      const r = await llamar<{ operaciones: OperacionHoja[]; fueraDePiloto?: boolean }>(t, ops(id));
      return r.ok ? { ...r, body: { ...r.body, operaciones: (r.body.operaciones ?? []).map(adaptarOp) } } : r;
    },
    /** El técnico no tiene la ruta de una sola: se busca en la lista. */
    async leer(id: number, opId: number): Promise<Respuesta<ConOp>> {
      if (capacidades.editarPendiente) return conOp(await llamar<ConOp>(t, ops(id, `/${opId}`)));
      const r = await cliente.listar(id);
      const op = r.ok ? r.body.operaciones.find((o) => o.id === opId) : undefined;
      if (op) return { ok: true, status: 200, body: { operacion: op } };
      return { ok: false, status: r.ok ? 404 : r.status, body: { error: r.ok ? "operacion_no_encontrada" : r.body.error } as ConOp & { error?: string } };
    },
    crear: async (id: number, cuerpo: Record<string, unknown>) => conOp(await llamar<ConOp>(t, ops(id), { method: "POST", body: cuerpo })),
    editar: async (id: number, opId: number, cuerpo: Record<string, unknown>) =>
      conOp(await llamar<ConOp>(t, ops(id, `/${opId}`), { method: "PATCH", body: cuerpo })),
    enviar: async (id: number, opId: number, version: number) =>
      conOp(await llamar<ConOp>(t, ops(id, `/${opId}/enviar-validar`), { method: "POST", body: { version } })),
    recomprobar: async (id: number, opId: number, version: number) => (capacidades.recomprobar
      ? conOp(await llamar<ConOp>(t, ops(id, `/${opId}/recomprobar`), { method: "POST", body: { version } })) : noPermitido<ConOp>()),
    anular: async (id: number, opId: number, version: number, motivo: string) => (capacidades.anular
      ? conOp(await llamar<ConOp>(t, ops(id, `/${opId}`), { method: "DELETE", body: { version, motivo } })) : noPermitido<ConOp>()),
    stock: (id: number, rol: string) => (capacidades.stock
      ? llamar<{ productos: ProductoStock[] }>(t, `${t.base(id)}/ruedas/stock?rol=${encodeURIComponent(rol)}`)
      : noPermitido<{ productos: ProductoStock[] }>()),
    evidencias: (id: number, clientOpId: string) =>
      llamar<{ evidencias: Evidencia[] }>(t, `${t.base(id)}/${t.evidencias}?clientOpId=${encodeURIComponent(clientOpId)}`),
    urlEvidencia: (id: number, eid: number) => llamar<{ url: string }>(t, `${t.base(id)}/${t.evidencias}/${eid}/url`),

    /** Sube una foto al bucket privado con el `clientOpId` de la operación (aunque aún no exista). */
    async subirFoto(id: number, p: { clientOpId: string; rol: string; kind: KindFoto; fichero: File }): Promise<Respuesta<{ evidencia: Evidencia }>> {
      const fd = new FormData();
      fd.append("clientOpId", p.clientOpId);
      fd.append("rol", p.rol);
      fd.append("kind", p.kind);
      fd.append("clientActionId", nuevoUuid());
      if (p.fichero.lastModified) fd.append("capturadaAtMs", String(p.fichero.lastModified));
      fd.append("file", p.fichero);
      try {
        const r = await t.fetch(`${API_BASE}${t.base(id)}/${t.evidencias}`, { method: "POST", headers: t.cabeceras(), body: fd });
        return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
      } catch {
        return { ok: false, status: 0, body: { error: "sin_conexion" } as { evidencia: Evidencia; error?: string } };
      }
    },
  };
  return cliente;
}

export type HojaApi = ReturnType<typeof crearCliente>;

/* ── Panel ───────────────────────────────────────────────────────────────── */

export const hojaApi: HojaApi = crearCliente(
  {
    cabeceras: () => getAdminHeaders() as Record<string, string>,
    fetch: (url, init) => apiFetch(url, init),
    base: (id) => `/api/tyrecontrol/asistencias/${id}`,
    evidencias: "evidencias",
  },
  CAPACIDADES_PANEL,
  (o) => o,
  (b) => b as RespuestaRuedas,
);

/* ── Técnico (web del operario) ──────────────────────────────────────────── */

export function crearHojaApiOperario(sesion: RoadsideOperatorSession): HojaApi {
  return crearCliente(
    {
      cabeceras: () => ({ "x-roadside-operator-name": sesion.techName, "x-roadside-operator-code": sesion.code }),
      fetch: (url, init) => fetch(url, init),
      base: (id) => `/api/roadside-operator/assistances/${id}`,
      evidencias: "tc-evidencias",
    },
    CAPACIDADES_TECNICO,
    opDeTecnico,
    ruedasDeTecnico,
  );
}

/* ── Contexto ────────────────────────────────────────────────────────────── */

export const HojaApiContexto = createContext<HojaApi>(hojaApi);
export const useHojaApi = (): HojaApi => useContext(HojaApiContexto);

