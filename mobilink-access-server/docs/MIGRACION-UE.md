# Propuesta: llevar la pasarela a un VPS en la UE (INC-08)

> **Propuesta. No se ha migrado nada.** Cada paso con ⛔ necesita autorización expresa.

## Por qué

| Hoy (VPS en Singapur) | Con un VPS en la UE |
|---|---|
| Render (Frankfurt) → Cloudflare → VPS (Singapur): **~0,6 s** por llamada (medido: apertura simulada 567 ms; diferencia Mobilink − pasarela en la apertura real 601 ms) | Render → VPS en la UE: decenas de ms (**a medir**) |
| VPS ↔ RUT241 por el Hub de RMS: ping de **350–490 ms** | Depende de dónde esté el Hub de RMS y de la LTE del router. Con Hub y VPS en la UE se espera bastante menos (**a medir**, no se promete) |
| Los teléfonos de los clientes pasan por un país **sin decisión de adecuación** de la UE (transferencia internacional: hace falta base jurídica y garantías, p. ej. cláusulas contractuales tipo y evaluación de impacto de la transferencia) | Los datos se quedan en el EEE. Desaparece la transferencia internacional por este tramo |

Objetivo de laboratorio tras migrar: **menos de 1 s con la sesión reutilizada**. Se acepta solo si lo dicen las medidas de antes y después.

## Antes de decidir: medir

1. Con la versión 1.2.0, en el VPS actual: `sudo mobilink-access diagnostico latencia reus-puerta-01 20`. Apuntar mediana y p95 de las consultas con conexión **reutilizada** y con conexión **nueva** (la 1.2.0 las separa). Si las «siguientes» no reutilizan la conexión, arreglar eso primero ([LATENCIA.md](LATENCIA.md)): puede bajar mucho sin mover nada.
2. En la consola de RMS: en qué región está el Hub de la VPN y si se puede elegir uno en la UE.
3. Desde un VPS de prueba en la UE **sin** credenciales del router ni la VPN de producción: `ping`/`mtr` hacia el Hub de RMS de la UE y `curl -w` hacia Render. Solo red, nada del router.

## Riesgos

| Riesgo | Mitigación |
|---|---|
| Dos pasarelas a la vez con la misma VPN o el mismo router | Nunca dos pasarelas en modo real con el mismo dispositivo. La nueva arranca en **SIMULACIÓN** hasta el corte |
| Cambia la IP de la VPN del VPS: el router o la VPN la rechazan | Se da de alta un cliente VPN nuevo en RMS para el VPS nuevo; el antiguo no se toca hasta el final |
| La huella o el nombre del router cambian de resolución | `diagnostico tls` en el VPS nuevo antes del corte; mismo `/etc/hosts`/certificado fijado |
| Cloudflare: el túnel apunta al VPS viejo | Un túnel **nuevo** para el VPS nuevo; el cambio es mover el nombre público de un túnel al otro (vuelta atrás = moverlo de vuelta) |
| Secretos copiados por canales inseguros | Se generan de nuevo en el VPS nuevo (secreto de firma nuevo, token de servicio de Cloudflare nuevo), con autorización. Nada por chat ni correo |
| Ficheros de idempotencia y registro de operaciones | Se archivan del VPS viejo (copia cifrada). La pasarela nueva empieza con los suyos; Mobilink no depende de ellos |

## Procedimiento propuesto

Todo en laboratorio (el dispositivo sigue en LABORATORIO en Mobilink y en el registro de la pasarela).

1. ⛔ Contratar el VPS en la UE (OVHcloud Francia o Alemania). Ubuntu LTS, SSH solo con clave, UFW como el actual (sin abrir puertos de entrada: el túnel sale).
2. ⛔ Alta en RMS de un cliente VPN para el VPS nuevo (con el Hub de la UE si se puede). No tocar la VPN del VPS actual.
3. Instalar la pasarela con [GUIA-VPS.md](GUIA-VPS.md), pasos 1 a 7, en **SIMULACIÓN**. `sudo mobilink-access listo` → LISTO.
4. `diagnostico tls` y `diagnostico latencia` contra el router real desde el VPS nuevo (solo lectura). Comparar con las medidas del VPS actual.
5. ⛔ Túnel de Cloudflare nuevo para el VPS nuevo, con Access y el token de servicio **nuevo**.
6. ⛔ Ventana de cambio (con el dispositivo en laboratorio):
   1. parar la pasarela del VPS viejo (`systemctl stop`);
   2. en Render, cambiar `ACCESS_GATEWAY_URL`/`ACCESS_GATEWAY_SECRET`/token de Cloudflare a los del VPS nuevo;
   3. en el panel: «Probar conexión» y una apertura de **simulación**; luego, con autorización, el modo real y la prueba 11 de [PRUEBAS-LABORATORIO.md](PRUEBAS-LABORATORIO.md) con alguien mirando el LED.
7. Mantener el VPS viejo parado (no borrado) 2 semanas.

## Vuelta atrás

En cualquier punto antes del paso 7: parar la pasarela nueva, volver a poner en Render las variables del VPS viejo y arrancar el servicio viejo (`systemctl start mobilink-access-server`, `mobilink-access listo`). Nada en Mobilink ni en Supabase cambia con la migración: la base no se toca.

## Cómo se medirá el resultado

- `diagnostico latencia … 20` en los dos VPS, el mismo día y a la misma hora: mediana y p95, reutilizada y nueva.
- 10 aperturas de **simulación** desde el panel: latencia que guarda Mobilink (tramo Render ↔ pasarela).
- Con autorización, 5 aperturas reales en laboratorio: `enPasarelaMs`, `latenciaMs` y `tiempos` del registro de operaciones, y la latencia del panel.
