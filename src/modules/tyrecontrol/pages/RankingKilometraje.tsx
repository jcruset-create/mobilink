import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Download, Gauge, RefreshCw, ScanLine, Search, ShieldCheck, Star, TriangleAlert } from "lucide-react";
import {
  rankingKilometraje, rehacerHuecosVehiculo, revisarCoherencia,
  type Ranking, type VehiculoDelRanking,
} from "../services/kilometrajeMensual";
import { detalleDeMeses, listaDeMeses } from "../services/mesesEtiqueta";
import { useEmpresaActiva } from "../contexts/EmpresaActivaContext";
import { rutaConFiltros } from "../services/navegacionVolver";
import { vehiculosEnSeguimientoRendimiento } from "../services/rendimiento";
import { FaltaMigracion, frecuenciaCheckpoint } from "../services/data";
import {
  contarMarcas, descripcionDelFiltro, detalleCheckpoint, esHabitualDelCheckpoint, filtrarPorMarcas,
  SEMANAS_CHECKPOINT, textoCheckpoint, type Marcas, type PasoCheckpoint,
} from "../services/marcasDelRanking";
import ProbarMovertis from "../components/ProbarMovertis";
import ProbarRecorrido from "../components/ProbarRecorrido";
import { useOrdenColumnas } from "../hooks/useOrdenColumnas";
import { CabeceraOrden } from "../components/OrdenColumnas";

/**
 * Qué autobuses ruedan más, de más a menos.
 *
 * ── Por qué la columna «meses» no se puede esconder ─────────────────────────
 *
 * La cifra es la media mensual llevada a doce meses, no el total acumulado: si
 * se ordenara por total ganaría el vehículo con más meses sincronizados, no el
 * que más rueda. El precio de esa decisión es que una cifra hecha sobre tres
 * meses vale menos que una hecha sobre doce, y eso tiene que estar a la vista
 * en la propia fila, no en una nota al pie.
 *
 * ── «Sin datos» es una sección, no un cero ──────────────────────────────────
 *
 * Un vehículo activo sin ningún mes con dato casi nunca es un autobús que no
 * rueda: es uno que no está enlazado con el proveedor. Mezclarlo en la lista
 * con un 0 escondería trabajo de conciliación pendiente, así que va abajo y
 * con su nombre.
 *
 * ── La empresa es la ACTIVA de la sesión ───────────────────────────────────
 *
 * Esta pantalla tuvo su propio desplegable de empresa, y antes de eso se
 * quedaba clavada en la empresa DEL PERFIL: un super-admin la abría, veía los
 * dieciséis vehículos de prueba de su propia empresa y concluía que no había
 * datos. El desplegable arregló eso y trajo otro fallo del mismo tipo —el
 * peor: la pantalla no da error, contesta a otra pregunta—: sin nada en la
 * URL arrancaba en la PRIMERA empresa de la lista, fuera la que fuera.
 *
 * Ahora la empresa se elige una vez, al entrar en TyreControl, y se cambia en
 * la cabecera (`useEmpresaActiva`). Aquí no hay desplegable ni lista de
 * empresas: una pantalla que la resuelva por su cuenta vuelve a ser otra
 * elección que se puede quedar atrás.
 *
 * ── La estrella y el CheckPoint: dos marcas que no son kilómetros ──────────
 *
 * La ESTRELLA dorada dice que el vehículo tiene activo el seguimiento de
 * rendimiento (km por mm), el de la ficha. La columna CHECKPOINT dice en
 * cuántas de las últimas semanas pasó por el arco. Las dos se pueden filtrar,
 * solas o juntas, y qué significa cada una está en `marcasDelRanking.ts`.
 *
 * Se piden APARTE del ranking y cada una por su lado: si una falla, la lista
 * de kilómetros sale igual, sin esa marca y diciendo por qué. Un filtro cuya
 * marca no se ha podido leer no se aplica: enseñar la lista entera bajo un
 * botón encendido sería decir «estos son los que sigues» de todos.
 *
 * Aquí la estrella solo se ENSEÑA. Activar el seguimiento pide datos —desde
 * qué km, con qué mínimo— y eso vive en la ficha; tocar la estrella lleva
 * allí, al bloque de rendimiento.
 *
 * ── Los filtros viven en la URL ─────────────────────────────────────────────
 *
 * Porque desde aquí se entra a la ficha de un vehículo, y de la ficha se
 * vuelve. Si vivieran solo en memoria, «volver» traería la lista sin la
 * búsqueda ni los filtros, o sea otra lista. Con ellos en la URL, el botón de
 * volver devuelve exactamente lo que había. La empresa ya no hace falta que viaje: la lleva
 * la sesión, y un `?empresa=` de otra en un enlace pregunta antes de cambiar
 * (`ConEmpresaActiva`).
 *
 * Se escriben con `replace`, no con `push`: si cada letra tecleada en el
 * buscador dejara una entrada en el historial, volver atrás una vez desde la
 * ficha devolvería a la lista con media palabra escrita, y haría falta pulsar
 * «atrás» quince veces para salir de la pantalla.
 *
 * Los números salen del backend ya calculados, y de la misma función que la
 * ficha de cada vehículo. Aquí no se suma nada.
 */
export default function RankingKilometraje({ seguimiento = false }: {
  /** «Rendimiento (seguimiento)» del menú: la misma lista, solo con los vehículos en seguimiento. */
  seguimiento?: boolean;
} = {}) {
  const [datos, setDatos] = useState<Ranking | null>(null);
  const [error, setError] = useState("");
  const [cargando, setCargando] = useState(true);
  /* Se incrementa cuando una fila rehace sus meses: el ranking se vuelve a
     pedir entero, porque al cambiar un vehículo cambia la media de la flota
     y el puesto de los demás. */
  const [recarga, setRecarga] = useState(0);
  const [params, setParams] = useSearchParams();
  const { empresaId, empresa } = useEmpresaActiva();

  /**
   * Cambia un filtro de la URL dejando los demás como están.
   *
   * Un valor vacío lo quita en vez de dejar `?q=`, para que la dirección diga
   * solo lo que de verdad hay puesto.
   */
  const ponerFiltro = (clave: string, valor: string) =>
    setParams((p) => {
      const nuevo = new URLSearchParams(p);
      if (valor) nuevo.set(clave, valor);
      else nuevo.delete(clave);
      return nuevo;
    }, { replace: true });

  const busqueda = params.get("q") ?? "";
  const quiereSeguimiento = seguimiento || params.get("seg") === "1";
  const rutaLista = seguimiento ? "/tyrecontrol/rendimiento-seguimiento" : "/tyrecontrol/ranking-kilometraje";
  const nombreLista = seguimiento ? "Rendimiento (seguimiento)" : "Kilómetros por vehículo";
  const quiereCheckpoint = params.get("chk") === "1";

  /*
   * Las marcas. `null` es «todavía cargando», que no es lo mismo que «no hay
   * ninguna»: con el filtro puesto, lo primero enseña «Cargando…» y lo
   * segundo «ningún vehículo en seguimiento». Confundirlos hacía que la lista
   * dijera que no sigues a nadie durante el segundo que tarda en llegar.
   */
  const [seguidos, setSeguidos] = useState<Set<string> | null>(null);
  const [checkpoint, setCheckpoint] = useState<Map<string, PasoCheckpoint> | null>(null);
  const [falloSeguimiento, setFalloSeguimiento] = useState("");
  const [falloCheckpoint, setFalloCheckpoint] = useState<{ texto: string; migracion: boolean } | null>(null);

  useEffect(() => {
    if (!empresaId) return;
    let vivo = true;
    setSeguidos(null); setCheckpoint(null); setFalloSeguimiento(""); setFalloCheckpoint(null);
    vehiculosEnSeguimientoRendimiento(empresaId)
      .then((s) => { if (vivo) setSeguidos(s); })
      .catch((e) => { if (vivo) { setSeguidos(new Set()); setFalloSeguimiento(e?.message ?? "error desconocido"); } });
    frecuenciaCheckpoint(empresaId)
      .then((m) => { if (vivo) setCheckpoint(m); })
      .catch((e) => {
        if (!vivo) return;
        setCheckpoint(new Map());
        setFalloCheckpoint({ texto: e?.message ?? "error desconocido", migracion: e instanceof FaltaMigracion });
      });
    return () => { vivo = false; };
  }, [empresaId]);

  const marcas = useMemo<Marcas>(
    () => ({ seguidos: seguidos ?? new Set(), checkpoint: checkpoint ?? new Map() }),
    [seguidos, checkpoint],
  );
  // Un filtro solo se aplica si su marca se ha podido leer. Ver la cabecera.
  const soloSeguimiento = quiereSeguimiento && !falloSeguimiento;
  // El del arco, además, solo si la empresa tiene arco: sin ninguna pasada no
  // hay columna ni botón, y un `?chk=1` heredado dejaría la lista en blanco.
  const hayCheckpoint = (checkpoint?.size ?? 0) > 0;
  const soloCheckpoint = quiereCheckpoint && (checkpoint === null || hayCheckpoint);
  /** Hay un filtro puesto cuya marca aún no ha llegado: no se sabe qué enseñar. */
  const esperandoMarcas = (soloSeguimiento && seguidos === null) || (soloCheckpoint && checkpoint === null);
  const filtroDeMarcas = descripcionDelFiltro({ soloSeguimiento, soloCheckpoint });

  const [revisando, setRevisando] = useState(false);
  const [avisoRevision, setAvisoRevision] = useState("");

  // Se incrementa cuando una fila rehace sus meses: el ranking se vuelve a
  // pedir entero porque la media de la flota también se mueve.
  useEffect(() => {
    if (!empresaId) return;
    let vivo = true;
    setCargando(true);
    (async () => {
      try {
        const r = await rankingKilometraje(empresaId);
        if (vivo) { setDatos(r); setError(""); }
      } catch (e: any) {
        if (vivo) { setError(e?.message ?? "No se pudo cargar el ranking"); setDatos(null); }
      } finally {
        if (vivo) setCargando(false);
      }
    })();
    return () => { vivo = false; };
  }, [empresaId, recarga]);

  const filtrados = useMemo(
    () => (datos ? filtrarPorMarcas(datos.vehiculos, { q: busqueda, soloSeguimiento, soloCheckpoint }, marcas) : []),
    [datos, busqueda, soloSeguimiento, soloCheckpoint, marcas],
  );

  /*
   * Los que no tienen ningún kilómetro pasan por los MISMOS filtros (menos la
   * búsqueda, que esa caja nunca ha obedecido). Con «en seguimiento» puesto,
   * lo que queda abajo son los que sigues y no tienen km: sin kilómetros no
   * hay rendimiento que calcular, así que son justo los que hay que ver.
   */
  const sinDatosVisibles = useMemo(
    () => (datos ? filtrarPorMarcas(datos.sinDatos, { q: "", soloSeguimiento, soloCheckpoint }, marcas) : []),
    [datos, soloSeguimiento, soloCheckpoint, marcas],
  );

  // Los números de los botones: sobre TODO lo que enseña la pantalla, con
  // kilómetros o sin ellos, para que el botón no diga 6 y luego salgan 5.
  const cuenta = useMemo(
    () => contarMarcas(datos ? [...datos.vehiculos, ...datos.sinDatos] : [], marcas),
    [datos, marcas],
  );

  // Tocar «Matrícula» o «Unidad» reordena lo que se ve; el puesto no cambia.
  const orden = useOrdenColumnas(filtrados, { matricula: (v) => v.matricula, unidad: (v) => v.numeroUnidad });

  const nombreEmpresa = empresa?.nombre ?? "";

  /*
   * La dirección EXACTA de esta lista, tal y como está ahora mismo. Viaja con
   * el enlace de cada matrícula para que el botón «volver» de la ficha traiga
   * de vuelta lo que se dejó —la misma búsqueda— y no una lista parecida. La
   * empresa NO va: si se cambia en la cabecera estando en la ficha, «volver»
   * con la antigua en la dirección saltaría con el aviso de «este enlace es
   * de otra empresa» por un enlace que hemos fabricado nosotros.
   */
  const volverAqui = rutaConFiltros(rutaLista, {
    q: busqueda, seg: quiereSeguimiento && !seguimiento ? "1" : "", chk: quiereCheckpoint ? "1" : "",
  });

  /**
   * Revisar coherencia: primero se cuenta, se enseña el número y solo entonces
   * se confirma. Descartar filas del histórico no es algo que deba pasar por
   * pulsar un botón sin saber cuántas son.
   */
  async function revisar() {
    setRevisando(true);
    setAvisoRevision("");
    setError("");
    try {
      const previa = await revisarCoherencia({ empresaId, aplicar: false });
      if (previa.filas === 0) {
        setAvisoRevision("Ningún mes guardado contradice a su odómetro. No hay nada que descartar.");
        return;
      }
      const peor = previa.muestra[0];
      const detalle = peor
        ? `\n\nLa peor: unidad ${peor.externalCode}, ${peor.year}-${String(peor.month).padStart(2, "0")}, ` +
          `${Math.round(peor.km).toLocaleString("es-ES")} km con el odómetro avanzando ` +
          `${Math.round(peor.avance).toLocaleString("es-ES")}.`
        : "";
      if (!confirm(
        `${previa.filas} meses de ${previa.vehiculos} vehículos dicen una distancia imposible: más del doble ` +
        `de lo que avanzó su odómetro en ese mismo mes.${detalle}\n\n` +
        "Se descartarán esas distancias. Los odómetros y el resto de meses no se tocan, y esos meses " +
        "quedarán marcados para volver a pedirse.\n\n¿Seguir?",
      )) return;

      const r = await revisarCoherencia({ empresaId, aplicar: true });
      setAvisoRevision(`Descartados ${r.filas} meses de ${r.vehiculos} vehículos.`);
      setDatos(await rankingKilometraje(empresaId));
    } catch (e: any) {
      setError(e?.message ?? "No se pudo revisar la coherencia");
    } finally {
      setRevisando(false);
    }
  }

  function exportar() {
    if (!datos) return;
    // Los meses van con nombre y no solo contados: un CSV con «2» obliga a
    // volver a la pantalla para saber de qué dos meses habla.
    const mesesCsv = (ms: Array<{ year: number; month: number }>) =>
      ms.map((m) => `${m.year}-${String(m.month).padStart(2, "0")}`).join(" ");
    // Las marcas van al final, para no mover las columnas de quien ya tenga
    // una hoja hecha sobre este fichero. El CSV lleva SIEMPRE la flota entera,
    // con filtros o sin ellos: con estas columnas se filtra en la hoja.
    const cab = "puesto;matricula;unidad;km_anual;meses;km_anio_actual;meses_del_anio;"
      + "meses_sin_dato;cuales_sin_dato;meses_con_error;cuales_con_error;"
      + "en_seguimiento;checkpoint_semanas;checkpoint_semanas_con_informe;checkpoint_habitual;checkpoint_ultima";
    // En cuántas semanas midió el arco es un dato de la EMPRESA, el mismo en
    // todas las filas: va también en las del que no ha pasado, para que «0»
    // se lea «0 de 12» y no «0 de no se sabe».
    const semanasInforme = [...marcas.checkpoint.values()][0]?.semanasInforme ?? "";
    const filas = datos.vehiculos.map((v, i) => {
      const paso = marcas.checkpoint.get(v.vehiculoId);
      return [i + 1, v.matricula ?? "", v.numeroUnidad ?? "", v.kmAnual ?? "", v.meses,
       v.kmAnioActual, v.mesesDelAnio,
       v.mesesSinDato, mesesCsv(v.mesesSinDatoDetalle ?? []),
       v.mesesConError, mesesCsv(v.mesesConErrorDetalle ?? []),
       // Vacío, y no «no», cuando la marca no se ha podido leer: un «no» que
       // en realidad es «no lo sé» acaba en una decisión.
       falloSeguimiento ? "" : (marcas.seguidos.has(v.vehiculoId) ? "si" : "no"),
       paso?.semanas ?? (falloCheckpoint ? "" : 0), paso?.semanasInforme ?? semanasInforme,
       falloCheckpoint ? "" : (esHabitualDelCheckpoint(paso) ? "si" : "no"),
       paso?.ultima ? paso.ultima.slice(0, 10) : ""].join(";");
    });
    const csv = [cab, ...filas].join("\n");
    const url = URL.createObjectURL(new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    // La empresa va en el nombre del fichero: dos CSV de dos clientes en la
    // carpeta de descargas son indistinguibles sin ella.
    const suf = nombreEmpresa ? `-${nombreEmpresa.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` : "";
    a.download = `kilometros-por-vehiculo${suf}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const num = (n: number | null | undefined) =>
    n == null ? "—" : `${Math.round(n).toLocaleString("es-ES")}`;

  // Diez columnas, y once cuando la empresa tiene arco.
  const columnas = hayCheckpoint ? 11 : 10;

  return (
    <div className="p-4 text-slate-200">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="flex items-center gap-2 text-lg font-bold">
          {seguimiento
            ? <><Star className="h-5 w-5 fill-amber-400 text-amber-400" /> Rendimiento (seguimiento)</>
            : <><Gauge className="h-5 w-5" /> Kilómetros por vehículo</>}
        </h1>
        {datos && !cargando && (
          <span className="text-xs text-slate-400">
            {filtroDeMarcas && !esperandoMarcas
              ? (
                <>
                  <b className="text-amber-300">{filtrados.length} de {datos.totales.vehiculosConDato} vehículos con dato</b>
                  {" "}· solo {filtroDeMarcas}
                </>
              )
              : (
                <>
                  {datos.totales.vehiculosConDato} vehículos con dato
                  {datos.totales.kmAnualMedio != null && <> · media {num(datos.totales.kmAnualMedio)} km/año</>}
                  {cuenta.seguidos > 0 && (
                    <span className="whitespace-nowrap font-bold text-amber-300">
                      {" "}· <Star aria-hidden className="inline h-3 w-3 -translate-y-px fill-amber-400 text-amber-400" /> {cuenta.seguidos} en seguimiento
                    </span>
                  )}
                </>
              )}
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {/*
            Los dos filtros de marcas. Son botones de dos estados y no un
            desplegable: se pueden poner los dos a la vez, y cada uno dice
            cuántos hay antes de pulsarlo.
          */}
          <button
            type="button"
            aria-pressed={soloSeguimiento}
            onClick={() => ponerFiltro("seg", quiereSeguimiento ? "" : "1")}
            // En «Rendimiento (seguimiento)» el filtro va fijo: es lo que es esa pantalla.
            disabled={!!falloSeguimiento || seguimiento}
            title={falloSeguimiento
              ? `No se ha podido leer el seguimiento: ${falloSeguimiento}`
              : "Solo los vehículos con el seguimiento de rendimiento activo. Se activa en la ficha del vehículo"}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold disabled:opacity-40 ${
              soloSeguimiento
                ? "border-amber-500 bg-amber-500/15 text-amber-200"
                : "border-amber-700 text-amber-300 hover:bg-amber-500/10"
            }`}
          >
            <Star aria-hidden className={`h-3.5 w-3.5 text-amber-400 ${soloSeguimiento ? "fill-amber-400" : ""}`} />
            En seguimiento
            <span className={`rounded-full px-1.5 text-[11px] ${soloSeguimiento ? "bg-amber-400 text-amber-950" : "bg-amber-500/15 text-amber-200"}`}>
              {seguidos === null ? "…" : cuenta.seguidos}
            </span>
          </button>
          {hayCheckpoint && (
            <button
              type="button"
              aria-pressed={soloCheckpoint}
              onClick={() => ponerFiltro("chk", quiereCheckpoint ? "" : "1")}
              title={`Solo los que pasaron por el arco en al menos la mitad de las semanas en que midió (últimas ${SEMANAS_CHECKPOINT})`}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold ${
                soloCheckpoint
                  ? "border-sky-500 bg-sky-500/15 text-sky-200"
                  : "border-sky-700 text-sky-300 hover:bg-sky-500/10"
              }`}
            >
              <ScanLine aria-hidden className="h-3.5 w-3.5" />
              CheckPoint habitual
              <span className={`rounded-full px-1.5 text-[11px] ${soloCheckpoint ? "bg-sky-400 text-sky-950" : "bg-sky-500/15 text-sky-200"}`}>
                {cuenta.habituales}
              </span>
            </button>
          )}
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              value={busqueda}
              onChange={(e) => ponerFiltro("q", e.target.value)}
              placeholder="Matrícula o unidad"
              className="rounded-lg border border-slate-600 bg-slate-900 py-1.5 pl-7 pr-2 text-xs text-slate-200"
            />
          </div>
          <button
            onClick={() => void revisar()}
            disabled={revisando || !empresaId}
            title="Descarta los meses cuya distancia contradice a su propio odómetro"
            className="flex items-center gap-1 rounded-lg border border-slate-600 px-3 py-1.5 text-xs font-bold text-slate-300 hover:bg-slate-700/40 disabled:opacity-40"
          >
            <ShieldCheck className="h-3.5 w-3.5" /> {revisando ? "Revisando…" : "Revisar coherencia"}
          </button>
          <button
            onClick={exportar}
            disabled={!datos?.vehiculos.length}
            className="flex items-center gap-1 rounded-lg border border-sky-600 px-3 py-1.5 text-xs font-bold text-sky-300 hover:bg-sky-500/10 disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </button>
        </div>
      </div>

      {error && <div className="mb-3 rounded-lg bg-red-500/10 p-3 text-sm text-red-300">{error}</div>}
      {avisoRevision && <div className="mb-3 rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-300">{avisoRevision}</div>}
      {/* Una marca que no se ha podido leer se dice, y la lista sigue. */}
      {falloSeguimiento && (
        <div className="mb-3 rounded-lg border border-amber-700/50 bg-amber-500/5 p-2.5 text-xs text-amber-200">
          No se ha podido leer qué vehículos están en seguimiento, así que no se enseña la estrella: {falloSeguimiento}
        </div>
      )}
      {falloCheckpoint && (
        <div className="mb-3 rounded-lg border border-amber-700/50 bg-amber-500/5 p-2.5 text-xs text-amber-200">
          {falloCheckpoint.migracion
            ? <>El paso por el CheckPoint no se puede enseñar todavía: {falloCheckpoint.texto}.</>
            : <>No se ha podido leer el paso por el CheckPoint, así que no se enseña esa columna: {falloCheckpoint.texto}</>}
        </div>
      )}
      {cargando && <div className="text-sm text-slate-400">Cargando…</div>}

      {datos && !cargando && (
        <>
          <div className="overflow-x-auto rounded-2xl border border-slate-700">
            <table className="w-full text-xs">
              <thead className="bg-slate-800 text-slate-400">
                <tr>
                  <th className="px-3 py-2 text-right">#</th>
                  <th className="px-1 py-2 text-center" title="En seguimiento de rendimiento">
                    <Star role="img" aria-label="En seguimiento" className={`inline h-3.5 w-3.5 ${soloSeguimiento ? "fill-amber-400 text-amber-400" : "fill-slate-500 text-slate-500"}`} />
                  </th>
                  <th className="px-3 py-2 text-left"><CabeceraOrden col="matricula" orden={orden}>Matrícula</CabeceraOrden></th>
                  <th className="px-3 py-2 text-left"><CabeceraOrden col="unidad" orden={orden}>Unidad</CabeceraOrden></th>
                  <th className="px-3 py-2 text-right">km / año</th>
                  {/* La columna que impide que la cifra engañe. Ver la cabecera. */}
                  <th className="px-3 py-2 text-right">sobre</th>
                  <th className="px-3 py-2 text-right">Año en curso</th>
                  <th className="px-3 py-2 text-right">Mes actual</th>
                  {hayCheckpoint && (
                    <th className="px-3 py-2 text-left"
                        title={`En cuántas semanas pasó por el arco, de las que el arco midió a alguien (últimas ${SEMANAS_CHECKPOINT})`}>
                      CheckPoint
                    </th>
                  )}
                  <th className="px-3 py-2 text-left">Huecos</th>
                  <th className="px-3 py-2 text-right"></th>
                </tr>
              </thead>
              <tbody>
                {/* El puesto es el del ranking completo, no el de la lista
                    filtrada: buscar una matrícula no puede cambiar en qué
                    posición va ese autobús. */}
                {!esperandoMarcas && orden.filas.map((v) => (
                  <Fila key={v.vehiculoId} v={v} puesto={datos.vehiculos.indexOf(v) + 1} num={num}
                        empresaId={empresaId} volverAqui={volverAqui} volverEtiqueta={nombreLista}
                        seguido={marcas.seguidos.has(v.vehiculoId)}
                        paso={hayCheckpoint ? (marcas.checkpoint.get(v.vehiculoId) ?? null) : undefined}
                        onRehecho={() => setRecarga((n) => n + 1)} />
                ))}
                {esperandoMarcas && (
                  <tr><td colSpan={columnas} className="px-3 py-6 text-center text-slate-400">Cargando…</td></tr>
                )}
                {!esperandoMarcas && filtrados.length === 0 && (
                  <tr><td colSpan={columnas} className="px-3 py-6 text-center text-slate-400">
                    {vacio({
                      filtroDeMarcas: descripcionDelFiltro({ soloSeguimiento, soloCheckpoint }, 1),
                      soloSeguimiento, busqueda, nombreEmpresa,
                    })}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>

          {!esperandoMarcas && sinDatosVisibles.length > 0 && (
            <div className="mt-4 rounded-2xl border border-amber-700/50 bg-amber-500/5 p-3 text-xs">
              <div className="mb-2 flex items-center gap-2 font-bold text-amber-300">
                <TriangleAlert className="h-4 w-4" />
                {filtroDeMarcas
                  ? `${sinDatosVisibles.length} ${descripcionDelFiltro({ soloSeguimiento, soloCheckpoint }, sinDatosVisibles.length)} sin ningún kilómetro`
                  : `${sinDatosVisibles.length} vehículos activos sin ningún kilómetro`}
              </div>
              <p className="mb-2 text-slate-400">
                {soloSeguimiento && <>Sin kilómetros no se puede calcular su rendimiento. </>}
                No es que no rueden: casi siempre es que no están enlazados con la telemática, o que su
                mes todavía no se ha sincronizado. Se enlazan desde Conciliación telemática.
              </p>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-slate-300">
                {sinDatosVisibles.map((v) => (
                  <span key={v.vehiculoId} className="whitespace-nowrap">
                    {marcas.seguidos.has(v.vehiculoId) && (
                      <Star role="img" aria-label="En seguimiento" className="mr-1 inline h-3 w-3 -translate-y-px fill-amber-400 text-amber-400" />
                    )}
                    {v.matricula ?? v.numeroUnidad ?? v.vehiculoId}
                  </span>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Qué decir cuando la lista sale vacía. Con un filtro de marcas puesto, la
 * frase explica cómo se llega a tener alguno: «ninguno» a secas deja sin
 * saber si es que no hay o que el filtro no va.
 */
function vacio({ filtroDeMarcas, soloSeguimiento, busqueda, nombreEmpresa }: {
  /** En singular: va detrás de «Ningún vehículo». */
  filtroDeMarcas: string; soloSeguimiento: boolean; busqueda: string; nombreEmpresa: string;
}): string {
  const donde = nombreEmpresa ? ` en ${nombreEmpresa}` : "";
  if (filtroDeMarcas) {
    const conBusqueda = busqueda.trim() ? " con esa matrícula o unidad" : "";
    return `Ningún vehículo ${filtroDeMarcas}${conBusqueda}${donde}.`
      + (soloSeguimiento ? " El seguimiento se activa en la ficha del vehículo, con «★ Seguir rendimiento»." : "");
  }
  if (busqueda) return "Ningún vehículo con esa matrícula o unidad.";
  return `Todavía no hay kilómetros sincronizados${donde}.`;
}

function Fila({ v, puesto, num, empresaId, volverAqui, volverEtiqueta, seguido, paso, onRehecho }: {
  v: VehiculoDelRanking;
  puesto: number;
  num: (n: number | null | undefined) => string;
  empresaId: string;
  /** Dónde vuelve la ficha del vehículo. Ver la cabecera del fichero. */
  volverAqui: string;
  volverEtiqueta: string;
  /** Tiene activo el seguimiento de rendimiento: lleva la estrella. */
  seguido: boolean;
  /** Su paso por el arco. `null` = no ha pasado; `undefined` = la empresa no tiene arco y no hay columna. */
  paso: PasoCheckpoint | null | undefined;
  onRehecho: () => void;
}) {
  const [rehaciendo, setRehaciendo] = useState(false);
  const [aviso, setAviso] = useState("");
  const [probar, setProbar] = useState(false);
  const [recorrido, setRecorrido] = useState(false);
  const huecosConocidos = v.mesesSinDato + v.mesesConError;

  /*
   * Rehacer SOLO los meses que le faltan a este vehículo.
   *
   * Qué meses son lo decide el servidor leyendo sus filas: aquí no se manda
   * una lista, así que no se puede mandar mal. Y si no falta ninguno, el
   * servidor contesta sin llamar al proveedor: pulsar dos veces no cuesta
   * una petición de más.
   */
  async function rehacer() {
    setRehaciendo(true); setAviso("");
    try {
      const r = await rehacerHuecosVehiculo({ vehiculoId: v.vehiculoId, empresaId });
      if (r.pedidos === 0) {
        setAviso("No le falta ningún mes");
      } else {
        const partes = [
          r.porClase.error ? `${r.porClase.error} con error` : "",
          r.porClase.sin_dato ? `${r.porClase.sin_dato} sin dato` : "",
          r.porClase.ausente ? `${r.porClase.ausente} sin pedir` : "",
        ].filter(Boolean);
        setAviso(`Pedidos ${r.pedidos} meses (${partes.join(", ")})`);
        onRehecho();
      }
    } catch (e: unknown) {
      setAviso(e instanceof Error && e.message ? e.message : "No se ha podido rehacer");
    } finally {
      setRehaciendo(false);
    }
  }

  // Pocos meses detrás de la cifra: se avisa en la propia fila, en vez de
  // dejar que un 96.000 sobre dos meses parezca lo mismo que sobre doce.
  const flojo = v.meses < 3;
  return (
    <tr className={`border-t border-slate-800 hover:bg-slate-800/40 ${seguido ? "bg-amber-500/[0.04]" : ""}`}>
      <td className="px-3 py-1.5 text-right text-slate-500">{puesto}</td>
      {/*
        La estrella lleva al bloque de rendimiento de la ficha, que es donde
        se ve —y se quita— el seguimiento. Aquí solo se enseña.
      */}
      <td className="px-1 py-1.5 text-center">
        {seguido && (
          <Link
            to={`/tyrecontrol/vehiculos/${v.vehiculoId}`}
            state={{ volverA: volverAqui, volverEtiqueta, irA: "rendimiento" }}
            title="En seguimiento de rendimiento. Abrir sus km por mm"
            aria-label={`${v.matricula ?? "Vehículo"} en seguimiento: ver su rendimiento`}
            className="inline-flex rounded p-0.5 hover:bg-amber-500/15"
          >
            <Star aria-hidden className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
          </Link>
        )}
      </td>
      {/*
        La matrícula abre la ficha del vehículo, y se lleva de dónde viene:
        así el botón de volver de la ficha devuelve a ESTA lista y no al
        listado general de vehículos.
      */}
      <td className="px-3 py-1.5 font-bold">
        {v.matricula
          ? (
            <Link
              to={`/tyrecontrol/vehiculos/${v.vehiculoId}`}
              state={{ volverA: volverAqui, volverEtiqueta }}
              className="text-sky-300 hover:underline"
              title="Abrir la ficha del vehículo"
            >
              {v.matricula}
            </Link>
          )
          : "—"}
      </td>
      <td className="px-3 py-1.5 text-slate-400">{v.numeroUnidad ?? "—"}</td>
      <td className="px-3 py-1.5 text-right font-bold">{num(v.kmAnual)}</td>
      <td className={`px-3 py-1.5 text-right ${flojo ? "text-amber-300" : "text-slate-400"}`}>
        {v.meses} {v.meses === 1 ? "mes" : "meses"}
      </td>
      <td className="px-3 py-1.5 text-right text-slate-300">
        {num(v.kmAnioActual)} <span className="text-slate-500">({v.mesesDelAnio})</span>
      </td>
      <td className="px-3 py-1.5 text-right text-slate-400">{num(v.kmMesActual)}</td>
      {/*
        El número va siempre; el color solo dice si eso es «habitual». Un
        autobús con «2 de 12» ha pasado, y esconderlo tras un guion lo
        igualaría al que no ha pasado nunca.
      */}
      {paso !== undefined && (
        <td className="whitespace-nowrap px-3 py-1.5" title={detalleCheckpoint(paso)}>
          {textoCheckpoint(paso) == null
            ? <span className="text-slate-500">—</span>
            : esHabitualDelCheckpoint(paso)
              ? <span className="rounded-full bg-sky-500/15 px-2 py-0.5 font-bold text-sky-300">{textoCheckpoint(paso)}</span>
              : <span className="text-slate-400">{textoCheckpoint(paso)}</span>}
        </td>
      )}
      {/*
        Qué meses, no solo cuántos.

        «1 con error» alarma y no se puede arreglar: para arreglarlo hay que
        saber de qué mes se trata —no es lo mismo uno de hace un año, ya
        cerrado, que el del mes pasado— y qué contestó el proveedor. El mes
        va en la celda y el motivo en el título, que es donde cabe.
      */}
      <td className="px-3 py-1.5 text-slate-400">
        {v.mesesSinDato > 0 && (
          <span className="mr-2" title={detalleDeMeses(v.mesesSinDatoDetalle ?? [])}>
            {v.mesesSinDato} sin dato
            {(v.mesesSinDatoDetalle?.length ?? 0) > 0 && (
              <span className="ml-1 capitalize text-slate-500">· {listaDeMeses(v.mesesSinDatoDetalle)}</span>
            )}
          </span>
        )}
        {v.mesesConError > 0 && (
          <span
            className="text-amber-300"
            title={detalleDeMeses(v.mesesConErrorDetalle ?? []) || "El proveedor no dijo por qué"}
          >
            {v.mesesConError} con error
            {(v.mesesConErrorDetalle?.length ?? 0) > 0 && (
              <span className="ml-1 capitalize text-amber-200/70">· {listaDeMeses(v.mesesConErrorDetalle)}</span>
            )}
          </span>
        )}
        {v.mesesSinDato === 0 && v.mesesConError === 0 && "—"}
      </td>
      {/*
        El botón de la fila: rehace los meses que le faltan A ESTE vehículo y
        a ninguno más. Las dos alternativas no servían: el relleno recorre la
        flota entera y tarda horas, y pedir un rango a mano arrastra meses que
        ya están bien, que es cupo del proveedor gastado en vano.
      */}
      <td className="px-3 py-1.5 text-right">
        <div className="flex items-center justify-end gap-2">
          {aviso && <span className="text-[11px] text-slate-400">{aviso}</span>}
          <button
            onClick={() => void rehacer()}
            disabled={rehaciendo || !empresaId}
            title={huecosConocidos > 0
              ? "Vuelve a pedir al proveedor solo los meses que le faltan a este vehículo"
              : "Vuelve a pedir los meses que le falten. Si no falta ninguno, no se llama al proveedor"}
            className={`rounded-lg border px-2 py-1 text-[11px] font-bold disabled:opacity-40 ${
              huecosConocidos > 0
                ? "border-amber-500 text-amber-300 hover:bg-amber-500/10"
                : "border-slate-600 text-slate-400 hover:bg-slate-700/40"
            }`}
          >
            <RefreshCw className={`inline h-3 w-3 ${rehaciendo ? "animate-spin" : ""}`} />
            <span className="ml-1">{rehaciendo ? "Pidiendo…" : "Rehacer"}</span>
          </button>
          {/* Prueba de diagnóstico: varias ventanas y una unidad de control. No guarda nada. */}
          <button
            onClick={() => setProbar(true)}
            disabled={!empresaId}
            title="Prueba a Movertis con varias ventanas de fechas para ver qué falla. No guarda nada"
            className="rounded-lg border border-slate-600 px-2 py-1 text-[11px] font-bold text-slate-300 hover:bg-slate-700/40 disabled:opacity-40"
          >
            🔬 Probar
          </button>
          <button
            onClick={() => setRecorrido(true)}
            disabled={!empresaId}
            title="Los puntos GPS de un día en el mapa: ¿bastan para saber por qué carretera va? No guarda nada"
            className="rounded-lg border border-slate-600 px-2 py-1 text-[11px] font-bold text-slate-300 hover:bg-slate-700/40 disabled:opacity-40"
          >
            🗺 Recorrido
          </button>
        </div>
        {recorrido && (
          <ProbarRecorrido vehiculoId={v.vehiculoId} matricula={v.matricula ?? null} empresaId={empresaId} onClose={() => setRecorrido(false)} />
        )}
        {probar && (
          <ProbarMovertis
            vehiculoId={v.vehiculoId}
            matricula={v.matricula ?? null}
            empresaId={empresaId}
            mesesConError={v.mesesConErrorDetalle}
            onClose={() => setProbar(false)}
          />
        )}
      </td>
    </tr>
  );
}
