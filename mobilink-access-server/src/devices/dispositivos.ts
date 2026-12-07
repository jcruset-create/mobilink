/**
 * De la entrada del registro a un adaptador RUT241 en MODO REAL, comprobando
 * antes lo que se puede comprobar sin red: que el certificado existe y se
 * puede leer, que su huella es la del registro, que la cadena es verificable
 * por Node y que las credenciales existen (sin leerlas en voz alta).
 */

import fs from "node:fs";
import { Rut241 } from "../adapters/teltonika/rut241.ts";
import { analizarPem } from "../adapters/teltonika/certificado.ts";
import { normalizarHuella } from "../adapters/teltonika/transporte.ts";
import { configAdaptador, credencialesDe, ErrorConfig, type Config, type Dispositivo } from "../config/config.ts";

export type Preparado = { rut: Rut241; avisos: string[] };

export function prepararReal(cfg: Config, d: Dispositivo): Preparado {
  const avisos: string[] = [];
  let pem: string;
  try {
    pem = fs.readFileSync(d.certificado, "utf8");
  } catch (e) {
    const codigo = (e as NodeJS.ErrnoException).code;
    throw new ErrorConfig(
      codigo === "EACCES"
        ? `Dispositivo «${d.clave}»: el usuario del servicio no puede leer ${d.certificado} (el certificado es público: 0644, o grupo mobilink-access con 0640).`
        : `Dispositivo «${d.clave}»: no existe el certificado ${d.certificado}.`
    );
  }
  const datos = analizarPem(pem);
  if (normalizarHuella(datos.huella) !== normalizarHuella(d.huellaSha256)) {
    throw new ErrorConfig(`Dispositivo «${d.clave}»: la huella del registro no es la del certificado guardado.`);
  }
  if (!datos.autofirmado && !datos.incluyeCa) {
    avisos.push(`Dispositivo «${d.clave}»: el certificado lo firma una CA que no está en ${d.certificado}; Node no podrá verificarlo. Añade la CA al fichero (docs/CERTIFICADOS.md).`);
  }
  if (datos.diasRestantes < 30) avisos.push(`Dispositivo «${d.clave}»: el certificado del router caduca en ${datos.diasRestantes} días.`);
  credencialesDe(d.credenciales)(); // sólo comprueba que existen y tienen forma
  const redes = d.redesPermitidas?.length ? d.redesPermitidas : cfg.redesPermitidas;
  // Hablar con un router real exige saber a qué red puede ir (la VPN), también desde las herramientas.
  if (!redes.length) throw new ErrorConfig(`Dispositivo «${d.clave}»: sin redes permitidas (PASARELA_REDES_PERMITIDAS o redesPermitidas). No se habla con el router.`);
  const rut = new Rut241({ ...configAdaptador(d, { certificadoPem: pem, redesPermitidas: redes, libreMs: cfg.conexionLibreMs }), salida: "dout1" });
  return { rut, avisos };
}
