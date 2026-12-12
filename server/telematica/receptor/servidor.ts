/**
 * Servidor TCP del receptor.
 *
 * Hace cuatro cosas y ninguna más: identifica al equipo por su IMEI contra la
 * lista de autorizados, trocea el flujo en paquetes, los guarda y confirma.
 * No sabe de vehículos, de empresas ni de reglas de negocio.
 *
 * Por cada conexión:
 *
 *   [cabecera PROXY, si hay proxy delante]
 *   equipo → 2 bytes de longitud + IMEI        servidor → 01 (aceptado) / 00
 *   equipo → paquete AVL                       servidor → nº de registros (4 bytes)
 *   …
 *
 * Garantías:
 *  - El ACK se escribe DESPUÉS de que la base confirme la transacción. Si
 *    guardar falla, no hay ACK y se corta: el equipo reenvía al reconectar.
 *  - Los paquetes de una conexión se procesan de uno en uno y en orden; mientras
 *    tanto se deja de leer del socket, así que un equipo que envía más rápido
 *    de lo que se guarda no llena la memoria.
 *  - Nada de lo que envíe el otro lado puede tumbar el proceso: todo lo que no
 *    cuadra acaba en un cierre de esa conexión.
 *
 * Comandos (Codec 12), solo con TEL_COMANDOS=1:
 *  - Solo los de lectura de `codec12.ts`; se vuelve a comprobar aquí aunque
 *    la base ya lo impida.
 *  - Uno a la vez por conexión, y solo después de haber confirmado al menos
 *    un paquete AVL en ella: así consta que la sesión de datos está viva.
 *  - La respuesta (Codec 12, tipo 0x06) se casa con el comando en curso. Sin
 *    respuesta en `esperaRespuestaComandoMs`, o si se corta la conexión, el
 *    comando queda 'sin_respuesta' y NO se reenvía solo.
 */

import net from "node:net";
import tls from "node:tls";
import { randomUUID } from "node:crypto";
import { decodificarPaqueteAvl, esCodecAvl } from "../protocolo/codec8.ts";
import { codificarComando, comandoPermitido, decodificarCodec12 } from "../protocolo/codec12.ts";
import { leerImei, RESPUESTA_IMEI_ACEPTADO, RESPUESTA_IMEI_RECHAZADO } from "../protocolo/imei.ts";
import { codificarAck, Tramador, type Trama } from "../protocolo/trama.ts";
import { CODEC_12, ErrorDeProtocolo, type PaqueteAvl } from "../protocolo/tipos.ts";
import type { Almacen, Dispositivo } from "./almacen.ts";
import type { Configuracion } from "./config.ts";
import { CacheConCaducidad, ConexionesPorIp, VentanaPorMinuto } from "./limites.ts";
import type { Metricas } from "./metricas.ts";
import { leerCabeceraProxy } from "./proxy.ts";
import { describirError, type Registro } from "./registro.ts";

export type Receptor = {
  /** Empieza a escuchar. Devuelve el puerto real (útil si se pidió el 0). */
  escuchar(): Promise<{ puerto: number }>;
  /** Deja de aceptar, espera a lo que está a medias y cierra. */
  cerrar(): Promise<void>;
  conexionesAbiertas(): number;
};

type Dependencias = {
  config: Configuracion;
  almacen: Almacen;
  registro: Registro;
  metricas: Metricas;
};

export function crearReceptor({ config, almacen, registro, metricas }: Dependencias): Receptor {
  const conexiones = new Set<Conexion>();
  const porDispositivo = new Map<string, Conexion>();
  const porIp = new ConexionesPorIp(config.maximoConexionesPorIp);
  const saludosPorIp = new VentanaPorMinuto(config.maximoSaludosPorIpYMinuto);
  const rechazosGuardados = new VentanaPorMinuto(config.maximoRechazosGuardadosPorMinuto);
  const cacheImei = new CacheConCaducidad<Dispositivo | null>(config.cacheImeiMs);
  /** Escrituras de cierre en curso: `cerrar()` las espera antes de soltar la base. */
  const escriturasPendientes = new Set<Promise<unknown>>();
  let cerrando = false;

  metricas.describir("tel_conexiones_abiertas", "Conexiones TCP abiertas ahora");
  metricas.describir("tel_conexiones_total", "Conexiones terminadas, por motivo de cierre");
  metricas.describir("tel_saludos_total", "Identificaciones por IMEI, por resultado");
  metricas.describir("tel_paquetes_total", "Paquetes recibidos, por resultado");
  metricas.describir("tel_registros_total", "Registros AVL confirmados al equipo");
  metricas.describir("tel_registros_nuevos_total", "Registros AVL guardados por primera vez");
  metricas.describir("tel_bytes_total", "Bytes recibidos");
  metricas.describir("tel_errores_bd_total", "Operaciones de base de datos fallidas");
  metricas.describir("tel_guardado_ms_total", "Milisegundos acumulados guardando paquetes");
  metricas.describir("tel_comandos_total", "Comandos Codec 12 de lectura, por resultado");
  metricas.medidor("tel_conexiones_abiertas", () => conexiones.size);

  const enSegundoPlano = (p: Promise<unknown>, que: string) => {
    const q = p.catch((e) => {
      metricas.sumar("tel_errores_bd_total", { operacion: que });
      registro.aviso("No se pudo completar una escritura secundaria", { operacion: que, ...describirError(e) });
    });
    escriturasPendientes.add(q);
    void q.finally(() => escriturasPendientes.delete(q));
  };

  async function buscarDispositivo(imei: string): Promise<Dispositivo | null> {
    const enCache = cacheImei.leer(imei);
    if (enCache) return enCache.valor;
    const d = await almacen.buscarDispositivo(imei);
    cacheImei.guardar(imei, d);
    return d;
  }

  class Conexion {
    readonly id = randomUUID();
    private fase: "proxy" | "saludo" | "datos" | "cerrada";
    private ip: string | null;
    private puerto: number | null;
    private ipContada: string | null = null;
    private dispositivo: { id: string; imei: string } | null = null;
    private readonly tramador = new Tramador(config.maximoDatosPaquete);
    private previo: Buffer = Buffer.alloc(0);
    private readonly cola: Buffer[] = [];
    private procesando = false;
    private abiertaEnBase = false;
    private bytes = 0;
    private paquetes = 0;
    private registros = 0;
    private registrosNuevos = 0;
    private rechazosSeguidos = 0;
    private ventanaDeBytes = { minuto: 0, bytes: 0 };
    private frenada: NodeJS.Timeout | null = null;
    private readonly temporizadorSaludo: NodeJS.Timeout;
    private comandoEnCurso: { id: string; texto: string; temporizador: NodeJS.Timeout } | null = null;
    private buscandoComando = false;
    private temporizadorComandos: NodeJS.Timeout | null = null;

    constructor(private readonly socket: net.Socket) {
      this.ip = socket.remoteAddress ?? null;
      this.puerto = socket.remotePort ?? null;
      this.fase = config.protocoloProxy ? "proxy" : "saludo";

      socket.setNoDelay(true);
      socket.setKeepAlive(true, 60_000);
      socket.setTimeout(config.esperaInactividadMs, () => this.cerrar("inactividad"));
      this.temporizadorSaludo = setTimeout(() => {
        if (this.fase === "proxy" || this.fase === "saludo") this.cerrar("sin_saludo");
      }, config.esperaSaludoMs);

      socket.on("data", (trozo: Buffer) => this.alRecibir(trozo));
      socket.on("error", () => this.cerrar("error_de_red"));
      socket.on("close", () => this.cerrar("cierre_del_equipo"));

      if (!config.protocoloProxy && !this.contarIp()) return;
    }

    get ocupada(): boolean {
      return this.procesando;
    }

    /** Aplica el límite por IP en cuanto se conoce la IP real. */
    private contarIp(): boolean {
      const ip = this.ip ?? "desconocida";
      if (!porIp.entrar(ip)) {
        this.cerrar("limite_por_ip");
        return false;
      }
      this.ipContada = ip;
      return true;
    }

    private alRecibir(trozo: Buffer): void {
      if (this.fase === "cerrada") return;
      this.bytes += trozo.length;
      metricas.sumar("tel_bytes_total", {}, trozo.length);

      // Freno de caudal: por encima del límite se deja de leer hasta el minuto
      // siguiente. No se corta: tras horas sin cobertura un equipo descarga
      // mucho de golpe y es legítimo.
      const minuto = Math.floor(Date.now() / 60_000);
      if (minuto !== this.ventanaDeBytes.minuto) this.ventanaDeBytes = { minuto, bytes: 0 };
      this.ventanaDeBytes.bytes += trozo.length;
      if (this.ventanaDeBytes.bytes > config.maximoBytesPorMinuto && !this.frenada) {
        this.socket.pause();
        this.frenada = setTimeout(() => {
          this.frenada = null;
          if (this.fase !== "cerrada" && !this.procesando) this.socket.resume();
        }, (minuto + 1) * 60_000 - Date.now());
      }

      this.cola.push(trozo);
      void this.bombear();
    }

    /** Procesa lo recibido de uno en uno. Nunca hay dos trozos a la vez. */
    private async bombear(): Promise<void> {
      if (this.procesando) return;
      this.procesando = true;
      this.socket.pause();
      try {
        while (this.cola.length && this.fase !== "cerrada") {
          await this.procesar(this.cola.shift()!);
        }
      } catch (e) {
        if (e instanceof ErrorDeProtocolo) {
          metricas.sumar("tel_paquetes_total", { resultado: "protocolo" });
          this.cerrar(`protocolo_${e.codigo}`);
        } else {
          registro.error("Error inesperado procesando una conexión", { conexion: this.id, ...describirError(e) });
          this.cerrar("error_interno");
        }
      } finally {
        this.procesando = false;
        if (this.fase !== "cerrada" && !this.frenada) this.socket.resume();
      }
    }

    private async procesar(trozo: Buffer): Promise<void> {
      let datos = trozo;

      if (this.fase === "proxy") {
        this.previo = Buffer.concat([this.previo, datos]);
        const r = leerCabeceraProxy(this.previo);
        if (r.estado === "incompleto") return;
        if (r.ip) {
          this.ip = r.ip;
          this.puerto = r.puerto;
        }
        datos = this.previo.subarray(r.consumidos);
        this.previo = Buffer.alloc(0);
        this.fase = "saludo";
        if (!this.contarIp()) return;
      }

      if (this.fase === "saludo") {
        this.previo = Buffer.concat([this.previo, datos]);
        const r = leerImei(this.previo);
        if (r.estado === "incompleto") return;
        datos = this.previo.subarray(r.consumidos);
        this.previo = Buffer.alloc(0);
        await this.identificar(r.imei);
      }

      // `identificar` cambia la fase; el compilador no lo ve a través del await.
      if ((this.fase as string) !== "datos" || datos.length === 0) return;
      for (const trama of this.tramador.alimentar(datos)) {
        if ((this.fase as string) !== "datos") return;
        await this.procesarTrama(trama);
      }
    }

    private async identificar(imei: string): Promise<void> {
      if (!saludosPorIp.permitir(this.ip ?? "desconocida")) {
        metricas.sumar("tel_saludos_total", { resultado: "limite_por_ip" });
        this.cerrar("demasiados_saludos");
        return;
      }

      let d: Dispositivo | null;
      try {
        d = await buscarDispositivo(imei);
      } catch (e) {
        // Sin base de datos no se puede saber si está autorizado, y aunque lo
        // estuviera no habría dónde guardar. Se corta SIN contestar: el equipo
        // reintenta más tarde y no pierde nada.
        metricas.sumar("tel_errores_bd_total", { operacion: "buscar_dispositivo" });
        registro.error("No se pudo consultar la lista de equipos", describirError(e));
        this.cerrar("bd_no_disponible");
        return;
      }
      if (this.fase !== "saludo") return;

      if (!d || d.estado !== "autorizado") {
        const resultado = d?.estado === "bloqueado" ? "imei_bloqueado" : "imei_no_autorizado";
        metricas.sumar("tel_saludos_total", { resultado });
        registro.aviso("IMEI rechazado", { imei, ip: this.ip, resultado });
        if (rechazosGuardados.permitir("todos")) {
          enSegundoPlano(
            almacen.abrirConexion({
              id: this.id,
              dispositivoId: d?.id ?? null,
              imei,
              ip: this.ip,
              puerto: this.puerto,
              resultado,
              cerrada: { motivo: resultado, bytes: this.bytes },
            }),
            "guardar_rechazo",
          );
        }
        this.socket.end(RESPUESTA_IMEI_RECHAZADO);
        this.cerrar(resultado, { sinDestruir: true });
        return;
      }

      try {
        await almacen.abrirConexion({
          id: this.id,
          dispositivoId: d.id,
          imei,
          ip: this.ip,
          puerto: this.puerto,
          resultado: "aceptada",
        });
      } catch (e) {
        metricas.sumar("tel_errores_bd_total", { operacion: "abrir_conexion" });
        registro.error("No se pudo registrar la conexión", describirError(e));
        this.cerrar("bd_no_disponible");
        return;
      }
      this.abiertaEnBase = true;
      if (this.fase !== "saludo") {
        // Se cerró mientras se registraba: hay que dejar la fila cerrada.
        this.anotarCierre("cierre_del_equipo");
        return;
      }

      // Un equipo, una conexión. Si llega otra con el mismo IMEI, la anterior
      // estaba muerta sin que nos hubiéramos enterado (o es una suplantación:
      // queda registrada como 'sustituida' y se ve en el diagnóstico).
      const anterior = porDispositivo.get(d.id);
      if (anterior && anterior !== this) anterior.cerrar("sustituida");
      porDispositivo.set(d.id, this);

      this.dispositivo = { id: d.id, imei };
      this.fase = "datos";
      clearTimeout(this.temporizadorSaludo);
      metricas.sumar("tel_saludos_total", { resultado: "aceptado" });
      registro.info("Equipo conectado", { imei, ip: this.ip, conexion: this.id });
      this.socket.write(RESPUESTA_IMEI_ACEPTADO);
    }

    private async procesarTrama(trama: Trama): Promise<void> {
      if (trama.tipo === "latido") {
        metricas.sumar("tel_paquetes_total", { resultado: "latido" });
        return;
      }
      const dispositivo = this.dispositivo!;
      this.paquetes += 1;

      if (!trama.crcCorrecto) {
        metricas.sumar("tel_paquetes_total", { resultado: "crc_invalido" });
        this.rechazosSeguidos += 1;
        registro.aviso("Paquete con CRC incorrecto", { imei: dispositivo.imei, bytes: trama.bruto.length });
        this.guardarMuestra(trama, "crc_invalido", 0);
        // 0 registros aceptados: el equipo lo reenvía.
        this.socket.write(codificarAck(0));
        if (this.rechazosSeguidos >= config.maximoRechazosSeguidos) this.cerrar("crc_repetido");
        return;
      }

      if (!esCodecAvl(trama.codec)) {
        // Codec 12, 13, 14…: respuestas a comandos o datos de un puerto serie.
        // Se guardan tal cual y no se confirman (no llevan ACK). Si es la
        // respuesta al comando en curso, además se anota en tel_comandos.
        metricas.sumar("tel_paquetes_total", { resultado: "otro_codec" });
        this.rechazosSeguidos = 0;
        if (trama.codec === CODEC_12) this.alResponderComando(trama.datos);
        try {
          await almacen.guardarPaqueteSuelto({
            dispositivoId: dispositivo.id,
            conexionId: this.id,
            codec: trama.codec,
            bruto: trama.bruto,
            resultado: "otro_codec",
            ackRegistros: null,
          });
        } catch (e) {
          metricas.sumar("tel_errores_bd_total", { operacion: "guardar_otro_codec" });
          registro.error("No se pudo guardar un paquete sin registros AVL", describirError(e));
        }
        return;
      }

      let paquete: PaqueteAvl;
      try {
        paquete = decodificarPaqueteAvl(trama.datos);
      } catch (e) {
        if (!(e instanceof ErrorDeProtocolo)) throw e;
        // CRC correcto y contenido ilegible: o el equipo envía algo que no
        // está en la documentación o el decodificador tiene un fallo. No se
        // confirma (no se han guardado registros), se conserva el paquete
        // para estudiarlo y se corta. Tiene que saltar una alarma: mientras
        // no se arregle, ese equipo no avanza.
        metricas.sumar("tel_paquetes_total", { resultado: "malformado" });
        registro.error("Paquete con CRC correcto que no se puede decodificar", {
          imei: dispositivo.imei,
          bytes: trama.bruto.length,
          codigo: e.codigo,
        });
        this.guardarMuestra(trama, "malformado", null);
        this.cerrar("malformado");
        return;
      }

      const inicio = Date.now();
      let nuevos: number;
      try {
        ({ nuevos } = await almacen.guardarPaqueteAvl({
          dispositivoId: dispositivo.id,
          conexionId: this.id,
          codec: trama.codec,
          bruto: trama.bruto,
          registros: paquete.registros,
        }));
      } catch (e) {
        // Sin COMMIT no hay ACK. El equipo conserva los registros y los
        // reenvía en la siguiente conexión.
        metricas.sumar("tel_errores_bd_total", { operacion: "guardar_paquete" });
        metricas.sumar("tel_paquetes_total", { resultado: "sin_guardar" });
        registro.error("No se pudo guardar un paquete; no se confirma", { imei: dispositivo.imei, ...describirError(e) });
        this.cerrar("bd_error");
        return;
      }
      metricas.sumar("tel_guardado_ms_total", {}, Date.now() - inicio);

      const total = paquete.registros.length;
      this.rechazosSeguidos = 0;
      this.registros += total;
      this.registrosNuevos += nuevos;
      metricas.sumar("tel_paquetes_total", { resultado: "aceptado" });
      metricas.sumar("tel_registros_total", {}, total);
      metricas.sumar("tel_registros_nuevos_total", {}, nuevos);
      registro.debug("Paquete guardado", { imei: dispositivo.imei, registros: total, nuevos });

      // Ya está confirmado en la base: ahora sí.
      if (this.fase === "datos") {
        this.socket.write(codificarAck(total));
        this.activarComandos();
      }
    }

    // ── Comandos de solo lectura ────────────────────────────────────────────

    private activarComandos(): void {
      if (!config.comandosActivos || !almacen.tomarComando || this.temporizadorComandos) return;
      this.temporizadorComandos = setInterval(() => void this.enviarSiguienteComando(), config.intervaloComandosMs);
      this.temporizadorComandos.unref();
      void this.enviarSiguienteComando();
    }

    private async enviarSiguienteComando(): Promise<void> {
      if (this.fase !== "datos" || this.comandoEnCurso || this.buscandoComando || cerrando) return;
      const dispositivo = this.dispositivo!;
      this.buscandoComando = true;
      let tomado: { id: string; comando: string } | null = null;
      try {
        tomado = await almacen.tomarComando!(dispositivo.id, this.id);
      } catch (e) {
        metricas.sumar("tel_errores_bd_total", { operacion: "tomar_comando" });
        registro.aviso("No se pudo consultar la cola de comandos", describirError(e));
      } finally {
        this.buscandoComando = false;
      }
      if (!tomado) return;
      if (!comandoPermitido(tomado.comando)) {
        // La base ya lo impide; si llega aquí, algo se ha saltado el CHECK.
        metricas.sumar("tel_comandos_total", { resultado: "rechazado" });
        registro.error("Comando fuera de la lista de lectura: no se envía", { imei: dispositivo.imei, comando: tomado.id });
        enSegundoPlano(almacen.anotarSinRespuesta?.(tomado.id, "rechazado_por_el_receptor") ?? Promise.resolve(), "anotar_comando");
        return;
      }
      if (this.fase !== "datos") {
        enSegundoPlano(almacen.anotarSinRespuesta?.(tomado.id, "conexion_cerrada_antes_de_enviar") ?? Promise.resolve(), "anotar_comando");
        return;
      }
      const temporizador = setTimeout(() => {
        const c = this.comandoEnCurso;
        if (!c || c.id !== tomado!.id) return;
        this.comandoEnCurso = null;
        metricas.sumar("tel_comandos_total", { resultado: "sin_respuesta" });
        enSegundoPlano(almacen.anotarSinRespuesta?.(c.id, "sin_respuesta") ?? Promise.resolve(), "anotar_comando");
      }, config.esperaRespuestaComandoMs);
      temporizador.unref();
      this.comandoEnCurso = { id: tomado.id, texto: tomado.comando, temporizador };
      metricas.sumar("tel_comandos_total", { resultado: "enviado" });
      registro.info("Comando de lectura enviado", { imei: dispositivo.imei, comando: tomado.comando });
      this.socket.write(codificarComando(tomado.comando));
    }

    private alResponderComando(datos: Buffer): void {
      let texto: string;
      try {
        const m = decodificarCodec12(datos);
        if (m.tipo !== "respuesta") return;
        texto = m.texto;
      } catch {
        // El paquete se guarda igual, con su hex, para estudiarlo.
        return;
      }
      const c = this.comandoEnCurso;
      if (!c) {
        metricas.sumar("tel_comandos_total", { resultado: "respuesta_sin_comando" });
        return;
      }
      clearTimeout(c.temporizador);
      this.comandoEnCurso = null;
      metricas.sumar("tel_comandos_total", { resultado: "respondido" });
      enSegundoPlano(almacen.anotarRespuesta?.(c.id, texto) ?? Promise.resolve(), "anotar_comando");
      // El siguiente, si lo hay, sin esperar al temporizador.
      void this.enviarSiguienteComando();
    }

    private guardarMuestra(trama: Extract<Trama, { tipo: "paquete" }>, resultado: "crc_invalido" | "malformado", ack: number | null): void {
      if (!rechazosGuardados.permitir("todos")) return;
      enSegundoPlano(
        almacen.guardarPaqueteSuelto({
          dispositivoId: this.dispositivo!.id,
          conexionId: this.id,
          codec: trama.codec,
          bruto: trama.bruto,
          resultado,
          ackRegistros: ack,
        }),
        "guardar_muestra",
      );
    }

    private anotarCierre(motivo: string): void {
      if (!this.abiertaEnBase) return;
      this.abiertaEnBase = false;
      enSegundoPlano(
        almacen.cerrarConexion(this.id, {
          motivo,
          bytes: this.bytes,
          paquetes: this.paquetes,
          registros: this.registros,
          registrosNuevos: this.registrosNuevos,
        }),
        "cerrar_conexion",
      );
    }

    cerrar(motivo: string, opciones: { sinDestruir?: boolean } = {}): void {
      if (this.fase === "cerrada") return;
      const eraDatos = this.fase === "datos";
      this.fase = "cerrada";
      clearTimeout(this.temporizadorSaludo);
      if (this.frenada) clearTimeout(this.frenada);
      this.frenada = null;
      if (this.temporizadorComandos) clearInterval(this.temporizadorComandos);
      this.temporizadorComandos = null;
      if (this.comandoEnCurso) {
        const c = this.comandoEnCurso;
        clearTimeout(c.temporizador);
        this.comandoEnCurso = null;
        metricas.sumar("tel_comandos_total", { resultado: "sin_respuesta" });
        enSegundoPlano(almacen.anotarSinRespuesta?.(c.id, `conexion_cerrada:${motivo}`.slice(0, 80)) ?? Promise.resolve(), "anotar_comando");
      }
      conexiones.delete(this);
      if (this.ipContada) porIp.salir(this.ipContada);
      if (this.dispositivo && porDispositivo.get(this.dispositivo.id) === this) porDispositivo.delete(this.dispositivo.id);
      metricas.sumar("tel_conexiones_total", { motivo });
      if (eraDatos) {
        registro.info("Equipo desconectado", {
          imei: this.dispositivo?.imei,
          motivo,
          paquetes: this.paquetes,
          registros: this.registros,
          nuevos: this.registrosNuevos,
        });
      }
      this.anotarCierre(motivo);
      if (!opciones.sinDestruir) this.socket.destroy();
      else {
        // Se ha contestado y se ha pedido el cierre; si el otro lado no cierra
        // el suyo, no se le espera indefinidamente.
        const t = setTimeout(() => this.socket.destroy(), 2_000);
        t.unref();
      }
    }
  }

  /** Todos los sockets vivos, también los que ya no cuentan como conexión. */
  const sockets = new Set<net.Socket>();

  const alConectar = (socket: net.Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    if (cerrando || conexiones.size >= config.maximoConexiones) {
      metricas.sumar("tel_conexiones_total", { motivo: cerrando ? "apagando" : "limite_global" });
      socket.destroy();
      return;
    }
    // El `Set` se rellena antes de construir: el constructor puede cerrar.
    const c = new Conexion(socket);
    if (!socket.destroyed) conexiones.add(c);
  };

  const servidor: net.Server = config.tls
    ? tls.createServer({ cert: config.tls.certificado, key: config.tls.clave, minVersion: "TLSv1.2" }, alConectar)
    : net.createServer(alConectar);
  // Un fallo de negociación TLS de un cliente no es un error del servidor.
  servidor.on("tlsClientError", () => metricas.sumar("tel_conexiones_total", { motivo: "tls" }));
  servidor.on("error", (e) => registro.error("Error del servidor TCP", describirError(e)));

  return {
    escuchar: () =>
      new Promise((resolver, rechazar) => {
        servidor.once("error", rechazar);
        servidor.listen(config.puerto, config.host, () => {
          servidor.off("error", rechazar);
          resolver({ puerto: (servidor.address() as net.AddressInfo).port });
        });
      }),

    cerrar: async () => {
      cerrando = true;
      const cerrado = new Promise<void>((r) => servidor.close(() => r()));
      // Se espera a los paquetes que se están guardando: cortarlos ahora no
      // pierde datos (no hay ACK), pero obliga al equipo a reenviar.
      const limite = Date.now() + config.esperaCierreMs;
      while (Date.now() < limite && [...conexiones].some((c) => c.ocupada)) {
        await new Promise((r) => setTimeout(r, 25));
      }
      for (const c of [...conexiones]) c.cerrar("apagado");
      // `close` no termina mientras quede un socket abierto, sea de quien sea.
      for (const s of sockets) s.destroy();
      await cerrado;
      await Promise.allSettled([...escriturasPendientes]);
    },

    conexionesAbiertas: () => conexiones.size,
  };
}
