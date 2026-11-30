/**
 * La empresa activa de la sesión, para todo TyreControl.
 *
 * El porqué y las reglas —cuándo se pregunta, qué se recuerda— están en
 * `services/empresaActiva.ts`, que es la parte probada. Esto es el pegamento
 * con React: carga la lista una vez, decide, y se lo ofrece a las pantallas.
 *
 * ── Para una pantalla ───────────────────────────────────────────────────────
 *
 *     const { empresaId, empresa } = useEmpresaActiva();
 *
 * y nada más: sin `listarEmpresas()`, sin `useState` de empresa, sin
 * `<select>`. La pantalla que haga eso por su cuenta vuelve a ser la
 * elección número veintisiete.
 *
 * ── Convivencia con lo que aún no está convertido ───────────────────────────
 *
 * Las pantallas se convierten de una en una. Las que todavía tienen su propio
 * desplegable siguen funcionando EXACTAMENTE igual: este contexto no las toca
 * ni les quita nada. Lo único que cambia para todas es el diálogo de entrada.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { listarEmpresas } from "../services/data";
import { decidirAlEntrar, guardarEleccion, leerDeSesion, leerUltima } from "../services/empresaActiva";
import type { Empresa } from "../types";
import { useTyreAuth } from "./TyreAuthContext";

/**
 *  cargando  → todavía no se sabe qué empresas ve este usuario.
 *  libre     → no hay lista (vacía, o falló): no se bloquea nada.
 *  preguntar → ve varias y aún no ha elegido en esta sesión.
 *  lista     → hay empresa activa.
 */
export type FaseEmpresa = "cargando" | "libre" | "preguntar" | "lista";

type Valor = {
  fase: FaseEmpresa;
  /** La empresa activa. Cadena vacía mientras no la haya. */
  empresaId: string;
  empresa: Empresa | null;
  /** Las que este usuario puede ver, por nombre. */
  empresas: Empresa[];
  /** `false` con una sola: no hay nada a lo que cambiar. */
  puedeCambiar: boolean;
  /** La última usada en este navegador, para preseleccionarla. */
  ultima: string | null;
  /** Fija la empresa activa para todas las pantallas. */
  elegir: (empresaId: string) => void;
  /** El diálogo de cambio abierto desde la cabecera. */
  cambiando: boolean;
  abrirCambio: () => void;
  cerrarCambio: () => void;
  /** Por qué no hay lista, si falló. */
  error: string;
};

const Contexto = createContext<Valor | null>(null);

export function EmpresaActivaProvider({ children }: { children: ReactNode }) {
  const { user } = useTyreAuth();
  const userId = user?.id ?? "";

  const [empresas, setEmpresas] = useState<Empresa[]>([]);
  const [fase, setFase] = useState<FaseEmpresa>("cargando");
  const [empresaId, setEmpresaId] = useState("");
  const [ultima, setUltima] = useState<string | null>(null);
  const [cambiando, setCambiando] = useState(false);
  const [error, setError] = useState("");

  // Una vez por usuario. Si otro usuario entra en el mismo navegador, se
  // vuelve a decidir con SU lista y SU última empresa.
  //
  // Depende del ID y no del objeto `user`: Supabase entrega un objeto nuevo
  // en cada refresco del token —una vez por hora— y con él esto se volvería
  // a ejecutar, o sea que el diálogo saltaría cada hora en mitad del trabajo.
  useEffect(() => {
    // Sin usuario no hay nada que decidir. No debería pasar —esto vive dentro
    // de ProtectedRoute—, pero si pasa NO se deja el programa en «Cargando…»
    // para siempre: se suelta y cada pantalla sigue como hasta ahora.
    if (!userId) { setFase("libre"); return; }
    let vivo = true;
    setFase("cargando");
    setEmpresaId("");
    setCambiando(false);
    // Lo mismo si la lista no contesta: a los ocho segundos se deja pasar. Un
    // guardia que puede dejar fuera a todo el mundo por una petición colgada
    // es peor que no tener guardia. Si la lista llega después, se aplica.
    const rescate = setTimeout(() => {
      if (vivo) setFase((f) => (f === "cargando" ? "libre" : f));
    }, 8000);
    listarEmpresas()
      .then((lista) => {
        if (!vivo) return;
        const u = leerUltima(userId);
        const d = decidirAlEntrar({ empresas: lista, enSesion: leerDeSesion(userId), ultima: u });
        setEmpresas(lista);
        setUltima(u);
        setError("");
        if (d.tipo === "directa" || d.tipo === "sesion") {
          setEmpresaId(d.empresaId);
          setFase("lista");
        } else if (d.tipo === "preguntar") {
          setFase("preguntar");
        } else {
          setFase("libre");
        }
      })
      .catch((e: unknown) => {
        // Esto es comodidad, no seguridad: si la lista no carga, no se cierra
        // el programa. Cada pantalla sigue como hasta ahora.
        if (!vivo) return;
        setEmpresas([]);
        setError(e instanceof Error ? e.message : "No se pudieron cargar las empresas");
        setFase("libre");
      });
    return () => { vivo = false; clearTimeout(rescate); };
  }, [userId]);

  const elegir = useCallback((id: string) => {
    if (!id) return;
    if (userId) guardarEleccion(userId, id);
    setEmpresaId(id);
    setUltima(id);
    setFase("lista");
    setCambiando(false);
  }, [userId]);

  const valor = useMemo<Valor>(() => ({
    fase,
    empresaId,
    empresa: empresas.find((e) => e.id === empresaId) ?? null,
    empresas,
    puedeCambiar: empresas.length > 1,
    ultima,
    elegir,
    cambiando,
    abrirCambio: () => setCambiando(true),
    cerrarCambio: () => setCambiando(false),
    error,
  }), [fase, empresaId, empresas, ultima, elegir, cambiando, error]);

  return <Contexto.Provider value={valor}>{children}</Contexto.Provider>;
}

export function useEmpresaActiva(): Valor {
  const v = useContext(Contexto);
  if (!v) throw new Error("useEmpresaActiva se usa dentro de <EmpresaActivaProvider>");
  return v;
}
