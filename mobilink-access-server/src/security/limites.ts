/**
 * Idempotencia y límites de frecuencia.
 *
 * IDEMPOTENCIA. Cada orden que cambia algo (abrir, teléfonos) lleva una
 * `Idempotency-Key`. La misma clave:
 *   · mientras la primera está en curso → 409 (no se manda otra al router);
 *   · ya terminada → se devuelve el MISMO resultado, sin repetir nada.
 * Así un doble clic, un reintento del navegador o de la red no abre dos veces.
 *
 * LÍMITES. Una puerta no recibe otra orden mientras dura su impulso (más un
 * segundo), y la pasarela entera tiene un tope por minuto.
 */

export type EstadoIdem<T> = { estado: "en_curso" } | { estado: "hecho"; resultado: T; en: number };

export class Idempotencia<T> {
  private mapa = new Map<string, EstadoIdem<T>>();
  private readonly ttlMs: number;
  constructor(ttlMs = 15 * 60_000) {
    this.ttlMs = ttlMs;
  }

  /** null = adelante (queda «en curso»); si no, lo que ya hay. */
  empezar(clave: string, ahora = Date.now()): EstadoIdem<T> | null {
    this.limpiar(ahora);
    const hay = this.mapa.get(clave);
    if (hay) return hay;
    this.mapa.set(clave, { estado: "en_curso" });
    return null;
  }

  terminar(clave: string, resultado: T, ahora = Date.now()): void {
    this.mapa.set(clave, { estado: "hecho", resultado, en: ahora });
  }

  /** Para cuando la orden ni siquiera se intentó (validación): la clave queda libre. */
  liberar(clave: string): void {
    if (this.mapa.get(clave)?.estado === "en_curso") this.mapa.delete(clave);
  }

  private limpiar(ahora: number) {
    for (const [k, v] of this.mapa) if (v.estado === "hecho" && ahora - v.en > this.ttlMs) this.mapa.delete(k);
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
