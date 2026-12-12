# Despliegue del receptor

Estado: **nada desplegado, nada contratado, ninguna migración aplicada en
producción.** Este documento describe cómo se hará cuando lo autoricéis. Cada
paso que toca producción, DNS o un servicio de pago está marcado
**[requiere autorización]**.

## 1. Qué se despliega

Una imagen Docker con un solo fichero (`receptor.mjs`, unos 220 KB) y Node.
No lleva el resto de Mobilink ni ningún secreto.

```bash
# Desde la raíz del repositorio
docker build -f server/telematica/Dockerfile -t mobilink-telematica-receptor .

# Sin Docker: el mismo fichero
bash server/telematica/empaquetar.sh          # → dist-telematica/receptor.mjs
node dist-telematica/receptor.mjs             # con las variables del apartado 3
```

La CI (`.github/workflows/tests-telematica.yml`) construye la imagen, aplica
las migraciones con `psql` a un PostgreSQL 17 desechable, arranca el
contenedor y le envía datos con el simulador en cada cambio del módulo.

## 2. Orden de puesta en marcha

1. **Base de datos** (apartado 4): migraciones y usuario del receptor
   **[requiere autorización]**.
2. **Equipos**: dar de alta los IMEI en `tel_dispositivos` con estado
   `autorizado`.
3. **Receptor** (apartado 6) **[requiere autorización: servicio de pago]**.
4. **Dirección**: el subdominio definitivo está por decidir. Hasta entonces, la
   IP o el nombre que dé el proveedor **[requiere autorización si toca DNS]**.
5. **Equipo de prueba en mesa** (etapa A de `PLAN_PILOTO.md`).

## 3. Variables de entorno

Obligatorias:

| Variable | Valor |
|---|---|
| `TEL_ENTORNO` | `desarrollo`, `pruebas`, `staging` o `produccion` |
| `TEL_DATABASE_URL` | Cadena de conexión del **usuario del receptor** (apartado 4.3). Nunca la de `postgres` ni `DATABASE_URL`. Es un secreto |

Base de datos:

| Variable | Por defecto | Notas |
|---|---|---|
| `TEL_BD_SSL` | `desactivado` en desarrollo | `desactivado`, `sin_verificar` o `verificar`. En staging y producción no se admite `desactivado` |
| `TEL_BD_CA` | — | PEM de la CA de Supabase (contenido, no ruta). Obligatoria con `verificar` |
| `TEL_BD_CONEXIONES` | 4 | Tamaño del pool |
| `TEL_PERMITIR_ROL_ADMINISTRADOR` | 0 | Solo desarrollo y pruebas |

Red:

| Variable | Por defecto | Notas |
|---|---|---|
| `TEL_HOST` / `TEL_PUERTO` | `0.0.0.0` / 5027 | Puerto de los equipos. Valor de prueba: el definitivo se decidirá con el subdominio |
| `TEL_PUERTO_SALUD` / `TEL_HOST_SALUD` | 0 (apagado) / `127.0.0.1` | `/salud` y `/metricas`. No exponer a internet |
| `TEL_PROTOCOLO_PROXY` | 0 | 1 detrás de un balanceador que envíe PROXY v1/v2 (Fly con `proxy_proto`) |
| `TEL_TLS_CERTIFICADO` / `TEL_TLS_CLAVE` | — | PEM, los dos o ninguno. Incompatible con `TEL_PROTOCOLO_PROXY` |
| `TEL_INSTANCIA` | `FLY_MACHINE_ID` o el nombre del host | Se anota en cada conexión |

Comandos Codec 12 de lectura (`PROTOCOLO_TCP.md`, «Codec 12»):
`TEL_COMANDOS` (0: apagado; el receptor no manda nada), `TEL_COMANDOS_ESPERA_MS`
(60000) y `TEL_COMANDOS_INTERVALO_MS` (15000).

La CA de la base puede ir en `TEL_BD_CA` (el PEM entero) o en
`TEL_BD_CA_FICHERO` (una ruta), que es lo cómodo con systemd. Una u otra.

Límites (ver `PROTOCOLO_TCP.md` §6): `TEL_MAX_CONEXIONES` (2000),
`TEL_MAX_CONEXIONES_POR_IP` (500), `TEL_MAX_SALUDOS_POR_IP_Y_MINUTO` (600),
`TEL_MAX_DATOS_PAQUETE` (8192), `TEL_ESPERA_SALUDO_MS` (15000),
`TEL_ESPERA_INACTIVIDAD_MS` (1800000), `TEL_MAX_BYTES_POR_MINUTO` (2097152),
`TEL_MAX_RECHAZOS_SEGUIDOS` (3), `TEL_MAX_RECHAZOS_GUARDADOS_POR_MINUTO` (30),
`TEL_CACHE_IMEI_MS` (30000), `TEL_MESES_DE_PARTICIONES` (3),
`TEL_ESPERA_CIERRE_MS` (10000), `TEL_NIVEL_REGISTRO` (`info`).

Un valor fuera de rango impide arrancar: el receptor sale con **código 78** y
un mensaje que dice qué variable falla, sin abrir el puerto y sin mostrar la
cadena de conexión.

## 4. Base de datos

### 4.1 Antes de aplicar

```sql
-- Solo lectura: confirmar que el espacio tel_ sigue libre y la versión.
select count(*) from pg_class where relname like 'tel\_%' escape '\';
select coalesce(max(version), 0) from tel_migraciones;   -- falla si no existe: es lo esperado la primera vez
select current_setting('server_version');
```

A 6 de diciembre de 2026, producción no tiene nada `tel_` y es PostgreSQL 17.6.

### 4.2 Aplicar **[requiere autorización]**

Los ficheros de `supabase/migrations/telematica/`, **en orden y uno a uno**:

```
0001_registro_de_migraciones.sql
0002_fase1_tablas.sql
0003_fase1_particiones.sql
0004_fase1_permisos.sql
0005_comandos_de_lectura.sql
```

Igual que el resto de migraciones de Mobilink: se pegan en el editor SQL de
Supabase, o con `psql "$URL_ADMIN" -v ON_ERROR_STOP=1 -f <fichero>`.

Cada fichero comprueba que está aplicado el anterior y se registra al
terminar. Después:

```sql
select version, nombre, aplicada_en, veces from tel_migraciones order by version;
-- 5 filas. Y las comprobaciones de RLS de la 0004 y la 0005 no han lanzado ningún error.
```

### 4.3 Usuario del receptor **[requiere autorización]**

Uno por entorno, con una contraseña larga generada en el momento, que no se
guarda en ningún fichero del repositorio:

```sql
create role tel_receptor_produccion login password '<CONTRASEÑA>' in role tel_receptor;
```

Cadena para `TEL_DATABASE_URL` en Supabase (por el pooler en modo sesión, que
admite IPv4):

```
postgresql://tel_receptor_produccion.<REF_DEL_PROYECTO>:<CONTRASEÑA>@<HOST_DEL_POOLER>:5432/postgres
```

El pooler de transacción (puerto 6543) no se recomienda: el receptor usa
transacciones explícitas y cerrojos, y el modo sesión es el que se comporta
como una conexión normal. La CA para `TEL_BD_CA` se descarga del panel de
Supabase (configuración de la base, apartado SSL).

Para cambiar la contraseña: `alter role tel_receptor_produccion password '…'`
y actualizar el secreto del receptor.

### 4.4 Usuario de diagnóstico (opcional)

`scripts/telematica-diagnostico.ts` necesita leer las tablas `tel_*`, cosa que
el receptor no puede. Opciones: usar la conexión de solo lectura de
`scripts/consulta-prod.sh`, o un rol de lectura propio:

```sql
create role tel_lectura nologin;
grant usage on schema public to tel_lectura;
grant select on tel_dispositivos, tel_conexiones, tel_paquetes, tel_registros,
               tel_estado_actual, tel_migraciones to tel_lectura;
-- RLS: hace falta una política de lectura por tabla para este rol.
```

Se dejará como migración 0006 si lo queréis. Mientras tanto, en producción
basta `scripts/consulta-prod.sh`: su rol se salta RLS y es de solo lectura.

### 4.5 Particiones

El receptor crea las de los próximos `TEL_MESES_DE_PARTICIONES` meses al
arrancar y cada 12 horas. Como respaldo, si no hubiera receptor durante meses,
`pg_cron` (instalado en producción) puede llamar a la misma función
**[requiere autorización]**:

```sql
select cron.schedule('telematica-particiones', '17 3 * * *', $$select tel_asegurar_particiones(3)$$);
```

### 4.6 Recuperación

| Situación | Qué hacer |
|---|---|
| Una migración falla a medias | Corregir la causa y **volver a aplicar el mismo fichero**: son idempotentes. `tel_migraciones` solo registra las que terminan |
| Se aplicó una migración por error | No se deshace con `drop`. Se para el receptor y se escribe una migración nueva que corrija |
| El receptor no arranca por esquema | Sale con código 78 y lista las migraciones que faltan. Aplicarlas |
| La base no responde | El receptor no confirma nada y cierra las conexiones. Los equipos guardan los registros y los reenvían al volver. No se pierde nada mientras quepan en la memoria del equipo |
| Hay que retirar Telemática entera | Parar el receptor y dejar las tablas: no molestan a nada. Su borrado sería una operación destructiva que pediría autorización aparte |

## 5. Comprobar que funciona

```bash
curl -s http://127.0.0.1:<TEL_PUERTO_SALUD>/salud      # 200 con versión de esquema y particiones
curl -s http://127.0.0.1:<TEL_PUERTO_SALUD>/metricas | grep ^tel_

# Con un IMEI de prueba dado de alta como simulado:
npx tsx scripts/telematica-simular.ts --imei 000000000000001 --host <HOST> --puerto <PUERTO> --registros 50

TEL_DIAGNOSTICO_URL=… npx tsx scripts/telematica-diagnostico.ts --imei <IMEI>
```

El simulador prueba el receptor, no un vehículo: ver `PRUEBAS_ACEPTACION.md`.

## 6. Dónde se ejecuta

### Opción recomendada para la primera conexión: el VPS existente **[requiere autorización]**

El VPS de OVHcloud de la pasarela de Accesos, sin contratar nada. Servicio
systemd propio, sin Docker, con el paquete probado por la CI. Todo en
`server/telematica/despliegue/vps/` y el procedimiento en
`PRIMERA_CONEXION_REAL.md` §4.

### Opción aprobada antes para el piloto: Fly.io, provisional **[requiere autorización]**

Sujeta a verificar precios, conectividad y condiciones. Lo que se sabe, todo
de extractos de buscador (las páginas de Fly no se pudieron abrir):

- TCP crudo necesita una **IPv4 dedicada** (de pago, unos 2 $/mes).
- Una máquina `shared-cpu-1x` de 256 MB, unos 2 $/mes. Total del orden de
  4 $/mes.
- La región de Madrid (`mad`) figura como retirada; candidatas: París (`cdg`),
  Fráncfort (`fra`), Ámsterdam (`ams`). Elegir la más cercana a la base.
- Hay que desactivar el apagado automático (`auto_stop_machines = "off"`).
- Un despliegue corta las conexiones abiertas: los equipos reconectan solos,
  pero conviene desplegar fuera de horas.
- Por probar: si el proxy corta conexiones inactivas largas (se ha citado
  60 s). Si lo hace, el equipo tiene que enviar con más frecuencia o hay que
  cambiar de proveedor.

Plantilla, no usada: `server/telematica/fly.ejemplo.toml`. Los secretos van
con `fly secrets set TEL_DATABASE_URL=…`, nunca en el fichero.

### Alternativa: un VPS con Docker

`docker run` con las mismas variables (`--env-file` fuera del repositorio) y
`--restart unless-stopped`. Es la opción natural si se adopta un APN privado,
porque el túnel del operador (OpenVPN o IPsec) se termina en el propio
servidor (`SEGURIDAD.md` §5).

## 7. Staging y producción

- Usuarios de base distintos (`tel_receptor_staging`, `tel_receptor_produccion`).
- `TEL_ENTORNO` distinto.
- Equipos de prueba marcados `simulado = true`.
- **[abierta]** Si staging tiene su propia base: recomendable.
