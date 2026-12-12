/**
 * En qué bucket está el PDF de un movimiento de almacén.
 *
 * Los que sube el propio módulo (entradas y salidas) van a
 * `almacen-documentos`. Pero las salidas que hace un montaje de TyreControl
 * las completa «Importar albaranes y OR» con el albarán del taller, y ese PDF
 * vive en `tc-revisiones-fotos` bajo `intervenciones/<id>/…`
 * (server/tyrecontrol/albaranesOr/index.ts). Firmarlo contra el bucket del
 * almacén daba «Object not found».
 *
 * Los dos buckets dejan firmar al usuario con sesión del panel: el del
 * almacén a cualquier usuario con sesión, el de TyreControl a cualquiera que no
 * sea cliente.
 */
export const BUCKET_ALMACEN = "almacen-documentos";
export const BUCKET_TYRECONTROL = "tc-revisiones-fotos";

export function bucketDelDocumento(ruta: string): string {
  return ruta.trim().startsWith("intervenciones/") ? BUCKET_TYRECONTROL : BUCKET_ALMACEN;
}
