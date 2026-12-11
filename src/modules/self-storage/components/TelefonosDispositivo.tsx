/**
 * Teléfonos de un dispositivo (los que abren llamando):
 *
 *   · calculados por Mobilink (contratos, autorizados, temporales): no se
 *     tocan aquí, salen solos de los contratos;
 *   · protegidos (administración, centralitas verificadas): nunca se retiran;
 *   · importados: estaban en el router y se conservan hasta clasificarlos;
 *   · lo que el router tiene DE VERDAD (última lectura) y las diferencias.
 *
 * INCIDENCIA DE SEGURIDAD: un teléfono retirado en Mobilink que el router aún
 * tiene puede seguir abriendo hasta que la sincronización lo quite.
 */

import { useCallback, useEffect, useState } from "react";
import * as api from "../services/api";
import type { Dispositivo, SyncStatus, TelefonoRegistrado, VistaPreviaSync, VistaTelefonos } from "../types";
import { Aviso, CheckField, ErrorBox, Modal, Pill, SelectField, TextField, btnMini, btnPrimary, btnSecondary, fechaHora, msgError } from "./ui";

const ETQ_TITULAR = { customer: "cliente", member: "autorizado", temporary: "temporal" } as const;
const esCorto = (n: string) => /^\d{3,8}$/.test(n);

export function ChipSync({ estado }: { estado: SyncStatus | null | undefined }) {
  if (!estado) return <span className="text-slate-500">—</span>;
  const c: Record<SyncStatus, [string, string]> = {
    synced: ["Sincronizado", "bg-emerald-500/20 text-emerald-300"],
    pending: ["Pendiente", "bg-amber-500/20 text-amber-300"],
    processing: ["En curso", "bg-sky-500/20 text-sky-300"],
    failed: ["Error · reintentará", "bg-rose-500/20 text-rose-300"],
    manual_review: ["Revisión manual", "bg-fuchsia-500/20 text-fuchsia-300"],
  };
  return <Pill className={c[estado][1]}>{c[estado][0]}</Pill>;
}

/** Hay un retirado que el router aún tiene (y la cola no ha podido quitarlo). */
export const hayIncidencia = (d: Pick<Dispositivo, "pendingRemovals" | "syncStatus">) => (d.pendingRemovals?.length ?? 0) > 0 && d.syncStatus !== "synced";

export function AvisoIncidencia({ telefonos }: { telefonos: string[] }) {
  return (
    <Aviso tono="mal">
      <b>Incidencia de seguridad:</b> {telefonos.length === 1 ? "un teléfono retirado sigue" : `${telefonos.length} teléfonos retirados siguen`} en el router y{" "}
      {telefonos.length === 1 ? "puede" : "pueden"} abrir llamando ({telefonos.join(", ")}). Se reintenta solo; si no se resuelve, revisa la conexión del router.
    </Aviso>
  );
}

function Grupo({ titulo, lista, tono }: { titulo: string; lista: string[] | null; tono: string }) {
  return (
    <div>
      <div className={`text-[11px] font-semibold uppercase ${tono}`}>
        {titulo} ({lista?.length ?? "—"})
      </div>
      <div className="font-mono text-[12px] text-slate-300">{lista === null ? "sin leer" : lista.join(", ") || "ninguno"}</div>
    </div>
  );
}

/**
 * VISTA PREVIA OBLIGATORIA antes de escribir en el router (INC-06). Enseña
 * lo actual, protegidos, a añadir, a quitar, se quedan, desconocidos y avisos.
 * Sólo se escribe al confirmar, y sólo ESE plan (su huella): si cambió
 * entretanto, el servidor lo rechaza y hay que volver a revisarlo.
 */
export function VistaPreviaSincronizacion({ deviceId, nombre, onCerrar, onHecho }: { deviceId: string; nombre: string; onCerrar: () => void; onHecho: () => void }) {
  const [v, setV] = useState<VistaPreviaSync | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acepto, setAcepto] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [vuelta, setVuelta] = useState(0);
  useEffect(() => {
    let vigente = true;
    api.vistaPreviaSync(deviceId).then(
      (x) => vigente && (setV(x), setAcepto(false), setError(null)),
      (e) => vigente && setError(msgError(e))
    );
    return () => {
      vigente = false;
    };
  }, [deviceId, vuelta]);
  const cargar = () => {
    setV(null);
    setVuelta((n) => n + 1);
  };
  const confirmar = async () => {
    if (!v || enviando) return;
    setEnviando(true);
    setError(null);
    try {
      await api.sincronizarDispositivo(deviceId, v.planHash);
      onHecho();
    } catch (e) {
      setError(`${msgError(e)} Vuelve a cargar la vista previa.`);
      setEnviando(false);
    }
  };
  const necesitaCasilla = !!v && (v.sensitive || v.toRemove.length > 0);
  return (
    <Modal
      wide
      title={`Vista previa de la sincronización · ${nombre}`}
      onClose={onCerrar}
      footer={
        <div className="flex justify-end gap-2">
          <button className={btnSecondary} onClick={onCerrar}>
            Cancelar
          </button>
          <button className={btnSecondary} disabled={enviando} onClick={cargar}>
            Recalcular
          </button>
          <button className={btnPrimary} disabled={!v || enviando || (necesitaCasilla && !acepto)} onClick={() => void confirmar()}>
            {enviando ? "Aplicando…" : "Confirmar y aplicar este plan"}
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-[13px]">
        {error && <ErrorBox>{error}</ErrorBox>}
        {!v && !error && <p className="text-slate-400">Calculando… (no se escribe nada en el router)</p>}
        {v && (
          <>
            <p className="text-[12px] text-slate-400">
              Nada se ha escrito todavía. Última lectura del router: {fechaHora(v.readAt)}. Los protegidos nunca se quitan y los desconocidos se conservan.
            </p>
            {v.warnings.map((w) => (
              <Aviso key={w.code} tono={w.code === "BAJAS_MASIVAS" || w.code === "LISTA_VACIA" ? "mal" : "aviso"}>
                <b>{w.code}</b>: {w.message}
              </Aviso>
            ))}
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              <Grupo titulo="Actual en el router" lista={v.current} tono="text-slate-400" />
              <Grupo titulo="Protegidos (nunca se quitan)" lista={v.protected} tono="text-emerald-300" />
              <Grupo titulo="A añadir" lista={v.toAdd} tono="text-sky-300" />
              <Grupo titulo="A quitar" lista={v.toRemove} tono="text-rose-300" />
              <Grupo titulo="Se quedan" lista={v.staying} tono="text-slate-300" />
              <Grupo titulo="Desconocidos (se conservan)" lista={v.unknown} tono="text-amber-300" />
            </div>
            {necesitaCasilla && (
              <CheckField
                label={`He revisado el plan: se QUITARÁN ${v.toRemove.length} teléfono(s) del router y dejarán de poder abrir llamando.`}
                checked={acepto}
                onChange={setAcepto}
              />
            )}
            <p className="text-[11px] text-slate-500">Huella del plan: {v.planHash.slice(0, 12)}…</p>
          </>
        )}
      </div>
    </Modal>
  );
}

export function TelefonosDispositivo({ d, gestiona, onCerrar, onCambio }: { d: Dispositivo; gestiona: boolean; onCerrar: () => void; onCambio: () => void }) {
  const [v, setV] = useState<VistaTelefonos | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [baja, setBaja] = useState<TelefonoRegistrado | null>(null);
  const [nuevo, setNuevo] = useState({ phone: "", label: "", kind: "protected" as "protected" | "imported", shortVerified: false });
  const [previa, setPrevia] = useState(false);

  const cargar = useCallback(async () => {
    try {
      setV(await api.telefonosDispositivo(d.id));
      setError(null);
    } catch (e) {
      setError(msgError(e));
    }
  }, [d.id]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  const hacer = async (que: string, fn: () => Promise<VistaTelefonos | unknown>) => {
    setOcupado(que);
    setError(null);
    try {
      const r = await fn();
      if (r && typeof r === "object" && "registered" in r) setV(r as VistaTelefonos);
      else await cargar();
      onCambio();
    } catch (e) {
      setError(msgError(e));
    } finally {
      setOcupado(null);
    }
  };

  const importar = (phones: string[], kind: "protected" | "imported") =>
    hacer(`importar-${phones.join(",")}`, () =>
      api.importarTelefonosDispositivo(d.id, { phones, kind, label: kind === "protected" ? "Administración" : null, shortVerified: phones.some(esCorto) })
    );

  const dif = v?.differences;
  return (
    <Modal wide title={`Teléfonos · ${d.name}`} onClose={onCerrar}>
      {previa && (
        <VistaPreviaSincronizacion
          deviceId={d.id}
          nombre={d.name}
          onCerrar={() => setPrevia(false)}
          onHecho={() => {
            setPrevia(false);
            void cargar();
            onCambio();
          }}
        />
      )}
      <div className="space-y-4 text-[13px]">
        {error && <ErrorBox>{error}</ErrorBox>}
        {!v && !error && <p className="text-slate-400">Cargando…</p>}
        {v && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <ChipSync estado={v.sync.status} />
              <span className="text-[12px] text-slate-400">
                Último éxito {fechaHora(v.sync.lastSuccessAt)} · última lectura del router {fechaHora(v.sync.deviceListAt)}
                {v.sync.status === "failed" && v.sync.nextAttemptAt ? ` · reintento ${fechaHora(v.sync.nextAttemptAt)}` : ""}
              </span>
              {gestiona && (
                <span className="ml-auto flex gap-1">
                  <button className={btnMini} disabled={ocupado !== null} onClick={() => void hacer("leer", () => api.leerTelefonosRouter(d.id))}>
                    {ocupado === "leer" ? "Leyendo…" : "Leer del router"}
                  </button>
                  <button className={btnMini} disabled={ocupado !== null} onClick={() => setPrevia(true)}>
                    {v.sync.status === "manual_review" ? "Revisado: ver plan y sincronizar" : "Sincronizar (ver plan)"}
                  </button>
                </span>
              )}
            </div>
            {v.sync.error && v.sync.status !== "synced" && <div className="text-[12px] text-rose-300">{v.sync.error}</div>}
            {v.sync.status === "manual_review" && (
              <Aviso tono="aviso">
                La sincronización está parada a la espera de una persona (el router quedó a medias, el grupo no es el esperado o ha fallado muchas veces). Revisa el router y pulsa
                «Revisado: ver plan y sincronizar».
              </Aviso>
            )}
            {v.securityIncident && <AvisoIncidencia telefonos={dif?.revokedStillOnDevice.length ? dif.revokedStillOnDevice : (d.pendingRemovals ?? [])} />}

            {dif && (dif.unregisteredOnDevice.length > 0 || dif.missingOnDevice.length > 0) && (
              <section className="space-y-2 rounded-lg border border-amber-500/40 p-3">
                <div className="text-[11px] font-semibold uppercase text-amber-300">Diferencias con el router</div>
                {dif.unregisteredOnDevice.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-slate-300">En el router y sin registrar en Mobilink (se conservan; clasifícalos):</div>
                    {dif.unregisteredOnDevice.map((n) => (
                      <div key={n} className="flex flex-wrap items-center gap-2 rounded bg-slate-900 px-2 py-1">
                        <span className="font-mono">{n}</span>
                        {esCorto(n) && <Pill className="bg-slate-700 text-slate-300">número corto</Pill>}
                        {gestiona && (
                          <span className="ml-auto flex gap-1">
                            <button className={btnMini} disabled={ocupado !== null} onClick={() => void importar([n], "protected")}>
                              {esCorto(n) ? "Proteger (centralita verificada)" : "Proteger"}
                            </button>
                            <button className={btnMini} disabled={ocupado !== null} onClick={() => void importar([n], "imported")}>
                              Importar
                            </button>
                          </span>
                        )}
                      </div>
                    ))}
                    {gestiona && dif.unregisteredOnDevice.length > 1 && (
                      <button className={btnMini} disabled={ocupado !== null} onClick={() => void importar(dif.unregisteredOnDevice, "imported")}>
                        Importar todos (se conservan sin proteger)
                      </button>
                    )}
                  </div>
                )}
                {dif.missingOnDevice.length > 0 && (
                  <div className="text-slate-300">
                    Deberían estar y el router no los tiene: <span className="font-mono">{dif.missingOnDevice.join(", ")}</span>
                  </div>
                )}
              </section>
            )}

            <section className="space-y-1">
              <div className="text-[11px] font-semibold uppercase text-slate-400">Protegidos e importados ({v.registered.length})</div>
              {v.registered.length === 0 && (
                <p className="text-[12px] text-slate-400">
                  Ninguno. Antes de sincronizar un router que ya tiene números (los de administración), léelo y protégelos: así nunca se retiran.
                </p>
              )}
              {v.registered.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center gap-2 rounded bg-slate-900 px-2 py-1">
                  <span className="font-mono">{r.phone}</span>
                  <Pill className={r.kind === "protected" ? "bg-emerald-500/20 text-emerald-300" : "bg-slate-600/40 text-slate-300"}>
                    {r.kind === "protected" ? "Protegido" : "Importado"}
                  </Pill>
                  {r.label && <span className="text-slate-400">{r.label}</span>}
                  {gestiona && (
                    <button className={`${btnMini} ml-auto`} onClick={() => setBaja(r)}>
                      Dar de baja
                    </button>
                  )}
                </div>
              ))}
              {gestiona && (
                <div className="grid grid-cols-1 items-end gap-2 pt-2 sm:grid-cols-5">
                  <TextField label="Teléfono" value={nuevo.phone} onChange={(x) => setNuevo((f) => ({ ...f, phone: x }))} placeholder="+34 6XX XXX XXX" />
                  <TextField label="Etiqueta" value={nuevo.label} onChange={(x) => setNuevo((f) => ({ ...f, label: x }))} placeholder="Administración" />
                  <SelectField label="Clase" value={nuevo.kind} onChange={(x) => setNuevo((f) => ({ ...f, kind: x as "protected" | "imported" }))}>
                    <option value="protected">Protegido</option>
                    <option value="imported">Importado</option>
                  </SelectField>
                  <CheckField label="Número corto verificado" checked={nuevo.shortVerified} onChange={(x) => setNuevo((f) => ({ ...f, shortVerified: x }))} />
                  <button
                    className={btnPrimary}
                    disabled={!nuevo.phone.trim() || ocupado !== null}
                    onClick={() =>
                      void hacer("alta", async () => {
                        const r = await api.registrarTelefonoDispositivo(d.id, { phone: nuevo.phone, kind: nuevo.kind, label: nuevo.label || null, shortVerified: nuevo.shortVerified });
                        setNuevo({ phone: "", label: "", kind: "protected", shortVerified: false });
                        return r;
                      })
                    }
                  >
                    Registrar
                  </button>
                </div>
              )}
            </section>

            <section className="space-y-1">
              <div className="text-[11px] font-semibold uppercase text-slate-400">Calculados por Mobilink ({v.calculated.length})</div>
              <p className="text-[12px] text-slate-500">Salen de los contratos activos, los autorizados y los accesos temporales. Se cambian desde el cliente o el contrato.</p>
              {v.calculated.map((c) => (
                <div key={c.phone} className="flex flex-wrap items-center gap-2 rounded bg-slate-900 px-2 py-1">
                  <span className="font-mono">{c.phone}</span>
                  <span className="text-slate-400">{c.holders.map((h) => `${h.nombre} (${ETQ_TITULAR[h.tipo] ?? h.tipo})`).join(", ") || "—"}</span>
                </div>
              ))}
            </section>

            <section className="space-y-1">
              <div className="text-[11px] font-semibold uppercase text-slate-400">En el router (última lectura)</div>
              <div className="font-mono text-[12px] text-slate-300">{v.onDevice ? v.onDevice.join(", ") || "vacío" : "Aún no se ha leído. Pulsa «Leer del router»."}</div>
            </section>
          </>
        )}
        {baja && (
          <BajaRegistrado
            r={baja}
            onCerrar={() => setBaja(null)}
            onConfirmar={(removeFromDevice, reason) =>
              void hacer("baja", async () => {
                const x = await api.bajaTelefonoDispositivo(d.id, baja.id, { removeFromDevice, reason });
                setBaja(null);
                return x;
              })
            }
          />
        )}
      </div>
    </Modal>
  );
}

function BajaRegistrado({ r, onCerrar, onConfirmar }: { r: TelefonoRegistrado; onCerrar: () => void; onConfirmar: (quitar: boolean, motivo: string) => void }) {
  const [quitar, setQuitar] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [seguro, setSeguro] = useState(false);
  return (
    <Modal
      title={`Dar de baja ${r.phone}`}
      onClose={onCerrar}
      footer={
        <div className="flex justify-end gap-2">
          <button className={btnSecondary} onClick={onCerrar}>
            Cancelar
          </button>
          <button className={btnPrimary} disabled={!motivo.trim() || (quitar && !seguro)} onClick={() => onConfirmar(quitar, motivo.trim())}>
            Dar de baja
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-[13px]">
        <TextField label="Motivo" value={motivo} onChange={setMotivo} placeholder="Ya no trabaja aquí, número cambiado…" />
        <CheckField label="Quitarlo también del router" checked={quitar} onChange={setQuitar} />
        {!quitar && <p className="text-[12px] text-slate-400">Sin marcarlo, el número deja de estar registrado pero sigue en el router: nadie pierde el acceso por un clic.</p>}
        {quitar && (
          <>
            <Aviso tono="aviso">
              Se quitará del router en la próxima sincronización, salvo que un contrato o acceso vigente lo siga justificando.
              {r.kind === "protected" ? " Es un acceso PROTEGIDO (administración): comprueba que no es el tuyo ni el de la centralita." : ""}
            </Aviso>
            <CheckField label="Lo he comprobado" checked={seguro} onChange={setSeguro} />
          </>
        )}
      </div>
    </Modal>
  );
}
