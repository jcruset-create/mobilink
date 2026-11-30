/**
 * Vehículos en bases.
 *
 * Contesta la pregunta del taller: «¿a quién puedo revisar ahora sin sacarlo de
 * servicio?». Lo calcula el barrido de telemática del backend cada diez minutos
 * —una llamada al proveedor para toda la flota— y aquí solo se enseña.
 *
 * ── Lo que la pantalla NO hace, a propósito ─────────────────────────────────
 *
 * No es un mapa ni un seguimiento. La posición se compara con las geo-zonas de
 * las delegaciones y lo que se guarda es «dentro de la base X» o «fuera»; sirve
 * para organizar revisiones, no para saber por dónde va un conductor.
 *
 * ── Por qué se enseña siempre cuándo se barrió ──────────────────────────────
 *
 * Porque un estado de hace veinte minutos es útil y ese mismo estado
 * presentado como «ahora» es engañoso. Y por lo mismo, los de posición antigua
 * van en su propio apartado: en esta flota una quinta parte de los equipos
 * lleva más de un día sin emitir, y decir que esos autobuses no están en la
 * base sería afirmar algo que nadie ha comprobado.
 *
 * ── Los pendientes se reparten en TRES cuadros, y la suma cuadra ────────────
 *
 * En base, fuera de base y de ubicación desconocida. Con solo el primero, los
 * 98 de la base parecían todo el trabajo atrasado cuando son una fracción:
 * hay varias veces más circulando. Y sin el tercero la resta no daría, porque
 * los de posición antigua no caen en ninguno de los dos primeros y
 * desaparecerían sin que nadie los viera. Hay una prueba que fija justo eso:
 * los tres juntos son exactamente todos los pendientes, sin repetir ni perder.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { HelpCircle, Map as IconoMapa, MapPin, Printer, RefreshCw, Route, Truck } from "lucide-react";

import { abrirPendientesEnBasePdf, listarRevisionEstado } from "../services/data";
import { useEmpresaActiva } from "../contexts/EmpresaActivaContext";
import MapaBaseModal from "../components/MapaBaseModal";
import { pinesDeLaBase, posicionUtil } from "../services/mapaBase";
import {
  ETIQUETA_PRESENCIA,
  barrerBases,
  listarPresenciaBases,
  type EstadoPresencia,
  type PresenciaBases,
  type VehiculoPresencia,
} from "../services/presenciaBases";
import {
  agruparPorBase,
  desde,
  distanciaCorta,
  fechaCorta,
  dormidosPorBase,
  minutosEnPalabras,
  quienRevisó,
  revisablesEnBase,
  revisablesFueraDeBase,
  revisablesSinUbicacion,
  sinPeriodicidad,
  sinPeriodicidadEnBase,
  revisablesPorBase,
  tieneRevisionPendiente,
  velocidadCorta,
} from "../services/presenciaVista";
import type { RevisionEstado } from "../types";
import { ESTADO_PERIODICIDAD_LABELS } from "../types";

const TONO: Record<EstadoPresencia, string> = {
  IN_BASE: "text-emerald-300",
  STALE_POSITION: "text-amber-300",
  OUTSIDE_BASES: "text-slate-300",
  NO_POSITION: "text-slate-400",
  INVALID_POSITION: "text-rose-300",
};

export default function VehiculosEnBases() {
  const navigate = useNavigate();
  // La empresa es la activa de la sesión: se elige al entrar en TyreControl y
  // se cambia en la cabecera. Esta pantalla ya no tiene desplegable propio ni
  // arranca en «la primera de la lista», que era como se abría en ABRIL
  // LOGISTIC estando en otra.
  const { empresaId } = useEmpresaActiva();
  const [datos, setDatos] = useState<PresenciaBases | null>(null);
  const [revisiones, setRevisiones] = useState<Map<string, RevisionEstado>>(new Map());
  const [baseSel, setBaseSel] = useState<string | null>(null);
  /** La base cuyo patio se está viendo en el mapa, como en la tablet. */
  const [mapaDe, setMapaDe] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [barriendo, setBarriendo] = useState(false);
  const [imprimiendo, setImprimiendo] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  // Al cambiar de empresa en la cabecera, la base elegida y el mapa abierto
  // eran de la anterior: se sueltan. Antes lo hacía el `onChange` del
  // desplegable; se ajusta durante el render, que es el patrón de React para
  // «estado que sigue a una prop», no en un efecto.
  const [empresaVista, setEmpresaVista] = useState(empresaId);
  if (empresaVista !== empresaId) {
    setEmpresaVista(empresaId);
    setBaseSel(null);
    setMapaDe(null);
    setDatos(null);
    setMsg("");
  }

  const cargar = useCallback(async () => {
    if (!empresaId) return;
    setCargando(true);
    setError("");
    try {
      const [p, rev] = await Promise.all([listarPresenciaBases(empresaId), listarRevisionEstado()]);
      setDatos(p);
      setRevisiones(new Map(rev.map((r) => [r.vehiculo_id, r])));
    } catch (e: any) {
      setError(e.message);
      setDatos(null);
    } finally {
      setCargando(false);
    }
  }, [empresaId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  /**
   * La base seleccionada, cuando lo seleccionado ES una base.
   *
   * El filtro de arriba mezcla bases con sentinelas —«fuera de base», «sin
   * ubicación», «sin periodicidad»—, y hay dos sitios donde confundirlos hace
   * daño: el recuento «por base» y, sobre todo, el PDF, al que se le pediría
   * una base inexistente y devolvería una hoja vacía sin decir por qué.
   */
  const baseReal = useMemo(
    () => (datos?.bases.some((b) => b.id === baseSel) ? baseSel : null),
    [datos, baseSel],
  );

  async function barrer() {
    setBarriendo(true);
    setMsg("");
    setError("");
    try {
      const r = await barrerBases(empresaId);
      if (!r.ok) setError(r.nota);
      else setMsg(r.nota);
      await cargar();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBarriendo(false);
    }
  }

  /**
   * La hoja del patio, en papel.
   *
   * Sale con la base que esté filtrada arriba: si el jefe de taller está
   * mirando Tarragona, imprime Tarragona. Sin filtro salen todas, agrupadas.
   *
   * No se arma aquí con lo que hay en pantalla. Lo arma el servidor pidiendo
   * los datos de nuevo, porque el PDF lleva más de lo que se enseña —medida,
   * configuración de ejes, profundidad mínima, ruedas montadas— y porque lo
   * que se imprime tiene que ser de ahora, no del barrido que se cargó al
   * abrir la pestaña hace veinte minutos.
   */
  async function imprimir() {
    setImprimiendo(true);
    setError("");
    try {
      // `baseSel` puede ser un sentinela («fuera de base», «sin periodicidad»).
      // Mandárselo al informe pediría una base inexistente y devolvería una
      // hoja vacía sin decir por qué, así que solo se manda una base de verdad.
      await abrirPendientesEnBasePdf({ empresaId, baseId: baseReal });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setImprimiendo(false);
    }
  }

  const nombreBase = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of datos?.bases ?? []) m.set(b.id, b.nombre);
    return m;
  }, [datos]);

  const enBase = useMemo(
    () => agruparPorBase(datos?.vehiculos ?? [], revisiones),
    [datos, revisiones],
  );
  const dormidos = useMemo(() => dormidosPorBase(datos?.vehiculos ?? []), [datos]);
  const revisables = useMemo(
    () => revisablesEnBase(datos?.vehiculos ?? [], revisiones),
    [datos, revisiones],
  );
  const huerfanos = useMemo(
    () => sinPeriodicidadEnBase(datos?.vehiculos ?? [], revisiones),
    [datos, revisiones],
  );
  // Pendientes POR base: es el número que decide a qué patio bajar. «155
  // dentro» dice cuántos hay, no a cuántos hay algo que hacerles.
  const pendientesPorBase = useMemo(
    () => revisablesPorBase(datos?.vehiculos ?? [], revisiones),
    [datos, revisiones],
  );

  // Las otras dos mitades del trabajo pendiente. Las tres listas juntas son
  // exactamente todos los pendientes: hay una prueba que lo fija.
  const fueraDeBase = useMemo(
    () => revisablesFueraDeBase(datos?.vehiculos ?? [], revisiones),
    [datos, revisiones],
  );
  const sinUbicacion = useMemo(
    () => revisablesSinUbicacion(datos?.vehiculos ?? [], revisiones),
    [datos, revisiones],
  );

  const sinEnlace = (datos?.vehiculos ?? []).filter((v) => v.motivo === "sin_enlace").length;
  const lista =
    baseSel === "__sin_periodicidad__"
      ? huerfanos
      : baseSel === "__fuera_de_base__"
        ? fueraDeBase
        : baseSel === "__sin_ubicacion__"
          ? sinUbicacion
          : baseSel
            ? (enBase.get(baseSel) ?? [])
            : revisables;
  const pendientesEnLista = baseReal ? (pendientesPorBase.get(baseReal) ?? 0) : lista.length;

  function Ficha({ v }: { v: VehiculoPresencia }) {
    const rev = revisiones.get(v.vehiculo_id);
    const pendiente = tieneRevisionPendiente(rev);
    const enBaseAhora = v.estado === "IN_BASE";
    const base = v.delegacion?.nombre ?? nombreBase.get(v.delegacion_id ?? "") ?? null;
    // Un «al día» sin periodicidad definida no es un «al día»: es que nadie ha
    // dicho cada cuánto toca. Se marca aparte para que se pueda arreglar, en
    // vez de dejar al vehículo fuera del ciclo para siempre.
    const huerfano = sinPeriodicidad(rev);
    const chip =
      rev?.estado === "proxima"
        ? "bg-amber-500/15 text-amber-300"
        : pendiente
          ? "bg-rose-500/15 text-rose-300"
          : huerfano
            ? "bg-orange-500/15 text-orange-300"
            : "bg-slate-700/60 text-slate-300";
    return (
      <div className="flex flex-col rounded-2xl border border-slate-700 bg-slate-800 p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            {/* El número de unidad, al lado: en la base se busca el bus por él. */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-base font-black text-slate-100">{v.vehiculo?.matricula ?? "—"}</span>
              {v.vehiculo?.numero_unidad?.trim() && (
                <span className="rounded-md border border-slate-600 bg-slate-700/60 px-1.5 py-0.5 text-[13px] font-extrabold text-slate-100">
                  Nº {v.vehiculo.numero_unidad.trim()}
                </span>
              )}
            </div>
            <div className="truncate text-[12px] text-slate-400">
              {/*
                Para uno de fuera no hay base que poner, y una raya no dice
                nada. Se pone dónde está: «Fuera de las bases», «Posición
                antigua»… Y si de uno con posición vieja se sabe la base donde
                se le vio, se dice así, que no es lo mismo que estar allí.
              */}
              {base
                ? v.estado === "IN_BASE"
                  ? `${base}${v.es_su_base === false ? " · de paso" : ""}`
                  : `Última vez en ${base}`
                : ETIQUETA_PRESENCIA[v.estado]}
            </div>
          </div>
          {rev && (
            <div className="flex shrink-0 items-center gap-2">
              {/*
                La fecha de la última revisión, al lado del distintivo.
                «Vencida» o «Próxima» dicen en qué situación está; esto dice
                desde cuándo, que es lo que se mira para decidir si merece la
                pena cogerlo ahora que está en la base.
              */}
              <span className="text-right text-[11px] leading-tight text-slate-400">
                <span className="block text-[9px] uppercase text-slate-500">Últ. revisión</span>
                {fechaCorta(rev.ultima_revision)}
                {/* Y quién la hizo: una persona o el arco. No es lo mismo. */}
                <span className="block truncate text-[10px] text-slate-500">
                  {quienRevisó(rev)}
                </span>
              </span>
              <span
                className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${chip}`}
                title={
                  huerfano
                    ? "Revisado, pero este vehículo no tiene periodicidad: ni la suya ni la de su tipo. Mientras siga así no volverá a salir como pendiente."
                    : undefined
                }
              >
                {huerfano ? "Sin periodicidad" : ESTADO_PERIODICIDAD_LABELS[rev.estado]}
                {rev.estado === "vencida" && (rev.dias_vencido ?? 0) > 0 ? ` · ${rev.dias_vencido} d` : ""}
              </span>
            </div>
          )}
        </div>

        {/*
          Los cuatro datos cambian según dónde esté, porque las etiquetas
          mienten si no cambian: «distancia al centro» es al centro de SU base
          cuando está dentro, y a la base MÁS CERCANA cuando está fuera. Son
          dos cosas distintas con el mismo número, y llamarlas igual hace que
          un autobús a 18 km parezca uno aparcado lejos del portón.

          Y a uno que circula se le pone la velocidad en lugar del tiempo que
          lleva en la base, que para él no existe: «parado» o «a 83 km/h» es
          lo que decide si tiene sentido llamar al conductor.
        */}
        <div className="mt-3 grid grid-cols-2 gap-2 text-[12px]">
          {(enBaseAhora
            ? [
                ["Lleva en la base", desde(v.entrada_base_at)],
                ["Posición de hace", minutosEnPalabras(v.antiguedad_min)],
                ["Estado", ETIQUETA_PRESENCIA[v.estado]],
                ["Distancia al centro", v.distancia_m == null ? "—" : `${v.distancia_m} m`],
              ]
            : [
                ["Posición de hace", minutosEnPalabras(v.antiguedad_min)],
                ["Estado", ETIQUETA_PRESENCIA[v.estado]],
                ["Base más cercana", distanciaCorta(v.distancia_m)],
                ["Velocidad", velocidadCorta(v.velocidad_kmh)],
              ]
          ).map(([l, val]) => (
            <div key={l} className="rounded-lg bg-slate-900/60 p-2">
              <div className="text-[10px] uppercase text-slate-500">{l}</div>
              <div className="truncate text-slate-200">{val}</div>
            </div>
          ))}
        </div>

        {/*
          El botón verde solo para los que están en la base.

          No se esconde «Iniciar revisión» en los demás —si el técnico está
          donde el autobús, puede revisarlo— pero deja de ser la acción
          destacada: un botón verde y grande en un autobús que va por la
          autopista invita a bajar al patio a buscarlo.
        */}
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            onClick={() => navigate(`/tyrecontrol/revision-vehiculo?vehiculo=${v.vehiculo_id}&empresa=${empresaId}`)}
            title={enBaseAhora ? undefined : "Este vehículo no está en una base ahora mismo"}
            className={
              enBaseAhora
                ? "rounded-lg bg-emerald-600 px-3 py-1.5 text-[12px] font-bold text-white hover:bg-emerald-500"
                : "rounded-lg border border-slate-600 px-3 py-1.5 text-[12px] text-slate-300 hover:bg-slate-700"
            }
          >
            Iniciar revisión
          </button>
          <button
            onClick={() => navigate(`/tyrecontrol/vehiculos/${v.vehiculo_id}`)}
            className={
              enBaseAhora
                ? "rounded-lg border border-slate-600 px-3 py-1.5 text-[12px] text-slate-200 hover:bg-slate-700"
                : "rounded-lg bg-slate-600 px-3 py-1.5 text-[12px] font-bold text-white hover:bg-slate-500"
            }
          >
            Ver ficha
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-black">Vehículos en bases</h1>
          <p className="text-xs text-slate-500">
            {datos?.calculadoAt
              ? `Último barrido hace ${desde(datos.calculadoAt)}`
              : (datos?.cuentas ?? []).some((c) => c.activa)
                ? "Todavía no se ha barrido ninguna vez · pulsa «Barrer ahora»"
                : "Todavía no se ha barrido ninguna vez"}
            {datos ? ` · ${datos.bases.length} base(s) con geo-zona` : ""}
          </p>
        </div>
        <div className="flex items-end gap-2">
          <button
            onClick={imprimir}
            disabled={imprimiendo || !empresaId}
            title={baseReal
              ? `Hoja de los pendientes de revisar que están en ${nombreBase.get(baseReal) ?? "esa base"}`
              : "Hoja de los pendientes de revisar que están EN BASE, por base. Los de fuera no salen: no se les puede mirar la rueda hoy."}
            className="flex items-center gap-2 rounded-lg border border-slate-600 px-3 py-2 text-sm font-bold text-slate-200 hover:bg-slate-700/40 disabled:opacity-50"
          >
            <Printer size={14} />
            {imprimiendo ? "Generando…" : "Imprimir pendientes"}
          </button>
          <button
            onClick={barrer}
            disabled={barriendo || !empresaId}
            className="flex items-center gap-2 rounded-lg border border-sky-600 px-3 py-2 text-sm font-bold text-sky-300 hover:bg-sky-500/10 disabled:opacity-50"
          >
            <RefreshCw size={14} className={barriendo ? "animate-spin" : ""} />
            {barriendo ? "Barriendo…" : "Barrer ahora"}
          </button>
        </div>
      </div>

      {error && <div className="mb-3 rounded-lg bg-rose-500/10 p-3 text-sm text-rose-300">{error}</div>}
      {msg && <div className="mb-3 rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-300">{msg}</div>}

      {/*
        Por qué está vacío, dicho en la propia pantalla.

        Antes salían cuatro ceros y un «todavía no se ha barrido ninguna vez»
        sin más, y el motivo más frecuente no se veía desde aquí: la empresa no
        tiene ninguna cuenta de telemática dada de alta en el Hub, así que el
        barrido no tiene a quién preguntar.
      */}
      {/*
        Los que están activos pero fuera del mantenimiento integral.

        No salen en ningún recuento de esta pantalla —ni en «N dentro», ni en
        los cuatro contadores de estado, ni en los pendientes— y eso es lo que
        se quiere. Pero siguen en la lista de vehículos y en la telemática, así
        que sin decirlo el número de una base no cuadra con el de otra pantalla
        y nadie sabe por qué. Mismo aviso que el de los informes.
      */}
      {(datos?.sinSeguimiento ?? 0) > 0 && (
        <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-[13px] text-amber-200">
          <b>{(datos!.sinSeguimiento as number).toLocaleString("es-ES")}</b>{" "}
          {datos!.sinSeguimiento === 1 ? "vehículo activo está" : "vehículos activos están"} fuera
          del mantenimiento integral y <b>no {datos!.sinSeguimiento === 1 ? "cuenta" : "cuentan"} en
          esta pantalla</b>. {datos!.sinSeguimiento === 1 ? "Sigue" : "Siguen"} en la telemática y
          en la lista de vehículos, con el motivo por el que se{" "}
          {datos!.sinSeguimiento === 1 ? "sacó" : "sacaron"}.
        </div>
      )}

      {datos && datos.bases.length > 0 && (datos.cuentas ?? []).length === 0 && (
        <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-[13px] text-amber-200">
          Esta empresa no tiene ninguna cuenta de telemática dada de alta en el Hub, así que
          no hay a quién preguntar dónde están sus vehículos. Se activa en el panel de
          integraciones, eligiendo esta empresa y su proveedor (Webfleet o Movertis).
        </div>
      )}
      {datos && (datos.cuentas ?? []).some((c) => c.heredada) && (
        <div className="mb-4 rounded-xl border border-sky-500/30 bg-sky-500/5 p-3 text-[13px] text-sky-200">
          Esta empresa se barre con sus credenciales de Webfleet de siempre, sin tener la cuenta
          dada de alta en el Hub. Funciona, y no hay que hacer nada. Si algún día quieres además
          conciliación de flota o kilometraje mensual, hay que darla de alta en el panel de
          integraciones.
        </div>
      )}
      {datos && (datos.cuentas ?? []).length > 0 && datos.cuentas.every((c) => !c.activa) && (
        <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-[13px] text-amber-200">
          Las cuentas de telemática de esta empresa (
          {datos.cuentas.map((c) => `${c.nombre ?? c.cuenta} · ${c.proveedor}`).join(", ")}) están
          dadas de alta pero <b>desactivadas</b>. Márcalas como activas en el panel de
          integraciones.
        </div>
      )}

      {cargando && !datos ? (
        <div className="text-slate-500">Cargando…</div>
      ) : !datos ? null : datos.bases.length === 0 ? (
        <div className="rounded-2xl border border-slate-700 bg-slate-800 p-8 text-center text-slate-400">
          Esta empresa no tiene ninguna base con posición configurada. Ponle el centro y el
          radio a la delegación en <b>Delegaciones</b> y vuelve a barrer.
        </div>
      ) : (
        <>
          {/* Contadores por estado. Los cinco, sin esconder los incómodos. */}
          <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(
              ["IN_BASE", "STALE_POSITION", "OUTSIDE_BASES", "NO_POSITION"] as EstadoPresencia[]
            ).map((e) => (
              <div key={e} className="rounded-2xl border border-slate-700 bg-slate-800 p-3">
                <div className="text-[10px] uppercase text-slate-500">{ETIQUETA_PRESENCIA[e]}</div>
                <div className={`text-2xl font-black ${TONO[e]}`}>{datos.porEstado[e] ?? 0}</div>
              </div>
            ))}
          </div>

          {sinEnlace > 0 && (
            <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-[13px] text-amber-200">
              {sinEnlace} vehículo(s) no están vinculados con ninguna cuenta de telemática, así
              que de esos no se puede saber dónde están.{" "}
              <button
                onClick={() => navigate("/tyrecontrol/conciliacion-telematica")}
                className="font-bold underline"
              >
                Ir a la conciliación
              </button>
            </div>
          )}

          {/* Las bases, como filtro. */}
          <div className="mb-4 flex flex-wrap gap-2">
            <button
              onClick={() => setBaseSel(null)}
              className={`rounded-xl border px-3 py-2 text-left text-[12px] ${
                baseSel === null
                  ? "border-emerald-500 bg-emerald-500/10 text-emerald-200"
                  : "border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              <div className="font-bold">Con revisión pendiente</div>
              <div className="text-slate-400">{revisables.length} en base ahora</div>
            </button>
            {/*
              Fuera de base: la otra mitad del trabajo atrasado.

              En gris y con el icono de carretera, no en verde: no es trabajo
              que se pueda hacer hoy, es trabajo que hay que planificar. Darle
              el mismo verde que a los de la base invitaría a bajar al patio a
              buscar un autobús que está en la AP-7.
            */}
            <button
              onClick={() => setBaseSel("__fuera_de_base__")}
              className={`rounded-xl border px-3 py-2 text-left text-[12px] ${
                baseSel === "__fuera_de_base__"
                  ? "border-sky-500 bg-sky-500/10 text-sky-200"
                  : "border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold">
                <Route size={12} /> Pendientes fuera de base
              </div>
              <div className="text-slate-400">{fueraDeBase.length} circulando ahora</div>
            </button>
            {/*
              Y los que no caen en ninguno de los dos. Sin este cuadro la suma
              no da, y lo que no suma desaparece: en esta flota son 140 equipos
              con la posición vieja, no cuatro.
            */}
            {sinUbicacion.length > 0 && (
              <button
                onClick={() => setBaseSel("__sin_ubicacion__")}
                title="Posición antigua, sin posición o posición no válida: de estos no se sabe dónde están, así que no se puede decir ni que estén en base ni que no."
                className={`rounded-xl border px-3 py-2 text-left text-[12px] ${
                  baseSel === "__sin_ubicacion__"
                    ? "border-slate-400 bg-slate-500/10 text-slate-100"
                    : "border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
                }`}
              >
                <div className="flex items-center gap-1.5 font-bold">
                  <HelpCircle size={12} /> Pendientes sin ubicación
                </div>
                <div className="text-slate-400">{sinUbicacion.length} sin saber dónde</div>
              </button>
            )}
            {huerfanos.length > 0 && (
              <button
                onClick={() => setBaseSel("__sin_periodicidad__")}
                className={`rounded-xl border px-3 py-2 text-left text-[12px] ${
                  baseSel === "__sin_periodicidad__"
                    ? "border-orange-500 bg-orange-500/10 text-orange-200"
                    : "border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
                }`}
              >
                <div className="font-bold">Sin periodicidad</div>
                <div className="text-slate-400">{huerfanos.length} en base ahora</div>
              </button>
            )}
            {datos.bases.map((b) => {
              const dentro = enBase.get(b.id)?.length ?? 0;
              const conPosicionVieja = dormidos.get(b.id) ?? 0;
              const pendientes = pendientesPorBase.get(b.id) ?? 0;
              const conMapa = posicionUtil(b.lat, b.lng);
              return (
                <div key={b.id} className="relative">
                <button
                  onClick={() => setBaseSel(b.id)}
                  className={`h-full w-full rounded-xl border px-3 py-2 text-left text-[12px] ${conMapa ? "pr-11" : ""} ${
                    baseSel === b.id
                      ? "border-emerald-500 bg-emerald-500/10 text-emerald-200"
                      : "border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-bold">
                    <MapPin size={12} /> {b.nombre}
                  </div>
                  <div className="text-slate-400">
                    {dentro} dentro
                    {conPosicionVieja > 0 && ` · ${conPosicionVieja} con posición antigua`}
                  </div>
                  {/*
                    Los pendientes, destacados y solo cuando los hay: una base
                    con cero no necesita una línea que lo diga, y en gris se
                    perdería justo el dato por el que se abre esta pantalla.
                  */}
                  {pendientes > 0 && (
                    <div className="mt-0.5 font-bold text-emerald-300">
                      {pendientes} con revisión pendiente
                    </div>
                  )}
                </button>
                {/* El mapa del patio sin tener que elegir antes la base, como
                    en la tablet. Fuera del botón de la base: un botón dentro
                    de otro no es HTML válido. */}
                {conMapa && (
                  <button
                    onClick={() => setMapaDe(b.id)}
                    title={`Ver ${b.nombre} en el mapa`}
                    aria-label={`Ver ${b.nombre} en el mapa`}
                    className="absolute right-2 top-2 rounded-lg p-1.5 text-sky-300 hover:bg-sky-500/15"
                  >
                    <IconoMapa size={18} />
                  </button>
                )}
                </div>
              );
            })}
          </div>

          <div className="mb-2 flex items-center gap-2 text-[13px] text-slate-400">
            <Truck size={14} />
            <span className="flex-1">
            {baseSel === "__sin_periodicidad__"
              ? `${lista.length} vehículo(s) en base revisados pero sin periodicidad definida`
              : baseSel === "__fuera_de_base__"
                ? `${lista.length} vehículo(s) con revisión pendiente circulando fuera de las bases`
                : baseSel === "__sin_ubicacion__"
                  ? `${lista.length} vehículo(s) con revisión pendiente de los que no se sabe dónde están`
                  : baseReal
                    ? `${lista.length} vehículo(s) en ${nombreBase.get(baseReal) ?? "la base"}` +
                      (pendientesEnLista > 0 ? ` · ${pendientesEnLista} con revisión pendiente, los primeros` : "")
                    : `${lista.length} vehículo(s) en base y con revisión pendiente`}
            </span>
            {/* Con una base elegida, la misma lista en mapa. */}
            {baseReal && datos?.bases.some((b) => b.id === baseReal && posicionUtil(b.lat, b.lng)) && (
              <button
                onClick={() => setMapaDe(baseReal)}
                className="flex items-center gap-1.5 rounded-lg border border-sky-500 px-3 py-1.5 text-[13px] font-bold text-sky-300 hover:bg-sky-500/10"
              >
                <IconoMapa size={16} /> Mapa
              </button>
            )}
          </div>

          {lista.length === 0 ? (
            <div className="rounded-2xl border border-slate-700 bg-slate-800 p-8 text-center text-slate-400">
              {baseSel === "__sin_periodicidad__"
                ? "Ningún vehículo en base está en ese caso ahora mismo."
                : baseSel === "__fuera_de_base__"
                  ? "Ningún vehículo con revisión pendiente está circulando ahora mismo. Todo lo pendiente está en base o no emite posición."
                  : baseSel === "__sin_ubicacion__"
                    ? "De todos los vehículos con revisión pendiente se sabe dónde están."
                    : baseReal
                      ? "Ahora mismo no hay ningún vehículo con posición reciente dentro de esta base."
                      : "Ningún vehículo en base tiene revisión pendiente ahora mismo."}
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {lista.map((v) => (
                <Ficha key={v.vehiculo_id} v={v} />
              ))}
            </div>
          )}
        </>
      )}
      {(() => {
        const base = datos?.bases.find((b) => b.id === mapaDe);
        if (!base) return null;
        return (
          <MapaBaseModal
            base={base}
            pines={pinesDeLaBase(base.id, datos?.vehiculos ?? [], revisiones)}
            onCerrar={() => setMapaDe(null)}
            onRevisar={(p) =>
              navigate(`/tyrecontrol/revision-vehiculo?vehiculo=${p.v.vehiculo_id}&empresa=${empresaId}`)
            }
            onFicha={(p) => navigate(`/tyrecontrol/vehiculos/${p.v.vehiculo_id}`)}
          />
        );
      })()}
    </div>
  );
}
