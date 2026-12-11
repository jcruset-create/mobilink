/**
 * F2-4 · Hoja de reparación, sustitución o desmontaje (diseño §7.3).
 *
 * Una pestaña por rueda elegida: cada rueda es una operación distinta, con su
 * propio `clientOpId` generado aquí (y con él se suben sus fotos al bucket
 * privado, aunque la operación aún no exista). «Guardar borrador» crea o
 * edita (BORRADOR); «Enviar a validar» guarda y la pasa a PENDIENTE_VALIDAR.
 * Lo que decide es el servidor (unidad 1): la posición tiene que existir tal
 * cual en el plano real, el montaje no puede haber cambiado y no puede haber
 * otra viva incompatible; sus 409/422 se enseñan en claro (`errorEnClaro`).
 *
 * Panel: panel lateral de 420 px; en el móvil, a pantalla completa.
 *
 * F2-8: las llamadas salen del contexto (`useHojaApi`): en la web del técnico
 * van a `/api/roadside-operator/…` y la hoja se ajusta a lo que él puede hacer
 * (solo su BORRADOR; sin recomprobar ni almacén de la empresa).
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";

import {
  CONDICIONES, DESTINOS_RETIRADO, EXPLICA_PROCEDENCIA, FOTOS_OBLIGATORIAS, FOTOS_OPCIONALES, MOTIVOS_DESMONTAJE, PROCEDENCIAS,
  REPARACION_EN_SITIO, RESULTADOS_REPARACION, ROTULO_DESTINO, ROTULO_FOTO, ROTULO_MOTIVO, ROTULO_ORIGEN_KM, ROTULO_PROCEDENCIA,
  ROTULO_RESULTADO, ROTULO_TIPO, ROTULO_TIPO_REPARACION, TIPOS_REPARACION, chipEstado, cuerpoDeForm, errorEnClaro, erroresHoja,
  formDeOperacion, formVacio, kmParaEnvio, leerKm, textoErrorCampo,
  type ErrorClaro, type FormHoja, type KindFoto, type OperacionHoja, type Procedencia, type TipoOperacion,
} from "../../../shared/hojaRuedas";
import { nuevoUuid, useHojaApi, type Evidencia, type ProductoStock } from "./hojaApi";
import { formatoMm, nombreCorto, type RuedaPanel } from "./ruedasLogica";

type Rol = "tractora" | "remolque";

/** El estado de cada rueda de la hoja. */
type Hoja = {
  rueda: RuedaPanel;
  clientOpId: string;
  op: OperacionHoja | null;
  form: FormHoja;
  fotos: Evidencia[];
  subiendo: KindFoto | null;
  error: ErrorClaro | null;
  aviso: string | null;
  ocupada: boolean;
};

export type PropsHoja = {
  assistanceId: number;
  rol: Rol;
  matricula: string;
  tipo: TipoOperacion;
  /** Ruedas nuevas (una operación por rueda) … */
  ruedas: RuedaPanel[];
  /** … o una operación existente para editarla (con su rueda). */
  existente?: { op: OperacionHoja; rueda: RuedaPanel } | null;
  /** Km que TC tiene del vehículo (D8): solo para avisar; nunca rellena nada. */
  kmTc?: { km: number; atMs: number } | null;
  onCerrar: () => void;
  /** Algo se guardó: recargar la lista de operaciones. */
  onCambio: () => void;
};

const TONO_CHIP: Record<string, string> = {
  slate: "border-slate-500 bg-slate-800 text-slate-200", amber: "border-amber-500/70 bg-amber-950/60 text-amber-100",
  cyan: "border-cyan-500/70 bg-cyan-950/60 text-cyan-100", rose: "border-rose-500/70 bg-rose-950/60 text-rose-100",
  violet: "border-dashed border-violet-400/80 bg-violet-950/60 text-violet-100", sky: "border-sky-500/70 bg-sky-950/60 text-sky-100",
  emerald: "border-emerald-500/70 bg-emerald-950/60 text-emerald-100", orange: "border-orange-500/70 bg-orange-950/60 text-orange-100",
};

export function ChipEstado({ op }: { op: Pick<OperacionHoja, "estado" | "estadoSync" | "syncDetalle"> }) {
  const c = chipEstado(op);
  return (
    <span className={`inline-flex h-5 items-center whitespace-nowrap rounded-full border px-2 text-[11px] font-bold ${TONO_CHIP[c.tono]} ${c.tachado ? "line-through" : ""}`}>
      {c.texto}
    </span>
  );
}

const nuevaHoja = (rueda: RuedaPanel, tipo: TipoOperacion): Hoja => ({
  rueda, clientOpId: nuevoUuid(), op: null, form: formVacio(tipo), fotos: [], subiendo: null, error: null, aviso: null, ocupada: false,
});

export default function HojaRueda(p: PropsHoja) {
  const hojaApi = useHojaApi();
  const cap = hojaApi.capacidades;
  const tipo = p.existente?.op.tipo ?? p.tipo;
  const [hojas, setHojas] = useState<Hoja[]>(() => p.existente
    ? [{ ...nuevaHoja(p.existente.rueda, tipo), clientOpId: p.existente.op.clientOpId, op: p.existente.op, form: formDeOperacion(p.existente.op) }]
    : p.ruedas.map((r) => nuevaHoja(r, tipo)));
  const [activa, setActiva] = useState(0);
  const [stock, setStock] = useState<{ cargando: boolean; productos: ProductoStock[]; error: string | null }>(() => cap.stock
    ? { cargando: tipo === "SUSTITUCION", productos: [], error: null }
    : { cargando: false, productos: [], error: "El almacén de la empresa solo se consulta desde la oficina. Guarda el borrador: la oficina elegirá el neumático y lo enviará a validar." });
  const h = hojas[Math.min(activa, hojas.length - 1)];

  const cambiar = (i: number, f: (x: Hoja) => Hoja) => setHojas((xs) => xs.map((x, j) => (j === i ? f(x) : x)));
  const cambiarForm = (f: (x: FormHoja) => FormHoja) => cambiar(activa, (x) => ({ ...x, form: f(x.form), error: null, aviso: null }));

  // Fotos ya subidas (editar una operación existente).
  // Depende del clientOpId y no del objeto `existente`, que el padre crea de
  // nuevo en cada render: si no, la petición se relanzaba sin parar y se
  // descartaba la respuesta en curso (la hoja podía quedarse sin sus fotos).
  const clientOpIdExistente = p.existente?.op.clientOpId ?? null;
  useEffect(() => {
    if (!clientOpIdExistente) return;
    let vivo = true;
    void hojaApi.evidencias(p.assistanceId, clientOpIdExistente).then((r) => {
      if (vivo && r.ok) setHojas((xs) => xs.map((x) => ({ ...x, fotos: r.body.evidencias ?? [] })));
    });
    return () => { vivo = false; };
  }, [hojaApi, p.assistanceId, clientOpIdExistente]);

  // El almacén de la empresa del vehículo, solo si se va a sustituir.
  useEffect(() => {
    if (tipo !== "SUSTITUCION" || !cap.stock) return;
    let vivo = true;
    void hojaApi.stock(p.assistanceId, p.rol).then((r) => {
      if (!vivo) return;
      setStock({ cargando: false, productos: r.ok ? r.body.productos ?? [] : [], error: r.ok ? null : errorEnClaro(r.status, r.body).texto });
    });
    return () => { vivo = false; };
  }, [hojaApi, cap.stock, tipo, p.assistanceId, p.rol]);

  // Escape cierra.
  const { onCerrar } = p;
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onCerrar(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onCerrar]);

  /* ── Acciones ──────────────────────────────────────────────────────────── */

  /** Crea o edita la operación de la rueda `i`. Devuelve la operación guardada o null. */
  async function guardar(i: number, actual: Hoja): Promise<OperacionHoja | null> {
    const locales = erroresHoja(actual.form, false);
    if (locales.length) {
      cambiar(i, (x) => ({ ...x, error: { texto: locales.map(textoErrorCampo).join(" · "), campos: locales } }));
      return null;
    }
    const cuerpo = cuerpoDeForm(actual.form, { destinoPorConfirmar: actual.op?.destinoPorConfirmar });
    const r = actual.op
      ? await hojaApi.editar(p.assistanceId, actual.op.id, { version: actual.op.version, ...cuerpo })
      : await hojaApi.crear(p.assistanceId, {
        clientOpId: actual.clientOpId, rol: p.rol, codigoPosicion: actual.rueda.codigo, tipo,
        // Lo que se vio al abrir la hoja: si en TC ya no es así, 409 montaje_cambiado (D9).
        ...(actual.rueda.posicionId ? { posicionId: actual.rueda.posicionId } : {}),
        ...(actual.rueda.montajeActualId ? { montajeEsperado: actual.rueda.montajeActualId } : {}),
        ...cuerpo,
      });
    if (!r.ok) {
      cambiar(i, (x) => ({ ...x, error: errorEnClaro(r.status, r.body) }));
      return null;
    }
    const op = r.body.operacion;
    // Reenvío de un clientOpId que ya existía: se edita la que hay con lo de la hoja.
    if (!actual.op && r.body.creada === false) {
      const e = await hojaApi.editar(p.assistanceId, op.id, { version: op.version, ...cuerpo });
      if (!e.ok) { cambiar(i, (x) => ({ ...x, op, error: errorEnClaro(e.status, e.body) })); return null; }
      cambiar(i, (x) => ({ ...x, op: e.body.operacion, form: { ...x.form, confirmarDestino: false } }));
      return e.body.operacion;
    }
    cambiar(i, (x) => ({ ...x, op, form: { ...x.form, confirmarDestino: false } }));
    return op;
  }

  async function enLote(accion: "guardar" | "enviar") {
    const indices = hojas.map((_, i) => i).filter((i) => hojas[i].op?.estado == null || hojas[i].op?.estado === "BORRADOR"
      || (accion === "guardar" && cap.editarPendiente && hojas[i].op?.estado === "PENDIENTE_VALIDAR"));
    let algo = false;
    for (const i of indices) {
      const actual = hojas[i];
      cambiar(i, (x) => ({ ...x, ocupada: true, error: null, aviso: null }));
      if (accion === "enviar") {
        const faltan = erroresHoja(actual.form, true, {
          fotos: actual.fotos.map((f) => f.kind), destinoPorConfirmar: actual.op?.destinoPorConfirmar,
        });
        if (faltan.length) {
          cambiar(i, (x) => ({ ...x, ocupada: false, error: { texto: `Falta para enviar a validar: ${faltan.map(textoErrorCampo).join(" · ")}`, campos: faltan } }));
          continue;
        }
      }
      const op = await guardar(i, actual);
      if (!op) { cambiar(i, (x) => ({ ...x, ocupada: false })); continue; }
      algo = true;
      if (accion === "guardar") { cambiar(i, (x) => ({ ...x, ocupada: false, aviso: "Borrador guardado" })); continue; }
      const r = await hojaApi.enviar(p.assistanceId, op.id, op.version);
      if (!r.ok) { cambiar(i, (x) => ({ ...x, ocupada: false, error: errorEnClaro(r.status, r.body) })); continue; }
      cambiar(i, (x) => ({ ...x, ocupada: false, op: r.body.operacion, aviso: "Enviada a validar" }));
    }
    if (algo) p.onCambio();
  }

  async function recargar() {
    if (!h.op) return;
    const r = await hojaApi.leer(p.assistanceId, h.op.id);
    if (!r.ok) { cambiar(activa, (x) => ({ ...x, error: errorEnClaro(r.status, r.body) })); return; }
    cambiar(activa, (x) => ({ ...x, op: r.body.operacion, form: formDeOperacion(r.body.operacion), error: null, aviso: "Recargada: se ha descartado lo que no estaba guardado" }));
  }

  async function recomprobar() {
    if (!h.op) return;
    const r = await hojaApi.recomprobar(p.assistanceId, h.op.id, h.op.version);
    if (!r.ok) { cambiar(activa, (x) => ({ ...x, error: errorEnClaro(r.status, r.body) })); return; }
    cambiar(activa, (x) => ({ ...x, op: r.body.operacion, error: null, aviso: "Rueda recomprobada en TyreControl" }));
    p.onCambio();
  }

  async function subir(kind: KindFoto, fichero: File) {
    const i = activa, actual = h;
    cambiar(i, (x) => ({ ...x, subiendo: kind, error: null }));
    const r = await hojaApi.subirFoto(p.assistanceId, { clientOpId: actual.clientOpId, rol: p.rol, kind, fichero });
    if (!r.ok) {
      const texto = r.status === 413 ? "La foto pesa demasiado (máximo 10 MB)." : r.status === 415 ? "Ese fichero no es una foto admitida (JPG, PNG, WEBP o HEIC)."
        : "No se ha podido subir la foto.";
      cambiar(i, (x) => ({ ...x, subiendo: null, error: { texto } }));
      return;
    }
    cambiar(i, (x) => ({ ...x, subiendo: null, fotos: [...x.fotos, r.body.evidencia] }));
  }

  async function verFoto(eid: number) {
    const r = await hojaApi.urlEvidencia(p.assistanceId, eid);
    if (r.ok && r.body.url) window.open(r.body.url, "_blank", "noopener");
  }

  /** Copia los datos de la operación (no fotos, profundidad ni km) a las demás ruedas nuevas o en borrador. */
  function copiarALasDemas() {
    const f = h.form;
    const comun = {
      tipoReparacion: f.tipoReparacion, resultado: f.resultado, motivoDesmontaje: f.motivoDesmontaje,
      destinoRetirado: f.destinoRetirado, confirmaAlmacenCliente: f.confirmaAlmacenCliente, observaciones: f.observaciones,
      entrante: f.entrante,
    };
    setHojas((xs) => xs.map((x, j) => (j === activa || (x.op && x.op.estado !== "BORRADOR") ? x : { ...x, form: { ...x.form, ...comun, entrante: { ...comun.entrante } } })));
  }

  /* ── Pintado ───────────────────────────────────────────────────────────── */

  const editable = !h.op || h.op.estado === "BORRADOR" || (cap.editarPendiente && h.op.estado === "PENDIENTE_VALIDAR");
  const camposMal = new Set((h.error?.campos ?? []).map((c) => c.campo));
  const ocupada = hojas.some((x) => x.ocupada);
  const pendientes = hojas.filter((x) => !x.op || x.op.estado === "BORRADOR").length;
  const guardables = hojas.filter((x) => !x.op || x.op.estado === "BORRADOR" || (cap.editarPendiente && x.op.estado === "PENDIENTE_VALIDAR")).length;
  // F2-8: aviso de las fotos obligatorias que faltan en la rueda activa (antes de pulsar «Enviar a validar»).
  const fotosQueFaltan = FOTOS_OBLIGATORIAS[tipo].filter((k) => !h.fotos.some((f) => f.kind === k));
  const titulo = `${ROTULO_TIPO[tipo]} · ${hojas.length === 1 ? nombreCorto(h.rueda) : `${hojas.length} ruedas`}`;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/70" role="dialog" aria-modal="true" aria-label={titulo}>
      <button type="button" className="hidden flex-1 cursor-default sm:block" aria-label="Cerrar la hoja" onClick={p.onCerrar} />
      <div className="flex h-full w-full flex-col border-l border-cyan-500/30 bg-slate-900 text-sm text-slate-100 shadow-2xl sm:w-[420px]">
        <header className="flex items-start gap-2 border-b border-slate-700 px-4 pb-2 pt-3">
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-base font-black text-cyan-100">{titulo}</h3>
            <p className="truncate text-xs text-slate-400">{p.rol === "tractora" ? "Tractora" : "Remolque"} <span className="font-mono">{p.matricula}</span></p>
          </div>
          <button type="button" onClick={p.onCerrar} aria-label="Cerrar" className="min-h-[40px] min-w-[40px] rounded-lg border border-slate-600 text-lg font-black text-slate-200 hover:border-cyan-400">✕</button>
        </header>

        {hojas.length > 1 && (
          <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-slate-800 px-3 py-2">
            {hojas.map((x, i) => (
              <button key={x.rueda.codigo} type="button" role="tab" aria-selected={i === activa} onClick={() => setActiva(i)}
                className={`flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs font-bold ${
                  i === activa ? "border-cyan-400 bg-slate-700 text-white" : "border-slate-700 bg-slate-950 text-slate-300"}`}>
                <span className={`h-2 w-2 rounded-full ${x.error ? "bg-rose-400" : x.op?.estado === "PENDIENTE_VALIDAR" ? "bg-amber-400" : x.op ? "bg-cyan-400" : "bg-slate-500"}`} />
                {nombreCorto(x.rueda)}
              </button>
            ))}
          </div>
        )}

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3">
          {h.op && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <ChipEstado op={h.op} /> <span>Operación nº {h.op.id} · secuencia {h.op.secuencia} en esta rueda</span>
            </div>
          )}

          <Montado rueda={h.rueda} tecnico={!cap.testigo} />

          {h.op?.destinoPorConfirmar && (
            <div className="rounded-lg border border-amber-500/70 bg-amber-950/50 p-3 text-xs text-amber-100">
              <p className="font-bold">Destino propuesto desde la marca antigua{h.op.destinoOriginal ? ` («${h.op.destinoOriginal}»)` : ""}.</p>
              <p className="mt-1">Se ha traducido a «{ROTULO_DESTINO[h.form.destinoRetirado as keyof typeof ROTULO_DESTINO] ?? "—"}». Confírmalo o elige otro destino antes de enviar a validar.</p>
              <label className="mt-2 flex min-h-[40px] items-center gap-2 font-bold">
                <input type="checkbox" className="h-5 w-5 accent-amber-400" checked={h.form.confirmarDestino} disabled={!editable}
                  onChange={(e) => cambiarForm((f) => ({ ...f, confirmarDestino: e.target.checked }))} />
                Confirmo este destino
              </label>
            </div>
          )}

          <fieldset disabled={!editable} className="space-y-4">
            {tipo === "REPARACION" && <SeccionReparacion f={h.form} mal={camposMal} on={cambiarForm} />}
            {tipo !== "REPARACION" && <SeccionRetirada f={h.form} mal={camposMal} on={cambiarForm} titulo={tipo === "SUSTITUCION" ? "Sale" : "Desmontaje"} />}
            {tipo === "SUSTITUCION" && (
              <SeccionEntrante f={h.form} mal={camposMal} on={cambiarForm} stock={stock} medidaSaliente={h.rueda.neumatico?.medida ?? null} />
            )}
            <SeccionComun f={h.form} mal={camposMal} on={cambiarForm} kmTc={p.kmTc ?? null} rueda={h.rueda} />
          </fieldset>

          <Seccion titulo="Evidencias">
            <p className="mb-2 text-[11px] text-slate-400">En rojo, las obligatorias para enviar a validar. Se guardan en un almacén privado.</p>
            {editable && fotosQueFaltan.length > 0 && (
              <p data-fotos-faltan className="mb-2 rounded-md border border-rose-500/70 bg-rose-950/50 px-2 py-1.5 text-[11px] font-bold text-rose-100">
                Faltan {fotosQueFaltan.length} {fotosQueFaltan.length === 1 ? "foto obligatoria" : "fotos obligatorias"}: {fotosQueFaltan.map((k) => ROTULO_FOTO[k]).join(", ")}.
              </p>
            )}
            <div className="grid grid-cols-2 gap-2">
              {[...FOTOS_OBLIGATORIAS[tipo], ...FOTOS_OPCIONALES[tipo]].map((k) => {
                const obligatoria = FOTOS_OBLIGATORIAS[tipo].includes(k);
                const suyas = h.fotos.filter((f) => f.kind === k);
                return (
                  <CasillaFoto key={k} kind={k} obligatoria={obligatoria} fotos={suyas} subiendo={h.subiendo === k}
                    deshabilitada={!editable || !!h.subiendo} onFichero={(f) => void subir(k, f)} onVer={(eid) => void verFoto(eid)} />
                );
              })}
            </div>
          </Seccion>
        </div>

        <footer className="space-y-2 border-t border-slate-700 bg-slate-900 px-4 py-3">
          {h.error && (
            <div role="alert" className="rounded-lg border border-rose-500/70 bg-rose-950/60 px-3 py-2 text-xs text-rose-100">
              <p>{h.error.texto}</p>
              {(h.error.recargar || h.error.recomprobar) && h.op && (
                <div className="mt-2 flex gap-2">
                  {h.error.recargar && <button type="button" onClick={() => void recargar()} className="min-h-[36px] rounded-md border border-rose-300/60 px-3 font-bold">Recargar</button>}
                  {h.error.recomprobar && cap.recomprobar && h.op.estado === "BORRADOR" && (
                    <button type="button" onClick={() => void recomprobar()} className="min-h-[36px] rounded-md border border-rose-300/60 px-3 font-bold">Recomprobar</button>
                  )}
                </div>
              )}
            </div>
          )}
          {h.aviso && !h.error && <p className="rounded-lg border border-emerald-500/60 bg-emerald-950/50 px-3 py-2 text-xs text-emerald-100" role="status">{h.aviso}</p>}
          {hojas.length > 1 && editable && (
            <button type="button" onClick={copiarALasDemas} className="text-xs font-bold text-cyan-300 underline-offset-2 hover:underline">
              Copiar estos datos {hojas.length === 2 ? "a la otra rueda" : `a las otras ${hojas.length - 1} ruedas`}
            </button>
          )}
          <div className="flex gap-2">
            <button type="button" disabled={ocupada || !guardables} onClick={() => void enLote("guardar")}
              className="min-h-[44px] flex-1 rounded-lg border border-slate-500 bg-slate-800 px-2 text-sm font-bold text-slate-100 disabled:opacity-50">
              Guardar borrador{hojas.length > 1 ? ` (${guardables})` : ""}
            </button>
            <button type="button" disabled={ocupada || !pendientes} onClick={() => void enLote("enviar")}
              className="min-h-[44px] flex-1 rounded-lg border border-cyan-400 bg-cyan-500 px-2 text-sm font-black text-slate-950 disabled:opacity-50">
              {ocupada ? "Guardando…" : `Enviar a validar${hojas.length > 1 ? ` (${pendientes})` : ""}`}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

/* ── Piezas ──────────────────────────────────────────────────────────────── */

function Seccion({ titulo, children, extra }: { titulo: string; children: ReactNode; extra?: ReactNode }) {
  return (
    <section className="rounded-lg border border-slate-700 bg-slate-950/50 p-3">
      <h4 className="mb-2 flex items-center justify-between text-xs font-black uppercase tracking-wide text-slate-300">{titulo}{extra}</h4>
      {children}
    </section>
  );
}

const claseCampo = (mal: boolean) =>
  `min-h-[40px] w-full rounded-md border bg-slate-900 px-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none ${mal ? "border-rose-400" : "border-slate-600"}`;

/**
 * Un campo con su rótulo. `grupo`: varios botones (chips, lista) y no un
 * control: va en un `role="group"` y no en `<label>`, que daría su texto al
 * primer botón y lo marcaría al pulsar el rótulo.
 */
function Campo({ etiqueta, mal, children, ayuda, grupo }: { etiqueta: string; mal?: boolean; children: ReactNode; ayuda?: ReactNode; grupo?: boolean }) {
  const rotulo = <span className={`mb-1 block font-bold ${mal ? "text-rose-300" : "text-slate-300"}`}>{etiqueta}</span>;
  const pie = ayuda && <span className="mt-1 block text-[11px] text-slate-400">{ayuda}</span>;
  if (grupo) return <div role="group" aria-label={etiqueta} className="block text-xs">{rotulo}{children}{pie}</div>;
  return <label className="block text-xs">{rotulo}{children}{pie}</label>;
}

/** Chips de una sola elección. */
function Chips<T extends string>({ opciones, valor, rotulo, onElegir, mal }: {
  opciones: readonly T[]; valor: string; rotulo: Record<T, string>; onElegir: (v: T | "") => void; mal?: boolean;
}) {
  return (
    <div className={`flex flex-wrap gap-1.5 rounded-md ${mal ? "ring-1 ring-rose-400" : ""}`}>
      {opciones.map((o) => (
        <button key={o} type="button" aria-pressed={valor === o} onClick={() => onElegir(valor === o ? "" : o)}
          className={`min-h-[36px] rounded-full border px-3 text-xs font-bold ${valor === o
            ? "border-cyan-400 bg-cyan-500/20 text-cyan-100" : "border-slate-600 bg-slate-900 text-slate-300 hover:border-slate-400"}`}>
          {rotulo[o]}
        </button>
      ))}
    </div>
  );
}

type PropsSeccion = { f: FormHoja; mal: Set<string>; on: (fn: (f: FormHoja) => FormHoja) => void };

function Montado({ rueda, tecnico = false }: { rueda: RuedaPanel; tecnico?: boolean }) {
  const n = rueda.neumatico, r = rueda.revision;
  return (
    <Seccion titulo="Montado según TyreControl">
      {n ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-slate-400">Neumático</dt><dd className="font-bold text-slate-100">{[n.marca, n.modelo].filter(Boolean).join(" ") || "—"}</dd>
          <dt className="text-slate-400">Medida</dt><dd>{n.medida ?? "—"}</dd>
          <dt className="text-slate-400">DOT</dt><dd>{n.dot ?? "—"}</dd>
          <dt className="text-slate-400">{n.serie ? "Serie" : "RFID"}</dt><dd className="break-all font-mono">{n.serie ?? n.rfid ?? "—"}</dd>
          <dt className="text-slate-400">Prof. TC</dt><dd>{formatoMm(n.profActualMm)}</dd>
          <dt className="text-slate-400">Últ. revisión</dt>
          <dd>{r && r.profMm != null ? `${formatoMm(r.profMm)}${r.fecha ? ` · ${new Date(r.fecha).toLocaleDateString("es-ES")}` : ""}` : "—"}</dd>
        </dl>
      ) : tecnico
        ? <p className="text-xs text-amber-200">No tienes datos del neumático de esta rueda. Al guardar, el servidor comprueba en TyreControl lo que hay montado.</p>
        : <p className="text-xs text-amber-200">TyreControl no tiene neumático montado en esta rueda: el servidor no dejará guardar la operación.</p>}
    </Seccion>
  );
}

function SeccionReparacion({ f, mal, on }: PropsSeccion) {
  const enTaller = f.tipoReparacion && !REPARACION_EN_SITIO.includes(f.tipoReparacion);
  return (
    <Seccion titulo="Reparación">
      <div className="space-y-3">
        <Campo grupo etiqueta="Tipo de reparación" mal={mal.has("datos.tipoReparacion")}>
          <Chips opciones={TIPOS_REPARACION} valor={f.tipoReparacion} rotulo={ROTULO_TIPO_REPARACION} mal={mal.has("datos.tipoReparacion")}
            onElegir={(v) => on((x) => ({ ...x, tipoReparacion: v }))} />
        </Campo>
        {enTaller && <p className="rounded-md border border-amber-600/60 bg-amber-950/40 px-2 py-1.5 text-[11px] text-amber-100">No se hace con la rueda puesta: se registrará como reparación en taller.</p>}
        <Campo grupo etiqueta="Resultado" mal={mal.has("datos.resultado")}>
          <Chips opciones={RESULTADOS_REPARACION} valor={f.resultado} rotulo={ROTULO_RESULTADO} mal={mal.has("datos.resultado")}
            onElegir={(v) => on((x) => ({ ...x, resultado: v }))} />
        </Campo>
      </div>
    </Seccion>
  );
}

function SeccionRetirada({ f, mal, on, titulo }: PropsSeccion & { titulo: string }) {
  return (
    <Seccion titulo={titulo}>
      <div className="space-y-3">
        <Campo etiqueta="Motivo" mal={mal.has("datos.motivoDesmontaje")}>
          <select className={claseCampo(mal.has("datos.motivoDesmontaje"))} value={f.motivoDesmontaje}
            onChange={(e) => on((x) => ({ ...x, motivoDesmontaje: e.target.value }))}>
            <option value="">Elige el motivo…</option>
            {MOTIVOS_DESMONTAJE.map((m) => <option key={m} value={m}>{ROTULO_MOTIVO[m]}</option>)}
          </select>
        </Campo>
        <Campo grupo etiqueta="Destino del neumático retirado" mal={mal.has("datos.destinoRetirado")}>
          <Chips opciones={DESTINOS_RETIRADO} valor={f.destinoRetirado} rotulo={ROTULO_DESTINO} mal={mal.has("datos.destinoRetirado")}
            onElegir={(v) => on((x) => ({ ...x, destinoRetirado: v, confirmaAlmacenCliente: false }))} />
        </Campo>
        {f.destinoRetirado === "almacen_cliente" && (
          <label className={`flex min-h-[40px] items-start gap-2 rounded-md border p-2 text-xs ${mal.has("datos.confirmaAlmacenCliente")
            ? "border-rose-400 bg-rose-950/40 text-rose-100" : "border-amber-600/60 bg-amber-950/40 text-amber-100"}`}>
            <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-amber-400" checked={f.confirmaAlmacenCliente}
              onChange={(e) => on((x) => ({ ...x, confirmaAlmacenCliente: e.target.checked }))} />
            <span>Confirmo que el neumático va al almacén del cliente. Solo así se registrará la entrada en su almacén de TyreControl.</span>
          </label>
        )}
        {f.destinoRetirado === "reciclaje_desecho" && (
          <p className="text-[11px] text-slate-400">El neumático se dará de baja en TyreControl al sincronizar.</p>
        )}
      </div>
    </Seccion>
  );
}

function SeccionEntrante({ f, mal, on, stock, medidaSaliente }: PropsSeccion & {
  stock: { cargando: boolean; productos: ProductoStock[]; error: string | null }; medidaSaliente: string | null;
}) {
  const e = f.entrante;
  const set = (k: keyof FormHoja["entrante"], v: string) => on((x) => ({ ...x, entrante: { ...x.entrante, [k]: v } }));
  const m = (k: string) => mal.has(`datos.entrante.${k}`);
  // La misma medida que la que sale, primero.
  const productos = useMemo(() => {
    const norm = (s: string | null) => (s ?? "").replace(/\s+/g, "").toUpperCase();
    return [...stock.productos].sort((a, b) => Number(norm(b.medida) === norm(medidaSaliente)) - Number(norm(a.medida) === norm(medidaSaliente)));
  }, [stock.productos, medidaSaliente]);
  const elegido = productos.find((x) => x.productoId === e.productoAlmacenId) ?? null;
  const texto = (k: keyof FormHoja["entrante"], etiqueta: string, ph = "") => (
    <Campo etiqueta={etiqueta} mal={m(k)}>
      <input className={claseCampo(m(k))} value={e[k]} placeholder={ph} onChange={(ev) => set(k, ev.target.value)} />
    </Campo>
  );
  return (
    <Seccion titulo="Entra">
      <div className="space-y-3">
        <Campo grupo etiqueta="Procedencia" mal={m("procedencia")} ayuda={e.procedencia ? EXPLICA_PROCEDENCIA[e.procedencia] : undefined}>
          <div className={`grid grid-cols-1 gap-1.5 rounded-md min-[380px]:grid-cols-2 ${m("procedencia") ? "ring-1 ring-rose-400" : ""}`}>
            {PROCEDENCIAS.map((p) => (
              <button key={p} type="button" aria-pressed={e.procedencia === p} onClick={() => on((x) => ({ ...x, entrante: { ...x.entrante, procedencia: p as Procedencia } }))}
                className={`min-h-[40px] rounded-md border px-2 py-1 text-left text-xs font-bold ${e.procedencia === p
                  ? "border-cyan-400 bg-cyan-500/20 text-cyan-100" : "border-slate-600 bg-slate-900 text-slate-300"}`}>
                {ROTULO_PROCEDENCIA[p]}
              </button>
            ))}
          </div>
        </Campo>

        {e.procedencia === "almacen_empresa_tc" && (
          <Campo grupo etiqueta="Neumático del almacén de la empresa del vehículo" mal={m("productoAlmacenId")}
            ayuda={medidaSaliente ? `Primero, los de la medida del que sale (${medidaSaliente}).` : undefined}>
            {stock.cargando ? <p className="text-xs text-slate-400">Cargando el almacén…</p>
              : stock.error ? <p className="text-xs text-amber-200">{stock.error}</p>
              : !productos.length ? <p className="text-xs text-amber-200">El almacén de esta empresa no tiene neumáticos con existencias.</p>
              : (
                <div className={`max-h-56 space-y-1 overflow-y-auto rounded-md ${m("productoAlmacenId") ? "ring-1 ring-rose-400" : ""}`} role="radiogroup">
                  {productos.map((x) => {
                    const on2 = x.productoId === e.productoAlmacenId;
                    const misma = (x.medida ?? "").replace(/\s+/g, "").toUpperCase() === (medidaSaliente ?? "").replace(/\s+/g, "").toUpperCase();
                    return (
                      <button key={x.productoId} type="button" role="radio" aria-checked={on2}
                        onClick={() => on((f2) => ({ ...f2, entrante: {
                          ...f2.entrante, productoAlmacenId: x.productoId, marca: x.marca ?? "", modelo: x.modelo ?? "", medida: x.medida ?? "",
                          condicion: f2.entrante.condicion === "usado" && x.usado > 0 ? "usado" : x.nuevo > 0 ? "nuevo" : "usado",
                        } }))}
                        className={`flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left text-xs ${on2 ? "border-cyan-400 bg-cyan-500/15" : "border-slate-700 bg-slate-900"}`}>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-bold text-slate-100">{[x.marca, x.modelo].filter(Boolean).join(" ") || "Sin nombre"}</span>
                          <span className={`block truncate ${misma ? "text-emerald-300" : "text-slate-400"}`}>{x.medida ?? "—"}{misma ? " · misma medida" : ""}</span>
                        </span>
                        <span className="shrink-0 text-right text-[11px] text-slate-300">{x.nuevo} nuevo{x.nuevo === 1 ? "" : "s"}<br />{x.usado} usado{x.usado === 1 ? "" : "s"}</span>
                      </button>
                    );
                  })}
                </div>
              )}
          </Campo>
        )}

        {e.procedencia && e.procedencia !== "almacen_empresa_tc" && (
          <>
            {e.procedencia === "proveedor_externo" && texto("proveedor", "Proveedor", "A quién se compró")}
            <div className="grid grid-cols-2 gap-2">
              {texto("marca", "Marca")}
              {texto("modelo", "Modelo")}
            </div>
            {texto("medida", "Medida", "315/70R22.5")}
          </>
        )}

        {e.procedencia && (
          <>
            <Campo grupo etiqueta="Nuevo o usado" mal={m("condicion")}>
              <div className="flex gap-1.5">
                {CONDICIONES.map((c) => {
                  const sinStock = e.procedencia === "almacen_empresa_tc" && elegido != null && (c === "nuevo" ? elegido.nuevo : elegido.usado) <= 0;
                  return (
                    <button key={c} type="button" disabled={sinStock} aria-pressed={e.condicion === c} onClick={() => set("condicion", c)}
                      className={`min-h-[36px] flex-1 rounded-md border text-xs font-bold capitalize disabled:opacity-40 ${e.condicion === c
                        ? "border-cyan-400 bg-cyan-500/20 text-cyan-100" : m("condicion") ? "border-rose-400 bg-slate-900 text-slate-300" : "border-slate-600 bg-slate-900 text-slate-300"}`}>
                      {c}
                    </button>
                  );
                })}
              </div>
            </Campo>
            <div className="grid grid-cols-2 gap-2">
              {texto("dot", "DOT", "Semana y año")}
              {texto("numeroSerie", "Nº de serie")}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {texto("profundidadInicialMm", "Profundidad (mm)", "mm")}
              {texto("documento", "Albarán / factura")}
            </div>
            {e.procedencia !== "almacen_empresa_tc" && (
              <p className="text-[11px] text-slate-400">No se crea ningún neumático en TyreControl hasta que la operación se valide y se sincronice.</p>
            )}
          </>
        )}
      </div>
    </Seccion>
  );
}

function SeccionComun({ f, mal, on, kmTc, rueda }: PropsSeccion & { kmTc: { km: number; atMs: number } | null; rueda: RuedaPanel }) {
  const km = leerKm(f.km);
  // El km de la hoja es de ahora: siempre más reciente que el de TC; solo cuenta si es menor.
  const decision = km != null && !Number.isNaN(km) ? kmParaEnvio({ km, atMs: Number.MAX_SAFE_INTEGER }, kmTc) : null;
  return (
    <Seccion titulo="Medidas y notas">
      <div className="space-y-3">
        <Campo etiqueta="Profundidad medida (mm)" mal={mal.has("profundidadMm")}
          ayuda={rueda.neumatico?.profActualMm != null ? `TyreControl: ${formatoMm(rueda.neumatico.profActualMm)}` : undefined}>
          <input inputMode="decimal" className={claseCampo(mal.has("profundidadMm"))} value={f.profundidadMm} placeholder="Sin medir"
            onChange={(e) => on((x) => ({ ...x, profundidadMm: e.target.value }))} />
        </Campo>
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <Campo etiqueta="Kilómetros (opcional)" mal={mal.has("km.valor")}>
            <input inputMode="numeric" className={claseCampo(mal.has("km.valor"))} value={f.km} placeholder="Sin dato"
              onChange={(e) => on((x) => ({ ...x, km: e.target.value }))} />
          </Campo>
          <Campo etiqueta="Origen">
            <select className={claseCampo(false)} value={f.kmOrigen} onChange={(e) => on((x) => ({ ...x, kmOrigen: e.target.value as FormHoja["kmOrigen"] }))}>
              {(["manual", "foto_cuadro"] as const).map((o) => <option key={o} value={o}>{ROTULO_ORIGEN_KM[o]}</option>)}
            </select>
          </Campo>
        </div>
        {kmTc && <p className="-mt-2 text-[11px] text-slate-400">TyreControl tiene {kmTc.km.toLocaleString("es-ES")} km. Si no hay dato, déjalo vacío: no se inventa.</p>}
        {decision?.motivo === "menor_que_tc" && (
          <p className="-mt-1 rounded-md border border-amber-600/60 bg-amber-950/40 px-2 py-1.5 text-[11px] text-amber-100">
            Es menor que el de TyreControl: se guarda, pero no se enviará a TyreControl (no pisa un dato más alto).
          </p>
        )}
        <Campo etiqueta="Observaciones">
          <textarea rows={3} className={`${claseCampo(false)} py-1.5`} value={f.observaciones}
            onChange={(e) => on((x) => ({ ...x, observaciones: e.target.value }))} />
        </Campo>
      </div>
    </Seccion>
  );
}

function CasillaFoto({ kind, obligatoria, fotos, subiendo, deshabilitada, onFichero, onVer }: {
  kind: KindFoto; obligatoria: boolean; fotos: Evidencia[]; subiendo: boolean; deshabilitada: boolean;
  onFichero: (f: File) => void; onVer: (eid: number) => void;
}) {
  const tiene = fotos.length > 0;
  const borde = tiene ? "border-emerald-500/70 bg-emerald-950/30" : obligatoria ? "border-rose-500/80 bg-rose-950/30" : "border-dashed border-slate-600 bg-slate-900";
  return (
    <div className={`flex min-h-[72px] flex-col justify-between rounded-lg border-2 p-2 text-xs ${borde}`}>
      <div className="flex items-start justify-between gap-1">
        <span className="font-bold text-slate-100">{ROTULO_FOTO[kind]}</span>
        <span className={`text-[10px] font-bold ${tiene ? "text-emerald-300" : obligatoria ? "text-rose-300" : "text-slate-500"}`}>
          {tiene ? `✓ ${fotos.length}` : obligatoria ? "obligatoria" : "opcional"}
        </span>
      </div>
      <div className="mt-1 flex items-center gap-2">
        <label className={`inline-flex min-h-[32px] cursor-pointer items-center rounded-md border border-slate-500 px-2 font-bold text-slate-200 ${deshabilitada ? "pointer-events-none opacity-50" : "hover:border-cyan-400"}`}>
          {subiendo ? "Subiendo…" : tiene ? "Otra" : "📷 Foto"}
          <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={deshabilitada}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFichero(f); }} />
        </label>
        {tiene && (
          <button type="button" onClick={() => onVer(fotos[fotos.length - 1].id)} className="text-[11px] font-bold text-cyan-300 hover:underline">Ver</button>
        )}
      </div>
    </div>
  );
}
