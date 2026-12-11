/**
 * Página del simulador de WhatsApp entrante (solo staging), pensada para el iPhone.
 *
 * Es HTML suelto, sin depender del panel: usa la sesión que el panel ya dejó
 * en este navegador (la de Supabase, en localStorage) para llamar a
 * `/api/pruebas/simulador/*`. Si no hay sesión, pide entrar antes en el panel.
 * Todo lo que muestra son datos ficticios.
 */

export function paginaSimulador(): string {
  return `<!doctype html>
<html lang="es"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<title>Simulador de WhatsApp · PRUEBAS</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.4 -apple-system, system-ui, sans-serif; background: #0b1220; color: #e2e8f0;
         padding: max(12px, env(safe-area-inset-top)) 12px max(24px, env(safe-area-inset-bottom)); }
  .aviso { background: #7c2d12; color: #ffedd5; border-radius: 10px; padding: 8px 10px; font-weight: 700; font-size: 14px; }
  h1 { font-size: 20px; margin: 12px 0 4px; }
  h2 { font-size: 15px; margin: 18px 0 6px; color: #94a3b8; text-transform: uppercase; letter-spacing: .04em; }
  .caja { background: #111a2e; border: 1px solid #1e293b; border-radius: 12px; padding: 10px; }
  label { display: block; font-size: 13px; color: #94a3b8; margin: 6px 0 4px; }
  input, select, textarea { width: 100%; font-size: 16px; padding: 10px; border-radius: 8px; border: 1px solid #334155; background: #020617; color: #fff; }
  textarea { min-height: 70px; }
  .rejilla { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  button { min-height: 46px; width: 100%; font-size: 15px; font-weight: 700; border-radius: 10px; border: 1px solid #334155;
           background: #1e293b; color: #e2e8f0; padding: 8px; }
  button.verde { background: #059669; border-color: #10b981; color: #fff; }
  button.violeta { background: #6d28d9; border-color: #8b5cf6; color: #fff; }
  button.ambar { background: #92400e; border-color: #f59e0b; color: #fff; }
  button:disabled { opacity: .5; }
  .fila { display: flex; gap: 8px; align-items: center; }
  .fila input[type=checkbox] { width: 22px; height: 22px; }
  .nota { font-size: 13px; color: #94a3b8; }
  #estado { margin-top: 10px; font-weight: 700; }
  #registro div { font-size: 13px; border-bottom: 1px solid #1e293b; padding: 6px 0; }
  .ok { color: #34d399; } .mal { color: #f87171; }
</style>
</head><body>
<div class="aviso">ENTORNO DE PRUEBAS · Simula mensajes que ENTRAN. No envía ningún WhatsApp real.</div>
<h1>Simulador de WhatsApp</h1>
<div id="sesion" class="nota">Comprobando la sesión…</div>

<div id="todo" hidden>
  <h2>Desde qué teléfono</h2>
  <div class="caja">
    <label for="de">Teléfono que «envía» (el tuyo de reenvío, u otro libre)</label>
    <select id="de"></select>
    <label for="deOtro">…o escribe otro número</label>
    <input id="deOtro" type="tel" inputmode="tel" placeholder="+34 699 000 001">
    <p class="nota">Tus teléfonos de reenvío aparecen arriba. Uno pendiente se verifica con «Código de verificación».</p>
  </div>

  <h2>Mensajes preparados</h2>
  <div class="rejilla">
    <button class="verde" data-p="conductor">Datos del conductor</button>
    <button class="verde" data-p="averia">Avería</button>
    <button class="verde" data-p="gps">Ubicación GPS</button>
    <button class="verde" data-p="direccion">Dirección</button>
    <button data-p="fotoTractora">Foto tractora</button>
    <button data-p="fotoRemolque">Foto remolque</button>
    <button data-p="pdf">Documento PDF</button>
    <button class="violeta" data-p="rafaga">Ráfaga completa (6)</button>
    <button class="ambar" data-p="contradictorio">Datos contradictorios</button>
    <button class="ambar" data-p="duplicado">Mensaje duplicado</button>
  </div>

  <h2>Enlace de Google Maps</h2>
  <div class="caja">
    <label for="enlace">Pega un enlace corto (maps.app.goo.gl/…) de un sitio público</label>
    <input id="enlace" type="url" inputmode="url" placeholder="https://maps.app.goo.gl/…">
    <p class="nota">En Google Maps, busca un lugar público (no tu casa), Compartir → Copiar enlace.</p>
    <button class="verde" data-p="enlace">Enviar enlace</button>
  </div>

  <h2>Mensaje retrasado</h2>
  <div class="caja">
    <label for="retraso">Llega dentro de…</label>
    <select id="retraso"><option value="30">30 segundos</option><option value="60" selected>1 minuto</option><option value="120">2 minutos</option><option value="300">5 minutos</option></select>
    <p class="nota">Para probar «sin asignar»: envíalo y, mientras espera, pausa o termina la captura.</p>
    <button class="ambar" data-p="retrasado">Programar mensaje retrasado</button>
  </div>

  <h2>Texto libre</h2>
  <div class="caja">
    <textarea id="libre" placeholder="Escribe lo que mandaría el conductor"></textarea>
    <div class="fila"><input id="reenviado" type="checkbox"><label for="reenviado" style="margin:0">Marcar como reenviado</label></div>
    <button class="verde" data-p="libre">Enviar texto</button>
  </div>

  <h2>Tu foto o documento</h2>
  <div class="caja">
    <label for="propio">Haz una foto o elige una (JPEG o PNG) o un PDF, de hasta 7 MB. Solo datos ficticios: nada con personas, matrículas o documentos reales. A las fotos se les quita la ubicación y el resto de metadatos antes de enviarlas.</label>
    <input id="propio" type="file" accept="image/jpeg,image/png,application/pdf">
    <input id="propioTexto" placeholder="Texto que acompaña (opcional)">
    <button class="verde" data-p="propio">Enviar mi foto o PDF</button>
  </div>

  <h2>Código de verificación</h2>
  <div class="caja">
    <label for="codigo">Los 6 números que enseña la pantalla de alta</label>
    <input id="codigo" inputmode="numeric" pattern="[0-9]*" maxlength="6" placeholder="123456">
    <button class="verde" data-p="codigo">Enviar «MOBILINK VERIFICAR …»</button>
  </div>

  <h2>Avisos push al técnico (simulados)</h2>
  <div id="push" class="caja nota">Aún ninguno.</div>

  <div id="estado" role="status"></div>
  <h2>Últimos envíos</h2>
  <div id="registro" class="caja"></div>
  <p class="nota" style="margin-top:14px"><a href="/" style="color:#7dd3fc">Volver al panel</a></p>
</div>

<script>
(function () {
  function token() {
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (/^sb-.*-auth-token$/.test(k)) {
        try { var v = JSON.parse(localStorage.getItem(k)); return (v && (v.access_token || (v.currentSession && v.currentSession.access_token))) || null; } catch (e) {}
      }
    }
    return null;
  }
  var t = token();
  var $ = function (id) { return document.getElementById(id); };
  function api(ruta, cuerpo) {
    // Las mismas cabeceras que el panel: la sesión personal y, si la hay, la credencial del panel.
    var cab = { Authorization: "Bearer " + t };
    var admin = localStorage.getItem("sea-admin-token");
    if (admin) cab["x-admin-token"] = admin;
    if (cuerpo) cab["Content-Type"] = "application/json";
    return fetch(ruta, { method: cuerpo ? "POST" : "GET", headers: cab, body: cuerpo ? JSON.stringify(cuerpo) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || ("HTTP " + r.status)); return j; }); });
  }
  function hora(ms) { return new Date(ms).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", second: "2-digit" }); }
  function pintar(reg) {
    $("registro").innerHTML = "";
    (reg || []).forEach(function (e) {
      var d = document.createElement("div");
      var bien = e.http && e.http < 300;
      d.innerHTML = "<b></b> · <span></span> · <span class='" + (bien ? "ok" : "mal") + "'></span>";
      d.children[0].textContent = e.tipo;
      d.children[1].textContent = hora(e.atMs) + (e.nota ? " · " + e.nota : "");
      d.children[2].textContent = e.http ? (bien ? "recibido" : "HTTP " + e.http) : "sin respuesta";
      $("registro").appendChild(d);
    });
    if (!reg || !reg.length) $("registro").textContent = "Aún nada.";
  }
  function cargar() {
    return api("/api/pruebas/simulador/estado").then(function (j) {
      $("sesion").textContent = "Operador: " + j.operador;
      var sel = $("de"), previo = sel.value;
      sel.innerHTML = "";
      (j.telefonos || []).forEach(function (x) { var o = document.createElement("option"); o.value = x.telefono; o.textContent = x.telefono + " (" + x.estado + ")"; sel.appendChild(o); });
      var o = document.createElement("option"); o.value = ""; o.textContent = "Otro número (abajo)"; sel.appendChild(o);
      if (previo) sel.value = previo;
      pintar(j.registro);
      var push = $("push"); push.innerHTML = "";
      (j.push || []).forEach(function (x) { var d = document.createElement("div"); d.textContent = hora(x.atMs) + " · " + x.tecnico + " · " + x.titulo; push.appendChild(d); });
      if (!j.push || !j.push.length) push.textContent = "Aún ninguno.";
      $("todo").hidden = false;
    });
  }
  if (!t) { $("sesion").innerHTML = "No hay sesión. <a href='/' style='color:#7dd3fc'>Entra en el panel</a> con tu operador de pruebas y vuelve aquí."; return; }
  cargar().catch(function (e) { $("sesion").textContent = "No disponible: " + e.message; });

  var TX = {
    conductor: "Hola, soy Pedro Ficticio, conductor de Transportes Ficticios Prueba. Mi teléfono es 699 111 222. Tractora 1234 KLM, remolque R 5678 BBC.",
    averia: "Pinchazo en la rueda delantera derecha. No puedo seguir, estamos parados en el arcén.",
    direccion: "Estamos en el área de servicio de prueba, Polígono Ficticio 12, Tarragona.",
    contradictorio: "Perdón, me he equivocado: la tractora es 9876 XYZ y llamad al 655 333 444.",
    retrasado: "Me olvidaba: llevamos carga refrigerada (mensaje retrasado de prueba)."
  };
  var GPS = { tipo: "ubicacion", lat: 41.0951, lng: 1.0873, direccion: "AP-7 km 245 (prueba)" };
  function preset(p) {
    switch (p) {
      case "conductor": case "averia": case "direccion": case "contradictorio": return { mensajes: [{ tipo: "texto", texto: TX[p] }] };
      case "gps": return { mensajes: [GPS] };
      case "fotoTractora": return { mensajes: [{ tipo: "fichero", fichero: "foto-tractora" }] };
      case "fotoRemolque": return { mensajes: [{ tipo: "fichero", fichero: "foto-remolque" }] };
      case "pdf": return { mensajes: [{ tipo: "fichero", fichero: "parte-pdf", texto: "Te mando el parte" }] };
      case "rafaga": return { mensajes: [{ tipo: "texto", texto: TX.conductor }, { tipo: "texto", texto: TX.averia }, GPS,
        { tipo: "fichero", fichero: "foto-tractora" }, { tipo: "fichero", fichero: "foto-remolque" }, { tipo: "fichero", fichero: "parte-pdf" }] };
      case "duplicado": return { mensajes: [{ tipo: "texto", texto: TX.conductor }], duplicar: true };
      case "retrasado": return { mensajes: [{ tipo: "texto", texto: TX.retrasado }], retrasoSeg: Number($("retraso").value) };
      case "enlace": var u = $("enlace").value.trim(); if (!u) throw new Error("Pega antes un enlace."); return { mensajes: [{ tipo: "texto", texto: "Estoy aquí: " + u }] };
      case "libre": var x = $("libre").value.trim(); if (!x) throw new Error("Escribe un texto."); return { mensajes: [{ tipo: "texto", texto: x, reenviado: $("reenviado").checked }] };
      case "propio":
        var f = $("propio").files && $("propio").files[0];
        if (!f) throw new Error("Elige antes una foto o un PDF.");
        if (/hei[cf]$/i.test(f.type) || /\.hei[cf]$/i.test(f.name)) throw new Error("La foto está en formato HEIC y no se admite. Al tocar el botón, elige «Fototeca» o «Hacer foto» (Safari la convierte a JPEG; desde «Seleccionar archivo» no) o pon Ajustes › Cámara › Formatos › «Más compatible».");
        if (!f.size) throw new Error("El fichero está vacío.");
        if (f.size > 7 * 1024 * 1024) throw new Error("El fichero pasa de 7 MB (" + (f.size / 1048576).toFixed(1) + " MB). Elige una foto más pequeña o reduce el PDF.");
        return new Promise(function (ok, ko) {
          var lector = new FileReader();
          lector.onload = function () { ok({ mensajes: [{ tipo: "propio", datos: String(lector.result), texto: $("propioTexto").value.trim() || undefined }] }); };
          lector.onerror = function () { ko(new Error("No se ha podido leer el fichero.")); };
          lector.readAsDataURL(f);
        });
      case "codigo": var c = $("codigo").value.replace(/\\D/g, ""); if (c.length !== 6) throw new Error("El código tiene 6 números."); return { mensajes: [{ tipo: "texto", texto: "MOBILINK VERIFICAR " + c }] };
    }
    throw new Error("Desconocido");
  }
  document.querySelectorAll("button[data-p]").forEach(function (b) {
    b.addEventListener("click", function () {
      var de = $("de").value || $("deOtro").value;
      if (!de) { $("estado").textContent = "Elige o escribe el teléfono que envía."; return; }
      var botones = document.querySelectorAll("button"); botones.forEach(function (x) { x.disabled = true; });
      $("estado").textContent = "Enviando…";
      Promise.resolve().then(function () { return preset(b.getAttribute("data-p")); }).then(function (cuerpo) {
        cuerpo.de = de;
        return api("/api/pruebas/simulador/enviar", cuerpo);
      }).then(function (j) {
        $("estado").textContent = j.programado ? ("Programado: llegará en " + j.retrasoSeg + " s.") : "Enviado. Vuelve al alta: se actualiza sola.";
        return cargar();
      }).catch(function (e) { $("estado").textContent = "No se ha podido: " + e.message; })
        .then(function () { botones.forEach(function (x) { x.disabled = false; }); });
    });
  });
})();
</script>
</body></html>`;
}
