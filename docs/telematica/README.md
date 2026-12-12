# Telemática (Teltonika FMC650)

Integración de localizadores Teltonika en Mobilink, al servicio de neumáticos,
kilometraje automático y mantenimiento.

Estado a 11 de diciembre de 2026: **preparada la primera conexión real del
FMC650** (conector del Integration Hub, panel de diagnóstico, Codec 12 de
lectura y despliegue en el VPS existente), probada con simulador y datos de
prueba. **Autorizada la puesta en marcha** el 11 de diciembre, con
condiciones; el avance, paso a paso, está en `PUESTA_EN_MARCHA.md`. **Nada
validado todavía con el FMC650 real.**

| Documento | Qué contiene |
|---|---|
| `PUESTA_EN_MARCHA.md` | Procedimiento autorizado en el VPS, paso a paso y con su estado: revisión, migraciones, credencial, arranque, puerto, prueba desde Internet, vuelta atrás y paso a TLS |
| `PRIMERA_CONEXION_REAL.md` | **Empezar aquí.** Auditoría, alojamiento, autorizaciones, dominio y puerto, configuración del Configurator, validación, riesgos y costes |
| `FASE_0_AUDITORIA.md` | Informe de la Fase 0, tal cual se entregó, con nota de correcciones |
| `FASE_0_1_REVISION_TECNICA.md` | Odómetro, Bluetooth/TPMS, serie, EBS, seguridad CAN, cifras corregidas, almacenamiento medido, retención |
| `ARQUITECTURA.md` | Piezas, por qué el receptor va aparte, camino de un paquete |
| `DECISIONES_TECNICAS.md` | Tablas una a una, deduplicación, ACK, cola, particiones, migraciones |
| `PROTOCOLO_TCP.md` | Codec 8/8E y Codec 12 (comandos de lectura) tal y como los implementa el receptor |
| `CATALOGO_AVL.md` | Identificadores AVL: tabla oficial y revisiones |
| `COMPATIBILIDAD_FMC650.md` | Qué está documentado, qué falta validar, qué no |
| `SEGURIDAD.md` | Usuario de base de datos propio, IMEI, TLS, APN privado, tablas sin RLS |
| `DESPLIEGUE.md` | Variables, migraciones, usuario del receptor, recuperación, VPS existente o Fly.io |
| `KILOMETRAJE_PARALELO.md` | Auditoría de las escrituras de `km_actual` y modo de comparación |
| `INTEGRACION_TPMS.md` | Continental, ARVOV, arquitecturas A/B/C |
| `INTEGRACION_EBS.md` | TrailerCAN y EBS, sin tocar el frenado |
| `MANUAL_CONFIGURACION_FMC650.md` | Configuración del equipo con Teltonika Configurator |
| `CHECKLIST_INSTALACION.md` | Lista del instalador |
| `ASISTENTE_INSTALACION.md` | Diseño funcional del asistente de 18 pasos |
| `PLAN_PILOTO.md` | Etapas A a F |
| `PRUEBAS_ACEPTACION.md` | Qué está desarrollado, probado con simulador y validado con hardware |
| `CONSULTAS_FABRICANTES.md` | Consultas a Teltonika, ARVOV y Continental, sin enviar |
| `PENDIENTES.md` | Decisiones, información que falta y trabajo pendiente |

Código: `server/telematica/`, `supabase/migrations/telematica/`,
`scripts/telematica-*`, el conector
`server/integration-hub/connectors/telematics/teltonika/`, la API
`server/integration-hub/api/teltonika.ts` y la pestaña
`src/modules/integraciones/pages/PestanaTeltonika.tsx`. Pruebas: `npx vitest run server/telematica` (con
`RUN_DB_TESTS=1` y la base de pruebas) y `.github/workflows/tests-telematica.yml`.
