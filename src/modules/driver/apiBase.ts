/**
 * La misma base de API que `src/modules/workshopConstants.ts` (API_BASE).
 *
 * Copiada a propósito: importar aquella arrastra los iconos y el resto de
 * constantes del panel, y el portal del conductor tiene que cargar lo mínimo
 * para abrir rápido en 3G. Si cambia allí, cambiarla aquí.
 */
export const API_BASE =
  (import.meta.env.VITE_API_BASE as string | undefined) ||
  (import.meta.env.PROD ? "" : "http://localhost:4000");
