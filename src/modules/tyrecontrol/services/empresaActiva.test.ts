import { describe, it, expect } from "vitest";
import {
  conflictoDeEnlace, decidirAlEntrar, filtrarEmpresas, ordenarParaElegir,
} from "./empresaActiva";

const ABRIL = { id: "abril", nombre: "Abril Logistic S.L.", ciudad: "Reus" };
const MOBILINK = { id: "mobilink", nombre: "Mobilink Tarragona", ciudad: "Tarragona" };
const PLANA = { id: "plana", nombre: "Autocares Plana", ciudad: "Vila-seca" };
const TODAS = [ABRIL, PLANA, MOBILINK];

describe("decidirAlEntrar", () => {
  it("con una sola empresa se entra directo: no hay nada que preguntar", () => {
    // El cliente de una flota. Preguntarle algo con una sola respuesta sería
    // hacerle perder un clic todos los días.
    expect(decidirAlEntrar({ empresas: [MOBILINK], enSesion: null, ultima: null }))
      .toEqual({ tipo: "directa", empresaId: "mobilink" });
  });

  it("con varias y sin nada elegido, se pregunta", () => {
    expect(decidirAlEntrar({ empresas: TODAS, enSesion: null, ultima: null }))
      .toEqual({ tipo: "preguntar", preseleccion: null });
  });

  it("NO se entra en silencio con la de ayer: se pregunta, con ella marcada", () => {
    // Es la decisión de fondo. Recordar y no preguntar es como se acaba
    // escribiendo en la empresa equivocada sin saberlo.
    expect(decidirAlEntrar({ empresas: TODAS, enSesion: null, ultima: "mobilink" }))
      .toEqual({ tipo: "preguntar", preseleccion: "mobilink" });
  });

  it("ya elegida en esta sesión, no se vuelve a preguntar", () => {
    // Cambiar de menú, recargar o abrir una pestaña nueva no es «entrar».
    expect(decidirAlEntrar({ empresas: TODAS, enSesion: "plana", ultima: "mobilink" }))
      .toEqual({ tipo: "sesion", empresaId: "plana" });
  });

  it("una empresa de sesión que ya no está en la lista no vale", () => {
    // La dieron de baja o le quitaron el acceso: se pregunta de nuevo en vez
    // de entrar en una que el servidor va a rechazar.
    expect(decidirAlEntrar({ empresas: TODAS, enSesion: "borrada", ultima: null }))
      .toEqual({ tipo: "preguntar", preseleccion: null });
  });

  it("y una última que ya no está tampoco se preselecciona", () => {
    expect(decidirAlEntrar({ empresas: TODAS, enSesion: null, ultima: "borrada" }))
      .toEqual({ tipo: "preguntar", preseleccion: null });
  });

  it("sin lista de empresas no se bloquea nada", () => {
    // Esto es comodidad, no seguridad: si la lista no carga, cada pantalla
    // sigue como hasta ahora en vez de dejar el programa cerrado.
    expect(decidirAlEntrar({ empresas: [], enSesion: "mobilink", ultima: "mobilink" }))
      .toEqual({ tipo: "sin_empresas" });
  });
});

describe("conflictoDeEnlace", () => {
  it("sin empresa en la URL no pasa nada", () => {
    expect(conflictoDeEnlace(null, "mobilink", TODAS)).toEqual({ tipo: "ninguno" });
    expect(conflictoDeEnlace("  ", "mobilink", TODAS)).toEqual({ tipo: "ninguno" });
  });

  it("la misma que la activa, tampoco", () => {
    expect(conflictoDeEnlace("mobilink", "mobilink", TODAS)).toEqual({ tipo: "ninguno" });
  });

  it("otra que sí puede ver: se pregunta, con su nombre", () => {
    expect(conflictoDeEnlace("abril", "mobilink", TODAS))
      .toEqual({ tipo: "otra", empresaId: "abril", nombre: "Abril Logistic S.L." });
  });

  it("una que NO está en su lista se ignora, sin enseñarle ni el nombre", () => {
    // Un enlace con el id de una empresa ajena no debe servir ni para
    // confirmar que existe.
    expect(conflictoDeEnlace("de-otro-cliente", "mobilink", TODAS)).toEqual({ tipo: "ajena" });
  });
});

describe("el diálogo", () => {
  it("filtra por nombre sin tildes ni mayúsculas", () => {
    expect(filtrarEmpresas(TODAS, "PLANA").map((e) => e.id)).toEqual(["plana"]);
    expect(filtrarEmpresas([{ id: "x", nombre: "Tránsitos Íberos" }], "transitos iberos")).toHaveLength(1);
  });

  it("y por ciudad", () => {
    expect(filtrarEmpresas(TODAS, "reus").map((e) => e.id)).toEqual(["abril"]);
  });

  it("sin texto, todas", () => {
    expect(filtrarEmpresas(TODAS, "   ")).toHaveLength(3);
  });

  it("la última usada va la primera; las demás, como venían", () => {
    expect(ordenarParaElegir(TODAS, "mobilink").map((e) => e.id)).toEqual(["mobilink", "abril", "plana"]);
  });

  it("sin última, o con una que ya no existe, el orden no se toca", () => {
    expect(ordenarParaElegir(TODAS, null)).toEqual(TODAS);
    expect(ordenarParaElegir(TODAS, "borrada")).toEqual(TODAS);
  });
});
