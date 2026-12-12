# Pendientes de Telemática

Actualizado el 11 de diciembre de 2026, al preparar la primera conexión real
(`PRIMERA_CONEXION_REAL.md`).

**Autorizada el 11/12/2026** la puesta en marcha (A a D, con condiciones). El
merge a `main` espera a validar la primera recepción real. Avance paso a paso:
`PUESTA_EN_MARCHA.md`.

## 1. Decisiones que necesito de vosotros

| # | Decisión | Opciones | Recomendación | Dónde |
|---|---|---|---|---|
| D1 | Paquete con CRC correcto pero ilegible | No confirmarlo (hoy) o confirmarlo tras guardar el bruto | Mantener «no confirmar» en el piloto: un atasco se ve enseguida | `DECISIONES_TECNICAS.md` §6 |
| D2 | Retención de datos | Propuesta por tipo de dato | Bruto 30–90 días, registros 3–12 meses, kilometraje permanente | `FASE_0_1_REVISION_TECNICA.md` §8 |
| D3 | ¿Staging y producción comparten base? | Misma o distinta | Distinta | `SEGURIDAD.md` §4 |
| D4 | Subdominio y puerto definitivos del receptor | IP del VPS o subdominio | Para la primera prueba, `139.99.44.60:5027`; subdominio después (cambio de DNS, con autorización) | `PRIMERA_CONEXION_REAL.md` §5 |
| D5 | Dónde se ejecuta el receptor | VPS existente, Fly.io, otro VPS | **VPS de OVH existente** (0 € más); Fly.io o un segundo VPS al crecer | `PRIMERA_CONEXION_REAL.md` §3 |
| D6 | Autorizar las 5 migraciones en producción, el usuario del receptor, la instalación en el VPS con el 5027 abierto y el merge a `main` | Bloques A a D | Ya: es lo que falta para la primera conexión | `PRIMERA_CONEXION_REAL.md` §4 |
| D10 | Encender los comandos de lectura (`TEL_COMANDOS=1`) para leer `getver` del equipo | Sí o no | Sí, tras validar la recepción | `PROTOCOLO_TCP.md`, «Codec 12» |
| D11 | Actualizar el firmware a ≥ 03.01.00.Rev.09 para tener TLS | Antes o después de la primera prueba | Después: la conexión sin TLS queda limitada al piloto (decidido el 11/12/2026). Plan comercial en `PUESTA_EN_MARCHA.md`, último apartado | `PRIMERA_CONEXION_REAL.md` §8 |
| D7 | Proveedor de TPMS para la etapa D | Continental o ARVOV | Continental primero (documentación completa). **ARVOV en espera** (decidido el 11/12/2026) hasta que el fabricante dé la configuración y confirme la compatibilidad | `INTEGRACION_TPMS.md` |
| D8 | Enviar las consultas a fabricantes | — | Teltonika, cuanto antes: condiciona el odómetro y la seguridad CAN | `CONSULTAS_FABRICANTES.md` |
| D9 | Rol de lectura para el diagnóstico (migración 0006) | Crearlo o usar `consulta-prod.sh` | `consulta-prod.sh` basta para la primera prueba | `DESPLIEGUE.md` §4.4 |

## 2. Información que necesito

- Los **tres documentos de ARVOV** (protocolo BLE de camión, especificación del
  sensor de válvula y del de banda). Según el buscador hay dos protocolos
  públicos en <https://arvov.com/support/>; desde aquí no se pudieron bajar.
- El **IMEI** del FMC650 (el equipo y la SIM Orange ya están: firmware 03.00.15 Rev:13).
- Los recursos del VPS (`nproc; free -h; df -h /`), antes de instalar el receptor.
- Qué autobús de la flota, con telemática de referencia y toma FMS, se usará en
  la etapa B.
- Marca y generación del EBS (y si llevan termógrafo) de los 87 semirremolques.
- Quién lleva la protección de datos en Mobilink, para la decisión D2.
- La CA de Supabase para `TEL_BD_CA` (se descarga del panel).

## 3. Pendiente de validar con hardware

Todo lo de `PRUEBAS_ACEPTACION.md` §4 (H1 a H15). Lo primero: **H1, el primer
paquete real** (etapa A).

## 4. Pendiente de los fabricantes

- Teltonika: semántica del parámetro 117; AVL 192 por FMS sin tacógrafo;
  modo Silent (ACK, CAN2); sensores BLE no conectables; garantías de los datos
  serie; TLS (versión, verificación, mTLS); TrailerCAN y capa física ISO 11992;
  unidad de `odoset` y del AVL 13412; la errata del identificador 124451.
- ARVOV: protocolos y compatibilidad.
- Continental: compatibilidad, bus de conexión y presupuesto.

## 5. Pendiente técnico propio

| # | Qué | Fase |
|---|---|---|
| T1 | Procesador de la cola (`tel_paquetes`). `tel_asignaciones` ya no hace falta: el enlace equipo ↔ vehículo va por `integration_mappings` | 2 |
| T2 | ~~Conector `teltonika` del Integration Hub~~ **Hecho** (sin odómetro, a propósito) | — |
| T3 | ~~Endpoints de lectura para el panel~~ **Hecho** (solo super-admin, filtrado por empresa). Las políticas RLS por empresa solo harán falta si se lee desde el navegador | 2 |
| T4 | Métrica de filas en las particiones `_resto` | 2 |
| T5 | Con varias instancias del receptor, una conexión nueva de un IMEI solo cierra la anterior si está en la misma instancia. Con una instancia (piloto) no aplica | Antes de escalar |
| T6 | Codec 12 de lectura **hecho**. Decodificar Codec 13–15 (datos serie) | Cuando haya un caso |
| T13 | Ver la pestaña «📡 Teltonika» en un navegador con datos reales | Tras el bloque D |
| T14 | Volver los periodos de adquisición de prueba (5 min parado, envío 60 s) a la propuesta del manual | Tras validar |
| T7 | Comparación de kilometraje en paralelo (`tel_km_observaciones`) | 3 |
| T8 | Borrado de particiones vencidas, cuando se decida la retención | Tras D2 |
| T9 | Huella distinta para el mismo registro en Codec 8 y 8E (limitación conocida, solo si se cambia de códec con registros pendientes) | Revisar si pasa |
| T10 | TPMS, EBS, asistente de instalación | 4, independiente, posterior |
| T11 | Propuesta para las 199 tablas antiguas sin RLS | Aparte, con autorización (`SEGURIDAD.md` §7) |
| T12 | Las cuatro vías que pueden bajar `km_actual` | Aparte, con autorización (`KILOMETRAJE_PARALELO.md`) |

## 6. Limitaciones de esta entrega

- PostgreSQL 17 no se pudo instalar en el entorno de desarrollo (el paquete
  fue denegado y el repositorio de PostgreSQL está bloqueado). Las pruebas
  locales se hicieron en PostgreSQL 16; las de PostgreSQL 17 corren en la CI
  (`tests-telematica.yml`), en verde.
- Docker no está disponible en el entorno de desarrollo: la imagen se ha
  construido y probado solo en la CI.
- Todo lo de Fly.io sale de extractos de buscador: hay que confirmarlo antes de
  contratar.
- No tengo acceso SSH al VPS: la instalación la haces tú con los scripts, y yo
  verifico la llegada de datos con la consulta de solo lectura.
