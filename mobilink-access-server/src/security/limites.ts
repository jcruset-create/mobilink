/**
 * Idempotencia y límites de frecuencia.
 *
 * IDEMPOTENCIA. Cada orden que cambia algo (abrir, teléfonos) lleva una
 * `Idempotency-Key`. La misma clave:
 *   · mientras la primera está en curso → 409 (no se manda otra al router);
 *   · ya terminada → se devuelve el MISMO resultado, sin repetir nada.
 * Así un doble clic, un reintento del navegador o de la red no abre dos veces.
 * Las claves de las APERTURAS se guardan además en disco: tampoco tras un
 * reinicio de la pasarela (y una que quedó a medias se da por desconocida).
 *
 * LÍMITES. Una puerta no recibe otra orden mientras dura su impulso (más un
 * segundo), y la pasarela entera tiene un tope por minuto.
 */

import fs from "node:fs";

export type EstadoIdem<T> = { estado: "en_curso" } | { estado: "hecho"; resultado: T; en: number };

type OpcionesIdem<T> = {
  ttlMs?: number;
  /**
   * Fichero donde se guardan las claves (sólo las que `persistir` acepte).
   * Tras un reinicio, la misma clave sigue sin llegar dos veces al router.
   */
  fichero?: string;
  persistir?: (clave: string) => boolean;
  /**
   * Una clave que estaba «en curso» cuando la pasarela se paró (corte,
   * reinicio): no se sabe si la orden llegó. Se contesta esto y NO se repite.
   */
  interrumpida?: (clave: string) => T;
  ahora?: number;
};

export class Idempotencia<T> {
  private mapa = new Map<string, EstadoIdem<T>>();
  private readonly ttlMs: number;
  private readonly fichero: string | null;
  private readonly persistir: (clave: string) => boolean;
  private lineas = 0;

  constructor(opciones: OpcionesIdem<T> | number = {}) {
    const o: OpcionesIdem<T> = typeof opciones === "number" ? { ttlMs: opciones } : opciones;
    this.ttlMs = o.ttlMs ?? 15 * 60_000;
    this.fichero = o.fichero ?? null;
    this.persistir = o.persistir ?? (() => true);
    if (this.fichero) this.cargar(o.ahora ?? Date.now(), o.interrumpida);
  }

  /** null = adelante (queda «en curso»); si no, lo que ya hay. Síncrono: sin carreras. */
  empezar(clave: string, ahora = Date.now()): EstadoIdem<T> | null {
    this.limpiar(ahora);
    const hay = this.mapa.get(clave);
    if (hay) return hay;
    this.mapa.set(clave, { estado: "en_curso" });
    this.anotar(clave, { e: "en_curso", en: ahora });
    return null;
  }

  terminar(clave: string, resultado: T, ahora = Date.now()): void {
    this.mapa.set(clave, { estado: "hecho", resultado, en: ahora });
    this.anotar(clave, { e: "hecho", en: ahora, r: resultado });
  }

  /** Para cuando la orden ni siquiera se intentó (validación): la clave queda libre. */
  liberar(clave: string): void {
    if (this.mapa.get(clave)?.estado === "en_curso") {
      this.mapa.delete(clave);
      this.anotar(clave, { e: "libre", en: Date.now() });
    }
  }

  private limpiar(ahora: number) {
    for (const [k, v] of this.mapa) if (v.estado === "hecho" && ahora - v.en > this.ttlMs) this.mapa.delete(k);
  }

  private anotar(clave: string, dato: { e: string; en: number; r?: T }) {
    if (!this.fichero || !this.persistir(clave)) return;
    fs.appendFileSync(this.fichero, `${JSON.stringify({ k: clave, ...dato })}\n`, { mode: 0o640 });
    if (++this.lineas > 20_000) this.compactar();
  }

  private cargar(ahora: number, interrumpida?: (clave: string) => T) {
    let texto = "";
    try {
      texto = fs.readFileSync(this.fichero!, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const ultimo = new Map<string, { e: string; en: number; r?: T }>();
    for (const linea of texto.split("\n")) {
      if (!linea) continue;
      try {
        const x = JSON.parse(linea) as { k?: unknown; e?: unknown; en?: unknown; r?: T };
        if (typeof x.k === "string" && typeof x.e === "string" && typeof x.en === "number") ultimo.set(x.k, { e: x.e, en: x.en, r: x.r });
      } catch {
        // Línea cortada: se ignora.
      }
    }
    for (const [k, x] of ultimo) {
      if (ahora - x.en > this.ttlMs) continue;
      if (x.e === "hecho" && x.r !== undefined) this.mapa.set(k, { estado: "hecho", resultado: x.r, en: x.en });
      // Estaba en curso al pararse: resultado desconocido, nunca se repite.
      else if (x.e === "en_curso" && interrumpida) this.mapa.set(k, { estado: "hecho", resultado: interrumpida(k), en: x.en });
    }
    this.compactar();
  }

  private compactar() {
    const tmp = `${this.fichero}.tmp`;
    const lineas: string[] = [];
    for (const [k, v] of this.mapa) {
      if (!this.persistir(k)) continue;
      lineas.push(JSON.stringify(v.estado === "hecho" ? { k, e: "hecho", en: v.en, r: v.resultado } : { k, e: "en_curso", en: Date.now() }));
    }
    fs.writeFileSync(tmp, lineas.map((l) => `${l}\n`).join(""), { mode: 0o640 });
    fs.renameSync(tmp, this.fichero!);
    this.lineas = lineas.length;
  }
}

export class LimitePorPuerta {
  private ultima = new Map<string, number>();
  private ventana: number[] = [];
  private readonly porMinuto: number;
  constructor(porMinuto = 30) {
    this.porMinuto = porMinuto;
  }

  /** null = puede; si no, milisegundos que faltan. */
  comprobar(puerta: string, impulsoMs: number, ahora = Date.now()): number | null {
    const u = this.ultima.get(puerta);
    const espera = impulsoMs + 1_000;
    if (u !== undefined && ahora - u < espera) return espera - (ahora - u);
    this.ventana = this.ventana.filter((t) => ahora - t < 60_000);
    if (this.ventana.length >= this.porMinuto) return 60_000 - (ahora - this.ventana[0]!);
    return null;
  }

  /** Olvida las aperturas anotadas (pruebas). */
  reiniciar(): void {
    this.ultima.clear();
    this.ventana = [];
  }

  anotar(puerta: string, ahora = Date.now()): void {
    this.ultima.set(puerta, ahora);
    this.ventana.push(ahora);
  }
}
