/**
 * ¿Lleva sensor de presión? Sí / No. Volver a pulsar la opción elegida la
 * quita: null es «sin informar», que no es lo mismo que «No».
 */
export default function SensorSiNo({ valor, onChange, compacto }: {
  valor: boolean | null; onChange: (v: boolean | null) => void; compacto?: boolean;
}) {
  const boton = (v: boolean, t: string) => (
    <button key={t} type="button" onClick={() => onChange(valor === v ? null : v)}
      className={`rounded-md border font-bold ${compacto ? "px-2 py-0.5 text-[11px]" : "px-3 py-1.5 text-[12px]"} ${
        valor === v ? "border-sky-500 bg-sky-700 text-white" : "border-slate-600 bg-slate-900 text-slate-400 hover:text-slate-200"}`}>
      {t}
    </button>
  );
  return (
    <span className="inline-flex items-center gap-1">
      {boton(true, "Sí")}{boton(false, "No")}
      {valor == null && <span className="ml-1 text-[10px] text-amber-300">sin informar</span>}
    </span>
  );
}
