# Seguridad de Telemática

Estado: lo de los apartados 1 a 4 está **desarrollado y probado** (pruebas
automáticas y simulador). TLS con un equipo real y APN privado: **sin
validar**.

## 1. Cifrado no es autenticación

- **Cifrado (TLS):** nadie en el camino lee ni modifica los datos. En el
  FMC650, TLS autentica **al servidor ante el equipo** (el equipo lleva el
  certificado raíz como `root.pem`). No autentica al equipo.
- **Autenticación del equipo:** demostrar que quien envía es de verdad ese
  FMC650. El protocolo de Teltonika **no tiene secreto compartido**: el equipo
  solo envía su IMEI. Un IMEI se lee en la etiqueta, en la caja o en el
  tráfico sin cifrar.

**La identificación por IMEI no es suficiente**, y el diseño no confía solo en
ella.

## 2. Qué protege hoy al receptor

| Medida | Qué evita | Dónde |
|---|---|---|
| Lista de equipos autorizados | Que entre cualquier IMEI. Solo `autorizado` recibe `01` | `tel_dispositivos.estado` |
| Una conexión por IMEI | Dos emisores simultáneos con el mismo IMEI: el segundo cierra al primero y queda anotado como `sustituida`, visible en el diagnóstico | `servidor.ts` |
| Límites por IP, por conexión y globales | Agotamiento por muchas conexiones o saludos | `PROTOCOLO_TCP.md` §6 |
| Tamaño máximo de paquete | Reservas de memoria enormes con una longitud falsa | `TEL_MAX_DATOS_PAQUETE` |
| Tiempos de espera | Conexiones que no saludan o se quedan colgadas | `TEL_ESPERA_*` |
| CRC y decodificación estricta | Datos corruptos o manipulados sin cuidado; tres CRC malos seguidos cierran | `protocolo/` |
| Rechazos guardados con límite | Que un atacante llene la base con basura | `TEL_MAX_RECHAZOS_GUARDADOS_POR_MINUTO` |
| Comandos solo de lectura, apagados por defecto | Que Mobilink cambie el equipo o toque el CAN: la lista blanca está en la API, en el receptor y en un `CHECK` de la base, y sin `TEL_COMANDOS=1` no sale nada | `protocolo/codec12.ts`, migración 0005 |
| Panel solo para super-admin y filtrado por empresa | Que una empresa vea los equipos de otra; los equipos sin empresa y los IMEI rechazados solo con «Todas» | `integration-hub/api/teltonika.ts` |
| Protocolo PROXY | Conocer la IP real detrás del balanceador para limitar por IP | `TEL_PROTOCOLO_PROXY` |
| Registro sin secretos | La cadena de conexión no se escribe nunca; los mensajes de error de protocolo no incluyen datos del paquete | `registro.ts`, `config.ts` (`resumenSinSecretos`) |
| Métricas | Ver ataques o fallos: saludos rechazados, CRC, cierres por motivo | `/metricas` |

Con todo esto, alguien que conozca un IMEI autorizado **podría enviar
registros falsos** mientras el equipo real no esté conectado. Los apartados 4
y 5 reducen ese riesgo; solo el APN privado lo cierra de verdad.

## 3. Base de datos: usuario propio de permisos mínimos

El receptor **no usa** la clave de servicio de Supabase ni el usuario
`postgres`, ni `DATABASE_URL`.

- Rol `tel_receptor` (`0004_fase1_permisos.sql`), **sin login**. Solo puede:
  - leer `id`, `imei` y `estado` de `tel_dispositivos` (no las notas ni la
    empresa);
  - insertar en `tel_conexiones` y actualizar sus contadores y cierre;
  - **solo insertar** en `tel_paquetes` y `tel_registros`: no puede leer el
    histórico, ni corregirlo, ni borrarlo;
  - leer y mantener `tel_estado_actual`;
  - leer `tel_migraciones` y ejecutar las dos funciones de particiones.
- Ningún permiso sobre ninguna otra tabla de Mobilink. Probado en
  `esquema.integration.test.ts`: el rol no puede leer `tc_vehiculos` ni las
  columnas no concedidas.
- El usuario con contraseña se crea **a mano en cada entorno** y hereda de
  `tel_receptor` (`DESPLIEGUE.md`). Staging y producción tienen usuarios y
  contraseñas distintos. Ninguna credencial está en el repositorio.
- El receptor **se niega a arrancar** si el usuario es superusuario o se salta
  RLS (`rolsuper` o `rolbypassrls`). Solo en desarrollo y pruebas se puede
  permitir con `TEL_PERMITIR_ROL_ADMINISTRADOR=1`.
- En staging y producción la conexión a la base **va cifrada** por obligación;
  con `TEL_BD_SSL=verificar` además se comprueba el certificado con la CA de
  Supabase (`TEL_BD_CA`).

### RLS en las tablas nuevas

Todas las tablas `tel_*` y sus particiones tienen RLS activado y ningún
permiso para `anon` ni `authenticated`. La migración 0004 termina con una
comprobación que falla si alguna tabla `tel_*` quedara sin RLS. Las políticas
por empresa (`empresa_id`) se escribirán cuando haya algo que leer desde el
panel; hasta entonces nadie lee telemática desde el navegador.

### Funciones: nadie las ejecuta salvo quien se nombra

En PostgreSQL, `EXECUTE` sobre una función nueva se concede a `PUBLIC` por
defecto, y Supabase lo concede además a `anon` y `authenticated`: cualquier
función de `public` queda expuesta en `/rest/v1/rpc/` a quien tenga la clave
pública. La migración 0004 retira `EXECUTE` de todas las funciones `tel_*` a
`PUBLIC`, `anon`, `authenticated` y `service_role`, y solo lo concede a
`tel_receptor` en las dos que necesita. Termina con una comprobación que falla
si alguna sigue abierta. Las `SECURITY DEFINER` fijan `search_path`.

Este hueco se encontró al revisar esta documentación contra el código y se
corrigió antes del primer despliegue; hay una prueba que lo vigila.

## 4. Separación de entornos

- `TEL_ENTORNO` (`desarrollo`, `pruebas`, `staging`, `produccion`) cambia las
  reglas: en staging y producción la base va cifrada y no se admite un rol
  administrador.
- **[abierta]** ¿Staging y producción comparten base? Si comparten, los equipos
  de staging deben marcarse `simulado = true` y el usuario de staging debería
  ser otro. Recomendación: base distinta para staging, como ya tiene Render.
- Los equipos del simulador se marcan `simulado = true`.

## 5. Medidas de la Fase 2 en adelante

| Medida | Qué añade | Estado |
|---|---|---|
| TLS con CA privada propia, terminado en el receptor (`TEL_TLS_CERTIFICADO`, `TEL_TLS_CLAVE`) | Cifrado; el equipo comprueba que habla con nuestro servidor | Desarrollado y probado con el simulador. **Sin probar con un FMC650**: firmware ≥ 03.01.00.Rev.09, parámetro 2020. Versión de TLS, suites y comportamiento con certificados caducados no documentados |
| Comprobación IMEI ↔ ICCID | El ICCID de la SIM (AVL 219–221) tiene que ser el registrado. Sube el listón; no es una credencial | Diseñada |
| Detección de anomalías | Saltos de posición imposibles, horas incoherentes, sustituciones frecuentes | Diseñada |
| **APN privado** con filtrado por IP de la SIM | La red móvil autentica al equipo: el tráfico solo puede venir de esa SIM | Investigado (`FASE_0_1_REVISION_TECNICA.md`). Lo natural es terminar el túnel en un VPS; en Fly.io no hay vía documentada |
| mTLS (certificado por equipo) | Autenticación criptográfica del equipo | **No documentado** para Codec 8 sobre TCP. Pregunta a Teltonika |

Orden de solidez: APN privado > mTLS (si existiera) > TLS + lista + ICCID +
anomalías.

## 6. En el equipo

Configurar en todos (`MANUAL_CONFIGURACION_FMC650.md`):

- **Usuario y contraseña de SMS.** Sin ellos, cualquiera que conozca el número
  de la SIM puede redirigir el equipo a otro servidor.
- **Números autorizados** para SMS.
- **Palabra clave (keyword) del configurador**, para que no se pueda
  reconfigurar por USB.
- PIN de la SIM.

## 7. Las tablas antiguas sin RLS

Fuera del alcance de esta fase, por instrucción expresa. Situación a 6 de
diciembre de 2026: **199 de las 543 tablas de `public` no tienen RLS** (el
documento `docs/FASE0_tablas_sin_rls.md` contaba 146 en septiembre). Todo lo
que Supabase expone por su API REST con la clave `anon` puede leerse en esas
tablas si tienen permisos concedidos.

Propuesta independiente, para aprobar aparte:

1. Inventario: de las 199, cuáles tienen permisos para `anon` o
   `authenticated` (las que no, no están expuestas por la API).
2. Por tabla: activar RLS sin políticas en las que solo usa el servidor (que
   entra como propietario y no se ve afectado), y escribir políticas en las que
   lee el panel o las apps.
3. Por tandas pequeñas, con prueba en staging, empezando por las que tienen
   datos personales.
4. Una comprobación en la CI que falle si aparece una tabla nueva sin RLS.

Nada de esto se ha hecho.
