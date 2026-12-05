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

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CircleMarker, MapContainer, TileLayer, useMap, useMapEvents } from "react-leaflet";
import "leaflet/dist/leaflet.css";

import { API_BASE } from "../modules/workshopApi";
import {
  borrarBorrador, datosAEnviar, guardarBorrador, leerBorrador, nuevaClaveIdempotencia, puedeEnviar, type Valores,
} from "../modules/driver/borrador";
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
};

type Fase = "cargando" | "no_valido" | "seguridad" | "formulario" | "enviado";

const C = {
  fondo: "#0D1B2A", superficie: "#162232", borde: "#2D4A6A", primario: "#F0C040", texto: "#F0F4FF",
  suave: "#8BAFD4", ok: "#3DCEA8", aviso: "#F0843A", peligro: "#E2504A",
};

const OPCIONES: Record<string, string[]> = {
  tipoIncidencia: ["pinchazo", "averia_mecanica", "bateria", "accidente", "sin_combustible", "bloqueo", "otro"],
  puedeCircular: ["si", "no", "no_se"],
  mercanciasPeligrosas: ["si", "no", "no_se"],
  vehiculoCargado: ["si", "no"],
  heridos: ["si", "no"],
  posicionNeumatico: ["delantera_izquierda", "delantera_derecha", "trasera_izquierda", "trasera_derecha", "remolque", "otra"],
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
  const principal = p.tipo === "principal";
  return (
    <button
      type="button"
      onClick={p.onClick}
      disabled={p.disabled}
      aria-pressed={p.activo}
      style={{
        minHeight: 56, padding: "0 18px", borderRadius: 14, fontSize: 17, fontWeight: 800, width: "100%",
        border: `2px solid ${principal || p.activo ? C.primario : C.borde}`,
        background: principal ? C.primario : p.activo ? "rgba(240,192,64,0.15)" : C.superficie,
        color: principal ? C.fondo : C.texto, opacity: p.disabled ? 0.5 : 1,
      }}
    >
      {p.children}
    </button>
  );
}

function Tarjeta(p: { titulo: string; opcional?: string; error?: boolean; children: React.ReactNode }) {
  return (
    <section style={{ background: C.superficie, border: `1px solid ${p.error ? C.peligro : C.borde}`, borderRadius: 18, padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
      <h2 style={{ margin: 0, fontSize: 18, fontWeight: 900 }}>
        {p.titulo} {p.opcional && <span style={{ fontSize: 13, fontWeight: 600, color: C.suave }}>({p.opcional})</span>}
      </h2>
      {p.children}
    </section>
  );
}

const estiloInput: React.CSSProperties = {
  minHeight: 54, borderRadius: 12, border: `1px solid ${C.borde}`, background: C.fondo, color: C.texto,
  fontSize: 18, padding: "0 14px", width: "100%", boxSizing: "border-box",
};

function Recentrar({ lat, lng }: { lat: number; lng: number }) {
  const map = useMap();
  useEffect(() => { map.setView([lat, lng], Math.max(map.getZoom(), 16)); }, [lat, lng, map]);
  return null;
}

function AlTocar({ onTocar }: { onTocar: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onTocar(e.latlng.lat, e.latlng.lng) });
  return null;
}

type Ubic = { lat: number | null; lng: number | null; precisionM: number | null; direccion: string | null; fuente: "gps" | "mapa" | "texto" };

function CampoUbicacion({ t, valor, onCambio }: { t: T; valor: Ubic | null; onCambio: (u: Ubic | null) => void }) {
  const [estado, setEstado] = useState<"" | "buscando" | "error" | "permiso">("");
  const pedirGps = () => {
    if (!navigator.geolocation) { setEstado("error"); return; }
    setEstado("buscando");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setEstado("");
        onCambio({ lat: p.coords.latitude, lng: p.coords.longitude, precisionM: Math.round(p.coords.accuracy), direccion: valor?.direccion ?? null, fuente: "gps" });
      },
      (e) => setEstado(e.code === e.PERMISSION_DENIED ? "permiso" : "error"),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 },
    );
  };
  const tieneCoords = valor?.lat != null && valor?.lng != null;
  return (
    <>
      <Boton onClick={pedirGps} tipo={tieneCoords ? "normal" : "principal"}>
        📍 {estado === "buscando" ? t("buscandoGps") : t("usarGps")}
      </Boton>
      {tieneCoords && valor?.fuente === "gps" && valor.precisionM != null && (
        <div style={{ color: C.ok, fontWeight: 700 }}>✓ {t("gpsOk", { m: valor.precisionM })}</div>
      )}
      {estado === "error" && <div style={{ color: C.aviso }}>{t("gpsError")}</div>}
      {estado === "permiso" && <div style={{ color: C.aviso }}>{t("gpsPermiso")}</div>}
      {tieneCoords && (
        <>
          <div style={{ height: 220, borderRadius: 14, overflow: "hidden" }}>
            <MapContainer center={[valor!.lat!, valor!.lng!]} zoom={16} style={{ height: "100%", width: "100%" }} attributionControl={false}>
              <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
              <CircleMarker center={[valor!.lat!, valor!.lng!]} radius={11} pathOptions={{ color: "#fff", weight: 3, fillColor: C.peligro, fillOpacity: 1 }} />
              <Recentrar lat={valor!.lat!} lng={valor!.lng!} />
              <AlTocar onTocar={(lat, lng) => onCambio({ ...valor!, lat, lng, precisionM: null, fuente: "mapa" })} />
            </MapContainer>
          </div>
          <div style={{ color: C.suave, fontSize: 14 }}>{t("tocaMapa")}</div>
        </>
      )}
      <input
        style={estiloInput}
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
      style={{ ...estiloInput, textTransform: "uppercase", fontFamily: "monospace", fontWeight: 800, letterSpacing: 1 }}
      placeholder={t("escribeMatricula")}
      value={valor}
      maxLength={14}
      autoCapitalize="characters"
      onChange={(e) => onCambio(e.target.value.toUpperCase())}
    />
  );
}

/* ── Página ──────────────────────────────────────────────────────────────── */

export default function DriverPortalPage() {
  const token = useMemo(() => leerToken(), []);
  const [fase, setFase] = useState<Fase>("cargando");
  const [sol, setSol] = useState<Solicitud | null>(null);
  const [idioma, setIdioma] = useState<Idioma>(() => idiomaDelNavegador() ?? "es");
  const [valores, setValores] = useState<Valores>({});
  const [fotos, setFotos] = useState<{ id: number; nombre: string }[]>([]);
  const [subiendo, setSubiendo] = useState(0);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState("");
  const [erroresCampo, setErroresCampo] = useState<Record<string, string>>({});
  const [recibida, setRecibida] = useState<number | null>(null);
  const [recuperado, setRecuperado] = useState(false);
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

  useEffect(() => {
    if (!token) { setFase("no_valido"); return; }
    (async () => {
      try {
        const r = await peticion("/solicitud");
        if (!r.ok) { setFase("no_valido"); return; }
        const s: Solicitud = await r.json();
        setSol(s);
        if (!idiomaDelNavegador() || s.idioma) setIdioma(idiomaValido(s.idioma));
        if (s.estado === "respondida") { setRecibida(s.recibidaAtMs); setFase("enviado"); return; }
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
    if (fase === "formulario" && clave.current) guardarBorrador(token, { valores, clave: clave.current, fotos });
  }, [valores, fotos, fase, token]);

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
        const fd = new FormData();
        fd.append("foto", f, f.name);
        const r = await peticion("/fotos", { method: "POST", body: fd });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j?.error?.message || t("fotoError"));
        setFotos((prev) => prev.some((p) => p.id === j.id) ? prev : [...prev, { id: j.id, nombre: f.name }]);
      } catch (e: any) {
        setError(e?.message === "Failed to fetch" ? t("errorRed") : e?.message || t("fotoError"));
      } finally {
        setSubiendo((n) => n - 1);
      }
    }
  };

  const enviar = async () => {
    if (!sol) return;
    setEnviando(true); setError(""); setErroresCampo({});
    try {
      const r = await peticion("/respuesta", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": clave.current },
        body: JSON.stringify({ datos: datosAEnviar(sol.campos, valores, fotos) }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) {
        // Solo aquí: el servidor ha dicho que lo tiene.
        borrarBorrador(token);
        setRecibida(j.recibidaAtMs);
        setFase("enviado");
        return;
      }
      if (r.status === 422 && j?.error?.detalle) { setErroresCampo(j.error.detalle); setError(t("errorDatos")); return; }
      if (r.status === 409) { borrarBorrador(token); setFase("enviado"); return; }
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
          {recibida && <p style={{ fontSize: 17, lineHeight: 1.5, color: C.suave }}>{t("enviadoTexto", { hora })}</p>}
        </div>
      </main>
    );
  }

  if (fase === "seguridad" && sol) {
    return (
      <main style={contenedor} dir={dir}>
        <div style={cuerpo}>
          {selectorIdioma}
          <div style={{ fontSize: 13, fontWeight: 800, color: C.primario, textTransform: "uppercase", letterSpacing: 1 }}>{sol.firma}</div>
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
  const listo = puedeEnviar(sol.campos, valores, fotos) && subiendo === 0;

  return (
    <main style={contenedor} dir={dir}>
      <div style={cuerpo}>
        {selectorIdioma}
        <div>
          <div style={{ fontSize: 13, fontWeight: 800, color: C.primario, textTransform: "uppercase", letterSpacing: 1 }}>{t("referencia", { ref: sol.referencia })}</div>
          <h1 style={{ margin: "4px 0 0", fontSize: 24, fontWeight: 900 }}>{t("tePide", { firma: sol.firma })}</h1>
        </div>
        {sol.mensaje && (
          <div style={{ background: "rgba(77,195,255,0.1)", border: "1px solid rgba(77,195,255,0.4)", borderRadius: 14, padding: 12, fontSize: 16 }}>«{sol.mensaje}»</div>
        )}
        {recuperado && <div style={{ color: C.ok, fontSize: 15 }}>↺ {t("borradorRecuperado")}</div>}

        {sol.campos.map((campo) => {
          const titulo = t(`c_${campo}` as Clave);
          const err = Boolean(erroresCampo[campo]);
          if (campo === "ubicacion") {
            return (
              <Tarjeta key={campo} titulo={titulo} error={err}>
                <CampoUbicacion t={t} valor={(valores.ubicacion as Ubic) ?? null} onCambio={(u) => poner("ubicacion", u)} />
              </Tarjeta>
            );
          }
          if (campo === "matricula" || campo === "matriculaRemolque") {
            return (
              <Tarjeta key={campo} titulo={titulo} opcional={t("opcional")} error={err}>
                <CampoMatricula t={t} actual={sol.confirmar[campo]} valor={String(valores[campo] ?? "")} onCambio={(v) => poner(campo, v)} />
              </Tarjeta>
            );
          }
          if (OPCIONES[campo]) {
            const opciones = OPCIONES[campo];
            return (
              <Tarjeta key={campo} titulo={titulo} error={err}>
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
              <Tarjeta key={campo} titulo={titulo} opcional={t("maxFotos", { n: sol.maxFotos })} error={err}>
                {fotos.length > 0 && <div style={{ color: C.ok, fontWeight: 700 }}>✓ {fotos.length} / {sol.maxFotos}</div>}
                {subiendo > 0 && <div style={{ color: C.suave }}>{t("subiendo")}</div>}
                <label style={{ minHeight: 56, borderRadius: 14, border: `2px dashed ${C.borde}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 17, fontWeight: 800, cursor: "pointer", opacity: fotos.length >= sol.maxFotos ? 0.5 : 1 }}>
                  📷 {t("anadirFoto")}
                  <input
                    type="file" accept="image/*" capture="environment" multiple hidden
                    disabled={fotos.length >= sol.maxFotos}
                    onChange={(e) => { void subirFotos(e.target.files); e.target.value = ""; }}
                  />
                </label>
              </Tarjeta>
            );
          }
          if (campo === "observaciones") {
            return (
              <Tarjeta key={campo} titulo={titulo} opcional={t("opcional")} error={err}>
                <textarea
                  style={{ ...estiloInput, minHeight: 110, padding: 12, fontSize: 17 }}
                  maxLength={1000}
                  placeholder={t("observacionesPh")}
                  value={String(valores.observaciones ?? "")}
                  onChange={(e) => poner("observaciones", e.target.value)}
                />
              </Tarjeta>
            );
          }
          return (
            <Tarjeta key={campo} titulo={titulo} opcional={t("opcional")} error={err}>
              <input
                style={estiloInput}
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

      <div style={{ position: "fixed", left: 0, right: 0, bottom: 0, padding: "12px 16px calc(12px + env(safe-area-inset-bottom))", background: "rgba(13,27,42,0.96)", borderTop: `1px solid ${C.borde}` }}>
        <div style={{ maxWidth: 520, margin: "0 auto" }}>
          <Boton tipo="principal" disabled={!listo || enviando} onClick={() => void enviar()}>
            {enviando ? t("enviando") : error && !Object.keys(erroresCampo).length ? t("reintentar") : t("enviar")}
          </Boton>
        </div>
      </div>
    </main>
  );
}
