/**
 * Control de accesos → Puertas y dispositivos: el estado del hardware.
 *
 * Por puerta: dispositivo, salida, online/offline, última comunicación, última
 * apertura y último error, con «Probar conexión» y «Abrir» (apertura
 * administrativa, auditada) según permisos. Pestaña de dispositivos con sus
 * salidas, la sincronización de teléfonos (deseado frente a real) y, en los
 * simulados, los mandos del simulador.
 *
 * Cada dispositivo lleva su distintivo SIMULACIÓN / REAL. Por la pasarela
 * del VPS, el modo lo dice la propia pasarela (un dispositivo `gateway` puede
 * estar simulado allí). Los teléfonos protegidos, la importación desde el
 * router y las diferencias están en «Gestionar teléfonos».
 *
 * Cada dispositivo lleva también su etapa LABORATORIO / PRODUCCIÓN. En
 * laboratorio el equipo aún no está conectado a una puerta: sólo el personal
 * puede activarlo (a mano) y los clientes no lo ven ni reciben sus teléfonos.
 *
 * Ninguna pantalla dice «Puerta abierta»: sin sensor sólo se sabe que el equipo
 * confirmó la activación de la salida («Orden enviada correctamente»).
 *
 * La pestaña «Incidencias» reúne lo que necesita atención (equipos
 * desconectados, sincronizaciones fallidas, teléfonos pendientes de retirar,
 * aperturas que fallaron o quedaron sin confirmar).
 *
 * Aquí no se decide quién puede entrar: eso es del servidor (evaluateAccess).
 */

import { useCallback, useEffect, useState } from "react";
import * as api from "../services/api";
import {
  CONNECTION_TYPES,
  DOOR_TYPES,
  ETIQUETA_OPEN_OUTCOME,
  ETIQUETA_CAPA_FALLO,
  type EpisodioIncidencia,
  type ConnectionType,
  type DeviceStage,
  type Dispositivo,
  type DoorType,
  type IncidenciaAcceso,
  type InfoPasarela,
  type Puerta,
  type Zona,
} from "../types";
import { nuevoIdPeticion } from "../services/idPeticion";
import { EnvioUnico, mensajeAperturaPanel } from "../services/aperturaPanel";
import { AvisoIncidencia, ChipSync, TelefonosDispositivo, VistaPreviaSincronizacion, hayIncidencia } from "../components/TelefonosDispositivo";
import {
  Aviso,
  Cabecera,
  CheckField,
  EmptyRow,
  ErrorBox,
  Modal,
  Pill,
  SelectField,
  TableWrap,
  TextField,
  btnMini,
  btnPrimary,
  btnSecondary,
  fechaHora,
  msgError,
  tdCls,
  thCls,
} from "../components/ui";
import { useSelfStorage } from "../contexts/SelfStorageContext";

function ChipConexion({ estado }: { estado: Puerta["deviceStatus"] }) {
  if (!estado) return <Pill className="bg-slate-700/60 text-slate-400">Sin dispositivo</Pill>;
  const c = { online: ["En línea", "bg-emerald-500/20 text-emerald-300"], offline: ["Sin conexión", "bg-rose-500/20 text-rose-300"], unknown: ["Sin comprobar", "bg-slate-600/40 text-slate-300"] }[estado];
  return <Pill className={c[1]}>{c[0]}</Pill>;
}

/** ¿Simulado o real? Por la pasarela lo decide su modo, no el tipo de conexión. */
export function modoDe(connectionType: ConnectionType | null, pasarela: InfoPasarela | null): "simulacion" | "real" | "desconocido" {
  if (!connectionType || connectionType === "mock") return "simulacion";
  if (connectionType === "gateway") return pasarela?.mode ?? "desconocido";
  return "real";
}

function ChipModo({ modo }: { modo: ReturnType<typeof modoDe> }) {
  if (modo === "simulacion") return <Pill className="bg-amber-500/20 font-black text-amber-300">SIMULACIÓN</Pill>;
  if (modo === "real") return <Pill className="bg-rose-500/20 font-black text-rose-200">REAL</Pill>;
  return <Pill className="bg-slate-600/40 text-slate-300">Modo sin comprobar</Pill>;
}

/** Laboratorio: aún sin puerta física, sólo para el personal. Producción: en servicio para clientes. */
function ChipEtapa({ etapa }: { etapa: DeviceStage | null | undefined }) {
  if (!etapa) return null;
  return etapa === "production" ? (
    <Pill className="bg-emerald-500/20 font-black text-emerald-300">PRODUCCIÓN</Pill>
  ) : (
    <span title="Aún no conectado a una puerta: no abre para clientes">
      <Pill className="bg-sky-500/20 font-black text-sky-300">LABORATORIO</Pill>
    </span>
  );
}

/** Fase de una apertura, tal y como se guardó (INC-09). */
const ETQ_FASE: Record<string, string> = {
  requested: "solicitada",
  denied: "denegada",
  not_sent: "no enviada",
  impulse_confirmed: "impulso confirmado (apertura física no verificada)",
  impulse_not_confirmed: "impulso NO confirmado",
  rejected: "rechazada",
  interrupted: "interrumpida",
  unknown: "resultado desconocido",
};

function Latencia({ ms }: { ms: number | null | undefined }) {
  if (ms == null) return null;
  const c = ms < 1500 ? "text-emerald-300" : ms < 4000 ? "text-amber-300" : "text-rose-300";
  return <span className={`text-[11px] ${c}`}>{ms} ms</span>;
}

export default function Puertas() {
  const { centroId, puede, etqTipoPuerta, etqConexion } = useSelfStorage();
  const [pestana, setPestana] = useState<"puertas" | "dispositivos" | "incidencias">("puertas");
  const [lista, setLista] = useState<Puerta[] | null>(null);
  const [disp, setDisp] = useState<Dispositivo[] | null>(null);
  const [zonas, setZonas] = useState<Zona[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<{ tono: "bien" | "mal" | "info"; texto: string } | null>(null);
  const [editPuerta, setEditPuerta] = useState<Puerta | "nueva" | null>(null);
  const [editDisp, setEditDisp] = useState<Dispositivo | "nuevo" | null>(null);
  const [abriendo, setAbriendo] = useState<Puerta | null>(null);
  const [telefonosDe, setTelefonosDe] = useState<Dispositivo | null>(null);
  const [pasarela, setPasarela] = useState<InfoPasarela | null>(null);
  const gestiona = puede("ss.devices.manage");

  const cargar = useCallback(async () => {
    if (!centroId) return;
    try {
      const [p, d, z] = await Promise.all([api.puertas(centroId), api.dispositivos(centroId), api.zonas(centroId)]);
      setLista(p);
      setDisp(d);
      setZonas(z);
      setError(null);
      // Sólo si hay dispositivos por la pasarela: así se sabe si está en SIMULACIÓN o REAL.
      if (d.some((x) => x.connectionType === "gateway")) setPasarela(await api.infoPasarela().catch(() => null));
    } catch (e) {
      setError(msgError(e));
    }
  }, [centroId]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  const probar = async (deviceId: string) => {
    try {
      const r = await api.probarDispositivo(deviceId);
      // Con la capa donde falló y si es seguro o probable (INC-02): no todo es «el router no contesta».
      const capa = r.diagnosis ? ` [${ETIQUETA_CAPA_FALLO[r.diagnosis.capa]} · ${r.diagnosis.certeza === "confirmada" ? "causa confirmada" : "causa probable"} · ${r.diagnosis.codigo}]` : "";
      setAviso(r.ok ? { tono: "bien", texto: `Conexión correcta (${r.latencyMs} ms).` } : { tono: "mal", texto: `Fallo de conexión${capa}: ${r.message ?? r.code ?? ""}` });
      await cargar();
    } catch (e) {
      setError(msgError(e));
    }
  };

  if (!centroId) return <Aviso tono="info">Elige o crea un centro.</Aviso>;

  return (
    <div className="space-y-3">
      <Cabecera titulo="Puertas y dispositivos" descripcion="Estado del hardware. Quién puede entrar lo decide Mobilink; el dispositivo sólo ejecuta.">
        {gestiona && pestana === "puertas" && (
          <button className={btnPrimary} onClick={() => setEditPuerta("nueva")}>
            Nueva puerta
          </button>
        )}
        {gestiona && pestana === "dispositivos" && (
          <button className={btnPrimary} onClick={() => setEditDisp("nuevo")}>
            Nuevo dispositivo
          </button>
        )}
      </Cabecera>
      <div className="flex gap-1 text-[13px]">
        {(["puertas", "dispositivos", "incidencias"] as const).map((p) => (
          <button key={p} className={`rounded-lg px-3 py-1.5 ${pestana === p ? "bg-orange-600 text-white" : "bg-slate-800 text-slate-300"}`} onClick={() => setPestana(p)}>
            {p === "puertas" ? "Puertas" : p === "dispositivos" ? "Dispositivos y sincronización" : "Incidencias"}
          </button>
        ))}
      </div>
      {error && <ErrorBox>{error}</ErrorBox>}
      {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}
      {disp?.some((x) => x.connectionType === "gateway") && pasarela && !pasarela.reachable && (
        <Aviso tono="mal">Pasarela del VPS: {pasarela.message ?? "no contesta"}. Los dispositivos por la pasarela no abrirán ni sincronizarán hasta que vuelva.</Aviso>
      )}
      {disp?.filter(hayIncidencia).map((x) => (
        <div key={`inc-${x.id}`}>
          <AvisoIncidencia telefonos={x.pendingRemovals ?? []} />
        </div>
      ))}

      {pestana === "puertas" && (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Puerta</th>
              <th className={thCls}>Dispositivo · salida</th>
              <th className={thCls}>Conexión</th>
              <th className={thCls}>Modo · etapa</th>
              <th className={thCls}>Última comunicación</th>
              <th className={thCls} title="Última vez que el equipo confirmó la activación de la salida. Sin sensor, no confirma que la puerta se moviera.">
                Última orden confirmada
              </th>
              <th className={thCls}>Último error</th>
              <th className={thCls} />
            </tr>
          </thead>
          <tbody>
            {!lista && <EmptyRow cols={8} text="Cargando…" />}
            {lista?.length === 0 && <EmptyRow cols={8} text="Sin puertas. Da de alta el dispositivo y luego sus puertas." />}
            {lista?.map((p) => (
              <tr key={p.id} className={`border-t border-slate-700 align-top ${p.enabled ? "" : "opacity-50"}`}>
                <td className={tdCls}>
                  <div className="font-bold">{p.name}</div>
                  <div className="text-[11px] text-slate-400">
                    {etqTipoPuerta(p.doorType)}
                    {p.zoneName ? ` · ${p.zoneName}` : ""}
                    {p.allowApp ? " · app" : ""}
                    {p.allowPhone ? " · llamada" : ""}
                    {p.accessSchedule?.rules?.length ? " · con horario" : ""}
                  </div>
                </td>
                <td className={tdCls}>
                  {p.deviceName ? (
                    <>
                      {p.deviceName}
                      <div className="text-[11px] text-slate-400">
                        Salida {p.outputNumber} · {p.connectionType ? etqConexion(p.connectionType) : ""}
                      </div>
                    </>
                  ) : (
                    <span className="text-amber-300">Sin salida asignada</span>
                  )}
                </td>
                <td className={tdCls}>
                  <ChipConexion estado={p.deviceStatus} />
                  <div>
                    <Latencia ms={p.lastLatencyMs} />
                  </div>
                </td>
                <td className={tdCls}>
                  {p.deviceId ? (
                    <div className="flex flex-wrap gap-1">
                      <ChipModo modo={modoDe(p.connectionType, pasarela)} />
                      <ChipEtapa etapa={p.deviceStage} />
                    </div>
                  ) : (
                    "—"
                  )}
                </td>
                <td className={tdCls}>{fechaHora(p.lastSeenAt)}</td>
                <td className={tdCls}>{fechaHora(p.lastOpenedAt)}</td>
                <td className={`${tdCls} max-w-[16rem] text-[11px] text-rose-300`}>
                  {p.lastError ? (
                    <>
                      {p.lastError}
                      <div className="text-slate-500">{fechaHora(p.lastErrorAt)}</div>
                    </>
                  ) : (
                    "—"
                  )}
                </td>
                <td className={`${tdCls} space-y-1 text-right text-[11px]`}>
                  {p.deviceId && puede("ss.devices.test") && (
                    <button className={btnMini} onClick={() => void probar(p.deviceId!)}>
                      Probar conexión
                    </button>
                  )}{" "}
                  {puede("ss.access.open") && p.deviceId && (
                    <button className="rounded-lg bg-orange-600 px-3 py-1.5 text-[12px] font-black text-white hover:bg-orange-500" onClick={() => setAbriendo(p)}>
                      ABRIR PUERTA
                    </button>
                  )}{" "}
                  {gestiona && (
                    <button className={btnMini} onClick={() => setEditPuerta(p)}>
                      Editar
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      {pestana === "dispositivos" && (
        <div className="space-y-3">
          {disp?.length === 0 && <Aviso tono="info">Sin dispositivos. Empieza con uno «Simulador» para probar todo sin el RUT241.</Aviso>}
          {disp?.map((d) => (
            <TarjetaDispositivo
              key={d.id}
              d={d}
              pasarela={pasarela}
              gestiona={gestiona}
              puedeVerTelefonos={puede("ss.access.view")}
              puedeProbar={puede("ss.devices.test")}
              onProbar={() => void probar(d.id)}
              onEditar={() => setEditDisp(d)}
              onTelefonos={() => setTelefonosDe(d)}
              onCambio={() => void cargar()}
              onError={setError}
            />
          ))}
        </div>
      )}

      {pestana === "incidencias" && <Incidencias centerId={centroId} />}

      {editPuerta && (
        <FormPuerta
          puerta={editPuerta === "nueva" ? null : editPuerta}
          centerId={centroId}
          zonas={zonas}
          dispositivos={disp ?? []}
          tipos={DOOR_TYPES}
          etqTipo={etqTipoPuerta}
          onCerrar={() => setEditPuerta(null)}
          onHecho={() => {
            setEditPuerta(null);
            void cargar();
          }}
        />
      )}
      {editDisp && (
        <FormDispositivo
          d={editDisp === "nuevo" ? null : editDisp}
          centerId={centroId}
          etqConexion={etqConexion}
          onCerrar={() => setEditDisp(null)}
          onHecho={() => {
            setEditDisp(null);
            void cargar();
          }}
        />
      )}
      {telefonosDe && <TelefonosDispositivo d={telefonosDe} gestiona={gestiona} onCerrar={() => setTelefonosDe(null)} onCambio={() => void cargar()} />}
      {abriendo && (
        <AbrirPuerta
          p={abriendo}
          modo={modoDe(abriendo.connectionType, pasarela)}
          onCerrar={() => setAbriendo(null)}
          onHecho={(texto, bien) => {
            setAbriendo(null);
            setAviso({ tono: bien ? "bien" : "mal", texto });
            void cargar();
          }}
        />
      )}
    </div>
  );
}

function AbrirPuerta({ p, modo, onCerrar, onHecho }: { p: Puerta; modo: ReturnType<typeof modoDe>; onCerrar: () => void; onHecho: (texto: string, bien: boolean) => void }) {
  const { etqMotivoAcceso } = useSelfStorage();
  const [motivo, setMotivo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  // Uno por pulsación: si la red falla y se reintenta, va el MISMO y el servidor no manda una segunda orden.
  const [idPeticion] = useState(nuevoIdPeticion);
  // Guarda síncrona: dos clics en el mismo instante no mandan dos peticiones (INC-07).
  const [envio] = useState(() => new EnvioUnico());
  const abrir = async () => {
    await envio.ejecutar(async () => {
      setEnviando(true);
      setError(null);
      try {
        const r = await api.abrirPuerta(p.id, motivo.trim(), idPeticion);
        // El mensaje usa el modo que DEVUELVE la operación, no el de la página (INC-01).
        const m = mensajeAperturaPanel(p.name, r, {
          etapa: p.deviceStage,
          etiquetaResultado: ETIQUETA_OPEN_OUTCOME[r.outcome],
          etiquetaMotivo: r.decision === "denied" ? etqMotivoAcceso(r.reason) : null,
        });
        onHecho(m.texto, m.bien);
      } catch (e) {
        // Error de red o del servidor: se puede reintentar con el mismo identificador.
        setError(`${msgError(e)} Si vuelves a pulsar, se manda la MISMA solicitud: nunca se abrirá dos veces.`);
        setEnviando(false);
      }
    });
  };
  return (
    <Modal
      title={`Abrir «${p.name}»`}
      onClose={onCerrar}
      footer={
        <div className="flex justify-end gap-2">
          <button className={btnSecondary} onClick={onCerrar}>
            Cancelar
          </button>
          <button className="rounded-xl bg-orange-600 px-4 py-2 text-sm font-black text-white hover:bg-orange-500 disabled:opacity-50" disabled={enviando} onClick={() => void abrir()}>
            {enviando ? "Enviando solicitud…" : error ? "REINTENTAR" : "ABRIR PUERTA"}
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap gap-1">
          <ChipModo modo={modo} />
          <ChipEtapa etapa={p.deviceStage} />
        </div>
        {modo === "real" && p.deviceStage !== "lab" && <Aviso tono="aviso">Esto activa la salida que abre la puerta FÍSICA.</Aviso>}
        {modo === "real" && p.deviceStage === "lab" && (
          <Aviso tono="info">Equipo REAL en LABORATORIO: se activa su salida, pero todavía no está conectado a ninguna puerta.</Aviso>
        )}
        {modo === "simulacion" && <Aviso tono="info">Dispositivo en SIMULACIÓN: se registra la apertura, pero no se genera ningún impulso eléctrico real.</Aviso>}
        <p className="text-[11px] text-slate-500">El modo de arriba es el último que dijo la pasarela. El resultado dirá el modo en el que SE EJECUTE la orden.</p>
        <TextField label="Motivo (opcional)" value={motivo} onChange={setMotivo} placeholder="Cliente sin batería, mantenimiento…" />
        <p className="text-[12px] text-slate-400">Apertura administrativa: queda registrada con tu nombre, la puerta, la hora, el motivo y el resultado del dispositivo.</p>
        {error && <ErrorBox>{error}</ErrorBox>}
      </div>
    </Modal>
  );
}

const ETQ_INCIDENCIA: Record<IncidenciaAcceso["kind"], string> = {
  device_offline: "Dispositivo desconectado",
  sync_failed: "Sincronización fallida",
  sync_manual_review: "Sincronización en revisión manual",
  pending_removal: "Teléfono pendiente de retirar del equipo",
  unknown_phones: "Teléfonos del equipo sin registrar",
  open_failed: "Apertura fallida",
  open_unconfirmed: "Apertura sin confirmar",
};

function Incidencias({ centerId }: { centerId: string }) {
  const [dias, setDias] = useState(7);
  const [lista, setLista] = useState<IncidenciaAcceso[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [vuelta, setVuelta] = useState(0);
  const [aclarando, setAclarando] = useState<string | null>(null);
  useEffect(() => {
    let vigente = true;
    api.incidenciasAccesos({ centerId, dias }).then(
      (l) => {
        if (!vigente) return;
        setLista(l);
        setError(null);
      },
      (e) => vigente && setError(msgError(e))
    );
    return () => {
      vigente = false;
    };
  }, [centerId, dias, vuelta]);
  const tono = { high: "bg-rose-500/20 text-rose-300", medium: "bg-amber-500/20 text-amber-300", low: "bg-slate-600/40 text-slate-300" };
  const nivel = { high: "Alta", medium: "Media", low: "Baja" };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-slate-400">
        Aperturas de los últimos
        <select className="rounded-lg bg-slate-800 px-2 py-1 text-slate-200" value={dias} onChange={(e) => setDias(Number(e.target.value))}>
          {[1, 7, 30, 90].map((d) => (
            <option key={d} value={d}>
              {d} {d === 1 ? "día" : "días"}
            </option>
          ))}
        </select>
        · el estado de los equipos y las colas es el actual.
        <button className={btnMini} onClick={() => setVuelta((v) => v + 1)}>
          Actualizar
        </button>
      </div>
      {error && <ErrorBox>{error}</ErrorBox>}
      <TableWrap>
        <thead>
          <tr>
            <th className={thCls}>Gravedad</th>
            <th className={thCls}>Incidencia</th>
            <th className={thCls}>Dispositivo · puerta</th>
            <th className={thCls}>Detalle</th>
            <th className={thCls}>Cuándo</th>
            <th className={thCls} />
          </tr>
        </thead>
        <tbody>
          {!lista && !error && <EmptyRow cols={6} text="Cargando…" />}
          {lista?.length === 0 && <EmptyRow cols={6} text="Nada que atender." />}
          {lista?.map((i, n) => (
            <tr key={`${i.kind}-${i.deviceId ?? ""}-${i.eventId ?? n}`} className="border-t border-slate-700 align-top">
              <td className={tdCls}>
                <Pill className={tono[i.severity]}>{nivel[i.severity]}</Pill>
              </td>
              <td className={`${tdCls} font-semibold`}>{ETQ_INCIDENCIA[i.kind]}</td>
              <td className={tdCls}>
                {i.deviceName ?? "—"}
                {i.doorName && <div className="text-[11px] text-slate-400">{i.doorName}</div>}
              </td>
              <td className={`${tdCls} max-w-[28rem] text-[12px]`}>
                {i.detail}
                {i.resolution?.note && <div className="text-slate-500">Nota: {i.resolution.note}</div>}
              </td>
              <td className={`${tdCls} text-[12px]`}>{fechaHora(i.at)}</td>
              <td className={tdCls}>
                {i.blocksDoor && i.eventId && (
                  <button
                    className={btnMini}
                    disabled={aclarando === i.eventId}
                    onClick={async () => {
                      // Nunca se reenvía la orden: sólo se deja constancia de que alguien comprobó la puerta.
                      const nota = window.prompt(
                        "Comprueba la puerta en persona antes de aclarar esta orden.\n\nNo se manda nada al equipo: sólo se permite volver a abrir.\n\nNota (qué has comprobado, mínimo 5 letras):"
                      );
                      if (!nota || nota.trim().length < 5) return;
                      setAclarando(i.eventId);
                      try {
                        await api.aclararOrdenIncierta(i.eventId!, nota.trim());
                        setVuelta((v) => v + 1);
                      } catch (e) {
                        setError(msgError(e));
                      } finally {
                        setAclarando(null);
                      }
                    }}
                  >
                    He comprobado la puerta
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </TableWrap>
      <HistorialIncidencias centerId={centerId} vuelta={vuelta} />
    </div>
  );
}

const ETQ_EPISODIO: Record<string, string> = {
  device_offline: "Sin conexión",
  open_failed: "Apertura fallida",
  open_unconfirmed: "Apertura sin confirmar",
  sync_failed: "Sincronización fallida",
  sync_manual_review: "Sincronización en revisión manual",
};

function duracion(s: number): string {
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86400).toFixed(1)} d`;
}

/** Historial persistente (INC-05): episodios con inicio, recuperación, duración y ocurrencias. */
function HistorialIncidencias({ centerId, vuelta }: { centerId: string; vuelta: number }) {
  const [estado, setEstado] = useState<"" | "open" | "resolved">("");
  const [gravedad, setGravedad] = useState<"" | "high" | "medium" | "low">("");
  const [desde, setDesde] = useState("");
  const [lista, setLista] = useState<EpisodioIncidencia[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let vigente = true;
    api
      .historialIncidencias({ centerId, state: estado || undefined, severity: gravedad || undefined, desde: desde ? new Date(`${desde}T00:00:00`).toISOString() : undefined })
      .then(
        (l) => vigente && (setLista(l), setError(null)),
        (e) => vigente && setError(msgError(e))
      );
    return () => {
      vigente = false;
    };
  }, [centerId, estado, gravedad, desde, vuelta]);
  return (
    <div className="mt-4 space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-slate-400">
        <span className="font-semibold uppercase text-slate-300">Historial</span>
        <select className="rounded-lg bg-slate-800 px-2 py-1 text-slate-200" value={estado} onChange={(e) => setEstado(e.target.value as typeof estado)}>
          <option value="">Activas y resueltas</option>
          <option value="open">Sólo activas</option>
          <option value="resolved">Sólo resueltas</option>
        </select>
        <select className="rounded-lg bg-slate-800 px-2 py-1 text-slate-200" value={gravedad} onChange={(e) => setGravedad(e.target.value as typeof gravedad)}>
          <option value="">Cualquier gravedad</option>
          <option value="high">Alta</option>
          <option value="medium">Media</option>
          <option value="low">Baja</option>
        </select>
        desde <input type="date" className="rounded-lg bg-slate-800 px-2 py-1 text-slate-200" value={desde} onChange={(e) => setDesde(e.target.value)} />
      </div>
      {error && <ErrorBox>{error}</ErrorBox>}
      <TableWrap>
        <thead>
          <tr>
            <th className={thCls}>Estado</th>
            <th className={thCls}>Tipo · capa</th>
            <th className={thCls}>Dispositivo · puerta</th>
            <th className={thCls}>Inicio → recuperación</th>
            <th className={thCls}>Duración</th>
            <th className={thCls}>Veces</th>
            <th className={thCls}>Detalle</th>
          </tr>
        </thead>
        <tbody>
          {!lista && !error && <EmptyRow cols={7} text="Cargando…" />}
          {lista?.length === 0 && <EmptyRow cols={7} text="Sin episodios con estos filtros." />}
          {lista?.map((i) => (
            <tr key={i.id} className="border-t border-slate-700 align-top">
              <td className={tdCls}>
                {i.state === "open" ? <Pill className="bg-rose-500/20 text-rose-300">ACTIVA</Pill> : <Pill className="bg-emerald-500/20 text-emerald-300">Resuelta</Pill>}
              </td>
              <td className={`${tdCls} text-[12px]`}>
                <div className="font-semibold">{ETQ_EPISODIO[i.kind] ?? i.kind}</div>
                {i.layer && (
                  <div className="text-slate-400">
                    {ETIQUETA_CAPA_FALLO[i.layer] ?? i.layer} · {i.certainty === "confirmada" ? "confirmada" : "probable"}
                    {i.code ? ` · ${i.code}` : ""}
                  </div>
                )}
              </td>
              <td className={`${tdCls} text-[12px]`}>
                {i.deviceName ?? "—"}
                {i.doorName && <div className="text-slate-400">{i.doorName}</div>}
                {i.centerName && <div className="text-slate-500">{i.centerName}</div>}
              </td>
              <td className={`${tdCls} text-[12px]`}>
                {fechaHora(i.startedAt)} → {i.resolvedAt ? fechaHora(i.resolvedAt) : "sigue"}
                <div className="text-slate-500">última comprobación {fechaHora(i.lastCheckAt)}</div>
              </td>
              <td className={`${tdCls} text-[12px]`}>{duracion(i.durationS)}</td>
              <td className={`${tdCls} text-[12px]`}>{i.occurrences}</td>
              <td className={`${tdCls} max-w-[24rem] text-[12px]`}>
                {i.detail}
                {i.correlationId && <div className="text-slate-500">ref. {i.correlationId.slice(0, 8)}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </TableWrap>
    </div>
  );
}

function TarjetaDispositivo({
  d,
  pasarela,
  gestiona,
  puedeVerTelefonos,
  puedeProbar,
  onProbar,
  onEditar,
  onTelefonos,
  onCambio,
  onError,
}: {
  d: Dispositivo;
  pasarela: InfoPasarela | null;
  gestiona: boolean;
  puedeVerTelefonos: boolean;
  puedeProbar: boolean;
  onProbar: () => void;
  onEditar: () => void;
  onTelefonos: () => void;
  onCambio: () => void;
  onError: (m: string) => void;
}) {
  const { etqConexion } = useSelfStorage();
  const accion = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      onCambio();
    } catch (e) {
      onError(msgError(e));
    }
  };
  const sim = d.simulation ?? {};
  const deseados = d.syncDesired ?? [];
  const reales = d.syncActual ?? [];
  // INC-03: «no está en el registro» SÓLO si el registro se ha consultado ahora. Si no se pudo,
  // se dice por qué y se enseña el último registro conocido, marcado como antiguo.
  const esPasarela = d.connectionType === "gateway";
  const registroFresco = esPasarela && pasarela?.registry === "consultado" && !pasarela.stale;
  const enPasarela = esPasarela && pasarela ? pasarela.devices.find((x) => x.key === d.gatewayKey) : undefined;
  const etapaPasarela = enPasarela?.stage === "produccion" ? "production" : enPasarela?.stage === "laboratorio" ? "lab" : null;
  // Último error HISTÓRICO frente a estado actual (INC-04).
  const errorResuelto = !!d.lastError && d.status === "online" && !!d.lastSeenAt && (!d.lastErrorAt || d.lastSeenAt > d.lastErrorAt);
  const [editSalida, setEditSalida] = useState<Dispositivo["outputs"][number] | null>(null);
  const [previa, setPrevia] = useState(false);
  return (
    <div className="space-y-3 rounded-xl border border-slate-700 bg-slate-800 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2 text-lg font-black">
            {d.name} <ChipModo modo={modoDe(d.connectionType, pasarela)} /> <ChipEtapa etapa={d.stage} />
          </div>
          <div className="text-[12px] text-slate-400">
            {d.manufacturer} {d.model} · {etqConexion(d.connectionType)}
            {d.gatewayKey ? ` · clave «${d.gatewayKey}»` : ""}
            {d.endpoint ? ` · ${d.endpoint}` : ""}
            {d.phoneNumber ? ` · SIM ${d.phoneNumber}` : ""}
            {d.firmware ? ` · firmware ${d.firmware}` : ""}
          </div>
          {d.credentialsSecretName && <div className="text-[11px] text-slate-500">Credenciales en la variable de entorno {d.credentialsSecretName}</div>}
          {registroFresco && !enPasarela && (
            <div className="text-[12px] text-rose-300">La pasarela no tiene «{d.gatewayKey}» en su registro (consultado {fechaHora(pasarela?.checkedAt ?? null)}): revisa dispositivos.json en el VPS.</div>
          )}
          {esPasarela && pasarela && pasarela.registry !== "consultado" && (
            <div className="text-[12px] text-amber-300">
              No se ha podido consultar el registro de la pasarela ({pasarela.registry ?? "desconocido"}
              {pasarela.diagnosis ? ` · ${ETIQUETA_CAPA_FALLO[pasarela.diagnosis.capa]}, ${pasarela.diagnosis.certeza}` : ""}): no se sabe si «{d.gatewayKey}» está registrado.
              {pasarela.stale && pasarela.lastGoodAt ? ` Último registro conocido: ${fechaHora(pasarela.lastGoodAt)} (ANTIGUO, ${enPasarela ? "estaba" : "no estaba"}).` : ""}
            </div>
          )}
          {etapaPasarela && etapaPasarela !== d.stage && (
            <div className="text-[12px] text-amber-300">
              Etapa distinta: Mobilink «{d.stage === "production" ? "producción" : "laboratorio"}», pasarela «{enPasarela?.stage}». Se aplica la MÁS restrictiva: sólo abre el personal.
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1 text-[11px]">
          <ChipConexion estado={d.status} />
          <Latencia ms={d.lastLatencyMs} />
          {puedeProbar && (
            <button className={btnMini} onClick={onProbar}>
              Probar conexión
            </button>
          )}
          {puedeVerTelefonos && d.phoneAccessMode !== "none" && (
            <button className={btnMini} onClick={onTelefonos}>
              Gestionar teléfonos
            </button>
          )}
          {gestiona && (
            <>
              <button className={btnMini} onClick={() => setPrevia(true)}>
                Sincronizar (ver plan)
              </button>
              <button className={btnMini} onClick={onEditar}>
                Editar
              </button>
            </>
          )}
        </div>
      </div>
      {d.stage === "lab" && (
        <Aviso tono="info">
          En LABORATORIO: no abre para clientes, no recibe sus teléfonos y la sincronización automática no le escribe. El personal puede probarlo, abrirlo y sincronizarlo a
          mano. Pásalo a producción (Editar) sólo cuando esté conectado a la puerta y probado.
        </Aviso>
      )}
      {previa && (
        <VistaPreviaSincronizacion
          deviceId={d.id}
          nombre={d.name}
          onCerrar={() => setPrevia(false)}
          onHecho={() => {
            setPrevia(false);
            onCambio();
          }}
        />
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-slate-400">
        <span>Última comprobación correcta: {fechaHora(d.lastSeenAt)}</span>
        {esPasarela && <span>Pasarela: {pasarela?.reachable ? "contesta" : pasarela ? "no contesta" : "sin consultar"}</span>}
        <span className={(d.openIncidents ?? 0) > 0 ? "font-semibold text-rose-300" : ""}>Incidencias abiertas: {d.openIncidents ?? 0}</span>
        {d.lastOpen && (
          <span className="flex items-center gap-1">
            Última apertura {fechaHora(d.lastOpen.at)} ·
            <ChipModo modo={d.lastOpen.mode ?? "desconocido"} /> {ETQ_FASE[d.lastOpen.phase ?? ""] ?? d.lastOpen.status}
            {d.lastOpen.latencyMs != null ? ` · ${d.lastOpen.latencyMs} ms` : ""}
          </span>
        )}
      </div>
      {d.lastError &&
        (errorResuelto ? (
          <div className="text-[12px] text-slate-500">
            Último error (resuelto; en línea desde {fechaHora(d.lastSeenAt)}) del {fechaHora(d.lastErrorAt)}: {d.lastError}
          </div>
        ) : (
          <div className="text-[12px] text-rose-300">
            Error actual (desde {fechaHora(d.lastErrorAt)}): {d.lastError}
          </div>
        ))}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase text-slate-400">Salidas</div>
          <ul className="space-y-1 text-[13px]">
            {d.outputs.map((o) => (
              <li key={o.id} className="flex items-center justify-between rounded-lg bg-slate-900 px-2 py-1">
                <span>
                  {o.outputNumber}. {o.name} ·{" "}
                  {d.connectionType === "gateway"
                    ? `puerta «${o.gatewayDoorKey ?? "sin clave"}»${pasarela?.doors.find((x) => x.key === o.gatewayDoorKey) ? ` · impulso ${pasarela.doors.find((x) => x.key === o.gatewayDoorKey)!.pulseMs} ms (VPS)` : ""}`
                    : `pulso ${o.pulseDurationMs} ms`}{" "}
                  {o.enabled ? "" : "(deshabilitada)"}
                </span>
                <span className="flex items-center gap-1 text-[11px] text-slate-400">
                  {o.doorName ? `→ ${o.doorName}` : "sin puerta"}
                  {gestiona && (
                    <button className={btnMini} onClick={() => setEditSalida(o)}>
                      Editar
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {gestiona && (
            <button
              className={`${btnMini} mt-1`}
              onClick={() => {
                const sig = Math.max(0, ...d.outputs.map((o) => o.outputNumber)) + 1;
                void accion(() => api.crearSalida(d.id, { outputNumber: sig, name: `Salida ${sig}` }));
              }}
            >
              Añadir salida
            </button>
          )}
        </div>
        <div>
          <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px] font-semibold uppercase text-slate-400">
            Teléfonos autorizados (lista del dispositivo) <ChipSync estado={d.syncStatus} />
            {d.protectedPhones > 0 && <span className="normal-case text-emerald-300">{d.protectedPhones} protegidos</span>}
            {(d.unknownOnDevice?.length ?? 0) > 0 && <span className="normal-case text-amber-300">{d.unknownOnDevice!.length} sin registrar en el router</span>}
          </div>
          {d.phoneAccessMode === "none" ? (
            <p className="text-[12px] text-slate-400">Este dispositivo no abre por llamada.</p>
          ) : (
            <div className="space-y-1 text-[12px]">
              <div>
                <span className="text-slate-400">Calculada por Mobilink ({deseados.length}): </span>
                {deseados.join(", ") || "ninguno"}
              </div>
              <div>
                <span className="text-slate-400">Aplicada en el equipo ({reales.length}): </span>
                {d.syncActual ? reales.join(", ") || "ninguno" : "nunca sincronizado"}
              </div>
              <div className="text-slate-500">
                Último intento {fechaHora(d.syncLastAttemptAt)} · último éxito {fechaHora(d.syncLastSuccessAt)}
                {d.syncStatus === "failed" && d.syncNextAttemptAt ? ` · reintento ${fechaHora(d.syncNextAttemptAt)}` : ""}
                {d.lastGatewayOperation ? ` · operación ${d.lastGatewayOperation.slice(0, 8)}` : ""}
              </div>
              {d.syncStatus === "manual_review" && <Aviso tono="aviso">Revisión manual: la sincronización espera a una persona. Abre «Gestionar teléfonos».</Aviso>}
              {d.syncError && d.syncStatus !== "synced" && <div className="text-rose-300">{d.syncError}</div>}
              {d.syncStatus !== "synced" && d.syncStatus !== "manual_review" && (
                <Aviso tono="aviso">Hasta que se aplique, el equipo sigue con la lista anterior para las llamadas. La app ya aplica los cambios al instante.</Aviso>
              )}
            </div>
          )}
        </div>
      </div>

      {editSalida && (
        <FormSalida
          o={editSalida}
          gateway={d.connectionType === "gateway"}
          onCerrar={() => setEditSalida(null)}
          onHecho={() => {
            setEditSalida(null);
            onCambio();
          }}
        />
      )}

      {d.connectionType === "mock" && gestiona && (
        <div className="space-y-1 rounded-lg border border-dashed border-slate-600 p-2 text-[12px]">
          <div className="font-semibold text-slate-300">Simulador</div>
          <div className="flex flex-wrap gap-1 text-[11px]">
            {[
              ["En línea", { ...sim, online: true }],
              ["Sin conexión", { ...sim, online: false }],
              ["Abre bien", { ...sim, open: "ok" }],
              ["No contesta al abrir", { ...sim, open: "timeout" }],
              ["La salida falla", { ...sim, open: "output_failed" }],
              ["Sincroniza bien", { ...sim, sync: "ok" }],
              ["Sincronización falla", { ...sim, sync: "fail" }],
            ].map(([txt, valor]) => (
              <button key={txt as string} className={btnMini} onClick={() => void accion(() => api.editarDispositivo(d.id, { simulation: valor }))}>
                {txt as string}
              </button>
            ))}
          </div>
          <div className="text-slate-500">Ahora: {JSON.stringify(sim)}</div>
        </div>
      )}
    </div>
  );
}

function FormPuerta({
  puerta,
  centerId,
  zonas,
  dispositivos,
  tipos,
  etqTipo,
  onCerrar,
  onHecho,
}: {
  puerta: Puerta | null;
  centerId: string;
  zonas: Zona[];
  dispositivos: Dispositivo[];
  tipos: readonly DoorType[];
  etqTipo: (t: DoorType) => string;
  onCerrar: () => void;
  onHecho: () => void;
}) {
  const [f, setF] = useState({
    name: puerta?.name ?? "",
    doorType: (puerta?.doorType ?? "main") as DoorType,
    zoneId: puerta?.zoneId ?? "",
    deviceOutputId: puerta?.deviceOutputId ?? "",
    enabled: puerta?.enabled ?? true,
    allowApp: puerta?.allowApp ?? true,
    allowPhone: puerta?.allowPhone ?? true,
    horario: puerta?.accessSchedule?.rules?.[0] ? `${puerta.accessSchedule.rules[0].from}-${puerta.accessSchedule.rules[0].to}` : "",
  });
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const salidas = dispositivos.flatMap((d) => d.outputs.map((o) => ({ ...o, deviceName: d.name })));

  const guardar = async () => {
    setError(null);
    // Horario sencillo «HH:MM-HH:MM» todos los días; vacío = 24 h.
    let accessSchedule: unknown = null;
    if (f.horario.trim()) {
      const m = f.horario.trim().match(/^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/);
      if (!m) return setError("Horario: escribe «07:00-22:00» o déjalo vacío para 24 h.");
      accessSchedule = { rules: [{ days: [1, 2, 3, 4, 5, 6, 7], from: m[1], to: m[2] }] };
    }
    const d = {
      name: f.name,
      doorType: f.doorType,
      zoneId: f.doorType === "zone" ? f.zoneId || null : null,
      deviceOutputId: f.deviceOutputId || null,
      enabled: f.enabled,
      allowApp: f.allowApp,
      allowPhone: f.allowPhone,
      accessSchedule,
    };
    try {
      if (puerta) await api.editarPuerta(puerta.id, d);
      else await api.crearPuerta({ ...d, centerId });
      onHecho();
    } catch (e) {
      setError(msgError(e));
    }
  };

  return (
    <Modal
      title={puerta ? `Puerta «${puerta.name}»` : "Nueva puerta"}
      onClose={onCerrar}
      footer={
        <div className="flex justify-end gap-2">
          <button className={btnSecondary} onClick={onCerrar}>
            Cancelar
          </button>
          <button className={btnPrimary} disabled={!f.name.trim() || (f.doorType === "zone" && !f.zoneId)} onClick={() => void guardar()}>
            Guardar
          </button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <TextField label="Nombre" value={f.name} onChange={(v) => set("name", v)} />
        <SelectField label="Tipo" value={f.doorType} onChange={(v) => set("doorType", v as DoorType)}>
          {tipos.map((t) => (
            <option key={t} value={t}>
              {etqTipo(t)}
            </option>
          ))}
        </SelectField>
        {f.doorType === "zone" && (
          <SelectField label="Zona" value={f.zoneId} onChange={(v) => set("zoneId", v)}>
            <option value="">— Elige —</option>
            {zonas.map((z) => (
              <option key={z.id} value={z.id}>
                {z.name}
              </option>
            ))}
          </SelectField>
        )}
        <SelectField label="Salida del dispositivo" value={f.deviceOutputId} onChange={(v) => set("deviceOutputId", v)}>
          <option value="">— Sin asignar —</option>
          {salidas.map((o) => (
            <option key={o.id} value={o.id} disabled={Boolean(o.doorId && o.doorId !== puerta?.id)}>
              {o.deviceName} · salida {o.outputNumber}
              {o.doorId && o.doorId !== puerta?.id ? ` (ya es «${o.doorName}»)` : ""}
            </option>
          ))}
        </SelectField>
        <TextField label="Horario (vacío = 24 h)" value={f.horario} onChange={(v) => set("horario", v)} placeholder="07:00-22:00" />
        <CheckField label="Habilitada" checked={f.enabled} onChange={(v) => set("enabled", v)} />
        <CheckField label="Abre con la app" checked={f.allowApp} onChange={(v) => set("allowApp", v)} />
        <CheckField label="Abre por llamada" checked={f.allowPhone} onChange={(v) => set("allowPhone", v)} />
      </div>
      <p className="mt-2 text-[12px] text-slate-400">
        Las principales las abren todos los contratos activos del centro; las de zona, sólo los contratos con trastero en esa zona. Interiores y «otras» se dan a
        mano desde el contrato.
      </p>
      {error && <ErrorBox>{error}</ErrorBox>}
    </Modal>
  );
}

function FormDispositivo({ d, centerId, etqConexion, onCerrar, onHecho }: { d: Dispositivo | null; centerId: string; etqConexion: (t: ConnectionType) => string; onCerrar: () => void; onHecho: () => void }) {
  const [f, setF] = useState({
    name: d?.name ?? "",
    model: d?.model ?? "RUT241",
    serial: d?.serial ?? "",
    imei: d?.imei ?? "",
    phoneNumber: d?.phoneNumber ?? "",
    connectionType: (d?.connectionType ?? "mock") as ConnectionType,
    endpoint: d?.endpoint ?? "",
    credentialsSecretName: d?.credentialsSecretName ?? "",
    gatewayKey: d?.gatewayKey ?? "",
    gatewayDoorKey: "",
    phoneAccessMode: d?.phoneAccessMode ?? "rut_whitelist",
    stage: (d?.stage ?? "lab") as DeviceStage,
    enabled: d?.enabled ?? true,
    driverOptions: JSON.stringify(d?.driverOptions ?? {}),
  });
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));

  const guardar = async () => {
    setError(null);
    let driverOptions: unknown;
    try {
      driverOptions = JSON.parse(f.driverOptions || "{}");
    } catch {
      return setError("Opciones del adapter: no es un JSON válido.");
    }
    const pasarela = f.connectionType === "gateway";
    if (f.stage === "production" && (d?.stage ?? "lab") !== "production") {
      const ok = window.confirm(
        `¿Pasar «${f.name}» a PRODUCCIÓN?\n\nA partir de ahora abrirá para clientes, personas autorizadas y accesos temporales, y recibirá sus teléfonos. Hazlo sólo si el equipo ya está conectado a la puerta y probado. Queda auditado.`
      );
      if (!ok) return;
    }
    const datos = {
      name: f.name,
      model: f.model,
      serial: f.serial || null,
      imei: f.imei || null,
      phoneNumber: f.phoneNumber || null,
      connectionType: f.connectionType,
      // Por la pasarela no se guardan dirección ni credenciales: están en el VPS.
      endpoint: pasarela ? null : f.endpoint || null,
      credentialsSecretName: pasarela ? null : f.credentialsSecretName || null,
      gatewayKey: pasarela ? f.gatewayKey.trim() || null : null,
      phoneAccessMode: f.phoneAccessMode,
      stage: f.stage,
      enabled: f.enabled,
      driverOptions,
    };
    try {
      if (d) await api.editarDispositivo(d.id, datos);
      else
        await api.crearDispositivo({
          ...datos,
          centerId,
          ...(pasarela && f.gatewayDoorKey.trim() ? { outputs: [{ outputNumber: 1, name: "dout1", gatewayDoorKey: f.gatewayDoorKey.trim() }] } : {}),
        });
      onHecho();
    } catch (e) {
      setError(msgError(e));
    }
  };

  return (
    <Modal
      wide
      title={d ? `Dispositivo «${d.name}»` : "Nuevo dispositivo"}
      onClose={onCerrar}
      footer={
        <div className="flex justify-end gap-2">
          <button className={btnSecondary} onClick={onCerrar}>
            Cancelar
          </button>
          <button className={btnPrimary} disabled={!f.name.trim()} onClick={() => void guardar()}>
            Guardar
          </button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <TextField label="Nombre" value={f.name} onChange={(v) => set("name", v)} />
        <TextField label="Modelo" value={f.model} onChange={(v) => set("model", v)} />
        <SelectField label="Conexión" value={f.connectionType} onChange={(v) => set("connectionType", v as ConnectionType)}>
          {CONNECTION_TYPES.map((t) => (
            <option key={t} value={t}>
              {etqConexion(t)}
            </option>
          ))}
        </SelectField>
        <TextField label="Nº de serie" value={f.serial} onChange={(v) => set("serial", v)} />
        <TextField label="IMEI" value={f.imei} onChange={(v) => set("imei", v)} />
        <TextField label="Teléfono de la SIM (al que se llama)" value={f.phoneNumber} onChange={(v) => set("phoneNumber", v)} />
        {f.connectionType === "gateway" && (
          <>
            <TextField label="Clave en la pasarela" value={f.gatewayKey} onChange={(v) => set("gatewayKey", v.toLowerCase())} placeholder="reus-puerta-01" />
            {!d && <TextField label="Clave de su puerta en la pasarela" value={f.gatewayDoorKey} onChange={(v) => set("gatewayDoorKey", v.toLowerCase())} placeholder="reus-principal" />}
          </>
        )}
        {f.connectionType !== "mock" && f.connectionType !== "gateway" && (
          <>
            <TextField label="Endpoint (https://host:puerto)" value={f.endpoint} onChange={(v) => set("endpoint", v)} />
            <TextField label="Variable de entorno con las credenciales" value={f.credentialsSecretName} onChange={(v) => set("credentialsSecretName", v.toUpperCase())} placeholder="SS_RUT241_REUS" />
            <TextField label="Opciones del adapter (JSON, sin secretos)" value={f.driverOptions} onChange={(v) => set("driverOptions", v)} />
          </>
        )}
        <SelectField label="Apertura por llamada" value={f.phoneAccessMode} onChange={(v) => set("phoneAccessMode", v as typeof f.phoneAccessMode)}>
          <option value="rut_whitelist">Lista de teléfonos en el RUT241</option>
          <option value="none">No abre por llamada</option>
        </SelectField>
        <SelectField label="Etapa" value={f.stage} onChange={(v) => set("stage", v as DeviceStage)}>
          <option value="lab">Laboratorio (sin puerta; sólo personal)</option>
          <option value="production">Producción (abre para clientes)</option>
        </SelectField>
        <CheckField label="Habilitado" checked={f.enabled} onChange={(v) => set("enabled", v)} />
      </div>
      {f.connectionType === "gateway" && (
        <p className="mt-2 text-[12px] text-slate-400">
          Por la pasarela del VPS: aquí sólo van las claves de su registro (dispositivos.json). La IP del router, sus credenciales y la duración del impulso están en el
          VPS y nunca en Mobilink.
        </p>
      )}
      {f.connectionType !== "mock" && f.connectionType !== "gateway" && (
        <p className="mt-2 text-[12px] text-slate-400">
          Las credenciales NO se guardan aquí: van en una variable de entorno del servidor (en Render) con el JSON {"{"}"username","password"{"}"}; aquí sólo su nombre.
        </p>
      )}
      {!d && <p className="mt-2 text-[12px] text-slate-400">Se crea con una salida (la del RUT241); se pueden añadir más.</p>}
      {error && <ErrorBox>{error}</ErrorBox>}
    </Modal>
  );
}

function FormSalida({ o, gateway, onCerrar, onHecho }: { o: Dispositivo["outputs"][number]; gateway: boolean; onCerrar: () => void; onHecho: () => void }) {
  const [f, setF] = useState({ name: o.name, pulseDurationMs: String(o.pulseDurationMs), gatewayDoorKey: o.gatewayDoorKey ?? "", enabled: o.enabled });
  const [error, setError] = useState<string | null>(null);
  const guardar = async () => {
    setError(null);
    const pulso = Number(f.pulseDurationMs);
    if (!gateway && !(pulso >= 500 && pulso <= 10_000)) return setError("El pulso va de 500 a 10000 ms.");
    try {
      await api.editarSalida(o.id, {
        name: f.name,
        enabled: f.enabled,
        ...(gateway ? { gatewayDoorKey: f.gatewayDoorKey.trim() || null } : { pulseDurationMs: Number(f.pulseDurationMs) }),
      });
      onHecho();
    } catch (e) {
      setError(msgError(e));
    }
  };
  return (
    <Modal
      title={`Salida ${o.outputNumber}`}
      onClose={onCerrar}
      footer={
        <div className="flex justify-end gap-2">
          <button className={btnSecondary} onClick={onCerrar}>
            Cancelar
          </button>
          <button className={btnPrimary} disabled={!f.name.trim()} onClick={() => void guardar()}>
            Guardar
          </button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <TextField label="Nombre" value={f.name} onChange={(v) => setF((x) => ({ ...x, name: v }))} />
        {gateway ? (
          <TextField label="Clave de la puerta en la pasarela" value={f.gatewayDoorKey} onChange={(v) => setF((x) => ({ ...x, gatewayDoorKey: v.toLowerCase() }))} placeholder="reus-principal" />
        ) : (
          <TextField label="Pulso (ms, 500–10000)" value={f.pulseDurationMs} onChange={(v) => setF((x) => ({ ...x, pulseDurationMs: v.replace(/\D/g, "") }))} />
        )}
        <CheckField label="Habilitada" checked={f.enabled} onChange={(v) => setF((x) => ({ ...x, enabled: v }))} />
      </div>
      {gateway && <p className="mt-2 text-[12px] text-slate-400">La duración del impulso la fija el registro del VPS, no Mobilink.</p>}
      {error && <ErrorBox>{error}</ErrorBox>}
    </Modal>
  );
}
