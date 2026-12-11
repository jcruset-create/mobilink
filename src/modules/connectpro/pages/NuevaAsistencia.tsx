/**
 * Connect Pro — Nueva asistencia: formulario por bloques (expediente,
 * solicitante, ubicación, vehículo, incidencia) con borradores y validación.
 */

import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { boFetch } from "../services/api";
import SelectorProveedorTaller, { type Seleccion } from "../components/SelectorProveedorTaller";
import { PageTitle, Card, Input, Select, Button, ErrorBanner } from "../components/ui";
import CapturaWhatsApp from "../components/CapturaWhatsApp";
import ConfirmarImportacionIA, { type PropuestaIA, type ExtraIA } from "../components/ConfirmarImportacionIA";
import type { ServiceType, VehicleType } from "../types";
import type { Client } from "./Clientes";
import { useCentroDeTrabajo } from "../components/CentroDeTrabajo";
import BuscarUbicacion from "../components/BuscarUbicacion";
import LocationPickerModal from "../../../components/LocationPickerModal";

type Form = {
  expedientNumber: string; externalReference: string; clientName: string;
  priority: string; slaMinutes: string; serviceType: string;
  requesterName: string; requesterPhone: string; requesterEmail: string; requesterLanguage: string; requesterNotes: string;
  customerName: string; customerPhone: string;
  address: string; lat: string; lng: string; road: string; km: string; direction: string; placeRef: string;
  vehicleType: string; make: string; model: string; plate: string; trailerPlate: string; vin: string; fuel: string;
  electric: boolean; trailer: boolean; weight: string; cargo: string; dangerous: boolean;
  description: string; diagnosis: string; notes: string;
};

const EMPTY: Form = {
  expedientNumber: "", externalReference: "", clientName: "", priority: "normal", slaMinutes: "", serviceType: "other",
  requesterName: "", requesterPhone: "", requesterEmail: "", requesterLanguage: "es", requesterNotes: "",
  customerName: "", customerPhone: "",
  address: "", lat: "", lng: "", road: "", km: "", direction: "", placeRef: "",
  vehicleType: "car", make: "", model: "", plate: "", trailerPlate: "", vin: "", fuel: "",
  electric: false, trailer: false, weight: "", cargo: "", dangerous: false,
  description: "", diagnosis: "", notes: "",
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="p-4">
      <h2 className="mb-3 text-sm font-semibold text-cyan-300">{title}</h2>
      <div className="flex flex-wrap gap-2">{children}</div>
    </Card>
  );
}

function Field({ label, children, w = "" }: { label: string; children: React.ReactNode; w?: string }) {
  return (
    <label className={`flex flex-col gap-1 ${w}`}>
      <span className="text-[11px] uppercase tracking-wide text-slate-400">{label}</span>
      {children}
    </label>
  );
}

export default function NuevaAsistencia() {
  const navigate = useNavigate();
  const [f, setF] = useState<Form>(EMPTY);
  const [types, setTypes] = useState<ServiceType[]>([]);
  const [vehicleTypes, setVehicleTypes] = useState<VehicleType[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [clientId, setClientId] = useState("");
  // A quién se factura, que no siempre es quien pide el servicio.
  const [billingClientId, setBillingClientId] = useState("");
  // A quién se le encarga: proveedor → taller → contacto.
  const [subcontrata, setSubcontrata] = useState<Seleccion>({
    providerCompanyId: null, workshopId: null, contactId: null,
  });
  const [error, setError] = useState<string | null>(null);
  const [ajustandoEnMapa, setAjustandoEnMapa] = useState(false);
  const [busy, setBusy] = useState(false);
  const [conceptos, setConceptos] = useState<Concepto[]>([]);
  // Medidas y marcas del catálogo de la central: lo previsto se elige de
  // ahí, no se teclea. Una medida escrita a mano que no exista en el
  // catálogo no casa con ningún precio y manda la tarifa a revisión.
  const { centro } = useCentroDeTrabajo();
  const [medidas, setMedidas] = useState<string[]>([]);
  const [marcas, setMarcas] = useState<string[]>([]);
  // Extracción por IA: pegar la conversación de WhatsApp o subir capturas
  const [iaAbierto, setIaAbierto] = useState(false);
  const [iaTexto, setIaTexto] = useState("");
  const [iaImagenes, setIaImagenes] = useState<string[]>([]);
  const [iaBusy, setIaBusy] = useState(false);
  const [iaMsg, setIaMsg] = useState<string | null>(null);
  // Sesión de captura de WhatsApp, para vincularla a la asistencia al crearla
  const [capturaId, setCapturaId] = useState<number | null>(null);
  /** Propuesta de la IA pendiente de confirmar (ventana de revisión). */
  const [revision, setRevision] = useState<{
    origen: string; propuestas: PropuestaIA[]; extras: ExtraIA[];
    resumen: string | null; confianza: "high" | "medium" | "low" | null;
  } | null>(null);

  useEffect(() => {
    boFetch<{ service_types: ServiceType[]; vehicle_types?: VehicleType[] }>("/catalogs")
      .then((r) => {
        setTypes(r.service_types.filter((t) => t.active));
        setVehicleTypes((r.vehicle_types ?? []).filter((t) => t.active));
      })
      .catch(() => {});
  }, []);

  // Los clientes, los del centro elegido: el selector no puede ofrecer un
  // cliente de otra central, que no tiene contrato aqui y no se podria
  // facturar. Sin centro elegido salen todos, como antes.
  useEffect(() => {
    boFetch<{ data: Client[] }>("/clients", { centro })
      .then((r) => setClients(r.data.filter((c) => c.active))).catch(() => {});
  }, [centro]);

  useEffect(() => {
    if (centro == null) return;
    boFetch<{ data: { normalizedCode: string; active: boolean }[] }>("/pricing/catalog/sizes", { centro })
      .then((r) => setMedidas(r.data.filter((m) => m.active).map((m) => m.normalizedCode)))
      .catch(() => {});
    boFetch<{ data: { name: string; active: boolean }[] }>("/pricing/catalog/brands", { centro })
      .then((r) => setMarcas(r.data.filter((m) => m.active).map((m) => m.name)))
      .catch(() => {});
  }, [centro]);

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF({ ...f, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value } as Form);

  /**
   * Convierte lo que ha entendido la IA en propuestas revisables. No toca el
   * formulario: abre la ventana de confirmación para que el operador decida.
   */
  const proponerExtraccion = (d: Record<string, any>, origen: string) => {
    const texto = (v: unknown) => (v == null ? "" : String(v));
    const mapa: [keyof Form, string, unknown][] = [
      ["expedientNumber", "Nº expediente", d.expedientNumber],
      ["externalReference", "Referencia externa", d.externalReference],
      ["clientName", "Cliente (texto libre)", d.clientName],
      ["serviceType", "Tipo de asistencia", d.serviceType],
      ["priority", "Prioridad", d.priority === "urgente" ? "urgente" : undefined],
      ["slaMinutes", "SLA (min llegada)", d.slaMinutes],
      ["customerName", "Nombre del cliente", d.customerName],
      ["customerPhone", "Teléfono del cliente", d.customerPhone],
      ["requesterName", "Solicitante", d.requesterName],
      ["requesterPhone", "Tel. solicitante", d.requesterPhone],
      ["requesterEmail", "Email", d.requesterEmail],
      ["address", "Dirección", d.address],
      ["lat", "Latitud", d.latitude],
      ["lng", "Longitud", d.longitude],
      ["road", "Carretera", d.road],
      ["km", "Km", d.km],
      ["direction", "Sentido", d.direction],
      ["placeRef", "Referencia del lugar", d.placeRef],
      ["vehicleType", "Tipo de vehículo", d.vehicleType],
      ["make", "Marca", d.make],
      ["model", "Modelo", d.model],
      ["plate", "Matrícula", d.plate],
      ["vin", "VIN", d.vin],
      ["fuel", "Combustible", d.fuel],
      ["weight", "Peso (t)", d.weight],
      ["cargo", "Carga", d.cargo],
      ["description", "Descripción de la incidencia", d.description],
      ["diagnosis", "Diagnóstico inicial", d.diagnosis],
    ];

    const propuestas: PropuestaIA[] = [];
    for (const [clave, label, valor] of mapa) {
      if (valor == null || texto(valor) === "") continue;
      propuestas.push({ key: clave, label, valor: texto(valor), actual: texto(f[clave]).trim() });
    }
    if (d.trailer === true && !f.trailer) propuestas.push({ key: "trailer", label: "Remolque", valor: "sí", actual: "" });
    if (d.dangerous === true && !f.dangerous) propuestas.push({ key: "dangerous", label: "Mercancía peligrosa", valor: "sí", actual: "" });

    const extras: ExtraIA[] = (Array.isArray(d.datosDetectados) ? d.datosDetectados : [])
      .filter((x: any) => x?.campo && x?.valor)
      .map((x: any) => ({ campo: String(x.campo), valor: String(x.valor) }));
    if (d.notes) extras.push({ campo: "Observaciones", valor: String(d.notes) });

    setRevision({ origen, propuestas, extras, resumen: d.resumen ?? null, confianza: d.confidence ?? null });
  };

  /** Aplica al formulario solo lo que el operador ha confirmado. */
  const aplicarConfirmado = (campos: Record<string, string>, extras: ExtraIA[]) => {
    const siguiente: Form = { ...f };
    for (const [clave, valor] of Object.entries(campos)) {
      if (clave === "trailer" || clave === "dangerous") (siguiente as any)[clave] = true;
      else (siguiente as any)[clave] = valor;
    }
    const lineas = extras
      .map((x) => `${x.campo}: ${x.valor}`)
      .filter((l) => !siguiente.notes.includes(l));
    if (lineas.length) siguiente.notes = [siguiente.notes, ...lineas].filter(Boolean).join("\n");
    setF(siguiente);
    const total = Object.keys(campos).length + lineas.length;
    setRevision(null);
    setIaMsg(total > 0 ? `Importados ${total} dato${total !== 1 ? "s" : ""}.` : "No se ha importado nada.");
  };

  const analizarConIA = async () => {
    if (!iaTexto.trim() && iaImagenes.length === 0) {
      setIaMsg("Pega la conversación o añade una captura.");
      return;
    }
    setIaBusy(true);
    setIaMsg(null);
    try {
      const r = await boFetch<{ data: Record<string, any> }>("/ai-extract", {
        method: "POST",
        body: { text: iaTexto.trim(), images: iaImagenes },
      });
      proponerExtraccion(r.data ?? {}, "Texto y capturas pegados");
    } catch (e: any) {
      setIaMsg(e.message);
    } finally {
      setIaBusy(false);
    }
  };

  const añadirImagenes = (files: FileList | null) => {
    if (!files) return;
    const restantes = 6 - iaImagenes.length;
    for (const file of Array.from(files).slice(0, Math.max(0, restantes))) {
      if (file.size > 6 * 1024 * 1024) { setIaMsg("Cada imagen debe ocupar menos de 6 MB."); continue; }
      const lector = new FileReader();
      lector.onload = () => setIaImagenes((prev) => [...prev, String(lector.result)]);
      lector.readAsDataURL(file);
    }
  };

  const buildBody = (draft: boolean) => ({
    draft,
    expedientNumber: f.expedientNumber || null,
    externalReference: f.externalReference || null,
    clientId: clientId ? Number(clientId) : null,
    billingClientId: billingClientId ? Number(billingClientId) : null,
    providerCompanyId: subcontrata.providerCompanyId,
    workshopCompanyId: subcontrata.workshopId,
    contactId: subcontrata.contactId,
    clientName: f.clientName || null,
    priority: f.priority,
    slaMinutes: f.slaMinutes ? Number(f.slaMinutes) : null,
    serviceType: f.serviceType,
    customer: { name: f.customerName, phone: f.customerPhone },
    requester: {
      name: f.requesterName || null, phone: f.requesterPhone || null, email: f.requesterEmail || null,
      language: f.requesterLanguage, notes: f.requesterNotes || null,
    },
    address: f.address,
    location: f.lat && f.lng ? { lat: Number(f.lat), lng: Number(f.lng) } : undefined,
    locationDetails: { road: f.road || null, km: f.km || null, direction: f.direction || null, placeRef: f.placeRef || null },
    vehicle: {
      type: f.vehicleType, make: f.make || null, model: f.model || null, plate: f.plate || null, vin: f.vin || null,
      fuel: f.electric ? "electric" : f.fuel || null, electric: f.electric,
      // Con matrícula de remolque, lleva remolque aunque no se marque la casilla.
      trailer: f.trailer || !!f.trailerPlate.trim(), trailerPlate: f.trailerPlate.trim() || null,
      weight: f.weight || null, cargo: f.cargo || null, dangerousGoods: f.dangerous,
    },
    description: [f.description, f.diagnosis ? `Diagnóstico inicial: ${f.diagnosis}` : "", f.notes ? `Obs.: ${f.notes}` : ""]
      .filter(Boolean).join("\n"),
    // Lo pactado de antemano: nace previsto y el taller solo lo confirma con
    // su foto de montaje. El precio no viaja: lo pone el tarifario al cerrar.
    concepts: conceptos.filter((c) => c.kind === "MATERIAL" ? !!c.conceptCode.trim() : !!c.size.trim()),
  });

  const crear = async (draft: boolean) => {
    if (!draft) {
      if (!f.customerName && !f.customerPhone) { setError("Indica nombre o teléfono del cliente."); return; }
      if (!f.address && !(f.lat && f.lng)) { setError("Indica dirección o coordenadas."); return; }
    }
    setBusy(true);
    setError(null);
    try {
      // El mismo centro cuyo catalogo se ha usado para elegir los neumaticos:
      // elegir de un catalogo y crear el aviso en otra central no puede pasar.
      const row = await boFetch<{ id: number }>("/assistances", { method: "POST", body: buildBody(draft), centro });
      // Las fotos y mensajes recibidos por WhatsApp pasan a la asistencia creada
      if (capturaId) {
        await boFetch(`/whatsapp-capture/${capturaId}/link`, {
          method: "POST", body: { assistanceId: row.id },
        }).catch(() => {/* la asistencia ya existe: no bloquear por esto */});
      }
      navigate(`/connect/asistencias/${row.id}`);
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="max-w-5xl">
      <PageTitle title="Nueva asistencia" subtitle="Crea una asistencia manualmente. Puedes guardarla como borrador si faltan datos." />
      {error && <ErrorBanner message={error} onClose={() => setError(null)} />}

      {/* Recepción directa de WhatsApp (mismo número que Mobilink Assist) */}
      <CapturaWhatsApp
        onSugerencias={(datos) => proponerExtraccion(datos, "Conversación de WhatsApp")}
        onSesion={setCapturaId}
      />

      {revision && (
        <ConfirmarImportacionIA
          origen={revision.origen}
          propuestas={revision.propuestas}
          extras={revision.extras}
          resumen={revision.resumen}
          confianza={revision.confianza}
          onCancelar={() => { setRevision(null); setIaMsg("Importación cancelada."); }}
          onConfirmar={aplicarConfirmado}
        />
      )}

      {/* Importación por IA: la misma que en Mobilink Assist */}
      <Card className="mb-4 border-violet-500/30 p-4">
        {!iaAbierto ? (
          <Button variant="ghost" onClick={() => setIaAbierto(true)}>
            ✨ Rellenar con IA (pegar WhatsApp o subir captura)
          </Button>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-violet-300">Extracción por IA</h2>
              <button onClick={() => setIaAbierto(false)} className="text-slate-500 hover:text-slate-300">✕</button>
            </div>
            <textarea
              value={iaTexto}
              onChange={(e) => setIaTexto(e.target.value)}
              rows={3}
              placeholder="Pega aquí la conversación de WhatsApp, un correo o los datos que te han pasado…"
              className="w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-[13px] text-slate-100 placeholder-slate-500 focus:border-violet-500 focus:outline-none"
            />
            {iaImagenes.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {iaImagenes.map((src, i) => (
                  <div key={i} className="relative">
                    <img src={src} alt="captura" className="h-16 w-16 rounded-lg border border-slate-600 object-cover" />
                    <button
                      onClick={() => setIaImagenes((prev) => prev.filter((_, j) => j !== i))}
                      className="absolute -right-1 -top-1 rounded-full bg-slate-900 px-1 text-[11px] text-red-400"
                      title="Quitar"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <label className="cursor-pointer rounded-lg border border-slate-600 px-3 py-2 text-[13px] text-slate-300 hover:bg-slate-700">
                Añadir captura o foto
                <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => añadirImagenes(e.target.files)} />
              </label>
              <Button onClick={analizarConIA} disabled={iaBusy}>
                {iaBusy ? "Analizando…" : "Analizar y rellenar"}
              </Button>
              {iaMsg && <span className="text-[12px] text-slate-400">{iaMsg}</span>}
            </div>
            <p className="text-[12px] text-slate-500">
              Lee también el texto de las fotos (datos del conductor, teléfonos, albaranes…). Al terminar
              se abre una ventana para revisar y confirmar qué datos se importan: nada se escribe solo.
            </p>
          </div>
        )}
      </Card>

      <div className="flex flex-col gap-4">
        <Section title="Expediente">
          <Field label="Nº expediente">
            <Input
              value={f.expedientNumber} onChange={set("expedientNumber")} className="w-40"
              placeholder={`Auto · AS-${new Date().getFullYear()}-…`}
              title="Si lo dejas vacío se genera un número correlativo automáticamente"
            />
          </Field>
          <Field label="Referencia externa"><Input value={f.externalReference} onChange={set("externalReference")} className="w-40" /></Field>
          <Field label="Cliente de cartera">
            <Select value={clientId} onChange={(e) => setClientId(e.target.value)}>
              <option value="">— Sin cliente —</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.name}{c.defaultSlaMinutes ? ` (SLA ${c.defaultSlaMinutes} min)` : ""}</option>)}
            </Select>
          </Field>
          {!clientId && (
            <Field label="Cliente (texto libre)"><Input value={f.clientName} onChange={set("clientName")} className="w-48" placeholder="Aseguradora / flota" /></Field>
          )}
          <Field label="Cliente de facturación">
            <Select value={billingClientId} onChange={(e) => setBillingClientId(e.target.value)}
              title="Solo si se factura a alguien distinto de quien solicita el servicio">
              <option value="">— El mismo que solicita —</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Tipo de asistencia">
            <Select value={f.serviceType} onChange={set("serviceType")}>
              {types.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}
              {types.length === 0 && <option value="other">Otros</option>}
            </Select>
          </Field>
          <Field label="Prioridad">
            <Select value={f.priority} onChange={set("priority")}>
              <option value="normal">Normal</option>
              <option value="urgente">Urgente</option>
            </Select>
          </Field>
          <Field label="SLA (min llegada)"><Input value={f.slaMinutes} onChange={set("slaMinutes")} className="w-28" placeholder="p. ej. 60" /></Field>
        </Section>

        <Section title="Cliente final y solicitante">
          <Field label="Nombre del cliente *"><Input value={f.customerName} onChange={set("customerName")} className="w-56" /></Field>
          <Field label="Teléfono del cliente *"><Input value={f.customerPhone} onChange={set("customerPhone")} className="w-40" /></Field>
          <Field label="Solicitante (si difiere)"><Input value={f.requesterName} onChange={set("requesterName")} className="w-48" /></Field>
          <Field label="Tel. solicitante"><Input value={f.requesterPhone} onChange={set("requesterPhone")} className="w-36" /></Field>
          <Field label="Email"><Input value={f.requesterEmail} onChange={set("requesterEmail")} className="w-56" /></Field>
          <Field label="Idioma">
            <Select value={f.requesterLanguage} onChange={set("requesterLanguage")}>
              <option value="es">Español</option><option value="ca">Català</option><option value="en">English</option><option value="fr">Français</option>
            </Select>
          </Field>
          <Field label="Observaciones" w="w-full"><Input value={f.requesterNotes} onChange={set("requesterNotes")} className="w-full" /></Field>
        </Section>

        <Section title="Ubicación">
          {/* Se escribe como venga —punto kilométrico, código postal, enlace de
              Maps— y rellena dirección y coordenadas de una vez. */}
          <BuscarUbicacion
            onEncontrado={({ lat, lng, etiqueta }) =>
              setF((prev) => ({
                ...prev,
                lat: String(lat),
                lng: String(lng),
                // La dirección escrita a mano manda: si ya hay algo, no se pisa
                address: prev.address.trim() ? prev.address : etiqueta,
              }))}
          />
          <Field label="Dirección *" w="w-full"><Input value={f.address} onChange={set("address")} className="w-full" placeholder="Dirección o punto de referencia" /></Field>
          <Field label="Latitud"><Input value={f.lat} onChange={set("lat")} className="w-32" placeholder="41.1189" /></Field>
          <Field label="Longitud"><Input value={f.lng} onChange={set("lng")} className="w-32" placeholder="1.2445" /></Field>
          <Field label="Carretera"><Input value={f.road} onChange={set("road")} className="w-28" placeholder="AP-7" /></Field>
          <Field label="Km"><Input value={f.km} onChange={set("km")} className="w-20" /></Field>
          <Field label="Sentido"><Input value={f.direction} onChange={set("direction")} className="w-36" placeholder="Barcelona" /></Field>
          <Field label="Referencia del lugar"><Input value={f.placeRef} onChange={set("placeRef")} className="w-48" placeholder="Área de servicio…" /></Field>
          {/* Afinar el punto a mano.
             *
             * El buscador sitúa la zona, pero muchas veces se queda en «zona
             * aproximada, no un punto»: un polígono entero, un código postal.
             * Mandar la grúa al centro de un polígono industrial es mandarla a
             * dar vueltas. Aquí se abre el mapa y se pone el pin donde está el
             * camión de verdad, igual que en la pantalla de asistencias. */}
          <button
            type="button"
            onClick={() => setAjustandoEnMapa(true)}
            className="self-end rounded-lg border border-slate-600 bg-slate-700 px-3 py-2 text-[13px] font-bold text-slate-100 hover:bg-slate-600"
          >
            📍 Ajustar en el mapa
          </button>
          {f.lat && f.lng && (
            <a
              href={`https://www.google.com/maps?q=${f.lat},${f.lng}`}
              target="_blank" rel="noreferrer"
              className="self-end rounded-lg border border-slate-600 px-3 py-2 text-[13px] text-cyan-300 hover:bg-slate-700"
            >
              Ver en Maps ↗
            </a>
          )}
        </Section>

        {ajustandoEnMapa && (
          <LocationPickerModal
            initialLat={f.lat ? Number(f.lat) : null}
            initialLng={f.lng ? Number(f.lng) : null}
            initialQuery={f.address}
            onClose={() => setAjustandoEnMapa(false)}
            // El buscador del panel de Assist va con otras cabeceras y aquí
            // daría 401. Se le pasa el de Connect Pro, que es el mismo que usa
            // el recuadro de arriba.
            onBuscar={async (consulta) => {
              const r = await boFetch<{
                punto: { lat: number; lng: number };
                etiqueta: string;
              }>(`/geo/search?q=${encodeURIComponent(consulta)}`);
              if (!r?.punto) return null;
              return { lat: r.punto.lat, lng: r.punto.lng, direccion: r.etiqueta };
            }}
            onPick={(lat, lng, direccion) =>
              setF((prev) => ({
                ...prev,
                lat: String(lat),
                lng: String(lng),
                // Igual que en el buscador: la dirección escrita a mano manda.
                address: prev.address.trim() ? prev.address : (direccion ?? prev.address),
              }))
            }
          />
        )}

        <Section title="Vehículo o activo">
          <Field label="Tipo">
            <Select value={f.vehicleType} onChange={set("vehicleType")}>
              {vehicleTypes.length === 0 && <option value="car">Turismo</option>}
              {vehicleTypes.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}
            </Select>
          </Field>
          <Field label="Marca"><Input value={f.make} onChange={set("make")} className="w-32" /></Field>
          <Field label="Modelo"><Input value={f.model} onChange={set("model")} className="w-32" /></Field>
          <Field label="Matrícula"><Input value={f.plate} onChange={set("plate")} className="w-32" /></Field>
          {/* Opcional. Pasa al taller como matrícula del remolque, y con ella
              el vínculo con TyreControl también busca el remolque. */}
          <Field label="Matrícula remolque"><Input value={f.trailerPlate} onChange={set("trailerPlate")} className="w-32" placeholder="opcional" /></Field>
          <Field label="VIN"><Input value={f.vin} onChange={set("vin")} className="w-48" /></Field>
          <Field label="Combustible"><Input value={f.fuel} onChange={set("fuel")} className="w-28" disabled={f.electric} placeholder={f.electric ? "eléctrico" : "diésel…"} /></Field>
          <Field label="Peso (t)"><Input value={f.weight} onChange={set("weight")} className="w-24" /></Field>
          <Field label="Carga"><Input value={f.cargo} onChange={set("cargo")} className="w-40" /></Field>
          <div className="flex items-end gap-4 pb-1">
            <label className="flex items-center gap-1.5 text-[13px] text-slate-300"><input type="checkbox" checked={f.electric} onChange={set("electric")} /> Eléctrico</label>
            <label className="flex items-center gap-1.5 text-[13px] text-slate-300"><input type="checkbox" checked={f.trailer} onChange={set("trailer")} /> Remolque</label>
            <label className="flex items-center gap-1.5 text-[13px] text-slate-300"><input type="checkbox" checked={f.dangerous} onChange={set("dangerous")} /> Mercancía peligrosa</label>
          </div>
        </Section>

        <ConceptosPrevistos
          conceptos={conceptos}
          onChange={setConceptos}
          medidas={medidas}
          marcas={marcas}
          esCambioDeNeumatico={/neum|tyre|rueda/i.test(
            types.find((t) => t.code === f.serviceType)?.name ?? f.serviceType)}
        />

        <Section title="Subcontratación">
          <p className="mb-2 text-[12px] text-slate-500">
            Opcional al dar de alta. Si ya se sabe a quién se le encarga, se elige
            aquí y la asistencia queda enganchada a la ficha del taller en vez de
            a un nombre escrito a mano.
          </p>
          <SelectorProveedorTaller valor={subcontrata} onChange={(sel) => setSubcontrata(sel)} />
        </Section>

        <Section title="Incidencia">
          <Field label="Descripción *" w="w-full">
            <textarea
              value={f.description} onChange={set("description")} rows={3}
              className="w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-[13px] text-slate-100 placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
              placeholder="Qué ha ocurrido y qué servicio se solicita"
            />
          </Field>
          <Field label="Diagnóstico inicial" w="w-full"><Input value={f.diagnosis} onChange={set("diagnosis")} className="w-full" /></Field>
          <Field label="Observaciones internas" w="w-full"><Input value={f.notes} onChange={set("notes")} className="w-full" /></Field>
        </Section>

        <div className="flex gap-2 pb-8">
          <Button onClick={() => crear(false)} disabled={busy}>Crear asistencia</Button>
          <Button variant="ghost" onClick={() => crear(true)} disabled={busy}>Guardar borrador</Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Lo que se sabe de antemano que se va a montar.
 *
 * Es el momento en que Central lo sabe: si el servicio es un cambio pactado,
 * el neumático se decide aquí y no cuando llega la factura. Nace como
 * PREVISTO; el taller solo tiene que confirmarlo con la foto de montaje, y al
 * cerrar entra solo en la tarifa. Lo previsto que nadie confirme no se cobra:
 * sale como aviso y manda la tarifa a revisión.
 *
 * Aquí no se pone precio. Lo pone el tarifario publicado al cerrar el
 * servicio, con la configuración congelada en la orden de salida.
 */
type Concepto = {
  kind: "TIRE" | "MATERIAL";
  size: string; brand: string; position: string;
  conceptCode: string; quantity: number;
};

const CONCEPTO_NUEVO: Concepto = {
  kind: "TIRE", size: "", brand: "", position: "ANY", conceptCode: "", quantity: 1,
};

function ConceptosPrevistos({ conceptos, onChange, esCambioDeNeumatico, medidas, marcas }: {
  conceptos: Concepto[];
  onChange: (c: Concepto[]) => void;
  esCambioDeNeumatico: boolean;
  medidas: string[];
  marcas: string[];
}) {
  const editar = (i: number, campo: keyof Concepto, valor: string | number) =>
    onChange(conceptos.map((c, j) => (j === i ? { ...c, [campo]: valor } : c)));

  return (
    <Section title="Neumáticos y materiales previstos">
      <div className="w-full">
        <p className="mb-3 text-[13px] text-slate-400">
          Si ya se sabe qué se va a montar, ponlo aquí: el taller solo tendrá que
          confirmarlo con la foto de montaje y entrará solo en la factura.{" "}
          <span className="text-slate-500">
            El precio no se indica: lo pone el tarifario al cerrar el servicio.
          </span>
        </p>

        {esCambioDeNeumatico && conceptos.length === 0 && (
          <div className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-[13px] text-amber-300">
            Este servicio es un cambio de neumático y no has indicado cuál. Si ya se
            sabe, añádelo: se ahorra la llamada de después y el ajuste a mano.
          </div>
        )}

        {conceptos.map((c, i) => (
          <div key={i} className="mb-2 flex flex-wrap items-end gap-2 rounded-lg border border-slate-700 bg-slate-900/40 px-3 py-2">
            <Field label="Tipo">
              <Select value={c.kind} onChange={(e) => editar(i, "kind", e.target.value)}>
                <option value="TIRE">Neumático</option>
                <option value="MATERIAL">Material</option>
              </Select>
            </Field>
            {c.kind === "TIRE" ? (
              <>
                <Field label="Medida">
                  <DelCatalogo valor={c.size} opciones={medidas} ancho="w-40"
                               vacio="— Elegir medida —" libre="315/80R22.5"
                               onChange={(v) => editar(i, "size", v)} />
                </Field>
                <Field label="Marca">
                  <DelCatalogo valor={c.brand} opciones={marcas} ancho="w-36"
                               vacio="— Elegir marca —" libre="Hankook"
                               onChange={(v) => editar(i, "brand", v)} />
                </Field>
                <Field label="Posición">
                  <Select value={c.position} onChange={(e) => editar(i, "position", e.target.value)}>
                    <option value="ANY">Cualquiera</option>
                    <option value="STEER">Dirección</option>
                    <option value="DRIVE">Tracción</option>
                    <option value="TRAILER">Remolque</option>
                  </Select>
                </Field>
              </>
            ) : (
              <Field label="Código del material">
                <Input value={c.conceptCode} className="w-48" placeholder="REPARACION"
                       onChange={(e) => editar(i, "conceptCode", e.target.value)} />
              </Field>
            )}
            <Field label="Cantidad">
              <Input value={String(c.quantity)} className="w-20"
                     onChange={(e) => editar(i, "quantity", Number(e.target.value) || 1)} />
            </Field>
            <button type="button"
                    className="pb-2 text-[12px] text-rose-300 hover:underline"
                    onClick={() => onChange(conceptos.filter((_, j) => j !== i))}>
              quitar
            </button>
          </div>
        ))}

        <Button variant="ghost" onClick={() => onChange([...conceptos, { ...CONCEPTO_NUEVO }])}>
          Añadir neumático o material
        </Button>
      </div>
    </Section>
  );
}

/**
 * Un valor del catálogo de la central: medida o marca.
 *
 * Es un desplegable y no un campo de texto a propósito. La medida y la marca
 * son las dos claves con las que el tarifario busca el precio del neumático,
 * y "315/80 R22,5" escrito a mano no casa con "315/80R22.5" del catálogo: la
 * línea se quedaría sin precio y mandaría la tarifa a revisión manual. Con el
 * desplegable solo se puede elegir algo que el motor sabe tarificar.
 *
 * Dos salvedades:
 *
 *  · Si el catálogo aún no ha llegado —o el superadministrador todavía no ha
 *    elegido central— se cae a campo de texto en vez de dejar un desplegable
 *    vacío que impediría dar de alta la asistencia. Dar el aviso nunca puede
 *    bloquearse por la tarifa.
 *  · Un valor que ya venga puesto y no esté en el catálogo (lo típico, algo
 *    que ha rellenado la IA) se añade como opción en vez de desaparecer sin
 *    decir nada.
 */
function DelCatalogo({ valor, opciones, onChange, ancho, vacio, libre }: {
  valor: string;
  opciones: string[];
  onChange: (v: string) => void;
  ancho: string;
  vacio: string;
  libre: string;
}) {
  if (opciones.length === 0) {
    return <Input value={valor} className={ancho} placeholder={libre}
                  onChange={(e) => onChange(e.target.value)} />;
  }
  const lista = valor && !opciones.includes(valor) ? [valor, ...opciones] : opciones;
  return (
    <Select value={valor} className={ancho} onChange={(e) => onChange(e.target.value)}>
      <option value="">{vacio}</option>
      {lista.map((o) => <option key={o} value={o}>{o}</option>)}
    </Select>
  );
}
