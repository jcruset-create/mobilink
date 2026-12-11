// Catálogo estático de módulos, roles y pantallas para la pantalla de
// Usuarios. Se mantiene aquí (y no importando código de otros módulos)
// para no acoplar Administración al resto de la aplicación.
//
// Las claves de pantalla coinciden con las rutas/keys del navigation de
// cada módulo. En esta fase el gating por pantallas solo se APLICA en
// Administración; en el resto se guarda para fases futuras.

/** Ruedas de TyreControl (Fase 2) en el panel: solo en los entornos que la encienden. */
const TC_RUEDAS_UI = import.meta.env.VITE_TC_RUEDAS === "1";

export type RolApp = { value: string; label: string };
export type PantallaApp = { key: string; label: string };

export type ModuloApp = {
  key:
    | "administracion"
    | "almacen"
    | "tyrecontrol"
    | "sea-core"
    | "toolcontrol"
    | "safety"
    | "presencia"
    | "workplanner"
    | "cash"
    | "central"
    | "tacografos"
    | "therefore"
    | "recepciones"
    | "or-manuales"
    | "self-storage"
    | "assist"
    | "taller";
  label: string;
  roles: RolApp[];
  pantallas: PantallaApp[];
  conEmpresa?: boolean; // tyrecontrol: los usuarios tipo cliente van ligados a una empresa
};

// Rol único para los módulos de Mobilink Core (no tienen roles propios;
// el acceso se controla por pantallas)
const ROL_ACCESO: RolApp[] = [{ value: "usuario", label: "Usuario" }];

export const MODULOS_APP: ModuloApp[] = [
  {
    key: "taller",
    label: "Panel de taller",
    // Planificación del taller. Estaba fuera del catálogo, y por eso no había
    // forma de concederlo ni de quitarlo: su tarjeta del hub se enseñaba a
    // todo el mundo. Sin pantallas gateadas, como Assist.
    roles: ROL_ACCESO,
    pantallas: [],
  },
  {
    key: "assist",
    label: "Mobilink Assist",
    // Asistencias en carretera. Sin pantallas gateadas: el acceso es al
    // módulo entero, y sirve para que la cabecera de los demás enseñe su icono.
    // «Validador de neumáticos» (TyreControl F2-2, server/tyrecontrol/
    // permisosRuedas.ts) es un perfil y no una pantalla a propósito: en
    // pantallas `null` quiere decir «todas», y eso haría validador a todo el
    // que ya tiene Assist. Solo se ofrece con VITE_TC_RUEDAS=1 (staging): en
    // producción, con las ruedas apagadas, no aparece.
    roles: TC_RUEDAS_UI
      ? [...ROL_ACCESO, { value: "validador_neumaticos", label: "Usuario + validador de neumáticos" }]
      : ROL_ACCESO,
    pantallas: [],
  },
  {
    key: "administracion",
    label: "Administración",
    roles: [
      { value: "admin", label: "Admin" },
      { value: "administracion", label: "Administración" },
      { value: "recepcion", label: "Recepción" },
      { value: "supervisor", label: "Supervisor" },
      { value: "tecnico", label: "Técnico" },
    ],
    pantallas: [
      { key: "dashboard", label: "Resumen" },
      { key: "cobros-dia", label: "Cobros del día" },
      { key: "seguimiento", label: "Seguimiento de pagos" },
      { key: "recobros", label: "Recobros" },
      { key: "clientes", label: "Clientes con seguimiento" },
      { key: "formas-pago", label: "Configuración" },
      { key: "informes", label: "Informes" },
      { key: "estado-ots", label: "Estado de OTs" },
      // Ya no hay pantalla "usuarios" aquí: se gestionan desde «Empresas y
      // licencias». Puede quedar la clave guardada en las pantallas de algún
      // usuario; es inocua -no hay pantalla que abrir- y desaparece la próxima
      // vez que se edite, porque el editor solo conserva las del catálogo.
    ],
  },
  {
    key: "cash",
    label: "Mobilink Cash",
    roles: [
      { value: "admin", label: "Admin" },
      { value: "responsable", label: "Responsable de caja" },
      { value: "cajero", label: "Cajero" },
      { value: "consulta", label: "Solo consulta" },
    ],
    // Sin casillas de pantallas, a propósito. Estaban y no se aplicaban en
    // ningún sitio: quien las desmarcaba creía estar quitando una pantalla y
    // no quitaba nada. En Cash lo que entra cada uno lo deciden el rol y, en
    // la propia Cash, «Configuración → Usuarios y cajas» (taller, cajas y si
    // un responsable entra en Configuración).
    pantallas: [],
  },
  {
    key: "central",
    label: "MC Central",
    // Solo tres roles, y a propósito: Central de momento MIRA. No mueve dinero,
    // no cierra jornadas ajenas y no corrige nada. Lo único que escribe es la
    // organización de la red, y eso es lo que separa a `admin` del resto.
    roles: [
      { value: "admin", label: "Admin" },
      { value: "supervisor", label: "Supervisor de red" },
      { value: "consulta", label: "Solo consulta" },
    ],
    pantallas: [
      { key: "red", label: "Red de cajas" },
      { key: "posicion", label: "Posición de efectivo" },
      { key: "ingresos", label: "Ingresos bancarios" },
      { key: "cambio", label: "Cambio" },
      { key: "incidencias", label: "Incidencias" },
      { key: "prevision", label: "Previsión" },
      { key: "informes", label: "Informes" },
      { key: "estado", label: "Estado" },
      { key: "jornadas", label: "Jornadas" },
      { key: "organizacion", label: "Organización" },
    ],
  },
  {
    key: "tacografos",
    // El nombre comercial es sólo esta etiqueta: la clave `tacografos` vive en
    // la base (licencias y app_usuario_modulos), en las rutas y en los
    // permisos, así que rebautizar el módulo no toca nada de eso.
    label: "Mobilink TachoCert",
    // Mismos roles que traduce server/tacografos/permissions.ts: el catálogo y
    // el backend tienen que decir lo mismo, o alguien quedará con un rol que
    // aquí se ve y allí no existe.
    roles: [
      { value: "admin", label: "Admin" },
      { value: "responsable", label: "Responsable técnico" },
      { value: "tecnico", label: "Técnico" },
      { value: "consulta", label: "Solo consulta" },
    ],
    pantallas: [
      { key: "expedientes", label: "Expedientes" },
      { key: "custodia", label: "Custodia y trámites" },
      { key: "centro", label: "Centro técnico" },
    ],
  },
  {
    key: "therefore",
    label: "Therefore",
    // Mismos roles que traduce server/therefore/permissions.ts: el catálogo y
    // el backend tienen que decir lo mismo, o alguien quedará con un rol que
    // aquí se ve y allí no existe.
    roles: [
      { value: "admin", label: "Admin" },
      { value: "gestor", label: "Gestor" },
      { value: "consulta", label: "Solo consulta" },
    ],
    pantallas: [
      { key: "bandeja", label: "Bandeja" },
      { key: "configuracion", label: "Configuración" },
    ],
  },
  {
    key: "recepciones",
    label: "Recepciones",
    // Mismos roles que traduce server/recepciones/permissions.ts.
    roles: [
      { value: "admin", label: "Admin" },
      { value: "gestor", label: "Gestor" },
      { value: "operario", label: "Operario (recepciona)" },
      { value: "consulta", label: "Solo consulta" },
    ],
    pantallas: [
      { key: "bandeja", label: "Recepciones pendientes" },
      { key: "pedidos", label: "Pedidos" },
      { key: "incidencias", label: "Incidencias" },
      { key: "proveedores", label: "Proveedores" },
      { key: "correo", label: "Correo del proveedor" },
    ],
  },
  {
    key: "or-manuales",
    label: "OR Manuales",
    // Mismos roles que traduce server/or-manuales/permissions.ts.
    roles: [
      { value: "admin", label: "Admin" },
      { value: "gestor", label: "Responsable de taller" },
      { value: "operario", label: "Operario (escanea)" },
      { value: "consulta", label: "Solo consulta" },
    ],
    pantallas: [
      { key: "panel", label: "Panel" },
      { key: "blocs", label: "Blocs" },
      { key: "escanear", label: "Escanear documentos" },
      { key: "pendientes", label: "Documentos pendientes" },
      { key: "avisos", label: "Avisos" },
      { key: "historico", label: "Histórico" },
      { key: "configuracion", label: "Configuración" },
    ],
  },
  {
    key: "self-storage",
    label: "Self Storage",
    // Mismos roles que traduce server/self-storage/auth/permissions.ts. El
    // superadministrador lo es por app_usuarios.es_superadmin, no por esta lista.
    roles: [
      { value: "admin", label: "Administrador" },
      { value: "employee", label: "Empleado (mostrador)" },
      { value: "maintenance", label: "Mantenimiento" },
      { value: "call_center", label: "Call Center (atención telefónica)" },
    ],
    pantallas: [
      { key: "dashboard", label: "Dashboard" },
      { key: "clientes", label: "Clientes" },
      { key: "trasteros", label: "Trasteros" },
      { key: "plano", label: "Plano interactivo" },
      { key: "centros", label: "Centros y zonas" },
      { key: "tipos", label: "Tipos de trastero" },
      { key: "importar", label: "Importar trasteros" },
    ],
  },
  {
    key: "almacen",
    label: "Almacén neumáticos",
    roles: [
      { value: "admin", label: "Admin" },
      { value: "responsable", label: "Responsable" },
      { value: "operario", label: "Operario" },
    ],
    pantallas: [
      { key: "dashboard", label: "Panel" },
      { key: "stock", label: "Stock operativo" },
      { key: "entradas", label: "Entradas" },
      { key: "salidas", label: "Salidas y montajes" },
      { key: "historial", label: "Historial" },
      { key: "traspasos", label: "Traspasos" },
      { key: "reposiciones", label: "Reposiciones" },
      { key: "inventarios", label: "Inventarios" },
      { key: "incidencias", label: "Incidencias" },
      { key: "productos", label: "Productos" },
      { key: "clientes", label: "Clientes" },
      { key: "vehiculos", label: "Vehículos" },
      { key: "centros", label: "Centros" },
      { key: "usuarios", label: "Usuarios" },
      { key: "auditoria", label: "Auditoría" },
      { key: "sistema", label: "Sistema" },
    ],
  },
  {
    key: "tyrecontrol",
    label: "TyreControl",
    conEmpresa: true,
    roles: [
      { value: "administrador", label: "Administrador" },
      { value: "operador", label: "Operador" },
      { value: "cliente", label: "Cliente" },
    ],
    pantallas: [
      { key: "dashboard", label: "Dashboard" },
      { key: "empresas", label: "Empresas" },
      { key: "delegaciones", label: "Delegaciones" },
      { key: "usuarios", label: "Usuarios" },
      { key: "vehiculos", label: "Vehículos" },
      { key: "neumaticos", label: "Neumáticos" },
      { key: "montajes", label: "Montajes actuales" },
      { key: "operaciones", label: "Operaciones" },
      { key: "revision-vehiculo", label: "Revisión de vehículo" },
      { key: "autorizaciones", label: "Autorizaciones" },
      { key: "medidas-neumaticos", label: "Medidas de neumáticos" },
      { key: "catalogo-neumaticos", label: "Catálogo de neumáticos" },
      { key: "sonda", label: "Sonda TLGX" },
      { key: "configuracion", label: "Configuración" },
      { key: "perfil", label: "Perfil" },
    ],
  },
  {
    key: "sea-core",
    label: "Mobilink Core (RRHH)",
    roles: ROL_ACCESO,
    pantallas: [
      { key: "dashboard", label: "Panel" },
      { key: "empleados", label: "Empleados" },
      { key: "empresas", label: "Empresas" },
      { key: "centros", label: "Centros de trabajo" },
      { key: "competencias", label: "Competencias" },
      { key: "autorizaciones", label: "Autorizaciones" },
    ],
  },
  {
    key: "toolcontrol",
    label: "ToolControl",
    roles: ROL_ACCESO,
    pantallas: [
      { key: "dashboard", label: "Panel" },
      { key: "herramientas", label: "Herramientas" },
      { key: "maquinas", label: "Máquinas" },
      { key: "movimientos", label: "Movimientos" },
      { key: "mantenimiento", label: "Mantenimiento" },
      { key: "inventario", label: "Inventario" },
      { key: "incidencias", label: "Incidencias" },
      { key: "ubicaciones", label: "Ubicaciones" },
      { key: "categorias", label: "Categorías" },
    ],
  },
  {
    key: "safety",
    label: "Safety Manager",
    roles: ROL_ACCESO,
    pantallas: [
      { key: "dashboard", label: "Panel" },
      { key: "epis", label: "EPIs" },
      { key: "entregas", label: "Entregas" },
      { key: "stock", label: "Stock" },
      { key: "documentos", label: "Documentos" },
      { key: "reuniones", label: "Reuniones" },
      { key: "formacion", label: "Formación" },
      { key: "inspecciones", label: "Inspecciones" },
    ],
  },
  {
    key: "presencia",
    label: "Presencia",
    roles: ROL_ACCESO,
    pantallas: [
      { key: "dashboard", label: "Panel" },
      { key: "fichajes", label: "Fichajes" },
    ],
  },
  {
    key: "workplanner",
    label: "Mobilink WorkPlanner",
    roles: ROL_ACCESO,
    pantallas: [
      { key: "operativo2", label: "Operativo 2" },
      { key: "agenda", label: "Agenda" },
      { key: "tecnicos", label: "Pantalla técnicos" },
      // Las claves son las del menú de WorkPlanner (SECCIONES en
      // WorkPlannerApp.tsx): lo que se desmarca aquí desaparece de allí.
      { key: "recepciones", label: "Recepción vehículos" },
      { key: "salidas", label: "Salidas de taller" },
      { key: "mensajes", label: "Mensajes a la app del taller" },
      { key: "partes", label: "Partes de trabajo" },
      { key: "pedidos", label: "Pedidos ERP" },
      { key: "plantillas", label: "Plantillas de checklist" },
      { key: "personal", label: "Personal (fichas y bajas)" },
      { key: "ausencias", label: "Ausencias y vacaciones" },
      { key: "planning", label: "Planning anual de ausencias" },
      { key: "estadisticas", label: "Análisis y estadísticas" },
      { key: "configuracion", label: "Configuración" },
    ],
  },
];
