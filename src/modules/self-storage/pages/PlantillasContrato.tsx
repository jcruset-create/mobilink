/**
 * Configuración → Plantillas de contrato.
 *
 * Versiones de las condiciones generales: borrador (se edita), publicada (ya
 * no se toca y rige desde su fecha) y archivada. Se comparan, se previsualizan
 * en PDF y se publica con fecha de entrada en vigor (nunca hacia atrás). Los
 * contratos ya firmados no cambian nunca.
 */

import { useCallback, useEffect, useState } from "react";
import * as api from "../services/api";
import type { DiffPlantillas, EstadoPlantilla, ListaPlantillas, PlantillaDetalle } from "../types";
import { Aviso, Cabecera, EmptyRow, ErrorBox, SelectField, TableWrap, TextAreaField, TextField, btnDanger, btnPrimary, btnSecondary, fecha, fechaHora, msgError, tdCls, thCls } from "../components/ui";
import { useSelfStorage } from "../contexts/SelfStorageContext";

const ESTADO: Record<EstadoPlantilla, { texto: string; cls: string }> = {
  draft: { texto: "Borrador", cls: "bg-amber-500/20 text-amber-200" },
  published: { texto: "Publicada", cls: "bg-emerald-500/20 text-emerald-200" },
  archived: { texto: "Archivada", cls: "bg-slate-600/40 text-slate-300" },
};

const CAMPOS = ["empresa", "nif", "domicilio", "email", "telefono", "centro"];

function Chip({ estado }: { estado: EstadoPlantilla }) {
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${ESTADO[estado].cls}`}>{ESTADO[estado].texto}</span>;
}

function NuevaVersion({ lista, onCreada }: { lista: ListaPlantillas; onCreada: (id: string) => void }) {
  const { centros } = useSelfStorage();
  const [etiqueta, setEtiqueta] = useState("");
  const [ambito, setAmbito] = useState("");
  // Sin ninguna versión todavía, lo normal es partir del contrato modelo.
  const [copia, setCopia] = useState(lista.vigenteEmpresa ?? (lista.items.length ? "" : "modelo"));
  const [error, setError] = useState<string | null>(null);
  const crear = async () => {
    setError(null);
    try {
      const p = await api.crearPlantilla({ versionLabel: etiqueta.trim(), centerId: ambito || null, copyFrom: copia && copia !== "modelo" ? copia : null, fromModel: copia === "modelo" });
      setEtiqueta("");
      onCreada(p.id);
    } catch (e) {
      setError(msgError(e));
    }
  };
  return (
    <section className="space-y-2 rounded-xl border border-slate-700 bg-slate-800 p-4">
      <h2 className="text-sm font-bold">Nueva versión</h2>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <TextField label="Versión (p. ej. v3 o 2027-01)" value={etiqueta} onChange={setEtiqueta} />
        <SelectField label="Ámbito" value={ambito} onChange={setAmbito}>
          <option value="">Toda la empresa</option>
          {centros.map((c) => (
            <option key={c.id} value={c.id}>
              Sólo el centro {c.name}
            </option>
          ))}
        </SelectField>
        <SelectField label="Partir del texto de" value={copia} onChange={setCopia}>
          <option value="">La que rige ahora (o la configuración)</option>
          <option value="modelo">Contrato modelo (14 cláusulas, con la de fianza)</option>
          {lista.items.map((p) => (
            <option key={p.id} value={p.id}>
              {p.versionLabel} · {ESTADO[p.status].texto}
              {p.centerName ? ` · ${p.centerName}` : ""}
            </option>
          ))}
        </SelectField>
      </div>
      <button className={btnPrimary} disabled={!etiqueta.trim()} onClick={() => void crear()}>
        Crear borrador
      </button>
      {error && <ErrorBox>{error}</ErrorBox>}
    </section>
  );
}

function Comparar({ lista, id }: { lista: ListaPlantillas; id: string }) {
  const [con, setCon] = useState("");
  const [diff, setDiff] = useState<DiffPlantillas | null>(null);
  const [error, setError] = useState<string | null>(null);
  const comparar = async (otra: string) => {
    setCon(otra);
    setDiff(null);
    setError(null);
    if (!otra) return;
    try {
      setDiff(await api.compararPlantillas(otra, id));
    } catch (e) {
      setError(msgError(e));
    }
  };
  const cambios = diff?.lines.filter((l) => l.tipo !== "igual").length ?? 0;
  return (
    <div className="space-y-2">
      <div className="sm:w-80">
        <SelectField label="Comparar con" value={con} onChange={(v) => void comparar(v)}>
          <option value="">—</option>
          {lista.items
            .filter((p) => p.id !== id)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.versionLabel} · {ESTADO[p.status].texto}
                {p.centerName ? ` · ${p.centerName}` : ""}
              </option>
            ))}
        </SelectField>
      </div>
      {error && <ErrorBox>{error}</ErrorBox>}
      {diff && (
        <div className="space-y-1">
          <p className="text-[12px] text-slate-400">
            De {diff.from.versionLabel} a {diff.to.versionLabel}: {cambios ? `${cambios} línea(s) cambian` : "el texto es idéntico"}.
          </p>
          <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-lg border border-slate-700 bg-slate-950 p-3 text-[12px] leading-relaxed">
            {diff.lines.map((l, i) => (
              <div
                key={i}
                className={l.tipo === "nueva" ? "bg-emerald-500/15 text-emerald-200" : l.tipo === "quitada" ? "bg-rose-500/15 text-rose-200 line-through" : "text-slate-300"}
              >
                {l.tipo === "nueva" ? "+ " : l.tipo === "quitada" ? "− " : "  "}
                {l.texto || " "}
              </div>
            ))}
          </pre>
        </div>
      )}
    </div>
  );
}

function Editor({ id, lista, onCambio, onBorrada }: { id: string; lista: ListaPlantillas; onCambio: () => void; onBorrada: () => void }) {
  const [p, setP] = useState<PlantillaDetalle | null>(null);
  const [texto, setTexto] = useState("");
  const [nombre, setNombre] = useState("");
  const [notas, setNotas] = useState("");
  const [vigor, setVigor] = useState(lista.hoy);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [confirmar, setConfirmar] = useState<"publicar" | "archivar" | "borrar" | null>(null);

  const cargar = useCallback(async () => {
    try {
      const d = await api.plantilla(id);
      setP(d);
      setTexto(d.body);
      setNombre(d.name);
      setNotas(d.notes ?? "");
      setError(null);
    } catch (e) {
      setError(msgError(e));
    }
  }, [id]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  const hacer = async (accion: () => Promise<unknown>, ok: string) => {
    setError(null);
    setAviso(null);
    try {
      await accion();
      setAviso(ok);
      setConfirmar(null);
      await cargar();
      onCambio();
    } catch (e) {
      setError(msgError(e));
      setConfirmar(null);
    }
  };

  if (!p) return error ? <ErrorBox>{error}</ErrorBox> : <p className="text-sm text-slate-400">Cargando…</p>;
  const borrador = p.status === "draft";
  const cambiado = texto !== p.body || nombre !== p.name || notas !== (p.notes ?? "");
  const rige = lista.vigenteEmpresa === p.id || Object.values(lista.vigentePorCentro).includes(p.id);

  return (
    <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-800 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-bold">Versión {p.versionLabel}</h2>
        <Chip estado={p.status} />
        {rige && <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[11px] font-semibold text-sky-200">Rige hoy</span>}
        <span className="text-[12px] text-slate-400">
          {p.centerName ? `Centro ${p.centerName}` : "Toda la empresa"}
          {p.effectiveFrom && ` · en vigor desde ${fecha(p.effectiveFrom)}`}
          {p.documentos > 0 && ` · ${p.documentos} documento(s) generados con ella`}
        </span>
      </div>
      {aviso && <Aviso tono="bien">{aviso}</Aviso>}
      {error && <ErrorBox>{error}</ErrorBox>}
      {!borrador && (
        <Aviso tono="info">
          Publicada: este texto ya no se puede cambiar (lo garantiza la base de datos). Para modificarlo, crea una versión nueva a partir de esta. Huella del texto:{" "}
          <code className="break-all text-[11px]">{p.bodySha256}</code>
        </Aviso>
      )}
      {p.unknownFields.length > 0 && (
        <Aviso tono="aviso">
          Campos que no existen: {p.unknownFields.map((c) => `{{${c}}}`).join(", ")}. No se puede publicar hasta corregirlos.
        </Aviso>
      )}
      {borrador ? (
        <>
          <TextField label="Nombre" value={nombre} onChange={setNombre} />
          <TextAreaField label="Texto de las condiciones" value={texto} onChange={setTexto} rows={18} />
          <p className="text-[12px] text-slate-400">
            Campos que se rellenan solos con los datos del emisor al generar cada contrato: {CAMPOS.map((c) => `{{${c}}}`).join(", ")}.
          </p>
          <TextAreaField label="Notas internas (qué cambia en esta versión)" value={notas} onChange={setNotas} rows={2} />
        </>
      ) : (
        <>
          <p className="text-sm font-semibold">{p.name}</p>
          <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-lg border border-slate-700 bg-slate-950 p-3 text-[12px] leading-relaxed text-slate-200">{p.body}</pre>
          {p.notes && <p className="text-[12px] text-slate-400">Notas: {p.notes}</p>}
        </>
      )}

      <div className="flex flex-wrap items-end gap-2">
        {borrador && (
          <button className={btnPrimary} disabled={!cambiado} onClick={() => void hacer(() => api.guardarPlantilla(id, { body: texto, name: nombre, notes: notas || null }), "Borrador guardado.")}>
            Guardar borrador
          </button>
        )}
        <button className={btnSecondary} disabled={cambiado} title={cambiado ? "Guarda antes de previsualizar" : ""} onClick={() => void api.vistaPreviaPlantilla(id).catch((e) => setError(msgError(e)))}>
          Vista previa (PDF)
        </button>
        {borrador && confirmar !== "publicar" && (
          <button className={btnSecondary} disabled={cambiado} onClick={() => setConfirmar("publicar")}>
            Publicar…
          </button>
        )}
        {borrador && confirmar !== "borrar" && (
          <button className={btnDanger} onClick={() => setConfirmar("borrar")}>
            Borrar borrador
          </button>
        )}
        {p.status === "published" && confirmar !== "archivar" && (
          <button className={btnSecondary} onClick={() => setConfirmar("archivar")}>
            Archivar
          </button>
        )}
      </div>

      {confirmar === "publicar" && (
        <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <p>
            Al publicar, el texto queda <b>fijo para siempre</b> y se usará en los contratos que se generen desde la fecha de entrada en vigor. Los contratos ya hechos no
            cambian. Antes de publicarlo, debe estar validado jurídicamente.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-48">
              <TextField label="Entra en vigor el" type="date" value={vigor} onChange={setVigor} />
            </div>
            <button className={btnPrimary} onClick={() => void hacer(() => api.publicarPlantilla(id, vigor), `Versión ${p.versionLabel} publicada: rige desde el ${fecha(vigor)}.`)}>
              Sí, publicar
            </button>
            <button className={btnSecondary} onClick={() => setConfirmar(null)}>
              Cancelar
            </button>
          </div>
        </div>
      )}
      {confirmar === "archivar" && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-600 p-3 text-sm">
          ¿Archivar? Dejará de usarse en contratos nuevos (los hechos no cambian).
          <button className={btnPrimary} onClick={() => void hacer(() => api.archivarPlantilla(id), "Versión archivada.")}>
            Sí, archivar
          </button>
          <button className={btnSecondary} onClick={() => setConfirmar(null)}>
            Cancelar
          </button>
        </div>
      )}
      {confirmar === "borrar" && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-rose-500/40 p-3 text-sm">
          ¿Borrar este borrador?
          <button
            className={btnDanger}
            onClick={() =>
              void api.borrarPlantilla(id).then(
                () => onBorrada(),
                (e) => setError(msgError(e))
              )
            }
          >
            Sí, borrar
          </button>
          <button className={btnSecondary} onClick={() => setConfirmar(null)}>
            Cancelar
          </button>
        </div>
      )}

      <Comparar lista={lista} id={id} />
      <p className="text-[11px] text-slate-500">
        Creada {fechaHora(p.createdAt)}
        {p.publishedAt && ` · publicada ${fechaHora(p.publishedAt)}`}
        {p.archivedAt && ` · archivada ${fechaHora(p.archivedAt)}`}
      </p>
    </section>
  );
}

export default function PlantillasContrato() {
  const [lista, setLista] = useState<ListaPlantillas | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      setLista(await api.plantillas());
      setError(null);
    } catch (e) {
      setError(msgError(e));
    }
  }, []);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  return (
    <div className="space-y-4">
      <Cabecera
        titulo="Plantillas de contrato"
        descripcion="Versiones de las condiciones generales. Se publica una versión con fecha de entrada en vigor; los contratos firmados conservan siempre la suya."
      />
      {error && <ErrorBox>{error}</ErrorBox>}
      {lista && !lista.vigenteEmpresa && (
        <Aviso tono="info">
          Todavía no hay ninguna versión publicada: los contratos usan el texto de Configuración → Condiciones generales. Crea una versión, revísala con vuestra asesoría
          y publícala.
        </Aviso>
      )}
      <TableWrap>
        <thead>
          <tr>
            <th className={thCls}>Versión</th>
            <th className={thCls}>Ámbito</th>
            <th className={thCls}>Estado</th>
            <th className={thCls}>En vigor desde</th>
            <th className={thCls}>Documentos</th>
          </tr>
        </thead>
        <tbody>
          {!lista && <EmptyRow cols={5} text="Cargando…" />}
          {lista?.items.length === 0 && <EmptyRow cols={5} text="Sin versiones todavía." />}
          {lista?.items.map((p) => {
            const rige = lista.vigenteEmpresa === p.id || Object.values(lista.vigentePorCentro).includes(p.id);
            return (
              <tr key={p.id} onClick={() => setSel(p.id)} className={`cursor-pointer border-t border-slate-700 hover:bg-slate-800 ${sel === p.id ? "bg-slate-800" : ""}`}>
                <td className={tdCls}>
                  <span className="font-semibold">{p.versionLabel}</span> <span className="text-slate-400">{p.name}</span>
                  {rige && <span className="ml-2 rounded bg-sky-500/20 px-1.5 py-0.5 text-[11px] font-semibold text-sky-200">Rige hoy</span>}
                </td>
                <td className={tdCls}>{p.centerName ?? "Toda la empresa"}</td>
                <td className={tdCls}>
                  <Chip estado={p.status} />
                </td>
                <td className={tdCls}>{p.effectiveFrom ? fecha(p.effectiveFrom) : "—"}</td>
                <td className={tdCls}>{p.documentos}</td>
              </tr>
            );
          })}
        </tbody>
      </TableWrap>
      {sel && lista && (
        <Editor
          key={sel}
          id={sel}
          lista={lista}
          onCambio={() => void cargar()}
          onBorrada={() => {
            setSel(null);
            void cargar();
          }}
        />
      )}
      {lista && (
        <NuevaVersion
          lista={lista}
          onCreada={(id) => {
            setSel(id);
            void cargar();
          }}
        />
      )}
    </div>
  );
}
