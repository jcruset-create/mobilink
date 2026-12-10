/**
 * Mobilink Driver · el mapa del portal, aparte para cargarlo solo cuando hace falta.
 *
 * Leaflet y sus estilos pesan; el conductor no los necesita hasta que hay una
 * posición que enseñar. El portal lo importa con `lazy()`, así que la primera
 * pantalla aparece sin esperar al mapa.
 */

import { useEffect } from "react";
import { CircleMarker, MapContainer, TileLayer, useMap, useMapEvents } from "react-leaflet";
import "leaflet/dist/leaflet.css";

function Recentrar({ lat, lng }: { lat: number; lng: number }) {
  const map = useMap();
  useEffect(() => { map.setView([lat, lng], Math.max(map.getZoom(), 16)); }, [lat, lng, map]);
  return null;
}

function AlTocar({ onTocar }: { onTocar: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onTocar(e.latlng.lat, e.latlng.lng) });
  return null;
}

export default function MapaUbicacion(p: { lat: number; lng: number; colorPunto: string; onTocar: (lat: number, lng: number) => void }) {
  return (
    <MapContainer center={[p.lat, p.lng]} zoom={16} style={{ height: "100%", width: "100%" }} attributionControl={false}>
      <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
      <CircleMarker center={[p.lat, p.lng]} radius={11} pathOptions={{ color: "#fff", weight: 3, fillColor: p.colorPunto, fillOpacity: 1 }} />
      <Recentrar lat={p.lat} lng={p.lng} />
      <AlTocar onTocar={p.onTocar} />
    </MapContainer>
  );
}
