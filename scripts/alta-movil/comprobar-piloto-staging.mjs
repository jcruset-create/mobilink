// Comprobación en navegador (iPhone) de lo que se añade para el PILOTO EN STAGING:
// simulador de WhatsApp entrante, mensajes sin asignar desde el alta, archivado
// de fotos y documentos reales, Webfleet y push simulados, duplicados y retrasos.
//
// NO es parte de la CI. En LOCAL, con el servidor en modo staging:
//   1. node scripts/alta-movil/dobles-locales.mjs           (auth, IA, almacén)
//   2. Base local marcada:  ALTER DATABASE mobilink_e2e SET mobilink.entorno = 'pruebas';
//      Servidor con MOBILINK_ENTORNO=staging ALTA_SIMULADOR=1 WEBFLEET_SIMULADO=1
//      PUBLIC_APP_URL=http://localhost:4000 SUPABASE_URL=http://127.0.0.1:54399
//      (sin TWILIO_WHATSAPP_FROM) y el resto como en comprobar-captura-iphone.mjs.
//   3. Panel con VITE_ALTA_MOVIL_V2=1 (puerto 5174).
//   4. node scripts/alta-movil/comprobar-piloto-staging.mjs <carpeta-capturas>
import { createRequire } from "node:module";
import { createHash, randomInt } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const PANEL = process.env.BASE_PANEL ?? "http://localhost:5174";
const API = process.env.BASE_API ?? "http://localhost:4000";
const DB = process.env.DATABASE_URL ?? "postgresql://mobilink:mobilink@localhost:5432/mobilink_e2e";
const ADMIN = process.env.ADMIN_PASSWORD_LOCAL ?? "clave-local-pruebas";
if (/render\.com|supabase\.co|mobilink\.es|onrender/.test(PANEL + API + DB)) throw new Error("Solo en local");
const OUT = process.argv[2] ?? ".";
mkdirSync(OUT, { recursive: true });

const sql = (q) => execFileSync("psql", [DB, "-tAc", q]).toString().trim();
const res = [];
const ok = (nombre, cond, extra = "") => { res.push(`${cond ? "OK " : "MAL"} ${nombre}${extra ? " · " + extra : ""}`); console.log(res.at(-1)); };
const sufijo = Date.now().toString(36);

function uuidDe(token) {
  const h = createHash("sha256").update(`doble-local:${token}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
function nuevoOperador(nombre) {
  const token = `operador-e2e-${sufijo}-${nombre}`;
  sql(`INSERT INTO app_usuarios (id, username, nombre, empresa_id, activo) VALUES ('${uuidDe(token)}', '${token}', 'E2E ${nombre}', '00000000-0000-4000-a000-000000000001', true) ON CONFLICT (id) DO NOTHING`);
  // Como en staging: el operador pertenece al taller de pruebas (sin taller no ve asistencias).
  sql(`INSERT INTO assist_panel_users ("userId", username, "tallerId", "esAdmin", "updatedAtMs") VALUES ('${uuidDe(token)}', '${token}', 1, false, 0) ON CONFLICT ("userId") DO NOTHING`);
  return { token, usuario: `usuario:${uuidDe(token)}`, telefono: `+3469${String(randomInt(1e6, 1e7))}` };
}
async function api(op, ruta, metodo = "GET", cuerpo) {
  const r = await fetch(`${API}${ruta}`, {
    method: metodo,
    headers: { authorization: `Bearer ${op.token}`, "x-admin-token": ADMIN, "content-type": "application/json" },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

const browser = await chromium.launch();
const errores = [];
async function contexto(op) {
  const ctx = await browser.newContext({ ...devices["iPhone 13"] });
  await ctx.addInitScript(([admin, token]) => {
    localStorage.setItem("sea-authenticated", "true");
    localStorage.setItem("sea-admin-token", admin);
    localStorage.setItem("sea-role", "admin");
    // La sesión del panel (Supabase) que también usa el simulador.
    localStorage.setItem("sb-127-auth-token", JSON.stringify({ access_token: token }));
  }, [ADMIN, op.token]);
  await ctx.route(`${API}/**`, (r) => r.continue({ headers: { ...r.request().headers(), authorization: `Bearer ${op.token}` } }));
  return ctx;
}
async function abrirAlta(ctx) {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errores.push(String(e)));
  page.on("dialog", (d) => void d.accept());
  await page.goto(`${PANEL}/asistencias`);
  await page.getByText("Cliente (empresa del servicio)").waitFor({ timeout: 20000 });
  await page.waitForTimeout(1500);
  return page;
}
async function abrirSimulador(ctx) {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errores.push(String(e)));
  await page.goto(`${API}/pruebas/simulador-whatsapp`);
  await page.locator("#todo").waitFor({ state: "visible", timeout: 15000 });
  return page;
}
async function pulsar(sim, preset, { de } = {}) {
  if (de) await sim.selectOption("#de", de);
  await sim.click(`button[data-p=${preset}]`);
  const fin = Date.now() + 30000;
  while (Date.now() < fin) {
    const t = (await sim.textContent("#estado")) ?? "";
    if (/Enviado|Programado|No se ha podido/.test(t)) return t;
    await sim.waitForTimeout(300);
  }
  return "sin respuesta";
}
const texto = async (page, sel) => ((await page.locator(sel).first().textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
async function esperarTexto(page, sel, re, ms = 15000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) { if (re.test(await texto(page, sel))) return true; await page.waitForTimeout(300); }
  return false;
}
const crear = (page) => page.locator("[data-testid=crear-asistencia]");
const ultimaDe = (op) => sql(`SELECT "asistenciaId" FROM assist_borradores_alta WHERE usuario = '${op.usuario}' AND estado = 'convertido' ORDER BY "actualizadoAtMs" DESC LIMIT 1`);

// ═════════════════════════════════════════════════════════════════════════════
// 1. Registro del teléfono con el simulador, captura con ráfaga, IA, operario y furgoneta, alta y ficha.
const opA = nuevoOperador("piloto");
{
  const ctx = await contexto(opA);
  const alta = await abrirAlta(ctx);
  await alta.fill("[data-testid=telefono-reenvio]", opA.telefono);
  await alta.click("[data-testid=pedir-codigo]");
  await alta.locator("[data-testid=codigo-verificacion]").waitFor({ timeout: 10000 });
  const codigo = ((await texto(alta, "[data-testid=codigo-verificacion]")).match(/MOBILINK VERIFICAR (\d{6})/) ?? [])[1];
  ok("staging: junto al código se ofrece el simulador (no hay número de WhatsApp)", await alta.locator("[data-testid=abrir-simulador-codigo]").isVisible());
  ok("…y el enlace es la página del simulador", (await alta.getAttribute("[data-testid=abrir-simulador-codigo]", "href")) === "/pruebas/simulador-whatsapp");
  const sim = await abrirSimulador(ctx);
  ok("simulador: entra con la sesión del panel y ve su teléfono pendiente", (await texto(sim, "#de")).includes(`${opA.telefono} (pendiente)`));
  await sim.fill("#codigo", codigo);
  const r = await pulsar(sim, "codigo", { de: opA.telefono });
  ok("simulador: enviar el código de verificación", /Enviado/.test(r), r);
  await sim.screenshot({ path: `${OUT}/S01-simulador.png`, fullPage: true });
  await alta.bringToFront();
  ok("el alta se entera sola: teléfono verificado → «Empezar captura»", await alta.locator("[data-testid=empezar-captura]:not([disabled])").waitFor({ timeout: 15000 }).then(() => true, () => false));
  await alta.click("[data-testid=empezar-captura]");
  await esperarTexto(alta, "[data-testid=estado-captura]", /Activa/);
  ok("captura activa: «Abrir simulador» en lugar de «Abrir WhatsApp»", (await alta.locator("[data-testid=abrir-simulador]").isVisible()) && (await alta.locator("[data-testid=abrir-whatsapp]").count()) === 0);
  await alta.locator("[data-testid=bloque-captura]").screenshot({ path: `${OUT}/S02-captura-con-simulador.png` });

  await sim.bringToFront();
  await sim.reload();
  await sim.locator("#todo").waitFor({ state: "visible" });
  const r2 = await pulsar(sim, "rafaga", { de: opA.telefono });
  ok("simulador: ráfaga completa (texto, avería, GPS, 2 fotos y PDF)", /Enviado/.test(r2), r2);
  await alta.bringToFront();
  ok("contadores: 6 mensajes, 2 fotos, 1 documento, 1 ubicación",
    await esperarTexto(alta, "[data-testid=contadores-captura]", /6\s*mensajes\s*2\s*fotos\s*1\s*doc\.\s*1\s*ubic/, 20000), await texto(alta, "[data-testid=contadores-captura]"));
  const ses = sql(`SELECT c."sesionId" FROM assist_capturas c WHERE c.usuario = '${opA.usuario}' ORDER BY c."sesionId" DESC LIMIT 1`);
  const adj = sql(`SELECT count(*) FILTER (WHERE m.media_stored_url IS NOT NULL) || '/' || count(*) FROM whatsapp_capture_messages m WHERE m.session_id = ${ses} AND m.message_type IN ('image','document')`);
  ok("fotos y PDF REALES guardados en el almacén (no URL ficticia)", adj === "3/3", adj);
  await alta.click("[data-testid=terminar-analizar]");
  ok("terminar y analizar → analizado", await esperarTexto(alta, "[data-testid=estado-analisis]", /Analizado/, 30000));
  await alta.waitForTimeout(1500);
  await alta.screenshot({ path: `${OUT}/S03-resultado-ia.png` });

  // Operario y furgoneta (Webfleet simulado).
  const tecnico = alta.locator("label", { hasText: /^Operario/ }).locator("select").first();
  await tecnico.selectOption("PRUEBAS Técnico Ana");
  // El texto de la etiqueta incluye las opciones: se busca por el <span> exacto.
  const furgo = alta.locator("label").filter({ has: alta.locator("span", { hasText: /^Furgoneta$/ }) }).locator("select").first();
  await furgo.selectOption("PRUEBAS Furgoneta 1");
  const wf = alta.locator("label", { hasText: "Furgoneta Webfleet" }).locator("select").first();
  const opcionesWf = await wf.locator("option").allTextContents();
  ok("Webfleet simulado: las furgonetas SIM-… aparecen para elegir", opcionesWf.some((o) => /SIM-0001/.test(o)), opcionesWf.join(" | "));
  await wf.selectOption("SIM-0001").catch(() => {});
  if (await alta.locator("[data-testid=confirmar-seguimiento] input").count()) await alta.click("[data-testid=confirmar-seguimiento] input");
  await alta.screenshot({ path: `${OUT}/S04-alta-completa.png`, fullPage: true });
  await crear(alta).click();
  await alta.waitForTimeout(5000);
  const id = ultimaDe(opA);
  ok("alta creada con la captura", Boolean(id), `#${id}`);
  const fila = id ? sql(`SELECT "assignedTechName" || '|' || coalesce("assignedVehicleName", '') || '|' || coalesce("webfleetVehicleId", '') FROM roadside_assistances WHERE id = ${id}`) : "";
  ok("…con operario, furgoneta y Webfleet asignados", /^PRUEBAS Técnico Ana\|PRUEBAS Furgoneta 1\|SIM-0001$/.test(fila), fila);
  // El archivado lo hace un proceso que pasa cada minuto: se espera hasta 90 s.
  let archivados = "0";
  for (let i = 0; id && i < 90 && Number(archivados) < 6; i++) {
    archivados = sql(`SELECT count(*) FROM assist_captura_archivados WHERE "asistenciaId" = ${id}`);
    if (Number(archivados) < 6) await alta.waitForTimeout(1000);
  }
  ok("archivado: lo capturado queda en la asistencia", Number(archivados) >= 6, archivados);
  const est = await api(opA, "/api/pruebas/simulador/estado");
  ok("aviso push al técnico SIMULADO (se ve en el simulador)", (est.json?.push ?? []).some((p) => p.tecnico === "PRUEBAS Técnico Ana"), JSON.stringify((est.json?.push ?? [])[0] ?? {}));
  const paso = id ? sql(`SELECT coalesce(pasos::text, '') FROM assist_altas_idempotentes WHERE "asistenciaId" = ${id} LIMIT 1`) : "";
  ok("…y queda anotado como enviado en el alta idempotente", /push.*enviado/.test(paso), paso.slice(0, 200));
  const veh = await api(opA, "/api/webfleet/vehicles");
  const sim1 = (veh.json ?? []).find((v) => v.objectno === "SIM-0001");
  ok("Webfleet simulado: posición de la furgoneta asignada", sim1 && Number.isFinite(sim1.lat) && /SIMULADA/.test(sim1.postext ?? ""), JSON.stringify(sim1 ?? veh.status));
  await alta.evaluate(() => window.scrollTo(0, 0));
  await alta.waitForTimeout(800);
  await alta.screenshot({ path: `${OUT}/S05-ficha.png`, fullPage: true });

  // Ocupación: en la siguiente alta, Ana sale con lo que lleva.
  await alta.reload();
  await alta.getByText("Cliente (empresa del servicio)").waitFor({ timeout: 20000 });
  // La lista de asistencias llega después del formulario: se espera hasta 20 s.
  let ana = "";
  for (let i = 0; i < 20; i++) {
    const opciones = await alta.locator("label", { hasText: /^Operario/ }).locator("select option").allTextContents();
    ana = opciones.find((o) => o.includes("PRUEBAS Técnico Ana")) ?? "";
    if (ana.includes("· en la #")) break;
    await alta.waitForTimeout(1000);
  }
  ok("ocupación: el técnico asignado sale con lo que lleva", ana !== "PRUEBAS Técnico Ana" && ana.length > "PRUEBAS Técnico Ana".length, ana);
  await ctx.close();
}

// 2. Mensajes sin asignar desde el iPhone: ver, añadir a este alta, descartar. Y aislamiento.
const opB = nuevoOperador("sinasignar");
{
  const r = await api(opB, "/api/assist/captura-v2/telefonos", "POST", { telefono: opB.telefono, etiqueta: "E2E" });
  const ctx = await contexto(opB);
  const sim = await abrirSimulador(ctx);
  await sim.fill("#codigo", r.json.codigoVerificacion);
  await pulsar(sim, "codigo", { de: opB.telefono });
  const alta = await abrirAlta(ctx);
  await alta.locator("[data-testid=empezar-captura]:not([disabled])").waitFor({ timeout: 15000 });
  await alta.click("[data-testid=empezar-captura]");
  await esperarTexto(alta, "[data-testid=estado-captura]", /Activa/);
  await sim.bringToFront(); await sim.reload(); await sim.locator("#todo").waitFor({ state: "visible" });
  await pulsar(sim, "conductor", { de: opB.telefono });
  await alta.bringToFront();
  await esperarTexto(alta, "[data-testid=contadores-captura]", /^1\s*mensaje/);
  await alta.click("[data-testid=pausar-captura]");
  await esperarTexto(alta, "[data-testid=estado-captura]", /Pausada/);
  // Llegan con la captura en pausa → sin asignar (no se asignan solos).
  await sim.bringToFront(); await sim.reload(); await sim.locator("#todo").waitFor({ state: "visible" });
  await pulsar(sim, "averia", { de: opB.telefono });
  await pulsar(sim, "fotoRemolque", { de: opB.telefono });
  await alta.bringToFront();
  ok("con la captura en pausa → «2 mensajes pendientes de asignar»", await esperarTexto(alta, "[data-testid=sin-asignar]", /2 mensajes pendientes/, 15000), await texto(alta, "[data-testid=sin-asignar]"));
  ok("…y no se han asignado solos (sigue 1 mensaje)", /^1\s*mensaje/.test(await texto(alta, "[data-testid=contadores-captura]")));
  await alta.click("[data-testid=abrir-sin-asignar]");
  await alta.locator("[data-testid=mensaje-sin-asignar]").first().waitFor();
  ok("se ve el mensaje original", /Pinchazo en la rueda delantera/.test(await texto(alta, "[data-testid=lista-sin-asignar]")));
  ok("se ve la hora de recepción", /hoy a las \d{2}:\d{2}/.test(await texto(alta, "[data-testid=lista-sin-asignar]")));
  ok("se ve la foto (archivada en el almacén de pruebas)", await alta.locator("[data-testid=foto-sin-asignar] img").first().evaluate((i) => i.complete && i.naturalWidth > 0).catch(() => false));
  ok("se marca como posible de esta captura, sin asignarlo", /Posible de esta captura/.test(await texto(alta, "[data-testid=lista-sin-asignar]")));
  await alta.locator("[data-testid=lista-sin-asignar]").screenshot({ path: `${OUT}/S06-sin-asignar.png` });
  // Añadir el de texto, con confirmación.
  const textoSid = await alta.locator("[data-testid=mensaje-sin-asignar]", { hasText: "Pinchazo" }).getAttribute("data-sid");
  await alta.locator(`[data-sid="${textoSid}"] [data-testid=anadir-sin-asignar]`).click();
  ok("«A este alta» pide confirmación", await alta.locator(`[data-sid="${textoSid}"] [data-testid=confirmar-sin-asignar]`).isVisible());
  await alta.locator(`[data-sid="${textoSid}"] [data-testid=confirmar-sin-asignar]`).screenshot({ path: `${OUT}/S07-confirmar-anadir.png` });
  await alta.locator(`[data-sid="${textoSid}"] [data-testid=confirmar-accion-sin-asignar]`).click();
  ok("añadido → la captura pasa a 2 mensajes", await esperarTexto(alta, "[data-testid=contadores-captura]", /^2\s*mensajes/, 10000), await texto(alta, "[data-testid=contadores-captura]"));
  ok("…registrado como asignado a mano", sql(`SELECT estado || '|' || (SELECT motivo FROM assist_captura_movimientos WHERE "messageSid" = '${textoSid}' LIMIT 1) FROM assist_captura_sin_asignar WHERE "messageSid" = '${textoSid}'`) === "asignado|asignado_a_mano");
  // Descartar la foto, con confirmación.
  const fotoSid = await alta.locator("[data-testid=mensaje-sin-asignar]").first().getAttribute("data-sid");
  await alta.locator(`[data-sid="${fotoSid}"] [data-testid=descartar-sin-asignar]`).click();
  await alta.locator(`[data-sid="${fotoSid}"] [data-testid=cancelar-sin-asignar]`).click();
  ok("«Dejar sin asignar» no cambia nada", sql(`SELECT estado FROM assist_captura_sin_asignar WHERE "messageSid" = '${fotoSid}'`) === "pendiente");
  await alta.locator(`[data-sid="${fotoSid}"] [data-testid=descartar-sin-asignar]`).click();
  await alta.locator(`[data-sid="${fotoSid}"] [data-testid=confirmar-accion-sin-asignar]`).click();
  await alta.waitForTimeout(1500);
  ok("descartar (confirmado) → descartado, no borrado, y desaparece de la lista",
    sql(`SELECT estado FROM assist_captura_sin_asignar WHERE "messageSid" = '${fotoSid}'`) === "descartado" && (await alta.locator("[data-testid=sin-asignar]").count()) === 0);
  ok("…queda en el registro de accesos", Number(sql(`SELECT count(*) FROM assist_capturav2_registro WHERE accion = 'mensaje_descartado' AND "recursoId" = '${fotoSid}'`)) === 1);
  // Aislamiento: otro operador no ve ni puede tocar estos mensajes.
  const opC = nuevoOperador("ajeno");
  const otro = await api(opC, "/api/assist/captura-v2/sin-asignar");
  ok("otro operador no ve los sin asignar ajenos", otro.status === 200 && !(otro.json?.mensajes ?? []).some((m) => m.messageSid === fotoSid || m.messageSid === textoSid));
  const usar = await api(opC, "/api/pruebas/simulador/enviar", "POST", { de: opB.telefono, mensajes: [{ tipo: "texto", texto: "intruso" }] });
  ok("el simulador no deja enviar desde el teléfono de otro operador", usar.status === 403, `${usar.status}`);

  // 3. Duplicado y retrasado.
  await alta.click("[data-testid=reanudar-captura]");
  await esperarTexto(alta, "[data-testid=estado-captura]", /Activa/);
  await sim.bringToFront(); await sim.reload(); await sim.locator("#todo").waitFor({ state: "visible" });
  const dup = await pulsar(sim, "duplicado", { de: opB.telefono });
  ok("simulador: mensaje duplicado (mismo MessageSid dos veces)", /Enviado/.test(dup) && /duplicado/.test(await texto(sim, "#registro")));
  await alta.bringToFront();
  ok("el duplicado cuenta UNA vez (3 mensajes, no 4)", await esperarTexto(alta, "[data-testid=contadores-captura]", /^3\s*mensajes/, 10000) && !(await esperarTexto(alta, "[data-testid=contadores-captura]", /^4\s*mensajes/, 4000)));
  await sim.bringToFront();
  await sim.selectOption("#retraso", "30");
  const ret = await pulsar(sim, "retrasado", { de: opB.telefono });
  ok("simulador: mensaje retrasado programado", /Programado: llegará en 30 s/.test(ret), ret);
  await alta.bringToFront();
  ok("…no ha llegado aún", !(await esperarTexto(alta, "[data-testid=contadores-captura]", /^4\s*mensajes/, 5000)));
  ok("…llega al cabo de 30 s", await esperarTexto(alta, "[data-testid=contadores-captura]", /^4\s*mensajes/, 40000), await texto(alta, "[data-testid=contadores-captura]"));

  // Foto y PDF propios, elegidos con el selector de ficheros de la página (como en Safari).
  await sim.bringToFront();
  const raiz = new URL("../../server/assist/simulador/ficheros/", import.meta.url).pathname;
  // Foto «del iPhone» con ubicación GPS y modelo en el EXIF: tiene que llegar sin ellos.
  const sharp = createRequire(import.meta.url)("sharp");
  const conGps = await sharp(`${raiz}foto-remolque.jpg`)
    .withExif({ IFD0: { Make: "Apple", Model: "iPhone 13" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "40/1 25/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "3/1 42/1 0/1" } })
    .jpeg().toBuffer();
  await sim.setInputFiles("#propio", { name: "IMG_0001.JPG", mimeType: "image/jpeg", buffer: conGps });
  await sim.fill("#propioTexto", "Foto hecha ahora (prueba)");
  const fp = await pulsar(sim, "propio", { de: opB.telefono });
  ok("simulador: foto propia elegida en el iPhone", /Enviado/.test(fp), fp);
  await sim.setInputFiles("#propio", `${raiz}parte-prueba.pdf`);
  await sim.fill("#propioTexto", "");
  const dp = await pulsar(sim, "propio", { de: opB.telefono });
  ok("simulador: PDF propio elegido en el iPhone", /Enviado/.test(dp), dp);
  await sim.setInputFiles("#propio", { name: "no-es-foto.gif", mimeType: "image/jpeg", buffer: Buffer.from("GIF89a no es una foto") });
  const malo = await pulsar(sim, "propio", { de: opB.telefono });
  ok("…un fichero que no es foto ni PDF se rechaza aunque diga que es JPEG", /no se admite: solo fotos JPEG o PNG, o documentos PDF/.test(malo), malo);
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic", "latin1"), Buffer.alloc(64)]);
  await sim.setInputFiles("#propio", { name: "IMG_0002.HEIC", mimeType: "image/heic", buffer: heic });
  const h1 = await pulsar(sim, "propio", { de: opB.telefono });
  ok("…una foto HEIC se rechaza en el iPhone y explica cómo enviarla", /HEIC.*Fototeca/.test(h1), h1);
  await sim.setInputFiles("#propio", { name: "IMG_0003.JPG", mimeType: "image/jpeg", buffer: heic });
  const h2 = await pulsar(sim, "propio", { de: opB.telefono });
  ok("…y también en el servidor si llega con nombre de JPEG", /HEIC.*Fototeca/.test(h2), h2);
  await sim.setInputFiles("#propio", { name: "grande.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(7.5 * 1024 * 1024, 0xff) });
  const g = await pulsar(sim, "propio", { de: opB.telefono });
  ok("…una de más de 7 MB se rechaza con su tamaño", /pasa de 7 MB \(7\.5 MB\)/.test(g), g);
  await alta.bringToFront();
  ok("…la foto y el PDF propios entran en la captura", await esperarTexto(alta, "[data-testid=contadores-captura]", /^6\s*mensajes\s*1\s*foto\s*1\s*doc/, 20000), await texto(alta, "[data-testid=contadores-captura]"));
  const propios = sql(`SELECT count(m.media_stored_url) || '/' || count(*) FROM whatsapp_capture_messages m WHERE m.media_url LIKE '%/simulador/%' AND m.id >= (SELECT max(id) FROM whatsapp_capture_messages WHERE text_content = 'Foto hecha ahora (prueba)')`);
  ok("…y quedan guardados en el almacén de pruebas", propios === "2/2", propios);
  const guardada = sql(`SELECT media_stored_url FROM whatsapp_capture_messages WHERE text_content = 'Foto hecha ahora (prueba)' ORDER BY id DESC LIMIT 1`);
  const bytes = guardada ? Buffer.from(await (await fetch(guardada)).arrayBuffer()) : Buffer.alloc(0);
  ok("…la foto guardada ya no lleva EXIF (ni ubicación GPS ni modelo de teléfono)",
    bytes.length > 1000 && bytes[0] === 0xff && !bytes.includes(Buffer.from("Exif\0\0", "latin1")) && !bytes.includes(Buffer.from("iPhone 13")), `${bytes.length} bytes`);
  await ctx.close();
}

ok("sin errores de JavaScript en las páginas", errores.length === 0, errores.slice(0, 3).join(" | "));
await browser.close();
const mal = res.filter((l) => l.startsWith("MAL"));
console.log(`\n${res.length - mal.length}/${res.length} OK`);
process.exit(mal.length ? 1 : 0);
