/**
 * Condiciones generales del contrato con datos de la empresa.
 *
 * El texto se guarda en la configuración de cada empresa
 * (`contracts.terms_text`) con campos como {{empresa}} o {{email}}, que se
 * rellenan con los datos del EMISOR al generar el documento. Así el mismo
 * texto vale para cualquier empresa y no lleva datos escritos a mano. El
 * documento generado guarda el texto YA relleno: un contrato firmado no
 * cambia aunque luego cambien los datos o el texto.
 *
 * Puro.
 */

export type DatosCondiciones = {
  empresa: string;
  nif: string;
  domicilio: string;
  email?: string | null;
  telefono?: string | null;
  centro: string;
};

/** Los campos que se pueden usar en el texto, con lo que significan (para el panel). */
export const CAMPOS_CONDICIONES: Record<keyof DatosCondiciones, string> = {
  empresa: "Razón social del emisor",
  nif: "NIF del emisor",
  domicilio: "Dirección fiscal del emisor",
  email: "Email del emisor",
  telefono: "Teléfono del emisor",
  centro: "Centro del trastero",
};

/**
 * Sustituye cada {{campo}} por su valor. Un campo sin valor no se deja en
 * blanco en silencio: sale «[falta: campo]» para que se vea al revisar el
 * documento. Un {{campo}} que no existe se deja tal cual.
 */
export function rellenarCondiciones(texto: string, d: DatosCondiciones): string {
  return texto.replace(/\{\{\s*([a-z]+)\s*\}\}/gi, (entero, nombre: string) => {
    const clave = nombre.toLowerCase() as keyof DatosCondiciones;
    if (!(clave in CAMPOS_CONDICIONES)) return entero;
    const v = d[clave];
    return v && String(v).trim() ? String(v).trim() : `[falta: ${clave}]`;
  });
}
