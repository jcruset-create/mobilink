/**
 * Taller de una asistencia, deducido del técnico y la furgoneta asignados.
 *
 * ── Por qué ─────────────────────────────────────────────────────────────────
 *
 * En producción nadie tiene taller fijo (`assist_panel_users` vacía): todo el
 * mundo entra como administrador o con el token del panel, y desde el 28/07
 * ninguna asistencia nueva tiene `tallerId` (141 a 10/12/2026). `tallerAlCrear`
 * solo cubre al usuario con taller fijo. Decisión del 10/12: si el técnico y la
 * furgoneta asignados son del MISMO taller, la asistencia es de ese taller.
 *
 * ── Por qué en la base de datos ─────────────────────────────────────────────
 *
 * Técnico y furgoneta se asignan desde muchos sitios: el alta y la edición del
 * panel, la cola y la redirección, Central (`connect/service.ts`) y Lite. Y en
 * cualquier orden: primero el técnico y luego la furgoneta, o al revés, o los
 * dos a la vez. Un disparador sobre `roadside_assistances` los ve todos sin que
 * cada ruta tenga que acordarse; repetir la regla en cada una es la forma
 * segura de que alguna se quede sin ella.
 *
 * ── Las reglas ──────────────────────────────────────────────────────────────
 *
 *  1. Apagado (`ASSIST_TALLER_AUTO` distinto de «1»): no hace nada.
 *  2. Solo asistencias creadas DESPUÉS de encenderlo por primera vez
 *     (`assist_taller_auto.desde_ms`). Una histórica no cambia aunque alguien
 *     la edite: el panel guarda todos los campos en cada edición y, sin este
 *     corte, abrir y guardar una vieja le pondría taller.
 *  3. Sin taller, técnico y furgoneta del mismo taller → ese taller, con
 *     `tallerOrigen = 'auto_tecnico_furgoneta'`.
 *  4. Sin taller, de talleres distintos → no se asigna; `tallerRevisar =
 *     'conflicto'` con los dos talleres en `tallerRevisarDetalle`.
 *  5. Sin taller y con una sola evidencia → nada (no se adivina).
 *  6. Con taller → NUNCA se cambia. Si técnico y furgoneta apuntan juntos a
 *     otro taller, `tallerRevisar = 'reasignacion'`: la oficina decide.
 *  7. Quien cambia el taller a mano (o la herramienta de #873) deja el aviso
 *     resuelto y el origen en `manual` si no dice otro.
 *  8. Cada asignación y cada aviso nuevo deja una línea en `app_auditoria`.
 *
 * ── Permisos ────────────────────────────────────────────────────────────────
 *
 * Poner `tallerId` hace visible la asistencia a los usuarios con ese taller
 * fijo. Por eso solo se asigna con las DOS evidencias de acuerdo (el técnico y
 * la furgoneta son de ese taller: va a hacerla ese taller) y nunca se quita ni
 * se cambia un taller ya puesto, que es lo que podría sacarla de la vista de
 * quien la creó o enseñársela a otro taller sin que nadie lo decida.
 */

import db from "../db.ts";

export const ACCION_AUTO = "assist.taller.auto_asignado";
export const ACCION_AVISO = "assist.taller.revisar";

/** Pura, para probarla: qué haría el disparador con estas evidencias. */
export function decidirTaller(p: { tallerActual: number | null; tec: number | null; fur: number | null }):
  | { accion: "asignar"; tallerId: number }
  | { accion: "revisar"; motivo: "conflicto" | "reasignacion" }
  | { accion: "nada" } {
  const deAcuerdo = p.tec != null && p.fur != null && p.tec === p.fur ? p.tec : null;
  if (p.tallerActual == null) {
    if (deAcuerdo != null) return { accion: "asignar", tallerId: deAcuerdo };
    if (p.tec != null && p.fur != null) return { accion: "revisar", motivo: "conflicto" };
    return { accion: "nada" };
  }
  if (deAcuerdo != null && deAcuerdo !== p.tallerActual) return { accion: "revisar", motivo: "reasignacion" };
  return { accion: "nada" };
}

export function tallerAutomaticoEncendido(env: Record<string, string | undefined> = process.env): boolean {
  return String(env.ASSIST_TALLER_AUTO ?? "").trim() === "1";
}

/** Uuid de la empresa para la auditoría; validado antes de meterlo en el SQL. */
function empresaAuditoria(): string {
  const v = String(process.env.DEFAULT_EMPRESA_ID || "00000000-0000-4000-a000-000000000001").trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : "00000000-0000-4000-a000-000000000001";
}

export async function initTallerAutomatico(): Promise<void> {
  await db.query(`
    ALTER TABLE roadside_assistances ADD COLUMN IF NOT EXISTS "tallerOrigen" TEXT;
    ALTER TABLE roadside_assistances ADD COLUMN IF NOT EXISTS "tallerRevisar" TEXT;
    ALTER TABLE roadside_assistances ADD COLUMN IF NOT EXISTS "tallerRevisarDetalle" JSONB;
    CREATE TABLE IF NOT EXISTS assist_taller_auto (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      activo BOOLEAN NOT NULL DEFAULT false,
      desde_ms BIGINT
    );
  `);
  // Solo la toca el servidor: ni la API pública de Supabase ni sus usuarios
  // pueden leerla ni cambiarla (en Supabase, una tabla nueva de «public» puede
  // nacer abierta a anon/authenticated). En una base sin esos roles, se ignora.
  await db.query(`ALTER TABLE assist_taller_auto ENABLE ROW LEVEL SECURITY`);
  await db.query(`DO $$ BEGIN
      REVOKE ALL ON assist_taller_auto FROM anon, authenticated;
    EXCEPTION WHEN undefined_object THEN NULL; END $$`);
  const activo = tallerAutomaticoEncendido();
  // `desde_ms` se fija la PRIMERA vez que se enciende y ya no cambia: apagar y
  // volver a encender no debe tocar lo creado mientras estuvo apagado.
  await db.query(
    `INSERT INTO assist_taller_auto (id, activo, desde_ms) VALUES (1, $1, CASE WHEN $1 THEN $2::bigint END)
     ON CONFLICT (id) DO UPDATE SET activo = EXCLUDED.activo,
       desde_ms = COALESCE(assist_taller_auto.desde_ms, EXCLUDED.desde_ms)`,
    [activo, Date.now()],
  );

  const empresa = empresaAuditoria();
  await db.query(`
    CREATE OR REPLACE FUNCTION assist_taller_automatico() RETURNS TRIGGER AS $f$
    DECLARE
      cfg RECORD;
      tec INTEGER;
      fur INTEGER;
      acuerdo INTEGER;
      aviso TEXT;
    BEGIN
      SELECT activo, desde_ms INTO cfg FROM assist_taller_auto WHERE id = 1;
      IF cfg IS NULL OR NOT cfg.activo OR cfg.desde_ms IS NULL THEN RETURN NEW; END IF;
      IF COALESCE(NEW."createdAtMs", 0) < cfg.desde_ms THEN RETURN NEW; END IF;

      -- Cambio de taller hecho por alguien (panel, herramienta): manda él.
      IF TG_OP = 'UPDATE' AND NEW."tallerId" IS DISTINCT FROM OLD."tallerId" THEN
        IF NEW."tallerOrigen" IS NOT DISTINCT FROM OLD."tallerOrigen" THEN NEW."tallerOrigen" := 'manual'; END IF;
        NEW."tallerRevisar" := NULL;
        NEW."tallerRevisarDetalle" := NULL;
        RETURN NEW;
      END IF;

      -- Nada que mirar si no cambian ni el técnico ni la furgoneta.
      IF TG_OP = 'UPDATE'
         AND NEW."assignedTechName" IS NOT DISTINCT FROM OLD."assignedTechName"
         AND NEW."assignedVehicleName" IS NOT DISTINCT FROM OLD."assignedVehicleName"
         AND NEW."webfleetVehicleId" IS NOT DISTINCT FROM OLD."webfleetVehicleId" THEN
        RETURN NEW;
      END IF;

      SELECT t."tallerId" INTO tec FROM techs t
       WHERE NEW."assignedTechName" IS NOT NULL AND t.name = NEW."assignedTechName" LIMIT 1;
      SELECT v."tallerId" INTO fur FROM roadside_vehicles v
       WHERE (NEW."webfleetVehicleId" IS NOT NULL AND v."webfleetVehicleId" = NEW."webfleetVehicleId")
          OR (NEW."assignedVehicleName" IS NOT NULL AND v.name = NEW."assignedVehicleName")
       LIMIT 1;
      acuerdo := CASE WHEN tec IS NOT NULL AND fur IS NOT NULL AND tec = fur THEN tec END;

      IF NEW."tallerId" IS NULL THEN
        IF acuerdo IS NOT NULL THEN
          NEW."tallerId" := acuerdo;
          NEW."tallerOrigen" := 'auto_tecnico_furgoneta';
          NEW."tallerRevisar" := NULL;
          NEW."tallerRevisarDetalle" := NULL;
          IF TG_OP = 'UPDATE' THEN
            BEGIN
            INSERT INTO app_auditoria (empresa_id, accion, entidad, entidad_id, detalle)
            VALUES ('${empresa}', '${ACCION_AUTO}', 'roadside_assistance', NEW.id::text,
                    jsonb_build_object('tallerId', acuerdo, 'motivo', 'técnico y furgoneta del mismo taller',
                                       'tecnico', NEW."assignedTechName", 'furgoneta', NEW."assignedVehicleName"));
            EXCEPTION WHEN OTHERS THEN NULL; -- la auditoría nunca impide guardar la asistencia
            END;
          END IF;
          RETURN NEW;
        ELSIF tec IS NOT NULL AND fur IS NOT NULL THEN
          aviso := 'conflicto';
        ELSE
          NEW."tallerRevisar" := NULL;
          NEW."tallerRevisarDetalle" := NULL;
          RETURN NEW;
        END IF;
      ELSIF acuerdo IS NOT NULL AND acuerdo <> NEW."tallerId" THEN
        aviso := 'reasignacion';
      ELSE
        NEW."tallerRevisar" := NULL;
        NEW."tallerRevisarDetalle" := NULL;
        RETURN NEW;
      END IF;

      NEW."tallerRevisar" := aviso;
      NEW."tallerRevisarDetalle" := jsonb_build_object('tecnico', tec, 'furgoneta', fur, 'actual', NEW."tallerId");
      IF TG_OP = 'UPDATE' AND OLD."tallerRevisar" IS DISTINCT FROM aviso THEN
        BEGIN
        INSERT INTO app_auditoria (empresa_id, accion, entidad, entidad_id, detalle)
        VALUES ('${empresa}', '${ACCION_AVISO}', 'roadside_assistance', NEW.id::text,
                NEW."tallerRevisarDetalle" || jsonb_build_object('aviso', aviso));
        EXCEPTION WHEN OTHERS THEN NULL; -- la auditoría nunca impide guardar la asistencia
        END;
      END IF;
      RETURN NEW;
    END
    $f$ LANGUAGE plpgsql;
  `);
  // Las altas con técnico y furgoneta ya puestos dejan su auditoría DESPUÉS del
  // INSERT: antes no hay id. Lo hace este segundo disparador.
  await db.query(`
    CREATE OR REPLACE FUNCTION assist_taller_automatico_alta() RETURNS TRIGGER AS $f$
    BEGIN
      IF NEW."tallerOrigen" = 'auto_tecnico_furgoneta' THEN
        BEGIN
        INSERT INTO app_auditoria (empresa_id, accion, entidad, entidad_id, detalle)
        VALUES ('${empresa}', '${ACCION_AUTO}', 'roadside_assistance', NEW.id::text,
                jsonb_build_object('tallerId', NEW."tallerId", 'motivo', 'técnico y furgoneta del mismo taller (alta)',
                                   'tecnico', NEW."assignedTechName", 'furgoneta', NEW."assignedVehicleName"));
        EXCEPTION WHEN OTHERS THEN NULL; -- la auditoría nunca impide guardar la asistencia
        END;
      ELSIF NEW."tallerRevisar" IS NOT NULL THEN
        BEGIN
        INSERT INTO app_auditoria (empresa_id, accion, entidad, entidad_id, detalle)
        VALUES ('${empresa}', '${ACCION_AVISO}', 'roadside_assistance', NEW.id::text,
                NEW."tallerRevisarDetalle" || jsonb_build_object('aviso', NEW."tallerRevisar"));
        EXCEPTION WHEN OTHERS THEN NULL; -- la auditoría nunca impide guardar la asistencia
        END;
      END IF;
      RETURN NULL;
    END
    $f$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS trg_assist_taller_automatico ON roadside_assistances;
    CREATE TRIGGER trg_assist_taller_automatico
      BEFORE INSERT OR UPDATE OF "assignedTechName", "assignedVehicleName", "webfleetVehicleId", "tallerId"
      ON roadside_assistances FOR EACH ROW EXECUTE FUNCTION assist_taller_automatico();
    DROP TRIGGER IF EXISTS trg_assist_taller_automatico_alta ON roadside_assistances;
    CREATE TRIGGER trg_assist_taller_automatico_alta
      AFTER INSERT ON roadside_assistances FOR EACH ROW EXECUTE FUNCTION assist_taller_automatico_alta();
  `);
}
