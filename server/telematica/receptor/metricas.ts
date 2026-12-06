/**
 * Contadores del receptor, en memoria, expuestos en el formato de texto de
 * Prometheus. Sin dependencias: son una docena de números.
 *
 * Ninguna etiqueta lleva el IMEI ni la IP: una métrica por equipo no escala y
 * además sacaría identificadores fuera de la base de datos.
 */

export class Metricas {
  private readonly contadores = new Map<string, number>();
  private readonly medidores = new Map<string, () => number>();
  private readonly ayuda = new Map<string, string>();

  describir(nombre: string, ayuda: string): void {
    this.ayuda.set(nombre, ayuda);
  }

  sumar(nombre: string, etiquetas: Record<string, string> = {}, cantidad = 1): void {
    const clave = Metricas.clave(nombre, etiquetas);
    this.contadores.set(clave, (this.contadores.get(clave) ?? 0) + cantidad);
  }

  medidor(nombre: string, leer: () => number): void {
    this.medidores.set(nombre, leer);
  }

  valor(nombre: string, etiquetas: Record<string, string> = {}): number {
    return this.contadores.get(Metricas.clave(nombre, etiquetas)) ?? 0;
  }

  private static clave(nombre: string, etiquetas: Record<string, string>): string {
    const pares = Object.entries(etiquetas)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}="${String(v).replace(/[\\"\n]/g, "_")}"`);
    return pares.length ? `${nombre}{${pares.join(",")}}` : nombre;
  }

  enTexto(): string {
    const lineas: string[] = [];
    const vistos = new Set<string>();
    const cabecera = (nombre: string, tipo: string) => {
      if (vistos.has(nombre)) return;
      vistos.add(nombre);
      if (this.ayuda.has(nombre)) lineas.push(`# HELP ${nombre} ${this.ayuda.get(nombre)}`);
      lineas.push(`# TYPE ${nombre} ${tipo}`);
    };
    for (const [clave, valor] of [...this.contadores].sort(([a], [b]) => a.localeCompare(b))) {
      cabecera(clave.split("{")[0], "counter");
      lineas.push(`${clave} ${valor}`);
    }
    for (const [nombre, leer] of this.medidores) {
      cabecera(nombre, "gauge");
      lineas.push(`${nombre} ${leer()}`);
    }
    return lineas.join("\n") + "\n";
  }
}
