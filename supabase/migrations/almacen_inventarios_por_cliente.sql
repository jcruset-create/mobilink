-- ============================================================
-- Almacén — Inventarios por cliente
--
-- Hasta ahora un inventario era siempre de una ubicación entera: arrastraba
-- el stock de todos los clientes que tuvieran gomas en ese almacén. Contar
-- las de un solo cliente obligaba a ignorar a mano el resto de líneas, y dos
-- inventarios del mismo almacén el mismo día eran indistinguibles en la lista.
--
-- Se guarda el cliente en el propio inventario (no solo como filtro de
-- pantalla) para que se vea después en la lista, en el conteo y en la
-- auditoría.
--
--   cliente_id null  -> inventario de la ubicación entera (comportamiento
--                       de siempre; es el valor por defecto en la pantalla).
--   cliente_id       -> solo las líneas de ese cliente en esa ubicación.
--
-- No toca inventario_lineas, que ya guarda su propio cliente_id por línea.
-- Idempotente.
-- ============================================================

alter table inventarios
  add column if not exists cliente_id uuid references clientes(id) on delete restrict;

create index if not exists idx_inventarios_cliente on inventarios (cliente_id);

comment on column inventarios.cliente_id is
  'Cliente al que se limita el inventario. Null = la ubicación entera, todos los clientes.';
