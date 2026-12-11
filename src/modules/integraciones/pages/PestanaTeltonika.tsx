import { useCallback, useEffect, useState } from "react";
import { getAdminHeaders } from "../../adminHeaders";

/**
 * Diagnóstico de los equipos Teltonika del receptor TCP propio.
 *
 * Habla con /api/v1/admin/telematics/teltonika/* (solo super-admin). Lo que
 * se ve sale tal cual de la base: el hex de cada paquete, el valor crudo de
 * cada elemento AVL y, al lado, la conversión del catálogo, que dice si está
 * revisada. Ninguna conversión está validada todavía con el equipo real.
 */

const BASE = "/api/v1/admin/telematics/teltonika";

type Vehiculo = {
  vehiculoId: string;
  matricula: string | null;
  bastidor: string | null;
  numeroUnidad: string | null;
  marca: string | null;
  modelo: string | null;
  tipo: string | null;
};

type Equipo = {
  id: string;
  imei: string;
  modelo: string;
  firmware: string | null;
  estado: string;
  empresaId: string | null;
  simulado: boolean;
  enLinea: boolean;
  conexionAbierta: boolean;
  ultimoContactoEn: string | null;
  ultimoMomento: string | null;
  posicion: { lat: number; lng: number; en: string } | null;
  velocidad: number | null;
  satelites: number | null;
  registrosTotal: number;
  paquetesTotal: number;
  ipUltima: string | null;
  vehiculo: Vehiculo | null;
};

type Elemento = {
  id: number;
  conocido: boolean;
  revisado: boolean;
  nombre: string | null;
  bytes: number | "x";
  crudo: number | string;
  valor: number | null;
  unidad: string | null;
  avisos: string[];
};

type Paquete = {
  id: string;
  recibidoEn: string;
  codec: number;
  resultado: string;
  registros: number;
  registrosNuevos: number;
  ackRegistros: number | null;
  bytes: number;
  hex: string;
  decodificado:
    | { tipo: "avl"; registros: Array<{ momento: string; latitud: number; longitud: number; satelites: number; velocidad: number; prioridad: number; eventoIoId: number; elementos: Elemento[] }> }
    | { tipo: "codec12"; mensaje: string; tipoMensaje: string }
    | { tipo: "ilegible"; motivo: string }
    | { tipo: "sin_interpretar" };
};

type Detalle = {
  equipo: Equipo;
  vehiculo: Vehiculo | null;
  ultimoRegistro: { momento: string | null; prioridad: number | null; elementos: Elemento[] } | null;
  conexiones: Array<Record<string, string | number | null>>;
  paquetesPorResultado: Array<{ resultado: string; codec: number; n: number; registros: number; ultimo: string }>;
  comandos: Array<{ id: string; comando: string; estado: string; solicitado_en: string; respondido_en: string | null; respuesta: string | null; ultimo_error: string | null }>;
};

async function pedir<T>(ruta: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + ruta, {
    ...init,
    headers: getAdminHeaders({ "Content-Type": "application/json", ...(init?.headers ?? {}) }),
  });
  const body = (await res.json().catch(() => null)) as { message?: string; error?: string } | null;
  if (!res.ok) throw new Error(body?.message || body?.error || `Error ${res.status}`);
  return body as T;
}

function fecha(v: string | null | undefined): string {
  if (!v) return "—";
  return new Date(v).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function hace(v: string | null | undefined): string {
  if (!v) return "";
  const s = Math.round((Date.now() - new Date(v).getTime()) / 1000);
  if (s < 0) return "en el futuro";
  if (s < 120) return `hace ${s} s`;
  if (s < 7200) return `hace ${Math.round(s / 60)} min`;
  if (s < 172800) return `hace ${Math.round(s / 3600)} h`;
  return `hace ${Math.round(s / 86400)} d`;
}

const ESTADO_CLASE: Record<string, string> = {
  autorizado: "bg-emerald-500/15 text-emerald-300",
  alta: "bg-slate-500/15 text-slate-300",
  bloqueado: "bg-rose-500/15 text-rose-300",
  baja: "bg-slate-700/40 text-slate-500",
};

function TablaElementos({ elementos }: { elementos: Elemento[] }) {
  if (elementos.length === 0) return <p className="text-[11px] text-slate-500">Sin elementos IO.</p>;
  return (
    <table className="w-full text-[11px]">
      <thead className="text-left text-slate-500">
        <tr>
          <th className="py-1 pr-2">AVL</th>
          <th className="pr-2">Nombre (catálogo oficial)</th>
          <th className="pr-2">Crudo</th>
          <th className="pr-2">Convertido</th>
          <th>Avisos</th>
        </tr>
      </thead>
      <tbody>
        {elementos.map((e) => (
          <tr key={e.id} className="border-t border-slate-800">
            <td className="py-0.5 pr-2 font-mono">{e.id}</td>
            <td className={`pr-2 ${e.conocido ? "" : "text-amber-300"}`}>
              {e.nombre ?? "fuera del catálogo"}
              {e.revisado && <span className="ml-1 rounded bg-sky-500/15 px-1 text-[9px] text-sky-300">revisado</span>}
            </td>
            <td className="pr-2 font-mono">{String(e.crudo)}</td>
            <td className="pr-2 font-mono">{e.valor === null ? "—" : `${e.valor}${e.unidad ? ` ${e.unidad}` : ""}`}</td>
            <td className="text-[10px] text-amber-300/80">{e.avisos.join(", ")}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PaqueteFila({ p }: { p: Paquete }) {
  const [abierto, setAbierto] = useState(false);
  return (
    <div className="rounded border border-slate-800 p-2">
      <button onClick={() => setAbierto(!abierto)} className="flex w-full items-center gap-2 text-left text-[11px]">
        <span className="font-mono text-slate-400">{fecha(p.recibidoEn)}</span>
        <span className="rounded bg-slate-800 px-1 font-mono">0x{p.codec.toString(16).padStart(2, "0")}</span>
        <span className={p.resultado === "aceptado" ? "text-emerald-300" : p.resultado === "otro_codec" ? "text-sky-300" : "text-rose-300"}>{p.resultado}</span>
        <span className="text-slate-400">{p.registros} reg. ({p.registrosNuevos} nuevos) · ACK {p.ackRegistros ?? "—"} · {p.bytes} B</span>
        <span className="ml-auto text-slate-500">{abierto ? "▲" : "▼"}</span>
      </button>
      {abierto && (
        <div className="mt-2 space-y-2">
          <div>
            <div className="mb-1 flex items-center gap-2 text-[10px] text-slate-500">
              Hex original
              <button className="rounded bg-slate-800 px-1 text-slate-300" onClick={() => void navigator.clipboard?.writeText(p.hex)}>copiar</button>
            </div>
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-slate-950 p-2 font-mono text-[10px] text-slate-300">{p.hex}</pre>
          </div>
          {p.decodificado.tipo === "avl" &&
            p.decodificado.registros.map((r, i) => (
              <div key={i} className="rounded bg-slate-950/60 p-2">
                <p className="mb-1 text-[11px] text-slate-300">
                  {fecha(r.momento)} · {r.latitud}, {r.longitud} · {r.satelites} sat · {r.velocidad} km/h · prioridad {r.prioridad} · evento {r.eventoIoId}
                </p>
                <TablaElementos elementos={r.elementos} />
              </div>
            ))}
          {p.decodificado.tipo === "codec12" && (
            <p className="text-[11px] text-sky-200">
              Codec 12 ({p.decodificado.tipoMensaje}): <span className="font-mono">{p.decodificado.mensaje}</span>
            </p>
          )}
          {p.decodificado.tipo === "ilegible" && <p className="text-[11px] text-rose-300">No se puede leer: {p.decodificado.motivo}</p>}
        </div>
      )}
    </div>
  );
}

function DetalleEquipo({ imei, consulta, onCambio }: { imei: string; consulta: string; onCambio: () => void }) {
  const [d, setD] = useState<Detalle | null>(null);
  const [paquetes, setPaquetes] = useState<Paquete[]>([]);
  const [ids, setIds] = useState<Array<{ id: number; enCatalogo: boolean; nombre: string | null; veces: number; ultimoCrudo: number | string; ultimoValor: number | null; unidad: string | null }>>([]);
  const [soloErrores, setSoloErrores] = useState(false);
  const [comando, setComando] = useState("getver");
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Subir este contador vuelve a pedir los datos.
  const [recarga, setRecarga] = useState(0);
  const cargar = useCallback(() => setRecarga((n) => n + 1), []);

  useEffect(() => {
    // Una respuesta que llega tarde (se cambió de equipo o de empresa) se descarta.
    let vigente = true;
    Promise.all([
      pedir<Detalle>(`/equipos/${imei}?${consulta}`),
      pedir<{ paquetes: Paquete[] }>(`/equipos/${imei}/paquetes?${consulta}&limite=30${soloErrores ? "&errores=1" : ""}`),
      pedir<{ identificadores: typeof ids }>(`/equipos/${imei}/identificadores?${consulta}`),
    ]).then(
      ([det, paq, idv]) => {
        if (!vigente) return;
        setError(null);
        setD(det);
        setPaquetes(paq.paquetes);
        setIds(idv.identificadores);
      },
      (e: Error) => vigente && setError(e.message),
    );
    return () => {
      vigente = false;
    };
  }, [imei, consulta, soloErrores, recarga]);

  const pedirComando = async () => {
    try {
      setMsg(null);
      const r = await pedir<{ aviso: string }>(`/equipos/${imei}/comandos?${consulta}`, { method: "POST", body: JSON.stringify({ comando }) });
      setMsg(r.aviso);
      cargar();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const cambiarEstado = async (estado: string) => {
    if (estado === "autorizado" && !confirm(`¿Autorizar el IMEI ${imei}? A partir de ahora el receptor aceptará sus conexiones.`)) return;
    try {
      await pedir(`/equipos/${imei}?${consulta}`, { method: "PATCH", body: JSON.stringify({ estado }) });
      cargar();
      onCambio();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (error) return <p className="rounded bg-rose-500/10 p-2 text-xs text-rose-300">{error}</p>;
  if (!d) return <p className="text-xs text-slate-500">Cargando…</p>;
  const e = d.equipo;
  return (
    <div className="space-y-4 rounded-lg border border-slate-700 bg-slate-950/40 p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-mono text-sm font-bold">{e.imei}</span>
        <span>{e.modelo}</span>
        <span className="text-slate-400">firmware: {e.firmware ?? "sin anotar"}</span>
        {e.simulado && <span className="rounded bg-amber-500/15 px-1 text-[10px] text-amber-300">SIMULADO · no vale como prueba real</span>}
        <label className="ml-auto flex items-center gap-1 text-[11px] text-slate-400">
          Estado
          <select value={e.estado} onChange={(x) => void cambiarEstado(x.target.value)} className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-xs">
            {["alta", "autorizado", "bloqueado", "baja"].map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <button onClick={() => cargar()} className="rounded bg-slate-800 px-2 py-0.5 text-[11px]">↻</button>
      </div>
      <p className="text-[11px] text-slate-400">
        Vehículo:{" "}
        {d.vehiculo
          ? `${d.vehiculo.matricula ?? "(sin matrícula)"} · ${d.vehiculo.tipo ?? "tipo ?"} · unidad ${d.vehiculo.numeroUnidad ?? "—"} · bastidor ${d.vehiculo.bastidor ?? "—"}`
          : "sin enlazar. Se enlaza en la conciliación de flota, como Movertis o Webfleet, activando antes el conector «Teltonika» de la empresa."}
      </p>

      <section>
        <h4 className="mb-1 text-xs font-bold text-slate-300">Último registro {d.ultimoRegistro?.momento ? `· ${fecha(d.ultimoRegistro.momento)} (${hace(d.ultimoRegistro.momento)})` : ""}</h4>
        {d.ultimoRegistro ? <TablaElementos elementos={d.ultimoRegistro.elementos} /> : <p className="text-[11px] text-slate-500">Todavía no ha entregado ningún registro AVL.</p>}
      </section>

      <section>
        <h4 className="mb-1 text-xs font-bold text-slate-300">Identificadores AVL que manda (últimos 500 registros)</h4>
        <div className="flex flex-wrap gap-1">
          {ids.map((x) => (
            <span key={x.id} title={`${x.nombre ?? "fuera del catálogo"} · ${x.veces} veces · último crudo ${x.ultimoCrudo}`} className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${x.enCatalogo ? "bg-slate-800 text-slate-300" : "bg-amber-500/20 text-amber-200"}`}>
              {x.id}
            </span>
          ))}
          {ids.length === 0 && <span className="text-[11px] text-slate-500">ninguno todavía</span>}
        </div>
      </section>

      <section>
        <div className="mb-1 flex items-center gap-2">
          <h4 className="text-xs font-bold text-slate-300">Paquetes</h4>
          <label className="flex items-center gap-1 text-[11px] text-slate-400">
            <input type="checkbox" checked={soloErrores} onChange={(x) => setSoloErrores(x.target.checked)} /> solo errores
          </label>
          <span className="text-[10px] text-slate-500">
            30 días: {d.paquetesPorResultado.map((p) => `${p.resultado} 0x${p.codec.toString(16)} ×${p.n}`).join(" · ") || "ninguno"}
          </span>
        </div>
        <div className="space-y-1">{paquetes.map((p) => <PaqueteFila key={p.id} p={p} />)}</div>
      </section>

      <section>
        <h4 className="mb-1 text-xs font-bold text-slate-300">Conexiones</h4>
        <table className="w-full text-[11px]">
          <thead className="text-left text-slate-500">
            <tr><th>Abierta</th><th>Cerrada</th><th>Resultado / motivo</th><th>IP origen</th><th>Paquetes</th><th>Registros</th></tr>
          </thead>
          <tbody>
            {d.conexiones.map((c) => (
              <tr key={String(c.id)} className="border-t border-slate-800">
                <td>{fecha(c.abierta_en as string)}</td>
                <td>{c.cerrada_en ? fecha(c.cerrada_en as string) : <span className="text-emerald-300">abierta</span>}</td>
                <td>{c.resultado}{c.motivo_cierre ? ` / ${c.motivo_cierre}` : ""}</td>
                <td className="font-mono">{c.ip ?? "—"}</td>
                <td>{c.paquetes}</td>
                <td>{c.registros} ({c.registros_nuevos} nuevos)</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h4 className="mb-1 text-xs font-bold text-slate-300">Comandos de solo lectura (Codec 12)</h4>
        <div className="mb-2 flex items-center gap-2">
          <input value={comando} onChange={(x) => setComando(x.target.value)} className="w-48 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs" />
          <button onClick={() => void pedirComando()} className="rounded bg-sky-700 px-2 py-1 text-xs font-bold">Pedir</button>
          <span className="text-[10px] text-slate-500">getver, getinfo, getstatus, getgps, getgnss, getio, getimeiccid, getcfgtime, getlimits, odoget, readio N, getparam N</span>
        </div>
        {msg && <p className="mb-1 text-[11px] text-slate-300">{msg}</p>}
        <table className="w-full text-[11px]">
          <tbody>
            {d.comandos.map((c) => (
              <tr key={c.id} className="border-t border-slate-800 align-top">
                <td className="py-0.5 pr-2 font-mono">{c.comando}</td>
                <td className="pr-2">{c.estado}</td>
                <td className="pr-2 text-slate-400">{fecha(c.solicitado_en)}</td>
                <td className="break-all font-mono text-sky-200">{c.respuesta ?? c.ultimo_error ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

export default function PestanaTeltonika({ tenantId }: { tenantId: string }) {
  const [todas, setTodas] = useState(false);
  const [datos, setDatos] = useState<{ esquema: number; equipos: Equipo[]; rechazos: Array<Record<string, string | number | null>> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seleccionado, setSeleccionado] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const [nuevoImei, setNuevoImei] = useState("");
  const [msgAlta, setMsgAlta] = useState<string | null>(null);

  const consulta = todas ? "todas=1" : `tenantId=${encodeURIComponent(tenantId)}`;

  const [recarga, setRecarga] = useState(0);
  const cargar = useCallback(() => setRecarga((n) => n + 1), []);

  useEffect(() => {
    let vigente = true;
    pedir<{ esquema: number; equipos: Equipo[]; rechazos: Array<Record<string, string | number | null>> }>(`/equipos?${consulta}`).then(
      (r) => {
        if (!vigente) return;
        setError(null);
        setDatos(r);
      },
      (e: Error) => {
        if (!vigente) return;
        setError(e.message);
        setDatos(null);
      },
    );
    return () => {
      vigente = false;
    };
  }, [consulta, recarga]);

  useEffect(() => {
    if (!auto) return;
    const t = setInterval(cargar, 15_000);
    return () => clearInterval(t);
  }, [auto, cargar]);

  const alta = async () => {
    try {
      setMsgAlta(null);
      await pedir(`/equipos`, { method: "POST", body: JSON.stringify({ imei: nuevoImei.trim(), empresaId: todas ? null : tenantId }) });
      setMsgAlta("Dado de alta en estado «alta». Todavía NO puede conectar: autorízalo cuando esté listo.");
      setNuevoImei("");
      cargar();
    } catch (e) {
      setMsgAlta((e as Error).message);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <label className="flex items-center gap-1 text-slate-300">
          <input type="checkbox" checked={todas} onChange={(e) => setTodas(e.target.checked)} /> Todas las empresas
        </label>
        <label className="flex items-center gap-1 text-slate-400">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> actualizar cada 15 s
        </label>
        <button onClick={() => cargar()} className="rounded bg-slate-800 px-2 py-1">↻ Actualizar</button>
        {datos && <span className="text-slate-500">esquema de telemática v{datos.esquema}</span>}
      </div>

      {error && <p className="rounded bg-rose-500/10 p-2 text-xs text-rose-300">{error}</p>}

      <div className="flex items-center gap-2 text-xs">
        <input value={nuevoImei} onChange={(e) => setNuevoImei(e.target.value)} placeholder="IMEI (15 dígitos)" className="w-44 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono" />
        <button onClick={() => void alta()} disabled={!/^\d{15}$/.test(nuevoImei.trim())} className="rounded bg-sky-700 px-2 py-1 font-bold disabled:opacity-40">
          Dar de alta {todas ? "(sin empresa)" : "en esta empresa"}
        </button>
        {msgAlta && <span className="text-slate-300">{msgAlta}</span>}
      </div>

      {datos && (
        <table className="w-full text-xs">
          <thead className="text-left text-[11px] text-slate-500">
            <tr>
              <th className="py-1">IMEI</th><th>Vehículo</th><th>Estado</th><th>Conexión</th><th>Último contacto</th>
              <th>Último registro</th><th>Posición</th><th>Sat.</th><th>km/h</th><th>Registros</th><th>IP</th>
            </tr>
          </thead>
          <tbody>
            {datos.equipos.map((e) => (
              <tr key={e.id} onClick={() => setSeleccionado(seleccionado === e.imei ? null : e.imei)} className={`cursor-pointer border-t border-slate-800 hover:bg-slate-800/40 ${seleccionado === e.imei ? "bg-slate-800/60" : ""}`}>
                <td className="py-1 font-mono">
                  {e.imei}
                  {e.simulado && <span className="ml-1 rounded bg-amber-500/15 px-1 text-[9px] text-amber-300">SIM</span>}
                </td>
                <td>{e.vehiculo ? (e.vehiculo.matricula ?? "enlazado") : <span className="text-slate-500">—</span>}</td>
                <td><span className={`rounded px-1.5 py-0.5 text-[10px] ${ESTADO_CLASE[e.estado] ?? ""}`}>{e.estado}</span></td>
                <td>{e.enLinea ? <span className="text-emerald-300">● en línea</span> : <span className="text-slate-500">○ sin conexión</span>}</td>
                <td title={fecha(e.ultimoContactoEn)}>{hace(e.ultimoContactoEn) || "nunca"}</td>
                <td title={fecha(e.ultimoMomento)}>{hace(e.ultimoMomento) || "—"}</td>
                <td>
                  {e.posicion ? (
                    <a href={`https://www.openstreetmap.org/?mlat=${e.posicion.lat}&mlon=${e.posicion.lng}#map=16/${e.posicion.lat}/${e.posicion.lng}`} target="_blank" rel="noreferrer" onClick={(x) => x.stopPropagation()} className="text-sky-300 underline">
                      {e.posicion.lat.toFixed(5)}, {e.posicion.lng.toFixed(5)}
                    </a>
                  ) : "—"}
                </td>
                <td>{e.satelites ?? "—"}</td>
                <td>{e.velocidad ?? "—"}</td>
                <td>{e.registrosTotal}</td>
                <td className="font-mono text-[10px]">{e.ipUltima ?? "—"}</td>
              </tr>
            ))}
            {datos.equipos.length === 0 && (
              <tr><td colSpan={11} className="py-3 text-center text-slate-500">Ningún equipo {todas ? "" : "en esta empresa"}.</td></tr>
            )}
          </tbody>
        </table>
      )}

      {seleccionado && <DetalleEquipo imei={seleccionado} consulta={consulta} onCambio={() => cargar()} />}

      {datos && todas && (
        <section>
          <h4 className="mb-1 text-xs font-bold text-slate-300">Conexiones rechazadas (7 días)</h4>
          {datos.rechazos.length === 0 ? (
            <p className="text-[11px] text-slate-500">Ninguna.</p>
          ) : (
            <table className="w-full text-[11px]">
              <tbody>
                {datos.rechazos.map((r, i) => (
                  <tr key={i} className="border-t border-slate-800">
                    <td className="font-mono">{r.imei_recibido ?? "(sin IMEI)"}</td>
                    <td>{r.resultado}</td>
                    <td>×{r.veces}</td>
                    <td>{fecha(r.ultima as string)}</td>
                    <td className="font-mono">{r.ultima_ip}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}
