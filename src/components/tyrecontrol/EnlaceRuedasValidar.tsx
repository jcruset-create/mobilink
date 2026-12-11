/**
 * F2-5 · Entrada «Ruedas por validar» del menú de Assist. Solo aparece con la
 * llave de validación encendida y para quien tiene el permiso de validador de
 * neumáticos: a los demás no les sirve de nada.
 */
import { CircleDot } from "lucide-react";

import { useValidacionRuedas } from "./useValidacionRuedas";

export default function EnlaceRuedasValidar({ className }: { className: string }) {
  const yo = useValidacionRuedas();
  if (!yo?.esValidador) return null;
  return (
    <a href="/asistencias/ruedas-validar" className={className}>
      <CircleDot className="h-4 w-4 shrink-0" /> Ruedas por validar
    </a>
  );
}
