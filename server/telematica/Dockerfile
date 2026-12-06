# syntax=docker/dockerfile:1
#
# Imagen del receptor TCP de Telemática.
#
# Se construye desde la RAÍZ del repositorio (necesita package.json para las
# versiones exactas de esbuild y de pg):
#
#   docker build -f server/telematica/Dockerfile -t mobilink-telematica-receptor .
#
# No contiene credenciales ni configuración: todo llega por variables de
# entorno (ver docs/telematica/DESPLIEGUE.md). No lleva el resto de Mobilink:
# ni el panel, ni server/index.ts, ni la clave de servicio de Supabase.
#
# La versión de Node es la de .node-version; si cambia allí, cambiarla aquí.

FROM node:24.14.1-bookworm-slim AS construccion
WORKDIR /app
COPY package.json package-lock.json ./
# Sin scripts de instalación: aquí solo hacen falta esbuild y pg, y ninguno de
# los dos los necesita.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY server/telematica ./server/telematica
RUN bash server/telematica/empaquetar.sh /salida

FROM node:24.14.1-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=construccion /salida/receptor.mjs ./receptor.mjs
# Usuario sin privilegios (viene en la imagen oficial). El puerto por defecto,
# 5027, está por encima de 1024 y no necesita ser root.
USER node
EXPOSE 5027
# Node como proceso 1 recibe el SIGTERM directamente; el receptor lo atiende y
# cierra las conexiones con orden antes de salir.
CMD ["node", "receptor.mjs"]
