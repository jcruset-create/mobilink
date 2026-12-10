import { describe, expect, it } from "vitest";

import { tipoDeImagen } from "./almacen.ts";
import { ambitoAssist, ambitoCentral } from "./ambito.ts";
import { idiomaValido, textoMensaje, urlPortal } from "./mensaje.ts";
import {
  admiteComplemento, admiteLectura, admiteRespuesta, caducidadMs, claveIdempotenciaValida, estadoEfectivo, formatoValido,
  generarToken, hashToken, HORAS_CADUCIDAD_MAX, mismosHash, permisosParaCampos,
} from "./tokens.ts";

describe("tokens", () => {
  it("256 bits en base64url, y en la base solo el hash", () => {
    const { token, hash } = generarToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hash).toBe(hashToken(token));
    expect(hash).not.toContain(token);
    expect(generarToken().token).not.toBe(token);
  });
  it("formato: lo que no tiene la forma exacta ni se busca", () => {
    expect(formatoValido(generarToken().token)).toBe(true);
    expect(formatoValido("' OR 1=1 --")).toBe(false);
    expect(formatoValido(undefined)).toBe(false);
  });
  it("comparación de hashes", () => {
    const h = hashToken("a");
    expect(mismosHash(h, hashToken("a"))).toBe(true);
    expect(mismosHash(h, hashToken("b"))).toBe(false);
  });
  it("permisos: fotos solo si se piden fotos", () => {
    expect(permisosParaCampos(["matricula"])).toEqual(["completar"]);
    expect(permisosParaCampos(["fotos", "ubicacion"])).toEqual(["completar", "fotos", "actualizar_ubicacion"]);
  });
  it("clave de idempotencia", () => {
    expect(claveIdempotenciaValida("abcDEF12_-")).toBe(true);
    expect(claveIdempotenciaValida("corta")).toBe(false);
    expect(claveIdempotenciaValida("con espacio aquí")).toBe(false);
  });
});

describe("vida de una solicitud", () => {
  const ahora = 1_000_000;
  it("caduca por la hora aunque nadie haya escrito «caducada»", () => {
    expect(estadoEfectivo({ estado: "pendiente", expiraAtMs: ahora - 1 }, ahora)).toBe("caducada");
    expect(estadoEfectivo({ estado: "abierta", expiraAtMs: ahora + 1 }, ahora)).toBe("abierta");
  });
  it("revocada gana a todo lo pendiente", () => {
    expect(estadoEfectivo({ estado: "abierta", expiraAtMs: ahora + 1, revocadaAtMs: 5 }, ahora)).toBe("cancelada");
  });
  it("respondida no caduca (la central puede revisarla después)", () => {
    expect(estadoEfectivo({ estado: "respondida", expiraAtMs: ahora - 1 }, ahora)).toBe("respondida");
  });
  it("solo pendiente o abierta admiten respuesta", () => {
    expect(admiteRespuesta({ estado: "abierta", expiraAtMs: ahora + 1 }, ahora)).toBe(true);
    expect(admiteRespuesta({ estado: "respondida", expiraAtMs: ahora + 1 }, ahora)).toBe(false);
    expect(admiteRespuesta({ estado: "pendiente", expiraAtMs: ahora - 1 }, ahora)).toBe(false);
    expect(admiteLectura({ estado: "respondida", expiraAtMs: ahora - 1 }, ahora)).toBe(true);
    expect(admiteLectura({ estado: "cancelada", expiraAtMs: ahora + 1 }, ahora)).toBe(false);
    // Añadir lo que faltó: solo contestada, viva y sin revocar.
    expect(admiteComplemento({ estado: "respondida", expiraAtMs: ahora + 1 }, ahora)).toBe(true);
    expect(admiteComplemento({ estado: "respondida", expiraAtMs: ahora - 1 }, ahora)).toBe(false);
    expect(admiteComplemento({ estado: "respondida", expiraAtMs: ahora + 1, revocadaAtMs: 5 }, ahora)).toBe(false);
    expect(admiteComplemento({ estado: "incorporada", expiraAtMs: ahora + 1 }, ahora)).toBe(false);
    expect(admiteComplemento({ estado: "abierta", expiraAtMs: ahora + 1 }, ahora)).toBe(false);
  });
  it("caducidad: por defecto 12 h, como mucho 72", () => {
    expect(caducidadMs(undefined, 0)).toBe(12 * 3_600_000);
    expect(caducidadMs(1000, 0)).toBe(HORAS_CADUCIDAD_MAX * 3_600_000);
  });
});

describe("mensaje", () => {
  it("el token va en el fragmento, no en la ruta", () => {
    expect(urlPortal("https://x.com/", "TOK")).toBe("https://x.com/conductor#TOK");
  });
  it("no lleva datos del expediente y sí el aviso de seguridad", () => {
    const t = textoMensaje({ idioma: "es", quien: "Central Norte", url: "https://x/conductor#T", horas: 12 });
    expect(t).toContain("Central Norte");
    expect(t).toContain("112");
    expect(t).toContain("12 h");
  });
  it("idioma desconocido cae a castellano; el árabe existe", () => {
    expect(idiomaValido("xx")).toBe("es");
    expect(textoMensaje({ idioma: idiomaValido("ar"), quien: "C", url: "u", horas: 1 })).toContain("112");
  });
  it("el mensaje libre va delante y recortado", () => {
    const t = textoMensaje({ idioma: "en", quien: "C", url: "u", horas: 1, mensajeLibre: "x".repeat(500) });
    expect(t.startsWith("x".repeat(300) + "\n")).toBe(true);
  });
});

describe("fotos: se valida el contenido, no el nombre", () => {
  const relleno = Buffer.alloc(20);
  it("reconoce JPEG, PNG, WEBP y HEIC", () => {
    expect(tipoDeImagen(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), relleno]))?.mime).toBe("image/jpeg");
    expect(tipoDeImagen(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), relleno]))?.mime).toBe("image/png");
    expect(tipoDeImagen(Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP"), relleno]))?.mime).toBe("image/webp");
    expect(tipoDeImagen(Buffer.concat([Buffer.from("\0\0\0\x18ftypheic"), relleno]))?.mime).toBe("image/heic");
  });
  it("rechaza un HTML o un PDF aunque se llame .jpg", () => {
    expect(tipoDeImagen(Buffer.from("<html><script>alert(1)</script></html>"))).toBeNull();
    expect(tipoDeImagen(Buffer.from("%PDF-1.7 aaaaaaaaaaaa"))).toBeNull();
  });
});

describe("ámbito: sale de la sesión", () => {
  it("Assist: admin ve todo; con taller, el suyo; sin taller ni admin, nada", () => {
    expect(ambitoAssist({ userId: "u", username: null, esAdmin: true, tallerId: 3 })).toEqual({ todos: true });
    expect(ambitoAssist({ userId: "u", username: null, esAdmin: false, tallerId: 3 })).toEqual({ todos: false, tenantId: 3 });
    expect(ambitoAssist({ userId: "u", username: null, esAdmin: false, tallerId: null })).toBeNull();
  });
  it("Central: superadmin ve todo; sin centro, nada", () => {
    expect(ambitoCentral({ role: "superadmin", controlCenterId: null })).toEqual({ todos: true });
    expect(ambitoCentral({ role: "operator", controlCenterId: 7 })).toEqual({ todos: false, tenantId: 7 });
    expect(ambitoCentral({ role: "cc_admin", controlCenterId: null })).toBeNull();
    expect(ambitoCentral(undefined)).toBeNull();
  });
});
