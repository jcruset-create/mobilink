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

## Abrir una puerta (apertura administrativa)

Pulsa **ABRIR PUERTA**, pon un motivo si quieres y confirma. Queda registrado con tu nombre, la hora, el motivo y la respuesta del equipo.

| Mensaje | Qué ha pasado |
|---|---|
| **Orden enviada correctamente** | El equipo confirmó que activó la salida. **No hay sensor**: no se sabe si la puerta se ha movido |
| **Error de comunicación** | El equipo rechazó la orden, o no contestó. Si no contestó, o se cortó la conexión a medias, **puede haber llegado o no**. No se repite sola: comprueba antes de volver a pulsar |
| **Dispositivo desconectado** | No se llegó a mandar: VPN, pasarela o router sin conexión |
| **Acceso denegado** | Hay otra orden en curso para esa puerta, o un límite |

Si la red falla al pulsar, el botón pasa a **REINTENTAR**. El reintento manda **la misma solicitud**: aunque la primera hubiera llegado, la puerta no se abre dos veces.

## Pasar un dispositivo a producción

Hazlo **solo** cuando el equipo esté conectado a la puerta y probado (ver la [lista de comprobaciones](CHECKLIST-PRODUCCION.md), escalón 3).

1. En el dispositivo, pulsa Editar.
2. Cambia la Etapa a «Producción».
3. Guarda. El panel pide confirmación.
4. En el VPS, quien lo administra pone también `"etapa": "produccion"` en el registro de la pasarela y la reinicia. Es una segunda llave: mientras el VPS diga «laboratorio», la pasarela rechaza las aperturas de clientes («El dispositivo está en laboratorio en la pasarela»), aunque el panel diga producción.

Queda auditado. A partir de ese momento se mandan al router los teléfonos de los clientes. Para volver a laboratorio (por una avería o una obra), se hace igual: los clientes dejan de poder abrir desde la app al momento.

## Incidencias

La pestaña **Incidencias** reúne lo que necesita atención, por gravedad:

| Incidencia | Qué hacer |
|---|---|
| Dispositivo desconectado | Comprobar VPN, pasarela y router. Las llamadas al router siguen abriendo con los teléfonos ya autorizados |
| Sincronización fallida o en revisión manual | Abrir «Gestionar teléfonos», ver el error y pulsar «Sincronizar» |
| Teléfono pendiente de retirar del equipo | **Seguridad:** alguien dado de baja todavía abre llamando. Sincronizar cuanto antes |
| Teléfonos del equipo sin registrar | Números del router que Mobilink no conoce. Clasificarlos como protegidos o importados en «Gestionar teléfonos». No se borran solos |
| Apertura fallida o sin confirmar | Revisar el equipo. Si fue de un cliente, puede haberse quedado fuera |

## Teléfonos

En **Gestionar teléfonos**:

- **Protegidos:** los accesos administrativos que ya tenía el router. Nunca se quitan.
- **Importados:** estaban en el router y nadie los ha clasificado. Se conservan.
- **Calculados:** los de los contratos, autorizados y accesos temporales vigentes. Se añaden y se quitan solos (en producción).

Dar de baja un número no lo quita del router salvo que se pida expresamente. Ni así se quita si un contrato o acceso vigente lo justifica.

### Números cortos corporativos

Un número corto (de 3 a 8 cifras, por ejemplo una extensión de centralita de 5 cifras) se registra como **protegido** marcando «Número corto verificado». Nunca es el acceso de un cliente.

La pasarela solo admite los cortos que el registro del VPS declara para ese equipo (`numerosCortos`, por ejemplo `{"cifras": [5]}`). Si en Mobilink se registra un corto de otra longitud, la sincronización de ese dispositivo **se para** y el error lo dice («este dispositivo sólo admite números cortos de 5 cifras»). Hasta que se corrija no se aplica ningún cambio, tampoco las bajas, así que hay que corregirlo enseguida: darlo de baja en Mobilink si está mal escrito, o pedir que se declare esa longitud en el VPS si es correcto.

Una baja quita el número aunque el router lo tenga apuntado de otra forma (con `+34`, con `0034` o sin prefijo). Un número protegido está protegido en cualquiera de sus formas.
