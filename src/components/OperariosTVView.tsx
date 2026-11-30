// @ts-nocheck — maintenance functions kept for future re-activation (UI removed in v2.2.10)
import { apiFetch } from "../modules/apiFetch";
import Matricula from "./Matricula";
import { useEffect, useRef, useState } from "react";
import { useAjustesWorkplanner } from "../modules/ajustesWorkplannerApi";
import { fraseDeAviso, nuevasAsignaciones } from "../modules/sonidoAsignacion";
import { activarSonido, decir, sonarTono, sonidoActivado } from "../modules/sonidoTv";
import { formatoEntradaParte, resumenTarjeta } from "../modules/tarjetaTrabajo";
import PuntoEnCola from "./PuntoEnCola";
import SeguimientoAsistenciaCard from "./SeguimientoAsistenciaCard";
import SeguimientoOtfCard from "./SeguimientoOtfCard";
import AvisosTrabajoChips from "./AvisosTrabajoChips";
import { tieneSeguimiento } from "../modules/seguimientoEnTarjeta";
import { matriculaDeFurgoneta, type FurgonetaConocida } from "../modules/furgonetaDelTrabajo";
import { nombreConPapel, papelDelOperario } from "../modules/papelDelOperario";
import {
  chipDeSituacion,
  claseDeSituacion,
  emojiDeSituacion,
  situacionDeTecnico,
  type SituacionTecnico,
} from "../modules/colorEstadoTecnico";
import { horaDeRecepcion, type RecepcionVehiculo } from "../modules/recepcionVehiculo";
import { ETIQUETA_ASISTENCIA_EN_CURSO } from "../modules/asistenciaEnCurso";
import { FLUJO_SALIDA, destinoDeSalida, esSalida, etiquetaDeMotivo } from "../modules/salidasTaller";
import { ETIQUETA_OTF, otfDelTecnico, otfsEnCurso, progresoDeOtf, textoDeOtf, type OtfEnPantalla } from "../modules/otfEnPantalla";
import { getAdminHeaders } from "../modules/adminHeaders";

type AreaKey = "camion" | "movil" | "tacografo" | "turismo" | "mecanica";

type TemplateKey = "alineacion_camion" | "pinchazo_camion";

type JobForOperarios = {
  id: number;
  plate: string;
  status: string;
  area: AreaKey;
  assignedNames?: string[];
  template?: TemplateKey | null;
  quickEntryLabel?: string | null;
  quickEntryMode?: string | null;
  reason?: string;
  createdAtMs?: number | string | null;
  startedAtMs?: number | string | null;
  closedAtMs?: number | string | null;
  workedAccumulatedMinutes?: number | null;
  pausedAccumulatedMinutes?: number | null;
  pausedAtMs?: number | string | null;
  linkedGroupId?: string | null;
  linkedOrder?: 1 | 2 | null;
  /** Furgoneta del trabajo móvil, para ponerla al lado del operario. */
  assignedVehicleId?: number | null;
  dependsOnJobId?: number | null;
  blockedReason?: string | null;
  includedTasks?: {
    id: string;
    label: string;
    area: AreaKey;
    source: "quickTemplate" | "customExtra";
    templateKey?: string | null;
    standardMinutes?: number | null;
    quantity?: number | null;
    unitMinutes?: number | null;
  }[];
  quantity?: number | null;
  ptNumero?: string | null;
  ptEntradaMs?: number | string | null;
  materiales?: {
    descripcion: string;
    unidades: number;
  }[] | null;
};

type TechForOperarios = {
  name: string;
  status: string;
  currentJobId?: number | null;
  avatar?: string | null;
  currentRoadsideAssistanceId?: number | null;
};

type RoadsideAssistanceForOperarios = {
  id: number;
  plate?: string | null;
  customerName?: string | null;
  status: string;
  assignedTechName?: string | null;
  etaMinutos?: number | null;
  etaKm?: string | null;
  /** Con token se pinta el seguimiento (aviso, mapa y pasos) dentro de la tarjeta. */
  trackingToken?: string | null;
  sinSeguimiento?: boolean | null;
  /** Furgoneta con la que ha salido, para ponerla al lado del operario. */
  assignedVehicleName?: string | null;
  /** Salida de taller (repartir, buscar recambios…) en vez de asistencia. */
  tipo?: string | null;
  motivo?: string | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

// Qué asistencias siguen en curso y cómo se llaman: src/modules/asistenciaEnCurso.ts.
const ROADSIDE_STATUS_LABELS = ETIQUETA_ASISTENCIA_EN_CURSO;

type OperationLabelJob = Pick<
  JobForOperarios,
  "template" | "area" | "quickEntryLabel"
>;

type Props = {
  jobs: JobForOperarios[];
  techs: TechForOperarios[];
  roadsideAssistances?: RoadsideAssistanceForOperarios[];
  /** Las furgonetas del taller, para pasar de id o nombre a matrícula. */
  vehicles?: FurgonetaConocida[];
  finishJob: (jobId: number) => void;
  moveJobToStandBy: (jobId: number) => void;
  getOperationLabel: (job: OperationLabelJob) => string;
  onBack: () => void;
  /** Texto del botón de volver. Dentro de WorkPlanner vuelve a Operativo 2. */
  etiquetaVolver?: string;
  onGoWorkshopScreen?: () => void;
  canGoBack?: boolean;
  onLogout?: () => void;
  /**
   * Lo que todavía no es trabajo pero ya se ve venir: vehículos recibidos con
   * la APK sin validar, y citas de hoy que aún no han llegado. En Operativo 2
   * se actúa sobre ellos; aquí solo se enseñan, que es una pantalla de TV.
   */
  recepcionesPendientes?: RecepcionVehiculo[];
  agendados?: CitaAgendadaParaTV[];
};

export type CitaAgendadaParaTV = {
  id: number;
  startTime?: string | null;
  plate?: string | null;
  templateLabel?: string | null;
  area?: string | null;
  customerName?: string | null;
};

type MaintenanceTaskType = "en_taller" | "fuera_taller";

type AssignedMaintenanceTaskStatus =
  | "pendiente"
  | "finalizada"
  | "interrumpida";

type MaintenanceTask = {
  id: string;
  label: string;
  type: MaintenanceTaskType;
};

type AssignedMaintenanceTask = {
  id: string;
  taskId: string;
  taskLabel: string;
  taskType: MaintenanceTaskType;
  techName: string;
  assignedAtMs: number;
  status: AssignedMaintenanceTaskStatus;
  statusChangedAtMs?: number | null;
};

const DEFAULT_MAINTENANCE_TASKS: MaintenanceTask[] = [
  {
    id: "limpieza_zona_trabajo",
    label: "Limpieza zona trabajo",
    type: "en_taller",
  },
  {
    id: "ordenar_almacen",
    label: "Ordenar almacén",
    type: "en_taller",
  },
  {
    id: "revisar_herramientas",
    label: "Revisar herramientas",
    type: "en_taller",
  },
  {
    id: "cargar_baterias",
    label: "Cargar baterías",
    type: "en_taller",
  },
  {
    id: "revisar_compresor",
    label: "Revisar compresor",
    type: "en_taller",
  },
  {
    id: "recoger_material_fuera",
    label: "Recoger material fuera",
    type: "fuera_taller",
  },
];

const API_BASE = import.meta.env.PROD ? "" : "http://localhost:4000";

function normalizeTechStatus(status?: string) {
  return (status || "").toLowerCase().trim();
}

function normalizeTimestamp(value?: number | string | null) {
  if (value == null || value === "") return null;

  const numericValue = typeof value === "string" ? Number(value) : value;

  if (!Number.isFinite(numericValue)) return null;

  return numericValue;
}

function formatWorkedTime(minutes: number) {
  const safeMinutes = Math.max(0, Math.floor(minutes));
  const hours = Math.floor(safeMinutes / 60);
  const mins = safeMinutes % 60;

  if (hours <= 0) return `${mins} min`;

  return `${hours} h ${mins} min`;
}

function formatMaintenanceAssignedAt(value: number) {
  const date = new Date(value);

  return date.toLocaleString("es-ES", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatMaintenanceSyncTime(value: number | null) {
  if (!value) return "Sin sincronizar";

  return new Date(value).toLocaleTimeString("es-ES", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatMaintenanceElapsedTime(
  task: AssignedMaintenanceTask,
  nowMs: number
) {
  const endMs =
    task.status === "pendiente"
      ? nowMs
      : task.statusChangedAtMs ?? task.assignedAtMs;

  const elapsedMinutes = Math.max(
    0,
    Math.floor((endMs - task.assignedAtMs) / 60000)
  );

  return formatWorkedTime(elapsedMinutes);
}

function getMaintenanceTaskTypeLabel(type: MaintenanceTaskType) {
  if (type === "fuera_taller") return "Fuera de taller";

  return "En taller";
}

function getLiveWorkedMinutes(job: JobForOperarios, nowMs: number) {
  const baseMinutes = job.workedAccumulatedMinutes ?? 0;
  const startedAtMs = normalizeTimestamp(job.startedAtMs);

  if (!startedAtMs || job.status !== "activo") {
    return baseMinutes;
  }

  const liveMinutes = Math.floor((nowMs - startedAtMs) / 60000);

  return baseMinutes + Math.max(0, liveMinutes);
}

function getTechStatusLabel(status: string) {
  const normalized = normalizeTechStatus(status);

  if (normalized === "otro_taller") return "EN OTRO TALLER";
  if (normalized === "en_otro_taller") return "EN OTRO TALLER";
  if (normalized === "nodisponible") return "NO DISPONIBLE";
  if (normalized === "disponible") return "DISPONIBLE";
  if (normalized === "ocupado") return "OCUPADO";
  if (normalized === "vacaciones") return "VACACIONES";
  if (normalized === "baja") return "BAJA";
  if (normalized === "permiso") return "PERMISO";
  if (normalized === "supervisor") return "SUPERVISOR";
  if (normalized === "refuerzo") return "REFUERZO";
  if (normalized === "formacion") return "FORMACIÓN";

  return (status || "-").toUpperCase();
}

function getLinkedPhaseLabel(job: JobForOperarios) {
  if (!job.linkedGroupId && !job.linkedOrder && !job.dependsOnJobId) {
    return "";
  }

  if (job.linkedOrder === 1) {
    if (job.status === "validacion") return "1º pendiente de validar";
    if (job.status === "activo") return "1º en curso";
    if (job.status === "cerrado") return "1º finalizado";
    return "1º trabajo vinculado";
  }

  if (job.linkedOrder === 2) {
    if (job.status === "parado") return "2º bloqueado";
    if (job.status === "validacion") return "2º pendiente de validar";
    if (job.status === "activo") return "2º en curso";
    if (job.status === "espera") return "2º en cola";
    if (job.status === "cerrado") return "2º finalizado";
    return "2º trabajo vinculado";
  }

  return "Trabajo vinculado";
}

function getAreaClass(area: AreaKey) {
  if (area === "camion") return "bg-red-100 text-red-700";
  if (area === "movil") return "bg-amber-100 text-amber-700";
  if (area === "tacografo") return "bg-orange-100 text-orange-700";
  if (area === "turismo") return "bg-sky-100 text-sky-700";
  if (area === "mecanica") return "bg-emerald-100 text-emerald-700";

  return "bg-slate-100 text-slate-700";
}

function getTechInitials(name: string) {
  return name
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function getTechAvatarUrl(tech?: TechForOperarios | null) {
  if (!tech?.avatar) return "";

  if (tech.avatar.startsWith("http")) return tech.avatar;

  return `${API_BASE}${tech.avatar}`;
}

function getAssignedMaintenanceStatusLabel(
  status: AssignedMaintenanceTaskStatus
) {
  if (status === "finalizada") return "Finalizada";
  if (status === "interrumpida") return "Interrumpida";

  return "Pendiente";
}

function getAssignedMaintenanceStatusClass(
  status: AssignedMaintenanceTaskStatus
) {
  if (status === "finalizada") return "bg-emerald-100 text-emerald-700";
  if (status === "interrumpida") return "bg-sky-100 text-sky-700";

  return "bg-amber-100 text-amber-700";
}

/**
 * La matrícula de la furgoneta, en una etiqueta propia al lado de la del
 * operario: misma caja blanca y mismo tamaño de letra que el nombre, para
 * que desde la TV se lean igual. Sin furgoneta no pinta nada.
 */
function ChipFurgoneta({ matricula }: { matricula: string | null }) {
  if (!matricula) return null;
  return (
    <div
      title="Furgoneta"
      className="flex items-center gap-3 rounded-2xl bg-white px-3 py-2 shadow-sm"
    >
      <img src="/van-icon.png" alt="" className="h-8 w-auto" />
      <div className="font-mono text-2xl font-black tracking-wide">{matricula}</div>
    </div>
  );
}

function TechAvatar({
  tech,
  size = "normal",
  situacion,
}: {
  tech?: TechForOperarios | null;
  size?: "normal" | "large";
  /**
   * Si se pasa, la redonda enseña la cara del estado en vez de las iniciales.
   * Con foto no se sustituye: una cara que alguien reconoce vale más que un
   * icono, y el estado va de chapita en la esquina.
   */
  situacion?: SituacionTecnico;
}) {
  const imageUrl = getTechAvatarUrl(tech);
  const sizeClass = size === "large" ? "h-14 w-14 text-xl" : "h-9 w-9 text-sm";
  const emoji = situacion ? emojiDeSituacion(situacion) : "";

  if (imageUrl) {
    return (
      <span className="relative inline-flex shrink-0">
        <img
          src={imageUrl}
          alt={tech?.name || "Técnico"}
          className={`${sizeClass} rounded-full border border-white/70 object-cover shadow-sm`}
        />
        {emoji && (
          <span
            aria-hidden
            className="absolute -bottom-1 -right-1 rounded-full bg-white/90 px-0.5 text-[11px] leading-none shadow-sm"
          >
            {emoji}
          </span>
        )}
      </span>
    );
  }

  return (
    <div
      className={`${sizeClass} flex shrink-0 items-center justify-center rounded-full border border-white/70 bg-white/70 font-bold shadow-sm`}
    >
      {emoji ? (
        <span className={size === "large" ? "text-2xl" : "text-lg"} aria-hidden>
          {emoji}
        </span>
      ) : (
        getTechInitials(tech?.name || "?")
      )}
    </div>
  );
}

function SmallJobCard({
  job,
  techs,
  getOperationLabel,
  enCola = false,
}: {
  job: JobForOperarios;
  techs: TechForOperarios[];
  getOperationLabel: (job: OperationLabelJob) => string;
  /** En la cola lleva el punto rojo que late: alguien está esperando. */
  enCola?: boolean;
}) {
  const assignedNames = job.assignedNames || [];
  const linkedPhaseLabel = getLinkedPhaseLabel(job);

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-3">
      <div className="mb-1 flex items-center gap-2">
        {enCola && <PuntoEnCola />}
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${getAreaClass(
            job.area
          )}`}
        >
          {job.area}
        </span>

        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">
          #{job.id}
        </span>
      </div>

      <div className="text-lg font-black text-slate-950">{job.plate ? <Matricula plate={job.plate} size="md" /> : "—"}</div>

      <div className="text-xs font-semibold text-slate-700">
        {getOperationLabel(job)}
      </div>

      {linkedPhaseLabel && (
        <div className="mt-1 inline-flex rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-black uppercase text-violet-700">
          {linkedPhaseLabel}
        </div>
      )}

      {job.includedTasks && job.includedTasks.length > 0 && (
        <div className="mt-2 rounded-xl border border-emerald-100 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
          + {job.includedTasks.map((task) => task.label).join(" + ")}
        </div>
      )}

      {assignedNames.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {assignedNames.map((name) => {
            const tech = techs.find((item) => item.name === name);

            return (
              <div
                key={name}
                className="flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold"
              >
                <TechAvatar tech={tech} />
                {name}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

async function fetchMaintenanceJson<T>(url: string, fallback: T): Promise<T> {
  try {
    const response = await apiFetch(`${API_BASE}${url}`);

    if (!response.ok) {
      return fallback;
    }

    return (await response.json()) as T;
  } catch {
    return fallback;
  }
}

async function sendMaintenanceJson<T>(
  url: string,
  options: RequestInit,
  fallback: T
): Promise<T> {
  try {
    const response = await apiFetch(`${API_BASE}${url}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });

    if (!response.ok) {
      return fallback;
    }

    return (await response.json()) as T;
  } catch {
    return fallback;
  }
}

async function deleteMaintenanceApi(url: string) {
  try {
    const response = await apiFetch(`${API_BASE}${url}`, {
      method: "DELETE",
    });

    return response.ok;
  } catch {
    return false;
  }
}

function saveMaintenanceTasksToLocalStorage(tasks: MaintenanceTask[]) {
  try {
    window.localStorage.setItem("maintenanceTasks", JSON.stringify(tasks));
  } catch {
    // No rompemos la pantalla si localStorage falla.
  }
}

function saveAssignedMaintenanceTasksToLocalStorage(
  tasks: AssignedMaintenanceTask[]
) {
  try {
    window.localStorage.setItem(
      "assignedMaintenanceTasks",
      JSON.stringify(tasks)
    );
  } catch {
    // No rompemos la pantalla si localStorage falla.
  }
}


/**
 * Lo que el trabajo trae del parte: mano de obra —que es lo imputable— y
 * material. Sin importes: el técnico necesita saber qué montar y cuánto se
 * tarda; lo que se factura se ve en el panel de oficina.
 */
function BloquesDelParte({ job, etiqueta }: { job: JobForOperarios; etiqueta: string }) {
  const resumen = resumenTarjeta({
    operacionPrincipal: etiqueta,
    cantidadPrincipal: job.quantity,
    minutosPrincipal: minutosDeLaPrincipal(job),
    includedTasks: job.includedTasks as never,
    materiales: job.materiales as never,
  });

  if (resumen.manoDeObra.length === 0 && resumen.materiales.length === 0) return null;

  return (
    <>
      {resumen.manoDeObra.length > 0 && (
        <div className="mt-3 rounded-2xl border border-emerald-200 bg-white p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-black uppercase tracking-wide text-emerald-700">
              Mano de obra
            </span>
            {resumen.minutosTotales > 0 && (
              <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-black text-white">
                {resumen.minutosTotales} min
              </span>
            )}
          </div>

          <div className="grid gap-1">
            {resumen.manoDeObra.map((linea) => (
              <div
                key={linea.id}
                className="flex items-center justify-between gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-900"
              >
                <span className="truncate">
                  ✓ {linea.label}
                  {linea.cantidad > 1 && (
                    <span className="ml-2 font-black">×{linea.cantidad}</span>
                  )}
                </span>

                {linea.minutos > 0 && (
                  <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[10px] font-black text-emerald-700">
                    {linea.minutos} min
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Solo si hay material: la mayoría de entradas rápidas no lo tienen y
          una sección vacía estorba en una pantalla que se mira de lejos. */}
      {resumen.materiales.length > 0 && (
        <div className="mt-2 rounded-2xl border border-sky-200 bg-white p-3">
          <div className="mb-2 text-xs font-black uppercase tracking-wide text-sky-700">
            Material
          </div>

          <div className="grid gap-1">
            {resumen.materiales.map((material) => (
              <div
                key={material.id}
                className="flex items-center justify-between gap-2 rounded-xl bg-sky-50 px-3 py-2 text-sm font-bold text-sky-900"
              >
                <span className="truncate">· {material.descripcion}</span>
                <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[11px] font-black text-sky-700">
                  ×{material.unidades}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Minutos de la operación principal: los del trabajo menos los de las tareas
 * incluidas, porque `estimatedMinutes` es el total del parte.
 */
function minutosDeLaPrincipal(job: JobForOperarios): number {
  const incluidas = (job.includedTasks ?? []).reduce(
    (suma, t) => suma + (Number(t?.standardMinutes) || 0),
    0
  );

  const porUnidad = Number((job as { unitMinutes?: number | null }).unitMinutes) || 0;
  const cantidad = Number(job.quantity) || 1;

  if (porUnidad > 0) return porUnidad * cantidad;

  const total = Number((job as { estimatedMinutes?: number | null }).estimatedMinutes) || 0;

  return Math.max(0, total - incluidas);
}

export default function OperariosTVView({
  jobs,
  techs,
  roadsideAssistances = [],
  vehicles = [],
  finishJob,
  moveJobToStandBy,
  getOperationLabel,
  onBack,
  etiquetaVolver,
  onGoWorkshopScreen,
  canGoBack = true,
  onLogout,
  recepcionesPendientes = [],
  agendados = [],
}: Props) {
  const [nowTick, setNowTick] = useState(Date.now());

  // Configuración → Pantalla técnicos: sonido, refresco y bloques.
  const ajustes = useAjustesWorkplanner();

  /*
   * Sonido al asignar un trabajo. La primera vuelta solo apunta lo que hay;
   * a partir de ahí, cada trabajo activo que aparezca con técnicos suena
   * (src/modules/sonidoAsignacion.ts). El navegador exige un toque para
   * poder sonar: hasta que alguien pulse «Activar sonido», no se oye nada.
   */
  const vistosRef = useRef<Set<string> | null>(null);
  const [sonidoListo, setSonidoListo] = useState(sonidoActivado());
  const firmaActivos = jobs
    .filter((j) => j.status === "activo")
    .map((j) => `${j.id}|${(j.assignedNames ?? []).join("+")}|${j.plate}`)
    .join(";");
  useEffect(() => {
    const activos = jobs.filter((j) => j.status === "activo");
    const { nuevos, vistos } = nuevasAsignaciones(vistosRef.current, activos);
    vistosRef.current = vistos;
    if (ajustes.tvSonido === "apagado" || !sonidoListo || nuevos.length === 0) return;
    if (ajustes.tvSonido === "tono") sonarTono();
    else for (const t of nuevos) decir(fraseDeAviso(t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firmaActivos, ajustes.tvSonido, sonidoListo]);

  /*
   * Las OTF de Assist (operario en la base de un cliente). No llegan con las
   * asistencias: se piden aquí cada 20 s, y si no hay respuesta se deja lo
   * último que había. Ver src/modules/otfEnPantalla.ts.
   */
  const [otfs, setOtfs] = useState<OtfEnPantalla[]>([]);
  useEffect(() => {
    let activo = true;
    async function cargar() {
      try {
        const res = await apiFetch(`${API_BASE}/api/otf-en-curso`, { headers: getAdminHeaders() });
        const body = await res.json().catch(() => []);
        if (activo && res.ok && Array.isArray(body)) setOtfs(body);
      } catch {
        /* sin red se deja lo último */
      }
    }
    void cargar();
    // Cada cuánto se refresca: Configuración → Pantalla técnicos.
    const t = window.setInterval(() => void cargar(), Math.max(5, ajustes.tvRefrescoSeg) * 1000);
    return () => { activo = false; window.clearInterval(t); };
  }, [ajustes.tvRefrescoSeg]);
  const otfsActivas = otfsEnCurso(otfs);
  const [maintenanceApiLoaded, setMaintenanceApiLoaded] = useState(false);
  const [maintenanceLastSyncAt, setMaintenanceLastSyncAt] = useState<
    number | null
  >(null);

  const [maintenanceTasks, setMaintenanceTasks] = useState<MaintenanceTask[]>(
    () => {
      try {
        const saved = window.localStorage.getItem("maintenanceTasks");

        if (saved) {
          const parsed = JSON.parse(saved);

          if (Array.isArray(parsed)) {
            const validTasks = parsed
              .filter(
                (item) =>
                  item &&
                  typeof item.id === "string" &&
                  typeof item.label === "string"
              )
              .map((item) => ({
                id: item.id,
                label: item.label,
                type:
                  item.type === "fuera_taller" || item.type === "en_taller"
                    ? item.type
                    : "en_taller",
              }));

            if (validTasks.length > 0) {
              return validTasks;
            }
          }
        }

        return DEFAULT_MAINTENANCE_TASKS;
      } catch {
        return DEFAULT_MAINTENANCE_TASKS;
      }
    }
  );

  const [newMaintenanceTaskLabel, setNewMaintenanceTaskLabel] = useState("");
  const [newMaintenanceTaskType, setNewMaintenanceTaskType] =
    useState<MaintenanceTaskType>("en_taller");

  const [editingMaintenanceTaskId, setEditingMaintenanceTaskId] = useState("");
  const [editingMaintenanceTaskLabel, setEditingMaintenanceTaskLabel] =
    useState("");
  const [editingMaintenanceTaskType, setEditingMaintenanceTaskType] =
    useState<MaintenanceTaskType>("en_taller");

  const [selectedMaintenanceTaskId, setSelectedMaintenanceTaskId] = useState(
    maintenanceTasks[0]?.id ?? ""
  );

  const [selectedMaintenanceTechName, setSelectedMaintenanceTechName] =
    useState("");

  const [showFinishedMaintenanceTasks, setShowFinishedMaintenanceTasks] =
    useState(false);

  const [assignedMaintenanceTasks, setAssignedMaintenanceTasks] = useState<
    AssignedMaintenanceTask[]
  >(() => {
    try {
      const saved = window.localStorage.getItem("assignedMaintenanceTasks");

      if (saved) {
        const parsed = JSON.parse(saved);

        if (Array.isArray(parsed)) {
          return parsed
            .filter(
              (item) =>
                item &&
                typeof item.id === "string" &&
                typeof item.taskId === "string" &&
                typeof item.taskLabel === "string" &&
                typeof item.techName === "string" &&
                typeof item.assignedAtMs === "number" &&
                (item.status === "pendiente" ||
                  item.status === "finalizada" ||
                  item.status === "interrumpida")
            )
            .map((item) => ({
              id: item.id,
              taskId: item.taskId,
              taskLabel: item.taskLabel,
              taskType:
                item.taskType === "fuera_taller" || item.taskType === "en_taller"
                  ? item.taskType
                  : "en_taller",
              techName: item.techName,
              assignedAtMs: item.assignedAtMs,
              status:
                item.status === "finalizada" ||
                item.status === "interrumpida" ||
                item.status === "pendiente"
                  ? item.status
                  : "pendiente",
              statusChangedAtMs:
                typeof item.statusChangedAtMs === "number"
                  ? item.statusChangedAtMs
                  : null,
            }));
        }
      }

      return [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    const interval = window.setInterval(() => {
      setNowTick(Date.now());
    }, 30000);

    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    saveMaintenanceTasksToLocalStorage(maintenanceTasks);
  }, [maintenanceTasks]);

  useEffect(() => {
    saveAssignedMaintenanceTasksToLocalStorage(assignedMaintenanceTasks);
  }, [assignedMaintenanceTasks]);

  useEffect(() => {
    let cancelled = false;

    async function loadMaintenanceFromApi() {
      const localMaintenanceTasks = maintenanceTasks;
      const localAssignedMaintenanceTasks = assignedMaintenanceTasks;

      const apiMaintenanceTasks = await fetchMaintenanceJson<MaintenanceTask[]>(
        "/api/maintenance-tasks",
        localMaintenanceTasks
      );

      const apiAssignedMaintenanceTasks = await fetchMaintenanceJson<
        AssignedMaintenanceTask[]
      >("/api/assigned-maintenance-tasks", localAssignedMaintenanceTasks);

      if (cancelled) return;

      if (Array.isArray(apiMaintenanceTasks)) {
        setMaintenanceTasks(apiMaintenanceTasks);
        saveMaintenanceTasksToLocalStorage(apiMaintenanceTasks);
      }

      if (Array.isArray(apiAssignedMaintenanceTasks)) {
        setAssignedMaintenanceTasks(apiAssignedMaintenanceTasks);
        saveAssignedMaintenanceTasksToLocalStorage(apiAssignedMaintenanceTasks);
      }

      setMaintenanceApiLoaded(true);
      setMaintenanceLastSyncAt(Date.now());
    }

    void loadMaintenanceFromApi();

    const interval = window.setInterval(() => {
      void loadMaintenanceFromApi();
    }, 15000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
    // Sincronización automática con backend.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function interruptWorkshopMaintenanceWithRealJob() {
      const tasksToInterrupt = assignedMaintenanceTasks.filter((task) => {
        if (task.status !== "pendiente") return false;
        if (task.taskType !== "en_taller") return false;

        const tech = techs.find((item) => item.name === task.techName);

        return !!tech && tech.currentJobId != null;
      });

      if (tasksToInterrupt.length === 0) return;

      for (const task of tasksToInterrupt) {
        const fallbackTask: AssignedMaintenanceTask = {
          ...task,
          status: "interrumpida",
          statusChangedAtMs: Date.now(),
        };

        const savedTask = await sendMaintenanceJson<AssignedMaintenanceTask>(
          `/api/assigned-maintenance-tasks/${task.id}/interrupt`,
          {
            method: "PUT",
          },
          fallbackTask
        );

        if (cancelled) return;

        setAssignedMaintenanceTasks((prev) =>
          prev.map((item) => (item.id === task.id ? savedTask : item))
        );
      }
    }

    void interruptWorkshopMaintenanceWithRealJob();

    return () => {
      cancelled = true;
    };
  }, [techs, assignedMaintenanceTasks]);

  async function addMaintenanceTask() {
    const label = newMaintenanceTaskLabel.trim();

    if (!label) {
      window.alert("Escribe el nombre de la tarea.");
      return;
    }

    const task: MaintenanceTask = {
      id: `maintenance-${Date.now()}`,
      label,
      type: newMaintenanceTaskType,
    };

    const savedTask = await sendMaintenanceJson<MaintenanceTask>(
      "/api/maintenance-tasks",
      {
        method: "POST",
        body: JSON.stringify(task),
      },
      task
    );

    setMaintenanceTasks((prev) =>
      [...prev, savedTask].sort((a, b) =>
        a.label.localeCompare(b.label, "es", { sensitivity: "base" })
      )
    );

    setNewMaintenanceTaskLabel("");
    setNewMaintenanceTaskType("en_taller");
  }

  function startEditMaintenanceTask(task: MaintenanceTask) {
    setEditingMaintenanceTaskId(task.id);
    setEditingMaintenanceTaskLabel(task.label);
    setEditingMaintenanceTaskType(task.type);
  }

  function cancelEditMaintenanceTask() {
    setEditingMaintenanceTaskId("");
    setEditingMaintenanceTaskLabel("");
    setEditingMaintenanceTaskType("en_taller");
  }

  async function saveMaintenanceTask() {
    const label = editingMaintenanceTaskLabel.trim();

    if (!editingMaintenanceTaskId) return;

    if (!label) {
      window.alert("El nombre de la tarea no puede estar vacío.");
      return;
    }

    const currentTask = maintenanceTasks.find(
      (task) => task.id === editingMaintenanceTaskId
    );

    if (!currentTask) return;

    const nextTask: MaintenanceTask = {
      ...currentTask,
      label,
      type: editingMaintenanceTaskType,
    };

    const savedTask = await sendMaintenanceJson<MaintenanceTask>(
      `/api/maintenance-tasks/${editingMaintenanceTaskId}`,
      {
        method: "PUT",
        body: JSON.stringify(nextTask),
      },
      nextTask
    );

    setMaintenanceTasks((prev) =>
      prev
        .map((task) =>
          task.id === editingMaintenanceTaskId ? savedTask : task
        )
        .sort((a, b) =>
          a.label.localeCompare(b.label, "es", { sensitivity: "base" })
        )
    );

    cancelEditMaintenanceTask();
  }

  async function removeMaintenanceTask(taskId: string) {
    const task = maintenanceTasks.find((item) => item.id === taskId);

    if (!task) return;

    const ok = window.confirm(`¿Eliminar la tarea "${task.label}"?`);

    if (!ok) return;

    await deleteMaintenanceApi(`/api/maintenance-tasks/${taskId}`);

    setMaintenanceTasks((prev) => prev.filter((item) => item.id !== taskId));

    if (editingMaintenanceTaskId === taskId) {
      cancelEditMaintenanceTask();
    }
  }

  async function _assignMaintenanceTask() {
    const selectedMaintenanceTask =
      maintenanceTasks.find((task) => task.id === selectedMaintenanceTaskId) ??
      maintenanceTasks[0] ??
      null;
    if (!selectedMaintenanceTask) {
      window.alert("Selecciona una tarea de mantenimiento.");
      return;
    }

    if (!selectedMaintenanceTechName) {
      window.alert("Selecciona un técnico disponible.");
      return;
    }

    const existingPendingMaintenanceTask = pendingAssignedMaintenanceTasks.find(
      (task) => task.techName === selectedMaintenanceTechName
    );

    if (existingPendingMaintenanceTask) {
      window.alert(
        `${selectedMaintenanceTechName} ya tiene una tarea de mantenimiento pendiente:\n\n${existingPendingMaintenanceTask.taskLabel}`
      );
      return;
    }

    const ok = window.confirm(
      `¿Asignar "${selectedMaintenanceTask.label}" a ${selectedMaintenanceTechName}?`
    );

    if (!ok) return;

    const assignedTask: AssignedMaintenanceTask = {
      id: `assigned-maintenance-${Date.now()}`,
      taskId: selectedMaintenanceTask.id,
      taskLabel: selectedMaintenanceTask.label,
      taskType: selectedMaintenanceTask.type,
      techName: selectedMaintenanceTechName,
      assignedAtMs: Date.now(),
      status: "pendiente",
      statusChangedAtMs: null,
    };

    const savedTask = await sendMaintenanceJson<AssignedMaintenanceTask>(
      "/api/assigned-maintenance-tasks",
      {
        method: "POST",
        body: JSON.stringify(assignedTask),
      },
      assignedTask
    );

    setAssignedMaintenanceTasks((prev) => [savedTask, ...prev]);
    setSelectedMaintenanceTechName("");
  }

  async function finishAssignedMaintenanceTask(assignedTaskId: string) {
    const localUpdatedAt = Date.now();

    const currentTask = assignedMaintenanceTasks.find(
      (task) => task.id === assignedTaskId
    );

    if (!currentTask) return;

    const fallbackTask: AssignedMaintenanceTask = {
      ...currentTask,
      status: "finalizada",
      statusChangedAtMs: localUpdatedAt,
    };

    const savedTask = await sendMaintenanceJson<AssignedMaintenanceTask>(
      `/api/assigned-maintenance-tasks/${assignedTaskId}/finish`,
      {
        method: "PUT",
      },
      fallbackTask
    );

    setAssignedMaintenanceTasks((prev) =>
      prev.map((task) => (task.id === assignedTaskId ? savedTask : task))
    );
  }

  async function interruptAssignedMaintenanceTask(assignedTaskId: string) {
    const task = assignedMaintenanceTasks.find(
      (item) => item.id === assignedTaskId
    );

    if (!task) return;

    if (task.status !== "pendiente") {
      window.alert("Solo se pueden interrumpir tareas pendientes.");
      return;
    }

    if (task.taskType !== "en_taller") {
      window.alert("Solo se pueden interrumpir tareas de mantenimiento en taller.");
      return;
    }

    const ok = window.confirm(
      `¿Interrumpir "${task.taskLabel}" de ${task.techName}?`
    );

    if (!ok) return;

    const fallbackTask: AssignedMaintenanceTask = {
      ...task,
      status: "interrumpida",
      statusChangedAtMs: Date.now(),
    };

    const savedTask = await sendMaintenanceJson<AssignedMaintenanceTask>(
      `/api/assigned-maintenance-tasks/${assignedTaskId}/interrupt`,
      {
        method: "PUT",
      },
      fallbackTask
    );

    setAssignedMaintenanceTasks((prev) =>
      prev.map((item) => (item.id === assignedTaskId ? savedTask : item))
    );
  }

  async function _resumeInterruptedMaintenanceTask(assignedTaskId: string) {
    const task = assignedMaintenanceTasks.find(
      (item) => item.id === assignedTaskId
    );

    if (!task) return;

    if (task.status !== "interrumpida") {
      window.alert("Solo se pueden reanudar tareas interrumpidas.");
      return;
    }

    const tech = techs.find((item) => item.name === task.techName);

    if (!tech) {
      window.alert("No se ha encontrado el técnico asignado.");
      return;
    }

    if (
      normalizeTechStatus(tech.status) !== "disponible" ||
      tech.currentJobId != null
    ) {
      window.alert(
        "Este técnico todavía no está disponible. No se puede reanudar la tarea."
      );
      return;
    }

    const ok = window.confirm(
      `¿Reanudar "${task.taskLabel}" con ${task.techName}?`
    );

    if (!ok) return;

    const fallbackTask: AssignedMaintenanceTask = {
      ...task,
      status: "pendiente",
      assignedAtMs: Date.now(),
      statusChangedAtMs: null,
    };

    const savedTask = await sendMaintenanceJson<AssignedMaintenanceTask>(
      `/api/assigned-maintenance-tasks/${assignedTaskId}/resume`,
      {
        method: "PUT",
      },
      fallbackTask
    );

    setAssignedMaintenanceTasks((prev) =>
      prev.map((item) => (item.id === assignedTaskId ? savedTask : item))
    );
  }

  async function _removeAssignedMaintenanceTask(assignedTaskId: string) {
    const task = assignedMaintenanceTasks.find(
      (item) => item.id === assignedTaskId
    );

    if (!task) return;

    const ok = window.confirm(
      `¿Borrar la asignación "${task.taskLabel}" de ${task.techName}?`
    );

    if (!ok) return;

    await deleteMaintenanceApi(
      `/api/assigned-maintenance-tasks/${assignedTaskId}`
    );

    setAssignedMaintenanceTasks((prev) =>
      prev.filter((item) => item.id !== assignedTaskId)
    );
  }

  async function _clearFinishedMaintenanceTasks() {
    const historyTasks = assignedMaintenanceTasks.filter(
      (task) => task.status === "finalizada" || task.status === "interrumpida"
    );

    if (historyTasks.length === 0) {
      window.alert("No hay tareas finalizadas o interrumpidas para limpiar.");
      return;
    }

    const ok = window.confirm(
      `¿Limpiar ${historyTasks.length} tarea(s) finalizada(s) o interrumpida(s)?`
    );

    if (!ok) return;

    await deleteMaintenanceApi("/api/assigned-maintenance-tasks/history");

    setAssignedMaintenanceTasks((prev) =>
      prev.filter(
        (task) => task.status !== "finalizada" && task.status !== "interrumpida"
      )
    );
  }

  const activeJobs = jobs.filter((job) => job.status === "activo");
  // Las asistencias en carretera que alguien está haciendo ahora mismo. Son
  // trabajo igual que lo del foso, y salen en la misma columna.
  const asistenciasEnCurso = roadsideAssistances.filter(
    (a) => a.assignedTechName && ROADSIDE_STATUS_LABELS[a.status] != null
  );
  const fechaHora = (ms?: number | null) =>
    ms ? new Date(ms).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : "";
  const validationJobs = jobs.filter((job) => job.status === "validacion");
  const standByJobs = jobs.filter((job) => job.status === "parado");
  const waitingJobs = jobs.filter((job) => job.status === "espera");

  const pendingAssignedMaintenanceTasks = assignedMaintenanceTasks.filter(
    (task) => task.status === "pendiente"
  );

  const pendingWorkshopMaintenanceTasks = pendingAssignedMaintenanceTasks.filter(
    (task) => task.taskType === "en_taller"
  );

  const pendingOutsideMaintenanceTasks = pendingAssignedMaintenanceTasks.filter(
    (task) => task.taskType === "fuera_taller"
  );

  const _interruptedAssignedMaintenanceTasks = assignedMaintenanceTasks.filter(
    (task) => task.status === "interrumpida"
  );

  return (
    <div className="min-h-screen bg-slate-100 p-4 text-slate-900">
      <div className="mb-4 flex flex-col gap-3 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-black">Pantalla técnicos</h1>
          <p className="text-sm text-slate-500">
            Vista simple para TV / técnicos
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {onGoWorkshopScreen && (
            <button
              type="button"
              onClick={onGoWorkshopScreen}
              className="rounded-2xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white"
            >
              Pantalla taller
            </button>
          )}

          {canGoBack && (
            <button
              type="button"
              onClick={onBack}
              className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium"
            >
              {etiquetaVolver ?? "Volver a operativo"}
            </button>
          )}

          {ajustes.tvSonido !== "apagado" && !sonidoListo && (
            <button
              type="button"
              onClick={() => void activarSonido().then((ok) => setSonidoListo(ok))}
              className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-800 hover:bg-amber-100"
              title="El navegador solo deja sonar después de un toque"
            >
              🔔 Activar sonido
            </button>
          )}

          {onLogout && (
            <button
              type="button"
              onClick={onLogout}
              className="rounded-2xl border border-red-200 bg-white px-4 py-3 text-sm font-medium text-red-600 hover:bg-red-50"
            >
              Salir
            </button>
          )}
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-[2fr_0.9fr_0.7fr]">
        <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xl font-black">Trabajos asignados</h2>

            <span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-bold text-slate-600">
              {activeJobs.length + asistenciasEnCurso.length + pendingAssignedMaintenanceTasks.length}
            </span>
          </div>

          {activeJobs.length === 0 &&
          asistenciasEnCurso.length === 0 &&
          otfsActivas.length === 0 &&
          pendingAssignedMaintenanceTasks.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-8 text-center text-slate-500">
              No hay trabajos activos ni tareas de mantenimiento asignadas.
            </div>
          ) : (
            <div className="grid gap-3 2xl:grid-cols-2">
              {otfsActivas.map((o) => {
                const tech = techs.find((t) => t.name === o.assignedTechName);
                return (
                  <div key={`otf-${o.id}`} className="rounded-3xl border border-amber-200 bg-amber-50 p-4">
                    <div className="mb-3 flex flex-wrap gap-3">
                      <div className="flex items-center gap-3 rounded-2xl bg-white px-3 py-2 shadow-sm">
                        <TechAvatar tech={tech} size="large" />
                        <div className="text-2xl font-black">{nombreConPapel(String(o.assignedTechName), "responsable")}</div>
                      </div>
                      <ChipFurgoneta matricula={matriculaDeFurgoneta({ assignedVehicleName: o.assignedVehicleName }, vehicles)} />
                    </div>
                    <div className="mb-1 flex items-center gap-2">
                      <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-900">OTF · flota</span>
                      <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-amber-800">
                        {ETIQUETA_OTF[o.status] ?? o.status}
                        {o.status === "en_curso" && o.arrivedAtBaseMs ? ` · desde ${fechaHora(o.arrivedAtBaseMs)}` : ""}
                        {/* Medianoche en punto es una OTF sin hora: no se pinta «00:00». */}
                        {o.status === "planificada" && o.fechaProgramadaMs && fechaHora(o.fechaProgramadaMs) !== "00:00" ? ` · ${fechaHora(o.fechaProgramadaMs)}` : ""}
                      </span>
                    </div>
                    <div className="text-xl font-black leading-tight text-slate-950">{o.clientName || "Cliente"}</div>
                    <div className="text-sm font-semibold text-amber-900">{o.baseName || o.direccion || ""}</div>
                    {progresoDeOtf(o) && <div className="mt-1 text-xs font-bold text-amber-800">{progresoDeOtf(o)}</div>}
                    <SeguimientoOtfCard otfId={o.id} apiBase={API_BASE} otf={o} />
                  </div>
                );
              })}
              {asistenciasEnCurso.map((a) => {
                const tech = techs.find((t) => t.name === a.assignedTechName);
                return (
                  <div
                    key={`asist-${a.id}`}
                    className="rounded-3xl border border-emerald-200 bg-emerald-50 p-4"
                  >
                    <div className="mb-3 flex flex-wrap gap-3">
                      <div className="flex items-center gap-3 rounded-2xl bg-white px-3 py-2 shadow-sm">
                        <TechAvatar tech={tech} size="large" />
                        <div className="text-2xl font-black">{nombreConPapel(String(a.assignedTechName), "responsable")}</div>
                      </div>
                      <ChipFurgoneta matricula={matriculaDeFurgoneta(a, vehicles)} />
                    </div>
                    <div className="mb-1 flex items-center gap-2">
                      <span className="rounded-full bg-emerald-200 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-900">
                        {esSalida(a) ? `Salida · ${etiquetaDeMotivo(a.motivo)}` : "Asistencia carretera"}
                      </span>
                      <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                        {ROADSIDE_STATUS_LABELS[a.status] ?? a.status}
                        {a.etaMinutos != null ? ` · ETA ${a.etaMinutos} min` : ""}
                      </span>
                    </div>
                    {esSalida(a) ? (
                      <div className="text-xl font-black leading-tight text-slate-950">{destinoDeSalida(a)}</div>
                    ) : (
                      <>
                        <div className="text-3xl font-black text-slate-950">{a.plate ? <Matricula plate={a.plate} pais={a.paisMatricula} size="xl" /> : "—"}</div>
                        {a.customerName && (
                          <div className="text-sm font-semibold text-emerald-900">{a.customerName}</div>
                        )}
                      </>
                    )}
                    {tieneSeguimiento(a) && (
                      <SeguimientoAsistenciaCard
                        trackingToken={String(a.trackingToken)}
                        status={a.status}
                        etaMinutos={a.etaMinutos}
                        etaKm={a.etaKm}
                        flujo={esSalida(a) ? FLUJO_SALIDA : undefined}
                      />
                    )}
                  </div>
                );
              })}
              {activeJobs.slice(0, 6).map((job) => {
                const assignedNames = job.assignedNames || [];
                const workedMinutes = getLiveWorkedMinutes(job, nowTick);

                return (
                  <div
                    key={`job-${job.id}`}
                    className="rounded-3xl border border-slate-200 bg-slate-50 p-4"
                  >
                    <div className="mb-3 flex flex-wrap gap-3">
                      {assignedNames.length > 0 ? (
                        assignedNames.map((name) => {
                          const tech = techs.find(
                            (item) => item.name === name
                          );

                          return (
                            <div
                              key={name}
                              className="flex items-center gap-3 rounded-2xl bg-white px-3 py-2 shadow-sm"
                            >
                              <TechAvatar tech={tech} size="large" />
                              <div className="text-2xl font-black">{nombreConPapel(name, papelDelOperario(name, assignedNames))}</div>
                            </div>
                          );
                        })
                      ) : (
                        <div className="text-sm text-slate-400">
                          Sin técnicos asignados
                        </div>
                      )}
                      <ChipFurgoneta matricula={matriculaDeFurgoneta(job, vehicles)} />
                    </div>
                    {/* Si cada técnico ha visto el aviso en la app. En la tele, sin botón. */}
                    <div className="-mt-1 mb-3">
                      <AvisosTrabajoChips jobId={job.id} nombres={assignedNames} grande conBoton={false} />
                    </div>

                    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                      <div>
                        <div className="mb-1 flex items-center gap-2">
                          <span
                            className={`rounded-full px-3 py-1 text-xs font-bold uppercase ${getAreaClass(
                              job.area
                            )}`}
                          >
                            {job.area}
                          </span>

                          <span className="rounded-full bg-white px-3 py-1 text-xs font-medium text-slate-500">
                            #{job.id}
                          </span>

                          {job.ptNumero && (
                            <span
                              className="rounded-full bg-slate-900 px-3 py-1 text-xs font-bold text-white"
                              title="Parte de trabajo y hora de entrada del vehículo"
                            >
                              Parte {job.ptNumero}
                              {formatoEntradaParte(job.ptEntradaMs) && (
                                <span className="ml-2 font-medium text-slate-300">
                                  {formatoEntradaParte(job.ptEntradaMs)}
                                </span>
                              )}
                            </span>
                          )}
                        </div>

                        <div className="text-4xl font-black tracking-wide">
                          {/* Dibujada como placa, igual que en las asistencias: la de remolque sale en rojo. */}
                          {job.plate ? <Matricula plate={job.plate} size="xl" /> : "—"}
                        </div>

                        <div className="mt-1 text-xl font-bold text-slate-700">
                          {getOperationLabel(job)}
                        </div>

                        <div className="mt-3 inline-flex rounded-2xl bg-slate-900 px-4 py-2 text-lg font-black text-white shadow-sm">
                          Tiempo trabajando: {formatWorkedTime(workedMinutes)}
                        </div>

                        <BloquesDelParte job={job} etiqueta={getOperationLabel(job)} />
                      </div>

                      <div className="grid min-w-[190px] gap-2">
                        <button
                          type="button"
                          onClick={() => finishJob(job.id)}
                          className="rounded-2xl bg-slate-900 px-4 py-4 text-lg font-bold text-white"
                        >
                          Finalizar
                        </button>

                        <button
                          type="button"
                          onClick={() => moveJobToStandBy(job.id)}
                          className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-4 text-lg font-bold text-amber-700"
                        >
                          Stand by
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}

              {pendingAssignedMaintenanceTasks.map((task) => {
                const tech = techs.find((item) => item.name === task.techName);
                const isOutside = task.taskType === "fuera_taller";

                return (
                  <div
                    key={`maintenance-${task.id}`}
                    className={`rounded-3xl border p-4 ${
                      isOutside
                        ? "border-red-200 bg-red-50"
                        : "border-emerald-200 bg-emerald-50"
                    }`}
                  >
                    <div className="mb-3 flex flex-wrap gap-3">
                      <div className="flex items-center gap-3 rounded-2xl bg-white px-3 py-2 shadow-sm">
                        <TechAvatar tech={tech} size="large" />
                        <div className="text-2xl font-black">
                          {task.techName}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                      <div>
                        <div className="mb-1 flex items-center gap-2">
                          <span
                            className={`rounded-full px-3 py-1 text-xs font-black uppercase ${
                              isOutside
                                ? "bg-red-100 text-red-700"
                                : "bg-emerald-100 text-emerald-700"
                            }`}
                          >
                            {isOutside ? "Fuera taller" : "Mantenimiento"}
                          </span>

                          <span className="rounded-full bg-white px-3 py-1 text-xs font-medium text-slate-500">
                            Tarea
                          </span>
                        </div>

                        <div className="text-4xl font-black tracking-wide text-slate-950">
                          {task.taskLabel}
                        </div>

                        <div className="mt-1 text-xl font-bold text-slate-700">
                          {getMaintenanceTaskTypeLabel(task.taskType)}
                        </div>

                        <div className="mt-3 inline-flex rounded-2xl bg-slate-900 px-4 py-2 text-lg font-black text-white shadow-sm">
                          Tiempo trabajando:{" "}
                          {formatMaintenanceElapsedTime(task, nowTick)}
                        </div>

                        <div className="mt-3 rounded-2xl border border-white bg-white/80 px-4 py-3 text-sm font-bold text-slate-700">
                          Asignada:{" "}
                          {formatMaintenanceAssignedAt(task.assignedAtMs)}
                        </div>
                      </div>

                      <div className="grid min-w-[190px] gap-2">
                        <button
                          type="button"
                          onClick={() => finishAssignedMaintenanceTask(task.id)}
                          className="rounded-2xl bg-slate-900 px-4 py-4 text-lg font-bold text-white"
                        >
                          Finalizar
                        </button>

                        {task.taskType === "en_taller" && (
                          <button
                            type="button"
                            onClick={() =>
                              interruptAssignedMaintenanceTask(task.id)
                            }
                            className="rounded-2xl border border-sky-300 bg-sky-50 px-4 py-4 text-lg font-bold text-sky-700"
                          >
                            Interrumpir
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <div className="space-y-4">

          <section hidden={!ajustes.tvBloques.recepciones} className="rounded-3xl border border-amber-200 bg-amber-50 p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-black text-amber-900">Pendientes de recepción</h2>
              <span className="rounded-full bg-amber-100 px-3 py-1 text-sm font-bold text-amber-700">
                {recepcionesPendientes.length}
              </span>
            </div>
            {recepcionesPendientes.length === 0 ? (
              <div className="rounded-2xl bg-white/60 p-4 text-center text-sm text-amber-700">
                Los vehículos recibidos con la APK aparecen aquí.
              </div>
            ) : (
              <div className="space-y-2">
                {recepcionesPendientes.map((r) => (
                  <div key={r.id} className="rounded-2xl border border-amber-200 bg-white p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xl font-black text-slate-950">{r.matricula}</span>
                      <span className="text-xs font-bold text-amber-700">{horaDeRecepcion(r.creadaAtMs)}</span>
                    </div>
                    <div className="text-xs font-semibold text-amber-900">
                      {r.operacionLabel || "sin operación"}
                      {r.clienteNombre ? ` · ${r.clienteNombre}` : ""}
                    </div>
                    {r.operarioNombre && (
                      <div className="mt-1 text-[11px] text-slate-500">Recibido por {r.operarioNombre}</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section hidden={!ajustes.tvBloques.llegadas} className="rounded-3xl border border-emerald-200 bg-emerald-50 p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-black text-emerald-900">Llegadas / agendados</h2>
              <span className="rounded-full bg-emerald-100 px-3 py-1 text-sm font-bold text-emerald-700">
                {agendados.length}
              </span>
            </div>
            {agendados.length === 0 ? (
              <div className="rounded-2xl bg-white/60 p-4 text-center text-sm text-emerald-700">
                Las citas de hoy aparecen aquí.
              </div>
            ) : (
              <div className="space-y-2">
                {agendados.map((c) => (
                  <div key={c.id} className="rounded-2xl border border-emerald-200 bg-white p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xl font-black text-slate-950">{c.plate || c.templateLabel || c.area || "—"}</span>
                      <span className="text-xs font-bold text-emerald-700">{c.startTime ?? ""}</span>
                    </div>
                    {(c.customerName || (c.plate && c.templateLabel)) && (
                      <div className="text-xs font-semibold text-emerald-900">
                        {[c.plate ? c.templateLabel : null, c.customerName].filter(Boolean).join(" · ")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section hidden={!ajustes.tvBloques.validar} className="rounded-3xl border border-violet-200 bg-violet-50 p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-black text-violet-900">
                Pendientes de validar
              </h2>

              <span className="rounded-full bg-violet-100 px-3 py-1 text-sm font-bold text-violet-700">
                {validationJobs.length}
              </span>
            </div>

            {validationJobs.length === 0 ? (
              <div className="rounded-2xl bg-white/60 p-4 text-center text-sm text-violet-700">
                Sin trabajos pendientes de validar.
              </div>
            ) : (
              <div className="space-y-2">
                {validationJobs.map((job) => {
                  const linkedPhaseLabel = getLinkedPhaseLabel(job);

                  return (
                    <div
                      key={job.id}
                      className="rounded-2xl border border-violet-200 bg-white p-3"
                    >
                      <div className="mb-1 flex items-center gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${getAreaClass(
                            job.area
                          )}`}
                        >
                          {job.area}
                        </span>

                        <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-bold text-violet-700">
                          PENDIENTE
                        </span>
                      </div>

                      <div className="text-xl font-black text-slate-950">
                        {job.plate ? <Matricula plate={job.plate} size="lg" /> : "—"}
                      </div>

                      <div className="text-xs font-semibold text-violet-800">
                        {getOperationLabel(job)}
                      </div>

                      {linkedPhaseLabel && (
                        <div className="mt-2 inline-flex rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-black uppercase text-violet-700">
                          {linkedPhaseLabel}
                        </div>
                      )}

                      {job.assignedNames && job.assignedNames.length > 0 && (
                        <div className="mt-2 rounded-xl border border-violet-100 bg-violet-50 px-3 py-2 text-xs font-bold text-violet-900">
                          Propuesto: {job.assignedNames.join(" + ")}
                        </div>
                      )}

                      {job.reason && (
                        <div className="mt-2 text-[11px] text-slate-500">
                          {job.reason}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section hidden={!ajustes.tvBloques.standby} className="rounded-3xl border border-orange-200 bg-orange-50 p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-black text-orange-900">
                Trabajos en Stand by
              </h2>

              <span className="rounded-full bg-orange-100 px-3 py-1 text-sm font-bold text-orange-700">
                {standByJobs.length}
              </span>
            </div>

            {standByJobs.length === 0 ? (
              <div className="rounded-2xl bg-white/60 p-4 text-center text-sm text-orange-700">
                Sin trabajos en stand by.
              </div>
            ) : (
              <div className="space-y-2">
                {standByJobs.map((job) => (
                  <SmallJobCard
                    key={job.id}
                    job={job}
                    techs={techs}
                    getOperationLabel={getOperationLabel}
                  />
                ))}
              </div>
            )}
          </section>

          <section hidden={!ajustes.tvBloques.cola} className="rounded-3xl border border-sky-200 bg-sky-50 p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-black text-sky-900">
                Cola de trabajo
              </h2>

              <span className="rounded-full bg-sky-100 px-3 py-1 text-sm font-bold text-sky-700">
                {waitingJobs.length}
              </span>
            </div>

            {waitingJobs.length === 0 ? (
              <div className="rounded-2xl bg-white/60 p-4 text-center text-sm text-sky-700">
                Sin trabajos en cola.
              </div>
            ) : (
              <div className="space-y-2">
                {waitingJobs.map((job) => (
                  <SmallJobCard
                    key={job.id}
                    job={job}
                    techs={techs}
                    getOperationLabel={getOperationLabel}
                    enCola
                  />
                ))}
              </div>
            )}
          </section>
        </div>

        <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-black">Estado técnicos</h2>
            <span className="text-xs text-slate-500">No editable</span>
          </div>

          <div className="space-y-2">
            {techs.map((tech) => {
              // Por `currentJobId` y, si la ficha no lo lleva, por los trabajos
              // activos que lo tienen asignado: la ficha puede decir
              // «disponible» con un camión en el foso, y la pantalla tiene que
              // decir lo que pasa, no lo que dice la ficha.
              const currentJob =
                (tech.currentJobId != null
                  ? jobs.find((job) => job.id === tech.currentJobId)
                  : null) ??
                activeJobs.find((job) => (job.assignedNames || []).includes(tech.name)) ??
                null;

              const activeRoadsideAssistance =
                (tech.currentRoadsideAssistanceId != null
                  ? roadsideAssistances.find(
                      (assistance) =>
                        assistance.id === tech.currentRoadsideAssistanceId
                    )
                  : null) ??
                asistenciasEnCurso.find((a) => a.assignedTechName === tech.name) ??
                null;

              const otfActiva = otfDelTecnico(otfs, tech.name);

              const validationProposal = jobs.find(
                (job) =>
                  job.status === "validacion" &&
                  Array.isArray(job.assignedNames) &&
                  job.assignedNames.includes(tech.name)
              );

              const isReservedForValidation = Boolean(
                validationProposal && !currentJob
              );

              const pendingWorkshopMaintenanceTask =
                pendingWorkshopMaintenanceTasks.find(
                  (task) => task.techName === tech.name
                );


              const pendingOutsideMaintenanceTask =
                pendingOutsideMaintenanceTasks.find(
                  (task) => task.techName === tech.name
                );

              // Una sola lectura de la situación: la usan el color de la
              // tarjeta y la cara de la redonda, y así no pueden discrepar.
              // Responsable o apoyo en su trabajo: decide el rojo y el texto del nombre.
              const papel = currentJob
                ? papelDelOperario(tech.name, currentJob.assignedNames)
                : activeRoadsideAssistance || otfActiva
                  ? "responsable"
                  : null;
              const situacion = situacionDeTecnico(normalizeTechStatus(tech.status), {
                enAsistencia: Boolean(activeRoadsideAssistance) || Boolean(otfActiva),
                mantenimientoFuera: Boolean(pendingOutsideMaintenanceTask),
                mantenimientoEnTaller: Boolean(pendingWorkshopMaintenanceTask),
                reservadoParaValidar: Boolean(isReservedForValidation),
                trabajando: Boolean(currentJob),
                apoyo: papel === "apoyo",
              });

              return (
                <div
                  key={tech.name}
                  className={`rounded-2xl border p-3 ${claseDeSituacion(situacion)}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-3">
                      <TechAvatar tech={tech} situacion={situacion} />

                      <div className="min-w-0">
                        <div className="truncate text-lg font-black">
                          {nombreConPapel(tech.name, papel)}
                        </div>

                        <div className="truncate text-xs font-semibold opacity-80">
                          {activeRoadsideAssistance
                            ? <span className="flex items-center gap-1 min-w-0">
                                <img src="/van-icon.png" style={{height:18,width:"auto",flexShrink:0}} alt="furgoneta" />
                                <span className="truncate">{`Asistencia carretera · ${
                                  activeRoadsideAssistance.plate ||
                                  activeRoadsideAssistance.customerName ||
                                  `#${activeRoadsideAssistance.id}`
                                } · ${
                                  ROADSIDE_STATUS_LABELS[activeRoadsideAssistance.status] ?? activeRoadsideAssistance.status
                                }${activeRoadsideAssistance.etaMinutos != null ? ` · ETA ${activeRoadsideAssistance.etaMinutos} min` : ""}`}</span>
                              </span>
                            : otfActiva
                            ? textoDeOtf(otfActiva)
                            : currentJob
                            ? `${currentJob.plate} · ${getOperationLabel(
                                currentJob
                              )}`
                            : pendingOutsideMaintenanceTask
                            ? `Fuera de taller · ${pendingOutsideMaintenanceTask.taskLabel}`
                            : pendingWorkshopMaintenanceTask
                            ? `Mantenimiento taller · ${pendingWorkshopMaintenanceTask.taskLabel}`
                            : validationProposal
                            ? `Propuesto en ${
                                validationProposal.plate
                              } · ${getOperationLabel(validationProposal)}`
                            : "Sin trabajo asignado"}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <span className={`rounded-full px-2.5 py-1 text-[10px] font-black ${chipDeSituacion(situacion)}`}>
                        {activeRoadsideAssistance
                          ? "CARRETERA"
                          : otfActiva
                          ? "OTF"
                          : pendingOutsideMaintenanceTask
                          ? "FUERA TALLER"
                          : pendingWorkshopMaintenanceTask
                          ? "MANT. TALLER"
                          : isReservedForValidation
                          ? "RESERVADO"
                          : currentJob
                          ? "OCUPADO"
                          : getTechStatusLabel(tech.status)}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}