/**
 * Alta segura de asistencias (Alta móvil y WhatsApp · A2), lado del navegador.
 *
 * El problema: desde el iPhone, con cobertura irregular, el alta puede llegar
 * al servidor y crearse sin que la respuesta vuelva. Hasta ahora el panel
 * decía «no se pudo crear», el usuario volvía a pulsar y salían dos.
 *
 * La solución, junto con el servidor (`server/assist/altaIdempotente/`):
 *
 *   1. Cada alta lleva una clave (UUID) que se guarda en el dispositivo con el
 *      borrador ANTES de enviar. La misma clave se reutiliza en todos los
 *      reintentos de esa alta, aunque se recargue la página o se cierre Safari.
 *   2. Si la respuesta no llega (corte, tiempo agotado, 5xx), el resultado es
 *      INCIERTO: no se dice «no se ha creado». Se pregunta al servidor por la
 *      clave; si la asistencia existe, se recupera.
 *   3. Si no consta, volver a pulsar es seguro: va con la MISMA clave y el
 *      servidor nunca crea una segunda asistencia.
 *   4. Si se cambian los datos después de un envío incierto y el primero sí se
 *      creó, el servidor responde «ya creada con los datos de antes» (409) y se
 *      enseña cuál es, para corregirla editando.
 *   5. Los datos del formulario no se pierden nunca mientras el resultado sea
 *      incierto: quedan en el borrador pendiente.
 *
 * Lo guardado es por usuario (la clave de almacenamiento lleva su id) y solo
 * se borra cuando el resultado es SEGURO: creada, rechazada por el servidor o
 * descartada con la clave anulada en el servidor. Un alta incierta no se
 * pierde nunca sola: ni al cerrar sesión (vuelve a aparecer al entrar el mismo
 * usuario) ni con el tiempo. Mientras el servidor guarda la clave (30 días por
 * defecto, lo dice `/estado`), «no consta» es fiable y se reintenta con la
 * MISMA clave; pasado ese plazo se pide confirmación antes de crearla.
 *
 * Todo el módulo recibe sus dependencias (almacén, red, reloj) para poder
 * probar los casos del iPhone sin navegador (`altaSegura.test.ts`).
 */

export type Almacen = {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
  /** Todas las claves guardadas (para borrar las de todos los usuarios al salir). */
  claves(): string[];
};

export type EstadoPendiente = "enviando" | "incierta";

export type AltaPendiente<D> = {
  v: 1;
  usuario: string;
  clave: string;
  draft: D;
  estado: EstadoPendiente;
  primeraAtMs: number;
  ultimaAtMs: number;
  intentos: number;
};

/** Lo que el panel necesita de una asistencia creada; el resto viaja tal cual. */
export type AsistenciaCreada = { id: number; altaRepetida?: boolean } & Record<string, unknown>;

export type RespuestaAlta = { status: number; cuerpo: Record<string, unknown> | null };

export type ConsultaAnular =
  | { estado: "anulada" }
  | { estado: "creada"; asistencia: AsistenciaCreada }
  | { estado: "apagada" }
  | { estado: "sin_conexion" };

export type ConsultaClave =
  | { estado: "creada"; asistencia: AsistenciaCreada }
  | { estado: "no_consta" }
  | { estado: "apagada" }
  | { estado: "sin_conexion" };

export type Dependencias<D> = {
  almacen: Almacen;
  usuario: string;
  /** El POST del alta con la cabecera Idempotency-Key. Lanza si no hay respuesta. */
  enviar: (draft: D, clave: string) => Promise<RespuestaAlta>;
  consultar: (clave: string) => Promise<ConsultaClave>;
  /** Cuánto guarda el servidor las claves (de `/estado`). Sin dato, 24 h. */
  retencionMs?: number | null;
  ahora?: () => number;
  esperar?: (ms: number) => Promise<void>;
  nuevaClave?: () => string;
};

export type ResultadoAltaSegura<D = unknown> =
  | { tipo: "creada"; asistencia: AsistenciaCreada; recuperada: boolean; repetida: boolean; clave: string; draft: D }
  | { tipo: "conflicto"; asistenciaId: number | null; mensaje: string }
  | { tipo: "incierta"; mensaje: string }
  | { tipo: "rechazada"; mensaje: string }
  | { tipo: "clave_caducada"; mensaje: string };

const PREFIJO = "mobilink.altaPendiente.";
/** Sin saber la retención del servidor, solo se fía de «no consta» durante 24 h. */
export const CLAVE_CADUCA_MS = 24 * 3_600_000;

/** Hasta cuándo «no consta» es fiable: la retención del servidor menos un día de margen. */
export function limiteComprobableMs(retencionMs: number | null | undefined): number {
  return retencionMs && retencionMs > 2 * 86_400_000 ? retencionMs - 86_400_000 : CLAVE_CADUCA_MS;
}
/** Esperas entre consultas por clave tras un envío incierto. */
export const ESPERAS_CONSULTA_MS = [0, 1_500, 3_000];

export const MENSAJE_INCIERTA =
  "No sabemos si la asistencia se ha creado: se ha perdido la conexión. Tus datos siguen aquí. " +
  "Puedes volver a pulsar «Crear asistencia» sin miedo: si ya se creó, no se creará otra.";

export function claveAlmacen(usuario: string): string {
  return `${PREFIJO}${usuario}`;
}

/** El usuario de la sesión (el `sub` del JWT) o «panel» con la contraseña compartida. */
export function usuarioDeToken(token: string | null | undefined): string {
  try {
    const cuerpo = String(token ?? "").split(".")[1];
    if (cuerpo) {
      const sub = JSON.parse(atob(cuerpo.replace(/-/g, "+").replace(/_/g, "/"))).sub;
      if (typeof sub === "string" && sub) return sub.replace(/[^A-Za-z0-9_-]/g, "");
    }
  } catch { /* sin JWT legible */ }
  return "panel";
}

export function nuevaClaveAleatoria(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function leerPendiente<D>(almacen: Almacen, usuario: string): AltaPendiente<D> | null {
  try {
    const raw = almacen.getItem(claveAlmacen(usuario));
    if (!raw) return null;
    const p = JSON.parse(raw) as AltaPendiente<D>;
    if (p?.v !== 1 || p.usuario !== usuario || typeof p.clave !== "string") return null;
    return p;
  } catch {
    return null;
  }
}

function guardar<D>(almacen: Almacen, p: AltaPendiente<D>): void {
  try {
    almacen.setItem(claveAlmacen(p.usuario), JSON.stringify(p));
  } catch { /* almacenamiento lleno o bloqueado (modo privado): se sigue sin guardar */ }
}

export function olvidarPendiente(almacen: Almacen, usuario: string): void {
  try { almacen.removeItem(claveAlmacen(usuario)); } catch { /* noop */ }
}

function sinRespuesta(r: RespuestaAlta | null): boolean {
  // Sin respuesta, 5xx, 408 o 429: el servidor pudo haberla creado o no.
  return !r || r.status >= 500 || r.status === 408 || r.status === 429;
}

async function reconciliar<D>(deps: Dependencias<D>, clave: string): Promise<ConsultaClave> {
  const esperar = deps.esperar ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let ultima: ConsultaClave = { estado: "sin_conexion" };
  for (const ms of ESPERAS_CONSULTA_MS) {
    if (ms) await esperar(ms);
    ultima = await deps.consultar(clave).catch(() => ({ estado: "sin_conexion" }) as ConsultaClave);
    if (ultima.estado === "creada" || ultima.estado === "apagada") return ultima;
  }
  return ultima;
}

/**
 * Crear (o reintentar crear) la asistencia del borrador.
 *
 * `confirmarClaveNueva`: el usuario ha confirmado seguir con un borrador tan
 * antiguo que el servidor ya puede haber olvidado su clave.
 */
export async function crearAsistenciaSegura<D>(
  draft: D,
  deps: Dependencias<D>,
  opciones: { confirmarClaveNueva?: boolean } = {},
): Promise<ResultadoAltaSegura<D>> {
  const ahora = deps.ahora ?? Date.now;
  const pendiente = leerPendiente<D>(deps.almacen, deps.usuario);
  let clave = pendiente?.clave ?? null;

  if (pendiente && ahora() - pendiente.primeraAtMs > CLAVE_CADUCA_MS) {
    // Un alta antigua: antes de nada, ¿se creó?
    const c = await deps.consultar(pendiente.clave).catch(() => ({ estado: "sin_conexion" }) as ConsultaClave);
    if (c.estado === "creada") {
      olvidarPendiente(deps.almacen, deps.usuario);
      return { tipo: "creada", asistencia: c.asistencia, recuperada: true, repetida: true, clave: pendiente.clave, draft: pendiente.draft };
    }
    if (c.estado === "sin_conexion") return { tipo: "incierta", mensaje: MENSAJE_INCIERTA };
    // Dentro de la retención del servidor, «no consta» es fiable: se sigue con
    // la MISMA clave. Fuera, el servidor pudo haberla olvidado: se pregunta.
    if (ahora() - pendiente.primeraAtMs > limiteComprobableMs(deps.retencionMs) && c.estado === "no_consta") {
      if (!opciones.confirmarClaveNueva) {
        return {
          tipo: "clave_caducada",
          mensaje:
            "Este borrador se envió hace demasiado tiempo y ya no podemos confirmar si se creó. " +
            "Revisa la lista de asistencias antes de continuar: si no está, confirma para crearla.",
        };
      }
      clave = null;
    }
  }

  const nueva = !clave;
  if (!clave) clave = (deps.nuevaClave ?? nuevaClaveAleatoria)();
  const base: AltaPendiente<D> = {
    v: 1, usuario: deps.usuario, clave, draft, estado: "enviando",
    primeraAtMs: nueva || !pendiente ? ahora() : pendiente.primeraAtMs,
    ultimaAtMs: ahora(), intentos: (nueva || !pendiente ? 0 : pendiente.intentos) + 1,
  };
  // Se guarda ANTES de enviar: si Safari se cierra a mitad, la clave sigue aquí.
  guardar(deps.almacen, base);

  let r: RespuestaAlta | null;
  try {
    r = await deps.enviar(draft, clave);
  } catch {
    r = null;
  }

  if (r && r.status >= 200 && r.status < 300 && r.cuerpo) {
    olvidarPendiente(deps.almacen, deps.usuario);
    const asistencia = r.cuerpo as AsistenciaCreada;
    return { tipo: "creada", asistencia, recuperada: false, repetida: asistencia.altaRepetida === true, clave, draft };
  }
  if (r && r.status === 409 && r.cuerpo?.codigo === "ALTA_ANULADA") {
    // Esta clave se descartó (en otra pestaña): no se creó nada. Los datos
    // siguen en el formulario; el próximo intento lleva una clave nueva.
    olvidarPendiente(deps.almacen, deps.usuario);
    return { tipo: "rechazada", mensaje: String(r.cuerpo?.error ?? "Esta alta se descartó y no se ha creado.") };
  }
  if (r && r.status === 409 && r.cuerpo?.codigo === "ALTA_YA_CREADA_CON_OTROS_DATOS") {
    olvidarPendiente(deps.almacen, deps.usuario);
    const id = Number(r.cuerpo?.asistenciaId);
    return { tipo: "conflicto", asistenciaId: Number.isFinite(id) && id > 0 ? id : null, mensaje: String(r.cuerpo?.error ?? "La asistencia ya se creó con otros datos.") };
  }
  if (!sinRespuesta(r)) {
    // 4xx de validación: el servidor contestó que no. No hay nada creado.
    olvidarPendiente(deps.almacen, deps.usuario);
    return { tipo: "rechazada", mensaje: String(r!.cuerpo?.error ?? "No se pudo crear la asistencia.") };
  }

  guardar(deps.almacen, { ...base, estado: "incierta", ultimaAtMs: ahora() });
  const c = await reconciliar(deps, clave);
  if (c.estado === "creada") {
    olvidarPendiente(deps.almacen, deps.usuario);
    return { tipo: "creada", asistencia: c.asistencia, recuperada: true, repetida: false, clave, draft };
  }
  return { tipo: "incierta", mensaje: MENSAJE_INCIERTA };
}

/**
 * Al abrir el formulario, al volver a Safari desde WhatsApp o tras recargar:
 * ¿hay un alta a medias? Si ya se creó, se recupera y se olvida; si no, se
 * devuelve para restaurar el borrador.
 */
export async function revisarPendiente<D>(
  deps: Pick<Dependencias<D>, "almacen" | "usuario" | "consultar">,
): Promise<
  | { tipo: "nada" }
  | { tipo: "creada"; asistencia: AsistenciaCreada; clave: string; draft: D }
  | { tipo: "pendiente"; pendiente: AltaPendiente<D> }
> {
  const p = leerPendiente<D>(deps.almacen, deps.usuario);
  if (!p) return { tipo: "nada" };
  const c = await deps.consultar(p.clave).catch(() => ({ estado: "sin_conexion" }) as ConsultaClave);
  if (c.estado === "creada") {
    olvidarPendiente(deps.almacen, deps.usuario);
    return { tipo: "creada", asistencia: c.asistencia, clave: p.clave, draft: p.draft };
  }
  return { tipo: "pendiente", pendiente: p };
}

/**
 * Descartar el alta pendiente SIN riesgo de duplicado: el servidor anula la
 * clave, así que si la petición original sigue en camino y llega después, no
 * crea nada. Si ya se había creado, no se descarta: se devuelve para
 * recuperarla. Sin conexión no se descarta nada (los datos se quedan).
 */
export async function descartarPendiente<D>(
  deps: Pick<Dependencias<D>, "almacen" | "usuario"> & { anular: (clave: string) => Promise<ConsultaAnular> },
): Promise<
  | { tipo: "nada" }
  | { tipo: "descartada" }
  | { tipo: "creada"; asistencia: AsistenciaCreada; clave: string; draft: D }
  | { tipo: "sin_conexion" }
> {
  const p = leerPendiente<D>(deps.almacen, deps.usuario);
  if (!p) return { tipo: "nada" };
  const r = await deps.anular(p.clave).catch(() => ({ estado: "sin_conexion" }) as ConsultaAnular);
  if (r.estado === "creada") {
    olvidarPendiente(deps.almacen, deps.usuario);
    return { tipo: "creada", asistencia: r.asistencia, clave: p.clave, draft: p.draft };
  }
  if (r.estado === "sin_conexion") return { tipo: "sin_conexion" };
  // Anulada en el servidor, o el servidor no usa claves (apagado): nada que proteger.
  olvidarPendiente(deps.almacen, deps.usuario);
  return { tipo: "descartada" };
}

/** El `localStorage` del navegador con la forma de `Almacen`. */
export function almacenDelNavegador(): Almacen | null {
  try {
    const ls: Storage | undefined = (globalThis as { localStorage?: Storage }).localStorage;
    if (!ls) return null;
    return {
      getItem: (k) => ls.getItem(k),
      setItem: (k, v) => ls.setItem(k, v),
      removeItem: (k) => ls.removeItem(k),
      claves: () => Array.from({ length: ls.length }, (_, i) => ls.key(i)).filter((k): k is string => !!k),
    };
  } catch {
    return null;
  }
}
