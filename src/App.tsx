import { lazy, Suspense, type ReactNode } from "react";
import RecuperarDespliegue from "./components/RecuperarDespliegue";
import PestanaDelModulo from "./components/PestanaDelModulo";
import { Routes, Route, Navigate, useLocation } from "react-router-dom";

import SeaTarragonaV1 from "./SeaTarragonaV1";
import RoadsideOperatorPage from "./pages/RoadsideOperatorPage";
import WorkshopOperatorPage from "./pages/WorkshopOperatorPage";
import RoadsideTrackingPage from "./pages/RoadsideTrackingPage";
import OtfTrackingPage from "./pages/OtfTrackingPage";
import RoadsideReportPage from "./pages/RoadsideReportPage";
import SatisfactionPublicPage from "./pages/SatisfactionPublicPage";
import AltaOperarioPage from "./pages/AltaOperarioPage";
import FlotaMapPage from "./pages/FlotaMapPage";
import RecorridoFurgonetaPage from "./pages/RecorridoFurgonetaPage";
import OtfPage from "./pages/OtfPage";
import OtfTvPage from "./pages/OtfTvPage";
import VehiculoHistorialPage from "./pages/VehiculoHistorialPage";
import DashboardPage from "./pages/DashboardPage";
import LicensesPage from "./pages/LicensesPage";
import CentralSharingPage from "./pages/CentralSharingPage";
import TalleresPage from "./pages/TalleresPage";
import ProveedoresPage from "./pages/ProveedoresPage";
import BandejaExcepcionesPage from "./pages/BandejaExcepcionesPage";
import BandejaCalidadPage from "./pages/BandejaCalidadPage";
import RuedasValidacionPage from "./pages/RuedasValidacionPage";
import SatisfaccionPage from "./pages/SatisfaccionPage";
import EstadisticasAsistenciasPage from "./pages/EstadisticasAsistenciasPage";
import EstadisticasClientePage from "./pages/EstadisticasClientePage";
import ClientesFacturacionPage from "./pages/ClientesFacturacionPage";
import LugaresPage from "./pages/LugaresPage";
import OtfHistorialPage from "./pages/OtfHistorialPage";
import AdminEmpresasPage from "./pages/AdminEmpresasPage";
/**
 * Los productos que viven bajo su propia ruta se cargan bajo demanda: son
 * aplicaciones completas y no tiene sentido descargarlas (ni compilarlas en
 * el mismo trozo) cuando el usuario entra a otra cosa.
 */
const ConnectProApp = lazy(() => import("./modules/connectpro/ConnectProApp"));
// Mobilink Driver: el portal del conductor. Aparte porque lleva el mapa y no tiene sesión.
const DriverPortalPage = lazy(() => import("./pages/DriverPortalPage"));
import { DRIVER_UI } from "./modules/driver/activo";
const WorkPlannerApp = lazy(() => import("./modules/workplanner/WorkPlannerApp"));

import CobrosDashboard from "./modules/cobros/pages/CobrosDashboard";

import SafetyDashboard from "./modules/safety/pages/SafetyDashboard";
import Epis from "./modules/safety/pages/Epis";
import Entregas from "./modules/safety/pages/Entregas";
import StockEpis from "./modules/safety/pages/Stock";
import Documentos from "./modules/safety/pages/Documentos";
import Reuniones from "./modules/safety/pages/Reuniones";
import Formacion from "./modules/safety/pages/Formacion";
import Inspecciones from "./modules/safety/pages/Inspecciones";

import ToolControlDashboard from "./modules/toolcontrol/pages/ToolControlDashboard";
import Herramientas from "./modules/toolcontrol/pages/Herramientas";
import Maquinas from "./modules/toolcontrol/pages/Maquinas";
import Movimientos from "./modules/toolcontrol/pages/Movimientos";
import Mantenimiento from "./modules/toolcontrol/pages/Mantenimiento";
import InventarioTC from "./modules/toolcontrol/pages/Inventario";
import IncidenciasTC from "./modules/toolcontrol/pages/Incidencias";
import Ubicaciones from "./modules/toolcontrol/pages/Ubicaciones";
import CategoriasTC from "./modules/toolcontrol/pages/Categorias";
import PaymentResult from "./modules/cobros/pages/PaymentResult";

import Login from "./modules/almacen-neumaticos/pages/Login";
import RequireAuth from "./modules/almacen-neumaticos/components/RequireAuth";
import RequireRole from "./modules/almacen-neumaticos/components/RequireRole";

import AlmacenDashboard from "./modules/almacen-neumaticos/pages/AlmacenDashboard";
import StockOperativo from "./modules/almacen-neumaticos/pages/StockOperativo";
import EntradasStock from "./modules/almacen-neumaticos/pages/EntradasStock";
import SalidasMontajes from "./modules/almacen-neumaticos/pages/SalidasMontajes";
import HistorialMovimientos from "./modules/almacen-neumaticos/pages/HistorialMovimientos";
import Traspasos from "./modules/almacen-neumaticos/pages/Traspasos";
import Reposiciones from "./modules/almacen-neumaticos/pages/Reposiciones";
import Inventarios from "./modules/almacen-neumaticos/pages/Inventarios";
import Incidencias from "./modules/almacen-neumaticos/pages/Incidencias";
import ProductosNeumaticos from "./modules/almacen-neumaticos/pages/ProductosNeumaticos";
import ClientesAlmacen from "./modules/almacen-neumaticos/pages/ClientesAlmacen";
import VehiculosAlmacen from "./modules/almacen-neumaticos/pages/VehiculosAlmacen";
import CentrosAlmacen from "./modules/almacen-neumaticos/pages/CentrosAlmacen";
import UsuariosAlmacen from "./modules/almacen-neumaticos/pages/UsuariosAlmacen";
import AuditoriaAlmacen from "./modules/almacen-neumaticos/pages/AuditoriaAlmacen";
import SistemaAlmacen from "./modules/almacen-neumaticos/pages/SistemaAlmacen";
import NotFound from "./pages/NotFound";
import SeaHub from "./pages/SeaHub";
import PanelIntegraciones from "./modules/integraciones/pages/PanelIntegraciones";
import QrScan from "./pages/QrScan";
import PortalLogin from "./pages/PortalLogin";
import PortalFicha from "./pages/PortalFicha";
import MobileAlmacen from "./modules/almacen-neumaticos/pages/MobileAlmacen";
import MobileAuditoria from "./modules/almacen-neumaticos/pages/MobileAuditoria";
import MobileTraspasoDetalle from "./modules/almacen-neumaticos/pages/MobileTraspasoDetalle";

import PresenciaDashboard from "./modules/presencia/pages/PresenciaDashboard";
import Fichajes from "./modules/presencia/pages/Fichajes";

import CoreDashboard from "./modules/sea-core/pages/CoreDashboard";
import Empleados from "./modules/sea-core/pages/Empleados";
import EmpleadoDetalle from "./modules/sea-core/pages/EmpleadoDetalle";
import EnlazarTrabajadores from "./modules/sea-core/pages/EnlazarTrabajadores";
import Empresas from "./modules/sea-core/pages/Empresas";
import CentrosTrabajo from "./modules/sea-core/pages/CentrosTrabajo";
import CoreCompetencias from "./modules/sea-core/pages/Competencias";
import CoreAutorizaciones from "./modules/sea-core/pages/Autorizaciones";
import CoreHorarios from "./modules/sea-core/pages/Horarios";

const TyreControlApp = lazy(() => import("./modules/tyrecontrol/TyreControlApp"));
const AdministracionApp = lazy(() => import("./modules/administracion/AdministracionApp"));
const CashApp = lazy(() => import("./modules/cash/CashApp"));
const TacografosApp = lazy(() => import("./modules/tacografos/TacografosApp"));
const ThereforeApp = lazy(() => import("./modules/therefore/ThereforeApp"));
const CentralApp = lazy(() => import("./modules/central/CentralApp"));
const RecepcionesApp = lazy(() => import("./modules/recepciones/RecepcionesApp"));
const SelfStorageApp = lazy(() => import("./modules/self-storage/SelfStorageApp"));
const SelfStoragePortal = lazy(() => import("./modules/self-storage/portal/PortalApp"));
const SelfStorageEnlace = lazy(() => import("./modules/self-storage/portal/PortalApp").then((m) => ({ default: m.AbrirConEnlace })));
const SelfStoragePlanoPublico = lazy(() => import("./modules/self-storage/publico/PlanoPublico"));
const SelfStorageFirmar = lazy(() => import("./modules/self-storage/publico/FirmarContrato"));
const OrManualesApp = lazy(() => import("./modules/or-manuales/OrManualesApp"));
import AccesoPage from "./pages/AccesoPage";
import InicioPage from "./pages/InicioPage";

type RolAlmacen = "admin" | "responsable" | "operario";

function Protegida({ children }: { children: ReactNode }) {
  return <RequireAuth>{children}</RequireAuth>;
}

/** Redirect legacy: /sea-core/* → /core/* (marcadores antiguos siguen funcionando). */
function RedirectSeaCore() {
  const location = useLocation();
  const destino = location.pathname.replace(/^\/sea-core/, "/core") + location.search;
  return <Navigate to={destino} replace />;
}

function ProtegidaPorRol({
  roles,
  children,
}: {
  roles: RolAlmacen[];
  children: ReactNode;
}) {
  return (
    <RequireAuth>
      <RequireRole roles={roles}>{children}</RequireRole>
    </RequireAuth>
  );
}

/** Pantalla de espera mientras se descarga el trozo de una sub-aplicación. */
function Cargando() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-900 text-sm text-slate-400">
      Cargando…
    </div>
  );
}

export default function App() {
  return (
    // Recoge el fallo de descarga de un trozo cuando se despliega con la
    // pestaña abierta: antes eso dejaba la pantalla en blanco.
    <RecuperarDespliegue>
    {/* Titulo y favicon del modulo en el que se este. No pinta nada. */}
    <PestanaDelModulo />
    <Suspense fallback={<Cargando />}>
    <Routes>
      {/* La puerta de entrada es el hub, no el panel operativo. Quien no
          tenga sesión acaba en /acceso desde ahí. */}
      <Route path="/" element={<Navigate to="/inicio" replace />} />
      {/* Panel operativo del taller, con la sesión unificada del hub. */}
      <Route path="/taller" element={<SeaTarragonaV1 />} />
      {/* Login clásico del panel (pantallas de TV, supervisor por contraseña…) */}
      <Route path="/panel" element={<SeaTarragonaV1 permitirLoginClasico />} />
      <Route path="/sea" element={<SeaHub />} />
      <Route path="/qr/:tipo/:id" element={<QrScan />} />
      <Route path="/portal" element={<PortalLogin />} />
      <Route path="/portal/mi-ficha" element={<PortalFicha />} />
      <Route path="/operario/asistencias" element={<RoadsideOperatorPage />} />
      <Route path="/operario/taller" element={<WorkshopOperatorPage />} />
      <Route path="/seguimiento/:token" element={<RoadsideTrackingPage />} />
      <Route path="/track/:token" element={<RoadsideTrackingPage />} />
      {/* Seguimiento público de una OTF (enlace para el responsable de la base). */}
      <Route path="/seguimiento-otf/:token" element={<OtfTrackingPage />} />
      <Route path="/informe/:token" element={<RoadsideReportPage />} />
      {/* Valoración pública: sin sesión, igual que el seguimiento y el informe. */}
      <Route path="/valoracion/:token" element={<SatisfactionPublicPage />} />
      {/* Mobilink Driver: el conductor rellena lo que pide la central. Sin
          sesión; el token va en el fragmento (#), no en la ruta. */}
      {DRIVER_UI && <Route path="/conductor" element={<DriverPortalPage />} />}
      {/* Alta de un operario: el enlace que recibe por SMS. Sin sesión. */}
      <Route path="/alta/:token" element={<AltaOperarioPage />} />
      <Route path="/flota" element={<FlotaMapPage />} />
      <Route path="/flota/recorrido/:objectno" element={<RecorridoFurgonetaPage />} />
      <Route path="/otf" element={<OtfPage />} />
      <Route path="/otf-tv" element={<OtfTvPage />} />
      <Route path="/vehiculo" element={<VehiculoHistorialPage />} />
      <Route path="/dashboard" element={<DashboardPage />} />
      <Route path="/licencias" element={<LicensesPage />} />
      <Route path="/asistencias/central" element={<CentralSharingPage />} />
      <Route path="/asistencias/talleres" element={<TalleresPage />} />
      <Route path="/asistencias/bandeja" element={<BandejaExcepcionesPage />} />
      <Route path="/asistencias/calidad" element={<BandejaCalidadPage />} />
      {/* F2-5: bandeja de validación de ruedas. Sin la llave, la página lo dice y el menú no la enseña. */}
      <Route path="/asistencias/ruedas-validar" element={<RuedasValidacionPage />} />
      <Route path="/asistencias/satisfaccion" element={<SatisfaccionPage />} />
      <Route path="/asistencias/estadisticas" element={<EstadisticasAsistenciasPage />} />
      <Route path="/asistencias/estadisticas/cliente" element={<EstadisticasClientePage />} />
      <Route path="/asistencias/proveedores" element={<ProveedoresPage />} />
      <Route path="/asistencias/clientes" element={<ClientesFacturacionPage />} />
      <Route path="/asistencias/lugares" element={<LugaresPage />} />
      <Route path="/otf/historial" element={<OtfHistorialPage />} />
      <Route path="/admin/empresas" element={<AdminEmpresasPage />} />
      <Route path="/connect/*" element={<ConnectProApp />} />
      <Route path="/operativo2" element={<SeaTarragonaV1 initialView="operativo2" />} />
      <Route path="/workplanner/*" element={<WorkPlannerApp />} />
      {/* Asistencias en carretera como módulo aparte del operativo */}
      <Route path="/asistencias" element={<SeaTarragonaV1 initialView="asistencias" />} />
      <Route path="/login" element={<Login />} />
      <Route path="/almacen-neumaticos/login" element={<Login />} />

      <Route
        path="/almacen-neumaticos"
        element={
          <Protegida>
            <AlmacenDashboard />
          </Protegida>
        }
      />

      <Route
        path="/almacen-neumaticos/stock"
        element={
          <Protegida>
            <StockOperativo />
          </Protegida>
        }
      />

      <Route
        path="/almacen-neumaticos/entradas"
        element={
          <ProtegidaPorRol roles={["admin", "responsable"]}>
            <EntradasStock />
          </ProtegidaPorRol>
        }
      />

      <Route
        path="/almacen-neumaticos/salidas"
        element={
          <Protegida>
            <SalidasMontajes />
          </Protegida>
        }
      />

      <Route
        path="/almacen-neumaticos/historial"
        element={
          <Protegida>
            <HistorialMovimientos />
          </Protegida>
        }
      />

      <Route
        path="/almacen-neumaticos/traspasos"
        element={
          <Protegida>
            <Traspasos />
          </Protegida>
        }
      />

      <Route
        path="/almacen-neumaticos/reposiciones"
        element={
          <ProtegidaPorRol roles={["admin", "responsable"]}>
            <Reposiciones />
          </ProtegidaPorRol>
        }
      />

      <Route
        path="/almacen-neumaticos/inventarios"
        element={
          <Protegida>
            <Inventarios />
          </Protegida>
        }
      />

      <Route
        path="/almacen-neumaticos/incidencias"
        element={
          <Protegida>
            <Incidencias />
          </Protegida>
        }
      />

      <Route
        path="/almacen-neumaticos/productos"
        element={
          <ProtegidaPorRol roles={["admin"]}>
            <ProductosNeumaticos />
          </ProtegidaPorRol>
        }
      />

      <Route
        path="/almacen-neumaticos/clientes"
        element={
          <ProtegidaPorRol roles={["admin"]}>
            <ClientesAlmacen />
          </ProtegidaPorRol>
        }
      />

      <Route
        path="/almacen-neumaticos/vehiculos"
        element={
          <ProtegidaPorRol roles={["admin"]}>
            <VehiculosAlmacen />
          </ProtegidaPorRol>
        }
      />

      <Route
        path="/almacen-neumaticos/centros"
        element={
          <ProtegidaPorRol roles={["admin"]}>
            <CentrosAlmacen />
          </ProtegidaPorRol>
        }
      />

      <Route
        path="/almacen-neumaticos/usuarios"
        element={
          <ProtegidaPorRol roles={["admin"]}>
            <UsuariosAlmacen />
          </ProtegidaPorRol>
        }
      />

      <Route
        path="/almacen-neumaticos/auditoria"
        element={
          <ProtegidaPorRol roles={["admin"]}>
            <AuditoriaAlmacen />
          </ProtegidaPorRol>
        }
      />

      <Route
        path="/almacen-neumaticos/sistema"
        element={
          <ProtegidaPorRol roles={["admin"]}>
            <SistemaAlmacen />
          </ProtegidaPorRol>
        }
      />

      {/* Mobilink Safety Manager */}
      <Route path="/safety" element={<Protegida><SafetyDashboard /></Protegida>} />
      <Route path="/safety/epis" element={<Protegida><Epis /></Protegida>} />
      <Route path="/safety/entregas" element={<Protegida><Entregas /></Protegida>} />
      <Route path="/safety/stock" element={<Protegida><StockEpis /></Protegida>} />
      <Route path="/safety/documentos" element={<Protegida><Documentos /></Protegida>} />
      <Route path="/safety/reuniones" element={<Protegida><Reuniones /></Protegida>} />
      <Route path="/safety/formacion" element={<Protegida><Formacion /></Protegida>} />
      <Route path="/safety/inspecciones" element={<Protegida><Inspecciones /></Protegida>} />

      {/* Mobilink ToolControl */}
      <Route path="/toolcontrol" element={<Protegida><ToolControlDashboard /></Protegida>} />
      <Route path="/toolcontrol/herramientas" element={<Protegida><Herramientas /></Protegida>} />
      <Route path="/toolcontrol/maquinas" element={<Protegida><Maquinas /></Protegida>} />
      <Route path="/toolcontrol/movimientos" element={<Protegida><Movimientos /></Protegida>} />
      <Route path="/toolcontrol/mantenimiento" element={<Protegida><Mantenimiento /></Protegida>} />
      <Route path="/toolcontrol/inventario" element={<Protegida><InventarioTC /></Protegida>} />
      <Route path="/toolcontrol/incidencias" element={<Protegida><IncidenciasTC /></Protegida>} />
      <Route path="/toolcontrol/ubicaciones" element={<Protegida><Ubicaciones /></Protegida>} />
      <Route path="/toolcontrol/categorias" element={<Protegida><CategoriasTC /></Protegida>} />

      {/*
        Los cinco endpoints que usa esta pantalla ya piden sesión y el módulo de
        administración, así que sin sesión no se escapaba ningún dato: lo que
        salía era el formulario vacío y cinco llamadas fallando por detrás.
        Feo, y una manera rara de enterarse de que hay que entrar.
      */}
      <Route path="/cobros" element={<Protegida><CobrosDashboard /></Protegida>} />
      <Route path="/payment-success" element={<PaymentResult type="success" />} />
      <Route
        path="/payment-cancelled"
        element={<PaymentResult type="cancelled" />}
      />
      <Route path="/almacen-neumaticos/mobile" element={<MobileAlmacen />} />
      <Route
        path="/almacen-neumaticos/mobile/auditoria"
        element={<MobileAuditoria />}
      />
      <Route
        path="/almacen-neumaticos/mobile/traspaso/:id"
        element={<MobileTraspasoDetalle />}
      />
      {/* Mobilink Presencia */}
      <Route path="/presencia" element={<Protegida><PresenciaDashboard /></Protegida>} />
      <Route path="/presencia/fichajes" element={<Protegida><Fichajes /></Protegida>} />

      {/* Mobilink Core routes */}
      <Route path="/core" element={<Protegida><CoreDashboard /></Protegida>} />
      <Route path="/core/empleados" element={<Protegida><Empleados /></Protegida>} />
      <Route path="/core/empleados/:id" element={<Protegida><EmpleadoDetalle /></Protegida>} />
      <Route path="/core/enlaces" element={<Protegida><EnlazarTrabajadores /></Protegida>} />
      <Route path="/core/empresas" element={<Protegida><Empresas /></Protegida>} />
      <Route path="/core/centros" element={<Protegida><CentrosTrabajo /></Protegida>} />
      <Route path="/core/competencias" element={<Protegida><CoreCompetencias /></Protegida>} />
      <Route path="/core/autorizaciones" element={<Protegida><CoreAutorizaciones /></Protegida>} />
      <Route path="/core/horarios" element={<Protegida><CoreHorarios /></Protegida>} />
      {/* Redirects legacy del renombrado profundo (B2) */}
      <Route path="/sea-core" element={<RedirectSeaCore />} />
      <Route path="/sea-core/*" element={<RedirectSeaCore />} />

      {/* Mobilink TyreControl */}
      <Route path="/tyrecontrol/*" element={<TyreControlApp />} />

      {/* Login unificado por usuario y contraseña + hub de módulos */}
      <Route path="/acceso" element={<AccesoPage />} />
      <Route path="/inicio" element={<InicioPage />} />

      {/* SEA Administración (cobros, seguimiento de pagos y recobros) */}
      <Route path="/administracion/*" element={<AdministracionApp />} />

      {/* Mobilink Cash — caja física: cobros, pagos, denominaciones y arqueo */}
      <Route path="/cash/*" element={<CashApp />} />
      <Route path="/tacografos/*" element={<TacografosApp />} />
      <Route path="/therefore/*" element={<ThereforeApp />} />
      <Route path="/central/*" element={<CentralApp />} />
      {/* Recepciones — control de la recepción física de mercancía de proveedores */}
      <Route path="/recepciones/*" element={<RecepcionesApp />} />
      {/* Self Storage — alquiler de trasteros (dominio aislado, clientes propios) */}
      <Route path="/self-storage/*" element={<SelfStorageApp />} />
      {/* Portal de los CLIENTES de trasteros (no son usuarios del panel) */}
      <Route path="/trasteros/portal/*" element={<SelfStoragePortal />} />
      {/* Enlace temporal de un invitado: abre puertas sin cuenta (el token es la credencial) */}
      <Route path="/trasteros/abrir/:token" element={<SelfStorageEnlace />} />
      {/* Plano PÚBLICO de un centro (web del centro o iframe): sin sesión, sólo libre / no disponible */}
      <Route path="/trasteros/plano/:centerId" element={<SelfStoragePlanoPublico />} />
      {/* Firma del contrato por enlace (sin sesión: el token del enlace es la credencial) */}
      <Route path="/trasteros/firmar/:token" element={<SelfStorageFirmar />} />

      {/* Mobilink OR Manuales */}
      <Route path="/or-manuales/*" element={<OrManualesApp />} />

      {/* Mobilink Integration Hub — panel de integraciones */}
      <Route path="/integraciones" element={<Protegida><PanelIntegraciones /></Protegida>} />

      <Route path="*" element={<NotFound />} />
    </Routes>
    </Suspense>
    </RecuperarDespliegue>
  );
}
