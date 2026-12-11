/**
 * API del panel de diagnóstico de Teltonika, dentro del Integration Hub.
 *
 * Se monta en el router del Hub, así que hereda su guard: solo entra un
 * super-admin (o el token de administrador del servidor). Encima de eso:
 *
 *  - **Aislamiento.** Todo se filtra por la empresa elegida en el panel
 *    (`tenantId`). Ver los equipos de todas, los que no tienen empresa y los
 *    intentos de IMEI desconocidos exige pedirlo explícitamente con
 *    `?todas=1`. Un tenant que no es una empresa no ve nada.
 *  - **Escrituras mínimas** y todas reversibles: dar de alta un IMEI (queda
 *    en 'alta', sin poder conectar), cambiar su estado o su empresa, y pedir
 *    un comando de SOLO LECTURA. No se borra nada.
 *  - **Sin secretos.** Ninguna respuesta lleva credenciales. La IP de origen
 *    y las posiciones sí salen: es lo que hace falta para diagnosticar y lo
 *    ve solo un super-admin.
 */

import type { Request, Response, Router } from "express";
import pool from "../../db.ts";
import {
  ambitoDesde,
  buscarEquipo,
  detalleEquipo,
  esquemaInstalado,
  identificadoresVistos,
  listarEquipos,
  paquetesDeEquipo,
  rechazosRecientes,
  registrosDeEquipo,
  type Ambito,
  type Consultable,
} from "../../telematica/diagnostico/consultas.ts";
import { comandoPermitido, COMANDOS_DE_LECTURA } from "../../telematica/protocolo/codec12.ts";
import { imeiTieneControlValido } from "../../telematica/protocolo/imei.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ESTADOS = ["alta", "autorizado", "bloqueado", "baja"] as const;

type Opciones = {
  /** Cómo identificar a quien pide algo, para la auditoría. Nunca un secreto. */
  quien: (req: Request) => string;
  db?: Consultable;
};

export type VehiculoEnlazado = {
  vehiculoId: string;
  matricula: string | null;
  bastidor: string | null;
  numeroUnidad: string | null;
  marca: string | null;
  modelo: string | null;
  tipo: string | null;
};

/**
 * Vehículos enlazados a estos IMEI en `integration_mappings` (system
 * 'teltonika'), con los datos de la ficha si la tabla existe en esta base.
 * La clave del mapa es `${empresa}|${imei}`: un enlace solo vale dentro de su
 * empresa.
 */
async function vehiculosEnlazados(db: Consultable, imeis: string[]): Promise<Map<string, VehiculoEnlazado>> {
  const salida = new Map<string, VehiculoEnlazado>();
  if (imeis.length === 0) return salida;
  const { rows: hay } = await db.query(
    `select to_regclass('public.integration_mappings') is not null as mapeos`,
  );
  if (!hay[0]?.mapeos) return salida;
  // La ficha del vehículo no tiene las mismas columnas en todas las bases (en
  // producción hay bastidor; en la base de pruebas, no). Solo se piden las que
  // existen, de una lista cerrada, para que una columna que falta no tumbe el
  // panel. Sin empresa_id no se cruza: el aislamiento entre empresas va antes.
  const { rows: cols } = await db.query(
    `select table_name, column_name from information_schema.columns
      where table_schema = 'public' and table_name in ('tc_vehiculos', 'tc_tipos_vehiculo')`,
  );
  const tiene = (t: string, c: string) => cols.some((r) => r.table_name === t && r.column_name === c);
  const conFicha = tiene("tc_vehiculos", "id") && tiene("tc_vehiculos", "empresa_id");
  const conTipo =
    conFicha && tiene("tc_vehiculos", "tipo_vehiculo_id") && tiene("tc_tipos_vehiculo", "id") && tiene("tc_tipos_vehiculo", "nombre");
  const camposFicha = conFicha
    ? ["matricula", "bastidor", "numero_unidad", "marca", "modelo"].filter((c) => tiene("tc_vehiculos", c))
    : [];
  const { rows } = await db.query(
    `select m.tenant_id, m.external_code as imei, m.mobilink_id
            ${camposFicha.map((c) => `, v.${c}`).join("")}
            ${conTipo ? ", t.nombre as tipo" : ""}
       from integration_mappings m
       ${conFicha ? "left join tc_vehiculos v on v.id::text = m.mobilink_id and v.empresa_id::text = m.tenant_id" : ""}
       ${conTipo ? "left join tc_tipos_vehiculo t on t.id = v.tipo_vehiculo_id" : ""}
      where m.entity_type = 'vehicle' and m.system = 'teltonika' and m.active
        and m.external_code = any($1::text[])`,
    [imeis],
  );
  for (const r of rows) {
    salida.set(`${r.tenant_id}|${r.imei}`, {
      vehiculoId: String(r.mobilink_id),
      matricula: (r.matricula as string | null) ?? null,
      bastidor: (r.bastidor as string | null) ?? null,
      numeroUnidad: (r.numero_unidad as string | null) ?? null,
      marca: (r.marca as string | null) ?? null,
      modelo: (r.modelo as string | null) ?? null,
      tipo: (r.tipo as string | null) ?? null,
    });
  }
  return salida;
}

export function montarTeltonika(router: Router, opciones: Opciones): void {
  const db: Consultable = opciones.db ?? (pool as unknown as Consultable);
  const base = "/admin/telematics/teltonika";

  /** Ámbito de la petición, o responde 400 y devuelve null. */
  function ambito(req: Request, res: Response): Ambito | null {
    const tenant = (req.header("x-tenant-id") || req.query?.tenantId || req.body?.tenantId) as string | undefined;
    const todas = req.query?.todas === "1" || req.body?.todas === true;
    const a = ambitoDesde(tenant, todas);
    if (!a) {
      res.status(400).json({ error: "elige_empresa", message: "Elige una empresa, o «Todas las empresas»." });
      return null;
    }
    return a;
  }

  async function conEsquema(res: Response): Promise<number | null> {
    const v = await esquemaInstalado(db);
    if (v === null) {
      res.status(409).json({
        error: "telematica_no_instalada",
        message: "Las tablas de Telemática no están en esta base. Ver docs/telematica/DESPLIEGUE.md.",
      });
      return null;
    }
    return v;
  }

  const imeiDe = (req: Request) => String(req.params.imei ?? "");

  async function intentar(res: Response, f: () => Promise<unknown>) {
    try {
      await f();
    } catch (e) {
      console.error("[telematica] error en el panel:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "internal_error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  router.get(`${base}/equipos`, (req, res) =>
    intentar(res, async () => {
      const a = ambito(req, res);
      if (!a) return;
      const version = await conEsquema(res);
      if (version === null) return;
      const buscado = typeof req.query.imei === "string" && /^\d{15}$/.test(req.query.imei) ? req.query.imei : undefined;
      const equipos = await listarEquipos(db, a, buscado);
      const enlaces = await vehiculosEnlazados(db, equipos.map((e) => e.imei));
      res.json({
        esquema: version,
        ambito: "todas" in a ? "todas" : "empresa",
        equipos: equipos.map((e) => ({ ...e, vehiculo: e.empresaId ? (enlaces.get(`${e.empresaId}|${e.imei}`) ?? null) : null })),
        rechazos: await rechazosRecientes(db, a),
        comandosPermitidos: [...COMANDOS_DE_LECTURA, "readio <id AVL>", "getparam <id de parámetro>"],
      });
    }),
  );

  router.get(`${base}/equipos/:imei`, (req, res) =>
    intentar(res, async () => {
      const a = ambito(req, res);
      if (!a || (await conEsquema(res)) === null) return;
      const d = await detalleEquipo(db, a, imeiDe(req));
      if (!d) return res.status(404).json({ error: "no_encontrado" });
      const enlaces = await vehiculosEnlazados(db, [d.equipo.imei]);
      res.json({ ...d, vehiculo: d.equipo.empresaId ? (enlaces.get(`${d.equipo.empresaId}|${d.equipo.imei}`) ?? null) : null });
    }),
  );

  router.get(`${base}/equipos/:imei/paquetes`, (req, res) =>
    intentar(res, async () => {
      const a = ambito(req, res);
      if (!a || (await conEsquema(res)) === null) return;
      const p = await paquetesDeEquipo(db, a, imeiDe(req), {
        limite: Number(req.query.limite) || 20,
        soloErrores: req.query.errores === "1",
      });
      if (!p) return res.status(404).json({ error: "no_encontrado" });
      res.json({ paquetes: p });
    }),
  );

  router.get(`${base}/equipos/:imei/registros`, (req, res) =>
    intentar(res, async () => {
      const a = ambito(req, res);
      if (!a || (await conEsquema(res)) === null) return;
      const hasta = req.query.hasta ? new Date(String(req.query.hasta)) : new Date();
      const desde = req.query.desde ? new Date(String(req.query.desde)) : new Date(hasta.getTime() - 24 * 3_600_000);
      if (Number.isNaN(desde.getTime()) || Number.isNaN(hasta.getTime())) return res.status(400).json({ error: "fechas" });
      const r = await registrosDeEquipo(db, a, imeiDe(req), { desde, hasta, limite: Number(req.query.limite) || 200 });
      if (!r) return res.status(404).json({ error: "no_encontrado" });
      res.json({ desde, hasta, registros: r });
    }),
  );

  router.get(`${base}/equipos/:imei/identificadores`, (req, res) =>
    intentar(res, async () => {
      const a = ambito(req, res);
      if (!a || (await conEsquema(res)) === null) return;
      const r = await identificadoresVistos(db, a, imeiDe(req));
      if (!r) return res.status(404).json({ error: "no_encontrado" });
      res.json({ identificadores: r });
    }),
  );

  // ── Escrituras ────────────────────────────────────────────────────────────

  router.post(`${base}/equipos`, (req, res) =>
    intentar(res, async () => {
      if ((await conEsquema(res)) === null) return;
      const imei = String(req.body?.imei ?? "").trim();
      if (!imeiTieneControlValido(imei)) {
        return res.status(400).json({ error: "imei_invalido", message: "El IMEI debe tener 15 dígitos y un dígito de control correcto." });
      }
      const empresaId = req.body?.empresaId ? String(req.body.empresaId) : null;
      if (empresaId && !UUID.test(empresaId)) return res.status(400).json({ error: "empresa_invalida" });
      const notas = req.body?.notas ? String(req.body.notas).slice(0, 500) : null;
      const { rows } = await db.query(
        `insert into tel_dispositivos (imei, empresa_id, notas, estado, simulado)
         values ($1, $2::uuid, $3, 'alta', false)
         on conflict (imei) do nothing
         returning id, imei, estado`,
        [imei, empresaId, [notas, `Alta desde el panel por ${opciones.quien(req)}`].filter(Boolean).join(" · ")],
      );
      if (!rows[0]) return res.status(409).json({ error: "ya_existe", message: "Ese IMEI ya está dado de alta." });
      // Queda en 'alta': todavía NO puede conectar. Autorizarlo es otro paso.
      res.status(201).json(rows[0]);
    }),
  );

  router.patch(`${base}/equipos/:imei`, (req, res) =>
    intentar(res, async () => {
      const a = ambito(req, res);
      if (!a || (await conEsquema(res)) === null) return;
      const equipo = await buscarEquipo(db, a, imeiDe(req));
      if (!equipo) return res.status(404).json({ error: "no_encontrado" });
      const cambios: string[] = [];
      const valores: unknown[] = [equipo.id];
      if (req.body?.estado !== undefined) {
        if (!ESTADOS.includes(req.body.estado)) return res.status(400).json({ error: "estado_invalido", validos: ESTADOS });
        valores.push(req.body.estado);
        cambios.push(`estado = $${valores.length}`);
      }
      if (req.body?.empresaId !== undefined) {
        const e = req.body.empresaId === null ? null : String(req.body.empresaId);
        if (e !== null && !UUID.test(e)) return res.status(400).json({ error: "empresa_invalida" });
        // Mover un equipo de empresa solo desde «todas»: desde una empresa
        // no se puede regalar un equipo a otra.
        if (!("todas" in a)) return res.status(403).json({ error: "solo_desde_todas" });
        valores.push(e);
        cambios.push(`empresa_id = $${valores.length}::uuid`);
      }
      if (req.body?.firmware !== undefined) {
        valores.push(req.body.firmware === null ? null : String(req.body.firmware).slice(0, 80));
        cambios.push(`firmware = $${valores.length}`);
      }
      if (cambios.length === 0) return res.status(400).json({ error: "nada_que_cambiar" });
      valores.push(`${new Date().toISOString()} ${opciones.quien(req)}: ${cambios.map((c) => c.split(" =")[0]).join(", ")}`);
      const { rows } = await db.query(
        `update tel_dispositivos
            set ${cambios.join(", ")}, actualizado_en = now(),
                notas = left(concat_ws(E'\\n', notas, $${valores.length}::text), 4000)
          where id = $1
          returning imei, estado, empresa_id, firmware`,
        valores,
      );
      res.json(rows[0]);
    }),
  );

  router.post(`${base}/equipos/:imei/comandos`, (req, res) =>
    intentar(res, async () => {
      const a = ambito(req, res);
      if (!a) return;
      const version = await conEsquema(res);
      if (version === null) return;
      if (version < 5) return res.status(409).json({ error: "falta_migracion_0005" });
      const comando = String(req.body?.comando ?? "").trim();
      if (!comandoPermitido(comando)) {
        return res.status(400).json({
          error: "comando_no_permitido",
          message: "En esta fase solo se mandan comandos que leen. Nada que cambie el equipo ni nada del CAN.",
          permitidos: [...COMANDOS_DE_LECTURA, "readio <id AVL>", "getparam <id de parámetro>"],
        });
      }
      const equipo = await buscarEquipo(db, a, imeiDe(req));
      if (!equipo) return res.status(404).json({ error: "no_encontrado" });
      const { rows } = await db.query(
        `insert into tel_comandos (dispositivo_id, comando, solicitado_por) values ($1, $2, $3)
         returning id, comando, estado, solicitado_en, caduca_en`,
        [equipo.id, comando, opciones.quien(req)],
      );
      res.status(201).json({
        ...rows[0],
        aviso: "Se enviará cuando el equipo esté conectado y el receptor tenga TEL_COMANDOS=1.",
      });
    }),
  );

  router.post(`${base}/comandos/:id/cancelar`, (req, res) =>
    intentar(res, async () => {
      const a = ambito(req, res);
      if (!a || (await conEsquema(res)) === null) return;
      if (!UUID.test(String(req.params.id))) return res.status(400).json({ error: "id_invalido" });
      // Solo si el equipo del comando está en el ámbito, y solo si aún no ha salido.
      const { rows } = await db.query(
        `update tel_comandos c set estado = 'cancelado'
           from tel_dispositivos d
          where c.id = $1 and d.id = c.dispositivo_id and c.estado = 'pendiente'
            and (${"todas" in a ? "true" : "d.empresa_id = $2::uuid"})
          returning c.id, c.estado`,
        "todas" in a ? [req.params.id] : [req.params.id, a.empresaId],
      );
      if (!rows[0]) return res.status(409).json({ error: "no_cancelable" });
      res.json(rows[0]);
    }),
  );
}
