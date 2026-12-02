import { useState } from "react";
import { Link } from "react-router-dom";
import {
  guardarParteGuiado, leerParteProveedor, listarMontajesVehiculo, listarPosiciones, listarUsadosAlmacen, listarVehiculos,
} from "../services/data";
import { claveDeParte, interpretar, type ProductoParteProveedor } from "../services/parteProveedor";
import {
  MM_REESCULTURADO, NOMBRE_ORIGEN, acciones, casarProducto, emparejar, faltaEnCambio, gomaDeTexto, gomasVendidas,
  buscarVehiculo, esDeTacografo, lecturaDePareja, llevaReesculturado, numeroDeOperacion, origenDeOperacion, ponerSalida, quitarCambio, salidaDeAlmacen, tipoDePagina,
  type CambioDecidido, type GomaDeTexto, type LineaStock, type Origen, type PaginaLeida, type Pareja, type SaleDe,
} from "../services/albaranesOr";
import { cerrarOperacion, estadoImportacion, guardarDocumentos, partirPdf, stockAlmacen } from "../services/albaranesOrApi";
import { baseMedida } from "../services/medidas";
import { supabase } from "../services/supabase";
import type { MontajeActual, PosicionVehiculo, UsadoEnAlmacen, Vehiculo } from "../types";

/**
 * Entrada de datos → «Albaranes y OR del taller».
 *
 * Comercial Sea manda un PDF con varias parejas albarán + OR. Cada pareja se
 * convierte en UNA operación: se lee, se propone y una persona confirma. Al
 * confirmar se guarda con `tc_guardar_parte_guiado` (las mismas funciones de
 * montaje que la tablet, con los permisos de quien confirma), se cierra la
 * operación y se le ligan los dos PDF. Reglas en services/albaranesOr.ts.
 *
 * Las usadas del cliente se ESCOGEN una a una del almacén de usados (dos
 * ruedas no pueden coger la misma goma, en todo el PDF), y si el albarán
 * factura RAYADO quedan reesculturadas a 8 mm (Jordi, 02/12/2026).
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
  usados: UsadoEnAlmacen[];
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
  /** La operación ya guardada (en esta sesión o antes). */
  intervencionId?: string;
  /** Documentos de esta pareja que ya están ligados a la operación. */
  docsYa?: string[];
  /** Albarán de tacógrafo: se guarda como intervención de tacógrafo, sin neumáticos. */
  tacografo?: boolean;
}

/** El resumen que verá el historial del vehículo en una operación sin neumáticos. */
function resumenSinNeumaticos(o: Operacion): string {
  const lineas = o.productos.map((p) => (p.descripcion ?? "").trim()).filter((d) => d && !/^N\W{0,2}\s*VEH[IÍ]CULO/i.test(d));
  return `${o.tacografo ? "Tacógrafo" : "Servicio"}${o.numero ? ` · ${o.numero}` : ""}: ${lineas.join(", ") || "sin detalle"}`.slice(0, 500);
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

/** Las usadas del almacén que valen para esa goma: misma medida, de más dibujo a menos. */
function usadasPara(o: Operacion, goma: GomaDeTexto | null): UsadoEnAlmacen[] {
  if (!goma?.medida) return [];
  return o.usados.filter((u) => u.medida && baseMedida(u.medida) === baseMedida(goma.medida!))
    .sort((a, b) => (Number(b.profundidad_actual_mm) || 0) - (Number(a.profundidad_actual_mm) || 0));
}

/** Las gomas usadas ya cogidas por otras ruedas, en todo el PDF. */
const ocupadasEn = (ops: Operacion[], salvo?: { op: string; pos: string }) => new Set(ops.flatMap((o) =>
  o.cambios.filter((c) => c.neumaticoId && !(salvo && o.pareja.clave === salvo.op && c.posicionId === salvo.pos))
    .map((c) => c.neumaticoId as string)));

function decidirCambio(o: Operacion, posicionId: string, pedido: Origen, ocupadas: Set<string>): CambioDecidido {
  const pos = o.posiciones.find((p) => p.id === posicionId);
  const medidaVeh = o.montajes.find((m) => m.posicion_id === posicionId)?.neumatico?.medida ?? null;
  const goma = gomaPara(pedido, o.productos, medidaVeh);
  let origen = pedido;
  let neumaticoId: string | null = null;
  let productoId: string | null = null;
  if (origen === "cliente_nuevo" && goma) productoId = casarProducto(goma, o.stock, "nuevo")?.producto_id ?? null;
  if (origen === "cliente_usado") {
    const libre = usadasPara(o, goma).find((u) => !ocupadas.has(u.neumatico_id));
    // Ninguna de esa medida en el almacén de usados: se monta sin ficha.
    if (libre) { neumaticoId = libre.neumatico_id; ocupadas.add(libre.neumatico_id); } else origen = "cliente_usado_sin_ficha";
  }
  return {
    posicionId, codigo: pos?.codigo_posicion ?? "?", origen, goma, productoId, neumaticoId,
    haySaliente: o.montajes.some((m) => m.posicion_id === posicionId),
  };
}

function revisar(o: Operacion): Operacion {
  const errores = [...o.errores.filter((e) => !e.startsWith("Rueda "))];
  for (const c of o.cambios) {
    const f = faltaEnCambio(c);
    if (f) errores.push(`Rueda ${f}`);
  }
  const estado: Estado = ["ya", "guardada", "guardando"].includes(o.estado) ? o.estado : errores.length ? "bloqueada" : "lista";
  return { ...o, errores, estado };
}

type EnControl = { fecha: string; tipo: string | null } | null | "sin_mirar";

/** ¿Hay ya una intervención del centro de tacógrafos para ese vehículo, de esa semana? */
async function enControlTacografos(vehiculoId: string, fecha: string | null): Promise<EnControl> {
  if (!fecha) return "sin_mirar";
  const d = new Date(`${fecha}T12:00:00Z`);
  const dia = (n: number) => new Date(d.getTime() + n * 86_400_000).toISOString().slice(0, 10);
  const { data, error } = await supabase.from("tc_tacografo_intervenciones").select("fecha, tipo_operacion")
    .eq("vehiculo_id", vehiculoId).gte("fecha", dia(-7)).lte("fecha", dia(7)).order("fecha", { ascending: false }).limit(1);
  if (error) return "sin_mirar";
  const r = (data ?? [])[0] as { fecha: string; tipo_operacion: string | null } | undefined;
  return r ? { fecha: r.fecha, tipo: r.tipo_operacion } : null;
}

export default function ImportarAlbaranesOr() {
  const [fase, setFase] = useState<"subir" | "leyendo" | "revisar">("subir");
  const [progreso, setProgreso] = useState("");
  const [error, setError] = useState("");
  const [nombre, setNombre] = useState("");
  const [paginas, setPaginas] = useState<string[]>([]);
  const [leidas, setLeidas] = useState<PaginaLeida[]>([]);
  const [ops, setOps] = useState<Operacion[]>([]);
  const [guardandoTodas, setGuardandoTodas] = useState(false);
  const [reintentando, setReintentando] = useState<number | null>(null);

  /** De las páginas leídas, las operaciones. Las ya guardadas en esta sesión se conservan. */
  async function construir(ls: PaginaLeida[], previas: Operacion[]) {
    const { parejas } = emparejar(ls);
    const vehiculos = await listarVehiculos();
    const stockPor = new Map<string, Promise<LineaStock[]>>();
    const usadosPor = new Map<string, Promise<UsadoEnAlmacen[]>>();
    const ocupadas = ocupadasEn(previas.filter((p) => p.estado === "guardada"));
    const resultado: Operacion[] = [];

    for (const pareja of parejas) {
      const hecha = previas.find((p) => p.pareja.clave === pareja.clave && (p.estado === "guardada" || p.estado === "guardando"));
      if (hecha) { resultado.push(hecha); continue; }
      const l = lecturaDePareja(pareja);
      const encontrado = buscarVehiculo(l.matricula, l.numero_unidad, vehiculos);
      const v = encontrado?.vehiculo ?? null;
      const avisos = [...pareja.avisos, ...(encontrado?.aviso ? [encontrado.aviso] : [])];
      const tacografo = [pareja.albaran, pareja.or].every((d) => !d || esDeTacografo(d.lectura));
      const base: Operacion = {
        pareja, numero: numeroDeOperacion(l), fecha: pareja.fecha, km: l.km ?? null, vehiculo: v,
        posiciones: [], montajes: [], stock: [], usados: [], productos: l.productos ?? [], mediciones: [], servicios: [],
        serviciosSinCasar: [], cambios: [], reesculturado: llevaReesculturado(l.productos ?? []), salidaYaApuntada: false,
        avisos, errores: [], estado: "lista", tacografo,
      };
      if (!v) { resultado.push({ ...base, errores: [`El vehículo ${l.matricula ?? "(sin matrícula)"} no está dado de alta.`], estado: "bloqueada" }); continue; }
      if (tacografo) {
        // No es trabajo de neumáticos: ni ruedas, ni mediciones, ni almacén. Se
        // guarda como intervención de tacógrafo en el historial del vehículo.
        const control = await enControlTacografos(v.id, pareja.fecha);
        const op: Operacion = {
          ...base, avisos: [...avisos,
            control === "sin_mirar" ? "Sin fecha: no se ha podido mirar el Control de tacógrafos."
              : control ? `El informe del centro ya está en Control de tacógrafos (${control.fecha.split("-").reverse().join("/")}).`
              : "El informe del centro de esta revisión todavía no está en Control de tacógrafos."],
          servicios: [{ servicio: "revision_tacografo", cantidad: 1, observaciones: (l.productos ?? []).map((x) => x.descripcion).join(" · ").slice(0, 300) }],
        };
        if (!op.numero) op.errores.push("No se ha leído el número de albarán ni de OR: es lo que evita importarla dos veces.");
        resultado.push(op);
        continue;
      }
      if (!stockPor.has(v.empresa_id)) stockPor.set(v.empresa_id, stockAlmacen(v.empresa_id).catch(() => []));
      if (!usadosPor.has(v.empresa_id)) usadosPor.set(v.empresa_id, listarUsadosAlmacen(v.empresa_id).catch(() => []));
      const [posiciones, montajes, stock, usados] = await Promise.all([
        listarPosiciones(v.tipo_vehiculo_id ?? ""), listarMontajesVehiculo(v.id), stockPor.get(v.empresa_id)!, usadosPor.get(v.empresa_id)!,
      ]);
      const p = interpretar(l, {
        posiciones: posiciones.map((x) => ({ id: x.id, codigo_posicion: x.codigo_posicion, nombre: x.nombre, eje: x.eje, orden_visual: x.orden_visual })),
        kmActual: Number(v.km_actual) || null,
        montajes: montajes.map((m) => ({ posicionId: m.posicion_id, numeroSerie: m.neumatico?.numero_serie ?? null, dot: m.neumatico?.dot ?? null })),
      });
      avisos.push(...p.avisos.filter((a) => !/cubierta|cubiertas|kilómetros del parte|no trae kilómetros/i.test(a)));
      if (l.numero_unidad && v.numero_unidad && String(l.numero_unidad).trim() !== String(v.numero_unidad).trim()) {
        avisos.push(`El albarán dice Nº de vehículo ${l.numero_unidad} y la ficha ${v.numero_unidad}.`);
      }
      // Sin ruedas que tocar, el plano da igual; y el nº de PT no hace falta si hay albarán.
      const errores = p.errores.filter((e) => !(/número de PT/.test(e) && l.albaran_numero) && !(p.cambios.length === 0 && /plano/.test(e)));
      const op: Operacion = {
        ...base, posiciones, montajes, stock, usados, avisos, errores,
        mediciones: p.mediciones.map((m) => ({
          posicion_id: m.posicionId, neumatico_id: montajes.find((x) => x.posicion_id === m.posicionId)?.neumatico_id ?? null,
          profundidad_mm: m.profundidadMm, presion_bar: m.presionBar, metodo_profundidad: "manual", metodo_presion: "manual",
        })),
        servicios: p.servicios.map((s) => ({ servicio: s.codigo, cantidad: s.cantidad, observaciones: s.origen })),
        serviciosSinCasar: p.serviciosSinCasar,
      };
      op.cambios = p.cambios.map((c) => decidirCambio(op, c.posicionId, origenDeOperacion(c.operacion) ?? "proveedor_nuevo", ocupadas));
      if (op.cambios.some((c) => c.origen === "cliente_usado_sin_ficha")) {
        op.avisos.push("No hay usadas de esa medida libres en el almacén de usados: alguna rueda se monta como usada sin ficha.");
      }
      if (!op.numero) op.errores.push("No se ha leído el número de albarán ni de OR: es lo que evita importarla dos veces.");
      resultado.push(op);
    }

    // Lo que ya está dentro, y los albaranes que el módulo Almacén ya descontó.
    const porEmpresa = new Map<string, Operacion[]>();
    for (const o of resultado) if (o.vehiculo && o.estado !== "guardada") porEmpresa.set(o.vehiculo.empresa_id, [...(porEmpresa.get(o.vehiculo.empresa_id) ?? []), o]);
    for (const [empresaId, lista] of porEmpresa) {
      const est = await estadoImportacion(empresaId,
        lista.map((o) => o.pareja.albaran?.lectura?.albaran_numero ?? "").filter(Boolean),
        lista.map((o) => o.pareja.or?.lectura?.pt_numero ?? "").filter(Boolean)).catch(() => null);
      if (!est) continue;
      for (const o of lista) {
        const alb = o.pareja.albaran?.lectura?.albaran_numero ?? null;
        const or = o.pareja.or?.lectura?.pt_numero ?? null;
        const ya = est.importados.filter((d) => (d.tipo === "albaran" && d.numero === alb) || (d.tipo === "or" && d.numero === or));
        if (ya.length) {
          o.estado = "ya"; o.intervencionId = ya[0].intervencionId; o.docsYa = ya.map((d) => d.numero);
          const faltan = [alb, or].filter((n) => n && !o.docsYa!.includes(n));
          o.resultado = `Ya importada${ya[0].parte ? ` como ${ya[0].parte}` : ""}.${faltan.length ? ` Le falta ligar: ${faltan.join(", ")}.` : ""}`;
          o.cambios = [];
        }
        if (alb && est.salidasApuntadas.includes(alb) && o.estado !== "ya") {
          o.salidaYaApuntada = true;
          o.avisos.push(`El albarán ${alb} ya tiene su salida apuntada en el Almacén: las nuevas del cliente se montan sin volver a descontar.`);
        }
      }
    }
    setOps(resultado.map(revisar));
  }

  async function leerPagina(dataUri: string, i: number, f = nombre): Promise<PaginaLeida> {
    try { return { indice: i, lectura: await leerParteProveedor({ dataUri, nombre: `${f} · página ${i + 1}` }) }; }
    catch (e) { return { indice: i, lectura: null, error: (e as Error).message }; }
  }

  async function onFichero(f: File | undefined) {
    if (!f) return;
    setError(""); setFase("leyendo"); setNombre(f.name);
    try {
      setProgreso("Partiendo el PDF…");
      const pgs = await partirPdf(f);
      setPaginas(pgs);
      // Página a página, de tres en tres: una que falle no tumba las demás.
      const ls: PaginaLeida[] = pgs.map((_, i) => ({ indice: i, lectura: null }));
      let hechas = 0;
      const cola = pgs.map((_, i) => i);
      await Promise.all([0, 1, 2].map(async () => {
        while (cola.length) {
          const i = cola.shift()!;
          ls[i] = await leerPagina(pgs[i], i, f.name);
          hechas++; setProgreso(`Leyendo página ${hechas} de ${pgs.length}…`);
        }
      }));
      // Las que no se han reconocido se leen otra vez, una sola: la segunda lectura suele salir.
      const otra = ls.filter((p) => tipoDePagina(p.lectura) === "otra");
      for (const [k, p] of otra.entries()) {
        setProgreso(`Releyendo las páginas dudosas (${k + 1} de ${otra.length})…`);
        const n = await leerPagina(pgs[p.indice], p.indice, f.name);
        if (tipoDePagina(n.lectura) !== "otra") ls[p.indice] = n;
      }
      setLeidas(ls);
      setProgreso("Emparejando albaranes con su OR…");
      await construir(ls, []);
      setFase("revisar");
    } catch (e) {
      setError((e as Error).message);
      setFase("subir");
    }
  }

  async function reintentar(i: number) {
    setReintentando(i);
    const nueva = await leerPagina(paginas[i], i);
    const ls = leidas.map((p) => (p.indice === i ? nueva : p));
    setLeidas(ls);
    await construir(ls, ops).catch((e) => setError((e as Error).message));
    setReintentando(null);
  }

  function cambiar(i: number, f: (o: Operacion) => Operacion) {
    setOps((xs) => xs.map((o, j) => (j === i ? revisar(f(o)) : o)));
  }

  function documentosDe(o: Operacion) {
    const docs = [
      o.pareja.albaran && { tipo: "albaran" as const, pagina: o.pareja.albaran, numero: o.pareja.albaran.lectura?.albaran_numero },
      o.pareja.or && { tipo: "or" as const, pagina: o.pareja.or, numero: o.pareja.or.lectura?.pt_numero ?? o.pareja.or.lectura?.or_numero },
    ].filter((d): d is { tipo: "albaran" | "or"; pagina: PaginaLeida; numero: string } => !!d && !!d.numero);
    const total = o.productos.reduce((a, p) => a + (p.precio_total ?? 0), 0);
    return docs.map((d) => ({
      tipo: d.tipo, numero: d.numero, fecha: o.fecha, importe: d.tipo === "albaran" ? Math.round(total * 100) / 100 : null,
      proveedor: PROVEEDOR, paginas: [paginas[d.pagina.indice]],
    }));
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
          reesculturado: o.reesculturado, salidaYaApuntada: o.salidaYaApuntada, proveedor: PROVEEDOR, mmReesculturado: MM_REESCULTURADO,
        }),
        servicios: o.servicios,
      });
      const cierre = r.ya_guardado ? null : await cerrarOperacion({ vehiculoId: v.id, intervencionId: r.intervencion_id, desde }).catch(() => null);
      const sinNeumaticos = o.cambios.length === 0;
      await guardarDocumentos(r.intervencion_id, o.fecha, documentosDe(o), {
        tipoPrincipal: o.tacografo ? "tacografo" : null, resumen: sinNeumaticos ? resumenSinNeumaticos(o) : null,
      });
      const numero = cierre?.numero ?? r.numero;
      cambiar(i, (x) => ({ ...x, estado: "guardada", intervencionId: r.intervencion_id, resultado: r.ya_guardado
        ? `Ya estaba guardada${numero ? ` como ${numero}` : ""}; documentos ligados.`
        : `Guardada${numero ? ` como ${numero}` : ""}.`, avisos: [...x.avisos, ...(r.avisos ?? [])] }));
    } catch (e) {
      cambiar(i, (x) => ({ ...x, estado: "error", resultado: (e as Error).message }));
    }
  }

  /** A una operación ya importada se le ligan los documentos que le falten (p. ej. el albarán que no se leyó). */
  async function ligarFaltantes(i: number) {
    const o = ops[i];
    if (!o.intervencionId) return;
    const faltan = documentosDe(o).filter((d) => !(o.docsYa ?? []).includes(d.numero));
    if (!faltan.length) return;
    try {
      await guardarDocumentos(o.intervencionId, o.fecha, faltan);
      cambiar(i, (x) => ({ ...x, docsYa: [...(x.docsYa ?? []), ...faltan.map((d) => d.numero)], resultado: `${x.resultado?.replace(/ Le falta ligar:.*$/, "") ?? ""} Documentos ligados.` }));
    } catch (e) {
      cambiar(i, (x) => ({ ...x, resultado: `No se han podido ligar: ${(e as Error).message}` }));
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
  const sinLeer = leidas.filter((p) => tipoDePagina(p.lectura) === "otra");

  return (
    <div className="space-y-4 p-4 text-slate-200">
      <div>
        <h1 className="text-lg font-bold">Albaranes y OR del taller</h1>
        <p className="max-w-3xl text-sm text-slate-400">
          Sube el PDF de {PROVEEDOR} con los albaranes y sus OR. Cada albarán con su OR es <b>una operación</b>: las nuevas
          del cliente se descuentan de su almacén, las usadas se escogen del almacén de usados (y si se rayaron quedan
          reesculturadas a {MM_REESCULTURADO} mm), las nuevas vendidas por el taller se dan de alta, lo que se quita va al almacén
          de usados, a la papelera o a otra rueda del vehículo (lo eliges en «Sale»), y el albarán y la OR quedan ligados con su PDF. <b>No se guarda nada hasta que confirmas.</b>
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
            <button onClick={() => void confirmarTodas()} disabled={!listas || guardandoTodas}
              className="ml-auto rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50">
              {guardandoTodas ? "Guardando…" : `Confirmar las ${listas} listas`}
            </button>
            <button onClick={() => { setFase("subir"); setOps([]); setPaginas([]); setLeidas([]); }} className="rounded-lg border border-slate-600 px-3 py-1.5 text-xs">Otro PDF</button>
          </div>

          {sinLeer.length > 0 && (
            <div className="rounded-lg border border-amber-500/50 bg-amber-500/5 p-3 text-[12px]">
              <div className="mb-1 font-bold text-amber-200">{sinLeer.length} página(s) sin leer — sus albaranes u OR no entran hasta que se lean</div>
              <ul className="space-y-1">
                {sinLeer.map((p) => (
                  <li key={p.indice} className="flex flex-wrap items-center gap-2">
                    <b>Página {p.indice + 1}</b>
                    <span className="text-slate-400">{p.error ? `el lector falló: ${p.error}` : "no se ha reconocido como albarán ni OR"}</span>
                    <button onClick={() => ver(p.indice)} className="rounded bg-slate-700 px-2 py-0.5 hover:bg-slate-600">Ver</button>
                    <button onClick={() => void reintentar(p.indice)} disabled={reintentando !== null}
                      className="rounded bg-sky-700 px-2 py-0.5 font-semibold text-white disabled:opacity-50">
                      {reintentando === p.indice ? "Leyendo…" : "Reintentar"}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {ops.map((o, i) => (
            <Tarjeta key={o.pareja.clave} o={o} onVer={ver} onConfirmar={() => void confirmar(i)} onLigar={() => void ligarFaltantes(i)}
              onCambiar={(f) => cambiar(i, f)} ocupadas={(pos) => ocupadasEn(ops, { op: o.pareja.clave, pos })} />
          ))}
        </>
      )}
    </div>
  );
}

const COLOR: Record<Estado, string> = {
  lista: "border-emerald-600/50", bloqueada: "border-amber-500/60", ya: "border-slate-600",
  guardando: "border-sky-500", guardada: "border-emerald-500 bg-emerald-500/5", error: "border-rose-500",
};

const mm = (v: number | string | null | undefined) => (v == null || v === "" ? "—" : `${String(v).replace(".", ",")} mm`);

const valorSale = (s: SaleDe | null | undefined) => (s?.a === "posicion" ? `pos:${s.posicionId}` : s?.a ?? "almacen");

/** «Sale»: almacén de usados, papelera o montada en otra rueda (que entra en la lista recibiéndola). */
function cambiarSalida(o: Operacion, posicionId: string, valor: string): CambioDecidido[] {
  if (!valor.startsWith("pos:")) return ponerSalida(o.cambios, posicionId, { a: valor === "papelera" ? "papelera" : "almacen" });
  const destino = valor.slice(4);
  const pos = o.posiciones.find((p) => p.id === destino);
  return ponerSalida(o.cambios, posicionId, { a: "posicion", posicionId: destino }, {
    posicionId: destino, codigo: pos?.codigo_posicion ?? "?", origen: "proveedor_nuevo", goma: null, productoId: null, neumaticoId: null,
    haySaliente: o.montajes.some((m) => m.posicion_id === destino),
  });
}

function Tarjeta({ o, onVer, onConfirmar, onLigar, onCambiar, ocupadas }: {
  o: Operacion; onVer: (i: number) => void; onConfirmar: () => void; onLigar: () => void;
  onCambiar: (f: (o: Operacion) => Operacion) => void; ocupadas: (posicionId: string) => Set<string>;
}) {
  const alb = o.pareja.albaran?.lectura, or = o.pareja.or?.lectura;
  const editable = o.estado === "lista" || o.estado === "bloqueada" || o.estado === "error";
  const libres = o.posiciones.filter((p) => !o.cambios.some((c) => c.posicionId === p.id));
  const faltanDocs = o.estado === "ya" && [alb?.albaran_numero, or?.pt_numero].some((n) => n && !(o.docsYa ?? []).includes(n));
  const opcionesProducto = (c: CambioDecidido) => o.stock.filter((s) =>
    c.goma?.medida && s.medida && baseMedida(s.medida) === baseMedida(c.goma.medida) && s.nuevo > 0);
  const hayUsadas = o.cambios.some((c) => !c.desde && (c.origen === "cliente_usado" || c.origen === "cliente_usado_sin_ficha"));
  const codigoDe = (posicionId: string) => (o.posiciones.find((p) => p.id === posicionId)?.codigo_posicion ?? "?").replace(/_/g, " ");
  /** La goma que hoy está puesta en esa rueda (la que se pasa a otra). */
  const gomaEn = (posicionId: string) => {
    const n = o.montajes.find((m) => m.posicion_id === posicionId)?.neumatico;
    return n ? `${n.numero_interno ?? "s/n"} · ${n.marca ?? ""} ${n.modelo ?? ""} ${n.medida ?? ""}`.replace(/\s+/g, " ") : `la de ${codigoDe(posicionId)}`;
  };

  return (
    <div className={`rounded-lg border bg-slate-800 p-3 ${COLOR[o.estado]}`}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <b className="text-base">{o.vehiculo?.matricula ?? o.pareja.matricula ?? "—"}</b>
        {o.vehiculo?.numero_unidad && <span className="rounded border border-slate-600 px-1.5 text-[11px]">Nº {o.vehiculo.numero_unidad}</span>}
        {o.tacografo && <span className="rounded bg-violet-500/20 px-1.5 text-[11px] font-bold text-violet-200">Tacógrafo</span>}
        <span className="text-[12px] text-slate-400">{o.fecha?.split("-").reverse().join("/") ?? "—"} · {o.km ? `${o.km.toLocaleString("es-ES")} km` : "sin km"}</span>
        {o.pareja.albaran && <button onClick={() => onVer(o.pareja.albaran!.indice)} className="rounded bg-slate-700 px-2 py-0.5 text-[11px] hover:bg-slate-600">📄 Albarán {alb?.albaran_numero ?? "?"}</button>}
        {o.pareja.or && <button onClick={() => onVer(o.pareja.or!.indice)} className="rounded bg-slate-700 px-2 py-0.5 text-[11px] hover:bg-slate-600">📄 OR {or?.pt_numero ?? or?.or_numero ?? "?"}</button>}
        {or?.tecnico && <span className="text-[11px] text-slate-500">técnico {or.tecnico}</span>}
        <div className="ml-auto flex items-center gap-2">
          {o.resultado && <span className={`text-[12px] ${o.estado === "error" ? "text-rose-300" : o.estado === "ya" ? "text-slate-300" : "text-emerald-300"}`}>{o.resultado}</span>}
          {faltanDocs && <button onClick={onLigar} className="rounded-lg bg-sky-700 px-3 py-1 text-xs font-bold text-white">Ligar lo que falta</button>}
          {(o.estado === "lista" || o.estado === "guardando") && (
            <button onClick={onConfirmar} disabled={o.estado === "guardando"} className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-bold text-white disabled:opacity-50">
              {o.estado === "guardando" ? "Guardando…" : "Confirmar"}
            </button>
          )}
        </div>
      </div>

      {o.estado !== "ya" && o.tacografo ? (
        <div className="mb-2 text-[12px] text-slate-400">Revisión de tacógrafo: se guarda como intervención de tacógrafo del vehículo, sin neumáticos.</div>
      ) : o.estado !== "ya" && (o.cambios.length > 0 ? (
        <table className="mb-2 w-full text-xs">
          <thead className="text-[10px] uppercase text-slate-500">
            <tr><th className="py-1 text-left">Rueda</th><th className="py-1 text-left">Entra</th><th className="py-1 text-left">Neumático</th><th className="py-1 text-left">Sale</th><th /></tr>
          </thead>
          <tbody>
            {o.cambios.map((c, k) => {
              const otras = ocupadas(c.posicionId);
              const usadas = usadasPara(o, c.goma).filter((u) => u.neumatico_id === c.neumaticoId || !otras.has(u.neumatico_id));
              return (
                <tr key={c.posicionId} className="border-t border-slate-700/60">
                  <td className="py-1 font-semibold">{c.codigo.replace(/_/g, " ")}</td>
                  <td className="py-1">
                    {c.desde ? <span className="text-sky-300">Pasa de {codigoDe(c.desde)}</span> : (
                    <select id={`origen-${o.pareja.clave}-${k}`} value={c.origen} disabled={!editable}
                      onChange={(e) => onCambiar((x) => ({ ...x, cambios: x.cambios.map((y) => (y.posicionId === c.posicionId ? { ...decidirCambio(x, c.posicionId, e.target.value as Origen, otras), sale: y.sale } : y)) }))}
                      className="rounded border border-slate-600 bg-slate-900 px-1 py-0.5 text-xs">
                      {(Object.keys(NOMBRE_ORIGEN) as Origen[]).map((g) => <option key={g} value={g}>{NOMBRE_ORIGEN[g]}</option>)}
                    </select>)}
                  </td>
                  <td className="py-1">
                    {c.desde ? (
                      <span>{gomaEn(c.desde)}</span>
                    ) : c.origen === "cliente_usado" ? (
                      <select id={`usada-${o.pareja.clave}-${k}`} value={c.neumaticoId ?? ""} disabled={!editable}
                        onChange={(e) => onCambiar((x) => ({ ...x, cambios: x.cambios.map((y) => (y.posicionId === c.posicionId ? { ...y, neumaticoId: e.target.value || null } : y)) }))}
                        className="max-w-[340px] rounded border border-slate-600 bg-slate-900 px-1 py-0.5 text-xs">
                        <option value="">— escoge la usada del almacén —</option>
                        {usadas.map((u) => (
                          <option key={u.neumatico_id} value={u.neumatico_id}>
                            {`${u.numero_interno ?? "s/n"} · ${u.marca ?? ""} ${u.modelo ?? ""} ${u.medida ?? ""} · ${mm(u.profundidad_actual_mm)}${u.reesculturado ? " · reesculturada" : ""}`}
                          </option>
                        ))}
                      </select>
                    ) : c.origen === "cliente_usado_sin_ficha" ? (
                      <span className="text-amber-300">{`${c.goma?.medida ?? "medida ?"} · no hay usadas libres de esa medida en el almacén de usados`}</span>
                    ) : c.origen === "proveedor_nuevo" ? (
                      <span>{c.goma ? `${c.goma.marca ?? ""} ${c.goma.modelo ?? ""} ${c.goma.medida ?? ""}`.trim() : <span className="text-amber-300">el albarán no factura ninguna cubierta</span>}</span>
                    ) : (
                      <select id={`producto-${o.pareja.clave}-${k}`} value={c.productoId ?? ""} disabled={!editable}
                        onChange={(e) => onCambiar((x) => ({ ...x, cambios: x.cambios.map((y) => (y.posicionId === c.posicionId ? { ...y, productoId: e.target.value || null } : y)) }))}
                        className="max-w-[300px] rounded border border-slate-600 bg-slate-900 px-1 py-0.5 text-xs">
                        <option value="">— sin stock de {c.goma?.medida ?? "esa medida"} —</option>
                        {opcionesProducto(c).map((s) => (
                          <option key={s.producto_id} value={s.producto_id}>{`${s.marca ?? ""} ${s.modelo ?? ""} ${s.medida ?? ""} (${s.nuevo} en stock)`}</option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td className="py-1">
                    {c.haySaliente ? (
                      <select id={`sale-${o.pareja.clave}-${k}`} value={valorSale(c.sale)} disabled={!editable}
                        onChange={(e) => onCambiar((x) => ({ ...x, cambios: cambiarSalida(x, c.posicionId, e.target.value) }))}
                        className={`rounded border border-slate-600 bg-slate-900 px-1 py-0.5 text-xs ${c.sale?.a === "papelera" ? "text-rose-300" : c.sale?.a === "posicion" ? "text-sky-300" : ""}`}>
                        <option value="almacen">Al almacén de usados</option>
                        <option value="papelera">A la papelera de reciclaje</option>
                        {o.posiciones.filter((p) => p.id !== c.posicionId && (!o.cambios.some((y) => y.posicionId === p.id) || (c.sale?.a === "posicion" && c.sale.posicionId === p.id)))
                          .map((p) => <option key={p.id} value={`pos:${p.id}`}>{`Montada en ${p.codigo_posicion.replace(/_/g, " ")}`}</option>)}
                      </select>
                    ) : <span className="text-slate-500">—</span>}
                  </td>
                  <td className="py-1 text-right">
                    {editable && <button onClick={() => onCambiar((x) => ({ ...x, cambios: quitarCambio(x.cambios, c.posicionId) }))} className="text-slate-500 hover:text-rose-300" title="Quitar">✕</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <div className="mb-2 text-[12px] text-slate-400">Sin cambio de neumáticos: se guarda como operación de servicio{o.mediciones.length ? ", con sus mediciones" : ""}.</div>
      ))}

      {editable && hayUsadas && (
        <label className="mb-2 flex items-center gap-2 text-[12px] text-slate-300">
          <input id={`reesc-${o.pareja.clave}`} type="checkbox" checked={o.reesculturado} onChange={(e) => onCambiar((x) => ({ ...x, reesculturado: e.target.checked }))} className="h-3.5 w-3.5 accent-sky-500" />
          Las usadas se han reesculturado (quedan marcadas como reesculturadas, con {MM_REESCULTURADO} mm)
        </label>
      )}
      {editable && !o.tacografo && libres.length > 0 && (
        <select id={`anadir-${o.pareja.clave}`} value="" onChange={(e) => e.target.value && onCambiar((x) => ({ ...x, cambios: [...x.cambios, decidirCambio(x, e.target.value, "proveedor_nuevo", new Set())] }))}
          className="mb-2 rounded border border-slate-600 bg-slate-900 px-1 py-0.5 text-xs text-slate-300">
          <option value="">+ Añadir una rueda cambiada…</option>
          {libres.map((p) => <option key={p.id} value={p.id}>{p.codigo_posicion.replace(/_/g, " ")}</option>)}
        </select>
      )}

      {o.estado !== "ya" && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-400">
          {o.servicios.length > 0 && <span>Servicios: {o.servicios.map((s) => `${s.servicio.replace(/_/g, " ")} ×${s.cantidad}`).join(", ")}</span>}
          {o.serviciosSinCasar.length > 0 && <span>En observaciones: {o.serviciosSinCasar.join(" · ")}</span>}
          {o.mediciones.length > 0 && <span>{o.mediciones.length} mediciones</span>}
        </div>
      )}
      {o.avisos.length > 0 && o.estado !== "ya" && <ul className="mt-1 list-disc pl-5 text-[11px] text-amber-300">{o.avisos.map((a, k) => <li key={k}>{a}</li>)}</ul>}
      {o.errores.length > 0 && <ul className="mt-1 list-disc pl-5 text-[11px] text-rose-300">{o.errores.map((a, k) => <li key={k}>{a}</li>)}</ul>}
      {(o.estado === "guardada" || o.estado === "ya") && o.intervencionId && (
        <Link to={`/tyrecontrol/intervenciones/${o.intervencionId}`} className="mt-1 inline-block text-[12px] text-sky-300 hover:underline">Ver la operación →</Link>
      )}
    </div>
  );
}
