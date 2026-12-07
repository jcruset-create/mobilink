# Lista de comprobaciones: de laboratorio a producción

Hay tres escalones. No se sube al siguiente sin tener **todo** marcado en el anterior. Cada punto dice cómo comprobarlo.

| Escalón | Pasarela | Dispositivo en Mobilink | Quién puede abrir |
|---|---|---|---|
| 1. Simulación | `PASARELA_MODO=simulacion` | Laboratorio | Nadie toca hardware |
| 2. Laboratorio real | `PASARELA_MODO=real` | **Laboratorio** | Solo el personal, a mano; activa `dout1`, sin puerta conectada |
| 3. Producción | `PASARELA_MODO=real` | **Producción** | Clientes, autorizados y accesos temporales, según sus permisos |

Activar el hardware real (escalón 2) y pasar a producción (escalón 3) **necesitan autorización expresa**.

## Escalón 1 · VPS y pasarela en simulación

### VPS (ya preparado; solo se comprueba)

- [ ] `systemctl is-active openvpn-client@mobilink` responde `active`, y vuelve sola tras `sudo reboot`.
- [ ] SSH solo con clave: `ssh -o PubkeyAuthentication=no ubuntu@IP_DEL_VPS` falla.
- [ ] `sudo ufw status` sigue con las reglas que tenía antes de instalar. El instalador no las toca.

### Pasarela

- [ ] Instalada y arrancada como `mobilink-access-server`: `systemctl is-active mobilink-access-server`. Vuelve sola tras reiniciar.
- [ ] Corre con el usuario `mobilink-access`: `ps -o user= -C node` no muestra `root`.
- [ ] Escucha solo en 127.0.0.1: `ss -ltnp | grep 8787` muestra `127.0.0.1:8787`.
- [ ] Sin secretos sueltos: `/etc/mobilink-access/*.env` son 0640 `root:mobilink-access`, y no hay copias en `/tmp` ni en `~`.
- [ ] `sudo mobilink-access diagnostico config` termina en «Configuración OK.».
- [ ] `sudo mobilink-access llamar GET /devices` responde con `"modo":"simulacion"`.

### API publicada (con autorización para el 443)

- [ ] `curl -s https://accesos.tudominio.es/health` responde OK.
- [ ] Desde fuera, el 8787 no contesta: `curl -m 5 http://IP_DEL_VPS:8787/health` falla.
- [ ] Una ruta que no es de la API da 404: `curl -s -o /dev/null -w '%{http_code}' https://accesos.tudominio.es/cgi-bin/luci`.

### Mobilink (Render)

- [ ] `ACCESS_GATEWAY_URL` y `ACCESS_GATEWAY_SECRET` puestas. El secreto se escribió directamente en Render.
- [ ] Migración `0019_accesos_laboratorio.sql` aplicada. Para comprobarlo:

  ```sql
  SELECT column_name FROM information_schema.columns
   WHERE table_name = 'self_storage_devices' AND column_name IN ('stage', 'last_latency_ms');
  ```

- [ ] El dispositivo está dado de alta como «Pasarela VPS», con etapa **Laboratorio** y el distintivo **SIMULACIÓN**.
- [ ] Un cliente de prueba **no** ve la puerta en «Mis accesos» (dispositivo en laboratorio).

## Escalón 2 · Laboratorio con el RUT241 real (sin puerta)

### Router

- [ ] Huella del certificado comparada a mano con la web del router (dos personas, si puede ser).
- [ ] `sudo mobilink-access diagnostico tls reus-puerta-01` responde «OK · TLSv1.3». Si dice «falta la CA», sigue [CERTIFICADOS.md](CERTIFICADOS.md).
- [ ] Usuario de servicio en el router en lugar de `admin`, con los permisos mínimos que funcionen. Cada permiso que se quite se comprueba con las órdenes de abajo.
- [ ] El panel del RUT241 no es accesible desde Internet: ni por la IP de la SIM ni por RMS Connect abierto. Solo por la VPN.
- [ ] `sudo mobilink-access diagnostico telefonos reus-puerta-01` encuentra el grupo «Puerta» y dice en qué sección está (no se da por hecho «1»).
- [ ] Los teléfonos administrativos actuales están en `telefonosProtegidos` del registro del VPS.
- [ ] El número de teléfonos que lee la pasarela coincide con el de la web del router.

### Latencia

- [ ] `sudo mobilink-access diagnostico latencia reus-puerta-01 20` da una mediana y un p95 razonables. Apunta los valores ([LATENCIA.md](LATENCIA.md)).

### Activación de la salida, con alguien mirando el LED o el relé

- [ ] `sudo mobilink-access llamar POST /doors/reus-principal/open --abrir-de-verdad`:
  - [ ] la salida pasa a 1;
  - [ ] vuelve a 0 sola a los 2 s;
  - [ ] la operación aparece en `GET /operations`.
- [ ] **Desde el panel de Mobilink** (personal), «Abrir puerta»:
  - [ ] dice «Orden enviada correctamente» y que el equipo está en LABORATORIO, **nunca** «Puerta abierta»;
  - [ ] queda en el historial con el usuario y el motivo.
- [ ] **Doble clic** en «Abrir puerta»: el router recibe una sola orden (`GET /operations?tipo=apertura`).
- [ ] **Sin VPN** (pide autorización antes de parar `openvpn-client@mobilink`; o espera una caída real):
  - [ ] el panel dice «Dispositivo desconectado» o «Error de comunicación», no «orden enviada»;
  - [ ] aparece en «Incidencias».
- [ ] **Router reiniciado:** la siguiente orden funciona sin tocar nada (renovación de sesión).

### Teléfonos (con un número de prueba propio, nunca de clientes)

- [ ] Alta desde «Gestionar teléfonos» y «Sincronizar» a mano: aparece en el router.
- [ ] Baja: desaparece del router y los protegidos siguen.
- [ ] La sincronización automática **no** escribe en el router mientras está en laboratorio.

## Escalón 3 · Producción (puerta conectada)

- [ ] Relé y cerradura conectados por un instalador. La activación de `dout1` acciona la cerradura.
- [ ] Repetidas en la puerta real las pruebas del escalón 2: panel, doble clic, sin VPN, router reiniciado.
- [ ] En el panel, Editar → Etapa → **Producción**. Pide confirmación y queda auditado (`device.stage_production`).
- [ ] **Portal** con un cliente de prueba:
  - [ ] el botón pasa por «Enviando solicitud» → «Orden enviada correctamente»;
  - [ ] fuera de horario dice «Acceso denegado»;
  - [ ] con el contrato bloqueado dice «Acceso suspendido»;
  - [ ] sin VPN dice «Dispositivo desconectado».
- [ ] **Llamada:** el teléfono del cliente de prueba aparece en el router tras la sincronización automática, y llamando abre. Al darlo de baja, ya no abre.
- [ ] **Sin VPN, llamando** con un teléfono autorizado: **sigue abriendo**.
- [ ] Bloqueo por impago: antes de aplicarlo a clientes reales, revisadas las reglas comerciales, contractuales y legales (aviso previo, plazos, acceso a bienes del cliente).

## Pendiente conocido

- **Sensor de puerta (din1).** Sin él, «Orden enviada correctamente» solo dice que el equipo activó la salida, no que la puerta se abriera. Nada en Mobilink dice «Puerta abierta».
- **Registro de las llamadas que abren.** El router no las manda todavía, así que no se ven en el historial de Mobilink.
- **Identificación por llamada.** Se basa solo en el número que llama, que puede falsificarse. Es aceptable para un trastero con más capas (cámara, cerradura del box), pero hay que saberlo.
