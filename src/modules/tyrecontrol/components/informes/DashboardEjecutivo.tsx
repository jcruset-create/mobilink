import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { obtenerKpis, obtenerEstadoFlota, obtenerInventarioNeumaticos, inventarioPor, montajesInforme } from "../../services/informes";
import { agruparInventario, problemaRuedas, type InventarioNeumaticos } from "../../services/inventarioNeumaticos";
import type { KpisInformes, EstadoFlota, DimensionTotal, FiltrosInformes, MontajesInforme } from "../../types/informes";
import { KpiCard } from "./KpiCard";
import { Donut, BarList } from "./charts";
import { useTyreAuth } from "../../contexts/TyreAuthContext";

function Seccion({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <div className="mb-4">
      <div className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">{titulo}</div>
      {children}
    </div>
  );
}

// Cuerpo del dashboard ejecutivo (KPIs + gráficos). Recibe los filtros ya
// resueltos, para poder usarse tanto en la landing (Dashboard) como en la
// sección Informes sin duplicar lógica.
export function DashboardEjecutivo({ filtros }: { filtros: FiltrosInformes }) {
  // Un cliente no ve la plantilla de Mobilink. Además, tecnicos_activos se
  // cuenta en GLOBAL en la RPC (todos los técnicos con acceso APK, sin filtro
  // de empresa), así que para un cliente ni siquiera sería "su" dato.
  const { perfil } = useTyreAuth();
  const esCliente = perfil?.rol === "cliente" && !perfil?.es_superadmin;
  // Dónde están todas las gomas y las ruedas vacías: solo el superadmin
  // (Jordi, 03/12/2026). Los demás ven los montados y su estado.
  const esSuper = !!perfil?.es_superadmin;
  const [inventario, setInventario] = useState<InventarioNeumaticos | null>(null);
  const [verRuedas, setVerRuedas] = useState(false);
  const navigate = useNavigate();
  const [kpis, setKpis] = useState<KpisInformes | null>(null);
  const [flota, setFlota] = useState<EstadoFlota | null>(null);
  const [medidas, setMedidas] = useState<DimensionTotal[]>([]);
  const [montajes, setMontajes] = useState<MontajesInforme | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let vivo = true;
    setCargando(true); setError("");
    Promise.all([obtenerKpis(filtros), obtenerEstadoFlota(filtros), inventarioPor(filtros, "medida"),
                 montajesInforme(filtros, "ambos").catch(() => null)])
      .then(([k, f, m, mo]) => { if (!vivo) return; setKpis(k); setFlota(f); setMedidas(m); setMontajes(mo); })
      .catch((e) => { if (vivo) setError(e?.message || "No se pudieron cargar los indicadores"); })
      .finally(() => { if (vivo) setCargando(false); });
    if (esSuper) obtenerInventarioNeumaticos(filtros).then((i) => { if (vivo) setInventario(i); }).catch(() => { if (vivo) setInventario(null); });
    return () => { vivo = false; };
  }, [filtros, esSuper]);

  if (cargando && !kpis) return <div className="text-slate-400">Cargando indicadores…</div>;
  if (error) return <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-200">{error}</div>;
  if (!kpis) return null;

  const irInventario = () => navigate("/tyrecontrol/informes/inventario");
  const irFlota = () => navigate("/tyrecontrol/informes/estado-flota");
  const irAlertas = () => navigate("/tyrecontrol/informes/alertas");

  return (
    <div>
      <Seccion titulo="Flota">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <KpiCard title="Vehículos activos" value={kpis.vehiculos_activos} onClick={irFlota} />
          <KpiCard title="Pendientes de revisión" value={kpis.vehiculos_pendientes} tono={kpis.vehiculos_pendientes > 0 ? "warn" : "ok"} onClick={irAlertas} />
          <KpiCard title="Revisados (periodo)" value={kpis.vehiculos_revisados} tono="info" onClick={irFlota} />
          <KpiCard title="Revisiones realizadas" value={kpis.revisiones_total} hint="En el periodo del filtro" />
        </div>
      </Seccion>

      <Seccion titulo="Neumáticos">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <KpiCard title="Montados" value={kpis.neumaticos_montados} tono="info" onClick={irInventario} />
          <KpiCard title="En su mínimo" value={kpis.neumaticos_bajo_minimo} tono={kpis.neumaticos_bajo_minimo > 0 ? "danger" : "ok"} hint="Para cambiar" onClick={irAlertas} />
          <KpiCard title="Próximos a sustituir" value={kpis.neumaticos_proximos} tono={kpis.neumaticos_proximos > 0 ? "warn" : "ok"} hint="A 1 mm del mínimo o por confirmar" onClick={irAlertas} />
          {!esCliente && <KpiCard title="Técnicos activos" value={kpis.tecnicos_activos} />}
        </div>
      </Seccion>

      {esSuper && inventario && (() => {
        const { total, tarjetas } = agruparInventario(inventario.por_estado);
        const malas = inventario.vehiculos ?? [];
        return (
          <Seccion titulo="Dónde están las gomas · solo superadministrador">
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <KpiCard title="Total controlados" value={total} hint="Todas las gomas con ficha" onClick={irInventario} />
              {tarjetas.filter((t) => t.grupo !== "montados").map((t) => (
                <KpiCard key={t.grupo} title={t.nombre} value={t.n} hint={t.ayuda}
                  tono={t.grupo === "no_localizados" && t.n > 0 ? "warn" : undefined} onClick={irInventario} />
              ))}
              <KpiCard title="Vehículos con ruedas vacías" value={malas.length} tono={malas.length > 0 ? "danger" : "ok"}
                hint={malas.length ? (verRuedas ? "Pulsa para ocultar la lista" : "Pulsa para ver cuáles") : "Todas las ruedas con goma"}
                onClick={() => setVerRuedas((x) => !x)} />
            </div>
            {verRuedas && malas.length > 0 && (
              <div className="mt-2 overflow-x-auto rounded-lg border border-rose-500/40 bg-slate-900">
                <table className="w-full text-xs">
                  <thead className="text-[10px] uppercase text-slate-500">
                    <tr><th className="px-3 py-1.5 text-left">Vehículo</th><th className="px-3 py-1.5 text-left">Nº</th>
                      {!filtros.empresaId && <th className="px-3 py-1.5 text-left">Empresa</th>}
                      <th className="px-3 py-1.5 text-right">Gomas / ruedas</th><th className="px-3 py-1.5 text-left">Qué pasa</th></tr>
                  </thead>
                  <tbody>
                    {malas.map((v) => (
                      <tr key={v.id} className="cursor-pointer border-t border-slate-700/60 hover:bg-slate-800" onClick={() => navigate(`/tyrecontrol/vehiculos/${v.id}`)}>
                        <td className="px-3 py-1.5 font-semibold text-sky-300">{v.matricula}</td>
                        <td className="px-3 py-1.5 text-slate-400">{v.numero_unidad ?? "—"}</td>
                        {!filtros.empresaId && <td className="px-3 py-1.5 text-slate-400">{v.empresa ?? "—"}</td>}
                        <td className="px-3 py-1.5 text-right tabular-nums text-slate-300">{v.montadas} / {v.posiciones}</td>
                        <td className="px-3 py-1.5 text-slate-300">{problemaRuedas(v)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {inventario.sin_gomas > 0 && (
                  <div className="border-t border-slate-700/60 px-3 py-1.5 text-[11px] text-slate-500">
                    Además, {inventario.sin_gomas} vehículo(s) activos sin ninguna goma montada (sin dar de alta sus ruedas).
                  </div>
                )}
              </div>
            )}
          </Seccion>
        );
      })()}

      <Seccion titulo="Operaciones (periodo)">
        {/* El Dashboard cuenta el trabajo del TALLER. Si en el periodo caen
            albaranes del histórico importado, sus montajes se enseñan aparte
            en vez de sumarse a la tarjeta: son trabajos de hace años, no de
            este mes. La cifra de siempre (kpis.op_montajes) sigue siendo la
            suma de las dos. */}
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <KpiCard title="Montajes" value={kpis.op_montajes - (montajes?.total_historico ?? 0)} />
          <KpiCard title="Cambios de posición" value={kpis.op_rotaciones} />
          <KpiCard title="Reparaciones" value={kpis.op_reparaciones} />
          <KpiCard title="Sustituciones" value={kpis.op_sustituciones} />
          <KpiCard title="Descartes" value={kpis.op_descartes} />
        </div>
        {(montajes?.total_historico ?? 0) > 0 && (
          <button onClick={() => navigate("/tyrecontrol/informes/montajes")}
            className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-800/60 p-2 text-left text-xs text-slate-300 hover:bg-slate-700/60">
            Además, <b className="text-slate-100">{montajes?.total_historico}</b> montajes del histórico importado en este
            periodo, que no son trabajo del taller. Ver el informe de montajes →
          </button>
        )}
      </Seccion>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-lg bg-slate-800 p-4">
          <div className="mb-3 text-[11px] font-bold uppercase text-slate-400">Estado de la flota</div>
          {flota && (
            <Donut
              segmentos={[
                { etiqueta: "Correcto", valor: flota.correcto, color: "#22c55e" },
                { etiqueta: "Revisar", valor: flota.revisar, color: "#f59e0b" },
                { etiqueta: "Urgente", valor: flota.urgente, color: "#ef4444" },
                { etiqueta: "Pendiente", valor: flota.pendiente, color: "#475569" },
              ]}
            />
          )}
        </div>
        <div className="rounded-lg bg-slate-800 p-4">
          <div className="mb-3 text-[11px] font-bold uppercase text-slate-400">Neumáticos por medida (top)</div>
          <BarList items={medidas.slice(0, 8).map((m) => ({ etiqueta: m.etiqueta, valor: m.total }))} />
        </div>
      </div>
    </div>
  );
}
