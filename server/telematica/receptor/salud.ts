/**
 * Servidor HTTP interno de salud y métricas.
 *
 *   GET /salud     200 si el receptor puede guardar; 503 si no.
 *   GET /metricas  contadores en formato de texto de Prometheus.
 *
 * Es para la plataforma y para la monitorización, NO para internet: escucha
 * por defecto en 127.0.0.1 y no debe publicarse. No devuelve IMEI, IP ni nada
 * que identifique a un equipo o a un cliente.
 */

import http from "node:http";
import type { Almacen } from "./almacen.ts";
import type { Metricas } from "./metricas.ts";
import { describirError, type Registro } from "./registro.ts";

export type ServidorDeSalud = { escuchar(): Promise<{ puerto: number }>; cerrar(): Promise<void> };

export function crearServidorDeSalud(opciones: {
  host: string;
  puerto: number;
  almacen: Almacen;
  metricas: Metricas;
  registro: Registro;
  conexionesAbiertas: () => number;
  entorno: string;
}): ServidorDeSalud {
  const { almacen, metricas, registro } = opciones;
  let cache: { hasta: number; cuerpo: string; codigo: number } | null = null;

  const salud = async (): Promise<{ cuerpo: string; codigo: number }> => {
    // Las comprobaciones de la plataforma llegan cada pocos segundos: no hace
    // falta preguntar a la base en cada una.
    if (cache && cache.hasta > Date.now()) return cache;
    let cuerpo: Record<string, unknown>;
    let codigo = 200;
    try {
      const e = await almacen.salud();
      const avisos: string[] = [];
      if (e.mesesConParticion < 2) avisos.push("quedan_menos_de_2_meses_de_particiones");
      cuerpo = {
        estado: "ok",
        entorno: opciones.entorno,
        esquema: e.versionEsquema,
        mesesConParticion: e.mesesConParticion,
        conexiones: opciones.conexionesAbiertas(),
        avisos,
      };
    } catch (e) {
      codigo = 503;
      cuerpo = { estado: "sin_base_de_datos", entorno: opciones.entorno, conexiones: opciones.conexionesAbiertas() };
      registro.aviso("La comprobación de salud ha fallado", describirError(e));
    }
    cache = { hasta: Date.now() + 5_000, cuerpo: JSON.stringify(cuerpo), codigo };
    return cache;
  };

  const servidor = http.createServer((peticion, respuesta) => {
    const ruta = (peticion.url ?? "").split("?")[0];
    if (peticion.method !== "GET") {
      respuesta.writeHead(405).end();
    } else if (ruta === "/salud") {
      void salud().then(({ cuerpo, codigo }) => {
        respuesta.writeHead(codigo, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(cuerpo);
      });
    } else if (ruta === "/metricas") {
      respuesta.writeHead(200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" }).end(metricas.enTexto());
    } else {
      respuesta.writeHead(404).end();
    }
  });
  servidor.requestTimeout = 10_000;
  servidor.headersTimeout = 10_000;

  return {
    escuchar: () =>
      new Promise((resolver, rechazar) => {
        servidor.once("error", rechazar);
        servidor.listen(opciones.puerto, opciones.host, () => {
          servidor.off("error", rechazar);
          resolver({ puerto: (servidor.address() as { port: number }).port });
        });
      }),
    cerrar: () => new Promise((r) => servidor.close(() => r())),
  };
}
