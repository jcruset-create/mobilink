import { describe, expect, it } from "vitest";

import { coordenadasEnTexto, esReenviado, filaDeMensaje, leerVCard, tipoDeMensaje } from "./mensaje.ts";

describe("mensaje entrante → fila", () => {
  it("el texto original se conserva siempre, aunque traiga coordenadas", () => {
    const f = filaDeMensaje({ Body: "Estoy en 40.41680, -3.70380 junto a la gasolinera" });
    expect(f.text_content).toBe("Estoy en 40.41680, -3.70380 junto a la gasolinera");
    expect(f).toMatchObject({ message_type: "text", latitude: 40.4168, longitude: -3.7038 });
  });

  it("el mismo lector que el alta (C1): enlaces, decimales, grados y nada de adivinar", () => {
    expect(coordenadasEnTexto("https://www.google.com/maps/place/x/@41.38790,2.16992,17z")).toEqual({ lat: 41.3879, lng: 2.16992, origen: "enlace_maps" });
    expect(coordenadasEnTexto("https://maps.google.com/?q=39.4699,-0.3763")).toEqual({ lat: 39.4699, lng: -0.3763, origen: "enlace_maps" });
    expect(coordenadasEnTexto("40°25'00.5\"N 3°42'13.7\"W")).toMatchObject({ origen: "dms", lat: 40.416806 });
    expect(coordenadasEnTexto("Estoy en 40.41680, -3.70380")).toMatchObject({ origen: "coordenadas" });
    // Un enlace corto no se puede leer sin red: lo expande el análisis.
    expect(coordenadasEnTexto("https://maps.app.goo.gl/AbCdEf123")).toBeNull();
    // Dos ubicaciones distintas: no se elige ninguna.
    expect(coordenadasEnTexto("o 40.4168, -3.7038 o 41.3879, 2.1699")).toBeNull();
    expect(coordenadasEnTexto("Pedido 1234,5678 y nada más")).toBeNull();
    expect(coordenadasEnTexto("0.000, 0.000")).toBeNull();
    expect(coordenadasEnTexto("95.1234, 10.1234")).toBeNull();
  });

  it("ubicación de WhatsApp, contacto, imagen, audio y documento", () => {
    expect(filaDeMensaje({ Latitude: "40.1", Longitude: "-3.2", Address: "A-2 km 30" })).toMatchObject({ message_type: "location", latitude: 40.1, address: "A-2 km 30" });
    expect(tipoDeMensaje({ NumMedia: "1", MediaContentType0: "image/jpeg" })).toBe("image");
    expect(tipoDeMensaje({ NumMedia: "1", MediaContentType0: "audio/ogg" })).toBe("audio");
    expect(filaDeMensaje({ NumMedia: "1", MediaContentType0: "audio/ogg", MediaUrl0: "https://x/y" }).transcript_status).toBe("pending");
    expect(tipoDeMensaje({ NumMedia: "1", MediaContentType0: "application/pdf" })).toBe("document");
    const vc = "BEGIN:VCARD\nVERSION:3.0\nFN:Juan Conductor\nTEL;type=CELL:+34 611 22 33 44\nEND:VCARD";
    expect(leerVCard(vc)).toEqual({ nombre: "Juan Conductor", telefono: "+34611223344" });
    expect(filaDeMensaje({ Body: vc })).toMatchObject({ message_type: "contact", contact_name: "Juan Conductor" });
  });

  it("reenviado según Twilio", () => {
    expect(esReenviado({ Forwarded: "true" })).toBe(true);
    expect(esReenviado({ FrequentlyForwarded: "true" })).toBe(true);
    expect(esReenviado({})).toBe(false);
  });
});
