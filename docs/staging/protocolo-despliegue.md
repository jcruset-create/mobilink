# Protocolo permanente de despliegue (propuesta, Fase 1.4)

Norma para cualquier desarrollo de Mobilink a partir de ahora. **No cambia la
configuración de despliegue de producción**: el servicio `mobilink` sigue
desplegando `main` automáticamente. Lo que cambia es qué se exige **antes**
de que algo llegue a `main`.

| # | Paso | Quién | Cómo se demuestra |
|---|---|---|---|
| 1 | **Rama independiente** por desarrollo, a partir de `main` actualizado | quien desarrolla | nombre de rama y PR propio; nada de mezclar temas |
| 2 | **Pruebas unitarias** de lo nuevo | quien desarrolla | `npx vitest run <ficheros>` en verde |
| 3 | **Pruebas de integración** contra base de pruebas (nunca producción) | quien desarrolla | `RUN_DB_TESTS=1 … npx vitest run` en verde, salvo fallos preexistentes documentados |
| 4 | **CI** del PR en verde | GitHub Actions | check `test` en verde en el commit de código |
| 5 | **Integración en staging**: merge del PR en la rama `staging` y *Manual Deploy* | quien desarrolla | despliegue `live` en Render; `[STAGING]` en el log |
| 6 | **No regresión** en staging: la suite completa sobre la rama `staging` y una vuelta por las pantallas tocadas | quien desarrolla | resultado de la suite; capturas o notas |
| 7 | **Validación funcional** en staging, con usuarios operativos (no solo superadministrador) y, si aplica, desde móviles físicos | el responsable funcional | guion de pruebas marcado |
| 8 | **Autorización expresa** del responsable | el responsable | mensaje explícito: «autorizo el merge de #N» |
| 9 | **Merge controlado** a `main`, de uno en uno, con el diff contra `main` revisado (CLAUDE.md §4) | quien desarrolla | PR mergeado; nada ajeno en el diff |
| 10 | **Verificación del despliegue** en producción | quien desarrolla | `GET /api/health` con el commit nuevo; logs sin errores de arranque; comprobación de solo lectura si aplica |
| 11 | **Monitorización y reversión**: vigilar 24 h; si algo falla, revertir el commit (o apagar la variable de activación) | quien desarrolla | procedimiento de reversión escrito en el PR |

**Excepciones**: un arreglo urgente de producción puede saltarse el paso 7,
pero **nunca** el 8 ni el 10.

## Propuesta de texto para `CLAUDE.md`

> **No se ha aplicado.** Para incorporarlo, añadir esta sección a `CLAUDE.md`
> en un PR aparte, cuando se autorice.

```markdown
## 7. Staging: todo pasa por el entorno de pruebas antes de `main`

Existe un entorno permanente de pruebas, **Mobilink Staging**
(`https://mobilink-staging.onrender.com`, servicio Render `mobilink-staging`,
rama `staging`, proyecto Supabase propio). Ver `docs/staging/README.md`.

Flujo obligatorio para cualquier desarrollo:

1. Rama independiente y PR propio.
2. Pruebas unitarias y de integración (nunca contra producción).
3. CI en verde.
4. Merge del PR en la rama `staging` (nunca `staging` en `main`) y Manual
   Deploy en Render.
5. No regresión y validación funcional en staging, con usuarios operativos.
6. **Autorización expresa** antes del merge a `main`. Esto sustituye al
   «se abre el PR y se mergea en cuanto la CI esté verde» del §4.
7. Merge de uno en uno, verificación del despliegue y vigilancia 24 h, con
   la reversión preparada.

En staging:
- No se copian datos ni credenciales de producción.
- El servicio lleva `MOBILINK_ENTORNO=staging`, que corta toda salida real
  (`server/core/entornoPruebas.ts`). No quitarla nunca.
- Nunca `push --force` a `staging`; antes de mergear, `git pull origin staging`.
```
