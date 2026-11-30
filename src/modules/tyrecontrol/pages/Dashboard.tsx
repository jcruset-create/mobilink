import { Navigate } from "react-router-dom";
import { useTyreAuth } from "../contexts/TyreAuthContext";
import { useFiltrosInformes } from "../hooks/useFiltrosInformes";
import { FiltroBarInformes } from "../components/informes/FiltroBarInformes";
import { DashboardEjecutivo } from "../components/informes/DashboardEjecutivo";

// Landing tras el login: dashboard ejecutivo con KPIs reales (mismos datos
// y filtros que la sección Informes). El detalle por informe vive en /informes.
export default function Dashboard() {
  const { perfil, pantallas } = useTyreAuth();
  const { filtros, setFiltros, esCliente, empresas, empresaFija } = useFiltrosInformes();

  // Este dashboard está pensado para el taller (operaciones, técnicos, stock).
  // Un cliente entra a ver su flota, así que va directo a su informe
  // ejecutivo. Se redirige AQUÍ y no solo en el login porque el enlace del
  // email aterriza en /dashboard: si no, el cliente vería esta pantalla cada
  // vez que entrase desde su correo.
  // Si a este cliente se le han limitado las pantallas y no tiene Informes, se
  // queda en el dashboard: redirigirle allí le dejaría en "no tienes acceso".
  const puedeInformes = pantallas === null || pantallas.includes("informes");
  if (esCliente && puedeInformes) return <Navigate to="/tyrecontrol/informes/ejecutivo" replace />;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-black">Dashboard</h1>
          <p className="text-sm text-slate-400">Bienvenido{perfil?.nombre ? `, ${perfil.nombre}` : ""}. Panel de Mobilink TyreControl.</p>
        </div>
        <FiltroBarInformes filtros={filtros} setFiltros={setFiltros} esCliente={esCliente} empresas={empresas} empresaFija={empresaFija} />
      </div>
      <DashboardEjecutivo filtros={filtros} />
    </div>
  );
}
