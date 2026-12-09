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

export type EstadoIdem<T> = { estado: "en_curso"; en?: number; meta?: MetaIdem } | { estado: "hecho"; resultado: T; en: number };
/** Lo que se sabe de una orden al empezarla (p. ej. el modo): se guarda con ella. */
export type MetaIdem = Record<string, string | number | boolean | null>;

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
  interrumpida?: (clave: string, meta: MetaIdem | null) => T;
  ahora?: number;
};

export class Idempotencia<T> {
  private mapa = new Map<string, EstadoIdem<T>>();
  private readonly ttlMs: number;
  private readonly fichero: string | null;
  private readonly persistir: (clave: string) => boolean;
  private lineas = 0;
  /** Líneas ilegibles encontradas al cargar (fichero dañado): se ignoran y se informa. */
  lineasIlegibles = 0;

  constructor(opciones: OpcionesIdem<T> | number = {}) {
    const o: OpcionesIdem<T> = typeof opciones === "number" ? { ttlMs: opciones } : opciones;
    this.ttlMs = o.ttlMs ?? 15 * 60_000;
    this.fichero = o.fichero ?? null;
    this.persistir = o.persistir ?? (() => true);
    if (this.fichero) this.cargar(o.ahora ?? Date.now(), o.interrumpida);
  }

  /** null = adelante (queda «en curso»); si no, lo que ya hay. Síncrono: sin carreras. */
  empezar(clave: string, ahora = Date.now(), meta: MetaIdem | null = null): EstadoIdem<T> | null {
    this.limpiar(ahora);
    const hay = this.mapa.get(clave);
    if (hay) return hay;
    this.mapa.set(clave, { estado: "en_curso", en: ahora, ...(meta ? { meta } : {}) });
    this.anotar(clave, { e: "en_curso", en: ahora, ...(meta ? { m: meta } : {}) });
    return null;
  }

  /**
   * ¿Esta `Idempotency-Key` ya se usó para OTRA orden (otra ruta o método)?
   * Reutilizar una clave con otros parámetros es un error del cliente: se
   * rechaza en lugar de ejecutar una segunda orden con la misma clave.
   */
  usadaEnOtra(clave: string, idemKey: string): boolean {
    const fin = ` ${idemKey}`;
    for (const k of this.mapa.keys()) if (k !== clave && k.endsWith(fin)) return true;
    return false;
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

  private anotar(clave: string, dato: { e: string; en: number; r?: T; m?: MetaIdem }) {
    if (!this.fichero || !this.persistir(clave)) return;
    fs.appendFileSync(this.fichero, `${JSON.stringify({ k: clave, ...dato })}\n`, { mode: 0o640 });
    if (++this.lineas > 20_000) this.compactar();
  }

  private cargar(ahora: number, interrumpida?: (clave: string, meta: MetaIdem | null) => T) {
    let texto = "";
    try {
      texto = fs.readFileSync(this.fichero!, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const ultimo = new Map<string, { e: string; en: number; r?: T; m?: MetaIdem }>();
    let ilegibles = 0;
    for (const linea of texto.split("\n")) {
      if (!linea) continue;
      try {
        const x = JSON.parse(linea) as { k?: unknown; e?: unknown; en?: unknown; r?: T; m?: unknown };
        if (typeof x.k === "string" && typeof x.e === "string" && typeof x.en === "number") {
          ultimo.set(x.k, { e: x.e, en: x.en, r: x.r, m: x.m && typeof x.m === "object" ? (x.m as MetaIdem) : undefined });
        } else ilegibles++;
      } catch {
        // Línea cortada (corte de luz a mitad de escribir): se ignora y se cuenta.
        ilegibles++;
      }
    }
    this.lineasIlegibles = ilegibles;
    for (const [k, x] of ultimo) {
      if (ahora - x.en > this.ttlMs) continue;
      if (x.e === "hecho" && x.r !== undefined) this.mapa.set(k, { estado: "hecho", resultado: x.r, en: x.en });
      // Estaba en curso al pararse: resultado desconocido, nunca se repite.
      // Con el modo en el que EMPEZÓ (meta): una orden de simulación no pasa a «real» tras reiniciar en real.
      else if (x.e === "en_curso" && interrumpida) this.mapa.set(k, { estado: "hecho", resultado: interrumpida(k, x.m ?? null), en: x.en });
    }
    this.compactar();
  }

  private compactar() {
    const tmp = `${this.fichero}.tmp`;
    const lineas: string[] = [];
    for (const [k, v] of this.mapa) {
      if (!this.persistir(k)) continue;
      lineas.push(JSON.stringify(v.estado === "hecho" ? { k, e: "hecho", en: v.en, r: v.resultado } : { k, e: "en_curso", en: v.en ?? Date.now(), ...(v.meta ? { m: v.meta } : {}) }));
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
