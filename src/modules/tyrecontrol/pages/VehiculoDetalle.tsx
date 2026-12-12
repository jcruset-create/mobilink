import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import CeldaProfundidad from "../components/CeldaProfundidad";
import { umbralDesgasteIrregular } from "../services/data";
import { obtenerVehiculo, listarPosiciones, listarMontajesVehiculo, listarMedidas, listarTiposLlanta, listarEjesVehiculo, listarRevisiones, listarDetalleRevision, listarOperaciones, listarIntervenciones, listarIntervalosReconstruidos, revisarIntervalo, cargarCoberturaRecorridos, imagenChasisDeMarca, generarPosicionesDeTipo, cotejarPlanoDeTipo, type CotejoPlano, type IntervaloReconstruido, type CoberturaRecorridos } from "../services/data";
import type { Intervencion } from "../services/data";
import { resumenMontajes, textoPorCondicion } from "../../../../shared/condicionNeumatico";
import { textoRecorrido, textoRitmo, textoMotivos, textoDecision, textoDecisionContinuidad, textoCobertura, numero } from "../../../../shared/recorridoEstimado";
import { esHistoricoAlbaran, etiquetaHistorico, textoNeumaticoHistorico, textoPosicionHistorica, textoRetirado } from "../../../../shared/historicoAlbaran";
import type { MontajeActual, PosicionVehiculo, Vehiculo, TipoLlanta, VehiculoEje, RevisionVehiculo as RevisionVehiculoT, RevisionDetalle, OperacionNeumatico } from "../types";
import { ORIGEN_KM_LABELS, tipoLlantaLabel, presionTxt, TIPO_OPERACION_LABELS, MOTIVO_OPERACION_LABELS, ESTADO_OPERACION_LABELS } from "../types";
import { resumenOperaciones } from "../services/resumenOperaciones";
import { ubicacionDeVehiculoBD, cambiarSeguimiento } from "../services/data";
import { ubicacionDeVehiculo, coordenadasDeVehiculo, enlaceDeMapa, type Ubicacion, type PosicionMapa } from "../services/presenciaVista";
import { explicarKm } from "../services/procedenciaKm";
import { destinoVolver, type DeDondeVengo } from "../services/navegacionVolver";
import { Badge, Modal, TableWrap, tdCls, thCls } from "../components/ui";
import VehicleLayoutImage from "../components/VehicleLayoutImage";
import PlanoSnapshot from "../components/PlanoSnapshot";
import AvisosPresionVehiculo from "../components/AvisosPresionVehiculo";
import EtiquetasIntervencion, { ChipEtiqueta } from "../components/EtiquetasIntervencion";
import { alineacionesDe } from "../services/etiquetasIntervencion";
import AvisosCambioVehiculo from "../components/AvisosCambioVehiculo";
import FichaTecnicaVehiculo from "../components/FichaTecnicaVehiculo";
import FichaTecnicaItv from "../components/FichaTecnicaItv";
import SeccionTacografo from "../components/SeccionTacografo";
import WebfleetVehiculo from "../components/WebfleetVehiculo";
import LecturaAparatoBloque from "../components/LecturaAparato";
import KilometrajeMensual from "../components/KilometrajeMensual";
import KmCabecera from "../components/KmCabecera";
import PorDondeRueda from "../components/PorDondeRueda";
import RalentiVehiculo from "../components/RalentiVehiculo";
import { BloqueRendimientoVehiculo, DialogoSeguirRendimiento } from "../components/RendimientoNeumaticos";
import { estadoSeguimientoRendimiento } from "../services/rendimiento";
import PlanMantenimientoVehiculo from "../components/PlanMantenimiento";
import AsistenciasCarretera from "../components/AsistenciasCarretera";
import EditorVehiculo from "../components/EditorVehiculo";
import { faltaEnLlanta, pasosDeLlanta } from "../utils/llanta";
import { useTyreAuth } from "../contexts/TyreAuthContext";

// Fecha + hora de una revisión: el día de fecha_revision y la hora del
// created_at (marca de tiempo real), igual que en la pantalla de revisiones.
function fechaHora(r: RevisionVehiculoT): string {
  const fecha = r.fecha_revision ?? "";
  const hora = r.created_at ? new Date(r.created_at).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : "";
  return hora ? `${fecha} · ${hora}` : fecha;
}

export default function VehiculoDetalle() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  /*
   * De dónde se ha llegado, cuando quien enlaza se molesta en decirlo. La
   * ficha se abre desde media docena de pantallas y el botón de volver
   * llevaba siempre al listado general, que desde una lista filtrada no es
   * volver: es acabar en otro sitio y tener que rehacer el filtro.
   */
  const origen = (useLocation().state ?? {}) as DeDondeVengo;
  const { perfil } = useTyreAuth();
  const esCliente = perfil?.rol === "cliente" && !perfil?.es_superadmin;
  // Meter y sacar del mantenimiento integral lo decide un administrador,
  // igual que validar un vehículo. La base lo exige también: aquí solo se
  // esconde el botón para no ofrecer algo que va a dar error.
  const esAdmin = !!(perfil?.es_superadmin || perfil?.rol === "administrador");
  // Seguimiento de RENDIMIENTO kilométrico (no es el «en seguimiento» de informes).
  const [rendActivo, setRendActivo] = useState(false);
  const [dialogoRend, setDialogoRend] = useState(false);
  const [recargaRend, setRecargaRend] = useState(0);
  const volver = destinoVolver(origen, esCliente
    ? { ruta: "/tyrecontrol/mis-vehiculos", etiqueta: "Mis vehículos" }
    : { ruta: "/tyrecontrol/vehiculos", etiqueta: "Vehículos" });
  const [v, setV] = useState<Vehiculo | null>(null);
  /*
   * Dónde está el vehículo: en base, en ruta o no se sabe.
   *
   * Va a mejor esfuerzo. Si no se puede leer, la chapa no sale y la ficha
   * funciona igual: es información para organizar el taller, no para
   * identificar el vehículo.
   */
  const [ubicacion, setUbicacion] = useState<Ubicacion | null>(null);
  /*
   * La coordenada, para poder abrirla en un mapa.
   *
   * Es la misma consulta que la chapa de arriba, así que abrir la ficha NO
   * pregunta a la telemática: se enseña lo último que se barrió. Si no hay
   * coordenada buena, el botón no sale y se dice por qué.
   */
  const [posicionMapa, setPosicionMapa] = useState<PosicionMapa | null>(null);
  const [posiciones, setPosiciones] = useState<PosicionVehiculo[]>([]);
  const [montajes, setMontajes] = useState<MontajeActual[]>([]);
  const [medidasMap, setMedidasMap] = useState<Map<string, string>>(new Map());
  const [llantasMap, setLlantasMap] = useState<Map<string, TipoLlanta>>(new Map());
  const [ejes, setEjes] = useState<VehiculoEje[]>([]);
  const [revisiones, setRevisiones] = useState<RevisionVehiculoT[]>([]);
  const [fichaRevision, setFichaRevision] = useState<RevisionVehiculoT | null>(null);
  const [fichaDetalle, setFichaDetalle] = useState<RevisionDetalle[]>([]);
  const [deltaIrregular, setDeltaIrregular] = useState<number | null>(null);
  const [cargandoFicha, setCargandoFicha] = useState(false);
  const [operaciones, setOperaciones] = useState<OperacionNeumatico[]>([]);
  const [intervalos, setIntervalos] = useState<IntervaloReconstruido[]>([]);
  // Cobertura de las medias estimadas de este vehículo: ninguna media se
  // enseña sin decir sobre cuántos intervalos sale.
  const [cobertura, setCobertura] = useState<CoberturaRecorridos | null>(null);
  // Revisión de un intervalo: el motivo es obligatorio.
  const [revisando, setRevisando] = useState<{
    iv: IntervaloReconstruido; ambito: "kilometros" | "continuidad"; decision: "aceptado" | "rechazado";
  } | null>(null);
  const [motivoRevision, setMotivoRevision] = useState("");
  const [errorRevision, setErrorRevision] = useState<string | null>(null);
  const [guardandoRevision, setGuardandoRevision] = useState(false);
  const [modalOps, setModalOps] = useState(false);
  const [filtroOps, setFiltroOps] = useState("");
  const [intervenciones, setIntervenciones] = useState<Intervencion[]>([]);
  /*
   * El bastidor que dice el tacógrafo, cuando el vehículo no lo tiene.
   *
   * El centro técnico lo apunta en cada intervención (E23 del impreso) y en
   * TyreControl falta en 682 autobuses de la flota. Mientras no se pase a la
   * ficha de verdad, se enseña de dónde sale y de cuándo es, en vez de un
   * guion que esconde un dato que SÍ está en el sistema.
   */
  const [bastidorTaco, setBastidorTaco] =
    useState<{ valor: string; fecha: string } | null>(null);
  const [verInterv, setVerInterv] = useState<null | { interv: Intervencion; ops: OperacionNeumatico[] }>(null);
  const [recargarItv, setRecargarItv] = useState(0); // fuerza recarga del bloque ITV al aplicar una ficha
  // Imagen de chasis propia de la marca para esta configuración (un 2x4 de
  // MAN no se dibuja como uno de Volvo). Si no hay, manda la de la config.
  const [imagenMarca, setImagenMarca] = useState<string | null>(null);
  /*
   * ¿El plano cuadra con la configuración de ejes?
   *
   * Las posiciones se creaban una vez y nadie las volvía a mirar: un plano
   * hecho con la configuración equivocada se quedaba así para siempre. El caso
   * que lo destapó fue un 2x4x2 con cuatro ruedas en el tercer eje.
   */
  const [cotejo, setCotejo] = useState<CotejoPlano | null>(null);
  const [arreglandoPlano, setArreglandoPlano] = useState(false);
  // Editar la ficha aquí mismo, con el mismo formulario del listado.
  const [editando, setEditando] = useState(false);
  const [msgPlano, setMsgPlano] = useState("");
  const [guardandoSeguimiento, setGuardandoSeguimiento] = useState(false);

  /**
   * Sacar el vehículo del mantenimiento integral, o devolverlo.
   *
   * Al sacarlo se pide el motivo y no se sigue sin él: la base lo rechazaría
   * igualmente, y es mejor decirlo aquí que enseñar su excepción. Al
   * devolverlo no se pregunta nada —volver al redil es el estado normal—,
   * pero sí se confirma, porque el vehículo vuelve a contar en los informes.
   */
  async function cambiarSeguimientoDeEsteVehiculo() {
    if (!v) return;
    const fuera = v.en_seguimiento === false;

    if (fuera) {
      if (!window.confirm(
        `¿Devolver ${v.matricula} al mantenimiento integral?\n\n` +
        "Volverá a contar en las revisiones y en los informes.",
      )) return;
      setGuardandoSeguimiento(true);
      try { await cambiarSeguimiento(v.id, true); await cargar(); }
      catch (e: any) { window.alert(e?.message || "No se ha podido cambiar"); }
      finally { setGuardandoSeguimiento(false); }
      return;
    }

    const motivo = window.prompt(
      `¿Por qué ${v.matricula} sale del mantenimiento integral?\n\n` +
      "Seguirá activo y en la telemática, pero dejará de contar en las " +
      "revisiones y en los informes. El motivo se guarda con la fecha.",
      "",
    );
    // Cancelar es null; una cadena vacía es un motivo que no vale.
    if (motivo === null) return;
    if (!motivo.trim()) { window.alert("Hace falta un motivo."); return; }

    setGuardandoSeguimiento(true);
    try { await cambiarSeguimiento(v.id, false, motivo.trim()); await cargar(); }
    catch (e: any) { window.alert(e?.message || "No se ha podido cambiar"); }
    finally { setGuardandoSeguimiento(false); }
  }

  async function cargar() {
    const veh = await obtenerVehiculo(id);
    setV(veh);
    if (veh?.tipo_vehiculo_id) {
      let pos = await listarPosiciones(veh.tipo_vehiculo_id);
      // Si el tipo aún no tiene posiciones, se calculan solas a partir de su
      // configuración de ejes ("2x4x2" = 8 ruedas) en vez de dejar el plano
      // vacío hasta que alguien las cree a mano.
      if (pos.length === 0) {
        try {
          await generarPosicionesDeTipo(veh.tipo_vehiculo_id);
          pos = await listarPosiciones(veh.tipo_vehiculo_id);
        } catch { /* configuración inválida: se avisa en el bloque de posiciones */ }
      }
      setPosiciones(pos);
      // Solo informa; que falle no puede dejar la ficha sin plano.
      cotejarPlanoDeTipo(veh.tipo_vehiculo_id).then(setCotejo).catch(() => setCotejo(null));
    }
    setMontajes(await listarMontajesVehiculo(id));

    // Catálogos para traducir medida_id / tipo_llanta_id a etiquetas legibles.
    const [medidas, llantas] = await Promise.all([listarMedidas(), listarTiposLlanta()]);
    setMedidasMap(new Map(medidas.map((m) => [m.id, m.valor])));
    setLlantasMap(new Map(llantas.map((l) => [l.id, l])));

    setEjes(veh?.medidas_por_eje ? await listarEjesVehiculo(id) : []);
    setRevisiones(await listarRevisiones(id));
    setOperaciones(await listarOperaciones({ vehiculoId: id }).catch(() => []));
    setIntervalos(await listarIntervalosReconstruidos(id).catch(() => []));
    setCobertura(veh?.empresa_id ? await cargarCoberturaRecorridos(veh.empresa_id, null, null, id).catch(() => null) : null);
    setIntervenciones(await listarIntervenciones(id).catch(() => []));
    setImagenMarca(
      await imagenChasisDeMarca(veh?.config_ejes_id, (veh as any)?.marca_id, veh?.marca).catch(() => null),
    );

    // Dónde está. A mejor esfuerzo: si falla, la chapa no sale y ya está.
    const fuentes = await ubicacionDeVehiculoBD(id).catch(() => null);
    setUbicacion(fuentes ? ubicacionDeVehiculo(fuentes) : null);
    setPosicionMapa(fuentes ? coordenadasDeVehiculo(fuentes) : null);
  }

  async function abrirIntervencion(interv: Intervencion) {
    const ops = await listarOperaciones({ intervencionId: interv.id }).catch(() => []);
    setVerInterv({ interv, ops });
  }

  async function verFichaRevision(r: RevisionVehiculoT) {
    setFichaRevision(r); setCargandoFicha(true);
    try {
      const det = await listarDetalleRevision(r.id);
      setFichaDetalle(det);
      setDeltaIrregular(det[0]?.empresa_id ? await umbralDesgasteIrregular(det[0].empresa_id) : null);
    } finally { setCargandoFicha(false); }
  }
  useEffect(() => { void cargar(); /* eslint-disable-next-line */ }, [id]);
  useEffect(() => {
    if (!id) return;
    let vivo = true;
    estadoSeguimientoRendimiento(id).then((e) => { if (vivo) setRendActivo(!!e?.activo); }).catch(() => undefined);
    return () => { vivo = false; };
  }, [id]);

  /*
   * Quien enlaza puede pedir llegar al bloque de rendimiento (`irA`): es lo
   * que hace la estrella de «Kilómetros por vehículo». Se baja UNA vez,
   * cuando la ficha ya está pintada —antes el bloque no existe—, y con un
   * respiro para que lo de arriba coja su altura. Si después se recarga el
   * vehículo no se vuelve a mover la pantalla: quitarle el sitio a quien ya
   * está leyendo es peor que no haber bajado.
   */
  const yaBajado = useRef(false);
  const fichaLista = v !== null;
  useEffect(() => {
    if (origen.irA !== "rendimiento" || !fichaLista || yaBajado.current) return;
    // Se apunta al bajar, no al programarlo: en desarrollo React monta dos
    // veces, y apuntarlo antes cancelaba la bajada y ya no la repetía.
    const t = window.setTimeout(() => {
      yaBajado.current = true;
      document.getElementById("rendimiento-neumaticos")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 250);
    return () => window.clearTimeout(t);
  }, [fichaLista, origen.irA]);

  const dato = (l: string, val?: ReactNode) => (
    <div><div className="text-[10px] text-slate-400">{l}</div><div className="text-sm text-slate-200">{val || "—"}</div></div>
  );
  const medidaLabel = (mid?: string | null) => (mid ? medidasMap.get(mid) : null) ?? "—";
  const sensorTxt = (s?: boolean | null) => (s == null
    ? <>Sin informar <span className="ml-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">falta</span></>
    : s ? "Sí" : "No");
  const llantaLabel = (lid?: string | null) => { const l = lid ? llantasMap.get(lid) : null; return l ? tipoLlantaLabel(l) : "—"; };
  // Una llanta antigua a la que le falta algo de lo que ahora se pregunta.
  const llantaFalta = (lid?: string | null) => { const l = lid ? llantasMap.get(lid) : null; return l ? faltaEnLlanta(pasosDeLlanta(l)) : []; };
  const avisoLlanta = (lid?: string | null) => {
    const f = llantaFalta(lid);
    return f.length ? <span className="ml-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">Falta: {f.join(", ")}</span> : null;
  };

  // Una línea del histórico. Fuera del modal porque la usan los dos bloques:
  // las operaciones de cada parte y las que aún no se han agrupado.
  const filaOperacion = (o: OperacionNeumatico) => (
    <tr key={o.id} className={`border-t border-slate-700/60 ${o.is_anulada ? "opacity-50" : ""}`}>
      {/* Número de LÍNEA, que ya existía (tyrecontrol_operaciones_fase1). El
          del parte, OP-…, va en la cabecera del bloque. */}
      <td className={tdCls + " font-mono text-slate-500"}>{o.numero_operacion ? `#${o.numero_operacion}` : "—"}</td>
      <td className={tdCls + " text-slate-400"}>
        {/* En el histórico de albaranes la hora de registro es la de la importación, no la del trabajo: no se enseña. */}
        {esHistoricoAlbaran(o) ? "hora desconocida" : o.created_at ? new Date(o.created_at).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : o.fecha_operacion}
      </td>
      <td className={tdCls + " text-slate-200"}>{TIPO_OPERACION_LABELS[o.tipo_operacion] ?? o.tipo_operacion}{o.is_anulada ? " (anulada)" : ""}</td>
      <td className={tdCls + " text-slate-400"}>{o.status ? ESTADO_OPERACION_LABELS[o.status] : "—"}</td>
      <td className={tdCls + " text-slate-400"}>{!esHistoricoAlbaran(o) ? (o.neumatico?.numero_interno ?? o.neumatico?.codigo_interno ?? "—")
                    : o.tipo_operacion === "desmontaje" ? textoRetirado(o) : textoNeumaticoHistorico(o)}</td>
      <td className={tdCls + " text-slate-400"}>{esHistoricoAlbaran(o) ? textoPosicionHistorica(o.posicion_destino?.codigo_posicion, o.posicion_fuente) : <>{o.posicion_origen?.codigo_posicion ?? ""}{o.posicion_origen && o.posicion_destino ? " → " : ""}{o.posicion_destino?.codigo_posicion ?? ""}</>}</td>
      <td className={tdCls + " text-slate-400"}>{o.motivo ? MOTIVO_OPERACION_LABELS[o.motivo] : "—"}</td>
    </tr>
  );

  if (!v) return <div className="text-slate-400">Cargando ficha…</div>;

  const configEjesLabel = [v.config_ejes?.nombre, v.config_ejes?.descripcion].filter(Boolean).join(" · ") || "—";

  // Posiciones con sensor de presión: las de los ejes que lo llevan, o todas
  // si el vehículo lo lleva y no va por ejes. Se marcan «TPMS» en el plano.
  const conSensor = new Set<string>();
  for (const p of posiciones) {
    const s = v.medidas_por_eje ? ejes.find((e) => e.eje === p.eje)?.sensor_presion : v.sensor_presion;
    if (s) conSensor.add(p.id);
  }

  // Medida configurada del vehículo por posición (misma medida, o por eje),
  // para filtrar el almacén al montar en una posición vacía.
  const medidaPorPosicionId: Record<string, string> = {};
  {
    const ejeMedida = new Map<number, string>();
    if (v.medidas_por_eje) for (const e of ejes) { const l = medidaLabel(e.medida_id); if (l && l !== "—") ejeMedida.set(e.eje, l); }
    const def = v.medidas_por_eje ? null : medidaLabel(v.medida_id);
    for (const p of posiciones) {
      const m = v.medidas_por_eje ? ejeMedida.get(p.eje ?? -1) : (def && def !== "—" ? def : null);
      if (m) medidaPorPosicionId[p.id] = m;
    }
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button
          onClick={() => navigate(volver.ruta)}
          className="rounded bg-slate-800 px-3 py-1 text-[12px] text-slate-200"
        >
          ← {volver.etiqueta}
        </button>
        <h1 className="text-lg font-black">{v.matricula}{v.numero_unidad ? ` · Unidad ${v.numero_unidad}` : ""}</h1>
        <Badge ok={v.activo}>{v.activo ? "Activo" : "Inactivo"}</Badge>
        {/*
          Fuera del mantenimiento integral. Es un estado aparte de «Activo»:
          el vehículo circula y está en la telemática, pero nadie le revisa
          las gomas y no cuenta en los informes. La chapa lleva el motivo
          porque un vehículo que deja de contar sin que se sepa por qué es
          justo lo que no queremos.
        */}
        {v.en_seguimiento === false && (
          <span
            className="rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-bold text-amber-300"
            title={[
              v.seguimiento_motivo ?? "Sin motivo anotado",
              v.seguimiento_cambiado_en
                ? `Desde el ${new Date(v.seguimiento_cambiado_en).toLocaleDateString("es-ES")}`
                : null,
            ].filter(Boolean).join(" · ")}
          >
            Sin seguimiento
          </span>
        )}
        {/*
          Los km: al abrir se ve el último conocido (el mayor entre revisiones,
          montajes y telemática, con su fecha) y se pregunta a la telemática el
          de ahora en segundo plano. Ver KmCabecera y kilometrajeActual/router.ts.
        */}
        <KmCabecera
          vehiculoId={v.id}
          kmActual={v.km_actual}
          procedencia={explicarKm({
            origen: v.origen_km,
            capturadoAt: revisiones.find((r) => r.km_capturado_at)?.km_capturado_at,
          }) ?? ORIGEN_KM_LABELS[v.origen_km]}
        />
        {/*
          Dónde está el vehículo ahora. Los tonos separan lo que se sabe de lo
          que se supone: verde afirma que está ahí, gris es «esto es lo último
          que se supo» y no debe leerse como una certeza —alguien puede bajar
          al patio a buscarlo—.
        */}
        {ubicacion && (
          <span
            className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
              ubicacion.tono === "base"
                ? "bg-emerald-500/15 text-emerald-300"
                : ubicacion.tono === "ruta"
                  ? "bg-sky-500/15 text-sky-300"
                  : ubicacion.tono === "viejo"
                    ? "bg-amber-500/15 text-amber-300"
                    : "bg-slate-700/60 text-slate-400"
            }`}
            title={ubicacion.detalle}
          >
            {ubicacion.tono === "base" ? "📍 " : ubicacion.tono === "ruta" ? "🛣 " : ""}
            {ubicacion.texto}
            {ubicacion.detalle ? <span className="ml-1 font-normal opacity-70">· {ubicacion.detalle}</span> : null}
          </span>
        )}

        {/*
          Ver dónde está en un mapa. Es un enlace, no una llamada: se abre
          Google Maps en otra pestaña con la coordenada que ya teníamos
          guardada. Sin coordenada buena no hay botón, porque un mapa que
          señala el sitio equivocado manda a alguien a buscar el vehículo
          donde no está.
        */}
        {posicionMapa && (
          <a
            href={enlaceDeMapa(posicionMapa)}
            target="_blank"
            rel="noopener noreferrer"
            title={`${posicionMapa.lat.toFixed(5)}, ${posicionMapa.lng.toFixed(5)}${
              posicionMapa.cuando ? ` · posición del ${new Date(posicionMapa.cuando).toLocaleString("es-ES")}` : ""
            }`}
            className="rounded-lg border border-sky-600 px-3 py-1.5 text-[12px] font-bold text-sky-300 hover:bg-sky-500/10"
          >
            🗺 Ver en el mapa
          </a>
        )}
        {esAdmin && (
          <button
            onClick={() => (rendActivo
              ? document.getElementById("rendimiento-neumaticos")?.scrollIntoView({ behavior: "smooth" })
              : setDialogoRend(true))}
            title={rendActivo ? "Ver el rendimiento de sus neumáticos" : "Seguir los km por mm y la vida proyectada de sus neumáticos"}
            className={`ml-auto rounded-lg border px-3 py-1.5 text-[12px] font-bold ${
              rendActivo ? "border-amber-500 bg-amber-500/10 text-amber-300" : "border-amber-600 text-amber-300 hover:bg-amber-500/10"}`}
          >
            {rendActivo ? "★ En seguimiento · Ver rendimiento" : "★ Seguir rendimiento"}
          </button>
        )}
        {esAdmin && (
          <button
            onClick={cambiarSeguimientoDeEsteVehiculo}
            disabled={guardandoSeguimiento}
            title={
              v.en_seguimiento === false
                ? "Devolverlo al mantenimiento integral: volverá a contar en revisiones e informes"
                : "Sacarlo del mantenimiento integral: dejará de contar en revisiones e informes, pero seguirá activo y en la telemática"
            }
            className={`rounded-lg border px-3 py-1.5 text-[12px] font-bold disabled:opacity-50 ${
              v.en_seguimiento === false
                ? "border-emerald-600 text-emerald-300 hover:bg-emerald-500/10"
                : "border-amber-600 text-amber-300 hover:bg-amber-500/10"
            }`}
          >
            {v.en_seguimiento === false ? "Devolver al mantenimiento" : "Quitar del mantenimiento"}
          </button>
        )}
        {!esCliente && (
          <button
            onClick={() => setEditando(true)}
            className={`rounded-lg bg-emerald-600 px-3 py-1.5 text-[12px] font-bold text-white hover:bg-emerald-500 ${esAdmin ? "" : "ml-auto"}`}
          >
            ✎ Editar vehículo
          </button>
        )}
      </div>

      {editando && (
        <EditorVehiculo
          vehiculo={v}
          onClose={() => setEditando(false)}
          onGuardado={async () => { await cargar(); }}
        />
      )}

      {/* Avisos de presión abiertos. Arriba del todo porque es lo que cambia lo
          que se va a hacer con el vehículo; si no hay ninguno, no pinta nada. */}
      {/* `cargar` relee los montajes, y eso hace que el plano vuelva a pedir
          los avisos: así la rueda deja de estar en rojo al cerrarlo. */}
      <AvisosPresionVehiculo vehiculoId={v.id} onResuelto={cargar} />
      {/* Y las que están para cambiar por profundidad. Van juntas y en este
          orden porque una rueda a media presión es un riesgo ahora y una
          gastada es un cambio que planificar. */}
      <AvisosCambioVehiculo vehiculoId={v.id} montajes={montajes} />

      {/* Datos generales: todo lo que traiga la ficha técnica, no solo lo que tiene columna propia */}
      <div className="rounded-lg bg-slate-800 p-3">
        <div className="mb-2 flex items-center justify-between">
          <div className="text-[11px] font-bold uppercase text-slate-400">Datos generales</div>
          {!esCliente && (
            <button onClick={() => setEditando(true)} className="text-[11px] font-semibold text-emerald-300 hover:underline">Editar</button>
          )}
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {dato("Empresa", v.empresa?.nombre)}{dato("Delegación", v.delegacion?.nombre)}
          {dato("Nº de unidad", v.numero_unidad)}
          {dato("Marca", v.marca)}{dato("Modelo", v.modelo)}
          {dato("Tipo", v.tipo?.descripcion ?? v.tipo?.nombre)}
          {v.bastidor
            ? dato("Bastidor", v.bastidor)
            : (
              <div>
                <div className="text-[10px] text-slate-400">Bastidor</div>
                {bastidorTaco
                  ? (
                    <>
                      <div className="text-sm text-slate-200">{bastidorTaco.valor}</div>
                      <div
                        className="text-[10px] text-amber-300/80"
                        title="Lo dice el centro técnico en el informe de esa intervención. Todavía no está guardado en la ficha del vehículo."
                      >
                        del tacógrafo, de la del {bastidorTaco.fecha.split("-").reverse().join("/")}
                      </div>
                    </>
                  )
                  : <div className="text-sm text-slate-200">—</div>}
              </div>
            )}
          {dato("Fecha matriculación", v.fecha_matriculacion)}{dato("Webfleet ID", v.webfleet_vehicle_id)}
        </div>
      </div>

      {/* Ficha técnica (documento + OCR): justo debajo de los datos generales,
          que es de donde salen esos datos. */}
      <FichaTecnicaVehiculo vehiculo={v} puedeEditar={!esCliente} onAplicado={() => { void cargar(); setRecargarItv((n) => n + 1); }} />

      {/* Ficha técnica ITV: solo los códigos que tienen dato real. */}
      <FichaTecnicaItv key={recargarItv} vehiculoId={v.id} puedeEditar={!esCliente} onCambio={cargar} />

      {/* Tacógrafo: va pegado a la ficha técnica ITV porque es lo mismo para
          el que lee la ficha — una revisión obligatoria con fecha de caducidad.
          Es de solo lectura también para el admin: aquí no se registra nada,
          los datos entran por la importación del taller. */}
      <div className="mt-3">
        <SeccionTacografo empresaId={v.empresa_id} vehiculoId={v.id} onBastidor={setBastidorTaco} />
      </div>

      {/* Webfleet: enlazar vehículo y sincronizar km/posición */}
      {!esCliente && (
        <div className="mt-3">
          <WebfleetVehiculo vehiculo={v} onUpdated={cargar} />
        </div>
      )}

      {/* Kilómetros mensuales desde la telemática: se leen de nuestra base,
          nunca del proveedor al abrir la ficha. Sin telemática no se enseña. */}
      <KilometrajeMensual vehiculoId={v.id} />

      {/* Gasóleo, peso por eje y motor, del equipo de telemática. Se pide a
          mano por la misma razón que el bloque de arriba lee de nuestra base:
          abrir una ficha no puede costar una petición al proveedor. */}
      {!esCliente && <LecturaAparatoBloque vehiculoId={v.id} empresaId={v.empresa_id} />}

      {/* Km por tipo de vía (autopista, nacional, urbana…) de los vehículos
          marcados; la casilla está dentro. Ver porDondeRueda en el servidor. */}
      <PorDondeRueda vehiculoId={v.id} matricula={v.matricula} />
      {!esCliente && <RalentiVehiculo vehiculoId={v.id} />}

      {dialogoRend && (
        <DialogoSeguirRendimiento
          vehiculoId={v.id} matricula={v.matricula} kmActual={v.km_actual ?? null}
          onClose={() => setDialogoRend(false)}
          onHecho={() => { setDialogoRend(false); setRendActivo(true); setRecargaRend((x) => x + 1); }}
        />
      )}
      <div id="rendimiento-neumaticos">
        <BloqueRendimientoVehiculo
          key={recargaRend} vehiculoId={v.id} activo={rendActivo} esAdmin={esAdmin}
          onCambio={() => { setRendActivo(false); setRecargaRend((x) => x + 1); }}
        />
      </div>

      {/* Plan de mantenimiento (revisiones periódicas) + historial */}
      <PlanMantenimientoVehiculo vehiculo={v} puedeEditar={!esCliente} />

      {/* Asistencias en carretera de Assist en las que estuvo este vehículo.
          Solo aparece si el servidor la sirve (llave encendida y permiso). */}
      <AsistenciasCarretera key={v.id} vehiculoId={v.id} />

      {/* Configuración de neumáticos */}
      <div className="mt-3 rounded-lg bg-slate-800 p-3">
        <div className="mb-2 flex items-center justify-between">
          <div className="text-[11px] font-bold uppercase text-slate-400">Configuración de neumáticos</div>
          {!esCliente && (
            <button onClick={() => setEditando(true)} className="text-[11px] font-semibold text-emerald-300 hover:underline">Editar</button>
          )}
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {dato("Configuración de ejes", configEjesLabel)}
          {dato("Medidas por eje", v.medidas_por_eje ? "Sí · distintas por eje" : "No · misma medida")}
          {!v.medidas_por_eje && dato("Medida de neumático", medidaLabel(v.medida_id))}
          {!v.medidas_por_eje && dato("Llanta", <>{llantaLabel(v.tipo_llanta_id)}{avisoLlanta(v.tipo_llanta_id)}</>)}
          {!v.medidas_por_eje && dato("Sensor de presión", sensorTxt(v.sensor_presion))}
        </div>
        {v.medidas_por_eje && ejes.length > 0 && (
          <div className="mt-3">
            <div className="mb-1 text-[10px] text-slate-400">Medida / llanta por eje</div>
            <div className="flex flex-wrap gap-2">
              {ejes.map((e) => (
                <div key={e.eje} className="rounded-lg border border-slate-600 bg-slate-900 px-3 py-2">
                  <div className="text-[12px] font-bold text-sky-300">Eje {e.eje}{e.ruedas ? ` · ${e.ruedas} ruedas` : ""}</div>
                  <div className="text-[11px] text-slate-300">{medidaLabel(e.medida_id)}</div>
                  <div className="text-[10px] text-slate-500">{llantaLabel(e.tipo_llanta_id)}{avisoLlanta(e.tipo_llanta_id)}</div>
                  <div className="text-[10px] text-slate-500">Sensor de presión: {sensorTxt(e.sensor_presion)}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Plano gráfico del vehículo */}
      <div className="mt-3 rounded-lg bg-slate-800 p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] font-bold uppercase text-slate-400">Plano del vehículo</div>
          {/* Revisar este vehículo sin tener que buscarlo otra vez en Revisión de vehículo. */}
          {!esCliente && (
            <button
              type="button"
              onClick={() => navigate(`/tyrecontrol/revision-vehiculo?vehiculo=${v.id}&empresa=${v.empresa_id}`)}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-[13px] font-bold text-white hover:bg-emerald-500"
            >
              Realizar revisión
            </button>
          )}
        </div>

        {/*
          El plano no cuadra con la configuración. Se avisa aquí, encima del
          dibujo, porque es donde se ve el error; y el arreglo lo pulsa una
          persona: quitar una posición con un neumático montado se llevaría por
          delante su histórico, así que esas se dejan y se dice cuáles son.
        */}
        {cotejo && cotejo.valida && !cotejo.cuadra && !esCliente && (
          <div className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-[12px] text-amber-200">
            <div>
              El plano tiene <b>{cotejo.ruedasActuales}</b> ruedas y la configuración{" "}
              <b>{cotejo.configuracion}</b> pide <b>{cotejo.ruedasEsperadas}</b>.
              {cotejo.sobran.length > 0 && <> Sobran: {cotejo.sobran.join(", ")}.</>}
              {cotejo.faltan.length > 0 && <> Faltan: {cotejo.faltan.join(", ")}.</>}
            </div>
            <button
              onClick={async () => {
                if (!v.tipo_vehiculo_id) return;
                if (!confirm(
                  `Se ajustará el plano de «${v.tipo?.nombre ?? "este tipo"}» a la configuración ${cotejo.configuracion}.\n\n` +
                  `Las posiciones que sobran se desactivan (no se borran) y las que tengan un neumático montado se dejan como están.\n\n` +
                  `Afecta a TODOS los vehículos de este tipo. ¿Seguir?`,
                )) return;
                setArreglandoPlano(true); setMsgPlano("");
                try {
                  const r = await generarPosicionesDeTipo(v.tipo_vehiculo_id, { corregir: true });
                  const partes = [`${r.creadas} creadas`, `${r.desactivadas} desactivadas`];
                  if (r.bloqueadas.length) {
                    partes.push(`${r.bloqueadas.length} con neumático montado sin tocar (${r.bloqueadas.join(", ")})`);
                  }
                  setMsgPlano(partes.join(" · "));
                  await cargar();
                } catch (e: any) {
                  setMsgPlano(e?.message ?? "No se pudo ajustar el plano");
                } finally {
                  setArreglandoPlano(false);
                }
              }}
              disabled={arreglandoPlano}
              className="mt-2 rounded-lg border border-amber-500 px-3 py-1.5 text-[12px] font-bold text-amber-200 hover:bg-amber-500/20 disabled:opacity-40"
            >
              {arreglandoPlano ? "Ajustando…" : "Ajustar el plano a la configuración"}
            </button>
            {msgPlano && <div className="mt-2 text-slate-200">{msgPlano}</div>}
          </div>
        )}

        <VehicleLayoutImage
          tipo={v.tipo}
          imagenConfig={imagenMarca ?? v.config_ejes?.imagen_chasis_url ?? null}
          posiciones={posiciones}
          vehiculoId={v.id}
          empresaId={v.empresa_id}
          montajes={montajes}
          medidaPorPosicionId={medidaPorPosicionId}
          conSensor={conSensor}
          matricula={v.matricula}
          kmActual={v.km_actual ?? null}
          editable={!esCliente}
          puedeCalibrar={!!perfil?.es_superadmin}
          onFicha={esCliente ? undefined : (nid) => navigate(`/tyrecontrol/neumaticos/${nid}`)}
          onChanged={cargar}
          onTipoChanged={cargar}
          onOperaciones={() => setModalOps(true)}
          onRevisarResto={esCliente ? undefined : (actuadas, nuevas) =>
            navigate(`/tyrecontrol/revision-vehiculo?vehiculo=${v.id}&empresa=${v.empresa_id}${actuadas.length ? `&actuadas=${actuadas.join(",")}` : ""}${nuevas.length ? `&nuevas=${nuevas.join(",")}` : ""}`)}
        />
      </div>

      {/* El listado de posiciones se quitó: el plano y las etiquetas de cada
          neumático ya dicen dónde está cada rueda, y repetirlo en fichas de
          ocho posiciones empujaba lo demás fuera de pantalla en el móvil.
          Lo que SÍ se queda son los avisos, que no se ven en ninguna otra
          parte y delatan un vehículo mal configurado. */}
      {(() => {
        // Las posiciones salen del TIPO de vehículo: si no tiene los mismos
        // ejes que la configuración, en el plano aparecen ruedas que no
        // existen. Sin este aviso, el técnico mide una rueda fantasma.
        const ejesConfig = v.config_ejes?.nombre ? v.config_ejes.nombre.split(/x/i).filter((s) => s.trim() !== "").length : 0;
        const ejesTipo = v.tipo?.numero_ejes ?? 0;
        const descuadre = !!ejesConfig && !!ejesTipo && ejesConfig !== ejesTipo;
        if (descuadre) {
          return (
            <div className="mt-3 rounded-lg border border-rose-500/50 bg-rose-950/40 p-3 text-[12px] text-rose-200">
              El tipo «{v.tipo?.descripcion ?? v.tipo?.nombre}» tiene {ejesTipo} ejes, pero la configuración
              {" "}{v.config_ejes?.nombre} son {ejesConfig}: por eso salen {posiciones.length} posiciones.
              Cambia el tipo del vehículo por uno de {ejesConfig} ejes.
            </div>
          );
        }
        if (posiciones.length === 0) {
          return (
            <div className="mt-3 rounded-lg border border-amber-500/50 bg-amber-950/30 p-3 text-[12px] text-amber-200">
              {v.tipo_vehiculo_id
                ? "Este tipo de vehículo no tiene posiciones definidas, así que el plano sale vacío."
                : "Asigna un tipo de vehículo para que el plano muestre sus posiciones."}
            </div>
          );
        }
        return null;
      })()}

      {/* Inspecciones (revisiones del vehículo) */}
      <div className="mt-3 rounded-lg bg-slate-800 p-3">
        <div className="mb-2 text-[11px] font-bold uppercase text-slate-400">Inspecciones ({revisiones.length})</div>
        {revisiones.length === 0 ? (
          <div className="text-sm text-slate-500">Este vehículo aún no tiene revisiones registradas.</div>
        ) : (
          <div className="flex flex-col gap-1">
            {revisiones.map((r) => (
              <div key={r.id} className="flex items-center justify-between rounded bg-slate-900 px-3 py-2 text-[12px] text-slate-300">
                <span>
                  {fechaHora(r)} · {r.km_vehiculo ?? "—"} km
                  {r.tecnico_nombre ? <span className="text-slate-500"> · {r.tecnico_nombre}</span> : ""}
                </span>
                <div className="flex items-center gap-3">
                  <span className="text-slate-500">{r.estado_revision}</span>
                  <button onClick={() => verFichaRevision(r)} className="text-sky-300 hover:underline">Ver ficha</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Ocupación reconstruida del histórico. NO es rendimiento confirmado:
          vive en su propia tabla y no alimenta los informes de siempre.
          Las dos cosas que se separan aquí a propósito:
            · la CLASIFICACIÓN de los kilómetros, que hace la base sola;
            · la DECISIÓN humana de usar o no el intervalo en estadísticas.
          Rechazar no borra kilómetros, y aceptar no convierte un estimado en
          rendimiento confirmado. */}
      {intervalos.length > 0 && (
        <div className="mt-3 rounded-lg bg-slate-800 p-3">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold uppercase text-slate-400">Ocupación reconstruida del histórico ({intervalos.length})</span>
            <span className="text-[11px] text-slate-500">
              Reconstruida de los albaranes importados. No es rendimiento confirmado y no suma en los informes.
            </span>
          </div>
          {cobertura && (
            <div className="mb-2 rounded-lg border border-slate-700 bg-slate-900/40 p-2 text-[11px] text-slate-400">
              {textoCobertura(cobertura)}
              {(["identidad_respaldada", "ficha_reconstruida", "ocupacion_sin_ficha"] as const).map((k) => {
                const r = cobertura.recorrido[k];
                if (r.n === 0) return null;
                const titulo = k === "identidad_respaldada" ? "Media de gomas identificadas por una persona"
                  : k === "ficha_reconstruida" ? "Media de fichas reconstruidas por la importación"
                  : "Media de ocupaciones de posición sin ficha";
                return (
                  <div key={k} className="mt-1 text-slate-300">
                    {titulo}: {numero(r.media)} km
                    <span className="text-slate-500"> ({r.n} intervalo(s)) · {r.que_es}</span>
                  </div>
                );
              })}
            </div>
          )}
          <TableWrap>
            <table className="min-w-full text-sm">
              <thead><tr>
                <th className={thCls}>Posición</th><th className={thCls}>Qué es</th><th className={thCls}>Montaje</th>
                <th className={thCls}>Salida</th><th className={thCls}>Recorrido</th><th className={thCls}>Estado</th>
                <th className={thCls}>Uso estadístico</th>
              </tr></thead>
              <tbody>
                {intervalos.map((r) => {
                  const rec = textoRecorrido(r);
                  const ritmo = textoRitmo(r);
                  return (
                  <tr key={r.id} className="border-t border-slate-700">
                    <td className={tdCls}>
                      {r.posicion?.codigo_posicion ?? "—"}
                      {r.posicion_fuente && <span className="ml-1 text-[11px] text-slate-500">({r.posicion_fuente})</span>}
                    </td>
                    <td className={tdCls}>
                      {r.clase === "unidad" ? (
                        <span title="Hay una goma identificada: su recorrido puede estimarse">
                          {r.neumatico?.numero_interno ?? "unidad"}
                        </span>
                      ) : (
                        <span className="text-slate-400" title="Sabemos que la posición estuvo calzada, no qué goma: no es el recorrido de ningún neumático">
                          ocupación de la posición
                        </span>
                      )}
                    </td>
                    <td className={tdCls}>{r.fecha_montaje}{r.km_montaje_conocido ? ` · ${r.km_montaje} km` : " · sin km"}</td>
                    <td className={tdCls}>
                      {r.fecha_desmontaje ?? "—"}
                      {r.fecha_desmontaje ? (r.km_desmontaje_conocido ? ` · ${r.km_desmontaje} km` : " · sin km") : ""}
                    </td>
                    <td className={tdCls}>
                      <span className={rec.aviso ? "text-amber-300" : "text-slate-200"}>{rec.texto}</span>
                      {ritmo && <div className="text-[11px] text-slate-500">{ritmo}</div>}
                    </td>
                    <td className={tdCls}>
                      <span className={r.estado === "interrumpido" ? "text-amber-300" : "text-slate-300"}>{r.estado}</span>
                      {r.continuidad_desde && <div className="text-[11px] text-amber-300/80">continuidad desconocida desde {r.continuidad_desde}</div>}
                      {/* Un albarán bloqueado dentro del intervalo: no se ha
                          importado nada de él, pero la cadena no está limpia. */}
                      {r.continuidad_docs && r.continuidad_docs.length > 0 && (
                        <div className="text-[11px] text-amber-300/80">
                          posible montaje intermedio sin importar: {r.continuidad_docs.join(", ")}
                        </div>
                      )}
                      {r.motivo_revision && <div className="text-[11px] text-slate-500">{r.motivo_revision}</div>}
                    </td>
                    <td className={tdCls}>
                      <div className={r.en_medias ? "text-emerald-300" : "text-slate-400"}>
                        {r.en_medias ? "entra en las medias" : "fuera de las medias"}
                      </div>
                      {!r.en_medias && r.motivos_exclusion && r.motivos_exclusion.length > 0 && (
                        <div className="text-[11px] text-slate-500">{textoMotivos(r.motivos_exclusion)}</div>
                      )}
                      <div className="text-[11px] text-slate-500">{textoDecision(r)}</div>
                      {(r.continuidad_docs?.length || r.continuidad_desde || r.continuidad_decision !== "pendiente") && (
                        <div className="text-[11px] text-slate-500">{textoDecisionContinuidad(r)}</div>
                      )}
                      {/* Dos decisiones distintas, dos juegos de botones: aceptar
                          los kilómetros no resuelve la continuidad. */}
                      {!esCliente && (r.km_estado === "anomalos" || r.km_estado === "utilizables") && r.recorrido_km != null && (
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          <span className="text-[10px] uppercase text-slate-500">km</span>
                          <button
                            onClick={() => { setRevisando({ iv: r, ambito: "kilometros", decision: "aceptado" }); setMotivoRevision(""); setErrorRevision(null); }}
                            className="rounded border border-emerald-600/50 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-500/10"
                          >Aceptar</button>
                          <button
                            onClick={() => { setRevisando({ iv: r, ambito: "kilometros", decision: "rechazado" }); setMotivoRevision(""); setErrorRevision(null); }}
                            className="rounded border border-slate-600 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-700"
                          >Rechazar</button>
                        </div>
                      )}
                      {!esCliente && (r.continuidad_docs?.length || r.continuidad_desde) && (
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          <span className="text-[10px] uppercase text-slate-500">continuidad</span>
                          <button
                            onClick={() => { setRevisando({ iv: r, ambito: "continuidad", decision: "aceptado" }); setMotivoRevision(""); setErrorRevision(null); }}
                            className="rounded border border-emerald-600/50 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-500/10"
                          >Aceptar</button>
                          <button
                            onClick={() => { setRevisando({ iv: r, ambito: "continuidad", decision: "rechazado" }); setMotivoRevision(""); setErrorRevision(null); }}
                            className="rounded border border-slate-600 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-700"
                          >Rechazar</button>
                        </div>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}

      {/* Aceptar o rechazar el uso estadístico de un intervalo. El motivo es
          obligatorio: queda auditado con usuario y fecha, y si la evidencia
          del intervalo cambia después, la decisión caduca y vuelve a pedir
          revisión. */}
      {revisando && (
        <Modal
          title={`${revisando.decision === "aceptado" ? "Aceptar" : "Rechazar"} ${
            revisando.ambito === "kilometros" ? "los kilómetros del intervalo" : "la continuidad de la cadena"}`}
          onClose={() => setRevisando(null)}
        >
          <div className="space-y-3 text-sm text-slate-300">
            <div className="rounded-lg bg-slate-900/50 p-2 text-[12px]">
              <div>
                {revisando.iv.fecha_montaje} → {revisando.iv.fecha_desmontaje ?? "—"} ·{" "}
                {revisando.iv.km_montaje ?? "—"} → {revisando.iv.km_desmontaje ?? "—"} km
              </div>
              <div className="text-slate-400">{textoRitmo(revisando.iv)}</div>
              {revisando.ambito === "continuidad" && revisando.iv.continuidad_docs?.length ? (
                <div className="mt-1 text-amber-300/80">
                  Documento(s) bloqueado(s) dentro del intervalo: {revisando.iv.continuidad_docs.join(", ")}
                </div>
              ) : null}
              {revisando.iv.motivo_revision && <div className="mt-1 text-amber-300/80">{revisando.iv.motivo_revision}</div>}
            </div>
            <p className="text-[12px] text-slate-400">
              {revisando.ambito === "kilometros"
                ? (revisando.decision === "aceptado"
                    ? "Aceptar permite usar este recorrido como ESTIMADO. No lo convierte en rendimiento confirmado, y NO resuelve la continuidad: eso se decide aparte."
                    : "Rechazar lo deja fuera de las medias y de los rankings. Los kilómetros y el recorrido NO se borran ni cambian de clasificación.")
                : (revisando.decision === "aceptado"
                    ? "Aceptar la continuidad dice que la cadena de esta posición puede darse por limpia pese al documento bloqueado que hay dentro. No dice nada sobre si el kilometraje es creíble."
                    : "Rechazar la continuidad deja el intervalo fuera de las medias aunque sus kilómetros estén aceptados.")}
            </p>
            <label className="block">
              <span className="text-[11px] uppercase text-slate-400">Motivo (obligatorio)</span>
              <textarea
                value={motivoRevision}
                onChange={(e) => setMotivoRevision(e.target.value)}
                rows={3}
                className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-900 p-2 text-sm text-slate-100"
                placeholder="Qué se ha comprobado y con quién"
              />
            </label>
            {errorRevision && <div className="text-[12px] text-rose-300">{errorRevision}</div>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setRevisando(null)} className="rounded-lg border border-slate-600 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700">Cancelar</button>
              <button
                disabled={guardandoRevision || motivoRevision.trim() === ""}
                onClick={async () => {
                  setGuardandoRevision(true); setErrorRevision(null);
                  try {
                    await revisarIntervalo(revisando.iv.id, revisando.ambito, revisando.decision, motivoRevision.trim());
                    setRevisando(null);
                    await cargar();
                  } catch (e) {
                    setErrorRevision(e instanceof Error ? e.message : "No se ha podido guardar la revisión");
                  } finally {
                    setGuardandoRevision(false);
                  }
                }}
                className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
              >{guardandoRevision ? "Guardando…" : "Guardar"}</button>
            </div>
          </div>
        </Modal>
      )}

      {/* Operaciones del vehículo: informe resumido + histórico */}
      <div className="mt-3 rounded-lg bg-slate-800 p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-bold uppercase text-slate-400">Operaciones ({operaciones.length})</span>
          {operaciones.length > 0 && (
            <button onClick={() => setModalOps(true)} className="rounded-lg border border-slate-600 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700">Ver histórico</button>
          )}
        </div>
        {(() => {
          if (operaciones.length === 0) return <div className="text-sm text-slate-500">Sin operaciones registradas.</div>;
          // Informe de la última jornada (la fecha de la operación más reciente).
          const ultimaFecha = operaciones[0]?.fecha_operacion;
          const delDia = operaciones.filter((o) => o.fecha_operacion === ultimaFecha);
          const lineas = resumenOperaciones(delDia);
          return (
            <div className="rounded-lg border border-emerald-600/30 bg-emerald-500/5 p-3">
              <div className="mb-1 text-[11px] font-semibold uppercase text-emerald-300">Informe · {ultimaFecha}</div>
              {lineas.length === 0 ? (
                <div className="text-sm text-slate-400">Sin cambios que resumir.</div>
              ) : (
                <ul className="list-disc space-y-0.5 pl-5 text-sm text-slate-200 marker:text-emerald-400">
                  {lineas.map((l, i) => <li key={i}>{l}</li>)}
                </ul>
              )}
            </div>
          );
        })()}

        <AlineacionesVehiculo intervenciones={intervenciones} onAbrir={abrirIntervencion} />

        {intervenciones.length > 0 && (
          <div className="mt-3">
            <div className="mb-1 text-[11px] font-bold uppercase text-slate-400">Intervenciones ({intervenciones.length})</div>
            <div className="space-y-2">
              {intervenciones.map((iv) => (
                <div key={iv.id} className="flex items-start justify-between gap-3 rounded-lg bg-slate-900 p-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                      <span>{iv.fecha}{iv.numero ? ` · ${iv.numero}` : ""} · {iv.n_operaciones} operación(es)</span>
                      <EtiquetasIntervencion i={iv} />
                    </div>
                    <div className="text-sm text-slate-200">{iv.resumen_ia || iv.resumen || "—"}</div>
                  </div>
                  <button onClick={() => abrirIntervencion(iv)} className="shrink-0 rounded-lg border border-sky-600 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-600/10">Visualizar</button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {verInterv && (
        <Modal title={`Intervención · ${verInterv.interv.fecha}`} onClose={() => setVerInterv(null)}>
          <div className="mb-3 rounded-lg border border-emerald-600/30 bg-emerald-500/5 p-3">
            <div className="mb-1 text-[11px] font-semibold uppercase text-emerald-300">Informe</div>
            <div className="whitespace-pre-line text-sm text-slate-200">{verInterv.interv.resumen_ia || verInterv.interv.resumen || "—"}</div>
          </div>
          {verInterv.interv.incidencias && verInterv.interv.incidencias.length > 0 && (
            <div className="mb-3 rounded-lg border border-red-600/30 bg-red-500/5 p-3 text-sm">
              <div className="mb-1 text-[11px] font-semibold uppercase text-red-300">Avería de origen</div>
              <ul className="space-y-0.5 text-slate-200">
                {verInterv.interv.incidencias.map((i, k) => (
                  <li key={k}>{i.codigo ?? "—"}: <span className="text-red-300">{(i.averias ?? []).join(" · ")}</span>{i.gravedad ? ` (${i.gravedad})` : ""}</li>
                ))}
              </ul>
            </div>
          )}
          {(verInterv.interv.montaje_antes || verInterv.interv.montaje_despues) && (() => {
            const antes = verInterv.interv.montaje_antes ?? [];
            const despues = verInterv.interv.montaje_despues ?? [];
            const antesPorPos = new Map(antes.map((s) => [s.posicion_id ?? "", s]));
            const cambiadas = new Set(
              despues.filter((d) => {
                const a = antesPorPos.get(d.posicion_id ?? "");
                return !a || a.marca !== d.marca || a.medida !== d.medida || a.mm !== d.mm;
              }).map((d) => d.posicion_id ?? "")
            );
            return (
              <div className="mb-3 flex gap-4 rounded-lg border border-slate-700 bg-slate-900/40 p-3">
                <PlanoSnapshot titulo="Antes (con la avería)" snap={antes} imagen={verInterv.interv.imagen_chasis} conAveria />
                <div className="flex items-center text-slate-500">→</div>
                <PlanoSnapshot titulo="Después" snap={despues} imagen={verInterv.interv.imagen_chasis} cambiadas={cambiadas} />
              </div>
            );
          })()}
          <TableWrap>
            <thead className="bg-slate-900"><tr>
              <th className={thCls}>Fecha</th><th className={thCls}>Tipo</th><th className={thCls}>Neumático</th><th className={thCls}>Posición</th><th className={thCls}>Motivo</th>
            </tr></thead>
            <tbody>
              {verInterv.ops.map((o) => (
                <tr key={o.id} className={`border-t border-slate-700/60 ${o.is_anulada ? "opacity-50" : ""}`}>
                  <td className={tdCls + " text-slate-400"}>{o.fecha_operacion}{esHistoricoAlbaran(o) ? " · hora desconocida" : o.created_at ? " · " + new Date(o.created_at).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : ""}</td>
                  <td className={tdCls + " text-slate-200"}>{TIPO_OPERACION_LABELS[o.tipo_operacion] ?? o.tipo_operacion}</td>
                  <td className={tdCls + " text-slate-400"}>{!esHistoricoAlbaran(o) ? (o.neumatico?.numero_interno ?? o.neumatico?.codigo_interno ?? "—")
                    : o.tipo_operacion === "desmontaje" ? textoRetirado(o) : textoNeumaticoHistorico(o)}</td>
                  <td className={tdCls + " text-slate-400"}>{esHistoricoAlbaran(o) ? textoPosicionHistorica(o.posicion_destino?.codigo_posicion, o.posicion_fuente) : <>{o.posicion_origen?.codigo_posicion ?? ""}{o.posicion_origen && o.posicion_destino ? " → " : ""}{o.posicion_destino?.codigo_posicion ?? ""}</>}</td>
                  <td className={tdCls + " text-slate-400"}>{o.motivo ? MOTIVO_OPERACION_LABELS[o.motivo] : "—"}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </Modal>
      )}

      {fichaRevision && (
        <Modal title={`Revisión del ${fechaHora(fichaRevision)}`} onClose={() => setFichaRevision(null)}>
          <div className="mb-2 text-[12px] text-slate-400">
            {fichaRevision.km_vehiculo ?? "—"} km · Estado: {fichaRevision.estado_revision}
            {fichaRevision.tecnico_nombre ? ` · Técnico: ${fichaRevision.tecnico_nombre}` : ""}
            {fichaRevision.observaciones ? ` · ${fichaRevision.observaciones}` : ""}
          </div>
          <TableWrap>
            <thead className="bg-slate-900"><tr>
              <th className={thCls}>Posición</th><th className={thCls}>Neumático</th><th className={thCls}>Profundidad</th>
              <th className={thCls}>Presión</th><th className={thCls}>Estado visual</th><th className={thCls}>Observaciones</th>
            </tr></thead>
            <tbody>
              {cargandoFicha ? <tr><td className={tdCls + " text-slate-500"} colSpan={6}>Cargando…</td></tr>
              : fichaDetalle.length === 0 ? <tr><td className={tdCls + " text-slate-500"} colSpan={6}>Sin datos.</td></tr>
              : fichaDetalle.map((d) => (
                <tr key={d.id} className="border-t border-slate-700/60">
                  <td className={tdCls + " font-semibold"}>{d.posicion?.codigo_posicion ?? "—"}</td>
                  <td className={tdCls + " text-slate-400"}>{d.neumatico ? (d.neumatico.numero_interno ?? d.neumatico.codigo_interno) : (d.neumatico_ausente ? "Ausente" : "—")}</td>
                  <td className={tdCls + " text-slate-400"}><CeldaProfundidad d={d} deltaUmbralMm={deltaIrregular} /></td>
                  <td className={tdCls + " text-slate-400"}>{d.no_accesible ? "—" : d.presion_bar != null ? `${presionTxt(d.presion_bar)} bar` : "—"}</td>
                  <td className={tdCls + " text-slate-400"}>{d.estado_visual ?? "—"}</td>
                  <td className={tdCls + " text-slate-400"}>{d.observaciones ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </Modal>
      )}

      {modalOps && (
        <Modal title="Histórico de operaciones" onClose={() => setModalOps(false)}>
          <input
            value={filtroOps}
            onChange={(e) => setFiltroOps(e.target.value)}
            placeholder="Buscar por nº de parte (OP-2026-000143), de línea (#123) o de neumático"
            className="mb-3 w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-500"
          />
          {(() => {
            const lineas = resumenOperaciones(operaciones);
            const r = resumenMontajes(operaciones);
            return lineas.length > 0 ? (
              <div className="mb-3 rounded-lg border border-emerald-600/30 bg-emerald-500/5 p-3">
                <div className="mb-1 text-[11px] font-semibold uppercase text-emerald-300">Resumen general</div>
                {/* Recuento por operaciones, no por posiciones conocidas: el
                    histórico importado trae gomas sin posición y antes salía
                    «Montados 2» de 4. */}
                <div className="mb-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-300" data-testid="resumen-recuento">
                  <span><b className="text-slate-100">{r.total}</b> {r.total === 1 ? "operación" : "operaciones"}</span>
                  {r.montajes > 0 && <span><b className="text-slate-100">{r.montajes}</b> {r.montajes === 1 ? "montaje" : "montajes"}{textoPorCondicion(r) ? `: ${textoPorCondicion(r)}` : ""}</span>}
                  {r.desmontajes > 0 && <span><b className="text-slate-100">{r.desmontajes}</b> {r.desmontajes === 1 ? "desmontaje" : "desmontajes"}</span>}
                  <span>
                    <b className="text-slate-100">{r.conPosicion}</b> con posición conocida
                    {r.posicionDeducida > 0 && r.posicionConfirmada > 0 && <> ({r.posicionConfirmada} confirmada{r.posicionConfirmada === 1 ? "" : "s"} · {r.posicionDeducida} deducida{r.posicionDeducida === 1 ? "" : "s"})</>}
                    {r.posicionDeducida > 0 && r.posicionConfirmada === 0 && <> (deducida{r.posicionDeducida === 1 ? "" : "s"}, no confirmada{r.posicionDeducida === 1 ? "" : "s"})</>}
                    {" "}· <b className="text-slate-100">{r.sinPosicion}</b> sin posición
                  </span>
                </div>
                <ul className="list-disc space-y-0.5 pl-5 text-sm text-slate-200 marker:text-emerald-400">
                  {lineas.map((l, i) => <li key={i}>{l}</li>)}
                </ul>
              </div>
            ) : null;
          })()}
          {/* Agrupado por INTERVENCIÓN: las operaciones de una misma visita al
              taller salen bajo un solo número de parte, en vez de como líneas
              sueltas que parecían trabajos independientes. */}
          {(() => {
            const q = filtroOps.trim().toUpperCase();
            const porIntervencion = new Map<string, OperacionNeumatico[]>();
            const sueltas: OperacionNeumatico[] = [];
            for (const o of operaciones) {
              if (o.intervencion_id) {
                const lista = porIntervencion.get(o.intervencion_id) ?? [];
                lista.push(o);
                porIntervencion.set(o.intervencion_id, lista);
              } else {
                sueltas.push(o);
              }
            }
            const bloques = intervenciones
              .map((i) => ({ i, ops: porIntervencion.get(i.id) ?? [] }))
              .filter(({ i, ops }) =>
                !q || (i.numero ?? "").toUpperCase().includes(q) ||
                (i.resumen ?? "").toUpperCase().includes(q) ||
                ops.some((o) => (o.neumatico?.numero_interno ?? "").toUpperCase().includes(q)
                  || `#${o.numero_operacion ?? ""}` === q));

            if (bloques.length === 0 && (sueltas.length === 0 || q)) {
              return <div className="text-sm text-slate-500">
                {q ? "Ningún parte coincide con la búsqueda." : "Este vehículo no tiene operaciones registradas."}
              </div>;
            }
            const cabecera = (
              <thead className="bg-slate-900"><tr>
                <th className={thCls}>Nº</th><th className={thCls}>Hora</th><th className={thCls}>Tipo</th>
                <th className={thCls}>Estado</th><th className={thCls}>Neumático</th>
                <th className={thCls}>Posición</th><th className={thCls}>Motivo</th>
              </tr></thead>
            );
            return (
              <div className="flex flex-col gap-3">
                {bloques.map(({ i, ops }) => (
                  <div key={i.id} className="rounded-lg border border-slate-700 bg-slate-900/60">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-slate-700 px-3 py-2">
                      <span className="font-mono text-[13px] font-bold text-sky-300">{i.numero ?? "sin número"}</span>
                      {esHistoricoAlbaran(i) && <span className="rounded bg-slate-700 px-1 text-[10px] uppercase text-slate-300" title={etiquetaHistorico(i)}>histórico importado</span>}
                      <span className="text-[12px] text-slate-300">
                        {i.fecha}
                        {esHistoricoAlbaran(i) ? " · hora desconocida" : i.created_at ? " · " + new Date(i.created_at).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : ""}
                      </span>
                      <span className="text-[12px] text-slate-500">
                        {i.n_operaciones} {i.n_operaciones === 1 ? "operación" : "operaciones"}
                      </span>
                      {i.resumen && <span className="w-full text-[12px] text-slate-400">{i.resumen}</span>}
                    </div>
                    {ops.length > 0 ? (
                      <TableWrap>{cabecera}<tbody>{ops.map(filaOperacion)}</tbody></TableWrap>
                    ) : (
                      // Puede pasar: listarOperaciones trae las 200 últimas, así
                      // que un parte viejo puede quedarse sin sus líneas.
                      <div className="px-3 py-2 text-[12px] text-slate-500">Sus operaciones no están entre las últimas cargadas.</div>
                    )}
                  </div>
                ))}
                {sueltas.length > 0 && !q && (
                  <div className="rounded-lg border border-amber-600/40 bg-amber-500/5">
                    <div className="border-b border-amber-600/30 px-3 py-2 text-[12px] text-amber-200">
                      Recién hechas, aún sin número: se agrupan solas al cerrar la intervención.
                    </div>
                    <TableWrap>{cabecera}<tbody>{sueltas.map(filaOperacion)}</tbody></TableWrap>
                  </div>
                )}
              </div>
            );
          })()}
        </Modal>
      )}
    </div>
  );
}

/**
 * Las alineaciones del vehículo, juntas: la última y la lista, con su tipo,
 * sus km y lo demás que se hizo en el mismo trabajo. Sin plazos: las
 * alineaciones no se hacen por km (Jordi, 02/12/2026). Al pulsar una se abre
 * su intervención.
 */
function AlineacionesVehiculo({ intervenciones, onAbrir }: { intervenciones: Intervencion[]; onAbrir: (i: Intervencion) => void }) {
  const lista = alineacionesDe(intervenciones);
  if (!lista.length) return null;
  const ultima = lista[0];
  const fecha = (f: string) => f.split("-").reverse().join("/");
  const km = (k: number | null) => (k == null ? "—" : `${k.toLocaleString("es-ES")} km`);
  const tipo = (t: "standard" | "compleja" | null) => (t === "compleja" ? "Compleja" : t === "standard" ? "Standard" : "—");
  return (
    <div className="mt-3 rounded-lg border border-teal-500/40 bg-slate-900 p-3">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[11px] font-bold uppercase text-teal-300">Alineaciones ({lista.length})</span>
        <span className="text-sm text-slate-200">Última: <b>{fecha(ultima.fecha)}</b> · {tipo(ultima.tipo)} · {km(ultima.km)}</span>
      </div>
      <TableWrap>
        <thead><tr>
          <th className={thCls}>Fecha</th><th className={thCls}>Tipo</th><th className={thCls + " text-right"}>Km</th>
          <th className={thCls}>Parte</th><th className={thCls}>En el mismo trabajo</th><th className={thCls} />
        </tr></thead>
        <tbody>
          {lista.map((a) => (
            <tr key={a.intervencion.id} className="border-t border-slate-700/60">
              <td className={tdCls + " text-slate-200"}>{fecha(a.fecha)}</td>
              <td className={tdCls + " text-slate-300"}>{tipo(a.tipo)}</td>
              <td className={tdCls + " text-right tabular-nums text-slate-300"}>{km(a.km)}</td>
              <td className={tdCls + " text-slate-400"}>{a.intervencion.numero ?? "—"}</td>
              <td className={tdCls}>
                {a.ademas.length ? <span className="inline-flex flex-wrap gap-1">{a.ademas.map((e) => <ChipEtiqueta key={e} e={e} />)}</span>
                  : <span className="text-[11px] text-slate-500">solo alineación</span>}
              </td>
              <td className={tdCls}>
                <button onClick={() => onAbrir(a.intervencion)} className="rounded border border-sky-600 px-2 py-0.5 text-[11px] font-semibold text-sky-300 hover:bg-sky-600/10">Ver</button>
              </td>
            </tr>
          ))}
        </tbody>
      </TableWrap>
    </div>
  );
}
