import { useEffect, useRef, useState } from "react";
import {
  Calculator, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Copy, Disc3, FileText, Layers, Link2,
  MapPin, MessageSquare, Monitor, Pencil, Phone, Plus, RefreshCw, Route, Search, Trash2, TrendingUp, Truck, User, UserRound, Zap,
} from "lucide-react";
import {
  fetchOtfList,
  fetchOtf,
  createOtf,
  updateOtf,
  addOtfTrabajo,
  updateOtfTrabajo,
  deleteOtfTrabajo,
  fetchKnownPlaces,
  fetchRoadsideVehiclesSimple,
  fetchRoadsideTechsSimple,
  fetchOtfPlantillas,
  createOtfPlantilla,
  updateOtfPlantilla,
  cancelOtf,
  duplicarOtf,
  type OtfPlantilla,
} from "../modules/roadsideAssistanceApi";
import type { KnownPlace } from "../modules/roadsideAssistanceTypes";
import KnownPlaceMapModal from "../components/KnownPlaceMapModal";
import TyreControlVehiculo from "../components/TyreControlVehiculo";
import Matricula from "../components/Matricula";
import { FUERA_UE, PAISES_MATRICULA } from "../modules/matriculaEs";
import OtfNeumaticos, { type NeumaticosTrabajo } from "../components/OtfNeumaticos";
import { herramientaDeTexto, INTERVENCIONES, type Intervencion } from "../modules/intervencionesRuedas";
import VehiculoSvg from "../components/otf/VehiculoSvg";
import { Boton, Chip, Confirmacion, PanelLateral, Tarjeta } from "../components/otf/ui";
import { CLASE_TONO, COLOR, ESTADO_TRABAJO, estadoVisibleOtf, otfAbierta } from "../components/otf/estados";
import "../components/otf/otfV2.css";
import { agruparPorDia, coincideBusqueda } from "../modules/otfListado";
import { type PosicionGeo, textoPosicion } from "../modules/vehiculoSvg";
import AssistSidebar from "../components/AssistSidebar";
import MensajesOperario from "../components/MensajesOperario";
import { leerPestana, otfDeLaPestana, TITULO_PESTANA } from "../modules/otfPestanas";
import { apiFetch } from "../modules/apiFetch";
import { getAdminHeaders } from "../modules/adminHeaders";
import { abrirPdfConSesion } from "../modules/pdfConSesion";
import MovimientosFurgonetaModal from "../components/MovimientosFurgonetaModal";
import SeguimientoOtfCard from "../components/SeguimientoOtfCard";
import { ETIQUETA_FASE_OTF, faseDeOtf, otfSigueEnCurso } from "../modules/seguimientoOtf";

/** Cómo se llama cada tipo de foto de un trabajo (igual que en el informe). */
const ETIQUETA_FOTO: Record<string, string> = {
  matricula: "Matrícula",
  averia: "Avería",
  inicial: "Antes",
  final: "Trabajo hecho",
  no_realizado: "No realizado",
};

const TIPOS_VEHICULO = ["Tractora", "Remolque", "Camión rígido", "Furgoneta", "Turismo", "Maquinaria", "Otros"];

// «2026-11-20» ↔ milisegundos, en hora local: es un día, no un instante.
function fechaAInput(ms: number | null | undefined) {
  if (ms == null) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/**
 * La hora va en el mismo campo que la fecha. Medianoche en punto es «sin
 * hora»: así quedan las OTF de antes, que solo tenían día.
 */
function horaAInput(ms: number | null | undefined) {
  if (ms == null) return "";
  const d = new Date(ms);
  if (d.getHours() === 0 && d.getMinutes() === 0) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function inputAFecha(v: string, hora = ""): number | null {
  if (!v) return null;
  const [a, m, d] = v.split("-").map(Number);
  const [h, min] = hora ? hora.split(":").map(Number) : [0, 0];
  return new Date(a, m - 1, d, h || 0, min || 0).getTime();
}
/** «mié 18 nov · 09:30», o solo el día si no tiene hora. */
function fechaProgramadaTxt(ms: number) {
  const dia = new Date(ms).toLocaleDateString("es-ES", { weekday: "short", day: "numeric", month: "short" });
  const hora = horaAInput(ms);
  return hora ? `${dia} · ${hora}` : dia;
}

export default function OtfPage() {
  // La pestaña del menú lateral (Programadas, Activas, Últimas cerradas…).
  const pestana = leerPestana(new URLSearchParams(window.location.search).get("tab"));
  const [list, setList] = useState<any[]>([]);
  const [places, setPlaces] = useState<KnownPlace[]>([]);
  const [sel, setSel] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [showNew, setShowNew] = useState(pestana === "nueva");
  // La OTF que se está editando (misma ventana que «Nueva OTF», ya rellena).
  const [editing, setEditing] = useState<any | null>(null);
  // Reprogramar y Cambiar operario abren la misma ventana, ya en su campo.
  const [enfoque, setEnfoque] = useState<EnfoqueEdicion>(null);
  const [techs, setTechs] = useState<any[]>([]);
  const [vehicles, setVehicles] = useState<any[]>([]);
  const [plantillas, setPlantillas] = useState<OtfPlantilla[]>([]);
  const [showPlantillas, setShowPlantillas] = useState(false);
  const [busqueda, setBusqueda] = useState("");
  // Móvil: lista o detalle, uno cada vez (sin desplazamiento horizontal).
  const [verDetalleMovil, setVerDetalleMovil] = useState(false);

  async function loadList() {
    setLoading(true);
    try {
      setList(await fetchOtfList());
    } finally {
      setLoading(false);
    }
  }

  const visibles = otfDeLaPestana(list, pestana);
  const filtradas = visibles.filter((o) => coincideBusqueda(o, busqueda));
  const grupos = agruparPorDia(filtradas, pestana);
  const tituloLista = pestana && pestana !== "nueva" ? TITULO_PESTANA[pestana] : "Abiertas";

  useEffect(() => {
    loadList();
    fetchKnownPlaces().then(setPlaces).catch(() => {});
    fetchRoadsideTechsSimple().then(setTechs).catch(() => {});
    fetchRoadsideVehiclesSimple().then(setVehicles).catch(() => {});
    fetchOtfPlantillas().then(setPlantillas).catch(() => {});
    // Deep-link desde el historial: /otf?id=123 abre esa OTF directamente
    const id = Number(new URLSearchParams(window.location.search).get("id"));
    if (Number.isFinite(id) && id > 0) void openOtf(id);
  }, []);

  async function openOtf(id: number) {
    setSel(await fetchOtf(id));
    setVerDetalleMovil(true);
  }

  return (
    <div className={`otf-v2 flex min-h-screen ${COLOR.fondo} text-slate-100`}>
      <AssistSidebar otf={pestana ?? null} variante="v2" />

      <div className="flex min-w-0 flex-1 flex-col lg:h-screen">
        <header className={`sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b ${COLOR.borde} bg-[#0b1224]/95 px-4 py-3 pl-14 backdrop-blur md:pl-6 lg:px-6`}>
          <div className="flex min-w-0 items-center gap-3">
            <ClipboardList className="hidden h-8 w-8 shrink-0 text-slate-300 sm:block" />
            <h1 className="truncate text-xl font-bold tracking-tight md:text-[28px]">Órdenes de trabajo de flota</h1>
          </div>
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <Boton onClick={() => setShowPlantillas(true)}><Layers /> <span className="hidden sm:inline">Plantillas</span></Boton>
            <a href="/otf-tv" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2.5 text-[15px] font-semibold text-slate-100 transition hover:border-white/20 hover:bg-white/[0.07] [&>svg]:h-5 [&>svg]:w-5">
              <Monitor /> <span className="hidden sm:inline">Panel TV</span>
            </a>
            <Boton onClick={loadList} title="Actualizar" className="px-3"><RefreshCw className={loading ? "animate-spin" : ""} /><span className="sr-only">Actualizar</span></Boton>
            <Boton primario onClick={() => setShowNew(true)} testId="nueva-otf" className="ml-auto whitespace-nowrap sm:ml-0"><Plus /> Nueva OTF</Boton>
          </div>
        </header>

        {/* Lista (≈22 %) · detalle (≈63 %); el menú es el otro 15 %. Cada columna con su propio desplazamiento. */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-3 md:p-4 lg:grid-cols-[minmax(280px,26fr)_minmax(0,74fr)] lg:gap-5 lg:p-5">
          {/* Lista */}
          <Tarjeta className={`flex min-h-0 flex-col ${verDetalleMovil && sel ? "hidden lg:flex" : ""}`}>
            <div className="flex items-center justify-between gap-2 px-4 pb-3 pt-4">
              <h2 className="text-2xl font-bold">{tituloLista}</h2>
              <span className="rounded-lg border border-orange-500/50 bg-orange-500/15 px-2.5 py-0.5 text-base font-bold text-orange-300" data-testid="contador-otf">{filtradas.length}</span>
            </div>
            <div className="px-4 pb-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-500" />
                <input
                  value={busqueda}
                  onChange={(e) => setBusqueda(e.target.value)}
                  placeholder="Buscar orden de trabajo…"
                  title="Cliente, ubicación u operario"
                  aria-label="Buscar orden de trabajo"
                  className="w-full rounded-xl border border-white/10 bg-[#0b1224] py-2.5 pl-10 pr-3 text-[15px] text-slate-100 placeholder:text-slate-500 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/30"
                />
              </div>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 pb-4" data-testid="lista-otf">
              {loading && list.length === 0 ? (
                <div className="p-6 text-center text-slate-500">Cargando…</div>
              ) : filtradas.length === 0 ? (
                <div className="p-6 text-center text-slate-500">
                  {busqueda.trim()
                    ? "Ninguna orden coincide con la búsqueda."
                    : pestana && pestana !== "nueva" ? `Sin OTF en «${TITULO_PESTANA[pestana]}».` : "Sin OTF abiertas. Crea una nueva o mira «Últimas cerradas»."}
                </div>
              ) : (
                grupos.map((g) => (
                  <div key={g.clave}>
                    <div className="mb-2 flex items-center gap-2 px-1 text-[15px] font-medium text-slate-300">
                      <CalendarDays className="h-5 w-5 text-slate-400" /> {g.titulo}
                    </div>
                    <div className="space-y-2">
                      {g.otf.map((o) => {
                        const activa = sel?.id === o.id;
                        const est = estadoVisibleOtf(o);
                        return (
                          <button
                            key={o.id}
                            onClick={() => openOtf(o.id)}
                            data-testid={`otf-${o.id}`}
                            aria-current={activa ? "true" : undefined}
                            className={`w-full rounded-xl border-2 p-3.5 text-left transition ${activa ? "border-orange-500 bg-orange-500/[0.07]" : "border-transparent bg-white/[0.03] hover:border-white/10 hover:bg-white/[0.06]"}`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span className="min-w-0 truncate text-lg font-bold text-white">{o.clientName || "Sin cliente"}</span>
                              <span className="shrink-0 text-[15px] font-semibold text-slate-200">{o.progreso?.hechos ?? 0} de {o.progreso?.total ?? 0}</span>
                            </div>
                            <div className="mt-1 flex items-center gap-1.5 text-sm text-slate-300">
                              <MapPin className="h-4 w-4 shrink-0 text-slate-400" />
                              <span className="truncate">{o.baseName || o.direccion || "—"}</span>
                            </div>
                            <div className="mt-1 flex items-center justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-1.5 text-sm text-slate-300">
                                <User className="h-4 w-4 shrink-0 text-slate-400" />
                                <span className="truncate">{o.assignedTechName || "Sin operario"}</span>
                              </span>
                              <Chip tono={est.tono} className="!px-2 !py-0.5 !text-xs">{o.enEspera ? `Pendiente · tras #${o.esperaAsistenciaId}` : est.texto}</Chip>
                            </div>
                            {/* Dónde está la furgoneta, mientras la OTF sigue fuera del taller. */}
                            {o.departedAtMs != null && otfSigueEnCurso(o) && (
                              <div className="mt-1.5 flex items-center gap-1.5 text-sm font-semibold text-sky-300"><Truck className="h-4 w-4" /> {ETIQUETA_FASE_OTF[faseDeOtf(o)]}</div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </Tarjeta>

          {/* Detalle */}
          <div className={`min-h-0 min-w-0 lg:overflow-y-auto ${verDetalleMovil && sel ? "" : "hidden lg:block"}`}>
            {sel ? (
              <>
                <button onClick={() => setVerDetalleMovil(false)} data-testid="volver-lista" className="mb-3 inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[15px] font-semibold text-orange-300 hover:bg-white/5 lg:hidden">
                  <ChevronLeft className="h-5 w-5" /> Órdenes
                </button>
                <OtfDetail
                  otf={sel}
                  plantillas={plantillas}
                  onChange={async () => { setSel(await fetchOtf(sel.id)); loadList(); }}
                  onEdit={(campo) => { setEnfoque(campo ?? null); setEditing(sel); }}
                  onDuplicada={(nueva) => { setSel(nueva); loadList(); setEnfoque("fecha"); setEditing(nueva); }}
                />
              </>
            ) : (
              <Tarjeta className="flex h-full min-h-[320px] flex-col items-center justify-center gap-3 p-10 text-center text-slate-400">
                <ClipboardList className="h-12 w-12 text-slate-600" />
                <div className="text-lg">Selecciona una orden de trabajo de la lista</div>
              </Tarjeta>
            )}
          </div>
        </div>
      </div>

      {showPlantillas && (
        <PlantillasModal
          onClose={() => setShowPlantillas(false)}
          onChanged={() => fetchOtfPlantillas().then(setPlantillas).catch(() => {})}
        />
      )}

      {editing && (
        <NewOtfModal
          otf={editing}
          enfoque={enfoque}
          places={places}
          techs={techs}
          vehicles={vehicles}
          onPlaceCreated={(p) => setPlaces((prev) => [p, ...prev])}
          onClose={() => { setEditing(null); setEnfoque(null); }}
          onCreated={async (o) => { setEditing(null); setEnfoque(null); setSel(o); loadList(); }}
        />
      )}

      {showNew && (
        <NewOtfModal
          places={places}
          techs={techs}
          vehicles={vehicles}
          onPlaceCreated={(p) => setPlaces((prev) => [p, ...prev])}
          onClose={() => setShowNew(false)}
          onCreated={(o) => { setShowNew(false); loadList(); openOtf(o.id); }}
        />
      )}
    </div>
  );
}

/*
 * Nueva OTF y, con `otf`, editar una: la misma ventana ya rellena. Al editar
 * se manda solo lo que ha cambiado (el servidor deja el resto como estaba:
 * `server/otf/actualizar.ts`), y nunca los trabajos.
 */
type EnfoqueEdicion = "fecha" | "operario" | null;

function NewOtfModal({ otf, enfoque = null, places, techs, vehicles, onPlaceCreated, onClose, onCreated }: { otf?: any; enfoque?: EnfoqueEdicion; places: KnownPlace[]; techs: any[]; vehicles: any[]; onPlaceCreated: (p: KnownPlace) => void; onClose: () => void; onCreated: (o: any) => void }) {
  const editando = otf != null;
  // Reprogramar → fecha; Cambiar operario → operario: el campo, enfocado y resaltado.
  const refOperario = useRef<HTMLSelectElement>(null);
  const refFecha = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const campo = enfoque === "operario" ? refOperario.current : enfoque === "fecha" ? refFecha.current : null;
    if (!campo) return;
    campo.scrollIntoView({ block: "center" });
    campo.focus();
  }, [enfoque]);
  const resaltado = "ring-2 ring-orange-500 ring-offset-2 ring-offset-slate-800";
  const placeInicial = otf?.knownPlaceId != null ? String(otf.knownPlaceId) : "";
  const [clientName, setClientName] = useState<string>(otf?.clientName ?? "");
  const [placeId, setPlaceId] = useState(placeInicial);
  const [tech, setTech] = useState<string>(otf?.assignedTechName ?? "");
  const [vehicleName, setVehicleName] = useState<string>(otf?.assignedVehicleName ?? "");
  const fechaInicial = fechaAInput(otf?.fechaProgramadaMs);
  const [fecha, setFecha] = useState(fechaInicial);
  const horaInicial = horaAInput(otf?.fechaProgramadaMs);
  const [hora, setHora] = useState(horaInicial);
  const [notas, setNotas] = useState<string>(otf?.notas ?? "");
  // Persona de contacto en la base. Su teléfono es también el del aviso por
  // WhatsApp al llegar (antes era un campo suelto): una OTF antigua que solo
  // tenía ese teléfono lo trae aquí.
  const contactoInicial = {
    nombre: otf?.contactoNombre ?? "",
    telefono: otf?.contactoTelefono ?? otf?.telefonoAviso ?? "",
    cargo: otf?.contactoCargo ?? "",
  };
  const [contactoNombre, setContactoNombre] = useState<string>(contactoInicial.nombre);
  const [contactoTelefono, setContactoTelefono] = useState<string>(contactoInicial.telefono);
  const [contactoCargo, setContactoCargo] = useState<string>(contactoInicial.cargo);
  const [avisarContacto, setAvisarContacto] = useState<boolean>(otf ? !!otf.telefonoAviso : true);
  const [guardarEnBase, setGuardarEnBase] = useState(true);
  const telefonoAviso = avisarContacto ? contactoTelefono : "";
  // Al elegir una base con contacto guardado, se propone (sin pisar lo escrito).
  function elegirBase(id: string) {
    setPlaceId(id);
    const p = places.find((x) => String(x.id) === id);
    if (!p || contactoNombre.trim() || contactoTelefono.trim()) return;
    setContactoNombre(p.contactoNombre ?? "");
    setContactoTelefono(p.contactoTelefono ?? "");
    setContactoCargo(p.contactoCargo ?? "");
  }
  const [emailInforme, setEmailInforme] = useState<string>(otf?.emailInforme ?? "");
  const [saving, setSaving] = useState(false);
  const [showPlaceMap, setShowPlaceMap] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    if (!clientName.trim()) return;
    setSaving(true);
    setError("");
    try {
      const place = places.find((p) => String(p.id) === placeId);
      const veh = vehicles.find((v) => v.name === vehicleName);
      if (editando) {
        const cambios: Record<string, unknown> = {};
        if (clientName.trim() !== otf.clientName) cambios.clientName = clientName.trim();
        if (placeId !== placeInicial) {
          cambios.knownPlaceId = place?.id ?? null;
          cambios.baseName = place?.nombre ?? null;
          cambios.direccion = place?.direccion ?? null;
          cambios.lat = place?.lat ?? null;
          cambios.lng = place?.lng ?? null;
        }
        if ((tech || null) !== (otf.assignedTechName ?? null)) cambios.assignedTechName = tech || null;
        if ((vehicleName || null) !== (otf.assignedVehicleName ?? null)) {
          cambios.assignedVehicleName = vehicleName || null;
          cambios.webfleetVehicleId = veh?.webfleetVehicleId ?? null;
        }
        if (fecha !== fechaInicial || hora !== horaInicial) cambios.fechaProgramadaMs = inputAFecha(fecha, hora);
        if (notas.trim() !== (otf.notas ?? "").trim()) cambios.notas = notas.trim() || null;
        if (telefonoAviso.trim() !== (otf.telefonoAviso ?? "").trim()) cambios.telefonoAviso = telefonoAviso.trim() || null;
        const cambiaContacto =
          contactoNombre.trim() !== (otf.contactoNombre ?? "").trim() ||
          contactoTelefono.trim() !== (otf.contactoTelefono ?? "").trim() ||
          contactoCargo.trim() !== (otf.contactoCargo ?? "").trim();
        if (cambiaContacto) {
          cambios.contactoNombre = contactoNombre.trim() || null;
          cambios.contactoTelefono = contactoTelefono.trim() || null;
          cambios.contactoCargo = contactoCargo.trim() || null;
          if (guardarEnBase && place) cambios.guardarContactoEnBase = true;
        }
        if (emailInforme.trim() !== (otf.emailInforme ?? "").trim()) cambios.emailInforme = emailInforme.trim() || null;
        if (Object.keys(cambios).length === 0) { onClose(); return; }
        onCreated(await updateOtf(otf.id, cambios));
        return;
      }
      const o = await createOtf({
        clientName: clientName.trim(),
        knownPlaceId: place?.id ?? null,
        baseName: place?.nombre ?? null,
        direccion: place?.direccion ?? null,
        lat: place?.lat ?? null,
        lng: place?.lng ?? null,
        assignedTechName: tech || null,
        assignedVehicleName: vehicleName || null,
        webfleetVehicleId: veh?.webfleetVehicleId ?? null,
        fechaProgramadaMs: inputAFecha(fecha, hora),
        notas: notas.trim() || null,
        telefonoAviso: telefonoAviso.trim() || null,
        emailInforme: emailInforme.trim() || null,
        contactoNombre: contactoNombre.trim() || null,
        contactoTelefono: contactoTelefono.trim() || null,
        contactoCargo: contactoCargo.trim() || null,
        guardarContactoEnBase: guardarEnBase && !!place && !!(contactoNombre.trim() || contactoTelefono.trim()),
      });
      onCreated(o);
    } catch (e) {
      setError(e instanceof Error ? e.message : editando ? "No se pudo guardar la OTF" : "No se pudo crear la OTF");
    } finally {
      setSaving(false);
    }
  }

  return (
    // El fondo es el que desplaza: en iPhone una ventana fija más alta que la
    // pantalla no se podía bajar y no se llegaba al botón de crear.
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-black/60 p-4 pt-12 pb-[max(2rem,env(safe-area-inset-bottom))]">
      <div className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-800 p-5 text-slate-100 shadow-2xl">
        <h2 className="mb-3 text-lg font-black" data-testid="titulo-modal-otf">
          {!editando ? "Nueva OTF" : enfoque === "fecha" ? `Reprogramar · ${otf.clientName}` : enfoque === "operario" ? `Cambiar operario · ${otf.clientName}` : `Editar OTF · ${otf.clientName}`}
        </h2>
        <div className="space-y-3">
          <Field label="Cliente *"><input value={clientName} onChange={(e) => setClientName(e.target.value)} className={inputCls} /></Field>
          <Field label="Base (lugar conocido)">
            <div className="flex gap-2">
              <select value={placeId} onChange={(e) => elegirBase(e.target.value)} className={inputCls}>
                <option value="">{editando && !placeInicial && otf.baseName ? `${otf.baseName} (actual, sin lugar conocido)` : "— Elegir base —"}</option>
                {places.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
              </select>
              <button
                type="button"
                onClick={() => setShowPlaceMap(true)}
                title="Crear una base nueva marcándola en el mapa"
                className="shrink-0 rounded-lg border border-slate-600 bg-slate-700 px-3 py-2 text-sm font-black text-slate-100 hover:bg-slate-600"
              >
                + Mapa
              </button>
            </div>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Operario">
              <select ref={refOperario} data-testid="campo-operario" value={tech} onChange={(e) => setTech(e.target.value)} className={`${inputCls} ${enfoque === "operario" ? resaltado : ""}`}>
                <option value="">— Sin asignar —</option>
                {techs.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
              </select>
            </Field>
            <Field label="Furgoneta">
              <select value={vehicleName} onChange={(e) => setVehicleName(e.target.value)} className={inputCls}>
                <option value="">— Sin asignar —</option>
                {vehicles.map((v) => <option key={v.id} value={v.name}>{v.name}{v.plate ? ` (${v.plate})` : ""}</option>)}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Fecha programada">
              <input ref={refFecha} data-testid="campo-fecha" type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} className={`${inputCls} ${inputFechaCls} ${enfoque === "fecha" ? resaltado : ""}`} />
            </Field>
            <Field label="Hora (opcional)">
              <input type="time" value={hora} disabled={!fecha} onChange={(e) => setHora(e.target.value)} className={`${inputCls} ${inputFechaCls}`} />
            </Field>
          </div>
          <Field label="Notas">
            <textarea value={notas} onChange={(e) => setNotas(e.target.value)} rows={3} className={`${inputCls} resize-none`} placeholder="Para el operario o la oficina" />
          </Field>
          <div className="space-y-2 rounded-xl border border-emerald-700 bg-emerald-950/30 p-3">
            <div className="text-xs font-black text-emerald-200">Persona de contacto en la base</div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Nombre">
                <input value={contactoNombre} onChange={(e) => setContactoNombre(e.target.value)} className={inputCls} placeholder="Jordi Martí" />
              </Field>
              <Field label="Teléfono">
                <input type="tel" value={contactoTelefono} onChange={(e) => setContactoTelefono(e.target.value)} className={inputCls} placeholder="600 11 22 33" />
              </Field>
            </div>
            <Field label="Cargo o nota (opcional)">
              <input value={contactoCargo} onChange={(e) => setContactoCargo(e.target.value)} className={inputCls} placeholder="Encargado de la base" />
            </Field>
            <label className="flex items-center gap-2 text-sm text-emerald-100">
              <input type="checkbox" checked={avisarContacto} onChange={(e) => setAvisarContacto(e.target.checked)} className="h-4 w-4" />
              Avisarle por WhatsApp cuando el operario llegue a la base
            </label>
            {placeId && (
              <label className="flex items-center gap-2 text-sm text-emerald-100">
                <input type="checkbox" checked={guardarEnBase} onChange={(e) => setGuardarEnBase(e.target.checked)} className="h-4 w-4" />
                Guardarlo como contacto de «{places.find((p) => String(p.id) === placeId)?.nombre ?? "la base"}»
              </label>
            )}
            <p className="text-[11px] text-emerald-200/80">El operario lo ve en la tablet con los botones «Llamar» y «WhatsApp».</p>
          </div>
          <Field label="Correo para el informe">
            <input type="email" value={emailInforme} onChange={(e) => setEmailInforme(e.target.value)} className={inputCls} placeholder="flota@cliente.es" />
          </Field>
        </div>
        {error && (
          <div className="mt-3 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2 text-sm font-bold text-red-300">
            {error}
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-lg border border-slate-600 px-4 py-2 text-sm font-bold text-slate-300 hover:bg-slate-700">Cancelar</button>
          <button onClick={save} disabled={saving} className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-black text-white hover:bg-orange-500 disabled:opacity-50">{saving ? "…" : editando ? "Guardar" : "Crear"}</button>
        </div>
      </div>

      {/* Crear base nueva con pin en el mapa: queda seleccionada al guardar */}
      {showPlaceMap && (
        <KnownPlaceMapModal
          onClose={() => setShowPlaceMap(false)}
          onSaved={(p) => {
            onPlaceCreated(p);
            setPlaceId(String(p.id));
          }}
        />
      )}
    </div>
  );
}

/**
 * Presupuestar la OT en el ERP a través del Integration Hub.
 *
 * Primero enseña el preview (qué líneas se enviarían y qué falta por mapear) y sólo
 * después permite crear: un trabajo sin mapear enviado al ERP produce un error críptico,
 * y aquí el usuario ve exactamente qué le falta y dónde arreglarlo.
 */
function PresupuestarModal({ otf, onClose }: { otf: any; onClose: () => void }) {
  const [preview, setPreview] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creando, setCreando] = useState(false);
  const [resultado, setResultado] = useState<any | null>(null);
  const [forzar, setForzar] = useState(false);

  const tenant = localStorage.getItem("mobilink-tenant-id") || "default";
  const headers = { "Content-Type": "application/json", "x-tenant-id": tenant };

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const res = await apiFetch(`/api/v1/erp/work-orders/${otf.id}/quote-preview`, { headers });
        const data = await res.json();
        if (!vivo) return;
        if (!res.ok) throw new Error(data?.message || data?.error || `Error ${res.status}`);
        setPreview(data);
      } catch (e) {
        if (vivo) setError(e.message);
      }
    })();
    return () => {
      vivo = false;
    };
  }, [otf.id]);

  async function crear() {
    setCreando(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/v1/erp/work-orders/${otf.id}/sales-quote`, {
        method: "POST",
        headers,
        body: JSON.stringify({ permitirSinMapear: forzar }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || data?.error || `Error ${res.status}`);
      setResultado(data);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setCreando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="max-h-[85vh] w-full max-w-2xl overflow-auto rounded-2xl border border-slate-700 bg-slate-800 p-5 text-slate-100" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-lg font-black">Presupuestar en Business Central</h3>
          <button onClick={onClose} className="rounded-lg border border-slate-600 px-2 py-1 text-sm text-slate-300 hover:bg-slate-700">✕</button>
        </div>

        {error && <div className="mb-3 rounded-lg border border-red-500/40 bg-red-500/15 p-2 text-sm text-red-300">{error}</div>}

        {resultado ? (
          <div className="space-y-2">
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 p-3 text-sm text-emerald-300">
              <div className="font-black">Presupuesto creado</div>
              <div className="mt-1">
                Número en Business Central: <span className="font-mono font-black">{resultado.businessCentralQuoteNumber}</span>
              </div>
              <div>Total: {resultado.totalAmount} {resultado.currency}</div>
              {resultado.simulated && (
                <div className="mt-1 font-bold text-amber-300">
                  Atención: generado en modo simulación, no existe en Business Central.
                </div>
              )}
            </div>
            <div className="text-xs text-slate-500">Referencia interna: {resultado.mobilinkQuoteId} · {resultado.correlationId}</div>
            <button onClick={onClose} className="mt-2 rounded-lg bg-orange-600 px-4 py-2 text-sm font-black text-white hover:bg-orange-500">Cerrar</button>
          </div>
        ) : !preview ? (
          <div className="py-6 text-center text-sm text-slate-500">Cargando…</div>
        ) : (
          <div className="space-y-3">
            <div className="text-sm">
              <span className="text-slate-400">Cliente:</span>{" "}
              <span className="font-black">{preview.clientName}</span>{" "}
              <span className="font-mono text-xs text-slate-500">
                {preview.customer.mobilinkId} → {preview.customer.externalCode}
              </span>
            </div>

            <table className="w-full text-left text-sm">
              <thead className="text-xs text-slate-400">
                <tr>
                  <th className="py-1">Trabajo</th>
                  <th className="py-1">Código en el ERP</th>
                  <th className="py-1">Cant.</th>
                </tr>
              </thead>
              <tbody>
                {preview.lines.map((l: any) => (
                  <tr key={l.trabajoId} className="border-t border-slate-700">
                    <td className="py-1.5">
                      <div>{l.description}</div>
                      {l.plate && <div className="text-xs text-slate-500">{l.plate}</div>}
                    </td>
                    <td className="py-1.5 font-mono text-xs">
                      <span className={l.mapped ? "text-emerald-300" : "text-amber-300"}>{l.externalCode}</span>
                      {!l.mapped && <div className="text-[10px] text-amber-300">sin mapear</div>}
                    </td>
                    <td className="py-1.5">{l.quantity}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {preview.lines.length === 0 && (
              <div className="rounded-lg border border-slate-700 bg-slate-900 p-3 text-sm text-slate-400">
                Esta OT no tiene trabajos facturables (los no realizados se excluyen).
              </div>
            )}

            {preview.sinMapear.length > 0 && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/15 p-3 text-sm text-amber-300">
                <div className="font-black">Faltan mapeos</div>
                <div className="mt-1">{preview.sinMapear.join(", ")}</div>
                <div className="mt-2 text-xs">
                  Añádelos en <a href="/integraciones" target="_blank" rel="noreferrer" className="underline">Integraciones → Mapeos</a>{" "}
                  para que el ERP reciba los códigos correctos.
                </div>
                <label className="mt-2 flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={forzar} onChange={(e) => setForzar(e.target.checked)} />
                  Enviar igualmente (sólo si los códigos ya coinciden con los del ERP)
                </label>
              </div>
            )}

            <button
              onClick={crear}
              disabled={creando || preview.lines.length === 0 || (preview.sinMapear.length > 0 && !forzar)}
              className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-black text-white hover:bg-orange-500 disabled:opacity-40"
            >
              {creando ? "Creando…" : "Crear presupuesto"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function OtfDetail({ otf, plantillas, onChange, onEdit, onDuplicada }: {
  otf: any; plantillas: OtfPlantilla[]; onChange: () => void;
  onEdit: (campo?: EnfoqueEdicion) => void;
  /** La copia recién creada: la página la selecciona y la abre para ponerle fecha. */
  onDuplicada: (nueva: any) => void;
}) {
  const [presupuestando, setPresupuestando] = useState(false);
  // Seguimiento: modal del recorrido y enlace para el cliente.
  const [recorrido, setRecorrido] = useState(false);
  const [enlace, setEnlace] = useState<string | null>(null);
  const [enlaceCopiado, setEnlaceCopiado] = useState(false);
  // Pestañas del detalle: «Trabajos» abierta por defecto; cambiar no recarga nada.
  const [pestanaDetalle, setPestanaDetalle] = useState<"trabajos" | "acciones">("trabajos");
  const [menuMas, setMenuMas] = useState(false);
  const [confirmarCancelar, setConfirmarCancelar] = useState(false);
  const [confirmarDuplicar, setConfirmarDuplicar] = useState(false);
  const [duplicando, setDuplicando] = useState(false);
  const [cancelando, setCancelando] = useState(false);
  const [mensajes, setMensajes] = useState(false);
  // El formulario de añadir/editar trabajo, en un panel lateral.
  const [panelTrabajo, setPanelTrabajo] = useState(false);
  const menuMasRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    setEnlace(null); setEnlaceCopiado(false); setRecorrido(false);
    setPestanaDetalle("trabajos"); setMenuMas(false); setMensajes(false); setPanelTrabajo(false);
  }, [otf.id]);
  // El menú «Más» se cierra al pulsar fuera.
  useEffect(() => {
    if (!menuMas) return;
    const fuera = (e: MouseEvent) => { if (!menuMasRef.current?.contains(e.target as Node)) setMenuMas(false); };
    const tecla = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuMas(false); };
    document.addEventListener("mousedown", fuera);
    window.addEventListener("keydown", tecla);
    return () => { document.removeEventListener("mousedown", fuera); window.removeEventListener("keydown", tecla); };
  }, [menuMas]);
  async function copiarEnlace() {
    try {
      const r = await apiFetch(`/api/otf/${otf.id}/enlace-seguimiento`, { method: "POST", headers: getAdminHeaders() });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d?.url) throw new Error(d?.error ?? "No se pudo crear el enlace");
      setEnlace(d.url);
      try {
        await navigator.clipboard.writeText(d.url);
        setEnlaceCopiado(true);
      } catch { /* sin portapapeles: queda el enlace a la vista */ }
    } catch (e) {
      window.alert(e instanceof Error ? e.message : "No se pudo crear el enlace");
    }
  }
  async function duplicar() {
    setDuplicando(true);
    try {
      const nueva = await duplicarOtf(otf.id);
      setConfirmarDuplicar(false);
      if (nueva.avisoOperario) window.alert(nueva.avisoOperario);
      onDuplicada(nueva);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : "No se pudo duplicar la OTF");
    } finally {
      setDuplicando(false);
    }
  }
  async function cancelar() {
    setCancelando(true);
    try {
      await cancelOtf(otf.id);
      setConfirmarCancelar(false);
      onChange();
    } catch (e) {
      alert(e instanceof Error ? e.message : "No se pudo cancelar la OTF");
    } finally {
      setCancelando(false);
    }
  }
  const [plate, setPlate] = useState("");
  const [tipo, setTipo] = useState("Tractora");
  const [trabajoPlantilla, setTP] = useState("");
  const [detalle, setDetalle] = useState("");
  const [observaciones, setObservaciones] = useState("");
  // País de la matrícula: «» es automático (se deduce de la forma).
  const [paisMatricula, setPaisMatricula] = useState("");
  const [adding, setAdding] = useState(false);
  const [errorAlta, setErrorAlta] = useState<string | null>(null);
  // Cambio de neumáticos: plano de TyreControl para marcar ruedas y catálogo.
  // Se activa solo si la plantilla habla de neumáticos, y se puede forzar.
  const [conNeumaticos, setConNeumaticos] = useState(false);
  const [neumaticos, setNeumaticos] = useState<NeumaticosTrabajo | null>(null);
  const [faltaNeumaticos, setFaltaNeumaticos] = useState<string | null>(null);
  const [registrando, setRegistrando] = useState<number | null>(null);
  // Editar un trabajo ya creado: se carga en este mismo formulario.
  const [editando, setEditando] = useState<any | null>(null);
  function empezarEdicion(t: any) {
    setEditando(t);
    setPlate(t.plate ?? "");
    if (t.tipoVehiculo) setTipo(t.tipoVehiculo);
    setTP(t.trabajoPlantilla ?? "");
    // Con neumáticos, el detalle lo escribe el plano: no se arrastra el texto viejo.
    setDetalle(t.neumaticos ? "" : t.detalleManual ?? "");
    setObservaciones(t.observaciones ?? "");
    setPaisMatricula(t.paisMatricula ?? "");
    setConNeumaticos(!!t.neumaticos);
    setNeumaticos(null);
    setErrorAlta(null);
    setPanelTrabajo(true);
  }
  function nuevoTrabajo() {
    limpiarFormulario();
    setPanelTrabajo(true);
  }
  // Al pasar a otra OTF no se arrastra la edición de un trabajo de la anterior.
  useEffect(() => { setEditando(null); }, [otf.id]);
  function limpiarFormulario() {
    setEditando(null);
    setPlate(""); setTP(""); setDetalle(""); setObservaciones(""); setConNeumaticos(false); setNeumaticos(null);
    setPaisMatricula("");
    setErrorAlta(null);
  }
  useEffect(() => {
    if (/neum[aá]tic|rueda|cubierta|pinch|rayad|reescul|presi[oó]n|p[eé]rdida de aire/i.test(trabajoPlantilla)) setConNeumaticos(true);
  }, [trabajoPlantilla]);
  // Qué queda elegido en el plano al abrirlo, según lo que diga el trabajo.
  const herramientaInicial = herramientaDeTexto(`${trabajoPlantilla} ${detalle}`);
  // La consulta a TyreControl (y su antirrebote) vive ahora dentro de
  // TyreControlVehiculo: la hacían dos pantallas con dos copias del mismo
  // efecto.

  /*
   * Qué falta para poder añadir el trabajo.
   *
   * Antes esto era un `return` mudo dentro de `add()`: al pulsar el botón sin
   * plantilla ni detalle no pasaba absolutamente nada, ni un aviso. Quien lo
   * usaba daba por hecho que la aplicación estaba rota, y con razón: un botón
   * que no responde y no explica por qué es indistinguible de uno averiado.
   *
   * Las observaciones NO valen como descripción del trabajo: son el «dónde
   * está» —la plaza, el eje—, no el «qué hay que hacer», y aceptarlas dejaría
   * trabajos sin decir qué se hace.
   */
  const faltaParaAnadir = !plate.trim()
    ? "Indica la matrícula."
    : conNeumaticos && !neumaticos
      // Siempre con la salida: sin plano, el trabajo se puede añadir igual.
      ? `${faltaNeumaticos ?? "Marca las ruedas en el plano."} O desmarca «Ruedas» para añadirlo sin plano.`
      : !trabajoPlantilla.trim() && !detalle.trim() && !neumaticos
        ? "Elige un trabajo de la plantilla o escribe el detalle manual."
        : null;

  async function add() {
    if (adding) return; // evita el doble clic → trabajo duplicado
    if (faltaParaAnadir) { setErrorAlta(faltaParaAnadir); return; }
    setAdding(true);
    setErrorAlta(null);
    try {
      const datos = {
        plate,
        tipoVehiculo: tipo,
        trabajoPlantilla: trabajoPlantilla || (conNeumaticos
          ? (neumaticos?.intervenciones?.some((i) => i.tipo !== "cambio") ? "Intervención en ruedas" : "Cambio de neumáticos")
          : ""),
        detalleManual: detalle,
        observaciones: observaciones.trim() || null,
        neumaticos: conNeumaticos ? neumaticos : null,
        paisMatricula: paisMatricula || null,
      };
      if (editando) await updateOtfTrabajo(editando.id, datos);
      else await addOtfTrabajo(otf.id, datos);
      limpiarFormulario();
      // Guardado: se cierra el panel y se recarga la orden.
      setPanelTrabajo(false);
      onChange();
    } catch (e: any) {
      /*
       * Sin este catch, un fallo del servidor tambien se veia como «no hace
       * nada»: la promesa se rechazaba, el `finally` quitaba el «Añadiendo…» y
       * el trabajo no aparecia, sin ninguna explicacion.
       */
      const motivo = e instanceof Error ? e.message : "";
      setErrorAlta(motivo || "No se ha podido añadir el trabajo. Vuelve a intentarlo.");
    } finally {
      setAdding(false);
    }
  }

  const abierta = otfAbierta(otf);
  const est = estadoVisibleOtf(otf);
  const hechos = otf.progreso?.hechos ?? (otf.trabajos ?? []).filter((t: { status?: string }) => t.status === "finalizado").length;
  const total = otf.progreso?.total ?? (otf.trabajos ?? []).length;
  const pct = total > 0 ? Math.round((hechos / total) * 100) : 0;
  const trabajos: any[] = otf.trabajos ?? [];
  const puedeMensaje = !!otf.assignedTechName && abierta;

  function abrirInformePdf() {
    // Con la sesión en la cabecera: ver `modules/pdfConSesion.ts`.
    void abrirPdfConSesion(apiFetch, `/api/otf/${otf.id}/report.pdf`, `otf_${otf.id}.pdf`)
      .catch((e) => window.alert(e instanceof Error ? e.message : "No se pudo abrir el informe."));
  }
  function abrirSeguimientoPdf() {
    void abrirPdfConSesion(apiFetch, `/api/otf/${otf.id}/tracking-report.pdf`, `seguimiento_otf_${otf.id}.pdf`)
      .catch((e) => window.alert(e instanceof Error ? e.message : "No se pudo abrir el informe."));
  }

  const opcionMas = "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[15px] font-medium text-slate-100 hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-40 [&>svg]:h-5 [&>svg]:w-5";

  return (
    <div className="space-y-4" data-testid="detalle-otf">
      {/* ── Cabecera de la orden ─────────────────────────────────────────── */}
      <Tarjeta className="p-5 lg:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <h2 className="min-w-0 break-words text-3xl font-extrabold tracking-tight text-white lg:text-[40px] lg:leading-tight">{otf.clientName || "Sin cliente"}</h2>
            <Chip tono={est.tono} icono={<CalendarDays className="h-4 w-4" />} className="text-base">
              {otf.enEspera ? `Pendiente · empieza al cerrar la asistencia #${otf.esperaAsistenciaId}` : est.texto}
            </Chip>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {abierta && <Boton onClick={() => onEdit()} testId="editar-otf"><Pencil /> Editar</Boton>}
            <div className="relative" ref={menuMasRef}>
              <Boton onClick={() => setMenuMas((v) => !v)} testId="boton-mas" className={menuMas ? "!border-white/30 !bg-white/[0.08]" : ""}>
                Más <ChevronDown className={`transition ${menuMas ? "rotate-180" : ""}`} />
              </Boton>
              {menuMas && (
                <div role="menu" data-testid="menu-mas" className="absolute right-0 z-30 mt-2 w-64 rounded-xl border border-white/10 bg-[#111a2e] p-1.5 shadow-2xl shadow-black/50">
                  <button role="menuitem" className={opcionMas} disabled={!abierta} data-testid="mas-reprogramar" onClick={() => { setMenuMas(false); onEdit("fecha"); }} title="Cambiar la fecha y la hora programadas">
                    <CalendarDays /> Reprogramar
                  </button>
                  <button role="menuitem" className={opcionMas} disabled={!abierta} data-testid="mas-operario" onClick={() => { setMenuMas(false); onEdit("operario"); }} title="Asignar otro operario o furgoneta">
                    <UserRound /> Cambiar operario
                  </button>
                  <button role="menuitem" data-testid="mas-duplicar" className={opcionMas} onClick={() => { setMenuMas(false); setConfirmarDuplicar(true); }} title="Una OTF nueva, sin fecha, con los mismos trabajos y ruedas">
                    <Copy /> Duplicar OTF
                  </button>
                  <div className="my-1.5 border-t border-white/10" />
                  <button
                    role="menuitem"
                    data-testid="mas-cancelar"
                    className={`${opcionMas} !text-red-400 hover:!bg-red-500/10`}
                    disabled={!abierta}
                    onClick={() => { setMenuMas(false); setConfirmarCancelar(true); }}
                  >
                    <Trash2 /> Cancelar OTF
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3 text-[17px] text-slate-200">
          <span className="flex min-w-0 items-center gap-2"><MapPin className="h-5 w-5 shrink-0 text-slate-400" /> <span className="truncate">{otf.baseName || otf.direccion || "—"}</span></span>
          <span className="hidden h-6 w-px bg-white/10 sm:block" />
          <span className="flex items-center gap-2"><CalendarDays className="h-5 w-5 text-slate-400" /> {otf.fechaProgramadaMs ? fechaProgramadaTxt(otf.fechaProgramadaMs) : "Sin fecha"}</span>
          <span className="hidden h-6 w-px bg-white/10 sm:block" />
          <span className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-600 text-sm font-bold text-white">{(otf.assignedTechName || "?").trim().charAt(0).toUpperCase()}</span>
            {otf.assignedTechName || "Sin operario"}
          </span>
          <button
            onClick={() => setMensajes(true)}
            disabled={!puedeMensaje}
            title={puedeMensaje ? "Escribir al operario (llega a su tablet)" : "Hace falta un operario asignado y la OTF abierta"}
            data-testid="mensaje-operario"
            className="ml-auto inline-flex items-center gap-2 rounded-xl border-2 border-orange-500 bg-orange-500/10 px-4 py-2 text-[15px] font-semibold text-orange-300 transition hover:bg-orange-500/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <MessageSquare className="h-5 w-5" /> Mensaje al operario
          </button>
        </div>

        {(otf.contactoNombre || otf.contactoTelefono) && (
          <div className="mt-3 flex items-center gap-2 text-[15px] text-emerald-300">
            <Phone className="h-4 w-4" />
            {[otf.contactoNombre, otf.contactoCargo].filter(Boolean).join(" · ")}
            {otf.contactoTelefono && (
              <> · <a href={`tel:${String(otf.contactoTelefono).replace(/\s/g, "")}`} className="underline decoration-dotted">{otf.contactoTelefono}</a></>
            )}
          </div>
        )}

        <div className="mt-5">
          <div className="mb-2 text-[17px] text-slate-200"><b className="text-white">{hechos} de {total}</b> trabajos completados</div>
          <div className="flex items-center gap-4">
            <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-full rounded-full bg-orange-500 transition-all" style={{ width: `${pct}%` }} />
            </div>
            <span className="w-14 text-right text-lg font-bold text-white">{pct} %</span>
          </div>
        </div>

        {otf.sinResponsable && otf.status === "finalizada" && (
          <div className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[15px] font-semibold text-amber-300">
            Cerrada sin responsable en la base: no hay firma.
          </div>
        )}
        {otf.assignedTechName && otf.vistaAtMs == null && abierta && (
          <div className="mt-3 text-sm text-slate-400">{otf.assignedTechName} aún no la ha abierto en la tablet.</div>
        )}
      </Tarjeta>

      {/* ── Pestañas ──────────────────────────────────────────────────────── */}
      <Tarjeta className="overflow-visible">
        <div role="tablist" className="flex items-end gap-1 border-b border-white/10 px-3 sm:px-5">
          {([
            ["trabajos", <ClipboardList key="i" />, `Trabajos (${trabajos.length})`],
            ["acciones", <Zap key="i" />, "Acciones"],
          ] as const).map(([clave, icono, texto], i) => {
            const activa = pestanaDetalle === clave;
            return (
              <div key={clave} className="flex items-center">
                {i > 0 && <span className="mx-2 h-7 w-px bg-white/10" />}
                <button
                  role="tab"
                  aria-selected={activa}
                  data-testid={`pestana-${clave}`}
                  onClick={() => setPestanaDetalle(clave)}
                  className={`-mb-px inline-flex items-center gap-2 whitespace-nowrap border-b-[3px] px-2 py-4 text-lg font-semibold sm:gap-2.5 sm:px-3 sm:text-xl transition [&>svg]:h-6 [&>svg]:w-6 ${activa ? "border-orange-500 text-orange-400" : "border-transparent text-slate-300 hover:text-white"}`}
                >
                  {icono} {texto}
                </button>
              </div>
            );
          })}
          {pestanaDetalle === "trabajos" && (
            <Boton primario onClick={nuevoTrabajo} className="mb-2 ml-auto" testId="anadir-trabajo"><Plus /> <span className="hidden sm:inline">Añadir trabajo</span></Boton>
          )}
        </div>

        {pestanaDetalle === "trabajos" ? (
          <div className="space-y-4 p-3 sm:p-5" role="tabpanel">
            {/* Dónde está la furgoneta, la ETA y las fases, mientras está fuera. */}
            {otf.departedAtMs != null && otfSigueEnCurso(otf) && (
              <SeguimientoOtfCard otfId={otf.id} apiBase="" otf={otf} />
            )}
            {trabajos.map((t) => (
              <TarjetaTrabajo
                key={t.id}
                t={t}
                editandoId={editando?.id ?? null}
                registrando={registrando}
                onEstado={async (status) => { await updateOtfTrabajo(t.id, { status }); onChange(); }}
                onEditar={() => empezarEdicion(t)}
                onEliminar={async () => { if (confirm("¿Eliminar trabajo?")) { await deleteOtfTrabajo(t.id); if (editando?.id === t.id) limpiarFormulario(); onChange(); } }}
                onReintentarTc={async () => {
                  setRegistrando(t.id);
                  try { await apiFetch(`/api/otf/trabajos/${t.id}/tc-montaje`, { method: "POST" }); } catch { /* el motivo queda en el trabajo */ }
                  setRegistrando(null);
                  onChange();
                }}
              />
            ))}
            {trabajos.length === 0 && (
              <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-white/10 py-10 text-center text-slate-400">
                <ClipboardList className="h-10 w-10 text-slate-600" />
                <div className="text-lg">Sin trabajos. Añade el primero.</div>
                <Boton primario onClick={nuevoTrabajo}><Plus /> Añadir trabajo</Boton>
              </div>
            )}
          </div>
        ) : (
          <div role="tabpanel" className="p-2 sm:p-3" data-testid="panel-acciones">
            <FilaAccion icono={<FileText />} titulo="Informe PDF" detalle="El informe de la orden con trabajos, fotos y firma" onClick={abrirInformePdf} testId="accion-informe" />
            <FilaAccion icono={<TrendingUp />} titulo="Seguimiento" detalle="Informe del seguimiento: salida, llegada, tiempos y fases" onClick={abrirSeguimientoPdf} testId="accion-seguimiento" />
            <FilaAccion icono={<Route />} titulo="Recorrido" detalle="Trayectos y paradas de la furgoneta en el mapa, de la salida del taller a la vuelta" onClick={() => setRecorrido(true)} testId="accion-recorrido" />
            <FilaAccion
              icono={<Link2 />}
              titulo={enlaceCopiado ? "Enlace para el cliente · copiado" : "Enlace para el cliente"}
              detalle={otf.status === "cancelada" ? "No disponible en una OTF cancelada" : "Para que el cliente siga la furgoneta en el mapa"}
              onClick={() => void copiarEnlace()}
              disabled={otf.status === "cancelada"}
              testId="accion-enlace"
            />
            <FilaAccion icono={<Calculator />} titulo="Presupuestar en BC" detalle="Preparar el presupuesto en Business Central" onClick={() => setPresupuestando(true)} testId="accion-bc" ultima />
            {enlace && (
              <div className="mx-3 mb-3 break-all rounded-xl border border-white/10 bg-[#0b1224] px-4 py-3 text-sm text-slate-300">
                Enlace para el cliente: <a href={enlace} target="_blank" rel="noreferrer" className="font-semibold text-sky-300 underline">{enlace}</a>
              </div>
            )}
            {(otf.avisoLlegadaResultado || otf.informeResultado || otf.seguimientoAvisoResultado || otf.seguimientoInformeResultado) && (
              <div className="mx-3 mb-3 mt-2 space-y-1.5 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3 text-sm font-medium">
                <div className="mb-1 text-xs font-bold uppercase tracking-wider text-slate-500">Envíos automáticos</div>
                {otf.avisoLlegadaResultado && (
                  <div className={otf.avisoLlegadaResultado === "enviado" ? "text-emerald-300" : "text-amber-300"}>
                    WhatsApp al responsable al llegar: {otf.avisoLlegadaResultado}
                  </div>
                )}
                {otf.informeResultado && (
                  <div className={otf.informeResultado.startsWith("enviado") ? "text-emerald-300" : "text-amber-300"}>
                    Informe por correo: {otf.informeResultado}
                  </div>
                )}
                {otf.seguimientoAvisoResultado && (
                  <div className={otf.seguimientoAvisoResultado.startsWith("enviado") ? "text-emerald-300" : "text-amber-300"}>
                    Enlace de seguimiento por correo al salir: {otf.seguimientoAvisoResultado}
                  </div>
                )}
                {otf.seguimientoInformeResultado && (
                  <div className={otf.seguimientoInformeResultado.startsWith("enviado") ? "text-emerald-300" : "text-amber-300"}>
                    Recorrido por correo al volver al taller: {otf.seguimientoInformeResultado}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Tarjeta>

      {presupuestando && <PresupuestarModal otf={otf} onClose={() => setPresupuestando(false)} />}
      {recorrido && (
        <MovimientosFurgonetaModal
          otfId={otf.id}
          titulo={`OTF #${otf.id}${otf.clientName ? ` · ${otf.clientName}` : ""}`}
          onClose={() => setRecorrido(false)}
        />
      )}

      <Confirmacion
        abierta={confirmarDuplicar}
        titulo="¿Duplicar la OTF?"
        texto={<>Se crea una OTF nueva de <b>{otf.clientName}</b>, <b>sin fecha</b>, con los mismos trabajos y ruedas marcadas. No se copia nada de lo ya hecho: estados, fotos, informes, presupuestos ni mensajes.</>}
        confirmar="Duplicar"
        peligro={false}
        onConfirmar={() => void duplicar()}
        onCancelar={() => setConfirmarDuplicar(false)}
        ocupado={duplicando}
      />

      <Confirmacion
        abierta={confirmarCancelar}
        titulo="¿Cancelar la OTF?"
        texto={<>La OTF de <b>{otf.clientName}</b> quedará cancelada y sus trabajos sin efecto. No se puede deshacer desde aquí.</>}
        confirmar="Sí, cancelar la OTF"
        onConfirmar={() => void cancelar()}
        onCancelar={() => setConfirmarCancelar(false)}
        ocupado={cancelando}
      />

      {/* Mensajes con el operario, como en las asistencias. */}
      <PanelLateral
        abierto={mensajes && puedeMensaje}
        titulo="Mensaje al operario"
        subtitulo={otf.assignedTechName}
        onCerrar={() => setMensajes(false)}
        ancho="max-w-xl"
        testId="panel-mensajes"
      >
        {puedeMensaje && <MensajesOperario otfId={otf.id} techName={otf.assignedTechName} />}
      </PanelLateral>

      {/* Añadir o editar un trabajo (oficina), en el panel lateral. */}
      <PanelLateral
        abierto={panelTrabajo}
        titulo={editando ? "Editar trabajo" : "Añadir trabajo"}
        subtitulo={editando ? `${editando.plate ?? "—"} · ${otf.clientName}` : otf.clientName}
        onCerrar={() => { setPanelTrabajo(false); limpiarFormulario(); }}
        bloqueado={adding}
        testId="panel-trabajo"
        pie={
          <div>
            {/*
              El botón NO se deshabilita a propósito: un botón gris que tampoco
              responde deja la misma duda que el fallo original. Se deja pulsable
              para que el clic tenga siempre una consecuencia visible, y lo que
              falta se dice antes y después de pulsar.
            */}
            {(errorAlta || faltaParaAnadir) && (
              <p className={`mb-2 text-sm font-medium ${errorAlta ? "text-amber-300" : "text-slate-400"}`} data-testid="falta-trabajo">
                {errorAlta ?? faltaParaAnadir}
              </p>
            )}
            <div className="flex gap-2">
              <Boton onClick={() => { setPanelTrabajo(false); limpiarFormulario(); }} disabled={adding} className="flex-1 sm:flex-none">Cancelar</Boton>
              <Boton primario onClick={add} disabled={adding} className="flex-1" testId="guardar-trabajo">
                {adding ? "Guardando…" : editando ? "Guardar cambios" : <><Plus /> Añadir trabajo</>}
              </Boton>
            </div>
          </div>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <CampoV2 etiqueta="Matrícula">
            <input placeholder="Matrícula" value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} className={inputV2} data-testid="campo-matricula" />
          </CampoV2>
          <CampoV2 etiqueta="Tipo de vehículo">
            <select value={tipo} onChange={(e) => setTipo(e.target.value)} className={inputV2}>
              {TIPOS_VEHICULO.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </CampoV2>
          <CampoV2 etiqueta="Trabajo (plantilla)">
            <select value={trabajoPlantilla} onChange={(e) => setTP(e.target.value)} className={inputV2} data-testid="campo-plantilla">
              <option value="">— Trabajo (plantilla) —</option>
              {plantillas.map((p) => <option key={p.id} value={p.nombre}>{p.nombre}</option>)}
            </select>
          </CampoV2>
          <CampoV2 etiqueta="Detalle manual">
            <input placeholder="Detalle manual" value={detalle} onChange={(e) => setDetalle(e.target.value)} className={inputV2} data-testid="campo-detalle" />
          </CampoV2>
          <CampoV2 etiqueta="País de la matrícula" className="sm:col-span-2">
            <div className="flex items-center gap-3">
              <select
                value={paisMatricula}
                onChange={(e) => setPaisMatricula(e.target.value)}
                aria-label="País de la matrícula"
                className={inputV2}
              >
                <option value="">País de la matrícula: automático</option>
                {PAISES_MATRICULA.map((p) => <option key={p.codigo} value={p.codigo}>{p.codigo} · {p.nombre}</option>)}
                <option value={FUERA_UE}>Fuera de la UE</option>
              </select>
              {plate.trim() && <Matricula plate={plate} pais={paisMatricula} />}
            </div>
          </CampoV2>
          <CampoV2 etiqueta="Observaciones" className="sm:col-span-2">
            <input
              placeholder="Observaciones (p. ej. remolque en plaza 27)"
              value={observaciones}
              onChange={(e) => setObservaciones(e.target.value)}
              className={inputV2}
              data-testid="campo-observaciones"
            />
          </CampoV2>
        </div>
        {/*
          * Antes esta tarjeta enseñaba solo la última revisión. Ahora enseña la
          * configuración real: ejes, posiciones y qué neumático hay montado en
          * cada una. Sigue siendo SOLO LECTURA — todavía no se planifica nada
          * por posición.
          */}
        <label className="mt-4 flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.02] px-3 py-3 text-[15px] font-medium text-slate-100">
          <input type="checkbox" checked={conNeumaticos} onChange={(e) => setConNeumaticos(e.target.checked)} className="h-5 w-5 accent-orange-500" data-testid="campo-ruedas" />
          Ruedas: marcar en el plano qué se hace en cada una (cambio, pinchazo, rayar, presión…)
        </label>
        <div className="mt-3">
          {conNeumaticos ? (
            <OtfNeumaticos
              key={editando?.id ?? "nuevo"}
              otfId={otf.id}
              plate={plate}
              inicial={editando?.neumaticos ?? null}
              herramientaInicial={herramientaInicial}
              onChange={(n, falta) => { setNeumaticos(n); setFaltaNeumaticos(falta); }}
            />
          ) : (
            <TyreControlVehiculo plate={plate} otfId={otf.id} modo="completo" />
          )}
        </div>
      </PanelLateral>
    </div>
  );
}

/** Una fila de la pestaña «Acciones»: toda la fila se pulsa. */
function FilaAccion({ icono, titulo, detalle, onClick, disabled, testId, ultima }: {
  icono: React.ReactNode; titulo: string; detalle: string; onClick: () => void; disabled?: boolean; testId?: string; ultima?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      className={`group flex w-full items-center gap-4 rounded-xl px-3 py-4 text-left transition hover:bg-white/[0.05] disabled:cursor-not-allowed disabled:opacity-40 ${ultima ? "" : "border-b border-white/[0.06]"}`}
    >
      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-sky-500/10 text-sky-200 transition group-hover:border-orange-500/50 group-hover:text-orange-300 [&>svg]:h-6 [&>svg]:w-6">{icono}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-xl font-semibold text-white">{titulo}</span>
        <span className="block truncate text-sm text-slate-400">{detalle}</span>
      </span>
      <ChevronRight className="h-6 w-6 shrink-0 text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-orange-300" />
    </button>
  );
}

/** Tarjeta de un trabajo (un vehículo): matrícula, estado, qué se hace, dónde y el plano. */
/** Lo que la tarjeta lee de un trabajo (GET /api/otf/:id → trabajos). */
type TrabajoDeTarjeta = {
  id: number; status: string; plate?: string | null; paisMatricula?: string | null; platePlanificada?: string | null;
  tipoVehiculo?: string | null; trabajo?: string | null; observaciones?: string | null; posicionesTexto?: string | null;
  origen?: string | null; creadoPorTecnico?: string | null; motivoAltaCampo?: string | null;
  iniciadoAtMs?: number | null; finalizadoAtMs?: number | null;
  motivoNoRealizado?: string | null; explicacionNoRealizado?: string | null;
  neumaticos?: { posiciones?: PosicionGeo[]; seleccion?: string[]; intervenciones?: Intervencion[]; tipoNombre?: string | null } | null;
  tcMontaje?: { estado?: string; motivo?: string; vehiculoCreado?: boolean } | null;
  material?: { id: number; texto: string }[] | null;
  checklist?: { texto: string; hecho?: boolean; valor?: string | null }[] | null;
  fotos?: { id: number; url: string; kind: string }[] | null;
};

function TarjetaTrabajo({ t, editandoId, registrando, onEstado, onEditar, onEliminar, onReintentarTc }: {
  t: TrabajoDeTarjeta; editandoId: number | null; registrando: number | null;
  onEstado: (status: string) => void; onEditar: () => void; onEliminar: () => void; onReintentarTc: () => void;
}) {
  const posiciones = t.neumaticos?.posiciones ?? [];
  const seleccion = t.neumaticos?.seleccion ?? [];
  const intervs = t.neumaticos?.intervenciones ?? [];
  const tocadas = posiciones.filter((p) => seleccion.includes(p.codigo));
  const estT = ESTADO_TRABAJO[t.status] ?? { texto: t.status, tono: "gris" as const };
  const editable = t.status === "pendiente" || t.status === "en_proceso";
  return (
    <article
      data-testid={`trabajo-${t.id}`}
      className={`rounded-2xl border ${editandoId === t.id ? "border-orange-500" : "border-white/10"} bg-[#0d1529] p-4 lg:p-5`}
    >
      <div className={`grid gap-5 ${posiciones.length > 0 ? "xl:grid-cols-[minmax(0,1fr)_minmax(320px,44%)]" : ""}`}>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            {t.plate ? (
              <a href={`/vehiculo?plate=${encodeURIComponent(t.plate)}`} target="_blank" rel="noopener noreferrer" title="Ver el historial del vehículo" className="hover:opacity-80"><Matricula plate={t.plate} pais={t.paisMatricula} size="lg" /></a>
            ) : <span className="text-xl font-bold text-slate-100">—</span>}
            {t.tipoVehiculo && <span className="ml-2 inline-flex items-center gap-1.5 text-[15px] text-slate-300"><Truck className="h-5 w-5 text-slate-400" /> {t.tipoVehiculo}</span>}
            <label className={`relative inline-flex items-center rounded-lg border ${CLASE_TONO[estT.tono]}`}>
              <span className="sr-only">Estado del trabajo</span>
              <select
                value={t.status}
                onChange={(e) => onEstado(e.target.value)}
                data-testid={`estado-trabajo-${t.id}`}
                className="cursor-pointer appearance-none bg-transparent py-1.5 pl-3 pr-8 text-[15px] font-semibold outline-none [&>option]:bg-[#111a2e] [&>option]:text-slate-100"
              >
                <option value="pendiente">Pendiente</option>
                <option value="en_proceso">En curso</option>
                <option value="finalizado">Completado</option>
                <option value="no_realizado">No realizado</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-2 h-4 w-4" />
            </label>
            {t.origen === "tecnico_campo" && (
              <span className="rounded-lg border border-orange-500/40 bg-orange-500/15 px-2 py-0.5 text-xs font-bold text-orange-300">AÑADIDO EN CAMPO{t.creadoPorTecnico ? ` · ${t.creadoPorTecnico}` : ""}</span>
            )}
            <div className="ml-auto flex gap-1.5">
              {editable && (
                <button onClick={onEditar} title="Editar trabajo" aria-label="Editar trabajo" data-testid={`editar-trabajo-${t.id}`}
                  className="rounded-lg border border-white/10 p-2 text-slate-300 hover:border-orange-400 hover:text-orange-300">
                  <Pencil className="h-5 w-5" />
                </button>
              )}
              <button onClick={onEliminar} title="Eliminar trabajo" aria-label="Eliminar trabajo" data-testid={`eliminar-trabajo-${t.id}`}
                className="rounded-lg border border-red-500/30 p-2 text-red-300 hover:bg-red-500/15">
                <Trash2 className="h-5 w-5" />
              </button>
            </div>
          </div>

          <h3 className="mt-4 text-2xl font-bold text-white lg:text-[28px] lg:leading-tight">{t.trabajo || "—"}</h3>

          {(tocadas.length > 0 || t.observaciones) && (
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-lg">
              {tocadas.length > 0 && (
                <span className="flex items-center gap-2 text-slate-200">
                  <Disc3 className="h-6 w-6 text-slate-400" />
                  {tocadas.length <= 2
                    ? tocadas.map((p) => textoPosicion({ codigo: p.codigo, eje: p.eje, lado: /^d/i.test(p.lado ?? "") ? "der" : "izq", ie: /^int/i.test(p.interiorExterior ?? "") ? "int" : /^ext/i.test(p.interiorExterior ?? "") ? "ext" : null })).join(" · ")
                    : `${tocadas.length} ruedas`}
                </span>
              )}
              {tocadas.length > 0 && t.observaciones && <span className="h-6 w-px bg-white/10" />}
              {t.observaciones && (
                <span className="flex items-center gap-2 font-semibold text-orange-300" data-testid={`obs-trabajo-${t.id}`}>
                  <MapPin className="h-6 w-6" /> {t.observaciones}
                </span>
              )}
            </div>
          )}

          <div className="mt-3 space-y-1 text-[15px]">
            {t.posicionesTexto && <div className="whitespace-pre-line font-medium text-orange-200/90">{t.posicionesTexto}</div>}
            {t.neumaticos && t.status === "finalizado" && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className={t.tcMontaje?.estado === "hecho" ? "font-semibold text-emerald-300" : t.tcMontaje?.estado === "en_curso" ? "text-slate-400" : "font-semibold text-amber-300"}>
                  TyreControl: {t.tcMontaje?.estado === "hecho"
                    ? `registrado${t.tcMontaje.vehiculoCreado ? " · vehículo dado de alta" : ""}`
                    : t.tcMontaje?.estado === "en_curso" ? "registrando…"
                    : t.tcMontaje?.motivo ?? "montaje sin registrar"}
                </span>
                {t.tcMontaje?.estado !== "hecho" && t.tcMontaje?.estado !== "en_curso" && (
                  <button
                    disabled={registrando === t.id}
                    onClick={onReintentarTc}
                    className="rounded-lg border border-white/15 px-2 py-0.5 font-semibold text-slate-200 hover:border-orange-400 disabled:opacity-50"
                  >
                    {registrando === t.id ? "Registrando…" : "Reintentar"}
                  </button>
                )}
              </div>
            )}
            {t.motivoAltaCampo && <div className="text-sm italic text-slate-400">Motivo: {t.motivoAltaCampo}</div>}
            {/* Lo que dice la tablet: tiempo, por qué no se hizo y la matrícula leída. */}
            {t.iniciadoAtMs && (
              <div className="text-sm text-slate-400">
                ⏱ {t.finalizadoAtMs
                  ? `${Math.max(1, Math.round((t.finalizadoAtMs - t.iniciadoAtMs) / 60000))} min`
                  : `en curso desde las ${new Date(t.iniciadoAtMs).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}`}
              </div>
            )}
            {t.motivoNoRealizado && <div className="text-sm font-semibold text-red-300">No realizado: {t.motivoNoRealizado}</div>}
            {t.explicacionNoRealizado && <div className="text-sm italic text-red-200">«{t.explicacionNoRealizado}»</div>}
            {(t.material ?? []).map((m) => (
              <div key={m.id} className="text-sm text-slate-300">🛞 {m.texto}</div>
            ))}
            {Array.isArray(t.checklist) && t.checklist.length > 0 && (
              <div className="text-sm text-slate-400">
                {t.checklist.map((c) => `${c.hecho ? "✓" : "✗"} ${c.texto}${c.valor ? ` (${c.valor})` : ""}`).join(" · ")}
              </div>
            )}
            {/* La matrícula de la foto manda: ya está puesta arriba. */}
            {t.platePlanificada && t.platePlanificada !== t.plate && (
              <div className="text-sm text-sky-300">📷 Matrícula leída en la foto · planificada como {t.platePlanificada}</div>
            )}
            {(t.fotos ?? []).length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {(t.fotos ?? []).map((f) => (
                  <a key={f.id} href={f.url} target="_blank" rel="noreferrer" title={ETIQUETA_FOTO[f.kind] ?? f.kind}>
                    <img src={f.url} className={`h-14 w-14 rounded-lg border object-cover ${f.kind === "no_realizado" ? "border-red-500" : "border-white/10"}`} />
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>

        {posiciones.length > 0 && (
          <div className="min-w-0 xl:border-l xl:border-white/10 xl:pl-5">
            <VehiculoSvg
              posiciones={posiciones}
              tipo={t.neumaticos?.tipoNombre ?? t.tipoVehiculo}
              marcadas={seleccion}
              tituloDe={(c) => {
                const suyas = intervs.filter((i) => i.codigo === c).map((i) => INTERVENCIONES[i.tipo]?.etiqueta).filter(Boolean);
                return suyas.length ? suyas.join(" + ") : null;
              }}
              testId={`plano-trabajo-${t.id}`}
              className="mx-auto h-auto max-h-[300px] w-full"
            />
          </div>
        )}
      </div>
    </article>
  );
}

function CampoV2({ etiqueta, children, className = "" }: { etiqueta: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1.5 block text-sm font-medium text-slate-300">{etiqueta}</span>
      {children}
    </label>
  );
}

const inputV2 = "w-full rounded-xl border border-white/10 bg-[#0b1224] px-3 py-2.5 text-[15px] text-slate-100 placeholder:text-slate-500 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/30";


/** Gestor del catálogo de plantillas de trabajos OTF. */
function PlantillasModal({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [items, setItems] = useState<OtfPlantilla[]>([]);
  const [nuevo, setNuevo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function load() {
    setItems(await fetchOtfPlantillas(true));
  }
  useEffect(() => { load().catch(() => {}); }, []);

  async function crear() {
    const nombre = nuevo.trim();
    if (!nombre || busy) return;
    setBusy(true);
    setError("");
    try {
      await createOtfPlantilla(nombre);
      setNuevo("");
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo crear");
    } finally { setBusy(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-4 pt-12">
      <div className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-800 p-5 text-slate-100 shadow-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-black">🧩 Plantillas de trabajos</h2>
          <button onClick={onClose} className="rounded-lg border border-slate-600 px-3 py-1.5 text-sm font-bold text-slate-300 hover:bg-slate-700">Cerrar</button>
        </div>
        <div className="mb-3 flex gap-2">
          <input
            value={nuevo}
            onChange={(e) => setNuevo(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void crear(); }}
            placeholder="P. ej. Revisar presiones"
            className={inputCls}
          />
          <button onClick={() => void crear()} disabled={busy} className="shrink-0 rounded-lg bg-orange-600 px-4 py-2 text-sm font-black text-white hover:bg-orange-500 disabled:opacity-50">+ Crear</button>
        </div>
        {error && <div className="mb-2 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2 text-sm font-bold text-red-300">{error}</div>}
        <div className="flex-1 space-y-2 overflow-y-auto">
          {items.length === 0 ? (
            <div className="py-8 text-center text-sm text-slate-500">Sin plantillas. Crea la primera arriba.</div>
          ) : items.map((p) => (
            <div key={p.id} className={`rounded-lg border border-slate-700 bg-slate-900/60 px-3 py-2 ${p.activo ? "" : "opacity-50"}`}>
            <div className="flex items-center gap-2">
              <input
                defaultValue={p.nombre}
                onBlur={async (e) => {
                  const nombre = e.target.value.trim();
                  if (nombre && nombre !== p.nombre) {
                    await updateOtfPlantilla(p.id, { nombre });
                    await load();
                    onChanged();
                  }
                }}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-sm font-bold text-slate-100 outline-none focus:border-orange-500"
              />
              <button
                onClick={async () => {
                  await updateOtfPlantilla(p.id, { activo: !p.activo });
                  await load();
                  onChanged();
                }}
                className={`shrink-0 rounded-lg border px-3 py-1.5 text-xs font-bold ${p.activo ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300" : "border-slate-600 bg-slate-700/40 text-slate-400"}`}
              >
                {p.activo ? "Activa" : "Inactiva"}
              </button>
            </div>
            {/* Lo que el operario tiene que comprobar al terminar un trabajo
                de esta plantilla. Uno por línea. */}
            <label className="mt-2 block">
              <span className="mb-1 block text-[11px] font-bold text-slate-400">Lista de comprobación (un punto por línea)</span>
              <textarea
                defaultValue={(p.checklist ?? []).join("\n")}
                rows={Math.max(2, (p.checklist ?? []).length + 1)}
                placeholder={"Presiones\nPar de apriete\nProfundidad de dibujo"}
                onBlur={async (e) => {
                  const nuevo = e.target.value;
                  if (nuevo.trim() !== (p.checklist ?? []).join("\n").trim()) {
                    await updateOtfPlantilla(p.id, { checklist: nuevo });
                    await load();
                    onChanged();
                  }
                }}
                className="w-full resize-none rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200 outline-none focus:border-orange-500"
              />
            </label>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// En iOS Safari los <input type="date|time"> traen un ancho mínimo propio y una
// altura distinta: sin esto se salen de la columna (se veía en la Nueva OTF).
const inputFechaCls = "min-w-0 max-w-full appearance-none min-h-[2.5rem]";
const inputCls = "w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs font-bold text-slate-400">{label}</span>
      {children}
    </label>
  );
}
