# Primera conexión real del Teltonika FMC650

Estado a 11 de diciembre de 2026: **el software está listo y probado para
recibir al equipo real, pero el equipo real todavía no ha enviado nada a
Mobilink.** Faltan cuatro autorizaciones y el IMEI (apartado 4). Hasta que
lleguen y se validen paquetes del FMC650 físico, la integración **no está
operativa**.

Equipo: FMC650, firmware **03.00.15 Rev:13**, Configurator 1.7.77.B.FM64_R.111,
configuración 4.39.4.8. SIM Orange España en SIM1 (APN `orangeworld`), TCP,
FOTA WEB habilitado. Alimentado a 24 V.

## 1. Auditoría: qué había y qué se ha aprovechado

| Pieza | Dónde | Qué se ha hecho con ella |
|---|---|---|
| Receptor TCP Teltonika (Codec 8 y 8E, CRC, ACK tras el COMMIT, fragmentación, sin duplicados, paquetes en bruto, límites, métricas, salud) | `server/telematica/` (Fase 1) | **Reutilizado.** Añadido Codec 12 (abajo) |
| Tablas `tel_*` con RLS, particiones y rol `tel_receptor` | `supabase/migrations/telematica/0001–0004` | **Reutilizadas.** Añadida la `0005` (cola de comandos de lectura), aditiva |
| Catálogo AVL oficial del FMC650 (1.265 identificadores) | `server/telematica/catalogo/` | **Reutilizado** para interpretar en el panel |
| Integration Hub: contrato `ITelematicsConnector`, registro de conectores, conectores Movertis y Webfleet | `server/integration-hub/` | **Reutilizado.** Teltonika entra como un conector más (`teltonika`), sin tabla ni servicio nuevos |
| Enlace equipo ↔ vehículo (`integration_mappings`, `system`, `external_code`) y la conciliación de flota | Hub y `server/tyrecontrol/conciliacion/` | **Reutilizado.** El IMEI es el `external_code`; se enlaza con la conciliación de siempre. No se ha creado `tel_asignaciones` |
| Panel de integraciones (solo super-admin) | `src/modules/integraciones/pages/PanelIntegraciones.tsx` | **Ampliado** con la pestaña «📡 Teltonika» |
| VPS de OVHcloud de la pasarela de Accesos (`139.99.44.60`, Ubuntu 26.04, UFW, systemd, Node 24 oficial en `/opt/nodejs`) | `mobilink-access-server/docs/GUIA-VPS.md` | **Propuesto** para alojar el receptor, sin contratar nada. Mismas convenciones de instalación |
| Consulta de solo lectura a producción | `scripts/consulta-prod.sh` | Su rol (`supabase_read_only_user`) se salta RLS: servirá para **verificar yo** la llegada de los paquetes reales sin desplegar nada |
| Kilometraje oficial (`tc_vehiculos.km_actual`) | TyreControl | **No se toca.** El conector no da odómetro (apartado 7) |
| Tacógrafo, TPMS, EBS | Documentación de la Fase 0.1 | Sin cambios en esta fase: no retrasan la primera conexión |

Comprobado hoy en producción, solo lectura: no existe ningún objeto `tel_*`;
hay 726 enlaces de vehículo en `integration_mappings` y ninguno de Teltonika;
`tc_vehiculos` tiene `matricula`, `bastidor`, `tipo_vehiculo_id`,
`numero_unidad` y `empresa_id`, que son los que enseña el panel.

## 2. Lo nuevo de esta fase

### 2.1 Codec 12: comandos de solo lectura

- Codificador y decodificador (`server/telematica/protocolo/codec12.ts`),
  comprobados byte a byte con los cuatro ejemplos oficiales de la wiki
  (`getinfo` y `getio`, comando y respuesta), CRC incluido.
- Lista blanca: `getver`, `getinfo`, `getstatus`, `getgps`, `getgnss`,
  `getio`, `getimeiccid`, `getcfgtime`, `getlimits`, `odoget`,
  `readio <id>` y `getparam <id>`. **Fuera**: todo lo que cambia el equipo
  (`setparam`, `setdigout`, `cpureset`, `flush`, `odoset`…), las acciones
  (`getrecord`, `web_connect`) y **todo lo del CAN, tacógrafo y K-Line**
  (`can_info`, `scanfms`, `tachocheck`, `lvcan*`…), aunque la tabla oficial
  diga que solo leen. La lista se comprueba en tres sitios: API, receptor y un
  `CHECK` de la base.
- El receptor **no manda nada** salvo con `TEL_COMANDOS=1`, que está apagado
  por defecto. Con él, manda uno a la vez y solo después de confirmar algún
  paquete AVL en esa conexión. Casa la respuesta con su comando; sin respuesta
  queda en `sin_respuesta` y no se reenvía.
- Uso previsto: leer `getver` del equipo real para confirmar el firmware sin
  ir al vehículo. Se activará solo si lo autorizas.

### 2.2 Conector `teltonika` del Integration Hub

`server/integration-hub/connectors/telematics/teltonika/TeltonikaConnector.ts`.
Lee las tablas `tel_*` y las traduce a `VehicleTelemetry`: lista de equipos,
lectura actual, histórico, lectura más cercana a un instante (sin
interpolar) y posiciones de flota.

- **Aislamiento**: solo los equipos con `empresa_id` igual al tenant, que no
  son simulados y que no están de baja.
- **Sin odómetro ni combustible**: los servicios de kilometraje del Hub solo
  usan lecturas con `odometerKm`, así que nada de Teltonika puede llegar a
  `km_actual`. Los valores siguen en crudo (`raw.io`) para el estudio en
  paralelo.
- No hace nada mientras nadie lo habilite para una empresa en «Conectores».

### 2.3 Panel de diagnóstico

Pestaña «📡 Teltonika» del panel de integraciones, sobre
`/api/v1/admin/telematics/teltonika/*` (`server/integration-hub/api/teltonika.ts`).
Hereda el guard del Hub: **solo super-admin**.

- Equipos: IMEI, vehículo enlazado (matrícula, tipo, unidad, bastidor),
  estado, en línea o no (conexión abierta o contacto en los últimos 20 min),
  último contacto, último registro, posición, satélites, velocidad, registros
  e IP de origen.
- Detalle: último registro con cada elemento AVL **crudo y convertido**, su
  unidad, si la conversión está revisada y los avisos. Identificadores que
  manda el equipo, con los que no están en el catálogo resaltados. Paquetes
  con su **hex original**, decodificado con el mismo código que el receptor
  (filtro «solo errores»). Histórico de conexiones con motivo de cierre.
  Comandos de lectura.
- Con «Todas las empresas»: equipos sin empresa y conexiones rechazadas de
  IMEI desconocidos.
- Escrituras, todas reversibles: alta de IMEI (con dígito de control; queda
  en `alta`, sin poder conectar), cambio de estado, de empresa (solo desde
  «todas») y de firmware anotado, y pedir o cancelar un comando de lectura.
  Cada cambio deja quién y cuándo en las notas del equipo. No se borra nada.

### 2.4 Despliegue en el VPS

`server/telematica/despliegue/vps/`: servicio systemd endurecido (usuario
propio `mobilink-tel`, sin escritura en disco, 512 MB como máximo),
`instalar.sh` (comprueba la huella del paquete, versiones fijadas a commit,
deja la anterior para volver, **no arranca ni abre puertos**),
`cortafuegos.sh` (sin argumentos solo enseña el plan) y la plantilla de
variables sin secretos.

La CI publica el paquete probado (`receptor.mjs`, su SHA-256 y el commit)
como artefacto de la ejecución de «Tests Telemática».

Ensayado en el contenedor de desarrollo: instalación dos veces, arranque como
`mobilink-tel`, 80 registros recibidos del simulador, reenvío sin duplicar y
parada limpia. **Con simulador: no cuenta como prueba del equipo real.**

## 3. Dónde vive el receptor

### 3.1 Render no sirve (comprobado de nuevo hoy)

Los servicios web de Render solo reciben HTTP/HTTPS por un único puerto. La
petición de puertos TCP públicos sigue abierta en su tablero de sugerencias y
no hay anuncio de que haya cambiado. Los servicios de la cuenta, vistos por la
API (solo lectura): `mobilink` (Standard, Frankfurt), `mobilink-staging`
(gratuito) y `sea-tarragona-dev` (suspendido). Ninguno puede recibir al FMC650.

### 3.2 Comparativa

Precios consultados hoy; los de Hetzner salen de fuentes secundarias porque su
página oficial no cargó.

| | VPS OVH existente | Fly.io | Hetzner CX23 | DigitalOcean 1 GB | Railway |
|---|---|---|---|---|---|
| TCP público | Sí (abrir 5027 en UFW) | Sí, con IPv4 dedicada | Sí | Sí | Sí, por su proxy TCP (puerto asignado por ellos; no verificado en esta sesión) |
| Coste al mes | **0 € más** | 2 $ la IPv4 + la máquina | unos 6 € con IPv4, y con poca disponibilidad | 6 $ | 5 $ del plan + uso |
| Contratar algo | **No** | Sí (cuenta y tarjeta) | Sí | Sí | Sí |
| Estabilidad | Un solo VPS, compartido con Accesos | Alta; reinicio y traslado automáticos | Un VPS | Un VPS | Gestionado |
| Seguridad | La controlamos: UFW y systemd endurecido; parches a nuestro cargo | La plataforma aísla la máquina; Docker ya preparado | Como el VPS | Como el VPS | Gestionado |
| Mantenimiento | El que ya tiene el VPS | Bajo | Como el VPS | Como el VPS | Bajo |
| Escalar | Vertical, o un segundo VPS | Horizontal con anycast | Añadir VPS y balanceador | Igual | Por uso |

### 3.3 Recomendación

**El VPS de OVH que ya existe**, para la primera conexión y el piloto: no hay
que contratar nada, Node 24 ya está instalado, tiene IP fija y ya se administra
con el mismo método. Lo que hay que aceptar:

- **El VPS está en Singapur** (`mobilink-access-server/docs/LATENCIA.md`).
  Esto se omitió en la primera versión de esta comparativa y se corrigió el
  12/12/2026. Tiene dos consecuencias:
  - **Protección de datos**: las posiciones de los vehículos pasarían por un
    país sin decisión de adecuación de la UE. Para el piloto, con un equipo en
    banco y sin conductor, el impacto es mínimo. **Para clientes, el receptor
    tiene que estar en la UE** (lo mismo que propone `MIGRACION-UE.md` para
    Accesos).
  - **Latencia**: hay dos travesías intercontinentales por paquete, del equipo
    al VPS y del VPS a Supabase (Irlanda). El ACK tardará del orden de un
    segundo, muy por debajo de los 30 s que espera el equipo. Es suficiente
    para el piloto y no lo es para una flota.
- Comparte máquina con la pasarela de Accesos (puertas en producción). El
  receptor corre con su usuario, con tope de memoria y de procesos, sin
  escribir en disco y en otro puerto. Antes de instalar hay que mirar los
  recursos. Revisados el 12/12/2026: 4 CPU, 7,6 GiB de RAM (7,0 libres),
  69 GB de disco libres, carga 0,08; Accesos usa 60 MB y no se ha reiniciado
  nunca.
- El 5027 queda abierto a todo Internet: los FMC650 salen por la red móvil con
  IP dinámica y no hay lista de orígenes posible. Defensa: solo IMEI
  autorizados, límites por IP, por tamaño y por caudal.
- **Sin TLS en este firmware** (exige 03.01.00.Rev.09): los datos viajan sin
  cifrar entre el equipo y el VPS. Para la prueba con un equipo es aceptable;
  para la flota, no. Actualizar el firmware necesita tu autorización.

Cuando haga falta alta disponibilidad o pase de unos 1.000 equipos, el paso
natural es Fly.io (la imagen Docker ya está probada en la CI) o un segundo VPS
detrás de un balanceador TCP.

## 4. Lo que necesito que autorices

Cada bloque es independiente, va en este orden y tiene su vuelta atrás.

| # | Qué | Quién lo hace | Efecto en clientes | Vuelta atrás |
|---|---|---|---|---|
| **A** | Pegar las migraciones `0001` a `0005` en el SQL Editor de Supabase (producción) | Tú | Ninguno: solo crea tablas `tel_*`, funciones `tel_*` y el rol sin login `tel_receptor`. No altera ninguna tabla existente; solo añade una clave ajena de `tel_dispositivos` hacia `tc_empresas` | Borrar las tablas y funciones `tel_*` y el rol (DESPLIEGUE.md §4.6) |
| **B** | Crear el usuario del receptor: `create role tel_receptor_produccion login password '…' in role tel_receptor;`. La contraseña la generas tú y **no pasa por el chat** | Tú | Ninguno | `drop role tel_receptor_produccion` |
| **C** | Instalar y arrancar el receptor en el VPS y abrir el **5027/tcp** en UFW | Tú, por SSH (yo no tengo acceso) | Ninguno sobre Accesos si se respetan los topes; hay que mirar antes los recursos | `systemctl disable --now mobilink-telematica` y `ufw delete limit 5027/tcp` |
| **D** | Merge a `main` de esta rama, que despliega en Render el conector y la pestaña | PR y merge | Ninguno visible: la pestaña es solo de super-admin y el conector no se activa solo | Revertir el merge |

Además necesito el **IMEI** del FMC650 (15 dígitos, está en la etiqueta y en
la pestaña Status del Configurator) para darlo de alta y autorizarlo. Con A y B
hechos, lo doy de alta yo con una instrucción SQL que te paso para pegar (o
desde el panel si D ya está), en estado `autorizado`, **sin empresa** y marcado
como equipo real, no simulado.

Sin D se puede recibir y validar igual: verifico la llegada con la consulta de
solo lectura a producción. D solo hace falta para **verlo en Mobilink**.

Los pasos de C, en el VPS (detalle en `server/telematica/despliegue/vps/instalar.sh`):

```bash
# 1. Paquete: el artefacto «receptor-telematica-<commit>» de la ejecución de
#    «Tests Telemática» del commit autorizado, descargado en Windows y copiado:
#      scp receptor-telematica-<commit>.zip ubuntu@139.99.44.60:/tmp/
unzip /tmp/receptor-telematica-<commit>.zip -d /tmp/receptor-paquete
# 2. Scripts de despliegue: del mismo commit (git archive o el clon parcial de la pasarela).
sudo PAQUETE=/tmp/receptor-paquete bash <ruta>/server/telematica/despliegue/vps/instalar.sh
# 3. Rellenar /etc/mobilink-telematica/receptor.env y la CA de Supabase
#    (/etc/mobilink-telematica/supabase-ca.pem, 0640 root:mobilink-tel).
sudo systemctl start mobilink-telematica
curl -s http://127.0.0.1:9090/salud            # "estado":"ok","esquema":5
sudo bash <ruta>/server/telematica/despliegue/vps/cortafuegos.sh            # plan
sudo bash <ruta>/server/telematica/despliegue/vps/cortafuegos.sh --aplicar
```

## 5. Dominio y puerto

| | Valor |
|---|---|
| Dominio (Server #1 Domain) | **`139.99.44.60`**, la IP fija del VPS. Se usa la IP para no tocar el DNS; un subdominio propio queda para después, con tu autorización |
| Puerto | **`5027`** |
| Protocolo | TCP |

**Hoy ese puerto no escucha**: es la dirección real del VPS, pero el receptor
no estará en marcha hasta el bloque C. No configures el equipo hasta que te
confirme que `/salud` responde y que el puerto está abierto. Si lo configuras
antes, no pasa nada: el equipo guarda los registros en su memoria y reintenta.

## 6. Configuración del FMC650 en el Configurator

Para el firmware **03.00.15 Rev:13**. Los números de parámetro son los de la
lista oficial y solo sirven de referencia: en el Configurator se cambia el
campo por su nombre. **Si un campo no aparece en tu versión, no lo busques:
anótalo y sigue.** Antes de tocar nada: «Save to file» con la configuración
actual, como copia para volver atrás.

### GPRS

| Campo | Parámetro | Valor | Nota |
|---|---|---|---|
| SIM1 APN / usuario / contraseña / autenticación | 2001–2003 | `orangeworld` / `orange` / `orange` / PAP | Ya está así. Son los valores públicos de Orange |
| Server #1 · Domain | 2004 | `139.99.44.60` | |
| Server #1 · Port | 2005 | `5027` | |
| Server #1 · Protocol | 2006 | TCP | |
| Server #1 · TLS Encryption | 2020 | None | Este firmware no tiene TLS |
| Server #2 (Backup) | 2007–2009 | Desactivado | Como está |
| Records · Open Link Timeout | 1000 | 300 s | Mantiene la conexión 5 min tras enviar |
| Records · Response Timeout | 1001 | 30 s | De fábrica |
| Ping mode | 1007 | `0xFF`, si aparece | Si no aparece, no se toca |

### System

| Campo | Parámetro | Valor | Nota |
|---|---|---|---|
| Data Protocol | 113 | **Codec 8 Extended** | Lo necesitan los identificadores de más de 255 |
| Sleep Mode | 102 | **Disable** durante las pruebas | Un sueño profundo cierra la conexión y parecería un fallo. Con 24 V fijos el consumo no preocupa. Se revisa después |
| Ignition Source | 101 | **No tocar** | Primero se mira en Status si «Ignition» cambia al girar la llave. Si no, se decide según el cableado |
| Static Navigation, Movement Source, GNSS | 106, 100… | **No tocar** | De fábrica |

### Data Acquisition: valores de prueba, temporales

Para la red propia, la itinerancia y la desconocida, los mismos valores:

| Modo | Min Period | Send Period | Min Saved Records | Resto |
|---|---|---|---|---|
| On Stop (parado) | **300 s** | **60 s** | 1 | De fábrica |
| Moving (en marcha) | **30 s** | **60 s** | 1 | Distancia y ángulo de fábrica |

Con esto, parado, llega un registro cada 5 minutos y se envía en menos de 1
minuto: la primera prueba no tiene que esperar 15 minutos. Tras validar se
vuelve a la propuesta del manual (parado cada 15 min, envío cada 120 s).

### I/O: activar con prioridad **Low** (entra en cada registro)

| AVL | Nombre oficial | Para qué en la prueba |
|---|---|---|
| 239 | Ignition | Contacto |
| 240 | Movement | Movimiento |
| 21 | GSM Signal | Cobertura (0–5) |
| 22 | Data Mode | Red propia o itinerancia |
| 241 | Active GSM Operator | Operador (Orange: debe ser 21403) |
| 71 | GNSS Status | Estado del GNSS |
| 181, 182 | GNSS PDOP, GNSS HDOP | Calidad de la posición |
| 24 | Speed | Contraste con la velocidad del registro |
| 66 | External Voltage | Alimentación (debe rondar 24–28 V) |
| 67, 68 | Battery Voltage, Battery Current | Batería interna |
| 200 | Sleep Mode | Confirmar que no duerme |
| 1 | Digital Input 1 | Entrada digital |
| 179 | Digital Output 1 | Salida digital (solo se lee; no se acciona) |
| 199, 216 | Trip Odometer, Total Odometer | Odómetro **del equipo**. Solo se guarda; no sustituye al oficial |

Los que ya estén activos se dejan como están. Al 239 y al 240 no se les cambia
el operando: de fábrica ya generan un registro al cambiar.

### Lo que NO se toca

- **CAN, FMS, tacógrafo, K-Line, ContiPressureCheck, TrailerCAN**: nada. Si
  hay algún cable al CAN del vehículo, el modo de CAN1 y CAN2 debe ser
  **Silent** (206 y 208 = 0, solo escucha); en caso de duda, desconectado.
  Ningún «Manual CAN Command».
- **Firmware**: no se actualiza. FOTA WEB puede seguir habilitado, pero sin
  crear ninguna tarea de actualización en la plataforma de Teltonika.
- Salidas digitales, SMS, llamadas, seguridad: como están.

Después: «Save to device» y otra vez «Save to file», con la fecha. El `.cfg`
lleva datos de la SIM: no lo subas al chat ni a GitHub.

## 7. Validación con el equipo real

Lo que se comprueba y quién. «Yo» = con la consulta de solo lectura a
producción, sin desplegar nada.

| # | Comprobación | Quién | Criterio |
|---|---|---|---|
| 1 | El equipo conecta | Tú, en Configurator → Status | GPRS conectado; registros enviados al servidor, subiendo |
| 2 | El receptor lo acepta | Yo | Fila en `tel_conexiones` con el IMEI y `resultado = 'aceptada'`; IP de Orange |
| 3 | Llegan paquetes y se confirman | Yo | `tel_paquetes` con `codec = 142` (0x8E), `resultado = 'aceptado'` y `ack_registros = registros` |
| 4 | Se guardan los registros | Yo | `tel_registros` del equipo con las horas del equipo en orden; ningún registro malformado ni con CRC incorrecto |
| 5 | Posición plausible | Tú me dices dónde está el vehículo | Lat/lon a menos de unos 50 m del sitio, satélites ≥ 4 a cielo abierto |
| 6 | E/S plausibles | Yo y tú | 66 entre 24.000 y 28.800 (mV); 21 entre 1 y 5; 241 = 21403; 239 cambia al girar la llave |
| 7 | Sin duplicados en una reconexión | Tú reinicias el equipo desde Configurator; yo compruebo | Conexión nueva; los registros reenviados no se duplican (`registros_nuevos` menor que `registros`) |
| 8 | Sin cobertura | Más adelante, **sin desconectar antenas**: en un garaje o sótano | Al volver, el equipo descarga lo atrasado y llega en orden |
| 9 | Identificadores | Yo | Lista de los AVL que manda de verdad y los que no están en el catálogo |
| 10 | Verlo en Mobilink | Tú, con D desplegado | La pestaña «📡 Teltonika» enseña el equipo «en línea», su último registro con valores crudos y convertidos, y el hex de los paquetes |
| 11 | Firmware por comando (opcional) | Con tu autorización para `TEL_COMANDOS=1` | `getver` responde y coincide con 03.00.15 Rev:13 |

La consulta que usaré en los pasos 2 a 4 y 6 (solo lectura):

```sql
select d.imei, d.estado, c.abierta_en, c.resultado, c.motivo_cierre, host(c.ip_remota) ip,
       c.paquetes, c.registros, c.registros_nuevos
  from tel_dispositivos d join tel_conexiones c on c.dispositivo_id = d.id
 where d.imei = '<IMEI>' order by c.abierta_en desc limit 10;
```

Solo con los pasos 1 a 7 en verde se podrá decir que el FMC650 **comunica
con Mobilink**. Cada valor convertido seguirá marcado como «no validado con
hardware» hasta compararlo con la realidad, elemento a elemento.

## 8. Riesgos

| Riesgo | Probabilidad | Qué se hace |
|---|---|---|
| Datos sin cifrar entre el equipo y el VPS (firmware sin TLS) | Cierta | Aceptable para un equipo de prueba. Antes de la flota: firmware ≥ 03.01.00.Rev.09 y TLS (ya probado en el receptor), con tu autorización |
| Suplantación de IMEI (el IMEI no es un secreto) | Baja | Solo se aceptan IMEI autorizados; la conexión sustituida queda registrada; la IP de origen se ve en el panel. TLS con certificado de cliente cuando el firmware lo permita |
| El VPS de Accesos se queda sin memoria | Baja | `MemoryMax=512M` y `TasksMax`; mirar los recursos antes |
| Un parámetro de la tabla no existe en 03.00.15 | Media | Se salta y se anota; no se actualiza el firmware para eso |
| Consumo de datos de la SIM durante la prueba | Baja | Unos 15 MB al mes con estos periodos (cálculo, no medida); se mide con `getlimits` |
| Una conversión del catálogo no cuadra con el equipo real | Media | El panel enseña el crudo al lado; se corrige el catálogo con la evidencia |
| La IP del VPS cambia | Muy baja | Con un subdominio propio desaparece; necesita tu autorización para el DNS |

## 9. Escalabilidad y costes

Base: lo **medido** en la Fase 0.1 con el perfil básico, unos **32 MB por
vehículo y mes** en la base (26 MB de registros e índices y 6 MB de paquetes
en bruto). Retención supuesta: bruto 90 días y registros 12 meses, **que no
está aprobada**. Tráfico de entrada **calculado**, no medido: unos 15 MB por
vehículo y mes. Registros cada 30 s en marcha.

| Equipos | Registros/s en pico | Tráfico de entrada al mes | Base en régimen (12 meses) | Receptor | Base de datos | Coste de infraestructura nuevo al mes, orden de magnitud |
|---|---|---|---|---|---|---|
| 1 | 0,03 | 15 MB | 0,3 GB | VPS existente | Supabase actual | 0 € |
| 100 | 3 | 1,5 GB | 33 GB | VPS existente | Supabase actual; disco por encima de los 8 GB incluidos | 3 a 5 $ (disco) |
| 500 | 17 | 7,5 GB | 165 GB | VPS existente o un segundo por redundancia | Supabase; probablemente más cómputo | 25 a 80 $ |
| 1.000 | 33 | 15 GB | 330 GB | 2 receptores (alta disponibilidad) | Supabase con cómputo Large (110 $) y disco | 150 a 200 $ |
| 5.000 | 167 | 75 GB | 1,6 TB | 2 o 3 receptores tras un balanceador TCP | Series temporales fuera de Supabase: PostgreSQL dedicado con compresión y resumen del histórico | 400 a 800 $ |
| 10.000 | 333 | 150 GB | 3,3 TB | 4 receptores | Igual, en clúster; histórico antiguo en almacenamiento de objetos | 1.000 a 1.500 $ |

- El límite no lo pone el receptor (un proceso Node mantiene miles de
  conexiones casi sin coste), sino **la escritura y el disco de la base**.
- La **retención** es la palanca: con 6 meses a resolución completa y un
  resumen diario después, el disco se reduce más o menos a la mitad.
- La **SIM** cuesta más que la infraestructura en todos los escalones: de 1 a
  3 € por vehículo y mes, frente a céntimos (Fase 0, apartado de costes).
- Mantenimiento: hasta unos cientos de equipos, el del VPS que ya existe. A
  partir de 1.000, hay que vigilar de verdad (alertas sobre `/metricas`,
  particiones, copias).

## 10. Ficheros de esta fase

Nuevos:

- `server/telematica/protocolo/codec12.ts`, `codec12.test.ts`
- `supabase/migrations/telematica/0005_comandos_de_lectura.sql`
- `server/telematica/diagnostico/consultas.ts`
- `server/telematica/despliegue/vps/` (servicio, `instalar.sh`, `cortafuegos.sh`, plantilla)
- `server/integration-hub/connectors/telematics/teltonika/TeltonikaConnector.ts` y su prueba de integración
- `server/integration-hub/api/teltonika.ts`
- `src/modules/integraciones/pages/PestanaTeltonika.tsx`
- `docs/telematica/PRIMERA_CONEXION_REAL.md` (este)

Modificados:

- Receptor: `servidor.ts`, `almacen.ts` y `config.ts` (comandos, CA en fichero), y sus pruebas
- `server/telematica/esquema.ts`: exige la migración 5
- `server/telematica/protocolo/vectoresOficiales.ts`: tres ejemplos oficiales más
- `server/integration-hub/connectors/ConnectorRegistry.ts`: registra `teltonika`
- `server/integration-hub/api/router.ts`: monta la API del panel
- `src/modules/integraciones/pages/PanelIntegraciones.tsx`: pestaña y ficha del conector
- `.github/workflows/tests-telematica.yml`: publica el paquete probado
- Documentación: `README.md`, `DESPLIEGUE.md`, `PROTOCOLO_TCP.md`, `SEGURIDAD.md` y `PENDIENTES.md`

## 11. Qué está verificado y qué no

Verificado, **con simulador o datos de prueba**:

- Codec 12, con los cuatro ejemplos oficiales.
- Cola de comandos: envío tras el primer ACK, uno a uno, respuesta casada, caducados, sin respuesta, `CHECK` de la base.
- Conector y API: aislamiento entre empresas, sin odómetro, posición 0,0 descartada, hex y decodificado, identificadores fuera del catálogo.
- Instalación en un Linux con el paquete de la CI y arranque como usuario de servicio.
- 904 pruebas en verde de Hub, Telemática y conciliación de TyreControl.

**No verificado**:

- Nada con el FMC650 real: conexión, paquetes, valores, identificadores.
- Que los parámetros de la tabla existan en 03.00.15 Rev:13.
- Los recursos del VPS y la convivencia con la pasarela de Accesos.
- La pestaña del panel, que no se ha visto en un navegador, aunque compila y la prueba su API.
- La conexión del receptor a Supabase por el pooler con verificación de la CA, que solo se puede probar con el bloque B hecho.
