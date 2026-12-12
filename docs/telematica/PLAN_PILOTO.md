# Plan del piloto

Orden aprobado: **A** mesa · **B** autobús con telemática de referencia ·
**C** cinco marcas · **D** TPMS · **E** semirremolque con EBS · **F**
semirremolque sin EBS.

Reglas para todas las etapas:

- **Ninguna prueba de compatibilidad física se da por superada solo con el
  simulador.** El simulador prueba nuestro software.
- No se escribe nada en el CAN ni se conecta nada al sistema de frenado.
- No se toca `tc_vehiculos.km_actual`: el kilometraje se compara en paralelo
  (`KILOMETRAJE_PARALELO.md`).
- Las pruebas de pérdida de cobertura se hacen por métodos seguros (apartado
  final). **Nunca desconectando antenas con el equipo transmitiendo.**
- Cada resultado se anota en `PRUEBAS_ACEPTACION.md` y en la columna
  «Validado con hardware» de `COMPATIBILIDAD_FMC650.md`, con fecha, firmware y
  tipo de vehículo (sin matrícula).
- Ninguna etapa empieza sin vuestra autorización: necesitan equipo, SIM y,
  desde la B, un vehículo.

## A. Mesa

| | |
|---|---|
| Objetivo | **Recibir en Mobilink el primer paquete real de un FMC650** y comprobar el protocolo de punta a punta |
| Hace falta | FMC650, fuente de 12/24 V, antenas GNSS y móvil, SIM con datos, receptor desplegado en staging, equipo dado de alta |
| Se mide | Primer paquete (H1), Codec 8E (H2), hora (H3), cortes de conexión (H4), reposo (H5), latido e inactividad a través del proveedor (H6), TLS (H7), tensiones contra multímetro (H8), consumo de datos (H14), actualización de firmware (H15) |
| Criterio de salida | H1, H2, H3, H4, H6 y H8 superadas. Unidad de `odoset` comprobada. Perfil básico guardado como `.cfg` |
| No se toca | Ningún vehículo. CAN sin conectar |

## B. Autobús con telemática de referencia

| | |
|---|---|
| Objetivo | Kilometraje: comparar las fuentes del FMC650 con el cuadro y con la telemática que ya tiene el autobús (Movertis o Webfleet) |
| Hace falta | Un autobús de la flota que ya envíe kilometraje por telemática, con toma FMS, aparcado en cochera para la instalación; taller; analizador CAN |
| Se mide | Que el FMC650 en Silent no emite ni hace ACK (H10, con analizador, antes y después de conectar). Odómetro: 192 con 48 = 4, Manual CAN sobre la PGN 65217, 216 con 117 = 0 y 2, contra el cuadro y la telemática existente (H9). Vaciado de memoria tras cortes (H4) |
| Criterio de salida | Ninguna avería nueva en el vehículo; ninguna trama emitida por el FMC650; 30 días de comparación de kilometraje con las reglas de `KILOMETRAJE_PARALELO.md` |
| No se toca | El km oficial; el tacógrafo (sin descargas ni `tachocheck`) |

## C. Cinco marcas

| | |
|---|---|
| Objetivo | Saber qué publica el FMS de cada chasis |
| Hace falta | Cuatro equipos más: un autobús de Volvo, MAN, Scania, Mercedes-Benz e Iveco (el de la etapa B cuenta como uno) |
| Se mide | Elementos FMS presentes, odómetro por marca (H11), comportamiento en cochera, consumo de datos |
| Criterio de salida | Matriz de compatibilidad rellena con datos medidos por marca |
| No se toca | Ídem B |

## D. TPMS (Continental o ARVOV)

| | |
|---|---|
| Objetivo | Presión y temperatura por rueda en Mobilink |
| Hace falta | Continental: ContiPressureCheck instalado y presupuesto. ARVOV: sus documentos de protocolo y sensores (`INTEGRACION_TPMS.md`) |
| Se mide | H12: todas las ruedas, refresco, alcance, vecinos, sensor mudo |
| Criterio de salida | Lecturas coherentes con un manómetro durante 30 días |
| No se toca | Con Continental, el CAN1 pasa a Normal: se conecta al bus del sistema TPMS, nunca al de tracción, y se captura con analizador lo que emite |

## E. Semirremolque con EBS

| | |
|---|---|
| Objetivo | Kilometraje del semirremolque |
| Hace falta | Respuestas de Teltonika y del fabricante del EBS (`INTEGRACION_EBS.md`). Sin ellas, la etapa no empieza |
| Se mide | H13 |
| No se toca | **El sistema de frenado.** Ninguna conexión a la toma ISO 7638 ni al modulador sin documentación del fabricante y taller autorizado |

## F. Semirremolque sin EBS

| | |
|---|---|
| Objetivo | Kilometraje por GNSS del propio equipo |
| Hace falta | Solución de alimentación en el semirremolque |
| Se mide | 216 con `odoset` contra la lectura manual en cada inspección |
| No se toca | Ningún bus del remolque |

## Pérdida de cobertura: métodos seguros

Lo que se quiere ver: que el equipo guarda los registros sin red, reconecta y
los vacía sin huecos ni duplicados. Métodos, **a elegir**:

| Método | Cómo | Ventaja |
|---|---|---|
| Cortar del lado del servidor | Parar el receptor o bloquear su puerto un tiempo | El equipo no cambia nada; repetible desde la oficina |
| Suspender la SIM | Desde el portal del operador, si lo permite | Corte de red real |
| Caja apantallada | El equipo completo, con sus antenas conectadas, dentro de una caja de blindaje adecuada | Corte de radio real, sin tocar conectores |
| Lugar sin cobertura | Aparcamiento subterráneo o túnel en la ruta habitual | Situación real |

No se desconectan antenas con el equipo transmitiendo: puede dañar la etapa
de radio. Si hubiera que cambiar una antena, con el equipo apagado.
