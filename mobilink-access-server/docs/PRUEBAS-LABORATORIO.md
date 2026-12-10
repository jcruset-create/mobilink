# Pruebas de laboratorio · Puerta 01

Secuencia completa con el RUT241 **sin puerta física conectada**. Va después del [asistente de instalación](INSTALACION-PUERTA-01.md).

Reglas de toda la secuencia:

- **Ningún cliente real.** El dispositivo sigue en **Laboratorio** en Mobilink y con `etapa: laboratorio` en el registro del VPS.
- **No se pasa a producción.**
- Los pasos ⛔ (modo real y activación de `dout1`) necesitan **tu autorización expresa** en el momento.
- Activar `dout1` **no es abrir una puerta**. Sin sensor, nada dice «Puerta abierta».
- Si una prueba no da lo esperado, **se para** y se mira antes de seguir.

Apunta el resultado de cada prueba (✅ o ❌, con la hora). Sirve de acta.

| # | Prueba | Modo de la pasarela | Hardware |
|---|---|---|---|
| 1–6 | Simulación, salud, firma, Render, alta, solo personal | Simulación | No se toca |
| 7 | ⛔ Paso a modo real | Real | No se activa nada |
| 8–10 | Estado, latencia y teléfonos | Real | Solo lectura |
| 11–13 | ⛔ Apertura de prueba, reposo, auditoría e idempotencia | Real | Se activa `dout1` |
| 14–15 | Pérdida de comunicación y recuperación | Real | Sin órdenes (14) y una orden (15) |

---

### 1 · Arranque en simulación

**UBUNTU VPS:**

```bash
systemctl is-active mobilink-access-server
journalctl -u mobilink-access-server -n 20 --no-pager | grep -i -m3 'modo\|simul'
```

- **Esperado:** `active`, y el arranque dice modo **simulación**. Levanta un RUT241 simulado en 127.0.0.1; no contacta con el router real.
- **Si falla:** `journalctl -u mobilink-access-server -n 50 --no-pager`. La causa típica es la configuración (`sudo mobilink-access diagnostico config`).
- ✅ Activo en simulación.

### 2 · Salud

**UBUNTU VPS:**

```bash
curl -s http://127.0.0.1:8787/health; echo
sudo ss -ltnp | grep 8787
```

- **Esperado:** `{"ok":true,"modo":"simulacion",…}` y que escucha **solo** en `127.0.0.1:8787`.
- **Si falla:** si escucha en `0.0.0.0`, revisa `PASARELA_HOST=127.0.0.1` en `pasarela.env`.
- ✅ Sana y solo en el bucle local.

### 3 · Autenticación del servicio (firma HMAC)

**UBUNTU VPS:**

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8787/devices
curl -s -o /dev/null -w '%{http_code}\n' -H 'X-Mobilink-Timestamp: 1' -H 'X-Mobilink-Request-Id: x' -H 'X-Mobilink-Signature: v1=00' http://127.0.0.1:8787/devices
sudo mobilink-access llamar GET /devices
```

**Esperado:**

- `401`, porque va sin firma;
- `401`, porque la firma es falsa;
- `200` con la lista: `reus-puerta-01`, `etapa: laboratorio`, `modo: simulacion`.

Desde **WINDOWS POWERSHELL**, si la pasarela ya está publicada:

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" https://accesos.<dominio>/devices
```

Debe dar `302` o `403`: Cloudflare Access la para antes de llegar al VPS.

**Si falla:** si la tercera da 401, `PASARELA_SECRETOS` está mal formado. Revisa U5.

✅ Sin firma no se entra; con firma, sí.

### 4 · Integración con Render

**PANEL DE MOBILINK** → Control de accesos → Puertas y dispositivos.

- **Esperado:** la pasarela aparece con el distintivo **SIMULACIÓN** y la clave `reus-puerta-01`. En el VPS, `journalctl -u mobilink-access-server -n 5` enseña las peticiones con 200, sin secretos ni teléfonos completos.
- **Si falla:** según el mensaje del panel:
  - «no configurada»: faltan las variables de Render (R3);
  - «rechazó la firma»: secreto distinto o reloj del VPS (`timedatectl`);
  - «Cloudflare Access rechazó»: token o política (U9).
- ✅ Render habla con la pasarela.

### 5 · Alta del dispositivo en laboratorio

**PANEL DE MOBILINK.** Si no lo hiciste en el asistente, haz M2 y M3. Pulsa **Probar conexión**.

- **Esperado:** «En línea», una latencia (en simulación, pequeña) y los distintivos **LABORATORIO** y **SIMULACIÓN**.
- **Si falla:** si dice «La pasarela no tiene ese dispositivo», la clave no es `reus-puerta-01`.
- ✅ Dado de alta en laboratorio.

### 6 · Solo el personal puede abrir (dos llaves)

**Llave 1, Mobilink.** **PANEL DE MOBILINK**, con un usuario de personal: **ABRIR PUERTA**, con motivo «Prueba 6 · simulación».

- **Esperado:** «[SIMULACIÓN] … No se ha generado ningún impulso eléctrico real», con el aviso de LABORATORIO y **sin** «Puerta abierta» (el modo es el que devuelve la operación, no el de la página). Queda en el historial con tu nombre y el motivo.
- Un cliente de prueba (un contrato de prueba, **nunca** uno real) **no** ve la puerta en «Mis accesos». Un enlace temporal de prueba no la lista.

**Llave 2, la pasarela.** **UBUNTU VPS:** una orden de «cliente» directamente a la pasarela. Va caducada (`caducaEn: 0`), así que nunca saldría:

```bash
sudo mobilink-access llamar POST /doors/reus-principal/open '{"caducaEn":0,"solicitante":{"tipo":"app","id":"prueba-6"}}'
```

- **Esperado:** `423`, `EN_LABORATORIO`. La pasarela, por su cuenta, solo acepta al personal mientras el registro diga `laboratorio`.
- **Si falla:** si un cliente ve la puerta, o la segunda orden no da 423, **para**: es un fallo de seguridad.
- ✅ Las dos llaves funcionan.

### 7 · ⛔ Modo real (solo con autorización)

**UBUNTU VPS:**

```bash
sudo sed -i 's/^PASARELA_MODO=.*/PASARELA_MODO=real/' /etc/mobilink-access/pasarela.env
sudo systemctl restart mobilink-access-server
curl -s http://127.0.0.1:8787/health; echo
journalctl -u mobilink-access-server -n 20 --no-pager
```

- **Esperado:** `"modo":"real"` y ningún error de certificado ni de credenciales. **No se ha mandado ninguna orden**: arrancar no activa nada. El panel pasa a **REAL** + **LABORATORIO**.
- **Si falla:** vuelve a simulación con la misma orden cambiando `real` por `simulacion`, reinicia, y mira el registro.
- ✅ Real, sin errores.

### 8 · Leer el estado del Teltonika

**UBUNTU VPS:**

```bash
sudo mobilink-access llamar GET /devices/reus-puerta-01/status
```

- **Esperado:** `"online":true` y `"valorSalida":0`.
- **Si falla:**
  - `online:false`: comprueba la VPN (`systemctl is-active openvpn-client@mobilink`) y el saludo TLS (U7);
  - error de credenciales: revisa `secretos.env`.
- ✅ En línea, salida en reposo.

### 9 · Latencia

**UBUNTU VPS:**

```bash
sudo mobilink-access diagnostico latencia reus-puerta-01 20
```

- **Esperado:**
  - la **primera** consulta, con saludo TLS y sesión nuevos, cuesta varios viajes de ida y vuelta: del orden de 1,5–2,5 s con los pings medidos (350–490 ms);
  - las **siguientes**, con la conexión y la sesión reutilizadas, cuestan del orden de un viaje: ~0,4–0,6 s;
  - `fallos: 0`.
- En el panel, **Probar conexión** enseña la latencia completa servidor → pasarela → router.
- Apunta mínima, mediana y p95 en [LATENCIA.md](LATENCIA.md).
- **Si falla:**
  - fallos intermitentes: la red LTE o la VPN. Repite en otra franja;
  - p95 por encima de 4 s: revisa el Hub de RMS y la cobertura del router antes de seguir.
- ✅ Medida y apuntada.

### 10 · Leer los teléfonos sin modificarlos

**UBUNTU VPS:**

```bash
sudo mobilink-access diagnostico telefonos reus-puerta-01
```

- **Esperado:** `Grupo «Puerta»: N números: ***123, ***456…`, con solo las tres últimas cifras. N y esas cifras deben coincidir con la web del router y con `telefonosProtegidos` del registro (U4). **No se escribe nada en el router.**
- En el **PANEL DE MOBILINK**, «Gestionar teléfonos» los muestra. **No pulses «Sincronizar»** en esta prueba.
- **Si falla:**
  - «no encuentro el grupo»: el grupo no se llama «Puerta» en el router. Ajusta `grupo.nombre`; no se da por hecho la sección;
  - el número no coincide: corrige `telefonosProtegidos` antes de cualquier sincronización.
- ✅ Lista leída y cuadrada con los protegidos.

### 11 · ⛔ Apertura de prueba autorizada (con alguien mirando el LED o el relé)

**PANEL DE MOBILINK:** **ABRIR PUERTA**, con motivo «Prueba 11 · laboratorio».

- **Esperado:**
  - el panel dice «[REAL] Orden de apertura confirmada por el dispositivo. Impulso confirmado. Apertura física no verificada», con el aviso de LABORATORIO y **sin** «Puerta abierta»;
  - en el router, `dout1` pasa a 1 (el LED o el relé reaccionan).
- **Si falla:**
  - «Error de comunicación (sin confirmar)»: **no** se repite. Primero mira la prueba 13 (`GET /operations`) para saber si llegó;
  - «Acceso denegado»: hay otra orden en curso o el límite por puerta. Espera 3 s.
- ✅ Orden confirmada por el equipo y salida vista en 1.

### 12 · Vuelta a reposo

**UBUNTU VPS**, unos 3 s después de la prueba 11:

```bash
sudo mobilink-access llamar GET /devices/reus-puerta-01/status
```

- **Esperado:** `"valorSalida":0`. El router la devuelve solo a los 2000 ms; la pasarela no manda una orden de «cerrar».
- **Si falla:** si se queda en 1, revisa en la web del router la configuración de `dout1`. **No** mandes más órdenes.
- ✅ En reposo.

### 13 · Auditoría e idempotencia

**PANEL DE MOBILINK:**

- el historial tiene la apertura de la prueba 11, con tu usuario, el motivo, el modo REAL con que se ejecutó, la fase «impulso confirmado» y la latencia;
- **doble clic rápido** en ABRIR PUERTA, con motivo «Prueba 13 · doble clic».

**UBUNTU VPS:**

```bash
sudo mobilink-access llamar GET "/operations?tipo=apertura&limite=5"
sudo mobilink-access llamar POST /doors/reus-principal/open --abrir-de-verdad --idem prueba-13-idempotencia
sleep 4
sudo mobilink-access llamar POST /doors/reus-principal/open --abrir-de-verdad --idem prueba-13-idempotencia
```

**Esperado:**

- **Una sola** operación por el doble clic (el router recibe una orden).
- La segunda orden con la misma `--idem` contesta igual que la primera, con `"repetida":true`. La salida se activa **una** vez: el que mira el LED ve un único impulso.
- En `operaciones-AAAA-MM.jsonl`, ningún teléfono completo ni secreto: `sudo grep -c contrasena /var/lib/mobilink-access/*.jsonl` da `0` en todos.

**Si falla:** si hay dos impulsos, **para**: es un fallo de idempotencia.

✅ Auditado y sin duplicados.

### 14 · Simular la pérdida de comunicación

Sin tocar la VPN. Se para **solo** la pasarela.

**UBUNTU VPS:**

```bash
sudo systemctl stop mobilink-access-server
```

**PANEL DE MOBILINK:**

- **Probar conexión** → «Sin conexión»;
- **ABRIR PUERTA** → «Dispositivo desconectado» o «Error de comunicación (sin confirmar)». **Nunca** «Orden de apertura confirmada»; «Probar conexión» señala la capa (VPN/router si es la VPN, pasarela si es el servicio);
- en **Incidencias** aparece.

**UBUNTU VPS**, a los 5 minutos:

```bash
journalctl -t mobilink-access-vigilancia --since "-10 min" --no-pager
```

**Esperado:**

- lo anterior en el panel;
- la vigilancia registra «servicio mobilink-access-server parado».

Variante con el router (solo con autorización): reiniciarlo desde su web y pulsar ABRIR durante el reinicio. Debe dar «Error de comunicación» y no repetirse sola.

Cortar la VPN (`openvpn-client@mobilink`) **no** se hace en esta secuencia.

**Si falla:** si el panel dice «Orden enviada», **para**: es un fallo grave.

✅ El fallo se ve, se registra y no se confunde con un éxito.

### 15 · Recuperación

**UBUNTU VPS:**

```bash
sudo systemctl start mobilink-access-server
curl -s http://127.0.0.1:8787/health; echo
sudo mobilink-access llamar GET /devices/reus-puerta-01/status
```

**PANEL DE MOBILINK:**

- **Probar conexión** → «En línea»;
- ⛔ una apertura más, con motivo «Prueba 15 · recuperación». Funciona sin tocar nada más: la sesión del router se renueva sola.

**Esperado:**

- `"modo":"real"`, `online:true`, `valorSalida:0`;
- la apertura confirmada;
- las incidencias de la prueba 14 quedan resueltas o como histórico.

**Si falla:**

- la apertura da `INTERRUMPIDA`: es una orden que quedó a medias antes de la parada (prueba 14). La pasarela no la repite. Es correcto; pulsa de nuevo;
- cualquier otra cosa: `journalctl -u mobilink-access-server -n 50`.

✅ Recuperado sin intervención.

---

## Al terminar

Deja la pasarela en el modo que quieras mantener: **real** si sigue el laboratorio, **simulación** si se para. El dispositivo sigue en **Laboratorio** en los dos sitios.

Pasar a producción es **otra** decisión, con la puerta física conectada por un instalador. Exige las dos cosas:

1. `"etapa": "produccion"` en `/etc/mobilink-access/dispositivos.json`, y reiniciar el servicio;
2. Etapa → **Producción** en el panel de Mobilink, que pide confirmación y queda auditado.

Antes, la lista [CHECKLIST-PRODUCCION.md](CHECKLIST-PRODUCCION.md), escalón 3.
