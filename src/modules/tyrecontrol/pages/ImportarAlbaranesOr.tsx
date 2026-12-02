import { useState } from "react";
import { Link } from "react-router-dom";
import {
  guardarParteGuiado, leerParteProveedor, listarMontajesVehiculo, listarPosiciones, listarVehiculos,
} from "../services/data";
import { claveDeParte, interpretar, type ProductoParteProveedor } from "../services/parteProveedor";
import {
  NOMBRE_ORIGEN, acciones, casarProducto, emparejar, faltaEnCambio, gomaDeTexto, gomasVendidas, lecturaDePareja,
  llevaReesculturado, normMatricula, numeroDeOperacion, origenDeOperacion, salidaDeAlmacen,
  type CambioDecidido, type GomaDeTexto, type LineaStock, type Origen, type PaginaLeida, type Pareja,
} from "../services/albaranesOr";
import { cerrarOperacion, estadoImportacion, guardarDocumentos, partirPdf, stockAlmacen } from "../services/albaranesOrApi";
import { baseMedida } from "../services/medidas";
import type { MontajeActual, PosicionVehiculo, Vehiculo } from "../types";

/**
 * Entrada de datos → «Albaranes y OR del taller».
 *
 * Comercial Sea manda un PDF con varias parejas albarán + OR. Cada pareja se
 * convierte en UNA operación: se lee, se propone y una persona confirma. Al
 * confirmar se guarda con `tc_guardar_parte_guiado` (las mismas funciones de
 * montaje que la tablet, con los permisos de quien confirma), se cierra la
 * operación y se le ligan los dos PDF. Reglas en services/albaranesOr.ts.
 */

const PROVEEDOR = "Comercial Sea";
/** «A almacén de la flota»: queda como usado en stock y sale en «Almacén de usados». */
const DESTINO_SALIENTE = "almacen_flota";

type Estado = "lista" | "bloqueada" | "ya" | "guardando" | "guardada" | "error";

interface Operacion {
  pareja: Pareja;
  numero: string | null;
  fecha: string | null;
  km: number | null;
  vehiculo: Vehiculo | null;
  posiciones: PosicionVehiculo[];
  montajes: MontajeActual[];
  stock: LineaStock[];
  productos: ProductoParteProveedor[];
  mediciones: Record<string, unknown>[];
  servicios: { servicio: string; cantidad: number; observaciones: string }[];
  serviciosSinCasar: string[];
  cambios: CambioDecidido[];
  reesculturado: boolean;
  salidaYaApuntada: boolean;
  avisos: string[];
  errores: string[];
  estado: Estado;
  resultado?: string;
  /** La operación ya guardada. */
  intervencionId?: string;
}

const NUEVA = (productos: ProductoParteProveedor[], usada: boolean): GomaDeTexto | null => {
  const l = productos.find((p) => (usada ? /USADAS?/i : /NUEVAS?/i).test(p.descripcion ?? "") && /CUBIERTAS?/i.test(p.descripcion ?? ""));
  return l ? gomaDeTexto(l.descripcion.replace(/.*CUBIERTAS?\s+(NUEVAS?|USADAS?)\s*/i, "")) : null;
};

function gomaPara(origen: Origen, productos: ProductoParteProveedor[], medidaVehiculo: string | null): GomaDeTexto | null {
  if (origen === "cliente_nuevo") return salidaDeAlmacen(productos) ?? NUEVA(productos, false);
  if (origen === "cliente_usado" || origen === "cliente_usado_sin_ficha") return NUEVA(productos, true) ?? (medidaVehiculo ? gomaDeTexto(medidaVehiculo) : null);
  return gomasVendidas(productos)[0] ?? null;
}

function decidirCambio(o: Operacion, posicionId: string, pedido: Origen): CambioDecidido {
  const pos = o.posiciones.find((p) => p.id === posicionId);
  const medidaVeh = o.montajes.find((m) => m.posicion_id === posicionId)?.neumatico?.medida ?? null;
  const goma = gomaPara(pedido, o.productos, medidaVeh);
  let origen = pedido;
  let productoId = origen === "proveedor_nuevo" || origen === "cliente_usado_sin_ficha" || !goma ? null
    : casarProducto(goma, o.stock, origen === "cliente_usado" ? "usado" : "nuevo")?.producto_id ?? null;
  // Una usada del cliente que no está en el almacén de usados: se monta sin ficha.
  if (origen === "cliente_usado" && !(o.stock.find((s) => s.producto_id === productoId)?.usado)) {
    origen = "cliente_usado_sin_ficha"; productoId = null;
  }
  return {
    posicionId, codigo: pos?.codigo_posicion ?? "?", origen, goma, productoId,
    haySaliente: o.montajes.some((m) => m.posicion_id === posicionId),
  };
}

function revisar(o: Operacion): Operacion {
  const errores = [...o.errores.filter((e) => !e.startsWith("Rueda "))];
  for (const c of o.cambios) {
    const f = faltaEnCambio(c);
    if (f) errores.push(`Rueda ${f}`);
  }
  const estado: Estado = o.estado === "ya" || o.estado === "guardada" ? o.estado : errores.length ? "bloqueada" : "lista";
  return { ...o, errores, estado };
}

export default function ImportarAlbaranesOr() {
  const [fase, setFase] = useState<"subir" | "leyendo" | "revisar">("subir");
  const [progreso, setProgreso] = useState("");
  const [error, setError] = useState("");
  const [paginas, setPaginas] = useState<string[]>([]);
  const [ops, setOps] = useState<Operacion[]>([]);
  const [sueltas, setSueltas] = useState<number[]>([]);
  const [guardandoTodas, setGuardandoTodas] = useState(false);

  async function onFichero(f: File | undefined) {
    if (!f) return;
    setError(""); setFase("leyendo");
    try {
      setProgreso("Partiendo el PDF…");
      const pgs = await partirPdf(f);
      setPaginas(pgs);

      // Página a página, de tres en tres: una que falle no tumba las demás.
      const leidas: PaginaLeida[] = pgs.map((_, i) => ({ indice: i, lectura: null }));
      let hechas = 0;
      const cola = pgs.map((_, i) => i);
      await Promise.all([0, 1, 2].map(async () => {
        while (cola.length) {
          const i = cola.shift()!;
          try { leidas[i].lectura = await leerParteProveedor({ dataUri: pgs[i], nombre: `${f.name} · página ${i + 1}` }); }
          catch (e) { leidas[i].error = (e as Error).message; }
          hechas++; setProgreso(`Leyendo página ${hechas} de ${pgs.length}…`);
        }
      }));

      setProgreso("Emparejando albaranes con su OR…");
      const { parejas, sueltas: otras } = emparejar(leidas);
      setSueltas(otras.map((p) => p.indice));
      const vehiculos = await listarVehiculos();
      const stockPorEmpresa = new Map<string, Promise<LineaStock[]>>();

      const resultado: Operacion[] = [];
      for (const pareja of parejas) {
        const l = lecturaDePareja(pareja);
        const v = vehiculos.find((x) => normMatricula(x.matricula) === normMatricula(l.matricula)) ?? null;
        const base: Operacion = {
          pareja, numero: numeroDeOperacion(l), fecha: pareja.fecha, km: l.km ?? null, vehiculo: v,
          posiciones: [], montajes: [], stock: [], productos: l.productos ?? [], mediciones: [], servicios: [],
          serviciosSinCasar: [], cambios: [], reesculturado: llevaReesculturado(l.productos ?? []), salidaYaApuntada: false,
          avisos: [...pareja.avisos], errores: [], estado: "lista",
        };
        if (!v) { resultado.push({ ...base, errores: [`El vehículo ${l.matricula ?? "(sin matrícula)"} no está dado de alta.`], estado: "bloqueada" }); continue; }
        if (!stockPorEmpresa.has(v.empresa_id)) stockPorEmpresa.set(v.empresa_id, stockAlmacen(v.empresa_id).catch(() => []));
        const [posiciones, montajes, stock] = await Promise.all([
          listarPosiciones(v.tipo_vehiculo_id ?? ""), listarMontajesVehiculo(v.id), stockPorEmpresa.get(v.empresa_id)!,
        ]);
        const p = interpretar(l, {
          posiciones: posiciones.map((x) => ({ id: x.id, codigo_posicion: x.codigo_posicion, nombre: x.nombre, eje: x.eje, orden_visual: x.orden_visual })),
          kmActual: Number(v.km_actual) || null,
          montajes: montajes.map((m) => ({ posicionId: m.posicion_id, numeroSerie: m.neumatico?.numero_serie ?? null, dot: m.neumatico?.dot ?? null })),
        });
        const avisos = [...base.avisos, ...p.avisos.filter((a) => !/cubierta|cubiertas|kilómetros del parte|no trae kilómetros/i.test(a))];
        if (l.numero_unidad && v.numero_unidad && String(l.numero_unidad).trim() !== String(v.numero_unidad).trim()) {
          avisos.push(`El albarán dice Nº de vehículo ${l.numero_unidad} y la ficha ${v.numero_unidad}.`);
        }
        // Sin ruedas que tocar, el plano da igual; y el nº de PT no hace falta si hay albarán.
        const errores = p.errores.filter((e) => !(/número de PT/.test(e) && l.albaran_numero) && !(p.cambios.length === 0 && /plano/.test(e)));
        let op: Operacion = {
          ...base, posiciones, montajes, stock, avisos, errores,
          mediciones: p.mediciones.map((m) => ({
            posicion_id: m.posicionId, neumatico_id: montajes.find((x) => x.posicion_id === m.posicionId)?.neumatico_id ?? null,
            profundidad_mm: m.profundidadMm, presion_bar: m.presionBar, metodo_profundidad: "manual", metodo_presion: "manual",
          })),
          servicios: p.servicios.map((s) => ({ servicio: s.codigo, cantidad: s.cantidad, observaciones: s.origen })),
          serviciosSinCasar: p.serviciosSinCasar,
        };
        op.cambios = p.cambios.map((c) => decidirCambio(op, c.posicionId, origenDeOperacion(c.operacion) ?? "proveedor_nuevo"));
        if (!op.numero) op.errores.push("No se ha leído el número de albarán ni de OR: es lo que evita importarla dos veces.");
        op = revisar(op);
        resultado.push(op);
      }

      // Lo que ya está dentro, y los albaranes que el módulo Almacén ya descontó.
      const porEmpresa = new Map<string, Operacion[]>();
      for (const o of resultado) if (o.vehiculo) porEmpresa.set(o.vehiculo.empresa_id, [...(porEmpresa.get(o.vehiculo.empresa_id) ?? []), o]);
      for (const [empresaId, lista] of porEmpresa) {
        const est = await estadoImportacion(empresaId,
          lista.map((o) => o.pareja.albaran?.lectura?.albaran_numero ?? "").filter(Boolean),
          lista.map((o) => o.pareja.or?.lectura?.pt_numero ?? "").filter(Boolean)).catch(() => null);
        if (!est) continue;
        for (const o of lista) {
          const alb = o.pareja.albaran?.lectura?.albaran_numero ?? null;
          const ya = est.importados.find((d) => d.numero === alb || d.numero === o.pareja.or?.lectura?.pt_numero);
          if (ya) { o.estado = "ya"; o.resultado = `Ya importada${ya.parte ? ` como ${ya.parte}` : ""}.`; }
          if (alb && est.salidasApuntadas.includes(alb)) {
            o.salidaYaApuntada = true;
            o.avisos.push(`El albarán ${alb} ya tiene su salida apuntada en el Almacén: las nuevas del cliente se montan sin volver a descontar.`);
          }
        }
      }
      setOps(resultado.map(revisar));
      setFase("revisar");
    } catch (e) {
      setError((e as Error).message);
      setFase("subir");
    }
  }

  function cambiar(i: number, f: (o: Operacion) => Operacion) {
    setOps((xs) => xs.map((o, j) => (j === i ? revisar(f(o)) : o)));
  }

  async function confirmar(i: number) {
    const o = ops[i];
    if (!o.vehiculo || o.estado !== "lista") return;
    cambiar(i, (x) => ({ ...x, estado: "guardando" }));
    try {
      const v = o.vehiculo;
      const desde = new Date(Date.now() - 5000).toISOString();
      const obs = [`Albarán ${o.pareja.albaran?.lectura?.albaran_numero ?? "—"}`, `OR ${o.pareja.or?.lectura?.pt_numero ?? "—"}`,
        `de ${PROVEEDOR}`, o.km ? `· ${o.km.toLocaleString("es-ES")} km` : ""].join(" ").trim();
      const r = await guardarParteGuiado({
        clave: claveDeParte("comercial_sea_albaran", o.numero ?? ""),
        vehiculo_id: v.id,
        // Los km del albarán van en cada operación, no a la ficha del vehículo.
        km: null, sin_cuentakilometros: false, lugar_servicio: "taller",
        observaciones: [obs, ...o.serviciosSinCasar.map((s) => `· ${s}`)].join("\n"),
        mediciones: o.mediciones,
        acciones: acciones(o.cambios, {
          vehiculoId: v.id, km: o.km, fecha: o.fecha, destinoSaliente: DESTINO_SALIENTE, observacion: obs,
          reesculturado: o.reesculturado, salidaYaApuntada: o.salidaYaApuntada, proveedor: PROVEEDOR,
        }),
        servicios: o.servicios,
      });
      const cierre = r.ya_guardado ? null : await cerrarOperacion({ vehiculoId: v.id, intervencionId: r.intervencion_id, desde }).catch(() => null);
      const docs = [
        o.pareja.albaran && { tipo: "albaran" as const, pagina: o.pareja.albaran, numero: o.pareja.albaran.lectura?.albaran_numero },
        o.pareja.or && { tipo: "or" as const, pagina: o.pareja.or, numero: o.pareja.or.lectura?.pt_numero ?? o.pareja.or.lectura?.or_numero },
      ].filter((d): d is { tipo: "albaran" | "or"; pagina: PaginaLeida; numero: string } => !!d && !!d.numero);
      const total = o.productos.reduce((a, p) => a + (p.precio_total ?? 0), 0);
      await guardarDocumentos(r.intervencion_id, o.fecha, docs.map((d) => ({
        tipo: d.tipo, numero: d.numero, fecha: o.fecha, importe: d.tipo === "albaran" ? Math.round(total * 100) / 100 : null,
        proveedor: PROVEEDOR, paginas: [paginas[d.pagina.indice]],
      })));
      const numero = cierre?.numero ?? r.numero;
      cambiar(i, (x) => ({ ...x, estado: "guardada", intervencionId: r.intervencion_id, resultado: r.ya_guardado
        ? `Ya estaba guardada${numero ? ` como ${numero}` : ""}; documentos ligados.`
        : `Guardada${numero ? ` como ${numero}` : ""}.`, avisos: [...x.avisos, ...(r.avisos ?? [])] }));
    } catch (e) {
      cambiar(i, (x) => ({ ...x, estado: "error", resultado: (e as Error).message }));
    }
  }

  async function confirmarTodas() {
    setGuardandoTodas(true);
    for (let i = 0; i < ops.length; i++) if (ops[i].estado === "lista") await confirmar(i);
    setGuardandoTodas(false);
  }

  const ver = (indice: number) => {
    const d = paginas[indice];
    const bytes = Uint8Array.from(atob(d.slice(d.indexOf(",") + 1)), (c) => c.charCodeAt(0));
    window.open(URL.createObjectURL(new Blob([bytes], { type: "application/pdf" })), "_blank");
  };

  const listas = ops.filter((o) => o.estado === "lista").length;

  return (
    <div className="space-y-4 p-4 text-slate-200">
      <div>
        <h1 className="text-lg font-bold">Albaranes y OR del taller</h1>
        <p className="max-w-3xl text-sm text-slate-400">
          Sube el PDF de {PROVEEDOR} con los albaranes y sus OR. Cada albarán con su OR es <b>una operación</b>: se montan
          las gomas (las nuevas del cliente se descuentan de su almacén, las usadas salen del almacén de usados y las
          nuevas vendidas por el taller se dan de alta), lo que se quita va al almacén de usados, y el albarán y la OR
          quedan ligados con su PDF. <b>No se guarda nada hasta que confirmas.</b>
        </p>
      </div>

      {error && <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200">{error}</div>}

      {fase === "subir" && (
        <label className="block max-w-xl cursor-pointer rounded-lg border-2 border-dashed border-slate-600 bg-slate-800 p-6 text-center hover:border-sky-500">
          <input id="pdf-albaranes" type="file" accept="application/pdf" className="hidden" onChange={(e) => void onFichero(e.target.files?.[0])} />
          <div className="text-sm font-semibold">Elegir el PDF de albaranes y OR</div>
          <div className="mt-1 text-[12px] text-slate-400">Hasta 60 páginas. Se lee página a página.</div>
        </label>
      )}

      {fase === "leyendo" && <div className="rounded-lg bg-slate-800 p-4 text-sm text-slate-300">{progreso}</div>}

      {fase === "revisar" && (
        <>
          <div className="flex flex-wrap items-center gap-3 rounded-lg bg-slate-800 p-3 text-sm">
            <span><b>{ops.length}</b> operaciones en {paginas.length} páginas</span>
            <span className="text-emerald-300">{listas} listas</span>
            <span className="text-amber-300">{ops.filter((o) => o.estado === "bloqueada").length} por revisar</span>
            <span className="text-slate-400">{ops.filter((o) => o.estado === "ya" || o.estado === "guardada").length} ya dentro</span>
            {sueltas.length > 0 && <span className="text-slate-400">· páginas sin leer: {sueltas.map((s) => s + 1).join(", ")}</span>}
            <button onClick={() => void confirmarTodas()} disabled={!listas || guardandoTodas}
              className="ml-auto rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50">
              {guardandoTodas ? "Guardando…" : `Confirmar las ${listas} listas`}
            </button>
            <button onClick={() => { setFase("subir"); setOps([]); setPaginas([]); }} className="rounded-lg border border-slate-600 px-3 py-1.5 text-xs">Otro PDF</button>
          </div>
          {ops.map((o, i) => <Tarjeta key={o.pareja.clave} o={o} onVer={ver} onConfirmar={() => void confirmar(i)} onCambiar={(f) => cambiar(i, f)} />)}
        </>
      )}
    </div>
  );
}

const COLOR: Record<Estado, string> = {
  lista: "border-emerald-600/50", bloqueada: "border-amber-500/60", ya: "border-slate-600 opacity-70",
  guardando: "border-sky-500", guardada: "border-emerald-500 bg-emerald-500/5", error: "border-rose-500",
};

function Tarjeta({ o, onVer, onConfirmar, onCambiar }: {
  o: Operacion; onVer: (i: number) => void; onConfirmar: () => void; onCambiar: (f: (o: Operacion) => Operacion) => void;
}) {
  const alb = o.pareja.albaran?.lectura, or = o.pareja.or?.lectura;
  const editable = o.estado === "lista" || o.estado === "bloqueada" || o.estado === "error";
  const libres = o.posiciones.filter((p) => !o.cambios.some((c) => c.posicionId === p.id));
  const opcionesProducto = (c: CambioDecidido) => o.stock.filter((s) =>
    c.goma?.medida && s.medida && baseMedida(s.medida) === baseMedida(c.goma.medida) && (c.origen === "cliente_usado" ? s.usado > 0 : s.nuevo > 0));

  return (
    <div className={`rounded-lg border bg-slate-800 p-3 ${COLOR[o.estado]}`}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <b className="text-base">{o.vehiculo?.matricula ?? o.pareja.matricula ?? "—"}</b>
        {o.vehiculo?.numero_unidad && <span className="rounded border border-slate-600 px-1.5 text-[11px]">Nº {o.vehiculo.numero_unidad}</span>}
        <span className="text-[12px] text-slate-400">{o.fecha?.split("-").reverse().join("/") ?? "—"} · {o.km ? `${o.km.toLocaleString("es-ES")} km` : "sin km"}</span>
        {o.pareja.albaran && <button onClick={() => onVer(o.pareja.albaran!.indice)} className="rounded bg-slate-700 px-2 py-0.5 text-[11px] hover:bg-slate-600">📄 Albarán {alb?.albaran_numero ?? "?"}</button>}
        {o.pareja.or && <button onClick={() => onVer(o.pareja.or!.indice)} className="rounded bg-slate-700 px-2 py-0.5 text-[11px] hover:bg-slate-600">📄 OR {or?.pt_numero ?? or?.or_numero ?? "?"}</button>}
        {or?.tecnico && <span className="text-[11px] text-slate-500">técnico {or.tecnico}</span>}
        <div className="ml-auto flex items-center gap-2">
          {o.resultado && <span className={`text-[12px] ${o.estado === "error" ? "text-rose-300" : "text-emerald-300"}`}>{o.resultado}</span>}
          {(o.estado === "lista" || o.estado === "guardando") && (
            <button onClick={onConfirmar} disabled={o.estado === "guardando"} className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-bold text-white disabled:opacity-50">
              {o.estado === "guardando" ? "Guardando…" : "Confirmar"}
            </button>
          )}
        </div>
      </div>

      {o.cambios.length > 0 ? (
        <table className="mb-2 w-full text-xs">
          <thead className="text-[10px] uppercase text-slate-500">
            <tr><th className="py-1 text-left">Rueda</th><th className="py-1 text-left">Entra</th><th className="py-1 text-left">Neumático</th><th className="py-1 text-left">Sale</th><th /></tr>
          </thead>
          <tbody>
            {o.cambios.map((c, k) => (
              <tr key={c.posicionId} className="border-t border-slate-700/60">
                <td className="py-1 font-semibold">{c.codigo.replace(/_/g, " ")}</td>
                <td className="py-1">
                  <select id={`origen-${o.pareja.clave}-${k}`} value={c.origen} disabled={!editable}
                    onChange={(e) => onCambiar((x) => ({ ...x, cambios: x.cambios.map((y) => (y.posicionId === c.posicionId ? decidirCambio(x, c.posicionId, e.target.value as Origen) : y)) }))}
                    className="rounded border border-slate-600 bg-slate-900 px-1 py-0.5 text-xs">
                    {(Object.keys(NOMBRE_ORIGEN) as Origen[]).map((g) => <option key={g} value={g}>{NOMBRE_ORIGEN[g]}</option>)}
                  </select>
                </td>
                <td className="py-1">
                  {c.origen === "cliente_usado_sin_ficha" ? (
                    <span className="text-amber-300">{`${c.goma?.medida ?? "medida ?"} · no hay usadas de esa medida en el almacén de usados`}</span>
                  ) : c.origen === "proveedor_nuevo" ? (
                    <span>{c.goma ? `${c.goma.marca ?? ""} ${c.goma.modelo ?? ""} ${c.goma.medida ?? ""}`.trim() : <span className="text-amber-300">el albarán no factura ninguna cubierta</span>}</span>
                  ) : (
                    <select id={`producto-${o.pareja.clave}-${k}`} value={c.productoId ?? ""} disabled={!editable}
                      onChange={(e) => onCambiar((x) => ({ ...x, cambios: x.cambios.map((y) => (y.posicionId === c.posicionId ? { ...y, productoId: e.target.value || null } : y)) }))}
                      className="max-w-[260px] rounded border border-slate-600 bg-slate-900 px-1 py-0.5 text-xs">
                      <option value="">— sin stock de {c.goma?.medida ?? "esa medida"} —</option>
                      {opcionesProducto(c).map((s) => (
                        <option key={s.producto_id} value={s.producto_id}>{`${s.marca ?? ""} ${s.modelo ?? ""} ${s.medida ?? ""} (${c.origen === "cliente_usado" ? s.usado : s.nuevo} en stock)`}</option>
                      ))}
                    </select>
                  )}
                </td>
                <td className="py-1 text-slate-400">{c.haySaliente ? "al almacén de usados" : "—"}</td>
                <td className="py-1 text-right">
                  {editable && <button onClick={() => onCambiar((x) => ({ ...x, cambios: x.cambios.filter((y) => y.posicionId !== c.posicionId) }))} className="text-slate-500 hover:text-rose-300" title="Quitar">✕</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="mb-2 text-[12px] text-slate-400">Sin cambio de neumáticos: se guarda como operación de servicio{o.mediciones.length ? ", con sus mediciones" : ""}.</div>
      )}
      {editable && libres.length > 0 && (
        <select id={`anadir-${o.pareja.clave}`} value="" onChange={(e) => e.target.value && onCambiar((x) => ({ ...x, cambios: [...x.cambios, decidirCambio(x, e.target.value, "proveedor_nuevo")] }))}
          className="mb-2 rounded border border-slate-600 bg-slate-900 px-1 py-0.5 text-xs text-slate-300">
          <option value="">+ Añadir una rueda cambiada…</option>
          {libres.map((p) => <option key={p.id} value={p.id}>{p.codigo_posicion.replace(/_/g, " ")}</option>)}
        </select>
      )}

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-400">
        {o.servicios.length > 0 && <span>Servicios: {o.servicios.map((s) => `${s.servicio.replace(/_/g, " ")} ×${s.cantidad}`).join(", ")}</span>}
        {o.serviciosSinCasar.length > 0 && <span>En observaciones: {o.serviciosSinCasar.join(" · ")}</span>}
        {o.reesculturado && <span>Usadas reesculturadas</span>}
        {o.mediciones.length > 0 && <span>{o.mediciones.length} mediciones</span>}
      </div>
      {o.avisos.length > 0 && <ul className="mt-1 list-disc pl-5 text-[11px] text-amber-300">{o.avisos.map((a, k) => <li key={k}>{a}</li>)}</ul>}
      {o.errores.length > 0 && <ul className="mt-1 list-disc pl-5 text-[11px] text-rose-300">{o.errores.map((a, k) => <li key={k}>{a}</li>)}</ul>}
      {o.estado === "guardada" && o.intervencionId && (
        <Link to={`/tyrecontrol/intervenciones/${o.intervencionId}`} className="mt-1 inline-block text-[12px] text-sky-300 hover:underline">Ver la operación →</Link>
      )}
    </div>
  );
}
