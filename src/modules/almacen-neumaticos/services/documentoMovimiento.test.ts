import { describe, expect, it } from "vitest";
import { BUCKET_ALMACEN, BUCKET_TYRECONTROL, bucketDelDocumento } from "./documentoMovimiento";

describe("bucketDelDocumento", () => {
  it("los PDF que sube el almacén siguen en su bucket", () => {
    expect(bucketDelDocumento("entradas/2026-12-01/123-abc-albaran.pdf")).toBe(BUCKET_ALMACEN);
    expect(bucketDelDocumento("salidas-montajes/2026-12-01/123-abc-doc.pdf")).toBe(BUCKET_ALMACEN);
  });

  it("el albarán del taller que pone TyreControl se busca en su bucket", () => {
    expect(bucketDelDocumento("intervenciones/0c4f8a2e-1111-2222-3333-444455556666/albaran-GEN_123.pdf"))
      .toBe(BUCKET_TYRECONTROL);
    expect(bucketDelDocumento("  intervenciones/x/albaran-1.pdf")).toBe(BUCKET_TYRECONTROL);
  });
});
