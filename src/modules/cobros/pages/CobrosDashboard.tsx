import { useState, useEffect, useCallback } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { sessionHeaders } from "../../sessionHeaders";
import {
  PLANTILLAS,
  aCentimos,
  errorDeImportes,
  euros,
  plantillaPorId,
  type IdPlantilla,
} from "../plantillas/plantillas";

type Payment = {
  id: number;
  reference: string;
  customer_name: string;
  customer_phone: string;
  amount_cents: number;
  status: string;
  payment_url: string;
  paid_at_ms: number | null;
  created_at_ms: number;
  description: string;
  template_id: string | null;
  total_amount_cents: number | null;
  job_id: number | null;
};

type PaymentStatus = {
  id: number;
  plate?: string;
  depositStatus?: string;
  depositAmount?: number;
  depositPaidAtMs?: number | null;
  stripeSessionId?: string | null;
  stripePaymentIntentId?: string | null;
};

export default function CobrosDashboard() {
  const navigate = useNavigate();
  /*
    De dónde se ha entrado. Mobilink Cash manda `?desde=caja` para que el botón
    de volver lleve a la jornada y no a Operativo. Se mira el parámetro en vez
    de adivinarlo por el historial: con `history.back()`, quien llega aquí
    desde un enlace o recargando la página se queda sin salida.
  */
  const [params] = useSearchParams();
  const desdeCaja = params.get("desde") === "caja";


  // Form
  /** Asistencia a la que se imputa la señal. Opcional: la mayoría de cobros no la tienen. */
  const [asistencia, setAsistencia] = useState("");
  /** Referencia que se consulta en "estado del pago". Se rellena sola al crear un cobro. */
  const [refConsulta, setRefConsulta] = useState("");
  /** La que ha repartido el servidor en el último cobro creado. */
  const [referenciaCreada, setReferenciaCreada] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [amountEuros, setAmountEuros] = useState("50");
  const [totalEuros, setTotalEuros] = useState("");
  const [description, setDescription] = useState("");
  const [templateId, setTemplateId] = useState<IdPlantilla>("libre");
  const [showPreview, setShowPreview] = useState(false);

  const plantilla = plantillaPorId(templateId);
  const senalCentimos = aCentimos(amountEuros);
  const totalCentimos = plantilla.pideTotal ? aCentimos(totalEuros) : 0;
  const errorImportes = errorDeImportes(plantilla, senalCentimos, totalCentimos);

  /**
   * Al cambiar de plantilla se propone su concepto, pero solo si el que hay
   * escrito es el de la plantilla anterior: lo que haya escrito una persona no
   * se pisa por cambiar de selector.
   */
  function elegirPlantilla(id: IdPlantilla) {
    const anterior = plantillaPorId(templateId);
    const nueva = plantillaPorId(id);
    setTemplateId(id);
    if (!description.trim() || description.trim() === anterior.conceptoPorDefecto) {
      setDescription(nueva.conceptoPorDefecto);
    }
  }

  // State
  const [paymentUrl, setPaymentUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [statusLoading, setStatusLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus | null>(null);

  // History
  const [history, setHistory] = useState<Payment[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [cancellingId, setCancellingId] = useState<number | null>(null);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await fetch("/api/payments/recent", { headers: await sessionHeaders() });
      const data = await res.json();
      if (data.success) setHistory(data.payments);
    } catch {}
    finally { setHistoryLoading(false); }
  }, []);

  useEffect(() => { loadHistory(); }, [loadHistory]);

  async function createPaymentLink() {
    /*
     * Se valida aquí además de en el servidor porque la plantilla puede acabar
     * diciéndole al cliente "Importe restante: -50 €", y eso el servidor no lo
     * sabe: para él solo es un cobro con un importe válido.
     */
    if (errorImportes) {
      setMessage(errorImportes);
      return;
    }

    setLoading(true);
    setMessage("");
    setPaymentUrl("");
    try {
      const response = await fetch("/api/payments/create-deposit", {
        method: "POST",
        headers: await sessionHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          /*
           * La referencia la reparte el servidor: es el único que puede
           * garantizar que no se repita entre dos personas creando cobros a la
           * vez. La asistencia, si la hay, viaja aparte.
           */
          autoReference: true,
          reference: "",
          jobId: asistencia.trim() ? Number(asistencia) : null,
          customerName,
          customerPhone,
          amountEuros: senalCentimos / 100,
          description,
          templateId: plantilla.id,
          totalAmountCents: totalCentimos,
          /*
           * Las condiciones viajan ya rellenas: lo que el cliente acepta al
           * pagar es este texto, con estos importes, y tiene que quedar
           * guardado tal cual aunque mañana se reescriba la plantilla.
           */
          terms: condicionesActuales(),
        }),
      });
      const data = await response.json();
      if (!data.success) throw new Error(data.message || "No se pudo crear el enlace");
      setPaymentUrl(data.url);
      setReferenciaCreada(String(data.reference ?? ""));
      setRefConsulta(String(data.reference ?? ""));
      setMessage(`Enlace de pago creado. Referencia ${data.reference}.`);
      loadHistory();
    } catch (error: any) {
      setMessage(error.message || "Error creando pago");
    } finally {
      setLoading(false);
    }
  }

  async function checkPaymentStatus() {
    setStatusLoading(true);
    setMessage("");
    try {
      const response = await fetch(`/api/payments/status/${encodeURIComponent(refConsulta.trim())}`, { headers: await sessionHeaders() });
      const data = await response.json();
      if (!data.success) throw new Error(data.message || "No se pudo consultar el estado");
      setPaymentStatus({
        id: data.payment.id,
        plate: data.payment.reference,
        depositStatus: data.payment.status,
        depositAmount: data.payment.amount_cents,
        depositPaidAtMs: data.payment.paid_at_ms,
        stripeSessionId: data.payment.stripe_session_id,
        stripePaymentIntentId: data.payment.stripe_payment_intent_id,
      });
      setMessage("Estado actualizado.");
    } catch (error: any) {
      setMessage(error.message || "Error consultando estado");
    } finally {
      setStatusLoading(false);
    }
  }

  async function cancelPayment(id: number) {
    if (!confirm("¿Cancelar este cobro? Se eliminará y el enlace dejará de funcionar.")) return;
    setCancellingId(id);
    try {
      const res = await fetch(`/api/payments/${id}`, { method: "DELETE", headers: await sessionHeaders() });
      const data = await res.json();
      if (!data.success) throw new Error(data.message);
      setMessage("Cobro cancelado correctamente.");
      loadHistory();
    } catch (error: any) {
      setMessage(error.message || "Error cancelando cobro");
    } finally {
      setCancellingId(null);
    }
  }

  async function copyPaymentLink() {
    if (!paymentUrl) return;
    await navigator.clipboard.writeText(paymentUrl);
    setMessage("Enlace copiado al portapapeles.");
  }

  /** Los datos del formulario tal y como los espera la plantilla. */
  function datosPlantilla(url: string) {
    return {
      cliente: customerName,
      senalCentimos,
      totalCentimos,
      concepto: description,
      enlace: url,
    };
  }

  function condicionesActuales() {
    return plantilla.condiciones(datosPlantilla(""));
  }

  function buildWhatsAppText(url: string) {
    return plantilla.mensaje(datosPlantilla(url));
  }

  async function copyWhatsAppMessage() {
    if (!paymentUrl) return;
    await navigator.clipboard.writeText(buildWhatsAppText(paymentUrl));
    setMessage("Mensaje WhatsApp copiado al portapapeles.");
  }

  const isPaid = paymentStatus?.depositStatus === "paid";

  return (
    <div className="min-h-screen bg-slate-950 text-white p-6">
      <div className="max-w-3xl mx-auto space-y-8">

        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-3xl font-black">Cobros</h1>
            <p className="text-slate-400 mt-1">Crear enlaces de paga y señal con Stripe.</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => navigate("/inicio")}
              title="Volver al menú principal"
              className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-2 text-sm font-bold text-slate-300 hover:bg-slate-700"
            >
              🏠 Inicio
            </button>
            {desdeCaja ? (
              <button
                onClick={() => navigate("/cash/jornada")}
                className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-2 text-sm font-bold text-slate-300 hover:bg-slate-700"
              >
                ← Volver a la caja
              </button>
            ) : (
              <button
                onClick={() => navigate("/taller")}
                className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-2 text-sm font-bold text-slate-300 hover:bg-slate-700"
              >
                ← Volver a Operativo
              </button>
            )}
          </div>
        </div>

        {/* Formulario */}
        <div className="bg-slate-900 border border-slate-700 rounded-2xl p-6 space-y-5">
          <h2 className="text-lg font-bold text-slate-200">Nuevo enlace de pago</h2>

          <div>
            <label className="block text-sm font-bold mb-2">Plantilla</label>
            <div className="grid gap-2 sm:grid-cols-2">
              {PLANTILLAS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => elegirPlantilla(p.id)}
                  className={`rounded-xl border px-4 py-3 text-left ${
                    p.id === templateId
                      ? "border-emerald-500 bg-emerald-950/50"
                      : "border-slate-600 bg-slate-800 hover:bg-slate-700"
                  }`}
                >
                  <div className="font-bold text-white">{p.nombre}</div>
                  <div className="text-xs text-slate-400 mt-0.5">{p.descripcion}</div>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-sm font-bold mb-2">Referencia cobro</label>
            <div className="w-full rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-3 text-slate-400">
              {referenciaCreada
                ? `Último cobro creado: nº ${referenciaCreada}`
                : "Se asigna sola al crear el cobro."}
            </div>
          </div>

          <div>
            <label className="block text-sm font-bold mb-2">
              Nº de asistencia <span className="font-normal text-slate-400">(opcional)</span>
            </label>
            <input
              type="number"
              min="1"
              value={asistencia}
              onChange={(e) => setAsistencia(e.target.value)}
              placeholder="Solo si el cobro es la señal de una asistencia"
              className="w-full rounded-xl bg-slate-800 border border-slate-600 px-4 py-3 text-white outline-none"
            />
          </div>

          <div>
            <label className="block text-sm font-bold mb-2">Cliente</label>
            <input
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Nombre cliente"
              className="w-full rounded-xl bg-slate-800 border border-slate-600 px-4 py-3 text-white outline-none"
            />
          </div>

          <div>
            <label className="block text-sm font-bold mb-2">Teléfono cliente</label>
            <input
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="Ejemplo: 34600111222"
              className="w-full rounded-xl bg-slate-800 border border-slate-600 px-4 py-3 text-white outline-none"
            />
          </div>

          <div>
            <label className="block text-sm font-bold mb-2">Descripción / Concepto</label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Ej: Paga y señal reparación motor"
              className="w-full rounded-xl bg-slate-800 border border-slate-600 px-4 py-3 text-white outline-none"
            />
          </div>

          <div>
            <label className="block text-sm font-bold mb-2">Importe €</label>
            <input
              type="number"
              min="1"
              value={amountEuros}
              onChange={(e) => setAmountEuros(e.target.value)}
              placeholder="50"
              className="w-full rounded-xl bg-slate-800 border border-slate-600 px-4 py-3 text-white outline-none"
            />
          </div>

          {plantilla.pideTotal && (
            <div>
              <label className="block text-sm font-bold mb-2">
                Importe total del presupuesto €
              </label>
              <input
                type="number"
                min="1"
                step="0.01"
                value={totalEuros}
                onChange={(e) => setTotalEuros(e.target.value)}
                placeholder="Ejemplo: 250"
                className="w-full rounded-xl bg-slate-800 border border-slate-600 px-4 py-3 text-white outline-none"
              />
              <div className="mt-2 text-sm text-slate-400">
                Importe restante tras la paga y señal:{" "}
                <span className="font-bold text-white">
                  {totalCentimos >= senalCentimos
                    ? euros(totalCentimos - senalCentimos)
                    : "—"}
                </span>
              </div>
            </div>
          )}

          {/*
            Vista previa del mensaje. En la plantilla con condiciones no es un
            adorno: lo que se manda tiene consecuencias (una señal no
            reembolsable), así que se puede leer entero ANTES de crear nada en
            Stripe, no solo después de que exista el enlace.
          */}
          <div className="rounded-xl border border-slate-700 bg-slate-800/60">
            <button
              type="button"
              onClick={() => setShowPreview((v) => !v)}
              className="w-full px-4 py-3 text-left text-sm font-bold text-slate-300"
            >
              {showPreview ? "▾" : "▸"} Vista previa del mensaje
            </button>
            {showPreview && (
              <pre className="px-4 pb-4 text-sm text-slate-200 whitespace-pre-wrap break-words font-sans">
                {buildWhatsAppText(paymentUrl || "[aquí irá el enlace de pago]")}
              </pre>
            )}
          </div>

          {errorImportes && (
            <div className="rounded-xl border border-amber-600 bg-amber-950/40 px-4 py-3 text-sm text-amber-200">
              {errorImportes}
            </div>
          )}

          <button
            onClick={createPaymentLink}
            disabled={loading || !!errorImportes}
            className="w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-600 text-black font-black py-3"
          >
            {loading ? "Creando..." : "Crear enlace de pago"}
          </button>

          {paymentUrl && (
            <div className="bg-slate-800 border border-emerald-500 rounded-xl p-4 space-y-3">
              <div className="text-sm text-slate-300">Enlace generado:</div>
              <a
                href={paymentUrl}
                target="_blank"
                rel="noreferrer"
                className="block break-all text-emerald-300 underline"
              >
                {paymentUrl}
              </a>
              <div className="flex flex-col sm:flex-row gap-3">
                <button
                  onClick={copyPaymentLink}
                  className="rounded-xl bg-white text-black font-bold px-4 py-2"
                >
                  Copiar enlace
                </button>
                <button
                  onClick={copyWhatsAppMessage}
                  className="rounded-xl bg-green-500 text-black font-bold px-4 py-2"
                >
                  Copiar mensaje WhatsApp
                </button>
                <a
                  href={`https://wa.me/${customerPhone.replace(/\D/g, "")}?text=${encodeURIComponent(buildWhatsAppText(paymentUrl))}`}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-xl bg-emerald-700 text-white font-bold px-4 py-2 text-center"
                >
                  Abrir WhatsApp
                </a>
              </div>
            </div>
          )}

          <div className="bg-slate-800 rounded-xl p-4">
            <div className="text-sm text-slate-400">Estado del pago</div>

            {/*
              La consulta tiene su propio campo: la referencia ya no se teclea
              al crear, pero sí hay que poder mirar un cobro de ayer.
            */}
            <div className="mt-2 flex flex-col sm:flex-row gap-2">
              <input
                value={refConsulta}
                onChange={(e) => setRefConsulta(e.target.value)}
                placeholder="Nº de cobro"
                className="flex-1 rounded-xl bg-slate-900 border border-slate-600 px-4 py-2 text-white outline-none"
              />
              <button
                onClick={checkPaymentStatus}
                disabled={statusLoading || !refConsulta.trim()}
                className="rounded-xl bg-blue-500 hover:bg-blue-400 disabled:bg-slate-600 text-white font-bold px-4 py-2"
              >
                {statusLoading ? "Consultando..." : "Consultar"}
              </button>
            </div>

            <div className="text-xl font-black mt-1">
              {!paymentStatus && "Sin consultar"}
              {paymentStatus && isPaid && "✅ Pagado"}
              {paymentStatus && !isPaid && "⏳ Pendiente"}
            </div>
            {paymentStatus && (
              <div className="mt-3 text-sm text-slate-300 space-y-1">
                {/* Antes ponía "Asistencia" y "Matrícula" aquí: es el cobro y su referencia. */}
                <div>Cobro nº {paymentStatus.plate || paymentStatus.id}</div>
                <div>Importe: {euros(Number(paymentStatus.depositAmount || 0))}</div>
                <div>
                  Fecha pago:{" "}
                  {paymentStatus.depositPaidAtMs
                    ? new Date(paymentStatus.depositPaidAtMs).toLocaleString()
                    : "Pendiente"}
                </div>
              </div>
            )}
          </div>

          {message && <div className="text-sm text-amber-300">{message}</div>}
        </div>

        {/* Historial */}
        <div className="bg-slate-900 border border-slate-700 rounded-2xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-bold text-slate-200">Historial de cobros</h2>
            <button
              onClick={loadHistory}
              disabled={historyLoading}
              className="text-sm text-slate-400 hover:text-white"
            >
              {historyLoading ? "Cargando..." : "↺ Actualizar"}
            </button>
          </div>

          {history.length === 0 && !historyLoading && (
            <p className="text-slate-500 text-sm">No hay cobros registrados.</p>
          )}

          <div className="space-y-3">
            {history.map((p) => {
              const paid = p.status === "paid";
              // No se llama `euros`: eso es el formateador de la plantilla.
              const importe = euros(Number(p.amount_cents));
              const createdAt = new Date(Number(p.created_at_ms)).toLocaleString("es-ES", {
                day: "2-digit", month: "2-digit", year: "2-digit",
                hour: "2-digit", minute: "2-digit",
              });
              const paidAt = p.paid_at_ms
                ? new Date(Number(p.paid_at_ms)).toLocaleString("es-ES", {
                    day: "2-digit", month: "2-digit", year: "2-digit",
                    hour: "2-digit", minute: "2-digit",
                  })
                : null;

              return (
                <div
                  key={p.id}
                  className={`rounded-xl border p-4 flex flex-col sm:flex-row sm:items-center gap-3 ${
                    paid
                      ? "border-emerald-700 bg-emerald-950/30"
                      : "border-slate-700 bg-slate-800"
                  }`}
                >
                  {/* Status pill */}
                  <div className="flex-shrink-0">
                    <span
                      className={`inline-block text-xs font-bold px-2 py-1 rounded-full ${
                        paid
                          ? "bg-emerald-500/20 text-emerald-300"
                          : p.status === "failed"
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-orange-500/20 text-orange-300"
                      }`}
                    >
                      {/* «processing»: pago asíncrono (SEPA…) iniciado, a la espera de que Stripe lo confirme. */}
                      {paid ? "✅ Pagado" : p.status === "failed" ? "❌ Fallido" : p.status === "processing" ? "⏳ Cobrándose" : "⏳ Pendiente"}
                    </span>
                  </div>

                  {/* Info */}
                  <div className="flex-1 min-w-0">
                    <div className="font-bold text-white">
                      {p.customer_name || "Sin nombre"}{" "}
                      <span className="text-slate-400 font-normal text-sm">
                        · nº {p.reference}
                        {p.job_id ? ` · asistencia ${p.job_id}` : ""}
                      </span>
                    </div>
                    {p.description && (
                      <div className="text-sm text-slate-300 mt-0.5">{p.description}</div>
                    )}
                    {p.template_id && p.template_id !== "libre" && (
                      <div className="text-xs text-slate-400 mt-1">
                        {plantillaPorId(p.template_id).nombre}
                        {p.total_amount_cents
                          ? ` · presupuesto ${euros(Number(p.total_amount_cents))}`
                          : ""}
                      </div>
                    )}
                    <div className="text-xs text-slate-500 mt-1">
                      {p.customer_phone && <span>{p.customer_phone} · </span>}
                      Creado: {createdAt}
                      {paidAt && <span> · Pagado: {paidAt}</span>}
                    </div>
                  </div>

                  {/* Amount */}
                  <div className={`text-lg font-black flex-shrink-0 ${paid ? "text-emerald-400" : "text-white"}`}>
                    {importe}
                  </div>

                  {/* Actions */}
                  <div className="flex gap-2 flex-shrink-0">
                    {p.payment_url && (
                      <a
                        href={p.payment_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs rounded-lg bg-slate-700 hover:bg-slate-600 text-white px-3 py-1.5 font-bold"
                      >
                        Ver enlace
                      </a>
                    )}
                    {!paid && (
                      <button
                        onClick={() => cancelPayment(p.id)}
                        disabled={cancellingId === p.id}
                        className="text-xs rounded-lg bg-red-900/60 hover:bg-red-800 text-red-300 px-3 py-1.5 font-bold disabled:opacity-50"
                      >
                        {cancellingId === p.id ? "..." : "Cancelar"}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

      </div>
    </div>
  );
}
