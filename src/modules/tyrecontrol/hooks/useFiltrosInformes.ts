import { useCallback, useMemo, useState } from "react";
import type { FiltrosInformes } from "../types/informes";
import { useTyreAuth } from "../contexts/TyreAuthContext";
import { useEmpresaActiva } from "../contexts/EmpresaActivaContext";

/**
 * Los filtros globales de Informes, compartidos por el Inicio y por toda la
 * sección Informes.
 *
 * ── La empresa NO es un filtro de aquí ──────────────────────────────────────
 *
 * Es la empresa ACTIVA de la sesión: se elige al entrar en TyreControl y se
 * cambia en la cabecera. Aquí hubo un desplegable con «Todas las empresas», y
 * era el valor por defecto: el Inicio y los informes arrancaban sumando las
 * flotas de todos los clientes. Lo que se guarda en este estado son solo las
 * fechas; la empresa se lee de la sesión en cada render, así que cambiarla en
 * la cabecera cambia el Inicio y los once informes a la vez.
 *
 * `setFiltros` sigue aceptando el objeto entero, para no tocar a quien lo
 * llama, pero la empresa que le llegue se ignora: desde un informe no se
 * cambia de empresa.
 *
 * ── Si no hay empresa activa ────────────────────────────────────────────────
 *
 * Pasa si la lista de empresas no ha cargado. Entonces se cae a lo de antes
 * —el cliente a la suya, el resto a todas las que la RLS le deje ver— en vez
 * de dejar el Inicio en blanco: el guardia de la empresa activa falla
 * abierto, y esto con él.
 */
export function useFiltrosInformes() {
  const { perfil } = useTyreAuth();
  const esCliente = perfil?.rol === "cliente" && !perfil?.es_superadmin;
  const activa = useEmpresaActiva();

  const [fechas, setFechas] = useState<{ desde: string | null; hasta: string | null }>({ desde: null, hasta: null });

  const empresaId = activa.empresaId || (esCliente ? (perfil?.empresa_id ?? null) : null);
  const filtros = useMemo<FiltrosInformes>(
    () => ({ empresaId, desde: fechas.desde, hasta: fechas.hasta }),
    [empresaId, fechas],
  );
  const setFiltros = useCallback(
    (f: FiltrosInformes) => setFechas({ desde: f.desde ?? null, hasta: f.hasta ?? null }),
    [],
  );

  return {
    filtros,
    setFiltros,
    esCliente,
    /** Para poner el nombre de la empresa en la cabecera de un informe. */
    empresas: activa.empresas,
    /** `true` cuando la empresa viene de la sesión y no hay nada que elegir. */
    empresaFija: Boolean(activa.empresaId),
  };
}
