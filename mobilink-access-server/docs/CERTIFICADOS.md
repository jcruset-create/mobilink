# Certificado del router: cómo se verifica

La pasarela habla con cada RUT241 **solo** por HTTPS verificado. No existe ningún modo de desactivarlo:

- ni `rejectUnauthorized: false`;
- ni `NODE_TLS_REJECT_UNAUTHORIZED=0`;
- ni `curl -k`.

Hay pruebas que fallan si alguien lo introduce (`tests/fijar-certificado.test.ts`, `tests/despliegue.test.ts`).

## Las tres comprobaciones de cada conexión

1. **Cadena.** El fichero PEM del registro (`certificado`) es la **única** CA de confianza para ese router. El certificado del router tiene que verificar contra él.
2. **Huella.** El SHA-256 del certificado que presenta el router tiene que coincidir con `huellaSha256` del registro. Si el router cambia de certificado, la conexión se corta **antes de mandar nada**, credenciales incluidas.
3. **Red.** El destino tiene que resolver dentro de `redesPermitidas` (la VPN, `192.168.255.0/24`). Un `/etc/hosts` o un DNS cambiados no pueden llevar las credenciales fuera de la VPN.

El nombre del certificado no se compara con el host. Se accede por IP de la VPN o por un nombre local, y el certificado del router no siempre lo incluye. La huella fijada es una comprobación más estricta que el nombre.

## Autofirmado o firmado por una CA

Ejecuta `sudo mobilink-access fijar-certificado huella <pem>`. La salida dice en qué caso estás:

| Lo que dice | Qué significa | Qué hacer |
|---|---|---|
| «autofirmado (basta él solo)» | El certificado es su propia CA | Nada |
| «firmado por una CA que también está en el fichero» | El PEM lleva el certificado del router y su CA | Nada |
| «FIRMADO POR UNA CA QUE NO ESTÁ EN EL FICHERO» | El PEM solo lleva la hoja | Añadir la CA (abajo) |

**Por qué hace falta la CA.** `curl --cacert hoja.pem` puede aceptar solo la hoja («partial chain»). Node no: exige llegar hasta un certificado que se firme a sí mismo. No se fuerza a Node a aceptarlo; se le da la cadena completa. La pasarela lo explica en el error («falta la CA que lo firma») y `diagnostico config` lo marca como «FALTA LA CA».

## Añadir la CA al PEM

1. **Consigue el certificado de la CA:**
   - por la VPN, desde Windows, en la web del router: System → Administration → Certificates, la CA con la que se generó el certificado del servidor web;
   - o, en el **VPS**, el último certificado de la cadena que enseña el router:

     ```bash
     openssl s_client -connect 192.168.255.6:443 -showcerts </dev/null 2>/dev/null \
       | awk '/BEGIN CERT/{n++; p=1} p{print > ("/tmp/cadena-" n ".pem")} /END CERT/{p=0}'
     ls /tmp/cadena-*.pem
     ```

     `openssl s_client` solo **descarga** la cadena para mirarla. No manda credenciales ni ninguna petición HTTP.

2. **Compara la huella de la CA** con la de la web del router:

   ```bash
   openssl x509 -in /tmp/cadena-2.pem -noout -fingerprint -sha256 -subject
   ```

3. **Añádela al final del PEM**, sin quitar el certificado del router, y borra los temporales:

   ```bash
   sudo sh -c 'cat /tmp/cadena-2.pem >> /etc/mobilink/certs/rut241-puerta01.pem'
   rm -f /tmp/cadena-*.pem
   ```

4. **Comprueba:**

   ```bash
   sudo mobilink-access fijar-certificado huella /etc/mobilink/certs/rut241-puerta01.pem   # «… que también está en el fichero»
   sudo mobilink-access diagnostico tls reus-puerta-01                                     # OK · TLSv1.3 · …
   ```

La huella que se fija en el registro es **la del router** (el primer certificado del fichero), no la de la CA.

## Permisos

El PEM es público. Tiene que poder leerlo el usuario del servicio:

```bash
sudo chgrp mobilink-access /etc/mobilink/certs/rut241-puerta01.pem
sudo chmod 0640 /etc/mobilink/certs/rut241-puerta01.pem
```

Las **claves privadas** del router o de la VPN no se copian nunca a esta carpeta, al repositorio ni a ningún registro.

## Caducidad y cambios

- `mobilink-access-caducidades` avisa cada lunes de los certificados (routers y VPN) que caducan en menos de 30 días. Lo deja en `/var/log/mobilink-access-caducidades.log`.
- **Si el router renueva el certificado** (por actualización de firmware o porque se regenera), la pasarela deja de conectar con un error de huella. Es lo esperado. Pasos:
  1. Descarga el nuevo.
  2. Compara su huella con la web del router.
  3. Sustituye el PEM y la huella del registro.
  4. Reinicia: `sudo systemctl restart mobilink-access-server`.
- No se acepta «temporalmente» un certificado sin verificar mientras tanto. Durante ese rato, las llamadas al router siguen abriendo con los teléfonos ya autorizados.
