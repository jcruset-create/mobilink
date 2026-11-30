/**
 * Envuelve a una pantalla que ya trabaja con la empresa activa.
 *
 * Hace una sola cosa: mirar si la URL trae un `?empresa=` DISTINTO de la
 * activa y, si lo trae, preguntar en vez de obedecer.
 *
 * ── Por qué pregunta ────────────────────────────────────────────────────────
 *
 * Un enlace pegado en un correo o en un WhatsApp no sabe en qué empresa
 * estaba quien lo abre. Si cambiara la empresa sin avisar, esa persona
 * acabaría mirando —o tocando— los neumáticos de otro cliente creyendo que
 * son los del que tenía abierto. Preguntar cuesta un clic; deshacer un
 * montaje escrito en la empresa equivocada, no.
 *
 * ── Por qué es un envoltorio y no vive en el layout ─────────────────────────
 *
 * Porque no todas las pantallas trabajan con la empresa activa. Las que
 * tratan de las empresas en sí (Empresas, Delegaciones, Usuarios) y la ficha
 * de un vehículo, que se abre por su id sea de quien sea, no tienen nada que
 * vigilar. Y el Inicio y los informes tienen que pintar aunque la lista de
 * empresas no haya cargado: leen la activa si la hay, pero no se les pone
 * delante un guardia que pueda dejarlos en blanco.
 *
 * (Nació así por otra razón: mientras se convertían las pantallas una a una,
 * las que quedaban usaban ese mismo `?empresa=` como su propio selector, y
 * vigilarlo desde el layout las habría bloqueado.)
 *
 * Una empresa que no está en la lista del usuario se quita de la URL sin
 * decir nada: el id de una empresa ajena no debe servir ni para confirmar
 * que existe.
 */
import { useEffect, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { useEmpresaActiva } from "../contexts/EmpresaActivaContext";
import { conflictoDeEnlace } from "../services/empresaActiva";

export default function ConEmpresaActiva({ children }: { children: ReactNode }) {
  const { fase, empresaId, empresa, empresas, elegir, error } = useEmpresaActiva();
  const [params, setParams] = useSearchParams();

  const conflicto = fase === "lista"
    ? conflictoDeEnlace(params.get("empresa"), empresaId, empresas)
    : { tipo: "ninguno" as const };

  const quitarDeLaUrl = () =>
    setParams((p) => {
      const nuevo = new URLSearchParams(p);
      nuevo.delete("empresa");
      return nuevo;
    }, { replace: true });

  useEffect(() => {
    if (conflicto.tipo === "ajena") quitarDeLaUrl();
    // Solo cuando cambia el tipo de conflicto; `quitarDeLaUrl` es estable en
    // lo que importa (lee los parámetros en el momento de ejecutarse).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conflicto.tipo]);

  // El layout no deja llegar aquí mientras se carga o se pregunta. Lo único
  // que puede faltar es la lista entera, y entonces se dice por qué.
  if (fase !== "lista") {
    return (
      <div className="max-w-xl rounded-2xl border border-amber-500/40 bg-amber-500/10 p-5 text-sm text-amber-200">
        {error
          ? <>No se ha podido saber con qué empresa trabajas: {error}. Recarga la página; si sigue igual, avisa a un administrador.</>
          : <>Tu usuario no tiene ninguna empresa asignada, así que aquí no hay nada que enseñar. Pídele a un administrador que te dé acceso a la que te toque.</>}
      </div>
    );
  }

  if (conflicto.tipo === "otra") {
    return (
      <div className="max-w-2xl rounded-2xl border border-amber-500/50 bg-amber-500/10 p-5">
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
          <div className="grid gap-3">
            <div className="text-base font-extrabold text-amber-200">Este enlace es de otra empresa</div>
            <p className="text-sm leading-relaxed text-amber-100">
              Lleva a <b>{conflicto.nombre}</b> y ahora mismo estás trabajando en{" "}
              <b>{empresa?.nombre ?? "otra empresa"}</b>. No se cambia solo: dímelo tú.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => { elegir(conflicto.empresaId); quitarDeLaUrl(); }}
                className="min-h-[44px] rounded-lg bg-amber-500 px-4 py-2 text-sm font-extrabold text-amber-950 hover:bg-amber-400">
                Cambiar a {conflicto.nombre}
              </button>
              <button
                type="button"
                onClick={quitarDeLaUrl}
                className="min-h-[44px] rounded-lg border border-amber-600 px-4 py-2 text-sm font-bold text-amber-200 hover:bg-amber-500/10">
                Quedarme en {empresa?.nombre ?? "la actual"}
              </button>
            </div>
            <p className="text-[11px] text-amber-200/70">
              Si cambias, cambia para todas las pantallas, igual que si lo hicieras desde la cabecera.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
