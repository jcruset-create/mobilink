/**
 * Indicadores de contratos (puro: recibe los contratos y la fecha, devuelve números).
 *
 * Definiciones, para que cada cifra se pueda explicar:
 *
 *   en vigor            contratos activados y no finalizados (activos o suspendidos)
 *   nuevos del mes      contratos ACTIVADOS en el mes en curso
 *   MRR                 suma de la cuota mensual de los contratos en vigor, más sus
 *                       conceptos recurrentes (seguro, etc.). Sin IVA y con IVA.
 *   tasa de cancelación contratos finalizados en el mes ÷ contratos en vigor al
 *                       empezar ese mes. Sin contratos al empezar el mes, no hay tasa.
 *   duración media      de los contratos ya finalizados: del inicio al fin, en meses.
 *   antigüedad media    de los que siguen en vigor: del inicio a hoy, en meses.
 *
 * Los cancelados antes de activarse no cuentan en nada de esto: nunca empezaron.
 * Las fechas llegan ya en día de Madrid (AAAA-MM-DD).
 */

export type ContratoKpi = {
  stage: string;
  status: string;
  /** Día en que se activó (o null si nunca llegó a activarse). */
  activatedOn: string | null;
  /** Día en que se finalizó (o null si no ha terminado). */
  terminatedOn: string | null;
  startDate: string;
  monthlyNet: number;
  monthlyGross: number;
  recurringNet: number;
  recurringGross: number;
};

export type MesKpi = { month: string; starts: number; ends: number; liveAtStart: number; churnRate: number | null };

export type Kpis = {
  activeContracts: number;
  liveContracts: number;
  pendingSignature: number;
  pendingPayment: number;
  inArrears: number;
  scheduledCancellations: number;
  pendingReturn: number;
  suspended: number;
  newThisMonth: number;
  endedThisMonth: number;
  mrrNet: number;
  mrrGross: number;
  churnRateMonth: number | null;
  churnRateAvg12: number | null;
  avgDurationMonths: number | null;
  avgTenureMonths: number | null;
  endedContracts: number;
  series: MesKpi[];
};

const r2 = (v: number) => Math.round(v * 100) / 100 + 0;
const DIAS_MES = 30.4375;
const dias = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const mesDe = (d: string) => d.slice(0, 7);

/** Los `n` meses que acaban en el de `hoy`, en orden: ["2026-01", …, "2026-12"]. */
export function ultimosMeses(hoy: string, n: number): string[] {
  const [y, m] = hoy.split("-").map(Number);
  return Array.from({ length: n }, (_, i) => {
    const t = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1));
    return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

export function calcularKpis(contratos: ContratoKpi[], hoy: string): Kpis {
  const por = (s: string) => contratos.filter((k) => k.stage === s).length;
  const enVigor = contratos.filter((k) => k.status === "active" || k.status === "suspended");
  const activados = contratos.filter((k) => k.activatedOn);
  const finalizados = activados.filter((k) => k.status === "terminated" && k.terminatedOn);
  const mesActual = mesDe(hoy);

  const meses = ultimosMeses(hoy, 12);
  const series: MesKpi[] = meses.map((month) => {
    const inicio = `${month}-01`;
    const starts = activados.filter((k) => mesDe(k.activatedOn!) === month).length;
    const ends = finalizados.filter((k) => mesDe(k.terminatedOn!) === month).length;
    // En vigor al empezar el mes: activado antes del día 1 y sin terminar antes de ese día.
    const liveAtStart = activados.filter((k) => k.activatedOn! < inicio && (!k.terminatedOn || k.status !== "terminated" || k.terminatedOn >= inicio)).length;
    return { month, starts, ends, liveAtStart, churnRate: liveAtStart > 0 ? r2((ends / liveAtStart) * 100) : null };
  });
  const actual = series[series.length - 1];
  // Media de los meses YA CERRADOS (el mes en curso está a medias y la bajaría).
  const cerrados = series.slice(0, -1).filter((s) => s.churnRate != null);
  const duraciones = finalizados.map((k) => Math.max(0, dias(k.activatedOn ?? k.startDate, k.terminatedOn!)) / DIAS_MES);
  const antiguedades = enVigor.filter((k) => k.activatedOn).map((k) => Math.max(0, dias(k.activatedOn!, hoy)) / DIAS_MES);
  const media = (v: number[]) => (v.length ? r2(v.reduce((s, x) => s + x, 0) / v.length) : null);

  return {
    activeContracts: por("active"),
    liveContracts: enVigor.length,
    pendingSignature: por("pending_signature"),
    pendingPayment: por("pending_payment"),
    inArrears: por("in_arrears"),
    scheduledCancellations: por("ending"),
    pendingReturn: por("pending_return"),
    suspended: por("suspended"),
    newThisMonth: activados.filter((k) => mesDe(k.activatedOn!) === mesActual).length,
    endedThisMonth: actual.ends,
    mrrNet: r2(enVigor.reduce((s, k) => s + k.monthlyNet + k.recurringNet, 0)),
    mrrGross: r2(enVigor.reduce((s, k) => s + k.monthlyGross + k.recurringGross, 0)),
    churnRateMonth: actual.churnRate,
    churnRateAvg12: cerrados.length ? r2(cerrados.reduce((s, x) => s + x.churnRate!, 0) / cerrados.length) : null,
    avgDurationMonths: media(duraciones),
    avgTenureMonths: media(antiguedades),
    endedContracts: finalizados.length,
    series,
  };
}
