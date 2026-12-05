/**
 * Entrada propia del portal del conductor (`/conductor`).
 *
 * El panel (`main.tsx` → `App`) pesa más de 2 MB: un conductor con mala
 * cobertura no puede esperar a descargarlo para ver una pantalla de seguridad
 * y un botón. Esta entrada solo carga React y el portal. El panel no cambia:
 * su entrada, sus rutas y su `index.html` siguen siendo los mismos.
 */
import React from "react";
import ReactDOM from "react-dom/client";

import DriverPortalPage from "./pages/DriverPortalPage";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <DriverPortalPage />
  </React.StrictMode>
);
