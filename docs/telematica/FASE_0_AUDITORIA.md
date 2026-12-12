# Mobilink Telemática · Fase 0: auditoría e integración Teltonika FMC650

> **Copia de archivo.** Este es el informe de Fase 0 tal y como se entregó, exportado
> del documento original (https://claude.ai/artifact/UK1qhYKYKi3BSN9jPxf4iB) el 6 de
> diciembre de 2026. No se reescribe: las correcciones van en
> `FASE_0_1_REVISION_TECNICA.md`, que **prevalece** sobre este texto. Las más
> importantes:
>
> | Aquí dice | Corregido en la Fase 0.1 |
> |---|---|
> | Autocar 125; «camión y tractora 7» | 120 autocares + 5 «autocar_2x4x4» y 18 vehículos sin tipo, que este recuento no mostraba |
> | «La mayor flota de autobuses reúne 725 vehículos» | 725 vehículos de una empresa, de los que 671 son autobuses y autocares |
> | Bluetooth «limitado a 4 conexiones», «no sirve» para 6 o más ruedas | El 4 son ranuras de sensor; la lista de balizas (Beacon List) admite hasta 25 por registro. Pendiente de validar, no descartado |
> | FMS no da odómetro | No descartado: AVL 192 con AVL 48 = 4 y el parámetro 71093. Pendiente de probar en vehículo |
> | AVL 67 en voltios | Llega en milivoltios, como el 66 |
> | Unos 20 MB al mes por vehículo | Medido: 26 MB (perfil básico) y 58 MB (perfil FMS) de registros, más 6 y 10 MB de paquetes brutos |
> | Posiciones resumidas durante 5 años | **No aprobado.** Retención por decidir (ver la Fase 0.1, apartado 7) |
> | Todas las tablas de telemática particionadas | Solo `tel_registros` y `tel_paquetes` |
> | Las 24 tablas de una vez | Solo las de cada fase: la Fase 1 crea 5 y el registro de migraciones |
>
> Los nombres de empresas y personas se han quitado de esta copia.

5 de diciembre de 2026

## Resumen ejecutivo

La integración es viable y encaja en lo que ya existe sin duplicar módulos, pero tres piezas del encargo no están garantizadas por el FMC650 y solo se resuelven con pruebas en vehículo: el kilometraje por FMS, el EBS del semirremolque y un TPMS que no sea Continental.

No se ha modificado ningún fichero del repositorio ni ningún dato. Este informe es lo único entregado.

### Lo que he encontrado

- **Mobilink ya tiene media integración hecha.** El Integration Hub trata la telemática como proveedores intercambiables, con Movertis y Webfleet en producción. Teltonika entra como un conector más y TyreControl no se reescribe.
- **Falta la pieza de entrada.** Nada en el sistema escucha TCP, y Render no admite un puerto TCP público. El receptor tiene que ir en otro alojamiento.
- **La flota real es de autobuses.** De 826 vehículos activos, 671 son autobuses y autocares y 87 son semirremolques. El encargo está escrito pensando en tractora y semirremolque; el piloto y las prioridades deben seguir a la flota.
- **El FMC650 no documenta un odómetro del vehículo por FMS.** Hay tres vías posibles y ninguna confirmada. Es el dato central de TyreControl y es lo primero que hay que probar.
- **El TPMS solo está resuelto con Continental.** ContiPressureCheck entra por CAN con 24 neumáticos. ARVOV u otro fabricante exige su protocolo y decodificarlo en nuestro servidor. El Bluetooth directo no sirve: 4 conexiones como máximo.
- **El EBS es la parte más incierta.** Teltonika publica una función TrailerCAN, sin odómetro, sin averías y con una forma de conexión que no cuadra con el estándar ISO 11992.
- **El equipo puede transmitir en el CAN.** Tu regla de solo lectura se cumple por configuración, no por diseño del hardware. Los perfiles de instalación deben cerrarlo.

### Lo que propongo

| Tema | Propuesta |
| --- | --- |
| Arquitectura | Receptor TCP pequeño en un proceso aparte. Toda la lógica de negocio en el servidor actual, dentro de `server/telematica/` |
| Garantía de datos | El ACK al equipo sale después de guardar en la base. Los duplicados se descartan por huella |
| Datos | 24 tablas nuevas con prefijo `tel_`, particionadas por mes, más 2 de kilometraje en TyreControl. Ninguna migración destructiva |
| Kilometraje | Un único servicio que escribe el kilometraje, con una fuente principal por vehículo. Corrige de paso que Webfleet hoy pueda hacerlo retroceder |
| Alojamiento | Fly.io para el piloto, con IPv4 dedicada. Supabase y Render se quedan como están |
| Coste de plataforma | De 5 $ al mes con 10 vehículos a unos 150–170 $ con 1.000. La SIM cuesta más que la infraestructura |
| Plazo | 23 a 36 semanas para las ocho fases. Lo marcan el hardware y el acceso a los vehículos |
| Piloto | Un equipo en mesa, luego un autobús con Movertis o Webfleet como referencia, luego cinco marcas de chasis, y al final un semirremolque |

### Decisiones que necesito que apruebes

1. **La arquitectura de la sección 3**, con el receptor fuera de Render.
2. **El proveedor del receptor** y el subdominio que se grabará en los equipos.
3. **El orden del piloto**: autobuses primero, semirremolques después.
4. **El EBS como fase opcional**, que no bloquea el resto.
5. **Las migraciones a mano**, como hasta ahora, en una carpeta propia de Telemática.
6. **El fabricante de TPMS**, o al menos si aceptáis validar primero con Continental.

La lista completa de lo que necesito está al final, en «Información que necesito que me proporciones». Con los cinco primeros puntos de esa lista puede empezar la Fase 1.

## 1. Estado actual de la aplicación

Mobilink es un monolito Node/Express más React en un único servicio web de Render, sobre PostgreSQL 17 de Supabase. No tiene nada que escuche TCP, pero ya tiene un hub de telemática por consulta con Movertis y Webfleet.

| Capa | Qué hay hoy | Dónde |
| --- | --- | --- |
| Servidor | Node 24, Express 5, TypeScript ejecutado con `tsx` sin compilar. Módulos montados a mano | `server/index.ts` (24.926 líneas) |
| Base de datos | Supabase PostgreSQL 17.6, 626 MB, 90 conexiones máximas. Extensiones: PostGIS, pg\_cron, pg\_net. Sin TimescaleDB ni pg\_partman | `server/db.ts`, `server/supabase.ts` |
| Acceso a datos | Dos vías: SQL directo con `pg` (núcleo, Hub, Cash) y cliente Supabase con clave de servicio (TyreControl) | — |
| Frontend | React 18, react-router 7, Vite 5, Tailwind 4. Sin librería de componentes, de gráficos ni de idiomas: todo en castellano | `src/modules/*` (19 módulos) |
| Apps móviles | 8 apps Flutter. `tyrecontrol_app` es la del técnico de flota: escáner, cámara, firma, Bluetooth, GPS y modo sin conexión | `tyrecontrol_app/` |
| Infraestructura | Render Frankfurt. Producción `mobilink` en plan Standard con 1 instancia; `mobilink-staging` en plan free. Sin Dockerfile, sin workers ni servicios privados | `render.yaml` (desfasado) |
| Trabajos periódicos | 45 `setInterval` dentro del proceso web, con cerrojos consultivos y colas `FOR UPDATE SKIP LOCKED`. Sin cron ni librería de colas | `server/index.ts:24877` |
| Autenticación | Supabase Auth (Bearer) cruzado con `app_usuarios`. Licencia y rol por módulo en `app_usuario_modulos`. Queda la vía heredada `x-admin-token` | `server/core/auth.ts` |
| Multiempresa | Dos niveles: `app_empresas` es el tenant SaaS y `tc_empresas` el cliente de flota. Todo `tc_*` lleva `empresa_id` y RLS con `tc_puede_ver_empresa` | `supabase/migrations/tyrecontrol_fase1.sql` |
| Migraciones | Sin herramienta. Tres vías: DDL al arrancar el servidor, SQL que se pega a mano en Supabase (371 ficheros) y el híbrido de Self Storage | `ARCHITECTURE.md` §14 |
| Pruebas y CI | Vitest. Integración por HTTP contra PostgreSQL real. GitHub Actions con `postgres:16` | `.github/workflows/tests.yml` |
| Auditoría | `app_auditoria`, inmutable por trigger y con huella | `server/core/auditoria.ts` |

### La flota real es de autobuses

Producción tiene 826 vehículos activos en 11 empresas, consultado el 6 de diciembre de 2026.

| Tipo | Vehículos activos |
| --- | --- |
| Autobús | 546 |
| Autocar | 125 |
| Semirremolque | 87 |
| Furgoneta | 28 |
| Turismo | 15 |
| Camión y tractora | 7 |

El 81 % son autobuses y autocares, así que el perfil «Autobús con FMS» es el primero que hay que validar, no el de camión. Hay 5.320 neumáticos montados.

El kilometraje de 692 vehículos viene de una importación de Excel. Solo 68 lo reciben de telemática (Movertis), 56 a mano y 10 de Webfleet.

### Hallazgos que condicionan el diseño

- `render.yaml` describe un servicio `sea-tarragona` en plan free. Producción es `mobilink` en plan Standard: el fichero no refleja lo desplegado.
- Hay migraciones del repositorio sin aplicar en producción. La columna `sensor_presion` y la tabla `tc_webfleet_config` no existen allí.
- La sincronización heredada de Webfleet escribe `km_actual` sin comprobar que no retroceda (`server/webfleetSync.ts:311`).
- 146 tablas antiguas no tienen RLS (`docs/FASE0_tablas_sin_rls.md`). Las tablas nuevas de telemática nacerán con RLS.
- No hay enlace tractora–semirremolque, ni inventario de equipos instalados en vehículos.

## 2. Funcionalidades existentes reutilizables

Casi todo lo que no es «dispositivo» ya existe en TyreControl y en el Integration Hub. Lo que falta es el receptor, el inventario de equipos, las series temporales y el TPMS en vivo.

| Necesidad | Qué existe y se reutiliza | Qué falta |
| --- | --- | --- |
| Vehículos y semirremolques | `tc_vehiculos` es la maestra: matrícula, bastidor (VIN), marca, modelo, tipo, `num_ejes`, configuración de ejes. El semirremolque es un tipo, no otra tabla | Enlace tractora–semirremolque |
| Empresas y flotas | `tc_empresas` (cliente de flota), `tc_delegaciones` (bases), `tc_operador_empresas` | Nada |
| Neumáticos y posiciones | `tc_neumaticos`, `tc_posiciones_vehiculo`, `tc_montajes_actuales`, `tc_historial_montajes`, `operaciones_neumaticos` | Sensor asociado a neumático o posición |
| Kilometraje | `tc_vehiculos.km_actual` + `origen_km`. Coherencia en `kilometrajeRevisiones/coherencia.ts` y `kilometrajeActual/frescura.ts`. Mensual en `integration_vehicle_monthly_mileage` | Histórico de lecturas con fuente y hora; fuente principal por vehículo; correcciones auditadas |
| Km del neumático | RPC `tc_neumatico_recorrido`, que lee `km_actual`. Mejora solo al alimentar bien `km_actual` | Nada |
| Contadores CAN diarios | `tc_lecturas_aparato`: odómetro, horas de motor, gasóleo, peso total y por eje, una fila por vehículo y día | Solo hay que escribirle desde Teltonika |
| Mantenimiento preventivo | `tc_planes_mantenimiento` con frecuencia por días, km y horas de motor; RPC `tc_plan_estado` | Alimentar las horas de motor |
| Órdenes de trabajo | `tc_intervenciones` (parte), `operaciones_neumaticos`, `tc_incidencias` | Crear incidencia desde una alerta telemática |
| Presión objetivo | `tc_presiones_objetivo`: por tipo, vehículo y eje, con margen | Por posición, medida, carga y frío/caliente |
| Alertas de presión | `tc_alertas_presion` (hoy avisos de Goodyear por correo): una alerta abierta por rueda, con severidad y resolución | Motor de reglas con histéresis; temperatura; sensor mudo |
| Geocercas | Geozona circular de cada base en `tc_delegaciones`; presencia en `tc_vehiculo_presencia_base` y su histórico de estancias | Geocercas libres y poligonales |
| Conector telemático | `ITelematicsConnector` y `VehicleTelemetry` en `server/integration-hub/`, con Movertis y Webfleet. Sus consumidores no conocen al proveedor | Conector `teltonika` que lea de la base propia |
| Enlace vehículo–equipo externo | `integration_mappings` y la pantalla `ConciliacionTelematica` | Nada |
| Secretos | `IH_SECRET__*` por tenant, conector y cuenta. Nunca en base de datos | Nada |
| Adaptador de hardware con simulador | Self Storage: `AccessDeviceAdapter`, simulador configurable y credenciales por nombre de variable (Teltonika RUT241) | Es el patrón a copiar |
| Auditoría | `registrarAuditoria` sobre `app_auditoria` | Nada |
| Mapas | Leaflet con OpenStreetMap. `RoadsideMap`, `FlotaMapPage`, `PorDondeRueda`, `MapaBaseModal` | Componente de mapa genérico, agrupación de marcadores, reproducción de recorrido |
| Recorridos | `server/tablets/recorrido.ts` calcula km y paradas con filtro de saltos imposibles | Guardar los puntos: hoy no se guardan |
| Esquema de ruedas | `PlanoMiniVehiculo` colorea cada rueda por estado sobre la foto del chasis. En Flutter, `vehicle_schema.dart` | Presión, temperatura y antigüedad de la lectura por rueda |
| Panel e informes | `KpiCard`, gráficos SVG propios, `descargarCSV`, `xlsx`, PDF con pdfkit en servidor | Filtros de flota y vehículo |
| Asistente paso a paso | Ninguno reutilizable | Componente de pasos en web y en Flutter |
| Fotos y firma | `CapturaFirma` (web), `firma_pad.dart`, `image_picker`, buckets de Supabase | Bucket privado para instalaciones |
| Lectura de IMEI | `mobile_scanner` en `tyrecontrol_app`, hoy solo QR | Añadir formatos de código de barras |
| Portal del cliente | Rol `cliente` dentro del panel de TyreControl, con RLS | Pantallas de telemática para ese rol |
| Módulo nuevo | Plantilla de Recepciones en web y de Tacógrafos en servidor; 7 registros donde dar de alta la clave del módulo | — |

El módulo Telemática se apoya en las tablas `tc_*` y cuelga de `tc_empresas`. No se crea otra tabla de vehículos ni otro sistema de permisos.

## 3. Arquitectura de integración recomendada

El receptor TCP es un proceso pequeño e independiente que solo recibe, valida, guarda y confirma. Toda la lógica de negocio sigue en el servidor actual, que lee de la base de datos.

&#91;embedded content: arquitectura · 5 capas, del vehículo a la pantalla\]

El FMC650 no borra un registro de su memoria hasta recibir el ACK, y el receptor no lo envía hasta que la base ha guardado el paquete.

### Componentes

| Componente | Responsabilidad | Dónde corre |
| --- | --- | --- |
| Receptor TCP | Identificación por IMEI, lista de equipos autorizados, troceado del flujo, CRC, decodificación, guardado y ACK. No conoce vehículos ni reglas | Proceso propio en Docker |
| Adaptadores | Un adaptador por fabricante, modelo y protocolo. Teltonika FMC650 es el primero; Queclink o Digital Matter serían otro adaptador en otro puerto | Dentro del receptor |
| Catálogo AVL | Traduce cada identificador a magnitud, unidad y multiplicador. Un identificador desconocido se guarda sin interpretar y no tumba el paquete | Fichero versionado y tabla |
| Procesador | Proyecciones de negocio idempotentes: última posición, kilometraje, contadores CAN, TPMS, alertas | Servidor Mobilink actual |
| API `/api/telematica` | Panel, asistente de instalación, mapas, informes, comandos | Servidor Mobilink actual |
| Conector `teltonika` del Hub | Presenta los datos propios como un proveedor más. Presencia en bases, km y conciliación funcionan sin tocarlos | Servidor Mobilink actual |
| Simulador | Equipo virtual que habla el protocolo real contra el receptor | Línea de comandos y pruebas |

### Reglas del protocolo confirmadas

Fuente: [Teltonika Data Sending Protocols](https://wiki.teltonika-gps.com/view/Teltonika_Data_Sending_Protocols) y [FMC650 System settings](https://wiki.teltonika-gps.com/view/FMC650_System_settings).

- El equipo abre la conexión y envía 2 bytes de longitud más el IMEI en ASCII. El servidor contesta `01` si lo acepta y `00` si lo rechaza.
- El paquete lleva preámbulo de 4 bytes a cero, longitud de 4 bytes, códec (`0x08` o `0x8E`), número de registros, los registros, el número repetido y un CRC en 4 bytes.
- El CRC es CRC-16/IBM con polinomio `0xA001`, calculado desde el códec hasta el segundo número de registros.
- El servidor confirma con un entero de 4 bytes: el número de registros recibidos. Si no coincide, el equipo reenvía.
- Codec 8 Extended amplía identificadores y contadores a 2 bytes y añade elementos de longitud variable.
- El FMC650 sale de fábrica en Codec 8. Codec 8 Extended se activa con el parámetro `113` a 1.
- El equipo puede enviar un byte `0xFF` o un Codec 12 vacío para mantener la conexión. El receptor debe tolerarlos.
- Sin posición válida, el registro lleva la última posición conocida con velocidad, rumbo y satélites a cero. Tras un reinicio lleva coordenadas a cero.
- Los comandos Codec 12 viajan por la misma conexión que abre el equipo, después de confirmar sus registros.

La wiki publica 4 paquetes AVL y 2 intercambios Codec 12 de ejemplo. Sus CRC se han recalculado y coinciden: serán los vectores de las pruebas unitarias.

### Decisiones de diseño

1. **El receptor es un proceso aparte.** El servidor web se redespliega varias veces al día y cortaría todas las conexiones. Separarlo también reduce lo que queda expuesto a internet.
2. **El ACK sale después del `COMMIT`.** Paquete en bruto y registros decodificados se guardan en una sola transacción. Si la base falla no hay ACK, y el equipo conserva los datos en su memoria y reenvía.
3. **Los duplicados se descartan en la base.** Cada registro lleva una huella única por dispositivo, hora y contenido. El ACK cuenta siempre los registros del paquete, también los ya guardados, para que el equipo no reenvíe sin fin.
4. **El paquete original se conserva.** Permite reinterpretar el histórico cuando se corrija o amplíe el catálogo AVL.
5. **No hay cola intermedia en el piloto.** La tabla de registros hace de cola y el procesador la recorre con un cursor. Una cola dedicada entra a partir de unos 5.000 vehículos.
6. **Un único servicio escribe el kilometraje.** Teltonika, Webfleet, Movertis y las lecturas manuales pasan por él, con una fuente principal por vehículo.
7. **El IMEI identifica, no autentica.** Se combinan lista de equipos autorizados, límites por IP, cifrado TLS si el firmware lo permite y APN privado para clientes que lo exijan.
8. **Solo lectura hacia el vehículo.** El sistema no genera ninguna trama CAN ni ningún comando hacia el EBS.
9. **Los comandos remotos pasan por una cola auditada.** El receptor los entrega solo a equipos conectados, con confirmación previa en los sensibles.
10. **El simulador nunca valida compatibilidad.** Los datos TPMS y EBS simulados llevan su marca hasta la última tabla.

## 4. Infraestructura necesaria

Render no admite un puerto TCP público, así que el receptor va en otro alojamiento. El resto se queda donde está.

La documentación de Render lo dice sin ambigüedad: un servicio web solo recibe HTTP público por un puerto, y un servicio privado acepta cualquier protocolo pero no es accesible desde internet ([web services](https://render.com/docs/web-services), [private services](https://render.com/docs/private-services)).

| Pieza | Dónde | Estado |
| --- | --- | --- |
| Receptor TCP | Alojamiento con TCP público e IPv4 fija, en Europa | Nuevo |
| Dominio del receptor | Subdominio propio con registro A directo, sin proxy | Nuevo |
| Puerto | 5027, configurable | Nuevo |
| Procesador, API y panel | Servicio `mobilink` de Render, plan Standard, Frankfurt | Existe |
| Base de datos | Supabase, PostgreSQL 17.6, región eu-west-1 (Irlanda), 90 conexiones | Existe |
| Entorno de pruebas | Segundo receptor contra `mobilink-staging` | Nuevo |
| SIM IoT | Una por equipo, multioperador con itinerancia | Nuevo |
| Configuración de equipos | Teltonika Configurator en un PC con Windows y cable Mini-USB | Nuevo |

### Dónde alojar el receptor

| Opción | TCP público | IPv4 fija | Precio orientativo | Administración |
| --- | --- | --- | --- | --- |
| Fly.io | Sí | Dedicada, 2 $ al mes | Máquina de 256 MB desde 2,19 $ al mes | Gestionada: se despliega la imagen Docker |
| VPS europeo (Hetzner, OVH) | Sí | Incluida o 0,50 € al mes | 4 a 6 € al mes | Propia: sistema, parches, cortafuegos |
| Railway | Sí, con proxy TCP | No | Desde 5 $ al mes más uso | Gestionada, pero el puerto lo asigna Railway |
| Render | No | — | — | — |

Los precios de Fly.io, Hetzner, OVH y Railway salen de extractos de buscador: sus webs no son accesibles desde este entorno. Hay que confirmarlos antes de contratar.

Recomendación para el piloto: Fly.io con una máquina pequeña e IPv4 dedicada. No hay servidor que administrar y la imagen Docker es la misma que serviría en un VPS si se cambia de proveedor.

### Por qué el dominio importa

El equipo guarda el dominio del servidor en su configuración (parámetro `2004`, hasta 55 caracteres). Con un subdominio propio se puede cambiar de alojamiento sin tocar ningún vehículo. Con una IP escrita en el equipo, cada cambio obligaría a reconfigurar la flota.

### Consumo de datos y SIM

Un registro Codec 8 Extended ocupa entre 100 y 200 bytes según los parámetros activados, más unos 180 bytes de sobrecarga TCP por cada envío.

| Configuración | Datos por vehículo y mes |
| --- | --- |
| Registro y envío cada 30 s en marcha, 12 horas al día | 13 a 17 MB |
| Registro cada 30 s, envío agrupado cada 120 s | 9 a 11 MB |
| Con cambios de rumbo frecuentes (autobús urbano) | Hasta el doble |

Son cálculos sobre el formato del protocolo, no mediciones. El piloto debe medir el consumo real con el comando `getlimits` antes de elegir tarifa.

Una SIM de pago único con 500 MB para 10 años equivale a 4 MB al mes: no alcanza para esta configuración. Encajan las tarifas planas de 1 a 3 € al mes con 200 MB o más.

### Lo que no hace falta en el piloto

Ni colas de mensajes, ni Kubernetes, ni una base de datos de series temporales aparte. TimescaleDB además está retirada en PostgreSQL 17 de Supabase ([documentación](https://supabase.com/docs/guides/database/extensions/timescaledb)); se usa particionado nativo.

## 5. Archivos que deberán modificarse

Son 22 ficheros existentes, casi todos de registro del módulo y de enlace con el kilometraje. Ninguno pierde funcionalidad.

| Fichero | Cambio | Fase |
| --- | --- | --- |
| `src/modules/modulosSaas.ts` | Añadir `telematica` a `MODULOS_SAAS` y `NOMBRE_MODULO` | 2 |
| `src/modules/administracion/config/modulosApp.ts` | Roles y pantallas del módulo | 2 |
| `src/modules/rutasModulos.ts`, `pestanasModulos.ts` | Ruta base y título de pestaña | 2 |
| `src/config/accesosModulos.tsx`, `src/pages/InicioPage.tsx` | Icono de cabecera y tarjeta de Inicio | 2 |
| `src/App.tsx` | Carga diferida y ruta `/telematica/*` | 2 |
| `server/index.ts` | `prepararEsquema`, `mountTelematica(app)` y arranque del procesador | 1 |
| `tsconfig.server.json` | Incluir `server/telematica` el mismo día que se crea | 1 |
| `vitest.setup.ts` | Crear el esquema de telemática en las pruebas | 1 |
| `.github/workflows/tests.yml` | Ejecutar las pruebas del receptor y del simulador | 1 |
| `package.json` | Scripts `telematica:receptor` y `telematica:simulador` | 1 |
| `server/integration-hub/connectors/ConnectorRegistry.ts` | Fábrica `teltonika` junto a `movertis` y `webfleet` | 2 |
| `server/integration-hub/domain/telematics.ts` | Horas de motor y capacidad TPMS en `VehicleTelemetry` | 3 y 4 |
| `server/tyrecontrol/parte/procedenciaKm.ts` | Nuevos orígenes de km: `fms`, `can`, `ebs`, `gps` | 3 |
| `server/webfleetSync.ts`, `server/tyrecontrol/kilometrajeActual/router.ts` | Escribir `km_actual` por el servicio único de kilometraje. Corrige el retroceso de Webfleet | 3 |
| `src/modules/tyrecontrol/services/telematicaVehiculo.ts` | Nombre del conector `teltonika` | 2 |
| `src/modules/tyrecontrol/pages/VehiculoDetalle.tsx` | Bloque de posición, km y TPMS en la ficha del vehículo | 2 y 4 |
| `tyrecontrol_app/lib/screens/escanear_serie_screen.dart` | Leer el IMEI en código de barras además de QR | 2 |
| `render.yaml` | Reflejar el servicio real y declarar el receptor si se aloja en Render | 1 |
| `ARCHITECTURE.md` | Nueva sección «Telemática» con las decisiones | 1 |

`server/central/schema.ts` no se edita: reconstruye solo el CHECK de módulos a partir de `MODULOS_SAAS`.

## 6. Nuevos archivos necesarios

El código nuevo vive en `server/telematica/` y `src/modules/telematica/`, con el receptor TCP como proceso aparte dentro del mismo repositorio.

| Ruta | Contenido | Fase |
| --- | --- | --- |
| `server/telematica/protocolo/teltonika/` | `crc16.ts`, `tramas.ts` (troceado del flujo TCP), `codec8.ts`, `codec8e.ts`, `codec12.ts`. Código puro, probado con los paquetes de ejemplo oficiales | 1 |
| `server/telematica/adaptadores/` | Contrato `AdaptadorDispositivo` por fabricante, modelo y protocolo; `teltonika/fmc650.ts`; registro de adaptadores | 1 |
| `server/telematica/catalogo/` | Catálogo AVL versionado (`teltonika-fmc650.json`) con la URL oficial de cada identificador | 1 |
| `server/telematica/receptor/` | `main.ts` (punto de entrada del proceso), `servidor.ts` (`node:net`), `sesion.ts`, `limites.ts`, `persistencia.ts` | 1 |
| `server/telematica/procesador/` | Proyecciones de negocio: `posicion.ts`, `kilometraje.ts`, `can.ts`, `tpms.ts`, `alertas.ts`, y su `worker.ts` | 1 a 4 |
| `server/telematica/kilometraje/` | Fuente principal por vehículo, coherencia, reinicios, saltos y correcciones auditadas | 3 |
| `server/telematica/configuracion/` | Perfiles versionados y generador de comandos SMS con parámetros oficiales | 2 |
| `server/telematica/comandos/` | Cola de comandos Codec 12 con autorización, tiempo de espera y auditoría | 7 |
| `server/telematica/simulador/` | Dispositivo simulado, recorridos, fallos de red, CRC inválido; TPMS y EBS simulados y marcados como tales | 1 y 4 |
| `server/telematica/index.ts`, `router.ts`, `permissions.ts`, `repository.ts`, `service.ts`, `errors.ts`, `schema.ts` | Módulo Express con la forma de `server/tacografos/` | 2 |
| `server/telematica/*.test.ts`, `*.integration.test.ts` | Unitarias, integración contra PostgreSQL, aislamiento entre empresas por HTTP | 1 en adelante |
| `server/integration-hub/connectors/telematics/teltonika/TeltonikaConnector.ts` | Conector que lee de la base propia y hereda presencia en bases, km y conciliación | 2 |
| `supabase/migrations/telematica/NNNN_*.sql` | Migraciones numeradas, idempotentes y no destructivas | 1 en adelante |
| `src/modules/telematica/` | `TelematicaApp.tsx`, `config/navigation.ts`, contexto, layout, `services/api.ts`, páginas de las 16 secciones | 2 en adelante |
| `src/modules/telematica/components/` | `Mapa` genérico, `Pasos` (asistente), `EsquemaTpms`, calculadoras de datos y de autonomía | 2 a 6 |
| `tyrecontrol_app/lib/screens/instalacion_*` | Flujo de instalación en la tablet: IMEI, vehículo, fotos, pruebas, firma | 2 |
| `deploy/telematica-receptor/Dockerfile` | Imagen del receptor y su configuración de despliegue | 1 |
| `scripts/telematica/simular.ts` | Lanzador del simulador desde la línea de comandos | 1 |
| `docs/telematica/` | Arquitectura, registro de decisiones, API, despliegue, matriz de compatibilidad, pendientes de validar, manuales de instalación y de configuración, checklist | 1 en adelante |

## 7. Tablas que deberán crearse o adaptarse

Se crean 24 tablas con prefijo `tel_`, que está libre, y 2 de kilometraje en TyreControl. Se adaptan 3 tablas existentes. Ninguna migración borra ni reescribe datos.

Convención: `snake_case`, clave `uuid`, `timestamptz` en UTC, `empresa_id` hacia `tc_empresas` y RLS con `tc_puede_ver_empresa`, como el resto de TyreControl.

### Tablas nuevas

| Tabla | Contenido | Fase |
| --- | --- | --- |
| `tel_dispositivos` | Fabricante, modelo, IMEI único, número de serie, firmware, proveedor, fecha de adquisición, estado, último contacto | 1 |
| `tel_sims` | ICCID único, operador, teléfono, perfil de APN, itinerancia, estado de activación | 2 |
| `tel_apn_perfiles` | APN y usuario. La contraseña no se guarda: solo el nombre de la variable de entorno que la contiene | 2 |
| `tel_asignaciones` | Dispositivo–vehículo con fechas de alta y baja. Un índice único parcial impide dos asignaciones vivas del mismo equipo | 1 |
| `tel_instalaciones` | Estado del asistente, instalador, periféricos, resultados de las pruebas, incidencias, firma | 2 |
| `tel_instalacion_fotos` | Fotografías de la instalación en un bucket privado | 2 |
| `tel_perfiles_config` y `tel_perfil_versiones` | Perfiles A a E, versionados, con sus parámetros | 2 |
| `tel_config_aplicadas` | Historial de configuraciones y comandos generados por dispositivo | 2 |
| `tel_avl_catalogo` | Identificador AVL, nombre, tipo, unidad, multiplicador, rango, modelo, firmware y URL de la fuente | 1 |
| `tel_conexiones` | Sesiones TCP: IP, apertura, cierre, bytes, paquetes, motivo de cierre. Es el registro de comunicaciones | 1 |
| `tel_paquetes` | Paquete original en bruto (`bytea`), códec, CRC, registros, ACK enviado | 1 |
| `tel_registros` | Registro AVL decodificado: hora, posición, velocidad, rumbo, satélites, prioridad, evento y elementos I/O en `jsonb`. Particionada por mes | 1 |
| `tel_estado_actual` | Última posición y últimos valores por dispositivo y vehículo. Alimenta el mapa y el conector del Hub | 1 |
| `tel_tpms_sensores` | Fabricante, modelo, identificador único, batería, fecha de instalación | 4 |
| `tel_tpms_asignaciones` | Sensor–vehículo–posición–neumático con fechas. El sensor conserva su histórico al cambiar de rueda | 4 |
| `tel_tpms_lecturas` | Presión, temperatura, batería, señal y marca de «simulado». Particionada por mes | 4 |
| `tel_ebs_lecturas` | Odómetro, peso, carga por eje, estado y fallos del EBS | 5 |
| `tel_reglas_alerta` | Reglas configurables con umbral, persistencia, histéresis y supresión de repeticiones | 4 |
| `tel_alertas` | Alertas que no son de presión: sin comunicación, alimentación, batería, geocerca, EBS | 2 |
| `tel_geocercas` y `tel_geocerca_eventos` | Geocercas poligonales con PostGIS; entradas, salidas y permanencia | 2 |
| `tel_comandos` | Comando, canal, quién lo pidió, confirmación, estado, respuesta, tiempo de espera | 7 |
| `tel_enganches` | Tractora–semirremolque con fechas y fuente de la identificación | 5 |

### Tablas de TyreControl y del Hub

| Tabla | Cambio | Fase |
| --- | --- | --- |
| `tc_vehiculos` | Columna `km_fuente_principal`. Los valores nuevos de `origen_km` no necesitan migración: no hay CHECK | 3 |
| `tc_km_lecturas` (nueva, en el dominio de TyreControl) | Histórico de lecturas de odómetro con fuente, hora y dispositivo. Sirve también a las fuentes manuales y externas | 3 |
| `tc_km_correcciones` (nueva) | Correcciones manuales con autor, motivo y valor anterior | 3 |
| `tc_lecturas_aparato` | Sin cambio de esquema. Teltonika escribe la foto diaria igual que Movertis | 3 |
| `tc_presiones_objetivo` | Columnas `posicion_id`, `medida_id`, `condicion` (frío o rodando) y `carga` | 4 |
| `tc_alertas_presion` | Nuevos tipos (alta, pérdida rápida, pérdida lenta, temperatura, gemelas, sensor mudo) y columna `origen` | 4 |
| `integration_connector_configs` | Una fila por empresa con el conector `teltonika`. Sin cambio de esquema | 2 |

### Volumen y retención

Un vehículo que registra cada 30 s en marcha genera unos 1.500 registros al día. En PostgreSQL son unos 20 MB al mes por vehículo con índices.

| Dato | Retención propuesta |
| --- | --- |
| `tel_paquetes` (bruto) | 90 días |
| `tel_registros` a resolución completa | 12 meses |
| `tel_registros` más antiguos | Un punto cada 5 minutos, 5 años |
| `tel_tpms_lecturas` | 24 meses; después, mínimo, máximo y media por hora |
| `tel_conexiones` | 12 meses |
| Kilometraje, alertas, instalaciones, comandos, auditoría | Sin caducidad |

Las particiones mensuales se crean y se borran con `pg_cron`, que ya está instalado. Borrar una partición no bloquea ni deja la tabla hinchada.

Decisión que hay que aprobar: las migraciones de telemática van numeradas en `supabase/migrations/telematica/` y se pegan a mano en producción, como las de TyreControl. En pruebas y en staging las aplica el servidor.

## 8. Dependencias

El protocolo no necesita ninguna librería nueva: el decodificador es código propio sobre `node:net`. Las dependencias reales son de hardware, de proveedores y de talleres.

### Software

| Dependencia | Para qué | Estado |
| --- | --- | --- |
| `node:net` (incluido en Node) | Servidor TCP | Disponible |
| `pg`, Express 5, `zod`, Vitest, `pdfkit`, `xlsx` | Persistencia, API, validación, pruebas, informes | Ya en el proyecto |
| Leaflet y react-leaflet | Mapas | Ya en el proyecto |
| `leaflet.markercluster` | Agrupar marcadores con cientos de vehículos | Nueva, opcional |
| PostGIS | Geocercas poligonales | Ya instalada en producción |
| `pg_cron` | Crear y borrar particiones mensuales | Ya instalada en producción |
| Docker | Imagen del receptor | Nuevo en el repositorio |
| `mobile_scanner`, `flutter_map`, Hive | Lectura de IMEI, mapa y modo sin conexión en la tablet | Ya en `tyrecontrol_app` |

Se descarta usar una librería de terceros para decodificar Teltonika. El formato es corto, está documentado y los vectores oficiales permiten probarlo byte a byte.

### Servicios y proveedores

| Dependencia | Para qué | Quién la aporta |
| --- | --- | --- |
| Alojamiento con TCP público | Receptor | A contratar |
| Subdominio y DNS | Dirección estable del receptor | Vosotros |
| Proveedor de SIM IoT | Conectividad | A elegir |
| Teltonika Configurator `1.8.27 B.FMX6 R.207` | Configuración por USB. Requiere Windows x64 y .NET Framework 4.6.2 | Descarga oficial |
| Cuenta de FOTA WEB | Firmware y configuración remota | Vuestro distribuidor de Teltonika |
| Firmware del FMC650 | La wiki lista `03.01.01.Rev.23`, de octubre de 2026 | Teltonika |

### Hardware

| Dependencia | Notas |
| --- | --- |
| FMC650, variante `MBX50` | Bandas LTE 1, 3, 7, 8, 20 y 28: las europeas. Confirmar la variante al comprar |
| Antenas GNSS y GSM externas | El equipo no las lleva integradas |
| Cable de alimentación con fusible de 3 A | Alimentación de 8 a 32 V |
| Cable FMS o lector sin contacto ECAN02 | Según la toma disponible en el vehículo |
| Cable Mini-USB | Para el Configurator |
| Tarjeta microSD, opcional | Amplía la memoria de registros sin cobertura |
| Sensores y centralita TPMS | Según el fabricante que se elija |
| Cable o pasarela de EBS | Depende de la marca del modulador |

### Terceros de los que depende la validación

- **Concesionario o taller de marca**: la toma FMS no siempre viene activa. El estándar garantiza el formato, no que el dato exista.
- **Taller con software de diagnosis del EBS**: activar el puerto de telemática del modulador exige la herramienta del fabricante.
- **Fabricante de TPMS**: documentación de su protocolo y, en su caso, aprobación.
- **Vehículos de prueba** inmovilizados unas horas para la instalación.

## 9. Compatibilidad confirmada del FMC650

El FMC650 cubre de forma documentada la comunicación, el GNSS, el FMS del vehículo tractor y el TPMS de Continental. El kilometraje por FMS, el EBS del semirremolque y cualquier TPMS que no sea Continental no están confirmados y dependen de pruebas.

Cada fila lleva una de las cinco clasificaciones que pediste. «Confirmada» significa que lo dice la documentación oficial de Teltonika, no que lo hayamos probado.

### Confirmada por documentación oficial

| Función | Qué dice la documentación | Condición |
| --- | --- | --- |
| Envío por TCP con Codec 8 y Codec 8 Extended | Protocolo publicado con vectores de prueba | Hay que activar Codec 8E (parámetro 113 = 1); de fábrica viene Codec 8 |
| Comandos remotos por GPRS (Codec 12) | Publicado, con ejemplo `getinfo` | El equipo debe tener la sesión TCP abierta |
| Posición GNSS, velocidad, rumbo, altitud, satélites | Parte fija de cada registro AVL | Ninguna |
| Ignición, movimiento, señal GSM, modo de sueño | IDs 239, 240, 21 y 200 | Ninguna |
| Tensión de alimentación y batería interna | IDs 66 (mV), 67 (V) y 68 (mA) | No hay nivel de batería en porcentaje |
| Odómetro total y parcial del equipo | IDs 216 y 199, en metros | El origen se elige con el parámetro 117 |
| Lectura FMS directa por CAN | Combustible total (86), nivel (87), RPM (88), peso por eje 1–15 (89–103), horas de motor (104), distancia a servicio (113), temperatura de refrigerante (127), peso bruto (139) | Solo con ignición conectada y si el vehículo publica el dato |
| TPMS ContiPressureCheck por CAN | 24 neumáticos: presión (10189–10215), temperatura y avisos (10360–10407) | Codec 8E, CAN en modo Normal a 250 kbps y centralita CCU de Continental |
| TrailerCAN (EBS de remolque) | IDs 13651–14132: hasta 3 remolques, carga por eje, presión y temperatura por rueda, VIN, ABS, avisos | Firmware 03.01.01.Rev.03 o posterior. Ver «pendiente» más abajo |
| Puertos serie con reenvío en bruto | 2 RS232 y 1 RS485 en modo TCP Binary o ASCII, enviados por Codec 12/13 | La decodificación la hace nuestro servidor |
| Tacógrafo | K-Line y descarga remota de ficheros DDD | Fuera del alcance de esta integración |
| Modos de sueño | GPS Sleep, Deep Sleep y Online Deep Sleep (parámetro 102) | No existe Ultra Deep Sleep en este modelo |
| Dos servidores | Segundo destino en modo duplicado (parámetros 2007–2009) | El cifrado solo aplica al primero |
| Configuración por SMS | `setparam` y `getparam` con usuario y contraseña | Máximo 160 caracteres por mensaje |
| FOTA WEB | Firmware, configuración y registros en remoto | Cuenta de FOTA WEB con el equipo dado de alta |
| Alimentación 8–32 V | Datasheet v2.5 | Apta para 12 V y 24 V |

### Pendiente de validación

| Función | Por qué no está confirmada | Cómo se valida |
| --- | --- | --- |
| Odómetro del vehículo por FMS | La wiki dice que la interfaz FMS no expone un elemento de odómetro. Hay tres vías posibles: parámetro 117 = FMS, odómetro de tacógrafo (ID 192) o Manual CAN sobre el PGN 65217 | Prueba en un autobús real comparando con el cuadro |
| Escala de la presión de ContiPressureCheck | La wiki indica «kPa» sin multiplicador | Lectura real contra manómetro |
| Bytes y unidades de TrailerCAN | No documentados | Consulta al soporte de Teltonika y prueba en semirremolque |
| TLS hacia nuestro servidor | El parámetro 2020 existe, pero la versión de TLS y la gestión de certificados no están documentadas para el FMC650 | Prueba en mesa con un equipo |
| CAN en modo Silent | Es el valor de fábrica, pero su comportamiento eléctrico no está descrito | Consulta al soporte y medida con analizador CAN |
| API de FOTA WEB en cuenta básica | La tabla de niveles la marca como no disponible; el Swagger es público | Confirmación del distribuidor |
| TPMS por Bluetooth | Solo hay un perfil genérico sin marca | Prueba con el sensor concreto |

### Requiere hardware adicional

| Función | Hardware |
| --- | --- |
| FMS del vehículo | Cable FMS o toma FMS del carrocero, a veces con activación en concesionario |
| TPMS Continental | Sensores y centralita CCU de ContiPressureCheck |
| TPMS de otro fabricante (ARVOV u otro) | Receptor del fabricante con salida RS232, RS485 o CAN, y su documentación de protocolo |
| EBS del semirremolque | Adaptador ECAN02 o cable del fabricante del EBS, más activación del puerto de telemática con su software de diagnosis |
| Semirremolque desenganchado | Batería auxiliar o panel solar: la batería interna da horas, no días |

### Requiere pruebas físicas

| Función | Qué hay que medir |
| --- | --- |
| Datos FMS por marca y modelo | Qué publica cada chasis. Volvo, MAN, Scania, Mercedes-Benz e Iveco suman 411 de los 482 autobuses y autocares con marca registrada (85 %) |
| EBS por fabricante | WABCO, Knorr-Bremse y Haldex por separado |
| Consumo de datos por vehículo | Estimamos 9–17 MB al mes; hay que medirlo |
| Autonomía en semirremolque parado | Días reales con cada perfil de sueño |
| Cobertura y reconexión | Túneles, cocheras y roaming |

### No compatible o no documentado

| Función | Situación |
| --- | --- |
| Más de 4 sensores Bluetooth a la vez | Límite del equipo. Descarta el TPMS BLE directo en vehículo pesado |
| ContiPressureCheck por RS232 | Solo existe por CAN |
| Nivel de batería del sensor Continental | No se publica |
| Odómetro y averías (DTC) del remolque por TrailerCAN | No están en la lista de elementos |
| Sondeo Modbus por RS485 | El equipo reenvía, no interroga |
| Puertos serie durante el sueño | RS232 y RS485 se apagan |
| FMS y tacógrafo con ignición desconectada | Sin datos |
| Evento de desconexión de alimentación | No existe como tal; se deduce de la tensión externa (ID 66) |
| Ultra Deep Sleep | No existe en el FMC650 |

## 10. Limitaciones del dispositivo

La limitación que más afecta al producto es que el FMC650 no garantiza el kilometraje real del vehículo por FMS. Las demás condicionan la instalación, no la viabilidad.

| Limitación | Consecuencia para nosotros |
| --- | --- |
| Sin elemento FMS de odómetro documentado | El kilometraje, que es el dato central de TyreControl, depende de una prueba física. Mientras tanto se usa el odómetro GNSS, que acumula error |
| FMS sin datos con la ignición desconectada | No hay lecturas de motor en cochera. El último valor conocido se guarda con su fecha |
| Solo 2 buses CAN | FMS, ContiPressureCheck y TrailerCAN compiten por ellos. Un vehículo no puede llevar los tres a la vez |
| Bluetooth limitado a 4 conexiones | El TPMS BLE directo no sirve para 6 o más ruedas |
| El equipo puede transmitir en el CAN | Tiene peticiones manuales, peticiones de diagnóstico y descarga de tacógrafo. El perfil de instalación debe dejarlas todas desactivadas y nuestro panel no debe ofrecerlas |
| Resistencia de terminación de 120 Ω activa de fábrica | Hay que revisarla en cada instalación para no alterar el bus del vehículo |
| Batería interna de 550 mAh | Entre 7 y 8 horas operando. No sirve como alimentación autónoma de un semirremolque |
| Deep Sleep desconecta el módem | El equipo no recibe SMS ni comandos hasta que despierta. Online Deep Sleep los recibe a costa de más consumo |
| Puertos serie apagados en sueño | Un TPMS por RS232 o RS485 no informa con el vehículo dormido |
| Protección IP41 | Va dentro de cabina o en caja estanca. En semirremolque necesita envolvente |
| Configuración local solo por Mini-USB y Windows | El instalador necesita portátil con Teltonika Configurator. Nuestro asistente no sustituye ese paso inicial salvo que se configure por SMS o por FOTA WEB |
| Codec 8 de fábrica | Sin activar Codec 8E no llegan los elementos con identificador superior a 255: ni Continental ni TrailerCAN |
| Cifrado solo en el primer servidor | El segundo destino viaja sin TLS |
| Memoria de 10 MB para registros | Suficiente para días sin cobertura; con microSD, más |
| Variante por región | En Europa hace falta la MBX50. Hay que pedirla así al distribuidor |
| Documentación compartida con la familia FMC640 | La lista de parámetros no es específica del FMC650 y contiene erratas. Cada parámetro que usemos se comprueba en un equipo real antes de darlo por bueno |

## 11. Información técnica pendiente

Quedan once puntos sin respuesta en la documentación oficial. Tres bloquean decisiones de diseño: el odómetro por FMS, el TPMS que se va a montar y el EBS de los semirremolques.

La tabla está ordenada por impacto. «Bloquea» indica la fase que no puede cerrarse sin el dato.

| # | Pregunta abierta | Qué sabemos | Quién la resuelve | Bloquea |
| --- | --- | --- | --- | --- |
| 1 | ¿Cómo se obtiene el odómetro real del vehículo por FMS? | La wiki dice que FMS no expone odómetro. Existen el parámetro 117 (origen del odómetro = FMS), el ID 192 de tacógrafo y Manual CAN | Prueba en autobús y consulta al soporte de Teltonika | Fase 3 (CAN y FMS) |
| 2 | ¿Qué protocolo usa el receptor TPMS elegido? | ARVOV ofrece receptores CAN/J1939 y RS232/RS485, sin protocolo publicado ni integración documentada con Teltonika | El fabricante del TPMS, con su documento de protocolo | Fase 4 (TPMS) |
| 3 | ¿Qué EBS llevan los 87 semirremolques y tienen el puerto de telemática activo? | En producción los 87 figuran sin marca. WABCO, Knorr-Bremse y Haldex exigen activarlo con su software | Vosotros (inventario) y el taller de cada marca | Fase 5 (EBS) |
| 4 | ¿Cómo se conecta TrailerCAN a un EBS ISO 11992? | La wiki habla de ECAN02 o pines 6 y 7 del ISO 7638. ISO 11992 es un enlace punto a punto a 24 V entre tractora y remolque, y un tercer nodo no está previsto | Soporte de Teltonika, por escrito | Fase 5 (EBS) |
| 5 | ¿Unidades y escalas de TrailerCAN y ContiPressureCheck? | La wiki da los identificadores, no los multiplicadores | Soporte de Teltonika y medida real | Fases 4 y 5 |
| 6 | ¿Qué versión de TLS admite el FMC650 y cómo se cargan los certificados? | Parámetro 2020, firmware 03.01.00.Rev.09 o posterior, certificados por tarea de FOTA WEB | Prueba en mesa | Fase 1 (comunicación) |
| 7 | ¿El modo CAN Silent impide físicamente transmitir? | Es el valor de fábrica; su comportamiento no está descrito | Soporte de Teltonika y analizador CAN | Primera instalación en vehículo |
| 8 | ¿La API de FOTA WEB está incluida en nuestra cuenta? | La tabla de niveles la excluye del nivel básico | El distribuidor | Fase 7 (gestión remota) |
| 9 | ¿Qué datos FMS publica cada modelo de la flota? | El estándar FMS fija el formato, no qué datos están presentes | Prueba por marca y modelo | Fase 3 (CAN y FMS) |
| 10 | ¿Cuánto consume de datos un equipo con nuestro perfil? | Estimación propia de 9–17 MB al mes | Medida en el piloto | Contrato de SIM |
| 11 | ¿Cuánto consume en reposo con cada modo de sueño? | El datasheet y la wiki dan cifras distintas (menos de 22 mA frente a 4 mA en Deep Sleep) | Medida con amperímetro en mesa | Fase 6 (alimentación autónoma) |

### Desajustes encontrados en nuestro propio sistema

Son hechos comprobados en la base de producción el 6 de diciembre de 2026. No bloquean el proyecto, pero conviene resolverlos antes de la Fase 1.

- **Hay migraciones del repositorio sin aplicar en producción.** La columna `sensor_presion` y la tabla `tc_webfleet_config` existen en el código y no en la base.
- **`render.yaml` no describe el servicio real.** Declara `sea-tarragona` en plan gratuito; producción es el servicio `mobilink` en plan Standard.
- **Ningún vehículo tiene fecha de matriculación.** Los 671 autobuses y autocares la tienen vacía, así que no puedo estimar cuántos son anteriores a la generalización del FMS.
- **189 autobuses y los 87 semirremolques no tienen marca.** Sin ella no se puede preasignar un perfil de instalación.
- **La sincronización de Webfleet escribe el kilometraje sin comprobar retrocesos** (`server/webfleetSync.ts`, línea 311). El servicio único de kilometraje de la sección 3 lo corrige.

## 12. Estimación de costes

La SIM cuesta entre 5 y 10 veces más que la infraestructura: unos 1 a 3 € por vehículo y mes frente a 0,10 a 0,50 $. El coste de plataforma no es el factor que decide.

### Por vehículo, una sola vez

| Concepto | Precio orientativo sin IVA | Fuente |
| --- | --- | --- |
| Teltonika FMC650 | 99 a 112 € | Distribuidores europeos, extracto de buscador |
| Cable FMS de Teltonika | 18 € | Extracto de buscador; figura como fin de vida en la web de Teltonika |
| Antenas GNSS y GSM, fusible, cableado | Sin precio público | Pedir al distribuidor |
| Lector CAN sin contacto ECAN02 | Sin precio público | Pedir al distribuidor |
| Tarjeta SIM | 1 a 3 € | Extracto de buscador |
| Kit ContiPressureCheck | Sin precio público, bajo presupuesto | Continental |
| Mano de obra de instalación | Propia | — |

### Infraestructura mensual según tamaño de flota

Supuestos: un registro cada 30 s durante 12 horas de marcha al día, 45.000 registros por vehículo y mes, 12 meses a resolución completa y 300 MB de disco por vehículo en régimen.

| Vehículos | Conexiones TCP | Registros por segundo en pico | Registros al mes | Disco en régimen | Infraestructura al mes | Por vehículo y mes |
| --- | --- | --- | --- | --- | --- | --- |
| 10 | 10 | 0,3 | 0,45 millones | 3 GB | 5 $ | 0,50 $ |
| 100 | 100 | 3 | 4,5 millones | 30 GB | 10 a 15 $ | 0,12 $ |
| 1.000 | 1.000 | 33 | 45 millones | 300 GB | 150 a 170 $ | 0,16 $ |
| 10.000 | 10.000 | 333 | 450 millones | 3 TB | 1.000 a 1.500 $ | 0,10 a 0,15 $ |
| 50.000 | 50.000 | 1.667 | 2.250 millones | 15 TB | 4.000 a 8.000 $ | 0,08 a 0,16 $ |

Son órdenes de magnitud, no presupuestos. Las cifras de 10.000 y 50.000 suponen una base de series temporales dedicada y son las menos firmes.

### Qué cambia en cada escalón

| Vehículos | Receptor | Base de datos | Procesamiento |
| --- | --- | --- | --- |
| 10 a 100 | 1 máquina pequeña | Supabase actual, sin cambio de plan | Dentro del servidor web |
| 1.000 | 2 máquinas de 1 GB | Supabase con cómputo Large (110 $ al mes) y disco a 0,125 $ por GB | Dentro del servidor web, con inserciones por lotes |
| 10.000 | 4 máquinas de 2 CPU tras un balanceador TCP | Series temporales fuera de Supabase, en un PostgreSQL dedicado o un almacén columnar | Proceso propio con cola |
| 50.000 | Receptores repartidos por región | Clúster con compresión; el histórico antiguo en almacenamiento de objetos | Varios procesos por partición |

Un único proceso Node mantiene sin esfuerzo miles de conexiones TCP inactivas. El límite real es la escritura en la base, por eso los escalones los marca el almacenamiento.

Precios de Supabase y Render leídos hoy en [supabase.com/pricing](https://supabase.com/pricing) y [render.com/pricing](https://render.com/pricing). El plan Pro de Supabase incluye 8 GB de disco; el resto se paga por GB.

### Costes que faltan por conocer

- Tarifa real de la SIM con itinerancia y, si se quiere, APN privado. Un nombre de APN propio puede costar miles de euros de alta en algunos proveedores.
- Precio de los kits TPMS y de los cables o pasarelas de EBS.
- Coste de activar la toma FMS en el concesionario de cada marca.
- Condiciones de FOTA WEB para el volumen previsto.

## 13. Estimación de desarrollo por fases

Las ocho fases suman entre 23 y 36 semanas de desarrollo. El calendario real lo marcan el hardware y el acceso a los vehículos, no el código.

| Fase | Alcance | Semanas | Puerta de salida | Qué la bloquea |
| --- | --- | --- | --- | --- |
| 1. Comunicación básica | Decodificador Codec 8 y 8 Extended, receptor TCP, persistencia, ACK, simulador, despliegue del receptor | 2 a 3 | Pruebas 3 a 7, 11 y 12 con un FMC650 en mesa | Dominio, alojamiento con TCP público, un FMC650 y una SIM |
| 2. Integración con la aplicación | Módulo Telemática, dispositivos, SIM, asignaciones, mapa, recorridos, geocercas, asistente de instalación, perfiles, generador de comandos, conector del Hub | 4 a 6 | Las 12 pruebas de aceptación en un vehículo | Fase 1 |
| 3. CAN Bus y FMS | Elementos FMS, kilometraje con fuente principal, horas de motor, foto diaria, mantenimiento, matriz de compatibilidad | 3 a 4 | Odómetro FMS igual al del cuadro en 3 marcas de autobús | Vehículos con toma FMS activa |
| 4. TPMS | Sensores, asignaciones, lecturas, esquema de ruedas, reglas de alerta, enlace con incidencias | 4 a 6 | Presión y temperatura reales de un vehículo completo durante 2 semanas | Elegir fabricante de sensores y validar su interfaz |
| 5. EBS | Odómetro, peso y carga por eje del semirremolque; enganches | 3 a 5 | Lectura estable en un modulador de cada marca disponible | Interfaz física y documentación del fabricante del EBS |
| 6. Alimentación autónoma | Detección de desenganche, bajo consumo, batería auxiliar, calculadora de autonomía | 2 a 3 | Autonomía medida en campo frente a la calculada | Fase 5 y mediciones de consumo |
| 7. Gestión remota | Comandos Codec 12 con autorización, FOTA WEB, firmware | 2 a 4 | Comando ejecutado y auditado; consulta de firmware | Acceso a FOTA WEB y a su API |
| 8. Escalabilidad | Carga, monitorización, particionado, endurecimiento, despliegue comercial | 3 a 5 | 1.000 dispositivos simulados sin pérdida; plan para 10.000 | Fases 1 a 4 |

Las fases 3, 4 y 7 pueden avanzar en paralelo una vez cerrada la 2. La 5 y la 6 son las de mayor incertidumbre, porque dependen de hardware de terceros.

Cada fase termina con sus pruebas automatizadas, su documentación y una validación física. Ninguna se da por cerrada solo con el simulador.

## 14. Riesgos técnicos

Los tres riesgos altos son de hardware y de vehículo, no de software: el kilometraje por FMS, el EBS de los semirremolques y el TPMS de un fabricante sin protocolo publicado. Los tres se despejan en el piloto antes de comprometer desarrollo.

| Riesgo | Probabilidad | Impacto | Mitigación |
| --- | --- | --- | --- |
| El FMS no entrega el odómetro del vehículo | Media | Alto: el kilometraje es la base de los cálculos de neumáticos | Probar las tres vías en el piloto. Plan alternativo: odómetro GNSS calibrado con lecturas manuales, marcado como estimado |
| La toma FMS no existe o está desactivada en parte de la flota | Media | Alto: 671 de los 826 vehículos son autobuses y autocares | Inventario previo por marca y modelo. Perfil sin FMS (solo GNSS) como instalación válida |
| El EBS del semirremolque no se puede leer | Alta | Medio: afecta a 87 vehículos | Tratar el EBS como fase opcional. El semirremolque funciona con GNSS y TPMS sin él |
| El fabricante del TPMS no entrega el protocolo | Media | Alto para la Fase 4 | Exigir el documento antes de comprar. Continental es la alternativa ya soportada por el equipo |
| Una instalación transmite en el CAN por error | Baja | Muy alto: seguridad del vehículo | Perfiles cerrados sin peticiones CAN, revisión de la terminación, lista de comprobación del instalador y ninguna función de escritura CAN en el panel |
| TLS no funciona como esperamos en el FMC650 | Media | Medio | Probar en mesa en la Fase 1. Alternativa: APN privado del operador, que aísla el tráfico sin TLS |
| Pérdida de registros entre el equipo y la base | Baja | Alto | ACK solo después de confirmar la escritura. El equipo reenvía lo no confirmado. Deduplicación por huella |
| Render no admite TCP público | Cierta | Medio: obliga a un segundo proveedor | Receptor en contenedor aparte. Ya previsto en la arquitectura |
| La base crece más de lo previsto | Media | Medio: coste y rendimiento | Particiones mensuales, retención por tipo de dato y agregados. Revisión al llegar a 500 vehículos |
| Agotar las 90 conexiones de la base | Media a partir de cientos de equipos | Alto | El receptor escribe por lotes con un grupo pequeño de conexiones, nunca una por equipo |
| Un tercero suplanta un IMEI | Baja | Medio | Lista de IMEI autorizados, TLS, límites por IP y detección de saltos de posición imposibles |
| El plan de datos de la SIM se queda corto | Media | Bajo | Medir en el piloto antes de contratar. Evitar tarifas de 500 MB para 10 años |
| Las migraciones se aplican a mano y hay desfase con el repositorio | Alta (ya ocurre) | Medio | Migraciones numeradas en carpeta propia y comprobación de esquema al arrancar el receptor |
| `server/index.ts` tiene 24.926 líneas | Cierta | Medio: conflictos entre sesiones | Todo el código nuevo va en `server/telematica/`. En `index.ts` solo se añade el montaje de rutas |
| Dependencia de un único fabricante | Baja | Medio | El conector del Hub aísla a Teltonika. Movertis y Webfleet siguen funcionando igual |
| Documentación oficial con erratas | Cierta | Bajo | Nada se da por confirmado hasta verlo en un equipo real. Los vectores de prueba con CRC erróneo (Codec 14) no se usan |

## 15. Pruebas de aceptación

La integración se da por válida cuando las 12 pruebas pasan con un FMC650 físico. El simulador las cubre antes, pero no sustituye al equipo.

| N.º | Prueba | Cómo se comprueba | Simulador | FMC650 físico |
| --- | --- | --- | --- | --- |
| 1 | Alta del dispositivo por IMEI | Alta en el panel; un IMEI duplicado o mal formado se rechaza | Sí | Sí |
| 2 | Configuración del servidor | El asistente muestra dominio, puerto y códec reales; el equipo los acepta | No | Sí |
| 3 | Conexión TCP | Sesión abierta en `tel_conexiones`; un IMEI no autorizado recibe `00` y se cierra | Sí | Sí |
| 4 | Recepción de paquete AVL | Paquete en `tel_paquetes` con CRC correcto | Sí | Sí |
| 5 | Decodificación correcta | Los paquetes de ejemplo oficiales dan los valores publicados; en campo, la posición coincide con la real | Sí | Sí |
| 6 | Almacenamiento persistente | Se reinicia el receptor a mitad de un envío: no se pierde ningún registro | Sí | Sí |
| 7 | Confirmación ACK | El ACK sale solo tras el `COMMIT`; el equipo vacía su memoria | Sí | Sí |
| 8 | Visualización GPS | El vehículo aparece en el mapa con su hora de última posición | Sí | Sí |
| 9 | Asociación con un vehículo | El registro lleva el vehículo de la asignación vigente en su fecha | Sí | Sí |
| 10 | Actualización del kilometraje | `km_actual` sube con la fuente correcta y nunca retrocede | Sí | Sí |
| 11 | Recuperación tras pérdida de cobertura | Se quita la antena o se apaga el receptor 30 minutos; al volver llegan los registros acumulados, en orden | Sí | Sí |
| 12 | Ausencia de duplicidades | El mismo paquete enviado dos veces deja una sola copia de cada registro | Sí | Sí |

Pruebas adicionales que acompañan a las 12:

- **Aislamiento entre empresas**: por HTTP contra PostgreSQL real, como `server/dispatch/aislamiento.integration.test.ts`. Un usuario de la empresa A recibe 404 al pedir un dispositivo de la B.
- **Robustez del receptor**: paquete troceado en varias lecturas, varios paquetes en una lectura, CRC inválido, longitud falsa, conexión que no envía nada, identificador AVL desconocido.
- **Seguridad**: límite de conexiones por IP, tamaño máximo de paquete, IMEI no autorizado, credenciales ausentes de los registros.
- **Carga**: 1.000 dispositivos simulados durante una hora sin pérdida ni retraso creciente.
- **Recuperación**: caída de la base de datos durante la recepción; el equipo no recibe ACK y reenvía.

Cada prueba de seguridad se comprueba primero sin el arreglo, para confirmar que falla, como pide `ARCHITECTURE.md` §14.

## 16. Propuesta de primera instalación piloto

Propongo empezar por autobuses y no por semirremolques: son 671 de los 826 vehículos activos, tienen alimentación permanente y 56 ya llevan telemática de Movertis o Webfleet, que sirve de referencia para comparar.

El piloto tiene cuatro etapas. Cada una tiene una condición de salida y no se pasa a la siguiente sin cumplirla.

| Etapa | Qué se instala | Duración | Qué se comprueba | Condición de salida |
| --- | --- | --- | --- | --- |
| A. Mesa | 1 FMC650 con fuente de 24 V, antenas y SIM, contra el receptor en preproducción | 1 a 2 semanas | Conexión, Codec 8 Extended, ACK tras guardar, reenvío al cortar la red, comando `getinfo`, configuración por SMS, TLS, consumo en reposo | Ningún registro perdido ni duplicado en 72 horas, con 10 cortes de red provocados |
| B. Un autobús de referencia | El mismo equipo en un autobús que ya tenga Movertis o Webfleet, con FMS en solo lectura | 2 semanas | Posición y kilometraje frente al sistema actual y frente al cuadro. Las tres vías de odómetro | Diferencia de kilometraje inferior al 1 % en 2 semanas. Decisión sobre la vía de odómetro |
| C. Cinco marcas | 4 equipos más: un autobús de Volvo, MAN, Scania, Mercedes-Benz e Iveco | 4 semanas | Qué datos FMS publica cada chasis. Consumo de datos real. Comportamiento en cochera | Matriz de compatibilidad rellena con datos medidos. Consumo de SIM conocido |
| D. Un semirremolque | 1 equipo en semirremolque, con el TPMS elegido y, si hay interfaz, EBS | 4 a 6 semanas | Autonomía desenganchado, lecturas de presión, lectura de EBS | Autonomía medida. Presiones contrastadas con manómetro en todas las ruedas |

Las etapas A y B coinciden con las fases 1 y 2 del desarrollo. La C alimenta la fase 3 y la D las fases 4 a 6.

### Material para las etapas A a C

| Material | Unidades | Nota |
| --- | --- | --- |
| Teltonika FMC650, variante europea MBX50 | 5, más 1 de repuesto | Unos 600 a 670 € en total, sin IVA |
| Antenas GNSS y GSM, cableado de alimentación con fusible | 6 juegos | Pedir al distribuidor junto con los equipos |
| Cable o toma FMS | 5 | Según lo que tenga cada chasis |
| Tarjetas SIM M2M con datos en España | 6 | De prepago o mensuales, hasta medir el consumo |
| Portátil Windows con Teltonika Configurator y cable Mini-USB | 1 | Para la configuración inicial |
| Amperímetro o fuente con medida de corriente | 1 | Para la etapa A |
| Analizador CAN en modo escucha | 1, recomendable | Para comprobar que el equipo no transmite |

El material de la etapa D depende del TPMS y del EBS, que están por decidir.

### Reglas del piloto

- **Solo lectura en el CAN.** Sin peticiones manuales, sin peticiones de diagnóstico y con la terminación revisada. El equipo no se conecta a ningún sistema de frenado más allá de la lectura que permita el fabricante.
- **Preproducción primero.** El receptor se despliega contra `mobilink-staging`. Producción entra cuando la etapa A esté superada y lo autoricéis.
- **Los sistemas actuales siguen funcionando.** Movertis y Webfleet no se tocan. En los autobuses de prueba el kilometraje de TyreControl sigue viniendo de la fuente actual hasta que cerremos la etapa B.
- **Lo simulado no cuenta.** El simulador sirve para las pruebas automáticas, no para dar por válida ninguna compatibilidad.
- **Una empresa para empezar.** La mayor flota de autobuses reúne 725 vehículos en una sola empresa; el piloto cabe entero en ella.

## Información que necesito que me proporciones

Para empezar la Fase 1 bastan los cinco primeros puntos. El resto puede llegar mientras se desarrolla, pero cada uno bloquea la fase que se indica.

### Imprescindible para la Fase 1

| # | Qué necesito | Para qué |
| --- | --- | --- |
| 1 | Aprobación de la arquitectura de la sección 3 y de sus diez decisiones | No se escribe código hasta tenerla |
| 2 | Proveedor para el receptor TCP. Recomiendo Fly.io para el piloto; la alternativa es un VPS europeo | Render no admite TCP público |
| 3 | Un subdominio para los equipos, por ejemplo `tel.vuestrodominio`, y quién gestiona el DNS | Es lo que se graba en cada FMC650. Cambiarlo después obliga a reconfigurar toda la flota |
| 4 | Un FMC650 MBX50 y una SIM M2M con su APN, usuario y contraseña | Pruebas en mesa |
| 5 | Confirmación de que las migraciones de Telemática se aplican como hasta ahora: numeradas en el repositorio y pegadas a mano en producción | Regla de la casa; lo propongo igual |

### Sobre el hardware y el proveedor

| # | Qué necesito | Bloquea |
| --- | --- | --- |
| 6 | Distribuidor de Teltonika con el que trabajáis y contacto de soporte técnico | Las preguntas 1, 4, 5 y 7 de la sección 11 |
| 7 | Cuenta de FOTA WEB: si existe, su nivel y si incluye acceso a la API | Fase 7 |
| 8 | Operador de las SIM, tarifa prevista y si interesa un APN privado | Coste por vehículo y seguridad |
| 9 | Fabricante de TPMS que queréis montar. Si es ARVOV, el modelo de receptor y su documento de protocolo | Fase 4 |
| 10 | Si hay vehículos con ContiPressureCheck ya instalado | Permitiría validar el TPMS sin esperar al punto 9 |

### Sobre la flota

| # | Qué necesito | Bloquea |
| --- | --- | --- |
| 11 | Marca, modelo y año de los autobuses candidatos al piloto, y si tienen toma FMS activa | Etapas B y C del piloto |
| 12 | Qué vehículos llevan hoy Movertis o Webfleet y pueden usarse como referencia | Etapa B |
| 13 | Marca y modelo del EBS de los semirremolques: WABCO, Knorr-Bremse o Haldex | Fase 5 |
| 14 | Cómo se alimentan hoy los semirremolques desenganchados y cuántos días pasan parados | Fase 6 |
| 15 | Quién instala: personal propio o instaladores externos | Diseño del asistente de instalación y de su documentación |

### Sobre el producto

| # | Qué necesito | Bloquea |
| --- | --- | --- |
| 16 | Si la telemática se venderá como módulo aparte y a qué empresas se activa primero | Permisos y alta en `MODULOS_SAAS` |
| 17 | Si el cliente final verá mapa y recorridos, o solo kilometraje y alertas | Alcance de la Fase 2 y obligaciones de protección de datos |
| 18 | Cuánto tiempo hay que conservar las posiciones. Propongo 12 meses a resolución completa | Retención y coste de almacenamiento |
| 19 | Si los conductores están identificados en los vehículos | La geolocalización de personas identificables exige base legal, información al trabajador y evaluación de impacto |
| 20 | Proveedor de mapas preferido. Ya tenéis clave de Google Maps en el servidor | Coste de mapas en la Fase 2 |

## Fuentes consultadas

Todo lo marcado como «confirmado» sale de la wiki oficial de Teltonika, leída directamente en diciembre de 2026. Los precios de hardware y de SIM proceden de extractos de buscador y son orientativos.

### Documentación oficial de Teltonika

| Tema | Página |
| --- | --- |
| Protocolo y codecs | [Teltonika Data Sending Protocols](https://wiki.teltonika-gps.com/view/Teltonika_Data_Sending_Protocols) · [Codec](https://wiki.teltonika-gps.com/view/Codec) |
| Descripción y primer arranque | [General description](https://wiki.teltonika-gps.com/view/FMC650_General_description) · [First Start](https://wiki.teltonika-gps.com/view/FMC650_First_Start) |
| Parámetros | [Parameter list](https://wiki.teltonika-gps.com/view/FMC650_Parameter_list) |
| Identificadores AVL | [Data Sending Parameters ID](https://wiki.teltonika-gps.com/view/FMC650_Teltonika_Data_Sending_Parameters_ID) |
| SMS y comandos | [SMS/GPRS command list](https://wiki.teltonika-gps.com/view/FMC650_SMS/GPRS_command_list) · [SMS/Call settings](https://wiki.teltonika-gps.com/view/FMC650_SMS/Call_settings) |
| CAN y FMS | [CAN adapters](https://wiki.teltonika-gps.com/view/FMC650_CAN_adapters) · [Manual CAN IO](https://wiki.teltonika-gps.com/view/FMC650_Manual_CAN_IO) · [Manual CAN Requests](https://wiki.teltonika-gps.com/view/FMC650Manual_CAN_Requests) · [Manual CAN Commands](https://wiki.teltonika-gps.com/view/FMC650Manual_CAN_Commands) · [DM1 and DM2](https://wiki.teltonika-gps.com/view/FMC650_DM1_and_DM2) |
| TPMS Continental | [ContiPressureCheck](https://wiki.teltonika-gps.com/view/FMC650_ContiPressureCheck) |
| EBS de remolque | [TrailerCAN](https://wiki.teltonika-gps.com/view/FMC650_TrailerCAN) |
| Puertos serie | [RS-232 and RS-485](https://wiki.teltonika-gps.com/view/FMC650_RS-232_and_RS-485) |
| Bluetooth | [Bluetooth 4.0 settings](https://wiki.teltonika-gps.com/view/FMC650_Bluetooth_4.0_settings) |
| Sueño y consumo | [Sleep modes](https://wiki.teltonika-gps.com/view/FMC650_Sleep_modes) |
| Seguridad y TLS | [Security info](https://wiki.teltonika-gps.com/view/FMC650_Security_info) · [TLS/DTLS encryption](https://wiki.teltonika-gps.com/view/TLS/DTLS_encryption_functionality) |
| Firmware | [Firmware Changelog](https://wiki.teltonika-gps.com/view/FMC650_Firmware_Changelog) · [Firmware versions](https://wiki.teltonika-gps.com/view/Firmware_versions) · [Product Change Notifications](https://wiki.teltonika-gps.com/view/FMC650_Product_Change_Notifications) |
| Configurador y accesorios | [Configurator versions](https://wiki.teltonika-gps.com/view/Teltonika_Configurator_versions) · [Accessories](https://wiki.teltonika-gps.com/view/FMC650_Accessories) |
| FOTA WEB | [FOTA WEB](https://wiki.teltonika-gps.com/view/FOTA_WEB) · [API y Swagger](https://api.teltonika.lt/documents/) |
| Hardware | Datasheet del FMC650, versión 2.5, enlazado desde la wiki |

### Infraestructura

| Tema | Página |
| --- | --- |
| Render sin TCP público | [Web services](https://render.com/docs/web-services) · [Private services](https://render.com/docs/private-services) |
| Precios | [Render](https://render.com/pricing) · [Supabase](https://supabase.com/pricing) |

### Nuestro sistema

- Repositorio `mobilink`, rama `main` a 6 de diciembre de 2026. Solo lectura: no se ha modificado ningún fichero.
- Base de producción, consultada con `scripts/consulta-prod.sh` en modo de solo lectura.
- Servicios de Render, consultados por su API.

### Qué no he podido leer directamente

- **La web comercial de Teltonika** (`www.teltonika-gps.com`) está bloqueada desde este entorno. Los precios y el estado de fin de vida del cable FMS vienen de extractos de buscador.
- **Las webs de ARVOV, WABCO, Knorr-Bremse, Haldex y de los proveedores de SIM**, por el mismo motivo. Lo que digo de ellos procede de extractos de buscador y está marcado como pendiente de validar.
- **Los estándares FMS, J1939 e ISO 11992** son de pago. Me apoyo en lo que citan de ellos Teltonika y los fabricantes.
- **Ningún equipo físico.** Nada de este informe se ha probado en un FMC650 real.
