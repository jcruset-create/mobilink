# Arquitectura de Telemática

Estado: **Fase 1 desarrollada y probada con simulador. Nada validado con un
FMC650 real. Nada desplegado.**

## 1. Principio

Mobilink no se convierte en «otra plataforma GPS». La telemática existe para
neumáticos, kilometraje automático y mantenimiento; el GPS es complementario.
Teltonika entra como un proveedor más, junto a Movertis y Webfleet, y la
arquitectura queda abierta a otros fabricantes.

## 2. Piezas

```
 FMC650 ──TCP (Codec 8 / 8E)──► Receptor TCP ──INSERT──► PostgreSQL (Supabase)
  (vehículo)                   (Docker, aparte)           tablas tel_*
                                                              │
                                   Fase 2: procesador ◄───────┘ cola en tel_paquetes
                                   (dentro de Mobilink)  ──► Integration Hub,
                                                             TyreControl (sin tocar
                                                             km_actual: ver
                                                             KILOMETRAJE_PARALELO.md)
```

| Pieza | Dónde | Fase | Estado |
|---|---|---|---|
| Receptor TCP | `server/telematica/receptor/`, imagen `server/telematica/Dockerfile` | 1 | Desarrollado, probado con simulador |
| Protocolo (Codec 8/8E, CRC, IMEI) | `server/telematica/protocolo/` | 1 | Desarrollado, probado con los vectores oficiales y el simulador |
| Esquema `tel_*` | `supabase/migrations/telematica/` | 1 | Probado en PostgreSQL 16 local y en CI (16 y 17). **No aplicado en producción** |
| Catálogo AVL | `server/telematica/catalogo/` | 1 | Desarrollado; ningún identificador validado en hardware |
| Simulador | `server/telematica/simulador/`, `scripts/telematica-simular.ts` | 1 | Desarrollado |
| Diagnóstico | `scripts/telematica-diagnostico.ts` | 1 | Desarrollado, solo lectura |
| Procesador de la cola | — | 2 | No empezado |
| Asignaciones equipo ↔ vehículo | — | 2 | Diseñado (`DECISIONES_TECNICAS.md`) |
| Kilometraje en paralelo | — | 3 | Diseñado (`KILOMETRAJE_PARALELO.md`) |
| TPMS | — | 4 | En estudio (`INTEGRACION_TPMS.md`) |
| EBS | — | independiente | En estudio (`INTEGRACION_EBS.md`) |
| Asistente de instalación | — | posterior | Diseño funcional (`ASISTENTE_INSTALACION.md`) |

## 3. Por qué el receptor va aparte

- Los equipos mantienen conexiones TCP abiertas durante horas. El servicio web
  de Render reinicia en cada despliegue y no admite TCP crudo.
- Un fallo del receptor no puede tumbar Mobilink, ni al revés.
- El receptor no importa nada de Mobilink: ni `server/index.ts`, ni
  `server/db.ts`, ni el cliente de Supabase. Solo `pg`.
- Entra en la base con su propio usuario de permisos mínimos
  (`SEGURIDAD.md`), no con la clave de servicio.

## 4. El camino de un paquete

1. El equipo abre TCP y envía su IMEI. El receptor lo busca en
   `tel_dispositivos` (con caché corta) y contesta `01` solo si está
   **autorizado**; si no, `00`, anota el intento en `tel_conexiones` y cierra.
2. El equipo envía un paquete AVL. El receptor comprueba longitud y CRC y lo
   decodifica.
3. En **una transacción**: inserta los registros en `tel_registros` (los
   repetidos se ignoran), el paquete bruto en `tel_paquetes` y actualiza
   `tel_estado_actual`.
4. **Después del COMMIT**, responde con el número de registros. Si la base
   falla, no responde y cierra: el equipo conserva los registros y los
   reenvía en la siguiente conexión.
5. El paquete queda en `tel_paquetes` con `estado_proceso = 'pendiente'` para
   el procesador de la Fase 2.

Detalle del protocolo en `PROTOCOLO_TCP.md`.

## 5. Escala prevista

Un receptor de 256 MB atiende el piloto y varios cientos de equipos: en local
guarda unos 6.000 registros por segundo (simulador, sin red real de por
medio). El cuello de botella será la base, no el receptor. Para más de una
instancia el diseño ya admite varias (cada conexión lleva su `instancia`; una
nueva conexión del mismo IMEI cierra la anterior solo dentro de la misma
instancia: ver `PENDIENTES.md`).

## 6. Lo que no hace

- No envía comandos al equipo (ni Codec 12 de salida ni SMS).
- No escribe en ninguna tabla que no sea `tel_*`.
- No interpreta los valores de E/S: guarda el crudo con su tamaño; la
  interpretación vive en el catálogo y se aplica al leer.
- No calcula kilometraje.
