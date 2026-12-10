/**
 * Alta móvil y WhatsApp · C1: «Pega aquí la ubicación».
 *
 * Se pega lo que haya mandado el cliente (enlace de Google Maps, coordenadas
 * decimales o en grados) y se propone la ubicación con su origen. Nada se
 * aplica solo:
 *   · lo que ya trae coordenadas se interpreta sin red;
 *   · un enlace corto lo expande el servidor (es el único que puede);
 *   · la dirección aproximada se PROPONE; lo ya escrito en el formulario no se
 *     pisa sin confirmarlo.
 *
 * Solo se muestra con `VITE_ALTA_RAPIDA_UBICACION=1`.
 */
import { useRef, useState } from "react";
import { ClipboardPaste, MapPin } from "lucide-react";

import {
  leerUbicacionPegada,
  NOMBRE_ORIGEN,
  planDeUbicacion,
  type UbicacionDelFormulario,
} from "../../modules/ubicacionPegada";
import { resolverUbicacionPegada, type UbicacionResuelta } from "../../modules/ubicacionPegadaApi";

const ETIQUETA: Record<keyof UbicacionDelFormulario, string> = {
  latitude: "coordenadas",
  longitude: "coordenadas",
  address: "dirección",
  googleMapsUrl: "enlace de Google Maps",
};

export function UbicacionPegada({
  actual,
  onAplicar,
}: {
  actual: UbicacionDelFormulario;
  /** `origen`: de dónde salió la ubicación, en palabras, para enseñarlo junto a las coordenadas. */
  onAplicar: (cambios: Partial<UbicacionDelFormulario>, origen?: string) => void;
}) {
  const [texto, setTexto] = useState("");
  const [propuesta, setPropuesta] = useState<UbicacionResuelta | null>(null);
  const [error, setError] = useState("");
  const [cargando, setCargando] = useState(false);
  // Si se pega dos veces seguidas, solo cuenta la respuesta de lo último pegado.
  const turno = useRef(0);

  async function interpretar(valor: string) {
    const mio = ++turno.current;
    setPropuesta(null);
    setError("");
    const leida = leerUbicacionPegada(valor);
    if (leida.tipo === "nada") {
      if (valor.trim()) setError("No se ha encontrado ninguna ubicación en el texto.");
      return;
    }
    if (leida.tipo === "ambiguo") {
      setError(leida.motivo);
      return;
    }
    // Coordenadas ya leídas: se enseñan al momento y el servidor solo añade la
    // dirección aproximada. Enlace corto: hace falta el servidor.
    if (leida.tipo === "coordenadas") {
      setPropuesta({ lat: leida.lat, lng: leida.lng, origen: leida.origen, direccion: null, enlace: null });
    }
    setCargando(true);
    try {
      const r = await resolverUbicacionPegada(valor);
      if (mio === turno.current) setPropuesta(r);
    } catch (e) {
      if (mio === turno.current && leida.tipo === "enlace") setError(e instanceof Error ? e.message : "No se ha podido abrir el enlace.");
      // Con coordenadas ya leídas, sin dirección propuesta también sirve.
    } finally {
      if (mio === turno.current) setCargando(false);
    }
  }

  function aplicar() {
    if (!propuesta) return;
    const { cambios, pisaria } = planDeUbicacion(actual, propuesta);
    let todo = cambios;
    const claves = Object.keys(pisaria) as (keyof UbicacionDelFormulario)[];
    if (claves.length) {
      const que = [...new Set(claves.map((k) => ETIQUETA[k]))].join(", ");
      if (window.confirm(`Ya hay ${que} en el formulario. ¿Sustituir por lo pegado?\n\nAceptar: sustituir.\nCancelar: rellenar solo lo que está vacío.`)) {
        todo = { ...cambios, ...pisaria };
      }
    }
    turno.current++;
    setCargando(false);
    onAplicar(todo, NOMBRE_ORIGEN[propuesta.origen]);
    setTexto("");
    setPropuesta(null);
  }

  return (
    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3" data-testid="ubicacion-pegada">
      <label className="block">
        <span className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
          <ClipboardPaste className="h-3.5 w-3.5" />
          Pega aquí la ubicación
          <span className="font-normal text-slate-400">(enlace de Google Maps o coordenadas)</span>
        </span>
        <textarea
          rows={2}
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          onPaste={(e) => {
            const v = e.clipboardData.getData("text");
            if (v) {
              e.preventDefault();
              setTexto(v);
              void interpretar(v);
            }
          }}
          onBlur={() => { if (texto.trim() && !propuesta && !cargando) void interpretar(texto); }}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500 sm:text-sm"
          placeholder={`https://maps.app.goo.gl/…  ·  41.11868, 1.24548  ·  41°04'55"N 1°08'54"E`}
        />
      </label>
      {cargando && !propuesta && <p className="mt-1 text-xs text-slate-400">Interpretando…</p>}
      {error && <p className="mt-1 text-xs text-amber-300" role="alert">{error}</p>}
      {propuesta && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <MapPin className="h-3.5 w-3.5 text-emerald-300" />
          <span className="font-mono text-slate-100">{propuesta.lat.toFixed(6)}, {propuesta.lng.toFixed(6)}</span>
          <span className="text-slate-400">· {NOMBRE_ORIGEN[propuesta.origen]}</span>
          {propuesta.direccion && <span className="w-full text-slate-300">Dirección aproximada: {propuesta.direccion}</span>}
          {cargando && <span className="text-slate-400">buscando la dirección…</span>}
          <button
            type="button"
            onClick={aplicar}
            className="ml-auto rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 font-bold text-emerald-200 hover:bg-emerald-500/25"
          >
            Usar esta ubicación
          </button>
        </div>
      )}
    </div>
  );
}
