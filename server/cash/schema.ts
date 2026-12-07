/**
 * Esquema de Mobilink Cash.
 *
 * Sigue la convención del proyecto: DDL idempotente que se ejecuta al arrancar
 * (como `initDb()` y `initIntegrationHub()`), de modo que una base nueva queda
 * lista sin ejecutar nada a mano. El equivalente para pegar en el SQL Editor de
 * Supabase está en `supabase/migrations/cash_fase1.sql`.
 *
 * Decisiones que conviene no perder de vista:
 *
 * · El dinero se guarda en **céntimos enteros** (BIGINT), nunca NUMERIC ni
 *   DOUBLE. Es la misma representación que usa el motor, así que no hay
 *   conversión posible que introduzca un decimal por el camino.
 *
 * · `cash_denomination_movements` es un **libro mayor inmutable**: se inserta y
 *   no se toca. El stock teórico se reconstruye sumándolo. No hay ninguna
 *   columna de saldo acumulado que pueda quedarse desincronizada, que es la
 *   avería clásica de estos módulos.
 *
 * · Una corrección nunca borra: se anula con un movimiento inverso. Por eso no
 *   hay ON DELETE CASCADE hacia los movimientos desde las operaciones.
 */

import pool from "../db.ts";
import { DENOMINACIONES_SEMILLA } from "./domain/denominations.ts";
import { proponerCodigo } from "./domain/registercode.ts";
import { initAuditoria } from "../core/auditoriaSchema.ts";

export async function initCash(): Promise<void> {
  /*
   * La auditoría, lo primero.
   *
   * La crea la migración de la fundación SaaS, que se aplica a mano, así que en
   * una base sin ella las llamadas del módulo fallaban en silencio. Ahora se
   * asegura aquí: el módulo que audita es el que se ocupa de que haya dónde.
   */
  await initAuditoria();

  // ── Catálogo de denominaciones y cartuchos ────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_denominations (
      id SERIAL PRIMARY KEY,
      valor_centimos INTEGER NOT NULL UNIQUE,
      tipo TEXT NOT NULL CHECK (tipo IN ('BILLETE','MONEDA')),
      etiqueta TEXT NOT NULL,
      piezas_por_cartucho INTEGER,
      -- Monedas a granel que trae una bolsa del banco. NULL = esa denominación
      -- no viene en bolsa (los billetes, por ejemplo).
      piezas_por_bolsa INTEGER,
      -- Foto del billete o de la moneda, para las pantallas que quieran
      -- enseñarla. Es del catálogo, o sea de toda la instalación: un billete de
      -- 20 € es el mismo en todas las empresas.
      imagen_url TEXT,
      activa BOOLEAN NOT NULL DEFAULT true,
      orden INTEGER NOT NULL DEFAULT 0,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cash_den_activa_idx ON cash_denominations(activa, orden);
  `);

  // ── Cajas físicas ─────────────────────────────────────────────────────────
  // `centro` es texto libre y no un enum: Administración ya usa
  // 'tarragona'/'reus' pero la jerarquía de empresas/talleres del SaaS crece, y
  // un CHECK aquí obligaría a una migración cada vez que se abre un taller.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_registers (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      centro TEXT NOT NULL DEFAULT '',
      nombre TEXT NOT NULL,
      -- Fondo fijo del cajón: lo que esta caja tiene que tener SIEMPRE al
      -- empezar el día. Es una decisión de la caja, no del cierre de hoy, así
      -- que vive aquí y no se teclea cada tarde. 0 = sin fondo fijo, y
      -- entonces el cierre lo pregunta como antes.
      fondo_objetivo_centimos INTEGER NOT NULL DEFAULT 0,
      activa BOOLEAN NOT NULL DEFAULT true,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (empresa_id, centro, nombre)
    );
    CREATE INDEX IF NOT EXISTS cash_registers_empresa_idx ON cash_registers(empresa_id, activa);
  `);

  /*
   * ¿Esta caja tiene que cotejarse con el ERP antes de cerrar?
   *
   * Por caja y APAGADO por defecto, que es lo único defendible: el cotejo se
   * apoya en pegar una captura de Genes, y hay cajas que no cobran contra Genes
   * —o que ni siquiera tienen configuradas las equivalencias—. Encenderlo para
   * todo el mundo de golpe dejaría a esas cajas sin poder cerrar por una regla
   * que no les toca, y su única salida sería escribir un motivo falso cada
   * tarde. Una regla que obliga a mentir para trabajar deja de vigilar nada.
   *
   * Vive en la caja y no en la empresa por lo mismo: dentro de una empresa
   * conviven el mostrador que factura por Genes y el que no.
   */
  await pool.query(`
    ALTER TABLE cash_registers
      ADD COLUMN IF NOT EXISTS exigir_cotejo_erp BOOLEAN NOT NULL DEFAULT false;
  `);

  // ── Catálogo de formas de pago ────────────────────────────────────────────
  // Por empresa: cada una cobra por donde cobra. `codigo` es lo que se guarda
  // en cash_operation_payments, así que una forma dada de baja no cambia la
  // etiqueta de un cobro de hace un año — de ahí que la baja sea lógica.
  //
  // `afecta_efectivo` distingue la única forma que mueve el cajón físico. No es
  // un CHECK sobre el código porque el nombre lo cambia quien quiera, pero sí
  // hay un índice que impide que haya dos formas de efectivo en una empresa:
  // con dos, el desglose por denominación dejaría de ser interpretable.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_payment_methods (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      codigo TEXT NOT NULL,
      nombre TEXT NOT NULL,
      imagen_url TEXT,
      afecta_efectivo BOOLEAN NOT NULL DEFAULT false,
      pide_referencia BOOLEAN NOT NULL DEFAULT false,
      -- Dónde sale el botón. Se cobra por muchas vías y se paga casi siempre en
      -- efectivo, así que no es la misma lista: llenar la pantalla de pagos de
      -- botones que nadie pulsa solo estorba al que tiene prisa.
      en_cobros BOOLEAN NOT NULL DEFAULT true,
      en_pagos BOOLEAN NOT NULL DEFAULT false,
      activa BOOLEAN NOT NULL DEFAULT true,
      orden INTEGER NOT NULL DEFAULT 0,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (empresa_id, codigo)
    );
    CREATE INDEX IF NOT EXISTS cash_pay_methods_empresa_idx
      ON cash_payment_methods(empresa_id, activa, orden);
    CREATE UNIQUE INDEX IF NOT EXISTS cash_pay_methods_un_efectivo_idx
      ON cash_payment_methods(empresa_id) WHERE afecta_efectivo;

    ALTER TABLE cash_payment_methods
      ADD COLUMN IF NOT EXISTS en_cobros BOOLEAN NOT NULL DEFAULT true;
    ALTER TABLE cash_payment_methods
      ADD COLUMN IF NOT EXISTS en_pagos BOOLEAN NOT NULL DEFAULT false;

    -- El efectivo sale en las dos pantallas siempre: es el único que mueve el
    -- cajón, y una caja en la que no se pueda pagar en efectivo no es una caja.
    UPDATE cash_payment_methods SET en_pagos = true WHERE afecta_efectivo AND NOT en_pagos;
  `);

  // ── Jornadas de caja ──────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_sessions (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      register_id INTEGER NOT NULL REFERENCES cash_registers(id) ON DELETE RESTRICT,
      fecha DATE NOT NULL,
      estado TEXT NOT NULL DEFAULT 'OPEN'
        CHECK (estado IN ('DRAFT','OPEN','PENDING_CLOSE','CLOSED','REOPENED','CANCELLED')),

      abierta_por UUID,
      abierta_at_ms BIGINT,
      cerrada_por UUID,
      cerrada_at_ms BIGINT,

      -- Fondo inicial: importe y de dónde salió. La composición exacta vive en
      -- los movimientos con motivo OPENING_FLOAT, como todo lo demás.
      fondo_inicial_centimos BIGINT NOT NULL DEFAULT 0,
      fondo_inicial_heredado BOOLEAN NOT NULL DEFAULT false,
      sesion_anterior_id INTEGER REFERENCES cash_sessions(id) ON DELETE SET NULL,

      -- Resultado del cierre. Se rellena al cerrar y queda congelado.
      contado_centimos BIGINT,
      diferencia_centimos BIGINT,
      denominaciones_cuadran BOOLEAN,
      cambio_final_centimos BIGINT,
      ingreso_bancario_centimos BIGINT,

      notas TEXT,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cash_sessions_register_idx ON cash_sessions(register_id, fecha DESC);
    CREATE INDEX IF NOT EXISTS cash_sessions_empresa_idx ON cash_sessions(empresa_id, fecha DESC);
  `);

  /*
   * Una caja no puede tener dos jornadas abiertas a la vez. Se hace con un
   * índice único parcial y no con una comprobación en el código: es la base de
   * datos la que tiene que impedirlo, porque dos peticiones simultáneas pasan
   * las dos por el `if` antes de que ninguna haya insertado.
   */
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS cash_sessions_una_abierta_idx
      ON cash_sessions(register_id)
      WHERE estado IN ('OPEN','PENDING_CLOSE','REOPENED');
  `);

  // ── Documentos externos (caché local de la ERP) ───────────────────────────
  // La ERP sigue siendo la fuente autoritativa; esto es la copia con la que se
  // opera para no depender de que la ERP conteste en cada pantalla.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_external_documents (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      external_system TEXT NOT NULL,
      external_id TEXT NOT NULL,
      external_reference TEXT,
      tipo TEXT NOT NULL
        CHECK (tipo IN ('CUSTOMER_INVOICE','SUPPLIER_INVOICE','RECEIPT','CREDIT_NOTE','PAYMENT_ORDER','OTHER')),
      party_tipo TEXT NOT NULL DEFAULT 'CUSTOMER' CHECK (party_tipo IN ('CUSTOMER','SUPPLIER','OTHER')),
      party_external_id TEXT,
      party_nombre TEXT NOT NULL DEFAULT '',
      numero TEXT NOT NULL DEFAULT '',
      fecha DATE,
      vencimiento DATE,
      total_centimos BIGINT NOT NULL DEFAULT 0,
      pendiente_centimos BIGINT NOT NULL DEFAULT 0,
      moneda TEXT NOT NULL DEFAULT 'EUR',
      estado TEXT NOT NULL DEFAULT 'OPEN'
        CHECK (estado IN ('OPEN','PARTIALLY_PAID','PAID','CANCELLED')),
      -- Estado tal y como lo reporta la ERP, sin traducir: los dos modelos de
      -- estados no tienen por qué coincidir y perder el original impide
      -- diagnosticar una discrepancia.
      estado_erp TEXT,
      metadata JSONB,
      last_sync_at_ms BIGINT,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      -- La pareja (sistema, id) es lo que evita duplicados: un número de
      -- factura NO es único entre ERPs distintas.
      UNIQUE (empresa_id, external_system, external_id)
    );
    CREATE INDEX IF NOT EXISTS cash_extdoc_busqueda_idx
      ON cash_external_documents(empresa_id, tipo, estado);
    CREATE INDEX IF NOT EXISTS cash_extdoc_numero_idx
      ON cash_external_documents(empresa_id, numero);
    CREATE INDEX IF NOT EXISTS cash_extdoc_party_idx
      ON cash_external_documents(empresa_id, party_nombre);
  `);

  // ── Operaciones de caja ───────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_operations (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      session_id INTEGER NOT NULL REFERENCES cash_sessions(id) ON DELETE RESTRICT,
      numero TEXT NOT NULL UNIQUE,

      tipo TEXT NOT NULL CHECK (tipo IN (
        'COLLECTION','REFUND','PAYMENT','MANUAL_IN','MANUAL_OUT','CASH_DELIVERY',
        'BANK_DEPOSIT','ADJUSTMENT','OPENING_FLOAT','CLOSING_FLOAT','EXCHANGE')),
      origen TEXT NOT NULL DEFAULT 'MANUAL'
        CHECK (origen IN ('MANUAL','ERP','API','IMPORT','POS','OTHER')),

      -- Identificación del documento externo cuando lo hay. En una operación
      -- manual son NULL y no pasa nada: el motor se comporta igual.
      external_system TEXT,
      external_document_id TEXT,
      external_document_reference TEXT,
      documento_id INTEGER REFERENCES cash_external_documents(id) ON DELETE SET NULL,

      party_nombre TEXT NOT NULL DEFAULT '',
      concepto TEXT NOT NULL DEFAULT '',
      referencia TEXT,

      importe_centimos BIGINT NOT NULL,
      -- Efectivo neto que mueve la operación: en un cobro de 187 EUR pagado con
      -- 205 EUR y 18 EUR de cambio, es 18700. En una tarjeta, 0.
      efectivo_neto_centimos BIGINT NOT NULL DEFAULT 0,

      estado TEXT NOT NULL DEFAULT 'CONFIRMED'
        CHECK (estado IN ('DRAFT','CONFIRMED','REVERSED','CANCELLED')),
      -- Anulación por reversión: la operación original no se borra nunca.
      reversa_de_id INTEGER REFERENCES cash_operations(id) ON DELETE RESTRICT,
      motivo_reversa TEXT,

      erp_sync_status TEXT NOT NULL DEFAULT 'NOT_APPLICABLE'
        CHECK (erp_sync_status IN ('NOT_APPLICABLE','PENDING','SYNCING','SYNCED','ERROR','RETRY_PENDING','CANCELLED')),
      erp_sync_at_ms BIGINT,
      erp_error TEXT,

      created_by UUID,
      created_at_ms BIGINT NOT NULL,
      confirmed_at_ms BIGINT,
      updated_at_ms BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cash_ops_session_idx ON cash_operations(session_id, created_at_ms DESC);
    CREATE INDEX IF NOT EXISTS cash_ops_tipo_idx ON cash_operations(empresa_id, tipo, created_at_ms DESC);
    CREATE INDEX IF NOT EXISTS cash_ops_origen_idx ON cash_operations(empresa_id, origen);
    CREATE INDEX IF NOT EXISTS cash_ops_sync_idx ON cash_operations(erp_sync_status)
      WHERE erp_sync_status IN ('PENDING','ERROR','RETRY_PENDING');
  `);

  /*
   * Un mismo documento de la ERP no se puede cobrar dos veces con la misma
   * operación. No se impide cobrar parcialmente varias veces (eso es legítimo),
   * solo que un reintento duplicado cree dos cobros: la clave es el número de
   * operación, que ya es único, más este índice sobre el documento externo para
   * poder localizar rápido lo cobrado de cada factura.
   */
  await pool.query(`
    CREATE INDEX IF NOT EXISTS cash_ops_extdoc_idx
      ON cash_operations(empresa_id, external_system, external_document_id)
      WHERE external_document_id IS NOT NULL;
  `);

  // ── Formas de pago de cada operación (soporta mixtos) ─────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_operation_payments (
      id SERIAL PRIMARY KEY,
      operation_id INTEGER NOT NULL REFERENCES cash_operations(id) ON DELETE RESTRICT,
      forma_pago TEXT NOT NULL,
      importe_centimos BIGINT NOT NULL,
      referencia TEXT,
      created_at_ms BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cash_oppay_op_idx ON cash_operation_payments(operation_id);
  `);

  // ── Libro mayor de piezas ─────────────────────────────────────────────────
  // Inmutable: solo INSERT. El stock teórico es la suma de esto.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_denomination_movements (
      id BIGSERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES cash_sessions(id) ON DELETE RESTRICT,
      operation_id INTEGER REFERENCES cash_operations(id) ON DELETE RESTRICT,
      denomination_id INTEGER NOT NULL REFERENCES cash_denominations(id) ON DELETE RESTRICT,
      direccion TEXT NOT NULL CHECK (direccion IN ('IN','OUT')),
      cantidad INTEGER NOT NULL CHECK (cantidad > 0),
      -- Se guarda el valor unitario además del id: si mañana alguien corrige la
      -- etiqueta o desactiva una denominación, un movimiento de hace un año
      -- tiene que seguir valiendo lo que valía.
      valor_unitario_centimos INTEGER NOT NULL,
      importe_centimos BIGINT NOT NULL,
      motivo TEXT NOT NULL CHECK (motivo IN (
        'OPENING_FLOAT','CUSTOMER_PAYMENT','CHANGE_GIVEN','SUPPLIER_PAYMENT','CUSTOMER_REFUND',
        'MANUAL_IN','MANUAL_OUT','CASH_DELIVERY','BANK_DEPOSIT','ADJUSTMENT',
        'CLOSING_FLOAT','CARTRIDGE_OPENED','BAG_OPENED',
        'CARTRIDGE_FORMED','BAG_FORMED')),
      -- Tubos precintados que representa este asiento. 0 = monedas sueltas.
      -- La columna cantidad son SIEMPRE piezas: en una fila de cartuchos vale
      -- tubos x piezas_por_cartucho. Asi el total de piezas sigue siendo la
      -- suma de cantidad sin ningun caso especial, y las sueltas salen de
      -- filtrar por cartuchos = 0.
      cartuchos INTEGER NOT NULL DEFAULT 0,
      -- Bolsas precintadas que representa este asiento, con la misma regla que
      -- los cartuchos: la columna cantidad sigue siendo SIEMPRE piezas.
      bolsas INTEGER NOT NULL DEFAULT 0,
      created_by UUID,
      created_at_ms BIGINT NOT NULL,
      -- Un asiento es de un solo formato. Mezclar tubos y bolsas en la misma
      -- fila haría imposible saber qué precinto se rompió al abrirlo.
      CONSTRAINT cash_mov_un_formato CHECK (NOT (cartuchos > 0 AND bolsas > 0))
    );
    CREATE INDEX IF NOT EXISTS cash_denmov_session_idx ON cash_denomination_movements(session_id);
    CREATE INDEX IF NOT EXISTS cash_denmov_op_idx ON cash_denomination_movements(operation_id);
    CREATE INDEX IF NOT EXISTS cash_denmov_stock_idx
      ON cash_denomination_movements(session_id, denomination_id, direccion);
  `);

  /*
   * Cartuchos: se añade después del CREATE para las bases que ya existían.
   * Abrir un tubo es irreversible y deja su propio par de asientos
   * (CARTRIDGE_OPENED), así que el rastro del efectivo sigue cuadrando.
   *
   * La lista de motivos NO se toca aquí. La tiene un único bloque, más abajo,
   * con la lista completa: cuando dos sitios recreaban el mismo CHECK, el de
   * arriba —con la lista vieja— se lo cargaba al arrancar sobre una base que
   * ya tenía asientos del motivo nuevo, y el servidor no levantaba.
   */
  await pool.query(`
    ALTER TABLE cash_denomination_movements
      ADD COLUMN IF NOT EXISTS cartuchos INTEGER NOT NULL DEFAULT 0;
  `);

  // ── Arqueos ───────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_counts (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES cash_sessions(id) ON DELETE RESTRICT,
      tipo TEXT NOT NULL DEFAULT 'CLOSING' CHECK (tipo IN ('INTERMEDIATE','CLOSING')),
      teorico_centimos BIGINT NOT NULL,
      contado_centimos BIGINT NOT NULL,
      diferencia_centimos BIGINT NOT NULL,
      denominaciones_cuadran BOOLEAN NOT NULL,
      piezas_teoricas INTEGER NOT NULL DEFAULT 0,
      piezas_contadas INTEGER NOT NULL DEFAULT 0,
      notas TEXT,
      created_by UUID,
      created_at_ms BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cash_counts_session_idx ON cash_counts(session_id, created_at_ms DESC);

    CREATE TABLE IF NOT EXISTS cash_count_lines (
      id BIGSERIAL PRIMARY KEY,
      count_id INTEGER NOT NULL REFERENCES cash_counts(id) ON DELETE CASCADE,
      denomination_id INTEGER NOT NULL REFERENCES cash_denominations(id) ON DELETE RESTRICT,
      valor_unitario_centimos INTEGER NOT NULL,
      cantidad_teorica INTEGER NOT NULL DEFAULT 0,
      cantidad_contada INTEGER NOT NULL DEFAULT 0,
      -- Cartuchos contados aparte de las piezas sueltas, porque en el mostrador
      -- se cuentan aparte: 3 cartuchos de 2 EUR son 75 monedas.
      cartuchos_contados INTEGER NOT NULL DEFAULT 0,
      -- Bolsas contadas aparte, como los cartuchos: en el mostrador se cuentan
      -- sin abrirlas.
      bolsas_contadas INTEGER NOT NULL DEFAULT 0,
      diferencia INTEGER NOT NULL DEFAULT 0,
      UNIQUE (count_id, denomination_id)
    );
    CREATE INDEX IF NOT EXISTS cash_countlines_count_idx ON cash_count_lines(count_id);
  `);

  // ── Integración ERP: configuración y outbox ───────────────────────────────
  // Sin fila = ERP NO CONFIGURADA, y el módulo funciona igual. La configuración
  // se asocia a empresa y opcionalmente a centro, para que en el futuro un
  // centro pueda tener ERP y otro trabajar a mano.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_erp_configs (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      -- '' = configuración para toda la empresa. NO se usa NULL: en Postgres
      -- dos NULL son distintos para un UNIQUE, así que (empresa, NULL) no
      -- deduplica y cada guardado insertaría una fila nueva en vez de
      -- actualizar la existente. Mismo criterio que cash_registers.centro.
      centro TEXT NOT NULL DEFAULT '',
      connector_key TEXT NOT NULL,
      activo BOOLEAN NOT NULL DEFAULT false,
      -- Ajustes NO secretos (URL base, id de almacén, banderas). Las
      -- credenciales van por variables de entorno dentro del conector y no
      -- entran en esta tabla ni salen jamás hacia el navegador.
      ajustes JSONB NOT NULL DEFAULT '{}'::jsonb,
      permite_cobro_parcial BOOLEAN NOT NULL DEFAULT true,
      last_sync_at_ms BIGINT,
      last_status TEXT,
      last_error TEXT,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (empresa_id, centro)
    );
  `);

  /*
   * Outbox transaccional. El evento se escribe en la MISMA transacción que la
   * operación y sus movimientos; el worker lo envía después.
   *
   * Es lo que impide el fallo grave de este tipo de integraciones: el operador
   * cobra, el dinero entra físicamente en el cajón, la ERP contesta 503 y el
   * cobro se pierde. Aquí el cobro está guardado pase lo que pase, y lo único
   * que queda pendiente es avisar a la ERP.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_erp_outbox (
      id BIGSERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      operation_id INTEGER REFERENCES cash_operations(id) ON DELETE RESTRICT,
      connector_key TEXT,
      evento TEXT NOT NULL,
      -- Clave de idempotencia: el número de operación de Mobilink Cash. Un
      -- reintento con la misma clave no puede contabilizar el cobro dos veces.
      idempotency_key TEXT NOT NULL UNIQUE,
      payload JSONB NOT NULL,
      estado TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (estado IN ('PENDING','SYNCING','SYNCED','ERROR','RETRY_PENDING','CANCELLED')),
      intentos INTEGER NOT NULL DEFAULT 0,
      proximo_intento_ms BIGINT,
      last_error TEXT,
      response_payload JSONB,
      created_at_ms BIGINT NOT NULL,
      processed_at_ms BIGINT
    );
    CREATE INDEX IF NOT EXISTS cash_outbox_pendientes_idx
      ON cash_erp_outbox(estado, proximo_intento_ms)
      WHERE estado IN ('PENDING','RETRY_PENDING');
    CREATE INDEX IF NOT EXISTS cash_outbox_op_idx ON cash_erp_outbox(operation_id);
  `);

  // ── Log técnico de integración ────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_erp_logs (
      id BIGSERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      direccion TEXT NOT NULL CHECK (direccion IN ('IN','OUT')),
      evento TEXT NOT NULL,
      external_system TEXT,
      external_id TEXT,
      mobilink_id TEXT,
      estado TEXT NOT NULL,
      intentos INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at_ms BIGINT NOT NULL,
      processed_at_ms BIGINT
    );
    CREATE INDEX IF NOT EXISTS cash_erplogs_empresa_idx
      ON cash_erp_logs(empresa_id, created_at_ms DESC);
  `);

  // ── Documentos escaneados de una operación ────────────────────────────────
  // La factura o el ticket que respalda un cobro o un pago. El fichero vive en
  // el almacenamiento (bucket privado); aquí solo la referencia y sus datos.
  //
  // Se anula, no se borra, como todo en este módulo: un justificante retirado
  // deja de salir en el informe pero se sabe que existió y quién lo quitó.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_operation_documents (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      -- NULL = documento de la jornada entera, no de una operación suelta: el
      -- taco de facturas escaneado de una vez, el resguardo del banco. Cuelga
      -- de la jornada y no de un cobro concreto porque no es de ninguno.
      operation_id INTEGER REFERENCES cash_operations(id) ON DELETE RESTRICT,
      -- Repetido a propósito: el informe de cierre pide todos los documentos de
      -- una jornada, y sin esto habría que pasar por las operaciones cada vez.
      session_id INTEGER NOT NULL REFERENCES cash_sessions(id) ON DELETE RESTRICT,

      nombre TEXT NOT NULL,
      mime TEXT NOT NULL,
      tamano_bytes INTEGER NOT NULL,
      /* Ruta dentro del bucket. La URL no se guarda: se firma al pedirla, para
         que un enlace copiado hace un mes ya no abra la factura de un cliente. */
      ruta TEXT NOT NULL,

      anulado BOOLEAN NOT NULL DEFAULT false,
      anulado_por UUID,
      anulado_at_ms BIGINT,
      anulado_motivo TEXT,

      subido_por UUID,
      subido_at_ms BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cash_op_docs_operacion_idx
      ON cash_operation_documents(operation_id) WHERE NOT anulado;
    CREATE INDEX IF NOT EXISTS cash_op_docs_sesion_idx
      ON cash_operation_documents(session_id) WHERE NOT anulado;
  `);

  // ── Pedidos de cambio al banco ────────────────────────────────────────────
  // Se acumulan billetes y se va al banco a por calderilla. Entre que el dinero
  // sale y vuelve pasan horas o días, y ese hueco TIENE que verse: si no, el
  // arqueo de la tarde descuadra 200 € sin explicación.
  //
  // Cruza jornadas a propósito (`session_id_salida` ≠ `session_id_entrada`): el
  // banco no siempre contesta el mismo día. Cada asiento pertenece a la jornada
  // en la que ocurrió, así que los dos arqueos cuadran por separado.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_change_orders (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      register_id INTEGER NOT NULL REFERENCES cash_registers(id) ON DELETE RESTRICT,
      numero TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'PENDIENTE'
        CHECK (estado IN ('PENDIENTE','RECIBIDO','CANCELADO')),

      importe_centimos BIGINT NOT NULL,
      /* Lo que el banco ha dado de verdad. Puede no coincidir con lo pedido. */
      importe_recibido_centimos BIGINT,
      diferencia_motivo TEXT,

      session_id_salida INTEGER NOT NULL REFERENCES cash_sessions(id) ON DELETE RESTRICT,
      session_id_entrada INTEGER REFERENCES cash_sessions(id) ON DELETE RESTRICT,
      operation_salida_id INTEGER REFERENCES cash_operations(id) ON DELETE RESTRICT,
      operation_entrada_id INTEGER REFERENCES cash_operations(id) ON DELETE RESTRICT,

      notas TEXT,
      creado_por UUID,
      creado_at_ms BIGINT NOT NULL,
      cerrado_por UUID,
      cerrado_at_ms BIGINT,
      UNIQUE (empresa_id, numero)
    );
    CREATE INDEX IF NOT EXISTS cash_change_orders_abiertos_idx
      ON cash_change_orders(register_id, estado);

    CREATE TABLE IF NOT EXISTS cash_change_order_lines (
      id SERIAL PRIMARY KEY,
      change_order_id INTEGER NOT NULL REFERENCES cash_change_orders(id) ON DELETE CASCADE,
      /* SOLICITADO: lo que se le pide al banco. ENVIADO: los billetes que salen
         de la caja. RECIBIDO: lo que el banco acaba dando. */
      rol TEXT NOT NULL CHECK (rol IN ('SOLICITADO','ENVIADO','RECIBIDO')),
      valor_centimos INTEGER NOT NULL,
      cantidad INTEGER NOT NULL CHECK (cantidad > 0),
      cartuchos INTEGER NOT NULL DEFAULT 0,
      bolsas INTEGER NOT NULL DEFAULT 0,
      motivo TEXT
    );
    CREATE INDEX IF NOT EXISTS cash_change_order_lines_idx
      ON cash_change_order_lines(change_order_id, rol);
  `);

  // ── Entregas de dinero a personas ─────────────────────────────────────────
  // Se le dan 50 € a un empleado para que compre algo. Ese billete ya no está
  // en el cajón, y sin registrarlo el descuadre aparece en el arqueo del turno
  // siguiente sin que nadie recuerde a quién se le dio.
  //
  // Al liquidar, el pago que se registra es el REAL (la factura), y no vuelve a
  // mover piezas: salieron al entregar. Solo entra la vuelta.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_advances (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      register_id INTEGER NOT NULL REFERENCES cash_registers(id) ON DELETE RESTRICT,
      numero TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'ABIERTA'
        CHECK (estado IN ('ABIERTA','LIQUIDADA','DEVUELTA','CANCELADA')),

      persona TEXT NOT NULL,
      motivo TEXT NOT NULL,
      importe_centimos BIGINT NOT NULL,

      /* Al liquidar: lo que dice la factura y lo que ha vuelto en piezas. */
      gasto_centimos BIGINT,
      devuelto_centimos BIGINT,
      /* Entregado − devuelto − gastado. Distinto de cero = falta dinero. */
      diferencia_centimos BIGINT,
      diferencia_motivo TEXT,
      factura_referencia TEXT,
      proveedor TEXT,

      session_id_entrega INTEGER NOT NULL REFERENCES cash_sessions(id) ON DELETE RESTRICT,
      session_id_liquidacion INTEGER REFERENCES cash_sessions(id) ON DELETE RESTRICT,
      operation_entrega_id INTEGER REFERENCES cash_operations(id) ON DELETE RESTRICT,
      operation_devolucion_id INTEGER REFERENCES cash_operations(id) ON DELETE RESTRICT,
      operation_pago_id INTEGER REFERENCES cash_operations(id) ON DELETE RESTRICT,

      notas TEXT,
      creado_por UUID,
      creado_at_ms BIGINT NOT NULL,
      cerrado_por UUID,
      cerrado_at_ms BIGINT,
      UNIQUE (empresa_id, numero)
    );
    CREATE INDEX IF NOT EXISTS cash_advances_abiertas_idx
      ON cash_advances(register_id, estado);
  `);

  // ── Ingresos bancarios ────────────────────────────────────────────────────
  // El cierre de cada jornada aparta un importe "para el banco", pero al banco
  // no se va cada día: se acumulan varios cierres y se hace un ingreso que los
  // agrupa. Y el banco solo admite billetes, así que las monedas que no se
  // consiguen convertir se quedan en tienda como remanente, que arrastra al
  // ingreso siguiente.
  //
  // La ecuación que lo gobierna todo va como CHECK, no como validación de
  // código:
  //
  //     remanente anterior + cierres − repuesto al cajón − ingresado
  //       = remanente nuevo
  //
  // Ningún error de programa puede escribir una fila que descuadre. `repuesto`
  // es el dinero que se sacó del montón para reponer el fondo de la caja: dejó
  // de estar en la bolsa antes de ir al banco, y sin él la ecuación miente por
  // esa cantidad exacta.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_bank_deposits (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      register_id INTEGER NOT NULL REFERENCES cash_registers(id) ON DELETE RESTRICT,
      numero TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'CONFIRMADO' CHECK (estado IN ('CONFIRMADO','ANULADO')),

      fecha_ingreso DATE,
      referencia TEXT,
      observaciones TEXT,

      remanente_anterior_centimos BIGINT NOT NULL CHECK (remanente_anterior_centimos >= 0),
      total_cierres_centimos BIGINT NOT NULL CHECK (total_cierres_centimos >= 0),
      repuesto_centimos BIGINT NOT NULL DEFAULT 0 CHECK (repuesto_centimos >= 0),
      importe_centimos BIGINT NOT NULL CHECK (importe_centimos > 0),
      remanente_nuevo_centimos BIGINT NOT NULL CHECK (remanente_nuevo_centimos >= 0),
      CONSTRAINT cash_bank_deposits_ecuacion CHECK (
        remanente_anterior_centimos + total_cierres_centimos
          - repuesto_centimos - importe_centimos
          = remanente_nuevo_centimos
      ),

      creado_por UUID,
      creado_at_ms BIGINT NOT NULL,
      anulado_por UUID,
      anulado_at_ms BIGINT,
      anulado_motivo TEXT,
      UNIQUE (empresa_id, numero)
    );
    CREATE INDEX IF NOT EXISTS cash_bank_deposits_caja_idx
      ON cash_bank_deposits(register_id, estado, id DESC);

    /* La columna, para las bases que ya existían. Va con ALTER y no solo en el
       CREATE TABLE de arriba: a una tabla que ya está, el CREATE TABLE IF NOT
       EXISTS no le añade nada, y el primer ingreso después de actualizar se
       encontraría con que la columna no existe. */
    ALTER TABLE cash_bank_deposits
      ADD COLUMN IF NOT EXISTS repuesto_centimos BIGINT NOT NULL DEFAULT 0;

    /* Y la ecuación, recreada AQUÍ y en un único sitio: un CHECK no se amplía,
       se tira y se vuelve a poner. Las filas viejas llevan repuesto = 0, así
       que siguen cumpliéndola y la recreación no puede fallar sobre datos que
       ya están. */
    ALTER TABLE cash_bank_deposits
      DROP CONSTRAINT IF EXISTS cash_bank_deposits_ecuacion;
    ALTER TABLE cash_bank_deposits
      ADD CONSTRAINT cash_bank_deposits_ecuacion CHECK (
        remanente_anterior_centimos + total_cierres_centimos
          - repuesto_centimos - importe_centimos
          = remanente_nuevo_centimos
      );

    -- Qué cierres componen cada ingreso. \`vigente\` baja a false al anular el
    -- ingreso, y el índice único parcial es lo que impide A NIVEL DE BASE DE
    -- DATOS que el mismo cierre entre en dos ingresos a la vez: dos usuarios
    -- simultáneos no pueden colarse ni queriendo.
    CREATE TABLE IF NOT EXISTS cash_bank_deposit_sessions (
      id SERIAL PRIMARY KEY,
      deposit_id INTEGER NOT NULL REFERENCES cash_bank_deposits(id) ON DELETE RESTRICT,
      session_id INTEGER NOT NULL REFERENCES cash_sessions(id) ON DELETE RESTRICT,
      importe_centimos BIGINT NOT NULL CHECK (importe_centimos >= 0),
      vigente BOOLEAN NOT NULL DEFAULT true
    );
    CREATE UNIQUE INDEX IF NOT EXISTS cash_bank_dep_ses_unico_idx
      ON cash_bank_deposit_sessions(session_id) WHERE vigente;
    CREATE INDEX IF NOT EXISTS cash_bank_dep_ses_deposito_idx
      ON cash_bank_deposit_sessions(deposit_id);
  `);

  // ── Contador de numeración propia (MC-C-2026-000001) ──────────────────────
  await pool.query(`
  CREATE TABLE IF NOT EXISTS cash_document_counters (
      clave TEXT PRIMARY KEY,
      last_seq INTEGER NOT NULL DEFAULT 0
    );
  `);

  /*
   * Bolsas de monedas: migración para bases que ya existen.
   *
   * El DDL de arriba es `CREATE TABLE IF NOT EXISTS`, así que en una base que
   * ya está creada no añade nada. Estas columnas son las que hacen que la
   * bolsa exista en una instalación en marcha.
   *
   * La bolsa es el precinto grande del banco: monedas a granel, cientos de
   * ellas. Misma mecánica que el cartucho —`cantidad` sigue siendo SIEMPRE
   * piezas y `bolsas` dice cuántos precintos representan— y por eso el CHECK:
   * un asiento es de un solo formato, porque si mezclara tubos y bolsas no se
   * sabría qué precinto se rompió al abrirlo.
   */
  await pool.query(`
    ALTER TABLE cash_denominations
      ADD COLUMN IF NOT EXISTS piezas_por_bolsa INTEGER;

    ALTER TABLE cash_denomination_movements
      ADD COLUMN IF NOT EXISTS bolsas INTEGER NOT NULL DEFAULT 0;

    ALTER TABLE cash_denomination_movements
      DROP CONSTRAINT IF EXISTS cash_mov_un_formato;
    ALTER TABLE cash_denomination_movements
      ADD CONSTRAINT cash_mov_un_formato CHECK (NOT (cartuchos > 0 AND bolsas > 0));

    ALTER TABLE cash_count_lines
      ADD COLUMN IF NOT EXISTS bolsas_contadas INTEGER NOT NULL DEFAULT 0;

    ALTER TABLE cash_change_order_lines
      ADD COLUMN IF NOT EXISTS bolsas INTEGER NOT NULL DEFAULT 0;

    ALTER TABLE cash_denominations
      ADD COLUMN IF NOT EXISTS imagen_url TEXT;

    ALTER TABLE cash_registers
      ADD COLUMN IF NOT EXISTS fondo_objetivo_centimos INTEGER NOT NULL DEFAULT 0;

    /* Un documento puede colgar de la jornada entera y no de una operación:
       el taco de facturas escaneado de una vez o el resguardo del banco. */
    ALTER TABLE cash_operation_documents
      ALTER COLUMN operation_id DROP NOT NULL;
  `);

  /*
   * Canjes de monedas por billetes para poder ingresar en el banco.
   *
   * El banco solo admite billetes, así que la parte del montón pendiente que
   * está en monedas se cambia por billetes del cajón. El canje en sí es una
   * operación normal (`EXCHANGE`) de la jornada abierta —mueve el cajón y por
   * eso tiene que estar en su libro mayor—; lo que hace falta anotar aparte es
   * que ese canje era CONTRA EL MONTÓN, para poder recomponerlo:
   *
   *     montón = Σ BANK_DEPOSIT − Σ entradas del canje + Σ salidas del canje
   *
   * `bank_deposit_id` a NULL significa «todavía cuenta»; al registrar el
   * ingreso se rellena y el canje deja de afectar al montón siguiente. Sin eso,
   * el ajuste se arrastraría para siempre y el montón de la semana que viene
   * saldría mal.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_deposit_swaps (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      register_id INTEGER NOT NULL REFERENCES cash_registers(id) ON DELETE RESTRICT,
      operation_id INTEGER NOT NULL REFERENCES cash_operations(id) ON DELETE RESTRICT,
      bank_deposit_id INTEGER REFERENCES cash_bank_deposits(id) ON DELETE RESTRICT,
      created_at_ms BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cash_deposit_swaps_pendientes_idx
      ON cash_deposit_swaps(register_id) WHERE bank_deposit_id IS NULL;

    /* Deshacer un canje preparado.
       No se borra la fila ni se revierte la operación original: días después
       su jornada ya está cerrada y el libro mayor no se toca hacia atrás. Se
       asienta el canje INVERSO en la jornada de hoy —que es lo que pasa de
       verdad: alguien va al cajón y lo cambia al revés— y se apunta aquí. El
       montón vuelve a su composición de antes porque esta fila deja de
       contar, y el cajón vuelve solo porque las dos operaciones se compensan. */
    ALTER TABLE cash_deposit_swaps
      ADD COLUMN IF NOT EXISTS anulado_at_ms BIGINT;
    ALTER TABLE cash_deposit_swaps
      ADD COLUMN IF NOT EXISTS anulado_por UUID;
    ALTER TABLE cash_deposit_swaps
      ADD COLUMN IF NOT EXISTS anulado_operation_id INTEGER REFERENCES cash_operations(id) ON DELETE RESTRICT;
  `);

  /*
   * Cambio a un cliente desde lo pendiente de ingresar.
   *
   * Un cliente da un billete de 20 € y se le devuelve el cambio con piezas de
   * lo pendiente —sobre todo monedas, que el banco no admite—. Es un canje
   * como el del cajón, pero con el cliente al otro lado: el cajón no se mueve,
   * así que NO hay operación en el libro mayor (`operation_id` NULL) y las
   * piezas se apuntan en `cash_deposit_swap_lines`, vistas desde lo
   * pendiente: `ENTRA` lo que dio el cliente, `SALE` lo que se le devolvió.
   *
   * Va en la misma tabla que el canje a propósito: el ingreso que se lo lleva,
   * los cierres contra los que cuenta y el «deshacer» son los mismos.
   */
  await pool.query(`
    ALTER TABLE cash_deposit_swaps
      ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT 'CAJON';
    ALTER TABLE cash_deposit_swaps
      ALTER COLUMN operation_id DROP NOT NULL;
    ALTER TABLE cash_deposit_swaps
      ADD COLUMN IF NOT EXISTS creado_por UUID;
    ALTER TABLE cash_deposit_swaps
      DROP CONSTRAINT IF EXISTS cash_deposit_swaps_tipo_chk;
    ALTER TABLE cash_deposit_swaps
      ADD CONSTRAINT cash_deposit_swaps_tipo_chk CHECK (
        (tipo = 'CAJON' AND operation_id IS NOT NULL)
        OR (tipo = 'CLIENTE' AND operation_id IS NULL)
      );

    CREATE TABLE IF NOT EXISTS cash_deposit_swap_lines (
      swap_id INTEGER NOT NULL REFERENCES cash_deposit_swaps(id) ON DELETE CASCADE,
      direccion TEXT NOT NULL CHECK (direccion IN ('ENTRA','SALE')),
      valor_centimos INTEGER NOT NULL CHECK (valor_centimos > 0),
      cantidad INTEGER NOT NULL CHECK (cantidad > 0),
      PRIMARY KEY (swap_id, direccion, valor_centimos)
    );
  `);

  /*
   * Contra qué cierres se hizo cada canje.
   *
   * Un canje cambia la COMPOSICIÓN del montón: salen monedas y entra un
   * billete. Sin saber de qué cierres salieron esas monedas, el canje era de
   * la caja entera, y eso descuadraba en silencio en cuanto se ingresaba solo
   * una parte de los cierres: el canje se aplicaba a un montón más pequeño
   * —quitándole monedas que venían de los otros cierres— y encima quedaba
   * consumido por ese ingreso, así que a los demás ya no les llegaba.
   *
   * Con esta tabla un canje pendiente solo cuenta cuando TODOS sus cierres
   * están en la selección, y solo lo consume un ingreso que los incluya.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_deposit_swap_sessions (
      swap_id INTEGER NOT NULL REFERENCES cash_deposit_swaps(id) ON DELETE CASCADE,
      session_id INTEGER NOT NULL REFERENCES cash_sessions(id) ON DELETE RESTRICT,
      PRIMARY KEY (swap_id, session_id)
    );
    CREATE INDEX IF NOT EXISTS cash_deposit_swap_sessions_sesion_idx
      ON cash_deposit_swap_sessions(session_id);
  `);

  /*
   * Relleno para los canjes que ya existen, que no saben contra qué se
   * hicieron. Se hace UNA vez, solo sobre los que no tienen cierres apuntados:
   *
   * · Los ya consumidos por un ingreso: sus cierres son EXACTAMENTE los de ese
   *   ingreso. Ahí no se pierde nada.
   * · Los todavía pendientes: se les ponen todos los cierres pendientes de su
   *   caja. Es una suposición, y es la conservadora —el canje solo se aplicará
   *   cuando se ingrese el montón entero, que es justo lo que hace hoy la
   *   pantalla— en vez de arriesgarse a aplicarlo a un montón al que no le
   *   corresponde.
   */
  await pool.query(`
    INSERT INTO cash_deposit_swap_sessions (swap_id, session_id)
    SELECT s.id, l.session_id
      FROM cash_deposit_swaps s
      JOIN cash_bank_deposit_sessions l ON l.deposit_id = s.bank_deposit_id
     WHERE s.bank_deposit_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM cash_deposit_swap_sessions x WHERE x.swap_id = s.id)
    ON CONFLICT DO NOTHING;

    INSERT INTO cash_deposit_swap_sessions (swap_id, session_id)
    SELECT s.id, c.id
      FROM cash_deposit_swaps s
      JOIN cash_sessions c
        ON c.register_id = s.register_id
       AND c.estado = 'CLOSED'
       AND c.ingreso_bancario_centimos > 0
       AND NOT EXISTS (
             SELECT 1 FROM cash_bank_deposit_sessions l
              WHERE l.session_id = c.id AND l.vigente)
     WHERE s.bank_deposit_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM cash_deposit_swap_sessions x WHERE x.swap_id = s.id)
    ON CONFLICT DO NOTHING;
  `);

  /*
   * Reposiciones del fondo: dinero que vuelve del montón pendiente al cajón.
   *
   * Hermana del canje y con la misma forma —operación en el libro mayor más
   * una fila que la ata a la caja hasta que un ingreso la consume—, pero con
   * una diferencia de fondo: el canje NO cambia el valor de ninguno de los dos
   * lados y esto sí. El montón baja lo que sube el cajón.
   *
   * Sin la fila, el montón seguiría diciendo que tiene un dinero que ya está
   * otra vez en el cajón, y se podría ingresar dos veces en el banco.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_float_topups (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      register_id INTEGER NOT NULL REFERENCES cash_registers(id) ON DELETE RESTRICT,
      operation_id INTEGER NOT NULL REFERENCES cash_operations(id) ON DELETE RESTRICT,
      bank_deposit_id INTEGER REFERENCES cash_bank_deposits(id) ON DELETE RESTRICT,
      /* Lo que se repuso y cuánto faltaba entonces: el «cuánto faltaba» no se
         puede recalcular después, porque el cierre que lo causó ya pasó. */
      importe_centimos BIGINT NOT NULL,
      deficit_centimos BIGINT NOT NULL,
      creado_por UUID,
      created_at_ms BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cash_float_topups_pendientes_idx
      ON cash_float_topups(register_id) WHERE bank_deposit_id IS NULL;
  `);

  /*
   * Los motivos y tipos nuevos en los CHECK. Se recrean enteros porque un
   * CHECK no se amplía: se tira y se vuelve a poner. El nombre es el que
   * genera Postgres para un CHECK de columna, el DROP va con IF EXISTS para
   * que en una base nueva —donde ya viene bien de fábrica— no falle, y cada
   * CHECK se recrea en UN único sitio: cuando hubo dos, el segundo aplicaba la
   * lista vieja sobre filas que ya usaban el valor nuevo y el arranque moría.
   */
  await pool.query(`
    ALTER TABLE cash_denomination_movements
      DROP CONSTRAINT IF EXISTS cash_denomination_movements_motivo_check;
    ALTER TABLE cash_denomination_movements
      ADD CONSTRAINT cash_denomination_movements_motivo_check CHECK (motivo IN (
        'OPENING_FLOAT','CUSTOMER_PAYMENT','CHANGE_GIVEN','SUPPLIER_PAYMENT','CUSTOMER_REFUND',
        'MANUAL_IN','MANUAL_OUT','CASH_DELIVERY','BANK_DEPOSIT','ADJUSTMENT',
        'CLOSING_FLOAT','CARTRIDGE_OPENED','BAG_OPENED','EXCHANGE',
        'CARTRIDGE_FORMED','BAG_FORMED'));

    ALTER TABLE cash_operations
      DROP CONSTRAINT IF EXISTS cash_operations_tipo_check;
    ALTER TABLE cash_operations
      ADD CONSTRAINT cash_operations_tipo_check CHECK (tipo IN (
        'COLLECTION','REFUND','PAYMENT','MANUAL_IN','MANUAL_OUT','CASH_DELIVERY',
        'BANK_DEPOSIT','ADJUSTMENT','OPENING_FLOAT','CLOSING_FLOAT','EXCHANGE'));
  `);

  /*
   * Secciones de negocio dentro de una misma caja.
   *
   * El modelo estándar del módulo es «una caja = un cajón = una liquidación».
   * Este taller tiene DOS negocios —taller y gasolinera— que liquidan por
   * separado pero comparten un único cajón. Partirlo en dos cajas rompería el
   * arqueo, porque no se puede contar dos veces el mismo billete; dejarlo en
   * una sola perdería la liquidación separada, que es justo lo que hace falta.
   *
   * La salida es esta: **el cajón y su arqueo siguen siendo uno solo** —el
   * dinero real se cuenta una vez— y lo que se parte es la liquidación,
   * etiquetando cada operación con su sección.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_sections (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      codigo TEXT NOT NULL,
      nombre TEXT NOT NULL,
      activa BOOLEAN NOT NULL DEFAULT true,
      -- La que se propone sola al cobrar y con la que se rellenan los pagos.
      por_defecto BOOLEAN NOT NULL DEFAULT false,
      orden INTEGER NOT NULL DEFAULT 0,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (empresa_id, codigo)
    );
    CREATE INDEX IF NOT EXISTS cash_sections_empresa_idx
      ON cash_sections(empresa_id, activa, orden);
  `);

  /*
   * Una sola sección por defecto por empresa. Índice único parcial y no una
   * comprobación en el código: con dos marcadas, «la de por defecto» dejaría
   * de significar nada y la elegida dependería del orden de la consulta.
   */
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS cash_sections_una_por_defecto_idx
      ON cash_sections(empresa_id) WHERE por_defecto;
  `);

  /*
   * Qué secciones tiene cada caja.
   *
   * Las secciones son de la empresa, pero no todas las cajas las tienen: la
   * del taller de Agro Reus no tiene gasolinera. Una caja SIN filas tiene
   * todas, que es como funcionaba antes de esto, así que al desplegar no
   * cambia nada y solo se marcan las que se quieren recortar.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_register_sections (
      register_id INTEGER NOT NULL REFERENCES cash_registers(id) ON DELETE CASCADE,
      section_id INTEGER NOT NULL REFERENCES cash_sections(id) ON DELETE CASCADE,
      PRIMARY KEY (register_id, section_id)
    );
  `);

  /*
   * La sección de cada operación.
   *
   * NULL a propósito y sin valor por defecto: las operaciones registradas
   * antes de que existieran las secciones no pertenecen a ninguna, y
   * inventarles una sería peor que dejarlo en blanco. Se reasignan a mano
   * desde el histórico si hace falta.
   *
   * Los pagos y salidas llevan el campo aunque la pantalla no lo pregunte y lo
   * rellene siempre con la sección por defecto: tenerlo desde el primer día
   * ahorra una migración con datos reales dentro el día que se quiera imputar
   * el gasto a cada negocio.
   */
  await pool.query(`
    ALTER TABLE cash_operations
      ADD COLUMN IF NOT EXISTS section_id INTEGER REFERENCES cash_sections(id) ON DELETE SET NULL;
    CREATE INDEX IF NOT EXISTS cash_operations_section_idx
      ON cash_operations(session_id, section_id);
  `);

  /*
   * Ajustes sueltos del módulo, por empresa.
   *
   * El primero es la imagen del botón «Mixto». Mixto NO es una forma de pago
   * —es un reparto entre varias— y por eso no puede tener una fila en
   * `cash_payment_methods`: si la tuviera, alguien podría registrar un cobro
   * «en Mixto», que no significa nada, y el importe entraría en caja sin decir
   * por qué vía llegó. Una tabla de clave/valor lo deja donde toca.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_settings (
      empresa_id UUID NOT NULL,
      clave TEXT NOT NULL,
      valor TEXT,
      updated_at_ms BIGINT NOT NULL,
      PRIMARY KEY (empresa_id, clave)
    );
  `);

  /*
   * Código de la caja: las iniciales que identifican de dónde sale cada
   * documento.
   *
   * Con central y varios talleres, el número tiene que decir de qué caja vino
   * el dinero: es lo que permite conciliar los ingresos contra el extracto del
   * banco. Antes el contador era único para toda la instalación, así que dos
   * cajas del mismo taller compartían serie y el número no distinguía nada.
   *
   * Va en la caja y no en el centro porque un taller puede tener mostrador y
   * taller ingresando por separado el mismo día.
   */
  await pool.query(`
    ALTER TABLE cash_registers
      ADD COLUMN IF NOT EXISTS codigo TEXT NOT NULL DEFAULT '';

    -- Único mientras exista, pero se admite el vacío: una caja recién creada
    -- todavía no tiene código y no puede chocar con otra igual de vacía.
    CREATE UNIQUE INDEX IF NOT EXISTS cash_registers_codigo_idx
      ON cash_registers(empresa_id, codigo) WHERE codigo <> '';
  `);

  /*
   * Secciones que se arquean aparte en la ERP.
   *
   * Taller y gasolinera comparten CAJÓN pero son dos cajas distintas en Genes,
   * y cada una se cierra por su lado. El arqueo del cajón entero no cuadra
   * contra ninguna de las dos: hay que repartirlo.
   *
   * La marca va por sección y no se deduce de «por defecto» porque mañana
   * puede haber una sección más que SÍ cierre en la misma caja de Genes;
   * deducirlo la separaría sin que nadie lo pidiera.
   */
  await pool.query(`
    ALTER TABLE cash_sections
      ADD COLUMN IF NOT EXISTS arquea_aparte BOOLEAN NOT NULL DEFAULT false;
  `);

  /*
   * Jerarquía: ZONA → TALLER → CAJA (MC Central, fase 1).
   *
   * Hasta aquí `cash_registers.centro` era texto libre, así que agrupar cajas
   * por taller era agrupar cadenas. Se añade el vínculo real, y la columna de
   * texto SE QUEDA: la usan los informes y el `ON CONFLICT (empresa_id, centro,
   * nombre)` del alta de cajas. Se retirará cuando el backfill esté verificado
   * contra datos reales, no antes.
   *
   * Todo NULLABLE, y no por descuido: esto se ejecuta en CADA arranque, así que
   * un NOT NULL prematuro no rompe una migración —impide arrancar el proceso—.
   * Es el mismo fallo que ya costó un incidente con el CHECK de motivos.
   *
   * Las claves ajenas hacia `app_*` viven en la migración de Supabase
   * (`supabase/migrations/central_fase1_jerarquia.sql`) y aquí se ponen solo si
   * esas tablas existen. Motivo: las pruebas de integración levantan una base
   * desechable donde solo corre `initCash()`, sin la fundación SaaS; con la
   * clave ajena incondicional, arrancar contra esa base fallaría. Es la misma
   * razón por la que `empresa_id` nunca ha tenido FK en este esquema.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_zonas (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      empresa_id UUID NOT NULL,
      nombre TEXT NOT NULL,
      activa BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_app_zonas_empresa ON app_zonas(empresa_id, activa);
    -- El nombre es único dentro de la empresa, no en toda la instalación: dos
    -- empresas pueden tener cada una su zona «Norte» sin saber la una de la otra.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_app_zonas_nombre
      ON app_zonas(empresa_id, lower(nombre));

    ALTER TABLE cash_registers ADD COLUMN IF NOT EXISTS centro_id UUID;
    CREATE INDEX IF NOT EXISTS cash_registers_centro_idx ON cash_registers(centro_id);
  `);

  await pool.query(`
    DO $$
    BEGIN
      IF to_regclass('public.app_centros') IS NOT NULL THEN
        ALTER TABLE app_centros ADD COLUMN IF NOT EXISTS zona_id UUID;
        CREATE INDEX IF NOT EXISTS idx_app_centros_zona ON app_centros(zona_id);
      END IF;
    END $$;
  `);

  /*
   * Cola de eventos de dominio hacia MC Central (fase 2).
   *
   * Es hermana de `cash_erp_outbox` y no la misma tabla a propósito: aquella
   * lleva `connector_key` y una clave ajena a `cash_operations`, y está en
   * producción. Mezclar dos dominios en una cola viva es riesgo gratuito.
   *
   * Y hay una diferencia que manda sobre todo el diseño: esta fila se escribe
   * DENTRO de la transacción que mueve el dinero. Si su INSERT fallara, se
   * desharía un cobro que ya ocurrió físicamente, que es la peor avería posible
   * en este módulo. Por eso aquí NO hay clave ajena, ni CHECK sobre el tipo, ni
   * ninguna restricción que dependa de los datos: lo único que puede rechazar
   * esta fila es que la base esté caída, y entonces el cobro tampoco se guarda.
   *
   * `estado` sí lleva CHECK porque su lista la escribe el worker, no los datos,
   * y vive en un solo sitio —éste— para no repetir el incidente de los motivos
   * de movimiento, donde dos bloques recreaban el mismo CHECK con listas
   * distintas y el servidor dejaba de arrancar.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_event_outbox (
      id BIGSERIAL PRIMARY KEY,
      -- Clave de deduplicación en destino. Se genera aquí y viaja como
      -- Idempotency-Key: reenviar el mismo evento no lo cuenta dos veces.
      event_id UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
      empresa_id UUID NOT NULL,
      -- El taller se copia en el evento aunque se pueda deducir de la caja:
      -- Central agrega por taller y no debería tener que preguntar por una
      -- caja que quizá se reasignó después. El evento cuenta lo que pasó
      -- ENTONCES, y eso incluye dónde pasó.
      centro_id UUID,
      register_id INTEGER,
      session_id INTEGER,
      aggregate_type TEXT,
      aggregate_id BIGINT,
      aggregate_version BIGINT,
      tipo TEXT NOT NULL,
      -- Cuándo OCURRIÓ, que no es cuándo se envía ni cuándo se tecleó.
      ocurrido_en_ms BIGINT NOT NULL,
      actor_user_id UUID,
      datos JSONB NOT NULL DEFAULT '{}'::jsonb,
      estado TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (estado IN ('PENDING','SENDING','SENT','ERROR','RETRY_PENDING','CANCELLED')),
      intentos INTEGER NOT NULL DEFAULT 0,
      proximo_intento_ms BIGINT,
      last_error TEXT,
      created_at_ms BIGINT NOT NULL,
      processed_at_ms BIGINT
    );

    CREATE INDEX IF NOT EXISTS cash_events_pendientes_idx
      ON cash_event_outbox(estado, proximo_intento_ms)
      WHERE estado IN ('PENDING','RETRY_PENDING');
    CREATE INDEX IF NOT EXISTS cash_events_empresa_idx
      ON cash_event_outbox(empresa_id, created_at_ms DESC);
    -- Orden de reconstrucción para Central: por agregado y versión.
    CREATE INDEX IF NOT EXISTS cash_events_agregado_idx
      ON cash_event_outbox(aggregate_type, aggregate_id, aggregate_version);
  `);

  /*
   * Versión del agregado, para que Central detecte un hueco o un evento que
   * llega tarde sin tener que fiarse del reloj.
   *
   * Sube dentro de bloqueos que YA existen —la jornada en `bloquearSesion` y la
   * caja en los ingresos bancarios—, así que no añade contención ninguna: el
   * incremento va donde ya había un `FOR UPDATE`.
   *
   * `NOT NULL DEFAULT 0` sobre una tabla con datos no reescribe las filas
   * (PostgreSQL guarda el valor por defecto en el catálogo desde la 11), así
   * que es seguro aunque la tabla sea grande.
   */
  await pool.query(`
    ALTER TABLE cash_sessions  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE cash_registers ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 0;
  `);

  /*
   * Integridad y versión de los justificantes (fase 9 de MC Central).
   *
   * · `sha256` es la huella del fichero tal y como se subió. Sirve para dos
   *   cosas: comprobar que lo que hay en el bucket hoy es lo mismo que se
   *   adjuntó —una factura que respalda una salida de caja no puede cambiar sin
   *   que se note— y detectar que el mismo papel se ha subido dos veces.
   *
   * · `version` y `reemplaza_a` porque un justificante SE SUSTITUYE, no se
   *   corrige: el escaneo salió torcido y se vuelve a escanear. El anterior se
   *   marca sustituido y se queda. Aquí no se borra nada, y menos lo que
   *   respalda un movimiento de dinero.
   *
   * Nullable: los documentos anteriores a esta fase no tienen huella, y eso es
   * un dato en sí mismo —no se puede verificar lo que se subió antes de
   * empezar a medirlo— no algo que haya que inventar.
   */
  await pool.query(`
    ALTER TABLE cash_operation_documents
      ADD COLUMN IF NOT EXISTS sha256 TEXT,
      ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS reemplaza_a INTEGER,
      ADD COLUMN IF NOT EXISTS sustituido BOOLEAN NOT NULL DEFAULT false;

    CREATE INDEX IF NOT EXISTS cash_docs_sha_idx
      ON cash_operation_documents(empresa_id, sha256) WHERE sha256 IS NOT NULL;
  `);

  /*
   * El cierre de caja que saca Genes, en PDF, colgado de la jornada.
   *
   * Es un documento de jornada más (`operation_id` NULL) con una marca que lo
   * distingue de los justificantes: va en su propia columna del histórico y en
   * su sitio del informe —detrás de nuestro arqueo, para comparar—, no
   * revuelto entre los tickets. Uno vivo por jornada: sustituirlo anula el
   * anterior, y el índice único impide que dos subidas a la vez dejen dos.
   */
  await pool.query(`
    ALTER TABLE cash_operation_documents
      ADD COLUMN IF NOT EXISTS clase TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS cash_docs_cierre_erp_uq
      ON cash_operation_documents(session_id)
      WHERE clase = 'CIERRE_ERP' AND NOT anulado;
  `);

  /*
   * Marca de reautenticación reciente.
   *
   * En la base y no en memoria: en Render hay varias instancias y la siguiente
   * petición puede caer en otra. Con un mapa en memoria, reautenticarse valdría
   * o no según a quién le tocara responder — intermitente y sin explicación,
   * que es la peor clase de fallo.
   *
   * Una fila por usuario, que se pisa: no interesa el histórico de cuándo se ha
   * identificado cada uno, y para eso ya está la auditoría.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_reauth (
      user_id UUID PRIMARY KEY,
      hasta_ms BIGINT NOT NULL
    );
  `);

  /*
   * Autorizaciones para cobrar una factura que ya consta cobrada.
   *
   * Una fila por excepción concedida, y CADA UNA VALE PARA UN SOLO COBRO. Todo
   * lo que la ata está en la propia fila —empresa, número de factura, importe—
   * porque una autorización que sirviera para otra factura o para otro importe
   * no autorizaría nada: sería una llave maestra con fecha de caducidad.
   *
   * Del token solo se guarda el hash. Es una credencial que vale dinero
   * mientras vive, y una copia de la base de datos no debe permitir cobrar.
   *
   * `solicitado_por` y `autorizado_por` van separados aunque a veces coincidan:
   * quién cobra y quién levanta la protección son dos preguntas distintas, y
   * mezclarlas es perder justo el dato por el que existe esta tabla.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_duplicate_overrides (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      /* Normalizada igual que se compara: sin espacios y en mayúsculas. */
      referencia TEXT NOT NULL,
      importe_centimos BIGINT NOT NULL CHECK (importe_centimos > 0),
      /* El cobro que ya existía cuando se concedió. Para el rastro. */
      operacion_previa_id INTEGER REFERENCES cash_operations(id) ON DELETE SET NULL,
      solicitado_por UUID,
      autorizado_por UUID NOT NULL,
      motivo TEXT,
      creado_at_ms BIGINT NOT NULL,
      expira_at_ms BIGINT NOT NULL,
      /* Al usarse queda marcada con el cobro que la gastó. No se borra: es el
         rastro de que la excepción se ejerció, y contra qué. */
      consumida_operation_id INTEGER REFERENCES cash_operations(id) ON DELETE SET NULL,
      consumida_at_ms BIGINT
    );
    CREATE INDEX IF NOT EXISTS cash_duplicate_overrides_vigentes_idx
      ON cash_duplicate_overrides(empresa_id, referencia)
      WHERE consumida_at_ms IS NULL;
  `);

  /*
   * Índice de cobertura para las consultas de consumo (fases 17 a 20).
   *
   * La predicción y el reparto preguntan lo mismo por cada caja: qué piezas han
   * salido dando cambio. Sin este índice, PostgreSQL recorría **la tabla
   * entera** de movimientos para contestarlo, así que el coste crecía con el
   * libro mayor de toda la empresa en vez de con la historia de esa caja — y el
   * libro mayor no mengua nunca.
   *
   * Medido sobre 365.000 movimientos (5 cajas, dos años): la llamada que hace
   * la pantalla de reparto pasa de 230 ms a 140 ms, y el plan deja de ser un
   * recorrido completo para ser una lectura solo del índice.
   *
   * `INCLUDE` en vez de más columnas de clave: no se busca por importe ni por
   * cantidad, solo se leen, y así el índice ocupa menos y no se reordena por
   * ellas.
   */
  await pool.query(`
    CREATE INDEX IF NOT EXISTS cash_denmov_consumo_idx
      ON cash_denomination_movements (session_id, motivo, direccion)
      INCLUDE (valor_unitario_centimos, cantidad);
  `);

  /*
   * Traslados de efectivo entre cajas de la misma empresa.
   *
   * La fase 19 sabía proponerlos —cruzar lo que sobra en una con lo que falta
   * en otra— pero no podía ejecutarlos, y por un motivo concreto: **en medio
   * del viaje el dinero no está en ninguna de las dos cajas**. Sin un documento
   * que lo represente, ese dinero se contaría dos veces o ninguna, que es el
   * doble conteo que la fase 4 vino a cerrar.
   *
   * Este es ese documento. La regla que lo sostiene es la misma que ya rige los
   * pedidos de cambio al banco y las entregas: **los asientos se hacen cuando
   * el dinero se mueve, no cuando se planea**. Al crear el traslado sale del
   * cajón de origen; al recibirlo entra en el de destino; en medio, ninguna de
   * las dos lo tiene y el tránsito dice dónde está y quién lo lleva.
   *
   * Cruza jornadas a propósito: se sale de un taller por la tarde y se llega al
   * otro al día siguiente. Cada asiento pertenece a la jornada en la que
   * ocurrió.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_transfers (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      numero TEXT NOT NULL,
      origen_register_id INTEGER NOT NULL REFERENCES cash_registers(id) ON DELETE RESTRICT,
      destino_register_id INTEGER NOT NULL REFERENCES cash_registers(id) ON DELETE RESTRICT,
      -- Una caja no se manda dinero a sí misma: sería un asiento de ida y otro
      -- de vuelta por el mismo importe, o sea, ruido en el libro mayor.
      CONSTRAINT cash_transfers_distintas CHECK (origen_register_id <> destino_register_id),

      estado TEXT NOT NULL DEFAULT 'EN_TRANSITO'
        CHECK (estado IN ('EN_TRANSITO','RECIBIDO','CANCELADO')),
      importe_centimos BIGINT NOT NULL CHECK (importe_centimos > 0),
      /* Lo que de verdad llegó, que puede no ser lo que salió. */
      recibido_centimos BIGINT,
      diferencia_motivo TEXT,

      /** Quién lleva la bolsa. Es lo que se pregunta cuando no aparece. */
      portador TEXT,
      notas TEXT,

      session_id_salida INTEGER REFERENCES cash_sessions(id) ON DELETE RESTRICT,
      operation_salida_id INTEGER REFERENCES cash_operations(id) ON DELETE RESTRICT,
      session_id_entrada INTEGER REFERENCES cash_sessions(id) ON DELETE RESTRICT,
      operation_entrada_id INTEGER REFERENCES cash_operations(id) ON DELETE RESTRICT,

      creado_por UUID,
      creado_at_ms BIGINT NOT NULL,
      cerrado_por UUID,
      cerrado_at_ms BIGINT
    );

    CREATE INDEX IF NOT EXISTS cash_transfers_empresa_idx
      ON cash_transfers(empresa_id, estado);
    CREATE INDEX IF NOT EXISTS cash_transfers_destino_idx
      ON cash_transfers(destino_register_id, estado);

    CREATE TABLE IF NOT EXISTS cash_transfer_lines (
      transfer_id INTEGER NOT NULL REFERENCES cash_transfers(id) ON DELETE CASCADE,
      -- ENVIADO o RECIBIDO: se guardan las dos, porque comparar lo que salió
      -- con lo que llegó es justo lo que hay que poder hacer.
      rol TEXT NOT NULL CHECK (rol IN ('ENVIADO','RECIBIDO')),
      valor_centimos INTEGER NOT NULL,
      cantidad INTEGER NOT NULL,
      PRIMARY KEY (transfer_id, rol, valor_centimos)
    );
  `);

  /*
   * El comprobante del banco se adjunta AL INGRESO, no a una jornada.
   *
   * Un ingreso junta varios cierres —el resguardo que da el banco cubre los
   * tres días de golpe— así que colgarlo de una jornada concreta sería mentir:
   * ¿de cuál? La fila de documentos gana un ancla más (`deposit_id`) y
   * `session_id` deja de ser obligatorio, con un CHECK que exige exactamente
   * un dueño: o jornada (con o sin operación) o ingreso, nunca ambos ni
   * ninguno. `documentosDeJornada` filtra por `session_id`, así que los
   * comprobantes de ingresos no se cuelan en los informes de cierre.
   */
  await pool.query(`
    ALTER TABLE cash_operation_documents
      ADD COLUMN IF NOT EXISTS deposit_id INTEGER REFERENCES cash_bank_deposits(id) ON DELETE RESTRICT;
    ALTER TABLE cash_operation_documents
      ALTER COLUMN session_id DROP NOT NULL;
    ALTER TABLE cash_operation_documents
      DROP CONSTRAINT IF EXISTS cash_opdoc_un_ancla;
    ALTER TABLE cash_operation_documents
      ADD CONSTRAINT cash_opdoc_un_ancla CHECK (
        (session_id IS NOT NULL AND deposit_id IS NULL)
        OR (session_id IS NULL AND deposit_id IS NOT NULL AND operation_id IS NULL)
      );
    CREATE INDEX IF NOT EXISTS cash_opdoc_deposit_idx
      ON cash_operation_documents(deposit_id) WHERE deposit_id IS NOT NULL;
  `);

  /*
   * Maestro de bancos, por empresa.
   *
   * El `codigo` son las cuatro cifras de entidad del IBAN, que es lo que
   * permite reconocer el banco al teclear la cuenta. Va por empresa y no
   * global porque el logotipo lo sube cada una: la lista de bancos es la misma
   * para todos, pero la imagen no se puede compartir entre inquilinos.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_banks (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      codigo TEXT NOT NULL,
      nombre TEXT NOT NULL,
      logo_url TEXT,
      activo BOOLEAN NOT NULL DEFAULT true,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (empresa_id, codigo)
    );
    CREATE INDEX IF NOT EXISTS cash_banks_empresa_idx ON cash_banks(empresa_id, activo);
  `);

  /*
   * Cuentas bancarias de la empresa: a dónde va el dinero de cada ingreso.
   *
   * Sin esto, un ingreso decía cuánto y cuándo pero no A DÓNDE, y con dos
   * bancos abiertos eso es justo lo que hace falta para conciliar contra el
   * extracto correcto.
   *
   * `activa` en vez de borrar: una cuenta que se cierra sigue siendo la de los
   * ingresos que ya se hicieron, y borrarla los dejaría huérfanos.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_bank_accounts (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      banco TEXT NOT NULL,
      /* IBAN normalizado: sin espacios y en mayúsculas, como se compara. */
      iban TEXT NOT NULL,
      /* Nombre corto para el desplegable: «BBVA nómina», «Caixa taller». */
      alias TEXT NOT NULL DEFAULT '',
      /* Logotipo del banco, para que el resguardo se reconozca de un vistazo. */
      logo_url TEXT,
      activa BOOLEAN NOT NULL DEFAULT true,
      por_defecto BOOLEAN NOT NULL DEFAULT false,
      orden INTEGER NOT NULL DEFAULT 0,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (empresa_id, iban)
    );
    CREATE INDEX IF NOT EXISTS cash_bank_accounts_empresa_idx
      ON cash_bank_accounts(empresa_id, activa, orden);
    ALTER TABLE cash_bank_accounts ADD COLUMN IF NOT EXISTS logo_url TEXT;
    /* El banco del maestro, del que sale el logotipo. Se resuelve solo por
       el código de entidad del IBAN. */
    ALTER TABLE cash_bank_accounts
      ADD COLUMN IF NOT EXISTS bank_id INTEGER REFERENCES cash_banks(id) ON DELETE SET NULL;
  `);

  /*
   * Enlaza con el maestro las cuentas que se dieron de alta ANTES de que
   * existiera.
   *
   * La columna se añadió vacía y solo se rellena al crear una cuenta nueva, así
   * que las que ya estaban se quedaban sin banco —y por tanto sin logotipo en
   * el resguardo— para siempre, sin que nada lo dijera.
   *
   * El enlace sale del propio IBAN: las cuatro cifras siguientes al `ES` y su
   * dígito de control son el código de entidad. Solo se tocan las que están a
   * NULL, así que esto no pisa nada puesto a mano y se puede repetir.
   */
  await pool.query(`
    UPDATE cash_bank_accounts c
       SET bank_id = b.id
      FROM cash_banks b
     WHERE c.bank_id IS NULL
       AND b.empresa_id = c.empresa_id
       AND c.iban LIKE 'ES%'
       AND length(c.iban) = 24
       AND b.codigo = substring(c.iban from 5 for 4)
  `);

  /*
   * Una sola cuenta por defecto por empresa. Índice único parcial y no una
   * comprobación en el código: con dos marcadas, «la de por defecto» dejaría
   * de significar nada y la elegida dependería del orden de la consulta.
   */
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS cash_bank_accounts_una_por_defecto_idx
      ON cash_bank_accounts(empresa_id) WHERE por_defecto;
  `);

  /*
   * La cuenta a la que fue cada ingreso. NULL en los ya hechos: no se puede
   * adivinar a qué banco fueron, y ponerles una a dedo sería inventarse un
   * dato contable. Se rellenan a mano desde la pantalla si hace falta.
   *
   * ON DELETE RESTRICT: una cuenta con ingresos detrás no se borra, se
   * desactiva.
   */
  await pool.query(`
    ALTER TABLE cash_bank_deposits
      ADD COLUMN IF NOT EXISTS bank_account_id INTEGER
        REFERENCES cash_bank_accounts(id) ON DELETE RESTRICT;
  `);

  /*
   * En qué piezas se queda lo que no se ingresa.
   *
   * El ingreso guarda el importe; esto guarda las piezas que quedan en la
   * bolsa, para enseñarlas desglosadas en la bolsa siguiente y en la posición
   * global. NULL = no se sabe (ingresos anteriores a esta columna, o una bolsa
   * que no cuadraba): se enseña «sin desglose» y se puede contar a mano.
   */
  await pool.query(`
    ALTER TABLE cash_bank_deposits
      ADD COLUMN IF NOT EXISTS remanente_piezas JSONB;
  `);

  /*
   * Reglas del escáner de facturas: qué TPV es de quién.
   *
   * Miran CAMPOS del resguardo, no su texto suelto, y eso no es un detalle. En
   * una factura real de este taller, cobrada por un TPV de BBVA, el resguardo
   * imprime «LBL : Visa CaixaBank», que es el producto de la tarjeta DEL
   * CLIENTE. Una regla de «si pone CaixaBank es CaixaBank» la clasificaría mal;
   * el número de comercio, en cambio, identifica el datáfono y no miente.
   *
   * `forma_pago` es un código del catálogo de la empresa y NO lleva clave
   * ajena: el catálogo es editable y una forma dada de baja no debe tumbar una
   * regla ni al revés. El clasificador comprueba al leer que el código siga
   * existiendo, y si no, se salta la regla y lo dice.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_payment_rules (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      campo TEXT NOT NULL
        CHECK (campo IN ('ADQUIRENTE','COMERCIO','TERMINAL','RED','CUENTA','PLANTILLA','TEXTO')),
      patron TEXT NOT NULL,
      forma_pago TEXT NOT NULL,
      /* 0..1. Es el techo de la propuesta: nunca sube por encima de esto. */
      confianza NUMERIC(3,2) NOT NULL DEFAULT 0.95
        CHECK (confianza >= 0 AND confianza <= 1),
      /* Si además puede quedar marcada sola en la pantalla de cobros. */
      auto_seleccionar BOOLEAN NOT NULL DEFAULT true,
      prioridad INTEGER NOT NULL DEFAULT 100,
      activa BOOLEAN NOT NULL DEFAULT true,
      notas TEXT,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (empresa_id, campo, patron)
    );
    CREATE INDEX IF NOT EXISTS cash_payment_rules_empresa_idx
      ON cash_payment_rules(empresa_id, activa, prioridad);
  `);

  /*
   * ── Reglas de SECCIÓN: qué papel es del taller y cuál de la gasolinera ────
   *
   * Gemela de `cash_payment_rules` y con la misma forma, pero tabla aparte a
   * propósito. Las dos decisiones se leen de sitios distintos del papel —la
   * sección la dice QUIÉN EMITE, la forma de cobro la dice el resguardo— y
   * cambian por motivos distintos. Juntarlas haría que editar una moviera las
   * dos, que es la clase de acoplamiento que se descubre tarde y mal.
   *
   * Sin clave ajena a `cash_sections`, mismo criterio que el resto del módulo:
   * el catálogo es editable y una sección dada de baja no debe tumbar una
   * regla. Que la sección siga activa se comprueba al clasificar, y si no lo
   * está se dice en vez de callarse.
   *
   * Los cuatro campos son los que el extractor YA lee, y eso no es casualidad:
   * lo que identifica al emisor se lee bien hoy, sin tocar el prompt.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_section_rules (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      campo TEXT NOT NULL
        CHECK (campo IN ('CIF_EMISOR','NOMBRE_EMISOR','SERIE','CONCEPTO')),
      patron TEXT NOT NULL,
      section_id INTEGER NOT NULL,
      /* 0..1. Es el techo de la propuesta: nunca sube por encima de esto. */
      confianza NUMERIC(3,2) NOT NULL DEFAULT 0.95
        CHECK (confianza >= 0 AND confianza <= 1),
      /* Si además puede cambiar el chip de sección sola en la pantalla. */
      auto_seleccionar BOOLEAN NOT NULL DEFAULT true,
      prioridad INTEGER NOT NULL DEFAULT 100,
      activa BOOLEAN NOT NULL DEFAULT true,
      notas TEXT,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (empresa_id, campo, patron)
    );
    CREATE INDEX IF NOT EXISTS cash_section_rules_empresa_idx
      ON cash_section_rules(empresa_id, activa, prioridad);
  `);

  /*
   * El rastro de cada escaneo.
   *
   * Se guarda lo que dijo el modelo, lo que se entendió, lo que se propuso y
   * —cuando el cobro acaba registrándose— con qué se quedó la persona. Sirve
   * para tres cosas que solo se pueden hacer si el dato está: investigar un
   * cobro mal clasificado meses después, medir cuánto acierta el escáner y
   * saber qué campos corrige siempre el mostrador, que es por dónde hay que
   * mejorarlo.
   *
   * `operation_id` es NULL mientras el cobro no exista, y puede quedarse NULL
   * para siempre: escanear no obliga a cobrar. Es justamente la prueba de que
   * el escáner no confirma nada.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_invoice_scans (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      session_id INTEGER REFERENCES cash_sessions(id) ON DELETE SET NULL,
      operation_id INTEGER REFERENCES cash_operations(id) ON DELETE SET NULL,

      /* Del fichero: nombre, tipo, tamaño y huella. El fichero en sí se cuelga
         del cobro por la vía de siempre, cuando el cobro existe. */
      nombre TEXT NOT NULL,
      mime TEXT NOT NULL,
      tamano_bytes BIGINT NOT NULL,
      sha256 TEXT NOT NULL,

      motor TEXT NOT NULL,
      duracion_ms INTEGER NOT NULL DEFAULT 0,
      /* Por qué no salió, cuando no sale. El escaneo que hay que investigar
         meses después es justo el que falló, así que también deja rastro. */
      error TEXT,
      /* Lo que dijo el modelo y lo que se entendió, uno al lado del otro. */
      extraccion_cruda JSONB,
      extraccion_normalizada JSONB,

      forma_pago_propuesta TEXT,
      forma_pago_confianza NUMERIC(3,2),
      forma_pago_motivo TEXT,
      regla_id INTEGER,
      auto_seleccionada BOOLEAN NOT NULL DEFAULT false,
      avisos JSONB,

      /* Se rellenan al confirmar el cobro, si se confirma. */
      campos_corregidos JSONB,
      forma_pago_final TEXT,
      confirmado_at_ms BIGINT,

      creado_por UUID,
      creado_at_ms BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cash_invoice_scans_empresa_idx
      ON cash_invoice_scans(empresa_id, creado_at_ms DESC);
    CREATE INDEX IF NOT EXISTS cash_invoice_scans_operacion_idx
      ON cash_invoice_scans(operation_id) WHERE operation_id IS NOT NULL;
    /* Añadida después de la tabla: un CREATE TABLE IF NOT EXISTS no toca una
       tabla que ya existe, y sin esto el primer escaneo fallido después de
       actualizar reventaría al escribir su rastro. */
    ALTER TABLE cash_invoice_scans ADD COLUMN IF NOT EXISTS error TEXT;
    /*
     * Qué sección se propuso. Va aquí, detrás de la tabla y no arriba con las
     * reglas: un ALTER sobre una tabla que todavía no existe revienta el
     * arranque del servidor, y eso no lo caza ningún typecheck — lo cazó la
     * primera ejecución contra PostgreSQL de verdad.
     *
     * Los escaneos anteriores se quedan con NULL, que es lo correcto: no se
     * propuso nada porque esto no existía. Un cero parecería una decisión.
     */
    ALTER TABLE cash_invoice_scans
      ADD COLUMN IF NOT EXISTS seccion_propuesta INTEGER,
      ADD COLUMN IF NOT EXISTS seccion_confianza NUMERIC(3,2),
      ADD COLUMN IF NOT EXISTS seccion_motivo TEXT,
      ADD COLUMN IF NOT EXISTS seccion_regla_id INTEGER,
      ADD COLUMN IF NOT EXISTS seccion_auto_seleccionada BOOLEAN;
  `);

  /*
   * ── AutoScan ──────────────────────────────────────────────────────────────
   *
   * Va AQUÍ, detrás de `cash_invoice_scans`, y no arriba con `cash_reauth`,
   * que es donde pegaría por tema: `cash_autoscan_inbox.scan_id` referencia
   * esa tabla, y una clave ajena a algo que todavía no existe se lleva por
   * delante el `initCash` entero sobre una base recién creada. Sobre una que
   * ya lo tenía todo no se nota — que es justo por qué hay que probarlo en
   * vacío.
   *
   * Un escáner del mostrador deja el PDF en una carpeta y el documento aparece
   * en Mobilink Cash sin que nadie pulse «subir factura».
   *
   * La pieza que obliga a tener tablas propias: **un documento de AutoScan
   * existe ANTES que la operación de caja**. `cash_operation_documents` cuelga
   * de una jornada (`session_id NOT NULL`) y de un cobro, y un escáner no sabe
   * de jornadas: alguien escanea a las 20:40 con la caja ya cerrada. Meterlo
   * ahí obligaría a inventar una jornada o a rechazar el documento, y las dos
   * cosas están mal.
   *
   * Cuando por fin se cobra con él, el documento SE PROMOCIONA a
   * `cash_operation_documents` apuntando al MISMO objeto del bucket. Un
   * documento físico, un blob.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_autoscan_devices (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      /* De app_centros. El dispositivo NO puede cambiarlo: lo hereda del
         código con el que se activó, y ese lo creó una persona. */
      centro_id UUID NOT NULL,
      nombre TEXT NOT NULL,
      /* Solo el hash. Una copia de la base de datos no debe permitir subir. */
      secret_hash TEXT NOT NULL UNIQUE,
      /* Versión del agente, que llega en el latido. Para saber a quién
         actualizar sin tener que entrar en cada mostrador. */
      version TEXT,
      creado_por UUID,
      creado_at_ms BIGINT NOT NULL,
      ultimo_visto_at_ms BIGINT,
      revocado_por UUID,
      revocado_at_ms BIGINT
    );
    CREATE INDEX IF NOT EXISTS cash_autoscan_devices_centro_idx
      ON cash_autoscan_devices(empresa_id, centro_id);

    /* El código que se teclea UNA vez en el agente para activarlo.
       Lleva dentro la empresa y el centro: es lo que hace que el dispositivo
       no pueda elegirlos. */
    CREATE TABLE IF NOT EXISTS cash_autoscan_activation_codes (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      centro_id UUID NOT NULL,
      codigo_hash TEXT NOT NULL UNIQUE,
      /* El nombre que llevará el dispositivo. Se decide al crear el código,
         no al activarlo: si lo eligiera el agente, dos mostradores acabarían
         llamándose «PC» y nadie sabría cuál revocar. */
      nombre TEXT NOT NULL,
      creado_por UUID,
      creado_at_ms BIGINT NOT NULL,
      expira_at_ms BIGINT NOT NULL,
      usado_at_ms BIGINT,
      usado_device_id INTEGER REFERENCES cash_autoscan_devices(id) ON DELETE SET NULL
    );

    /* La bandeja: documentos recibidos que todavía no son de ningún cobro. */
    CREATE TABLE IF NOT EXISTS cash_autoscan_inbox (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      centro_id UUID NOT NULL,
      device_id INTEGER NOT NULL REFERENCES cash_autoscan_devices(id) ON DELETE RESTRICT,

      sha256 TEXT NOT NULL,
      /* Metadato, NUNCA identificador: factura.pdf y factura_copia.pdf con los
         mismos bytes son el mismo documento. */
      nombre_original TEXT NOT NULL,
      mime TEXT NOT NULL,
      tamano_bytes INTEGER NOT NULL,
      /* Ruta en el bucket privado. La URL se firma al pedirla y caduca. */
      ruta TEXT NOT NULL,

      estado TEXT NOT NULL DEFAULT 'PENDIENTE'
        CHECK (estado IN ('PENDIENTE','ANALIZANDO','LISTO','USADO','FALLIDO','DESCARTADO')),
      error TEXT,
      intentos INTEGER NOT NULL DEFAULT 0,

      /* Distinta del sha256 a propósito: el sha responde «¿este contenido ya
         está?» y esto responde «¿esta misma petición ya se procesó?». Un
         reintento tras perder la conexión trae la misma clave. */
      idempotency_key TEXT NOT NULL,

      /* El análisis, para no volver a llamar a la IA cuando alguien lo abra. */
      scan_id INTEGER REFERENCES cash_invoice_scans(id) ON DELETE SET NULL,
      /* El cobro que acabó usándolo. NULL mientras espera. */
      operation_id INTEGER REFERENCES cash_operations(id) ON DELETE SET NULL,

      escaneado_at_ms BIGINT,
      recibido_at_ms BIGINT NOT NULL,
      analizado_at_ms BIGINT,
      usado_at_ms BIGINT,
      usado_por UUID,
      descartado_por UUID,
      descartado_at_ms BIGINT,
      descartado_motivo TEXT
    );

    /* Unicidad de CONTENIDO, por centro, y en la base de datos y no en la
       aplicación: dos agentes pueden subir el mismo PDF a la vez y un SELECT
       previo no lo impide. Excluye los descartados a propósito: si alguien
       tira un documento y lo vuelve a escanear, es que lo quiere. */
    CREATE UNIQUE INDEX IF NOT EXISTS cash_autoscan_inbox_contenido_idx
      ON cash_autoscan_inbox(empresa_id, centro_id, sha256)
      WHERE estado <> 'DESCARTADO';

    /* Idempotencia: el reintento de una subida cortada no crea otra fila. */
    CREATE UNIQUE INDEX IF NOT EXISTS cash_autoscan_inbox_idem_idx
      ON cash_autoscan_inbox(device_id, idempotency_key);

    /* La bandeja de un centro, que es la consulta de la pantalla. */
    CREATE INDEX IF NOT EXISTS cash_autoscan_inbox_bandeja_idx
      ON cash_autoscan_inbox(empresa_id, centro_id, estado, recibido_at_ms);
  `);

  /*
   * ── Conceptos de gasto y su destino ───────────────────────────────────────
   *
   * Para qué: hoy `cash_operations.concepto` es texto libre, y con texto libre
   * no hay estadística posible — «DIETA», «Dieta», «dietas Juan» y «DIETA JUAN»
   * son cuatro conceptos distintos para un ordenador y uno solo para el que
   * paga.
   *
   * ## Dos ejes que NO son el mismo, y por qué no se mezclan
   *
   * Ya existe `cash_sections`, y contesta **de qué negocio es este dinero**
   * (taller, gasolinera). El cierre y los informes YA desglosan por ella.
   *
   * Esto contesta otra pregunta: **a qué se ha imputado el gasto** — a un
   * operario, a la unidad móvil 1, a nada. Meter «taller turismo» y «taller
   * camión» como secciones habría partido en tres una sección que el cierre ya
   * usa, y los cierres anteriores se habrían quedado apuntando a algo que ya no
   * existe. Son dos ejes y viven separados.
   *
   * ## Un concepto dice qué destino pide
   *
   *     Dietas      → PERSONA        → sale la lista de operarios
   *     Ferretería  → CENTRO_COSTE   → taller turismo, taller camión, unidad móvil 1
   *     Varios      → NINGUNO        → no sale el segundo desplegable
   *
   * Por eso el segundo desplegable cambia solo: lo decide el concepto elegido,
   * no una regla escondida en la pantalla.
   *
   * ## Compatibilidad
   *
   * `concepto` se queda **exactamente como estaba**. Estas dos columnas son
   * opcionales y se añaden al lado. No hay migración que adivine que «DIETA»
   * era el concepto Dietas: adivinar el pasado es cómo se ensucian las
   * estadísticas antes de tener ninguna. Lo viejo se reclasifica a mano, como
   * ya se hace con la sección.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_expense_concepts (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      /* No cambia nunca: es lo que queda escrito en las operaciones. */
      codigo TEXT NOT NULL,
      nombre TEXT NOT NULL,
      /* Qué segundo desplegable pide este concepto. */
      tipo_destino TEXT NOT NULL DEFAULT 'NINGUNO',
      activo BOOLEAN NOT NULL DEFAULT true,
      orden INTEGER NOT NULL DEFAULT 0,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (empresa_id, codigo),
      CONSTRAINT cash_expense_concepts_tipo
        CHECK (tipo_destino IN ('NINGUNO','PERSONA','CENTRO_COSTE'))
    );
    CREATE INDEX IF NOT EXISTS cash_expense_concepts_empresa_idx
      ON cash_expense_concepts(empresa_id, activo, orden);

    /*
     * Los destinos, en UNA tabla con su tipo y no en dos.
     *
     * Un operario y un centro de coste se manejan igual —nombre, activo,
     * orden— y se eligen en el mismo desplegable. Dos tablas idénticas
     * obligarían a duplicar el CRUD, la API y la pantalla para no ganar nada;
     * el «tipo» ya separa lo que hay que separar y es justo por lo que se
     * filtra al enseñar la lista.
     */
    CREATE TABLE IF NOT EXISTS cash_expense_targets (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      tipo TEXT NOT NULL,
      codigo TEXT NOT NULL,
      nombre TEXT NOT NULL,
      activo BOOLEAN NOT NULL DEFAULT true,
      orden INTEGER NOT NULL DEFAULT 0,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (empresa_id, tipo, codigo),
      CONSTRAINT cash_expense_targets_tipo
        CHECK (tipo IN ('PERSONA','CENTRO_COSTE'))
    );
    CREATE INDEX IF NOT EXISTS cash_expense_targets_empresa_idx
      ON cash_expense_targets(empresa_id, tipo, activo, orden);
  `);

  /*
   * Cómo se llama en el ERP cada forma de cobro nuestra.
   *
   * Para cotejar el cierre del ERP con el nuestro hay que saber que «Datáfono
   * Clearone ta...» es lo que aquí llamamos CLEARONE. Eso es un dato del
   * taller, no algo que se pueda deducir: los nombres los pone quien configuró
   * el ERP hace años y no se parecen a los nuestros.
   *
   * ── Por qué una TABLA y no que lo adivine el modelo ───────────────────────
   *
   * Porque una tabla dice siempre lo mismo. Un modelo, no. El día que decidiera
   * que «TPV CAIXA» es efectivo, el cotejo diría que todo cuadra con un cobro
   * de tarjeta contado como caja, y el descuadre aparecería en el arqueo de la
   * tarde sin nada que lo explicara.
   *
   * ── La etiqueta se guarda NORMALIZADA ─────────────────────────────────────
   *
   * En mayúsculas y sin espacios de sobra, que es como se compara. El ERP la
   * imprime con mayúsculas inconsistentes —«CONTADO» y «Datáfono Clearone»— y
   * el modelo la copia tal cual la ve; sin normalizar, la misma forma entraría
   * dos veces y el cotejo fallaría solo a ratos, que es la peor forma de
   * fallar.
   *
   * El UNIQUE es sobre la etiqueta, no sobre la forma: varias etiquetas del ERP
   * pueden apuntar a la misma forma nuestra —un taller con dos datáfonos— pero
   * una etiqueta no puede significar dos cosas a la vez.
   *
   * ── Sin clave ajena a cash_payment_methods, y a propósito ─────────────────
   *
   * Mismo criterio que `cash_payment_rules`: el catálogo de formas es editable
   * y una forma dada de baja no debe tumbar una equivalencia ni al revés. Que
   * el código siga existiendo se comprueba al leer, y si no existe se dice.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_erp_payment_map (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      /* La etiqueta del ERP, normalizada: mayúsculas y sin espacios dobles. */
      etiqueta_erp TEXT NOT NULL,
      /* Código de cash_payment_methods. Sin FK, ver arriba. */
      forma_pago TEXT NOT NULL,
      creado_por UUID,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (empresa_id, etiqueta_erp)
    );
    CREATE INDEX IF NOT EXISTS cash_erp_payment_map_empresa_idx
      ON cash_erp_payment_map(empresa_id);
  `);

  /*
   * ── El resultado de cada cotejo con el ERP ────────────────────────────────
   *
   * Se guarda porque el cierre lo exige: no se cierra una jornada sin haberla
   * cotejado. Sin dejar rastro del cotejo, esa regla no se puede comprobar.
   *
   * ── Lo que NO se guarda, y es lo más importante de esta tabla ─────────────
   *
   * Ni la captura, ni las líneas, ni un solo nombre de cliente. La pantalla del
   * ERP lleva nombres y números de factura, y conservarla sería montar un
   * depósito de datos personales que nadie ha pedido y que nadie vigilaría.
   *
   * Aquí solo van CIFRAS: cuántas líneas, cuántas cuadraron y por cuánto. Es
   * todo lo que la puerta del cierre necesita saber, y es lo que hace que
   * guardar esto no tenga ningún coste de privacidad.
   *
   * `huella` es el estado de la jornada cuando se cotejó. Si al cerrar no
   * coincide, el cotejo es de antes de los últimos cobros y no vale: un OK
   * viejo enseñado como bueno es peor que no tener ninguno.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_erp_reconciliations (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      session_id INTEGER NOT NULL REFERENCES cash_sessions(id) ON DELETE CASCADE,
      /* Falso también cuando la lectura salió bloqueante y no hubo informe. */
      cuadra BOOLEAN NOT NULL,
      /* Cómo estaba la jornada al cotejar: «operaciones:ultimoId:suma». */
      huella TEXT NOT NULL,
      lineas_erp INTEGER NOT NULL DEFAULT 0,
      emparejadas INTEGER NOT NULL DEFAULT 0,
      a_revisar INTEGER NOT NULL DEFAULT 0,
      diferencia_cobros_centimos BIGINT NOT NULL DEFAULT 0,
      diferencia_pagos_centimos BIGINT NOT NULL DEFAULT 0,
      /* La lectura se declaró inservible: no llegó a haber informe. */
      lectura_bloqueante BOOLEAN NOT NULL DEFAULT false,
      cotejado_por UUID,
      created_at_ms BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cash_erp_reconciliations_sesion_idx
      ON cash_erp_reconciliations(session_id, id DESC);
  `);

  /*
   * Las dos columnas en las operaciones. `ADD COLUMN IF NOT EXISTS` y no
   * dentro del CREATE TABLE de arriba: `cash_operations` existe desde el
   * principio y su CREATE no se vuelve a ejecutar.
   *
   * `ON DELETE SET NULL` porque un concepto no se borra —se desactiva—, pero
   * si alguien lo borrara a mano en la base, un pago debe perder su
   * clasificación, no desaparecer.
   */
  await pool.query(`
    ALTER TABLE cash_operations
      ADD COLUMN IF NOT EXISTS expense_concept_id INTEGER
        REFERENCES cash_expense_concepts(id) ON DELETE SET NULL;
    ALTER TABLE cash_operations
      ADD COLUMN IF NOT EXISTS expense_target_id INTEGER
        REFERENCES cash_expense_targets(id) ON DELETE SET NULL;
    /* Por aquí entra la pantalla de estadísticas: gasto por concepto y fecha. */
    CREATE INDEX IF NOT EXISTS cash_operations_concepto_idx
      ON cash_operations(empresa_id, expense_concept_id, created_at_ms);
  `);

  /*
   * ── Liquidaciones de gastos de trabajadores ─────────────────────────────
   *
   * Un trabajador trae sus tickets —dietas, peajes, parking— y se le devuelve
   * lo que adelantó. La liquidación vive en Cash pero NO es un movimiento de
   * caja: se prepara, se revisa y se aprueba sin tocar el cajón, a veces
   * durante días. Solo al PAGARLA aparece un `cash_operations.PAYMENT`, y por
   * el camino de siempre, `registrarOperacion`. Es el simétrico de
   * `cash_advances`: allí se da dinero y vuelven tickets; aquí vienen tickets y
   * sale dinero.
   *
   * El diseño completo, con el porqué de cada columna, está en
   * `docs/PROMPT_gastos_trabajadores.md` (B.2).
   *
   * ## Quién cobra: `employee_id` sin clave foránea
   *
   * La identidad del trabajador es `sea_employees.id`. Esa tabla la crean las
   * migraciones de Supabase, no este arranque, así que en una base recién
   * creada —la de la CI— no existe y una clave foránea impediría arrancar. Es
   * el mismo caso, y la misma solución, que `techs.employee_id`
   * (`supabase/migrations/010_techs_employee_id.sql`).
   *
   * Tampoco sirve para aislar empresas: `sea_employees` no tiene `empresa_id`.
   * Eso lo da el destino PERSONA (`cash_expense_targets`, que sí lo tiene),
   * que pasa a ser la proyección del empleado dentro de Cash: UNA por empleado
   * y empresa, con índice único. Así no hay dos identidades para la misma
   * persona: el empleado es quien es, y el destino es cómo lo ve la caja.
   */
  await pool.query(`
    ALTER TABLE cash_expense_targets ADD COLUMN IF NOT EXISTS employee_id UUID;
    CREATE UNIQUE INDEX IF NOT EXISTS cash_expense_targets_employee_idx
      ON cash_expense_targets(empresa_id, employee_id) WHERE employee_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS cash_expense_claims (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      /* Ámbito al crearla. NULL = sin limitar, como las cajas sin taller. */
      centro_id UUID,
      /* LG-26-001: por empresa, sin caja. Ver siguienteNumeroDeEmpresa. */
      numero TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'BORRADOR'
        CHECK (estado IN ('BORRADOR','PRESENTADA','APROBADA','RECHAZADA','PAGADA','ANULADA')),
      /* La identidad (sin FK, ver arriba) y su proyección en Cash. */
      employee_id UUID,
      expense_target_id INTEGER NOT NULL REFERENCES cash_expense_targets(id) ON DELETE RESTRICT,
      /* La foto del nombre, para el histórico: como party_nombre en las operaciones. */
      empleado_nombre TEXT NOT NULL,
      /* Quién la creó. Es lo que usará el autoservicio del trabajador, cuando exista. */
      solicitante_user_id UUID,
      periodo_desde DATE,
      periodo_hasta DATE,
      /* Suma de las líneas INCLUIDAS. La calcula siempre el servidor. */
      total_centimos BIGINT NOT NULL DEFAULT 0,
      notas TEXT,
      presentada_por UUID, presentada_at_ms BIGINT,
      aprobada_por UUID, aprobada_at_ms BIGINT,
      rechazo_motivo TEXT, rechazada_por UUID, rechazada_at_ms BIGINT,
      /* El pago: la ÚNICA unión con el movimiento de caja. */
      operation_pago_id INTEGER REFERENCES cash_operations(id) ON DELETE RESTRICT,
      session_id_pago INTEGER REFERENCES cash_sessions(id) ON DELETE RESTRICT,
      centro_id_pago UUID,
      /* Reintentar el pago con la misma clave devuelve el mismo pago. */
      pago_idempotency_key TEXT,
      pagada_por UUID, pagada_at_ms BIGINT,
      anulada_por UUID, anulada_at_ms BIGINT, anulada_motivo TEXT,
      /* Sube con cada transición, como cash_sessions.version. */
      version BIGINT NOT NULL DEFAULT 0,
      creado_por UUID,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (empresa_id, numero)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS cash_expense_claims_pago_idx
      ON cash_expense_claims(operation_pago_id) WHERE operation_pago_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS cash_expense_claims_estado_idx
      ON cash_expense_claims(empresa_id, estado, updated_at_ms DESC);

    /*
     * Una línea = un ticket. Dos estados que NO se mezclan:
     *
     * · «analisis» — qué ha pasado con la lectura automática. Lo mueve la
     *   máquina. OMITIDO es «no se ha intentado» (sin IA, o antes de que la
     *   lectura exista) y no bloquea nada.
     * · «situacion» — si se paga o no. Lo mueve una persona.
     *
     * Una línea excluida puede seguir analizándose, y una cuya lectura falló
     * se paga igual si alguien la ha revisado a mano: la IA ayuda, nunca es
     * requisito.
     */
    CREATE TABLE IF NOT EXISTS cash_expense_claim_lines (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      claim_id INTEGER NOT NULL REFERENCES cash_expense_claims(id) ON DELETE RESTRICT,
      orden INTEGER NOT NULL DEFAULT 0,
      nombre TEXT NOT NULL,
      mime TEXT NOT NULL,
      tamano_bytes INTEGER NOT NULL,
      ruta TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      analisis TEXT NOT NULL DEFAULT 'OMITIDO'
        CHECK (analisis IN ('PENDIENTE','ANALIZANDO','LISTO','FALLIDO','OMITIDO')),
      situacion TEXT NOT NULL DEFAULT 'INCLUIDA'
        CHECK (situacion IN ('INCLUIDA','EXCLUIDA')),
      excluida_motivo TEXT, excluida_por UUID, excluida_at_ms BIGINT,
      revisada BOOLEAN NOT NULL DEFAULT false,
      revisada_por UUID, revisada_at_ms BIGINT,
      scan_id INTEGER REFERENCES cash_invoice_scans(id) ON DELETE SET NULL,
      analisis_error TEXT,
      analisis_intentos INTEGER NOT NULL DEFAULT 0,
      /* Lo LEÍDO no se toca después; lo de abajo es lo REVISADO, que es lo que vale. */
      leido JSONB,
      fecha DATE,
      emisor_nombre TEXT NOT NULL DEFAULT '',
      emisor_nif TEXT,
      numero_documento TEXT,
      concepto TEXT NOT NULL DEFAULT '',
      base_centimos BIGINT,
      iva_centimos BIGINT,
      importe_centimos BIGINT NOT NULL DEFAULT 0 CHECK (importe_centimos >= 0),
      moneda TEXT NOT NULL DEFAULT 'EUR',
      /*
       * La CATEGORÍA del gasto, cualquier concepto activo. A quién se
       * reembolsa es de la cabecera; el destino de la línea solo se guarda
       * cuando el concepto pide CENTRO_COSTE.
       */
      expense_concept_id INTEGER REFERENCES cash_expense_concepts(id) ON DELETE SET NULL,
      expense_target_id INTEGER REFERENCES cash_expense_targets(id) ON DELETE SET NULL,
      concepto_propuesto_id INTEGER,
      concepto_confianza NUMERIC(3,2),
      concepto_regla_id INTEGER,
      campos_corregidos JSONB,
      subido_por UUID,
      subido_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cash_expense_claim_lines_claim_idx
      ON cash_expense_claim_lines(claim_id, orden, id);
    CREATE INDEX IF NOT EXISTS cash_expense_claim_lines_sha_idx
      ON cash_expense_claim_lines(empresa_id, sha256);
    CREATE INDEX IF NOT EXISTS cash_expense_claim_lines_clave_idx
      ON cash_expense_claim_lines(empresa_id, emisor_nif, fecha, importe_centimos);

    /*
     * Cada coincidencia de duplicado es UNA FILA, con su resolución.
     *
     * Un ticket puede parecerse a varias cosas a la vez —el mismo fichero en
     * otra liquidación y la misma factura ya pagada— y cada una se resuelve
     * por separado y queda escrito quién decidió qué. Una columna de texto se
     * habría quedado con la última y habría borrado las demás.
     */
    CREATE TABLE IF NOT EXISTS cash_expense_claim_duplicates (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      line_id INTEGER NOT NULL REFERENCES cash_expense_claim_lines(id) ON DELETE RESTRICT,
      tipo TEXT NOT NULL CHECK (tipo IN ('MISMO_FICHERO','MISMA_CLAVE','MISMO_NUMERO')),
      referencia_tipo TEXT NOT NULL CHECK (referencia_tipo IN ('LINEA','DOCUMENTO','OPERACION')),
      referencia_id INTEGER NOT NULL,
      /* LG-26-003 o P-26-041: para enseñarlo sin ir a buscarlo. */
      referencia_numero TEXT,
      detectado_en TEXT NOT NULL CHECK (detectado_en IN ('SUBIDA','ANALISIS','PRESENTAR','PAGAR')),
      detectado_at_ms BIGINT NOT NULL,
      resolucion TEXT NOT NULL DEFAULT 'PENDIENTE'
        CHECK (resolucion IN ('PENDIENTE','ACEPTADA','EXCLUIDA','DESCARTADA')),
      resuelto_por UUID,
      resuelto_at_ms BIGINT,
      motivo TEXT,
      UNIQUE (line_id, tipo, referencia_tipo, referencia_id)
    );
    /*
     * EDICION se añadió después: corregir un ticket a mano también puede
     * destapar un duplicado. La restricción se rehace, como la de los tipos
     * de operación, porque un CREATE TABLE IF NOT EXISTS no la cambia.
     */
    ALTER TABLE cash_expense_claim_duplicates
      DROP CONSTRAINT IF EXISTS cash_expense_claim_duplicates_detectado_en_check;
    ALTER TABLE cash_expense_claim_duplicates
      ADD CONSTRAINT cash_expense_claim_duplicates_detectado_en_check
      CHECK (detectado_en IN ('SUBIDA','ANALISIS','EDICION','PRESENTAR','PAGAR'));

    /* Reglas de concepto: el mismo molde que cash_section_rules. */
    CREATE TABLE IF NOT EXISTS cash_expense_rules (
      id SERIAL PRIMARY KEY,
      empresa_id UUID NOT NULL,
      campo TEXT NOT NULL
        CHECK (campo IN ('TIPO_ESTABLECIMIENTO','NOMBRE_EMISOR','NIF_EMISOR','CONCEPTO')),
      patron TEXT NOT NULL,
      /* Sin FK, como cash_section_rules → cash_sections: el catálogo es editable. */
      expense_concept_id INTEGER NOT NULL,
      confianza NUMERIC(3,2) NOT NULL DEFAULT 0.9,
      auto_seleccionar BOOLEAN NOT NULL DEFAULT true,
      prioridad INTEGER NOT NULL DEFAULT 100,
      activa BOOLEAN NOT NULL DEFAULT true,
      creado_por UUID,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (empresa_id, campo, patron)
    );
  `);

  /*
   * Cajas asignadas a cada usuario.
   *
   * El taller del usuario ya estaba en `app_usuario_modulos.centro_id`; esto
   * es el escalón de debajo: dentro de su taller, qué cajas. Solo limita a los
   * cajeros y a consulta, y solo en las empresas que lo han encendido
   * (`exigir_asignacion_caja` en `cash_settings`): ver `asignaciones.ts`.
   *
   * Sin FK a `app_usuarios` porque es de Supabase y puede no estar en la base
   * de pruebas del módulo; a la caja, sí.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_usuario_cajas (
      empresa_id UUID NOT NULL,
      user_id UUID NOT NULL,
      register_id INTEGER NOT NULL REFERENCES cash_registers(id) ON DELETE CASCADE,
      asignado_por UUID,
      asignado_at_ms BIGINT NOT NULL,
      PRIMARY KEY (user_id, register_id)
    );
    CREATE INDEX IF NOT EXISTS cash_usuario_cajas_empresa_idx
      ON cash_usuario_cajas(empresa_id, user_id);
  `);

  /*
   * Responsables sin acceso a Configuración.
   *
   * Se guarda la EXCEPCIÓN y no el permiso: un responsable sin fila puede
   * configurar, que es como funcionaba todo antes de esto. Así, al desplegar
   * nadie pierde nada y el admin se lo quita a quien quiera desde «Usuarios y
   * cajas». El admin no se puede quitar a sí mismo: entra siempre.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_usuario_sin_configuracion (
      empresa_id UUID NOT NULL,
      user_id UUID NOT NULL,
      quitado_por UUID,
      quitado_at_ms BIGINT NOT NULL,
      PRIMARY KEY (empresa_id, user_id)
    );
  `);

  await asignarCodigosDeCaja();
  await renumerarDocumentos();

  await sembrarDenominaciones();

  console.log("Mobilink Cash: esquema inicializado correctamente");
}

/**
 * Semilla del catálogo de denominaciones.
 *
 * `ON CONFLICT DO NOTHING` a propósito: si alguien ha cambiado las piezas por
 * cartucho o ha desactivado la moneda de un céntimo, arrancar el servidor no
 * puede deshacer esa decisión. La semilla solo rellena lo que falta.
 */
async function sembrarDenominaciones(): Promise<void> {
  const ahora = Date.now();
  for (const d of DENOMINACIONES_SEMILLA) {
    await pool.query(
      `INSERT INTO cash_denominations
         (valor_centimos, tipo, etiqueta, piezas_por_cartucho, piezas_por_bolsa,
          activa, orden, created_at_ms, updated_at_ms)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)
       ON CONFLICT (valor_centimos) DO NOTHING`,
      [d.valor, d.tipo, d.etiqueta, d.piezasPorCartucho, d.piezasPorBolsa, d.activa, d.orden, ahora]
    );
  }
}


/**
 * Pone código a las cajas que no lo tienen: `TAR1`, `TAR2`, `REU1`…
 *
 * Tres letras del centro —o del nombre, si la caja no tiene centro— y un
 * ordinal dentro de ese centro. Es una PROPUESTA de arranque: el código se
 * edita en Configuración y, una vez cambiado, esto no vuelve a tocarlo, porque
 * solo rellena las que están vacías.
 *
 * Las tildes se quitan a propósito (`Alcañiz` → `ALC`): el código acaba escrito
 * a mano en un resguardo del banco y en un extracto, y ahí no hay tildes.
 */
async function asignarCodigosDeCaja(): Promise<void> {
  const { rows } = await pool.query(
    `SELECT id, empresa_id, centro, nombre FROM cash_registers
      WHERE codigo = '' ORDER BY empresa_id, centro, id`
  );
  if (rows.length === 0) return;

  // Los códigos ya en uso, por empresa, para no chocar con uno puesto a mano.
  const { rows: usados } = await pool.query(
    `SELECT empresa_id, codigo FROM cash_registers WHERE codigo <> ''`
  );
  const ocupados = new Map<string, Set<string>>();
  /* eslint-disable @typescript-eslint/no-explicit-any */
  for (const r of usados as any[]) {
    if (!ocupados.has(r.empresa_id)) ocupados.set(r.empresa_id, new Set());
    ocupados.get(r.empresa_id)!.add(r.codigo);
  }

  for (const c of rows as any[]) {
    if (!ocupados.has(c.empresa_id)) ocupados.set(c.empresa_id, new Set());
    const suyos = ocupados.get(c.empresa_id)!;
    const codigo = proponerCodigo(c.centro ?? "", c.nombre ?? "", suyos);
    suyos.add(codigo);
    await pool.query(`UPDATE cash_registers SET codigo = $2 WHERE id = $1`, [c.id, codigo]);
  }
  /* eslint-enable @typescript-eslint/no-explicit-any */
}

/**
 * Pasa los números viejos (`MC-IB-2026-000001`) al formato nuevo
 * (`TAR1-IB-26-001`).
 *
 * El número viejo no decía de qué caja salía y era largo de leer y de dictar.
 * El nuevo lleva delante el código de la caja, que es por donde se ordena y por
 * donde se concilia.
 *
 * Se renumera TODO el histórico —decisión tomada a sabiendas de que un número
 * ya impreso deja de coincidir— para que el histórico quede homogéneo y no
 * haya que mirar dos formatos.
 *
 * El tipo y el año se leen del número VIEJO, no de las fechas: el contador
 * antiguo iba por tipo y año, así que respetarlos es lo único que garantiza
 * que el orden nuevo sea el mismo que el que ya se emitió. La secuencia se
 * reparte por (caja, tipo, año) siguiendo el número antiguo, así que dos
 * documentos nunca intercambian su posición relativa.
 *
 * Es idempotente: solo toca las filas que aún tienen el formato viejo, y en la
 * segunda pasada no hay ninguna.
 */
async function renumerarDocumentos(): Promise<void> {
  // Cada tabla con su forma de llegar a la caja. Las operaciones van por la
  // jornada; las demás ya guardan el register_id.
  const tablas: { tabla: string; caja: string }[] = [
    {
      tabla: "cash_operations",
      caja: `(SELECT r.codigo FROM cash_sessions s
                JOIN cash_registers r ON r.id = s.register_id
               WHERE s.id = t.session_id)`,
    },
    { tabla: "cash_bank_deposits", caja: `(SELECT r.codigo FROM cash_registers r WHERE r.id = t.register_id)` },
    { tabla: "cash_change_orders", caja: `(SELECT r.codigo FROM cash_registers r WHERE r.id = t.register_id)` },
    { tabla: "cash_advances", caja: `(SELECT r.codigo FROM cash_registers r WHERE r.id = t.register_id)` },
  ];

  let renumerados = 0;
  for (const { tabla, caja } of tablas) {
    const { rowCount } = await pool.query(`
      WITH viejos AS (
        SELECT t.id,
               ${caja}                                        AS codigo,
               (regexp_match(t.numero, '^MC-([A-Z]+)-([0-9]{4})-([0-9]+)$'))[1] AS tipo,
               (regexp_match(t.numero, '^MC-([A-Z]+)-([0-9]{4})-([0-9]+)$'))[2] AS anio,
               (regexp_match(t.numero, '^MC-([A-Z]+)-([0-9]{4})-([0-9]+)$'))[3]::bigint AS seq
          FROM ${tabla} t
         WHERE t.numero ~ '^MC-[A-Z]+-[0-9]{4}-[0-9]+$'
      ),
      ordenados AS (
        SELECT id, codigo, tipo, anio,
               row_number() OVER (PARTITION BY codigo, tipo, anio ORDER BY seq) AS nueva
          FROM viejos
         WHERE codigo IS NOT NULL AND codigo <> ''
      )
      UPDATE ${tabla} t
         SET numero = o.codigo || '-' || o.tipo || '-' || right(o.anio, 2)
                      || '-' || lpad(o.nueva::text, 3, '0')
        FROM ordenados o
       WHERE t.id = o.id
    `);
    renumerados += rowCount ?? 0;
  }

  if (renumerados === 0) return;

  /*
   * Y los contadores, a la altura de lo renumerado. Sin esto el primer
   * documento nuevo saldría con el 001 y chocaría con el que ya existe: la
   * clave única lo rechazaría y no se podría registrar nada.
   *
   * La clave pasa a ser CAJA:TIPO:AÑO, que es justo el cambio de fondo — antes
   * era TIPO:AÑO para toda la instalación.
   */
  await pool.query(`
    INSERT INTO cash_document_counters (clave, last_seq)
    SELECT clave, MAX(seq)
      FROM (
        SELECT split_part(numero, '-', 1) || ':' || split_part(numero, '-', 2)
                 || ':20' || split_part(numero, '-', 3)          AS clave,
               split_part(numero, '-', 4)::bigint                AS seq
          FROM cash_operations WHERE numero ~ '^[A-Z0-9]+-[A-Z]+-[0-9]{2}-[0-9]+$'
        UNION ALL
        SELECT split_part(numero, '-', 1) || ':' || split_part(numero, '-', 2)
                 || ':20' || split_part(numero, '-', 3),
               split_part(numero, '-', 4)::bigint
          FROM cash_bank_deposits WHERE numero ~ '^[A-Z0-9]+-[A-Z]+-[0-9]{2}-[0-9]+$'
        UNION ALL
        SELECT split_part(numero, '-', 1) || ':' || split_part(numero, '-', 2)
                 || ':20' || split_part(numero, '-', 3),
               split_part(numero, '-', 4)::bigint
          FROM cash_change_orders WHERE numero ~ '^[A-Z0-9]+-[A-Z]+-[0-9]{2}-[0-9]+$'
        UNION ALL
        SELECT split_part(numero, '-', 1) || ':' || split_part(numero, '-', 2)
                 || ':20' || split_part(numero, '-', 3),
               split_part(numero, '-', 4)::bigint
          FROM cash_advances WHERE numero ~ '^[A-Z0-9]+-[A-Z]+-[0-9]{2}-[0-9]+$'
      ) todo
     GROUP BY clave
    ON CONFLICT (clave) DO UPDATE
      SET last_seq = GREATEST(cash_document_counters.last_seq, EXCLUDED.last_seq)
  `);

  console.log(`Mobilink Cash: ${renumerados} documentos renumerados al formato CAJA-TIPO-AA-NNN`);
}
