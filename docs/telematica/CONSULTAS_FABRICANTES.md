# Consultas a fabricantes

> **NO ENVIADAS.** Redactadas para que las reviséis y las enviéis vosotros. Los
> datos de contacto y la firma están marcados `[…]`. Teltonika atiende en
> inglés: hay que traducirlas al enviarlas, o pedírmelo.

Las preguntas salen de la revisión técnica (`FASE_0_1_REVISION_TECNICA.md`).
Cada respuesta que llegue se anota en `PENDIENTES.md` y, si cambia algo, en el
documento correspondiente.

---

## 1. Teltonika (soporte técnico)

**Asunto:** FMC650 en autobuses: odómetro por FMS, modo Silent del CAN, BLE,
puertos serie, TLS y TrailerCAN

Buenos días:

Estamos integrando el FMC650 en Mobilink, una plataforma de gestión de
neumáticos y mantenimiento para flotas de autobuses y autocares, con algunos
semirremolques. Recibimos los datos en nuestro propio servidor por TCP con
Codec 8 Extended. Equipo de referencia: FMC650 con firmware 03.01.01.rev.23 y
configurador de la serie B.FMX6_R.

Dos requisitos condicionan toda la configuración:

1. El equipo **no debe transmitir nada** en el CAN del vehículo ni en el del
   remolque: solo escuchar.
2. Necesitamos el **kilometraje real del vehículo** (el del cuadro), no solo la
   distancia calculada por GNSS.

Hemos estudiado la documentación de la wiki y hay puntos que no están
documentados o que se contradicen entre páginas. Os agradeceríamos respuesta a
las preguntas siguientes. Son muchas: si lo preferís, abrimos un ticket por
apartado. Las más urgentes para nosotros son la 1, 2, 3, 5, 8, 12, 14 y 23
(odómetro y modo Silent), y la 24 y 29 (Bluetooth).
### Odómetro del vehículo

1. La página «FMC650 Manual CAN IO» afirma «The FMS interface exposes no vehicle-odometer IO», pero «FMC650 LVCAN I/O, FMS IO and Tachograph data elements» marca «Odometer» como disponible por FMS y «FMC650 FMS Eco Driving» incluye siempre AVL 192 como «Total Distance». ¿Cuál es correcta para el firmware 03.01.01.Rev.23?
2. Con «FMS priority» (parámetro 71093) = 1 y el resto de prioridades a 0, ¿AVL 192 se rellena con el SPN 917 de la PGN 65217 (0x00FEC1)? ¿Con qué resolución y redondeo (5 m → metros)? ¿Usa alguna otra PGN, por ejemplo 65248 (SPN 245) o TCO1?
3. ¿AVL 192 por FMS funciona en un vehículo **sin tacógrafo** cuya pasarela FMS emite la PGN 65217? ¿Depende de que exista TCO1 (0xFE6C)? ¿Qué valor envía AVL 192 si la PGN llega con 0xFFFFFFFF?
4. ¿Qué posición ocupa «High resolution vehicle distance» en la respuesta de `scanfms` (55 elementos desde 03.01.00.Rev.09)? El parser Excel publicado (FMB6_scanfmsV1.3) ¿es válido para FMC650?
5. Parámetro 117 «Odometer Source» = 2 (FMS): ¿AVL 216 pasa a contener el valor **absoluto** del vehículo, o el equipo suma incrementos de distancia FMS sobre su propio contador (el fijado con `odoset`)? ¿Qué PGN o señal utiliza (distancia o integración de la velocidad de rueda)? ¿Qué ocurre con 216 cuando el FMS deja de estar disponible (ignición OFF, cable desconectado): se congela, vuelve a GNSS, se pone a 0?
6. Misma pregunta para 117 = 3 (KLINE) y 117 = 1 (LVCAN). ¿Afecta el parámetro 117 también al AVL 199 «Trip Odometer» y a la distancia de los escenarios de trayecto y Eco Driving?
7. ¿Desde qué versión de firmware del FMC650 funcionan los valores 1, 2 y 3 del parámetro 117? El changelog de 03.01.01.rev.15 indica que antes el comando de odómetro devolvía siempre el valor GNSS.
8. `odoset:#`: ¿la unidad es metros (lista de comandos del FMC650) o kilómetros (página «FMB odoset»)? ¿Hay un parámetro equivalente configurable con `setparam` o por configurador («Odometer Value»)? ¿Se conserva tras corte de alimentación, `defaultcfg` y actualización de firmware? ¿Tiene efecto con 117 ≠ 0?
9. Manual CAN IO: ¿en qué orden se empaquetan los bytes seleccionados por «Output Data Mask» dentro del valor enviado (byte 1 de la trama como LSB o como MSB)? ¿El bit 0 de la máscara decimal corresponde al byte 1 de datos? En `setparam 47xx2`, ¿el identificador va en decimal o en hexadecimal? ¿El filtro `FFFEC1FF` ignora realmente prioridad y dirección de origen?
10. ¿Cómo calcula el FMC650 el odómetro GNSS (AVL 216 con 117 = 0): velocidad mínima, filtro de saltos, efecto de «Static Navigation», comportamiento sin fix? La sección «Odometer» de «FMC650 Trip/Odometer settings» no existe en la wiki.
11. ¿Cuál es el valor de fábrica real del parámetro 232 «Include Tachograph data into regular record»?

### CAN: modo Silent y funciones que transmiten

12. ¿Qué hace exactamente el modo «Silent» (parámetros 206 y 208)? En concreto: (a) ¿el equipo genera el bit de ACK?; (b) ¿puede emitir banderas de error activas?; (c) ¿se implementa en el controlador CAN (listen-only), en el transceptor (pin de silencio) o en ambos?; (d) ¿bloquea por hardware cualquier transmisión aunque estén activas funciones como Manual CAN Requests, DM1/DM2 o TachoCAN?
13. En modo «Normal», con solo FMS IO activado, ¿el FMC650 transmite alguna trama por iniciativa propia (Request PGN 59904 para VIN u otras PGN, Address Claim, respuesta a peticiones)? ¿Qué dirección de origen J1939 utiliza el FMC650 cuando transmite?
14. ¿El parámetro 208 «CAN2 Bus Mode» tiene efecto en el FMC650? En las capturas del configurador solo CAN1 muestra el selector Silent/Normal. ¿CAN2 trabaja siempre en modo Normal?
15. «Auto Baud rate detection»: ¿cómo se activa y desactiva (¿valor 0 en 205/207?), ¿se ejecuta en modo Silent sin emitir ningún bit dominante?, ¿qué ocurre en modo Normal si la velocidad configurada no coincide con la del bus? La autodetección de velocidad del tacógrafo (03.00.17.Rev.06), ¿transmite?
16. ContiPressureCheck: ¿por qué exige «CAN1 bus mode must be set to NORMAL»? ¿Qué tramas transmite el FMC650 hacia la centralita CPC (identificadores y periodo)? ¿Funciona en Silent si otro nodo hace ACK? ¿A qué bus debe conectarse: al CAN propio del sistema CPC o al FMS del vehículo?
17. TrailerCAN: ¿requiere modo Normal (así aparece en la captura oficial)? ¿Transmite el FMC650 alguna trama hacia el EBS o la línea ISO 11992 (peticiones de VIN, por ejemplo)? ¿Funciona con ECAN02 en la toma ISO 7638? ¿Existe algún AVL ID con el odómetro del remolque procedente del EBS?
18. ¿Cuáles son los IDs de parámetro (`setparam`) y los valores de fábrica de: terminación de CAN1 y CAN2, «DM1/DM2 Data source», «TrailerCAN Data Source», fuente CAN de ContiPressureCheck, y los campos de Manual CAN Requests (Request ID, RTR, Payload, Period, Data Length) y Manual CAN Commands?
19. ¿En qué estado queda la terminación de 120 Ω con el equipo sin alimentación, en Deep Sleep y durante el arranque antes de cargar la configuración?
20. ¿Los comandos `scanfms`, `scanevfms`, `can_info`, `tachocheck` y `klinecheck` provocan alguna transmisión en CAN1 o CAN2? ¿Cuál es la sintaxis de los comandos que arrancan y paran transmisiones Manual CAN («MCAN») citados en el changelog 03.01.01.rev.15, y cómo se deshabilitan?
21. Lectura de datos de tacógrafo en vivo por TachoCAN (prioridad 71092): ¿requiere que el FMC650 transmita peticiones al tacógrafo, o basta con escuchar? ¿Y por K-Line (pin 20)?
22. LV-CAN200 y ALL-CAN300 conectados por cable (sin ECAN02): ¿transmiten o hacen ACK en el bus del vehículo con programas de solo lectura? ¿CAN-CONTROL está soportado en el FMC650?
23. ¿Puede Teltonika facilitar una declaración escrita de «no transmisión» para una configuración concreta (CAN1 en Silent, solo elementos FMS, sin Manual CAN Requests ni Commands, sin DM1/DM2), o un firmware con la transmisión CAN deshabilitada por compilación?

### Bluetooth: Advertising y Beacon List

24. En FMC650 con firmware 03.01.01.rev.23, ¿el escaneo BLE recibe anuncios no conectables (ADV_NONCONN_IND) y escaneables (ADV_SCAN_IND), además de ADV_IND? Un hilo de la comunidad (t/5129) indica que no los veía.
25. ¿El escaneo es pasivo o activo? ¿Se captura el SCAN_RSP y se puede usar en las reglas de Beacon Advanced?
26. ¿Se reciben anuncios extendidos de BLE 5 (ADV_EXT_IND, más de 31 bytes, Coded PHY) o solo legacy?
27. Preset «BLE TPMS»: ¿de qué fabricante y modelo de sensor es?, ¿cuántas ruedas admite?, ¿en qué AVL IDs escribe? ¿A qué se refieren «TPMS settings» y «external BLE TPMS data» del changelog 03.01.01.rev.23? ¿Hay una función TPMS BLE con más de 4 sensores?
28. Beacon List en modo Advanced: ¿cuántas reglas admite la tabla «Beacons Capturing Configuration»? ¿Cuántas entradas la lista de balizas del FMC650?
29. «Max. up to 25 per record»: si hay más de 25 balizas visibles, o el AVL 548 supera 1024 bytes, ¿se trunca, se generan varios registros o se descartan? ¿Con qué criterio (RSSI, orden de llegada)?
30. En Beacon Record = Periodic, ¿el «Additional data» de cada baliza es el último anuncio recibido? ¿Se incluye una baliza que no se ha oído en el último periodo? ¿Cuál es el «Beacon Timeout» y su ID de parámetro?
31. ¿Cuál es el formato exacto del AVL 10500 (modo Simple) en FMC650?
32. ¿Cuáles son los IDs de parámetro de todos los ajustes de Bluetooth 4.0 y Beacon del FMC650 (modo de trabajo y MAC de cada ranura, tabla de reglas, Beacon Detection, Mode, Record, Priority, periodos, reglas Advanced)? La Parameter list no los incluye. ¿El 136 es válido en FMC650?
33. Valores de fábrica reales de Update frequency y BLE Scan Duration (la wiki da 30 y 120 / 60 según la página).
34. Versión de Bluetooth del hardware (los datasheets dicen 5.0 y 5.2; la wiki, 4.0 y 5.0). ¿Antena interna? ¿Alcance típico de recepción y sensibilidad?
35. ¿Sigue activo el escaneo BLE en GPS Sleep, Deep Sleep y Online Deep Sleep? ¿Cuánto consume el escaneo continuo (Non Stop Scan)?

### Puertos serie RS232 y RS485

36. «Buffer size 1024 / 512»: ¿bytes? ¿Por trama o total? ¿Qué ocurre con una trama mayor?
37. En los modos «Buffered», ¿dónde se guarda el búfer (RAM, flash, SD)? ¿Sobrevive a reinicio y a pérdida de alimentación? ¿Comparte memoria con los registros AVL? ¿Qué se descarta al llenarse?
38. ¿Cuándo se elimina del búfer una trama serie: al escribirla en el socket o tras alguna confirmación? ¿Hay reintento si la conexión cae durante el envío?
39. ¿Se puede sondear por RS485 de forma autónoma (enviar periódicamente una trama configurable) o solo se transmite lo que manda el servidor?
40. Paridad, bits de datos y de parada de COM1, COM2 y RS485: ¿fijos en 8N1 o configurables? ¿IDs de parámetro?
41. IDs de parámetro de «Message Timestamp», «Device IMEI», «GNSS Data» y «CMD ID» de COM1 y COM2. ¿Existen también para RS485?
42. ¿Existen en FMC650 los «Prefix 1/2/3» y el «Codec 12/13 Packet Merge» de la familia FMB? ¿Es configurable el tiempo de 30 ms del modo binario?
43. AVL 10611 «RS232_COM1Data» y 10612 «RS232_COM2Data»: ¿qué modo o ajuste los activa en FMC650? ¿Cómo se fragmenta un dato de más de 200 bytes? ¿Hay equivalente para RS485?
44. ¿RS232 sigue activo en GPS Sleep, Deep Sleep y Online Deep Sleep? ¿Un dato entrante por RS232 despierta al equipo?
45. Con protocolo UDP, ¿cómo se encapsulan los paquetes Codec 12/13/15?

### Codec 13, 14, 15 y 17

46. Timestamp de Codec 13: ¿segundos o milisegundos? (El ejemplo indica segundos.) ¿Es la hora de recepción por el puerto o la de envío? ¿Y en Codec 15 y 17?
47. ¿El servidor debe contestar algo a un Codec 13/15/17? Si no contesta, ¿el equipo lo da por entregado?
48. ¿Puede un mismo equipo emitir códecs distintos por COM1 y COM2 (p. ej. Codec 15 en uno y Codec 17 en otro)?
49. Corrección del ejemplo nACK de Codec 14 (CRC `32AC` no cuadra con el IMEI impreso).

### TrailerCAN y EBS

50. ¿Cuál es la versión mínima de firmware **de producción** para TrailerCAN en el FMC650: 03.01.01.Rev.03 (página TrailerCAN), rev.15 (changelog) o rev.23? ¿Y la versión mínima del Configurator?
51. ¿Exige alguna revisión de hardware o código de pedido concreto del FMC650?
52. **¿El FMC650 transmite alguna trama en el bus cuando TrailerCAN está activo?** ¿Funciona con «CAN bus mode = Silent»? En la captura de la wiki CAN1 está en «Normal»: ¿por qué, y es obligatorio?
53. En modo «Normal», ¿el equipo envía ACK y tramas de error en el bus de frenado? ¿Tienen declaración escrita de no interferencia o ensayo conforme al Reglamento CEPE n.º 13?
54. ¿Cómo obtiene el VIN del remolque: escucha pasiva o petición activa (y con qué mensaje)?
55. ¿La interfaz CAN del FMC650 es compatible con la capa física de ISO 11992-1 (24 V) en los pines 6/7 de ISO 7638, o hace falta ECAN02 u otro adaptador? ¿El ECAN02 funciona sobre ISO 11992 a 125 kbit/s?
56. Esquemas de conexión por marca y modelo de tractora (opción 1): ¿cuáles están ya disponibles? Pedir los de los modelos de la flota.
57. Referencias de cable OEM e instrucciones para WABCO TEBS E, Knorr TEBS G2.x y Haldex EB+ Gen3/4.0 (opción 2): ¿existen ya? ¿Qué parametrización del EBS exigen y quién debe hacerla?
58. ¿Está previsto algún elemento de **odómetro/distancia del remolque** en TrailerCAN? ¿Leen algún mensaje propietario de WABCO, Knorr o Haldex?
59. ID de parámetro de «TrailerCAN Data Source» y de las prioridades de cada elemento, para configurarlo por FOTA WEB o SMS (no están en la lista de parámetros).
60. Tamaño en bytes, tipo, multiplicador, unidad y valor de «no disponible» de cada AVL ID 13651–14132 (la página general de AVL ID no los incluye). Formato del VIN (longitud variable, Codec 8 Extended).
61. ¿Puede usarse TrailerCAN en CAN2 mientras CAN1 lee FMS, o entra en conflicto con el tacógrafo en CAN2?
62. ¿Qué ocurre con los elementos al desenganchar el remolque: se envía 13651 = 0, se conservan los últimos valores, se genera evento?
63. Apache Thermograph: unidad real de 13412 «EBS Odometer» (la wiki dice «km/h»), modelos de termógrafo compatibles y de qué EBS obtiene el dato.
64. ¿Hay conflicto entre TrailerCAN y «Manual CAN Requests/Commands» en el mismo bus? ¿Se pueden bloquear para garantizar que nunca se transmite en el bus del remolque?

### TLS y autenticación del equipo

65. ¿Qué versiones de TLS y qué suites de cifrado admite el FMC650 con firmware 03.01.01.rev.23 cuando envía Codec 8 Extended por TCP al servidor 1 (parámetro 2020 = 1)? ¿Admite certificados ECDSA?
66. ¿El equipo rechaza la conexión si el certificado del servidor no está firmado por la CA cargada como `root.pem`? ¿Comprueba el nombre del servidor (CN/SAN) contra el dominio del parámetro 2004? ¿Y la fecha de caducidad, teniendo en cuenta que el equipo puede arrancar sin hora?
67. ¿Puede el FMC650 presentar un certificado de cliente (TLS mutuo) contra un servidor propio con Codec 8 sobre TCP, como hace en MQTT con AWS IoT? Si es así, ¿cómo se carga el certificado y la clave?
68. ¿Se puede cargar o renovar `root.pem` en el FMC650 por FOTA WEB (tarea «Send TLS file»)? La documentación lo condiciona a firmware 03.28.01 de la familia FMB. ¿Tamaño máximo del fichero?
69. ¿Hay un ajuste de cifrado para el servidor 2 (2007–2009)? ¿Qué ocurre con los registros mientras la conexión TLS falla: se conservan hasta poder enviarlos?
70. Aparte del IMEI, ¿existe algún mecanismo para que el servidor autentique al equipo (secreto compartido, firma de los paquetes)? ¿El firmware del FMC650 va firmado (arranque seguro)?

Quedamos a vuestra disposición para enviar capturas del configurador o del
bus CAN.

Un saludo,
[Nombre y cargo]
[Empresa · teléfono · correo]

---

## 2. ARVOV

**Asunto:** Integración de TPMS para autobús, camión y semirremolque con
Teltonika FMC650

Buenos días:

Somos Mobilink, plataforma de gestión de neumáticos para flotas de autobuses,
autocares y semirremolques. Estudiamos integrar sensores TPMS de ARVOV con
localizadores Teltonika FMC650, enviando los datos a nuestro servidor. Estamos
valorando tres caminos: sensores Bluetooth leídos directamente por el FMC650,
un receptor con salida RS232/RS485 conectado al FMC650, o un receptor CAN
J1939.

Para decidir necesitamos la siguiente documentación, si nos la podéis enviar:

- *Truck Bluetooth TPMS Communication Protocol* (o «Truck Bluetooth TPMS
  Protocol»), en su revisión vigente.
- *Truck TPMS RS232 & RS485 Protocol*.
- *Valve Sensor Specification* y *Bandage Sensor Specification*.

Y respuesta a estas preguntas:
### Compatibilidad con FMC650

1. ¿Tienen alguna integración probada con Teltonika FMC650 (o FMC640/FMM650)? ¿Por BLE, RS232, RS485 o CAN? ¿Con qué firmware del equipo y qué configuración?
2. ¿Su receptor CAN J1939 (TDS200) emite los PGN estándar de neumáticos (65268 «Tire Condition» y relacionados) o identificadores propios? ¿A 250 o 500 kbit/s? ¿Convive con el bus FMS del vehículo?

### Protocolo BLE

3. Revisión vigente del «Truck Bluetooth TPMS Protocol» y lista de modelos y firmwares de sensor que cubre.
4. Tipo de anuncio: ¿ADV_IND, ADV_NONCONN_IND o ADV_SCAN_IND? ¿Legacy de 31 bytes o extendido? ¿PHY?
5. ¿Los datos van en el anuncio o en el scan response? ¿Hace falta conexión GATT para algo (emparejar, configurar umbrales)?
6. Volcado hexadecimal real de un anuncio de sensor de válvula y de uno de banda, con el desglose de estructuras AD, Company ID y desplazamiento de cada campo.
7. ¿La MAC es fija y única por sensor? ¿Hay un ID de sensor dentro del payload? ¿Coincide con el impreso en el sensor?
8. Intervalo de anuncio en marcha, parado y en alarma. ¿Deja de anunciar en reposo? ¿Qué lo despierta?
9. ¿El payload va cifrado u ofuscado? ¿Lleva checksum y contador de secuencia?
10. Unidades, resolución y rangos de presión y temperatura; ¿presión absoluta o relativa?; bits de estado.
11. Potencia de emisión y alcance real en camión, autobús y semirremolque. ¿Ofrecen repetidor o pasarela BLE?

### Protocolo RS232 / RS485 y receptores para pesados

12. Revisión vigente del «Truck TPMS RS232 & RS485 Protocol». ¿El receptor emite solo (push) o hay que sondearlo? En RS485, ¿quién es maestro?
13. Velocidad, paridad y formato (¿8N1?); ¿tramas binarias o ASCII?; longitud máxima de trama; ¿hay cabecera, longitud y checksum?; silencio mínimo entre tramas y máximo entre bytes de una misma trama (el FMC650 corta a los 30 ms).
14. ¿Cada trama lleva una rueda o el vehículo entero? ¿Con qué periodo? ¿Lleva ID de sensor, posición, contador y estado de «sensor perdido»?
15. ¿Existe una versión del receptor RS232/RS485 sin pantalla (caja negra) para integrarla con un localizador? Alimentación, consumo y grado IP.
16. Número máximo de ruedas por receptor y por repetidor; funcionamiento del «smart repeater» y del intercambio de remolque: ¿cómo se identifica el remolque en la trama serie?
17. ¿Los sensores de 433,92 MHz y los Bluetooth son productos distintos o hay sensor dual? ¿Un mismo receptor puede oír ambos?

### Sensores interiores

18. Sensor de banda: diámetros de llanta admitidos, par y procedimiento de montaje, masa, y equilibrado.
19. Vida real de la pila según el intervalo de emisión; ¿es sustituible?
20. Rango de presión (autobús y camión llegan a 9–10 bar) y de temperatura; precisión.
21. Homologaciones: CE/RED, R141 de UNECE si aplica, y certificados disponibles.
22. Procedimiento de alta y sustitución de un sensor (aprendizaje, herramienta, QR) y cómo se asigna la posición de rueda.

### Presupuesto

23. Precio orientativo, para un piloto y para series de 50 y 200 vehículos, de:
    (a) juego de sensores interiores para un autobús de 6 ruedas; (b) ídem
    para un semirremolque de 3 ejes con ruedas simples; (c) receptor con salida
    RS232/RS485 sin pantalla; (d) repetidor si hiciera falta. Plazos de
    entrega y pedido mínimo.

Un saludo,
[Nombre y cargo]
[Empresa · teléfono · correo]

---

## 3. Continental (ContiPressureCheck)

**Asunto:** ContiPressureCheck con localizador Teltonika FMC650 en autobús:
compatibilidad y presupuesto

Buenos días:

Somos Mobilink, plataforma de gestión de neumáticos para flotas de autobuses
y autocares. Queremos recibir en nuestro servidor la presión y la temperatura
de ContiPressureCheck a través de un localizador Teltonika FMC650, que según
la documentación de Teltonika tiene integración con vuestro sistema por CAN.

### Compatibilidad

1. ¿Tenéis validada la integración de ContiPressureCheck con el Teltonika
   FMC650 (o FMC640)? ¿Con qué versión de la centralita (CCU) y de su
   software?
2. ¿A qué bus se conecta el localizador: a un CAN propio de ContiPressureCheck
   (salida de la centralita hacia pantalla o telemática) o al bus FMS del
   vehículo? Nos interesa que el localizador **no transmita** en el bus del
   vehículo.
3. La documentación de Teltonika exige poner su CAN en modo Normal (con ACK)
   para leer ContiPressureCheck. ¿El sistema necesita que el localizador
   confirme las tramas o le envíe alguna petición? ¿Qué mensajes intercambian?
4. Formato de los datos en el bus: ¿PGN estándar de neumáticos (p. ej. 65268)
   o mensajes propios? Velocidad del bus. Documentación disponible para
   integradores.
5. ¿Cómo se identifica la posición de cada rueda y qué pasa al cambiar un
   neumático o un sensor de posición?
6. Datos que entrega por rueda (presión, temperatura, estado del sensor,
   batería, alarmas) y con qué frecuencia, en marcha y parado.
7. Comportamiento con el contacto quitado y consumo en reposo.
8. ¿Hay versión con repetidor o con detección de remolque para semirremolques?

### Hardware y presupuesto

9. Lista de material para un **autobús de 6 ruedas** (2 delanteras y 4
   traseras en gemelas): sensores, centralita, antena o repetidor, pantalla
   (si es opcional), cableado y lo necesario para conectar el localizador.
10. Precio orientativo para un piloto de 1 a 5 autobuses y para series de 50 y
    200, con instalación o sin ella, y plazos.
11. Herramienta de programación y diagnóstico necesaria, y formación del
    instalador.
12. Vida de los sensores y de sus baterías; garantía.

Un saludo,
[Nombre y cargo]
[Empresa · teléfono · correo]
