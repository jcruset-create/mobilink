/**
 * Alta móvil: ¿pantalla de teléfono? ¿teclado abierto?
 *
 * El teclado del iPhone no cambia `innerHeight`, pero sí `visualViewport`:
 * si la parte visible baja más de 150 px, hay teclado. Con teclado, el botón
 * de «Crear asistencia» deja de ir pegado abajo para no tapar el campo que se
 * está escribiendo.
 */

import { useEffect, useState } from "react";

const CONSULTA_MOVIL = "(max-width: 767px)";

export function useEsMovil(): boolean {
  const [movil, setMovil] = useState(() => typeof window !== "undefined" && window.matchMedia?.(CONSULTA_MOVIL).matches === true);
  useEffect(() => {
    const mq = window.matchMedia?.(CONSULTA_MOVIL);
    if (!mq) return;
    const cambio = () => setMovil(mq.matches);
    mq.addEventListener("change", cambio);
    return () => mq.removeEventListener("change", cambio);
  }, []);
  return movil;
}

export function useTecladoAbierto(activo: boolean): boolean {
  const [abierto, setAbierto] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!activo || !vv) return;
    const medir = () => setAbierto(window.innerHeight - vv.height > 150);
    medir();
    vv.addEventListener("resize", medir);
    return () => vv.removeEventListener("resize", medir);
  }, [activo]);
  return abierto;
}
