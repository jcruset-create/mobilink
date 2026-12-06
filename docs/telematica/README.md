# Telemática (Teltonika FMC650)

Integración de localizadores Teltonika en Mobilink, al servicio de neumáticos,
kilometraje automático y mantenimiento.

Estado a 6 de diciembre de 2026: **Fase 0.1 cerrada; Fase 1 desarrollada y
probada con simulador. Nada validado con un FMC650 real. Nada desplegado ni
aplicado en producción.**

| Documento | Qué contiene |
|---|---|
| `FASE_0_AUDITORIA.md` | Informe de la Fase 0, tal cual se entregó, con nota de correcciones |
| `FASE_0_1_REVISION_TECNICA.md` | Odómetro, Bluetooth/TPMS, serie, EBS, seguridad CAN, cifras corregidas, almacenamiento medido, retención |
| `ARQUITECTURA.md` | Piezas, por qué el receptor va aparte, camino de un paquete |
| `DECISIONES_TECNICAS.md` | Tablas una a una, deduplicación, ACK, cola, particiones, migraciones |
| `PROTOCOLO_TCP.md` | Codec 8/8E tal y como lo implementa el receptor |
| `CATALOGO_AVL.md` | Identificadores AVL: tabla oficial y revisiones |
| `COMPATIBILIDAD_FMC650.md` | Qué está documentado, qué falta validar, qué no |
| `SEGURIDAD.md` | Usuario de base de datos propio, IMEI, TLS, APN privado, tablas sin RLS |
| `DESPLIEGUE.md` | Variables, migraciones, usuario del receptor, recuperación, Fly.io o VPS |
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
`scripts/telematica-*`. Pruebas: `npx vitest run server/telematica` (con
`RUN_DB_TESTS=1` y la base de pruebas) y `.github/workflows/tests-telematica.yml`.
