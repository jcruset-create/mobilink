// Comprobación en navegador, con la pantalla de un iPhone, del alta rápida
// con captura de WhatsApp (C2 + C3b). Saca capturas de pantalla reales.
//
// NO es parte de la CI: necesita servidor, panel y dobles en marcha en local.
// Nunca contra producción ni staging conectado a Twilio: crea asistencias.
//
//   1. Dobles locales (auth, IA y enlaces cortos):
//        node scripts/alta-movil/dobles-locales.mjs
//   2. Servidor con base local, token de Twilio FICTICIO y los interruptores:
//        PORT=4000 DATABASE_URL=postgresql://…/mobilink_e2e ADMIN_PASSWORD=clave-local-pruebas \
//        SUPABASE_URL=http://127.0.0.1:54399 SUPABASE_SERVICE_ROLE_KEY=ficticia \
//        OPENAI_API_KEY=ficticia OPENAI_BASE_URL=http://127.0.0.1:54399/v1 \
//        TWILIO_AUTH_TOKEN=token-ficticio-local TWILIO_WHATSAPP_FROM=whatsapp:+34600000000 \
//        PUBLIC_APP_URL=http://localhost:4000 MOBILINK_ENTORNO=local \
//        ASSIST_CAPTURA_V2=1 ASSIST_ALTA_IDEMPOTENTE=1 ASSIST_ALTA_RAPIDA_UBICACION=1 \
//        ASSIST_WHATSAPP_MODO=simulado npx tsx server/index.ts
//   3. Panel:
//        VITE_SUPABASE_URL=http://127.0.0.1:54399 VITE_SUPABASE_ANON_KEY=ficticia \
//        VITE_ALTA_MOVIL_V2=1 VITE_ALTA_RAPIDA_UBICACION=1 VITE_AVISOS_PANEL=1 npx vite --port 5174
//   4. node scripts/alta-movil/comprobar-captura-iphone.mjs <carpeta-capturas>
//
// Cada ejecución usa operadores y teléfonos NUEVOS (token «operador-e2e-…»),
// así que se puede repetir sin limpiar la base.
import { createRequire } from "node:module";
import { createHash, randomInt } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const PANEL = process.env.BASE_PANEL ?? "http://localhost:5174";
const API = process.env.BASE_API ?? "http://localhost:4000";
const DB = process.env.DATABASE_URL ?? "postgresql://mobilink:mobilink@localhost:5432/mobilink_e2e";
const TOKEN_TWILIO = process.env.TWILIO_AUTH_TOKEN_FICTICIO ?? "token-ficticio-local";
const ADMIN = process.env.ADMIN_PASSWORD_LOCAL ?? "clave-local-pruebas";
if (/render\.com|supabase\.co|mobilink\.es|onrender/.test(PANEL + API + DB)) throw new Error("Solo en local");
const OUT = process.argv[2] ?? ".";
mkdirSync(OUT, { recursive: true });

const sql = (q) => execFileSync("psql", [DB, "-tAc", q]).toString().trim();
const res = [];
const ok = (nombre, cond, extra = "") => { res.push(`${cond ? "OK " : "MAL"} ${nombre}${extra ? " · " + extra : ""}`); console.log(res.at(-1)); };
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const sufijo = Date.now().toString(36);

// ── Operadores y teléfonos ficticios ─────────────────────────────────────────
function uuidDe(token) {
  const h = createHash("sha256").update(`doble-local:${token}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
function nuevoOperador(nombre) {
  const token = `operador-e2e-${sufijo}-${nombre}`;
  sql(`INSERT INTO app_usuarios (id, username, nombre, empresa_id, activo) VALUES ('${uuidDe(token)}', '${token}', 'E2E ${nombre}', '00000000-0000-4000-a000-000000000001', true) ON CONFLICT (id) DO NOTHING`);
  return { token, usuario: `usuario:${uuidDe(token)}`, telefono: `+3461${String(randomInt(1e6, 1e7))}` };
}
async function api(op, ruta, metodo = "GET", cuerpo) {
  const r = await fetch(`${API}/api/assist/captura-v2${ruta}`, {
    method: metodo,
    headers: { authorization: `Bearer ${op.token}`, "x-admin-token": ADMIN, "content-type": "application/json" },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}
function simular(op, ...args) {
  return execFileSync("node", ["scripts/alta-movil/simular-whatsapp.mjs", "--url", API, "--token", TOKEN_TWILIO, "--desde", op.telefono, ...args]).toString();
}
async function verificarTelefono(op) {
  const r = await api(op, "/telefonos", "POST", { telefono: op.telefono, etiqueta: "E2E" });
  simular(op, "verificar", r.json.codigoVerificacion);
}

// ── Navegador ────────────────────────────────────────────────────────────────
const browser = await chromium.launch();
const errores = [];
async function abrir(op, { dispositivo = devices["iPhone 13"], contexto } = {}) {
  const ctx = contexto ?? await browser.newContext({ ...dispositivo });
  if (!contexto) {
    await ctx.addInitScript(([admin]) => {
      localStorage.setItem("sea-authenticated", "true");
      localStorage.setItem("sea-admin-token", admin);
      localStorage.setItem("sea-role", "admin");
    }, [ADMIN]);
    // La sesión personal del operador (en producción la pone Supabase Auth).
    await ctx.route(`${API}/**`, (r) => r.continue({ headers: { ...r.request().headers(), authorization: `Bearer ${op.token}` } }));
  }
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errores.push(String(e)));
  page.on("dialog", (d) => void d.accept());
  await page.goto(`${PANEL}/asistencias`);
  await page.getByText("Cliente (empresa del servicio)").waitFor({ timeout: 20000 });
  await page.waitForTimeout(1500);
  return { ctx, page };
}
const campo = (page, texto) => page.locator("label", { hasText: texto }).locator("input").first();
const crear = (page) => page.locator("[data-testid=crear-asistencia]");
const texto = async (page, sel) => ((await page.locator(sel).first().textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
async function esperarTexto(page, sel, re, ms = 15000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) { if (re.test(await texto(page, sel))) return true; await page.waitForTimeout(300); }
  return false;
}
const cuantas = (where) => Number(sql(`SELECT count(*) FROM roadside_assistances WHERE ${where}`));
const ultimaDe = (op) => sql(`SELECT "asistenciaId" FROM assist_borradores_alta WHERE usuario = '${op.usuario}' AND estado = 'convertido' ORDER BY "actualizadoAtMs" DESC LIMIT 1`);
const MENSAJE = (mat, tel) => `Hola, camión averiado en la AP-7 km 245. Matrícula ${mat}, remolque R-5678-BBC. Conductor Pedro Ficticio, teléfono ${tel}. Pinchazo rueda delantera 315/80R22.5. Empresa Transportes E2E ${sufijo}`;

// ═════════════════════════════════════════════════════════════════════════════
// 1. Alta manual, sin captura (lo de siempre sigue igual).
{
  const op = nuevoOperador("manual");
  const { ctx, page } = await abrir(op);
  ok("sin teléfono verificado → se ofrece registrarlo", await page.locator("[data-testid=registro-telefono]").isVisible());
  const nombre = `E2E manual ${sufijo}`;
  await campo(page, "Cliente (empresa del servicio)").fill(nombre);
  await campo(page, "Telefono WhatsApp (conductor)").fill("+34600111222");
  await page.screenshot({ path: `${OUT}/01-alta-manual.png` });
  await crear(page).click();
  await page.waitForTimeout(3000);
  ok("alta manual sin captura → una asistencia", cuantas(`"customerName" = '${nombre}'`) === 1);
  await ctx.close();
}

// 2. Registro del teléfono desde la pantalla: código, verificación entrante y la pantalla se entera sola.
{
  const op = nuevoOperador("registro");
  const { ctx, page } = await abrir(op);
  await page.fill("[data-testid=telefono-reenvio]", op.telefono);
  await page.click("[data-testid=pedir-codigo]");
  await page.locator("[data-testid=codigo-verificacion]").waitFor({ timeout: 10000 });
  const t = await texto(page, "[data-testid=codigo-verificacion]");
  const codigo = (t.match(/MOBILINK VERIFICAR (\d{6})/) ?? [])[1];
  ok("pedir código → «MOBILINK VERIFICAR 123456» en pantalla", Boolean(codigo));
  await page.locator("[data-testid=bloque-captura]").screenshot({ path: `${OUT}/02-registro-telefono.png` });
  simular(op, "verificar", codigo);
  const listo = await page.locator("[data-testid=empezar-captura]:not([disabled])").waitFor({ timeout: 12000 }).then(() => true, () => false);
  ok("tras verificar → «Empezar captura» habilitado sin recargar", listo);
  await ctx.close();
}

// 3. Alta con captura: empezar, reenviar, contadores, analizar, crear. Y vínculo en el servidor.
const opCaptura = nuevoOperador("captura");
await verificarTelefono(opCaptura);
{
  const op = opCaptura;
  const { ctx, page } = await abrir(op);
  await page.screenshot({ path: `${OUT}/03-alta-inicio.png` });
  const barra = await page.evaluate(() => { const r = document.querySelector("[data-testid=barra-crear]").getBoundingClientRect(); return { abajo: Math.round(innerHeight - r.bottom), alto: Math.round(r.height) }; });
  ok("«Crear asistencia» fijo abajo con la pantalla en reposo", barra.abajo === 0, JSON.stringify(barra));
  await page.click("[data-testid=empezar-captura]");
  ok("empezar → activa", await esperarTexto(page, "[data-testid=estado-captura]", /Activa/));
  const href = await page.getAttribute("[data-testid=abrir-whatsapp]", "href");
  ok("«Abrir WhatsApp» abre la conversación SIN texto", /^https:\/\/wa\.me\/\d+$/.test(href ?? ""), href);
  simular(op, "reenviado", MENSAJE("1234 KLM", "699 111 222"));
  simular(op, "ubicacion", "41.1234", "1.2345", "AP-7 km 245");
  simular(op, "foto");
  simular(op, "documento");
  ok("contadores: 4 mensajes, 1 foto, 1 documento, 1 ubicación",
    await esperarTexto(page, "[data-testid=contadores-captura]", /4\s*mensajes\s*1\s*foto\s*1\s*doc\.\s*1\s*ubic/), await texto(page, "[data-testid=contadores-captura]"));
  ok("último mensaje visible", /Documento/.test(await texto(page, "[data-testid=ultimo-mensaje]")));
  await page.locator("[data-testid=bloque-captura]").screenshot({ path: `${OUT}/04-captura-contadores.png` });
  await page.click("[data-testid=terminar-analizar]");
  ok("terminar y analizar → analizado", await esperarTexto(page, "[data-testid=estado-analisis]", /Analizado/, 25000));
  await page.waitForTimeout(1500);
  ok("la matrícula de la captura llega al formulario", (await page.locator("label", { hasText: "Matricula camión" }).locator("input").first().inputValue().catch(() => "")).replace(/\s/g, "") === "1234KLM");
  await page.screenshot({ path: `${OUT}/05-resultado-ia.png` });
  // Mensaje original visible al abrir un campo.
  await page.locator('[data-campo="plate"] > button').click();
  ok("cada campo enseña el mensaje original", /Matrícula 1234 KLM/.test(await texto(page, '[data-campo="plate"] [data-testid=mensaje-original]')));
  // Seguimiento: el número salió de la captura → hay que confirmarlo.
  await crear(page).click();
  ok("seguimiento con teléfono de la captura → pide confirmación (no crea)", /Confirma a qué teléfono/.test(await texto(page, "[data-testid=error-alta]")));
  await page.screenshot({ path: `${OUT}/06-confirmar-seguimiento.png` });
  await page.click("[data-testid=confirmar-seguimiento] input");
  await page.screenshot({ path: `${OUT}/07-alta-completa.png`, fullPage: true });
  await crear(page).click();
  await page.waitForTimeout(4000);
  const id = ultimaDe(op);
  ok("alta con captura → asistencia creada y borrador convertido", Boolean(id), `#${id}`);
  ok("…con la matrícula de la captura", id && sql(`SELECT plate FROM roadside_assistances WHERE id = ${id}`).replace(/\s/g, "") === "1234KLM");
  ok("…y las capturas apuntan a la asistencia", id && Number(sql(`SELECT count(*) FROM assist_capturas c JOIN assist_borradores_alta b ON b.id = c."borradorId" WHERE b."asistenciaId" = ${id}`)) >= 1);
  // Ficha.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(500);
  const desborde = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok("ficha en el móvil sin desbordar a lo ancho", desborde <= 0, `${desborde}px`);
  ok("ficha: paso actual en una línea", /Paso 1 de 8/.test(await texto(page, "[data-testid=paso-actual]")));
  await page.screenshot({ path: `${OUT}/08-ficha.png` });
  await page.screenshot({ path: `${OUT}/09-ficha-completa.png`, fullPage: true });
  await ctx.close();
}

// 4. Cambio de app, recarga y cierre de Safari, sin cobertura, mensajes durante la revisión,
//    reabrir y reanalizar, y discrepancias (teléfono, matrícula, ubicación).
{
  const op = nuevoOperador("revision");
  await verificarTelefono(op);
  let { ctx, page } = await abrir(op);
  await page.click("[data-testid=empezar-captura]");
  await esperarTexto(page, "[data-testid=estado-captura]", /Activa/);
  // Cambio de app: la página se oculta, llegan mensajes y al volver se ven sin recargar.
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
  simular(op, "reenviado", MENSAJE("5555 BCD", "611 222 333"));
  simular(op, "ubicacion", "41.1000", "1.2000", "AP-7 km 240");
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("pageshow")); });
  ok("vuelta de WhatsApp → mensajes al momento, sin recargar", await esperarTexto(page, "[data-testid=contadores-captura]", /^2\s*mensajes/, 5000), await texto(page, "[data-testid=contadores-captura]"));
  // Recarga y cierre de Safari: misma captura, sin empezar otra.
  await page.reload();
  await page.getByText("Cliente (empresa del servicio)").waitFor({ timeout: 20000 });
  ok("recarga → recupera la misma captura", await esperarTexto(page, "[data-testid=contadores-captura]", /^2\s*mensajes/, 10000));
  await page.close();
  ({ page } = await abrir(op, { contexto: ctx }));
  ok("cerrar Safari y volver → borrador y captura recuperados", await esperarTexto(page, "[data-testid=estado-captura]", /Activa/, 10000));
  // Sin cobertura: aviso, los mensajes siguen entrando en el servidor y se ven al volver.
  await ctx.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  ok("sin cobertura → aviso, sin perder lo recibido", await page.getByText(/Sin cobertura/).waitFor({ timeout: 10000 }).then(() => true, () => false));
  await page.locator("[data-testid=bloque-captura]").screenshot({ path: `${OUT}/10-sin-cobertura.png` });
  simular(op, "foto");
  await ctx.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  ok("vuelve la cobertura → se pone al día", await esperarTexto(page, "[data-testid=contadores-captura]", /^3\s*mensajes/, 10000));
  // Analizar y, durante la revisión, llegan datos distintos → reabrir y reanalizar.
  await page.click("[data-testid=terminar-analizar]");
  await esperarTexto(page, "[data-testid=estado-analisis]", /Analizado/, 25000);
  await page.click("[data-testid=reabrir-captura]");
  ok("reabrir una captura cerrada → activa otra vez", await esperarTexto(page, "[data-testid=estado-captura]", /Activa/));
  simular(op, "reenviado", `Corrijo: la matrícula es 7777 XYZ y el teléfono del conductor 622 999 888`);
  simular(op, "ubicacion", "40.4168", "-3.7038", "Madrid");
  await esperarTexto(page, "[data-testid=contadores-captura]", /^5\s*mensajes/, 10000);
  await page.click("[data-testid=terminar-analizar]");
  await esperarTexto(page, "[data-testid=estado-analisis]", /Analizado/, 25000);
  await page.waitForTimeout(1500);
  const disc = await page.locator("[data-testid=discrepancia]").count();
  ok("reanálisis con datos distintos → discrepancias en matrícula, teléfono y ubicación", disc >= 3, `${disc}`);
  ok("las discrepancias críticas bloquean «Crear»", await crear(page).isDisabled());
  await page.screenshot({ path: `${OUT}/11-discrepancias.png` });
  // Elegir en cada discrepancia la propuesta nueva.
  for (let i = 0; i < 6 && (await page.locator("[data-testid=elegir-propuesta]").count()) > 0; i++) {
    await page.locator("[data-testid=elegir-propuesta]").first().click();
    await page.waitForTimeout(1200);
  }
  ok("resueltas las discrepancias → «Crear» habilitado", !(await crear(page).isDisabled()));
  await page.screenshot({ path: `${OUT}/12-discrepancias-resueltas.png` });
  // Doble pulsación con captura → una sola asistencia.
  const visible = await page.locator("[data-testid=confirmar-seguimiento] input").count();
  if (visible) await page.click("[data-testid=confirmar-seguimiento] input");
  await crear(page).dblclick();
  await page.waitForTimeout(4000);
  const id = ultimaDe(op);
  ok("doble pulsación con captura → una sola asistencia", id && Number(sql(`SELECT count(*) FROM assist_borradores_alta WHERE usuario = '${op.usuario}' AND estado = 'convertido'`)) === 1);
  ok("…con la matrícula elegida", id && sql(`SELECT plate FROM roadside_assistances WHERE id = ${id}`).replace(/\s/g, "") === "7777XYZ");
  await ctx.close();
}

// 5. Alta incierta con captura: el servidor la crea y la respuesta se pierde → recuperada, sin duplicar.
{
  const op = nuevoOperador("incierta");
  await verificarTelefono(op);
  const { ctx, page } = await abrir(op);
  await page.click("[data-testid=empezar-captura]");
  await esperarTexto(page, "[data-testid=estado-captura]", /Activa/);
  simular(op, "reenviado", MENSAJE("2468 FGH", "633 444 555"));
  await esperarTexto(page, "[data-testid=contadores-captura]", /^1\s*mensaje/);
  await page.click("[data-testid=terminar-analizar]");
  await esperarTexto(page, "[data-testid=estado-analisis]", /Analizado/, 25000);
  await page.waitForTimeout(1000);
  if (await page.locator("[data-testid=confirmar-seguimiento] input").count()) await page.click("[data-testid=confirmar-seguimiento] input");
  const POST = (r) => r.request().method() === "POST" && new URL(r.request().url()).pathname === "/api/roadside-assistances";
  await page.route("**/api/roadside-assistances", async (route) => {
    if (!POST(route)) return route.continue();
    await route.fetch({ headers: { ...route.request().headers(), authorization: `Bearer ${op.token}` } }); await route.abort("failed");
  });
  await crear(page).click();
  await page.waitForTimeout(6000);
  await page.unroute("**/api/roadside-assistances");
  const total = Number(sql(`SELECT count(*) FROM assist_borradores_alta WHERE usuario = '${op.usuario}' AND estado = 'convertido'`));
  const pantalla = await page.locator("body").innerText();
  ok("respuesta perdida con captura → una asistencia, nunca «no creada»", total === 1 && !/no se ha creado/i.test(pantalla), `${total}`);
  await page.screenshot({ path: `${OUT}/13-incierta-recuperada.png` });
  await ctx.close();
}

// 6. Aislamiento entre operadores.
{
  const a = opCaptura;
  const b = nuevoOperador("ajeno");
  await verificarTelefono(b);
  const bor = sql(`SELECT id FROM assist_borradores_alta WHERE usuario = '${a.usuario}' ORDER BY "creadoAtMs" DESC LIMIT 1`);
  const r1 = await api(b, `/borradores/${bor}`);
  ok("otro operador no ve el borrador ajeno", r1.status === 404 || r1.status === 403, `${r1.status}`);
  const ses = sql(`SELECT c."sesionId" FROM assist_capturas c WHERE c."borradorId" = '${bor}' LIMIT 1`);
  const r2 = await api(b, `/capturas/${ses}`);
  ok("otro operador no ve la captura ajena", r2.status === 404 || r2.status === 403, `${r2.status}`);
  // Los mensajes de B no entran en la captura de A.
  const { ctx, page } = await abrir(b);
  await page.click("[data-testid=empezar-captura]");
  await esperarTexto(page, "[data-testid=estado-captura]", /Activa/);
  simular(a, "texto", "esto es de A");
  await page.waitForTimeout(5000);
  ok("mensajes de otro teléfono no entran en mi captura", !/1\s*mensaje/.test(await texto(page, "[data-testid=contadores-captura]")));
  await ctx.close();
}

// 7. Teclado abierto: la barra deja de estar fija (no tapa el campo).
{
  const op = nuevoOperador("teclado");
  const { ctx, page } = await abrir(op);
  await campo(page, "Cliente (empresa del servicio)").click();
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, "height", { value: window.innerHeight - 300, configurable: true });
    window.visualViewport.dispatchEvent(new Event("resize"));
  });
  await page.waitForTimeout(500);
  const pos = await page.evaluate(() => getComputedStyle(document.querySelector("[data-testid=barra-crear]")).position);
  ok("teclado abierto → la barra no está fija", pos !== "fixed", pos);
  await page.screenshot({ path: `${OUT}/14-teclado-abierto.png` });
  // Más datos.
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, "height", { value: window.innerHeight, configurable: true });
    window.visualViewport.dispatchEvent(new Event("resize"));
  });
  await page.click("[data-testid=mas-datos]");
  await page.waitForTimeout(400);
  ok("«Más datos» abre observaciones y subcontrata", await page.getByText(/Observaciones/i).first().isVisible());
  await page.screenshot({ path: `${OUT}/15-formulario-completo.png`, fullPage: true });
  await ctx.close();
}

// 8. Regresión de escritorio: sin bloque de captura y el alta de siempre.
{
  const op = nuevoOperador("escritorio");
  const { ctx, page } = await abrir(op, { dispositivo: { viewport: { width: 1366, height: 900 } } });
  ok("escritorio → sin bloque de captura ni barra fija", (await page.locator("[data-testid=bloque-captura]").count()) === 0
    && (await page.evaluate(() => getComputedStyle(document.querySelector("[data-testid=barra-crear]")).position)) !== "fixed");
  const nombre = `E2E escritorio ${sufijo}`;
  await campo(page, "Cliente (empresa del servicio)").fill(nombre);
  await crear(page).click();
  await page.waitForTimeout(3000);
  ok("escritorio → alta normal", cuantas(`"customerName" = '${nombre}'`) === 1);
  await page.screenshot({ path: `${OUT}/16-escritorio.png` });
  await ctx.close();
}

ok("errores de JavaScript en la página", errores.length === 0, errores.join(" | "));
console.log("\n" + res.join("\n"));
await browser.close();
process.exit(res.some((r) => r.startsWith("MAL")) ? 1 : 0);
