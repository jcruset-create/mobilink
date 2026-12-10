# Manual del panel: Control de accesos

Para el personal de Mobilink. Se entra por el menú **Control de accesos → Puertas y dispositivos**.

## Distintivos

| Distintivo | Qué quiere decir |
|---|---|
| **SIMULACIÓN** | La pasarela no habla con ningún equipo físico. Todo se registra, pero nada se mueve |
| **REAL** | Las órdenes llegan al RUT241 |
| **LABORATORIO** | El equipo aún no está conectado a una puerta. Los clientes no lo ven ni pueden abrir, sus teléfonos no se mandan al router y la sincronización automática no le escribe. El personal puede probar, abrir y sincronizar a mano |
| **PRODUCCIÓN** | En servicio para clientes |
| En línea / Sin conexión / Sin comprobar | Lo que se sabe de la última comunicación con el equipo |
| Latencia (ms) | Tiempo completo de la última prueba o apertura. Verde por debajo de 1,5 s, ámbar por debajo de 4 s, rojo a partir de 4 s |

## La tarjeta de cada dispositivo

| Línea | Qué es |
|---|---|
| Estado actual | En línea / Sin conexión / Sin comprobar: lo que dijo la **última** comunicación |
| Última comprobación correcta | Cuándo contestó bien por última vez |
| Pasarela | Si la pasarela del VPS contesta ahora. Si no se ha podido consultar su registro, sale en ámbar «registro no consultado» con el **último registro conocido marcado como antiguo**. Solo cuando el registro se ha consultado de verdad se dice «la pasarela no tiene este dispositivo» |
| Etapa en la pasarela | Si la pasarela dice LABORATORIO y Mobilink PRODUCCIÓN (o al revés), aviso de discrepancia: manda la más restrictiva |
| Incidencias activas | Las abiertas de este equipo (detalle en «Incidencias») |
| Última apertura | Hora, **modo con el que se ejecutó** (SIMULACIÓN/REAL), fase y latencia. Es el modo guardado con la operación, no el de la página |
| Error actual / Último error (resuelto) | En rojo solo si sigue fallando. Si el equipo contestó bien después, el último error se ve en gris como «resuelto» |

«Probar conexión» dice **qué capa** falla y si es seguro o probable:

| Capa | Quiere decir |
|---|---|
| Cloudflare Access | El token de servicio de Render no vale o falta. La orden no salió |
| Túnel de Cloudflare | `cloudflared` parado o sin red en el VPS |
| Pasarela | El túnel funciona pero el servicio del VPS no contesta (o no se llega). **No es el router** |
| Firma | El secreto de Render y el del VPS no coinciden |
| Registro de la pasarela | La pasarela no tiene ese dispositivo o esa puerta |
| VPN / router | La pasarela contesta y dice que el **router** no |
| TLS del router | El certificado del router cambió o no se puede verificar |
| Autenticación / API de RutOS | Usuario del router o respuesta inesperada del firmware |

## Abrir una puerta (apertura administrativa)

Pulsa **ABRIR PUERTA**, pon un motivo si quieres y confirma. Queda registrado con tu nombre, la hora, el motivo, el **modo** con que se ejecutó y la respuesta del equipo. El botón no deja mandar una segunda orden mientras la primera está en curso.

| Mensaje | Qué ha pasado |
|---|---|
| **[REAL] Orden de apertura confirmada por el dispositivo. Impulso confirmado. Apertura física no verificada** | El equipo confirmó que activó la salida. **No hay sensor**: no se sabe si la puerta se ha movido |
| **[SIMULACIÓN] … No se ha generado ningún impulso eléctrico real** | La pasarela estaba en simulación **al ejecutar esa orden**. Nada se ha movido |
| **[MODO DESCONOCIDO]** | La pasarela no dijo el modo. Se trata como no verificable |
| **La orden NO ha salido** | No se llegó a mandar (pasarela, túnel o VPN). No se ha activado nada |
| **El equipo aceptó la orden pero NO confirmó el impulso** | Puede haberse activado o no. Comprueba antes de volver a pulsar |
| **Sin respuesta del equipo / se interrumpió** | Puede haber llegado o no. **No se repite sola**: comprueba antes de volver a pulsar |
| **Acceso denegado · Otra orden en curso en la puerta** | Otra persona (o tú) acaba de mandar una orden a esa puerta y aún no hay resultado |
| **Acceso denegado · La orden anterior no tiene resultado confirmado** | Una orden anterior a esa puerta quedó incierta (ver abajo). No se manda otra hasta aclararla |

### Órdenes con resultado incierto

Cuando una orden queda **sin respuesta, interrumpida o sin confirmar el impulso**, no se sabe si la puerta recibió el impulso. Mientras no se aclare, **esa puerta no admite otra orden**, ni de clientes ni del personal: una nueva pulsación podría dar un segundo impulso sin saber qué pasó con el primero.

Se aclara de dos maneras. **Ninguna reenvía la orden:**

1. **Sola, al volver a pulsar.** Antes de decidir, Mobilink pregunta a la pasarela, sin ejecutar nada, qué pasó con esa orden. Si la pasarela sabe que el impulso **se confirmó** o que **no salió**, queda aclarada y se manda la orden nueva.
2. **A mano.** En **Incidencias**, la fila «Apertura sin confirmar» tiene el botón **He comprobado la puerta**. Compruébala en persona, escribe qué has visto (obligatorio) y confirma. Queda registrado con tu nombre en la auditoría. No se manda nada al equipo; solo se vuelve a permitir abrir.

Solo cuentan las órdenes de las **últimas 24 horas**. Una más antigua sigue en el historial de incidencias, pero ya no bloquea la puerta.

Si la red falla al pulsar, el botón pasa a **REINTENTAR**. El reintento manda **la misma solicitud**: aunque la primera hubiera llegado, la puerta no se abre dos veces, y el resultado que se enseña (con su modo) es el de la primera.

## Pasar un dispositivo a producción

Hazlo **solo** cuando el equipo esté conectado a la puerta y probado (ver la [lista de comprobaciones](CHECKLIST-PRODUCCION.md), escalón 3).

1. En el dispositivo, pulsa Editar.
2. Cambia la Etapa a «Producción».
3. Guarda. El panel pide confirmación.
4. En el VPS, quien lo administra pone también `"etapa": "produccion"` en el registro de la pasarela y la reinicia. Es una segunda llave: mientras el VPS diga «laboratorio», la pasarela rechaza las aperturas de clientes («El dispositivo está en laboratorio en la pasarela»), aunque el panel diga producción.

Queda auditado. A partir de ese momento se mandan al router los teléfonos de los clientes. Un dispositivo **sin etapa conocida** se trata como LABORATORIO (solo abre el personal). Para volver a laboratorio (por una avería o una obra), se hace igual: los clientes dejan de poder abrir desde la app al momento.

## Incidencias

La pestaña **Incidencias** reúne lo que necesita atención **ahora**, por gravedad:

| Incidencia | Qué hacer |
|---|---|
| Dispositivo desconectado | Mira la capa que dice «Probar conexión». Las llamadas al router siguen abriendo con los teléfonos ya autorizados |
| Sincronización fallida o en revisión manual | Abrir «Gestionar teléfonos» → «Sincronizar (ver plan)», revisar y confirmar |
| Teléfono pendiente de retirar del equipo | **Seguridad:** alguien dado de baja todavía abre llamando. Sincronizar cuanto antes |
| Teléfonos del equipo sin registrar | Números del router que Mobilink no conoce. Clasificarlos como protegidos o importados en «Gestionar teléfonos». No se borran solos |
| Apertura fallida o sin confirmar | Revisar el equipo. Si fue de un cliente, puede haberse quedado fuera. Si la fila dice que **bloquea la puerta**, comprobar la puerta y pulsar **He comprobado la puerta** (ver «Órdenes con resultado incierto») |

Debajo está el **historial**: cada episodio con su inicio, su recuperación, la duración, cuántas veces se repitió, la capa y la referencia de la operación. Se filtra por estado (activas/resueltas), gravedad y fechas. Un episodio no se borra al recuperarse: queda «resuelto». Solo se ve lo de tu empresa.

## Teléfonos

En **Gestionar teléfonos**:

- **Protegidos:** los accesos administrativos que ya tenía el router. Nunca se quitan.
- **Importados:** estaban en el router y nadie los ha clasificado. Se conservan.
- **Calculados:** los de los contratos, autorizados y accesos temporales vigentes. Se añaden y se quitan solos **solo en producción**. En laboratorio, dar de alta o importar un número **no** escribe en el router.

### Sincronizar a mano: vista previa y confirmación

«Sincronizar (ver plan)» enseña **antes de escribir nada**: lista actual del router (y cuándo se leyó), protegidos, importados, a añadir, a quitar, los que se quedan y los desconocidos (se conservan). Con avisos si:

- la lista del router no se ha leído o la lectura tiene más de 24 h;
- se quitarían 5 números o más (**bajas masivas**) o se vaciaría la lista de Mobilink;
- hay números desconocidos;
- el equipo está en laboratorio.

Si hay bajas, hay que marcar la casilla de confirmación. Lo que se confirma es **ese** plan: si algo cambia entre la vista previa y la confirmación, se rechaza y hay que volver a revisarlo. La cola automática **nunca** aplica unas bajas masivas: deja el dispositivo en «revisión manual» con una incidencia.

Dar de baja un número no lo quita del router salvo que se pida expresamente. Ni así se quita si un contrato o acceso vigente lo justifica.

### Números cortos corporativos

Un número corto (de 3 a 8 cifras, por ejemplo una extensión de centralita de 5 cifras) se registra como **protegido** marcando «Número corto verificado». Nunca es el acceso de un cliente.

La pasarela solo admite los cortos que el registro del VPS declara para ese equipo (`numerosCortos`, por ejemplo `{"cifras": [5]}`). Si en Mobilink se registra un corto de otra longitud, la sincronización de ese dispositivo **se para** y el error lo dice («este dispositivo sólo admite números cortos de 5 cifras»). Hasta que se corrija no se aplica ningún cambio, tampoco las bajas, así que hay que corregirlo enseguida: darlo de baja en Mobilink si está mal escrito, o pedir que se declare esa longitud en el VPS si es correcto.

Una baja quita el número aunque el router lo tenga apuntado de otra forma (con `+34`, con `0034` o sin prefijo). Un número protegido está protegido en cualquiera de sus formas.
