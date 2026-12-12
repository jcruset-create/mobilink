import { useEffect, useState } from "react";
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
  type OtfPlantilla,
} from "../modules/roadsideAssistanceApi";
import type { KnownPlace } from "../modules/roadsideAssistanceTypes";
import KnownPlaceMapModal from "../components/KnownPlaceMapModal";
import TyreControlVehiculo from "../components/TyreControlVehiculo";
import Matricula from "../components/Matricula";
import { FUERA_UE, PAISES_MATRICULA } from "../modules/matriculaEs";
import OtfNeumaticos, { PlanoRuedas, type NeumaticosTrabajo } from "../components/OtfNeumaticos";
import { herramientaDeTexto } from "../modules/intervencionesRuedas";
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

const STATUS_OTF: Record<string, string> = {
  planificada: "border-amber-500/40 bg-amber-500/15 text-amber-300",
  en_curso: "border-blue-500/40 bg-blue-500/15 text-blue-300",
  finalizada: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  cancelada: "border-red-500/40 bg-red-500/15 text-red-300",
};

const STATUS_TRABAJO: Record<string, string> = {
  pendiente: "border-slate-600 bg-slate-700 text-slate-200",
  en_proceso: "border-blue-500/40 bg-blue-500/20 text-blue-300",
  finalizado: "border-emerald-500/40 bg-emerald-500/20 text-emerald-300",
  no_realizado: "border-red-500/40 bg-red-500/20 text-red-300",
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
  const [techs, setTechs] = useState<any[]>([]);
  const [vehicles, setVehicles] = useState<any[]>([]);
  const [plantillas, setPlantillas] = useState<OtfPlantilla[]>([]);
  const [showPlantillas, setShowPlantillas] = useState(false);

  async function loadList() {
    setLoading(true);
    try {
      setList(await fetchOtfList());
    } finally {
      setLoading(false);
    }
  }

  const visibles = otfDeLaPestana(list, pestana);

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
  }

  return (
    <div className="flex min-h-screen bg-slate-900 text-slate-100">
      <AssistSidebar otf={pestana ?? null} />

      <div className="flex min-w-0 flex-1 flex-col">
      <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/95 px-4 py-2.5 pl-14 backdrop-blur md:pl-4">
        <div className="flex items-center gap-3">
          <img src="/logo_horizontal.png" alt="Mobilink Assist" className="h-9 md:h-12" />
          <div>
            <h1 className="text-sm font-bold md:text-base">Órdenes de Trabajo de Flota (OTF)</h1>
            <div className="text-xs text-slate-400">
              {pestana && pestana !== "nueva" ? `${TITULO_PESTANA[pestana]} · ` : ""}
              {visibles.length} órdenes
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => setShowNew(true)} className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-black text-white hover:bg-orange-500">+ Nueva OTF</button>
          <button onClick={() => setShowPlantillas(true)} className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm font-bold text-slate-200 hover:bg-slate-700">🧩 Plantillas</button>
          <a href="/otf/historial" className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm font-bold text-slate-200 hover:bg-slate-700">🗂 Historial</a>
          <a href="/otf-tv" target="_blank" rel="noopener noreferrer" className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm font-bold text-slate-200 hover:bg-slate-700">📺 Panel TV</a>
          <button onClick={loadList} className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm font-bold text-slate-200 hover:bg-slate-700">↻ Actualizar</button>
        </div>
      </header>

      <div className="mx-auto w-full max-w-[1400px] p-4">
        {/* grid-cols-1 = minmax(0,1fr): sin ella la columna del móvil crecía hasta
            la fila de botones del detalle y la página quedaba más ancha que la pantalla. */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[380px_minmax(0,1fr)]">
          {/* Lista */}
          <div className="space-y-2">
            {loading ? (
              <div className="rounded-xl border border-slate-700 bg-slate-800/60 p-6 text-center text-sm text-slate-500">Cargando…</div>
            ) : visibles.length === 0 ? (
              <div className="rounded-xl border border-slate-700 bg-slate-800/60 p-6 text-center text-sm text-slate-500">
                {pestana && pestana !== "nueva" ? `Sin OTF en «${TITULO_PESTANA[pestana]}».` : "Sin OTF abiertas. Crea una nueva o mira «Últimas cerradas»."}
              </div>
            ) : (
              visibles.map((o) => (
                <button
                  key={o.id}
                  onClick={() => openOtf(o.id)}
                  className={`w-full rounded-xl border bg-slate-800/60 p-3 text-left transition hover:bg-slate-800 ${sel?.id === o.id ? "border-orange-500" : "border-slate-700"}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-black text-slate-100">{o.clientName || "Sin cliente"}</span>
                    {/* Pendiente detrás de una asistencia: lo que se ve es eso,
                        no «planificada», que parece que ya puede empezar. */}
                    {o.enEspera ? (
                      <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-bold text-amber-300">
                        pendiente · tras #{o.esperaAsistenciaId}
                      </span>
                    ) : (
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${STATUS_OTF[o.status] ?? ""}`}>{o.status}</span>
                    )}
                  </div>
                  <div className="mt-1 text-xs text-slate-400">
                    {o.baseName || o.direccion || "—"}
                    {o.fechaProgramadaMs ? ` · ${fechaProgramadaTxt(o.fechaProgramadaMs)}` : ""}
                  </div>
                  <div className="mt-1 text-xs font-bold text-slate-300">
                    Progreso: {o.progreso?.hechos ?? 0} / {o.progreso?.total ?? 0}
                    {o.assignedTechName ? ` · ${o.assignedTechName}` : ""}
                  </div>
                  {/* Dónde está la furgoneta, mientras la OTF sigue fuera del taller. */}
                  {o.departedAtMs != null && otfSigueEnCurso(o) && (
                    <div className="mt-1 text-xs font-black text-sky-300">🚐 {ETIQUETA_FASE_OTF[faseDeOtf(o)]}</div>
                  )}
                </button>
              ))
            )}
          </div>

          {/* Detalle */}
          <div>
            {sel ? (
              <OtfDetail otf={sel} plantillas={plantillas} onChange={async () => { setSel(await fetchOtf(sel.id)); loadList(); }} onEdit={() => setEditing(sel)} />
            ) : (
              <div className="rounded-xl border border-slate-700 bg-slate-800/60 p-10 text-center text-sm text-slate-500">Selecciona una OTF</div>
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
          places={places}
          techs={techs}
          vehicles={vehicles}
          onPlaceCreated={(p) => setPlaces((prev) => [p, ...prev])}
          onClose={() => setEditing(null)}
          onCreated={async (o) => { setEditing(null); setSel(o); loadList(); }}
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
    </div>
  );
}

/*
 * Nueva OTF y, con `otf`, editar una: la misma ventana ya rellena. Al editar
 * se manda solo lo que ha cambiado (el servidor deja el resto como estaba:
 * `server/otf/actualizar.ts`), y nunca los trabajos.
 */
function NewOtfModal({ otf, places, techs, vehicles, onPlaceCreated, onClose, onCreated }: { otf?: any; places: KnownPlace[]; techs: any[]; vehicles: any[]; onPlaceCreated: (p: KnownPlace) => void; onClose: () => void; onCreated: (o: any) => void }) {
  const editando = otf != null;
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
        <h2 className="mb-3 text-lg font-black">{editando ? `Editar OTF · ${otf.clientName}` : "Nueva OTF"}</h2>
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
              <select value={tech} onChange={(e) => setTech(e.target.value)} className={inputCls}>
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
              <input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} className={`${inputCls} ${inputFechaCls}`} />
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

function OtfDetail({ otf, plantillas, onChange, onEdit }: { otf: any; plantillas: OtfPlantilla[]; onChange: () => void; onEdit: () => void }) {
  const [presupuestando, setPresupuestando] = useState(false);
  // Seguimiento: modal del recorrido y enlace para el cliente.
  const [recorrido, setRecorrido] = useState(false);
  const [enlace, setEnlace] = useState<string | null>(null);
  const [enlaceCopiado, setEnlaceCopiado] = useState(false);
  useEffect(() => { setEnlace(null); setEnlaceCopiado(false); setRecorrido(false); }, [otf.id]);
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

  return (
    <div className="rounded-xl border border-slate-700 bg-slate-800/60 p-4">
      {/* En el móvil, datos arriba y botones debajo; desde sm, a los dos lados. */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-lg font-black text-slate-100">{otf.clientName}</h2>
          <div className="text-sm text-slate-400">{otf.baseName || otf.direccion || "—"}{otf.assignedTechName ? ` · ${otf.assignedTechName}` : ""}</div>
          {(otf.contactoNombre || otf.contactoTelefono) && (
            <div className="text-xs font-semibold text-emerald-300">
              Contacto: {[otf.contactoNombre, otf.contactoCargo].filter(Boolean).join(" · ")}
              {otf.contactoTelefono && (
                <> · <a href={`tel:${String(otf.contactoTelefono).replace(/\s/g, "")}`} className="underline decoration-dotted">{otf.contactoTelefono}</a></>
              )}
            </div>
          )}
        </div>
        <div className="sm:text-right">
          {otf.enEspera ? (
            <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs font-bold text-amber-300">
              Pendiente · empieza al cerrar la asistencia #{otf.esperaAsistenciaId}
            </span>
          ) : (
            <span className={`rounded-full border px-2 py-0.5 text-xs font-bold ${STATUS_OTF[otf.status] ?? ""}`}>{otf.status}</span>
          )}
          <div className="mt-1 text-sm font-black text-orange-400">{otf.progreso?.hechos ?? 0} / {otf.progreso?.total ?? 0}</div>
          <button
            onClick={() => {
              // Con la sesión en la cabecera: ver `modules/pdfConSesion.ts`.
              void abrirPdfConSesion(
                apiFetch,
                `/api/otf/${otf.id}/report.pdf`,
                `otf_${otf.id}.pdf`
              ).catch((e) =>
                window.alert(e instanceof Error ? e.message : "No se pudo abrir el informe.")
              );
            }}
            className="mt-2 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-black text-slate-200 hover:bg-slate-700"
          >
            📄 Informe PDF
          </button>
          {otf.status !== "finalizada" && otf.status !== "cancelada" && (
            <button
              onClick={onEdit}
              className="mt-2 ml-2 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-black text-slate-200 hover:bg-slate-700"
            >
              ✎ Editar
            </button>
          )}
          <button
            onClick={() => setPresupuestando(true)}
            className="mt-2 ml-2 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-black text-slate-200 hover:bg-slate-700"
          >
            💶 Presupuestar en BC
          </button>
          <button
            onClick={() => setRecorrido(true)}
            title="Trayectos y paradas de la furgoneta en el mapa, de la salida del taller a la vuelta"
            className="mt-2 ml-2 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-black text-sky-300 hover:bg-sky-500/25"
          >
            🛰️ Recorrido
          </button>
          <button
            onClick={() => {
              void abrirPdfConSesion(apiFetch, `/api/otf/${otf.id}/tracking-report.pdf`, `seguimiento_otf_${otf.id}.pdf`)
                .catch((e) => window.alert(e instanceof Error ? e.message : "No se pudo abrir el informe."));
            }}
            className="mt-2 ml-2 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-black text-sky-300 hover:bg-sky-500/25"
          >
            📄 Informe de seguimiento
          </button>
          {otf.status !== "cancelada" && (
            <button
              onClick={() => void copiarEnlace()}
              title="Enlace para que el cliente siga la furgoneta en el mapa"
              className="mt-2 ml-2 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-black text-slate-200 hover:bg-slate-700"
            >
              🔗 {enlaceCopiado ? "Enlace copiado" : "Enlace para el cliente"}
            </button>
          )}
          {otf.status !== "finalizada" && otf.status !== "cancelada" && (
            <button
              onClick={async () => {
                if (!confirm(`¿Cancelar la OTF de ${otf.clientName}? Los trabajos quedarán sin efecto.`)) return;
                try {
                  await cancelOtf(otf.id);
                  onChange();
                } catch (e) {
                  alert(e instanceof Error ? e.message : "No se pudo cancelar la OTF");
                }
              }}
              className="mt-2 ml-2 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-xs font-black text-red-300 hover:bg-red-500/25"
            >
              ✕ Cancelar OTF
            </button>
          )}
        </div>
      </div>

      {presupuestando && <PresupuestarModal otf={otf} onClose={() => setPresupuestando(false)} />}
      {recorrido && (
        <MovimientosFurgonetaModal
          otfId={otf.id}
          titulo={`OTF #${otf.id}${otf.clientName ? ` · ${otf.clientName}` : ""}`}
          onClose={() => setRecorrido(false)}
        />
      )}
      {enlace && (
        <div className="mt-3 break-all rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-300">
          Enlace para el cliente: <a href={enlace} target="_blank" rel="noreferrer" className="font-bold text-sky-300 underline">{enlace}</a>
        </div>
      )}

      {/* Dónde está la furgoneta, la ETA y las fases, mientras está fuera. */}
      {otf.departedAtMs != null && otfSigueEnCurso(otf) && (
        <SeguimientoOtfCard otfId={otf.id} apiBase="" otf={otf} />
      )}

      {(otf.avisoLlegadaResultado || otf.informeResultado || otf.seguimientoAvisoResultado || otf.seguimientoInformeResultado) && (
        <div className="mt-3 space-y-1 text-xs font-bold">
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
      {otf.sinResponsable && otf.status === "finalizada" && (
        <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm font-bold text-amber-300">
          Cerrada sin responsable en la base: no hay firma.
        </div>
      )}
      {otf.assignedTechName && otf.vistaAtMs == null && otf.status !== "finalizada" && otf.status !== "cancelada" && (
        <div className="mt-3 text-xs font-bold text-slate-400">{otf.assignedTechName} aún no la ha abierto en la tablet.</div>
      )}

      {/* Mensajes con el operario, como en las asistencias. */}
      {otf.assignedTechName && otf.status !== "finalizada" && otf.status !== "cancelada" && (
        <MensajesOperario otfId={otf.id} techName={otf.assignedTechName} />
      )}

      {/* Lista de trabajos */}
      <div className="mt-4 space-y-2">
        {(otf.trabajos ?? []).map((t: any) => (
          <div key={t.id} className="flex items-center gap-3 rounded-xl border border-slate-700 bg-slate-900/60 px-3 py-2">
            {t.neumaticos?.posiciones?.length > 0 && (
              <div className="w-[72px] shrink-0">
                <PlanoRuedas plano={{ imagenUrl: t.neumaticos.imagenUrl, posiciones: t.neumaticos.posiciones }} seleccion={t.neumaticos.seleccion ?? []} intervenciones={t.neumaticos.intervenciones ?? null} compacto />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                {t.plate ? (
                  <a href={`/vehiculo?plate=${encodeURIComponent(t.plate)}`} target="_blank" rel="noopener noreferrer" title="Ver el historial del vehículo" className="hover:opacity-80"><Matricula plate={t.plate} pais={t.paisMatricula} /></a>
                ) : <span className="font-black text-slate-100">—</span>}
                <span className="text-xs text-slate-400">{t.tipoVehiculo}</span>
                {t.origen === "tecnico_campo" && (
                  <span className="rounded-full border border-orange-500/40 bg-orange-500/15 px-2 py-0.5 text-[10px] font-black text-orange-300">AÑADIDO EN CAMPO{t.creadoPorTecnico ? ` · ${t.creadoPorTecnico}` : ""}</span>
                )}
              </div>
              <div className="text-sm text-slate-200">{t.trabajo}</div>
              {t.posicionesTexto && <div className="text-xs font-bold text-orange-300">{t.posicionesTexto}</div>}
              {t.neumaticos && t.status === "finalizado" && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className={t.tcMontaje?.estado === "hecho" ? "font-bold text-emerald-300" : t.tcMontaje?.estado === "en_curso" ? "text-slate-400" : "font-bold text-amber-300"}>
                    TyreControl: {t.tcMontaje?.estado === "hecho"
                      ? `registrado${t.tcMontaje.vehiculoCreado ? " · vehículo dado de alta" : ""}`
                      : t.tcMontaje?.estado === "en_curso" ? "registrando…"
                      : t.tcMontaje?.motivo ?? "montaje sin registrar"}
                  </span>
                  {t.tcMontaje?.estado !== "hecho" && t.tcMontaje?.estado !== "en_curso" && (
                    <button
                      disabled={registrando === t.id}
                      onClick={async () => {
                        setRegistrando(t.id);
                        try { await apiFetch(`/api/otf/trabajos/${t.id}/tc-montaje`, { method: "POST" }); } catch { /* el motivo queda en el trabajo */ }
                        setRegistrando(null);
                        onChange();
                      }}
                      className="rounded border border-slate-600 px-2 py-0.5 font-semibold text-slate-200 hover:border-orange-400 disabled:opacity-50"
                    >
                      {registrando === t.id ? "Registrando…" : "Reintentar"}
                    </button>
                  )}
                </div>
              )}
              {t.observaciones && <div className="text-xs font-semibold text-amber-300">📌 {t.observaciones}</div>}
              {t.motivoAltaCampo && <div className="text-xs italic text-slate-500">Motivo: {t.motivoAltaCampo}</div>}
              {/* Lo que dice la tablet: tiempo, por qué no se hizo y la matrícula leída. */}
              {t.iniciadoAtMs && (
                <div className="text-xs text-slate-400">
                  ⏱ {t.finalizadoAtMs
                    ? `${Math.max(1, Math.round((t.finalizadoAtMs - t.iniciadoAtMs) / 60000))} min`
                    : `en curso desde las ${new Date(t.iniciadoAtMs).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}`}
                </div>
              )}
              {t.motivoNoRealizado && <div className="text-xs font-bold text-red-300">No realizado: {t.motivoNoRealizado}</div>}
              {t.explicacionNoRealizado && (
                <div className="text-xs italic text-red-200">«{t.explicacionNoRealizado}»</div>
              )}
              {(t.material ?? []).map((m: any) => (
                <div key={m.id} className="text-xs text-slate-300">🛞 {m.texto}</div>
              ))}
              {Array.isArray(t.checklist) && t.checklist.length > 0 && (
                <div className="text-xs text-slate-400">
                  {t.checklist.map((c: any) => `${c.hecho ? "✓" : "✗"} ${c.texto}${c.valor ? ` (${c.valor})` : ""}`).join(" · ")}
                </div>
              )}
              {/* La matrícula de la foto manda: ya está puesta arriba. */}
              {t.platePlanificada && t.platePlanificada !== t.plate && (
                <div className="text-xs text-sky-300">📷 Matrícula leída en la foto · planificada como {t.platePlanificada}</div>
              )}
              {(t.fotos ?? []).length > 0 && (
                <div className="mt-1 flex gap-1">
                  {t.fotos.map((f: any) => (
                    <a key={f.id} href={f.url} target="_blank" rel="noreferrer" title={ETIQUETA_FOTO[f.kind] ?? f.kind}>
                      <img src={f.url} className={`h-10 w-10 rounded border object-cover ${f.kind === "no_realizado" ? "border-red-500" : "border-slate-700"}`} />
                    </a>
                  ))}
                </div>
              )}
            </div>
            <select
              value={t.status}
              onChange={async (e) => { await updateOtfTrabajo(t.id, { status: e.target.value }); onChange(); }}
              className={`rounded border px-2 py-1 text-xs font-bold ${STATUS_TRABAJO[t.status] ?? ""}`}
            >
              <option value="pendiente">Pendiente</option>
              <option value="en_proceso">En proceso</option>
              <option value="finalizado">Finalizado</option>
              <option value="no_realizado">No realizado</option>
            </select>
            {(t.status === "pendiente" || t.status === "en_proceso") && (
              <button
                onClick={() => { empezarEdicion(t); document.getElementById("otf-form-trabajo")?.scrollIntoView({ behavior: "smooth", block: "center" }); }}
                title="Editar trabajo"
                className={`rounded-lg border px-2 py-1 text-xs font-black ${editando?.id === t.id ? "border-orange-400 bg-orange-500/25 text-orange-200" : "border-slate-600 bg-slate-800 text-slate-200 hover:border-orange-400"}`}
              >✎ Editar</button>
            )}
            <button onClick={async () => { if (confirm("¿Eliminar trabajo?")) { await deleteOtfTrabajo(t.id); if (editando?.id === t.id) limpiarFormulario(); onChange(); } }} className="rounded-lg border border-red-500/40 bg-red-500/15 px-2 py-1 text-xs font-black text-red-300 hover:bg-red-500/25">✕</button>
          </div>
        ))}
        {(otf.trabajos ?? []).length === 0 && <div className="py-4 text-center text-sm text-slate-500">Sin trabajos. Añade el primero.</div>}
      </div>

      {/* Añadir trabajo (oficina) */}
      <div id="otf-form-trabajo" className={`mt-4 rounded-xl border p-3 ${editando ? "border-orange-500 bg-orange-950/20" : "border-slate-700 bg-slate-900/40"}`}>
        <div className="mb-2 flex items-center justify-between text-xs font-black uppercase tracking-wide text-slate-400">
          <span className={editando ? "text-orange-300" : ""}>{editando ? `Editando trabajo · ${editando.plate ?? "—"}` : "Añadir trabajo"}</span>
          {editando && <button onClick={limpiarFormulario} className="rounded border border-slate-600 px-2 py-0.5 text-[11px] normal-case text-slate-200 hover:border-orange-400">Cancelar edición</button>}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <input placeholder="Matrícula" value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} className={inputCls} />
          <select value={tipo} onChange={(e) => setTipo(e.target.value)} className={inputCls}>
            {TIPOS_VEHICULO.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <select value={trabajoPlantilla} onChange={(e) => setTP(e.target.value)} className={inputCls}>
            <option value="">— Trabajo (plantilla) —</option>
            {plantillas.map((p) => <option key={p.id} value={p.nombre}>{p.nombre}</option>)}
          </select>
          <input placeholder="Detalle manual" value={detalle} onChange={(e) => setDetalle(e.target.value)} className={inputCls} />
          <div className="col-span-2 flex items-center gap-2">
            <select
              value={paisMatricula}
              onChange={(e) => setPaisMatricula(e.target.value)}
              aria-label="País de la matrícula"
              className={inputCls}
            >
              <option value="">País de la matrícula: automático</option>
              {PAISES_MATRICULA.map((p) => <option key={p.codigo} value={p.codigo}>{p.codigo} · {p.nombre}</option>)}
              <option value={FUERA_UE}>Fuera de la UE</option>
            </select>
            {plate.trim() && <Matricula plate={plate} pais={paisMatricula} />}
          </div>
          <input
            placeholder="Observaciones (p. ej. remolque en plaza 27)"
            value={observaciones}
            onChange={(e) => setObservaciones(e.target.value)}
            className={`${inputCls} col-span-2`}
          />
        </div>
        {/*
          * Antes esta tarjeta enseñaba solo la última revisión. Ahora enseña la
          * configuración real: ejes, posiciones y qué neumático hay montado en
          * cada una. Sigue siendo SOLO LECTURA — todavía no se planifica nada
          * por posición.
          */}
        <label className="mt-2 flex items-center gap-2 text-sm font-semibold text-slate-200">
          <input type="checkbox" checked={conNeumaticos} onChange={(e) => setConNeumaticos(e.target.checked)} className="h-4 w-4" />
          Ruedas: marcar en el plano qué se hace en cada una (cambio, pinchazo, rayar, presión…)
        </label>
        <div className="mt-2">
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
        {/*
          El botón NO se deshabilita a propósito: un botón gris que tampoco
          responde deja la misma duda que el fallo original. Se deja pulsable
          para que el clic tenga siempre una consecuencia visible, y lo que
          falta se dice antes y después de pulsar.
        */}
        <button onClick={add} disabled={adding} className="mt-2 w-full rounded-lg bg-orange-600 px-3 py-2 text-sm font-black text-white hover:bg-orange-500 disabled:opacity-50">
          {adding ? "Guardando…" : editando ? "Guardar cambios" : "+ Añadir trabajo"}
        </button>
        {(errorAlta || faltaParaAnadir) && (
          <p className={`mt-1.5 text-xs font-semibold ${errorAlta ? "text-amber-300" : "text-slate-400"}`}>
            {errorAlta ?? faltaParaAnadir}
          </p>
        )}
      </div>
    </div>
  );
}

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
