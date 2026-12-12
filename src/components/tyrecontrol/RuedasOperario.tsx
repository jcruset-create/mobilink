/**
 * F2-8 · Bloque «Ruedas» en la ficha de la asistencia de la web del técnico
 * (/operario/asistencias).
 *
 * Es el mismo bloque del panel (`RuedasTyreControl`: plano real, selección de
 * rueda, hoja de reparación, sustitución y desmontaje, fotos y enviar a
 * validar) con el cliente del operario: rutas `/api/roadside-operator/…` y la
 * autenticación de esa web (`x-roadside-operator-name` / `-code`). Lo que ve y
 * hace el técnico lo decide el servidor (lista blanca de D3, solo BORRADOR).
 *
 * Si la ruta da 404 (llaves apagadas o asistencia que no es suya), no se pinta.
 */
import { useMemo } from "react";

import type { RoadsideOperatorSession } from "../../modules/roadsideOperatorApi";
import { HojaApiContexto, crearHojaApiOperario } from "./hojaApi";
import RuedasTyreControl from "./RuedasTyreControl";

export default function RuedasOperario({ assistanceId, session }: { assistanceId: number; session: RoadsideOperatorSession }) {
  const api = useMemo(() => crearHojaApiOperario(session), [session.techName, session.code]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <HojaApiContexto.Provider value={api}>
      {/* Fondo opaco: el bloque es oscuro y semitransparente, y aquí va sobre la tarjeta blanca. */}
      <div className="mt-3 min-w-0 rounded-xl bg-slate-950">
        <RuedasTyreControl assistanceId={assistanceId} titulo="🛞 Ruedas" />
      </div>
    </HojaApiContexto.Provider>
  );
}
