/**
 * La empresa activa: una sola para toda la sesión de TyreControl.
 *
 * ── El problema que arregla ─────────────────────────────────────────────────
 *
 * Cada pantalla resolvía la empresa por su cuenta —cuatro de la URL, el resto
 * en estado local— y todas, si nadie decía otra cosa, cogían `empresas[0]`:
 * la primera por orden alfabético. Trabajando en Mobilink Tarragona se abría
 * «Vehículos en bases» y aparecía ABRIL LOGISTIC. No se perdía la elección:
 * nunca hubo UNA elección que perder, había veintiséis.
 *
 * Aquí está la parte que decide —cuándo se pregunta, qué se recuerda, qué
 * hacer con un enlace de otra empresa—, separada del contexto de React para
 * poder probarla sin navegador. El diseño entero: docs/PROMPT_empresa_activa.md.
 *
 * ── Dónde se guarda, y por qué en dos sitios ────────────────────────────────
 *
 *  · La de ESTA SESIÓN, en una cookie de sesión. No en `sessionStorage`, que
 *    es por pestaña: abrir una ficha en pestaña nueva volvería a preguntar, y
 *    se abre una ficha en pestaña nueva veinte veces al día. La cookie de
 *    sesión la comparten todas las pestañas y muere al cerrar el navegador,
 *    que es exactamente «una sesión».
 *  · La ÚLTIMA usada, en `localStorage`, solo para dejarla preseleccionada la
 *    próxima vez. Nunca para entrar sin preguntar: quien lleva ocho clientes
 *    tiene que ver en cuál está antes de tocar nada.
 *
 * Las dos por usuario: dos personas en el mismo navegador no se heredan la
 * empresa.
 *
 * ── Esto NO es seguridad ────────────────────────────────────────────────────
 *
 * Quién puede ver qué empresa lo decide el servidor (`empresaDe()`,
 * `puedeVerEmpresa()`) y la base (RLS). Esto es comodidad de interfaz: si la
 * lista de empresas no carga o el almacenamiento falla, se deja pasar y cada
 * pantalla se las arregla como hasta ahora. Bloquear el programa entero por
 * un fallo de una ayuda sería peor que no tener la ayuda.
 */

/** Lo mínimo que hace falta saber de una empresa para elegirla. */
export interface EmpresaElegible {
  id: string;
  nombre: string;
  ciudad?: string | null;
}

export type DecisionEntrada =
  /** Solo puede ver una: se entra directo, sin diálogo ni botón de cambiar. */
  | { tipo: "directa"; empresaId: string }
  /** Ya se eligió en esta sesión del navegador y sigue siendo válida. */
  | { tipo: "sesion"; empresaId: string }
  /** Hay que preguntar. `preseleccion` es la última usada, si sigue visible. */
  | { tipo: "preguntar"; preseleccion: string | null }
  /** No hay lista (ninguna empresa, o no cargó): no se bloquea nada. */
  | { tipo: "sin_empresas" };

/**
 * Qué hacer al entrar en TyreControl.
 *
 * Una empresa guardada que ya no está en la lista —la dieron de baja, o a
 * este usuario le quitaron el acceso— no vale: se pregunta de nuevo en vez de
 * entrar en una empresa que el servidor va a rechazar.
 */
export function decidirAlEntrar(e: {
  empresas: EmpresaElegible[];
  enSesion: string | null;
  ultima: string | null;
}): DecisionEntrada {
  if (!e.empresas.length) return { tipo: "sin_empresas" };
  if (e.empresas.length === 1) return { tipo: "directa", empresaId: e.empresas[0].id };

  const visible = (id: string | null) => Boolean(id) && e.empresas.some((x) => x.id === id);
  if (visible(e.enSesion)) return { tipo: "sesion", empresaId: e.enSesion! };
  return { tipo: "preguntar", preseleccion: visible(e.ultima) ? e.ultima : null };
}

export type ConflictoEnlace =
  /** La URL no dice empresa, o dice la activa: nada que hacer. */
  | { tipo: "ninguno" }
  /** Dice OTRA empresa que este usuario sí puede ver: hay que preguntar. */
  | { tipo: "otra"; empresaId: string; nombre: string }
  /** Dice una que no está en su lista: se ignora, no se le enseña ni el nombre. */
  | { tipo: "ajena" };

/**
 * ¿Qué hacer con el `?empresa=` de un enlace?
 *
 * No se obedece sin más. Un enlace pegado en un correo no sabe en qué empresa
 * estaba quien lo abre; si cambiara la empresa sin avisar, acabaría mirando
 * —o tocando— los neumáticos de otro cliente creyendo que son los suyos.
 */
export function conflictoDeEnlace(
  empresaUrl: string | null,
  activa: string,
  empresas: EmpresaElegible[],
): ConflictoEnlace {
  const pedida = (empresaUrl ?? "").trim();
  if (!pedida || pedida === activa) return { tipo: "ninguno" };
  const e = empresas.find((x) => x.id === pedida);
  return e ? { tipo: "otra", empresaId: e.id, nombre: e.nombre } : { tipo: "ajena" };
}

/**
 * Filtrar la lista del diálogo por lo que se teclea.
 *
 * Sin tildes ni mayúsculas, y por nombre o ciudad: «plana» encuentra
 * «Autocares Plana» y «reus» encuentra a las de Reus.
 */
export function filtrarEmpresas<T extends EmpresaElegible>(empresas: T[], texto: string): T[] {
  const llano = (s: string) =>
    s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  const q = llano(texto);
  if (!q) return empresas;
  return empresas.filter((e) => llano(e.nombre).includes(q) || llano(e.ciudad ?? "").includes(q));
}

/**
 * La última usada primero, y las demás como venían (por nombre).
 *
 * Es la que se va a elegir nueve de cada diez veces: que esté arriba y
 * marcada convierte el diálogo en un Intro.
 */
export function ordenarParaElegir<T extends EmpresaElegible>(empresas: T[], ultima: string | null): T[] {
  if (!ultima) return empresas;
  const primera = empresas.find((e) => e.id === ultima);
  return primera ? [primera, ...empresas.filter((e) => e.id !== ultima)] : empresas;
}

// ── Almacenamiento ──────────────────────────────────────────────────────────
// Todo con try/catch: en modo privado o con las cookies bloqueadas esto lanza,
// y entonces simplemente no se recuerda. Preguntar otra vez es molesto; no
// poder entrar sería un fallo.

const cookieDe = (userId: string) => `tc_empresa_activa_${userId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
const claveUltima = (userId: string) => `tc:empresa-ultima:${userId}`;

/** La empresa elegida en esta sesión del navegador, o `null`. */
export function leerDeSesion(userId: string): string | null {
  try {
    const nombre = cookieDe(userId);
    for (const trozo of document.cookie.split(";")) {
      const [k, ...v] = trozo.trim().split("=");
      if (k === nombre) return decodeURIComponent(v.join("=")) || null;
    }
  } catch { /* sin cookies: no se recuerda */ }
  return null;
}

/** Guarda la elección: en la sesión (todas las pestañas) y como última usada. */
export function guardarEleccion(userId: string, empresaId: string): void {
  try {
    // Sin `expires` ni `max-age`: muere al cerrar el navegador.
    const seguro = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${cookieDe(userId)}=${encodeURIComponent(empresaId)}; path=/; SameSite=Lax${seguro}`;
  } catch { /* ver arriba */ }
  try { localStorage.setItem(claveUltima(userId), empresaId); } catch { /* ver arriba */ }
}

/** La última empresa que usó este usuario en este navegador, o `null`. */
export function leerUltima(userId: string): string | null {
  try { return localStorage.getItem(claveUltima(userId)) || null; } catch { return null; }
}
