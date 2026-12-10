/**
 * Alta segura (A2) para el formulario «Nueva asistencia».
 *
 * Solo hace algo si el servidor tiene activa el alta idempotente
 * (`ASSIST_ALTA_IDEMPOTENTE=1`). Apagada, `activa` es `false` y el formulario
 * sigue exactamente como antes.
 *
 * Además de crear con clave, vigila los momentos en los que en el iPhone se
 * pierde el hilo: al abrir el formulario (tras recargar o reabrir Safari) y al
 * volver a la pestaña (de WhatsApp a Safari). Si había un alta a medias:
 *
 *   · si ya se creó, la recupera (`alRecuperar`);
 *   · si no consta, devuelve su borrador para restaurarlo (`alRestaurar`).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  almacenDelNavegador, crearAsistenciaSegura, leerPendiente, olvidarPendiente, revisarPendiente, usuarioDeToken,
  type Almacen, type AsistenciaCreada, type ResultadoAltaSegura,
} from "./altaSegura";
import { altaSeguraActivaEnServidor, consultarAltaPorClave, ErrorAltaHttp } from "./roadsideAssistanceApi";
import { tokenSesionActual } from "./sesionToken";

const ALMACEN_VACIO: Almacen = { getItem: () => null, setItem: () => {}, removeItem: () => {}, claves: () => [] };

export function useAltaSegura<D>(opts: {
  alRecuperar: (asistencia: AsistenciaCreada) => void;
  alRestaurar: (draft: D) => void;
}) {
  const [activa, setActiva] = useState(false);
  const [pendiente, setPendiente] = useState(false);
  const almacen = useMemo(() => almacenDelNavegador() ?? ALMACEN_VACIO, []);
  const usuario = usuarioDeToken(tokenSesionActual());
  const opcionesRef = useRef(opts);
  useEffect(() => {
    opcionesRef.current = opts;
  });

  useEffect(() => {
    let vivo = true;
    void altaSeguraActivaEnServidor().then((a) => { if (vivo) setActiva(a); });
    return () => { vivo = false; };
  }, []);

  const revisar = useCallback(async () => {
    const r = await revisarPendiente<D>({ almacen, usuario, consultar: consultarAltaPorClave });
    if (r.tipo === "creada") {
      setPendiente(false);
      opcionesRef.current.alRecuperar(r.asistencia);
    } else if (r.tipo === "pendiente") {
      setPendiente(true);
      opcionesRef.current.alRestaurar(r.pendiente.draft);
    } else {
      setPendiente(false);
    }
  }, [almacen, usuario]);

  // Al abrir (tras recargar o reabrir Safari) y al volver a la pestaña.
  useEffect(() => {
    if (!activa) return;
    const primera = window.setTimeout(() => void revisar(), 0);
    const alVolver = () => { if (document.visibilityState === "visible") void revisar(); };
    document.addEventListener("visibilitychange", alVolver);
    window.addEventListener("pageshow", alVolver);
    return () => {
      window.clearTimeout(primera);
      document.removeEventListener("visibilitychange", alVolver);
      window.removeEventListener("pageshow", alVolver);
    };
  }, [activa, revisar]);

  const crear = useCallback(
    async (
      draft: D,
      enviar: (draft: D, clave: string) => Promise<unknown>,
      opciones: { confirmarClaveNueva?: boolean } = {}
    ): Promise<ResultadoAltaSegura> => {
      const r = await crearAsistenciaSegura<D>(
        draft,
        {
          almacen,
          usuario,
          consultar: consultarAltaPorClave,
          enviar: async (d, clave) => {
            try {
              return { status: 200, cuerpo: (await enviar(d, clave)) as Record<string, unknown> | null };
            } catch (e) {
              if (e instanceof ErrorAltaHttp) return { status: e.status, cuerpo: e.cuerpo };
              throw e; // sin respuesta: corte, tiempo agotado…
            }
          },
        },
        opciones
      );
      setPendiente(r.tipo === "incierta" || r.tipo === "clave_caducada");
      return r;
    },
    [almacen, usuario]
  );

  /** Descartar el alta pendiente: solo si el servidor confirma que no consta. */
  const descartar = useCallback(async (): Promise<{ ok: boolean; mensaje: string }> => {
    const p = leerPendiente<D>(almacen, usuario);
    if (!p) { setPendiente(false); return { ok: true, mensaje: "No había ningún alta pendiente." }; }
    const c = await consultarAltaPorClave(p.clave);
    if (c.estado === "creada") {
      olvidarPendiente(almacen, usuario);
      setPendiente(false);
      opcionesRef.current.alRecuperar(c.asistencia);
      return { ok: false, mensaje: `No se descarta: la asistencia sí se creó (#${c.asistencia?.id}).` };
    }
    if (c.estado === "sin_conexion") {
      return { ok: false, mensaje: "Sin conexión no se puede comprobar si se creó. Inténtalo con cobertura." };
    }
    olvidarPendiente(almacen, usuario);
    setPendiente(false);
    return { ok: true, mensaje: "Alta pendiente descartada." };
  }, [almacen, usuario]);

  return { activa, pendiente, crear, descartar };
}
