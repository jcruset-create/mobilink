# Ampliaciones

## Otro RUT241 u otra puerta (lo normal)

No hay que tocar código: se añade al registro del VPS y a Mobilink.

1. **Router.** En RMS, añádelo al VPN Hub y anota su IP VPN (`192.168.255.x`).
2. **Certificado.** Fíjalo en el VPS:

   ```bash
   scripts/fijar-certificado.ts 192.168.255.x 443 /etc/mobilink-access/certificados/<clave>.pem
   ```

3. **Credenciales.** Añade la variable con sus credenciales a `/etc/mobilink-access/secretos.env`. Cada router lleva las suyas.
4. **Registro.** En `/etc/mobilink-access/dispositivos.json`, añade:
   - una entrada en `dispositivos`, con su clave, host, huella, nombre de la variable, grupo, formato y teléfonos protegidos;
   - una o varias en `puertas`, con su clave, salida e impulso.
5. **Reinicio.** `systemctl restart mobilink-access-server`. Si el registro tiene un error, no arranca y lo dice en `journalctl`.
6. **Mobilink.** En el panel, da de alta el dispositivo con conexión «Pasarela» y la clave del registro, y la puerta con su clave.

Un mismo VPS y una misma VPN sirven para varios centros. El límite práctico es el tráfico de la VPN del Hub de RMS. Revisa el plan contratado en RMS cuando pases de unas decenas de equipos.

## Otro modelo Teltonika

Si es RutOS 7.x, el adaptador debería valer tal cual. Comprueba en el equipo, con `curl` por la VPN y su certificado fijado:

- el nombre de la salida (`dout1`, `dout2`…) y si `change_state` acepta `time` en milisegundos;
- la sección y el nombre del grupo de teléfonos (`user_groups`), y el campo `tel`;
- si el firmware admite `tel: []`. Si no, `listaVacia: "borrar_opcion"`.

## Otro fabricante

1. Crea `src/adapters/<fabricante>/` con una clase que ofrezca lo mismo que `Rut241`:
   - `estado()`;
   - `abrir(pulsoMs, salida)`, con los mismos cuatro estados de resultado;
   - `telefonos()`;
   - `aplicarTelefonos(plan)`.
2. Añade su simulador en `src/simulator/` y sus pruebas.
3. Admite el nuevo valor de `fabricante` en `config.ts` y elige la clase en `arrancar.ts`.

Reglas que no cambian con el fabricante:

- una apertura sin respuesta es «desconocido» y no se reintenta;
- los teléfonos se escriben a partir de lo que el equipo tiene, nunca a ciegas;
- nada es «completado» sin releerlo.

## Sensor de puerta (din1)

Cuando haya un sensor de posición en la entrada digital `din1`:

1. Añade al adaptador `estadoPuerta()`, que lee `GET /api/io/din1/status`. Compruébalo antes en el equipo.
2. Tras un `impulso_confirmado`, lee el sensor unos segundos después y añade a la operación `aperturaFisica: true | false`.
3. Mobilink lo enseñará en el historial como «apertura física confirmada». Hasta entonces, nunca lo afirma.

## Registro de las llamadas

El router abre por llamada sin pasar por Mobilink. Para tener esos accesos en el historial hace falta que el router los comunique, por ejemplo:

- un evento de RutOS que haga una petición HTTP a la pasarela;
- o leer periódicamente su registro de llamadas.

Ninguna de las dos vías está comprobada todavía. Hay que confirmarla en el equipo antes de implementarla.
