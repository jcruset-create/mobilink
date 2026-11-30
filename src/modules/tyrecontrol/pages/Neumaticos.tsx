import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { listarNeumaticos, crearNeumatico, actualizarNeumatico, listarProductosAlmacen, listarMarcas, listarModelos, listarMedidas, listarIndicesCarga, listarIndicesVelocidad, listarReferenciasDeModelo, registrarCombinacionDeAlta } from "../services/data";
import { juntarIndice, partirIndice } from "../services/catalogoVinculado";
import type { Neumatico, NeumaticoInput, EstadoNeumatico, ProductoAlmacen, MarcaNeumatico, ModeloNeumatico, MedidaNeumatico, IndiceCarga, IndiceVelocidad, ReferenciaNeumatico } from "../types";
import { ESTADO_NEUMATICO_LABELS } from "../types";
import { useEmpresaActiva } from "../contexts/EmpresaActivaContext";
import { Modal, TableWrap, tdCls, thCls, inputCls, TextField, Field } from "../components/ui";

const VACIO: NeumaticoInput = {
  empresa_id: "", codigo_interno: "", numero_serie: "", dot: "", marca: "", modelo: "", medida: "",
  indice_carga: "", indice_velocidad: "", rfid_epc: "", estado: "almacen",
  fecha_compra: null, coste_compra: null, proveedor: "", referencia_almacen: "", activo: true,
  almacen_producto_id: null,
};

const ESTADO_COLOR: Record<EstadoNeumatico, string> = {
  almacen: "bg-slate-600 text-slate-100", reservado: "bg-amber-500/30 text-amber-200",
  montado: "bg-emerald-500/30 text-emerald-200", reparacion: "bg-sky-500/30 text-sky-200", descartado: "bg-rose-500/30 text-rose-200",
  pendiente_reciclaje: "bg-orange-500/30 text-orange-200",
};

export default function Neumaticos() {
  const navigate = useNavigate();
  const [items, setItems] = useState<Neumatico[]>([]);
  // La empresa es la ACTIVA de la sesión: se elige al entrar en TyreControl y
  // se cambia en la cabecera. Aquí hubo un filtro con «Todas las empresas»; con
  // una empresa fijada, un listado de todas contradice el bloqueo. `empresas`
  // solo queda para corregir la empresa de una goma ya creada (ver el modal).
  const { empresaId: fEmpresa, empresa: empresaActiva, empresas } = useEmpresaActiva();
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");
  const [q, setQ] = useState("");
  const [fEstado, setFEstado] = useState("");
  const [fMarca, setFMarca] = useState("");
  const [fMedida, setFMedida] = useState("");
  // «Recauchutados» / «Reesculturados»: para contarlos y sacar su lista.
  const [fTipo, setFTipo] = useState<"" | "recauchutado" | "reesculturado" | "ambos">("");
  const [modal, setModal] = useState<null | { id: string | null; draft: NeumaticoInput }>(null);
  const [saving, setSaving] = useState(false);
  const [productos, setProductos] = useState<ProductoAlmacen[]>([]);
  const [catMarcas, setCatMarcas] = useState<MarcaNeumatico[]>([]);
  const [catModelos, setCatModelos] = useState<ModeloNeumatico[]>([]);
  const [catMedidas, setCatMedidas] = useState<MedidaNeumatico[]>([]);
  const [catIndicesCarga, setCatIndicesCarga] = useState<IndiceCarga[]>([]);
  const [catIndicesVelocidad, setCatIndicesVelocidad] = useState<IndiceVelocidad[]>([]);
  const [catReferencias, setCatReferencias] = useState<ReferenciaNeumatico[]>([]);
  const [referenciaSel, setReferenciaSel] = useState("");

  useEffect(() => {
    if (!modal) return;
    listarProductosAlmacen().then(setProductos);
    listarMarcas().then(setCatMarcas);
    listarMedidas().then(setCatMedidas);
    listarIndicesCarga().then(setCatIndicesCarga);
    listarIndicesVelocidad().then(setCatIndicesVelocidad);
  }, [modal]);

  useEffect(() => {
    const marcaId = catMarcas.find((m) => m.nombre === modal?.draft.marca)?.id;
    listarModelos(marcaId).then(setCatModelos);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modal?.draft.marca, catMarcas]);

  useEffect(() => {
    setReferenciaSel("");
    const modeloId = catModelos.find((m) => m.nombre === modal?.draft.modelo)?.id;
    if (!modeloId) { setCatReferencias([]); return; }
    listarReferenciasDeModelo(modeloId).then(setCatReferencias);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modal?.draft.modelo, catModelos]);

  function elegirReferencia(refId: string) {
    setReferenciaSel(refId);
    const ref = catReferencias.find((r) => r.id === refId);
    if (!ref?.tyre_size) return;
    set({
      medida: ref.tyre_size.medida,
      indice_carga: ref.tyre_size.indice_carga_doble ? `${ref.tyre_size.indice_carga_simple}/${ref.tyre_size.indice_carga_doble}` : ref.tyre_size.indice_carga_simple,
      indice_velocidad: ref.tyre_size.codigo_velocidad,
    });
  }

  async function cargar() {
    setLoading(true);
    // Solo los de la empresa activa: antes se traían los de TODAS y se
    // filtraban aquí, que además de sobrar topaba con el límite de filas.
    try { setItems(await listarNeumaticos({ empresaId: fEmpresa })); }
    catch (er: any) { setMsg(er?.message || "Error"); } finally { setLoading(false); }
  }
  // Al cambiar de empresa en la cabecera se recarga, y lo abierto se cierra:
  // no se guarda una goma con la empresa de la pantalla anterior.
  useEffect(() => { setModal(null); void cargar(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [fEmpresa]);

  const marcas = useMemo(() => Array.from(new Set(items.map((n) => n.marca).filter(Boolean))) as string[], [items]);
  const medidas = useMemo(() => Array.from(new Set(items.map((n) => n.medida).filter(Boolean))) as string[], [items]);

  const visibles = useMemo(() => {
    const s = q.trim().toLowerCase();
    return items.filter((n) => {
      if (fEmpresa && n.empresa_id !== fEmpresa) return false;
      if (fEstado && n.estado !== fEstado) return false;
      if (fMarca && n.marca !== fMarca) return false;
      if (fMedida && n.medida !== fMedida) return false;
      if (fTipo === "recauchutado" && !n.recauchutado) return false;
      if (fTipo === "reesculturado" && !n.reesculturado) return false;
      if (fTipo === "ambos" && !(n.recauchutado && n.reesculturado)) return false;
      if (s && ![n.codigo_interno, n.numero_serie, n.dot, n.rfid_epc].some((x) => (x ?? "").toLowerCase().includes(s))) return false;
      return true;
    });
  }, [items, q, fEmpresa, fEstado, fMarca, fMedida, fTipo]);

  async function guardar() {
    if (!modal) return;
    const d = modal.draft;
    if (!d.empresa_id) { setMsg("Selecciona empresa"); return; }
    if (d.dot && !/^\d{4}$/.test(d.dot)) { setMsg("El DOT debe tener 4 dígitos (p.ej. 1425)."); return; }
    setSaving(true);
    try {
      if (modal.id) await actualizarNeumatico(modal.id, d); else await crearNeumatico(d);
      // La combinación (medida + índices + velocidad) y su vínculo con el
      // modelo entran en el catálogo al dar de alta el neumático. Si falla, el
      // neumático ya está guardado: se avisa y ya.
      let extra = "";
      const ic = partirIndice(d.indice_carga);
      if (!modal.id && d.marca && d.modelo && d.medida && ic.simple) {
        try {
          const r = await registrarCombinacionDeAlta({
            empresaId: d.empresa_id, marca: d.marca, modelo: d.modelo, medida: d.medida,
            cargaSimple: ic.simple, cargaDoble: ic.doble, velocidad: d.indice_velocidad ?? "",
          });
          if (r.creada) extra = " · combinación añadida al catálogo";
        } catch {
          extra = " · la combinación no se ha podido añadir al catálogo";
        }
      }
      setModal(null); setMsg("✔ Guardado" + extra); await cargar();
    } catch (e: any) {
      setMsg(/duplicate|unique/i.test(e?.message || "") ? "Ya existe un neumático con ese número de serie o RFID." : (e?.message || "Error"));
    } finally { setSaving(false); }
  }
  const set = (p: Partial<NeumaticoInput>) => modal && setModal({ ...modal, draft: { ...modal.draft, ...p } });

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-lg font-black">Neumáticos</h1>
        <button onClick={() => setModal({ id: null, draft: { ...VACIO, empresa_id: fEmpresa } })} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-500">+ Nuevo neumático</button>
      </div>
      {msg && <div className={`mb-3 text-sm ${msg.startsWith("✔") ? "text-emerald-400" : "text-red-300"}`}>{msg}</div>}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input className={`${inputCls} max-w-[220px]`} placeholder="Buscar código / serie / DOT / RFID…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className={`${inputCls} w-auto`} value={fEstado} onChange={(e) => setFEstado(e.target.value)}>
          <option value="">Todos los estados</option>{(Object.keys(ESTADO_NEUMATICO_LABELS) as EstadoNeumatico[]).map((s) => <option key={s} value={s}>{ESTADO_NEUMATICO_LABELS[s]}</option>)}
        </select>
        <select className={`${inputCls} w-auto`} value={fMarca} onChange={(e) => setFMarca(e.target.value)}>
          <option value="">Todas las marcas</option>{marcas.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        <select className={`${inputCls} w-auto`} value={fMedida} onChange={(e) => setFMedida(e.target.value)}>
          <option value="">Todas las medidas</option>{medidas.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        <select className={`${inputCls} w-auto`} value={fTipo} onChange={(e) => setFTipo(e.target.value as typeof fTipo)}>
          <option value="">Recauchutados y reesculturados: todos</option>
          <option value="recauchutado">Solo recauchutados</option>
          <option value="reesculturado">Solo reesculturados</option>
          <option value="ambos">Recauchutados y reesculturados</option>
        </select>
        <span className="text-xs text-slate-500">
          {visibles.length} · {visibles.filter((n) => n.recauchutado).length} recauchutados · {visibles.filter((n) => n.reesculturado).length} reesculturados
        </span>
      </div>

      <TableWrap>
        <thead className="bg-slate-900"><tr>
          <th className={thCls}>Cód. interno</th><th className={thCls}>Nº serie</th><th className={thCls}>DOT</th>
          <th className={thCls}>Marca</th><th className={thCls}>Modelo</th><th className={thCls}>Medida</th>
          <th className={thCls}>RFID</th><th className={thCls}>Estado</th><th className={thCls}>Empresa</th><th className={thCls}>Acciones</th>
        </tr></thead>
        <tbody>
          {loading ? <tr><td className={tdCls + " text-slate-500"} colSpan={10}>Cargando…</td></tr>
          : visibles.length === 0 ? <tr><td className={tdCls + " text-slate-500"} colSpan={10}>Sin neumáticos.</td></tr>
          : visibles.map((n) => (
            <tr key={n.id} className="border-t border-slate-700/60">
              <td className={tdCls + " font-bold"}>{n.codigo_interno ?? "—"}</td>
              <td className={tdCls + " text-slate-400"}>{n.numero_serie ?? "—"}</td>
              <td className={tdCls + " text-slate-400"}>{n.dot ?? "—"}</td>
              <td className={tdCls + " text-slate-400"}>{n.marca ?? "—"}</td>
              <td className={tdCls + " text-slate-400"}>
                {n.modelo ?? "—"}
                {n.recauchutado && <span className="ml-1.5 rounded-full bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-bold text-violet-300">RECAUCH.</span>}
                {n.reesculturado && <span className="ml-1.5 rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold text-sky-300">REESC.</span>}
              </td>
              <td className={tdCls + " text-slate-400"}>{n.medida ?? "—"}</td>
              <td className={tdCls + " text-[11px] text-slate-500"}>{n.rfid_epc ?? "—"}</td>
              <td className={tdCls}><span className={`rounded-full px-2 py-0.5 text-xs font-bold ${ESTADO_COLOR[n.estado]}`}>{ESTADO_NEUMATICO_LABELS[n.estado]}</span></td>
              <td className={tdCls + " text-slate-400"}>{n.empresa?.nombre ?? "—"}</td>
              <td className={tdCls}>
                <div className="flex gap-2">
                  <button onClick={() => navigate(`/tyrecontrol/neumaticos/${n.id}`)} className="text-sky-300 hover:underline">Ficha</button>
                  <button onClick={() => setModal({ id: n.id, draft: { ...VACIO, ...n } })} className="text-slate-300 hover:underline">Editar</button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </TableWrap>

      {modal && (
        <Modal title={modal.id ? "Editar neumático" : "Nuevo neumático"} onClose={() => setModal(null)}
          footer={<div className="flex justify-end gap-2">
            <button onClick={() => setModal(null)} className="rounded-lg border border-slate-600 px-4 py-2 text-sm text-slate-200">Cancelar</button>
            <button onClick={guardar} disabled={saving} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">Guardar</button>
          </div>}>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Empresa *">
              {/* Al DAR DE ALTA, la empresa es la activa y no se elige otra:
                  es la mitad de las gomas creadas en la empresa equivocada.
                  Al EDITAR sí se puede cambiar, a propósito: es la única
                  forma de corregir una que ya se creó donde no era. */}
              {modal.id ? (
                <select className={inputCls} value={modal.draft.empresa_id} onChange={(e) => set({ empresa_id: e.target.value })}>
                  <option value="">Selecciona…</option>{empresas.map((e) => <option key={e.id} value={e.id}>{e.nombre}</option>)}
                </select>
              ) : (
                <div className={`${inputCls} flex items-center text-slate-300`} title="La empresa activa. Se cambia en la cabecera.">
                  {empresaActiva?.nombre ?? "—"}
                </div>
              )}
            </Field>
            <Field label="Estado">
              <select className={inputCls} value={modal.draft.estado} onChange={(e) => set({ estado: e.target.value as EstadoNeumatico })}>
                {(Object.keys(ESTADO_NEUMATICO_LABELS) as EstadoNeumatico[]).map((s) => <option key={s} value={s}>{ESTADO_NEUMATICO_LABELS[s]}</option>)}
              </select>
            </Field>
            <TextField label="Código interno" value={modal.draft.codigo_interno ?? ""} onChange={(v) => set({ codigo_interno: v })} />
            <TextField label="Número de serie" value={modal.draft.numero_serie ?? ""} onChange={(v) => set({ numero_serie: v })} />
            <TextField label="DOT (4 dígitos)" value={modal.draft.dot ?? ""} onChange={(v) => set({ dot: v })} />
            <TextField label="RFID EPC" value={modal.draft.rfid_epc ?? ""} onChange={(v) => set({ rfid_epc: v })} />
            <div className="sm:col-span-2">
              <Field label="Producto de almacén (catálogo)">
                <select className={inputCls} value={modal.draft.almacen_producto_id ?? ""} onChange={(e) => {
                  const p = productos.find((x) => x.id === e.target.value);
                  set({ almacen_producto_id: e.target.value || null, ...(p ? { marca: p.marca, modelo: p.modelo ?? "", medida: p.medida } : {}) });
                }}>
                  <option value="">Sin enlazar (rellenar a mano)</option>
                  {productos.map((p) => <option key={p.id} value={p.id}>{p.marca} {p.modelo ?? ""} · {p.medida}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Marca">
              <select className={inputCls} value={modal.draft.marca ?? ""} onChange={(e) => set({ marca: e.target.value, modelo: "" })}>
                <option value="">Selecciona…</option>
                {modal.draft.marca && !catMarcas.some((m) => m.nombre === modal.draft.marca) && <option value={modal.draft.marca}>{modal.draft.marca}</option>}
                {catMarcas.map((m) => <option key={m.id} value={m.nombre}>{m.nombre}</option>)}
              </select>
            </Field>
            <Field label="Modelo">
              <select className={inputCls} value={modal.draft.modelo ?? ""} onChange={(e) => set({ modelo: e.target.value })}>
                <option value="">Selecciona…</option>
                {modal.draft.modelo && !catModelos.some((m) => m.nombre === modal.draft.modelo) && <option value={modal.draft.modelo}>{modal.draft.modelo}</option>}
                {catModelos.map((m) => <option key={m.id} value={m.nombre}>{m.nombre}</option>)}
              </select>
            </Field>
            {catReferencias.length > 0 && (
              <div className="sm:col-span-2">
                <Field label="Referencia comercial del catálogo (opcional — autorrellena medida/carga/velocidad)">
                  <select className={inputCls} value={referenciaSel} onChange={(e) => elegirReferencia(e.target.value)}>
                    <option value="">Rellenar a mano…</option>
                    {catReferencias.map((r) => <option key={r.id} value={r.id}>{r.tyre_size?.referencia_completa}</option>)}
                  </select>
                </Field>
              </div>
            )}
            <Field label="Medida">
              <select className={inputCls} value={modal.draft.medida ?? ""} onChange={(e) => set({ medida: e.target.value })}>
                <option value="">Selecciona…</option>
                {modal.draft.medida && !catMedidas.some((m) => m.valor === modal.draft.medida) && <option value={modal.draft.medida}>{modal.draft.medida}</option>}
                {catMedidas.map((m) => <option key={m.id} value={m.valor}>{m.valor}</option>)}
              </select>
            </Field>
            {/* El neumático guarda «104/102»; el catálogo tiene cada índice por
                separado, así que se eligen por separado y se juntan. */}
            <Field label="Índice carga sencillo">
              <select className={inputCls} value={partirIndice(modal.draft.indice_carga).simple}
                onChange={(e) => set({ indice_carga: juntarIndice(e.target.value, partirIndice(modal.draft.indice_carga).doble) })}>
                <option value="">Selecciona…</option>
                {partirIndice(modal.draft.indice_carga).simple && !catIndicesCarga.some((x) => x.valor === partirIndice(modal.draft.indice_carga).simple)
                  && <option value={partirIndice(modal.draft.indice_carga).simple}>{partirIndice(modal.draft.indice_carga).simple}</option>}
                {catIndicesCarga.map((x) => <option key={x.id} value={x.valor}>{x.valor}{x.kg ? ` · ${x.kg} kg` : ""}</option>)}
              </select>
            </Field>
            <Field label="Índice carga gemelo (si lo lleva)">
              <select className={inputCls} value={partirIndice(modal.draft.indice_carga).doble}
                disabled={!partirIndice(modal.draft.indice_carga).simple}
                onChange={(e) => set({ indice_carga: juntarIndice(partirIndice(modal.draft.indice_carga).simple, e.target.value) })}>
                <option value="">Sin gemelo</option>
                {partirIndice(modal.draft.indice_carga).doble && !catIndicesCarga.some((x) => x.valor === partirIndice(modal.draft.indice_carga).doble)
                  && <option value={partirIndice(modal.draft.indice_carga).doble}>{partirIndice(modal.draft.indice_carga).doble}</option>}
                {catIndicesCarga.map((x) => <option key={x.id} value={x.valor}>{x.valor}{x.kg ? ` · ${x.kg} kg` : ""}</option>)}
              </select>
            </Field>
            <Field label="Índice velocidad">
              <select className={inputCls} value={modal.draft.indice_velocidad ?? ""} onChange={(e) => set({ indice_velocidad: e.target.value })}>
                <option value="">Selecciona…</option>
                {modal.draft.indice_velocidad && !catIndicesVelocidad.some((x) => x.valor === modal.draft.indice_velocidad) && <option value={modal.draft.indice_velocidad}>{modal.draft.indice_velocidad}</option>}
                {catIndicesVelocidad.map((x) => <option key={x.id} value={x.valor}>{x.valor}{x.km_h ? ` · ${x.km_h} km/h` : ""}</option>)}
              </select>
            </Field>
            <TextField label="Proveedor" value={modal.draft.proveedor ?? ""} onChange={(v) => set({ proveedor: v })} />
            <Field label="Fecha compra">
              <input type="date" className={inputCls} value={modal.draft.fecha_compra ?? ""} onChange={(e) => set({ fecha_compra: e.target.value || null })} />
            </Field>
            <Field label="Coste compra (€)">
              <input type="number" className={inputCls} value={modal.draft.coste_compra ?? ""} onChange={(e) => set({ coste_compra: e.target.value === "" ? null : Number(e.target.value) })} />
            </Field>
            <TextField label="Referencia almacén" value={modal.draft.referencia_almacen ?? ""} onChange={(v) => set({ referencia_almacen: v })} />
            <Field label="Activo">
              <select className={inputCls} value={modal.draft.activo ? "1" : "0"} onChange={(e) => set({ activo: e.target.value === "1" })}>
                <option value="1">Activo</option><option value="0">Inactivo</option>
              </select>
            </Field>
          </div>
        </Modal>
      )}
    </div>
  );
}
