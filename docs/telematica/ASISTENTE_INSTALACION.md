# Asistente de instalación: diseño funcional

Estado: **diseño. No se construye en la Fase 1.** Primero en web y después en
`tyrecontrol_app`.

## 1. Qué es y qué no es

Guía paso a paso para el instalador, que comprueba sola todo lo que Mobilink
puede comprobar y deja un informe firmado.

**No sustituye a Teltonika Configurator** ni envía configuración ni comandos
al equipo. La columna «Dónde» de la tabla separa lo que se hace en Mobilink de
lo que se hace en el configurador.

## 2. Los 18 pasos

| # | Paso | Qué hace el instalador | Qué comprueba Mobilink, y con qué | Dónde |
|---|---|---|---|---|
| 1 | Escanear IMEI | Lee el código de barras de la etiqueta | 15 dígitos y dígito de control (`imeiTieneControlValido`); existe en `tel_dispositivos` y su estado | Mobilink |
| 2 | Vehículo | Elige el vehículo | Que existe en `tc_vehiculos`, de la empresa del equipo; que no tiene otro equipo asignado | Mobilink |
| 3 | Firmware | Lo lee en el configurador y lo anota | Que es igual o posterior al mínimo del perfil | Configurator → Mobilink |
| 4 | Operador de la SIM | Elige operador | — | Mobilink |
| 5 | APN | — | Mobilink muestra el APN del operador elegido | Mobilink muestra; se pone en Configurator |
| 6 | Dominio y puerto | — | Mobilink muestra los del entorno (variables, no fijos) | Mobilink muestra; se pone en Configurator |
| 7 | Codec 8 Extended | Lo pone | Se confirma en el paso 11: el primer paquete llega con códec `8E` (`tel_paquetes.codec`) | Configurator |
| 8 | Adquisición | Carga el `.cfg` del perfil | — | Configurator |
| 9 | Perfil | Elige básico, FMS, TPMS… | Que el perfil es compatible con el tipo de vehículo | Mobilink |
| 10 | Instrucciones con imágenes | Sigue las del perfil (conexiones, antenas, avisos de seguridad) | — | Mobilink |
| 11 | Verificar TCP | Da contacto y espera | Conexión aceptada en `tel_conexiones` con ese IMEI en los últimos minutos; paquetes `aceptado` en `tel_paquetes` | Mobilink |
| 12 | Verificar GPS | — | En `tel_estado_actual`: posición válida, satélites, antigüedad | Mobilink |
| 13 | Verificar alimentación | Mide con multímetro y lo anota | AVL 66 del último registro contra lo anotado; contacto (239) cambia | Mobilink |
| 14 | Verificar CAN | Solo perfil FMS | Llegan elementos FMS; 192 y 48 presentes o anotado que no | Mobilink |
| 15 | Verificar TPMS | Solo perfil TPMS (Fase 4) | Todas las ruedas con lectura reciente | Mobilink |
| 16 | Fotos | Equipo, conexiones, antenas, etiqueta, **cuadro con kilometraje** | Que están todas las obligatorias del perfil | Mobilink |
| 17 | Firma | Firma el responsable | — | Mobilink |
| 18 | Informe | — | PDF con todo lo anterior, resultado de cada comprobación y avisos | Mobilink |

Cada comprobación automática da tres estados: correcto, aviso (se puede seguir
justificándolo) o error (no se puede cerrar).

## 3. Qué se reutiliza

Firma (`CapturaFirma` en web, `firma_pad.dart`), fotos (`image_picker` y los
buckets de Supabase, con uno privado para instalaciones), escáner
(`mobile_scanner`, hoy solo QR: hay que añadir códigos de barras), PDF en el
servidor (pdfkit). No existe un componente de pasos reutilizable: hay que
crearlo, en web y en Flutter.

## 4. Datos nuevos (propuesta; no se crean ahora)

- `tel_instalaciones`: equipo, vehículo, instalador, perfil, firmware,
  operador, fechas de inicio y cierre, resultado.
- `tel_instalacion_pasos`: resultado y valores de cada paso.
- Fotos y firma en el almacenamiento privado, referenciadas desde la
  instalación.
- Al cerrar, se crea la asignación equipo ↔ vehículo (`tel_asignaciones`).

## 5. Dependencias

| Necesita | Fase |
|---|---|
| `tel_asignaciones` | 2 |
| Lectura del último registro por equipo (ya existe `tel_estado_actual`) | 1 |
| Catálogo AVL para mostrar valores (ya existe) | 1 |
| Verificación TPMS | 4 |
| Endpoints de lectura para el panel, con permisos por empresa | 2 |
