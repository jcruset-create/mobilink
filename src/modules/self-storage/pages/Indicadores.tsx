/**
 * Indicadores: la foto del negocio de contratos en una pantalla.
 *
 * Contratos por situación, altas y bajas, ingresos recurrentes, tasa de
 * cancelación, duración media, fianzas y deuda. Cada cifra lleva debajo cómo
 * se calcula, para que no haya que adivinarlo; y las que piden una decisión
 * enlazan a la pantalla donde se toma.
 */

import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import * as api from "../services/api";
import type { IndicadoresContratos as Datos, MesIndicadores } from "../types";
import { Cabecera, Cargando, CheckField, ErrorBox, TableWrap, euros, fecha, msgError, tdCls, thCls } from "../components/ui";
import { useSelfStorage } from "../contexts/SelfStorageContext";

const num = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 });
const pct = (v: number | null) => (v == null ? "—" : `${num.format(v)} %`);
const meses = (v: number | null) => (v == null ? "—" : `${num.format(v)} meses`);
/** «1 baja», «3 bajas». */
const n = (v: number, uno: string, varios: string) => `${v} ${v === 1 ? uno : varios}`;
const NOMBRE_MES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const mesCorto = (m: string) => `${NOMBRE_MES[Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;

function Cifra({ titulo, valor, nota, tono, a }: { titulo: string; valor: string; nota?: string; tono?: "mal" | "aviso" | "bien"; a?: string }) {
  const color = tono === "mal" ? "text-rose-300" : tono === "aviso" ? "text-amber-300" : tono === "bien" ? "text-emerald-300" : "text-slate-100";
  const cuerpo = (
    <>
      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{titulo}</div>
      <div className={`mt-1 text-2xl font-black ${color}`}>{valor}</div>
      {nota && <div className="text-[11px] leading-snug text-slate-500">{nota}</div>}
    </>
  );
  return a ? (
    <Link to={a} className="block rounded-lg bg-slate-800 p-4 hover:bg-slate-700/70">
      {cuerpo}
    </Link>
  ) : (
    <div className="rounded-lg bg-slate-800 p-4">{cuerpo}</div>
  );
}

function Grupo({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-[12px] font-bold uppercase tracking-wide text-slate-400">{titulo}</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{children}</div>
    </section>
  );
}

/** Altas y bajas de los últimos 12 meses, en barras; debajo, la tabla con los mismos datos. */
function AltasYBajas({ serie }: { serie: MesIndicadores[] }) {
  const max = Math.max(1, ...serie.map((s) => Math.max(s.starts, s.ends)));
  return (
    <section className="space-y-2">
      <h2 className="text-[12px] font-bold uppercase tracking-wide text-slate-400">Altas y bajas · últimos 12 meses</h2>
      <div className="rounded-lg bg-slate-800 p-4">
        <div className="mb-2 flex gap-4 text-[12px] text-slate-300">
          <span>
            <span className="mr-1 inline-block h-2 w-2 rounded-sm bg-emerald-400" />
            Altas (contratos activados)
          </span>
          <span>
            <span className="mr-1 inline-block h-2 w-2 rounded-sm bg-rose-400" />
            Bajas (contratos finalizados)
          </span>
        </div>
        <div className="flex h-32 items-end gap-1" role="img" aria-label="Altas y bajas por mes; los datos están en la tabla de debajo">
          {serie.map((s) => (
            <div key={s.month} className="flex h-full min-w-0 flex-1 flex-col justify-end">
              <div className="flex h-full items-end justify-center gap-0.5">
                <div className="w-1/2 rounded-t bg-emerald-400" style={{ height: `${(s.starts / max) * 100}%` }} title={`${mesCorto(s.month)}: ${s.starts} altas`} />
                <div className="w-1/2 rounded-t bg-rose-400" style={{ height: `${(s.ends / max) * 100}%` }} title={`${mesCorto(s.month)}: ${s.ends} bajas`} />
              </div>
              <div className="mt-1 truncate text-center text-[10px] text-slate-500">{mesCorto(s.month).slice(0, 3)}</div>
            </div>
          ))}
        </div>
      </div>
      <TableWrap>
        <thead>
          <tr>
            <th className={thCls}>Mes</th>
            <th className={thCls}>En vigor al empezar</th>
            <th className={thCls}>Altas</th>
            <th className={thCls}>Bajas</th>
            <th className={thCls}>Tasa de cancelación</th>
          </tr>
        </thead>
        <tbody>
          {[...serie].reverse().map((s) => (
            <tr key={s.month} className="border-t border-slate-700">
              <td className={tdCls}>{mesCorto(s.month)}</td>
              <td className={tdCls}>{s.liveAtStart}</td>
              <td className={tdCls}>{s.starts}</td>
              <td className={tdCls}>{s.ends}</td>
              <td className={tdCls}>{pct(s.churnRate)}</td>
            </tr>
          ))}
        </tbody>
      </TableWrap>
    </section>
  );
}

export default function Indicadores() {
  const { centroId, centros } = useSelfStorage();
  const [datos, setDatos] = useState<Datos | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [todos, setTodos] = useState(false);
  const centro = centros.find((c) => c.id === centroId);

  useEffect(() => {
    let vivo = true;
    api.indicadores(todos ? null : centroId).then(
      (d) => {
        if (!vivo) return;
        setDatos(d);
        setError(null);
      },
      (e) => vivo && setError(msgError(e))
    );
    return () => {
      vivo = false;
    };
  }, [centroId, todos]);

  const k = datos?.contracts;
  return (
    <div className="space-y-5">
      <Cabecera titulo="Indicadores" descripcion={`Contratos, ingresos recurrentes, fianzas y deuda${datos ? ` · a ${fecha(datos.asOf)}` : ""}.`} />
      {centros.length > 1 && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="max-w-xs">
            <CheckField label="Todos los centros" checked={todos} onChange={setTodos} />
          </div>
          {!todos && centro && <span className="text-sm text-slate-400">Centro: {centro.name}</span>}
        </div>
      )}
      {error && <ErrorBox>{error}</ErrorBox>}
      {!datos && !error && <Cargando />}
      {datos && k && (
        <>
          <Grupo titulo="Contratos">
            <Cifra titulo="En vigor" valor={String(k.liveContracts)} nota={`${k.activeContracts} sin nada pendiente; el resto, en baja, impago o suspendidos`} a="/self-storage/contratos" />
            <Cifra titulo="Nuevos este mes" valor={String(k.newThisMonth)} nota="Contratos activados en el mes" tono={k.newThisMonth > 0 ? "bien" : undefined} />
            <Cifra titulo="Pendientes de firma" valor={String(k.pendingSignature)} nota={`${datos.signatures.linksPending} con enlace de firma vivo${datos.signatures.linksExpired ? ` · ${datos.signatures.linksExpired} con el enlace caducado` : ""}`} tono={k.pendingSignature > 0 ? "aviso" : undefined} a="/self-storage/contratos" />
            <Cifra titulo="Pendientes de pago" valor={String(k.pendingPayment)} nota="Firmados, a falta del primer cobro" tono={k.pendingPayment > 0 ? "aviso" : undefined} a="/self-storage/contratos" />
            <Cifra titulo="En situación de impago" valor={String(k.inArrears)} nota={`${n(datos.debt.openCases, "impago abierto", "impagos abiertos")} · ${euros(datos.debt.openAmount)}${datos.debt.openCases ? ` · el más antiguo, ${datos.debt.oldestDays} días` : ""}`} tono={k.inArrears > 0 ? "mal" : undefined} a="/self-storage/impagos" />
            <Cifra titulo="Bajas programadas" valor={String(k.scheduledCancellations)} nota="En proceso de baja, con fecha de fin" a="/self-storage/contratos" />
            <Cifra titulo="Pendientes de devolución" valor={String(k.pendingReturn)} nota="Pasó la fecha de fin y no consta la entrega del trastero" tono={k.pendingReturn > 0 ? "mal" : undefined} a="/self-storage/tareas" />
            <Cifra titulo="Tareas pendientes" valor={String(datos.tasks.openTasks)} nota="Lo que tiene que decidir una persona" tono={datos.tasks.openTasks > 0 ? "aviso" : undefined} a="/self-storage/tareas" />
          </Grupo>

          <Grupo titulo="Ingresos y permanencia">
            <Cifra titulo="Ingresos mensuales recurrentes" valor={euros(k.mrrNet)} nota={`Sin IVA · ${euros(k.mrrGross)} con IVA. Cuotas de los contratos en vigor más sus conceptos recurrentes`} />
            <Cifra titulo="Tasa de cancelación del mes" valor={pct(k.churnRateMonth)} nota={`${n(k.endedThisMonth, "baja", "bajas")} este mes ÷ contratos en vigor al empezar el mes`} />
            <Cifra titulo="Tasa media · 12 meses" valor={pct(k.churnRateAvg12)} nota="Media de los meses ya cerrados" />
            <Cifra titulo="Duración media de los alquileres" valor={meses(k.avgDurationMonths)} nota={`De ${n(k.endedContracts, "contrato ya finalizado", "contratos ya finalizados")} · los que siguen llevan ${meses(k.avgTenureMonths)} de media`} />
          </Grupo>

          <Grupo titulo="Fianzas">
            <Cifra titulo="Fianzas depositadas" valor={euros(datos.deposits.heldTotal)} nota={`${n(datos.deposits.heldCount, "fianza cobrada", "fianzas cobradas")} y sin liquidar. No son ingresos`} a="/self-storage/fianzas" />
            <Cifra titulo="Pendientes de devolución" valor={euros(datos.deposits.pendingRefundTotal)} nota={`${datos.deposits.pendingRefundCount} de contratos ya acabados`} tono={datos.deposits.pendingRefundCount > 0 ? "aviso" : undefined} a="/self-storage/fianzas" />
            <Cifra titulo="Fuera de plazo" valor={String(datos.deposits.overdueRefundCount)} nota="Pasada la fecha límite de devolución" tono={datos.deposits.overdueRefundCount > 0 ? "mal" : undefined} a="/self-storage/fianzas" />
            <Cifra titulo="Pendientes de cobro" valor={euros(datos.deposits.pendingCollectionTotal)} nota="De contratos con la primera factura sin pagar" />
          </Grupo>

          <AltasYBajas serie={k.series} />
        </>
      )}
    </div>
  );
}
