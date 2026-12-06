# Pendientes de Telemática

Actualizado el 6 de diciembre de 2026, al cerrar la entrega de las Fases 0.1 y 1.

## 1. Decisiones que necesito de vosotros

| # | Decisión | Opciones | Recomendación | Dónde |
|---|---|---|---|---|
| D1 | Paquete con CRC correcto pero ilegible | No confirmarlo (hoy) o confirmarlo tras guardar el bruto | Mantener «no confirmar» en el piloto: un atasco se ve enseguida | `DECISIONES_TECNICAS.md` §6 |
| D2 | Retención de datos | Propuesta por tipo de dato | Bruto 30–90 días, registros 3–12 meses, kilometraje permanente | `FASE_0_1_REVISION_TECNICA.md` §8 |
| D3 | ¿Staging y producción comparten base? | Misma o distinta | Distinta | `SEGURIDAD.md` §4 |
| D4 | Subdominio y puerto definitivos del receptor | — | — | `DESPLIEGUE.md` |
| D5 | Dónde se ejecuta el receptor del piloto | Fly.io (aprobado, provisional) o VPS | Fly para el piloto; VPS si se va a APN privado | `DESPLIEGUE.md` §6 |
| D6 | Autorizar la aplicación de las 4 migraciones en producción | — | Cuando haya receptor para el piloto | `DESPLIEGUE.md` §4 |
| D7 | Proveedor de TPMS para la etapa D | Continental o ARVOV | Continental primero (documentación completa); ARVOV cuando lleguen sus documentos | `INTEGRACION_TPMS.md` |
| D8 | Enviar las consultas a fabricantes | — | Teltonika, cuanto antes: condiciona el odómetro y la seguridad CAN | `CONSULTAS_FABRICANTES.md` |
| D9 | Rol de lectura para el diagnóstico (migración 0005) | Crearlo o usar `consulta-prod.sh` | Crearlo antes del piloto | `DESPLIEGUE.md` §4.4 |

## 2. Información que necesito

- Los **tres documentos de ARVOV** (protocolo BLE de camión, especificación del
  sensor de válvula y del de banda). Según el buscador hay dos protocolos
  públicos en <https://arvov.com/support/>; desde aquí no se pudieron bajar.
- El **FMC650 físico** y una SIM con datos (operador y APN).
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
| T1 | Procesador de la cola (`tel_paquetes`) y `tel_asignaciones` | 2 |
| T2 | Conector `teltonika` del Integration Hub, leyendo de las tablas propias | 2 |
| T3 | Políticas RLS por empresa y endpoints de lectura para el panel | 2 |
| T4 | Métrica de filas en las particiones `_resto` | 2 |
| T5 | Con varias instancias del receptor, una conexión nueva de un IMEI solo cierra la anterior si está en la misma instancia. Con una instancia (piloto) no aplica | Antes de escalar |
| T6 | Decodificar Codec 12–15 (datos serie), con su tratamiento de mejor esfuerzo | Cuando haya un caso |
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
