import { apiFetch } from "../modules/apiFetch";
import { getAdminHeaders } from "../modules/adminHeaders";
import { useAltaSegura } from "../modules/useAltaSegura";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  CheckCircle2,
  Clock3,
  Copy,
  Edit3,
  ExternalLink,
  FileText,
  Home,
  Images,
  LocateFixed,
  Mail,
  MapPin,
  Navigation,
  Phone,
  Plus,
  RefreshCw,
  Save,
  Send,
  X,
  XCircle,
  Briefcase,
  Settings,
  Map,
  List,
  Menu,
  Wifi,
  Store,
  Building2,
  Contact,
  BarChart3,
  AlertTriangle,
  Star,
  Gauge,
} from "lucide-react";
import RoadsideBackofficeModal, { type BackofficeData } from "./RoadsideBackofficeModal";
import KnownPlaceMapModal from "./KnownPlaceMapModal";
import LocationPickerModal from "./LocationPickerModal";
import WhatsAppCaptureSection from "./WhatsAppCaptureSection";
import MensajesOperario from "./MensajesOperario";
import MenuOtf from "./MenuOtf";
import type { RoadsideAssistanceFile } from "../modules/roadsideAssistanceTypes";
import RoadsideMap from "./RoadsideMap";
import {
  fetchKnownPlaces,
  updateKnownPlace,
  deleteKnownPlace,
  fetchAsistenciasContexto,
  ErrorEnvioSeguimiento,
} from "../modules/roadsideAssistanceApi";
import { avisoTaller } from "../modules/tallerAsistencia";

import type { Tech } from "../modules/workshopTypes";
import { API_BASE } from "../modules/workshopApi";
import type {
  RoadsideAssistance,
  RoadsideAssistanceDraft,
  RoadsideAssistanceEditDraft,
  RoadsideAssistanceStatus,
  RoadsideVehicle,
  KnownPlace,
} from "../modules/roadsideAssistanceTypes";
import {
  ROADSIDE_ASSISTANCE_STATUS_FLOW,
  ROADSIDE_ASSISTANCE_STATUS_LABELS,
} from "../modules/roadsideAssistanceTypes";
import { aMilisegundos, fechaHoraCorta } from "../modules/roadsideFechaHora";
import { formatCoords } from "../modules/roadsideCoordenadas";
import { abrirPdfConSesion } from "../modules/pdfConSesion";
import {
  colaDe,
  comoEntraria,
  enCursoDe,
  enEspera,
  estadoCerrado,
  type AsistenciaEnCola,
} from "../modules/colaEspera";
import BuscadorCliente from "./BuscadorCliente";
import { nombreDe, telefonoDe, type ClienteFrecuente, type ContactoCliente } from "../modules/clientesFrecuentes";
import { nombreDeFoto, tiraDeFotos } from "../modules/roadsideFotosTarjeta";
import { etiquetaMatricula, matriculasDe } from "../modules/roadsideMatricula";
import Matricula from "./Matricula";

/**
 * El «País de la matrícula» guardado es el de la matrícula del vehículo
 * (`plate`). La del remolque no lo hereda: una tractora francesa puede llevar
 * un remolque español.
 */
function paisDeLaPlaca(a: { plate?: string | null; paisMatricula?: string | null }, placa: string): string | null {
  return placa && placa === (a.plate ?? "") ? a.paisMatricula ?? null : null;
}
import { FUERA_UE, PAISES_MATRICULA } from "../modules/matriculaEs";
import { filtrar as filtrarAsistencias, hayCriterios, operariosDe, SIN_OPERARIO } from "../modules/roadsideFiltro";
import SubcontratacionExterna from "./SubcontratacionExterna";
import TimelineAsistencia from "./TimelineAsistencia";
import DatosConductor from "./driver/DatosConductor";
import VinculosTyreControl from "./tyrecontrol/VinculosTyreControl";
import RuedasTyreControl from "./tyrecontrol/RuedasTyreControl";
import SincronizacionRuedas from "./tyrecontrol/SincronizacionRuedas";
import EnlaceRuedasValidar from "./tyrecontrol/EnlaceRuedasValidar";
import { DRIVER_UI } from "../modules/driver/activo";
import { llamarDriver } from "../modules/driver/llamar";
import { porRevisar, resumenDe, type ResumenConductor } from "../modules/driver/resumen";
import { AVISOS_PANEL } from "../modules/avisosWhatsapp/activo";
import AvisosWhatsapp from "./avisos/AvisosWhatsapp";
import MovimientosFurgonetaModal from "./MovimientosFurgonetaModal";
import KilometrosDelRastro from "./KilometrosDelRastro";
import ExpedienteAdministrativo from "./ExpedienteAdministrativo";
import TyreControlVehiculo from "./TyreControlVehiculo";
import SatisfactionSummaryCard from "./SatisfactionSummaryCard";
import CorreoExpediente from "./CorreoExpediente";
import { UbicacionPegada } from "./assist/UbicacionPegada";
import { geocodificarAlta, NOMBRE_FUENTE, pisaCoordenadas } from "../modules/geocodificarAlta";
import { ALTA_MOVIL_V2, guardadoAlAbrir, useCapturaAlta } from "../modules/capturaV2/useCapturaAlta";
import { bloqueantes, ETIQUETAS as ETIQUETAS_CAPTURA, lineaObservacion, rellenoDesdeCaptura, seguimientoPideConfirmacion } from "../modules/capturaV2/campos";
import { BloqueCaptura } from "./altaMovil/BloqueCaptura";
import { InsigniaCampo, ResultadoIA } from "./altaMovil/ResultadoIA";
import { useEsMovil, useTecladoAbierto } from "./altaMovil/pantalla";
import { UBICACION_PEGADA } from "../modules/ubicacionPegadaApi";
import SelectorSubcontrata, {
  guardarSubcontrata,
  SUBCONTRATA_VACIA,
  type Subcontrata,
} from "./SelectorSubcontrata";

const INITIAL_DRAFT: RoadsideAssistanceDraft = {
  solicitanteEmpresa: "",
  solicitanteClienteId: null,
  solicitanteContactoId: null,
  solicitanteNombre: "",
  solicitanteTelefono: "",
  solicitanteAutorizacion: "",
  customerName: "",
  customerPhone: "",
  conductorNombre: "",
  address: "",
  googleMapsUrl: "",
  latitude: "",
  longitude: "",
  plate: "",
  plateRemolque: "",
  esRemolque: false,
  descripcionAveria: "",
  trabajosARealizar: "",
  vehicleDescription: "",
  webfleetVehicleId: "",
  assignedTechName: "",
  assignedVehicleName: "",
  priority: "normal",
  notes: "",
  sendTrackingWhatsapp: true,
};

const INITIAL_EDIT_DRAFT: RoadsideAssistanceEditDraft = {
  ...INITIAL_DRAFT,
  status: "pendiente",
  webfleetVehicleId: "",
  latitude: "",
  longitude: "",
};

const STATUS_BADGES: Record<RoadsideAssistanceStatus, string> = {
  pendiente: "border-amber-500/30 bg-amber-500/15 text-amber-300",
  asignada: "border-sky-500/30 bg-sky-500/15 text-sky-300",
  en_camino: "border-blue-500/30 bg-blue-500/15 text-blue-300",
  en_punto: "border-violet-500/30 bg-violet-500/15 text-violet-300",
  inicio_reparacion: "border-orange-500/30 bg-orange-500/15 text-orange-300",
  finalizada: "border-emerald-500/30 bg-emerald-500/15 text-emerald-300",
  en_camino_base: "border-teal-500/30 bg-teal-500/15 text-teal-300",
  llegada_taller: "border-slate-500/30 bg-slate-500/20 text-slate-300",
  redirigida: "border-orange-500/30 bg-orange-500/15 text-orange-300",
  cancelada: "border-red-500/30 bg-red-500/15 text-red-300",
};

// Etiquetas cortas para la línea de estados de la tarjeta
const STEP_LABELS: Partial<Record<RoadsideAssistanceStatus, string>> = {
  pendiente: "Gestionada",
  asignada: "Asignada",
  en_camino: "En camino",
  en_punto: "En punto",
  inicio_reparacion: "Reparando",
  finalizada: "Finalizada",
  en_camino_base: "A taller",
  llegada_taller: "En taller",
};

/** Hora de inicio de cada estado del flujo (si la asistencia la tiene registrada). */
/**
 * Los tipos de foto que tienen un sitio propio en la galería, en el orden en
 * que se miran: primero para identificar el vehículo, luego lo que pasaba,
 * luego lo que se hizo, y al final la firma.
 */
const GRUPOS_ADJUNTO: { kind: string; label: string }[] = [
  { kind: "matricula_camion", label: "Matrícula camión" },
  { kind: "matricula_remolque", label: "Matrícula remolque" },
  { kind: "averia", label: "Avería" },
  { kind: "foto_averia", label: "Avería (antes de reparar)" },
  { kind: "trabajo_realizado", label: "Trabajo realizado" },
  { kind: "foto_reparacion", label: "Reparación finalizada" },
  { kind: "foto_or", label: "OR manual (técnico)" },
  { kind: "foto_extra", label: "Fotos adicionales" },
  { kind: "firma", label: "Firma cliente" },
  { kind: "foto", label: "Otras fotos" },
];

/** Cómo se llama cada tipo del catálogo, para lo que no cae en un grupo fijo. */
const ETIQUETA_TIPO_DOC: Record<string, string> = {
  albaran: "Albaranes",
  parte: "Partes de trabajo",
  factura: "Facturas",
  presupuesto: "Presupuestos",
  fotografia: "Otras fotografías",
  autorizacion: "Autorizaciones",
  firma: "Firmas",
  otro: "Otros documentos",
};

/**
 * Reparte los adjuntos en grupos para pintarlos.
 *
 * Lo importante de esta función es lo que arregla: antes se recorría una lista
 * fija de `kind` y **lo que no estaba en la lista no se pintaba**. Los
 * adjuntos de WhatsApp, los albaranes y las facturas se subían y no se veían
 * en ningún sitio. Un fichero guardado que no se puede ver es un fichero
 * perdido, y encima nadie lo echa de menos porque nunca llegó a aparecer.
 *
 * Ahora los grupos conocidos conservan su orden y su nombre, y todo lo demás
 * cae en un grupo por tipo del catálogo. Lo que ni siquiera esté catalogado
 * acaba en «Otros documentos», que es feo pero visible.
 */
function agruparAdjuntos(
  files: any[],
): { clave: string; label: string; group: any[] }[] {
  const salida: { clave: string; label: string; group: any[] }[] = [];
  const colocados = new Set<any>();

  for (const { kind, label } of GRUPOS_ADJUNTO) {
    const group = files.filter((f) => f.kind === kind);
    if (group.length === 0) continue;
    group.forEach((f) => colocados.add(f));
    salida.push({ clave: kind, label, group });
  }

  // Objeto plano y no un Map: en este fichero `Map` es el icono de lucide y
  // tapa al del lenguaje.
  const resto = files.filter((f) => !colocados.has(f));
  const porTipo: Record<string, any[]> = {};
  for (const f of resto) {
    const tipo = String(f.tipoDocumento ?? "otro");
    (porTipo[tipo] ??= []).push(f);
  }
  for (const [tipo, group] of Object.entries(porTipo)) {
    salida.push({ clave: `tipo:${tipo}`, label: ETIQUETA_TIPO_DOC[tipo] ?? "Otros documentos", group });
  }

  return salida;
}

function stepTimestamp(
  st: RoadsideAssistanceStatus,
  a?: RoadsideAssistance
): number | null | undefined {
  if (!a) return null;
  switch (st) {
    case "pendiente": return a.createdAtMs;
    case "asignada": return a.assignedAtMs;
    case "en_camino": return a.departedAtMs;
    case "en_punto": return a.arrivedAtPointMs;
    case "inicio_reparacion": return a.inicioReparacionAtMs;
    case "finalizada": return a.finishedAtMs;
    case "en_camino_base": return a.enCaminoBaseAtMs;
    case "llegada_taller": return a.arrivedAtWorkshopMs;
    default: return null;
  }
}

/** Línea de estados: verde = completado, naranja = en curso, gris = pendiente. */
function StatusStepper({ status, assistance }: { status: RoadsideAssistanceStatus; assistance?: RoadsideAssistance }) {
  const currentIndex = ROADSIDE_ASSISTANCE_STATUS_FLOW.indexOf(status);
  // Estados fuera del flujo (cancelada / redirigida): badge simple
  if (currentIndex === -1) {
    return (
      <span className={`inline-block rounded-full border px-2.5 py-1 text-[11px] font-bold ${STATUS_BADGES[status]}`}>
        {ROADSIDE_ASSISTANCE_STATUS_LABELS[status]}
      </span>
    );
  }
  const last = ROADSIDE_ASSISTANCE_STATUS_FLOW.length - 1;
  // En el móvil no caben ocho rótulos («GestionadaAsignada» se montaban):
  // allí van solo los círculos y, debajo, una línea con el paso actual.
  const tsActual = stepTimestamp(status, assistance);
  return (
    <div>
    <div className="flex items-start">
      {ROADSIDE_ASSISTANCE_STATUS_FLOW.map((st, i) => {
        const done = i < currentIndex;
        const current = i === currentIndex;
        const circle = done
          ? "bg-emerald-500 text-emerald-950"
          : current
          ? "bg-orange-500 text-orange-950 ring-4 ring-orange-500/25"
          : "border border-slate-600 bg-slate-900 text-slate-600";
        const label = done
          ? "text-emerald-300"
          : current
          ? "text-orange-300 font-bold"
          : "text-slate-500";
        return (
          <div key={st} className="flex min-w-0 flex-1 flex-col items-center">
            <div className="flex w-full items-center">
              <div className={`h-0.5 flex-1 ${i === 0 ? "opacity-0" : i <= currentIndex ? "bg-emerald-500" : "bg-slate-700"}`} />
              <div className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${circle}`}>
                {done ? "✓" : i + 1}
              </div>
              <div className={`h-0.5 flex-1 ${i === last ? "opacity-0" : i < currentIndex ? "bg-emerald-500" : "bg-slate-700"}`} />
            </div>
            <span className={`mt-1 hidden text-center text-[9px] leading-tight sm:block ${label}`}>
              {STEP_LABELS[st] ?? ROADSIDE_ASSISTANCE_STATUS_LABELS[st]}
            </span>
            {(() => {
              const ts = stepTimestamp(st, assistance);
              return ts ? (
                <span className={`hidden text-center text-[9px] font-mono leading-tight sm:block ${done || current ? "text-slate-400" : "text-slate-600"}`}>
                  {formatTime(ts)}
                </span>
              ) : null;
            })()}
          </div>
        );
      })}
    </div>
    <div className="mt-1 text-center text-xs font-bold text-orange-300 sm:hidden" data-testid="paso-actual">
      Paso {currentIndex + 1} de {last + 1} · {STEP_LABELS[status] ?? ROADSIDE_ASSISTANCE_STATUS_LABELS[status]}
      {tsActual ? <span className="ml-1 font-mono font-normal text-slate-400">{formatTime(tsActual)}</span> : null}
    </div>
    </div>
  );
}

/** De dónde salieron las coordenadas: se enseña siempre que se sabe. */
function OrigenCoordenadas({ fuente }: { fuente: string | null }) {
  if (!fuente) return null;
  return (
    <div className="-mt-1 text-[11px] font-semibold text-slate-400" data-testid="origen-coordenadas">
      Origen de las coordenadas: <span className="text-slate-200">{fuente}</span>
    </div>
  );
}

function formatTime(value?: number | string | null) {
  // `aMilisegundos` y no `new Date(value)`: con una marca de tiempo en cadena
  // —los BIGINT llegan asi segun por donde entre la asistencia— `new Date`
  // aplica el parseo de TEXTO y devuelve «Invalid Date», asi que una hora
  // buena salia como «-». Lo encontro la prueba de `roadsideFechaHora`.
  const ms = aMilisegundos(value);
  if (ms == null) return "-";
  const d = new Date(ms);
  if (isNaN(d.getTime())) return "-";

  return d.toLocaleTimeString("es-ES", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function renderWaStatus(waStatus?: string | null, atMs?: number | null) {
  if (!waStatus) return null;
  const hora = atMs ? ` ${formatTime(atMs)}` : "";
  switch (waStatus) {
    case "queued":
    case "sent":
      return <span className="text-slate-500">· ✓ Enviado{hora}</span>;
    case "delivered":
      return <span className="text-slate-600">· ✓✓ Entregado{hora}</span>;
    case "read":
      return <span className="text-sky-600">· ✓✓ Leído{hora}</span>;
    case "failed":
    case "undelivered":
      return <span className="text-red-600">· ✗ No entregado</span>;
    default:
      return <span className="text-slate-500">· {waStatus}</span>;
  }
}

function getNextStatus(
  status: RoadsideAssistanceStatus
): RoadsideAssistanceStatus | null {
  const index = ROADSIDE_ASSISTANCE_STATUS_FLOW.indexOf(status);
  if (index === -1) return null;

  return ROADSIDE_ASSISTANCE_STATUS_FLOW[index + 1] ?? null;
}

/*
 * «Asignada», aún sin salir: cuánto tardaría aproximadamente desde donde está
 * ahora la furgoneta. El servidor lo guarda unos minutos
 * (`server/core/etaEstimada.ts`): cada cálculo es una llamada de pago a
 * Google, así que aquí se pide cada minuto y no más.
 */
function EtaAproximada({ assistanceId }: { assistanceId: number }) {
  const [eta, setEta] = useState<{
    minutos: number; kilometros: string; calculadaAtMs: number; fuente: string | null;
  } | null>(null);

  useEffect(() => {
    let vivo = true;
    const cargar = () => {
      apiFetch(`${API_BASE}/api/roadside-assistances/${assistanceId}/eta-estimada`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (vivo) setEta(d?.available ? d : null);
        })
        .catch(() => {});
    };
    cargar();
    const intervalo = setInterval(cargar, 60_000);
    return () => {
      vivo = false;
      clearInterval(intervalo);
    };
  }, [assistanceId]);

  if (!eta) return null;
  return (
    <div
      className="mt-4 flex items-center gap-2 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-2 text-sm font-bold text-indigo-300"
      title={`Desde donde está ahora la furgoneta${eta.fuente === "tablet" ? " (posición de la tablet)" : ""}. Calculado a las ${new Date(eta.calculadaAtMs).toLocaleTimeString()}.`}
    >
      <img src="/van-icon.png" style={{height:24,width:"auto",flexShrink:0}} alt="furgoneta" />
      <span>
        Asignada — llegada aprox.: ~{eta.minutos} min · {eta.kilometros} km
        <span className="ml-1 font-semibold text-indigo-400/80">(si sale ahora)</span>
      </span>
    </div>
  );
}

function getActionLabel(status: RoadsideAssistanceStatus) {
  if (status === "pendiente") return "Asignar";
  if (status === "asignada") return "En camino";
  if (status === "en_camino") return "Llegada";
  if (status === "en_punto") return "Finalizar";
  if (status === "inicio_reparacion") return "Finalizar";
  if (status === "finalizada") return "Taller";
  return "";
}

/*
 * Desde dónde la oficina puede dar la asistencia por llegada al taller sin
 * esperar al GPS. La geocerca a veces no salta —la furgoneta aparca fuera del
 * radio, o Webfleet no manda posición— y la asistencia se quedaba en «A
 * taller» con el operario ocupado. Antes de «en_punto» no tiene sentido: aún
 * no se ha hecho el trabajo.
 */
const ESTADOS_FORZAR_TALLER: ReadonlySet<RoadsideAssistanceStatus> = new Set([
  "en_punto",
  "inicio_reparacion",
  "finalizada",
  "en_camino_base",
]);

function getActionIcon(status: RoadsideAssistanceStatus) {
  if (status === "asignada") return Navigation;
  if (status === "en_camino") return MapPin;
  if (status === "en_punto") return CheckCircle2;
  if (status === "inicio_reparacion") return CheckCircle2;
  if (status === "finalizada") return Home;
  return Send;
}

/*
 * Los estados en que una asistencia ya no ocupa a su operario. La lista está en
 * `colaEspera.ts` y no aquí porque la cola la usa para lo mismo: si las dos
 * tuvieran su copia, el panel podría pintar una tarjeta como cerrada mientras
 * la cola sigue considerando ocupado al operario.
 */
function isClosed(status: RoadsideAssistanceStatus) {
  return estadoCerrado(status);
}

/**
 * Abre un informe en PDF con la sesión del panel.
 *
 * Pasa por `apiFetch`, que es quien pone el Bearer de la sesión unificada.
 * Antes se abría la URL con el token clásico pegado detrás, y desde que el
 * login del hub dejó de guardar ese token en el navegador —a propósito: era por
 * donde se escapaba la contraseña maestra— el enlace salía con «?token=» vacío
 * y el servidor contestaba «No autorizado».
 *
 * `avisar` es cómo se le cuenta el fallo a quien pulsa. Las tarjetas de la
 * lista tienen su banda de errores y la pasan; la tarjeta de cerradas no tiene
 * ninguna, y para ella un aviso del navegador es mejor que quedarse callado.
 */
function abrirInforme(
  url: string,
  nombreDeFichero: string,
  avisar: (mensaje: string) => void = (m) => window.alert(m)
) {
  return abrirPdfConSesion(apiFetch, url, nombreDeFichero).catch((e) => {
    avisar(e instanceof Error ? e.message : "No se pudo abrir el informe.");
  });
}

function getTrackingUrl(assistance: RoadsideAssistance) {
  const path = `/seguimiento/${assistance.trackingToken}`;

  if (typeof window === "undefined") return path;

  return `${window.location.origin}${path}`;
}

function getMapUrl(assistance: RoadsideAssistance) {
  if (assistance.googleMapsUrl) return assistance.googleMapsUrl;

  if (assistance.latitude != null && assistance.longitude != null) {
    return `https://www.google.com/maps/search/?api=1&query=${assistance.latitude},${assistance.longitude}`;
  }

  if (assistance.address) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
      assistance.address
    )}`;
  }

  return "";
}

function buildEditDraft(
  assistance: RoadsideAssistance
): RoadsideAssistanceEditDraft {
  return {
    solicitanteEmpresa: assistance.solicitanteEmpresa || "",
    solicitanteClienteId: assistance.solicitanteClienteId ?? null,
    solicitanteContactoId: assistance.solicitanteContactoId ?? null,
    solicitanteNombre: assistance.solicitanteNombre || "",
    solicitanteTelefono: assistance.solicitanteTelefono || "",
    solicitanteAutorizacion: assistance.solicitanteAutorizacion || "",
    customerName: assistance.customerName || "",
    customerPhone: assistance.customerPhone || "",
    conductorNombre: assistance.conductorNombre || "",
    address: assistance.address || "",
    googleMapsUrl: assistance.googleMapsUrl || "",
    plate: assistance.plate || "",
    plateRemolque: assistance.plateRemolque || "",
    paisMatricula: assistance.paisMatricula || "",
    esRemolque: assistance.esRemolque === true,
    descripcionAveria: assistance.descripcionAveria || "",
    trabajosARealizar: assistance.trabajosARealizar || "",
    vehicleDescription: assistance.vehicleDescription || "",
    assignedTechName: assistance.assignedTechName || "",
    assignedVehicleName: assistance.assignedVehicleName || "",
    priority: assistance.priority || "normal",
    notes: assistance.notes || "",
    status: assistance.status || "pendiente",
    webfleetVehicleId: assistance.webfleetVehicleId || "",
    latitude:
      assistance.latitude == null ? "" : String(assistance.latitude),
    longitude:
      assistance.longitude == null ? "" : String(assistance.longitude),
    sendTrackingWhatsapp: false,
  };
}

function getVehicleLabel(vehicle: RoadsideVehicle) {
  return [vehicle.name, vehicle.plate].filter(Boolean).join(" - ");
}

type WebfleetVehicle = { id: string; name: string };

type Props = {
  assistances: RoadsideAssistance[];
  techs: Tech[];
  vehicles: RoadsideVehicle[];
  /** Técnicos ocupados en un trabajo de taller: no se ofrecen para una asistencia. */
  tecnicosOcupadosEnTaller?: Set<string>;
  /** Furgonetas retenidas por un trabajo de taller (área "movil"), por nombre. */
  furgonetasOcupadasEnTaller?: Set<string>;
  webfleetVehicles: WebfleetVehicle[];
  currentBase?: string;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onOpenSettings?: () => void;
  // Devuelve la asistencia creada: hace falta su id para colgarle la
  // subcontratación, que se guarda en una llamada aparte.
  onCreate: (
    draft: RoadsideAssistanceDraft,
    // Alta segura (A2): la clave de idempotencia de esta alta, si está activa.
    opciones?: { claveIdempotencia?: string }
  ) => Promise<RoadsideAssistance | void>;
  onUpdate: (
    assistance: RoadsideAssistance,
    draft: RoadsideAssistanceEditDraft
  ) => Promise<void>;
  onSendTrackingWhatsapp: (assistance: RoadsideAssistance) => Promise<void>;
  onEnCamino: (assistance: RoadsideAssistance) => Promise<void>;
  onStatusChange: (
    assistance: RoadsideAssistance,
    status: RoadsideAssistanceStatus
  ) => Promise<void>;
};

function ClosedAssistanceCard({
  assistance,
  onOpenBackoffice,
  onOpenMovimientos,
}: {
  assistance: RoadsideAssistance;
  onOpenBackoffice: (a: RoadsideAssistance) => void;
  onOpenMovimientos: (a: RoadsideAssistance) => void;
}) {
  return (
    <div className="rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5">
      <div className="flex items-center justify-between gap-3">
        <div className="truncate text-sm font-bold text-slate-100">
          {/* La placa ya dice si es remolque (va en rojo): sobra la palabra. */}
          {matriculasDe(assistance).principal ? (
            <Matricula
              plate={matriculasDe(assistance).principal}
              pais={paisDeLaPlaca(assistance, matriculasDe(assistance).principal)}
            />
          ) : assistance.customerName}
        </div>
        <span className={`shrink-0 rounded-full border px-2 py-1 text-[10px] font-bold ${STATUS_BADGES[assistance.status]}`}>
          {ROADSIDE_ASSISTANCE_STATUS_LABELS[assistance.status]}
        </span>
      </div>
      {assistance.customerName && (
        <div className="mt-0.5 truncate text-xs text-slate-400">{assistance.customerName}</div>
      )}
      <div className="mt-1.5 flex items-center justify-between gap-2">
        {/*
          Fecha y hora, no solo la hora. Esta lista puede tener noventa y cinco
          tarjetas de dias distintos y todas ponian «19:39»: dos servicios de
          semanas diferentes se veian igual, y para saber de cuando era uno
          habia que abrir el informe.

          Es el MISMO instante que ya se mostraba —el cierre: llegada a taller,
          o la anulacion, o el fin—, no la fecha de creacion. Mezclar la fecha
          de un momento con la hora de otro daria una linea que parece cierta
          y no lo es, y en los servicios que cruzan la medianoche se veria.
        */}
        <div className="text-xs font-semibold text-slate-500">
          {fechaHoraCorta(assistance.arrivedAtWorkshopMs || assistance.cancelledAtMs || assistance.finishedAtMs)}
        </div>
        <div className="flex gap-1">
          <button
            type="button"
            className="shrink-0 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 text-[10px] font-semibold text-indigo-300 hover:bg-indigo-500/25"
            onClick={() => onOpenBackoffice(assistance)}
          >
            Back Office
          </button>
          <button
            type="button"
            title="Movimientos y paradas de la furgoneta"
            className="shrink-0 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/25"
            onClick={() => onOpenMovimientos(assistance)}
          >
            🛰️ Recorrido
          </button>
          <button
            type="button"
            className="shrink-0 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[10px] font-semibold text-slate-300 hover:bg-slate-700"
            onClick={() => {
              void abrirInforme(
                `${API_BASE}/api/roadside-assistances/${assistance.id}/report.pdf`,
                `asistencia_${assistance.id}.pdf`
              );
            }}
          >
            Ver informe
          </button>
        </div>
      </div>
    </div>
  );
}

export default function RoadsideAssistanceView({
  assistances,
  techs,
  vehicles,
  tecnicosOcupadosEnTaller,
  furgonetasOcupadasEnTaller,
  webfleetVehicles,
  currentBase,
  loading,
  error,
  onRefresh,
  onOpenSettings,
  onCreate,
  onUpdate,
  onSendTrackingWhatsapp,
  onEnCamino,
  onStatusChange,
}: Props) {
  const navigate = useNavigate();
  // Alta móvil: si Safari se cerró a mitad de un alta, se recupera lo escrito.
  const [altaMovilGuardada] = useState(guardadoAlAbrir);
  const [draft, setDraft] = useState<RoadsideAssistanceDraft>(() =>
    altaMovilGuardada?.form ? { ...INITIAL_DRAFT, ...altaMovilGuardada.form } : INITIAL_DRAFT
  );

  /*
   * Los contactos del cliente elegido y su código de ERP.
   *
   * No van en el draft porque no se guardan con la asistencia: son ayuda para
   * rellenar. Lo que se guarda es el id del contacto elegido, que sí está en
   * el draft.
   */
  const [contactosCliente, setContactosCliente] = useState<ContactoCliente[]>([]);
  const [erpClienteSolicitante, setErpClienteSolicitante] = useState<string | null>(null);

  /** Al elegir del maestro: enlaza y rellena lo que la ficha ya sabe. */
  function aplicarCliente(cliente: ClienteFrecuente, contacto: ContactoCliente | null) {
    setContactosCliente(Array.isArray(cliente.contactos) ? cliente.contactos : []);
    setErpClienteSolicitante(cliente.erpCode ?? null);
    setDraft((prev) => ({
      ...prev,
      solicitanteEmpresa: cliente.name,
      solicitanteClienteId: cliente.id,
      solicitanteContactoId: contacto?.id ?? null,
      // Lo ya escrito manda: si alguien tecleó el nombre de quien llama antes
      // de elegir la empresa, no se le borra por rellenar desde la ficha.
      solicitanteNombre: prev.solicitanteNombre || nombreDe(contacto),
      solicitanteTelefono:
        prev.solicitanteTelefono || telefonoDe(contacto) || String(cliente.contactPhone ?? ""),
    }));
  }

  /**
   * Alta rápida desde el formulario, con lo que ya está escrito.
   *
   * Dos llamadas a endpoints que YA existían: el cliente y, si hay persona,
   * su contacto como principal. No se inventa ninguna ruta nueva ni se toca
   * quién puede crear clientes: si el usuario no tiene permiso, se enseña lo
   * que conteste el servidor en vez de fallar en silencio.
   */
  async function darDeAltaCliente(nombre: string) {
    try {
      const r = await apiFetch(`${API_BASE}/api/clientes-facturacion`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAdminHeaders() },
        body: JSON.stringify({ name: nombre, contactPhone: draft.solicitanteTelefono || null }),
      });
      const cliente = await r.json();
      if (!r.ok) {
        window.alert(cliente?.error || "No se ha podido dar de alta el cliente");
        return;
      }

      let contacto: ContactoCliente | null = null;
      if (draft.solicitanteNombre.trim()) {
        const rc = await apiFetch(`${API_BASE}/api/contactos`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAdminHeaders() },
          body: JSON.stringify({
            ownerType: "client",
            ownerId: cliente.id,
            name: draft.solicitanteNombre.trim(),
            mobile: draft.solicitanteTelefono || null,
            isPrimary: true,
            forAssistance: true,
          }),
        });
        if (rc.ok) contacto = await rc.json();
      }

      aplicarCliente(
        { id: cliente.id, name: cliente.name, contactos: contacto ? [contacto] : [] },
        contacto,
      );
    } catch {
      window.alert("No se ha podido dar de alta el cliente");
    }
  }
  // La subcontratación va por su cuenta: no cabe en el alta sin tocar el
  // INSERT posicional de la asistencia, y no queremos tocarlo.
  const [subcontrata, setSubcontrata] = useState<Subcontrata>(SUBCONTRATA_VACIA);
  const [editSubcontrata, setEditSubcontrata] = useState<Subcontrata>(SUBCONTRATA_VACIA);
  const [editingAssistance, setEditingAssistance] =
    useState<RoadsideAssistance | null>(null);
  const [editDraft, setEditDraft] =
    useState<RoadsideAssistanceEditDraft>(INITIAL_EDIT_DRAFT);
  const [saving, setSaving] = useState(false);
  /*
   * Alta segura (A2). Solo actúa si el servidor la tiene activa; si no, el
   * formulario es el de siempre. `enviandoAltaRef` corta la doble pulsación
   * antes de que React llegue a pintar el botón desactivado.
   */
  const enviandoAltaRef = useRef(false);
  const [avisoAlta, setAvisoAlta] = useState<{ texto: string; confirmarClaveNueva?: boolean } | null>(null);
  const altaSegura = useAltaSegura<RoadsideAssistanceDraft>({
    alRecuperar: (asistencia, alta) => {
      setAvisoAlta({ texto: `La asistencia #${asistencia?.id} ya estaba creada: se ha recuperado sin duplicarla. Revisa en su ficha la subcontratación.` });
      setDraft(INITIAL_DRAFT);
      onRefresh();
      void terminarAltaRecuperada(asistencia, alta).then((extra) => {
        if (extra) setAvisoAlta((prev) => (prev ? { ...prev, texto: prev.texto + extra } : prev));
      });
    },
    alRestaurar: (guardado) => {
      setDraft((prev) => (JSON.stringify(prev) === JSON.stringify(INITIAL_DRAFT) ? guardado : prev));
      setAvisoAlta({ texto: "Hay un alta sin confirmar y sus datos están en el formulario. Pulsa «Crear asistencia» para terminarla: si ya se creó, no se creará otra." });
    },
  });
  const [savingEdit, setSavingEdit] = useState(false);
  const [localError, setLocalError] = useState("");
  /**
   * «Se ha cerrado la #145 · entra la #152», cuando una espera deja de esperar.
   *
   * Quien está en el panel no se queda mirando las tarjetas: se enteraría de
   * que un operario ha quedado libre cuando volviera a mirar, y para entonces
   * puede haber cambiado el plan. Se cierra a mano, como los errores.
   */
  const [avisoCola, setAvisoCola] = useState("");
  const [editError, setEditError] = useState("");
  const [changingId, setChangingId] = useState<number | null>(null);
  const [redirectingId, setRedirectingId] = useState<number | null>(null);
  const [sendingWhatsappId, setSendingWhatsappId] = useState<number | null>(
    null
  );
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [copiedCoordsId, setCopiedCoordsId] = useState<number | null>(null);
  const [photosAssistance, setPhotosAssistance] = useState<RoadsideAssistance | null>(null);
  const [photos, setPhotos] = useState<RoadsideAssistanceFile[]>([]);
  const [photosLoading, setPhotosLoading] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [mapAssistance, setMapAssistance] = useState<RoadsideAssistance | null>(null);
  const [workshopCoords, setWorkshopCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [livePos, setLivePos] = useState<{
    lat: number; lng: number; speedKmh: number | null; moving: boolean | null;
    etaMinutos: number | null; etaKm: string | null; destino: string;
    fuente: "furgoneta" | "tablet" | null; antigua: boolean; posicionAtMs: number | null;
  } | null>(null);
  const [reportAssistance, setReportAssistance] = useState<RoadsideAssistance | null>(null);
  const [reportChannels, setReportChannels] = useState<{ whatsapp: boolean; email: boolean }>({
    whatsapp: true,
    email: false,
  });
  const [reportEmail, setReportEmail] = useState("");
  const [sendingReport, setSendingReport] = useState(false);
  const [reportFeedback, setReportFeedback] = useState("");
  const [geocodingCreate, setGeocodingCreate] = useState(false);
  const [geocodeCreateError, setGeocodeCreateError] = useState("");
  const [geocodingEdit, setGeocodingEdit] = useState(false);
  const [geocodeEditError, setGeocodeEditError] = useState("");

  const [backofficeAssistance, setBackofficeAssistance] = useState<RoadsideAssistance | null>(null);
  // Movimientos y paradas de la furgoneta (mapa + línea de tiempo).
  const [movimientosDe, setMovimientosDe] = useState<RoadsideAssistance | null>(null);
  // Mobilink Driver: pedir datos al conductor desde la tarjeta activa.
  const [conductorDe, setConductorDe] = useState<RoadsideAssistance | null>(null);
  /**
   * Mobilink Driver en la lista: qué asistencias tienen respuesta del
   * conductor por revisar y a cuáles se les espera. Y el filtro «solo las que
   * tienen datos por revisar» del aviso de arriba.
   */
  const [resumenConductor, setResumenConductor] = useState<ResumenConductor>(() => resumenDe([]));
  const [soloConductor, setSoloConductor] = useState(false);
  useEffect(() => {
    if (!DRIVER_UI) return;
    let vivo = true;
    const cargar = () => {
      llamarDriver(`${API_BASE}/api/driver/assist/resumen`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => { if (vivo && j) setResumenConductor(resumenDe(j.expedientes)); })
        .catch(() => { /* sin aviso: la lista sigue igual */ });
    };
    cargar();
    const t = setInterval(cargar, 30_000);
    return () => { vivo = false; clearInterval(t); };
    // Se recarga también al cerrar la ventana del conductor o la ficha: es
    // justo cuando se acaba de revisar o de pedir algo.
  }, [conductorDe, editingAssistance]);
  /** Nombres de los talleres, para la etiqueta y el aviso de taller de cada tarjeta. */
  const [nombresTaller, setNombresTaller] = useState<Record<number, string>>({});
  useEffect(() => {
    let vivo = true;
    fetchAsistenciasContexto()
      .then((c) => { if (vivo) setNombresTaller(Object.fromEntries(c.talleres.map((t) => [t.id, t.nombre]))); })
      .catch(() => { /* sin nombres: se enseña el número del taller */ });
    return () => { vivo = false; };
  }, []);
  const [showNewBackoffice, setShowNewBackoffice] = useState(false);
  const [knownPlaces, setKnownPlaces] = useState<KnownPlace[]>([]);
  const [showPlacesManager, setShowPlacesManager] = useState(false);
  // Alta/edición de base con pin en el mapa: "new" = crear, KnownPlace = editar
  const [placeMapTarget, setPlaceMapTarget] = useState<"new" | KnownPlace | null>(null);
  // Marcar la posición de la asistencia en el mapa (alta o edición)
  const [mapPickerTarget, setMapPickerTarget] = useState<"create" | "edit" | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false); // cajón lateral en móvil

  useEffect(() => {
    fetchKnownPlaces().then(setKnownPlaces).catch(() => {});
  }, []);

  // De dónde salieron las coordenadas del alta y de la edición (se enseña bajo ellas).
  const [fuenteUbicacion, setFuenteUbicacion] = useState<{ alta: string | null; edicion: string | null }>(() => ({
    alta: altaMovilGuardada?.fuenteUbicacion ?? null, edicion: null,
  }));

  /*
   * Alta móvil (C2) y captura WhatsApp encima (C3b). Solo con
   * `VITE_ALTA_MOVIL_V2=1` y en pantalla de teléfono; si no, el alta es la de
   * siempre. El formulario sigue siendo lo que se envía: la captura propone.
   */
  const esMovil = useEsMovil();
  const modoMovil = ALTA_MOVIL_V2 && esMovil;
  const capturaAlta = useCapturaAlta(modoMovil, altaSegura.activa);
  const tecladoAbierto = useTecladoAbierto(modoMovil);
  const [masDatos, setMasDatos] = useState(false);
  const [aplicadosCaptura, setAplicadosCaptura] = useState<string[]>(() => altaMovilGuardada?.aplicados ?? []);
  const [puestosCaptura, setPuestosCaptura] = useState<Record<string, string>>(() => altaMovilGuardada?.puestos ?? {});
  const [seguimientoConfirmadoPara, setSeguimientoConfirmadoPara] = useState<string | null>(() => altaMovilGuardada?.seguimientoConfirmadoPara ?? null);
  const draftRef = useRef(draft);
  const aplicadosRef = useRef(aplicadosCaptura);
  const puestosRef = useRef(puestosCaptura);
  useEffect(() => {
    draftRef.current = draft;
    aplicadosRef.current = aplicadosCaptura;
    puestosRef.current = puestosCaptura;
  }, [draft, aplicadosCaptura, puestosCaptura]);

  // Se guarda en este dispositivo mientras se escribe (se recupera al reabrir Safari).
  const { guardar: guardarAltaMovil } = capturaAlta;
  useEffect(() => {
    if (!modoMovil) return;
    const t = window.setTimeout(() => guardarAltaMovil({
      form: draft, aplicados: aplicadosCaptura, puestos: puestosCaptura, fuenteUbicacion: fuenteUbicacion.alta, seguimientoConfirmadoPara,
    }), 400);
    return () => window.clearTimeout(t);
  }, [modoMovil, draft, aplicadosCaptura, puestosCaptura, fuenteUbicacion.alta, seguimientoConfirmadoPara, guardarAltaMovil]);

  // Lo que llega de la captura rellena lo vacío (nunca pisa lo escrito).
  const datosCaptura = capturaAlta.detalle?.borrador.estado === "abierto" ? capturaAlta.detalle.borrador.datos : null;
  const revisionCaptura = capturaAlta.detalle?.borrador.revision ?? null;
  const telefonosOperador = capturaAlta.telefonos.map((t) => t.telefono);
  const telefonosOperadorClave = telefonosOperador.join(",");
  useEffect(() => {
    if (!datosCaptura || revisionCaptura == null) return;
    const ya = new Set(aplicadosRef.current);
    const r = rellenoDesdeCaptura(draftRef.current, datosCaptura, telefonosOperadorClave ? telefonosOperadorClave.split(",") : [], ya, puestosRef.current);
    // Lo que el formulario no tiene (neumático, carga, ADR…) se añade a las observaciones, una vez.
    const lineas: string[] = [];
    for (const [campo, dato] of Object.entries(datosCaptura)) {
      if (ya.has(campo) || dato.estado === "discrepante") continue;
      const l = lineaObservacion(campo, dato.valor);
      if (l) { lineas.push(l); r.aplicados.push(campo); }
    }
    if (!r.aplicados.length) return;
    setDraft((prev) => ({
      ...prev,
      ...r.cambios,
      ...(lineas.length ? { notes: [prev.notes.trim(), ...lineas].filter(Boolean).join("\n") } : {}),
    }));
    setAplicadosCaptura((prev) => [...new Set([...prev, ...r.aplicados])]);
    setPuestosCaptura((prev) => ({ ...prev, ...r.puestos }));
    if (r.fuenteUbicacion) setFuenteUbicacion((f) => ({ ...f, alta: r.fuenteUbicacion }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo cuando cambia el borrador (revisión)
  }, [revisionCaptura, telefonosOperadorClave]);

  // El alta ya se creó (también si se recuperó tras perder la conexión): se olvida lo guardado.
  const borradorConvertido = capturaAlta.detalle?.borrador.estado === "convertido";
  const { terminado: terminarCaptura } = capturaAlta;
  useEffect(() => {
    if (borradorConvertido && JSON.stringify(draftRef.current) === JSON.stringify(INITIAL_DRAFT)) terminarCaptura();
  }, [borradorConvertido, terminarCaptura]);

  const distintosCaptura = datosCaptura
    ? rellenoDesdeCaptura(draft, datosCaptura, telefonosOperador, new Set(aplicadosCaptura), puestosCaptura).distintos
    : [];
  const bloqueosCaptura = datosCaptura ? bloqueantes(datosCaptura) : [];
  const confirmarSeguimiento = modoMovil && seguimientoPideConfirmacion(draft, new Set(aplicadosCaptura), seguimientoConfirmadoPara);
  /** Insignia del campo (recibido, IA, confirmado…) junto a su etiqueta, solo con captura. */
  const insignia = (campo: string) =>
    modoMovil && datosCaptura?.[campo] ? <span className="ml-1 align-middle"><InsigniaCampo campo={datosCaptura[campo]} /></span> : null;
  /** Orden de los bloques en el móvil (en escritorio, el de siempre). */
  const ORDEN = ["order-0", "order-1", "order-2", "order-3", "order-4", "order-5", "order-6", "order-7", "order-8", "order-9", "order-10", "order-11", "order-12"];
  const o = (n: number) => (modoMovil ? ORDEN[n] : "");
  const oculto = (n: number) => (modoMovil ? `${ORDEN[n]} ${masDatos ? "" : "hidden"}` : "");

  function applyKnownPlaceToDraft(placeId: string, edit: boolean) {
    const place = knownPlaces.find((p) => String(p.id) === placeId);
    if (!place) return;
    const patch = {
      address: place.direccion || place.nombre,
      latitude: place.lat != null ? String(place.lat) : "",
      longitude: place.lng != null ? String(place.lng) : "",
    };
    if (edit) setEditDraft((prev) => ({ ...prev, ...patch }));
    else setDraft((prev) => ({ ...prev, ...patch }));
    setFuenteUbicacion((f) => ({ ...f, [edit ? "edicion" : "alta"]: `lugar conocido «${place.nombre}»` }));
  }
  const [whatsappCaptureId, setWhatsappCaptureId] = useState<number | null>(null);

  // ── Pestañas panel derecho ──────────────────────────────────────────────────
  type PanelTab = "nueva" | "activas" | "cerradas" | "historial";
  const [panelTab, setPanelTab] = useState<PanelTab>(() => {
    // Permite abrir directamente en una pestaña con ?tab=nueva|activas|... (p.ej. desde el hub)
    if (typeof window !== "undefined") {
      const t = new URLSearchParams(window.location.search).get("tab");
      if (t === "nueva" || t === "activas" || t === "cerradas" || t === "historial") return t;
      // ?estado=en_camino abre directamente el listado filtrado por ese estado.
      if (new URLSearchParams(window.location.search).get("estado")) return "activas";
    }
    return "nueva";
  });

  // ── Filtro por estado ───────────────────────────────────────────────────────
  // Los cuadros de contadores hacen de pestañas: pulsar uno filtra el listado
  // por ese estado y volver a pulsarlo devuelve la vista completa (la que usa
  // la oficina para tener la foto de la jornada).
  const [estadoFiltro, setEstadoFiltro] = useState<RoadsideAssistanceStatus | null>(() => {
    if (typeof window === "undefined") return null;
    const e = new URLSearchParams(window.location.search).get("estado");
    return e && (ROADSIDE_ASSISTANCE_STATUS_FLOW as string[]).includes(e)
      ? (e as RoadsideAssistanceStatus)
      : null;
  });

  // El estado seleccionado viaja en la URL para poder compartirla y recargar
  // sin perderlo. Se usa replaceState para no llenar el historial del navegador.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (estadoFiltro && panelTab === "activas") params.set("estado", estadoFiltro);
    else params.delete("estado");
    const qs = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
  }, [estadoFiltro, panelTab]);

  // ── Buscador del listado ────────────────────────────────────────────────────
  // Un campo por criterio: matrícula, cliente y fecha. Separados se pueden
  // combinar —«las de Truck Service de la semana pasada»— y cada uno busca en
  // lo suyo, así que el nombre del cliente no se cuela como matrícula.
  const [buscMatricula, setBuscMatricula] = useState("");
  const [buscCliente, setBuscCliente] = useState("");
  const [buscOperario, setBuscOperario] = useState("");
  const [fechaDesde, setFechaDesde] = useState("");
  const [fechaHasta, setFechaHasta] = useState("");
  const criteriosBusqueda = {
    matricula: buscMatricula,
    cliente: buscCliente,
    operario: buscOperario,
    desde: fechaDesde,
    hasta: fechaHasta,
  };
  const buscando = hayCriterios(criteriosBusqueda);

  const limpiarBusqueda = () => {
    setBuscMatricula("");
    setBuscCliente("");
    setBuscOperario("");
    setFechaDesde("");
    setFechaHasta("");
  };

  const seleccionarEstado = (status: RoadsideAssistanceStatus) => {
    setEstadoFiltro((prev) => (prev === status ? null : status));
    setPanelTab("activas");
  };

  // ── Historial ───────────────────────────────────────────────────────────────
  type HistorialItem = { id: number; plate: string; customerName: string; customerPhone: string; assignedTechName: string | null; status: RoadsideAssistanceStatus; createdAtMs: number; finishedAtMs: number | null; cancelledAtMs: number | null; arrivedAtWorkshopMs: number | null; origen: "central" | "taller"; solicitanteEmpresa?: string | null; solicitanteNombre?: string | null; solicitanteTelefono?: string | null };
  const [historialItems, setHistorialItems] = useState<HistorialItem[]>([]);
  const [historialTotal, setHistorialTotal] = useState(0);
  const [historialPage, setHistorialPage] = useState(1);
  const [historialLoading, setHistorialLoading] = useState(false);
  const [historialQ, setHistorialQ] = useState("");
  const [historialStatus, setHistorialStatus] = useState("");
  const [historialTech, setHistorialTech] = useState("");
  const [historialQInput, setHistorialQInput] = useState("");

  useEffect(() => {
    if (!photosAssistance) return;
    setPhotosLoading(true);
    apiFetch(`${API_BASE}/api/roadside-assistances/${photosAssistance.id}/files`)
      .then((r) => r.json())
      .then((data) => setPhotos(Array.isArray(data) ? data : []))
      .catch(() => setPhotos([]))
      .finally(() => setPhotosLoading(false));
  }, [photosAssistance]);

  useEffect(() => {
    if (!mapAssistance) { setLivePos(null); return; }

    // Cargar coordenadas del taller si estamos en modo "vuelta al taller"
    if (mapAssistance.status === "en_camino_base" && !workshopCoords) {
      const token = localStorage.getItem("sea-admin-token") ?? "";
      apiFetch(`${API_BASE}/api/workshop-config`, { headers: { "x-admin-token": token } })
        .then((r) => r.json())
        .then((cfg) => {
          const lat = parseFloat(cfg.taller_lat);
          const lng = parseFloat(cfg.taller_lng);
          if (isFinite(lat) && isFinite(lng)) setWorkshopCoords({ lat, lng });
        })
        .catch(() => {});
    }

    const token = localStorage.getItem("sea-admin-token") ?? "";

    const refresh = () => {
      apiFetch(`${API_BASE}/api/roadside-assistances/${mapAssistance.id}`)
        .then((r) => r.json())
        .then((data) => {
          if (data?.assistance) setMapAssistance(data.assistance);
        })
        .catch(() => {});
    };

    // Posición en vivo (Webfleet) + velocidad + ETA
    const refreshLive = () => {
      apiFetch(`${API_BASE}/api/roadside-assistances/${mapAssistance.id}/live-position`, {
        headers: { "x-admin-token": token },
      })
        .then((r) => r.json())
        .then((d) => {
          if (d?.available) {
            setLivePos({
              lat: d.lat, lng: d.lng, speedKmh: d.speedKmh, moving: d.moving,
              etaMinutos: d.etaMinutos, etaKm: d.etaKm, destino: d.destino,
              fuente: d.fuente ?? null, antigua: d.antigua === true,
              posicionAtMs: d.posicionAtMs ?? null,
            });
          }
        })
        .catch(() => {});
    };
    refreshLive();

    // Refrescar cada 15s
    const interval = setInterval(() => { refresh(); refreshLive(); }, 15000);
    return () => clearInterval(interval);
  }, [mapAssistance?.id]);

  useEffect(() => {
    if (panelTab !== "historial") return;
    setHistorialLoading(true);
    const params = new URLSearchParams();
    if (historialQ) params.set("q", historialQ);
    if (historialStatus) params.set("status", historialStatus);
    if (historialTech) params.set("techName", historialTech);
    params.set("page", String(historialPage));
    const token = localStorage.getItem("sea-admin-token") ?? "";
    apiFetch(`${API_BASE}/api/roadside-assistances/historial?${params}`, {
      headers: { "x-admin-token": token },
    })
      .then((r) => r.json())
      .then((d) => {
        setHistorialItems(Array.isArray(d.items) ? d.items : []);
        setHistorialTotal(d.total ?? 0);
      })
      .catch(() => {})
      .finally(() => setHistorialLoading(false));
  }, [panelTab, historialQ, historialStatus, historialTech, historialPage]);

  function searchHistorial() {
    setHistorialQ(historialQInput);
    setHistorialPage(1);
  }

  /**
   * Qué esperaba y detrás de qué en el refresco anterior, para notar el cambio.
   *
   * No se compara con el servidor porque no hay nada que preguntar: la propia
   * lista dice quién espera, y el aviso es solo la diferencia entre dos listas.
   */
  // Un objeto y no un Map: `Map` aquí es el icono de lucide-react, que tapa al
  // de JavaScript. Las claves son ids de asistencia.
  const esperasPrevias = useRef<Record<number, number> | null>(null);

  /**
   * Las asistencias en el formato que entiende la regla de la cola. Se calcula
   * una vez porque lo usan el desplegable, el aviso y cada tarjeta.
   */
  const paraCola = useMemo<AsistenciaEnCola[]>(
    () =>
      assistances.map((item) => ({
        id: item.id,
        assignedTechName: item.assignedTechName ?? null,
        status: item.status,
        esperaTrasId: item.esperaTrasId ?? null,
      })),
    [assistances]
  );

  /**
   * Técnicos ofrecibles: aptos para carretera y no ocupados en el taller.
   *
   * Los que YA llevan una asistencia salen también, con lo que llevan al lado.
   * Antes se escondían, y esconderlos no quitaba la necesidad de darles la
   * siguiente: obligaba a esperar a que cerrasen para poder asignarla, o a
   * recordarlo de memoria. Ahora se asigna y queda en espera.
   */
  const roadsideCapableTechs = useMemo(() => {
    return techs
      .filter(
        (tech) => tech.roadsideCapable && !tecnicosOcupadosEnTaller?.has(tech.name)
      )
      .map((tech) => {
        const actual = enCursoDe(tech.name, paraCola);
        const cola = colaDe(tech.name, paraCola);
        return {
          ...tech,
          /** En qué está ahora, para decirlo en la propia opción. */
          enCursoId: actual?.id ?? null,
          /** Cuántas le esperan ya, si le esperan. */
          enColaTotal: cola.length,
        };
      });
  }, [techs, paraCola, tecnicosOcupadosEnTaller]);

  /*
   * Avisar cuando una que esperaba deja de esperar.
   *
   * La primera vuelta solo toma la foto: al abrir el panel, todo lo que no está
   * en espera «acaba de dejar de estarlo» y saldrían avisos de cosas que
   * pasaron ayer.
   */
  useEffect(() => {
    const ahora: Record<number, number> = {};
    for (const a of paraCola) {
      if (enEspera(a, paraCola) && a.esperaTrasId != null) ahora[a.id] = a.esperaTrasId;
    }
    const antes = esperasPrevias.current;
    esperasPrevias.current = ahora;
    if (!antes) return;

    const entradas: string[] = [];
    for (const [clave, tras] of Object.entries(antes)) {
      const id = Number(clave);
      if (ahora[id] != null) continue;
      // Si ya no está en la lista, se ha borrado o filtrado: no hay nada que
      // contar. Y si la de delante sigue abierta, la han adelantado o sacado a
      // mano desde este mismo panel, que ya se ve al pulsar el botón.
      const sigue = paraCola.find((a) => a.id === id);
      const bloqueaba = paraCola.find((a) => a.id === tras);
      if (!sigue || !bloqueaba || !estadoCerrado(bloqueaba.status)) continue;
      if (sigue.assignedTechName !== bloqueaba.assignedTechName) continue;
      entradas.push(`se ha cerrado la #${tras} · entra la #${id}`);
    }
    if (entradas.length) setAvisoCola(entradas.join(" · "));
  }, [paraCola]);

  /** Lo que pone cada opción del desplegable: «Anthoni · en la #145». */
  function etiquetaTecnico(tech: { name: string; enCursoId: number | null; enColaTotal: number }) {
    if (tech.enCursoId == null) return tech.name;
    const cola = tech.enColaTotal ? ` y ${tech.enColaTotal} en espera` : "";
    return `${tech.name} · en la #${tech.enCursoId}${cola}`;
  }

  /**
   * El aviso de que lo que se está guardando va a quedar en espera.
   *
   * Sale antes de guardar y no después: quien asigna tiene que poder cambiar de
   * operario ahí mismo si lo que quería era que saliese ya.
   */
  function avisoDeCola(tecnico: string, asistenciaId: number | null): string | null {
    if (!tecnico) return null;
    const entrada = comoEntraria(asistenciaId, tecnico, paraCola);
    if (entrada.directa !== false) return null;
    return `${tecnico} está en la #${entrada.trasId}. Esta asistencia quedará en espera y entrará sola cuando la cierre.`;
  }

  const editAssignableTechs = useMemo(() => {
    if (
      editDraft.assignedTechName &&
      !roadsideCapableTechs.some((tech) => tech.name === editDraft.assignedTechName)
    ) {
      // El operario que tiene asignado puede no ser apto para carretera o estar
      // en un trabajo de taller; se ofrece igual para no perderlo al editar.
      const current = techs.find((tech) => tech.name === editDraft.assignedTechName);
      return current
        ? [{ ...current, enCursoId: null, enColaTotal: 0 }, ...roadsideCapableTechs]
        : roadsideCapableTechs;
    }
    return roadsideCapableTechs;
  }, [roadsideCapableTechs, techs, editDraft.assignedTechName]);

  const activeAssistances = useMemo(
    () => assistances.filter((item) => !isClosed(item.status)),
    [assistances]
  );

  const closedAssistances = useMemo(
    () => assistances.filter((item) => isClosed(item.status)).slice(0, 8),
    [assistances]
  );

  const statusCounts = useMemo(() => {
    return ROADSIDE_ASSISTANCE_STATUS_FLOW.map((status) => ({
      status,
      count: assistances.filter((item) => item.status === status).length,
    }));
  }, [assistances]);

  // Listado del panel "Activas": todas las activas, o solo las del estado
  // seleccionado. Al filtrar se busca sobre TODAS las asistencias, no solo las
  // activas: "En taller ✓" es un estado cerrado y su contador debe cuadrar con
  // las filas que se ven al pulsarlo.
  const listaVisible = useMemo(
    () => {
      const porEstadoTodas = estadoFiltro
        ? assistances.filter((item) => item.status === estadoFiltro)
        : activeAssistances;
      // «Ver» del aviso del conductor: solo las que tienen datos por revisar.
      const porEstado = soloConductor
        ? porEstadoTodas.filter((item) => resumenConductor.get(item.id)?.estado === "respondida")
        : porEstadoTodas;
      // El buscador se aplica ENCIMA del estado, no en su lugar: se sigue
      // pudiendo mirar «En taller ✓» y buscar una matrícula dentro.
      return filtrarAsistencias(porEstado, {
        matricula: buscMatricula,
        cliente: buscCliente,
        operario: buscOperario,
        desde: fechaDesde,
        hasta: fechaHasta,
      });
    },
    [assistances, activeAssistances, estadoFiltro, buscMatricula, buscCliente, buscOperario, fechaDesde, fechaHasta, soloConductor, resumenConductor]
  );
  /** Asistencias activas con datos del conductor por revisar (el aviso de arriba). */
  const conductorPorRevisar = useMemo(
    () => (DRIVER_UI ? porRevisar(activeAssistances.map((a) => a.id), resumenConductor) : 0),
    [activeAssistances, resumenConductor]
  );
  // Las opciones del filtro de operario: los que aparecen en las asistencias.
  const operariosDelListado = useMemo(() => operariosDe(assistances), [assistances]);
  // Un estado cerrado se pinta con la tarjeta compacta de cerradas: no tiene
  // sentido ofrecer "siguiente estado" en una asistencia ya terminada.
  const filtroEsCerrado = estadoFiltro != null && isClosed(estadoFiltro);

  const activeVehicles = useMemo(
    () =>
      vehicles.filter((vehicle) => {
        if (!vehicle.active) return false;
        // Retenida por un trabajo de taller del área "movil": no disponible.
        if (furgonetasOcupadasEnTaller?.has(vehicle.name)) return false;
        // Solo furgonetas de la base de la sede actual (las sin base se muestran igual)
        if (!currentBase || !vehicle.base) return true;
        return vehicle.base.trim().toLowerCase() === currentBase.trim().toLowerCase();
      }),
    [vehicles, currentBase, furgonetasOcupadasEnTaller]
  );

  async function handleRedirect(assistance: RoadsideAssistance) {
    setLocalError("");
    setRedirectingId(assistance.id);
    try {
      const token = localStorage.getItem("sea-admin-token") ?? "";
      const res = await fetch(
        `${API_BASE}/api/roadside-assistances/${assistance.id}/redirect`,
        { method: "POST", headers: { "x-admin-token": token, "Content-Type": "application/json" } }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "No se pudo redirigir");

      // Pre-rellenar el formulario de nueva asistencia con operario + furgoneta
      setDraft({
        ...INITIAL_DRAFT,
        assignedTechName: data.prefill?.assignedTechName ?? "",
        assignedVehicleName: data.prefill?.assignedVehicleName ?? "",
        webfleetVehicleId: data.prefill?.webfleetVehicleId ?? "",
        redirectedFromId: assistance.id,
      });
      onRefresh();
      // Llevar a la pantalla de nueva asistencia
      setPanelTab("nueva");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Error redirigiendo");
    } finally {
      setRedirectingId(null);
    }
  }

  /**
   * Alta recuperada tras perder la respuesta, en modo legado (sin outbox): el
   * WhatsApp de seguimiento lo manda el panel, y no llegó a mandarlo. Solo se
   * manda si el servidor lo reserva para esta clave (una vez por alta).
   */
  async function terminarAltaRecuperada(
    asistencia: { id: number; customerPhone?: unknown; avisoSeguimiento?: unknown },
    alta: { clave: string; draft: RoadsideAssistanceDraft },
  ): Promise<string> {
    if (!alta.draft.sendTrackingWhatsapp || !asistencia.customerPhone || asistencia.avisoSeguimiento) return "";
    if (!(await altaSegura.reclamarSeguimiento(alta.clave))) return "";
    try {
      await onSendTrackingWhatsapp(asistencia as unknown as RoadsideAssistance);
      return " Se ha enviado el WhatsApp de seguimiento.";
    } catch (e) {
      // Sin reintento automático: el permiso ya se usó y un reenvío a ciegas podría duplicarlo.
      return e instanceof ErrorEnvioSeguimiento && e.incierto
        ? " No sabemos si el WhatsApp de seguimiento ha salido: mira su estado en la ficha antes de reenviarlo."
        : " No se pudo enviar el WhatsApp de seguimiento: envíalo desde la ficha.";
    }
  }

  async function handleCreate(confirmarClaveNueva = false) {
    if (enviandoAltaRef.current) return;
    setLocalError("");

    const hasCustomer =
      draft.customerName.trim() || draft.customerPhone.trim();

    if (!hasCustomer) {
      setLocalError("Indica el nombre del cliente o teléfono.");
      return;
    }

    if (modoMovil && bloqueosCaptura.length) {
      setLocalError(`Revisa ${bloqueosCaptura.map((k) => ETIQUETAS_CAPTURA[k] ?? k).join(", ")} antes de crear la asistencia.`);
      return;
    }
    if (confirmarSeguimiento) {
      setLocalError("Confirma a qué teléfono va el seguimiento por WhatsApp (lo ha sacado la captura) o desmárcalo.");
      return;
    }

    enviandoAltaRef.current = true;
    setSaving(true);
    setAvisoAlta(null);

    // Con captura (C3b): el alta va con la clave del borrador y lo vincula en la
    // MISMA transacción (mensajes, fotos y notas pasan a la asistencia).
    let conCaptura: { borradorId: string; claveAlta: string } | null = null;

    try {
      if (modoMovil && capturaAlta.disponible && capturaAlta.borradorId && altaSegura.activa) {
        conCaptura = await capturaAlta.prepararAlta();
      }
      let creada: RoadsideAssistance | void;
      if (altaSegura.activa) {
        const paraEnviar = conCaptura ? ({ ...draft, borradorCapturaId: conCaptura.borradorId } as RoadsideAssistanceDraft) : draft;
        const r = await altaSegura.crear(
          paraEnviar,
          (d, clave) => onCreate(d, { claveIdempotencia: clave }),
          { confirmarClaveNueva, clave: conCaptura?.claveAlta }
        );
        if (r.tipo === "creada") {
          creada = r.asistencia as unknown as RoadsideAssistance;
          if (r.recuperada) {
            onRefresh();
            const extra = await terminarAltaRecuperada(r.asistencia, { clave: r.clave, draft: r.draft });
            setAvisoAlta({ texto: `La asistencia #${r.asistencia?.id} se había creado aunque no llegó la respuesta: se ha recuperado sin duplicarla.${extra}` });
          }
        } else {
          // Incierta, en conflicto o rechazada: los datos se quedan en el formulario.
          // Rechazada (no se creó nada): el borrador vuelve a poder editarse. Incierta:
          // se queda «enviando» hasta saber si se creó; nunca se da por no creada.
          if (r.tipo === "rechazada" && conCaptura) void capturaAlta.volverAEditar();
          if (r.tipo === "conflicto") onRefresh();
          if (r.tipo === "rechazada" || r.tipo === "conflicto") setLocalError(r.mensaje);
          else setAvisoAlta({ texto: r.mensaje, confirmarClaveNueva: r.tipo === "clave_caducada" });
          return;
        }
      } else {
        creada = await onCreate(draft);
      }
      // Si falla solo la subcontratación, la asistencia ya está creada: se avisa
      // pero no se pierde el alta ni se reintenta a ciegas.
      if (creada && subcontrata.proveedorId) {
        try {
          await guardarSubcontrata(creada.id, subcontrata);
        } catch (subError) {
          setLocalError(
            `Asistencia #${creada.id} creada, pero no se pudo guardar la subcontratación: ${
              subError instanceof Error ? subError.message : "error desconocido"
            }. Asígnala editando la asistencia.`
          );
        }
      }
      // El seguimiento por WhatsApp falló después de tener permiso para enviarlo:
      // no se reintenta solo (podría duplicarse); se dice claro qué hacer.
      const fallo = creada ? (creada as { seguimientoFallido?: string }).seguimientoFallido : undefined;
      if (creada && fallo) {
        setAvisoCola(
          fallo === "incierto"
            ? `Asistencia #${creada.id} creada. No sabemos si el WhatsApp de seguimiento ha salido: mira su estado en la ficha antes de reenviarlo.`
            : `Asistencia #${creada.id} creada, pero el WhatsApp de seguimiento NO se ha enviado: envíalo desde la ficha («Enviar WhatsApp»).`
        );
      }
      setDraft(INITIAL_DRAFT);
      setSubcontrata(SUBCONTRATA_VACIA);
      if (modoMovil) {
        capturaAlta.terminado();
        setAplicadosCaptura([]);
        setPuestosCaptura({});
        setSeguimientoConfirmadoPara(null);
        setFuenteUbicacion((f) => ({ ...f, alta: null }));
      }
      setPanelTab("activas");
    } catch (createError) {
      setLocalError(
        createError instanceof Error
          ? createError.message
          : "No se pudo crear la asistencia."
      );
    } finally {
      enviandoAltaRef.current = false;
      setSaving(false);
    }
  }

  function applyVehicleToDraft(vehicleName: string) {
    const vehicle = activeVehicles.find((item) => item.name === vehicleName);

    setDraft((prev) => ({
      ...prev,
      assignedVehicleName: vehicleName,
      webfleetVehicleId: vehicle?.webfleetVehicleId ?? prev.webfleetVehicleId,
    }));
  }

  function applyVehicleToEditDraft(vehicleName: string) {
    const vehicle = activeVehicles.find((item) => item.name === vehicleName);

    setEditDraft((prev) => ({
      ...prev,
      assignedVehicleName: vehicleName,
      webfleetVehicleId: vehicle?.webfleetVehicleId || prev.webfleetVehicleId,
    }));
  }

  async function handleStatusChange(
    assistance: RoadsideAssistance,
    status: RoadsideAssistanceStatus
  ) {
    setChangingId(assistance.id);

    try {
      await onStatusChange(assistance, status);
    } finally {
      setChangingId(null);
    }
  }

  /*
   * Pasa por «finalizada» si aún no lo estaba, y luego a «llegada_taller»: los
   * dos con el mismo cambio de estado de siempre, para que se ejecuten el
   * informe, el expediente y la liberación del operario como si lo hubiera
   * hecho la APK o el GPS.
   */
  async function handleForzarLlegadaTaller(assistance: RoadsideAssistance) {
    const sinFinalizar =
      assistance.status === "en_punto" || assistance.status === "inicio_reparacion";
    const quien = assistance.plate || assistance.customerName || `#${assistance.id}`;
    const pregunta = sinFinalizar
      ? `¿Finalizar ${quien} y darla por llegada al taller?`
      : `¿Dar ${quien} por llegada al taller sin esperar al GPS?`;
    if (!window.confirm(pregunta)) return;

    setChangingId(assistance.id);
    try {
      if (sinFinalizar) await onStatusChange(assistance, "finalizada");
      await onStatusChange(assistance, "llegada_taller");
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : "No se pudo forzar la llegada al taller."
      );
    } finally {
      setChangingId(null);
    }
  }

  async function handleEnCamino(assistance: RoadsideAssistance) {
    if (!assistance.webfleetVehicleId) {
      setLocalError(
        "Asigna una furgoneta Webfleet antes de marcar como En camino."
      );
      return;
    }

    setChangingId(assistance.id);

    try {
      await onEnCamino(assistance);
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : "Error al calcular ETA."
      );
    } finally {
      setChangingId(null);
    }
  }

  function openEditor(assistance: RoadsideAssistance) {
    setEditingAssistance(assistance);
    setEditDraft(buildEditDraft(assistance));
    setEditSubcontrata({
      proveedorId: assistance.proveedorId ?? null,
      proveedorTallerId: assistance.proveedorTallerId ?? null,
      proveedorContactoId: assistance.proveedorContactoId ?? null,
      clienteFacturacionId: assistance.clienteFacturacionId ?? null,
    });
    setEditError("");
  }

  function closeEditor() {
    setEditingAssistance(null);
    setEditDraft(INITIAL_EDIT_DRAFT);
    setEditSubcontrata(SUBCONTRATA_VACIA);
    setEditError("");
  }

  async function handleUpdate() {
    if (!editingAssistance) return;

    setEditError("");

    const hasCustomer =
      editDraft.customerName.trim() || editDraft.customerPhone.trim();
    if (!hasCustomer) {
      setEditError("Indica cliente o telefono.");
      return;
    }

    setSavingEdit(true);

    try {
      await onUpdate(editingAssistance, editDraft);
      await guardarSubcontrata(editingAssistance.id, editSubcontrata);
      onRefresh();
      closeEditor();
    } catch (updateError) {
      setEditError(
        updateError instanceof Error
          ? updateError.message
          : "No se pudo guardar la asistencia."
      );
    } finally {
      setSavingEdit(false);
    }
  }

  async function copyTrackingLink(assistance: RoadsideAssistance) {
    const url = getTrackingUrl(assistance);

    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(assistance.id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      setLocalError("No se pudo copiar el enlace.");
    }
  }

  /// Copia las coordenadas tal cual se ven: «41.154234, 1.106789».
  ///
  /// Ese formato es el que entienden Google Maps, Waze y el teclado de un
  /// WhatsApp, que es donde acaban de verdad: la central se las dicta o se las
  /// pega al operario cuando la direccion no basta para encontrar el camion.
  const [marcandoId, setMarcandoId] = useState<number | null>(null);
  /** Qué asistencia se está moviendo de cola, para no dejar pulsar dos veces. */
  const [movimientoColaId, setMovimientoColaId] = useState<number | null>(null);
  const [copiedAutorizacionId, setCopiedAutorizacionId] = useState<number | null>(null);

  /**
   * Copia la autorización. El taller la va a escribir a mano en su albarán y
   * en su factura, así que dictarla por teléfono o pegarla en un correo es
   * exactamente lo que se hace con ella.
   */
  async function copyAutorizacion(assistance: RoadsideAssistance) {
    const texto = assistance.autorizacionTaller;
    if (!texto) return;
    try {
      await navigator.clipboard.writeText(texto);
      setCopiedAutorizacionId(assistance.id);
      window.setTimeout(() => setCopiedAutorizacionId(null), 1800);
    } catch {
      setLocalError("No se pudo copiar la autorización.");
    }
  }

  /**
   * Marca o quita «sin seguimiento».
   *
   * Cuando el servicio lo hace un taller de la red no hay operario nuestro con
   * la APK: nadie manda los ocho estados y la asistencia se queda en
   * «Asignada» para siempre. Esto no la mueve de estado —la marca es
   * ortogonal— sino que dice que nadie lo va a hacer, y habilita cerrarla a
   * mano desde aquí.
   */
  async function toggleSinSeguimiento(
    assistance: RoadsideAssistance,
    activar: boolean
  ) {
    setMarcandoId(assistance.id);
    setLocalError("");
    try {
      const res = await fetch(
        `${API_BASE}/api/roadside-assistances/${assistance.id}/sin-seguimiento`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${localStorage.getItem("sea-admin-token") ?? ""}`,
          },
          body: JSON.stringify({ activar }),
        }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "No se pudo cambiar el seguimiento.");
      onRefresh();
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "No se pudo cambiar el seguimiento.");
    } finally {
      setMarcandoId(null);
    }
  }

  /**
   * Adelantar la que espera, o sacarla de la cola.
   *
   * Las dos las decide quien está mirando el panel: si la que espera resulta
   * más urgente, o si el operario se alarga y hay que dársela a otro.
   */
  async function cambiarCola(
    assistance: RoadsideAssistance,
    accion: "adelantar" | "quitar"
  ) {
    setMovimientoColaId(assistance.id);
    setLocalError("");
    try {
      const res = await fetch(
        `${API_BASE}/api/roadside-assistances/${assistance.id}/cola`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${localStorage.getItem("sea-admin-token") ?? ""}`,
          },
          body: JSON.stringify({ accion }),
        }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "No se pudo cambiar la cola.");
      onRefresh();
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "No se pudo cambiar la cola.");
    } finally {
      setMovimientoColaId(null);
    }
  }

  async function copyCoords(assistance: RoadsideAssistance) {
    const texto = formatCoords(assistance);
    if (!texto) return;

    try {
      await navigator.clipboard.writeText(texto);
      setCopiedCoordsId(assistance.id);
      window.setTimeout(() => setCopiedCoordsId(null), 1800);
    } catch {
      setLocalError("No se pudieron copiar las coordenadas.");
    }
  }

  async function handleSendTrackingWhatsapp(assistance: RoadsideAssistance) {
    setLocalError("");
    setSendingWhatsappId(assistance.id);

    try {
      await onSendTrackingWhatsapp(assistance);
    } catch (sendError) {
      setLocalError(
        sendError instanceof Error
          ? sendError.message
          : "No se pudo enviar el WhatsApp."
      );
    } finally {
      setSendingWhatsappId(null);
    }
  }

  async function handleGeocodeCreate() {
    if (!draft.googleMapsUrl.trim() && !draft.address.trim()) {
      setGeocodeCreateError("Indica una dirección o un enlace de Google Maps primero.");
      return;
    }
    setGeocodingCreate(true);
    setGeocodeCreateError("");
    try {
      // El mismo lector que la ubicación pegada: un enlace corto ya no se busca como dirección.
      const result = await geocodificarAlta(draft.googleMapsUrl, draft.address);
      if (
        pisaCoordenadas(draft.latitude, draft.longitude, result) &&
        !window.confirm(`Ya hay unas coordenadas distintas. ¿Cambiarlas por las de ${NOMBRE_FUENTE[result.fuente]}?`)
      ) {
        return;
      }
      setDraft((prev) => ({
        ...prev,
        latitude: String(result.lat),
        longitude: String(result.lng),
      }));
      setFuenteUbicacion((f) => ({ ...f, alta: NOMBRE_FUENTE[result.fuente] }));
    } catch (geoError) {
      setGeocodeCreateError(
        geoError instanceof Error ? geoError.message : "Error geocodificando"
      );
    } finally {
      setGeocodingCreate(false);
    }
  }

  async function handleGeocodeEdit() {
    if (!editDraft.googleMapsUrl.trim() && !editDraft.address.trim()) {
      setGeocodeEditError("Indica una dirección o un enlace de Google Maps primero.");
      return;
    }
    setGeocodingEdit(true);
    setGeocodeEditError("");
    try {
      // El mismo lector que la ubicación pegada: un enlace corto ya no se busca como dirección.
      const result = await geocodificarAlta(editDraft.googleMapsUrl, editDraft.address);
      if (
        pisaCoordenadas(editDraft.latitude, editDraft.longitude, result) &&
        !window.confirm(`Ya hay unas coordenadas distintas. ¿Cambiarlas por las de ${NOMBRE_FUENTE[result.fuente]}?`)
      ) {
        return;
      }
      setEditDraft((prev) => ({
        ...prev,
        latitude: String(result.lat),
        longitude: String(result.lng),
      }));
      setFuenteUbicacion((f) => ({ ...f, edicion: NOMBRE_FUENTE[result.fuente] }));
    } catch (geoError) {
      setGeocodeEditError(
        geoError instanceof Error ? geoError.message : "Error geocodificando"
      );
    } finally {
      setGeocodingEdit(false);
    }
  }

  function openReportModal(assistance: RoadsideAssistance) {
    setReportAssistance(assistance);
    setReportChannels({ whatsapp: !!assistance.customerPhone, email: false });
    setReportEmail("");
    setReportFeedback("");
  }

  async function handleSendReport() {
    if (!reportAssistance) return;
    const channels = Object.entries(reportChannels)
      .filter(([, enabled]) => enabled)
      .map(([key]) => key);

    if (channels.length === 0) {
      setReportFeedback("Selecciona al menos un canal de envío.");
      return;
    }
    if (reportChannels.email && !reportEmail.trim()) {
      setReportFeedback("Indica un email de destino.");
      return;
    }

    setSendingReport(true);
    setReportFeedback("");
    try {
      const res = await fetch(
        `${API_BASE}/api/roadside-assistances/${reportAssistance.id}/send-report`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ channels, email: reportEmail.trim() }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Error enviando informe");

      const parts: string[] = [];
      if (data.result?.whatsapp) parts.push(`WhatsApp: ${data.result.whatsapp}`);
      if (data.result?.email) parts.push(`Email: ${data.result.email}`);
      setReportFeedback(parts.join(" · ") || "Informe enviado");
    } catch (sendError) {
      setReportFeedback(
        sendError instanceof Error ? sendError.message : "Error enviando informe"
      );
    } finally {
      setSendingReport(false);
    }
  }

  const tabTitle =
    panelTab === "nueva"
      ? "Nueva asistencia"
      : panelTab === "activas"
      ? "Asistencias activas"
      : panelTab === "cerradas"
      ? "Últimas cerradas"
      : "Historial";

  return (
    <div className="flex min-h-screen bg-slate-900 text-slate-100">
      {/* Backdrop del cajón en móvil */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/50 md:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      {/* ── Barra lateral ── (cajón deslizante en móvil, fija en escritorio) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 transform flex-col border-r border-slate-800 bg-slate-950 transition-transform duration-200 md:static md:z-auto md:w-52 md:flex-shrink-0 md:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center justify-end p-2 md:hidden">
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <nav
          onClick={() => setSidebarOpen(false)}
          className="flex flex-1 flex-col gap-1 overflow-y-auto p-2 pt-1 text-sm md:pt-3"
        >
          {([
            ["nueva", "Nueva asistencia", Plus, null],
            ["activas", "Activas", Clock3, activeAssistances.length],
            ["cerradas", "Últimas cerradas", CheckCircle2, null],
            ["historial", "Historial", FileText, null],
          ] as const).map(([tab, label, Icon, badge]) => (
            <button
              key={tab}
              type="button"
              onClick={() => {
                setPanelTab(tab as PanelTab);
                // Entrar por "Activas" desde el menú significa "todas": se
                // quita el filtro de estado que hubiera puesto.
                if (tab === "activas") setEstadoFiltro(null);
              }}
              className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-left font-medium transition-colors ${
                panelTab === tab
                  ? "bg-orange-600 text-white"
                  : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="flex-1 truncate">{label}</span>
              {badge != null && badge > 0 && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                    panelTab === tab ? "bg-orange-800 text-white" : "bg-orange-600 text-white"
                  }`}
                >
                  {badge}
                </span>
              )}
            </button>
          ))}

          <MenuOtf />

          <div className="my-2 border-t border-slate-800" />
          <div className="px-3 pb-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">
            Herramientas
          </div>
          <a
            href="/flota"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-slate-300 hover:bg-slate-800"
          >
            <Map className="h-4 w-4 shrink-0" /> Mapa flota
          </a>
          <a
            href="/asistencias/central"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-slate-300 hover:bg-slate-800"
          >
            <Wifi className="h-4 w-4 shrink-0" /> Central
          </a>
          <a
            href="/asistencias/talleres"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-slate-300 hover:bg-slate-800"
          >
            <Store className="h-4 w-4 shrink-0" /> Talleres
          </a>
          {/* Encuestas y calidad: estaban solo en el menú de las otras
              pantallas de Assist, y desde aquí no había forma de llegar. */}
          <a
            href="/asistencias/bandeja"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-slate-300 hover:bg-slate-800"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" /> Bandeja
          </a>
          {/* F2-5: solo con la llave de validación y para validadores de neumáticos. */}
          <EnlaceRuedasValidar className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-slate-300 hover:bg-slate-800" />
          <a
            href="/asistencias/calidad"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-slate-300 hover:bg-slate-800"
          >
            <Star className="h-4 w-4 shrink-0" /> Calidad
          </a>
          <a
            href="/asistencias/satisfaccion"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-slate-300 hover:bg-slate-800"
          >
            <Gauge className="h-4 w-4 shrink-0" /> Satisfacción (encuestas)
          </a>
          <a
            href="/asistencias/proveedores"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-slate-300 hover:bg-slate-800"
          >
            <Building2 className="h-4 w-4 shrink-0" /> Proveedores
          </a>
          <a
            href="/asistencias/clientes"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-slate-300 hover:bg-slate-800"
          >
            <Contact className="h-4 w-4 shrink-0" /> Clientes
          </a>
          <a
            href="/asistencias/estadisticas"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-slate-300 hover:bg-slate-800"
          >
            <BarChart3 className="h-4 w-4 shrink-0" /> Estadísticas
          </a>
          <a
            href="/asistencias/lugares"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-slate-300 hover:bg-slate-800"
          >
            <MapPin className="h-4 w-4 shrink-0" /> Lugares
          </a>
          <a
            href="/vehiculo"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-slate-300 hover:bg-slate-800"
          >
            <List className="h-4 w-4 shrink-0" /> Historial vehículo
          </a>
          <a
            href="/dashboard"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-slate-300 hover:bg-slate-800"
          >
            <Home className="h-4 w-4 shrink-0" /> Panel
          </a>
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-left font-medium text-slate-300 hover:bg-slate-800"
            >
              <Settings className="h-4 w-4 shrink-0" /> Configuración
            </button>
          )}
        </nav>
        <div className="border-t border-slate-800 px-4 py-2 text-[10px] text-slate-500">
          Mobilink Assist
        </div>
      </aside>

      {/* ── Columna principal ── */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className={`sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/95 px-4 backdrop-blur ${modoMovil ? "py-1.5" : "py-2.5"}`}>
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-200 hover:bg-slate-700 md:hidden"
              aria-label="Abrir menú"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center justify-center px-1">
              <img src="/logo_horizontal.png" alt="Mobilink Assist" className={modoMovil ? "h-7" : "h-9 md:h-12"} />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold md:text-base">{tabTitle}</h1>
              <div className="text-xs text-slate-400">{activeAssistances.length} activas</div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              <RefreshCw className="h-4 w-4" /> <span className="hidden sm:inline">Actualizar</span>
            </button>
            <button
              type="button"
              onClick={() => navigate("/inicio")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              <Home className="h-4 w-4" /> <span className="hidden sm:inline">Inicio</span>
            </button>
          </div>
        </header>

        <main className={`flex-1 space-y-4 overflow-auto ${modoMovil ? "p-3" : "p-4"}`}>
          {/* Los cuadros SON las pestañas de estado: en móvil no caben ocho
              pestañas de texto, así que no se duplica la navegación. */}
          <section role="tablist" aria-label="Filtrar por estado" className={`grid grid-cols-4 gap-2 sm:grid-cols-8 ${modoMovil && panelTab === "nueva" ? "hidden" : ""}`}>
            {statusCounts.map(({ status, count }) => {
              const activo = estadoFiltro === status && panelTab === "activas";
              return (
                <button
                  key={status}
                  type="button"
                  role="tab"
                  aria-selected={activo}
                  title={`Ver solo «${ROADSIDE_ASSISTANCE_STATUS_LABELS[status]}»`}
                  onClick={() => seleccionarEstado(status)}
                  className={`rounded-lg border px-2 py-1.5 text-left transition ${STATUS_BADGES[status]} ${
                    activo
                      ? "ring-2 ring-white/80 brightness-125"
                      : "opacity-90 hover:opacity-100 hover:brightness-110"
                  }`}
                >
                  <div className="text-[9px] font-bold uppercase leading-tight">
                    {ROADSIDE_ASSISTANCE_STATUS_LABELS[status]}
                  </div>
                  <div className="text-lg font-black leading-none">{count}</div>
                </button>
              );
            })}
          </section>

          {/* Buscador del listado.
             *
             * Con 85 asistencias en un estado, encontrar una era bajar con la
             * rueda del ratón. Los cuadros de arriba responden «¿qué hay hoy en
             * cada estado?»; esto responde «¿qué le hicimos al 3719LKK?». */}
          {panelTab === "activas" && (
            <div className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2">
              <div className="min-w-[150px] flex-1">
                <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">
                  Matrícula
                </label>
                <input
                  value={buscMatricula}
                  onChange={(e) => setBuscMatricula(e.target.value)}
                  placeholder="3719LKK · R7657BDM"
                  className="w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-orange-500"
                />
              </div>
              <div className="min-w-[170px] flex-1">
                <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">
                  Cliente
                </label>
                <input
                  value={buscCliente}
                  onChange={(e) => setBuscCliente(e.target.value)}
                  placeholder="Autocares Plana"
                  className="w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-orange-500"
                />
              </div>
              <div className="min-w-[150px]">
                <label htmlFor="filtro-operario" className="mb-1 block text-[11px] font-bold uppercase text-slate-500">
                  Operario
                </label>
                <select
                  id="filtro-operario"
                  value={buscOperario}
                  onChange={(e) => setBuscOperario(e.target.value)}
                  className="w-full rounded-lg border border-slate-600 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-orange-500"
                >
                  <option value="">Todos</option>
                  {operariosDelListado.map((nombre) => <option key={nombre} value={nombre}>{nombre}</option>)}
                  <option value={SIN_OPERARIO}>Sin asignar</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">
                  Desde
                </label>
                <input
                  type="date"
                  value={fechaDesde}
                  onChange={(e) => setFechaDesde(e.target.value)}
                  className="rounded-lg border border-slate-600 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-orange-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">
                  Hasta
                </label>
                <input
                  type="date"
                  value={fechaHasta}
                  onChange={(e) => setFechaHasta(e.target.value)}
                  className="rounded-lg border border-slate-600 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-orange-500"
                />
              </div>
              {buscando && (
                <button
                  type="button"
                  onClick={limpiarBusqueda}
                  className="rounded-lg border border-slate-600 px-2.5 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-700"
                >
                  Limpiar
                </button>
              )}
            </div>
          )}

          {(estadoFiltro || buscando) && panelTab === "activas" && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2">
              <span className="truncate text-xs font-bold text-slate-300">
                {estadoFiltro
                  ? `Mostrando solo «${ROADSIDE_ASSISTANCE_STATUS_LABELS[estadoFiltro]}»`
                  : "Resultados de la búsqueda"}
                {buscando ? " · filtrado" : ""} · {listaVisible.length}
              </span>
              <button
                type="button"
                onClick={() => { setEstadoFiltro(null); limpiarBusqueda(); }}
                className="shrink-0 rounded-lg border border-slate-600 px-2.5 py-1 text-xs font-bold text-slate-200 hover:bg-slate-700"
              >
                Ver todas
              </button>
            </div>
          )}

          {/* Mobilink Driver: cuántas activas tienen datos del conductor por revisar. */}
          {DRIVER_UI && panelTab === "activas" && (conductorPorRevisar > 0 || soloConductor) && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/60 bg-amber-500/15 px-3 py-2">
              <span className="text-sm font-semibold text-amber-100">
                {soloConductor
                  ? <>📲 Mostrando solo las que tienen datos del conductor por revisar · {listaVisible.length}</>
                  : <>📲 <b>{conductorPorRevisar}</b> {conductorPorRevisar === 1 ? "asistencia" : "asistencias"} con datos del conductor por revisar</>}
              </span>
              <button
                type="button"
                onClick={() => setSoloConductor((v) => !v)}
                className="shrink-0 rounded-lg border border-amber-400/60 px-2.5 py-1 text-xs font-black text-amber-200 hover:bg-amber-500/20"
              >
                {soloConductor ? "Ver todas" : "Ver"}
              </button>
            </div>
          )}

          {avisoAlta && panelTab !== "nueva" && (
            <div className="flex items-start justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-sm font-semibold text-amber-200">
              <span>{avisoAlta.texto}</span>
              <button
                type="button"
                onClick={() => setAvisoAlta(null)}
                className="shrink-0 rounded-lg border border-slate-600 px-2.5 py-1 text-xs font-bold text-slate-200 hover:bg-slate-700"
              >
                Entendido
              </button>
            </div>
          )}

          {avisoCola && panelTab !== "nueva" && (
            <div className="flex items-start justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-sm font-semibold text-amber-200">
              <span>{avisoCola}</span>
              <button
                type="button"
                onClick={() => setAvisoCola("")}
                className="shrink-0 rounded p-0.5 text-amber-200 hover:bg-amber-500/20"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {/* Errores de acciones sobre las tarjetas (En camino, etc.): visibles
              en cualquier pestaña, no solo dentro del formulario de alta. */}
          {localError && panelTab !== "nueva" && (
            <div className="flex items-start justify-between gap-3 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2 text-sm font-semibold text-red-300">
              <span>{localError}</span>
              <button
                type="button"
                onClick={() => setLocalError("")}
                className="shrink-0 rounded p-0.5 text-red-300 hover:bg-red-500/20"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

        <div className="space-y-5">
          {panelTab === "nueva" && (
          <div className="mx-auto w-full max-w-3xl">
          <section className={`rounded-xl border border-slate-700 bg-slate-800 shadow-sm ${modoMovil ? `alta-movil p-3 ${tecladoAbierto ? "" : "pb-28"}` : "p-4"}`} data-testid="formulario-alta">
            <div className={modoMovil ? "hidden" : "mb-4 flex items-center justify-between"}>
              <h2 className="text-sm font-bold uppercase tracking-wide text-slate-300">
                Nueva asistencia
              </h2>
              <button
                type="button"
                onClick={() => setShowNewBackoffice(true)}
                className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-bold ${
                  draft.backoffice
                    ? "border-indigo-500/50 bg-indigo-500/25 text-indigo-200 hover:bg-indigo-500/35"
                    : "border-indigo-500/40 bg-indigo-500/15 text-indigo-300 hover:bg-indigo-500/25"
                }`}
              >
                <Briefcase className="h-4 w-4" />
                {draft.backoffice ? "Back Office ✓" : "Back Office"}
              </button>
            </div>

            {draft.redirectedFromId && (
              <div className="mb-4 rounded-lg border border-orange-500/40 bg-orange-500/15 px-3 py-2 text-xs font-bold text-orange-300">
                ↪ Redirección de la asistencia #{draft.redirectedFromId}. Operario y furgoneta ya asignados.
              </div>
            )}

            <div className={modoMovil ? "flex flex-col gap-3" : "space-y-3"}>
              {modoMovil && capturaAlta.disponible && (
                <div className={o(0)}><BloqueCaptura c={capturaAlta} /></div>
              )}
              {modoMovil && capturaAlta.disponible && (
                <div className={o(1)}><ResultadoIA c={capturaAlta} distintos={distintosCaptura} /></div>
              )}
              {modoMovil && (
                <button
                  type="button"
                  onClick={() => setMasDatos((x) => !x)}
                  className={`${o(7)} flex min-h-11 items-center justify-between rounded-lg border border-slate-700 bg-slate-900/60 px-3 text-sm font-bold text-slate-200`}
                  aria-expanded={masDatos}
                  data-testid="mas-datos"
                >
                  <span>Más datos: subcontratación, observaciones{draft.backoffice ? ", Back Office ✓" : ""}</span>
                  <span className="text-slate-400">{masDatos ? "Ocultar" : "Ver"}</span>
                </button>
              )}
              {modoMovil && (
                <button
                  type="button"
                  onClick={() => setShowNewBackoffice(true)}
                  className={`${oculto(8)} inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 text-sm font-bold text-indigo-300`}
                >
                  <Briefcase className="h-4 w-4" />
                  {draft.backoffice ? "Back Office ✓" : "Back Office"}
                </button>
              )}
              {/* ── Quién SOLICITA la asistencia ── */}
              <div className={`${o(2)} text-[11px] font-black uppercase tracking-wide text-slate-500`}>
                Solicitante de la asistencia
              </div>
              <div className={`${o(2)} grid gap-3 md:grid-cols-2`}>
                <div className="block">
                  <BuscadorCliente
                    valor={draft.solicitanteEmpresa}
                    clienteId={draft.solicitanteClienteId}
                    erpCode={erpClienteSolicitante}
                    onTexto={(texto) =>
                      setDraft((prev) => ({
                        ...prev,
                        solicitanteEmpresa: texto,
                        // Escribir a mano suelta el enlace: si no, el texto
                        // diría una empresa y el id apuntaría a otra, que es
                        // peor que no tener enlace.
                        solicitanteClienteId: null,
                        solicitanteContactoId: null,
                      }))
                    }
                    onElegir={aplicarCliente}
                    onAlta={darDeAltaCliente}
                    onSoltar={() => {
                      setContactosCliente([]);
                      setErpClienteSolicitante(null);
                      setDraft((prev) => ({
                        ...prev,
                        solicitanteClienteId: null,
                        solicitanteContactoId: null,
                      }));
                    }}
                  />
                </div>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Persona que solicita{insignia("solicitanteNombre")}
                  </span>
                  {/* Con varios contactos en la ficha, un desplegable: Encatrans
                      tiene a Ricart y a quien llame el sábado. Con uno o
                      ninguno, el campo de siempre — un desplegable de un solo
                      elemento no es una elección, es un estorbo. */}
                  {contactosCliente.length > 1 ? (
                    <select
                      value={draft.solicitanteContactoId ?? ""}
                      onChange={(event) => {
                        const id = Number(event.target.value);
                        const c = contactosCliente.find((k) => k.id === id) ?? null;
                        setDraft((prev) => ({
                          ...prev,
                          solicitanteContactoId: c ? c.id : null,
                          solicitanteNombre: c ? nombreDe(c) : prev.solicitanteNombre,
                          solicitanteTelefono: c ? telefonoDe(c) || prev.solicitanteTelefono : prev.solicitanteTelefono,
                        }));
                      }}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                    >
                      {contactosCliente.map((c) => (
                        <option key={c.id} value={c.id}>
                          {nombreDe(c)}
                          {c.isPrimary ? " · principal" : ""}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={draft.solicitanteNombre}
                      onChange={(event) =>
                        setDraft((prev) => ({ ...prev, solicitanteNombre: event.target.value }))
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                    />
                  )}
                </label>
              </div>
              <div className={`${o(2)} grid gap-3 md:grid-cols-2`}>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Teléfono del solicitante{insignia("solicitanteTelefono")}
                  </span>
                  <input
                    value={draft.solicitanteTelefono} type="tel" inputMode="tel" autoComplete="off"
                    onChange={(event) =>
                      setDraft((prev) => ({ ...prev, solicitanteTelefono: event.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Autorización o cita{insignia("referencia")}
                  </span>
                  <input
                    value={draft.solicitanteAutorizacion}
                    onChange={(event) =>
                      setDraft((prev) => ({ ...prev, solicitanteAutorizacion: event.target.value }))
                    }
                    placeholder="Nº de autorización o de cita"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>
              </div>

              <label className={`${o(2)} flex items-center gap-3 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2`}>
                <input
                  type="checkbox"
                  onChange={(event) => {
                    // Al marcar, copia los datos del solicitante al servicio
                    if (event.target.checked) {
                      setDraft((prev) => ({
                        ...prev,
                        customerName: prev.solicitanteEmpresa || prev.customerName,
                        conductorNombre: prev.solicitanteNombre || prev.conductorNombre,
                        customerPhone: prev.solicitanteTelefono || prev.customerPhone,
                      }));
                    }
                  }}
                  className="accent-sky-500"
                />
                <span className="text-sm font-bold text-sky-300">
                  El servicio es para la misma empresa y persona (copiar datos)
                </span>
              </label>

              {/* ── A quién se REALIZA el servicio ── */}
              <div className={`${o(2)} pt-1 text-[11px] font-black uppercase tracking-wide text-slate-500`}>
                Servicio a realizar
              </div>
              <div className={`${o(2)} grid gap-3 md:grid-cols-2`}>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Cliente (empresa del servicio){insignia("customerName")}
                  </span>
                  <input
                    value={draft.customerName}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        customerName: event.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Telefono WhatsApp (conductor){insignia("conductorTelefono")}
                  </span>
                  <input
                    value={draft.customerPhone} type="tel" inputMode="tel" autoComplete="off"
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        customerPhone: event.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>
              </div>

              <label className={`${o(2)} block`}>
                <span className="mb-1 block text-xs font-semibold text-slate-400">
                  Conductor{" "}{insignia("conductorNombre")}
                  <span className="font-normal text-slate-400">(opcional · la IA puede rellenarlo)</span>
                </span>
                <input
                  value={draft.conductorNombre}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      conductorNombre: event.target.value,
                    }))
                  }
                  placeholder="Nombre del conductor"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                />
              </label>

              <label className={`${o(6)} flex items-center gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2`}>
                <input
                  type="checkbox"
                  checked={draft.sendTrackingWhatsapp}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      sendTrackingWhatsapp: event.target.checked,
                    }))
                  }
                  className="accent-emerald-500"
                />
                <span className="text-sm font-bold text-emerald-300">
                  Enviar WhatsApp con enlace privado al crear
                </span>
              </label>
              {confirmarSeguimiento && (
                <label className={`${o(6)} flex items-start gap-3 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2`} data-testid="confirmar-seguimiento">
                  <input
                    type="checkbox"
                    className="mt-1 h-5 w-5 accent-amber-500"
                    checked={false}
                    onChange={(e) => { if (e.target.checked) setSeguimientoConfirmadoPara(draft.customerPhone); }}
                  />
                  <span className="text-sm font-bold text-amber-200">
                    El teléfono {draft.customerPhone} lo ha sacado la captura. Confirmo que el seguimiento va a ese número (conductor).
                  </span>
                </label>
              )}

              {knownPlaces.length > 0 && (
                <label className={`${o(4)} block`}>
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    📍 Lugar conocido{" "}
                    <span className="font-normal text-slate-400">(parking, base de cliente…)</span>
                  </span>
                  <select
                    defaultValue=""
                    onChange={(e) => { applyKnownPlaceToDraft(e.target.value, false); e.target.value = ""; }}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  >
                    <option value="">— Elegir lugar conocido —</option>
                    {knownPlaces.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.nombre}{p.clientName ? ` · ${p.clientName}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {UBICACION_PEGADA && (
                <div className={o(4)}><UbicacionPegada actual={draft} onAplicar={(c, origen) => { setDraft((prev) => ({ ...prev, ...c })); if (origen && (c.latitude || c.longitude)) setFuenteUbicacion((f) => ({ ...f, alta: origen })); }} /></div>
              )}

              <label className={`${o(4)} block`}>
                <span className="mb-1 block text-xs font-semibold text-slate-400">
                  Direccion{" "}{insignia("ubicacion")}
                  <span className="font-normal text-slate-400">(opcional · se puede recibir por WhatsApp)</span>
                </span>
                <input
                  value={draft.address}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      address: event.target.value,
                    }))
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                />
              </label>

              <label className={`${o(4)} block`}>
                <span className="mb-1 block text-xs font-semibold text-slate-400">
                  Enlace Google Maps
                </span>
                <input
                  value={draft.googleMapsUrl} type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      googleMapsUrl: event.target.value,
                    }))
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                />
              </label>

              <div className={`${o(4)} grid gap-2 md:grid-cols-2`}>
                <button
                  type="button"
                  onClick={handleGeocodeCreate}
                  disabled={geocodingCreate}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-2 text-sm font-bold text-blue-300 hover:bg-blue-500/25 disabled:opacity-50"
                >
                  <LocateFixed className="h-4 w-4" />
                  {geocodingCreate ? "Geocodificando..." : "Geocodificar dirección"}
                </button>
                <button
                  type="button"
                  onClick={() => setMapPickerTarget("create")}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2 text-sm font-bold text-red-300 hover:bg-red-500/25"
                >
                  <MapPin className="h-4 w-4" />
                  Marcar en mapa
                </button>
              </div>
              {geocodeCreateError && (
                <div className={`${o(4)} text-xs font-bold text-red-400`}>{geocodeCreateError}</div>
              )}

              <div className={`${o(4)} grid gap-3 md:grid-cols-2`}>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Latitud
                  </span>
                  <input
                    value={draft.latitude} autoCorrect="off" spellCheck={false}
                    onChange={(event) =>
                      { setDraft((prev) => ({ ...prev, latitude: event.target.value })); setFuenteUbicacion((f) => ({ ...f, alta: "escritas a mano" })); }
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Longitud
                  </span>
                  <input
                    value={draft.longitude} autoCorrect="off" spellCheck={false}
                    onChange={(event) =>
                      { setDraft((prev) => ({ ...prev, longitude: event.target.value })); setFuenteUbicacion((f) => ({ ...f, alta: "escritas a mano" })); }
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>
              </div>
              <div className={o(4)}><OrigenCoordenadas fuente={draft.latitude.trim() || draft.longitude.trim() ? fuenteUbicacion.alta : null} /></div>

              <div className={`${o(3)} grid gap-3 md:grid-cols-2`}>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Matricula camión{insignia("plate")}
                  </span>
                  <input
                    value={draft.plate} autoCapitalize="characters" autoCorrect="off" spellCheck={false}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        plate: event.target.value.toUpperCase(),
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm uppercase text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Matrícula remolque{insignia("plateRemolque")}
                  </span>
                  <input
                    value={draft.plateRemolque} autoCapitalize="characters" autoCorrect="off" spellCheck={false}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        plateRemolque: event.target.value.toUpperCase(),
                      }))
                    }
                    placeholder="Opcional"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm uppercase text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                {/* Solo hace falta cuando la forma no dice el país (una francesa
                    y una italiana son iguales). Decide cómo se dibuja la placa. */}
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    País de la matrícula
                  </span>
                  <div className="flex items-center gap-2">
                    <select
                      value={draft.paisMatricula ?? ""}
                      onChange={(event) => setDraft((prev) => ({ ...prev, paisMatricula: event.target.value }))}
                      className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-orange-500"
                    >
                      <option value="">Automático</option>
                      {PAISES_MATRICULA.map((pais) => <option key={pais.codigo} value={pais.codigo}>{pais.codigo} · {pais.nombre}</option>)}
                      <option value={FUERA_UE}>Fuera de la UE</option>
                    </select>
                    {draft.plate.trim() && <Matricula plate={draft.plate} pais={draft.paisMatricula} />}
                  </div>
                </label>

                <label className="flex items-center gap-2 pt-1">
                  <input
                    type="checkbox"
                    checked={draft.esRemolque}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        esRemolque: event.target.checked,
                      }))
                    }
                    className="h-4 w-4"
                  />
                  <span className="text-xs font-bold text-slate-600">
                    Asistencia al remolque (la matrícula del remolque será la principal)
                  </span>
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Vehiculo{insignia("vehicleDescription")}
                  </span>
                  <input
                    value={draft.vehicleDescription}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        vehicleDescription: event.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>
              </div>

              <div className={`${o(5)} grid gap-3 md:grid-cols-2`}>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Operario
                  </span>
                  <select
                    value={draft.assignedTechName}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        assignedTechName: event.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  >
                    <option value="">Sin asignar</option>
                    {roadsideCapableTechs.map((tech) => (
                      <option key={tech.name} value={tech.name}>
                        {etiquetaTecnico(tech)}
                      </option>
                    ))}
                  </select>
                  {avisoDeCola(draft.assignedTechName, null) && (
                    <span className="mt-1 block rounded-lg bg-amber-500/10 px-2 py-1.5 text-xs text-amber-300">
                      {avisoDeCola(draft.assignedTechName, null)}
                    </span>
                  )}
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Furgoneta
                  </span>
                  <select
                    value={draft.assignedVehicleName}
                    onChange={(event) =>
                      applyVehicleToDraft(event.target.value)
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  >
                    <option value="">Sin asignar</option>
                    {activeVehicles.map((vehicle) => (
                      <option key={vehicle.id} value={vehicle.name}>
                        {getVehicleLabel(vehicle)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {webfleetVehicles.length > 0 && (
                <label className={`${o(5)} block`}>
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Furgoneta Webfleet
                  </span>
                  <select
                    value={draft.webfleetVehicleId}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        webfleetVehicleId: event.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  >
                    <option value="">Sin asignar</option>
                    {webfleetVehicles.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className={`${o(3)} grid grid-cols-2 gap-2`}>
                {(["normal", "urgente"] as const).map((priority) => (
                  <button
                    key={priority}
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        priority,
                      }))
                    }
                    className={`rounded-lg border px-3 py-2 text-sm font-bold ${
                      draft.priority === priority
                        ? "border-red-500/50 bg-red-500/20 text-red-300"
                        : "border-slate-700 bg-slate-950 text-slate-400 hover:bg-slate-800"
                    }`}
                  >
                    {priority === "urgente" ? "Urgente" : "Normal"}
                  </button>
                ))}
              </div>

              <label className={`${o(3)} block`}>
                <span className="mb-1 block text-xs font-semibold text-slate-400">
                  Descripción de la avería{insignia("descripcionAveria")}
                </span>
                <textarea
                  value={draft.descripcionAveria}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, descripcionAveria: event.target.value }))
                  }
                  rows={2}
                  className="w-full resize-none rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                />
              </label>

              <label className={`${o(3)} block`}>
                <span className="mb-1 block text-xs font-semibold text-slate-400">
                  Trabajos a realizar (instrucciones para el técnico){insignia("trabajosARealizar")}
                </span>
                <textarea
                  value={draft.trabajosARealizar}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, trabajosARealizar: event.target.value }))
                  }
                  rows={2}
                  className="w-full resize-none rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                />
              </label>

              <div className={`${oculto(8)} rounded-lg border border-slate-700 bg-slate-900/50 p-3`}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wide text-slate-300">
                    Subcontratación (opcional)
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Solo si el trabajo lo hace un taller externo
                  </span>
                </div>
                <SelectorSubcontrata valor={subcontrata} onChange={setSubcontrata} />
              </div>

              <label className={`${oculto(8)} block`}>
                <span className="mb-1 block text-xs font-semibold text-slate-400">
                  Observaciones
                </span>
                <textarea
                  value={draft.notes}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      notes: event.target.value,
                    }))
                  }
                  rows={3}
                  className="w-full resize-none rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                />
              </label>

              {(localError || error) && !modoMovil && (
                <div className={`${o(9)} rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2 text-sm font-semibold text-red-300`}>
                  {localError || error}
                </div>
              )}

              {avisoAlta && (
                <div className={`${o(9)} space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm font-semibold text-amber-200`}>
                  <p>{avisoAlta.texto}</p>
                  <div className="flex flex-wrap gap-2">
                    {avisoAlta.confirmarClaveNueva && (
                      <button
                        type="button"
                        onClick={() => void handleCreate(true)}
                        className="rounded-lg border border-amber-500/60 px-3 py-2 text-xs font-bold text-amber-100"
                      >
                        No está en la lista: crearla
                      </button>
                    )}
                    {altaSegura.pendiente && (
                      <button
                        type="button"
                        onClick={() =>
                          void altaSegura.descartar().then((r) => setAvisoAlta(r.ok ? null : { texto: r.mensaje }))
                        }
                        className="rounded-lg border border-slate-600 px-3 py-2 text-xs font-bold text-slate-300"
                      >
                        Descartar alta pendiente
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div
                className={
                  modoMovil
                    ? `${o(12)} ${tecladoAbierto ? "-mx-3" : "fixed inset-x-0 bottom-0 z-30 shadow-[0_-4px_12px_rgba(0,0,0,0.35)]"} border-t border-slate-700 bg-slate-800/95 px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur`
                    : ""
                }
                data-testid="barra-crear"
              >
                {modoMovil && (localError || error) && (
                  <div className="mb-1.5 max-h-24 overflow-y-auto rounded-lg border border-red-500/40 bg-red-500/15 px-2 py-1.5 text-xs font-bold text-red-200" role="alert" data-testid="error-alta">
                    {localError || error}
                  </div>
                )}
                {modoMovil && bloqueosCaptura.length > 0 && (
                  <div className="mb-1 text-center text-xs font-bold text-red-300">
                    Revisa {bloqueosCaptura.map((k) => ETIQUETAS_CAPTURA[k] ?? k).join(", ")} antes de crear.
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => void handleCreate()}
                  disabled={saving || (modoMovil && bloqueosCaptura.length > 0)}
                  className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-orange-600 px-4 py-3 text-sm font-bold text-white hover:bg-orange-500 disabled:opacity-60"
                  data-testid="crear-asistencia"
                >
                  <Plus className="h-4 w-4" />
                  {saving ? "Guardando..." : "Crear asistencia"}
                </button>
              </div>
            </div>
          </section>
          </div>
          )}

          <section className="space-y-3">
            {loading && panelTab !== "historial" && panelTab !== "nueva" && (
              <div className="flex items-center gap-2 text-xs font-bold text-slate-400">
                <Clock3 className="h-4 w-4 shrink-0" /> Cargando…
              </div>
            )}

            {/* ── Tab: Activas (todas o filtradas por estado) ── */}
            {panelTab === "activas" && listaVisible.length === 0 && (
              <div className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-8 text-center text-sm font-bold text-slate-400">
                {/* Buscando, «Sin asistencias activas» despista: las hay, pero
                    no encajan. Y con el estado puesto hay que decir que además
                    se está buscando, o el vacío parece un fallo del estado. */}
                {buscando
                  ? estadoFiltro
                    ? `Ninguna asistencia en «${ROADSIDE_ASSISTANCE_STATUS_LABELS[estadoFiltro]}» encaja con la búsqueda.`
                    : "Ninguna asistencia encaja con la búsqueda."
                  : estadoFiltro
                    ? `Sin asistencias en «${ROADSIDE_ASSISTANCE_STATUS_LABELS[estadoFiltro]}».`
                    : "Sin asistencias activas."}
              </div>
            )}
            {panelTab === "activas" && listaVisible.length > 0 && filtroEsCerrado && (
              <div className="grid gap-2 md:grid-cols-2">
                {listaVisible.map((assistance) => (
                  <ClosedAssistanceCard
                    key={`estado-${assistance.id}`}
                    assistance={assistance}
                    onOpenBackoffice={setBackofficeAssistance}
                    onOpenMovimientos={setMovimientosDe}
                  />
                ))}
              </div>
            )}
            {panelTab === "activas" && listaVisible.length > 0 && !filtroEsCerrado && (

            <div className="grid gap-3 lg:grid-cols-2">
              {listaVisible.map((assistance) => {
                const nextStatus = getNextStatus(assistance.status);
                const ActionIcon = getActionIcon(assistance.status);
                const mapUrl = getMapUrl(assistance);
                const trackingUrl = getTrackingUrl(assistance);
                // Mobilink Driver: ¿ha respondido el conductor? ¿se le espera?
                const conductor = DRIVER_UI ? resumenConductor.get(assistance.id) : undefined;
                const conductorRespondio = conductor?.estado === "respondida";

                return (
                  <article
                    key={assistance.id}
                    className={`rounded-xl bg-slate-800 p-4 shadow-sm ${conductorRespondio
                      ? "border-2 border-amber-400 ring-2 ring-amber-400/15"
                      : "border border-slate-700"}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          {/* La matrícula que manda no siempre es la de la
                             * tractora: si la avería es del remolque, la
                             * asistencia va a nombre del remolque. La regla
                             * está en matriculasDe, la misma que usan el PDF
                             * del backend y la página de seguimiento. */}
                          <h3 className="truncate text-lg font-black">
                            {matriculasDe(assistance).principal ? (
                              <a
                                href={`/vehiculo?plate=${encodeURIComponent(matriculasDe(assistance).principal)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="hover:opacity-80"
                                title="Ver historial del vehículo"
                              >
                                <Matricula
                                  plate={matriculasDe(assistance).principal}
                                  pais={paisDeLaPlaca(assistance, matriculasDe(assistance).principal)}
                                  size="md"
                                />
                              </a>
                            ) : <span className="text-slate-400">Sin matrícula</span>}
                          </h3>
                          {/* Una matrícula suelta no dice si es tractora o
                             * remolque, y aquí importa: el operario tiene que
                             * saber a qué vehículo va. */}
                          {matriculasDe(assistance).principalEsRemolque && (
                            <span className="shrink-0 rounded-md border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-black uppercase tracking-wide text-amber-200">
                              Remolque
                            </span>
                          )}
                          {assistance.priority === "urgente" && (
                            <span className="shrink-0 rounded-full border border-red-500/40 bg-red-500/15 px-2 py-0.5 text-[11px] font-bold text-red-300">
                              Urgente
                            </span>
                          )}
                          {assistance.origen === "central" ? (
                            <span className="shrink-0 rounded-md border border-indigo-400/50 bg-indigo-500/20 px-2 py-0.5 text-[11px] font-black uppercase tracking-wide text-indigo-200">
                              ● Vía Central{assistance.expedienteCentral ? ` · Exp. ${assistance.expedienteCentral}` : ""}
                            </span>
                          ) : (
                            <span className="shrink-0 rounded-md border border-teal-400/40 bg-teal-500/15 px-2 py-0.5 text-[11px] font-black uppercase tracking-wide text-teal-200">
                              ● Taller directo
                            </span>
                          )}
                        </div>
                        {/* La otra matrícula del conjunto, si la hay: la
                           * tractora cuando el servicio es al remolque, o el
                           * remolque cuando es a la tractora. Sin decir cuál
                           * es cuál, dos matrículas juntas confunden más de lo
                           * que aclaran. */}
                        {matriculasDe(assistance).secundaria && (
                          <div className="mt-1 truncate text-xs font-semibold text-slate-400">
                            {matriculasDe(assistance).etiquetaSecundaria}{" "}
                            <a
                              href={`/vehiculo?plate=${encodeURIComponent(matriculasDe(assistance).secundaria)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="hover:opacity-80"
                              title="Ver historial del vehículo"
                            >
                              <Matricula
                                plate={matriculasDe(assistance).secundaria}
                                pais={paisDeLaPlaca(assistance, matriculasDe(assistance).secundaria)}
                                size="xs"
                              />
                            </a>
                          </div>
                        )}
                        {conductor && (
                          <div className="mt-1.5">
                            {conductorRespondio ? (
                              <span className="inline-flex rounded-md bg-amber-400 px-2 py-0.5 text-[11px] font-black uppercase tracking-wide text-slate-900">
                                📲 Conductor respondió{conductor.atMs ? ` · ${new Date(conductor.atMs).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}` : ""}
                              </span>
                            ) : (
                              <span className="inline-flex rounded-md border border-slate-500 px-2 py-0.5 text-[11px] font-black uppercase tracking-wide text-slate-400">
                                📲 Esperando al conductor
                              </span>
                            )}
                          </div>
                        )}
                        {/* Taller de la asistencia y su aviso (assist/tallerAutomatico.ts),
                           * en su propia línea: en la de la matrícula la empujaba y la cortaba. */}
                        {(() => {
                          const av = avisoTaller(assistance, nombresTaller);
                          if (!av) return null;
                          return (
                            <div className="mt-1.5">
                              <span
                                title={av.detalle}
                                className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-black uppercase tracking-wide ${av.aviso
                                  ? "border border-amber-400/60 bg-amber-500/20 text-amber-100"
                                  : "border border-slate-500/50 bg-slate-700/40 text-slate-200"}`}
                              >
                                {av.texto}
                              </span>
                              {av.aviso && <div className="mt-1 text-xs text-amber-200/90">{av.detalle}</div>}
                            </div>
                          );
                        })()}
                        <div className="mt-1 truncate text-sm font-semibold text-slate-400">
                          {assistance.customerName || "Cliente sin nombre"}
                        </div>
                        {(assistance.solicitanteEmpresa || assistance.solicitanteNombre) && (
                          <div className="mt-0.5 truncate text-xs text-slate-500">
                            Solicita: {[assistance.solicitanteEmpresa, assistance.solicitanteNombre, assistance.solicitanteTelefono]
                              .filter(Boolean)
                              .join(" · ")}
                          </div>
                        )}
                        {assistance.solicitanteAutorizacion && (
                          <div className="mt-0.5 truncate text-xs font-bold text-amber-400/90">
                            Autorización / cita: {assistance.solicitanteAutorizacion}
                          </div>
                        )}
                        {/* Se lee del snapshot: enseña el taller tal y como era el
                            día del servicio, aunque hoy esté de baja o renombrado. */}
                        {assistance.subcontrataSnapshot?.tallerNombre && (
                          <div className="mt-0.5 truncate text-xs text-violet-300">
                            Subcontrata: {[
                              assistance.subcontrataSnapshot.proveedorNombre,
                              assistance.subcontrataSnapshot.tallerNombre,
                              assistance.subcontrataSnapshot.tallerUrgencias ||
                                assistance.subcontrataSnapshot.tallerTelefono,
                              [
                                assistance.subcontrataSnapshot.contactoNombre,
                                assistance.subcontrataSnapshot.contactoApellidos,
                              ]
                                .filter(Boolean)
                                .join(" "),
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </div>
                        )}
                        {assistance.subcontrataSnapshot?.clienteFacturacionNombre && (
                          <div className="mt-0.5 truncate text-xs text-slate-500">
                            Se factura a: {assistance.subcontrataSnapshot.clienteFacturacionNombre}
                          </div>
                        )}
                      </div>

                      <div className="shrink-0 text-right text-xs font-bold text-slate-500">
                        #{assistance.id}
                        <div>{formatTime(assistance.createdAtMs)}</div>
                      </div>
                    </div>

                    <div className="mt-4">
                      {/* Sin seguimiento, los ocho pasos son una promesa que
                         * nadie va a cumplir: nadie los va a ir marcando. En su
                         * lugar se dice lo que de verdad pasa —está en manos del
                         * taller— y se enseña la autorización, que es el dato
                         * que hace falta para casar su factura con esto. */}
                      {/*
                        En espera no lleva los ocho pasos: no ha empezado, y
                        pintar el primer paso hecho diría que el operario ya va
                        de camino. En su lugar se dice detrás de cuál entra y se
                        dan las dos salidas manuales.
                      */}
                      {enEspera(
                        {
                          id: assistance.id,
                          assignedTechName: assistance.assignedTechName ?? null,
                          status: assistance.status,
                          esperaTrasId: assistance.esperaTrasId ?? null,
                        },
                        paraCola
                      ) ? (
                        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-black uppercase tracking-wide text-amber-300">
                              ⏳ En espera
                            </span>
                            <span className="text-[11px] text-amber-200/70">
                              entra al cerrar la #{assistance.esperaTrasId}
                            </span>
                          </div>
                          <div className="mt-2 flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => cambiarCola(assistance, "adelantar")}
                              disabled={movimientoColaId === assistance.id}
                              className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-black text-slate-950 disabled:opacity-50"
                            >
                              Adelantar ahora
                            </button>
                            <button
                              type="button"
                              onClick={() => cambiarCola(assistance, "quitar")}
                              disabled={movimientoColaId === assistance.id}
                              className="rounded-lg border border-slate-600 px-2.5 py-1 text-[11px] font-bold text-slate-300 disabled:opacity-50"
                            >
                              Quitar de la cola
                            </button>
                          </div>
                        </div>
                      ) : assistance.sinSeguimiento && !isClosed(assistance.status) ? (
                        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-black uppercase tracking-wide text-amber-300">
                              ⏸ Sin seguimiento · pendiente de terminar
                            </span>
                            <span className="text-[11px] text-amber-200/70">
                              lo ejecuta el taller subcontratado
                            </span>
                          </div>
                          {assistance.autorizacionTaller && (
                            <div className="mt-1.5 flex items-center gap-2 text-[12px]">
                              <span className="text-slate-400">Autorización para el taller:</span>
                              <span className="font-mono font-bold text-slate-100">
                                {assistance.autorizacionTaller}
                              </span>
                              <button
                                type="button"
                                onClick={() => copyAutorizacion(assistance)}
                                className="rounded px-1.5 py-0.5 text-[11px] font-semibold text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                                title="Copiar la autorización"
                              >
                                {copiedAutorizacionId === assistance.id ? "Copiado" : "Copiar"}
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <StatusStepper status={assistance.status} assistance={assistance} />
                      )}
                    </div>

                    <div className="mt-4 grid gap-2 text-sm">
                      {assistance.customerPhone && (
                        <a
                          href={`tel:${assistance.customerPhone}`}
                          className="flex min-w-0 items-center gap-2 rounded-lg bg-slate-950 px-3 py-2 font-semibold text-slate-200"
                        >
                          <Phone className="h-4 w-4 shrink-0 text-slate-400" />
                          <span className="truncate">
                            {assistance.customerPhone}
                          </span>
                        </a>
                      )}

                      {mapUrl && (
                        <a
                          href={mapUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="flex min-w-0 items-center gap-2 rounded-lg bg-slate-950 px-3 py-2 font-semibold text-slate-200"
                        >
                          <MapPin className="h-4 w-4 shrink-0 text-emerald-400" />
                          <span className="truncate">
                            {assistance.address ||
                              assistance.googleMapsUrl ||
                              "Ubicacion"}
                          </span>
                        </a>
                      )}

                      {/* Coordenadas GPS, debajo de la direccion.
                         *
                         * Va FUERA del enlace del mapa a proposito: dentro, el
                         * boton de copiar se comeria el clic o abriria Google
                         * Maps, que es lo contrario de lo que se pide.
                         *
                         * Y solo aparece si la asistencia las trae: una
                         * asistencia dada de alta a mano con la direccion
                         * escrita no tiene coordenadas, y una linea vacia con
                         * un boton muerto no ayuda a nadie. */}
                      {formatCoords(assistance) && (
                        <div className="flex items-center gap-2 px-3 text-[11px] text-slate-500">
                          <span className="font-mono">
                            {formatCoords(assistance)}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyCoords(assistance)}
                            className="rounded px-1.5 py-0.5 font-semibold text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                            title="Copiar las coordenadas"
                          >
                            {copiedCoordsId === assistance.id
                              ? "Copiado"
                              : "Copiar"}
                          </button>
                        </div>
                      )}

                      <div className="grid gap-2 sm:grid-cols-2">
                        <div className="rounded-lg bg-slate-950 px-3 py-2">
                          <div className="text-[11px] font-bold uppercase text-slate-500">
                            Operario
                          </div>
                          <div className="truncate font-bold text-slate-200">
                            {assistance.assignedTechName || "Sin asignar"}
                          </div>
                        </div>
                        <div className="rounded-lg bg-slate-950 px-3 py-2">
                          <div className="text-[11px] font-bold uppercase text-slate-500">
                            Furgoneta
                          </div>
                          <div className="truncate font-bold text-slate-200">
                            {assistance.assignedVehicleName || "-"}
                          </div>
                          {assistance.webfleetVehicleId && (
                            <div className="mt-0.5 truncate text-[10px] font-bold text-blue-400">
                              Webfleet: {assistance.webfleetVehicleId}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* A3: el estado real de los avisos (con VITE_AVISOS_PANEL=1). */}
                      {AVISOS_PANEL ? (
                        <AvisosWhatsapp asistencia={assistance} onReenviar={() => onSendTrackingWhatsapp(assistance)} />
                      ) : (
                        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-bold text-emerald-300">
                          WhatsApp seguimiento:{" "}
                          {assistance.trackingWhatsappSentAtMs
                            ? `enviado ${formatTime(
                                assistance.trackingWhatsappSentAtMs
                              )}`
                            : "pendiente"}
                          {assistance.trackingWhatsappSentAtMs && (
                            <span className="ml-2">{renderWaStatus(assistance.waStatus, assistance.waStatusAtMs)}</span>
                          )}
                        </div>
                      )}

                      {/*
                        Avería, trabajos y fotos: lo que hasta ahora solo se
                        veía abriendo «Editar».

                        Quien mira esta tarjeta está decidiendo a quién manda y
                        con qué material, y para eso necesita saber qué ha
                        pasado. Tenerlo detrás de un modal obliga a abrir,
                        leer, cerrar, y en una lista de varias asistencias eso
                        no se hace: se llama por teléfono.

                        Cada bloque aparece solo si tiene algo. Una caja con un
                        guion ocupa el mismo sitio que una con contenido y no
                        dice nada.
                      */}
                      {(assistance.descripcionAveria || assistance.trabajosARealizar) && (
                        <div className="grid gap-2 sm:grid-cols-2">
                          {assistance.descripcionAveria && (
                            <div className="rounded-lg bg-slate-950 px-3 py-2">
                              <div className="text-[11px] font-bold uppercase text-slate-500">
                                Avería
                              </div>
                              {/* Texto entero y `whitespace-pre-line`: una avería
                                  copiada de un correo trae saltos de línea, y
                                  aplastarlos junta frases que no van juntas. */}
                              <div className="whitespace-pre-line text-sm font-medium text-slate-200">
                                {assistance.descripcionAveria}
                              </div>
                            </div>
                          )}
                          {assistance.trabajosARealizar && (
                            <div className="rounded-lg bg-slate-950 px-3 py-2">
                              <div className="text-[11px] font-bold uppercase text-slate-500">
                                Trabajos a realizar
                              </div>
                              {/* En monoespaciada porque casi siempre son medidas y
                                  referencias —385/65R22.5—, y ahí un 5 y un 6 se
                                  confunden leyendo rápido desde el móvil. */}
                              <div className="whitespace-pre-line font-mono text-[13px] font-semibold text-amber-200/90">
                                {assistance.trabajosARealizar}
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {(() => {
                        const tira = tiraDeFotos(
                          assistance.fotosMiniaturas,
                          assistance.fotosTotal,
                        );
                        if (tira.miniaturas.length === 0) return null;
                        return (
                          <div className="rounded-lg bg-slate-950 px-3 py-2">
                            <div className="text-[11px] font-bold uppercase text-slate-500">
                              Fotos · {assistance.fotosTotal}
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              {tira.miniaturas.map((f) => (
                                <button
                                  key={f.id}
                                  type="button"
                                  onClick={() => setPhotosAssistance(assistance)}
                                  title={nombreDeFoto(f.kind)}
                                  className="h-14 w-14 shrink-0 overflow-hidden rounded-md border border-slate-700 hover:border-slate-500"
                                >
                                  <img
                                    src={f.url}
                                    alt={nombreDeFoto(f.kind)}
                                    loading="lazy"
                                    className="h-full w-full object-cover"
                                  />
                                </button>
                              ))}
                              {/* El «+N» abre la misma galería que las miniaturas:
                                  es el resto de esas fotos, no otra cosa. */}
                              {tira.resto > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setPhotosAssistance(assistance)}
                                  className="h-14 w-14 shrink-0 rounded-md border border-dashed border-slate-600 text-xs font-bold text-slate-400 hover:border-slate-500 hover:text-slate-200"
                                >
                                  +{tira.resto}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })()}
                    </div>

                    {assistance.status === "asignada" && (
                      <EtaAproximada assistanceId={assistance.id} />
                    )}

                    {/* Solo con operario y la asistencia abierta: es para quien está en la calle. */}
                    {assistance.assignedTechName && !isClosed(assistance.status) && (
                      <MensajesOperario assistanceId={assistance.id} techName={assistance.assignedTechName} />
                    )}

                    {assistance.status === "en_camino" && (
                      <div className="mt-4 flex items-center gap-2 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-2 text-sm font-bold text-blue-300">
                        <img src="/van-icon.png" style={{height:24,width:"auto",flexShrink:0}} alt="furgoneta" />
                        <span>
                          En camino
                          {assistance.etaMinutos != null && assistance.etaKm != null
                            ? ` — ETA: ${assistance.etaMinutos} min · ${assistance.etaKm} km`
                            : ""}
                        </span>
                      </div>
                    )}

                    <div className="mt-4 grid grid-cols-2 gap-2 text-xs font-bold text-slate-500">
                      <div>Salida: {formatTime(assistance.departedAtMs)}</div>
                      <div>Punto: {formatTime(assistance.arrivedAtPointMs)}</div>
                      <div>Fin: {formatTime(assistance.finishedAtMs)}</div>
                      <div>Taller: {formatTime(assistance.arrivedAtWorkshopMs)}</div>
                    </div>

                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => openEditor(assistance)}
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm font-bold text-slate-200 hover:bg-slate-700"
                      >
                        <Edit3 className="h-4 w-4" />
                        Editar
                      </button>

                      <button
                        type="button"
                        onClick={() => copyTrackingLink(assistance)}
                        className="inline-flex items-center gap-2 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-2 text-sm font-bold text-blue-300 hover:bg-blue-500/25"
                      >
                        <Copy className="h-4 w-4" />
                        {copiedId === assistance.id ? "Copiado" : "Copiar enlace"}
                      </button>

                      <a
                        href={trackingUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-sm font-bold text-emerald-300 hover:bg-emerald-500/25"
                      >
                        <ExternalLink className="h-4 w-4" />
                        Seguimiento
                      </a>

                      {/* Botón y no <a>: el informe pide credencial, y un enlace
                          del navegador no puede llevarla. Éste iba sin token
                          ninguno, así que no funcionaba para nadie. */}
                      <button
                        type="button"
                        onClick={() =>
                          void abrirInforme(
                            `${API_BASE}/api/roadside-assistances/${assistance.id}/report.pdf`,
                            `asistencia_${assistance.id}.pdf`,
                            setLocalError
                          )
                        }
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm font-bold text-slate-200 hover:bg-slate-700"
                      >
                        <FileText className="h-4 w-4" />
                        Informe PDF
                      </button>

                      {DRIVER_UI && <button
                        type="button"
                        onClick={() => setConductorDe(assistance)}
                        title="Pedir al conductor ubicación, matrícula, fotos… por un enlace (Mobilink Driver)"
                        className={conductorRespondio
                          ? "inline-flex items-center gap-2 rounded-lg border border-amber-400 bg-amber-400 px-3 py-2 text-sm font-black text-slate-900 hover:bg-amber-300"
                          : "inline-flex items-center gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm font-bold text-amber-200 hover:bg-amber-500/20"}
                      >
                        📲 {conductorRespondio ? "Revisar datos del conductor" : "Datos del conductor"}
                      </button>}

                      {assistance.webfleetVehicleId && (
                        <button
                          type="button"
                          onClick={() => setMovimientosDe(assistance)}
                          title="Trayectos y paradas en el mapa, con el informe PDF aparte"
                          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm font-bold text-slate-200 hover:bg-slate-700"
                        >
                          🛰️ Seguimiento furgoneta
                        </button>
                      )}

                      {assistance.assignedTechName && (
                        <button
                          type="button"
                          onClick={() =>
                            void abrirInforme(
                              `${API_BASE}/api/roadside-assistances/${assistance.id}/tablet-report.pdf`,
                              `recorrido_tablet_${assistance.id}.pdf`,
                              setLocalError
                            )
                          }
                          title="Recorrido con el GPS de la tablet del operario, por si el de la furgoneta falla"
                          className="inline-flex items-center gap-2 rounded-lg border border-teal-600/50 bg-teal-600/15 px-3 py-2 text-sm font-bold text-teal-300 hover:bg-teal-600/25"
                        >
                          📱 Recorrido tablet
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => openReportModal(assistance)}
                        className="inline-flex items-center gap-2 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-2 text-sm font-bold text-indigo-300 hover:bg-indigo-500/25"
                      >
                        <Send className="h-4 w-4" />
                        Enviar informe
                      </button>

                      <button
                        type="button"
                        onClick={() => handleSendTrackingWhatsapp(assistance)}
                        disabled={
                          sendingWhatsappId === assistance.id ||
                          !assistance.customerPhone
                        }
                        className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-slate-800 px-3 py-2 text-sm font-bold text-emerald-300 hover:bg-emerald-500/15 disabled:opacity-50"
                      >
                        <Send className="h-4 w-4" />
                        {sendingWhatsappId === assistance.id
                          ? "Enviando..."
                          : "Enviar WhatsApp"}
                      </button>

                      {nextStatus && nextStatus !== "llegada_taller" && (
                        assistance.status === "asignada" ? (
                          <button
                            type="button"
                            onClick={() => handleEnCamino(assistance)}
                            disabled={
                              changingId === assistance.id ||
                              !assistance.webfleetVehicleId ||
                              assistance.latitude == null ||
                              assistance.longitude == null
                            }
                            title={
                              !assistance.webfleetVehicleId
                                ? "Asigna una furgoneta Webfleet primero"
                                : assistance.latitude == null || assistance.longitude == null
                                  ? "Falta la dirección del punto: edita la asistencia y añade la ubicación para calcular la ETA"
                                  : undefined
                            }
                            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-3 py-2 text-sm font-black text-white hover:bg-blue-800 disabled:opacity-50"
                          >
                            <ActionIcon className="h-4 w-4" />
                            En camino + ETA
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              handleStatusChange(assistance, nextStatus)
                            }
                            disabled={changingId === assistance.id}
                            className="inline-flex items-center gap-2 rounded-lg bg-orange-600 px-3 py-2 text-sm font-bold text-white hover:bg-orange-500 disabled:opacity-60"
                          >
                            <ActionIcon className="h-4 w-4" />
                            {getActionLabel(assistance.status)}
                          </button>
                        )
                      )}

                      {ESTADOS_FORZAR_TALLER.has(assistance.status) && (
                        <button
                          type="button"
                          onClick={() => handleForzarLlegadaTaller(assistance)}
                          disabled={changingId === assistance.id}
                          title="Para cuando el GPS no detecta la llegada de la furgoneta al taller"
                          className="inline-flex items-center gap-2 rounded-lg border border-slate-400/40 bg-slate-500/20 px-3 py-2 text-sm font-bold text-slate-200 hover:bg-slate-500/30 disabled:opacity-60"
                        >
                          <Home className="h-4 w-4" />
                          {assistance.status === "en_punto" || assistance.status === "inicio_reparacion"
                            ? "Finalizar y llegada a taller"
                            : "Forzar llegada a taller"}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => { setPhotosAssistance(assistance); setPhotos([]); }}
                        className="inline-flex items-center gap-2 rounded-lg border border-violet-500/40 bg-violet-500/15 px-3 py-2 text-sm font-bold text-violet-300 hover:bg-violet-500/25"
                      >
                        <Images className="h-4 w-4" />
                        Fotos
                      </button>

                      <button
                        type="button"
                        onClick={() => setBackofficeAssistance(assistance)}
                        className="inline-flex items-center gap-2 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-2 text-sm font-bold text-indigo-300 hover:bg-indigo-500/25"
                      >
                        <Briefcase className="h-4 w-4" />
                        Back Office
                      </button>

                      <button
                        type="button"
                        onClick={() => setWhatsappCaptureId(whatsappCaptureId === assistance.id ? null : assistance.id)}
                        className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-sm font-bold text-emerald-300 hover:bg-emerald-500/25"
                      >
                        📲 Captura WhatsApp
                      </button>

                      {(assistance.status === "en_camino" ||
                        assistance.status === "en_punto" ||
                        assistance.status === "en_camino_base") &&
                        assistance.latitude != null &&
                        assistance.longitude != null && (
                          <button
                            type="button"
                            onClick={() => setMapAssistance(assistance)}
                            className="inline-flex items-center gap-2 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-2 text-sm font-bold text-blue-300 hover:bg-blue-500/25"
                          >
                            <LocateFixed className="h-4 w-4" />
                            Ubicación en vivo
                          </button>
                        )}

                      {assistance.status === "en_camino_base" && (
                        <button
                          type="button"
                          onClick={() => handleRedirect(assistance)}
                          disabled={redirectingId === assistance.id}
                          className="inline-flex items-center gap-2 rounded-lg border border-orange-500/40 bg-orange-500/20 px-3 py-2 text-sm font-bold text-orange-300 hover:bg-orange-500/30 disabled:opacity-50"
                        >
                          ↪ {redirectingId === assistance.id ? "Redirigiendo…" : "Redirigir a nueva asistencia"}
                        </button>
                      )}

                      {/* Subcontratadas: la marca y el cierre a mano.
                         *
                         * Solo con taller subcontratado. En una propia hay un
                         * operario con la APK y quitarle el seguimiento sería
                         * esconder información que sí existe. */}
                      {assistance.proveedorTallerId != null &&
                        !isClosed(assistance.status) &&
                        !assistance.sinSeguimiento && (
                          <button
                            type="button"
                            onClick={() => toggleSinSeguimiento(assistance, true)}
                            disabled={marcandoId === assistance.id}
                            className="inline-flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-sm font-bold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
                          >
                            ⏸ {marcandoId === assistance.id ? "Marcando…" : "Sin seguimiento"}
                          </button>
                        )}

                      {assistance.sinSeguimiento && !isClosed(assistance.status) && (
                        <>
                          {/* Terminar pasa por el MISMO cambio de estado que
                             * todo lo demás, no por una ruta propia: así se
                             * ejecutan los enganches posteriores —expediente
                             * administrativo, diario, documentación— sin
                             * repetirlos en un sitio nuevo. */}
                          <button
                            type="button"
                            onClick={() => handleStatusChange(assistance, "finalizada")}
                            className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/20 px-3 py-2 text-sm font-bold text-emerald-300 hover:bg-emerald-500/30"
                          >
                            ✓ Terminar
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleSinSeguimiento(assistance, false)}
                            disabled={marcandoId === assistance.id}
                            className="inline-flex items-center gap-2 rounded-lg border border-slate-600 px-3 py-2 text-sm font-bold text-slate-300 hover:bg-slate-700 disabled:opacity-50"
                          >
                            ↺ Recuperar seguimiento
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          handleStatusChange(assistance, "cancelada")
                        }
                        disabled={changingId === assistance.id}
                        className="inline-flex items-center gap-2 rounded-lg border border-red-500/40 bg-slate-800 px-3 py-2 text-sm font-bold text-red-300 hover:bg-red-500/15 disabled:opacity-60"
                      >
                        <XCircle className="h-4 w-4" />
                        Cancelar
                      </button>
                    </div>

                    {/* WhatsApp Capture Section (inline) */}
                    {whatsappCaptureId === assistance.id && (
                      <WhatsAppCaptureSection
                        jobId={assistance.id}
                        jobPlate={assistance.plate}
                        onAssistanceUpdated={onRefresh}
                        onClose={() =>
                          setWhatsappCaptureId((actual) =>
                            actual === assistance.id ? null : actual
                          )
                        }
                      />
                    )}
                  </article>
                );
              })}
            </div>
            )}

            {/* ── Tab: Últimas cerradas ── */}
            {panelTab === "cerradas" && (
              <div className="space-y-3">
                {closedAssistances.length === 0 ? (
                  <div className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-8 text-center text-sm font-bold text-slate-400">
                    Sin asistencias cerradas recientes.
                  </div>
                ) : (
                  <div className="grid gap-2 md:grid-cols-2">
                    {closedAssistances.map((assistance) => (
                      <ClosedAssistanceCard
                        key={`closed-${assistance.id}`}
                        assistance={assistance}
                        onOpenBackoffice={setBackofficeAssistance}
                        onOpenMovimientos={setMovimientosDe}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ── Tab: Historial ── */}
            {panelTab === "historial" && (
              <div className="space-y-3">
                {/* Filtros */}
                <div className="rounded-xl border border-slate-700 bg-slate-800 p-3">
                  <div className="flex flex-wrap gap-2">
                    <div className="flex min-w-48 flex-1 items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2">
                      <input
                        type="text"
                        placeholder="Buscar matrícula, cliente, teléfono, dirección…"
                        value={historialQInput}
                        onChange={(e) => setHistorialQInput(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && searchHistorial()}
                        className="w-full bg-transparent py-1.5 text-sm text-slate-100 placeholder-slate-500 outline-none"
                      />
                    </div>
                    <select
                      value={historialStatus}
                      onChange={(e) => { setHistorialStatus(e.target.value); setHistorialPage(1); setHistorialQ(historialQInput); }}
                      className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100"
                    >
                      <option value="">Todos los estados</option>
                      <option value="pendiente">Gestionada</option>
                      <option value="asignada">Asignada</option>
                      <option value="en_camino">En camino</option>
                      <option value="en_punto">En punto</option>
                      <option value="finalizada">Finalizada</option>
                      <option value="en_camino_base">En camino a taller</option>
                      <option value="llegada_taller">En taller</option>
                      <option value="cancelada">Cancelada</option>
                    </select>
                    <select
                      value={historialTech}
                      onChange={(e) => { setHistorialTech(e.target.value); setHistorialPage(1); setHistorialQ(historialQInput); }}
                      className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100"
                    >
                      <option value="">Todos los operarios</option>
                      {techs.map((t) => (
                        <option key={t.name} value={t.name}>{t.name}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={searchHistorial}
                      className="rounded-lg bg-orange-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-orange-500"
                    >
                      Buscar
                    </button>
                    {(historialQ || historialStatus || historialTech) && (
                      <button
                        type="button"
                        onClick={() => { setHistorialQ(""); setHistorialQInput(""); setHistorialStatus(""); setHistorialTech(""); setHistorialPage(1); }}
                        className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm font-semibold text-slate-300 hover:bg-slate-700"
                      >
                        Limpiar
                      </button>
                    )}
                  </div>
                </div>

                {historialLoading ? (
                  <div className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-8 text-center text-sm font-bold text-slate-400">
                    Cargando…
                  </div>
                ) : historialItems.length === 0 ? (
                  <div className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-8 text-center text-sm font-bold text-slate-400">
                    Sin resultados.
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-xl border border-slate-700 bg-slate-800">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-700 bg-slate-950 text-xs font-bold uppercase text-slate-500">
                          <th className="px-3 py-2 text-left">Fecha</th>
                          <th className="px-3 py-2 text-left">Matrícula</th>
                          <th className="px-3 py-2 text-left">Cliente</th>
                          <th className="px-3 py-2 text-left">Solicitante</th>
                          <th className="px-3 py-2 text-left">Operario</th>
                          <th className="px-3 py-2 text-left">Origen</th>
                          <th className="px-3 py-2 text-left">Estado</th>
                          <th className="px-3 py-2 text-left"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-700/60">
                        {historialItems.map((item) => (
                          <tr key={item.id} className="hover:bg-slate-700/40">
                            <td className="px-3 py-2 text-xs text-slate-400">
                              {new Date(item.createdAtMs).toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "2-digit" })}
                              <div className="text-[10px] text-slate-500">{formatTime(item.createdAtMs)}</div>
                            </td>
                            <td className="px-3 py-2 font-bold text-slate-100">{item.plate ? <Matricula plate={item.plate} /> : "—"}</td>
                            <td className="px-3 py-2 text-slate-300 max-w-[140px] truncate">{item.customerName || "—"}</td>
                            <td
                              className="px-3 py-2 text-slate-400 max-w-[150px] truncate"
                              title={
                                item.origen === "central"
                                  ? "Central Assist"
                                  : [item.solicitanteEmpresa, item.solicitanteNombre, item.solicitanteTelefono]
                                      .filter(Boolean)
                                      .join(" · ") || undefined
                              }
                            >
                              {item.origen === "central"
                                ? "Central Assist"
                                : [item.solicitanteEmpresa, item.solicitanteNombre].filter(Boolean).join(" · ") || "—"}
                            </td>
                            <td className="px-3 py-2 text-slate-400">{item.assignedTechName || "—"}</td>
                            <td className="px-3 py-2">
                              {item.origen === "central" ? (
                                <span className="rounded-md border border-indigo-400/50 bg-indigo-500/20 px-2 py-0.5 text-[10px] font-bold uppercase text-indigo-200">
                                  Central
                                </span>
                              ) : (
                                <span className="rounded-md border border-teal-400/40 bg-teal-500/15 px-2 py-0.5 text-[10px] font-bold uppercase text-teal-200">
                                  Taller
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${STATUS_BADGES[item.status]}`}>
                                {ROADSIDE_ASSISTANCE_STATUS_LABELS[item.status]}
                              </span>
                            </td>
                            <td className="px-3 py-2">
                              <div className="flex gap-1">
                                <button
                                  type="button"
                                  className="rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 text-[10px] font-semibold text-indigo-300 hover:bg-indigo-500/25"
                                  onClick={() => setBackofficeAssistance(item as any)}
                                >
                                  Back Office
                                </button>
                                <button
                                  type="button"
                                  title="Movimientos y paradas de la furgoneta"
                                  className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/25"
                                  onClick={() => setMovimientosDe(item as any)}
                                >
                                  🛰️ Recorrido
                                </button>
                                <button
                                  type="button"
                                  className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[10px] font-semibold text-slate-300 hover:bg-slate-700"
                                  onClick={() => {
                                    void abrirInforme(
                                      `${API_BASE}/api/roadside-assistances/${item.id}/report.pdf`,
                                      `asistencia_${item.id}.pdf`,
                                      setLocalError
                                    );
                                  }}
                                >
                                  PDF
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {/* Paginación */}
                    {historialTotal > 50 && (
                      <div className="flex items-center justify-between border-t border-slate-700 px-3 py-2 text-xs font-semibold text-slate-400">
                        <span>{historialTotal} resultados · pág. {historialPage} de {Math.ceil(historialTotal / 50)}</span>
                        <div className="flex gap-1">
                          <button type="button" disabled={historialPage <= 1} onClick={() => setHistorialPage((p) => p - 1)} className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-slate-300 disabled:opacity-40">←</button>
                          <button type="button" disabled={historialPage * 50 >= historialTotal} onClick={() => setHistorialPage((p) => p + 1)} className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-slate-300 disabled:opacity-40">→</button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
        </main>
      </div>

      {editingAssistance && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3">
          <div className="flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-800 text-slate-100 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-700 px-5 py-4">
              <div className="flex items-center gap-3">
                <div className="flex items-center justify-center px-1">
                  <img src="/logo_horizontal.png" alt="Mobilink Assist" className="h-12" />
                </div>
                <div>
                  <h2 className="text-lg font-bold">
                    Editar asistencia #{editingAssistance.id}
                  </h2>
                  <div className="mt-0.5 text-sm font-semibold text-slate-400">
                    {editingAssistance.plate || editingAssistance.customerName}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={closeEditor}
                className="rounded-lg p-2 text-slate-400 hover:bg-slate-700"
              >
                <XCircle className="h-5 w-5" />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {/* F2-8: `grid-cols-1` (minmax(0, 1fr)) en móvil. Sin él, la única columna es `auto` y la ensancha
                  el contenido mínimo más ancho (un <select> con un cliente de nombre largo): todo el bloque
                  «Ruedas · TyreControl» se salía por la derecha en 390 px y el modal lo cortaba. */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Estado
                  </span>
                  <select
                    value={editDraft.status}
                    onChange={(event) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        status: event.target.value as RoadsideAssistanceStatus,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  >
                    {[
                      ...ROADSIDE_ASSISTANCE_STATUS_FLOW,
                      "cancelada" as RoadsideAssistanceStatus,
                    ].map((status) => (
                      <option key={status} value={status}>
                        {ROADSIDE_ASSISTANCE_STATUS_LABELS[status]}
                      </option>
                    ))}
                  </select>
                </label>

                <div>
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Prioridad
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    {(["normal", "urgente"] as const).map((priority) => (
                      <button
                        key={priority}
                        type="button"
                        onClick={() =>
                          setEditDraft((prev) => ({
                            ...prev,
                            priority,
                          }))
                        }
                        className={`rounded-lg border px-3 py-2 text-sm font-bold ${
                          editDraft.priority === priority
                            ? "border-red-500/50 bg-red-500/20 text-red-300"
                            : "border-slate-700 bg-slate-950 text-slate-400 hover:bg-slate-800"
                        }`}
                      >
                        {priority === "urgente" ? "Urgente" : "Normal"}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Empresa que solicita
                  </span>
                  <input
                    value={editDraft.solicitanteEmpresa}
                    onChange={(event) =>
                      setEditDraft((prev) => ({ ...prev, solicitanteEmpresa: event.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Autorización o cita
                  </span>
                  <input
                    value={editDraft.solicitanteAutorizacion}
                    onChange={(event) =>
                      setEditDraft((prev) => ({ ...prev, solicitanteAutorizacion: event.target.value }))
                    }
                    placeholder="Nº de autorización o de cita"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Persona que solicita · teléfono
                  </span>
                  <div className="flex gap-2">
                    <input
                      value={editDraft.solicitanteNombre}
                      onChange={(event) =>
                        setEditDraft((prev) => ({ ...prev, solicitanteNombre: event.target.value }))
                      }
                      placeholder="Nombre"
                      className="w-1/2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                    />
                    <input
                      value={editDraft.solicitanteTelefono}
                      onChange={(event) =>
                        setEditDraft((prev) => ({ ...prev, solicitanteTelefono: event.target.value }))
                      }
                      placeholder="Teléfono"
                      className="w-1/2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                    />
                  </div>
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Cliente (empresa del servicio)
                  </span>
                  <input
                    value={editDraft.customerName}
                    onChange={(event) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        customerName: event.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Telefono WhatsApp
                  </span>
                  <input
                    value={editDraft.customerPhone}
                    onChange={(event) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        customerPhone: event.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                {knownPlaces.length > 0 && (
                  <label className="block md:col-span-2">
                    <span className="mb-1 block text-xs font-semibold text-slate-400">📍 Lugar conocido</span>
                    <select
                      defaultValue=""
                      onChange={(e) => { applyKnownPlaceToDraft(e.target.value, true); e.target.value = ""; }}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                    >
                      <option value="">— Elegir lugar conocido —</option>
                      {knownPlaces.map((p) => (
                        <option key={p.id} value={p.id}>{p.nombre}{p.clientName ? ` · ${p.clientName}` : ""}</option>
                      ))}
                    </select>
                  </label>
                )}

                <label className="block md:col-span-2">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Direccion
                  </span>
                  <input
                    value={editDraft.address}
                    onChange={(event) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        address: event.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                <label className="block md:col-span-2">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Enlace Google Maps
                  </span>
                  <input
                    value={editDraft.googleMapsUrl}
                    onChange={(event) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        googleMapsUrl: event.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                <div className="md:col-span-2">
                  <div className="grid gap-2 md:grid-cols-2">
                    <button
                      type="button"
                      onClick={handleGeocodeEdit}
                      disabled={geocodingEdit}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-2 text-sm font-bold text-blue-300 hover:bg-blue-500/25 disabled:opacity-50"
                    >
                      <LocateFixed className="h-4 w-4" />
                      {geocodingEdit ? "Geocodificando..." : "Geocodificar dirección"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setMapPickerTarget("edit")}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2 text-sm font-bold text-red-300 hover:bg-red-500/25"
                    >
                      <MapPin className="h-4 w-4" />
                      Marcar en mapa
                    </button>
                  </div>
                  {geocodeEditError && (
                    <div className="mt-1 text-xs font-bold text-red-600">{geocodeEditError}</div>
                  )}
                </div>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Latitud
                  </span>
                  <input
                    value={editDraft.latitude}
                    onChange={(event) =>
                    {
                      setEditDraft((prev) => ({
                        ...prev,
                        latitude: event.target.value,
                      }));
                      setFuenteUbicacion((f) => ({ ...f, edicion: "escritas a mano" }));
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Longitud
                  </span>
                  <input
                    value={editDraft.longitude}
                    onChange={(event) =>
                    {
                      setEditDraft((prev) => ({
                        ...prev,
                        longitude: event.target.value,
                      }));
                      setFuenteUbicacion((f) => ({ ...f, edicion: "escritas a mano" }));
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>
                <div className="md:col-span-2">
                  <OrigenCoordenadas fuente={editDraft.latitude.trim() || editDraft.longitude.trim() ? fuenteUbicacion.edicion : null} />
                </div>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Matricula camión
                  </span>
                  <input
                    value={editDraft.plate}
                    onChange={(event) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        plate: event.target.value.toUpperCase(),
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm uppercase text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Matrícula remolque
                  </span>
                  <input
                    value={editDraft.plateRemolque}
                    onChange={(event) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        plateRemolque: event.target.value.toUpperCase(),
                      }))
                    }
                    placeholder="Opcional"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm uppercase text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                {/* Solo hace falta cuando la forma no dice el país (una francesa
                    y una italiana son iguales). Decide cómo se dibuja la placa. */}
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    País de la matrícula
                  </span>
                  <div className="flex items-center gap-2">
                    <select
                      value={editDraft.paisMatricula ?? ""}
                      onChange={(event) => setEditDraft((prev) => ({ ...prev, paisMatricula: event.target.value }))}
                      className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-orange-500"
                    >
                      <option value="">Automático</option>
                      {PAISES_MATRICULA.map((pais) => <option key={pais.codigo} value={pais.codigo}>{pais.codigo} · {pais.nombre}</option>)}
                      <option value={FUERA_UE}>Fuera de la UE</option>
                    </select>
                    {editDraft.plate.trim() && <Matricula plate={editDraft.plate} pais={editDraft.paisMatricula} />}
                  </div>
                </label>

                <label className="flex items-center gap-2 pt-1">
                  <input
                    type="checkbox"
                    checked={editDraft.esRemolque}
                    onChange={(event) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        esRemolque: event.target.checked,
                      }))
                    }
                    className="h-4 w-4"
                  />
                  <span className="text-xs font-bold text-slate-600">
                    Asistencia al remolque (la matrícula del remolque será la principal)
                  </span>
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Vehiculo cliente
                  </span>
                  <input
                    value={editDraft.vehicleDescription}
                    onChange={(event) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        vehicleDescription: event.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Operario
                  </span>
                  <select
                    value={editDraft.assignedTechName}
                    onChange={(event) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        assignedTechName: event.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  >
                    <option value="">Sin asignar</option>
                    {editAssignableTechs.map((tech) => (
                      <option key={tech.name} value={tech.name}>
                        {etiquetaTecnico(tech)}
                      </option>
                    ))}
                  </select>
                  {avisoDeCola(editDraft.assignedTechName, editingAssistance?.id ?? null) && (
                    <span className="mt-1 block rounded-lg bg-amber-500/10 px-2 py-1.5 text-xs text-amber-300">
                      {avisoDeCola(editDraft.assignedTechName, editingAssistance?.id ?? null)}
                    </span>
                  )}
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Furgoneta
                  </span>
                  <select
                    value={editDraft.assignedVehicleName}
                    onChange={(event) =>
                      applyVehicleToEditDraft(event.target.value)
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  >
                    <option value="">Sin asignar</option>
                    {activeVehicles.map((vehicle) => (
                      <option key={vehicle.id} value={vehicle.name}>
                        {getVehicleLabel(vehicle)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block md:col-span-2">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Furgoneta Webfleet
                  </span>
                  {webfleetVehicles.length > 0 ? (
                    <select
                      value={editDraft.webfleetVehicleId}
                      onChange={(event) =>
                        setEditDraft((prev) => ({
                          ...prev,
                          webfleetVehicleId: event.target.value,
                        }))
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                    >
                      <option value="">Sin asignar</option>
                      {webfleetVehicles.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={editDraft.webfleetVehicleId}
                      onChange={(event) =>
                        setEditDraft((prev) => ({
                          ...prev,
                          webfleetVehicleId: event.target.value,
                        }))
                      }
                      placeholder="ID Webfleet"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                    />
                  )}
                </label>

                <label className="block md:col-span-2">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Enlace privado cliente
                  </span>
                  <div className="flex gap-2">
                    <input
                      value={getTrackingUrl(editingAssistance)}
                      readOnly
                      className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm font-semibold text-slate-300"
                    />
                    <button
                      type="button"
                      onClick={() => copyTrackingLink(editingAssistance)}
                      className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-2 text-sm font-bold text-blue-300 hover:bg-blue-500/25"
                    >
                      <Copy className="h-4 w-4" />
                      Copiar
                    </button>
                  </div>
                </label>

                <label className="flex items-center gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 md:col-span-2">
                  <input
                    type="checkbox"
                    checked={editDraft.sendTrackingWhatsapp}
                    onChange={(event) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        sendTrackingWhatsapp: event.target.checked,
                      }))
                    }
                    className="accent-emerald-500"
                  />
                  <span className="text-sm font-bold text-emerald-300">
                    Enviar WhatsApp con enlace privado al guardar
                  </span>
                </label>

                <label className="block md:col-span-2">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Descripción de la avería
                  </span>
                  <textarea
                    value={editDraft.descripcionAveria}
                    onChange={(event) =>
                      setEditDraft((prev) => ({ ...prev, descripcionAveria: event.target.value }))
                    }
                    rows={2}
                    className="w-full resize-none rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                <label className="block md:col-span-2">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Trabajos a realizar (instrucciones para el técnico)
                  </span>
                  <textarea
                    value={editDraft.trabajosARealizar}
                    onChange={(event) =>
                      setEditDraft((prev) => ({ ...prev, trabajosARealizar: event.target.value }))
                    }
                    rows={2}
                    className="w-full resize-none rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>

                <div className="rounded-lg border border-slate-700 bg-slate-900/50 p-3 md:col-span-2">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wide text-slate-300">
                      Subcontratación
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Taller externo que hace el trabajo
                    </span>
                  </div>
                  <SelectorSubcontrata valor={editSubcontrata} onChange={setEditSubcontrata} />
                </div>

                {/* Lo que TyreControl sabe de esta matrícula. Solo aparece si
                    el vehículo está allí; si no, no se pinta nada, porque un
                    aviso permanente de «no encontrado» es ruido que se aprende
                    a ignorar. Solo lectura: no hay nada que tocar desde aquí. */}
                {editingAssistance?.plate && (
                  <div className="md:col-span-2">
                    <TyreControlVehiculo
                      plate={editingAssistance.plate}
                      modo="resumen"
                      assistanceId={editingAssistance.id}
                      editable
                    />
                  </div>
                )}
                {/* F1-1: tractora y remolque con su empresa de TyreControl. No se pinta si la llave está apagada. */}
                {editingAssistance && (editingAssistance.plate || editingAssistance.plateRemolque) && (
                  <div className="md:col-span-2">
                    <VinculosTyreControl assistanceId={editingAssistance.id} />
                  </div>
                )}
                {/* F2-1: plano real de ruedas de los vehículos vinculados. Solo con TC_RUEDAS=1 (si no, la ruta da 404 y no se pinta). */}
                {editingAssistance && (editingAssistance.plate || editingAssistance.plateRemolque) && (
                  <div className="min-w-0 md:col-span-2">
                    <RuedasTyreControl assistanceId={editingAssistance.id} />
                  </div>
                )}
                {/* F2-8: sincronización con TyreControl de las operaciones de ruedas. Solo con TC_RUEDAS_COLA=1 (si no, 404 y no se pinta). */}
                {editingAssistance && (editingAssistance.plate || editingAssistance.plateRemolque) && (
                  <div className="min-w-0 md:col-span-2">
                    <SincronizacionRuedas assistanceId={editingAssistance.id} />
                  </div>
                )}

                {/* Las valoraciones de esta asistencia. Como la tarjeta de
                    TyreControl, no se pinta nada si no hay encuestas: hoy la
                    inmensa mayoría no las tendrá, y una tarjeta vacía en cada
                    expediente es ruido en la pantalla que más se mira. */}
                {editingAssistance && (
                  <div className="md:col-span-2">
                    <SatisfactionSummaryCard assistanceId={editingAssistance.id} />
                  </div>
                )}

                {/* Subcontratar a otra PLATAFORMA es distinto de mandarlo a un
                    taller: allí se abre un expediente aparte, con sus estados
                    y su facturación. Por eso va en su propio bloque. */}
                {editingAssistance && (
                  <div className="md:col-span-2">
                    <SubcontratacionExterna assistanceId={editingAssistance.id} />
                  </div>
                )}

                {/* El historial va aquí, junto a la subcontratación: cuando algo
                    no cuadra, lo primero que se mira es qué pasó y cuándo. */}
                {/* El expediente va ANTES del historial: al abrir una asistencia
                    cerrada, lo primero que se quiere saber es si falta algo por
                    cobrar, no la cronología. */}
                {editingAssistance && (
                  <div className="md:col-span-2">
                    <ExpedienteAdministrativo assistanceId={editingAssistance.id} />
                  </div>
                )}

                {/* El correo va pegado al expediente: casi siempre se abre
                    para pedir lo que falta, y lo que falta está justo arriba. */}
                {editingAssistance && (
                  <div className="md:col-span-2">
                    <CorreoExpediente assistanceId={editingAssistance.id} />
                  </div>
                )}

                {/* Mobilink Driver: lo que el conductor manda por su enlace,
                    justo antes del historial donde queda anotado. */}
                {DRIVER_UI && editingAssistance && (
                  <div className="md:col-span-2">
                    <DatosConductor sistema="assist" expedienteId={editingAssistance.id} />
                  </div>
                )}

                {editingAssistance && (
                  <div className="md:col-span-2">
                    <TimelineAsistencia assistanceId={editingAssistance.id} />
                  </div>
                )}

                {/* Los kilómetros que dice el rastro del móvil del técnico:
                    el mismo cálculo que usa Assist Central Pro. */}
                {editingAssistance && (
                  <div className="md:col-span-2">
                    <KilometrosDelRastro
                      assistanceId={editingAssistance.id}
                      serviceKm={(editingAssistance as any).serviceKm ?? null}
                    />
                  </div>
                )}

                <label className="block md:col-span-2">
                  <span className="mb-1 block text-xs font-semibold text-slate-400">
                    Observaciones
                  </span>
                  <textarea
                    value={editDraft.notes}
                    onChange={(event) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        notes: event.target.value,
                      }))
                    }
                    rows={3}
                    className="w-full resize-none rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                  />
                </label>
              </div>

              {editError && (
                <div className="mt-4 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2 text-sm font-semibold text-red-300">
                  {editError}
                </div>
              )}
            </div>

            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-700 px-5 py-4">
              <button
                type="button"
                onClick={closeEditor}
                className="rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-bold text-slate-200 hover:bg-slate-700"
              >
                Cancelar
              </button>

              <button
                type="button"
                onClick={handleUpdate}
                disabled={savingEdit}
                className="inline-flex items-center gap-2 rounded-lg bg-orange-600 px-4 py-2 text-sm font-bold text-white hover:bg-orange-500 disabled:opacity-60"
              >
                <Save className="h-4 w-4" />
                {savingEdit ? "Guardando..." : "Guardar cambios"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal fotos y firma */}
      {photosAssistance && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-slate-700 bg-slate-800 text-slate-100 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-700 px-5 py-4">
              <div className="flex items-center gap-3">
                <div className="flex items-center justify-center px-1">
                  <img src="/logo_horizontal.png" alt="Mobilink Assist" className="h-12" />
                </div>
                <div>
                  <div className="text-sm font-bold uppercase text-slate-500">
                    Fotos y firma
                  </div>
                  <div className="font-bold text-slate-100">
                    #{photosAssistance.id} · {etiquetaMatricula(photosAssistance)}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPhotosAssistance(null)}
                className="rounded-full p-2 hover:bg-slate-700"
              >
                <X className="h-5 w-5 text-slate-400" />
              </button>
            </div>

            <div className="overflow-y-auto p-5">
              {photosAssistance.plateMismatch && (
                <div className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-sm font-bold text-amber-300">
                  ⚠️ La matrícula leída por IA en la foto no coincide con la matrícula
                  registrada ({photosAssistance.plate || "sin matrícula"}). Revísalo.
                </div>
              )}
              {photosLoading ? (
                <div className="py-12 text-center text-sm font-bold text-slate-400">
                  Cargando fotos...
                </div>
              ) : photos.length === 0 ? (
                <div className="py-12 text-center text-sm font-bold text-slate-400">
                  Sin fotos adjuntas
                </div>
              ) : (
                <div className="space-y-6">
                  {agruparAdjuntos(photos).map(({ clave, label, group }) => (
                    <div key={clave}>
                      <div className="mb-2 text-xs font-black uppercase tracking-wide text-slate-500">
                        {label}
                      </div>
                      <div className="grid gap-2 grid-cols-2 sm:grid-cols-3">
                        {group.map((file: any) => (
                          <button
                            key={file.id}
                            type="button"
                            onClick={() => setLightboxUrl(file.url)}
                            className="overflow-hidden rounded-lg border border-slate-700 hover:opacity-90"
                          >
                            <img
                              src={file.url}
                              alt={label}
                              className="h-32 w-full object-cover"
                            />
                            {file.detectedPlate && (
                              <div className="bg-slate-900 px-2 py-1 text-center text-xs font-black text-white">
                                IA: {file.detectedPlate}
                              </div>
                            )}
                            {/* Quién más ve esto. Solo se avisa de lo que sale
                                de casa: marcar como «interno» lo que ya es
                                interno sería ruido en todas las fotos. */}
                            {(file.visibilidad === "compartido" || file.visibilidad === "cliente") && (
                              <div className="bg-slate-900/80 px-2 py-0.5 text-center text-[10px] font-bold text-amber-300">
                                {file.visibilidad === "cliente" ? "va al cliente" : "compartida"}
                              </div>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal enviar informe */}
      {reportAssistance && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="flex max-h-[90vh] w-full max-w-md flex-col rounded-2xl border border-slate-700 bg-slate-800 text-slate-100 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-700 px-5 py-4">
              <div className="flex items-center gap-3">
                <div className="flex items-center justify-center px-1">
                  <img src="/logo_horizontal.png" alt="Mobilink Assist" className="h-12" />
                </div>
                <div>
                  <div className="text-sm font-bold uppercase text-slate-500">
                    Enviar informe
                  </div>
                  <div className="font-bold text-slate-100">
                    #{reportAssistance.id} · {etiquetaMatricula(reportAssistance)}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReportAssistance(null)}
                className="rounded-full p-2 hover:bg-slate-700"
              >
                <X className="h-5 w-5 text-slate-400" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <label className="flex items-center gap-3 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2">
                <input
                  type="checkbox"
                  checked={reportChannels.whatsapp}
                  onChange={(e) =>
                    setReportChannels((prev) => ({ ...prev, whatsapp: e.target.checked }))
                  }
                  className="accent-red-500"
                />
                <Send className="h-4 w-4 text-emerald-400" />
                <span className="text-sm font-bold text-slate-200">
                  WhatsApp ({reportAssistance.customerPhone || "sin teléfono"})
                </span>
              </label>

              <label className="flex items-center gap-3 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2">
                <input
                  type="checkbox"
                  checked={reportChannels.email}
                  onChange={(e) =>
                    setReportChannels((prev) => ({ ...prev, email: e.target.checked }))
                  }
                  className="accent-red-500"
                />
                <Mail className="h-4 w-4 text-indigo-400" />
                <span className="text-sm font-bold text-slate-200">Email</span>
              </label>

              {reportChannels.email && (
                <input
                  type="email"
                  placeholder="cliente@email.com"
                  value={reportEmail}
                  onChange={(e) => setReportEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500/40"
                />
              )}

              {reportFeedback && (
                <div className="text-sm font-bold text-slate-300">{reportFeedback}</div>
              )}

              <button
                type="button"
                onClick={handleSendReport}
                disabled={sendingReport}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-orange-600 px-4 py-2 text-sm font-bold text-white hover:bg-orange-500 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {sendingReport ? "Enviando..." : "Enviar informe"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal ubicación en vivo */}
      {mapAssistance && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-slate-700 bg-slate-800 text-slate-100 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-700 px-5 py-4">
              <div className="flex items-center gap-3">
                <div className="flex items-center justify-center px-1">
                  <img src="/logo_horizontal.png" alt="Mobilink Assist" className="h-12" />
                </div>
                <div>
                  <div className="text-sm font-bold uppercase text-slate-500">
                    Ubicación en vivo
                  </div>
                  <div className="font-bold text-slate-100">
                    #{mapAssistance.id} · {etiquetaMatricula(mapAssistance)}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMapAssistance(null)}
                className="rounded-full p-2 hover:bg-slate-700"
              >
                <X className="h-5 w-5 text-slate-400" />
              </button>
            </div>

            <div className="p-5">
              {mapAssistance.latitude != null && mapAssistance.longitude != null ? (
                <>
                  <RoadsideMap
                    assistanceLat={mapAssistance.latitude}
                    assistanceLng={mapAssistance.longitude}
                    vehicleLat={livePos?.lat ?? mapAssistance.operatorLat ?? null}
                    vehicleLng={livePos?.lng ?? mapAssistance.operatorLng ?? null}
                    vehiclePlate={
                      vehicles.find(
                        (v) => v.webfleetVehicleId && v.webfleetVehicleId === mapAssistance.webfleetVehicleId
                      )?.plate || null
                    }
                    workshopLat={mapAssistance.status === "en_camino_base" ? workshopCoords?.lat : null}
                    workshopLng={mapAssistance.status === "en_camino_base" ? workshopCoords?.lng : null}
                  />

                  {/* Panel velocidad / km restantes / ETA */}
                  <div className="mt-3 grid grid-cols-3 gap-2">
                    <div className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-center">
                      <div className="text-[10px] font-bold uppercase text-slate-500">Velocidad</div>
                      <div className="text-lg font-black text-slate-100">
                        {livePos?.speedKmh != null ? `${Math.round(livePos.speedKmh)}` : "-"}
                        <span className="text-xs font-bold text-slate-500"> km/h</span>
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-center">
                      <div className="text-[10px] font-bold uppercase text-slate-500">
                        {livePos?.destino === "taller" ? "Faltan (taller)" : "Faltan"}
                      </div>
                      <div className="text-lg font-black text-slate-100">
                        {livePos?.etaKm ?? mapAssistance.etaKm ?? "-"}
                        <span className="text-xs font-bold text-slate-500"> km</span>
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-center">
                      <div className="text-[10px] font-bold uppercase text-slate-500">Llegada en</div>
                      <div className="text-lg font-black text-slate-100">
                        {(livePos?.etaMinutos ?? mapAssistance.etaMinutos) != null
                          ? `${livePos?.etaMinutos ?? mapAssistance.etaMinutos}`
                          : "-"}
                        <span className="text-xs font-bold text-slate-500"> min</span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-2 text-xs font-bold text-slate-500">
                    {mapAssistance.status === "en_camino_base" && (
                      <span className="mr-2 rounded-full bg-teal-500/20 px-2 py-0.5 text-teal-300">🚐 Vuelta al taller</span>
                    )}
                    {livePos?.fuente && (
                      <span
                        className={`mr-2 rounded-full px-2 py-0.5 ${
                          livePos.fuente === "tablet"
                            ? "bg-amber-500/20 text-amber-300"
                            : "bg-blue-500/20 text-blue-300"
                        }`}
                        title={
                          livePos.fuente === "tablet"
                            ? "Webfleet no da posición reciente: se usa el GPS de la tablet del operario"
                            : "GPS de la furgoneta (Webfleet)"
                        }
                      >
                        {livePos.fuente === "tablet" ? "📱 Posición: tablet del operario" : "📡 Posición: Webfleet"}
                      </span>
                    )}
                    {livePos?.antigua && livePos.posicionAtMs != null && (
                      <span className="mr-2 rounded-full bg-red-500/20 px-2 py-0.5 text-red-300">
                        ⚠ Última posición de las {new Date(livePos.posicionAtMs).toLocaleTimeString()}
                      </span>
                    )}
                    {livePos
                      ? `Actualizado: ${new Date().toLocaleTimeString()}`
                      : "Obteniendo posición…"}
                  </div>
                </>
              ) : (
                <div className="py-12 text-center text-sm font-bold text-slate-400">
                  Sin coordenadas de la asistencia
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {DRIVER_UI && conductorDe && (
        <div className="fixed inset-0 z-[1100] flex items-start justify-center overflow-y-auto bg-black/60 p-4" onClick={() => setConductorDe(null)}>
          <div className="w-full max-w-3xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between text-slate-100">
              <span className="font-black">Asistencia #{conductorDe.id}{conductorDe.customerName ? ` · ${conductorDe.customerName}` : ""}</span>
              <button type="button" onClick={() => setConductorDe(null)} className="rounded-lg bg-slate-800 px-3 py-1.5 text-sm font-bold">Cerrar</button>
            </div>
            <DatosConductor sistema="assist" expedienteId={conductorDe.id} />
          </div>
        </div>
      )}

      {movimientosDe && (
        <MovimientosFurgonetaModal
          assistanceId={movimientosDe.id}
          titulo={`Asistencia #${movimientosDe.id}${movimientosDe.customerName ? ` · ${movimientosDe.customerName}` : ""}`}
          conTablet={Boolean(movimientosDe.assignedTechName)}
          onClose={() => setMovimientosDe(null)}
        />
      )}

      {/* Modal Back Office */}
      {backofficeAssistance && (
        <RoadsideBackofficeModal
          assistance={backofficeAssistance}
          onClose={() => setBackofficeAssistance(null)}
        />
      )}

      {/* Modal gestión de Lugares Conocidos */}
      {showPlacesManager && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-10">
          <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-800 text-slate-100 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-700 px-5 py-4">
              <div className="flex items-center gap-3">
                <div className="flex items-center justify-center px-1">
                  <img src="/logo_horizontal.png" alt="Mobilink Assist" className="h-12" />
                </div>
                <h2 className="text-lg font-bold text-slate-100">📍 Lugares conocidos</h2>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPlaceMapTarget("new")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-sm font-bold text-red-300 hover:bg-red-500/25"
                >
                  <MapPin className="h-4 w-4" /> Nueva base
                </button>
                <button type="button" onClick={() => setShowPlacesManager(false)} className="rounded-full p-1 hover:bg-slate-700">
                  <X className="h-5 w-5 text-slate-400" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              {knownPlaces.length === 0 ? (
                <div className="py-10 text-center text-sm font-bold text-slate-400">
                  Aún no hay lugares. Crea la primera base con «Nueva base» o se crean solos cuando el operario llega a un punto nuevo.
                </div>
              ) : (
                <div className="space-y-2">
                  {knownPlaces.map((p) => (
                    <div key={p.id} className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <input
                          defaultValue={p.nombre}
                          onBlur={async (e) => {
                            const nombre = e.target.value.trim();
                            if (nombre && nombre !== p.nombre) {
                              await updateKnownPlace(p.id, { nombre });
                              setKnownPlaces((prev) => prev.map((x) => x.id === p.id ? { ...x, nombre } : x));
                            }
                          }}
                          className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-sm font-bold text-slate-100 outline-none focus:border-red-500"
                        />
                        <div className="mt-1 text-xs text-slate-500">
                          {p.tipo}{p.direccion ? ` · ${p.direccion}` : ""}{p.clientName ? ` · ${p.clientName}` : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPlaceMapTarget(p)}
                        title="Editar la base: nombre, tipo, cliente, dirección y posición en el mapa"
                        className="shrink-0 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-bold text-sky-300 hover:bg-sky-500/25"
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!confirm(`¿Eliminar "${p.nombre}"?`)) return;
                          await deleteKnownPlace(p.id);
                          setKnownPlaces((prev) => prev.filter((x) => x.id !== p.id));
                        }}
                        className="shrink-0 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-xs font-bold text-red-300 hover:bg-red-500/25"
                      >
                        Eliminar
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Marcar la posición de la asistencia en el mapa */}
      {mapPickerTarget && (
        <LocationPickerModal
          initialLat={
            mapPickerTarget === "create"
              ? (parseFloat(draft.latitude) || null)
              : (parseFloat(editDraft.latitude) || null)
          }
          initialLng={
            mapPickerTarget === "create"
              ? (parseFloat(draft.longitude) || null)
              : (parseFloat(editDraft.longitude) || null)
          }
          initialQuery={
            mapPickerTarget === "create"
              ? (draft.googleMapsUrl.trim() || draft.address.trim())
              : (editDraft.googleMapsUrl.trim() || editDraft.address.trim())
          }
          onClose={() => setMapPickerTarget(null)}
          onPick={(lat, lng, direccion) => {
            setFuenteUbicacion((f) => ({ ...f, [mapPickerTarget === "create" ? "alta" : "edicion"]: "marcada en el mapa" }));
            if (mapPickerTarget === "create") {
              setDraft((prev) => ({
                ...prev,
                latitude: String(lat),
                longitude: String(lng),
                // Solo se rellena la dirección si estaba vacía (no pisamos lo escrito)
                address: prev.address.trim() ? prev.address : (direccion ?? prev.address),
              }));
            } else {
              setEditDraft((prev) => ({
                ...prev,
                latitude: String(lat),
                longitude: String(lng),
                address: prev.address.trim() ? prev.address : (direccion ?? prev.address),
              }));
            }
          }}
        />
      )}

      {/* Alta/edición de base con pin en el mapa */}
      {placeMapTarget && (
        <KnownPlaceMapModal
          place={placeMapTarget === "new" ? null : placeMapTarget}
          onClose={() => setPlaceMapTarget(null)}
          onSaved={(saved) => {
            setKnownPlaces((prev) => {
              const existe = prev.some((x) => x.id === saved.id);
              return existe
                ? prev.map((x) => (x.id === saved.id ? saved : x))
                : [saved, ...prev];
            });
          }}
        />
      )}

      {/* Modal Back Office en creación (borrador) */}
      {showNewBackoffice && (
        <RoadsideBackofficeModal
          draftMode
          initialData={(draft.backoffice as BackofficeData) ?? {}}
          onClose={() => setShowNewBackoffice(false)}
          onSaveDraft={(data) =>
            setDraft((prev) => ({ ...prev, backoffice: data as Record<string, unknown> }))
          }
        />
      )}

      {/* Lightbox */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90 p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <img
            src={lightboxUrl}
            alt="Foto ampliada"
            className="max-h-full max-w-full rounded-lg object-contain"
          />
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="absolute right-4 top-4 rounded-full bg-white/20 p-2 hover:bg-white/30"
          >
            <X className="h-6 w-6 text-white" />
          </button>
        </div>
      )}
    </div>
  );
}
