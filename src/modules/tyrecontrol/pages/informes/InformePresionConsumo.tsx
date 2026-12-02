import { useInformesFiltros } from "./InformesLayout";
import PresionYConsumo from "./PresionYConsumo";

/**
 * Informes → Presión y consumo. La misma sección que se calculaba al final de
 * Consumos, en su propia pestaña. Usa el cliente y las fechas de arriba; sin
 * fechas, los últimos 90 días (hacen falta muchos días para concluir algo).
 */
const hoyMenos = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);

export default function InformePresionConsumo() {
  const { filtros } = useInformesFiltros();
  if (!filtros.empresaId) return <div className="text-slate-400">Elige un cliente arriba para ver la presión y el consumo.</div>;
  return (
    <div className="space-y-3">
      <h2 className="text-base font-black text-slate-100">Presión de neumáticos y consumo</h2>
      <PresionYConsumo empresaId={filtros.empresaId} desde={filtros.desde ?? hoyMenos(90)} hasta={filtros.hasta ?? hoyMenos(0)} />
    </div>
  );
}
