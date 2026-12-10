#!/usr/bin/env node
/**
 * Alta móvil y WhatsApp · dobles LOCALES para probar sin servicios reales.
 *
 *   · Supabase Auth: `GET /auth/v1/user` contesta con un usuario ficticio
 *     según el token («Bearer operador-1» → usuario 1). Permite probar la
 *     «sesión personal» de la captura v2 sin Supabase.
 *   · IA: `POST /v1/responses` contesta como la API de respuestas con una
 *     extracción hecha con expresiones regulares sobre los mensajes. Nunca
 *     llama a ningún proveedor.
 *   · Enlaces cortos: `GET /corto/<id>` redirige a un Google Maps largo.
 *   · Almacén (Supabase Storage) en memoria: subir, firmar, descargar y
 *     servir, para probar el archivado de fotos y documentos de verdad.
 *
 * SOLO PARA LOCAL O STAGING. Se arranca a mano:
 *   node scripts/alta-movil/dobles-locales.mjs            (puerto 54399)
 * y el servidor se lanza con:
 *   SUPABASE_URL=http://127.0.0.1:54399  OPENAI_BASE_URL=http://127.0.0.1:54399/v1  OPENAI_API_KEY=ficticia
 *
 * Se niega a arrancar si ve variables de producción (MOBILINK_ENTORNO=produccion).
 */
import { createHash } from "node:crypto";
import http from "node:http";

if (String(process.env.MOBILINK_ENTORNO ?? "").toLowerCase().startsWith("prod")) {
  console.error("Estos dobles no se arrancan en producción.");
  process.exit(1);
}

const PUERTO = Number(process.env.PUERTO_DOBLES ?? 54399);

/** UUID estable a partir del token: el mismo token, el mismo usuario. */
function uuidDe(token) {
  const h = createHash("sha256").update(`doble-local:${token}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Extracción de juguete: matrícula, teléfono, avería, conductor, empresa. Solo lo que está escrito. */
function extraer(texto) {
  const campos = {};
  const lineas = texto.split("\n").filter((l) => /^\[M\d+ /.test(l));
  for (const l of lineas) {
    const id = l.match(/^\[(M\d+)/)[1];
    const cuerpo = l.replace(/^\[M\d+ [A-Z]+\]\s*/, "");
    for (const mat of cuerpo.matchAll(/((?:remolque|REMOLQUE|Remolque)\s+)?\b(\d{4}\s?[A-Z]{3}|[A-Z]\d{4}[A-Z]{3}|R-?\d{4}-?[A-Z]{3})\b/g)) {
      const v = mat[2].toUpperCase().replace(/[\s-]/g, "");
      if (mat[1] || v.startsWith("R")) campos.plateRemolque = { valor: v, evidencia: [id], tipo: "literal" };
      else campos.plate = { valor: v, evidencia: [id], tipo: "literal" };
    }
    const tel = cuerpo.match(/(?:\+34\s?)?\b[6-9](?:\s?\d){8}\b/);
    if (tel && /conductor|chofer|móvil|movil|tel/i.test(cuerpo)) campos.conductorTelefono = { valor: tel[0].replace(/\s/g, ""), evidencia: [id], tipo: "literal" };
    const nombre = cuerpo.match(/[Cc]onductor(?:\s+es)?\s+([A-ZÁÉÍÓÚ][a-záéíóúñ]+(?:\s+[A-ZÁÉÍÓÚ][a-záéíóúñ]+)?)/);
    if (nombre) campos.conductorNombre = { valor: nombre[1], evidencia: [id], tipo: "literal" };
    const av = cuerpo.match(/(pinchazo|reventón|reventon|rueda reventada|no arranca|batería|bateria|avería en [^.,]+)/i);
    if (av) campos.descripcionAveria = { valor: av[1][0].toUpperCase() + av[1].slice(1), evidencia: [id], tipo: "literal" };
    const emp = cuerpo.match(/(?:[Ee]mpresa|[Dd]e parte de|[Tt]ransportes)\s+([A-ZÁÉÍÓÚ][\wÁÉÍÓÚáéíóúñ ]{2,40})/);
    if (emp) campos.customerName = { valor: emp[0].replace(/^(empresa|de parte de)\s+/i, "").trim(), evidencia: [id], tipo: "literal" };
    const med = cuerpo.match(/\b(\d{3}\/\d{2}\s?R\s?\d{2}(?:[.,]\d)?)\b/i);
    if (med) campos.neumaticoMedida = { valor: med[1].toUpperCase(), evidencia: [id], tipo: "literal" };
  }
  return { campos, resumen: `Extracción de prueba (doble local) sobre ${lineas.length} mensajes.` };
}

function leerBinario(req) {
  return new Promise((ok) => {
    const trozos = [];
    req.on("data", (d) => trozos.push(d));
    req.on("end", () => ok(Buffer.concat(trozos)));
  });
}

/** Almacén en memoria: «bucket/ruta» → fichero. Se pierde al parar los dobles. */
const almacen = new Map();

function leerCuerpo(req) {
  return new Promise((ok) => {
    let b = "";
    req.on("data", (d) => { b += d; if (b.length > 5e6) req.destroy(); });
    req.on("end", () => ok(b));
  });
}

const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://local");
  const json = (status, cuerpo) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(cuerpo)); };

  if (req.method === "GET" && url.pathname === "/auth/v1/user") {
    const token = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    if (!/^operador-[a-z0-9-]{1,60}$/.test(token)) return json(401, { msg: "token no válido (doble local)" });
    return json(200, { id: uuidDe(token), aud: "authenticated", email: `${token}@prueba.invalid`, app_metadata: {}, user_metadata: {} });
  }

  if (req.method === "POST" && url.pathname === "/v1/responses") {
    const cuerpo = JSON.parse((await leerCuerpo(req)) || "{}");
    // Todo el texto de la petición (instrucciones y mensajes), venga como venga anidado.
    const textos = [];
    const recorrer = (v) => {
      if (typeof v === "string") textos.push(v);
      else if (Array.isArray(v)) v.forEach(recorrer);
      else if (v && typeof v === "object") Object.values(v).forEach(recorrer);
    };
    recorrer(cuerpo.input);
    if (process.env.DOBLES_TRAZA === "1") console.log("[doble IA] entrada:\n" + textos.join("\n").slice(-3000));
    const salida = JSON.stringify(extraer(textos.join("\n")));
    return json(200, {
      id: `resp_doble_${Date.now()}`, object: "response", status: "completed", model: cuerpo.model ?? "doble-local",
      output_text: salida,
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: salida }] }],
      usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    });
  }

  if (req.method === "GET" && url.pathname.startsWith("/corto/")) {
    res.writeHead(302, { location: "https://www.google.com/maps/place/A-2/@40.512340,-3.401230,17z" });
    return res.end();
  }

  // ── Almacén (lo que usa supabase-js storage) ──
  const m = url.pathname.match(/^\/storage\/v1\/object\/(sign\/|public\/|authenticated\/)?([^/]+)\/?(.*)$/);
  if (m) {
    const [, modo, bucket, ruta] = m;
    const clave = `${bucket}/${decodeURIComponent(ruta)}`;
    if (req.method === "POST" && !modo && ruta) {
      if (almacen.has(clave) && String(req.headers["x-upsert"]) !== "true") return json(400, { statusCode: "409", error: "Duplicate", message: "The resource already exists" });
      almacen.set(clave, { cuerpo: await leerBinario(req), tipo: String(req.headers["content-type"] ?? "application/octet-stream") });
      return json(200, { Key: clave, Id: clave });
    }
    if (req.method === "POST" && modo === "sign/" && ruta) {
      return json(200, { signedURL: `/object/sign/${bucket}/${ruta}?token=doble` });
    }
    if (req.method === "POST" && modo === "sign/" && !ruta) {
      const c = JSON.parse((await leerCuerpo(req)) || "{}");
      return json(200, (c.paths ?? []).map((p) => ({ path: p, signedURL: `/object/sign/${bucket}/${p}?token=doble`, error: null })));
    }
    if (req.method === "GET") {
      const f = almacen.get(clave);
      if (!f) return json(404, { statusCode: "404", error: "not_found", message: "Object not found" });
      res.writeHead(200, { "content-type": f.tipo });
      return res.end(f.cuerpo);
    }
    if (req.method === "DELETE") {
      const c = JSON.parse((await leerCuerpo(req)) || "{}");
      for (const p of c.prefixes ?? []) almacen.delete(`${bucket}/${p}`);
      return json(200, []);
    }
  }

  json(404, { error: "ruta no simulada" });
});

servidor.listen(PUERTO, "127.0.0.1", () => console.log(`[dobles locales] http://127.0.0.1:${PUERTO} (auth, IA, enlaces cortos, almacén)`));
