import { describe, expect, it } from "vitest";
import { claveNumero, emparejarFormas, sanearSvg } from "./floorPlan.ts";

const PLANO = `<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="400" height="200">
  <metadata>cosas</metadata>
  <script>alert(1)</script>
  <g id="zona-2" inkscape:label="Zona 2">
    <rect id="box-2-014" x="10" y="10" width="40" height="30" fill="#fff" onclick="alert(2)"/>
    <rect id="box-2-015" x="60" y="10" width="40" height="30" style="fill:url(http://malo/x.svg)"/>
    <path id="box-2-016" d="M110 10 h40 v30 h-40 z"/>
  </g>
  <foreignObject><div xmlns="http://www.w3.org/1999/xhtml">hola</div></foreignObject>
  <a href="javascript:alert(3)"><text x="1" y="1">x</text></a>
  <use xlink:href="https://malo/y.svg#a"/>
  <use href="#box-2-014" id="copia"/>
  <image href="data:image/png;base64,iVBORw0KGgo=" width="10" height="10"/>
  <image href="https://malo/z.png" width="10" height="10"/>
</svg>`;

describe("saneado del plano SVG", () => {
  const r = sanearSvg(PLANO);

  it("quita scripts, eventos, foreignObject, enlaces y referencias externas", () => {
    expect(r.svg).not.toMatch(/<script/i);
    expect(r.svg).not.toMatch(/onclick/i);
    expect(r.svg).not.toMatch(/foreignObject/i);
    expect(r.svg).not.toMatch(/javascript:/i);
    expect(r.svg).not.toMatch(/https?:\/\/malo/);
    expect(r.svg).not.toMatch(/inkscape:label/);
    expect(r.svg).not.toMatch(/<metadata/);
  });

  it("conserva las formas, los usos internos y la imagen incrustada", () => {
    expect(r.svg).toMatch(/id="box-2-014"/);
    expect(r.svg).toMatch(/href="#box-2-014"/);
    expect(r.svg).toMatch(/data:image\/png;base64/);
  });

  it("devuelve los ids de las formas vinculables", () => {
    expect(r.shapeIds).toEqual(["zona-2", "box-2-014", "box-2-015", "box-2-016", "copia"]);
  });

  it("añade viewBox si sólo hay width/height", () => {
    expect(r.svg).toMatch(/viewBox="0 0 400 200"/);
  });

  it("explica lo que ha quitado", () => {
    expect(r.eliminados).toEqual(expect.arrayContaining(["<script>", "<foreignObject>", "@onclick"]));
  });

  it("rechaza DOCTYPE/entidades, lo que no es SVG y lo vacío", () => {
    expect(() => sanearSvg('<!DOCTYPE svg [<!ENTITY a "b">]><svg xmlns="http://www.w3.org/2000/svg"/>')).toThrow(/DOCTYPE/);
    expect(() => sanearSvg("<html><body/></html>")).toThrow(/no es un SVG/);
    expect(() => sanearSvg("<svg")).toThrow(/no es un SVG válido/);
    expect(() => sanearSvg("   ")).toThrow(/vacío/);
  });

  it("no cuenta como trastero lo que está en <defs> ni en otros moldes", () => {
    const d = sanearSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10">' +
        '<defs><g id="glyph-0-1"><path d="M0 0h1v1z"/></g></defs>' +
        '<clipPath id="clip-0"><rect id="clip-rect" width="5" height="5"/></clipPath>' +
        '<path id="box-1" d="M0 0h5v5z"/><use xlink:href="#glyph-0-1" x="1" y="1"/></svg>'
    );
    expect(d.shapeIds).toEqual(["box-1"]);
    expect(d.svg).toMatch(/id="glyph-0-1"/);
  });

  it("avisa de ids repetidos", () => {
    const d = sanearSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect id="a"/><rect id="a"/></svg>');
    expect(d.shapeIds).toEqual(["a"]);
    expect(d.avisos.join()).toMatch(/repetido/);
  });
});

describe("vincular formas y trasteros por número", () => {
  it("normaliza el número", () => {
    expect(claveNumero("Box 102")).toBe("102");
    expect(claveNumero("box-102")).toBe("102");
    expect(claveNumero("0102")).toBe("102");
    expect(claveNumero("2-014")).toBe("2-14");
    expect(claveNumero("box-2-014")).toBe("2-14");
    expect(claveNumero("Trastero A-7")).toBe("TRASTERO-A-7");
    expect(claveNumero("---")).toBeNull();
  });

  it("empareja lo que es único y deja lo dudoso", () => {
    const formas = ["box-1", "box-2", "box-3", "box-03", "box-4", "B7"];
    const r = emparejarFormas(formas, [
      { id: "u1", code: "1", shapeId: null },
      { id: "u2", code: "Box 2", shapeId: null },
      { id: "u3", code: "3", shapeId: null }, // dos formas con el 3: ambiguo
      { id: "u4", code: "4", shapeId: "box-4" }, // ya vinculado: no se toca
      { id: "u7", code: "B7", shapeId: "vieja-7" }, // forma de un plano anterior: se revincula por id exacto
      { id: "u9", code: "9", shapeId: null }, // sin forma
    ]);
    expect(r.vinculos).toEqual([
      { unitId: "u7", code: "B7", shapeId: "B7" },
      { unitId: "u1", code: "1", shapeId: "box-1" },
      { unitId: "u2", code: "Box 2", shapeId: "box-2" },
    ]);
    expect(r.ambiguos).toEqual(["3"]);
  });

  it("no usa una forma que ya tiene trastero", () => {
    const r = emparejarFormas(["box-5"], [
      { id: "a", code: "5", shapeId: "box-5" },
      { id: "b", code: "05", shapeId: null },
    ]);
    expect(r.vinculos).toEqual([]);
  });
});
