import { useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useNavigate, useLocation } from "react-router-dom";
import { Menu, LogOut, Home, ChevronDown, ChevronRight, Search, X, Building2 } from "lucide-react";
import { useTyreAuth } from "../contexts/TyreAuthContext";
import { useEmpresaActiva } from "../contexts/EmpresaActivaContext";
import ElegirEmpresa from "../components/ElegirEmpresa";
import { NAV, agruparNav, buscarEnMenu, grupoDeRuta, navVisible, siempreVisibles, tienePantalla, type GrupoKey, type NavItem } from "../config/navigation";
import { PERFIL_CLIENTE_LABELS, ROL_LABELS, perfilClienteDe } from "../types";
import CampanaAvisos from "../components/CampanaAvisos";
import AsistenteChat from "../components/AsistenteChat";
import AccesosCabecera from "../../../components/AccesosCabecera";
import VersionDesplegada from "../../../components/VersionDesplegada";
import { pendientes } from "../services/conciliacion";

/** Dónde se recuerdan los grupos abiertos del menú, en este navegador. */
const CLAVE_MENU = "tc-menu-grupos-abiertos";

export default function TyreLayout() {
  const { perfil, pantallas, signOut } = useTyreAuth();
  // La empresa activa de la sesión. Ver contexts/EmpresaActivaContext.tsx.
  const activa = useEmpresaActiva();
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  // El menú y el contenido tienen cada uno su scroll (ver el `return`).
  const menuRef = useRef<HTMLDivElement>(null);
  const contenidoRef = useRef<HTMLElement>(null);

  const esSuperadmin = Boolean(perfil?.es_superadmin);
  const soloInformes = perfilClienteDe(perfil) === "director";
  const items = NAV.filter((i) => navVisible(i, perfil?.rol, esSuperadmin, pantallas, soloInformes));
  const { grupos, pie } = agruparNav(items);
  // Buscador del menú: con algo escrito, la lista plana de lo que coincide.
  const [busqueda, setBusqueda] = useState("");
  const encontrados = buscarEnMenu(items, busqueda);

  /*
   * Grupos abiertos del menú. Lo que el usuario abre o cierra se recuerda en
   * este navegador; el grupo de la pantalla en la que está se abre solo, para
   * que la pantalla marcada siempre se vea.
   */
  const [abiertos, setAbiertos] = useState<Set<GrupoKey>>(() => {
    try {
      const g = JSON.parse(localStorage.getItem(CLAVE_MENU) ?? "[]");
      return new Set(Array.isArray(g) ? (g as GrupoKey[]) : []);
    } catch {
      return new Set();
    }
  });
  // Al cambiar de pantalla se abre su grupo. Se ajusta durante el render (el
  // patrón de React para «estado que sigue a una prop»), no en un efecto.
  const grupoActual = grupoDeRuta(items, location.pathname);
  const [grupoVisto, setGrupoVisto] = useState<GrupoKey | null>(null);
  if (grupoActual !== grupoVisto) {
    setGrupoVisto(grupoActual);
    if (grupoActual && grupoActual !== "pie" && !abiertos.has(grupoActual)) {
      setAbiertos(new Set(abiertos).add(grupoActual));
    }
  }
  useEffect(() => {
    try { localStorage.setItem(CLAVE_MENU, JSON.stringify([...abiertos])); } catch { /* sin memoria, igual funciona */ }
  }, [abiertos]);
  function alternar(g: GrupoKey) {
    setAbiertos((a) => {
      const n = new Set(a);
      if (n.has(g)) n.delete(g); else n.add(g);
      return n;
    });
  }

  /*
   * Distintivo de la conciliación telemática.
   *
   * Lee los contadores GUARDADOS por el repaso quincenal, no concilia: una
   * conciliación de verdad descarga la flota entera del proveedor, y eso no
   * puede pasar cada vez que alguien entra en el panel. Si no hay ninguna
   * pasada todavía, no se enseña nada: un cero daría a entender que se ha
   * comprobado y está todo al día.
   */
  const verConciliacion = items.some((i) => i.key === "conciliacion-telematica");
  const [porRevisar, setPorRevisar] = useState<number | null>(null);

  useEffect(() => {
    if (!verConciliacion) return;
    let vivo = true;
    pendientes()
      .then((p) => { if (vivo) setPorRevisar(p.hayDatos ? p.total : null); })
      // Un contador que no carga no es motivo para romper el menú.
      .catch(() => { if (vivo) setPorRevisar(null); });
    return () => { vivo = false; };
  }, [verConciliacion]);

  // Gating por URL (usuarios unificados): bloquea también el acceso directo
  const pantallaActual = location.pathname.split("/")[2] || "dashboard";
  const bloqueada =
    !esSuperadmin &&
    pantallas !== null &&
    !siempreVisibles(soloInformes).includes(pantallaActual) &&
    !tienePantalla(pantallas, pantallaActual);

  function enlace(item: NavItem, dentro: boolean) {
    const Icon = item.icon;
    return (
      <NavLink
        key={item.key}
        to={`/tyrecontrol/${item.path}`}
        onClick={() => setOpen(false)}
        className={({ isActive }) =>
          `flex items-center gap-2 rounded-xl ${dentro ? "py-1.5 pl-8 pr-3" : "px-3 py-2"} text-[13px] font-medium ${
            isActive ? "bg-sky-600 text-white" : "text-slate-300 hover:bg-slate-800"
          }`
        }
      >
        {!dentro && <Icon className="h-4 w-4" />}
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {item.key === "conciliacion-telematica" && porRevisar ? (
          <span
            title={`${porRevisar} vehículos por revisar en la última conciliación`}
            className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-slate-900"
          >
            {porRevisar > 99 ? "99+" : porRevisar}
          </span>
        ) : null}
      </NavLink>
    );
  }

  /*
   * Con el scroll dentro de <main> y no en la ventana, al cambiar de pantalla
   * hay que volver arriba a mano (antes lo hacía la ventana al navegar). Y la
   * opción activa del menú se trae a la vista dentro del propio menú, sin
   * mover la página: `block: "nearest"` no hace nada si ya se ve.
   */
  useEffect(() => {
    contenidoRef.current?.scrollTo({ top: 0 });
    const activo = menuRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    activo?.scrollIntoView({ block: "nearest" });
  }, [location.pathname]);

  /*
   * ¿Va el chip de la empresa en la cabecera? Solo para quien ve más de una.
   *
   * TODO lo que la cabecera hace distinto cuelga de esto, y a propósito: sin
   * chip, las clases son exactamente las de antes. La cabecera ya iba justa
   * —en el móvil se corta desde antes de este cambio— y no se toca nada de
   * quien no gana nada con ello.
   */
  const conChip = activa.fase === "lista" && activa.puedeCambiar;

  async function handleSignOut() {
    await signOut();
    navigate("/tyrecontrol/login", { replace: true });
  }

  return (
    /*
     * Layout de alto fijo: cabecera arriba y, debajo, menú y contenido con un
     * scroll CADA UNO. Antes la que hacía scroll era la ventana y el menú se
     * iba con la página. `h-screen` es el respaldo de `h-dvh` (alto visible
     * de verdad en Safari de iPhone, sin la barra que aparece y desaparece).
     * Al imprimir se deshace (estilos/impresion.css: .tc-layout).
     */
    <div className="tc-layout flex h-screen h-dvh flex-col overflow-hidden bg-slate-900 text-slate-100">
      {/* Topbar */}
      <header className={`no-imprimir z-30 flex shrink-0 items-center justify-between border-b border-slate-700 bg-slate-900/95 px-3 py-2 backdrop-blur ${conChip ? "gap-2" : ""}`}>
        <div className="flex items-center gap-2 md:gap-3">
          <button className="rounded-lg p-1.5 hover:bg-slate-800 md:hidden" onClick={() => setOpen((v) => !v)}>
            <Menu className="h-5 w-5" />
          </button>
          <img src="/tyrecontrol-emblem.png" alt="" className="h-9 w-auto" />
          {/* Con chip, el rótulo solo en pantallas anchas (1700 px: a 1536,
              con el nombre del usuario ya de vuelta, una empresa de nombre
              largo no cabía por diez píxeles): entre el nombre
              del programa —que ya dice el emblema— y la empresa en la que se
              está trabajando, manda la empresa. */}
          <span className={`whitespace-nowrap text-sm font-black leading-none ${conChip ? "hidden min-[1700px]:inline" : ""}`}>
            <span className="text-white">Mobi</span>
            <span className="text-blue-400">link</span>{" "}
            <span className="text-green-400">Tyre</span>
            <span className="text-slate-100">Control</span>
          </span>
          {/* Versión del panel y commit desplegado. El segundo es el que dice
              de verdad si un arreglo ha llegado a producción. */}
          <VersionDesplegada className="hidden sm:inline" />
          {/* La empresa activa: una sola para todas las pantallas, y este es
              el ÚNICO sitio donde se cambia. Solo para quien ve más de una;
              a quien tiene una sola ya se le enseña junto a su nombre. */}
          {conChip && (
            <button
              type="button"
              onClick={activa.abrirCambio}
              aria-label="Cambiar de empresa"
              title={`Trabajando en ${activa.empresa?.nombre ?? "—"} — pulsa para cambiar de empresa en todas las pantallas`}
              className="flex shrink-0 items-center gap-2 rounded-lg border border-sky-600 bg-sky-500/15 px-2.5 py-0.5 text-left hover:bg-sky-500/25"
            >
              {/*
                * El chip NO encoge (`shrink-0`): mide lo que mide en cada
                * tramo de pantalla, y el nombre se corta con puntos
                * suspensivos a partir de un ancho fijo. Hubo dos versiones
                * antes y las dos rompían la cabecera:
                *
                *  · Dejándolo encoger, la etiqueta se partía en dos líneas,
                *    la cabecera crecía y el nombre del usuario de al lado se
                *    quedaba en cinco.
                *  · Poniendo rígido el grupo de la derecha para que cediera
                *    solo el nombre, «Salir» se iba de la pantalla a 768 px,
                *    donde antes cabía: ese grupo se ajusta encogiendo un par
                *    de píxeles los iconos de acceso rápido, y hay que
                *    dejarle hacerlo.
                *
                * `py-0.5` y no `py-1`: con dos líneas dentro, un píxel más
                * hace crecer la cabecera entera.
                */}
              <Building2 className="h-4 w-4 shrink-0 text-sky-300" />
              <span className="leading-tight">
                <span className="hidden whitespace-nowrap text-[9px] font-bold uppercase tracking-wider text-slate-400 sm:block">Trabajando en</span>
                {/* Los tramos NO se solapan (`max-sm`, `sm:max-xl`…) a
                    propósito: escritos como `sm:… xl:… min-[1800px]:…`, la
                    regla de 1800 perdía contra la de `xl` por el orden en la
                    hoja de estilos y el nombre se quedaba corto en pantallas
                    grandes sin que nada avisara. */}
                <span className="block truncate text-[13px] font-extrabold text-slate-100 max-sm:max-w-[5.5rem] sm:max-xl:max-w-[8.5rem] xl:max-[1899px]:max-w-[11rem] min-[1900px]:max-w-[18rem]">
                  {activa.empresa?.nombre ?? "—"}
                </span>
              </span>
              {/* «Cambiar» solo desde `xl`: por debajo la cabecera del
                  super-admin ya no cabe hoy —dieciséis iconos— y cada píxel
                  que se añade empuja «Salir» más fuera. El chip entero es el
                  botón, con o sin la palabra. */}
              <span className="hidden shrink-0 whitespace-nowrap border-l border-sky-500/40 pl-2 text-[11px] font-bold text-sky-300 xl:inline">Cambiar</span>
            </button>
          )}
          {/* El dibujo es adorno: con chip, solo cuando sobra pantalla. */}
          <img
            src="/tyrecontrol-features.png"
            alt="Flotas, neumáticos, mantenimiento, informes"
            className={`ml-2 hidden h-7 w-auto ${conChip ? "min-[1900px]:block" : "lg:block"}`}
          />
        </div>
        <div className="flex items-center gap-3">
          <CampanaAvisos />
          {/* Con chip, el nombre de quien ha entrado solo en pantallas anchas
              y sin partirse en líneas: la empresa en la que se trabaja pesa
              más que el nombre de uno mismo. */}
          <div className={`hidden text-right ${conChip ? "whitespace-nowrap 2xl:block" : "sm:block"}`}>
            <div className="text-[12px] font-semibold leading-tight">👤 {perfil?.nombre}</div>
            <div className="text-[10px] text-slate-400">
              {perfil?.es_superadmin ? "Super-admin" : perfil ? (perfilClienteDe(perfil) ? PERFIL_CLIENTE_LABELS[perfilClienteDe(perfil)!] : ROL_LABELS[perfil.rol]) : ""}
              {perfil?.empresa?.nombre ? ` · ${perfil.empresa.nombre}` : ""}
            </div>
          </div>
          <AccesosCabecera actual="tyrecontrol" />
          <button onClick={() => navigate("/inicio")} title="Volver al inicio" className="flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-[12px] font-medium text-slate-200 hover:bg-slate-700">
            <Home className="h-4 w-4" /> Inicio
          </button>
          <button onClick={handleSignOut} className="flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-[12px] font-medium text-slate-200 hover:bg-slate-700">
            <LogOut className="h-4 w-4" /> Salir
          </button>
        </div>
      </header>

      <div className="mx-auto flex min-h-0 w-full max-w-[1500px] flex-1">
        {/* Sidebar: el buscador fijo arriba y, debajo, el menú con su scroll.
            `overscroll-contain` impide que al llegar al final arrastre la
            página; el relleno inferior salva la barra de Safari en el iPhone. */}
        <aside className={`no-imprimir ${open ? "flex" : "hidden"} h-full w-52 shrink-0 flex-col overflow-hidden border-r border-slate-700 bg-slate-900 md:flex`}>
          <div className="shrink-0 p-2 pb-0">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              id="buscador-menu"
              type="search"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              onKeyDown={(e) => {
                // Intro abre la primera; Escape borra.
                if (e.key === "Enter" && encontrados[0]) {
                  navigate(`/tyrecontrol/${encontrados[0].path}`);
                  setBusqueda("");
                  setOpen(false);
                }
                if (e.key === "Escape") setBusqueda("");
              }}
              placeholder="Buscar pantalla…"
              aria-label="Buscar una pantalla del menú"
              className="w-full rounded-lg border border-slate-700 bg-slate-800 py-1.5 pl-8 pr-7 text-[13px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
            {busqueda && (
              <button type="button" onClick={() => setBusqueda("")} aria-label="Borrar la búsqueda"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-200">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          </div>
          <div
            ref={menuRef}
            className="mt-2 min-h-0 flex-1 overflow-y-auto overscroll-contain px-2"
            style={{ WebkitOverflowScrolling: "touch", paddingBottom: "calc(0.5rem + env(safe-area-inset-bottom, 0px))" }}
          >
          {busqueda.trim() ? (
            <nav className="flex flex-col gap-0.5" aria-label="Resultados de la búsqueda">
              {encontrados.length === 0 ? (
                <p className="px-3 py-2 text-[12px] text-slate-500">Ninguna pantalla se llama así.</p>
              ) : (
                encontrados.map((item) => (
                  <div key={item.key} onClick={() => setBusqueda("")}>{enlace(item, false)}</div>
                ))
              )}
            </nav>
          ) : (
          <nav className="flex flex-col gap-1">
            {grupos.map((g) => {
              const Icono = g.icon;
              const abierto = abiertos.has(g.key);
              const avisos = g.items.some((it) => it.key === "conciliacion-telematica") ? porRevisar : null;
              return (
                <div key={g.key}>
                  <button
                    type="button"
                    onClick={() => alternar(g.key)}
                    aria-expanded={abierto}
                    className={`flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-semibold ${
                      abierto ? "bg-slate-800 text-slate-100" : "text-slate-300 hover:bg-slate-800"
                    }`}
                  >
                    <Icono className="h-4 w-4 text-slate-400" />
                    <span className="min-w-0 flex-1 truncate">{g.label}</span>
                    {/* Con el grupo cerrado, el aviso de la conciliación sube al grupo. */}
                    {!abierto && avisos ? (
                      <span className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-slate-900">
                        {avisos > 99 ? "99+" : avisos}
                      </span>
                    ) : null}
                    <span className="rounded-full bg-slate-800 px-1.5 text-[10px] text-slate-400">{g.items.length}</span>
                    {abierto ? <ChevronDown className="h-3.5 w-3.5 text-slate-500" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-500" />}
                  </button>
                  {abierto && (
                    <div className="mt-0.5 flex flex-col gap-0.5">
                      {g.items.map((item) => enlace(item, true))}
                    </div>
                  )}
                </div>
              );
            })}
            {pie.length > 0 && (
              <div className="mt-2 flex flex-col gap-0.5 border-t border-slate-700 pt-2">
                {pie.map((item) => enlace(item, false))}
              </div>
            )}
          </nav>
          )}
          </div>
        </aside>

        {/* Contenido */}
        {/* `zona-impresion` es lo ÚNICO que sale en papel. Ver estilos/impresion.css. */}
        <main
          ref={contenidoRef}
          className="zona-impresion min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-3"
          style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom, 0px))" }}
        >
          {bloqueada ? (
            <div className="max-w-md rounded-2xl border border-amber-500/40 bg-amber-500/10 p-6 text-sm text-amber-300">
              No tienes acceso a esta pantalla. Contacta con un administrador.
            </div>
          ) : activa.fase === "cargando" ? (
            <div className="p-6 text-sm text-slate-400">Cargando…</div>
          ) : activa.fase === "preguntar" ? (
            // Sin empresa no se entra: ninguna pantalla se pinta hasta elegir.
            // La cabecera sigue ahí, con «Salir», por si no era esto lo que
            // se quería abrir.
            <div className="flex justify-center px-2 pt-6 sm:pt-12">
              <ElegirEmpresa
                empresas={activa.empresas}
                marcada={activa.ultima}
                onElegir={activa.elegir}
              />
            </div>
          ) : (
            <Outlet />
          )}
        </main>
      </div>

      {/* Cambiar de empresa desde la cabecera. Aquí sí se puede cancelar:
          ya hay una empresa, y cancelar es quedarse en ella. */}
      {activa.cambiando && (
        <div className="no-imprimir fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 pt-[10vh]">
          <ElegirEmpresa
            empresas={activa.empresas}
            marcada={activa.empresaId || activa.ultima}
            actual={activa.empresaId}
            onElegir={activa.elegir}
            onCancelar={activa.cerrarCambio}
          />
        </div>
      )}

      {/* Asistente: acompaña a todo el módulo, sin ocupar sitio en las pantallas. */}
      <AsistenteChat />
    </div>
  );
}
