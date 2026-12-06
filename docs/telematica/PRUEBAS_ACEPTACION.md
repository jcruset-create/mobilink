# Pruebas de aceptación

Tres columnas de estado que no se mezclan:

- **Desarrollado**: el código existe.
- **Probado con simulador**: pasa una prueba automática o con el simulador
  contra el receptor real. Prueba nuestro software.
- **Validado con hardware**: comprobado con un FMC650 real. **Ninguna prueba
  está todavía en este estado.** Una prueba con el simulador no sustituye a
  esta columna nunca.

Pruebas automáticas a 6 de diciembre de 2026: **123**, todas en verde, en
PostgreSQL 16 local y en la CI con PostgreSQL 16 y 17. La CI además construye
la imagen Docker, aplica las migraciones con `psql` y recibe del simulador.

## 1. Fase 1: receptor

| # | Prueba | Desarrollado | Probado con simulador | Validado con hardware | Qué hace falta para validarla |
|---|---|---|---|---|---|
| 1 | Decodifica Codec 8 y 8 Extended | Sí | Sí: los ejemplos oficiales de Teltonika (`protocolo.test.ts`) | Pendiente | Primer paquete de un FMC650 (etapa A) |
| 2 | CRC-16/IBM | Sí | Sí: vectores oficiales | Pendiente | Ídem |
| 3 | Saludo: IMEI autorizado `01`, desconocido `00` y anotado | Sí | Sí | Pendiente | Equipo dado de alta y otro sin alta |
| 4 | Saludo y paquetes troceados o pegados en TCP | Sí | Sí: byte a byte y de golpe | Pendiente | Red móvil real |
| 5 | ACK solo después del COMMIT | Sí | Sí: transacción retenida | Pendiente | Ver que el equipo borra su memoria al recibirlo |
| 6 | Sin ACK si la base falla; al reconectar no se pierde nada | Sí | Sí: almacén que falla a propósito | Pendiente | Parar la base con el equipo enviando |
| 7 | ACK perdido: el reenvío se confirma y no duplica | Sí | Sí | Pendiente | Cortar la conexión del lado del servidor tras guardar |
| 8 | Reenvío parcial: solo añade lo nuevo | Sí | Sí | Pendiente | Ídem |
| 9 | Dos registros con la misma hora se guardan los dos | Sí | Sí | Pendiente | Evento y periódico simultáneos |
| 10 | Registro antiguo que llega tarde no pisa el estado | Sí | Sí | Pendiente | Vaciado de memoria tras un corte (etapa B) |
| 11 | Hora futura o imposible no congela el estado ni se pierde | Sí | Sí | Pendiente | Equipo sin hora GNSS al arrancar |
| 12 | Mes sin partición no pierde datos | Sí | Sí | No aplica | — |
| 13 | Segunda conexión del mismo IMEI sustituye a la primera | Sí | Sí | Pendiente | Cambio de celda en marcha |
| 14 | Corta a quien no habla el protocolo, no saluda o se queda mudo | Sí | Sí | Pendiente | Ver el latido y la inactividad reales del equipo |
| 15 | Límite de conexiones por IP; IP real con PROXY | Sí | Sí | Pendiente | Detrás del proveedor elegido |
| 16 | CRC incorrecto: ACK 0, muestra, corte al tercero | Sí | Sí | No aplica | — |
| 17 | Longitud excesiva: corta sin reservar memoria | Sí | Sí | No aplica | — |
| 18 | CRC correcto e ilegible: no confirma, guarda, corta | Sí | Sí | No aplica | Decisión abierta (`DECISIONES_TECNICAS.md` §6) |
| 19 | Codec 12–15: se guarda sin confirmar y la conexión sigue | Sí | Sí | Pendiente | Datos serie reales (fase posterior) |
| 20 | 40 equipos a la vez, 200 registros cada uno, sin pérdidas ni duplicados | Sí | Sí | Pendiente | Varios equipos del piloto |
| 21 | Rendimiento: unos 6.000 registros/s en local | Sí | Sí: simulador por línea de comandos | No aplica | — |
| 22 | Apagado ordenado: cierra conexiones y anota el motivo | Sí | Sí, también en contenedor (CI) | Pendiente | Despliegue con equipos conectados |
| 23 | Al arrancar, cierra conexiones huérfanas de la ejecución anterior | Sí | Sí | No aplica | — |
| 24 | TLS propio en el receptor | Sí | Sí: simulador con TLS y certificado autofirmado; un equipo sin TLS no llega a saludar | Pendiente | FMC650 con firmware ≥ 03.01.00.Rev.09 y `root.pem` |

## 2. Fase 1: base de datos y seguridad

| # | Prueba | Desarrollado | Probado | Validado en producción |
|---|---|---|---|---|
| 25 | Migraciones numeradas, sin huecos, cada una exige la anterior | Sí | Sí | No aplicadas |
| 26 | Aplicar dos veces no cambia nada | Sí | Sí (también con `psql` en la CI) | No aplicadas |
| 27 | Ninguna borra ni toca tablas de otros módulos | Sí | Sí (análisis de los ficheros) | — |
| 28 | Todas las tablas `tel_*` con RLS y sin permisos para PUBLIC | Sí | Sí | No aplicadas |
| 29 | Funciones `tel_*` no ejecutables por cualquiera | Sí | Sí | No aplicadas |
| 30 | El rol del receptor no es administrador; el receptor rechaza uno que lo sea | Sí | Sí | — |
| 31 | El rol del receptor no lee el histórico, ni corrige, ni borra, ni ve otras tablas | Sí | Sí | — |
| 32 | Partición del mes actual y tres por delante | Sí | Sí | — |
| 33 | Cola: dos procesadores no repiten; una transacción lenta no se salta; un fallo devuelve el paquete | Sí | Sí | — |
| 34 | Configuración: exige su URL, cifra fuera de local, rechaza valores absurdos, no imprime secretos | Sí | Sí | — |
| 35 | La contraseña no aparece en el registro del contenedor | Sí | Sí (CI) | — |

## 3. Catálogo AVL

| # | Prueba | Desarrollado | Probado | Validado con hardware |
|---|---|---|---|---|
| 36 | Tabla oficial sin repetidos ni identificadores imposibles | Sí | Sí | — |
| 37 | Unidades de 66, 67, 68, 216, 199, 192 | Sí | Sí, con valores inventados | Pendiente: contrastar con el cuadro y un multímetro (etapa A y B) |
| 38 | Signo según el tamaño real | Sí | Sí | Pendiente |
| 39 | No interpreta lo que no conoce ni adivina multiplicadores | Sí | Sí | — |

## 4. Solo con el FMC650 físico

Ninguna de estas se puede dar por buena con el simulador:

| # | Prueba | Etapa |
|---|---|---|
| H1 | **Primer paquete real** recibido, decodificado y confirmado; el equipo borra lo confirmado | A |
| H2 | Codec 8 Extended con la configuración de Mobilink | A |
| H3 | Hora del equipo: correcta tras arrancar sin GNSS y tras un corte | A |
| H4 | Pérdida de cobertura (método seguro, `PLAN_PILOTO.md`): guarda, reconecta y vacía su memoria en orden, sin huecos ni duplicados | A y B |
| H5 | Reposo y Deep Sleep: qué registros envía, cuánto tarda en volver | A |
| H6 | Latido y conexión inactiva larga a través del proveedor elegido | A |
| H7 | TLS: rechaza un certificado de otra CA; qué hace sin raíz y con certificado caducado | A |
| H8 | Alimentación (66), batería (67, 68) contra multímetro | A |
| H9 | Odómetro: 192 con 48 = 4, Manual CAN sobre 65217, 216 con 117 = 0 y 2, contra el cuadro | B |
| H10 | El FMC650 en Silent no emite ni hace ACK (analizador CAN) | B |
| H11 | FMS en cinco marcas de autobús | C |
| H12 | TPMS (Continental o ARVOV) | D |
| H13 | Semirremolque con y sin EBS | E y F |
| H14 | Consumo de datos real de la SIM | A a C |
| H15 | Actualización de firmware sin perder registros | A |
