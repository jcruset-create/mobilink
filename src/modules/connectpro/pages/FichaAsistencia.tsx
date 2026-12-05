/**
 * Connect Pro — Ficha completa de asistencia: cabecera con estado y SLA,
 * pestañas (resumen, solicitante, vehículo, ubicación, timeline) y acciones.
 */

import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { boFetch } from "../services/api";
import { abrirInforme } from "../services/informe";
import { useConnectAuth, hasRole } from "../contexts/ConnectAuthContext";
import { Card, Badge, Button, ErrorBanner } from "../components/ui";
import AsignacionTab from "../components/AsignacionTab";
import ComunicacionesTab from "../components/ComunicacionesTab";
import SeguimientoLiteTab from "../components/SeguimientoLiteTab";
import BackOfficeTab from "../components/BackOfficeTab";
import VehiculoTab from "../components/VehiculoTab";
import TarificacionTab from "../components/TarificacionTab";
import SubcontratacionTab from "../components/SubcontratacionTab";
import DatosConductor from "../../../components/driver/DatosConductor";
import { DRIVER_UI } from "../../driver/activo";
import { ASSISTANCE_STATUS_LABELS, ASSISTANCE_STATUS_STYLES, fmtDateTime, fmtImporte } from "../types";

type Detail = {
  id: number; uuid: string; status: string; priority: string; serviceType: string;
  expedientNumber: string | null; externalReference: string | null; clientName: string | null;
  sourceSystem?: string | null; sourceReference?: string | null;
  correlationId?: string | null; requesterCompanyName?: string | null;
  partnerName: string | null; workshopName: string | null; workshopPhone: string | null;
  providerName: string | null; coreStatus: string | null;
  workshopEmergencyPhone: string | null; workshopEmail: string | null;
  billingClientName: string | null;
  contactName: string | null; contactSurname: string | null;
  contactPhone: string | null; contactMobile: string | null; contactEmail: string | null;
  customerName: string; customerPhone: string; requester: string; locationDetails: string;
  address: string; latitude: number | null; longitude: number | null;
  vehicle: string; description: string | null; origin: string; createdByName: string | null;
  slaMinutes: number | null; slaDeadlineAtMs: number | null; cancelReason: string | null;
  assignmentExplanation: string | null; createdAtMs: number;
  reportUrl: string | null; reportAtMs: number | null;
  assignedTechName: string | null; assignedVehicleName: string | null; assignedVehiclePlate: string | null;
  estimatedCost: number | string | null; finalCost: number | string | null; costCurrency: string; costDetail: string | null;
};

type TimelineEntry = { fromStatus: string | null; toStatus: string; actorType: string; reason: string | null; occurredAtMs: number };

function parse(v: string | null | undefined): any { try { return v ? JSON.parse(v) : {}; } catch { return {}; } }

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  if (value == null || value === "" || value === false) return null;
  return (
    <div className="flex gap-2 border-b border-slate-700/40 py-1.5 text-[13px]">
      <span className="w-44 shrink-0 text-slate-500">{label}</span>
      <span className="text-slate-200">{value === true ? "Sí" : value}</span>
    </div>
  );
}

// «Subcontratación» va detrás de «Asignación» porque es la misma pregunta
// —a quién se le da este servicio— cuando la respuesta está fuera de la red
// propia.
const TODAS_LAS_TABS = ["Resumen", "Back office", "Asignación", "Subcontratación", "Seguimiento", "Comunicaciones", "Conductor", "Tarificación", "Solicitante", "Vehículo", "Ubicación", "Timeline"] as const;
// «Conductor» (Mobilink Driver) solo con VITE_DRIVER_ACTIVO=1; apagado, las pestañas son las de siempre.
const TABS = TODAS_LAS_TABS.filter((t) => DRIVER_UI || t !== "Conductor");

export default function FichaAsistencia() {
  const { id } = useParams();
  const { user } = useConnectAuth();
  const canOperate = hasRole(user, "operator");
  const [a, setA] = useState<Detail | null>(null);
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [tab, setTab] = useState<(typeof TABS)[number]>("Resumen");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    boFetch<Detail>(`/assistances/${id}`).then(setA).catch((e) => setError(e.message));
    boFetch<{ data: TimelineEntry[] }>(`/assistances/${id}/timeline`).then((r) => setTimeline(r.data)).catch(() => {});
  }, [id]);

  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  const action = async (path: string, body?: unknown) => {
    setBusy(true); setError(null);
    try { await boFetch(`/assistances/${id}/${path}`, { method: "POST", body }); load(); }
    catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  const cancelar = () => {
    const reason = window.prompt("Motivo de la cancelación (obligatorio):");
    if (reason?.trim()) action("cancel", { reason: reason.trim() });
  };

  if (!a) return <p className="text-sm text-slate-500">{error ?? "Cargando…"}</p>;

  const requester = parse(a.requester);
  const vehicle = parse(a.vehicle);
  const loc = parse(a.locationDetails);
  const slaRisk = a.slaDeadlineAtMs && !["finished", "returning_to_workshop", "at_workshop", "cancelled"].includes(a.status)
    ? a.slaDeadlineAtMs - Date.now() : null;

  return (
    <div className="max-w-5xl">
      {error && <ErrorBanner message={error} onClose={() => setError(null)} />}

      {/* Cabecera */}
      <Card className="mb-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Link to="/connect/asistencias" className="text-slate-500 hover:text-slate-300">←</Link>
            <h1 className="text-lg font-black text-slate-100">
              Asistencia #{a.id}{a.expedientNumber ? ` · Exp. ${a.expedientNumber}` : ""}
            </h1>
            <Badge className={ASSISTANCE_STATUS_STYLES[a.status] ?? "border-slate-600 text-slate-400"}>
              {ASSISTANCE_STATUS_LABELS[a.status] ?? a.status}
            </Badge>
            {a.priority === "urgente" && <Badge className="border-red-500/40 bg-red-500/10 text-red-300">Urgente</Badge>}
            {slaRisk != null && (
              <Badge className={slaRisk < 0 ? "border-red-500/60 bg-red-500/15 text-red-300" : slaRisk < 15 * 60000 ? "border-amber-500/40 bg-amber-500/10 text-amber-300" : "border-slate-600 text-slate-400"}>
                SLA {slaRisk < 0 ? `incumplido (${Math.round(-slaRisk / 60000)} min)` : `${Math.round(slaRisk / 60000)} min restantes`}
              </Badge>
            )}
          </div>
          {canOperate && (
            <div className="flex gap-2">
              {a.status === "draft" && <Button onClick={() => action("submit")} disabled={busy}>Enviar borrador</Button>}
              {["pending", "no_coverage", "assignment_failed"].includes(a.status) && (
                <Button onClick={() => action("search-provider")} disabled={busy}>Asignación automática</Button>
              )}
              {["assigned", "technician_assigned", "en_route", "awaiting_acceptance"].includes(a.status) && (
                <Button
                  variant="ghost" disabled={busy}
                  onClick={() => {
                    const reason = window.prompt("Motivo de la reasignación (obligatorio):");
                    if (reason?.trim()) action("reassign", { reason: reason.trim() });
                  }}
                >
                  Reasignar
                </Button>
              )}
              {/* Taller sin integración directa (externo o Lite sin conexión):
                  avance manual de estados desde Central, siempre auditado */}
              {!a.coreStatus && ["assigned", "technician_assigned", "en_route", "arrived", "in_progress", "finished", "returning_to_workshop"].includes(a.status) && (
                ({
                  assigned: ["technician_assigned", "en_route"],
                  technician_assigned: ["en_route", "arrived"],
                  en_route: ["arrived"],
                  arrived: ["in_progress", "finished"],
                  in_progress: ["finished"],
                  finished: ["returning_to_workshop"],
                  returning_to_workshop: ["at_workshop"],
                }[a.status] ?? []).map((next) => (
                  <Button key={next} variant="ghost" disabled={busy}
                    title="Actualización manual desde Central (queda auditada)"
                    onClick={() => action("manual-status", { status: next })}>
                    → {ASSISTANCE_STATUS_LABELS[next]}
                  </Button>
                ))
              )}
              {["finished", "returning_to_workshop", "at_workshop"].includes(a.status) && (
                <Button
                  variant="ghost" disabled={busy}
                  onClick={() => abrirInforme(a.id).catch((e: any) => setError(e.message))}
                >
                  {a.reportUrl ? "Ver informe" : "Generar informe"}
                </Button>
              )}
              {!["finished", "returning_to_workshop", "at_workshop", "cancelled"].includes(a.status) && (
                <Button variant="danger" onClick={cancelar} disabled={busy}>Cancelar</Button>
              )}
            </div>
          )}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-[12px] text-slate-400">
          <span>Cliente: <b className="text-slate-200">{a.clientName ?? a.partnerName ?? "—"}</b></span>
          {/* El vehículo averiado, que es de lo que va el servicio: hasta ahora
              en la cabecera solo salía la furgoneta del taller. */}
          <span>Vehículo: <b className="text-slate-200">
            {[vehicle.plate, [vehicle.make, vehicle.model].filter(Boolean).join(" ")]
              .filter(Boolean).join(" · ") || "—"}
          </b></span>
          <span>Proveedor: <b className="text-slate-200">{a.providerName ?? "—"}</b></span>
          <span>Taller: <b className="text-slate-200">
            {[a.workshopName, a.workshopPhone].filter(Boolean).join(" · ") || "—"}
          </b></span>
          {/* Con quién se habla en ese taller: sin esto había que ir a buscarlo
              a la ficha, y en una asistencia en curso no da tiempo. */}
          {a.contactName && (
            <span>Contacto: <b className="text-slate-200">
              {[[a.contactName, a.contactSurname].filter(Boolean).join(" "),
                a.contactPhone ?? a.contactMobile, a.contactEmail].filter(Boolean).join(" · ")}
            </b></span>
          )}
          {a.billingClientName && a.billingClientName !== a.clientName && (
            <span>Se factura a: <b className="text-amber-300">{a.billingClientName}</b></span>
          )}
          <span>Operario: <b className="text-slate-200">{a.assignedTechName ?? "—"}</b></span>
          <span>Furgoneta: <b className="text-slate-200">
            {[a.assignedVehicleName, a.assignedVehiclePlate].filter(Boolean).join(" · ") || "—"}
          </b></span>
          <span>Creada: <b className="text-slate-200">{fmtDateTime(a.createdAtMs)}</b>{a.createdByName ? ` por ${a.createdByName}` : ""}</span>
        </div>
      </Card>

      {/* Pestañas */}
      <div className="mb-3 flex gap-1">
        {TABS.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`rounded-lg px-3 py-1.5 text-[13px] font-medium ${tab === t ? "bg-cyan-600/20 text-cyan-300" : "text-slate-400 hover:bg-slate-800"}`}
          >
            {t}
          </button>
        ))}
      </div>

      <Card className="p-4">
        {tab === "Resumen" && (
          <div>
            <Row label="Estado" value={ASSISTANCE_STATUS_LABELS[a.status] ?? a.status} />
            <Row label="Tipo de asistencia" value={a.serviceType} />
            <Row label="Referencia externa" value={a.externalReference} />
            <Row label="Origen" value={a.origin} />
            {/* Una asistencia que llega de otro sistema: el expediente del
                origen es el número por el que preguntarán al llamar, y no es
                el nuestro. Los dos conviven a propósito. */}
            {a.sourceSystem && (
              <>
                <Row
                  label="Sistema de origen"
                  value={
                    <span className="rounded border border-indigo-500/40 bg-indigo-500/10 px-1.5 py-0.5 text-[11px] font-bold uppercase text-indigo-300">
                      {a.sourceSystem}
                    </span>
                  }
                />
                <Row label="Expediente en origen" value={a.sourceReference} />
                <Row label="Empresa solicitante" value={a.requesterCompanyName} />
                <Row label="Correlación" value={a.correlationId} />
              </>
            )}
            <Row label="Descripción" value={a.description && <span className="whitespace-pre-wrap">{a.description}</span>} />
            <Row label="Explicación de asignación" value={a.assignmentExplanation} />
            <Row label="Estado en Mobilink Assist" value={a.coreStatus} />
            <Row label="Motivo de cancelación" value={a.cancelReason} />
            <Row label="SLA" value={a.slaMinutes ? `${a.slaMinutes} min (límite ${fmtDateTime(a.slaDeadlineAtMs)})` : null} />
          </div>
        )}
        {tab === "Asignación" && (
          <AsignacionTab assistanceId={a.id} status={a.status} canOperate={canOperate} onChanged={load} />
        )}
        {tab === "Subcontratación" && (
          <SubcontratacionTab assistanceId={a.id} canOperate={canOperate} />
        )}
        {tab === "Back office" && (
          <BackOfficeTab assistanceId={a.id} canOperate={canOperate} />
        )}
        {tab === "Seguimiento" && (
          <SeguimientoLiteTab assistanceId={a.id} canOperate={canOperate} onChanged={load} />
        )}
        {tab === "Comunicaciones" && (
          <ComunicacionesTab assistanceId={a.id} canOperate={canOperate} />
        )}
        {tab === "Tarificación" && (
          <div className="flex flex-col gap-4">
            <TarificacionTab
              assistanceId={a.id}
              canOperate={canOperate}
              status={a.status}
              onChanged={load}
            />

            {/*
              * El coste a mano se queda: hay servicios que se pactan por
              * teléfono y no hay tarifa que los explique. Pero se pinta
              * debajo del motor y con su etiqueta, para que se vea que es un
              * importe puesto a dedo y no lo que dice el tarifario.
              */}
            <div className="rounded-lg border border-slate-700 bg-slate-900/40 p-3">
              <p className="mb-2 text-[13px] font-medium text-slate-200">Importe a mano</p>
              <Row label="Coste estimado" value={fmtImporte(a.estimatedCost, a.costCurrency) ?? "Sin tarifa aplicable"} />
              <Row label="Detalle del cálculo" value={a.costDetail} />
              <Row label="Coste final" value={fmtImporte(a.finalCost, a.costCurrency) ?? "Pendiente de cierre"} />
              {canOperate && ["finished", "returning_to_workshop", "at_workshop", "arrived", "in_progress"].includes(a.status) && (
                <div className="mt-3">
                  <Button
                    variant="ghost" disabled={busy}
                    onClick={() => {
                      const v = window.prompt("Coste final del servicio (€):", a.finalCost != null ? String(a.finalCost) : a.estimatedCost != null ? String(a.estimatedCost) : "");
                      if (v != null && v.trim() !== "" && !Number.isNaN(Number(v))) {
                        setBusy(true);
                        boFetch(`/assistances/${a.id}/costs`, { method: "PATCH", body: { finalCost: Number(v) } })
                          .then(load).catch((e: any) => setError(e.message)).finally(() => setBusy(false));
                      }
                    }}
                  >
                    Registrar coste final a mano
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}
        {DRIVER_UI && tab === "Conductor" && (
          <DatosConductor sistema="central" expedienteId={a.id} puedeOperar={canOperate} onIncorporado={load} />
        )}
        {tab === "Solicitante" && (
          <div>
            <Row label="Cliente final" value={a.customerName} />
            <Row label="Teléfono" value={a.customerPhone && <a className="text-cyan-300" href={`tel:${a.customerPhone}`}>{a.customerPhone}</a>} />
            <Row label="Solicitante" value={requester.name} />
            <Row label="Tel. solicitante" value={requester.phone} />
            <Row label="Email" value={requester.email} />
            <Row label="Idioma" value={requester.language} />
            <Row label="Observaciones" value={requester.notes} />
          </div>
        )}
        {tab === "Vehículo" && (
          <VehiculoTab
            assistanceId={a.id}
            vehicle={vehicle}
            editable={canOperate && a.status !== "cancelled"}
            onSaved={load}
          />
        )}
        {tab === "Ubicación" && (
          <div>
            <Row label="Dirección" value={a.address} />
            <Row label="Coordenadas" value={a.latitude != null ? `${a.latitude}, ${a.longitude}` : null} />
            <Row label="Carretera / km" value={[loc.road, loc.km ? `km ${loc.km}` : null].filter(Boolean).join(" · ")} />
            <Row label="Sentido" value={loc.direction} />
            <Row label="Referencia" value={loc.placeRef} />
            {a.latitude != null && (
              <a
                href={`https://www.google.com/maps?q=${a.latitude},${a.longitude}`}
                target="_blank" rel="noreferrer"
                className="mt-3 inline-block rounded-lg border border-slate-600 px-3 py-2 text-[13px] text-cyan-300 hover:bg-slate-700"
              >
                Abrir en Google Maps ↗
              </a>
            )}
          </div>
        )}
        {tab === "Timeline" && (
          <div className="flex flex-col gap-0">
            {timeline.length === 0 ? (
              <p className="text-sm text-slate-500">Sin historial.</p>
            ) : timeline.map((t, i) => (
              <div key={i} className="flex items-start gap-3 border-l-2 border-slate-700 py-2 pl-4">
                <span className="w-32 shrink-0 text-[12px] text-slate-500">{fmtDateTime(t.occurredAtMs)}</span>
                <div>
                  <Badge className={ASSISTANCE_STATUS_STYLES[t.toStatus] ?? "border-slate-600 text-slate-400"}>
                    {ASSISTANCE_STATUS_LABELS[t.toStatus] ?? t.toStatus}
                  </Badge>
                  <span className="ml-2 text-[12px] text-slate-500">({t.actorType})</span>
                  {t.reason && <div className="mt-0.5 text-[12px] text-slate-400">{t.reason}</div>}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
