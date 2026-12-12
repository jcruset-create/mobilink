import dotenv from "dotenv";
dotenv.config();
import express from "express";
import cors from "cors";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import multer from "multer";
import PDFDocument from "pdfkit";
import { adelgazarTrack, dibujarMovimientos, lugarConocido, movimientosDeViajes, type LugarConocido } from "./webfleet/movimientos.ts";
import sharp from "sharp";
import nodemailer from "nodemailer";
import { fileURLToPath } from "url";
import db, { initDb } from "./db.ts";
import type { PoolClient } from "pg";
import { supabase, supabaseAnonAuth, SUPABASE_STORAGE_BUCKET, SUPABASE_ROADSIDE_BUCKET, SUPABASE_DOCS_BUCKET } from "./supabase.ts";
import { hayCore, NOMBRE_CORE_SQL } from "./core/hayCore.ts";
import { nombreValeParaEntrar } from "./core/nombreDeAcceso.ts";
import { createBajaEmpleadoRouter } from "./core/bajaEmpleado.ts";
import { createImportarNominasRouter } from "./core/importarNominas.ts";
import { createNominasEmpleadoRouter } from "./core/nominasEmpleado.ts";
import { almacenSupabase, createFotoEmpleadoRouter, ErrorFoto, ponerFoto } from "./core/fotoEmpleado.ts";
import {
  createTelefonoEmpresaRouter,
  telefonoDeTecnico,
  telefonoDeTecnicoParaCliente,
} from "./core/telefonoEmpresa.ts";
import { fallaAlFirmar, firmarEnFilas, firmarUrls } from "./core/fotosFirmadas.ts";
import { tallerAlCrear } from "./assist/tallerAlCrear.ts";
import { initTallerAutomatico } from "./assist/tallerAutomatico.ts";
import { descargarMedioTwilio, rescatarMedioDeTwilio } from "./core/medioTwilio.ts";
import { elegirPosicion, horaWebfleet, type PosicionElegida } from "./core/posicionDoble.ts";
import { crearCacheEta, ESTADOS_ETA_ESTIMADA, type EtaEstimada } from "./core/etaEstimada.ts";
import { sqlActualizarOtf, sqlContactoDeBase, sqlEstadoTrabajo } from "./otf/actualizar.ts";
import {
  codigoMaterial,
  emailValido,
  ErrorMaterial,
  limpiarChecklist,
  tiemposTrabajo,
  horaEs,
  duracionCorta,
  ETIQUETA_FOTO,
  limpiarMaterial,
  resultadoChecklist,
  telefonoValido,
  textoMaterial,
} from "./otf/mejoras.ts";
import {
  codigosCambio, detalleNeumaticos, ErrorNeumaticos, limpiarNeumaticos, resumenPosiciones, textoNeumaticos, type NeumaticosTrabajo,
} from "./otf/neumaticosTc.ts";
import { catalogoTc, montarTrabajoEnTc, planoTc, vehiculoParaOtf } from "./otf/neumaticosTcServicio.ts";
import { alcanceDePanel, clienteDeOtf, resolverEnContexto } from "./tyrecontrol/contextoVehiculo.ts";
import { sinDatosTyreControl } from "./tyrecontrol/publico.ts";
import { sustitucionPorFoto } from "./otf/matriculaFoto.ts";
import { decodificarPolyline, reducirPuntos, type Punto } from "./rutaMapa.ts";
import { enlaceCaducado, fasesParaInforme, hitosDeOtf, textoCorreoSalida, ventanaDeOtf } from "./otf/seguimiento.ts";
import {
  borrarPosicionTablet,
  guardarPosicionTablet,
  listarTabletsEnMapa,
  rastroTablet,
  ultimaPosicionTablet,
} from "./tablets/posicionTablet.ts";
import { analizarRecorrido, unirPuntos, type PuntoRecorrido } from "./tablets/recorrido.ts";
import {
  enviarDesdeOficina,
  ErrorMensaje,
  listarDeAsistencia,
  listarDeOtf,
  marcarLeido,
  pendientesDeOperario,
  responderDesdeTablet,
  RESPUESTAS_RAPIDAS,
  TEXTOS_RAPIDOS_OFICINA,
} from "./mensajes/mensajesAsistencia.ts";
import { guardarCodigoErp, SISTEMAS_NO_ERP } from "./clientes/codigoErp.ts";
import { OTF_EN_ESPERA_SQL } from "./otf/espera.ts";
import {
  autorizacionParaTaller,
  puedeMarcarSinSeguimiento,
  puedeQuitarSinSeguimiento,
} from "./subcontratacion/marcaSeguimiento.ts";
import { startWebfleetSync, syncWebfleetOnce, startMantenimientoAvisos } from "./webfleetSync.ts";
import { getMailTransport } from "./mail.ts";
import { startCheckpointMail, revisarBuzonCheckpoint } from "./checkpointMail.ts";
import { createCatalogoIARouter } from "./tyrecontrol/catalogoIA/router.ts";
import {
  fetchSeguro,
  ErrorRedSegura,
  HOSTS_TWILIO,
  HOSTS_MAPAS,
  hostsSupabase,
} from "./core/red.ts";
import { extraerEnlaceMapa } from "./core/enlaceMapa.ts";
import {
  POLITICA_SEGUNDO_FACTOR,
  clave as claveLimite,
  comprobarIntento,
  registrarExitoIntento,
  registrarFallo,
  registrarFalloIntento,
} from "./core/rateLimit.ts";
import { conectarPersistenciaLimites } from "./core/rateLimitStore.ts";
import { toFile } from "openai";
import { findUserByPassword } from "./modules/users";
import twilio from "twilio";
import { stripeOCortar } from "./core/stripeCliente.ts";
import { procesarWebhookAssist } from "./core/stripeWebhookAssist.ts";
import { initIntegrationHub, mountIntegrationHub, startIntegrationWorker } from "./integration-hub/index.ts";
import { initCash, mountCash, startCashErpWorker, startCashEventWorker } from "./cash/index.ts";
import { initTacografos, mountTacografos } from "./tacografos/index.ts";
import {
  initTherefore,
  mountTherefore,
  startThereforeWorkers,
  startThereforeBuzon,
  startThereforeDiario,
} from "./therefore/index.ts";
import { initCentral, mountCentral } from "./central/index.ts";
import { initRecepciones, mountRecepciones, startRecepcionesBuzon } from "./recepciones/index.ts";
import { initSelfStorage, mountSelfStorage, mountSelfStorageWebhooks, startSelfStorageJobs } from "./self-storage/index.ts";
import { initOrManuales, mountOrManuales, startOrManualesWorker } from "./or-manuales/index.ts";
import { initLicenses, mountLicenses, startLicenseWorker } from "./licenses/index.ts";
import { pedirIA, transcribirAudio } from "./core/openaiService.ts";
import { extractJson, hasAi } from "./core/ai.ts";
import { OpenAiFichaTecnicaOcr } from "./tyrecontrol/ficha-tecnica/ocrService.ts";
// Las reglas de "esto es un dato de verdad" y la normalizacion viven en un
// solo sitio: el mismo modulo que usa el panel, para que servidor y cliente
// no puedan discrepar sobre si un guion es un valor.
import { hasRealValue, normalizarValor } from "../src/modules/tyrecontrol/services/itvValores.ts";
import { resumenOperaciones } from "../src/modules/tyrecontrol/services/resumenOperaciones.ts";
import { calcularConfiguracion, avisosCoherencia } from "./tyrecontrol/ficha-tecnica/axleMapper.ts";
import { rasterizarPdf } from "./tyrecontrol/ficha-tecnica/pdfRasterizer.ts";
import { claveDePin, clavesPosibles, LONGITUD_MINIMA_PIN } from "./tyrecontrol/pinApk.ts";
import { cotejarPlano, generarPosiciones } from "./tyrecontrol/posicionesDesdeConfig.ts";
import { initConnect, mountConnect, startConnectWorker } from "./connect/index.ts";
import { initDriver, montarDriver, moduloEncendido as driverEncendido, urlPublicaDriver } from "./driver/index.ts";
import { createDispatchRouter, initDispatch, startDispatchWorker } from "./dispatch/index.ts";
import { createRecepcionVehiculosRouter } from "./recepcionVehiculos/router.ts";
import { decidirConCuentaExistente, type DuenoDeCuenta } from "./core/altaUsuario.ts";
import { initEventLog } from "./eventlog/schema.ts";
import { registrarEvento as registrarEventoAsistencia, timelineDe } from "./eventlog/servicio.ts";
import { initDocumentos } from "./documentos/schema.ts";
import { createDocumentosRouter } from "./documentos/router.ts";
import {
  olvidarFicheroDeAssist,
  registrarDocumento as registrarDocumentoDeAssist,
  registrarFicheroDeAssist,
} from "./documentos/servicio.ts";
import { tipoDesdeKindAssist as tipoDocumentoDesdeKind } from "./documentos/tipos.ts";
import { normalizarMatricula as normalizarMatriculaTc } from "./tyrecontrol/matricula.ts";
import { paisLeidoValido, paisParaGuardar } from "./matriculaPais.ts";
import {
  aplicarMatriculaDeFoto, detectarMatriculaConDudas, detectarMatriculaYPais, detectPlateFromImage, leerMatriculasDeFoto,
} from "./assist/matriculaFoto.ts";
import { horaCapturaValida, horaDeLaFirma } from "./horaCaptura.ts";
import { hitosDeAsistencia, lineaDeTiempo, resumenMovimientos, ventanaDeAsistencia } from "./assist/movimientos.ts";
import { routerAsistenciasSinTaller } from "./assist/asistenciasSinTaller.ts";
import {
  detalleParaExcel, estadisticas as calcularEstadisticas, fichaCliente, filtrar as filtrarEstadisticas,
  nombreCliente, opcionesFiltros, porMes, type FilaEstadistica, type Filtros as FiltrosEstadistica,
} from "./assist/estadisticas.ts";
import { decidirCambioDeDatos, mensajeDeCorreo } from "./tyrecontrol/usuarioDatos.ts";
import { puedeVerEmpresaDeRequest as puedeVerEmpresaTc, puedeVerEmpresa as puedeVerEmpresaTcCtx, puedeOperarEnEmpresa } from "./tyrecontrol/empresaAcceso.ts";
import {
  buildWebfleetRequest,
  resolveWebfleetCreds,
  resolverCredencialesWebfleet,
  type WebfleetCreds,
} from "./tyrecontrol/webfleetCredenciales.ts";
import { createTyreControlRouter } from "./tyrecontrol/router.ts";
import { createVinculosRouter } from "./tyrecontrol/routerVinculos.ts";
import { createHistorialAsistenciasRouter } from "./tyrecontrol/routerHistorialAsistencias.ts";
import { historialAsistenciasEncendido, initHistorialAsistencias, usuarioConPanelTc } from "./tyrecontrol/historialAsistencias.ts";
import { apagarVinculos, arrancarColaVinculos, initVinculos, vinculoEmpresaEncendido } from "./tyrecontrol/vinculoEmpresa.ts";
import { almacenSupabase as almacenEvidenciasTc, asegurarBucketUnaVez, evidenciasEncendidas, initEvidencias } from "./tyrecontrol/evidenciasTc.ts";
import { asignarValidadorNeumaticos, initPermisosRuedas } from "./tyrecontrol/permisosRuedas.ts";
import { createEvidenciasRouter } from "./tyrecontrol/routerEvidencias.ts";
import { initRuedas } from "./tyrecontrol/operacionesRuedas/esquema.ts";
import { montarOperacionesRuedas } from "./tyrecontrol/operacionesRuedas/router.ts";
import { montarPlanoRuedas } from "./tyrecontrol/routerRuedas.ts";
import { montarHojaRuedas } from "./tyrecontrol/operacionesRuedas/hoja.ts";
import { initColaRuedas } from "./tyrecontrol/operacionesRuedas/esquemaCola.ts";
import { arrancarColaRuedas } from "./tyrecontrol/operacionesRuedas/cola.ts";
import { montarValidacionRuedas, validacionEncendida } from "./tyrecontrol/operacionesRuedas/routerValidacion.ts";
import { initPoliticaFacturacion } from "./tyrecontrol/operacionesRuedas/facturacionTc.ts";
import { createConciliacionRouter } from "./tyrecontrol/conciliacion/router.ts";
import { createPresenciaRouter } from "./tyrecontrol/presencia/router.ts";
import { createSateliteRouter } from "./tyrecontrol/satelite/router.ts";
import { createUbicacionRouter } from "./tyrecontrol/ubicacion/router.ts";
import { createKilometrajeMensualRouter } from "./tyrecontrol/kilometrajeMensual/router.ts";
import { createPorDondeRuedaRouter } from "./tyrecontrol/porDondeRueda/router.ts";
import { startPorDondeRueda } from "./tyrecontrol/porDondeRueda/worker.ts";
import { createAltaOperativaRouter } from "./tyrecontrol/altaOperativa/router.ts";
import { createKilometrajeActualRouter } from "./tyrecontrol/kilometrajeActual/router.ts";
import { createKmFichaRouter } from "./tyrecontrol/kilometrajeRevisiones/router.ts";
import { createParteFlotasRouter } from "./tyrecontrol/parteFlotas/router.ts";
import { createParteProveedorRouter } from "./tyrecontrol/parteProveedor/router.ts";
import { startConciliacionQuincenal } from "./tyrecontrol/conciliacion/worker.ts";
import { startPresenciaBases } from "./tyrecontrol/presencia/worker.ts";
import { startRellenoKilometraje } from "./tyrecontrol/kilometrajeMensual/rellenoWorker.ts";
import { startRellenoRevisiones } from "./tyrecontrol/kilometrajeRevisiones/worker.ts";
import { startRellenoDiario } from "./tyrecontrol/kilometrajeRevisiones/diario.ts";
import { startLecturasAparato } from "./tyrecontrol/lecturasAparato/worker.ts";
import { initMapeoEmpresas } from "./tyrecontrol/empresas.ts";
import { initTyreControlAssist } from "./tyrecontrol/schema.ts";
import { cicloReparaciones } from "./tyrecontrol/outbox.ts";
import { estadoDeVehiculo as estadoVehiculoTc } from "./tyrecontrol/estadoVehiculo.ts";
import {
  initCorreo,
  mountCorreo,
  startCorreoWorker,
} from "./correo/index.ts";
import { resolverRecordatoriosPorDocumentos } from "./correo/servicio.ts";
import { initExcepciones } from "./excepciones/schema.ts";
import { createExcepcionesRouter } from "./excepciones/router.ts";
import { initSatisfaction } from "./satisfaction/schema.ts";
import { startSatisfactionWorker } from "./satisfaction/worker.ts";
import { createSatisfactionPublicRouter } from "./satisfaction/routerPublico.ts";
import {
  createAltaOperarioAdminRouter,
  createAltaOperarioPublicRouter,
} from "./core/altaOperarioRouter.ts";
import { createNumeroTrabajadorRouter } from "./core/numeroTrabajador.ts";
import { createEnlaceTrabajadoresRouter } from "./core/enlaceTrabajadores.ts";
import { createEntregaSmsRouter } from "./core/entregaSms.ts";
import { createCalidadRouter } from "./satisfaction/routerInterno.ts";
import { createSatisfactionCallbackRouter } from "./satisfaction/routerCallback.ts";
import { RUTA_CALLBACK } from "./satisfaction/urlPublica.ts";
import {
  engancharPosteriores, prepararRespuestaTrasCambio,
} from "./cierre/finalizacion.ts";
import { mountAsistente } from "./tyrecontrol/asistente.ts";
import { mountFlanco } from "./tyrecontrol/flanco/index.ts";
import { mountEtiquetas } from "./tyrecontrol/etiquetas/index.ts";
import { mountParte } from "./tyrecontrol/parte/index.ts";
import { mountInformeFlota } from "./tyrecontrol/informeFlota/index.ts";
import { mountInformeRevisiones } from "./tyrecontrol/informeRevisiones/index.ts";
import { mountInformeRevision } from "./tyrecontrol/informeRevision/index.ts";
import { mountImpresion } from "./tyrecontrol/impresion/index.ts";
import { mountInformeIntervencion } from "./tyrecontrol/informeIntervencion/index.ts";
import { mountAlbaranesOr } from "./tyrecontrol/albaranesOr/index.ts";
import { mountInformePendientes } from "./tyrecontrol/informePendientes/index.ts";
import { mountInformeMensual } from "./tyrecontrol/informeMensual/index.ts";
import { mountTcTacografo } from "./tyrecontrol/tacografo/index.ts";
import { mountTcFleetcheck } from "./tyrecontrol/fleetcheck.ts";
import { masNuevaPrimero } from "./apkVersion.ts";
import { authenticate, buildMePayload, getAuthMode, licenciaActiva, registrarAuditoria, requireModule, resolveAuthContext } from "./core/auth.ts";
import { createAdminRouter, startSaasLicenseWorker } from "./core/admin.ts";
import { AI_IMAGE_RULES, AI_BACKOFFICE_PROMPT } from "./core/ai.ts";
import { makeSecret, safeEquals, verifySecretWithLegacy } from "./core/credentials.ts";
import { proponerVinculos, type EmpleadoCore } from "./core/vinculoTecnicos.ts";
import { resolverRolDelPanel, type RolResuelto } from "./core/rolDelPanel.ts";
import { TIPO_SALIDA, esMotivoDeSalida, pasoDeSalida, validarSalida } from "../src/modules/salidasTaller.ts";
import { pasoDeOtfGps, otfSigueEnCurso } from "../src/modules/seguimientoOtf.ts";
import { normalizarBloqueos } from "../src/modules/bloqueosDeArea.ts";
import { destinatarios as destinatariosMensaje, nombresDe, nuevosEnTrabajo, validarMensaje } from "../src/modules/mensajesOperario.ts";
import { debeReavisar, tieneAppTaller, type AvisoTrabajo } from "../src/modules/avisoTrabajo.ts";
import { AJUSTES_POR_DEFECTO, normalizarAjustes, type AjustesWorkplanner } from "../src/modules/ajustesWorkplanner.ts";
import { siguienteReferencia } from "./cobros/referencias.ts";
import { saveCaptureAnalysis, reconcileCaptureAiStatus } from "./core/whatsappCapture.ts";
import { aE164, clienteTwilio, numeroWhatsAppEmisor } from "./core/twilio.ts";
import { jsonAjeno } from "./core/jsonAjeno.ts";
import { mismoJson } from "./core/mismoJson.ts";
import { debeGuardarPosicion } from "./core/guardarPosicion.ts";
import {
  avisarSiLosCallbacksVanADudoso,
  enviarConfirmacion,
  urlBaseParaCallbacks,
  motivoParaNoEnviar,
} from "./citasWhatsapp/envio.ts";
import {
  aplicarEstadoDeEnvio,
  cambiarCita,
  citasCandidatas,
  devolverIntento,
  marcarConfirmacionEnviada,
  marcarCreacionEnviada,
  marcarIntentoFallido,
  marcarNoSolicitada,
  reservarIntento,
} from "./citasWhatsapp/estado.ts";
import {
  cambiosPorRespuesta,
  INTENTOS_MAXIMOS,
  planDeConfirmacion,
  eligeCitaParaRespuesta,
  estadoEnvioDeTwilio,
  intencionDeRespuesta,
  respuestaYaAplicada,
} from "../src/modules/confirmacionCita.ts";
import { numeroDeCita } from "./whatsapp/cita.ts";
import { asistenciasDelOperarioParaCola, soltarCola, trasQueEspera } from "./cola/cola.ts";
import { enEspera } from "../src/modules/colaEspera.ts";
import {
  esClaveDuplicada,
  INTENTOS_DE_ID,
  siguienteIdDeTrabajo,
} from "./core/idDeTrabajo.ts";

/*
 * El cliente vive ahora en `core/twilio.ts`, para que lo pueda usar también el
 * envío de Satisfaction: desde un worker no se puede importar este fichero.
 * Es el mismo cliente y las mismas credenciales, solo que construido cuando se
 * pide en vez de al arrancar.
 */
const twilioClient = clienteTwilio();

const app = express();

/*
 * Detrás del proxy de Render, `req.ip` era la dirección del proxy para TODAS
 * las peticiones. Con eso, cualquier límite «por IP» era en realidad un límite
 * global: el primero que agotara el cupo dejaba fuera a todo el mundo, y quien
 * quisiera probar contraseñas tenía un único contador que compartir con los
 * usuarios legítimos. Con `trust proxy` en 1 se lee la última entrada de
 * `X-Forwarded-For`, que es la que pone el proxy y no puede falsificar el
 * cliente, porque a este servicio no se llega sin pasar por él.
 */
app.set("trust proxy", 1);

// Self Storage tiene su propio webhook de Stripe (otro secreto, otro endpoint);
// también va antes de express.json() para poder verificar la firma.
mountSelfStorageWebhooks(app);

// Cobros de Assist (paga y señal): ver core/stripeWebhookAssist.ts.
app.post("/api/stripe/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  const stripe = stripeOCortar(res);
  if (!stripe) return;
  const r = await procesarWebhookAssist(stripe, db, req.body as Buffer, req.get("stripe-signature") ?? undefined, process.env.STRIPE_WEBHOOK_SECRET);
  if (typeof r.cuerpo === "string") res.status(r.estado).send(r.cuerpo);
  else res.status(r.estado).json(r.cuerpo);
});
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));
app.post("/api/payments/create-deposit", authenticate, requireModule("administracion"), async (req, res) => {
  try {
    const {
      jobId,
      reference: referenciaPedida,
      autoReference,
      customerName,
      customerPhone,
      amountEuros,
      description,
      templateId,
      totalAmountCents,
      terms,
    } = req.body;

    /*
     * La referencia la reparte el servidor salvo que llegue escrita.
     *
     * El orden importa: primero lo que mande quien llama (la APK sigue
     * mandando la suya en `jobId`), y solo si viene vacío y lo pide se saca
     * número. Así ningún cliente antiguo se queda sin referencia ni gasta
     * números del contador sin querer.
     */
    const escrita = autoReference
      ? String(referenciaPedida ?? "").trim()
      : String(referenciaPedida ?? jobId ?? "").trim();
    const reference = escrita || (autoReference ? await siguienteReferencia(db) : "");

    /*
     * La asistencia va aparte de la referencia. Solo con un número aquí se
     * marca la señal como pagada en `jobs`: con la referencia automática, un
     * cobro cualquiera dejaría de significar "asistencia con ese id".
     */
    const jobVinculado = Number(jobId);
    const asistencia =
      Number.isInteger(jobVinculado) && jobVinculado > 0 ? jobVinculado : null;

    const amountCents = Math.round(Number(amountEuros || 0) * 100);

    /*
     * La plantilla llega ya renderizada desde la pantalla y aquí solo se
     * guarda. El servidor no la vuelve a componer a propósito: si compusiera
     * su propia versión, el cliente podría acabar pagando con unas condiciones
     * en el móvil y otras distintas archivadas, que es justo lo que este campo
     * existe para impedir.
     */
    const template = String(templateId || "libre").trim() || "libre";
    const termsText = String(terms || "");
    const totalCents = Math.round(Number(totalAmountCents || 0));
    const totalGuardado = Number.isFinite(totalCents) && totalCents > 0 ? totalCents : null;

    if (!reference) {
      return res.status(400).json({
        success: false,
        message: "La referencia del cobro es obligatoria",
      });
    }

    if (!amountCents || amountCents < 100) {
      return res.status(400).json({
        success: false,
        message: "El importe mínimo es 1 €",
      });
    }

    if (totalGuardado !== null && totalGuardado < amountCents) {
      return res.status(400).json({
        success: false,
        message: "El total del presupuesto no puede ser menor que la paga y señal",
      });
    }

    const desc = String(description || "").trim();

    const stripe = stripeOCortar(res);
    if (!stripe) return;
    const session = await stripe.checkout.sessions.create({
            line_items: [
        {
          price_data: {
            currency: "eur",
            product_data: {
              name: desc ? `${desc} (ref. ${reference})` : `Paga y señal ${reference}`,
              ...(desc ? { description: desc } : {}),
            },
            unit_amount: amountCents,
          },
          quantity: 1,
        },
      ],

      mode: "payment",

      success_url: `${process.env.PUBLIC_APP_URL}/payment-success`,
      cancel_url: `${process.env.PUBLIC_APP_URL}/payment-cancelled`,

      metadata: {
        reference,
        // Solo si hay asistencia de verdad: el webhook marca `jobs` con esto.
        ...(asistencia !== null ? { jobId: String(asistencia) } : {}),
        customerName: String(customerName || ""),
        customerPhone: String(customerPhone || ""),
        amountEuros: String(amountEuros || ""),
        // Para poder ver desde el panel de Stripe bajo qué condiciones se cobró.
        templateId: template,
      },
    });

    await db.query(
      `
        INSERT INTO payments (
          reference,
          customer_name,
          customer_phone,
          amount_cents,
          status,
          stripe_session_id,
          payment_url,
          created_at_ms,
          description,
          template_id,
          total_amount_cents,
          terms_text,
          job_id
        )
        VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, $8, $9, $10, $11, $12)
      `,
      [
        reference,
        String(customerName || ""),
        String(customerPhone || ""),
        amountCents,
        session.id,
        session.url,
        Date.now(),
        desc,
        template,
        totalGuardado,
        termsText,
        asistencia,
      ]
    );

    res.json({
      success: true,
      url: session.url,
      sessionId: session.id,
      reference,
    });
  } catch (error: any) {
    console.error("STRIPE CREATE ERROR:", error);

    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

app.get("/api/payments/deposit-status/:jobId", authenticate, requireModule("administracion"), async (req, res) => {
  try {
    const jobId = Number(req.params.jobId);

    if (!Number.isFinite(jobId)) {
      return res.status(400).json({
        success: false,
        message: "ID asistencia no válido",
      });
    }

    const result = await db.query(
      `
        SELECT
          id,
          plate,
          "depositStatus",
          "depositAmount",
          "depositPaidAtMs",
          "stripeSessionId",
          "stripePaymentIntentId"
        FROM jobs
        WHERE id = $1
      `,
      [jobId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Asistencia no encontrada",
      });
    }

    res.json({
      success: true,
      job: result.rows[0],
    });
  } catch (error: any) {
    console.error("ERROR CONSULTANDO ESTADO PAGO:", error);
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

app.get("/api/payments/status/:reference", authenticate, requireModule("administracion"), async (req, res) => {
  try {
    const reference = String(req.params.reference || "").trim();

    if (!reference) {
      return res.status(400).json({
        success: false,
        message: "Referencia no válida",
      });
    }

    const result = await db.query(
      `
        SELECT
          id,
          reference,
          customer_name,
          customer_phone,
          amount_cents,
          status,
          stripe_session_id,
          stripe_payment_intent_id,
          payment_url,
          paid_at_ms,
          created_at_ms,
          template_id,
          total_amount_cents,
          terms_text
        FROM payments
        WHERE reference = $1
        ORDER BY created_at_ms DESC
        LIMIT 1
      `,
      [reference]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Cobro no encontrado",
      });
    }

    const row = result.rows[0];
    // BIGINT columns arrive as strings from pg — convert to number
    if (row.paid_at_ms != null) row.paid_at_ms = Number(row.paid_at_ms);
    if (row.created_at_ms != null) row.created_at_ms = Number(row.created_at_ms);

    res.json({
      success: true,
      payment: row,
    });
  } catch (error: any) {
    console.error("ERROR CONSULTANDO PAYMENT:", error);

    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

app.get("/api/payments/recent", authenticate, requireModule("administracion"), async (_req, res) => {
  try {
    const result = await db.query(
      `
        SELECT
          id,
          reference,
          customer_name,
          customer_phone,
          amount_cents,
          status,
          payment_url,
          paid_at_ms,
          created_at_ms,
          description,
          template_id,
          total_amount_cents,
          job_id
        FROM payments
        ORDER BY created_at_ms DESC
        LIMIT 50
      `
    );

    res.json({
      success: true,
      payments: result.rows,
    });
  } catch (error: any) {
    console.error("ERROR LISTANDO PAYMENTS:", error);

    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

app.delete("/api/payments/:id", authenticate, requireModule("administracion"), async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isFinite(id)) {
      return res.status(400).json({
        success: false,
        message: "ID de cobro no válido",
      });
    }

    const existing = await db.query(
      `
        SELECT id, status
        FROM payments
        WHERE id = $1
      `,
      [id]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Cobro no encontrado",
      });
    }

    if (existing.rows[0].status === "paid") {
      return res.status(400).json({
        success: false,
        message: "No se puede eliminar un cobro pagado",
      });
    }

    await db.query(
      `
        DELETE FROM payments
        WHERE id = $1
      `,
      [id]
    );

    res.json({
      success: true,
    });
  } catch (error: any) {
    console.error("ERROR ELIMINANDO PAYMENT:", error);

    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

/* Middleware de roles del panel: definido aquí (antes del primer uso)
   porque las const no se elevan y el servidor lo evalúa al arrancar. */
function requireRole(allowedRoles: UserRole[]) {
  return (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    void (async () => {
      const role = await getRoleFromRequestAsync(req);

      if (!role) {
        return res.status(401).json({ error: "No autorizado" });
      }

      if (!allowedRoles.includes(role)) {
        return res.status(403).json({ error: "Permisos insuficientes" });
      }

      next();
    })().catch((error) => {
      console.error("requireRole error:", error);
      res.status(500).json({ error: "Error de autorización" });
    });
  };
}

const requireAdminRole = requireRole(["admin"]);
const requireSupervisorRole = requireRole(["admin", "supervisor"]);
const requireOperarioRole = requireRole(["admin", "supervisor", "pantallas"]);
// Cualquier rol del panel (incluye TVs). Usado como puerta de sesión al
// pasar a AUTH_MODE=strict; el permiso fino llegará con el RBAC completo.
const requirePanelRole = requireRole(["admin", "supervisor", "pantallas", "tv75"]);

/*
 * Ajustes generales de WorkPlanner (Configuración → Tiempos y radios).
 *
 * Se guardan en workshop_config bajo una clave y se tienen en memoria: los
 * vigilantes del GPS los leen cada minuto y no pueden ir a la base por ellos
 * en cada vuelta. Se refrescan al guardar y, por si otra instancia guarda,
 * cada 5 minutos.
 */
const AJUSTES_WORKPLANNER_KEY = "ajustes_workplanner";
let ajustesWorkplannerCache: AjustesWorkplanner = AJUSTES_POR_DEFECTO;

async function recargarAjustesWorkplanner(): Promise<AjustesWorkplanner> {
  try {
    const r = await db.query(`SELECT value FROM workshop_config WHERE key = $1`, [AJUSTES_WORKPLANNER_KEY]);
    const raw = r.rows[0]?.value ? JSON.parse(String(r.rows[0].value)) : null;
    ajustesWorkplannerCache = normalizarAjustes(raw);
  } catch (e) {
    console.warn("ajustes-workplanner: no se pudieron leer, se usan los de siempre:", (e as any)?.message ?? e);
  }
  return ajustesWorkplannerCache;
}

/** Los ajustes vigentes, sin ir a la base. */
function ajustesActuales(): AjustesWorkplanner {
  return ajustesWorkplannerCache;
}

void recargarAjustesWorkplanner();
setInterval(() => void recargarAjustesWorkplanner(), 5 * 60 * 1000);

app.get("/api/ajustes-workplanner", exigirCredencial(requirePanelRole), async (_req, res) => {
  res.json(await recargarAjustesWorkplanner());
});

app.put("/api/ajustes-workplanner", requireAdminRole, async (req, res) => {
  try {
    const ajustes = normalizarAjustes(req.body ?? {});
    await db.query(
      `INSERT INTO workshop_config(key, value) VALUES($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [AJUSTES_WORKPLANNER_KEY, JSON.stringify(ajustes)]
    );
    ajustesWorkplannerCache = ajustes;
    console.log("ajustes-workplanner guardados:", ajustes);
    res.json(ajustes);
  } catch (e) {
    console.error("PUT /api/ajustes-workplanner error:", e);
    res.status(500).json({ error: "Error guardando los ajustes" });
  }
});

app.post("/api/whatsapp/send-agenda-reminder", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const {
      customerName,
      customerPhone,
      jobDescription,
      date,
      time,
    } = req.body;

    const contentSid =
      process.env.TWILIO_CONTENT_SID || "HXdf941b56b6cf5464b5d2b2374171c926";
    const destino = `whatsapp:${normalizeSpanishPhone(customerPhone)}`;

    const message = await twilioClient.messages.create({
  from: process.env.TWILIO_WHATSAPP_FROM || "whatsapp:+34610473079",
  to: destino,
  contentSid,
  contentVariables: JSON.stringify({
    "1": customerName || "cliente",
    "2": jobDescription || "servicio programado",
    "3": req.body.plate || "-",
    "4": date,
    "5": time,
  }),
  // Los estados de este mensaje también se quieren. Van a su propio bloque
  // (`creacionWhatsapp*`) y no se mezclan nunca con los de la confirmación.
  statusCallback: `${urlBaseParaCallbacks()}/api/whatsapp/status`,
});

    /*
     * Trazabilidad del WhatsApp de «cita creada».
     *
     * `citaId` es opcional a propósito: este endpoint lo llaman también el
     * reenvío manual desde la ficha y caminos que no traen la cita. Sin él se
     * manda igual y no se apunta nada, que es como estaba antes.
     *
     * Si falla el apunte NO se tumba la respuesta: el WhatsApp ya ha salido, y
     * decirle al usuario que no salió le haría mandarlo otra vez.
     */
    const citaId = Number(req.body?.citaId);
    if (Number.isFinite(citaId) && citaId > 0) {
      try {
        await marcarCreacionEnviada(citaId, {
          sid: message.sid,
          telefono: destino.replace(/^whatsapp:/, ""),
          contentSid,
          ahoraMs: Date.now(),
        });
      } catch (e) {
        console.error("[Citas] WhatsApp de creación enviado pero no anotado:", e);
      }
    }

    res.json({
      success: true,
      sid: message.sid,
    });
 } catch (error: any) {
  console.error("ERROR TWILIO:", {
    message: error.message,
    code: error.code,
    status: error.status,
    moreInfo: error.moreInfo,
  });

  res.status(500).json({
    success: false,
    message: error.message,
    code: error.code,
    status: error.status,
    moreInfo: error.moreInfo,
  });
}
});
const PORT = process.env.PORT || 4000;

// El cliente de OpenAI vive en core/openaiService.ts: aquí no se crea ninguno.
// Toda la IA de la plataforma pasa por pedirIA() / transcribirAudio().
console.log("KEY:", process.env.OPENAI_API_KEY ? "OK" : "NO CARGADA");
// Stripe vive en core/stripeCliente.ts: aquí no se construye ninguno. Sin
// STRIPE_SECRET_KEY el servidor arranca igual y las rutas de cobro responden
// 503 antes de intentar nada (antes, el cliente se creaba en el arranque con
// la clave vacía y la librería tumbaba el proceso entero).
/* =========================================================
   HELPERS
========================================================= */
/* =========================================================
   HELPERS
========================================================= */

// La implementación se ha movido a `core/twilio.ts` para poder compartirla con
// el envío de Satisfaction. El comportamiento es exactamente el mismo.
const normalizeSpanishPhone = aE164;
function safeJsonParse<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || value.trim() === "") return fallback;

  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function normalizeCobro(c: any) {
  return {
    id: c.id,
    asistencia_id: c.asistencia_id ?? null,
    operario_name: c.operario_name ?? "",
    cliente_nombre: c.cliente_nombre ?? "",
    telefono: c.telefono ?? "",
    concepto: c.concepto ?? "",
    importe_total: parseFloat(c.importe_total) || 0,
    importe_cobrado: c.importe_cobrado != null ? parseFloat(c.importe_cobrado) : null,
    estado: c.estado ?? "pendiente",
    metodo_pago: c.metodo_pago ?? null,
    fecha_cobro: c.fecha_cobro != null ? Number(c.fecha_cobro) : null,
    observaciones: c.observaciones ?? "",
    created_at_ms: c.created_at_ms != null ? Number(c.created_at_ms) : null,
    updated_at_ms: c.updated_at_ms != null ? Number(c.updated_at_ms) : null,
    plate: c.plate ?? null,
    address: c.address ?? null,
  };
}

function normalizeTechRow(t: any) {
  return {
    name: t.name,
    status: t.status,
    blocked: !!t.blocked,
    currentJobId: t.currentJobId ?? null,
    competencies: safeJsonParse(t.competencies, {}),
    priorities: safeJsonParse(t.priorities, {}),
    avatar: t.avatar ?? null,
    roadsideCapable: t.roadsideCapable === true || t.roadsideCapable === "true",
    compartidoCentral: t.compartidoCentral === true || t.compartidoCentral === "true",
    currentRoadsideAssistanceId:
      t.currentRoadsideAssistanceId != null ? Number(t.currentRoadsideAssistanceId) : null,
    phone: t.phone ?? null,
    statusChangedAtMs: t.statusChangedAtMs != null ? Number(t.statusChangedAtMs) : null,
    statusTotals: safeJsonParse(t.statusTotals, {}),
    // Sin la columna (base antigua) se asume de alta: nadie está de baja por
    // omisión.
    activo: t.activo !== false,
    // Persona de Core con la que está vinculado (paso 2 de la unificación).
    // null = todavía sin vincular; el histórico sigue yendo por nombre.
    employeeId: t.employee_id ?? null,
    // Quién es en Core, cuando está enlazado (fase C). Solo para enseñarlo:
    // el técnico se sigue llamando `name`.
    coreNombre: t.core_nombre ?? null,
    coreNumero: t.core_numero ?? null,
    bajaEnCore: t.employee_id != null && t.core_activo === false,
    // Taller al que pertenece. null = el de por defecto, que es como se ha
    // comportado siempre mientras la columna no existía.
    workshopId: t.workshopId ?? null,
  };
}

function normalizeJobRow(job: any) {
  return {
    ...job,
    urgent: !!job.urgent,
    assignedNames: safeJsonParse(job.assignedNames, [] as string[]),
    customerName: job.customerName ?? "",
    customerPhone: job.customerPhone ?? "",
    startedAtMs: job.startedAtMs ?? null,
    closedAtMs: job.closedAtMs ?? null,
    template: job.template ?? null,
    quickEntryLabel: job.quickEntryLabel ?? null,
    quickEntryMode: job.quickEntryMode ?? null,
    actualMinutes: job.actualMinutes ?? null,
    workedAccumulatedMinutes: job.workedAccumulatedMinutes ?? 0,
    pausedAccumulatedMinutes: job.pausedAccumulatedMinutes ?? 0,
    pausedAtMs: job.pausedAtMs ?? null,
    depositStatus: job.depositStatus ?? "none",
depositAmount: job.depositAmount ?? 0,
depositPaidAtMs: job.depositPaidAtMs ?? null,
stripeSessionId: job.stripeSessionId ?? null,
stripePaymentIntentId: job.stripePaymentIntentId ?? null,
finishedWhatsappSentAtMs: job.finishedWhatsappSentAtMs ?? null,
finishedWhatsappSid: job.finishedWhatsappSid ?? null,
assignedVehicleId: job.assignedVehicleId ?? null,
assignedVehicleName: job.assignedVehicleName ?? null,
quantity: job.quantity ?? null,
unitMinutes: job.unitMinutes ?? null,
ptNumero: job.ptNumero ?? null,
includedTasks: Array.isArray(job.includedTasks) ? job.includedTasks : [],
materiales: Array.isArray(job.materiales) ? job.materiales : [],
ptEntradaMs: job.ptEntradaMs ?? null,
  };
}

const ROADSIDE_ASSISTANCE_STATUSES = new Set([
  "pendiente",
  "asignada",
  "en_camino",
  "en_punto",
  "inicio_reparacion",
  "finalizada",
  "en_camino_base",
  "llegada_taller",
  "redirigida",
  "cancelada",
]);

const ROADSIDE_ASSISTANCE_PRIORITIES = new Set(["normal", "urgente"]);

function normalizeRoadsideAssistanceStatus(value: unknown) {
  const status = String(value || "").trim().toLowerCase();
  return ROADSIDE_ASSISTANCE_STATUSES.has(status) ? status : "pendiente";
}

function normalizeRoadsideAssistancePriority(value: unknown) {
  const priority = String(value || "").trim().toLowerCase();
  return ROADSIDE_ASSISTANCE_PRIORITIES.has(priority) ? priority : "normal";
}

function haversineDistanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normalizeNullableNumber(value: unknown) {
  if (value === null || value === undefined || value === "") return null;

  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : null;
}

/**
 * Un id opcional que llega del cliente: número, null o basura.
 *
 * Devuelve null salvo que sea un entero positivo de verdad. Hace falta porque
 * el formulario manda cadena vacía al soltar el enlace, y `Number("")` es 0:
 * un 0 en una columna con clave ajena no es «sin cliente», es «el cliente 0»,
 * y revienta al insertar.
 */
function idOpcional(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizeRoadsideAssistanceRow(row: any) {
  return {
    id: Number(row.id),
    workshopId: row.workshopId ?? null,
    status: normalizeRoadsideAssistanceStatus(row.status),
    priority: normalizeRoadsideAssistancePriority(row.priority),
    customerName: row.customerName ?? "",
    customerPhone: row.customerPhone ?? "",
    address: row.address ?? "",
    googleMapsUrl: row.googleMapsUrl ?? null,
    latitude: normalizeNullableNumber(row.latitude),
    longitude: normalizeNullableNumber(row.longitude),
    plate: row.plate ?? "",
    vehicleDescription: row.vehicleDescription ?? null,
    webfleetVehicleId: row.webfleetVehicleId ?? null,
    assignedTechName: row.assignedTechName ?? null,
    assignedVehicleName: row.assignedVehicleName ?? null,
    trackingToken: row.trackingToken ?? "",
    trackingWhatsappSentAtMs: row.trackingWhatsappSentAtMs ?? null,
    trackingWhatsappSid: row.trackingWhatsappSid ?? null,
    waStatus: row.waStatus ?? null,
    waStatusAtMs: row.waStatusAtMs != null ? Number(row.waStatusAtMs) : null,
    notes: row.notes ?? null,
    createdAtMs: Number(row.createdAtMs ?? Date.now()),
    assignedAtMs: row.assignedAtMs != null ? Number(row.assignedAtMs) : null,
    departedAtMs: row.departedAtMs != null ? Number(row.departedAtMs) : null,
    etaMinutos: row.etaMinutos != null ? Number(row.etaMinutos) : null,
    etaKm: row.etaKm ?? null,
    arrivedAtPointMs: row.arrivedAtPointMs != null ? Number(row.arrivedAtPointMs) : null,
    inicioReparacionAtMs: row.inicioReparacionAtMs != null ? Number(row.inicioReparacionAtMs) : null,
    finishedAtMs: row.finishedAtMs != null ? Number(row.finishedAtMs) : null,
    enCaminoBaseAtMs: row.enCaminoBaseAtMs != null ? Number(row.enCaminoBaseAtMs) : null,
    arrivedAtWorkshopMs: row.arrivedAtWorkshopMs != null ? Number(row.arrivedAtWorkshopMs) : null,
    cancelledAtMs: row.cancelledAtMs != null ? Number(row.cancelledAtMs) : null,
    whatsappEnCaminoEnviado: row.whatsappEnCaminoEnviado === true || row.whatsappEnCaminoEnviado === "true",
    whatsappEnCaminoAt: row.whatsappEnCaminoAt != null ? Number(row.whatsappEnCaminoAt) : null,
    etaActualizadoAt: row.etaActualizadoAt != null ? Number(row.etaActualizadoAt) : null,
    operatorLat: normalizeNullableNumber(row.operatorLat),
    operatorLng: normalizeNullableNumber(row.operatorLng),
    operatorLocationAtMs: row.operatorLocationAtMs != null ? Number(row.operatorLocationAtMs) : null,
    plateMismatch: row.plateMismatch === true || row.plateMismatch === "true",
    /*
     * Fotos para la tira de la tarjeta. Solo las trae el LISTADO, que es quien
     * las pide en su consulta; el resto de sitios que normalizan una fila no
     * las seleccionan y aquí quedan a cero y vacío. Es a propósito: el que
     * pinta la tira mira `fotosMiniaturas`, y una lista vacía es «no hay que
     * enseñar nada», no «no se han cargado».
     */
    fotosTotal: row.fotosTotal != null ? Number(row.fotosTotal) : 0,
    fotosMiniaturas: Array.isArray(row.fotosMiniaturas) ? row.fotosMiniaturas : [],
    plateRemolque: row.plateRemolque ?? null,
    paisMatricula: row.paisMatricula ?? null,
    // Taller de la asistencia y de dónde sale (assist/tallerAutomatico.ts).
    tallerId: row.tallerId != null ? Number(row.tallerId) : null,
    tallerOrigen: row.tallerOrigen ?? null,
    tallerRevisar: row.tallerRevisar ?? null,
    tallerRevisarDetalle: row.tallerRevisarDetalle ?? null,
    esRemolque: row.esRemolque === true || row.esRemolque === "true",
    origen: row.origen === "central" ? "central" : "taller",
    tipo: row.tipo === TIPO_SALIDA ? TIPO_SALIDA : "asistencia",
    motivo: row.motivo ?? null,
    expedienteCentral: row.expedienteCentral ?? null,
    solicitanteEmpresa: row.solicitanteEmpresa ?? null,
    solicitanteClienteId: row.solicitanteClienteId != null ? Number(row.solicitanteClienteId) : null,
    solicitanteContactoId: row.solicitanteContactoId != null ? Number(row.solicitanteContactoId) : null,
    solicitanteNombre: row.solicitanteNombre ?? null,
    solicitanteTelefono: row.solicitanteTelefono ?? null,
    solicitanteAutorizacion: row.solicitanteAutorizacion ?? null,
    /*
     * La cola del operario: detrás de qué asistencia espera ésta su turno.
     *
     * Aquí va el enlace tal cual está guardado. Si está en espera DE VERDAD lo
     * decide `src/modules/colaEspera.ts` mirando el estado de la de delante, porque
     * una asistencia con este campo puesto y la de delante ya cerrada NO está
     * en espera: es la siguiente y le toca.
     */
    esperaTrasId: row.esperaTrasId != null ? Number(row.esperaTrasId) : null,
    // Subcontratación: quién ejecuta y a quién se factura
    proveedorId: row.proveedorId != null ? Number(row.proveedorId) : null,
    proveedorTallerId: row.proveedorTallerId != null ? Number(row.proveedorTallerId) : null,
    proveedorContactoId: row.proveedorContactoId != null ? Number(row.proveedorContactoId) : null,
    clienteFacturacionId: row.clienteFacturacionId != null ? Number(row.clienteFacturacionId) : null,
    subcontrataSnapshot: row.subcontrataSnapshot ?? null,
    // Marca ortogonal: el servicio lo hace un taller de la red y nadie va a ir
    // mandando los estados. No cambia el estado operativo, solo dice eso.
    sinSeguimiento: row.sinSeguimiento === true,
    sinSeguimientoAtMs: row.sinSeguimientoAtMs != null ? Number(row.sinSeguimientoAtMs) : null,
    // La autorización que damos al taller, no la que nos dan a nosotros
    // (ésa es `solicitanteAutorizacion`).
    autorizacionTaller: row.autorizacionTaller ?? null,
    // Salida registrada por el vigilante de Webfleet, no por el tecnico
    enCaminoAutomatico: row.enCaminoAutomatico === true,
    descripcionAveria: row.descripcionAveria ?? null,
    trabajosARealizar: row.trabajosARealizar ?? null,
    knownPlaceId: row.knownPlaceId != null ? Number(row.knownPlaceId) : null,
    redirectionLat: normalizeNullableNumber(row.redirectionLat),
    redirectionLng: normalizeNullableNumber(row.redirectionLng),
    redirectedAtMs: row.redirectedAtMs != null ? Number(row.redirectedAtMs) : null,
    redirectedToId: row.redirectedToId != null ? Number(row.redirectedToId) : null,
    redirectedFromId: row.redirectedFromId != null ? Number(row.redirectedFromId) : null,
    conductorNombre: row.conductorNombre ?? null,
    conductorDni: row.conductorDni ?? null,
    observacionesReparacion: row.observacionesReparacion ?? null,
    reportToken: row.reportToken ?? null,
    whatsappAsignadaSentAtMs: row.whatsappAsignadaSentAtMs != null ? Number(row.whatsappAsignadaSentAtMs) : null,
    whatsappFinalizadaSentAtMs: row.whatsappFinalizadaSentAtMs != null ? Number(row.whatsappFinalizadaSentAtMs) : null,
    updatedAtMs: Number(row.updatedAtMs ?? Date.now()),
  };
}

function normalizeRoadsideVehicleRow(row: any) {
  return {
    id: Number(row.id),
    workshopId: row.workshopId ?? null,
    name: row.name ?? "",
    plate: row.plate ?? null,
    webfleetVehicleId: row.webfleetVehicleId ?? null,
    base: row.base ?? null,
    marca: row.marca ?? null,
    modelo: row.modelo ?? null,
    esTaller: row.esTaller === true || row.esTaller === "true",
    compartidoCentral: row.compartidoCentral === true || row.compartidoCentral === "true",
    notes: row.notes ?? null,
    active: row.active !== false,
    createdAtMs: Number(row.createdAtMs ?? Date.now()),
    updatedAtMs: Number(row.updatedAtMs ?? Date.now()),
  };
}

const ROADSIDE_ACTIVE_STATUSES = new Set(["asignada", "en_camino", "en_punto", "inicio_reparacion", "finalizada", "en_camino_base"]);
const ROADSIDE_CLOSED_STATUSES = new Set(["llegada_taller", "redirigida", "cancelada"]);

async function occupyTechForRoadside(techName: string, assistanceId: number) {
  await db.query(
    `
      UPDATE techs
      SET status = 'ocupado', "currentRoadsideAssistanceId" = $2
      WHERE name = $1
    `,
    [techName, assistanceId]
  );
}

async function freeTechFromRoadside(techName: string, assistanceId: number) {
  await db.query(
    `
      UPDATE techs
      SET status = 'disponible', "currentRoadsideAssistanceId" = NULL
      WHERE name = $1 AND "currentRoadsideAssistanceId" = $2
    `,
    [techName, assistanceId]
  );
}

async function syncTechRoadsideOccupation(
  assistanceId: number,
  status: string,
  assignedTechName: string | null,
  previousTechName?: string | null
) {
  if (previousTechName && previousTechName !== assignedTechName) {
    await freeTechFromRoadside(previousTechName, assistanceId);
  }

  if (!assignedTechName) return;

  if (ROADSIDE_ACTIVE_STATUSES.has(status)) {
    await occupyTechForRoadside(assignedTechName, assistanceId);
  } else if (ROADSIDE_CLOSED_STATUSES.has(status)) {
    await freeTechFromRoadside(assignedTechName, assistanceId);
  }
}

function getRoadsideStatusTimestampField(status: string) {
  if (status === "asignada") return "assignedAtMs";
  if (status === "en_camino") return "departedAtMs";
  if (status === "en_punto") return "arrivedAtPointMs";
  if (status === "inicio_reparacion") return "inicioReparacionAtMs";
  if (status === "finalizada") return "finishedAtMs";
  if (status === "en_camino_base") return "enCaminoBaseAtMs";
  if (status === "llegada_taller") return "arrivedAtWorkshopMs";
  if (status === "redirigida") return null;
  if (status === "cancelada") return "cancelledAtMs";
  return null;
}

// También movida a `core/twilio.ts`, por el mismo motivo.
const getWhatsAppFromNumber = numeroWhatsAppEmisor;

// Dominio público de cara al cliente (enlaces de seguimiento/informe por WhatsApp).
// Debe estar configurado como dominio personalizado en Render + DNS apuntando al servicio.
const CANONICAL_PUBLIC_URL = "https://mobilink-solutions.com";

function isInternalHost(url: string): boolean {
  return /onrender\.com|localhost|127\.0\.0\.1|tu-app/i.test(url);
}

function getPublicAppBaseUrl(req: express.Request, preferredUrl?: unknown) {
  // 1) PUBLIC_APP_URL si es un dominio real (no interno)
  const configured = String(process.env.PUBLIC_APP_URL || "").trim();
  if (/^https?:\/\//i.test(configured) && !isInternalHost(configured)) {
    return configured.replace(/\/+$/, "");
  }

  // 2) URL preferida del cliente, solo si NO es un host interno (onrender/localhost)
  const preferred = String(preferredUrl || "").trim();
  if (/^https?:\/\//i.test(preferred) && !isInternalHost(preferred)) {
    return preferred.replace(/\/+$/, "");
  }

  // 3) Dominio canónico de Mobilink (evita mostrar sea-tarragona.onrender.com al cliente)
  return CANONICAL_PUBLIC_URL;
}

function buildRoadsideTrackingUrl(
  req: express.Request,
  assistance: { trackingToken?: string },
  preferredBaseUrl?: unknown
) {
  return `${getPublicAppBaseUrl(req, preferredBaseUrl)}/seguimiento/${
    assistance.trackingToken
  }`;
}

function buildRoadsideTrackingMessage(assistance: any, trackingUrl: string) {
  const customerName = assistance.customerName || "cliente";
  const plate = assistance.plate || assistance.vehicleDescription || "vehiculo";
  const techLine = assistance.assignedTechName
    ? `Operario asignado: ${assistance.assignedTechName}.\n`
    : "";

  return (
    `Hola ${customerName},\n\n` +
    `Tu asistencia de Mobilink para ${plate} esta registrada.\n` +
    techLine +
    `Puedes seguir el estado aqui:\n${trackingUrl}\n\n` +
    `Gracias.`
  );
}

async function sendRoadsideTrackingWhatsApp(
  req: express.Request,
  assistance: any,
  preferredBaseUrl?: unknown
) {
  const customerPhone = String(assistance.customerPhone || "").trim();

  if (!customerPhone) {
    throw new Error("La asistencia no tiene telefono de cliente.");
  }

  const trackingUrl = buildRoadsideTrackingUrl(
    req,
    assistance,
    preferredBaseUrl
  );

  const contentSid = String(
    process.env.TWILIO_ROADSIDE_CONTENT_SID || ""
  ).trim();

  // URL de callback para que Twilio nos informe de entregado/leído
  const statusCallback = `${getPublicAppBaseUrl(req, preferredBaseUrl)}/api/whatsapp/status`;

  if (contentSid) {
    return twilioClient.messages.create({
      from: getWhatsAppFromNumber(),
      to: `whatsapp:${normalizeSpanishPhone(customerPhone)}`,
      contentSid,
      contentVariables: JSON.stringify({
        "1": assistance.customerName || "cliente",
        "2": assistance.plate || assistance.vehicleDescription || "vehiculo",
        "3": trackingUrl,
        "4": assistance.assignedTechName || "-",
      }),
      statusCallback,
    });
  }

  return twilioClient.messages.create({
    from: getWhatsAppFromNumber(),
    to: `whatsapp:${normalizeSpanishPhone(customerPhone)}`,
    body: buildRoadsideTrackingMessage(assistance, trackingUrl),
    statusCallback,
  });
}

async function getFcmAccessToken(): Promise<string | null> {
  try {
    const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!serviceAccountJson) return null;
    const { GoogleAuth } = await import("google-auth-library");
    const auth = new GoogleAuth({
      credentials: JSON.parse(serviceAccountJson),
      scopes: ["https://www.googleapis.com/auth/firebase.messaging"],
    });
    const client = await auth.getClient();
    const tokenResponse = await client.getAccessToken();
    return tokenResponse.token ?? null;
  } catch (error) {
    console.error("getFcmAccessToken error:", error);
    return null;
  }
}

async function sendFcmNotification(techName: string, title: string, body: string) {
  try {
    const result = await db.query(
      `SELECT "fcmToken" FROM techs WHERE name = $1 LIMIT 1`,
      [techName]
    );
    const token = result.rows[0]?.fcmToken;
    if (!token) return;

    const accessToken = await getFcmAccessToken();
    if (!accessToken) return;

    const projectId = "sea-tarragona";
    await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        message: {
          token,
          notification: { title, body },
          android: { priority: "high" },
        },
      }),
    });
  } catch (error) {
    console.error("sendFcmNotification error:", error);
  }
}

/**
 * Aviso push a la app del TALLER (no a la de Assist: va a "tallerFcmToken").
 * Solo identificadores en `data`; la app descarga el detalle con su sesión.
 * Nunca lanza: si el técnico no tiene la app con avisos, la verá al abrirla.
 */
async function avisarAppTaller(
  techName: string,
  title: string,
  body: string,
  data: Record<string, string>,
  urgente = false
) {
  try {
    const r = await db.query(`SELECT "tallerFcmToken" FROM techs WHERE name = $1 LIMIT 1`, [techName]);
    const token = r.rows[0]?.tallerFcmToken;
    if (!token) return;
    const accessToken = await getFcmAccessToken();
    if (!accessToken) return;
    await fetch(`https://fcm.googleapis.com/v1/projects/sea-tarragona/messages:send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({
        message: {
          token,
          notification: { title, body },
          data,
          android: { priority: "high", notification: { sound: "default", channel_id: urgente ? "urgente" : "avisos" } },
          apns: { payload: { aps: { sound: "default", "interruption-level": urgente ? "time-sensitive" : "active" } } },
        },
      }),
    });
  } catch (e) {
    console.warn("avisarAppTaller error:", (e as any)?.message ?? e);
  }
}

/** Avisa de «trabajo nuevo» a quien acaba de entrar en un trabajo activo. */
function avisarTrabajoNuevo(antes: any | null, despues: any) {
  const nuevos = nuevosEnTrabajo(
    antes ? { status: antes.status, assignedNames: nombresDe(antes.assignedNames) } : null,
    { status: despues.status, assignedNames: nombresDe(despues.assignedNames) }
  );
  if (nuevos.length === 0) return;
  const ahora = Date.now();
  for (const nombre of nuevos) {
    // Queda apuntado para que la oficina vea si lo ha visto, y para repetir
    // el aviso si no (vigilarAvisosTrabajo).
    void db
      .query(
        `INSERT INTO avisos_trabajo ("jobId", "techName", "avisadoAtMs", "vistoAtMs", reenvios, "ultimoAvisoAtMs")
         VALUES ($1, $2, $3, NULL, 0, $3)
         ON CONFLICT ("jobId", "techName") DO UPDATE
           SET "avisadoAtMs" = $3, "vistoAtMs" = NULL, reenvios = 0, "ultimoAvisoAtMs" = $3`,
        [Number(despues.id), nombre, ahora]
      )
      .catch((e) => console.warn("avisos_trabajo insert:", (e as any)?.message ?? e));
    pushTrabajoNuevo(despues, nombre, false);
  }
}

/** El push de «trabajo nuevo» (urgente: suena como alarma). */
function pushTrabajoNuevo(trabajo: any, nombre: string, repetido: boolean) {
  const todos = nombresDe(trabajo.assignedNames);
  const operacion = String(trabajo.quickEntryLabel || trabajo.template || "Trabajo").trim();
  const papel = todos[0] === nombre ? "Responsable" : "Apoyo";
  void avisarAppTaller(
    nombre,
    `🔧 TRABAJO NUEVO · ${trabajo.plate}`,
    `${repetido ? "Sigue sin ver · " : ""}${operacion} · ${papel}`,
    { type: "trabajo_nuevo", jobId: String(trabajo.id) },
    true
  );
}

function filaAviso(r: any): AvisoTrabajo {
  return {
    jobId: Number(r.jobId),
    techName: String(r.techName),
    avisadoAtMs: Number(r.avisadoAtMs),
    vistoAtMs: r.vistoAtMs != null ? Number(r.vistoAtMs) : null,
    reenvios: Number(r.reenvios ?? 0),
    ultimoAvisoAtMs: Number(r.ultimoAvisoAtMs),
    tieneApp: tieneAppTaller(r.tallerFcmToken, r.tallerAppVistoAtMs, Date.now()),
  };
}

/*
 * Si el técnico no ha pulsado «Ver la tarea», se le repite el aviso cada
 * 2 minutos, hasta 5 veces, mientras siga en el trabajo activo. La regla está
 * en src/modules/avisoTrabajo.ts (debeReavisar).
 */
let vigilarAvisosRunning = false;
async function vigilarAvisosTrabajo() {
  if (vigilarAvisosRunning) return;
  vigilarAvisosRunning = true;
  try {
    const r = await db.query(
      `SELECT a.*, j.status, j."assignedNames", j.plate, j."quickEntryLabel", j.template, j.id,
              t."tallerFcmToken", t."tallerAppVistoAtMs"
         FROM avisos_trabajo a JOIN jobs j ON j.id = a."jobId"
         LEFT JOIN techs t ON t.name = a."techName"
        WHERE a."vistoAtMs" IS NULL AND j.status = 'activo' AND a."avisadoAtMs" > $1`,
      [Date.now() - 6 * 60 * 60 * 1000]
    );
    const ahora = Date.now();
    for (const row of r.rows) {
      const aviso = filaAviso(row);
      if (!debeReavisar(aviso, ahora, { status: row.status, assignedNames: nombresDe(row.assignedNames) })) continue;
      await db.query(
        `UPDATE avisos_trabajo SET reenvios = reenvios + 1, "ultimoAvisoAtMs" = $3 WHERE "jobId" = $1 AND "techName" = $2`,
        [aviso.jobId, aviso.techName, ahora]
      );
      pushTrabajoNuevo(row, aviso.techName, true);
    }
  } catch (e) {
    console.warn("vigilarAvisosTrabajo error:", (e as any)?.message ?? e);
  } finally {
    vigilarAvisosRunning = false;
  }
}
setInterval(() => void vigilarAvisosTrabajo(), 60 * 1000);

async function sendRoadsideStatusWhatsApp(
  assistance: any,
  status: string,
  extra?: { etaMinutos?: number | null; etaKm?: string | null; trackingUrl?: string; reportUrl?: string }
) {
  const customerPhone = String(assistance.customerPhone || "").trim();
  if (!customerPhone) return { status: "skipped", reason: "no_phone" };
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) return { status: "skipped", reason: "no_twilio_credentials" };

  const name = assistance.customerName || "cliente";
  const tech = assistance.assignedTechName || "nuestro operario";
  const plate = assistance.plate || "tu vehículo";
  const to = `whatsapp:${normalizeSpanishPhone(customerPhone)}`;
  const from = getWhatsAppFromNumber();

  // ── asignada ────────────────────────────────────────────────────────────────
  if (status === "asignada") {
    const templateSid = String(process.env.TWILIO_TEMPLATE_ASIGNADA || "").trim();
    if (!templateSid) return { status: "skipped", reason: "no_template_asignada" };
    try {
      await twilioClient.messages.create({
        from,
        to,
        contentSid: templateSid,
        contentVariables: JSON.stringify({ "1": name, "2": plate, "3": tech }),
      });
      console.log(`[WhatsApp] asignada enviado → ${customerPhone} asistencia#${assistance.id}`);
      return { status: "sent" };
    } catch (err: any) {
      console.error(`[WhatsApp] asignada error asistencia#${assistance.id}:`, err.message);
      return { status: "error", reason: err.message };
    }
  }

  // ── en_camino ───────────────────────────────────────────────────────────────
  if (status === "en_camino") {
    const templateSid = String(
      process.env.TWILIO_TEMPLATE_EN_CAMINO || process.env.TWILIO_ROADSIDE_CONTENT_SID || ""
    ).trim();
    if (!templateSid) return { status: "skipped", reason: "no_template_en_camino" };
    if (!extra?.trackingUrl) return { status: "skipped", reason: "no_tracking_url" };
    try {
      await twilioClient.messages.create({
        from,
        to,
        contentSid: templateSid,
        contentVariables: JSON.stringify({
          "1": name,
          "2": plate,
          "3": extra.trackingUrl,
          "4": tech,
        }),
      });
      console.log(`[WhatsApp] en_camino enviado → ${customerPhone} asistencia#${assistance.id} url=${extra.trackingUrl}`);
      return { status: "sent" };
    } catch (err: any) {
      console.error(`[WhatsApp] en_camino error asistencia#${assistance.id}:`, err.message);
      return { status: "error", reason: err.message };
    }
  }

  // ── finalizada ──────────────────────────────────────────────────────────────
  if (status === "finalizada") {
    const templateSid = String(process.env.TWILIO_TEMPLATE_FINALIZADA || "").trim();
    if (!templateSid) return { status: "skipped", reason: "no_template_finalizada" };
    if (!extra?.reportUrl) return { status: "skipped", reason: "no_report_url" };
    try {
      await twilioClient.messages.create({
        from,
        to,
        contentSid: templateSid,
        contentVariables: JSON.stringify({ "1": name, "2": plate, "3": extra.reportUrl }),
      });
      console.log(`[WhatsApp] finalizada enviado → ${customerPhone} asistencia#${assistance.id} url=${extra.reportUrl}`);
      return { status: "sent" };
    } catch (err: any) {
      console.error(`[WhatsApp] finalizada error asistencia#${assistance.id}:`, err.message);
      return { status: "error", reason: err.message };
    }
  }

  return { status: "skipped", reason: "no_message_for_status" };
}

async function calcularETA(
  origen: { lat: number; lng: number },
  destino: { lat: number; lng: number }
): Promise<{ minutos: number; kilometros: string; ruta: Punto[] }> {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) throw new Error("GOOGLE_MAPS_API_KEY no configurada");

  const url = "https://routes.googleapis.com/directions/v2:computeRoutes";

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      // El trazado viene en la misma consulta: es la línea azul del mapa de seguimiento.
      "X-Goog-FieldMask": "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline",
    },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: origen.lat, longitude: origen.lng } } },
      destination: { location: { latLng: { latitude: destino.lat, longitude: destino.lng } } },
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_AWARE",
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Error Google Routes API: ${response.status} ${text}`);
  }

  const data = await jsonAjeno(response);
  const ruta = data.routes?.[0];
  if (!ruta) throw new Error("No se encontró ruta entre los puntos indicados");

  const segundos = parseInt(String(ruta.duration).replace("s", ""), 10);
  const minutos = Math.round(segundos / 60);
  const kilometros = (ruta.distanceMeters / 1000).toFixed(1);

  const trazado = reducirPuntos(decodificarPolyline(ruta0Polyline(ruta)), 400);

  return { minutos, kilometros, ruta: trazado };
}

function ruta0Polyline(ruta: any): string | null {
  return typeof ruta?.polyline?.encodedPolyline === "string" ? ruta.polyline.encodedPolyline : null;
}

/*
 * El recorrido hecho desde que la furgoneta salió del taller (gris punteado en
 * el mapa de seguimiento). Webfleet si hay furgoneta; si no, la tablet.
 * Se guarda un minuto: la página del cliente se refresca cada 20 s y cada
 * espectador pediría el rastro entero a Webfleet.
 */
const cacheRecorridoHecho = new Map<string, { atMs: number; puntos: Punto[] }>();
async function recorridoHecho(
  clave: string,
  webfleetVehicleId: string | null | undefined,
  desdeMs: number,
  deLaTablet: () => Promise<{ lat: number; lng: number }[]>
): Promise<Punto[]> {
  const ahora = Date.now();
  const guardado = cacheRecorridoHecho.get(clave);
  if (guardado && ahora - guardado.atMs < 60_000) return guardado.puntos;
  // Nunca más de un día hacia atrás.
  const desde = Math.max(desdeMs, ahora - 24 * 3600_000);
  let pts: { lat: number; lng: number }[] = [];
  if (webfleetVehicleId) {
    pts = await getWebfleetTracks(String(webfleetVehicleId), desde, ahora).catch(() => []);
  }
  if (pts.length < 2) pts = await deLaTablet().catch(() => []);
  const puntos = reducirPuntos(pts.map((p) => [Number(p.lat), Number(p.lng)] as Punto), 500);
  cacheRecorridoHecho.set(clave, { atMs: ahora, puntos });
  if (cacheRecorridoHecho.size > 300) {
    for (const [k, v] of cacheRecorridoHecho) if (ahora - v.atMs > 10 * 60_000) cacheRecorridoHecho.delete(k);
  }
  return puntos;
}

function extractLatLngFromGoogleMapsUrl(url: string): { lat: number; lng: number } | null {
  const patterns = [
    /@(-?\d+\.\d+),(-?\d+\.\d+)/,
    /[?&]q=(-?\d+\.\d+),(-?\d+\.\d+)/,
    /[?&]query=(-?\d+\.\d+),(-?\d+\.\d+)/,
  ];
  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match) {
      return { lat: Number(match[1]), lng: Number(match[2]) };
    }
  }
  return null;
}

app.post("/api/geocode", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const address = String(req.body?.address || "").trim();
    if (!address) {
      return res.status(400).json({ error: "Indica una dirección" });
    }

    if (/^https?:\/\//i.test(address)) {
      const fromUrl = extractLatLngFromGoogleMapsUrl(address);
      if (fromUrl) {
        return res.json({ ...fromUrl, formattedAddress: address });
      }
    }

    const apiKey = process.env.GOOGLE_MAPS_API_KEY;
    if (!apiKey) {
      return res.status(503).json({ error: "GOOGLE_MAPS_API_KEY no configurada" });
    }

    const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&key=${apiKey}`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Error Google Geocoding API: ${response.status}`);
    }

    const data = await jsonAjeno(response);
    if (data.status !== "OK" || !data.results?.[0]) {
      return res.status(404).json({ error: `No se encontraron coordenadas para "${address}"` });
    }

    const result = data.results[0];
    const { lat, lng } = result.geometry.location;

    res.json({ lat, lng, formattedAddress: result.formatted_address as string });
  } catch (error: any) {
    console.error("POST /api/geocode error:", error);
    res.status(500).json({ error: error?.message || "Error geocodificando dirección" });
  }
});

// Las credenciales de Webfleet se resuelven en server/tyrecontrol/webfleetCredenciales.ts,
// que es también donde están sus pruebas. El orden es: gestor de secretos de
// esa empresa → tc_webfleet_config → variables globales de entorno.

/**
 * Empresa de una petición de telemática, ya comprobada.
 *
 * Los endpoints de Webfleet reciben la empresa como parámetro y hasta ahora la
 * usaban tal cual: quien llamaba elegía con QUÉ CUENTA se consultaba. Un
 * usuario autenticado de cualquier cliente podía pedir la telemetría de otro
 * poniendo su uuid en la URL. El middleware ya dejaba disponible `req.authCtx`,
 * pero nadie lo miraba.
 *
 * Aquí se contrasta lo que pide la petición con lo que dice la sesión, usando
 * el mismo criterio que la base de datos (`tc_puede_ver_empresa`). Devuelve la
 * empresa si el acceso es legítimo, o responde y devuelve null si no lo es —de
 * modo que quien llama solo tiene que comprobar el null y salir.
 *
 * Se responde 404, no 403: confirmar «esa empresa existe pero no es tuya» ya
 * es contar algo de otro cliente.
 */
async function empresaTelematicaAutorizada(
  req: express.Request,
  res: express.Response,
): Promise<string | null> {
  const empresa = String(req.query.empresa || "");
  if (!empresa) {
    res.status(400).json({ error: "Falta el parámetro empresa" });
    return null;
  }
  if (!(await puedeVerEmpresaTc(req, empresa))) {
    res.status(404).json({ error: "Empresa no encontrada" });
    return null;
  }
  return empresa;
}

// buildWebfleetRequest vive en server/tyrecontrol/webfleetCredenciales.ts,
// junto a la resolución de credenciales y con sus pruebas.

const STOPPED_SPEED_THRESHOLD_KMH = 3;

async function getWebfleetVehiclePosition(vehicleId: string): Promise<{
  lat: number;
  lng: number;
  vehicleId: string;
  timestamp?: string;
  speedKmh: number | null;
  moving: boolean | null;
}> {
  const { url, headers } = buildWebfleetRequest("showObjectReportExtern", { objectno: vehicleId });
  const response = await fetch(url, { headers });

  if (!response.ok) throw new Error(`Webfleet error HTTP ${response.status}`);

  const data = await jsonAjeno(response);
  if (data?.errorCode) throw new Error(`Webfleet error ${data.errorCode}: ${data.errorMsg}`);

  const vehicles = Array.isArray(data) ? data : data?.data ?? [];
  const vehicle = vehicles.find((v: any) => String(v.objectno) === String(vehicleId));

  if (!vehicle) throw new Error(`Vehículo ${vehicleId} no encontrado en Webfleet`);

  // Webfleet devuelve posición en milésimas de grado
  const lat = Number(vehicle.latitude_mdeg) / 1_000_000;
  const lng = Number(vehicle.longitude_mdeg) / 1_000_000;

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new Error(`Posición inválida para vehículo ${vehicleId}`);
  }

  const rawSpeed = Number(vehicle.speed);
  const speedKmh = Number.isFinite(rawSpeed) ? rawSpeed : null;
  const moving = speedKmh != null ? speedKmh >= STOPPED_SPEED_THRESHOLD_KMH : null;

  return {
    lat,
    lng,
    vehicleId,
    timestamp: vehicle.pos_time ?? undefined,
    speedKmh,
    moving,
  };
}

/*
 * La posición de la furgoneta de una asistencia con doble fuente: Webfleet y,
 * si falla o va con retraso, la tablet del operario. La regla está en
 * `core/posicionDoble.ts`. Recibe la fila tal cual sale de la base.
 */
async function posicionDeAsistencia(row: any): Promise<
  (PosicionElegida & { speedKmh: number | null; moving: boolean | null }) | null
> {
  const ahora = Date.now();
  let furgoneta: { lat: number; lng: number; atMs: number } | null = null;
  let speedKmh: number | null = null;
  let moving: boolean | null = null;
  if (row?.webfleetVehicleId) {
    try {
      const pos = await getWebfleetVehiclePosition(String(row.webfleetVehicleId));
      furgoneta = { lat: pos.lat, lng: pos.lng, atMs: horaWebfleet(pos.timestamp, ahora) };
      speedKmh = pos.speedKmh;
      moving = pos.moving;
    } catch (err: any) {
      console.warn(`Webfleet sin posición para asistencia #${row.id}: ${err?.message ?? err}`);
    }
  }
  /*
   * La tablet, de dos sitios: lo que mandó a ESTA asistencia y la última
   * posición de la tablet del operario asignado (la del Mapa flota). La
   * segunda hace falta porque, si la asistencia se pone «En camino» desde el
   * panel, la tablet no se entera hasta que el operario refresca su lista, y
   * mientras tanto manda su posición a la ruta general, no a la asistencia.
   */
  const tLat = normalizeNullableNumber(row?.tabletLat);
  const tLng = normalizeNullableNumber(row?.tabletLng);
  let tablet =
    tLat != null && tLng != null && row?.tabletLocationAtMs != null
      ? { lat: tLat, lng: tLng, atMs: Number(row.tabletLocationAtMs) }
      : null;
  if (row?.assignedTechName) {
    try {
      const deLaTablet = await ultimaPosicionTablet(String(row.assignedTechName));
      if (deLaTablet && (!tablet || deLaTablet.atMs > tablet.atMs)) tablet = deLaTablet;
    } catch (err: any) {
      console.warn(`Sin posición de tablet para ${row.assignedTechName}: ${err?.message ?? err}`);
    }
  }

  const elegida = elegirPosicion({ furgoneta, tablet, ahoraMs: ahora });
  if (!elegida) return null;
  // Velocidad y «en marcha» solo los da Webfleet.
  return elegida.fuente === "furgoneta"
    ? { ...elegida, speedKmh, moving }
    : { ...elegida, speedKmh: null, moving: null };
}

// ── Webfleet: viajes y recorrido para informe de seguimiento ──────────────────
function webfleetRange(fromMs: number, toMs: number): Record<string, string> {
  return {
    range_pattern: "ud",
    rangefrom_string: new Date(fromMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
    rangeto_string: new Date(toMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
}

type WebfleetTrip = {
  start_time: string; end_time: string;
  start_latitude: number; start_longitude: number;
  end_latitude: number; end_longitude: number;
  start_postext?: string; end_postext?: string;
  distance: number; duration: number; idle_time?: number;
  avg_speed?: number; max_speed?: number; drivername?: string;
};

async function getWebfleetTrips(objectno: string, fromMs: number, toMs: number): Promise<WebfleetTrip[]> {
  const { url, headers } = buildWebfleetRequest("showTripReportExtern", { objectno, ...webfleetRange(fromMs, toMs) });
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Webfleet trips HTTP ${r.status}`);
  const data = await jsonAjeno(r);
  if (data?.errorCode) throw new Error(`Webfleet ${data.errorCode}: ${data.errorMsg}`);
  const trips = (Array.isArray(data) ? data : []) as WebfleetTrip[];
  return trips.sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());
}

async function getWebfleetTracks(objectno: string, fromMs: number, toMs: number): Promise<{ lat: number; lng: number }[]> {
  const { url, headers } = buildWebfleetRequest("showTracks", { objectno, ...webfleetRange(fromMs, toMs) });
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Webfleet tracks HTTP ${r.status}`);
  const data = await jsonAjeno(r);
  if (data?.errorCode) throw new Error(`Webfleet ${data.errorCode}: ${data.errorMsg}`);
  const pts = (Array.isArray(data) ? data : []) as any[];
  return pts
    .map((p) => ({ lat: Number(p.latitude) / 1_000_000, lng: Number(p.longitude) / 1_000_000 }))
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && (p.lat !== 0 || p.lng !== 0));
}

// Paradas = huecos entre el fin de un viaje y el inicio del siguiente (umbral en segundos)

function fmtDuration(sec: number): string {
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)}h ${m % 60}min`;
}

function getJobOperationLabel(job: any) {
  return (
    job.quickEntryLabel ||
    job.template ||
    job.area ||
    "trabajo de taller"
  );
}

async function sendJobFinishedWhatsApp(job: any) {
  const customerPhone = String(job.customerPhone || "").trim();

  if (!customerPhone) {
    return { status: "skipped", reason: "missing_phone" };
  }

  if (job.finishedWhatsappSentAtMs) {
    return {
      status: "skipped",
      reason: "already_sent",
      sentAtMs: job.finishedWhatsappSentAtMs,
      sid: job.finishedWhatsappSid ?? null,
    };
  }

  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) {
    return { status: "skipped", reason: "missing_twilio_credentials" };
  }

  const contentSid = String(
    process.env.TWILIO_JOB_FINISHED_CONTENT_SID || ""
  ).trim();

  if (!contentSid) {
    return { status: "skipped", reason: "missing_job_finished_template" };
  }

  const message = await twilioClient.messages.create({
    from: getWhatsAppFromNumber(),
    to: `whatsapp:${normalizeSpanishPhone(customerPhone)}`,
    contentSid,
    contentVariables: JSON.stringify({
      "1": job.customerName || "cliente",
      "2": job.plate || "-",
      "3": getJobOperationLabel(job),
    }),
  });

  const sentAtMs = Date.now();

  await db.query(
    `
      UPDATE jobs
      SET
        "finishedWhatsappSentAtMs" = $1,
        "finishedWhatsappSid" = $2
      WHERE id = $3
    `,
    [sentAtMs, message.sid, job.id]
  );

  return { status: "sent", sentAtMs, sid: message.sid };
}

function normalizeQuickTemplateRow(t: any) {
  const rawMinutes = t.standardMinutes ?? t.standardminutes ?? null;
  const rawUnitMinutes = t.unitMinutes ?? t.unitminutes ?? null;
  const rawUnitPrice = t.unitPrice ?? t.unitprice ?? null;

  const standardMinutes =
    rawMinutes == null || rawMinutes === "" ? null : Number(rawMinutes);

  const unitMinutes =
    rawUnitMinutes == null || rawUnitMinutes === ""
      ? null
      : Number(rawUnitMinutes);

  const unitPrice =
    rawUnitPrice == null || rawUnitPrice === "" ? null : Number(rawUnitPrice);

  const usesQuantity =
    t.usesQuantity === true ||
    t.usesQuantity === "true" ||
    t.usesquantity === true ||
    t.usesquantity === "true";

  return {
    ...t,
    allowedTechs: safeJsonParse(t.allowedTechs, []),
    priorityOrder: safeJsonParse(t.priorityOrder, []),
    standardMinutes: Number.isFinite(standardMinutes)
      ? standardMinutes
      : null,
    usesQuantity,
    unitMinutes: Number.isFinite(unitMinutes) ? unitMinutes : null,
    unitPrice: Number.isFinite(unitPrice) ? unitPrice : null,
  };
}

/* =========================================================
   PATHS / UPLOADS
========================================================= */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const uploadsDir = path.join(__dirname, "uploads");

if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

/* =========================================================
   MIDDLEWARE
========================================================= */

app.use(cors());
app.use(express.json({ limit: "10mb" }));
function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  const expectedToken = process.env.ADMIN_TOKEN;
  const token = String(req.headers["x-admin-token"] ?? req.query?.token ?? "");

  if (!expectedToken) {
    return res.status(500).json({
      error: "ADMIN_TOKEN no está configurado",
    });
  }

  if (!token || !safeEquals(token, expectedToken)) {
    return res.status(401).json({
      error: "No autorizado",
    });
  }

  next();
}
type UserRole = "admin" | "supervisor" | "pantallas" | "tv75";

function getRoleFromRequest(req: express.Request): UserRole | null {
  const rawToken = String(req.headers["x-admin-token"] ?? req.query?.token ?? "");
  // La cabecera puede venir codificada (contraseñas con acentos/símbolos no caben crudas en headers HTTP)
  let token = rawToken;
  try { token = decodeURIComponent(rawToken); } catch { token = rawToken; }

  /*
   * Comparación en tiempo constante.
   *
   * `===` sobre cadenas corta en el primer carácter distinto, así que el tiempo
   * de respuesta filtra cuánto prefijo se ha acertado. Sobre una red es ruidoso
   * y hacen falta muchas medidas, pero estas cuatro contraseñas son compartidas,
   * no caducan y dan acceso al panel entero: no es el sitio donde ahorrar cuatro
   * líneas. `safeEquals` ya existía en core/credentials.ts para esto.
   */
  if (token) {
    if (process.env.ADMIN_PASSWORD && safeEquals(token, process.env.ADMIN_PASSWORD)) {
      return "admin";
    }
    if (process.env.SUPERVISOR_PASSWORD && safeEquals(token, process.env.SUPERVISOR_PASSWORD)) {
      return "supervisor";
    }
    if (process.env.SCREENS_PASSWORD && safeEquals(token, process.env.SCREENS_PASSWORD)) {
      return "pantallas";
    }
    if (process.env.TV75_PASSWORD && safeEquals(token, process.env.TV75_PASSWORD)) {
      return "tv75";
    }
  }
  return null;
}

/* =========================================================
   CREDENCIAL MÍNIMA — sustituye a protectWhenStrict
========================================================= */

type FamiliaCredencial = "sesion" | "operario" | "panel-legacy" | "ninguna";

/**
 * Qué credencial VÁLIDA trae la petición, si trae alguna.
 *
 * No decide permisos: solo si quien llama se ha identificado de alguna de las
 * formas que los clientes usan hoy. Se prueban en orden de coste creciente y se
 * para en la primera que cuadra.
 */
async function familiaCredencial(req: express.Request): Promise<FamiliaCredencial> {
  const auth = String(req.headers.authorization || "");
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (bearer) {
    try {
      if (await resolveAuthContext(bearer)) return "sesion";
    } catch (e) {
      console.error("familiaCredencial (bearer):", e);
    }
  }

  if (
    req.headers["x-roadside-operator-code"] ||
    req.headers["x-operator-pin"] ||
    req.headers["x-presencia-pin"]
  ) {
    try {
      if (await getTallerOperatorFromRequest(req)) return "operario";
    } catch (e) {
      console.error("familiaCredencial (operario):", e);
    }
    const empleado = String(req.headers["x-presencia-employee"] || "").trim();
    const pinPresencia = String(req.headers["x-presencia-pin"] || "").trim();
    if (empleado && pinPresencia) {
      try {
        if (await verificarPinPresencia(empleado, pinPresencia)) return "operario";
      } catch (e) {
        console.error("familiaCredencial (presencia):", e);
      }
    }
  }

  if (req.headers["x-admin-token"] || (req.query && (req.query as any).token)) {
    try {
      if (await getRoleFromRequestAsync(req)) return "panel-legacy";
    } catch (e) {
      console.error("familiaCredencial (panel):", e);
    }
  }

  return "ninguna";
}

/**
 * Exige que la petición traiga ALGUNA credencial válida.
 *
 * ── Qué sustituye y por qué así ─────────────────────────────────────────────
 *
 * Estas rutas iban envueltas en `exigirCredencial(...)`, que solo aplica sus
 * guards cuando `AUTH_MODE=strict`. `AUTH_MODE` no está definido en ningún
 * sitio —ni en render.yaml, ni en .env.example— así que valía `dual` y la
 * función era un `next()` pelado: cincuenta rutas contestaban a cualquiera sin
 * credencial. Entre ellas, el listado completo de asistencias con nombre,
 * teléfono, matrícula y ubicación de los clientes, el borrado de trabajos, la
 * agenda, el envío de WhatsApp y las llamadas a la IA.
 *
 * Lo evidente sería poner `AUTH_MODE=strict` y ya. No se hace, y conviene que
 * quede escrito: `strict` cambia de golpe el comportamiento de las cincuenta y,
 * sobre todo, ROMPE las subidas multipart de las APKs, que mandan solo las
 * cabeceras de operario y no el Bearer (flutter_app/lib/services/api_service.dart
 * y taller_app, en las rutas de `scan-plate` y de ficheros). Eso obliga a
 * publicar cinco APKs antes de poder cerrar el agujero.
 *
 * Así que esto exige lo que los clientes YA envían: sesión unificada, cabeceras
 * de operario o token de panel clásico. Quien no manda nada se queda fuera; quien
 * manda algo válido sigue trabajando exactamente igual. No es el destino final
 * —el permiso fino llega con el RBAC—, es cerrar la puerta que estaba abierta
 * sin depender de una release de las apps.
 *
 * En `AUTH_MODE=strict` se comporta como antes y aplica los guards de verdad.
 *
 * Estado: RECHAZA. El commit que introdujo la función solo avisaba en el log.
 */
function exigirCredencial(...handlers: express.RequestHandler[]): express.RequestHandler {
  return (req, res, next) => {
    if (getAuthMode() === "strict") {
      let i = 0;
      const run = (err?: unknown) => {
        if (err) return next(err as any);
        const h = handlers[i++];
        if (!h) return next();
        h(req, res, run);
      };
      return run();
    }

    void (async () => {
      const familia = await familiaCredencial(req);
      if (familia === "ninguna") {
        /*
         * Se rechaza. El log queda igual de explícito que en observación,
         * porque es lo único que va a decir qué cliente se ha quedado fuera si
         * alguien no estaba inventariado.
         *
         * Este rechazo es un commit aparte del que introdujo la función: si
         * apareciera un consumidor legítimo que no manda credencial, se
         * revierte solo este y se vuelve a observación sin perder el resto.
         */
        console.warn(
          `[credencial] RECHAZADA sin credencial válida: ${req.method} ${req.path}` +
            ` (ua=${String(req.headers["user-agent"] || "?").slice(0, 60)})`
        );
        return res.status(401).json({ error: "No autorizado" });
      }
      next();
    })().catch((error) => {
      console.error("exigirCredencial error:", error);
      res.status(500).json({ error: "Error de autorización" });
    });
  };
}

/* =========================================================
   FRENO DE LOGIN
========================================================= */

type AmbitosLogin = { tipo: string; identidad: string; ip: string };

/**
 * Comprueba el freno antes de un intento de login. Devuelve los ámbitos para
 * apuntar después el resultado, o `null` si ya se ha contestado con un 429.
 *
 * Los ocho endpoints de login del servidor no tenían ningún límite. Con PINs de
 * cuatro dígitos y las listas de nombres de empleado abiertas, recorrer las diez
 * mil combinaciones de una persona era cuestión de minutos.
 */
async function frenoLogin(
  req: express.Request,
  res: express.Response,
  tipo: string,
  identidad: string
): Promise<AmbitosLogin | null> {
  const ambitos: AmbitosLogin = {
    tipo,
    identidad: String(identidad || "(sin-identidad)").toLowerCase(),
    ip: String(req.ip || ""),
  };
  const veredicto = await comprobarIntento(ambitos);
  if (!veredicto.permitido) {
    console.warn(`[login] bloqueado ${tipo} identidad=${ambitos.identidad} ip=${ambitos.ip}`);
    res
      .status(429)
      .json({ error: `Demasiados intentos. Vuelve a probar en ${veredicto.reintentarEnS} s.` });
    return null;
  }
  return ambitos;
}

function normalizeRoadsideOperatorCodeRow(row: any, includeCode = true) {
  const code = String(row.roadsideOperatorCode || "").trim();

  return {
    techName: row.name ?? "",
    code: includeCode ? code : "",
    hasCustomCode: Boolean(code),
  };
}

async function getExpectedRoadsideOperatorCode(techName: string) {
  const result = await db.query(
    `
      SELECT name, "roadsideOperatorCode"
      FROM techs
      WHERE name = $1
      LIMIT 1
    `,
    [techName]
  );

  if (result.rows.length === 0) {
    return null;
  }

  return String(result.rows[0].roadsideOperatorCode || "").trim();
}

async function getRoadsideOperatorFromRequest(req: express.Request) {
  const techNameRaw = String(req.headers["x-roadside-operator-name"] ?? "").trim();
  // La APK envía el nombre codificado (las cabeceras HTTP no admiten acentos)
  let techName = techNameRaw;
  try { techName = decodeURIComponent(techNameRaw); } catch { /* nombre sin codificar (APK antigua) */ }
  const code = String(req.headers["x-roadside-operator-code"] ?? "").trim();
  const expectedCode = await getExpectedRoadsideOperatorCode(techName);

  if (!techName || !code || !expectedCode || !safeEquals(code, expectedCode)) {
    return null;
  }

  return {
    techName,
  };
}

/**
 * Multi-taller: resuelve el usuario del PANEL WEB (login del hub, Supabase) y
 * su taller para aislar las asistencias. Best-effort: si no hay token válido
 * devuelve null (y el llamante decide el comportamiento de compatibilidad).
 *   - esAdmin: superadmin de plataforma O admin de asistencias (assist_panel_users).
 *   - tallerId: taller fijo del usuario (si no es admin).
 */
type AssistPanelUser = {
  userId: string;
  username: string | null;
  esAdmin: boolean;
  tallerId: number | null;
};
async function getAssistPanelUser(req: express.Request): Promise<AssistPanelUser | null> {
  const auth = String(req.headers.authorization || "");
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return null;
  let ctx;
  try {
    ctx = await resolveAuthContext(token);
  } catch {
    return null;
  }
  if (!ctx) return null;
  let tallerId: number | null = null;
  let esAdminPanel = false;
  try {
    const r = await db.query(
      `SELECT "tallerId", "esAdmin" FROM assist_panel_users WHERE "userId" = $1`,
      [ctx.userId]
    );
    if (r.rows.length) {
      tallerId = r.rows[0].tallerId != null ? Number(r.rows[0].tallerId) : null;
      esAdminPanel = r.rows[0].esAdmin === true;
    }
  } catch { /* tabla aún no migrada: tratamos como sin config */ }
  return {
    userId: ctx.userId,
    username: ctx.username ?? null,
    esAdmin: ctx.esSuperadmin === true || esAdminPanel,
    tallerId,
  };
}

/**
 * Credenciales válidas para la APK de taller (WorkPlanner Taller).
 *
 * Un técnico de taller puede identificarse de dos formas históricas:
 *   · código de operario (techs.roadsideOperatorCode) — lo que usaba la APK
 *   · PIN de taller      (techs.workshopPin)          — lo que usa /operario/taller
 *
 * Se aceptan las dos: exigir solo la primera dejaba fuera de la app a los
 * técnicos que únicamente tienen PIN, que son la mayoría de los de taller.
 * Los endpoints de asistencias en carretera siguen pidiendo el código, para no
 * ampliar por la puerta de atrás quién puede tocar una asistencia.
 */
async function getTallerOperatorFromRequest(req: express.Request) {
  return (
    (await getRoadsideOperatorFromRequest(req)) ??
    (await getWorkshopOperatorFromRequest(req))
  );
}

function requireTallerOperator(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  void (async () => {
    const operator = await getTallerOperatorFromRequest(req);

    if (!operator) {
      return res.status(401).json({ error: "Operario no autorizado" });
    }

    (req as any).roadsideOperator = operator;
    next();
  })().catch((error) => {
    console.error("requireTallerOperator error:", error);
    res.status(500).json({ error: "Error validando operario" });
  });
}

function requireRoadsideOperator(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  void (async () => {
    const operator = await getRoadsideOperatorFromRequest(req);

    if (!operator) {
      return res.status(401).json({
        error: "Operario no autorizado",
      });
    }

    (req as any).roadsideOperator = operator;
    next();
  })().catch((error) => {
    console.error("requireRoadsideOperator error:", error);
    res.status(500).json({ error: "Error validando operario" });
  });
}

app.use((req, _res, next) => {
  /*
   * `req.path`, no `req.url`: la URL lleva la cadena de consulta, y ahí
   * viajaban el token de admin (`?token=`) y la contraseña de backup
   * (`?password=`). Cada petición del panel escribía una contraseña en los logs
   * de Render, que se quedan guardados y los lee cualquiera con acceso al
   * panel de control.
   */
  console.log(`[REQ] ${req.method} ${req.path}`);
  next();
});

app.use("/uploads", express.static(uploadsDir));

/* =========================================================
   MULTER
========================================================= */

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
  },
});

/* =========================================================
   BASIC
========================================================= */


/*
 * La versión del `package.json`, leída UNA vez al arrancar.
 *
 * Es la misma que el navegador enseña en la cabecera —de ahí sale
 * `__APP_VERSION__` al compilar—, así que sirve para lo mismo desde fuera: si
 * el número que devuelve el servidor no es el que se acaba de publicar, el
 * despliegue no ha entrado todavía y «sigue sin funcionar» es una caché o un
 * build viejo, no un fallo.
 *
 * Se lee al arrancar y no en cada petición porque a /api/health le pega el
 * comprobador de salud cada pocos segundos, y eso serían miles de lecturas de
 * disco al día para un fichero que no cambia sin reiniciar el proceso.
 */
const VERSION_APP: string | null = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).version;
  } catch {
    // Sin package.json a mano el servidor sigue sirviendo: la versión es un
    // dato para diagnosticar, no una condición para estar vivo.
    return null;
  }
})();

/**
 * El commit que está corriendo ahora mismo.
 *
 * Render lo deja en `RENDER_GIT_COMMIT`. Es el único dato de versión que no
 * depende de que alguien se acuerde de subir un número a mano: si hay dudas
 * de si lo desplegado lleva un arreglo, se compara este sha con el del
 * repositorio y se acabó la conversación.
 */
const COMMIT_DESPLEGADO: string | null =
  (process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || "").slice(0, 8) ||
  null;

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, version: VERSION_APP, commit: COMMIT_DESPLEGADO });
});

// ── TyreControl: cerrar una intervención de cambio de neumático ──
// Agrupa las operaciones de la sesión, redacta un informe con IA y lo guarda.
//
// Dos modos (fase 3):
//   · Con intervencionId (APK nueva): la sesión YA existe en BD desde
//     tc_iniciar_intervencion y sus operaciones nacieron dentro. Se CIERRA
//     esa fila (cerrada_at + número de parte al cerrar), adoptando además
//     las huérfanas completadas del vehículo en la ventana — ahí siguen
//     cayendo las reparaciones en sitio de resolver incidencias.
//   · Sin él (APKs viejas): como siempre, se CREA la intervención agrupando
//     las huérfanas del vehículo desde `desde`.
app.post("/api/tyrecontrol/intervencion/cerrar", exigirCredencial(authenticate, requireModule("tyrecontrol")), async (req, res) => {
  try {
    const { vehiculoId, desde, intervencionId, montajeAntes, incidencias, imagenChasis,
      inicioAt, finAt, pausaSeg, nPausas } = req.body ?? {};
    if (!vehiculoId || !desde) return res.status(400).json({ error: "vehiculoId y desde requeridos" });

    /*
     * Quién cierra, y si puede escribir en la flota de ese vehículo. Fuera de
     * AUTH_MODE=strict `exigirCredencial` solo comprueba que haya ALGUNA
     * credencial válida y no deja `authCtx`, así que aquí se resuelve la
     * sesión a mano. La tablet y el panel mandan siempre el Bearer.
     */
    const bearerCierre = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const ctxCierre = req.authCtx ?? (bearerCierre ? await resolveAuthContext(bearerCierre) : null);
    if (!ctxCierre) return res.status(401).json({ error: "Sesión requerida para cerrar el parte" });
    const { data: vehCierre } = await supabase
      .from("tc_vehiculos").select("empresa_id").eq("id", String(vehiculoId)).maybeSingle();
    if (!vehCierre) return res.status(404).json({ error: "Vehículo no encontrado" });
    if (!(await puedeOperarEnEmpresa(ctxCierre, String((vehCierre as any).empresa_id)))) {
      console.warn(`[intervencion/cerrar] RECHAZADA: usuario ${ctxCierre.userId} sin permiso de escritura en la empresa del vehículo ${vehiculoId}`);
      return res.status(403).json({ error: "No tienes permiso para cerrar partes de esta flota" });
    }

    // La sesión abierta, si la APK la manda. Si no existe o ya está cerrada,
    // se degrada al modo clásico en vez de fallar: cerrar nunca debe dejar
    // al técnico colgado.
    let sesion: any = null;
    if (typeof intervencionId === "string" && intervencionId) {
      const { data: iv } = await supabase
        .from("tc_intervenciones")
        .select("id, numero, inicio_at, cerrada_at, vehiculo_id, empresa_id, tecnico_id")
        .eq("id", intervencionId).maybeSingle();
      if (iv && !iv.cerrada_at && iv.vehiculo_id === vehiculoId) sesion = iv;
    }

    const SELECT_OPS = "id, empresa_id, tecnico_id, neumatico_id, tipo_operacion, motivo, is_anulada, fecha_operacion, created_at, " +
      "posicion_origen:tc_posiciones_vehiculo!operaciones_neumaticos_posicion_origen_id_fkey(codigo_posicion, nombre), " +
      "posicion_destino:tc_posiciones_vehiculo!operaciones_neumaticos_posicion_destino_id_fkey(codigo_posicion, nombre), " +
      "neumatico:tc_neumaticos(marca, modelo, medida, numero_interno)";

    // Huérfanas completadas del vehículo en la ventana. En modo sesión son
    // las "rezagadas" a adoptar; en modo clásico, la sesión entera. Solo
    // trabajo HECHO: una prevista no puede colarse en el parte (fase 2).
    const { data: sueltas, error } = await supabase
      .from("operaciones_neumaticos")
      .select(SELECT_OPS)
      .eq("vehiculo_id", vehiculoId)
      .is("intervencion_id", null)
      .eq("status", "completada")
      .gte("created_at", desde)
      .order("created_at", { ascending: true });
    if (error) throw error;

    let ops: any[] = sueltas ?? [];
    if (sesion) {
      const { data: propias, error: e0 } = await supabase
        .from("operaciones_neumaticos")
        .select(SELECT_OPS)
        .eq("intervencion_id", sesion.id)
        .eq("status", "completada")
        .order("created_at", { ascending: true });
      if (e0) throw e0;
      ops = [...(propias ?? []), ...ops].sort((a: any, b: any) =>
        String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));
    }
    const activas = ops.filter((o: any) => !o.is_anulada);
    if (activas.length === 0) {
      // Sesión vacía o abandonada: se cierra sin quemar número de parte.
      if (sesion) {
        await supabase.from("tc_intervenciones")
          .update({ cerrada_at: new Date().toISOString() })
          .eq("id", sesion.id).is("cerrada_at", null);
      }
      return res.json({ id: sesion?.id ?? null, numero: sesion?.numero ?? null, resumen: "", resumen_ia: "", n: 0 });
    }

    // Resumen determinista: el MISMO generador que usa el panel
    // (resumenOperaciones.ts). Aquí había una copia incrustada de los verbos
    // que ya divergía; ver §3.4 del prompt de Intervenciones.
    const resumen = resumenOperaciones(activas as any[]).join("\n");

    // Estado del vehículo DESPUÉS: montajes actuales por posición, más la
    // última presión medida por neumático (o la objetivo del eje como
    // respaldo) y los distintivos del propio neumático (reesculturado,
    // girado, recauchutado por marca).
    const curPorPos = new Map<string, any>();
    const presPorNeu = new Map<string, number>();
    const presObjPorEje = new Map<number | null, number>();
    let marcasRecau = new Set<string>();
    try {
      const { data: md } = await supabase
        .from("tc_montajes_actuales")
        .select("posicion_id, neumatico_id, neumatico:tc_neumaticos(marca, modelo, medida, profundidad_actual_mm, reesculturado, girado_en_llanta), " +
          "posicion:tc_posiciones_vehiculo(codigo_posicion, nombre, eje, pos_x, pos_y, pos_w, pos_h)")
        .eq("vehiculo_id", vehiculoId);
      for (const r of (md ?? []) as any[]) curPorPos.set(r.posicion_id, r);

      const { data: revs } = await supabase
        .from("revisiones_neumaticos_detalle")
        .select("neumatico_id, presion_bar, created_at")
        .eq("vehiculo_id", vehiculoId)
        .order("created_at", { ascending: false })
        .limit(400);
      for (const r of (revs ?? []) as any[]) {
        if (r.neumatico_id && r.presion_bar != null && !presPorNeu.has(r.neumatico_id)) {
          presPorNeu.set(r.neumatico_id, Number(r.presion_bar));
        }
      }

      const { data: veh } = await supabase.from("tc_vehiculos").select("tipo_vehiculo_id").eq("id", vehiculoId).maybeSingle();
      if (veh?.tipo_vehiculo_id) {
        const { data: po } = await supabase
          .from("tc_presiones_objetivo")
          .select("eje, presion_objetivo_bar, vehiculo_id, tipo_vehiculo_id")
          .or(`vehiculo_id.eq.${vehiculoId},tipo_vehiculo_id.eq.${veh.tipo_vehiculo_id}`);
        // La específica de vehículo pisa a la de tipo; eje null aplica a todos.
        for (const p of (po ?? []) as any[]) {
          if (p.vehiculo_id && p.vehiculo_id !== vehiculoId) continue;
          const clave = p.eje ?? null;
          if (p.vehiculo_id === vehiculoId || !presObjPorEje.has(clave)) {
            presObjPorEje.set(clave, Number(p.presion_objetivo_bar));
          }
        }
      }

      const { data: mr } = await supabase
        .from("tc_cat_marcas_neumatico").select("nombre")
        .eq("es_recauchutado", true).eq("activo", true);
      marcasRecau = new Set((mr ?? []).map((m: any) => String(m.nombre ?? "").trim().toUpperCase()));
    } catch (e) { console.error("montaje después falló:", e); }

    const presionDe = (cur: any): number | null => {
      if (!cur) return null;
      const medida = cur.neumatico_id ? presPorNeu.get(cur.neumatico_id) : undefined;
      if (medida != null) return medida;
      const eje = cur.posicion?.eje ?? null;
      return presObjPorEje.get(eje) ?? presObjPorEje.get(null) ?? null;
    };
    const esRecau = (cur: any): boolean =>
      marcasRecau.has(String(cur?.neumatico?.marca ?? "").trim().toUpperCase());

    // El plano "después" reutiliza el esqueleto del "antes" (mismas posiciones y
    // coordenadas), sustituyendo el neumático por el actual y limpiando averías.
    let montajeDespues: any[] = [];
    if (Array.isArray(montajeAntes) && montajeAntes.length) {
      montajeDespues = (montajeAntes as any[]).map((a) => {
        const cur = curPorPos.get(a.posicion_id);
        return {
          ...a,
          marca: cur?.neumatico?.marca ?? null,
          modelo: cur?.neumatico?.modelo ?? null,
          medida: cur?.neumatico?.medida ?? null,
          mm: cur?.neumatico?.profundidad_actual_mm ?? null,
          presion: presionDe(cur),
          reesc: cur?.neumatico?.reesculturado === true,
          girado: cur?.neumatico?.girado_en_llanta === true,
          recau: esRecau(cur),
          averias: null,
        };
      });
    } else {
      montajeDespues = Array.from(curPorPos.values()).map((r: any) => ({
        posicion_id: r.posicion_id,
        codigo: r.posicion?.codigo_posicion ?? null,
        eje: r.posicion?.eje ?? null,
        x: r.posicion?.pos_x ?? null, y: r.posicion?.pos_y ?? null,
        w: r.posicion?.pos_w ?? null, h: r.posicion?.pos_h ?? null,
        marca: r.neumatico?.marca ?? null,
        modelo: r.neumatico?.modelo ?? null,
        medida: r.neumatico?.medida ?? null,
        mm: r.neumatico?.profundidad_actual_mm ?? null,
        presion: presionDe(r),
        reesc: r.neumatico?.reesculturado === true,
        girado: r.neumatico?.girado_en_llanta === true,
        recau: esRecau(r),
      }));
    }

    // Trazabilidad de origen (incidencias) para el prompt y la ficha.
    const origen = Array.isArray(incidencias)
      ? (incidencias as any[])
          .filter((i) => Array.isArray(i?.averias) && i.averias.length)
          .map((i) => `${i.codigo ?? "—"}: ${i.averias.join(", ")}${i.gravedad ? ` (${i.gravedad})` : ""}`)
      : [];

    // Redacción con IA (informe técnico con trazabilidad antes→después).
    let resumenIa = resumen;
    try {
      const partes = [
        origen.length ? `Averías de origen:\n${origen.join("\n")}` : "",
        `Acciones realizadas:\n${resumen}`,
      ].filter(Boolean).join("\n\n");
      const r = await pedirIA({
        operacion: "tyrecontrol.informe-intervencion",
        proposito: "informe",
        prompt:
          "Eres un técnico de neumáticos. Redacta un informe breve (2-4 frases, español, tono profesional) " +
          "de la intervención: de qué avería se partía, qué se hizo y cómo quedó el vehículo. " +
          "No inventes datos ni cifras que no aparezcan.\n\n" + partes,
      });
      resumenIa = r.texto.trim() || resumen;
    } catch (e) { console.error("IA intervención falló, se guarda solo el resumen:", e); }

    const empresaId = (activas[0] as any).empresa_id;
    const tecnicoId = (activas[0] as any).tecnico_id ?? null;

    // Cronometraje automático (Analítica de Productividad): la APK manda las
    // marcas de inicio/fin de la sesión de cambio y el total de pausas; aquí
    // se calculan duración y tiempo efectivo (duración = trabajo + pausa).
    // Si la sesión existe en BD, su inicio_at (sellado por
    // tc_iniciar_intervencion) manda sobre el reloj del móvil.
    const tIni = sesion?.inicio_at ? new Date(sesion.inicio_at) : (inicioAt ? new Date(inicioAt) : null);
    const tFin = finAt ? new Date(finAt) : null;
    const durSeg = tIni && tFin && !isNaN(+tIni) && !isNaN(+tFin)
      ? Math.max(0, Math.round((+tFin - +tIni) / 1000)) : null;
    const pSeg = Number.isFinite(Number(pausaSeg)) ? Math.max(0, Math.round(Number(pausaSeg))) : 0;
    // Tipo dominante y neumáticos afectados, derivados de las operaciones.
    const cuenta = new Map<string, number>();
    const neus = new Set<string>();
    for (const o of activas as any[]) {
      cuenta.set(o.tipo_operacion, (cuenta.get(o.tipo_operacion) ?? 0) + 1);
      if (o.neumatico_id) neus.add(o.neumatico_id);
    }
    const tipoPrincipal = [...cuenta.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

    // Los campos del parte, comunes a los dos modos.
    const datosParte = {
      resumen, resumen_ia: resumenIa, n_operaciones: activas.length,
      inicio_at: tIni && !isNaN(+tIni) ? tIni.toISOString() : null,
      fin_at: tFin && !isNaN(+tFin) ? tFin.toISOString() : null,
      duracion_seg: durSeg,
      trabajo_seg: durSeg != null ? Math.max(0, durSeg - pSeg) : null,
      pausa_seg: pSeg,
      n_pausas: Number.isFinite(Number(nPausas)) ? Math.max(0, Math.round(Number(nPausas))) : 0,
      tipo_principal: tipoPrincipal,
      n_neumaticos: neus.size || null,
      montaje_antes: Array.isArray(montajeAntes) ? montajeAntes : null,
      montaje_despues: montajeDespues.length ? montajeDespues : null,
      incidencias: Array.isArray(incidencias) && incidencias.length ? incidencias : null,
      imagen_chasis: typeof imagenChasis === "string" && imagenChasis ? imagenChasis : null,
    };

    let intervId: string; let numero: string | null;
    if (sesion) {
      // Modo sesión: CERRAR la intervención que abrió tc_iniciar_intervencion.
      const { error: e2 } = await supabase
        .from("tc_intervenciones")
        .update({
          ...datosParte,
          tecnico_id: sesion.tecnico_id ?? tecnicoId,
          cerrada_at: tFin && !isNaN(+tFin) ? tFin.toISOString() : new Date().toISOString(),
        })
        .eq("id", sesion.id);
      if (e2) throw e2;
      intervId = sesion.id;
      // El número de parte se asigna AL CERRAR (una sesión abandonada no
      // quema números). Atómico e idempotente en BD; si la función aún no
      // existe (SQL de fase 3 sin aplicar), respaldo con el generador de
      // siempre para no dejar el parte sin número.
      numero = sesion.numero ?? null;
      if (!numero) {
        const r1 = await supabase.rpc("tc_asignar_numero_intervencion", { p_intervencion: sesion.id });
        if (!r1.error && typeof r1.data === "string") {
          numero = r1.data;
        } else {
          const r2 = await supabase.rpc("tc_generar_numero_operacion");
          if (!r2.error && typeof r2.data === "string") {
            numero = r2.data;
            await supabase.from("tc_intervenciones").update({ numero }).eq("id", sesion.id).is("numero", null);
          }
        }
      }
    } else {
      // Modo clásico (APKs sin sesión): crear la intervención ya cerrada.
      const { data: interv, error: e2 } = await supabase
        .from("tc_intervenciones")
        .insert({ empresa_id: empresaId, vehiculo_id: vehiculoId, tecnico_id: tecnicoId, ...datosParte })
        // cerrada_at NO se manda a propósito: su default now() ya deja la
        // intervención cerrada, y así este insert funciona igual con la
        // migración de fase 1 aplicada o sin aplicar (se despliegan por
        // separado). El número lo pone la BD por DEFAULT.
        .select("id, numero").single();
      if (e2) throw e2;
      intervId = interv.id;
      numero = (interv as any).numero ?? null;
    }

    // Estampar la intervención en las operaciones: en modo sesión adopta las
    // rezagadas (las propias ya la llevan y el update es un no-op para ellas).
    await supabase.from("operaciones_neumaticos").update({ intervencion_id: intervId }).in("id", (activas as any[]).map((o) => o.id));

    // Fase 5: foto del stock al cierre. El informe de dentro de seis meses
    // enseña el stock de ENTONCES, no el de hoy, y el efecto exacto de esta
    // intervención (Antes · Montados · Devueltos · Después) sale de sus
    // operaciones reales — lo calcula y guarda la BD, nunca la IA.
    // Best-effort: sin el SQL de fase 5 aplicado, el parte se cierra igual.
    {
      const snap = await supabase.rpc("tc_stock_snapshot_intervencion", { p_intervencion: intervId });
      if (snap.error) console.error("snapshot de stock al cerrar:", snap.error.message);
    }

    res.json({ id: intervId, numero, resumen, resumen_ia: resumenIa, n: activas.length });
  } catch (error: any) {
    console.error("cerrar intervención:", error);
    res.status(500).json({ error: error?.message || "Error" });
  }
});

app.get("/api/ai-test", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const r = await pedirIA({
      operacion: "diagnostico.ai-test",
      prompt: "Eres un asistente técnico. Dime una recomendación de tecnología para un mecánico",
    });

    res.json({ result: r.texto, model: r.modelo });

  } catch (error) {
    console.error(error);
    res.status(500).send("Error con OpenAI");
  }
});

/* =========================================================
   RESET
========================================================= */

app.post("/api/reset", requireAdminRole, async (req, res) => {
  try {
    const { password } = req.body ?? {};

    /*
     * ── Por qué este endpoint ya no funciona en producción ──────────────────
     *
     * Borra `jobs`, `logs` y `assigned_maintenance_tasks` enteras. El único
     * freno, además del rol de admin, era una contraseña escrita en el código:
     * `const RESET_PASSWORD = "sea123"`. Estaba en el repositorio y en todo su
     * historial, así que no era un segundo factor: era un trámite. Y el rol de
     * admin, mientras siga viva la autenticación clásica, lo tiene cualquiera
     * que consiga una contraseña compartida —que el login SSO además entregaba
     * al navegador.
     *
     * Un borrado masivo de datos de trabajo no es una operación que deba
     * existir detrás de un botón del panel. Fuera de producción se conserva,
     * porque vaciar el tablero en un entorno de pruebas es útil, y allí la
     * contraseña se pone por entorno en vez de en el código.
     */
    if (process.env.NODE_ENV === "production") {
      return res.status(410).json({
        error:
          "El reinicio total ya no se hace desde el panel. Si de verdad hay que vaciar el tablero, se hace con un script y una copia de seguridad delante.",
      });
    }

    const esperada = process.env.RESET_PASSWORD;
    if (!esperada) {
      return res.status(503).json({
        error: "RESET_PASSWORD no está configurada en este entorno",
      });
    }
    if (!password || !safeEquals(String(password), esperada)) {
      return res.status(401).json({ error: "Contraseña incorrecta" });
    }

   await db.query(`DELETE FROM jobs`);
await db.query(`DELETE FROM logs`);

await db.query(`DELETE FROM assigned_maintenance_tasks`);

await db.query(`
  UPDATE techs
  SET
    status = CASE WHEN name = 'Ramón' THEN 'supervisor' ELSE 'disponible' END,
    blocked = false,
    "currentJobId" = NULL
`);

const techsResult = await db.query(`
  SELECT name, status, blocked, "currentJobId", competencies, priorities, avatar
  FROM techs
  ORDER BY id ASC
`);

const techs = techsResult.rows;

    res.json({
      ok: true,
      message: "Sistema reiniciado correctamente",
      techs: techs.map(normalizeTechRow),
    });
  } catch (error) {
    console.error("POST /api/reset error:", error);
    res.status(500).json({ error: "Error reiniciando el sistema" });
  }
});
app.post("/api/ai/taller", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const { jobs, techs, operationReport, techOperationStats } = req.body;
    const safeJobs = Array.isArray(jobs) ? jobs : [];
    const safeTechs = Array.isArray(techs) ? techs : [];
    const summarizeJobForAI = (job: any) => ({
      id: job.id,
      area: job.area,
      plate: job.plate,
      urgent: !!job.urgent,
      status: job.status,
      assignedNames: Array.isArray(job.assignedNames) ? job.assignedNames : [],
      reason: job.reason || "",
      template: job.template || null,
      quickEntryLabel: job.quickEntryLabel || null,
      quickEntryMode: job.quickEntryMode || null,
      startedAtMs: job.startedAtMs ?? null,
      workedAccumulatedMinutes: job.workedAccumulatedMinutes ?? 0,
      pausedAccumulatedMinutes: job.pausedAccumulatedMinutes ?? 0,
    });

    const prompt = `
Eres un asistente de asignación para un taller.

Objetivo:
Recomendar el mejor técnico para cada trabajo en espera o activo.

Reglas obligatorias:
- No asignar técnicos bloqueados.
- No asignar técnicos ocupados como responsables.
- Respetar competencias por área y operación.
- Ramón solo como último recurso y con confirmación.
- Proteger técnicos de móvil si quedan pocos libres.
- En trabajos "1 técnico", no proponer apoyo.
- En camión normal, proponer responsable y apoyo si procede.

Datos actuales:
${JSON.stringify({
  waitingJobs: safeJobs
    .filter((j: any) => j.status === "espera")
    .map(summarizeJobForAI),
runningJobs: safeJobs
  .filter((j: any) => j.status === "activo")
  .map(summarizeJobForAI),
techs: safeTechs.map((t: any) => ({
    name: t.name,
    status: t.status,
    blocked: t.blocked,
    currentJobId: t.currentJobId,
    competencies: t.competencies,
    priorities: t.priorities,
  })),
  operationReport,
  techOperationStats,
})}

Responde SOLO en JSON con este formato:
{
  "recommendations": [
    {
      "jobId": 1,
      "plate": "1234ABC",
      "responsable": "José",
      "apoyo": "Iván",
      "confidence": "alta",
      "reason": "Motivo breve"
    }
  ],
  "alerts": [
    "Alerta breve si existe"
  ],
  "summary": "Resumen general breve"
}

No inventes técnicos.
No propongas saltarte reglas.
Si no hay técnico válido, responsable debe ser null.
`;

    const rIa = await pedirIA({
      operacion: "taller.asignacion",
      proposito: "asistente",
      prompt,
    });

    res.json({ text: rIa.texto });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error IA" });
  }
});
/* =========================================================
   TECHS
========================================================= */

/*
 * Fase C de la unificación: de los técnicos enlazados con Core se trae
 * también quién son en Core (nombre completo, número de trabajador) y si allí
 * están de baja. El nombre del técnico NO cambia: es la clave con la que el
 * taller apunta todo su histórico. Sin Core en la base, como antes.
 */
app.get("/api/techs", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const { core, numero, telefonoEmpresa } = await hayCore(db);
    const result = await db.query(`
      SELECT t.name, t.status, t.blocked, t."currentJobId", t.competencies, t.priorities, t.avatar,
             t."roadsideCapable", t."compartidoCentral", t."currentRoadsideAssistanceId", t.phone,
             t."statusChangedAtMs", t."statusTotals", t.activo, t.employee_id, t."workshopId"
             ${
               core
                 ? `, ${NOMBRE_CORE_SQL} AS core_nombre,
                    ${numero ? "e.numero_trabajador" : "NULL::text"} AS core_numero,
                    e.activo AS core_activo, (e.id IS NOT NULL) AS core_enlazado, e.foto_url AS core_foto
                    ${telefonoEmpresa ? ", e.telefono_empresa AS core_tel_empresa, e.telefono AS core_tel_personal" : ""}`
                 : ""
             }
      FROM techs t
      ${core ? "LEFT JOIN sea_employees e ON e.id = t.employee_id" : ""}
      ORDER BY t.id ASC
    `);

    // El teléfono de un técnico enlazado lo pone Core (ver
    // core/telefonoEmpresa.ts). El personal solo lo ve un administrador.
    const esAdmin = telefonoEmpresa ? (await getRoleFromRequestAsync(req)) === "admin" : false;

    // La foto de un técnico enlazado es la de su ficha de Core, si tiene. Se
    // firman todas de una vez (y la dirección se reutiliza entre recargas:
    // ver core/fotoEmpleado.ts). Si no se pueden firmar, se ve la del taller.
    const rutasDeFoto = result.rows
      .filter((f: any) => f.core_enlazado === true && f.core_foto)
      .map((f: any) => String(f.core_foto));
    const fotosDeCore: Record<string, string> =
      rutasDeFoto.length > 0 ? await almacenSupabase.firmar(rutasDeFoto).catch(() => ({})) : {};

    res.json(
      result.rows.map((fila: any) => {
        const mandaCore = telefonoEmpresa && fila.core_enlazado === true;
        const { telefono, origen } = telefonoDeTecnico(fila, mandaCore, esAdmin);
        const fotoDeCore = fila.core_enlazado === true && fila.core_foto ? fotosDeCore[String(fila.core_foto)] : undefined;
        return {
          ...normalizeTechRow(fila),
          ...(fotoDeCore ? { avatar: fotoDeCore } : {}),
          phone: telefono,
          phoneOrigen: origen,
          phoneEnCore: mandaCore,
        };
      })
    );
  } catch (error) {
    console.error("GET /api/techs error:", error);
    res.status(500).json({ error: "Error obteniendo técnicos" });
  }
});

/** ¿El teléfono de este técnico lo pone Core? (enlazado y con la columna creada) */
async function telefonoLoPoneCore(name: string): Promise<boolean> {
  const { core, telefonoEmpresa } = await hayCore(db);
  if (!core || !telefonoEmpresa) return false;
  const { rows } = await db.query(
    `SELECT 1 FROM techs t JOIN sea_employees e ON e.id = t.employee_id WHERE t.name = $1`,
    [name]
  );
  return rows.length > 0;
}

/**
 * ¿La foto de este técnico la pone Core? (enlazado, y con foto en su ficha).
 * Devuelve además el `avatar` que hay guardado en el taller, que en ese caso
 * no se toca: lo que el panel manda es la dirección firmada que Core le dio,
 * que caduca y no pinta nada en la base.
 */
async function fotoDeTecnicoEnCore(name: string): Promise<{ enCore: boolean; avatarDelTaller: string | null }> {
  const { core } = await hayCore(db);
  if (!core) return { enCore: false, avatarDelTaller: null };
  const { rows } = await db.query(
    `SELECT t.avatar, (e.id IS NOT NULL AND COALESCE(e.foto_url, '') <> '') AS en_core
       FROM techs t LEFT JOIN sea_employees e ON e.id = t.employee_id
      WHERE t.name = $1`,
    [name]
  );
  return { enCore: rows[0]?.en_core === true, avatarDelTaller: rows[0]?.avatar ?? null };
}

/** La persona de Core enlazada con este técnico, o `null`. */
async function empleadoDeTecnico(name: string): Promise<string | null> {
  const { core } = await hayCore(db);
  if (!core) return null;
  const { rows } = await db.query(
    `SELECT e.id::text AS id FROM techs t JOIN sea_employees e ON e.id = t.employee_id WHERE t.name = $1`,
    [name]
  );
  return rows[0]?.id ?? null;
}

app.put("/api/techs/:name", requireAdminRole, async (req, res) => {
  try {
    const name = String(req.params.name);

    const {
      status,
      blocked,
      currentJobId,
      competencies,
      priorities,
      avatar,
      statusChangedAtMs,
      statusTotals,
      roadsideCapable,
      phone,
      workshopId,
    } = req.body ?? {};

    const normalizedStatus = status ?? "disponible";

    const protectedStatuses = new Set([
      "nodisponible",
      "vacaciones",
      "baja",
      "permiso",
      "otro_taller",
      "formacion",
    ]);

    const normalizedBlocked =
      protectedStatuses.has(normalizedStatus) || Boolean(blocked);

    const existingResult = await db.query(
      `SELECT "roadsideCapable", "workshopId", phone FROM techs WHERE name = $1`,
      [name]
    );
    const fotoEnCore = await fotoDeTecnicoEnCore(name);

    /*
     * Si el cuerpo no trae taller, se conserva el que había.
     *
     * Este endpoint es un upsert con la lista de columnas escrita a mano, así
     * que una columna ausente del cuerpo se escribiría como NULL y borraría la
     * asignación. Lo mismo que ya se hace con `roadsideCapable`.
     */
    const normalizedWorkshopId =
      workshopId === undefined
        ? existingResult.rows[0]?.workshopId ?? null
        : String(workshopId ?? "").trim() || null;
    const normalizedRoadsideCapable =
      roadsideCapable === undefined
        ? existingResult.rows[0]?.roadsideCapable === true
        : Boolean(roadsideCapable);

    await db.query(
      `
        INSERT INTO techs (
          name,
          status,
          blocked,
          "currentJobId",
          competencies,
          priorities,
          avatar,
          "statusChangedAtMs",
          "statusTotals",
          "roadsideCapable",
          phone,
          "workshopId"
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        ON CONFLICT (name)
        DO UPDATE SET
          status = EXCLUDED.status,
          blocked = EXCLUDED.blocked,
          "currentJobId" = EXCLUDED."currentJobId",
          competencies = EXCLUDED.competencies,
          priorities = EXCLUDED.priorities,
          avatar = EXCLUDED.avatar,
          "statusChangedAtMs" = EXCLUDED."statusChangedAtMs",
          "statusTotals" = EXCLUDED."statusTotals",
          "roadsideCapable" = EXCLUDED."roadsideCapable",
          phone = EXCLUDED.phone,
          "workshopId" = EXCLUDED."workshopId"
      `,
      [
        name,
        normalizedStatus,
        normalizedBlocked,
        currentJobId ?? null,
        JSON.stringify(competencies ?? {}),
        JSON.stringify(priorities ?? {}),
        fotoEnCore.enCore ? fotoEnCore.avatarDelTaller : avatar ?? null,
        statusChangedAtMs ?? Date.now(),
        JSON.stringify(statusTotals ?? {}),
        normalizedRoadsideCapable,
        // Igual que el taller: sin teléfono en el cuerpo se conserva el que había.
        // Y el de un técnico enlazado con Core no se toca desde aquí: lo pone
        // Core, y lo que manda el panel es el que Core le enseñó.
        phone === undefined || (await telefonoLoPoneCore(name))
          ? existingResult.rows[0]?.phone ?? null
          : phone != null ? String(phone).trim() || null : null,
        normalizedWorkshopId,
      ]
    );

    const techResult = await db.query(
      `
        SELECT
          name,
          status,
          blocked,
          "currentJobId",
          competencies,
          priorities,
          avatar,
          "statusChangedAtMs",
          "statusTotals",
          "roadsideCapable",
          "currentRoadsideAssistanceId",
          phone,
          employee_id,
          "workshopId"
        FROM techs
        WHERE name = $1
      `,
      [name]
    );

    const tech = techResult.rows[0];

    res.json(normalizeTechRow(tech));
  } catch (error) {
    console.error("PUT /api/techs/:name error:", error);
    res.status(500).json({ error: "Error actualizando técnico" });
  }
});

app.patch("/api/techs/:name/roadside-capable", requireAdminRole, async (req, res) => {
  try {
    const name = String(req.params.name);
    const { roadsideCapable } = req.body ?? {};

    if (roadsideCapable === undefined) {
      return res.status(400).json({ error: "roadsideCapable requerido" });
    }

    const value = Boolean(roadsideCapable);

    await db.query(
      `UPDATE techs SET "roadsideCapable" = $2 WHERE name = $1`,
      [name, value]
    );

    return res.json({ ok: true, name, roadsideCapable: value });
  } catch (error) {
    console.error("PATCH /api/techs/:name/roadside-capable error:", error);
    res.status(500).json({ error: "Error actualizando apto para carretera" });
  }
});

/**
 * Alta o baja de un técnico.
 *
 * Sustituye al borrado: la ficha se conserva —con su histórico de trabajos,
 * tiempos y pausas, que hacen falta para nóminas y reclamaciones— pero deja de
 * ofrecerse para asignar y no puede entrar en las apps.
 */
app.put("/api/techs/:name/activo", requireAdminRole, async (req, res) => {
  try {
    const name = String(req.params.name);
    const activo = req.body?.activo !== false;

    const result = await db.query(
      `UPDATE techs
       SET activo = $1,
           -- Al dar de baja se libera el trabajo en curso y se retiran las
           -- credenciales: si no, seguiría pudiendo entrar en la tablet.
           status = CASE WHEN $1 THEN status ELSE 'baja' END,
           blocked = CASE WHEN $1 THEN blocked ELSE true END,
           "currentJobId" = CASE WHEN $1 THEN "currentJobId" ELSE NULL END,
           "roadsideOperatorCode" = CASE WHEN $1 THEN "roadsideOperatorCode" ELSE NULL END,
           "workshopPin" = CASE WHEN $1 THEN "workshopPin" ELSE NULL END,
           "statusChangedAtMs" = $2
       WHERE name = $3
       RETURNING *`,
      [activo, Date.now(), name]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Técnico no encontrado" });
    }

    res.json(normalizeTechRow(result.rows[0]));
  } catch (error) {
    console.error("PUT /api/techs/:name/activo error:", error);
    res.status(500).json({ error: "Error cambiando el alta del técnico" });
  }
});

/* =========================================================
   VÍNCULO TÉCNICO ↔ PERSONA DE CORE (paso 2 de la unificación)
   Ver docs/FASE1_OPERARIOS_CORE_ESTUDIO.md, apartado 0.
   El histórico del taller sigue apuntando por nombre: esto no lo toca.
========================================================= */

// Propuesta de emparejado, para revisarla ANTES de aplicar nada. No escribe.
app.get("/api/techs/vinculo-core", requireAdminRole, async (_req, res) => {
  try {
    const { numero } = await hayCore(db);
    const [tecnicos, empleados] = await Promise.all([
      // Solo los de alta: un técnico dado de baja no tiene nada que conciliar
      // con Core, y salía como «Sin candidato» para siempre.
      db.query(`SELECT name, employee_id FROM techs WHERE activo IS NOT FALSE ORDER BY name`),
      db.query(
        `SELECT id, nombre, apellidos, codigo_operario,
                ${numero ? "numero_trabajador" : "NULL::text AS numero_trabajador"}
           FROM sea_employees
          WHERE activo = true
          ORDER BY nombre`
      ),
    ]);
    // Quién es ya técnico: el alta de uno nuevo no lo ofrece.
    const tecnicoDe = new Map<string, string>(
      tecnicos.rows
        .filter((t: any) => t.employee_id)
        .map((t: any) => [String(t.employee_id), String(t.name)])
    );

    const yaVinculados = new Map<string, string>(
      tecnicos.rows
        .filter((t: any) => t.employee_id)
        .map((t: any) => [t.name, String(t.employee_id)])
    );

    const propuestas = proponerVinculos(
      tecnicos.rows.map((t: any) => String(t.name)),
      empleados.rows as EmpleadoCore[]
    ).map((p) => ({
      ...p,
      // Lo que ya está vinculado se informa, pero no se vuelve a proponer.
      vinculadoA: yaVinculados.get(p.tech) ?? null,
    }));

    res.json({
      propuestas,
      // Lista completa para elegir a mano cuando la propuesta es ambigua o no
      // hay candidato, y para el alta de un técnico nuevo. Lo justo para
      // elegir: nombre, número de trabajador y si ya es técnico.
      empleados: empleados.rows.map((e: any) => ({
        id: String(e.id),
        nombre: [e.nombre, e.apellidos].filter(Boolean).join(" ").trim(),
        numeroTrabajador: e.numero_trabajador ?? null,
        tecnico: tecnicoDe.get(String(e.id)) ?? null,
      })),
      resumen: {
        total: propuestas.length,
        yaVinculados: yaVinculados.size,
        exacta: propuestas.filter((p) => !p.vinculadoA && p.certeza === "exacta").length,
        unica: propuestas.filter((p) => !p.vinculadoA && p.certeza === "unica").length,
        ambigua: propuestas.filter((p) => !p.vinculadoA && p.certeza === "ambigua").length,
        sinCandidato: propuestas.filter(
          (p) => !p.vinculadoA && p.certeza === "sin_candidato"
        ).length,
      },
    });
  } catch (error) {
    console.error("GET /api/techs/vinculo-core error:", error);
    res.status(500).json({ error: "Error calculando los vínculos" });
  }
});

// Empleados activos de Core, para Ausencias, Planning y el selector de estado
// de la agenda: ahí entran todos, no solo los que tienen ficha de técnico.
// `techName` es el técnico vinculado, si lo hay: sus ausencias van por ese
// nombre. Si Core no está en esta base, lista vacía y las pantallas siguen
// con los técnicos de siempre.
/* =========================================================
   HORARIOS Y TURNOS (Core, solo superadministrador)
   La regla de qué le toca a cada uno está en src/modules/horariosTurnos.ts;
   aquí solo se guardan turnos y asignaciones y se reúnen los datos de una
   semana. Todo lo decide el superadministrador: es control, no operación.
========================================================= */

async function requireSuperadminApp(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const admin = await verificarAdminApp(req);
  if (!admin.ok) return res.status(401).json({ error: admin.error });
  if (!admin.esSuperadmin) {
    return res.status(403).json({ error: "Solo el superadministrador gestiona los horarios" });
  }
  (req as any).adminApp = admin;
  next();
}

function filaTurno(t: any) {
  return {
    id: String(t.id),
    nombre: String(t.nombre ?? ""),
    tramos: Array.isArray(t.tramos) ? t.tramos : [],
    dias: Array.isArray(t.dias) ? t.dias.map(Number) : [1, 2, 3, 4, 5],
    activo: t.activo !== false,
    orden: Number(t.orden ?? 0),
  };
}

function filaAsignacion(a: any) {
  const fecha = (v: unknown) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : "");
  return {
    id: String(a.id),
    employeeId: String(a.employee_id),
    tipo: a.tipo === "rotativo" ? "rotativo" : "fijo",
    turnoIds: Array.isArray(a.turno_ids) ? a.turno_ids.map(String) : [],
    semanaInicio: fecha(a.semana_inicio),
    vigenteDesde: fecha(a.vigente_desde),
  };
}

const HORA = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

app.get("/api/horarios/turnos", requireSuperadminApp, async (_req, res) => {
  try {
    const r = await db.query(`SELECT * FROM sea_turnos ORDER BY orden, nombre`);
    res.json(r.rows.map(filaTurno));
  } catch (error) {
    console.error("GET /api/horarios/turnos error:", error);
    res.status(500).json({ error: "Error cargando los turnos" });
  }
});

app.put("/api/horarios/turnos", requireSuperadminApp, async (req, res) => {
  try {
    const b = req.body ?? {};
    const nombre = String(b.nombre ?? "").trim();
    const tramos = (Array.isArray(b.tramos) ? b.tramos : [])
      .map((t: any) => ({ inicio: String(t?.inicio ?? "").trim(), fin: String(t?.fin ?? "").trim() }))
      .filter((t: any) => t.inicio || t.fin);
    const dias = (Array.isArray(b.dias) ? b.dias : [1, 2, 3, 4, 5]).map(Number).filter((d: number) => d >= 1 && d <= 7);
    if (!nombre) return res.status(400).json({ error: "El turno necesita un nombre" });
    if (tramos.length === 0 || tramos.length > 2) {
      return res.status(400).json({ error: "Un turno lleva uno o dos tramos" });
    }
    if (tramos.some((t: any) => !HORA.test(t.inicio) || !HORA.test(t.fin) || t.inicio === t.fin)) {
      return res.status(400).json({ error: "Tramo con hora no válida" });
    }
    const activo = b.activo !== false;
    const orden = Number.isFinite(Number(b.orden)) ? Number(b.orden) : 0;
    const id = b.id ? String(b.id) : null;

    const r = id
      ? await db.query(
          `UPDATE sea_turnos SET nombre = $2, tramos = $3::jsonb, dias = $4, activo = $5, orden = $6
            WHERE id = $1 RETURNING *`,
          [id, nombre, JSON.stringify(tramos), dias, activo, orden]
        )
      : await db.query(
          `INSERT INTO sea_turnos (nombre, tramos, dias, activo, orden)
           VALUES ($1, $2::jsonb, $3, $4, $5) RETURNING *`,
          [nombre, JSON.stringify(tramos), dias, activo, orden]
        );
    if (r.rows.length === 0) return res.status(404).json({ error: "Turno no encontrado" });
    res.json(filaTurno(r.rows[0]));
  } catch (error) {
    console.error("PUT /api/horarios/turnos error:", error);
    res.status(500).json({ error: "Error guardando el turno" });
  }
});

app.get("/api/horarios/asignaciones", requireSuperadminApp, async (req, res) => {
  try {
    const employeeId = String(req.query.employeeId ?? "").trim();
    const r = employeeId
      ? await db.query(
          `SELECT * FROM sea_horarios_empleado WHERE employee_id = $1 ORDER BY vigente_desde DESC`,
          [employeeId]
        )
      : await db.query(`SELECT * FROM sea_horarios_empleado ORDER BY vigente_desde DESC`);
    res.json(r.rows.map(filaAsignacion));
  } catch (error) {
    console.error("GET /api/horarios/asignaciones error:", error);
    res.status(500).json({ error: "Error cargando los horarios" });
  }
});

app.post("/api/horarios/asignaciones", requireSuperadminApp, async (req, res) => {
  try {
    const b = req.body ?? {};
    const employeeId = String(b.employeeId ?? "").trim();
    const tipo = b.tipo === "rotativo" ? "rotativo" : "fijo";
    const turnoIds = (Array.isArray(b.turnoIds) ? b.turnoIds : []).map(String).filter(Boolean);
    const vigenteDesde = String(b.vigenteDesde ?? "").slice(0, 10);
    const semanaInicio = String(b.semanaInicio ?? "").slice(0, 10) || null;
    if (!employeeId) return res.status(400).json({ error: "Falta el empleado" });
    if (turnoIds.length === 0) return res.status(400).json({ error: "Elige al menos un turno" });
    if (tipo === "rotativo" && turnoIds.length < 2) {
      return res.status(400).json({ error: "Un horario rotativo necesita dos turnos o más" });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(vigenteDesde)) return res.status(400).json({ error: "Falta la fecha desde la que vale" });
    if (tipo === "rotativo" && !semanaInicio) {
      return res.status(400).json({ error: "Falta la semana en la que empieza por el primer turno" });
    }
    const existe = await db.query(`SELECT id FROM sea_employees WHERE id = $1`, [employeeId]);
    if (existe.rows.length === 0) return res.status(404).json({ error: "Ese empleado no existe" });

    // El mismo empleado y el mismo «desde» se sobreescriben: es corregir, no duplicar.
    const r = await db.query(
      `INSERT INTO sea_horarios_empleado (employee_id, tipo, turno_ids, semana_inicio, vigente_desde, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (employee_id, vigente_desde) DO UPDATE
         SET tipo = EXCLUDED.tipo, turno_ids = EXCLUDED.turno_ids,
             semana_inicio = EXCLUDED.semana_inicio, created_by = EXCLUDED.created_by
       RETURNING *`,
      [employeeId, tipo, turnoIds, semanaInicio, vigenteDesde, (req as any).adminApp?.userId ?? null]
    );
    res.json(filaAsignacion(r.rows[0]));
  } catch (error) {
    console.error("POST /api/horarios/asignaciones error:", error);
    res.status(500).json({ error: "Error guardando el horario" });
  }
});

app.delete("/api/horarios/asignaciones/:id", requireSuperadminApp, async (req, res) => {
  try {
    const r = await db.query(`DELETE FROM sea_horarios_empleado WHERE id = $1 RETURNING id`, [
      String(req.params.id),
    ]);
    if (r.rows.length === 0) return res.status(404).json({ error: "Horario no encontrado" });
    res.json({ ok: true });
  } catch (error) {
    console.error("DELETE /api/horarios/asignaciones error:", error);
    res.status(500).json({ error: "Error borrando el horario" });
  }
});

/*
 * Todo lo que hace falta para pintar una semana: empleados activos con su
 * centro y su técnico vinculado, turnos, asignaciones y las ausencias de la
 * agenda que tocan esa semana. El cálculo de cada celda lo hace la pantalla
 * con src/modules/horariosTurnos.ts.
 */
app.get("/api/horarios/semana", requireSuperadminApp, async (req, res) => {
  try {
    const fecha = String(req.query.fecha ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return res.status(400).json({ error: "Fecha no válida" });
    const [y, m, d] = fecha.split("-").map(Number);
    const base = new Date(Date.UTC(y, m - 1, d));
    const idx = (base.getUTCDay() + 6) % 7;
    const lunes = new Date(base.getTime() - idx * 86_400_000).toISOString().slice(0, 10);
    const domingo = new Date(base.getTime() + (6 - idx) * 86_400_000).toISOString().slice(0, 10);

    const [empleados, turnos, asignaciones, ausencias] = await Promise.all([
      db.query(
        `SELECT e.id, e.nombre, e.apellidos, c.nombre AS centro, t.name AS tech_name
           FROM sea_employees e
           LEFT JOIN sea_work_centers c ON c.id = e.work_center_id
           LEFT JOIN techs t ON t.employee_id = e.id
          WHERE e.activo = true
          ORDER BY c.nombre NULLS LAST, e.nombre, e.apellidos`
      ),
      db.query(`SELECT * FROM sea_turnos ORDER BY orden, nombre`),
      db.query(`SELECT * FROM sea_horarios_empleado WHERE vigente_desde <= $1 ORDER BY vigente_desde`, [domingo]),
      db.query(
        `SELECT "techName", status, "startDate", "endDate"
           FROM scheduled_tech_statuses
          WHERE "startDate" <= $2 AND "endDate" >= $1`,
        [lunes, domingo]
      ).catch(() => ({ rows: [] as any[] })),
    ]);

    res.json({
      lunes,
      domingo,
      empleados: empleados.rows.map((e: any) => ({
        id: String(e.id),
        nombre: [e.nombre, e.apellidos].filter(Boolean).join(" ").trim(),
        centro: e.centro ?? null,
        techName: e.tech_name ?? null,
      })),
      turnos: turnos.rows.map(filaTurno),
      asignaciones: asignaciones.rows.map(filaAsignacion),
      ausencias: ausencias.rows.map((a: any) => ({
        nombre: String(a.techName ?? ""),
        estado: String(a.status ?? ""),
        desde: String(a.startDate ?? "").slice(0, 10),
        hasta: String(a.endDate ?? "").slice(0, 10),
      })),
    });
  } catch (error) {
    console.error("GET /api/horarios/semana error:", error);
    res.status(500).json({ error: "Error cargando la semana" });
  }
});

app.get("/api/empleados-core", requireAdminRole, async (_req, res) => {
  try {
    const [r, sinVincular] = await Promise.all([
      db.query(
        `SELECT e.id, e.nombre, e.apellidos, c.nombre AS centro, t.name AS tech_name
           FROM sea_employees e
           LEFT JOIN sea_work_centers c ON c.id = e.work_center_id
           LEFT JOIN techs t ON t.employee_id = e.id
          WHERE e.activo = true
          ORDER BY e.nombre, e.apellidos`
      ),
      db.query(
        `SELECT name FROM techs WHERE employee_id IS NULL AND activo IS NOT FALSE ORDER BY name`
      ),
    ]);

    // Técnicos aún sin vincular: si la propuesta por nombre es fiable, se
    // dice quién sería, para que Ausencias y Planning no saquen a la misma
    // persona dos veces («Albert» y «Albert Belles Bertran»). No se guarda
    // nada: el vínculo de verdad se confirma en Personal.
    const libres = r.rows.filter((e: any) => !e.tech_name) as EmpleadoCore[];
    const propuesto = new Map<string, string>();
    for (const p of proponerVinculos(
      sinVincular.rows.map((t: any) => String(t.name)),
      libres
    )) {
      const id = p.employeeId ? String(p.employeeId) : "";
      if (id && p.certeza !== "ambigua" && !propuesto.has(id)) {
        propuesto.set(id, p.tech);
      }
    }

    res.json(
      r.rows.map((e: any) => ({
        id: String(e.id),
        nombre: [e.nombre, e.apellidos].filter(Boolean).join(" ").trim(),
        centro: e.centro ?? null,
        techName: e.tech_name ?? null,
        techPropuesto: e.tech_name ? null : propuesto.get(String(e.id)) ?? null,
      }))
    );
  } catch (error) {
    console.error("GET /api/empleados-core error:", error);
    res.json([]);
  }
});

// Confirma (o deshace, con employeeId null) el vínculo de un técnico.
app.put("/api/techs/:name/vinculo-core", requireAdminRole, async (req, res) => {
  try {
    const name = String(req.params.name || "").trim();
    const employeeId = req.body?.employeeId ? String(req.body.employeeId).trim() : null;
    if (!name) return res.status(400).json({ error: "Nombre requerido" });

    if (employeeId) {
      const existe = await db.query(`SELECT id FROM sea_employees WHERE id = $1`, [
        employeeId,
      ]);
      if (existe.rows.length === 0) {
        return res.status(404).json({ error: "Ese empleado no existe" });
      }
      // Una persona no puede ser dos técnicos: sería el duplicado que se
      // intenta eliminar, pero con vínculo.
      const ocupado = await db.query(
        `SELECT name FROM techs WHERE employee_id = $1 AND name <> $2 LIMIT 1`,
        [employeeId, name]
      );
      if (ocupado.rows.length > 0) {
        return res.status(409).json({
          error: `Ese empleado ya está vinculado con "${ocupado.rows[0].name}"`,
        });
      }
    }

    const r = await db.query(
      `UPDATE techs SET employee_id = $1 WHERE name = $2 RETURNING name, employee_id`,
      [employeeId, name]
    );
    if (r.rows.length === 0) {
      return res.status(404).json({ error: "Técnico no encontrado" });
    }
    res.json({ ok: true, name: r.rows[0].name, employeeId: r.rows[0].employee_id });
  } catch (error) {
    console.error("PUT /api/techs/:name/vinculo-core error:", error);
    res.status(500).json({ error: "Error guardando el vínculo" });
  }
});

app.delete("/api/techs/:name", requireAdminRole, async (req, res) => {
  try {
    const name = String(req.params.name);

    if (name === "Ramón") {
      return res.status(400).json({ error: "No se puede eliminar a Ramón" });
    }

    const result = await db.query(`DELETE FROM techs WHERE name = $1 RETURNING name`, [name]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Técnico no encontrado" });
    }

    res.json({ ok: true });
  } catch (error) {
    console.error("DELETE /api/techs/:name error:", error);
    res.status(500).json({ error: "Error eliminando técnico" });
  }
});

app.post(
  "/api/techs/:name/avatar",
  requireAdminRole,
  upload.single("avatar"),
  async (req, res) => {
    try {
      const name = String(req.params.name);

      if (!req.file) {
        return res.status(400).json({ error: "No se recibió archivo" });
      }

      const existsResult = await db.query(
        `SELECT avatar FROM techs WHERE name = $1`,
        [name]
      );

      const exists = existsResult.rows[0];

      if (!exists) {
        return res.status(404).json({ error: "Técnico no encontrado" });
      }

      /*
       * La foto de un técnico enlazado con Core es la de su ficha de Core:
       * se guarda allí, normalizada como todas, y no en el almacén del panel.
       * Así da igual desde dónde se cambie: hay una sola.
       */
      const employeeId = await empleadoDeTecnico(name);
      if (employeeId) {
        try {
          const hecha = await ponerFoto(employeeId, req.file);
          const { rows } = await db.query(
            `SELECT name, status, blocked, "currentJobId", competencies, priorities, avatar, employee_id
               FROM techs WHERE name = $1`,
            [name]
          );
          return res.json({ ...normalizeTechRow(rows[0]), ...(hecha.url ? { avatar: hecha.url } : {}), aviso: hecha.aviso });
        } catch (e) {
          if (e instanceof ErrorFoto) return res.status(e.status).json({ error: e.message, code: e.code });
          throw e;
        }
      }

      const safeName = name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-zA-Z0-9_-]/g, "_");

      const ext = path.extname(req.file.originalname) || ".jpg";
      const filePath = `techs/${safeName}_${Date.now()}${ext}`;

      const { error: uploadError } = await supabase.storage
        .from(SUPABASE_STORAGE_BUCKET)
        .upload(filePath, req.file.buffer, {
          contentType: req.file.mimetype,
          upsert: true,
        });

      if (uploadError) {
        console.error("Supabase Storage upload error:", uploadError);
        return res.status(500).json({ error: "Error subiendo avatar" });
      }

      const { data } = supabase.storage
        .from(SUPABASE_STORAGE_BUCKET)
        .getPublicUrl(filePath);

      const avatarUrl = data.publicUrl;

      await db.query(
        `
          UPDATE techs
          SET avatar = $1
          WHERE name = $2
        `,
        [avatarUrl, name]
      );

      const techResult = await db.query(
        `
          SELECT name, status, blocked, "currentJobId", competencies, priorities, avatar
          FROM techs
          WHERE name = $1
        `,
        [name]
      );

      const tech = techResult.rows[0];

      res.json(normalizeTechRow(tech));
    } catch (error) {
      console.error("POST /api/techs/:name/avatar error:", error);
      res.status(500).json({ error: "Error subiendo avatar" });
    }
  }
);

/* =========================================================
   JOBS
========================================================= */

app.get("/api/jobs", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    // scope=live (por defecto para el operativo y su auto-sync): solo trabajos
    // no cerrados + cerrados de los últimos 3 días (cubre las estadísticas del
    // día). El histórico/ranking piden ?scope=all para el listado completo.
    // Esto evita descargar cientos de trabajos cerrados en cada refresco.
    const scope = String((req.query?.scope as string) || "live");
    let result;
    if (scope === "all") {
      result = await db.query(`SELECT * FROM jobs ORDER BY id DESC`);
    } else {
      const cutoff = Date.now() - 3 * 24 * 60 * 60 * 1000;
      result = await db.query(
        `SELECT * FROM jobs
         WHERE status <> 'cerrado'
            OR COALESCE("closedAtMs", "createdAtMs", 0) > $1
         ORDER BY id DESC`,
        [cutoff]
      );
    }
    res.json(result.rows.map(normalizeJobRow));
  } catch (error) {
    console.error("GET /api/jobs error:", error);
    res.status(500).json({ error: "Error obteniendo trabajos" });
  }
});

app.post("/api/jobs", requireSupervisorRole, async (req, res) => {
  try {
    const job = req.body ?? {};

    /*
     * El id: si viene uno válido (el operativo guarda y reguarda el mismo
     * trabajo muchas veces), se respeta. Si no viene, viene a 0 o no cabe en
     * la columna —`jobs.id` es SERIAL, INTEGER de cuatro bytes; un
     * `Date.now()` lo desborda y Postgres tumba la operación con «integer out
     * of range»—, lo asigna la propia tabla (server/core/idDeTrabajo.ts).
     */
    const idPedido = Number(job.id);
    const idValido = Number.isFinite(idPedido) && idPedido > 0 && idPedido <= 2147483647;
    const safeJobId = idValido ? Math.round(idPedido) : await siguienteIdDeTrabajo(db);
    const incomingPlate = String(job.plate ?? "").trim().toUpperCase();

    if (!incomingPlate) {
      res.status(400).json({ error: "La matrícula es obligatoria" });
      return;
    }

    const existingResult = await db.query(
      `
        SELECT id, plate, status, "assignedNames"
        FROM jobs
        WHERE id = $1
        LIMIT 1
      `,
      [safeJobId]
    );

    if (existingResult.rows.length > 0) {
      const existingJob = existingResult.rows[0];
      const existingPlate = String(existingJob.plate ?? "").trim().toUpperCase();

      if (existingPlate && existingPlate !== incomingPlate) {
        console.error("Intento de sobrescribir trabajo bloqueado:", {
          id: safeJobId,
          existingPlate,
          incomingPlate,
          existingStatus: existingJob.status,
        });

        res.status(409).json({
          error:
            "Conflicto de ID: se ha evitado sobrescribir un trabajo existente",
          id: safeJobId,
          existingPlate,
          incomingPlate,
        });
        return;
      }
    }
    const assignedNames = Array.isArray(job.assignedNames)
  ? job.assignedNames.map((name: unknown) => String(name || "").trim()).filter(Boolean)
  : [];

const blockedOutsideMaintenanceTechNames =
  await getBlockedOutsideMaintenanceTechNames(assignedNames);

if (blockedOutsideMaintenanceTechNames.length > 0) {
  return res.status(409).json({
    error:
      "Asignación bloqueada: técnico en mantenimiento fuera de taller",
    blockedTechNames: blockedOutsideMaintenanceTechNames,
  });
}

const interruptedMaintenanceTasks =
  await interruptWorkshopMaintenanceForTechs(assignedNames);

if (interruptedMaintenanceTasks.length > 0) {
  console.log("Mantenimiento en taller interrumpido por trabajo real:", {
    assignedNames,
    interruptedMaintenanceTasks: interruptedMaintenanceTasks.map((task) => ({
      id: task.id,
      taskLabel: task.taskLabel,
      techName: task.techName,
    })),
  });
}
    const result = await db.query(
      `
        INSERT INTO jobs (
          id,
          area,
          plate,
          urgent,
          status,
          "assignedNames",
          reason,
          "customerName",
          "customerPhone",
          "createdAtMs",
          "startedAtMs",
          "closedAtMs",
          template,
          "quickEntryLabel",
          "quickEntryMode",
          "actualMinutes",
          "workedAccumulatedMinutes",
          "pausedAccumulatedMinutes",
          "pausedAtMs",
          "assignedVehicleId",
          "assignedVehicleName",
          quantity,
          "unitMinutes",
          "ptNumero",
          "includedTasks",
          materiales,
          "ptEntradaMs"
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9,
          $10, $11, $12, $13, $14, $15, $16, $17,
          $18, $19, $20, $21, $22, $23, $24, $25, $26, $27
        )
        ON CONFLICT (id) DO UPDATE SET
          area = EXCLUDED.area,
          plate = EXCLUDED.plate,
          urgent = EXCLUDED.urgent,
          status = EXCLUDED.status,
          "assignedNames" = EXCLUDED."assignedNames",
          reason = EXCLUDED.reason,
          "customerName" = EXCLUDED."customerName",
          "customerPhone" = EXCLUDED."customerPhone",
          "createdAtMs" = EXCLUDED."createdAtMs",
          "startedAtMs" = EXCLUDED."startedAtMs",
          "closedAtMs" = EXCLUDED."closedAtMs",
          template = EXCLUDED.template,
          "quickEntryLabel" = EXCLUDED."quickEntryLabel",
          "quickEntryMode" = EXCLUDED."quickEntryMode",
          "actualMinutes" = EXCLUDED."actualMinutes",
          "workedAccumulatedMinutes" = EXCLUDED."workedAccumulatedMinutes",
          "pausedAccumulatedMinutes" = EXCLUDED."pausedAccumulatedMinutes",
          "pausedAtMs" = EXCLUDED."pausedAtMs",
          "assignedVehicleId" = EXCLUDED."assignedVehicleId",
          "assignedVehicleName" = EXCLUDED."assignedVehicleName",
          -- COALESCE: quien no mande estos campos no debe borrarlos. El
          -- operativo guarda el trabajo muchas veces a lo largo del día y no
          -- todos los sitios conocen la cantidad ni el parte de origen.
          quantity = COALESCE(EXCLUDED.quantity, jobs.quantity),
          "unitMinutes" = COALESCE(EXCLUDED."unitMinutes", jobs."unitMinutes"),
          "ptNumero" = COALESCE(EXCLUDED."ptNumero", jobs."ptNumero"),
          "includedTasks" = COALESCE(EXCLUDED."includedTasks", jobs."includedTasks"),
          materiales = COALESCE(EXCLUDED.materiales, jobs.materiales),
          "ptEntradaMs" = COALESCE(EXCLUDED."ptEntradaMs", jobs."ptEntradaMs")
        RETURNING *
      `,
      [
        safeJobId,
        job.area,
        incomingPlate,
        !!job.urgent,
        job.status ?? "espera",
        JSON.stringify(assignedNames),
        job.reason ?? "",
        String(job.customerName || "").trim(),
        String(job.customerPhone || "").trim(),
        job.createdAtMs ?? Date.now(),
        job.startedAtMs ?? null,
        job.closedAtMs ?? null,
        job.template ?? null,
        job.quickEntryLabel ?? null,
        job.quickEntryMode ?? null,
        job.actualMinutes ?? null,
        job.workedAccumulatedMinutes ?? 0,
        job.pausedAccumulatedMinutes ?? 0,
        job.pausedAtMs ?? null,
        Number.isFinite(Number(job.assignedVehicleId)) ? Number(job.assignedVehicleId) : null,
        String(job.assignedVehicleName || "").trim() || null,
        Number.isFinite(Number(job.quantity)) && Number(job.quantity) > 0
          ? Math.round(Number(job.quantity))
          : null,
        Number.isFinite(Number(job.unitMinutes)) && Number(job.unitMinutes) > 0
          ? Math.round(Number(job.unitMinutes))
          : null,
        String(job.ptNumero || "").trim() || null,
        Array.isArray(job.includedTasks) && job.includedTasks.length > 0
          ? JSON.stringify(job.includedTasks)
          : null,
        Array.isArray(job.materiales) && job.materiales.length > 0
          ? JSON.stringify(job.materiales)
          : null,
        Number.isFinite(Number(job.ptEntradaMs)) && Number(job.ptEntradaMs) > 0
          ? Math.round(Number(job.ptEntradaMs))
          : null,
      ]
    );

    // Aviso a la app del taller de quien acaba de entrar en un trabajo activo.
    avisarTrabajoNuevo(existingResult.rows[0] ?? null, result.rows[0]);
    res.json(normalizeJobRow(result.rows[0]));
  } catch (error) {
    console.error("POST /api/jobs error:", error);
    res.status(500).json({ error: "Error guardando trabajo" });
  }
});


app.put("/api/jobs/:id", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const job = req.body ?? {};

    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "ID de trabajo no válido" });
    }

    const incomingPlate = String(job.plate ?? "").trim().toUpperCase();

    if (!incomingPlate) {
      return res.status(400).json({ error: "La matrícula es obligatoria" });
    }

    // Cómo estaba, para avisar solo a quien entra nuevo en el trabajo.
    const antesPut = (await db.query(`SELECT status, "assignedNames" FROM jobs WHERE id = $1`, [id])).rows[0] ?? null;

    const assignedNames = Array.isArray(job.assignedNames)
      ? job.assignedNames
          .map((name: unknown) => String(name || "").trim())
          .filter(Boolean)
      : [];

    const blockedOutsideMaintenanceTechNames =
      await getBlockedOutsideMaintenanceTechNames(assignedNames);

    if (blockedOutsideMaintenanceTechNames.length > 0) {
      return res.status(409).json({
        error: "Asignación bloqueada: técnico en mantenimiento fuera de taller",
        blockedTechNames: blockedOutsideMaintenanceTechNames,
      });
    }

    const interruptedMaintenanceTasks =
      await interruptWorkshopMaintenanceForTechs(assignedNames);

    if (interruptedMaintenanceTasks.length > 0) {
      console.log(
        "Mantenimiento en taller interrumpido por actualización de trabajo:",
        {
          jobId: id,
          assignedNames,
          interruptedMaintenanceTasks: interruptedMaintenanceTasks.map(
            (task) => ({
              id: task.id,
              taskLabel: task.taskLabel,
              techName: task.techName,
            })
          ),
        }
      );
    }

    const result = await db.query(
      `
        INSERT INTO jobs (
          id,
          area,
          plate,
          urgent,
          status,
          "assignedNames",
          reason,
          "customerName",
          "customerPhone",
          "createdAtMs",
          "startedAtMs",
          "closedAtMs",
          template,
          "quickEntryLabel",
          "quickEntryMode",
          "actualMinutes",
          "workedAccumulatedMinutes",
          "pausedAccumulatedMinutes",
          "pausedAtMs",
          "assignedVehicleId",
          "assignedVehicleName"
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9,
          $10, $11, $12, $13, $14, $15, $16, $17,
          $18, $19, $20, $21
        )
        ON CONFLICT (id) DO UPDATE SET
          area = EXCLUDED.area,
          plate = EXCLUDED.plate,
          urgent = EXCLUDED.urgent,
          status = EXCLUDED.status,
          "assignedNames" = EXCLUDED."assignedNames",
          reason = EXCLUDED.reason,
          "customerName" = EXCLUDED."customerName",
          "customerPhone" = EXCLUDED."customerPhone",
          "createdAtMs" = EXCLUDED."createdAtMs",
          "startedAtMs" = EXCLUDED."startedAtMs",
          "closedAtMs" = EXCLUDED."closedAtMs",
          template = EXCLUDED.template,
          "quickEntryLabel" = EXCLUDED."quickEntryLabel",
          "quickEntryMode" = EXCLUDED."quickEntryMode",
          "actualMinutes" = EXCLUDED."actualMinutes",
          "workedAccumulatedMinutes" = EXCLUDED."workedAccumulatedMinutes",
          "pausedAccumulatedMinutes" = EXCLUDED."pausedAccumulatedMinutes",
          "pausedAtMs" = EXCLUDED."pausedAtMs",
          "assignedVehicleId" = EXCLUDED."assignedVehicleId",
          "assignedVehicleName" = EXCLUDED."assignedVehicleName"
        RETURNING *
      `,
      [
        id,
        job.area,
        incomingPlate,
        !!job.urgent,
        job.status ?? "espera",
        JSON.stringify(assignedNames),
        job.reason ?? "",
        String(job.customerName || "").trim(),
        String(job.customerPhone || "").trim(),
        job.createdAtMs ?? Date.now(),
        job.startedAtMs ?? null,
        job.closedAtMs ?? null,
        job.template ?? null,
        job.quickEntryLabel ?? null,
        job.quickEntryMode ?? null,
        job.actualMinutes ?? null,
        job.workedAccumulatedMinutes ?? 0,
        job.pausedAccumulatedMinutes ?? 0,
        job.pausedAtMs ?? null,
        Number.isFinite(Number(job.assignedVehicleId)) ? Number(job.assignedVehicleId) : null,
        String(job.assignedVehicleName || "").trim() || null,
      ]
    );

    if (result.rows[0]) avisarTrabajoNuevo(antesPut, result.rows[0]);
    res.json(normalizeJobRow(result.rows[0]));
  } catch (error) {
    console.error("PUT /api/jobs/:id error:", error);
    res.status(500).json({ error: "Error actualizando trabajo" });
  }
});

app.post("/api/jobs/:id/finish", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "ID de trabajo no valido" });
    }

    const {
      closedAtMs,
      actualMinutes,
      workedAccumulatedMinutes,
      pausedAccumulatedMinutes,
    } = req.body ?? {};

    const result = await db.query(
  `
    UPDATE jobs
    SET
      status = 'cerrado',
      "closedAtMs" = $1,
      "actualMinutes" = $2,
      "workedAccumulatedMinutes" = $3,
      "pausedAccumulatedMinutes" = $4,
      "pausedAtMs" = NULL
    WHERE id = $5
    RETURNING *
  `,
  [
    closedAtMs ?? Date.now(),
    actualMinutes ?? null,
    workedAccumulatedMinutes ?? actualMinutes ?? 0,
    pausedAccumulatedMinutes ?? 0,
    id,
  ]
);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Trabajo no encontrado" });
    }

    const closedJob = normalizeJobRow(result.rows[0]);
    let whatsapp: any = { status: "skipped", reason: "not_attempted" };

    try {
      whatsapp = await sendJobFinishedWhatsApp(closedJob);
    } catch (whatsappError: any) {
      whatsapp = {
        status: "error",
        message: whatsappError?.message || "Error enviando WhatsApp",
        code: whatsappError?.code ?? null,
      };

      console.error("Error enviando WhatsApp de trabajo finalizado:", {
        jobId: id,
        to: normalizeSpanishPhone(closedJob.customerPhone),
        contentSid: process.env.TWILIO_JOB_FINISHED_CONTENT_SID,
        message: whatsappError?.message,
        code: whatsappError?.code,
        status: whatsappError?.status,
        moreInfo: whatsappError?.moreInfo,
      });
    }

    res.json({ ok: true, whatsapp });
  } catch (error) {
    console.error("POST /api/jobs/:id/finish error:", error);
    res.status(500).json({ error: "Error cerrando trabajo" });
  }
});

app.delete("/api/jobs/:id", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const id = Number(req.params.id);

    await db.query(`DELETE FROM jobs WHERE id = $1`, [id]);

    res.json({ ok: true });
  } catch (error) {
    console.error("DELETE /api/jobs/:id error:", error);
    res.status(500).json({ error: "Error eliminando trabajo" });
  }
});

/* =========================================================
   TALLER OPERATOR (APK "Mobilink Taller")
   Endpoints propios autenticados por nombre+PIN (reusa
   requireRoadsideOperator). El rol lo decide techs.es_supervisor.
   NO tocan los /api/jobs del panel web.
========================================================= */

/**
 * ¿Es el mismo técnico? Los nombres viajan por tres sitios (columna `techs`,
 * lista `assignedNames` del trabajo y cabecera de la APK) y basta un acento,
 * una mayúscula o un espacio de más para que la comparación exacta falle y el
 * técnico vea "no tienes tareas" teniendo trabajo asignado.
 */
function mismoNombreTecnico(a: unknown, b: unknown) {
  const normaliza = (v: unknown) =>
    String(v ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toLowerCase();

  const na = normaliza(a);
  return na !== "" && na === normaliza(b);
}

/**
 * Idempotencia para la APK de taller.
 *
 * La cola offline reintenta lo que no pudo enviar. Si una petición llegó al
 * servidor pero la respuesta se perdió (timeout, cambio de red al salir del
 * taller), el reintento la aplicaría otra vez: dos fotos idénticas en el mismo
 * trabajo, o dos trabajos iguales. La clave viaja en la cabecera
 * `x-idempotency-key` y la genera el cliente al encolar, así que sobrevive al
 * reintento.
 *
 * Devuelve la respuesta ya guardada si esa clave se procesó antes.
 */
async function respuestaIdempotente(req: express.Request) {
  const clave = String(req.headers["x-idempotency-key"] ?? "").trim();
  if (!clave) return null;

  const r = await db.query(
    `SELECT respuesta FROM taller_idempotencia WHERE clave = $1 LIMIT 1`,
    [clave]
  );

  return r.rows.length > 0 ? r.rows[0].respuesta : null;
}

async function guardarIdempotencia(req: express.Request, respuesta: unknown) {
  const clave = String(req.headers["x-idempotency-key"] ?? "").trim();
  if (!clave) return;

  try {
    await db.query(
      `INSERT INTO taller_idempotencia (clave, respuesta, "createdAtMs")
       VALUES ($1, $2, $3)
       ON CONFLICT (clave) DO NOTHING`,
      [clave, JSON.stringify(respuesta), Date.now()]
    );
  } catch (error) {
    // Que falle el registro no debe tumbar la operación, que sí se ha hecho.
    console.error("guardarIdempotencia error:", error);
  }
}

async function getTallerOperator(techName: string) {
  let r = await db.query(
    `SELECT name, "es_supervisor", "workshopId" FROM techs WHERE name = $1 LIMIT 1`,
    [techName]
  );

  // Repliegue tolerante: mismo nombre con otra caja o sin acentos.
  if (r.rows.length === 0) {
    const todos = await db.query(`SELECT name, "es_supervisor", "workshopId" FROM techs`);
    const encontrado = todos.rows.find((t: any) => mismoNombreTecnico(t.name, techName));
    if (!encontrado) return null;
    r = { rows: [encontrado] } as any;
  }

  return {
    name: String(r.rows[0].name),
    esSupervisor: r.rows[0].es_supervisor === true,
    // null = el taller por defecto, que es como se ha comportado siempre.
    workshopId: r.rows[0].workshopId ?? null,
  };
}

// Ficha del operario logueado (para pintar el rol en la APK)
/**
 * Público: nombres que pueden entrar en la APK de taller.
 *
 * La APK usaba /api/roadside-operator/techs, que solo devuelve operarios con
 * código de asistencia en carretera: los técnicos de taller no salían y el
 * desplegable de la pantalla de login aparecía vacío.
 */
app.get("/api/taller-operator/techs-list", async (_req, res) => {
  try {
    const result = await db.query(`
      SELECT name
      FROM techs
      WHERE activo = true
        AND (NULLIF(TRIM(COALESCE("workshopPin", '')), '') IS NOT NULL
             OR NULLIF(TRIM(COALESCE("roadsideOperatorCode", '')), '') IS NOT NULL)
      ORDER BY name ASC
    `);

    res.json(result.rows.map((r: any) => ({ name: r.name })));
  } catch (error) {
    console.error("GET /api/taller-operator/techs-list error:", error);
    res.status(500).json({ error: "Error obteniendo operarios de taller" });
  }
});

/**
 * Público: login de la APK. Acepta el PIN de taller o el código de operario,
 * sin que el técnico tenga que saber cuál de los dos tiene.
 */
app.post("/api/taller-operator/login", async (req, res) => {
  try {
    const techName = String(req.body?.techName || "").trim();
    const code = String(req.body?.code || "").trim();

    if (!techName || !code) {
      return res.status(400).json({ error: "Faltan datos" });
    }

    const freno = await frenoLogin(req, res, "login-taller", techName);
    if (!freno) return;

    // El PIN de taller se guarda hasheado (ver verifyWorkshopPin): no se puede
    // comparar en claro contra "workshopPin", que queda a NULL en cuanto el PIN
    // heredado se migra en el primer login correcto.
    const porPin = await verifyWorkshopPin(techName, code);

    const esperado = await getExpectedRoadsideOperatorCode(techName);
    const porCodigo = Boolean(esperado) && code === esperado;

    if (!porPin && !porCodigo) {
      registrarFalloIntento(freno);
      return res.status(401).json({ error: "PIN incorrecto" });
    }
    registrarExitoIntento(freno);

    // El código de operario da además sesión unificada (Bearer) porque es la
    // que ya montaba /api/roadside-operator/login; con PIN de taller se entra
    // igual, solo con las cabeceras de operario.
    res.json({
      ok: true,
      techName,
      metodo: porPin ? "pin" : "codigo",
    });
  } catch (error) {
    console.error("POST /api/taller-operator/login error:", error);
    res.status(500).json({ error: "Error iniciando sesión" });
  }
});

app.get("/api/taller-operator/me", requireTallerOperator, async (req, res) => {
  try {
    const { techName } = (req as any).roadsideOperator as { techName: string };
    const op = await getTallerOperator(techName);
    if (!op) return res.status(404).json({ error: "Técnico no encontrado" });
    res.json({
      name: op.name,
      esSupervisor: op.esSupervisor,
      workshopId: op.workshopId,
      // Minutos de inactividad hasta que la tablet pide PIN o Face ID
      // (Configuración → Tiempos y radios).
      bloqueoTabletMin: ajustesActuales().bloqueoTabletMin,
    });
  } catch (error) {
    console.error("GET /api/taller-operator/me error:", error);
    res.status(500).json({ error: "Error obteniendo operario" });
  }
});

/* =========================================================
   MENSAJES AL OPERARIO (WorkPlanner → Mensajes ↔ app del taller)
   La lógica de a quién y qué se puede enviar está en
   src/modules/mensajesOperario.ts.
========================================================= */

async function mensajesConDestinos(where: string, params: unknown[]) {
  const m = await db.query(
    `SELECT id, "workshopId", autor, texto, urgente, "createdAtMs" FROM mensajes_operario ${where}
      ORDER BY "createdAtMs" DESC LIMIT 100`,
    params
  );
  const ids = m.rows.map((r: any) => Number(r.id));
  const d = ids.length
    ? await db.query(
        `SELECT d."mensajeId", d."techName", d."entregadoAtMs", d."leidoAtMs", t."tallerFcmToken", t."tallerAppVistoAtMs"
           FROM mensajes_operario_destino d LEFT JOIN techs t ON t.name = d."techName"
          WHERE d."mensajeId" = ANY($1) ORDER BY d."techName"`,
        [ids]
      )
    : { rows: [] as any[] };
  return m.rows.map((r: any) => ({
    id: Number(r.id),
    workshopId: r.workshopId ?? null,
    autor: r.autor,
    texto: r.texto,
    urgente: r.urgente === true,
    createdAtMs: Number(r.createdAtMs),
    destinos: d.rows
      .filter((x: any) => Number(x.mensajeId) === Number(r.id))
      .map((x: any) => ({
        techName: x.techName,
        entregadoAtMs: x.entregadoAtMs != null ? Number(x.entregadoAtMs) : null,
        leidoAtMs: x.leidoAtMs != null ? Number(x.leidoAtMs) : null,
        tieneApp: tieneAppTaller(x.tallerFcmToken, x.tallerAppVistoAtMs, Date.now()),
      })),
  }));
}

// Oficina: quién tiene la app del taller, para avisar al elegir destinatarios.
app.get("/api/mensajes-operario/con-app", requireSupervisorRole, async (_req, res) => {
  try {
    const r = await db.query(`SELECT name, "tallerFcmToken", "tallerAppVistoAtMs" FROM techs WHERE activo IS NOT FALSE`);
    const ahora = Date.now();
    res.json(r.rows.filter((t: any) => tieneAppTaller(t.tallerFcmToken, t.tallerAppVistoAtMs, ahora)).map((t: any) => t.name));
  } catch (e) {
    console.error("GET /api/mensajes-operario/con-app error:", e);
    res.json([]);
  }
});

// Oficina: enviar un mensaje a uno, a varios o a todos los del taller.
app.post("/api/mensajes-operario", requireSupervisorRole, async (req, res) => {
  try {
    const body = req.body ?? {};
    const v = validarMensaje(body.texto, body.para);
    if ("error" in v) return res.status(400).json({ error: v.error });
    const workshopId = String(body.workshopId ?? "").trim() || null;
    const t = await db.query(`SELECT name, activo, "workshopId" FROM techs`);
    const para = destinatariosMensaje(body.para, t.rows, workshopId);
    if (para.length === 0) return res.status(400).json({ error: "Ninguno de los elegidos está de alta." });
    const urgente = body.urgente === true;
    const autor = String(req.headers["x-user-name"] ?? "").trim() || "Oficina";
    const ahora = Date.now();
    const m = await db.query(
      `INSERT INTO mensajes_operario ("workshopId", autor, texto, urgente, "createdAtMs")
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [workshopId, autor, v.texto, urgente, ahora]
    );
    const id = Number(m.rows[0].id);
    for (const nombre of para) {
      await db.query(
        `INSERT INTO mensajes_operario_destino ("mensajeId", "techName") VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [id, nombre]
      );
      void avisarAppTaller(
        nombre,
        urgente ? `🚨 URGENTE · ${autor}` : `✉️ ${autor}`,
        v.texto,
        { type: "mensaje", mensajeId: String(id) },
        urgente
      );
    }
    const [creado] = await mensajesConDestinos(`WHERE id = $1`, [id]);
    res.json(creado);
  } catch (e) {
    console.error("POST /api/mensajes-operario error:", e);
    res.status(500).json({ error: "Error enviando el mensaje" });
  }
});

// Oficina: lo enviado en los últimos días, con quién lo ha leído.
app.get("/api/mensajes-operario", requireSupervisorRole, async (req, res) => {
  try {
    const dias = Math.min(30, Math.max(1, Number(req.query.dias) || 2));
    res.json(await mensajesConDestinos(`WHERE "createdAtMs" > $1`, [Date.now() - dias * 24 * 60 * 60 * 1000]));
  } catch (e) {
    console.error("GET /api/mensajes-operario error:", e);
    res.status(500).json({ error: "Error cargando los mensajes" });
  }
});

// App del taller: mis mensajes. Al pedirlos quedan como entregados.
app.get("/api/taller-operator/mensajes", requireTallerOperator, async (req, res) => {
  try {
    const { techName } = (req as any).roadsideOperator as { techName: string };
    // La app pregunta cada 15 s: con esto se sabe que este técnico la tiene.
    await db.query(`UPDATE techs SET "tallerAppVistoAtMs" = $2 WHERE name = $1`, [techName, Date.now()]);
    await db.query(
      `UPDATE mensajes_operario_destino SET "entregadoAtMs" = $2
        WHERE "techName" = $1 AND "entregadoAtMs" IS NULL`,
      [techName, Date.now()]
    );
    const r = await db.query(
      `SELECT m.id, m.autor, m.texto, m.urgente, m."createdAtMs", d."leidoAtMs"
         FROM mensajes_operario m JOIN mensajes_operario_destino d ON d."mensajeId" = m.id
        WHERE d."techName" = $1
        ORDER BY m."createdAtMs" DESC LIMIT 50`,
      [techName]
    );
    res.json(
      r.rows.map((x: any) => ({
        id: Number(x.id),
        autor: x.autor,
        texto: x.texto,
        urgente: x.urgente === true,
        createdAtMs: Number(x.createdAtMs),
        leidoAtMs: x.leidoAtMs != null ? Number(x.leidoAtMs) : null,
      }))
    );
  } catch (e) {
    console.error("GET /api/taller-operator/mensajes error:", e);
    res.status(500).json({ error: "Error cargando los mensajes" });
  }
});

// App del taller: «Leído» (o «Recibido» en un urgente).
app.post("/api/taller-operator/mensajes/:id/leido", requireTallerOperator, async (req, res) => {
  try {
    const { techName } = (req as any).roadsideOperator as { techName: string };
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Mensaje no válido" });
    const ahora = Date.now();
    await db.query(
      `UPDATE mensajes_operario_destino
          SET "leidoAtMs" = COALESCE("leidoAtMs", $3), "entregadoAtMs" = COALESCE("entregadoAtMs", $3)
        WHERE "mensajeId" = $1 AND "techName" = $2`,
      [id, techName, ahora]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error("POST /api/taller-operator/mensajes/:id/leido error:", e);
    res.status(500).json({ error: "Error marcando el mensaje" });
  }
});

// App del taller: el técnico ha pulsado «Ver la tarea». Para la alarma de
// los repetidos y la oficina lo ve en Operativo 2 y en Pantalla técnicos.
app.post("/api/taller-operator/jobs/:id/visto", requireTallerOperator, async (req, res) => {
  try {
    const { techName } = (req as any).roadsideOperator as { techName: string };
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Trabajo no válido" });
    const ahora = Date.now();
    // Si no había aviso apuntado (trabajo de antes de esto), se crea ya visto.
    await db.query(
      `INSERT INTO avisos_trabajo ("jobId", "techName", "avisadoAtMs", "vistoAtMs", reenvios, "ultimoAvisoAtMs")
       VALUES ($1, $2, $3, $3, 0, $3)
       ON CONFLICT ("jobId", "techName") DO UPDATE SET "vistoAtMs" = COALESCE(avisos_trabajo."vistoAtMs", $3)`,
      [id, techName, ahora]
    );
    res.json({ ok: true, vistoAtMs: ahora });
  } catch (e) {
    console.error("POST /api/taller-operator/jobs/:id/visto error:", e);
    res.status(500).json({ error: "Error marcando el trabajo como visto" });
  }
});

// Panel: los avisos de los trabajos activos, para pintar «visto» o «sin ver».
app.get("/api/avisos-trabajo", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {
    const r = await db.query(
      `SELECT a.*, t."tallerFcmToken", t."tallerAppVistoAtMs"
         FROM avisos_trabajo a JOIN jobs j ON j.id = a."jobId"
         LEFT JOIN techs t ON t.name = a."techName"
        WHERE j.status = 'activo'`
    );
    res.json(r.rows.map(filaAviso));
  } catch (e) {
    console.error("GET /api/avisos-trabajo error:", e);
    res.json([]);
  }
});

// Panel: «🔔 Volver a avisar» a un técnico que no lo ha visto.
app.post("/api/avisos-trabajo/:jobId/reavisar", requireSupervisorRole, async (req, res) => {
  try {
    const jobId = Number(req.params.jobId);
    const techName = String(req.body?.techName ?? "").trim();
    if (!Number.isFinite(jobId) || !techName) return res.status(400).json({ error: "Faltan datos" });
    const j = await db.query(`SELECT id, plate, status, "assignedNames", "quickEntryLabel", template FROM jobs WHERE id = $1`, [jobId]);
    if (!j.rows[0] || j.rows[0].status !== "activo") return res.status(400).json({ error: "El trabajo no está activo" });
    const ahora = Date.now();
    await db.query(
      `INSERT INTO avisos_trabajo ("jobId", "techName", "avisadoAtMs", "vistoAtMs", reenvios, "ultimoAvisoAtMs")
       VALUES ($1, $2, $3, NULL, 0, $3)
       ON CONFLICT ("jobId", "techName") DO UPDATE SET "ultimoAvisoAtMs" = $3`,
      [jobId, techName, ahora]
    );
    pushTrabajoNuevo(j.rows[0], techName, true);
    res.json({ ok: true });
  } catch (e) {
    console.error("POST /api/avisos-trabajo/:jobId/reavisar error:", e);
    res.status(500).json({ error: "Error repitiendo el aviso" });
  }
});

// App del taller: su token de avisos push (aparte del de Assist).
app.post("/api/taller-operator/register-token", requireTallerOperator, async (req, res) => {
  try {
    const { techName } = (req as any).roadsideOperator as { techName: string };
    const token = String(req.body?.fcmToken || "").trim();
    if (!token) return res.status(400).json({ error: "Token requerido" });
    await db.query(`UPDATE techs SET "tallerFcmToken" = $1 WHERE name = $2`, [token, techName]);
    res.json({ ok: true });
  } catch (e) {
    console.error("POST /api/taller-operator/register-token error:", e);
    res.status(500).json({ error: "Error registrando el token" });
  }
});

// Trabajos visibles (scope=live). Operario: solo los suyos. Supervisor: todos.
app.get("/api/taller-operator/jobs", requireTallerOperator, async (req, res) => {
  try {
    const { techName } = (req as any).roadsideOperator as { techName: string };
    const op = await getTallerOperator(techName);
    if (!op) return res.status(404).json({ error: "Técnico no encontrado" });

    const cutoff = Date.now() - 3 * 24 * 60 * 60 * 1000;
    const result = await db.query(
      `SELECT * FROM jobs
       WHERE status <> 'cerrado'
          OR COALESCE("closedAtMs", "createdAtMs", 0) > $1
       ORDER BY id DESC`,
      [cutoff]
    );
    let jobs = result.rows.map(normalizeJobRow);
    if (!op.esSupervisor) {
      jobs = jobs.filter(
        (j: any) =>
          Array.isArray(j.assignedNames) &&
          j.assignedNames.some((n: unknown) => mismoNombreTecnico(n, op.name))
      );
    }
    res.json(jobs);
  } catch (error) {
    console.error("GET /api/taller-operator/jobs error:", error);
    res.status(500).json({ error: "Error obteniendo trabajos" });
  }
});

// Lista de técnicos para asignar (solo supervisor)
app.get("/api/taller-operator/techs", requireTallerOperator, async (req, res) => {
  try {
    const { techName } = (req as any).roadsideOperator as { techName: string };
    const op = await getTallerOperator(techName);
    if (!op) return res.status(404).json({ error: "Técnico no encontrado" });
    if (!op.esSupervisor) return res.status(403).json({ error: "Solo supervisores" });

    const result = await db.query(
      `SELECT name, status, blocked FROM techs ORDER BY name ASC`
    );
    res.json(
      result.rows.map((r: any) => ({
        name: String(r.name),
        status: r.status ?? "",
        blocked: r.blocked === true,
      }))
    );
  } catch (error) {
    console.error("GET /api/taller-operator/techs error:", error);
    res.status(500).json({ error: "Error obteniendo técnicos" });
  }
});

// Crear/asignar trabajo (solo supervisor)
app.post("/api/taller-operator/jobs", requireTallerOperator, async (req, res) => {
  try {
    // Sin esto, un reintento de la cola crea un segundo trabajo idéntico: el id
    // se genera con Date.now() en cada intento, así que no colisiona y pasan los
    // dos.
    const yaCreado = await respuestaIdempotente(req);
    if (yaCreado) return res.json(yaCreado);

    const { techName } = (req as any).roadsideOperator as { techName: string };
    const op = await getTallerOperator(techName);
    if (!op) return res.status(404).json({ error: "Técnico no encontrado" });
    if (!op.esSupervisor) return res.status(403).json({ error: "Solo supervisores" });

    const body = req.body ?? {};
    const plate = String(body.plate ?? "").trim().toUpperCase();
    if (!plate) return res.status(400).json({ error: "La matrícula es obligatoria" });

    const assignedNames = Array.isArray(body.assignedNames)
      ? body.assignedNames.map((n: unknown) => String(n || "").trim()).filter(Boolean)
      : [];

    /*
     * El id NO es el reloj, aunque aquí se usara para las dos cosas.
     *
     * `id` valía también como `createdAtMs`, que es de donde venía la
     * tentación. Pero `jobs.id` es SERIAL —INTEGER de cuatro bytes— y un
     * `Date.now()` no cabe: Postgres lo rechaza con «integer out of range» y
     * el alta desde la APK se cae con un 500 genérico.
     *
     * Son dos datos distintos y ahora se calculan por separado: el id se lo
     * pregunta a la tabla (`server/core/idDeTrabajo.ts`, con el porqué) y la
     * hora de creación sigue siendo el reloj, que es lo que es.
     */
    const creadoAtMs = Date.now();
    const workshopId = String(body.workshopId ?? "").trim() || null;

    let result: any = null;
    for (let intento = 1; ; intento++) {
      const id = await siguienteIdDeTrabajo(db);
      try {
        result = await db.query(
          `INSERT INTO jobs (
             id, area, plate, urgent, status, "assignedNames", reason,
             "customerName", "customerPhone", "createdAtMs",
             "workedAccumulatedMinutes", "pausedAccumulatedMinutes", "workshopId"
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0,0,$11)
           RETURNING *`,
          [
            id,
            String(body.area ?? "mecanica"),
            plate,
            !!body.urgent,
            "espera",
            JSON.stringify(assignedNames),
            String(body.reason ?? "").trim(),
            String(body.customerName ?? "").trim(),
            String(body.customerPhone ?? "").trim(),
            creadoAtMs,
            workshopId,
          ]
        );
        break;
      } catch (e) {
        // Dos tablets dando de alta a la vez leen el mismo máximo. Se repite
        // con el siguiente número, y SOLO ante clave duplicada: repetir un
        // error de tipo o de columna no lo arregla.
        if (!esClaveDuplicada(e) || intento >= INTENTOS_DE_ID) throw e;
      }
    }

    const creado = normalizeJobRow(result.rows[0]);
    await guardarIdempotencia(req, creado);
    res.json(creado);
  } catch (error) {
    console.error("POST /api/taller-operator/jobs error:", error);
    res.status(500).json({ error: "Error creando trabajo" });
  }
});

// Reasignar trabajo (solo supervisor)
app.put("/api/taller-operator/jobs/:id/assign", requireTallerOperator, async (req, res) => {
  try {
    const { techName } = (req as any).roadsideOperator as { techName: string };
    const op = await getTallerOperator(techName);
    if (!op) return res.status(404).json({ error: "Técnico no encontrado" });
    if (!op.esSupervisor) return res.status(403).json({ error: "Solo supervisores" });

    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });

    const assignedNames = Array.isArray(req.body?.assignedNames)
      ? req.body.assignedNames.map((n: unknown) => String(n || "").trim()).filter(Boolean)
      : [];

    const result = await db.query(
      `UPDATE jobs SET "assignedNames" = $1 WHERE id = $2 RETURNING *`,
      [JSON.stringify(assignedNames), id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "Trabajo no encontrado" });
    res.json(normalizeJobRow(result.rows[0]));
  } catch (error) {
    console.error("PUT /api/taller-operator/jobs/:id/assign error:", error);
    res.status(500).json({ error: "Error reasignando trabajo" });
  }
});

// Cambiar estado del trabajo (operario: solo los suyos; supervisor: cualquiera)
// status admitido: activo (empezar/reanudar) | parado (pausar) | cerrado (finalizar) | espera
app.put("/api/taller-operator/jobs/:id/status", requireTallerOperator, async (req, res) => {
  try {
    const { techName } = (req as any).roadsideOperator as { techName: string };
    const op = await getTallerOperator(techName);
    if (!op) return res.status(404).json({ error: "Técnico no encontrado" });

    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });

    const status = String(req.body?.status ?? "").trim();
    const ALLOWED = new Set(["activo", "parado", "cerrado", "espera"]);
    if (!ALLOWED.has(status)) return res.status(400).json({ error: "Estado no válido" });

    const jr = await db.query(`SELECT * FROM jobs WHERE id = $1 LIMIT 1`, [id]);
    if (jr.rows.length === 0) return res.status(404).json({ error: "Trabajo no encontrado" });
    const job = normalizeJobRow(jr.rows[0]);

    // Autorización: el operario solo puede tocar trabajos donde esté asignado
    if (!op.esSupervisor && !(job.assignedNames || []).includes(op.name)) {
      return res.status(403).json({ error: "No estás asignado a este trabajo" });
    }

    const now = Date.now();
    let startedAtMs: number | null = job.startedAtMs ?? null;
    let pausedAtMs: number | null = job.pausedAtMs ?? null;
    let pausedAcc: number = Number(job.pausedAccumulatedMinutes ?? 0);
    let workedAcc: number = Number(job.workedAccumulatedMinutes ?? 0);
    let actualMinutes: number | null = job.actualMinutes ?? null;
    let closedAtMs: number | null = job.closedAtMs ?? null;

    if (status === "activo") {
      if (pausedAtMs != null) {
        // reanudar: acumula el tramo de pausa
        pausedAcc += Math.max(0, Math.round((now - pausedAtMs) / 60000));
        pausedAtMs = null;
      } else if (startedAtMs == null) {
        // empezar por primera vez
        startedAtMs = now;
      }
      closedAtMs = null;
    } else if (status === "parado") {
      if (startedAtMs != null && pausedAtMs == null) pausedAtMs = now;
    } else if (status === "cerrado") {
      if (pausedAtMs != null) {
        pausedAcc += Math.max(0, Math.round((now - pausedAtMs) / 60000));
        pausedAtMs = null;
      }
      closedAtMs = now;
      const started = startedAtMs ?? now;
      actualMinutes = Math.max(0, Math.round((closedAtMs - started) / 60000) - pausedAcc);
      workedAcc = actualMinutes;
    } else if (status === "espera") {
      // volver a la cola (sin cambios de tiempo)
      pausedAtMs = null;
    }

    const result = await db.query(
      `UPDATE jobs SET
         status = $1,
         "startedAtMs" = $2,
         "pausedAtMs" = $3,
         "pausedAccumulatedMinutes" = $4,
         "workedAccumulatedMinutes" = $5,
         "actualMinutes" = $6,
         "closedAtMs" = $7
       WHERE id = $8
       RETURNING *`,
      [status, startedAtMs, pausedAtMs, pausedAcc, workedAcc, actualMinutes, closedAtMs, id]
    );
    res.json(normalizeJobRow(result.rows[0]));
  } catch (error) {
    console.error("PUT /api/taller-operator/jobs/:id/status error:", error);
    res.status(500).json({ error: "Error cambiando estado" });
  }
});

// ¿Puede este operario tocar este trabajo? (asignado o supervisor)
async function tallerCanAccessJob(op: { name: string; esSupervisor: boolean }, jobId: number) {
  if (op.esSupervisor) return true;
  const jr = await db.query(`SELECT "assignedNames" FROM jobs WHERE id = $1 LIMIT 1`, [jobId]);
  if (jr.rows.length === 0) return false;
  const names = safeJsonParse(jr.rows[0].assignedNames, [] as string[]);
  return Array.isArray(names) && names.includes(op.name);
}

// Listar fotos de un trabajo
/**
 * Los ficheros de un trabajo, para el panel.
 *
 * La ruta de al lado sirve lo mismo, pero solo a un operario con su PIN: la
 * usa la APK. El histórico lo mira una persona desde el panel, y sin esto las
 * fotos del patio existen en la base y no hay forma de verlas.
 *
 * Solo lee. El alta de ficheros sigue siendo cosa de la APK.
 */
app.get("/api/jobs/:id/files", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });

    const result = await db.query(
      `SELECT id, url, "fileName", "techName", "createdAtMs", tipo
       FROM job_files WHERE "jobId" = $1 ORDER BY "createdAtMs" ASC`,
      [id]
    );

    /*
     * Enlace firmado, como el resto de fotos desde #436: la URL guardada es la
     * pública del día que se subió el fichero, y solo sirve mientras el bucket
     * siga marcado como público —una casilla del panel de Supabase que no
     * controla este repositorio—. Sin esto la galería del histórico enseñaría
     * marcos rotos y nadie sabría por qué.
     */
    const filas = await firmarEnFilas(result.rows);

    res.json(
      filas.map((r: any) => ({
        id: Number(r.id),
        url: r.url,
        fileName: r.fileName ?? null,
        techName: r.techName ?? null,
        createdAtMs: Number(r.createdAtMs) || null,
        tipo: r.tipo ?? null,
      }))
    );
  } catch (error) {
    console.error("GET /api/jobs/:id/files error:", error);
    res.status(500).json({ error: "Error cargando los ficheros del trabajo" });
  }
});

app.get("/api/taller-operator/jobs/:id/files", requireTallerOperator, async (req, res) => {
  try {
    const { techName } = (req as any).roadsideOperator as { techName: string };
    const op = await getTallerOperator(techName);
    if (!op) return res.status(404).json({ error: "Técnico no encontrado" });
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    if (!(await tallerCanAccessJob(op, id))) {
      return res.status(403).json({ error: "Sin acceso a este trabajo" });
    }
    const result = await db.query(
      `SELECT id, url, "fileName", "techName", "createdAtMs", tipo
       FROM job_files WHERE "jobId" = $1 ORDER BY "createdAtMs" ASC`,
      [id]
    );
    res.json(
      result.rows.map((r: any) => ({
        id: Number(r.id),
        url: r.url,
        fileName: r.fileName ?? null,
        techName: r.techName ?? null,
        createdAtMs: Number(r.createdAtMs),
        tipo: r.tipo ?? "foto",
      }))
    );
  } catch (error) {
    console.error("GET /api/taller-operator/jobs/:id/files error:", error);
    res.status(500).json({ error: "Error obteniendo fotos" });
  }
});

// Subir foto a un trabajo
app.post(
  "/api/taller-operator/jobs/:id/files",
  requireTallerOperator,
  upload.single("file"),
  async (req, res) => {
    try {
      // Reintento de la cola offline: la foto ya se subió, se devuelve la
      // misma respuesta en vez de dejar dos copias en el trabajo.
      const yaHecho = await respuestaIdempotente(req);
      if (yaHecho) return res.json(yaHecho);

      const { techName } = (req as any).roadsideOperator as { techName: string };
      const op = await getTallerOperator(techName);
      if (!op) return res.status(404).json({ error: "Técnico no encontrado" });
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
      if (!req.file) return res.status(400).json({ error: "No se recibió archivo" });
      if (!(await tallerCanAccessJob(op, id))) {
        return res.status(403).json({ error: "Sin acceso a este trabajo" });
      }

      const mimeToExt: Record<string, string> = {
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp",
      };
      const ext = mimeToExt[req.file.mimetype] ?? "jpg";
      // 'firma' o 'foto'. La firma del cliente es única por trabajo: si se
      // repite, la nueva sustituye a la anterior en vez de acumular garabatos.
      const tipo = String((req.body as any)?.tipo ?? "foto").trim() === "firma"
        ? "firma"
        : "foto";
      const storagePath = `taller/${id}/${tipo}_${Date.now()}.${ext}`;

      const { error: uploadError } = await supabase.storage
        .from(SUPABASE_ROADSIDE_BUCKET)
        .upload(storagePath, req.file.buffer, {
          contentType: req.file.mimetype,
          upsert: false,
        });
      if (uploadError) throw new Error(uploadError.message);

      const { data: publicData } = supabase.storage
        .from(SUPABASE_ROADSIDE_BUCKET)
        .getPublicUrl(storagePath);

      if (tipo === "firma") {
        await db.query(`DELETE FROM job_files WHERE "jobId" = $1 AND tipo = 'firma'`, [id]);
      }

      const result = await db.query(
        `INSERT INTO job_files ("jobId", url, "fileName", "techName", "createdAtMs", tipo)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [id, publicData.publicUrl, req.file.originalname, op.name, Date.now(), tipo]
      );
      const row = result.rows[0];
      const respuesta = {
        id: Number(row.id),
        url: row.url,
        fileName: row.fileName ?? null,
        techName: row.techName ?? null,
        createdAtMs: Number(row.createdAtMs),
        tipo: row.tipo ?? "foto",
      };
      await guardarIdempotencia(req, respuesta);
      res.json(respuesta);
    } catch (error) {
      console.error("POST /api/taller-operator/jobs/:id/files error:", error);
      res.status(500).json({ error: "Error subiendo foto" });
    }
  }
);

/* =========================================================
   CHECKLISTS — plantillas (WorkPlanner) y estado por trabajo (APK)
========================================================= */

/** Normaliza los ítems que llegan del editor: texto obligatorio, resto opcional. */
function normalizaItemsPlantilla(valor: unknown) {
  if (!Array.isArray(valor)) return [];
  return valor
    .map((item: any) => ({
      texto: String(item?.texto ?? "").trim(),
      obligatorio: item?.obligatorio === true,
    }))
    .filter((item) => item.texto !== "");
}

// Plantillas: listado para el panel (incluye las desactivadas si se pide)
app.get("/api/checklist-plantillas", requirePanelRole, async (req, res) => {
  try {
    const incluirInactivas = String(req.query.incluirInactivas || "") === "true";
    const result = await db.query(
      `SELECT * FROM checklist_plantillas
       ${incluirInactivas ? "" : "WHERE activo = true"}
       ORDER BY nombre ASC`
    );
    res.json(result.rows.map(normalizaPlantillaRow));
  } catch (error) {
    console.error("GET /api/checklist-plantillas error:", error);
    res.status(500).json({ error: "Error obteniendo las plantillas" });
  }
});

function normalizaPlantillaRow(row: any) {
  return {
    id: Number(row.id),
    nombre: row.nombre,
    area: row.area ?? null,
    items: Array.isArray(row.items) ? row.items : safeJsonParse(row.items, []),
    activo: row.activo !== false,
    workshopId: row.workshopId ?? null,
    createdAtMs: Number(row.createdAtMs),
    updatedAtMs: Number(row.updatedAtMs),
  };
}

app.post("/api/checklist-plantillas", requireSupervisorRole, async (req, res) => {
  try {
    const nombre = String(req.body?.nombre ?? "").trim();
    if (!nombre) return res.status(400).json({ error: "El nombre es obligatorio" });

    const items = normalizaItemsPlantilla(req.body?.items);
    const ahora = Date.now();

    const result = await db.query(
      `INSERT INTO checklist_plantillas
         (nombre, area, items, activo, "workshopId", "createdAtMs", "updatedAtMs")
       VALUES ($1, $2, $3, true, $4, $5, $5)
       RETURNING *`,
      [
        nombre,
        String(req.body?.area ?? "").trim() || null,
        JSON.stringify(items),
        String(req.body?.workshopId ?? "").trim() || null,
        ahora,
      ]
    );

    res.json(normalizaPlantillaRow(result.rows[0]));
  } catch (error) {
    console.error("POST /api/checklist-plantillas error:", error);
    res.status(500).json({ error: "Error creando la plantilla" });
  }
});

app.put("/api/checklist-plantillas/:id", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });

    const nombre = String(req.body?.nombre ?? "").trim();
    if (!nombre) return res.status(400).json({ error: "El nombre es obligatorio" });

    const result = await db.query(
      `UPDATE checklist_plantillas
       SET nombre = $1, area = $2, items = $3, activo = $4, "updatedAtMs" = $5
       WHERE id = $6
       RETURNING *`,
      [
        nombre,
        String(req.body?.area ?? "").trim() || null,
        JSON.stringify(normalizaItemsPlantilla(req.body?.items)),
        req.body?.activo !== false,
        Date.now(),
        id,
      ]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Plantilla no encontrada" });
    }
    res.json(normalizaPlantillaRow(result.rows[0]));
  } catch (error) {
    console.error("PUT /api/checklist-plantillas/:id error:", error);
    res.status(500).json({ error: "Error guardando la plantilla" });
  }
});

// Baja lógica: los trabajos ya hechos conservan su copia, pero la plantilla
// deja de ofrecerse. Borrarla de verdad rompería el histórico.
app.delete("/api/checklist-plantillas/:id", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });

    await db.query(
      `UPDATE checklist_plantillas SET activo = false, "updatedAtMs" = $1 WHERE id = $2`,
      [Date.now(), id]
    );
    res.json({ ok: true, id });
  } catch (error) {
    console.error("DELETE /api/checklist-plantillas/:id error:", error);
    res.status(500).json({ error: "Error desactivando la plantilla" });
  }
});

// ── La APK ────────────────────────────────────────────────

// Plantillas activas, para que el técnico elija cuál aplicar.
app.get("/api/taller-operator/checklist-plantillas", requireTallerOperator, async (_req, res) => {
  try {
    const result = await db.query(
      `SELECT * FROM checklist_plantillas WHERE activo = true ORDER BY nombre ASC`
    );
    res.json(result.rows.map(normalizaPlantillaRow));
  } catch (error) {
    console.error("GET /api/taller-operator/checklist-plantillas error:", error);
    res.status(500).json({ error: "Error obteniendo las plantillas" });
  }
});

function normalizaChecklistRow(row: any) {
  return {
    jobId: Number(row.jobId),
    plantillaId: row.plantillaId != null ? Number(row.plantillaId) : null,
    nombre: row.nombre ?? null,
    items: Array.isArray(row.items) ? row.items : safeJsonParse(row.items, []),
    updatedAtMs: Number(row.updatedAtMs),
  };
}

app.get("/api/taller-operator/jobs/:id/checklist", requireTallerOperator, async (req, res) => {
  try {
    const { techName } = (req as any).roadsideOperator as { techName: string };
    const op = await getTallerOperator(techName);
    if (!op) return res.status(404).json({ error: "Técnico no encontrado" });

    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    if (!(await tallerCanAccessJob(op, id))) {
      return res.status(403).json({ error: "Sin acceso a este trabajo" });
    }

    const result = await db.query(`SELECT * FROM job_checklists WHERE "jobId" = $1`, [id]);
    res.json(result.rows.length > 0 ? normalizaChecklistRow(result.rows[0]) : null);
  } catch (error) {
    console.error("GET /api/taller-operator/jobs/:id/checklist error:", error);
    res.status(500).json({ error: "Error obteniendo el checklist" });
  }
});

// Aplica una plantilla al trabajo. Copia los ítems: si luego alguien edita la
// plantilla, lo ya comprobado no cambia.
app.post("/api/taller-operator/jobs/:id/checklist", requireTallerOperator, async (req, res) => {
  try {
    const { techName } = (req as any).roadsideOperator as { techName: string };
    const op = await getTallerOperator(techName);
    if (!op) return res.status(404).json({ error: "Técnico no encontrado" });

    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    if (!(await tallerCanAccessJob(op, id))) {
      return res.status(403).json({ error: "Sin acceso a este trabajo" });
    }

    const plantillaId = Number(req.body?.plantillaId);
    if (!Number.isFinite(plantillaId)) {
      return res.status(400).json({ error: "Plantilla no válida" });
    }

    const plantilla = await db.query(
      `SELECT * FROM checklist_plantillas WHERE id = $1 LIMIT 1`,
      [plantillaId]
    );
    if (plantilla.rows.length === 0) {
      return res.status(404).json({ error: "Plantilla no encontrada" });
    }

    const origen = normalizaPlantillaRow(plantilla.rows[0]);
    const items = origen.items.map((item: any) => ({
      texto: String(item?.texto ?? ""),
      obligatorio: item?.obligatorio === true,
      hecho: false,
      hechoAtMs: null,
      tecnico: null,
    }));
    const ahora = Date.now();

    const result = await db.query(
      `INSERT INTO job_checklists ("jobId", "plantillaId", nombre, items, "updatedAtMs")
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT ("jobId") DO UPDATE SET
         "plantillaId" = EXCLUDED."plantillaId",
         nombre = EXCLUDED.nombre,
         items = EXCLUDED.items,
         "updatedAtMs" = EXCLUDED."updatedAtMs"
       RETURNING *`,
      [id, origen.id, origen.nombre, JSON.stringify(items), ahora]
    );

    res.json(normalizaChecklistRow(result.rows[0]));
  } catch (error) {
    console.error("POST /api/taller-operator/jobs/:id/checklist error:", error);
    res.status(500).json({ error: "Error aplicando el checklist" });
  }
});

/**
 * Marca o desmarca UN ítem por su índice.
 *
 * Deliberadamente no se envía la lista entera: con dos técnicos en el mismo
 * trabajo, o con la tablet reenviando la cola, el último en guardar borraría lo
 * que marcó el otro. Es el mismo problema que tuvimos con los recordatorios de
 * la agenda.
 */
app.put("/api/taller-operator/jobs/:id/checklist/:indice", requireTallerOperator, async (req, res) => {
  try {
    const { techName } = (req as any).roadsideOperator as { techName: string };
    const op = await getTallerOperator(techName);
    if (!op) return res.status(404).json({ error: "Técnico no encontrado" });

    const id = Number(req.params.id);
    const indice = Number(req.params.indice);
    if (!Number.isFinite(id) || !Number.isFinite(indice)) {
      return res.status(400).json({ error: "Petición no válida" });
    }
    if (!(await tallerCanAccessJob(op, id))) {
      return res.status(403).json({ error: "Sin acceso a este trabajo" });
    }

    const actual = await db.query(`SELECT * FROM job_checklists WHERE "jobId" = $1`, [id]);
    if (actual.rows.length === 0) {
      return res.status(404).json({ error: "Este trabajo no tiene checklist" });
    }

    const checklist = normalizaChecklistRow(actual.rows[0]);
    if (indice < 0 || indice >= checklist.items.length) {
      return res.status(400).json({ error: "Ítem no válido" });
    }

    const hecho = req.body?.hecho !== false;
    const items = checklist.items.map((item: any, i: number) =>
      i === indice
        ? {
            ...item,
            hecho,
            hechoAtMs: hecho ? Date.now() : null,
            tecnico: hecho ? op.name : null,
          }
        : item
    );

    const result = await db.query(
      `UPDATE job_checklists SET items = $1, "updatedAtMs" = $2 WHERE "jobId" = $3 RETURNING *`,
      [JSON.stringify(items), Date.now(), id]
    );

    res.json(normalizaChecklistRow(result.rows[0]));
  } catch (error) {
    console.error("PUT /api/taller-operator/jobs/:id/checklist/:indice error:", error);
    res.status(500).json({ error: "Error marcando el ítem" });
  }
});

/* =========================================================
   PRESENCIA OPERATOR (APK Mobilink Presencia — fichaje)
   Auth por empleado (sea_employees) + PIN verificado con el
   RPC pres_login (pgcrypto). Cabeceras en cada petición:
   x-presencia-employee (uuid) + x-presencia-pin.
========================================================= */

async function verificarPinPresencia(employeeId: string, pin: string): Promise<boolean> {
  if (!employeeId || !pin) return false;
  const { data, error } = await supabase.rpc("pres_login", {
    p_employee_id: employeeId,
    p_pin: pin,
  });
  if (error) {
    console.error("pres_login RPC error:", error);
    return false;
  }
  return data === true;
}

function requirePresenciaEmployee(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  void (async () => {
    const employeeId = String(req.headers["x-presencia-employee"] || "").trim();
    const pin = String(req.headers["x-presencia-pin"] || "").trim();
    if (!(await verificarPinPresencia(employeeId, pin))) {
      return res.status(401).json({ error: "Empleado o PIN incorrecto" });
    }
    (req as any).presenciaEmployeeId = employeeId;
    next();
  })().catch((error) => {
    console.error("requirePresenciaEmployee error:", error);
    res.status(500).json({ error: "Error validando empleado" });
  });
}

// Lista de empleados activos (para el selector del login; sin datos sensibles)
app.get("/api/presencia-operator/employees", async (_req, res) => {
  try {
    const { data, error } = await supabase
      .from("sea_employees")
      .select("id, nombre, apellidos, cargo")
      .eq("activo", true)
      .order("nombre");
    if (error) throw error;
    res.json(data ?? []);
  } catch (error) {
    console.error("GET /api/presencia-operator/employees error:", error);
    res.status(500).json({ error: "Error obteniendo empleados" });
  }
});

// Login: valida el PIN del empleado. El PIN lo asigna un responsable desde la
// ficha de empleado (PUT /api/sea-core/employees/:id/pin); sin PIN no hay acceso.
app.post("/api/presencia-operator/login", async (req, res) => {
  try {
    const employeeId = String(req.body?.employeeId || "").trim();
    const pin = String(req.body?.pin || "").trim();
    const freno = await frenoLogin(req, res, "login-presencia", employeeId);
    if (!freno) return;
    if (!(await verificarPinPresencia(employeeId, pin))) {
      registrarFalloIntento(freno);
      return res.status(401).json({ error: "Empleado o PIN incorrecto" });
    }
    registrarExitoIntento(freno);
    const { data } = await supabase
      .from("sea_employees")
      .select("id, nombre, apellidos, cargo")
      .eq("id", employeeId)
      .single();
    res.json({ ok: true, employee: data });
  } catch (error) {
    console.error("POST /api/presencia-operator/login error:", error);
    res.status(500).json({ error: "Error iniciando sesión" });
  }
});

/* =========================================================
   SEA CORE — PIN de empleado (administración)
   Única vía para asignar el PIN de las APKs de operario
   (Presencia, Safety, ToolControl). Antes lo registraba el
   primer PIN que se tecleara en el login, lo que permitía
   apropiarse de la identidad de un compañero sin PIN.
========================================================= */

// Empleados activos y si tienen PIN asignado (nunca se devuelve el PIN).
app.get("/api/sea-core/employees/pin-status", async (req, res) => {
  try {
    const admin = await verificarAdminApp(req);
    if (!admin.ok) return res.status(403).json({ error: admin.error });
    const { data, error } = await supabase
      .from("sea_employees")
      .select("id, nombre, apellidos, codigo_operario, pin_hash, activo")
      .eq("activo", true)
      .order("nombre");
    if (error) throw error;
    res.json(
      (data ?? []).map((e: any) => ({
        id: e.id,
        nombre: e.nombre,
        apellidos: e.apellidos,
        codigoOperario: e.codigo_operario,
        tienePin: Boolean(e.pin_hash),
      }))
    );
  } catch (error) {
    console.error("GET /api/sea-core/employees/pin-status error:", error);
    res.status(500).json({ error: "Error consultando el estado de los PIN" });
  }
});

// Asigna (o revoca, con pin vacío) el PIN de un empleado.
app.put("/api/sea-core/employees/:id/pin", async (req, res) => {
  try {
    const admin = await verificarAdminApp(req);
    if (!admin.ok) return res.status(403).json({ error: admin.error });
    const employeeId = String(req.params.id || "").trim();
    const pin = String(req.body?.pin ?? "").trim();
    if (!employeeId) return res.status(400).json({ error: "Empleado requerido" });
    if (pin && !/^\d{4,8}$/.test(pin)) {
      return res.status(400).json({ error: "El PIN debe tener entre 4 y 8 dígitos" });
    }
    const { data, error } = await supabase.rpc("sea_set_employee_pin", {
      p_employee_id: employeeId,
      p_pin: pin || null,
    });
    if (error) throw error;
    if (data !== true) {
      return res.status(404).json({ error: "Empleado no encontrado" });
    }
    res.json({ ok: true, tienePin: Boolean(pin) });
  } catch (error) {
    console.error("PUT /api/sea-core/employees/:id/pin error:", error);
    // Se devuelve el motivo, no un "Error guardando el PIN" a secas. Con el
    // mensaje mudo hubo que ir a buscar a mano por que fallaba, y la causa
    // -pgcrypto vive en el esquema `extensions` y la funcion solo miraba
    // `public`- la decia el error de Postgres desde el primer intento. Quien
    // llega aqui ya ha pasado por verificarAdminApp.
    const motivo = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: `Error guardando el PIN: ${motivo}` });
  }
});

// Estado de hoy del empleado (registro de pres_records de la fecha actual)
app.get("/api/presencia-operator/hoy", requirePresenciaEmployee, async (req, res) => {
  try {
    const employeeId = (req as any).presenciaEmployeeId as string;
    const hoy = new Date().toISOString().slice(0, 10);
    const { data, error } = await supabase
      .from("pres_records")
      .select("*")
      .eq("employee_id", employeeId)
      .eq("fecha", hoy)
      .maybeSingle();
    if (error) throw error;
    res.json(data ?? null);
  } catch (error) {
    console.error("GET /api/presencia-operator/hoy error:", error);
    res.status(500).json({ error: "Error consultando fichaje de hoy" });
  }
});

// Fichar entrada o salida
app.post("/api/presencia-operator/fichar", requirePresenciaEmployee, async (req, res) => {
  try {
    const employeeId = (req as any).presenciaEmployeeId as string;
    const accion = String(req.body?.accion || "").trim(); // 'entrada' | 'salida'
    if (!["entrada", "salida"].includes(accion)) {
      return res.status(400).json({ error: "Acción no válida" });
    }
    const hoy = new Date().toISOString().slice(0, 10);
    const ahora = new Date().toISOString();

    const { data: existente, error: selErr } = await supabase
      .from("pres_records")
      .select("*")
      .eq("employee_id", employeeId)
      .eq("fecha", hoy)
      .maybeSingle();
    if (selErr) throw selErr;

    if (accion === "entrada") {
      if (existente?.hora_entrada) {
        return res.status(409).json({ error: "Ya has fichado la entrada hoy" });
      }
      const { data, error } = existente
        ? await supabase
            .from("pres_records")
            .update({ hora_entrada: ahora })
            .eq("id", existente.id)
            .select()
            .single()
        : await supabase
            .from("pres_records")
            .insert({ employee_id: employeeId, fecha: hoy, hora_entrada: ahora })
            .select()
            .single();
      if (error) throw error;
      return res.json(data);
    }

    // salida
    if (!existente?.hora_entrada) {
      return res.status(409).json({ error: "No has fichado la entrada todavía" });
    }
    if (existente.hora_salida) {
      return res.status(409).json({ error: "Ya has fichado la salida hoy" });
    }
    const { data, error } = await supabase
      .from("pres_records")
      .update({ hora_salida: ahora })
      .eq("id", existente.id)
      .select()
      .single();
    if (error) throw error;
    res.json(data);
  } catch (error) {
    console.error("POST /api/presencia-operator/fichar error:", error);
    res.status(500).json({ error: "Error registrando fichaje" });
  }
});

// Historial de los últimos 14 días
app.get("/api/presencia-operator/historial", requirePresenciaEmployee, async (req, res) => {
  try {
    const employeeId = (req as any).presenciaEmployeeId as string;
    const desde = new Date(Date.now() - 13 * 86400000).toISOString().slice(0, 10);
    const { data, error } = await supabase
      .from("pres_records")
      .select("fecha, hora_entrada, hora_salida, tipo, validado")
      .eq("employee_id", employeeId)
      .gte("fecha", desde)
      .order("fecha", { ascending: false });
    if (error) throw error;
    res.json(data ?? []);
  } catch (error) {
    console.error("GET /api/presencia-operator/historial error:", error);
    res.status(500).json({ error: "Error consultando historial" });
  }
});

/* =========================================================
   SAFETY MANAGER — subida de documentos (panel web)
   Sube el PDF a Supabase Storage (bucket público) y devuelve
   la URL pública para guardarla en sm_safety_documents.
========================================================= */

const SAFETY_DOCS_BUCKET = process.env.SUPABASE_SAFETY_DOCS_BUCKET || "safety-docs";
let safetyDocsBucketReady = false;

async function ensureSafetyDocsBucket() {
  if (safetyDocsBucketReady) return;
  const { data } = await supabase.storage.getBucket(SAFETY_DOCS_BUCKET);
  if (!data) {
    const { error } = await supabase.storage.createBucket(SAFETY_DOCS_BUCKET, {
      public: true,
      fileSizeLimit: "10MB",
    });
    if (error && !String(error.message || "").includes("already exists")) {
      throw error;
    }
  }
  safetyDocsBucketReady = true;
}

app.post(
  "/api/safety/documents/upload",
  exigirCredencial(requirePanelRole),
  upload.single("file"),
  async (req, res) => {
    try {
      const file = req.file;
      if (!file) return res.status(400).json({ error: "Falta el archivo" });

      const ALLOWED = new Set([
        "application/pdf",
        "image/png",
        "image/jpeg",
        "image/webp",
      ]);
      if (!ALLOWED.has(file.mimetype)) {
        return res.status(400).json({ error: "Solo se admiten PDF o imágenes" });
      }

      await ensureSafetyDocsBucket();

      const safeName = (file.originalname || "documento")
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^a-zA-Z0-9._-]+/g, "-")
        .replace(/-+/g, "-")
        .slice(-80);
      const path = `${Date.now()}-${safeName}`;

      const { error: upErr } = await supabase.storage
        .from(SAFETY_DOCS_BUCKET)
        .upload(path, file.buffer, { contentType: file.mimetype });
      if (upErr) throw upErr;

      const { data: pub } = supabase.storage
        .from(SAFETY_DOCS_BUCKET)
        .getPublicUrl(path);
      res.json({ url: pub.publicUrl });
    } catch (error) {
      console.error("POST /api/safety/documents/upload error:", error);
      res.status(500).json({ error: "Error subiendo el documento" });
    }
  }
);

/* =========================================================
   SAFETY OPERATOR (APK Mobilink Safety — técnicos)
   Reutiliza la auth de presencia (sea_employees + PIN, cabeceras
   x-presencia-employee + x-presencia-pin). Solo lectura de sus
   propios datos + solicitar EPIs + firmar lecturas obligatorias.
========================================================= */

// Mis EPIs entregados
app.get("/api/safety-operator/epis", requirePresenciaEmployee, async (req, res) => {
  try {
    const employeeId = (req as any).presenciaEmployeeId as string;
    const { data, error } = await supabase
      .from("sm_epi_assignments")
      .select("id, cantidad, talla, estado, fecha_entrega, fecha_caducidad, observaciones, sm_epis(nombre, codigo)")
      .eq("employee_id", employeeId)
      .order("fecha_entrega", { ascending: false })
      .limit(100);
    if (error) throw error;
    res.json(data ?? []);
  } catch (error) {
    console.error("GET /api/safety-operator/epis error:", error);
    res.status(500).json({ error: "Error obteniendo EPIs" });
  }
});

// Catálogo de EPIs activos (para solicitar)
app.get("/api/safety-operator/epi-catalog", requirePresenciaEmployee, async (_req, res) => {
  try {
    const { data, error } = await supabase
      .from("sm_epis")
      .select("id, nombre, codigo, talla, stock_actual")
      .eq("activo", true)
      .order("nombre");
    if (error) throw error;
    res.json(data ?? []);
  } catch (error) {
    console.error("GET /api/safety-operator/epi-catalog error:", error);
    res.status(500).json({ error: "Error obteniendo catálogo" });
  }
});

// Mis solicitudes de EPI
app.get("/api/safety-operator/epi-requests", requirePresenciaEmployee, async (req, res) => {
  try {
    const employeeId = (req as any).presenciaEmployeeId as string;
    const { data, error } = await supabase
      .from("sm_epi_requests")
      .select("id, cantidad, talla, motivo, estado, created_at, sm_epis(nombre, codigo)")
      .eq("employee_id", employeeId)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw error;
    res.json(data ?? []);
  } catch (error) {
    console.error("GET /api/safety-operator/epi-requests error:", error);
    res.status(500).json({ error: "Error obteniendo solicitudes" });
  }
});

// Solicitar un EPI
app.post("/api/safety-operator/epi-requests", requirePresenciaEmployee, async (req, res) => {
  try {
    const employeeId = (req as any).presenciaEmployeeId as string;
    const epiId = String(req.body?.epiId || "").trim();
    if (!epiId) return res.status(400).json({ error: "EPI obligatorio" });
    const cantidad = Math.max(1, Number(req.body?.cantidad) || 1);
    const { data, error } = await supabase
      .from("sm_epi_requests")
      .insert({
        epi_id: epiId,
        employee_id: employeeId,
        cantidad,
        talla: String(req.body?.talla || "").trim() || null,
        motivo: String(req.body?.motivo || "").trim() || null,
        estado: "pendiente",
      })
      .select("id")
      .single();
    if (error) throw error;
    res.json({ ok: true, id: data?.id });
  } catch (error) {
    console.error("POST /api/safety-operator/epi-requests error:", error);
    res.status(500).json({ error: "Error creando solicitud" });
  }
});

// Documentos publicados + estado de firma del empleado
app.get("/api/safety-operator/documents", requirePresenciaEmployee, async (req, res) => {
  try {
    const employeeId = (req as any).presenciaEmployeeId as string;
    const [{ data: docs, error: e1 }, { data: acks, error: e2 }] = await Promise.all([
      supabase
        .from("sm_safety_documents")
        .select("id, titulo, tipo, descripcion, version, lectura_obligatoria, fecha_publicacion, archivo_url")
        .eq("activo", true)
        .eq("publicado", true)
        .order("fecha_publicacion", { ascending: false }),
      supabase
        .from("sm_document_acknowledgements")
        .select("document_id, firmado, fecha_firma")
        .eq("employee_id", employeeId),
    ]);
    if (e1) throw e1;
    if (e2) throw e2;
    const ackMap = new Map((acks ?? []).map((a: any) => [a.document_id, a]));
    res.json(
      (docs ?? []).map((d: any) => ({
        ...d,
        firmado: ackMap.get(d.id)?.firmado === true,
        fecha_firma: ackMap.get(d.id)?.fecha_firma ?? null,
      }))
    );
  } catch (error) {
    console.error("GET /api/safety-operator/documents error:", error);
    res.status(500).json({ error: "Error obteniendo documentos" });
  }
});

// Firmar la lectura de un documento (el PIN ya viaja validado en la auth)
app.post("/api/safety-operator/documents/:id/ack", requirePresenciaEmployee, async (req, res) => {
  try {
    const employeeId = (req as any).presenciaEmployeeId as string;
    const documentId = String(req.params.id || "").trim();
    const ahora = new Date().toISOString();
    const dispositivo = String(req.body?.dispositivo || "").trim() || null;
    const { error } = await supabase
      .from("sm_document_acknowledgements")
      .upsert(
        {
          document_id: documentId,
          employee_id: employeeId,
          leido: true,
          firmado: true,
          fecha_lectura: ahora,
          fecha_firma: ahora,
          dispositivo,
          ip: req.ip ?? null,
        },
        { onConflict: "document_id,employee_id" }
      );
    if (error) throw error;
    res.json({ ok: true });
  } catch (error) {
    console.error("POST /api/safety-operator/documents/:id/ack error:", error);
    res.status(500).json({ error: "Error firmando documento" });
  }
});

// Mis formaciones (registros con caducidad)
app.get("/api/safety-operator/trainings", requirePresenciaEmployee, async (req, res) => {
  try {
    const employeeId = (req as any).presenciaEmployeeId as string;
    const { data, error } = await supabase
      .from("sm_training_records")
      .select("id, fecha_fin, fecha_caducidad, estado, aprobado, sm_trainings(titulo, tipo)")
      .eq("employee_id", employeeId)
      .order("fecha_fin", { ascending: false })
      .limit(100);
    if (error) throw error;
    res.json(data ?? []);
  } catch (error) {
    console.error("GET /api/safety-operator/trainings error:", error);
    res.status(500).json({ error: "Error obteniendo formaciones" });
  }
});

// Próximas reuniones de seguridad
app.get("/api/safety-operator/meetings", requirePresenciaEmployee, async (_req, res) => {
  try {
    const { data, error } = await supabase
      .from("sm_safety_meetings")
      .select("id, titulo, descripcion, fecha, duracion_minutos, lugar, estado")
      .eq("estado", "programada")
      .gte("fecha", new Date().toISOString())
      .order("fecha")
      .limit(20);
    if (error) throw error;
    res.json(data ?? []);
  } catch (error) {
    console.error("GET /api/safety-operator/meetings error:", error);
    res.status(500).json({ error: "Error obteniendo reuniones" });
  }
});

/* =========================================================
   WORKSHOP CONFIG
========================================================= */


/*
 * Coordenadas del taller. Había un único juego para toda la instalación; con
 * dos talleres (Tarragona y Reus) haciendo salidas, cada uno necesita las
 * suyas: se guardan con la clave sufijada («taller_lat:sea-reus»). Sin
 * sufijo para ese taller, se usa el juego general, que es lo de siempre.
 */
async function getWorkshopConfig(workshopId?: string | null) {
  const result = await db.query(`SELECT key, value FROM workshop_config WHERE key LIKE 'taller_%'`);
  const map: Record<string, string> = {};
  for (const row of result.rows) map[row.key] = row.value;
  const leer = (k: string) => {
    const propio = workshopId ? map[`${k}:${workshopId}`] : undefined;
    return propio != null && String(propio).trim() !== "" ? propio : map[k];
  };
  return {
    taller_lat: leer("taller_lat") ?? "",
    taller_lng: leer("taller_lng") ?? "",
    taller_direccion: leer("taller_direccion") ?? "",
    taller_radio_m: leer("taller_radio_m") ?? "300",
  };
}

app.get("/api/workshop-config", requireAdminRole, async (req, res) => {
  try {
    res.json(await getWorkshopConfig(String(req.query.workshopId ?? "").trim() || null));
  } catch (error) {
    console.error("GET /api/workshop-config error:", error);
    res.status(500).json({ error: "Error cargando configuración" });
  }
});

app.post("/api/workshop-config", requireAdminRole, async (req, res) => {
  try {
    const { taller_lat, taller_lng, taller_direccion, taller_radio_m, workshopId } = req.body ?? {};
    // Con workshopId se guardan las coordenadas de ESE taller; sin él, las generales.
    const sufijo = String(workshopId ?? "").trim() ? `:${String(workshopId).trim()}` : "";
    const entries: [string, string][] = [
      [`taller_lat${sufijo}`, String(taller_lat ?? "")],
      [`taller_lng${sufijo}`, String(taller_lng ?? "")],
      [`taller_direccion${sufijo}`, String(taller_direccion ?? "")],
      [`taller_radio_m${sufijo}`, String(taller_radio_m ?? "300")],
    ];
    for (const [key, value] of entries) {
      await db.query(
        `INSERT INTO workshop_config(key, value) VALUES($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [key, value]
      );
    }
    res.json({ ok: true });
  } catch (error) {
    console.error("POST /api/workshop-config error:", error);
    res.status(500).json({ error: "Error guardando configuración" });
  }
});

/* =========================================================
   CONFIGURACIÓN DE AGENDA (horario semanal y festivos)
   Se guarda como JSON en workshop_config con la clave agenda_config.
   La lectura la necesita cualquier rol del panel para pintar la agenda;
   escribir requiere supervisor.
========================================================= */

const AGENDA_CONFIG_KEY = "agenda_config";

app.get("/api/agenda-config", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {
    const result = await db.query(
      `SELECT value FROM workshop_config WHERE key = $1 LIMIT 1`,
      [AGENDA_CONFIG_KEY]
    );

    if (!result.rows.length) return res.json(null);

    res.json(safeJsonParse(result.rows[0].value, null));
  } catch (error) {
    console.error("GET /api/agenda-config error:", error);
    res.status(500).json({ error: "Error cargando la configuración de agenda" });
  }
});

app.put("/api/agenda-config", requireSupervisorRole, async (req, res) => {
  try {
    const body = req.body ?? {};

    if (!Array.isArray(body.days) || body.days.length === 0) {
      return res.status(400).json({ error: "Falta el horario semanal" });
    }

    // Normalización mínima en servidor; el detalle se valida en el cliente.
    const days = body.days.slice(0, 6).map((day: any) => ({
      closed: day?.closed === true,
      morningStart: String(day?.morningStart ?? ""),
      morningEnd: String(day?.morningEnd ?? ""),
      afternoonStart: String(day?.afternoonStart ?? ""),
      afternoonEnd: String(day?.afternoonEnd ?? ""),
    }));

    // Festivos: {date, label, yearly}. Se acepta el formato antiguo (fecha suelta).
    const seenHolidays = new Set<string>();
    const holidays = (Array.isArray(body.holidays) ? body.holidays : [])
      .map((item: any) => {
        const date = String(typeof item === "string" ? item : item?.date ?? "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
        return {
          date,
          label: String(typeof item === "string" ? "" : item?.label ?? "").trim(),
          yearly: typeof item === "string" ? false : item?.yearly === true,
        };
      })
      .filter((item: any) => {
        if (!item || seenHolidays.has(item.date)) return false;
        seenHolidays.add(item.date);
        return true;
      })
      .sort((a: any, b: any) => a.date.localeCompare(b.date));

    // Jornadas especiales: horario propio para una fecha concreta.
    const seenSpecial = new Set<string>();
    const specialDays = (Array.isArray(body.specialDays) ? body.specialDays : [])
      .map((item: any) => {
        const date = String(item?.date ?? "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
        return {
          date,
          label: String(item?.label ?? "").trim(),
          yearly: item?.yearly === true,
          closed: item?.closed === true,
          morningStart: String(item?.morningStart ?? ""),
          morningEnd: String(item?.morningEnd ?? ""),
          afternoonStart: String(item?.afternoonStart ?? ""),
          afternoonEnd: String(item?.afternoonEnd ?? ""),
        };
      })
      .filter((item: any) => {
        if (!item || seenSpecial.has(item.date)) return false;
        seenSpecial.add(item.date);
        return true;
      })
      .sort((a: any, b: any) => a.date.localeCompare(b.date));

    const value = JSON.stringify({
      days,
      holidays,
      specialDays,
      closedSaturdaysInAugust: body.closedSaturdaysInAugust !== false,
      // Bloqueos por área (p. ej. tacógrafo el 26/11 por la mañana).
      areaBlocks: normalizarBloqueos(body.areaBlocks),
    });

    await db.query(
      `INSERT INTO workshop_config(key, value) VALUES($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [AGENDA_CONFIG_KEY, value]
    );

    res.json(JSON.parse(value));
  } catch (error) {
    console.error("PUT /api/agenda-config error:", error);
    res.status(500).json({ error: "Error guardando la configuración de agenda" });
  }
});

/**
 * Propone, con ayuda de la IA, el calendario de festivos no laborables de una
 * ciudad y un año. No guarda nada: devuelve la lista para que el usuario la
 * revise en el panel de configuración antes de aceptarla.
 */
app.post("/api/agenda-config/festivos-ia", requireSupervisorRole, async (req, res) => {
  try {
    const year = Number(req.body?.year);
    const city = String(req.body?.city ?? "").trim();

    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      return res.status(400).json({ error: "Año inválido" });
    }

    if (!city) {
      return res.status(400).json({ error: "Indica la ciudad" });
    }

    const rIa = await pedirIA({
      operacion: "agenda.festivos",
      prompt:
      "Eres un experto en calendarios laborales de España. Devuelves únicamente JSON válido. " +
      "En España el calendario laboral de un municipio tiene 14 festivos: los nacionales, " +
      "los de su comunidad autónoma y EXACTAMENTE 2 festivos locales propios del municipio. " +
      "Debes incluir siempre los 2 festivos locales. Si no estás seguro de alguno, inclúyelo " +
      'igualmente marcando "confianza":"baja" para que el usuario lo revise; nunca lo omitas.' +
      "\n\n" +
      `Lista los 14 días festivos NO laborables del año ${year} en ${city} (España): ` +
      "nacionales, de su comunidad autónoma y los 2 locales del municipio. " +
      'Responde con este JSON exacto: {"festivos":[{"fecha":"YYYY-MM-DD","festividad":"nombre",' +
      '"ambito":"nacional|autonomico|local","fija":true|false,"confianza":"alta|media|baja"}]}. ' +
      '"fija" es true si el festivo cae siempre en el mismo día y mes cada año, y false si es móvil ' +
      "(por ejemplo Viernes Santo o Lunes de Pascua). " +
      `Ejemplo de festivos locales: en Tarragona son Sant Magí (19 de agosto) y Santa Tecla ` +
      "(23 de septiembre). Ordena por fecha.",
      maxTokens: 4000,
    });

    const raw = safeJsonParse<any>(rIa.texto, null);
    const items = Array.isArray(raw?.festivos) ? raw.festivos : [];

    const seen = new Set<string>();
    const festivos = items
      .map((item: any) => {
        const date = String(item?.fecha ?? "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
        if (!date.startsWith(`${year}-`)) return null;

        const confidence = String(item?.confianza ?? "").trim().toLowerCase();

        return {
          date,
          label: String(item?.festividad ?? "").trim() || "Festivo",
          scope: String(item?.ambito ?? "").trim(),
          // Los festivos móviles (Semana Santa) no pueden repetirse cada año.
          yearly: item?.fija === true,
          confidence: ["alta", "media", "baja"].includes(confidence) ? confidence : "media",
        };
      })
      .filter((item: any) => {
        if (!item || seen.has(item.date)) return false;
        seen.add(item.date);
        return true;
      })
      .sort((a: any, b: any) => a.date.localeCompare(b.date));

    if (!festivos.length) {
      return res.status(502).json({ error: "La IA no devolvió ningún festivo válido" });
    }

    res.json({ year, city, festivos });
  } catch (error: any) {
    console.error("POST /api/agenda-config/festivos-ia error:", error);
    res.status(500).json({ error: "Error consultando los festivos con IA" });
  }
});

/* =========================================================
   ROADSIDE ASSISTANCES
========================================================= */

app.get("/api/roadside-vehicles", exigirCredencial(authenticate), async (req, res) => {
  try {
    const includeInactive = String(req.query.includeInactive || "") === "true";

    const result = await db.query(`
      SELECT *
      FROM roadside_vehicles
      ${includeInactive ? "" : "WHERE active = true"}
      ORDER BY active DESC, name ASC
    `);

    res.json(result.rows.map(normalizeRoadsideVehicleRow));
  } catch (error) {
    console.error("GET /api/roadside-vehicles error:", error);
    res.status(500).json({ error: "Error obteniendo furgonetas" });
  }
});

/**
 * Fase 5 multi-taller: la licencia (= empresa) limita el nº de unidades
 * móviles ACTIVAS entre todos sus talleres (licenses.maxUnidadesMoviles).
 *
 * Resuelve el taller de la furgoneta (tallerId explícito o por nombre de la
 * base) y comprueba el cupo de su licencia. `excludeVehicleId` evita contarse
 * a sí misma al editar. Sin taller/licencia resoluble no se limita (compat).
 */
async function resolveVehicleTallerId(body: any): Promise<number | null> {
  if (body?.tallerId != null && Number.isFinite(Number(body.tallerId))) {
    return Number(body.tallerId);
  }
  const base = body?.base ? String(body.base).trim() : "";
  if (!base) return null;
  const r = await db.query(
    `SELECT id FROM assist_talleres WHERE activo = true AND LOWER(nombre) = LOWER($1) LIMIT 1`,
    [base]
  );
  return r.rows.length ? Number(r.rows[0].id) : null;
}

async function checkUnidadesMovilesLicense(
  tallerId: number | null,
  excludeVehicleId?: number
): Promise<{ allowed: boolean; error?: string; aviso?: string }> {
  if (tallerId == null) return { allowed: true };
  const lic = await db.query(
    `SELECT l.id, l."maxUnidadesMoviles",
            COALESCE(NULLIF(l."companyName", ''), l."customerName") AS empresa
     FROM assist_talleres t
     JOIN licenses l ON l.id = t."licenseId"
     WHERE t.id = $1`,
    [tallerId]
  );
  if (!lic.rows.length) return { allowed: true };
  const max = Number(lic.rows[0].maxUnidadesMoviles ?? 0);
  if (!Number.isFinite(max) || max <= 0) return { allowed: true };

  const cnt = await db.query(
    `SELECT COUNT(*)::int AS n
     FROM roadside_vehicles v
     JOIN assist_talleres t ON t.id = v."tallerId"
     WHERE t."licenseId" = $1 AND v.active = true
       AND ($2::int IS NULL OR v.id <> $2)`,
    [lic.rows[0].id, excludeVehicleId ?? null]
  );
  const enUso = Number(cnt.rows[0].n);
  const empresa = lic.rows[0].empresa;

  if (enUso >= max) {
    return {
      allowed: false,
      error: `Límite de licencia alcanzado: ${empresa} tiene ${enUso}/${max} unidades móviles activas. Amplía la licencia o desactiva otra unidad.`,
    };
  }
  const tras = enUso + 1;
  if (tras >= max * 0.8) {
    return {
      allowed: true,
      aviso: `Licencia de ${empresa}: ${tras}/${max} unidades móviles en uso.`,
    };
  }
  return { allowed: true };
}

app.post("/api/roadside-vehicles", requireAdminRole, async (req, res) => {
  try {
    const body = req.body ?? {};
    const now = Date.now();
    const name = String(body.name || "").trim();

    if (!name) {
      return res.status(400).json({ error: "El nombre es obligatorio" });
    }

    const tallerId = await resolveVehicleTallerId(body);
    const activa = body.active !== false;
    let avisoLicencia: string | undefined;
    if (activa) {
      const check = await checkUnidadesMovilesLicense(tallerId);
      if (!check.allowed) return res.status(409).json({ error: check.error, code: "LICENSE_UNITS_LIMIT" });
      avisoLicencia = check.aviso;
    }

    const result = await db.query(
      `
        INSERT INTO roadside_vehicles (
          "workshopId",
          name,
          plate,
          "webfleetVehicleId",
          base,
          marca,
          modelo,
          "esTaller",
          notes,
          active,
          "tallerId",
          "createdAtMs",
          "updatedAtMs"
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)
        RETURNING *
      `,
      [
        body.workshopId ?? null,
        name,
        body.plate ? String(body.plate).trim().toUpperCase() : null,
        body.webfleetVehicleId ? String(body.webfleetVehicleId).trim() : null,
        body.base ? String(body.base).trim() : null,
        body.marca ? String(body.marca).trim() : null,
        body.modelo ? String(body.modelo).trim() : null,
        body.esTaller === true || body.esTaller === "true",
        body.notes ? String(body.notes).trim() : null,
        activa,
        tallerId,
        now,
      ]
    );

    const payload: any = normalizeRoadsideVehicleRow(result.rows[0]);
    if (avisoLicencia) payload.avisoLicencia = avisoLicencia;
    res.json(payload);
  } catch (error) {
    console.error("POST /api/roadside-vehicles error:", error);
    res.status(500).json({ error: "Error creando furgoneta" });
  }
});

app.put("/api/roadside-vehicles/:id", requireAdminRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const body = req.body ?? {};
    const now = Date.now();
    const name = String(body.name || "").trim();

    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "ID de furgoneta no valido" });
    }

    if (!name) {
      return res.status(400).json({ error: "El nombre es obligatorio" });
    }

    const tallerId = await resolveVehicleTallerId(body);
    const activa = body.active !== false;
    let avisoLicencia: string | undefined;
    if (activa) {
      // Al editar, la propia furgoneta no cuenta contra el cupo.
      const check = await checkUnidadesMovilesLicense(tallerId, id);
      if (!check.allowed) return res.status(409).json({ error: check.error, code: "LICENSE_UNITS_LIMIT" });
      avisoLicencia = check.aviso;
    }

    const result = await db.query(
      `
        UPDATE roadside_vehicles
        SET
          "workshopId" = $2,
          name = $3,
          plate = $4,
          "webfleetVehicleId" = $5,
          base = $6,
          marca = $7,
          modelo = $8,
          "esTaller" = $9,
          notes = $10,
          active = $11,
          "tallerId" = $12,
          "updatedAtMs" = $13
        WHERE id = $1
        RETURNING *
      `,
      [
        id,
        body.workshopId ?? null,
        name,
        body.plate ? String(body.plate).trim().toUpperCase() : null,
        body.webfleetVehicleId ? String(body.webfleetVehicleId).trim() : null,
        body.base ? String(body.base).trim() : null,
        body.marca ? String(body.marca).trim() : null,
        body.modelo ? String(body.modelo).trim() : null,
        body.esTaller === true || body.esTaller === "true",
        body.notes ? String(body.notes).trim() : null,
        activa,
        tallerId,
        now,
      ]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Furgoneta no encontrada" });
    }

    const payload: any = normalizeRoadsideVehicleRow(result.rows[0]);
    if (avisoLicencia) payload.avisoLicencia = avisoLicencia;
    res.json(payload);
  } catch (error) {
    console.error("PUT /api/roadside-vehicles/:id error:", error);
    res.status(500).json({ error: "Error actualizando furgoneta" });
  }
});

app.delete(
  "/api/roadside-vehicles/:id",
  requireAdminRole,
  async (req, res) => {
    try {
      const id = Number(req.params.id);

      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "ID de furgoneta no valido" });
      }

      const result = await db.query(
        `
          UPDATE roadside_vehicles
          SET
            active = false,
            "updatedAtMs" = $2
          WHERE id = $1
          RETURNING *
        `,
        [id, Date.now()]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: "Furgoneta no encontrada" });
      }

      res.json(normalizeRoadsideVehicleRow(result.rows[0]));
    } catch (error) {
      console.error("DELETE /api/roadside-vehicles/:id error:", error);
      res.status(500).json({ error: "Error desactivando furgoneta" });
    }
  }
);

/* =========================================================
   COMPARTIR CON CENTRAL — furgonetas y técnicos visibles para la red
========================================================= */

// Listado combinado con el flag de compartición
app.get("/api/central-sharing", requireSupervisorRole, async (_req, res) => {
  try {
    const [vehicles, techs] = await Promise.all([
      db.query(`SELECT * FROM roadside_vehicles WHERE active = true ORDER BY name ASC`),
      db.query(
        `SELECT name, status, blocked, "roadsideCapable", "compartidoCentral",
                "currentRoadsideAssistanceId"
         FROM techs ORDER BY name ASC`
      ),
    ]);
    res.json({
      vehicles: vehicles.rows.map(normalizeRoadsideVehicleRow),
      techs: techs.rows.map(normalizeTechRow),
    });
  } catch (error) {
    console.error("GET /api/central-sharing error:", error);
    res.status(500).json({ error: "Error obteniendo compartición con Central" });
  }
});

// Compartir/ocultar una furgoneta
app.patch("/api/central-sharing/vehicle/:id", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no valido" });
    const compartido = req.body?.compartido === true;
    const r = await db.query(
      `UPDATE roadside_vehicles SET "compartidoCentral" = $2, "updatedAtMs" = $3 WHERE id = $1 RETURNING *`,
      [id, compartido, Date.now()]
    );
    if (!r.rows.length) return res.status(404).json({ error: "Furgoneta no encontrada" });
    res.json(normalizeRoadsideVehicleRow(r.rows[0]));
  } catch (error) {
    console.error("PATCH /api/central-sharing/vehicle/:id error:", error);
    res.status(500).json({ error: "Error actualizando furgoneta" });
  }
});

// Compartir/ocultar un técnico
app.patch("/api/central-sharing/tech/:name", requireSupervisorRole, async (req, res) => {
  try {
    const name = String(req.params.name);
    const compartido = req.body?.compartido === true;
    const r = await db.query(
      `UPDATE techs SET "compartidoCentral" = $2 WHERE name = $1
       RETURNING name, status, blocked, "roadsideCapable", "compartidoCentral", "currentRoadsideAssistanceId"`,
      [name, compartido]
    );
    if (!r.rows.length) return res.status(404).json({ error: "Técnico no encontrado" });
    res.json(normalizeTechRow(r.rows[0]));
  } catch (error) {
    console.error("PATCH /api/central-sharing/tech/:name error:", error);
    res.status(500).json({ error: "Error actualizando técnico" });
  }
});

// Compartir/ocultar todos de un tipo
app.post("/api/central-sharing/bulk", requireSupervisorRole, async (req, res) => {
  try {
    const tipo = String(req.body?.tipo || "");
    const compartido = req.body?.compartido === true;
    if (tipo === "vehicles") {
      await db.query(`UPDATE roadside_vehicles SET "compartidoCentral" = $1, "updatedAtMs" = $2 WHERE active = true`, [compartido, Date.now()]);
    } else if (tipo === "techs") {
      await db.query(`UPDATE techs SET "compartidoCentral" = $1`, [compartido]);
    } else {
      return res.status(400).json({ error: "tipo debe ser 'vehicles' o 'techs'" });
    }
    res.json({ ok: true });
  } catch (error) {
    console.error("POST /api/central-sharing/bulk error:", error);
    res.status(500).json({ error: "Error actualizando" });
  }
});

// ─────────────────────────────────────────────────────────────
// Multi-taller Assist: gestión de talleres (una empresa = una licencia
// puede tener varios talleres) y asignación de técnicos a cada taller.
// ─────────────────────────────────────────────────────────────

// Listado: talleres + empresas (licencias) para el desplegable + técnicos
app.get("/api/assist-talleres", requireSupervisorRole, async (_req, res) => {
  try {
    const [talleres, empresas, techs] = await Promise.all([
      db.query(`
        SELECT
          t.id, t.nombre, t.direccion, t.telefono, t."codigoInterno",
          t.activo, t."licenseId",
          COALESCE(NULLIF(l."companyName", ''), l."customerName") AS "empresaNombre",
          (SELECT COUNT(*) FROM techs th WHERE th."tallerId" = t.id) AS "nTecnicos",
          (SELECT COUNT(*) FROM roadside_vehicles v WHERE v."tallerId" = t.id AND v.active = true) AS "nUnidades"
        FROM assist_talleres t
        LEFT JOIN licenses l ON l.id = t."licenseId"
        ORDER BY t.activo DESC, t.nombre ASC
      `),
      db.query(`
        SELECT l.id,
               COALESCE(NULLIF(l."companyName", ''), l."customerName") AS nombre,
               l."maxUnidadesMoviles",
               (SELECT COUNT(*) FROM roadside_vehicles v
                JOIN assist_talleres t ON t.id = v."tallerId"
                WHERE t."licenseId" = l.id AND v.active = true) AS "unidadesEnUso"
        FROM licenses l
        ORDER BY nombre ASC
      `),
      db.query(`SELECT name, "tallerId" FROM techs ORDER BY name ASC`),
    ]);
    res.json({
      talleres: talleres.rows.map((r) => ({
        id: Number(r.id),
        nombre: r.nombre,
        direccion: r.direccion ?? null,
        telefono: r.telefono ?? null,
        codigoInterno: r.codigoInterno ?? null,
        activo: r.activo === true,
        licenseId: r.licenseId != null ? Number(r.licenseId) : null,
        empresaNombre: r.empresaNombre ?? null,
        nTecnicos: Number(r.nTecnicos ?? 0),
        nUnidades: Number(r.nUnidades ?? 0),
      })),
      empresas: empresas.rows.map((r) => ({
        id: Number(r.id),
        nombre: r.nombre,
        maxUnidadesMoviles: Number(r.maxUnidadesMoviles ?? 0),
        unidadesEnUso: Number(r.unidadesEnUso ?? 0),
      })),
      techs: techs.rows.map((r) => ({
        name: r.name,
        tallerId: r.tallerId != null ? Number(r.tallerId) : null,
      })),
    });
  } catch (error) {
    console.error("GET /api/assist-talleres error:", error);
    res.status(500).json({ error: "Error obteniendo talleres" });
  }
});

// Crear taller
app.post("/api/assist-talleres", requireSupervisorRole, async (req, res) => {
  try {
    const nombre = String(req.body?.nombre || "").trim();
    if (!nombre) return res.status(400).json({ error: "El nombre es obligatorio" });
    const licenseId = req.body?.licenseId != null ? Number(req.body.licenseId) : null;
    const direccion = req.body?.direccion ? String(req.body.direccion).trim() : null;
    const telefono = req.body?.telefono ? String(req.body.telefono).trim() : null;
    const codigoInterno = req.body?.codigoInterno ? String(req.body.codigoInterno).trim() : null;
    const now = Date.now();
    const r = await db.query(
      `INSERT INTO assist_talleres
         ("licenseId", nombre, direccion, telefono, "codigoInterno", activo, "createdAtMs", "updatedAtMs")
       VALUES ($1, $2, $3, $4, $5, true, $6, $6)
       RETURNING id`,
      [licenseId, nombre, direccion, telefono, codigoInterno, now]
    );
    res.json({ ok: true, id: Number(r.rows[0].id) });
  } catch (error) {
    console.error("POST /api/assist-talleres error:", error);
    res.status(500).json({ error: "Error creando taller" });
  }
});

// Editar taller (nombre, empresa, contacto, activo)
app.patch("/api/assist-talleres/:id", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no valido" });
    const fields: string[] = [];
    const values: any[] = [];
    let i = 1;
    const set = (col: string, val: any) => { fields.push(`"${col}" = $${i++}`); values.push(val); };
    if (typeof req.body?.nombre === "string") set("nombre", req.body.nombre.trim());
    if ("licenseId" in (req.body || {})) set("licenseId", req.body.licenseId != null ? Number(req.body.licenseId) : null);
    if ("direccion" in (req.body || {})) set("direccion", req.body.direccion ? String(req.body.direccion).trim() : null);
    if ("telefono" in (req.body || {})) set("telefono", req.body.telefono ? String(req.body.telefono).trim() : null);
    if ("codigoInterno" in (req.body || {})) set("codigoInterno", req.body.codigoInterno ? String(req.body.codigoInterno).trim() : null);
    if (typeof req.body?.activo === "boolean") set("activo", req.body.activo);
    if (!fields.length) return res.status(400).json({ error: "Nada que actualizar" });
    set("updatedAtMs", Date.now());
    values.push(id);
    const r = await db.query(
      `UPDATE assist_talleres SET ${fields.join(", ")} WHERE id = $${i} RETURNING id`,
      values
    );
    if (!r.rows.length) return res.status(404).json({ error: "Taller no encontrado" });
    res.json({ ok: true });
  } catch (error) {
    console.error("PATCH /api/assist-talleres/:id error:", error);
    res.status(500).json({ error: "Error actualizando taller" });
  }
});

// Asignar (o quitar) el taller de un técnico
// Revisión y asignación manual de asistencias sin taller (solo administradores).
// No asigna nada sola: ver server/assist/asistenciasSinTaller.ts.
app.use(routerAsistenciasSinTaller({
  db,
  requireAdmin: requireAdminRole,
  quien: async (req) => {
    const u = await getAssistPanelUser(req);
    if (u) return { userId: u.userId, nombre: u.username, via: "sesion" };
    return { userId: null, nombre: null, via: `rol ${(await getRoleFromRequestAsync(req)) ?? "?"}` };
  },
  empresaId: () => process.env.DEFAULT_EMPRESA_ID || "00000000-0000-4000-a000-000000000001",
}));

app.patch("/api/assist-talleres/tech/:name", requireSupervisorRole, async (req, res) => {
  try {
    const name = String(req.params.name);
    const tallerId = req.body?.tallerId != null ? Number(req.body.tallerId) : null;
    const r = await db.query(
      `UPDATE techs SET "tallerId" = $2 WHERE name = $1 RETURNING name, "tallerId"`,
      [name, tallerId]
    );
    if (!r.rows.length) return res.status(404).json({ error: "Técnico no encontrado" });
    res.json({ ok: true, name, tallerId });
  } catch (error) {
    console.error("PATCH /api/assist-talleres/tech/:name error:", error);
    res.status(500).json({ error: "Error asignando taller al técnico" });
  }
});

// Usuarios del panel web (hub) → taller. Superadmins siempre ven todo; aquí se
// asigna el taller fijo del resto y se marca quién es admin de asistencias.
// Solo administradores del panel: superadmin o admin de asistencias (con
// usuario identificado) o, con el token clásico, el rol admin. Un supervisor
// con taller fijo no ve la lista de usuarios ni puede cambiar permisos (ni los
// suyos): si no, podría hacerse admin a sí mismo.
async function esAdminDeUsuariosPanel(req: express.Request): Promise<boolean> {
  const u = await getAssistPanelUser(req).catch(() => null);
  if (u) return u.esAdmin === true;
  return (await getRoleFromRequestAsync(req)) === "admin";
}
const requireAdminUsuariosPanel: express.RequestHandler = (req, res, next) => {
  esAdminDeUsuariosPanel(req)
    .then((ok) => (ok ? next() : res.status(403).json({ error: "Solo administradores del panel" })))
    .catch(next);
};

app.get("/api/assist-panel-users", requireSupervisorRole, requireAdminUsuariosPanel, async (_req, res) => {
  try {
    const r = await db.query(`
      SELECT u.id AS "userId", u.username, u.nombre, u.es_superadmin AS "esSuperadmin",
             p."tallerId", COALESCE(p."esAdmin", false) AS "esAdmin",
             -- F2-2: por JSON para no fallar en bases sin la columna todavía.
             COALESCE((to_jsonb(p)->>'validadorNeumaticos')::boolean, false) AS "validadorNeumaticos"
      FROM app_usuarios u
      LEFT JOIN assist_panel_users p ON p."userId" = u.id::text
      WHERE u.activo = true
      ORDER BY u.nombre ASC NULLS LAST, u.username ASC
    `);
    res.json({
      usuarios: r.rows.map((x: any) => ({
        userId: x.userId,
        username: x.username,
        nombre: x.nombre ?? x.username,
        esSuperadmin: x.esSuperadmin === true,
        esAdmin: x.esAdmin === true,
        tallerId: x.tallerId != null ? Number(x.tallerId) : null,
        validadorNeumaticos: x.validadorNeumaticos === true,
      })),
    });
  } catch (error) {
    console.error("GET /api/assist-panel-users error:", error);
    res.status(500).json({ error: "Error obteniendo usuarios del panel" });
  }
});

// Asignar taller / marcar admin a un usuario del panel (upsert)
app.patch("/api/assist-panel-users/:userId", requireSupervisorRole, requireAdminUsuariosPanel, async (req, res) => {
  try {
    const userId = String(req.params.userId);
    const tallerId = req.body?.tallerId != null ? Number(req.body.tallerId) : null;
    const esAdmin = req.body?.esAdmin === true;
    /*
     * F2-2 · Permiso «validador de neumáticos» (tyrecontrol/permisosRuedas.ts).
     * Solo si viene en la petición y con la llave del vínculo encendida: quien
     * no lo manda no lo cambia, y sin llave la columna puede no existir.
     */
    const validadorNeumaticos = typeof req.body?.validadorNeumaticos === "boolean" && vinculoEmpresaEncendido()
      ? req.body.validadorNeumaticos as boolean : undefined;
    let quienValida: Awaited<ReturnType<typeof getAssistPanelUser>> = null;
    if (validadorNeumaticos !== undefined) {
      // Conceder un permiso de validación es cosa de administradores, no de
      // cualquier supervisor.
      quienValida = await getAssistPanelUser(req).catch(() => null);
      const puede = quienValida ? quienValida.esAdmin : (await getRoleFromRequestAsync(req)) === "admin";
      if (!puede) return res.status(403).json({ error: "Solo un administrador puede asignar el permiso de validador" });
    }
    // Resolver username para dejarlo legible en la tabla de mapeo.
    const u = await db.query(`SELECT username FROM app_usuarios WHERE id = $1`, [userId]);
    if (!u.rows.length) return res.status(404).json({ error: "Usuario no encontrado" });
    await db.query(
      `INSERT INTO assist_panel_users ("userId", username, "tallerId", "esAdmin", "updatedAtMs")
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT ("userId") DO UPDATE
         SET username = EXCLUDED.username,
             "tallerId" = EXCLUDED."tallerId",
             "esAdmin" = EXCLUDED."esAdmin",
             "updatedAtMs" = EXCLUDED."updatedAtMs"`,
      [userId, u.rows[0].username ?? null, tallerId, esAdmin, Date.now()]
    );
    if (validadorNeumaticos !== undefined) {
      await asignarValidadorNeumaticos(userId, validadorNeumaticos,
        { nombre: quienValida?.username ?? "token del panel", userId: quienValida?.userId ?? null });
    }
    res.json({ ok: true, userId, tallerId, esAdmin, ...(validadorNeumaticos !== undefined ? { validadorNeumaticos } : {}) });
  } catch (error) {
    console.error("PATCH /api/assist-panel-users/:userId error:", error);
    res.status(500).json({ error: "Error asignando taller al usuario" });
  }
});

/* =========================================================
   ESTADÍSTICAS DE ASISTENCIAS (cálculo en server/assist/estadisticas.ts)
========================================================= */

/**
 * Las filas de un periodo, con lo que las estadísticas necesitan y la tabla no
 * tiene: firma, fotos, valoración y distancia de la base al punto. Respeta el
 * taller del usuario como la lista de asistencias.
 */
async function filasEstadistica(
  desdeMs: number,
  hastaMs: number,
  tallerId: number | null,
): Promise<FilaEstadistica[]> {
  const params: unknown[] = [desdeMs, hastaMs, TIPO_SALIDA];
  const porTaller = tallerId != null ? `AND a."tallerId" = $${params.push(tallerId)}` : "";
  const base = `
    SELECT a.*,
           EXISTS (SELECT 1 FROM roadside_assistance_files f WHERE f."assistanceId" = a.id AND f.kind = 'firma') AS "conFirma",
           EXISTS (SELECT 1 FROM roadside_assistance_files f WHERE f."assistanceId" = a.id AND f.kind <> 'firma') AS "conFotos"
           %VALORACION%
      FROM roadside_assistances a
     WHERE a."createdAtMs" BETWEEN $1 AND $2
       AND COALESCE(a.tipo, '') <> $3
       ${porTaller}`;
  const valoracion = `,
           (SELECT AVG(x."scaleValue")::float
              FROM survey_instances si
              JOIN survey_responses r ON r."surveyInstanceId" = si.id
              JOIN survey_answers x ON x."surveyResponseId" = r.id AND x."questionCode" = 'overall_rating'
             WHERE si."sourceSystem" = 'assist' AND si."assistanceId" = a.id::text) AS valoracion`;
  // Sin el módulo de encuestas instalado, las estadísticas salen igual.
  const r = await db
    .query(base.replace("%VALORACION%", valoracion), params)
    .catch(() => db.query(base.replace("%VALORACION%", ", NULL::float AS valoracion"), params));

  const configs = new Map<string, Promise<any>>();
  const configDe = (w: string | null) => {
    const k = w ?? "";
    if (!configs.has(k)) configs.set(k, getWorkshopConfig(w).catch(() => ({})));
    return configs.get(k)!;
  };
  const num = (v: unknown) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
  return Promise.all(
    r.rows.map(async (row: any): Promise<FilaEstadistica> => {
      const cfg = await configDe(row.workshopId ?? null);
      const tLat = parseFloat(cfg?.taller_lat);
      const tLng = parseFloat(cfg?.taller_lng);
      const lat = num(row.latitude);
      const lng = num(row.longitude);
      const distanciaKm =
        lat != null && lng != null && Number.isFinite(tLat) && Number.isFinite(tLng)
          ? Math.round(haversineDistanceM(tLat, tLng, lat, lng) / 100) / 10
          : null;
      return {
        id: Number(row.id),
        status: String(row.status ?? ""),
        createdAtMs: Number(row.createdAtMs),
        assignedAtMs: num(row.assignedAtMs),
        departedAtMs: num(row.departedAtMs),
        arrivedAtPointMs: num(row.arrivedAtPointMs),
        inicioReparacionAtMs: num(row.inicioReparacionAtMs),
        finishedAtMs: num(row.finishedAtMs),
        arrivedAtWorkshopMs: num(row.arrivedAtWorkshopMs),
        cancelledAtMs: num(row.cancelledAtMs),
        customerName: row.customerName ?? null,
        clientId: num(row.clientId),
        assignedTechName: row.assignedTechName ?? null,
        assignedVehicleName: row.assignedVehicleName ?? null,
        webfleetVehicleId: row.webfleetVehicleId ?? null,
        tipo: row.tipo ?? null,
        origen: row.origen ?? null,
        motivo: row.motivo ?? null,
        descripcionAveria: row.descripcionAveria ?? null,
        plate: row.plate ?? null,
        plateRemolque: row.plateRemolque ?? null,
        esRemolque: Boolean(row.esRemolque),
        address: row.address ?? null,
        plateMismatch: Boolean(row.plateMismatch),
        waStatus: row.waStatus ?? null,
        kmRecorridos: num(row.kmRecorridos),
        distanciaKm,
        valoracion: num(row.valoracion),
        conFirma: Boolean(row.conFirma),
        conFotos: Boolean(row.conFotos),
      };
    })
  );
}

/** El periodo y los filtros de la petición; null si el periodo no vale. */
function periodoEstadistica(q: any): { desdeMs: number; hastaMs: number; filtros: FiltrosEstadistica } | null {
  const desdeMs = Number(q.desde);
  const hastaMs = Number(q.hasta);
  if (!Number.isFinite(desdeMs) || !Number.isFinite(hastaMs) || hastaMs <= desdeMs) return null;
  // Más de dos años de golpe no hace falta y sería una consulta enorme.
  if (hastaMs - desdeMs > 2 * 366 * 24 * 3600_000) return null;
  const txt = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    desdeMs,
    hastaMs,
    filtros: {
      cliente: txt(q.cliente), operario: txt(q.operario), furgoneta: txt(q.furgoneta),
      tipoAveria: txt(q.tipoAveria), origen: txt(q.origen),
    },
  };
}

/** El taller cuyas asistencias puede ver quien pregunta (como la lista). */
async function tallerParaEstadistica(req: any): Promise<{ tallerId: number | null } | null> {
  const panelUser = await getAssistPanelUser(req);
  if (!panelUser) return { tallerId: null };
  if (panelUser.esAdmin) {
    const sel = req.query.tallerId != null ? Number(req.query.tallerId) : NaN;
    return { tallerId: Number.isFinite(sel) ? sel : null };
  }
  if (panelUser.tallerId != null) return { tallerId: panelUser.tallerId };
  return null; // sin taller y sin ser admin: nada
}

app.get("/api/roadside-assistances/estadisticas", requireSupervisorRole, async (req, res) => {
  try {
    const p = periodoEstadistica(req.query);
    if (!p) return res.status(400).json({ error: "Periodo no válido (desde/hasta en ms, máximo dos años)" });
    const taller = await tallerParaEstadistica(req);
    if (!taller) return res.status(403).json({ error: "Sin taller asignado" });

    // El periodo anterior, de la misma duración, para comparar.
    const largo = p.hastaMs - p.desdeMs;
    const todas = await filasEstadistica(p.desdeMs - largo, p.hastaMs, taller.tallerId);
    const actuales = todas.filter((a) => a.createdAtMs >= p.desdeMs);
    const anteriores = todas.filter((a) => a.createdAtMs < p.desdeMs);
    const filas = filtrarEstadisticas(actuales, p.filtros);

    const datos = calcularEstadisticas(filas, filtrarEstadisticas(anteriores, p.filtros), p.desdeMs, p.hastaMs);
    // Para abrir las de cada alerta sin otra petición.
    const enAlertas = new Set(datos.alertas.flatMap((a) => a.ids));
    const fichas = Object.fromEntries(
      filas.filter((a) => enAlertas.has(a.id)).map((a) => [
        a.id,
        { id: a.id, createdAtMs: a.createdAtMs, cliente: nombreCliente(a), matricula: a.plate || a.plateRemolque || "", operario: a.assignedTechName },
      ])
    );
    res.json({
      desdeMs: p.desdeMs,
      hastaMs: p.hastaMs,
      opciones: opcionesFiltros(actuales),
      ...datos,
      fichas,
      detalle: String(req.query.detalle ?? "") === "1" ? detalleParaExcel(filas) : undefined,
    });
  } catch (error: any) {
    console.error("GET estadisticas error:", error);
    res.status(500).json({ error: error?.message || "Error calculando estadísticas" });
  }
});

// Ficha de un cliente: lo del periodo, más su evolución de los últimos 12 meses.
app.get("/api/roadside-assistances/estadisticas/cliente", requireSupervisorRole, async (req, res) => {
  try {
    const p = periodoEstadistica(req.query);
    if (!p || !p.filtros.cliente) return res.status(400).json({ error: "Faltan el cliente o el periodo" });
    const taller = await tallerParaEstadistica(req);
    if (!taller) return res.status(403).json({ error: "Sin taller asignado" });

    const largo = p.hastaMs - p.desdeMs;
    const anio = 366 * 24 * 3600_000;
    const desdeCarga = Math.min(p.desdeMs - largo, p.hastaMs - anio);
    const todas = filtrarEstadisticas(await filasEstadistica(desdeCarga, p.hastaMs, taller.tallerId), { cliente: p.filtros.cliente });
    const filas = todas.filter((a) => a.createdAtMs >= p.desdeMs);
    const anteriores = todas.filter((a) => a.createdAtMs >= p.desdeMs - largo && a.createdAtMs < p.desdeMs);
    const datos = calcularEstadisticas(filas, anteriores, p.desdeMs, p.hastaMs);
    res.json({
      cliente: p.filtros.cliente,
      desdeMs: p.desdeMs,
      hastaMs: p.hastaMs,
      ...datos,
      ...fichaCliente(filas),
      // La evolución, con el año entero aunque el periodo sea un mes.
      porMes: porMes(todas.filter((a) => a.createdAtMs >= p.hastaMs - anio)),
    });
  } catch (error: any) {
    console.error("GET estadisticas cliente error:", error);
    res.status(500).json({ error: error?.message || "Error calculando la ficha" });
  }
});

app.get("/api/roadside-assistances", exigirCredencial(authenticate), async (req, res) => {
  try {
    const includeClosed = String(req.query.includeClosed || "") === "true";

    // Aislamiento multi-taller. Reglas:
    //  - Admin (superadmin / admin de asistencias): respeta ?tallerId= del
    //    selector; sin parámetro ve todos los talleres.
    //  - Usuario con taller fijo: se fuerza su taller (ignora ?tallerId=).
    //  - Usuario sin taller y no admin: no ve ninguna asistencia (estricto).
    //  - Sin token (compatibilidad durante la transición): ve todo.
    const panelUser = await getAssistPanelUser(req);
    const conditions: string[] = [];
    const params: unknown[] = [];
    let idx = 1;

    if (!includeClosed) {
      conditions.push(`status NOT IN ('llegada_taller', 'cancelada')`);
    }

    if (panelUser) {
      if (panelUser.esAdmin) {
        const sel = req.query.tallerId != null ? Number(req.query.tallerId) : NaN;
        if (Number.isFinite(sel)) {
          conditions.push(`"tallerId" = $${idx++}`);
          params.push(sel);
        }
        // sin selección → todos los talleres
      } else if (panelUser.tallerId != null) {
        conditions.push(`"tallerId" = $${idx++}`);
        params.push(panelUser.tallerId);
      } else {
        // Sin taller y sin ser admin: no ve nada.
        return res.json([]);
      }
    }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    /*
     * Las fotos viajan CON la lista, no en una petición por tarjeta.
     *
     * La tarjeta enseña una tira de miniaturas, y lo fácil habría sido pedir
     * `/files` por cada asistencia al pintarla. Esta lista se refresca sola:
     * serían doscientas peticiones cada vez, para unas miniaturas.
     *
     * De cada asistencia salen el TOTAL y las cinco primeras. El total, porque
     * el «+N» de la tarjeta tiene que contar todas y no las que se mandaron.
     * Cinco y no cuatro, para que con exactamente cinco la tarjeta pueda decir
     * «+1» sin volver a preguntar.
     *
     * Queda fuera lo que no es una foto que hiciera el operario: la firma del
     * cliente —que es suya y no ilustra el servicio— y los adjuntos que no son
     * imagen, como el albarán en PDF, que como miniatura sería un cuadro gris.
     */
    const result = await db.query(
      `SELECT a.*,
              COALESCE(fot.total, 0) AS "fotosTotal",
              fot.miniaturas        AS "fotosMiniaturas"
         FROM roadside_assistances a
         LEFT JOIN LATERAL (
           SELECT COUNT(*)::int AS total,
                  json_agg(
                    json_build_object('id', t.id, 'url', t.url, 'kind', t.kind)
                    ORDER BY t."createdAtMs"
                  ) FILTER (WHERE t.orden <= 5) AS miniaturas
             FROM (
               SELECT id, url, kind, "createdAtMs",
                      row_number() OVER (ORDER BY "createdAtMs") AS orden
                 FROM roadside_assistance_files
                WHERE "assistanceId" = a.id
                  AND kind <> 'firma'
                  AND url ~* '\\.(jpe?g|png|webp|heic|heif|gif)($|\\?)'
             ) t
         ) fot ON true
         ${where ? where.replace(/\b(status|"tallerId")\b/g, "a.$1") : ""}
        ORDER BY a."createdAtMs" DESC
        LIMIT 200`,
      params
    );

    /*
     * La tira de miniaturas de cada tarjeta, firmada. Se firman todas de una
     * sola llamada para las doscientas asistencias del listado, no una por
     * foto: esta lista se refresca sola cada pocos segundos.
     */
    const asistencias = result.rows.map(normalizeRoadsideAssistanceRow);
    await firmarEnFilas(
      asistencias.flatMap((a: any) => (Array.isArray(a.fotosMiniaturas) ? a.fotosMiniaturas : []))
    );

    res.json(asistencias);
  } catch (error) {
    console.error("GET /api/roadside-assistances error:", error);
    res.status(500).json({ error: "Error obteniendo asistencias" });
  }
});

// Contexto del usuario del panel para pintar (o no) el selector de taller.
/**
 * La timeline de una asistencia, construida DESDE los eventos.
 *
 * No hay ninguna lista de hitos guardada en paralelo, y es deliberado: dos
 * fuentes para lo mismo se desincronizan y nadie sabe cuál mirar.
 */
app.get("/api/roadside-assistances/:id/timeline", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(422).json({ error: "Id inválido" });
    const data = await timelineDe("assist", id, {
      incluirTecnicos: req.query.tecnicos === "true",
      // La cadena completa trae también lo que anotó la plataforma de destino.
      cadenaCompleta: req.query.cadena === "true",
    });
    res.json({ data });
  } catch (error) {
    console.error("GET /api/roadside-assistances/:id/timeline error:", error);
    res.status(500).json({ error: "Error obteniendo la timeline" });
  }
});

/**
 * Kilómetros del servicio a partir del rastro GPS del móvil del técnico.
 *
 * El mismo cálculo y el mismo criterio que en Assist Central Pro: está en
 * `server/connect/recorrido.ts` y lo usan los dos paneles, para que dentro de
 * un año no enseñen kilómetros distintos del mismo servicio.
 *
 * El rastro del técnico no guarda el estado en cada punto, así que se toma del
 * historial de estados de la asistencia: el estado de un punto es el del
 * último cambio anterior a él. Con eso sale el mismo desglose de ida, trabajo
 * y vuelta sin tocar la app.
 *
 * Solo calcula: lo que se factura sigue siendo `serviceKm`, y para escribirlo
 * hay que confirmarlo abajo.
 */
app.get("/api/roadside-assistances/:id/recorrido", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(422).json({ error: "Id inválido" });
    const { recorridoDeAsistenciaCore } = await import("./connect/recorrido.ts");
    res.json({ data: await recorridoDeAsistenciaCore(id) });
  } catch (error) {
    console.error("GET /api/roadside-assistances/:id/recorrido error:", error);
    res.status(500).json({ error: "Error calculando el recorrido" });
  }
});

/**
 * Da por buenos los kilómetros calculados. Los escribe una persona, aunque los
 * haya calculado la máquina: de aquí sale un importe.
 *
 * No se pisa lo que ya haya anotado el técnico. Corregir a la baja lo que
 * declaró quien hizo el servicio no es cosa de un botón.
 */
app.post("/api/roadside-assistances/:id/recorrido/aplicar", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const km = Math.round(Number(req.body?.km));
    if (!Number.isInteger(id)) return res.status(422).json({ error: "Id inválido" });
    if (!Number.isFinite(km) || km < 0 || km > 2000) {
      return res.status(422).json({ error: "Kilómetros no válidos (0-2000)" });
    }
    const cur = await db.query(
      `SELECT "serviceKm" FROM roadside_assistances WHERE id = $1`, [id]);
    if (!cur.rows[0]) return res.status(404).json({ error: "Asistencia no encontrada" });
    if (cur.rows[0].serviceKm != null && Number(cur.rows[0].serviceKm) > 0) {
      return res.status(409).json({
        error: `Ya hay ${cur.rows[0].serviceKm} km anotados por el técnico. Cámbialos a mano si procede.`,
      });
    }
    await db.query(
      `UPDATE roadside_assistances SET "serviceKm" = $2, "updatedAtMs" = $3 WHERE id = $1`,
      [id, km, Date.now()]);
    await db.query(
      `INSERT INTO roadside_assistance_events ("assistanceId", status, note, "createdBy", "createdAtMs")
       SELECT $1, status, $2, $3, $4 FROM roadside_assistances WHERE id = $1`,
      [id, `Kilómetros del servicio fijados en ${km} a partir del rastro GPS`,
       (req as any).authCtx?.nombre ?? "oficina", Date.now()]);
    res.json({ data: { serviceKm: km } });
  } catch (error) {
    console.error("POST /api/roadside-assistances/:id/recorrido/aplicar error:", error);
    res.status(500).json({ error: "Error guardando los kilómetros" });
  }
});

/*
 * Llamaba a `getAssistPanelUser` pero no rechazaba nunca: sin credencial
 * devolvía `sinContexto: true` y, con él, la lista completa de talleres
 * activos. Ahora hace falta una credencial de panel —vale la clásica o la
 * sesión unificada—, y la transición de `sinContexto` se conserva para quien
 * entra con el token antiguo, que era su motivo.
 */
app.get("/api/roadside-assistances/mi-contexto", requirePanelRole, async (req, res) => {
  try {
    const panelUser = await getAssistPanelUser(req);
    const talleres = await db.query(
      `SELECT id, nombre FROM assist_talleres WHERE activo = true ORDER BY nombre ASC`
    );
    res.json({
      esAdmin: panelUser?.esAdmin ?? false,
      tallerId: panelUser?.tallerId ?? null,
      // Sin token (transición) tratamos como admin para no romper la vista.
      sinContexto: panelUser == null,
      talleres: talleres.rows.map((r: any) => ({ id: Number(r.id), nombre: r.nombre })),
    });
  } catch (error) {
    console.error("GET /api/roadside-assistances/mi-contexto error:", error);
    res.status(500).json({ error: "Error obteniendo contexto" });
  }
});

app.get("/api/roadside-assistances/historial", requireSupervisorRole, async (req, res) => {
  try {
    const q = String(req.query.q || "").trim().toLowerCase();
    const status = String(req.query.status || "").trim();
    const techName = String(req.query.techName || "").trim();
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = 50;
    const offset = (page - 1) * limit;

    const conditions: string[] = [];
    const params: unknown[] = [];
    let idx = 1;

    if (q) {
      conditions.push(
        `(LOWER("plate") LIKE $${idx} OR LOWER("customerName") LIKE $${idx} OR LOWER("customerPhone") LIKE $${idx} OR LOWER("address") LIKE $${idx})`
      );
      params.push(`%${q}%`);
      idx++;
    }
    if (status) {
      conditions.push(`status = $${idx}`);
      params.push(status);
      idx++;
    }
    if (techName) {
      conditions.push(`"assignedTechName" = $${idx}`);
      params.push(techName);
      idx++;
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const [dataResult, countResult] = await Promise.all([
      db.query(
        `SELECT * FROM roadside_assistances ${where} ORDER BY "createdAtMs" DESC LIMIT $${idx} OFFSET $${idx + 1}`,
        [...params, limit, offset]
      ),
      db.query(
        `SELECT COUNT(*) FROM roadside_assistances ${where}`,
        params
      ),
    ]);

    res.json({
      items: dataResult.rows.map(normalizeRoadsideAssistanceRow),
      total: Number(countResult.rows[0].count),
      page,
      limit,
    });
  } catch (error) {
    console.error("GET /api/roadside-assistances/historial error:", error);
    res.status(500).json({ error: "Error obteniendo historial" });
  }
});

// ETA aproximada antes de salir, por asistencia: ver core/etaEstimada.ts.
const cacheEtaEstimada = crearCacheEta();

/*
 * Asignada, aún sin salir: cuánto tardaría aproximadamente desde donde está
 * ahora la furgoneta (Webfleet o, si falla, la tablet). No se guarda en
 * etaMinutos: no es el trayecto real, es una estimación. La usan el
 * seguimiento y la tarjeta del panel, con la misma caché.
 */
async function etaEstimadaDeAsistencia(row: any): Promise<EtaEstimada | null> {
  const lat = normalizeNullableNumber(row?.latitude);
  const lng = normalizeNullableNumber(row?.longitude);
  if (
    !ESTADOS_ETA_ESTIMADA.has(String(row?.status)) ||
    lat == null || lng == null ||
    (!row?.webfleetVehicleId && !row?.assignedTechName)
  ) {
    return null;
  }
  const id = Number(row.id);
  const ahora = Date.now();
  const guardada = cacheEtaEstimada.leer(id, ahora);
  if (guardada) return guardada;
  try {
    const pos = await posicionDeAsistencia(row);
    if (!pos) return null;
    const eta = await calcularETA(pos, { lat, lng });
    const nueva: EtaEstimada = {
      minutos: eta.minutos,
      kilometros: eta.kilometros,
      calculadaAtMs: ahora,
      posicion: {
        lat: pos.lat, lng: pos.lng, fuente: pos.fuente, antigua: pos.antigua,
        atMs: pos.atMs, speedKmh: pos.speedKmh, moving: pos.moving,
      },
    };
    cacheEtaEstimada.guardar(id, nueva);
    return nueva;
  } catch (err: any) {
    console.warn(`ETA aproximada #${id}: ${err?.message ?? err}`);
    return null;
  }
}

/*
 * Kilómetros recorridos en una asistencia, para el contador del seguimiento:
 * desde la salida del taller hasta la llegada al taller (o ahora), ida y
 * vuelta, que es lo que se factura.
 *
 * Fuente: los trayectos de Webfleet de la furgoneta, que miden con el
 * odómetro; si fallan o no hay furgoneta, el GPS de la tablet (el mismo
 * cálculo que el informe de recorrido). Se guarda 2 minutos por asistencia:
 * la página se refresca cada 20 s y Webfleet limita las peticiones.
 */
const cacheKmAsistencia = new Map<number, { atMs: number; km: number; fuente: "furgoneta" | "tablet" }>();
const TTL_KM_ASISTENCIA_MS = 2 * 60_000;

/*
 * Km de las asistencias cerradas, guardados para las estadísticas. Poco a
 * poco (unas pocas cada vez) para no saturar Webfleet: las nuevas entran en
 * cuanto se cierran y las antiguas (último año) se van rellenando solas.
 */
let rellenandoKm = false;
async function rellenarKmAsistencias(lote = 4) {
  if (rellenandoKm) return;
  rellenandoKm = true;
  try {
    const r = await db.query(
      `SELECT * FROM roadside_assistances
        WHERE "kmCalculadoAtMs" IS NULL
          AND "departedAtMs" IS NOT NULL
          AND ("arrivedAtWorkshopMs" IS NOT NULL OR "cancelledAtMs" IS NOT NULL)
          AND "createdAtMs" > $1
        ORDER BY "createdAtMs" DESC
        LIMIT $2`,
      [Date.now() - 400 * 24 * 3600_000, lote]
    );
    for (const row of r.rows) {
      const a = normalizeRoadsideAssistanceRow(row);
      const km = await kmRecorridosDeAsistencia(a).catch(() => null);
      await db.query(
        `UPDATE roadside_assistances SET "kmRecorridos" = $2, "kmFuente" = $3, "kmCalculadoAtMs" = $4 WHERE id = $1`,
        [a.id, km ? Math.round(km.km * 10) / 10 : null, km?.fuente ?? null, Date.now()]
      );
      // Webfleet limita las consultas por minuto, y la usan también otras partes.
      await new Promise((ok) => setTimeout(ok, 5000));
    }
  } catch (e: any) {
    console.error("rellenarKmAsistencias:", e?.message ?? e);
  } finally {
    rellenandoKm = false;
  }
}

function startRellenoKmAsistencias() {
  setTimeout(() => void rellenarKmAsistencias(), 60_000);
  setInterval(() => void rellenarKmAsistencias(), 5 * 60_000);
}

async function kmRecorridosDeAsistencia(
  a: ReturnType<typeof normalizeRoadsideAssistanceRow>
): Promise<{ km: number; fuente: "furgoneta" | "tablet" } | null> {
  if (!a.departedAtMs) return null;
  const ahora = Date.now();
  const guardado = cacheKmAsistencia.get(a.id);
  // Cerrada: lo calculado ya no cambia, se queda.
  const cerrada = a.arrivedAtWorkshopMs != null || a.cancelledAtMs != null;
  if (guardado && (cerrada || ahora - guardado.atMs < TTL_KM_ASISTENCIA_MS)) return guardado;

  const desde = a.departedAtMs;
  const hasta = a.arrivedAtWorkshopMs || a.cancelledAtMs || ahora;
  let resultado: { km: number; fuente: "furgoneta" | "tablet" } | null = null;

  if (a.webfleetVehicleId) {
    try {
      const trips = await getWebfleetTrips(a.webfleetVehicleId, desde, hasta);
      if (trips.length > 0) {
        resultado = {
          km: trips.reduce((s, t) => s + (t.distance || 0), 0) / 1000,
          fuente: "furgoneta",
        };
      }
    } catch (err: any) {
      console.warn(`Km asistencia #${a.id} (Webfleet): ${err?.message ?? err}`);
    }
  }
  if (!resultado && a.assignedTechName) {
    try {
      const deLaAsistencia = await db.query(
        `SELECT lat, lng, "ts", "accuracyM", "speedKmh" FROM roadside_operator_track
          WHERE "assistanceId" = $1 AND "ts" BETWEEN $2 AND $3 ORDER BY "ts"`,
        [a.id, desde, hasta]
      );
      const puntos = unirPuntos(
        deLaAsistencia.rows.map((p: any) => ({
          lat: Number(p.lat), lng: Number(p.lng), atMs: Number(p.ts),
          accuracyM: p.accuracyM != null ? Number(p.accuracyM) : null,
          speedKmh: p.speedKmh != null ? Number(p.speedKmh) : null,
        })),
        await rastroTablet(a.assignedTechName, desde, hasta)
      );
      if (puntos.length >= 2) resultado = { km: analizarRecorrido(puntos).km, fuente: "tablet" };
    } catch (err: any) {
      console.warn(`Km asistencia #${a.id} (tablet): ${err?.message ?? err}`);
    }
  }
  if (resultado) {
    cacheKmAsistencia.set(a.id, { ...resultado, atMs: ahora });
    if (cacheKmAsistencia.size > 500) {
      for (const [id, v] of cacheKmAsistencia) {
        if (ahora - v.atMs > 24 * 60 * 60_000) cacheKmAsistencia.delete(id);
      }
    }
  }
  return resultado;
}

app.get("/api/roadside-tracking/:token", async (req, res) => {
  try {
    const token = String(req.params.token || "").trim();

    if (!token) {
      return res.status(400).json({ error: "Token de seguimiento no valido" });
    }

    const assistanceResult = await db.query(
      `
        SELECT *
        FROM roadside_assistances
        WHERE "trackingToken" = $1
        LIMIT 1
      `,
      [token]
    );

    if (assistanceResult.rows.length === 0) {
      return res.status(404).json({ error: "Seguimiento no encontrado" });
    }

    // Página pública: nada de TyreControl, ni por descuido (server/tyrecontrol/publico.ts).
    let assistance = sinDatosTyreControl(normalizeRoadsideAssistanceRow(assistanceResult.rows[0]));

    // Recalcular ETA en tiempo real si la furgoneta está en camino
    let etaWarning: string | null = null;
    // Las dos líneas del mapa: la ruta que le falta y lo ya recorrido.
    let rutaPendiente: Punto[] = [];
    let recorrido: Punto[] = [];
    let vehiclePosition: Awaited<ReturnType<typeof posicionDeAsistencia>> = null;

    // En camino al punto (en_camino) o de vuelta al taller (en_camino_base).
    // Sin furgoneta de Webfleet también: la tablet puede dar la posición.
    const enCaminoBase = assistance.status === "en_camino_base";
    const canRecalculate =
      (assistance.status === "en_camino" || enCaminoBase) &&
      assistance.latitude != null &&
      assistance.longitude != null;

    if (canRecalculate) {
      try {
        vehiclePosition = await posicionDeAsistencia(assistanceResult.rows[0]);
        if (!vehiclePosition) {
          throw new Error("Sin posición: ni Webfleet ni la tablet del operario");
        }

        // Destino: si vuelve al taller, ETA al taller; si no, al punto de avería
        let destino = { lat: assistance.latitude!, lng: assistance.longitude! };
        if (enCaminoBase) {
          const wcfg = await getWorkshopConfig();
          const wlat = parseFloat(wcfg.taller_lat);
          const wlng = parseFloat(wcfg.taller_lng);
          if (Number.isFinite(wlat) && Number.isFinite(wlng)) destino = { lat: wlat, lng: wlng };
        }

        const eta = await calcularETA(vehiclePosition, destino);
        rutaPendiente = eta.ruta;
        const now = Date.now();

        await db.query(
          `UPDATE roadside_assistances
           SET "etaMinutos" = $2, "etaKm" = $3, "etaActualizadoAt" = $4
           WHERE id = $1`,
          [assistance.id, eta.minutos, eta.kilometros, now]
        );

        assistance = {
          ...assistance,
          etaMinutos: eta.minutos,
          etaKm: eta.kilometros,
          etaActualizadoAt: now,
        };
      } catch (etaErr: any) {
        etaWarning = etaErr?.message ?? "Error recalculando ETA";
        console.error("tracking ETA recalc error:", etaWarning);
      }
    }

    // Asignada, aún sin salir: ETA aproximada desde donde está la furgoneta.
    const etaEstimada = await etaEstimadaDeAsistencia(assistanceResult.rows[0]);
    if (etaEstimada?.posicion) vehiclePosition = etaEstimada.posicion;

    const [eventsResult, filesResult] = await Promise.all([
      db.query(
        `SELECT status, "createdAtMs"
         FROM roadside_assistance_events
         WHERE "assistanceId" = $1
         ORDER BY "createdAtMs" ASC`,
        [assistance.id]
      ),
      db.query(
        `SELECT id, kind, url, "fileName", "createdAtMs"
         FROM roadside_assistance_files
         WHERE "assistanceId" = $1
         ORDER BY "createdAtMs" ASC`,
        [assistance.id]
      ),
    ]);

    // Datos de NUESTRA furgoneta (no del camión asistido). Al cliente se le
    // enseña marca/modelo + matrícula, que es lo que reconoce cuando la ve
    // llegar; el nombre interno ("Furgoneta 010") no le dice nada.
    // Se busca por el identificador de Webfleet y, si la asistencia no lo
    // tiene, por el nombre con el que se asignó.
    let vanPlate: string | null = null;
    let vanMarca: string | null = null;
    let vanModelo: string | null = null;
    try {
      const vp = assistance.webfleetVehicleId
        ? await db.query(
            `SELECT plate, marca, modelo FROM roadside_vehicles WHERE "webfleetVehicleId" = $1 LIMIT 1`,
            [assistance.webfleetVehicleId]
          )
        : assistance.assignedVehicleName
          ? await db.query(
              `SELECT plate, marca, modelo FROM roadside_vehicles WHERE name = $1 LIMIT 1`,
              [assistance.assignedVehicleName]
            )
          : null;
      vanPlate = vp?.rows[0]?.plate ?? null;
      vanMarca = vp?.rows[0]?.marca ?? null;
      vanModelo = vp?.rows[0]?.modelo ?? null;
    } catch { /* sin datos de furgoneta */ }

    // Coordenadas del taller (destino en vuelta al taller)
    let workshop: { lat: number; lng: number } | null = null;
    try {
      const wcfg = await getWorkshopConfig();
      const wlat = parseFloat(wcfg.taller_lat);
      const wlng = parseFloat(wcfg.taller_lng);
      if (Number.isFinite(wlat) && Number.isFinite(wlng)) workshop = { lat: wlat, lng: wlng };
    } catch { /* sin config */ }

    // Teléfono del técnico asignado, para que el cliente pueda llamarle
    // directamente desde la página de seguimiento.
    let techPhone: string | null = null;
    if (assistance.assignedTechName) {
      try {
        // De un técnico enlazado con Core, el de EMPRESA; nunca el personal.
        techPhone = await telefonoDeTecnicoParaCliente(assistance.assignedTechName);
      } catch { /* sin teléfono */ }
    }

    // Lo recorrido desde la salida del taller, mientras la asistencia sigue en marcha.
    const enMarcha = !["llegada_taller", "cancelada", "redirigida"].includes(String(assistance.status));
    if (assistance.departedAtMs && enMarcha) {
      recorrido = await recorridoHecho(`a:${assistance.id}`, assistance.webfleetVehicleId, assistance.departedAtMs, async () =>
        (await db.query(
          `SELECT lat, lng FROM roadside_operator_track WHERE "assistanceId" = $1 AND "ts" >= $2 ORDER BY "ts"`,
          [assistance.id, assistance.departedAtMs]
        )).rows.map((p: any) => ({ lat: Number(p.lat), lng: Number(p.lng) }))
      ).catch(() => []);
    }

    res.json({
      assistance,
      vanPlate,
      vanMarca,
      vanModelo,
      workshop,
      techPhone,
      ruta: rutaPendiente,
      recorrido,
      events: eventsResult.rows.map((e: any) => ({
        status: e.status,
        createdAtMs: Number(e.createdAtMs),
      })),
      // Las del seguimiento también firmadas: es la página que ve el cliente.
      files: (await firmarEnFilas(filesResult.rows)).map((f: any) => ({
        id: Number(f.id),
        kind: f.kind,
        url: f.url,
        fileName: f.fileName ?? null,
        createdAtMs: Number(f.createdAtMs),
      })),
      vehiclePosition: vehiclePosition
        ? {
            lat: Math.round(vehiclePosition.lat * 1000) / 1000,
            lng: Math.round(vehiclePosition.lng * 1000) / 1000,
            speedKmh: vehiclePosition.speedKmh,
            moving: vehiclePosition.moving,
            // De dónde sale: «furgoneta» (Webfleet) o «tablet» (el operario).
            fuente: vehiclePosition.fuente,
            antigua: vehiclePosition.antigua,
            atMs: vehiclePosition.atMs,
          }
        : null,
      etaWarning,
      // Contador de km del seguimiento: ida y vuelta, desde la salida del taller.
      kmRecorridos: await kmRecorridosDeAsistencia(assistance).then((k) =>
        k ? { km: Math.round(k.km * 10) / 10, fuente: k.fuente } : null
      ),
      etaEstimada: etaEstimada
        ? {
            minutos: etaEstimada.minutos,
            kilometros: etaEstimada.kilometros,
            calculadaAtMs: etaEstimada.calculadaAtMs,
          }
        : null,
      expired:
        assistance.status === "llegada_taller" ||
        assistance.status === "cancelada",
    });
  } catch (error) {
    console.error("GET /api/roadside-tracking/:token error:", error);
    res.status(500).json({ error: "Error obteniendo seguimiento" });
  }
});

app.get("/api/roadside-report/:token", async (req, res) => {
  try {
    const token = String(req.params.token || "").trim();
    if (!token) return res.status(400).json({ error: "Token no valido" });

    const assistanceResult = await db.query(
      `SELECT * FROM roadside_assistances WHERE "reportToken" = $1 LIMIT 1`,
      [token]
    );

    if (assistanceResult.rows.length === 0) {
      return res.status(404).json({ error: "Informe no encontrado" });
    }

    // Página pública: nada de TyreControl, ni por descuido (server/tyrecontrol/publico.ts).
    const assistance = sinDatosTyreControl(normalizeRoadsideAssistanceRow(assistanceResult.rows[0]));

    const [eventsResult, filesResult] = await Promise.all([
      db.query(
        `SELECT status, "createdAtMs"
         FROM roadside_assistance_events
         WHERE "assistanceId" = $1
         ORDER BY "createdAtMs" ASC`,
        [assistance.id]
      ),
      db.query(
        `SELECT id, kind, url, "fileName", "createdAtMs"
         FROM roadside_assistance_files
         WHERE "assistanceId" = $1
         ORDER BY "createdAtMs" ASC`,
        [assistance.id]
      ),
    ]);

    res.json({
      assistance,
      events: eventsResult.rows.map((e: any) => ({
        status: e.status,
        createdAtMs: Number(e.createdAtMs),
      })),
      files: filesResult.rows.map((f: any) => ({
        id: Number(f.id),
        kind: f.kind,
        url: f.url,
        fileName: f.fileName ?? null,
        createdAtMs: Number(f.createdAtMs),
      })),
      pdfUrl: `/api/roadside-report/${token}/pdf`,
    });
  } catch (error) {
    console.error("GET /api/roadside-report/:token error:", error);
    res.status(500).json({ error: "Error obteniendo informe" });
  }
});

app.get("/api/roadside-report/:token/pdf", async (req, res) => {
  try {
    const token = String(req.params.token || "").trim();
    if (!token) return res.status(400).json({ error: "Token no valido" });

    const assistanceResult = await db.query(
      `SELECT id FROM roadside_assistances WHERE "reportToken" = $1 LIMIT 1`,
      [token]
    );
    if (assistanceResult.rows.length === 0) {
      return res.status(404).json({ error: "Informe no encontrado" });
    }

    const id = Number(assistanceResult.rows[0].id);
    const { buffer } = await buildAssistanceReportPdfBuffer(id);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="asistencia_${id}.pdf"`);
    res.send(buffer);
  } catch (error: any) {
    console.error("GET /api/roadside-report/:token/pdf error:", error);
    if (!res.headersSent) {
      res.status(500).json({ error: "Error generando informe PDF" });
    }
  }
});

app.get(
  "/api/roadside-operator-codes",
  requireSupervisorRole,
  async (req, res) => {
    try {
      const role = await getRoleFromRequestAsync(req);
      const includeCode = role === "admin";

      const result = await db.query(`
        SELECT name, "roadsideOperatorCode"
        FROM techs
        WHERE NULLIF(TRIM(COALESCE("roadsideOperatorCode", '')), '') IS NOT NULL
        ORDER BY id ASC
      `);

      res.json(
        result.rows.map((row) =>
          normalizeRoadsideOperatorCodeRow(row, includeCode)
        )
      );
    } catch (error) {
      console.error("GET /api/roadside-operator-codes error:", error);
      res.status(500).json({ error: "Error obteniendo codigos de operario" });
    }
  }
);

app.put(
  "/api/roadside-operator-codes/:name",
  requireAdminRole,
  async (req, res) => {
    try {
      const name = String(req.params.name || "").trim();
      const code = String(req.body?.code || "").trim();

      if (!name) {
        return res.status(400).json({ error: "Operario no valido" });
      }

      if (!code || code.length < 4) {
        return res.status(400).json({
          error: "El codigo debe tener al menos 4 caracteres",
        });
      }

      const result = await db.query(
        `
          UPDATE techs
          SET "roadsideOperatorCode" = $2
          WHERE name = $1
          RETURNING name, "roadsideOperatorCode"
        `,
        [name, code]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: "Operario no encontrado" });
      }

      res.json(normalizeRoadsideOperatorCodeRow(result.rows[0]));
    } catch (error) {
      console.error("PUT /api/roadside-operator-codes/:name error:", error);
      res.status(500).json({ error: "Error guardando codigo de operario" });
    }
  }
);

app.delete(
  "/api/roadside-operator-codes/:name",
  requireAdminRole,
  async (req, res) => {
    try {
      const name = String(req.params.name || "").trim();

      if (!name) {
        return res.status(400).json({ error: "Operario no valido" });
      }

      const result = await db.query(
        `
          UPDATE techs
          SET "roadsideOperatorCode" = NULL
          WHERE name = $1
          RETURNING name, "roadsideOperatorCode"
        `,
        [name]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: "Operario no encontrado" });
      }

      res.json(normalizeRoadsideOperatorCodeRow(result.rows[0]));
    } catch (error) {
      console.error("DELETE /api/roadside-operator-codes/:name error:", error);
      res.status(500).json({ error: "Error dando de baja operario" });
    }
  }
);

/* ── ETA ─────────────────────────────────────────────────────────────── */
app.post("/api/maps/eta", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const { origen, destino } = req.body;
    const eta = await calcularETA(origen, destino);
    res.json({ ok: true, eta });
  } catch (error) {
    console.error("Error ETA:", error);
    res.status(500).json({ ok: false, error: "No se pudo calcular el ETA" });
  }
});

app.post("/api/roadside-eta", exigirCredencial(authenticate), async (req, res) => {
  try {
    const { origen, destino } = req.body as {
      origen?: { lat: number; lng: number };
      destino?: { lat: number; lng: number };
    };

    if (
      !origen || typeof origen.lat !== "number" || typeof origen.lng !== "number" ||
      !destino || typeof destino.lat !== "number" || typeof destino.lng !== "number"
    ) {
      res.status(400).json({ error: "Se requieren origen.lat, origen.lng, destino.lat, destino.lng" });
      return;
    }

    const result = await calcularETA(origen, destino);
    res.json(result);
  } catch (error: any) {
    const noKey = error?.message?.includes("no configurada");
    res.status(noKey ? 503 : 500).json({ error: error?.message || "Error calculando ETA" });
  }
});

app.get("/api/webfleet/debug", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {
    const { url, headers } = buildWebfleetRequest("showObjectReportExtern");
    const response = await fetch(url, { headers });
    const text = await response.text();
    res.json({
      status: response.status,
      authHeader: headers.Authorization ? "Basic ***" : "none",
      rawResponse: text.slice(0, 3000),
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message });
  }
});

// Diagnóstico de COMBUSTIBLE. showObjectReportExtern no devuelve nivel ni
// consumo si el equipo no tiene enlace CAN/FMS, pero los informes de viaje
// pueden traer fuel_usage (consumo, estimado o real según configuración).
// Este endpoint lanza las tres consultas y devuelve la respuesta CRUDA de
// cada una + las claves detectadas, para saber de qué datos disponemos.
//   /api/webfleet/debug-fuel?objectno=001&dias=7
app.get("/api/webfleet/debug-fuel", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const objectno = String(req.query.objectno || "").trim();
    if (!objectno) return res.status(400).json({ error: "Falta objectno (p. ej. ?objectno=001)" });
    const dias = Math.min(31, Math.max(1, Number(req.query.dias) || 7));
    const to = Date.now();
    const from = to - dias * 24 * 3600 * 1000;
    const rango = webfleetRange(from, to);

    const consultar = async (action: string, extra: Record<string, string>) => {
      try {
        const { url, headers } = buildWebfleetRequest(action, extra);
        const r = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
        const text = await r.text();
        let claves: string[] = [];
        let filas: number | null = null;
        try {
          const j = JSON.parse(text);
          const arr = Array.isArray(j) ? j : j?.data ?? [];
          filas = Array.isArray(arr) ? arr.length : null;
          if (Array.isArray(arr) && arr.length) claves = Object.keys(arr[0]);
        } catch {/* respuesta no JSON: se devuelve el texto igualmente */}
        // Lo que buscamos: cualquier clave que hable de combustible.
        const clavesCombustible = claves.filter((k) => /fuel|consum|tank|litro|liter/i.test(k));
        return { status: r.status, filas, claves, clavesCombustible, muestra: text.slice(0, 1500) };
      } catch (e: any) {
        return { error: e?.message || String(e) };
      }
    };

    const [objeto, viajes, resumen] = await Promise.all([
      consultar("showObjectReportExtern", { objectno }),
      consultar("showTripReportExtern", { objectno, ...rango }),
      consultar("showTripSummaryReportExtern", { objectno, ...rango }),
    ]);

    const hayCombustible = [objeto, viajes, resumen].some(
      (x: any) => Array.isArray(x?.clavesCombustible) && x.clavesCombustible.length > 0
    );
    res.json({
      objectno,
      dias,
      veredicto: hayCombustible
        ? "Hay campos de combustible: ver clavesCombustible en cada bloque."
        : "Sin campos de combustible en ninguna de las 3 consultas (equipo sin enlace CAN/FMS).",
      showObjectReportExtern: objeto,
      showTripReportExtern: viajes,
      showTripSummaryReportExtern: resumen,
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || "Error consultando Webfleet" });
  }
});

// ── Odómetro histórico: ¿nos puede decir Webfleet los km de un vehículo en una
// fecha y hora concretas del pasado?
//
// Vía 2 (libro de ruta): showLogbook devuelve los viajes de los últimos meses
// CON lectura de odómetro, así que el dato es directo. No todas las cuentas lo
// tienen contratado/activado; si no está, Webfleet responde errorCode 9.
// Vía 1 (viajes): showTripReportExtern siempre está, pero solo trae distancia,
// así que el km en T se reconstruye restando al odómetro actual lo recorrido
// después de T (interpolando el viaje que contenga T).
//
//   /api/webfleet/debug-odometer?objectno=001&dias=30&at=2026-07-15T09:40:00Z
app.get("/api/webfleet/debug-odometer", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const objectno = String(req.query.objectno || "").trim();
    if (!objectno) return res.status(400).json({ error: "Falta objectno (p. ej. ?objectno=001)" });
    const dias = Math.min(90, Math.max(1, Number(req.query.dias) || 30));
    const to = Date.now();
    const from = to - dias * 24 * 3600 * 1000;
    const rango = webfleetRange(from, to);
    // "a las 10:00" es hora de España, no UTC: si el parámetro no trae zona se
    // interpreta en Europe/Madrid (en verano son 2 horas, que en carretera son
    // más de 150 km de diferencia). Con Z o desfase explícito se respeta.
    const ZONA_ES = "Europe/Madrid";
    const desfaseZona = (ts: number) => {
      const p = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", {
          timeZone: ZONA_ES, hour12: false, year: "numeric", month: "2-digit",
          day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
        }).formatToParts(new Date(ts)).map((x) => [x.type, x.value])
      ) as Record<string, string>;
      return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - ts;
    };
    const parseFecha = (s: string): number => {
      const txt = s.trim();
      if (/(Z|[+-]\d{2}:?\d{2})$/i.test(txt)) return new Date(txt).getTime();
      let m = txt.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[T ]+(\d{1,2})[:.](\d{2}))?/);
      let Y: number, M: number, D: number, h: number, mi: number;
      if (m) { [, D, M, Y, h, mi] = m.map(Number) as any; }
      else {
        m = txt.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ]+(\d{1,2})[:.](\d{2}))?/);
        if (!m) return NaN;
        [, Y, M, D, h, mi] = m.map(Number) as any;
      }
      const supuesto = Date.UTC(Y, M - 1, D, h || 0, mi || 0);
      return supuesto - desfaseZona(supuesto);
    };

    const atMs = req.query.at ? parseFecha(String(req.query.at)) : null;
    if (req.query.at && !Number.isFinite(atMs as number)) {
      return res.status(400).json({
        error: "Parámetro at no válido. Formatos: 29/07/2026 10:00 · 2026-07-29 10:00 · 2026-07-29T08:00:00Z",
      });
    }
    if (atMs != null && atMs > to) {
      return res.status(400).json({
        error: "La fecha pedida está en el futuro: Webfleet no puede saber los km de una fecha que no ha llegado.",
        at: new Date(atMs).toISOString(), ahora: new Date(to).toISOString(),
      });
    }
    if (atMs != null && atMs < from) {
      return res.status(400).json({
        error: `La fecha pedida queda fuera del rango consultado (${dias} días). Repite con un dias mayor.`,
        at: new Date(atMs).toISOString(), desde: new Date(from).toISOString(),
      });
    }

    const RE_ODO = /odo|mileage|kilomet|milage/i;
    const consultar = async (action: string, extra: Record<string, string>) => {
      try {
        const { url, headers } = buildWebfleetRequest(action, extra);
        const r = await fetch(url, { headers, signal: AbortSignal.timeout(25000) });
        const text = await r.text();
        let json: any = null;
        try { json = JSON.parse(text); } catch {/* respuesta no JSON */}
        if (json && !Array.isArray(json) && json.errorCode) {
          return { status: r.status, errorCode: json.errorCode, errorMsg: json.errorMsg, filas: null, claves: [], clavesOdometro: [], datos: [] as any[] };
        }
        const arr: any[] = Array.isArray(json) ? json : json?.data ?? [];
        const claves = arr.length ? Object.keys(arr[0]) : [];
        return {
          status: r.status,
          filas: arr.length,
          claves,
          clavesOdometro: claves.filter((k) => RE_ODO.test(k)),
          datos: arr,
          muestra: text.slice(0, 800),
        };
      } catch (e: any) {
        return { error: e?.message || String(e), filas: null, claves: [], clavesOdometro: [], datos: [] as any[] };
      }
    };

    const [objeto, libro, libroHist, viajes] = await Promise.all([
      consultar("showObjectReportExtern", { objectno }),
      consultar("showLogbook", { objectno, ...rango }),
      consultar("showLogbook_history", { objectno, ...rango }),
      consultar("showTripReportExtern", { objectno, ...rango }),
    ]);

    const odometroActualKm = objeto.datos?.length ? webfleetOdometerKm(objeto.datos[0]) : null;

    // Km en el instante pedido, por las dos vías, para poder compararlas.
    const num = (x: any) => (Number.isFinite(Number(x)) ? Number(x) : null);
    const kmEn = (filas: any[], ts: number, anclaKm: number | null) => {
      const tramos = filas
        .map((f) => ({
          ini: f.start_time ? new Date(f.start_time).getTime() : null,
          fin: f.end_time ? new Date(f.end_time).getTime() : null,
          odoFin: num(f.end_odometer ?? f.odometer_end ?? f.end_odo ?? f.odometer),
          distancia: num(f.distance),
        }))
        .filter((f) => f.fin != null)
        .sort((a, b) => (a.fin as number) - (b.fin as number));

      const previos = tramos.filter((f) => (f.fin as number) <= ts && f.odoFin != null);
      if (previos.length) {
        const p = previos[previos.length - 1];
        return { km: p.odoFin, metodo: "lectura directa del libro de ruta",
                 referencia: new Date(p.fin as number).toISOString(), precisionKm: 0 };
      }
      if (anclaKm == null) return null;
      let despues = 0;
      let dentro = 0;
      for (const f of tramos) {
        const d = (f.distancia ?? 0) / 1000;
        if (f.ini != null && f.ini >= ts) despues += d;
        else if (f.ini != null && f.ini < ts && (f.fin as number) > ts) {
          despues += d * (((f.fin as number) - ts) / ((f.fin as number) - f.ini));
          dentro = d;
        }
      }
      return { km: Math.round((anclaKm - despues) * 10) / 10,
               metodo: "reconstruido desde el odómetro actual restando los viajes posteriores",
               referencia: "odómetro actual", precisionKm: Math.round(dentro * 10) / 10 };
    };

    const filasLibro = (libro.datos?.length ? libro.datos : libroHist.datos) ?? [];
    const kmSolicitado = atMs
      ? {
          at: new Date(atMs).toISOString(),
          atLocal: new Intl.DateTimeFormat("es-ES", { timeZone: ZONA_ES, dateStyle: "short", timeStyle: "short" }).format(new Date(atMs)) + ` (${ZONA_ES})`,
          porLibroDeRuta: filasLibro.length ? kmEn(filasLibro, atMs, odometroActualKm) : null,
          porViajes: viajes.datos?.length ? kmEn(viajes.datos, atMs, odometroActualKm) : null,
        }
      : null;

    const libroDisponible = filasLibro.length > 0;
    const libroConOdometro = libro.clavesOdometro.length > 0 || libroHist.clavesOdometro.length > 0;

    res.json({
      objectno,
      dias,
      odometroActualKm,
      veredicto: libroDisponible
        ? (libroConOdometro
            ? "VÍA 2 DISPONIBLE: el libro de ruta responde y trae odómetro (ver clavesOdometro)."
            : "El libro de ruta responde pero SIN campos de odómetro: usar la vía 1 (viajes).")
        : "Sin libro de ruta en esta cuenta (ver errorCode): usar la vía 1 (viajes) + serie propia.",
      kmSolicitado,
      // Se devuelven solo las claves y unas pocas filas: el volcado completo no
      // aporta y puede ser enorme.
      showObjectReportExtern: { ...objeto, datos: objeto.datos?.slice(0, 1) },
      showLogbook: { ...libro, datos: libro.datos?.slice(0, 3) },
      showLogbook_history: { ...libroHist, datos: libroHist.datos?.slice(0, 3) },
      showTripReportExtern: { ...viajes, datos: viajes.datos?.slice(0, 3) },
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || "Error consultando Webfleet" });
  }
});

app.get("/api/webfleet/vehicles", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {
    const { url, headers } = buildWebfleetRequest("showObjectReportExtern");
    const response = await fetch(url, { headers });
    if (!response.ok) return res.status(502).json({ error: `Webfleet error HTTP ${response.status}` });

    const data = await jsonAjeno(response);
    if (data?.errorCode) return res.status(502).json({ error: `Webfleet error ${data.errorCode}: ${data.errorMsg}` });

    // Cruzar con nuestra BD: matrícula, taller y estado operativo.
    // Multi-taller (fase 4): las furgonetas de OTROS talleres de la empresa se
    // ven con estado + ubicación + técnico, pero sin el detalle de la
    // asistencia (ni informe de seguimiento).
    const dbVehicles = await db.query(`
      SELECT rv."webfleetVehicleId", rv.plate, rv.name, rv."tallerId", rv.active,
             at.nombre AS "tallerNombre",
             ra.id AS "asistenciaActivaId",
             ra."assignedTechName" AS "techName"
      FROM roadside_vehicles rv
      LEFT JOIN assist_talleres at ON at.id = rv."tallerId"
      LEFT JOIN LATERAL (
        SELECT id, "assignedTechName"
        FROM roadside_assistances a
        WHERE a."assignedVehicleName" = rv.name
          AND a.status IN ('asignada','en_camino','en_punto','inicio_reparacion','finalizada','en_camino_base')
        ORDER BY a."createdAtMs" DESC
        LIMIT 1
      ) ra ON true
      WHERE rv."webfleetVehicleId" IS NOT NULL
    `);
    const infoByWebfleetId = new Map<string, any>(
      dbVehicles.rows.map((r: any) => [r.webfleetVehicleId, r])
    );

    // Taller del usuario del panel (si tiene taller fijo). Admin/superadmin o
    // sin token → todo se trata como propio (compatibilidad).
    const panelUser = await getAssistPanelUser(_req);
    const miTallerId = panelUser && !panelUser.esAdmin ? panelUser.tallerId : null;

    const vehicles = Array.isArray(data) ? data : data?.data ?? [];
    res.json(
      vehicles
        // Una furgoneta dada de baja sigue existiendo en Webfleet, pero para
        // nosotros ya no es flota: fuera del mapa y del selector. Los objetos
        // que no tenemos dados de alta se siguen mostrando: no están de baja,
        // simplemente no están fichados todavía.
        .filter((v: any) => infoByWebfleetId.get(v.objectno)?.active !== false)
        .map((v: any) => {
        const info = infoByWebfleetId.get(v.objectno);
        const tallerId = info?.tallerId != null ? Number(info.tallerId) : null;
        const esPropio = miTallerId == null || tallerId == null || tallerId === miTallerId;
        return {
          objectno: v.objectno,
          objectname: v.objectname ?? v.objectno,
          lat: Number(v.latitude_mdeg) / 1_000_000,
          lng: Number(v.longitude_mdeg) / 1_000_000,
          postext: v.postext_short ?? v.postext ?? null,
          timestamp: v.pos_time ?? null,
          plate: info?.plate ?? null,
          speedKmh: v.speed_kmh != null ? Number(v.speed_kmh) : null,
          tallerId,
          tallerNombre: info?.tallerNombre ?? null,
          esPropio,
          estado: info?.asistenciaActivaId != null ? "trabajando" : "en_taller",
          techName: info?.techName ?? null,
        };
      })
    );
  } catch (error: any) {
    res.status(500).json({ error: error?.message || "Error listando vehículos Webfleet" });
  }
});

app.get("/api/webfleet/vehicle/:vehicleId/position", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const position = await getWebfleetVehiclePosition(String(req.params.vehicleId));
    res.json(position);
  } catch (error: any) {
    const noConfig = error?.message?.includes("no configuradas");
    res.status(noConfig ? 503 : 500).json({ error: error?.message || "Error obteniendo posición Webfleet" });
  }
});

// ── TyreControl: Webfleet ─────────────────────────────────────────────────────
// Usa las credenciales de la empresa (tc_webfleet_config) o, si aún no las tiene,
// las globales del módulo de asistencia. Así los vehículos de la cuenta ya
// disponible funcionan hoy y cada cliente se conecta al entregar su propia API.

// Odómetro TOTAL del vehículo en km. Webfleet (showObjectReportExtern) da:
//   odometer_long → metros (preciso)
//   odometer      → hectómetros (0,1 km)
// Ambos son el cuentakilómetros real del vehículo, no un parcial.
function webfleetOdometerKm(o: any): number | null {
  const long = Number(o?.odometer_long);
  if (Number.isFinite(long) && long > 0) return Math.round(long / 1000); // metros → km
  const hm = Number(o?.odometer);
  if (Number.isFinite(hm) && hm > 0) return Math.round(hm / 10); // hectómetros → km
  const cand = Number(o?.can_odometer ?? o?.dashboard_odometer ?? o?.mileage ?? o?.milage);
  if (Number.isFinite(cand) && cand > 0) return cand > 200000 ? Math.round(cand / 1000) : Math.round(cand);
  return null;
}

// Fuerza un ciclo de sincronización de "vehículos en base" y devuelve el nº
// de vehículos actualizados. Para el botón "Sincronizar ahora" de la config.
app.post("/api/tyrecontrol/webfleet/sync", authenticate, requireModule("tyrecontrol"), async (_req, res) => {
  const r = await syncWebfleetOnce();
  if ("error" in r) return res.status(502).json(r);
  res.json(r);
});

// Mira el buzón del CheckPoint ahora mismo, sin esperar al temporizador. Para
// probar la configuración del buzón sin quedarse quince minutos mirando.
app.post("/api/tyrecontrol/checkpoint/revisar", authenticate, requireModule("tyrecontrol"), async (_req, res) => {
  const r = await revisarBuzonCheckpoint();
  if ("error" in r) return res.status(502).json(r);
  res.json(r);
});

// Lista de objetos Webfleet de una empresa (para enlazar vehículos por su ID).
app.get("/api/tyrecontrol/webfleet/objects", authenticate, requireModule("tyrecontrol"), async (req, res) => {
  try {
    const empresa = await empresaTelematicaAutorizada(req, res);
    if (!empresa) return;
    const creds = await resolveWebfleetCreds(empresa);
    if (!creds) return res.status(503).json({ error: "Webfleet no configurado" });
    const { url, headers } = buildWebfleetRequest("showObjectReportExtern", {}, creds);
    const r = await fetch(url, { headers });
    if (!r.ok) return res.status(502).json({ error: `Webfleet HTTP ${r.status}` });
    const data = await jsonAjeno(r);
    if (data?.errorCode) return res.status(502).json({ error: `Webfleet ${data.errorCode}: ${data.errorMsg}` });
    const objs = Array.isArray(data) ? data : data?.data ?? [];
    res.json(objs.map((v: any) => ({
      objectno: v.objectno,
      objectname: v.objectname ?? v.objectno,
      odometer_km: webfleetOdometerKm(v),
      pos_time: v.pos_time ?? null,
    })));
  } catch (e: any) { res.status(500).json({ error: e?.message || "Error Webfleet" }); }
});

// Estado de un objeto: km (odómetro) + posición. Para sincronizar un vehículo.
app.get("/api/tyrecontrol/webfleet/odometer", authenticate, requireModule("tyrecontrol"), async (req, res) => {
  try {
    const objectno = String(req.query.objectno || "");
    if (!objectno) return res.status(400).json({ error: "Falta empresa u objectno" });
    const empresa = await empresaTelematicaAutorizada(req, res);
    if (!empresa) return;
    const creds = await resolveWebfleetCreds(empresa);
    if (!creds) return res.status(503).json({ error: "Webfleet no configurado" });
    const { url, headers } = buildWebfleetRequest("showObjectReportExtern", { objectno }, creds);
    const r = await fetch(url, { headers });
    if (!r.ok) return res.status(502).json({ error: `Webfleet HTTP ${r.status}` });
    const data = await jsonAjeno(r);
    if (data?.errorCode) return res.status(502).json({ error: `Webfleet ${data.errorCode}: ${data.errorMsg}` });
    const objs = Array.isArray(data) ? data : data?.data ?? [];
    const o = objs.find((v: any) => String(v.objectno) === String(objectno)) ?? objs[0];
    if (!o) return res.status(404).json({ error: "Objeto no encontrado en Webfleet" });
    const lat = o.latitude_mdeg != null ? Number(o.latitude_mdeg) / 1e6 : (o.latitude != null ? Number(o.latitude) : null);
    const lng = o.longitude_mdeg != null ? Number(o.longitude_mdeg) / 1e6 : (o.longitude != null ? Number(o.longitude) : null);
    const speed = Number(o.speed);
    res.json({
      objectno,
      objectname: o.objectname ?? objectno,
      odometer_km: webfleetOdometerKm(o),
      lat: Number.isFinite(lat as number) ? lat : null,
      lng: Number.isFinite(lng as number) ? lng : null,
      postext: o.postext ?? o.postext_short ?? null,
      speed_kmh: Number.isFinite(speed) ? speed : null,
      pos_time: o.pos_time ?? null,
    });
  } catch (e: any) { res.status(500).json({ error: e?.message || "Error Webfleet" }); }
});

// ── Estado de la integración Webfleet de un cliente ─────────────────────────
//
// Para poder migrar los clientes al gestor de secretos de uno en uno hace falta
// poder VER por dónde va cada uno. Hasta ahora el panel deducía «Configurado»
// de si la tabla tenía cuenta, y desde que las credenciales pueden vivir en el
// gestor eso miente: un cliente ya migrado, con la tabla vacía, aparecería como
// «Sin configurar» aunque funcione perfectamente.
//
// Devuelve de dónde salen las credenciales, nunca cuáles son. Con `probar=1`
// además hace una llamada real a Webfleet, que es la única forma honesta de
// decir que una migración ha salido bien: que las credenciales nuevas contestan.
//
//   /api/tyrecontrol/webfleet/estado?empresa=<uuid>[&probar=1]
app.get("/api/tyrecontrol/webfleet/estado", authenticate, requireModule("tyrecontrol"), async (req, res) => {
  const empresa = await empresaTelematicaAutorizada(req, res);
  if (!empresa) return;

  const { creds, origen } = await resolverCredencialesWebfleet(empresa);
  const base = { origen, configurado: origen !== "ninguno" };

  if (String(req.query.probar || "") !== "1") return res.json(base);
  if (!creds) {
    return res.json({ ...base, probado: true, ok: false, mensaje: "No hay credenciales configuradas" });
  }

  // El resultado de la prueba NUNCA es un error del endpoint: que Webfleet
  // rechace unas credenciales es información, no un fallo del servidor. Por eso
  // se responde 200 con ok:false y el motivo, y el try envuelve solo la llamada.
  try {
    // La llamada más barata que confirma que la cuenta responde. Se pide la
    // flota entera, como el resto del módulo, pero solo se cuenta: aquí no
    // interesan los vehículos, interesa que Webfleet conteste.
    const { url, headers } = buildWebfleetRequest("showObjectReportExtern", {}, creds);
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
    if (!r.ok) {
      return res.json({ ...base, probado: true, ok: false, mensaje: `Webfleet respondió HTTP ${r.status}` });
    }
    const data = await jsonAjeno(r);
    if (data?.errorCode) {
      return res.json({ ...base, probado: true, ok: false, mensaje: `Webfleet ${data.errorCode}: ${data.errorMsg}` });
    }
    const objs = Array.isArray(data) ? data : data?.data ?? [];
    res.json({ ...base, probado: true, ok: true, vehiculos: objs.length });
  } catch (e: any) {
    res.json({ ...base, probado: true, ok: false, mensaje: e?.message || "Error al probar Webfleet" });
  }
});

// ── Conducción eficiente (Webfleet) ─────────────────────────────────────────
// Los equipos de la flota no tienen enlace CAN/FMS, así que Webfleet devuelve
// fuel_usage y co2 SIEMPRE a 0. Lo que sí trae, y es aprovechable, son los
// indicadores de conducción de TomTom (OptiDrive), el ralentí y los excesos de
// velocidad. Este endpoint los agrega para la pestaña "Conducción" de la
// Analítica de Productividad.
//
// Una sola llamada por informe para TODA la flota (sin objectno), no una por
// vehículo: es lo que hace que esto sea rápido con flotas grandes.
//   /api/tyrecontrol/webfleet/conduccion?empresa=<uuid>&dias=30
app.get("/api/tyrecontrol/webfleet/conduccion", authenticate, requireModule("tyrecontrol"), async (req, res) => {
  try {
    const empresa = await empresaTelematicaAutorizada(req, res);
    if (!empresa) return;
    const dias = Math.min(90, Math.max(1, Number(req.query.dias) || 30));
    const creds = await resolveWebfleetCreds(empresa);
    if (!creds) return res.status(503).json({ error: "Webfleet no configurado" });

    const to = Date.now();
    const from = to - dias * 24 * 3600 * 1000;
    const rango = webfleetRange(from, to);

    const pedir = async (action: string) => {
      const { url, headers } = buildWebfleetRequest(action, rango, creds);
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(25000) });
      if (!r.ok) throw new Error(`Webfleet ${action} HTTP ${r.status}`);
      const data = await jsonAjeno(r);
      if (data?.errorCode) throw new Error(`Webfleet ${data.errorCode}: ${data.errorMsg}`);
      return (Array.isArray(data) ? data : data?.data ?? []) as any[];
    };

    const [viajes, resumen] = await Promise.all([
      pedir("showTripReportExtern"),
      pedir("showTripSummaryReportExtern"),
    ]);

    // Matrícula de nuestros vehículos por objectno de Webfleet.
    const { data: vehs } = await supabase
      .from("tc_vehiculos")
      .select("matricula, webfleet_vehicle_id")
      .eq("empresa_id", empresa)
      .not("webfleet_vehicle_id", "is", null);
    const matriculaPorObj = new Map<string, string>(
      (vehs ?? []).map((v: any) => [String(v.webfleet_vehicle_id), v.matricula])
    );

    const num = (x: any) => (Number.isFinite(Number(x)) ? Number(x) : 0);
    type Acc = {
      objectno: string; objectname: string; matricula: string | null;
      viajes: number; distancia_m: number; duracion_s: number; ralenti_s: number;
      optidriveSuma: number; optidriveN: number;
      excesos: number; eventos: number; vmax: number;
    };
    const porVehiculo = new Map<string, Acc>();
    const porConductor = new Map<string, { conductor: string; viajes: number; distancia_m: number; ralenti_s: number; duracion_s: number; optidriveSuma: number; optidriveN: number }>();

    for (const t of viajes) {
      const key = String(t.objectno ?? "");
      if (!key) continue;
      const a = porVehiculo.get(key) ?? {
        objectno: key, objectname: t.objectname ?? key,
        matricula: matriculaPorObj.get(key) ?? null,
        viajes: 0, distancia_m: 0, duracion_s: 0, ralenti_s: 0,
        optidriveSuma: 0, optidriveN: 0, excesos: 0, eventos: 0, vmax: 0,
      };
      a.viajes += 1;
      a.distancia_m += num(t.distance);
      a.duracion_s += num(t.duration);
      a.ralenti_s += num(t.idle_time);
      // Los indicadores de OptiDrive son 0..1; solo cuentan si vienen informados.
      if (t.optidrive_indicator != null) { a.optidriveSuma += num(t.optidrive_indicator); a.optidriveN += 1; }
      a.excesos += num(t.speeding_indicator);
      a.eventos += num(t.drivingevents_indicator);
      a.vmax = Math.max(a.vmax, num(t.max_speed));
      porVehiculo.set(key, a);

      const cond = (t.drivername ?? "").toString().trim();
      if (cond) {
        const c = porConductor.get(cond) ?? { conductor: cond, viajes: 0, distancia_m: 0, ralenti_s: 0, duracion_s: 0, optidriveSuma: 0, optidriveN: 0 };
        c.viajes += 1; c.distancia_m += num(t.distance); c.ralenti_s += num(t.idle_time); c.duracion_s += num(t.duration);
        if (t.optidrive_indicator != null) { c.optidriveSuma += num(t.optidrive_indicator); c.optidriveN += 1; }
        porConductor.set(cond, c);
      }
    }

    // El resumen diario aporta el tiempo con motor en marcha (operatingtime) y
    // las paradas, que el informe de viajes no da.
    const standstillPorObj = new Map<string, { standstill_s: number; operating_s: number; tours: number }>();
    for (const s of resumen) {
      const key = String(s.objectno ?? "");
      if (!key) continue;
      const cur = standstillPorObj.get(key) ?? { standstill_s: 0, operating_s: 0, tours: 0 };
      cur.standstill_s += num(s.standstill);
      cur.operating_s += num(s.operatingtime);
      cur.tours += num(s.tours);
      standstillPorObj.set(key, cur);
    }

    const pct = (parte: number, total: number) => (total > 0 ? Math.round((1000 * parte) / total) / 10 : 0);
    const filas = [...porVehiculo.values()].map((a) => {
      const extra = standstillPorObj.get(a.objectno);
      return {
        objectno: a.objectno,
        vehiculo: a.matricula ?? a.objectname,
        enlazado: a.matricula != null,
        viajes: a.viajes,
        km: Math.round(a.distancia_m / 1000),
        horas: Math.round((a.duracion_s / 3600) * 10) / 10,
        ralenti_min: Math.round(a.ralenti_s / 60),
        pct_ralenti: pct(a.ralenti_s, a.duracion_s),
        optidrive: a.optidriveN ? Math.round((100 * a.optidriveSuma) / a.optidriveN) : null,
        excesos: Math.round(a.excesos * 10) / 10,
        vmax: a.vmax,
        paradas_min: extra ? Math.round(extra.standstill_s / 60) : null,
        tours: extra?.tours ?? null,
      };
    }).sort((x, y) => y.km - x.km);

    const totDur = [...porVehiculo.values()].reduce((s, a) => s + a.duracion_s, 0);
    const totRal = [...porVehiculo.values()].reduce((s, a) => s + a.ralenti_s, 0);
    const totKm = filas.reduce((s, f) => s + f.km, 0);
    const conOpti = filas.filter((f) => f.optidrive != null);

    res.json({
      dias,
      // Se deja explícito para que la app pueda avisar: sin CAN no hay consumo.
      combustible_disponible: false,
      kpis: {
        vehiculos: filas.length,
        viajes: filas.reduce((s, f) => s + f.viajes, 0),
        km: totKm,
        horas: Math.round((totDur / 3600) * 10) / 10,
        ralenti_horas: Math.round((totRal / 3600) * 10) / 10,
        pct_ralenti: pct(totRal, totDur),
        optidrive: conOpti.length
          ? Math.round(conOpti.reduce((s, f) => s + (f.optidrive ?? 0), 0) / conOpti.length)
          : null,
      },
      por_vehiculo: filas,
      por_conductor: [...porConductor.values()]
        .map((c) => ({
          conductor: c.conductor,
          viajes: c.viajes,
          km: Math.round(c.distancia_m / 1000),
          pct_ralenti: pct(c.ralenti_s, c.duracion_s),
          optidrive: c.optidriveN ? Math.round((100 * c.optidriveSuma) / c.optidriveN) : null,
        }))
        .sort((a, b) => b.km - a.km),
    });
  } catch (e: any) {
    res.status(502).json({ error: e?.message || "Error consultando Webfleet" });
  }
});

/**
 * Poner una asistencia en camino: ETA, estado, WhatsApp al cliente y diario.
 *
 * ── Por qué es una función y no solo una ruta ──────────────────────────────
 *
 * La ruta del operario hacía `fetch("http://localhost:PORT/api/asistencias/
 * .../en-camino")` para no repetir esto. Funcionó mientras la ruta de dentro no
 * pedía credencial; el día que pasó a pedirla, esa llamada interna —que no
 * manda ninguna cabecera— empezó a contestar 401 «No autorizado», y eso es lo
 * que le salía al operario al pulsar «En camino» en el móvil.
 *
 * Llamarse a uno mismo por HTTP tiene ese defecto de fondo: la petición interna
 * no es la del operario, así que pierde quién la hizo y vuelve a pasar por un
 * guarda que ya se había pasado fuera. Compartiendo la función no hay segunda
 * petición que autenticar.
 *
 * Devuelve el estado y el cuerpo en vez de escribir en `res` para que las dos
 * rutas contesten igual sin que ésta sepa nada de HTTP.
 */
async function ponerAsistenciaEnCamino(
  id: number,
  req: express.Request
): Promise<{ status: number; body: any }> {
  try {
    const current = await db.query(
      `SELECT * FROM roadside_assistances WHERE id = $1 LIMIT 1`,
      [id]
    );
    if (current.rows.length === 0) {
      return { status: 404, body: { error: "Asistencia no encontrada" } };
    }

    const row = current.rows[0];
    const destLat = normalizeNullableNumber(row.latitude);
    const destLng = normalizeNullableNumber(row.longitude);
    if (destLat === null || destLng === null) {
      return {
        status: 400,
        body: { error: "La asistencia no tiene coordenadas de destino" },
      };
    }

    // Webfleet o, si falla, la tablet. Sin ninguna, el taller como origen.
    const posicion = await posicionDeAsistencia(row);
    const origen: { lat: number; lng: number } = posicion ?? { lat: 41.1452, lng: 1.3987 };

    const destino = { lat: destLat, lng: destLng };
    const eta = await calcularETA(origen, destino);
    const now = Date.now();

    const result = await db.query(
      `
        UPDATE roadside_assistances
        SET
          status = 'en_camino',
          "departedAtMs" = COALESCE("departedAtMs", $2),
          "etaMinutos" = $3,
          "etaKm" = $4,
          "updatedAtMs" = $2
        WHERE id = $1
        RETURNING *
      `,
      [id, now, eta.minutos, eta.kilometros]
    );

    const updated = normalizeRoadsideAssistanceRow(result.rows[0]);

    /*
     * La línea del diario, que es de donde salen los «Últimos eventos» de la
     * página de seguimiento que ve el cliente.
     *
     * Faltaba: esta ruta cambiaba el estado y ponía «departedAtMs» pero no
     * apuntaba nada, así que el cliente veía la barra de pasos avanzar a «En
     * camino» y la lista de eventos quedarse en «Asignada». El camino
     * AUTOMÁTICO —la vigilancia de Webfleet, más abajo— sí lo apuntaba, y por
     * eso la misma asistencia contaba una cosa u otra según hubiera salido
     * sola o le hubieran dado al botón.
     *
     * Solo cuando el estado CAMBIA de verdad: pulsar «En camino» dos veces son
     * dos peticiones, y dos líneas iguales en el diario del cliente no cuentan
     * nada que no contara una. Mismo criterio que el cambio de estado del panel.
     */
    if (row.status !== "en_camino") {
      await db.query(
        `INSERT INTO roadside_assistance_events ("assistanceId", status, note, "createdBy", "createdAtMs")
         VALUES ($1, 'en_camino', NULL, $2, $3)`,
        [id, (req as any).roadsideOperator?.techName ?? "panel", now]
      ).catch((e: any) => {
        // Apuntar no puede tumbar una salida ya guardada: el operario ya está
        // en camino y el estado es lo que manda. Queda en el log.
        console.error("en-camino diario:", e?.message);
      });
    }

    // Enviar WhatsApp si tiene teléfono y no se ha enviado ya
    let whatsappWarning: string | undefined;
    if (updated.customerPhone && !row.whatsappEnCaminoEnviado) {
      try {
        const trackingUrl = buildRoadsideTrackingUrl(req, updated);
        const waResult = await sendRoadsideStatusWhatsApp(updated, "en_camino", {
          etaMinutos: updated.etaMinutos,
          etaKm: updated.etaKm,
          trackingUrl,
        });

        if (waResult?.status === "sent") {
          await db.query(
            `UPDATE roadside_assistances
             SET "whatsappEnCaminoEnviado" = true, "whatsappEnCaminoAt" = $2
             WHERE id = $1`,
            [id, now]
          );
        } else {
          whatsappWarning = `WhatsApp no enviado: ${waResult?.reason ?? "desconocido"}`;
        }
      } catch (waErr: any) {
        whatsappWarning = `WhatsApp fallido: ${waErr?.message ?? "error desconocido"}`;
        console.error("en-camino WhatsApp error:", waErr?.message);
      }
    }

    await syncTechRoadsideOccupation(updated.id, updated.status, updated.assignedTechName);

    return { status: 200, body: { ...updated, whatsappWarning: whatsappWarning ?? null } };
  } catch (error: any) {
    const noConfig = error?.message?.includes("no configuradas") || error?.message?.includes("no configurada");
    return {
      status: noConfig ? 503 : 500,
      body: { error: error?.message || "Error al actualizar asistencia" },
    };
  }
}

app.post("/api/asistencias/:id/en-camino", exigirCredencial(authenticate), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ error: "ID de asistencia no valido" });
  }
  const { status, body } = await ponerAsistenciaEnCamino(id, req);
  return res.status(status).json(body);
});

app.get("/api/roadside-operator/techs", async (_req, res) => {
  try {
    const result = await db.query(`
      SELECT *
      FROM techs
      WHERE activo = true
        AND NULLIF(TRIM(COALESCE("roadsideOperatorCode", '')), '') IS NOT NULL
      ORDER BY id ASC
    `);

    res.json(result.rows.map(normalizeTechRow));
  } catch (error) {
    console.error("GET /api/roadside-operator/techs error:", error);
    res.status(500).json({ error: "Error obteniendo operarios asistencia" });
  }
});

app.post("/api/roadside-operator/login", async (req, res) => {
  try {
    const techName = String(req.body?.techName || "").trim();
    const code = String(req.body?.code || "").trim();
    const freno = await frenoLogin(req, res, "login-roadside", techName);
    if (!freno) return;

    const expectedCode = await getExpectedRoadsideOperatorCode(techName);

    if (!techName || !code || !expectedCode || !safeEquals(code, expectedCode)) {
      registrarFalloIntento(freno);
      return res.status(401).json({
        error: "Operario o codigo incorrecto",
      });
    }
    registrarExitoIntento(freno);

    const techResult = await db.query(
      `
        SELECT name, "tallerId"
        FROM techs
        WHERE name = $1
        LIMIT 1
      `,
      [techName]
    );

    if (techResult.rows.length === 0) {
      return res.status(404).json({
        error: "Operario no encontrado",
      });
    }

    // Multi-taller: resolver el taller del operario y su empresa (= licencia).
    // Si el técnico aún no tiene taller asignado, ambos van a null y la app
    // sigue funcionando (compatibilidad hacia atrás).
    let taller: { id: number; nombre: string } | null = null;
    let empresa: { id: number; nombre: string } | null = null;
    const tallerId = techResult.rows[0].tallerId;
    if (tallerId != null) {
      const tallerRes = await db.query(
        `
          SELECT
            t.id AS "tallerId",
            t.nombre AS "tallerNombre",
            l.id AS "empresaId",
            COALESCE(NULLIF(l."companyName", ''), l."customerName") AS "empresaNombre"
          FROM assist_talleres t
          LEFT JOIN licenses l ON l.id = t."licenseId"
          WHERE t.id = $1 AND t.activo = true
          LIMIT 1
        `,
        [tallerId]
      );
      if (tallerRes.rows.length > 0) {
        const r = tallerRes.rows[0];
        taller = { id: Number(r.tallerId), nombre: r.tallerNombre };
        if (r.empresaId != null) {
          empresa = { id: Number(r.empresaId), nombre: r.empresaNombre || "" };
        }
      }
    }

    // Sesión unificada (fase 1 SaaS): garantizar usuario de Supabase Auth
    // con email sintético y devolver la sesión para que la APK envíe
    // Authorization Bearer (requerido al pasar a AUTH_MODE=strict).
    let session: { access_token: string; refresh_token: string; expires_in: number } | null = null;
    try {
      const slug = techName
        .toLowerCase()
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      const email = `apk-${slug}@mobilink-assist.app`;

      const { data: lista } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
      // `listUsers` devuelve una unión: en la rama de error `users` es `[]`, y
      // de ahí TypeScript deduce `never` y no deja ni leer el email. Se dice
      // aquí lo único que se usa de cada usuario.
      const usuarios = (lista?.users ?? []) as Array<{ id: string; email?: string | null }>;
      const existente = usuarios.find((u) => u.email === email);
      if (existente) {
        await supabase.auth.admin.updateUserById(existente.id, { password: code });
      } else {
        const { error: createErr } = await supabase.auth.admin.createUser({
          email,
          password: code,
          email_confirm: true,
        });
        if (createErr) throw new Error(createErr.message);
      }

      const { data: signIn, error: signInErr } = await supabaseAnonAuth.auth.signInWithPassword({
        email,
        password: code,
      });
      if (signInErr || !signIn.session) throw new Error(signInErr?.message || "sin sesión");
      session = {
        access_token: signIn.session.access_token,
        refresh_token: signIn.session.refresh_token,
        expires_in: signIn.session.expires_in ?? 3600,
      };

      void registrarAuditoria({
        empresaId: process.env.DEFAULT_EMPRESA_ID || "00000000-0000-4000-a000-000000000001",
        accion: "auth.login-assist-apk",
        detalle: { techName },
        ip: req.ip,
      });
    } catch (e) {
      // La sesión unificada es opcional en dual: si falla, la APK sigue
      // funcionando con las cabeceras de operario.
      console.error("roadside-operator/login sesión unificada:", e);
    }

    res.json({
      ok: true,
      techName,
      empresa,
      taller,
      session,
    });
  } catch (error) {
    console.error("POST /api/roadside-operator/login error:", error);
    res.status(500).json({ error: "Error iniciando sesion operario" });
  }
});

app.post(
  "/api/roadside-operator/register-token",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const operator = (req as any).roadsideOperator as { techName: string };
      const fcmToken = String(req.body?.fcmToken || "").trim();

      if (!fcmToken) {
        return res.status(400).json({ error: "Token requerido" });
      }

      await db.query(
        `UPDATE techs SET "fcmToken" = $1 WHERE name = $2`,
        [fcmToken, operator.techName]
      );

      res.json({ ok: true });
    } catch (error) {
      console.error("POST /api/roadside-operator/register-token error:", error);
      res.status(500).json({ error: "Error registrando token" });
    }
  }
);

app.post(
  "/api/roadside-operator/assistances/:id/location",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const operator = (req as any).roadsideOperator as { techName: string };
      const id = Number(req.params.id);
      const lat = normalizeNullableNumber(req.body?.lat);
      const lng = normalizeNullableNumber(req.body?.lng);

      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "ID de asistencia no valido" });
      }

      if (lat == null || lng == null) {
        return res.status(400).json({ error: "Coordenadas no validas" });
      }

      const check = await db.query(
        `SELECT id, status FROM roadside_assistances WHERE id = $1 AND "assignedTechName" = $2 LIMIT 1`,
        [id, operator.techName]
      );

      if (check.rows.length === 0) {
        return res.status(403).json({ error: "Asistencia no encontrada o no asignada a ti" });
      }

      const ahora = Date.now();

      await db.query(
        `
          UPDATE roadside_assistances
          SET "operatorLat" = $2, "operatorLng" = $3, "operatorLocationAtMs" = $4,
              "tabletLat" = $2, "tabletLng" = $3, "tabletLocationAtMs" = $4
          WHERE id = $1
        `,
        [id, lat, lng, ahora]
      );
      // Y la del operario en el Mapa flota: dentro de una asistencia la tablet
      // manda solo a esta ruta, no a la general.
      await guardarPosicionTablet(operator.techName, {
        lat, lng, atMs: ahora,
        accuracyM: normalizeNullableNumber(req.body?.accuracyM ?? req.body?.accuracy),
        speedKmh: normalizeNullableNumber(req.body?.speedKmh ?? req.body?.speed),
      });

      /*
       * Y la posición se GUARDA como rastro, no solo se pisa la última.
       *
       * Antes solo dejaban rastro las migas de pan que llegaban por lote al
       * recuperar cobertura: un técnico con cobertura todo el rato no dejaba
       * ninguna, así que de la mayoría de asistencias no quedaba por dónde
       * había ido, y sin eso no se pueden calcular los kilómetros del
       * servicio.
       *
       * No se guarda si el punto es prácticamente el mismo que el anterior y
       * reciente: la app manda cada treinta segundos y una furgoneta parada
       * llenaría la tabla de filas que no dicen nada.
       */
      const previo = await db.query(
        `SELECT lat, lng, "ts" FROM roadside_operator_track
          WHERE "assistanceId" = $1 ORDER BY "ts" DESC LIMIT 1`,
        [id]
      );
      const p = previo.rows[0];
      const repetido = p != null
        && ahora - Number(p.ts) < 120_000
        && haversineDistanceM(Number(p.lat), Number(p.lng), lat, lng) < 25;

      if (!repetido) {
        const numeroONulo = (v: unknown) => {
          const n = Number(v);
          return Number.isFinite(n) ? n : null;
        };
        await db.query(
          `INSERT INTO roadside_operator_track
             ("assistanceId", lat, lng, "ts", "accuracyM", "speedKmh", status)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [id, lat, lng, ahora,
           numeroONulo(req.body?.accuracyM ?? req.body?.accuracy),
           numeroONulo(req.body?.speedKmh ?? req.body?.speed),
           String(check.rows[0].status ?? "") || null]
        );
      }

      // Geofencing automático: si el operario está dentro del radio del taller, pasar a llegada_taller
      const cfg = await getWorkshopConfig();
      const tallerLat = parseFloat(cfg.taller_lat);
      const tallerLng = parseFloat(cfg.taller_lng);
      const radioM = parseFloat(cfg.taller_radio_m) || 300;

      const distM = (isFinite(tallerLat) && isFinite(tallerLng))
        ? haversineDistanceM(lat, lng, tallerLat, tallerLng)
        : Infinity;

      if (distM <= radioM) {
        const upd = await db.query(
          `
            UPDATE roadside_assistances
            SET status = 'llegada_taller', "arrivedAtWorkshopMs" = $2
            WHERE id = $1
              AND status = 'en_camino_base'
              AND "arrivedAtWorkshopMs" IS NULL
            RETURNING "assignedTechName"
          `,
          [id, Date.now()]
        );
        // Liberar al técnico al cerrar la asistencia
        if (upd.rows[0]?.assignedTechName) {
          await freeTechFromRoadside(upd.rows[0].assignedTechName, id);
        }
      }

      res.json({ ok: true, distToWorkshopM: Math.round(distM) });
    } catch (error) {
      console.error("POST /api/roadside-operator/assistances/:id/location error:", error);
      res.status(500).json({ error: "Error guardando ubicacion" });
    }
  }
);

/*
 * La posición de la tablet fuera de una asistencia, para el Mapa flota. La
 * manda la APK mientras el operario tiene la sesión abierta; al cerrar sesión
 * la borra (DELETE) y deja de salir en el mapa. Ver tablets/posicionTablet.ts.
 */
app.post("/api/roadside-operator/location", requireRoadsideOperator, async (req, res) => {
  try {
    const operator = (req as any).roadsideOperator as { techName: string };
    const lat = normalizeNullableNumber(req.body?.lat);
    const lng = normalizeNullableNumber(req.body?.lng);
    if (lat == null || lng == null) {
      return res.status(400).json({ error: "Coordenadas no validas" });
    }
    await guardarPosicionTablet(operator.techName, {
      lat, lng, atMs: Date.now(),
      accuracyM: normalizeNullableNumber(req.body?.accuracyM ?? req.body?.accuracy),
      speedKmh: normalizeNullableNumber(req.body?.speedKmh ?? req.body?.speed),
    });
    /*
     * Si la oficina ha puesto en camino una asistencia de este operario, se le
     * dice a la tablet: no refresca su lista sola, y sin esto seguiría
     * mandando aquí en vez de a la asistencia (sin rastro ni kilómetros).
     */
    const enCamino = await db.query(
      `SELECT id FROM roadside_assistances
        WHERE "assignedTechName" = $1 AND status IN ('en_camino', 'en_camino_base')
        ORDER BY "updatedAtMs" DESC NULLS LAST LIMIT 1`,
      [operator.techName]
    );
    res.json({
      ok: true,
      asistenciaEnCamino: enCamino.rows[0] ? Number(enCamino.rows[0].id) : null,
    });
  } catch (error) {
    console.error("POST /api/roadside-operator/location error:", error);
    res.status(500).json({ error: "Error guardando ubicacion" });
  }
});

app.delete("/api/roadside-operator/location", requireRoadsideOperator, async (req, res) => {
  try {
    const operator = (req as any).roadsideOperator as { techName: string };
    await borrarPosicionTablet(operator.techName);
    res.json({ ok: true });
  } catch (error) {
    console.error("DELETE /api/roadside-operator/location error:", error);
    res.status(500).json({ error: "Error borrando ubicacion" });
  }
});

app.get("/api/tablets/posiciones", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    // Igual que las furgonetas: las de otro taller se ven, marcadas como ajenas.
    const panelUser = await getAssistPanelUser(req);
    const miTallerId = panelUser && !panelUser.esAdmin ? panelUser.tallerId : null;
    res.json(await listarTabletsEnMapa(miTallerId ?? null));
  } catch (error) {
    console.error("GET /api/tablets/posiciones error:", error);
    res.status(500).json({ error: "Error listando tablets" });
  }
});

// Lote de posiciones capturadas offline (migas de pan). Se envían al recuperar señal.
app.post(
  "/api/roadside-operator/assistances/:id/locations-batch",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const operator = (req as any).roadsideOperator as { techName: string };
      const id = Number(req.params.id);
      const points = Array.isArray(req.body?.points) ? req.body.points : [];
      if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });

      const check = await db.query(
        `SELECT id, status FROM roadside_assistances WHERE id = $1 AND "assignedTechName" = $2 LIMIT 1`,
        [id, operator.techName]
      );
      if (check.rows.length === 0) {
        return res.status(403).json({ error: "Asistencia no encontrada o no asignada a ti" });
      }

      /*
       * Guardar todas las migas de pan (rastro), ordenadas por hora.
       *
       * La precisión y la velocidad vienen de la app cuando las manda; las
       * versiones anteriores no las mandan y se quedan nulas, que es justo lo
       * que el cálculo de kilómetros espera para no filtrar a ciegas.
       *
       * El ESTADO lo pone el servidor con el que tiene la asistencia en este
       * momento. Es lo que permite separar la ida de la vuelta sin depender de
       * que la app lo cuente, y empieza a funcionar sin actualizar ningún
       * móvil.
       */
      const estadoAhora = String(check.rows[0].status ?? "") || null;
      const numeroONulo = (v: unknown) => {
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      };
      const valid = points
        .map((p: any) => ({
          lat: Number(p.lat), lng: Number(p.lng), ts: Number(p.ts) || Date.now(),
          accuracyM: numeroONulo(p.accuracyM ?? p.accuracy),
          speedKmh: numeroONulo(p.speedKmh ?? p.speed),
        }))
        .filter((p: any) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
        .sort((a: any, b: any) => a.ts - b.ts);

      for (const p of valid) {
        await db.query(
          `INSERT INTO roadside_operator_track
             ("assistanceId", lat, lng, "ts", "accuracyM", "speedKmh", status)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [id, p.lat, p.lng, p.ts, p.accuracyM, p.speedKmh, estadoAhora]
        );
      }

      // Aplicar la ÚLTIMA posición como ubicación actual + geovalla de taller
      if (valid.length > 0) {
        const last = valid[valid.length - 1];
        await db.query(
          `UPDATE roadside_assistances
              SET "operatorLat" = $2, "operatorLng" = $3, "operatorLocationAtMs" = $4,
                  "tabletLat" = $2, "tabletLng" = $3, "tabletLocationAtMs" = $4
            WHERE id = $1 AND COALESCE("tabletLocationAtMs", 0) <= $4`,
          [id, last.lat, last.lng, last.ts]
        );
        await guardarPosicionTablet(operator.techName, {
          lat: last.lat, lng: last.lng, atMs: last.ts,
          accuracyM: last.accuracyM, speedKmh: last.speedKmh,
        });
        const cfg = await getWorkshopConfig();
        const tLat = parseFloat(cfg.taller_lat), tLng = parseFloat(cfg.taller_lng);
        const radioM = parseFloat(cfg.taller_radio_m) || 300;
        if (isFinite(tLat) && isFinite(tLng) && haversineDistanceM(last.lat, last.lng, tLat, tLng) <= radioM) {
          const upd = await db.query(
            `UPDATE roadside_assistances SET status = 'llegada_taller', "arrivedAtWorkshopMs" = $2
             WHERE id = $1 AND status = 'en_camino_base' AND "arrivedAtWorkshopMs" IS NULL
             RETURNING "assignedTechName"`,
            [id, Date.now()]
          );
          if (upd.rows[0]?.assignedTechName) await freeTechFromRoadside(upd.rows[0].assignedTechName, id);
        }
      }

      res.json({ ok: true, stored: valid.length });
    } catch (error) {
      console.error("POST locations-batch error:", error);
      res.status(500).json({ error: "Error guardando rastro" });
    }
  }
);

app.post(
  "/api/roadside-operator/assistances/:id/en-camino",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const operator = (req as any).roadsideOperator as { techName: string };
      const id = Number(req.params.id);

      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "ID de asistencia no valido" });
      }

      // Verificar que la asistencia pertenece al operario
      const check = await db.query(
        `SELECT * FROM roadside_assistances WHERE id = $1 AND "assignedTechName" = $2 LIMIT 1`,
        [id, operator.techName]
      );

      if (check.rows.length === 0) {
        return res.status(403).json({ error: "Asistencia no encontrada o no asignada a ti" });
      }

      // Reenvío offline ya procesado → devolver estado actual sin reaplicar
      if (req.body?.clientActionId && (await isDuplicateAction(req.body.clientActionId))) {
        return res.json(normalizeRoadsideAssistanceRow(check.rows[0]));
      }

      if (check.rows[0].status !== "asignada") {
        return res.status(400).json({ error: "La asistencia no está en estado asignada" });
      }

      /*
       * La misma lógica que la ruta de oficina (Webfleet + ETA + WhatsApp),
       * llamada como función.
       *
       * Antes era un `fetch` a uno mismo por localhost, y esa petición interna
       * no llevaba ninguna cabecera. Mientras la ruta de dentro no pidió
       * credencial dio igual; en cuanto pasó a pedirla, el operario recibía el
       * 401 tal cual —«No autorizado»— porque este handler devuelve el cuerpo
       * de la llamada interna sin mirarlo.
       */
      const { status, body } = await ponerAsistenciaEnCamino(id, req);
      return res.status(status).json(body);
    } catch (error) {
      console.error("POST /api/roadside-operator/assistances/:id/en-camino error:", error);
      res.status(500).json({ error: "Error al salir en camino" });
    }
  }
);

app.get(
  "/api/roadside-operator/assistances",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const operator = (req as any).roadsideOperator as { techName: string };
      const includeClosed = String(req.query.includeClosed || "") === "true";

      const result = await db.query(
        `
          SELECT *
          FROM roadside_assistances
          WHERE "assignedTechName" = $1
          ${
            includeClosed
              ? ""
              : `AND status NOT IN ('llegada_taller', 'cancelada', 'redirigida')`
          }
          ORDER BY "createdAtMs" DESC
          LIMIT 100
        `,
        [operator.techName]
      );

      const rows = result.rows.map(normalizeRoadsideAssistanceRow) as any[];

      /*
       * Marcar las que están en espera, aquí y no en la APK.
       *
       * La regla necesita ver TAMBIÉN las cerradas de este operario para saber
       * que una que espera detrás de una cerrada ya no espera, y este listado
       * las esconde por defecto. Hacerlo en el móvil obligaría a mandárselas
       * todas y a que cada versión de la APK calculara lo mismo; así la APK solo
       * lee un sí o un no.
       */
      const paraCola = await asistenciasDelOperarioParaCola(operator.techName);
      for (const r of rows) {
        r.enEspera = enEspera(
          {
            id: r.id,
            assignedTechName: r.assignedTechName ?? null,
            status: r.status,
            esperaTrasId: r.esperaTrasId ?? null,
          },
          paraCola
        );
      }

      // Adjuntar fotos (archivos subidos + imágenes recibidas por WhatsApp) a cada asistencia
      const ids = rows.map((r) => r.id);
      if (ids.length > 0) {
        const photos = await db.query(
          `SELECT "assistanceId" AS jid, url, "createdAtMs" AS ts
             FROM roadside_assistance_files
             WHERE "assistanceId" = ANY($1) AND kind <> 'firma' AND url IS NOT NULL
           UNION ALL
           SELECT job_id AS jid, COALESCE(media_stored_url, media_url) AS url, received_at AS ts
             FROM whatsapp_capture_messages
             WHERE job_id = ANY($1) AND message_type = 'image'
               AND (media_stored_url IS NOT NULL OR media_url IS NOT NULL)
           ORDER BY ts ASC`,
          [ids]
        );
        /*
         * Firmadas aquí, no en la APK: así las fotos vuelven en los móviles
         * que ya están instalados, sin publicar una APK nueva.
         */
        const firmadas = await firmarUrls(photos.rows.map((p: any) => p.url));
        const byJob = new Map<number, string[]>();
        for (const p of photos.rows) {
          const arr = byJob.get(Number(p.jid)) ?? [];
          const url = p.url ? (firmadas[p.url] ?? p.url) : null;
          if (url && !arr.includes(url)) arr.push(url);
          byJob.set(Number(p.jid), arr);
        }
        for (const r of rows) r.photoUrls = byJob.get(r.id) ?? [];
      }

      res.json(rows);
    } catch (error) {
      console.error("GET /api/roadside-operator/assistances error:", error);
      res.status(500).json({ error: "Error obteniendo asistencias operario" });
    }
  }
);

app.patch(
  "/api/roadside-operator/assistances/:id/plate",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      const plate = String(req.body?.plate || "").trim().toUpperCase();
      if (!plate) return res.status(400).json({ error: "Matrícula requerida" });
      const result = await db.query(
        `UPDATE roadside_assistances SET plate = $2 WHERE id = $1 RETURNING *`,
        [id, plate]
      );
      if (result.rows.length === 0) return res.status(404).json({ error: "Asistencia no encontrada" });
      res.json(normalizeRoadsideAssistanceRow(result.rows[0]));
    } catch (error) {
      console.error("PATCH /api/roadside-operator/assistances/:id/plate error:", error);
      res.status(500).json({ error: "Error actualizando matrícula" });
    }
  }
);

app.post(
  "/api/roadside-operator/assistances/:id/report-plate-mismatch",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      const operator = (req as any).roadsideOperator as { techName: string };
      const { detected, current } = req.body as { detected?: string; current?: string };
      await db.query(
        `INSERT INTO roadside_assistance_events ("assistanceId", status, "createdBy", note, "createdAtMs")
         VALUES ($1, 'incidencia_matricula', $2, $3, $4)`,
        [id, operator.techName, `Matrícula no coincide: IA detectó "${detected ?? '?'}", asistencia tiene "${current ?? '?'}"`, Date.now()]
      );
      res.json({ ok: true });
    } catch (error) {
      console.error("POST /api/roadside-operator/assistances/:id/report-plate-mismatch error:", error);
      res.status(500).json({ error: "Error reportando incidencia" });
    }
  }
);

app.post(
  "/api/roadside-operator/assistances/:id/send-eta",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      const { etaMinutos, distanciaKm } = req.body as { etaMinutos?: number; distanciaKm?: string };

      const result = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1 LIMIT 1`, [id]);
      if (result.rows.length === 0) return res.status(404).json({ error: "Asistencia no encontrada" });

      const a = normalizeRoadsideAssistanceRow(result.rows[0]);
      const customerPhone = a.customerPhone;
      if (!customerPhone) return res.status(400).json({ error: "Sin teléfono de cliente" });

      const waResult = await sendRoadsideStatusWhatsApp(a, "en_camino", {
        etaMinutos: etaMinutos ?? null,
        etaKm: distanciaKm ?? null,
      });

      res.json({ ok: true, whatsapp: waResult });
    } catch (error: any) {
      console.error("POST /api/roadside-operator/assistances/:id/send-eta error:", error);
      res.status(500).json({ error: error?.message || "Error enviando ETA" });
    }
  }
);

app.get(
  "/api/roadside-operator/history",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const operator = (req as any).roadsideOperator as { techName: string };
      const result = await db.query(
        `SELECT * FROM roadside_assistances
         WHERE "assignedTechName" = $1
           AND status IN ('llegada_taller', 'cancelada')
         ORDER BY "createdAtMs" DESC
         LIMIT 100`,
        [operator.techName]
      );
      res.json(result.rows.map(normalizeRoadsideAssistanceRow));
    } catch (error) {
      console.error("GET /api/roadside-operator/history error:", error);
      res.status(500).json({ error: "Error obteniendo historial" });
    }
  }
);

app.get(
  "/api/roadside-operator/assistances/:id/whatsapp-capture",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const operator = (req as any).roadsideOperator as { techName: string };
      const id = Number(req.params.id);

      // Verify the assistance is assigned to this operator
      const check = await db.query(
        `SELECT id FROM roadside_assistances WHERE id = $1 AND "assignedTechName" = $2 LIMIT 1`,
        [id, operator.techName]
      );
      if (check.rows.length === 0) {
        return res.status(403).json({ error: "Asistencia no encontrada o no asignada a ti" });
      }

      // Get the most recent closed session with AI suggestions
      const sessionResult = await db.query(
        `SELECT * FROM whatsapp_capture_sessions WHERE job_id = $1 ORDER BY started_at DESC LIMIT 1`,
        [id]
      );
      if (!sessionResult.rows.length) return res.json(null);

      const session = sessionResult.rows[0];
      session.started_at = session.started_at ? Number(session.started_at) : null;
      session.ended_at = session.ended_at ? Number(session.ended_at) : null;
      if (session.ai_suggestions) {
        try { session.ai_suggestions = JSON.parse(session.ai_suggestions); } catch {}
      }

      // Get image and video messages from this session
      const msgResult = await db.query(
        `SELECT media_stored_url, media_url, message_type FROM whatsapp_capture_messages
         WHERE session_id = $1 AND message_type IN ('image','video') AND (media_stored_url IS NOT NULL OR media_url IS NOT NULL)
         ORDER BY received_at ASC`,
        [session.id]
      );
      const imageUrls: string[] = [];
      const videoUrls: string[] = [];
      const firmadasCaptura = await firmarUrls(
        msgResult.rows.map((m: any) => m.media_stored_url || m.media_url)
      );
      for (const m of msgResult.rows) {
        const guardada = (m.media_stored_url || m.media_url) as string;
        const url = firmadasCaptura[guardada] ?? guardada;
        if (m.message_type === "video") videoUrls.push(url);
        else imageUrls.push(url);
      }

      return res.json({
        resumen: session.ai_suggestions?.resumen ?? null,
        contactoNombre: session.ai_suggestions?.contactoNombre ?? null,
        contactoTelefono: session.ai_suggestions?.contactoTelefono ?? null,
        imageUrls,
        videoUrls,
        status: session.status,
      });
    } catch (error) {
      console.error("GET /api/roadside-operator/assistances/:id/whatsapp-capture error:", error);
      res.status(500).json({ error: "Error obteniendo captura WhatsApp" });
    }
  }
);

/* ── COBROS (operario) ──────────────────────────────────────────────────── */

// GET cobros asignados al operario (por operario_name o por asistencia asignada)
app.get(
  "/api/roadside-operator/cobros",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const operator = (req as any).roadsideOperator as { techName: string };
      const result = await db.query(
        `SELECT c.*, COALESCE(NULLIF(ra.plate, ''), ra."plateRemolque") AS plate, ra.address
         FROM cobros c
         LEFT JOIN roadside_assistances ra ON ra.id = c.asistencia_id
         WHERE c.operario_name = $1
            OR (c.asistencia_id IS NOT NULL AND ra."assignedTechName" = $1)
         ORDER BY c.created_at_ms DESC
         LIMIT 100`,
        [operator.techName]
      );
      return res.json(result.rows.map(normalizeCobro));
    } catch (error) {
      console.error("GET /api/roadside-operator/cobros error:", error);
      return res.status(500).json({ error: "Error obteniendo cobros" });
    }
  }
);

// GET cobro asociado a una asistencia concreta
app.get(
  "/api/roadside-operator/assistances/:id/cobro",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const operator = (req as any).roadsideOperator as { techName: string };
      const id = Number(req.params.id);

      const check = await db.query(
        `SELECT id FROM roadside_assistances WHERE id = $1 AND "assignedTechName" = $2 LIMIT 1`,
        [id, operator.techName]
      );
      if (check.rows.length === 0) return res.json(null);

      const result = await db.query(
        `SELECT c.*, COALESCE(NULLIF(ra.plate, ''), ra."plateRemolque") AS plate, ra.address
         FROM cobros c
         LEFT JOIN roadside_assistances ra ON ra.id = c.asistencia_id
         WHERE c.asistencia_id = $1
           AND c.estado != 'anulado'
         ORDER BY c.created_at_ms DESC
         LIMIT 1`,
        [id]
      );
      if (result.rows.length === 0) return res.json(null);
      return res.json(normalizeCobro(result.rows[0]));
    } catch (error) {
      console.error("GET /api/roadside-operator/assistances/:id/cobro error:", error);
      return res.status(500).json({ error: "Error obteniendo cobro" });
    }
  }
);

// POST marcar cobro como cobrado
app.post(
  "/api/roadside-operator/cobros/:id/marcar-cobrado",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const operator = (req as any).roadsideOperator as { techName: string };
      const id = Number(req.params.id);
      const { metodoPago, importeCobrado, observaciones } = req.body ?? {};

      const METODOS_VALIDOS = ["efectivo", "tarjeta", "transferencia", "bizum", "pendiente_facturar"];
      if (!metodoPago || !METODOS_VALIDOS.includes(metodoPago)) {
        return res.status(400).json({ error: "Método de pago no válido" });
      }
      const importe = parseFloat(importeCobrado);
      if (!importe || importe <= 0) {
        return res.status(400).json({ error: "Importe debe ser mayor que 0" });
      }

      // Verificar que el cobro pertenece al operario
      const check = await db.query(
        `SELECT c.id, c.estado
         FROM cobros c
         LEFT JOIN roadside_assistances ra ON ra.id = c.asistencia_id
         WHERE c.id = $1
           AND (c.operario_name = $2 OR ra."assignedTechName" = $2)
         LIMIT 1`,
        [id, operator.techName]
      );
      if (check.rows.length === 0) {
        return res.status(404).json({ error: "Cobro no encontrado" });
      }
      if (check.rows[0].estado === "cobrado") {
        return res.status(409).json({ error: "Este cobro ya está marcado como cobrado" });
      }

      const now = Date.now();
      const updated = await db.query(
        `UPDATE cobros
         SET estado = 'cobrado',
             metodo_pago = $2,
             importe_cobrado = $3,
             observaciones = CASE WHEN $4::text IS NOT NULL THEN $4::text ELSE observaciones END,
             fecha_cobro = $5,
             updated_at_ms = $6
         WHERE id = $1
         RETURNING *`,
        [id, metodoPago, importe, observaciones ?? null, now, now]
      );
      return res.json(normalizeCobro(updated.rows[0]));
    } catch (error) {
      console.error("POST /api/roadside-operator/cobros/:id/marcar-cobrado error:", error);
      return res.status(500).json({ error: "Error marcando cobro" });
    }
  }
);

/* ── PAGOS STRIPE (operario) ────────────────────────────────────────────── */

// POST crear enlace de pago Stripe desde la APK
app.post(
  "/api/roadside-operator/payments/create",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const { jobId, customerName, customerPhone, amountEuros, description } = req.body ?? {};
      const reference = String(jobId || "").trim();
      const amountCents = Math.round(Number(amountEuros || 0) * 100);
      const desc = String(description || "").trim();

      if (!reference) return res.status(400).json({ success: false, message: "Referencia obligatoria" });
      if (!amountCents || amountCents < 100) return res.status(400).json({ success: false, message: "Importe mínimo 1 €" });

      const stripe = stripeOCortar(res);
      if (!stripe) return;
      const session = await stripe.checkout.sessions.create({
        line_items: [{
          price_data: {
            currency: "eur",
            product_data: {
              name: desc ? `${desc} (ref. ${reference})` : `Paga y señal ${reference}`,
              ...(desc ? { description: desc } : {}),
            },
            unit_amount: amountCents,
          },
          quantity: 1,
        }],
        mode: "payment",
        success_url: `${process.env.PUBLIC_APP_URL}/payment-success`,
        cancel_url: `${process.env.PUBLIC_APP_URL}/payment-cancelled`,
        metadata: { reference, jobId: reference, customerName: String(customerName || ""), customerPhone: String(customerPhone || "") },
      });

      await db.query(
        `INSERT INTO payments (reference, customer_name, customer_phone, amount_cents, status, stripe_session_id, payment_url, created_at_ms, description)
         VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, $8)`,
        [reference, String(customerName || ""), String(customerPhone || ""), amountCents, session.id, session.url, Date.now(), desc]
      );

      return res.json({ success: true, url: session.url, sessionId: session.id, reference });
    } catch (error: any) {
      console.error("POST /api/roadside-operator/payments/create error:", error);
      return res.status(500).json({ success: false, message: error.message });
    }
  }
);

// GET historial de pagos Stripe (últimos 50)
app.get(
  "/api/roadside-operator/payments/history",
  requireRoadsideOperator,
  async (_req, res) => {
    try {
      const result = await db.query(
        `SELECT id, reference, customer_name, customer_phone, amount_cents, status, payment_url, paid_at_ms, created_at_ms, description
         FROM payments ORDER BY created_at_ms DESC LIMIT 50`
      );
      return res.json(result.rows.map((r: any) => ({
        ...r,
        amount_cents: Number(r.amount_cents),
        paid_at_ms: r.paid_at_ms != null ? Number(r.paid_at_ms) : null,
        created_at_ms: Number(r.created_at_ms),
      })));
    } catch (error) {
      console.error("GET /api/roadside-operator/payments/history error:", error);
      return res.status(500).json({ error: "Error obteniendo historial" });
    }
  }
);

// DELETE cancelar pago pendiente desde APK
app.delete(
  "/api/roadside-operator/payments/:id",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) return res.status(400).json({ success: false, message: "ID inválido" });
      const existing = await db.query(`SELECT id, status FROM payments WHERE id = $1`, [id]);
      if (existing.rows.length === 0) return res.status(404).json({ success: false, message: "Cobro no encontrado" });
      if (existing.rows[0].status === "paid") return res.status(400).json({ success: false, message: "No se puede cancelar un cobro pagado" });
      await db.query(`DELETE FROM payments WHERE id = $1`, [id]);
      return res.json({ success: true });
    } catch (error: any) {
      console.error("DELETE /api/roadside-operator/payments/:id error:", error);
      return res.status(500).json({ success: false, message: error.message });
    }
  }
);

/* ── COBROS (admin) ─────────────────────────────────────────────────────── */

// POST crear cobro desde el panel admin (para asignar al operario de una asistencia)
app.post("/api/cobros", requireAdminRole, async (req, res) => {
  try {
    const { asistencia_id, operario_name, cliente_nombre, telefono, concepto, importe_total, observaciones } = req.body ?? {};
    if (!concepto) return res.status(400).json({ error: "Concepto obligatorio" });
    const importe = parseFloat(importe_total);
    if (!importe || importe <= 0) return res.status(400).json({ error: "Importe debe ser mayor que 0" });

    const now = Date.now();
    const result = await db.query(
      `INSERT INTO cobros
         (asistencia_id, operario_name, cliente_nombre, telefono, concepto, importe_total, estado, observaciones, created_at_ms, updated_at_ms)
       VALUES ($1, $2, $3, $4, $5, $6, 'pendiente', $7, $8, $8)
       RETURNING *`,
      [asistencia_id ?? null, operario_name ?? "", cliente_nombre ?? "", telefono ?? "", concepto, importe, observaciones ?? "", now]
    );
    return res.json(normalizeCobro(result.rows[0]));
  } catch (error) {
    console.error("POST /api/cobros error:", error);
    return res.status(500).json({ error: "Error creando cobro" });
  }
});

// GET listar todos los cobros (admin)
app.get("/api/cobros", requireAdminRole, async (_req, res) => {
  try {
    const result = await db.query(
      `SELECT c.*, COALESCE(NULLIF(ra.plate, ''), ra."plateRemolque") AS plate, ra.address
       FROM cobros c
       LEFT JOIN roadside_assistances ra ON ra.id = c.asistencia_id
       ORDER BY c.created_at_ms DESC
       LIMIT 200`
    );
    return res.json(result.rows.map(normalizeCobro));
  } catch (error) {
    console.error("GET /api/cobros error:", error);
    return res.status(500).json({ error: "Error obteniendo cobros" });
  }
});

// Idempotencia: evita aplicar dos veces la misma acción reenviada desde la APK
// (modo offline). Devuelve true si ya se procesó.
async function isDuplicateAction(actionId: unknown): Promise<boolean> {
  const aid = String(actionId ?? "").trim();
  if (!aid) return false;
  try {
    const r = await db.query(
      `INSERT INTO processed_actions(action_id, "createdAtMs") VALUES($1,$2)
       ON CONFLICT (action_id) DO NOTHING RETURNING action_id`,
      [aid, Date.now()]
    );
    return r.rows.length === 0;
  } catch {
    return false;
  }
}

app.post(
  "/api/roadside-operator/assistances/:id/status",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const operator = (req as any).roadsideOperator as { techName: string };
      const id = Number(req.params.id);
      const now = Date.now();
      const status = normalizeRoadsideAssistanceStatus(req.body?.status);
      const allowedStatuses = new Set([
        "en_camino",
        "en_punto",
        "inicio_reparacion",
        "finalizada",
        "en_camino_base",
        "llegada_taller",
      ]);

      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "ID de asistencia no valido" });
      }

      if (!allowedStatuses.has(status)) {
        return res.status(400).json({
          error: "Estado no permitido para operario",
        });
      }

      const currentResult = await db.query(
        `
          SELECT id, "assignedTechName"
          FROM roadside_assistances
          WHERE id = $1
          LIMIT 1
        `,
        [id]
      );

      if (currentResult.rows.length === 0) {
        return res.status(404).json({ error: "Asistencia no encontrada" });
      }

      // Acción ya procesada (reenvío offline) → devolver estado actual sin reaplicar
      if (req.body?.clientActionId && (await isDuplicateAction(req.body.clientActionId))) {
        const cur = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1`, [id]);
        return res.json(normalizeRoadsideAssistanceRow(cur.rows[0]));
      }

      if (currentResult.rows[0].assignedTechName !== operator.techName) {
        // Se dice a quién está asignada: en campo, un "no está asignada" a
        // secas deja al técnico sin saber si es cosa suya, de la tablet o de
        // que en oficina se la han pasado a otro.
        const asignadaA = String(currentResult.rows[0].assignedTechName || "").trim();
        return res.status(403).json({
          error: asignadaA
            ? `Esta asistencia esta asignada a ${asignadaA}, no a ${operator.techName}`
            : `Esta asistencia no tiene operario asignado (entraste como ${operator.techName})`,
        });
      }

      const timestampField = getRoadsideStatusTimestampField(status);

      /*
       * Kilómetros DEL SERVICIO, si el técnico los manda (normalmente al
       * finalizar). Por encima de 2.000 se RECHAZA en vez de descartarse en
       * silencio: el técnico está delante y puede corregirlo; el cierre
       * económico tiene además su propia guarda. El tiempo no se manda
       * nunca: va de la creación a la llegada al taller, y esos instantes
       * ya los pone el sistema.
       */
      let serviceKm: number | null = null;
      if (req.body?.serviceKm != null && req.body.serviceKm !== "") {
        const km = Math.round(Number(req.body.serviceKm));
        if (!Number.isFinite(km) || km < 0 || km > 2000) {
          return res.status(400).json({
            error: "Kilómetros del servicio no válidos (0-2000). Son los del servicio, no el cuentakilómetros.",
          });
        }
        serviceKm = km;
      }

      const result = await db.query(
        `
          UPDATE roadside_assistances
          SET
            status = $2,
            "updatedAtMs" = $3
            ${serviceKm != null ? `, "serviceKm" = $4` : ""}
            ${
              timestampField
                ? `, "${timestampField}" = COALESCE("${timestampField}", $3)`
                : ""
            }
          WHERE id = $1
          RETURNING *
        `,
        serviceKm != null ? [id, status, now, serviceKm] : [id, status, now]
      );

      await db.query(
        `
          INSERT INTO roadside_assistance_events (
            "assistanceId",
            status,
            note,
            "createdBy",
            "createdAtMs"
          )
          VALUES ($1, $2, $3, $4, $5)
        `,
        [
          id,
          status,
          req.body?.note ? String(req.body.note).trim() : null,
          operator.techName,
          now,
        ]
      );

      let updated = normalizeRoadsideAssistanceRow(result.rows[0]);

      /*
       * El post-proceso del cambio de estado vive en `cierre/finalizacion.ts`,
       * compartido con la ruta de oficina. Estaba duplicado en las dos y ya
       * habían dejado de hacer lo mismo.
       */
      const cambiada = await prepararRespuestaTrasCambio({
        assistanceId: Number(id), estado: status, origen: "operario",
        actorNombre: operator.techName, ahoraMs: now,
      });
      if (cambiada) updated = normalizeRoadsideAssistanceRow(cambiada);

      await syncTechRoadsideOccupation(updated.id, updated.status, updated.assignedTechName);
      res.json(updated);

      // Después de contestar, igual que en la ruta de oficina: el técnico no
      // espera a TyreControl, al correo ni al diario.
      engancharPosteriores({
        assistanceId: Number(id), estado: status, origen: "operario",
        actorNombre: operator.techName, tecnico: updated.assignedTechName || null,
        ahoraMs: now,
      });

      if (status === "finalizada" && updated.customerPhone && !updated.whatsappFinalizadaSentAtMs && updated.reportToken) {
        const reportUrl = `${getPublicAppBaseUrl(req)}/informe/${updated.reportToken}`;
        const waResult = await sendRoadsideStatusWhatsApp(updated, "finalizada", { reportUrl });
        if (waResult?.status === "sent") {
          await db.query(
            `UPDATE roadside_assistances SET "whatsappFinalizadaSentAtMs" = $2 WHERE id = $1`,
            [id, now]
          );
        }
      }
    } catch (error) {
      console.error("POST /api/roadside-operator/assistances/:id/status error:", error);
      res.status(500).json({ error: "Error cambiando estado operario" });
    }
  }
);

app.post(
  "/api/roadside-operator/assistances/:id/conductor",
  requireRoadsideOperator,
  async (req, res) => {
    try {
      const operator = (req as any).roadsideOperator as { techName: string };
      const id = Number(req.params.id);
      const nombre = String(req.body?.conductorNombre || "").trim();
      const dni = String(req.body?.conductorDni || "").trim();
      const observaciones = req.body?.observacionesReparacion != null
        ? String(req.body.observacionesReparacion).trim()
        : null;

      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "ID no válido" });
      }
      if (!nombre || !dni) {
        return res.status(400).json({ error: "Nombre y DNI obligatorios" });
      }

      const check = await db.query(
        `SELECT id FROM roadside_assistances WHERE id = $1 AND "assignedTechName" = $2 LIMIT 1`,
        [id, operator.techName]
      );
      if (check.rows.length === 0) {
        return res.status(403).json({ error: "Asistencia no encontrada o no asignada a ti" });
      }

      // Reenvío offline ya procesado → devolver actual sin reaplicar
      if (req.body?.clientActionId && (await isDuplicateAction(req.body.clientActionId))) {
        const cur = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1`, [id]);
        return res.json(normalizeRoadsideAssistanceRow(cur.rows[0]));
      }

      const result = await db.query(
        `UPDATE roadside_assistances
         SET "conductorNombre" = $2, "conductorDni" = $3, "observacionesReparacion" = COALESCE($4, "observacionesReparacion")
         WHERE id = $1 RETURNING *`,
        [id, nombre, dni, observaciones]
      );

      res.json(normalizeRoadsideAssistanceRow(result.rows[0]));
    } catch (error) {
      console.error("POST /api/roadside-operator/assistances/:id/conductor error:", error);
      res.status(500).json({ error: "Error guardando datos del conductor" });
    }
  }
);

app.get("/api/roadside-assistances/:id", exigirCredencial(authenticate), async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "ID de asistencia no valido" });
    }

    const assistanceResult = await db.query(
      `
        SELECT *
        FROM roadside_assistances
        WHERE id = $1
      `,
      [id]
    );

    if (assistanceResult.rows.length === 0) {
      return res.status(404).json({ error: "Asistencia no encontrada" });
    }

    const eventsResult = await db.query(
      `
        SELECT *
        FROM roadside_assistance_events
        WHERE "assistanceId" = $1
        ORDER BY "createdAtMs" ASC
      `,
      [id]
    );

    const filesResult = await db.query(
      `
        SELECT *
        FROM roadside_assistance_files
        WHERE "assistanceId" = $1
        ORDER BY "createdAtMs" ASC
      `,
      [id]
    );

    res.json({
      assistance: normalizeRoadsideAssistanceRow(assistanceResult.rows[0]),
      events: eventsResult.rows,
      files: filesResult.rows,
    });
  } catch (error) {
    console.error("GET /api/roadside-assistances/:id error:", error);
    res.status(500).json({ error: "Error obteniendo asistencia" });
  }
});

/* =========================================================
   MENSAJES OFICINA ⇄ TABLET (server/mensajes/mensajesAsistencia.ts)
========================================================= */

function responderErrorMensaje(res: express.Response, error: any, donde: string) {
  if (error instanceof ErrorMensaje) return res.status(error.status).json({ error: error.message });
  console.error(`${donde} error:`, error);
  return res.status(500).json({ error: "Error con los mensajes" });
}

app.get("/api/roadside-assistances/:id/mensajes", exigirCredencial(authenticate), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    res.json({ mensajes: await listarDeAsistencia(id), textosRapidos: TEXTOS_RAPIDOS_OFICINA });
  } catch (error) {
    responderErrorMensaje(res, error, "GET mensajes");
  }
});

app.post("/api/roadside-assistances/:id/mensajes", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    const autor =
      (req as any).authCtx?.nombre ?? (req as any).assistPanelUser?.nombre ?? "Oficina";
    const mensaje = await enviarDesdeOficina({
      assistanceId: id,
      texto: req.body?.texto,
      urgente: req.body?.urgente === true,
      autor,
    });
    res.status(201).json(mensaje);
  } catch (error) {
    responderErrorMensaje(res, error, "POST mensajes");
  }
});

// Los mismos mensajes, en una OTF (panel).
app.get("/api/otf/:id/mensajes", exigirCredencial(authenticate), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    res.json({ mensajes: await listarDeOtf(id), textosRapidos: TEXTOS_RAPIDOS_OFICINA });
  } catch (error) {
    responderErrorMensaje(res, error, "GET mensajes OTF");
  }
});

app.post("/api/otf/:id/mensajes", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    const autor =
      (req as any).authCtx?.nombre ?? (req as any).assistPanelUser?.nombre ?? "Oficina";
    res.status(201).json(
      await enviarDesdeOficina({ otfId: id, texto: req.body?.texto, urgente: req.body?.urgente === true, autor })
    );
  } catch (error) {
    responderErrorMensaje(res, error, "POST mensajes OTF");
  }
});

app.get("/api/roadside-operator/otf/:id/mensajes", requireRoadsideOperator, async (req, res) => {
  try {
    const operator = (req as any).roadsideOperator as { techName: string };
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    const mensajes = (await listarDeOtf(id)).filter((m) => m.techName === operator.techName);
    res.json({ mensajes, respuestasRapidas: RESPUESTAS_RAPIDAS });
  } catch (error) {
    responderErrorMensaje(res, error, "GET mensajes OTF (operario)");
  }
});

app.post("/api/roadside-operator/otf/:id/mensajes", requireRoadsideOperator, async (req, res) => {
  try {
    const operator = (req as any).roadsideOperator as { techName: string };
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    res.status(201).json(
      await responderDesdeTablet({ otfId: id, techName: operator.techName, texto: req.body?.texto })
    );
  } catch (error) {
    responderErrorMensaje(res, error, "POST mensaje OTF (operario)");
  }
});

// La tablet pregunta cada 15 s. Recoger los pendientes los marca «recibidos».
// También van las OTF que el operario aún no ha abierto, para avisarle.
app.get("/api/roadside-operator/mensajes/pendientes", requireRoadsideOperator, async (req, res) => {
  try {
    const operator = (req as any).roadsideOperator as { techName: string };
    const nuevas = await db.query(
      `SELECT o.*, ${OTF_EN_ESPERA_SQL} AS "enEspera",
              (SELECT COUNT(*) FROM otf_trabajos t WHERE t."otfId" = o.id) AS "numTrabajos"
         FROM otf o
        WHERE o."assignedTechName" = $1 AND o."vistaAtMs" IS NULL
          AND o.status NOT IN ('finalizada', 'cancelada')
        ORDER BY o."createdAtMs"`,
      [operator.techName]
    );
    res.json({
      mensajes: await pendientesDeOperario(operator.techName),
      respuestasRapidas: RESPUESTAS_RAPIDAS,
      otfNuevas: nuevas.rows.map((x: any) => ({ ...normalizeOtf(x), numTrabajos: Number(x.numTrabajos) })),
    });
  } catch (error) {
    responderErrorMensaje(res, error, "GET mensajes pendientes");
  }
});

app.post("/api/roadside-operator/mensajes/:id/leido", requireRoadsideOperator, async (req, res) => {
  try {
    const operator = (req as any).roadsideOperator as { techName: string };
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    const ok = await marcarLeido(id, operator.techName);
    if (!ok) return res.status(404).json({ error: "Mensaje no encontrado" });
    res.json({ ok: true });
  } catch (error) {
    responderErrorMensaje(res, error, "POST mensaje leído");
  }
});

app.get("/api/roadside-operator/assistances/:id/mensajes", requireRoadsideOperator, async (req, res) => {
  try {
    const operator = (req as any).roadsideOperator as { techName: string };
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    const mensajes = (await listarDeAsistencia(id)).filter((m) => m.techName === operator.techName);
    res.json({ mensajes, respuestasRapidas: RESPUESTAS_RAPIDAS });
  } catch (error) {
    responderErrorMensaje(res, error, "GET mensajes (operario)");
  }
});

app.post("/api/roadside-operator/assistances/:id/mensajes", requireRoadsideOperator, async (req, res) => {
  try {
    const operator = (req as any).roadsideOperator as { techName: string };
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    const mensaje = await responderDesdeTablet({
      assistanceId: id,
      techName: operator.techName,
      texto: req.body?.texto,
    });
    res.status(201).json(mensaje);
  } catch (error) {
    responderErrorMensaje(res, error, "POST mensaje (operario)");
  }
});

// ETA aproximada antes de salir, para la tarjeta del panel («Asignada»).
app.get("/api/roadside-assistances/:id/eta-estimada", exigirCredencial(authenticate), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    const r = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1 LIMIT 1`, [id]);
    if (r.rows.length === 0) return res.status(404).json({ error: "Asistencia no encontrada" });
    const eta = await etaEstimadaDeAsistencia(r.rows[0]);
    res.json(
      eta
        ? {
            available: true,
            minutos: eta.minutos,
            kilometros: eta.kilometros,
            calculadaAtMs: eta.calculadaAtMs,
            fuente: eta.posicion?.fuente ?? null,
          }
        : { available: false }
    );
  } catch (error) {
    console.error("GET /api/roadside-assistances/:id/eta-estimada error:", error);
    res.status(500).json({ error: "Error calculando la ETA aproximada" });
  }
});

// Posición en vivo (Webfleet) + velocidad + ETA al destino correcto.
// Para en_camino → ETA al punto de avería; en_camino_base → ETA al taller.
app.get("/api/roadside-assistances/:id/live-position", exigirCredencial(authenticate), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });

    const r = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1 LIMIT 1`, [id]);
    if (r.rows.length === 0) return res.status(404).json({ error: "Asistencia no encontrada" });
    const a = normalizeRoadsideAssistanceRow(r.rows[0]);

    const enCaminoBase = a.status === "en_camino_base";
    let destino: { lat: number; lng: number } | null = null;
    if (enCaminoBase) {
      const wcfg = await getWorkshopConfig();
      const wlat = parseFloat(wcfg.taller_lat);
      const wlng = parseFloat(wcfg.taller_lng);
      if (Number.isFinite(wlat) && Number.isFinite(wlng)) destino = { lat: wlat, lng: wlng };
    } else if (a.latitude != null && a.longitude != null) {
      destino = { lat: a.latitude, lng: a.longitude };
    }

    const pos = await posicionDeAsistencia(r.rows[0]);
    if (!pos) {
      return res.json({
        available: false,
        reason: a.webfleetVehicleId ? "sin_posicion" : "sin_furgoneta",
      });
    }

    let etaMinutos: number | null = null;
    let etaKm: string | null = null;
    if (destino) {
      try {
        const eta = await calcularETA({ lat: pos.lat, lng: pos.lng }, destino);
        etaMinutos = eta.minutos;
        etaKm = eta.kilometros;
      } catch { /* sin ruta */ }
    }

    return res.json({
      available: true,
      lat: pos.lat,
      lng: pos.lng,
      speedKmh: pos.speedKmh,
      moving: pos.moving,
      etaMinutos,
      etaKm,
      destino: enCaminoBase ? "taller" : "punto",
      fuente: pos.fuente,
      antigua: pos.antigua,
      posicionAtMs: pos.atMs,
      updatedAtMs: Date.now(),
    });
  } catch (error: any) {
    console.error("GET /api/roadside-assistances/:id/live-position error:", error);
    return res.status(500).json({ error: error?.message || "Error obteniendo posición" });
  }
});

// Redirigir una asistencia en camino al taller a una nueva sin pasar por el taller.
// Cierra la actual como "redirigida" guardando la posición GPS del momento.
app.post("/api/roadside-assistances/:id/redirect", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });

    const r = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1 LIMIT 1`, [id]);
    if (r.rows.length === 0) return res.status(404).json({ error: "Asistencia no encontrada" });
    const a = normalizeRoadsideAssistanceRow(r.rows[0]);

    if (a.status !== "en_camino_base") {
      return res.status(409).json({ error: "Solo se puede redirigir una asistencia 'En camino a taller'" });
    }

    // Posición actual: Webfleet → fallback a última conocida (operatorLat/Lng)
    let redirectLat: number | null = null;
    let redirectLng: number | null = null;
    if (a.webfleetVehicleId) {
      try {
        const pos = await getWebfleetVehiclePosition(a.webfleetVehicleId);
        redirectLat = pos.lat;
        redirectLng = pos.lng;
      } catch { /* fallback abajo */ }
    }
    if (redirectLat == null || redirectLng == null) {
      redirectLat = a.operatorLat ?? null;
      redirectLng = a.operatorLng ?? null;
    }

    const now = Date.now();
    await db.query(
      `UPDATE roadside_assistances
       SET status = 'redirigida',
           "redirectionLat" = $2,
           "redirectionLng" = $3,
           "redirectedAtMs" = $4,
           "updatedAtMs" = $4
       WHERE id = $1`,
      [id, redirectLat, redirectLng, now]
    );

    await db.query(
      `INSERT INTO roadside_assistance_events ("assistanceId", status, note, "createdBy", "createdAtMs")
       VALUES ($1, 'redirigida', 'Redirigida a nueva asistencia sin pasar por el taller', 'oficina', $2)`,
      [id, now]
    );

    // Liberar la furgoneta/operario de la asistencia cerrada
    if (a.assignedTechName) {
      await freeTechFromRoadside(a.assignedTechName, id);
    }

    return res.json({
      ok: true,
      // Datos para pre-rellenar la nueva asistencia (solo operario + furgoneta)
      prefill: {
        assignedTechName: a.assignedTechName ?? "",
        assignedVehicleName: a.assignedVehicleName ?? "",
        webfleetVehicleId: a.webfleetVehicleId ?? "",
      },
      redirectionLat: redirectLat,
      redirectionLng: redirectLng,
    });
  } catch (error: any) {
    console.error("POST /api/roadside-assistances/:id/redirect error:", error);
    return res.status(500).json({ error: error?.message || "Error redirigiendo asistencia" });
  }
});

/**
 * Tocar la cola de un operario a mano: adelantar una asistencia o sacarla.
 *
 * Las dos cosas las decide una persona mirando el panel, y por eso son un
 * endpoint y no una regla: si la que espera resulta más urgente que la que se
 * está haciendo, o si el operario se alarga y hay que dársela a otro, eso no lo
 * puede deducir nadie desde aquí.
 */
app.post("/api/roadside-assistances/:id/cola", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Id no válido" });
    const accion = String((req.body ?? {}).accion ?? "");
    if (accion !== "adelantar" && accion !== "quitar") {
      return res.status(400).json({ error: "Acción no válida" });
    }

    const actual = await db.query(
      `SELECT id, "assignedTechName", status, "esperaTrasId"
         FROM roadside_assistances WHERE id = $1`,
      [id]
    );
    if (!actual.rows.length) return res.status(404).json({ error: "Asistencia no encontrada" });
    const fila = actual.rows[0];
    const trasId = fila.esperaTrasId != null ? Number(fila.esperaTrasId) : null;
    if (trasId == null) return res.status(409).json({ error: "Esta asistencia no está en espera" });

    const now = Date.now();

    if (accion === "adelantar") {
      /*
       * Se INTERCAMBIAN los puestos: ésta pasa a estar en curso y la que estaba
       * en curso pasa a esperar detrás de ella.
       *
       * Lo obvio habría sido solo quitarle la espera, pero entonces el operario
       * tendría dos en curso a la vez, que es justo lo que la cola viene a
       * evitar: en su móvil le saldrían las dos abiertas y no sabría cuál hacer.
       *
       * Sin riesgo de ciclo: la de delante pasa a esperar a ésta, y ésta ya no
       * espera a nadie.
       */
      await db.query(
        `UPDATE roadside_assistances SET "esperaTrasId" = $2, "updatedAtMs" = $3 WHERE id = $1`,
        [trasId, id, now]
      );
      await db.query(
        `UPDATE roadside_assistances SET "esperaTrasId" = NULL, "updatedAtMs" = $2 WHERE id = $1`,
        [id, now]
      );
    } else {
      /*
       * Sacarla de la cola la devuelve a «sin asignar» y a pendiente, que es
       * para lo que sirve: dársela a otro. Dejarla asignada y sin espera la
       * pondría en curso, o sea lo contrario de lo que se ha pedido.
       */
      await db.query(
        `UPDATE roadside_assistances
            SET "esperaTrasId" = NULL,
                "assignedTechName" = NULL,
                "assignedVehicleName" = NULL,
                status = 'pendiente',
                "assignedAtMs" = NULL,
                "updatedAtMs" = $2
          WHERE id = $1`,
        [id, now]
      );
    }

    const actualizada = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1`, [id]);
    return res.json({
      ok: true,
      assistance: normalizeRoadsideAssistanceRow(actualizada.rows[0]),
    });
  } catch (error: any) {
    console.error("POST /api/roadside-assistances/:id/cola error:", error);
    return res.status(500).json({ error: error?.message || "Error cambiando la cola" });
  }
});

app.post("/api/roadside-assistances", requireSupervisorRole, async (req, res) => {
  try {
    const body = req.body ?? {};
    const now = Date.now();
    const customerName = String(body.customerName || "").trim();
    const customerPhone = String(body.customerPhone || "").trim();
    const address = String(body.address || "").trim();
    const googleMapsUrl = String(body.googleMapsUrl || "").trim();
    const latitude = normalizeNullableNumber(body.latitude);
    const longitude = normalizeNullableNumber(body.longitude);
    const assignedTechName = String(body.assignedTechName || "").trim();
    const incomingStatus = body.status
      ? normalizeRoadsideAssistanceStatus(body.status)
      : assignedTechName
        ? "asignada"
        : "pendiente";
    const timestampField = getRoadsideStatusTimestampField(incomingStatus);

    /*
     * Si el operario ya lleva una, ésta entra en su cola.
     *
     * Antes el panel simplemente no dejaba elegir a un operario ocupado, y
     * había que esperar a que acabara para poder asignarle la siguiente. Ahora
     * se le asigna igual y queda detrás: él ve la que lleva y la que le espera,
     * y en cuanto cierra la primera la segunda le entra sin que nadie toque
     * nada.
     */
    const esperaTrasId = await trasQueEspera(null, assignedTechName);

    // Salida de taller: sin cliente; lo que hace falta es motivo, operario y destino.
    const tipo = body.tipo === TIPO_SALIDA ? TIPO_SALIDA : "asistencia";
    const motivo = tipo === TIPO_SALIDA && esMotivoDeSalida(body.motivo) ? String(body.motivo) : null;
    if (tipo === TIPO_SALIDA) {
      const errores = validarSalida({ ...body, assignedTechName, address, latitude, longitude });
      if (errores.length) return res.status(400).json({ error: errores.join(" ") });
    } else if (!customerName && !customerPhone) {
      return res.status(400).json({
        error: "Indica cliente o telefono para crear la asistencia",
      });
    }

    const result = await db.query(
      `
        INSERT INTO roadside_assistances (
          "workshopId",
          status,
          priority,
          "customerName",
          "customerPhone",
          "conductorNombre",
          address,
          "googleMapsUrl",
          latitude,
          longitude,
          plate,
          "plateRemolque",
          "esRemolque",
          "descripcionAveria",
          "trabajosARealizar",
          "vehicleDescription",
          "webfleetVehicleId",
          "assignedTechName",
          "assignedVehicleName",
          "trackingToken",
          notes,
          "solicitanteEmpresa",
          "solicitanteNombre",
          "solicitanteTelefono",
          "solicitanteAutorizacion",
          "createdAtMs",
          "assignedAtMs",
          "departedAtMs",
          "arrivedAtPointMs",
          "finishedAtMs",
          "arrivedAtWorkshopMs",
          "cancelledAtMs",
          "updatedAtMs",
          -- El enlace con la ficha del cliente. Va al final para no renumerar
          -- treinta y tres parámetros por añadir dos.
          "solicitanteClienteId",
          "solicitanteContactoId",
          -- La cola: detrás de qué asistencia espera turno ésta. Lo decide el
          -- servidor mirando qué lleva el operario, no quien llama.
          "esperaTrasId",
          -- Salida de taller o asistencia, y el motivo de la salida.
          tipo,
          motivo,
          "knownPlaceId"
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8,
          $9, $10, $11, $12, $13, $14, $15, $16,
          $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33,
          $34, $35, $36, $37, $38, $39
        )
        RETURNING *
      `,
      [
        body.workshopId ?? null,
        incomingStatus,
        normalizeRoadsideAssistancePriority(body.priority),
        customerName,
        customerPhone,
        body.conductorNombre ? String(body.conductorNombre).trim() : null,
        address,
        googleMapsUrl || null,
        latitude,
        longitude,
        String(body.plate || "").trim().toUpperCase(),
        body.plateRemolque ? String(body.plateRemolque).trim().toUpperCase() : null,
        body.esRemolque === true,
        body.descripcionAveria ? String(body.descripcionAveria).trim() : null,
        body.trabajosARealizar ? String(body.trabajosARealizar).trim() : null,
        body.vehicleDescription ? String(body.vehicleDescription).trim() : null,
        body.webfleetVehicleId ? String(body.webfleetVehicleId).trim() : null,
        assignedTechName || null,
        body.assignedVehicleName ? String(body.assignedVehicleName).trim() : null,
        crypto.randomUUID(),
        body.notes ? String(body.notes).trim() : null,
        body.solicitanteEmpresa ? String(body.solicitanteEmpresa).trim() : null,
        body.solicitanteNombre ? String(body.solicitanteNombre).trim() : null,
        body.solicitanteTelefono ? String(body.solicitanteTelefono).trim() : null,
        body.solicitanteAutorizacion ? String(body.solicitanteAutorizacion).trim() : null,
        now,
        timestampField === "assignedAtMs" ? now : null,
        timestampField === "departedAtMs" ? now : null,
        timestampField === "arrivedAtPointMs" ? now : null,
        timestampField === "finishedAtMs" ? now : null,
        timestampField === "arrivedAtWorkshopMs" ? now : null,
        timestampField === "cancelledAtMs" ? now : null,
        now,
        idOpcional(body.solicitanteClienteId),
        idOpcional(body.solicitanteContactoId),
        esperaTrasId,
        tipo,
        motivo,
        idOpcional(body.knownPlaceId),
      ]
    );

    const assistance = normalizeRoadsideAssistanceRow(result.rows[0]);
    /*
     * El taller de quien la crea, si tiene uno fijo (assist/tallerAlCrear.ts).
     * Aparte, como el país, para no renumerar el INSERT. Admin y token del
     * panel siguen sin taller: no se adivina.
     */
    const tallerDelCreador = tallerAlCrear(await getAssistPanelUser(req));
    if (tallerDelCreador != null) {
      await db.query(
        `UPDATE roadside_assistances SET "tallerId" = $2, "tallerOrigen" = 'alta_usuario' WHERE id = $1 AND "tallerId" IS NULL`,
        [assistance.id, tallerDelCreador],
      );
      (assistance as any).tallerId = tallerDelCreador;
    }
    // País de la matrícula: aparte, para no renumerar el INSERT de arriba.
    if (paisMatriculaDe(body.paisMatricula)) {
      assistance.paisMatricula = paisMatriculaDe(body.paisMatricula);
      await db.query(`UPDATE roadside_assistances SET "paisMatricula" = $2 WHERE id = $1`, [assistance.id, assistance.paisMatricula]);
    }

    /*
     * Primera línea del diario. Va aquí y no dentro del INSERT porque anotar
     * no puede tumbar un alta: `registrarEventoAsistencia` traga sus errores.
     */
    void registrarEventoAsistencia({
      system: "assist",
      tenantId: (req as any).assistPanelUser?.tallerId ?? null,
      assistanceId: assistance.id,
      eventType: "ASSISTANCE_CREATED",
      actorType: "user",
      actorName: (req as any).authCtx?.nombre ?? null,
      occurredAtMs: now,
      payload: {
        matricula: assistance.plate || null,
        cliente: assistance.customerName || null,
        prioridad: assistance.priority,
        origen: body.redirectedFromId ? "redireccion" : "manual",
      },
      dedupeKey: `assist-creada-${assistance.id}`,
    });

    // Si en la creación se rellenó el Back Office, copiarlo a la nueva asistencia
    if (backofficeHasData(body.backoffice)) {
      try {
        await upsertBackoffice(assistance.id, body.backoffice);
      } catch (e) {
        console.error("Error guardando backoffice en creación:", e);
      }
    }

    // Enlace de redirección: si viene de otra asistencia, vincular ambas
    const redirectedFromId = Number(body.redirectedFromId);
    if (Number.isFinite(redirectedFromId) && redirectedFromId > 0) {
      await db.query(
        `UPDATE roadside_assistances SET "redirectedFromId" = $2 WHERE id = $1`,
        [assistance.id, redirectedFromId]
      );
      await db.query(
        `UPDATE roadside_assistances SET "redirectedToId" = $2 WHERE id = $1`,
        [redirectedFromId, assistance.id]
      );
    }

    await db.query(
      `
        INSERT INTO roadside_assistance_events (
          "assistanceId",
          status,
          note,
          "createdBy",
          "createdAtMs"
        )
        VALUES ($1, $2, $3, $4, $5)
      `,
      [
        assistance.id,
        assistance.status,
        "Asistencia creada desde oficina",
        body.createdBy ?? "oficina",
        now,
      ]
    );

    // Notificación push al técnico asignado
    if (assistance.assignedTechName && assistance.status === "asignada") {
      void sendFcmNotification(
        assistance.assignedTechName,
        "Nueva asistencia asignada",
        `${assistance.plate || "Vehículo"} · ${assistance.address || assistance.customerName}`
      );
    }

    await syncTechRoadsideOccupation(
      assistance.id,
      assistance.status,
      assistance.assignedTechName
    );

    res.json(assistance);
  } catch (error) {
    console.error("POST /api/roadside-assistances error:", error);
    res.status(500).json({ error: "Error creando asistencia" });
  }
});

app.put("/api/roadside-assistances/:id", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const body = req.body ?? {};
    const now = Date.now();

    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "ID de asistencia no valido" });
    }

    const status = normalizeRoadsideAssistanceStatus(body.status);
    const timestampField = getRoadsideStatusTimestampField(status);

    const existingResult = await db.query(
      `
        SELECT status, "assignedTechName"
        FROM roadside_assistances
        WHERE id = $1
        LIMIT 1
      `,
      [id]
    );

    if (existingResult.rows.length === 0) {
      return res.status(404).json({ error: "Asistencia no encontrada" });
    }

    const previousStatus = normalizeRoadsideAssistanceStatus(
      existingResult.rows[0].status
    );
    const previousTechName: string | null = existingResult.rows[0].assignedTechName ?? null;

    /*
     * Dónde queda en la cola del operario que tenga ahora.
     *
     * Se recalcula siempre, no solo al cambiar de operario: si la de delante ya
     * se cerró esto la saca de la cola, y si se la pasan a un operario ocupado
     * entra detrás de la que él lleva. Se pasa su propio id para que reasignar
     * la que ya estaba en curso no la ponga a esperarse a sí misma.
     */
    // País de la matrícula: solo si viene, y antes del UPDATE grande para que
    // lo que este devuelve ya lo traiga.
    if (Object.prototype.hasOwnProperty.call(body, "paisMatricula")) {
      await db.query(`UPDATE roadside_assistances SET "paisMatricula" = $2 WHERE id = $1`, [id, paisMatriculaDe(body.paisMatricula)]);
    }
    const esperaTrasId = await trasQueEspera(
      id,
      body.assignedTechName ? String(body.assignedTechName).trim() : null
    );

    const result = await db.query(
      `
        UPDATE roadside_assistances
        SET
          "workshopId" = $2,
          status = $3,
          priority = $4,
          "customerName" = $5,
          "customerPhone" = $6,
          address = $7,
          "googleMapsUrl" = $8,
          latitude = $9,
          longitude = $10,
          plate = $11,
          "vehicleDescription" = $12,
          "webfleetVehicleId" = $13,
          "assignedTechName" = $14,
          "assignedVehicleName" = $15,
          notes = $16,
          "plateRemolque" = $18,
          "descripcionAveria" = $19,
          "trabajosARealizar" = $20,
          "esRemolque" = $21,
          "solicitanteEmpresa" = COALESCE($22, "solicitanteEmpresa"),
          "solicitanteNombre" = COALESCE($23, "solicitanteNombre"),
          "solicitanteTelefono" = COALESCE($24, "solicitanteTelefono"),
          "solicitanteAutorizacion" = COALESCE($25, "solicitanteAutorizacion"),
          -- Sin COALESCE y con su propio testigo: aquí «no enviado» y «quítalo»
          -- tienen que poder distinguirse. Soltar el enlace es una acción del
          -- operador —el botón ✕ de la ficha—, y con COALESCE sería imposible:
          -- un null se leería siempre como «no me lo mandes en cuenta».
          "solicitanteClienteId" = CASE WHEN $26 THEN $27 ELSE "solicitanteClienteId" END,
          "solicitanteContactoId" = CASE WHEN $26 THEN $28 ELSE "solicitanteContactoId" END,
          -- La cola se recalcula en cada edición: cambiar de operario cambia
          -- detrás de quién espera, y quitarle el operario la saca de la cola.
          "esperaTrasId" = $29,
          "updatedAtMs" = $17
          ${
            timestampField
              ? `, "${timestampField}" = COALESCE("${timestampField}", $17)`
              : ""
          }
        WHERE id = $1
        RETURNING *
      `,
      [
        id,
        body.workshopId ?? null,
        status,
        normalizeRoadsideAssistancePriority(body.priority),
        String(body.customerName || "").trim(),
        String(body.customerPhone || "").trim(),
        String(body.address || "").trim(),
        body.googleMapsUrl ? String(body.googleMapsUrl).trim() : null,
        normalizeNullableNumber(body.latitude),
        normalizeNullableNumber(body.longitude),
        String(body.plate || "").trim().toUpperCase(),
        body.vehicleDescription ? String(body.vehicleDescription).trim() : null,
        body.webfleetVehicleId ? String(body.webfleetVehicleId).trim() : null,
        body.assignedTechName ? String(body.assignedTechName).trim() : null,
        body.assignedVehicleName ? String(body.assignedVehicleName).trim() : null,
        body.notes ? String(body.notes).trim() : null,
        now,
        body.plateRemolque ? String(body.plateRemolque).trim().toUpperCase() : null,
        body.descripcionAveria ? String(body.descripcionAveria).trim() : null,
        body.trabajosARealizar ? String(body.trabajosARealizar).trim() : null,
        body.esRemolque === true,
        // Solicitante: COALESCE en el UPDATE — si el editor no envía el campo
        // (APK antigua u otro flujo) se conserva; cadena vacía sí lo borra.
        body.solicitanteEmpresa != null ? String(body.solicitanteEmpresa).trim() : null,
        body.solicitanteNombre != null ? String(body.solicitanteNombre).trim() : null,
        body.solicitanteTelefono != null ? String(body.solicitanteTelefono).trim() : null,
        body.solicitanteAutorizacion != null ? String(body.solicitanteAutorizacion).trim() : null,
        // ¿Viene el enlace en esta petición? Si no viene, no se toca.
        Object.prototype.hasOwnProperty.call(body, "solicitanteClienteId"),
        idOpcional(body.solicitanteClienteId),
        idOpcional(body.solicitanteContactoId),
        esperaTrasId,
      ]
    );

    if (previousStatus !== status) {
      await db.query(
        `
          INSERT INTO roadside_assistance_events (
            "assistanceId",
            status,
            note,
            "createdBy",
            "createdAtMs"
          )
          VALUES ($1, $2, $3, $4, $5)
        `,
        [
          id,
          status,
          "Estado actualizado desde edicion de oficina",
          body.updatedBy ?? "oficina",
          now,
        ]
      );
    }

    const updated = normalizeRoadsideAssistanceRow(result.rows[0]);

    // Notificación push al técnico si se le asigna la asistencia
    if (updated.assignedTechName && previousStatus === "pendiente" && status === "asignada") {
      void sendFcmNotification(
        updated.assignedTechName,
        "Nueva asistencia asignada",
        `${updated.plate || "Vehículo"} · ${updated.address || updated.customerName}`
      );
    }

    await syncTechRoadsideOccupation(
      updated.id,
      updated.status,
      updated.assignedTechName,
      previousTechName
    );

    res.json(updated);
  } catch (error) {
    console.error("PUT /api/roadside-assistances/:id error:", error);
    res.status(500).json({ error: "Error actualizando asistencia" });
  }
});

app.post(
  "/api/roadside-assistances/:id/send-tracking-whatsapp",
  requireSupervisorRole,
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      const now = Date.now();

      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "ID de asistencia no valido" });
      }

      const assistanceResult = await db.query(
        `
          SELECT *
          FROM roadside_assistances
          WHERE id = $1
          LIMIT 1
        `,
        [id]
      );

      if (assistanceResult.rows.length === 0) {
        return res.status(404).json({ error: "Asistencia no encontrada" });
      }

      const assistance = normalizeRoadsideAssistanceRow(
        assistanceResult.rows[0]
      );

      const message = await sendRoadsideTrackingWhatsApp(
        req,
        assistance,
        req.body?.trackingBaseUrl
      );

      const updatedResult = await db.query(
        `
          UPDATE roadside_assistances
          SET
            "trackingWhatsappSentAtMs" = $2,
            "trackingWhatsappSid" = $3,
            "updatedAtMs" = $2
          WHERE id = $1
          RETURNING *
        `,
        [id, now, message.sid]
      );

      await db.query(
        `
          INSERT INTO roadside_assistance_events (
            "assistanceId",
            status,
            note,
            "createdBy",
            "createdAtMs"
          )
          VALUES ($1, $2, $3, $4, $5)
        `,
        [
          id,
          assistance.status,
          "Enlace de seguimiento enviado por WhatsApp",
          req.body?.createdBy ?? "oficina",
          now,
        ]
      );

      res.json({
        success: true,
        sid: message.sid,
        trackingUrl: buildRoadsideTrackingUrl(
          req,
          assistance,
          req.body?.trackingBaseUrl
        ),
        assistance: normalizeRoadsideAssistanceRow(updatedResult.rows[0]),
      });
    } catch (error: any) {
      console.error("POST /api/roadside-assistances/:id/send-tracking-whatsapp error:", {
        message: error.message,
        code: error.code,
        status: error.status,
        moreInfo: error.moreInfo,
      });

      res.status(500).json({
        success: false,
        message: error.message,
        code: error.code,
        status: error.status,
        moreInfo: error.moreInfo,
      });
    }
  }
);

app.post(
  "/api/roadside-assistances/:id/status",
  requireSupervisorRole,
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      const body = req.body ?? {};
      const now = Date.now();

      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "ID de asistencia no valido" });
      }

      const status = normalizeRoadsideAssistanceStatus(body.status);
      const timestampField = getRoadsideStatusTimestampField(status);

      const result = await db.query(
        `
          UPDATE roadside_assistances
          SET
            status = $2,
            "updatedAtMs" = $3
            ${
              timestampField
                ? `, "${timestampField}" = COALESCE("${timestampField}", $3)`
                : ""
            }
          WHERE id = $1
          RETURNING *
        `,
        [id, status, now]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: "Asistencia no encontrada" });
      }

      await db.query(
        `
          INSERT INTO roadside_assistance_events (
            "assistanceId",
            status,
            note,
            "createdBy",
            "createdAtMs"
          )
          VALUES ($1, $2, $3, $4, $5)
        `,
        [
          id,
          status,
          body.note ? String(body.note).trim() : null,
          body.createdBy ?? "oficina",
          now,
        ]
      );

      let updated = normalizeRoadsideAssistanceRow(result.rows[0]);

      // El mismo post-proceso que la ruta de la APK, en `cierre/finalizacion.ts`.
      const cambiada = await prepararRespuestaTrasCambio({
        assistanceId: Number(id), estado: status, origen: "oficina",
        actorNombre: body.createdBy ?? "oficina", ahoraMs: now,
      });
      if (cambiada) updated = normalizeRoadsideAssistanceRow(cambiada);

      await syncTechRoadsideOccupation(updated.id, updated.status, updated.assignedTechName);
      res.json(updated);
      /*
       * Diario. Después de contestar: la timeline es importante pero no tanto
       * como que el operario vea el cambio de estado sin esperar a un INSERT.
       *
       * La clave de deduplicación lleva la hora, así que un ida y vuelta entre
       * dos estados deja las dos líneas — que es lo correcto: pasó de verdad.
       */
      /*
       * El estado administrativo depende de si el servicio ha terminado: hasta
       * entonces no se reclama papeleo. Al cambiar de estado hay que
       * recalcularlo o una asistencia recién finalizada se quedaría sin
       * aparecer como pendiente de albarán.
       */
      engancharPosteriores({
        assistanceId: Number(id), estado: status, origen: "oficina",
        tenantId: (req as any).assistPanelUser?.tallerId ?? null,
        actorNombre: (req as any).authCtx?.nombre ?? null,
        tecnico: updated.assignedTechName || null,
        ahoraMs: now,
      });

      // ── WhatsApp con deduplicación ─────────────────────────────────────────
      if (status === "asignada" && updated.customerPhone && !updated.whatsappAsignadaSentAtMs) {
        const waResult = await sendRoadsideStatusWhatsApp(updated, "asignada");
        if (waResult?.status === "sent") {
          await db.query(
            `UPDATE roadside_assistances SET "whatsappAsignadaSentAtMs" = $2 WHERE id = $1`,
            [id, now]
          );
        }
      }

      if (status === "finalizada" && updated.customerPhone && !updated.whatsappFinalizadaSentAtMs && updated.reportToken) {
        const reportUrl = `${getPublicAppBaseUrl(req)}/informe/${updated.reportToken}`;
        const waResult = await sendRoadsideStatusWhatsApp(updated, "finalizada", { reportUrl });
        if (waResult?.status === "sent") {
          await db.query(
            `UPDATE roadside_assistances SET "whatsappFinalizadaSentAtMs" = $2 WHERE id = $1`,
            [id, now]
          );
        }
      }
    } catch (error) {
      console.error("POST /api/roadside-assistances/:id/status error:", error);
      res.status(500).json({ error: "Error cambiando estado de asistencia" });
    }
  }
);

/* =========================================================
   SUBCONTRATADAS SIN SEGUIMIENTO
   =========================================================

   Cuando el servicio lo hace un taller de la red no hay operario nuestro con
   la APK: nadie manda los ocho estados y la asistencia se queda en «Asignada»
   para siempre. Estas tres rutas son la salida.

   La marca es ORTOGONAL: no toca el estado operativo ni el flujo. Terminar a
   mano usa la MISMA ruta de cambio de estado que todo lo demás —pasando por
   `aplicarEngancesTrasCambio`— para no repetir los enganches posteriores. Ese
   fichero existe porque ya hubo dos copias divergentes y una se saltaba el
   recálculo del estado administrativo; no vamos a crear la tercera.
========================================================= */

app.post(
  "/api/roadside-assistances/:id/sin-seguimiento",
  requireSupervisorRole,
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "ID de asistencia no valido" });
      }

      // `activar: false` quita la marca. Es reversible a propósito: se pone por
      // error, o el taller acaba pasándole el servicio a un operario nuestro.
      const activar = req.body?.activar !== false;

      const actual = await db.query(
        `SELECT id, status, "proveedorTallerId", "sinSeguimiento",
                "finishedAtMs", "cancelledAtMs", "autorizacionTaller"
           FROM roadside_assistances WHERE id = $1`,
        [id]
      );
      if (actual.rows.length === 0) {
        return res.status(404).json({ error: "Asistencia no encontrada" });
      }

      const a = actual.rows[0];
      const veredicto = activar
        ? puedeMarcarSinSeguimiento(a)
        : puedeQuitarSinSeguimiento(a);
      // `=== false` y no `!veredicto.ok`: este tsconfig va con `strict: false`,
      // y sin strictNullChecks la comparación por verdad no estrecha la unión
      // —el compilador seguía viendo `Veredicto` entero y negaba `motivo`—.
      // Comparar contra el literal sí la estrecha.
      if (veredicto.ok === false) {
        return res.status(409).json({ error: veredicto.motivo });
      }

      const now = Date.now();

      // La autorización se genera al marcar y NO se borra al desmarcar: si ya
      // se le dio al taller, ese número está en su albarán y tiene que seguir
      // llevando a este expediente aunque la asistencia recupere seguimiento.
      const autorizacion =
        activar && !a.autorizacionTaller ? autorizacionParaTaller(id) : null;

      const result = await db.query(
        `UPDATE roadside_assistances
            SET "sinSeguimiento" = $2,
                "sinSeguimientoAtMs" = $3,
                "autorizacionTaller" = COALESCE($4, "autorizacionTaller"),
                "autorizacionTallerAtMs" = CASE
                  WHEN $4 IS NOT NULL THEN $3 ELSE "autorizacionTallerAtMs" END,
                "updatedAtMs" = $3
          WHERE id = $1
          RETURNING *`,
        [id, activar, activar ? now : null, autorizacion]
      );

      res.json(normalizeRoadsideAssistanceRow(result.rows[0]));
    } catch (error) {
      console.error("POST /api/roadside-assistances/:id/sin-seguimiento error:", error);
      res.status(500).json({ error: "Error cambiando el seguimiento" });
    }
  }
);

/* =========================================================
   ROADSIDE FILES (fotos + firma)
========================================================= */

const PLATE_KINDS = new Set(["matricula_camion", "matricula_remolque"]);

/*
 * La regla vive en `server/tyrecontrol/matricula.ts`. Aquí se conserva el
 * nombre porque lo usan una veintena de sitios, pero la comparación es una
 * sola: tres copias de la misma normalización es como se acaba encontrando un
 * vehículo por una vía y no por otra.
 */
function normalizePlateText(value: unknown) {
  return normalizarMatriculaTc(value);
}

// La lectura por IA de la matrícula de una foto vive en
// server/assist/matriculaFoto.ts, donde se puede probar con la IA simulada.


app.post(
  "/api/roadside-assistances/:id/files",
  requireRoadsideOperator,
  upload.single("file"),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      const kind = String(req.body?.kind || "foto").trim();

      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "ID no válido" });
      }

      if (!req.file) {
        return res.status(400).json({ error: "No se recibió archivo" });
      }

      // Reenvío offline ya procesado → no duplicar el archivo
      if (req.body?.clientActionId && (await isDuplicateAction(req.body.clientActionId))) {
        return res.json({ ok: true, deduped: true });
      }

      const mimeToExt: Record<string, string> = {
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp",
      };
      const ext = mimeToExt[req.file.mimetype] ?? "jpg";
      const storagePath = `roadside/${id}/${kind}_${Date.now()}.${ext}`;

      const { error: uploadError } = await supabase.storage
        .from(SUPABASE_ROADSIDE_BUCKET)
        .upload(storagePath, req.file.buffer, {
          contentType: req.file.mimetype,
          upsert: false,
        });

      if (uploadError) throw new Error(uploadError.message);

      const { data: publicData } = supabase.storage
        .from(SUPABASE_ROADSIDE_BUCKET)
        .getPublicUrl(storagePath);

      const lectura = await leerMatriculasDeFoto(kind, publicData.publicUrl);
      const { detectedPlate, detectedRemolquePlate } = lectura;

      const result = await db.query(
        `INSERT INTO roadside_assistance_files ("assistanceId", kind, url, "fileName", "createdAtMs", "detectedPlate", "capturadaAtMs")
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [id, kind, publicData.publicUrl, req.file.originalname, Date.now(), detectedPlate,
         // La hora en que se hizo en la tablet, que con la subida diferida no es la de ahora.
         horaCapturaValida(req.body?.capturadaAtMs, Date.now())]
      );

      /*
       * Y al registro de documentos, que es donde viven el tipo y la
       * visibilidad. La tabla de arriba sigue siendo la que lee la galería de
       * fotos actual; ésta es la que sabe si un fichero se puede enseñar a otra
       * plataforma y si el expediente tiene ya lo que necesita.
       *
       * No puede tumbar la subida: el fichero ya está guardado y en Supabase.
       */
      void registrarDocumentoDeAssist({
        system: "assist",
        tenantId: (req as any).assistPanelUser?.tallerId ?? null,
        assistanceId: id,
        tipo: tipoDocumentoDesdeKind(kind),
        origen: "propio",
        url: publicData.publicUrl,
        fileName: req.file.originalname,
        mimeType: req.file.mimetype ?? null,
        legacyFileId: Number(result.rows[0]?.id) || null,
        uploadedBy: (req as any).authCtx?.nombre ?? null,
      }).then(() => resolverRecordatoriosPorDocumentos("assist", id))
        .catch((e) => console.error("registro de documento:", e?.message));

      // Si en la foto del camión también sale matrícula roja → asignar al remolque
      // automáticamente (registro matricula_remolque apuntando a la misma foto)
      if (kind === "matricula_camion" && detectedRemolquePlate) {
        const remolque = await db.query(
          `INSERT INTO roadside_assistance_files ("assistanceId", kind, url, "fileName", "createdAtMs", "detectedPlate")
           VALUES ($1, 'matricula_remolque', $2, $3, $4, $5) RETURNING id, "createdAtMs"`,
          [id, publicData.publicUrl, req.file.originalname, Date.now() + 1, detectedRemolquePlate]
        );
        // Al catálogo también: es un fichero más de la asistencia, aunque
        // apunte a la misma foto que el del camión.
        void registrarFicheroDeAssist({
          fileId: remolque.rows[0].id, assistanceId: id, kind: "matricula_remolque",
          url: publicData.publicUrl, fileName: req.file.originalname,
          createdAtMs: Number(remolque.rows[0].createdAtMs),
        });
      }

      // Escribe la matrícula si estaba vacía; la puesta a mano no se pisa.
      const { plateAction, currentPlate: currentPlateAfter, paisLeido } =
        await aplicarMatriculaDeFoto(db, id, kind, lectura);

      res.json({
        file: result.rows[0],
        plateAction,
        paisLeido,
        detectedPlate: detectedPlate ?? null,
        currentPlate: currentPlateAfter,
        detectedRemolquePlate: detectedRemolquePlate ?? null,
      });
    } catch (error: any) {
      console.error("POST /api/roadside-assistances/:id/files error:", error);
      res.status(500).json({ error: "Error subiendo archivo" });
    }
  }
);

// Guardar archivo multimedia de WhatsApp desde URL a Supabase
app.post(
  "/api/roadside-assistances/:id/files-from-url",
  requireAdminRole,
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      const mediaUrl: string = String(req.body?.url ?? "").trim();
      const kind: string = String(req.body?.kind ?? "whatsapp").trim();
      const filename: string = String(req.body?.filename ?? "archivo").trim();

      if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
      if (!mediaUrl) return res.status(400).json({ error: "URL requerida" });
      // `kind` va dentro de la ruta del objeto en el bucket: sin acotarlo, un
      // `kind` con "../" escribía en la carpeta de otra asistencia.
      if (!/^[a-z0-9_-]{1,32}$/i.test(kind)) {
        return res.status(400).json({ error: "Tipo de archivo no válido" });
      }

      /*
       * `fetch(mediaUrl)` a pelo era una lectura de la red interna con el
       * resultado publicado: la URL la ponía quien llamaba, se seguían las
       * redirecciones y la respuesta acababa en un bucket PÚBLICO, o sea
       * legible por cualquiera que tuviera el enlace. Servía para leer
       * `http://localhost:PORT/api/...` —y aquí hay rutas internas sin
       * autenticación— o los metadatos del proveedor de cloud.
       *
       * Solo se descarga de donde viene lo que este endpoint existe para
       * guardar: los medios de Twilio y nuestro propio almacenamiento.
       */
      let contentType = "application/octet-stream";
      let buffer: Buffer;
      try {
        const descarga = await fetchSeguro(mediaUrl, {
          hostsPermitidos: [...HOSTS_TWILIO, ...hostsSupabase()],
          maxBytes: 25 * 1024 * 1024,
          timeoutMs: 20_000,
        });
        if (!descarga.ok) {
          return res
            .status(400)
            .json({ error: `No se pudo descargar el archivo: ${descarga.status}` });
        }
        contentType = descarga.contentType;
        buffer = descarga.cuerpo;
      } catch (e) {
        if (e instanceof ErrorRedSegura) {
          console.warn(`[files-from-url] URL rechazada (${e.motivo}): ${mediaUrl}`);
          return res.status(400).json({ error: "Esa URL no se puede descargar" });
        }
        throw e;
      }

      const extMap: Record<string, string> = {
        "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
        "image/gif": "gif", "video/mp4": "mp4", "video/quicktime": "mov",
        "video/webm": "webm", "audio/ogg": "ogg", "audio/mpeg": "mp3",
        "audio/mp4": "m4a", "application/pdf": "pdf",
      };
      const ext = extMap[contentType.split(";")[0].trim()] ?? "bin";
      const storagePath = `roadside/${id}/${kind}_${Date.now()}.${ext}`;

      const { error: uploadError } = await supabase.storage
        .from(SUPABASE_ROADSIDE_BUCKET)
        .upload(storagePath, buffer, { contentType, upsert: false });

      if (uploadError) throw new Error(uploadError.message);

      const { data: publicData } = supabase.storage
        .from(SUPABASE_ROADSIDE_BUCKET)
        .getPublicUrl(storagePath);

      const result = await db.query(
        `INSERT INTO roadside_assistance_files ("assistanceId", kind, url, "fileName", "createdAtMs")
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [id, kind, publicData.publicUrl, filename, Date.now()]
      );

      void registrarFicheroDeAssist({
        fileId: result.rows[0].id, assistanceId: id, kind,
        url: publicData.publicUrl, fileName: filename,
        createdAtMs: Number(result.rows[0].createdAtMs),
      });

      res.json({ file: result.rows[0] });
    } catch (error: any) {
      console.error("POST /api/roadside-assistances/:id/files-from-url error:", error);
      res.status(500).json({ error: error?.message ?? "Error guardando archivo" });
    }
  }
);

/**
 * La galería de una asistencia.
 *
 * Sigue leyendo `roadside_assistance_files`, que es donde vive el fichero, y
 * le añade del catálogo lo que el catálogo sabe: el tipo y con quién está
 * compartido.
 *
 * El JOIN es POR LA IZQUIERDA a propósito. Leer del catálogo y ya está sería
 * más limpio de contar, pero una foto que por lo que sea no esté catalogada
 * desaparecería de la pantalla sin que nadie se entere, y una foto que no se
 * ve es una foto perdida. Así, como mucho, sale sin etiqueta.
 */
app.get("/api/roadside-assistances/:id/files", exigirCredencial(authenticate), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const result = await db.query(
      `SELECT f.*, d.tipo AS "tipoDocumento", d.visibilidad, d.uuid AS "documentoUuid"
         FROM roadside_assistance_files f
         LEFT JOIN assistance_documents d
           ON d."legacyFileId" = f.id AND d."sourceSystem" = 'assist'
        WHERE f."assistanceId" = $1
        ORDER BY f."createdAtMs" ASC`,
      [id]
    );
    // Enlaces firmados en el momento: ver server/core/fotosFirmadas.ts.
    const archivos = await firmarEnFilas(result.rows);

    /*
     * Si no se han podido firmar, se dice POR QUÉ y se dice aquí.
     *
     * Antes el motivo iba solo al log del servidor, y quien tiene la pantalla
     * delante veía huecos sin saber si falta la foto, falta el permiso o se ha
     * caído el almacén. Con el motivo en la respuesta, el panel lo enseña y
     * deja de hacer falta entrar a mirar logs para saber qué pasa.
     */
    const fallo = fallaAlFirmar();
    res.json(fallo ? { data: archivos, fotosError: fallo } : archivos);
  } catch (error) {
    console.error("GET /api/roadside-assistances/:id/files error:", error);
    res.status(500).json({ error: "Error cargando archivos" });
  }
});

app.delete(
  "/api/roadside-assistances/:id/files/:fileId",
  requireSupervisorRole,
  async (req, res) => {
    try {
      const fileId = Number(req.params.fileId);
      const result = await db.query(
        `DELETE FROM roadside_assistance_files WHERE id = $1 RETURNING *`,
        [fileId]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: "Archivo no encontrado" });
      }
      /*
       * Y del catálogo. Sin esto, la foto desaparecería de la pantalla y de
       * ningún sitio más: seguiría contando para el estado administrativo y
       * seguiría compartida con quien subcontrató el servicio.
       */
      await olvidarFicheroDeAssist(fileId);
      res.json({ deleted: true });
    } catch (error) {
      console.error("DELETE /api/roadside-assistances/:id/files/:fileId error:", error);
      res.status(500).json({ error: "Error eliminando archivo" });
    }
  }
);

/* =========================================================
   ROADSIDE PDF REPORT
========================================================= */

// Cabecera de marca común a todos los informes PDF de Mobilink Assist:
// banda azul oscuro + logo a la izquierda, título y subtítulo a la derecha.
// Se registra en "pageAdded" para que aparezca en todas las páginas.
function attachBrandedHeader(doc: any, title: string, subtitle?: string) {
  const M = 40;
  const draw = () => {
    doc.rect(0, 0, doc.page.width, 62).fill("#101a33");
    try {
      const logoPath = path.join(process.cwd(), "public", "logo_horizontal.png");
      if (fs.existsSync(logoPath)) doc.image(logoPath, M, 14, { height: 34 });
    } catch { /* sin logo */ }
    doc.fillColor("#ffffff").fontSize(12).font("Helvetica-Bold")
      .text(title, 280, subtitle ? 18 : 24, { width: doc.page.width - 280 - M, align: "right", lineBreak: false });
    if (subtitle) {
      doc.fillColor("#cbd5e1").fontSize(9).font("Helvetica")
        .text(subtitle, 280, 35, { width: doc.page.width - 280 - M, align: "right", lineBreak: false });
    }
    doc.fillColor("#000000");
    doc.x = M;
    doc.y = 74;
  };
  draw();
  doc.on("pageAdded", draw);
}

// Builds a 480×260 map image by compositing a 3×3 grid of OSM tiles + red marker
async function buildMapImage(lat: number, lng: number): Promise<Buffer | null> {
  const zoom = 15;
  const n = Math.pow(2, zoom);

  const cx = (lng + 180) / 360 * n;
  const latRad = lat * Math.PI / 180;
  const cy = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n;

  const tileX = Math.floor(cx);
  const tileY = Math.floor(cy);

  // Fetch 3×3 tiles in parallel
  const positions: { dx: number; dy: number; buf: Buffer | null }[] = await Promise.all(
    [-1, 0, 1].flatMap(dy =>
      [-1, 0, 1].map(async dx => {
        try {
          const r = await fetch(
            `https://tile.openstreetmap.org/${zoom}/${tileX + dx}/${tileY + dy}.png`,
            { headers: { "User-Agent": "SEATarragona-Informe/1.0 (internal)" }, signal: AbortSignal.timeout(6000) }
          );
          return { dx, dy, buf: r.ok ? Buffer.from(await r.arrayBuffer()) : null };
        } catch {
          return { dx, dy, buf: null };
        }
      })
    )
  );

  // Pixel offset of the exact point within the center tile
  const px = Math.round((cx - tileX) * 256);
  const py = Math.round((cy - tileY) * 256);

  // Marker SVG (red pin 20×20)
  const m = 10;
  const markerSvg = Buffer.from(
    `<svg width="${m*2}" height="${m*2}" xmlns="http://www.w3.org/2000/svg">` +
    `<circle cx="${m}" cy="${m}" r="${m-2}" fill="red" stroke="white" stroke-width="2.5"/>` +
    `</svg>`
  );

  const compositeInputs: sharp.OverlayOptions[] = [];

  for (const { dx, dy, buf } of positions) {
    if (buf) {
      compositeInputs.push({ input: buf, left: (dx + 1) * 256, top: (dy + 1) * 256 });
    }
  }

  // Absolute pixel of the point on the 3×3 canvas (768×768)
  const pointX = 256 + px; // center tile starts at x=256
  const pointY = 256 + py;

  // Marker centered on the point
  compositeInputs.push({
    input: markerSvg,
    left: pointX - m,
    top: pointY - m,
  });

  // Crop 480×260 centered on the point, clamped to canvas bounds
  const outW = 480;
  const outH = 260;
  const cropLeft = Math.max(0, Math.min(768 - outW, pointX - Math.round(outW / 2)));
  const cropTop  = Math.max(0, Math.min(768 - outH, pointY - Math.round(outH / 2)));

  return sharp({
    create: { width: 768, height: 768, channels: 4, background: { r: 200, g: 200, b: 200, alpha: 1 } },
  })
    .composite(compositeInputs)
    .extract({ left: cropLeft, top: cropTop, width: outW, height: outH })
    .png()
    .toBuffer();
}

// Decodifica una polilínea de Google (encoded polyline algorithm) a lista de puntos
function decodeGooglePolyline(encoded: string): { lat: number; lng: number }[] {
  const points: { lat: number; lng: number }[] = [];
  let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    for (const which of [0, 1] as const) {
      let result = 0, shift = 0, b: number;
      do {
        b = encoded.charCodeAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const delta = (result & 1) ? ~(result >> 1) : (result >> 1);
      if (which === 0) lat += delta; else lng += delta;
    }
    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

// Pide a Google Routes la polilínea de la ruta real en coche entre dos puntos.
// Devuelve null si no hay API key o falla (el mapa cae a la línea recta).
async function fetchRoutePolyline(
  origen: { lat: number; lng: number },
  destino: { lat: number; lng: number }
): Promise<{ lat: number; lng: number }[] | null> {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) return null;
  try {
    const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "routes.polyline.encodedPolyline",
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: origen.lat, longitude: origen.lng } } },
        destination: { location: { latLng: { latitude: destino.lat, longitude: destino.lng } } },
        travelMode: "DRIVE",
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const data: any = await jsonAjeno(response);
    const encoded = data.routes?.[0]?.polyline?.encodedPolyline;
    if (!encoded) return null;
    const points = decodeGooglePolyline(encoded);
    return points.length >= 2 ? points : null;
  } catch {
    return null;
  }
}

// Carga un icono de marcador desde public/, lo redimensiona y hace transparente
// el fondo blanco para poder superponerlo sobre el mapa
async function loadMapMarker(file: string, size: number): Promise<Buffer | null> {
  try {
    const p = path.join(process.cwd(), "public", file);
    if (!fs.existsSync(p)) return null;
    const { data, info } = await sharp(p)
      .resize(size, size, { fit: "inside" })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 235 && data[i + 1] > 235 && data[i + 2] > 235) data[i + 3] = 0;
    }
    return await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
      .png()
      .toBuffer();
  } catch {
    return null;
  }
}

// Builds a map showing the assistance point (red pin) and the van departure
// point (blue van) on the SAME image, with the real driving route between them
// (falls back to a straight dashed line). Auto-zoom to fit everything.
async function buildRouteMapImage(
  point: { lat: number; lng: number },
  departure: { lat: number; lng: number }
): Promise<Buffer | null> {
  const outW = 480;
  const outH = 300;
  const pad = 70; // margen para que los pines no queden pegados al borde

  const lngToWorldX = (lng: number, z: number) => (lng + 180) / 360 * 256 * Math.pow(2, z);
  const latToWorldY = (lat: number, z: number) => {
    const r = lat * Math.PI / 180;
    return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 256 * Math.pow(2, z);
  };

  // Ruta real en coche (si Google Routes responde); si no, línea recta discontinua
  const routePoints = await fetchRoutePolyline(departure, point);
  const fitPoints = routePoints ?? [point, departure];

  // Elegir el zoom máximo (<=16) que contenga toda la ruta dentro del recuadro
  let zoom = 16;
  for (let z = 16; z >= 3; z--) {
    const xs = fitPoints.map((p) => lngToWorldX(p.lng, z));
    const ys = fitPoints.map((p) => latToWorldY(p.lat, z));
    const dx = Math.max(...xs) - Math.min(...xs);
    const dy = Math.max(...ys) - Math.min(...ys);
    if (dx <= outW - pad && dy <= outH - pad) { zoom = z; break; }
    zoom = z;
  }

  // Render a alta resolución: mismo encuadre geográfico con tiles de 2 niveles
  // más de zoom y lienzo 4x, para que en el PDF (mostrado más pequeño) se vea nítido
  const S = 4;
  const zoomR = Math.min(zoom + 2, 19);
  const outWR = outW * S;
  const outHR = outH * S;

  const p1x = lngToWorldX(point.lng, zoomR);
  const p1y = latToWorldY(point.lat, zoomR);
  const p2x = lngToWorldX(departure.lng, zoomR);
  const p2y = latToWorldY(departure.lat, zoomR);

  // Centro del recuadro: el centro del bounding box de toda la ruta
  const fitXs = fitPoints.map((p) => lngToWorldX(p.lng, zoomR));
  const fitYs = fitPoints.map((p) => latToWorldY(p.lat, zoomR));
  const centerX = (Math.max(...fitXs) + Math.min(...fitXs)) / 2;
  const centerY = (Math.max(...fitYs) + Math.min(...fitYs)) / 2;

  // Origen del lienzo de salida (esquina sup-izq) en píxeles de mundo
  const originX = centerX - outWR / 2;
  const originY = centerY - outHR / 2;

  // Tiles que cubren el recuadro de salida
  const tileMinX = Math.floor(originX / 256);
  const tileMaxX = Math.floor((originX + outWR) / 256);
  const tileMinY = Math.floor(originY / 256);
  const tileMaxY = Math.floor((originY + outHR) / 256);

  const tiles: { tx: number; ty: number; buf: Buffer | null }[] = await Promise.all(
    (() => {
      const jobs: Promise<{ tx: number; ty: number; buf: Buffer | null }>[] = [];
      for (let tx = tileMinX; tx <= tileMaxX; tx++) {
        for (let ty = tileMinY; ty <= tileMaxY; ty++) {
          jobs.push((async () => {
            try {
              const r = await fetch(
                `https://tile.openstreetmap.org/${zoomR}/${tx}/${ty}.png`,
                { headers: { "User-Agent": "SEATarragona-Informe/1.0 (internal)" }, signal: AbortSignal.timeout(6000) }
              );
              return { tx, ty, buf: r.ok ? Buffer.from(await r.arrayBuffer()) : null };
            } catch {
              return { tx, ty, buf: null };
            }
          })());
        }
      }
      return jobs;
    })()
  );

  const compositeInputs: sharp.OverlayOptions[] = [];
  for (const { tx, ty, buf } of tiles) {
    if (buf) {
      compositeInputs.push({ input: buf, left: Math.round(tx * 256 - originX), top: Math.round(ty * 256 - originY) });
    }
  }

  const ax = Math.round(p1x - originX); // punto avería
  const ay = Math.round(p1y - originY);
  const bx = Math.round(p2x - originX); // salida furgoneta
  const by = Math.round(p2y - originY);

  // Trazado de la ruta: polilínea real si la tenemos, si no línea recta discontinua
  const routeSvg = routePoints
    ? (() => {
        const coords = routePoints.map((p) =>
          `${Math.round(lngToWorldX(p.lng, zoomR) - originX)},${Math.round(latToWorldY(p.lat, zoomR) - originY)}`
        );
        return `<polyline points="${coords.join(" ")}" fill="none" stroke="#1d4ed8" stroke-width="${1.6 * S}" stroke-linecap="round" stroke-linejoin="round" opacity="0.95"/>`;
      })()
    : `<line x1="${bx}" y1="${by}" x2="${ax}" y2="${ay}" stroke="#1e3a8a" stroke-width="${3 * S}" stroke-dasharray="${7 * S},${5 * S}" opacity="0.85"/>`;

  // Ruta en SVG + iconos de taller y avería como imágenes superpuestas
  const markerSize = 34 * S;
  // El icono de avería es más ancho de dibujo: se reduce para igualar anchuras
  const averiaSize = Math.round(markerSize * 0.85);
  const [tallerIcon, averiaIcon] = await Promise.all([
    loadMapMarker("marker_taller.png", markerSize),
    loadMapMarker("marker_averia.png", averiaSize),
  ]);

  const overlaySvg = Buffer.from(
    `<svg width="${outWR}" height="${outHR}" xmlns="http://www.w3.org/2000/svg">` +
    routeSvg +
    // Respaldo si faltan los iconos
    (tallerIcon ? "" :
      `<rect x="${bx-11*S}" y="${by-9*S}" width="${22*S}" height="${18*S}" rx="${3*S}" fill="#2563eb" stroke="white" stroke-width="${2*S}"/>` +
      `<rect x="${bx-6*S}" y="${by-5*S}" width="${9*S}" height="${6*S}" fill="white" opacity="0.9"/>`) +
    (averiaIcon ? "" :
      `<circle cx="${ax}" cy="${ay}" r="${9*S}" fill="red" stroke="white" stroke-width="${2.5*S}"/>`) +
    `</svg>`
  );
  compositeInputs.push({ input: overlaySvg, left: 0, top: 0 });

  // Los pines se anclan con la punta en la coordenada exacta
  if (tallerIcon) {
    compositeInputs.push({
      input: tallerIcon,
      left: Math.round(bx - markerSize / 2),
      top: Math.round(by - markerSize * 0.92),
    });
  }
  if (averiaIcon) {
    compositeInputs.push({
      input: averiaIcon,
      left: Math.round(ax - averiaSize / 2),
      top: Math.round(ay - averiaSize * 0.92),
    });
  }

  try {
    return await sharp({
      create: { width: outWR, height: outHR, channels: 4, background: { r: 220, g: 220, b: 220, alpha: 1 } },
    })
      .composite(compositeInputs)
      .png()
      .toBuffer();
  } catch {
    return null;
  }
}

// Mapa estilo Webfleet: recorrido (polyline) + paradas numeradas. Auto-zoom a todos los puntos.
async function buildTrackMapImage(
  track: { lat: number; lng: number }[],
  stops: { lat: number; lng: number; n: number }[]
): Promise<Buffer | null> {
  const all = [...track, ...stops];
  if (all.length === 0) return null;

  const outW = 480;
  const outH = 380;
  const pad = 50;

  const lngToWorldX = (lng: number, z: number) => (lng + 180) / 360 * 256 * Math.pow(2, z);
  const latToWorldY = (lat: number, z: number) => {
    const r = lat * Math.PI / 180;
    return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 256 * Math.pow(2, z);
  };

  const minLat = Math.min(...all.map((p) => p.lat));
  const maxLat = Math.max(...all.map((p) => p.lat));
  const minLng = Math.min(...all.map((p) => p.lng));
  const maxLng = Math.max(...all.map((p) => p.lng));

  let zoom = 16;
  for (let z = 16; z >= 3; z--) {
    const dx = Math.abs(lngToWorldX(maxLng, z) - lngToWorldX(minLng, z));
    const dy = Math.abs(latToWorldY(minLat, z) - latToWorldY(maxLat, z));
    if (dx <= outW - pad && dy <= outH - pad) { zoom = z; break; }
    zoom = z;
  }

  const centerX = (lngToWorldX(minLng, zoom) + lngToWorldX(maxLng, zoom)) / 2;
  const centerY = (latToWorldY(minLat, zoom) + latToWorldY(maxLat, zoom)) / 2;
  const originX = centerX - outW / 2;
  const originY = centerY - outH / 2;

  const tileMinX = Math.floor(originX / 256);
  const tileMaxX = Math.floor((originX + outW) / 256);
  const tileMinY = Math.floor(originY / 256);
  const tileMaxY = Math.floor((originY + outH) / 256);

  const jobs: Promise<{ tx: number; ty: number; buf: Buffer | null }>[] = [];
  for (let tx = tileMinX; tx <= tileMaxX; tx++) {
    for (let ty = tileMinY; ty <= tileMaxY; ty++) {
      jobs.push((async () => {
        try {
          const r = await fetch(`https://tile.openstreetmap.org/${zoom}/${tx}/${ty}.png`,
            { headers: { "User-Agent": "SEATarragona-Informe/1.0 (internal)" }, signal: AbortSignal.timeout(6000) });
          return { tx, ty, buf: r.ok ? Buffer.from(await r.arrayBuffer()) : null };
        } catch { return { tx, ty, buf: null }; }
      })());
    }
  }
  const tiles = await Promise.all(jobs);

  const composite: sharp.OverlayOptions[] = [];
  for (const { tx, ty, buf } of tiles) {
    if (buf) composite.push({ input: buf, left: Math.round(tx * 256 - originX), top: Math.round(ty * 256 - originY) });
  }

  const toPx = (p: { lat: number; lng: number }) => ({
    x: Math.round(lngToWorldX(p.lng, zoom) - originX),
    y: Math.round(latToWorldY(p.lat, zoom) - originY),
  });

  const linePts = track.map(toPx).map((p) => `${p.x},${p.y}`).join(" ");
  const stopCircles = stops.map((s) => {
    const p = toPx(s);
    return `<circle cx="${p.x}" cy="${p.y}" r="11" fill="#1e3a8a" stroke="white" stroke-width="2"/>` +
      `<text x="${p.x}" y="${p.y + 4}" font-size="12" font-weight="bold" fill="white" text-anchor="middle" font-family="Arial">${s.n}</text>`;
  }).join("");

  const overlay = Buffer.from(
    `<svg width="${outW}" height="${outH}" xmlns="http://www.w3.org/2000/svg">` +
    (linePts ? `<polyline points="${linePts}" fill="none" stroke="#2563eb" stroke-width="4" stroke-linejoin="round" stroke-linecap="round" opacity="0.85"/>` : "") +
    stopCircles +
    `</svg>`
  );
  composite.push({ input: overlay, left: 0, top: 0 });

  try {
    return await sharp({ create: { width: outW, height: outH, channels: 4, background: { r: 220, g: 220, b: 220, alpha: 1 } } })
      .composite(composite).png().toBuffer();
  } catch { return null; }
}

async function fetchImageForPdf(url: string): Promise<Buffer> {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const raw = Buffer.from(await resp.arrayBuffer());
  // Convert to PNG: fixes scan-line artifacts from Android JPEG color profiles/subsampling.
  // sharp auto-rotates EXIF orientation and strips metadata.
  // Falls back to raw buffer if sharp fails.
  try {
    return await sharp(raw).rotate().png().toBuffer();
  } catch {
    return raw;
  }
}

function formatDateEs(ms: number | null | undefined): string {
  if (!ms) return "-";
  return new Date(ms).toLocaleString("es-ES", {
    timeZone: "Europe/Madrid",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function diffMinutes(a: number | null | undefined, b: number | null | undefined): string {
  if (!a || !b) return "-";
  const mins = Math.round(Math.abs(b - a) / 60000);
  if (mins < 60) return `${mins} min`;
  return `${Math.floor(mins / 60)}h ${mins % 60}min`;
}

async function buildAssistanceReportPdfBuffer(id: number): Promise<{ buffer: Buffer; assistance: any }> {
      const assistanceResult = await db.query(
        `SELECT * FROM roadside_assistances WHERE id = $1 LIMIT 1`,
        [id]
      );

      if (assistanceResult.rows.length === 0) {
        throw new Error("Asistencia no encontrada");
      }

      const a = normalizeRoadsideAssistanceRow(assistanceResult.rows[0]);

      const eventsResult = await db.query(
        `SELECT * FROM roadside_assistance_events WHERE "assistanceId" = $1 ORDER BY "createdAtMs" ASC`,
        [id]
      );

      const filesResult = await db.query(
        `SELECT * FROM roadside_assistance_files WHERE "assistanceId" = $1 ORDER BY "createdAtMs" ASC`,
        [id]
      );

      const doc = new PDFDocument({ margin: 40, size: "A4" });
      const chunks: Buffer[] = [];
      doc.on("data", (chunk) => chunks.push(chunk));
      const finished = new Promise<Buffer>((resolve) => {
        doc.on("end", () => resolve(Buffer.concat(chunks)));
      });

      const M = 40;
      const contentW = doc.page.width - M * 2;

      // ── Datos previos que necesitan las tarjetas ──
      let workshopCoords: { lat: number; lng: number } | null = null;
      try {
        const wcfg = await getWorkshopConfig();
        const wlat = parseFloat(wcfg.taller_lat);
        const wlng = parseFloat(wcfg.taller_lng);
        if (Number.isFinite(wlat) && Number.isFinite(wlng)) workshopCoords = { lat: wlat, lng: wlng };
      } catch { /* sin config taller */ }

      let vanPlate = "";
      if (a.webfleetVehicleId) {
        try {
          const vp = await db.query(
            `SELECT plate FROM roadside_vehicles WHERE "webfleetVehicleId" = $1 LIMIT 1`,
            [a.webfleetVehicleId]
          );
          if (vp.rows[0]?.plate) vanPlate = vp.rows[0].plate;
        } catch { /* sin matrícula */ }
      }

      let kmTotal = "";
      if (workshopCoords && a.latitude != null && a.longitude != null) {
        try {
          const etaIda = await calcularETA(workshopCoords, { lat: a.latitude, lng: a.longitude });
          const ida = parseFloat(etaIda.kilometros);
          if (a.status === "redirigida" && a.redirectionLat != null && a.redirectionLng != null) {
            const etaVuelta = await calcularETA(
              { lat: a.redirectionLat, lng: a.redirectionLng },
              workshopCoords
            );
            const vuelta = parseFloat(etaVuelta.kilometros);
            if (Number.isFinite(ida) && Number.isFinite(vuelta)) {
              kmTotal = `${(ida + vuelta).toFixed(1)} km (ida + vuelta desde desvío)`;
            }
          } else if (Number.isFinite(ida)) {
            kmTotal = `${(ida * 2).toFixed(1)} km (ida y vuelta)`;
          }
        } catch { /* sin ruta */ }
      }

      // Notas: las líneas de WhatsApp van a un anexo al final, no mezcladas
      const rawNoteLines = String(a.notes || "").split(/\r?\n/).filter((l: string) => l.trim());
      const officeNotes = rawNoteLines.filter((l: string) => !/^\[(WhatsApp|Ubicación GPS)/i.test(l.trim()));
      const waNotes = rawNoteLines.filter((l: string) => /^\[(WhatsApp|Ubicación GPS)/i.test(l.trim()));

      // ── Cabecera con banda y logo (en todas las páginas) ──
      function drawHeader() {
        doc.rect(0, 0, doc.page.width, 62).fill("#101a33");
        try {
          const logoPath = path.join(process.cwd(), "public", "logo_horizontal.png");
          if (fs.existsSync(logoPath)) doc.image(logoPath, M, 14, { height: 34 });
        } catch { /* sin logo */ }
        doc.fillColor("#ffffff").fontSize(12).font("Helvetica-Bold")
          .text(`Informe de asistencia #${a.id}`, 280, 18, { width: doc.page.width - 280 - M, align: "right", lineBreak: false });
        doc.fillColor("#cbd5e1").fontSize(9).font("Helvetica")
          .text(formatDateEs(a.createdAtMs), 280, 35, { width: doc.page.width - 280 - M, align: "right", lineBreak: false });
        doc.fillColor("#000000");
        doc.x = M;
        doc.y = 74;
      }
      drawHeader();
      doc.on("pageAdded", drawHeader);

      // ── Etiquetas de estado y matrículas ──
      function badge(text: string, x: number, y: number, bg: string, fg: string): number {
        doc.fontSize(8.5).font("Helvetica-Bold");
        const w = doc.widthOfString(text) + 14;
        doc.roundedRect(x, y, w, 15, 7.5).fill(bg);
        doc.fillColor(fg).text(text, x + 7, y + 4, { lineBreak: false });
        doc.fillColor("#000000");
        return w;
      }
      const STATUS_LABELS_PDF: Record<string, string> = {
        pendiente: "Gestionada", asignada: "Asignada", en_camino: "En camino",
        en_punto: "En punto", reparando: "Reparando", finalizada: "Finalizada",
        en_camino_base: "En camino a taller", llegada_taller: "En taller",
        cancelada: "Cancelada", redirigida: "Redirigida",
      };
      const by0 = doc.y;
      let bx = M;
      bx += badge(STATUS_LABELS_PDF[a.status] ?? String(a.status), bx, by0, "#dcfce7", "#166534") + 6;
      const remolquePrincipal = (a.esRemolque || !a.plate) && a.plateRemolque;
      const mainPlate = remolquePrincipal ? `Remolque ${a.plateRemolque}` : (a.plate || "");
      if (mainPlate) bx += badge(mainPlate, bx, by0, "#dbeafe", "#1e40af") + 6;
      if (a.priority === "urgente") bx += badge("URGENTE", bx, by0, "#fee2e2", "#991b1b") + 6;
      if (a.origen === "central") {
        bx += badge(
          a.expedienteCentral ? `CENTRAL · EXP. ${a.expedienteCentral}` : "VÍA CENTRAL",
          bx, by0, "#e0e7ff", "#3730a3"
        ) + 6;
      }
      const secondaryBits: string[] = [];
      if (remolquePrincipal && a.plate) secondaryBits.push(`Tractora ${a.plate}`);
      if (!remolquePrincipal && a.plateRemolque) secondaryBits.push(`Remolque ${a.plateRemolque}`);
      if (a.vehicleDescription) secondaryBits.push(a.vehicleDescription);
      if (secondaryBits.length) {
        doc.fontSize(8.5).font("Helvetica").fillColor("#475569")
          .text(secondaryBits.join(" · "), bx + 2, by0 + 4, { lineBreak: false });
        doc.fillColor("#000000");
      }
      doc.x = M;
      doc.y = by0 + 24;

      // ── Helpers de maquetación ──
      function sectionTitle(t: string) {
        if (doc.y > 760) doc.addPage();
        doc.moveDown(0.5);
        doc.fontSize(8).font("Helvetica-Bold").fillColor("#64748b")
          .text(t.toUpperCase(), M, doc.y, { characterSpacing: 0.5 });
        doc.fillColor("#000000");
        doc.moveDown(0.25);
      }

      type PdfCard = { title: string; lines: [string, string][] };
      function drawCards(cards: PdfCard[]) {
        const gap = 10;
        const cw = (contentW - gap) / 2;
        for (let i = 0; i < cards.length; i += 2) {
          const pair = cards.slice(i, i + 2);
          const heights = pair.map((c) => {
            let h = 24;
            doc.fontSize(9).font("Helvetica");
            for (const [label, value] of c.lines) {
              h += doc.heightOfString(`${label} ${value}`, { width: cw - 20 }) + 2;
            }
            return h + 6;
          });
          const rowH = Math.max(...heights);
          if (doc.y + rowH > 790) doc.addPage();
          const y0 = doc.y;
          pair.forEach((c, j) => {
            const x0 = M + j * (cw + gap);
            doc.roundedRect(x0, y0, cw, rowH, 6).fill("#f1f5f9");
            doc.fillColor("#64748b").fontSize(7.5).font("Helvetica-Bold")
              .text(c.title.toUpperCase(), x0 + 10, y0 + 8, { characterSpacing: 0.5, width: cw - 20 });
            let yy = y0 + 21;
            for (const [label, value] of c.lines) {
              doc.fontSize(9).font("Helvetica-Bold").fillColor("#0f172a")
                .text(label, x0 + 10, yy, { continued: true, width: cw - 20 });
              doc.font("Helvetica").fillColor("#334155").text(` ${value}`);
              yy = doc.y + 2;
            }
          });
          doc.fillColor("#000000");
          doc.x = M;
          doc.y = y0 + rowH + 8;
        }
      }

      // ── Tarjetas de datos (solo campos con contenido) ──
      const clienteLines: [string, string][] = [];
      if (a.customerName) clienteLines.push(["Nombre:", a.customerName]);
      if (a.customerPhone) clienteLines.push(["Teléfono:", a.customerPhone]);
      if (a.conductorNombre) clienteLines.push(["Conductor:", a.conductorNombre]);
      // Quién solicitó la asistencia: si vino por la red de Central, se
      // indica "Central Assist"; si no, los datos del solicitante.
      if (a.origen === "central") {
        clienteLines.push([
          "Solicitado por:",
          `Central Assist${a.expedienteCentral ? ` (Exp. ${a.expedienteCentral})` : ""}`,
        ]);
      } else {
        const solicitante = [a.solicitanteEmpresa, a.solicitanteNombre, a.solicitanteTelefono]
          .filter(Boolean)
          .join(" · ");
        if (solicitante) clienteLines.push(["Solicitado por:", solicitante]);
      }
      if (!clienteLines.length) clienteLines.push(["Nombre:", "-"]);

      const intervencionLines: [string, string][] = [];
      if (a.descripcionAveria) intervencionLines.push(["Avería:", a.descripcionAveria]);
      if (a.trabajosARealizar) intervencionLines.push(["Trabajos:", a.trabajosARealizar]);
      if (!intervencionLines.length && officeNotes.length) intervencionLines.push(["Notas:", officeNotes.join(" ")]);
      if (!intervencionLines.length) intervencionLines.push(["Avería:", "-"]);

      const ubicacionLines: [string, string][] = [];
      if (a.address) ubicacionLines.push(["Dirección:", a.address]);
      if (a.latitude != null && a.longitude != null) {
        ubicacionLines.push(["GPS:", `${a.latitude.toFixed(6)}, ${a.longitude.toFixed(6)}`]);
      }
      if (!ubicacionLines.length) ubicacionLines.push(["Dirección:", "-"]);

      const operativoLines: [string, string][] = [];
      if (a.assignedTechName) operativoLines.push(["Operario:", a.assignedTechName]);
      const furgo = [a.assignedVehicleName, vanPlate].filter(Boolean).join(" · ");
      if (furgo) operativoLines.push(["Furgoneta:", furgo]);
      if (kmTotal) operativoLines.push(["Kilómetros:", kmTotal]);
      if (a.redirectedToId) operativoLines.push(["Redirigida a:", `#${a.redirectedToId}`]);
      if (a.redirectedFromId) operativoLines.push(["Procede de:", `#${a.redirectedFromId}`]);
      // Subcontratada: el informe tiene que decir quién la hizo y con qué
      // número, porque es el papel con el que luego se casa su factura.
      {
        let snap: any = a.subcontrataSnapshot;
        if (typeof snap === "string") { try { snap = JSON.parse(snap); } catch { snap = null; } }
        const taller = snap?.tallerNombre || snap?.proveedorNombre || null;
        if (taller) operativoLines.push(["Realizada por:", String(taller)]);
      }
      if (a.autorizacionTaller) operativoLines.push(["Autorización:", String(a.autorizacionTaller)]);
      if (a.sinSeguimiento) operativoLines.push(["Seguimiento:", "Sin seguimiento en tiempo real"]);
      if (!operativoLines.length) operativoLines.push(["Operario:", "-"]);

      drawCards([
        { title: "Cliente", lines: clienteLines },
        { title: "Intervención", lines: intervencionLines },
        { title: "Ubicación", lines: ubicacionLines },
        { title: "Operativo", lines: operativoLines },
      ]);

      // ── Notas de oficina (sin las líneas de WhatsApp) ──
      if (officeNotes.length && (a.descripcionAveria || a.trabajosARealizar)) {
        sectionTitle("Notas de oficina");
        doc.fontSize(9).font("Helvetica").fillColor("#334155")
          .text(officeNotes.join("\n"), M, doc.y, { width: contentW, lineGap: 2 });
        doc.fillColor("#000000");
      }

      // ── Tiempos en línea ──
      const hourFmt = (ms: number | null) =>
        ms
          ? new Date(Number(ms)).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" })
          : "–";
      sectionTitle("Tiempos");
      if (a.sinSeguimiento) {
        // Ocho hitos vacíos no informan de nada y hacen dudar del informe: en
        // una subcontratada sin seguimiento solo hay aviso y cierre de verdad.
        const hitos = [
          `Aviso: ${formatDateEs(a.createdAtMs)}`,
          a.finishedAtMs ? `Finalizada: ${formatDateEs(a.finishedAtMs)}` : "Pendiente de terminar",
        ];
        doc.fontSize(9).font("Helvetica").fillColor("#334155")
          .text(hitos.join("   ·   "), M, doc.y, { width: contentW });
        doc.fontSize(8).fillColor("#64748b").text(
          "Servicio realizado por un taller externo: no se registran hitos intermedios.",
          M, doc.y + 2, { width: contentW },
        );
        doc.fillColor("#000000");
        doc.x = M;
        doc.y += 6;
      } else {
        const steps: { label: string; ms: number | null }[] = [
          { label: "Aviso", ms: a.createdAtMs },
          { label: "Asignada", ms: a.assignedAtMs },
          { label: "Salida", ms: a.departedAtMs },
          { label: "En punto", ms: a.arrivedAtPointMs },
          { label: "Reparando", ms: a.inicioReparacionAtMs },
          { label: "Finalizada", ms: a.finishedAtMs },
          { label: "A taller", ms: a.enCaminoBaseAtMs },
          { label: "En taller", ms: a.arrivedAtWorkshopMs },
        ];
        if (doc.y + 46 > 790) doc.addPage();
        const y0 = doc.y + 4;
        const yLine = y0 + 14;
        const stepW = contentW / steps.length;
        steps.forEach((s, i) => {
          const cx = M + stepW * i + stepW / 2;
          if (i < steps.length - 1) {
            const nx = M + stepW * (i + 1) + stepW / 2;
            doc.moveTo(cx + 7, yLine).lineTo(nx - 7, yLine)
              .lineWidth(1.2).stroke(s.ms && steps[i + 1].ms ? "#94a3b8" : "#e2e8f0");
          }
          doc.circle(cx, yLine, 4.5)
            .lineWidth(1.5)
            .fillAndStroke(s.ms ? "#1e3a8a" : "#ffffff", s.ms ? "#1e3a8a" : "#cbd5e1");
          doc.fontSize(9).font("Helvetica-Bold").fillColor(s.ms ? "#0f172a" : "#94a3b8")
            .text(hourFmt(s.ms), cx - stepW / 2, y0 - 4, { width: stepW, align: "center", lineBreak: false });
          doc.fontSize(7.5).font("Helvetica").fillColor("#64748b")
            .text(s.label, cx - stepW / 2, yLine + 8, { width: stepW, align: "center", lineBreak: false });
        });
        doc.fillColor("#000000");
        doc.x = M;
        doc.y = yLine + 20;
      }
      if (!a.sinSeguimiento) {
        doc.fontSize(8).font("Helvetica").fillColor("#64748b").text(
          `Trayecto: ${diffMinutes(a.departedAtMs, a.arrivedAtPointMs)}   ·   Intervención: ${diffMinutes(a.arrivedAtPointMs, a.finishedAtMs)}   ·   Total: ${diffMinutes(a.departedAtMs, a.arrivedAtWorkshopMs)}`,
          M, doc.y, { width: contentW }
        );
        doc.fillColor("#000000");
      }

      // ── Mapa con la ruta real ──
      if (a.latitude != null && a.longitude != null) {
        try {
          const mapBuf = workshopCoords
            ? await buildRouteMapImage({ lat: a.latitude, lng: a.longitude }, workshopCoords)
            : await buildMapImage(a.latitude, a.longitude);
          if (mapBuf) {
            // Se muestra más pequeño que su resolución real (2x) para que quede nítido
            const mapW = 390;
            const mapH = workshopCoords ? Math.round(mapW * 300 / 480) : Math.round(mapW * 260 / 480);
            if (doc.y + mapH + 30 > 800) doc.addPage();
            sectionTitle("Ruta de la asistencia");
            doc.image(mapBuf, M + (contentW - mapW) / 2, doc.y, { fit: [mapW, mapH] });
            doc.y += mapH + 4;
            doc.fontSize(7.5).font("Helvetica").fillColor("#64748b")
              .text(workshopCoords
                ? "Pin rojo: punto de avería   ·   Pin verde: taller / salida furgoneta   ·   Línea azul: ruta seguida"
                : "Pin: punto de avería", M, doc.y);
            doc.fillColor("#000000");
          }
        } catch { /* sin mapa: las coordenadas ya están en la tarjeta de ubicación */ }
      }

      if (eventsResult.rows.length > 0) {
        sectionTitle("Historial de estados");
        for (const ev of eventsResult.rows) {
          if (doc.y > 790) doc.addPage();
          const label = STATUS_LABELS_PDF[ev.status] ?? ev.status;
          const by = ev.createdBy ? ` (${ev.createdBy})` : "";
          const note = ev.note ? ` – ${ev.note}` : "";
          doc
            .fontSize(8.5)
            .font("Helvetica")
            .fillColor("#334155")
            .text(`${formatDateEs(Number(ev.createdAtMs))}   ${label}${by}${note}`, M, doc.y, { width: contentW });
        }
        doc.fillColor("#000000");
      }

      // Photos
      const photos = filesResult.rows.filter((f: any) => f.kind !== "firma");
      const signature = filesResult.rows.find((f: any) => f.kind === "firma");

      if (a.observacionesReparacion) {
        sectionTitle("Trabajos realizados");
        doc.fontSize(9.5).font("Helvetica").fillColor("#0f172a")
          .text(a.observacionesReparacion, M, doc.y, { width: contentW, lineGap: 3 });
        doc.fillColor("#000000");
      }

      if (photos.length > 0) {
        const kindLabels: Record<string, string> = {
          matricula_camion: "Matrícula camión",
          matricula_remolque: "Matrícula remolque",
          foto_averia: "Avería (antes de reparar)",
          foto_extra: "Foto adicional",
          foto_reparacion: "Reparación finalizada",
          foto_or: "OR manual (técnico)",
          whatsapp_image: "Recibida por WhatsApp",
          whatsapp_video: "Vídeo WhatsApp",
          whatsapp_document: "Documento WhatsApp",
        };

        // Cuadrícula de 3 columnas × 4 filas (12 fotos por página): cada foto se
        // muestra entera, a su proporción original, centrada dentro de un marco uniforme
        const gap = 8;
        const cols = 3;
        const cellW = (contentW - gap * (cols - 1)) / cols;
        const thumbH = 150;
        const cellH = thumbH + 18;
        sectionTitle(`Fotografías (${photos.length})`);
        let col = 0;
        let rowY = doc.y;
        for (const photo of photos) {
          let buf: Buffer;
          try {
            buf = await fetchImageForPdf(photo.url);
          } catch { continue; }
          if (col === 0 && rowY + cellH > 800) {
            doc.addPage();
            rowY = doc.y;
          }
          const x0 = M + col * (cellW + gap);
          doc.fontSize(6.5).font("Helvetica-Bold").fillColor("#64748b")
            .text((kindLabels[photo.kind] ?? photo.kind).toUpperCase(), x0, rowY, { width: cellW, lineBreak: false });
          doc.fillColor("#000000");
          // Marco de la celda
          doc.roundedRect(x0, rowY + 10, cellW, thumbH, 3).lineWidth(0.8).stroke("#cbd5e1");
          try {
            doc.image(buf, x0 + 3, rowY + 13, {
              fit: [cellW - 6, thumbH - 6],
              align: "center",
              valign: "center",
            });
          } catch { /* imagen no soportada */ }
          col = (col + 1) % cols;
          if (col === 0) rowY += cellH;
        }
        doc.x = M;
        doc.y = col === 0 ? rowY : rowY + cellH;
      }

      // ── Anexo: WhatsApp (mensajes y audios), separado de los datos ──
      const audioRows = await db.query(
        `SELECT transcript, received_at FROM whatsapp_capture_messages
         WHERE job_id = $1 AND message_type = 'audio' AND transcript IS NOT NULL AND transcript <> ''
         ORDER BY received_at ASC`,
        [id]
      );
      if (waNotes.length > 0 || audioRows.rows.length > 0) {
        sectionTitle("Anexo · Conversación WhatsApp");
        if (waNotes.length > 0) {
          for (const line of waNotes) {
            if (doc.y > 790) doc.addPage();
            doc.fontSize(8.5).font("Helvetica").fillColor("#334155")
              .text(line, M, doc.y, { width: contentW, lineGap: 1 });
          }
          doc.fillColor("#000000");
        }
        for (const au of audioRows.rows) {
          if (doc.y > 770) doc.addPage();
          doc.moveDown(0.3);
          doc.fontSize(8.5).font("Helvetica-Bold").fillColor("#334155")
            .text(`Audio transcrito · ${formatDateEs(Number(au.received_at))}`, M, doc.y, { width: contentW });
          doc.fontSize(8.5).font("Helvetica").text(au.transcript, M + 10, doc.y, { width: contentW - 10 });
          doc.fillColor("#000000");
          doc.x = M;
        }
      }

      if (signature) {
        if (doc.y + 200 > 800) doc.addPage();
        sectionTitle("Firma del conductor");
        if (a.conductorNombre || a.conductorDni) {
          doc.fontSize(10).font("Helvetica-Bold").text(a.conductorNombre ?? "", M, doc.y);
          doc.fontSize(9).font("Helvetica").text(`DNI / NIE: ${a.conductorDni ?? "-"}`);
        }
        // Cuándo firmó: la hora en que se hizo en la tablet (si llegó sin
        // cobertura, la de llegada sería la de después).
        const firmadaMs = horaDeLaFirma(signature);
        if (firmadaMs) {
          doc.fontSize(9).font("Helvetica").text(`Firmado: ${formatDateEs(firmadaMs)}`, M, doc.y);
        }
        doc.moveDown(0.4);
        try {
          const buffer = await fetchImageForPdf(signature.url);
          doc.image(buffer, M, doc.y, { fit: [360, 130] });
        } catch {
          doc.fontSize(9).font("Helvetica").text(`[Firma no disponible]`);
        }
      }

      doc.end();
      const buffer = await finished;
      return { buffer, assistance: a };
}

app.get(
  "/api/roadside-assistances/:id/report.pdf",
  requireSupervisorRole,
  async (req, res) => {
    try {
      const id = Number(req.params.id);

      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "ID no válido" });
      }

      const { buffer } = await buildAssistanceReportPdfBuffer(id);

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `inline; filename="asistencia_${id}.pdf"`
      );
      res.send(buffer);
    } catch (error: any) {
      console.error("GET /api/roadside-assistances/:id/report.pdf error:", error);
      if (!res.headersSent) {
        const notFound = error?.message === "Asistencia no encontrada";
        res
          .status(notFound ? 404 : 500)
          .json({ error: notFound ? error.message : "Error generando informe PDF" });
      }
    }
  }
);

// ── Recorrido de una furgoneta en un periodo: lo comparten el PDF y el mapa ──
async function recorridoFurgoneta(objectno: string, fromMs: number, toMs: number, minStopSec: number) {
  const [trips, track] = await Promise.all([
    getWebfleetTrips(objectno, fromMs, toMs),
    getWebfleetTracks(objectno, fromMs, toMs).catch(() => [] as { lat: number; lng: number }[]),
  ]);
  // Los lugares conocidos (taller, base, clientes) dan nombre a salidas y llegadas.
  const lugares = await db
    .query(`SELECT nombre, lat, lng FROM roadside_known_places WHERE active = true`)
    .then((r) => r.rows.map((l: any) => ({ nombre: String(l.nombre), lat: Number(l.lat), lng: Number(l.lng) })))
    .catch(() => [] as LugarConocido[]);
  const movs = movimientosDeViajes(trips, { minParadaSec: minStopSec, lugares });
  const velMax = trips.reduce((m, t) => Math.max(m, Number(t.max_speed) || 0), 0);
  const resumen = {
    km: trips.reduce((s, t) => s + (t.distance || 0), 0) / 1000,
    conduccionSec: trips.reduce((s, t) => s + (t.duration || 0), 0),
    paradoSec: movs.reduce((s, m) => s + (m.paradoSec ?? 0), 0),
    primeraSalidaMs: trips.length ? new Date(trips[0].start_time).getTime() : null,
    ultimaLlegadaMs: trips.length ? new Date(trips[trips.length - 1].end_time).getTime() : null,
    velMaxKmh: velMax > 0 ? velMax : null,
    conductor: trips.find((t) => t.drivername)?.drivername || null,
  };
  return { trips, track, lugares, movs, resumen };
}

// ── Informe de seguimiento de furgoneta (recorrido + paradas, estilo Webfleet) ──
async function buildVehicleTrackingPdfBuffer(
  objectno: string,
  fromMs: number,
  toMs: number,
  opts: {
    minStopSec?: number; plate?: string | null; titleExtra?: string;
    /** Momentos con hora para el resumen (las fases de una OTF). */
    fases?: { etiqueta: string; ms: number | null }[];
  } = {}
): Promise<Buffer> {
  const minStopSec = opts.minStopSec ?? 180;
  const { trips, track, movs, resumen } = await recorridoFurgoneta(objectno, fromMs, toMs, minStopSec);
  const { km: totalKm, conduccionSec: driveSec, paradoSec: stoppedSec, primeraSalidaMs: firstStart, ultimaLlegadaMs: lastEnd } = resumen;
  const driver = resumen.conductor || "-";

  const doc = new PDFDocument({ margin: 40, size: "A4" });
  const chunks: Buffer[] = [];
  doc.on("data", (c) => chunks.push(c));
  const finished = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

  attachBrandedHeader(
    doc,
    "Seguimiento de furgoneta",
    `${opts.plate || objectno}${opts.titleExtra ? ` · ${opts.titleExtra}` : ""}`
  );
  doc.fontSize(10).font("Helvetica").fillColor("#64748b")
    .text(`${formatDateEs(fromMs)}  –  ${formatDateEs(toMs)}`, 40, doc.y, { align: "left" });
  doc.fillColor("#000000").moveDown(0.8);

  function row(label: string, value: string) {
    doc.fontSize(10).font("Helvetica-Bold").text(`${label} `, { continued: true, width: 180 });
    doc.font("Helvetica").text(value);
  }

  doc.fontSize(13).font("Helvetica-Bold").text("Resumen");
  doc.moveDown(0.3);
  row("Conductor:", driver);
  row("Km recorridos:", `${totalKm.toFixed(1)} km`);
  row("Tiempo en marcha:", fmtDuration(driveSec));
  row("Tiempo parado total:", fmtDuration(stoppedSec));
  row("Nº de movimientos:", String(movs.length));
  row("Primera salida:", firstStart ? formatDateEs(firstStart) : "-");
  row("Última llegada:", lastEnd ? formatDateEs(lastEnd) : "-");
  if (opts.fases?.length) {
    doc.moveDown(0.6);
    doc.fontSize(13).font("Helvetica-Bold").text("Fases");
    doc.moveDown(0.3);
    for (const f of opts.fases) row(`${f.etiqueta}:`, f.ms ? formatDateEs(f.ms) : "-");
  }

  // En el mapa, el número de cada movimiento en su lugar de llegada.
  const marcas = movs.map((m) => ({ n: m.n, lat: m.llegadaLat, lng: m.llegadaLng }));
  if (track.length > 0 || marcas.length > 0) {
    doc.moveDown(0.8);
    doc.fontSize(13).font("Helvetica-Bold").text("Recorrido");
    doc.moveDown(0.3);
    try {
      const mapBuf = await buildTrackMapImage(track, marcas);
      // Sin "align": pdfkit solo admite center/right y la izquierda ya es el
      // valor por defecto, así que la opción anterior no hacía nada.
      if (mapBuf) doc.image(mapBuf, { fit: [480, 380] as [number, number] });
    } catch { /* sin mapa */ }
  }

  // Una fila por movimiento: salida, viaje, llegada y tiempo parado.
  doc.addPage();
  doc.fontSize(13).font("Helvetica-Bold").fillColor("#000000").text("Movimientos", doc.page.margins.left, doc.y);
  doc.fontSize(8).font("Helvetica").fillColor("#64748b").text(
    `Hora y lugar de salida, tiempo de viaje y km, hora y lugar de llegada, y tiempo parado allí hasta la salida siguiente. ` +
    `Las paradas de menos de ${Math.round(minStopSec / 60)} min no cortan el movimiento: se indican como «paradas cortas».`
  );
  doc.fillColor("#000000").moveDown(0.5);
  dibujarMovimientos(doc, movs);

  doc.end();
  return finished;
}

// El mismo recorrido en datos, para el mapa interactivo (RecorridoFurgonetaPage).
app.get("/api/webfleet/vehicle/:objectno/recorrido", requireAdminRole, async (req, res) => {
  try {
    const objectno = String(req.params.objectno);
    const from = Number(req.query.from);
    const to = Number(req.query.to);
    const minStop = req.query.minStop ? Number(req.query.minStop) : 180;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 7 * 86_400_000) {
      return res.status(400).json({ error: "Parámetros from/to (ms) requeridos, como mucho 7 días" });
    }
    if (!Number.isFinite(minStop) || minStop < 0 || minStop > 7200) {
      return res.status(400).json({ error: "minStop fuera de rango" });
    }
    const vp = await db.query(
      `SELECT plate, name FROM roadside_vehicles WHERE "webfleetVehicleId" = $1 LIMIT 1`, [objectno]);
    const { track, lugares, movs, resumen } = await recorridoFurgoneta(objectno, from, to, minStop);
    res.json({
      objectno,
      matricula: vp.rows[0]?.plate ?? null,
      nombre: vp.rows[0]?.name ?? null,
      desdeMs: from,
      hastaMs: to,
      minParadaSec: minStop,
      resumen: { ...resumen, movimientos: movs.length },
      movimientos: movs.map((m) => ({
        ...m,
        salidaConocida: lugarConocido(m.salidaLat, m.salidaLng, lugares) !== null,
        llegadaConocida: lugarConocido(m.llegadaLat, m.llegadaLng, lugares) !== null,
      })),
      track: adelgazarTrack(track, 4000).map((p) => [p.lat, p.lng]),
    });
  } catch (error: any) {
    console.error("GET recorrido (vehicle) error:", error?.message || error);
    if (!res.headersSent) res.status(502).json({ error: "No se ha podido leer el recorrido de Webfleet" });
  }
});

// Por furgoneta + rango de fechas
app.get("/api/webfleet/vehicle/:objectno/tracking-report.pdf", requireAdminRole, async (req, res) => {
  try {
    const objectno = String(req.params.objectno);
    const from = Number(req.query.from);
    const to = Number(req.query.to);
    const minStop = req.query.minStop ? Number(req.query.minStop) : 180;
    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      return res.status(400).json({ error: "Parámetros from/to (ms) requeridos" });
    }
    const vp = await db.query(`SELECT plate FROM roadside_vehicles WHERE "webfleetVehicleId" = $1 LIMIT 1`, [objectno]);
    const buffer = await buildVehicleTrackingPdfBuffer(objectno, from, to, { minStopSec: minStop, plate: vp.rows[0]?.plate });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="seguimiento_${objectno}.pdf"`);
    res.send(buffer);
  } catch (error: any) {
    console.error("GET tracking-report.pdf (vehicle) error:", error);
    if (!res.headersSent) res.status(500).json({ error: error?.message || "Error generando informe" });
  }
});

/*
 * El nombre de una parada de la tablet: un lugar conocido a menos de 200 m
 * (taller, cliente...) o, si no, la dirección de OpenStreetMap. Nominatim pide
 * no pasar de una consulta por segundo: se espera entre una y otra, y a partir
 * de 15 paradas se dan las coordenadas.
 */
// Nombres ya buscados en Nominatim (por coordenada redondeada a ~10 m): volver a
// abrir el mismo informe no repite las consultas, que van a una por segundo.
const cacheNombresParada = new Map<string, string>();

async function nombresDeParadas(paradas: { lat: number; lng: number }[]): Promise<string[]> {
  const lugares = await db
    .query(`SELECT nombre, lat, lng FROM roadside_known_places WHERE active = true`)
    .then((r) => r.rows)
    .catch(() => [] as any[]);
  const nombres: string[] = [];
  let consultas = 0;
  for (const p of paradas) {
    const conocido = lugares.find(
      (l: any) => haversineDistanceM(p.lat, p.lng, Number(l.lat), Number(l.lng)) <= 200
    );
    if (conocido) {
      nombres.push(String(conocido.nombre));
      continue;
    }
    const coords = `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
    const clave = `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
    const guardado = cacheNombresParada.get(clave);
    if (guardado) {
      nombres.push(guardado);
      continue;
    }
    // Pocas consultas y cortas: el informe tardaba más de un minuto en salir.
    if (consultas >= 8) {
      nombres.push(coords);
      continue;
    }
    if (consultas > 0) await new Promise((r) => setTimeout(r, 1100));
    consultas++;
    try {
      const resp = await fetch(
        `https://nominatim.openstreetmap.org/reverse?lat=${p.lat}&lon=${p.lng}&format=json&zoom=17`,
        { headers: { "User-Agent": "sea-tarragona-app/1.0" }, signal: AbortSignal.timeout(3000) }
      );
      const data: any = resp.ok ? await resp.json() : null;
      // La dirección entera es larguísima («…, Tarragonès, Tarragona,
      // Catalunya, 43006, España»): con las tres primeras partes basta.
      const corto = String(data?.display_name ?? "").split(",").slice(0, 3).join(",").trim();
      if (corto) {
        if (cacheNombresParada.size > 5000) cacheNombresParada.clear();
        cacheNombresParada.set(clave, corto);
      }
      nombres.push(corto || coords);
    } catch {
      nombres.push(coords);
    }
  }
  return nombres;
}

async function buildTabletTrackingPdfBuffer(
  techName: string,
  fromMs: number,
  toMs: number,
  opts: { minStopSec?: number; titleExtra?: string; puntos?: PuntoRecorrido[] } = {}
): Promise<Buffer> {
  const puntos = opts.puntos ?? (await rastroTablet(techName, fromMs, toMs));
  const r = analizarRecorrido(puntos, { minParadaSec: opts.minStopSec ?? 180 });
  const nombres = await nombresDeParadas(r.paradas);

  const doc = new PDFDocument({ margin: 40, size: "A4" });
  const chunks: Buffer[] = [];
  doc.on("data", (c) => chunks.push(c));
  const finished = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

  attachBrandedHeader(
    doc,
    "Recorrido de la tablet",
    `${techName}${opts.titleExtra ? ` · ${opts.titleExtra}` : ""}`
  );
  doc.fontSize(10).font("Helvetica").fillColor("#64748b")
    .text(`${formatDateEs(fromMs)}  –  ${formatDateEs(toMs)}`, 40, doc.y, { align: "left" });
  doc.fillColor("#000000").moveDown(0.8);

  function row(label: string, value: string) {
    doc.fontSize(10).font("Helvetica-Bold").text(`${label} `, { continued: true, width: 180 });
    doc.font("Helvetica").text(value);
  }

  doc.fontSize(13).font("Helvetica-Bold").text("Resumen");
  doc.moveDown(0.3);
  row("Operario:", techName);
  row("Km recorridos:", `${r.km.toFixed(1)} km`);
  row("Tiempo en marcha:", fmtDuration(r.enMarchaSec));
  row("Tiempo parado total:", fmtDuration(r.paradoSec));
  row("Nº de paradas:", String(r.paradas.length));
  row("Primera salida:", r.primeraSalidaMs ? formatDateEs(r.primeraSalidaMs) : "-");
  row("Última llegada:", r.ultimaLlegadaMs ? formatDateEs(r.ultimaLlegadaMs) : "-");
  row("Posiciones GPS:", String(puntos.length));
  doc.moveDown(0.3);
  doc.fontSize(8).font("Helvetica").fillColor("#64748b").text(
    "Calculado con el GPS de la tablet del operario (una posición por minuto, cada 30 s durante una asistencia). " +
    "Los km son aproximados: los de la furgoneta los da Webfleet."
  );
  doc.fillColor("#000000");

  if (r.track.length > 0) {
    doc.moveDown(0.8);
    doc.fontSize(13).font("Helvetica-Bold").text("Recorrido");
    doc.moveDown(0.3);
    try {
      const mapBuf = await buildTrackMapImage(r.track, r.paradas);
      if (mapBuf) doc.image(mapBuf, { fit: [480, 380] as [number, number] });
    } catch { /* sin mapa */ }
  }

  doc.moveDown(0.8);
  doc.fontSize(13).font("Helvetica-Bold").text("Paradas");
  doc.moveDown(0.3);
  if (r.paradas.length === 0) {
    doc.fontSize(10).font("Helvetica").text(
      puntos.length === 0
        ? "La tablet no mandó ninguna posición en el periodo."
        : "Sin paradas registradas en el periodo."
    );
  } else {
    r.paradas.forEach((p, k) => {
      doc.fontSize(10).font("Helvetica-Bold").text(`${p.n}. ${nombres[k]}`);
      doc.fontSize(9).font("Helvetica").text(
        `   Llegada: ${formatDateEs(p.llegadaMs)}  ·  Salida: ${formatDateEs(p.salidaMs)}  ·  Parado: ${fmtDuration(p.duracionSec)}`
      );
      doc.moveDown(0.2);
    });
  }

  doc.moveDown(0.6);
  doc.fontSize(13).font("Helvetica-Bold").text("Trayectos");
  doc.moveDown(0.3);
  if (r.trayectos.length === 0) {
    doc.fontSize(10).font("Helvetica").text("Sin trayectos en el periodo.");
  } else {
    for (const t of r.trayectos) {
      doc.fontSize(9).font("Helvetica").text(
        `${formatDateEs(t.inicioMs)} → ${formatDateEs(t.finMs)}  ·  ${t.km.toFixed(1)} km  ·  ` +
        `${fmtDuration(t.duracionSec)}  ·  máx ${t.maxKmh ?? "-"} km/h`
      );
    }
  }

  doc.end();
  return finished;
}

// Recorrido de la tablet de un operario, por rango de fechas (como el de la furgoneta).
app.get("/api/tablets/:techName/recorrido.pdf", requireAdminRole, async (req, res) => {
  try {
    const techName = String(req.params.techName);
    const from = Number(req.query.from);
    const to = Number(req.query.to);
    const minStop = req.query.minStop ? Number(req.query.minStop) : 180;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
      return res.status(400).json({ error: "Parámetros from/to (ms) requeridos" });
    }
    const buffer = await buildTabletTrackingPdfBuffer(techName, from, to, { minStopSec: minStop });
    const nombreFichero = techName.normalize("NFD").replace(/[^\w-]+/g, "_");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="recorrido_tablet_${nombreFichero}.pdf"`);
    res.send(buffer);
  } catch (error: any) {
    console.error("GET /api/tablets/:techName/recorrido.pdf error:", error);
    if (!res.headersSent) res.status(500).json({ error: error?.message || "Error generando informe" });
  }
});

/*
 * El recorrido de la tablet del operario durante una asistencia: el mismo
 * periodo que el de la furgoneta (salida → llegada al taller, o ahora).
 * Junta el rastro de la asistencia, que existe desde siempre, con el rastro
 * general de la tablet, que es más nuevo pero también cubre los ratos en que
 * la tablet mandaba a la ruta general (asistencia puesta en camino desde el
 * panel, por ejemplo).
 */
app.get("/api/roadside-assistances/:id/tablet-report.pdf", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    const r = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1 LIMIT 1`, [id]);
    if (r.rows.length === 0) return res.status(404).json({ error: "Asistencia no encontrada" });
    const a = normalizeRoadsideAssistanceRow(r.rows[0]);
    if (!a.assignedTechName) return res.status(400).json({ error: "La asistencia no tiene operario asignado" });

    const fromMs = a.departedAtMs || a.assignedAtMs || a.createdAtMs;
    const toMs = a.arrivedAtWorkshopMs || a.cancelledAtMs || a.finishedAtMs || Date.now();
    const deLaAsistencia = await db.query(
      `SELECT lat, lng, "ts", "accuracyM", "speedKmh" FROM roadside_operator_track
        WHERE "assistanceId" = $1 ORDER BY "ts"`,
      [id]
    );
    const puntos = unirPuntos(
      deLaAsistencia.rows.map((p: any) => ({
        lat: Number(p.lat),
        lng: Number(p.lng),
        atMs: Number(p.ts),
        accuracyM: p.accuracyM != null ? Number(p.accuracyM) : null,
        speedKmh: p.speedKmh != null ? Number(p.speedKmh) : null,
      })),
      await rastroTablet(a.assignedTechName, fromMs, toMs)
    );
    const buffer = await buildTabletTrackingPdfBuffer(a.assignedTechName, fromMs, toMs, {
      titleExtra: `Asistencia #${a.id}`,
      puntos,
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="recorrido_tablet_asistencia_${id}.pdf"`);
    res.send(buffer);
  } catch (error: any) {
    console.error("GET tablet-report.pdf (asistencia) error:", error);
    if (!res.headersSent) res.status(500).json({ error: error?.message || "Error generando informe" });
  }
});

// Por asistencia (recorrido durante la asistencia: salida → llegada al taller o ahora)
// Movimientos y paradas de la furgoneta durante la asistencia, para verlos en
// pantalla (mapa + línea de tiempo). Misma ventana y mismo mínimo de parada
// que el PDF de seguimiento de abajo, para que digan lo mismo.
app.get("/api/roadside-assistances/:id/movimientos", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    const r = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1 LIMIT 1`, [id]);
    if (r.rows.length === 0) return res.status(404).json({ error: "Asistencia no encontrada" });
    const a = normalizeRoadsideAssistanceRow(r.rows[0]);
    const hitos = hitosDeAsistencia(a as any);
    if (!a.webfleetVehicleId) {
      return res.json({ disponible: false, motivo: "La asistencia no tiene furgoneta Webfleet asignada", hitos });
    }
    const { desdeMs, hastaMs } = ventanaDeAsistencia(a);
    const [trips, track] = await Promise.all([
      getWebfleetTrips(a.webfleetVehicleId, desdeMs, hastaMs),
      getWebfleetTracks(a.webfleetVehicleId, desdeMs, hastaMs).catch(() => [] as { lat: number; lng: number }[]),
    ]);
    const tramos = lineaDeTiempo(trips, hitos);
    // Un mapa con miles de puntos pesa; uno de cada N basta para dibujar la línea.
    const paso = Math.max(1, Math.ceil(track.length / 1500));
    res.json({
      disponible: true,
      vehiculo: a.assignedVehicleName || a.webfleetVehicleId,
      desdeMs,
      hastaMs,
      resumen: resumenMovimientos(tramos),
      tramos,
      hitos,
      track: track.filter((_, i) => i % paso === 0 || i === track.length - 1).map((p) => [p.lat, p.lng]),
    });
  } catch (error: any) {
    console.error("GET movimientos asistencia error:", error);
    res.status(502).json({ error: error?.message || "No se pudieron leer los movimientos de Webfleet" });
  }
});

app.get("/api/roadside-assistances/:id/tracking-report.pdf", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no válido" });
    const r = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1 LIMIT 1`, [id]);
    if (r.rows.length === 0) return res.status(404).json({ error: "Asistencia no encontrada" });
    const a = normalizeRoadsideAssistanceRow(r.rows[0]);
    if (!a.webfleetVehicleId) return res.status(400).json({ error: "La asistencia no tiene furgoneta Webfleet asignada" });

    const fromMs = a.departedAtMs || a.assignedAtMs || a.createdAtMs;
    const toMs = a.arrivedAtWorkshopMs || a.finishedAtMs || Date.now();
    const buffer = await buildVehicleTrackingPdfBuffer(a.webfleetVehicleId, fromMs, toMs, {
      plate: a.assignedVehicleName || a.webfleetVehicleId,
      titleExtra: `Asistencia #${a.id}`,
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="seguimiento_asistencia_${id}.pdf"`);
    res.send(buffer);
  } catch (error: any) {
    console.error("GET tracking-report.pdf (asistencia) error:", error);
    if (!res.headersSent) res.status(500).json({ error: error?.message || "Error generando informe" });
  }
});


app.post(
  "/api/roadside-assistances/:id/send-report",
  requireSupervisorRole,
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      const channels: string[] = Array.isArray(req.body?.channels) ? req.body.channels : [];
      const email = String(req.body?.email || "").trim();

      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "ID no válido" });
      }

      if (channels.length === 0) {
        return res.status(400).json({ error: "Selecciona al menos un canal de envío" });
      }

      if (channels.includes("email") && !email) {
        return res.status(400).json({ error: "Indica un email de destino" });
      }

      const { buffer, assistance } = await buildAssistanceReportPdfBuffer(id);

      const result: { whatsapp?: string; email?: string } = {};

      if (channels.includes("whatsapp")) {
        const customerPhone = String(assistance.customerPhone || "").trim();
        if (!customerPhone) {
          result.whatsapp = "skipped: sin teléfono";
        } else if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) {
          result.whatsapp = "skipped: Twilio no configurado";
        } else {
          try {
            const storagePath = `roadside/${id}/informe_${Date.now()}.pdf`;
            const { error: uploadError } = await supabase.storage
              .from(SUPABASE_ROADSIDE_BUCKET)
              .upload(storagePath, buffer, {
                contentType: "application/pdf",
                upsert: false,
              });
            if (uploadError) throw new Error(uploadError.message);

            const { data: publicData } = supabase.storage
              .from(SUPABASE_ROADSIDE_BUCKET)
              .getPublicUrl(storagePath);

            await twilioClient.messages.create({
              from: getWhatsAppFromNumber(),
              to: `whatsapp:${normalizeSpanishPhone(customerPhone)}`,
              body: `Hola ${assistance.customerName || "cliente"}, adjuntamos el informe de tu asistencia de Mobilink.`,
              mediaUrl: [publicData.publicUrl],
            });
            result.whatsapp = "sent";
          } catch (err: any) {
            console.error("send-report whatsapp error:", err.message);
            result.whatsapp = `error: ${err.message}`;
          }
        }
      }

      if (channels.includes("email")) {
        const transport = getMailTransport();
        if (!transport) {
          result.email = "skipped: SMTP no configurado";
        } else {
          try {
            await transport.sendMail({
              from: process.env.SMTP_FROM || process.env.SMTP_USER,
              to: email,
              subject: `Informe de asistencia Mobilink #${id}`,
              text: `Hola ${assistance.customerName || "cliente"}, adjuntamos el informe de tu asistencia.`,
              attachments: [
                { filename: `asistencia_${id}.pdf`, content: buffer, contentType: "application/pdf" },
              ],
            });
            result.email = "sent";
          } catch (err: any) {
            console.error("send-report email error:", err.message);
            result.email = `error: ${err.message}`;
          }
        }
      }

      res.json({ ok: true, result });
    } catch (error: any) {
      console.error("POST /api/roadside-assistances/:id/send-report error:", error);
      res.status(500).json({ error: "Error enviando informe" });
    }
  }
);

/* =========================================================
   BACK OFFICE
========================================================= */

app.get(
  "/api/roadside-assistances/:id/backoffice",
  requireSupervisorRole,
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!id) return res.status(400).json({ error: "ID inválido" });
      const result = await db.query(
        `SELECT * FROM roadside_backoffice WHERE "assistanceId" = $1`,
        [id]
      );
      return res.json(result.rows[0] ?? null);
    } catch (error) {
      console.error("GET backoffice error:", error);
      return res.status(500).json({ error: "Error obteniendo back office" });
    }
  }
);

// ¿Tiene el back office algún dato relevante? (para no crear filas vacías al crear asistencia)
function backofficeHasData(b: any): boolean {
  if (!b || typeof b !== "object") return false;
  for (const [k, v] of Object.entries(b)) {
    if (v == null) continue;
    if (Array.isArray(v)) { if (v.length > 0) return true; continue; }
    if (typeof v === "string") { if (v.trim() !== "") return true; continue; }
    if (typeof v === "boolean") { if (k !== "facturable" && v) return true; continue; }
    if (typeof v === "number") return true;
  }
  return false;
}

async function upsertBackoffice(id: number, b: any) {
  const now = Date.now();
  const existing = await db.query(
    `SELECT id FROM roadside_backoffice WHERE "assistanceId" = $1`,
    [id]
  );
  if (existing.rows.length === 0) {
    const result = await db.query(
      `INSERT INTO roadside_backoffice (
        "assistanceId",
        "solicitanteNombre","solicitanteTelefono","solicitanteWhatsapp","solicitanteEmail",
        "conductorTelefono",
        "responsableNombre","responsableTelefono","responsableCargo",
        "autorizadorNombre","autorizadorTelefono","autorizadorCargo",
        "empresaSolicitanteNombre","empresaSolicitanteTelefono","empresaSolicitanteEmail",
        "empresaServicioNombre","empresaServicioCif","empresaServicioTelefono",
        "empresaFacturacionNombre","empresaFacturacionCif","empresaFacturacionEmail",
        "expedienteExterno","referenciaCliente","referenciaAutorizacion",
        "tiposAsistencia","tipoVehiculo","estadoVehiculo","ubicacionIncidencia",
        marca,modelo,color,vin,kilometraje,
        "medidaNeumatico","ejeAfectado","posicionRueda","vehiculoCargado",mercancia,adr,
        facturable,"pendienteAutorizacion",garantia,interna,"importeAcordado","observacionesFacturacion",
        "createdAtMs","updatedAtMs"
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44,$45,$46
      ) RETURNING *`,
      [
        id,
        b.solicitanteNombre ?? null, b.solicitanteTelefono ?? null, b.solicitanteWhatsapp ?? null, b.solicitanteEmail ?? null,
        b.conductorTelefono ?? null,
        b.responsableNombre ?? null, b.responsableTelefono ?? null, b.responsableCargo ?? null,
        b.autorizadorNombre ?? null, b.autorizadorTelefono ?? null, b.autorizadorCargo ?? null,
        b.empresaSolicitanteNombre ?? null, b.empresaSolicitanteTelefono ?? null, b.empresaSolicitanteEmail ?? null,
        b.empresaServicioNombre ?? null, b.empresaServicioCif ?? null, b.empresaServicioTelefono ?? null,
        b.empresaFacturacionNombre ?? null, b.empresaFacturacionCif ?? null, b.empresaFacturacionEmail ?? null,
        b.expedienteExterno ?? null, b.referenciaCliente ?? null, b.referenciaAutorizacion ?? null,
        b.tiposAsistencia ? JSON.stringify(b.tiposAsistencia) : null,
        b.tipoVehiculo ?? null, b.estadoVehiculo ?? null, b.ubicacionIncidencia ?? null,
        b.marca ?? null, b.modelo ?? null, b.color ?? null, b.vin ?? null,
        b.kilometraje != null && b.kilometraje !== "" ? Number(b.kilometraje) : null,
        b.medidaNeumatico ?? null, b.ejeAfectado ?? null, b.posicionRueda ?? null,
        b.vehiculoCargado ?? null, b.mercancia ?? null, b.adr ?? null,
        b.facturable ?? true, b.pendienteAutorizacion ?? false, b.garantia ?? false, b.interna ?? false,
        b.importeAcordado != null && b.importeAcordado !== "" ? Number(b.importeAcordado) : null,
        b.observacionesFacturacion ?? null,
        now, now,
      ]
    );
    return result.rows[0];
  }
  const result = await db.query(
    `UPDATE roadside_backoffice SET
      "solicitanteNombre"=$2,"solicitanteTelefono"=$3,"solicitanteWhatsapp"=$4,"solicitanteEmail"=$5,
      "conductorTelefono"=$6,
      "responsableNombre"=$7,"responsableTelefono"=$8,"responsableCargo"=$9,
      "autorizadorNombre"=$10,"autorizadorTelefono"=$11,"autorizadorCargo"=$12,
      "empresaSolicitanteNombre"=$13,"empresaSolicitanteTelefono"=$14,"empresaSolicitanteEmail"=$15,
      "empresaServicioNombre"=$16,"empresaServicioCif"=$17,"empresaServicioTelefono"=$18,
      "empresaFacturacionNombre"=$19,"empresaFacturacionCif"=$20,"empresaFacturacionEmail"=$21,
      "expedienteExterno"=$22,"referenciaCliente"=$23,"referenciaAutorizacion"=$24,
      "tiposAsistencia"=$25,"tipoVehiculo"=$26,"estadoVehiculo"=$27,"ubicacionIncidencia"=$28,
      marca=$29,modelo=$30,color=$31,vin=$32,kilometraje=$33,
      "medidaNeumatico"=$34,"ejeAfectado"=$35,"posicionRueda"=$36,"vehiculoCargado"=$37,mercancia=$38,adr=$39,
      facturable=$40,"pendienteAutorizacion"=$41,garantia=$42,interna=$43,"importeAcordado"=$44,"observacionesFacturacion"=$45,
      "updatedAtMs"=$46
    WHERE "assistanceId"=$1 RETURNING *`,
    [
      id,
      b.solicitanteNombre ?? null, b.solicitanteTelefono ?? null, b.solicitanteWhatsapp ?? null, b.solicitanteEmail ?? null,
      b.conductorTelefono ?? null,
      b.responsableNombre ?? null, b.responsableTelefono ?? null, b.responsableCargo ?? null,
      b.autorizadorNombre ?? null, b.autorizadorTelefono ?? null, b.autorizadorCargo ?? null,
      b.empresaSolicitanteNombre ?? null, b.empresaSolicitanteTelefono ?? null, b.empresaSolicitanteEmail ?? null,
      b.empresaServicioNombre ?? null, b.empresaServicioCif ?? null, b.empresaServicioTelefono ?? null,
      b.empresaFacturacionNombre ?? null, b.empresaFacturacionCif ?? null, b.empresaFacturacionEmail ?? null,
      b.expedienteExterno ?? null, b.referenciaCliente ?? null, b.referenciaAutorizacion ?? null,
      b.tiposAsistencia ? JSON.stringify(b.tiposAsistencia) : null,
      b.tipoVehiculo ?? null, b.estadoVehiculo ?? null, b.ubicacionIncidencia ?? null,
      b.marca ?? null, b.modelo ?? null, b.color ?? null, b.vin ?? null,
      b.kilometraje != null && b.kilometraje !== "" ? Number(b.kilometraje) : null,
      b.medidaNeumatico ?? null, b.ejeAfectado ?? null, b.posicionRueda ?? null,
      b.vehiculoCargado ?? null, b.mercancia ?? null, b.adr ?? null,
      b.facturable ?? true, b.pendienteAutorizacion ?? false, b.garantia ?? false, b.interna ?? false,
      b.importeAcordado != null && b.importeAcordado !== "" ? Number(b.importeAcordado) : null,
      b.observacionesFacturacion ?? null,
      now,
    ]
  );
  return result.rows[0];
}

app.put(
  "/api/roadside-assistances/:id/backoffice",
  requireSupervisorRole,
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!id) return res.status(400).json({ error: "ID inválido" });
      const saved = await upsertBackoffice(id, req.body);
      return res.json(saved);
    } catch (error) {
      console.error("PUT backoffice error:", error);
      return res.status(500).json({ error: "Error guardando back office" });
    }
  }
);

// ── Extracción por IA para el back office ──
// Recibe texto pegado (conversación WhatsApp, email…) y/o imágenes (capturas,
// data URLs base64) y devuelve un BackofficeData parcial con los campos que la
// IA logre deducir. No inventa: deja fuera lo que no aparezca.
app.post(
  "/api/roadside-backoffice/ai-extract",
  requireSupervisorRole,
  async (req, res) => {
    try {
      const text = String(req.body?.text ?? "").trim();
      const images: string[] = Array.isArray(req.body?.images)
        ? req.body.images.filter((u: any) => typeof u === "string" && u.startsWith("data:image"))
        : [];
      if (!text && images.length === 0) {
        return res.status(400).json({ error: "Aporta texto o al menos una imagen" });
      }
      if (!process.env.OPENAI_API_KEY) {
        return res.status(503).json({ error: "OPENAI_API_KEY no configurada" });
      }

      // El prompt vive en core/ai.ts: lo comparten el back office de Assist
      // y el de Central Pro, que rellenan exactamente los mismos campos.
      const systemPrompt = AI_BACKOFFICE_PROMPT;

      type ContentPart =
        | { type: "text"; text: string }
        | { type: "image_url"; image_url: { url: string; detail: "auto" } };
      const userContent: ContentPart[] = [
        { type: "text", text: text || "(sin texto, analiza las imágenes)" },
        ...images.map((url) => ({
          type: "image_url" as const,
          image_url: { url, detail: "auto" as const },
        })),
      ];

      const rIa = await pedirIA({
        operacion: "assist.backoffice-extract",
        proposito: "asistente",
        prompt: `${systemPrompt}\n\n${text || "(sin texto: analiza las imágenes)"}`,
        imagenes: images.map((url: string) => ({ url })),
        temperatura: 0.1,
        maxTokens: 4000,
      });
      const rawOut = rIa.texto || "{}";
      const cleaned = rawOut.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
      let parsed: Record<string, any> = {};
      try { parsed = JSON.parse(cleaned); } catch { parsed = {}; }

      return res.json({ data: parsed });
    } catch (error) {
      console.error("POST /api/roadside-backoffice/ai-extract error:", error);
      return res.status(500).json({ error: "Error analizando con IA" });
    }
  }
);

/* ── Companies ── */

/* =========================================================
   SUBCONTRATACIÓN — proveedores, sus talleres, contactos y
   clientes de facturación, desde el panel de Mobilink Assist.

   Las tablas son LAS MISMAS que usa Connect Pro
   (connect_provider_companies, connect_workshops,
   connect_workshop_contacts, connect_clients). Aquí no se
   copia ni un dato: lo único que cambia es la puerta de
   entrada, porque el panel de Assist se autentica con su
   propio rol y Connect con sesión de Supabase. Dos puertas,
   un solo almacén — duplicar las tablas habría creado dos
   verdades sobre el mismo taller.
   ========================================================= */

/**
 * Valida un email. Devuelve el mensaje de error, o null si vale o si viene
 * vacío: no todos los contactos tienen correo, pero uno mal escrito no falla
 * hasta que hace falta mandar el aviso, que es el peor momento posible.
 */
function emailNoValido(valor: unknown): string | null {
  const email = String(valor ?? "").trim();
  if (!email) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? null : `El email "${email}" no es válido`;
}

/** Lista de proveedores. Con `q` busca por lo que uno tiene a mano. */
app.get("/api/proveedores", requireSupervisorRole, async (req, res) => {
  try {
    const q = String(req.query.q ?? "").trim();
    const r = await db.query(
      `SELECT pc.*,
              (SELECT COUNT(*)::int FROM connect_workshops w
                WHERE w."providerCompanyId" = pc.id) AS talleres,
              m.system AS "erpSystem", m.external_code AS "erpCode",
              COALESCE(m.sync_status, 'not_synced') AS "erpSyncStatus",
              m.last_sync_at_ms AS "erpLastSyncAtMs", m.last_sync_error AS "erpLastSyncError"
         FROM connect_provider_companies pc
         LEFT JOIN LATERAL (
           SELECT * FROM integration_mappings im
            WHERE im.entity_type = 'provider' AND im.mobilink_id = pc.id::text
            ORDER BY im.updated_at_ms DESC LIMIT 1
         ) m ON true
        WHERE pc."deletedAtMs" IS NULL
          AND ($1 = '' OR pc.name ILIKE '%' || $1 || '%'
                       OR pc."legalName" ILIKE '%' || $1 || '%'
                       OR pc."commercialName" ILIKE '%' || $1 || '%'
                       OR pc."taxId" ILIKE '%' || $1 || '%'
                       OR pc.city ILIKE '%' || $1 || '%'
                       OR pc.province ILIKE '%' || $1 || '%'
                       OR pc."contactPhone" ILIKE '%' || $1 || '%')
        ORDER BY pc.name`,
      [q],
    );
    res.json({ data: r.rows });
  } catch (e: any) {
    console.error("GET /api/proveedores error:", e?.message);
    res.status(500).json({ error: "Error listando proveedores" });
  }
});

app.get("/api/proveedores/:id", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Id no válido" });
    const r = await db.query(
      `SELECT * FROM connect_provider_companies WHERE id = $1 AND "deletedAtMs" IS NULL`, [id]);
    if (!r.rows[0]) return res.status(404).json({ error: "Proveedor no encontrado" });
    const talleres = await db.query(
      `SELECT * FROM connect_workshops WHERE "providerCompanyId" = $1 ORDER BY name`, [id]);
    const contactos = await db.query(
      `SELECT * FROM connect_workshop_contacts
        WHERE "ownerType" = 'provider' AND "ownerId" = $1
        ORDER BY "isPrimary" DESC, active DESC, name`, [id]);
    res.json({ proveedor: r.rows[0], talleres: talleres.rows, contactos: contactos.rows });
  } catch (e: any) {
    console.error("GET /api/proveedores/:id error:", e?.message);
    res.status(500).json({ error: "Error cargando el proveedor" });
  }
});

app.post("/api/proveedores", requireAdminRole, async (req, res) => {
  try {
    const b = req.body ?? {};
    const name = String(b.name ?? "").trim();
    if (!name) return res.status(422).json({ error: "El nombre es obligatorio" });
    const emailMal = emailNoValido(b.contactEmail);
    if (emailMal) return res.status(422).json({ error: emailMal });
    // Aviso, no bloqueo: dos empresas del grupo pueden compartir CIF en los
    // datos viejos, y negarse a darlas de alta pararía el trabajo.
    const now = Date.now();
    const r = await db.query(
      `INSERT INTO connect_provider_companies
         (uuid, name, "legalName", "commercialName", "taxId", address, "postalCode", city,
          province, country, web, "contactEmail", "contactPhone", "billingEmail",
          "paymentTerms", "paymentMethod", notes, "createdAtMs", "updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18)
       RETURNING *`,
      [crypto.randomUUID(), name, b.legalName ?? null, b.commercialName ?? null, b.taxId ?? null,
       b.address ?? null, b.postalCode ?? null, b.city ?? null, b.province ?? null,
       b.country ?? null, b.web ?? null, b.contactEmail ?? null, b.contactPhone ?? null,
       b.billingEmail ?? null, b.paymentTerms ?? null, b.paymentMethod ?? null, b.notes ?? null, now],
    );
    res.status(201).json(r.rows[0]);
  } catch (e: any) {
    console.error("POST /api/proveedores error:", e?.message);
    res.status(500).json({ error: "Error creando el proveedor" });
  }
});

app.patch("/api/proveedores/:id", requireAdminRole, async (req, res) => {
  try {
    const b = req.body ?? {};
    const emailMal = emailNoValido(b.contactEmail) ?? emailNoValido(b.billingEmail);
    if (emailMal) return res.status(422).json({ error: emailMal });
    const r = await db.query(
      `UPDATE connect_provider_companies SET
         name = COALESCE($2, name), "legalName" = COALESCE($3, "legalName"),
         "commercialName" = COALESCE($4, "commercialName"), "taxId" = COALESCE($5, "taxId"),
         address = COALESCE($6, address), "postalCode" = COALESCE($7, "postalCode"),
         city = COALESCE($8, city), province = COALESCE($9, province),
         country = COALESCE($10, country), web = COALESCE($11, web),
         "contactEmail" = COALESCE($12, "contactEmail"), "contactPhone" = COALESCE($13, "contactPhone"),
         "billingEmail" = COALESCE($14, "billingEmail"),
         "paymentTerms" = COALESCE($15, "paymentTerms"), "paymentMethod" = COALESCE($16, "paymentMethod"),
         status = COALESCE($17, status), notes = COALESCE($18, notes),
         "updatedAtMs" = $19
       WHERE id = $1 AND "deletedAtMs" IS NULL RETURNING *`,
      [Number(req.params.id), b.name ?? null, b.legalName ?? null, b.commercialName ?? null,
       b.taxId ?? null, b.address ?? null, b.postalCode ?? null, b.city ?? null, b.province ?? null,
       b.country ?? null, b.web ?? null, b.contactEmail ?? null, b.contactPhone ?? null,
       b.billingEmail ?? null, b.paymentTerms ?? null, b.paymentMethod ?? null,
       b.status ?? null, b.notes ?? null, Date.now()],
    );
    if (!r.rows[0]) return res.status(404).json({ error: "Proveedor no encontrado" });
    res.json(r.rows[0]);
  } catch (e: any) {
    console.error("PATCH /api/proveedores/:id error:", e?.message);
    res.status(500).json({ error: "Error guardando el proveedor" });
  }
});

/**
 * Listas de la ficha del taller (provincias, códigos postales, tipos de
 * vehículo): el panel las manda separadas por comas y se guardan como JSON.
 * `null` cuando no viene nada, para que el COALESCE conserve lo que había;
 * cadena vacía sí es una orden de vaciarla.
 */
function listaComoJson(valor: unknown): string | null {
  if (valor == null) return null;
  if (Array.isArray(valor)) return JSON.stringify(valor.map((v) => String(v).trim()).filter(Boolean));
  const texto = String(valor).trim();
  if (!texto) return "[]";
  return JSON.stringify(texto.split(",").map((v) => v.trim()).filter(Boolean));
}

/** Talleres/centros de un proveedor. */
app.get("/api/proveedores/:id/talleres", requireSupervisorRole, async (req, res) => {
  try {
    const soloActivos = String(req.query.soloActivos ?? "") === "true";
    const r = await db.query(
      `SELECT * FROM connect_workshops
        WHERE "providerCompanyId" = $1 AND ($2 = false OR active = true)
        ORDER BY name`,
      [Number(req.params.id), soloActivos],
    );
    res.json({ data: r.rows });
  } catch (e: any) {
    console.error("GET /api/proveedores/:id/talleres error:", e?.message);
    res.status(500).json({ error: "Error listando los talleres" });
  }
});

app.post("/api/proveedores/:id/talleres", requireAdminRole, async (req, res) => {
  try {
    const providerId = Number(req.params.id);
    const b = req.body ?? {};
    const name = String(b.name ?? "").trim();
    if (!name) return res.status(422).json({ error: "El nombre del taller es obligatorio" });
    const prov = await db.query(
      `SELECT status FROM connect_provider_companies WHERE id = $1 AND "deletedAtMs" IS NULL`, [providerId]);
    if (!prov.rows[0]) return res.status(404).json({ error: "El proveedor no existe" });
    const emailMal = emailNoValido(b.email) ?? emailNoValido(b.assistanceEmail);
    if (emailMal) return res.status(422).json({ error: emailMal });
    const now = Date.now();
    // Latitud y longitud son obligatorias en la tabla (la red busca por
    // cercanía); sin coordenadas se guarda en 0,0 y se corrige al geocodificar.
    const r = await db.query(
      `INSERT INTO connect_workshops
         ("providerCompanyId", name, phone, latitude, longitude, address, "postalCode",
          city, province, country, email, "assistanceEmail", "adminEmail", "billingEmail",
          "deliveryNoteEmail", "emergencyPhone", "openingHours", "open24h", active,
          "integrationType", "networkParticipation", notes, "createdAtMs", "updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,
               'external', false, $20, $21, $21)
       RETURNING *`,
      [providerId, name, b.phone ?? null,
       Number.isFinite(Number(b.latitude)) ? Number(b.latitude) : 0,
       Number.isFinite(Number(b.longitude)) ? Number(b.longitude) : 0,
       b.address ?? null, b.postalCode ?? null, b.city ?? null, b.province ?? null,
       b.country ?? null, b.email ?? null, b.assistanceEmail ?? null, b.adminEmail ?? null,
       b.billingEmail ?? null, b.deliveryNoteEmail ?? null, b.emergencyPhone ?? null,
       b.openingHours ?? null, b.open24h === true, b.active !== false, b.notes ?? null, now],
    );
    res.status(201).json(r.rows[0]);
  } catch (e: any) {
    console.error("POST /api/proveedores/:id/talleres error:", e?.message);
    res.status(500).json({ error: "Error creando el taller" });
  }
});

app.patch("/api/proveedor-talleres/:id", requireAdminRole, async (req, res) => {
  try {
    const b = req.body ?? {};
    const emailMal = emailNoValido(b.email) ?? emailNoValido(b.assistanceEmail)
      ?? emailNoValido(b.adminEmail) ?? emailNoValido(b.billingEmail) ?? emailNoValido(b.deliveryNoteEmail);
    if (emailMal) return res.status(422).json({ error: emailMal });
    const r = await db.query(
      `UPDATE connect_workshops SET
         name = COALESCE($2, name), phone = COALESCE($3, phone),
         address = COALESCE($4, address), "postalCode" = COALESCE($5, "postalCode"),
         city = COALESCE($6, city), province = COALESCE($7, province),
         country = COALESCE($8, country), email = COALESCE($9, email),
         "assistanceEmail" = COALESCE($10, "assistanceEmail"),
         "adminEmail" = COALESCE($11, "adminEmail"),
         "billingEmail" = COALESCE($12, "billingEmail"),
         "deliveryNoteEmail" = COALESCE($13, "deliveryNoteEmail"),
         "emergencyPhone" = COALESCE($14, "emergencyPhone"),
         "openingHours" = COALESCE($15, "openingHours"),
         "open24h" = COALESCE($16, "open24h"), active = COALESCE($17, active),
         "coverageProvinces" = COALESCE($18, "coverageProvinces"),
         "coveragePostalCodes" = COALESCE($19, "coveragePostalCodes"),
         "vehicleTypes" = COALESCE($20, "vehicleTypes"),
         "avgResponseMinutes" = COALESCE($21, "avgResponseMinutes"),
         "authorizationLimit" = COALESCE($22, "authorizationLimit"),
         latitude = COALESCE($23, latitude), longitude = COALESCE($24, longitude),
         notes = COALESCE($25, notes), "updatedAtMs" = $26
       WHERE id = $1 RETURNING *`,
      [Number(req.params.id), b.name ?? null, b.phone ?? null, b.address ?? null,
       b.postalCode ?? null, b.city ?? null, b.province ?? null, b.country ?? null,
       b.email ?? null, b.assistanceEmail ?? null, b.adminEmail ?? null, b.billingEmail ?? null,
       b.deliveryNoteEmail ?? null, b.emergencyPhone ?? null, b.openingHours ?? null,
       typeof b.open24h === "boolean" ? b.open24h : null,
       typeof b.active === "boolean" ? b.active : null,
       listaComoJson(b.coverageProvinces), listaComoJson(b.coveragePostalCodes),
       listaComoJson(b.vehicleTypes),
       b.avgResponseMinutes != null && b.avgResponseMinutes !== "" ? Number(b.avgResponseMinutes) : null,
       b.authorizationLimit != null && b.authorizationLimit !== "" ? Number(b.authorizationLimit) : null,
       Number.isFinite(Number(b.latitude)) && b.latitude !== "" ? Number(b.latitude) : null,
       Number.isFinite(Number(b.longitude)) && b.longitude !== "" ? Number(b.longitude) : null,
       b.notes ?? null, Date.now()],
    );
    if (!r.rows[0]) return res.status(404).json({ error: "Taller no encontrado" });
    res.json(r.rows[0]);
  } catch (e: any) {
    console.error("PATCH /api/proveedor-talleres/:id error:", e?.message);
    res.status(500).json({ error: "Error guardando el taller" });
  }
});

/**
 * Asigna (o cambia) el proveedor, el taller, el contacto y el cliente de
 * facturación de una asistencia.
 *
 * Va en su propio endpoint y no dentro del alta porque el alta es un INSERT
 * posicional de treinta y tantos parámetros: meter cuatro más ahí es la clase
 * de cambio que desplaza un dato a la columna de al lado sin dar ningún error.
 *
 * Al guardar se congela el snapshot de cómo eran esas fichas en ese momento.
 */
app.patch("/api/roadside-assistances/:id/subcontrata", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Id no válido" });
    const b = req.body ?? {};

    const tallerId = b.proveedorTallerId != null ? Number(b.proveedorTallerId) : null;
    if (tallerId != null) {
      const t = await db.query(
        `SELECT w.id, w.active, w."providerCompanyId", pc.status AS "estadoProveedor"
           FROM connect_workshops w
           LEFT JOIN connect_provider_companies pc ON pc.id = w."providerCompanyId"
          WHERE w.id = $1`, [tallerId]);
      if (!t.rows[0]) return res.status(404).json({ error: "El taller no existe" });
      // Se avisa, pero NO se bloquea reasignar una asistencia antigua a un
      // taller dado de baja: el histórico tiene que poder repararse.
      if (t.rows[0].active === false) {
        console.warn(`Asistencia #${id}: taller ${tallerId} inactivo`);
      }
    }

    /*
     * Al asignar taller subcontratado, la asistencia queda SIN SEGUIMIENTO por
     * defecto y con su autorización.
     *
     * No es una suposición: los talleres de la red no usan Assist Lite, así que
     * NINGUNA subcontratada va a tener quien mande los ocho estados. Dejarlo a
     * que alguien se acuerde de pulsar el botón es garantizar que unas cuantas
     * se queden colgadas en «Asignada» hasta que alguien mire.
     *
     * Se puede deshacer: «Recuperar seguimiento» sigue estando, por si alguna
     * acaba llevándola un operario nuestro.
     *
     * Dos cautelas:
     *  · Sólo al ASIGNAR taller, no al quitarlo. Quitar el taller no debe
     *    arrastrar la marca: puede haberse puesto a mano por otro motivo.
     *  · Sólo si el servicio sigue en curso. Rellenar la subcontratación de una
     *    asistencia cerrada —que se hace para reparar el histórico— no puede
     *    reescribir cómo se gestionó en su día.
     */
    const antes = await db.query(
      `SELECT status, "proveedorTallerId", "sinSeguimiento",
              "finishedAtMs", "cancelledAtMs"
         FROM roadside_assistances WHERE id = $1`, [id]);
    const marcaAuto =
      tallerId != null &&
      antes.rows[0] != null &&
      puedeMarcarSinSeguimiento({ ...antes.rows[0], proveedorTallerId: tallerId }).ok;

    const r = await db.query(
      `UPDATE roadside_assistances SET
         "proveedorId" = $2, "proveedorTallerId" = $3,
         "proveedorContactoId" = $4, "clienteFacturacionId" = $5,
         "updatedAtMs" = $6,
         "sinSeguimiento" = CASE WHEN $7 THEN true ELSE "sinSeguimiento" END,
         "sinSeguimientoAtMs" = CASE
           WHEN $7 AND "sinSeguimientoAtMs" IS NULL THEN $6 ELSE "sinSeguimientoAtMs" END,
         "autorizacionTaller" = CASE
           WHEN $7 THEN COALESCE("autorizacionTaller", $8) ELSE "autorizacionTaller" END,
         "autorizacionTallerAtMs" = CASE
           WHEN $7 AND "autorizacionTallerAtMs" IS NULL THEN $6
           ELSE "autorizacionTallerAtMs" END
       WHERE id = $1 RETURNING *`,
      [id,
       b.proveedorId != null ? Number(b.proveedorId) : null,
       tallerId,
       b.proveedorContactoId != null ? Number(b.proveedorContactoId) : null,
       b.clienteFacturacionId != null ? Number(b.clienteFacturacionId) : null,
       Date.now(),
       marcaAuto,
       autorizacionParaTaller(id)],
    );
    if (!r.rows[0]) return res.status(404).json({ error: "Asistencia no encontrada" });

    await guardarSnapshotSubcontrata(id);
    const fresca = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1`, [id]);
    res.json(normalizeRoadsideAssistanceRow(fresca.rows[0]));
  } catch (e: any) {
    console.error("PATCH /api/roadside-assistances/:id/subcontrata error:", e?.message);
    res.status(500).json({ error: "Error guardando la subcontratación" });
  }
});

/**
 * Congela cómo eran proveedor, taller y contacto en el momento del servicio.
 * Best-effort a propósito: si falla, la asignación NO se deshace. Perder el
 * snapshot es molesto; dejar una asistencia sin taller asignado es peor.
 */
async function guardarSnapshotSubcontrata(assistanceId: number) {
  try {
    const r = await db.query(
      `SELECT
         pc.name AS "proveedorNombre", pc."legalName" AS "proveedorRazonSocial",
         pc."taxId" AS "proveedorCif", pc."contactPhone" AS "proveedorTelefono",
         w.name AS "tallerNombre", w.address AS "tallerDireccion",
         w."postalCode" AS "tallerCp", w.city AS "tallerPoblacion", w.province AS "tallerProvincia",
         w.phone AS "tallerTelefono", w."emergencyPhone" AS "tallerUrgencias",
         COALESCE(w."assistanceEmail", w.email) AS "tallerEmail",
         c.name AS "contactoNombre", c.surname AS "contactoApellidos",
         c.phone AS "contactoTelefono", c.mobile AS "contactoMovil", c.email AS "contactoEmail",
         cf.name AS "clienteFacturacionNombre", cf."taxId" AS "clienteFacturacionCif"
       FROM roadside_assistances a
       LEFT JOIN connect_provider_companies pc ON pc.id = a."proveedorId"
       LEFT JOIN connect_workshops w ON w.id = a."proveedorTallerId"
       LEFT JOIN connect_workshop_contacts c ON c.id = a."proveedorContactoId"
       LEFT JOIN connect_clients cf ON cf.id = a."clienteFacturacionId"
       WHERE a.id = $1`,
      [assistanceId],
    );
    const fila = r.rows[0];
    if (!fila) return;
    const datos = Object.fromEntries(Object.entries(fila).filter(([, v]) => v != null));
    if (Object.keys(datos).length === 0) return;
    await db.query(
      `UPDATE roadside_assistances
          SET "subcontrataSnapshot" = $2, "subcontrataSnapshotAtMs" = $3
        WHERE id = $1`,
      [assistanceId, JSON.stringify(datos), Date.now()],
    );
  } catch (e: any) {
    console.error("snapshot de subcontratación:", e?.message);
  }
}

/* ── Clientes frecuentes: el buscador del alta de asistencia ── */

/**
 * Busca clientes para el autocompletado del formulario de nueva asistencia.
 *
 * ¿Por qué no vale `/api/clientes-facturacion`? Porque devuelve la ficha
 * fiscal entera —condiciones de pago, series, centro de coste— ordenada por
 * nombre, y aquí hacen falta tres cosas que no tiene: los CONTACTOS de cada
 * uno, el número de VECES que ha pedido servicio, y poco peso, porque esto se
 * dispara mientras alguien teclea.
 *
 * Todo en una consulta. Con una llamada por cliente para traer sus contactos,
 * escribir «Enca» dispararía media docena de peticiones más.
 *
 * El orden es lo que lo convierte en «frecuentes»: primero quien más veces ha
 * llamado. Aviso honesto: ese contador sale de las asistencias ya ENLAZADAS,
 * así que al principio es cero para todos y la lista sale por nombre; se
 * ordena sola a medida que se usa.
 */
app.get("/api/clientes-frecuentes", requireSupervisorRole, async (req, res) => {
  try {
    const q = String(req.query.q ?? "").trim();
    const r = await db.query(
      `SELECT c.id, c.name, c."taxId", c.city, c."contactPhone",
              COALESCE(uso.veces, 0) AS veces,
              m.external_code AS "erpCode",
              COALESCE(cont.lista, '[]'::json) AS contactos
         FROM connect_clients c
         LEFT JOIN LATERAL (
           SELECT COUNT(*)::int AS veces
             FROM roadside_assistances ra
            WHERE ra."solicitanteClienteId" = c.id
         ) uso ON true
         LEFT JOIN LATERAL (
           SELECT * FROM integration_mappings im
            WHERE im.entity_type = 'customer' AND im.mobilink_id = c.id::text
            ORDER BY im.updated_at_ms DESC LIMIT 1
         ) m ON true
         LEFT JOIN LATERAL (
           SELECT json_agg(
                    json_build_object(
                      'id', k.id, 'name', k.name, 'surname', k.surname,
                      'phone', k.phone, 'mobile', k.mobile, 'isPrimary', k."isPrimary"
                    ) ORDER BY k."isPrimary" DESC, k.name
                  ) AS lista
             FROM connect_workshop_contacts k
            WHERE k."ownerType" = 'client' AND k."ownerId" = c.id AND k.active
         ) cont ON true
        WHERE c.active
          AND ($1 = '' OR c.name ILIKE '%' || $1 || '%'
                       OR c."legalName" ILIKE '%' || $1 || '%'
                       OR c."commercialName" ILIKE '%' || $1 || '%'
                       OR c."taxId" ILIKE '%' || $1 || '%')
        ORDER BY veces DESC, c.name
        LIMIT 8`,
      [q],
    );
    res.json({ data: r.rows });
  } catch (e: any) {
    console.error("GET /api/clientes-frecuentes error:", e?.message);
    res.status(500).json({ error: "Error buscando clientes" });
  }
});

/* ── Contactos: cuelgan de un taller, un proveedor o un cliente ── */

const OWNERS_CONTACTO = ["workshop", "provider", "client"];

app.get("/api/contactos", requireSupervisorRole, async (req, res) => {
  try {
    const ownerType = String(req.query.ownerType ?? "");
    const ownerId = Number(req.query.ownerId);
    if (!OWNERS_CONTACTO.includes(ownerType)) {
      return res.status(422).json({ error: "ownerType debe ser workshop, provider o client" });
    }
    if (!Number.isFinite(ownerId)) return res.status(422).json({ error: "ownerId no válido" });
    const r = await db.query(
      `SELECT * FROM connect_workshop_contacts
        WHERE "ownerType" = $1 AND "ownerId" = $2
        ORDER BY "isPrimary" DESC, active DESC, name`,
      [ownerType, ownerId],
    );
    res.json({ data: r.rows });
  } catch (e: any) {
    console.error("GET /api/contactos error:", e?.message);
    res.status(500).json({ error: "Error listando contactos" });
  }
});

app.post("/api/contactos", requireSupervisorRole, async (req, res) => {
  try {
    const b = req.body ?? {};
    const ownerType = String(b.ownerType ?? "");
    const ownerId = Number(b.ownerId);
    const name = String(b.name ?? "").trim();
    if (!OWNERS_CONTACTO.includes(ownerType)) {
      return res.status(422).json({ error: "ownerType debe ser workshop, provider o client" });
    }
    if (!Number.isFinite(ownerId)) return res.status(422).json({ error: "ownerId no válido" });
    if (!name) return res.status(422).json({ error: "El nombre es obligatorio" });
    const emailMal = emailNoValido(b.email);
    if (emailMal) return res.status(422).json({ error: emailMal });
    const now = Date.now();
    const r = await db.query(
      `INSERT INTO connect_workshop_contacts
         ("ownerType", "ownerId", "workshopId", name, surname, role, phone, mobile, email,
          "contactType", "isPrimary", "forAssistance", "forAdmin", "forBilling", "forEmergency",
          notes, "createdAtMs", "updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17) RETURNING *`,
      [ownerType, ownerId,
       // Los de taller conservan workshopId: lo que ya consultaba por esa
       // columna los sigue encontrando sin tocar ni una consulta.
       ownerType === "workshop" ? ownerId : null,
       name, b.surname ?? null, b.role ?? null, b.phone ?? null, b.mobile ?? null, b.email ?? null,
       b.contactType ?? null, b.isPrimary === true, b.forAssistance === true,
       b.forAdmin === true, b.forBilling === true, b.forEmergency === true, b.notes ?? null, now],
    );
    // Un solo principal por ficha.
    if (b.isPrimary === true) {
      await db.query(
        `UPDATE connect_workshop_contacts SET "isPrimary" = false
          WHERE "ownerType" = $1 AND "ownerId" = $2 AND id <> $3`,
        [ownerType, ownerId, r.rows[0].id],
      );
    }
    res.status(201).json(r.rows[0]);
  } catch (e: any) {
    console.error("POST /api/contactos error:", e?.message);
    res.status(500).json({ error: "Error creando el contacto" });
  }
});

app.patch("/api/contactos/:id", requireSupervisorRole, async (req, res) => {
  try {
    const b = req.body ?? {};
    const emailMal = emailNoValido(b.email);
    if (emailMal) return res.status(422).json({ error: emailMal });
    const r = await db.query(
      `UPDATE connect_workshop_contacts SET
         name = COALESCE($2, name), surname = COALESCE($3, surname),
         role = COALESCE($4, role), phone = COALESCE($5, phone),
         mobile = COALESCE($6, mobile), email = COALESCE($7, email),
         "contactType" = COALESCE($8, "contactType"),
         "isPrimary" = COALESCE($9, "isPrimary"),
         "forAssistance" = COALESCE($10, "forAssistance"),
         "forAdmin" = COALESCE($11, "forAdmin"),
         "forBilling" = COALESCE($12, "forBilling"),
         "forEmergency" = COALESCE($13, "forEmergency"),
         active = COALESCE($14, active), notes = COALESCE($15, notes),
         "updatedAtMs" = $16
       WHERE id = $1 RETURNING *`,
      [Number(req.params.id), b.name ?? null, b.surname ?? null, b.role ?? null,
       b.phone ?? null, b.mobile ?? null, b.email ?? null, b.contactType ?? null,
       typeof b.isPrimary === "boolean" ? b.isPrimary : null,
       typeof b.forAssistance === "boolean" ? b.forAssistance : null,
       typeof b.forAdmin === "boolean" ? b.forAdmin : null,
       typeof b.forBilling === "boolean" ? b.forBilling : null,
       typeof b.forEmergency === "boolean" ? b.forEmergency : null,
       typeof b.active === "boolean" ? b.active : null, b.notes ?? null, Date.now()],
    );
    if (!r.rows[0]) return res.status(404).json({ error: "Contacto no encontrado" });
    if (b.isPrimary === true) {
      await db.query(
        `UPDATE connect_workshop_contacts SET "isPrimary" = false
          WHERE "ownerType" = $1 AND "ownerId" = $2 AND id <> $3`,
        [r.rows[0].ownerType, r.rows[0].ownerId, r.rows[0].id],
      );
    }
    res.json(r.rows[0]);
  } catch (e: any) {
    console.error("PATCH /api/contactos/:id error:", e?.message);
    res.status(500).json({ error: "Error guardando el contacto" });
  }
});

/* ── Clientes de facturación ── */

app.get("/api/clientes-facturacion", requireSupervisorRole, async (req, res) => {
  try {
    const q = String(req.query.q ?? "").trim();
    const r = await db.query(
      `SELECT c.*,
              m.system AS "erpSystem", m.external_code AS "erpCode",
              COALESCE(m.sync_status, 'not_synced') AS "erpSyncStatus",
              m.last_sync_at_ms AS "erpLastSyncAtMs", m.last_sync_error AS "erpLastSyncError"
         FROM connect_clients c
         /*
          * El enlace del ERP, nombrando el sistema.
          *
          * Aquí se cogía «el mapeo más reciente de este cliente, sea de donde
          * sea», y en esa tabla conviven los de todos los sistemas: un cliente
          * con correspondencia de TyreControl enseñaba el identificador de TC
          * como si fuera su número de ERP, con su estado de sincronización.
          */
         LEFT JOIN LATERAL (
           SELECT * FROM integration_mappings im
            WHERE im.entity_type = 'customer' AND im.mobilink_id = c.id::text
              AND NOT (im.system = ANY($2::text[]))
            ORDER BY im.updated_at_ms DESC LIMIT 1
         ) m ON true
        WHERE ($1 = '' OR c.name ILIKE '%' || $1 || '%'
                       OR c."legalName" ILIKE '%' || $1 || '%'
                       OR c."taxId" ILIKE '%' || $1 || '%'
                       OR c.city ILIKE '%' || $1 || '%'
                       OR EXISTS (
                            SELECT 1 FROM integration_mappings b
                             WHERE b.entity_type = 'customer'
                               AND b.mobilink_id = c.id::text
                               AND NOT (b.system = ANY($2::text[]))
                               AND b.external_code ILIKE '%' || $1 || '%'
                          ))
        ORDER BY c.name`,
      [q, SISTEMAS_NO_ERP],
    );
    res.json({ data: r.rows });
  } catch (e: any) {
    console.error("GET /api/clientes-facturacion error:", e?.message);
    res.status(500).json({ error: "Error listando clientes" });
  }
});

app.get("/api/clientes-facturacion/:id", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const r = await db.query(`SELECT * FROM connect_clients WHERE id = $1`, [id]);
    if (!r.rows[0]) return res.status(404).json({ error: "Cliente no encontrado" });
    const contactos = await db.query(
      `SELECT * FROM connect_workshop_contacts
        WHERE "ownerType" = 'client' AND "ownerId" = $1
        ORDER BY "isPrimary" DESC, active DESC, name`, [id]);
    res.json({ cliente: r.rows[0], contactos: contactos.rows });
  } catch (e: any) {
    console.error("GET /api/clientes-facturacion/:id error:", e?.message);
    res.status(500).json({ error: "Error cargando el cliente" });
  }
});

app.post("/api/clientes-facturacion", requireAdminRole, async (req, res) => {
  try {
    const b = req.body ?? {};
    const name = String(b.name ?? "").trim();
    if (!name) return res.status(422).json({ error: "El nombre es obligatorio" });
    const emailMal = emailNoValido(b.contactEmail);
    if (emailMal) return res.status(422).json({ error: emailMal });
    const taxId = String(b.taxId ?? "").trim();
    if (taxId) {
      const dup = await db.query(`SELECT id, name FROM connect_clients WHERE "taxId" ILIKE $1`, [taxId]);
      if (dup.rows[0]) {
        return res.status(409).json({
          error: `Ya existe un cliente con ese CIF: ${dup.rows[0].name}`,
        });
      }
    }
    const now = Date.now();
    const r = await db.query(
      `INSERT INTO connect_clients
         (name, "legalName", "commercialName", "taxId", address, "postalCode", city, province,
          country, currency, "contactEmail", "contactPhone", notes, active, "createdAtMs", "updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10,'EUR'),$11,$12,$13,true,$14,$14) RETURNING *`,
      [name, b.legalName ?? null, b.commercialName ?? null, taxId || null, b.address ?? null,
       b.postalCode ?? null, b.city ?? null, b.province ?? null, b.country ?? null,
       b.currency ?? null, b.contactEmail ?? null, b.contactPhone ?? null, b.notes ?? null, now],
    );
    res.status(201).json(r.rows[0]);
  } catch (e: any) {
    console.error("POST /api/clientes-facturacion error:", e?.message);
    res.status(500).json({ error: "Error creando el cliente" });
  }
});

app.patch("/api/clientes-facturacion/:id", requireAdminRole, async (req, res) => {
  try {
    const b = req.body ?? {};
    const emailMal = emailNoValido(b.contactEmail);
    if (emailMal) return res.status(422).json({ error: emailMal });
    const r = await db.query(
      `UPDATE connect_clients SET
         name = COALESCE($2, name), "legalName" = COALESCE($3, "legalName"),
         "commercialName" = COALESCE($4, "commercialName"), "taxId" = COALESCE($5, "taxId"),
         address = COALESCE($6, address), "postalCode" = COALESCE($7, "postalCode"),
         city = COALESCE($8, city), province = COALESCE($9, province),
         country = COALESCE($10, country), currency = COALESCE($11, currency),
         "paymentMethod" = COALESCE($12, "paymentMethod"), "paymentTerms" = COALESCE($13, "paymentTerms"),
         "billingPeriodicity" = COALESCE($14, "billingPeriodicity"),
         "billingGrouped" = COALESCE($15, "billingGrouped"),
         "referenceRequired" = COALESCE($16, "referenceRequired"),
         "purchaseOrderRequired" = COALESCE($17, "purchaseOrderRequired"),
         "costCenter" = COALESCE($18, "costCenter"), project = COALESCE($19, project),
         "billingSeries" = COALESCE($20, "billingSeries"), "taxConfig" = COALESCE($21, "taxConfig"),
         "billingNotes" = COALESCE($22, "billingNotes"),
         "contactEmail" = COALESCE($23, "contactEmail"), "contactPhone" = COALESCE($24, "contactPhone"),
         active = COALESCE($25, active), notes = COALESCE($26, notes), "updatedAtMs" = $27
       WHERE id = $1 RETURNING *`,
      [Number(req.params.id), b.name ?? null, b.legalName ?? null, b.commercialName ?? null,
       b.taxId ?? null, b.address ?? null, b.postalCode ?? null, b.city ?? null, b.province ?? null,
       b.country ?? null, b.currency ?? null, b.paymentMethod ?? null, b.paymentTerms ?? null,
       b.billingPeriodicity ?? null,
       typeof b.billingGrouped === "boolean" ? b.billingGrouped : null,
       typeof b.referenceRequired === "boolean" ? b.referenceRequired : null,
       typeof b.purchaseOrderRequired === "boolean" ? b.purchaseOrderRequired : null,
       b.costCenter ?? null, b.project ?? null, b.billingSeries ?? null, b.taxConfig ?? null,
       b.billingNotes ?? null, b.contactEmail ?? null, b.contactPhone ?? null,
       typeof b.active === "boolean" ? b.active : null, b.notes ?? null, Date.now()],
    );
    if (!r.rows[0]) return res.status(404).json({ error: "Cliente no encontrado" });

    /*
     * El número de cliente del ERP no es una columna de la ficha: vive en
     * `integration_mappings`, que es donde están los enlaces con los demás
     * sistemas. Ver server/clientes/codigoErp.ts.
     *
     * Solo se toca si viene en la petición: así una pantalla que guarde la
     * ficha sin enviarlo no lo borra sin querer. Y si viene vacío, se quita,
     * que es la única forma de deshacer un número puesto por error.
     */
    if (Object.prototype.hasOwnProperty.call(b, "erpCode")) {
      const enlace = await guardarCodigoErp(Number(req.params.id), b.erpCode);
      if (enlace.ok === false) return res.status(409).json({ error: enlace.error });
    }

    res.json(r.rows[0]);
  } catch (e: any) {
    console.error("PATCH /api/clientes-facturacion/:id error:", e?.message);
    res.status(500).json({ error: "Error guardando el cliente" });
  }
});

app.get("/api/companies", requireSupervisorRole, async (req, res) => {
  try {
    const q = String(req.query.q ?? "").trim();
    const workshopId = req.query.workshopId as string | undefined;
    const params: any[] = [];
    const conditions: string[] = [];
    if (q) {
      params.push(`%${q}%`);
      conditions.push(`(nombre ILIKE $${params.length} OR nif ILIKE $${params.length})`);
    }
    if (workshopId) {
      params.push(workshopId);
      conditions.push(`"workshopId" = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const result = await db.query(
      `SELECT * FROM companies ${where} ORDER BY nombre LIMIT 50`,
      params
    );
    return res.json(result.rows);
  } catch (error) {
    console.error("GET companies error:", error);
    return res.status(500).json({ error: "Error obteniendo empresas" });
  }
});

app.post("/api/companies", requireSupervisorRole, async (req, res) => {
  try {
    const { workshopId, nombre, nif, telefono, email, tipo } = req.body;
    if (!nombre) return res.status(400).json({ error: "Nombre requerido" });
    const now = Date.now();
    const result = await db.query(
      `INSERT INTO companies ("workshopId",nombre,nif,telefono,email,tipo,"createdAtMs","updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [workshopId ?? null, nombre, nif ?? null, telefono ?? null, email ?? null, tipo ?? "otro", now, now]
    );
    return res.json(result.rows[0]);
  } catch (error) {
    console.error("POST companies error:", error);
    return res.status(500).json({ error: "Error creando empresa" });
  }
});

/* =========================================================
   MAINTENANCE TASKS
========================================================= */

type MaintenanceTaskType = "en_taller" | "fuera_taller";

type AssignedMaintenanceTaskStatus =
  | "pendiente"
  | "finalizada"
  | "interrumpida";

type MaintenanceTask = {
  id: string;
  label: string;
  type: MaintenanceTaskType;
};

type AssignedMaintenanceTask = {
  id: string;
  taskId: string;
  taskLabel: string;
  taskType: MaintenanceTaskType;
  techName: string;
  assignedAtMs: number;
  status: AssignedMaintenanceTaskStatus;
  statusChangedAtMs?: number | null;
};

const DEFAULT_MAINTENANCE_TASKS: MaintenanceTask[] = [
  {
    id: "limpieza_zona_trabajo",
    label: "Limpieza zona trabajo",
    type: "en_taller",
  },
  {
    id: "ordenar_almacen",
    label: "Ordenar almacén",
    type: "en_taller",
  },
  {
    id: "revisar_herramientas",
    label: "Revisar herramientas",
    type: "en_taller",
  },
  {
    id: "cargar_baterias",
    label: "Cargar baterías",
    type: "en_taller",
  },
  {
    id: "revisar_compresor",
    label: "Revisar compresor",
    type: "en_taller",
  },
  {
    id: "recoger_material_fuera",
    label: "Recoger material fuera",
    type: "fuera_taller",
  },
];

/**
 * Las plantillas del taller que trae el sistema de serie.
 *
 * Vivían DENTRO de `GET /api/quick-templates`, y el manejador las volvía a
 * sembrar en CADA lectura: tres `INSERT` por petición que no cambiaban nada,
 * porque las tres ya estaban. Medido en producción con `pg_stat_statements`,
 * esa sentencia llevaba 16.783.907 ejecuciones —84.000 al día— y era la más
 * ejecutada de toda la instalación.
 *
 * Ahora se siembran UNA VEZ al arrancar, desde `initTallerEsquema`, y en una
 * sola sentencia. El `ON CONFLICT (key) DO NOTHING` se conserva tal cual: una
 * plantilla nueva en esta lista sigue entrando sola en el siguiente arranque y
 * ninguna de las que ya existen se pisa.
 */
const PLANTILLAS_RAPIDAS_POR_DEFECTO = [
  {
    key: "alineacion_camion",
    label: "Alineación Camión",
    area: "camion",
    mode: "single",
    allowedTechs: JSON.stringify(["Anthoni", "Alejandro", "José"]),
    priorityOrder: JSON.stringify(["Anthoni", "Alejandro", "José"]),
    standardMinutes: 90,
  },
  {
    key: "pinchazo_camion",
    label: "Pinchazo camión",
    area: "camion",
    mode: "single",
    allowedTechs: JSON.stringify([
      "José",
      "Iván",
      "Alejandro",
      "Jesús",
      "Anthoni",
      "David",
    ]),
    priorityOrder: JSON.stringify([
      "José",
      "Iván",
      "Alejandro",
      "Jesús",
      "Anthoni",
      "David",
    ]),
    standardMinutes: 25,
  },
  {
    key: "cambio_4_neumaticos_camion",
    label: "Cambio de 4 neumáticos de camión",
    area: "camion",
    mode: "team",
    allowedTechs: JSON.stringify([
      "José",
      "Iván",
      "Alejandro",
      "Jesús",
      "Anthoni",
      "David",
    ]),
    priorityOrder: JSON.stringify([
      "José",
      "Iván",
      "Alejandro",
      "Jesús",
      "Anthoni",
      "David",
    ]),
    standardMinutes: 60,
  },
];

/** Siembra las plantillas de serie. Una sentencia, no una por plantilla. */
async function sembrarPlantillasRapidas(): Promise<void> {
  if (PLANTILLAS_RAPIDAS_POR_DEFECTO.length === 0) return;
  const valores: unknown[] = [];
  const tuplas = PLANTILLAS_RAPIDAS_POR_DEFECTO.map((item, i) => {
    const b = i * 7;
    valores.push(
      item.key,
      item.label,
      item.area,
      item.mode,
      item.allowedTechs,
      item.priorityOrder,
      item.standardMinutes ?? null
    );
    return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7})`;
  });
  await db.query(
    `
      INSERT INTO quick_templates
        (key, label, area, mode, "allowedTechs", "priorityOrder", "standardMinutes")
      VALUES ${tuplas.join(", ")}
      ON CONFLICT (key) DO NOTHING
    `,
    valores
  );
}

/**
 * El esquema del taller, preparado al arrancar y no en cada petición.
 *
 * `ensureMaintenanceTables` y `ensureAppUsersTable` se llamaban desde dentro de
 * los manejadores —catorce y cuatro sitios— así que cada petición lanzaba sus
 * `CREATE TABLE IF NOT EXISTS`. En producción eso eran 5.600.813 ejecuciones de
 * un `CREATE TABLE`, 28.000 al día y 3.390 segundos de CPU, para crear unas
 * tablas que ya existían desde la primera vez.
 *
 * Entra en la cadena de `prepararEsquema` como un módulo más: termina antes de
 * que el servidor escuche, así que cuando llega la primera petición las tablas
 * están. Si falla, `prepararEsquema` lo registra y el servidor arranca igual.
 */
async function initTallerEsquema(): Promise<void> {
  await ensureMaintenanceTables();
  await ensureAppUsersTable();
  await sembrarPlantillasRapidas();
}


async function ensureMaintenanceTables() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS maintenance_tasks (
      id TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS assigned_maintenance_tasks (
      id TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    )
  `);
}

// ── Usuarios de aplicación (gestión de accesos por pantalla) ──────────────────
type DbAppUser = {
  id: string;
  name: string;
  password: string;
  role: UserRole;
  allowedViews: string[];
};

async function ensureAppUsersTable() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS app_users (
      id TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    )
  `);
}

function normalizeDbAppUser(data: any): DbAppUser | null {
  if (!data || typeof data !== "object") return null;
  const id = String(data.id || "").trim();
  const name = String(data.name || "").trim();
  if (!id || !name) return null;
  const role: UserRole = ["admin", "supervisor", "pantallas", "tv75"].includes(data.role)
    ? data.role
    : "supervisor";
  return {
    id,
    name,
    password: String(data.password || ""),
    role,
    allowedViews: Array.isArray(data.allowedViews) ? data.allowedViews.map(String) : [],
  };
}

async function listDbAppUsers(): Promise<DbAppUser[]> {
  const r = await db.query(`SELECT data FROM app_users ORDER BY data->>'name'`);
  return r.rows.map((row: any) => normalizeDbAppUser(row.data)).filter(Boolean) as DbAppUser[];
}

async function findDbUserByPassword(password: string | undefined): Promise<DbAppUser | null> {
  if (!password) return null;
  const users = await listDbAppUsers();
  return users.find((u) => u.password && u.password === password) ?? null;
}

/*
 * Rol del panel para quien entra con su usuario de Core. La regla está en
 * server/core/rolDelPanel.ts; aquí solo se reúnen los datos. Se guarda un
 * minuto por usuario porque se consulta en cada petición del panel.
 */
const cacheRolDelPanel = new Map<string, { hasta: number; valor: RolResuelto | null }>();

async function rolDelPanelParaUsuario(userId: string): Promise<RolResuelto | null> {
  const enCache = cacheRolDelPanel.get(userId);
  if (enCache && enCache.hasta > Date.now()) return enCache.valor;

  const consultaCompleta = `SELECT a.username, a.nombre, a.activo, a.es_superadmin,
            coalesce((SELECT rol = 'admin' FROM adm_usuarios WHERE id = a.id AND activo), false) AS adm_admin,
            (SELECT t.name FROM techs t
              WHERE a.employee_id IS NOT NULL AND t.employee_id = a.employee_id
              LIMIT 1) AS tech_name,
            (SELECT m.pantallas FROM app_usuario_modulos m
              WHERE m.user_id = a.id AND m.modulo = 'workplanner' LIMIT 1) AS wp_pantallas,
            EXISTS (SELECT 1 FROM app_usuario_modulos m
              WHERE m.user_id = a.id AND m.modulo = 'workplanner') AS wp
       FROM app_usuarios a WHERE a.id = $1`;
  let r;
  try {
    r = await db.query(consultaCompleta, [userId]);
  } catch (e) {
    // Base sin vínculo de empleado o sin módulos: la regla de siempre (nombre).
    console.error("rolDelPanelParaUsuario: consulta completa falló, se usa la básica:", e);
    r = await db.query(
      `SELECT a.username, a.nombre, a.activo, a.es_superadmin,
              coalesce((SELECT rol = 'admin' FROM adm_usuarios WHERE id = a.id AND activo), false) AS adm_admin
         FROM app_usuarios a WHERE a.id = $1`,
      [userId]
    );
  }
  const u = r.rows[0];
  let valor: RolResuelto | null = null;
  if (u && u.activo) {
    valor = resolverRolDelPanel(
      {
        username: u.username ?? null,
        nombre: u.nombre ?? null,
        esSuperadmin: Boolean(u.es_superadmin),
        admAdmin: Boolean(u.adm_admin),
        techName: u.tech_name ?? null,
        workplanner: u.wp ? { pantallas: Array.isArray(u.wp_pantallas) ? u.wp_pantallas : null } : null,
      },
      await listDbAppUsers()
    );
  }
  cacheRolDelPanel.set(userId, { hasta: Date.now() + 60_000, valor });
  return valor;
}

async function getRoleFromRequestAsync(req: express.Request): Promise<UserRole | null> {
  // 1) Sesión unificada (Supabase) con licencia vigente del módulo taller.
  //    Es la vía preferente; las vías legacy quedan bloqueadas en strict.
  const auth = String(req.headers.authorization || "");
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (bearer) {
    try {
      const ctx = await resolveAuthContext(bearer);
      if (ctx) {
        if (!ctx.esSuperadmin && !(await licenciaActiva(ctx.empresaId, "taller"))) {
          return null; // empresa sin licencia del panel de taller
        }
        if (ctx.esSuperadmin) return "admin";
        // La misma regla que login-sso (server/core/rolDelPanel.ts).
        const resuelto = await rolDelPanelParaUsuario(ctx.userId);
        if (resuelto) return resuelto.role;
      }
    } catch (e) {
      console.error("getRoleFromRequestAsync (bearer) error:", e);
    }
  }

  // 2) Vías legacy (rol por cabecera / x-admin-token): solo fuera de strict.
  if (getAuthMode() === "strict") return null;

  const sync = getRoleFromRequest(req);
  if (sync) return sync;
  const rawToken = String(req.headers["x-admin-token"] ?? req.query?.token ?? "");
  let token = rawToken;
  try { token = decodeURIComponent(rawToken); } catch { token = rawToken; }
  if (token) {
    try {
      const u = await findDbUserByPassword(token);
      if (u) return u.role;
    } catch (e) {
      console.error("getRoleFromRequestAsync error:", e);
    }
  }
  return null;
}

function normalizeMaintenanceTask(item: any): MaintenanceTask | null {
  if (!item || typeof item !== "object") return null;

  const id = String(item.id || "").trim();
  const label = String(item.label || "").trim();

  if (!id || !label) return null;

  const type: MaintenanceTaskType =
    item.type === "fuera_taller" || item.type === "en_taller"
      ? item.type
      : "en_taller";

  return {
    id,
    label,
    type,
  };
}

function normalizeAssignedMaintenanceTask(
  item: any
): AssignedMaintenanceTask | null {
  if (!item || typeof item !== "object") return null;

  const id = String(item.id || "").trim();
  const taskId = String(item.taskId || "").trim();
  const taskLabel = String(item.taskLabel || "").trim();
  const techName = String(item.techName || "").trim();

  if (!id || !taskId || !taskLabel || !techName) return null;

  const assignedAtMs = Number(item.assignedAtMs || Date.now());

  if (!Number.isFinite(assignedAtMs)) return null;

  const taskType: MaintenanceTaskType =
    item.taskType === "fuera_taller" || item.taskType === "en_taller"
      ? item.taskType
      : "en_taller";

  const status: AssignedMaintenanceTaskStatus =
    item.status === "finalizada" ||
    item.status === "interrumpida" ||
    item.status === "pendiente"
      ? item.status
      : "pendiente";

  const statusChangedAtMs =
    typeof item.statusChangedAtMs === "number" &&
    Number.isFinite(item.statusChangedAtMs)
      ? item.statusChangedAtMs
      : null;

  return {
    id,
    taskId,
    taskLabel,
    taskType,
    techName,
    assignedAtMs,
    status,
    statusChangedAtMs,
  };
}

async function getBlockedOutsideMaintenanceTechNames(techNames: string[]) {

  const uniqueTechNames = Array.from(
    new Set(
      techNames
        .map((name) => String(name || "").trim())
        .filter(Boolean)
    )
  );

  if (uniqueTechNames.length === 0) {
    return [];
  }

  const result = await db.query(
    `
      SELECT data
      FROM assigned_maintenance_tasks
      WHERE data->>'status' = 'pendiente'
        AND data->>'taskType' = 'fuera_taller'
        AND data->>'techName' = ANY($1::text[])
    `,
    [uniqueTechNames]
  );

  const blockedNames = result.rows
    .map((row) => normalizeAssignedMaintenanceTask(row.data))
    .filter(Boolean)
    .map((task) => task!.techName);

  return Array.from(new Set(blockedNames));
}

async function interruptWorkshopMaintenanceForTechs(techNames: string[]) {

  const uniqueTechNames = Array.from(
    new Set(
      techNames
        .map((name) => String(name || "").trim())
        .filter(Boolean)
    )
  );

  if (uniqueTechNames.length === 0) {
    return [];
  }

  const result = await db.query(
    `
      SELECT id, data
      FROM assigned_maintenance_tasks
      WHERE data->>'status' = 'pendiente'
        AND data->>'taskType' = 'en_taller'
        AND data->>'techName' = ANY($1::text[])
    `,
    [uniqueTechNames]
  );

  const now = Date.now();
  const interruptedTasks: AssignedMaintenanceTask[] = [];

  for (const row of result.rows) {
    const currentTask = normalizeAssignedMaintenanceTask(row.data);

    if (!currentTask) continue;

    const nextTask: AssignedMaintenanceTask = {
      ...currentTask,
      status: "interrumpida",
      statusChangedAtMs: now,
    };

    await db.query(
      `
        UPDATE assigned_maintenance_tasks
        SET
          data = $2,
          "updatedAtMs" = $3
        WHERE id = $1
      `,
      [row.id, JSON.stringify(nextTask), now]
    );

    interruptedTasks.push(nextTask);
  }

  return interruptedTasks;
}

async function seedDefaultMaintenanceTasksIfEmpty() {

  const countResult = await db.query(`
    SELECT COUNT(*)::int AS count
    FROM maintenance_tasks
  `);

  const count = Number(countResult.rows[0]?.count || 0);

  if (count > 0) return;

  const now = Date.now();

  for (const task of DEFAULT_MAINTENANCE_TASKS) {
    await db.query(
      `
        INSERT INTO maintenance_tasks (id, data, "updatedAtMs")
        VALUES ($1, $2, $3)
        ON CONFLICT (id)
        DO NOTHING
      `,
      [task.id, JSON.stringify(task), now]
    );
  }
}

app.get("/api/maintenance-tasks", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {
    await seedDefaultMaintenanceTasksIfEmpty();

    const result = await db.query(`
      SELECT data
      FROM maintenance_tasks
      ORDER BY LOWER(data->>'label') ASC
    `);

    const tasks = result.rows
      .map((row) => normalizeMaintenanceTask(row.data))
      .filter(Boolean);

    res.json(tasks);
  } catch (error) {
    console.error("GET /api/maintenance-tasks error:", error);
    res.status(500).json({ error: "Error obteniendo tareas de mantenimiento" });
  }
});

app.post("/api/maintenance-tasks", exigirCredencial(requirePanelRole), async (req, res) => {
  try {

    const task = normalizeMaintenanceTask({
      id: req.body?.id || `maintenance-${Date.now()}`,
      label: req.body?.label,
      type: req.body?.type,
    });

    if (!task) {
      return res.status(400).json({
        error: "Tarea de mantenimiento no válida",
      });
    }

    const now = Date.now();

    await db.query(
      `
        INSERT INTO maintenance_tasks (id, data, "updatedAtMs")
        VALUES ($1, $2, $3)
        ON CONFLICT (id)
        DO UPDATE SET
          data = EXCLUDED.data,
          "updatedAtMs" = EXCLUDED."updatedAtMs"
      `,
      [task.id, JSON.stringify(task), now]
    );

    res.json(task);
  } catch (error) {
    console.error("POST /api/maintenance-tasks error:", error);
    res.status(500).json({ error: "Error creando tarea de mantenimiento" });
  }
});

app.put("/api/maintenance-tasks/:id", exigirCredencial(requirePanelRole), async (req, res) => {
  try {

    const id = String(req.params.id || "").trim();

    if (!id) {
      return res.status(400).json({ error: "ID de tarea no válido" });
    }

    const existingResult = await db.query(
      `
        SELECT data
        FROM maintenance_tasks
        WHERE id = $1
        LIMIT 1
      `,
      [id]
    );

    if (existingResult.rows.length === 0) {
      return res.status(404).json({ error: "Tarea no encontrada" });
    }

    const existingTask = existingResult.rows[0].data ?? {};

    const task = normalizeMaintenanceTask({
      ...existingTask,
      ...req.body,
      id,
    });

    if (!task) {
      return res.status(400).json({
        error: "Tarea de mantenimiento no válida",
      });
    }

    const now = Date.now();

    await db.query(
      `
        UPDATE maintenance_tasks
        SET
          data = $2,
          "updatedAtMs" = $3
        WHERE id = $1
      `,
      [id, JSON.stringify(task), now]
    );

    res.json(task);
  } catch (error) {
    console.error("PUT /api/maintenance-tasks/:id error:", error);
    res.status(500).json({ error: "Error actualizando tarea de mantenimiento" });
  }
});

app.delete("/api/maintenance-tasks/:id", exigirCredencial(requirePanelRole), async (req, res) => {
  try {

    const id = String(req.params.id || "").trim();

    if (!id) {
      return res.status(400).json({ error: "ID de tarea no válido" });
    }

    await db.query(`DELETE FROM maintenance_tasks WHERE id = $1`, [id]);

    res.json({ ok: true });
  } catch (error) {
    console.error("DELETE /api/maintenance-tasks/:id error:", error);
    res.status(500).json({ error: "Error eliminando tarea de mantenimiento" });
  }
});

app.get("/api/assigned-maintenance-tasks", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {

    const result = await db.query(`
      SELECT data
      FROM assigned_maintenance_tasks
      ORDER BY COALESCE((data->>'assignedAtMs')::bigint, 0) DESC
    `);

    const tasks = result.rows
      .map((row) => normalizeAssignedMaintenanceTask(row.data))
      .filter(Boolean);

    res.json(tasks);
  } catch (error) {
    console.error("GET /api/assigned-maintenance-tasks error:", error);
    res.status(500).json({
      error: "Error obteniendo tareas de mantenimiento asignadas",
    });
  }
});

app.get("/api/maintenance-availability", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {

    const result = await db.query(`
  SELECT data
  FROM assigned_maintenance_tasks
  WHERE data->>'status' IN ('pendiente', 'interrumpida')
  ORDER BY COALESCE((data->>'assignedAtMs')::bigint, 0) DESC
`);
    
    const activeMaintenanceTasks = result.rows
  .map((row) => normalizeAssignedMaintenanceTask(row.data))
  .filter(Boolean) as AssignedMaintenanceTask[];

const pendingTasks = activeMaintenanceTasks.filter(
  (task) => task.status === "pendiente"
);

const interruptedTasks = activeMaintenanceTasks.filter(
  (task) => task.status === "interrumpida"
);  

    const outsideWorkshopTasks = pendingTasks.filter(
      (task) => task.taskType === "fuera_taller"
    );

    const workshopTasks = pendingTasks.filter(
      (task) => task.taskType === "en_taller"
    );

    const blockedTechNames = Array.from(
      new Set(outsideWorkshopTasks.map((task) => task.techName))
    );

    const workshopMaintenanceTechNames = Array.from(
      new Set(workshopTasks.map((task) => task.techName))
    );

    res.json({
  blockedTechNames,
  workshopMaintenanceTechNames,
  outsideWorkshopTasks,
  workshopTasks,
  pendingTasks,
  interruptedTasks,
  activeMaintenanceTasks,
});
  } catch (error) {
    console.error("GET /api/maintenance-availability error:", error);
    res.status(500).json({
      error: "Error obteniendo disponibilidad de mantenimiento",
    });
  }
});

app.post("/api/assigned-maintenance-tasks", exigirCredencial(requirePanelRole), async (req, res) => {
  try {

    const task = normalizeAssignedMaintenanceTask({
      id: req.body?.id || `assigned-maintenance-${Date.now()}`,
      taskId: req.body?.taskId,
      taskLabel: req.body?.taskLabel,
      taskType: req.body?.taskType,
      techName: req.body?.techName,
      assignedAtMs: req.body?.assignedAtMs ?? Date.now(),
      status: req.body?.status ?? "pendiente",
      statusChangedAtMs: req.body?.statusChangedAtMs ?? null,
    });

    if (!task) {
      return res.status(400).json({
        error: "Asignación de mantenimiento no válida",
      });
    }

    const existingPending = await db.query(
      `
        SELECT data
        FROM assigned_maintenance_tasks
        WHERE data->>'techName' = $1
          AND data->>'status' = 'pendiente'
        LIMIT 1
      `,
      [task.techName]
    );

    if (existingPending.rows.length > 0) {
      return res.status(409).json({
        error: "El técnico ya tiene una tarea de mantenimiento pendiente",
        assignedTask: existingPending.rows[0].data,
      });
    }

    const now = Date.now();

    await db.query(
      `
        INSERT INTO assigned_maintenance_tasks (id, data, "updatedAtMs")
        VALUES ($1, $2, $3)
        ON CONFLICT (id)
        DO UPDATE SET
          data = EXCLUDED.data,
          "updatedAtMs" = EXCLUDED."updatedAtMs"
      `,
      [task.id, JSON.stringify(task), now]
    );

    res.json(task);
  } catch (error) {
    console.error("POST /api/assigned-maintenance-tasks error:", error);
    res.status(500).json({
      error: "Error asignando tarea de mantenimiento",
    });
  }
});

async function updateAssignedMaintenanceTaskStatus(
  id: string,
  status: AssignedMaintenanceTaskStatus,
  extra: Record<string, unknown> = {}
) {

  const existingResult = await db.query(
    `
      SELECT data
      FROM assigned_maintenance_tasks
      WHERE id = $1
      LIMIT 1
    `,
    [id]
  );

  if (existingResult.rows.length === 0) {
    return null;
  }

  const current = existingResult.rows[0].data ?? {};
  const now = Date.now();

  const nextTask = normalizeAssignedMaintenanceTask({
    ...current,
    ...extra,
    id,
    status,
    statusChangedAtMs: status === "pendiente" ? null : now,
  });

  if (!nextTask) {
    return null;
  }

  await db.query(
    `
      UPDATE assigned_maintenance_tasks
      SET
        data = $2,
        "updatedAtMs" = $3
      WHERE id = $1
    `,
    [id, JSON.stringify(nextTask), now]
  );

  return nextTask;
}

app.put("/api/assigned-maintenance-tasks/:id/finish", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();

    const task = await updateAssignedMaintenanceTaskStatus(id, "finalizada");

    if (!task) {
      return res.status(404).json({ error: "Asignación no encontrada" });
    }

    res.json(task);
  } catch (error) {
    console.error("PUT /api/assigned-maintenance-tasks/:id/finish error:", error);
    res.status(500).json({ error: "Error finalizando mantenimiento" });
  }
});

app.put("/api/assigned-maintenance-tasks/:id/interrupt", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();

    const task = await updateAssignedMaintenanceTaskStatus(id, "interrumpida");

    if (!task) {
      return res.status(404).json({ error: "Asignación no encontrada" });
    }

    res.json(task);
  } catch (error) {
    console.error(
      "PUT /api/assigned-maintenance-tasks/:id/interrupt error:",
      error
    );
    res.status(500).json({ error: "Error interrumpiendo mantenimiento" });
  }
});

app.put("/api/assigned-maintenance-tasks/:id/resume", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();

    const task = await updateAssignedMaintenanceTaskStatus(id, "pendiente", {
      assignedAtMs: Date.now(),
    });

    if (!task) {
      return res.status(404).json({ error: "Asignación no encontrada" });
    }

    res.json(task);
  } catch (error) {
    console.error("PUT /api/assigned-maintenance-tasks/:id/resume error:", error);
    res.status(500).json({ error: "Error reanudando mantenimiento" });
  }
});

app.delete("/api/assigned-maintenance-tasks/history", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {

    await db.query(`
      DELETE FROM assigned_maintenance_tasks
      WHERE data->>'status' IN ('finalizada', 'interrumpida')
    `);

    res.json({ ok: true });
  } catch (error) {
    console.error("DELETE /api/assigned-maintenance-tasks/history error:", error);
    res.status(500).json({ error: "Error limpiando historial" });
  }
});

/*
 * Borraba filas de `assigned_maintenance_tasks` sin pedir credencial alguna:
 * un DELETE anónimo contra el historial de mantenimiento. Lo llama el panel con
 * la cabecera de admin clásica, así que `requireSupervisorRole` la acepta y
 * además deja fuera a los roles de pantalla y de televisor, que no tienen por
 * qué borrar nada.
 */
app.delete(
  "/api/assigned-maintenance-tasks/old-interrupted",
  requireSupervisorRole,
  async (req, res) => {
    try {

      const olderThanMs = Date.now() - 12 * 60 * 60 * 1000;
      const dryRun = String(req.query.dryRun || "") === "true";
      const oldInterruptedFilter = `
        data->>'status' = 'interrumpida'
        AND data->>'taskType' = 'en_taller'
        AND COALESCE(
          CASE
            WHEN data->>'statusChangedAtMs' ~ '^[0-9]+$'
              THEN (data->>'statusChangedAtMs')::bigint
          END,
          CASE
            WHEN data->>'assignedAtMs' ~ '^[0-9]+$'
              THEN (data->>'assignedAtMs')::bigint
          END,
          0
        ) < $1
      `;

      if (dryRun) {
        const result = await db.query(
          `
            SELECT COUNT(*)::int AS "deletedCount"
            FROM assigned_maintenance_tasks
            WHERE ${oldInterruptedFilter}
          `,
          [olderThanMs]
        );

        return res.json({
          ok: true,
          dryRun: true,
          deletedCount: Number(result.rows[0]?.deletedCount ?? 0),
        });
      }

      const result = await db.query(
        `
          WITH deleted AS (
            DELETE FROM assigned_maintenance_tasks
            WHERE ${oldInterruptedFilter}
            RETURNING id
          )
          SELECT COUNT(*)::int AS "deletedCount"
          FROM deleted
        `,
        [olderThanMs]
      );

      res.json({
        ok: true,
        deletedCount: Number(result.rows[0]?.deletedCount ?? 0),
      });
    } catch (error) {
      console.error(
        "DELETE /api/assigned-maintenance-tasks/old-interrupted error:",
        error
      );
      res.status(500).json({ error: "Error limpiando interrumpidas antiguas" });
    }
  }
);

app.delete("/api/assigned-maintenance-tasks/:id", exigirCredencial(requirePanelRole), async (req, res) => {
  try {

    const id = String(req.params.id || "").trim();

    if (!id) {
      return res.status(400).json({ error: "ID de asignación no válido" });
    }

    await db.query(`DELETE FROM assigned_maintenance_tasks WHERE id = $1`, [
      id,
    ]);

    res.json({ ok: true });
  } catch (error) {
    console.error("DELETE /api/assigned-maintenance-tasks/:id error:", error);
    res.status(500).json({ error: "Error eliminando asignación" });
  }
});
/* =========================================================
   LOGS
========================================================= */

app.get("/api/logs", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {
    const result = await db.query(`SELECT * FROM logs ORDER BY id DESC LIMIT 50`);

    res.json(result.rows);
  } catch (error) {
    console.error("GET /api/logs error:", error);
    res.status(500).json({ error: "Error obteniendo logs" });
  }
});

app.post("/api/logs", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const log = req.body ?? {};

    await db.query(
      `
        INSERT INTO logs (id, time, text)
        VALUES ($1, $2, $3)
        ON CONFLICT (id) DO UPDATE SET
          time = EXCLUDED.time,
          text = EXCLUDED.text
      `,
      [log.id, log.time, log.text]
    );

    res.json({ ok: true });
  } catch (error) {
    console.error("POST /api/logs error:", error);
    res.status(500).json({ error: "Error guardando log" });
  }
});

/* =========================================================
   RULES
========================================================= */

app.get("/api/rules", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {
    const result = await db.query(`SELECT * FROM rules ORDER BY id ASC`);
    res.json(result.rows);
  } catch (error) {
    console.error("GET /api/rules error:", error);
    res.status(500).json({ error: "Error obteniendo reglas" });
  }
});

/* =========================================================
   QUICK TEMPLATES
========================================================= */

/*
 * El catálogo de operaciones del taller, con guarda de verdad.
 *
 * Iba con `protectWhenStrict`, que no hace NADA mientras `AUTH_MODE` no sea
 * «strict» —y no lo es—. En la práctica era público: cualquiera con la URL
 * leía las plantillas con su `unitPrice` dentro, o sea la tarifa del taller
 * (la alineación de camión, 143,50 €) abierta en internet.
 *
 * Se le pone `requirePanelRole` directo, que admite los cuatro roles del
 * panel, TVs incluidas. Las dos llamadas del navegador pasan a mandar
 * `x-admin-token` —`loadQuickTemplatesFromBackend` y la carga inicial de
 * SeaTarragonaV1—, que es de donde el servidor saca el rol: `sea-role` vive
 * solo en el navegador y nunca viaja.
 *
 * Los otros tres métodos ya tenían guarda real (supervisor para crear,
 * administrador para modificar y borrar); el agujero era solo la lectura.
 */
app.get("/api/quick-templates", requirePanelRole, async (_req, res) => {
  try {
    const result = await db.query(`
      SELECT *
      FROM quick_templates
      ORDER BY id ASC
    `);

    res.json(result.rows.map(normalizeQuickTemplateRow));
  } catch (error) {
    console.error("GET /api/quick-templates error:", error);
    res.status(500).json({ error: "Error obteniendo entradas rápidas" });
  }
});

app.post("/api/quick-templates", requireSupervisorRole, async (req, res) => {
  try {
    const t = req.body ?? {};

    const standardMinutes =
      t.standardMinutes == null || t.standardMinutes === ""
        ? null
        : Number(t.standardMinutes);

    const unitMinutes =
      t.unitMinutes == null || t.unitMinutes === ""
        ? null
        : Number(t.unitMinutes);

    const unitPrice =
      t.unitPrice == null || t.unitPrice === ""
        ? null
        : Number(t.unitPrice);

    const result = await db.query(
      `
        INSERT INTO quick_templates (
          key,
          label,
          area,
          mode,
          "allowedTechs",
          "priorityOrder",
          "standardMinutes",
          "usesQuantity",
          "unitMinutes",
          "unitPrice"
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING *
      `,
      [
        t.key,
        t.label,
        t.area,
        t.mode,
        JSON.stringify(Array.isArray(t.allowedTechs) ? t.allowedTechs : []),
        JSON.stringify(Array.isArray(t.priorityOrder) ? t.priorityOrder : []),
        Number.isFinite(standardMinutes) ? standardMinutes : null,
        Boolean(t.usesQuantity),
        Number.isFinite(unitMinutes) ? unitMinutes : null,
        Number.isFinite(unitPrice) ? unitPrice : null,
      ]
    );

    res.json(normalizeQuickTemplateRow(result.rows[0]));
  } catch (error) {
    console.error("POST /api/quick-templates error:", error);
    res.status(500).json({ error: "Error creando entrada rápida" });
  }
});

app.put("/api/quick-templates/:key", requireAdminRole, async (req, res) => {
  try {
    const key = String(req.params.key || "").trim();
    const body = req.body || {};

    if (!key) {
      return res.status(400).json({ error: "Key inválida" });
    }

    const standardMinutes =
      body.standardMinutes == null || body.standardMinutes === ""
        ? null
        : Number(body.standardMinutes);

    const unitMinutes =
      body.unitMinutes == null || body.unitMinutes === ""
        ? null
        : Number(body.unitMinutes);

    const unitPrice =
      body.unitPrice == null || body.unitPrice === ""
        ? null
        : Number(body.unitPrice);

    const result = await db.query(
      `
        INSERT INTO quick_templates (
          key,
          label,
          area,
          mode,
          "standardMinutes",
          "usesQuantity",
          "unitMinutes",
          "unitPrice",
          "allowedTechs",
          "priorityOrder"
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (key)
        DO UPDATE SET
          label = EXCLUDED.label,
          area = EXCLUDED.area,
          mode = EXCLUDED.mode,
          "standardMinutes" = EXCLUDED."standardMinutes",
          "usesQuantity" = EXCLUDED."usesQuantity",
          "unitMinutes" = EXCLUDED."unitMinutes",
          "unitPrice" = EXCLUDED."unitPrice",
          "allowedTechs" = EXCLUDED."allowedTechs",
          "priorityOrder" = EXCLUDED."priorityOrder"
        RETURNING *
      `,
      [
        key,
        body.label ?? "",
        body.area ?? "camion",
        body.mode ?? "single",
        Number.isFinite(standardMinutes) ? standardMinutes : null,
        Boolean(body.usesQuantity),
        Number.isFinite(unitMinutes) ? unitMinutes : null,
        Number.isFinite(unitPrice) ? unitPrice : null,
        JSON.stringify(Array.isArray(body.allowedTechs) ? body.allowedTechs : []),
        JSON.stringify(
          Array.isArray(body.priorityOrder) ? body.priorityOrder : []
        ),
      ]
    );

    res.json(normalizeQuickTemplateRow(result.rows[0]));
  } catch (error) {
    console.error("PUT /api/quick-templates/:key error:", error);
    res.status(500).json({ error: "Error guardando entrada rápida" });
  }
});

app.delete("/api/quick-templates/:key", requireAdminRole, async (req, res) => {
  try {
    await db.query(`DELETE FROM quick_templates WHERE key = $1`, [
      req.params.key,
    ]);

    res.json({ ok: true });
  } catch (error) {
    console.error("DELETE /api/quick-templates/:key error:", error);
    res.status(500).json({ error: "Error eliminando entrada rápida" });
  }
});

app.get("/api/scheduled-jobs", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {
    const result = await db.query(`
      SELECT data
      FROM scheduled_jobs
      -- Las citas canceladas SIGUEN en la agenda (se pintan en rojo como
      -- histórico). Solo se ocultan las borradas de verdad, que son las que
      -- llevan deletedAtMs o el estado 'eliminado'.
      WHERE COALESCE(data::jsonb->>'status', '') <> 'eliminado'
        AND data::jsonb->>'deletedAtMs' IS NULL
      ORDER BY id ASC
    `);

    res.json(result.rows.map((row) => row.data));
  } catch (error) {
    console.error("GET /api/scheduled-jobs error:", error);
    res.status(500).json({ error: "Error obteniendo citas programadas" });
  }
});
app.get("/api/scheduled-tech-statuses", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {
    const result = await db.query(
      `
        SELECT
          id,
          "techName",
          status,
          "startDate",
          "endDate",
          label,
          notes,
          "createdAtMs",
          "workshopId"
        FROM scheduled_tech_statuses
        ORDER BY "createdAtMs" DESC
      `
    );

    res.json(result.rows);
  } catch (error) {
    console.error("GET /api/scheduled-tech-statuses error:", error);
    res.status(500).json({
      error: "Error cargando estados técnicos programados",
    });
  }
});

/* =========================================================
   PARTES DE TRABAJO: lectura del papel y correspondencias
========================================================= */

/** Correspondencias artículo → entrada rápida de un taller. */
app.get("/api/partes-trabajo/articulos", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const workshopId = String(req.query.workshopId || "");

    const result = await db.query(
      `SELECT clave, "templateKey", descripcion
       FROM erp_articulo_plantilla
       WHERE "workshopId" = $1`,
      [workshopId]
    );

    const mapa: Record<string, string> = {};

    for (const row of result.rows) mapa[row.clave] = row.templateKey;

    res.json({ workshopId, mapa, filas: result.rows });
  } catch (error) {
    console.error("GET /api/partes-trabajo/articulos error:", error);
    res.status(500).json({ error: "Error cargando las correspondencias de artículos" });
  }
});

/**
 * Enseña qué es un artículo. Upsert fila a fila, nunca reemplazando la
 * colección entera: es el error que ya ha costado varias pérdidas de datos.
 */
app.put("/api/partes-trabajo/articulos", requireSupervisorRole, async (req, res) => {
  /*
   * Una conexión para toda la transacción. Con `db.query("BEGIN")` sobre el
   * pool, BEGIN y COMMIT podían ir por conexiones distintas: no había
   * transacción, y una conexión podía quedarse colgada con una a medias.
   */
  let tx: PoolClient | undefined;
  try {
    const workshopId = String(req.body?.workshopId || "");

    const entradas = Array.isArray(req.body?.articulos) ? req.body.articulos : [];

    if (entradas.length === 0) {
      return res.status(400).json({ error: "No se ha enviado ningún artículo" });
    }

    const now = Date.now();

    tx = await db.connect();
    await tx.query("BEGIN");

    for (const entrada of entradas) {
      const clave = String(entrada?.clave || "").trim();
      const templateKey = String(entrada?.templateKey || "").trim();

      if (!clave || !templateKey) continue;

      await tx.query(
        `INSERT INTO erp_articulo_plantilla (
           "workshopId", clave, "templateKey", descripcion, "createdAtMs", "updatedAtMs"
         )
         VALUES ($1, $2, $3, $4, $5, $5)
         ON CONFLICT ("workshopId", clave)
         DO UPDATE SET
           "templateKey" = EXCLUDED."templateKey",
           descripcion = EXCLUDED.descripcion,
           "updatedAtMs" = EXCLUDED."updatedAtMs"`,
        [workshopId, clave, templateKey, String(entrada?.descripcion || ""), now]
      );
    }

    await tx.query("COMMIT");

    res.json({ ok: true });
  } catch (error) {
    await tx?.query("ROLLBACK").catch(() => {});
    console.error("PUT /api/partes-trabajo/articulos error:", error);
    res.status(500).json({ error: "Error guardando las correspondencias de artículos" });
  } finally {
    tx?.release();
  }
});

/**
 * Olvida una correspondencia. Al volver a aparecer ese artículo se preguntará
 * otra vez, que es lo que se quiere cuando se enseñó mal.
 */
app.delete("/api/partes-trabajo/articulos", requireSupervisorRole, async (req, res) => {
  try {
    const workshopId = String(req.query.workshopId || "");
    const clave = String(req.query.clave || "").trim();

    if (!clave) {
      return res.status(400).json({ error: "Falta la clave del artículo" });
    }

    const result = await db.query(
      `DELETE FROM erp_articulo_plantilla
       WHERE "workshopId" = $1 AND clave = $2`,
      [workshopId, clave]
    );

    res.json({ ok: true, borradas: result.rowCount ?? 0 });
  } catch (error) {
    console.error("DELETE /api/partes-trabajo/articulos error:", error);
    res.status(500).json({ error: "Error olvidando la correspondencia" });
  }
});

/**
 * Lee un parte de trabajo escaneado y devuelve sus campos.
 *
 * Solo extrae: no crea trabajos ni decide nada. Lo que salga de aquí lo revisa
 * una persona antes de que se convierta en tarea, porque un OCR de un papel
 * escaneado se equivoca y una matrícula mal leída manda el trabajo al vehículo
 * equivocado.
 */
app.post("/api/partes-trabajo/leer", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    if (!hasAi()) {
      return res.status(503).json({
        error: "La lectura de partes por IA no está configurada (OPENAI_API_KEY).",
      });
    }

    // El escáner del taller produce PDF y el ERP se captura con Impr Pant, así
    // que llegan las dos cosas. Un PDF NO puede ir como imagen: el proveedor lo
    // rechaza, y ése era el motivo de que subir el parte tal cual salía del
    // escáner no funcionase.
    const adjuntos: string[] = Array.isArray(req.body?.imagenes)
      ? req.body.imagenes.filter((u: unknown) => typeof u === "string" && u)
      : [];

    if (adjuntos.length === 0) {
      return res.status(400).json({ error: "No se ha enviado ningún parte" });
    }

    const esPdf = (u: string) => /^data:application\/pdf[;,]/i.test(u) || /\.pdf($|\?)/i.test(u);

    const imagenes = adjuntos.filter((u) => !esPdf(u));

    const archivos = adjuntos
      .filter(esPdf)
      .map((dataUri, i) => ({ nombre: `parte-${i + 1}.pdf`, dataUri }));

    const datos = await extractJson({
      strict: true,
      /*
       * Tokens de sobra. Con 2000, un parte largo —muchas líneas de material
       * y servicios— devolvía el JSON a medias y salía «la respuesta del
       * modelo llegó cortada». Además, con un modelo razonador lo que piensa
       * antes de contestar también descuenta de aquí (ver el OCR de la
       * matrícula en server/recepcionVehiculos/router.ts). Un parte entero
       * no pasa de unos miles de tokens; el tope es para no desbocarse, no
       * para ahorrar.
       */
      maxTokens: 16000,
      images: imagenes,
      archivos,
      system: [
        "Eres un lector de partes de trabajo de un taller de neumáticos.",
        "Te llega una de estas dos cosas, y de ambas se saca lo mismo:",
        "- El parte IMPRESO y escaneado, con cabecera del taller, cliente y la",
        "  tabla PRODUCTOS Y SERVICIOS.",
        "- Una CAPTURA DE PANTALLA del ERP (Formulario de Partes de Trabajo),",
        "  con la rejilla de líneas. Ahí la matrícula suele estar abajo, en un",
        "  rótulo del tipo CAMION-8072MNC: devuelve solo la matrícula (8072MNC).",
        "  Las columnas son Descripcion, Uds., Dto., Precio U., Precio T., PVP.",
        "  Usa Uds. como unidades y Precio U. como precio unitario.",
        "Devuelve SOLO un JSON con esta forma exacta:",
        "{",
        '  "numero": string,            // el "PT Nº" del parte',
        '  "fecha": string,             // "YYYY-MM-DD"',
        '  "horaEntrada": string,       // "HH:MM:SS" de la casilla Entrada',
        '  "matricula": string,',
        '  "clienteNombre": string,',
        '  "clienteTelefono": string,',
        '  "cif": string,',
        '  "km": number|null,',
        '  "lineas": [                  // tabla PRODUCTOS Y SERVICIOS',
        '    { "descripcion": string, "unidades": number,',
        '      "precioUnitario": number|null, "precioTotal": number|null,',
        '      "pvp": number|null }',
        "  ]",
        "}",
        "",
        "Reglas:",
        "- Copia las descripciones TAL CUAL aparecen, sin corregir ni traducir.",
        "- Los números vienen en formato español (1.234,56): devuélvelos como",
        "  número JSON (1234.56).",
        "- Incluye TODAS las líneas, también las de precio 0.",
        "- Si un campo no aparece en el papel, devuelve cadena vacía o null. No",
        "  te lo inventes: es preferible un hueco a un dato falso.",
      ].join("\n"),
    });

    res.json({
      ok: true,
      parte: {
        numero: String(datos?.numero || ""),
        fecha: String(datos?.fecha || ""),
        horaEntrada: String(datos?.horaEntrada || ""),
        matricula: String(datos?.matricula || ""),
        clienteNombre: String(datos?.clienteNombre || ""),
        clienteTelefono: String(datos?.clienteTelefono || ""),
        cif: String(datos?.cif || ""),
        km: datos?.km == null ? null : Number(datos.km),
        lineas: Array.isArray(datos?.lineas)
          ? datos.lineas.map((l: any) => ({
              descripcion: String(l?.descripcion || ""),
              unidades: Number(l?.unidades) || 0,
              precioUnitario: l?.precioUnitario == null ? null : Number(l.precioUnitario),
              precioTotal: l?.precioTotal == null ? null : Number(l.precioTotal),
              pvp: l?.pvp == null ? null : Number(l.pvp),
            }))
          : [],
      },
    });
  } catch (error: any) {
    console.error("POST /api/partes-trabajo/leer error:", error);
    res.status(502).json({
      error: `No se pudo leer el parte: ${error?.message || "error desconocido"}`,
    });
  }
});

/* =========================================================
   VACACIONES: cupo anual y modo de cómputo
========================================================= */

/**
 * Devuelve la configuración de un año: modo, días por defecto y los cupos
 * propios por técnico. La fila con "techName" = '' es el valor por defecto.
 */
app.get("/api/vacaciones-config", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const anio = Number(req.query.anio) || new Date().getFullYear();
    const workshopId = String(req.query.workshopId || "");

    const result = await db.query(
      `
        SELECT "techName", modo, "diasPorDefecto", dias
        FROM vacaciones_config
        WHERE "workshopId" = $1 AND anio = $2
      `,
      [workshopId, anio]
    );

    const porDefecto = result.rows.find((row) => !row.techName);

    const diasPorTecnico: Record<string, number> = {};

    for (const row of result.rows) {
      if (row.techName && row.dias != null) {
        diasPorTecnico[row.techName] = Number(row.dias);
      }
    }

    res.json({
      anio,
      workshopId,
      modo: porDefecto?.modo === "laborables" ? "laborables" : "naturales",
      diasPorDefecto:
        porDefecto?.diasPorDefecto != null ? Number(porDefecto.diasPorDefecto) : 30,
      diasPorTecnico,
    });
  } catch (error) {
    console.error("GET /api/vacaciones-config error:", error);
    res.status(500).json({ error: "Error cargando la configuración de vacaciones" });
  }
});

/**
 * Guarda la configuración de un año. Upsert fila a fila: un técnico sin cupo
 * propio se borra de la tabla en vez de guardarse a null, para que se vea claro
 * que hereda el valor por defecto.
 */
app.put("/api/vacaciones-config", requireSupervisorRole, async (req, res) => {
  /*
   * Una conexión para toda la transacción. Con `db.query("BEGIN")` sobre el
   * pool, BEGIN y COMMIT podían ir por conexiones distintas: no había
   * transacción, y una conexión podía quedarse colgada con una a medias.
   */
  let tx: PoolClient | undefined;
  try {
    const anio = Number(req.body?.anio);

    if (!Number.isInteger(anio) || anio < 2000 || anio > 2100) {
      return res.status(400).json({ error: "Año no válido" });
    }

    const workshopId = String(req.body?.workshopId || "");
    const modo = req.body?.modo === "laborables" ? "laborables" : "naturales";

    const diasPorDefecto = Number(req.body?.diasPorDefecto);

    if (!Number.isInteger(diasPorDefecto) || diasPorDefecto < 0 || diasPorDefecto > 366) {
      return res.status(400).json({ error: "Días por defecto no válidos" });
    }

    const diasPorTecnico =
      req.body?.diasPorTecnico && typeof req.body.diasPorTecnico === "object"
        ? (req.body.diasPorTecnico as Record<string, unknown>)
        : {};

    const now = Date.now();

    tx = await db.connect();
    await tx.query("BEGIN");

    await tx.query(
      `
        INSERT INTO vacaciones_config (
          "workshopId", anio, "techName", modo, "diasPorDefecto", dias,
          "createdAtMs", "updatedAtMs"
        )
        VALUES ($1, $2, '', $3, $4, NULL, $5, $5)
        ON CONFLICT ("workshopId", anio, "techName")
        DO UPDATE SET
          modo = EXCLUDED.modo,
          "diasPorDefecto" = EXCLUDED."diasPorDefecto",
          "updatedAtMs" = EXCLUDED."updatedAtMs"
      `,
      [workshopId, anio, modo, diasPorDefecto, now]
    );

    for (const [techName, valor] of Object.entries(diasPorTecnico)) {
      const nombre = String(techName || "").trim();
      if (!nombre) continue;

      const dias = Number(valor);

      // Sin cupo propio: se borra la fila y el técnico hereda el valor general.
      if (!Number.isInteger(dias) || dias < 0 || dias > 366) {
        await tx.query(
          `DELETE FROM vacaciones_config
           WHERE "workshopId" = $1 AND anio = $2 AND "techName" = $3`,
          [workshopId, anio, nombre]
        );
        continue;
      }

      await tx.query(
        `
          INSERT INTO vacaciones_config (
            "workshopId", anio, "techName", modo, "diasPorDefecto", dias,
            "createdAtMs", "updatedAtMs"
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
          ON CONFLICT ("workshopId", anio, "techName")
          DO UPDATE SET
            dias = EXCLUDED.dias,
            "updatedAtMs" = EXCLUDED."updatedAtMs"
        `,
        [workshopId, anio, nombre, modo, diasPorDefecto, dias, now]
      );
    }

    await tx.query("COMMIT");

    res.json({ ok: true });
  } catch (error) {
    await tx?.query("ROLLBACK").catch(() => {});
    console.error("PUT /api/vacaciones-config error:", error);
    res.status(500).json({ error: "Error guardando la configuración de vacaciones" });
  } finally {
    tx?.release();
  }
});

app.get("/api/agenda-date-reminders", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {
    const result = await db.query(
      `
        SELECT
          id,
          "workshopId",
          kind,
          title,
          "startDate",
          "endDate",
          color,
          notes,
          "techStatusId",
          "techName",
          "techStatus"
        FROM agenda_date_reminders
        ORDER BY "startDate" ASC, id ASC
      `
    );

    res.json(result.rows);
  } catch (error) {
    console.error("GET /api/agenda-date-reminders error:", error);
    res.status(500).json({
      error: "Error cargando recordatorios de agenda",
    });
  }
});

app.put("/api/agenda-date-reminders", requireSupervisorRole, async (req, res) => {
  /*
   * Una conexión para toda la transacción. Con `db.query("BEGIN")` sobre el
   * pool, BEGIN y COMMIT podían ir por conexiones distintas: no había
   * transacción, y una conexión podía quedarse colgada con una a medias.
   */
  let tx: PoolClient | undefined;
  try {
    const items = Array.isArray(req.body) ? req.body : [];

    // Upsert, NO reemplazo. Antes esto hacía DELETE de toda la tabla y volvía a
    // insertar la lista del cliente: la última pestaña que guardaba imponía su
    // copia y borraba lo que hubieran creado las demás (se perdieron
    // recordatorios reales así). Los borrados van por DELETE /:id.
    tx = await db.connect();
    await tx.query("BEGIN");

    for (const item of items) {
      await tx.query(
        `
          INSERT INTO agenda_date_reminders (
            id,
            "workshopId",
            kind,
            title,
            "startDate",
            "endDate",
            color,
            notes,
            "techStatusId",
            "techName",
            "techStatus"
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          ON CONFLICT (id)
          DO UPDATE SET
            "workshopId" = EXCLUDED."workshopId",
            kind = EXCLUDED.kind,
            title = EXCLUDED.title,
            "startDate" = EXCLUDED."startDate",
            "endDate" = EXCLUDED."endDate",
            color = EXCLUDED.color,
            notes = EXCLUDED.notes,
            "techStatusId" = EXCLUDED."techStatusId",
            "techName" = EXCLUDED."techName",
            "techStatus" = EXCLUDED."techStatus"
        `,
        [
          Number(item.id || Date.now()),
          item.workshopId ?? null,
          item.kind ?? "normal",
          String(item.title || ""),
          String(item.startDate || ""),
          String(item.endDate || ""),
          item.color ?? "red",
          item.notes ?? null,
          item.techStatusId ?? null,
          item.techName ?? null,
          item.techStatus ?? null,
        ]
      );
    }

    await tx.query("COMMIT");

    const result = await db.query(
      `
        SELECT
          id,
          "workshopId",
          kind,
          title,
          "startDate",
          "endDate",
          color,
          notes,
          "techStatusId",
          "techName",
          "techStatus"
        FROM agenda_date_reminders
        ORDER BY "startDate" ASC, id ASC
      `
    );

    res.json(result.rows);
  } catch (error) {
    await tx?.query("ROLLBACK").catch(() => null);

    console.error("PUT /api/agenda-date-reminders error:", error);
    res.status(500).json({
      error: "Error guardando recordatorios de agenda",
    });
  } finally {
    tx?.release();
  }
});

/** Borrado por elemento: sustituye al antiguo reemplazo completo de la tabla. */
app.delete("/api/agenda-date-reminders/:id", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "ID de recordatorio no válido" });
    }

    await db.query(`DELETE FROM agenda_date_reminders WHERE id = $1`, [id]);
    res.json({ ok: true, id });
  } catch (error) {
    console.error("DELETE /api/agenda-date-reminders/:id error:", error);
    res.status(500).json({ error: "Error eliminando el recordatorio" });


  }
});

/*
 * Programar el estado de un técnico (vacaciones, baja, otro taller) es cosa de
 * administradores: decide quién puede coger trabajo y alimenta el cuadro de
 * vacaciones. Un supervisor ya no escribe aquí —antes sí—, y el superadmin de
 * plataforma entra porque `getRoleFromRequestAsync` lo resuelve como "admin".
 */
app.put("/api/scheduled-tech-statuses", requireAdminRole, async (req, res) => {
  /*
   * Una conexión para toda la transacción. Con `db.query("BEGIN")` sobre el
   * pool, BEGIN y COMMIT podían ir por conexiones distintas: no había
   * transacción, y una conexión podía quedarse colgada con una a medias.
   */
  let tx: PoolClient | undefined;
  try {
    const items = Array.isArray(req.body) ? req.body : [];

    // Upsert, NO reemplazo: vaciar la tabla hacía que una pestaña con datos
    // antiguos borrase los estados creados desde otra. Los borrados van por
    // DELETE /:id.
    tx = await db.connect();
    await tx.query("BEGIN");

    for (const item of items) {
      await tx.query(
        `
          INSERT INTO scheduled_tech_statuses (
            id,
            "techName",
            status,
            "startDate",
            "endDate",
            label,
            notes,
            "createdAtMs",
            "workshopId"
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          ON CONFLICT (id)
          DO UPDATE SET
            "techName" = EXCLUDED."techName",
            status = EXCLUDED.status,
            "startDate" = EXCLUDED."startDate",
            "endDate" = EXCLUDED."endDate",
            label = EXCLUDED.label,
            notes = EXCLUDED.notes,
            "createdAtMs" = EXCLUDED."createdAtMs",
            "workshopId" = EXCLUDED."workshopId"
        `,
        [
          String(item.id),
          String(item.techName || ""),
          String(item.status || "disponible"),
          String(item.startDate || ""),
          String(item.endDate || ""),
          item.label ?? null,
          item.notes ?? null,
          Number(item.createdAtMs || Date.now()),
          item.workshopId ?? null,
        ]
      );
    }

    await tx.query("COMMIT");

    const result = await db.query(
      `
        SELECT
          id,
          "techName",
          status,
          "startDate",
          "endDate",
          label,
          notes,
          "createdAtMs",
          "workshopId"
        FROM scheduled_tech_statuses
        ORDER BY "createdAtMs" DESC
      `
    );

    res.json(result.rows);
  } catch (error) {
    await tx?.query("ROLLBACK").catch(() => null);

    console.error("PUT /api/scheduled-tech-statuses error:", error);
    res.status(500).json({
      error: "Error guardando estados técnicos programados",
    });
  } finally {
    tx?.release();
  }
});

/** Borrado por elemento del estado programado de un técnico. */
app.delete("/api/scheduled-tech-statuses/:id", requireAdminRole, async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!id) return res.status(400).json({ error: "ID de estado no válido" });

    await db.query(`DELETE FROM scheduled_tech_statuses WHERE id = $1`, [id]);
    res.json({ ok: true, id });
  } catch (error) {
    console.error("DELETE /api/scheduled-tech-statuses/:id error:", error);
    res.status(500).json({ error: "Error eliminando el estado programado" });
  }
});


app.put("/api/scheduled-jobs", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const items = Array.isArray(req.body) ? req.body : [];
    const now = Date.now();

    if (items.length === 0) {
      console.warn(
        "PUT /api/scheduled-jobs recibido vacío. No se borra la agenda por seguridad."
      );

      const current = await db.query(`
        SELECT data
        FROM scheduled_jobs
        WHERE COALESCE(data::jsonb->>'status', '') <> 'eliminado'
          AND data::jsonb->>'deletedAtMs' IS NULL
        ORDER BY id ASC
      `);

      res.json(current.rows.map((row) => row.data));
      return;
    }

    for (const item of items) {
      if (!item || item.id == null) continue;

      const incomingStatus = String(item.status || "").toLowerCase().trim();

      const existing = await db.query(
        `
        SELECT data
        FROM scheduled_jobs
        WHERE id = $1
        LIMIT 1
        `,
        [item.id]
      );

      const existingData = existing.rows[0]?.data ?? null;
      const existingStatus = String(existingData?.status || "")
        .toLowerCase()
        .trim();

      const existingBorrada =
        existingStatus === "eliminado" ||
        existingData?.deletedAtMs != null;

      if (existingBorrada && incomingStatus !== "eliminado") {
        console.warn(
          `PUT /api/scheduled-jobs ignorado: intento de reactivar cita eliminada id=${item.id}`
        );
        continue;
      }

      // Solo 'eliminado' borra: 'cancelado' se queda visible en la agenda.
      const nextItem =
        incomingStatus === "eliminado"
          ? {
              ...item,
              status: incomingStatus,
              deletedAtMs: item.deletedAtMs ?? now,
            }
          : item;

      /*
       * La pantalla manda la agenda ENTERA cada vez que se toca una cita,
       * pasadas incluidas. Reescribirlas todas eran millones de escrituras en
       * `scheduled_jobs`; ahora solo se escribe la que llega distinta de como
       * está guardada.
       */
      if (existingData != null && mismoJson(existingData, nextItem)) continue;

      await db.query(
        `
          INSERT INTO scheduled_jobs (id, data, "updatedAtMs")
          VALUES ($1, $2, $3)
          ON CONFLICT (id)
          DO UPDATE SET
            data = EXCLUDED.data,
            "updatedAtMs" = EXCLUDED."updatedAtMs"
        `,
        [nextItem.id, JSON.stringify(nextItem), now]
      );
    }

    const current = await db.query(`
      SELECT data
      FROM scheduled_jobs
      -- Las citas canceladas SIGUEN en la agenda (se pintan en rojo como
      -- histórico). Solo se ocultan las borradas de verdad, que son las que
      -- llevan deletedAtMs o el estado 'eliminado'.
      WHERE COALESCE(data::jsonb->>'status', '') <> 'eliminado'
        AND data::jsonb->>'deletedAtMs' IS NULL
      ORDER BY id ASC
    `);

    res.json(current.rows.map((row) => row.data));
  } catch (error) {
    console.error("PUT /api/scheduled-jobs error:", error);
    res.status(500).json({ error: "Error guardando citas programadas" });
  }
});

/**
 * Cambia el estado de UNA cita.
 *
 * El PUT del listado completo reescribe todas las citas de la agenda (un SELECT
 * y un INSERT por cita), así que para un cambio de estado suelto es lento y
 * frágil. Aquí solo se toca la fila afectada y el cliente recibe un error claro
 * si algo falla, en vez de que el cambio se pierda en silencio.
 */
app.put("/api/scheduled-jobs/:id/status", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "ID de cita inválido" });
    }

    const status = String(req.body?.status || "").toLowerCase().trim();

    const allowedStatuses = ["programado", "realizado", "cerrado"];

    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({ error: `Estado de cita no válido: ${status}` });
    }

    const now = Date.now();

    const current = await db.query(
      `
      SELECT data
      FROM scheduled_jobs
      WHERE id = $1
      LIMIT 1
      `,
      [id]
    );

    if (current.rowCount === 0) {
      return res.status(404).json({ error: "Cita no encontrada" });
    }

    const currentData = current.rows[0].data ?? {};

    const currentStatus = String(currentData.status || "").toLowerCase().trim();

    // Una cita borrada no se reactiva cambiándole el estado.
    if (["cancelado", "eliminado"].includes(currentStatus)) {
      return res.status(409).json({ error: "La cita ya está cancelada o eliminada" });
    }

    const nextData = {
      ...currentData,
      status,
      realizadoAtMs: status === "realizado" ? now : null,
    };

    const result = await db.query(
      `
      UPDATE scheduled_jobs
      SET
        data = $2,
        "updatedAtMs" = $3
      WHERE id = $1
      RETURNING data
      `,
      [id, JSON.stringify(nextData), now]
    );

    res.json({
      ok: true,
      scheduledJob: result.rows[0].data,
    });
  } catch (error) {
    console.error("PUT /api/scheduled-jobs/:id/status error:", error);
    res.status(500).json({ error: "Error cambiando el estado de la cita" });
  }
});

/**
 * Cancela UNA cita sin borrarla: se queda en la agenda, en rojo, como
 * histórico de que ese hueco estaba reservado y se anuló. El borrado real
 * sigue siendo el DELETE de más abajo.
 */
app.put("/api/scheduled-jobs/:id/cancelar", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "ID de cita inválido" });
    }

    const now = Date.now();

    const current = await db.query(
      `
      SELECT data
      FROM scheduled_jobs
      WHERE id = $1
      LIMIT 1
      `,
      [id]
    );

    if (current.rowCount === 0) {
      return res.status(404).json({ error: "Cita no encontrada" });
    }

    const currentData = current.rows[0].data ?? {};

    if (currentData.deletedAtMs != null || currentData.status === "eliminado") {
      return res.status(409).json({ error: "La cita ya está eliminada" });
    }

    const nextData = {
      ...currentData,
      status: "cancelado",
      cancelledAtMs: currentData.cancelledAtMs ?? now,
      motivoCancelacion:
        typeof req.body?.motivo === "string" && req.body.motivo.trim()
          ? req.body.motivo.trim()
          : currentData.motivoCancelacion ?? null,
    };

    const result = await db.query(
      `
      UPDATE scheduled_jobs
      SET
        data = $2,
        "updatedAtMs" = $3
      WHERE id = $1
      RETURNING data
      `,
      [id, JSON.stringify(nextData), now]
    );

    // Si la cita venía de un recordatorio de caducidad, este vuelve a un estado
    // coherente, igual que al borrarla.
    await db.query(
      `UPDATE recordatorios_caducidad
       SET estado = CASE
             WHEN whatsapp_estado = 'enviado' OR sms_estado = 'enviado' THEN 'AVISADO'
             ELSE 'PENDIENTE'
           END,
           cita_id = NULL,
           actualizado_en_ms = $2
       WHERE cita_id = $1 AND estado = 'CONVERTIDO_EN_CITA'`,
      [id, now]
    ).catch((e) => console.error("Error revirtiendo recordatorio de caducidad:", e));

    res.json({ ok: true, scheduledJob: result.rows[0].data });
  } catch (error) {
    console.error("PUT /api/scheduled-jobs/:id/cancelar error:", error);
    res.status(500).json({ error: "Error cancelando la cita" });
  }
});

app.delete("/api/scheduled-jobs/:id", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "ID de cita inválido" });
    }

    const deletedAtMs = Date.now();

    const current = await db.query(
      `
      SELECT data
      FROM scheduled_jobs
      WHERE id = $1
      LIMIT 1
      `,
      [id]
    );

    if (current.rowCount === 0) {
      return res.status(404).json({ error: "Cita no encontrada" });
    }

    const currentData = current.rows[0].data ?? {};

    const nextData = {
      ...currentData,
      status: "cancelado",
      deletedAtMs,
    };

    const result = await db.query(
      `
      UPDATE scheduled_jobs
      SET
        data = $2,
        "updatedAtMs" = $3
      WHERE id = $1
      RETURNING data
      `,
      [id, JSON.stringify(nextData), deletedAtMs]
    );

    // Si la cita venía de un recordatorio de caducidad, este vuelve a un
    // estado coherente: AVISADO si ya se avisó al cliente, PENDIENTE si no.
    await db.query(
      `UPDATE recordatorios_caducidad
       SET estado = CASE
             WHEN whatsapp_estado = 'enviado' OR sms_estado = 'enviado' THEN 'AVISADO'
             ELSE 'PENDIENTE'
           END,
           cita_id = NULL,
           actualizado_en_ms = $2
       WHERE cita_id = $1 AND estado = 'CONVERTIDO_EN_CITA'`,
      [id, deletedAtMs]
    ).catch((e) => console.error("Error revirtiendo recordatorio de caducidad:", e));

    res.json({
      ok: true,
      scheduledJob: result.rows[0].data,
    });
  } catch (error) {
    console.error("DELETE /api/scheduled-jobs/:id error:", error);
    res.status(500).json({ error: "Error eliminando cita programada" });
  }
});

/* =========================================================
   RECORDATORIOS DE CADUCIDAD (tacógrafo; ampliable a ITV,
   revisiones, calibraciones, documentación...)
========================================================= */

const CADUCIDAD_NOTIFY_HOUR = process.env.CADUCIDAD_NOTIFY_HOUR || "08:00";
const CADUCIDAD_CHECK_INTERVAL_MS = 5 * 60 * 1000;
// Estados generales: PENDIENTE → AVISADO → RESPONDIDO → CONVERTIDO_EN_CITA,
// con CADUCADO / CANCELADO / ERROR_ENVIO como salidas laterales.

// Fechas TEXT 'YYYY-MM-DD' (convención de la agenda). Aritmética en UTC para
// evitar sorpresas de DST: solo se suma/resta días sobre la fecha calendario.
function addDaysToDateKey(dateKey: string, days: number): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || "").trim());
  if (!match) return null;
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const next = new Date(utc + days * 24 * 60 * 60 * 1000);
  const y = next.getUTCFullYear();
  const m = String(next.getUTCMonth() + 1).padStart(2, "0");
  const d = String(next.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// Si el aviso cae en sábado/domingo se retrocede al viernes: la antelación
// nunca baja del mínimo (15 → 16 o 17 días si hace falta).
function ajustarADiaLaborable(dateKey: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || "").trim());
  if (!match) return null;
  const dow = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  ).getUTCDay();
  if (dow === 6) return addDaysToDateKey(dateKey, -1);
  if (dow === 0) return addDaysToDateKey(dateKey, -2);
  return dateKey;
}

function calcularFechaAvisoCaducidad(fechaCaducidad: string, diasAntelacion: number) {
  const base = addDaysToDateKey(fechaCaducidad, -Math.max(0, Math.trunc(diasAntelacion)));
  return base ? ajustarADiaLaborable(base) : null;
}

function normalizeCaducidadInput(body: any) {
  const fechaCaducidad = String(body?.fecha_caducidad || "").trim();
  const diasAntelacionRaw = Number(body?.dias_antelacion);
  const diasAntelacion =
    Number.isFinite(diasAntelacionRaw) && diasAntelacionRaw >= 0
      ? Math.trunc(diasAntelacionRaw)
      : 15;

  const diasAntelacion2Raw = Number(body?.dias_antelacion2);
  const diasAntelacion2 =
    Number.isFinite(diasAntelacion2Raw) && diasAntelacion2Raw >= 0
      ? Math.trunc(diasAntelacion2Raw)
      : 7;

  const telefono = String(body?.telefono || "").trim();
  const fechaAviso = calcularFechaAvisoCaducidad(fechaCaducidad, diasAntelacion);
  const fechaAviso2 = calcularFechaAvisoCaducidad(fechaCaducidad, diasAntelacion2);

  const errors: string[] = [];
  if (!telefono || !normalizeSpanishPhone(telefono)) errors.push("Teléfono obligatorio");
  if (!fechaAviso) errors.push("Fecha de caducidad inválida (formato YYYY-MM-DD)");
  if (!String(body?.matricula || "").trim()) errors.push("Matrícula obligatoria");

  return {
    errors,
    values: {
      workshopId: body?.workshopId != null ? String(body.workshopId) : null,
      cliente_nombre: String(body?.cliente_nombre || "").trim(),
      vehiculo: String(body?.vehiculo || "").trim(),
      matricula: String(body?.matricula || "").trim().toUpperCase(),
      unidad: String(body?.unidad || "").trim(),
      telefono,
      tipo_caducidad: String(body?.tipo_caducidad || "tacografo").trim() || "tacografo",
      fecha_caducidad: fechaCaducidad,
      dias_antelacion: diasAntelacion,
      fecha_aviso: fechaAviso || "",
      dias_antelacion2: diasAntelacion2,
      fecha_aviso2: fechaAviso2 || "",
      enviar_whatsapp: body?.enviar_whatsapp !== false,
      enviar_sms: body?.enviar_sms !== false,
      observaciones: String(body?.observaciones || "").trim(),
    },
  };
}

function formatSpanishDateKey(dateKey: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ""));
  if (!match) return dateKey;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

const CADUCIDAD_TALLER_PHONE = process.env.CADUCIDAD_TALLER_PHONE || "977 21 00 00";

function buildCaducidadSmsBody(rec: any) {
  return (
    `Recordatorio: la revision del tacografo del vehiculo ${rec.matricula} ` +
    `caduca el ${formatSpanishDateKey(rec.fecha_caducidad)}. ` +
    `Reserve cita en ${CADUCIDAD_TALLER_PHONE}.`
  );
}

async function sendCaducidadWhatsApp(rec: any) {
  const to = normalizeSpanishPhone(rec.telefono);
  if (!to) return null;

  const contentSid = process.env.TWILIO_CADUCIDAD_CONTENT_SID || "";

  if (contentSid) {
    // Plantilla aprobada (necesaria al iniciar conversación fuera de la ventana 24h):
    // {{1}} nombre, {{2}} matrícula, {{3}} fecha caducidad, {{4}} teléfono taller.
    return twilioClient.messages.create({
      from: process.env.TWILIO_WHATSAPP_FROM || "whatsapp:+34610473079",
      to: `whatsapp:${to}`,
      contentSid,
      contentVariables: JSON.stringify({
        "1": rec.cliente_nombre || "cliente",
        "2": rec.matricula || "-",
        "3": formatSpanishDateKey(rec.fecha_caducidad),
        "4": CADUCIDAD_TALLER_PHONE,
      }),
    });
  }

  // Sin plantilla específica: texto libre (solo entrega dentro de la ventana de 24h).
  return twilioClient.messages.create({
    from: process.env.TWILIO_WHATSAPP_FROM || "whatsapp:+34610473079",
    to: `whatsapp:${to}`,
    body:
      `Hola, ${rec.cliente_nombre || "cliente"}.\n\n` +
      `Le recordamos que la revisión del tacógrafo del vehículo ${rec.matricula} ` +
      `caduca el ${formatSpanishDateKey(rec.fecha_caducidad)}.\n\n` +
      `Puede reservar cita respondiendo a este mensaje o llamándonos al ${CADUCIDAD_TALLER_PHONE}.`,
  });
}

async function sendCaducidadSms(rec: any) {
  const to = normalizeSpanishPhone(rec.telefono);
  if (!to) return null;

  const from = process.env.TWILIO_SMS_FROM || "";
  if (!from) {
    throw Object.assign(new Error("TWILIO_SMS_FROM no configurado"), { code: "SMS_NOT_CONFIGURED" });
  }

  return twilioClient.messages.create({
    from,
    to,
    body: buildCaducidadSmsBody(rec),
  });
}

async function getCaducidadById(id: number) {
  const result = await db.query(
    `SELECT * FROM recordatorios_caducidad WHERE id = $1 LIMIT 1`,
    [id]
  );
  return result.rows[0] ?? null;
}

/**
 * Envía los avisos de un recordatorio por los canales activos que sigan en
 * 'pendiente'. Idempotente: cada canal se marca 'enviado' (con sid y timestamp)
 * en cuanto Twilio acepta el mensaje, así una segunda ejecución no reenvía.
 * ronda 1 = primer aviso (dias_antelacion); ronda 2 = segundo aviso (dias_antelacion2).
 */
async function enviarAvisosCaducidad(recId: number, ronda: 1 | 2 = 1) {
  const rec = await getCaducidadById(recId);
  if (!rec) return { ok: false, error: "Recordatorio no encontrado" };

  if (["CANCELADO", "CONVERTIDO_EN_CITA", "CADUCADO"].includes(rec.estado)) {
    return { ok: false, error: `El recordatorio está en estado ${rec.estado}` };
  }

  const cols =
    ronda === 2
      ? { wa: "whatsapp2_estado", waSid: "whatsapp2_sid", waAt: "whatsapp2_enviado_en_ms",
          sms: "sms2_estado", smsSid: "sms2_sid", smsAt: "sms2_enviado_en_ms" }
      : { wa: "whatsapp_estado", waSid: "whatsapp_sid", waAt: "whatsapp_enviado_en_ms",
          sms: "sms_estado", smsSid: "sms_sid", smsAt: "sms_enviado_en_ms" };

  const nowMs = Date.now();
  const errores: string[] = [];

  if (rec.enviar_whatsapp && rec[cols.wa] === "pendiente") {
    try {
      const message = await sendCaducidadWhatsApp(rec);
      if (message) {
        await db.query(
          `UPDATE recordatorios_caducidad
           SET ${cols.wa} = 'enviado', ${cols.waSid} = $2,
               ${cols.waAt} = $3, actualizado_en_ms = $3
           WHERE id = $1 AND ${cols.wa} = 'pendiente'`,
          [rec.id, message.sid, nowMs]
        );
        console.log(`Caducidad ${rec.id} (ronda ${ronda}): WhatsApp enviado sid=${message.sid}`);
      }
    } catch (error: any) {
      errores.push(`WhatsApp: ${error?.message || "error"}`);
      await db.query(
        `UPDATE recordatorios_caducidad
         SET ${cols.wa} = 'error', ultimo_error = $2, actualizado_en_ms = $3
         WHERE id = $1`,
        [rec.id, String(error?.message || "Error WhatsApp"), nowMs]
      );
      console.error(`Caducidad ${rec.id} (ronda ${ronda}): error WhatsApp`, {
        message: error?.message,
        code: error?.code,
        moreInfo: error?.moreInfo,
      });
    }
  }

  if (rec.enviar_sms && rec[cols.sms] === "pendiente") {
    try {
      const message = await sendCaducidadSms(rec);
      if (message) {
        await db.query(
          `UPDATE recordatorios_caducidad
           SET ${cols.sms} = 'enviado', ${cols.smsSid} = $2,
               ${cols.smsAt} = $3, actualizado_en_ms = $3
           WHERE id = $1 AND ${cols.sms} = 'pendiente'`,
          [rec.id, message.sid, nowMs]
        );
        console.log(`Caducidad ${rec.id} (ronda ${ronda}): SMS enviado sid=${message.sid}`);
      }
    } catch (error: any) {
      errores.push(`SMS: ${error?.message || "error"}`);
      await db.query(
        `UPDATE recordatorios_caducidad
         SET ${cols.sms} = 'error', ultimo_error = $2, actualizado_en_ms = $3
         WHERE id = $1`,
        [rec.id, String(error?.message || "Error SMS"), nowMs]
      );
      console.error(`Caducidad ${rec.id} (ronda ${ronda}): error SMS`, error?.message);
    }
  }

  // Estado general según el resultado de los canales de esta ronda
  const after = await getCaducidadById(rec.id);
  const canalOk =
    (after.enviar_whatsapp && after[cols.wa] === "enviado") ||
    (after.enviar_sms && after[cols.sms] === "enviado");
  const canalPendiente =
    (after.enviar_whatsapp && after[cols.wa] === "pendiente") ||
    (after.enviar_sms && after[cols.sms] === "pendiente");

  if (["PENDIENTE", "ERROR_ENVIO", "AVISADO"].includes(after.estado)) {
    const nextEstado = canalOk ? "AVISADO" : canalPendiente ? after.estado : "ERROR_ENVIO";
    if (nextEstado !== after.estado) {
      await db.query(
        `UPDATE recordatorios_caducidad SET estado = $2, actualizado_en_ms = $3 WHERE id = $1`,
        [rec.id, nextEstado, nowMs]
      );
    }
  }

  return { ok: errores.length === 0, errores, recordatorio: await getCaducidadById(rec.id) };
}

let caducidadCheckerRunning = false;
async function checkCaducidadRecordatorios() {
  if (caducidadCheckerRunning) return;
  caducidadCheckerRunning = true;
  try {
    const zoned = getZonedDateTimeParts(new Date(), AGENDA_TIME_ZONE);
    const [h, m] = CADUCIDAD_NOTIFY_HOUR.split(":").map(Number);
    if (zoned.minutesOfDay < h * 60 + (m || 0)) return;

    const todayKey = zoned.dateKey;

    // Caducados sin cita → CADUCADO (deja de avisarse)
    await db.query(
      `UPDATE recordatorios_caducidad
       SET estado = 'CADUCADO', actualizado_en_ms = $2
       WHERE fecha_caducidad < $1
         AND estado IN ('PENDIENTE', 'AVISADO', 'ERROR_ENVIO', 'RESPONDIDO')`,
      [todayKey, Date.now()]
    );

    // Ronda 1 (dias_antelacion, por defecto 15 días)
    const ronda1 = await db.query(
      `SELECT id FROM recordatorios_caducidad
       WHERE fecha_aviso <= $1
         AND estado = 'PENDIENTE'
       ORDER BY fecha_aviso ASC, id ASC`,
      [todayKey]
    );

    for (const row of ronda1.rows) {
      await enviarAvisosCaducidad(Number(row.id), 1);
    }

    // Ronda 2 (dias_antelacion2, por defecto 7 días): solo si ya se avisó antes
    // y algún canal activo sigue pendiente de la segunda tanda.
    const ronda2 = await db.query(
      `SELECT id FROM recordatorios_caducidad
       WHERE fecha_aviso2 <> ''
         AND fecha_aviso2 <= $1
         AND estado IN ('AVISADO', 'RESPONDIDO')
         AND (
           (enviar_whatsapp AND whatsapp2_estado = 'pendiente')
           OR (enviar_sms AND sms2_estado = 'pendiente')
         )
       ORDER BY fecha_aviso2 ASC, id ASC`,
      [todayKey]
    );

    for (const row of ronda2.rows) {
      await enviarAvisosCaducidad(Number(row.id), 2);
    }
  } catch (error) {
    console.error("checkCaducidadRecordatorios error:", error);
  } finally {
    caducidadCheckerRunning = false;
  }
}

function startCaducidadRecordatoriosChecker() {
  console.log(`Avisos de caducidad de tacógrafo activos (a partir de las ${CADUCIDAD_NOTIFY_HOUR}).`);
  void checkCaducidadRecordatorios();
  setInterval(() => { void checkCaducidadRecordatorios(); }, CADUCIDAD_CHECK_INTERVAL_MS);

  /*
   * Worker de sincronización con TyreControl. Cada minuto, y solo hace algo si
   * las dos llaves están puestas: `cicloReparaciones` sale enseguida si no.
   * Va aquí y no en el cierre porque el técnico no puede esperar a otro sistema.
   */
  setInterval(() => {
    void cicloReparaciones().catch((e) => console.error("[TyreControl] worker:", e?.message));
  }, 60_000);
}

app.get("/api/recordatorios-caducidad", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const clauses: string[] = [];
    const params: any[] = [];
    const addClause = (sql: string, value: any) => {
      params.push(value);
      clauses.push(sql.replace("?", `$${params.length}`));
    };

    const q = req.query;
    if (q.estado) addClause(`estado = ?`, String(q.estado));
    else clauses.push(`estado <> 'CANCELADO'`);
    if (q.matricula) addClause(`matricula ILIKE ?`, `%${String(q.matricula)}%`);
    if (q.cliente) addClause(`cliente_nombre ILIKE ?`, `%${String(q.cliente)}%`);
    if (q.fechaAvisoDesde) addClause(`fecha_aviso >= ?`, String(q.fechaAvisoDesde));
    if (q.fechaAvisoHasta) addClause(`fecha_aviso <= ?`, String(q.fechaAvisoHasta));
    if (q.fechaCaducidadDesde) addClause(`fecha_caducidad >= ?`, String(q.fechaCaducidadDesde));
    if (q.fechaCaducidadHasta) addClause(`fecha_caducidad <= ?`, String(q.fechaCaducidadHasta));

    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const result = await db.query(
      `SELECT * FROM recordatorios_caducidad ${where} ORDER BY fecha_caducidad ASC, id ASC`,
      params
    );
    res.json(result.rows);
  } catch (error) {
    console.error("GET /api/recordatorios-caducidad error:", error);
    res.status(500).json({ error: "Error cargando recordatorios de caducidad" });
  }
});

app.get("/api/recordatorios-caducidad/:id", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const rec = await getCaducidadById(Number(req.params.id));
    if (!rec) return res.status(404).json({ error: "Recordatorio no encontrado" });
    res.json(rec);
  } catch (error) {
    console.error("GET /api/recordatorios-caducidad/:id error:", error);
    res.status(500).json({ error: "Error cargando el recordatorio" });
  }
});

app.post("/api/recordatorios-caducidad", requireSupervisorRole, async (req, res) => {
  try {
    const { errors, values } = normalizeCaducidadInput(req.body);
    if (errors.length) return res.status(400).json({ error: errors.join(". ") });

    const nowMs = Date.now();
    const result = await db.query(
      `INSERT INTO recordatorios_caducidad (
        "workshopId", cliente_nombre, vehiculo, matricula, unidad, telefono,
        tipo_caducidad, fecha_caducidad, dias_antelacion, fecha_aviso,
        dias_antelacion2, fecha_aviso2,
        enviar_whatsapp, enviar_sms, observaciones,
        creado_en_ms, actualizado_en_ms
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16)
      RETURNING *`,
      [
        values.workshopId, values.cliente_nombre, values.vehiculo, values.matricula,
        values.unidad, values.telefono, values.tipo_caducidad, values.fecha_caducidad,
        values.dias_antelacion, values.fecha_aviso,
        values.dias_antelacion2, values.fecha_aviso2,
        values.enviar_whatsapp, values.enviar_sms, values.observaciones, nowMs,
      ]
    );
    res.json(result.rows[0]);
  } catch (error: any) {
    if (error?.code === "23505") {
      return res.status(409).json({
        error: "Ya existe un recordatorio activo para esa matrícula, tipo y fecha de caducidad",
      });
    }
    console.error("POST /api/recordatorios-caducidad error:", error);
    res.status(500).json({ error: "Error creando el recordatorio" });
  }
});

app.put("/api/recordatorios-caducidad/:id", requireSupervisorRole, async (req, res) => {
  try {
    const rec = await getCaducidadById(Number(req.params.id));
    if (!rec) return res.status(404).json({ error: "Recordatorio no encontrado" });

    const { errors, values } = normalizeCaducidadInput({ ...rec, ...req.body });
    if (errors.length) return res.status(400).json({ error: errors.join(". ") });

    const nowMs = Date.now();

    // Si cambia la fecha de aviso hacia el futuro, se rearma el ciclo de avisos.
    const fechaCambia =
      values.fecha_caducidad !== rec.fecha_caducidad || values.fecha_aviso !== rec.fecha_aviso;
    const zoned = getZonedDateTimeParts(new Date(), AGENDA_TIME_ZONE);
    const rearmar =
      fechaCambia &&
      values.fecha_aviso > zoned.dateKey &&
      ["AVISADO", "ERROR_ENVIO", "CADUCADO"].includes(rec.estado);

    const result = await db.query(
      `UPDATE recordatorios_caducidad SET
        "workshopId" = $2, cliente_nombre = $3, vehiculo = $4, matricula = $5,
        unidad = $6, telefono = $7, tipo_caducidad = $8, fecha_caducidad = $9,
        dias_antelacion = $10, fecha_aviso = $11,
        dias_antelacion2 = $12, fecha_aviso2 = $13,
        enviar_whatsapp = $14, enviar_sms = $15, observaciones = $16,
        estado = $17, whatsapp_estado = $18, sms_estado = $19,
        whatsapp2_estado = $20, sms2_estado = $21,
        actualizado_en_ms = $22
      WHERE id = $1
      RETURNING *`,
      [
        rec.id, values.workshopId ?? rec.workshopId, values.cliente_nombre, values.vehiculo,
        values.matricula, values.unidad, values.telefono, values.tipo_caducidad,
        values.fecha_caducidad, values.dias_antelacion, values.fecha_aviso,
        values.dias_antelacion2, values.fecha_aviso2,
        values.enviar_whatsapp, values.enviar_sms, values.observaciones,
        rearmar ? "PENDIENTE" : rec.estado,
        rearmar ? "pendiente" : rec.whatsapp_estado,
        rearmar ? "pendiente" : rec.sms_estado,
        rearmar ? "pendiente" : rec.whatsapp2_estado,
        rearmar ? "pendiente" : rec.sms2_estado,
        nowMs,
      ]
    );
    res.json(result.rows[0]);
  } catch (error: any) {
    if (error?.code === "23505") {
      return res.status(409).json({
        error: "Ya existe un recordatorio activo para esa matrícula, tipo y fecha de caducidad",
      });
    }
    console.error("PUT /api/recordatorios-caducidad/:id error:", error);
    res.status(500).json({ error: "Error actualizando el recordatorio" });
  }
});

app.post("/api/recordatorios-caducidad/:id/cancelar", requireSupervisorRole, async (req, res) => {
  try {
    const result = await db.query(
      `UPDATE recordatorios_caducidad
       SET estado = 'CANCELADO', actualizado_en_ms = $2
       WHERE id = $1
       RETURNING *`,
      [Number(req.params.id), Date.now()]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Recordatorio no encontrado" });
    res.json(result.rows[0]);
  } catch (error) {
    console.error("POST /api/recordatorios-caducidad/:id/cancelar error:", error);
    res.status(500).json({ error: "Error cancelando el recordatorio" });
  }
});

// DELETE = cancelar (soft-delete, coherente con el resto de la agenda)
app.delete("/api/recordatorios-caducidad/:id", requireSupervisorRole, async (req, res) => {
  try {
    const result = await db.query(
      `UPDATE recordatorios_caducidad
       SET estado = 'CANCELADO', actualizado_en_ms = $2
       WHERE id = $1
       RETURNING *`,
      [Number(req.params.id), Date.now()]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Recordatorio no encontrado" });
    res.json({ ok: true, recordatorio: result.rows[0] });
  } catch (error) {
    console.error("DELETE /api/recordatorios-caducidad/:id error:", error);
    res.status(500).json({ error: "Error eliminando el recordatorio" });
  }
});

// Envío manual inmediato (WhatsApp y/o SMS según canal indicado o los flags)
app.post("/api/recordatorios-caducidad/:id/enviar", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const canal = String(req.body?.canal || "").trim(); // "", "whatsapp" o "sms"
    const rec = await getCaducidadById(id);
    if (!rec) return res.status(404).json({ error: "Recordatorio no encontrado" });

    // Reenvío explícito de un canal: se rearma ese canal a 'pendiente'
    if (canal === "whatsapp" || canal === "sms") {
      const col = canal === "whatsapp" ? "whatsapp_estado" : "sms_estado";
      const flag = canal === "whatsapp" ? "enviar_whatsapp" : "enviar_sms";
      await db.query(
        `UPDATE recordatorios_caducidad
         SET ${col} = 'pendiente', ${flag} = true, actualizado_en_ms = $2
         WHERE id = $1`,
        [id, Date.now()]
      );
    }

    const resultado = await enviarAvisosCaducidad(id);
    if (!resultado.ok && resultado.error) {
      return res.status(400).json({ error: resultado.error });
    }
    res.json({
      success: resultado.ok,
      errores: resultado.errores ?? [],
      recordatorio: resultado.recordatorio,
    });
  } catch (error) {
    console.error("POST /api/recordatorios-caducidad/:id/enviar error:", error);
    res.status(500).json({ error: "Error enviando el aviso" });
  }
});

// Vincular con una cita ya creada en la agenda
app.post("/api/recordatorios-caducidad/:id/convertir-cita", requireSupervisorRole, async (req, res) => {
  try {
    const citaId = Number(req.body?.citaId);
    if (!Number.isFinite(citaId)) {
      return res.status(400).json({ error: "Falta el identificador de la cita" });
    }

    const result = await db.query(
      `UPDATE recordatorios_caducidad
       SET estado = 'CONVERTIDO_EN_CITA', cita_id = $2, actualizado_en_ms = $3
       WHERE id = $1
       RETURNING *`,
      [Number(req.params.id), citaId, Date.now()]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Recordatorio no encontrado" });
    res.json(result.rows[0]);
  } catch (error) {
    console.error("POST /api/recordatorios-caducidad/:id/convertir-cita error:", error);
    res.status(500).json({ error: "Error convirtiendo el recordatorio en cita" });
  }
});

/* =========================================================
   AUTH
========================================================= */

app.post("/api/login", async (req, res) => {
  try {
    // AUTH_MODE=strict: solo se permite la sesión unificada (Supabase).
    if (getAuthMode() === "strict") {
      return res.status(410).json({
        error: "El acceso por contraseña compartida está deshabilitado. Usa tu usuario personal.",
      });
    }

    const { password, name } = req.body ?? {};

    const freno = await frenoLogin(req, res, "login-panel", String(name || ""));
    if (!freno) return;

    // 1) Usuarios creados en BD (con pantallas personalizadas)
    try {
      let dbUser: DbAppUser | null = null;
      const wantName = String(name || "").trim();
      if (wantName) {
        const users = await listDbAppUsers();
        dbUser = users.find(
          (u) => u.name.toLowerCase() === wantName.toLowerCase() && u.password && u.password === password
        ) ?? null;
      } else {
        dbUser = await findDbUserByPassword(password);
      }
      if (dbUser) {
        registrarExitoIntento(freno);
        return res.json({
          ok: true,
          role: dbUser.role,
          name: dbUser.name,
          allowedViews: dbUser.allowedViews,
        });
      }
    } catch (e) {
      console.error("login db users error:", e);
    }

    // 2) Usuarios fijos por variable de entorno
    const user = findUserByPassword(password);

    if (!user) {
      /*
       * Este login admite entrar SIN nombre: `findDbUserByPassword` busca por
       * contraseña y cualquier usuario cuya contraseña coincida vale. Así que
       * cada intento se prueba contra todas las cuentas a la vez, y el ámbito
       * que de verdad frena aquí es el de la IP. Exigir el nombre es cosa de la
       * fase de identidad; contar los fallos, de ahora.
       */
      registrarFalloIntento(freno);
      return res.status(401).json({
        error: "Contraseña incorrecta",
      });
    }

    registrarExitoIntento(freno);
    res.json({
      ok: true,
      role: user.role,
    });
  } catch (error) {
    console.error("POST /api/login error:", error);
    res.status(500).json({ error: "Error iniciando sesión" });
  }
});

// Login de la APK de Almacén: valida nombre + PIN contra perfiles_usuario
// (con service role; la tabla deja de ser legible por anon). Si la ficha está
// enlazada con Core, el nombre que vale es el de Core y una baja en Core
// impide entrar (ver core/nombreDeAcceso.ts). Después garantiza un
// usuario de Supabase Auth con email sintético y el PIN como contraseña.
// La APK hace después signInWithPassword y opera con sesión real (RLS).
/** La persona de Core enlazada con una ficha de Almacén, o `null`. */
async function personaDeCoreDeAlmacen(
  perfilId: string
): Promise<{ nombre: string | null; apellidos: string | null; activo: boolean } | null> {
  const { data: enlace, error } = await supabase
    .from("perfiles_usuario")
    .select("employee_id")
    .eq("id", perfilId)
    .maybeSingle();
  const employeeId = (enlace as { employee_id?: string | null } | null)?.employee_id;
  if (error || !employeeId) return null;
  const { data: persona, error: errPersona } = await supabase
    .from("sea_employees")
    .select("nombre, apellidos, activo")
    .eq("id", employeeId)
    .maybeSingle();
  if (errPersona || !persona) return null;
  const p = persona as { nombre: string | null; apellidos: string | null; activo: boolean | null };
  return { nombre: p.nombre, apellidos: p.apellidos, activo: p.activo !== false };
}

app.post("/api/almacen/login-operario", async (req, res) => {
  try {
    const nombre = String(req.body?.nombre || "").trim();
    const pin = String(req.body?.pin || "").trim();
    if (!nombre || pin.length < 4) {
      return res.status(400).json({ error: "Faltan nombre o PIN" });
    }

    const freno = await frenoLogin(req, res, "login-almacen", nombre);
    if (!freno) return;

    const { data: perfil } = await supabase
      .from("perfiles_usuario")
      .select("id, nombre, rol, ubicacion, activo, codigo_operario")
      .eq("codigo_operario", pin)
      .eq("activo", true)
      .maybeSingle();

    // La persona de Core, si la ficha está enlazada. En consultas aparte y
    // tolerantes: si la columna o la tabla no existen en esta base, la ficha
    // cuenta como sin enlazar y se entra como siempre.
    const core = perfil ? await personaDeCoreDeAlmacen(String(perfil.id)) : null;

    if (
      !perfil ||
      core?.activo === false ||
      !nombreValeParaEntrar(nombre, { nombreModulo: perfil.nombre, core })
    ) {
      registrarFalloIntento(freno);
      return res.status(401).json({ error: "Usuario o contraseña incorrectos" });
    }
    registrarExitoIntento(freno);

    // El usuario sintético sale del nombre de la FICHA, no del tecleado: ahora
    // se puede entrar escribiendo el nombre de Core, y el de la ficha es el
    // que no cambia (y da el mismo correo que ha dado siempre).
    const slug = String(perfil.nombre ?? nombre)
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const email = `apk-${slug}@mobilink-almacen.app`;

    // Supabase Auth: crear o sincronizar el usuario sintético de la APK.
    const { data: lista } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
    // Misma unión de `listUsers` que en el alta de operarios de taller: en la
    // rama de error `users` es `[]` y TypeScript deduce `never`.
    const usuarios = (lista?.users ?? []) as Array<{ id: string; email?: string | null }>;
    const existente = usuarios.find((u) => u.email === email);
    if (existente) {
      await supabase.auth.admin.updateUserById(existente.id, { password: pin });
    } else {
      const { error: createErr } = await supabase.auth.admin.createUser({
        email,
        password: pin,
        email_confirm: true,
      });
      if (createErr) throw new Error(createErr.message);
    }

    void registrarAuditoria({
      empresaId: process.env.DEFAULT_EMPRESA_ID || "00000000-0000-4000-a000-000000000001",
      accion: "auth.login-almacen-apk",
      detalle: { nombre, perfilId: perfil.id },
      ip: req.ip,
    });

    // La APK enseña este nombre: el de Core, si lo hay.
    const nombreCore = core ? [core.nombre, core.apellidos].filter(Boolean).join(" ").trim() : "";
    res.json({ ok: true, email, perfil: nombreCore ? { ...perfil, nombre: nombreCore } : perfil });
  } catch (error) {
    console.error("POST /api/almacen/login-operario error:", error);
    res.status(500).json({ error: "Error iniciando sesión" });
  }
});

// Puente SSO: entra al panel de taller con la sesión unificada (Supabase).
// Empareja el usuario unificado con un usuario del panel por nombre
// (username o nombre completo). Los superadmin entran como admin.
app.post("/api/login-sso", async (req, res) => {
  try {
    const auth = String(req.headers.authorization || "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!token) return res.status(401).json({ error: "Falta el token de sesión" });

    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) return res.status(401).json({ error: "Sesión no válida" });

    const r = await db.query(
      `SELECT a.username, a.nombre, a.activo, a.es_superadmin, a.empresa_id,
              coalesce((SELECT rol = 'admin' FROM adm_usuarios WHERE id = $1 AND activo), false) AS adm_admin
       FROM app_usuarios a WHERE a.id = $1`,
      [data.user.id]
    );
    const u = r.rows[0];
    if (!u || !u.activo) return res.status(403).json({ error: "Usuario no activo en la aplicación" });

    if (u.empresa_id) {
      void registrarAuditoria({
        empresaId: u.empresa_id,
        userId: data.user.id,
        accion: "auth.login-sso",
        detalle: { username: u.username },
        ip: req.ip,
      });
    }

    /*
     * ── Este endpoint ya NO devuelve ninguna contraseña ─────────────────────
     *
     * Devolvía `adminToken`, y ahí estaban las dos peores fugas del panel:
     *
     *   · para un usuario con ficha en `app_users`, la contraseña EN CLARO de
     *     ese usuario (`panelUser.password`);
     *   · para un superadministrador o un admin de administración,
     *     `process.env.ADMIN_PASSWORD`: la contraseña maestra compartida del
     *     panel entero.
     *
     * El navegador la guardaba en `localStorage` («sea-admin-token»), la mandaba
     * en cada petición y la incrustaba en las URLs de los PDF. Con eso, un XSS,
     * un puesto compartido o una copia de seguridad de Android bastaban para
     * llevarse una credencial que no caduca, no se puede revocar y es la misma
     * para todos. Y no hacía falta ninguna de las dos cosas: el panel ya tiene
     * la sesión de Supabase con la que ha llegado aquí.
     *
     * Las cabeceras del panel (`adminHeaders.ts` y `workshopApi.ts`) mandan
     * ahora también ese Bearer, y `getRoleFromRequestAsync` lo mira ANTES del
     * token clásico. Así que la respuesta solo necesita decir quién eres y qué
     * ves. Quien entra por el login clásico tecleando la contraseña compartida
     * sigue funcionando igual: eso se retira en la fase de identidad, con su
     * aviso de deprecación.
     *
     * Regla que queda: ninguna respuesta de la API devuelve una contraseña.
     */

    // Misma regla que getRoleFromRequestAsync: server/core/rolDelPanel.ts.
    const resuelto = await rolDelPanelParaUsuario(data.user.id);
    if (resuelto) {
      return res.json({
        ok: true,
        role: resuelto.role,
        name: resuelto.name,
        allowedViews: resuelto.allowedViews,
      });
    }

    return res.status(404).json({ error: "Tu usuario no tiene acceso al panel de taller" });
  } catch (error) {
    console.error("POST /api/login-sso error:", error);
    res.status(500).json({ error: "Error iniciando sesión" });
  }
});

// Perfil de sesión unificado: usuario + empresa + módulos con licencia
// vigente. Es la fuente del menú del hub y de cualquier cliente (web/móvil).
// Administración de tenants (solo SuperAdmin Mobilink)
app.use("/api/admin", createAdminRouter());

app.get("/api/me", authenticate, async (req, res) => {
  try {
    res.json(await buildMePayload(req.authCtx!));
  } catch (error) {
    console.error("GET /api/me error:", error);
    res.status(500).json({ error: "Error cargando el perfil" });
  }
});

/**
 * Valida la sesión del panel de taller y devuelve los permisos VIGENTES.
 *
 * El panel guardaba en localStorage una marca `sea-authenticated` y se fiaba de
 * ella al arrancar: nadie comprobaba contra el servidor si esa sesión seguía
 * siendo válida ni si el rol había cambiado. Este endpoint es esa comprobación.
 *
 * Acepta las dos vías (sesión unificada por Bearer y token clásico
 * `x-admin-token`), porque el panel se usa con ambas.
 */
app.get("/api/panel/session", async (req, res) => {
  try {
    const role = await getRoleFromRequestAsync(req);
    if (!role) {
      return res.status(401).json({ error: "No autorizado" });
    }

    // Si la credencial corresponde a un usuario de la tabla, se devuelven
    // también su nombre y sus pantallas: así el panel refresca los permisos en
    // cada arranque en vez de arrastrar los que guardó el día del login.
    let name: string | null = null;
    let allowedViews: string[] | null = null;
    const token = String(req.headers["x-admin-token"] ?? req.query?.token ?? "").trim();
    if (token) {
      const u = await findDbUserByPassword(token);
      if (u) {
        name = u.name || null;
        allowedViews = u.allowedViews.length > 0 ? u.allowedViews : null;
      }
    }

    res.json({ ok: true, role, name, allowedViews });
  } catch (error) {
    console.error("GET /api/panel/session error:", error);
    res.status(500).json({ error: "Error validando la sesión" });
  }
});

/* =========================================================
   USUARIOS (gestión de accesos)
========================================================= */

app.get("/api/users", requireAdminRole, async (_req, res) => {
  try {
    const users = await listDbAppUsers();
    res.json(users.map(({ password, ...rest }) => ({ ...rest, hasPassword: Boolean(password) })));
  } catch (error) {
    console.error("GET /api/users error:", error);
    res.status(500).json({ error: "Error cargando usuarios" });
  }
});

app.post("/api/users", requireAdminRole, async (req, res) => {
  try {
    const { name, password, role, allowedViews } = req.body ?? {};
    if (!name || !password) {
      return res.status(400).json({ error: "Nombre y contraseña obligatorios" });
    }
    const id = `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const user = normalizeDbAppUser({ id, name, password, role, allowedViews });
    await db.query(
      `INSERT INTO app_users (id, data, "updatedAtMs") VALUES ($1, $2, $3)`,
      [id, JSON.stringify(user), Date.now()]
    );
    res.json({ ok: true, id });
  } catch (error) {
    console.error("POST /api/users error:", error);
    res.status(500).json({ error: "Error creando usuario" });
  }
});

app.put("/api/users/:id", requireAdminRole, async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    const existing = await db.query(`SELECT data FROM app_users WHERE id = $1`, [id]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: "Usuario no encontrado" });
    }
    const cur = normalizeDbAppUser(existing.rows[0].data)!;
    const { name, password, role, allowedViews } = req.body ?? {};
    const next = normalizeDbAppUser({
      id,
      name: name ?? cur.name,
      password: password ? password : cur.password,
      role: role ?? cur.role,
      allowedViews: Array.isArray(allowedViews) ? allowedViews : cur.allowedViews,
    });
    await db.query(
      `UPDATE app_users SET data = $2, "updatedAtMs" = $3 WHERE id = $1`,
      [id, JSON.stringify(next), Date.now()]
    );
    res.json({ ok: true });
  } catch (error) {
    console.error("PUT /api/users/:id error:", error);
    res.status(500).json({ error: "Error actualizando usuario" });
  }
});

app.delete("/api/users/:id", requireAdminRole, async (req, res) => {
  try {
    await db.query(`DELETE FROM app_users WHERE id = $1`, [String(req.params.id || "").trim()]);
    res.json({ ok: true });
  } catch (error) {
    console.error("DELETE /api/users/:id error:", error);
    res.status(500).json({ error: "Error eliminando usuario" });
  }
});

/* =========================================================
   BACKUP
========================================================= */

/**
 * Columnas que no salen en la copia, en ninguna tabla.
 *
 * `SELECT *` sobre `techs` se llevaba el `roadsideOperatorCode` en claro —que es
 * la credencial con la que entran los operarios en las APKs—, el `workshopPin`
 * heredado y los hashes. O sea: el fichero que se bajaba «para tener una copia»
 * era la lista de credenciales de todo el taller, y acababa en la carpeta de
 * descargas de quien lo pidiera.
 *
 * Se filtra por nombre de columna y no por lista de columnas a incluir, para que
 * una columna nueva no se cuele sola el día que alguien añada otro secreto.
 */
const COLUMNAS_QUE_NO_SE_COPIAN = new Set([
  "roadsideOperatorCode",
  "workshopPin",
  "workshopPinHash",
  "workshopPinSalt",
  "password",
  "pin",
  "pin_hash",
  "token",
]);

function sinColumnasSecretas(filas: any[]): any[] {
  return filas.map((fila) => {
    const limpia: Record<string, unknown> = {};
    for (const [clave, valor] of Object.entries(fila ?? {})) {
      if (!COLUMNAS_QUE_NO_SE_COPIAN.has(clave)) limpia[clave] = valor;
    }
    return limpia;
  });
}

app.get("/api/backup", requireAdminRole, async (req, res) => {
  try {
    /*
     * La contraseña va en cabecera, no en la URL.
     *
     * Con `?password=`, el logger de peticiones escribía la línea completa
     * —incluida la contraseña de backup y el token de admin— en los logs de
     * Render, donde se quedan; y además iba al historial del navegador y a la
     * cabecera `Referer`. Se acepta la cabecera nueva y, de momento, también la
     * consulta, para que un panel sin actualizar no se quede sin copia: el
     * logger ya no la escribe.
     */
    const bruta = String(req.headers["x-backup-password"] ?? req.query.password ?? "");
    let password = bruta;
    try {
      password = decodeURIComponent(bruta);
    } catch {
      /* contraseña sin codificar (panel antiguo) */
    }
    const expectedPassword = process.env.BACKUP_PASSWORD;

    if (!expectedPassword) {
      return res.status(500).json({
        error: "BACKUP_PASSWORD no está configurada",
      });
    }

    if (!password || !safeEquals(password, expectedPassword)) {
      return res.status(401).json({
        error: "Contraseña de backup incorrecta",
      });
    }
    const tables = [
      "techs",
      "jobs",
      "logs",
      "rules",
      "quick_templates",
      "job_assignments",
    ];

    const data: Record<string, unknown[]> = {};

    for (const table of tables) {
      const result = await db.query(`SELECT * FROM ${table} ORDER BY id ASC`);
      data[table] = sinColumnasSecretas(result.rows);
    }

    const backup = {
      createdAt: new Date().toISOString(),
      source: "sea-tarragona",
      tables: data,
    };

    const timestamp = new Date()
      .toISOString()
      .replace(/:/g, "-")
      .replace(/\..+/, "");

    res.setHeader("Content-Type", "application/json");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="sea-tarragona-backup-${timestamp}.json"`
    );

    res.send(JSON.stringify(backup, null, 2));
  } catch (error) {
    console.error("GET /api/backup error:", error);
    res.status(500).json({ error: "Error creando backup" });
  }
});


/* =========================================================
   WHATSAPP AGENDA REMINDERS
========================================================= */

const AGENDA_TIME_ZONE = process.env.AGENDA_TIME_ZONE || "Europe/Madrid";
const REMINDER_CHECK_INTERVAL_MS = 60 * 1000;
const REMINDER_GRACE_MS = 12 * 60 * 60 * 1000;
const WORKSHOP_AUTO_STANDBY_TIMES = ["13:30", "18:30"];
const WORKSHOP_AUTO_STANDBY_GRACE_MINUTES = 20;

let reminderCheckerRunning = false;
let workshopAutoStandbyRunning = false;
const workshopAutoStandbyCompletedKeys = new Set<string>();

function getTimeZoneOffsetMs(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const values: Record<string, string> = {};

  for (const part of parts) {
    if (part.type !== "literal") {
      values[part.type] = part.value;
    }
  }

  const asUtc = Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(values.hour),
    Number(values.minute),
    Number(values.second)
  );

  return asUtc - date.getTime();
}

function zonedDateTimeToUtcMs(dateValue: string, timeValue: string, timeZone: string) {
  if (!dateValue || !timeValue) return null;

  const [year, month, day] = dateValue.split("-").map(Number);
  const [hour, minute] = timeValue.split(":").map(Number);

  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    !Number.isFinite(hour) ||
    !Number.isFinite(minute)
  ) {
    return null;
  }

  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let utcMs = localAsUtc - getTimeZoneOffsetMs(new Date(localAsUtc), timeZone);

  utcMs = localAsUtc - getTimeZoneOffsetMs(new Date(utcMs), timeZone);

  return utcMs;
}

function getScheduledJobLabel(job: any) {
  return (
    job.linkedTemplateLabel ||
    job.templateLabel ||
    job.quickEntryLabel ||
    job.templateKey ||
    "servicio programado"
  );
}

function formatSpanishDate(dateValue: string) {
  if (!dateValue || !dateValue.includes("-")) return dateValue;

  const [year, month, day] = dateValue.split("-");

  return `${day}/${month}/${year}`;
}

function buildReminderMessage(job: any, reminderLabel: string) {
  const customerName = job.customerName || "cliente";
  const jobDescription = getScheduledJobLabel(job);
  const date = formatSpanishDate(job.date || "");
  const time = job.startTime || "";
  const plate = job.plate ? `Matrícula: ${job.plate}\n` : "";
const notes = job.notes ? `Observaciones: ${job.notes}\n` : "";

return (
  `Hola ${customerName},\n\n` +
  `Te recordamos tu cita:\n\n` +
  `Trabajo: ${jobDescription}\n` +
  plate +
  `Fecha: ${date}\n` +
  `Hora: ${time}\n` +
  notes +
  `\n${reminderLabel}\n\n` +
  `Gracias.`
);
}

async function sendWhatsAppAgendaReminder(job: any, reminderLabel: string) {
  if (!job.customerPhone || !String(job.customerPhone).trim()) {
    // Sin teléfono — saltar silenciosamente sin lanzar error
    return null;
  }

  return twilioClient.messages.create({
  from: process.env.TWILIO_WHATSAPP_FROM || "whatsapp:+34610473079",
 to: `whatsapp:${normalizeSpanishPhone(job.customerPhone)}`,
  contentSid:
    process.env.TWILIO_CONTENT_SID ||
    "HXdf941b56b6cf5464b5d2b2374171c926",
  contentVariables: JSON.stringify({
    "1": job.customerName || "cliente",
    "2": getScheduledJobLabel(job),
    "3": job.plate || "-",
    "4": formatSpanishDate(job.date || ""),
    "5": job.startTime || "",
  }),
});
}

function shouldSendReminder(triggerAtMs: number | null, appointmentAtMs: number | null, nowMs: number) {
  if (triggerAtMs == null) return false;
  if (triggerAtMs > nowMs) return false;
  if (nowMs - triggerAtMs > REMINDER_GRACE_MS) return false;

  if (appointmentAtMs != null && appointmentAtMs <= nowMs) return false;

  return true;
}

async function markScheduledJobReminderSent(job: any, sentField: string, sentAtMs: number) {
  const nextData = {
    ...job,
    [sentField]: sentAtMs,
  };

  await db.query(
    `
    UPDATE scheduled_jobs
    SET
      data = $2,
      "updatedAtMs" = $3
    WHERE id = $1
    `,
    [job.id, JSON.stringify(nextData), sentAtMs]
  );
}

/**
 * Una cita que no puede pedir confirmación por configuración se vuelve a
 * mirar cada minuto. Se avisa una vez por cita y motivo en cada arranque, no
 * sesenta veces por hora.
 */
const confirmacionesSinConfigurarAvisadas = new Set<string>();
function avisarConfirmacionSinConfigurar(citaId: unknown, motivo: string) {
  const clave = `${citaId}:${motivo}`;
  if (confirmacionesSinConfigurarAvisadas.has(clave)) return;
  confirmacionesSinConfigurarAvisadas.add(clave);
  console.warn(
    motivo === "sin-plantilla"
      ? `[Citas] confirmación NO enviada (cita ${citaId}): falta TWILIO_CONTENT_SID_CONFIRMACION_CITA. Se reintentará.`
      : `[Citas] confirmación NO enviada (cita ${citaId}): ${motivo}.`
  );
}

async function checkAgendaWhatsAppReminders() {
  if (reminderCheckerRunning) return;

  reminderCheckerRunning = true;

  try {
    const nowMs = Date.now();

    const result = await db.query(`
      SELECT data
      FROM scheduled_jobs
      WHERE COALESCE(data::jsonb->>'status', '') NOT IN (
        'cancelado',
        'eliminado',
        'cerrado'
      )
      ORDER BY id ASC
    `);

    for (const row of result.rows) {
      const job = row.data;
      if (!job || job.id == null) continue;

      const appointmentAtMs = zonedDateTimeToUtcMs(
        String(job.date || ""),
        String(job.startTime || ""),
        AGENDA_TIME_ZONE
      );

      if (appointmentAtMs == null) continue;

      const reminders = [
        {
          enabled: !!job.manualReminderEnabled,
          sentField: "manualReminderSentAtMs",
          sentAt: job.manualReminderSentAtMs,
          triggerAtMs: zonedDateTimeToUtcMs(
            String(job.manualReminderDate || ""),
            String(job.manualReminderTime || ""),
            AGENDA_TIME_ZONE
          ),
          label: "Recordatorio programado manualmente.",
        },
        {
          enabled: job.sendReminder24h !== false,
          sentField: "whatsappReminder24hSentAtMs",
          sentAt: job.whatsappReminder24hSentAtMs,
          triggerAtMs: appointmentAtMs - 24 * 60 * 60 * 1000,
          label: "Recordatorio 24h antes.",
        },
        {
          enabled: job.sendReminder1h !== false,
          sentField: "whatsappReminder1hSentAtMs",
          sentAt: job.whatsappReminder1hSentAtMs,
          triggerAtMs: appointmentAtMs - 60 * 60 * 1000,
          label: "Recordatorio 1h antes.",
        },
      ];

      /*
       * El de 24 h ya no es un recordatorio: es la SOLICITUD DE CONFIRMACIÓN.
       *
       * Se atiende aparte y antes del bucle de siempre porque manda otra
       * plantilla —la que lleva los botones—, escribe en otros campos y puede
       * decidir no mandarse. Los de 1 h y el manual siguen exactamente igual.
       *
       * Si no sale el mensaje NO se marca nada, ni siquiera el campo viejo:
       * una cita marcada como avisada sin haber avisado no se vuelve a
       * intentar nunca. Al reintentarse cada minuto, en cuanto la plantilla
       * esté configurada las citas en ventana salen solas.
       */
      const plan = planDeConfirmacion(job, {
        ahoraMs: nowMs,
        citaAtMs: appointmentAtMs,
        // El horario de silencio se mide en la zona de la agenda, no en la del
        // servidor: Render corre en UTC y en verano eso son dos horas de
        // diferencia, justo las que separan «a las once de la noche» de «a la
        // una de la madrugada».
        zona: AGENDA_TIME_ZONE,
      });

      if (plan.accion === "no-procede") {
        // Se deja escrito para que la agenda no diga «pendiente» de algo que
        // no se ha preguntado. Se escribe una vez: `marcarNoSolicitada` no
        // toca una cita que ya tenga estado.
        try {
          await marcarNoSolicitada(job.id);
          job.confirmationStatus = "not_requested";
        } catch (e) {
          console.error("[Citas] no se pudo marcar como no solicitada:", e);
        }
      } else if (plan.accion === "enviar") {
        // El intento se reserva ANTES de llamar a Twilio: si el mensaje sale y
        // la escritura posterior falla, ese envío ya cuenta. Cambia un
        // reintento ilimitado por uno acotado a tres.
        let intentos = 0;
        /*
         * Si falta configuración —plantilla, Twilio, un móvil—, ni se reserva:
         * reservar y devolver cada minuto eran dos escrituras por cita y
         * minuto para no mandar nada. Cuando se configure, sale igual.
         */
        const sinConfigurar = motivoParaNoEnviar(job);
        if (sinConfigurar) {
          avisarConfirmacionSinConfigurar(job.id, sinConfigurar);
        } else {
          try {
            intentos = await reservarIntento(job.id, nowMs);
          } catch (e) {
            console.error("[Citas] no se pudo reservar el intento:", e);
            intentos = 0;
          }
        }

        if (intentos > 0) {
          try {
            const resultado = await enviarConfirmacion(job, {
              motivo: getScheduledJobLabel(job),
            });

            if (resultado.estado === "enviado") {
              await marcarConfirmacionEnviada(job.id, {
                sid: resultado.sid,
                telefono: resultado.telefono,
                contentSid: resultado.contentSid,
                ahoraMs: nowMs,
              });
              job.whatsappReminder24hSentAtMs = nowMs;
              job.confirmationStatus = "awaiting_confirmation";
              console.log(
                `[Citas] confirmación pedida: cita=${job.id} sid=${resultado.sid}`
              );
            } else {
              /*
               * No ha salido por configuración, no por un fallo. El intento
               * reservado se devuelve: si no, tres despliegues sin la
               * plantilla dejarían la cita agotada sin haber mandado nada.
               */
              await devolverIntento(job.id);
              if (resultado.estado === "sin-plantilla") {
                console.warn(
                  `[Citas] confirmación NO enviada (cita ${job.id}): falta ` +
                    `TWILIO_CONTENT_SID_CONFIRMACION_CITA. Se reintentará.`
                );
              } else {
                console.warn(
                  `[Citas] confirmación NO enviada (cita ${job.id}): ${resultado.estado}.`
                );
              }
            }
          } catch (error: any) {
            await marcarIntentoFallido(job.id, {
              intentos,
              error,
              maximo: INTENTOS_MAXIMOS,
            }).catch(() => undefined);
            console.error("[Citas] error pidiendo confirmación:", {
              cita: job.id,
              intento: `${intentos}/${INTENTOS_MAXIMOS}`,
              code: error?.code,
              message: String(error?.message ?? "").slice(0, 200),
            });
          }
        }
      }

      for (const reminder of reminders) {
        if (!reminder.enabled) continue;
        if (reminder.sentAt) continue;
        // El de 24 h lo ha atendido el bloque de arriba, mande o no mande.
        if (reminder.sentField === "whatsappReminder24hSentAtMs") continue;

        if (!shouldSendReminder(reminder.triggerAtMs, appointmentAtMs, nowMs)) {
          continue;
        }

        try {
          const message = await sendWhatsAppAgendaReminder(job, reminder.label);

          if (!message) {
            // Sin teléfono, saltar
            continue;
          }

          await markScheduledJobReminderSent(job, reminder.sentField, nowMs);

          job[reminder.sentField] = nowMs;

          console.log(
            `WhatsApp agenda reminder enviado: cita=${job.id} tipo=${reminder.sentField} sid=${message.sid}`
          );
        } catch (error: any) {
         console.error("Error enviando recordatorio WhatsApp agenda:", {
  jobId: job.id,
  sentField: reminder.sentField,
  to: normalizeSpanishPhone(job.customerPhone),
  from: process.env.TWILIO_WHATSAPP_FROM,
  contentSid: process.env.TWILIO_CONTENT_SID,
  message: error.message,
  code: error.code,
  status: error.status,
  moreInfo: error.moreInfo,
  fullError: JSON.stringify(error, null, 2),
});
        }
      }
    }
  } catch (error) {
    console.error("checkAgendaWhatsAppReminders error:", error);
  } finally {
    reminderCheckerRunning = false;
  }
}

function startAgendaWhatsAppReminderChecker() {
  console.log("Recordatorios WhatsApp agenda activos.");
  avisarSiLosCallbacksVanADudoso();

  void checkAgendaWhatsAppReminders();

  setInterval(() => {
    void checkAgendaWhatsAppReminders();
  }, REMINDER_CHECK_INTERVAL_MS);
}

function getZonedDateTimeParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const values: Record<string, string> = {};

  for (const part of parts) {
    if (part.type !== "literal") {
      values[part.type] = part.value;
    }
  }

  return {
    dateKey: `${values.year}-${values.month}-${values.day}`,
    minutesOfDay: Number(values.hour) * 60 + Number(values.minute),
  };
}

function getWorkshopAutoStandbyDue(date: Date) {
  const zoned = getZonedDateTimeParts(date, AGENDA_TIME_ZONE);

  for (const time of WORKSHOP_AUTO_STANDBY_TIMES) {
    const [hours, minutes] = time.split(":").map(Number);
    const targetMinutes = hours * 60 + minutes;
    const elapsedMinutes = zoned.minutesOfDay - targetMinutes;

    if (
      elapsedMinutes >= 0 &&
      elapsedMinutes < WORKSHOP_AUTO_STANDBY_GRACE_MINUTES
    ) {
      return {
        time,
        key: `${zoned.dateKey}:${time}`,
      };
    }
  }

  return null;
}

function getServerLogTime(date = new Date()) {
  return new Intl.DateTimeFormat("es-ES", {
    timeZone: AGENDA_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

async function appendServerLog(text: string) {
  await db.query(
    `
      INSERT INTO logs (id, time, text)
      VALUES ($1, $2, $3)
    `,
    [Date.now() + Math.random(), getServerLogTime(), text]
  );
}

async function pauseActiveWorkshopJobsForStandby(triggerTime: string) {
  const now = Date.now();
  const result = await db.query(`
    SELECT *
    FROM jobs
    WHERE status = 'activo'
    ORDER BY id ASC
  `);

  if (result.rows.length === 0) return 0;

  const techNamesToFree = new Set<string>();

  for (const row of result.rows) {
    const assignedNames = safeJsonParse(row.assignedNames, [] as string[]);

    for (const name of assignedNames) {
      if (name) techNamesToFree.add(name);
    }

    const startedAtMs =
      row.startedAtMs == null ? null : Number(row.startedAtMs);
    const currentWorked =
      startedAtMs != null && Number.isFinite(startedAtMs)
        ? Math.max(0, Math.round((now - startedAtMs) / 60000))
        : 0;
    const totalWorked =
      Number(row.workedAccumulatedMinutes ?? 0) + currentWorked;
    const reason = String(row.reason || "Trabajo");
    const nextReason = reason.includes("STAND BY")
      ? reason
      : `${reason} · STAND BY automatico ${triggerTime}.`;

    await db.query(
      `
        UPDATE jobs
        SET
          status = 'parado',
          "workedAccumulatedMinutes" = $1,
          "pausedAccumulatedMinutes" = COALESCE("pausedAccumulatedMinutes", 0),
          "pausedAtMs" = $2,
          "startedAtMs" = NULL,
          reason = $3
        WHERE id = $4
      `,
      [totalWorked, now, nextReason, row.id]
    );
  }

  const techNames = Array.from(techNamesToFree);

  if (techNames.length > 0) {
    await db.query(
      `
        UPDATE techs
        SET
          status = 'disponible',
          "currentJobId" = NULL
        WHERE name = ANY($1)
          AND status IN ('ocupado', 'refuerzo')
      `,
      [techNames]
    );
  }

  await appendServerLog(
    `Stand by automatico ${triggerTime}: ${result.rows.length} trabajo(s) activo(s) pausado(s).`
  );

  return result.rows.length;
}

async function checkWorkshopAutoStandby() {
  if (workshopAutoStandbyRunning) return;

  const due = getWorkshopAutoStandbyDue(new Date());

  if (!due) return;
  if (workshopAutoStandbyCompletedKeys.has(due.key)) return;

  workshopAutoStandbyCompletedKeys.add(due.key);
  workshopAutoStandbyRunning = true;

  try {
    const pausedCount = await pauseActiveWorkshopJobsForStandby(due.time);

    if (pausedCount > 0) {
      console.log(
        `Stand by automatico ${due.time}: ${pausedCount} trabajo(s) pausado(s).`
      );
    }
  } catch (error) {
    workshopAutoStandbyCompletedKeys.delete(due.key);
    console.error("checkWorkshopAutoStandby error:", error);
  } finally {
    workshopAutoStandbyRunning = false;
  }
}

function startWorkshopAutoStandbyChecker() {
  console.log("Stand by automatico de taller activo.");

  void checkWorkshopAutoStandby();

  setInterval(() => {
    void checkWorkshopAutoStandby();
  }, REMINDER_CHECK_INTERVAL_MS);
}


/* =========================================================
   GEOFENCING WEBFLEET — llegada al taller via posición Webfleet
========================================================= */

async function checkWebfleetWorkshopArrival() {
  try {
    // Busca asistencias en_camino_base con furgoneta Webfleet asignada
    const result = await db.query(`
      SELECT ra.id, ra."webfleetVehicleId", ra."workshopId", ra."assignedTechName",
             ra."tabletLat", ra."tabletLng", ra."tabletLocationAtMs",
             ra."operatorLat", ra."operatorLng", ra."operatorLocationAtMs"
      FROM roadside_assistances ra
      WHERE ra.status = 'en_camino_base'
        AND ra."arrivedAtWorkshopMs" IS NULL
        AND ra."webfleetVehicleId" IS NOT NULL
    `);
    if (result.rows.length === 0) return;

    for (const row of result.rows) {
      try {
        // Cada asistencia vuelve a SU taller: Reus no es Tarragona.
        const cfg = await getWorkshopConfig(row.workshopId ?? null);
        const tallerLat = parseFloat(cfg.taller_lat);
        const tallerLng = parseFloat(cfg.taller_lng);
        const radioM = parseFloat(cfg.taller_radio_m) || 300;
        if (!isFinite(tallerLat) || !isFinite(tallerLng)) continue;

        // Webfleet y, si falla o va con retraso, la tablet del operario: así
        // la llegada se detecta aunque el equipo de la furgoneta esté caído.
        const pos = await posicionDeAsistencia(row);
        if (!pos) continue;
        const distM = haversineDistanceM(pos.lat, pos.lng, tallerLat, tallerLng);
        console.log(`Geofence taller #${row.id} (${pos.fuente}${pos.antigua ? ", antigua" : ""}): ${Math.round(distM)}m al taller`);

        // Actualizar posición del operario para que el mapa del panel esté en
        // vivo. Solo si se ha movido o lo guardado envejece: parada, era la
        // misma fila reescrita cada dos minutos (ver core/guardarPosicion.ts).
        if (
          debeGuardarPosicion(
            { lat: row.operatorLat, lng: row.operatorLng, atMs: row.operatorLocationAtMs },
            pos
          )
        ) {
          await db.query(
            `UPDATE roadside_assistances
             SET "operatorLat" = $2, "operatorLng" = $3, "operatorLocationAtMs" = $4
             WHERE id = $1 AND status = 'en_camino_base'`,
            [row.id, pos.lat, pos.lng, pos.atMs]
          );
        }

        // Con una posición antigua no se cierra nada: no dice dónde está AHORA.
        if (!pos.antigua && distM <= radioM) {
          const now = Date.now();
          const upd = await db.query(
            `UPDATE roadside_assistances
             SET status = 'llegada_taller', "arrivedAtWorkshopMs" = $2
             WHERE id = $1 AND status = 'en_camino_base' AND "arrivedAtWorkshopMs" IS NULL
             RETURNING "assignedTechName"`,
            [row.id, now]
          );
          await db.query(
            `INSERT INTO roadside_assistance_events ("assistanceId", status, note, "createdBy", "createdAtMs")
             VALUES ($1, 'llegada_taller', $3, 'sistema', $2)`,
            [row.id, now, pos.fuente === "tablet"
              ? "Llegada al taller detectada por la tablet del operario"
              : "Llegada al taller detectada por Webfleet GPS"]
          );
          // Liberar al técnico al cerrar la asistencia
          if (upd.rows[0]?.assignedTechName) {
            await freeTechFromRoadside(upd.rows[0].assignedTechName, row.id);
          }
          console.log(`✓ Asistencia #${row.id} → llegada_taller (${pos.fuente})`);
        }
      } catch (err) {
        console.warn(`Geofence taller: error en asistencia #${row.id}:`, err);
      }
    }
  } catch (err) {
    console.error("checkWebfleetWorkshopArrival error:", err);
  }
}

// Libera técnicos cuya asistencia de carretera ya está cerrada o no existe (autocuración)
async function reconcileTechRoadsideOccupation() {
  try {
    const r = await db.query(
      `UPDATE techs t
       SET status = 'disponible', "currentRoadsideAssistanceId" = NULL
       WHERE t."currentRoadsideAssistanceId" IS NOT NULL
         AND (
           NOT EXISTS (SELECT 1 FROM roadside_assistances r WHERE r.id = t."currentRoadsideAssistanceId")
           OR EXISTS (SELECT 1 FROM roadside_assistances r
                      WHERE r.id = t."currentRoadsideAssistanceId"
                        AND r.status IN ('llegada_taller','redirigida','cancelada'))
         )
       RETURNING name`
    );
    if (r.rows.length > 0) {
      console.log(`Técnicos liberados (asistencia cerrada): ${r.rows.map((x: any) => x.name).join(", ")}`);
    }

    /*
     * Cerrar capturas WhatsApp huérfanas: las de una asistencia de Assist que
     * ya está cerrada o que ya no existe.
     *
     * `job_id IS NOT NULL` no es un detalle: las capturas de Assist Central
     * Pro nacen SIN asistencia del core (job_id nulo, porque la asistencia
     * todavía no existe: se está dando de alta con lo que llegue por
     * WhatsApp). Sin esta condición, `NOT EXISTS (... WHERE r.id = NULL)` es
     * cierto para todas ellas y esta limpieza las cerraba a los dos minutos
     * de abrirlas, o antes. Desde fuera parecía que la captura se cerraba
     * sola sin motivo.
     *
     * Una captura de Central Pro solo la cierra quien la abrió.
     */
    const cs = await db.query(
      `UPDATE whatsapp_capture_sessions s
       SET status = 'CLOSED', ended_at = $1
       WHERE s.status = 'ACTIVE'
         AND s.job_id IS NOT NULL
         AND (
           NOT EXISTS (SELECT 1 FROM roadside_assistances r WHERE r.id = s.job_id)
           OR EXISTS (SELECT 1 FROM roadside_assistances r
                      WHERE r.id = s.job_id
                        AND r.status IN ('llegada_taller','redirigida','cancelada'))
         )
       RETURNING s.id`,
      [Date.now()]
    );
    if (cs.rows.length > 0) {
      console.log(`Capturas WhatsApp cerradas (asistencia cerrada): ${cs.rows.map((x: any) => x.id).join(", ")}`);
    }
  } catch (err) {
    console.error("reconcileTechRoadsideOccupation error:", err);
  }
}

// Check-in automático: la furgoneta entra en la geozona de la base de una OTF
async function checkOtfBaseArrival() {
  try {
    const r = await db.query(`
      SELECT o.id, o."webfleetVehicleId", o."assignedTechName", o.lat, o.lng FROM otf o
      WHERE o.status = 'planificada' AND o."arrivedAtBaseMs" IS NULL
        AND (o."webfleetVehicleId" IS NOT NULL OR o."assignedTechName" IS NOT NULL)
        AND o.lat IS NOT NULL AND o.lng IS NOT NULL
        -- La furgoneta puede pasar por la base de la OTF pendiente mientras
        -- sigue con la asistencia: eso no es empezar la OTF.
        AND NOT ${OTF_EN_ESPERA_SQL}
    `);
    for (const o of r.rows) {
      try {
        // Webfleet o, si falla o no hay furgoneta, la tablet del operario. Con
        // una posición antigua no se marca nada: no dice dónde está ahora.
        const pos = await posicionDeAsistencia(o);
        if (!pos || pos.antigua) continue;
        const dist = haversineDistanceM(pos.lat, pos.lng, Number(o.lat), Number(o.lng));
        if (dist <= radioLlegadaM()) {
          const marcada = await db.query(
            `UPDATE otf SET status = 'en_curso', "arrivedAtBaseMs" = $2, "updatedAtMs" = $2
             WHERE id = $1 AND status = 'planificada' AND "arrivedAtBaseMs" IS NULL`,
            [o.id, Date.now()]
          );
          if ((marcada.rowCount ?? 0) > 0) await avisarLlegadaBase(Number(o.id));
          console.log(`✓ OTF #${o.id} → en_curso (check-in automático en base, ${pos.fuente}, ${Math.round(dist)}m)`);
        }
      } catch (err) {
        console.warn(`OTF check-in error #${o.id}:`, err);
      }
    }
  } catch (e) {
    console.error("checkOtfBaseArrival error:", e);
  }
}

/*
 * Salidas de taller: llegada al punto y vuelta, por GPS.
 *
 * Nadie lleva tablet en una salida, así que estos dos pasos los pone el
 * servidor. La decisión (server/core/salidasTaller.ts) es pura; aquí solo se
 * mira dónde está la furgoneta y se escribe el resultado. Cada minuto: una
 * parada de reparto puede ser corta.
 */
let vigilarSalidasRunning = false;
async function vigilarSalidas() {
  if (vigilarSalidasRunning) return;
  vigilarSalidasRunning = true;
  try {
    const r = await db.query(
      `SELECT id, status, "webfleetVehicleId", latitude, longitude, "enPuntoVisto", "assignedTechName",
              "operatorLat", "operatorLng", "operatorLocationAtMs"
         FROM roadside_assistances
        WHERE tipo = $1 AND status IN ('en_camino', 'en_punto')
          AND "webfleetVehicleId" IS NOT NULL
          AND latitude IS NOT NULL AND longitude IS NOT NULL`,
      [TIPO_SALIDA]
    );
    for (const s of r.rows) {
      try {
        const pos = await getWebfleetVehiclePosition(s.webfleetVehicleId);
        const dist = haversineDistanceM(pos.lat, pos.lng, Number(s.latitude), Number(s.longitude));
        const paso = pasoDeSalida({
          status: String(s.status),
          distDestinoM: dist,
          moving: typeof pos.moving === "boolean" ? pos.moving : null,
          enPuntoVisto: s.enPuntoVisto === true,
          radioDestinoM: radioLlegadaM(),
        });
        const now = Date.now();
        // El mapa del panel en vivo, como en la vuelta al taller. Con la hora
        // de AHORA, como siempre, pero solo si se ha movido o lo guardado
        // envejece: una salida abierta con la furgoneta parada escribía la
        // misma fila cada minuto, sin fin.
        if (
          debeGuardarPosicion(
            { lat: s.operatorLat, lng: s.operatorLng, atMs: s.operatorLocationAtMs },
            { lat: pos.lat, lng: pos.lng, atMs: now }
          )
        ) {
          await db.query(
            `UPDATE roadside_assistances
                SET "operatorLat" = $2, "operatorLng" = $3, "operatorLocationAtMs" = $4
              WHERE id = $1`,
            [s.id, pos.lat, pos.lng, now]
          );
        }
        if (paso.enPuntoVisto != null && paso.enPuntoVisto !== (s.enPuntoVisto === true)) {
          await db.query(`UPDATE roadside_assistances SET "enPuntoVisto" = $2 WHERE id = $1`, [s.id, paso.enPuntoVisto]);
        }
        if (paso.status === "en_punto") {
          await db.query(
            `UPDATE roadside_assistances
                SET status = 'en_punto', "arrivedAtPointMs" = COALESCE("arrivedAtPointMs", $2), "updatedAtMs" = $2
              WHERE id = $1 AND status = 'en_camino'`,
            [s.id, now]
          );
        } else if (paso.status === "en_camino_base") {
          await db.query(
            `UPDATE roadside_assistances
                SET status = 'en_camino_base', "enCaminoBaseAtMs" = COALESCE("enCaminoBaseAtMs", $2), "updatedAtMs" = $2
              WHERE id = $1 AND status = 'en_punto'`,
            [s.id, now]
          );
        }
        if (paso.status) {
          await db.query(
            `INSERT INTO roadside_assistance_events ("assistanceId", status, note, "createdBy", "createdAtMs")
             VALUES ($1, $2, $3, 'auto-webfleet', $4)`,
            [s.id, paso.status, paso.nota ?? null, now]
          );
          console.log(`✓ Salida #${s.id} → ${paso.status} (GPS, ${Math.round(dist)} m del destino)`);
        }
      } catch (err) {
        console.warn(`vigilarSalidas error #${s.id}:`, err);
      }
    }
  } catch (e) {
    console.error("vigilarSalidas error:", e);
  } finally {
    vigilarSalidasRunning = false;
  }
}
setInterval(() => void vigilarSalidas(), 60 * 1000);
void vigilarSalidas();

/*
 * OTF: salida del taller, vuelta y llegada, por GPS.
 *
 * La llegada a la base ya la pone checkOtfBaseArrival; esto completa el
 * recorrido para que la tarjeta de Pantalla técnicos lleve la misma tira que
 * una asistencia. La decisión es pura (src/modules/seguimientoOtf.ts).
 */
let vigilarOtfsRunning = false;
async function vigilarOtfs() {
  if (vigilarOtfsRunning) return;
  vigilarOtfsRunning = true;
  try {
    const r = await db.query(
      `SELECT o.id, o.status, o."workshopId", o."webfleetVehicleId", o.lat, o.lng,
              o."departedAtMs", o."enCaminoBaseAtMs", o."arrivedAtWorkshopMs", o."salidaArmada"
         FROM otf o
        WHERE o."webfleetVehicleId" IS NOT NULL
          AND ((o.status = 'planificada' AND o."departedAtMs" IS NULL AND NOT ${OTF_EN_ESPERA_SQL})
            OR (o.status = 'finalizada' AND o."arrivedAtWorkshopMs" IS NULL
                AND COALESCE(o."finishedAtMs", o."updatedAtMs") > $1))`,
      [Date.now() - 12 * 60 * 60 * 1000]
    );
    for (const o of r.rows) {
      try {
        const cfg = await getWorkshopConfig(o.workshopId ?? null);
        const tlat = parseFloat(cfg.taller_lat);
        const tlng = parseFloat(cfg.taller_lng);
        if (!Number.isFinite(tlat) || !Number.isFinite(tlng)) continue;
        const pos = await getWebfleetVehiclePosition(o.webfleetVehicleId);
        const distTallerM = haversineDistanceM(pos.lat, pos.lng, tlat, tlng);
        const distBaseM =
          o.lat != null && o.lng != null ? haversineDistanceM(pos.lat, pos.lng, Number(o.lat), Number(o.lng)) : null;
        const now = Date.now();
        const cambio = pasoDeOtfGps(
          {
            status: String(o.status),
            departedAtMs: o.departedAtMs != null ? Number(o.departedAtMs) : null,
            enCaminoBaseAtMs: o.enCaminoBaseAtMs != null ? Number(o.enCaminoBaseAtMs) : null,
            arrivedAtWorkshopMs: o.arrivedAtWorkshopMs != null ? Number(o.arrivedAtWorkshopMs) : null,
            salidaArmada: o.salidaArmada === true,
          },
          {
            distTallerM,
            distBaseM,
            radioTallerM: parseFloat(cfg.taller_radio_m) || 300,
            radioBaseM: radioLlegadaM(),
          },
          now
        );
        if (cambio.salidaArmada) {
          await db.query(`UPDATE otf SET "salidaArmada" = true WHERE id = $1`, [o.id]);
        } else if (cambio.departedAtMs) {
          await db.query(
            `UPDATE otf SET "departedAtMs" = COALESCE("departedAtMs", $2), "updatedAtMs" = $2 WHERE id = $1`,
            [o.id, now]
          );
          void enviarSeguimientoOtf(Number(o.id), "salida"); // el enlace al cliente
        } else if (cambio.enCaminoBaseAtMs) {
          await db.query(
            `UPDATE otf SET "enCaminoBaseAtMs" = COALESCE("enCaminoBaseAtMs", $2), "updatedAtMs" = $2 WHERE id = $1`,
            [o.id, now]
          );
        } else if (cambio.arrivedAtWorkshopMs) {
          await db.query(
            `UPDATE otf SET "arrivedAtWorkshopMs" = COALESCE("arrivedAtWorkshopMs", $2), "updatedAtMs" = $2 WHERE id = $1`,
            [o.id, now]
          );
          // El recorrido, con un margen para que Webfleet cierre el último trayecto.
          setTimeout(() => void enviarSeguimientoOtf(Number(o.id), "final"), 10 * 60_000);
        }
        if (cambio.nota) console.log(`✓ OTF #${o.id}: ${cambio.nota} (${Math.round(distTallerM)} m del taller)`);
      } catch (err) {
        console.warn(`vigilarOtfs error #${o.id}:`, err);
      }
    }
  } catch (e) {
    console.error("vigilarOtfs error:", e);
  } finally {
    vigilarOtfsRunning = false;
  }
}
setInterval(() => void vigilarOtfs(), 60 * 1000);
void vigilarOtfs();

// Comprobar cada 2 minutos
setInterval(() => {
  void checkWebfleetWorkshopArrival();
  void reconcileTechRoadsideOccupation();
  void checkOtfBaseArrival();
}, 2 * 60 * 1000);
void checkWebfleetWorkshopArrival();
void reconcileTechRoadsideOccupation();
void checkOtfBaseArrival();

/* =========================================================
   ALMACEN NEUMATICOS - OCR ALBARANES
========================================================= */

type DatosAlbaranAlmacen = {
  pagina: number;
  albaran: string | null;
  fecha: string | null;
  cliente: string | null;
  matricula: string | null;
  numeroVehiculo: string | null;
  producto: string | null;
  cantidad: number | null;
  duplicado: boolean;
  confianza: "alta" | "media" | "baja";
  observaciones: string[];
};

function limpiarJsonOpenAI(texto: string) {
  const limpio = String(texto || "").trim();

  if (limpio.startsWith("```")) {
    return limpio
      .replace(/^```json/i, "")
      .replace(/^```/i, "")
      .replace(/```$/i, "")
      .trim();
  }

  return limpio;
}

function normalizarMatricula(valor: unknown) {
  const texto = String(valor || "")
    .replace(/\s+/g, "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase();

  return texto || null;
}

function normalizarTextoSimple(valor: unknown) {
  const texto = String(valor || "").trim();
  return texto || null;
}

function normalizarCantidad(valor: unknown) {
  const numero = Number(
    String(valor ?? "")
      .replace(",", ".")
      .replace(/[^\d.-]/g, "")
  );

  if (!Number.isFinite(numero) || numero === 0) return null;

  return Math.abs(numero);
}

function normalizarConfianza(valor: unknown): "alta" | "media" | "baja" {
  if (valor === "alta" || valor === "media" || valor === "baja") {
    return valor;
  }

  return "media";
}

function normalizarDatosAlbaran(datos: any, indice: number): DatosAlbaranAlmacen {
  return {
    pagina: Number(datos?.pagina || indice + 1),
    albaran: normalizarTextoSimple(datos?.albaran),
    fecha: normalizarTextoSimple(datos?.fecha),
    cliente: normalizarTextoSimple(datos?.cliente),
    matricula: normalizarMatricula(datos?.matricula),
    numeroVehiculo: normalizarTextoSimple(
      datos?.numeroVehiculo ??
        datos?.numero_vehiculo ??
        datos?.numeroVehículo ??
        datos?.["NºVEHICULO"]
    ),
    producto: normalizarTextoSimple(datos?.producto),
    cantidad: normalizarCantidad(datos?.cantidad),
    duplicado: false,
    confianza: normalizarConfianza(datos?.confianza),
    observaciones: Array.isArray(datos?.observaciones)
      ? datos.observaciones.map((item: unknown) => String(item))
      : [],
  };
}

async function comprobarDuplicadoAlbaran(albaran: string | null) {
  if (!albaran) return false;

  const { data, error } = await supabase
    .from("movimientos_stock")
    .select("id")
    .eq("tipo", "SALIDA")
    .eq("documento_tipo", "GENES")
    .eq("documento_numero", albaran)
    .limit(1);

  if (error) {
    console.error("Error comprobando duplicado:", error);
    return false;
  }

  return Boolean(data && data.length > 0);
}

async function guardarHistorialOcrAlbaran(
  datos: DatosAlbaranAlmacen,
  pdfNombre: string
) {
  const { error } = await supabase.from("ocr_albaranes_importados").insert({
    albaran: datos.albaran,
    fecha: datos.fecha,
    cliente: datos.cliente,
    matricula: datos.matricula,
    numero_vehiculo: datos.numeroVehiculo,
    producto: datos.producto,
    cantidad: datos.cantidad,
    pdf_nombre: pdfNombre,
    pagina: datos.pagina,
    estado: datos.duplicado ? "duplicado" : "pendiente",
    datos_json: datos,
  });

  if (error) {
    console.error("Error guardando historial OCR:", error);
  }
}

/*
 * Sin middleware, este endpoint era un OCR gratis para cualquiera: sube un PDF
 * y el servidor lo manda al modelo con cargo a nuestra cuenta.
 *
 * Se exige sesión, pero NO `requireModule("almacen")`: ninguna ruta del módulo
 * de almacén comprueba hoy esa licencia, así que añadirla aquí podría empezar a
 * devolver 403 en producción a gente que trabaja. Cerrar el acceso anónimo es
 * lo urgente; el control de licencia del módulo va con el resto de almacén.
 */
app.post(
  "/api/almacen/leer-albaran-pdf",
  authenticate,
  upload.single("albaran"),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,
          message: "No se recibió ningún PDF.",
        });
      }

      if (req.file.mimetype !== "application/pdf") {
        return res.status(400).json({
          success: false,
          message: "El archivo debe ser un PDF.",
        });
      }

      const base64Pdf = req.file.buffer.toString("base64");

      const prompt = `
Eres un extractor de datos para albaranes escaneados de Comercial Sea / Grupo Soledad.

El PDF puede contener 1 o varios albaranes. Normalmente cada página es un albarán distinto.

Devuelve SOLO JSON válido, sin markdown, con esta estructura exacta:

{
  "albaranes": [
    {
      "pagina": 1,
      "albaran": "B2_0002525",
      "fecha": "30/05/2026",
      "cliente": "EMPRESA PLANA S.L.",
      "matricula": "9035LVV",
      "numeroVehiculo": "1234",
      "producto": "295/80R22.5 HANKOOK AH51",
      "cantidad": 2,
      "confianza": "alta",
      "observaciones": []
    }
  ]
}

Reglas obligatorias:
- Si el PDF tiene varias páginas, devuelve un objeto por cada albarán detectado.
- No mezcles datos de páginas distintas.
- El número de albarán está junto a "Albarán:".
- La fecha está junto a "Fecha:".
- La matrícula está en el bloque "Vehículo".
- El cliente está en el bloque "Cliente".
- El producto y la cantidad salen de la línea que empieza por "Salidas Almacen Cliente".
- La cantidad puede venir negativa, por ejemplo -2,00. Devuelve siempre cantidad positiva.
- Normaliza medidas: 295/80x22.5 y 295/80R22.5 deben devolverse como 295/80R22.5.
- Si aparece "NºVEHICULO:", "Nº VEHICULO:", "NUMERO VEHICULO:" o "Nº VEHÍCULO:", extrae ese valor en "numeroVehiculo".
- Si no aparece número de vehículo, devuelve "numeroVehiculo": null.
- Devuelve null si un campo no se puede leer.
- "confianza" debe ser "alta", "media" o "baja".
- Si una página no parece un albarán, no la incluyas.
`;

      const rIa = await pedirIA({
        operacion: "almacen.leer-pdf",
        proposito: "documento",
        prompt,
        archivos: [{ nombre: req.file.originalname || "albaranes.pdf", dataUri: `data:application/pdf;base64,${base64Pdf}` }],
        maxTokens: 8000,
      });

      const textoRespuesta = rIa.texto;
      const jsonTexto = limpiarJsonOpenAI(textoRespuesta);

      let datosRaw: any;

      try {
        datosRaw = JSON.parse(jsonTexto);
      } catch (error) {
        console.error("Respuesta OCR no parseable:", textoRespuesta);

        return res.status(500).json({
          success: false,
          message: "No se pudo interpretar la respuesta del OCR.",
          raw: textoRespuesta,
        });
      }

      const listaRaw = Array.isArray(datosRaw?.albaranes)
        ? datosRaw.albaranes
        : Array.isArray(datosRaw)
          ? datosRaw
          : datosRaw
            ? [datosRaw]
            : [];

      const albaranes: DatosAlbaranAlmacen[] = [];

      for (let i = 0; i < listaRaw.length; i += 1) {
        const datos = normalizarDatosAlbaran(listaRaw[i], i);

        if (
          !datos.albaran &&
          !datos.cliente &&
          !datos.matricula &&
          !datos.producto
        ) {
          continue;
        }

        datos.duplicado = await comprobarDuplicadoAlbaran(datos.albaran);

        if (datos.duplicado) {
          datos.observaciones = [
            ...datos.observaciones,
            "Albarán duplicado: ya existe una salida registrada con este número.",
          ];
        }

        await guardarHistorialOcrAlbaran(
          datos,
          req.file.originalname || "albaranes.pdf"
        );

        albaranes.push(datos);
      }

      if (albaranes.length === 0) {
        return res.status(422).json({
          success: false,
          message: "No se detectó ningún albarán válido en el PDF.",
        });
      }

      return res.json({
        success: true,
        albaranes,
        datos: albaranes[0],
      });
    } catch (error: any) {
      console.error("POST /api/almacen/leer-albaran-pdf error:", error);

      return res.status(500).json({
        success: false,
        message:
          error?.message || "Error leyendo el albarán PDF con OCR.",
      });
    }
  }
);

app.post(
  "/api/almacen/leer-entrada-pdf",
  authenticate,
  upload.single("albaran"),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,
          message: "No se recibió ningún PDF.",
        });
      }

      if (req.file.mimetype !== "application/pdf") {
        return res.status(400).json({
          success: false,
          message: "El archivo debe ser un PDF.",
        });
      }

      const base64Pdf = req.file.buffer.toString("base64");

      const prompt = `
Eres un extractor de datos para ALBARANES DE ENTRADA de neumáticos en el almacén de un CLIENTE.

IMPORTANTE:
Estos documentos NO son compras a proveedor.
Son entradas de neumáticos al almacén de un cliente.

El PDF puede contener 1 o varios albaranes. Normalmente cada página es un albarán distinto.

Debes leer:
- número de albarán
- fecha
- número/código de cliente
- nombre del cliente
- dirección del cliente
- SOLO los neumáticos resaltados, subrayados o marcados en amarillo o gris
- cantidad de cada neumático resaltado

Devuelve SOLO JSON válido, sin markdown, con esta estructura exacta:

{
  "entradas": [
    {
      "pagina": 1,
      "albaran": "123456",
      "fecha": "30/05/2026",
      "codigoCliente": "4300123",
      "cliente": "TRANSPORTES EJEMPLO S.L.",
      "direccionCliente": "CALLE EJEMPLO 1, TARRAGONA",
      "producto": "315/80R22.5 HANKOOK AH51",
      "cantidad": 4,
      "ubicacion": null,
      "confianza": "alta",
      "observaciones": []
    }
  ]
}

Reglas obligatorias:
- Extrae el número de albarán.
- Extrae la fecha.
- Extrae el número o código de cliente si aparece.
- Extrae el nombre del cliente.
- Extrae la dirección del cliente si aparece.
- Los productos válidos son SOLO neumáticos resaltados, subrayados o marcados en amarillo o gris.
- Ignora neumáticos no resaltados.
- Si hay varias líneas resaltadas, devuelve una entrada por cada línea.
- Si una línea resaltada contiene medida, marca, modelo y cantidad, extrae todo.
- Si no puedes confirmar visualmente que una línea está resaltada, añade en observaciones: "No se pudo confirmar resaltado".
- Extrae producto/neumático completo.
- Extrae cantidad.
- Si la cantidad aparece negativa, devuelve siempre cantidad positiva.
- Normaliza medidas: 295/80x22.5 debe ser 295/80R22.5.
- Si aparece ubicación o almacén, devuélvelo en "ubicacion".
- Si no aparece ubicación, devuelve null.
- Devuelve null si un campo no se puede leer.
- "confianza" debe ser "alta", "media" o "baja".
- Si una página no parece un albarán de entrada de cliente, no la incluyas.
`;

      const rIa = await pedirIA({
        operacion: "almacen.leer-pdf",
        proposito: "documento",
        prompt,
        archivos: [{ nombre: req.file.originalname || "entrada.pdf", dataUri: `data:application/pdf;base64,${base64Pdf}` }],
        maxTokens: 8000,
      });

      const textoRespuesta = rIa.texto;
      const jsonTexto = limpiarJsonOpenAI(textoRespuesta);

      let datosRaw: any;

      try {
        datosRaw = JSON.parse(jsonTexto);
      } catch (error) {
        console.error("Respuesta OCR entrada no parseable:", textoRespuesta);

        return res.status(500).json({
          success: false,
          message: "No se pudo interpretar la respuesta del OCR de entrada.",
          raw: textoRespuesta,
        });
      }

      const listaRaw = Array.isArray(datosRaw?.entradas)
        ? datosRaw.entradas
        : Array.isArray(datosRaw)
          ? datosRaw
          : datosRaw
            ? [datosRaw]
            : [];

      const entradas = [];

      for (let i = 0; i < listaRaw.length; i += 1) {
        const item = listaRaw[i];

        const albaran = normalizarTextoSimple(item?.albaran);
        const fecha = normalizarTextoSimple(item?.fecha);
        const codigoCliente = normalizarTextoSimple(
          item?.codigoCliente ?? item?.codigo_cliente ?? item?.numeroCliente
        );
        const cliente = normalizarTextoSimple(
          item?.cliente ?? item?.nombreCliente ?? item?.nombre_cliente
        );
        const direccionCliente = normalizarTextoSimple(
          item?.direccionCliente ?? item?.direccion_cliente ?? item?.direccion
        );
        const producto = normalizarTextoSimple(item?.producto);
        const cantidad = normalizarCantidad(item?.cantidad);
        const ubicacion = normalizarTextoSimple(item?.ubicacion);

        if (!albaran && !codigoCliente && !cliente && !producto) {
          continue;
        }

        const { data: duplicadoData, error: duplicadoError } = await supabase
          .from("movimientos_stock")
          .select("id")
          .eq("tipo", "ENTRADA")
          .eq("documento_tipo", "GENES")
          .eq("documento_numero", albaran)
          .limit(1);

        if (duplicadoError) {
          console.error("Error comprobando duplicado entrada:", duplicadoError);
        }

        const duplicado = Boolean(duplicadoData && duplicadoData.length > 0);

        let estado:
          | "listo"
          | "duplicado"
          | "sin_cliente"
          | "sin_producto"
          | "sin_ubicacion"
          | "error" = "listo";

        const observaciones = Array.isArray(item?.observaciones)
          ? item.observaciones.map((x: unknown) => String(x))
          : [];

        if (duplicado) {
          estado = "duplicado";
          observaciones.push(
            "Albarán duplicado: ya existe una entrada registrada con este número."
          );
        } else if (!codigoCliente && !cliente) {
          estado = "sin_cliente";
        } else if (!producto) {
          estado = "sin_producto";
        } else if (!ubicacion) {
          estado = "sin_ubicacion";
        }

        entradas.push({
          pagina: Number(item?.pagina || i + 1),
          albaran,
          fecha,
          codigoCliente,
          cliente,
          direccionCliente,
          producto,
          cantidad,
          ubicacion,
          estado,
          confianza: normalizarConfianza(item?.confianza),
          observaciones,
        });
      }

      if (entradas.length === 0) {
        return res.status(422).json({
          success: false,
          message:
            "No se detectó ningún albarán de entrada válido en el PDF.",
        });
      }

      return res.json({
        success: true,
        entradas,
        datos: entradas[0],
      });
    } catch (error: any) {
      console.error("POST /api/almacen/leer-entrada-pdf error:", error);

      return res.status(500).json({
        success: false,
        message:
          error?.message || "Error leyendo el albarán de entrada PDF con OCR.",
      });
    }
  }
);



/* =========================================================
   FRONTEND REACT / VITE
========================================================= */

/* =========================================================
   WORKSHOP OPERATOR (TECH MOBILE PORTAL)
========================================================= */

/**
 * Verifica el PIN del portal de taller de un operario.
 *
 * El PIN se guarda hasheado (`workshopPinHash`/`workshopPinSalt`). Los PIN
 * heredados en claro (`workshopPin`) siguen aceptándose y, en el primer login
 * correcto, se re-guardan hasheados y se borra el valor en claro. Así ningún
 * operario se queda fuera y el dato en claro desaparece solo.
 */
async function verifyWorkshopPin(techName: string, pin: string): Promise<boolean> {
  if (!techName || !pin) return false;
  const result = await db.query(
    `SELECT name, "workshopPin", "workshopPinHash", "workshopPinSalt"
       FROM techs WHERE name = $1 AND activo = true LIMIT 1`,
    [techName]
  );
  if (result.rows.length === 0) return false;
  const row = result.rows[0] as {
    workshopPin: string | null;
    workshopPinHash: string | null;
    workshopPinSalt: string | null;
  };
  const check = verifySecretWithLegacy(pin, row.workshopPinHash, row.workshopPinSalt, row.workshopPin);
  if (!check.ok) return false;
  if (check.needsUpgrade) {
    const { hash, salt } = makeSecret(pin);
    await db.query(
      `UPDATE techs
          SET "workshopPinHash" = $1, "workshopPinSalt" = $2, "workshopPin" = NULL
        WHERE name = $3`,
      [hash, salt, techName]
    );
  }
  return true;
}

async function getWorkshopOperatorFromRequest(req: express.Request) {
  const bruto = String(req.headers["x-operator-name"] ?? "").trim();
  // La APK codifica el nombre: las cabeceras HTTP no admiten acentos y un
  // "Jesús" sin codificar se pierde por el camino. El panel web lo manda tal
  // cual, así que se acepta de las dos formas.
  let techName = bruto;
  try { techName = decodeURIComponent(bruto); } catch { /* nombre sin codificar */ }
  const pin = String(req.headers["x-operator-pin"] ?? "").trim();
  if (!(await verifyWorkshopPin(techName, pin))) return null;
  return { techName };
}

function requireWorkshopOperatorAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  void (async () => {
    const operator = await getWorkshopOperatorFromRequest(req);
    if (!operator) {
      return res.status(401).json({ error: "Operario no autorizado" });
    }
    (req as any).workshopOperator = operator;
    next();
  })().catch((error) => {
    console.error("requireWorkshopOperatorAuth error:", error);
    res.status(500).json({ error: "Error validando operario taller" });
  });
}

// Public: list techs
app.get("/api/workshop-operator/techs-list", async (_req, res) => {
  try {
    const result = await db.query(
      `SELECT name FROM techs WHERE activo = true ORDER BY name ASC`
    );
    res.json(result.rows.map((r: any) => ({ name: r.name })));
  } catch (error) {
    console.error("GET /api/workshop-operator/techs-list error:", error);
    res.status(500).json({ error: "Error obteniendo operarios" });
  }
});

// Public: login
app.post("/api/workshop-operator/login", async (req, res) => {
  try {
    const name = String(req.body?.name || "").trim();
    const pin = String(req.body?.pin || "").trim();
    if (!name || !pin) {
      return res.status(400).json({ error: "Faltan datos" });
    }
    const freno = await frenoLogin(req, res, "login-taller-pin", name);
    if (!freno) return;
    if (!(await verifyWorkshopPin(name, pin))) {
      registrarFalloIntento(freno);
      return res.status(401).json({ error: "PIN incorrecto" });
    }
    registrarExitoIntento(freno);
    res.json({ ok: true, techName: name });
  } catch (error) {
    console.error("POST /api/workshop-operator/login error:", error);
    res.status(500).json({ error: "Error iniciando sesion operario taller" });
  }
});

// Protected: status
app.get(
  "/api/workshop-operator/status",
  requireWorkshopOperatorAuth,
  async (req, res) => {
    try {
      const { techName } = (req as any).workshopOperator as { techName: string };
      const techResult = await db.query(
        `SELECT name, status, "currentJobId" FROM techs WHERE name = $1 LIMIT 1`,
        [techName]
      );
      if (techResult.rows.length === 0) {
        return res.status(404).json({ error: "Operario no encontrado" });
      }
      const tech = techResult.rows[0];
      let job = null;
      if (tech.currentJobId) {
        const jobResult = await db.query(
          `SELECT id, plate, area, reason, status, "workedAccumulatedMinutes", "startedAtMs", "quickEntryLabel" FROM jobs WHERE id = $1 LIMIT 1`,
          [tech.currentJobId]
        );
        if (jobResult.rows.length > 0) job = jobResult.rows[0];
      }
      if (!job) {
        const jobResult = await db.query(
          `SELECT id, plate, area, reason, status, "workedAccumulatedMinutes", "startedAtMs", "quickEntryLabel" FROM jobs WHERE status IN ('activo','parado') AND "assignedNames"::jsonb ? $1 ORDER BY "startedAtMs" DESC LIMIT 1`,
          [techName]
        );
        if (jobResult.rows.length > 0) job = jobResult.rows[0];
      }
      res.json({
        tech: { name: tech.name, status: tech.status, currentJobId: tech.currentJobId ?? null },
        job,
      });
    } catch (error) {
      console.error("GET /api/workshop-operator/status error:", error);
      res.status(500).json({ error: "Error obteniendo estado operario" });
    }
  }
);

// Protected: start break
app.post(
  "/api/workshop-operator/break/start",
  requireWorkshopOperatorAuth,
  async (req, res) => {
    try {
      const { techName } = (req as any).workshopOperator as { techName: string };
      const breakType = String(req.body?.breakType || "").trim();
      if (!["cigarro", "cafe", "descanso", "otro"].includes(breakType)) {
        return res.status(400).json({ error: "Tipo de pausa inválido" });
      }
      const nowMs = Date.now();
      // End any open break
      await db.query(
        `UPDATE tech_breaks SET "endedAtMs" = $1 WHERE "techName" = $2 AND "endedAtMs" IS NULL`,
        [nowMs, techName]
      );
      const insertResult = await db.query(
        `INSERT INTO tech_breaks ("techName", "breakType", "startedAtMs") VALUES ($1, $2, $3) RETURNING id, "startedAtMs"`,
        [techName, breakType, nowMs]
      );
      const row = insertResult.rows[0];
      res.json({ ok: true, breakId: row.id, startedAtMs: row.startedAtMs });
    } catch (error) {
      console.error("POST /api/workshop-operator/break/start error:", error);
      res.status(500).json({ error: "Error iniciando pausa" });
    }
  }
);

// Protected: end break
app.post(
  "/api/workshop-operator/break/end",
  requireWorkshopOperatorAuth,
  async (req, res) => {
    try {
      const { techName } = (req as any).workshopOperator as { techName: string };
      const nowMs = Date.now();
      const result = await db.query(
        `UPDATE tech_breaks SET "endedAtMs" = $1 WHERE "techName" = $2 AND "endedAtMs" IS NULL RETURNING "startedAtMs"`,
        [nowMs, techName]
      );
      if (result.rows.length === 0) {
        return res.json({ ok: true, durationMin: 0 });
      }
      const durationMin = Math.round((nowMs - Number(result.rows[0].startedAtMs)) / 60000);
      res.json({ ok: true, durationMin });
    } catch (error) {
      console.error("POST /api/workshop-operator/break/end error:", error);
      res.status(500).json({ error: "Error finalizando pausa" });
    }
  }
);

// Protected: today's breaks
app.get(
  "/api/workshop-operator/breaks/today",
  requireWorkshopOperatorAuth,
  async (req, res) => {
    try {
      const { techName } = (req as any).workshopOperator as { techName: string };
      const startOfDayMs = new Date().setHours(0, 0, 0, 0);
      const result = await db.query(
        `SELECT id, "breakType", "startedAtMs", "endedAtMs", "jobId" FROM tech_breaks WHERE "techName" = $1 AND "startedAtMs" >= $2 ORDER BY "startedAtMs" DESC`,
        [techName, startOfDayMs]
      );
      res.json(result.rows);
    } catch (error) {
      console.error("GET /api/workshop-operator/breaks/today error:", error);
      res.status(500).json({ error: "Error obteniendo pausas" });
    }
  }
);

// Supervisor: set workshop PIN
app.put(
  "/api/techs/:name/workshop-pin",
  requireSupervisorRole,
  async (req, res) => {
    try {
      const techName = String(req.params.name || "").trim();
      const pin = String(req.body?.pin || "").trim();
      if (!techName) return res.status(400).json({ error: "Nombre requerido" });
      if (pin) {
        // Se guarda solo el hash; la columna en claro queda siempre a NULL.
        const { hash, salt } = makeSecret(pin);
        await db.query(
          `UPDATE techs
              SET "workshopPinHash" = $1, "workshopPinSalt" = $2, "workshopPin" = NULL
            WHERE name = $3`,
          [hash, salt, techName]
        );
      } else {
        // PIN vacío = revocar el acceso al portal.
        await db.query(
          `UPDATE techs
              SET "workshopPinHash" = NULL, "workshopPinSalt" = NULL, "workshopPin" = NULL
            WHERE name = $1`,
          [techName]
        );
      }
      res.json({ ok: true });
    } catch (error) {
      console.error("PUT /api/techs/:name/workshop-pin error:", error);
      res.status(500).json({ error: "Error guardando PIN" });
    }
  }
);

/* =========================================================
   WHATSAPP INBOUND
========================================================= */

async function extractAssistanceFromMessage(body: string, mediaUrls: string[]): Promise<{ data: Record<string, any>; confidence: string }> {
  const systemPrompt = `Eres un asistente especializado en asistencias en carretera.
Analiza el mensaje de WhatsApp y extrae los datos de la asistencia en formato JSON.
Reglas estrictas:
- NO inventes datos. Si un campo no está presente, devuelve null.
- Normaliza el teléfono al formato español (+34XXXXXXXXX o 6XXXXXXXX).
- Normaliza la matrícula al formato español (4 dígitos + 3 letras, o antiguo formato).
- Si hay un enlace de Google Maps, extráelo en googleMapsUrl.
- Si el mensaje da un número de cita o de autorización ("Cita 694163",
  "Nº de autorización A-4521"), ponlo en citaOAutorizacion. Solo el número: si
  dice "cita previa" sin número, devuelve null.
- Si el texto tiene muy poca información útil, marca confidence como "low".
- Si tiene información suficiente para crear una asistencia, marca confidence "high".
- En caso intermedio, "medium".

Devuelve SOLO el JSON sin texto adicional:
{
  "cliente": null,
  "telefonoWhatsapp": null,
  "direccion": null,
  "googleMapsUrl": null,
  "latitud": null,
  "longitud": null,
  "matricula": null,
  "vehiculo": null,
  "tipoAsistencia": null,
  "tipoVehiculo": null,
  "estadoVehiculo": null,
  "empresaSolicitante": null,
  "numeroExpedienteExterno": null,
  "citaOAutorizacion": null,
  "conductor": null,
  "telefonoConductor": null,
  "observaciones": null,
  "confidence": "medium",
  "warnings": []
}`;

  try {
    const rIa = await pedirIA({
      operacion: "assist.whatsapp-extract",
      proposito: "asistente",
      prompt: `${systemPrompt}\n\nMensaje WhatsApp:\n${body}${mediaUrls.length ? `\n\nAdjuntos: ${mediaUrls.join(", ")}` : ""}`,
      temperatura: 0.1,
      maxTokens: 4000,
    });

    const raw = rIa.texto || "{}";
    const cleaned = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
    const parsed = JSON.parse(cleaned);
    const confidence = parsed.confidence ?? "medium";
    return { data: parsed, confidence };
  } catch (e) {
    console.error("extractAssistanceFromMessage error:", e);
    return { data: {}, confidence: "low" };
  }
}

// Twilio sends form-encoded bodies for webhooks
app.post(
  "/api/whatsapp/inbound",
  express.urlencoded({ extended: false }),
  async (req, res) => {
    try {
      // Validate Twilio signature
      const authToken = process.env.TWILIO_AUTH_TOKEN ?? "";
      const twilioSig = req.headers["x-twilio-signature"] as string | undefined;
      // La firma se calcula sobre la URL EXACTA que Twilio llamó. El servicio
      // responde por varios nombres a la vez (dominio propio y el .onrender.com
      // heredado), así que se prueban todos en vez de fijar uno: cambiar de
      // dominio no debe depender de acertar con esta constante.
      const hostLlamado = req.get("x-forwarded-host") || req.get("host");
      const candidatos = [
        process.env.PUBLIC_APP_URL,
        hostLlamado ? `https://${hostLlamado}` : "",
        "https://app.mobilink.es",
        "https://sea-tarragona.onrender.com",
      ]
        .map((u) => String(u || "").trim().replace(/\/+$/, ""))
        .filter((u) => /^https?:\/\//i.test(u));
      const urls = [...new Set(candidatos)].map((u) => `${u}/api/whatsapp/inbound`);

      /*
       * Sin firma válida no se procesa NADA: el webhook responde 403 y corta.
       *
       * (Este comentario describía antes un diseño intermedio en el que los
       * caminos ya existentes —recobros, captura, borradores— seguían
       * procesándose con firma inválida y solo se protegían las citas. Ese
       * diseño se descartó y el código de abajo rechaza la petición entera,
       * pero el comentario se quedó diciendo lo contrario. El guard de
       * `citasWhatsapp/cableado.test.ts` no lo detectó porque compara el código
       * SIN comentarios, que es lo correcto para fijar comportamiento y lo que
       * deja pasar una descripción equivocada.)
       *
       * Consecuencia operativa, que hay que tener presente al desplegar: si la
       * URL configurada en la consola de Twilio no coincide con ninguna de las
       * candidatas, **deja de entrar todo el WhatsApp**, no solo las citas.
       */
      const firmaValida =
        Boolean(authToken) &&
        Boolean(twilioSig) &&
        urls.some((u) => twilio.validateRequest(authToken, twilioSig!, u, req.body));

      if (!firmaValida) {
        /*
         * Antes se seguía procesando, y eso era la vía de entrada más grave de
         * todo el servidor. Un mensaje sin firma llegaba a un `fetch` de
         * `MediaUrl0` que añadía las credenciales de Twilio en la cabecera: el
         * atacante ponía su propio dominio y se quedaba con el AUTH_TOKEN de la
         * cuenta. Con él se firman webhooks válidos y se manda WhatsApp desde el
         * número de la empresa. Además disparaba llamadas a la IA y escribía
         * notas en expedientes de recobro.
         *
         * Twilio firma siempre, así que una firma inválida es una de dos cosas:
         * alguien que no es Twilio, o la URL del webhook en la consola de Twilio
         * no coincide con ninguno de los nombres que este servicio se conoce. Lo
         * segundo se arregla mirando este log, que dice exactamente qué URLs se
         * han probado; lo primero no se atiende. El mismo criterio que ya se
         * aplicaba en server/satisfaction/routerCallback.ts.
         */
        console.warn(
          "[whatsapp] firma de Twilio ausente o inválida: petición rechazada.",
          authToken ? "" : "Falta TWILIO_AUTH_TOKEN.",
          twilioSig ? "" : "Falta la cabecera x-twilio-signature.",
          `URLs probadas: ${urls.join(" , ")}`
        );
        return res.status(403).send("Forbidden");
      }

      const {
        MessageSid,
        From,
        ProfileName,
        Body,
        NumMedia,
        ...rest
      } = req.body;

      if (!MessageSid || !From) {
        return res.status(400).send("Missing required fields");
      }

      // Dedup
      const existing = await db.query(
        `SELECT id FROM whatsapp_messages WHERE message_sid = $1`,
        [MessageSid]
      );
      if (existing.rows.length > 0) {
        return res.status(200).send("<Response></Response>");
      }

      const numMedia = Number(NumMedia ?? 0);
      const mediaUrls: string[] = [];
      for (let i = 0; i < numMedia; i++) {
        const url = req.body[`MediaUrl${i}`];
        if (url) mediaUrls.push(url);
      }

      const now = Date.now();

      // Save message
      const msgResult = await db.query(
        `INSERT INTO whatsapp_messages
          (message_sid, from_phone, profile_name, body, num_media, media_urls, raw_payload, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING id`,
        [
          MessageSid,
          From,
          ProfileName ?? null,
          Body ?? null,
          numMedia,
          mediaUrls.length ? JSON.stringify(mediaUrls) : null,
          JSON.stringify({ ...rest, From, ProfileName, Body, NumMedia, MessageSid }),
          now,
        ]
      );
      const msgId = msgResult.rows[0].id;

      /*
       * ── ¿Es la respuesta a una solicitud de confirmación de cita? ──────
       *
       * Antes que nada porque es lo único de este webhook que puede cambiar
       * algo que el taller ve como un compromiso con el cliente.
       */
      try {
        const intencion = intencionDeRespuesta({
          buttonPayload: req.body.ButtonPayload,
          buttonText: req.body.ButtonText,
          body: Body,
        });

        if (intencion) {
          if (!firmaValida) {
            /*
             * Inalcanzable desde que el webhook rechaza con 403 la firma
             * inválida, y se deja a propósito: es la acción más delicada de
             * este webhook —dar por confirmada una cita con un cliente— y si
             * algún día alguien vuelve a abrir la puerta de arriba, esta
             * segunda barrera sigue en pie.
             */
            console.error(
              `[Citas] respuesta «${intencion}» DESCARTADA por firma inválida ` +
                `(sid=${MessageSid}, de=${From}). Ninguna cita modificada.`
            );
          } else {
            const sidOriginal =
              req.body.OriginalRepliedMessageSid ?? req.body.OriginalRepliedMessageSId ?? null;
            const candidatas = await citasCandidatas(String(From), sidOriginal);
            const eleccion = eligeCitaParaRespuesta(candidatas, { sidOriginal });

            if (eleccion.tipo === "una") {
              if (respuestaYaAplicada(eleccion.cita as any, MessageSid)) {
                // Twilio reintenta. Sin esto, la segunda vuelta reescribiría la
                // hora y la ficha diría que confirmó más tarde de lo que fue.
                console.log(`[Citas] respuesta ${MessageSid} ya aplicada; se ignora`);
              } else {
                await cambiarCita(Number(eleccion.cita.id), () =>
                  cambiosPorRespuesta(intencion, {
                    ahoraMs: now,
                    respuesta: String(req.body.ButtonText ?? Body ?? ""),
                    messageSid: String(MessageSid),
                  })
                );
                console.log(
                  `[Citas] cita ${eleccion.cita.id} → ${intencion} ` +
                    `(por ${eleccion.via}, sid=${MessageSid})`
                );
              }
            } else if (eleccion.tipo === "ambigua") {
              // NO se toca ninguna. Confirmar la que no era es peor que no
              // confirmar: la de verdad se queda esperando y nadie se entera.
              console.error(
                `[Citas] REVISIÓN MANUAL: «${intencion}» de ${From} encaja con ` +
                  `${eleccion.candidatas.length} citas ` +
                  `(${eleccion.candidatas.map((c) => c.id).join(", ")}). ` +
                  `Ninguna modificada. sid=${MessageSid}`
              );
            } else {
              console.log(
                `[Citas] «${intencion}» de ${From} sin cita esperando confirmación.`
              );
            }
          }
        }
      } catch (e) {
        console.error("[Citas] error procesando respuesta de confirmación:", e);
      }

      // ── Respuesta de un cliente con expediente de recobro abierto ─────
      // Si el remitente coincide con el teléfono de un cliente con recobro
      // abierto, la respuesta se registra en el historial del expediente.
      try {
        const digits = String(From).replace(/[^0-9]/g, "");
        const local = digits.startsWith("34") ? digits.slice(2) : digits;
        if (local.length >= 9) {
          const caso = await db.query(
            `SELECT r.id FROM adm_recovery_cases r
             JOIN adm_customers cu ON cu.id = r.customer_id
             WHERE r.closed_at IS NULL
               AND (regexp_replace(COALESCE(cu.admin_phone,''), '[^0-9]', '', 'g') LIKE '%' || $1
                 OR regexp_replace(COALESCE(cu.phone,''), '[^0-9]', '', 'g') LIKE '%' || $1)
             ORDER BY r.updated_at DESC
             LIMIT 1`,
            [local]
          );
          if (caso.rows.length > 0) {
            await db.query(
              `INSERT INTO adm_recovery_actions (recovery_case_id, action_type, notes)
               VALUES ($1, 'respuesta_whatsapp', $2)`,
              [
                caso.rows[0].id,
                `${ProfileName ? ProfileName + ": " : ""}${Body || "(mensaje multimedia)"}`,
              ]
            );
            console.log(`[Recobros] respuesta WhatsApp registrada en expediente ${caso.rows[0].id}`);
          }
        }
      } catch (e) {
        console.error("[Recobros] error registrando respuesta WhatsApp:", e);
      }

      // ── Route to active capture session if one exists ─────────────────
      const activeSession = await db.query(
        `SELECT id, job_id FROM whatsapp_capture_sessions WHERE status = 'ACTIVE' LIMIT 1`
      );
      if (activeSession.rows.length > 0) {
        const { id: sessionId, job_id: jobId } = activeSession.rows[0];
        const msgType = detectMessageType(req.body);
        const mediaUrl0: string | null = req.body["MediaUrl0"] ?? null;

        // Parse vCard contact attachment
        let vcardContactName: string | null = null;
        let vcardContactPhone: string | null = null;
        if (msgType === "contact" && mediaUrl0) {
          try {
            const vcardResp = await descargarMedioTwilio(mediaUrl0);
            if (vcardResp.ok) {
              const vcardText = vcardResp.cuerpo.toString("utf8");
              const parsed = parseVCard(vcardText);
              vcardContactName = parsed.name;
              vcardContactPhone = parsed.phone;
            }
          } catch (vcErr) {
            console.warn("Could not parse vCard:", vcErr);
          }
        }

        /*
         * Guardar la copia del adjunto en nuestro almacén.
         *
         * Si no se puede, el mensaje se guarda igual —perderlo entero por una
         * foto sería peor— pero el MOTIVO se guarda con él. Antes solo iba al
         * log, y las fotos llevaban días sin verse antes de que nadie mirara
         * el log: con el motivo en la fila, el panel lo enseña donde iría la
         * foto y se sabe al momento si es Twilio, el almacén u otra cosa.
         */
        let storedUrl: string | null = null;
        let mediaError: string | null = null;
        if (mediaUrl0 && ["image","audio","video","document"].includes(msgType)) {
          try {
            const mediaResp = await descargarMedioTwilio(mediaUrl0);
            if (!mediaResp.ok) {
              mediaError = `Twilio contesta ${mediaResp.status} al descargar el adjunto`;
            } else {
              const contentType = mediaResp.contentType;
              const ext = contentType.split("/")[1]?.split(";")[0] ?? "bin";
              const buffer = mediaResp.cuerpo;
              const storagePath = `roadside/${jobId}/whatsapp_${Date.now()}.${ext}`;
              const { error: upErr } = await supabase.storage
                .from(process.env.SUPABASE_ROADSIDE_BUCKET || "roadside")
                .upload(storagePath, buffer, { contentType, upsert: false });
              if (upErr) {
                mediaError = `Almacén (Supabase): ${upErr.message}`;
              } else {
                const { data: pub } = supabase.storage
                  .from(process.env.SUPABASE_ROADSIDE_BUCKET || "roadside")
                  .getPublicUrl(storagePath);
                storedUrl = pub.publicUrl ?? null;
                if (!storedUrl) mediaError = "El almacén no ha devuelto dirección para la copia";
              }
            }
          } catch (mediaErr: any) {
            mediaError = String(mediaErr?.message ?? mediaErr);
          }
          if (mediaError) console.warn(`[captura] adjunto sin copia: ${mediaError}`);
        }

        // Detect Google Maps URL in text messages and extract coordinates
        let effectiveMsgType = msgType;
        let lat = req.body.Latitude ? parseFloat(req.body.Latitude) : null;
        let lng = req.body.Longitude ? parseFloat(req.body.Longitude) : null;
        let resolvedAddress: string | null = req.body.Label ?? null;

        if (msgType === "text" && Body) {
          // Coordenadas DMS escritas en el propio mensaje (ubicaciones reenviadas de
          // Google Maps: `41°04'55.2"N 1°08'54.6"E`). Es la vía más fiable: sin red.
          const dms = Body.match(
            /(\d{1,3})°(\d{1,2})'([\d.]+)"?\s*([NS])[\s,+]+(\d{1,3})°(\d{1,2})'([\d.]+)"?\s*([EW])/
          );
          if (dms) {
            const latAbs = Number(dms[1]) + Number(dms[2]) / 60 + Number(dms[3]) / 3600;
            const lngAbs = Number(dms[5]) + Number(dms[6]) / 60 + Number(dms[7]) / 3600;
            lat = dms[4].toUpperCase() === "S" ? -latAbs : latAbs;
            lng = dms[8].toUpperCase() === "W" ? -lngAbs : lngAbs;
            effectiveMsgType = "location";
          }
          /*
           * El enlace de mapa lo pone quien manda el mensaje, y antes se abría
           * tal cual siguiendo redirecciones. El patrón anterior no cerraba el
           * host —`(maps\.app\.goo\.gl|…)[^\s]*`— así que
           * `https://maps.app.goo.gl.atacante.tld/x` lo cumplía y el servidor
           * acababa pidiendo la URL del atacante y siguiéndole las
           * redirecciones a donde quisiera, incluida la red interna.
           *
           * Ahora el patrón exige que el host termine ahí (`/`, `?`, `#` o fin)
           * y, además, `fetchSeguro` vuelve a comprobar el host en cada salto:
           * el patrón puede quedarse corto algún día, la lista blanca no.
           *
           * Las redirecciones sí se siguen, porque son el motivo de la llamada:
           * un enlace corto solo suelta las coordenadas al expandirse. Se
           * limitan a cinco y cada una se revalida.
           */
          const enlaceMapa = extraerEnlaceMapa(Body);
          if (enlaceMapa && lat == null) {
            try {
              const mapsResp = await fetchSeguro(enlaceMapa, {
                hostsPermitidos: HOSTS_MAPAS,
                maxRedirecciones: 5,
                maxBytes: 2 * 1024 * 1024,
                timeoutMs: 5000,
              });
              const finalUrl = decodeURIComponent(mapsResp.urlFinal);
              // Extract lat/lng from URL patterns like @41.123,1.456, ?q=41.123,1.456, ll=..., !3d..!4d..,
              // or DMS in the place name of the final URL
              const coordMatch = finalUrl.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) ||
                                 finalUrl.match(/[?&]q=(-?\d+\.\d+),(-?\d+\.\d+)/) ||
                                 finalUrl.match(/[?&]ll=(-?\d+\.\d+),(-?\d+\.\d+)/) ||
                                 finalUrl.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
              const urlDms = coordMatch ? null : finalUrl.match(
                /(\d{1,3})°(\d{1,2})'([\d.]+)"?([NS])\+?(\d{1,3})°(\d{1,2})'([\d.]+)"?([EW])/
              );
              if (coordMatch || urlDms) {
                if (coordMatch) {
                  lat = parseFloat(coordMatch[1]);
                  lng = parseFloat(coordMatch[2]);
                } else if (urlDms) {
                  const latAbs = Number(urlDms[1]) + Number(urlDms[2]) / 60 + Number(urlDms[3]) / 3600;
                  const lngAbs = Number(urlDms[5]) + Number(urlDms[6]) / 60 + Number(urlDms[7]) / 3600;
                  lat = urlDms[4].toUpperCase() === "S" ? -latAbs : latAbs;
                  lng = urlDms[8].toUpperCase() === "W" ? -lngAbs : lngAbs;
                }
                effectiveMsgType = "location";
                // Reverse geocode
                try {
                  const geoResp = await fetch(
                    `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`,
                    { headers: { "User-Agent": "sea-tarragona-app/1.0" } }
                  );
                  if (geoResp.ok) {
                    const geoData: any = await geoResp.json();
                    resolvedAddress = geoData.display_name ?? null;
                  }
                } catch {}
              }
            } catch (mapsErr) {
              console.warn("Google Maps URL resolution failed:", mapsErr);
            }
          }
        }

        // Reverse geocode native GPS location using Nominatim
        // (effectiveMsgType cubre también las coordenadas DMS extraídas del texto)
        if (effectiveMsgType === "location" && lat != null && lng != null && !resolvedAddress) {
          try {
            const geoResp = await fetch(
              `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`,
              { headers: { "User-Agent": "sea-tarragona-app/1.0" } }
            );
            if (geoResp.ok) {
              const geoData: any = await geoResp.json();
              resolvedAddress = geoData.display_name ?? null;
            }
          } catch (geoErr) {
            console.warn("Reverse geocoding failed:", geoErr);
          }
        }

        const capMsg = await db.query(
          `INSERT INTO whatsapp_capture_messages
            (session_id, job_id, message_sid, from_phone, message_type,
             text_content, media_url, media_stored_url,
             latitude, longitude, address, contact_name, contact_phone,
             raw_payload, received_at,
             transcript_status, media_error)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
           RETURNING id`,
          [
            sessionId, jobId, MessageSid, From, effectiveMsgType,
            effectiveMsgType === "location" ? null : (Body ?? null),
            mediaUrl0,
            storedUrl,
            lat,
            lng,
            resolvedAddress,
            vcardContactName,
            vcardContactPhone,
            JSON.stringify(req.body),
            Date.now(),
            effectiveMsgType === "audio" ? "pending" : "none",
            mediaError,
          ]
        );
        console.log(`WhatsApp capture: message ${MessageSid} routed to session #${sessionId} (job ${jobId})`);

        // Audio → transcribir en segundo plano (no bloquea la respuesta a Twilio)
        if (effectiveMsgType === "audio" && mediaUrl0 && capMsg.rows[0]?.id) {
          void transcribeCaptureAudio(capMsg.rows[0].id, mediaUrl0);
        }

        return res.status(200).type("text/xml").send("<Response></Response>");
      }

      // Extract with AI
      const { data: extracted, confidence } = await extractAssistanceFromMessage(
        Body ?? "",
        mediaUrls
      );

      /*
       * El número de cita, también con una regla determinista.
       *
       * Es el número que después pide la aseguradora o el gestor de flota para
       * pagar el servicio, así que conviene que el mismo texto dé siempre la
       * misma respuesta. La IA sigue mirando —caza maneras de escribirlo que la
       * regla no tiene— pero si ella no lo ve y la regla sí, manda la regla.
       */
      if (!extracted.citaOAutorizacion) {
        const cita = numeroDeCita(Body ?? "");
        if (cita) extracted.citaOAutorizacion = cita;
      }

      // Save draft
      const draftResult = await db.query(
        `INSERT INTO assistance_drafts
          (source, source_message_id, extracted_json, confidence, status, created_at, updated_at)
         VALUES ('whatsapp', $1, $2, $3, 'pending', $4, $4)
         RETURNING id`,
        [msgId, JSON.stringify(extracted), confidence, now]
      );
      const draftId = draftResult.rows[0].id;

      // Link message → draft
      await db.query(
        `UPDATE whatsapp_messages SET processed = true, assistance_draft_id = $1 WHERE id = $2`,
        [draftId, msgId]
      );

      console.log(`WhatsApp inbound: ${MessageSid} from ${From}, draft #${draftId}, confidence=${confidence}`);

      // Twilio expects TwiML response
      return res.status(200).type("text/xml").send("<Response></Response>");
    } catch (error) {
      console.error("POST /api/whatsapp/inbound error:", error);
      return res.status(200).type("text/xml").send("<Response></Response>");
    }
  }
);

app.post(
  "/api/whatsapp/status",
  express.urlencoded({ extended: false }),
  async (req, res) => {
    try {
      const { MessageSid, MessageStatus, ErrorCode } = req.body;
      console.log(`WhatsApp status update: ${MessageSid} → ${MessageStatus}${ErrorCode ? ` (err ${ErrorCode})` : ""}`);

      // Actualizar estado del WhatsApp de seguimiento en la asistencia correspondiente.
      // Ranking para no rebajar (p.ej. un 'delivered' tardío no debe pisar 'read').
      /*
       * ¿Es el mensaje de confirmación de una cita?
       *
       * Va ANTES que la consulta de asistencias y con su propio try: si algo
       * falla aquí, el seguimiento de asistencias tiene que seguir
       * funcionando exactamente igual que antes de existir esto.
       *
       * Solo mueve el estado del MENSAJE. `confirmationStatus` —lo que ha
       * dicho el cliente— no se toca desde aquí bajo ningún concepto: que
       * alguien lea un WhatsApp no dice si va a venir.
       */
      if (MessageSid && MessageStatus) {
        try {
          const estado = estadoEnvioDeTwilio(MessageStatus);
          if (estado) {
            const cita = await aplicarEstadoDeEnvio(String(MessageSid), estado, Date.now());
            if (cita) {
              console.log(`[Citas] confirmación ${cita.id}: mensaje ${estado}`);
            }
          }
        } catch (e) {
          console.error("[Citas] error aplicando estado de envío:", e);
        }
      }

      if (MessageSid && MessageStatus) {
        await db.query(
          `UPDATE roadside_assistances
           SET "waStatus" = $2, "waStatusAtMs" = $3
           WHERE "trackingWhatsappSid" = $1
             AND (
               $2 IN ('failed','undelivered')
               OR COALESCE(CASE "waStatus"
                    WHEN 'queued' THEN 0 WHEN 'sent' THEN 1
                    WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE -1 END, -1)
                  <= CASE $2
                    WHEN 'queued' THEN 0 WHEN 'sent' THEN 1
                    WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE -1 END
             )`,
          [MessageSid, MessageStatus, Date.now()]
        );
      }
      return res.status(200).send("OK");
    } catch (error) {
      console.error("POST /api/whatsapp/status error:", error);
      return res.status(200).send("OK");
    }
  }
);

app.get("/api/whatsapp/messages", requireSupervisorRole, async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit ?? 50), 200);
    const offset = Number(req.query.offset ?? 0);
    const result = await db.query(
      `SELECT m.*, d.extracted_json, d.confidence, d.status AS draft_status, d.id AS draft_id
       FROM whatsapp_messages m
       LEFT JOIN assistance_drafts d ON d.id = m.assistance_draft_id
       ORDER BY m.created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    const total = await db.query(`SELECT COUNT(*) FROM whatsapp_messages`);
    return res.json({ items: result.rows, total: Number(total.rows[0].count) });
  } catch (error) {
    console.error("GET /api/whatsapp/messages error:", error);
    return res.status(500).json({ error: "Error obteniendo mensajes" });
  }
});

app.get("/api/assistance-drafts", requireSupervisorRole, async (req, res) => {
  try {
    const status = req.query.status as string | undefined;
    const params: any[] = [];
    const where = status ? `WHERE d.status = $${params.push(status)}` : "";
    const result = await db.query(
      `SELECT d.*, m.from_phone, m.profile_name, m.body AS original_body, m.media_urls
       FROM assistance_drafts d
       LEFT JOIN whatsapp_messages m ON m.id = d.source_message_id
       ${where}
       ORDER BY d.created_at DESC
       LIMIT 100`,
      params
    );
    return res.json(result.rows);
  } catch (error) {
    console.error("GET /api/assistance-drafts error:", error);
    return res.status(500).json({ error: "Error obteniendo borradores" });
  }
});

app.patch("/api/assistance-drafts/:id", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { extracted_json, status } = req.body;
    const result = await db.query(
      `UPDATE assistance_drafts
       SET extracted_json = COALESCE($2, extracted_json),
           status = COALESCE($3, status),
           updated_at = $4
       WHERE id = $1 RETURNING *`,
      [id, extracted_json ? JSON.stringify(extracted_json) : null, status ?? null, Date.now()]
    );
    return res.json(result.rows[0]);
  } catch (error) {
    console.error("PATCH /api/assistance-drafts/:id error:", error);
    return res.status(500).json({ error: "Error actualizando borrador" });
  }
});

app.post("/api/assistance-drafts/:id/ignore", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    await db.query(
      `UPDATE assistance_drafts SET status = 'ignored', updated_at = $2 WHERE id = $1`,
      [id, Date.now()]
    );
    return res.json({ ok: true });
  } catch (error) {
    console.error("POST /api/assistance-drafts/:id/ignore error:", error);
    return res.status(500).json({ error: "Error ignorando borrador" });
  }
});

app.post("/api/whatsapp/send", requireSupervisorRole, async (req, res) => {
  try {
    const { to, body } = req.body;
    if (!to || !body) return res.status(400).json({ error: "Faltan campos to/body" });

    const from = process.env.TWILIO_WHATSAPP_FROM || process.env.TWILIO_WHATSAPP_NUMBER || "whatsapp:+34610473079";
    const toFormatted = to.startsWith("whatsapp:") ? to : `whatsapp:${to}`;

    const message = await twilioClient.messages.create({ from, to: toFormatted, body });
    console.log(`WhatsApp reply sent to ${toFormatted}: ${message.sid}`);
    return res.json({ ok: true, sid: message.sid });
  } catch (error: any) {
    console.error("POST /api/whatsapp/send error:", error);
    return res.status(500).json({ error: error.message ?? "Error enviando mensaje" });
  }
});

/* =========================================================
   WHATSAPP CAPTURE SESSIONS
========================================================= */

// Helper: AI analysis of capture session messages
// Transcribe un audio de WhatsApp (Whisper) y lo guarda en el mensaje de captura.
// Se ejecuta async tras responder a Twilio (no bloquea el webhook).
async function transcribeCaptureAudio(captureMessageId: number, twilioMediaUrl: string) {
  try {
    await db.query(
      `UPDATE whatsapp_capture_messages SET transcript_status = 'pending' WHERE id = $1`,
      [captureMessageId]
    );

    // La URL la manda quien envía el mensaje: solo se descarga si es de Twilio.
    const resp = await descargarMedioTwilio(twilioMediaUrl);
    if (!resp.ok) throw new Error(`Audio download HTTP ${resp.status}`);

    const contentType = resp.contentType || "audio/ogg";
    const ext = (contentType.split("/")[1] || "ogg").split(";")[0];
    const buffer = resp.cuerpo;

    const file = await toFile(buffer, `audio.${ext}`, { type: contentType });
    const transcript = await transcribirAudio(file, {
      operacion: "assist.whatsapp-transcripcion",
      prompt: "Asistencia en carretera: matrícula, avería, ubicación, chofer, autorización.",
    });

    // Guardamos la transcripción y la usamos como text_content para que el análisis IA la incluya
    const upd = await db.query(
      `UPDATE whatsapp_capture_messages
       SET transcript = $2, transcript_status = 'done',
           text_content = COALESCE(NULLIF(text_content, ''), $2)
       WHERE id = $1
       RETURNING job_id`,
      [captureMessageId, transcript]
    );
    console.log(`WhatsApp audio transcrito (capture msg #${captureMessageId}): ${transcript.slice(0, 80)}…`);

    // Si el audio empieza por "trabajos a realizar", añadir el resto al campo de la asistencia
    const jobId = upd.rows[0]?.job_id;
    if (jobId) {
      const norm = transcript
        .toLowerCase()
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, ""); // sin acentos
      if (norm.startsWith("trabajos a realizar")) {
        // Quita el encabezado "trabajos a realizar" (y posible ":" o "-") del texto original
        const cuerpo = transcript.replace(/^\s*trabajos a realizar\s*[:.\-]?\s*/i, "").trim();
        if (cuerpo) {
          await db.query(
            `UPDATE roadside_assistances
             SET "trabajosARealizar" =
                   CASE WHEN COALESCE("trabajosARealizar", '') = ''
                        THEN $2
                        ELSE "trabajosARealizar" || E'\\n' || $2 END,
                 "updatedAtMs" = $3
             WHERE id = $1`,
            [jobId, cuerpo, Date.now()]
          );
          console.log(`Trabajos a realizar añadidos a asistencia #${jobId} desde audio`);
        }
      }
    }
  } catch (e) {
    console.error("transcribeCaptureAudio error:", e);
    await db.query(
      `UPDATE whatsapp_capture_messages SET transcript_status = 'error' WHERE id = $1`,
      [captureMessageId]
    ).catch(() => {});
  }
}

// El análisis de la sesión de captura vive en core/whatsappCapture.ts:
// lo comparten Mobilink Assist y Central Pro, que reciben por el mismo número.

// Helper: detect message type from Twilio payload
function detectMessageType(body: Record<string, any>): string {
  const numMedia = Number(body.NumMedia ?? 0);
  if (body.Latitude) return "location";
  if (body.Body?.startsWith("BEGIN:VCARD")) return "contact";
  if (numMedia > 0) {
    const contentType: string = body["MediaContentType0"] ?? "";
    if (contentType.startsWith("image/")) return "image";
    if (contentType.startsWith("video/")) return "video";
    if (contentType.startsWith("audio/")) return "audio";
    if (contentType.includes("vcard") || contentType.includes("x-vcard")) return "contact";
    return "document";
  }
  return "text";
}

function parseVCard(vcardText: string): { name: string | null; phone: string | null } {
  const fnMatch = vcardText.match(/^FN[^:]*:(.+)$/m);
  const name = fnMatch ? fnMatch[1].trim() : null;
  const telMatch = vcardText.match(/^TEL[^:]*:([+\d\s\-()]+)$/m);
  const phone = telMatch ? telMatch[1].replace(/\s+/g, "").trim() : null;
  return { name, phone };
}

// GET active session (global)
app.get("/api/whatsapp-capture/active", requireAdminRole, async (_req, res) => {
  try {
    const result = await db.query(
      `SELECT s.*, COALESCE(NULLIF(ra.plate, ''), ra."plateRemolque") AS plate, ra."customerName"
       FROM whatsapp_capture_sessions s
       LEFT JOIN roadside_assistances ra ON ra.id = s.job_id
       WHERE s.status = 'ACTIVE'
       ORDER BY s.started_at DESC
       LIMIT 1`
    );
    return res.json(result.rows[0] ?? null);
  } catch (error) {
    console.error("GET /api/whatsapp-capture/active error:", error);
    return res.status(500).json({ error: "Error obteniendo sesión activa" });
  }
});

// GET session + messages for a job
app.get("/api/whatsapp-capture/by-job/:jobId", requireAdminRole, async (req, res) => {
  try {
    const jobId = Number(req.params.jobId);
    const sessionResult = await db.query(
      `SELECT * FROM whatsapp_capture_sessions WHERE job_id = $1 ORDER BY started_at DESC LIMIT 1`,
      [jobId]
    );
    if (!sessionResult.rows.length) return res.json(null);
    const session = sessionResult.rows[0];
    await reconcileCaptureAiStatus(session);
    session.started_at = session.started_at ? Number(session.started_at) : null;
    session.ended_at = session.ended_at ? Number(session.ended_at) : null;
    session.ai_started_at = session.ai_started_at ? Number(session.ai_started_at) : null;
    if (session.ai_suggestions) {
      try { session.ai_suggestions = JSON.parse(session.ai_suggestions); } catch {}
    }
    const msgResult = await db.query(
      `SELECT * FROM whatsapp_capture_messages WHERE session_id = $1 ORDER BY received_at ASC`,
      [session.id]
    );
    const messages = msgResult.rows.map((m: any) => ({
      ...m,
      received_at: m.received_at ? Number(m.received_at) : null,
      latitude: m.latitude != null ? Number(m.latitude) : null,
      longitude: m.longitude != null ? Number(m.longitude) : null,
    }));
    // La copia en Supabase, con enlace firmado; la de Twilio se deja como
    // está, que el navegador no la puede abrir igualmente.
    await firmarEnFilas(messages, ["media_stored_url"]);
    return res.json({ ...session, messages });
  } catch (error) {
    console.error("GET /api/whatsapp-capture/by-job error:", error);
    return res.status(500).json({ error: "Error obteniendo sesión" });
  }
});

// POST start capture session
app.post("/api/whatsapp-capture/sessions", requireAdminRole, async (req, res) => {
  try {
    const { job_id, created_by } = req.body;
    if (!job_id) return res.status(400).json({ error: "job_id requerido" });

    // Solo puede haber una captura activa a la vez (los WhatsApp entrantes se
    // enrutan a la sesión activa). Si la que bloquea es de una asistencia ya
    // cerrada, se cierra sola y se permite la nueva.
    const existing = await db.query(
      `SELECT s.id, s.job_id, s.connect_assistance_id,
              COALESCE(NULLIF(ra.plate, ''), ra."plateRemolque") AS plate,
              ra."customerName", ra.status AS job_status, ca.status AS connect_status
       FROM whatsapp_capture_sessions s
       LEFT JOIN roadside_assistances ra ON ra.id = s.job_id
       LEFT JOIN connect_assistances ca ON ca.id = s.connect_assistance_id
       WHERE s.status = 'ACTIVE'`
    );
    const CLOSED = new Set(["llegada_taller", "redirigida", "cancelada"]);
    const CONNECT_CLOSED = new Set(["at_workshop", "cancelled"]);
    for (const active of existing.rows) {
      // Misma asistencia: ya tiene su captura, no creamos otra
      if (Number(active.job_id) === Number(job_id)) {
        return res.status(409).json({ error: "Esta asistencia ya tiene una captura activa" });
      }
      // Captura de Central Pro (mismo número de WhatsApp): solo se cierra sola
      // si su asistencia ya está cerrada; si sigue viva, manda ella.
      if (active.connect_assistance_id != null || active.job_id == null) {
        const cerrada = active.connect_status != null && CONNECT_CLOSED.has(active.connect_status);
        if (cerrada) {
          await db.query(
            `UPDATE whatsapp_capture_sessions SET status = 'CLOSED', ended_at = $2 WHERE id = $1`,
            [active.id, Date.now()]
          );
          continue;
        }
        return res.status(409).json({
          error: "Hay una captura activa en Assist Central Pro. Ciérrala antes de empezar otra.",
          activeSession: active,
        });
      }
      // Captura huérfana (asistencia cerrada o inexistente) → cerrarla automáticamente
      if (!active.job_status || CLOSED.has(active.job_status)) {
        await db.query(
          `UPDATE whatsapp_capture_sessions SET status = 'CLOSED', ended_at = $2 WHERE id = $1`,
          [active.id, Date.now()]
        );
        continue;
      }
      // Captura activa de otra asistencia AÚN ABIERTA → bloquear
      const label = active.plate || active.customerName || `#${active.job_id}`;
      return res.status(409).json({
        error: `Ya hay una captura activa en la asistencia ${label}. Ciérrala antes de empezar otra.`,
        activeSession: active,
      });
    }

    const now = Date.now();
    const result = await db.query(
      `INSERT INTO whatsapp_capture_sessions (job_id, status, started_at, created_by)
       VALUES ($1, 'ACTIVE', $2, $3)
       RETURNING *`,
      [job_id, now, created_by ?? null]
    );
    const row = result.rows[0];
    row.started_at = row.started_at ? Number(row.started_at) : null;
    row.ended_at = row.ended_at ? Number(row.ended_at) : null;
    return res.json(row);
  } catch (error) {
    console.error("POST /api/whatsapp-capture/sessions error:", error);
    return res.status(500).json({ error: "Error iniciando sesión" });
  }
});

// POST close session + trigger AI
app.post("/api/whatsapp-capture/sessions/:id/close", requireAdminRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const session = await db.query(
      `SELECT * FROM whatsapp_capture_sessions WHERE id = $1`,
      [id]
    );
    if (!session.rows.length) return res.status(404).json({ error: "Sesión no encontrada" });
    if (session.rows[0].status === "CLOSED") return res.status(400).json({ error: "Sesión ya cerrada" });

    const now = Date.now();
    await db.query(
      `UPDATE whatsapp_capture_sessions SET status = 'CLOSED', ended_at = $2 WHERE id = $1`,
      [id, now]
    );

    // Save WhatsApp media as roadside_assistance_files and build notes from text messages
    const jobId = session.rows[0].job_id;
    const msgs = await db.query(
      `SELECT * FROM whatsapp_capture_messages WHERE session_id = $1 ORDER BY received_at ASC`,
      [id]
    );
    const noteLines: string[] = [];
    for (const msg of msgs.rows) {
      if ((msg.message_type === "image" || msg.message_type === "video" || msg.message_type === "audio" || msg.message_type === "document") && (msg.media_stored_url || msg.media_url)) {
        /*
         * ── La URL que se guarda tiene que poder abrirse ──────────────────
         *
         * Aquí se guardaba «la copia, y si no hay, la de Twilio». La de Twilio
         * exige usuario y contraseña —las del SERVIDOR—, así que esa fila
         * quedaba en la ficha como una foto que ningún navegador puede abrir:
         * salía rota, y al pulsarla el panel pedía las credenciales de Twilio a
         * quien estaba delante.
         *
         * La copia falta cuando la subida falló al recibir el mensaje, que es
         * un fallo que se traga a propósito para no perder el mensaje entero.
         * Pero el servidor SÍ puede bajarla: tiene las credenciales. Así que se
         * reintenta aquí, que es la segunda y última oportunidad de conservar
         * esa foto antes de que la sesión se cierre.
         *
         * Si tampoco se puede, no se inserta nada: una fila con una URL que no
         * abre es peor que no tener la fila, porque parece una foto perdida.
         */
        let url = msg.media_stored_url;
        if (!url && msg.media_url) {
          url = await rescatarMedioDeTwilio(jobId, msg.media_url).catch(() => null);
          if (url) {
            await db.query(
              `UPDATE whatsapp_capture_messages SET media_stored_url = $2 WHERE id = $1`,
              [msg.id, url]
            ).catch(() => {});
          }
        }
        if (!url) {
          console.warn(
            `[captura] adjunto ${msg.id} sin copia y sin rescate: no se guarda en la ficha`
          );
          continue;
        }
        // Evitar duplicados al reabrir y volver a cerrar la sesión: solo insertar si esa URL aún no está guardada
        const nombreWa = `WhatsApp ${msg.message_type} ${new Date(Number(msg.received_at)).toLocaleTimeString("es-ES")}`;
        const guardado = await db.query(
          `INSERT INTO roadside_assistance_files ("assistanceId", kind, url, "fileName", "createdAtMs")
           SELECT $1, $2, $3, $4, $5
           WHERE NOT EXISTS (
             SELECT 1 FROM roadside_assistance_files WHERE "assistanceId" = $1 AND url = $3
           )
           RETURNING id, "createdAtMs"`,
          [jobId, `whatsapp_${msg.message_type}`, url, nombreWa, now]
        ).catch(() => null);
        // Solo si se ha insertado de verdad: al reabrir y cerrar la sesión no
        // se inserta nada, y catalogar de nuevo sería contarlo dos veces.
        if (guardado?.rows?.[0]) {
          void registrarFicheroDeAssist({
            fileId: guardado.rows[0].id, assistanceId: jobId,
            kind: `whatsapp_${msg.message_type}`, url, fileName: nombreWa,
            createdAtMs: Number(guardado.rows[0].createdAtMs),
          });
        }
      }
      if (msg.message_type === "text" && msg.text_content) {
        noteLines.push(`[WhatsApp ${new Date(Number(msg.received_at)).toLocaleTimeString("es-ES")}] ${msg.text_content}`);
      }
      if (msg.message_type === "location" && msg.address) {
        noteLines.push(`[Ubicación GPS] ${msg.address}`);
      }
    }
    // Append WhatsApp notes to assistance notes field
    if (noteLines.length > 0) {
      const existing = await db.query(`SELECT notes FROM roadside_assistances WHERE id = $1`, [jobId]);
      const prevNotes = existing.rows[0]?.notes ?? "";
      // Evitar duplicar notas ya añadidas en un cierre anterior de la misma sesión
      const freshLines = noteLines.filter((l) => !prevNotes.includes(l));
      if (freshLines.length > 0) {
        const newNotes = [prevNotes, ...freshLines].filter(Boolean).join("\n");
        await db.query(`UPDATE roadside_assistances SET notes = $2, "updatedAtMs" = $3 WHERE id = $1`, [jobId, newNotes, now]);
      }
    }

    // Marcamos 'pending' de forma síncrona para que la respuesta del cierre ya
    // lleve el estado correcto; el análisis corre en segundo plano y persiste
    // done/error en la sesión (core/whatsappCapture.ts).
    await db.query(
      `UPDATE whatsapp_capture_sessions
       SET ai_status = 'pending', ai_error = NULL, ai_started_at = $2
       WHERE id = $1`,
      [id, now]
    );
    saveCaptureAnalysis(id)
      .then((s) => console.log(`WhatsApp capture session #${id} analizada (${Object.keys(s).length} campos)`))
      .catch((e) => console.error("AI analysis error:", e));

    const updated = await db.query(`SELECT * FROM whatsapp_capture_sessions WHERE id = $1`, [id]);
    return res.json(updated.rows[0]);
  } catch (error) {
    console.error("POST /api/whatsapp-capture/sessions/:id/close error:", error);
    return res.status(500).json({ error: "Error cerrando sesión" });
  }
});

// POST reopen a closed session to receive more WhatsApp messages
app.post("/api/whatsapp-capture/sessions/:id/reopen", requireAdminRole, async (req, res) => {
  try {
    const id = Number(req.params.id);

    // No puede haber otra sesión activa
    const existing = await db.query(
      `SELECT id FROM whatsapp_capture_sessions WHERE status = 'ACTIVE' AND id != $1 LIMIT 1`,
      [id]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: "Ya existe otra captura activa. Ciérrala primero." });
    }

    const result = await db.query(
      `UPDATE whatsapp_capture_sessions
       SET status = 'ACTIVE', ended_at = NULL, ai_suggestions = NULL,
           ai_status = NULL, ai_error = NULL, ai_started_at = NULL
       WHERE id = $1
       RETURNING *`,
      [id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "Sesión no encontrada" });
    const row = result.rows[0];
    row.started_at = row.started_at ? Number(row.started_at) : null;
    row.ended_at = null;
    return res.json(row);
  } catch (error) {
    console.error("POST /api/whatsapp-capture/sessions/:id/reopen error:", error);
    return res.status(500).json({ error: "Error reabriendo sesión" });
  }
});

// POST relanzar el análisis IA de una sesión ya cerrada, sin tener que
// reabrirla y volver a cerrarla (que borraría los mensajes del contexto).
app.post("/api/whatsapp-capture/sessions/:id/reanalyze", requireAdminRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const session = await db.query(
      `SELECT id, status, ai_status FROM whatsapp_capture_sessions WHERE id = $1`,
      [id]
    );
    if (!session.rows.length) return res.status(404).json({ error: "Sesión no encontrada" });
    if (session.rows[0].status !== "CLOSED") {
      return res.status(400).json({ error: "La captura sigue abierta. Ciérrala para analizarla." });
    }
    if (session.rows[0].ai_status === "pending") {
      return res.status(409).json({ error: "Ya hay un análisis en curso." });
    }

    await db.query(
      `UPDATE whatsapp_capture_sessions
       SET ai_status = 'pending', ai_error = NULL, ai_started_at = $2
       WHERE id = $1`,
      [id, Date.now()]
    );
    saveCaptureAnalysis(id).catch((e) => console.error("AI reanalysis error:", e));
    return res.json({ ok: true, ai_status: "pending" });
  } catch (error) {
    console.error("POST /api/whatsapp-capture/sessions/:id/reanalyze error:", error);
    return res.status(500).json({ error: "Error relanzando el análisis" });
  }
});

// POST apply AI suggestion to assistance
app.post("/api/whatsapp-capture/sessions/:id/apply", requireAdminRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const session = await db.query(
      `SELECT * FROM whatsapp_capture_sessions WHERE id = $1`,
      [id]
    );
    if (!session.rows.length) return res.status(404).json({ error: "Sesión no encontrada" });

    const { field, value } = req.body;
    if (!field || value === undefined) return res.status(400).json({ error: "field y value requeridos" });

    const jobId = session.rows[0].job_id;

    // Allowed fields that can be applied to roadside_assistances
    const ALLOWED_FIELDS: Record<string, string> = {
      customerName: '"customerName"',
      customerPhone: '"customerPhone"',
      conductorNombre: '"conductorNombre"',
      plate: "plate",
      plateRemolque: '"plateRemolque"',
      address: "address",
      latitude: "latitude",
      longitude: "longitude",
      vehicleDescription: '"vehicleDescription"',
      descripcionAveria: '"descripcionAveria"',
      // El nº de cita que da quien solicita. Va al mismo campo que se rellena a
      // mano en el formulario, no a observaciones: es el que después pide la
      // aseguradora para pagar, y enterrado en un texto largo no se encuentra.
      solicitanteAutorizacion: '"solicitanteAutorizacion"',
      notes: "notes",
    };

    // Añadir a observaciones sin borrar lo que ya hubiera (los datos sueltos
    // leídos de una foto se acumulan, no se pisan entre ellos)
    if (field === "notesAppend") {
      const linea = String(value ?? "").trim();
      if (!linea) return res.status(400).json({ error: "Texto vacío" });
      const prev = await db.query(`SELECT notes FROM roadside_assistances WHERE id = $1`, [jobId]);
      const actuales = String(prev.rows[0]?.notes ?? "");
      if (!actuales.includes(linea)) {
        await db.query(
          `UPDATE roadside_assistances SET notes = $2, "updatedAtMs" = $3 WHERE id = $1`,
          [jobId, [actuales, linea].filter(Boolean).join("\n"), Date.now()]
        );
      }
      const updated = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1`, [jobId]);
      return res.json({ ok: true, assistance: updated.rows[0] });
    }

    // Special compound action: apply location (address + lat + lng)
    if (field === "location") {
      const { address: addr, latitude: locLat, longitude: locLng } = value as any;
      await db.query(
        `UPDATE roadside_assistances SET address = $2, latitude = $3, longitude = $4, "updatedAtMs" = $5 WHERE id = $1`,
        [jobId, addr ?? "", locLat ?? null, locLng ?? null, Date.now()]
      );
      const updated = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1`, [jobId]);
      return res.json({ ok: true, assistance: updated.rows[0] });
    }

    // El país de la matrícula, leído de la banda azul de la foto.
    if (field === "paisMatricula") {
      const pais = paisMatriculaDe(value);
      if (!pais) return res.status(400).json({ error: "País no válido" });
      await db.query(
        `UPDATE roadside_assistances SET "paisMatricula" = $2, "updatedAtMs" = $3 WHERE id = $1`,
        [jobId, pais, Date.now()]
      );
      const updated = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1`, [jobId]);
      return res.json({ ok: true, assistance: updated.rows[0] });
    }

    if (!ALLOWED_FIELDS[field]) return res.status(400).json({ error: "Campo no permitido" });

    await db.query(
      `UPDATE roadside_assistances SET ${ALLOWED_FIELDS[field]} = $2, "updatedAtMs" = $3 WHERE id = $1`,
      [jobId, value, Date.now()]
    );

    /*
     * Al aplicar la matrícula del camión va con ella el país que la IA leyó en
     * la misma foto, si la matrícula es la misma y la oficina no había puesto
     * ya uno. Sin esto, una placa italiana leída por WhatsApp salía dibujada
     * como española.
     */
    if (field === "plate") {
      const sug = session.rows[0].ai_suggestions;
      const ia = typeof sug === "string" ? (() => { try { return JSON.parse(sug); } catch { return null; } })() : sug;
      const pais = paisParaGuardar(ia?.paisMatricula, ia?.plate, String(value ?? ""), normalizePlateText);
      if (pais) {
        await db.query(
          `UPDATE roadside_assistances SET "paisMatricula" = $2 WHERE id = $1 AND "paisMatricula" IS NULL`,
          [jobId, pais]
        );
      }
    }

    const updated = await db.query(
      `SELECT * FROM roadside_assistances WHERE id = $1`,
      [jobId]
    );
    return res.json({ ok: true, assistance: updated.rows[0] });
  } catch (error) {
    console.error("POST /api/whatsapp-capture/sessions/:id/apply error:", error);
    return res.status(500).json({ error: "Error aplicando sugerencia" });
  }
});

/* =========================================================
   LUGARES CONOCIDOS (parkings, bases de cliente…)
========================================================= */

// Radio de llegada a un lugar: Configuración → Tiempos y radios (300 m si no se ha cambiado).
const KNOWN_PLACE_RADIUS_M = 300;
function radioLlegadaM(): number {
  return ajustesActuales().radioLlegadaM ?? KNOWN_PLACE_RADIUS_M;
}

function normalizeKnownPlace(row: any) {
  return {
    id: Number(row.id),
    nombre: row.nombre ?? "",
    tipo: row.tipo ?? "otro",
    direccion: row.direccion ?? null,
    lat: row.lat != null ? Number(row.lat) : null,
    lng: row.lng != null ? Number(row.lng) : null,
    clientId: row.clientId != null ? Number(row.clientId) : null,
    clientName: row.clientName ?? null,
    notas: row.notas ?? null,
    // La persona de contacto de la base: se propone al crear una OTF aquí.
    contactoNombre: row.contactoNombre ?? null,
    contactoTelefono: row.contactoTelefono ?? null,
    contactoCargo: row.contactoCargo ?? null,
    active: row.active !== false,
    createdAtMs: row.createdAtMs != null ? Number(row.createdAtMs) : null,
  };
}

// Devuelve el lugar conocido activo más cercano dentro del radio, o null
async function findNearbyKnownPlace(lat: number, lng: number, radiusM = radioLlegadaM()) {
  const r = await db.query(`SELECT * FROM roadside_known_places WHERE active = true`);
  let best: any = null;
  let bestDist = Infinity;
  for (const p of r.rows) {
    const d = haversineDistanceM(lat, lng, Number(p.lat), Number(p.lng));
    if (d <= radiusM && d < bestDist) { best = p; bestDist = d; }
  }
  return best ? { place: normalizeKnownPlace(best), distM: Math.round(bestDist) } : null;
}

// Crea un lugar conocido evitando duplicados por cercanía. Devuelve {place, reused}
async function createKnownPlaceDedup(data: {
  nombre: string; tipo?: string; direccion?: string | null;
  lat: number; lng: number; clientId?: number | null; clientName?: string | null;
  notas?: string | null; createdBy?: string | null;
}) {
  const nearby = await findNearbyKnownPlace(data.lat, data.lng);
  if (nearby) return { place: nearby.place, reused: true };
  const now = Date.now();
  const r = await db.query(
    `INSERT INTO roadside_known_places
      (nombre, tipo, direccion, lat, lng, "clientId", "clientName", notas, "createdBy", active, "createdAtMs", "updatedAtMs")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10,$10) RETURNING *`,
    [
      data.nombre || "Lugar sin nombre",
      data.tipo || "otro",
      data.direccion ?? null,
      data.lat, data.lng,
      data.clientId ?? null, data.clientName ?? null,
      data.notas ?? null, data.createdBy ?? null,
      now,
    ]
  );
  return { place: normalizeKnownPlace(r.rows[0]), reused: false };
}

// ── Admin CRUD ──
app.get("/api/roadside-known-places", requireAdminRole, async (req, res) => {
  try {
    const clientId = req.query.clientId ? Number(req.query.clientId) : null;
    const q = String(req.query.q ?? "").trim().toLowerCase();
    const params: any[] = [];
    const conds: string[] = ["active = true"];
    if (clientId) { params.push(clientId); conds.push(`"clientId" = $${params.length}`); }
    if (q) { params.push(`%${q}%`); conds.push(`(LOWER(nombre) LIKE $${params.length} OR LOWER(COALESCE(direccion,'')) LIKE $${params.length})`); }
    const r = await db.query(
      `SELECT * FROM roadside_known_places WHERE ${conds.join(" AND ")} ORDER BY nombre ASC LIMIT 200`,
      params
    );
    res.json(r.rows.map(normalizeKnownPlace));
  } catch (e) {
    console.error("GET known-places error:", e);
    res.status(500).json({ error: "Error obteniendo lugares" });
  }
});

app.get("/api/roadside-known-places/near", requireAdminRole, async (req, res) => {
  try {
    const lat = Number(req.query.lat), lng = Number(req.query.lng);
    const radius = req.query.radius ? Number(req.query.radius) : radioLlegadaM();
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(400).json({ error: "lat/lng requeridos" });
    res.json(await findNearbyKnownPlace(lat, lng, radius));
  } catch (e) {
    console.error("GET known-places/near error:", e);
    res.status(500).json({ error: "Error buscando lugar cercano" });
  }
});

app.post("/api/roadside-known-places", requireAdminRole, async (req, res) => {
  try {
    const b = req.body ?? {};
    const lat = Number(b.lat), lng = Number(b.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(400).json({ error: "lat/lng requeridos" });
    // Alta manual de oficina: SIN deduplicado (eso es para los altas
    // automáticos de los operarios). Si la oficina crea una base con su
    // nombre, se crea tal cual y se devuelve el lugar directamente.
    const now = Date.now();
    const r = await db.query(
      `INSERT INTO roadside_known_places
        (nombre, tipo, direccion, lat, lng, "clientId", "clientName", notas, "createdBy", active, "createdAtMs", "updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'oficina',true,$9,$9) RETURNING *`,
      [
        String(b.nombre ?? "").trim() || "Lugar sin nombre",
        b.tipo || "otro",
        b.direccion ?? null,
        lat, lng,
        b.clientId ?? null, b.clientName ?? null,
        b.notas ?? null,
        now,
      ]
    );
    res.json(normalizeKnownPlace(r.rows[0]));
  } catch (e) {
    console.error("POST known-places error:", e);
    res.status(500).json({ error: "Error creando lugar" });
  }
});

app.put("/api/roadside-known-places/:id", requireAdminRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const b = req.body ?? {};
    const r = await db.query(
      `UPDATE roadside_known_places SET
         nombre = COALESCE($2, nombre), tipo = COALESCE($3, tipo),
         direccion = COALESCE($4, direccion), lat = COALESCE($5, lat), lng = COALESCE($6, lng),
         "clientId" = COALESCE($7, "clientId"), "clientName" = COALESCE($8, "clientName"),
         notas = COALESCE($9, notas), "updatedAtMs" = $10
       WHERE id = $1 RETURNING *`,
      [id, b.nombre ?? null, b.tipo ?? null, b.direccion ?? null,
       b.lat != null ? Number(b.lat) : null, b.lng != null ? Number(b.lng) : null,
       b.clientId ?? null, b.clientName ?? null, b.notas ?? null, Date.now()]
    );
    if (!r.rows[0]) return res.status(404).json({ error: "Lugar no encontrado" });
    res.json(normalizeKnownPlace(r.rows[0]));
  } catch (e) {
    console.error("PUT known-places error:", e);
    res.status(500).json({ error: "Error actualizando lugar" });
  }
});

app.delete("/api/roadside-known-places/:id", requireAdminRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    await db.query(`UPDATE roadside_known_places SET active = false, "updatedAtMs" = $2 WHERE id = $1`, [id, Date.now()]);
    res.json({ ok: true });
  } catch (e) {
    console.error("DELETE known-places error:", e);
    res.status(500).json({ error: "Error eliminando lugar" });
  }
});

// ── Operario: capturar destino al llegar + crear lugar ──
// Captura el GPS de destino (si la asistencia no tenía) y comprueba si ya es un lugar conocido.
app.post("/api/roadside-operator/assistances/:id/capture-destination", requireRoadsideOperator, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const lat = Number(req.body?.lat), lng = Number(req.body?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(400).json({ error: "lat/lng requeridos" });

    if (req.body?.clientActionId && (await isDuplicateAction(req.body.clientActionId))) {
      return res.json({ alreadyKnown: false, deduped: true });
    }

    const cur = await db.query(`SELECT latitude, longitude, "clientName" FROM roadside_assistances WHERE id = $1`, [id]);
    if (!cur.rows[0]) return res.status(404).json({ error: "Asistencia no encontrada" });

    // Si no tenía coordenadas, guardamos el destino capturado
    if (cur.rows[0].latitude == null || cur.rows[0].longitude == null) {
      await db.query(
        `UPDATE roadside_assistances SET latitude = $2, longitude = $3, "updatedAtMs" = $4 WHERE id = $1`,
        [id, lat, lng, Date.now()]
      );
    }

    // ¿Ya es un lugar conocido?
    const nearby = await findNearbyKnownPlace(lat, lng);
    if (nearby) {
      await db.query(`UPDATE roadside_assistances SET "knownPlaceId" = $2 WHERE id = $1`, [id, nearby.place.id]);
      return res.json({ alreadyKnown: true, place: nearby.place });
    }
    return res.json({ alreadyKnown: false });
  } catch (e) {
    console.error("POST capture-destination error:", e);
    res.status(500).json({ error: "Error capturando destino" });
  }
});

// Crea un lugar conocido desde la APK (con dedup) y lo enlaza a la asistencia
app.post("/api/roadside-operator/known-places", requireRoadsideOperator, async (req, res) => {
  try {
    const operator = (req as any).roadsideOperator as { techName: string };
    const b = req.body ?? {};
    const lat = Number(b.lat), lng = Number(b.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(400).json({ error: "lat/lng requeridos" });

    let clientName: string | null = null;
    if (b.assistanceId) {
      const a = await db.query(`SELECT "customerName" FROM roadside_assistances WHERE id = $1`, [Number(b.assistanceId)]);
      clientName = a.rows[0]?.customerName ?? null;
    }

    const result = await createKnownPlaceDedup({
      nombre: String(b.nombre ?? "").trim() || (b.direccion ?? "Lugar nuevo"),
      tipo: b.tipo ?? "otro", direccion: b.direccion ?? null,
      lat, lng, clientName, createdBy: operator.techName,
    });

    if (b.assistanceId) {
      await db.query(`UPDATE roadside_assistances SET "knownPlaceId" = $2 WHERE id = $1`, [Number(b.assistanceId), result.place.id]);
    }
    res.json(result);
  } catch (e) {
    console.error("POST operator known-places error:", e);
    res.status(500).json({ error: "Error creando lugar" });
  }
});

/* =========================================================
   OTF — Órdenes de Trabajo de Flota
========================================================= */

function normalizeOtf(row: any) {
  return {
    id: Number(row.id),
    workshopId: row.workshopId ?? null,
    clientName: row.clientName ?? "",
    clientId: row.clientId != null ? Number(row.clientId) : null,
    knownPlaceId: row.knownPlaceId != null ? Number(row.knownPlaceId) : null,
    baseName: row.baseName ?? null,
    direccion: row.direccion ?? null,
    lat: row.lat != null ? Number(row.lat) : null,
    lng: row.lng != null ? Number(row.lng) : null,
    fechaProgramadaMs: row.fechaProgramadaMs != null ? Number(row.fechaProgramadaMs) : null,
    status: row.status ?? "planificada",
    assignedTechName: row.assignedTechName ?? null,
    assignedVehicleName: row.assignedVehicleName ?? null,
    webfleetVehicleId: row.webfleetVehicleId ?? null,
    notas: row.notas ?? null,
    arrivedAtBaseMs: row.arrivedAtBaseMs != null ? Number(row.arrivedAtBaseMs) : null,
    finishedAtMs: row.finishedAtMs != null ? Number(row.finishedAtMs) : null,
    departedAtMs: row.departedAtMs != null ? Number(row.departedAtMs) : null,
    enCaminoBaseAtMs: row.enCaminoBaseAtMs != null ? Number(row.enCaminoBaseAtMs) : null,
    arrivedAtWorkshopMs: row.arrivedAtWorkshopMs != null ? Number(row.arrivedAtWorkshopMs) : null,
    salidaArmada: row.salidaArmada === true,
    firmaUrl: row.firmaUrl ?? null,
    firmanteNombre: row.firmanteNombre ?? null,
    firmanteDni: row.firmanteDni ?? null,
    createdAtMs: Number(row.createdAtMs ?? Date.now()),
    // La asistencia por la que espera, y si de verdad sigue esperando (solo
    // viene calculado en las consultas que lo piden con OTF_EN_ESPERA_SQL).
    esperaAsistenciaId: row.esperaAsistenciaId != null ? Number(row.esperaAsistenciaId) : null,
    enEspera: row.enEspera === true,
    // null = el operario aún no la ha abierto en la tablet: se le avisa.
    vistaAtMs: row.vistaAtMs != null ? Number(row.vistaAtMs) : null,
    sinResponsable: row.sinResponsable === true,
    // Aviso al responsable de la base al llegar y correo del informe.
    telefonoAviso: row.telefonoAviso ?? null,
    emailInforme: row.emailInforme ?? null,
    contactoNombre: row.contactoNombre ?? null,
    contactoTelefono: row.contactoTelefono ?? null,
    contactoCargo: row.contactoCargo ?? null,
    avisoLlegadaAtMs: row.avisoLlegadaAtMs != null ? Number(row.avisoLlegadaAtMs) : null,
    avisoLlegadaResultado: row.avisoLlegadaResultado ?? null,
    informeEnviadoAtMs: row.informeEnviadoAtMs != null ? Number(row.informeEnviadoAtMs) : null,
    informeResultado: row.informeResultado ?? null,
    // Los correos del seguimiento (enlace al salir, recorrido al volver).
    seguimientoAvisoAtMs: row.seguimientoAvisoAtMs != null ? Number(row.seguimientoAvisoAtMs) : null,
    seguimientoAvisoResultado: row.seguimientoAvisoResultado ?? null,
    seguimientoInformeAtMs: row.seguimientoInformeAtMs != null ? Number(row.seguimientoInformeAtMs) : null,
    seguimientoInformeResultado: row.seguimientoInformeResultado ?? null,
    updatedAtMs: Number(row.updatedAtMs ?? Date.now()),
  };
}

/**
 * El «País de la matrícula» que llega del panel: la letra de la banda («F»,
 * «NL»…) o «X» para fuera de la UE. Vacío o raro es null: se deduce de la
 * forma. Solo decide cómo se dibuja la placa (src/modules/matriculaEs.ts).
 */
function paisMatriculaDe(v: unknown): string | null {
  const t = String(v ?? "").trim().toUpperCase();
  return /^[A-Z]{1,3}$/.test(t) ? t : null;
}

function normalizeOtfTrabajo(row: any) {
  return {
    id: Number(row.id),
    otfId: Number(row.otfId),
    plate: row.plate ?? null,
    paisMatricula: row.paisMatricula ?? null,
    plateRemolque: row.plateRemolque ?? null,
    tipoVehiculo: row.tipoVehiculo ?? null,
    trabajoPlantilla: row.trabajoPlantilla ?? null,
    detalleManual: row.detalleManual ?? null,
    trabajo: row.trabajo ?? null,
    status: row.status ?? "pendiente",
    origen: row.origen ?? "oficina",
    creadoPorTecnico: row.creadoPorTecnico ?? null,
    motivoAltaCampo: row.motivoAltaCampo ?? null,
    fechaAltaCampoMs: row.fechaAltaCampoMs != null ? Number(row.fechaAltaCampoMs) : null,
    observaciones: row.observaciones ?? null,
    requiereAprobacion: row.requiereAprobacion === true,
    // Tiempo del trabajo, por qué no se hizo y la matrícula leída de la foto.
    iniciadoAtMs: row.iniciadoAtMs != null ? Number(row.iniciadoAtMs) : null,
    finalizadoAtMs: row.finalizadoAtMs != null ? Number(row.finalizadoAtMs) : null,
    motivoNoRealizado: row.motivoNoRealizado ?? null,
    explicacionNoRealizado: row.explicacionNoRealizado ?? null,
    updatedAtMs: row.updatedAtMs != null ? Number(row.updatedAtMs) : null,
    matriculaLeida: row.matriculaLeida ?? null,
    matriculaNoCoincide: row.matriculaNoCoincide === true,
    // La que puso la oficina, si la foto la cambió (server/otf/matriculaFoto.ts).
    platePlanificada: row.platePlanificada ?? null,
    checklist: Array.isArray(row.checklist) ? row.checklist : null,
    // Cambio de neumáticos: el plano con las ruedas marcadas, el neumático y
    // si se registró en TyreControl. Los textos van hechos para la tablet.
    neumaticos: row.neumaticos ?? null,
    neumaticosTexto: row.neumaticos ? textoNeumaticos(row.neumaticos as NeumaticosTrabajo) || null : null,
    posicionesTexto: row.neumaticos ? resumenPosiciones(row.neumaticos as NeumaticosTrabajo) : null,
    tcMontaje: row.tcMontaje ?? null,
    createdAtMs: Number(row.createdAtMs ?? Date.now()),
  };
}

function combineTrabajo(plantilla?: string | null, manual?: string | null): string {
  return [plantilla, manual].map((x) => (x ?? "").trim()).filter(Boolean).join(" - ");
}

async function otfWithDetails(id: number) {
  const h = await db.query(`SELECT o.*, ${OTF_EN_ESPERA_SQL} AS "enEspera" FROM otf o WHERE o.id = $1`, [id]);
  if (!h.rows[0]) return null;
  const t = await db.query(`SELECT * FROM otf_trabajos WHERE "otfId" = $1 ORDER BY id ASC`, [id]);
  const f = await db.query(`SELECT * FROM otf_trabajo_files WHERE "otfId" = $1 ORDER BY id ASC`, [id]);
  const filesByTrabajo = new Map<number, any[]>();
  for (const file of f.rows) {
    const arr = filesByTrabajo.get(Number(file.trabajoId)) ?? [];
    arr.push({ id: Number(file.id), kind: file.kind, url: file.url, createdAtMs: Number(file.createdAtMs) || null });
    filesByTrabajo.set(Number(file.trabajoId), arr);
  }
  // Lista de comprobación de cada plantilla, y el material montado.
  const pl = await db.query(`SELECT nombre, checklist FROM otf_plantillas`);
  const checklistPorPlantilla = new Map<string, string[]>(
    pl.rows.map((p: any) => [String(p.nombre), limpiarChecklist(p.checklist)])
  );
  const mat = await db.query(`SELECT * FROM otf_trabajo_material WHERE "otfId" = $1 ORDER BY id ASC`, [id]);
  const materialPorTrabajo = new Map<number, any[]>();
  for (const m of mat.rows) {
    const arr = materialPorTrabajo.get(Number(m.trabajoId)) ?? [];
    arr.push({
      id: Number(m.id), tipo: m.tipo, descripcion: m.descripcion, marca: m.marca ?? null,
      estado: m.estado ?? null, cantidad: Number(m.cantidad), texto: textoMaterial({
        descripcion: m.descripcion, marca: m.marca, estado: m.estado, cantidad: Number(m.cantidad),
      }),
    });
    materialPorTrabajo.set(Number(m.trabajoId), arr);
  }
  const trabajos = t.rows.map((r: any) => ({
    ...normalizeOtfTrabajo(r),
    fotos: filesByTrabajo.get(Number(r.id)) ?? [],
    checklistPlantilla: r.trabajoPlantilla ? checklistPorPlantilla.get(String(r.trabajoPlantilla)) ?? [] : [],
    material: materialPorTrabajo.get(Number(r.id)) ?? [],
  }));
  const total = trabajos.length;
  const hechos = trabajos.filter((x: any) => x.status === "finalizado" || x.status === "no_realizado").length;
  return { ...normalizeOtf(h.rows[0]), trabajos, progreso: { hechos, total } };
}

// ── Oficina ──
app.get("/api/otf", requireAdminRole, async (req, res) => {
  try {
    const status = req.query.status ? String(req.query.status) : null;
    const params: any[] = [];
    const where = status ? `WHERE status = $1` : "";
    if (status) params.push(status);
    const r = await db.query(
      `SELECT o.*, ${OTF_EN_ESPERA_SQL} AS "enEspera" FROM otf o ${where.replace("status", "o.status")}
        ORDER BY o."createdAtMs" DESC LIMIT 200`,
      params
    );
    // progreso por OTF en una sola consulta
    const ids = r.rows.map((x: any) => Number(x.id));
    const prog = new Map<number, { hechos: number; total: number }>();
    if (ids.length) {
      const p = await db.query(
        `SELECT "otfId",
                COUNT(*) AS total,
                COUNT(*) FILTER (WHERE status IN ('finalizado','no_realizado')) AS hechos
         FROM otf_trabajos WHERE "otfId" = ANY($1) GROUP BY "otfId"`,
        [ids]
      );
      for (const row of p.rows) prog.set(Number(row.otfId), { hechos: Number(row.hechos), total: Number(row.total) });
    }
    res.json(r.rows.map((x: any) => ({ ...normalizeOtf(x), progreso: prog.get(Number(x.id)) ?? { hechos: 0, total: 0 } })));
  } catch (e) {
    console.error("GET /api/otf error:", e);
    res.status(500).json({ error: "Error obteniendo OTF" });
  }
});

/*
 * Las OTF en curso para Pantalla técnicos. La lista completa es de
 * administrador; esto es lo mínimo para que la TV sepa quién está de servicio
 * en la base de un cliente, y lo puede leer cualquier rol del panel.
 */
app.get("/api/otf-en-curso", exigirCredencial(requirePanelRole), async (_req, res) => {
  try {
    const r = await db.query(
      `SELECT o.id, o."workshopId", o."clientName", o."baseName", o.direccion, o.status,
              o."assignedTechName", o."assignedVehicleName", o."fechaProgramadaMs", o."arrivedAtBaseMs",
              o."createdAtMs", o."departedAtMs", o."finishedAtMs", o."enCaminoBaseAtMs", o."arrivedAtWorkshopMs",
              ${OTF_EN_ESPERA_SQL} AS "enEspera"
         FROM otf o
        WHERE o."assignedTechName" IS NOT NULL
          AND (o.status IN ('planificada', 'en_curso')
            -- Finalizada sigue en la TV hasta que la furgoneta entra en el taller.
            OR (o.status = 'finalizada' AND o."arrivedAtWorkshopMs" IS NULL
                AND COALESCE(o."finishedAtMs", o."updatedAtMs") > $1))
        ORDER BY o."createdAtMs" DESC LIMIT 100`,
      [Date.now() - 12 * 60 * 60 * 1000]
    );
    const ids = r.rows.map((x: any) => Number(x.id));
    const prog = new Map<number, { hechos: number; total: number }>();
    const primer = new Map<number, number>();
    if (ids.length) {
      const p = await db.query(
        `SELECT "otfId", COUNT(*) AS total,
                COUNT(*) FILTER (WHERE status IN ('finalizado','no_realizado')) AS hechos,
                MIN("updatedAtMs") FILTER (WHERE status <> 'pendiente') AS "primerTrabajoMs"
           FROM otf_trabajos WHERE "otfId" = ANY($1) GROUP BY "otfId"`,
        [ids]
      );
      for (const row of p.rows) {
        prog.set(Number(row.otfId), { hechos: Number(row.hechos), total: Number(row.total) });
        if (row.primerTrabajoMs != null) primer.set(Number(row.otfId), Number(row.primerTrabajoMs));
      }
    }
    res.json(
      r.rows.map((x: any) => ({
        id: Number(x.id),
        workshopId: x.workshopId ?? null,
        clientName: x.clientName ?? "",
        baseName: x.baseName ?? null,
        direccion: x.direccion ?? null,
        status: x.status ?? "planificada",
        assignedTechName: x.assignedTechName ?? null,
        assignedVehicleName: x.assignedVehicleName ?? null,
        fechaProgramadaMs: x.fechaProgramadaMs != null ? Number(x.fechaProgramadaMs) : null,
        arrivedAtBaseMs: x.arrivedAtBaseMs != null ? Number(x.arrivedAtBaseMs) : null,
        createdAtMs: x.createdAtMs != null ? Number(x.createdAtMs) : null,
        departedAtMs: x.departedAtMs != null ? Number(x.departedAtMs) : null,
        primerTrabajoMs: primer.get(Number(x.id)) ?? null,
        finishedAtMs: x.finishedAtMs != null ? Number(x.finishedAtMs) : null,
        enCaminoBaseAtMs: x.enCaminoBaseAtMs != null ? Number(x.enCaminoBaseAtMs) : null,
        arrivedAtWorkshopMs: x.arrivedAtWorkshopMs != null ? Number(x.arrivedAtWorkshopMs) : null,
        enEspera: x.enEspera === true,
        progreso: prog.get(Number(x.id)) ?? { hechos: 0, total: 0 },
      }))
    );
  } catch (e) {
    console.error("GET /api/otf-en-curso error:", e);
    res.json([]);
  }
});

/*
 * Seguimiento de una OTF para la tarjeta de Pantalla técnicos: lo mismo que
 * /api/roadside-tracking para una asistencia (posición de la furgoneta, ETA,
 * taller), pero sin token: lo lee cualquier rol del panel.
 */
/*
 * El seguimiento de una OTF: posición de la furgoneta, ETA (a la base o, de
 * vuelta, al taller), taller y matrícula de la furgoneta. Lo usan la tarjeta
 * de Pantalla técnicos, el panel de OTF y el enlace público del cliente.
 */
async function seguimientoDeOtf(row: any) {
  const otf = normalizeOtf(row);
  const id = otf.id;
  const t = await db.query(
    `SELECT MIN("updatedAtMs") AS "primerTrabajoMs" FROM otf_trabajos WHERE "otfId" = $1 AND status <> 'pendiente'`,
    [id]
  );
  const primerTrabajoMs = t.rows[0]?.primerTrabajoMs != null ? Number(t.rows[0].primerTrabajoMs) : null;

  let workshop: { lat: number; lng: number } | null = null;
  try {
    const wcfg = await getWorkshopConfig(otf.workshopId);
    const wlat = parseFloat(wcfg.taller_lat);
    const wlng = parseFloat(wcfg.taller_lng);
    if (Number.isFinite(wlat) && Number.isFinite(wlng)) workshop = { lat: wlat, lng: wlng };
  } catch { /* sin config */ }

  let vehiclePosition: { lat: number; lng: number; speedKmh: number | null; moving: boolean | null } | null = null;
  let eta: { minutos: number; km: string } | null = null;
  let ruta: Punto[] = [];
  let recorrido: Punto[] = [];
  const sigue = otfSigueEnCurso(otf);
  if (sigue && otf.webfleetVehicleId) {
    try {
      const pos = await getWebfleetVehiclePosition(otf.webfleetVehicleId);
      vehiclePosition = { lat: pos.lat, lng: pos.lng, speedKmh: pos.speedKmh, moving: pos.moving };
      // Ida: hacia la base hasta que llega; vuelta: hacia el taller.
      const destino =
        otf.status === "finalizada"
          ? otf.enCaminoBaseAtMs != null ? workshop : null
          : otf.arrivedAtBaseMs == null && otf.lat != null && otf.lng != null
            ? { lat: otf.lat, lng: otf.lng }
            : null;
      if (destino) {
        try {
          const e = await calcularETA({ lat: pos.lat, lng: pos.lng }, destino);
          eta = { minutos: e.minutos, km: e.kilometros };
          ruta = e.ruta;
        } catch { /* sin ETA */ }
      }
    } catch { /* sin posición */ }
  }

  let vanPlate: string | null = null;
  try {
    const vp = otf.webfleetVehicleId
      ? await db.query(`SELECT plate FROM roadside_vehicles WHERE "webfleetVehicleId" = $1 LIMIT 1`, [otf.webfleetVehicleId])
      : otf.assignedVehicleName
        ? await db.query(`SELECT plate FROM roadside_vehicles WHERE name = $1 LIMIT 1`, [otf.assignedVehicleName])
        : null;
    vanPlate = vp?.rows[0]?.plate ?? null;
  } catch { /* sin furgoneta */ }

  // Lo recorrido desde la salida del taller (Webfleet o, si no, la tablet).
  if (sigue && otf.departedAtMs) {
    recorrido = await recorridoHecho(`o:${id}`, otf.webfleetVehicleId, otf.departedAtMs, async () =>
      otf.assignedTechName ? await rastroTablet(otf.assignedTechName, otf.departedAtMs!, Date.now()) : []
    ).catch(() => []);
  }

  return {
    otf: { ...otf, primerTrabajoMs },
    vehiclePosition,
    eta,
    ruta,
    recorrido,
    workshop,
    vanPlate,
    actualizadoMs: Date.now(),
    expired: !sigue,
  };
}

app.get("/api/otf/:id/seguimiento", exigirCredencial(requirePanelRole), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "OTF no válida" });
    const r = await db.query(`SELECT * FROM otf WHERE id = $1`, [id]);
    if (!r.rows[0]) return res.status(404).json({ error: "OTF no encontrada" });
    res.json(await seguimientoDeOtf(r.rows[0]));
  } catch (e) {
    console.error("GET /api/otf/:id/seguimiento error:", e);
    res.status(500).json({ error: "Error obteniendo seguimiento" });
  }
});

/* ── Seguimiento de la OTF: enlace del cliente, movimientos, PDF y correos ── */

/** El token del enlace público de la OTF; se crea la primera vez. */
async function tokenSeguimientoOtf(id: number): Promise<string | null> {
  const nuevo = crypto.randomBytes(16).toString("hex");
  const r = await db.query(
    `UPDATE otf SET "trackingToken" = COALESCE("trackingToken", $2) WHERE id = $1 RETURNING "trackingToken"`,
    [id, nuevo]
  );
  return r.rows[0]?.trackingToken ?? null;
}

function urlSeguimientoOtf(token: string): string {
  return `${getPublicAppBaseUrl({} as express.Request)}/seguimiento-otf/${token}`;
}

/** Los trabajos con su hora, para los hitos y las fases. */
async function trabajosParaSeguimiento(otfId: number) {
  const r = await db.query(
    `SELECT plate, status, "iniciadoAtMs", "finalizadoAtMs" FROM otf_trabajos WHERE "otfId" = $1 ORDER BY id`,
    [otfId]
  );
  return r.rows.map((t: any) => ({
    plate: t.plate ?? null,
    status: String(t.status ?? ""),
    iniciadoAtMs: t.iniciadoAtMs != null ? Number(t.iniciadoAtMs) : null,
    finalizadoAtMs: t.finalizadoAtMs != null ? Number(t.finalizadoAtMs) : null,
  }));
}

// El enlace para el cliente (se crea si no lo había).
app.post("/api/otf/:id/enlace-seguimiento", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "OTF no válida" });
    const token = await tokenSeguimientoOtf(id);
    if (!token) return res.status(404).json({ error: "OTF no encontrada" });
    res.json({ url: urlSeguimientoOtf(token) });
  } catch (e) {
    console.error("POST enlace-seguimiento OTF error:", e);
    res.status(500).json({ error: "No se pudo crear el enlace" });
  }
});

/*
 * El seguimiento público de la OTF, para el responsable de la base: sin
 * sesión, con el token. Solo lo que le sirve (dónde está la furgoneta, cuándo
 * llega, cómo van los trabajos y a quién llamar); nada de notas internas.
 */
app.get("/api/otf-tracking/:token", async (req, res) => {
  try {
    const token = String(req.params.token || "").trim();
    if (!/^[a-f0-9]{16,64}$/.test(token)) return res.status(404).json({ error: "Seguimiento no encontrado" });
    const r = await db.query(`SELECT * FROM otf WHERE "trackingToken" = $1 LIMIT 1`, [token]);
    if (!r.rows[0]) return res.status(404).json({ error: "Seguimiento no encontrado" });
    const s = await seguimientoDeOtf(r.rows[0]);
    const o = s.otf as any;
    const prog = await db.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status IN ('finalizado','no_realizado'))::int AS hechos
         FROM otf_trabajos WHERE "otfId" = $1`,
      [o.id]
    );
    let techPhone: string | null = null;
    if (o.assignedTechName) techPhone = await telefonoDeTecnicoParaCliente(o.assignedTechName).catch(() => null);
    res.json({
      otf: {
        id: o.id, status: o.status, clientName: o.clientName ?? null, baseName: o.baseName ?? null,
        direccion: o.direccion ?? null, lat: o.lat ?? null, lng: o.lng ?? null,
        assignedTechName: o.assignedTechName ?? null,
        fechaProgramadaMs: o.fechaProgramadaMs ?? null, createdAtMs: o.createdAtMs ?? null,
        departedAtMs: o.departedAtMs ?? null, arrivedAtBaseMs: o.arrivedAtBaseMs ?? null,
        primerTrabajoMs: o.primerTrabajoMs ?? null, finishedAtMs: o.finishedAtMs ?? null,
        enCaminoBaseAtMs: o.enCaminoBaseAtMs ?? null, arrivedAtWorkshopMs: o.arrivedAtWorkshopMs ?? null,
      },
      progreso: { hechos: prog.rows[0]?.hechos ?? 0, total: prog.rows[0]?.total ?? 0 },
      vehiclePosition: s.vehiclePosition ? { lat: s.vehiclePosition.lat, lng: s.vehiclePosition.lng } : null,
      eta: s.eta,
      ruta: s.ruta,
      recorrido: s.recorrido,
      workshop: s.workshop,
      vanPlate: s.vanPlate,
      techPhone,
      actualizadoMs: s.actualizadoMs,
      enCurso: !s.expired,
      caducado: enlaceCaducado(o),
    });
  } catch (e) {
    console.error("GET /api/otf-tracking error:", e);
    res.status(500).json({ error: "Error obteniendo el seguimiento" });
  }
});

// Movimientos y paradas de la furgoneta durante la OTF (mapa + línea de tiempo).
app.get("/api/otf/:id/movimientos", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const r = await db.query(`SELECT * FROM otf WHERE id = $1`, [id]);
    if (!r.rows[0]) return res.status(404).json({ error: "OTF no encontrada" });
    const o = normalizeOtf(r.rows[0]);
    const trabajos = await trabajosParaSeguimiento(id);
    const hitos = hitosDeOtf(o, trabajos);
    if (!o.webfleetVehicleId) return res.json({ disponible: false, motivo: "La OTF no tiene furgoneta Webfleet asignada", hitos });
    const v = ventanaDeOtf(o);
    if (!v) return res.json({ disponible: false, motivo: "La furgoneta aún no ha salido del taller", hitos });
    const [trips, track] = await Promise.all([
      getWebfleetTrips(o.webfleetVehicleId, v.desdeMs, v.hastaMs),
      getWebfleetTracks(o.webfleetVehicleId, v.desdeMs, v.hastaMs).catch(() => [] as { lat: number; lng: number }[]),
    ]);
    const tramos = lineaDeTiempo(trips, hitos);
    const paso = Math.max(1, Math.ceil(track.length / 1500));
    res.json({
      disponible: true,
      vehiculo: o.assignedVehicleName || o.webfleetVehicleId,
      desdeMs: v.desdeMs,
      hastaMs: v.hastaMs,
      resumen: resumenMovimientos(tramos),
      tramos,
      hitos,
      track: track.filter((_, i) => i % paso === 0 || i === track.length - 1).map((p) => [p.lat, p.lng]),
    });
  } catch (error: any) {
    console.error("GET movimientos OTF error:", error);
    res.status(502).json({ error: error?.message || "No se pudieron leer los movimientos de Webfleet" });
  }
});

/** El PDF del recorrido de la OTF (null si no hay furgoneta o aún no ha salido). */
async function buildOtfTrackingPdfBuffer(id: number): Promise<Buffer | null> {
  const r = await db.query(`SELECT * FROM otf WHERE id = $1`, [id]);
  if (!r.rows[0]) return null;
  const o = normalizeOtf(r.rows[0]);
  const v = ventanaDeOtf(o);
  if (!o.webfleetVehicleId || !v) return null;
  const trabajos = await trabajosParaSeguimiento(id);
  return buildVehicleTrackingPdfBuffer(o.webfleetVehicleId, v.desdeMs, v.hastaMs, {
    plate: o.assignedVehicleName || o.webfleetVehicleId,
    titleExtra: `OTF #${o.id}${o.clientName ? ` · ${o.clientName}` : ""}`,
    fases: fasesParaInforme(o, trabajos),
  });
}

app.get("/api/otf/:id/tracking-report.pdf", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const pdf = await buildOtfTrackingPdfBuffer(id);
    if (!pdf) return res.status(400).json({ error: "Sin recorrido: la OTF no tiene furgoneta Webfleet o aún no ha salido" });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="seguimiento_otf_${id}.pdf"`);
    res.send(pdf);
  } catch (error: any) {
    console.error("GET tracking-report.pdf (OTF) error:", error);
    if (!res.headersSent) res.status(500).json({ error: error?.message || "Error generando informe" });
  }
});

/*
 * Los dos correos del seguimiento, al correo de informes de la OTF:
 *  · «salida»: la furgoneta sale del taller → el enlace para seguirla;
 *  · «final»: vuelve al taller → el PDF del recorrido.
 * Cada uno una sola vez, y queda escrito el resultado para la oficina.
 */
async function enviarSeguimientoOtf(id: number, momento: "salida" | "final"): Promise<void> {
  const col = momento === "salida" ? "seguimientoAviso" : "seguimientoInforme";
  const guardar = (resultado: string) =>
    db.query(`UPDATE otf SET "${col}Resultado" = $2 WHERE id = $1`, [id, resultado]).catch(() => {});
  try {
    const marcado = await db.query(
      `UPDATE otf SET "${col}AtMs" = $2 WHERE id = $1 AND "${col}AtMs" IS NULL
        RETURNING "clientName", "baseName", direccion, "assignedTechName", "emailInforme", "webfleetVehicleId", status`,
      [id, Date.now()]
    );
    const o = marcado.rows[0];
    if (!o) return; // ya enviado
    if (o.status === "cancelada") return void (await guardar("OTF anulada"));
    const email = emailValido(o.emailInforme);
    if (!email) return void (await guardar("sin correo para el informe"));
    const transport = getMailTransport();
    if (!transport) return void (await guardar("SMTP no configurado"));
    const token = await tokenSeguimientoOtf(id);
    const enlace = token ? urlSeguimientoOtf(token) : null;
    if (momento === "salida") {
      if (!enlace) return void (await guardar("sin enlace"));
      await transport.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: email,
        subject: `Nuestro técnico va de camino · OTF #${id} · Mobilink`,
        text: textoCorreoSalida({ cliente: o.clientName, base: o.baseName || o.direccion, tecnico: o.assignedTechName, enlace }),
      });
    } else {
      const pdf = await buildOtfTrackingPdfBuffer(id);
      if (!pdf) return void (await guardar("sin recorrido de Webfleet"));
      await transport.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: email,
        subject: `Recorrido de la orden de trabajo de flota #${id} · Mobilink`,
        text:
          `Hola, adjuntamos el recorrido de la furgoneta${o.clientName ? ` en la visita a ${o.clientName}` : ""}: ` +
          `trayectos, paradas y tiempos, de la salida del taller a la vuelta.` +
          (enlace ? `\n\nTambién puede verlo en el mapa: ${enlace}` : ""),
        attachments: [{ filename: `seguimiento_otf_${id}.pdf`, content: pdf, contentType: "application/pdf" }],
      });
    }
    await guardar(`enviado a ${email}`);
  } catch (err: any) {
    console.error(`Seguimiento OTF #${id} (${momento}) por correo:`, err);
    await guardar(`error: ${String(err?.message ?? err).slice(0, 200)}`);
  }
}

app.get("/api/otf/:id", requireAdminRole, async (req, res) => {
  try {
    const data = await otfWithDetails(Number(req.params.id));
    if (!data) return res.status(404).json({ error: "OTF no encontrada" });
    res.json(data);
  } catch (e) {
    console.error("GET /api/otf/:id error:", e);
    res.status(500).json({ error: "Error obteniendo OTF" });
  }
});

/**
 * Regla de asignación de OTF: un operario que ya está trabajando no puede
 * recibir otra OTF, salvo que sea para AMPLIAR el trabajo en la MISMA base
 * donde está ahora (mismo lugar conocido). Ocupado = tiene una OTF
 * planificada/en curso o una asistencia de carretera activa.
 */
async function checkTechDisponibleParaOtf(
  techName: string | null | undefined,
  knownPlaceId: number | null,
  excludeOtfId?: number
): Promise<{ ok: boolean; error?: string; esperaAsistenciaId?: number | null }> {
  const name = String(techName ?? "").trim();
  if (!name) return { ok: true, esperaAsistenciaId: null };

  /*
   * ¿Está en una asistencia de carretera? Antes eso RECHAZABA la OTF —«no se
   * le puede asignar otra OTF hasta que termine»— y había que acordarse de
   * volver a crearla más tarde. Ahora se crea igual y queda PENDIENTE detrás
   * de esa asistencia: entra sola cuando el operario la cierra.
   *
   * La regla de abajo (una OTF abierta en otra base) sí sigue rechazando: dos
   * OTF a la vez en sitios distintos no es «la siguiente», es un error.
   */
  const tech = await db.query(
    `SELECT "currentRoadsideAssistanceId" FROM techs WHERE name = $1`,
    [name]
  );
  const esperaAsistenciaId =
    tech.rows.length && tech.rows[0].currentRoadsideAssistanceId != null
      ? Number(tech.rows[0].currentRoadsideAssistanceId)
      : null;

  // ¿Tiene ya una OTF abierta?
  const abierta = await db.query(
    `SELECT id, "baseName", "knownPlaceId" FROM otf
     WHERE "assignedTechName" = $1 AND status IN ('planificada','en_curso')
       AND ($2::int IS NULL OR id <> $2)
     ORDER BY "createdAtMs" DESC LIMIT 1`,
    [name, excludeOtfId ?? null]
  );
  if (!abierta.rows.length) return { ok: true, esperaAsistenciaId };

  const actual = abierta.rows[0];
  const mismaBase =
    knownPlaceId != null &&
    actual.knownPlaceId != null &&
    Number(actual.knownPlaceId) === Number(knownPlaceId);
  if (mismaBase) return { ok: true, esperaAsistenciaId }; // ampliación del trabajo en su base actual

  return {
    ok: false,
    error: `${name} ya tiene la OTF #${actual.id}${actual.baseName ? ` en ${actual.baseName}` : ""}. Solo se le puede asignar otra OTF en esa misma base (ampliación) o cuando termine.`,
  };
}

// ── Plantillas de trabajos OTF (catálogo) ──
app.get("/api/otf-plantillas", requireSupervisorRole, async (req, res) => {
  try {
    const incluirInactivas = String(req.query.all || "") === "true";
    const r = await db.query(
      `SELECT id, nombre, descripcion, activo, checklist FROM otf_plantillas
       ${incluirInactivas ? "" : "WHERE activo = true"}
       ORDER BY nombre ASC`
    );
    res.json(r.rows.map((p: any) => ({
      id: Number(p.id),
      nombre: p.nombre,
      descripcion: p.descripcion ?? null,
      activo: p.activo === true,
      // Los puntos a comprobar en un trabajo de esta plantilla.
      checklist: limpiarChecklist(p.checklist),
    })));
  } catch (e) {
    console.error("GET /api/otf-plantillas error:", e);
    res.status(500).json({ error: "Error obteniendo plantillas" });
  }
});

app.post("/api/otf-plantillas", requireSupervisorRole, async (req, res) => {
  try {
    const nombre = String(req.body?.nombre ?? "").trim();
    if (!nombre) return res.status(400).json({ error: "El nombre es obligatorio" });
    const now = Date.now();
    const r = await db.query(
      `INSERT INTO otf_plantillas (nombre, descripcion, activo, "createdAtMs", "updatedAtMs")
       VALUES ($1, $2, true, $3, $3)
       ON CONFLICT (nombre) DO UPDATE SET activo = true, "updatedAtMs" = $3
       RETURNING id, nombre, descripcion, activo`,
      [nombre, req.body?.descripcion ? String(req.body.descripcion).trim() : null, now]
    );
    res.json(r.rows[0]);
  } catch (e) {
    console.error("POST /api/otf-plantillas error:", e);
    res.status(500).json({ error: "Error creando plantilla" });
  }
});

app.patch("/api/otf-plantillas/:id", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no valido" });
    const b = req.body ?? {};
    const r = await db.query(
      `UPDATE otf_plantillas SET
         nombre = COALESCE($2, nombre),
         descripcion = COALESCE($3, descripcion),
         activo = COALESCE($4, activo),
         checklist = COALESCE($6::jsonb, checklist),
         "updatedAtMs" = $5
       WHERE id = $1 RETURNING id, nombre, descripcion, activo, checklist`,
      [id, typeof b.nombre === "string" ? b.nombre.trim() : null,
       typeof b.descripcion === "string" ? b.descripcion.trim() : null,
       typeof b.activo === "boolean" ? b.activo : null, Date.now(),
       b.checklist !== undefined ? JSON.stringify(limpiarChecklist(b.checklist)) : null]
    );
    if (!r.rows.length) return res.status(404).json({ error: "Plantilla no encontrada" });
    res.json(r.rows[0]);
  } catch (e) {
    console.error("PATCH /api/otf-plantillas/:id error:", e);
    res.status(500).json({ error: "Error actualizando plantilla" });
  }
});

/**
 * TyreControl por matrícula: resumen para la tarjeta de la OTF.
 *
 * Antes traía hasta 2.000 vehículos de `tc_vehiculos` y comparaba la matrícula
 * en JavaScript. Con una flota mayor **dejaba de encontrar vehículos sin dar
 * ningún error**. Ahora la resolución la hace `server/tyrecontrol/`, que filtra
 * en el servidor.
 *
 * El contrato antiguo (`found`, `vehiculo`, `ultimaRevision`) se mantiene tal
 * cual para no tocar la pantalla; se AÑADEN `estado`, `candidatos` (para la
 * matrícula ambigua, que antes se resolvía cogiendo la primera sin decirlo) y
 * `configuracion`.
 */
app.get("/api/otf-tyrecontrol-info", requireSupervisorRole, async (req, res) => {
  try {
    const plate = String(req.query.plate ?? "").trim();
    if (!plate) return res.status(400).json({ error: "plate requerida" });
    // Nunca una matrícula suelta: la consulta cuelga de una OTF, de la que sale
    // el cliente (ver server/tyrecontrol/contextoVehiculo.ts).
    const otf = await clienteDeOtf(Number(req.query.otfId));
    const alcance = alcanceDePanel(await getAssistPanelUser(req).catch(() => null));
    if (!otf.existe || alcance.tipo === "ninguno") {
      return res.status(422).json({ error: "Indica la OTF (otfId) de la que es la matrícula" });
    }

    const r = await resolverEnContexto({ plate, clienteId: otf.clienteId, alcance });
    if (r.estado === "NOT_FOUND") return res.json({ found: false, estado: "NOT_FOUND" });
    if (r.estado === "SIN_MAPEO" || r.estado === "MAPPING_ERROR") {
      return res.json({ found: false, estado: r.estado, motivo: r.motivo });
    }
    if (r.estado === "AMBIGUOUS") {
      // Antes se cogía el primero en silencio. Ahora se dice, porque pueden ser
      // vehículos de empresas distintas con la misma matrícula.
      return res.json({ found: false, estado: "AMBIGUOUS", candidatos: r.candidatos });
    }

    const estado = await estadoVehiculoTc(r.vehiculo);
    if (!estado) return res.json({ found: false, estado: "NOT_FOUND" });

    res.json({
      found: true,
      estado: "FOUND",
      vehiculo: {
        id: estado.vehiculo.tcVehicleId,
        matricula: estado.vehiculo.matricula,
        marca: estado.vehiculo.marca,
        modelo: estado.vehiculo.modelo,
        kmActual: estado.vehiculo.kmActual,
        activo: estado.vehiculo.activo,
        // Añadidos: no estaban antes y la tarjeta los puede ignorar.
        tipoVehiculo: estado.vehiculo.tipoVehiculo,
        empresaId: estado.vehiculo.empresaId,
        empresaNombre: estado.vehiculo.empresaNombre,
      },
      ultimaRevision: estado.resumen.ultimaRevisionFecha
        ? {
            fecha: estado.resumen.ultimaRevisionFecha,
            km: estado.vehiculo.kmActual,
            posiciones: estado.resumen.posiciones,
            alertas: estado.resumen.alertas,
            minProfundidadMm: estado.resumen.profundidadMinimaMm,
          }
        : null,
      configuracion: { ejes: estado.ejes, posiciones: estado.posiciones },
    });
  } catch (e) {
    console.error("GET /api/otf-tyrecontrol-info error:", (e as any)?.message);
    res.status(502).json({ error: "Error consultando TyreControl" });
  }
});

app.post("/api/otf", requireSupervisorRole, async (req, res) => {
  try {
    const b = req.body ?? {};
    const now = Date.now();

    const disp = await checkTechDisponibleParaOtf(
      b.assignedTechName,
      b.knownPlaceId != null ? Number(b.knownPlaceId) : null
    );
    if (!disp.ok) return res.status(409).json({ error: disp.error, code: "TECH_OCUPADO" });
    const r = await db.query(
      `INSERT INTO otf ("workshopId","clientName","clientId","knownPlaceId","baseName",direccion,lat,lng,
        "fechaProgramadaMs",status,"assignedTechName","assignedVehicleName","webfleetVehicleId",notas,"createdAtMs","updatedAtMs",
        "esperaAsistenciaId")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'planificada',$10,$11,$12,$13,$14,$14,$15) RETURNING *`,
      [
        b.workshopId ?? null, String(b.clientName ?? "").trim(), b.clientId ?? null, b.knownPlaceId ?? null,
        b.baseName ?? null, b.direccion ?? null,
        b.lat != null ? Number(b.lat) : null, b.lng != null ? Number(b.lng) : null,
        b.fechaProgramadaMs ?? null, b.assignedTechName ?? null, b.assignedVehicleName ?? null,
        b.webfleetVehicleId ?? null, b.notas ?? null, now, disp.esperaAsistenciaId ?? null,
      ]
    );
    // Teléfono de aviso, correo del informe y persona de contacto (columnas añadidas después).
    {
      const extra: Record<string, unknown> = {};
      for (const c of ["telefonoAviso", "emailInforme", "contactoNombre", "contactoTelefono", "contactoCargo"]) {
        if (b[c] !== undefined) extra[c] = b[c];
      }
      const u = sqlActualizarOtf(Number(r.rows[0].id), extra, now);
      if (u) await db.query(u.sql, u.params);
      if (b.guardarContactoEnBase === true) {
        const c = sqlContactoDeBase(b.knownPlaceId, extra, now);
        if (c) await db.query(c.sql, c.params);
      }
    }
    res.json({ ...normalizeOtf((await db.query(`SELECT * FROM otf WHERE id = $1`, [r.rows[0].id])).rows[0]), enEspera: disp.esperaAsistenciaId != null });
  } catch (e) {
    console.error("POST /api/otf error:", e);
    res.status(500).json({ error: "Error creando OTF" });
  }
});

// Cancelar una OTF (endpoint dedicado: el PUT genérico reescribe todos los
// campos y solo queremos tocar el estado).
app.post("/api/otf/:id/cancelar", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID no valido" });
    const r = await db.query(
      `UPDATE otf SET status = 'cancelada', "updatedAtMs" = $2
       WHERE id = $1 AND status <> 'finalizada' RETURNING id`,
      [id, Date.now()]
    );
    if (!r.rows.length) {
      return res.status(409).json({ error: "La OTF no existe o ya está finalizada (no se puede cancelar)" });
    }
    res.json(await otfWithDetails(id));
  } catch (e) {
    console.error("POST /api/otf/:id/cancelar error:", e);
    res.status(500).json({ error: "Error cancelando OTF" });
  }
});

app.put("/api/otf/:id", requireSupervisorRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const b = req.body ?? {};
    const actual = await db.query(`SELECT "knownPlaceId", "assignedTechName" FROM otf WHERE id = $1`, [id]);
    if (actual.rows.length === 0) return res.status(404).json({ error: "OTF no encontrada" });

    // Solo si cambia el operario: comprobar que puede y recalcular detrás de
    // qué asistencia espera. Sin operario, no espera a nadie.
    if (Object.prototype.hasOwnProperty.call(b, "assignedTechName")) {
      if (b.assignedTechName) {
        const base = Object.prototype.hasOwnProperty.call(b, "knownPlaceId")
          ? b.knownPlaceId
          : actual.rows[0].knownPlaceId;
        const disp = await checkTechDisponibleParaOtf(
          b.assignedTechName,
          base != null ? Number(base) : null,
          id
        );
        if (!disp.ok) return res.status(409).json({ error: disp.error, code: "TECH_OCUPADO" });
        await db.query(`UPDATE otf SET "esperaAsistenciaId" = $2 WHERE id = $1`, [
          id,
          disp.esperaAsistenciaId ?? null,
        ]);
      } else {
        await db.query(`UPDATE otf SET "esperaAsistenciaId" = NULL WHERE id = $1`, [id]);
      }
    }

    // Solo los campos que llegan: ver otf/actualizar.ts.
    const update = sqlActualizarOtf(id, b, Date.now());
    if (update) await db.query(update.sql, update.params);
    // El contacto, también en la base (la que llega, o la que ya tenía la OTF).
    if (b.guardarContactoEnBase === true) {
      const base = Object.prototype.hasOwnProperty.call(b, "knownPlaceId") ? b.knownPlaceId : actual.rows[0].knownPlaceId;
      const c = sqlContactoDeBase(base, b, Date.now());
      if (c) await db.query(c.sql, c.params);
    }
    // Otro operario: para él es una OTF nueva, y su tablet tiene que avisarle.
    if (
      Object.prototype.hasOwnProperty.call(b, "assignedTechName") &&
      (b.assignedTechName || null) !== (actual.rows[0].assignedTechName ?? null)
    ) {
      await db.query(`UPDATE otf SET "vistaAtMs" = NULL WHERE id = $1`, [id]);
    }
    res.json(await otfWithDetails(id));
  } catch (e) {
    console.error("PUT /api/otf/:id error:", e);
    res.status(500).json({ error: "Error actualizando OTF" });
  }
});

// ── Cambio de neumáticos con TyreControl (server/otf/neumaticosTcServicio.ts) ──

// ¿Está la matrícula en TyreControl para el cliente de la OTF? Con su plano.
app.get("/api/otf/:id/tc-vehiculo", requireSupervisorRole, async (req, res) => {
  try {
    const alcance = alcanceDePanel(await getAssistPanelUser(req).catch(() => null));
    if (alcance.tipo === "ninguno") return res.status(404).json({ error: "OTF no encontrada" });
    res.json(await vehiculoParaOtf(Number(req.params.id), req.query.plate, alcance));
  } catch (e: any) {
    console.error("GET /api/otf/:id/tc-vehiculo error:", e?.message);
    res.status(502).json({ error: "No se ha podido consultar TyreControl" });
  }
});

// El plano de un tipo de vehículo de TyreControl (para uno que aún no está dado de alta).
app.get("/api/otf/tc/tipos/:tipoId/plano", requireSupervisorRole, async (req, res) => {
  try {
    res.json(await planoTc(String(req.params.tipoId)));
  } catch (e: any) {
    res.status(502).json({ error: e?.message ?? "No se ha podido leer el plano" });
  }
});

// Catálogo de neumáticos de TyreControl de una medida.
app.get("/api/otf/tc/catalogo", requireSupervisorRole, async (req, res) => {
  try {
    res.json(await catalogoTc(req.query.medida, req.query.q));
  } catch (e: any) {
    res.status(502).json({ error: e?.message ?? "No se ha podido leer el catálogo" });
  }
});

// Reintentar el registro del montaje en TyreControl.
app.post("/api/otf/trabajos/:tid/tc-montaje", requireSupervisorRole, async (req, res) => {
  const r = await montarTrabajoEnTc(Number(req.params.tid));
  if (!r) return res.status(409).json({ error: "El trabajo no está finalizado, no es de neumáticos o ya se está registrando" });
  res.json(r);
});

app.post("/api/otf/:id/trabajos", requireSupervisorRole, async (req, res) => {
  try {
    const otfId = Number(req.params.id);
    const b = req.body ?? {};
    // Cambio de neumáticos: ruedas del plano y neumático del catálogo de TC.
    let neumaticos: NeumaticosTrabajo | null = null;
    if (b.neumaticos) {
      try {
        neumaticos = limpiarNeumaticos(b.neumaticos);
      } catch (e) {
        if (e instanceof ErrorNeumaticos) return res.status(400).json({ error: e.message });
        throw e;
      }
    }
    const detalle = (String(b.detalleManual ?? "").trim() || (neumaticos ? detalleNeumaticos(neumaticos) : "")) || null;
    const trabajo = combineTrabajo(b.trabajoPlantilla, detalle);
    const now = Date.now();
    const r = await db.query(
      `INSERT INTO otf_trabajos ("otfId",plate,"plateRemolque","tipoVehiculo","trabajoPlantilla","detalleManual",trabajo,
        status,origen,observaciones,neumaticos,"createdAtMs","updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8,'pendiente'),'oficina',$9,$10::jsonb,$11,$11) RETURNING *`,
      [otfId, (b.plate ?? "").toUpperCase().trim() || null, (b.plateRemolque ?? "").toUpperCase().trim() || null,
       b.tipoVehiculo ?? neumaticos?.tipoNombre ?? null, b.trabajoPlantilla ?? null, detalle, trabajo,
       b.status ?? null, b.observaciones ?? null, neumaticos ? JSON.stringify(neumaticos) : null, now]
    );
    if (paisMatriculaDe(b.paisMatricula)) {
      r.rows[0].paisMatricula = paisMatriculaDe(b.paisMatricula);
      await db.query(`UPDATE otf_trabajos SET "paisMatricula" = $2 WHERE id = $1`, [r.rows[0].id, r.rows[0].paisMatricula]);
    }
    // El neumático también es material del trabajo: sale en el informe y en el presupuesto.
    // Solo las ruedas que se cambian: un pinchazo o un rayado no gastan neumático.
    if (neumaticos && codigosCambio(neumaticos).length > 0) {
      await db.query(
        `INSERT INTO otf_trabajo_material ("trabajoId","otfId",tipo,descripcion,marca,estado,cantidad,"creadoPor","createdAtMs")
         VALUES ($1,$2,'neumatico',$3,$4,$5,$6,'oficina',$7)`,
        [r.rows[0].id, otfId, neumaticos.medida, [neumaticos.marca, neumaticos.modelo].filter(Boolean).join(" ") || null,
         neumaticos.condicion, codigosCambio(neumaticos).length, now],
      );
    }
    res.json(normalizeOtfTrabajo(r.rows[0]));
  } catch (e) {
    console.error("POST /api/otf/:id/trabajos error:", e);
    res.status(500).json({ error: "Error añadiendo trabajo" });
  }
});

app.put("/api/otf/trabajos/:tid", requireSupervisorRole, async (req, res) => {
  try {
    const tid = Number(req.params.tid);
    const b = req.body ?? {};
    /*
     * Solo cambia lo que llega. Antes la plantilla y el detalle se pisaban
     * siempre: cambiar el estado desde el desplegable (que solo manda
     * «status») los dejaba en nulo.
     */
    const tocaTexto = b.trabajoPlantilla !== undefined || b.detalleManual !== undefined || b.neumaticos !== undefined;
    // Cambio de neumáticos: undefined no toca, null lo quita, un objeto lo sustituye.
    let neumaticos: NeumaticosTrabajo | null = null;
    if (b.neumaticos) {
      try {
        neumaticos = limpiarNeumaticos(b.neumaticos);
      } catch (e) {
        if (e instanceof ErrorNeumaticos) return res.status(400).json({ error: e.message });
        throw e;
      }
    }
    const previo = (await db.query(`SELECT * FROM otf_trabajos WHERE id = $1`, [tid])).rows[0];
    if (!previo) return res.status(404).json({ error: "Trabajo no encontrado" });
    // Un trabajo ya registrado en TyreControl no cambia de ruedas: allí ya están montadas.
    if (b.neumaticos !== undefined && previo.tcMontaje?.estado === "hecho") {
      return res.status(409).json({ error: "El montaje ya está registrado en TyreControl: no se pueden cambiar las ruedas" });
    }
    if (b.paisMatricula !== undefined) {
      await db.query(`UPDATE otf_trabajos SET "paisMatricula" = $2 WHERE id = $1`, [tid, paisMatriculaDe(b.paisMatricula)]);
    }
    const plantilla = b.trabajoPlantilla !== undefined ? (String(b.trabajoPlantilla ?? "").trim() || null) : previo.trabajoPlantilla;
    const detalle = tocaTexto
      ? (String(b.detalleManual ?? "").trim() || (neumaticos ? detalleNeumaticos(neumaticos) : "")) || null
      : previo.detalleManual;
    const trabajo = tocaTexto ? combineTrabajo(plantilla, detalle) : previo.trabajo;
    const ahora = Date.now();
    const r = await db.query(
      `UPDATE otf_trabajos SET
         plate = COALESCE($2,plate), "plateRemolque" = COALESCE($3,"plateRemolque"), "tipoVehiculo" = COALESCE($4,"tipoVehiculo"),
         "trabajoPlantilla" = $5, "detalleManual" = $6, trabajo = $7,
         status = COALESCE($8,status),
         observaciones = CASE WHEN $9::boolean THEN $10::text ELSE observaciones END,
         neumaticos = CASE WHEN $11::boolean THEN $12::jsonb ELSE neumaticos END,
         "updatedAtMs" = $13
       WHERE id = $1 RETURNING *`,
      [tid, b.plate != null ? String(b.plate).toUpperCase().trim() : null, b.plateRemolque ?? null,
       b.tipoVehiculo ?? null, plantilla, detalle, trabajo, b.status ?? null,
       b.observaciones !== undefined, String(b.observaciones ?? "").trim() || null,
       b.neumaticos !== undefined, neumaticos ? JSON.stringify(neumaticos) : null, ahora]
    );
    // El neumático que puso la oficina como material sigue al trabajo.
    if (b.neumaticos !== undefined) {
      await db.query(`DELETE FROM otf_trabajo_material WHERE "trabajoId" = $1 AND "creadoPor" = 'oficina' AND tipo = 'neumatico'`, [tid]);
      if (neumaticos && codigosCambio(neumaticos).length > 0) {
        await db.query(
          `INSERT INTO otf_trabajo_material ("trabajoId","otfId",tipo,descripcion,marca,estado,cantidad,"creadoPor","createdAtMs")
           VALUES ($1,$2,'neumatico',$3,$4,$5,$6,'oficina',$7)`,
          [tid, previo.otfId, neumaticos.medida, [neumaticos.marca, neumaticos.modelo].filter(Boolean).join(" ") || null,
           neumaticos.condicion, codigosCambio(neumaticos).length, ahora],
        );
      }
    }
    res.json(normalizeOtfTrabajo(r.rows[0]));
  } catch (e) {
    console.error("PUT /api/otf/trabajos/:tid error:", e);
    res.status(500).json({ error: "Error actualizando trabajo" });
  }
});

app.delete("/api/otf/trabajos/:tid", requireSupervisorRole, async (req, res) => {
  try {
    await db.query(`DELETE FROM otf_trabajos WHERE id = $1`, [Number(req.params.tid)]);
    res.json({ ok: true });
  } catch (e) {
    console.error("DELETE /api/otf/trabajos/:tid error:", e);
    res.status(500).json({ error: "Error eliminando trabajo" });
  }
});

// ── Operario (APK) ──
app.get("/api/roadside-operator/otf", requireRoadsideOperator, async (req, res) => {
  try {
    const operator = (req as any).roadsideOperator as { techName: string };
    const r = await db.query(
      `SELECT o.*, ${OTF_EN_ESPERA_SQL} AS "enEspera" FROM otf o
        WHERE o."assignedTechName" = $1 AND o.status NOT IN ('finalizada','cancelada')
        ORDER BY o."createdAtMs" DESC LIMIT 100`,
      [operator.techName]
    );
    const ids = r.rows.map((x: any) => Number(x.id));
    const prog = new Map<number, { hechos: number; total: number }>();
    if (ids.length) {
      const p = await db.query(
        `SELECT "otfId", COUNT(*) AS total,
                COUNT(*) FILTER (WHERE status IN ('finalizado','no_realizado')) AS hechos
         FROM otf_trabajos WHERE "otfId" = ANY($1) GROUP BY "otfId"`, [ids]);
      for (const row of p.rows) prog.set(Number(row.otfId), { hechos: Number(row.hechos), total: Number(row.total) });
    }
    res.json(r.rows.map((x: any) => ({ ...normalizeOtf(x), progreso: prog.get(Number(x.id)) ?? { hechos: 0, total: 0 } })));
  } catch (e) {
    console.error("GET operator otf error:", e);
    res.status(500).json({ error: "Error obteniendo OTF" });
  }
});

app.get("/api/roadside-operator/otf/:id", requireRoadsideOperator, async (req, res) => {
  try {
    const data = await otfWithDetails(Number(req.params.id));
    if (!data) return res.status(404).json({ error: "OTF no encontrada" });
    res.json(data);
  } catch (e) {
    console.error("GET operator otf/:id error:", e);
    res.status(500).json({ error: "Error obteniendo OTF" });
  }
});

// Material montado en un trabajo (neumáticos, válvulas…): otf/mejoras.ts.
app.post("/api/roadside-operator/otf/trabajos/:tid/material", requireRoadsideOperator, async (req, res) => {
  try {
    const operator = (req as any).roadsideOperator as { techName: string };
    const tid = Number(req.params.tid);
    if (req.body?.clientActionId && (await isDuplicateAction(req.body.clientActionId))) {
      return res.json({ ok: true, deduped: true });
    }
    const m = limpiarMaterial(req.body ?? {});
    const tr = await db.query(`SELECT "otfId" FROM otf_trabajos WHERE id = $1`, [tid]);
    if (!tr.rows[0]) return res.status(404).json({ error: "Trabajo no encontrado" });
    const r = await db.query(
      `INSERT INTO otf_trabajo_material ("trabajoId","otfId",tipo,descripcion,marca,estado,cantidad,"creadoPor","createdAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [tid, tr.rows[0].otfId, m.tipo, m.descripcion, m.marca, m.estado, m.cantidad, operator.techName, Date.now()]
    );
    res.json({ ok: true, id: Number(r.rows[0].id), ...m, texto: textoMaterial(m) });
  } catch (e: any) {
    if (e instanceof ErrorMaterial) return res.status(400).json({ error: e.message });
    console.error("POST otf material error:", e);
    res.status(500).json({ error: "Error guardando el material" });
  }
});

app.delete("/api/roadside-operator/otf/material/:id", requireRoadsideOperator, async (req, res) => {
  try {
    await db.query(`DELETE FROM otf_trabajo_material WHERE id = $1`, [Number(req.params.id)]);
    res.json({ ok: true });
  } catch (e) {
    console.error("DELETE otf material error:", e);
    res.status(500).json({ error: "Error borrando el material" });
  }
});

/*
 * Al llegar a la base, WhatsApp al responsable: «el técnico de Mobilink está
 * en la puerta». Una sola vez por OTF. Es un mensaje que inicia Mobilink, así
 * que WhatsApp exige una plantilla aprobada: TWILIO_TEMPLATE_OTF_LLEGADA, con
 * {{1}} cliente, {{2}} técnico y {{3}} base. Sin plantilla o sin teléfono no
 * se envía, y queda dicho por qué.
 */
async function avisarLlegadaBase(otfId: number): Promise<void> {
  try {
    const r = await db.query(
      `UPDATE otf SET "avisoLlegadaAtMs" = $2
        WHERE id = $1 AND "avisoLlegadaAtMs" IS NULL
        RETURNING "clientName", "assignedTechName", "baseName", direccion, "telefonoAviso"`,
      [otfId, Date.now()]
    );
    const o = r.rows[0];
    if (!o) return; // ya se avisó
    const resultado = await (async () => {
      const tel = telefonoValido(o.telefonoAviso);
      if (!tel) return "sin teléfono de aviso";
      const plantilla = String(process.env.TWILIO_TEMPLATE_OTF_LLEGADA || "").trim();
      if (!plantilla) return "falta la plantilla de WhatsApp";
      if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) return "Twilio no configurado";
      try {
        await twilioClient.messages.create({
          from: getWhatsAppFromNumber(),
          to: `whatsapp:${normalizeSpanishPhone(tel)}`,
          contentSid: plantilla,
          contentVariables: JSON.stringify({
            "1": o.clientName || "cliente",
            "2": o.assignedTechName || "nuestro técnico",
            "3": o.baseName || o.direccion || "la base",
          }),
        });
        return "enviado";
      } catch (err: any) {
        return `error: ${String(err?.message ?? err).slice(0, 200)}`;
      }
    })();
    await db.query(`UPDATE otf SET "avisoLlegadaResultado" = $2 WHERE id = $1`, [otfId, resultado]);
  } catch (err) {
    console.error(`Aviso de llegada OTF #${otfId}:`, err);
  }
}

// El operario ha abierto la OTF en la tablet: deja de avisarse como nueva.
app.post("/api/roadside-operator/otf/:id/vista", requireRoadsideOperator, async (req, res) => {
  try {
    const operator = (req as any).roadsideOperator as { techName: string };
    await db.query(
      `UPDATE otf SET "vistaAtMs" = COALESCE("vistaAtMs", $3) WHERE id = $1 AND "assignedTechName" = $2`,
      [Number(req.params.id), operator.techName, Date.now()]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error("POST otf vista error:", e);
    res.status(500).json({ error: "Error marcando la OTF como vista" });
  }
});

// Check-in manual a la base (si el GPS automático falla)
app.post("/api/roadside-operator/otf/:id/checkin", requireRoadsideOperator, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const now = Date.now();
    /*
     * Mientras espera, no arranca. Lo decide el servidor y no la APK, para que
     * valga para los móviles que ya están instalados sin publicar otra.
     */
    const espera = await db.query(
      `SELECT o."esperaAsistenciaId" AS tras FROM otf o WHERE o.id = $1 AND ${OTF_EN_ESPERA_SQL}`,
      [id]
    );
    if (espera.rows[0]) {
      return res.status(409).json({
        error: `Esta OTF está pendiente: empieza cuando cierres la asistencia #${espera.rows[0].tras}.`,
        code: "OTF_EN_ESPERA",
      });
    }
    await db.query(
      `UPDATE otf SET status = CASE WHEN status = 'planificada' THEN 'en_curso' ELSE status END,
         "arrivedAtBaseMs" = COALESCE("arrivedAtBaseMs", $2), "updatedAtMs" = $2
       WHERE id = $1`,
      [id, now]
    );
    await avisarLlegadaBase(id);
    res.json(await otfWithDetails(id));
  } catch (e) {
    console.error("POST otf checkin error:", e);
    res.status(500).json({ error: "Error en check-in" });
  }
});

// Trabajo añadido EN CAMPO por el técnico (directo, sin aprobación)
app.post("/api/roadside-operator/otf/:id/trabajos", requireRoadsideOperator, async (req, res) => {
  try {
    const operator = (req as any).roadsideOperator as { techName: string };
    const otfId = Number(req.params.id);
    const b = req.body ?? {};
    if (!b.plate || !b.tipoVehiculo || (!b.trabajoPlantilla && !b.detalleManual) || !b.motivoAltaCampo) {
      return res.status(400).json({ error: "Matrícula, tipo, trabajo y motivo son obligatorios" });
    }
    const trabajo = combineTrabajo(b.trabajoPlantilla, b.detalleManual);
    if (req.body?.clientActionId && (await isDuplicateAction(req.body.clientActionId))) {
      // Reintento del mismo alta: se devuelve el trabajo que creó el intento
      // anterior. Se busca por los datos del alta y no "el último de la OTF":
      // otro técnico puede haber añadido uno en medio, y las fotos acabarían
      // colgando del trabajo equivocado.
      const dup = await db.query(
        `SELECT * FROM otf_trabajos
          WHERE "otfId" = $1 AND plate = $2 AND trabajo = $3
            AND origen = 'tecnico_campo' AND "creadoPorTecnico" = $4
          ORDER BY id DESC LIMIT 1`,
        [otfId, String(b.plate).toUpperCase().trim(), trabajo, operator.techName]
      );
      // Si no aparece, el intento anterior se quedó sin crear nada pese a haber
      // registrado la acción: se sigue adelante y se crea ahora.
      if (dup.rows[0]) return res.json(normalizeOtfTrabajo(dup.rows[0]));
    }
    const now = Date.now();
    const r = await db.query(
      `INSERT INTO otf_trabajos ("otfId",plate,"plateRemolque","tipoVehiculo","trabajoPlantilla","detalleManual",trabajo,
        status,origen,"creadoPorTecnico","motivoAltaCampo","fechaAltaCampoMs","createdAtMs","updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8,'pendiente'),'tecnico_campo',$9,$10,$11,$11,$11) RETURNING *`,
      [otfId, String(b.plate).toUpperCase().trim(), (b.plateRemolque ?? "").toUpperCase().trim() || null,
       b.tipoVehiculo, b.trabajoPlantilla ?? null, b.detalleManual ?? null, trabajo,
       b.status ?? null, operator.techName, b.motivoAltaCampo, now]
    );
    res.json(normalizeOtfTrabajo(r.rows[0]));
  } catch (e) {
    console.error("POST operator otf trabajos error:", e);
    res.status(500).json({ error: "Error añadiendo trabajo en campo" });
  }
});

app.put("/api/roadside-operator/otf/trabajos/:tid/status", requireRoadsideOperator, async (req, res) => {
  try {
    const tid = Number(req.params.tid);
    const status = String(req.body?.status ?? "");
    const allowed = new Set(["pendiente", "en_proceso", "finalizado", "no_realizado"]);
    if (!allowed.has(status)) return res.status(400).json({ error: "Estado no válido" });
    if (req.body?.clientActionId && (await isDuplicateAction(req.body.clientActionId))) {
      const cur = await db.query(`SELECT * FROM otf_trabajos WHERE id = $1`, [tid]);
      return res.json(cur.rows[0] ? normalizeOtfTrabajo(cur.rows[0]) : { ok: true });
    }
    // Con su tiempo y, si no se hizo, el motivo: otf/actualizar.ts.
    const cambio = sqlEstadoTrabajo(tid, status, req.body?.motivo, Date.now(), req.body?.explicacion);
    let r = await db.query(cambio.sql, cambio.params);
    // Al finalizar, lo marcado de la lista de comprobación de su plantilla.
    if (r.rows[0] && status === "finalizado" && req.body?.checklist !== undefined) {
      const pl = await db.query(`SELECT checklist FROM otf_plantillas WHERE nombre = $1`, [r.rows[0].trabajoPlantilla]);
      const puntos = limpiarChecklist(pl.rows[0]?.checklist);
      if (puntos.length > 0) {
        r = await db.query(`UPDATE otf_trabajos SET checklist = $2::jsonb WHERE id = $1 RETURNING *`, [
          tid, JSON.stringify(resultadoChecklist(puntos, req.body.checklist)),
        ]);
      }
    }
    if (!r.rows[0]) return res.status(404).json({ error: "Trabajo no encontrado" });
    res.json(normalizeOtfTrabajo(r.rows[0]));
    // Cambio de neumáticos terminado: se registra en TyreControl, después de
    // contestar a la tablet (no espera a TC) y sin poder romper nada.
    if (status === "finalizado" && r.rows[0].neumaticos) {
      setImmediate(() => { void montarTrabajoEnTc(tid); });
    }
  } catch (e) {
    console.error("PUT operator otf trabajo status error:", e);
    res.status(500).json({ error: "Error actualizando estado" });
  }
});

// Subir foto de un trabajo de OTF (operario)
app.post(
  "/api/roadside-operator/otf/trabajos/:tid/files",
  requireRoadsideOperator,
  upload.single("file"),
  async (req, res) => {
    try {
      const tid = Number(req.params.tid);
      const kind = String(req.body?.kind || "foto").trim();
      if (!req.file) return res.status(400).json({ error: "No se recibió archivo" });
      if (req.body?.clientActionId && (await isDuplicateAction(req.body.clientActionId))) {
        return res.json({ ok: true, deduped: true });
      }
      const tr = await db.query(`SELECT "otfId" FROM otf_trabajos WHERE id = $1`, [tid]);
      if (!tr.rows[0]) return res.status(404).json({ error: "Trabajo no encontrado" });
      const otfId = Number(tr.rows[0].otfId);

      const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as Record<string, string>)[req.file.mimetype] ?? "jpg";
      const storagePath = `otf/${otfId}/${tid}/${kind}_${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from(SUPABASE_ROADSIDE_BUCKET)
        .upload(storagePath, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
      if (upErr) throw new Error(upErr.message);
      const { data: pub } = supabase.storage.from(SUPABASE_ROADSIDE_BUCKET).getPublicUrl(storagePath);
      const r = await db.query(
        `INSERT INTO otf_trabajo_files ("trabajoId","otfId",kind,url,"createdAtMs") VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [tid, otfId, kind, pub.publicUrl, Date.now()]
      );

      /*
       * La foto de la matrícula se lee y se compara con la del trabajo: en una
       * base con cuarenta remolques iguales, cambiar ruedas al equivocado es
       * fácil. Si no se lee, no se dice nada (no bloquea: la luz, el barro…).
       */
      let matricula: { leida: string | null; esperada: string | null; coincide: boolean | null; sustituida?: boolean } | null = null;
      if (kind === "matricula") {
        try {
          const t = (await db.query(
            `SELECT "otfId", plate, "plateRemolque", "platePlanificada", "tipoVehiculo", neumaticos, "tcMontaje"
               FROM otf_trabajos WHERE id = $1`, [tid]
          )).rows[0];
          const esRemolque = /remolque/i.test(String(t?.tipoVehiculo ?? ""));
          const lectura = await detectarMatriculaYPais(pub.publicUrl, { preferColor: esRemolque ? "red" : "white" });
          const leida = normalizePlateText(lectura.matricula) || null;
          // El país, si la matrícula leída es la del trabajo y no tenía ya uno.
          const pais = paisParaGuardar(lectura.pais, leida, t?.plate, normalizePlateText);
          if (pais) {
            await db.query(
              `UPDATE otf_trabajos SET "paisMatricula" = $2 WHERE id = $1 AND "paisMatricula" IS NULL`, [tid, pais]
            );
          }
          const esperadas = [t?.plate, t?.plateRemolque].map(normalizePlateText).filter(Boolean);
          const coincide = leida && esperadas.length ? esperadas.includes(leida) : null;
          matricula = { leida, esperada: esperadas[0] ?? null, coincide };
          // La matrícula de la foto manda: sustituye a la del trabajo.
          const cambio = t ? sustitucionPorFoto(leida, t, normalizePlateText) : null;
          if (cambio) {
            await db.query(
              `UPDATE otf_trabajos
                  SET plate = $2, "platePlanificada" = $3, "paisMatricula" = $4,
                      "matriculaLeida" = $2, "matriculaNoCoincide" = false, "updatedAtMs" = $5
                WHERE id = $1`,
              [tid, cambio.plate, cambio.platePlanificada, paisLeidoValido(lectura.pais), Date.now()]
            );
            matricula.sustituida = true;
            /*
             * Cambio de neumáticos: el vehículo de TyreControl era el de la
             * matrícula planificada. Si aún no se ha registrado el montaje, se
             * busca el de la foto; si no está, se dará de alta con ella.
             */
            const n = t.neumaticos;
            const montado = t.tcMontaje && ["hecho", "en_curso"].includes(String(t.tcMontaje.estado));
            if (n && !montado) {
              const v = await vehiculoParaOtf(Number(t.otfId), cambio.plate).catch(() => null);
              const nuevo = {
                ...n,
                tcVehiculoId: v?.estado === "FOUND" ? v.vehiculo?.id ?? null : null,
                tcEmpresaId: v?.tcEmpresaId ?? n.tcEmpresaId ?? null,
              };
              await db.query(`UPDATE otf_trabajos SET neumaticos = $2::jsonb WHERE id = $1`, [tid, JSON.stringify(nuevo)]);
            }
          } else if (leida) {
            await db.query(
              `UPDATE otf_trabajos SET "matriculaLeida" = $2, "matriculaNoCoincide" = false WHERE id = $1`,
              [tid, leida]
            );
          }
        } catch (err: any) {
          console.warn(`OTF trabajo #${tid}: no se pudo leer la matrícula: ${err?.message ?? err}`);
        }
      }
      res.json({ ok: true, file: { id: Number(r.rows[0].id), kind, url: pub.publicUrl }, matricula });
    } catch (e: any) {
      console.error("POST otf trabajo files error:", e);
      res.status(500).json({ error: e?.message || "Error subiendo foto" });
    }
  }
);

/*
 * Manda el PDF de la OTF al correo de informes de la OTF. Deja escrito el
 * resultado («enviado a …», «sin correo», el error) para que la oficina lo vea.
 */
async function enviarInformeOtf(id: number): Promise<void> {
  const guardar = (resultado: string, enviado: boolean) =>
    db.query(
      `UPDATE otf SET "informeResultado" = $2, "informeEnviadoAtMs" = CASE WHEN $3 THEN $4::bigint ELSE "informeEnviadoAtMs" END
        WHERE id = $1`,
      [id, resultado, enviado, Date.now()]
    );
  try {
    const o = (await db.query(`SELECT "clientName", "emailInforme" FROM otf WHERE id = $1`, [id])).rows[0];
    const email = emailValido(o?.emailInforme);
    if (!email) return void (await guardar("sin correo para el informe", false));
    const transport = getMailTransport();
    if (!transport) return void (await guardar("SMTP no configurado", false));
    const pdf = await buildOtfReportPdfBuffer(id);
    if (!pdf) return;
    const token = await tokenSeguimientoOtf(id).catch(() => null);
    await transport.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: email,
      subject: `Informe de la orden de trabajo de flota #${id} · Mobilink`,
      text:
        `Hola, adjuntamos el informe de los trabajos realizados${o?.clientName ? ` para ${o.clientName}` : ""}.` +
        (token ? `\n\nPuede seguir la vuelta de la furgoneta al taller en: ${urlSeguimientoOtf(token)}` : ""),
      attachments: [{ filename: `otf_${id}.pdf`, content: pdf, contentType: "application/pdf" }],
    });
    await guardar(`enviado a ${email}`, true);
  } catch (err: any) {
    console.error(`Informe OTF #${id} por correo:`, err);
    await guardar(`error: ${String(err?.message ?? err).slice(0, 200)}`, false).catch(() => {});
  }
}

// Finalizar OTF con firma única del responsable (operario)
app.post(
  "/api/roadside-operator/otf/:id/finalizar",
  requireRoadsideOperator,
  upload.single("firma"),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      // Sin nadie de la base para firmar: se cierra igual y queda dicho.
      const sinResponsable = String(req.body?.sinResponsable ?? "") === "true";
      const firmanteNombre = sinResponsable ? null : String(req.body?.firmanteNombre || "").trim() || null;
      const firmanteDni = sinResponsable ? null : String(req.body?.firmanteDni || "").trim() || null;
      let firmaUrl: string | null = null;
      if (!sinResponsable && !req.file) {
        return res.status(400).json({ error: "Falta la firma (o marca «Sin responsable en la base»)" });
      }

      if (req.file) {
        const storagePath = `otf/${id}/firma_${Date.now()}.png`;
        const { error: upErr } = await supabase.storage
          .from(SUPABASE_ROADSIDE_BUCKET)
          .upload(storagePath, req.file.buffer, { contentType: req.file.mimetype || "image/png", upsert: false });
        if (!upErr) {
          firmaUrl = supabase.storage.from(SUPABASE_ROADSIDE_BUCKET).getPublicUrl(storagePath).data.publicUrl ?? null;
        }
      }

      const now = Date.now();
      await db.query(
        `UPDATE otf SET status = 'finalizada', "finishedAtMs" = $2,
           "firmaUrl" = COALESCE($3, "firmaUrl"),
           "firmanteNombre" = COALESCE($4, "firmanteNombre"),
           "firmanteDni" = COALESCE($5, "firmanteDni"),
           "sinResponsable" = $6,
           "updatedAtMs" = $2
         WHERE id = $1`,
        [id, now, firmaUrl, firmanteNombre, firmanteDni, sinResponsable]
      );
      // El informe al cliente, si se pidió y hay correo: después de contestar
      // a la tablet, que no espere a que se genere y envíe el PDF.
      const enviarInforme = String(req.body?.enviarInforme ?? "") === "true";
      res.json(await otfWithDetails(id));
      if (enviarInforme) void enviarInformeOtf(id);
    } catch (e: any) {
      console.error("POST otf finalizar error:", e);
      res.status(500).json({ error: e?.message || "Error finalizando OTF" });
    }
  }
);

// Informe PDF de la OTF
/*
 * El PDF de la OTF. Lo usa la ruta del informe y el envío por correo al
 * cliente al cerrar la visita. null si la OTF no existe.
 */
async function buildOtfReportPdfBuffer(id: number): Promise<Buffer | null> {
    const data = await otfWithDetails(id);
    if (!data) return null;

    const doc = new PDFDocument({ margin: 40, size: "A4" });
    const chunks: Buffer[] = [];
    doc.on("data", (c) => chunks.push(c));
    const finished = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

    attachBrandedHeader(
      doc,
      `Orden de Trabajo de Flota #${data.id}`,
      formatDateEs(data.createdAtMs)
    );

    const row = (l: string, v: string) => {
      doc.fontSize(10).font("Helvetica-Bold").text(l, { continued: true, width: 170 });
      doc.font("Helvetica").text(v);
    };
    doc.fontSize(13).font("Helvetica-Bold").text("Datos");
    doc.moveDown(0.3);
    row("Cliente:", data.clientName || "-");
    row("Base:", data.baseName || data.direccion || "-");
    row("Operario:", data.assignedTechName || "-");
    row("Furgoneta:", data.assignedVehicleName || "-");
    row("Estado:", ({ planificada: "Planificada", pendiente: "Pendiente", en_curso: "En curso", finalizada: "Finalizada", cancelada: "Cancelada" } as Record<string, string>)[data.status] ?? data.status);
    row("Progreso:", `${data.progreso.hechos} / ${data.progreso.total}`);

    doc.moveDown(1);
    doc.fontSize(13).font("Helvetica-Bold").text("Trabajos");
    doc.moveDown(0.3);
    const planificados = data.trabajos.filter((t: any) => t.origen !== "tecnico_campo");
    const enCampo = data.trabajos.filter((t: any) => t.origen === "tecnico_campo");

    // Cada trabajo: matrícula y estado en una línea, el trabajo, una banda con
    // hora de inicio, hora de fin y tiempo, y si no se hizo, el motivo y la
    // explicación del técnico en un recuadro rojo con sus fotos.
    const L = 50;
    const W = 495;
    const ESTADO_PDF: Record<string, [string, string]> = {
      finalizado: ["REALIZADO", "#067647"],
      no_realizado: ["NO REALIZADO", "#B42318"],
      en_proceso: ["EN CURSO", "#B54708"],
      pendiente: ["PENDIENTE", "#475467"],
    };
    const fotosPdf = async (fotos: any[], x0 = L) => {
      if (fotos.length === 0) return;
      if (doc.y > 640) doc.addPage();
      const y0 = doc.y + 4;
      let x = x0;
      for (const f of fotos.slice(0, 4)) {
        try {
          const buf = await fetchImageForPdf(f.url);
          doc.image(buf, x, y0, { fit: [110, 80] });
          const label = ETIQUETA_FOTO[String(f.kind)] ?? "";
          if (label) {
            doc.fontSize(7).font("Helvetica").fillColor("#555555")
              .text(label, x, y0 + 83, { width: 110, align: "center" });
            doc.fillColor("#000000");
          }
          x += 120;
        } catch { /* foto no accesible: se omite */ }
      }
      doc.x = L;
      doc.y = y0 + 96;
    };
    const printT = async (t: any) => {
      if (doc.y > 680) doc.addPage();
      const [estado, color] = ESTADO_PDF[t.status] ?? [String(t.status ?? "").toUpperCase(), "#475467"];
      const yT = doc.y;
      doc.fontSize(11).font("Helvetica-Bold").fillColor("#111111")
        .text(`${t.plate || "—"}${t.tipoVehiculo ? ` · ${t.tipoVehiculo}` : ""}`, L, yT, { width: W - 130 });
      const yFinTitulo = doc.y;
      doc.fontSize(9).font("Helvetica-Bold").fillColor(color).text(estado, L + W - 130, yT + 1, { width: 130, align: "right" });
      doc.fillColor("#000000");
      doc.x = L;
      doc.y = Math.max(yFinTitulo, yT + 14);
      doc.fontSize(9).font("Helvetica").text(t.trabajo || "", L, doc.y, { width: W });
      if (t.observaciones) doc.fontSize(8).fillColor("#555555").text(`Observaciones: ${t.observaciones}`, { width: W }).fillColor("#000000");
      if (t.motivoAltaCampo) doc.fontSize(8).font("Helvetica-Oblique").text(`Motivo alta en campo: ${t.motivoAltaCampo}`, { width: W });

      // Inicio · Fin · Tiempo (sin fecha: ya está en la cabecera).
      const tiempos = tiemposTrabajo(t);
      if (t.status === "finalizado" && (tiempos.inicioMs || tiempos.finMs)) {
        const yB = doc.y + 4;
        doc.save().rect(L, yB, W, 20).fill("#F2F4F7").restore();
        const col = W / 3;
        const celda = (i: number, et: string, v: string) => {
          doc.fontSize(8).font("Helvetica").fillColor("#555555").text(et, L + 10 + i * col, yB + 6, { continued: true });
          doc.font("Helvetica-Bold").fillColor("#111111").text(` ${v}`);
        };
        celda(0, "Inicio", horaEs(tiempos.inicioMs));
        celda(1, "Fin", horaEs(tiempos.finMs));
        celda(2, "Tiempo", duracionCorta(tiempos.segundos));
        doc.fillColor("#000000");
        doc.x = L;
        doc.y = yB + 24;
      }

      // Cambio de neumáticos: mini plano con las ruedas marcadas y sus nombres.
      if (t.neumaticos?.posiciones?.length) {
        const ps = t.neumaticos.posiciones as any[];
        const marcadas = new Set<string>(t.neumaticos.seleccion ?? []);
        const yP = doc.y + 4;
        const conCoord = ps.every((q) => q.x != null && q.y != null);
        if (conCoord) {
          // Las coordenadas son % del plano de TyreControl: se encajan en 56×70.
          const minX = Math.min(...ps.map((q) => q.x)), maxX = Math.max(...ps.map((q) => q.x + (q.w ?? 14)));
          const minY = Math.min(...ps.map((q) => q.y)), maxY = Math.max(...ps.map((q) => q.y + (q.h ?? 14)));
          const ex = 56 / Math.max(1, maxX - minX), ey = 70 / Math.max(1, maxY - minY);
          doc.save();
          doc.lineWidth(0.6).rect(L + 22, yP, 12, 70).stroke("#98A2B3");
          for (const q of ps) {
            const rx = L + (q.x - minX) * ex, ry = yP + (q.y - minY) * ey;
            const rw = Math.max(5, (q.w ?? 14) * ex * 0.8), rh = Math.max(9, Math.min(16, (q.h ?? 14) * ey));
            if (marcadas.has(q.codigo)) doc.roundedRect(rx, ry, rw, rh, 1.5).fill("#EA580C");
            else doc.lineWidth(0.6).roundedRect(rx, ry, rw, rh, 1.5).stroke("#98A2B3");
          }
          doc.restore();
        }
        const xT = conCoord ? L + 70 : L;
        doc.fontSize(9).font("Helvetica-Bold").fillColor("#111111").text("Posiciones:", xT, yP + (conCoord ? 22 : 0), { continued: true, width: W - (xT - L) });
        doc.font("Helvetica").text(` ${t.posicionesTexto ?? ""}`);
        doc.fillColor("#000000");
        doc.x = L;
        doc.y = Math.max(doc.y, yP + (conCoord ? 74 : 0)) + 2;
      }
      for (const m of t.material ?? []) doc.fontSize(8).font("Helvetica").text(`Material: ${m.texto}`, L, doc.y, { width: W });
      if (Array.isArray(t.checklist) && t.checklist.length > 0) {
        doc.fontSize(8).font("Helvetica").text(
          "Comprobado: " +
            t.checklist.map((c: any) => `${c.hecho ? "✓" : "✗"} ${c.texto}${c.valor ? ` (${c.valor})` : ""}`).join(" · "),
          L, doc.y, { width: W }
        );
      }
      // La matrícula es la leída en la foto; se deja dicho qué se había planificado.
      if (t.platePlanificada && t.platePlanificada !== t.plate) {
        doc.fontSize(8).font("Helvetica-Oblique").fillColor("#475467")
          .text(`Matrícula leída en la foto. Planificada como ${t.platePlanificada}.`, L, doc.y, { width: W });
        doc.fillColor("#000000");
      }

      if (t.status === "no_realizado") {
        // Recuadro rojo: motivo, explicación, quién y a qué hora, y sus fotos.
        const y0 = doc.y + 4;
        const campo = (et: string, v: string, italic = false) => {
          const y = doc.y;
          doc.fontSize(9).font("Helvetica-Bold").fillColor("#111111").text(et, L + 10, y, { width: 120 });
          doc.font(italic ? "Helvetica-Oblique" : "Helvetica").text(v, L + 135, y, { width: W - 145 });
          doc.y = Math.max(doc.y, y + 12);
        };
        doc.y = y0 + 8;
        campo("Motivo:", t.motivoNoRealizado || "No indicado");
        if (t.explicacionNoRealizado) campo("Explicación del técnico:", `«${t.explicacionNoRealizado}»`, true);
        if (tiempos.finMs) campo("Técnico · hora:", `${data.assignedTechName || "—"} · ${horaEs(tiempos.finMs)}`);
        const fotosNo = (t.fotos ?? []).filter((f: any) => f.kind === "no_realizado");
        if (fotosNo.length) await fotosPdf(fotosNo, L + 10);
        const y1 = doc.y + 4;
        doc.save().lineWidth(1.2).rect(L, y0, W, y1 - y0).stroke("#B42318").restore();
        doc.x = L;
        doc.y = y1 + 4;
        // Las demás fotos (matrícula, antes…) debajo, como en los hechos.
        await fotosPdf((t.fotos ?? []).filter((f: any) => f.kind !== "no_realizado"));
      } else {
        await fotosPdf(t.fotos ?? []);
      }
      // Separador fino entre trabajos.
      const yS = doc.y + 4;
      doc.save().lineWidth(0.5).moveTo(L, yS).lineTo(L + W, yS).stroke("#DDDDDD").restore();
      doc.x = L;
      doc.y = yS + 8;
    };

    // Resumen: cuántos hechos y cuántos no.
    {
      const n = (st: string) => data.trabajos.filter((x: any) => x.status === st).length;
      const partes = [`${n("finalizado")} realizados`];
      if (n("no_realizado")) partes.push(`${n("no_realizado")} no realizados`);
      const pend = data.trabajos.length - n("finalizado") - n("no_realizado");
      if (pend) partes.push(`${pend} sin hacer`);
      doc.fontSize(9).font("Helvetica").fillColor("#555555").text(`Resumen: ${partes.join(" · ")}`, L, doc.y).fillColor("#000000");
      doc.moveDown(0.4);
    }

    doc.fontSize(11).font("Helvetica-Bold").text("Planificados por oficina:");
    if (planificados.length === 0) doc.fontSize(9).font("Helvetica").text("  (ninguno)");
    for (const t of planificados) await printT(t);

    doc.moveDown(0.4);
    if (doc.y > 700) doc.addPage();
    doc.fontSize(11).font("Helvetica-Bold").text("Añadidos en campo por el técnico:");
    if (enCampo.length === 0) doc.fontSize(9).font("Helvetica").text("  (ninguno)");
    for (const t of enCampo) await printT(t);

    // Cerrada sin nadie de la base que firmara.
    if (data.sinResponsable) {
      doc.moveDown(0.6);
      doc.fontSize(13).font("Helvetica-Bold").text("Conformidad del responsable");
      doc.moveDown(0.3);
      doc.fontSize(10).font("Helvetica").text("Sin responsable en la base: la visita se cerró sin firma.");
    }
    // Firma única
    if (data.firmaUrl || data.firmanteNombre) {
      doc.moveDown(1);
      doc.fontSize(13).font("Helvetica-Bold").text("Conformidad del responsable");
      doc.moveDown(0.3);
      if (data.firmanteNombre) row("Firmante:", data.firmanteNombre);
      if (data.firmanteDni) row("DNI:", data.firmanteDni);
      // La firma se hace al cerrar la visita: es la hora de cierre.
      if (data.finishedAtMs) row("Firmado:", formatDateEs(data.finishedAtMs));
      if (data.firmaUrl) {
        try {
          const buf = await fetchImageForPdf(data.firmaUrl);
          doc.moveDown(0.3);
          doc.image(buf, { fit: [220, 110] });
        } catch { /* sin firma */ }
      }
    }

    doc.end();
    return await finished;
}

app.get("/api/otf/:id/report.pdf", requireAdminRole, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const buffer = await buildOtfReportPdfBuffer(id);
    if (!buffer) return res.status(404).json({ error: "OTF no encontrada" });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="otf_${id}.pdf"`);
    res.send(buffer);
  } catch (e: any) {
    console.error("GET otf report.pdf error:", e);
    if (!res.headersSent) res.status(500).json({ error: "Error generando PDF" });
  }
});

// Escaneo de matrícula con IA (operario): foto → matrícula → asistencia abierta
app.post(
  "/api/roadside-operator/scan-plate",
  requireRoadsideOperator,
  upload.single("file"),
  async (req, res) => {
    try {
      const operator = (req as any).roadsideOperator as { techName: string };
      if (!req.file) return res.status(400).json({ error: "No se recibió imagen" });

      // Subir a Supabase para tener una URL que la IA pueda leer
      const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as Record<string, string>)[req.file.mimetype] ?? "jpg";
      const storagePath = `scan/${operator.techName}/${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from(SUPABASE_ROADSIDE_BUCKET)
        .upload(storagePath, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
      if (upErr) throw new Error(upErr.message);
      const { data: pub } = supabase.storage.from(SUPABASE_ROADSIDE_BUCKET).getPublicUrl(storagePath);

      const plate = await detectPlateFromImage(pub.publicUrl);
      if (!plate) return res.json({ plate: null });

      // Buscar asistencia ABIERTA del técnico con esa matrícula
      const norm = plate.toUpperCase().replace(/[^A-Z0-9]/g, "");
      const r = await db.query(
        `SELECT id FROM roadside_assistances
         WHERE "assignedTechName" = $1
           AND status NOT IN ('llegada_taller','cancelada','redirigida')
           AND UPPER(REPLACE(REPLACE(COALESCE(plate,''),' ',''),'-','')) = $2
         ORDER BY "createdAtMs" DESC LIMIT 1`,
        [operator.techName, norm]
      );
      return res.json({ plate, assistanceId: r.rows[0]?.id ?? null });
    } catch (e: any) {
      console.error("POST scan-plate error:", e);
      res.status(500).json({ error: e?.message || "Error escaneando matrícula" });
    }
  }
);

// ── App móvil TyreControl (tyrecontrol_app, Flutter) ────────────
// A diferencia del resto de TyreControl (que habla directo con
// Supabase desde el cliente, con RLS), el reconocimiento de matrícula
// necesita la clave de OpenAI y por eso pasa por este servidor. La
// autenticación es el propio JWT de Supabase Auth del técnico (la app
// ya inició sesión contra Supabase, no un usuario/código aparte).
function requireTyreControlUser(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  void (async () => {
    const authHeader = String(req.headers["authorization"] ?? "");
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!token) return res.status(401).json({ error: "No autenticado" });

    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) return res.status(401).json({ error: "Sesión no válida" });

    const { data: perfil } = await supabase
      .from("tc_usuarios")
      .select("id, acceso_apk, activo")
      .eq("id", data.user.id)
      .maybeSingle();
    if (!perfil || !perfil.acceso_apk || !perfil.activo) {
      return res.status(403).json({ error: "Sin acceso a la app de revisiones" });
    }

    (req as any).tyreControlUserId = data.user.id;
    next();
  })().catch((error) => {
    console.error("requireTyreControlUser error:", error);
    res.status(500).json({ error: "Error de autenticación" });
  });
}

// Igual que requireTyreControlUser pero para el DASHBOARD WEB (acceso_panel),
// no la APK (acceso_apk) — la ficha técnica se sube desde la web, y un
// administrador que solo usa el panel no tiene por qué tener acceso_apk.
function requireTyreControlPanelUser(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  void (async () => {
    const authHeader = String(req.headers["authorization"] ?? "");
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!token) return res.status(401).json({ error: "No autenticado" });

    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) return res.status(401).json({ error: "Sesión no válida" });

    const { data: perfil } = await supabase
      .from("tc_usuarios")
      .select("id, acceso_panel, es_superadmin, activo, rol")
      .eq("id", data.user.id)
      .maybeSingle();
    if (!perfil || !perfil.activo || (!perfil.acceso_panel && !perfil.es_superadmin)) {
      return res.status(403).json({ error: "Sin acceso al panel" });
    }

    (req as any).tyreControlUserId = data.user.id;
    // Un usuario de cliente entra al panel, pero solo a consultar.
    (req as any).tyreControlSoloConsulta = perfil.rol === "cliente" && !perfil.es_superadmin;
    next();
  })().catch((error) => {
    console.error("requireTyreControlPanelUser error:", error);
    res.status(500).json({ error: "Error de autenticación" });
  });
}

// Login unificado: el técnico usa el MISMO nombre + PIN que en la app
// de asistencias (tabla techs / roadsideOperatorCode). Este endpoint
// valida ese PIN y crea/sincroniza por detrás el usuario de Supabase
// Auth + tc_usuarios que TyreControl necesita para que funcione la RLS.
// Devuelve el email sintético con el que la app hace signInWithPassword.
app.post("/api/tyrecontrol/login-operario", async (req, res) => {
  try {
    const techName = String(req.body?.techName || "").trim();
    const code = String(req.body?.code || "").trim();
    if (!techName || !code) {
      return res.status(400).json({ error: "Introduce tu nombre y PIN" });
    }

    /*
     * Este endpoint NO comprobaba el PIN.
     *
     * Recibía nombre y `code`, verificaba que los dos venían rellenos y
     * devolvía el email interno de Auth del usuario buscándolo solo por el
     * nombre. Quien fuera, sin credencial ninguna, obtenía así el email de
     * cualquier operario —que es la mitad de lo que hace falta para probar
     * PINs contra Supabase— y, peor, el `upsert` de más abajo le concedía al
     * operario acceso a TODAS las empresas activas. Un anónimo con una lista
     * de nombres reasignaba permisos.
     *
     * El PIN es la contraseña del usuario en Supabase Auth, así que se puede
     * comprobar aquí mismo antes de contestar. La APK sigue recibiendo lo que
     * espera y vuelve a iniciar sesión por su cuenta; son dos autenticaciones
     * en vez de una, y es temporal: en la fase de identidad el servidor
     * devolverá la sesión ya iniciada y la APK dejará de manejar el PIN.
     *
     * El mensaje de error es el mismo para «no existe» y «PIN incorrecto»: si
     * se distinguieran, esto seguiría siendo un enumerador de usuarios.
     */
    const limite = { tipo: "tc-login", identidad: techName.toLowerCase(), ip: req.ip };
    const veredicto = await comprobarIntento(limite);
    if (!veredicto.permitido) {
      return res
        .status(429)
        .json({ error: `Demasiados intentos. Prueba en ${veredicto.reintentarEnS} s.` });
    }

    const { data: usuarios } = await supabase
      .from("tc_usuarios")
      .select("id, email, nombre, activo, acceso_apk, empresas_manual")
      .ilike("nombre", techName)
      .eq("acceso_apk", true)
      .eq("activo", true)
      // La tablet es para trabajar. Un usuario de cliente solo consulta, y un
      // login aquí le asignaba además todas las empresas. La base ya no deja
      // que tenga `acceso_apk`; esto es el segundo cerrojo.
      .in("rol", ["administrador", "operador"])
      .limit(1);
    const user = (usuarios || [])[0];
    if (!user || !user.email) {
      registrarFalloIntento(limite);
      return res.status(401).json({ error: "Usuario o PIN incorrectos" });
    }

    // El PIN puede estar guardado tal cual (los operarios de antes) o, si es
    // corto, con el sufijo que lo lleva a la longitud que pide Auth: ver
    // tyrecontrol/pinApk.ts. Se devuelve la que ha valido para que la tablet
    // inicie su sesión con ella.
    let clave: string | null = null;
    for (const posible of clavesPosibles(code)) {
      const comprobacion = await supabaseAnonAuth.auth.signInWithPassword({
        email: user.email,
        password: posible,
      });
      if (!comprobacion.error && comprobacion.data?.user) {
        clave = posible;
        break;
      }
    }
    if (!clave) {
      registrarFalloIntento(limite);
      return res.status(401).json({ error: "Usuario o PIN incorrectos" });
    }
    registrarExitoIntento(limite);

    // Empresas: si no tiene asignación manual, ve todas las activas (default);
    // si es "manual", las gestiona el administrador desde Usuarios.
    if (!user.empresas_manual) {
      const { data: empresas } = await supabase
        .from("tc_empresas")
        .select("id")
        .eq("activo", true);
      if (empresas && empresas.length > 0) {
        await supabase.from("tc_operador_empresas").upsert(
          empresas.map((e: { id: string }) => ({ usuario_id: user.id, empresa_id: e.id })),
          { onConflict: "usuario_id,empresa_id" }
        );
      }
    }

    res.json({ ok: true, email: user.email, techName: user.nombre, clave });
  } catch (error: any) {
    console.error("POST /api/tyrecontrol/login-operario error:", error);
    res.status(500).json({ error: error?.message || "Error iniciando sesión" });
  }
});

// Cambiar la contraseña/PIN de un usuario de TyreControl (solo admin/super).
app.post("/api/tyrecontrol/usuarios/:id/password", async (req, res) => {
  try {
    const authHeader = String(req.headers.authorization || "");
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!token) return res.status(401).json({ error: "Sin token" });
    const { data: userData, error: userErr } = await supabase.auth.getUser(token);
    if (userErr || !userData?.user) return res.status(401).json({ error: "No autenticado" });
    const { data: perfil } = await supabase
      .from("tc_usuarios")
      .select("rol, es_superadmin, activo, empresa_id")
      .eq("id", userData.user.id)
      .maybeSingle();
    if (!perfil || !perfil.activo) return res.status(403).json({ error: "Perfil no válido" });
    if (perfil.es_superadmin !== true && perfil.rol !== "administrador") {
      return res.status(403).json({ error: "Permisos insuficientes" });
    }

    /*
     * Este endpoint llama a `auth.admin.updateUserById`, que actúa sobre
     * `auth.users`: la tabla que comparten TODOS los productos de la
     * plataforma. Antes aceptaba el id de la ruta sin comprobar nada más, así
     * que el administrador de una empresa cliente de TyreControl podía cambiar
     * la contraseña del superadministrador de Mobilink —o de un usuario de otra
     * empresa— con solo saberse su UUID, que no es un secreto. Era la cadena de
     * ataque más corta del informe de seguridad.
     *
     * El criterio es el mismo que ya usaba `enlace-acceso` unas líneas más
     * abajo: el objetivo tiene que ser un usuario de TyreControl de TU empresa,
     * salvo que quien llama sea superadministrador. Y a un superadministrador no
     * lo toca nadie que no lo sea, mire donde mire.
     */
    const objetivoId = String(req.params.id);

    const { data: objetivo } = await supabase
      .from("tc_usuarios")
      .select("id, empresa_id, es_superadmin")
      .eq("id", objetivoId)
      .maybeSingle();
    if (!objetivo) return res.status(404).json({ error: "Usuario no encontrado" });

    if (!perfil.es_superadmin) {
      if (objetivo.es_superadmin === true) {
        return res.status(403).json({ error: "Permisos insuficientes" });
      }
      if (!perfil.empresa_id || objetivo.empresa_id !== perfil.empresa_id) {
        return res.status(404).json({ error: "Usuario no encontrado" });
      }
      // La cuenta puede ser además superadministradora de la plataforma aunque
      // en TyreControl no lo sea: se comprueba en la tabla maestra.
      const maestro = await db.query(
        `SELECT coalesce(es_superadmin, false) AS es_superadmin FROM app_usuarios WHERE id = $1`,
        [objetivoId]
      );
      if (maestro.rows[0]?.es_superadmin) {
        return res.status(403).json({ error: "Permisos insuficientes" });
      }
    }

    const nueva = String(req.body?.password ?? "");
    if (nueva.length < LONGITUD_MINIMA_PIN) return res.status(400).json({ error: "El PIN debe tener al menos 4 caracteres" });
    // Un PIN de cuatro dígitos —las casillas de la tablet— no llega a lo que
    // pide Auth: se guarda con sufijo (tyrecontrol/pinApk.ts).
    const { error } = await supabase.auth.admin.updateUserById(objetivoId, { password: claveDePin(nueva) });
    if (error) return res.status(400).json({ error: error.message });
    console.log(
      `[tyrecontrol] contraseña restablecida por ${userData.user.id} sobre ${objetivoId}`
    );
    res.json({ ok: true });
  } catch (error: any) {
    console.error("POST /api/tyrecontrol/usuarios/:id/password error:", error);
    res.status(500).json({ error: error?.message || "Error cambiando la contraseña" });
  }
});

// Empresas (clientes) asignadas al operario, para la pantalla de selección de
// cliente de la APK. Se resuelve con service-role (sin RLS): la RLS del SaaS
// restringe tc_empresas al "tenant" del usuario, así que un técnico asignado a
// varios clientes por tc_operador_empresas no podía leer los nombres.
app.get("/api/tyrecontrol/mis-empresas", async (req, res) => {
  try {
    const authHeader = String(req.headers.authorization || "");
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!token) return res.status(401).json({ error: "Sin token" });

    const { data: userData, error: userErr } = await supabase.auth.getUser(token);
    if (userErr || !userData?.user) return res.status(401).json({ error: "Token inválido" });
    const uid = userData.user.id;

    // Empresas asignadas explícitamente al operario (multi-cliente).
    const { data: asignadas } = await supabase
      .from("tc_operador_empresas")
      .select("empresa:tc_empresas(id, nombre)")
      .eq("usuario_id", uid);
    let empresas = ((asignadas as any[]) || [])
      .map((r) => r.empresa)
      .filter((e: any) => e && e.id)
      .map((e: any) => ({ id: e.id as string, nombre: (e.nombre as string) ?? "—" }));

    // Sin asignación explícita → la empresa propia del perfil.
    if (empresas.length === 0) {
      const { data: perfil } = await supabase
        .from("tc_usuarios")
        .select("empresa:tc_empresas!tc_usuarios_empresa_id_fkey(id, nombre)")
        .eq("id", uid)
        .maybeSingle();
      const e = (perfil as any)?.empresa;
      if (e?.id) empresas = [{ id: e.id, nombre: e.nombre ?? "—" }];
    }

    empresas.sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)));
    res.json({ empresas });
  } catch (error: any) {
    console.error("GET /api/tyrecontrol/mis-empresas error:", error);
    res.status(500).json({ error: error?.message || "Error" });
  }
});

// ── Gestión de usuarios desde el panel (admin/super-admin) ──────────────
// Igual que requireTyreControlUser pero exige rol administrador (o
// super-admin) con acceso al panel. Deja el perfil en req.
function requireTyreControlAdmin(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  void (async () => {
    const authHeader = String(req.headers["authorization"] ?? "");
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!token) return res.status(401).json({ error: "No autenticado" });

    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) return res.status(401).json({ error: "Sesión no válida" });

    const { data: perfil } = await supabase
      .from("tc_usuarios")
      .select("id, rol, es_superadmin, acceso_panel, activo")
      .eq("id", data.user.id)
      .maybeSingle();
    if (!perfil || !perfil.activo || (!perfil.es_superadmin && perfil.rol !== "administrador")) {
      return res.status(403).json({ error: "Solo un administrador puede gestionar usuarios" });
    }

    (req as any).tcAdmin = perfil;
    next();
  })().catch((error) => {
    console.error("requireTyreControlAdmin error:", error);
    res.status(500).json({ error: "Error de autenticación" });
  });
}

// Crea un usuario (Auth + fila tc_usuarios), como la antigua Edge Function
// "crear-usuario" (que no está desplegada → daba "Failed to send a request to
// the Edge Function"). Se hace aquí con service-role. Solo admin/super-admin.
app.post("/api/tyrecontrol/usuarios", async (req, res) => {
  try {
    const authHeader = String(req.headers.authorization || "");
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!token) return res.status(401).json({ error: "Sin token" });
    const { data: userData, error: userErr } = await supabase.auth.getUser(token);
    if (userErr || !userData?.user) return res.status(401).json({ error: "No autenticado" });
    const callerId = userData.user.id;

    const { data: perfil } = await supabase
      .from("tc_usuarios")
      .select("rol, empresa_id, es_superadmin, activo")
      .eq("id", callerId)
      .maybeSingle();
    if (!perfil || !perfil.activo) return res.status(403).json({ error: "Perfil no válido" });
    const esSuper = perfil.es_superadmin === true;
    const esAdmin = perfil.rol === "administrador";
    if (!esSuper && !esAdmin) return res.status(403).json({ error: "Permisos insuficientes" });

    const b = req.body ?? {};
    const nombre = String(b.nombre ?? "").trim();
    const email = String(b.email ?? "").trim().toLowerCase();
    const rol = String(b.rol ?? "cliente");
    const accesoApk = Boolean(b.acceso_apk ?? false);
    const accesoPanel = Boolean(b.acceso_panel ?? true);
    // Un admin normal solo crea en SU empresa; el super-admin en la que indique.
    const empresaId = esSuper ? String(b.empresa_id ?? perfil.empresa_id) : perfil.empresa_id;

    if (!nombre || !email) return res.status(400).json({ error: "Nombre y email son obligatorios" });
    if (!["administrador", "operador", "cliente"].includes(rol)) return res.status(400).json({ error: "Rol no válido" });

    // El perfil solo existe en el rol cliente. Sin perfil es «responsable de
    // flota», que es lo que había. La base de datos comprueba además que la
    // delegación sea de la empresa del usuario.
    const perfilCliente = rol === "cliente" ? String(b.perfil_cliente ?? "").trim() : "";
    const delegacionId = perfilCliente === "delegacion" ? String(b.delegacion_id ?? "").trim() : "";
    if (perfilCliente && !["flota", "delegacion", "director"].includes(perfilCliente)) {
      return res.status(400).json({ error: "Perfil de cliente no válido" });
    }
    if (perfilCliente === "delegacion" && !delegacionId) {
      return res.status(400).json({ error: "Un jefe de base necesita una delegación" });
    }

    // La contraseña solo hace falta para entrar en la APK (allí es el PIN). En
    // el panel se entra con enlace por email, así que obligar a un admin a
    // inventar una contraseña para un cliente creaba una credencial que nadie
    // usaría y que el admin conocería. Si no viene, se pone una aleatoria que
    // nadie sabe: la cuenta solo es accesible por enlace.
    const passwordPedida = String(b.password ?? "");
    if (accesoApk && passwordPedida.length < 4) {
      return res.status(400).json({ error: "Un usuario con acceso a la APK necesita un PIN de al menos 4 caracteres" });
    }
    const password = passwordPedida ? claveDePin(passwordPedida) : crypto.randomBytes(24).toString("base64url");

    const { data: created, error: createErr } = await supabase.auth.admin.createUser({ email, password, email_confirm: true });
    if (createErr || !created.user) return res.status(400).json({ error: mensajeDeCorreo(createErr?.message ?? "No se pudo crear el usuario") });

    const { error: insErr } = await supabase.from("tc_usuarios").insert({
      id: created.user.id,
      empresa_id: empresaId,
      nombre,
      email,
      rol,
      acceso_apk: accesoApk,
      acceso_panel: accesoPanel,
      es_superadmin: false,
      activo: true,
      // Solo se mandan si hay perfil: así crear usuarios sigue funcionando
      // aunque la migración de los perfiles aún no esté aplicada.
      ...(perfilCliente && perfilCliente !== "flota"
        ? { perfil_cliente: perfilCliente, ...(delegacionId ? { delegacion_id: delegacionId } : {}) }
        : {}),
    });
    if (insErr) {
      // rollback del usuario de auth si falla el perfil
      await supabase.auth.admin.deleteUser(created.user.id);
      return res.status(400).json({ error: insErr.message });
    }
    res.json({ ok: true, id: created.user.id });
  } catch (error: any) {
    console.error("POST /api/tyrecontrol/usuarios error:", error);
    res.status(500).json({ error: error?.message || "Error interno" });
  }
});

/**
 * Últimos accesos de los usuarios visibles para quien pregunta.
 *
 * `last_sign_in_at` vive en auth.users, que no es accesible desde el navegador
 * ni con RLS: hace falta service role. Se devuelve un mapa {id: fecha} para no
 * tener que rehacer el listado de usuarios, que sigue saliendo por Supabase.
 *
 * El alcance lo pone el servidor, no el cliente: un admin de empresa solo ve
 * los de SU empresa. Aceptar una lista de ids del body sin comprobarla dejaría
 * consultar la actividad de cualquiera.
 */
app.get(
  "/api/tyrecontrol/usuarios/ultimos-accesos",
  authenticate,
  requireModule("tyrecontrol"),
  requireTyreControlAdmin,
  async (req, res) => {
    try {
      const admin = (req as any).tcAdmin as { id: string; es_superadmin: boolean };

      let q = supabase.from("tc_usuarios").select("id");
      if (!admin.es_superadmin) {
        const { data: yo } = await supabase
          .from("tc_usuarios").select("empresa_id").eq("id", admin.id).maybeSingle();
        if (!yo?.empresa_id) return res.json({ accesos: {} });
        q = q.eq("empresa_id", yo.empresa_id);
      }
      const { data: visibles } = await q;
      const permitidos = new Set((visibles ?? []).map((u: any) => u.id as string));
      if (permitidos.size === 0) return res.json({ accesos: {} });

      // listUsers pagina de 50 en 50 por defecto. Se recorre hasta agotar,
      // con un tope por si el proyecto crece: mejor un dato incompleto que
      // una petición que nunca termina.
      const accesos: Record<string, string | null> = {};
      const PAGINAS_MAX = 40;
      for (let page = 1; page <= PAGINAS_MAX; page++) {
        const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
        if (error) return res.status(400).json({ error: error.message });
        const lote = data?.users ?? [];
        for (const u of lote) {
          if (permitidos.has(u.id)) accesos[u.id] = (u as any).last_sign_in_at ?? null;
        }
        if (lote.length < 1000) break;
      }
      res.json({ accesos });
    } catch (error: any) {
      console.error("GET /api/tyrecontrol/usuarios/ultimos-accesos error:", error?.message);
      res.status(500).json({ error: error?.message || "Error consultando los accesos" });
    }
  },
);

/**
 * Genera un enlace de acceso de un solo uso para un usuario del panel.
 *
 * Por qué existe: el panel se entra con enlace mágico por email
 * (signInWithOtp), no con contraseña. Para invitar a un cliente hay dos
 * caminos y aquí se eligen los dos:
 *   · El cliente puede pedirse su propio enlace desde la pantalla de login.
 *   · El administrador puede generar el enlace aquí y pasárselo por el canal
 *     que ya usa con él (WhatsApp, su email corporativo).
 *
 * Se usa generateLink y NO inviteUserByEmail a propósito: generateLink
 * devuelve el enlace sin depender del envío de correo de Supabase, que en el
 * plan por defecto está muy limitado y no sirve para producción. Quien manda
 * el enlace es el administrador, y así el flujo no falla en silencio.
 *
 * El enlace es una credencial de un solo uso: NO se registra en los logs.
 */
app.post(
  "/api/tyrecontrol/usuarios/:id/enlace-acceso",
  authenticate,
  requireModule("tyrecontrol"),
  requireTyreControlAdmin,
  async (req, res) => {
    try {
      const id = String(req.params.id);
      const admin = (req as any).tcAdmin as { id: string; rol: string; es_superadmin: boolean };

      const { data: objetivo } = await supabase
        .from("tc_usuarios")
        .select("id, email, nombre, activo, acceso_panel, empresa_id")
        .eq("id", id)
        .maybeSingle();
      if (!objetivo) return res.status(404).json({ error: "Usuario no encontrado" });

      // Un admin de empresa solo genera enlaces de SU empresa; el super-admin,
      // de cualquiera. Sin esto, un admin podría suplantar a un cliente ajeno.
      if (!admin.es_superadmin) {
        const { data: yo } = await supabase
          .from("tc_usuarios").select("empresa_id").eq("id", admin.id).maybeSingle();
        if (!yo?.empresa_id || yo.empresa_id !== objetivo.empresa_id) {
          return res.status(403).json({ error: "Ese usuario no es de tu empresa" });
        }
      }

      if (!objetivo.activo) return res.status(400).json({ error: "El usuario está desactivado" });
      if (!objetivo.acceso_panel) return res.status(400).json({ error: "Ese usuario no tiene acceso al panel" });
      if (!objetivo.email) return res.status(400).json({ error: "El usuario no tiene email" });

      const base = String(req.body?.origen ?? "").trim();
      // Solo se acepta un origen http(s) para no fabricar enlaces hacia
      // esquemas raros; el destino real lo valida además Supabase con su
      // lista de Redirect URLs.
      const redirectTo = /^https?:\/\//i.test(base)
        ? `${base.replace(/\/$/, "")}/tyrecontrol/dashboard`
        : undefined;

      const { data, error } = await supabase.auth.admin.generateLink({
        type: "magiclink",
        email: objetivo.email,
        options: redirectTo ? { redirectTo } : undefined,
      });
      if (error) return res.status(400).json({ error: error.message });

      const enlace = (data as any)?.properties?.action_link as string | undefined;
      if (!enlace) return res.status(500).json({ error: "Supabase no devolvió el enlace" });

      res.json({ ok: true, enlace, email: objetivo.email });
    } catch (error: any) {
      console.error("POST /api/tyrecontrol/usuarios/:id/enlace-acceso error:", error?.message);
      res.status(500).json({ error: error?.message || "Error generando el enlace" });
    }
  },
);

// Elimina un usuario del todo (perfil + asignaciones + usuario de auth).
// Si el usuario tiene historial (revisiones, etc., por FK) se bloquea con
// un 409 y se recomienda desactivarlo en su lugar: no se pierde histórico.
/*
 * Cambia el correo y/o la empresa de un usuario desde su ficha.
 *
 * El correo vive en dos sitios —`auth.users`, que es con lo que se entra, y
 * `tc_usuarios`, que es lo que enseña el panel— y solo el servidor llega al
 * primero. Qué se puede cambiar y quién lo decide `decidirCambioDeDatos`.
 */
app.post(
  "/api/tyrecontrol/usuarios/:id/datos",
  authenticate,
  requireModule("tyrecontrol"),
  requireTyreControlAdmin,
  async (req, res) => {
    try {
      const id = String(req.params.id);
      const admin = (req as any).tcAdmin as { id: string; es_superadmin: boolean };

      const [{ data: yo }, { data: objetivo }] = await Promise.all([
        supabase.from("tc_usuarios").select("empresa_id").eq("id", admin.id).maybeSingle(),
        supabase.from("tc_usuarios").select("id, email, empresa_id, es_superadmin").eq("id", id).maybeSingle(),
      ]);
      if (!objetivo) return res.status(404).json({ error: "Usuario no encontrado" });

      const unificado = (await db.query(`SELECT 1 FROM app_usuarios WHERE id = $1`, [id])).rows.length > 0;
      const d = decidirCambioDeDatos(
        { id: admin.id, es_superadmin: Boolean(admin.es_superadmin), empresa_id: (yo as any)?.empresa_id ?? null },
        objetivo as any, unificado, req.body ?? {},
      );
      if (d.ok === false) return res.status(d.estado).json({ error: d.error });
      if (!d.email && !d.empresaId) return res.json({ ok: true, cambiado: [] });

      if (d.empresaId) {
        const { data: emp } = await supabase.from("tc_empresas").select("id").eq("id", d.empresaId).maybeSingle();
        if (!emp) return res.status(400).json({ error: "Esa empresa no existe" });
      }

      // Primero el correo de acceso: es lo que puede fallar (que ya sea de
      // otro). Si luego fallara la ficha, se vuelve a poner el de antes.
      if (d.email) {
        const { error: eAuth } = await supabase.auth.admin.updateUserById(id, { email: d.email, email_confirm: true });
        if (eAuth) return res.status(400).json({ error: mensajeDeCorreo(eAuth.message) });
      }
      const cambios: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (d.email) cambios.email = d.email;
      if (d.empresaId) cambios.empresa_id = d.empresaId;
      const { error: eFicha } = await supabase.from("tc_usuarios").update(cambios).eq("id", id);
      if (eFicha) {
        if (d.email && (objetivo as any).email) {
          await supabase.auth.admin.updateUserById(id, { email: (objetivo as any).email, email_confirm: true });
        }
        return res.status(400).json({ error: eFicha.message });
      }

      void registrarAuditoria({
        empresaId: req.authCtx?.empresaId || process.env.DEFAULT_EMPRESA_ID || "00000000-0000-4000-a000-000000000001",
        userId: admin.id,
        accion: "tyrecontrol.usuario.datos",
        entidad: "tc_usuarios",
        entidadId: id,
        detalle: {
          correo: d.email ? { de: (objetivo as any).email, a: d.email } : undefined,
          empresa: d.empresaId ? { de: (objetivo as any).empresa_id, a: d.empresaId } : undefined,
        },
        ip: req.ip,
      });

      res.json({ ok: true, cambiado: [d.email ? "correo" : null, d.empresaId ? "empresa" : null].filter(Boolean) });
    } catch (error: any) {
      console.error("POST /api/tyrecontrol/usuarios/:id/datos error:", error);
      res.status(500).json({ error: error?.message || "Error guardando los datos del usuario" });
    }
  }
);

app.delete("/api/tyrecontrol/usuarios/:id", authenticate, requireModule("tyrecontrol"), requireTyreControlAdmin, async (req, res) => {
  try {
    const id = String(req.params.id);
    const admin = (req as any).tcAdmin as { id: string };
    if (id === admin.id) return res.status(400).json({ error: "No puedes eliminarte a ti mismo" });

    const { data: objetivo } = await supabase
      .from("tc_usuarios")
      .select("id, es_superadmin, nombre")
      .eq("id", id)
      .maybeSingle();
    if (!objetivo) return res.status(404).json({ error: "Usuario no encontrado" });
    if (objetivo.es_superadmin) return res.status(400).json({ error: "No se puede eliminar un super-admin" });

    // Asignaciones de empresas: fuera siempre.
    await supabase.from("tc_operador_empresas").delete().eq("usuario_id", id);

    // Perfil: si tiene historial enlazado por FK (revisiones, planes…),
    // Postgres lo rechaza → informamos en claro.
    const { error: delPerfil } = await supabase.from("tc_usuarios").delete().eq("id", id);
    if (delPerfil) {
      if (/foreign key|violates/i.test(delPerfil.message)) {
        return res.status(409).json({
          error: `"${objetivo.nombre}" tiene historial (revisiones u operaciones). Desactívalo en lugar de eliminarlo.`,
        });
      }
      throw new Error(delPerfil.message);
    }

    // Usuario de autenticación (best-effort: el perfil ya no existe).
    try { await supabase.auth.admin.deleteUser(id); } catch (e) {
      console.error("auth.admin.deleteUser:", e);
    }

    res.json({ ok: true });
  } catch (error: any) {
    console.error("DELETE /api/tyrecontrol/usuarios/:id error:", error);
    res.status(500).json({ error: error?.message || "Error eliminando usuario" });
  }
});

app.post(
  "/api/tyrecontrol/scan-plate",
  requireTyreControlUser,
  upload.single("file"),
  async (req, res) => {
    try {
      const userId = (req as any).tyreControlUserId as string;
      if (!req.file) return res.status(400).json({ error: "No se recibió imagen" });

      const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as Record<string, string>)[req.file.mimetype] ?? "jpg";
      const storagePath = `scan/${userId}/${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from("tc-revisiones-fotos")
        .upload(storagePath, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
      if (upErr) throw new Error(upErr.message);
      const { data: pub } = supabase.storage.from("tc-revisiones-fotos").getPublicUrl(storagePath);

      // Además de la matrícula se devuelve dónde ha quedado la foto (el alta
      // desde la tablet la guarda en el vehículo como prueba) y qué caracteres
      // ha leído con duda la IA, para pedir otra foto en vez de dar de alta
      // un camión con la matrícula mal leída. Las APK antiguas solo leen `plate`.
      const lectura = await detectarMatriculaConDudas(pub.publicUrl);
      return res.json({ plate: lectura.plate, dudosos: lectura.dudosos, fotoPath: storagePath });
    } catch (e: any) {
      console.error("POST /api/tyrecontrol/scan-plate error:", e);
      res.status(500).json({ error: e?.message || "Error escaneando matrícula" });
    }
  }
);

/* =========================================================
   TYRECONTROL · FICHA TÉCNICA DEL VEHÍCULO
   Subida del documento (PDF o fotos de las páginas), OCR y
   cálculo de la configuración de ejes. La ficha del vehículo NO
   se toca aquí: esto solo deja los datos listos para revisar.
========================================================= */

const BUCKET_DOCS = SUPABASE_DOCS_BUCKET;
const fichaOcr = new OpenAiFichaTecnicaOcr();

/// URL firmada (el bucket es privado: la ficha lleva VIN y titular).
async function urlFirmadaDoc(storagePath: string, segundos = 3600): Promise<string | null> {
  const { data } = await supabase.storage.from(BUCKET_DOCS).createSignedUrl(storagePath, segundos);
  return data?.signedUrl ?? null;
}

/// Carga el vehículo con su empresa. OJO: no comprueba nada sobre el usuario;
/// eso lo hace quien llama, con `puedeOperarEnEmpresa` (escribir) o
/// `puedeVerEmpresaTcCtx` (leer) sobre el `empresa_id` que devuelve.
async function vehiculoDeUsuario(vehiculoId: string): Promise<{ id: string; empresa_id: string; matricula: string; bastidor: string | null; tipo_vehiculo_id: string | null } | null> {
  const { data } = await supabase
    .from("tc_vehiculos")
    .select("id, empresa_id, matricula, bastidor, tipo_vehiculo_id")
    .eq("id", vehiculoId)
    .maybeSingle();
  return (data as any) ?? null;
}

// Sube la ficha técnica (PDF o imágenes de las páginas). Varias páginas en
// una misma subida = un solo documento.
app.post(
  "/api/tyrecontrol/vehiculos/:id/ficha-tecnica",
  requireTyreControlPanelUser,
  upload.array("files", 12),
  async (req, res) => {
    try {
      const vehiculoId = String(req.params.id);
      const userId = (req as any).tyreControlUserId as string;
      const files = (req.files as Express.Multer.File[]) ?? [];
      if (!files.length) return res.status(400).json({ error: "No se recibió ningún archivo" });

      const veh = await vehiculoDeUsuario(vehiculoId);
      if (!veh) return res.status(404).json({ error: "Vehículo no encontrado" });
      if (!(await puedeOperarEnEmpresa({ userId }, veh.empresa_id))) {
        return res.status(403).json({ error: "No tienes permiso para cambiar los documentos de esta empresa" });
      }

      // Un mismo archivo subido dos veces no crea documentos duplicados.
      const hash = crypto.createHash("sha256");
      for (const f of files) hash.update(f.buffer);
      const sha = hash.digest("hex");

      const { data: yaExiste } = await supabase
        .from("tc_vehiculo_documentos")
        .select("id")
        .eq("vehiculo_id", vehiculoId)
        .eq("hash_sha256", sha)
        .maybeSingle();
      if (yaExiste) {
        return res.status(409).json({ error: "Este documento ya está subido", id: (yaExiste as any).id });
      }

      // Las páginas van juntas bajo una carpeta por documento.
      const carpeta = `${veh.empresa_id}/${vehiculoId}/${Date.now()}`;
      const rutas: string[] = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const ext = (f.originalname.split(".").pop() || "bin").toLowerCase();
        const ruta = `${carpeta}/p${String(i + 1).padStart(2, "0")}.${ext}`;
        const { error } = await supabase.storage
          .from(BUCKET_DOCS)
          .upload(ruta, f.buffer, { contentType: f.mimetype, upsert: false });
        if (error) throw new Error(error.message);
        rutas.push(ruta);
      }

      // El nuevo documento pasa a ser el vigente; el anterior se archiva.
      await supabase
        .from("tc_vehiculo_documentos")
        .update({ vigente: false })
        .eq("vehiculo_id", vehiculoId)
        .eq("tipo", "ficha_tecnica")
        .eq("vigente", true);

      const { data: doc, error: insErr } = await supabase
        .from("tc_vehiculo_documentos")
        .insert({
          vehiculo_id: vehiculoId,
          empresa_id: veh.empresa_id,
          tipo: "ficha_tecnica",
          storage_path: carpeta,
          nombre_original: files[0].originalname,
          mime_type: files[0].mimetype,
          paginas: files.length,
          tamano_bytes: files.reduce((s, f) => s + f.size, 0),
          hash_sha256: sha,
          ocr_estado: "pendiente",
          subido_por: userId,
        })
        .select("id, paginas, created_at")
        .single();
      if (insErr) throw new Error(insErr.message);

      res.json({ ok: true, documento: doc, paginas: rutas.length });
    } catch (e: any) {
      console.error("POST ficha-tecnica error:", e);
      res.status(500).json({ error: e?.message || "Error subiendo la ficha técnica" });
    }
  }
);

// Sube una ficha técnica SIN vehículo todavía: sirve para crear el vehículo
// directamente desde el documento (alta rápida). El documento queda "huérfano"
// (vehiculo_id null) hasta que /documentos/:id/aplicar lo enlaza al vehículo
// recién creado.
app.post(
  "/api/tyrecontrol/documentos/nueva-ficha",
  requireTyreControlPanelUser,
  upload.array("files", 12),
  async (req, res) => {
    try {
      const empresaId = String(req.body.empresaId || "");
      if (!empresaId) return res.status(400).json({ error: "Falta la empresa" });
      const userId = (req as any).tyreControlUserId as string;
      // La empresa llega en el cuerpo: sin esto se subía un documento a la de
      // cualquiera.
      if (!(await puedeOperarEnEmpresa({ userId }, empresaId))) {
        return res.status(403).json({ error: "No tienes permiso para cambiar los documentos de esta empresa" });
      }
      const files = (req.files as Express.Multer.File[]) ?? [];
      if (!files.length) return res.status(400).json({ error: "No se recibió ningún archivo" });

      const hash = crypto.createHash("sha256");
      for (const f of files) hash.update(f.buffer);
      const sha = hash.digest("hex");

      const carpeta = `${empresaId}/nuevo/${Date.now()}`;
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const ext = (f.originalname.split(".").pop() || "bin").toLowerCase();
        const ruta = `${carpeta}/p${String(i + 1).padStart(2, "0")}.${ext}`;
        const { error } = await supabase.storage
          .from(BUCKET_DOCS)
          .upload(ruta, f.buffer, { contentType: f.mimetype, upsert: false });
        if (error) throw new Error(error.message);
      }

      const { data: doc, error: insErr } = await supabase
        .from("tc_vehiculo_documentos")
        .insert({
          vehiculo_id: null,
          empresa_id: empresaId,
          tipo: "ficha_tecnica",
          storage_path: carpeta,
          nombre_original: files[0].originalname,
          mime_type: files[0].mimetype,
          paginas: files.length,
          tamano_bytes: files.reduce((s, f) => s + f.size, 0),
          hash_sha256: sha,
          ocr_estado: "pendiente",
          subido_por: userId,
        })
        .select("id, paginas, created_at")
        .single();
      if (insErr) throw new Error(insErr.message);

      res.json({ ok: true, documento: doc });
    } catch (e: any) {
      console.error("POST documentos/nueva-ficha error:", e);
      res.status(500).json({ error: e?.message || "Error subiendo la ficha técnica" });
    }
  }
);

// Procesa el OCR del documento y devuelve los datos detectados SIN aplicarlos.
app.post(
  "/api/tyrecontrol/documentos/:id/ocr",
  requireTyreControlPanelUser,
  async (req, res) => {
    const docId = String(req.params.id);
    try {
      const { data: doc } = await supabase
        .from("tc_vehiculo_documentos")
        .select("id, vehiculo_id, empresa_id, storage_path, mime_type, paginas")
        .eq("id", docId)
        .maybeSingle();
      if (!doc) return res.status(404).json({ error: "Documento no encontrado" });
      // Leerlo con la IA cuesta dinero y escribe el resultado en el documento.
      if (!(await puedeOperarEnEmpresa({ userId: (req as any).tyreControlUserId }, String((doc as any).empresa_id ?? "")))) {
        return res.status(403).json({ error: "No tienes permiso para cambiar los documentos de esta empresa" });
      }

      // Documento "huérfano" (subido para crear el vehículo directamente):
      // aún no hay vehículo con el que comparar ni tipo que sugiera la
      // configuración, se sigue igual pero sin esas comprobaciones.
      const vehiculoIdDoc = (doc as any).vehiculo_id as string | null;
      const veh = vehiculoIdDoc ? await vehiculoDeUsuario(vehiculoIdDoc) : null;
      if (vehiculoIdDoc && !veh) return res.status(404).json({ error: "Vehículo no encontrado" });

      await supabase.from("tc_vehiculo_documentos")
        .update({ ocr_estado: "procesando", ocr_error: null }).eq("id", docId);

      // Páginas del documento → entradas para el modelo de visión.
      const { data: lista } = await supabase.storage
        .from(BUCKET_DOCS).list((doc as any).storage_path, { limit: 50, sortBy: { column: "name", order: "asc" } });
      const archivos = (lista ?? []).filter((f) => f.name && !f.name.startsWith("."));
      if (!archivos.length) throw new Error("No se han podido leer las páginas del documento");

      // El modelo lee imágenes, no PDF: si se subió un PDF se rasteriza aquí
      // (mupdf, sin dependencias del sistema) y cada página pasa como imagen.
      const esPdf = archivos.some((f) => f.name.toLowerCase().endsWith(".pdf"));
      const urls: string[] = [];
      if (esPdf) {
        const nombrePdf = archivos.find((f) => f.name.toLowerCase().endsWith(".pdf"))!.name;
        const { data: descarga, error: dlErr } = await supabase.storage
          .from(BUCKET_DOCS).download(`${(doc as any).storage_path}/${nombrePdf}`);
        if (dlErr || !descarga) throw new Error(dlErr?.message || "No se pudo descargar el PDF");
        const buffer = Buffer.from(await descarga.arrayBuffer());

        let paginas;
        try {
          paginas = rasterizarPdf(buffer);
        } catch (e: any) {
          await supabase.from("tc_vehiculo_documentos")
            .update({ ocr_estado: "error", ocr_error: `PDF ilegible: ${e?.message}` }).eq("id", docId);
          return res.status(422).json({
            error: "No se ha podido leer el PDF (puede estar corrupto o protegido). Prueba a fotografiar las páginas desde la tablet.",
          });
        }
        for (const p of paginas) urls.push(`data:image/png;base64,${p.png.toString("base64")}`);
        await supabase.from("tc_vehiculo_documentos")
          .update({ paginas: paginas.length }).eq("id", docId);
      } else {
        for (const f of archivos) {
          const u = await urlFirmadaDoc(`${(doc as any).storage_path}/${f.name}`);
          if (u) urls.push(u);
        }
      }
      if (!urls.length) throw new Error("No se han podido leer las páginas del documento");

      const resultado = await fichaOcr.extraer(urls);

      // Configuración de ejes: se CALCULA contando neumáticos por eje, nunca
      // se copia la nomenclatura del fabricante.
      const { data: tipo } = veh?.tipo_vehiculo_id
        ? await supabase.from("tc_tipos_vehiculo").select("nombre").eq("id", veh.tipo_vehiculo_id).maybeSingle()
        : { data: null as any };
      const calc = calcularConfiguracion(resultado, (tipo as any)?.nombre ?? null);
      const avisos = avisosCoherencia(calc);

      // Aviso bloqueante si el documento no es de este vehículo (no aplica
      // si aún no hay vehículo: se está creando uno nuevo a partir de esto).
      const campo = (clave: string) =>
        resultado.campos.find((c) => (c.clave ?? "").toLowerCase() === clave)?.valor?.trim() ?? null;
      const norm = (s: string | null) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const vinDoc = campo("vin"), matriculaDoc = campo("matricula");
      const bloqueos: string[] = [];
      if (veh) {
        if (vinDoc && veh.bastidor && norm(vinDoc) !== norm(veh.bastidor)) {
          bloqueos.push(`El bastidor de la ficha (${vinDoc}) no coincide con el del vehículo (${veh.bastidor}).`);
        }
        if (matriculaDoc && norm(matriculaDoc) !== norm(veh.matricula)) {
          bloqueos.push(`La matrícula de la ficha (${matriculaDoc}) no coincide con la del vehículo (${veh.matricula}).`);
        }
      }

      // ¿Existe ya esa configuración en el catálogo?
      let configExiste = false;
      if (calc.configuracion) {
        const { data: cfg } = await supabase.from("tc_config_ejes")
          .select("id").eq("nombre", calc.configuracion).maybeSingle();
        configExiste = !!cfg;
      }

      await supabase.from("tc_vehiculo_documentos").update({
        ocr_estado: "ok",
        ocr_confianza: resultado.confianza,
        ocr_datos: { ...resultado, configuracion: calc },
      }).eq("id", docId);

      res.json({
        ok: true,
        campos: resultado.campos,
        ejes: calc.ejes,
        configuracion: calc.configuracion,
        configuracionPendiente: calc.motivoPendiente ?? null,
        configuracionExisteEnCatalogo: configExiste,
        configuracionConvencional: calc.configuracionConvencional,
        observaciones: resultado.observaciones,
        confianza: resultado.confianza,
        avisos,
        bloqueos,
      });
    } catch (e: any) {
      console.error("POST documentos/:id/ocr error:", e);
      await supabase.from("tc_vehiculo_documentos")
        .update({ ocr_estado: "error", ocr_error: String(e?.message ?? e) }).eq("id", docId);
      res.status(500).json({ error: e?.message || "Error procesando el documento" });
    }
  }
);

// Aplica los cambios YA REVISADOS por el técnico. Nunca se aplica nada que
// no haya pasado por la pantalla de revisión: aquí solo llega lo aceptado.
app.post("/api/tyrecontrol/documentos/:id/aplicar", requireTyreControlPanelUser, async (req, res) => {
  try {
    const docId = String(req.params.id);
    const userId = (req as any).tyreControlUserId as string;
    const { campos, ejes, configuracion, configuracionConvencional, atributos, vehiculoId: vehiculoIdNuevo } = req.body ?? {};

    const { data: doc } = await supabase
      .from("tc_vehiculo_documentos").select("id, vehiculo_id, empresa_id").eq("id", docId).maybeSingle();
    if (!doc) return res.status(404).json({ error: "Documento no encontrado" });
    if (!(await puedeOperarEnEmpresa({ userId }, String((doc as any).empresa_id ?? "")))) {
      return res.status(403).json({ error: "No tienes permiso para cambiar los documentos de esta empresa" });
    }

    // Documento huérfano (alta directa desde ficha): el vehículo se acaba de
    // crear y llega en el cuerpo de la petición; aquí se enlaza documento↔vehículo.
    let vehiculoId = (doc as any).vehiculo_id as string | null;
    const eraHuerfano = !vehiculoId;
    if (!vehiculoId) {
      if (!vehiculoIdNuevo) return res.status(400).json({ error: "Falta el vehículo al que aplicar la ficha" });
      vehiculoId = String(vehiculoIdNuevo);
    }

    const veh = await vehiculoDeUsuario(vehiculoId);
    if (!veh) return res.status(404).json({ error: "Vehículo no encontrado" });
    if (veh.empresa_id !== (doc as any).empresa_id) {
      return res.status(403).json({ error: "El vehículo no pertenece a la empresa del documento" });
    }

    const aplicado: string[] = [];

    // 1) Campos del vehículo aceptados: cada clave del catálogo tiene su
    //    columna propia y tipada (texto, entero, numérico o fecha) — no se
    //    guarda como texto libre salvo lo que quede fuera del catálogo.
    // La ficha tecnica vive en tc_vehiculo_atributos_tecnicos. Aqui solo
    // quedan los campos que son columna del vehiculo porque son su identidad
    // operativa (los usan listas, montajes, informes y la APK).
    const COLUMNAS_TEXTO: Record<string, string> = {
      marca: "marca", modelo: "modelo", vin: "bastidor", bastidor: "bastidor",
    };
    const COLUMNAS_ENTERO: Record<string, string> = {};
    const COLUMNAS_NUMERICO: Record<string, string> = {};
    const COLUMNAS_FECHA: Record<string, string> = {
      fecha_primera_matriculacion: "fecha_matriculacion",
    };
    // "25/10/2017" → "2017-10-25". Una fecha en formato no ISO rompe el
    // guardado (columna date de Postgres): mejor no aplicarla que romperlo.
    const fechaIso = (v: string): string | null => {
      const s = v.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
      return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
    };
    // De un valor como "315/70R22.5" o "18.500 kg" se queda solo con el
    // primer número: si no hay un número reconocible, no se aplica.
    const numero = (v: string): number | null => {
      const m = String(v).replace(",", ".").match(/-?\d+(\.\d+)?/);
      return m ? Number(m[0]) : null;
    };
    const patch: Record<string, any> = {};
    for (const [clave, valor] of Object.entries(campos ?? {})) {
      if (valor == null || String(valor).trim() === "") continue;
      const texto = String(valor).trim();
      if (COLUMNAS_TEXTO[clave]) patch[COLUMNAS_TEXTO[clave]] = texto;
      else if (COLUMNAS_ENTERO[clave]) { const n = numero(texto); if (n != null) patch[COLUMNAS_ENTERO[clave]] = Math.round(n); }
      else if (COLUMNAS_NUMERICO[clave]) { const n = numero(texto); if (n != null) patch[COLUMNAS_NUMERICO[clave]] = n; }
      else if (COLUMNAS_FECHA[clave]) { const iso = fechaIso(texto); if (iso) patch[COLUMNAS_FECHA[clave]] = iso; }
    }
    if (configuracionConvencional) {
      patch.config_convencional = String(configuracionConvencional).trim();
      patch.config_convencional_origen = "documento";
    }

    // 2) Configuración de ejes: se busca en el catálogo; si no existe, se crea
    //    con la nomenclatura de TyreControl (neumáticos por eje).
    if (configuracion) {
      const nombre = String(configuracion).trim();
      let { data: cfg } = await supabase
        .from("tc_config_ejes").select("id").eq("nombre", nombre).maybeSingle();
      if (!cfg) {
        const { data: creada, error } = await supabase.from("tc_config_ejes")
          .insert({ nombre, descripcion: `Detectada de ficha técnica (${nombre})` })
          .select("id").single();
        if (error) throw new Error(error.message);
        cfg = creada as any;
        aplicado.push(`configuración ${nombre} creada en el catálogo`);
      }
      patch.config_ejes_id = (cfg as any).id;
      aplicado.push(`configuración ${nombre}`);
    }

    if (Object.keys(patch).length) {
      const { error } = await supabase.from("tc_vehiculos").update(patch).eq("id", vehiculoId);
      if (error) throw new Error(error.message);
      aplicado.push(`${Object.keys(patch).length} campo(s) del vehículo`);
    }

    // 3) Ejes: un registro por eje, con sus neumáticos y atributos.
    if (Array.isArray(ejes) && ejes.length) {
      for (const e of ejes) {
        const fila = {
          vehiculo_id: vehiculoId,
          eje: Number(e.posicion),
          ruedas: e.ruedas != null ? Number(e.ruedas) : null,
          directriz: e.directriz === true,
          motriz: e.motriz === true,
          elevable: e.elevable === true,
        };
        const { error } = await supabase
          .from("tc_vehiculo_ejes").upsert(fila, { onConflict: "vehiculo_id,eje" });
        if (error) throw new Error(error.message);
      }
      aplicado.push(`${ejes.length} eje(s)`);
    }

    // 4) Valores de la ficha técnica ITV. Esta tabla es la fuente de la
    //    verdad del módulo: un código solo existe aquí si trae dato real,
    //    enlazado al maestro y con el valor normalizado por su tipo.
    //    Todo cambio deja rastro en el historial.
    const ignorados: string[] = [];
    if (Array.isArray(atributos) && atributos.length) {
      const { data: catalogoRows } = await supabase
        .from("tc_cat_campos_ficha_tecnica")
        .select("id, clave, codigo, descripcion, unidad, tipo_dato, activo");
      const porClave = new Map((catalogoRows ?? []).map((c: any) => [c.clave, c]));
      const porCodigo = new Map((catalogoRows ?? [])
        .filter((c: any) => c.codigo)
        .map((c: any) => [String(c.codigo).toUpperCase().trim(), c]));

      const { data: previosRows } = await supabase
        .from("tc_vehiculo_atributos_tecnicos")
        .select("id, campo_ficha_id, valor_bruto, unidad")
        .eq("vehiculo_id", vehiculoId);
      const previoPorCampo = new Map((previosRows ?? [])
        .filter((p: any) => p.campo_ficha_id)
        .map((p: any) => [p.campo_ficha_id as string, p]));

      let guardados = 0;
      for (const a of atributos as any[]) {
        // Regla dura: nada vacío, ni guiones, ni "N/A". El cero sí entra.
        if (!hasRealValue(a?.valor)) { continue; }
        const cat = (a.clave ? porClave.get(a.clave) : null)
          ?? (a.codigo_origen ? porCodigo.get(String(a.codigo_origen).toUpperCase().trim()) : null);
        // Un código que no está en el maestro NO se guarda solo: se
        // devuelve para que alguien decida si merece una definición.
        if (!cat || cat.activo === false) {
          ignorados.push(String(a.codigo_origen ?? a.clave ?? a.etiqueta_origen ?? "?"));
          continue;
        }

        const n = normalizarValor(String(a.valor), cat.tipo_dato, cat.unidad);
        const previo = previoPorCampo.get(cat.id);
        const fila: Record<string, unknown> = {
          vehiculo_id: vehiculoId,
          documento_id: docId,
          campo_ficha_id: cat.id,
          codigo_origen: cat.codigo ?? a.codigo_origen ?? null,
          etiqueta_origen: cat.descripcion ?? a.etiqueta_origen ?? null,
          clave_normalizada: cat.clave,
          valor_bruto: String(a.valor).trim(),
          valor_normalizado: n.texto,
          valor_json: n.json,
          valor_numero: n.numero,
          valor_fecha: n.fecha,
          valor_booleano: n.booleano,
          tipo_valor: cat.tipo_dato,
          unidad: cat.unidad ?? a.unidad ?? null,
          confianza: a.confianza ?? null,
          estado: "validado",
          origen: "ocr",
          verificado_manualmente: true, // el usuario lo ha confirmado en la revisión
          pagina: a.pagina ?? null,
          validado_por: userId,
          validado_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };

        const { error } = previo
          ? await supabase.from("tc_vehiculo_atributos_tecnicos").update(fila).eq("id", previo.id)
          : await supabase.from("tc_vehiculo_atributos_tecnicos").insert(fila);
        if (error) throw new Error(error.message);

        await supabase.from("tc_vehiculo_ficha_historial").insert({
          atributo_id: previo?.id ?? null,
          vehiculo_id: vehiculoId,
          campo_ficha_id: cat.id,
          valor_anterior: previo ? { valor: previo.valor_bruto, unidad: previo.unidad } : null,
          valor_nuevo: { valor: fila.valor_bruto, unidad: fila.unidad },
          motivo_cambio: "ocr",
          cambiado_por: userId,
          documento_id: docId,
        });
        guardados++;
      }
      if (guardados) aplicado.push(`${guardados} dato(s) de ficha técnica`);
    }

    // Enlaza el documento huérfano con el vehículo recién creado.
    if (eraHuerfano) {
      await supabase.from("tc_vehiculo_documentos")
        .update({ vehiculo_id: vehiculoId, vigente: true }).eq("id", docId);
    }

    res.json({ ok: true, aplicado, ignorados });
  } catch (e: any) {
    console.error("POST documentos/:id/aplicar error:", e);
    res.status(500).json({ error: e?.message || "Error aplicando los cambios" });
  }
});

// Documentos de un vehículo (con URL firmada de la primera página).
// Crea las posiciones de neumático que le faltan a un tipo de vehículo a
// partir de su configuración de ejes ("2x4x2" = 3 ejes con 2, 4 y 2 ruedas).
// Es un cálculo, no una estimación: no interviene ningún modelo de IA.
// Idempotente: solo añade los códigos que aún no existen, nunca borra.
app.post("/api/tyrecontrol/tipos/:id/generar-posiciones", requireTyreControlPanelUser, async (req, res) => {
  try {
    // Los tipos de vehículo son de todas las empresas a la vez.
    if ((req as any).tyreControlSoloConsulta) {
      return res.status(403).json({ error: "Tu usuario es de consulta: no puede cambiar los tipos de vehículo" });
    }
    const tipoId = String(req.params.id);
    const { data: tipo } = await supabase
      .from("tc_tipos_vehiculo").select("id, nombre, configuracion_ejes").eq("id", tipoId).maybeSingle();
    if (!tipo) return res.status(404).json({ error: "Tipo de vehículo no encontrado" });

    const generadas = generarPosiciones((tipo as any).configuracion_ejes);
    if (!generadas.length) {
      return res.status(422).json({
        error: `El tipo "${(tipo as any).nombre}" no tiene una configuración de ejes válida (${(tipo as any).configuracion_ejes ?? "vacía"}). Indícala primero en Configuración.`,
      });
    }

    const { data: existentes } = await supabase
      .from("tc_posiciones_vehiculo").select("codigo_posicion").eq("tipo_vehiculo_id", tipoId);
    const ya = new Set(((existentes ?? []) as any[]).map((p) => p.codigo_posicion));

    const nuevas = generadas.filter((p) => !ya.has(p.codigo_posicion));
    if (nuevas.length) {
      const { error } = await supabase.from("tc_posiciones_vehiculo")
        .insert(nuevas.map((p) => ({ ...p, tipo_vehiculo_id: tipoId, activo: true })));
      if (error) throw new Error(error.message);
    }

    /*
     * Quitar del plano lo que la configuración NO contempla.
     *
     * Solo si lo piden expresamente (`corregir`). El caso que lo motiva es un
     * autobús 2x4x2 cuyo plano tenía cuatro ruedas en el tercer eje: el
     * generador estaba bien, pero las posiciones se crearon una vez y nadie
     * las volvía a mirar, así que el error se quedaba puesto para siempre.
     *
     * Se DESACTIVAN, no se borran, y nunca las que tienen un neumático
     * montado: detrás de una posición hay montajes, revisiones y operaciones,
     * y borrarla se lleva por delante el histórico del neumático. Una posición
     * ocupada se deja como está y se devuelve en `bloqueadas` para que la
     * pantalla pida desmontar primero.
     */
    let desactivadas = 0;
    let bloqueadas: string[] = [];
    if (req.body?.corregir === true) {
      const esperados = new Set(generadas.map((p) => p.codigo_posicion));
      const { data: activas } = await supabase
        .from("tc_posiciones_vehiculo").select("id, codigo_posicion")
        .eq("tipo_vehiculo_id", tipoId).eq("activo", true);
      const sobrantes = ((activas ?? []) as any[]).filter((p) => !esperados.has(p.codigo_posicion));

      if (sobrantes.length) {
        const { data: ocupadas } = await supabase
          .from("tc_montajes_actuales").select("posicion_id")
          .in("posicion_id", sobrantes.map((p) => p.id));
        const conNeumatico = new Set(((ocupadas ?? []) as any[]).map((m) => m.posicion_id));

        const libres = sobrantes.filter((p) => !conNeumatico.has(p.id));
        bloqueadas = sobrantes.filter((p) => conNeumatico.has(p.id)).map((p) => p.codigo_posicion);

        if (libres.length) {
          const { error } = await supabase.from("tc_posiciones_vehiculo")
            .update({ activo: false }).in("id", libres.map((p) => p.id));
          if (error) throw new Error(error.message);
          desactivadas = libres.length;
        }
      }
    }

    res.json({
      ok: true,
      creadas: nuevas.length,
      total: generadas.length,
      yaExistian: generadas.length - nuevas.length,
      desactivadas,
      bloqueadas,
    });
  } catch (e: any) {
    console.error("POST tipos/:id/generar-posiciones error:", e);
    res.status(500).json({ error: e?.message || "Error generando las posiciones" });
  }
});

/**
 * ¿Cuadra el plano de un tipo con su configuración de ejes?
 *
 * Solo lee. La ficha del vehículo lo usa para avisar cuando el plano tiene más
 * o menos ruedas de las que dice la configuración, en vez de que se descubra
 * mirando el dibujo.
 */
app.get("/api/tyrecontrol/tipos/:id/plano", requireTyreControlPanelUser, async (req, res) => {
  try {
    const tipoId = String(req.params.id);
    const { data: tipo } = await supabase
      .from("tc_tipos_vehiculo").select("id, nombre, configuracion_ejes").eq("id", tipoId).maybeSingle();
    if (!tipo) return res.status(404).json({ error: "Tipo de vehículo no encontrado" });

    const { data: activas } = await supabase
      .from("tc_posiciones_vehiculo").select("codigo_posicion")
      .eq("tipo_vehiculo_id", tipoId).eq("activo", true);

    res.json({
      tipoId,
      tipo: (tipo as any).nombre,
      ...cotejarPlano((tipo as any).configuracion_ejes, ((activas ?? []) as any[]).map((p) => p.codigo_posicion)),
    });
  } catch (e: any) {
    console.error("GET tipos/:id/plano error:", e);
    res.status(500).json({ error: e?.message || "Error comprobando el plano" });
  }
});

app.get("/api/tyrecontrol/vehiculos/:id/documentos", requireTyreControlPanelUser, async (req, res) => {
  try {
    // Devuelve enlaces firmados a fichas con bastidor y titular: solo a quien
    // puede ver la empresa del vehículo. Un cliente ve las de los suyos.
    const vehDocs = await vehiculoDeUsuario(String(req.params.id));
    if (!vehDocs) return res.status(404).json({ error: "Vehículo no encontrado" });
    if (!(await puedeVerEmpresaTcCtx({ userId: (req as any).tyreControlUserId }, vehDocs.empresa_id))) {
      return res.status(403).json({ error: "No tienes acceso a los documentos de este vehículo" });
    }
    const { data, error } = await supabase
      .from("tc_vehiculo_documentos")
      .select("id, tipo, nombre_original, paginas, tamano_bytes, fecha_emision, ocr_estado, ocr_confianza, version, vigente, created_at, storage_path")
      .eq("vehiculo_id", String(req.params.id))
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);

    const docs = [];
    for (const d of (data ?? []) as any[]) {
      const { data: lista } = await supabase.storage
        .from(BUCKET_DOCS).list(d.storage_path, { limit: 1, sortBy: { column: "name", order: "asc" } });
      const primera = (lista ?? [])[0]?.name;
      docs.push({
        ...d,
        url: primera ? await urlFirmadaDoc(`${d.storage_path}/${primera}`) : null,
      });
    }
    res.json(docs);
  } catch (e: any) {
    console.error("GET vehiculos/:id/documentos error:", e);
    res.status(500).json({ error: e?.message || "Error listando documentos" });
  }
});

// KPIs / Dashboard de dirección
app.get("/api/dashboard/kpis", requireAdminRole, async (req, res) => {
  try {
    const days = Math.max(1, Math.min(365, Number(req.query.days) || 30));
    const now = Date.now();
    const cutoff = now - days * 86400000;
    const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
    const ms7 = now - 7 * 86400000;

    const a = await db.query(
      `SELECT * FROM roadside_assistances WHERE "createdAtMs" >= $1 ORDER BY "createdAtMs" DESC LIMIT 5000`,
      [cutoff]
    );
    const rows = a.rows.map(normalizeRoadsideAssistanceRow);

    const CLOSED = new Set(["llegada_taller", "cancelada", "redirigida"]);
    const avg = (vals: number[]) => vals.length ? Math.round(vals.reduce((s, v) => s + v, 0) / vals.length) : 0;
    const diffMin = (x?: number | null, y?: number | null) =>
      x && y ? Math.round(Math.abs(y - x) / 60000) : null;

    const tiemposSalidaPunto: number[] = [];
    const tiemposPuntoFin: number[] = [];
    const porTecnico = new Map<string, { total: number; finalizadas: number }>();
    let hoy = 0, semana = 0;

    for (const r of rows as any[]) {
      if (r.createdAtMs >= startToday.getTime()) hoy++;
      if (r.createdAtMs >= ms7) semana++;
      const t1 = diffMin(r.departedAtMs, r.arrivedAtPointMs); if (t1 != null) tiemposSalidaPunto.push(t1);
      const t2 = diffMin(r.arrivedAtPointMs, r.finishedAtMs); if (t2 != null) tiemposPuntoFin.push(t2);
      const tech = r.assignedTechName || "Sin asignar";
      const e = porTecnico.get(tech) ?? { total: 0, finalizadas: 0 };
      e.total++;
      if (r.status === "llegada_taller") e.finalizadas++;
      porTecnico.set(tech, e);
    }

    // Estado actual (no del periodo): conteo de activas por estado
    const estadoActual = await db.query(
      `SELECT status, COUNT(*)::int AS n FROM roadside_assistances
       WHERE status NOT IN ('llegada_taller','cancelada','redirigida') GROUP BY status`
    );

    // OTF
    const otf = await db.query(
      `SELECT COUNT(*) FILTER (WHERE status IN ('planificada','en_curso'))::int AS activas,
              COUNT(*)::int AS total FROM otf`
    );
    const otfTrab = await db.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status IN ('finalizado','no_realizado'))::int AS hechos
       FROM otf_trabajos t JOIN otf o ON o.id = t."otfId" WHERE o.status IN ('planificada','en_curso')`
    );

    res.json({
      dias: days,
      asistencias: {
        periodo: rows.length,
        hoy,
        semana,
        cerradasPeriodo: rows.filter((r: any) => r.status === "llegada_taller").length,
        canceladasPeriodo: rows.filter((r: any) => r.status === "cancelada").length,
      },
      estadoActual: estadoActual.rows.reduce((acc: any, r: any) => { acc[r.status] = r.n; return acc; }, {}),
      tiempos: {
        salidaPuntoMin: avg(tiemposSalidaPunto),
        puntoFinMin: avg(tiemposPuntoFin),
      },
      porTecnico: Array.from(porTecnico.entries())
        .map(([tech, v]) => ({ tech, ...v }))
        .sort((x, y) => y.total - x.total),
      otf: {
        activas: otf.rows[0]?.activas ?? 0,
        total: otf.rows[0]?.total ?? 0,
        trabajos: otfTrab.rows[0]?.total ?? 0,
        trabajosHechos: otfTrab.rows[0]?.hechos ?? 0,
      },
    });
  } catch (e) {
    console.error("GET /api/dashboard/kpis error:", e);
    res.status(500).json({ error: "Error calculando KPIs" });
  }
});

// Historial completo de un vehículo por matrícula (asistencias + trabajos OTF)
app.get("/api/vehiculo-historial", requireAdminRole, async (req, res) => {
  try {
    const raw = String(req.query.plate ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!raw || raw.length < 4) return res.status(400).json({ error: "Matrícula no válida" });
    const norm = `UPPER(REPLACE(REPLACE(COALESCE(%COL%,''),' ',''),'-','')) = $1`;

    // Asistencias (por matrícula del camión o del remolque)
    const asis = await db.query(
      `SELECT * FROM roadside_assistances
       WHERE ${norm.replace("%COL%", "plate")} OR ${norm.replace("%COL%", '"plateRemolque"')}
       ORDER BY "createdAtMs" DESC LIMIT 200`,
      [raw]
    );
    const asistencias = asis.rows.map(normalizeRoadsideAssistanceRow);

    // Trabajos de OTF
    const trab = await db.query(
      `SELECT t.*, o."clientName", o."baseName", o."fechaProgramadaMs", o."createdAtMs" AS otf_created
       FROM otf_trabajos t JOIN otf o ON o.id = t."otfId"
       WHERE ${norm.replace("%COL%", "t.plate")} OR ${norm.replace("%COL%", 't."plateRemolque"')}
       ORDER BY t."createdAtMs" DESC LIMIT 200`,
      [raw]
    );
    const trabajosOtf = trab.rows.map((r: any) => ({
      ...normalizeOtfTrabajo(r),
      clientName: r.clientName ?? null,
      baseName: r.baseName ?? null,
      fecha: r.otf_created != null ? Number(r.otf_created) : null,
    }));

    // Clientes asociados
    const clientes = Array.from(new Set([
      ...asistencias.map((a: any) => a.customerName).filter(Boolean),
      ...trabajosOtf.map((t: any) => t.clientName).filter(Boolean),
    ]));

    // Incidencias repetidas: ≥2 asistencias en los últimos 90 días
    const hace90 = Date.now() - 90 * 24 * 60 * 60 * 1000;
    const recientes = asistencias.filter((a: any) => (a.createdAtMs ?? 0) >= hace90).length;
    const alerta = recientes >= 2 ? `⚠️ ${recientes} intervenciones en los últimos 90 días` : null;

    res.json({
      plate: raw,
      resumen: {
        totalAsistencias: asistencias.length,
        totalTrabajosOtf: trabajosOtf.length,
        clientes,
        ultimaMs: asistencias[0]?.createdAtMs ?? trabajosOtf[0]?.fecha ?? null,
      },
      alerta,
      asistencias,
      trabajosOtf,
    });
  } catch (e) {
    console.error("GET /api/vehiculo-historial error:", e);
    res.status(500).json({ error: "Error obteniendo historial" });
  }
});

/* =========================================================
   SEA ADMINISTRACIÓN — analizar imagen de impagado (devolución
   de recibo bancario) y extraer datos para crear el recobro
========================================================= */
/*
 * Estos dos análisis de imagen no tenían NINGÚN middleware: cualquiera desde
 * internet subía ocho imágenes de diez megas y el servidor las mandaba al
 * modelo de visión con cargo a nuestra cuenta de OpenAI. Además procesaban
 * datos personales (NIF, teléfonos, correos de clientes) sin que nadie se
 * hubiera identificado. Se protegen con la sesión unificada y la licencia del
 * módulo, igual que `/api/payments/create-deposit`, que es de la misma casa.
 */
app.post(
  "/api/administracion/analizar-impagado",
  authenticate,
  requireModule("administracion"),
  upload.single("imagen"),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ success: false, message: "No se recibió ninguna imagen." });
      }
      if (!req.file.mimetype.startsWith("image/")) {
        return res.status(400).json({ success: false, message: "El archivo debe ser una imagen." });
      }

      const base64 = req.file.buffer.toString("base64");
      const dataUrl = `data:${req.file.mimetype};base64,${base64}`;

      const systemPrompt = `Eres un extractor de datos de administración de un taller.
Recibirás la imagen de un aviso de devolución de recibo bancario o de facturas pendientes
(normalmente un email del banco o de contabilidad con campos como CLIENTE, FACTURA,
VENCIMIENTO, NOMINAL, GASTOS, TOTAL). El aviso puede contener UNA o VARIAS partidas
(varias facturas/recibos en una tabla).

Responde SOLO con JSON válido, sin markdown, con esta estructura exacta:
{
  "clienteCodigo": string | null,      // código numérico del cliente si aparece (ej. "100506")
  "clienteNombre": string | null,      // razón social (ej. "DENIS EXPRESS CARGO, S.L.")
  "fechaContabilizacion": string | null, // FECHA CONTABILIZACIÓN del aviso en ISO yyyy-mm-dd
  "confianza": "alta" | "media" | "baja",
  "partidas": [                        // UNA entrada por cada factura/recibo del aviso
    {
      "numeroFactura": string | null,      // número de la factura o recibo (ej. "0000001535")
      "vencimiento": string | null,        // fecha de vencimiento en formato ISO yyyy-mm-dd
      "numeroVencimiento": string | null,  // si la factura está partida en varios vencimientos, cuál es (ej. "2/3"); null si no aparece
      "fechaFactura": string | null,       // fecha de emisión de la factura en ISO yyyy-mm-dd; SOLO si aparece explícitamente como fecha de factura (no confundir con la contabilización)
      "nominal": number | null,            // importe nominal en euros
      "gastos": number | null,             // gastos de devolución en euros
      "total": number | null               // importe total de ESTA partida (nominal + gastos)
    }
  ]
}

Reglas:
- Si el aviso tiene una tabla con varias facturas, devuelve una partida por fila (no las sumes en una sola).
- El "Total" general del aviso (suma de todas las partidas) NO es una partida: ignóralo.
- Fechas tipo "30.06.26" o "2.07.26" son dd.mm.aa → conviértelas a ISO (2026-06-30, 2026-07-02).
- Importes en formato español "1.997,32" → 1997.32 (número, punto decimal).
- Si el total de una partida no aparece pero sí nominal y gastos, calcula total = nominal + gastos.
- Devuelve null en cualquier campo que no puedas leer con claridad.`;

      const rIa = await pedirIA({
        operacion: "administracion.analizar-impagado",
        proposito: "documento",
        prompt: `${systemPrompt}\n\nExtrae los datos del impagado de esta imagen:`,
        imagenes: [{ url: dataUrl }],
        temperatura: 0,
        maxTokens: 4000,
      });

      const raw = rIa.texto || "{}";
      const jsonTexto = limpiarJsonOpenAI(raw);

      let datos: any;
      try {
        datos = JSON.parse(jsonTexto);
      } catch {
        console.error("analizar-impagado: respuesta no parseable:", raw);
        return res.status(422).json({ success: false, message: "No se pudieron extraer datos de la imagen." });
      }

      // Normalizar: partidas siempre como array, y la primera aplanada en el
      // nivel superior por compatibilidad con el formato antiguo de un solo recobro.
      const partidas = Array.isArray(datos?.partidas) && datos.partidas.length
        ? datos.partidas
        : [{
            numeroFactura: datos?.numeroFactura ?? null,
            vencimiento: datos?.vencimiento ?? null,
            numeroVencimiento: datos?.numeroVencimiento ?? null,
            fechaFactura: datos?.fechaFactura ?? null,
            nominal: datos?.nominal ?? null,
            gastos: datos?.gastos ?? null,
            total: datos?.total ?? null,
          }];
      datos = { ...datos, partidas, ...partidas[0] };

      return res.json({ success: true, datos });
    } catch (error) {
      console.error("Error en /api/administracion/analizar-impagado:", error);
      return res.status(500).json({ success: false, message: "Error analizando la imagen." });
    }
  }
);

/* =========================================================
   SEA ADMINISTRACIÓN — analizar captura de ficha de cliente
   (ERP GENES u otro) y extraer datos para el alta de cliente
========================================================= */
app.post(
  "/api/administracion/analizar-cliente",
  authenticate,
  requireModule("administracion"),
  upload.array("imagenes", 8),
  async (req, res) => {
    try {
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (!files.length) {
        return res.status(400).json({ success: false, message: "No se recibió ninguna imagen." });
      }
      if (files.some((f) => !f.mimetype.startsWith("image/"))) {
        return res.status(400).json({ success: false, message: "Todos los archivos deben ser imágenes." });
      }

      const dataUrls = files.map((f) => `data:${f.mimetype};base64,${f.buffer.toString("base64")}`);

      const systemPrompt = `Eres un extractor de datos de administración de un taller.
Recibirás UNA O VARIAS capturas de la MISMA ficha de cliente de un ERP (normalmente CEINOR GENES):
pueden ser distintas pestañas de la misma ficha ("Datos Generales", "Delegaciones", "Forma de Pago",
"Observ. y Coment."...). Combina la información de TODAS las capturas en un único cliente.
Campos habituales: "Código Cliente", "Nombre Comercial", "Nombre Fiscal", "Nº Documento" (NIF/CIF),
"Email Envio Docs", teléfonos, delegaciones con dirección y contactos.

Responde SOLO con JSON válido, sin markdown, con esta estructura exacta:
{
  "codigo": string | null,           // Código Cliente (ej. "100506")
  "nombre": string | null,           // Nombre fiscal o comercial (ej. "DENIS EXPRESS CARGO, S.L.")
  "nif": string | null,              // Nº Documento / NIF / CIF (ej. "B56809189")
  "telefono": string | null,         // teléfono principal o del contacto
  "email": string | null,            // email (ej. de "Email Envio Docs"), en minúsculas
  "contacto": string | null,         // nombre de la persona de contacto si aparece y es distinto de la razón social
  "formaPago": string | null,        // forma de pago si es visible (ej. "Giro bancario", "Transferencia")
  "confianza": "alta" | "media" | "baja"
}

Reglas:
- El código de cliente es numérico y suele estar junto a "Código Cliente".
- Devuelve el email en minúsculas.
- Si el contacto es la misma razón social, devuelve contacto = null.
- Si un dato aparece en varias capturas con valores distintos, prioriza el de "Datos Generales".
- Devuelve null en cualquier campo que no puedas leer con claridad.`;

      const rIa = await pedirIA({
        operacion: "administracion.analizar-cliente",
        proposito: "documento",
        prompt: `${systemPrompt}\n\nExtrae los datos del cliente combinando estas ${dataUrls.length} captura(s):`,
        imagenes: dataUrls.map((url: string) => ({ url })),
        temperatura: 0,
        maxTokens: 4000,
      });

      const raw = rIa.texto || "{}";
      const jsonTexto = limpiarJsonOpenAI(raw);

      let datos: any;
      try {
        datos = JSON.parse(jsonTexto);
      } catch {
        console.error("analizar-cliente: respuesta no parseable:", raw);
        return res.status(422).json({ success: false, message: "No se pudieron extraer datos de la imagen." });
      }

      return res.json({ success: true, datos });
    } catch (error) {
      console.error("Error en /api/administracion/analizar-cliente:", error);
      return res.status(500).json({ success: false, message: "Error analizando la imagen." });
    }
  }
);

/* =========================================================
   SEA ADMINISTRACIÓN — envíos automáticos de recobros
   (WhatsApp/email programados + avisos diarios).
   Requiere plantillas de WhatsApp aprobadas en Twilio:
   TWILIO_RECOBROS_CONTENT_SID (deudor) y
   TWILIO_RECOBROS_RESUMEN_SID (resumen interno).
========================================================= */

const RECOBROS_NOTIFY_HOUR = process.env.RECOBROS_NOTIFY_HOUR || "08:00";
const RECOBROS_CHECK_INTERVAL_MS = 5 * 60 * 1000;

function normalizarTelefonoWhatsApp(raw: string | null | undefined): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) return null;
  return digits.length === 9 ? `34${digits}` : digits;
}

function fmtEurServer(n: number): string {
  return Number(n).toLocaleString("es-ES", { style: "currency", currency: "EUR" });
}

function fmtFechaServer(iso: string | null): string {
  if (!iso) return "-";
  return new Date(iso).toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric" });
}

async function enviarWhatsAppRecobro(
  telefono: string,
  variables: Record<string, string>,
  contentSidEnv: string
): Promise<string> {
  const contentSid = String(process.env[contentSidEnv] || "").trim();
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) throw new Error("Twilio no configurado");
  if (!contentSid) throw new Error(`Falta la plantilla ${contentSidEnv}`);
  const baseUrl = String(process.env.PUBLIC_APP_URL || "https://sea-tarragona.onrender.com").replace(/\/+$/, "");
  const message = await twilioClient.messages.create({
    from: process.env.TWILIO_WHATSAPP_FROM || "whatsapp:+34610473079",
    to: `whatsapp:+${telefono}`,
    contentSid,
    contentVariables: JSON.stringify(variables),
    statusCallback: `${baseUrl}/api/administracion/whatsapp-status`,
  });
  return message.sid;
}

async function enviarEmailRecobro(destino: string, asunto: string, cuerpo: string) {
  const transport = getMailTransport();
  if (!transport) throw new Error("SMTP no configurado");
  await transport.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: destino,
    subject: asunto,
    text: cuerpo,
  });
}

async function procesarNotificacionesProgramadasRecobros(hoy: string) {
  const { rows } = await db.query(
    `SELECT n.id, n.recovery_case_id, n.canal, n.mensaje,
            cu.name AS cliente_nombre, cu.payment_contact_name AS contacto,
            COALESCE(cu.admin_phone, cu.phone) AS telefono,
            COALESCE(cu.admin_email, cu.email) AS email,
            inv.invoice_number AS factura, r.due_date::text AS vencimiento, r.pending_amount AS pendiente
     FROM adm_notificaciones n
     LEFT JOIN adm_recovery_cases r ON r.id = n.recovery_case_id
     LEFT JOIN adm_customers cu ON cu.id = r.customer_id
     LEFT JOIN adm_invoices inv ON inv.id = r.invoice_id
     WHERE n.estado = 'pendiente' AND n.fecha_programada <= $1
       AND n.canal IN ('whatsapp_deudor','whatsapp_deudor_aviso1','email_deudor')`,
    [hoy]
  );

  for (const n of rows) {
    try {
      if (Number(n.pendiente ?? 0) <= 0) {
        await db.query(
          `UPDATE adm_notificaciones SET estado='cancelado', error_text='Sin importe pendiente' WHERE id=$1`,
          [n.id]
        );
        continue;
      }
      const doc = n.factura ? `la factura ${n.factura}` : "el importe pendiente";
      let twilioSid: string | null = null;
      if (n.canal === "whatsapp_deudor" || n.canal === "whatsapp_deudor_aviso1") {
        const tel = normalizarTelefonoWhatsApp(n.telefono);
        if (!tel) throw new Error("Cliente sin teléfono");
        const contentSidEnv = n.canal === "whatsapp_deudor_aviso1" ? "TWILIO_RECOBROS_AVISO1_SID" : "TWILIO_RECOBROS_AVISO2_SID";
        twilioSid = await enviarWhatsAppRecobro(tel, {
          "1": n.contacto || n.cliente_nombre || "cliente",
          "2": n.factura || "pendiente",
          "3": fmtEurServer(Number(n.pendiente ?? 0)),
          "4": fmtFechaServer(n.vencimiento),
        }, contentSidEnv);
      } else {
        if (!n.email) throw new Error("Cliente sin email");
        const cuerpo =
          `Hola${n.contacto ? " " + n.contacto : ""},\n\n` +
          `Le recordamos que ${doc}, con vencimiento ${fmtFechaServer(n.vencimiento)}, ` +
          `tiene un importe pendiente de ${fmtEurServer(Number(n.pendiente ?? 0))}.\n\n` +
          (n.mensaje ? `${n.mensaje}\n\n` : "") +
          `Si ya ha realizado el pago, ignore este mensaje.\n\nGracias,\nAdministración Mobilink`;
        await enviarEmailRecobro(n.email, `Recordatorio de pago — ${doc}`, cuerpo);
      }
      await db.query(
        `UPDATE adm_notificaciones SET estado='enviado', enviado_at=now(), twilio_sid=$2, twilio_status=$3 WHERE id=$1`,
        [n.id, twilioSid, twilioSid ? "sent" : null]
      );
      if (n.recovery_case_id) {
        const esWhatsapp = n.canal === "whatsapp_deudor" || n.canal === "whatsapp_deudor_aviso1";
        await db.query(
          `INSERT INTO adm_recovery_actions (recovery_case_id, action_type, notes)
           VALUES ($1, $2, $3)`,
          [
            n.recovery_case_id,
            esWhatsapp ? "whatsapp" : "recordatorio_email",
            `Envío automático programado (${esWhatsapp ? "WhatsApp" : "email"})`,
          ]
        );
      }
      console.log(`[Recobros] enviado ${n.canal} · notificación ${n.id}`);
    } catch (e: any) {
      console.error(`[Recobros] error en notificación ${n.id}:`, e?.message);
      await db.query(
        `UPDATE adm_notificaciones SET estado='error', error_text=$2 WHERE id=$1`,
        [n.id, String(e?.message ?? e)]
      ).catch(() => {});
    }
  }
}

async function procesarAvisosDiariosRecobros(hoy: string) {
  // Deduplicación: si ya hay marcador de resumen para hoy, el trabajo diario ya corrió
  const marker = await db.query(
    `SELECT 1 FROM adm_notificaciones
     WHERE canal='resumen_interno' AND fecha_programada=$1 AND estado IN ('enviado','error') LIMIT 1`,
    [hoy]
  );
  if (marker.rows.length) return;

  // 1) WhatsApp al deudor cuando hoy vence su compromiso de pago
  const compromisos = await db.query(
    `SELECT r.id, r.pending_amount, r.due_date::text AS vencimiento,
            cu.name AS cliente_nombre, cu.payment_contact_name AS contacto,
            COALESCE(cu.admin_phone, cu.phone) AS telefono,
            inv.invoice_number AS factura
     FROM adm_recovery_cases r
     JOIN adm_customers cu ON cu.id = r.customer_id
     LEFT JOIN adm_invoices inv ON inv.id = r.invoice_id
     WHERE r.closed_at IS NULL AND r.status = 'compromiso_pago' AND r.next_action_date = $1`,
    [hoy]
  );
  for (const r of compromisos.rows) {
    try {
      const tel = normalizarTelefonoWhatsApp(r.telefono);
      if (!tel) continue;
      const sid = await enviarWhatsAppRecobro(tel, {
        "1": r.contacto || r.cliente_nombre || "cliente",
        "2": r.factura || "pendiente",
        "3": fmtEurServer(Number(r.pending_amount ?? 0)),
        "4": fmtFechaServer(r.vencimiento),
      }, "TWILIO_RECOBROS_AVISO2_SID");
      await db.query(
        `INSERT INTO adm_notificaciones (recovery_case_id, canal, destinatario, fecha_programada, estado, enviado_at, twilio_sid, twilio_status)
         VALUES ($1,'whatsapp_deudor',$2,$3,'enviado',now(),$4,'sent')`,
        [r.id, tel, hoy, sid]
      );
      await db.query(
        `INSERT INTO adm_recovery_actions (recovery_case_id, action_type, notes)
         VALUES ($1,'whatsapp','Recordatorio automático: hoy vence su compromiso de pago')`,
        [r.id]
      );
      console.log(`[Recobros] recordatorio de compromiso enviado · expediente ${r.id}`);
    } catch (e: any) {
      console.error(`[Recobros] error en compromiso ${r.id}:`, e?.message);
    }
  }

  // 2) Resumen interno por WhatsApp a los destinatarios configurados
  const resumen = await db.query(
    `SELECT
       (SELECT count(*) FROM adm_recovery_cases WHERE closed_at IS NULL AND status='compromiso_pago' AND next_action_date=$1) AS compromisos_hoy,
       (SELECT count(*) FROM adm_recovery_cases WHERE closed_at IS NULL AND next_action_date < $1) AS acciones_vencidas,
       (SELECT COALESCE(sum(pending_amount),0) FROM adm_recovery_cases WHERE closed_at IS NULL) AS total_pendiente,
       (SELECT count(*) FROM adm_payment_tracking WHERE closed_at IS NULL AND expected_payment_date=$1) AS pagos_previstos`,
    [hoy]
  );
  const s = resumen.rows[0];
  const texto =
    `Compromisos que vencen hoy: ${s.compromisos_hoy} · ` +
    `Acciones vencidas: ${s.acciones_vencidas} · ` +
    `Pagos previstos hoy: ${s.pagos_previstos} · ` +
    `Total pendiente en recobro: ${fmtEurServer(Number(s.total_pendiente))}`;

  const dest = await db.query(
    `SELECT nombre, telefono FROM adm_notificacion_destinatarios WHERE activo = true`
  );
  let enviados = 0;
  let errorTxt: string | null = null;
  for (const d of dest.rows) {
    try {
      const tel = normalizarTelefonoWhatsApp(d.telefono);
      if (!tel) continue;
      await enviarWhatsAppRecobro(tel, { "1": fmtFechaServer(hoy), "2": texto }, "TWILIO_RECOBROS_RESUMEN_SID");
      enviados++;
    } catch (e: any) {
      errorTxt = String(e?.message ?? e);
      console.error(`[Recobros] error enviando resumen a ${d.nombre}:`, e?.message);
    }
  }
  await db.query(
    `INSERT INTO adm_notificaciones (canal, destinatario, mensaje, fecha_programada, estado, enviado_at, error_text)
     VALUES ('resumen_interno',$1,$2,$3,$4,now(),$5)`,
    [
      `${enviados} destinatario(s)`,
      texto,
      hoy,
      enviados > 0 || dest.rows.length === 0 ? "enviado" : "error",
      errorTxt,
    ]
  );
  console.log(`[Recobros] resumen interno ${hoy}: ${texto} → ${enviados} enviado(s)`);
}

// Callback de Twilio con el estado de entrega de los WhatsApp de recobros
// (queued → sent → delivered → read / failed)
app.post(
  "/api/administracion/whatsapp-status",
  express.urlencoded({ extended: false }),
  async (req, res) => {
    try {
      const sid = String(req.body?.MessageSid || "").trim();
      const status = String(req.body?.MessageStatus || "").trim();
      if (sid && status) {
        await db.query(
          `UPDATE adm_notificaciones SET twilio_status = $2 WHERE twilio_sid = $1`,
          [sid, status]
        );
      }
      res.status(200).send("<Response></Response>");
    } catch (error) {
      console.error("POST /api/administracion/whatsapp-status error:", error);
      res.status(200).send("<Response></Response>");
    }
  }
);

// Escalada manual de cobro por WhatsApp (avisos 1 a 4, disparados a mano
// desde el expediente): 1) recibo devuelto, 2) recordatorio, 3) aviso previo
// de traslado a Crédito y Caución, 4) confirmación del traslado.
app.post("/api/administracion/recobro-whatsapp", authenticate, requireModule("administracion"), async (req, res) => {
  try {
    const recoveryCaseId = String(req.body?.recoveryCaseId || "").trim();
    const aviso = Number(req.body?.aviso);
    if (!recoveryCaseId || ![1, 2, 3, 4].includes(aviso)) {
      return res.status(400).json({ success: false, message: "Datos inválidos" });
    }

    const { rows } = await db.query(
      `SELECT r.id, r.pending_amount, r.due_date::text AS vencimiento,
              cu.name AS cliente_nombre, cu.payment_contact_name AS contacto,
              COALESCE(cu.admin_phone, cu.phone) AS telefono,
              inv.invoice_number AS factura
       FROM adm_recovery_cases r
       JOIN adm_customers cu ON cu.id = r.customer_id
       LEFT JOIN adm_invoices inv ON inv.id = r.invoice_id
       WHERE r.id = $1`,
      [recoveryCaseId]
    );
    if (!rows.length) return res.status(404).json({ success: false, message: "Expediente no encontrado" });
    const r = rows[0];

    const tel = normalizarTelefonoWhatsApp(r.telefono);
    if (!tel) return res.status(400).json({ success: false, message: "El cliente no tiene teléfono" });
    if (Number(r.pending_amount ?? 0) <= 0) {
      return res.status(400).json({ success: false, message: "El expediente no tiene importe pendiente" });
    }

    const nombreContacto = r.contacto || r.cliente_nombre || "cliente";
    let contentSidEnv: string;
    let variables: Record<string, string>;
    let nuevoEstado: string;
    let actionType: string;

    if (aviso === 1) {
      contentSidEnv = "TWILIO_RECOBROS_AVISO1_SID";
      variables = {
        "1": nombreContacto, "2": r.factura || "pendiente",
        "3": fmtEurServer(Number(r.pending_amount ?? 0)), "4": fmtFechaServer(r.vencimiento),
      };
      nuevoEstado = "primer_aviso"; actionType = "primer_aviso";
    } else if (aviso === 2) {
      contentSidEnv = "TWILIO_RECOBROS_AVISO2_SID";
      variables = {
        "1": nombreContacto, "2": r.factura || "pendiente",
        "3": fmtEurServer(Number(r.pending_amount ?? 0)), "4": fmtFechaServer(r.vencimiento),
      };
      nuevoEstado = "segundo_aviso"; actionType = "segundo_aviso";
    } else if (aviso === 3) {
      contentSidEnv = "TWILIO_RECOBROS_AVISO3_SID";
      variables = { "1": nombreContacto };
      nuevoEstado = "aviso_credito_caucion"; actionType = "aviso_credito_caucion";
    } else {
      contentSidEnv = "TWILIO_RECOBROS_AVISO4_SID";
      variables = { "1": nombreContacto };
      nuevoEstado = "trasladado_credito_caucion"; actionType = "trasladado_credito_caucion";
    }

    const sid = await enviarWhatsAppRecobro(tel, variables, contentSidEnv);

    await db.query(
      `INSERT INTO adm_notificaciones (recovery_case_id, canal, destinatario, fecha_programada, estado, enviado_at, twilio_sid, twilio_status)
       VALUES ($1,'whatsapp_deudor',$2,current_date,'enviado',now(),$3,'sent')`,
      [recoveryCaseId, tel, sid]
    );
    await db.query(
      `INSERT INTO adm_recovery_actions (recovery_case_id, action_type, notes)
       VALUES ($1,$2,$3)`,
      [recoveryCaseId, actionType, `Aviso ${aviso} enviado por WhatsApp`]
    );
    await db.query(`UPDATE adm_recovery_cases SET status = $2 WHERE id = $1`, [recoveryCaseId, nuevoEstado]);

    res.json({ success: true });
  } catch (error: any) {
    console.error("Error en /api/administracion/recobro-whatsapp:", error);
    res.status(500).json({ success: false, message: error?.message || "Error enviando el aviso" });
  }
});

/* =========================================================
   USUARIOS UNIFICADOS — gestión de cuentas de Auth desde la
   pantalla Usuarios (solo administradores). El login es por
   USERNAME + contraseña; internamente Supabase Auth usa un
   email sintético {username}@usuarios.sea.
========================================================= */

// Verifica que quien llama es admin (superadmin de app_usuarios
// o rol admin de adm_usuarios) a partir de su token de sesión.
type AdminApp = {
  ok: boolean;
  userId?: string;
  /** Superadministrador de plataforma: atraviesa empresas. */
  esSuperadmin?: boolean;
  /** Empresa del llamante. null si solo existe en adm_usuarios. */
  empresaId?: string | null;
  error?: string;
};

/**
 * Comprueba que quien llama es administrador, y DE QUÉ.
 *
 * Antes devolvía un sí o un no. El problema es que ese «sí» valía tanto para un
 * superadministrador de plataforma como para el administrador del módulo de
 * administración de cualquier empresa cliente, y los endpoints que la usaban
 * aceptaban después un `userId` cualquiera. Con eso, el administrador de una
 * empresa cliente podía cambiar la contraseña del superadministrador y quedarse
 * con la plataforma entera: era la cadena de ataque más corta del informe.
 *
 * Ahora devuelve también el nivel y la empresa, y quien la usa tiene que decidir
 * qué puede tocar. Es el primer paso de separar los tres niveles
 * (superadmin / admin de empresa / admin de módulo).
 */
async function verificarAdminApp(req: express.Request): Promise<AdminApp> {
  const auth = String(req.headers.authorization || "");
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return { ok: false, error: "Falta el token de sesión" };
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) return { ok: false, error: "Sesión no válida" };
  const r = await db.query(
    `SELECT
       coalesce((SELECT es_superadmin FROM app_usuarios WHERE id = $1 AND activo), false) AS es_superadmin,
       coalesce((SELECT rol = 'admin' FROM adm_usuarios WHERE id = $1 AND activo), false) AS adm_admin,
       (SELECT empresa_id FROM app_usuarios WHERE id = $1 AND activo) AS empresa_id`,
    [data.user.id]
  );
  const fila = r.rows[0];
  const esSuperadmin = Boolean(fila?.es_superadmin);
  if (!esSuperadmin && !fila?.adm_admin) {
    return { ok: false, error: "Solo un administrador puede gestionar usuarios" };
  }
  return {
    ok: true,
    userId: data.user.id,
    esSuperadmin,
    empresaId: fila?.empresa_id ?? null,
  };
}

/**
 * Si `admin` puede actuar sobre la cuenta `objetivoId`.
 *
 * Las dos reglas que faltaban:
 *
 *   · **nadie que no sea superadministrador toca a un superadministrador**. Sin
 *     esto, cualquier administrador de empresa se apropiaba de la plataforma;
 *   · **quien no es superadministrador solo actúa dentro de su empresa**. El id
 *     de un usuario no es un secreto: sale en listados y en enlaces, así que
 *     saberlo no puede ser la autorización para cambiarle la contraseña.
 *
 * Se contesta 404 y no 403 cuando el usuario es de otra empresa, por la misma
 * razón que en el resto de la casa (ARCHITECTURE.md §3, regla 3): un 403
 * confirmaría que la cuenta existe.
 */
async function puedeGestionarUsuario(
  admin: AdminApp,
  objetivoId: string
): Promise<{ status: number; message: string } | null> {
  const r = await db.query(
    `SELECT id, empresa_id, es_superadmin FROM app_usuarios WHERE id = $1`,
    [objetivoId]
  );
  const objetivo = r.rows[0];
  if (!objetivo) {
    return { status: 404, message: "Ese usuario no existe" };
  }
  if (objetivo.es_superadmin && !admin.esSuperadmin) {
    return {
      status: 403,
      message: "Solo un administrador de Mobilink puede gestionar esa cuenta",
    };
  }
  if (!admin.esSuperadmin) {
    if (!admin.empresaId || objetivo.empresa_id !== admin.empresaId) {
      return { status: 404, message: "Ese usuario no existe" };
    }
  }
  return null;
}

/**
 * La cuenta de Auth con ese email, o null. `listUsers` no filtra por email:
 * se recorre paginado, con tope, como en los últimos accesos de TyreControl.
 */
async function buscarCuentaAuthPorEmail(email: string): Promise<{ id: string } | null> {
  const objetivo = email.toLowerCase();
  for (let page = 1; page <= 40; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) return null;
    const lote = (data?.users ?? []) as Array<{ id: string; email?: string | null }>;
    const hit = lote.find((u) => String(u.email ?? "").toLowerCase() === objetivo);
    if (hit) return { id: hit.id };
    if (lote.length < 1000) break;
  }
  return null;
}

function emailSintetico(username: string): string {
  return `${username.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "")}@usuarios.sea`;
}

// Crear cuenta de Auth para un usuario nuevo (la ficha y los accesos
// se guardan después vía RPC app_guardar_usuario desde el cliente).
app.post("/api/administracion/usuarios/crear-auth", async (req, res) => {
  try {
    const admin = await verificarAdminApp(req);
    if (!admin.ok) return res.status(403).json({ success: false, message: admin.error });

    const username = String(req.body?.username || "").trim();
    const nombre = String(req.body?.nombre || "").trim();
    const password = String(req.body?.password || "");
    if (username.length < 2) return res.status(400).json({ success: false, message: "Usuario demasiado corto" });
    if (password.length < 6) return res.status(400).json({ success: false, message: "Contraseña interna demasiado corta" });

    const email = emailSintetico(username);
    const { data, error } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { username, nombre },
    });
    if (error) {
      if (!/already/i.test(error.message)) {
        return res.status(400).json({ success: false, message: error.message });
      }

      /*
       * Auth es global y la lista del administrador es la de su empresa: «ya
       * existe» con un nombre que no sale en la lista pasa, y pasaba sin
       * remedio. Se busca la cuenta y se decide (ver core/altaUsuario.ts).
       */
      const existente = await buscarCuentaAuthPorEmail(email);
      if (!existente) {
        return res.status(400).json({ success: false, message: "Ya existe un usuario con ese nombre" });
      }

      const ficha = await db.query(`SELECT empresa_id FROM app_usuarios WHERE id = $1`, [existente.id]);
      const tc = await db.query(`SELECT 1 FROM tc_usuarios WHERE id = $1`, [existente.id]);
      const dueno: DuenoDeCuenta = ficha.rows.length
        ? { tipo: "ficha", empresaId: ficha.rows[0].empresa_id ?? null }
        : tc.rows.length
          ? { tipo: "tyrecontrol" }
          : { tipo: "ninguno" };

      const decision = decidirConCuentaExistente(
        dueno,
        { empresaId: admin.empresaId ?? null, esSuperadmin: admin.esSuperadmin },
        username
      );
      if (decision.accion === "rechazar") {
        return res.status(400).json({ success: false, message: decision.mensaje });
      }

      // Huérfana: se reutiliza con la contraseña nueva y el alta sigue.
      const { error: errorReuso } = await supabase.auth.admin.updateUserById(existente.id, {
        password,
        user_metadata: { username, nombre },
      });
      if (errorReuso) {
        return res.status(400).json({ success: false, message: errorReuso.message });
      }
      console.log(`[usuarios] cuenta huérfana reutilizada para «${username}»`);
      return res.json({ success: true, userId: existente.id, reutilizada: true });
    }
    return res.json({ success: true, userId: data.user?.id });
  } catch (e: any) {
    console.error("crear-auth error:", e);
    return res.status(500).json({ success: false, message: e?.message || "Error creando el usuario" });
  }
});

// Restablecer la contraseña de cualquier usuario (botón llave)
app.post("/api/administracion/usuarios/reset-password", async (req, res) => {
  try {
    const admin = await verificarAdminApp(req);
    if (!admin.ok) return res.status(403).json({ success: false, message: admin.error });

    const userId = String(req.body?.userId || "").trim();
    const password = String(req.body?.password || "");
    if (!userId) return res.status(400).json({ success: false, message: "Falta el usuario" });
    if (password.length < 6) return res.status(400).json({ success: false, message: "Contraseña interna demasiado corta" });

    // Sin esto, el administrador de una empresa cliente cambiaba la contraseña
    // de CUALQUIER cuenta de Auth, superadministradores incluidos.
    const problema = await puedeGestionarUsuario(admin, userId);
    if (problema) {
      return res.status(problema.status).json({ success: false, message: problema.message });
    }

    const { error } = await supabase.auth.admin.updateUserById(userId, { password });
    if (error) return res.status(400).json({ success: false, message: error.message });

    if (admin.empresaId) {
      void registrarAuditoria({
        empresaId: admin.empresaId,
        userId: admin.userId,
        accion: "auth.reset-password",
        detalle: { objetivo: userId },
        ip: req.ip,
      });
    }
    return res.json({ success: true });
  } catch (e: any) {
    console.error("reset-password error:", e);
    return res.status(500).json({ success: false, message: e?.message || "Error cambiando la contraseña" });
  }
});

// Borrar la cuenta de Auth (solo tras app_eliminar_usuario = 'eliminado')
app.post("/api/administracion/usuarios/eliminar-auth", async (req, res) => {
  try {
    const admin = await verificarAdminApp(req);
    if (!admin.ok) return res.status(403).json({ success: false, message: admin.error });

    const userId = String(req.body?.userId || "").trim();
    if (!userId) return res.status(400).json({ success: false, message: "Falta el usuario" });
    if (userId === admin.userId) return res.status(400).json({ success: false, message: "No puedes eliminar tu propio usuario" });

    // seguridad extra: no borrar Auth si la ficha maestra sigue existiendo
    const r = await db.query(`SELECT 1 FROM app_usuarios WHERE id = $1`, [userId]);
    if (r.rows.length) return res.status(400).json({ success: false, message: "El usuario aún existe en la aplicación" });

    /*
     * ── La empresa se comprueba con lo que se apuntó ANTES de borrar la ficha ──
     *
     * Aquí ya no existe la relación usuario → empresa: para llegar a este punto
     * la RPC `app_eliminar_usuario` ha borrado la ficha. Y sin esa relación, este
     * endpoint aceptaba cualquier `userId` cuya ficha no estuviera. Hay cuentas
     * de `auth.users` que nunca tuvieron ficha en `app_usuarios` —operarios con
     * email sintético, usuarios que solo viven en `tc_usuarios`—, así que el
     * administrador de una empresa podía borrar la cuenta de acceso de alguien
     * de otra.
     *
     * La propiedad que se quiere es que ningún id de `auth.users` llegue a una
     * operación destructiva sin haber sido autorizado contra su empresa mientras
     * esa información todavía existía. Por eso el disparador de borrado apunta la
     * baja en `app_bajas_auth` con la empresa que tenía la ficha y quién la pidió,
     * y aquí solo se borra lo que esté apuntado y sea de tu empresa.
     *
     * Mientras la migración no esté aplicada la tabla no existe. En ese caso no
     * se abre la puerta: se exige ser superadministrador de plataforma. Es más
     * estrecho que hoy —hoy vale cualquier admin de módulo de cualquier
     * empresa— y no deja al dueño de la plataforma sin poder operar.
     */
    let bajaId: string | null = null;
    const tieneTabla = await db
      .query(`SELECT to_regclass('public.app_bajas_auth') AS t`)
      .then((r) => Boolean(r.rows[0]?.t))
      .catch(() => false);

    if (!tieneTabla) {
      if (!admin.esSuperadmin) {
        console.warn(
          "[eliminar-auth] app_bajas_auth no existe todavía: solo un superadministrador puede borrar cuentas de Auth"
        );
        return res.status(403).json({
          success: false,
          message:
            "Esta operación necesita la migración de seguridad aplicada. Mientras tanto, solo un administrador de Mobilink puede hacerla.",
        });
      }
    } else {
      /*
       * El apunte tiene que estar vivo: no consumido y sin caducar. Un solo uso,
       * y el `id` del apunte es lo que se consume, no «la baja del usuario X»:
       * así queda el rastro de cada una aunque haya varias en el tiempo.
       */
      const baja = await db.query(
        `SELECT id, empresa_id, objetivo_es_superadmin, solicitado_por,
                solicitante_empresa_id, solicitante_nivel, creado_en
           FROM app_bajas_auth
          WHERE user_id = $1
            AND consumido_en IS NULL
            AND caduca_en > now()
          ORDER BY creado_en DESC
          LIMIT 1`,
        [userId]
      );
      const fila = baja.rows[0];
      if (!fila) {
        // Nunca se autorizó una baja para este id, ya se consumió, o ha caducado.
        return res.status(404).json({ success: false, message: "Ese usuario no existe" });
      }

      /*
       * Un apunte de la empresa A no sirve para borrar una identidad de la B.
       * Se compara contra la empresa que tenía el OBJETIVO cuando se autorizó,
       * que es la instantánea que esta tabla existe para guardar.
       */
      if (!admin.esSuperadmin) {
        if (!admin.empresaId || fila.empresa_id !== admin.empresaId) {
          return res.status(404).json({ success: false, message: "Ese usuario no existe" });
        }
        // Y a un superadministrador solo lo da de baja otro superadministrador,
        // aunque el apunte exista: el flujo es específico y no se hereda.
        if (fila.objetivo_es_superadmin) {
          return res.status(403).json({
            success: false,
            message: "Solo un administrador de Mobilink puede dar de baja esa cuenta",
          });
        }
      }
      bajaId = String(fila.id);
    }

    const { error } = await supabase.auth.admin.deleteUser(userId);
    if (error) return res.status(400).json({ success: false, message: error.message });

    /*
     * El apunte se marca como consumido, no se borra: una baja autoriza un
     * borrado y solo uno, y la fila queda como evidencia de quién autorizó qué
     * y cuándo. Borrarla dejaría la auditoría sin la mitad de la historia.
     */
    if (bajaId) {
      await db
        .query(
          `UPDATE app_bajas_auth SET consumido_en = now(), consumido_por = $2
            WHERE id = $1 AND consumido_en IS NULL`,
          [bajaId, admin.userId]
        )
        .catch((e) => console.warn("[eliminar-auth] no se pudo marcar la baja:", e));
    }

    if (admin.empresaId) {
      void registrarAuditoria({
        empresaId: admin.empresaId,
        userId: admin.userId,
        accion: "auth.eliminar-usuario",
        detalle: { objetivo: userId, baja: bajaId },
        ip: req.ip,
      });
    }
    return res.json({ success: true });
  } catch (e: any) {
    console.error("eliminar-auth error:", e);
    return res.status(500).json({ success: false, message: e?.message || "Error eliminando el usuario" });
  }
});

let recobrosNotifierRunning = false;
async function checkRecobrosNotifications() {
  if (recobrosNotifierRunning) return;
  recobrosNotifierRunning = true;
  try {
    const zoned = getZonedDateTimeParts(new Date(), AGENDA_TIME_ZONE);
    const [h, m] = RECOBROS_NOTIFY_HOUR.split(":").map(Number);
    if (zoned.minutesOfDay < h * 60 + (m || 0)) return;
    await procesarNotificacionesProgramadasRecobros(zoned.dateKey);
    await procesarAvisosDiariosRecobros(zoned.dateKey);
  } catch (e) {
    console.error("checkRecobrosNotifications error:", e);
  } finally {
    recobrosNotifierRunning = false;
  }
}

function startRecobrosNotifierChecker() {
  console.log(`Envíos automáticos de recobros activos (a partir de las ${RECOBROS_NOTIFY_HOUR}).`);
  void checkRecobrosNotifications();
  setInterval(() => { void checkRecobrosNotifications(); }, RECOBROS_CHECK_INTERVAL_MS);
}

/* =========================================================
   MOBILINK INTEGRATION HUB (API Gateway bajo /api/v1)
   Debe montarse ANTES del catch-all SPA para no quedar tapado.
========================================================= */

mountIntegrationHub(app);

/* =========================================================
   MOBILINK CASH (API bajo /api/cash)
   Igual que el hub: antes del catch-all del SPA.
========================================================= */

mountCash(app);
mountCentral(app);
mountTacografos(app);
mountTherefore(app);
mountRecepciones(app);
mountOrManuales(app);
// Self Storage: alquiler de trasteros. Dominio aislado: sus clientes son suyos.
mountSelfStorage(app);

/* =========================================================
   MOBILINK LICENCIAS (API bajo /api/licenses)
========================================================= */

/*
 * Las licencias son de plataforma: SOLO superadministrador.
 *
 * Antes esto aceptaba dos cosas más, y las dos sobraban:
 *
 *   · `verificarAdminApp` a secas, que dice «sí» al administrador del módulo de
 *     administración de cualquier empresa cliente. Con eso, el administrador de
 *     un cliente veía la cartera completa de licencias de todos los demás
 *     clientes y podía renovarse la suya, ampliarse módulos o subirse el tope de
 *     usuarios. Es exactamente el negocio de la casa, en manos del cliente.
 *   · El token de admin clásico como respaldo, que es una contraseña compartida
 *     que el login SSO además entregaba al navegador de cada administrador.
 *
 * Quien administre licencias tiene que ser superadministrador de Mobilink. No
 * hay respaldo: un respaldo que se salta el nivel no es un respaldo, es la
 * puerta de servicio por la que entra todo el mundo.
 */
const requireLicensesAdmin: express.RequestHandler = (req, res, next) => {
  void (async () => {
    const admin = await verificarAdminApp(req);
    if (!admin.ok) {
      return res.status(403).json({ error: admin.error || "Permisos insuficientes" });
    }
    if (!admin.esSuperadmin) {
      return res
        .status(403)
        .json({ error: "Solo un administrador de Mobilink puede gestionar licencias" });
    }
    // Se deja el id en la petición para que la auditoría del módulo no tenga
    // que fiarse de la cabecera `x-user-name`, que la pone el cliente.
    (req as any).licensesAdminUserId = admin.userId;
    return next();
  })().catch((error) => {
    console.error("requireLicensesAdmin error:", error);
    res.status(500).json({ error: "Error de autorización" });
  });
};

mountLicenses(app, requireLicensesAdmin);

/* =========================================================
   DESCARGA DE APKS — sirve siempre la más reciente de /public
   Ficheros: mobilink-assist-<v>.apk, tyrecontrol-<v>.apk,
             mobilink-stockflow-<v>.apk
========================================================= */

// Cada app puede publicarse por dos caminos:
//  - releaseTag: la CI publica una GitHub Release por build (TyreControl). El
//    centro de descargas redirige al asset, así que el binario NO vive en el
//    repositorio y este no engorda 58 MB por compilación.
//  - prefix: fichero suelto en public/ (las que todavía se compilan a mano).
// Si hay release se usa la release; si falla o no hay, se cae al fichero.
const APK_APPS: Record<
  string,
  { prefix: string; label: string; releaseTag?: string; pubspec?: string }
> = {
  assist: {
    prefix: "mobilink-assist-",
    label: "Mobilink Assist",
    releaseTag: "assist-v",
    pubspec: "flutter_app/pubspec.yaml",
  },
  // Lite ya publica releases, asi que lleva "pubspec" como las demas. Estuvo
  // sin el a proposito mientras no habia publicado ninguna: la etiqueta se
  // construye con la version del repositorio, y sin release detras eso daba un
  // enlace roto. Ahora no puede pasar, porque la CI guarda esa version DESPUES
  // de publicar; si el numero esta en el repo, su release existe.
  "assist-lite": {
    prefix: "mobilink-assist-lite-",
    label: "Mobilink Assist Lite",
    releaseTag: "assist-lite-v",
    pubspec: "lite_app/pubspec.yaml",
  },
  tyrecontrol: {
    prefix: "tyrecontrol-",
    label: "Mobilink TyreControl",
    releaseTag: "tyrecontrol-v",
    pubspec: "tyrecontrol_app/pubspec.yaml",
  },
  stockflow: { prefix: "mobilink-stockflow-", label: "Mobilink Stock Flow" },
  safety: { prefix: "mobilink-safety-", label: "Mobilink Safety" },
  taller: {
    prefix: "mobilink-taller-",
    label: "WorkPlanner Taller",
    releaseTag: "taller-v",
    pubspec: "taller_app/pubspec.yaml",
  },
};

// Devuelve el APK más reciente (mayor versión) para un prefijo dado
function latestApkFor(prefix: string): { file: string; version: string } | null {
  try {
    const dir = path.join(__dirname, "../public");
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(prefix) && f.endsWith(".apk"))
      // "mobilink-assist-" es prefijo de "mobilink-assist-lite-": sin esto, la
      // APK de Lite se colaría en la fila de Assist. Detrás del prefijo va la
      // versión, así que lo siguiente tiene que ser un dígito.
      .filter((f) => /^\d/.test(f.slice(prefix.length)));
    if (!files.length) return null;
    const withVer = files.map((f) => ({
      file: f,
      version: f.slice(prefix.length, -4), // entre prefijo y ".apk"
    }));
    withVer.sort((a, b) => masNuevaPrimero(a.version, b.version));
    return withVer[0];
  } catch {
    return null;
  }
}

// ── APK publicada como GitHub Release ───────────────────────────────────────
// La URL del asset SE CONSTRUYE, no se pregunta.
//
// Antes se consultaba la API de GitHub en cada visita para averiguar la
// dirección del .apk, y eso dejó el centro de descargas en blanco: sin token
// la API permite 60 peticiones por hora POR IP, y en Render la IP es
// compartida con otros clientes, así que el cupo se agotaba solo. TyreControl,
// Lite y Taller salían como "No disponible" —no tienen fichero local— y Assist
// servía una versión vieja del repositorio sin decir nada.
//
// No hacía falta preguntar. La CI publica siempre con el mismo patrón, y está
// comprobado en las cuatro aplicaciones que publican release:
//
//   etiqueta  =  releaseTag + versión      taller-v0.12.1+157
//   fichero   =  prefix     + versión      mobilink-taller-0.12.1+157.apk
//
// Así que basta la versión del pubspec, que ya se lee del propio repositorio.
// Cero peticiones, cero cupo, cero token, y una cosa menos que se pueda caer.
//
// El '+' de la versión va codificado como %2B: GitHub lo escribe así en sus
// propias URL, y sin codificar se interpreta como un espacio.
const GH_REPO = process.env.GITHUB_REPO || "jcruset-create/mobilink";

function urlReleaseApk(app0: { prefix: string; releaseTag: string }, version: string): string {
  const etiqueta = encodeURIComponent(`${app0.releaseTag}${version}`);
  const fichero = encodeURIComponent(`${app0.prefix}${version}.apk`);
  return `https://github.com/${GH_REPO}/releases/download/${etiqueta}/${fichero}`;
}

// Versión declarada en el pubspec de la app dentro del repositorio. La CI
// guarda ese número DESPUÉS de publicar la release, así que si está aquí es
// que su release existe. De ese invariante depende que la URL construida
// apunte a algo: si alguien edita el pubspec a mano sin publicar, el enlace
// llevará a un 404 de GitHub.
function versionDelPubspec(rel: string): string | null {
  try {
    const txt = fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
    return txt.match(/^version:\s*(\S+)/m)?.[1] ?? null;
  } catch {
    return null;
  }
}

// Resuelve la descarga de una app:
//   1. Si publica releases, la de la versión que declara el repositorio.
//   2. Si no, el fichero suelto de public/ (las que aún se compilan a mano).
//
// Cuando algo va mal se devuelve el MOTIVO, no un hueco. "No disponible" a
// secas hacía que una app que nunca ha publicado y un fallo de configuración
// se vieran exactamente igual.
async function resolverApk(
  app0: { prefix: string; releaseTag?: string; pubspec?: string }
): Promise<{ version: string; url?: string; file?: string; fallo?: string } | null> {
  if (app0.releaseTag && app0.pubspec) {
    const v = versionDelPubspec(app0.pubspec);
    if (v) return { version: v, url: urlReleaseApk({ prefix: app0.prefix, releaseTag: app0.releaseTag }, v) };
    // El pubspec está en el repositorio: si no se puede leer, es que el
    // despliegue está mal, y eso hay que decirlo en vez de callarlo.
    const local = latestApkFor(app0.prefix);
    if (local) return { version: local.version, file: local.file };
    return { version: "", fallo: `No se ha podido leer la versión en ${app0.pubspec}` };
  }
  const local = latestApkFor(app0.prefix);
  return local ? { version: local.version, file: local.file } : null;
}

// JSON con la última versión de cada app (lo consume /descargas.html)
app.get("/api/apps/list", async (_req, res) => {
  const out = await Promise.all(
    Object.entries(APK_APPS).map(async ([key, app0]) => {
      const latest = await resolverApk(app0);
      return {
        key,
        label: app0.label,
        version: latest?.version || null,
        url: latest && (latest.url || latest.file) ? `/apps/${key}` : null,
        // null = no hay nada que contar. Con texto = algo va mal y se dice.
        error: latest?.fallo ?? null,
      };
    })
  );
  res.json(out);
});

// Descarga directa de la última APK de una app
app.get("/apps/:app", async (req, res) => {
  const app0 = APK_APPS[String(req.params.app)];
  if (!app0) return res.status(404).json({ error: "App no encontrada" });
  const latest = await resolverApk(app0);
  if (!latest || (!latest.url && !latest.file)) {
    return res.status(404).json({ error: latest?.fallo || "Sin APK disponible" });
  }
  // Con release se redirige al asset de GitHub: la descarga no pasa por
  // nuestro servidor y el binario no vive en el repositorio.
  if (latest.url) return res.redirect(302, latest.url);
  res.download(path.join(__dirname, "../public", latest.file!));
});

/* =========================================================
   MOBILINK CONNECT PRO (partners bajo /api/connect/v1)
========================================================= */

/*
 * Mobilink Driver: el conductor rellena por un enlace lo que le pide la
 * central. Antes de Connect porque `/api/connect/bo/driver` es más específico
 * que el backoffice y Express resuelve por orden de montaje.
 */
if (driverEncendido()) {
  // Solo con DRIVER_ACTIVO=1. Apagado, no se monta ninguna ruta: el servidor se
  // comporta exactamente como antes de existir el módulo.
  montarDriver(app, {
    requireSupervisorRole,
    getAssistPanelUser,
    // DRIVER_URL_PUBLICA solo en un entorno de pruebas (ver driver/activacion.ts).
    baseUrl: (req) => urlPublicaDriver() ?? getPublicAppBaseUrl(req),
  });
}

mountConnect(app, requireLicensesAdmin);

/*
 * Subcontratación a plataformas externas (Assist → Central A/B, y más
 * adelante Central → Central). Va aparte de Connect a propósito: Connect es
 * el que RECIBE, esto es el que ENVÍA, y meterlos juntos acabaría con un
 * módulo que se llama a sí mismo.
 */
app.use("/api/dispatch", createDispatchRouter(requireSupervisorRole));

/*
 * Recepción rápida de vehículos desde el patio.
 *
 * Se monta en `/api` porque sirve dos puertas —la de la APK, bajo
 * `/api/taller-operator/recepcion-vehiculos`, y la del panel, bajo
 * `/api/recepcion-vehiculos`— y cada una lleva su propio guarda dentro del
 * router. Sólo responde a esas rutas; el resto de `/api` sigue su camino.
 *
 * Nada que ver con `/api/recepciones`, que es la recepción física de
 * mercancía de proveedores y se monta más arriba.
 */
app.use(
  "/api",
  createRecepcionVehiculosRouter({
    requireTallerOperator,
    requireSupervisorRole,
    respuestaIdempotente,
    guardarIdempotencia,
    upload,
    subirFoto: async (ruta, buffer, contentType) => {
      const { error } = await supabase.storage
        .from(SUPABASE_ROADSIDE_BUCKET)
        .upload(ruta, buffer, { contentType, upsert: false });
      if (error) throw new Error(error.message);
      return supabase.storage.from(SUPABASE_ROADSIDE_BUCKET).getPublicUrl(ruta)
        .data.publicUrl;
    },
    // Para dejar constancia de quién resolvió la recepción. El panel no trae
    // nombre de usuario en todos los modos de sesión, así que se acepta la
    // cabecera y se cae a una etiqueta genérica antes que guardar vacío.
    nombreDelPanel: (req) =>
      String(req.headers["x-user-name"] ?? "").trim() || "panel",
  })
);
app.use("/api/documentos", createDocumentosRouter("assist", requireSupervisorRole));
/*
 * ⚠ EL ORDEN DE ESTOS TRES BLOQUES IMPORTA, Y NO ES UN DETALLE DE ESTILO.
 *
 * Las rutas de la APK (asistente, flanco y parte) cuelgan de /api/tyrecontrol,
 * igual que el router del back-office. Ese router hace `router.use(guarda)`
 * con el guarda del panel, que exige el token de administrador y responde 401
 * "No autorizado" a cualquier otra cosa — incluida la sesión de un operario.
 *
 * Express prueba los middlewares EN EL ORDEN EN QUE SE REGISTRAN, así que si
 * el `app.use("/api/tyrecontrol", …)` va primero, atrapa TODO lo que empiece
 * por esa ruta y contesta 401 antes de que estas rutas lleguen a existir.
 * Pasó de verdad: el técnico terminaba el parte, pulsaba "Ver el PDF" y le
 * salía "No autorizado", con el parte ya guardado y bien.
 *
 * Por eso van ANTES. Sus caminos (/parte/*, /flanco/*, /asistente/*) no chocan
 * con ninguno del router del panel (/empresas, /stock, /resolve…), de modo que
 * todo lo demás sigue cayendo donde caía. Y no se afloja ningún permiso: cada
 * una lleva su propio `authenticate` + `requireModule`, y el parte comprueba
 * además empresa por empresa antes de devolver nada.
 *
 * Hay una prueba que lo vigila: server/rutasTyreControl.test.ts.
 */

// Asistente virtual de TyreControl (function calling sobre herramientas de
// solo lectura). Ver server/tyrecontrol/asistente.ts.
mountAsistente(app, authenticate, requireModule("tyrecontrol"));

// Identificar un neumático por la foto de su flanco durante una revisión.
// Solo propone: guardar lo decide el técnico. Ver server/tyrecontrol/flanco/.
mountFlanco(app, authenticate, requireModule("tyrecontrol"));

// Etiquetado de números de serie: el mismo lector de flanco, pero devolviendo
// solo el número. No crea neumáticos ni mueve stock. Ver
// server/tyrecontrol/etiquetas/.
mountEtiquetas(app, authenticate, requireModule("tyrecontrol"));

// Parte de servicio: lectura por fotografías y el PDF del parte. Solo propone:
// guardar lo decide el técnico, y aterriza en la intervención y los montajes
// que ya existen.
mountParte(app, authenticate, requireModule("tyrecontrol"));
mountInformeFlota(app, authenticate, requireModule("tyrecontrol"));
mountInformeRevisiones(app, authenticate, requireModule("tyrecontrol"));
mountInformeRevision(app, authenticate, requireModule("tyrecontrol"));
mountImpresion(app, authenticate, requireModule("tyrecontrol"));
mountInformeIntervencion(app, authenticate, requireModule("tyrecontrol"));
mountAlbaranesOr(app, authenticate, requireModule("tyrecontrol"));

// La hoja del patio: quién está dentro de una base ahora y le toca revisión.
// Ver server/tyrecontrol/informePendientes/.
mountInformePendientes(app, authenticate, requireModule("tyrecontrol"));

// Informe mensual de flota: la réplica del informe del centro técnico.
// De momento la cabecera y los recuentos. Ver server/tyrecontrol/informeMensual/.
mountInformeMensual(app, authenticate, requireModule("tyrecontrol"));

// Tacógrafo de TyreControl: simular, importar por lotes, deshacer, el control
// de flota y las propuestas de medida. Ver server/tyrecontrol/tacografo/.
// Ojo: `mountTacografos`, en plural, es el módulo de expedientes del anexo II
// y no tiene nada que ver con esto.
mountTcTacografo(app, authenticate, requireModule("tyrecontrol"));

// El «Fleetcheck Report» de TIRETASK: el servidor solo abre el PDF y devuelve
// lo que trae; importar lo hace el panel con la sesión de quien importa.
mountTcFleetcheck(app, authenticate, requireModule("tyrecontrol"));

/*
 * Lectura de TyreControl desde Assist. Solo lectura: en esta fase el módulo no
 * escribe nada en TC. Va con el guarda del back-office porque es información
 * de oficina; la pantalla del técnico no se toca.
 *
 * Justo antes va la conciliación telemática, que lleva su propio guarda —sesión
 * de administrador de TyreControl— porque la usa el administrador de un CLIENTE
 * sobre su propia flota, y su empresa se deriva del perfil, nunca de la
 * petición. El orden no es indiferente: el router de abajo aplica
 * `requireSupervisorRole` con un `router.use()`, que corre para todo lo que
 * entre en `/api/tyrecontrol` aunque después ninguna de sus rutas encaje. Al
 * revés, la conciliación quedaría detrás de un guarda que no es el suyo y
 * respondería 401 a quien sí tiene permiso.
 */
app.use("/api/tyrecontrol/conciliacion", createConciliacionRouter());
app.use("/api/tyrecontrol/presencia-bases", createPresenciaRouter());
// Búsqueda de modelos de neumático con IA. Solo propone: crear sigue siendo
// cosa del panel, con la sesión de la persona y la RLS del catálogo.
app.use("/api/tyrecontrol/catalogo-ia", createCatalogoIARouter());
// Satélite de Google para el mapa de una base: la clave no sale del servidor.
app.use("/api/tyrecontrol/satelite", createSateliteRouter());
// La tablet dice dónde está. Solo escribe: el panel lo lee por Supabase.
app.use("/api/tyrecontrol/ubicacion", createUbicacionRouter());
// Kilómetros mensuales: mismo motivo que la conciliación para ir ANTES del router general.
app.use("/api/tyrecontrol/kilometraje-mensual", createKilometrajeMensualRouter());
app.use("/api/tyrecontrol/por-donde-rueda", createPorDondeRuedaRouter());
// El alta operativa va ANTES del router general de TyreControl, igual que el
// de kilometraje mensual: si no, la ruta genérica se lo come.
app.use("/api/tyrecontrol/alta-operativa", createAltaOperativaRouter());
app.use("/api/tyrecontrol/kilometraje-actual", createKilometrajeActualRouter());
app.use("/api/tyrecontrol/km-ficha", createKmFichaRouter());
app.use("/api/tyrecontrol/parte-proveedor", createParteProveedorRouter());
app.use("/api/tyrecontrol/parte-flotas", createParteFlotasRouter());
// El usuario del panel decide el alcance en TC (taller fijo o admin): ver contextoVehiculo.ts.
// Historial de asistencias en la ficha de un vehículo de TC (tyrecontrol/historialAsistencias.ts).
// Va ANTES de los routers con la guarda del panel: es para usuarios de TC. Con
// TC_HISTORIAL_ASISTENCIAS y TC_VINCULO_EMPRESA apagadas responde 404 sin tocar la base.
app.use("/api/tyrecontrol/vehiculos", createHistorialAsistenciasRouter({
  guardas: [authenticate, requireModule("tyrecontrol")],
  usuarioTc: async (req) => usuarioConPanelTc(req.authCtx?.userId),
  alcanceAssist: async (req) => {
    const usuario = await getAssistPanelUser(req);
    if (!usuario) return null;
    const rol = await getRoleFromRequestAsync(req);
    return rol === "admin" || rol === "supervisor" ? alcanceDePanel(usuario) : null;
  },
}));
// Fase 1 · F1-1: vínculo de cada vehículo con su empresa de TC (tyrecontrol/vinculoEmpresa.ts).
// Solo con TC_VINCULO_EMPRESA=1; apagada, estas rutas no existen.
if (vinculoEmpresaEncendido()) {
  app.use("/api/tyrecontrol", createVinculosRouter({ guarda: requireSupervisorRole, usuario: getAssistPanelUser }));
  // Fase 2 · unidad 1: operaciones de ruedas. Exige además TC_RUEDAS_OPERACIONES=1.
  montarOperacionesRuedas(app, { guarda: requireSupervisorRole, usuario: getAssistPanelUser });
  // Fase 2 · unidad 5: validación de oficina y bandeja. Exige además
  // TC_RUEDAS_OPERACIONES=1, TC_RUEDAS_EVIDENCIAS=1 y TC_RUEDAS_VALIDACION=1.
  montarValidacionRuedas(app, {
    guarda: requireSupervisorRole, usuario: getAssistPanelUser,
    // Lo mismo que exige PATCH /api/assist-panel-users para conceder el permiso de validador.
    esAdminPanel: async (req) => {
      const u = await getAssistPanelUser(req).catch(() => null);
      return u ? u.esAdmin === true : (await getRoleFromRequestAsync(req)) === "admin";
    },
  });
}
// Fase 2 · F2-2: evidencias de neumáticos en un bucket PRIVADO con URL firmada
// tras comprobar permisos (tyrecontrol/routerEvidencias.ts). Solo con
// TC_RUEDAS_EVIDENCIAS=1 y TC_VINCULO_EMPRESA=1; apagadas, las rutas no existen.
if (evidenciasEncendidas()) {
  app.use("/api", createEvidenciasRouter({
    guardaSupervisor: requireSupervisorRole,
    usuario: getAssistPanelUser,
    operador: getRoadsideOperatorFromRequest,
    almacen: almacenEvidenciasTc,
  }));
}
// Fase 2 · F2-1: plano real de ruedas de los vehículos vinculados (solo lectura).
// Solo con TC_VINCULO_EMPRESA=1 y TC_RUEDAS=1; apagadas, estas rutas no existen.
montarPlanoRuedas(app, { guardaPanel: requireSupervisorRole, usuario: getAssistPanelUser, guardaOperador: requireRoadsideOperator });
// Fase 2 · F2-4: hoja de reparación / sustitución / desmontaje (fotos obligatorias
// al enviar a validar, stock de la empresa del vehículo y rutas del técnico).
// Solo con TC_RUEDAS_HOJA=1 además de TC_VINCULO_EMPRESA, TC_RUEDAS,
// TC_RUEDAS_OPERACIONES y TC_RUEDAS_EVIDENCIAS; apagada, las rutas no existen.
montarHojaRuedas(app, { guarda: requireSupervisorRole, usuario: getAssistPanelUser, guardaOperador: requireRoadsideOperator });
app.use("/api/tyrecontrol", createTyreControlRouter(requireSupervisorRole, getAssistPanelUser));
mountCorreo(app, requireSupervisorRole);
app.use("/api/excepciones", createExcepcionesRouter(requireSupervisorRole));

/*
 * Valoración pública. SIN guarda a propósito: quien abre el enlace no tiene
 * sesión ni taller. El token es lo único que da acceso, y el propio router
 * lleva su límite de peticiones y su límite de tamaño de cuerpo.
 */
app.use("/api/public/satisfaction", createSatisfactionPublicRouter());

/*
 * Alta de operario por enlace. Dos montajes y a propósito: el del
 * encargado exige sesión de administrador y el del operario no exige
 * nada más que el token que lleva en la URL.
 */
// ¿Llegó el SMS del enlace? Va ANTES: en el router de abajo, `/:employeeId`
// se quedaría con «entregas».
app.use("/api/core/alta/entregas", createEntregaSmsRouter());
app.use("/api/core/alta", createAltaOperarioAdminRouter());
// La foto del empleado (una sola, normalizada, para todos los módulos).
app.use("/api/core/empleados", createFotoEmpleadoRouter());
// Las nóminas guardadas en la ficha: solo el superadministrador.
app.use("/api/core/empleados", createNominasEmpleadoRouter());
// Importar de las nóminas del mes los trabajadores que falten en Core.
app.use("/api/core/empleados", createImportarNominasRouter());
// Baja (y alta) de un empleado: la baja lo es en todos los módulos.
app.use("/api/core/empleados", createBajaEmpleadoRouter());
// Teléfono de empresa de la ficha (el que enseñan los módulos).
app.use("/api/core/empleados", createTelefonoEmpresaRouter());
// Número de trabajador por empresa (clave para enlazar módulos con Core).
app.use("/api/core/empleados", createNumeroTrabajadorRouter());
// Enlazar los usuarios de cada módulo con su persona de Core (fase B).
app.use("/api/core/enlaces", createEnlaceTrabajadoresRouter());
app.use("/api/public/alta", createAltaOperarioPublicRouter());

/*
 * Calidad: la ficha la puede ver quien ya ve la asistencia; la bandeja y las
 * acciones sobre expedientes, solo supervisión.
 */
app.use("/api/calidad", createCalidadRouter(
  requireOperarioRole, requireSupervisorRole, requireAdminRole));

/*
 * El callback de estado de las encuestas. Sin sesión —lo llama Twilio— pero con
 * firma obligatoria: es lo que separa un aviso de entrega de cualquiera que
 * quiera decir que un mensaje se entregó.
 */
app.use(RUTA_CALLBACK, createSatisfactionCallbackRouter());

/* =========================================================
   STATIC / SPA CATCH-ALL (must be after all API routes)
========================================================= */

app.use(express.static(path.join(__dirname, "../dist")));

/*
 * Un trozo que no existe es un 404, no el index.html.
 *
 * El panel carga cada sub-aplicación con `lazy()`, y el nombre del trozo lleva
 * un hash que cambia en cada compilación: /assets/TyreControlApp-<hash>.js.
 * Quien tuviera la pestaña abierta durante un despliegue sigue con el
 * index.html viejo en memoria y pide un trozo que aquí ya no está.
 *
 * Con el catch-all de abajo a secas, esa petición se llevaba el index.html con
 * un 200 y content-type text/html. Comprobado en Chromium contra el dist real:
 * el navegador rechaza el módulo ("Expected a JavaScript-or-Wasm module script
 * but the server responded with a MIME type of text/html"), el import se rompe
 * en pleno render y React desmonta el árbol entero. Pantalla en blanco, y a
 * refrescar a mano.
 *
 * Devolver 404 no arregla por sí solo la pantalla —eso lo hace
 * RecuperarDespliegue en el panel, recargando— pero es lo que hace que el
 * fallo se pueda reconocer en vez de disfrazarse de página.
 *
 * Se limita a /assets/ a propósito: ahí y solo ahí deja Vite lo que lleva
 * hash, así que ninguna ruta del panel puede caer aquí por accidente.
 */
app.use("/assets", (_req, res) => {
  res.status(404).type("text/plain").send("No existe. Seguramente es de una versión anterior del panel.");
});

app.get(/.*/, (_req, res) => {
  res.sendFile(path.join(__dirname, "../dist/index.html"));
});

app.use((_req, res) => {
  res.status(404).json({ error: "Ruta no encontrada" });
});

app.use(
  (
    error: any,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    console.error("Unhandled server error:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
);

/* =========================================================
   START SERVER
========================================================= */
// ─────────────────────────────────────────────────────────────
// Auto "En camino": si la furgoneta asignada se aleja >500 m del taller sin
// que el operario haya pulsado "En camino", se activa solo (con ETA y
// WhatsApp, como el botón). Salvaguarda: solo se dispara si antes vimos la
// furgoneta DENTRO del radio tras la asignación ("armada"), para no marcar
// en camino a furgonetas asignadas cuando ya estaban en ruta.
// ─────────────────────────────────────────────────────────────
// Radio de salida del taller: Configuración → Tiempos y radios (500 m si no se ha cambiado).
function radioSalidaTallerM(): number {
  return ajustesActuales().radioSalidaTallerM;
}
let autoEnCaminoRunning = false;

async function activarEnCaminoAutomatico(
  assistanceId: number,
  origen: { lat: number; lng: number }
) {
  const current = await db.query(
    `SELECT * FROM roadside_assistances WHERE id = $1 AND status = 'asignada' LIMIT 1`,
    [assistanceId]
  );
  if (!current.rows.length) return; // alguien la cambió entre medias
  const row = current.rows[0];
  const now = Date.now();

  // ETA solo si hay destino (sin coordenadas se activa igualmente, sin ruta)
  let eta: { minutos: number; kilometros: string } | null = null;
  const destLat = normalizeNullableNumber(row.latitude);
  const destLng = normalizeNullableNumber(row.longitude);
  if (destLat != null && destLng != null) {
    try {
      eta = await calcularETA(origen, { lat: destLat, lng: destLng });
    } catch (e: any) {
      console.error(`auto en-camino #${assistanceId}: ETA fallida:`, e?.message);
    }
  }

  const result = await db.query(
    `UPDATE roadside_assistances
     SET status = 'en_camino',
         "enCaminoAutomatico" = true,
         "departedAtMs" = COALESCE("departedAtMs", $2),
         "etaMinutos" = COALESCE($3, "etaMinutos"),
         "etaKm" = COALESCE($4, "etaKm"),
         "updatedAtMs" = $2
     WHERE id = $1 RETURNING *`,
    [assistanceId, now, eta?.minutos ?? null, eta?.kilometros ?? null]
  );
  const updated = normalizeRoadsideAssistanceRow(result.rows[0]);

  await db.query(
    `INSERT INTO roadside_assistance_events ("assistanceId", status, note, "createdBy", "createdAtMs")
     VALUES ($1, 'en_camino', 'Automático: la furgoneta salió del taller (Webfleet)', 'auto-webfleet', $2)`,
    [assistanceId, now]
  );

  // WhatsApp de "en camino" al cliente (igual que el botón), una sola vez
  if (updated.customerPhone && !row.whatsappEnCaminoEnviado) {
    try {
      const trackingUrl = `${getPublicAppBaseUrl({} as express.Request)}/seguimiento/${updated.trackingToken}`;
      const waResult = await sendRoadsideStatusWhatsApp(updated, "en_camino", {
        etaMinutos: updated.etaMinutos,
        etaKm: updated.etaKm,
        trackingUrl,
      });
      if (waResult?.status === "sent") {
        await db.query(
          `UPDATE roadside_assistances
           SET "whatsappEnCaminoEnviado" = true, "whatsappEnCaminoAt" = $2 WHERE id = $1`,
          [assistanceId, now]
        );
      }
    } catch (waErr: any) {
      console.error(`auto en-camino #${assistanceId}: WhatsApp fallido:`, waErr?.message);
    }
  }

  await syncTechRoadsideOccupation(updated.id, updated.status, updated.assignedTechName);
  console.log(`Auto en-camino: asistencia #${assistanceId} activada (furgoneta a >${radioSalidaTallerM()} m del taller)`);
}

async function vigilarSalidaDelTaller() {
  if (autoEnCaminoRunning) return; // sin solapes si Webfleet tarda
  autoEnCaminoRunning = true;
  try {
    const asignadas = await db.query(
      `SELECT id, "webfleetVehicleId", "autoEnCaminoArmada", "workshopId"
       FROM roadside_assistances
       WHERE status = 'asignada' AND "webfleetVehicleId" IS NOT NULL`
    );
    if (!asignadas.rows.length) return;

    // Una sola llamada trae la posición de toda la flota
    const { url, headers } = buildWebfleetRequest("showObjectReportExtern");
    const response = await fetch(url, { headers });
    if (!response.ok) return;
    const data = await jsonAjeno(response);
    if (data?.errorCode) return;
    const vehicles = Array.isArray(data) ? data : data?.data ?? [];
    const posByObj = new Map<string, { lat: number; lng: number }>();
    for (const v of vehicles) {
      const lat = Number(v.latitude_mdeg) / 1_000_000;
      const lng = Number(v.longitude_mdeg) / 1_000_000;
      if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
        posByObj.set(String(v.objectno), { lat, lng });
      }
    }

    for (const a of asignadas.rows) {
      const pos = posByObj.get(String(a.webfleetVehicleId));
      if (!pos) continue;
      // Cada asistencia sale de SU taller.
      const wcfg = await getWorkshopConfig(a.workshopId ?? null);
      const wlat = parseFloat(wcfg.taller_lat);
      const wlng = parseFloat(wcfg.taller_lng);
      if (!Number.isFinite(wlat) || !Number.isFinite(wlng)) continue;
      const dist = haversineDistanceM(pos.lat, pos.lng, wlat, wlng);
      if (dist <= radioSalidaTallerM()) {
        // Furgoneta vista en el taller: se arma el disparo automático
        if (a.autoEnCaminoArmada !== true) {
          await db.query(
            `UPDATE roadside_assistances SET "autoEnCaminoArmada" = true WHERE id = $1`,
            [a.id]
          );
        }
      } else if (a.autoEnCaminoArmada === true) {
        await activarEnCaminoAutomatico(Number(a.id), pos);
      }
    }
  } catch (e: any) {
    console.error("vigilarSalidaDelTaller error:", e?.message);
  } finally {
    autoEnCaminoRunning = false;
  }
}

function startAutoEnCaminoWatcher() {
  // Sin credenciales de Webfleet no hay posiciones: el chequeo saldrá vacío
  setInterval(() => void vigilarSalidaDelTaller(), 60_000);
  console.log(`Auto en-camino: vigilancia activa (radio ${radioSalidaTallerM()} m, cada 60 s)`);
}

/**
 * Prepara el esquema de un módulo sin poder tumbar el arranque.
 *
 * Antes, cualquier fallo aquí hacía `process.exit(1)` y el servicio no llegaba
 * a abrir el puerto. Eso convertía un tropiezo pasajero de la base —una
 * sentencia que se pasa del `statement_timeout`, un cerrojo que tarda— en una
 * caída de TODO el SaaS: ni Connect, ni Licencias, ni Cash, ni el panel. Y como
 * el proceso moría sin soltar sus conexiones, el reintento se encontraba el
 * mismo cerrojo pillado y volvía a morir; el servicio no salía solo del bucle.
 *
 * Las migraciones son idempotentes y la base ya tiene el esquema puesto desde
 * hace meses: servir con un esquema que quizá no se ha podido repasar es mucho
 * mejor que no servir nada. El fallo se registra bien visible para que se vea
 * en los logs del despliegue.
 */
async function prepararEsquema(nombre: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    console.error(
      `[ARRANQUE] No se ha podido preparar el esquema de ${nombre}. ` +
        "El servidor arranca igualmente; revisa este error cuanto antes.",
      error
    );
  }
}

initDb()
  // Taller: las tablas de mantenimiento, las de usuarios del panel y las
  // plantillas de serie. Va la primera porque no depende de nadie y porque
  // los manejadores ya no las preparan por su cuenta.
  .then(() => prepararEsquema("Taller", initTallerEsquema))
  .then(() => prepararEsquema("Integration Hub", initIntegrationHub))
  .then(() => prepararEsquema("Licencias", initLicenses))
  .then(() => prepararEsquema("Connect Pro", initConnect))
  .then(() => prepararEsquema("Envíos externos", initDispatch))
  // Después de Connect y de los envíos: su migración lee de las tablas de los
  // dos para traerse el histórico que ya existía.
  .then(() => prepararEsquema("Diario de asistencias", initEventLog))
  // Mobilink Driver: solo tablas driver_*. Apunta a asistencias de Assist y de
  // Central por (sistema, id), sin claves ajenas, así que basta con que exista.
  .then(() => (driverEncendido() ? prepararEsquema("Mobilink Driver", initDriver) : undefined))
  // Después del diario: registrar un documento anota un evento.
  .then(() => prepararEsquema("Documentos", initDocumentos))
  .then(() => prepararEsquema("Mapeo TyreControl", initMapeoEmpresas))
  .then(() => prepararEsquema("Sincronización TyreControl", initTyreControlAssist))
  // F1-1: tablas y disparador del vínculo por empresa del vehículo, solo con la
  // llave. Apagada se quita el disparador para que la cola no crezca sin nadie
  // que la vacíe.
  .then(() => prepararEsquema("Vínculos TyreControl", async () => {
    if (vinculoEmpresaEncendido()) {
      await initVinculos(); arrancarColaVinculos(); await initRuedas();
      // Fase 2 · unidad 6: cola de operaciones de ruedas. Solo con TC_RUEDAS_COLA=1 (y las de la unidad 1).
      await initColaRuedas(); arrancarColaRuedas();
      if (historialAsistenciasEncendido()) await initHistorialAsistencias();
    }
    else await apagarVinculos();
  }))
  // F2-2: permiso «validador de neumáticos» por usuario (columna en
  // assist_panel_users) y evidencias en el bucket privado. Solo con las llaves.
  .then(() => prepararEsquema("Permisos y evidencias de ruedas TC", async () => {
    if (vinculoEmpresaEncendido()) await initPermisosRuedas();
    // F2-5: política de facturación por empresa de TC (D10). Solo con la llave de validación.
    if (validacionEncendida()) await initPoliticaFacturacion();
    if (evidenciasEncendidas()) {
      await initEvidencias();
      void asegurarBucketUnaVez(await almacenEvidenciasTc())
        .catch((e) => console.error("[TC evidencias] bucket privado:", e?.message ?? e));
    }
  }))
  // Después de documentos: los recordatorios miran qué documentación falta.
  .then(() => prepararEsquema("Correo del expediente", initCorreo))
  .then(() => prepararEsquema("Bandeja y costes", initExcepciones))
  .then(() => prepararEsquema("Mobilink Cash", initCash))
  .then(() => prepararEsquema("MC Central", initCentral))
  // Después de Cash, que asegura app_auditoria: el disparador escribe en ella.
  // Taller de la asistencia deducido de técnico y furgoneta (assist/tallerAutomatico.ts).
  .then(() => prepararEsquema("Taller automático de asistencias", initTallerAutomatico))
  .then(() => prepararEsquema("Tacógrafos", initTacografos))
  // Therefore: expedientes de las incidencias que llegan por correo. No
  // depende de ningún otro esquema, así que su sitio en la cadena da igual;
  // va detrás de Tacógrafos por ser el último módulo que se añadió.
  .then(() => prepararEsquema("Therefore", initTherefore))
  // Recepciones: control de la recepción física de mercancía de proveedores.
  // No toca el almacén ni el stock; sólo sus tablas rcp_*.
  .then(() => prepararEsquema("Recepciones", initRecepciones))
  // OR Manuales: los blocs de órdenes de reparación en papel y sus escaneos.
  // Sólo sus tablas orm_*; no depende de ningún otro esquema.
  .then(() => prepararEsquema("OR Manuales", initOrManuales))
  // Satisfaction: encuestas y casos de calidad. No engancha todavía con el
  // cierre de asistencias — solo crea el esquema y siembra las plantillas.
  .then(() => prepararEsquema("Satisfaction", initSatisfaction))
  // Self Storage: aplica supabase/migrations/self_storage/*.sql (idempotentes).
  // Sólo tablas self_storage_*; no depende de ningún otro esquema.
  .then(() => prepararEsquema("Self Storage", initSelfStorage))
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Servidor backend en puerto ${PORT}`);
      void conectarPersistenciaLimites(); // bloqueos de login que sobreviven a un reinicio
      startAgendaWhatsAppReminderChecker();
      startWorkshopAutoStandbyChecker();
      startRellenoKmAsistencias(); // km de las cerradas, para las estadísticas
      startRecobrosNotifierChecker();
      startCaducidadRecordatoriosChecker(); // avisos WhatsApp/SMS de caducidad de tacógrafo
      startWebfleetSync(); // sincronización periódica de "vehículos en base"
      startSelfStorageJobs(); // Self Storage: facturación manual, vencimientos, impagos, avisos
      startMantenimientoAvisos(); // avisos automáticos de revisiones (próximas/vencidas)
      startCheckpointMail(); // informe del arco CheckPoint por correo (apagado sin credenciales)
      startIntegrationWorker(); // reproceso de operaciones de integración RETRY_PENDING
      startThereforeWorkers(); // análisis de los albaranes que van llegando por correo
      startThereforeBuzon(); // el buzón de Therefore (apagado sin credenciales)
      startThereforeDiario(); // prioridad que envejece y autocierre, cada hora
      startRecepcionesBuzon(); // los correos de pedidos y albaranes de proveedores (apagado sin credenciales)
      startOrManualesWorker(); // saca de "procesando" los lotes de escaneos que murieron con un reinicio
      startLicenseWorker(); // estados y avisos de vencimiento de licencias
      startSaasLicenseWorker(); // caducidad de app_licencias (SaaS fase 2)
      startConnectWorker(); // Connect Pro: sync core→partner y entrega de webhooks
      startDispatchWorker(); // reintentos de subcontratación a plataformas externas
      startCorreoWorker(); // recordatorios de documentación pendiente
      // Satisfaction: encola lo que ya puede enviarse y caduca lo vencido.
      // Todavía no manda nada; el envío real llega con WhatsApp.
      startSatisfactionWorker();
      startAutoEnCaminoWatcher(); // auto "En camino" al salir la furgoneta del taller
      startCashErpWorker(); // Mobilink Cash: outbox de cobros/pagos hacia la ERP
      // Mobilink Cash: eventos de dominio hacia MC Central. Sin transporte
      // registrado no hace nada: la cola espera destino (fase 3).
      startCashEventWorker();
      // Repaso quincenal de la flota telemática: enlaza las coincidencias
      // exactas, guarda el recuento que ve el menú y avisa por correo. La
      // cadencia sale de la marca guardada, no de este arranque.
      startConciliacionQuincenal();
      startPresenciaBases(); // barrido de "vehículos en bases" desde telemática
      // Rellenos de km mensuales que un despliegue dejó a medias. Son horas de
      // peticiones a gotas: sin esto, cada reinicio los pararía en silencio.
      startRellenoKilometraje();
      startRellenoRevisiones(); // kilometraje del histórico de revisiones
      startRellenoDiario(); // y cada mañana, el de las revisiones de los últimos días
      startPorDondeRueda(); // km por tipo de vía de los vehículos marcados, cada mañana
      startLecturasAparato(); // foto diaria de gasóleo, horas de motor y peso por eje
    });
  })
  .catch((error) => {
    // Solo llega aquí si falla `initDb`, que es la conexión con la base del
    // núcleo: sin ella no hay nada que servir. Los esquemas de los módulos ya
    // no pueden caer por aquí, van envueltos en `prepararEsquema`.
    console.error("Error conectando con la base de datos del núcleo:", error);
    process.exit(1);
  });
