# Lista de comprobaciones: de laboratorio a producción

Hay tres escalones. No se sube al siguiente sin tener **todo** marcado en el anterior. Cada punto dice cómo comprobarlo.

| Escalón | Pasarela | Dispositivo en Mobilink | Quién puede abrir |
|---|---|---|---|
| 1. Simulación | `PASARELA_MODO=simulacion`, `etapa: laboratorio` | Laboratorio | Nadie toca hardware |
| 2. Laboratorio real | `PASARELA_MODO=real`, `etapa: laboratorio` | **Laboratorio** | Solo el personal, a mano; activa `dout1`, sin puerta conectada |
| 3. Producción | `PASARELA_MODO=real`, `etapa: produccion` | **Producción** | Clientes, autorizados y accesos temporales, según sus permisos |

La etapa está en **dos sitios independientes**: en la base de datos de Mobilink y en el registro del VPS. Para que un cliente abra hacen falta los dos en producción. Si alguien cambia solo uno, por error o con acceso indebido, los clientes siguen sin abrir.

Los pasos concretos de los escalones 1 y 2 están en el [asistente de instalación](INSTALACION-PUERTA-01.md) y en las [pruebas de laboratorio](PRUEBAS-LABORATORIO.md).

Activar el hardware real (escalón 2) y pasar a producción (escalón 3) **necesitan autorización expresa**.

## Escalón 1 · VPS y pasarela en simulación

### VPS (ya preparado; solo se comprueba)

- [ ] `systemctl is-active openvpn-client@mobilink` responde `active`, y vuelve sola tras `sudo reboot`.
- [ ] SSH solo con clave: `ssh -o PubkeyAuthentication=no ubuntu@IP_DEL_VPS` falla.
- [ ] `sudo ufw status` sigue con las reglas que tenía antes de instalar. El instalador no las toca.

### Pasarela

- [ ] Instalada desde un commit revisado: `cat /opt/mobilink-access-server/actual/COMMIT` es el commit esperado.
- [ ] Node oficial: `sudo grep '^NODE=' /etc/mobilink-access/pasarela.env` da `NODE=/opt/nodejs/actual/bin/node` y `/opt/nodejs/actual/bin/node -p 'process.features.typescript'` da `strip`. **No** el `nodejs` de Ubuntu (viene sin TypeScript).
- [ ] Hay alguien encargado de actualizar Node cuando salga un parche de seguridad de la 24.x (`deployment/instalar-node.sh`, [GUIA-VPS.md](GUIA-VPS.md) «1. Node»): no se actualiza con `apt`.
- [ ] Instalada y arrancada como `mobilink-access-server`: `systemctl is-active mobilink-access-server`. Vuelve sola tras reiniciar.
- [ ] Corre con el usuario `mobilink-access`: `ps -o user= -C node` no muestra `root`.
- [ ] Escucha solo en 127.0.0.1: `ss -ltnp | grep 8787` muestra `127.0.0.1:8787`.
- [ ] Sin secretos sueltos: `/etc/mobilink-access/*.env` son 0640 `root:mobilink-access`, y no hay copias en `/tmp` ni en `~`.
- [ ] `sudo mobilink-access diagnostico config` termina en «Configuración OK.».
- [ ] `sudo grep -c '<TELEFONO' /etc/mobilink-access/dispositivos.json` da `0`: no queda ningún marcador.
- [ ] La copia de la noche se hace: `sudo tail -n 3 /var/log/mobilink-access-copia.log` dice «copia hecha», y `sudo ls -l /var/backups/mobilink-access` muestra ficheros `-rw-------` de root.
- [ ] `sudo mobilink-access llamar GET /devices` responde con `"modo":"simulacion"`.

### API publicada (con autorización; ver [RENDER-VPS.md](RENDER-VPS.md))

Con **Cloudflare Tunnel** (recomendada):

- [ ] `systemctl is-active cloudflared` responde `active`.
- [ ] `sudo ufw status numbered` sigue **igual** que antes de instalar.
- [ ] Sin token, desde fuera, Access bloquea: `curl -s -o /dev/null -w '%{http_code}' https://accesos.tudominio.es/health` da `302` o `403`.
- [ ] Desde fuera, el 8787 no contesta: `curl -m 5 http://139.99.44.60:8787/health` falla.

Con **Caddy** (alternativa):

- [ ] `curl -s https://accesos.tudominio.es/health` responde OK.
- [ ] Desde fuera, el 8787 no contesta: `curl -m 5 http://139.99.44.60:8787/health` falla.
- [ ] Una ruta que no es de la API da 404: `curl -s -o /dev/null -w '%{http_code}' https://accesos.tudominio.es/cgi-bin/luci`.

### Mobilink (Render)

- [ ] El servicio de Render **no** es de instancia «Free», porque se dormiría.
- [ ] `ACCESS_GATEWAY_URL` y `ACCESS_GATEWAY_SECRET` puestas, y con Cloudflare, `ACCESS_GATEWAY_CF_CLIENT_ID` y `ACCESS_GATEWAY_CF_CLIENT_SECRET`. Los secretos se escribieron directamente en Render.
- [ ] `SS_ACCESS_DIRECT_DEVICES` **no** está puesta: no hay conexiones directas de Render con routers.
- [ ] Migración `0019_accesos_laboratorio.sql` aplicada **antes** del merge, y `docs/sql/verificar-0019.sql` da `todo_ok: true` ([DESPLIEGUE-APP.md](DESPLIEGUE-APP.md)).

- [ ] El dispositivo está dado de alta como «Pasarela VPS», con etapa **Laboratorio** y el distintivo **SIMULACIÓN**.
- [ ] Un cliente de prueba **no** ve la puerta en «Mis accesos» (dispositivo en laboratorio).

## Escalón 2 · Laboratorio con el RUT241 real (sin puerta)

### Router

- [ ] Huella del certificado comparada a mano con la web del router (dos personas, si puede ser).
- [ ] `sudo mobilink-access diagnostico tls reus-puerta-01` responde «Teltonika209727BE89D0 → 192.168.255.6 (dentro de 192.168.255.0/24)» y «OK · TLSv1.3». Funciona también con la pasarela en simulación. Si dice «falta la CA», sigue [CERTIFICADOS.md](CERTIFICADOS.md).
- [ ] Usuario de servicio en el router en lugar de `admin`, con los permisos mínimos que funcionen. Cada permiso que se quite se comprueba con las órdenes de abajo.
- [ ] El panel del RUT241 no es accesible desde Internet: ni por la IP de la SIM ni por RMS Connect abierto. Solo por la VPN.
- [ ] `sudo mobilink-access diagnostico telefonos reus-puerta-01` encuentra el grupo «Puerta» y dice en qué sección está (no se da por hecho «1»).
- [ ] Los teléfonos administrativos actuales están en `telefonosProtegidos` del registro del VPS, entre comillas.
- [ ] Si el grupo tiene un número corto corporativo: `numerosCortos` declara **exactamente** su longitud (p. ej. `{"cifras": [5]}`) y el corto está en `telefonosProtegidos`. En Mobilink, cualquier corto registrado tiene esa misma longitud (si no, la sincronización del dispositivo se para con el motivo).
- [ ] El número de teléfonos que lee la pasarela coincide con el de la web del router.

### Latencia

- [ ] `sudo mobilink-access diagnostico latencia reus-puerta-01 20` da una mediana y un p95 razonables. Apunta los valores ([LATENCIA.md](LATENCIA.md)).

### Activación de la salida, con alguien mirando el LED o el relé

- [ ] `sudo mobilink-access llamar POST /doors/reus-principal/open --abrir-de-verdad`:
  - [ ] la salida pasa a 1;
  - [ ] vuelve a 0 sola a los 2 s;
  - [ ] la operación aparece en `GET /operations`.
- [ ] **Desde el panel de Mobilink** (personal), «Abrir puerta»:
  - [ ] dice «[REAL] Orden de apertura confirmada por el dispositivo. Impulso confirmado. Apertura física no verificada» y que el equipo está en LABORATORIO, **nunca** «Puerta abierta»;
  - [ ] si la pasarela estaba en simulación, el mensaje dice [SIMULACIÓN] y «no se ha generado ningún impulso eléctrico real», **aunque la página se cargara con la pasarela en real** (y al revés);
  - [ ] queda en el historial con el usuario y el motivo.
- [ ] **Doble clic** en «Abrir puerta»: el router recibe una sola orden (`GET /operations?tipo=apertura`). Lo comprueba **otra persona**, en el navegador real (las pruebas automáticas cubren la guarda, no el navegador).
- [ ] Dos personas pulsan «Abrir» a la vez desde dos navegadores: una orden; la otra ve «Otra orden en curso en la puerta».
- [ ] La misma orden con la misma clave (`llamar … --idem <clave>` dos veces) da un solo impulso, y la segunda respuesta dice `"repetida":true`.
- [ ] Una orden de «cliente» a la pasarela en laboratorio da `423 EN_LABORATORIO` ([PRUEBAS-LABORATORIO.md](PRUEBAS-LABORATORIO.md), prueba 6).
- [ ] **Sin VPN** (pide autorización antes de parar `openvpn-client@mobilink`; o espera una caída real):
  - [ ] el panel dice «Dispositivo desconectado» o «Error de comunicación», no «orden enviada»;
  - [ ] «Probar conexión» señala la capa **VPN / router**, no la pasarela;
- [ ] **Pasarela parada** (`systemctl stop mobilink-access-server`, con autorización): «Probar conexión» dice capa **Pasarela** («no es el router»); la tarjeta enseña el último registro conocido marcado como antiguo, **no** «no está en su registro». Al arrancarla, `sudo mobilink-access listo` dice LISTO y la incidencia queda resuelta en el historial.
  - [ ] aparece en «Incidencias».
- [ ] **Router reiniciado:** la siguiente orden funciona sin tocar nada (renovación de sesión).

### Teléfonos (con un número de prueba propio, nunca de clientes)

- [ ] Alta desde «Gestionar teléfonos»: en laboratorio **no** se escribe nada en el router hasta confirmar.
- [ ] «Sincronizar (ver plan)»: la vista previa enseña exactamente el número a añadir, ninguno a quitar, y los protegidos y desconocidos se quedan. Confirmar: aparece en el router.
- [ ] Baja: desaparece del router y los protegidos siguen.
- [ ] La sincronización automática **no** escribe en el router mientras está en laboratorio.

## Escalón 3 · Producción (puerta conectada)

- [ ] `sudo mobilink-access diagnostico registro` da OK en todos los ficheros (cadena del registro de operaciones intacta).
- [ ] Relé y cerradura conectados por un instalador. La activación de `dout1` acciona la cerradura.
- [ ] Repetidas en la puerta real las pruebas del escalón 2: panel, doble clic, sin VPN, router reiniciado.
- [ ] En el VPS, `"etapa": "produccion"` en `/etc/mobilink-access/dispositivos.json`, `sudo mobilink-access diagnostico config` y `sudo systemctl restart mobilink-access-server`.
- [ ] En el panel, Editar → Etapa → **Producción**. Pide confirmación y queda auditado (`device.stage_production`).
- [ ] **Portal** con un cliente de prueba:
  - [ ] el botón pasa por «Enviando solicitud» → «Orden de apertura confirmada por el dispositivo» (apertura física no verificada);
  - [ ] fuera de horario dice «Acceso denegado»;
  - [ ] con el contrato bloqueado dice «Acceso suspendido»;
  - [ ] sin VPN dice «Dispositivo desconectado».
- [ ] **Llamada:** el teléfono del cliente de prueba aparece en el router tras la sincronización automática, y llamando abre. Al darlo de baja, ya no abre.
- [ ] **Sin VPN, llamando** con un teléfono autorizado: **sigue abriendo**.
- [ ] Bloqueo por impago: antes de aplicarlo a clientes reales, revisadas las reglas comerciales, contractuales y legales (aviso previo, plazos, acceso a bienes del cliente).

## Pendiente conocido

- **Sensor de puerta (din1).** Sin él, «Orden de apertura confirmada por el dispositivo» solo dice que el equipo activó la salida, no que la puerta se abriera. Nada en Mobilink dice «Puerta abierta».
- **Registro de las llamadas que abren.** El router no las manda todavía, así que no se ven en el historial de Mobilink.
- **Identificación por llamada.** Se basa solo en el número que llama, que puede falsificarse. Es aceptable para un trastero con más capas (cámara, cerradura del box), pero hay que saberlo.
