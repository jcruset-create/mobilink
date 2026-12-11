# F2-8 · Pantalla del técnico y sincronización en la ficha

Rama `claude/f2-8-tecnico-sincronizacion` (sobre `claude/f2-6-cola`).

## Qué hay

### 1. Hoja de ruedas en la web del técnico (`/operario/asistencias`)

- `src/components/tyrecontrol/RuedasOperario.tsx`: bloque «Ruedas» en cada
  asistencia activa de `RoadsideOperatorPage`. Es el mismo `RuedasTyreControl`
  del panel (plano real, selección por rueda o por eje, hoja de reparación,
  sustitución y desmontaje, fotos, enviar a validar) con otro cliente.
- `hojaApi.ts` tiene ahora dos clientes con la misma forma, servidos por un
  contexto React (`HojaApiContexto` / `useHojaApi`):
  - panel: `/api/tyrecontrol/asistencias/:id/…` con la sesión del panel;
  - técnico (`crearHojaApiOperario(sesion)`): `/api/roadside-operator/assistances/:id/…`
    (`/ruedas`, `/ruedas/operaciones`, `/tc-evidencias`) con las cabeceras
    `x-roadside-operator-name` / `-code`, como el resto de esa web.
- `capacidades` (`hojaApiLogica.ts`) ajusta la pantalla a lo que el servidor
  deja hacer al técnico (D3): solo edita y envía su BORRADOR, no recomprueba ni
  anula, no ve el almacén de la empresa ni el testigo de montaje. Lo que recibe
  (lista blanca de `planoParaTecnico`) se adapta a la forma del panel sin
  inventar ids de TC.
- Fotos con `<input type="file" accept="image/*" capture="environment">`
  (cámara en el móvil) y aviso «Faltan N fotos obligatorias: …» en la hoja.
- Si `/ruedas` da 404 (llaves apagadas o asistencia ajena), no se pinta nada.

**Pendiente de decidir:** el técnico no tiene ruta de stock. En una
sustitución con procedencia «Almacén de la empresa (TyreControl)» la hoja le
dice que guarde el borrador y que la oficina elija el neumático. Darle la ruta
supondría enseñarle ids de producto de TC (fuera de la lista blanca de D3).

### 2. Desborde en 390 px del bloque «Ruedas · TyreControl» (panel)

- La rejilla de la ficha (`RoadsideAssistanceView`) pasa a `grid-cols-1` en
  móvil: sin él su única columna es `auto` y la ensancha el contenido mínimo
  más ancho de cualquier hermano (en Safari, un `<select>` con un cliente de
  nombre largo), arrastrando todo el bloque fuera del modal.
- `min-w-0` en el envoltorio y en la sección, `overflow-x-clip` (no `hidden`,
  para no romper la barra `sticky`), menos relleno en móvil y cajas de la
  rejilla a la medida del ancho real (`anchoCajaRejilla`, 44–64 px); la rejilla
  tiene además su propio `overflow-x-auto` por si un plano no cupiera.

### 3. Sincronización en la ficha (panel)

`src/components/tyrecontrol/SincronizacionRuedas.tsx`, debajo de «Ruedas»;
solo con `TC_RUEDAS_COLA=1` (si no, 404 y no se pinta).

- Por operación: estado (Borrador, Pendiente de validar, Validada, Pendiente
  de envío, Enviada, Confirmada, Conflicto, Error, Anulada; y Rechazada),
  último cambio, intentos, motivo del error en claro, historial y acciones.
- **Simulada** va aparte: etiqueta «Simulada», violeta con borde discontinuo,
  la frase «Simulacro: no se ha enviado nada a TyreControl.» y una banda
  «SIMULACRO» arriba cuando todas las escrituras están apagadas. Enviada y
  Confirmada llevan la marca verde «ESCRITURA REAL».
- Acciones: Recomprobar (BORRADOR), Encolar (superadmin de TC; deshabilitada
  con motivo si se quedaría en simulacro), Reintentar (superadmin de TC, en
  ERROR) y Resolver rectificación (admin de Assist; decisión y nota).
- El servidor amplía `GET …/ruedas/sincronizacion` con `updatedAtMs`,
  `errorCodigo`, `errorMensaje` (recortado), `escrituraActiva` por operación, y
  `permisos` y `escrituras` (por tipo) en la respuesta. No enciende nada.

## Análisis: la hoja de ruedas en la APK (flutter_app)

No se toca en esta rama. Lo que haría falta:

**Llamadas** (todas existen ya y se han probado en staging):
`GET /api/roadside-operator/assistances/:id/ruedas` (plano + `hoja`),
`GET|POST /…/ruedas/operaciones`, `PATCH /…/ruedas/operaciones/:opId`,
`POST /…/ruedas/operaciones/:opId/enviar-validar`,
`GET|POST /…/tc-evidencias`, `GET /…/tc-evidencias/:eid/url`. Van en
`services/api_service.dart` con las cabeceras que ya usa (ojo: la APK manda el
nombre con `Uri.encodeComponent`; comprobar que estas rutas lo decodifican
igual que las demás).

**Pantallas:**
1. Bloque «Ruedas» en `assistance_detail_screen.dart`: pestañas tractora /
   remolque, plano (reutilizar `widgets/plano_ruedas.dart` de la OTF, que ya
   coloca las cajas con el mismo margen que `shared/planoMargen.ts`, más una
   rejilla por ejes para planos sin calibrar), selección múltiple y la lista de
   operaciones con su estado.
2. `ruedas_hoja_screen.dart`: hoja por rueda (pestañas si son varias) con las
   tres variantes; los catálogos y la validación local son los de
   `shared/hojaRuedas.ts` (portarlos a Dart o servirlos desde el servidor).
3. Fotos: `services/camara.dart` / `image_picker`, subida multipart con el
   `clientOpId` y aviso de las obligatorias que faltan.

**Sin conexión:** el `clientOpId` y el `clientActionId` se generan en el móvil
y el servidor ya es idempotente con ellos, así que crear, editar y subir fotos
pueden ir a la cola de `offline_store.dart` (como `enqueueOtf`); enviar a
validar, solo con conexión (el servidor comprueba las fotos).

**Esfuerzo:** unos 5–7 días de una persona: 1–2 el plano y la lista, 2–3 la
hoja con sus tres variantes y la validación, 1 las fotos y la cola sin
conexión, 1 pruebas en dispositivo (Android e iOS) y subida de versión.
