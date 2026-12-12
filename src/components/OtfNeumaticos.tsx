import { useEffect, useMemo, useRef, useState } from "react";

import { API_BASE, fetchWithTimeout, getAdminHeaders } from "../modules/workshopApi";
import {
  chocaConCambio, INTERVENCIONES, LADOS_PINCHAZO, lineasIntervenciones, NOMBRE_REPARACION, REPARACIONES,
  ruedasCambio, ruedasTocadas, TIPOS_INTERVENCION, ZONAS_PINCHAZO,
  type Intervencion, type TipoIntervencion,
} from "../modules/intervencionesRuedas";
import { PlanoTc } from "./tyrecontrol/PlanoTc";

/**
 * Las ruedas de un trabajo de OTF: el plano del vehículo tal como está en
 * TyreControl (su imagen y sus ruedas calibradas) para marcar qué se hace en
 * cada una —cambio, pinchazo, rayar, presión, permutar…— y, si se cambia
 * alguna, el catálogo de neumáticos de TyreControl para elegir cuál se monta.
 *
 * Se elige primero qué hacer (la «herramienta») y después se tocan las ruedas.
 *
 * Si la matrícula ya está en TyreControl, el plano es el suyo y cada rueda
 * enseña lo que lleva montado. Si no está, se elige el tipo de vehículo y se
 * dará de alta al registrar el montaje.
 */

export type PosicionPlano = {
  id: string; codigo: string; nombre: string; eje: number | null; lado: string | null;
  interiorExterior: string | null; x: number | null; y: number | null; w: number | null; h: number | null;
  montado: string | null;
};
type Tipo = { id: string; nombre: string; config: string | null; imagenUrl: string | null };
type Plano = { tipo: Tipo; imagenUrl: string | null; posiciones: PosicionPlano[] };
type Vehiculo = {
  estado: "FOUND" | "NOT_FOUND" | "AMBIGUOUS" | "MAPPING_ERROR" | "SIN_MATRICULA";
  motivo?: string; tcEmpresaId: string | null; empresaNombre: string | null;
  vehiculo: { id: string; tipoId: string | null; tipoNombre: string | null; medida: string | null } | null;
  plano: Plano | null; tipos: Tipo[];
};
type Referencia = { id: string; marca: string; modelo: string; medida: string; eje: string | null; texto: string };

/** Lo que se envía con el trabajo (server/otf/neumaticosTc.ts lo valida). */
export type NeumaticosTrabajo = {
  tcEmpresaId: string | null; tcVehiculoId: string | null; tcTipoVehiculoId: string;
  tipoNombre: string | null; config: string | null; imagenUrl: string | null;
  posiciones: PosicionPlano[]; seleccion: string[]; intervenciones?: Intervencion[];
  referenciaId: string | null; marca: string | null; modelo: string | null; medida: string;
  condicion: "nuevo" | "usado"; destinoRetirado: "descartado" | "almacen" | "reparacion";
};

async function leer<T>(ruta: string): Promise<T> {
  // fetchWithTimeout renueva la sesión si ha caducado; TyreControl puede tardar.
  const r = await fetchWithTimeout(`${API_BASE}${ruta}`, { headers: getAdminHeaders() }, 20000);
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? "No se ha podido consultar TyreControl");
  return r.json();
}

const corto = (p: PosicionPlano) => {
  if (p.eje == null) return p.codigo;
  const lado = /^d/i.test(p.lado ?? "") ? "DER" : "IZQ";
  const ie = /^int/i.test(p.interiorExterior ?? "") ? " INT" : /^ext/i.test(p.interiorExterior ?? "") ? " EXT" : "";
  return `E${p.eje} ${lado}${ie}`;
};

/**
 * El plano: imagen de TyreControl y una caja por rueda. Sin coordenadas, por ejes.
 * El dibujo es el de `PlanoTc` (compartido con el bloque «Ruedas» de la
 * asistencia); aquí solo se decide qué lleva cada caja y su aspecto en la OTF.
 */
export function PlanoRuedas({
  plano, seleccion, onToggle, compacto = false, intervenciones,
}: {
  plano: Pick<Plano, "imagenUrl" | "posiciones">; seleccion: string[]; onToggle?: (codigo: string) => void; compacto?: boolean;
  /** Con ellas, cada rueda lleva el color y el icono de lo que se le hace. */
  intervenciones?: Intervencion[] | null;
}) {
  const tiposDe = (codigo: string) =>
    (intervenciones ?? []).filter((i) => i.codigo === codigo).map((i) => i.tipo)
      .sort((a, b) => TIPOS_INTERVENCION.indexOf(a) - TIPOS_INTERVENCION.indexOf(b));
  return (
    <PlanoTc
      posiciones={plano.posiciones}
      imagenUrl={plano.imagenUrl}
      seleccion={seleccion}
      onToggle={onToggle}
      maxWidth={compacto ? 140 : 420}
      cajaRejilla={{ width: compacto ? 34 : 76, height: compacto ? 22 : 52 }}
      decorar={(p, on) => {
        const tipos = intervenciones ? tiposDe(p.codigo) : [];
        const color = tipos.length ? INTERVENCIONES[tipos[0]].color : null;
        return {
          className: `flex flex-col items-center justify-center overflow-hidden rounded-md border-2 px-0.5 text-center leading-tight ${
            color ? "text-white" : on ? "border-orange-300 bg-orange-600 text-white" : "border-slate-500 bg-slate-900/85 text-slate-300"
          } ${onToggle ? "cursor-pointer hover:border-orange-400" : "cursor-default"}`,
          estilo: color ? { borderColor: color, background: `${color}cc` } : undefined,
          contenido: (
            <>
              {tipos.length > 0 && <span className={compacto ? "text-[8px]" : "text-sm leading-none"}>{tipos.map((t) => INTERVENCIONES[t].icono).join("")}</span>}
              <span className={`font-black ${compacto ? "text-[8px]" : "text-[10px]"}`}>{!tipos.length && on ? "✓ " : ""}{corto(p)}</span>
              {!compacto && (
                <span className="w-full truncate text-[9px] font-medium opacity-80">
                  {tipos.length ? tipos.map((t) => INTERVENCIONES[t].etiqueta).join(" + ") : p.montado ?? "vacía"}
                </span>
              )}
            </>
          ),
        };
      }}
    />
  );
}

/** Caracteres de matrícula a partir de los que se busca el vehículo en TyreControl. */
const MIN_MATRICULA = 2;

export default function OtfNeumaticos({
  otfId, plate, onChange, inicial, herramientaInicial = "cambio",
}: {
  otfId: number; plate: string; onChange: (n: NeumaticosTrabajo | null, falta: string | null) => void;
  /** Al editar un trabajo: lo que tenía marcado. Se aplica una vez, cuando llega su plano. */
  inicial?: NeumaticosTrabajo | null;
  /** Lo que queda elegido al abrir (p. ej. «pinchazo» si la plantilla lo dice). */
  herramientaInicial?: TipoIntervencion;
}) {
  const [veh, setVeh] = useState<Vehiculo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tipoId, setTipoId] = useState("");
  const [plano, setPlano] = useState<Plano | null>(null);
  // Qué se hace en cada rueda; las ruedas marcadas salen de aquí.
  const [intervenciones, setIntervenciones] = useState<Intervencion[]>([]);
  const [herramienta, setHerramienta] = useState<TipoIntervencion>(herramientaInicial);
  const seleccion = useMemo(() => ruedasTocadas(intervenciones), [intervenciones]);
  const setSeleccion = (v: string[]) => { if (v.length === 0) setIntervenciones([]); };
  const [medida, setMedida] = useState("");
  const [busca, setBusca] = useState("");
  const [refs, setRefs] = useState<Referencia[]>([]);
  const [ref, setRef] = useState<Referencia | null>(null);
  const [condicion, setCondicion] = useState<"nuevo" | "usado">("nuevo");
  const [destino, setDestino] = useState<"descartado" | "almacen" | "reparacion">("descartado");
  const porAplicar = useRef<NeumaticosTrabajo | null>(inicial ?? null);

  // Editando: en cuanto está el plano del mismo tipo, se recupera lo marcado.
  useEffect(() => {
    const ini = porAplicar.current;
    if (!ini || !plano) return;
    if (plano.tipo.id !== ini.tcTipoVehiculoId) return;
    porAplicar.current = null;
    const codigos = new Set(plano.posiciones.map((p) => p.codigo));
    // Los trabajos de antes no traen intervenciones: todo lo marcado era cambio.
    setIntervenciones((ini.intervenciones ?? ini.seleccion.map((codigo) => ({ codigo, tipo: "cambio" as const })))
      .filter((i) => codigos.has(i.codigo)));
    setMedida(ini.medida);
    setCondicion(ini.condicion);
    setDestino(ini.destinoRetirado);
    if (ini.referenciaId) {
      setRef({
        id: ini.referenciaId, marca: ini.marca ?? "", modelo: ini.modelo ?? "", medida: ini.medida, eje: null,
        texto: [ini.marca, ini.modelo, ini.medida].filter(Boolean).join(" "),
      });
    } else if (ini.modelo) {
      setBusca(ini.modelo);
    }
  }, [plano]);

  // La matrícula: ¿está en TyreControl? Con antirrebote, mientras se escribe.
  const limpia = plate.toUpperCase().replace(/\s+/g, "");
  useEffect(() => {
    setVeh(null); setPlano(null); setSeleccion([]); setTipoId(""); setError(null);
    // Desde 2 caracteres: hay matrículas cortas (remolques, especiales, números
    // internos de flota). Con 5 de mínimo, «SM» no enseñaba el selector de tipo
    // y el botón pedía elegirlo igualmente: no había forma de seguir.
    if (limpia.length < MIN_MATRICULA) return;
    let vivo = true;
    const t = setTimeout(() => {
      leer<Vehiculo>(`/api/otf/${otfId}/tc-vehiculo?plate=${encodeURIComponent(limpia)}`)
        .then((v) => {
          if (!vivo) return;
          setVeh(v);
          if (v.plano) { setPlano(v.plano); setTipoId(v.plano.tipo.id); }
          else if (porAplicar.current) setTipoId(porAplicar.current.tcTipoVehiculoId);
          if (v.vehiculo?.medida && !porAplicar.current) setMedida(v.vehiculo.medida);
        })
        .catch((e) => vivo && setError(e.message));
    }, 500);
    return () => { vivo = false; clearTimeout(t); };
  }, [otfId, limpia]);

  // Vehículo nuevo: el plano del tipo elegido.
  useEffect(() => {
    if (!tipoId || veh?.estado === "FOUND") return;
    let vivo = true;
    setSeleccion([]);
    leer<Plano>(`/api/otf/tc/tipos/${tipoId}/plano`).then((p) => vivo && setPlano(p)).catch((e) => vivo && setError(e.message));
    return () => { vivo = false; };
  }, [tipoId, veh?.estado]);

  // El catálogo de la medida.
  useEffect(() => {
    // El elegido se conserva mientras siga siendo de esa medida (al editar llega ya elegido).
    const norm = (m: string) => m.replace(/\s/g, "").toUpperCase();
    setRef((r) => (r && norm(r.medida) === norm(medida) ? r : null));
    if (medida.replace(/\s/g, "").length < 7) { setRefs([]); return; }
    let vivo = true;
    const t = setTimeout(() => {
      leer<Referencia[]>(`/api/otf/tc/catalogo?medida=${encodeURIComponent(medida)}&q=${encodeURIComponent(busca)}`)
        .then((r) => vivo && setRefs(r)).catch(() => vivo && setRefs([]));
    }, 350);
    return () => { vivo = false; clearTimeout(t); };
  }, [medida, busca]);

  const ejes = useMemo(() => [...new Set((plano?.posiciones ?? []).map((p) => p.eje).filter((e): e is number => e != null))].sort(), [plano]);
  /*
   * Tocar una rueda con la herramienta elegida: la pone o la quita. Un cambio
   * y un pinchazo (o rayar, permutar, girar) no van juntos en la misma rueda:
   * el último que se pone manda. Permutar pide después a qué rueda va; si esa
   * rueda no se mueve a otro sitio, se intercambian las dos.
   */
  const toggle = (codigo: string) => setIntervenciones((lista) => {
    const ya = lista.some((i) => i.codigo === codigo && i.tipo === herramienta);
    if (ya) {
      const quitada = lista.filter((i) => !(i.codigo === codigo && i.tipo === herramienta));
      // Si era una permuta, la rueda de enfrente deja de volver aquí.
      return herramienta === "permutar"
        ? quitada.filter((i) => !(i.tipo === "permutar" && i.destino === codigo))
        : quitada;
    }
    const limpia = lista.filter((i) => i.codigo !== codigo
      || !(herramienta === "cambio" ? chocaConCambio(i.tipo) : chocaConCambio(herramienta) && i.tipo === "cambio"));
    return [...limpia, { codigo, tipo: herramienta, ...(herramienta === "permutar" ? { destino: null } : {}) }];
  });
  const marcarVarias = (codigos: string[]) => setIntervenciones((lista) => {
    const todas = codigos.every((c) => lista.some((i) => i.codigo === c && i.tipo === herramienta));
    if (todas) return lista.filter((i) => !(codigos.includes(i.codigo) && i.tipo === herramienta));
    let out = lista;
    for (const c of codigos) {
      if (out.some((i) => i.codigo === c && i.tipo === herramienta)) continue;
      out = out.filter((i) => i.codigo !== c
        || !(herramienta === "cambio" ? chocaConCambio(i.tipo) : chocaConCambio(herramienta) && i.tipo === "cambio"));
      out = [...out, { codigo: c, tipo: herramienta }];
    }
    return out;
  });
  const marcarEje = (eje: number) => marcarVarias((plano?.posiciones ?? []).filter((p) => p.eje === eje).map((p) => p.codigo));
  const cambiar = (codigo: string, tipo: TipoIntervencion, datos: Partial<Intervencion>) =>
    setIntervenciones((lista) => lista.map((i) => (i.codigo === codigo && i.tipo === tipo ? { ...i, ...datos } : i)));
  const permutarA = (codigo: string, destino: string) => setIntervenciones((lista) => {
    let out = lista.map((i) => (i.codigo === codigo && i.tipo === "permutar" ? { ...i, destino: destino || null } : i));
    // La de destino, si no se mueve a ningún sitio, viene a esta: es un intercambio.
    if (destino && !out.some((i) => i.codigo === destino && i.tipo === "permutar")) {
      out = [...out.filter((i) => !(i.codigo === destino && i.tipo === "cambio")), { codigo: destino, tipo: "permutar", destino: codigo }];
    }
    return out;
  });
  const hayCambio = ruedasCambio(intervenciones).length > 0;

  // Lo que se enviará, y qué falta.
  useEffect(() => {
    const falta = limpia.length < MIN_MATRICULA ? "Escribe la matrícula para ver el plano del vehículo."
      : !veh ? (error ?? "Consultando TyreControl…")
      : !plano ? (veh.estado === "FOUND" ? "El vehículo no tiene plano en TyreControl." : "Elige el tipo de vehículo (TyreControl) debajo de la casilla de neumáticos.")
      : seleccion.length === 0 ? "Elige qué hacer y marca las ruedas en el plano."
      : intervenciones.some((i) => i.tipo === "permutar" && !i.destino) ? "Elige a qué rueda pasa cada rueda que se permuta."
      : hayCambio && !medida.trim() ? "Indica la medida del neumático."
      : null;
    if (falta || !plano) { onChange(null, falta); return; }
    onChange({
      tcEmpresaId: veh?.tcEmpresaId ?? null, tcVehiculoId: veh?.vehiculo?.id ?? null,
      tcTipoVehiculoId: plano.tipo.id, tipoNombre: plano.tipo.nombre, config: plano.tipo.config, imagenUrl: plano.imagenUrl,
      posiciones: plano.posiciones, seleccion, intervenciones,
      referenciaId: hayCambio ? ref?.id ?? null : null, marca: hayCambio ? ref?.marca ?? null : null,
      modelo: hayCambio ? ref?.modelo ?? (busca.trim() || null) : null,
      medida: hayCambio ? medida.trim().toUpperCase() : "", condicion, destinoRetirado: destino,
    }, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plano, intervenciones, medida, ref, condicion, destino, busca, veh, limpia, error]);

  const inputCls = "w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100";
  if (limpia.length < MIN_MATRICULA) return <p className="text-xs text-slate-400">Escribe la matrícula para ver el plano del vehículo.</p>;
  if (error) return <p className="text-xs font-semibold text-amber-300">{error}</p>;
  if (!veh) return <p className="text-xs text-slate-400">Consultando TyreControl…</p>;

  const cambiadas = ruedasCambio(intervenciones);
  const quitaOcupadas = (plano?.posiciones ?? []).some((p) => cambiadas.includes(p.codigo) && p.montado);
  const nombreDe = (codigo: string) => {
    const p = plano?.posiciones.find((x) => x.codigo === codigo);
    return p ? corto(p) : codigo;
  };
  const neumaticoTexto = [ref?.marca, ref?.modelo ?? busca.trim(), medida].filter(Boolean).join(" ");
  return (
    <div className="space-y-3">
      {veh.estado === "FOUND" ? (
        <div className="rounded-lg border border-emerald-700 bg-emerald-950/60 px-3 py-2 text-xs text-emerald-100">
          <b>{limpia} ya está en TyreControl</b>{veh.empresaNombre ? ` (${veh.empresaNombre})` : ""}. {veh.vehiculo?.tipoNombre ?? ""}
          {plano?.tipo.config ? ` · ${plano.tipo.config}` : ""}. El plano muestra lo que lleva montado en cada rueda.
        </div>
      ) : veh.estado === "NOT_FOUND" ? (
        <div className="rounded-lg border border-blue-700 bg-blue-950/60 px-3 py-2 text-xs text-blue-100">
          <b>{limpia} no está en TyreControl.</b>{" "}
          {veh.tcEmpresaId
            ? <>Se dará de alta en <b>{veh.empresaNombre}</b> al registrar el montaje, con el tipo que elijas, y quedará «pendiente de validar».</>
            : <span className="text-amber-300">{veh.motivo}</span>}
        </div>
      ) : (
        <div className="rounded-lg border border-amber-700 bg-amber-950/60 px-3 py-2 text-xs text-amber-100">
          {veh.motivo ?? "No se ha podido identificar el vehículo en TyreControl."} Se guardarán las posiciones, pero no el montaje.
        </div>
      )}

      {veh.estado !== "FOUND" && (
        <select value={tipoId} onChange={(e) => setTipoId(e.target.value)} className={inputCls} aria-label="Tipo de vehículo de TyreControl">
          <option value="">— Tipo de vehículo (TyreControl) —</option>
          {veh.tipos.map((t) => <option key={t.id} value={t.id}>{t.nombre}{t.config ? ` · ${t.config}` : ""}</option>)}
        </select>
      )}

      {plano && (
        <div className="space-y-3">
          <div>
            <div className="mb-1.5 text-[11px] font-black uppercase tracking-wide text-slate-400">
              1 · Elige qué hacer <span className="font-medium normal-case tracking-normal">— y toca las ruedas en el plano</span>
            </div>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Qué se hace en las ruedas">
              {TIPOS_INTERVENCION.map((t) => {
                const d = INTERVENCIONES[t];
                const on = herramienta === t;
                return (
                  <button
                    key={t} type="button" role="radio" aria-checked={on} onClick={() => setHerramienta(t)}
                    data-testid={`herramienta-${t}`}
                    className={`flex items-center gap-1.5 rounded-lg border-2 px-2.5 py-1.5 text-xs font-bold ${on ? "text-white" : "border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500"}`}
                    style={on ? { borderColor: d.color, background: `${d.color}33` } : undefined}
                  >
                    <span>{d.icono}</span><span style={{ color: on ? "#fff" : d.color }}>{d.etiqueta}</span>
                    <span className="font-medium opacity-60">{d.ayuda}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <PlanoRuedas plano={plano} seleccion={seleccion} onToggle={toggle} intervenciones={intervenciones} />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {ejes.map((e) => (
                  <button key={e} type="button" onClick={() => marcarEje(e)} className="rounded-md border border-slate-600 bg-slate-800 px-2 py-1 text-xs font-semibold text-slate-200 hover:border-orange-400">
                    Eje {e}
                  </button>
                ))}
                {herramienta !== "permutar" && (
                  <button type="button" onClick={() => marcarVarias(plano.posiciones.map((p) => p.codigo))} className="rounded-md border border-slate-600 bg-slate-800 px-2 py-1 text-xs font-semibold text-slate-200">Todas</button>
                )}
                <button type="button" onClick={() => setSeleccion([])} className="rounded-md border border-slate-600 px-2 py-1 text-xs font-semibold text-slate-400">Ninguna</button>
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Con «{INTERVENCIONES[herramienta].etiqueta}» elegido, tocar una rueda la marca y volver a tocarla la quita. Una rueda puede llevar varias cosas (p. ej. pinchazo + presión).
              </p>
            </div>

            <div className="space-y-2">
              {intervenciones.length === 0 && (
                <div className="rounded-lg border border-dashed border-slate-700 px-3 py-6 text-center text-xs text-slate-400">
                  Elige arriba qué hacer y toca las ruedas en el plano.
                </div>
              )}
              {plano.posiciones.filter((p) => seleccion.includes(p.codigo)).flatMap((p) =>
                intervenciones.filter((i) => i.codigo === p.codigo && i.tipo !== "cambio")
                  .sort((a, b) => TIPOS_INTERVENCION.indexOf(a.tipo) - TIPOS_INTERVENCION.indexOf(b.tipo))
                  .map((i) => (
                    <FichaIntervencion
                      key={`${i.codigo}-${i.tipo}`} i={i} nombre={corto(p)} montado={p.montado}
                      posiciones={plano.posiciones.filter((x) => x.codigo !== p.codigo)} nombreDe={nombreDe}
                      onCambio={(d) => cambiar(i.codigo, i.tipo, d)}
                      onPermutar={(destino) => permutarA(i.codigo, destino)}
                      onQuitar={() => setIntervenciones((l) => l.filter((x) => !(x.codigo === i.codigo && x.tipo === i.tipo)))}
                      onPasarACambio={() => setIntervenciones((l) => [
                        ...l.filter((x) => !(x.codigo === i.codigo && chocaConCambio(x.tipo))),
                        { codigo: i.codigo, tipo: "cambio" },
                      ])}
                    />
                  )))}

              {hayCambio && (
                <div className="space-y-2 rounded-lg border-l-4 bg-slate-900/60 p-3" style={{ borderColor: INTERVENCIONES.cambio.color }}>
                  <div className="text-xs font-black text-slate-200">
                    🔄 Cambio · {cambiadas.map(nombreDe).join(", ")}
                    <span className="ml-2 font-medium text-slate-400">Neumático a montar · catálogo de TyreControl</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input placeholder="Medida (315/70R22.5)" value={medida} onChange={(e) => setMedida(e.target.value.toUpperCase())} className={inputCls} />
                    <select value={condicion} onChange={(e) => setCondicion(e.target.value as "nuevo" | "usado")} className={inputCls} aria-label="Estado del neumático">
                      <option value="nuevo">Nuevo</option>
                      <option value="usado">Usado</option>
                    </select>
                  </div>
                  <input placeholder="Buscar marca o modelo" value={busca} onChange={(e) => setBusca(e.target.value)} className={inputCls} />
                  <div className="max-h-44 overflow-y-auto rounded-lg border border-slate-700">
                    {refs.length === 0 && (
                      <div className="px-3 py-2 text-xs text-slate-400">
                        {medida.replace(/\s/g, "").length < 7 ? "Escribe la medida para ver el catálogo." : "No hay nada en el catálogo con esa medida y ese texto."}
                      </div>
                    )}
                    {refs.map((r) => (
                      <button key={r.id} type="button" onClick={() => setRef(ref?.id === r.id ? null : r)}
                        className={`flex w-full items-center justify-between gap-2 border-b border-slate-800 px-3 py-2 text-left text-sm ${ref?.id === r.id ? "bg-orange-950 font-bold text-orange-200" : "text-slate-200 hover:bg-slate-800"}`}>
                        <span>{r.marca} · {r.modelo}</span>
                        <span className="shrink-0 text-[11px] text-slate-400">{r.eje ?? ""}{ref?.id === r.id ? " ✓" : ""}</span>
                      </button>
                    ))}
                  </div>
                  {!ref && medida.trim() && (
                    <p className="text-[11px] text-amber-300">
                      Sin elegir uno del catálogo se guardan las posiciones y el texto, pero el montaje no se podrá registrar en TyreControl.
                    </p>
                  )}
                  {quitaOcupadas && (
                    <label className="block text-[11px] text-slate-400">Los que se quitan
                      <select value={destino} onChange={(e) => setDestino(e.target.value as typeof destino)} className={`${inputCls} mt-1`}>
                        <option value="descartado">De baja (se los lleva la furgoneta)</option>
                        <option value="almacen">Al almacén del cliente, como usados</option>
                        <option value="reparacion">A reparar</option>
                      </select>
                    </label>
                  )}
                </div>
              )}
            </div>
          </div>

          {intervenciones.length > 0 && (
            <div className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs" data-testid="resumen-ruedas">
              <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                El trabajo quedará así · en la OTF, el parte y el historial de TyreControl
              </div>
              {lineasIntervenciones(intervenciones, plano.posiciones, neumaticoTexto ? `${neumaticoTexto} (${condicion})` : undefined).map((l) => {
                const [rueda, ...resto] = l.split(": ");
                return <div key={l}><b className="text-amber-300">{rueda}</b> · <span className="text-slate-200">{resto.join(": ")}</span></div>;
              })}
              {veh.estado !== "FOUND" && intervenciones.some((i) => i.tipo !== "cambio" && i.tipo !== "revisar") && (
                <div className="mt-1 text-amber-300">
                  El vehículo no está en TyreControl: allí solo quedarán los cambios. Lo demás, en la OTF y el parte.
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const botonOpcion = (on: boolean) =>
  `rounded-md border px-2 py-1 text-xs ${on ? "border-slate-200 bg-slate-200 font-bold text-slate-900" : "border-slate-600 text-slate-300 hover:border-slate-400"}`;

/** Lo que pide cada intervención en su rueda: dónde está el pinchazo, los mm del rayado, los bar… */
function FichaIntervencion({
  i, nombre, montado, posiciones, nombreDe, onCambio, onPermutar, onQuitar, onPasarACambio,
}: {
  i: Intervencion; nombre: string; montado: string | null; posiciones: PosicionPlano[];
  nombreDe: (codigo: string) => string;
  onCambio: (d: Partial<Intervencion>) => void; onPermutar: (destino: string) => void;
  onQuitar: () => void; onPasarACambio: () => void;
}) {
  const d = INTERVENCIONES[i.tipo];
  const numero = (v: number | null | undefined) => (v == null ? "" : String(v).replace(".", ","));
  const leer = (t: string) => {
    const n = Number(t.replace(",", "."));
    return t.trim() === "" || !Number.isFinite(n) ? null : n;
  };
  const campo = "w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100";
  return (
    <div className="rounded-lg border-l-4 bg-slate-900/60 p-3" style={{ borderColor: d.color }} data-testid={`ficha-${i.codigo}-${i.tipo}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="text-xs font-black text-slate-100">{d.icono} {nombre} · {d.etiqueta}</div>
        <div className="flex items-center gap-2">
          {montado && <span className="text-[10px] text-slate-400">montado: {montado}</span>}
          <button type="button" onClick={onQuitar} aria-label={`Quitar ${d.etiqueta} de ${nombre}`} className="text-slate-500 hover:text-slate-200">✕</button>
        </div>
      </div>

      {i.tipo === "pinchazo" && (
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center gap-3">
            <CorteCubierta zona={i.zona ?? null} />
            <div className="flex flex-wrap gap-1">
              {ZONAS_PINCHAZO.map((z) => (
                <button key={z} type="button" className={botonOpcion(i.zona === z)} onClick={() => onCambio({ zona: i.zona === z ? null : z })}>
                  {z[0].toUpperCase() + z.slice(1)}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap gap-1">
            {LADOS_PINCHAZO.map((l) => (
              <button key={l} type="button" className={botonOpcion(i.lado === l)} onClick={() => onCambio({ lado: i.lado === l ? null : l })}>
                {l[0].toUpperCase() + l.slice(1)}
              </button>
            ))}
          </div>
          <div className="text-[11px] text-slate-400">Reparación</div>
          <div className="flex flex-wrap gap-1">
            {REPARACIONES.map((r) => (
              <button key={r} type="button" className={botonOpcion(i.reparacion === r)} onClick={() => onCambio({ reparacion: i.reparacion === r ? null : r })}>
                {NOMBRE_REPARACION[r][0].toUpperCase() + NOMBRE_REPARACION[r].slice(1)}
              </button>
            ))}
            <button type="button" onClick={onPasarACambio} className="rounded-md border border-red-500 px-2 py-1 text-xs text-red-300 hover:bg-red-950">
              No reparable → pasar a cambio
            </button>
          </div>
        </div>
      )}

      {i.tipo === "rayar" && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <label className="text-[11px] text-slate-400">Profundidad antes (mm)
            <input inputMode="decimal" className={campo} value={numero(i.mmAntes)} onChange={(e) => onCambio({ mmAntes: leer(e.target.value) })} />
          </label>
          <label className="text-[11px] text-slate-400">Después (mm)
            <input inputMode="decimal" className={campo} value={numero(i.mmDespues)} onChange={(e) => onCambio({ mmDespues: leer(e.target.value) })} />
          </label>
        </div>
      )}

      {i.tipo === "presion" && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <label className="text-[11px] text-slate-400">Encontrada (bar)
            <input inputMode="decimal" className={campo} value={numero(i.barEncontrada)} onChange={(e) => onCambio({ barEncontrada: leer(e.target.value) })} />
          </label>
          <label className="text-[11px] text-slate-400">Dejada (bar)
            <input inputMode="decimal" className={campo} value={numero(i.barDejada)} onChange={(e) => onCambio({ barDejada: leer(e.target.value) })} />
          </label>
        </div>
      )}

      {i.tipo === "permutar" && (
        <label className="mt-2 block text-[11px] text-slate-400">Pasa a
          <select className={campo} value={i.destino ?? ""} onChange={(e) => onPermutar(e.target.value)}>
            <option value="">— elige la rueda —</option>
            {posiciones.map((p) => <option key={p.codigo} value={p.codigo}>{nombreDe(p.codigo)}{p.montado ? ` · ${p.montado}` : " · vacía"}</option>)}
          </select>
        </label>
      )}

      {(i.tipo === "revisar" || i.tipo === "valvula" || i.tipo === "equilibrar" || i.tipo === "girar") && (
        <input
          placeholder={i.tipo === "revisar" ? "Qué hay que mirar (p. ej. corte en el flanco)" : "Nota (opcional)"}
          className={`${campo} mt-2`} value={i.nota ?? ""} maxLength={200}
          onChange={(e) => onCambio({ nota: e.target.value || null })}
        />
      )}
    </div>
  );
}

/** El corte de la cubierta, con la zona del pinchazo en rojo. */
function CorteCubierta({ zona }: { zona: string | null }) {
  const rojo = "#ef4444", gris = "#475569";
  return (
    <svg width="120" height="52" viewBox="0 0 120 52" aria-hidden="true" className="shrink-0">
      <path d="M8,50 Q8,8 30,6" fill="none" stroke={zona === "flanco" || zona === "hombro" ? (zona === "flanco" ? rojo : gris) : gris} strokeWidth="8" />
      <path d="M112,50 Q112,8 90,6" fill="none" stroke={zona === "flanco" ? rojo : gris} strokeWidth="8" />
      <path d="M22,8 Q26,6 34,5" fill="none" stroke={zona === "hombro" ? rojo : gris} strokeWidth="9" />
      <path d="M98,8 Q94,6 86,5" fill="none" stroke={zona === "hombro" ? rojo : gris} strokeWidth="9" />
      <line x1="34" y1="5" x2="86" y2="5" stroke={zona === "banda" ? rojo : gris} strokeWidth="9" />
      <text x="60" y="24" textAnchor="middle" fontSize="8" fill="#94a3b8">banda</text>
      <text x="18" y="24" fontSize="7" fill="#94a3b8">hombro</text>
      <text x="2" y="44" fontSize="7" fill="#94a3b8">flanco</text>
    </svg>
  );
}
