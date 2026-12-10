/**
 * F2-2 · D6 — Matriz del permiso de validar: quién × perfil en TC × empresa
 * dentro/fuera del ámbito de la asistencia. Pura, sin base.
 */
import { describe, expect, it } from "vitest";

import { autorizadoEnEmpresa, puedeValidarRuedas } from "./permisosRuedas.ts";
import type { PerfilTc } from "./permisosVinculo.ts";

const E = "11111111-1111-4111-8111-111111111111";
const OTRA = "22222222-2222-4222-8222-222222222222";

type Quien = { nombre: string; veAsistencia: boolean; esValidador: boolean };
const QUIENES: Quien[] = [
  { nombre: "token clásico del panel (admin, sin usuario)", veAsistencia: true, esValidador: false },
  { nombre: "admin de Assist sin permiso de validador", veAsistencia: true, esValidador: false },
  { nombre: "admin de Assist con permiso de validador", veAsistencia: true, esValidador: true },
  { nombre: "supervisor (no admin) con permiso de validador", veAsistencia: true, esValidador: true },
  { nombre: "validador de otro taller (no ve la asistencia)", veAsistencia: false, esValidador: true },
];

const PERFILES: { nombre: string; perfil: PerfilTc; consultaE: boolean }[] = [
  { nombre: "sin usuario en TC", perfil: null, consultaE: false },
  { nombre: "operador TC sin empresas", perfil: { superadmin: false, administrador: false, empresas: new Set() }, consultaE: false },
  { nombre: "operador TC de otra empresa", perfil: { superadmin: false, administrador: false, empresas: new Set([OTRA]) }, consultaE: false },
  { nombre: "operador TC de la empresa", perfil: { superadmin: false, administrador: false, empresas: new Set([E]) }, consultaE: true },
  { nombre: "administrador TC de la empresa", perfil: { superadmin: false, administrador: true, empresas: new Set([E]) }, consultaE: true },
  { nombre: "superadmin TC", perfil: { superadmin: true, administrador: true, empresas: new Set() }, consultaE: true },
];

describe("D6 · puedeValidarRuedas (matriz)", () => {
  for (const q of QUIENES) {
    for (const p of PERFILES) {
      for (const dentro of [true, false]) {
        const esperado = q.veAsistencia && q.esValidador && (dentro || p.consultaE);
        it(`${q.nombre} · ${p.nombre} · ${dentro ? "dentro" : "fuera"} del ámbito → ${esperado ? "valida" : "NO valida"}`, () => {
          expect(puedeValidarRuedas({
            veAsistencia: q.veAsistencia, esValidador: q.esValidador, perfil: p.perfil, empresaId: E, dentroDeAmbito: dentro,
          })).toBe(esperado);
        });
      }
    }
  }

  it("admin de Assist sin permiso TC no valida una empresa fuera del ámbito, aunque tenga el permiso de validador", () => {
    expect(puedeValidarRuedas({ veAsistencia: true, esValidador: true, perfil: null, empresaId: E, dentroDeAmbito: false })).toBe(false);
  });

  it("admin de Assist sin el permiso de validador no valida ni dentro del ámbito, ni siendo superadmin de TC", () => {
    const superTc: PerfilTc = { superadmin: true, administrador: true, empresas: new Set() };
    expect(puedeValidarRuedas({ veAsistencia: true, esValidador: false, perfil: superTc, empresaId: E, dentroDeAmbito: true })).toBe(false);
  });

  it("sin empresa de TC no hay nada que validar", () => {
    const superTc: PerfilTc = { superadmin: true, administrador: true, empresas: new Set() };
    expect(puedeValidarRuedas({ veAsistencia: true, esValidador: true, perfil: superTc, empresaId: null, dentroDeAmbito: true })).toBe(false);
  });
});

describe("autorizadoEnEmpresa", () => {
  it("vehículo sin empresa de TC: no hay datos de TC que proteger", () => {
    expect(autorizadoEnEmpresa(null, null, false)).toBe(true);
  });
  it("dentro del ámbito basta; fuera hace falta poder consultar esa empresa en TC", () => {
    expect(autorizadoEnEmpresa(null, E, true)).toBe(true);
    expect(autorizadoEnEmpresa(null, E, false)).toBe(false);
    expect(autorizadoEnEmpresa({ superadmin: false, administrador: false, empresas: new Set([OTRA]) }, E, false)).toBe(false);
    expect(autorizadoEnEmpresa({ superadmin: false, administrador: false, empresas: new Set([E]) }, E, false)).toBe(true);
  });
});
