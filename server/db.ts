import { initReferencias } from "./cobros/referencias.ts";
import { MODULOS_SAAS } from "../src/modules/modulosSaas.ts";
import pg from "pg";
import dotenv from "dotenv";

dotenv.config();

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL no está configurada");
}

/**
 * Supabase exige TLS; un PostgreSQL local (desarrollo o el contenedor de las
 * pruebas de integración) no lo ofrece y rechaza la conexión con "The server
 * does not support SSL connections". Se decide por la propia URL, así que en
 * producción no cambia nada.
 */
const esLocal =
  /@(localhost|127\.0\.0\.1|::1|postgres)[:/]/i.test(process.env.DATABASE_URL) ||
  process.env.PGSSLMODE === "disable";

/**
 * Máximo de conexiones del pool por instancia. Por defecto 10 (el de `pg`), que
 * es lo que había. PG_POOL_MAX sirve para los entornos con un pooler en modo
 * SESIÓN y pocos clientes (staging: 15 en Supabase): durante un despliegue
 * conviven la instancia vieja y la nueva, y 2 × 10 se pasaba del límite
 * (EMAXCONNSESSION). El modo transacción (6543) no vale como arreglo: los
 * cerrojos consultivos de sesión (planificador de Self Storage, esquemas de
 * Connect y Self Storage) se toman en una conexión y se sueltan en otra.
 */
export function maxPool(valor = process.env.PG_POOL_MAX): number {
  const n = Number(valor);
  return Number.isInteger(n) && n >= 2 && n <= 100 ? n : 10;
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: esLocal ? false : { rejectUnauthorized: false },
  max: maxPool(),
});

export async function initDb() {
  // `payments` (cobros con Stripe) solo existía en la base de producción: nadie
  // la creaba desde el código, así que en una base nueva todos los endpoints de
  // /api/payments reventaban y el ALTER de abajo fallaba en silencio. En la base
  // que ya existe esto es un no-op.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      reference TEXT NOT NULL,
      customer_name TEXT NOT NULL DEFAULT '',
      customer_phone TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      stripe_session_id TEXT,
      stripe_payment_intent_id TEXT,
      payment_url TEXT,
      paid_at_ms BIGINT,
      created_at_ms BIGINT NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS payments_reference_idx ON payments (reference);
    CREATE INDEX IF NOT EXISTS payments_session_idx ON payments (stripe_session_id);
  `);

  await pool.query(`
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
  `).catch(() => {});

  /*
   * Plantillas de cobro. `terms_text` no es un duplicado del texto que hay en
   * el código: es LO QUE ACEPTÓ ESE CLIENTE, con sus importes y con la
   * redacción del día en que pagó. Si mañana se cambia la plantilla, los cobros
   * viejos tienen que seguir contando lo que se aceptó entonces.
   */
  await pool.query(`
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS template_id TEXT NOT NULL DEFAULT 'libre';
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS total_amount_cents INTEGER;
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS terms_text TEXT NOT NULL DEFAULT '';
  `).catch(() => {});

  /*
   * La asistencia, cuando la hay, aparte de la referencia.
   *
   * Antes eran lo mismo: la referencia se tecleaba con el número de asistencia
   * y el webhook la usaba para marcar la señal en `jobs`. Con la referencia
   * repartida automáticamente eso ya no vale —el cobro nº 33 no tiene nada que
   * ver con la asistencia 33—, así que el vínculo pasa a ser un dato propio y
   * opcional.
   */
  await pool.query(`
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS job_id INTEGER;
  `).catch(() => {});

  await initReferencias(pool);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS rules (
      id SERIAL PRIMARY KEY,
      text TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quick_templates (
      id SERIAL PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      area TEXT NOT NULL,
      mode TEXT NOT NULL,
      "allowedTechs" TEXT,
      "priorityOrder" TEXT,
      "standardMinutes" INTEGER
    );

    CREATE TABLE IF NOT EXISTS techs (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      blocked BOOLEAN NOT NULL DEFAULT false,
      "currentJobId" INTEGER,
      competencies TEXT NOT NULL DEFAULT '{}',
      priorities TEXT NOT NULL DEFAULT '{}',
      avatar TEXT,
      "roadsideOperatorCode" TEXT,
      "statusChangedAtMs" BIGINT,
      "statusTotals" TEXT NOT NULL DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id SERIAL PRIMARY KEY,
      area TEXT NOT NULL,
      plate TEXT NOT NULL,
      urgent BOOLEAN NOT NULL DEFAULT false,
      status TEXT NOT NULL,
      "assignedNames" TEXT NOT NULL DEFAULT '[]',
      reason TEXT NOT NULL,
      "customerName" TEXT NOT NULL DEFAULT '',
      "customerPhone" TEXT NOT NULL DEFAULT '',
      "createdAtMs" BIGINT NOT NULL,
      "startedAtMs" BIGINT,
      "closedAtMs" BIGINT,
      template TEXT,
      "quickEntryLabel" TEXT,
      "quickEntryMode" TEXT,
      "actualMinutes" INTEGER,
      "workedAccumulatedMinutes" INTEGER DEFAULT 0,
      "pausedAccumulatedMinutes" INTEGER DEFAULT 0,
      "pausedAtMs" BIGINT,
      "finishedWhatsappSentAtMs" BIGINT,
      "finishedWhatsappSid" TEXT
    );

    CREATE TABLE IF NOT EXISTS job_assignments (
      id SERIAL PRIMARY KEY,
      "jobId" INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      "techName" TEXT NOT NULL,
      role TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS logs (
      id DOUBLE PRECISION PRIMARY KEY,
      time TEXT NOT NULL,
      text TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scheduled_jobs (
      id BIGINT PRIMARY KEY,
      data JSONB NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS roadside_assistances (
      id SERIAL PRIMARY KEY,
      "workshopId" TEXT,
      status TEXT NOT NULL DEFAULT 'pendiente',
      priority TEXT NOT NULL DEFAULT 'normal',
      "customerName" TEXT NOT NULL DEFAULT '',
      "customerPhone" TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      "googleMapsUrl" TEXT,
      latitude DOUBLE PRECISION,
      longitude DOUBLE PRECISION,
      plate TEXT NOT NULL DEFAULT '',
      "vehicleDescription" TEXT,
      "webfleetVehicleId" TEXT,
      "assignedTechName" TEXT,
      "assignedVehicleName" TEXT,
      "trackingToken" TEXT NOT NULL UNIQUE,
      "trackingWhatsappSentAtMs" BIGINT,
      "trackingWhatsappSid" TEXT,
      notes TEXT,
      "createdAtMs" BIGINT NOT NULL,
      "assignedAtMs" BIGINT,
      "departedAtMs" BIGINT,
      "arrivedAtPointMs" BIGINT,
      "finishedAtMs" BIGINT,
      "arrivedAtWorkshopMs" BIGINT,
      "cancelledAtMs" BIGINT,
      "updatedAtMs" BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS roadside_assistance_events (
      id SERIAL PRIMARY KEY,
      "assistanceId" INTEGER NOT NULL REFERENCES roadside_assistances(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      note TEXT,
      "createdBy" TEXT,
      "createdAtMs" BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS roadside_assistance_files (
      id SERIAL PRIMARY KEY,
      "assistanceId" INTEGER NOT NULL REFERENCES roadside_assistances(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      url TEXT NOT NULL,
      "fileName" TEXT,
      "createdAtMs" BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS roadside_vehicles (
      id SERIAL PRIMARY KEY,
      "workshopId" TEXT,
      name TEXT NOT NULL,
      plate TEXT,
      "webfleetVehicleId" TEXT,
      notes TEXT,
      active BOOLEAN NOT NULL DEFAULT true,
      "createdAtMs" BIGINT NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    );
  `);

  await pool.query(`
    ALTER TABLE jobs
    ADD COLUMN IF NOT EXISTS "customerName" TEXT NOT NULL DEFAULT '';

    ALTER TABLE jobs
    ADD COLUMN IF NOT EXISTS "customerPhone" TEXT NOT NULL DEFAULT '';

    ALTER TABLE jobs
    ADD COLUMN IF NOT EXISTS "finishedWhatsappSentAtMs" BIGINT;

    ALTER TABLE jobs
    ADD COLUMN IF NOT EXISTS "finishedWhatsappSid" TEXT;
  `);

  await pool.query(`
    ALTER TABLE quick_templates
    ADD COLUMN IF NOT EXISTS "standardMinutes" INTEGER;
  `);

  await pool.query(`
    ALTER TABLE techs
    ADD COLUMN IF NOT EXISTS "statusChangedAtMs" BIGINT;
  `);

  await pool.query(`
    ALTER TABLE techs
    ADD COLUMN IF NOT EXISTS "roadsideOperatorCode" TEXT;
  `);

  await pool.query(`
    ALTER TABLE techs
    ADD COLUMN IF NOT EXISTS "statusTotals" TEXT NOT NULL DEFAULT '{}';
  `);

  await pool.query(`
    ALTER TABLE techs
    ADD COLUMN IF NOT EXISTS "roadsideCapable" BOOLEAN NOT NULL DEFAULT false;
  `);

  await pool.query(`
    ALTER TABLE techs
    ADD COLUMN IF NOT EXISTS "currentRoadsideAssistanceId" INTEGER;
  `);

  // APK Mobilink Taller: marca qué técnicos pueden crear/asignar trabajos
  await pool.query(`
    ALTER TABLE techs
    ADD COLUMN IF NOT EXISTS "es_supervisor" BOOLEAN NOT NULL DEFAULT false;
  `);

  // APK Mobilink Taller: taller (workshop) al que pertenece el trabajo
  await pool.query(`
    ALTER TABLE jobs
    ADD COLUMN IF NOT EXISTS "workshopId" TEXT;
  `);

  // Unidad móvil asignada al trabajo (área "movil"): mientras el trabajo está
  // en curso la furgoneta no está disponible para asistencias en carretera.
  // Se guarda el id (integridad) y el nombre (es lo que cruza roadside, que
  // referencia las furgonetas por nombre en "assignedVehicleName").
  await pool.query(`
    ALTER TABLE jobs
    ADD COLUMN IF NOT EXISTS "assignedVehicleId" INTEGER;

    ALTER TABLE jobs
    ADD COLUMN IF NOT EXISTS "assignedVehicleName" TEXT;
  `);

  // APK Mobilink Taller: fotos adjuntas a un trabajo
  await pool.query(`
    CREATE TABLE IF NOT EXISTS job_files (
      id SERIAL PRIMARY KEY,
      "jobId" INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      "fileName" TEXT,
      "techName" TEXT,
      "createdAtMs" BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS job_files_job_idx ON job_files("jobId");
  `);

  // Distingue la firma del cliente de las fotos del trabajo. Van a la misma
  // tabla porque son el mismo tipo de adjunto, pero la firma es única por
  // trabajo y se enseña aparte.
  await pool.query(`
    ALTER TABLE job_files
    ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT 'foto';
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS scheduled_jobs (
      id BIGINT PRIMARY KEY,
      data JSONB NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    );
  `);

  await pool.query(`
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "workshopId" TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'normal';

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "vehicleDescription" TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "webfleetVehicleId" TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "assignedVehicleName" TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "trackingWhatsappSentAtMs" BIGINT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "trackingWhatsappSid" TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS notes TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "operatorLat" DOUBLE PRECISION;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "operatorLng" DOUBLE PRECISION;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "operatorLocationAtMs" BIGINT;

    -- La última posición de la TABLET, aparte: operatorLat/Lng la pisan
    -- también las lecturas de Webfleet, y para usarla de respaldo hay que
    -- saber de dónde viene (server/core/posicionDoble.ts).
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "tabletLat" DOUBLE PRECISION;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "tabletLng" DOUBLE PRECISION;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "tabletLocationAtMs" BIGINT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "plateMismatch" BOOLEAN NOT NULL DEFAULT false;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "plateRemolque" TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "esRemolque" BOOLEAN NOT NULL DEFAULT false;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "origen" TEXT NOT NULL DEFAULT 'taller';

    -- Nº de expediente que asigna Central a las asistencias que vienen de la red
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "expedienteCentral" TEXT;

    /*
     * Conductor que firma la reparación.
     *
     * Estas dos columnas llevaban tiempo leyéndose y escribiéndose desde
     * server/index.ts (el normalizador y el endpoint de firma del parte) pero
     * NINGUNA migración las creaba: existían solo porque alguien las añadió a
     * mano en la base de producción. Sobre una base nueva —una copia para
     * pruebas, un entorno de staging— esos endpoints fallaban con «column
     * does not exist». Se añaden aquí para que la base se pueda reconstruir
     * desde cero.
     */
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "conductorNombre" TEXT;
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "conductorDni" TEXT;

    /*
     * El instante en que empezó la reparación.
     *
     * Faltaba: el código lo lee (normalizeRoadsideAssistanceRow), lo escribe
     * (getRoadsideStatusTimestampField lo devuelve para inicio_reparacion)
     * y lo pinta el informe PDF, pero la columna no se creaba en ningún sitio.
     * En una base nueva, poner una asistencia en «Reparando» reventaba con
     * «column does not exist»; en la de producción existe de antes, así que el
     * fallo solo se veía al desplegar desde cero o al montar la base de las
     * pruebas.
     */
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "inicioReparacionAtMs" BIGINT;

    -- Auto "En camino": se arma cuando la furgoneta asignada se ve DENTRO del
    -- radio del taller; al salir del radio (>500 m) se activa el estado solo.
    -- Evita falsos positivos si se asigna una furgoneta que ya esta en ruta.
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "autoEnCaminoArmada" BOOLEAN NOT NULL DEFAULT false;

    -- Quien registro la salida: true si la puso el vigilante de Webfleet en
    -- lugar del tecnico. La APK lo necesita para no atribuirle al tecnico una
    -- pulsacion que no hizo (ni al reves).
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "enCaminoAutomatico" BOOLEAN NOT NULL DEFAULT false;

    -- Hora de inicio del estado "en camino a taller" (el resto de estados ya
    -- tienen su marca de tiempo propia)
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "enCaminoBaseAtMs" BIGINT;

    -- Quién SOLICITA la asistencia (puede ser distinto del cliente al que se
    -- realiza el servicio: aseguradora, gestor de flota, otra empresa…)
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "solicitanteEmpresa" TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "solicitanteNombre" TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "solicitanteTelefono" TEXT;

    -- Nº de autorización o de cita que da quien solicita: lo pide después la
    -- aseguradora o el gestor de flota para pagar el servicio.
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "solicitanteAutorizacion" TEXT;

    -- El ENLACE con la ficha del cliente, no una copia de su nombre.
    --
    -- Los tres campos de arriba son texto libre y por eso se duplicaban: la
    -- misma empresa escrita de cinco maneras no es la misma empresa para
    -- nadie —ni para el ERP, ni para un listado por cliente—. Al elegir del
    -- maestro se guarda su id, y el texto se conserva al lado a propósito:
    -- es lo que se escribió ESE día, y si mañana el cliente cambia de nombre
    -- o de teléfono la asistencia antigua tiene que seguir contando lo que
    -- pasó. Mismo criterio que "subcontrataSnapshot".
    --
    -- Nullable y sin tocar nada existente: una asistencia escrita a mano
    -- sigue siendo válida, solo que sin enlace.
    -- Sin REFERENCES, igual que "clienteFacturacionId" y "proveedorTallerId",
    -- y no por descuido: las tablas «connect_*» las crea otro módulo que corre
    -- DESPUÉS de éste. Con la clave ajena, una base de datos nueva reventaba
    -- aquí con «relation "connect_clients" does not exist» y no llegaba ni a
    -- arrancar. Lo encontró la suite completa sobre una base recreada.
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "solicitanteClienteId" INTEGER;

    -- Qué persona de esa ficha llamó. Los contactos viven en
    -- connect_workshop_contacts con ownerType='client', que es la tabla de
    -- contactos generalizada; no hay una tabla propia de contactos de cliente
    -- y no hacía falta crearla.
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "solicitanteContactoId" INTEGER;

    -- Se consulta por cliente para ordenar los frecuentes por uso.
    CREATE INDEX IF NOT EXISTS idx_roadside_solicitante_cliente
      ON roadside_assistances ("solicitanteClienteId")
      WHERE "solicitanteClienteId" IS NOT NULL;

    -- La cola de un operario: detrás de QUÉ asistencia espera ésta su turno.
    --
    -- Lo que se guarda es el enlace, no un «en espera» de sí o no. Estar en
    -- espera se DEDUCE —src/modules/colaEspera.ts—: esta asistencia espera si
    -- aquella por la que espera sigue abierta. Así, en cuanto la de delante se
    -- cierra la siguiente se suelta sola, sin depender de que nada la apague.
    --
    -- Sin REFERENCES a la propia tabla a propósito: si alguien borra la
    -- asistencia de delante, preferimos una cola suelta a un borrado que falla
    -- o que arrastra la de detrás.
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "esperaTrasId" INTEGER;

    -- Se consulta al cerrar una asistencia, para soltar a las que la esperaban.
    CREATE INDEX IF NOT EXISTS idx_roadside_espera_tras
      ON roadside_assistances ("esperaTrasId")
      WHERE "esperaTrasId" IS NOT NULL;

    -- Subcontratación: a quién se le encarga el servicio y a quién se factura.
    -- OJO con los nombres: "workshopId" ya existe en esta tabla y es el taller
    -- PROPIO (el del inquilino, TEXT). El taller subcontratado es otra cosa y
    -- va en "proveedorTallerId", que apunta a connect_workshops.
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "proveedorId" INTEGER;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "proveedorTallerId" INTEGER;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "proveedorContactoId" INTEGER;

    -- Cliente al que se factura, que no siempre es quien solicita.
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "clienteFacturacionId" INTEGER;

    -- Cómo eran proveedor, taller y contacto EN EL MOMENTO del servicio: si
    -- mañana cambia el email o la dirección del taller, una asistencia de hace
    -- meses tiene que seguir contando con qué datos se gestionó.
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "subcontrataSnapshot" TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "subcontrataSnapshotAtMs" BIGINT;

    -- Subcontratadas sin seguimiento: cuando el servicio lo hace un taller de
    -- la red no hay operario nuestro con la APK, así que nadie va marcando los
    -- ocho estados y la asistencia se queda en «Asignada» para siempre.
    --
    -- Es una marca ORTOGONAL, no un estado nuevo: el estado operativo sigue
    -- siendo el que era y esto solo dice que nadie lo va a ir moviendo. Un
    -- estado más en el flujo tocaría los contadores de la pantalla, el PDF, el
    -- espejo de Connect y la página pública de seguimiento; esto no toca nada
    -- de eso. Mismo principio que el expediente administrativo, que ya es
    -- independiente del estado del servicio.
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "sinSeguimiento" BOOLEAN NOT NULL DEFAULT false;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "sinSeguimientoAtMs" BIGINT;

    -- El número de autorización que damos NOSOTROS al taller subcontratado
    -- para que lo ponga en su albarán y en su factura.
    --
    -- OJO: no confundir con "solicitanteAutorizacion", que es la autorización
    -- ENTRANTE, la que nos da la aseguradora o el gestor de flota. Son dos
    -- cosas distintas y mezclarlas es un lío de facturación.
    --
    -- Se guarda aunque su valor salga del id de la asistencia: hace falta
    -- poder BUSCAR por él cuando llega la factura con ese número escrito, y el
    -- día que haya que autorizar dos veces el mismo servicio a dos talleres
    -- una columna se amplía y un id no.
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "autorizacionTaller" TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "autorizacionTallerAtMs" BIGINT;

    -- Buscar por la autorización es el caso de uso principal: llega la factura
    -- del taller con «AST-137» escrito y hay que dar con el expediente.
    -- La primera versión generó «A-137». Se unificó con la referencia del
    -- expediente, «AST-137», que es la que ya viaja en el asunto de los correos
    -- al taller: dos números casi idénticos obligaban al taller a elegir bien
    -- entre ellos, y la mitad de las veces habría puesto el otro.
    --
    -- Sólo toca las del formato viejo y sólo si coinciden con su propio id, así
    -- que es idempotente y no puede pisar una autorización escrita a mano.
    UPDATE roadside_assistances
       SET "autorizacionTaller" = 'AST-' || id
     WHERE "autorizacionTaller" = 'A-' || id;

    CREATE INDEX IF NOT EXISTS idx_roadside_autorizacion_taller
      ON roadside_assistances ("autorizacionTaller")
      WHERE "autorizacionTaller" IS NOT NULL;

    -- Kilómetros DEL SERVICIO que anota el técnico al finalizar (no el
    -- cuentakilómetros). Los usa el espejo económico de Connect para cobrar
    -- los kilómetros de más; el tiempo NO se anota: va de la creación a la
    -- llegada al taller, y esos instantes ya existen.
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "serviceKm" INTEGER;

    -- Compartir con Central: furgonetas y técnicos visibles para la red (por defecto no)
    ALTER TABLE roadside_vehicles
    ADD COLUMN IF NOT EXISTS "compartidoCentral" BOOLEAN NOT NULL DEFAULT false;

    ALTER TABLE techs
    ADD COLUMN IF NOT EXISTS "compartidoCentral" BOOLEAN NOT NULL DEFAULT false;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "descripcionAveria" TEXT;

    -- Km de la asistencia (Webfleet o tablet), guardados al cerrarla para las
    -- estadísticas: pedirlos todos a Webfleet cada vez sería lentísimo.
    -- "kmCalculadoAtMs" marca que ya se intentó, haya salido o no.
    ALTER TABLE roadside_assistances ADD COLUMN IF NOT EXISTS "kmRecorridos" DOUBLE PRECISION;
    ALTER TABLE roadside_assistances ADD COLUMN IF NOT EXISTS "kmFuente" TEXT;
    ALTER TABLE roadside_assistances ADD COLUMN IF NOT EXISTS "kmCalculadoAtMs" BIGINT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "trabajosARealizar" TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "knownPlaceId" INTEGER;

    -- Salidas de taller (server/core/salidasTaller.ts): misma tabla que las
    -- asistencias, con tipo 'salida' y el motivo. "enPuntoVisto" es el apunte
    -- del vigilante GPS: furgoneta vista dentro del radio del destino.
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT 'asistencia';

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS motivo TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "enPuntoVisto" BOOLEAN NOT NULL DEFAULT false;

    CREATE TABLE IF NOT EXISTS roadside_known_places (
      id SERIAL PRIMARY KEY,
      nombre TEXT NOT NULL,
      tipo TEXT NOT NULL DEFAULT 'otro',
      direccion TEXT,
      lat DOUBLE PRECISION NOT NULL,
      lng DOUBLE PRECISION NOT NULL,
      "clientId" INTEGER,
      "clientName" TEXT,
      notas TEXT,
      "createdBy" TEXT,
      active BOOLEAN NOT NULL DEFAULT true,
      "createdAtMs" BIGINT NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS rkp_active_idx ON roadside_known_places(active);
    CREATE INDEX IF NOT EXISTS rkp_client_idx ON roadside_known_places("clientId");

    CREATE TABLE IF NOT EXISTS processed_actions (
      action_id TEXT PRIMARY KEY,
      "createdAtMs" BIGINT NOT NULL
    );

    /*
     * La última posición de la tablet de cada operario, para el Mapa flota.
     * Una fila por operario: se pisa con cada envío y se borra al cerrar
     * sesión (server/tablets/posicionTablet.ts).
     */
    /*
     * El rastro de la tablet de cada operario: todas sus posiciones, para el
     * informe de recorrido del día (server/tablets/recorrido.ts). Se guarda
     * 90 días y luego se borra solo.
     */
    /*
     * Mensajes entre la oficina y la tablet del operario de una asistencia
     * (server/mensajes/mensajesAsistencia.ts).
     */
    CREATE TABLE IF NOT EXISTS asistencia_mensajes (
      id BIGSERIAL PRIMARY KEY,
      "assistanceId" INTEGER NOT NULL,
      "techName" TEXT NOT NULL,
      de TEXT NOT NULL,
      texto TEXT NOT NULL,
      urgente BOOLEAN NOT NULL DEFAULT false,
      autor TEXT,
      "creadoAtMs" BIGINT NOT NULL,
      "recibidoAtMs" BIGINT,
      "leidoAtMs" BIGINT
    );
    CREATE INDEX IF NOT EXISTS asistencia_mensajes_asist_idx ON asistencia_mensajes("assistanceId");
    CREATE INDEX IF NOT EXISTS asistencia_mensajes_pend_idx
      ON asistencia_mensajes("techName") WHERE "leidoAtMs" IS NULL;
    -- También en una OTF: el mensaje es de una asistencia o de una OTF.
    ALTER TABLE asistencia_mensajes ADD COLUMN IF NOT EXISTS "otfId" INTEGER;
    ALTER TABLE asistencia_mensajes ALTER COLUMN "assistanceId" DROP NOT NULL;
    CREATE INDEX IF NOT EXISTS asistencia_mensajes_otf_idx ON asistencia_mensajes("otfId");

    CREATE TABLE IF NOT EXISTS tablet_rastro (
      id BIGSERIAL PRIMARY KEY,
      "techName" TEXT NOT NULL,
      lat DOUBLE PRECISION NOT NULL,
      lng DOUBLE PRECISION NOT NULL,
      "accuracyM" DOUBLE PRECISION,
      "speedKmh" DOUBLE PRECISION,
      "atMs" BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tablet_rastro_tech_at_idx ON tablet_rastro("techName", "atMs");

    CREATE TABLE IF NOT EXISTS tablet_posicion (
      "techName" TEXT PRIMARY KEY,
      lat DOUBLE PRECISION NOT NULL,
      lng DOUBLE PRECISION NOT NULL,
      "accuracyM" DOUBLE PRECISION,
      "speedKmh" DOUBLE PRECISION,
      "atMs" BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS roadside_operator_track (
      id SERIAL PRIMARY KEY,
      "assistanceId" INTEGER NOT NULL,
      lat DOUBLE PRECISION NOT NULL,
      lng DOUBLE PRECISION NOT NULL,
      "ts" BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS rot_assist_idx ON roadside_operator_track("assistanceId");

    /*
     * El rastro del técnico, al nivel del de Assist Lite.
     *
     * Guardaba solo punto y hora, y con eso no se puede ni descartar un punto
     * malo —sin saber su precisión, un punto con ±200 m pesa igual que uno
     * bueno— ni separar la ida de la vuelta al calcular los kilómetros.
     *
     * Las tres columnas son NULLABLE a propósito: las filas que ya existen se
     * quedan como están y se siguen leyendo igual. El estado lo pone el
     * SERVIDOR con el que tiene la asistencia al recibir el punto, así que
     * empieza a haberlo sin esperar a que nadie actualice la app.
     */
    ALTER TABLE roadside_operator_track ADD COLUMN IF NOT EXISTS "accuracyM" DOUBLE PRECISION;
    ALTER TABLE roadside_operator_track ADD COLUMN IF NOT EXISTS "speedKmh" DOUBLE PRECISION;
    ALTER TABLE roadside_operator_track ADD COLUMN IF NOT EXISTS status TEXT;
    CREATE INDEX IF NOT EXISTS rot_assist_ts_idx
      ON roadside_operator_track("assistanceId", "ts");

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "redirectionLat" DOUBLE PRECISION;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "redirectionLng" DOUBLE PRECISION;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "redirectedAtMs" BIGINT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "redirectedToId" INTEGER;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "redirectedFromId" INTEGER;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "waStatus" TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "waStatusAtMs" BIGINT;

    ALTER TABLE roadside_assistance_files
    ADD COLUMN IF NOT EXISTS "detectedPlate" TEXT;

    -- Cuándo se hizo la foto o la firma en la tablet (no cuándo llegó: sin
    -- cobertura llega horas después). Ver server/horaCaptura.ts.
    ALTER TABLE roadside_assistance_files
    ADD COLUMN IF NOT EXISTS "capturadaAtMs" BIGINT;

    CREATE INDEX IF NOT EXISTS roadside_assistances_status_idx
      ON roadside_assistances(status);

    CREATE INDEX IF NOT EXISTS roadside_assistances_workshop_idx
      ON roadside_assistances("workshopId");

    CREATE INDEX IF NOT EXISTS roadside_assistance_events_assistance_idx
      ON roadside_assistance_events("assistanceId");

    -- Los ficheros SIEMPRE se piden por asistencia, y nunca hubo índice: cada
    -- consulta era un recorrido de la tabla entera. Se notaba poco mientras
    -- solo se miraban de una en una al abrir la galería; con el listado de
    -- activas trayendo las fotos de cada tarjeta serían doscientos recorridos
    -- por refresco, y la lista se refresca sola.
    CREATE INDEX IF NOT EXISTS roadside_assistance_files_assistance_idx
      ON roadside_assistance_files("assistanceId");

    CREATE TABLE IF NOT EXISTS roadside_vehicles (
      id SERIAL PRIMARY KEY,
      "workshopId" TEXT,
      name TEXT NOT NULL,
      plate TEXT,
      "webfleetVehicleId" TEXT,
      notes TEXT,
      active BOOLEAN NOT NULL DEFAULT true,
      "createdAtMs" BIGINT NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    );

    ALTER TABLE roadside_vehicles
    ADD COLUMN IF NOT EXISTS "workshopId" TEXT;

    ALTER TABLE roadside_vehicles
    ADD COLUMN IF NOT EXISTS plate TEXT;

    ALTER TABLE roadside_vehicles
    ADD COLUMN IF NOT EXISTS "webfleetVehicleId" TEXT;

    ALTER TABLE roadside_vehicles
    ADD COLUMN IF NOT EXISTS notes TEXT;

    ALTER TABLE roadside_vehicles
    ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true;

    CREATE INDEX IF NOT EXISTS roadside_vehicles_workshop_idx
      ON roadside_vehicles("workshopId");

    CREATE INDEX IF NOT EXISTS roadside_vehicles_active_idx
      ON roadside_vehicles(active);
  `);

  // ── Multi-taller Assist ──
  // Una empresa (= licencia) puede tener varios talleres. Cada taller ve solo
  // sus propias asistencias, pero puede ver el estado + ubicación + técnico de
  // las unidades móviles de los demás talleres de la MISMA empresa.
  // `licenseId` es el id de la fila `licenses` (empresa). Sin FK dura para no
  // acoplar el orden de init entre db.ts y el módulo de licencias; se indexa.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS assist_talleres (
      id SERIAL PRIMARY KEY,
      "licenseId" INTEGER,
      nombre TEXT NOT NULL,
      direccion TEXT,
      telefono TEXT,
      "codigoInterno" TEXT,
      activo BOOLEAN NOT NULL DEFAULT true,
      "createdAtMs" BIGINT NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS assist_talleres_license_idx
      ON assist_talleres("licenseId");
    CREATE INDEX IF NOT EXISTS assist_talleres_activo_idx
      ON assist_talleres(activo);

    -- El técnico pertenece a un taller (Assist multi-taller).
    ALTER TABLE techs
    ADD COLUMN IF NOT EXISTS "tallerId" INTEGER;

    -- Taller real (assist_talleres.id) al que pertenece cada asistencia y cada
    -- unidad móvil. Convive con el "workshopId" TEXT existente hasta migrar.
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "tallerId" INTEGER;

    ALTER TABLE roadside_vehicles
    ADD COLUMN IF NOT EXISTS "tallerId" INTEGER;

    CREATE INDEX IF NOT EXISTS roadside_assistances_taller_idx
      ON roadside_assistances("tallerId");

    /*
     * Las métricas de satisfacción cuentan asistencias TERMINADAS dentro de un
     * periodo, y agrupan por cliente y por proveedor. Parcial sobre
     * «finishedAtMs IS NOT NULL» porque las que siguen abiertas no entran nunca
     * en ese recuento y no tienen por qué ocupar el índice.
     */
    CREATE INDEX IF NOT EXISTS roadside_assistances_finalizadas_idx
      ON roadside_assistances("tallerId", "finishedAtMs")
      WHERE "finishedAtMs" IS NOT NULL;
    CREATE INDEX IF NOT EXISTS roadside_assistances_cliente_idx
      ON roadside_assistances("clienteFacturacionId")
      WHERE "clienteFacturacionId" IS NOT NULL;
    CREATE INDEX IF NOT EXISTS roadside_assistances_proveedor_idx
      ON roadside_assistances("proveedorTallerId")
      WHERE "proveedorTallerId" IS NOT NULL;
    CREATE INDEX IF NOT EXISTS roadside_vehicles_taller_idx
      ON roadside_vehicles("tallerId");
    CREATE INDEX IF NOT EXISTS techs_taller_idx
      ON techs("tallerId");

    -- Aislamiento del panel web por taller: mapea el usuario del hub (Supabase
    -- auth user id) a su taller. "esAdmin" = ve todos los talleres (selector).
    -- Se combina con app_usuarios.es_superadmin (que también da acceso total).
    CREATE TABLE IF NOT EXISTS assist_panel_users (
      "userId" TEXT PRIMARY KEY,
      username TEXT,
      "tallerId" INTEGER,
      "esAdmin" BOOLEAN NOT NULL DEFAULT false,
      "updatedAtMs" BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS assist_panel_users_taller_idx
      ON assist_panel_users("tallerId");
  `);

  // ── Órdenes de Trabajo de Flota (OTF) ──
  await pool.query(`
    CREATE TABLE IF NOT EXISTS otf (
      id SERIAL PRIMARY KEY,
      "workshopId" TEXT,
      "clientName" TEXT NOT NULL DEFAULT '',
      "clientId" INTEGER,
      "knownPlaceId" INTEGER,
      "baseName" TEXT,
      direccion TEXT,
      lat DOUBLE PRECISION,
      lng DOUBLE PRECISION,
      "fechaProgramadaMs" BIGINT,
      status TEXT NOT NULL DEFAULT 'planificada',
      "assignedTechName" TEXT,
      "assignedVehicleName" TEXT,
      "webfleetVehicleId" TEXT,
      notas TEXT,
      "arrivedAtBaseMs" BIGINT,
      "finishedAtMs" BIGINT,
      "firmaUrl" TEXT,
      "firmanteNombre" TEXT,
      "firmanteDni" TEXT,
      "createdAtMs" BIGINT NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS otf_status_idx ON otf(status);
    CREATE INDEX IF NOT EXISTS otf_tech_idx ON otf("assignedTechName");

    -- Detrás de QUÉ asistencia de carretera espera esta OTF.
    --
    -- Una OTF para un operario que está en una asistencia ya no se rechaza:
    -- se crea y queda pendiente hasta que la cierre. Lo que se guarda es el
    -- enlace, no un «en espera» de sí o no: la OTF espera mientras esa
    -- asistencia siga abierta, y deja de esperar sola en cuanto se cierra,
    -- sin depender de que nada la apague. Mismo criterio que la cola de
    -- asistencias (src/modules/colaEspera.ts). Sin REFERENCES: las tablas de
    -- asistencias y OTF las crean módulos distintos y en otro orden.
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "esperaAsistenciaId" INTEGER;

    -- Seguimiento como el de una asistencia (src/modules/seguimientoOtf.ts):
    -- salida del taller, vuelta y llegada, las tres por GPS de la furgoneta.
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "departedAtMs" BIGINT;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "enCaminoBaseAtMs" BIGINT;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "arrivedAtWorkshopMs" BIGINT;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "salidaArmada" BOOLEAN NOT NULL DEFAULT false;

    -- Cuándo vio el operario la OTF en la tablet. Mientras es null, la tablet
    -- la avisa como nueva (con sonido) y la marca en la pestaña. Al crear la
    -- columna, las OTF que ya existían se dan por vistas: si no, cada operario
    -- recibiría de golpe un aviso por cada OTF abierta que ya conoce.
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_name = 'otf' AND column_name = 'vistaAtMs'
      ) THEN
        ALTER TABLE otf ADD COLUMN "vistaAtMs" BIGINT;
        UPDATE otf SET "vistaAtMs" = "updatedAtMs";
      END IF;
    END $$;

    CREATE TABLE IF NOT EXISTS otf_trabajos (
      id SERIAL PRIMARY KEY,
      "otfId" INTEGER NOT NULL REFERENCES otf(id) ON DELETE CASCADE,
      plate TEXT,
      "plateRemolque" TEXT,
      "tipoVehiculo" TEXT,
      "trabajoPlantilla" TEXT,
      "detalleManual" TEXT,
      trabajo TEXT,
      status TEXT NOT NULL DEFAULT 'pendiente',
      origen TEXT NOT NULL DEFAULT 'oficina',
      "creadoPorTecnico" TEXT,
      "motivoAltaCampo" TEXT,
      "fechaAltaCampoMs" BIGINT,
      observaciones TEXT,
      "requiereAprobacion" BOOLEAN NOT NULL DEFAULT false,
      "aprobadoPor" TEXT,
      "fechaAprobacionMs" BIGINT,
      "createdAtMs" BIGINT NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS otf_trabajos_otf_idx ON otf_trabajos("otfId");
    -- Tiempo de cada trabajo, por qué no se hizo, y la matrícula leída de la
    -- foto (para avisar si no es el vehículo del trabajo).
    -- Visita cerrada sin nadie de la base para firmar (botón en la tablet).
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "sinResponsable" BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE otf_trabajos ADD COLUMN IF NOT EXISTS "iniciadoAtMs" BIGINT;
    ALTER TABLE otf_trabajos ADD COLUMN IF NOT EXISTS "finalizadoAtMs" BIGINT;
    ALTER TABLE otf_trabajos ADD COLUMN IF NOT EXISTS "motivoNoRealizado" TEXT;
    ALTER TABLE otf_trabajos ADD COLUMN IF NOT EXISTS "explicacionNoRealizado" TEXT;
    -- Cambio de neumáticos: posiciones, neumático del catálogo de TyreControl
    -- (server/otf/neumaticosTc.ts) y el resultado de registrar el montaje allí.
    ALTER TABLE otf_trabajos ADD COLUMN IF NOT EXISTS neumaticos JSONB;
    -- País de la matrícula, cuando la forma no lo dice (una francesa y una
    -- italiana son iguales). Solo decide cómo se dibuja la placa. NULL = se
    -- deduce. Ver src/modules/matriculaEs.ts.
    ALTER TABLE otf_trabajos ADD COLUMN IF NOT EXISTS "paisMatricula" TEXT;
    ALTER TABLE roadside_assistances ADD COLUMN IF NOT EXISTS "paisMatricula" TEXT;
    ALTER TABLE otf_trabajos ADD COLUMN IF NOT EXISTS "tcMontaje" JSONB;
    ALTER TABLE otf_trabajos ADD COLUMN IF NOT EXISTS "matriculaLeida" TEXT;
    ALTER TABLE otf_trabajos ADD COLUMN IF NOT EXISTS "matriculaNoCoincide" BOOLEAN NOT NULL DEFAULT false;
    -- La matrícula de la foto manda (server/otf/matriculaFoto.ts): sustituye a
    -- la del trabajo, y la que puso la oficina queda aquí.
    ALTER TABLE otf_trabajos ADD COLUMN IF NOT EXISTS "platePlanificada" TEXT;
    -- Los que ya tenían una lectura distinta, de antes de esta regla: se
    -- corrigen igual (una sola vez: después ya no quedan con el aviso).
    UPDATE otf_trabajos
       SET "platePlanificada" = COALESCE("platePlanificada", plate),
           plate = "matriculaLeida",
           "paisMatricula" = NULL,
           "matriculaNoCoincide" = false
     WHERE "matriculaNoCoincide" = true AND "matriculaLeida" IS NOT NULL AND length("matriculaLeida") >= 4;
    -- Lo marcado de la lista de comprobación al finalizar ([{texto, hecho, valor}]).
    ALTER TABLE otf_trabajos ADD COLUMN IF NOT EXISTS checklist JSONB;
    -- Aviso al responsable de la base al llegar, y correo del informe.
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "telefonoAviso" TEXT;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "emailInforme" TEXT;
    -- Persona de contacto en la base: la tablet la muestra con «Llamar» y
    -- «WhatsApp». También se guarda en la base, para la siguiente OTF.
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "contactoNombre" TEXT;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "contactoTelefono" TEXT;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "contactoCargo" TEXT;
    ALTER TABLE roadside_known_places ADD COLUMN IF NOT EXISTS "contactoNombre" TEXT;
    ALTER TABLE roadside_known_places ADD COLUMN IF NOT EXISTS "contactoTelefono" TEXT;
    ALTER TABLE roadside_known_places ADD COLUMN IF NOT EXISTS "contactoCargo" TEXT;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "avisoLlegadaAtMs" BIGINT;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "avisoLlegadaResultado" TEXT;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "informeEnviadoAtMs" BIGINT;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "informeResultado" TEXT;
    -- Seguimiento de la OTF para el cliente (server/otf/seguimiento.ts): el
    -- enlace público y los dos correos (al salir, con el enlace; al volver al
    -- taller, con el informe del recorrido).
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "trackingToken" TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS otf_tracking_token_idx ON otf ("trackingToken") WHERE "trackingToken" IS NOT NULL;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "seguimientoAvisoAtMs" BIGINT;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "seguimientoAvisoResultado" TEXT;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "seguimientoInformeAtMs" BIGINT;
    ALTER TABLE otf ADD COLUMN IF NOT EXISTS "seguimientoInformeResultado" TEXT;

    -- Neumáticos y material montados en cada trabajo (server/otf/mejoras.ts).
    CREATE TABLE IF NOT EXISTS otf_trabajo_material (
      id SERIAL PRIMARY KEY,
      "trabajoId" INTEGER NOT NULL REFERENCES otf_trabajos(id) ON DELETE CASCADE,
      "otfId" INTEGER NOT NULL,
      tipo TEXT NOT NULL DEFAULT 'neumatico',
      descripcion TEXT NOT NULL,
      marca TEXT,
      estado TEXT,
      cantidad INTEGER NOT NULL DEFAULT 1,
      "creadoPor" TEXT,
      "createdAtMs" BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS otf_trabajo_material_otf_idx ON otf_trabajo_material("otfId");

    -- Catálogo de plantillas de trabajos OTF ("Revisar presiones", etc.).
    -- Sustituye el texto libre de trabajoPlantilla por opciones consistentes
    -- (también de cara al código de línea al presupuestar en el ERP).
    CREATE TABLE IF NOT EXISTS otf_plantillas (
      id SERIAL PRIMARY KEY,
      nombre TEXT NOT NULL UNIQUE,
      descripcion TEXT,
      activo BOOLEAN NOT NULL DEFAULT true,
      "createdAtMs" BIGINT NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    );

    -- Los puntos a comprobar en un trabajo de esta plantilla (presiones, par…).
    ALTER TABLE otf_plantillas ADD COLUMN IF NOT EXISTS checklist JSONB NOT NULL DEFAULT '[]'::jsonb;

    CREATE TABLE IF NOT EXISTS otf_trabajo_files (
      id SERIAL PRIMARY KEY,
      "trabajoId" INTEGER NOT NULL REFERENCES otf_trabajos(id) ON DELETE CASCADE,
      "otfId" INTEGER NOT NULL,
      kind TEXT NOT NULL,
      url TEXT NOT NULL,
      "createdAtMs" BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS otf_trabajo_files_trabajo_idx ON otf_trabajo_files("trabajoId");
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS tech_breaks (
      id SERIAL PRIMARY KEY,
      "techName" TEXT NOT NULL,
      "breakType" TEXT NOT NULL,
      "startedAtMs" BIGINT NOT NULL,
      "endedAtMs" BIGINT DEFAULT NULL,
      "jobId" INT DEFAULT NULL
    );

    -- Taller al que pertenece el técnico.
    --
    -- Hasta ahora no existía, y el panel filtraba con belongsToWorkshop
    -- leyendo un tech.workshopId que nunca venía: normalizeWorkshopId
    -- convierte el nulo en el taller por defecto, así que TODOS los técnicos
    -- eran de Tarragona por omisión, no por decisión de nadie.
    --
    -- Se deja en NULL a propósito para las filas que ya existen: el valor
    -- nulo se sigue leyendo como el taller por defecto, así que nada cambia
    -- hasta que alguien asigne un taller desde la pantalla de Personal.
    ALTER TABLE techs ADD COLUMN IF NOT EXISTS "workshopId" TEXT DEFAULT NULL;

    ALTER TABLE techs ADD COLUMN IF NOT EXISTS "workshopPin" TEXT DEFAULT NULL;
    ALTER TABLE techs ADD COLUMN IF NOT EXISTS phone TEXT DEFAULT NULL;

    -- PIN del portal de taller hasheado (PBKDF2, ver server/core/credentials.ts).
    -- "workshopPin" queda solo para los PIN heredados en claro: en el primer
    -- login correcto se re-guardan aquí y se borra el valor en claro.
    ALTER TABLE techs ADD COLUMN IF NOT EXISTS "workshopPinHash" TEXT DEFAULT NULL;
    ALTER TABLE techs ADD COLUMN IF NOT EXISTS "workshopPinSalt" TEXT DEFAULT NULL;

    -- Paso 2 de la unificación de usuarios: vínculo con la persona de Core.
    -- La tabla techs está clavada por "name" y todo su histórico (partes,
    -- pausas, cobros, asistencias) apunta por nombre. Ese histórico NO se toca:
    -- esta columna solo sirve para las lecturas nuevas y para dejar de dar de
    -- alta al mismo técnico dos veces.
    --
    -- La clave foránea contra sea_employees va en la migración manual
    -- 010_techs_employee_id.sql, no aquí: esa tabla la crean las migraciones de
    -- Supabase y en una base recién creada (la de la CI) todavía no existe.
    ALTER TABLE techs ADD COLUMN IF NOT EXISTS employee_id UUID DEFAULT NULL;
  `);

  await pool.query(`
    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "whatsappEnCaminoEnviado" BOOLEAN NOT NULL DEFAULT false;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "whatsappEnCaminoAt" BIGINT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "reportToken" TEXT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "whatsappAsignadaSentAtMs" BIGINT;

    ALTER TABLE roadside_assistances
    ADD COLUMN IF NOT EXISTS "whatsappFinalizadaSentAtMs" BIGINT;
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS roadside_assistances_report_token_idx
      ON roadside_assistances("reportToken")
      WHERE "reportToken" IS NOT NULL;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS companies (
      id SERIAL PRIMARY KEY,
      "workshopId" TEXT,
      nombre TEXT NOT NULL,
      nif TEXT,
      telefono TEXT,
      email TEXT,
      tipo TEXT NOT NULL DEFAULT 'otro',
      "createdAtMs" BIGINT NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS companies_nombre_idx ON companies(nombre);
    CREATE INDEX IF NOT EXISTS companies_workshop_idx ON companies("workshopId");

    CREATE TABLE IF NOT EXISTS roadside_backoffice (
      id SERIAL PRIMARY KEY,
      "assistanceId" INTEGER NOT NULL UNIQUE REFERENCES roadside_assistances(id) ON DELETE CASCADE,

      -- Bloque 1: Contactos
      "solicitanteNombre" TEXT,
      "solicitanteTelefono" TEXT,
      "solicitanteWhatsapp" TEXT,
      "solicitanteEmail" TEXT,
      "conductorTelefono" TEXT,
      "responsableNombre" TEXT,
      "responsableTelefono" TEXT,
      "responsableCargo" TEXT,
      "autorizadorNombre" TEXT,
      "autorizadorTelefono" TEXT,
      "autorizadorCargo" TEXT,

      -- Bloque 2: Empresas
      "empresaSolicitanteNombre" TEXT,
      "empresaSolicitanteTelefono" TEXT,
      "empresaSolicitanteEmail" TEXT,
      "empresaServicioNombre" TEXT,
      "empresaServicioCif" TEXT,
      "empresaServicioTelefono" TEXT,
      "empresaFacturacionNombre" TEXT,
      "empresaFacturacionCif" TEXT,
      "empresaFacturacionEmail" TEXT,
      "expedienteExterno" TEXT,
      "referenciaCliente" TEXT,
      "referenciaAutorizacion" TEXT,

      -- Bloque 3: Operativa
      "tiposAsistencia" TEXT,
      "tipoVehiculo" TEXT,
      "estadoVehiculo" TEXT,
      "ubicacionIncidencia" TEXT,

      -- Bloque 4: Vehículo
      marca TEXT,
      modelo TEXT,
      color TEXT,
      vin TEXT,
      kilometraje INTEGER,
      "medidaNeumatico" TEXT,
      "ejeAfectado" TEXT,
      "posicionRueda" TEXT,
      "vehiculoCargado" BOOLEAN,
      mercancia TEXT,
      adr BOOLEAN,

      -- Bloque 5: Facturación
      facturable BOOLEAN DEFAULT true,
      "pendienteAutorizacion" BOOLEAN DEFAULT false,
      garantia BOOLEAN DEFAULT false,
      interna BOOLEAN DEFAULT false,
      "importeAcordado" NUMERIC(10,2),
      "observacionesFacturacion" TEXT,

      "createdAtMs" BIGINT NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS roadside_backoffice_assistance_idx ON roadside_backoffice("assistanceId");
    CREATE INDEX IF NOT EXISTS roadside_backoffice_expediente_idx ON roadside_backoffice("expedienteExterno");
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS whatsapp_messages (
      id SERIAL PRIMARY KEY,
      message_sid TEXT NOT NULL UNIQUE,
      from_phone TEXT NOT NULL,
      profile_name TEXT,
      body TEXT,
      num_media INTEGER NOT NULL DEFAULT 0,
      media_urls TEXT,
      raw_payload TEXT,
      processed BOOLEAN NOT NULL DEFAULT false,
      assistance_draft_id INTEGER,
      created_at BIGINT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS whatsapp_messages_sid_idx ON whatsapp_messages(message_sid);
    CREATE INDEX IF NOT EXISTS whatsapp_messages_created_idx ON whatsapp_messages(created_at DESC);

    CREATE TABLE IF NOT EXISTS assistance_drafts (
      id SERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'whatsapp',
      source_message_id INTEGER,
      extracted_json TEXT,
      confidence TEXT NOT NULL DEFAULT 'medium',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS assistance_drafts_status_idx ON assistance_drafts(status);
    CREATE INDEX IF NOT EXISTS assistance_drafts_created_idx ON assistance_drafts(created_at DESC);
  `);

  // ── WhatsApp Capture Sessions ─────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS whatsapp_capture_sessions (
      id SERIAL PRIMARY KEY,
      job_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      started_at BIGINT NOT NULL,
      ended_at BIGINT,
      created_by TEXT,
      ai_suggestions TEXT,
      CONSTRAINT whatsapp_capture_sessions_status_check CHECK (status IN ('ACTIVE','CLOSED'))
    );
    CREATE INDEX IF NOT EXISTS wcs_job_idx ON whatsapp_capture_sessions(job_id);
    CREATE INDEX IF NOT EXISTS wcs_status_idx ON whatsapp_capture_sessions(status);

    -- Estado del análisis IA. Antes se deducía de ai_suggestions IS NULL, lo que
    -- hacía indistinguible "analizando" de "falló y no se va a recuperar".
    ALTER TABLE whatsapp_capture_sessions ADD COLUMN IF NOT EXISTS ai_status TEXT;
    ALTER TABLE whatsapp_capture_sessions ADD COLUMN IF NOT EXISTS ai_error TEXT;
    ALTER TABLE whatsapp_capture_sessions ADD COLUMN IF NOT EXISTS ai_started_at BIGINT;

    -- Un único número de WhatsApp para todo el ecosistema: la sesión de
    -- captura puede pertenecer a una asistencia del core (job_id), a una de
    -- Central Pro (connect_assistance_id) o a un alta que aún no existe
    -- (ambas a null; se vincula al crear la asistencia).
    ALTER TABLE whatsapp_capture_sessions ALTER COLUMN job_id DROP NOT NULL;
    ALTER TABLE whatsapp_capture_sessions ADD COLUMN IF NOT EXISTS connect_assistance_id INTEGER;
    CREATE INDEX IF NOT EXISTS wcs_connect_idx
      ON whatsapp_capture_sessions(connect_assistance_id);

    -- Para qué se abrió la captura: decide qué prompt usa el análisis con IA.
    -- 'assistance' (por defecto) es lo de siempre; 'workshop' es el alta de un
    -- taller de la red que llega por WhatsApp (ficha de Google, tarjeta…).
    ALTER TABLE whatsapp_capture_sessions ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'assistance';

    CREATE TABLE IF NOT EXISTS whatsapp_capture_messages (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES whatsapp_capture_sessions(id) ON DELETE CASCADE,
      job_id INTEGER NOT NULL,
      message_sid TEXT UNIQUE,
      from_phone TEXT,
      message_type TEXT NOT NULL DEFAULT 'text',
      text_content TEXT,
      media_url TEXT,
      media_stored_url TEXT,
      latitude DOUBLE PRECISION,
      longitude DOUBLE PRECISION,
      address TEXT,
      contact_name TEXT,
      contact_phone TEXT,
      raw_payload TEXT,
      received_at BIGINT NOT NULL,
      processed BOOLEAN NOT NULL DEFAULT false,
      CONSTRAINT wcm_type_check CHECK (message_type IN ('text','location','contact','image','video','audio','document'))
    );
    CREATE INDEX IF NOT EXISTS wcm_session_idx ON whatsapp_capture_messages(session_id);
    CREATE INDEX IF NOT EXISTS wcm_job_idx ON whatsapp_capture_messages(job_id);
    CREATE INDEX IF NOT EXISTS wcm_received_idx ON whatsapp_capture_messages(received_at DESC);

    ALTER TABLE whatsapp_capture_messages
      ADD COLUMN IF NOT EXISTS transcript TEXT;
    ALTER TABLE whatsapp_capture_messages
      ADD COLUMN IF NOT EXISTS transcript_status TEXT DEFAULT 'none';
    -- Va DESPUES de crear la tabla, no antes: sobre una base ya existente daba
    -- igual el orden, pero sobre una vacia rompia el arranque entero con
    -- 'relation "whatsapp_capture_messages" does not exist'. Lo destapo el
    -- contenedor de PostgreSQL de las pruebas de integracion.
    ALTER TABLE whatsapp_capture_messages ALTER COLUMN job_id DROP NOT NULL;

    -- Por qué NO se guardó la copia de un adjunto, cuando no se guardó.
    --
    -- Hasta ahora el fallo iba al log del servidor y nada más, y el log no lo
    -- mira nadie hasta que las fotos llevan días sin verse. Con el motivo en
    -- la fila, el panel lo enseña donde iría la foto y quien lo ve sabe si es
    -- Twilio, es el almacén o es otra cosa, sin tener que entrar a ningún log.
    ALTER TABLE whatsapp_capture_messages
      ADD COLUMN IF NOT EXISTS media_error TEXT;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS cobros (
      id SERIAL PRIMARY KEY,
      asistencia_id INTEGER REFERENCES roadside_assistances(id) ON DELETE SET NULL,
      operario_name TEXT NOT NULL DEFAULT '',
      cliente_nombre TEXT NOT NULL DEFAULT '',
      telefono TEXT NOT NULL DEFAULT '',
      concepto TEXT NOT NULL DEFAULT '',
      importe_total DECIMAL(10,2) NOT NULL DEFAULT 0,
      importe_cobrado DECIMAL(10,2),
      estado TEXT NOT NULL DEFAULT 'pendiente',
      metodo_pago TEXT,
      fecha_cobro BIGINT,
      observaciones TEXT NOT NULL DEFAULT '',
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cobros_operario_idx ON cobros(operario_name);
    CREATE INDEX IF NOT EXISTS cobros_asistencia_idx ON cobros(asistencia_id);
    CREATE INDEX IF NOT EXISTS cobros_estado_idx ON cobros(estado);
  `);

  await pool.query(`
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "observacionesReparacion" TEXT
  `).catch(() => {});

  await pool.query(`
    CREATE TABLE IF NOT EXISTS workshop_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    );
  `);

  // Recordatorios de caducidad (tacógrafo y, en el futuro, ITV/revisiones/etc.)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS recordatorios_caducidad (
      id BIGSERIAL PRIMARY KEY,
      "workshopId" TEXT,
      cliente_nombre TEXT NOT NULL DEFAULT '',
      vehiculo TEXT NOT NULL DEFAULT '',
      matricula TEXT NOT NULL DEFAULT '',
      telefono TEXT NOT NULL DEFAULT '',

      unidad TEXT NOT NULL DEFAULT '',
      tipo_caducidad TEXT NOT NULL DEFAULT 'tacografo',
      fecha_caducidad TEXT NOT NULL,
      dias_antelacion INTEGER NOT NULL DEFAULT 15,
      fecha_aviso TEXT NOT NULL,
      dias_antelacion2 INTEGER NOT NULL DEFAULT 7,
      fecha_aviso2 TEXT NOT NULL DEFAULT '',
      whatsapp2_estado TEXT NOT NULL DEFAULT 'pendiente',
      sms2_estado TEXT NOT NULL DEFAULT 'pendiente',
      whatsapp2_sid TEXT,
      sms2_sid TEXT,
      whatsapp2_enviado_en_ms BIGINT,
      sms2_enviado_en_ms BIGINT,

      enviar_whatsapp BOOLEAN NOT NULL DEFAULT true,
      enviar_sms BOOLEAN NOT NULL DEFAULT true,

      estado TEXT NOT NULL DEFAULT 'PENDIENTE',
      whatsapp_estado TEXT NOT NULL DEFAULT 'pendiente',
      sms_estado TEXT NOT NULL DEFAULT 'pendiente',

      whatsapp_sid TEXT,
      sms_sid TEXT,
      whatsapp_enviado_en_ms BIGINT,
      sms_enviado_en_ms BIGINT,
      ultimo_error TEXT,

      cita_id BIGINT,
      observaciones TEXT NOT NULL DEFAULT '',

      creado_en_ms BIGINT NOT NULL,
      actualizado_en_ms BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS recordatorios_caducidad_estado_idx
      ON recordatorios_caducidad(estado);
    CREATE INDEX IF NOT EXISTS recordatorios_caducidad_fecha_aviso_idx
      ON recordatorios_caducidad(fecha_aviso);
    CREATE INDEX IF NOT EXISTS recordatorios_caducidad_matricula_idx
      ON recordatorios_caducidad(matricula);
    CREATE UNIQUE INDEX IF NOT EXISTS recordatorios_caducidad_unico_idx
      ON recordatorios_caducidad(matricula, tipo_caducidad, fecha_caducidad)
      WHERE estado NOT IN ('CANCELADO', 'CADUCADO');
  `);

  // Fase 2: nº de unidad + segundo aviso (7 días) — para tablas ya creadas
  await pool.query(`
    ALTER TABLE recordatorios_caducidad
      ADD COLUMN IF NOT EXISTS unidad TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS dias_antelacion2 INTEGER NOT NULL DEFAULT 7,
      ADD COLUMN IF NOT EXISTS fecha_aviso2 TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS whatsapp2_estado TEXT NOT NULL DEFAULT 'pendiente',
      ADD COLUMN IF NOT EXISTS sms2_estado TEXT NOT NULL DEFAULT 'pendiente',
      ADD COLUMN IF NOT EXISTS whatsapp2_sid TEXT,
      ADD COLUMN IF NOT EXISTS sms2_sid TEXT,
      ADD COLUMN IF NOT EXISTS whatsapp2_enviado_en_ms BIGINT,
      ADD COLUMN IF NOT EXISTS sms2_enviado_en_ms BIGINT;
  `).catch(() => {});

  // Alta/baja de técnicos. Hasta ahora la única forma de quitar a alguien era
  // borrar la fila, y el panel reconstruye su plantilla sobre INITIAL_TECHS
  // (código), así que el borrado no servía: al recargar volvía a aparecer.
  await pool.query(`
    ALTER TABLE techs
    ADD COLUMN IF NOT EXISTS activo BOOLEAN NOT NULL DEFAULT true;
  `);

  // Checklists de trabajo. Las plantillas se editan desde WorkPlanner y el
  // técnico las marca en la tablet.
  //
  // Los ítems van en JSONB y no en tabla aparte a propósito: una plantilla son
  // media docena de líneas que se leen y se guardan siempre enteras, así que
  // una tabla hija solo añadiría joins y un orden que mantener a mano.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS checklist_plantillas (
      id            SERIAL PRIMARY KEY,
      nombre        TEXT NOT NULL,
      area          TEXT,
      items         JSONB NOT NULL DEFAULT '[]'::jsonb,
      activo        BOOLEAN NOT NULL DEFAULT true,
      "workshopId"  TEXT,
      "createdAtMs" BIGINT NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    );
  `);

  // Qué es cada artículo del parte de trabajo: una entrada rápida del taller o
  // material. Se enseña una vez por artículo y ya no se vuelve a preguntar.
  // "templateKey" = '__material__' marca el material, que no genera tarea.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS erp_articulo_plantilla (
      id            SERIAL PRIMARY KEY,
      "workshopId"  TEXT NOT NULL DEFAULT '',
      clave         TEXT NOT NULL,
      "templateKey" TEXT NOT NULL,
      descripcion   TEXT NOT NULL DEFAULT '',
      "createdAtMs" BIGINT NOT NULL,
      "updatedAtMs" BIGINT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS erp_articulo_plantilla_unica
      ON erp_articulo_plantilla ("workshopId", clave);
  `);

  // Enlace del trabajo con el parte del que salió, para poder volver al papel
  // y para no volcar dos veces el mismo parte.
  await pool.query(`
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS "ptNumero" TEXT DEFAULT NULL;

    -- Cantidad y minutos estimados del trabajo. Vivían solo en memoria del
    -- navegador, así que al recargar se perdían: un montaje de 4 ruedas volvía
    -- como si fuera uno solo.
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS quantity INTEGER DEFAULT NULL;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS "unitMinutes" INTEGER DEFAULT NULL;

    -- Lo que trae el parte de trabajo y hasta ahora se perdía:
    --  · includedTasks: el resto de servicios del parte, la mano de obra que
    --    va dentro del mismo trabajo. Vivía SOLO en memoria del navegador, así
    --    que al primer refresco desaparecía.
    --  · materiales: lo que hay que montar. Solo sobrevivía como una frase
    --    suelta dentro del motivo, ni consultable ni imputable.
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS "includedTasks" JSONB DEFAULT NULL;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS materiales JSONB DEFAULT NULL;

    -- Fecha y hora de ENTRADA que trae el parte, no la de volcarlo a la
    -- aplicación. Se calculaba y se tiraba.
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS "ptEntradaMs" BIGINT DEFAULT NULL;
  `);

  // ── Recepción rápida de vehículos ──────────────────────────────────────────
  //
  // Lo que el operario ve en el patio: una matrícula, quizá un cliente, quizá
  // una foto. NO es un trabajo todavía. Se guarda aparte a propósito: meterlo
  // en `jobs` con un estado inventado contaminaría todas las consultas,
  // contadores y pantallas que ya existen.
  //
  // La captura automática propone; una persona la convierte en trabajo.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS recepciones_vehiculo (
      id BIGINT PRIMARY KEY,
      "workshopId" TEXT,
      -- Como la confirmó la persona, con guiones si los escribió así.
      matricula TEXT NOT NULL,
      -- Normalizada (mayúsculas y alfanuméricos), que es por lo que se busca.
      "matriculaNormal" TEXT NOT NULL,
      -- Lo que leyó la IA, sin tocar, y con cuánta confianza. Se guardan para
      -- poder medir después si el OCR merece la pena; nunca se usan como dato
      -- bueno sin que alguien los haya confirmado.
      "matriculaOcr" TEXT,
      "confianzaOcr" DOUBLE PRECISION,
      "clienteNombre" TEXT,
      "vehiculoId" TEXT,
      "vehiculoOrigen" TEXT,
      area TEXT,
      "plantillaKey" TEXT,
      "operacionLabel" TEXT,
      notas TEXT,
      urgente BOOLEAN NOT NULL DEFAULT FALSE,
      fotos JSONB NOT NULL DEFAULT '[]'::jsonb,
      -- pendiente | convertida | descartada
      estado TEXT NOT NULL DEFAULT 'pendiente',
      "operarioNombre" TEXT NOT NULL,
      "creadaAtMs" BIGINT NOT NULL,
      "resueltaAtMs" BIGINT,
      "resueltaPor" TEXT,
      "motivoDescarte" TEXT,
      "jobId" BIGINT,
      -- Borrado lógico, como en jobs.
      "deletedAtMs" BIGINT
    );

    CREATE INDEX IF NOT EXISTS recepciones_vehiculo_estado_idx
      ON recepciones_vehiculo(estado, "creadaAtMs" DESC);
    CREATE INDEX IF NOT EXISTS recepciones_vehiculo_matricula_idx
      ON recepciones_vehiculo("matriculaNormal");
    CREATE INDEX IF NOT EXISTS recepciones_vehiculo_workshop_idx
      ON recepciones_vehiculo("workshopId");

    -- El camino de vuelta: desde el trabajo, a la recepción y sus fotos.
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS "recepcionId" BIGINT DEFAULT NULL;
  `);

  // Cuentakilómetros al entrar. Va en su propio bloque y con ADD COLUMN IF NOT
  // EXISTS porque la tabla ya existe en producción desde la primera entrega:
  // meterlo en el CREATE de arriba no lo habría añadido a las bases que ya
  // estaban creadas, que es justo el fallo que este patrón evita.
  await pool.query(`
    ALTER TABLE recepciones_vehiculo
      ADD COLUMN IF NOT EXISTS kilometros INTEGER DEFAULT NULL;

    -- Lo que leyó la IA del cuadro y con cuánta confianza, aparte de lo que
    -- confirmó la persona. Sirve para medir después si el OCR merece la pena;
    -- nunca se usan como dato bueno sin que alguien los haya visto.
    ALTER TABLE recepciones_vehiculo
      ADD COLUMN IF NOT EXISTS "kilometrosOcr" INTEGER DEFAULT NULL;
    ALTER TABLE recepciones_vehiculo
      ADD COLUMN IF NOT EXISTS "confianzaKilometrosOcr" DOUBLE PRECISION DEFAULT NULL;

    -- Cita de la agenda de la que salió la recepción, si el operario la eligió
    -- en el patio en vez de dar de alta un vehículo sin cita. Es lo que permite
    -- cerrar la cita al convertir, y así el botón «Llegó» no puede crear un
    -- segundo trabajo del mismo vehículo.
    ALTER TABLE recepciones_vehiculo
      ADD COLUMN IF NOT EXISTS "scheduledJobId" BIGINT DEFAULT NULL;

    -- Teléfono del cliente. Va con la recepción y no solo con el trabajo
    -- porque quien lo apunta es el del patio, que tiene al cliente delante.
    ALTER TABLE recepciones_vehiculo
      ADD COLUMN IF NOT EXISTS "clienteTelefono" TEXT DEFAULT NULL;
  `);

  // Cupo anual de vacaciones y modo de cómputo. Una fila por taller y año con
  // "techName" = '' es el valor por defecto; las filas con nombre son el cupo
  // propio de ese técnico (antigüedad, jornada parcial, incorporación a mitad
  // de año). Se guarda fila a fila, nunca reemplazando la colección entera.
  await pool.query(`
    -- Mensajes de la oficina a la app del taller (WorkPlanner → Mensajes).
    -- Uno por envío; un destino por operario, con cuándo le llegó a la app y
    -- cuándo lo leyó (o pulsó «Recibido» si era urgente).
    CREATE TABLE IF NOT EXISTS mensajes_operario (
      id SERIAL PRIMARY KEY,
      "workshopId" TEXT,
      autor TEXT NOT NULL DEFAULT 'Oficina',
      texto TEXT NOT NULL,
      urgente BOOLEAN NOT NULL DEFAULT false,
      "createdAtMs" BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mensajes_operario_destino (
      "mensajeId" INTEGER NOT NULL REFERENCES mensajes_operario(id) ON DELETE CASCADE,
      "techName" TEXT NOT NULL,
      "entregadoAtMs" BIGINT,
      "leidoAtMs" BIGINT,
      PRIMARY KEY ("mensajeId", "techName")
    );
    CREATE INDEX IF NOT EXISTS mensajes_operario_destino_tech_idx
      ON mensajes_operario_destino ("techName");

    -- «Trabajo nuevo» con alarma: a quién se avisó, cuándo lo vio en la app
    -- (pulsó «Ver la tarea») y cuántas veces se le ha repetido el aviso.
    CREATE TABLE IF NOT EXISTS avisos_trabajo (
      "jobId" INTEGER NOT NULL,
      "techName" TEXT NOT NULL,
      "avisadoAtMs" BIGINT NOT NULL,
      "vistoAtMs" BIGINT,
      reenvios INTEGER NOT NULL DEFAULT 0,
      "ultimoAvisoAtMs" BIGINT NOT NULL,
      PRIMARY KEY ("jobId", "techName")
    );

    -- Token de avisos push de la app del TALLER, aparte del de Assist
    -- ("fcmToken"): el mismo técnico puede llevar las dos apps y cada aviso
    -- tiene que llegar a la suya.
    ALTER TABLE techs ADD COLUMN IF NOT EXISTS "tallerFcmToken" TEXT;
    -- Última vez que la app del taller preguntó por sus avisos: con esto se
    -- sabe quién tiene la app y a quién hay que avisar de palabra.
    ALTER TABLE techs ADD COLUMN IF NOT EXISTS "tallerAppVistoAtMs" BIGINT;

    CREATE TABLE IF NOT EXISTS vacaciones_config (
      id                 SERIAL PRIMARY KEY,
      "workshopId"       TEXT NOT NULL DEFAULT '',
      anio               INTEGER NOT NULL,
      "techName"         TEXT NOT NULL DEFAULT '',
      modo               TEXT NOT NULL DEFAULT 'naturales',
      "diasPorDefecto"   INTEGER NOT NULL DEFAULT 30,
      dias               INTEGER,
      "createdAtMs"      BIGINT NOT NULL,
      "updatedAtMs"      BIGINT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS vacaciones_config_unica
      ON vacaciones_config ("workshopId", anio, "techName");
  `);

  // Estado del checklist EN un trabajo concreto. Se copia de la plantilla al
  // instanciarlo: si mañana alguien edita la plantilla, el trabajo ya hecho no
  // cambia, que es lo que se espera de un registro de lo que se comprobó.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS job_checklists (
      "jobId"       INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      "plantillaId" INTEGER,
      nombre        TEXT,
      items         JSONB NOT NULL DEFAULT '[]'::jsonb,
      "updatedAtMs" BIGINT NOT NULL
    );
  `);

  // Idempotencia de la APK de taller. La app reintenta lo que quedó en la cola
  // offline, y un envío que llegó al servidor pero cuya respuesta se perdió por
  // un timeout se repetiría: dos veces la misma foto, o dos veces el mismo
  // trabajo. La clave la genera el cliente y es la que decide si algo ya se
  // hizo.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS taller_idempotencia (
      clave        TEXT PRIMARY KEY,
      respuesta    JSONB NOT NULL,
      "createdAtMs" BIGINT NOT NULL
    );
  `);

  // ── SaaS: módulo "workplanner" licenciable ────────────────────────────
  // Equivale a supabase/migrations/saas_fase1c_modulo_workplanner.sql. Se
  // aplica en el arranque para no depender de ejecutarlo a mano en el SQL
  // Editor. Es idempotente y sólo actúa si las tablas SaaS existen.
  // La lista sale de src/modules/modulosSaas.ts, que es la única del proyecto.
  // Aquí estaba copiada a mano, igual que en server/central/schema.ts: el
  // último que arranca reescribe el CHECK, y si a alguno le falta un módulo
  // con filas ya guardadas, el ALTER falla y el servidor no levanta.
  const MODULOS_LICENCIABLES = MODULOS_SAAS.map((m) => `'${m}'`).join(",");
  const EMPRESA_SEMILLA = "00000000-0000-4000-a000-000000000001";

  await pool
    .query(
      `
      DO $migracion$
      BEGIN
        IF to_regclass('public.app_licencias') IS NOT NULL THEN
          ALTER TABLE app_licencias DROP CONSTRAINT IF EXISTS app_licencias_modulo_check;
          ALTER TABLE app_licencias ADD CONSTRAINT app_licencias_modulo_check
            CHECK (modulo IN (${MODULOS_LICENCIABLES}));

          INSERT INTO app_licencias (empresa_id, modulo)
          SELECT '${EMPRESA_SEMILLA}', 'workplanner'
          WHERE NOT EXISTS (
            SELECT 1 FROM app_licencias
            WHERE empresa_id = '${EMPRESA_SEMILLA}' AND modulo = 'workplanner'
          );
        END IF;

        IF to_regclass('public.app_usuario_modulos') IS NOT NULL THEN
          ALTER TABLE app_usuario_modulos DROP CONSTRAINT IF EXISTS app_usuario_modulos_modulo_check;
          ALTER TABLE app_usuario_modulos ADD CONSTRAINT app_usuario_modulos_modulo_check
            CHECK (modulo IN (${MODULOS_LICENCIABLES}));
        END IF;
      END
      $migracion$;
    `
    )
    .catch((error) => {
      console.error("No se pudo aplicar la migración del módulo workplanner:", error);
    });

  // ── Horarios y turnos de los empleados (Core) ─────────────────────────
  // Equivale a supabase/migrations/011_horarios_turnos.sql. Sin clave foránea
  // contra sea_employees por el mismo motivo que techs.employee_id: esa tabla
  // la crean las migraciones de Supabase y en la base de la CI no existe. La
  // FK va en la migración manual.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS sea_turnos (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      nombre      TEXT NOT NULL,
      tramos      JSONB NOT NULL DEFAULT '[]'::jsonb,
      dias        INTEGER[] NOT NULL DEFAULT '{1,2,3,4,5}',
      activo      BOOLEAN NOT NULL DEFAULT true,
      orden       INTEGER NOT NULL DEFAULT 0,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS sea_horarios_empleado (
      id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id    UUID NOT NULL,
      tipo           TEXT NOT NULL CHECK (tipo IN ('fijo','rotativo')),
      turno_ids      TEXT[] NOT NULL,
      semana_inicio  DATE,
      vigente_desde  DATE NOT NULL,
      created_by     UUID,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (employee_id, vigente_desde)
    );
    CREATE INDEX IF NOT EXISTS idx_sea_horarios_empleado_emp ON sea_horarios_empleado (employee_id);
  `);

  console.log("PostgreSQL/Supabase inicializado correctamente");
}

export default pool;
