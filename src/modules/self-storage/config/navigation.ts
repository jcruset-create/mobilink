/**
 * Navegación de Self Storage. La lista es datos; la visibilidad la deciden los
 * permisos del bootstrap. Las secciones de fases posteriores aparecen
 * deshabilitadas con su fase, para que se vea el mapa completo del módulo sin
 * que nadie entre en una pantalla vacía.
 */

import {
  AlertTriangle,
  TrendingUp,
  ClipboardCheck,
  PiggyBank,
  BadgeEuro,
  Bot,
  BookOpen,
  MessagesSquare,
  Plug,
  ShieldCheck,
  Wrench,
  Boxes,
  Building2,
  CreditCard,
  DoorOpen,
  FilePen,
  FileText,
  Headphones,
  KeyRound,
  ListChecks,
  PhoneCall,
  ScrollText,
  FileStack,
  SlidersHorizontal,
  UserRound,
  LayoutDashboard,
  Map as MapIcon,
  ReceiptText,
  Ruler,
  Settings,
  Upload,
  Users,
  type LucideIcon,
} from "lucide-react";

/** `grupo`: sección del menú (p. ej. «Call Center»); sin grupo, la parte principal del módulo. */
export type NavItem = { key: string; path: string; label: string; icon: LucideIcon; permiso: string; fase?: number; grupo?: string };

export const NAV: NavItem[] = [
  { key: "dashboard", path: "dashboard", label: "Dashboard", icon: LayoutDashboard, permiso: "ss.view" },
  { key: "indicadores", path: "indicadores", label: "Indicadores", icon: TrendingUp, permiso: "ss.billing.view" },
  { key: "plano", path: "plano", label: "Plano interactivo", icon: MapIcon, permiso: "ss.view" },
  { key: "trasteros", path: "trasteros", label: "Trasteros", icon: Boxes, permiso: "ss.view" },
  { key: "clientes", path: "clientes", label: "Clientes", icon: Users, permiso: "ss.customers.view" },
  { key: "contratos", path: "contratos", label: "Contratos", icon: FilePen, permiso: "ss.contracts.view" },
  { key: "facturas", path: "facturas", label: "Facturas", icon: FileText, permiso: "ss.billing.view" },
  { key: "pagos", path: "pagos", label: "Pagos", icon: CreditCard, permiso: "ss.billing.view" },
  { key: "impagos", path: "impagos", label: "Impagos", icon: BadgeEuro, permiso: "ss.billing.view" },
  { key: "fianzas", path: "fianzas", label: "Fianzas", icon: PiggyBank, permiso: "ss.billing.view" },
  { key: "tareas", path: "tareas", label: "Tareas", icon: ClipboardCheck, permiso: "ss.billing.view" },
  { key: "centros", path: "centros", label: "Centros y zonas", icon: Building2, permiso: "ss.view" },
  { key: "tipos", path: "tipos", label: "Tipos de trastero", icon: Ruler, permiso: "ss.view" },
  { key: "importar", path: "importar", label: "Importar trasteros", icon: Upload, permiso: "ss.import" },
  { key: "conceptos", path: "conceptos", label: "Conceptos facturables", icon: ReceiptText, permiso: "ss.billing.view" },
  { key: "plantillas", path: "plantillas-contrato", label: "Plantillas de contrato", icon: FileStack, permiso: "ss.settings.manage" },
  { key: "configuracion", path: "configuracion", label: "Configuración", icon: Settings, permiso: "ss.settings.manage" },
  // Control de accesos: puertas, dispositivos (SIMULACIÓN / REAL), teléfonos e historial.
  { key: "puertas", path: "puertas", label: "Puertas y dispositivos", icon: DoorOpen, permiso: "ss.doors.view", grupo: "Control de accesos" },
  { key: "accesos", path: "accesos", label: "Historial y temporales", icon: KeyRound, permiso: "ss.access.view", grupo: "Control de accesos" },
  // Call Center: funciona sin el Asistente IA.
  { key: "cc-dashboard", path: "call-center", label: "Dashboard", icon: Headphones, permiso: "ss.callcenter.view", grupo: "Call Center" },
  { key: "cc-llamadas", path: "call-center/llamadas", label: "Llamadas", icon: PhoneCall, permiso: "ss.callcenter.view", grupo: "Call Center" },
  { key: "incidencias", path: "incidencias", label: "Incidencias", icon: AlertTriangle, permiso: "ss.incidents.view", grupo: "Call Center" },
  { key: "cc-operadores", path: "call-center/operadores", label: "Operadores", icon: UserRound, permiso: "ss.callcenter.view", grupo: "Call Center" },
  { key: "cc-catalogo", path: "call-center/motivos", label: "Motivos y resultados", icon: ListChecks, permiso: "ss.callcenter.view", grupo: "Call Center" },
  { key: "cc-config", path: "call-center/configuracion", label: "Configuración", icon: SlidersHorizontal, permiso: "ss.settings.manage", grupo: "Call Center" },
  { key: "cc-logs", path: "call-center/logs", label: "Logs", icon: ScrollText, permiso: "ss.callcenter.view", grupo: "Call Center" },
  // Asistente IA: capa opcional; apagarla no afecta al Call Center.
  { key: "ia-dashboard", path: "asistente", label: "Dashboard IA", icon: Bot, permiso: "ss.ai.view", grupo: "Asistente IA" },
  { key: "ia-sesiones", path: "asistente/sesiones", label: "Sesiones y consola", icon: MessagesSquare, permiso: "ss.ai.view", grupo: "Asistente IA" },
  { key: "ia-conocimiento", path: "asistente/conocimiento", label: "Base de conocimiento", icon: BookOpen, permiso: "ss.ai.view", grupo: "Asistente IA" },
  { key: "ia-reglas", path: "asistente/reglas", label: "Reglas", icon: ShieldCheck, permiso: "ss.ai.view", grupo: "Asistente IA" },
  { key: "ia-herramientas", path: "asistente/herramientas", label: "Herramientas", icon: Wrench, permiso: "ss.ai.view", grupo: "Asistente IA" },
  { key: "ia-proveedores", path: "asistente/proveedores", label: "Proveedores", icon: Plug, permiso: "ss.ai.configure", grupo: "Asistente IA" },
  { key: "ia-logs", path: "asistente/logs", label: "Logs IA", icon: ScrollText, permiso: "ss.ai.logs.view", grupo: "Asistente IA" },
  { key: "ia-config", path: "asistente/configuracion", label: "Configuración", icon: SlidersHorizontal, permiso: "ss.settings.manage", grupo: "Asistente IA" },
];

export function navVisible(item: NavItem, permisos: readonly string[]): boolean {
  return permisos.includes(item.permiso);
}

/** Primera pantalla a la que puede entrar el usuario (p. ej. la operadora va directa al Call Center). */
export function inicioPara(permisos: readonly string[]): string {
  return NAV.find((i) => !i.fase && navVisible(i, permisos))?.path ?? "dashboard";
}
