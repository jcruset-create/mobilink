# Lista de comprobación de instalación

Para el instalador. Una copia por vehículo. Configuración del equipo en
`MANUAL_CONFIGURACION_FMC650.md`.

> **Seguridad, siempre:**
> - **No tocar el sistema de frenado ni el EBS**, ni la toma ISO 7638.
> - **No activar ninguna escritura en el CAN** (Manual CAN Commands ni Requests).
> - **No desconectar antenas con el equipo encendido.**
> - Conectar y desconectar el CAN con el contacto quitado.
> - Ante cualquier testigo o avería nueva en el cuadro: desconectar el CAN y avisar.

## 1. Antes de ir

- [ ] Equipo FMC650 con firmware 03.01.01.rev.23 o posterior
- [ ] IMEI, número de serie y firmware anotados
- [ ] SIM instalada, con datos, PIN anotado; operador y APN conocidos
- [ ] IMEI dado de alta en Mobilink **y autorizado**
- [ ] Configuración del perfil cargada desde el `.cfg` de referencia y
      comprobada en banco (conecta y envía)
- [ ] Usuario y contraseña de SMS, números autorizados y palabra clave puestos
- [ ] Para el perfil FMS: comprobado en banco con analizador que el equipo no
      emite (`FASE_0_1_REVISION_TECNICA.md` §5.3)
- [ ] Material: antenas, cableado, fusible, bridas, ECAN02 si se usa,
      multímetro, cámara

## 2. En el vehículo

- [ ] Vehículo identificado en Mobilink (el mismo que se va a asignar)
- [ ] Contacto quitado
- [ ] Ubicación del equipo: fija, seca, lejos de calor y de piezas móviles
- [ ] Alimentación permanente con fusible, masa a chasis, contacto al cable
      de contacto del equipo
- [ ] Tensión medida con multímetro y anotada
- [ ] Antena GNSS con vista al cielo; antena móvil lejos de la GNSS
- [ ] Perfil FMS: conexión **solo** al conector FMS previsto por el fabricante
      del vehículo (preferible con ECAN02, sin cortar cables)
- [ ] Perfil FMS: resistencia del bus medida sin contacto; terminación del
      equipo según la medida
- [ ] Perfil FMS: CAN1 en Silent, nada en CAN2
- [ ] Perfil sin FMS: nada conectado al CAN

## 3. Verificación (con Mobilink)

- [ ] Conexión TCP vista en Mobilink (aceptada, con el IMEI correcto)
- [ ] Llegan registros y se confirman
- [ ] Posición válida (satélites > 4) y razonable
- [ ] Tensión de alimentación (AVL 66) coherente con el multímetro
- [ ] Contacto (239): cambia al dar y quitar contacto
- [ ] Perfil FMS: llegan datos del bus; odómetro 192 con origen 48 = 4, o
      anotado que no llega
- [ ] Ninguna avería nueva en el cuadro
- [ ] TPMS (si procede): llegan todas las ruedas

Con el diagnóstico de solo lectura:
`TEL_DIAGNOSTICO_URL=… npx tsx scripts/telematica-diagnostico.ts --imei <IMEI>`

## 4. Cierre

- [ ] Fotos: equipo montado, conexiones, antenas, etiqueta con IMEI
- [ ] **Foto del cuadro con el kilometraje**, con hora: es la referencia de
      la comparación de kilometraje
- [ ] `odoset` con la lectura del cuadro (en la unidad comprobada en banco)
- [ ] Firma del responsable del vehículo
- [ ] Informe de la instalación entregado
