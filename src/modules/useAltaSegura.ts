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
 *   · si ya se creó, la recupera (`alRecuperar`, con la clave y el borrador
 *     para terminar lo que faltara, como el seguimiento en modo legado);
 *   · si no consta, devuelve su borrador para restaurarlo (`alRestaurar`).
 *
 * Al cerrar sesión no se borra nada: un alta incierta solo desaparece cuando
 * su resultado es seguro (ver `altaSegura.ts`).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  almacenDelNavegador, crearAsistenciaSegura, descartarPendiente, revisarPendiente, usuarioDeToken,
  type Almacen, type AsistenciaCreada, type ConsultaAnular, type ResultadoAltaSegura,
} from "./altaSegura";
import {
  anularAltaPorClave, consultarAltaPorClave, ErrorAltaHttp, estadoAltaSeguraEnServidor, reclamarSeguimientoDeAlta,
} from "./roadsideAssistanceApi";
import { tokenSesionActual } from "./sesionToken";

const ALMACEN_VACIO: Almacen = { getItem: () => null, setItem: () => {}, removeItem: () => {}, claves: () => [] };

export function useAltaSegura<D>(opts: {
  alRecuperar: (asistencia: AsistenciaCreada, alta: { clave: string; draft: D }) => void;
  alRestaurar: (draft: D) => void;
}) {
  const [activa, setActiva] = useState(false);
  const [retencionMs, setRetencionMs] = useState<number | null>(null);
  const [pendiente, setPendiente] = useState(false);
  const almacen = useMemo(() => almacenDelNavegador() ?? ALMACEN_VACIO, []);
  const usuario = usuarioDeToken(tokenSesionActual());
  const opcionesRef = useRef(opts);
  useEffect(() => {
    opcionesRef.current = opts;
  });

  useEffect(() => {
    let vivo = true;
    void estadoAltaSeguraEnServidor().then((e) => {
      if (!vivo) return;
      setActiva(e.activa);
      setRetencionMs(e.retencionMs);
    });
    return () => { vivo = false; };
  }, []);

  const revisar = useCallback(async () => {
    const r = await revisarPendiente<D>({ almacen, usuario, consultar: consultarAltaPorClave });
    if (r.tipo === "creada") {
      setPendiente(false);
      opcionesRef.current.alRecuperar(r.asistencia, { clave: r.clave, draft: r.draft });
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
      /** `clave`: la del borrador de la captura v2 (C3b); el servidor exige esa y no otra. */
      opciones: { confirmarClaveNueva?: boolean; clave?: string } = {}
    ): Promise<ResultadoAltaSegura<D>> => {
      const clave = opciones.clave;
      const r = await crearAsistenciaSegura<D>(
        draft,
        {
          almacen,
          usuario,
          retencionMs,
          consultar: consultarAltaPorClave,
          ...(clave ? { nuevaClave: () => clave } : {}),
          enviar: async (d, clave) => {
            try {
              return { status: 200, cuerpo: (await enviar(d, clave)) as Record<string, unknown> | null };
            } catch (e) {
              if (e instanceof ErrorAltaHttp) return { status: e.status, cuerpo: e.cuerpo };
              throw e; // sin respuesta: corte, tiempo agotado…
            }
          },
        },
        { confirmarClaveNueva: opciones.confirmarClaveNueva }
      );
      setPendiente(r.tipo === "incierta" || r.tipo === "clave_caducada");
      return r;
    },
    [almacen, usuario, retencionMs]
  );

  /**
   * Descartar el alta pendiente: el servidor anula la clave, así que si la
   * petición original llega tarde no crea nada. Si ya se creó, se recupera.
   */
  const descartar = useCallback(async (): Promise<{ ok: boolean; mensaje: string }> => {
    const r = await descartarPendiente<D>({
      almacen, usuario,
      anular: (clave) => anularAltaPorClave(clave) as Promise<ConsultaAnular>,
    });
    if (r.tipo === "creada") {
      setPendiente(false);
      opcionesRef.current.alRecuperar(r.asistencia, { clave: r.clave, draft: r.draft });
      return { ok: false, mensaje: `No se descarta: la asistencia sí se creó (#${r.asistencia?.id}).` };
    }
    if (r.tipo === "sin_conexion") {
      return { ok: false, mensaje: "Sin conexión no se puede descartar con seguridad. Tus datos siguen aquí; inténtalo con cobertura." };
    }
    setPendiente(false);
    return { ok: true, mensaje: r.tipo === "nada" ? "No había ningún alta pendiente." : "Alta pendiente descartada." };
  }, [almacen, usuario]);

  /**
   * Modo legado: tras recuperar un alta cuya respuesta se perdió, ¿mando yo el
   * seguimiento? Solo si el servidor me lo reserva (una vez por clave).
   */
  const reclamarSeguimiento = useCallback((clave: string) => reclamarSeguimientoDeAlta(clave), []);

  return { activa, pendiente, crear, descartar, reclamarSeguimiento };
}
