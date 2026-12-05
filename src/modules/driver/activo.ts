/**
 * Mobilink Driver en el panel: solo si el build lleva `VITE_DRIVER_ACTIVO=1`.
 *
 * Apagado (por defecto), el panel no pinta el botón, el bloque, la pestaña de
 * Central ni la ruta `/conductor`, y no hace ninguna petición al módulo: se ve
 * y se comporta exactamente como antes. Encendido, cada bloque pregunta además
 * al servidor si está activo para ESE taller o central, y si no, no se pinta.
 */
export const DRIVER_UI = import.meta.env.VITE_DRIVER_ACTIVO === "1";
