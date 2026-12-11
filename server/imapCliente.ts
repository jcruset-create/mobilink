/**
 * Crea un cliente IMAP que no puede tumbar el servidor.
 *
 * ImapFlow emite el evento `error` cuando el socket se cae o se agota el
 * tiempo (p. ej. «Socket timeout» con el buzón colgado). Un EventEmitter sin
 * nadie escuchando `error` lanza la excepción fuera de cualquier try/catch y
 * Node se cierra con status 1: eso le pasó a producción el 11/12 a las 06:58.
 *
 * Con el oyente, el fallo se queda en un aviso en el log y la operación en
 * curso falla por su cuenta (la promesa pendiente se rechaza), que es donde
 * cada buzón ya lo gestiona.
 */
import { ImapFlow, type ImapFlowOptions } from "imapflow";

export function nuevoClienteImap(opciones: ImapFlowOptions, etiqueta: string): ImapFlow {
  const cliente = new ImapFlow(opciones);
  cliente.on("error", (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[imap ${etiqueta}] error de conexión: ${msg}`);
  });
  return cliente;
}
