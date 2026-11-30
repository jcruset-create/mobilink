import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  listarVehiculos, actualizarVehiculo, listarDelegaciones, listarTiposVehiculo,
  listarMedidas,
  listarEstadoWebfleet, listarPresenciaEnBases, sincronizarWebfleet, listarRevisionEstado,
  listarVehiculosPendientes, validarVehiculo, eliminarVehiculo, urlFotoMatricula,
  calcularBaseHabitual, type BaseHabitual,
} from "../services/data";
import { motivoSinBase } from "../services/baseHabitual";
import { useEmpresaActiva } from "../contexts/EmpresaActivaContext";
import {
  compararMatricula, compararPosicion, ordenarPendientes, recuentoPorGrupo,
  sitioDeVehiculo, type FilaPendiente, type OrdenPendientes,
} from "../services/ordenPendientes";
import EditorVehiculo from "../components/EditorVehiculo";
import ModalBaseHabitual from "../components/ModalBaseHabitual";
import type {
  Delegacion, TipoVehiculo, Vehiculo,
  MedidaNeumatico,
  EstadoWebfleet, VehiculoWebfleetEstado, PresenciaEnBase, RevisionEstado,
} from "../types";
import { ESTADO_WEBFLEET_LABELS, ESTADO_WEBFLEET_BADGE, ESTADO_WEBFLEET_PUNTO } from "../types";
import { enlacesTelematica } from "../services/conciliacion";
import {
  coordenadasDeVehiculo, enlaceDeMapa, estadoUbicacion, etiquetaBase, ubicacionDeVehiculo,
} from "../services/presenciaVista";
import {
  conectoresDe, etiquetaTelematica, porVehiculo, type EnlaceTelematica,
} from "../services/telematicaVehiculo";
import { Badge, Modal, TableWrap, tdCls, thCls, inputCls } from "../components/ui";

// "hace X" legible a partir de un ISO (para tiempo en base / última posición).
function duracionDesde(iso?: string | null): string {
  if (!iso) return "—";
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 0 || !Number.isFinite(ms)) return "—";
  const min = Math.floor(ms / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ${min % 60} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}
function fechaHoraCorta(iso?: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export default function Vehiculos() {
  const navigate = useNavigate();
  const [items, setItems] = useState<Vehiculo[]>([]);
  const [delegaciones, setDelegaciones] = useState<Delegacion[]>([]);
  const [tipos, setTipos] = useState<TipoVehiculo[]>([]);
  // Catálogo de marcas de vehículo: el desplegable de MARCA se filtra por el
  // tipo elegido (tractora → MAN/Scania…, semirremolque → Krone/Schmitz…).
  const [medidas, setMedidas] = useState<MedidaNeumatico[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");

  // Vehículos que un técnico dio de alta desde la tablet y nadie ha repasado.
  // Van arriba y no como una columna más: si no se ven, nadie los completa
  // nunca y la flota se llena de camiones sin marca ni modelo.
  const [pendientes, setPendientes] = useState<Vehiculo[]>([]);
  // Poner la base de cada vehículo a partir de dónde ha dormido (histórico de presencia).
  const [baseHabitual, setBaseHabitual] = useState(false);
  const [validando, setValidando] = useState<string | null>(null);
  const [msgPend, setMsgPend] = useState("");
  // Con 87 en la lista, el orden decide si sirve para salir a buscarlos o
  // solo para mirarla. Por matrícula es el de siempre; por posición agrupa
  // por base, que es como se hace la ruta.
  const [ordenPend, setOrdenPend] = useState<OrdenPendientes>("matricula");

  async function cargarPendientes() {
    try { setPendientes(await listarVehiculosPendientes()); }
    catch { /* la columna puede no estar aún: el listado sigue siendo útil */ }
  }
  useEffect(() => { void cargarPendientes(); }, []);

  /*
   * Por qué a un vehículo pendiente le falta la base.
   *
   * El cálculo de la base habitual deja sin tocar las decisiones dudosas y
   * las que no tienen histórico, y eso está bien —una base mal puesta manda a
   * un técnico al patio equivocado—, pero quien mira la lista se queda con un
   * hueco y sin saber si esto se arregla volviendo a pasar el cálculo, lo
   * tiene que decidir él, o hay que escribirlo a mano.
   *
   * Va APARTE y después de pintar, por dos razones: recorre el histórico de
   * presencia de un mes y no debe retrasar la lista, y es una explicación —si
   * falla, se calla y no rompe nada—. Se pide una vez por empresa y se
   * recuerda; si no, validar un vehículo volvería a lanzarlo entero.
   */
  const [sinBase, setSinBase] = useState<Map<string, BaseHabitual>>(new Map());
  const empresasConsultadas = useRef<Set<string>>(new Set());

  useEffect(() => {
    const faltan = new Set(
      pendientes.filter((v) => !v.delegacion_id && v.empresa_id).map((v) => v.empresa_id as string),
    );
    const nuevas = [...faltan].filter((e) => !empresasConsultadas.current.has(e));
    if (nuevas.length === 0) return;
    let vivo = true;
    void (async () => {
      for (const empresaId of nuevas) {
        empresasConsultadas.current.add(empresaId);
        try {
          const filas = await calcularBaseHabitual(empresaId);
          if (!vivo) return;
          setSinBase((antes) => {
            const m = new Map(antes);
            for (const f of filas) m.set(f.vehiculo_id, f);
            return m;
          });
        } catch { /* es una explicación: si no se puede dar, no se da */ }
      }
    })();
    return () => { vivo = false; };
  }, [pendientes]);

  async function validar(v: Vehiculo) {
    setValidando(v.id); setMsgPend("");
    try {
      await validarVehiculo(v.id);
      await cargarPendientes();
    } catch (e: any) { setMsgPend(e?.message || "No se ha podido validar"); }
    finally { setValidando(null); }
  }

  /*
   * Borrar un vehículo que no debería existir: un alta duplicada desde la
   * tablet, una matrícula de prueba, una importación equivocada.
   *
   * Se pregunta antes porque no tiene vuelta atrás, y la base solo deja
   * borrar lo que no tiene nada detrás. Si tiene historial, el mensaje que
   * llega ya explica qué tiene y que lo que toca es darlo de baja; se enseña
   * tal cual en vez de traducirlo, que es donde se pierden los matices.
   */
  const [borrando, setBorrando] = useState<string | null>(null);
  const [aBorrar, setABorrar] = useState<Vehiculo | null>(null);
  /*
   * Por qué no se ha podido borrar, DENTRO del diálogo.
   *
   * Antes esto salía en el aviso de arriba de la pantalla, a media página del
   * botón que se acababa de pulsar: el diálogo se quedaba abierto y sin decir
   * nada, y parecía que el botón no hacía nada. El motivo tiene que estar
   * donde está mirando quien lo pulsó.
   */
  const [motivoNoBorrado, setMotivoNoBorrado] = useState<string | null>(null);

  /**
   * Dar de baja, desde el mismo aviso que acaba de decir que no se puede
   * borrar. Es lo que toca hacer con un vehículo que ya tiene vida, y
   * obligar a cerrar el diálogo e ir a buscar «Desactivar» en su fila es
   * hacerle dar un rodeo para llegar a la única salida que le queda.
   *
   * Usa `actualizarVehiculo`, que es exactamente lo que hace ese botón: no se
   * inventa una segunda vía para lo mismo.
   */
  async function darDeBaja(v: Vehiculo) {
    setBorrando(v.id);
    try {
      await actualizarVehiculo(v.id, { activo: false });
      setABorrar(null); setMotivoNoBorrado(null);
      setMsgPend(`✔ ${v.matricula} dado de baja`);
      await cargarPendientes();
      await cargar();
    } catch (e: any) {
      setMotivoNoBorrado(e?.message || "No se ha podido dar de baja");
    } finally { setBorrando(null); }
  }

  async function eliminar(v: Vehiculo) {
    setBorrando(v.id); setMsgPend(""); setMotivoNoBorrado(null);
    try {
      await eliminarVehiculo(v.id);
      setABorrar(null);
      setMsgPend(`✔ ${v.matricula} eliminado`);
      await cargarPendientes();
      await cargar();
    } catch (e: any) {
      // El mensaje de la base ya está escrito para una persona («tiene
      // historial (2 revisión/es, …): dalo de baja para conservarlo»), así que
      // se enseña tal cual en vez de traducirlo.
      setMotivoNoBorrado(e?.message || "No se ha podido eliminar");
    }
    finally { setBorrando(null); }
  }

  // filtros
  const [q, setQ] = useState("");
  // La empresa es la ACTIVA de la sesión: se elige al entrar en TyreControl y
  // se cambia en la cabecera. Aquí hubo un filtro con «Todas las empresas» y,
  // además, el «filtro fijado» de abajo, que era el apaño de esta pantalla
  // para el mismo problema: no perder el cliente al ir y volver. Ahora eso lo
  // hace la sesión para todas las pantallas.
  const { empresaId: fEmpresa, empresa: empresaActiva } = useEmpresaActiva();
  const [fDele, setFDele] = useState("");
  const [fTipo, setFTipo] = useState("");
  /*
   * Los de baja NO salen si no se piden.
   *
   * La lista es de trabajo diario y los vehículos dados de baja se quedan ahí
   * para siempre: con la flota de un cliente grande, la mitad de lo que se ve
   * al abrir la pantalla es histórico. Se empieza en «activos» y hay una
   * casilla para verlos; el filtro fijado sigue guardando lo que se elija.
   */
  const [fEstado, setFEstado] = useState<"todos" | "activos" | "inactivos">("activos");
  /**
   * Dentro / fuera del mantenimiento integral.
   *
   * Empieza en «todos» a propósito, al revés que el de baja: aquí es donde
   * hay que poder ver los que no cuentan, y esconderlos por defecto sería
   * repetir el problema que esto viene a arreglar, solo que al revés.
   */
  const [fSeguimiento, setFSeguimiento] = useState<"todos" | "con" | "sin">("todos");

  // Filtro fijado: conserva la delegación, el tipo y «ver los de baja» al ir y
  // volver de una ficha. Se guarda en el navegador, así que aguanta un F5. El
  // cliente ya no lo fija esto: es la empresa activa de la sesión.
  const CLAVE_FIJADO = "tc.vehiculos.filtroFijado";
  const [fijado, setFijado] = useState(false);
  useEffect(() => {
    try {
      const g = localStorage.getItem(CLAVE_FIJADO);
      if (!g) return;
      const f = JSON.parse(g) as { empresa?: string; dele?: string; tipo?: string; estado?: string };
      // La delegación guardada solo vale si era de ESTA empresa: una de otra
      // dejaría la lista vacía sin que se viera por qué.
      setFDele(!f.empresa || f.empresa === fEmpresa ? (f.dele ?? "") : ""); setFTipo(f.tipo ?? "");
      setFEstado((f.estado as any) ?? "todos");
      setFijado(true);
    } catch { /* si el guardado está corrupto, se empieza sin filtro */ }
  }, []);
  // Mientras está fijado, cualquier cambio de filtro se guarda: el candado
  // conserva el cliente, no impide cambiarlo.
  useEffect(() => {
    if (!fijado) return;
    localStorage.setItem(CLAVE_FIJADO, JSON.stringify({ empresa: fEmpresa, dele: fDele, tipo: fTipo, estado: fEstado }));
  }, [fijado, fEmpresa, fDele, fTipo, fEstado]);

  // Al cambiar de empresa en la cabecera, la delegación elegida era de la
  // anterior: se suelta, como hacía el `onChange` del desplegable de empresa.
  const [empresaVista, setEmpresaVista] = useState(fEmpresa);
  if (empresaVista !== fEmpresa) {
    setEmpresaVista(fEmpresa);
    setFDele("");
  }

  function alternarFijado() {
    if (fijado) { localStorage.removeItem(CLAVE_FIJADO); setFijado(false); return; }
    setFijado(true);
  }

  // El formulario vive en EditorVehiculo: null = cerrado, undefined = nuevo.
  const [editando, setEditando] = useState<null | { vehiculo?: Vehiculo }>(null);

  // Webfleet: estado por vehículo, estado de revisión, filtros y popup.
  const [estados, setEstados] = useState<Map<string, VehiculoWebfleetEstado>>(new Map());
  /*
   * Dónde está cada vehículo según el barrido del Hub.
   *
   * Hace falta además del estado Webfleet porque ese solo sabe de los clientes
   * de Webfleet: para uno de Movertis está vacío, y entonces el aviso de los
   * vehículos de la tablet no podría decir en qué base están, que es justo
   * cuando conviene ir a completarles la ficha.
   */
  const [presencias, setPresencias] = useState<Map<string, PresenciaEnBase>>(new Map());
  // Con qué telemática está enlazado cada vehículo. Del Hub, no solo Webfleet.
  const [enlacesTel, setEnlacesTel] = useState<EnlaceTelematica[]>([]);
  const [revEstados, setRevEstados] = useState<Map<string, RevisionEstado>>(new Map());
  const [sincronizando, setSincronizando] = useState(false);
  const [fWebfleet, setFWebfleet] = useState<"" | "en_base" | "en_ruta" | "pend_base" | "venc_base">("");
  const [popup, setPopup] = useState<null | { v: Vehiculo; est: VehiculoWebfleetEstado }>(null);

  async function refrescarWebfleet() {
    try {
      const [est, rev, pres] = await Promise.all([
        listarEstadoWebfleet(),
        listarRevisionEstado(),
        // Mejor esfuerzo: si el barrido del Hub no está disponible, la página
        // sigue funcionando con lo de Webfleet, como hasta ahora.
        listarPresenciaEnBases().catch(() => [] as PresenciaEnBase[]),
      ]);
      setPresencias(new Map(pres.map((p) => [p.vehiculo_id, p])));
      // Los enlaces van aparte: que falten no puede dejar la lista sin estado
      // de Webfleet, que es lo que se miraba antes de que existiera esto.
      enlacesTelematica()
        .then((r) => setEnlacesTel(r.enlaces))
        .catch(() => setEnlacesTel([]));
      setEstados(new Map(est.map((e) => [e.vehiculo_id, e])));
      setRevEstados(new Map(rev.map((r) => [r.vehiculo_id, r])));
    } catch { /* módulo Webfleet aún no migrado: se ignora */ }
  }

  // Revisión pendiente = sin revisión, vencida o próxima. Vencida = sin revisión o vencida.
  const esPendiente = (id: string) => { const e = revEstados.get(id)?.estado; return e === "sin_revision" || e === "vencida" || e === "proxima"; };
  const esVencida = (id: string) => { const e = revEstados.get(id)?.estado; return e === "sin_revision" || e === "vencida"; };
  // "En base" a efectos de revisión = en su base asignada O en otra base de su empresa.
  /*
   * El estado de ubicación, venga del proveedor que venga.
   *
   * Antes salía solo de Webfleet, y para un cliente de Movertis eso eran cero
   * en base, cero en ruta y toda la flota «sin dispositivo»: los contadores de
   * arriba y sus filtros no servían para nada. `estadoUbicacion` mira primero
   * el barrido del Hub y cae a Webfleet, así que los mismos contadores valen
   * ahora para cualquier cliente.
   */
  const ubicacionDe = (id: string): EstadoWebfleet =>
    estadoUbicacion(presencias.get(id), estados.get(id));
  const enAlgunaBase = (id: string) => { const e = ubicacionDe(id); return e === "en_base" || e === "otra_base"; };
  const revisarEnBase = (id: string) => enAlgunaBase(id) && esPendiente(id);

  async function cargar() {
    setLoading(true);
    try {
      const [v, d, t, m] = await Promise.all([
        // Solo los de la empresa activa: antes se traían los de TODAS y se
        // filtraban aquí. Con una flota de 751 al lado, eso es la mayor parte
        // de lo que se descargaba para no enseñarlo.
        listarVehiculos({ empresaId: fEmpresa }), listarDelegaciones(), listarTiposVehiculo(),
        listarMedidas(),
      ]);
      setItems(v); setDelegaciones(d); setTipos(t); setMedidas(m);
    } catch (er: any) { setMsg(er?.message || "Error cargando"); }
    finally { setLoading(false); }
    await refrescarWebfleet();
  }
  useEffect(() => { void cargar(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [fEmpresa]);

  async function sincronizar() {
    setSincronizando(true); setMsg("");
    try {
      const r = await sincronizarWebfleet();
      if (r.error) setMsg(`Webfleet: ${r.error}`);
      else { await refrescarWebfleet(); setMsg(`✔ Webfleet sincronizado (${r.actualizados ?? 0} vehículos)`); }
    } catch (e: any) { setMsg(e?.message || "Error al sincronizar"); }
    finally { setSincronizando(false); }
  }

  const estadoDe = (id: string): EstadoWebfleet => ubicacionDe(id);

  /** id → nombre de delegación, para no recorrer la lista en cada fila. */
  const nombreDelegacion = useMemo(
    () => new Map(delegaciones.map((d) => [d.id, d.nombre])),
    [delegaciones],
  );
  const telematicaPorVehiculo = useMemo(() => porVehiculo(enlacesTel), [enlacesTel]);

  /*
   * Los pendientes, en el orden elegido.
   *
   * El sitio sale de las MISMAS dos funciones que pintan la chapa de cada
   * fila —`etiquetaBase` para «en qué base está» y `ubicacionDeVehiculo`
   * para el resto—, así que la lista se ordena por lo que el usuario está
   * leyendo y no por un criterio paralelo que algún día se despiste.
   */
  const filasPendientes = useMemo<FilaPendiente[]>(
    () => pendientes.map((v) => ({
      id: v.id, matricula: v.matricula, unidad: v.numero_unidad ?? null,
      sitio: sitioDeVehiculo(presencias.get(v.id), estados.get(v.id)),
    })),
    [pendientes, presencias, estados],
  );

  const pendientesOrdenados = useMemo(() => {
    const porId = new Map(pendientes.map((v) => [v.id, v]));
    return ordenarPendientes(filasPendientes, ordenPend)
      .map((f) => porId.get(f.id))
      .filter((v): v is Vehiculo => !!v);
  }, [pendientes, filasPendientes, ordenPend]);

  /** Cuántos hay a mano y cuántos no, para decirlo en vez de contar a ojo. */
  const recuentoPend = useMemo(() => recuentoPorGrupo(filasPendientes), [filasPendientes]);

  // KPIs: en base, pendientes en base, vencidas en base, en ruta, sin conexión.
  const kpis = useMemo(() => {
    let en_base = 0, pend_base = 0, venc_base = 0, en_ruta = 0, sin_conexion = 0;
    for (const v of items) {
      const e = estadoUbicacion(presencias.get(v.id), estados.get(v.id));
      if (e === "en_ruta") en_ruta++;
      else if (e === "sin_conexion") sin_conexion++;
      else if (e === "en_base" || e === "otra_base") {
        en_base++;
        const r = revEstados.get(v.id)?.estado;
        if (r === "sin_revision" || r === "vencida" || r === "proxima") pend_base++;
        if (r === "sin_revision" || r === "vencida") venc_base++;
      }
    }
    return { en_base, pend_base, venc_base, en_ruta, sin_conexion };
  }, [items, estados, presencias, revEstados]);

  const filtrados = useMemo(() => {
    const s = q.trim().toLowerCase();
    return items.filter((v) => {
      if (fEmpresa && v.empresa_id !== fEmpresa) return false;
      if (fDele && v.delegacion_id !== fDele) return false;
      if (fTipo && v.tipo_vehiculo_id !== fTipo) return false;
      if (fEstado === "activos" && !v.activo) return false;
      if (fEstado === "inactivos" && v.activo) return false;
      if (fSeguimiento === "con" && v.en_seguimiento === false) return false;
      if (fSeguimiento === "sin" && v.en_seguimiento !== false) return false;
      if (fWebfleet === "en_base" && !enAlgunaBase(v.id)) return false;
      if (fWebfleet === "en_ruta" && estadoDe(v.id) !== "en_ruta") return false;
      if (fWebfleet === "pend_base" && !revisarEnBase(v.id)) return false;
      if (fWebfleet === "venc_base" && !(enAlgunaBase(v.id) && esVencida(v.id))) return false;
      if (s && !v.matricula.toLowerCase().includes(s) && !(v.numero_unidad ?? "").toLowerCase().includes(s)) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, q, fEmpresa, fDele, fTipo, fEstado, fWebfleet, estados, presencias, revEstados]);

  // ── Orden por columna ──────────────────────────────────────────────
  // Se pulsa la cabecera: primera vez ascendente, segunda descendente.
  type Columna = "empresa" | "matricula" | "unidad" | "delegacion" | "marca" | "config" | "medida" | "km" | "revision" | "estado" | "posicion";
  const [orden, setOrden] = useState<{ col: Columna; asc: boolean }>({ col: "matricula", asc: true });

  function ordenarPor(col: Columna) {
    setOrden((o) => (o.col === col ? { col, asc: !o.asc } : { col, asc: true }));
  }

  const visibles = useMemo(() => {
    const medidaDe = (v: Vehiculo) =>
      v.medidas_por_eje ? "por eje" : (medidas.find((m) => m.id === v.medida_id)?.valor ?? "");
    // El nº de unidad es un número escrito como texto ("1096"): ordenarlo
    // como texto pondría el 1000 antes que el 674.
    const comoNumero = (s: string) => {
      const n = Number(String(s).replace(/[^\d.-]/g, ""));
      return Number.isFinite(n) && String(s).trim() !== "" ? n : null;
    };
    const valor = (v: Vehiculo): string | number => {
      switch (orden.col) {
        case "empresa": return v.empresa?.nombre ?? "";
        case "matricula": return v.matricula ?? "";
        case "unidad": return comoNumero(v.numero_unidad ?? "") ?? (v.numero_unidad ?? "");
        case "delegacion": return v.delegacion?.nombre ?? "";
        case "marca": return v.marca ?? "";
        case "config": return v.config_ejes?.nombre ?? "";
        case "medida": return medidaDe(v);
        case "km": return Number(v.km_actual) || 0;
        // Fecha ISO: se ordena bien como texto. Sin revisión, al final.
        case "revision": return revEstados.get(v.id)?.ultima_revision ?? "";
        case "estado": return (v.activo ? "Activo" : "Inactivo") + (v.en_seguimiento === false ? " · sin seguimiento" : "");
        // La posición no es un valor que se pueda comparar como texto: se
        // ordena por grupos y tiene su propio comparador, más abajo.
        case "posicion": return "";
      }
    };
    const signo = orden.asc ? 1 : -1;
    return [...filtrados].sort((a, b) => {
      if (orden.col === "posicion") {
        const porSitio = compararPosicion(
          sitioDeVehiculo(presencias.get(a.id), estados.get(a.id)),
          sitioDeVehiculo(presencias.get(b.id), estados.get(b.id)),
        );
        if (porSitio !== 0) return porSitio * signo;
        return compararMatricula(a.matricula, b.matricula);
      }
      const va = valor(a), vb = valor(b);
      // Lo que no tiene dato siempre al final, se ordene como se ordene.
      const vacioA = va === "" || va == null, vacioB = vb === "" || vb == null;
      if (vacioA !== vacioB) return vacioA ? 1 : -1;
      if (typeof va === "number" && typeof vb === "number") return (va - vb) * signo;
      return String(va).localeCompare(String(vb), "es", { numeric: true, sensitivity: "base" }) * signo;
    });
  }, [filtrados, orden, medidas, presencias, estados, revEstados]);


  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-lg font-black">Vehículos</h1>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => navigate("/tyrecontrol/delegaciones")} className="rounded-lg border border-slate-600 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800" title="Las bases se definen en cada delegación">📍 Bases</button>
          <button onClick={() => setBaseHabitual(true)} className="rounded-lg border border-slate-600 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800" title="Calcula la base de cada vehículo por las horas que ha pasado en cada una y la pone en su ficha">🏠 Base habitual</button>
          <button onClick={sincronizar} disabled={sincronizando} className="rounded-lg border border-sky-600 px-3 py-2 text-sm font-bold text-sky-300 hover:bg-sky-500/10 disabled:opacity-50">
            {sincronizando ? "Sincronizando…" : "↻ Sincronizar Webfleet"}
          </button>
          <button onClick={() => setEditando({})} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-500">+ Nuevo vehículo</button>
        </div>
      </div>
      {msg && <div className={`mb-3 text-sm ${msg.startsWith("✔") ? "text-emerald-400" : "text-red-300"}`}>{msg}</div>}

      {/* Los que nacieron en la tablet. Solo salen si los hay. */}
      {pendientes.length > 0 && (
        <div className="mb-4 rounded-lg border border-amber-600/40 bg-amber-500/5 p-3">
          <div className="flex items-center gap-2">
            <span className="text-amber-300">⚠</span>
            <h2 className="text-sm font-bold text-amber-200">
              {pendientes.length === 1
                ? "Un vehículo dado de alta desde la tablet"
                : `${pendientes.length} vehículos dados de alta desde la tablet`}
            </h2>
          </div>
          <p className="mt-1 text-[12px] text-amber-200/80">
            Nacieron con lo justo para poder hacer el parte: empresa, matrícula, tipo y
            medida. Complétales la marca, el modelo y la delegación, o fusiónalos si el
            camión ya estaba dado de alta con la matrícula escrita de otra manera.
          </p>
          {msgPend && <div className="mt-2 text-[12px] text-red-300">{msgPend}</div>}

          {/* Con decenas en la lista, el orden es lo que decide si sirve para
              salir a buscarlos. Por posición se agrupan por base: se cogen
              todos los de Reus de una vez. */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold uppercase text-amber-200/70">Ordenar por</span>
            {([
              ["matricula", "Matrícula"],
              ["unidad", "Nº unidad"],
              ["posicion", "Posición"],
            ] as [OrdenPendientes, string][]).map(([clave, texto]) => (
              <button
                key={clave}
                onClick={() => setOrdenPend(clave)}
                className={`rounded-full px-3 py-1 text-[12px] font-bold ${
                  ordenPend === clave
                    ? "bg-amber-500/25 text-amber-100"
                    : "border border-slate-700 text-slate-300 hover:bg-slate-800"
                }`}
              >
                {texto}
              </button>
            ))}
            {ordenPend === "posicion" && (
              <span className="text-[11px] text-amber-200/70">
                {recuentoPend.enBase} en base · {recuentoPend.ultimaVez} última vez en base ·{" "}
                {recuentoPend.enRuta} en ruta · {recuentoPend.sinSenal} sin saber dónde
              </span>
            )}
            {ordenPend === "unidad" && recuentoPend.enBase + recuentoPend.ultimaVez + recuentoPend.enRuta + recuentoPend.sinSenal > 0 && (
              <span className="text-[11px] text-amber-200/70">
                Los que no tienen número de unidad van al final.
              </span>
            )}
          </div>

          <div className="mt-3 flex flex-col gap-2">
            {pendientesOrdenados.map((v) => (
              <div key={v.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-slate-700 bg-slate-900/40 px-3 py-2">
                <span className="font-mono text-sm font-bold text-slate-100">{v.matricula}</span>
                {/* La prueba de la matrícula: la foto que hizo la tablet al
                    darlo de alta. Al validar se compara con lo escrito. */}
                {urlFotoMatricula(v.foto_matricula_path) && (
                  <a
                    href={urlFotoMatricula(v.foto_matricula_path)!}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[11px] font-bold text-sky-300 hover:bg-sky-500/25"
                    title="Foto de la matrícula hecha en la tablet al darlo de alta"
                  >
                    📷 foto de la matrícula
                  </a>
                )}
                {v.matricula_tecleada && (
                  <span
                    className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-bold text-amber-300"
                    title="La foto no se pudo leer y el técnico la escribió a mano: compruébala antes de validar"
                  >
                    ⚠ matrícula tecleada
                  </span>
                )}
                {/* El número de unidad es como se llama al camión por radio;
                    la matrícula es como lo llama Tráfico. Quien sale a
                    buscarlo usa el primero, así que va pegado al segundo. Si
                    no lo tiene se dice, en vez de dejar un hueco que parece
                    un fallo de carga. */}
                {v.numero_unidad
                  ? <span className="rounded bg-slate-700/70 px-1.5 py-0.5 font-mono text-[12px] font-bold text-slate-200" title="Número de unidad">
                      nº {v.numero_unidad}
                    </span>
                  : <span className="text-[11px] italic text-slate-600" title="Este vehículo no tiene número de unidad en su ficha">sin nº unidad</span>}
                <span className="text-[12px] text-slate-400">{v.empresa?.nombre ?? "—"}</span>
                <span className="text-[12px] text-slate-500">{v.tipo?.nombre ?? "sin tipo"}</span>
                {/*
                  Dónde está AHORA, si se sabe. Es lo que convierte este aviso
                  en algo accionable: el técnico puede ir al patio, mirarle la
                  marca y el modelo, y completarle la ficha de una vez, en vez
                  de esperar a que el camión aparezca por casualidad.
                */}
                {(() => {
                  const donde = etiquetaBase(presencias.get(v.id), estados.get(v.id));
                  if (donde) {
                    return (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                          donde.ahora
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-slate-700/60 text-slate-300"
                        }`}
                        title={
                          donde.ahora
                            ? "Está en esta base ahora mismo"
                            : "Aquí se le vio por última vez; su equipo lleva rato sin emitir"
                        }
                      >
                        📍 {donde.ahora ? "En" : "Última vez en"} {donde.base}
                      </span>
                    );
                  }
                  /*
                    No está en ninguna base, y hasta ahora eso se enseñaba
                    como un hueco. Un hueco mezclaba tres cosas distintas —en
                    ruta, sin conexión y sin posición— y justo la primera es
                    la que se puede ir a buscar. Se dice cuál de las tres es,
                    con el mismo texto y el mismo tono que la ficha, que ya lo
                    resolvía.
                  */
                  const u = ubicacionDeVehiculo({
                    presencia: presencias.get(v.id),
                    webfleet: estados.get(v.id),
                  });
                  return (
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                        u.tono === "ruta"
                          ? "bg-sky-500/15 text-sky-300"
                          : u.tono === "viejo"
                            ? "bg-amber-500/15 text-amber-300"
                            : "bg-slate-700/60 text-slate-400"
                      }`}
                      title={u.detalle ?? ""}
                    >
                      {u.tono === "ruta" ? "🛣 " : ""}{u.texto}
                      {u.detalle ? <span className="ml-1 font-normal opacity-70">· {u.detalle}</span> : null}
                    </span>
                  );
                })()}
                {/* Se dice qué le falta, no solo que está pendiente: así se
                    sabe si hay que abrirlo o basta con darlo por bueno. */}
                <span className="text-[12px] text-amber-300">
                  {[!v.marca && "marca", !v.modelo && "modelo", !v.delegacion_id && "delegación"]
                    .filter(Boolean).join(", ") || "nada obvio"}
                  {" pendiente"}
                </span>
                <div className="ml-auto flex items-center gap-2">
                  {/*
                    La base que tiene ASIGNADA en su ficha, que no es lo mismo
                    que dónde está ahora: la chapa de arriba dice dónde se le
                    ve, esto dice a qué base pertenece. Si no la tiene, no se
                    escribe nada: el aviso de la izquierda ya dice que la
                    delegación está pendiente.
                  */}
                  {(() => {
                    const base = v.delegacion_id ? nombreDelegacion.get(v.delegacion_id) : null;
                    if (base) {
                      return (
                        <span
                          className="text-[12px] text-slate-300"
                          title="Base asignada en la ficha del vehículo. No es dónde está ahora."
                        >
                          🏠 {base}
                        </span>
                      );
                    }
                    /*
                      Sin base: se dice POR QUÉ, que es lo que decide qué hacer
                      con él. Mientras el cálculo no haya llegado no se escribe
                      nada: un hueco es mejor que un motivo a medias.
                    */
                    const motivo = motivoSinBase(sinBase.get(v.id));
                    if (!motivo) return null;
                    return (
                      <span
                        className={`text-[12px] ${
                          motivo.clase === "propuesta" ? "text-emerald-300/80" : "text-slate-500"
                        }`}
                        title={motivo.detalle}
                      >
                        🏠 {motivo.texto}
                      </span>
                    );
                  })()}
                  {/*
                    Dónde está, en el mapa. Aquí es donde más falta hace: a
                    estos vehículos les falta la marca y el modelo, y para
                    ponérselos hay que IR A VERLOS. La chapa de al lado dice en
                    qué base, esto dice en qué punto exacto del patio.

                    Sin coordenada no hay botón, por lo mismo que en la ficha:
                    un mapa que señala el sitio equivocado manda a alguien a
                    buscar el camión donde no está.
                  */}
                  {(() => {
                    const pos = coordenadasDeVehiculo({
                      presencia: presencias.get(v.id),
                      webfleet: estados.get(v.id),
                    });
                    if (!pos) return null;
                    return (
                      <a
                        href={enlaceDeMapa(pos)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}${
                          pos.cuando
                            ? ` · posición del ${new Date(pos.cuando).toLocaleString("es-ES")}`
                            : ""
                        }`}
                        className="rounded border border-sky-600 px-2 py-1 text-[12px] font-bold text-sky-300 hover:bg-sky-500/10"
                      >
                        🗺 Mapa
                      </a>
                    );
                  })()}
                  <button
                    onClick={() => navigate(`/tyrecontrol/vehiculos/${v.id}`)}
                    className="rounded border border-slate-600 px-2 py-1 text-[12px] text-slate-200 hover:bg-slate-700"
                  >
                    Abrir ficha
                  </button>
                  <button
                    onClick={() => validar(v)}
                    disabled={validando === v.id}
                    className="rounded bg-emerald-600 px-2 py-1 text-[12px] font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {validando === v.id ? "…" : "Está bien"}
                  </button>
                  <button
                    onClick={() => setABorrar(v)}
                    disabled={borrando === v.id}
                    title="Borrarlo del todo. Solo si no tiene historial."
                    className="rounded border border-rose-700 px-2 py-1 text-[12px] font-bold text-rose-300 hover:bg-rose-500/10 disabled:opacity-50"
                  >
                    {borrando === v.id ? "…" : "Eliminar"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* KPIs (clicables para filtrar) */}
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {([
          ["en_base", "En base", kpis.en_base, "border-emerald-500/30", "🟢"],
          ["pend_base", "Pendientes en base", kpis.pend_base, "border-amber-500/30", "🔧"],
          ["venc_base", "Vencidas en base", kpis.venc_base, "border-rose-500/30", "⏰"],
          ["en_ruta", "En ruta", kpis.en_ruta, "border-amber-500/30", "🟠"],
          ["sin_conexion", "Sin conexión", kpis.sin_conexion, "border-slate-500/30", "⚪"],
        ] as [typeof fWebfleet, string, number, string, string][]).map(([k, label, val, br, icon]) => (
          <button key={k} onClick={() => setFWebfleet(fWebfleet === k ? "" : k)}
            className={`rounded-xl border ${br} bg-slate-800 p-3 text-left ${fWebfleet === k ? "ring-2 ring-sky-500" : ""}`}>
            <div className="text-2xl font-black text-slate-100">{val}</div>
            <div className="text-[11px] text-slate-400">{icon} {label}</div>
          </button>
        ))}
      </div>

      {/* Filtros */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input className={`${inputCls} max-w-[200px]`} placeholder="Buscar matrícula o nº unidad…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button
          onClick={alternarFijado}
          title={fijado
            ? "El filtro se mantiene al cambiar de pantalla y al recargar. Pulsa para soltarlo."
            : "Fija el filtro actual para trabajar solo con este cliente sin que se pierda al ir y volver."}
          className={`rounded-lg border px-2 py-1.5 text-[12px] font-bold ${
            fijado ? "border-amber-500 bg-amber-500/15 text-amber-300" : "border-slate-600 text-slate-300 hover:bg-slate-700"}`}>
          {fijado ? "🔒 Fijado" : "🔓 Fijar"}
        </button>
        <select className={`${inputCls} w-auto`} value={fDele} onChange={(e) => setFDele(e.target.value)}>
          <option value="">Todas las delegaciones</option>
          {delegaciones.filter((d) => !fEmpresa || d.empresa_id === fEmpresa).map((d) => <option key={d.id} value={d.id}>{d.nombre}</option>)}
        </select>
        <select className={`${inputCls} w-auto`} value={fTipo} onChange={(e) => setFTipo(e.target.value)}>
          <option value="">Todos los tipos</option>
          {tipos.map((t) => <option key={t.id} value={t.id}>{t.descripcion ?? t.nombre}</option>)}
        </select>
        <label
          className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300"
          title="Los vehículos dados de baja no se enseñan salvo que los pidas"
        >
          <input
            type="checkbox"
            className="h-3.5 w-3.5 accent-sky-500"
            checked={fEstado !== "activos"}
            onChange={(e) => setFEstado(e.target.checked ? "todos" : "activos")}
          />
          Ver también los de baja
        </label>
        {/*
          Fuera del mantenimiento integral: activos y en la telemática, pero
          sin revisiones y sin contar en los informes.
        */}
        <select
          value={fSeguimiento}
          onChange={(e) => setFSeguimiento(e.target.value as typeof fSeguimiento)}
          title="Los que están fuera del mantenimiento integral no cuentan para revisiones ni informes"
          className="rounded border border-slate-600 bg-slate-800 px-2 py-1 text-[12px] text-slate-200"
        >
          <option value="todos">Mantenimiento: todos</option>
          <option value="con">Solo con seguimiento</option>
          <option value="sin">Solo sin seguimiento</option>
        </select>
        <span className="text-xs text-slate-500">{visibles.length} vehículo(s)</span>
        {fijado && (
          <span className="text-[11px] text-amber-300">
            Filtro fijado · se mantiene al salir y volver
          </span>
        )}
      </div>

      <TableWrap>
        <thead className="bg-slate-900"><tr>
          {([
            ["empresa", "Empresa"], ["matricula", "Matrícula"], ["unidad", "Nº unidad"], ["delegacion", "Delegación"],
            ["marca", "Marca"], ["config", "Config."], ["medida", "Medida"], ["km", "Km"], ["revision", "Últ. revisión"],
          ] as [Columna, string][]).map(([col, label]) => (
            <th key={col} className={`${thCls} cursor-pointer select-none hover:text-slate-100`}
              onClick={() => ordenarPor(col)} title={`Ordenar por ${label.toLowerCase()}`}>
              {label}{orden.col === col && <span className="ml-1 text-sky-300">{orden.asc ? "▲" : "▼"}</span>}
            </th>
          ))}
          {/* La columna de telemática es donde se lee DÓNDE está el
              vehículo, así que es la que ordena por posición: no se agrupa
              por el texto de la chapa, sino por a dónde habría que ir. */}
          <th className={`${thCls} cursor-pointer select-none hover:text-slate-100`}
            onClick={() => ordenarPor("posicion")} title="Ordenar por dónde está: primero los que están en una base, juntos por base">
            Telemática{orden.col === "posicion" && <span className="ml-1 text-sky-300">{orden.asc ? "▲" : "▼"}</span>}
          </th>
          <th className={`${thCls} cursor-pointer select-none hover:text-slate-100`}
            onClick={() => ordenarPor("estado")} title="Ordenar por estado">
            Estado{orden.col === "estado" && <span className="ml-1 text-sky-300">{orden.asc ? "▲" : "▼"}</span>}
          </th>
          <th className={thCls}>Acciones</th>
        </tr></thead>
        <tbody>
          {loading ? <tr><td className={tdCls + " text-slate-500"} colSpan={12}>Cargando…</td></tr>
          : visibles.length === 0 ? <tr><td className={tdCls + " text-slate-500"} colSpan={12}>Sin vehículos.</td></tr>
          : visibles.map((v) => (
            <tr key={v.id} className={`border-t border-slate-700/60 ${revisarEnBase(v.id) ? "bg-amber-500/5" : ""}`}>
              <td className={tdCls + " text-slate-400"}>{v.empresa?.nombre ?? "—"}</td>
              <td className={tdCls + " font-bold"}>{v.matricula}</td>
              <td className={tdCls + " text-slate-400"}>{v.numero_unidad ?? "—"}</td>
              <td className={tdCls + " text-slate-400"}>{v.delegacion?.nombre ?? "—"}</td>
              <td className={tdCls + " text-slate-400"}>{v.marca ?? "—"}</td>
              <td className={tdCls + " text-slate-400"}>{v.config_ejes?.nombre ?? "—"}</td>
              <td className={tdCls + " text-slate-400"}>{v.medidas_por_eje ? "por eje" : (medidas.find((m) => m.id === v.medida_id)?.valor ?? "—")}</td>
              <td className={tdCls + " text-slate-400"}>{Number(v.km_actual).toLocaleString("es-ES")}</td>
              {(() => {
                // La fecha de la última revisión, en el color de su estado:
                // rojo si toca (vencida o nunca revisado), ámbar si está próxima.
                const r = revEstados.get(v.id);
                const f = r?.ultima_revision ? r.ultima_revision.slice(0, 10).split("-").reverse().join("/") : null;
                const cls = r?.estado === "vencida" || r?.estado === "sin_revision" ? "text-rose-300"
                  : r?.estado === "proxima" ? "text-amber-300" : "text-slate-300";
                const titulo = r ? [
                  r.proxima_revision ? `Próxima: ${r.proxima_revision.slice(0, 10).split("-").reverse().join("/")}` : "",
                  r.dias_vencido ? `${r.dias_vencido} días vencida` : "",
                  r.ultima_revision_por ? `Por ${r.ultima_revision_por}` : "",
                ].filter(Boolean).join(" · ") : "";
                return <td className={`${tdCls} whitespace-nowrap tabular-nums ${cls}`} title={titulo || undefined}>{f ?? "nunca"}</td>;
              })()}
              <td className={tdCls}>
                {(() => {
                  const est = estados.get(v.id);
                  const e = est?.estado ?? "sin_dispositivo";
                  const conectores = conectoresDe(v, telematicaPorVehiculo);
                  /*
                   * El estado de Webfleet solo se enseña si el vehículo ES de
                   * Webfleet.
                   *
                   * La sincronización de Webfleet recorre TODOS los vehículos
                   * activos de TODAS las empresas y escribe `sin_dispositivo`
                   * al que no tiene `webfleet_vehicle_id`. Eso llenaba la
                   * columna de «SIN WEBFLEET» en autobuses de Movertis, donde
                   * es verdad y no significa nada: no les falta un equipo, es
                   * que su equipo es de otro proveedor.
                   */
                  const esDeWebfleet = conectores.includes("webfleet");
                  // Para los demás, dónde está según el barrido del Hub, que
                  // sí sabe de cualquier proveedor.
                  const ubic = esDeWebfleet
                    ? null
                    : ubicacionDeVehiculo({ presencia: presencias.get(v.id) });
                  const enBase = e === "en_base" || e === "otra_base";
                  const revisar = enBase && esPendiente(v.id);
                  // Nombre de la base donde está (delegación detectada por Webfleet).
                  const baseNom = est?.delegacion?.nombre;
                  const enBaseTxt = `EN BASE${baseNom ? " " + baseNom.toUpperCase() : ""}`;
                  // Posición con más de 30 min (GPS dormido, típico aparcado en
                  // base): se sigue mostrando en base, con aviso de antigüedad.
                  const posAntigua = enBase && est?.pos_time != null
                    && Date.now() - new Date(est.pos_time).getTime() > 30 * 60 * 1000;
                  return (
                    <div className="flex flex-col items-start gap-1">
                      {/*
                        Qué telemática lleva. Antes esta columna solo sabía de
                        Webfleet y le decía «SIN WEBFLEET» a un autobús con
                        Movertis montado desde hace meses.
                      */}
                      <span
                        className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                          conectores.length
                            ? "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30"
                            : "bg-slate-700/40 text-slate-400 ring-1 ring-slate-600/40"
                        }`}
                      >
                        {etiquetaTelematica(conectores).toUpperCase()}
                      </span>
                      {/*
                        El estado de posición, que hoy solo lo da Webfleet. Va
                        aparte: es OTRA cosa que saber de quién es el equipo, y
                        cuando otro proveedor sepa darlo cabrá aquí igual.
                      */}
                      {/*
                        La ubicación de los que no son de Webfleet. No es un
                        botón: el detalle que abre el otro es de Webfleet y no
                        aplica aquí. Si no se sabe dónde está, no se pone nada:
                        la chapa de arriba ya dice de quién es el equipo.
                      */}
                      {ubic && ubic.tono !== "desconocido" && (
                        <span
                          className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                            ubic.tono === "base"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : ubic.tono === "ruta"
                                ? "bg-sky-500/15 text-sky-300"
                                : "bg-amber-500/15 text-amber-300"
                          }`}
                          title={ubic.detalle}
                        >
                          {ubic.texto.toUpperCase()}
                        </span>
                      )}
                      {est && esDeWebfleet && (
                        <button
                          onClick={() => setPopup({ v, est })}
                          className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${revisar ? "bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/60" : ESTADO_WEBFLEET_BADGE[e]}`}
                          title={posAntigua ? "Última posición con más de 30 min (GPS dormido) · Ver detalle" : "Ver detalle"}
                        >
                          {revisar
                            ? `🟢 ${enBaseTxt} · REVISAR`
                            : enBase
                              ? `${ESTADO_WEBFLEET_PUNTO[e]} ${enBaseTxt}${posAntigua ? " · POS. ANT." : ""}`
                              : `${ESTADO_WEBFLEET_PUNTO[e]} ${ESTADO_WEBFLEET_LABELS[e].toUpperCase()}${posAntigua ? " · POS. ANT." : ""}`}
                        </button>
                      )}
                    </div>
                  );
                })()}
              </td>
              <td className={tdCls}>
                <div className="flex flex-wrap items-center gap-1">
                  <Badge ok={v.activo}>{v.activo ? "Activo" : "Inactivo"}</Badge>
                  {v.en_seguimiento === false && (
                    <span
                      className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-300"
                      title={v.seguimiento_motivo ?? "Fuera del mantenimiento integral"}
                    >
                      Sin seguimiento
                    </span>
                  )}
                </div>
              </td>
              <td className={tdCls}>
                <div className="flex gap-2">
                  <button onClick={() => navigate(`/tyrecontrol/vehiculos/${v.id}`)} className="text-sky-300 hover:underline">Ficha</button>
                  {/* El mismo mapa que en la ficha y en el aviso de arriba: si
                      se sabe dónde está, se puede ir a verlo sin abrir nada. */}
                  {(() => {
                    const pos = coordenadasDeVehiculo({
                      presencia: presencias.get(v.id),
                      webfleet: estados.get(v.id),
                    });
                    if (!pos) return null;
                    return (
                      <a
                        href={enlaceDeMapa(pos)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}${
                          pos.cuando
                            ? ` · posición del ${new Date(pos.cuando).toLocaleString("es-ES")}`
                            : ""
                        }`}
                        className="text-sky-300 hover:underline"
                      >
                        Mapa
                      </a>
                    );
                  })()}
                  <button onClick={() => setEditando({ vehiculo: v })} className="text-slate-300 hover:underline">Editar</button>
                  <button onClick={async () => { await actualizarVehiculo(v.id, { activo: !v.activo }); await cargar(); }} className="text-amber-300 hover:underline">{v.activo ? "Desactivar" : "Activar"}</button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </TableWrap>

      {/*
        Confirmar el borrado. Se dice qué vehículo es y qué va a pasar, en
        vez de un «¿seguro?» que nadie lee: de la lista de pendientes, todas
        las matrículas se parecen.
      */}
      {baseHabitual && (
        <ModalBaseHabitual empresas={empresaActiva ? [empresaActiva] : []} empresaInicial={fEmpresa} onClose={() => setBaseHabitual(false)}
          onAsignado={(m) => { setMsg(m); void cargar(); }} />
      )}
      {aBorrar && (
        <Modal title="Eliminar vehículo" onClose={() => { setABorrar(null); setMotivoNoBorrado(null); }}
          footer={<div className="flex justify-end gap-2">
            <button onClick={() => { setABorrar(null); setMotivoNoBorrado(null); }} className="rounded-lg border border-slate-600 px-4 py-2 text-sm text-slate-200">
              {motivoNoBorrado ? "Cerrar" : "Cancelar"}
            </button>
            {/* Si ya se sabe que no se puede borrar, se retira el botón: dejarlo
                ahí solo invita a pulsarlo otra vez para el mismo resultado. */}
            {!motivoNoBorrado && (
              <button onClick={() => void eliminar(aBorrar)} disabled={borrando === aBorrar.id}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
                {borrando === aBorrar.id ? "Eliminando…" : "Eliminar de verdad"}
              </button>
            )}
          </div>}>
          {motivoNoBorrado && (
            <div className="mb-3 rounded-lg border border-amber-600/50 bg-amber-500/10 p-3">
              <div className="text-[12px] font-bold uppercase text-amber-300">No se puede eliminar</div>
              <div className="mt-1 text-sm text-amber-100">{motivoNoBorrado}</div>
              <div className="mt-2 text-[12px] text-amber-200/80">
                Darlo de baja deja de sacarlo en las listas y conserva la vida de sus neumáticos.
              </div>
              <button
                onClick={() => void darDeBaja(aBorrar)}
                disabled={borrando === aBorrar.id}
                className="mt-3 rounded-lg bg-amber-600 px-4 py-2 text-sm font-bold text-white hover:bg-amber-500 disabled:opacity-50"
              >
                {borrando === aBorrar.id ? "Dando de baja…" : `Dar de baja ${aBorrar.matricula}`}
              </button>
            </div>
          )}
          <div className="text-sm text-slate-200">
            Se va a borrar <span className="font-mono font-bold">{aBorrar.matricula}</span>
            {aBorrar.numero_unidad ? ` · unidad ${aBorrar.numero_unidad}` : ""} de{" "}
            {aBorrar.empresa?.nombre ?? "su empresa"}.
          </div>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-[12px] text-slate-400">
            <li>No tiene vuelta atrás.</li>
            <li>
              Solo se borra si no tiene <strong>nada</strong> detrás: ni revisiones, ni neumáticos
              montados, ni operaciones, ni intervenciones, ni incidencias. Si tiene algo, no se
              borra y se dice qué tiene.
            </li>
            <li>
              Para un vehículo que sí se ha usado, lo que toca es <strong>darlo de baja</strong>:
              deja de salir en las listas y conserva la vida de sus neumáticos.
            </li>
          </ul>
        </Modal>
      )}

      {editando && (
        <EditorVehiculo
          vehiculo={editando.vehiculo}
          matriculasExistentes={new Set(items.map((v) => v.matricula.toUpperCase()))}
          onClose={() => setEditando(null)}
          onGuardado={async () => { setMsg("✔ Guardado"); await cargar(); }}
        />
      )}

      {/* Popup de detalle del estado Webfleet */}
      {popup && (
        <Modal title={`Webfleet · ${popup.v.matricula}`} onClose={() => setPopup(null)}
          footer={<div className="flex justify-end"><button onClick={() => setPopup(null)} className="rounded-lg border border-slate-600 px-4 py-2 text-sm text-slate-200">Cerrar</button></div>}>
          <div className="mb-3">
            <span className={`rounded-full px-2.5 py-1 text-[12px] font-bold ${ESTADO_WEBFLEET_BADGE[popup.est.estado]}`}>
              {ESTADO_WEBFLEET_PUNTO[popup.est.estado]} {ESTADO_WEBFLEET_LABELS[popup.est.estado].toUpperCase()}
            </span>
          </div>
          <div className="grid gap-2 text-sm sm:grid-cols-2">
            {[
              ["Base detectada", popup.est.delegacion?.nombre ?? "—"],
              ["Hora de entrada", fechaHoraCorta(popup.est.entrada_base_at)],
              ["Tiempo en la base", popup.est.entrada_base_at ? duracionDesde(popup.est.entrada_base_at) : "—"],
              ["Última posición", popup.est.postext ?? (popup.est.lat != null ? `${popup.est.lat.toFixed(5)}, ${popup.est.lng?.toFixed(5)}` : "—")],
              ["Velocidad", popup.est.velocidad_kmh != null ? `${popup.est.velocidad_kmh} km/h` : "—"],
              ["Última actualización", fechaHoraCorta(popup.est.pos_time ?? popup.est.updated_at)],
            ].map(([l, val]) => (
              <div key={l as string} className="rounded-lg bg-slate-800 p-2">
                <div className="text-[10px] uppercase text-slate-500">{l}</div>
                <div className="text-slate-200">{val}</div>
              </div>
            ))}
          </div>
        </Modal>
      )}

    </div>
  );
}
