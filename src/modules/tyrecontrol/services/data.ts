import { supabase } from "./supabase";
import { codigoDeUso } from "../catalogo/usos";
import { hasRealValue, normalizarValor, type TipoDatoItv } from "./itvValores";
import { medidaCanonica, sufijoComercial } from "./medidas";
import { recorrerPaginas } from "./paginacion";
import type { Etiqueta } from "./etiquetasIntervencion";
import { pasosDesdeFilas, SEMANAS_CHECKPOINT, type PasoCheckpoint } from "./marcasDelRanking";
import type { CombinacionCat, ReferenciaCat } from "./catalogoVinculado";
import { claveModelo, kgDeIndice, kmhDeCodigo, medidaDeCatalogo, partesDeMedida, type PlanImportacion } from "./importarCatalogo";
import { claveDeMedida, minimoDeLaGoma, SIN_MINIMOS, type MinimosDeEmpresa } from "./umbralProfundidad";
import { mapaUltimasMediciones, type Medicion } from "./ultimaMedicion";
import type { PosicionOperario } from "./ubicacionOperario";
import type { LecturaParteProveedor } from "./parteProveedor";
import type {
  AlertaPresion,
  Delegacion, DelegacionInput, Empresa, EmpresaInput, Perfil, Rol,
  TipoVehiculo, PosicionVehiculo, Vehiculo, VehiculoInput,
  Neumatico, NeumaticoInput, MontajeActual, HistorialMontaje, DestinoDesmontaje, MotivoDesmontaje,
  ClienteAlmacen, ProductoAlmacen, OperacionNeumatico, TipoOperacion, FichaGenerica,
  RevisionVehiculo, RevisionDetalle, AutorizacionOperacion,
  MarcaNeumatico, MarcaVehiculo, ModeloNeumatico, MedidaNeumatico, IndiceCarga, IndiceVelocidad, MotivoFueraAlmacen,
  TipoIncidencia, TipoIncidenciaInput, MotivoPendiente, MotivoPendienteInput,
  Fabricante, MarcaContadores, TyreSize, TyreSizeInput, ReferenciaNeumatico,
  ConfigEjes, TipoLlanta, VehiculoEje, UmbralesEmpresa, UmbralMedida, UmbralCategoria, PrecioMedida, WebfleetConfig,
  ConfigIdentificacion, IdentificacionMedida, ModoIdentificacion, PendienteIdentificar,
  UsadoEnAlmacen, ResumenAlmacenUsados,
  VehiculoWebfleetEstado, PresenciaEnBase, WebfleetSyncConfig, RevisionEstado, RevisionFlag, WebfleetAlerta,
  OperacionMantenimiento, PlanMantenimiento, PlanMantenimientoInput, PlanEstado, MantenimientoRealizada,
  PlantillaMantenimiento, PlantillaItem, LoteRevision, LoteVehiculo,
  CatTipoOperacion, CatMotivo, CatDestino, CatTipoReparacion, CatResultadoReparacion, OperacionAdjunto, ReservaNeumatico, OperacionMovimiento,
  PerfilCliente,
} from "../types";

function clean<T extends Record<string, any>>(obj: T): T {
  const out: any = {};
  for (const [k, v] of Object.entries(obj)) out[k] = typeof v === "string" ? (v.trim() || null) : v;
  return out;
}

// Deja solo las columnas permitidas (descarta joins anidados, id, timestamps…)
function pick<T extends Record<string, any>>(obj: T, cols: readonly string[]): Record<string, any> {
  const out: Record<string, any> = {};
  for (const c of cols) if (c in obj) out[c] = obj[c];
  return clean(out);
}

const COLS_EMPRESA = ["nombre", "cif", "codigo_cliente", "telefono", "email", "direccion", "ciudad", "provincia", "codigo_postal", "pais", "activo"] as const;
const COLS_DELEGACION = ["empresa_id", "nombre", "direccion", "ciudad", "provincia", "codigo_postal", "pais", "responsable", "telefono", "email", "activo", "base_lat", "base_lng", "base_radio_m", "zona_externa_nombre", "base_genera_avisos"] as const;
const COLS_VEHICULO = [
  "empresa_id", "delegacion_id", "tipo_vehiculo_id", "matricula", "numero_unidad", "marca", "modelo", "bastidor",
  "fecha_matriculacion", "webfleet_vehicle_id", "km_actual", "origen_km", "activo", "config_ejes_id", "medida_id",
  "tipo_llanta_id", "medidas_por_eje", "sensor_presion", "revision_intervalo_dias", "revision_intervalo_km",
  // Los datos de la ficha técnica no son columnas: van a tc_vehiculo_atributos_tecnicos.
] as const;
const COLS_NEUMATICO = ["empresa_id", "codigo_interno", "numero_serie", "dot", "marca", "modelo", "medida", "indice_carga", "indice_velocidad", "rfid_epc", "estado", "fecha_compra", "coste_compra", "proveedor", "referencia_almacen", "activo", "almacen_producto_id"] as const;

// ── Empresas ─────────────────────────────────────────────────
export async function listarEmpresas(): Promise<Empresa[]> {
  const { data, error } = await supabase.from("tc_empresas").select("*").order("nombre");
  if (error) throw new Error(error.message);
  return (data ?? []) as Empresa[];
}

export async function obtenerEmpresa(id: string): Promise<Empresa | null> {
  const { data, error } = await supabase.from("tc_empresas").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as Empresa) ?? null;
}

export async function crearEmpresa(input: EmpresaInput): Promise<Empresa> {
  const { data, error } = await supabase.from("tc_empresas").insert(pick(input, COLS_EMPRESA)).select("*").single();
  if (error) throw new Error(error.message);
  return data as Empresa;
}

export async function actualizarEmpresa(id: string, patch: Partial<EmpresaInput>): Promise<void> {
  const { error } = await supabase.from("tc_empresas").update({ ...pick(patch, COLS_EMPRESA), updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Enlace con almacén (clientes) ───────────────────────────────
export async function listarClientesAlmacen(q?: string): Promise<ClienteAlmacen[]> {
  let query = supabase.from("tc_clientes_almacen").select("*").order("nombre");
  if (q) query = query.ilike("nombre", `%${q}%`);
  const { data, error } = await query.limit(50);
  if (error) throw new Error(error.message);
  return (data ?? []) as ClienteAlmacen[];
}

export async function enlazarClienteAlmacen(empresaId: string, clienteAlmacenId: string | null): Promise<void> {
  const { error } = await supabase.from("tc_empresas").update({ cliente_almacen_id: clienteAlmacenId, updated_at: new Date().toISOString() }).eq("id", empresaId);
  if (error) throw new Error(error.message);
}

export async function listarProductosAlmacen(q?: string): Promise<ProductoAlmacen[]> {
  let query = supabase.from("tc_productos_almacen").select("*").order("marca").order("medida");
  if (q) query = query.or(`marca.ilike.%${q}%,medida.ilike.%${q}%,modelo.ilike.%${q}%`);
  const { data, error } = await query.limit(2000);
  if (error) throw new Error(error.message);
  return (data ?? []) as ProductoAlmacen[];
}

// ── Delegaciones ─────────────────────────────────────────────
export async function listarDelegaciones(empresaId?: string): Promise<Delegacion[]> {
  let q = supabase.from("tc_delegaciones").select("*, empresa:tc_empresas(*)").order("nombre");
  if (empresaId) q = q.eq("empresa_id", empresaId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Delegacion[];
}

export async function crearDelegacion(input: DelegacionInput): Promise<void> {
  const { error } = await supabase.from("tc_delegaciones").insert(pick(input, COLS_DELEGACION));
  if (error) throw new Error(error.message);
}

export async function actualizarDelegacion(id: string, patch: Partial<DelegacionInput>): Promise<void> {
  const { error } = await supabase.from("tc_delegaciones").update({ ...pick(patch, COLS_DELEGACION), updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Usuarios ─────────────────────────────────────────────────
export async function listarUsuarios(empresaId?: string): Promise<Perfil[]> {
  let q = supabase.from("tc_usuarios").select("*, empresa:tc_empresas!tc_usuarios_empresa_id_fkey(*), delegacion:tc_delegaciones(*)").order("nombre");
  if (empresaId) q = q.eq("empresa_id", empresaId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Perfil[];
}

export type NuevoUsuario = {
  nombre: string;
  email: string;
  /** Solo para usuarios de APK (allí es el PIN). En el panel se entra por
   *  enlace de email, así que para un cliente se deja vacío. */
  password?: string;
  rol: Rol;
  acceso_apk: boolean;
  acceso_panel: boolean;
  empresa_id?: string;
  delegacion_id?: string | null;
  perfil_cliente?: PerfilCliente | null;
};

export async function crearUsuario(input: NuevoUsuario): Promise<void> {
  // La Edge Function "crear-usuario" no está desplegada; se usa el backend
  // (server en Render, con service-role), igual que para eliminar usuarios.
  const { data: sess } = await supabase.auth.getSession();
  const token = sess.session?.access_token;
  if (!token) throw new Error("Sesión no válida");
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/usuarios`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(input),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || (j as any)?.error) throw new Error((j as any)?.error || "Error creando usuario");
}

// ── Catálogo: tipos y posiciones ─────────────────────────────
/**
 * Los tipos de vehículo. Por defecto solo los activos, que es lo que quieren
 * los desplegables de alta; la pantalla de Configuración pide también los
 * inactivos, porque si no, un tipo desactivado no se podría volver a activar
 * desde ningún sitio.
 */
export async function listarTiposVehiculo(
  opciones: { incluirInactivos?: boolean } = {},
): Promise<TipoVehiculo[]> {
  let q = supabase.from("tc_tipos_vehiculo").select("*");
  if (!opciones.incluirInactivos) q = q.eq("activo", true);
  const { data, error } = await q.order("nombre");
  if (error) throw new Error(error.message);
  return (data ?? []) as TipoVehiculo[];
}

/**
 * Cuántos vehículos son de este tipo. Solo para avisar antes de desactivarlo:
 * desactivar no los toca —siguen con su plano y sus montajes— pero conviene
 * decir a cuántos afecta antes de que el tipo desaparezca de los desplegables.
 */
export async function contarVehiculosDeTipo(tipoId: string): Promise<number> {
  const { count, error } = await supabase
    .from("tc_vehiculos").select("id", { count: "exact", head: true }).eq("tipo_vehiculo_id", tipoId);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/**
 * Da de alta un tipo de vehículo. Hasta ahora esto solo se podía hacer por
 * migración SQL, así que un tipo nuevo (una tractora de 2 ejes, un autocar
 * con el tercer eje gemelo) tenía que esperar a que alguien escribiera el
 * `insert`. Escribe en el catálogo, así que la RLS solo lo deja a un
 * administrador Mobilink: es la misma regla que ya tenía la edición.
 */
export async function crearTipoVehiculo(tipo: {
  nombre: string; descripcion: string; numero_ejes: number; numero_ruedas: number;
  configuracion_ejes: string | null;
  revision_intervalo_dias: number | null; revision_intervalo_km: number | null;
}): Promise<TipoVehiculo> {
  const { data, error } = await supabase
    .from("tc_tipos_vehiculo").insert({ ...tipo, activo: true }).select("*").single();
  if (error) {
    // `nombre` es único: lo más probable es que ya exista, y decirlo así
    // ahorra ir a buscarlo entre los inactivos.
    if ((error as { code?: string }).code === "23505") {
      throw new Error(`Ya hay un tipo con la clave «${tipo.nombre}».`);
    }
    throw new Error(error.message);
  }
  return data as TipoVehiculo;
}

/** Cambia cualquier campo del tipo, incluidos nombre, ejes y ruedas. */
export async function actualizarTipoVehiculo(
  tipoId: string,
  cambios: Partial<Pick<TipoVehiculo,
    "nombre" | "descripcion" | "numero_ejes" | "numero_ruedas" | "configuracion_ejes" |
    "revision_intervalo_dias" | "revision_intervalo_km" | "activo">>,
): Promise<void> {
  const { error } = await supabase.from("tc_tipos_vehiculo").update(cambios).eq("id", tipoId);
  if (error) {
    if ((error as { code?: string }).code === "23505") throw new Error("Ya hay un tipo con esa clave.");
    throw new Error(error.message);
  }
}

export async function listarPosiciones(tipoId: string): Promise<PosicionVehiculo[]> {
  const { data, error } = await supabase
    .from("tc_posiciones_vehiculo")
    .select("*").eq("tipo_vehiculo_id", tipoId).eq("activo", true)
    .order("orden_visual");
  if (error) throw new Error(error.message);
  return (data ?? []) as PosicionVehiculo[];
}

export async function actualizarImagenChasis(tipoId: string, url: string | null): Promise<void> {
  const { error } = await supabase.from("tc_tipos_vehiculo").update({ imagen_chasis_url: url }).eq("id", tipoId);
  if (error) throw new Error(error.message);
}

// Imagen de chasis con los ejes separados: SOLO la usa la pantalla de "Cambiar
// neumático" de la APK; la ficha y el resto siguen con imagen_chasis_url.
export async function subirImagenChasisCambio(tipoId: string, file: File): Promise<string> {
  const extension = file.name.split(".").pop() || "png";
  const ruta = `cambio/${tipoId}/${Date.now()}.${extension}`;
  const { error } = await supabase.storage.from("tc-chasis").upload(ruta, file, { upsert: true });
  if (error) throw new Error(error.message);
  return supabase.storage.from("tc-chasis").getPublicUrl(ruta).data.publicUrl;
}
export async function actualizarImagenChasisCambio(tipoId: string, url: string | null): Promise<void> {
  const { error } = await supabase.from("tc_tipos_vehiculo").update({ imagen_chasis_cambio_url: url }).eq("id", tipoId);
  if (error) throw new Error(error.message);
}

export async function guardarOrdenRevisionPosicion(id: string, orden: number | null): Promise<void> {
  const { error } = await supabase.from("tc_posiciones_vehiculo").update({ orden_revision: orden }).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function guardarCoordenadasPosicion(id: string, coords: { pos_x: number; pos_y: number; pos_w: number; pos_h: number }): Promise<void> {
  const { error } = await supabase.from("tc_posiciones_vehiculo").update(coords).eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Vehículos ────────────────────────────────────────────────
const VEHICULO_SELECT = "*, empresa:tc_empresas(*), delegacion:tc_delegaciones(*), tipo:tc_tipos_vehiculo(*), config_ejes:tc_config_ejes(*)";

export async function listarVehiculos(filtros?: { empresaId?: string }): Promise<Vehiculo[]> {
  let q = supabase.from("tc_vehiculos").select(VEHICULO_SELECT).order("matricula");
  if (filtros?.empresaId) q = q.eq("empresa_id", filtros.empresaId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Vehiculo[];
}

export async function obtenerVehiculo(id: string): Promise<Vehiculo | null> {
  const { data, error } = await supabase.from("tc_vehiculos").select(VEHICULO_SELECT).eq("id", id).maybeSingle();
  if (error) return null;
  return (data as unknown as Vehiculo) ?? null;
}

export async function crearVehiculo(input: VehiculoInput): Promise<string> {
  const payload = pick(input, COLS_VEHICULO);
  payload.matricula = String(input.matricula ?? "").trim().toUpperCase();
  const { data, error } = await supabase.from("tc_vehiculos").insert(payload).select("id").single();
  if (error) throw new Error(error.message);
  return (data as { id: string }).id;
}

export async function actualizarVehiculo(id: string, patch: Partial<VehiculoInput>): Promise<void> {
  const next: any = { ...pick(patch, COLS_VEHICULO), updated_at: new Date().toISOString() };
  if (patch.matricula != null) next.matricula = String(patch.matricula).trim().toUpperCase();
  const { error } = await supabase.from("tc_vehiculos").update(next).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function actualizarUsuario(id: string, patch: Partial<Perfil>): Promise<void> {
  const { error } = await supabase
    .from("tc_usuarios")
    .update({
      nombre: patch.nombre,
      rol: patch.rol,
      activo: patch.activo,
      acceso_apk: patch.acceso_apk,
      acceso_panel: patch.acceso_panel,
      delegacion_id: patch.delegacion_id,
      // Sin valor no se manda: la columna llega con la migración de los
      // perfiles, y guardar una ficha no puede depender de ella.
      perfil_cliente: patch.perfil_cliente,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Histórico de revisiones realizadas (filtros en servidor) ───
export async function listarRevisionesHistorico(filtros: {
  desde?: string | null;   // yyyy-MM-dd
  hasta?: string | null;
  empresaId?: string | null;
  tecnicoId?: string | null;
  limite?: number;
}): Promise<any[]> {
  let q = supabase
    .from("revisiones_vehiculo")
    .select(
      "id, fecha_revision, created_at, medido_at, momento, estado_revision, km_vehiculo, empresa_id, tecnico_id, " +
      // El cronómetro de la APK. Lleva guardándose desde hace tiempo y no se
      // veía en ninguna pantalla: `duracion_seg` es de punta a punta y
      // `trabajo_seg` descuenta las pausas. Una revisión del CheckPoint no
      // trae ninguno de los dos, y es correcto: el arco mide al paso.
      "inicio_at, fin_at, duracion_seg, trabajo_seg, pausa_seg, n_pausas, tipo_revision, " +
      "vehiculo:tc_vehiculos(id, matricula, numero_unidad, empresa:tc_empresas(nombre), delegacion:tc_delegaciones(nombre), tipo:tc_tipos_vehiculo(imagen_chasis_url)), " +
      "tecnico:tc_usuarios(nombre), incidencias:tc_incidencias(id, estado), " +
      // Para saber QUIÉN midió. Una revisión del arco no tiene técnico, pero
      // tampoco lo tiene una importación de Excel: "sin técnico" no distingue
      // una de otra. Lo que las separa es el método de cada medición.
      "detalles:revisiones_neumaticos_detalle(metodo_profundidad, metodo_presion)"
    )
    .in("estado_revision", ["completada", "completada_con_incidencias", "completada_incidencia_pendiente"]);
  if (filtros.desde) q = q.gte("fecha_revision", filtros.desde);
  if (filtros.hasta) q = q.lte("fecha_revision", filtros.hasta);
  if (filtros.empresaId) q = q.eq("empresa_id", filtros.empresaId);
  if (filtros.tecnicoId) q = q.eq("tecnico_id", filtros.tecnicoId);
  const { data, error } = await q
    // Por `momento` (columna generada = medido_at ?? created_at), que es
    // justo lo que pinta la columna Hora. Ordenar por created_at y enseñar
    // medido_at hacía saltar la lista: un informe del CheckPoint se importa
    // de una vez, así que sus revisiones comparten created_at pero tienen
    // horas de medición de toda la semana.
    .order("momento", { ascending: false })
    .limit(filtros.limite ?? 200);
  if (error) throw new Error(error.message);
  return data ?? [];
}

// Incidencias de una revisión concreta (para la ficha del histórico).
export async function listarIncidenciasDeRevision(revisionId: string): Promise<any[]> {
  const { data, error } = await supabase.from("tc_incidencias")
    .select("id, gravedad, estado, foto_url, motivo_pendiente, posicion:tc_posiciones_vehiculo(nombre, codigo_posicion, eje, lado), problemas:tc_incidencia_problemas(tipo, estado)")
    .eq("revision_id", revisionId)
    .order("detectada_at", { ascending: true });
  if (error) throw new Error(error.message);
  return data ?? [];
}

// ── Empresas visibles por usuario (ficha de usuario) ───────────
/**
 * Pantallas permitidas de un cliente. `null` = todas las de su rol.
 *
 * Se usa tc_permisos_cliente (nativa de TyreControl) y NO app_usuario_modulos:
 * aquella referencia app_usuarios, y un cliente creado desde este panel solo
 * existe en tc_usuarios — el guardado habría fallado por clave ajena.
 * Su RLS ya permite a un administrador gestionar los de su empresa y a cada
 * usuario leer los suyos, así que va directo por Supabase.
 */
export async function obtenerPantallasUsuario(usuarioId: string): Promise<string[] | null> {
  const { data, error } = await supabase
    .from("tc_permisos_cliente")
    .select("pantalla, puede_ver")
    .eq("usuario_id", usuarioId);
  if (error) throw new Error(error.message);
  const filas = data ?? [];
  if (filas.length === 0) return null; // sin filas = sin restricción
  return filas.filter((f: any) => f.puede_ver).map((f: any) => String(f.pantalla));
}

/** Guarda las pantallas permitidas. `null` (o lista vacía) = todas. */
export async function guardarPantallasUsuario(usuarioId: string, pantallas: string[] | null): Promise<void> {
  const { error: delErr } = await supabase
    .from("tc_permisos_cliente").delete().eq("usuario_id", usuarioId);
  if (delErr) throw new Error(delErr.message);
  // Lista vacía = sin restricción, igual que null: guardar cero pantallas
  // dejaría al usuario fuera de todo sin manera de avisarle.
  if (!pantallas || pantallas.length === 0) return;
  const filas = [...new Set(pantallas)].map((pantalla) => ({
    usuario_id: usuarioId, pantalla, puede_ver: true,
  }));
  const { error } = await supabase.from("tc_permisos_cliente").insert(filas);
  if (error) throw new Error(error.message);
}

export async function listarEmpresasDeUsuario(usuarioId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("tc_operador_empresas")
    .select("empresa_id")
    .eq("usuario_id", usuarioId);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => r.empresa_id as string);
}

/// empresaIds = null → modo automático (ve todas, incluidas las futuras);
/// array → asignación manual exacta (el login/trigger no la tocan).
export async function guardarEmpresasUsuario(usuarioId: string, empresaIds: string[] | null): Promise<void> {
  if (empresaIds === null) {
    const { error: e1 } = await supabase.from("tc_usuarios")
      .update({ empresas_manual: false, updated_at: new Date().toISOString() }).eq("id", usuarioId);
    if (e1) throw new Error(e1.message);
    const { data: empresas, error: e2 } = await supabase.from("tc_empresas").select("id").eq("activo", true);
    if (e2) throw new Error(e2.message);
    if (empresas && empresas.length > 0) {
      const { error: e3 } = await supabase.from("tc_operador_empresas").upsert(
        empresas.map((e: any) => ({ usuario_id: usuarioId, empresa_id: e.id })),
        { onConflict: "usuario_id,empresa_id" }
      );
      if (e3) throw new Error(e3.message);
    }
    return;
  }
  const { error: e1 } = await supabase.from("tc_usuarios")
    .update({ empresas_manual: true, updated_at: new Date().toISOString() }).eq("id", usuarioId);
  if (e1) throw new Error(e1.message);
  const { error: e2 } = await supabase.from("tc_operador_empresas").delete().eq("usuario_id", usuarioId);
  if (e2) throw new Error(e2.message);
  if (empresaIds.length > 0) {
    const { error: e3 } = await supabase.from("tc_operador_empresas")
      .insert(empresaIds.map((id) => ({ usuario_id: usuarioId, empresa_id: id })));
    if (e3) throw new Error(e3.message);
  }
}

/// Elimina el usuario del todo (perfil + auth) vía backend. Si tiene
/// historial, el servidor responde 409 recomendando desactivarlo.
export async function eliminarUsuario(id: string): Promise<void> {
  const { data: sess } = await supabase.auth.getSession();
  const token = sess.session?.access_token;
  if (!token) throw new Error("Sesión no válida");
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/usuarios/${id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || "Error eliminando usuario");
}

/// Cambia la contraseña/PIN de un usuario (vía backend, service-role).
/**
 * Último acceso de cada usuario visible ({id: fecha ISO | null}).
 * Vive en auth.users, así que solo el backend (service role) puede leerlo.
 */
export async function ultimosAccesos(): Promise<Record<string, string | null>> {
  const { data: sess } = await supabase.auth.getSession();
  const token = sess.session?.access_token;
  if (!token) throw new Error("Sesión no válida");
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/usuarios/ultimos-accesos`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || (j as any)?.error) throw new Error((j as any)?.error || "Error consultando accesos");
  return ((j as any).accesos ?? {}) as Record<string, string | null>;
}

/**
 * Dónde está la tablet de cada operario.
 *
 * Va directo por Supabase y no por el backend, al revés que `ultimosAccesos`:
 * aquello tiene que leer el esquema `auth`, que solo alcanza la clave de
 * servicio, y esto es una tabla normal con su RLS. La política deja ver las
 * posiciones de quien ya puedes ver como usuario, así que no hace falta
 * filtrar aquí: lo que no te toque, no llega.
 *
 * Best-effort: si falla, la columna sale vacía. Saber dónde está una tablet no
 * puede impedir gestionar usuarios.
 */
export async function ultimasPosicionesTablet(): Promise<PosicionOperario[]> {
  const { data, error } = await supabase
    .from("tc_posicion_tablet")
    .select("usuario_id, lat, lng, precision_m, velocidad_kmh, visto_at");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as PosicionOperario[];
}

/**
 * Enlace de acceso de un solo uso para que un usuario entre al panel.
 * El backend lo genera con service-role; aquí solo se pide y se devuelve.
 * Es una credencial: no guardarlo ni registrarlo en ningún sitio.
 */
export async function generarEnlaceAcceso(id: string): Promise<{ enlace: string; email: string }> {
  const { data: sess } = await supabase.auth.getSession();
  const token = sess.session?.access_token;
  if (!token) throw new Error("Sesión no válida");
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/usuarios/${id}/enlace-acceso`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    // El origen lo pone el navegador: así el enlace lleva de vuelta al mismo
    // panel desde el que se generó (producción o preview), sin cablearlo.
    body: JSON.stringify({ origen: window.location.origin }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || (j as any)?.error) throw new Error((j as any)?.error || "Error generando el enlace");
  return { enlace: String((j as any).enlace), email: String((j as any).email ?? "") };
}

/**
 * Cambia el correo y/o la empresa de un usuario. Va por el servidor porque el
 * correo de acceso vive en Auth, donde el panel no llega.
 */
export async function cambiarDatosUsuario(id: string, datos: { email?: string; empresa_id?: string }): Promise<void> {
  const { data: sess } = await supabase.auth.getSession();
  const token = sess.session?.access_token;
  if (!token) throw new Error("Sesión no válida");
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/usuarios/${id}/datos`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(datos),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || (j as any)?.error) throw new Error((j as any)?.error || "Error guardando el correo o la empresa");
}

export async function cambiarPasswordUsuario(id: string, password: string): Promise<void> {
  const { data: sess } = await supabase.auth.getSession();
  const token = sess.session?.access_token;
  if (!token) throw new Error("Sesión no válida");
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/usuarios/${id}/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ password }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || (j as any)?.error) throw new Error((j as any)?.error || "Error cambiando la contraseña");
}

// ── Neumáticos ───────────────────────────────────────────────
const NEU_SELECT = "*, empresa:tc_empresas(*)";

export async function listarNeumaticos(filtros?: { empresaId?: string; incluirHistoricas?: boolean }): Promise<Neumatico[]> {
  let q = supabase.from("tc_neumaticos").select(NEU_SELECT).order("codigo_interno");
  if (filtros?.empresaId) q = q.eq("empresa_id", filtros.empresaId);
  // Las fichas de la reconstrucción histórica no son existencias: dan
  // identidad a un montaje de hace años. Fuera del listado salvo que se
  // pidan a posta (ver shared/historicoAlbaran.ts para el criterio).
  if (!filtros?.incluirHistoricas) q = q.is("importacion_lote_id", null);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Neumatico[];
}

export async function obtenerNeumatico(id: string): Promise<Neumatico | null> {
  const { data, error } = await supabase.from("tc_neumaticos").select(NEU_SELECT).eq("id", id).maybeSingle();
  if (error) return null;
  return (data as unknown as Neumatico) ?? null;
}

// Búsqueda de neumáticos por nº de serie, código interno o RFID (para informes).
export async function buscarNeumaticos(texto: string, empresaId?: string | null): Promise<Neumatico[]> {
  const t = texto.trim();
  if (t.length < 2) return [];
  let q = supabase.from("tc_neumaticos").select(NEU_SELECT)
    .or(`numero_serie.ilike.%${t}%,codigo_interno.ilike.%${t}%,numero_interno.ilike.%${t}%,rfid_epc.ilike.%${t}%`)
    .order("codigo_interno").limit(20);
  if (empresaId) q = q.eq("empresa_id", empresaId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Neumatico[];
}

// Búsqueda de vehículos por matrícula o nº de unidad (para informes).
export async function buscarVehiculos(texto: string, empresaId?: string | null): Promise<Vehiculo[]> {
  const t = texto.trim();
  if (t.length < 2) return [];
  let q = supabase.from("tc_vehiculos").select(VEHICULO_SELECT)
    .or(`matricula.ilike.%${t}%,numero_unidad.ilike.%${t}%`)
    .order("matricula").limit(20);
  if (empresaId) q = q.eq("empresa_id", empresaId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Vehiculo[];
}

export async function crearNeumatico(input: NeumaticoInput): Promise<void> {
  const { error } = await supabase.from("tc_neumaticos").insert(pick(input, COLS_NEUMATICO));
  if (error) throw new Error(error.message);
}

export async function actualizarNeumatico(id: string, patch: Partial<NeumaticoInput>): Promise<void> {
  const { error } = await supabase.from("tc_neumaticos")
    .update({ ...pick(patch, COLS_NEUMATICO), updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(error.message);
}

// Neumáticos disponibles para montar (en almacén/reservado, activos, de una empresa)
export async function listarNeumaticosDisponibles(empresaId: string): Promise<Neumatico[]> {
  const { data, error } = await supabase.from("tc_neumaticos").select("*")
    .eq("empresa_id", empresaId).eq("activo", true).in("estado", ["almacen", "reservado"]).order("codigo_interno");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Neumatico[];
}

// ── Montajes ─────────────────────────────────────────────────
export async function listarMontajesVehiculo(vehiculoId: string): Promise<MontajeActual[]> {
  const { data, error } = await supabase.from("tc_montajes_actuales")
    .select("*, neumatico:tc_neumaticos(*, producto_almacen:productos_neumaticos(referencia:tc_referencias_neumatico(presion_maxima_bar, profundidad_dibujo_mm))), posicion:tc_posiciones_vehiculo(*)")
    .eq("vehiculo_id", vehiculoId);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as MontajeActual[];
}

// Última medición de profundidad/presión registrada en una revisión completada
// para cada neumático de este vehículo (para mostrarla en el plano en vez del
// dato de alta, que solo vale como referencia inicial).
export async function listarUltimasMedicionesVehiculo(vehiculoId: string): Promise<Record<string, Medicion>> {
  const { data: revs, error: e1 } = await supabase.from("revisiones_vehiculo")
    // created_at viaja porque hace falta saber si la medición es anterior a la
    // profundidad del propio neumático (ver utils/profundidad.ts).
    .select("id, created_at, fecha_revision, tecnico_id, km_vehiculo").eq("vehiculo_id", vehiculoId).neq("estado_revision", "anulada")
    .order("fecha_revision", { ascending: false }).order("created_at", { ascending: false });
  if (e1) throw new Error(e1.message);
  const ids = (revs ?? []).map((r) => r.id);
  if (ids.length === 0) return {};

  const { data: dets, error: e2 } = await supabase.from("revisiones_neumaticos_detalle")
    .select("neumatico_id, posicion_id, profundidad_mm, presion_bar, revision_id").in("revision_id", ids);
  if (e2) throw new Error(e2.message);

  // Qué goma hay hoy en cada posición y desde cuándo: las lecturas de la
  // posición posteriores a su montaje son suyas, estén a nombre de la goma
  // anterior o de ninguna.
  const { data: mons } = await supabase.from("tc_montajes_actuales")
    .select("empresa_id, posicion_id, neumatico_id, fecha_montaje, neumatico:tc_neumaticos(medida)").eq("vehiculo_id", vehiculoId);
  const montajePorPosicion = new Map((mons ?? []).map((m) => [
    m.posicion_id as string,
    { neumatico_id: m.neumatico_id as string, fecha_montaje: (m.fecha_montaje ?? null) as string | null },
  ]));

  // El reparto vive en services/ultimaMedicion.ts, con pruebas: la profundidad
  // solo de revisiones que midieron todas sus ruedas, y las lecturas siguiendo
  // a la posición desde el montaje.
  // El mínimo de cada goma montada —el de la empresa y, si no tiene, el de su
  // llanta—: el protocolo solo entra si su última lectura lo toca. Una goma que ya no está montada no sale en la
  // ficha, así que se queda sin mínimo y vale su última lectura.
  const empresaId = ((mons ?? [])[0]?.empresa_id ?? null) as string | null;
  const deEmpresa = empresaId ? await leerMinimosDeEmpresa(empresaId) : SIN_MINIMOS;
  const minimos = new Map((mons ?? []).map((m) => {
    const neu = m.neumatico as unknown as { medida?: string | null } | { medida?: string | null }[] | null;
    const medida = Array.isArray(neu) ? neu[0]?.medida : neu?.medida;
    return [m.neumatico_id as string, minimoDeLaGoma(medida ?? null, deEmpresa)];
  }));
  return mapaUltimasMediciones(revs ?? [], dets ?? [], montajePorPosicion, (id) => minimos.get(id) ?? null);
}

// Presión recomendada del catálogo por marca+modelo+medida, para neumáticos
// que no están enlazados a un producto de almacén (ej. dados de alta como
// stock manual o "fuera de almacén") pero sí corresponden a un modelo del
// catálogo de TyreControl.
export async function listarPresionesCatalogoPorModelo(): Promise<Record<string, number>> {
  const { data, error } = await supabase.from("tc_referencias_neumatico")
    .select("presion_maxima_bar, modelo:tc_cat_modelos_neumatico(nombre, marca:tc_cat_marcas_neumatico(nombre)), tyre_size:tyre_sizes(medida)")
    .eq("activo", true).not("presion_maxima_bar", "is", null);
  if (error) throw new Error(error.message);
  const mapa: Record<string, number> = {};
  for (const r of ((data ?? []) as any[])) {
    const marca = r.modelo?.marca?.nombre; const modelo = r.modelo?.nombre; const medida = r.tyre_size?.medida;
    if (!marca || !modelo || !medida || r.presion_maxima_bar == null) continue;
    const clave = `${marca}|${modelo}|${medida}`.toLowerCase().replace(/\s+/g, "");
    if (mapa[clave] == null) mapa[clave] = r.presion_maxima_bar;
  }
  return mapa;
}

/**
 * Profundidad de dibujo (de fábrica) del catálogo por marca|modelo|medida.
 * Es la que enseña la tablet cuando el neumático aún no tiene ninguna
 * medición propia; el panel hacía lo mismo con la presión pero no con la
 * profundidad, y por eso una rueda recién montada salía con "— mm".
 */
export async function listarProfundidadesCatalogoPorModelo(): Promise<Record<string, number>> {
  const { data, error } = await supabase.from("tc_referencias_neumatico")
    .select("profundidad_dibujo_mm, modelo:tc_cat_modelos_neumatico(nombre, marca:tc_cat_marcas_neumatico(nombre)), tyre_size:tyre_sizes(medida)")
    .eq("activo", true).not("profundidad_dibujo_mm", "is", null);
  if (error) throw new Error(error.message);
  const mapa: Record<string, number> = {};
  for (const r of ((data ?? []) as any[])) {
    const marca = r.modelo?.marca?.nombre; const modelo = r.modelo?.nombre; const medida = r.tyre_size?.medida;
    if (!marca || !modelo || !medida || r.profundidad_dibujo_mm == null) continue;
    const clave = `${marca}|${modelo}|${medida}`.toLowerCase().replace(/\s+/g, "");
    if (mapa[clave] == null) mapa[clave] = r.profundidad_dibujo_mm;
  }
  return mapa;
}

export async function montarNeumatico(params: {
  vehiculoId: string; neumaticoId: string; posicionId: string; km?: number | null; fecha?: string | null; observaciones?: string | null;
  forzarMedida?: boolean;
}): Promise<void> {
  const { error } = await supabase.rpc("tc_montar_neumatico", {
    p_vehiculo: params.vehiculoId, p_neumatico: params.neumaticoId, p_posicion: params.posicionId,
    p_km: params.km ?? null, p_fecha: params.fecha ?? null, p_obs: params.observaciones ?? null,
    p_forzar_medida: params.forzarMedida ?? false,
  });
  if (error) throw new Error(error.message);
}

// Detecta el error especial "MEDIDA_INCOMPATIBLE: ..." que lanzan las RPC
// de montaje cuando la medida no está homologada para el tipo de vehículo.
export function esErrorMedidaIncompatible(mensaje: string): boolean {
  return mensaje.includes("MEDIDA_INCOMPATIBLE");
}

export async function desmontarNeumatico(params: {
  montajeId: string; km?: number | null; motivo: MotivoDesmontaje; destino: DestinoDesmontaje; observaciones?: string | null;
}): Promise<void> {
  const { error } = await supabase.rpc("tc_desmontar_neumatico", {
    p_montaje: params.montajeId, p_km: params.km ?? null, p_motivo: params.motivo,
    p_nuevo_estado: params.destino, p_obs: params.observaciones ?? null,
  });
  if (error) throw new Error(error.message);
}

// Aplica un PLAN DE TRABAJO completo (movimientos + reesculturados + giros +
// reparaciones en sitio) en una sola transacción — la misma RPC que usa la APK.
export async function aplicarPlanTrabajo(params: {
  vehiculoId: string;
  acciones: Array<{ tipo: string; montaje: string; posicion?: string; valor?: number }>;
  km?: number | null; observaciones?: string | null;
}): Promise<string> {
  const { data, error } = await supabase.rpc("tc_aplicar_plan_trabajo", {
    p_vehiculo: params.vehiculoId, p_acciones: params.acciones,
    p_km: params.km ?? null, p_obs: params.observaciones ?? null,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

// Marcas de recauchutado (p. ej. INSA): el distintivo RECAUCH. se hereda de la
// marca, no del neumático.
export async function listarMarcasRecauchutadas(): Promise<Set<string>> {
  const { data } = await supabase.from("tc_cat_marcas_neumatico")
    .select("nombre").eq("es_recauchutado", true).eq("activo", true);
  return new Set(((data ?? []) as any[]).map((m) => String(m.nombre ?? "").trim().toUpperCase()).filter(Boolean));
}

export async function rotarNeumatico(params: { montajeOrigenId: string; posicionDestinoId: string }): Promise<void> {
  const { error } = await supabase.rpc("tc_rotar_neumatico", {
    p_montaje_origen: params.montajeOrigenId, p_posicion_destino: params.posicionDestinoId,
  });
  if (error) throw new Error(error.message);
}

// ── Operaciones Fase 3: cambio de posición, intercambio, correcciones ─
export async function cambiarPosicion(params: { montajeId: string; posicionDestinoId: string; km?: number | null; observaciones?: string | null }): Promise<string> {
  const { data, error } = await supabase.rpc("tc_cambiar_posicion", {
    p_montaje: params.montajeId, p_posicion_destino: params.posicionDestinoId, p_km: params.km ?? null, p_obs: params.observaciones ?? null,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

export async function intercambiarPosiciones(params: { montajeAId: string; montajeBId: string; km?: number | null; observaciones?: string | null }): Promise<string> {
  const { data, error } = await supabase.rpc("tc_intercambiar_posiciones", {
    p_montaje_a: params.montajeAId, p_montaje_b: params.montajeBId, p_km: params.km ?? null, p_obs: params.observaciones ?? null,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

export async function corregirPosicion(params: { montajeId: string; posicionCorrectaId: string; observaciones?: string | null }): Promise<string> {
  const { data, error } = await supabase.rpc("tc_corregir_posicion", {
    p_montaje: params.montajeId, p_posicion_correcta: params.posicionCorrectaId, p_obs: params.observaciones ?? null,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

export async function corregirMontado(params: {
  montajeId: string; neumaticoCorrectoId: string; observaciones?: string | null;
  revisionId?: string | null; metodo?: string | null;
}): Promise<string> {
  const { data, error } = await supabase.rpc("tc_corregir_montado", {
    p_montaje: params.montajeId, p_neumatico_correcto: params.neumaticoCorrectoId, p_obs: params.observaciones ?? null,
    // De qué revisión salió y cómo se identificó. Sin esto, dentro de seis
    // meses la corrección es un cambio sin explicación.
    p_revision: params.revisionId ?? null, p_metodo: params.metodo ?? null,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

/**
 * Neumáticos que pueden ser "el que de verdad hay puesto" en una posición.
 *
 * NO sirve listarNeumaticosDisponibles: esa solo devuelve almacén y reservado,
 * y la goma que aparece en una revisión de papel suele estar en cualquier otro
 * estado —no localizada, extraviada, usada, pendiente de reparar— justamente
 * porque el registro estaba mal. Se excluyen las montadas (ya ruedan en otro
 * sitio y la base de datos lo rechazaría) y las descartadas.
 *
 * Mismo criterio que buscarNeumaticosParaCorregir en la APK.
 */
export async function buscarNeumaticosParaCorregir(empresaId: string, texto: string): Promise<Neumatico[]> {
  let q = supabase.from("tc_neumaticos").select("*")
    .eq("empresa_id", empresaId).eq("activo", true)
    .not("estado", "in", '("montado","descartado")');
  const t = texto.trim();
  if (t) {
    q = q.or([
      `numero_interno.ilike.%${t}%`, `codigo_interno.ilike.%${t}%`,
      `numero_serie.ilike.%${t}%`, `rfid_epc.ilike.%${t}%`, `dot.ilike.%${t}%`,
    ].join(","));
  }
  const { data, error } = await q.order("codigo_interno").limit(50);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Neumatico[];
}

/**
 * Da de alta la ficha de la goma encontrada Y corrige el montaje, en la misma
 * llamada.
 *
 * Van juntas a propósito y no es un atajo: una ficha que se creara y no
 * llegara a montarse por un fallo de red quedaría huérfana en el inventario,
 * contando como stock que no existe.
 */
export async function corregirMontadoNuevaFicha(params: {
  montajeId: string; marca: string; modelo?: string | null; medida: string;
  dot?: string | null; numeroSerie?: string | null; observaciones?: string | null;
  revisionId?: string | null; metodo?: string | null;
}): Promise<{ neumatico_id: string; operacion_id: string }> {
  const { data, error } = await supabase.rpc("tc_corregir_montado_nueva_ficha", {
    p_montaje: params.montajeId,
    p_marca: params.marca, p_modelo: params.modelo ?? null, p_medida: params.medida,
    p_dot: params.dot ?? null, p_numero_serie: params.numeroSerie ?? null,
    p_obs: params.observaciones ?? null,
    p_revision: params.revisionId ?? null, p_metodo: params.metodo ?? null,
  });
  if (error) throw new Error(error.message);
  return data as { neumatico_id: string; operacion_id: string };
}

/**
 * «No coincide» con una goma que no tiene ficha: se da de alta eligiéndola del
 * catálogo. Usa tc_corregir_montado_nueva_ficha (la misma que la APK: nace ya
 * montada y la que estaba registrada pasa a no localizada) y después le pone
 * el índice de carga y el código de velocidad de la referencia, que esa
 * función no recibe.
 */
export async function corregirConReferencia(params: {
  montajeId: string; referencia: ReferenciaNeumatico;
  dot?: string | null; numeroSerie?: string | null; observaciones?: string | null;
}): Promise<{ neumatico_id: string; operacion_id: string }> {
  const r = params.referencia;
  const marca = r.modelo?.marca?.nombre ?? "";
  const medida = r.tyre_size?.medida ?? "";
  if (!marca || !medida) throw new Error("La referencia no tiene marca o medida: complétala en el catálogo");
  const hecho = await corregirMontadoNuevaFicha({
    montajeId: params.montajeId, marca, modelo: r.modelo?.nombre ?? null, medida,
    dot: params.dot, numeroSerie: params.numeroSerie, observaciones: params.observaciones,
    metodo: "catalogo",
  });
  const ts = r.tyre_size;
  const ic = ts?.indice_carga_simple
    ? `${ts.indice_carga_simple}${ts.indice_carga_doble ? `/${ts.indice_carga_doble}` : ""}` : null;
  if (ic || ts?.codigo_velocidad) {
    // Si esto falla, la corrección ya está hecha y es lo importante: se avisa.
    const { error } = await supabase.from("tc_neumaticos")
      .update({ indice_carga: ic, indice_velocidad: ts?.codigo_velocidad ?? null })
      .eq("id", hecho.neumatico_id);
    if (error) throw new Error(`Corregido, pero no se ha podido apuntar el IC/CV: ${error.message}`);
  }
  return hecho;
}

/**
 * Apunta el neumático que YA ESTABA montado en una posición, con su medición.
 *
 * No es una venta, ni un trabajo facturable, ni una salida de almacén: es
 * reconocer lo que ya está ahí. La base no descuenta stock y marca el origen
 * como `carga_inicial`.
 *
 * Si la posición ya tiene goma, la llamada CORRIGE la medición y no monta
 * nada: cambiar qué neumático hay tiene su propio camino.
 */
export async function inventarioInicialPosicion(params: {
  vehiculoId: string; posicionId: string;
  /** null cuando la posición ya tiene goma: entonces esto solo mide. */
  referenciaId: string | null;
  datos: Record<string, string>;
}): Promise<{ revision_id: string; neumatico_id: string; numero_interno: string | null; hechas: number; total: number }> {
  const { data, error } = await supabase.rpc("tc_inventario_inicial_posicion", {
    p_vehiculo: params.vehiculoId, p_posicion: params.posicionId,
    p_referencia: params.referenciaId ?? null, p_datos: params.datos,
  });
  if (error) throw new Error(error.message);
  return data as { revision_id: string; neumatico_id: string; numero_interno: string | null; hechas: number; total: number };
}

/**
 * Cierra el inventario inicial y deja el vehículo operativo.
 *
 * La base exige goma y profundidad en TODAS las posiciones y dice cuáles
 * faltan. Los km solo suben, nunca bajan.
 */
/** Lo que contesta la telemática cuando se le pregunta el cuentakilómetros. */
export interface LecturaKmActual {
  estado: string;
  km: number | null;
  capturadoAt: string | null;
  antiguedadMin: number | null;
  proveedor: string | null;
  texto: string;
  aviso: string | null;
}

/**
 * El cuentakilómetros de un vehículo, ahora.
 *
 * El mismo endpoint que usa la APK desde hace tiempo
 * (`server/tyrecontrol/kilometrajeActual/router.ts`): pasa por el servidor
 * porque la credencial del proveedor no puede salir del gestor de secretos del
 * Hub. No escribe nada; solo pregunta.
 *
 * Nunca lanza por culpa de la telemática: el endpoint contesta `estado:
 * "error"` con su texto, y quien llama decide. Quedarse sin cerrar el
 * inventario porque el proveedor no conteste sería absurdo cuando el número se
 * puede teclear.
 */
export async function kilometrajeActualVehiculo(vehiculoId: string): Promise<LecturaKmActual> {
  const { data: sess } = await supabase.auth.getSession();
  const token = sess.session?.access_token;
  if (!token) throw new Error("Sesión no válida");
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/kilometraje-actual/vehiculo/${vehiculoId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || "No se ha podido consultar la telemática");
  return j as LecturaKmActual;
}

/** Una lectura de km con su fecha y de dónde sale. */
export interface LecturaKmFicha {
  km: number;
  fecha: string;
  fuente: "revision" | "operacion" | "telematica_mes" | "vehiculo";
  detalle: string;
}

/** El odómetro de hoy desde la última lectura real + km de viajes. */
export interface KmReconstruido {
  km: number;
  fecha: string;
  ancla: LecturaKmFicha;
  /** Km de viajes desde la lectura real (negativo si es anterior). */
  rodados: number;
}

/** Odómetro de un mes: el de Movertis si cuadra; si no, el reconstruido (y el de Movertis para tacharlo). */
export interface OdometroMes {
  year: number;
  month: number;
  inicio: number | null;
  cierre: number | null;
  fuenteInicio: "movertis" | "reconstruido" | null;
  fuenteCierre: "movertis" | "reconstruido" | null;
  movertisInicio: number | null;
  movertisCierre: number | null;
}

export interface KmFicha {
  /** El mayor km conocido, con su fecha. `null` si no hay ninguna lectura. */
  ultimo: LecturaKmFicha | null;
  reconstruido?: KmReconstruido | null;
  odometrosMes?: OdometroMes[];
  /** La lectura de ahora de la telemática (solo con `vivo`). */
  /** `estado: "no_fiable"`: la telemática dio un odómetro parado (`kmTelematica`) y no se usa. */
  lectura: (LecturaKmActual & { consultadoAt?: string; kmTelematica?: number | null }) | null;
  /** Se ha guardado como km del vehículo. */
  guardado: boolean;
}

/** Los km de la cabecera de la ficha. Con `vivo`, pregunta también a la telemática. */
export async function kmFichaVehiculo(vehiculoId: string, vivo: boolean): Promise<KmFicha> {
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/kilometraje-actual/ficha/${vehiculoId}?vivo=${vivo ? 1 : 0}`, {
    headers: await authHeaders(),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || "No se han podido leer los kilómetros");
  return j as KmFicha;
}

export type KmEnFechaRespuesta = (
  | { tipo: "lectura" | "telematica" | "estimado"; km: number; fecha: string; detalle: string }
  | { tipo: "reconstruido"; km: number; fecha: string; detalle: string; ancla: LecturaKmFicha; rodados: number }
  | { tipo: "interpolado"; km: number; fecha: string; anterior: LecturaKmFicha; siguiente: LecturaKmFicha }
  | { tipo: "sin_datos"; fecha: string; motivo: string }
) & {
  /** Lecturas de ese día que no cuadran con las demás y no se han usado. */
  avisos?: string[];
  /** Por qué la telemática no ha dado el odómetro exacto, si no lo ha dado. */
  telematica?: string;
};

export interface KmActualVehiculo {
  vehiculoId: string;
  matricula: string;
  km: number | null;
  procedencia: "movertis" | "reconstruido" | "ultimo" | "sin_ancla";
  detalle: string;
  odometroMovertis: number | null;
  movertisCuadra: boolean | null;
  kmViajes: number | null;
}

/** El km actual de cada vehículo con telemática de una empresa, con su procedencia. */
export async function kmActualFlota(empresaId: string): Promise<KmActualVehiculo[]> {
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/kilometraje-actual/flota?empresa=${encodeURIComponent(empresaId)}`, {
    headers: await authHeaders(),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || "No se han podido calcular los km de la flota");
  return ((j as any).vehiculos ?? []) as KmActualVehiculo[];
}

/** Los km que tenía el vehículo en una fecha (`YYYY-MM-DD`), con su procedencia. */
export async function kmEnFechaVehiculo(vehiculoId: string, fecha: string): Promise<KmEnFechaRespuesta> {
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/kilometraje-actual/en-fecha/${vehiculoId}?fecha=${encodeURIComponent(fecha)}`, {
    headers: await authHeaders(),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || "No se han podido calcular los kilómetros");
  return j as KmEnFechaRespuesta;
}

export async function inventarioInicialFinalizar(params: {
  vehiculoId: string; km?: number | null; origenKm?: string;
}): Promise<{ revision_id: string; ya_estaba: boolean; posiciones?: number }> {
  const { data, error } = await supabase.rpc("tc_inventario_inicial_finalizar", {
    p_vehiculo: params.vehiculoId, p_km: params.km ?? null, p_origen_km: params.origenKm ?? "manual",
  });
  if (error) throw new Error(error.message);
  return data as { revision_id: string; ya_estaba: boolean; posiciones?: number };
}

export async function historialNeumatico(neumaticoId: string): Promise<HistorialMontaje[]> {
  const { data, error } = await supabase.from("tc_historial_montajes").select("*")
    .eq("neumatico_id", neumaticoId).order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as HistorialMontaje[];
}

// Mediciones (profundidad/presión) registradas para un neumático en las
// revisiones de vehículo, con la fecha de cada revisión, para la línea
// temporal del neumático.
export interface MedicionNeumatico {
  /** La revisión: su km vale para todos los neumáticos medidos en ella. */
  revision_id?: string | null;
  fecha_revision: string;
  created_at?: string | null;
  profundidad_mm: number | null;
  presion_bar: number | null;
  estado_visual: string | null;
  km_vehiculo: number | null;
  posicion?: string | null;
  estado_revision?: string | null;
}

export async function medicionesNeumatico(neumaticoId: string): Promise<MedicionNeumatico[]> {
  const { data, error } = await supabase.from("revisiones_neumaticos_detalle")
    .select("profundidad_mm, presion_bar, estado_visual, posicion:tc_posiciones_vehiculo(codigo_posicion), revision:revisiones_vehiculo(id, fecha_revision, created_at, km_vehiculo, estado_revision)")
    .eq("neumatico_id", neumaticoId);
  if (error) throw new Error(error.message);
  return (data ?? [])
    .map((d: any): MedicionNeumatico => ({
      revision_id: d.revision?.id ?? null,
      fecha_revision: d.revision?.fecha_revision ?? "",
      created_at: d.revision?.created_at ?? null,
      profundidad_mm: d.profundidad_mm ?? null,
      presion_bar: d.presion_bar ?? null,
      estado_visual: d.estado_visual ?? null,
      km_vehiculo: d.revision?.km_vehiculo ?? null,
      posicion: d.posicion?.codigo_posicion ?? null,
      estado_revision: d.revision?.estado_revision ?? null,
    }))
    .filter((m) => m.estado_revision !== "anulada" && (m.profundidad_mm != null || m.presion_bar != null));
}

export async function montajeActualDeNeumatico(neumaticoId: string): Promise<MontajeActual | null> {
  const { data, error } = await supabase.from("tc_montajes_actuales")
    .select("*, posicion:tc_posiciones_vehiculo(*)").eq("neumatico_id", neumaticoId).maybeSingle();
  if (error) return null;
  return (data as unknown as MontajeActual) ?? null;
}

// ── Fase 8: Fichas genéricas de almacén ────────────────────────
export async function listarFichasGenericas(q?: string): Promise<FichaGenerica[]> {
  let query = supabase.from("tc_fichas_genericas_neumaticos").select("*").eq("activo", true).order("marca");
  if (q) query = query.or(`marca.ilike.%${q}%,medida.ilike.%${q}%,modelo.ilike.%${q}%`);
  const { data, error } = await query.limit(100);
  if (error) throw new Error(error.message);
  return (data ?? []) as FichaGenerica[];
}

export async function crearFichaGenerica(input: Omit<FichaGenerica, "id">): Promise<void> {
  const { error } = await supabase.from("tc_fichas_genericas_neumaticos").insert(input);
  if (error) throw new Error(error.message);
}

// ── Fase 8/12: Montaje desde almacén (genérico/individual) y fuera de almacén ─
// Lee directamente el catálogo real del almacén (productos_neumaticos, via
// tc_productos_almacen) — sin tabla intermedia de "ficha genérica".
export async function montarDesdeAlmacen(params: {
  vehiculoId: string; posicionId: string; productoAlmacenId: string; controlIndividual: boolean;
  datos?: Record<string, string>; km?: number | null; fecha?: string | null; observaciones?: string | null;
  forzarMedida?: boolean; condicion?: "nuevo" | "usado";
}): Promise<string> {
  const { data, error } = await supabase.rpc("tc_montar_desde_almacen", {
    p_vehiculo: params.vehiculoId, p_posicion: params.posicionId, p_producto_almacen: params.productoAlmacenId,
    p_control_individual: params.controlIndividual, p_datos: params.datos ?? {},
    p_km: params.km ?? null, p_fecha: params.fecha ?? null, p_obs: params.observaciones ?? null,
    p_forzar_medida: params.forzarMedida ?? false, p_condicion: params.condicion ?? "nuevo",
  });
  if (error) throw new Error(error.message);
  return data as string;
}

// Profundidad de dibujo (mm) de la ficha del catálogo, por producto de almacén.
// null = ese modelo no tiene la profundidad informada en el catálogo.
export async function profundidadDibujoPorProducto(): Promise<Record<string, number | null>> {
  const { data, error } = await supabase.from("productos_neumaticos")
    .select("id, referencia:tc_referencias_neumatico(profundidad_dibujo_mm)");
  if (error) throw new Error(error.message);
  const mapa: Record<string, number | null> = {};
  for (const r of (data ?? []) as any[]) mapa[r.id] = r.referencia?.profundidad_dibujo_mm ?? null;
  return mapa;
}

// Stock del cliente de almacén enlazado, por producto (nuevo vs usado).
export interface StockAlmacenLinea { producto_id: string; marca: string; modelo: string | null; medida: string; nuevo: number; usado: number; }
export async function stockAlmacenEmpresa(empresaId: string): Promise<StockAlmacenLinea[]> {
  const { data, error } = await supabase.rpc("tc_stock_almacen_empresa", { p_empresa: empresaId });
  if (error) throw new Error(error.message);
  return (data ?? []) as StockAlmacenLinea[];
}

// Montar desde el catálogo (sin stock de almacén). Si viene montajeActualId
// es una sustitución (desmonta el actual, lo devuelve como usado si procede).
export async function montarDesdeCatalogo(params: {
  vehiculoId: string; posicionId: string; referenciaId: string; controlIndividual: boolean;
  datos?: Record<string, string>; km?: number | null; fecha?: string | null; observaciones?: string | null;
  forzarMedida?: boolean; condicion?: "nuevo" | "usado";
  montajeActualId?: string | null; motivoDesmontaje?: string; destinoRetirado?: string;
}): Promise<string> {
  const { data, error } = await supabase.rpc("tc_montar_desde_catalogo", {
    p_vehiculo: params.vehiculoId, p_posicion: params.posicionId, p_referencia: params.referenciaId,
    p_control_individual: params.controlIndividual, p_datos: params.datos ?? {},
    p_km: params.km ?? null, p_fecha: params.fecha ?? null, p_obs: params.observaciones ?? null,
    p_forzar_medida: params.forzarMedida ?? false, p_condicion: params.condicion ?? "nuevo",
    p_montaje_actual: params.montajeActualId ?? null,
    p_motivo_desmontaje: params.motivoDesmontaje ?? "desgaste", p_destino_retirado: params.destinoRetirado ?? "almacen",
  });
  if (error) throw new Error(error.message);
  return data as string;
}

export async function montarFueraAlmacen(params: {
  vehiculoId: string; posicionId: string; controlIndividual: boolean; datos?: Record<string, string>;
  motivo: string; km?: number | null; fecha?: string | null; observaciones?: string | null;
}): Promise<string> {
  const { data, error } = await supabase.rpc("tc_montar_fuera_almacen", {
    p_vehiculo: params.vehiculoId, p_posicion: params.posicionId, p_control_individual: params.controlIndividual,
    p_datos: params.datos ?? {}, p_motivo: params.motivo, p_km: params.km ?? null,
    p_fecha: params.fecha ?? null, p_obs: params.observaciones ?? null,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

export async function sustituirNeumatico(params: {
  montajeActualId: string; productoAlmacenId: string; controlIndividual: boolean; datos?: Record<string, string>;
  motivoDesmontaje: MotivoDesmontaje; destinoRetirado: DestinoDesmontaje;
  km?: number | null; fecha?: string | null; observaciones?: string | null;
  forzarMedida?: boolean; condicion?: "nuevo" | "usado";
}): Promise<string> {
  const { data, error } = await supabase.rpc("tc_sustituir_neumatico", {
    p_montaje_actual: params.montajeActualId, p_producto_almacen: params.productoAlmacenId,
    p_control_individual: params.controlIndividual, p_datos: params.datos ?? {},
    p_motivo_desmontaje: params.motivoDesmontaje, p_destino_retirado: params.destinoRetirado,
    p_km: params.km ?? null, p_fecha: params.fecha ?? null, p_obs: params.observaciones ?? null,
    p_forzar_medida: params.forzarMedida ?? false, p_condicion: params.condicion ?? "nuevo",
  });
  if (error) throw new Error(error.message);
  return data as string;
}

// ── Incidencias de neumático (Fase 2/3) ───────────────────────
const INCIDENCIA_SELECT =
  "*, vehiculo:tc_vehiculos(id, matricula, empresa:tc_empresas(nombre), delegacion:tc_delegaciones(nombre)), posicion:tc_posiciones_vehiculo(nombre, codigo_posicion, eje), problemas:tc_incidencia_problemas(id, tipo, estado), revision:revisiones_vehiculo(id, fecha_revision, created_at, estado_revision, tecnico:tc_usuarios(nombre))";

export async function listarIncidencias(filtros?: { empresaId?: string }): Promise<any[]> {
  let q = supabase
    .from("tc_incidencias")
    .select(INCIDENCIA_SELECT)
    .order("detectada_at", { ascending: false });
  // Opcional, como en `listarVehiculos`: quien no lo pasa recibe lo de siempre.
  if (filtros?.empresaId) q = q.eq("empresa_id", filtros.empresaId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function resolverIncidencia(params: {
  incidenciaId: string;
  problemaIds: string[];
  tipo: string;
  medicionFinal?: Record<string, unknown> | null;
  material?: string | null;
  resultado?: string | null;
  observaciones?: string | null;
  fotoUrl?: string | null;
  tiempoSeg?: number | null;
}): Promise<string> {
  const { data, error } = await supabase.rpc("tc_resolver_incidencia_parcial", {
    p_incidencia_id: params.incidenciaId,
    p_problema_ids: params.problemaIds,
    p_tipo: params.tipo,
    p_medicion_final: params.medicionFinal ?? null,
    p_material: params.material ?? null,
    p_resultado: params.resultado ?? null,
    p_observaciones: params.observaciones ?? null,
    p_foto_url: params.fotoUrl ?? null,
    p_tiempo_seg: params.tiempoSeg ?? null,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

export async function repararNeumatico(neumaticoId: string, motivo: string, observaciones?: string | null): Promise<void> {
  const { error } = await supabase.rpc("tc_reparar_neumatico", { p_neumatico: neumaticoId, p_motivo: motivo, p_obs: observaciones ?? null });
  if (error) throw new Error(error.message);
}

export async function descartarNeumaticoStd(neumaticoId: string, motivo: string, observaciones?: string | null): Promise<void> {
  const { error } = await supabase.rpc("tc_descartar_neumatico", { p_neumatico: neumaticoId, p_motivo: motivo, p_obs: observaciones ?? null });
  if (error) throw new Error(error.message);
}

// ── Operaciones Fase 4: reparación con tipo/resultado, proveedor, coste ─
export async function registrarReparacion(params: {
  neumaticoId: string; tipoReparacion: string; resultado: string;
  proveedor?: string | null; coste?: number | null; km?: number | null; observaciones?: string | null;
}): Promise<string> {
  const { data, error } = await supabase.rpc("tc_registrar_reparacion", {
    p_neumatico: params.neumaticoId, p_tipo_reparacion: params.tipoReparacion, p_resultado: params.resultado,
    p_proveedor: params.proveedor ?? null, p_coste: params.coste ?? null, p_km: params.km ?? null, p_obs: params.observaciones ?? null,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

const BUCKET_OPERACIONES = "tc-operaciones";
export async function subirAdjuntoOperacion(operacionId: string, file: File, descripcion?: string | null): Promise<OperacionAdjunto> {
  const extension = file.name.split(".").pop() || "jpg";
  const ruta = `${operacionId}/${Date.now()}.${extension}`;
  const { error: upErr } = await supabase.storage.from(BUCKET_OPERACIONES).upload(ruta, file, { upsert: true });
  if (upErr) throw new Error(upErr.message);
  const url = supabase.storage.from(BUCKET_OPERACIONES).getPublicUrl(ruta).data.publicUrl;
  const { data, error } = await supabase.from("tc_operacion_adjuntos")
    .insert({ operacion_id: operacionId, file_url: url, storage_path: ruta, file_type: file.type, descripcion: descripcion ?? null })
    .select("*").single();
  if (error) throw new Error(error.message);
  return data as unknown as OperacionAdjunto;
}

export async function listarAdjuntosOperacion(operacionId: string): Promise<OperacionAdjunto[]> {
  const { data, error } = await supabase.from("tc_operacion_adjuntos").select("*").eq("operacion_id", operacionId).order("created_at");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as OperacionAdjunto[];
}

// ── Operaciones Fase 5: pendientes / planificación + reservas ──
export async function planificarOperacion(params: {
  empresaId: string; tipoOperacion: string; vehiculoId?: string | null; neumaticoId?: string | null;
  posicionDestinoId?: string | null; fechaPrevista?: string | null; prioridad?: string;
  motivo?: string | null; tecnicoId?: string | null; observaciones?: string | null; reservar?: boolean;
}): Promise<string> {
  const { data, error } = await supabase.rpc("tc_planificar_operacion", {
    p_empresa: params.empresaId, p_tipo_operacion: params.tipoOperacion,
    p_vehiculo: params.vehiculoId ?? null, p_neumatico: params.neumaticoId ?? null,
    p_posicion_destino: params.posicionDestinoId ?? null, p_fecha_prevista: params.fechaPrevista ?? null,
    p_prioridad: params.prioridad ?? "normal", p_motivo: params.motivo ?? null,
    p_tecnico: params.tecnicoId ?? null, p_obs: params.observaciones ?? null, p_reservar: params.reservar ?? false,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

export async function cambiarEstadoOperacion(params: { operacionId: string; nuevoEstado: string; tecnicoId?: string | null; motivo?: string | null }): Promise<void> {
  const { error } = await supabase.rpc("tc_cambiar_estado_operacion", {
    p_operacion: params.operacionId, p_nuevo_estado: params.nuevoEstado, p_tecnico: params.tecnicoId ?? null, p_motivo: params.motivo ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function reservarNeumatico(params: { neumaticoId: string; operacionId?: string | null; vehiculoId?: string | null; posicionId?: string | null; fechaPrevista?: string | null }): Promise<string> {
  const { data, error } = await supabase.rpc("tc_reservar_neumatico", {
    p_neumatico: params.neumaticoId, p_operacion: params.operacionId ?? null, p_vehiculo: params.vehiculoId ?? null,
    p_posicion: params.posicionId ?? null, p_fecha_prevista: params.fechaPrevista ?? null,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

export async function liberarReserva(reservaId: string, motivo?: string | null): Promise<void> {
  const { error } = await supabase.rpc("tc_liberar_reserva", { p_reserva: reservaId, p_motivo: motivo ?? null });
  if (error) throw new Error(error.message);
}

// ── Operaciones Fase 6: anulación, auditoría, detalle ─────────
/**
 * Corrige DATOS de una operación ya hecha: razón, observaciones, número de
 * serie y DOT.
 *
 * NO mueve neumáticos ni toca el stock, y no deja cambiar el destino: el
 * destino vive en la operación y el estado en la ficha de la goma, los pone la
 * misma RPC a la vez, y cambiar solo uno los dejaría contando cosas distintas.
 *
 * Puede el técnico que la hizo, además del administrador. El motivo es
 * obligatorio y queda en tc_operacion_auditoria.
 */
export async function corregirOperacion(params: {
  operacionId: string;
  motivoCorreccion: string;
  motivo?: string | null;
  observaciones?: string | null;
  numeroSerie?: string | null;
  dot?: string | null;
}): Promise<{ cambiado: boolean }> {
  const cambios: Record<string, unknown> = {};
  if (params.motivo !== undefined) cambios.motivo = params.motivo;
  if (params.observaciones !== undefined) cambios.observaciones = params.observaciones;
  if (params.numeroSerie !== undefined) cambios.numero_serie = params.numeroSerie;
  if (params.dot !== undefined) cambios.dot = params.dot;
  const { data, error } = await supabase.rpc("tc_corregir_operacion", {
    p_operacion: params.operacionId,
    p_cambios: cambios,
    p_motivo: params.motivoCorreccion,
  });
  if (error) throw new Error(error.message);
  return (data ?? { cambiado: false }) as { cambiado: boolean };
}

export async function anularOperacion(operacionId: string, motivo: string): Promise<void> {
  const { error } = await supabase.rpc("tc_anular_operacion", { p_operacion: operacionId, p_motivo: motivo });
  if (error) throw new Error(error.message);
}

export interface EstadoHistorialEntry { id: string; estado_anterior: string | null; estado_nuevo: string; motivo: string | null; created_at: string; }
export async function listarHistorialEstados(operacionId: string): Promise<EstadoHistorialEntry[]> {
  const { data, error } = await supabase.from("tc_operacion_estado_historial").select("*").eq("operacion_id", operacionId).order("created_at");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as EstadoHistorialEntry[];
}

export interface AuditoriaEntry { id: string; accion: string; motivo: string | null; datos_anteriores?: any; datos_nuevos?: any; created_at: string; }
export async function listarAuditoriaOperacion(operacionId: string): Promise<AuditoriaEntry[]> {
  const { data, error } = await supabase.from("tc_operacion_auditoria").select("*").eq("operacion_id", operacionId).order("created_at");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as AuditoriaEntry[];
}

export async function listarMovimientosOperacion(operacionId: string): Promise<OperacionMovimiento[]> {
  const { data, error } = await supabase.from("tc_operacion_movimientos")
    .select("*, neumatico:tc_neumaticos(numero_interno, codigo_interno, marca, medida)")
    .eq("operacion_id", operacionId).order("orden");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as OperacionMovimiento[];
}

const RESERVA_SELECT = "*, neumatico:tc_neumaticos(id, numero_interno, codigo_interno, marca, modelo, medida, estado), vehiculo:tc_vehiculos(matricula), empresa:tc_empresas(nombre)";
export async function listarReservas(filtros?: { empresaId?: string; status?: string }): Promise<ReservaNeumatico[]> {
  let q = supabase.from("tc_reservas_neumatico").select(RESERVA_SELECT).order("reservado_at", { ascending: false }).limit(500);
  if (filtros?.empresaId) q = q.eq("empresa_id", filtros.empresaId);
  q = q.eq("status", filtros?.status ?? "activa");
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as ReservaNeumatico[];
}

// ── Vínculo prevista → ejecución (fase 2 del rediseño) ─────────
/** Los catorce RPC de ejecución que el despachador de BD conoce. */
export type RpcEjecucion =
  | "tc_montar_desde_almacen" | "tc_montar_desde_catalogo" | "tc_montar_fuera_almacen"
  | "tc_desmontar_neumatico" | "tc_sustituir_neumatico" | "tc_cambiar_posicion"
  | "tc_intercambiar_posiciones" | "tc_corregir_posicion" | "tc_corregir_montado"
  | "tc_registrar_reparacion" | "tc_descartar_neumatico" | "tc_regularizar_desmontaje"
  | "tc_aplicar_plan_trabajo" | "tc_permutar_plan";

export interface ResultadoEjecucionPrevista {
  prevista: string;
  /** Ids de las operaciones de ejecución vinculadas (una sustitución son dos). */
  operaciones: string[];
  resultado: unknown;
}

/**
 * Ejecuta una operación PREVISTA con el RPC de ejecución de siempre, en una
 * sola transacción: mueve el neumático, vincula las filas resultantes
 * (operacion_prevista_id), cierra el plan como completada y consume o libera
 * su reserva. `args` lleva los MISMOS nombres de parámetro que el RPC real
 * (p_montaje, p_vehiculo…), sin p_operacion: el vínculo lo pone la BD.
 */
export async function ejecutarOperacionPrevista(
  previstaId: string, rpc: RpcEjecucion, args: Record<string, unknown>,
): Promise<ResultadoEjecucionPrevista> {
  const { data, error } = await supabase.rpc("tc_ejecutar_prevista", {
    p_prevista: previstaId, p_rpc: rpc, p_args: args,
  });
  if (error) throw new Error(error.message);
  return data as unknown as ResultadoEjecucionPrevista;
}

export interface OperacionVinculada {
  id: string; numero_operacion?: number | null; tipo_operacion: string;
  status?: string | null; fecha_operacion?: string | null;
}

/** Filas de ejecución que apuntan a esta prevista (vacío si no se ha ejecutado). */
export async function listarEjecucionesDePrevista(previstaId: string): Promise<OperacionVinculada[]> {
  const { data, error } = await supabase.from("operaciones_neumaticos")
    .select("id, numero_operacion, tipo_operacion, status, fecha_operacion")
    .eq("operacion_prevista_id", previstaId).order("created_at");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as OperacionVinculada[];
}

/** La prevista que esta ejecución cierra (null si no ejecuta ningún plan). */
export async function obtenerPrevistaDe(op: OperacionNeumatico): Promise<OperacionVinculada | null> {
  if (!op.operacion_prevista_id) return null;
  const { data, error } = await supabase.from("operaciones_neumaticos")
    .select("id, numero_operacion, tipo_operacion, status, fecha_operacion")
    .eq("id", op.operacion_prevista_id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data ?? null) as unknown as OperacionVinculada | null;
}

// ── Fase 8: Operaciones (listado/filtros) ──────────────────────
const OPERACION_SELECT = "*, empresa:tc_empresas(*), vehiculo:tc_vehiculos(*), neumatico:tc_neumaticos(*), posicion_origen:tc_posiciones_vehiculo!operaciones_neumaticos_posicion_origen_id_fkey(*), posicion_destino:tc_posiciones_vehiculo!operaciones_neumaticos_posicion_destino_id_fkey(*)";

export interface MontajeSnapshot {
  posicion_id: string | null; codigo?: string | null; eje?: number | null;
  x?: number | null; y?: number | null; w?: number | null; h?: number | null;
  marca?: string | null; modelo?: string | null; medida?: string | null;
  mm?: number | null; presion?: number | null; averias?: string[] | null;
  // Distintivos del propio neumático (reesculturado, girado en llanta,
  // recauchutado por marca) — presentes en snapshots recientes.
  reesc?: boolean | null; girado?: boolean | null; recau?: boolean | null;
}
export interface IncidenciaOrigen {
  posicion_id?: string | null; codigo?: string | null; averias?: string[] | null; gravedad?: string | null;
}
export interface Intervencion {
  id: string; empresa_id: string; vehiculo_id: string | null; fecha: string;
  /** Número de parte legible: OP-2026-000143. Desde la fase 3 se asigna AL
   *  CERRAR (una sesión abandonada o cancelada no quema números), así que
   *  falta en abiertas/planificadas y en registros muy antiguos. */
  numero?: string | null;
  resumen: string | null; resumen_ia: string | null; n_operaciones: number; created_at?: string;
  /** El tipo dominante (montaje, desmontaje…), o «tacografo» para una revisión de tacógrafo. */
  tipo_principal?: string | null;
  /** Para las etiquetas (etiquetasIntervencion.ts): sus servicios y sus operaciones. */
  servicios?: Array<{ servicio: string }> | null;
  ops_etiqueta?: Array<{ tipo_operacion: string | null; is_anulada?: boolean | null; km_vehiculo?: number | null }> | null;
  montaje_antes?: MontajeSnapshot[] | null;
  montaje_despues?: MontajeSnapshot[] | null;
  incidencias?: IncidenciaOrigen[] | null;
  imagen_chasis?: string | null;
  // Ciclo de vida (fases 1-4) y cronometraje (Productividad)
  tecnico_id?: string | null;
  inicio_at?: string | null;
  fin_at?: string | null;
  cerrada_at?: string | null;
  observaciones?: string | null;
  duracion_seg?: number | null;
  trabajo_seg?: number | null;
  pausa_seg?: number | null;
  n_pausas?: number | null;
  /** Foto del stock al cierre (fase 5): lineas = estado completo de
   *  tc_stock_almacen_empresa; efecto = solo lo que esta intervención tocó,
   *  con antes/después. Falta en intervenciones cerradas antes de la fase 5. */
  stock_snapshot?: {
    capturado_at?: string;
    lineas?: { producto_id?: string; marca?: string | null; modelo?: string | null; medida?: string | null; nuevo?: number; usado?: number }[];
    efecto?: {
      producto_id?: string; marca?: string | null; modelo?: string | null; medida?: string | null;
      montados_nuevo?: number; montados_usado?: number; devueltos_usado?: number;
      antes_nuevo?: number; antes_usado?: number; despues_nuevo?: number; despues_usado?: number;
    }[];
  } | null;
  empresa?: { nombre?: string | null } | null;
  vehiculo?: { matricula?: string | null } | null;
  tecnico?: { nombre?: string | null } | null;
  /** Histórico de albaranes importado: ver shared/historicoAlbaran.ts. */
  importacion_lote_id?: string | null;
  origen_sistema?: string | null;
  origen_doc?: string | null;
  /** cerrada_at es la medianoche del albarán, no una hora real. */
  hora_desconocida?: boolean | null;
  mecanico_km?: number | null;
}

/** Estado visible de una intervención, derivado (no hay columna de estado):
 *  planificada = abierta sin empezar · en_curso = abierta trabajándose ·
 *  cerrada = con cerrada_at. Las anteriores a la fase 1 se backfillearon
 *  como cerradas. */
export type EstadoIntervencion = "planificada" | "en_curso" | "cerrada";
export function estadoIntervencion(i: Pick<Intervencion, "inicio_at" | "cerrada_at">): EstadoIntervencion {
  if (i.cerrada_at) return "cerrada";
  return i.inicio_at ? "en_curso" : "planificada";
}
export interface FiltrosIntervenciones {
  empresaId?: string; vehiculoId?: string; estado?: EstadoIntervencion; desde?: string; hasta?: string;
  /** Solo las que llevan esa etiqueta (alineación, tacógrafo…). Ver etiquetasIntervencion.ts. */
  etiqueta?: Etiqueta;
}

/** Lo que hace falta para pintar las etiquetas de cada intervención. */
const SELECT_ETIQUETAS = "servicios:tc_intervencion_servicios(servicio), ops_etiqueta:operaciones_neumaticos(tipo_operacion, is_anulada, km_vehiculo)";

/** Una página del listado global de intervenciones, con total real (mismo
 *  patrón que listarOperacionesPagina: count exact, respeta la RLS). */
export async function listarIntervencionesPagina(
  filtros: FiltrosIntervenciones | undefined,
  pagina: number,
  tamano: number,
): Promise<{ filas: Intervencion[]; total: number }> {
  const desde = Math.max(0, pagina) * tamano;
  const select = `*, empresa:tc_empresas(nombre), vehiculo:tc_vehiculos(matricula), tecnico:tc_usuarios(nombre), ${SELECT_ETIQUETAS}`;
  // Con etiqueta, la lista sale de tc_intervenciones_por_etiqueta (misma tabla,
  // ya filtrada en la base): el total y la paginación siguen siendo reales.
  let q = (filtros?.etiqueta
    ? supabase.rpc("tc_intervenciones_por_etiqueta", { p_etiqueta: filtros.etiqueta }, { count: "exact" }).select(select)
    : supabase.from("tc_intervenciones").select(select, { count: "exact" }))
    // Por la fecha del TRABAJO y no por la de registro: el histórico de
    // albaranes se importa hoy pero es de hace meses, y no puede salir encima
    // de lo de esta mañana. created_at desempata y sigue siendo la fecha real
    // en que se grabó.
    .order("fecha", { ascending: false }).order("created_at", { ascending: false })
    .range(desde, desde + tamano - 1);
  if (filtros?.empresaId) q = q.eq("empresa_id", filtros.empresaId);
  if (filtros?.vehiculoId) q = q.eq("vehiculo_id", filtros.vehiculoId);
  if (filtros?.desde) q = q.gte("fecha", filtros.desde);
  if (filtros?.hasta) q = q.lte("fecha", filtros.hasta);
  if (filtros?.estado === "cerrada") q = q.not("cerrada_at", "is", null);
  if (filtros?.estado === "en_curso") q = q.is("cerrada_at", null).not("inicio_at", "is", null);
  if (filtros?.estado === "planificada") q = q.is("cerrada_at", null).is("inicio_at", null);
  const { data, error, count } = await q;
  if (error) throw new Error(error.message);
  return { filas: (data ?? []) as unknown as Intervencion[], total: count ?? 0 };
}

export interface OperacionPrevistaPlan {
  tipo: string; neumatico?: string | null; posicion_destino?: string | null;
  prioridad?: string | null; motivo?: string | null; obs?: string | null; reservar?: boolean;
}

/** Crea una intervención PLANIFICADA con sus operaciones previstas dentro
 *  (atómico, en BD). Las previstas heredan fecha, técnico y prioridad. */
export async function planificarIntervencion(params: {
  empresaId: string; vehiculoId: string; fechaPrevista?: string | null; tecnicoId?: string | null;
  prioridad?: string; observaciones?: string | null; operaciones: OperacionPrevistaPlan[];
}): Promise<{ id: string; n_operaciones: number }> {
  const { data, error } = await supabase.rpc("tc_planificar_intervencion", {
    p_empresa: params.empresaId, p_vehiculo: params.vehiculoId,
    p_fecha_prevista: params.fechaPrevista ?? null, p_tecnico: params.tecnicoId ?? null,
    p_prioridad: params.prioridad ?? "normal", p_obs: params.observaciones ?? null,
    p_operaciones: params.operaciones,
  });
  if (error) throw new Error(error.message);
  return data as unknown as { id: string; n_operaciones: number };
}

/** Cancela una intervención abierta: sus previstas vivas pasan a canceladas
 *  (liberando reservas) y la intervención se cierra sin número de parte. */
export async function cancelarIntervencion(id: string, motivo?: string | null): Promise<void> {
  const { error } = await supabase.rpc("tc_cancelar_intervencion", { p_intervencion: id, p_motivo: motivo ?? null });
  if (error) throw new Error(error.message);
}

/** Una intervención completa, con empresa/vehículo/técnico, para el informe. */
export async function obtenerIntervencion(id: string): Promise<Intervencion | null> {
  const { data, error } = await supabase.from("tc_intervenciones")
    .select("*, empresa:tc_empresas(nombre), vehiculo:tc_vehiculos(matricula), tecnico:tc_usuarios(nombre)")
    .eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data ?? null) as unknown as Intervencion | null;
}

export async function listarIntervenciones(vehiculoId: string): Promise<Intervencion[]> {
  // Antes de listar, se envuelven las operaciones que se quedaron sueltas (las
  // del panel y las de resolver incidencias, que no pasan por Finalizar): así
  // salen con su número de parte en vez de quedarse fuera del histórico.
  //
  // Solo toca lo que lleva más de media hora huérfano, para no romper una
  // sesión de Cambios abierta. Es best-effort: si falla, el histórico se
  // muestra igual y ya se consolidará en la siguiente visita.
  await supabase.rpc("tc_agrupar_operaciones_sueltas", { p_minutos: 30 }).then(
    () => undefined,
    () => undefined,
  );
  const { data, error } = await supabase.from("tc_intervenciones").select(`*, ${SELECT_ETIQUETAS}`).eq("vehiculo_id", vehiculoId)
    .order("fecha", { ascending: false }).order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as Intervencion[];
}

export interface FiltrosOperaciones {
  empresaId?: string; vehiculoId?: string; neumaticoId?: string; tipo?: TipoOperacion; estado?: string; intervencionId?: string; desde?: string; hasta?: string;
  /** Fuera las correcciones de dato: no son trabajo. Ver filtrarOperaciones. */
  sinCorrecciones?: boolean;
}

/**
 * Los filtros, en un solo sitio. Listado, paginado y exportación tienen que
 * mirar exactamente el mismo conjunto de filas: si cada uno los aplicase por su
 * cuenta, el día que se añada un filtro nuevo el Excel exportaría algo distinto
 * de lo que enseña la pantalla, y nadie se daría cuenta.
 */
function filtrarOperaciones<T>(q: T, f?: FiltrosOperaciones): T {
  let r = q as any;
  if (f?.empresaId) r = r.eq("empresa_id", f.empresaId);
  if (f?.vehiculoId) r = r.eq("vehiculo_id", f.vehiculoId);
  if (f?.neumaticoId) r = r.eq("neumatico_id", f.neumaticoId);
  if (f?.tipo) r = r.eq("tipo_operacion", f.tipo);
  if (f?.estado) r = r.eq("status", f.estado);
  if (f?.intervencionId) r = r.eq("intervencion_id", f.intervencionId);
  // Una corrección no es un trabajo: no se monta ni se desmonta nada, no
  // genera coste ni mano de obra. Para el cliente esta pantalla se llama
  // "Trabajos realizados", así que enseñarle ahí una corrección de dato es
  // decirle que se hizo algo en su vehículo que no se hizo.
  if (f?.sinCorrecciones) r = r.eq("is_correccion", false);
  if (f?.desde) r = r.gte("fecha_operacion", f.desde);
  if (f?.hasta) r = r.lte("fecha_operacion", f.hasta);
  return r as T;
}

export async function listarOperaciones(filtros?: FiltrosOperaciones): Promise<OperacionNeumatico[]> {
  const q = filtrarOperaciones(
    // Fecha del trabajo primero; created_at desempata (ver listarIntervencionesPagina).
    supabase.from("operaciones_neumaticos").select(OPERACION_SELECT).order("fecha_operacion", { ascending: false }).order("created_at", { ascending: false }).limit(200),
    filtros,
  );
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as OperacionNeumatico[];
}

export interface PaginaOperaciones {
  filas: OperacionNeumatico[];
  /** Cuántas cumplen el filtro, no cuántas se han traído. */
  total: number;
}

/**
 * Una página del listado, con el total de verdad.
 *
 * `count: "exact"` lo cuenta la base de datos con los mismos filtros y respeta
 * la RLS, así que el número que se enseña es el que el usuario puede ver.
 */
export async function listarOperacionesPagina(
  filtros: FiltrosOperaciones | undefined,
  pagina: number,
  tamano: number,
): Promise<PaginaOperaciones> {
  const desde = Math.max(0, pagina) * tamano;
  const q = filtrarOperaciones(
    supabase.from("operaciones_neumaticos")
      .select(OPERACION_SELECT, { count: "exact" })
      .order("fecha_operacion", { ascending: false }).order("created_at", { ascending: false })
      .range(desde, desde + tamano - 1),
    filtros,
  );
  const { data, error, count } = await q;
  if (error) throw new Error(error.message);
  return { filas: (data ?? []) as unknown as OperacionNeumatico[], total: count ?? 0 };
}

/**
 * TODAS las operaciones que cumplen el filtro, para exportar.
 *
 * Se trae por bloques porque PostgREST tiene su propio tope por respuesta y una
 * petición única devolvería un recorte silencioso — que es justo el fallo que
 * esto viene a corregir. El tope de seguridad evita que un filtro vacío intente
 * descargar la tabla entera al navegador; cuando se alcanza se avisa, no se
 * recorta a escondidas.
 */
export async function listarOperacionesTodas(
  filtros: FiltrosOperaciones | undefined,
  maximo = 10000,
): Promise<{ filas: OperacionNeumatico[]; total: number; truncado: boolean }> {
  return recorrerPaginas<OperacionNeumatico>(
    (pagina, tamano) => listarOperacionesPagina(filtros, pagina, tamano),
    maximo,
  );
}

// ── Partes de trabajo del taller ────────────────────────────────
/**
 * Manda el parte escaneado al servidor y devuelve lo que pone.
 *
 * Solo lee: la clave de OpenAI vive en el servidor y no sale de ahí, y nada
 * se guarda hasta que una persona confirma la propuesta.
 */
export async function leerParteProveedor(
  fichero: { dataUri: string; nombre?: string },
): Promise<LecturaParteProveedor> {
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/parte-proveedor/leer`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await tokenSesion()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fichero: fichero.dataUri, nombre: fichero.nombre }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string })?.error || "No se ha podido leer el parte");
  return (j as { lectura: LecturaParteProveedor }).lectura;
}

/**
 * Las gomas de una empresa que ya llevan alguno de estos números de serie.
 *
 * Sirve para avisar ANTES de guardar: el serie es único por empresa, así que
 * una goma nueva cuyo serie ya existe entraría sin él. Pasa con los
 * recauchutados, que conservan el serie de la carcasa: si esa carcasa ya
 * estuvo montada en la flota, el número ya es suyo.
 */
export async function buscarNeumaticosPorSerie(empresaId: string, series: string[]): Promise<
  { numero_serie: string; numero_interno: string | null; estado: string | null }[]
> {
  if (series.length === 0) return [];
  const { data, error } = await supabase.from("tc_neumaticos")
    .select("numero_serie, numero_interno, estado")
    .eq("empresa_id", empresaId).in("numero_serie", series);
  if (error) throw new Error(error.message);
  return (data ?? []) as never;
}

/**
 * Guarda un parte entero: revisión con mediciones, montajes y servicios, en
 * una transacción. Es la MISMA RPC que usa la tablet; aquí no se reimplementa
 * ninguna operación.
 *
 * La `clave` hace el trabajo importante: mandar dos veces el mismo parte
 * devuelve el que ya existe en vez de montar las gomas otra vez.
 */
export async function guardarParteGuiado(parte: Record<string, unknown>): Promise<{
  intervencion_id: string; revision_id: string | null; numero: string | null;
  ya_guardado: boolean; operaciones?: number; mediciones?: number; avisos?: string[];
}> {
  const { data, error } = await supabase.rpc("tc_guardar_parte_guiado", { p_parte: parte });
  if (error) throw new Error(error.message);
  return data as never;
}

// ── Módulo Operaciones: catálogos configurables ────────────────
export async function listarCatOperaciones(): Promise<{
  tipos: CatTipoOperacion[]; motivos: CatMotivo[]; destinos: CatDestino[];
  tiposReparacion: CatTipoReparacion[]; resultadosReparacion: CatResultadoReparacion[];
}> {
  const [t, m, d, tr, rr] = await Promise.all([
    supabase.from("tc_cat_tipos_operacion").select("*").eq("activo", true).order("orden"),
    supabase.from("tc_cat_motivos").select("*").eq("activo", true).order("orden"),
    supabase.from("tc_cat_destinos").select("*").eq("activo", true).order("orden"),
    supabase.from("tc_cat_tipos_reparacion").select("*").eq("activo", true).order("orden"),
    supabase.from("tc_cat_resultados_reparacion").select("*").eq("activo", true).order("orden"),
  ]);
  const err = t.error || m.error || d.error || tr.error || rr.error;
  if (err) throw new Error(err.message);
  return {
    tipos: (t.data ?? []) as CatTipoOperacion[], motivos: (m.data ?? []) as CatMotivo[],
    destinos: (d.data ?? []) as CatDestino[], tiposReparacion: (tr.data ?? []) as CatTipoReparacion[],
    resultadosReparacion: (rr.data ?? []) as CatResultadoReparacion[],
  };
}

// ── Fase 8: Revisión de vehículo ────────────────────────────────
/**
 * Crear una revisión.
 *
 * `fechaRevision` es para las que se hacen en papel y se teclean días después:
 * sin ella la fila se queda con el `default CURRENT_DATE` de la tabla, que es
 * lo correcto para una revisión que se está haciendo ahora. Ver
 * `services/revisionEnPapel.ts` para las reglas de qué fecha se admite.
 *
 * Cuando la fecha es de un día anterior, `inicio_at` va a null A PROPÓSITO. La
 * columna tiene `default now()` y dejarlo correr pondría la hora de teclear en
 * una revisión de hace cuatro días: la misma fila diría que se empezó hoy y
 * que se hizo el lunes. Null es lo que de verdad se sabe —no hubo cronómetro—
 * y es lo que ya pasa con `duracion_seg`, que el panel nunca ha rellenado.
 */
export async function crearRevision(input: {
  empresaId: string; vehiculoId: string; kmVehiculo?: number | null; tecnicoId?: string | null;
  fechaRevision?: string | null;
  /*
   * `telematica` o `manual`, que son los dos valores que hay en producción
   * (7.551 y 4.153). Si no se dice, la columna se queda con su `default
   * 'manual'`, que es lo correcto para unos kilómetros tecleados.
   */
  origenKm?: "telematica" | "manual" | null;
}): Promise<RevisionVehiculo> {
  const fila: Record<string, unknown> = {
    empresa_id: input.empresaId, vehiculo_id: input.vehiculoId,
    km_vehiculo: input.kmVehiculo ?? null, tecnico_id: input.tecnicoId ?? null,
  };
  if (input.origenKm) fila.origen_km = input.origenKm;
  if (input.fechaRevision) {
    fila.fecha_revision = input.fechaRevision;
    const hoy = new Date();
    const dd = (n: number) => String(n).padStart(2, "0");
    const hoyISO = `${hoy.getFullYear()}-${dd(hoy.getMonth() + 1)}-${dd(hoy.getDate())}`;
    if (input.fechaRevision < hoyISO) fila.inicio_at = null;
  }
  const { data, error } = await supabase.from("revisiones_vehiculo").insert(fila).select("*").single();
  if (error) throw new Error(error.message);
  return data as RevisionVehiculo;
}

export async function guardarDetalleRevision(input: Partial<RevisionDetalle> & { revision_id: string; empresa_id: string; vehiculo_id: string; posicion_id: string }): Promise<void> {
  const { error } = await supabase.from("revisiones_neumaticos_detalle")
    .upsert(input, { onConflict: "revision_id,posicion_id" });
  if (error) throw new Error(error.message);
}

/**
 * Corregir la fecha de una revisión que todavía es borrador.
 *
 * Hace falta porque la fecha se elige antes de empezar a teclear, y quien
 * descubre que se equivocó lo descubre a mitad de las ocho posiciones. Sin
 * esto, la única salida sería borrar el borrador y volver a teclearlo entero,
 * y el camino cómodo pasaría a ser dejar la fecha mal.
 *
 * Solo sobre borradores: una vez completada, la revisión ya ha escrito su
 * operación en el histórico del neumático con esa fecha, y cambiarla por aquí
 * dejaría las dos filas diciendo días distintos.
 */
export async function cambiarFechaRevision(id: string, fecha: string): Promise<void> {
  const { error } = await supabase.from("revisiones_vehiculo")
    .update({ fecha_revision: fecha, updated_at: new Date().toISOString() })
    .eq("id", id).eq("estado_revision", "borrador");
  if (error) throw new Error(error.message);
}

/** Corrige los km de una revisión en borrador. Los tecleados son «manual». */
export async function cambiarKmRevision(id: string, km: number | null, origenKm: "telematica" | "manual" = "manual"): Promise<void> {
  const { error } = await supabase.from("revisiones_vehiculo")
    .update({ km_vehiculo: km, origen_km: origenKm, updated_at: new Date().toISOString() })
    .eq("id", id).eq("estado_revision", "borrador");
  if (error) throw new Error(error.message);
}

export async function eliminarRevision(id: string): Promise<void> {
  const { error } = await supabase.from("revisiones_vehiculo").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

export async function listarDetalleRevision(revisionId: string): Promise<RevisionDetalle[]> {
  const { data, error } = await supabase.from("revisiones_neumaticos_detalle")
    .select("*, neumatico:tc_neumaticos(*), posicion:tc_posiciones_vehiculo(*)").eq("revision_id", revisionId);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as RevisionDetalle[];
}

export async function completarRevision(revisionId: string): Promise<void> {
  const { error } = await supabase.rpc("tc_completar_revision", { p_revision: revisionId });
  if (error) throw new Error(error.message);
}

export async function listarRevisiones(vehiculoId?: string): Promise<RevisionVehiculo[]> {
  let q = supabase.from("revisiones_vehiculo").select("*, vehiculo:tc_vehiculos(*)")
    .order("fecha_revision", { ascending: false }).order("created_at", { ascending: false });
  if (vehiculoId) q = q.eq("vehiculo_id", vehiculoId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const revisiones = (data ?? []) as unknown as RevisionVehiculo[];

  // Nombre del técnico: consulta aparte (no join embebido, que puede fallar
  // por RLS/relaciones). Best-effort: si no se puede leer, queda sin nombre.
  const tecnicoIds = [...new Set(revisiones.map((r) => r.tecnico_id).filter(Boolean))] as string[];
  if (tecnicoIds.length > 0) {
    const { data: tecnicos } = await supabase.from("tc_usuarios").select("id, nombre").in("id", tecnicoIds);
    const mapa = new Map((tecnicos ?? []).map((t: any) => [t.id as string, t.nombre as string]));
    for (const r of revisiones) r.tecnico_nombre = r.tecnico_id ? (mapa.get(r.tecnico_id) ?? null) : null;
  }
  return revisiones;
}

// ── Fase 8: Autorizaciones ──────────────────────────────────────
export async function listarAutorizacionesPendientes(): Promise<AutorizacionOperacion[]> {
  const { data, error } = await supabase.from("autorizaciones_operaciones")
    .select("*, operacion:operaciones_neumaticos(*)").eq("estado", "pendiente").order("fecha_solicitud", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as AutorizacionOperacion[];
}

export async function resolverAutorizacion(id: string, aprobar: boolean): Promise<void> {
  const { error } = await supabase.from("autorizaciones_operaciones")
    .update({ estado: aprobar ? "aprobada" : "rechazada", autorizado_por: (await supabase.auth.getUser()).data.user?.id, fecha_autorizacion: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Fase 9: Catálogos de marca / modelo / medida ────────────────
export async function listarMarcas(): Promise<MarcaNeumatico[]> {
  const { data, error } = await supabase.from("tc_cat_marcas_neumatico").select("*").eq("activo", true).order("nombre");
  if (error) throw new Error(error.message);
  return (data ?? []) as MarcaNeumatico[];
}
export async function crearMarca(nombre: string): Promise<void> {
  const n = nombre.trim().replace(/\s+/g, " ");
  if (!n) throw new Error("El nombre de la marca es obligatorio");
  // Las marcas no distinguen mayúsculas: "hankook" y "HANKOOK" son la misma y
  // el catálogo solo admite una. Sin esta comprobación el usuario recibiría un
  // "duplicate key value violates unique constraint" y no sabría qué hacer.
  const { data: ya } = await supabase.from("tc_cat_marcas_neumatico")
    .select("nombre").ilike("nombre", n).limit(1).maybeSingle();
  if (ya) throw new Error(`Esa marca ya está en el catálogo como "${(ya as { nombre: string }).nombre}".`);
  const { error } = await supabase.from("tc_cat_marcas_neumatico").insert({ nombre: n });
  if (error) throw new Error(error.message);
}
export async function actualizarMarca(id: string, patch: {
  nombre?: string; logo_url?: string | null; fabricante_id?: string | null;
  pais_origen?: string | null; segmento?: string | null; tipo_principal?: string | null; observaciones?: string | null;
  es_recauchutado?: boolean;
}): Promise<void> {
  const payload: Record<string, any> = {};
  if (patch.nombre != null) payload.nombre = patch.nombre.trim();
  if (patch.logo_url !== undefined) payload.logo_url = patch.logo_url;
  if (patch.fabricante_id !== undefined) payload.fabricante_id = patch.fabricante_id;
  if (patch.pais_origen !== undefined) payload.pais_origen = patch.pais_origen;
  if (patch.segmento !== undefined) payload.segmento = patch.segmento;
  if (patch.tipo_principal !== undefined) payload.tipo_principal = patch.tipo_principal;
  if (patch.observaciones !== undefined) payload.observaciones = patch.observaciones;
  if (patch.es_recauchutado !== undefined) payload.es_recauchutado = patch.es_recauchutado;
  const { error } = await supabase.from("tc_cat_marcas_neumatico").update(payload).eq("id", id);
  if (error) throw new Error(error.message);
}
export async function eliminarMarca(id: string): Promise<void> {
  const { error } = await supabase.from("tc_cat_marcas_neumatico").update({ activo: false }).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function listarContadoresMarcas(): Promise<MarcaContadores[]> {
  const { data, error } = await supabase.from("tc_marcas_contadores").select("*");
  if (error) throw new Error(error.message);
  return (data ?? []) as MarcaContadores[];
}

// ── Fabricantes ──────────────────────────────────────────────
export async function listarFabricantes(): Promise<Fabricante[]> {
  const { data, error } = await supabase.from("tc_cat_fabricantes").select("*").eq("activo", true).order("nombre");
  if (error) throw new Error(error.message);
  return (data ?? []) as Fabricante[];
}
export async function crearFabricante(nombre: string): Promise<void> {
  const { error } = await supabase.from("tc_cat_fabricantes").insert({ nombre: nombre.trim() });
  if (error) throw new Error(error.message);
}
export async function actualizarFabricante(id: string, patch: Partial<Omit<Fabricante, "id">>): Promise<void> {
  const { error } = await supabase.from("tc_cat_fabricantes").update(patch).eq("id", id);
  if (error) throw new Error(error.message);
}
export async function eliminarFabricante(id: string): Promise<void> {
  const { error } = await supabase.from("tc_cat_fabricantes").update({ activo: false }).eq("id", id);
  if (error) throw new Error(error.message);
}

const BUCKET_MARCAS = "tc-marcas";
// ── Ficha técnica del vehículo (documento + OCR) ────────────────
export interface DocumentoVehiculo {
  id: string; tipo: string; nombre_original?: string | null; paginas?: number | null;
  tamano_bytes?: number | null; fecha_emision?: string | null;
  ocr_estado: "pendiente" | "procesando" | "ok" | "error";
  ocr_confianza?: number | null; version: number; vigente: boolean;
  created_at: string; url?: string | null;
}

export interface CampoFicha {
  codigo_origen?: string | null; etiqueta_origen?: string | null; clave?: string | null;
  valor: string; unidad?: string | null; confianza?: number | null; pagina?: number | null;
}

export interface EjeFicha {
  posicion: number; ruedas: number; directriz: boolean; motriz: boolean; elevable: boolean;
  medida?: string | null; indice_carga?: string | null; codigo_velocidad?: string | null;
}

export interface ResultadoFichaTecnica {
  campos: CampoFicha[];
  ejes: EjeFicha[];
  configuracion: string | null;
  configuracionPendiente: string | null;
  configuracionExisteEnCatalogo: boolean;
  configuracionConvencional: string | null;
  observaciones: string | null;
  confianza: number | null;
  avisos: string[];
  /** Si tiene contenido, el documento NO es de este vehículo: no aplicar. */
  bloqueos: string[];
}

async function tokenSesion(): Promise<string> {
  const { data: sess } = await supabase.auth.getSession();
  const token = sess.session?.access_token;
  if (!token) throw new Error("Sesión no válida");
  return token;
}

/**
 * El parte de servicio en PDF (la plantilla Conti360) de una intervención.
 *
 * Devuelve un enlace firmado y caducable, no el PDF: es el mismo endpoint que
 * usa la tablet, y así el navegador lo abre en una pestaña sin tener que
 * meter el token en la URL —donde acabaría en el historial y en los registros.
 */
export async function enlaceParteInterventionPdf(intervencionId: string): Promise<string> {
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/parte/${intervencionId}/pdf/enlace`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await tokenSesion()}` },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || "No se ha podido generar el PDF");
  return (j as any).url as string;
}

/**
 * Descarga el estado de la flota en Excel.
 *
 * Por `fetch` y no por `window.open`: la sesión de TyreControl va en la
 * cabecera `Authorization` y una navegación del navegador no la lleva.
 *
 * Sin empresa salen todas las que el usuario pueda ver; la RLS decide, no
 * esta llamada.
 */
export async function descargarEstadoFlotaExcel(empresaId?: string | null): Promise<void> {
  const q = empresaId ? `?empresa=${encodeURIComponent(empresaId)}` : "";
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/informes/flota/excel${q}`, {
    headers: { Authorization: `Bearer ${await tokenSesion()}` },
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error((j as any)?.error || `No se ha podido generar el Excel (${r.status})`);
  }
  // El nombre del fichero lo pone el servidor; aquí se recupera de la
  // cabecera para que la descarga no se llame «descarga.xlsx».
  const cd = r.headers.get("Content-Disposition") ?? "";
  const nombre = /filename="([^"]+)"/.exec(cd)?.[1] ?? "estado-flota.xlsx";
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement("a");
  a.href = url; a.download = nombre; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/**
 * Abre el informe de revisiones en PDF en otra pestaña.
 *
 * Por `fetch` y no por `window.open`: una navegación del navegador no lleva
 * cabeceras, y la sesión de TyreControl va en `Authorization`. Meter el
 * token en la URL lo dejaría en el historial y en los registros del
 * servidor, que es justo lo que `pdfConSesion` existe para evitar.
 */
/**
 * La hoja del patio: quién está dentro de una base ahora y le toca revisión.
 *
 * `base` es la que esté filtrada en la pantalla; sin ella salen todas,
 * agrupadas. Se abre en una pestaña porque se imprime: el jefe de taller lo
 * saca y se lo lleva al patio.
 */
export async function abrirPendientesEnBasePdf(p: {
  empresaId: string; baseId?: string | null;
}): Promise<void> {
  const q = new URLSearchParams({ empresa: p.empresaId });
  if (p.baseId) q.set("base", p.baseId);
  // La pestaña se abre ANTES del fetch: si se abriera después, el navegador
  // la trataría como emergente y la bloquearía.
  const pestana = window.open("", "_blank");
  try {
    const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/informes/pendientes-en-base/pdf?${q}`, {
      headers: { Authorization: `Bearer ${await tokenSesion()}` },
    });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new Error((j as any)?.error || `No se ha podido generar la hoja (${r.status})`);
    }
    const url = URL.createObjectURL(await r.blob());
    if (pestana) pestana.location.href = url;
    else {
      const a = document.createElement("a");
      a.href = url; a.download = "pendientes-en-base.pdf"; a.click();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    pestana?.close();
    throw e;
  }
}

/**
 * Abre en otra pestaña un PDF del servidor (con la sesión). La pestaña se
 * abre ANTES del fetch para que el navegador no la bloquee como emergente.
 */
async function abrirPdfDelServidor(ruta: string, nombre: string): Promise<void> {
  const pestana = window.open("", "_blank");
  try {
    const r = await fetch(`${WF_API_BASE}${ruta}`, { headers: { Authorization: `Bearer ${await tokenSesion()}` } });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new Error((j as { error?: string })?.error || `No se ha podido generar el informe (${r.status})`);
    }
    const url = URL.createObjectURL(await r.blob());
    if (pestana) pestana.location.href = url;
    else { const a = document.createElement("a"); a.href = url; a.download = nombre; a.click(); }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    pestana?.close();
    throw e;
  }
}

/** El informe de UNA revisión: imagen del vehículo, ruedas, incidencias y firmas. */
export const abrirInformeRevisionPdf = (revisionId: string) =>
  abrirPdfDelServidor(`/api/tyrecontrol/informes/revision/${encodeURIComponent(revisionId)}/pdf`, "revision.pdf");

/** El informe completo de una intervención: planos antes/después, operaciones, servicios y firmas. */
export const abrirInformeIntervencionPdf = (intervencionId: string) =>
  abrirPdfDelServidor(`/api/tyrecontrol/informes/intervencion/${encodeURIComponent(intervencionId)}/pdf`, "informe-intervencion.pdf");

/** Los informes completos de todas las revisiones de un operario en un día. */
export const abrirInformesDelDiaPdf = (p: { tecnicoId: string; fecha: string; empresaId?: string | null; nombre?: string }) =>
  abrirPdfDelServidor(`/api/tyrecontrol/informes/revisiones-dia/pdf?${new URLSearchParams({
    tecnico: p.tecnicoId, fecha: p.fecha, ...(p.empresaId ? { empresa: p.empresaId } : {}), ...(p.nombre ? { nombre: p.nombre } : {}),
  })}`, `informes-${p.fecha}.pdf`);

export async function abrirInformeRevisionesPdf(p: {
  empresaId: string; desde?: string | null; hasta?: string | null;
  formato: "resumen" | "detalle" | "vehiculo"; ambito: "cliente" | "interno";
  soloConMediciones?: boolean;
}): Promise<void> {
  const q = new URLSearchParams({ empresa: p.empresaId, formato: p.formato, ambito: p.ambito });
  if (p.desde) q.set("desde", p.desde);
  if (p.hasta) q.set("hasta", p.hasta);
  if (p.soloConMediciones) q.set("soloConMediciones", "1");
  // La pestaña se abre ANTES del fetch: si se abriera después, el navegador
  // la trataría como emergente y la bloquearía.
  const pestana = window.open("", "_blank");
  try {
    const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/informes/revisiones/pdf?${q}`, {
      headers: { Authorization: `Bearer ${await tokenSesion()}` },
    });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new Error((j as any)?.error || `No se ha podido generar el informe (${r.status})`);
    }
    const url = URL.createObjectURL(await r.blob());
    if (pestana) pestana.location.href = url;
    else { const a = document.createElement("a"); a.href = url; a.download = "revisiones.pdf"; a.click(); }
    // No se revoca al instante: la pestaña todavía lo está cargando.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    pestana?.close();
    throw e;
  }
}

export async function listarDocumentosVehiculo(vehiculoId: string): Promise<DocumentoVehiculo[]> {
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/vehiculos/${vehiculoId}/documentos`, {
    headers: { Authorization: `Bearer ${await tokenSesion()}` },
  });
  const j = await r.json().catch(() => []);
  if (!r.ok) throw new Error((j as any)?.error || "Error listando documentos");
  return j as DocumentoVehiculo[];
}

/** Sube la ficha técnica: un PDF o varias imágenes de las páginas. */
export async function subirFichaTecnica(vehiculoId: string, files: File[]): Promise<{ documento: { id: string } }> {
  const fd = new FormData();
  for (const f of files) fd.append("files", f);
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/vehiculos/${vehiculoId}/ficha-tecnica`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await tokenSesion()}` },
    body: fd,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || "Error subiendo el documento");
  return j as any;
}

export async function procesarOcrDocumento(documentoId: string): Promise<ResultadoFichaTecnica> {
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/documentos/${documentoId}/ocr`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await tokenSesion()}` },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || "Error procesando el documento");
  return j as ResultadoFichaTecnica;
}

/** Aplica SOLO lo que el técnico ha aceptado en la pantalla de revisión. */
export async function aplicarFichaTecnica(documentoId: string, cambios: {
  campos?: Record<string, string>;
  ejes?: EjeFicha[];
  configuracion?: string | null;
  configuracionConvencional?: string | null;
  atributos?: CampoFicha[];
  vehiculoId?: string;
}): Promise<{ aplicado: string[]; ignorados?: string[] }> {
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/documentos/${documentoId}/aplicar`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await tokenSesion()}` },
    body: JSON.stringify(cambios),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || "Error aplicando los cambios");
  return j as any;
}

/** Sube una ficha técnica SIN vehículo: para crear el vehículo directamente a partir del documento. */
export async function subirFichaTecnicaNueva(empresaId: string, files: File[]): Promise<{ documento: { id: string } }> {
  const fd = new FormData();
  fd.append("empresaId", empresaId);
  for (const f of files) fd.append("files", f);
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/documentos/nueva-ficha`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await tokenSesion()}` },
    body: fd,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || "Error subiendo la ficha técnica");
  return j as any;
}

/** Campo de la ficha técnica con su código oficial y descripción. */
export interface CampoCatalogoFicha { codigo: string | null; clave: string; descripcion: string; unidad: string | null; }

/** Dato técnico del vehículo sin columna propia (de la ficha técnica), ya validado. */
export interface AtributoTecnicoVehiculo {
  codigo_origen: string | null; etiqueta_origen: string | null; clave_normalizada: string | null;
  valor_bruto: string | null; unidad: string | null;
}

export async function listarAtributosTecnicos(vehiculoId: string): Promise<AtributoTecnicoVehiculo[]> {
  const { data, error } = await supabase.from("tc_vehiculo_atributos_tecnicos")
    .select("codigo_origen, etiqueta_origen, clave_normalizada, valor_bruto, unidad")
    .eq("vehiculo_id", vehiculoId).eq("estado", "validado")
    .order("codigo_origen");
  if (error) throw new Error(error.message);
  return (data ?? []) as AtributoTecnicoVehiculo[];
}

export async function listarCatalogoCamposFicha(): Promise<CampoCatalogoFicha[]> {
  const { data, error } = await supabase.from("tc_cat_campos_ficha_tecnica")
    .select("codigo, clave, descripcion, unidad").order("orden");
  if (error) throw new Error(error.message);
  return (data ?? []) as CampoCatalogoFicha[];
}

// ── Ficha técnica ITV: maestro de campos + valores por vehículo ─────
// El maestro guarda TODOS los códigos posibles; el vehículo, solo los que
// tienen dato real. Ver supabase/migrations/tyrecontrol_itv_*.sql.

export interface CampoItv {
  id: string; codigo: string | null; clave: string; descripcion: string;
  categoria: string | null; orden_seccion: number; orden: number;
  tipo_dato: TipoDatoItv; unidad: string | null; es_multiple: boolean;
  ayuda: string | null; activo: boolean;
}

export interface ValorItv {
  id: string; vehiculo_id: string; campo_ficha_id: string | null;
  codigo_origen: string | null; etiqueta_origen: string | null; clave_normalizada: string | null;
  valor_bruto: string | null; valor_normalizado: string | null; valor_json: unknown | null;
  valor_numero: number | null; valor_fecha: string | null; valor_booleano: boolean | null;
  unidad: string | null; confianza: number | null; estado: string;
  origen: string; verificado_manualmente: boolean; documento_id: string | null;
  campo?: CampoItv | null;
}

export interface CambioItv {
  id: string; campo_ficha_id: string; valor_anterior: unknown | null; valor_nuevo: unknown | null;
  motivo_cambio: string; cambiado_por: string | null; documento_id: string | null; created_at: string;
  campo?: Pick<CampoItv, "codigo" | "descripcion"> | null;
}

const CAMPO_ITV_SELECT = "id, codigo, clave, descripcion, categoria, orden_seccion, orden, tipo_dato, unidad, es_multiple, ayuda, activo";

/** Maestro completo. `soloActivos` deja fuera los códigos desactivados (p. ej. titular). */
export async function listarCamposItv(soloActivos = true): Promise<CampoItv[]> {
  let q = supabase.from("tc_cat_campos_ficha_tecnica").select(CAMPO_ITV_SELECT);
  if (soloActivos) q = q.eq("activo", true);
  const { data, error } = await q.order("orden_seccion").order("orden").order("codigo");
  if (error) throw new Error(error.message);
  return (data ?? []) as CampoItv[];
}

export async function actualizarCampoItv(id: string, patch: Partial<CampoItv>): Promise<void> {
  const cols = ["codigo", "descripcion", "categoria", "orden_seccion", "orden", "tipo_dato", "unidad", "es_multiple", "ayuda", "activo"] as const;
  const next: any = { updated_at: new Date().toISOString() };
  for (const c of cols) if (patch[c] !== undefined) next[c] = patch[c];
  const { error } = await supabase.from("tc_cat_campos_ficha_tecnica").update(next).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function crearCampoItv(campo: Omit<CampoItv, "id">): Promise<string> {
  const { data, error } = await supabase.from("tc_cat_campos_ficha_tecnica").insert(campo).select("id").single();
  if (error) throw new Error(error.message);
  return (data as { id: string }).id;
}

/** ¿Se puede borrar un código del maestro? Solo si ningún vehículo lo usa. */
export async function campoItvEnUso(id: string): Promise<number> {
  const { count, error } = await supabase.from("tc_vehiculo_atributos_tecnicos")
    .select("id", { count: "exact", head: true }).eq("campo_ficha_id", id);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/**
 * Valores de un vehículo. Solo devuelve los que tienen dato real: un
 * código sin valor no debe existir como fila, pero si alguno se coló
 * (datos antiguos), aquí se filtra igualmente.
 */
export async function listarValoresItv(vehiculoId: string): Promise<ValorItv[]> {
  const { data, error } = await supabase.from("tc_vehiculo_atributos_tecnicos")
    .select(`id, vehiculo_id, campo_ficha_id, codigo_origen, etiqueta_origen, clave_normalizada,
             valor_bruto, valor_normalizado, valor_json, valor_numero, valor_fecha, valor_booleano,
             unidad, confianza, estado, origen, verificado_manualmente, documento_id,
             campo:tc_cat_campos_ficha_tecnica(${CAMPO_ITV_SELECT})`)
    .eq("vehiculo_id", vehiculoId)
    .neq("estado", "rechazado");
  if (error) throw new Error(error.message);
  const filas = (data ?? []) as unknown as ValorItv[];
  return filas
    .filter((v) => v.campo?.activo !== false)
    .filter((v) => hasRealValue(v.valor_bruto) || v.valor_numero != null || v.valor_fecha != null
      || v.valor_booleano != null || hasRealValue(v.valor_json))
    .sort((a, b) => (a.campo?.orden_seccion ?? 99) - (b.campo?.orden_seccion ?? 99)
      || (a.campo?.orden ?? 99) - (b.campo?.orden ?? 99)
      || (a.campo?.codigo ?? "").localeCompare(b.campo?.codigo ?? ""));
}

export interface ValorItvEntrada {
  campoFichaId: string;
  valorBruto: string;
  confianza?: number | null;
  documentoId?: string | null;
  origen?: "manual" | "ocr" | "importacion" | "api";
}

/**
 * Guarda (crea o actualiza) valores de ficha, dejando rastro en el
 * historial de lo que había antes. Los valores sin dato real se ignoran:
 * nunca se crea una fila vacía.
 */
export async function guardarValoresItv(vehiculoId: string, entradas: ValorItvEntrada[]): Promise<number> {
  const campos = await listarCamposItv(false);
  const porId = new Map(campos.map((c) => [c.id, c]));
  const previos = await listarValoresItv(vehiculoId);
  const previoPorCampo = new Map(previos.map((v) => [v.campo_ficha_id ?? "", v]));
  const usuario = (await supabase.auth.getUser()).data.user?.id ?? null;

  let guardados = 0;
  for (const e of entradas) {
    const campo = porId.get(e.campoFichaId);
    if (!campo) continue;
    if (!hasRealValue(e.valorBruto)) continue; // regla dura: nada vacío

    const n = normalizarValor(e.valorBruto, campo.tipo_dato, campo.unidad);
    const anterior = previoPorCampo.get(e.campoFichaId) ?? null;
    const fila = {
      vehiculo_id: vehiculoId,
      campo_ficha_id: campo.id,
      codigo_origen: campo.codigo,
      etiqueta_origen: campo.descripcion,
      clave_normalizada: campo.clave,
      valor_bruto: String(e.valorBruto).trim(),
      valor_normalizado: n.texto,
      valor_json: n.json,
      valor_numero: n.numero,
      valor_fecha: n.fecha,
      valor_booleano: n.booleano,
      tipo_valor: campo.tipo_dato,
      unidad: campo.unidad,
      confianza: e.confianza ?? null,
      estado: "validado",
      origen: e.origen ?? "manual",
      verificado_manualmente: (e.origen ?? "manual") === "manual",
      documento_id: e.documentoId ?? null,
      updated_at: new Date().toISOString(),
    };

    const { error } = anterior
      ? await supabase.from("tc_vehiculo_atributos_tecnicos").update(fila).eq("id", anterior.id)
      : await supabase.from("tc_vehiculo_atributos_tecnicos").insert(fila);
    if (error) throw new Error(error.message);

    await supabase.from("tc_vehiculo_ficha_historial").insert({
      atributo_id: anterior?.id ?? null,
      vehiculo_id: vehiculoId,
      campo_ficha_id: campo.id,
      valor_anterior: anterior ? { valor: anterior.valor_bruto, unidad: anterior.unidad } : null,
      valor_nuevo: { valor: fila.valor_bruto, unidad: fila.unidad },
      motivo_cambio: e.origen ?? "manual",
      cambiado_por: usuario,
      documento_id: e.documentoId ?? null,
    });
    guardados++;
  }
  return guardados;
}

export async function borrarValorItv(valor: ValorItv): Promise<void> {
  const usuario = (await supabase.auth.getUser()).data.user?.id ?? null;
  const { error } = await supabase.from("tc_vehiculo_atributos_tecnicos").delete().eq("id", valor.id);
  if (error) throw new Error(error.message);
  if (!valor.campo_ficha_id) return;
  await supabase.from("tc_vehiculo_ficha_historial").insert({
    atributo_id: null, vehiculo_id: valor.vehiculo_id, campo_ficha_id: valor.campo_ficha_id,
    valor_anterior: { valor: valor.valor_bruto, unidad: valor.unidad }, valor_nuevo: null,
    motivo_cambio: "borrado", cambiado_por: usuario, documento_id: valor.documento_id ?? null,
  });
}

export async function listarHistorialItv(vehiculoId: string): Promise<CambioItv[]> {
  const { data, error } = await supabase.from("tc_vehiculo_ficha_historial")
    .select("id, campo_ficha_id, valor_anterior, valor_nuevo, motivo_cambio, cambiado_por, documento_id, created_at, campo:tc_cat_campos_ficha_tecnica(codigo, descripcion)")
    .eq("vehiculo_id", vehiculoId).order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as CambioItv[];
}

// ── Marcas de VEHÍCULO (catálogo por tipo, con logo) ────────────
// Una marca puede servir para varios tipos (Mercedes-Benz es tractora,
// camión, furgoneta y autobús), de ahí la tabla de relación.
export async function listarMarcasVehiculo(tipoVehiculoId?: string): Promise<MarcaVehiculo[]> {
  const { data, error } = await supabase.from("tc_cat_marcas_vehiculo")
    .select("*, tipos:tc_cat_marcas_vehiculo_tipos(tipo_vehiculo_id)")
    .eq("activo", true).order("orden").order("nombre");
  if (error) throw new Error(error.message);
  const marcas = ((data ?? []) as any[]).map((m) => ({
    ...m, tipo_ids: (m.tipos ?? []).map((t: any) => t.tipo_vehiculo_id as string),
  })) as MarcaVehiculo[];
  return tipoVehiculoId ? marcas.filter((m) => m.tipo_ids.includes(tipoVehiculoId)) : marcas;
}

export async function crearMarcaVehiculo(nombre: string, tipoIds: string[] = []): Promise<string> {
  const { data, error } = await supabase.from("tc_cat_marcas_vehiculo")
    .insert({ nombre: nombre.trim() }).select("id").single();
  if (error) throw new Error(error.message);
  const id = (data as any).id as string;
  if (tipoIds.length) await guardarTiposMarcaVehiculo(id, tipoIds);
  return id;
}

export async function actualizarMarcaVehiculo(id: string, patch: {
  nombre?: string; logo_url?: string | null; pais_origen?: string | null; activo?: boolean;
}): Promise<void> {
  const payload: Record<string, any> = {};
  if (patch.nombre != null) payload.nombre = patch.nombre.trim();
  if (patch.logo_url !== undefined) payload.logo_url = patch.logo_url;
  if (patch.pais_origen !== undefined) payload.pais_origen = patch.pais_origen;
  if (patch.activo !== undefined) payload.activo = patch.activo;
  const { error } = await supabase.from("tc_cat_marcas_vehiculo").update(payload).eq("id", id);
  if (error) throw new Error(error.message);
}

/// Marca/desmarca un tipo de vehículo para una marca.
export async function alternarTipoMarcaVehiculo(marcaId: string, tipoId: string, activar: boolean): Promise<void> {
  if (activar) {
    const { error } = await supabase.from("tc_cat_marcas_vehiculo_tipos")
      .upsert({ marca_id: marcaId, tipo_vehiculo_id: tipoId });
    if (error) throw new Error(error.message);
  } else {
    const { error } = await supabase.from("tc_cat_marcas_vehiculo_tipos")
      .delete().eq("marca_id", marcaId).eq("tipo_vehiculo_id", tipoId);
    if (error) throw new Error(error.message);
  }
}

async function guardarTiposMarcaVehiculo(marcaId: string, tipoIds: string[]): Promise<void> {
  const { error } = await supabase.from("tc_cat_marcas_vehiculo_tipos")
    .upsert(tipoIds.map((t) => ({ marca_id: marcaId, tipo_vehiculo_id: t })));
  if (error) throw new Error(error.message);
}

export async function eliminarMarcaVehiculo(id: string): Promise<void> {
  const { error } = await supabase.from("tc_cat_marcas_vehiculo").update({ activo: false }).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function subirLogoMarcaVehiculo(marcaId: string, file: File): Promise<string> {
  const extension = file.name.split(".").pop() || "png";
  const ruta = `vehiculo/${marcaId}/${Date.now()}.${extension}`;
  const { error } = await supabase.storage.from(BUCKET_MARCAS).upload(ruta, file, { upsert: true });
  if (error) throw new Error(error.message);
  return supabase.storage.from(BUCKET_MARCAS).getPublicUrl(ruta).data.publicUrl;
}

export async function subirLogoMarca(marcaId: string, file: File): Promise<string> {
  const extension = file.name.split(".").pop() || "png";
  const ruta = `${marcaId}/${Date.now()}.${extension}`;
  const { error } = await supabase.storage.from(BUCKET_MARCAS).upload(ruta, file, { upsert: true });
  if (error) throw new Error(error.message);
  return supabase.storage.from(BUCKET_MARCAS).getPublicUrl(ruta).data.publicUrl;
}

export async function listarModelos(marcaId?: string): Promise<ModeloNeumatico[]> {
  let q = supabase.from("tc_cat_modelos_neumatico").select("*").eq("activo", true).order("nombre");
  if (marcaId) q = q.eq("marca_id", marcaId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as ModeloNeumatico[];
}
export async function crearModelo(marcaId: string | null, nombre: string): Promise<void> {
  const { error } = await supabase.from("tc_cat_modelos_neumatico").insert({ marca_id: marcaId, nombre: nombre.trim() });
  if (error) throw new Error(error.message);
}
export async function actualizarModelo(id: string, nombre: string): Promise<void> {
  const { error } = await supabase.from("tc_cat_modelos_neumatico").update({ nombre: nombre.trim() }).eq("id", id);
  if (error) throw new Error(error.message);
}
export async function eliminarModelo(id: string): Promise<void> {
  const { error } = await supabase.from("tc_cat_modelos_neumatico").update({ activo: false }).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function listarMedidas(): Promise<MedidaNeumatico[]> {
  const { data, error } = await supabase.from("tc_cat_medidas_neumatico").select("*").eq("activo", true).order("valor");
  if (error) throw new Error(error.message);
  return (data ?? []) as MedidaNeumatico[];
}

// Medidas homologadas para un tipo de vehículo. Si el tipo no tiene
// ninguna configurada todavía, devuelve todas (comportamiento "abierto").
export async function listarMedidasCompatibles(tipoVehiculoId: string | null | undefined): Promise<MedidaNeumatico[]> {
  if (!tipoVehiculoId) return listarMedidas();
  const { data: vinculos, error: e1 } = await supabase
    .from("tc_medidas_tipo_vehiculo").select("medida_id").eq("tipo_vehiculo_id", tipoVehiculoId);
  if (e1) throw new Error(e1.message);
  if (!vinculos || vinculos.length === 0) return listarMedidas();
  const ids = vinculos.map((v) => v.medida_id);
  const { data, error } = await supabase.from("tc_cat_medidas_neumatico").select("*").eq("activo", true).in("id", ids).order("valor");
  if (error) throw new Error(error.message);
  return (data ?? []) as MedidaNeumatico[];
}

export async function listarTiposDeMedida(medidaId: string): Promise<string[]> {
  const { data, error } = await supabase.from("tc_medidas_tipo_vehiculo").select("tipo_vehiculo_id").eq("medida_id", medidaId);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => r.tipo_vehiculo_id);
}

export async function fijarTiposDeMedida(medidaId: string, tipoVehiculoIds: string[]): Promise<void> {
  const { error: delErr } = await supabase.from("tc_medidas_tipo_vehiculo").delete().eq("medida_id", medidaId);
  if (delErr) throw new Error(delErr.message);
  if (tipoVehiculoIds.length === 0) return;
  const { error } = await supabase.from("tc_medidas_tipo_vehiculo")
    .insert(tipoVehiculoIds.map((tipo_vehiculo_id) => ({ medida_id: medidaId, tipo_vehiculo_id })));
  if (error) throw new Error(error.message);
}
export async function crearMedida(valor: string): Promise<string> {
  // En canónico: la base de datos lo va a normalizar de todas formas (hay un
  // disparador), así que buscar por el texto tal cual no encontraría
  // "295/80R22.5" al pedir "295/80R22,5" y el insert chocaría contra el unique.
  const v = medidaCanonica(valor);
  if (!v) throw new Error("La medida es obligatoria");
  const { data: ya } = await supabase.from("tc_cat_medidas_neumatico").select("id").eq("valor", v).limit(1).maybeSingle();
  if (ya) return (ya as { id: string }).id;
  const { data, error } = await supabase.from("tc_cat_medidas_neumatico").insert({ valor: v }).select("id").single();
  if (error) throw new Error(error.message);
  return (data as { id: string }).id;
}

// ── Configuración de ejes (catálogo editable) ────────────────
export async function listarConfigEjes(): Promise<ConfigEjes[]> {
  const { data, error } = await supabase.from("tc_config_ejes").select("*").eq("activo", true).order("orden");
  if (error) throw new Error(error.message);
  return (data ?? []) as ConfigEjes[];
}
export async function crearConfigEjes(nombre: string, descripcion?: string): Promise<void> {
  const { error } = await supabase.from("tc_config_ejes").insert({ nombre: nombre.trim(), descripcion: descripcion?.trim() || null });
  if (error) throw new Error(error.message);
}
export async function actualizarConfigEjes(id: string, patch: { nombre?: string; descripcion?: string | null }): Promise<void> {
  const next: Record<string, unknown> = {};
  if (patch.nombre != null) next.nombre = patch.nombre.trim();
  if (patch.descripcion !== undefined) next.descripcion = patch.descripcion?.trim() || null;
  if (!Object.keys(next).length) return;
  const { error } = await supabase.from("tc_config_ejes").update(next).eq("id", id);
  if (error) throw new Error(error.message);
}
export async function desactivarConfigEjes(id: string): Promise<void> {
  const { error } = await supabase.from("tc_config_ejes").update({ activo: false }).eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Umbrales de profundidad por empresa ──────────────────────

/*
 * Los mínimos de la empresa, para la ficha del vehículo. Se guardan mientras
 * dure la sesión —la ficha los pide dos y tres veces por vehículo— y se tiran
 * en cuanto alguien toca la pantalla de umbrales.
 *
 * Si no se pueden leer, la ficha no se queda sin abrir: juzga con el mínimo de
 * la llanta, que es lo que hacía antes.
 */
const minimosPorEmpresa = new Map<string, Promise<MinimosDeEmpresa>>();

export function leerMinimosDeEmpresa(empresaId: string): Promise<MinimosDeEmpresa> {
  const guardado = minimosPorEmpresa.get(empresaId);
  if (guardado) return guardado;
  const pedido = (async (): Promise<MinimosDeEmpresa> => {
    const [general, medidas] = await Promise.all([
      supabase.from("tc_config_umbrales").select("profundidad_minima_mm").eq("empresa_id", empresaId).maybeSingle(),
      supabase.from("tc_config_umbrales_medida").select("medida, profundidad_minima_mm").eq("empresa_id", empresaId),
    ]);
    if (general.error || medidas.error) throw new Error((general.error ?? medidas.error)!.message);
    const porMedida: Record<string, number> = {};
    for (const m of medidas.data ?? []) {
      if (m.medida && m.profundidad_minima_mm != null) porMedida[claveDeMedida(m.medida as string)] = Number(m.profundidad_minima_mm);
    }
    const minimo = general.data?.profundidad_minima_mm;
    return { empresa: minimo != null ? Number(minimo) : null, porMedida };
  })().catch(() => {
    minimosPorEmpresa.delete(empresaId);
    return SIN_MINIMOS;
  });
  minimosPorEmpresa.set(empresaId, pedido);
  return pedido;
}

export async function obtenerUmbralesEmpresa(empresaId: string): Promise<UmbralesEmpresa | null> {
  const { data, error } = await supabase.from("tc_config_umbrales").select("*").eq("empresa_id", empresaId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as UmbralesEmpresa) ?? null;
}

/** Umbral de desgaste irregular (diferencia entre bandas) de una empresa,
 *  con la misma regla que la APK: sin configuración → 2,0 mm; configurado a
 *  vacío → sin aviso. Si falla la lectura, sin aviso (nunca inventarlo). */
export async function umbralDesgasteIrregular(empresaId: string): Promise<number | null> {
  try {
    const u = await obtenerUmbralesEmpresa(empresaId);
    if (!u || u.desgaste_irregular_delta_mm === undefined) return 2.0;
    return u.desgaste_irregular_delta_mm == null ? null : Number(u.desgaste_irregular_delta_mm);
  } catch {
    return null;
  }
}

export async function guardarUmbralesEmpresa(empresaId: string, patch: {
  profundidad_minima_mm: number; profundidad_aviso_mm: number; presion_tolerancia_bar: number;
  medicion_doble?: boolean; desgaste_irregular_delta_mm?: number | null;
}): Promise<void> {
  const { error } = await supabase.from("tc_config_umbrales")
    .upsert({ empresa_id: empresaId, ...patch, updated_at: new Date().toISOString() }, { onConflict: "empresa_id" });
  if (error) throw new Error(error.message);
  minimosPorEmpresa.delete(empresaId);
}

// Overrides de umbrales por medida dentro de una empresa
export async function listarUmbralesMedida(empresaId: string): Promise<UmbralMedida[]> {
  const { data, error } = await supabase.from("tc_config_umbrales_medida").select("*").eq("empresa_id", empresaId).order("medida");
  if (error) throw new Error(error.message);
  return (data ?? []) as UmbralMedida[];
}

export async function guardarUmbralMedida(empresaId: string, medida: string, patch: {
  profundidad_minima_mm: number; profundidad_aviso_mm: number;
}): Promise<void> {
  const { error } = await supabase.from("tc_config_umbrales_medida")
    .upsert({ empresa_id: empresaId, medida, ...patch, updated_at: new Date().toISOString() }, { onConflict: "empresa_id,medida" });
  if (error) throw new Error(error.message);
  minimosPorEmpresa.delete(empresaId);
}

export async function eliminarUmbralMedida(empresaId: string, medida: string): Promise<void> {
  const { error } = await supabase.from("tc_config_umbrales_medida").delete().eq("empresa_id", empresaId).eq("medida", medida);
  if (error) throw new Error(error.message);
  minimosPorEmpresa.delete(empresaId);
}

// ── Política de identificación (genérico / identificado / mixto) ─────────────
// Sin fila guardada la empresa es 'generico', que es como se ha comportado
// siempre el sistema. La resuelve el servidor en cada montaje
// (tc_identificacion_resuelve), no la app.
export async function obtenerIdentificacionEmpresa(empresaId: string): Promise<ConfigIdentificacion | null> {
  const { data, error } = await supabase.from("tc_config_identificacion").select("*").eq("empresa_id", empresaId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as ConfigIdentificacion) ?? null;
}

export async function guardarIdentificacionEmpresa(empresaId: string, patch: {
  modo: ModoIdentificacion; exigir_identidad: boolean;
}): Promise<void> {
  const { error } = await supabase.from("tc_config_identificacion")
    .upsert({ empresa_id: empresaId, ...patch, updated_at: new Date().toISOString() }, { onConflict: "empresa_id" });
  if (error) throw new Error(error.message);
}

export async function listarIdentificacionMedida(empresaId: string): Promise<IdentificacionMedida[]> {
  const { data, error } = await supabase.from("tc_config_identificacion_medida")
    .select("*").eq("empresa_id", empresaId).order("medida");
  if (error) throw new Error(error.message);
  return (data ?? []) as IdentificacionMedida[];
}

export async function guardarIdentificacionMedida(empresaId: string, medida: string, identificable: boolean): Promise<void> {
  const { error } = await supabase.from("tc_config_identificacion_medida")
    .upsert({ empresa_id: empresaId, medida, identificable, updated_at: new Date().toISOString() },
            { onConflict: "empresa_id,medida" });
  if (error) throw new Error(error.message);
}

export async function eliminarIdentificacionMedida(empresaId: string, medida: string): Promise<void> {
  const { error } = await supabase.from("tc_config_identificacion_medida")
    .delete().eq("empresa_id", empresaId).eq("medida", medida);
  if (error) throw new Error(error.message);
}

// Neumáticos que la política dice que deberían llevar identidad y no la
// llevan. En modo genérico la lista sale vacía: nadie tiene nada pendiente.
export async function pendientesIdentificar(empresaId: string): Promise<PendienteIdentificar[]> {
  const { data, error } = await supabase.rpc("tc_pendientes_identificar", { p_empresa: empresaId });
  if (error) throw new Error(error.message);
  return (data ?? []) as PendienteIdentificar[];
}

// ── Almacén de usados ───────────────────────────────────────────────────────
// Gomas concretas que están en el almacén, con su identidad y sus milímetros.
// Vienen ordenadas por dibujo restante: la que mejor casa con un eje, primero.
export async function listarUsadosAlmacen(empresaId: string): Promise<UsadoEnAlmacen[]> {
  const { data, error } = await supabase.rpc("tc_almacen_usados", { p_empresa: empresaId });
  if (error) throw new Error(error.message);
  return (data ?? []) as UsadoEnAlmacen[];
}

export async function resumenUsadosAlmacen(empresaId: string): Promise<ResumenAlmacenUsados | null> {
  const { data, error } = await supabase.rpc("tc_almacen_usados_resumen", { p_empresa: empresaId });
  if (error) throw new Error(error.message);
  const filas = (data ?? []) as ResumenAlmacenUsados[];
  return filas[0] ?? null;
}

/** Resultado de tc_migrar_usados_a_fichas (Decisión 1: poner a cero los
 *  apuntes viejos del doble conteo de usados). Con simular=true no escribe. */
export interface ResultadoRegularizacionUsados {
  simulacion?: boolean;
  fichas_en_almacen?: number;
  saldo_usado_stock?: number;
  se_regularizarian?: number;
  saldo_anterior?: number;
  asientos?: number;
  error?: string;
}

/** Regulariza el inventario de usados de una empresa. El RPC exige sesión de
 *  admin/superadmin (por eso NO se puede lanzar desde el SQL Editor, donde no
 *  hay usuario): este es el camino, desde el panel. */
export async function migrarUsadosAFichas(empresaId: string, simular = true): Promise<ResultadoRegularizacionUsados> {
  const { data, error } = await supabase.rpc("tc_migrar_usados_a_fichas", { p_empresa: empresaId, p_simular: simular });
  if (error) throw new Error(error.message);
  return (data ?? {}) as ResultadoRegularizacionUsados;
}

// Reescultura de una goma YA DESMONTADA. Para las montadas está el plan de
// trabajo, que las reesculpe en el camión sin sacarlas del vehículo.
export async function reesculturarEnAlmacen(neumaticoId: string, profundidadMm: number, obs?: string): Promise<void> {
  const { error } = await supabase.rpc("tc_reesculturar_en_almacen", {
    p_neumatico: neumaticoId, p_profundidad_mm: profundidadMm, p_obs: obs ?? null,
  });
  if (error) throw new Error(error.message);
}

// Cuántos neumáticos activos de la empresa llevan identidad de verdad. Es la
// medida de cobertura real: control_individual sin RFID ni serie no sirve.
export async function coberturaIdentificacion(empresaId: string): Promise<{ total: number; conIdentidad: number }> {
  const base = supabase.from("tc_neumaticos").select("*", { count: "exact", head: true })
    .eq("empresa_id", empresaId).eq("activo", true);
  const [{ count: total, error: e1 }, { count: conIdentidad, error: e2 }] = await Promise.all([
    base,
    supabase.from("tc_neumaticos").select("*", { count: "exact", head: true })
      .eq("empresa_id", empresaId).eq("activo", true).or("rfid_epc.not.is.null,numero_serie.not.is.null"),
  ]);
  if (e1) throw new Error(e1.message);
  if (e2) throw new Error(e2.message);
  return { total: total ?? 0, conIdentidad: conIdentidad ?? 0 };
}

// Categoría de una medida del catálogo (turismo/4x4/furgoneta/camion/otros)
export async function actualizarMedidaCategoria(medidaId: string, categoria: string | null): Promise<void> {
  const { error } = await supabase.from("tc_cat_medidas_neumatico").update({ categoria }).eq("id", medidaId);
  if (error) throw new Error(error.message);
}

// Overrides de umbrales por categoría dentro de una empresa
export async function listarUmbralesCategoria(empresaId: string): Promise<UmbralCategoria[]> {
  const { data, error } = await supabase.from("tc_config_umbrales_categoria").select("*").eq("empresa_id", empresaId);
  if (error) throw new Error(error.message);
  return (data ?? []) as UmbralCategoria[];
}

export async function guardarUmbralCategoria(empresaId: string, categoria: string, patch: {
  profundidad_minima_mm: number; profundidad_aviso_mm: number;
}): Promise<void> {
  const { error } = await supabase.from("tc_config_umbrales_categoria")
    .upsert({ empresa_id: empresaId, categoria, ...patch, updated_at: new Date().toISOString() }, { onConflict: "empresa_id,categoria" });
  if (error) throw new Error(error.message);
}

export async function eliminarUmbralCategoria(empresaId: string, categoria: string): Promise<void> {
  const { error } = await supabase.from("tc_config_umbrales_categoria").delete().eq("empresa_id", empresaId).eq("categoria", categoria);
  if (error) throw new Error(error.message);
}

// ── Precios de referencia por medida (para ahorros) ──────────
export async function listarPreciosMedida(empresaId: string): Promise<PrecioMedida[]> {
  const { data, error } = await supabase.from("tc_precios_medida").select("*").eq("empresa_id", empresaId).order("medida");
  if (error) throw new Error(error.message);
  return (data ?? []) as PrecioMedida[];
}

export async function guardarPrecioMedida(empresaId: string, medida: string, patch: {
  precio_nuevo: number | null; precio_recauchutado: number | null;
}): Promise<void> {
  const { error } = await supabase.from("tc_precios_medida")
    .upsert({ empresa_id: empresaId, medida, ...patch, updated_at: new Date().toISOString() }, { onConflict: "empresa_id,medida" });
  if (error) throw new Error(error.message);
}

export async function eliminarPrecioMedida(empresaId: string, medida: string): Promise<void> {
  const { error } = await supabase.from("tc_precios_medida").delete().eq("empresa_id", empresaId).eq("medida", medida);
  if (error) throw new Error(error.message);
}

// Coste de una operación (material + mano de obra)
export async function actualizarCosteOperacion(id: string, patch: {
  coste_material: number | null; coste_mano_obra: number | null;
}): Promise<void> {
  const { error } = await supabase.from("operaciones_neumaticos").update(patch).eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Webfleet: credenciales por empresa (cliente) ─────────────
//
// Las credenciales son de ESCRITURA, no de lectura: se pueden guardar desde el
// panel, pero no se traen nunca al navegador. Antes se pedía `select("*")`, que
// incluye `password` y `apikey`, y las contraseñas de Webfleet del cliente
// acababan en memoria del front al abrir la pantalla de configuración.
//
// El backend no se ve afectado: lee la tabla con service_role para sincronizar.
const CAMPOS_WEBFLEET_VISIBLES = "empresa_id, account, username, base_url, activo";

/** Configuración de Webfleet SIN los secretos. Nunca devuelve password ni apikey. */
export async function obtenerWebfleetConfig(empresaId: string): Promise<WebfleetConfig | null> {
  const { data, error } = await supabase.from("tc_webfleet_config")
    .select(CAMPOS_WEBFLEET_VISIBLES).eq("empresa_id", empresaId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as WebfleetConfig) ?? null;
}

/** Lo que se puede escribir: la config visible, más los secretos (que no se leen). */
export type WebfleetConfigPatch = Partial<Omit<WebfleetConfig, "empresa_id">> & {
  password?: string | null;
  apikey?: string | null;
};

/**
 * Guarda la configuración. Los secretos son opcionales a propósito: si no
 * vienen en el patch, el upsert no los toca y conservan su valor. Así el panel
 * puede guardar «base_url» o desactivar la integración sin tener que conocer la
 * contraseña, que es justo lo que ya no puede leer.
 */
export async function guardarWebfleetConfig(empresaId: string, patch: WebfleetConfigPatch): Promise<void> {
  const { error } = await supabase.from("tc_webfleet_config")
    .upsert({ empresa_id: empresaId, ...patch, updated_at: new Date().toISOString() }, { onConflict: "empresa_id" });
  if (error) throw new Error(error.message);
}

// ── Webfleet: vehículos en base ─────────────────────────────────
const WF_API_BASE = import.meta.env.PROD ? "" : "http://localhost:4000";

// Cabecera de sesión para los endpoints del backend (protegidos con la
// sesión unificada de Supabase desde la fase 1 SaaS).
export async function authHeaders(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function listarEstadoWebfleet(): Promise<VehiculoWebfleetEstado[]> {
  const { data, error } = await supabase
    .from("tc_vehiculo_webfleet_estado")
    .select("*, delegacion:tc_delegaciones(id, nombre)");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as VehiculoWebfleetEstado[];
}

/**
 * Dónde está cada vehículo según el barrido de telemática del Hub.
 *
 * Es la tabla que llena «Vehículos en bases», y se lee directamente porque la
 * RLS ya la acota a las empresas que la sesión puede ver. Sirve para los
 * clientes de cualquier proveedor —Movertis incluido—, al revés que
 * `listarEstadoWebfleet`, que solo sabe de los de Webfleet.
 */
export async function listarPresenciaEnBases(): Promise<PresenciaEnBase[]> {
  const { data, error } = await supabase
    .from("tc_vehiculo_presencia_base")
    .select("vehiculo_id, estado, delegacion_id, es_su_base, posicion_at, entrada_base_at, lat, lng, velocidad_kmh, delegacion:tc_delegaciones(id, nombre)");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as PresenciaEnBase[];
}

/**
 * Dónde está UN vehículo, según las dos fuentes que hay.
 *
 * Se leen las dos porque son dos: el barrido del Hub vale para cualquier
 * proveedor y la sincronización Webfleet solo para los suyos. Van a mejor
 * esfuerzo —la ficha no se cae porque falte una— y quien decide cuál manda es
 * `ubicacionDeVehiculo`, no esta consulta.
 */
export async function ubicacionDeVehiculoBD(vehiculoId: string): Promise<{
  presencia?: PresenciaEnBase;
  webfleet?: VehiculoWebfleetEstado;
}> {
  const [pres, wf] = await Promise.all([
    supabase
      .from("tc_vehiculo_presencia_base")
      .select("vehiculo_id, estado, delegacion_id, es_su_base, posicion_at, entrada_base_at, lat, lng, velocidad_kmh, delegacion:tc_delegaciones(id, nombre)")
      .eq("vehiculo_id", vehiculoId)
      .maybeSingle(),
    supabase
      .from("tc_vehiculo_webfleet_estado")
      .select("*, delegacion:tc_delegaciones(id, nombre)")
      .eq("vehiculo_id", vehiculoId)
      .maybeSingle(),
  ]);
  return {
    presencia: (pres.data ?? undefined) as unknown as PresenciaEnBase | undefined,
    webfleet: (wf.data ?? undefined) as unknown as VehiculoWebfleetEstado | undefined,
  };
}

// Lanza un ciclo de sincronización en el backend y devuelve nº actualizados.
/** De dónde salen hoy las credenciales de Webfleet de un cliente. */
export type OrigenCredencialesWebfleet = "secretos" | "tabla" | "globales" | "ninguno";

export type EstadoWebfleet = {
  origen: OrigenCredencialesWebfleet;
  configurado: boolean;
  /** Presentes solo si se pidió probar la conexión. */
  probado?: boolean;
  ok?: boolean;
  mensaje?: string;
  vehiculos?: number;
};

/**
 * Estado de la integración Webfleet de un cliente.
 *
 * Lo pregunta al backend en vez de deducirlo de la tabla, porque desde que las
 * credenciales pueden vivir en el gestor de secretos la tabla ya no cuenta toda
 * la verdad: un cliente migrado, con la tabla vacía, funciona perfectamente.
 *
 * Nunca devuelve credenciales, solo su procedencia. Con `probar` hace una
 * llamada real a Webfleet.
 */
export async function obtenerEstadoWebfleet(empresaId: string, probar = false): Promise<EstadoWebfleet> {
  const qs = new URLSearchParams({ empresa: empresaId });
  if (probar) qs.set("probar", "1");
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/webfleet/estado?${qs}`, {
    headers: await authHeaders(),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()) as EstadoWebfleet;
}

export async function sincronizarWebfleet(): Promise<{ actualizados?: number; error?: string }> {
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/webfleet/sync`, {
    method: "POST",
    headers: await authHeaders(),
  });
  try { return await r.json(); } catch { return { error: `HTTP ${r.status}` }; }
}

// Estado de revisión (periodicidad) por vehículo.
export async function listarRevisionEstado(): Promise<RevisionEstado[]> {
  const { data, error } = await supabase.rpc("tc_revision_estado");
  if (error) throw new Error(error.message);
  return (data ?? []) as RevisionEstado[];
}

/**
 * La base todavía no tiene una función que el panel ya usa: falta aplicar su
 * migración en Supabase. Va como error con nombre para que la pantalla pueda
 * decir QUÉ falta, en vez de enseñar el mensaje de PostgREST.
 */
export class FaltaMigracion extends Error {
  readonly migracion: string;
  constructor(migracion: string) {
    super(`Falta aplicar la migración ${migracion} en Supabase`);
    this.name = "FaltaMigracion";
    this.migracion = migracion;
  }
}

/**
 * En cuántas semanas pasó cada vehículo de la empresa por el CheckPoint
 * (`tc_checkpoint_frecuencia`). Solo trae los que han pasado alguna vez en la
 * ventana: una empresa sin arco devuelve un mapa vacío.
 */
export async function frecuenciaCheckpoint(empresaId: string): Promise<Map<string, PasoCheckpoint>> {
  // A páginas de mil, que es donde corta el servidor: una flota con más de
  // mil vehículos pasando por el arco llegaría recortada SIN error, y los que
  // faltaran saldrían como «no ha pasado». El tope de páginas es solo para no
  // dar vueltas si el servidor dejara de respetar el rango.
  const filas: unknown[] = [];
  for (let desde = 0; desde < 20_000; desde += 1000) {
    const { data, error } = await supabase.rpc("tc_checkpoint_frecuencia", {
      p_empresa: empresaId, p_semanas: SEMANAS_CHECKPOINT,
    }).order("vehiculo_id").range(desde, desde + 999);
    if (error) {
      // PGRST202: PostgREST no encuentra la función. 42883: Postgres tampoco.
      if (error.code === "PGRST202" || error.code === "42883") {
        throw new FaltaMigracion("tyrecontrol_checkpoint_frecuencia.sql");
      }
      throw new Error(error.message);
    }
    const pagina = (data ?? []) as unknown[];
    filas.push(...pagina);
    if (pagina.length < 1000) break;
  }
  return pasosDesdeFilas(filas);
}

export async function listarRevisionFlags(): Promise<RevisionFlag[]> {
  const { data, error } = await supabase.from("tc_vehiculo_revision_flag").select("*");
  if (error) throw new Error(error.message);
  return (data ?? []) as RevisionFlag[];
}

export async function guardarRevisionFlag(vehiculoId: string, empresaId: string, patch: Partial<Omit<RevisionFlag, "vehiculo_id" | "empresa_id">>): Promise<void> {
  const { error } = await supabase.from("tc_vehiculo_revision_flag")
    .upsert({ vehiculo_id: vehiculoId, empresa_id: empresaId, ...patch, updated_at: new Date().toISOString() }, { onConflict: "vehiculo_id" });
  if (error) throw new Error(error.message);
}

// ── Planificación de revisiones periódicas (mantenimiento) ──────
const COLS_PLAN = [
  "empresa_id", "vehiculo_id", "operacion_id", "nombre", "descripcion",
  "frecuencia_dias", "frecuencia_meses", "frecuencia_km", "frecuencia_horas", "fecha_fija",
  "ultima_fecha", "ultima_km", "ultima_horas", "proxima_fecha", "proxima_km", "proxima_horas",
  "ajuste_manual", "margen_aviso_dias", "prioridad_manual", "estado_manual",
  "delegacion_id", "tecnico_id", "observaciones", "activo",
] as const;

export async function listarOperacionesMantenimiento(): Promise<OperacionMantenimiento[]> {
  const { data, error } = await supabase.from("tc_operaciones_mantenimiento").select("*").eq("activo", true).order("orden");
  if (error) throw new Error(error.message);
  return (data ?? []) as OperacionMantenimiento[];
}

export async function listarPlanesMantenimiento(vehiculoId?: string): Promise<PlanMantenimiento[]> {
  let q = supabase.from("tc_planes_mantenimiento").select("*, operacion:tc_operaciones_mantenimiento(*)").eq("activo", true);
  if (vehiculoId) q = q.eq("vehiculo_id", vehiculoId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as PlanMantenimiento[];
}

export async function listarPlanEstado(): Promise<PlanEstado[]> {
  const { data, error } = await supabase.rpc("tc_plan_estado");
  if (error) throw new Error(error.message);
  return (data ?? []) as PlanEstado[];
}

// ── Presiones objetivo (para incidencias de presión) ───────────
export interface PresionObjetivo {
  id: string;
  empresa_id?: string | null;
  tipo_vehiculo_id?: string | null;
  vehiculo_id?: string | null;
  eje?: number | null;
  presion_objetivo_bar: number;
  margen_bar: number;
}

export async function listarPresionesObjetivo(): Promise<PresionObjetivo[]> {
  const { data, error } = await supabase
    .from("tc_presiones_objetivo")
    .select("*")
    .order("tipo_vehiculo_id")
    .order("eje", { nullsFirst: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as PresionObjetivo[];
}

export async function guardarPresionObjetivo(input: {
  tipo_vehiculo_id?: string | null;
  vehiculo_id?: string | null;
  eje?: number | null;
  presion_objetivo_bar: number;
  margen_bar?: number;
  empresa_id?: string | null;
}): Promise<void> {
  const { error } = await supabase.from("tc_presiones_objetivo").insert({
    tipo_vehiculo_id: input.tipo_vehiculo_id ?? null,
    vehiculo_id: input.vehiculo_id ?? null,
    eje: input.eje ?? null,
    presion_objetivo_bar: input.presion_objetivo_bar,
    margen_bar: input.margen_bar ?? 0.5,
    empresa_id: input.empresa_id ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function eliminarPresionObjetivo(id: string): Promise<void> {
  const { error } = await supabase.from("tc_presiones_objetivo").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

export async function guardarPlanMantenimiento(plan: Partial<PlanMantenimientoInput> & { id?: string }): Promise<void> {
  const payload = pick(plan as any, COLS_PLAN);
  const { error } = plan.id
    ? await supabase.from("tc_planes_mantenimiento").update({ ...payload, updated_at: new Date().toISOString() }).eq("id", plan.id)
    : await supabase.from("tc_planes_mantenimiento").insert(payload);
  if (error) throw new Error(error.message);
}

export async function eliminarPlanMantenimiento(id: string): Promise<void> {
  const { error } = await supabase.from("tc_planes_mantenimiento").update({ activo: false, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(error.message);
}

// Acción masiva sobre varios planes (asignar técnico, activar/desactivar…).
export async function actualizarPlanesMasivo(ids: string[], patch: { tecnico_id?: string | null; activo?: boolean; delegacion_id?: string | null }): Promise<void> {
  if (ids.length === 0) return;
  const { error } = await supabase.from("tc_planes_mantenimiento").update({ ...patch, updated_at: new Date().toISOString() }).in("id", ids);
  if (error) throw new Error(error.message);
}

// Registra una revisión realizada y actualiza el plan (última fecha/km/horas;
// se recalcula la próxima quitando el ajuste manual).
export async function registrarMantenimiento(input: {
  plan: PlanMantenimiento;
  fecha: string; tecnicoId?: string | null; km?: number | null; horas?: number | null;
  resultado?: string | null; observaciones?: string | null;
}): Promise<void> {
  const { plan } = input;
  const ins = await supabase.from("tc_mantenimiento_realizadas").insert({
    empresa_id: plan.empresa_id, vehiculo_id: plan.vehiculo_id, plan_id: plan.id, operacion_id: plan.operacion_id,
    fecha: input.fecha, tecnico_id: input.tecnicoId ?? null, km: input.km ?? null, horas: input.horas ?? null,
    resultado: input.resultado ?? null, observaciones: input.observaciones ?? null,
  });
  if (ins.error) throw new Error(ins.error.message);
  const upd = await supabase.from("tc_planes_mantenimiento").update({
    ultima_fecha: input.fecha, ultima_km: input.km ?? plan.ultima_km, ultima_horas: input.horas ?? plan.ultima_horas,
    ajuste_manual: false, estado_manual: null, updated_at: new Date().toISOString(),
  }).eq("id", plan.id);
  if (upd.error) throw new Error(upd.error.message);
}

// ── Plantillas de mantenimiento ────────────────────────────────
export async function listarPlantillas(): Promise<PlantillaMantenimiento[]> {
  const { data, error } = await supabase.from("tc_plantillas_mantenimiento")
    .select("*, items:tc_plantilla_items(*, operacion:tc_operaciones_mantenimiento(*))").eq("activo", true).order("nombre");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as PlantillaMantenimiento[];
}

export async function guardarPlantilla(p: { id?: string; nombre: string; descripcion?: string | null; tipo_vehiculo_id?: string | null }): Promise<string> {
  if (p.id) {
    const { error } = await supabase.from("tc_plantillas_mantenimiento").update({ nombre: p.nombre, descripcion: p.descripcion ?? null, tipo_vehiculo_id: p.tipo_vehiculo_id ?? null }).eq("id", p.id);
    if (error) throw new Error(error.message);
    return p.id;
  }
  const { data, error } = await supabase.from("tc_plantillas_mantenimiento").insert({ nombre: p.nombre, descripcion: p.descripcion ?? null, tipo_vehiculo_id: p.tipo_vehiculo_id ?? null }).select("id").single();
  if (error) throw new Error(error.message);
  return (data as any).id;
}

export async function eliminarPlantilla(id: string): Promise<void> {
  const { error } = await supabase.from("tc_plantillas_mantenimiento").update({ activo: false }).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function guardarPlantillaItem(item: PlantillaItem & { plantilla_id: string }): Promise<void> {
  const payload = {
    plantilla_id: item.plantilla_id, operacion_id: item.operacion_id, nombre: item.nombre ?? null,
    frecuencia_dias: item.frecuencia_dias ?? null, frecuencia_meses: item.frecuencia_meses ?? null,
    frecuencia_km: item.frecuencia_km ?? null, frecuencia_horas: item.frecuencia_horas ?? null,
    margen_aviso_dias: item.margen_aviso_dias ?? 15, tiempo_estimado_min: item.tiempo_estimado_min ?? null,
  };
  const { error } = item.id
    ? await supabase.from("tc_plantilla_items").update(payload).eq("id", item.id)
    : await supabase.from("tc_plantilla_items").insert(payload);
  if (error) throw new Error(error.message);
}

export async function eliminarPlantillaItem(id: string): Promise<void> {
  const { error } = await supabase.from("tc_plantilla_items").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

// Aplica una plantilla a varios vehículos (crea los planes). Devuelve nº creados.
export async function aplicarPlantilla(plantillaId: string, vehiculoIds: string[]): Promise<number> {
  const { data, error } = await supabase.rpc("tc_aplicar_plantilla", { p_plantilla: plantillaId, p_vehiculos: vehiculoIds });
  if (error) throw new Error(error.message);
  return (data as number) ?? 0;
}

// ── Lotes de revisión (visitas conjuntas) ──────────────────────
export async function listarLotes(filtros?: { empresaId?: string }): Promise<LoteRevision[]> {
  let q = supabase.from("tc_lotes_revision")
    .select("*, empresa:tc_empresas(*), delegacion:tc_delegaciones(*)")
    .order("fecha_prevista", { ascending: false, nullsFirst: false });
  // Opcional, como en `listarVehiculos`: quien no lo pasa recibe lo de siempre.
  if (filtros?.empresaId) q = q.eq("empresa_id", filtros.empresaId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as LoteRevision[];
}

export async function crearLote(input: {
  empresa_id: string; delegacion_id?: string | null; fecha_prevista?: string | null; hora_prevista?: string | null;
  tecnico_id?: string | null; observaciones?: string | null;
  vehiculos: { vehiculo_id: string; plan_id?: string | null }[];
}): Promise<string> {
  const ins = await supabase.from("tc_lotes_revision").insert({
    empresa_id: input.empresa_id, delegacion_id: input.delegacion_id ?? null, fecha_prevista: input.fecha_prevista ?? null,
    hora_prevista: input.hora_prevista ?? null, tecnico_id: input.tecnico_id ?? null, estado: "planificado",
    observaciones: input.observaciones ?? null,
  }).select("id").single();
  if (ins.error) throw new Error(ins.error.message);
  const loteId = (ins.data as any).id as string;
  if (input.vehiculos.length > 0) {
    const filas = input.vehiculos.map((v, i) => ({ lote_id: loteId, vehiculo_id: v.vehiculo_id, plan_id: v.plan_id ?? null, orden: i }));
    const { error } = await supabase.from("tc_lote_vehiculos").insert(filas);
    if (error) throw new Error(error.message);
  }
  return loteId;
}

export async function listarLoteVehiculos(loteId: string): Promise<LoteVehiculo[]> {
  const { data, error } = await supabase.from("tc_lote_vehiculos")
    .select("*, vehiculo:tc_vehiculos(*)").eq("lote_id", loteId).order("orden");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as LoteVehiculo[];
}

export async function actualizarLoteVehiculoEstado(loteId: string, vehiculoId: string, estado: LoteVehiculo["estado"]): Promise<void> {
  const { error } = await supabase.from("tc_lote_vehiculos").update({ estado }).eq("lote_id", loteId).eq("vehiculo_id", vehiculoId);
  if (error) throw new Error(error.message);
}

export async function quitarLoteVehiculo(loteId: string, vehiculoId: string): Promise<void> {
  const { error } = await supabase.from("tc_lote_vehiculos").delete().eq("lote_id", loteId).eq("vehiculo_id", vehiculoId);
  if (error) throw new Error(error.message);
}

export async function actualizarLote(id: string, patch: Partial<Pick<LoteRevision, "fecha_prevista" | "hora_prevista" | "tecnico_id" | "estado" | "observaciones">>): Promise<void> {
  const { error } = await supabase.from("tc_lotes_revision").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function finalizarLote(id: string): Promise<void> {
  const { error } = await supabase.rpc("tc_finalizar_lote", { p_lote: id });
  if (error) throw new Error(error.message);
}

export async function listarMantenimientoRealizadas(vehiculoId: string): Promise<MantenimientoRealizada[]> {
  const { data, error } = await supabase.from("tc_mantenimiento_realizadas")
    .select("*, operacion:tc_operaciones_mantenimiento(*)").eq("vehiculo_id", vehiculoId).order("fecha", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as MantenimientoRealizada[];
}

// Alertas internas de "vehículos en base".
export async function listarAlertasWebfleet(soloNoLeidas = true, limite = 50): Promise<WebfleetAlerta[]> {
  let q = supabase.from("tc_webfleet_alertas").select("*").order("created_at", { ascending: false }).limit(limite);
  if (soloNoLeidas) q = q.eq("leida", false);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as WebfleetAlerta[];
}

export async function marcarAlertaLeida(id: string): Promise<void> {
  const { error } = await supabase.from("tc_webfleet_alertas").update({ leida: true }).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function marcarAlertasLeidas(): Promise<void> {
  const { error } = await supabase.from("tc_webfleet_alertas").update({ leida: true }).eq("leida", false);
  if (error) throw new Error(error.message);
}

export async function obtenerWebfleetSyncConfig(): Promise<WebfleetSyncConfig | null> {
  const { data, error } = await supabase.from("tc_webfleet_sync_config").select("*").eq("id", 1).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as WebfleetSyncConfig) ?? null;
}

export async function guardarWebfleetSyncConfig(patch: Partial<Omit<WebfleetSyncConfig, "id">>): Promise<void> {
  const { error } = await supabase.from("tc_webfleet_sync_config")
    .upsert({ id: 1, ...patch, updated_at: new Date().toISOString() }, { onConflict: "id" });
  if (error) throw new Error(error.message);
}

// Imagen de chasis asociada a la configuración de ejes: se sube una vez al
// catálogo y la heredan todos los vehículos con esa configuración (la imagen
// propia del tipo de vehículo, si existe, tiene prioridad).
export async function subirImagenConfigEjes(configId: string, file: File): Promise<string> {
  const extension = file.name.split(".").pop() || "png";
  const ruta = `config-ejes/${configId}/${Date.now()}.${extension}`;
  const { error } = await supabase.storage.from("tc-chasis").upload(ruta, file, { upsert: true });
  if (error) throw new Error(error.message);
  return supabase.storage.from("tc-chasis").getPublicUrl(ruta).data.publicUrl;
}

/**
 * Crea las posiciones de neumático que le falten a un tipo, calculadas a
 * partir de su configuración de ejes. Va por el servidor porque escribir en
 * el catálogo de posiciones exige super-admin, y así funciona para cualquier
 * usuario del panel. Idempotente: no duplica ni borra nada.
 */
export async function generarPosicionesDeTipo(
  tipoId: string,
  opciones: { corregir?: boolean } = {},
): Promise<{ creadas: number; total: number; desactivadas: number; bloqueadas: string[] }> {
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/tipos/${tipoId}/generar-posiciones`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await tokenSesion()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ corregir: opciones.corregir === true }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || "Error generando las posiciones");
  return j as any;
}

/** Si el plano de un tipo cuadra con su configuración de ejes. Solo lee. */
export interface CotejoPlano {
  configuracion: string | null;
  valida: boolean;
  faltan: string[];
  sobran: string[];
  ruedasEsperadas: number;
  ruedasActuales: number;
  cuadra: boolean;
}

export async function cotejarPlanoDeTipo(tipoId: string): Promise<CotejoPlano> {
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/tipos/${tipoId}/plano`, {
    headers: { Authorization: `Bearer ${await tokenSesion()}` },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || "Error comprobando el plano");
  return j as CotejoPlano;
}

export async function actualizarImagenConfigEjes(configId: string, url: string | null): Promise<void> {
  const { error } = await supabase.from("tc_config_ejes").update({ imagen_chasis_url: url }).eq("id", configId);
  if (error) throw new Error(error.message);
}

// ── Imagen de chasis por configuración + MARCA ───────────────
// Un 2x4 de MAN no se dibuja igual que uno de Volvo. Si la marca no tiene
// imagen propia se hereda la genérica de la configuración.
export interface ImagenConfigMarca {
  config_ejes_id: string; marca_id: string; imagen_chasis_url: string | null;
}

export async function listarImagenesConfigMarca(configId?: string): Promise<ImagenConfigMarca[]> {
  let q = supabase.from("tc_config_ejes_marca").select("config_ejes_id, marca_id, imagen_chasis_url");
  if (configId) q = q.eq("config_ejes_id", configId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as ImagenConfigMarca[];
}

export async function subirImagenConfigMarca(configId: string, marcaId: string, file: File): Promise<string> {
  const extension = file.name.split(".").pop() || "png";
  const ruta = `config-ejes/${configId}/marca-${marcaId}-${Date.now()}.${extension}`;
  const { error } = await supabase.storage.from("tc-chasis").upload(ruta, file, { upsert: true });
  if (error) throw new Error(error.message);
  return supabase.storage.from("tc-chasis").getPublicUrl(ruta).data.publicUrl;
}

/** Normaliza para comparar marcas: sin acentos, sin mayúsculas ni espacios de más. */
const normMarca = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();

/**
 * Imagen de chasis específica de la marca de un vehículo para su
 * configuración. Devuelve null si esa marca no tiene una propia: entonces
 * el plano usa la genérica de la configuración.
 *
 * La mayoría de vehículos guardan la marca como texto suelto y no enlazada
 * al catálogo, así que se empareja por nombre normalizado si no hay marca_id.
 */
export async function imagenChasisDeMarca(
  configId?: string | null, marcaId?: string | null, marcaNombre?: string | null,
): Promise<string | null> {
  if (!configId) return null;

  let id = marcaId ?? null;
  if (!id && marcaNombre?.trim()) {
    const { data } = await supabase.from("tc_cat_marcas_vehiculo").select("id, nombre").eq("activo", true);
    const objetivo = normMarca(marcaNombre);
    id = ((data ?? []) as any[]).find((m) => normMarca(m.nombre) === objetivo)?.id ?? null;
  }
  if (!id) return null;

  const { data } = await supabase.from("tc_config_ejes_marca")
    .select("imagen_chasis_url").eq("config_ejes_id", configId).eq("marca_id", id).limit(1);
  return ((data ?? []) as any[])[0]?.imagen_chasis_url ?? null;
}

export async function guardarImagenConfigMarca(configId: string, marcaId: string, url: string | null): Promise<void> {
  const { error } = await supabase.from("tc_config_ejes_marca")
    .upsert({ config_ejes_id: configId, marca_id: marcaId, imagen_chasis_url: url, updated_at: new Date().toISOString() },
            { onConflict: "config_ejes_id,marca_id" });
  if (error) throw new Error(error.message);
}

// ── Tipos de llanta (catálogo editable: material + medida) ───
export async function listarTiposLlanta(): Promise<TipoLlanta[]> {
  const { data, error } = await supabase.from("tc_tipos_llanta").select("*").eq("activo", true).order("orden");
  if (error) throw new Error(error.message);
  return (data ?? []) as TipoLlanta[];
}
export async function crearTipoLlanta(l: {
  material: string; medida: string;
  agujeros?: number | null; centrado?: string | null; tapacubo?: boolean;
}): Promise<void> {
  const { error } = await supabase.from("tc_tipos_llanta").insert({
    material: l.material.trim(),
    medida: l.medida.trim(),
    agujeros: l.agujeros ?? null,
    centrado: l.centrado || null,
    tapacubo: l.tapacubo ?? false,
  });
  if (error) throw new Error(error.message);
}
/** La fila de la combinación elegida por pasos (la base la crea si no existe). Ver utils/llanta.ts. */
export async function llantaPorPasos(p: {
  material: string; medida: string; tapacubo: boolean | null; centrado: string | null; agujeros: number | null;
}): Promise<string> {
  const { data, error } = await supabase.rpc("tc_llanta_por_pasos", {
    p_material: p.material, p_medida: p.medida, p_tapacubo: p.tapacubo ?? false,
    p_centrado: p.centrado, p_agujeros: p.agujeros,
  });
  if (error) throw new Error(error.message);
  return data as string;
}
export async function desactivarTipoLlanta(id: string): Promise<void> {
  const { error } = await supabase.from("tc_tipos_llanta").update({ activo: false }).eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Desglose por eje de un vehículo ──────────────────────────
export async function listarEjesVehiculo(vehiculoId: string): Promise<VehiculoEje[]> {
  const { data, error } = await supabase.from("tc_vehiculo_ejes")
    .select("eje, ruedas, medida_id, tipo_llanta_id, sensor_presion").eq("vehiculo_id", vehiculoId).order("eje");
  if (error) throw new Error(error.message);
  return (data ?? []) as VehiculoEje[];
}
export async function guardarEjesVehiculo(vehiculoId: string, ejes: VehiculoEje[]): Promise<void> {
  const { error } = await supabase.rpc("tc_set_vehiculo_ejes", { p_vehiculo: vehiculoId, p_ejes: ejes });
  if (error) throw new Error(error.message);
}

export async function listarIndicesCarga(): Promise<IndiceCarga[]> {
  const { data, error } = await supabase.from("tc_cat_indices_carga").select("*").eq("activo", true).order("valor");
  if (error) throw new Error(error.message);
  return (data ?? []) as IndiceCarga[];
}
export async function crearIndiceCarga(valor: string, kg?: number | null): Promise<void> {
  const fila: Record<string, unknown> = { valor: valor.trim() };
  if (kg != null) fila.kg = kg;
  const { error } = await supabase.from("tc_cat_indices_carga").insert(fila);
  if (error) throw new Error(error.message);
}
export async function actualizarKgIndiceCarga(id: string, kg: number | null): Promise<void> {
  const { error } = await supabase.from("tc_cat_indices_carga").update({ kg }).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function listarIndicesVelocidad(): Promise<IndiceVelocidad[]> {
  const { data, error } = await supabase.from("tc_cat_indices_velocidad").select("*").eq("activo", true).order("valor");
  if (error) throw new Error(error.message);
  return (data ?? []) as IndiceVelocidad[];
}
export async function crearIndiceVelocidad(valor: string, kmh?: number | null): Promise<void> {
  const fila: Record<string, unknown> = { valor: valor.trim().toUpperCase() };
  if (kmh != null) fila.km_h = kmh;
  const { error } = await supabase.from("tc_cat_indices_velocidad").insert(fila);
  if (error) throw new Error(error.message);
}
export async function actualizarKmhVelocidad(id: string, kmh: number | null): Promise<void> {
  const { error } = await supabase.from("tc_cat_indices_velocidad").update({ km_h: kmh }).eq("id", id);
  if (error) throw new Error(error.message);
}

/**
 * Las combinaciones (medida + índices + velocidad) y en qué modelos está cada
 * una, para ver el catálogo vinculado en Configuración. Son cientos, no miles:
 * caben en una lectura.
 */
export async function leerCombinacionesYReferencias(): Promise<{
  combos: CombinacionCat[];
  refs: ReferenciaCat[];
}> {
  const [c, r] = await Promise.all([
    supabase.from("tyre_sizes")
      .select("id, medida_id, medida, indice_carga_simple, indice_carga_doble, codigo_velocidad")
      .eq("activo", true).limit(5000),
    supabase.from("tc_referencias_neumatico")
      .select("id, modelo_id, tyre_size_id, modelo:tc_cat_modelos_neumatico(id, nombre, marca:tc_cat_marcas_neumatico(nombre))")
      .eq("activo", true).limit(5000),
  ]);
  if (c.error) throw new Error(c.error.message);
  if (r.error) throw new Error(r.error.message);
  return { combos: (c.data ?? []) as never, refs: (r.data ?? []) as never };
}

/**
 * Escribe en el catálogo lo que falta de un Excel de fabricante (ver
 * `importarCatalogo.ts`). Por orden: marcas, índices, velocidades, medidas y
 * modelos, cada uno sin pisar lo que ya haya (`ignoreDuplicates`). Solo un
 * superadministrador puede escribir en estas tablas.
 */
export async function aplicarImportacionCatalogo(
  plan: PlanImportacion,
  tipo: "furgoneta" | "camion" | "turismo",
): Promise<{ marcas: number; indices: number; velocidades: number; medidas: number; modelos: number; oferta: number }> {
  const comprobar = (r: { error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); };

  if (plan.marcas.length) {
    comprobar(await supabase.from("tc_cat_marcas_neumatico")
      .upsert(plan.marcas.map((nombre) => ({ nombre, activo: true })), { onConflict: "nombre", ignoreDuplicates: true }));
  }
  if (plan.indices.length) {
    comprobar(await supabase.from("tc_cat_indices_carga")
      .upsert(plan.indices.map((valor) => ({ valor, kg: kgDeIndice(valor) })), { onConflict: "valor", ignoreDuplicates: true }));
  }
  if (plan.velocidades.length) {
    comprobar(await supabase.from("tc_cat_indices_velocidad")
      .upsert(plan.velocidades.map((valor) => ({ valor, km_h: kmhDeCodigo(valor) })), { onConflict: "valor", ignoreDuplicates: true }));
  }
  if (plan.medidas.length) {
    comprobar(await supabase.from("tc_cat_medidas_neumatico")
      .upsert(plan.medidas.map((valor) => ({ valor, activo: true, categoria: tipo, ...partesDeMedida(valor) })),
        { onConflict: "valor", ignoreDuplicates: true }));
  }
  if (plan.modelos.length) {
    // Los ids de las marcas, ya con las que se acaban de crear.
    const { data: marcas, error } = await supabase.from("tc_cat_marcas_neumatico").select("id, nombre");
    if (error) throw new Error(error.message);
    const id = new Map((marcas ?? []).map((m) => [String(m.nombre).toUpperCase(), m.id as string]));
    const filas = plan.modelos
      .filter((m) => id.has(m.marca.toUpperCase()))
      .map((m) => ({
        marca_id: id.get(m.marca.toUpperCase()), nombre: m.nombre, activo: true,
        tipo_vehiculo: tipo, aplicacion: m.temporada, eje_recomendado: m.eje, gama: m.gama ?? null,
      }));
    comprobar(await supabase.from("tc_cat_modelos_neumatico")
      .upsert(filas, { onConflict: "marca_id,nombre", ignoreDuplicates: true }));
  }
  // Nombre comercial de modelos que ya estaban sin él («RA18» → «Vantra LT»).
  // Solo donde estaba vacío: lo que alguien haya escrito a mano no se pisa.
  if (plan.gamas.length) {
    const { data: marcas, error } = await supabase.from("tc_cat_marcas_neumatico").select("id, nombre");
    if (error) throw new Error(error.message);
    const id = new Map((marcas ?? []).map((m) => [String(m.nombre).toUpperCase(), m.id as string]));
    for (const g of plan.gamas) {
      const marcaId = id.get(g.marca.toUpperCase());
      if (!marcaId) continue;
      comprobar(await supabase.from("tc_cat_modelos_neumatico").update({ gama: g.gama })
        .eq("marca_id", marcaId).eq("nombre", g.nombre).or("gama.is.null,gama.eq."));
    }
  }
  // La oferta del fabricante: cada fila con el id de su modelo y de su medida,
  // ya con los que se acaban de crear. Se escribe toda; la clave única de la
  // tabla hace que lo que ya estaba no se duplique.
  let oferta = 0;
  if (plan.oferta.length) {
    const [ma, mo, me] = await Promise.all([
      supabase.from("tc_cat_marcas_neumatico").select("id, nombre"),
      supabase.from("tc_cat_modelos_neumatico").select("id, marca_id, nombre").limit(5000),
      supabase.from("tc_cat_medidas_neumatico").select("id, valor").limit(5000),
    ]);
    for (const r of [ma, mo, me]) comprobar(r);
    const idMarca = new Map((ma.data ?? []).map((m) => [String(m.nombre).toUpperCase(), m.id as string]));
    const idModelo = new Map((mo.data ?? []).map((m) => [`${m.marca_id}|${claveModelo(String(m.nombre))}`, m.id as string]));
    const idMedida = new Map((me.data ?? []).map((m) => [medidaDeCatalogo(String(m.valor)), m.id as string]));
    const filas = plan.oferta.flatMap((o) => {
      const modelo_id = idModelo.get(`${idMarca.get(o.marca.toUpperCase())}|${claveModelo(o.modelo)}`);
      const medida_id = idMedida.get(medidaDeCatalogo(o.medida));
      return modelo_id && medida_id ? [{
        modelo_id, medida_id,
        indice_carga_simple: o.simple, indice_carga_doble: o.doble, codigo_velocidad: o.cv,
      }] : [];
    });
    for (let i = 0; i < filas.length; i += 500) {
      comprobar(await supabase.from("tc_cat_oferta_fabricante").upsert(filas.slice(i, i + 500), {
        onConflict: "modelo_id,medida_id,indice_carga_simple,indice_carga_doble,codigo_velocidad", ignoreDuplicates: true,
      }));
    }
    oferta = plan.ofertaNueva;
  }
  return {
    marcas: plan.marcas.length, indices: plan.indices.length, velocidades: plan.velocidades.length,
    medidas: plan.medidas.length, modelos: plan.modelos.length, oferta,
  };
}

/** Una fila de la oferta del fabricante, con la medida en texto. */
export interface OfertaFabricante { modelo_id: string; medida: string; simple: string; doble: string; cv: string }

/**
 * Toda la oferta del fabricante, a páginas de mil (el límite del servidor).
 * Si la tabla aún no existe —la migración sin pegar— devuelve vacío: el
 * formulario sigue enseñando todo, como antes.
 */
export async function leerOfertaFabricante(): Promise<OfertaFabricante[]> {
  const salida: OfertaFabricante[] = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await supabase.from("tc_cat_oferta_fabricante")
      .select("modelo_id, indice_carga_simple, indice_carga_doble, codigo_velocidad, medida:tc_cat_medidas_neumatico(valor)")
      .order("id").range(desde, desde + 999);
    if (error) return salida;
    for (const r of (data ?? []) as unknown as {
      modelo_id: string; indice_carga_simple: string; indice_carga_doble: string; codigo_velocidad: string;
      medida: { valor: string } | null;
    }[]) {
      if (r.medida) salida.push({ modelo_id: r.modelo_id, medida: r.medida.valor, simple: r.indice_carga_simple, doble: r.indice_carga_doble, cv: r.codigo_velocidad });
    }
    if ((data ?? []).length < 1000) return salida;
  }
}

/**
 * Al dar de alta un neumático, su combinación (medida + índices + velocidad) y
 * su vínculo con el modelo entran en el catálogo si no estaban. Es la misma
 * función que usa la tablet; lo nuevo queda «pendiente de validar».
 */
export async function registrarCombinacionDeAlta(p: {
  empresaId: string; marca: string; modelo: string; medida: string;
  cargaSimple: string; cargaDoble: string; velocidad: string;
}): Promise<{ creada: boolean }> {
  const { data, error } = await supabase.rpc("tc_crear_referencia_provisional", {
    p_empresa: p.empresaId, p_marca: p.marca, p_modelo: p.modelo, p_medida: p.medida,
    p_carga_simple: p.cargaSimple, p_carga_doble: p.cargaDoble || null, p_velocidad: p.velocidad || null,
  });
  if (error) throw new Error(error.message);
  const creado = (data as { creado?: { medida?: boolean; referencia?: boolean } } | null)?.creado;
  return { creada: !!(creado?.medida || creado?.referencia) };
}

export async function listarMotivosFueraAlmacen(): Promise<MotivoFueraAlmacen[]> {
  const { data, error } = await supabase.from("tc_cat_motivos_fuera_almacen").select("*").eq("activo", true).order("motivo");
  if (error) throw new Error(error.message);
  return (data ?? []) as MotivoFueraAlmacen[];
}
export async function crearMotivoFueraAlmacen(motivo: string): Promise<void> {
  const { error } = await supabase.from("tc_cat_motivos_fuera_almacen").insert({ motivo: motivo.trim() });
  if (error) throw new Error(error.message);
}
export async function actualizarMotivoFueraAlmacen(id: string, motivo: string): Promise<void> {
  const { error } = await supabase.from("tc_cat_motivos_fuera_almacen").update({ motivo: motivo.trim() }).eq("id", id);
  if (error) throw new Error(error.message);
}
export async function eliminarMotivoFueraAlmacen(id: string): Promise<void> {
  const { error } = await supabase.from("tc_cat_motivos_fuera_almacen").update({ activo: false }).eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Catálogo configurable de tipos de incidencia ─────────────
const COLS_TIPO_INCIDENCIA = ["clave", "etiqueta", "icono", "gravedad_sugerida", "operacion_sugerida", "orden"] as const;

export async function listarTiposIncidencia(soloActivos = false): Promise<TipoIncidencia[]> {
  let query = supabase.from("tc_cat_tipos_incidencia").select("*").order("orden").order("etiqueta");
  if (soloActivos) query = query.eq("activo", true);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as TipoIncidencia[];
}
export async function crearTipoIncidencia(input: TipoIncidenciaInput): Promise<void> {
  const { error } = await supabase.from("tc_cat_tipos_incidencia").insert(pick(input, COLS_TIPO_INCIDENCIA));
  if (error) throw new Error(error.message);
}
export async function actualizarTipoIncidencia(id: string, patch: Partial<TipoIncidenciaInput> & { activo?: boolean }): Promise<void> {
  const cols = [...COLS_TIPO_INCIDENCIA, "activo"] as const;
  const { error } = await supabase.from("tc_cat_tipos_incidencia").update(pick(patch, cols)).eq("id", id);
  if (error) throw new Error(error.message);
}
export async function eliminarTipoIncidencia(id: string): Promise<void> {
  const { error } = await supabase.from("tc_cat_tipos_incidencia").update({ activo: false }).eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Catálogo configurable de motivos "pendiente" ─────────────
const COLS_MOTIVO_PENDIENTE = ["clave", "etiqueta", "orden"] as const;

export async function listarMotivosPendiente(soloActivos = false): Promise<MotivoPendiente[]> {
  let query = supabase.from("tc_cat_motivos_pendiente").select("*").order("orden").order("etiqueta");
  if (soloActivos) query = query.eq("activo", true);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as MotivoPendiente[];
}
export async function crearMotivoPendiente(input: MotivoPendienteInput): Promise<void> {
  const { error } = await supabase.from("tc_cat_motivos_pendiente").insert(pick(input, COLS_MOTIVO_PENDIENTE));
  if (error) throw new Error(error.message);
}
export async function actualizarMotivoPendiente(id: string, patch: Partial<MotivoPendienteInput> & { activo?: boolean }): Promise<void> {
  const cols = [...COLS_MOTIVO_PENDIENTE, "activo"] as const;
  const { error } = await supabase.from("tc_cat_motivos_pendiente").update(pick(patch, cols)).eq("id", id);
  if (error) throw new Error(error.message);
}
export async function eliminarMotivoPendiente(id: string): Promise<void> {
  const { error } = await supabase.from("tc_cat_motivos_pendiente").update({ activo: false }).eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Fase 16: tyre_sizes (referencia completa: medida + carga + velocidad) ─
function construirMedidaTs(ancho: number, perfil: number | null | undefined, diametro: number): string {
  return perfil != null ? `${ancho}/${perfil} R${diametro}` : `${ancho} R${diametro}`;
}
// El mismo nombre que le pondrá la base (tc_tyre_size_referencia_trg), con la
// «C» de las de furgoneta: si no, se buscaría la combinación por un nombre que
// no tiene y se intentaría crear otra vez.
function construirReferenciaTs(medida: string, cargaSimple: string, cargaDoble: string | null | undefined, codigoVelocidad: string): string {
  const cargas = cargaDoble ? `${cargaSimple}/${cargaDoble}` : cargaSimple;
  return `${medida}${sufijoComercial(medida, cargaDoble)} ${cargas}${codigoVelocidad}`;
}

export async function listarTyreSizes(filtros?: {
  q?: string; diametro?: number; indiceCarga?: string; codigoVelocidad?: string;
}): Promise<TyreSize[]> {
  let query = supabase.from("tyre_sizes").select("*").eq("activo", true).order("medida").order("indice_carga_simple");
  if (filtros?.diametro) query = query.eq("diametro_llanta", filtros.diametro);
  if (filtros?.indiceCarga) query = query.or(`indice_carga_simple.eq.${filtros.indiceCarga},indice_carga_doble.eq.${filtros.indiceCarga}`);
  if (filtros?.codigoVelocidad) query = query.eq("codigo_velocidad", filtros.codigoVelocidad);
  if (filtros?.q) query = query.ilike("referencia_completa", `%${filtros.q}%`);
  const { data, error } = await query.limit(500);
  if (error) throw new Error(error.message);
  return (data ?? []) as TyreSize[];
}

async function resolverMedidaId(medida: string): Promise<string> {
  const valorCanonico = medida.replace(/\s+/g, "");
  const { data: existente } = await supabase.from("tc_cat_medidas_neumatico").select("id").eq("valor", valorCanonico).maybeSingle();
  if (existente) return existente.id;
  const { data: creada, error } = await supabase.from("tc_cat_medidas_neumatico").insert({ valor: valorCanonico }).select("id").single();
  if (error) throw new Error(error.message);
  return creada.id;
}

export async function crearTyreSize(input: TyreSizeInput): Promise<string> {
  const medida = construirMedidaTs(input.ancho, input.perfil, input.diametro_llanta);
  const referencia_completa = construirReferenciaTs(medida, input.indice_carga_simple, input.indice_carga_doble, input.codigo_velocidad);
  const medida_id = await resolverMedidaId(medida);
  const { error } = await supabase.from("tyre_sizes").insert({
    medida, referencia_completa, medida_id,
    ancho: input.ancho, perfil: input.perfil ?? null, diametro_llanta: input.diametro_llanta,
    indice_carga_simple: input.indice_carga_simple, indice_carga_doble: input.indice_carga_doble ?? null,
    codigo_velocidad: input.codigo_velocidad, activo: input.activo,
  });
  if (error) throw new Error(error.message);
  return medida_id; // id de la medida (tc_cat_medidas_neumatico) para asignar al vehículo
}

export async function eliminarTyreSize(id: string): Promise<void> {
  const { error } = await supabase.from("tyre_sizes").update({ activo: false }).eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Fase 17: ficha técnica de modelo + referencia comercial ────
export async function actualizarModeloTecnico(id: string, patch: Partial<Omit<ModeloNeumatico, "id" | "marca_id" | "nombre" | "activo">>): Promise<void> {
  const { error } = await supabase.from("tc_cat_modelos_neumatico").update(patch).eq("id", id);
  if (error) throw new Error(error.message);
}

const BUCKET_MODELOS = "tc-modelos-neumatico";
export async function subirFotoModelo(modeloId: string, file: File): Promise<string> {
  const extension = file.name.split(".").pop() || "webp";
  const ruta = `${modeloId}/${Date.now()}.${extension}`;
  const { error } = await supabase.storage.from(BUCKET_MODELOS).upload(ruta, file, { upsert: true });
  if (error) throw new Error(error.message);
  const url = supabase.storage.from(BUCKET_MODELOS).getPublicUrl(ruta).data.publicUrl;
  await actualizarModeloTecnico(modeloId, { foto_modelo_url: url });
  return url;
}
export async function eliminarFotoModelo(modeloId: string): Promise<void> {
  await actualizarModeloTecnico(modeloId, { foto_modelo_url: null });
}

// Clave normalizada para casar un neumático (marca/modelo en texto libre)
// con su modelo de catálogo. Igual criterio que las presiones recomendadas.
export function claveModeloCatalogo(marca?: string | null, modelo?: string | null): string {
  return `${marca ?? ""}|${modelo ?? ""}`.toLowerCase().replace(/\s+/g, "");
}

// Fotos del catálogo por marca+modelo: la foto se sube UNA vez al modelo
// (Catálogo de neumáticos) y la hereda cualquier neumático de ese modelo
// en fichas, planos y listados.
export async function listarFotosCatalogoPorModelo(): Promise<Record<string, string>> {
  const { data, error } = await supabase.from("tc_cat_modelos_neumatico")
    .select("nombre, foto_modelo_url, marca:tc_cat_marcas_neumatico(nombre)")
    .not("foto_modelo_url", "is", null);
  if (error) throw new Error(error.message);
  const mapa: Record<string, string> = {};
  for (const m of (data ?? []) as any[]) {
    const marca = m.marca?.nombre as string | undefined;
    if (!marca || !m.nombre || !m.foto_modelo_url) continue;
    mapa[claveModeloCatalogo(marca, m.nombre)] = m.foto_modelo_url as string;
  }
  return mapa;
}

const REFERENCIA_SELECT = "*, modelo:tc_cat_modelos_neumatico(*, marca:tc_cat_marcas_neumatico(*)), tyre_size:tyre_sizes(*)";

/**
 * Referencias que un técnico dio de alta desde una revisión y nadie ha
 * repasado. Se listan aparte porque son las que pueden llevar el nombre mal
 * escrito o duplicar una que ya existía con otra grafía.
 */
export async function listarReferenciasPendientes(): Promise<ReferenciaNeumatico[]> {
  const { data, error } = await supabase.from("tc_referencias_neumatico")
    .select(REFERENCIA_SELECT).eq("activo", true).eq("pendiente_validar", true)
    .order("referencia_completa");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as ReferenciaNeumatico[];
}

/**
 * Vehículos que un técnico dio de alta desde la tablet y nadie ha repasado.
 *
 * Nacen con lo imprescindible para sostener un parte —empresa, matrícula,
 * tipo y medida— y sin marca ni modelo, porque preguntárselas al operario en
 * el arcén es la forma de que abandone. Alguien tiene que completarlas, y sin
 * esta lista nadie se entera de que están.
 */
export async function listarVehiculosPendientes(): Promise<Vehiculo[]> {
  const { data, error } = await supabase.from("tc_vehiculos")
    .select("*, empresa:tc_empresas(*), tipo:tc_tipos_vehiculo(*)")
    .eq("activo", true).eq("pendiente_validar", true)
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Vehiculo[];
}

/**
 * Mete o saca un vehículo del mantenimiento integral.
 *
 * Por RPC y no escribiendo la columna: el motivo es obligatorio al quitarlo y
 * esa regla vive en la base, no en el formulario. Solo administradores.
 */
export async function cambiarSeguimiento(
  vehiculoId: string, enSeguimiento: boolean, motivo?: string,
): Promise<void> {
  const { error } = await supabase.rpc("tc_vehiculo_seguimiento", {
    p_vehiculo: vehiculoId,
    p_en_seguimiento: enSeguimiento,
    p_motivo: motivo ?? null,
  });
  if (error) throw new Error(error.message);
}

/**
 * Cuántos vehículos activos están fuera del mantenimiento integral.
 *
 * Lo pide la cabecera de Informes para poder decir «y además hay N que no
 * cuentan aquí». Sin ese número, los totales encogerían en silencio el día
 * que alguien marque el primero.
 */
export async function contarSinSeguimiento(empresaId?: string | null): Promise<number> {
  let q = supabase.from("tc_vehiculos")
    .select("id", { count: "exact", head: true })
    .eq("activo", true).eq("en_seguimiento", false);
  if (empresaId) q = q.eq("empresa_id", empresaId);
  const { count, error } = await q;
  if (error) return 0;   // un aviso que falla no puede tumbar la pantalla
  return count ?? 0;
}

/** La foto de la matrícula que hizo la tablet al dar de alta el vehículo. */
export function urlFotoMatricula(path: string | null | undefined): string | null {
  if (!path) return null;
  return supabase.storage.from("tc-revisiones-fotos").getPublicUrl(path).data.publicUrl;
}

/** Da por bueno un vehículo dado de alta desde la tablet. Solo administradores. */
export async function validarVehiculo(id: string): Promise<void> {
  const { error } = await supabase.rpc("tc_validar_vehiculo", { p_vehiculo: id });
  if (error) throw new Error(error.message);
}

/**
 * Borra un vehículo que no llegó a usarse. Solo administradores.
 *
 * La función de la base se niega si el vehículo tiene historial —revisiones,
 * montajes, operaciones, intervenciones o incidencias— y lo dice en el
 * mensaje de error, que es el que se enseña tal cual: media docena de claves
 * ajenas son ON DELETE SET NULL, así que un borrado con historial detrás no
 * fallaría, dejaría huérfana la vida del neumático.
 */
export async function eliminarVehiculo(id: string): Promise<void> {
  const { error } = await supabase.rpc("tc_eliminar_vehiculo", { p_vehiculo: id });
  if (error) throw new Error(error.message);
}

/** Da por buena una referencia provisional. Solo administradores. */
export async function validarReferencia(id: string): Promise<void> {
  const { error } = await supabase.rpc("tc_validar_referencia", { p_referencia: id });
  if (error) throw new Error(error.message);
}

export async function listarReferenciasNeumatico(filtros?: {
  q?: string; marcaId?: string; modeloId?: string; eje?: string; aplicacion?: string; ms?: boolean; tresPmsf?: boolean;
}): Promise<ReferenciaNeumatico[]> {
  let query = supabase.from("tc_referencias_neumatico").select(REFERENCIA_SELECT).eq("activo", true).order("referencia_completa");
  if (filtros?.modeloId) query = query.eq("modelo_id", filtros.modeloId);
  if (filtros?.q) query = query.ilike("referencia_completa", `%${filtros.q}%`);
  const { data, error } = await query.limit(500);
  if (error) throw new Error(error.message);
  let items = (data ?? []) as unknown as ReferenciaNeumatico[];
  if (filtros?.marcaId) items = items.filter((r) => r.modelo?.marca_id === filtros.marcaId);
  if (filtros?.eje) items = items.filter((r) => r.modelo?.eje_recomendado === filtros.eje);
  if (filtros?.aplicacion) items = items.filter((r) => r.modelo?.aplicacion === filtros.aplicacion);
  if (filtros?.ms !== undefined) items = items.filter((r) => !!r.modelo?.m_s === filtros.ms);
  if (filtros?.tresPmsf !== undefined) items = items.filter((r) => !!r.modelo?.tres_pmsf === filtros.tresPmsf);
  return items;
}

export async function obtenerReferenciaNeumatico(id: string): Promise<ReferenciaNeumatico | null> {
  const { data, error } = await supabase.from("tc_referencias_neumatico").select(REFERENCIA_SELECT).eq("id", id).maybeSingle();
  if (error) return null;
  return (data as unknown as ReferenciaNeumatico) ?? null;
}

export async function listarReferenciasDeModelo(modeloId: string): Promise<ReferenciaNeumatico[]> {
  const { data, error } = await supabase.from("tc_referencias_neumatico").select(REFERENCIA_SELECT)
    .eq("modelo_id", modeloId).eq("activo", true).order("referencia_completa");
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as ReferenciaNeumatico[];
}

export async function actualizarReferenciaNeumatico(id: string, cambios: Partial<Pick<ReferenciaNeumatico,
  "profundidad_dibujo_mm" | "llanta_recomendada" | "diametro_exterior_mm" | "revoluciones_km" | "carga_maxima_kg" | "presion_maxima_bar" | "peso_kg" |
  "ply" | "ancho_seccion_mm" | "anchura_rodadura_mm" | "radio_carga_mm" | "etiqueta_rr" | "etiqueta_grip_humedo" | "etiqueta_ruido_db" | "etiqueta_ruido_clase"
>>): Promise<void> {
  const { error } = await supabase.from("tc_referencias_neumatico").update(cambios).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function eliminarReferenciaNeumatico(id: string): Promise<void> {
  const { error } = await supabase.from("tc_referencias_neumatico").update({ activo: false }).eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Alta de referencias en el catálogo (desde neumáticos manuales) ──
// Normaliza texto libre y clave de comparación marca|modelo|medida.
function normTexto(s?: string | null): string { return (s ?? "").trim().toLowerCase().replace(/\s+/g, " "); }
function normMedida(s?: string | null): string { return (s ?? "").toUpperCase().replace(/\s+/g, ""); }
function claveReferencia(marca?: string | null, modelo?: string | null, medida?: string | null): string {
  return `${normTexto(marca)}|${normTexto(modelo)}|${normMedida(medida)}`;
}

// Parsea una medida en texto libre (315/80R22.5, 385/65 R 22.5, 12R22.5, 315/70R22.5)
// devolviendo ancho / perfil / diámetro de llanta. Lanza si no es reconocible.
export function parsearMedida(medida: string): { ancho: number; perfil: number | null; diametro: number } {
  const m = medida.trim().match(/^(\d{2,3})(?:\s*\/\s*(\d{2,3}))?\s*R?\s*(\d{1,2}(?:[.,]\d)?)/i);
  if (!m) throw new Error(`No se reconoce la medida «${medida}». Usa un formato tipo 315/80R22.5`);
  return { ancho: Number(m[1]), perfil: m[2] != null ? Number(m[2]) : null, diametro: Number(m[3].replace(",", ".")) };
}

async function upsertMarca(nombre: string): Promise<string> {
  const n = nombre.trim();
  if (!n) throw new Error("La marca es obligatoria");
  const { data } = await supabase.from("tc_cat_marcas_neumatico").select("id").ilike("nombre", n).limit(1).maybeSingle();
  if (data) return (data as any).id;
  const { data: c, error } = await supabase.from("tc_cat_marcas_neumatico").insert({ nombre: n }).select("id").single();
  if (error) throw new Error(error.message);
  return (c as any).id;
}

/**
 * El modelo, creándolo si no está.
 *
 * `usos` SOLO se aplica cuando el modelo se CREA. Si ya existe, se deja como
 * está aunque venga con otro eje o con otro tipo de uso: esos dos datos son
 * del modelo entero y cambiarlos aquí afectaría a todas sus medidas sin que
 * nadie se entere. Corregirlos es cosa de la ficha del modelo, a propósito.
 */
async function upsertModelo(
  marcaId: string,
  nombre: string,
  usos?: { eje?: string | null; aplicacion?: string | null },
): Promise<string> {
  const n = nombre.trim();
  if (!n) throw new Error("El modelo es obligatorio");
  const { data } = await supabase.from("tc_cat_modelos_neumatico").select("id").eq("marca_id", marcaId).ilike("nombre", n).limit(1).maybeSingle();
  if (data) return (data as any).id;
  const { data: c, error } = await supabase.from("tc_cat_modelos_neumatico").insert({
    marca_id: marcaId,
    nombre: n,
    ...(usos?.eje ? { eje_recomendado: usos.eje } : {}),
    ...(usos?.aplicacion ? { aplicacion: usos.aplicacion } : {}),
  }).select("id").single();
  if (error) throw new Error(error.message);
  return (c as any).id;
}

async function upsertTyreSize(medida: string, icSimple: string, icDoble: string | null, velocidad: string): Promise<string> {
  const { ancho, perfil, diametro } = parsearMedida(medida);
  const medidaStr = construirMedidaTs(ancho, perfil, diametro);
  const vel = velocidad.trim() || null;
  const referencia_completa = construirReferenciaTs(medidaStr, icSimple, icDoble, vel ?? "").trim();
  const { data } = await supabase.from("tyre_sizes").select("id").eq("referencia_completa", referencia_completa).limit(1).maybeSingle();
  if (data) return (data as any).id;
  const medida_id = await resolverMedidaId(medidaStr);
  const { data: c, error } = await supabase.from("tyre_sizes").insert({
    medida: medidaStr, referencia_completa, medida_id, ancho, perfil, diametro_llanta: diametro,
    indice_carga_simple: icSimple, indice_carga_doble: icDoble, codigo_velocidad: vel, activo: true,
  }).select("id").single();
  if (error) throw new Error(error.message);
  return (c as any).id;
}

// Propone índice de carga y código de velocidad para una medida cuando el
// neumático real no los trae: consulta otras referencias/neumáticos de la
// MISMA medida y devuelve la combinación de índices más frecuente. Así se
// puede catalogar de un clic sin dejar la referencia incompleta.
export interface IndicesPropuestos {
  indiceCargaSimple: string; indiceCargaDoble: string | null; codigoVelocidad: string;
}
export async function proponerIndicesMedida(medida: string): Promise<IndicesPropuestos | null> {
  let medidaStr: string;
  try {
    const { ancho, perfil, diametro } = parsearMedida(medida);
    medidaStr = construirMedidaTs(ancho, perfil, diametro);
  } catch { return null; }

  const cuenta = new Map<string, { v: IndicesPropuestos; n: number }>();
  const anota = (simple?: string | null, doble?: string | null, vel?: string | null) => {
    const s = (simple ?? "").trim();
    const ve = (vel ?? "").trim().toUpperCase();
    if (!s) return; // sin índice de carga no sirve como propuesta
    const d = (doble ?? "").trim() || null;
    const clave = `${s}|${d ?? ""}|${ve}`;
    const found = cuenta.get(clave);
    if (found) found.n += 1;
    else cuenta.set(clave, { v: { indiceCargaSimple: s, indiceCargaDoble: d, codigoVelocidad: ve }, n: 1 });
  };

  // 1) tyre_sizes canónicos de la misma medida (fuente más fiable).
  const { data: sizes } = await supabase.from("tyre_sizes")
    .select("indice_carga_simple, indice_carga_doble, codigo_velocidad")
    .eq("medida", medidaStr).eq("activo", true).limit(500);
  for (const ts of (sizes ?? []) as any[]) anota(ts.indice_carga_simple, ts.indice_carga_doble, ts.codigo_velocidad);

  // 2) Si no hay, mirar neumáticos reales de la misma medida con índices.
  if (cuenta.size === 0) {
    const valorCanonico = medidaStr.replace(/\s+/g, "");
    const { data: neus } = await supabase.from("tc_neumaticos")
      .select("indice_carga, indice_velocidad")
      .eq("medida", valorCanonico).eq("activo", true).limit(1000);
    for (const n of (neus ?? []) as any[]) {
      const [s, d] = String(n.indice_carga ?? "").split("/");
      anota(s, d, n.indice_velocidad);
    }
  }

  if (cuenta.size === 0) return null;
  return Array.from(cuenta.values()).sort((a, b) => b.n - a.n)[0].v;
}

// Crea (o reutiliza) la referencia de catálogo para una combinación
// marca/modelo/medida. Reaprovecha marca, modelo y tyre_size existentes.
export async function crearReferenciaNeumatico(input: {
  marca: string; modelo: string; medida: string;
  indiceCargaSimple: string; indiceCargaDoble?: string | null; codigoVelocidad: string;
  /** Eje y tipo de uso. Solo se guardan si el modelo se crea ahora. */
  eje?: string | null; aplicacion?: string | null;
}): Promise<string> {
  const icSimple = input.indiceCargaSimple.trim();
  const velocidad = input.codigoVelocidad.trim().toUpperCase();
  if (!icSimple) throw new Error("Falta el índice de carga");
  // El código de velocidad es opcional (la columna admite null): permite
  // catalogar aunque la propuesta por medida no lo aporte.
  const marcaId = await upsertMarca(input.marca);
  const modeloId = await upsertModelo(marcaId, input.modelo, {
    eje: input.eje ?? null, aplicacion: input.aplicacion ?? null,
  });
  const tyreSizeId = await upsertTyreSize(input.medida, icSimple, input.indiceCargaDoble?.trim() || null, velocidad);

  const { data: exist } = await supabase.from("tc_referencias_neumatico")
    .select("id, activo").eq("modelo_id", modeloId).eq("tyre_size_id", tyreSizeId).limit(1).maybeSingle();
  if (exist) {
    if (!(exist as any).activo) await supabase.from("tc_referencias_neumatico").update({ activo: true }).eq("id", (exist as any).id);
    return (exist as any).id;
  }
  const { data: ts } = await supabase.from("tyre_sizes").select("referencia_completa").eq("id", tyreSizeId).single();
  const referencia_completa = `${input.marca.trim()} ${input.modelo.trim()} ${(ts as any)?.referencia_completa ?? input.medida}`.trim();
  const { data: c, error } = await supabase.from("tc_referencias_neumatico")
    .insert({ modelo_id: modeloId, tyre_size_id: tyreSizeId, referencia_completa, activo: true }).select("id").single();
  if (error) throw new Error(error.message);
  return (c as any).id;
}

// Detecta combinaciones marca/modelo/medida presentes en neumáticos reales
// que aún NO tienen referencia en el catálogo.
export interface ComboSinCatalogar {
  marca: string; modelo: string; medida: string;
  indice_carga: string | null; indice_velocidad: string | null;
  cantidad: number; empresas: string[];
}
export async function listarNeumaticosSinCatalogar(empresaId?: string): Promise<ComboSinCatalogar[]> {
  const { data: refs, error: refErr } = await supabase.from("tc_referencias_neumatico")
    .select("modelo:tc_cat_modelos_neumatico(nombre, marca:tc_cat_marcas_neumatico(nombre)), tyre_size:tyre_sizes(medida)")
    .eq("activo", true).limit(5000);
  if (refErr) throw new Error(refErr.message);
  const catalogadas = new Set<string>();
  for (const r of (refs ?? []) as any[]) {
    catalogadas.add(claveReferencia(r.modelo?.marca?.nombre, r.modelo?.nombre, r.tyre_size?.medida));
  }

  let q = supabase.from("tc_neumaticos")
    .select("marca, modelo, medida, indice_carga, indice_velocidad, empresa:tc_empresas(nombre)")
    .eq("activo", true).limit(5000);
  if (empresaId) q = q.eq("empresa_id", empresaId);
  const { data: neus, error } = await q;
  if (error) throw new Error(error.message);

  const mapa = new Map<string, ComboSinCatalogar>();
  for (const n of (neus ?? []) as any[]) {
    if (!n.marca || !n.modelo || !n.medida) continue; // sin datos suficientes
    const clave = claveReferencia(n.marca, n.modelo, n.medida);
    if (catalogadas.has(clave)) continue;
    const emp = n.empresa?.nombre as string | undefined;
    const found = mapa.get(clave);
    if (found) {
      found.cantidad += 1;
      if (emp && !found.empresas.includes(emp)) found.empresas.push(emp);
    } else {
      mapa.set(clave, {
        marca: String(n.marca).trim(), modelo: String(n.modelo).trim(), medida: String(n.medida).trim(),
        indice_carga: n.indice_carga ?? null, indice_velocidad: n.indice_velocidad ?? null,
        cantidad: 1, empresas: emp ? [emp] : [],
      });
    }
  }
  return Array.from(mapa.values()).sort((a, b) => b.cantidad - a.cantidad);
}

// ── Ejes y tipos de uso del catálogo ─────────────────────────
//
// Dos listas editables que viven en la base (`tyrecontrol_usos_neumatico.sql`)
// en vez de estar escritas en el código: así se puede añadir un uso nuevo sin
// tocar la aplicación ni esperar a un despliegue.
//
// Van en el MODELO, no en la referencia: el eje y el tipo de uso son del
// dibujo, no de la medida. «Conti HS5» es de dirección tanto en 315/80R22.5
// como en 385/65R22.5. Por eso la pantalla avisa de que al cambiarlos se
// cambian todas las medidas de ese modelo.
export interface UsoCatalogo {
  codigo: string;
  nombre: string;
  orden: number;
  activo: boolean;
}

export async function listarEjesNeumatico(): Promise<UsoCatalogo[]> {
  const { data, error } = await supabase.from("tc_cat_ejes_neumatico")
    .select("*").eq("activo", true).order("orden");
  if (error) throw new Error(error.message);
  return (data ?? []) as UsoCatalogo[];
}

export async function listarAplicacionesNeumatico(): Promise<UsoCatalogo[]> {
  const { data, error } = await supabase.from("tc_cat_aplicaciones_neumatico")
    .select("*").eq("activo", true).order("orden");
  if (error) throw new Error(error.message);
  return (data ?? []) as UsoCatalogo[];
}

/**
 * Añade un uso a una de las dos listas.
 *
 * El código se deriva del nombre y no se pide aparte: es lo que se guarda en
 * cada modelo, y dejarlo escribir a mano es pedir que aparezca «Regional» y
 * «regional_2» para lo mismo. Se avisa si ya existe en vez de dejar que
 * reviente con el error de clave duplicada de Postgres.
 */
export async function crearUsoCatalogo(
  lista: "ejes" | "aplicaciones",
  nombre: string,
): Promise<string> {
  const limpio = nombre.trim().replace(/\s+/g, " ");
  if (!limpio) throw new Error("El nombre es obligatorio");
  const codigo = codigoDeUso(limpio);
  if (!codigo) throw new Error("Ese nombre no da un código válido");

  const tabla = lista === "ejes" ? "tc_cat_ejes_neumatico" : "tc_cat_aplicaciones_neumatico";
  const { data: ya } = await supabase.from(tabla)
    .select("codigo, nombre").eq("codigo", codigo).limit(1).maybeSingle();
  if (ya) throw new Error(`Ya está en la lista como «${(ya as { nombre: string }).nombre}».`);

  // Al final de la lista: el orden lo colocan luego a mano si hace falta, y
  // meterlo en medio adivinando sería peor.
  const { data: ultimo } = await supabase.from(tabla)
    .select("orden").order("orden", { ascending: false }).limit(1).maybeSingle();
  const orden = ((ultimo as { orden: number } | null)?.orden ?? 0) + 10;

  const { error } = await supabase.from(tabla).insert({ codigo, nombre: limpio, orden });
  if (error) throw new Error(error.message);
  return codigo;
}

// ── Lo que ha durado un neumático ────────────────────────────
//
// Los kilómetros se anotan al montar y al desmontar para poder responder a la
// única pregunta que importa de una goma: cuánto ha durado. La cuenta la hace
// la base (`tc_neumatico_recorrido`), tramo a tramo, porque los datos están
// repartidos entre el histórico y el montaje vigente.
export interface TramoRecorrido {
  desde: string | null;
  hasta: string | null;
  km_montaje: number | null;
  km_desmontaje: number | null;
  /** Los km del tramo. null cuando falta alguno de los dos extremos. */
  km: number | null;
  vigente: boolean;
}

export interface RecorridoNeumatico {
  km_total: number;
  tramos: number;
  /** Tramos sin kilometraje: el total está incompleto y hay que decirlo. */
  tramos_sin_km: number;
  montado_ahora: boolean;
  detalle: TramoRecorrido[];
}

export async function recorridoNeumatico(neumaticoId: string): Promise<RecorridoNeumatico> {
  const { data, error } = await supabase.rpc("tc_neumatico_recorrido", { p_neumatico: neumaticoId });
  if (error) throw new Error(error.message);
  return data as unknown as RecorridoNeumatico;
}

// ── Base habitual por histórico de estancias ─────────────────────────────────
// Dónde ha pasado más horas cada vehículo en los últimos N días, según el
// barrido de presencia. `tc_base_habitual` solo calcula; `tc_asignar_base_
// habitual` lo pone en la ficha (y por defecto SIMULA y solo rellena vacías).
export interface BaseHabitual {
  vehiculo_id: string;
  matricula: string;
  base_actual_id: string | null;
  base_actual: string | null;
  base_propuesta_id: string | null;
  base_propuesta: string | null;
  horas: number | null;
  horas_en_bases: number | null;
  cuota: number | null;
  estancias: number | null;
  segunda_id: string | null;
  segunda: string | null;
  horas_segunda: number | null;
  decision: "clara" | "dudosa" | "sin_datos";
}

export interface ResultadoAsignarBase {
  simulacion: boolean;
  dias: number;
  asignadas: number;
  dudosas: number;
  sin_datos: number;
  respetadas: number;
  cambios: { vehiculo_id: string; matricula: string; de: string | null; a: string; horas: number; cuota: number }[];
}

export async function calcularBaseHabitual(empresaId: string, dias = 30): Promise<BaseHabitual[]> {
  const { data, error } = await supabase.rpc("tc_base_habitual", { p_empresa: empresaId, p_dias: dias });
  if (error) throw new Error(error.message);
  return (data ?? []) as BaseHabitual[];
}

export async function asignarBaseHabitual(
  empresaId: string, dias = 30, sobrescribir = false, simular = true,
): Promise<ResultadoAsignarBase> {
  const { data, error } = await supabase.rpc("tc_asignar_base_habitual", {
    p_empresa: empresaId, p_dias: dias, p_sobrescribir: sobrescribir, p_simular: simular,
  });
  if (error) throw new Error(error.message);
  return (data ?? {}) as ResultadoAsignarBase;
}


// ── Importación del histórico de albaranes ──────────────────────────────────
// Todo pasa por dos RPC (tc_importar_historico, tc_deshacer_importacion) que
// validan permisos, vehículos y catálogo en la base: el navegador solo manda
// el contenido del albarán ya conciliado. Ver services/importHistorico.ts.

export interface ResultadoAlbaranImport {
  origen_doc: string;
  estado: "se_crearia" | "creada" | "ya_presente" | "cambiado" | "bloqueado" | "duplicado_probable";
  intervencion_id?: string | null;
  motivo?: string | null;
  operaciones?: number; servicios?: number; lineas?: number; posiciones_deducidas?: number;
}
export interface ResultadoImportHistorico {
  simulacion: boolean; carga_id: string | null; lote_id: string | null; periodo: string;
  creadas: number; ya_presentes: number; cambiados: number; bloqueados: number; duplicados_probables: number;
  albaranes: ResultadoAlbaranImport[];
}

export async function importarHistorico(
  empresaId: string, origenSistema: string, lote: Record<string, unknown>, simular: boolean,
): Promise<ResultadoImportHistorico> {
  const { data, error } = await supabase.rpc("tc_importar_historico", {
    p_empresa: empresaId, p_origen_sistema: origenSistema, p_lote: lote, p_simular: simular,
  });
  if (error) throw new Error(error.message);
  return data as ResultadoImportHistorico;
}

export interface ResultadoDeshacer {
  simulacion: boolean; lote_id: string; borradas: number; conservadas: number;
  estado: "deshecho" | "parcialmente_deshecho" | null;
  detalle: { intervencion_id: string; origen_doc: string; resultado: "borrada" | "conservada"; motivos?: string[] }[];
}
export async function deshacerImportacion(loteId: string, excluir: string[], simular: boolean): Promise<ResultadoDeshacer> {
  const { data, error } = await supabase.rpc("tc_deshacer_importacion", { p_lote: loteId, p_excluir: excluir, p_simular: simular });
  if (error) throw new Error(error.message);
  return data as ResultadoDeshacer;
}

export interface CargaImportacion {
  id: string; empresa_id: string; origen_sistema: string; fichero: string | null; estado: string;
  creado_at: string; actualizado_at: string;
  /** 1 = importada antes de las fichas y las sustituciones; 2 = alcance completo. */
  alcance?: number;
  lotes?: LoteImportacion[];
}
export interface LoteImportacion {
  id: string; carga_id: string; periodo: string; estado: string; resumen: Record<string, unknown> | null;
  aplicado_at: string; deshecho_at: string | null;
}
export async function listarCargasImportacion(empresaId: string): Promise<CargaImportacion[]> {
  const { data, error } = await supabase.from("tc_importacion_cargas")
    .select("*, lotes:tc_importacion_lotes(*)").eq("empresa_id", empresaId)
    .order("creado_at", { ascending: false }).limit(50);
  if (error) throw new Error(error.message);
  const cargas = (data ?? []) as unknown as CargaImportacion[];
  for (const c of cargas) c.lotes = [...(c.lotes ?? [])].sort((a, b) => (a.periodo < b.periodo ? -1 : 1));
  return cargas;
}

export interface ResultadoAmpliar {
  simulacion: boolean; carga_id: string; ampliadas: number; sin_ampliar: number;
  fichas: number; salidas: number;
  detalle: { origen_doc: string; resultado: string; motivo?: string }[];
}

/**
 * Ampliar una carga importada con el alcance antiguo: le añade las fichas de
 * las unidades nuevas y las salidas por sustitución que le faltan. No duplica
 * entradas, servicios ni líneas, y se salta las intervenciones que alguien
 * haya tocado por fuera (la huella manda).
 */
export async function ampliarCargaImportacion(cargaId: string, simular: boolean): Promise<ResultadoAmpliar> {
  const { data, error } = await supabase.rpc("tc_imp_ampliar_carga", { p_carga: cargaId, p_simular: simular });
  if (error) throw new Error(error.message);
  return data as ResultadoAmpliar;
}

export interface UnidadPorIdentificar {
  id: string; fecha_operacion: string; condicion: string | null;
  marca_txt: string | null; modelo_txt: string | null; medida_txt: string | null;
  vehiculo_id: string | null; vehiculo?: { matricula: string } | null;
  intervencion?: { origen_doc: string | null } | null;
}

/**
 * La bandeja: unidades históricas usadas o recauchutadas que se montaron pero
 * no tienen ficha. No se les asigna identidad sola por parecerse a otra: esto
 * es trabajo de una persona.
 */
export async function listarUnidadesPorIdentificar(empresaId: string): Promise<UnidadPorIdentificar[]> {
  const { data, error } = await supabase.from("operaciones_neumaticos")
    .select("id, fecha_operacion, condicion, marca_txt, modelo_txt, medida_txt, vehiculo_id, vehiculo:tc_vehiculos(matricula), intervencion:tc_intervenciones(origen_doc)")
    .eq("empresa_id", empresaId).not("importacion_lote_id", "is", null)
    .eq("tipo_operacion", "montaje").is("neumatico_id", null).eq("is_anulada", false)
    .order("fecha_operacion", { ascending: false }).limit(500);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as UnidadPorIdentificar[];
}

/**
 * Candidatas para una unidad: misma empresa, misma medida y sin montaje vivo.
 * Son PISTAS para quien decide, no una identificación: coincidir en medida no
 * demuestra que sea la misma goma.
 */
export async function listarCandidatasFicha(empresaId: string, medida: string | null): Promise<Neumatico[]> {
  let q = supabase.from("tc_neumaticos").select(NEU_SELECT)
    .eq("empresa_id", empresaId).eq("activo", true).is("vehiculo_id", null).limit(50);
  if (medida) q = q.eq("medida", medida);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Neumatico[];
}

/** Enlaza la unidad con una ficha existente, o crea una. Acción manual y auditada. */
export async function identificarUnidad(
  operacionId: string, neumaticoId: string | null, crear: boolean, motivo: string,
): Promise<{ neumatico_id: string; creada: boolean }> {
  const { data, error } = await supabase.rpc("tc_imp_identificar_unidad", {
    p_operacion: operacionId, p_neumatico: neumaticoId, p_crear: crear, p_motivo: motivo,
  });
  if (error) throw new Error(error.message);
  return data as { neumatico_id: string; creada: boolean };
}

export interface IntervaloReconstruido {
  id: string; vehiculo_id: string; posicion_id: string | null; neumatico_id: string | null;
  /** unidad = hay goma identificada; ocupacion = sabemos que la posición
   *  estuvo calzada, no qué goma. Una ocupación NO es el recorrido de un
   *  neumático. */
  clase: "unidad" | "ocupacion";
  operacion_entrada_id: string | null;
  fecha_montaje: string; km_montaje: number | null; km_montaje_conocido: boolean;
  fecha_desmontaje: string | null; km_desmontaje: number | null; km_desmontaje_conocido: boolean;
  estado: "abierto" | "cerrado" | "interrumpido"; nivel: "confirmado" | "estimado";
  /** Clasificación AUTOMÁTICA de los kilómetros, sin opinión humana:
   *  utilizables (recorrido calculable y plausible), anomalos (calculable
   *  pero el ritmo diario supera el límite; el recorrido se conserva),
   *  ausentes (falta un extremo), incompatibles (decrecen; se conservan) o
   *  sin cierre. */
  km_estado: "utilizables" | "anomalos" | "ausentes" | "incompatibles" | "sin_cierre";
  recorrido_km: number | null;
  dias_intervalo: number | null; ritmo_km_dia: number | null; limite_km_dia: number | null;
  /** Decisión HUMANA, separada de km_estado. Rechazar no cambia los
   *  kilómetros; aceptar permite usar el intervalo como estimado y nunca lo
   *  convierte en rendimiento confirmado. */
  uso_estadistico: "pendiente" | "aceptado" | "rechazado";
  revisado_por: string | null; revisado_at: string | null; revisado_motivo: string | null;
  /** Decisión sobre la CONTINUIDAD, independiente de la de los kilómetros:
   *  aceptar un kilometraje no dice nada sobre si faltó un montaje por medio. */
  continuidad_decision: "pendiente" | "aceptada" | "rechazada";
  continuidad_revisada_por: string | null; continuidad_revisada_at: string | null;
  continuidad_motivo_revision: string | null;
  /** Montaje y desmontaje el mismo día con recorrido positivo: no consta la
   *  hora ni el orden, así que no hay ritmo diario que publicar. */
  orden_desconocido: boolean;
  /** Albaranes bloqueados (no importados) con evidencia de un posible
   *  montaje dentro del intervalo: la cadena no se puede dar por limpia. */
  continuidad_docs: string[] | null; continuidad_motivo: string | null;
  posicion_fuente: string | null; continuidad_desde: string | null;
  evidencia: string | null; revisar: boolean; motivo_revision: string | null;
  origen_doc_montaje: string | null; origen_doc_desmontaje: string | null;
  /** Las dos los calcula la base (vista tc_reconstruccion_intervalos): si el
   *  intervalo entra en las medias y, si no, por qué. Pueden ser VARIOS
   *  motivos a la vez. */
  en_medias: boolean; motivos_exclusion: string[] | null;
  neumatico?: { numero_interno: string | null } | null;
  posicion?: { codigo_posicion: string } | null;
}

/** Una decisión humana sobre el uso estadístico de un intervalo. Append-only:
 *  deshacer una importación no la borra, y si la evidencia cambia se marca
 *  invalidada en vez de desaparecer. */
export interface RevisionIntervalo {
  id: string; operacion_entrada_id: string; fecha_montaje: string;
  ambito: "kilometros" | "continuidad";
  decision: "aceptado" | "rechazado" | "invalidada";
  motivo: string; km_estado: string | null; recorrido_km: number | null;
  ritmo_km_dia: number | null; limite_km_dia: number | null;
  usuario_id: string | null; creado_at: string;
  invalidada_at: string | null; motivo_invalidacion: string | null;
}

/** Cobertura de una media de recorrido estimado: sobre cuántos intervalos se
 *  calcula y qué ha dejado fuera. Los motivos SE SOLAPAN (un intervalo puede
 *  tener varios), así que no se suman: para eso están las combinaciones. */
export interface CoberturaRecorridos {
  nivel: "estimado"; aviso: string;
  periodo: { desde: string; hasta: string; origen: string };
  poblacion: { intervalos: number; vehiculos: number; posiciones: number;
               cerrados: number; abiertos: number; interrumpidos: number };
  /** Tener un recorrido que se puede restar no es lo mismo que poder usarlo. */
  embudo: { con_recorrido_aritmetico: number; elegibles_tras_filtros: number; que_es: string };
  /** Tres grupos, no dos: una ficha creada por la importación y no
   *  identificada por nadie no es una unidad identificada, pero tampoco es
   *  «sin ficha». */
  identidad: { respaldada: number; reconstruida: number; sin_ficha: number; que_es: string };
  incluidos: { n: number; respaldada: number; reconstruida: number; sin_ficha: number;
               aceptados_km: number; aceptados_continuidad: number };
  recorrido: Record<"identidad_respaldada" | "ficha_reconstruida" | "ocupacion_sin_ficha", {
    n: number; media: number | null; mediana: number | null;
    minimo: number | null; maximo: number | null; total_km: number | null; que_es: string }>;
  excluidos: { n: number; motivos_se_solapan: boolean; nota: string;
               motivos: { motivo: string; n: number }[];
               combinaciones: { motivos: string[]; n: number }[] };
  revision: { km_pendientes: number; km_aceptados: number; km_rechazados: number;
              continuidad_pendientes: number; continuidad_aceptadas: number; continuidad_rechazadas: number };
  limite_km_dia: number | null;
}

/** Los intervalos reconstruidos de un vehículo. Son ESTIMADOS: no alimentan
 *  los informes de rendimiento confirmado. */
export async function listarIntervalosReconstruidos(vehiculoId: string): Promise<IntervaloReconstruido[]> {
  // De la vista, no de la tabla: `en_medias` y `motivos_exclusion` los
  // calcula la base. El panel no reimplementa esa regla.
  const { data, error } = await supabase.from("tc_reconstruccion_intervalos")
    .select("*, neumatico:tc_neumaticos(numero_interno), posicion:tc_posiciones_vehiculo(codigo_posicion)")
    .eq("vehiculo_id", vehiculoId).order("fecha_montaje", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as IntervaloReconstruido[];
}

/** Las decisiones humanas de un intervalo, la vigente y las invalidadas. */
export async function listarRevisionesIntervalo(operacionEntradaId: string): Promise<RevisionIntervalo[]> {
  const { data, error } = await supabase.from("tc_reconstruccion_revisiones")
    .select("*").eq("operacion_entrada_id", operacionEntradaId).order("creado_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as RevisionIntervalo[];
}

/** Aceptar o rechazar un intervalo, en UNO de los dos ámbitos. El motivo es
 *  obligatorio y queda auditado con usuario y fecha. Aceptar los kilómetros
 *  permite usarlo como ESTIMADO —no lo convierte en rendimiento confirmado—
 *  y NO resuelve su continuidad, que se decide aparte. */
export async function revisarIntervalo(
  intervaloId: string, ambito: "kilometros" | "continuidad",
  decision: "aceptado" | "rechazado", motivo: string,
): Promise<{ uso_estadistico: string; continuidad_decision: string; en_medias: boolean;
             motivos_exclusion: string[] | null; aviso: string }> {
  const { data, error } = await supabase.rpc("tc_imp_revisar_intervalo", {
    p_intervalo: intervaloId, p_ambito: ambito, p_decision: decision, p_motivo: motivo,
  });
  if (error) throw new Error(error.message);
  return data as any;
}

/** La cobertura de las medias de recorrido estimado. Sin esto, una media no
 *  se puede publicar: hay que decir sobre cuántos intervalos sale. */
export async function cargarCoberturaRecorridos(
  empresaId: string, desde?: string | null, hasta?: string | null, vehiculoId?: string | null,
): Promise<CoberturaRecorridos> {
  const { data, error } = await supabase.rpc("tc_informes_recorridos_estimados", {
    p_empresa: empresaId, p_desde: desde ?? null, p_hasta: hasta ?? null, p_vehiculo: vehiculoId ?? null,
  });
  if (error) throw new Error(error.message);
  return data as unknown as CoberturaRecorridos;
}

/** El límite de plausibilidad del ritmo diario de la empresa (2.000 km/día
 *  si no se ha configurado otro). */
export async function cargarLimiteKmDia(empresaId: string): Promise<number> {
  const { data, error } = await supabase.rpc("tc_imp_limite_km_dia", { p_empresa: empresaId });
  if (error) throw new Error(error.message);
  return Number(data ?? 2000);
}

/** Cambiar ese límite. Reclasifica los intervalos de la empresa y NO toca
 *  las decisiones humanas: el límite no es evidencia. */
export async function fijarLimiteKmDia(empresaId: string, limite: number): Promise<number> {
  const { data, error } = await supabase.rpc("tc_imp_fijar_limite_km_dia", { p_empresa: empresaId, p_limite: limite });
  if (error) throw new Error(error.message);
  return Number(data);
}

/** Lo conservado de un lote parcialmente deshecho, con su motivo. */
export async function listarConservadasDeLote(loteId: string): Promise<{ intervencion_id: string; origen_doc: string; motivo_conservada: string | null }[]> {
  const { data, error } = await supabase.from("tc_importacion_intervenciones")
    .select("intervencion_id, origen_doc, motivo_conservada").eq("lote_id", loteId).not("conservada_at", "is", null);
  if (error) throw new Error(error.message);
  return (data ?? []) as any;
}

// ── Tacógrafo ───────────────────────────────────────────────────────────────

export interface SimulacionTacografo {
  archivo: string | null;
  filasLeidas: number;
  problemas: Array<{ fila: number; motivo: string; valor?: string }>;
  nuevas: number;
  duplicadas: number;
  sinVehiculo: number;
  vehiculosEncontrados: number;
  vehiculosInactivos: number;
  matriculasSinVehiculo: string[];
  propuestas: Array<{
    matriculaNorm: string; matricula: string | null; vehiculoId: string | null;
    caso: "sin_medida" | "solo_marcado" | "discrepa" | "sin_vehiculo";
    medidaNorm: string; medidaOrigen: string | null; fecha: string | null;
    idOrigen: string; medidaActual: string | null; medidaActualId: string | null;
    seguraParaBloque: boolean;
  }>;
  propuestasPorCaso: Record<string, number>;
  kmSospechosos: Array<{
    matriculaNorm: string; matricula: string | null; fecha: string | null;
    idOrigen: string; km: number; kmAnterior: number; fechaAnterior: string | null;
  }>;
  conflictosBastidor: Array<{
    matriculaNorm: string; idOrigen: string; bastidorFichero: string; bastidorVehiculo: string;
  }>;
  clientes: Array<{ nombre: string; filas: number }>;
  vencimientos: Record<string, number>;
  avisos: string[];
}

export interface RespuestaSimulacionTacografo {
  ok: true;
  lectura: {
    filaCabecera: number; columnas: number; columnasUsadas: number;
    columnasDesconocidas: string[]; hoja: string;
  };
  regla: { meses: number; avisoDias: number; tiposReinician: string[] | null; resultadosReinician: string[] | null };
  simulacion: SimulacionTacografo;
}

/**
 * Simula la importación del informe de tacógrafo. No escribe nada.
 *
 * El fichero se manda entero y lo lee el SERVIDOR: el parser ya vive allí, y
 * tener otro aquí sería tener dos criterios para el mismo Excel.
 */
export async function simularTacografo(
  empresaId: string, archivo: File,
): Promise<RespuestaSimulacionTacografo> {
  const fd = new FormData();
  fd.append("archivo", archivo);
  const r = await fetch(
    `${WF_API_BASE}/api/tyrecontrol/tacografo/simular?empresa=${encodeURIComponent(empresaId)}`,
    { method: "POST", headers: { Authorization: `Bearer ${await tokenSesion()}` }, body: fd });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || `No se ha podido simular (${r.status})`);
  return j as RespuestaSimulacionTacografo;
}

export interface ResultadoImportTacografo {
  ok: true;
  loteId: string;
  resultado: {
    leidas: number; insertadas: number; yaEstaban: number;
    duplicadasEnBase: number; sinVehiculo: number; bloqueadas: number;
  };
  simulacion: SimulacionTacografo;
}

export interface LoteTacografo {
  id: string; archivo_nombre: string; sistema_origen: string;
  archivo_filas: number; filas_empresa: number; importadas: number;
  duplicadas: number; sin_vehiculo: number; bloqueadas: number;
  estado: "aplicado" | "deshecho"; created_at: string; deshecho_en: string | null;
  nota: string | null;
}

export interface VeredictoDeshacer {
  puede: boolean;
  motivo?: string;
  explicacion?: string;
  estorban?: string[];
  aBorrar: number;
}

async function tcg<T>(url: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`${WF_API_BASE}${url}`, {
    ...init,
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${await tokenSesion()}` },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || `Error ${r.status}`);
  return j as T;
}

/** Importa de verdad. El servidor vuelve a leer el fichero y a cruzar. */
export async function importarTacografo(
  empresaId: string, archivo: File,
): Promise<ResultadoImportTacografo> {
  const fd = new FormData();
  fd.append("archivo", archivo);
  return tcg<ResultadoImportTacografo>(
    `/api/tyrecontrol/tacografo/importar?empresa=${encodeURIComponent(empresaId)}`,
    { method: "POST", body: fd });
}

export async function listarLotesTacografo(empresaId: string): Promise<LoteTacografo[]> {
  const j = await tcg<{ lotes: LoteTacografo[] }>(
    `/api/tyrecontrol/tacografo/lotes?empresa=${encodeURIComponent(empresaId)}`);
  return j.lotes;
}

/**
 * Deshacer un lote. Con `comprobar` solo pregunta si se puede: es lo que la
 * pantalla hace antes de ofrecer el botón, para no ofrecer algo que va a fallar.
 */
export async function deshacerLoteTacografo(
  empresaId: string, loteId: string, comprobar = false,
): Promise<{ veredicto?: VeredictoDeshacer; borradas?: number }> {
  return tcg(`/api/tyrecontrol/tacografo/lotes/${encodeURIComponent(loteId)}/deshacer`
    + `?empresa=${encodeURIComponent(empresaId)}${comprobar ? "&comprobar=1" : ""}`,
    { method: "POST" });
}

export async function bloqueadasDeLoteTacografo(
  empresaId: string, loteId: string,
): Promise<Array<{ fila_origen: number; id_origen: string | null; matricula: string | null;
                   fecha: string | null; motivo: string; valor: string | null }>> {
  const j = await tcg<{ bloqueadas: any[] }>(
    `/api/tyrecontrol/tacografo/lotes/${encodeURIComponent(loteId)}/bloqueadas`
    + `?empresa=${encodeURIComponent(empresaId)}`);
  return j.bloqueadas;
}

// ── Tacógrafo · control de la flota y sección de la ficha ───────────────────

export type EstadoTacografo = "vigente" | "proxima" | "vencida" | "sin_datos";

export interface FilaTacografo {
  vehiculoId: string;
  matricula: string | null;
  numeroUnidad: string | null;
  baseId: string | null;
  base: string | null;
  activo: boolean;
  estado: EstadoTacografo;
  ultima: string | null;
  proxima: string | null;
  diasRestantes: number | null;
  ultimoTipo: string | null;
  ultimoResultado: string | null;
  intervenciones: number;
  /** La generación del tacógrafo, deducida en el servidor de la versión. */
  generacion: GeneracionTacografo;
}

/**
 * La generación la decide el SERVIDOR, no esta pantalla.
 *
 * Se puede leer de la versión de software, pero NO de la referencia, por más
 * que el número de pieza lo parezca: `1381.4521402002` es un digital 3.0 y
 * `1381.1521343002` es un inteligente. Si el panel lo dedujera por su cuenta
 * tendría que repetir esa regla, y el día que cambiara habría dos.
 */
export type GeneracionTacografoClave =
  "digital" | "inteligente_v1" | "inteligente_v2" | "desconocida";

export interface GeneracionTacografo {
  generacion: GeneracionTacografoClave;
  etiqueta: string;
  detalle: string;
}

export interface ReglaTacografo {
  meses: number; avisoDias: number;
  tiposReinician: string[] | null; resultadosReinician: string[] | null;
}

export interface ControlTacografos {
  ok: true;
  empresaId: string;
  regla: ReglaTacografo;
  bases: Array<{ id: string; nombre: string }>;
  filas: FilaTacografo[];
  resumen: Record<EstadoTacografo, number>;
  /** Recuento por generación de la flota ENTERA, no de lo filtrado. */
  porGeneracion: Record<GeneracionTacografoClave, number>;
  total: number;
  mostrados: number;
}

export interface FiltrosTacografo {
  empresaId: string;
  base?: string | null;
  texto?: string | null;
  estado?: EstadoTacografo[] | null;
  venceAntesDe?: string | null;
  incluirBaja?: boolean;
  generacion?: GeneracionTacografoClave[] | null;
}

export async function controlTacografos(f: FiltrosTacografo): Promise<ControlTacografos> {
  const q = new URLSearchParams({ empresa: f.empresaId });
  if (f.base) q.set("base", f.base);
  if (f.texto) q.set("texto", f.texto);
  if (f.estado?.length) q.set("estado", f.estado.join(","));
  if (f.venceAntesDe) q.set("venceAntesDe", f.venceAntesDe);
  if (f.incluirBaja) q.set("incluirBaja", "1");
  if (f.generacion?.length) q.set("generacion", f.generacion.join(","));
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/tacografo/control?${q}`, {
    headers: { Authorization: `Bearer ${await tokenSesion()}` },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || `Error ${r.status}`);
  return j as ControlTacografos;
}

export interface Fechado { valor: string; fecha: string; idOrigen: string }

export interface IntervencionTacografo {
  id: string; idOrigen: string; fecha: string;
  tipoOperacion: string | null; resultado: string | null;
  medidaNorm: string | null; medidaOrigen: string | null;
  kmNuevo: number | null; kmSospechoso: boolean;
  paramL: string | null; paramW: string | null; paramK: string | null;
  referencia: string | null; version: string | null;
  numSerie: string | null; numSensor: string | null;
  tipoTacografo: string | null; fabricante: string | null;
  tecnico: string | null; observaciones: string | null;
}

export interface FichaTacografo {
  ok: true;
  regla: ReglaTacografo;
  fila: FilaTacografo;
  tecnicos: Record<string, Fechado | null>;
  historico: IntervencionTacografo[];
}

/** La sección Tacógrafo de un vehículo. Mismo cálculo que el control. */
export async function fichaTacografo(empresaId: string, vehiculoId: string): Promise<FichaTacografo> {
  const r = await fetch(
    `${WF_API_BASE}/api/tyrecontrol/tacografo/vehiculo/${encodeURIComponent(vehiculoId)}`
    + `?empresa=${encodeURIComponent(empresaId)}`,
    { headers: { Authorization: `Bearer ${await tokenSesion()}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || `Error ${r.status}`);
  return j as FichaTacografo;
}

// ── Tacógrafo · propuestas de medida ───────────────────────────────────────

export type CasoMedidaTacografo = "sin_medida" | "solo_marcado" | "discrepa" | "sin_vehiculo";

export interface PropuestaTacografo {
  id: string;
  vehiculoId: string | null;
  matriculaNorm: string;
  caso: CasoMedidaTacografo;
  /** Lo que dice el tacógrafo: normalizado y tal cual venía en el informe. */
  medidaNorm: string;
  medidaOrigen: string | null;
  fecha: string | null;
  idOrigen: string | null;
  /** Lo que TyreControl tenía cuando se creó la propuesta. */
  medidaActual: string | null;
  medidaActualId: string | null;
  estado: string;
  seguraParaBloque: boolean;

  /** La decisión la toma el servidor; la pantalla solo la enseña. */
  puedeAceptar: boolean;
  motivo: string | null;
  explicacion: string | null;
  /** Qué se escribiría exactamente, para que nadie acepte a ciegas. */
  seEscribira: {
    medidaId: string; valor: string; exacta: boolean; marcadoIgnorado: string | null;
  } | null;
  entraEnBloque: boolean;
}

export interface PropuestasTacografo {
  total: number;
  porCaso: Record<CasoMedidaTacografo, number>;
  aceptablesEnBloque: number;
  propuestas: PropuestaTacografo[];
}

export async function propuestasTacografo(
  empresaId: string, estado: "pendiente" | "aceptada" | "rechazada" | "todas" = "pendiente",
): Promise<PropuestasTacografo> {
  const q = new URLSearchParams({ empresa: empresaId, estado });
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/tacografo/propuestas?${q}`, {
    headers: { Authorization: `Bearer ${await tokenSesion()}` },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error || `Error ${r.status}`);
  return j as PropuestasTacografo;
}

/**
 * Resuelve una propuesta. El servidor vuelve a decidir con la base delante:
 * entre que se pintó el botón y alguien lo pulsó, la medida del vehículo
 * puede haber cambiado, y entonces se niega en vez de pisarla.
 */
export async function resolverPropuestaTacografo(
  empresaId: string, id: string, accion: "aceptar" | "rechazar", nota?: string,
): Promise<{ ok: true; accion: string; escrito?: { medida: string; exacta: boolean } }> {
  return tcg(`/api/tyrecontrol/tacografo/propuestas/${encodeURIComponent(id)}`
    + `?empresa=${encodeURIComponent(empresaId)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accion, nota: nota ?? null }),
    });
}

export interface ResultadoBloqueTacografo {
  ok: true;
  aceptadas: Array<{ id: string; matricula: string; medida: string; exacta: boolean }>;
  falladas: Array<{ id: string; matricula: string; motivo: string }>;
  excluidas: Array<{ id: string; matricula: string; caso: CasoMedidaTacografo; motivo: string }>;
}

/**
 * Acepta en bloque. Mandar ids NO salta el filtro: el servidor vuelve a
 * aplicar «solo las coincidencias seguras», así que una discrepancia enviada
 * a mano sale en `excluidas` con su motivo en vez de aceptarse.
 */
export async function aceptarBloqueTacografo(
  empresaId: string, ids?: string[],
): Promise<ResultadoBloqueTacografo> {
  return tcg(`/api/tyrecontrol/tacografo/propuestas-bloque?empresa=${encodeURIComponent(empresaId)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ids ? { ids } : {}),
    });
}

// ── Tacógrafo · los informes técnicos en PDF ───────────────────────────────

export interface InformeTacografo {
  id: string;
  /** La intervención que documenta. `null` si su lote se deshizo. */
  intervencionId: string | null;
  nombre: string;
  paginas: number | null;
  bytes: number | null;
  subidoEn: string | null;
  /** URL firmada, válida una hora. Para abrir o descargar. */
  url: string | null;
}

export interface ResultadoAdjuntarInforme {
  ok: true;
  /** `creada_y_adjuntada` si la revisión no estaba dada de alta. */
  accion: "creada_y_adjuntada" | "adjuntada";
  intervencionId: string;
  documentoId: string;
  idOrigen: string;
  fecha: string | null;
  url: string | null;
  avisos: string[];
}

/** Los informes adjuntos de un vehículo, por intervención. */
export async function informesTacografo(
  empresaId: string, vehiculoId: string,
): Promise<InformeTacografo[]> {
  const r = await tcg<{ informes: InformeTacografo[] }>(
    `/api/tyrecontrol/tacografo/informes?empresa=${encodeURIComponent(empresaId)}`
    + `&vehiculo=${encodeURIComponent(vehiculoId)}`);
  return r.informes ?? [];
}

/**
 * Adjunta un informe a la ficha de un vehículo.
 *
 * `confirmar` solo cuando el servidor ha dicho que la matrícula del impreso
 * no es la del vehículo abierto y una persona lo ha mirado. La pantalla NO lo
 * manda por su cuenta: el servidor es quien decide si hace falta.
 */
export async function adjuntarInformeTacografo(
  empresaId: string, vehiculoId: string, archivo: File, confirmar = false,
): Promise<ResultadoAdjuntarInforme> {
  const fd = new FormData();
  fd.append("archivo", archivo);
  return tcg<ResultadoAdjuntarInforme>(
    `/api/tyrecontrol/tacografo/informe-pdf?empresa=${encodeURIComponent(empresaId)}`
    + `&vehiculo=${encodeURIComponent(vehiculoId)}${confirmar ? "&confirmar=1" : ""}`,
    { method: "POST", body: fd });
}

/** Una URL nueva para un informe: la firmada caduca en una hora. */
export async function urlInformeTacografo(
  empresaId: string, documentoId: string,
): Promise<{ url: string | null; nombre: string }> {
  return tcg<{ url: string | null; nombre: string }>(
    `/api/tyrecontrol/tacografo/informes/${encodeURIComponent(documentoId)}`
    + `?empresa=${encodeURIComponent(empresaId)}`);
}

// ── Tacógrafo · importar informes en PDF desde el panel ────────────────────

export type AccionInformePdf =
  | "creada_y_adjuntada"
  | "adjuntada"
  | "ya_estaba"
  | "no_se_puede";

export interface ResultadoInformePdf {
  archivo: string;
  idOrigen: string | null;
  fecha: string | null;
  matricula: string | null;
  accion: AccionInformePdf;
  motivo?: string;
  intervencionId?: string;
  documentoId?: string;
  vehiculoId?: string | null;
  avisos: string[];
}

export interface ResultadoImportarInformesPdf {
  ok: true;
  archivos: number;
  /** Intervenciones encontradas en total: un PDF puede traer varias. */
  informes: number;
  resumen: {
    creadasYAdjuntadas: number;
    adjuntadas: number;
    yaEstaban: number;
    conProblema: number;
    /** De las colocadas, las que esperan a que su autobús se dé de alta. */
    sinVehiculo: number;
  };
  resultados: ResultadoInformePdf[];
}

/**
 * Sube informes técnicos en PDF y los coloca solos.
 *
 * Sin paso de simular, a diferencia del Excel: esto no escribe mil filas, son
 * los informes que alguien acaba de recibir, y lo que ha hecho con cada uno
 * se cuenta después con su nombre y su motivo.
 */
export async function importarInformesPdf(
  empresaId: string, archivos: File[],
): Promise<ResultadoImportarInformesPdf> {
  const fd = new FormData();
  for (const a of archivos) fd.append("archivos", a);
  return tcg<ResultadoImportarInformesPdf>(
    `/api/tyrecontrol/tacografo/informes-pdf?empresa=${encodeURIComponent(empresaId)}`,
    { method: "POST", body: fd });
}

export interface ResultadoRecorteInformes {
  ok: true;
  simulado: boolean;
  resumen: { total: number; recortados: number; seRecortarian: number; yaEstaban: number; noSePuede: number };
  resultados: Array<{
    id: string; nombre: string; idOrigen: string | null; matricula: string | null;
    accion: "recortado" | "se_recortaria" | "ya_estaba" | "no_se_puede";
    motivo?: string; aviso?: string; paginas?: number; bytesAntes?: number; bytesDespues?: number;
  }>;
}

/**
 * Deja solo el ejemplar del cliente en los informes que ya estaban adjuntos.
 *
 * Con `simular` no escribe nada: cuenta lo que haría. Sin él, sustituye cada
 * PDF por el recortado y borra el fichero entero, que no se puede recuperar.
 */
export async function recortarInformesAdjuntos(
  empresaId: string, simular: boolean,
): Promise<ResultadoRecorteInformes> {
  return tcg<ResultadoRecorteInformes>(
    `/api/tyrecontrol/tacografo/informes-pdf/recortar?empresa=${encodeURIComponent(empresaId)}${simular ? "&simular=1" : ""}`,
    { method: "POST" });
}

/**
 * Los avisos de presión ABIERTOS de un vehículo.
 *
 * Vienen del sensor de Goodyear por correo, no de una revisión: ver
 * `server/tyrecontrol/goodyear/`. Se piden solo los abiertos porque es lo que
 * contesta la pregunta que se hace delante del vehículo —¿tiene algo ahora
 * mismo?—; el histórico de los resueltos no cambia lo que hay que hacer hoy.
 */
export async function listarAlertasPresionVehiculo(vehiculoId: string): Promise<AlertaPresion[]> {
  const { data, error } = await supabase.from("tc_alertas_presion")
    .select("*, posicion:tc_posiciones_vehiculo(codigo_posicion, nombre), neumatico:tc_neumaticos(codigo_interno, numero_serie)")
    .eq("vehiculo_id", vehiculoId)
    .eq("estado", "abierta")
    .order("ultimo_aviso_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as AlertaPresion[];
}

/**
 * Los avisos de presión ABIERTOS de toda la empresa, para la campana.
 *
 * Sin filtro de empresa: la RLS de `tc_alertas_presion` ya enseña solo lo que
 * cada uno puede ver, igual que hace la campana con los avisos de base.
 *
 * Trae la matrícula con la fila porque el aviso tiene que decir DE QUÉ
 * vehículo habla: en la campana no hay contexto alrededor que lo diga.
 */
export async function listarAlertasPresionAbiertas(limite = 30): Promise<AlertaPresion[]> {
  const { data, error } = await supabase.from("tc_alertas_presion")
    .select("*, posicion:tc_posiciones_vehiculo(codigo_posicion), vehiculo:tc_vehiculos(matricula)")
    .eq("estado", "abierta")
    .order("ultimo_aviso_at", { ascending: false })
    .limit(limite);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as AlertaPresion[];
}

/** Dar por resuelto un aviso a mano. Goodyear no avisa de que se ha arreglado. */
export async function resolverAlertaPresion(id: string, nota?: string): Promise<void> {
  const { error } = await supabase.from("tc_alertas_presion")
    .update({
      estado: "resuelta",
      resuelta_at: new Date().toISOString(),
      nota: nota ?? null,
      actualizado_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

// ── Partes de revisión en papel (Grupo Soledad) ─────────────────────────────

/** Una fila de la hoja, tal cual la transcribe el modelo. */
export interface FilaHojaPapel {
  pos: number | null;
  medida: string | null;
  marca: string | null;
  modelo: string | null;
  numero_serie: string | null;
  fecha_dot: string | null;
  profundidad_mm: number | null;
  recauchutado: string | null;
  reestriado: string | null;
  llanta_ha: string | null;
  llanta_cd: string | null;
  llanta_gp: string | null;
}

/** Una hoja leída: un vehículo. */
export interface HojaPapel {
  fecha: string | null;
  base: string | null;
  cliente: string | null;
  taller: string | null;
  matricula: string | null;
  /** Lo escrito en la casilla «Km.», que es el número de unidad. */
  numero_unidad: string | null;
  croquis: string | null;
  filas: FilaHojaPapel[];
  confianza: number | null;
  aviso: string | null;
}

/**
 * Partir el PDF en una página por parte. No llama al modelo ni cuesta nada.
 *
 * Va aparte de la lectura porque un PDF de catorce partes son catorce
 * llamadas: metidas en una sola petición serían más de dos minutos colgando
 * sin nada que enseñar. Así el panel puede ir diciendo «hoja 3 de 14».
 */
export async function partirPartesPapel(ficheroDataUri: string): Promise<string[]> {
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/parte-flotas/hojas`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await tokenSesion()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fichero: ficheroDataUri }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string })?.error || "No se ha podido abrir el fichero");
  return (j as { hojas: string[] }).hojas;
}

/** Leer UNA hoja. Devuelve lo que pone; no guarda nada. */
export async function leerHojaPapel(hojaDataUri: string): Promise<HojaPapel> {
  const r = await fetch(`${WF_API_BASE}/api/tyrecontrol/parte-flotas/leer`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await tokenSesion()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ hoja: hojaDataUri }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string })?.error || "No se ha podido leer la hoja");
  return (j as { lectura: HojaPapel }).lectura;
}
