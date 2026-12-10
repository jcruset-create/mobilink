/**
 * Al cerrar la sesión del panel se borran las altas pendientes de confirmar
 * (alta segura, A2): llevan datos personales del conductor y no deben quedarse
 * en el dispositivo para la siguiente persona.
 */
import { almacenDelNavegador, olvidarTodasLasPendientes } from "./altaSegura";

export function olvidarAltasPendientes(): void {
  const almacen = almacenDelNavegador();
  if (almacen) olvidarTodasLasPendientes(almacen);
}
