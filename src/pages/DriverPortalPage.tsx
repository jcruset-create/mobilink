/**
 * Mobilink Driver · el portal del conductor.
 *
 * Página suelta, sin sesión ni barra lateral, para un móvil en el arcén.
 *
 *   1. Pantalla de seguridad: solo cuando estés en un lugar seguro, 112.
 *   2. Las preguntas que pidió la central, y SOLO esas.
 *   3. Confirmación, que se enseña únicamente cuando el servidor ha
 *      contestado que lo ha guardado. Nunca antes.
 *
 * El token viene en el fragmento (`/conductor#<token>`), que el navegador no
 * manda al servidor ni pone en el Referer. Se envía en la cabecera
 * `x-driver-token`.
 */

import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

// El mapa (Leaflet) se descarga solo cuando hay posición que enseñar.
const MapaUbicacion = lazy(() => import("../components/driver/MapaUbicacion"));

import { API_BASE } from "../modules/driver/apiBase";
import {
  barrerBorradores, borrarBorrador, caducidadBorrador, datosAEnviar, faltanDeVerdad, guardarBorrador, leerBorrador,
  nuevaClaveIdempotencia, puedeEnviar, type Valores,
} from "../modules/driver/borrador";
import { direccionDe, textoCoordenadas } from "../modules/driver/direccion";
import { FotoNoCompatible, prepararFoto } from "../modules/driver/fotoCliente";
import {
  direccion, idiomaDelNavegador, IDIOMAS_ACTIVOS, idiomaValido, NOMBRE_IDIOMA, traductor, type Clave, type Idioma, type T,
} from "../modules/driver/i18n";

type Solicitud = {
  estado: "pendiente" | "abierta" | "respondida";
  campos: string[];
  idioma: string;
  firma: string;
  referencia: string;
  mensaje: string | null;
  confirmar: { matricula?: string; matriculaRemolque?: string };
  expiraAtMs: number;
  recibidaAtMs: number | null;
  maxFotos: number;
  /** Lo que de verdad falta de lo enviado (sin «algo más» ni carretera si hubo GPS). */
  faltan?: string[];
  /** «¿Algo más que debamos saber?» quedó en blanco: se ofrece aparte. */
  faltaObservaciones?: boolean;
  /** Se pueden añadir todavía (la central no los ha revisado y el enlace vive). */
  puedeCompletar?: boolean;
  /** La central ya ha incorporado la respuesta. */
  revisada?: boolean;
  completadaAtMs?: number | null;
  /** La ubicación que ya mandó (para enseñársela al añadir lo que falta). */
  enviado?: { ubicacion: { lat: number | null; lng: number | null; direccion: string | null } } | null;
};

type Fase = "cargando" | "no_valido" | "seguridad" | "formulario" | "enviado";

/** Colores de la casa (flutter_app/lib/theme/app_theme.dart). */
const OSCURO = {
  fondo: "#0D1B2A", superficie: "#162232", borde: "#2D4A6A", primario: "#F0C040", acento: "#F0C040", textoPrimario: "#0D1B2A", texto: "#F0F4FF",
  suave: "#8BAFD4", ok: "#3DCEA8", aviso: "#F0843A", peligro: "#E2504A",
};
/**
 * Modo sol: fondo blanco, texto negro y bordes gruesos. Con el sol de cara,
 * una pantalla oscura con texto gris claro no se lee; el contraste máximo sí.
 */
const SOL = {
  fondo: "#FFFFFF", superficie: "#F4F4F5", borde: "#18181B", primario: "#FACC15", acento: "#92400E", textoPrimario: "#000000", texto: "#000000",
  suave: "#27272A", ok: "#047857", aviso: "#9A3412", peligro: "#B91C1C",
};
type Tema = typeof OSCURO;
/** El tema activo llega a cada pieza por contexto. */
const TemaCtx = createContext<Tema>(OSCURO);
const useC = () => useContext(TemaCtx);
const CLAVE_TEMA = "mobilinkDriverTema";

const OPCIONES: Record<string, string[]> = {
  tipoIncidencia: ["pinchazo", "averia_mecanica", "bateria", "accidente", "sin_combustible", "bloqueo", "otro"],
  puedeCircular: ["si", "no", "no_se"],
  mercanciasPeligrosas: ["si", "no", "no_se"],
  vehiculoCargado: ["si", "no"],
  posicionNeumatico: ["delantera_izquierda", "delantera_derecha", "trasera_izquierda", "trasera_derecha", "remolque", "otra"],
  tipoVehiculo: ["camion", "remolque", "autobus", "otro"],
  ruedaGemela: ["simple", "gemela", "no_se"],
  zonaPeligrosa: ["si", "no", "no_se"],
};

function etiquetaOpcion(t: T, v: string): string {
  if (v === "si") return t("si");
  if (v === "no") return t("no");
  if (v === "no_se") return t("noSe");
  return t(`v_${v}` as Clave);
}

function leerToken(): string {
  const h = typeof window !== "undefined" ? window.location.hash.replace(/^#/, "") : "";
  return /^[A-Za-z0-9_-]{43}$/.test(h) ? h : "";
}

/* ── Piezas ──────────────────────────────────────────────────────────────── */

function Boton(p: { children: React.ReactNode; onClick?: () => void; activo?: boolean; tipo?: "principal" | "normal"; disabled?: boolean }) {
  const C = useC();
  const principal = p.tipo === "principal";
  return (
    <button
      type="button"
      onClick={p.onClick}
      disabled={p.disabled}
      aria-pressed={p.activo}
      style={{
        minHeight: 56, padding: "0 18px", borderRadius: 14, fontSize: 17, fontWeight: 800, width: "100%",
        border: `${C === SOL ? 3 : 2}px solid ${principal ? C.primario : p.activo ? C.texto : C.borde}`,
        background: principal ? C.primario : p.activo ? (C === SOL ? "#FDE68A" : "rgba(240,192,64,0.15)") : C.superficie,
        color: principal ? C.textoPrimario : C.texto, opacity: p.disabled ? 0.5 : 1,
      }}
    >
      {p.children}
    </button>
  );
}

function Tarjeta(p: { titulo: string; opcional?: string; error?: boolean; falta?: string; id?: string; children: React.ReactNode }) {
  const C = useC();
  const borde = p.error ? C.peligro : p.falta ? C.aviso : C.borde;
  return (
    <section id={p.id} style={{ background: C.superficie, border: `${p.falta ? 2 : 1}px solid ${borde}`, borderRadius: 18, padding: 16, display: "flex", flexDirection: "column", gap: 12, scrollMarginTop: 16 }}>
      <h2 style={{ margin: 0, fontSize: 18, fontWeight: 900 }}>
        {p.titulo} {p.opcional && <span style={{ fontSize: 13, fontWeight: 600, color: C.suave }}>({p.opcional})</span>}
        {p.falta && <span style={{ marginLeft: 8, fontSize: 13, fontWeight: 900, color: C.aviso, whiteSpace: "nowrap" }}>● {p.falta}</span>}
      </h2>
      {p.children}
    </section>
  );
}

/** Recibe el tema: los campos tienen que cambiar con el modo sol. */
const estiloInput = (C: Tema): React.CSSProperties => ({
  minHeight: 54, borderRadius: 12, border: `${C === SOL ? 2 : 1}px solid ${C.borde}`, background: C === SOL ? "#FFFFFF" : C.fondo, color: C.texto,
  fontSize: 18, padding: "0 14px", width: "100%", boxSizing: "border-box",
});

type Ubic = { lat: number | null; lng: number | null; precisionM: number | null; direccion: string | null; fuente: "gps" | "mapa" | "texto" };

function CampoUbicacion({ t, valor, onCambio, auto, idioma }: { t: T; valor: Ubic | null; onCambio: (u: Ubic | null) => void; auto?: boolean; idioma: string }) {
  const C = useC();
  const [estado, setEstado] = useState<"" | "buscando" | "error" | "permiso">("");
  const yaPedido = useRef(false);
  /**
   * La dirección se rellena sola con la de las coordenadas, salvo que la haya
   * escrito él: lo que escribe el conductor manda. `autoRef` es la última que
   * pusimos nosotros, para saber si la del campo es suya o nuestra.
   */
  const autoRef = useRef<string | null>(null);
  const valorRef = useRef(valor);
  useEffect(() => { valorRef.current = valor; }, [valor]);
  const rellenarDireccion = (lat: number, lng: number) => {
    void direccionDe(lat, lng, idioma).then((d) => {
      const v = valorRef.current;
      if (!d || !v || v.lat !== lat || v.lng !== lng) return;
      const actual = v.direccion ?? "";
      if (actual && actual !== autoRef.current) return;
      autoRef.current = d;
      onCambio({ ...v, direccion: d });
    });
  };
  const fijar = (u: Ubic) => {
    // Si la dirección era la automática, deja de valer al mover el punto.
    const direccion = u.direccion && u.direccion === autoRef.current ? null : u.direccion;
    onCambio({ ...u, direccion });
    if (u.lat != null && u.lng != null && !direccion) rellenarDireccion(u.lat, u.lng);
  };
  const pedirGps = () => {
    if (!navigator.geolocation) { setEstado("error"); return; }
    setEstado("buscando");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setEstado("");
        fijar({ lat: p.coords.latitude, lng: p.coords.longitude, precisionM: Math.round(p.coords.accuracy), direccion: valorRef.current?.direccion ?? null, fuente: "gps" });
      },
      (e) => setEstado(e.code === e.PERMISSION_DENIED ? "permiso" : "error"),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 },
    );
  };
  const tieneCoords = valor?.lat != null && valor?.lng != null;
  // Si solo se pide la ubicación, se pide el GPS sin esperar a que pulse nada:
  // una pulsación menos para quien está en el arcén.
  useEffect(() => {
    if (auto && !yaPedido.current && !tieneCoords) { yaPedido.current = true; pedirGps(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto]);
  return (
    <>
      <Boton onClick={pedirGps} tipo={tieneCoords ? "normal" : "principal"}>
        📍 {estado === "buscando" ? t("buscandoGps") : t("usarGps")}
      </Boton>
      {tieneCoords && valor?.fuente === "gps" && valor.precisionM != null && (
        <div style={{ color: C.ok, fontWeight: 700 }}>✓ {t("gpsOk", { m: valor.precisionM })}</div>
      )}
      {tieneCoords && (
        <div style={{ fontFamily: "monospace", fontSize: 15, color: C.suave }}>{textoCoordenadas(valor!.lat!, valor!.lng!)}</div>
      )}
      {estado === "error" && <div style={{ color: C.aviso }}>{t("gpsError")}</div>}
      {estado === "permiso" && <div style={{ color: C.aviso }}>{t("gpsPermiso")}</div>}
      {tieneCoords && (
        <>
          <div style={{ height: 220, borderRadius: 14, overflow: "hidden" }}>
            <Suspense fallback={<div style={{ height: "100%", background: C.superficie }} />}>
              <MapaUbicacion
                lat={valor!.lat!} lng={valor!.lng!} colorPunto={C.peligro}
                onTocar={(lat, lng) => fijar({ ...valor!, lat, lng, precisionM: null, fuente: "mapa" })}
              />
            </Suspense>
          </div>
          <div style={{ color: C.suave, fontSize: 14 }}>{t("tocaMapa")}</div>
        </>
      )}
      <input
        style={estiloInput(C)}
        placeholder={t("direccionPh")}
        value={valor?.direccion ?? ""}
        maxLength={300}
        onChange={(e) => {
          const d = e.target.value;
          if (!d && !tieneCoords) return onCambio(null);
          onCambio(tieneCoords ? { ...valor!, direccion: d || null } : { lat: null, lng: null, precisionM: null, direccion: d, fuente: "texto" });
        }}
      />
    </>
  );
}

function CampoMatricula({ t, actual, valor, onCambio }: { t: T; actual?: string; valor: string; onCambio: (v: string) => void }) {
  const C = useC();
  const [corrigiendo, setCorrigiendo] = useState(!actual);
  if (actual && !corrigiendo) {
    return (
      <>
        <div style={{ fontSize: 17 }}>{t("esEsta", { m: actual })}</div>
        <div style={{ display: "flex", gap: 10 }}>
          <Boton activo={valor === actual} onClick={() => onCambio(actual)}>{t("si")}</Boton>
          <Boton onClick={() => { setCorrigiendo(true); onCambio(""); }}>{t("no")}</Boton>
        </div>
      </>
    );
  }
  return (
    <input
      style={{ ...estiloInput(C), textTransform: "uppercase", fontFamily: "monospace", fontWeight: 800, letterSpacing: 1 }}
      placeholder={t("escribeMatricula")}
      value={valor}
      maxLength={14}
      autoCapitalize="characters"
      onChange={(e) => onCambio(e.target.value.toUpperCase())}
    />
  );
}

/** La ubicación que ya mandó: coordenadas y, si se encuentra, la dirección. Solo lectura. */
function UbicacionEnviada({ t, idioma, u }: { t: T; idioma: string; u: { lat: number | null; lng: number | null; direccion: string | null } }) {
  const C = useC();
  const tieneCoords = u.lat != null && u.lng != null;
  const [aprox, setAprox] = useState<string | null>(null);
  const [buscado, setBuscado] = useState(false);
  useEffect(() => {
    if (!tieneCoords || u.direccion) return;
    let vivo = true;
    void direccionDe(u.lat!, u.lng!, idioma).then((d) => { if (vivo) { setAprox(d); setBuscado(true); } });
    return () => { vivo = false; };
  }, [u.lat, u.lng, u.direccion, idioma, tieneCoords]);
  const buscando = tieneCoords && !u.direccion && !buscado;
  const direccion = u.direccion ?? aprox;
  return (
    <Tarjeta titulo={`📍 ${t("ubicacionEnviada")}`}>
      {direccion && <div style={{ fontSize: 17, lineHeight: 1.4 }}>{direccion}</div>}
      {!direccion && buscando && <div style={{ color: C.suave, fontSize: 15 }}>{t("buscandoDireccion")}</div>}
      {tieneCoords && <div style={{ fontFamily: "monospace", fontSize: 15, color: C.suave }}>{textoCoordenadas(u.lat!, u.lng!)}</div>}
    </Tarjeta>
  );
}

/* ── Página ──────────────────────────────────────────────────────────────── */

function Portal({ modoSol, conmutarSol }: { modoSol: boolean; conmutarSol: () => void }) {
  const C = useC();
  const token = useMemo(() => leerToken(), []);
  const [fase, setFase] = useState<Fase>("cargando");
  const [sol, setSol] = useState<Solicitud | null>(null);
  const [idioma, setIdioma] = useState<Idioma>(() => idiomaDelNavegador() ?? "es");
  const [valores, setValores] = useState<Valores>({});
  const [fotos, setFotos] = useState<{ id: number }[]>([]);
  const [subiendo, setSubiendo] = useState(0);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState("");
  const [erroresCampo, setErroresCampo] = useState<Record<string, string>>({});
  const [recibida, setRecibida] = useState<number | null>(null);
  const [recuperado, setRecuperado] = useState(false);
  /** «respuesta»: el primer envío. «complemento»: añadir lo que quedó en blanco. */
  const [modo, setModo] = useState<"respuesta" | "complemento">("respuesta");
  /** Campos sin rellenar al pulsar Enviar: se pregunta antes de mandar. */
  const [aviso, setAviso] = useState<string[] | null>(null);
  const [marcarFaltan, setMarcarFaltan] = useState(false);
  const clave = useRef<string>("");
  const t = useMemo(() => traductor(idioma), [idioma]);

  const peticion = useCallback((ruta: string, init?: RequestInit) => fetch(`${API_BASE}/api/public/driver${ruta}`, {
    ...init,
    headers: { ...(init?.headers ?? {}), "x-driver-token": token },
    referrerPolicy: "no-referrer",
  }), [token]);

  // Que el portal no deje rastro del enlace al salir hacia el mapa u otra web.
  useEffect(() => {
    const m = document.createElement("meta");
    m.name = "referrer"; m.content = "no-referrer";
    document.head.appendChild(m);
    const robots = document.createElement("meta");
    robots.name = "robots"; robots.content = "noindex, nofollow";
    document.head.appendChild(robots);
    return () => { m.remove(); robots.remove(); };
  }, []);

  /** Vuelve a leer la solicitud tras enviar: qué falta y si se puede añadir. */
  const releer = useCallback(async () => {
    try {
      const r = await peticion("/solicitud");
      if (r.ok) { const s: Solicitud = await r.json(); setSol(s); setRecibida(s.recibidaAtMs); }
    } catch { /* se queda con lo que hay */ }
  }, [peticion]);

  useEffect(() => {
    // Lo caducado de cualquier solicitud anterior se va del móvil al abrir.
    barrerBorradores();
    if (!token) { setFase("no_valido"); return; }
    (async () => {
      try {
        const r = await peticion("/solicitud");
        if (!r.ok) { setFase("no_valido"); return; }
        const s: Solicitud = await r.json();
        setSol(s);
        if (!idiomaDelNavegador() || s.idioma) setIdioma(idiomaValido(s.idioma));
        if (s.estado === "respondida") {
          setRecibida(s.recibidaAtMs);
          // Estaba añadiendo lo que faltaba y se cortó: se recupera.
          const bc = s.puedeCompletar ? leerBorrador(token) : null;
          if (bc && (Object.keys(bc.valores).length || bc.fotos.length)) {
            setModo("complemento"); setSoloObservaciones(!(s.faltan ?? []).length); setValores(bc.valores); setFotos(bc.fotos); clave.current = bc.clave;
            setRecuperado(true); setFase("formulario"); return;
          }
          setFase("enviado"); return;
        }
        const b = leerBorrador(token);
        if (b) {
          setValores(b.valores); setFotos(b.fotos); clave.current = b.clave;
          if (Object.keys(b.valores).length || b.fotos.length) setRecuperado(true);
        } else {
          clave.current = nuevaClaveIdempotencia();
        }
        setFase("seguridad");
      } catch {
        setFase("no_valido");
      }
    })();
  }, [token, peticion]);

  // Cada cambio se guarda en el móvil: si se corta, al volver sigue ahí.
  useEffect(() => {
    if (fase === "formulario" && clave.current && sol) {
      guardarBorrador(token, { valores, clave: clave.current, fotos, caducaAtMs: caducidadBorrador(sol.expiraAtMs) });
    }
  }, [valores, fotos, fase, token, sol]);

  const poner = (campo: string, v: unknown) => {
    setValores((prev) => ({ ...prev, [campo]: v }));
    setErroresCampo((e) => { const n = { ...e }; delete n[campo]; return n; });
  };

  const subirFotos = async (files: FileList | null) => {
    if (!files || !sol) return;
    for (const f of Array.from(files)) {
      if (fotos.length + subiendo >= sol.maxFotos) break;
      setSubiendo((n) => n + 1);
      try {
        // Reducida, enderezada y sin EXIF ya en el móvil (fotoCliente.ts).
        const preparada = await prepararFoto(f);
        const fd = new FormData();
        fd.append("foto", preparada, "foto.jpg");
        const r = await peticion("/fotos", { method: "POST", body: fd });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j?.error?.code === "formato_heic" ? t("fotoHeic") : j?.error?.message || t("fotoError"));
        setFotos((prev) => prev.some((p) => p.id === j.id) ? prev : [...prev, { id: j.id }]);
      } catch (e: any) {
        if (e instanceof FotoNoCompatible) setError(t("fotoHeic"));
        else setError(e?.message === "Failed to fetch" ? t("errorRed") : e?.message || t("fotoError"));
      } finally {
        setSubiendo((n) => n - 1);
      }
    }
  };

  /**
   * Los campos que se ven en el formulario: todos, o al añadir, lo que falta
   * más «algo más» si quedó en blanco. Con `soloObservaciones`, solo eso.
   */
  const [soloObservaciones, setSoloObservaciones] = useState(false);
  const camposVisibles = !sol ? [] : modo !== "complemento" ? sol.campos
    : soloObservaciones ? ["observaciones"]
    : sol.campos.filter((c) => (sol.faltan ?? []).includes(c) || (c === "observaciones" && sol.faltaObservaciones));

  /** Pulsar «Enviar»: si queda algo en blanco, se pregunta antes. */
  const pulsarEnviar = () => {
    if (!sol) return;
    // Ni «algo más» ni carretera con GPS cuentan como que falten (faltanDeVerdad).
    const sinRellenar = faltanDeVerdad(camposVisibles, datosAEnviar(camposVisibles, valores, fotos));
    if (sinRellenar.length && camposVisibles.length > 1) { setAviso(sinRellenar); return; }
    void enviar();
  };

  /** «Completar»: cierra el aviso, marca lo que falta y lleva al primero. */
  const irACompletar = () => {
    const primero = aviso?.[0];
    setAviso(null); setMarcarFaltan(true);
    if (primero) document.getElementById(`campo-${primero}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  /** Desde «Datos recibidos»: añadir solo lo que quedó en blanco. */
  const empezarComplemento = (soloAlgoMas = false) => {
    setSoloObservaciones(soloAlgoMas);
    setModo("complemento"); setValores({}); setFotos([]); setError(""); setErroresCampo({});
    setMarcarFaltan(false); setRecuperado(false);
    clave.current = nuevaClaveIdempotencia();
    setFase("formulario");
    window.scrollTo(0, 0);
  };

  const enviar = async () => {
    if (!sol) return;
    setAviso(null);
    setEnviando(true); setError(""); setErroresCampo({});
    const complemento = modo === "complemento";
    try {
      const r = await peticion(complemento ? "/complemento" : "/respuesta", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": clave.current },
        body: JSON.stringify({ datos: datosAEnviar(camposVisibles, valores, fotos) }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) {
        // Solo aquí: el servidor ha dicho que lo tiene.
        borrarBorrador(token);
        if (!complemento) setRecibida(j.recibidaAtMs);
        setModo("respuesta"); setMarcarFaltan(false);
        await releer();
        setFase("enviado");
        return;
      }
      if (r.status === 422 && j?.error?.detalle) { setErroresCampo(j.error.detalle); setError(t("errorDatos")); return; }
      if (r.status === 409) { borrarBorrador(token); setModo("respuesta"); await releer(); setFase("enviado"); return; }
      if (r.status === 404) { setFase("no_valido"); return; }
      setError(j?.error?.message || t("errorRed"));
    } catch {
      setError(t("errorRed"));
    } finally {
      setEnviando(false);
    }
  };

  const dir = direccion(idioma);
  const contenedor: React.CSSProperties = {
    minHeight: "100vh", background: C.fondo, color: C.texto, fontFamily: "Inter, system-ui, sans-serif",
    padding: "16px 16px 120px", boxSizing: "border-box",
  };
  const cuerpo: React.CSSProperties = { maxWidth: 520, margin: "0 auto", display: "flex", flexDirection: "column", gap: 14 };

  const selectorIdioma = (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
    <button
      type="button" onClick={conmutarSol} aria-pressed={modoSol}
      style={{ minHeight: 40, padding: "0 12px", borderRadius: 10, border: `2px solid ${C.borde}`, background: C.superficie, color: C.texto, fontSize: 15, fontWeight: 800 }}
    >
      ☀️ {t("modoSol")}
    </button>
    <label style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8, color: C.suave, fontSize: 14 }}>
      {t("idioma")}
      <select
        value={idioma}
        onChange={(e) => setIdioma(idiomaValido(e.target.value))}
        style={{ background: C.superficie, color: C.texto, border: `1px solid ${C.borde}`, borderRadius: 10, minHeight: 40, padding: "0 10px", fontSize: 15 }}
      >
        {IDIOMAS_ACTIVOS.map((i) => <option key={i} value={i}>{NOMBRE_IDIOMA[i]}</option>)}
      </select>
    </label>
    </div>
  );

  if (fase === "cargando") {
    return <main style={contenedor} dir={dir}><div style={cuerpo}><p style={{ color: C.suave }}>{t("cargando")}</p></div></main>;
  }

  if (fase === "no_valido") {
    return (
      <main style={contenedor} dir={dir}>
        <div style={cuerpo}>
          {selectorIdioma}
          <div style={{ fontSize: 48 }}>🔒</div>
          <p style={{ fontSize: 18, lineHeight: 1.5 }}>{t("noValido")}</p>
          <a href="tel:112" style={{ color: C.peligro, fontWeight: 800, fontSize: 18 }}>{t("llamar112")}</a>
        </div>
      </main>
    );
  }

  if (fase === "enviado") {
    const hora = recibida ? new Date(recibida).toLocaleTimeString(idioma, { hour: "2-digit", minute: "2-digit" }) : "";
    return (
      <main style={contenedor} dir={dir}>
        <div style={cuerpo}>
          {selectorIdioma}
          <div style={{ width: 72, height: 72, borderRadius: 999, background: "rgba(61,206,168,0.15)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 40, color: C.ok }}>✓</div>
          <h1 style={{ margin: 0, fontSize: 26, fontWeight: 900 }}>{recibida ? t("enviadoTitulo") : t("yaEnviado")}</h1>
          {recibida && (
            <p style={{ fontSize: 17, lineHeight: 1.5, color: C.suave }}>
              {sol?.puedeCompletar && (sol.faltan ?? []).length > 0 ? t("enviadoTextoFaltan", { hora }) : t("enviadoTexto", { hora })}
            </p>
          )}
          {sol?.enviado?.ubicacion && <UbicacionEnviada t={t} idioma={idioma} u={sol.enviado.ubicacion} />}
          {sol?.completadaAtMs && (
            <p style={{ fontSize: 16, color: C.ok, fontWeight: 700, margin: 0 }}>
              ✓ {t("anadidoTexto", { hora: new Date(sol.completadaAtMs).toLocaleTimeString(idioma, { hour: "2-digit", minute: "2-digit" }) })}
            </p>
          )}
          {sol?.puedeCompletar && (sol.faltan ?? []).length > 0 && (
            <div style={{ border: `2px solid ${C.aviso}`, borderRadius: 16, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ fontSize: 17, fontWeight: 900 }}>{t("faltanEnviadoTitulo")}</div>
              <ul style={{ margin: 0, paddingInlineStart: 22, fontSize: 16, lineHeight: 1.5, listStyle: "disc" }}>
                {(sol.faltan ?? []).map((c) => <li key={c}>{t(`c_${c}` as Clave)}</li>)}
              </ul>
              <div style={{ fontSize: 15, color: C.suave }}>{t("faltanEnviadoTexto")}</div>
              <Boton tipo="principal" onClick={() => empezarComplemento()}>{t("anadirFaltan")}</Boton>
            </div>
          )}
          {/* Solo queda «algo más»: nada falta, pero puede añadirlo. Sin recuadro naranja. */}
          {sol?.puedeCompletar && (sol.faltan ?? []).length === 0 && sol.faltaObservaciones && (
            <Boton onClick={() => empezarComplemento(true)}>✏️ {t("anadirAlgoMas")}</Boton>
          )}
        </div>
      </main>
    );
  }

  if (fase === "seguridad" && sol) {
    return (
      <main style={contenedor} dir={dir}>
        <div style={cuerpo}>
          {selectorIdioma}
          <div style={{ fontSize: 13, fontWeight: 800, color: C.acento, textTransform: "uppercase", letterSpacing: 1 }}>{sol.firma}</div>
          <h1 style={{ margin: 0, fontSize: 28, fontWeight: 900 }}>⚠️ {t("seguridadTitulo")}</h1>
          <p style={{ fontSize: 18, lineHeight: 1.5, margin: 0 }}>{t("seguridadTexto")}</p>
          <div style={{ border: `2px solid ${C.peligro}`, borderRadius: 16, padding: 14, background: "rgba(226,80,74,0.1)", fontSize: 16, lineHeight: 1.45 }}>
            {t("seguridadNoSustituye")}
          </div>
          <a href="tel:112" style={{ minHeight: 56, borderRadius: 14, background: C.peligro, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 19, fontWeight: 900, textDecoration: "none" }}>
            📞 {t("llamar112")}
          </a>
          <Boton tipo="principal" onClick={() => setFase("formulario")}>{t("entendido")}</Boton>
        </div>
      </main>
    );
  }

  if (!sol) return null;
  const listo = puedeEnviar(camposVisibles, valores, fotos) && subiendo === 0;
  // Solo la ubicación: GPS automático, mapa para confirmar y un botón. Nada más.
  const soloUbicacion = camposVisibles.length === 1 && camposVisibles[0] === "ubicacion";
  const enviadosYa = datosAEnviar(camposVisibles, valores, fotos);
  /** Marca «Falta» en la tarjeta, solo después de que el aviso lo haya pedido. */
  const faltanYa = faltanDeVerdad(camposVisibles, enviadosYa);
  const falta = (campo: string) => (marcarFaltan && faltanYa.includes(campo) ? t("falta") : undefined);

  return (
    <main style={contenedor} dir={dir}>
      <div style={cuerpo}>
        {selectorIdioma}
        <div>
          <div style={{ fontSize: 13, fontWeight: 800, color: C.acento, textTransform: "uppercase", letterSpacing: 1 }}>{t("referencia", { ref: sol.referencia })}</div>
          <h1 style={{ margin: "4px 0 0", fontSize: 24, fontWeight: 900 }}>{modo === "complemento" ? (soloObservaciones ? t("anadirAlgoMas") : t("completarTitulo")) : t("tePide", { firma: sol.firma })}</h1>
        </div>
        {sol.mensaje && (
          <div style={{ background: "rgba(77,195,255,0.1)", border: "1px solid rgba(77,195,255,0.4)", borderRadius: 14, padding: 12, fontSize: 16 }}>«{sol.mensaje}»</div>
        )}
        {recuperado && <div style={{ color: C.ok, fontSize: 15 }}>↺ {t("borradorRecuperado")}</div>}
        {modo === "complemento" && sol.enviado?.ubicacion && <UbicacionEnviada t={t} idioma={idioma} u={sol.enviado.ubicacion} />}

        {camposVisibles.map((campo) => {
          const titulo = t(`c_${campo}` as Clave);
          const err = Boolean(erroresCampo[campo]);
          if (campo === "ubicacion") {
            return (
              <Tarjeta key={campo} id={`campo-${campo}`} falta={falta(campo)} titulo={titulo} error={err}>
                {soloUbicacion && <div style={{ color: C.suave, fontSize: 15 }}>{t("ubicacionLista")}</div>}
                <CampoUbicacion t={t} idioma={idioma} auto={soloUbicacion} valor={(valores.ubicacion as Ubic) ?? null} onCambio={(u) => poner("ubicacion", u)} />
              </Tarjeta>
            );
          }
          if (campo === "puntoCarretera") {
            const pc = (valores.puntoCarretera as Record<string, string>) ?? {};
            const cambiar = (k: string, v: string) => poner("puntoCarretera", { ...pc, [k]: v });
            return (
              <Tarjeta key={campo} id={`campo-${campo}`} falta={falta(campo)} titulo={titulo} opcional={t("opcional")} error={err}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <input style={{ ...estiloInput(C), textTransform: "uppercase" }} placeholder={t("carreteraPh")} maxLength={20}
                    value={pc.carretera ?? ""} onChange={(e) => cambiar("carretera", e.target.value.toUpperCase())} />
                  <input style={estiloInput(C)} placeholder={t("kmPh")} inputMode="decimal" maxLength={7}
                    value={pc.km ?? ""} onChange={(e) => cambiar("km", e.target.value)} />
                </div>
                <input style={estiloInput(C)} placeholder={t("sentidoPh")} maxLength={40}
                  value={pc.sentido ?? ""} onChange={(e) => cambiar("sentido", e.target.value)} />
              </Tarjeta>
            );
          }
          if (campo === "matricula" || campo === "matriculaRemolque") {
            return (
              <Tarjeta key={campo} id={`campo-${campo}`} falta={falta(campo)} titulo={titulo} opcional={t("opcional")} error={err}>
                <CampoMatricula t={t} actual={sol.confirmar[campo]} valor={String(valores[campo] ?? "")} onCambio={(v) => poner(campo, v)} />
              </Tarjeta>
            );
          }
          if (campo === "tipoVehiculo") {
            // Camión, remolque o bus; con «Otro», lo escribe él.
            const fijos = ["camion", "remolque", "autobus"];
            const v = String(valores.tipoVehiculo ?? "");
            const esOtro = v !== "" && !fijos.includes(v);
            return (
              <Tarjeta key={campo} id={`campo-${campo}`} falta={falta(campo)} titulo={titulo} error={err}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  {fijos.map((o) => (
                    <Boton key={o} activo={v === o} onClick={() => poner(campo, v === o ? "" : o)}>{etiquetaOpcion(t, o)}</Boton>
                  ))}
                  <Boton activo={esOtro} onClick={() => poner(campo, esOtro ? "" : "otro")}>{t("v_otro")}</Boton>
                </div>
                {esOtro && (
                  <input
                    style={estiloInput(C)}
                    placeholder={t("otroVehiculoPh")}
                    maxLength={40}
                    autoFocus
                    value={v === "otro" ? "" : v}
                    onChange={(e) => poner(campo, e.target.value.trim() ? e.target.value : "otro")}
                  />
                )}
              </Tarjeta>
            );
          }
          if (OPCIONES[campo]) {
            const opciones = OPCIONES[campo];
            return (
              <Tarjeta key={campo} id={`campo-${campo}`} falta={falta(campo)} titulo={titulo} error={err}>
                <div style={{ display: "grid", gridTemplateColumns: opciones.length > 3 ? "1fr 1fr" : `repeat(${opciones.length}, 1fr)`, gap: 10 }}>
                  {opciones.map((o) => (
                    <Boton key={o} activo={valores[campo] === o} onClick={() => poner(campo, valores[campo] === o ? "" : o)}>
                      {etiquetaOpcion(t, o)}
                    </Boton>
                  ))}
                </div>
              </Tarjeta>
            );
          }
          if (campo === "fotos") {
            return (
              <Tarjeta key={campo} id={`campo-${campo}`} falta={falta(campo)} titulo={titulo} opcional={t("maxFotos", { n: sol.maxFotos })} error={err}>
                {fotos.length > 0 && <div style={{ color: C.ok, fontWeight: 700 }}>✓ {fotos.length} / {sol.maxFotos}</div>}
                {subiendo > 0 && <div style={{ color: C.suave }}>{t("subiendo")}</div>}
                {/* Dos botones: la cámara se abre directamente con el primero; el
                    segundo deja elegir fotos ya hechas. Con uno solo, Android abre
                    siempre la cámara e iPhone siempre pregunta. */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <label style={{ minHeight: 64, borderRadius: 14, background: C.primario, color: C.textoPrimario, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 17, fontWeight: 900, cursor: "pointer", opacity: fotos.length >= sol.maxFotos ? 0.5 : 1 }}>
                    📷 {t("hacerFoto")}
                    <input
                      type="file" accept="image/*" capture="environment" hidden
                      disabled={fotos.length >= sol.maxFotos}
                      onChange={(e) => { void subirFotos(e.target.files); e.target.value = ""; }}
                    />
                  </label>
                  <label style={{ minHeight: 64, borderRadius: 14, border: `2px solid ${C.borde}`, display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center", fontSize: 15, fontWeight: 800, cursor: "pointer", opacity: fotos.length >= sol.maxFotos ? 0.5 : 1 }}>
                    🖼️ {t("elegirGaleria")}
                    <input
                      type="file" accept="image/jpeg,image/png,image/webp" multiple hidden
                      disabled={fotos.length >= sol.maxFotos}
                      onChange={(e) => { void subirFotos(e.target.files); e.target.value = ""; }}
                    />
                  </label>
                </div>
              </Tarjeta>
            );
          }
          if (campo === "observaciones") {
            return (
              <Tarjeta key={campo} id={`campo-${campo}`} falta={falta(campo)} titulo={titulo} opcional={t("opcional")} error={err}>
                <textarea
                  style={{ ...estiloInput(C), minHeight: 110, padding: 12, fontSize: 17 }}
                  maxLength={1000}
                  placeholder={t("observacionesPh")}
                  value={String(valores.observaciones ?? "")}
                  onChange={(e) => poner("observaciones", e.target.value)}
                />
              </Tarjeta>
            );
          }
          return (
            <Tarjeta key={campo} id={`campo-${campo}`} falta={falta(campo)} titulo={titulo} opcional={t("opcional")} error={err}>
              <input
                style={estiloInput(C)}
                inputMode={campo === "telefonoContacto" ? "tel" : "text"}
                maxLength={80}
                value={String(valores[campo] ?? "")}
                onChange={(e) => poner(campo, e.target.value)}
              />
            </Tarjeta>
          );
        })}

        {error && (
          <div role="alert" style={{ border: `1px solid ${C.aviso}`, background: "rgba(240,132,58,0.12)", borderRadius: 14, padding: 12, fontSize: 16 }}>{error}</div>
        )}
      </div>

      {/* zIndex: Leaflet pinta sus controles y el punto hasta 1000; el aviso va encima. */}
      <div style={{ position: "fixed", zIndex: 2000, left: 0, right: 0, bottom: 0, padding: "12px 16px calc(12px + env(safe-area-inset-bottom))", background: C === SOL ? "rgba(255,255,255,0.97)" : "rgba(13,27,42,0.96)", borderTop: `1px solid ${C.borde}` }}>
        <div style={{ maxWidth: 520, margin: "0 auto", display: "flex", flexDirection: "column", gap: 10 }}>
          {aviso && (
            // Antes de enviar con huecos: qué falta, y elegir completar o enviar así.
            <div role="alertdialog" aria-labelledby="aviso-faltan" style={{ border: `2px solid ${C.aviso}`, borderRadius: 16, padding: 14, background: C.superficie, display: "flex", flexDirection: "column", gap: 10, maxHeight: "60vh", overflowY: "auto" }}>
              <div id="aviso-faltan" style={{ fontSize: 18, fontWeight: 900 }}>⚠️ {t("faltanTitulo")}</div>
              <ul style={{ margin: 0, paddingInlineStart: 22, fontSize: 16, lineHeight: 1.5, listStyle: "disc" }}>
                {aviso.map((c) => <li key={c}>{t(`c_${c}` as Clave)}</li>)}
              </ul>
              <div style={{ fontSize: 15, color: C.suave }}>{t("faltanTexto")}</div>
              <Boton tipo="principal" onClick={irACompletar}>{t("completar")}</Boton>
              <Boton onClick={() => void enviar()}>{t("enviarAsi")}</Boton>
            </div>
          )}
          {!aviso && <Boton tipo="principal" disabled={!listo || enviando} onClick={pulsarEnviar}>
            {enviando ? t("enviando") : error && !Object.keys(erroresCampo).length ? t("reintentar") : soloUbicacion ? t("enviarUbicacion") : t("enviar")}
          </Boton>}
        </div>
      </div>
    </main>
  );
}

/** El tema (noche o modo sol) vive aquí y baja a todo el portal por contexto. */
export default function DriverPortalPage() {
  const [modoSol, setModoSol] = useState<boolean>(() => { try { return localStorage.getItem(CLAVE_TEMA) === "sol"; } catch { return false; } });
  const conmutarSol = () => setModoSol((v) => {
    try { localStorage.setItem(CLAVE_TEMA, v ? "noche" : "sol"); } catch { /* sin almacenamiento */ }
    return !v;
  });
  return (
    <TemaCtx.Provider value={modoSol ? SOL : OSCURO}>
      <Portal modoSol={modoSol} conmutarSol={conmutarSol} />
    </TemaCtx.Provider>
  );
}
