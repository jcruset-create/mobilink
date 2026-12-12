import { useId, type KeyboardEvent } from "react";

import { etiquetaRueda, geometriaVehiculo, type PosicionGeo, type RuedaGeo } from "../../modules/vehiculoSvg";

/**
 * Plano técnico del vehículo en SVG, vista superior y morro a la izquierda.
 * Se construye con las posiciones reales de TyreControl (ejes, lados,
 * gemelas, repuesto), así que vale para cualquier configuración sin depender
 * de una imagen.
 *
 *  · `marcadas`: ruedas afectadas, en naranja y con su etiqueta (E1 IZQ…).
 *  · `colorDe`/`iconoDe`: color e icono por rueda (p. ej. el de la
 *    intervención: pinchazo, presión…). Si no se dan, naranja.
 *  · `onToggle`: con él, cada rueda se puede tocar (y usar con teclado).
 */
export default function VehiculoSvg({
  posiciones, tipo, marcadas, colorDe, iconoDe, tituloDe, onToggle, etiquetas = "marcadas", className, testId,
}: {
  posiciones: PosicionGeo[];
  tipo?: string | null;
  marcadas: string[];
  colorDe?: (codigo: string) => string | null;
  iconoDe?: (codigo: string) => string | null;
  tituloDe?: (codigo: string) => string | null;
  onToggle?: (codigo: string) => void;
  /** «marcadas»: llamadas solo a las afectadas; «dentro»: el código dentro de cada rueda. */
  etiquetas?: "marcadas" | "dentro" | "ninguna";
  className?: string;
  testId?: string;
}) {
  const id = useId().replace(/:/g, "");
  const g = geometriaVehiculo(posiciones, tipo);
  const marcadasSet = new Set(marcadas);
  const conLlamadas = etiquetas === "marcadas" && marcadas.length > 0;
  const margenY = conLlamadas ? 34 : 6;
  const vbY = -margenY;
  const vbH = g.alto + margenY * 2;
  const NARANJA = "#f97316";

  const colorRueda = (r: RuedaGeo) => {
    const c = colorDe?.(r.codigo) ?? null;
    if (c) return c;
    return marcadasSet.has(r.codigo) ? NARANJA : null;
  };

  const tecla = (e: KeyboardEvent, codigo: string) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onToggle?.(codigo); }
  };

  const cy = g.alto / 2;
  // La cabina, entre las ruedas del primer eje: las ruedas asoman a los lados.
  const ruedasE1 = g.ruedas.filter((r) => r.eje === g.ejes[0]?.eje);
  const anchoCab = ruedasE1.length
    ? Math.max(...ruedasE1.map((r) => Math.abs(r.y + r.h / 2 - cy))) * 2
    : 84;
  const esTractora = /tractora|cabeza/i.test(tipo ?? "");
  const ultimoEje = g.ejes[g.ejes.length - 1];

  return (
    <svg
      viewBox={`0 ${vbY} ${g.ancho} ${vbH}`}
      className={className ?? "h-auto w-full"}
      role="img"
      aria-label="Plano del vehículo visto desde arriba, con el morro a la izquierda"
      data-testid={testId}
    >
      <defs>
        <pattern id={`rej-${id}`} width="12" height="12" patternUnits="userSpaceOnUse">
          <path d="M12 0H0V12" fill="none" stroke="#1e293b" strokeWidth="0.6" />
        </pattern>
        <linearGradient id={`cab-${id}`} x1="0" x2="1">
          <stop offset="0" stopColor="#e2e8f0" />
          <stop offset="1" stopColor="#94a3b8" />
        </linearGradient>
        <filter id={`brillo-${id}`} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="3" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>

      <rect x="0" y={vbY} width={g.ancho} height={vbH} fill={`url(#rej-${id})`} />

      {/* Chasis: dos largueros y travesaños. */}
      <g stroke="#64748b" fill="none">
        <rect x={g.chasisX} y={g.chasisY1} width={g.chasisW} height={g.chasisY2 - g.chasisY1} rx="3" fill="#0f172a" strokeWidth="1.2" />
        <line x1={g.chasisX} x2={g.chasisX + g.chasisW} y1={g.chasisY1 + 7} y2={g.chasisY1 + 7} strokeWidth="2.2" stroke="#94a3b8" />
        <line x1={g.chasisX} x2={g.chasisX + g.chasisW} y1={g.chasisY2 - 7} y2={g.chasisY2 - 7} strokeWidth="2.2" stroke="#94a3b8" />
        {Array.from({ length: Math.max(2, Math.floor(g.chasisW / 46)) }, (_, i) => {
          const x = g.chasisX + 14 + i * 46;
          return x < g.chasisX + g.chasisW - 6 ? <line key={i} x1={x} x2={x} y1={g.chasisY1 + 7} y2={g.chasisY2 - 7} strokeWidth="1" /> : null;
        })}
      </g>

      {/* Remolque: pivote (king pin) delante. Con cabina: la cabina. */}
      {g.cabina ? (
        <g>
          <rect x={g.cabinaX} y={cy - anchoCab / 2} width={g.cabinaW} height={anchoCab} rx="14" fill={`url(#cab-${id})`} stroke="#cbd5e1" strokeWidth="1.2" />
          {/* Parabrisas */}
          <path d={`M${g.cabinaX + 6} ${cy - anchoCab / 2 + 10} Q${g.cabinaX + 2} ${cy} ${g.cabinaX + 6} ${cy + anchoCab / 2 - 10} L${g.cabinaX + 22} ${cy + anchoCab / 2 - 14} L${g.cabinaX + 22} ${cy - anchoCab / 2 + 14} Z`} fill="#334155" />
          {/* Techo */}
          <rect x={g.cabinaX + 32} y={cy - anchoCab / 2 + 10} width={g.cabinaW - 44} height={anchoCab - 20} rx="8" fill="none" stroke="#94a3b8" strokeWidth="1" />
          {/* Retrovisores */}
          <rect x={g.cabinaX + 14} y={cy - anchoCab / 2 - 9} width="7" height="9" rx="2" fill="#475569" />
          <rect x={g.cabinaX + 14} y={cy + anchoCab / 2} width="7" height="9" rx="2" fill="#475569" />
        </g>
      ) : (
        <g>
          <circle cx={g.chasisX + 34} cy={cy} r="7" fill="#0f172a" stroke="#94a3b8" strokeWidth="1.5" />
          <text x={g.chasisX + 34} y={cy + 20} textAnchor="middle" fontSize="7" fill="#64748b">PIVOTE</text>
        </g>
      )}

      {/* Tractora: la quinta rueda sobre el eje trasero. */}
      {g.cabina && esTractora && ultimoEje && (
        <g>
          <rect x={ultimoEje.x - 26} y={cy - 22} width="44" height="44" rx="10" fill="#1e293b" stroke="#94a3b8" strokeWidth="1.2" />
          <path d={`M${ultimoEje.x + 18} ${cy - 6} L${ultimoEje.x - 2} ${cy - 2} L${ultimoEje.x - 2} ${cy + 2} L${ultimoEje.x + 18} ${cy + 6}`} fill="#0f172a" stroke="#94a3b8" strokeWidth="1" />
        </g>
      )}

      {/* Ejes */}
      {g.ejes.map((e) => {
        const ys = g.ruedas.filter((r) => r.eje === e.eje).map((r) => r.y + r.h / 2);
        const y1 = Math.min(cy - 30, ...ys), y2 = Math.max(cy + 30, ...ys);
        return (
          <g key={e.eje}>
            <line x1={e.x} x2={e.x} y1={y1} y2={y2} stroke="#475569" strokeWidth="4" strokeLinecap="round" />
            <text x={e.x} y={cy + 3} textAnchor="middle" fontSize="8" fontWeight="700" fill="#94a3b8">E{e.eje}</text>
          </g>
        );
      })}

      {/* Ruedas */}
      {g.ruedas.map((r) => {
        const color = colorRueda(r);
        const marcada = color != null;
        const icono = iconoDe?.(r.codigo) ?? null;
        const etq = etiquetaRueda(r);
        const titulo = tituloDe?.(r.codigo) ?? etq;
        return (
          <g
            key={r.codigo}
            data-rueda={r.codigo}
            data-marcada={marcada ? "1" : "0"}
            role={onToggle ? "button" : undefined}
            tabIndex={onToggle ? 0 : undefined}
            aria-pressed={onToggle ? marcada : undefined}
            aria-label={onToggle ? etq : undefined}
            onClick={onToggle ? () => onToggle(r.codigo) : undefined}
            onKeyDown={onToggle ? (e) => tecla(e, r.codigo) : undefined}
            className={onToggle ? "cursor-pointer outline-none [&:focus-visible>rect]:stroke-white [&:hover>rect]:stroke-orange-300" : undefined}
          >
            <title>{titulo}</title>
            <rect
              x={r.x} y={r.y} width={r.w} height={r.h} rx="4"
              fill={marcada ? color! : "#1e293b"}
              stroke={marcada ? "#fed7aa" : "#64748b"}
              strokeWidth={marcada ? 1.6 : 1.1}
              filter={marcada ? `url(#brillo-${id})` : undefined}
            />
            {/* Dibujo de la banda */}
            {Array.from({ length: 6 }, (_, i) => (
              <line key={i} x1={r.x + 5 + i * 5.6} x2={r.x + 5 + i * 5.6} y1={r.y + 3} y2={r.y + r.h - 3}
                stroke={marcada ? "#7c2d12" : "#334155"} strokeWidth="1.2" opacity={etiquetas === "dentro" ? 0.35 : 1} />
            ))}
            {etiquetas === "dentro" && (
              <text x={r.x + r.w / 2} y={r.y + r.h / 2 + 2.5} textAnchor="middle" fontSize={icono ? 9 : 7} fontWeight="800"
                fill={marcada ? "#ffffff" : "#cbd5e1"} pointerEvents="none">
                {icono ?? etq.replace(/^E\d+ /, "")}
              </text>
            )}
          </g>
        );
      })}

      {/* Llamadas de las ruedas afectadas: abajo las izquierdas, arriba las derechas. */}
      {conLlamadas && g.ruedas.filter((r) => marcadasSet.has(r.codigo)).map((r) => {
        const etq = etiquetaRueda(r);
        const w = Math.max(40, etq.length * 6.2 + 12);
        const cx = r.x + r.w / 2;
        const abajo = r.lado === "izq";
        const yLinea = abajo ? r.y + r.h : r.y;
        const yCaja = abajo ? g.alto + 8 : -26;
        const bx = Math.min(Math.max(cx + 6, 2), g.ancho - w - 2);
        const color = colorRueda(r) ?? NARANJA;
        return (
          <g key={`ll-${r.codigo}`} data-llamada={r.codigo} pointerEvents="none">
            <circle cx={cx} cy={yLinea} r="2.4" fill={color} />
            <polyline points={`${cx},${yLinea} ${cx},${abajo ? yCaja + 9 : yCaja + 9} ${bx},${yCaja + 9}`} fill="none" stroke={color} strokeWidth="1.2" />
            <rect x={bx} y={yCaja} width={w} height="18" rx="3" fill="#0b1224" stroke={color} strokeWidth="1.2" />
            <text x={bx + w / 2} y={yCaja + 12.5} textAnchor="middle" fontSize="9.5" fontWeight="800" fill="#ffffff">{etq}</text>
          </g>
        );
      })}
    </svg>
  );
}
