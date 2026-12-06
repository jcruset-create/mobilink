/**
 * Límites del receptor: lo que impide que un solo origen lo acapare.
 *
 * Son contadores en memoria, por proceso. No sustituyen a un cortafuegos:
 * acotan el daño de un equipo averiado o de alguien probando IMEI al azar.
 */

/** Cuenta sucesos por clave en ventanas fijas de un minuto. */
export class VentanaPorMinuto {
  private ventana = 0;
  private readonly cuentas = new Map<string, number>();

  constructor(
    private readonly maximo: number,
    private readonly ahora: () => number = Date.now,
  ) {}

  /** Anota un suceso y dice si sigue dentro del límite. */
  permitir(clave: string): boolean {
    const actual = Math.floor(this.ahora() / 60_000);
    if (actual !== this.ventana) {
      this.ventana = actual;
      this.cuentas.clear();
    }
    const n = (this.cuentas.get(clave) ?? 0) + 1;
    this.cuentas.set(clave, n);
    return n <= this.maximo;
  }
}

/** Cuántas conexiones abiertas tiene cada IP. */
export class ConexionesPorIp {
  private readonly abiertas = new Map<string, number>();

  constructor(private readonly maximo: number) {}

  entrar(ip: string): boolean {
    const n = this.abiertas.get(ip) ?? 0;
    if (n >= this.maximo) return false;
    this.abiertas.set(ip, n + 1);
    return true;
  }

  salir(ip: string): void {
    const n = (this.abiertas.get(ip) ?? 0) - 1;
    if (n <= 0) this.abiertas.delete(ip);
    else this.abiertas.set(ip, n);
  }
}

/**
 * Caché de la lista de equipos autorizados. Evita una consulta por conexión
 * y, sobre todo, que alguien que pruebe IMEI al azar convierta cada intento en
 * una consulta: los «no existe» también se recuerdan. Con tamaño acotado.
 */
export class CacheConCaducidad<T> {
  private readonly datos = new Map<string, { valor: T; caduca: number }>();

  constructor(
    private readonly duracionMs: number,
    private readonly maximo = 20_000,
    private readonly ahora: () => number = Date.now,
  ) {}

  leer(clave: string): { valor: T } | null {
    const e = this.datos.get(clave);
    if (!e) return null;
    if (e.caduca <= this.ahora()) {
      this.datos.delete(clave);
      return null;
    }
    return { valor: e.valor };
  }

  guardar(clave: string, valor: T): void {
    if (this.duracionMs <= 0) return;
    if (this.datos.size >= this.maximo) this.datos.clear();
    this.datos.set(clave, { valor, caduca: this.ahora() + this.duracionMs });
  }
}
