import { describe, expect, it } from "vitest";

import {
  acciones, casarProducto, emparejar, faltaEnCambio, fechaIso, gomaDeTexto, gomasVendidas, lecturaDePareja,
  llevaReesculturado, origenDeOperacion, ponerSalida, quitarCambio, salidaDeAlmacen, tipoDePagina,
  buscarVehiculo, distanciaMatricula, esDeTacografo, unidadDeLectura, type CambioDecidido, type LineaStock, type PaginaLeida,
} from "./albaranesOr";
import { esCambio, type LecturaParteProveedor } from "./parteProveedor";

const lect = (o: Partial<LecturaParteProveedor>): LecturaParteProveedor => ({
  formato: "examen", pt_numero: null, or_numero: null, albaran_numero: null, croquis: null,
  desmontados: [], montados: [], fecha: null, matricula: null, numero_unidad: null, km: null,
  cliente_nombre: null, cliente_cif: null, tecnico: null, filas: [], productos: [], confianza: 0.9, aviso: null, ...o,
} as LecturaParteProveedor);
const fila = (posicion: number, operacion: string) => ({ posicion, presion_bar: 0, mm_int: 0, mm_ext: 0, operacion, montadas: null, quitadas: null });
const prod = (descripcion: string, unidades: number, precio_unitario = 0) => ({ descripcion, unidades, precio_unitario, precio_total: unidades * precio_unitario });

// El PDF real del 01–02/12/2026: páginas 3–4 (8310HJF) y 9–10 (7535JSJ), y un albarán sin OR.
const paginas: PaginaLeida[] = [
  { indice: 2, lectura: lect({ albaran_numero: "B2_0005887", fecha: "02/12/2026", matricula: "8310HJF", km: 756381, numero_unidad: "1195",
    productos: [prod("MONTA 2 CUBIERTAS NUEVAS 295/80R22.5 AH51", 1), prod("MONTA 4 CUBIERTAS USADAS 295/80X22.5", 1),
      prod("RAYADO CAMION ( REESCULTURADO)", 4, 27.23), prod("EQUILIBRADO CAMION", 2, 19.14),
      prod("Salidas Almacen Cliente: 295/80X22.5 HANKOOK AH51 154M", -2)] }) },
  { indice: 3, lectura: lect({ pt_numero: "B2_26/5.176", fecha: "02/12/2026", matricula: "8310HJF", tecnico: "JORGE.02",
    filas: [fila(1, "NU-CL"), fila(2, "NU-CL"), fila(3, "US-CL"), fila(4, "US-CL"), fila(5, "US-CL"), fila(6, "US-CL")] }) },
  { indice: 8, lectura: lect({ albaran_numero: "B2_0005883", fecha: "02/12/2026", matricula: "7535JSJ", km: 247975,
    productos: [prod("205/75X16 HANKOOK RA58 113R111", 4, 122.1)] }) },
  { indice: 9, lectura: lect({ pt_numero: "B2_26/5.170", fecha: "02/12/2026", matricula: "7535 JSJ",
    filas: [fila(3, "NUEV"), fila(4, "NUEV"), fila(5, "NUEV"), fila(6, "NUEV")] }) },
  { indice: 14, lectura: lect({ albaran_numero: "B2_0005860", fecha: "01/12/2026", matricula: "7851JNT", productos: [prod("REVISION DE FLOTA", 1)] }) },
];

describe("albaranes y OR", () => {
  it("qué es cada página y la fecha", () => {
    expect(tipoDePagina(paginas[0].lectura)).toBe("albaran");
    expect(tipoDePagina(paginas[1].lectura)).toBe("or");
    expect(tipoDePagina(lect({}))).toBe("otra");
    expect(fechaIso("02/12/2026")).toBe("2026-12-02");
    expect(fechaIso("1/2/2026")).toBe("2026-02-01");
  });

  it("empareja por matrícula y fecha, y lo que no casa queda solo con aviso", () => {
    const { parejas } = emparejar(paginas);
    expect(parejas.map((p) => [p.albaran?.indice, p.or?.indice])).toEqual([[2, 3], [8, 9], [14, undefined]]);
    expect(parejas[2].avisos[0]).toContain("no tiene OR");
    const l = lecturaDePareja(parejas[0]);
    expect(l).toMatchObject({ albaran_numero: "B2_0005887", pt_numero: "B2_26/5.176", km: 756381, tecnico: "JORGE.02" });
    expect(l.filas).toHaveLength(6);
    expect(l.productos).toHaveLength(5);
  });

  it("la columna OP. dice de dónde sale la goma, y cuenta como cambio", () => {
    expect(origenDeOperacion("NU-CL")).toBe("cliente_nuevo");
    expect(origenDeOperacion("us-cl")).toBe("cliente_usado");
    expect(origenDeOperacion("NUEV")).toBe("proveedor_nuevo");
    expect(origenDeOperacion("NUEVA CLIENTE")).toBe("cliente_nuevo");
    expect(origenDeOperacion("")).toBeNull();
    expect(esCambio("NU-CL")).toBe(true);
    expect(esCambio("US-CL")).toBe(true);
    expect(esCambio("USADA CLIENTE")).toBe(true);
  });

  it("lee la salida de almacén, las gomas vendidas y el reesculturado", () => {
    const p = paginas[0].lectura!.productos;
    expect(salidaDeAlmacen(p)).toMatchObject({ medida: "295/80R22.5", marca: "HANKOOK", modelo: "AH51", cantidad: 2 });
    expect(llevaReesculturado(p)).toBe(true);
    expect(gomasVendidas(p)).toEqual([]);
    expect(gomasVendidas(paginas[2].lectura!.productos)).toEqual([
      expect.objectContaining({ medida: "205/75R16", marca: "HANKOOK", modelo: "RA58", cantidad: 4, precio: 122.1 })]);
    expect(gomaDeTexto("225/75X16 HANKOOK RA58 121R120")).toMatchObject({ medida: "225/75R16", marca: "HANKOOK", modelo: "RA58" });
  });

  it("casa con el almacén del cliente por medida, marca y modelo, y prefiere lo que tiene stock", () => {
    const stock: LineaStock[] = [
      { producto_id: "p-ah51", marca: "HANKOOK", modelo: "AH51", medida: "295/80R22.5", nuevo: 12, usado: 0 },
      { producto_id: "p-ah31", marca: "HANKOOK", modelo: "AH31", medida: "295/80R22.5", nuevo: 3, usado: 0 },
      { producto_id: "p-mich", marca: "MICHELIN", modelo: "X MULTI", medida: "295/80R22.5", nuevo: 0, usado: 5 },
    ];
    expect(casarProducto(gomaDeTexto("295/80X22.5 HANKOOK AH51 154M"), stock, "nuevo")?.producto_id).toBe("p-ah51");
    expect(casarProducto(gomaDeTexto("295/80X22.5"), stock, "usado")?.producto_id).toBe("p-mich");
    expect(casarProducto(gomaDeTexto("315/70R22.5 HANKOOK"), stock, "nuevo")).toBeNull();
  });

  it("arma las acciones: desmontar a usados y montar según el origen", () => {
    const o = { vehiculoId: "v", km: 756381, fecha: "2026-12-02", destinoSaliente: "pendiente_clasificacion",
      observacion: "Albarán B2_0005887", reesculturado: true, salidaYaApuntada: false, proveedor: "Comercial Sea" };
    const a = acciones([
      { posicionId: "p1", codigo: "E1_IZQ", origen: "cliente_nuevo", productoId: "p-ah51", haySaliente: true },
      { posicionId: "p3", codigo: "E2_IZQ_EXT", origen: "cliente_usado", neumaticoId: "n-7", haySaliente: false },
      { posicionId: "p4", codigo: "E2_IZQ_INT", origen: "proveedor_nuevo", goma: gomaDeTexto("205/75X16 HANKOOK RA58"), haySaliente: true },
    ], o);
    expect(a.map((x) => x.rpc)).toEqual([
      "tc_desmontar_neumatico", "tc_desmontar_neumatico", "tc_montar_desde_almacen", "tc_montar_usado_elegido", "tc_montar_fuera_almacen"]);
    expect(a[0]).toMatchObject({ posicion_origen: "p1", destino_codigo: "pendiente_clasificacion" });
    expect((a[2].args as Record<string, unknown>).p_condicion).toBe("nuevo");
    expect((a[3].args as Record<string, unknown>)).toMatchObject({ p_neumatico: "n-7", p_reesculturar_mm: 8, p_obs: "Albarán B2_0005887 [REESCULTURADO]" });
    expect((a[4].args as Record<string, unknown>).p_datos).toMatchObject({ marca: "HANKOOK", modelo: "RA58", medida: "205/75R16" });
    // El albarán ya se descontó desde el módulo Almacén: la nueva del cliente no se vuelve a descontar.
    const b = acciones([{ posicionId: "p1", codigo: "E1_IZQ", origen: "cliente_nuevo", productoId: "p-ah51", haySaliente: false,
      goma: gomaDeTexto("295/80X22.5 HANKOOK AH51") }], { ...o, salidaYaApuntada: true });
    expect(b[0].rpc).toBe("tc_montar_fuera_almacen");
  });

  it("qué impide confirmar", () => {
    expect(faltaEnCambio({ posicionId: "p", codigo: "E1", origen: "cliente_usado", neumaticoId: null, haySaliente: false })).toContain("usada");
    expect(faltaEnCambio({ posicionId: "p", codigo: "E1", origen: "proveedor_nuevo", goma: gomaDeTexto("205/75R16 X"), haySaliente: false })).toBeNull();
  });
});

describe("usadas sin ficha en el almacén", () => {
  it("se montan fuera de almacén, como usadas, con su motivo", () => {
    const a = acciones([{ posicionId: "p3", codigo: "E2", origen: "cliente_usado_sin_ficha", goma: gomaDeTexto("295/80X22.5"), haySaliente: true }],
      { vehiculoId: "v", km: 1, fecha: null, destinoSaliente: "almacen_flota", observacion: "Alb", reesculturado: true, salidaYaApuntada: false, proveedor: "Sea" });
    expect(a.map((x) => x.rpc)).toEqual(["tc_desmontar_neumatico", "tc_montar_fuera_almacen"]);
    expect(a[1].args).toMatchObject({ p_motivo: "Neumático usado del cliente sin ficha en el almacén de usados", p_obs: "Alb [REESCULTURADO] [USADA]" });
    expect(faltaEnCambio({ posicionId: "p", codigo: "E2", origen: "cliente_usado_sin_ficha", goma: null, haySaliente: false })).toContain("medida");
  });
});

describe("usada escogida del almacén", () => {
  it("se monta esa goma y, si el albarán lleva rayado, a 8 mm", () => {
    const base = { vehiculoId: "v", km: 5, fecha: null, destinoSaliente: "almacen_flota", observacion: "Alb", salidaYaApuntada: false, proveedor: "Sea" };
    const c = { posicionId: "p3", codigo: "E2", origen: "cliente_usado" as const, neumaticoId: "n-40", haySaliente: false };
    expect(acciones([c], { ...base, reesculturado: true })[0]).toMatchObject({
      rpc: "tc_montar_usado_elegido", args: { p_neumatico: "n-40", p_reesculturar_mm: 8 } });
    expect((acciones([c], { ...base, reesculturado: false })[0].args as Record<string, unknown>).p_reesculturar_mm).toBeNull();
    expect(faltaEnCambio({ ...c, neumaticoId: null })).toContain("escoge");
    expect(faltaEnCambio(c)).toBeNull();
  });
});

describe("leer mejor: matrícula, Nº de vehículo y tacógrafo (PDF del 01–02/12/2026)", () => {
  const veh = [
    { matricula: "7851JNT", numero_unidad: "1015" }, { matricula: "3302KWV", numero_unidad: "1127" },
    { matricula: "0690GDK", numero_unidad: "635" }, { matricula: "7851JNP", numero_unidad: "2000" },
  ];

  it("la distancia cuenta letras cambiadas, de más y de menos", () => {
    expect(distanciaMatricula("7851NT", "7851JNT")).toBe(1);
    expect(distanciaMatricula("3302KWW", "3302 KWV")).toBe(1);
    expect(distanciaMatricula("7851JNT", "7851JNT")).toBe(0);
  });

  it("el Nº de vehículo sale de la línea NºVEHICULO del albarán", () => {
    expect(unidadDeLectura(lect({ productos: [prod("REVISION DE FLOTA", 1), prod("NºVEHICULO:1015", 1)] }))).toBe("1015");
    expect(unidadDeLectura(lect({ numero_unidad: "77" }))).toBe("77");
    expect(unidadDeLectura(lect({ productos: [prod("EQUILIBRADO", 1)] }))).toBeNull();
  });

  it("busca el vehículo: exacto, por Nº de vehículo o por una letra, nunca a ciegas", () => {
    expect(buscarVehiculo("7851 JNT", null, veh)).toMatchObject({ vehiculo: { matricula: "7851JNT" }, aviso: null });
    // 7851NT está a una letra de 7851JNT… y a dos de 7851JNP: el Nº 1015 decide.
    expect(buscarVehiculo("7851NT", "1015", veh)?.vehiculo.matricula).toBe("7851JNT");
    expect(buscarVehiculo("3302KWW", null, veh)).toMatchObject({ vehiculo: { matricula: "3302KWV" } });
    // Sin Nº y con dos casi iguales, no se escoge ninguno.
    expect(buscarVehiculo("7851JN", null, veh)).toBeNull();
    // El Nº no vale con una matrícula que no se parece en nada.
    expect(buscarVehiculo("1111AAA", "1015", veh)).toBeNull();
  });

  it("empareja el albarán y la OR aunque la OR traiga la matrícula mal (7851JNT / 7851NT)", () => {
    const { parejas } = emparejar([
      { indice: 14, lectura: lect({ albaran_numero: "B2_0005860", fecha: "01/12/2026", matricula: "7851JNT", km: 601937 }) },
      { indice: 15, lectura: lect({ pt_numero: "B2_26/5.152", fecha: "01/12/2026", matricula: "7851NT", km: 601937, filas: [fila(1, "")] }) },
    ]);
    expect(parejas).toHaveLength(1);
    expect(parejas[0].or?.indice).toBe(15);
    expect(parejas[0].avisos.join(" ")).toContain("7851NT");
  });

  it("los albaranes de tacógrafo van aparte; la revisión de flota o las presiones, no", () => {
    expect(esDeTacografo(lect({ albaran_numero: "B2_0005888", productos: [
      prod("REVISION TACOGRAFO DIGITAL VDO", 1), prod("KIT UNIFICADO TACOGRAFO*** 4300", 1), prod("Original VDO Printer Paper", 1), prod("NºVEHICULO:1211", 1)] }))).toBe(true);
    expect(esDeTacografo(lect({ productos: [prod("VERIFICA.PRESIONES X MATRICULA", 1), prod("REVISION DE FLOTA", 1)] }))).toBe(false);
    expect(esDeTacografo(lect({ productos: [prod("REVISION TACOGRAFO DIGITAL VDO", 1), prod("EQUILIBRADO CAMION", 2)] }))).toBe(false);
  });
});

describe("a dónde va la goma que sale", () => {
  const o = { vehiculoId: "v", km: 10, fecha: null, destinoSaliente: "almacen_flota", observacion: "Alb", reesculturado: false, salidaYaApuntada: false, proveedor: "Sea" };
  const nueva = (pos: string, haySaliente = true): CambioDecidido =>
    ({ posicionId: pos, codigo: pos, origen: "proveedor_nuevo", goma: gomaDeTexto("295/80X22.5 HANKOOK AH51"), haySaliente });

  it("a la papelera de reciclaje", () => {
    const a = acciones([{ ...nueva("e1i"), sale: { a: "papelera" } }], o);
    expect(a[0]).toMatchObject({ rpc: "tc_desmontar_neumatico", posicion_origen: "e1i", args: { p_nuevo_estado: "pendiente_reciclaje" } });
    expect(a[0].destino_codigo).toBeUndefined();
  });

  it("dos nuevas al 1er eje y las de ahí pasan al 3er eje: primero se quita la del 3er eje", () => {
    let c: CambioDecidido[] = [nueva("e1i"), nueva("e1d")];
    c = ponerSalida(c, "e1i", { a: "posicion", posicionId: "e3i" }, { posicionId: "e3i", codigo: "e3i", origen: "proveedor_nuevo", haySaliente: true });
    c = ponerSalida(c, "e1d", { a: "posicion", posicionId: "e3d" }, { posicionId: "e3d", codigo: "e3d", origen: "proveedor_nuevo", haySaliente: true });
    c = ponerSalida(c, "e3d", { a: "papelera" });
    expect(c.map((x) => x.posicionId)).toEqual(["e1i", "e1d", "e3i", "e3d"]);
    expect(faltaEnCambio(c[2])).toBeNull();
    const a = acciones(c, o);
    expect(a.map((x) => `${x.rpc}:${x.posicion_origen ?? (x.args as Record<string, unknown>).p_posicion}`)).toEqual([
      "tc_desmontar_neumatico:e3i", "tc_desmontar_neumatico:e3d",
      "tc_cambiar_posicion:e1i", "tc_cambiar_posicion:e1d",
      "tc_montar_fuera_almacen:e1i", "tc_montar_fuera_almacen:e1d",
    ]);
    expect(a[1].args).toMatchObject({ p_nuevo_estado: "pendiente_reciclaje" });
    expect(a[2].args).toMatchObject({ p_posicion_destino: "e3i" });
  });

  it("en cadena: E1 → E2 → E3, se mueve primero la que va a la rueda libre", () => {
    let c: CambioDecidido[] = [nueva("e1")];
    c = ponerSalida(c, "e1", { a: "posicion", posicionId: "e2" }, { posicionId: "e2", codigo: "e2", origen: "proveedor_nuevo", haySaliente: true });
    c = ponerSalida(c, "e2", { a: "posicion", posicionId: "e3" }, { posicionId: "e3", codigo: "e3", origen: "proveedor_nuevo", haySaliente: true });
    const a = acciones(c, o);
    expect(a.map((x) => `${x.rpc}:${x.posicion_origen ?? ""}`)).toEqual([
      "tc_desmontar_neumatico:e3", "tc_cambiar_posicion:e2", "tc_cambiar_posicion:e1", "tc_montar_fuera_almacen:",
    ]);
    // Si la de E1 vuelve al almacén, E2 y E3 dejan de estar en la lista.
    expect(ponerSalida(c, "e1", { a: "almacen" }).map((x) => x.posicionId)).toEqual(["e1"]);
    // Y si se quita E2, la de E1 vuelve a ir al almacén.
    const q = quitarCambio(c, "e2");
    expect(q.map((x) => x.posicionId)).toEqual(["e1"]);
    expect(q[0].sale).toEqual({ a: "almacen" });
  });
});
