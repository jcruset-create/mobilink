// Comprobación en navegador, con la pantalla de un iPhone, del alta segura (A2).
//
// NO es parte de la CI: necesita el servidor y el panel en marcha en local.
// Nunca contra producción: crea asistencias de prueba.
//
//   1. Base de pruebas local (la de las pruebas de integración).
//   2. Panel compilado con valores ficticios:
//        VITE_SUPABASE_URL=http://supabase.invalid VITE_SUPABASE_ANON_KEY=x npx vite build
//   3. Servidor, sin credenciales de Twilio y con A2 encendido:
//        PORT=4100 DATABASE_URL=… ADMIN_PASSWORD=clave-local-pruebas \
//        ASSIST_ALTA_IDEMPOTENTE=1 ASSIST_WHATSAPP_MODO=simulado npx tsx server/index.ts
//   4. node scripts/alta-movil/comprobar-alta-iphone.mjs <carpeta-capturas>
//
// Casos: doble pulsación, respuesta perdida, sin red, recarga con borrador,
// vuelta desde WhatsApp, cambio de datos tras envío incierto y cobertura lenta.
import { createRequire } from "node:module";
const { chromium, devices } = createRequire(import.meta.url)("playwright");
import { execFileSync } from "node:child_process";

const BASE = process.env.BASE_PRUEBAS ?? "http://localhost:4100";
const DB = process.env.DATABASE_URL ?? "postgresql://mobilink:mobilink@localhost:5432/mobilink_test";
if (/render\.com|supabase\.co|mobilink-solutions/.test(BASE + DB)) throw new Error("Solo en local");
const OUT = process.argv[2] ?? ".";
const sql = (q) => execFileSync("psql", [DB, "-tAc", q]).toString().trim();
const cuantas = (nombre) => Number(sql(`SELECT count(*) FROM roadside_assistances WHERE "customerName" = '${nombre}'`));
const res = [];
const ok = (nombre, cond, extra = "") => { res.push(`${cond ? "OK " : "MAL"} ${nombre}${extra ? " · " + extra : ""}`); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices["iPhone 13"] });
await ctx.addInitScript(() => {
  if (!sessionStorage.getItem("iniciado")) {
    localStorage.setItem("sea-authenticated", "true");
    localStorage.setItem("sea-admin-token", "clave-local-pruebas"); // ADMIN_PASSWORD del servidor local
    localStorage.setItem("sea-role", "admin");
    sessionStorage.setItem("iniciado", "1");
  }
});
const page = await ctx.newPage();
const errores = [];
page.on("pageerror", (e) => errores.push(String(e)));

async function abrirNueva() {
  await page.goto(`${BASE}/asistencias`);
  await page.getByText("Cliente (empresa del servicio)").waitFor({ timeout: 20000 });
  await page.waitForTimeout(1500); // que termine la revisión de pendientes al abrir
}
const campo = (texto) => page.locator("label", { hasText: texto }).locator("input").first();
async function rellenar(nombre) {
  await campo("Cliente (empresa del servicio)").fill(nombre);
  await campo("Telefono WhatsApp (conductor)").fill("+34600111222");
}
const crear = () => page.getByRole("button", { name: /Crear asistencia|Guardando/ }).last();
const POST = (r) => r.request().method() === "POST" && new URL(r.request().url()).pathname === "/api/roadside-assistances";
const sufijo = Date.now();

// 1. Doble pulsación.
await abrirNueva();
const n1 = `E2E doble ${sufijo}`;
await rellenar(n1);
await crear().dblclick();
await page.waitForTimeout(2500);
ok("doble pulsación → una asistencia", cuantas(n1) === 1, `${cuantas(n1)}`);

// 2. El servidor la crea y la respuesta se pierde.
await abrirNueva();
const n2 = `E2E respuesta perdida ${sufijo}`;
await rellenar(n2);
await page.route("**/api/roadside-assistances", async (route) => {
  if (!POST(route)) return route.continue();
  await route.fetch();          // llega al servidor y se crea…
  await route.abort("failed");  // …pero la respuesta no vuelve
});
await crear().click();
await page.getByText(/se había creado aunque no llegó la respuesta/).waitFor({ timeout: 15000 });
await page.unroute("**/api/roadside-assistances");
ok("respuesta perdida → recuperada sin duplicar", cuantas(n2) === 1, `${cuantas(n2)}`);
await page.screenshot({ path: `${OUT}/2-recuperada.png` });

// 3. Sin red antes de enviar → incierta, recargar, datos restaurados, crear una.
await abrirNueva();
const n3 = `E2E sin red ${sufijo}`;
await rellenar(n3);
await page.route("**/api/roadside-assistances", (route) => (POST(route) ? route.abort("internetdisconnected") : route.continue()));
await page.route("**/api/assist/alta-idempotente/clave/**", (route) => route.abort("internetdisconnected"));
await crear().click();
await page.getByText(/No sabemos si la asistencia se ha creado/).waitFor({ timeout: 15000 });
ok("sin red → aviso de incierta y datos conservados", (await campo("Cliente (empresa del servicio)").inputValue()) === n3);
await page.screenshot({ path: `${OUT}/3-incierta.png` });
await page.unroute("**/api/roadside-assistances");
await page.unroute("**/api/assist/alta-idempotente/clave/**");
// Recargar (como cerrar y abrir Safari): el borrador vuelve.
await abrirNueva();
await page.getByText(/Hay un alta sin confirmar/).waitFor({ timeout: 10000 });
ok("tras recargar → borrador restaurado", (await campo("Cliente (empresa del servicio)").inputValue()) === n3);
await page.screenshot({ path: `${OUT}/3-restaurado.png` });
await crear().click();
await page.waitForTimeout(2500);
ok("reintento tras recargar → una asistencia", cuantas(n3) === 1, `${cuantas(n3)}`);

// 4. Safari → WhatsApp → Safari: respuesta perdida y sin poder consultar; al volver, se recupera.
await abrirNueva();
const n4 = `E2E vuelta de WhatsApp ${sufijo}`;
await rellenar(n4);
await page.route("**/api/roadside-assistances", async (route) => {
  if (!POST(route)) return route.continue();
  await route.fetch(); await route.abort("failed");
});
await page.route("**/api/assist/alta-idempotente/clave/**", (route) => route.abort("internetdisconnected"));
await crear().click();
await page.getByText(/No sabemos si la asistencia se ha creado/).waitFor({ timeout: 15000 });
await page.unroute("**/api/roadside-assistances");
await page.unroute("**/api/assist/alta-idempotente/clave/**");
// Vuelta a la pestaña.
await page.evaluate(() => { window.dispatchEvent(new Event("pageshow")); });
await page.getByText(/ya estaba creada: se ha recuperado sin duplicarla/).waitFor({ timeout: 10000 });
ok("vuelta de WhatsApp → recuperada", cuantas(n4) === 1, `${cuantas(n4)}`);

// 5. Cambiar datos después de un envío incierto que sí se creó → conflicto, sin segunda.
await abrirNueva();
const n5 = `E2E cambio ${sufijo}`;
await rellenar(n5);
await page.route("**/api/roadside-assistances", async (route) => {
  if (!POST(route)) return route.continue();
  await route.fetch(); await route.abort("failed");
});
await page.route("**/api/assist/alta-idempotente/clave/**", (route) => route.abort("internetdisconnected"));
await crear().click();
await page.getByText(/No sabemos si la asistencia se ha creado/).waitFor({ timeout: 15000 });
await page.unroute("**/api/roadside-assistances");
await page.unroute("**/api/assist/alta-idempotente/clave/**");
await campo("Telefono WhatsApp (conductor)").fill("+34600999888");
// Evitar que la revisión al volver lo resuelva antes de pulsar: se pulsa ya.
await crear().click();
await page.waitForTimeout(2500);
const total5 = Number(sql(`SELECT count(*) FROM roadside_assistances WHERE "customerName" = '${n5}'`));
const textoPantalla = await page.locator("body").innerText();
ok("datos cambiados tras incierta → sin segunda asistencia", total5 === 1, `${total5}`);
ok("…y se explica qué pasó", /ya se creó|ya estaba creada|se había creado/.test(textoPantalla));
await page.screenshot({ path: `${OUT}/5-cambio.png` });

// 6. Cobertura lenta (3G): el alta tarda pero se crea una.
await abrirNueva();
const n6 = `E2E lenta ${sufijo}`;
await rellenar(n6);
await page.route("**/api/roadside-assistances", async (route) => {
  if (!POST(route)) return route.continue();
  await new Promise((r) => setTimeout(r, 6000));
  await route.continue();
});
await crear().click();
await crear().click().catch(() => {});
await page.waitForTimeout(9000);
await page.unroute("**/api/roadside-assistances");
ok("cobertura lenta + segunda pulsación → una asistencia", cuantas(n6) === 1, `${cuantas(n6)}`);

ok("errores de JavaScript en la página", errores.length === 0, errores.join(" | "));

console.log(res.join("\n"));
await browser.close();
