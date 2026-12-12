/**
 * Barra lateral compartida de Mobilink Assist para las pantallas de
 * herramientas (OTF, etc.). Réplica visual del menú de Asistencias:
 * cajón deslizante en móvil, fija en escritorio.
 *
 * Las entradas de asistencias navegan a /asistencias?tab=…; `active` marca
 * la herramienta actual en naranja.
 */

import { useState } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import MenuOtf, { type PestanaOtf } from "./MenuOtf";
import EnlaceRuedasValidar from "./tyrecontrol/EnlaceRuedasValidar";
import {
  AlertTriangle,
  Plus,
  Clock3,
  CheckCircle2,
  FileText,
  Map,
  Wifi,
  Store,
  Building2,
  Contact,
  MapPin,
  List,
  Home,
  X,
  Menu,
  Gauge,
  Star,
  BarChart3,
} from "lucide-react";

type Props = {
  /** Clave de la entrada activa (p. ej. "otf"). */
  active?: "flota" | "central" | "talleres" | "proveedores" | "clientes" | "lugares" | "otf" | "vehiculo" | "panel" | "bandeja" | "calidad" | "satisfaccion" | "estadisticas" | "ruedas";
  /** La pestaña de la sección OTF que está abierta, si es una pantalla de OTF. */
  otf?: PestanaOtf | null;
  /**
   * «v2»: el diseño nuevo de OTF (logo arriba, categorías, letra e iconos más
   * grandes y contraíble). Por ahora solo lo usan las pantallas de OTF; el
   * resto sigue con el de siempre hasta que se decida llevarlo a los demás.
   */
  variante?: "v1" | "v2";
};

const CLAVE_CONTRAIDO = "assist.menu.contraido";

const itemClsV1 = (activo: boolean) =>
  `flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium transition-colors ${
    activo ? "bg-orange-600 text-white" : "text-slate-300 hover:bg-slate-800"
  }`;

const itemClsV2 = (activo: boolean) =>
  `flex min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 text-[15px] font-medium leading-snug break-words transition-colors [&>svg]:h-5 [&>svg]:w-5 [&>svg]:shrink-0 ${
    activo ? "bg-orange-600 text-white shadow-lg shadow-orange-900/30" : "text-slate-200 hover:bg-white/5"
  }`;

export default function AssistSidebar({ active, otf, variante = "v1" }: Props) {
  const [open, setOpen] = useState(false);
  const v2 = variante === "v2";
  const itemCls = v2 ? itemClsV2 : itemClsV1;
  // Contraído (solo escritorio, v2): iconos sin texto. Se recuerda en el navegador.
  const [contraido, setContraido] = useState(() => {
    if (!v2) return false;
    try {
      const guardado = localStorage.getItem(CLAVE_CONTRAIDO);
      // Sin preferencia: contraído en pantallas medianas (tablet), desplegado en escritorio.
      if (guardado == null) return window.innerWidth >= 768 && window.innerWidth < 1280;
      return guardado === "1";
    } catch { return false; }
  });
  function alternarContraido() {
    setContraido((c) => {
      try { localStorage.setItem(CLAVE_CONTRAIDO, c ? "0" : "1"); } catch { /* sin almacenamiento */ }
      return !c;
    });
  }
  const cabecera = (texto: string) =>
    v2 ? (
      <div className={`px-3 pb-1.5 pt-1 text-[11px] font-bold uppercase tracking-[0.14em] text-slate-500 ${contraido ? "md:hidden" : ""}`}>{texto}</div>
    ) : (
      <div className="px-3 pb-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">{texto}</div>
    );

  return (
    <>
      {/* Botón hamburguesa (solo móvil), flotando sobre la cabecera */}
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`fixed left-3 top-3.5 rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-200 hover:bg-slate-700 md:hidden ${v2 ? "z-30" : "z-20"}`}
        aria-label="Abrir menú"
      >
        <Menu className="h-5 w-5" />
      </button>

      {open && (
        <div className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setOpen(false)} />
      )}

      <aside
        data-variante={variante}
        data-contraido={contraido ? "1" : "0"}
        className={`fixed inset-y-0 left-0 z-40 flex w-64 transform flex-col border-r transition-transform duration-200 md:z-auto md:flex-shrink-0 md:translate-x-0 ${
          v2
            ? `overflow-x-hidden border-white/5 bg-[#0a1020] md:sticky md:top-0 md:h-screen ${contraido ? "md:w-[72px]" : "md:w-[clamp(224px,15vw,280px)]"}`
            : "border-slate-800 bg-slate-950 md:static md:w-52"
        } ${open ? "translate-x-0" : "-translate-x-full"}`}
      >
        {v2 && (
          <div className={`flex items-center gap-2 border-b border-white/5 px-4 py-4 ${contraido ? "md:justify-center md:px-2" : ""}`}>
            <a href="/otf" className={`min-w-0 flex-1 ${contraido ? "md:hidden" : ""}`}>
              <img src="/logo_horizontal.png" alt="Mobilink Assist" className="h-11 w-auto max-w-full object-contain" />
            </a>
            <button
              type="button"
              onClick={alternarContraido}
              className="hidden rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-slate-100 md:block"
              aria-label={contraido ? "Desplegar menú" : "Contraer menú"}
              title={contraido ? "Desplegar menú" : "Contraer menú"}
            >
              {contraido ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
            </button>
          </div>
        )}
        <div className="flex items-center justify-end p-2 md:hidden">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <nav
          onClick={() => setOpen(false)}
          className={
            v2
              ? `flex min-w-0 flex-1 flex-col gap-0.5 overflow-y-auto overflow-x-hidden p-3 pt-3 ${contraido ? "md:items-center md:px-2 md:[&_a]:justify-center md:[&_a]:px-0 md:[&_a]:text-[0px] md:[&_a]:w-12" : ""}`
              : "flex flex-1 flex-col gap-1 overflow-y-auto p-2 pt-1 text-sm md:pt-3"
          }
        >
          {v2 && cabecera("Asistencias")}
          <a href="/asistencias?tab=nueva" className={itemCls(false)}>
            <Plus className="h-4 w-4 shrink-0" /> Nueva asistencia
          </a>
          <a href="/asistencias?tab=activas" className={itemCls(false)}>
            <Clock3 className="h-4 w-4 shrink-0" /> Activas
          </a>
          <a href="/asistencias?tab=cerradas" className={itemCls(false)}>
            <CheckCircle2 className="h-4 w-4 shrink-0" /> Últimas cerradas
          </a>
          <a href="/asistencias?tab=historial" className={itemCls(false)}>
            <FileText className="h-4 w-4 shrink-0" /> Historial
          </a>

          <MenuOtf activa={otf} variante={variante} contraido={contraido} />

          <div className={`my-2 border-t ${v2 ? "border-white/5" : "border-slate-800"}`} />
          {cabecera("Herramientas")}
          <a href="/flota" className={itemCls(active === "flota")}>
            <Map className="h-4 w-4 shrink-0" /> Mapa flota
          </a>
          <a href="/asistencias/central" className={itemCls(active === "central")}>
            <Wifi className="h-4 w-4 shrink-0" /> Central
          </a>
          <a href="/asistencias/talleres" className={itemCls(active === "talleres")}>
            <Store className="h-4 w-4 shrink-0" /> Talleres
          </a>
          {/* La bandeja va la primera del bloque: es por donde se empieza el
              día, antes que por ninguna ficha. */}
          <a href="/asistencias/bandeja" className={itemCls(active === "bandeja")}>
            <AlertTriangle className="h-4 w-4 shrink-0" /> Bandeja
          </a>
          {/* F2-5: solo con la llave de validación y para validadores de neumáticos. */}
          <EnlaceRuedasValidar className={itemCls(active === "ruedas")} />
          {/* Calidad va junto a la bandeja: las dos son trabajo pendiente. */}
          <a href="/asistencias/calidad" className={itemCls(active === "calidad")}>
            <Star className="h-4 w-4 shrink-0" /> Calidad
          </a>
          <a href="/asistencias/satisfaccion" className={itemCls(active === "satisfaccion")}>
            <Gauge className="h-4 w-4 shrink-0" /> Satisfacción (encuestas)
          </a>
          <a href="/asistencias/estadisticas" className={itemCls(active === "estadisticas")}>
            <BarChart3 className="h-4 w-4 shrink-0" /> Estadísticas
          </a>
          <a href="/asistencias/proveedores" className={itemCls(active === "proveedores")}>
            <Building2 className="h-4 w-4 shrink-0" /> Proveedores
          </a>
          <a href="/asistencias/clientes" className={itemCls(active === "clientes")}>
            <Contact className="h-4 w-4 shrink-0" /> Clientes
          </a>
          <a href="/asistencias/lugares" className={itemCls(active === "lugares")}>
            <MapPin className="h-4 w-4 shrink-0" /> Lugares
          </a>
          <a href="/vehiculo" className={itemCls(active === "vehiculo")}>
            <List className="h-4 w-4 shrink-0" /> Historial vehículo
          </a>
          <a href="/dashboard" className={itemCls(active === "panel")}>
            <Home className="h-4 w-4 shrink-0" /> Panel
          </a>
        </nav>
        {!v2 && (
          <div className="border-t border-slate-800 px-4 py-2 text-[10px] text-slate-500">
            Mobilink Assist
          </div>
        )}
      </aside>
    </>
  );
}
