# Render ↔ VPS: cómo llega Mobilink a la pasarela

El servidor de Mobilink (Render) tiene que llamar a la pasarela del VPS de OVHcloud (`139.99.44.60`). Hoy la pasarela solo escucha en `127.0.0.1:8787` y ningún puerto nuevo está abierto. Este documento compara tres formas de unirlos y recomienda una.

En las tres, la pasarela sigue exigiendo lo mismo:

- la **firma HMAC** de cada petición;
- la ventana de ±60 s y la protección contra repeticiones, que **sobrevive a un reinicio**;
- la `Idempotency-Key` en todo lo que cambia algo;
- la etapa **laboratorio** del registro.

Lo que cambia es **quién puede llegar a llamar** y cómo se protege el transporte.

## Lo que se ha comprobado de Render

| Dato | Fuente | Consecuencia |
|---|---|---|
| Servicio `sea-tarragona`, región **frankfurt**, `autoDeploy: true` desde `main` | `render.yaml` del repositorio | Un merge a `main` **despliega solo**, y al arrancar el servidor aplica las migraciones `supabase/migrations/self_storage/*.sql` (`server/self-storage/schema.ts`). Ver [DESPLIEGUE-APP.md](DESPLIEGUE-APP.md) |
| `plan: free` en `render.yaml` | `render.yaml` | **Hay que confirmarlo en el panel** (paso R1 del [asistente](INSTALACION-PUERTA-01.md)). Con una instancia gratuita, el servicio se duerme tras un rato sin tráfico y la primera apertura después tardaría decenas de segundos. Para abrir puertas hace falta una instancia de pago, que no se duerme |
| IP de salida **compartidas** por todos los servicios de la región | [Render: outbound IP addresses](https://render.com/docs/outbound-ip-addresses) | Filtrar por IP solo deja fuera a quien no esté en Render-Frankfurt. **No identifica a Mobilink** |
| Render **cambió los rangos de salida** de todas las regiones (finales de 2025) | [Changelog de Render](https://render.com/changelog/adopting-new-outbound-ip-ranges-for-all-regions.md) | Una lista de IP en el cortafuegos puede quedarse vieja sin aviso. Las aperturas fallarían como «Dispositivo desconectado» |
| IP **exclusivas** solo con «Dedicated IPs»: plan de espacio de trabajo **Pro** o superior y un cargo mensual por conjunto | [Render: dedicated IPs](https://render.com/docs/dedicated-ips) | Es la única forma de que una IP identifique a Mobilink. Es cara para una pasarela |

**No se presupone** que las IP de salida sean exclusivas ni permanentes.

## Las tres opciones

### A · Caddy con HTTPS en el 443, limitado a las IP de salida de Render

Caddy en el VPS termina el TLS (Let's Encrypt) y pasa al `127.0.0.1:8787`. UFW abre el 443 solo a los rangos de Render.

- **Seguridad: media.**
  - Expone un puerto a Internet.
  - El filtro por IP deja pasar a cualquier cliente de Render en Frankfurt.
  - Lo único que identifica a Mobilink es la firma HMAC (suficiente, pero es la única barrera).
  - El TLS es de extremo a extremo, sin intermediarios.
- **Certificados: el punto débil.** Si el 443 y el 80 solo aceptan las IP de Render, Let's Encrypt no puede validar.
  - **HTTP-01** necesita el **80 abierto a todo el mundo**, porque Let's Encrypt valida desde direcciones que no publica.
  - **TLS-ALPN-01** necesita el **443 abierto a todo el mundo**, y eso anula el filtro.
  - **DNS-01** no abre nada, pero pide dos cosas: el token de la API del DNS guardado en el VPS (otro secreto) y un Caddy compilado con el módulo de ese proveedor, porque el paquete de Ubuntu no lo trae.

  En la práctica: o el 80 abierto a todos, o un secreto más y un Caddy a medida.
- **Coste:** 0 €. Solo hace falta un nombre de dominio.
- **Latencia:** la mínima, porque el camino es directo Frankfurt → VPS.
- **Mantenimiento:** vigilar los rangos de Render y las renovaciones del certificado. Las reglas UFW las aplica `deployment/cortafuegos.sh`, solo con autorización.
- **Disponibilidad:** depende solo del VPS. Pero un cambio de rangos de Render **corta el servicio sin aviso**.

### B · Cloudflare Tunnel + token de servicio de Cloudflare Access + firma HMAC

`cloudflared` corre en el VPS y abre conexiones **salientes** hacia Cloudflare. Cloudflare publica `https://accesos.<dominio>` y lo manda por el túnel a `http://127.0.0.1:8787`. Delante va una aplicación de **Cloudflare Access** con una única regla, «Service Auth». Sin las cabeceras `CF-Access-Client-Id` y `CF-Access-Client-Secret` de un token de servicio válido, la petición **no llega al VPS**.

- **Seguridad: alta.**
  - **No se abre ningún puerto.** UFW no se toca.
  - Hay dos llaves independientes: el token de servicio, que comprueba Cloudflare, y la firma HMAC, que comprueba la pasarela.
  - Los barridos y los ataques de volumen se quedan en Cloudflare.
  - Mobilink **no sigue redirecciones**. Si Access rechaza (302 al login o 403), la firma y el token no salen hacia otro sitio, y el panel dice «AUTH_FAILED», no «orden enviada». Hay pruebas para los dos casos.
  - **En contra:** Cloudflare termina el TLS y ve el tráfico en claro. Las peticiones van firmadas, así que no se pueden alterar, pero las de sincronización llevan teléfonos de clientes. Cloudflare pasa a ser **encargado del tratamiento**: hay que aceptar su DPA y contarlo en el registro de actividades. Es la misma situación que cualquier CDN.
- **Certificados:** los emite y renueva Cloudflare en su borde. **No hay ACME en el VPS** ni hace falta el 80 ni el 443.
- **Coste:**
  - el túnel es gratuito;
  - Cloudflare Zero Trust tiene un plan gratuito, pensado para equipos de hasta 50 usuarios. **Antes de decidir, comprueba en el panel que tu cuenta permite crear tokens de servicio**, porque la documentación pública no lo deja claro;
  - el dominio tiene que tener su **DNS en Cloudflare** (zona completa en el plan gratuito). Si el dominio principal tiene correo u otros servicios en otro DNS, es más limpio registrar **un dominio aparte** solo para esto (unos 10 €/año).
- **Latencia:** el camino es Frankfurt → borde de Cloudflare → red de Cloudflare → borde cercano al VPS → VPS. Suma del orden de **decenas de milisegundos**, poco frente a los 350–490 ms que cuesta cada viaje VPS ↔ router por la VPN ([LATENCIA.md](LATENCIA.md)).
- **Mantenimiento:**
  - actualizar `cloudflared`, que viene del repositorio de paquetes de Cloudflare;
  - rotar el token de servicio, que caduca cuando se elija (por ejemplo, cada año).
- **Disponibilidad:** depende también de Cloudflare. `cloudflared` mantiene varias conexiones a distintos centros y se reconecta solo. Si Cloudflare cae, las aperturas desde la app fallan como «Dispositivo desconectado», pero **las llamadas al router siguen abriendo**.

### C · Otras vías privadas

| Vía | Por qué no ahora |
|---|---|
| **Dedicated IPs de Render + opción A** | Hace exclusiva la IP de origen, pero exige el plan Pro del espacio de trabajo y un cargo mensual por región. El problema de los certificados de A sigue igual |
| **WireGuard o Tailscale desde Render** | Los servicios nativos de Render no pueden crear interfaces de red. Haría falta pasar el servicio a Docker con Tailscale en modo usuario: un cambio grande en el despliegue de toda la app |
| **La pasarela llama a Render** (sondeo o WebSocket saliente) | No abre puertos ni depende de terceros, pero es código nuevo en los dos lados, suma el retardo del sondeo y es justo «reconstruir» lo que ya funciona |
| **Red privada de Render** | Solo une servicios de Render de la misma región. El VPS de OVHcloud no puede entrar |

## Comparación

| | A · Caddy + IP | **B · Tunnel + Access + HMAC** | C · otras |
|---|---|---|---|
| Puertos abiertos en el VPS | 443 (y 80 para ACME) | **Ninguno** | Según la vía |
| Quién llega a la pasarela | Cualquier servicio de Render-Frankfurt | **Solo quien tiene el token de servicio** | — |
| Certificados | ACME en el VPS, en conflicto con el filtro | **Los gestiona Cloudflare** | — |
| Coste | 0 € | **0 € + dominio**, si los tokens de servicio entran en el plan gratuito | Plan Pro o desarrollo |
| Latencia añadida | 0 | Decenas de ms | — |
| Tercero que ve el tráfico | No | Sí (Cloudflare) | — |
| Riesgo de corte silencioso | Cambio de rangos de Render | Caída de Cloudflare o token caducado | — |

## Recomendación: B

**Cloudflare Tunnel con un token de servicio de Access, además de la firma HMAC que ya existe.**

- Es la única opción que **no abre ningún puerto** ni toca UFW.
- No depende de que las IP de Render sean exclusivas o fijas, porque no lo son.
- Quita el problema de los certificados.
- Pone una segunda llave delante de la pasarela.
- La latencia que añade es pequeña frente a la de la VPN.

Condiciones para elegirla:

1. Tener un dominio con el DNS en Cloudflare. Mejor uno dedicado.
2. Confirmar en el panel de Cloudflare Zero Trust que se pueden crear tokens de servicio con el plan de la cuenta.
3. Aceptar a Cloudflare como encargado del tratamiento (DPA).

**Si alguna no se cumple, se usa la opción A**, con el 80 abierto solo para Let's Encrypt y el 443 limitado a los rangos que el panel de Render muestre ese día (Connect → Outbound). Hay que asumir que esos rangos cambian y que el HMAC es la defensa real. La guía [GUIA-VPS.md, paso 8](GUIA-VPS.md#8-publicar-la-api) tiene los dos caminos.

Activar cualquiera de las dos publica la pasarela, así que **necesita autorización expresa**. Nada de esto se ha hecho.

## Cambios en Mobilink para la opción B

Ya están en este PR y no hacen nada si no se configuran:

| Variable en Render | Valor |
|---|---|
| `ACCESS_GATEWAY_URL` | `https://accesos.<dominio>` |
| `ACCESS_GATEWAY_SECRET` | El mismo secreto que `PASARELA_SECRETOS` en el VPS |
| `ACCESS_GATEWAY_CF_CLIENT_ID` | El «Client ID» del token de servicio |
| `ACCESS_GATEWAY_CF_CLIENT_SECRET` | El «Client Secret» del token de servicio. Solo se ve una vez al crearlo: se escribe **directamente** en Render |

Las dos variables de Cloudflare van juntas o ninguna. Con solo una, el dispositivo responde «no configurado» y no se manda nada.
