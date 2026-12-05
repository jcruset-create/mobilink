/**
 * Mobilink Driver · etiquetas del panel (central / taller), en castellano.
 *
 * El catálogo de verdad vive en `server/driver/campos.ts`; aquí solo lo que el
 * panel necesita para pintar. Si se añade un campo allí, se añade aquí.
 */

export const CAMPOS = [
  "ubicacion", "puntoCarretera", "matricula", "matriculaRemolque", "tipoVehiculo", "tipoIncidencia",
  "puedeCircular", "zonaPeligrosa", "vehiculoCargado", "mercanciasPeligrosas", "heridos",
  "posicionNeumatico", "ruedaGemela", "medidaNeumatico", "nombreConductor", "telefonoContacto",
  "fotos", "observaciones",
] as const;
export type Campo = (typeof CAMPOS)[number];

export const ETIQUETA_CAMPO: Record<Campo, string> = {
  ubicacion: "Ubicación (GPS)",
  puntoCarretera: "Carretera, km y sentido",
  matricula: "Matrícula",
  matriculaRemolque: "Matrícula del remolque",
  tipoVehiculo: "Tipo de vehículo",
  tipoIncidencia: "Tipo de incidencia",
  puedeCircular: "Puede circular",
  zonaPeligrosa: "En zona peligrosa",
  vehiculoCargado: "Vehículo cargado",
  mercanciasPeligrosas: "Mercancías peligrosas",
  heridos: "Heridos",
  posicionNeumatico: "Posición del neumático",
  ruedaGemela: "Rueda simple o gemela",
  medidaNeumatico: "Medida del neumático",
  nombreConductor: "Nombre del conductor",
  telefonoContacto: "Teléfono de contacto",
  fotos: "Fotos",
  observaciones: "Observaciones",
};

export const PRESETS: { id: string; nombre: string; campos: Campo[] | null }[] = [
  { id: "solo_ubicacion", nombre: "Solo ubicación", campos: ["ubicacion"] },
  { id: "solo_matricula", nombre: "Solo matrícula", campos: ["matricula", "matriculaRemolque"] },
  {
    id: "datos_completos", nombre: "Datos completos",
    campos: ["ubicacion", "puntoCarretera", "matricula", "matriculaRemolque", "tipoVehiculo", "tipoIncidencia",
      "puedeCircular", "zonaPeligrosa", "vehiculoCargado", "mercanciasPeligrosas", "heridos", "nombreConductor",
      "fotos", "observaciones"],
  },
  {
    id: "neumaticos", nombre: "Neumáticos",
    campos: ["ubicacion", "matricula", "tipoVehiculo", "posicionNeumatico", "ruedaGemela", "medidaNeumatico",
      "puedeCircular", "vehiculoCargado", "fotos", "observaciones"],
  },
  { id: "personalizada", nombre: "Personalizada", campos: null },
];

/** Qué preset coincide con una selección; «personalizada» si ninguno. */
export function presetDe(sel: readonly string[]): string {
  const s = [...sel].sort().join(",");
  for (const p of PRESETS) if (p.campos && [...p.campos].sort().join(",") === s) return p.id;
  return "personalizada";
}

export const ESTADO_SOLICITUD: Record<string, { texto: string; clase: string }> = {
  pendiente: { texto: "Enviada", clase: "bg-sky-500/15 text-sky-300" },
  abierta: { texto: "Abierta por el conductor", clase: "bg-indigo-500/15 text-indigo-300" },
  respondida: { texto: "Datos recibidos · por revisar", clase: "bg-amber-500/20 text-amber-300" },
  incorporada: { texto: "Incorporada", clase: "bg-emerald-500/15 text-emerald-300" },
  caducada: { texto: "Caducada", clase: "bg-slate-500/20 text-slate-300" },
  cancelada: { texto: "Revocada", clase: "bg-slate-500/20 text-slate-400" },
};

export const ENVIO: Record<string, string> = {
  simulado: "Envío simulado (no ha salido ningún mensaje)",
  enviado: "Enviado",
  fallido: "El envío ha fallado",
  copiado: "Enlace para copiar",
};

export const MARCA: Record<string, { texto: string; clase: string }> = {
  confirmado: { texto: "Confirmado", clase: "bg-emerald-500/15 text-emerald-300" },
  aportado: { texto: "Aportado", clase: "bg-sky-500/15 text-sky-300" },
  discrepancia: { texto: "Discrepancia", clase: "bg-red-500/15 text-red-300" },
  pendiente: { texto: "Sin respuesta", clase: "bg-slate-500/20 text-slate-400" },
};

export type Fila = { campo: Campo; marca: string; actual: string; aportado: string; tieneColumna: boolean };
export type Accion = "aceptar" | "corregir" | "descartar";
export type Decision = { campo: Campo; accion: Accion; valor?: string; actualVisto?: string };

/**
 * La decisión con la que arranca cada fila. Lo que discrepa NO trae decisión:
 * el operador tiene que elegir. Lo que no se contestó, se descarta.
 */
export function decisionInicial(f: Fila): Accion | null {
  if (f.marca === "discrepancia") return null;
  if (f.marca === "pendiente") return "descartar";
  return "aceptar";
}

export function decisionesParaEnviar(filas: Fila[], acciones: Partial<Record<Campo, Accion | null>>, valores: Partial<Record<Campo, string>>): Decision[] | null {
  const out: Decision[] = [];
  for (const f of filas) {
    const a = acciones[f.campo];
    if (!a) return null;
    out.push({
      campo: f.campo,
      accion: a,
      valor: a === "corregir" ? (valores[f.campo] ?? "").trim() : undefined,
      actualVisto: f.actual,
    });
  }
  return out;
}
