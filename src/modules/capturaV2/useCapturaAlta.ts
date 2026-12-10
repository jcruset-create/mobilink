/**
 * Alta móvil y WhatsApp · C3b: la captura de WhatsApp en la pantalla de alta.
 *
 * Lo que hace por la persona que está en el iPhone:
 *   · al volver a Safari (cambio de app, bloqueo, pestaña), refresca solo;
 *   · si Safari se recarga o se cierra, al volver recupera el borrador: el
 *     del servidor (la captura sigue allí) y lo escrito en el formulario
 *     (guardado en este dispositivo, por usuario);
 *   · nunca reinicia una captura ni pide recargar a mano;
 *   · «Abrir WhatsApp» solo abre la conversación: no envía nada.
 *
 * Sin la captura v2 en el servidor (apagada, o sin sesión personal), no hace
 * nada y el alta es la de siempre.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { usuarioDeToken } from "../altaSegura";
import type { RoadsideAssistanceDraft } from "../roadsideAssistanceTypes";
import { tokenSesionActual } from "../sesionToken";
import {
  capturaV2Api, ErrorCaptura,
  type Accion, type DetalleBorrador, type EstadoCapturaV2, type MensajeCaptura, type MensajeSinAsignar, type ResumenCaptura, type TelefonoReenvio,
} from "./api";

/** Interruptor del panel: apagado salvo `VITE_ALTA_MOVIL_V2=1`. */
export const ALTA_MOVIL_V2: boolean = import.meta.env.VITE_ALTA_MOVIL_V2 === "1";

const CADA_MS = 4_000;
const GUARDADO_DURA_MS = 72 * 3_600_000;
const PREFIJO = "mobilink-alta-movil:";

/** Lo que se guarda en el dispositivo para recuperar el alta tras cerrar Safari. */
export type Guardado = {
  v: 1;
  usuario: string;
  borradorId: string | null;
  sesionId: number | null;
  form: RoadsideAssistanceDraft | null;
  aplicados: string[];
  /** Valor que la captura puso en cada campo del formulario. */
  puestos?: Record<string, string>;
  fuenteUbicacion: string | null;
  seguimientoConfirmadoPara: string | null;
  guardadoAtMs: number;
};

type AlmacenSimple = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function almacen(): AlmacenSimple | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function leerGuardado(a: AlmacenSimple | null, usuario: string, ahoraMs = Date.now()): Guardado | null {
  try {
    const g = JSON.parse(a?.getItem(PREFIJO + usuario) ?? "null") as Guardado | null;
    if (!g || g.v !== 1 || g.usuario !== usuario) return null;
    if (ahoraMs - g.guardadoAtMs > GUARDADO_DURA_MS) {
      a?.removeItem(PREFIJO + usuario);
      return null;
    }
    return g;
  } catch {
    return null;
  }
}

export function escribirGuardado(a: AlmacenSimple | null, g: Guardado): void {
  try {
    a?.setItem(PREFIJO + g.usuario, JSON.stringify(g));
  } catch { /* sin espacio o modo privado: se sigue sin guardar */ }
}

export function borrarGuardado(a: AlmacenSimple | null, usuario: string): void {
  try {
    a?.removeItem(PREFIJO + usuario);
  } catch { /* noop */ }
}

/**
 * Lo guardado en este dispositivo, al abrir la pantalla (para inicializar el
 * formulario sin pasar por un efecto). Solo en la pantalla de alta móvil.
 */
export function guardadoAlAbrir(): Guardado | null {
  if (!ALTA_MOVIL_V2 || typeof window === "undefined" || window.matchMedia?.("(max-width: 767px)").matches !== true) return null;
  return leerGuardado(almacen(), usuarioDeToken(tokenSesionActual()));
}

/** El enlace de «Abrir WhatsApp»: la conversación con Mobilink, SIN texto. */
export function enlaceWhatsapp(numero: string | null | undefined): string | null {
  const d = String(numero ?? "").replace(/\D/g, "");
  return d.length >= 8 ? `https://wa.me/${d}` : null;
}

export type EstadoVisible = "sin_captura" | "activa" | "pausada" | "cerrada" | "caducada" | "convertida";

export function estadoVisible(detalle: DetalleBorrador | null, captura: ResumenCaptura | null): EstadoVisible {
  if (detalle?.borrador.estado === "convertido") return "convertida";
  if (detalle && ["caducado", "descartado", "purgado"].includes(detalle.borrador.estado)) return "caducada";
  if (!captura) return "sin_captura";
  return captura.estado;
}

/**
 * `activo`: pantalla de alta móvil (guarda el formulario en el dispositivo).
 * `conAltaSegura`: A2 encendida en el servidor; sin ella la captura no se ofrece
 * (el servidor exige la clave del borrador para vincularla al alta).
 */
export function useCapturaAlta(activo: boolean, conAltaSegura: boolean) {
  const usuario = usuarioDeToken(tokenSesionActual());
  const a = useMemo(() => almacen(), []);
  const [estado, setEstado] = useState<EstadoCapturaV2 | null>(null);
  const [telefonos, setTelefonos] = useState<TelefonoReenvio[]>([]);
  const [detalle, setDetalle] = useState<DetalleBorrador | null>(null);
  const [captura, setCaptura] = useState<ResumenCaptura | null>(null);
  const [mensajes, setMensajes] = useState<MensajeCaptura[]>([]);
  const [pendientesAsignar, setPendientesAsignar] = useState<MensajeSinAsignar[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [conexion, setConexion] = useState(true);
  // Lo guardado en este dispositivo (tras recargar o cerrar Safari), leído al abrir.
  const [guardado, setGuardado] = useState<Guardado | null>(() => (activo ? leerGuardado(almacen(), usuario) : null));
  /** Ya se ha mirado si había algo guardado (hasta entonces no se escribe encima). */
  const guardadoLeido = activo;
  const [borradorId, setBorradorId] = useState<string | null>(guardado?.borradorId ?? null);
  const borradorRef = useRef<string | null>(guardado?.borradorId ?? null);
  const sesionRef = useRef<number | null>(guardado?.sesionId ?? null);
  const desdeRef = useRef(0);
  const cargandoRef = useRef(false);

  const disponible = activo && conAltaSegura && estado?.activa === true && estado.sesionPersonal;

  // ¿Está la captura v2 en el servidor? Sin ella, nada de esto se enseña.
  useEffect(() => {
    if (!activo) return;
    let vivo = true;
    capturaV2Api.estado()
      .then((e) => { if (vivo) setEstado(e); })
      .catch(() => { if (vivo) setEstado({ activa: false }); });
    return () => { vivo = false; };
  }, [activo]);

  const refrescar = useCallback(async () => {
    if (!disponible || cargandoRef.current) return;
    cargandoRef.current = true;
    try {
      const [tels, sa] = await Promise.all([
        capturaV2Api.telefonos().catch(() => null),
        capturaV2Api.sinAsignar().catch(() => null),
      ]);
      if (tels) setTelefonos(tels);
      if (sa) setPendientesAsignar(sa);
      const id = borradorRef.current;
      if (id) {
        const d = await capturaV2Api.borrador(id);
        setDetalle(d);
        const viva = d.capturas.find((c) => c.estado !== "cerrada") ?? d.capturas[d.capturas.length - 1] ?? null;
        if (viva) {
          if (sesionRef.current !== viva.sesionId) {
            sesionRef.current = viva.sesionId;
            desdeRef.current = 0;
            setMensajes([]);
          }
          const cap = await capturaV2Api.captura(viva.sesionId, desdeRef.current);
          setCaptura(cap);
          if (cap.nuevos.length) {
            desdeRef.current = Math.max(desdeRef.current, ...cap.nuevos.map((m) => m.received_at));
            setMensajes((prev) => {
              const vistos = new Set(prev.map((m) => m.message_sid));
              return [...prev, ...cap.nuevos.filter((m) => !vistos.has(m.message_sid))];
            });
          }
        } else {
          setCaptura(null);
        }
      }
      setConexion(true);
      setError(null);
    } catch (e) {
      if (e instanceof ErrorCaptura && e.codigo === "SIN_CONEXION") setConexion(false);
      else if (e instanceof ErrorCaptura && (e.status === 404 || e.status === 403) && borradorRef.current) {
        // El borrador ya no existe para este usuario: se suelta (lo del formulario se queda).
        borradorRef.current = null;
        setBorradorId(null);
        sesionRef.current = null;
        setDetalle(null);
        setCaptura(null);
      } else setError(e instanceof Error ? e.message : "No se ha podido leer la captura.");
    } finally {
      cargandoRef.current = false;
    }
  }, [disponible]);

  // Al entrar, cada pocos segundos mientras se ve, y al volver a Safari.
  useEffect(() => {
    if (!disponible) return;
    const t0 = window.setTimeout(() => void refrescar(), 0);
    const intervalo = window.setInterval(() => {
      if (document.visibilityState === "visible") void refrescar();
    }, CADA_MS);
    const alVolver = () => { if (document.visibilityState === "visible") void refrescar(); };
    document.addEventListener("visibilitychange", alVolver);
    window.addEventListener("pageshow", alVolver);
    window.addEventListener("focus", alVolver);
    window.addEventListener("online", alVolver);
    return () => {
      window.clearTimeout(t0);
      window.clearInterval(intervalo);
      document.removeEventListener("visibilitychange", alVolver);
      window.removeEventListener("pageshow", alVolver);
      window.removeEventListener("focus", alVolver);
      window.removeEventListener("online", alVolver);
    };
  }, [disponible, refrescar]);

  /** Guarda en el dispositivo lo necesario para recuperar el alta. */
  const guardar = useCallback((parcial: Partial<Omit<Guardado, "v" | "usuario" | "guardadoAtMs">>) => {
    if (!activo) return;
    setGuardado((prev) => {
      const g: Guardado = {
        v: 1, usuario,
        borradorId: borradorRef.current,
        sesionId: sesionRef.current,
        form: prev?.form ?? null,
        aplicados: prev?.aplicados ?? [],
        puestos: prev?.puestos ?? {},
        fuenteUbicacion: prev?.fuenteUbicacion ?? null,
        seguimientoConfirmadoPara: prev?.seguimientoConfirmadoPara ?? null,
        ...parcial,
        guardadoAtMs: Date.now(),
      };
      escribirGuardado(a, g);
      return g;
    });
  }, [a, activo, usuario]);

  const accion = useCallback(async (fn: () => Promise<unknown>) => {
    setOcupado(true);
    setError(null);
    try {
      await fn();
      await refrescar();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se ha podido completar.");
      throw e;
    } finally {
      setOcupado(false);
    }
  }, [refrescar]);

  /**
   * Alta de un teléfono de reenvío. Devuelve el texto que hay que mandar DESDE
   * ese teléfono («MOBILINK VERIFICAR 123456»); el sistema no envía nada. El
   * código no se guarda en el navegador: si se pierde, se pide otro.
   */
  const registrarTelefono = useCallback(async (telefono: string) => {
    let r: { mensaje: string; caducaAtMs: number | null } | null = null;
    await accion(async () => {
      const x = await capturaV2Api.altaTelefono(telefono, "Mi WhatsApp");
      r = { mensaje: x.mensajeVerificacion, caducaAtMs: x.telefono.codigoCaducaAtMs ?? null };
    });
    return r as { mensaje: string; caducaAtMs: number | null } | null;
  }, [accion]);

  /** Empezar: crea el borrador (si no hay) y abre la captura. */
  const empezar = useCallback(() => accion(async () => {
    if (!borradorRef.current) {
      const b = await capturaV2Api.crearBorrador();
      borradorRef.current = b.id;
      setBorradorId(b.id);
      guardar({ borradorId: b.id });
    }
    try {
      const r = await capturaV2Api.iniciarCaptura(borradorRef.current!);
      sesionRef.current = r.sesionId;
    } catch (e) {
      if (e instanceof ErrorCaptura && e.codigo === "TELEFONO_EN_OTRA_CAPTURA"
        && window.confirm("Tus teléfonos están alimentando otra captura. ¿La pauso y uso esta?")) {
        const r = await capturaV2Api.iniciarCaptura(borradorRef.current!, true);
        sesionRef.current = r.sesionId;
      } else throw e;
    }
    guardar({ sesionId: sesionRef.current });
  }), [accion, guardar]);

  const sesion = () => {
    if (sesionRef.current == null) throw new Error("No hay captura.");
    return sesionRef.current;
  };

  const pausar = useCallback(() => accion(() => capturaV2Api.pausar(sesion())), [accion]);
  const reanudar = useCallback(() => accion(async () => {
    try {
      await capturaV2Api.reanudar(sesion());
    } catch (e) {
      if (e instanceof ErrorCaptura && e.codigo === "TELEFONO_EN_OTRA_CAPTURA"
        && window.confirm("Tus teléfonos están alimentando otra captura. ¿La pauso y uso esta?")) {
        await capturaV2Api.reanudar(sesion(), true);
      } else throw e;
    }
  }), [accion]);
  /** Terminar y analizar: cierra la captura y pide el análisis (si ya se hizo con los mismos mensajes, no se repite). */
  const terminarYAnalizar = useCallback(() => accion(async () => {
    if (captura?.estado !== "cerrada") await capturaV2Api.cerrar(sesion());
    await capturaV2Api.analizar(borradorRef.current!);
  }), [accion, captura?.estado]);
  const analizar = useCallback(() => accion(() => capturaV2Api.analizar(borradorRef.current!)), [accion]);

  /** Un cambio de campo en el borrador (con la revisión vista). Si otro lo cambió, se recarga y se avisa. */
  const cambiar = useCallback((campo: string, a2: Accion) => accion(async () => {
    const rev = detalle?.borrador.revision;
    if (!borradorRef.current || rev == null) return;
    try {
      await capturaV2Api.cambiar(borradorRef.current, rev, [{ campo, accion: a2 }]);
    } catch (e) {
      if (e instanceof ErrorCaptura && e.codigo === "BORRADOR_CAMBIADO") {
        throw new Error("Han llegado datos nuevos mientras revisabas. Míralos y vuelve a elegir.", { cause: e });
      }
      throw e;
    }
  }), [accion, detalle?.borrador.revision]);

  /** Prepara el alta: el servidor da la clave del borrador (la de A2) y lo marca «enviando». */
  const prepararAlta = useCallback(async (): Promise<{ borradorId: string; claveAlta: string } | null> => {
    if (!disponible || !borradorRef.current) return null;
    const r = await capturaV2Api.enviar(borradorRef.current);
    return { borradorId: borradorRef.current, claveAlta: r.claveAlta };
  }, [disponible]);

  /** El alta no se ha creado y se sigue editando: el borrador vuelve a «abierto» (anula la clave en A2). */
  const volverAEditar = useCallback(async () => {
    if (borradorRef.current) await capturaV2Api.volverAEditar(borradorRef.current).catch(() => null);
    await refrescar();
  }, [refrescar]);

  /**
   * Un mensaje sin asignar, a la captura de ESTE alta. Solo lo hace el operador,
   * mensaje a mensaje: nada ambiguo se asigna solo. El servidor comprueba que el
   * mensaje y la captura son suyos, lo registra y no lo duplica.
   */
  const asignarPendiente = useCallback((messageSid: string) => accion(async () => {
    const sesionId = sesionRef.current;
    if (!sesionId) throw new Error("Empieza o abre la captura de este alta para añadirle el mensaje.");
    await capturaV2Api.asignarSinAsignar(messageSid, sesionId);
    setPendientesAsignar((l) => l.filter((m) => m.messageSid !== messageSid));
  }), [accion]);

  /** Descartar un sin asignar: no se borra, queda registrado como descartado. */
  const descartarPendiente = useCallback((messageSid: string) => accion(async () => {
    await capturaV2Api.descartarSinAsignar(messageSid);
    setPendientesAsignar((l) => l.filter((m) => m.messageSid !== messageSid));
  }), [accion]);

  /** Alta creada: se olvida lo guardado en el dispositivo. La captura ya está en la asistencia. */
  const terminado = useCallback(() => {
    borrarGuardado(a, usuario);
    borradorRef.current = null;
    setBorradorId(null);
    sesionRef.current = null;
    desdeRef.current = 0;
    setGuardado(null);
    setDetalle(null);
    setCaptura(null);
    setMensajes([]);
  }, [a, usuario]);

  /** Empezar otra alta desde cero (lo del servidor caduca solo). */
  const descartar = useCallback(() => accion(async () => {
    if (borradorRef.current) await capturaV2Api.descartar(borradorRef.current).catch(() => null);
    terminado();
  }), [accion, terminado]);

  return {
    disponible,
    estado,
    numeroWhatsapp: estado?.activa ? estado.numeroWhatsapp : null,
    /** Solo staging: la página del simulador de mensajes entrantes. */
    simulador: estado?.activa ? (estado.simulador ?? null) : null,
    telefonos,
    telefonosVerificados: telefonos.filter((t) => t.estado === "verificado"),
    detalle,
    captura,
    mensajes,
    sinAsignar: pendientesAsignar.length,
    pendientesAsignar,
    asignarPendiente,
    descartarPendiente,
    error,
    ocupado,
    conexion,
    guardado,
    guardadoLeido,
    estadoVisible: estadoVisible(detalle, captura),
    borradorId,
    guardar,
    refrescar,
    registrarTelefono,
    empezar,
    pausar,
    reanudar,
    terminarYAnalizar,
    analizar,
    cambiar,
    prepararAlta,
    volverAEditar,
    terminado,
    descartar,
  };
}

export type CapturaAlta = ReturnType<typeof useCapturaAlta>;
