/**
 * A3 · Avisos de WhatsApp con su estado real en el panel.
 *
 * APAGADO POR DEFECTO: solo con `VITE_AVISOS_PANEL=1` en la compilación. Sin
 * él, la ficha enseña lo de siempre.
 */
export const AVISOS_PANEL: boolean = import.meta.env.VITE_AVISOS_PANEL === "1";
