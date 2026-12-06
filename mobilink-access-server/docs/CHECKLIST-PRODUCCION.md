# Lista de comprobaciones antes de producción

No se pasa a `PASARELA_MODO=real` con clientes hasta tener **todo** marcado. Cada punto dice cómo comprobarlo.

## VPS y VPN

- [ ] SSH solo con clave: con una contraseña, `ssh -o PubkeyAuthentication=no ubuntu@IP_DEL_VPS` tiene que fallar.
- [ ] `PermitRootLogin no`: `sudo sshd -T | grep permitrootlogin`.
- [ ] Cortafuegos activo: en `sudo ufw status` solo aparecen 22, 80 y 443.
- [ ] Desde fuera, el 8787 no contesta: `curl -m 5 http://IP_DEL_VPS:8787/health` falla.
- [ ] La VPN vuelve sola tras reiniciar el VPS (`sudo reboot`, y después `systemctl is-active openvpn-client@mobilink-rms`).
- [ ] La pasarela vuelve sola tras reiniciar el VPS.
- [ ] El `.ovpn` es 0600 y de `root`; no queda ninguna copia en `/tmp` ni en tu carpeta de descargas.
- [ ] Caducidades: `sudo /usr/local/sbin/mobilink-access-caducidades` no da avisos. Apunta en el calendario cuándo caduca el certificado de la VPN.
- [ ] Hay copia nocturna en `/var/backups/mobilink-access` y una copia fuera del VPS.

## Router

- [ ] Certificado fijado, y la huella comparada a mano con la web del router (dos personas, si puede ser).
- [ ] Usuario de servicio en el router en lugar de `admin`, con los permisos mínimos que funcionen. Cada permiso que se quite se comprueba con la pasarela en modo real (estado, lectura de teléfonos, alta y baja de uno de prueba, apertura).
- [ ] El panel del RUT241 no es accesible desde Internet (solo por la VPN), ni por la IP de la SIM ni por RMS Connect abierto.
- [ ] Teléfonos administrativos actuales en `telefonosProtegidos` del registro del VPS.
- [ ] La lista que lee la pasarela (`GET /devices/…/phones`) coincide con la del router en su web.
- [ ] Grupo correcto: la sección `user_groups` «1» se llama «Puerta».

## Pruebas en real (con alguien en la puerta)

- [ ] Estado: `GET /devices/…/status` responde `online` con la salida a 0.
- [ ] **Apertura desde la pasarela** (`--abrir-de-verdad`):
  - [ ] la cerradura acciona;
  - [ ] la salida vuelve a 0 sola;
  - [ ] la operación queda en el registro.
- [ ] **Apertura desde el panel de Mobilink** (administración): queda en el historial con el usuario y el motivo.
- [ ] **Apertura desde el portal** con un cliente de prueba:
  - [ ] abre;
  - [ ] fuera de horario no abre;
  - [ ] con el contrato bloqueado no abre.
- [ ] **Alta de un teléfono de prueba** desde Mobilink:
  - [ ] aparece en el router;
  - [ ] llamando, abre.
- [ ] **Baja de ese teléfono:**
  - [ ] desaparece del router;
  - [ ] llamando, ya no abre;
  - [ ] los administrativos siguen en la lista.
- [ ] **Sin VPN** (parando `openvpn-client@mobilink-rms`):
  - [ ] la app dice «sin conexión», no «abierto»;
  - [ ] llamando con un teléfono autorizado, **sigue abriendo**.
- [ ] **Router reiniciado:** la siguiente orden funciona sin tocar nada (renovación de sesión).
- [ ] **Doble clic en «Abrir puerta»:** el router recibe una sola orden.

## Mobilink (Render)

- [ ] `ACCESS_GATEWAY_URL` y `ACCESS_GATEWAY_SECRET` puestas en Render. El secreto se escribió directamente allí.
- [ ] En el panel, el dispositivo aparece como **REAL**, no como SIMULACIÓN.
- [ ] Bloqueo por impago (activado, por decisión de la empresa): un contrato bloqueado por impago no abre desde la app y su teléfono se retira del router.

## Pendiente conocido

- **Sensor de puerta (din1):** sin él, «impulso confirmado» no significa «puerta abierta».
- **Registro de las llamadas que abren:** el router no las manda todavía. No se ven en el historial de Mobilink.
