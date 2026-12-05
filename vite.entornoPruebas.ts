import type { Plugin } from "vite";

/*
 * Mobilink Staging: aviso visual en TODAS las páginas compiladas (panel,
 * portal del conductor, app de técnicos) cuando el build es de pruebas.
 *
 * Solo con `VITE_MOBILINK_ENTORNO=staging` en el build. Sin esa variable
 * (producción) el plugin no hace nada y el HTML sale igual que siempre.
 *
 * Qué pone:
 *   · un marco rojo rayado alrededor de toda la pantalla;
 *   · una etiqueta fija arriba: «ENTORNO DE PRUEBAS — NO PRODUCCIÓN»;
 *   · «[PRUEBAS]» delante del título de la pestaña, también cuando la
 *     aplicación lo cambia.
 * No captura clics (`pointer-events: none`): no tapa ningún botón.
 */

export const TEXTO_AVISO = "ENTORNO DE PRUEBAS — NO PRODUCCIÓN";

const ESTILO = `
#mobilink-entorno-pruebas-marco{position:fixed;inset:0;pointer-events:none;z-index:2147483647;
  border:6px solid transparent;border-image:repeating-linear-gradient(45deg,#dc2626 0 14px,#facc15 14px 28px) 6}
#mobilink-entorno-pruebas{position:fixed;top:0;left:50%;transform:translateX(-50%);pointer-events:none;
  z-index:2147483647;background:#dc2626;color:#fff;font:800 12px/1.2 system-ui,sans-serif;letter-spacing:.04em;
  padding:4px 12px 5px;border-radius:0 0 8px 8px;box-shadow:0 2px 6px rgba(0,0,0,.35);white-space:nowrap}`;

const TITULO = `(function(){var p="[PRUEBAS] ";function f(){if(document.title.indexOf(p)!==0)document.title=p+document.title}
f();var t=document.querySelector("title");if(t)new MutationObserver(f).observe(t,{childList:true});})();`;

export function entornoPruebas(): Plugin {
  const activo = process.env.VITE_MOBILINK_ENTORNO === "staging";
  return {
    name: "mobilink-entorno-pruebas",
    transformIndexHtml() {
      if (!activo) return [];
      return [
        { tag: "style", attrs: { "data-entorno": "pruebas" }, children: ESTILO, injectTo: "head" },
        { tag: "div", attrs: { id: "mobilink-entorno-pruebas-marco", "aria-hidden": "true" }, injectTo: "body-prepend" },
        { tag: "div", attrs: { id: "mobilink-entorno-pruebas", role: "status" }, children: TEXTO_AVISO, injectTo: "body-prepend" },
        { tag: "script", children: TITULO, injectTo: "body" },
      ];
    },
  };
}
