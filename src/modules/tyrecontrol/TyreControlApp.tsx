import { Routes, Route, Navigate } from "react-router-dom";
import { TyreAuthProvider } from "./contexts/TyreAuthContext";
import { EmpresaActivaProvider } from "./contexts/EmpresaActivaContext";
import ConEmpresaActiva from "./components/ConEmpresaActiva";
import { ProtectedRoute, RoleRoute, InicioSegunRol } from "./components/Guards";
import TyreLayout from "./layouts/TyreLayout";
import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import Usuarios from "./pages/Usuarios";
import Empresas from "./pages/Empresas";
import EmpresaDetalle from "./pages/EmpresaDetalle";
import Delegaciones from "./pages/Delegaciones";
import Vehiculos from "./pages/Vehiculos";
import ConciliacionTelematica from "./pages/ConciliacionTelematica";
import RankingKilometraje from "./pages/RankingKilometraje";
import KmFlota from "./pages/KmFlota";
import PorDondeRuedan from "./pages/PorDondeRuedan";
import RalentiEficiencia from "./pages/RalentiEficiencia";
import VehiculosEnBases from "./pages/VehiculosEnBases";
import VehiculoDetalle from "./pages/VehiculoDetalle";
import DisponiblesRevisar from "./pages/DisponiblesRevisar";
import ControlTacografos from "./pages/ControlTacografos";
import PropuestasMedida from "./pages/PropuestasMedida";
import PlanificacionRevisiones from "./pages/PlanificacionRevisiones";
import Incidencias from "./pages/Incidencias";
import HistoricoRevisiones from "./pages/HistoricoRevisiones";
import PuestoImpresion from "./pages/PuestoImpresion";
import PlantillasMantenimiento from "./pages/PlantillasMantenimiento";
import LotesRevision from "./pages/LotesRevision";
import Etiquetas from "./pages/Etiquetas";
import EtiquetasLote from "./pages/EtiquetasLote";
import EtiquetasImprimir from "./pages/EtiquetasImprimir";
import EtiquetasCalibrar from "./pages/EtiquetasCalibrar";
import Neumaticos from "./pages/Neumaticos";
import AlmacenUsados from "./pages/AlmacenUsados";
import NeumaticoDetalle from "./pages/NeumaticoDetalle";
import MontajesActuales from "./pages/MontajesActuales";
import Operaciones from "./pages/Operaciones";
import Intervenciones from "./pages/Intervenciones";
import InformeIntervencion from "./pages/InformeIntervencion";
import Ayuda from "./pages/Ayuda";
import RevisionVehiculo from "./pages/RevisionVehiculo";
import Autorizaciones from "./pages/Autorizaciones";
import EnlaceAlmacen from "./pages/EnlaceAlmacen";
import MedidasNeumaticos from "./pages/MedidasNeumaticos";
import CatalogoNeumaticos from "./pages/CatalogoNeumaticos";
import SondaTLGX from "./pages/SondaTLGX";
import MiEmpresa from "./pages/MiEmpresa";
import MisDelegaciones from "./pages/MisDelegaciones";
import MisVehiculos from "./pages/MisVehiculos";
import MisNeumaticos from "./pages/MisNeumaticos";
import Perfil from "./pages/Perfil";
import Configuracion from "./pages/Configuracion";
import TiposIncidencia from "./pages/TiposIncidencia";
import Importar from "./pages/Importar";
import ImportarPartesPapel from "./pages/ImportarPartesPapel";
import ParteProveedor from "./pages/ParteProveedor";
import ImportarAlbaranesOr from "./pages/ImportarAlbaranesOr";
import InformesLayout from "./pages/informes/InformesLayout";
import InformeEjecutivo from "./pages/informes/InformeEjecutivo";
import InformeMensual from "./pages/informes/InformeMensual";
import InformeAlertas from "./pages/informes/InformeAlertas";
import InformeInventario from "./pages/informes/InformeInventario";
import InformeEstadoFlota from "./pages/informes/InformeEstadoFlota";
import InformeControlRevisiones from "./pages/informes/InformeControlRevisiones";
import InformeHistorialNeumatico from "./pages/informes/InformeHistorialNeumatico";
import InformeHistorialVehiculo from "./pages/informes/InformeHistorialVehiculo";
import InformeEconomico from "./pages/informes/InformeEconomico";
import InformeConsumos from "./pages/informes/InformeConsumos";
import InformePresionConsumo from "./pages/informes/InformePresionConsumo";
import InformeRendimiento from "./pages/informes/InformeRendimiento";
import InformeRankings from "./pages/informes/InformeRankings";
import InformeDesgaste from "./pages/informes/InformeDesgaste";
import InformeKmPorMm from "./pages/informes/InformeKmPorMm";
import InformePrevision from "./pages/informes/InformePrevision";
import InformePresiones from "./pages/informes/InformePresiones";
import InformeProductividad from "./pages/informes/InformeProductividad";
import InformeOperaciones from "./pages/informes/InformeOperaciones";
import InformeMontajes from "./pages/informes/InformeMontajes";
import UnidadesPorIdentificar from "./pages/UnidadesPorIdentificar";

export default function TyreControlApp() {
  return (
    <TyreAuthProvider>
      <Routes>
        <Route path="login" element={<Login />} />
        <Route element={<ProtectedRoute />}>
          {/* La empresa activa envuelve al layout entero: se elige una vez al
              entrar y vale para todas las pantallas. Dentro de ProtectedRoute,
              porque depende de quién ha entrado. */}
          <Route element={<EmpresaActivaProvider><TyreLayout /></EmpresaActivaProvider>}>
            <Route index element={<InicioSegunRol />} />
            <Route path="dashboard" element={<Dashboard />} />
            <Route path="perfil" element={<Perfil />} />
            <Route path="ayuda" element={<Ayuda />} />
            {/* Montajes/Operaciones: admin y cliente (la pantalla ajusta acciones por rol) */}
            {/* La ficha del vehículo la comparten admin y cliente: la propia
                pantalla desactiva toda edición con `esCliente` y la RLS impide
                leer un vehículo de otra empresa aunque se teclee el id a mano.
                Se listan los dos roles a propósito: dejarla abierta a todos
                daría al OPERADOR permiso de edición sobre ficha técnica, ITV y
                plan de mantenimiento, que hoy no tiene desde el panel. */}
            <Route element={<RoleRoute roles={["administrador", "cliente"]} />}>
              <Route path="vehiculos/:id" element={<VehiculoDetalle />} />
            </Route>
            <Route path="montajes" element={<ConEmpresaActiva><MontajesActuales /></ConEmpresaActiva>} />
            <Route path="operaciones" element={<ConEmpresaActiva><Operaciones /></ConEmpresaActiva>} />
            <Route path="intervenciones" element={<ConEmpresaActiva><Intervenciones /></ConEmpresaActiva>} />
            <Route path="intervenciones/:id" element={<InformeIntervencion />} />
            {/* Hacer una revisión es trabajo, no consulta: fuera del rol
                cliente, que antes llegaba aquí tecleando la dirección. */}
            <Route element={<RoleRoute roles={["administrador", "operador"]} />}>
              <Route path="revision-vehiculo" element={<ConEmpresaActiva><RevisionVehiculo /></ConEmpresaActiva>} />
            </Route>

            {/* Informes: admin y cliente (RLS acota los datos por empresa) */}
            <Route path="informes" element={<InformesLayout />}>
              <Route index element={<Navigate to="/tyrecontrol/informes/ejecutivo" replace />} />
              <Route path="ejecutivo" element={<InformeEjecutivo />} />
              <Route path="mensual" element={<InformeMensual />} />
              <Route path="alertas" element={<InformeAlertas />} />
              <Route path="estado-flota" element={<InformeEstadoFlota />} />
              <Route path="control-revisiones" element={<InformeControlRevisiones />} />
              <Route path="inventario" element={<InformeInventario />} />
              <Route path="historial-vehiculo" element={<InformeHistorialVehiculo />} />
              <Route path="desgaste" element={<InformeDesgaste />} />
              <Route path="km-por-mm" element={<InformeKmPorMm />} />
              <Route path="rendimiento" element={<InformeRendimiento />} />
              <Route path="prevision" element={<InformePrevision />} />
              <Route path="presiones" element={<InformePresiones />} />
              {/* Informes INTERNOS: costes, productividad de técnicos y códigos
                  internos. Un cliente no los ve en pestañas (InformesLayout) y
                  tampoco por URL directa — este RoleRoute es la barrera real.
                  Misma lista que TABS con `interna: true`: mantener en espejo. */}
              <Route element={<RoleRoute roles={["administrador"]} />}>
                <Route path="economico" element={<InformeEconomico />} />
                <Route path="consumos" element={<InformeConsumos />} />
                <Route path="presion-consumo" element={<InformePresionConsumo />} />
                <Route path="rankings" element={<InformeRankings />} />
                <Route path="productividad" element={<InformeProductividad />} />
                <Route path="operaciones-informe" element={<InformeOperaciones />} />
                <Route path="montajes" element={<InformeMontajes />} />
                <Route path="historial-neumatico" element={<InformeHistorialNeumatico />} />
              </Route>
            </Route>

            {/* Cliente */}
            <Route element={<RoleRoute roles={["cliente"]} />}>
              <Route path="mi-empresa" element={<MiEmpresa />} />
              <Route path="mis-delegaciones" element={<MisDelegaciones />} />
              <Route path="mis-vehiculos" element={<MisVehiculos />} />
              <Route path="mis-neumaticos" element={<MisNeumaticos />} />
            </Route>

            {/* Administrador y técnico (operador): las pantallas de su trabajo
                diario. Lo que escribe cada una lo sigue decidiendo la base
                (RLS y funciones), no este menú. */}
            <Route element={<RoleRoute roles={["administrador", "operador"]} />}>
              {/* Convertida a la empresa activa: sin desplegable propio. */}
              <Route path="vehiculos-en-bases" element={<ConEmpresaActiva><VehiculosEnBases /></ConEmpresaActiva>} />
              <Route path="disponibles-revisar" element={<ConEmpresaActiva><DisponiblesRevisar /></ConEmpresaActiva>} />
              <Route path="planificacion" element={<ConEmpresaActiva><PlanificacionRevisiones /></ConEmpresaActiva>} />
              <Route path="incidencias" element={<ConEmpresaActiva><Incidencias /></ConEmpresaActiva>} />
              <Route path="historico-revisiones" element={<ConEmpresaActiva><HistoricoRevisiones /></ConEmpresaActiva>} />
              <Route path="puesto-impresion" element={<PuestoImpresion />} />
              {/* Etiquetado de números de serie. Las tres pantallas cuelgan de
                  la misma raíz para que «← Etiquetas» y el `imprimir` relativo
                  funcionen sin repetir la ruta en cada enlace. */}
              <Route path="etiquetas" element={<Etiquetas />} />
              <Route path="etiquetas/calibrar" element={<EtiquetasCalibrar />} />
              <Route path="etiquetas/:loteId" element={<EtiquetasLote />} />
              <Route path="etiquetas/:loteId/imprimir" element={<EtiquetasImprimir />} />
              <Route path="sonda" element={<SondaTLGX />} />
              <Route path="partes-papel" element={<ImportarPartesPapel />} />
            </Route>

            {/* Administrador / super-admin */}
            <Route element={<RoleRoute roles={["administrador"]} />}>
              <Route path="empresas" element={<Empresas />} />
              <Route path="empresas/:id" element={<EmpresaDetalle />} />
              <Route path="delegaciones" element={<Delegaciones />} />
              <Route path="usuarios" element={<Usuarios />} />
              <Route path="vehiculos" element={<ConEmpresaActiva><Vehiculos /></ConEmpresaActiva>} />
              <Route path="conciliacion-telematica" element={<ConEmpresaActiva><ConciliacionTelematica /></ConEmpresaActiva>} />
              {/* Convertida a la empresa activa: sin desplegable propio. */}
              <Route path="ranking-kilometraje" element={<ConEmpresaActiva><RankingKilometraje /></ConEmpresaActiva>} />
              <Route path="km-flota" element={<ConEmpresaActiva><KmFlota /></ConEmpresaActiva>} />
              <Route path="por-donde-ruedan" element={<ConEmpresaActiva><PorDondeRuedan /></ConEmpresaActiva>} />
              <Route path="ralenti" element={<ConEmpresaActiva><RalentiEficiencia /></ConEmpresaActiva>} />
              <Route path="control-tacografos" element={<ConEmpresaActiva><ControlTacografos /></ConEmpresaActiva>} />
              <Route path="propuestas-medida" element={<ConEmpresaActiva><PropuestasMedida /></ConEmpresaActiva>} />
              <Route path="tipos-incidencia" element={<TiposIncidencia />} />
              <Route path="plantillas-mantenimiento" element={<PlantillasMantenimiento />} />
              <Route path="lotes-revision" element={<ConEmpresaActiva><LotesRevision /></ConEmpresaActiva>} />
              <Route path="neumaticos" element={<ConEmpresaActiva><Neumaticos /></ConEmpresaActiva>} />
              <Route path="neumaticos/:id" element={<NeumaticoDetalle />} />
              <Route path="almacen-usados" element={<ConEmpresaActiva><AlmacenUsados /></ConEmpresaActiva>} />
              <Route path="autorizaciones" element={<Autorizaciones />} />
              <Route path="enlace-almacen" element={<EnlaceAlmacen />} />
              <Route path="medidas-neumaticos" element={<MedidasNeumaticos />} />
              <Route path="catalogo-neumaticos" element={<CatalogoNeumaticos />} />
              <Route path="configuracion" element={<Configuracion />} />
              <Route path="importar" element={<Importar />} />
              <Route path="importar/identificar" element={<ConEmpresaActiva><UnidadesPorIdentificar /></ConEmpresaActiva>} />
              <Route path="parte-proveedor" element={<ParteProveedor />} />
              <Route path="albaranes-or" element={<ImportarAlbaranesOr />} />
            </Route>
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/tyrecontrol/dashboard" replace />} />
      </Routes>
    </TyreAuthProvider>
  );
}
