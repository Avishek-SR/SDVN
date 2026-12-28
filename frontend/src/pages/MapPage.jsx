import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import {
  MapContainer,
  TileLayer,
  Polyline,
  Polygon,
  Marker,
  Popup,
  ZoomControl,
  useMap,
  Circle,
} from "react-leaflet";
import L from "leaflet";
import PerspectiveTwin3D from "../components/PerspectiveTwin3D";
import VehicleTwinPanel from "../components/VehicleTwinPanel";
import "./pages.css";
import "./MapPage.css";

// Fix Leaflet default icon path issue with Vite/webpack
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
});

const HMM_COLORS = {
  EXCELLENT: "#22c55e",
  GOOD: "#3b82f6",
  DEGRADING: "#f59e0b",
  CRITICAL: "#ef4444",
};

const ROAD_CONGESTION_COLORS = {
  gridlock: "#dc2626",
  heavy: "#ef4444",
  moderate: "#f59e0b",
  light: "#38bdf8",
  free: "#3b82f6",
};

function tlsSignalHex(color) {
  if (color === "green") return "#22c55e";
  if (color === "yellow") return "#f59e0b";
  if (color === "red") return "#ef4444";
  return "#64748b";
}

// ─── Speed-based colours ─────────────────────────────────────────────────────
function vehicleColors(vehicle, isSelected) {
  if (isSelected) return { fill: "#60a5fa", stroke: "#1d4ed8" };
  if (vehicle.speed < 0.5) return { fill: "#ef4444", stroke: "#991b1b" };
  if (vehicle.speed < 5) return { fill: "#f59e0b", stroke: "#92400e" };
  return { fill: "#22c55e", stroke: "#14532d" };
}

// ─── SVG car DivIcon for Leaflet ─────────────────────────────────────────────
function createCarIcon(vehicle, isSelected) {
  const { fill, stroke } = vehicleColors(vehicle, isSelected);
  const angle = vehicle.angle ?? 0;
  const s = isSelected ? 1.35 : 1;
  const w = Math.round(20 * s);
  const h = Math.round(32 * s);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 32" width="${w}" height="${h}">
    <rect x="2" y="6" width="16" height="20" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>
    <rect x="4" y="8" width="12" height="7" rx="1.5" fill="rgba(255,255,255,0.55)"/>
    <rect x="4" y="19" width="12" height="5" rx="1.5" fill="rgba(255,255,255,0.3)"/>
    <rect x="4" y="3" width="12" height="4" rx="2" fill="${fill}" stroke="${stroke}" stroke-width="1"/>
    <rect x="4" y="26" width="12" height="3" rx="2" fill="${fill}" stroke="${stroke}" stroke-width="1"/>
    <rect x="3" y="4" width="4" height="2.5" rx="1" fill="#facc15"/>
    <rect x="13" y="4" width="4" height="2.5" rx="1" fill="#facc15"/>
    <rect x="3" y="26.5" width="4" height="2" rx="1" fill="#ef4444"/>
    <rect x="13" y="26.5" width="4" height="2" rx="1" fill="#ef4444"/>
    <rect x="0" y="8" width="3" height="6" rx="1.5" fill="#374151"/>
    <rect x="0" y="18" width="3" height="6" rx="1.5" fill="#374151"/>
    <rect x="17" y="8" width="3" height="6" rx="1.5" fill="#374151"/>
    <rect x="17" y="18" width="3" height="6" rx="1.5" fill="#374151"/>
  </svg>`;

  const selectionRing = isSelected
    ? `<div style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);
         width:${w + 16}px;height:${h + 16}px;border-radius:50%;
         border:2px solid #3b82f6;background:rgba(59,130,246,0.12);pointer-events:none;"></div>`
    : "";

  const html = `<div style="
    position:relative;
    width:${w}px;height:${h}px;
    transform:rotate(${angle}deg);
    transform-origin:center;
    filter:drop-shadow(0 2px 4px rgba(0,0,0,0.4));
  ">
    ${selectionRing}
    ${svg}
  </div>`;

  return L.divIcon({
    html,
    className: "",
    iconSize: [w, h],
    iconAnchor: [w / 2, h / 2],
    popupAnchor: [0, -h / 2],
  });
}

// ─── Leaflet helpers: auto-fly & invalidate container size on split toggle ────
function FlyToCenter({ center }) {
  const map = useMap();
  useEffect(() => {
    if (center) {
      map.flyTo([center[1], center[0]], 15, { duration: 1.0 });
    }
  }, [center, map]);
  return null;
}

function ResizeSync({ trigger }) {
  const map = useMap();
  useEffect(() => {
    const id = setTimeout(() => map.invalidateSize(), 60);
    return () => clearTimeout(id);
  }, [trigger, map]);
  return null;
}

// ─── Leaflet street map overlay ───────────────────────────────────────────────
function LeafletMap({
  network,
  vehicles,
  selected,
  onSelect,
  roadsideUnits,
  showRsuCircles,
  mobilityGeoTrajectories,
  viewMode,
  theme = "dark",
}) {
  const isLight = theme === "light";
  const center = network?.geo_center
    ? [network.geo_center[1], network.geo_center[0]]
    : [12.9716, 77.5946];

  const roads = (network?.edges ?? []).filter(
    (e) => e.shape_lonlat && e.shape_lonlat.length >= 2
  );
  const geoBuildings = (network?.buildings ?? []).filter(
    (b) => b.shape_lonlat && b.shape_lonlat.length >= 3
  );

  const selectedGeoVeh = selected
    ? vehicles.find((v) => v.vehicle_id === selected.vehicle_id && v.lat && v.lon)
    : null;
  const selectedPredPts =
    selectedGeoVeh && mobilityGeoTrajectories?.[selectedGeoVeh.vehicle_id]?.length
      ? [
          [selectedGeoVeh.lat, selectedGeoVeh.lon],
          ...mobilityGeoTrajectories[selectedGeoVeh.vehicle_id].map((p) => [p.lat, p.lon]),
        ]
      : null;

  return (
    <MapContainer
      center={center}
      zoom={15}
      style={{ width: "100%", height: "100%", minHeight: 500 }}
      zoomControl={false}
      id="leaflet-map"
    >
      <TileLayer
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        subdomains="abc"
        maxZoom={19}
      />

      <ZoomControl position="topright" />
      <FlyToCenter center={network?.geo_center} />
      <ResizeSync trigger={viewMode} />

      {/* RSU coverage circles (toggleable) */}
      {showRsuCircles &&
        (roadsideUnits ?? [])
          .filter((rsu) => rsu.lat && rsu.lon)
          .map((rsu) => (
            <Circle
              key={rsu.rsu_id}
              center={[rsu.lat, rsu.lon]}
              radius={rsu.coverage_radius_m ?? 350}
              pathOptions={{
                color: rsu.observed_vehicle_count > 0 ? "#22c55e" : "#6b7280",
                fillColor: rsu.observed_vehicle_count > 0 ? "#22c55e" : "#6b7280",
                fillOpacity: 0.08,
                weight: 1.5,
                dashArray: "6 4",
              }}
            >
              <Popup>
                <div className="leaflet-popup-content-inner">
                  <strong>{rsu.rsu_id}</strong><br />
                  Edge: {rsu.edge_id}<br />
                  Vehicles in range: {rsu.observed_vehicle_count}<br />
                  Roads covered: {rsu.observed_road_count}<br />
                  Status: <span style={{ color: "#22c55e" }}>{rsu.status}</span>
                </div>
              </Popup>
            </Circle>
          ))}

      {/* City buildings & parks GeoJSON overlay */}
      {geoBuildings.map((b) => {
        const isPark = b.kind === "park";
        return (
          <Polygon
            key={b.id}
            positions={b.shape_lonlat.map(([ln, lt]) => [lt, ln])}
            pathOptions={{
              color: isPark ? "#16a34a" : isLight ? "#64748b" : "#475569",
              fillColor: isPark ? "#22c55e" : isLight ? "#94a3b8" : "#334155",
              fillOpacity: isPark ? 0.25 : 0.32,
              weight: 1,
            }}
          />
        );
      })}

      {/* SUMO road network overlay */}
      {roads.map((edge) => (
        <Polyline
          key={edge.id}
          positions={edge.shape_lonlat.map(([ln, lt]) => [lt, ln])}
          pathOptions={{ color: "#1e40af", weight: 4, opacity: 0.55 }}
        />
      ))}

      {/* LSTM 5-second predicted trajectory for selected vehicle */}
      {selectedPredPts && (
        <Polyline
          positions={selectedPredPts}
          pathOptions={{ color: "#06b6d4", weight: 4, dashArray: "6 5", opacity: 0.9 }}
        />
      )}

      {/* Vehicle markers */}
      {vehicles
        .filter((v) => v.lat && v.lon)
        .map((vehicle) => {
          const isSel = selected?.vehicle_id === vehicle.vehicle_id;
          return (
            <Marker
              key={vehicle.vehicle_id}
              position={[vehicle.lat, vehicle.lon]}
              icon={createCarIcon(vehicle, isSel)}
              eventHandlers={{ click: () => onSelect(vehicle) }}
              zIndexOffset={isSel ? 1000 : 0}
            >
              <Popup>
                <div className="leaflet-popup-content-inner">
                  <strong>{vehicle.vehicle_id}</strong>
                  <br />
                  Speed: {vehicle.speed.toFixed(2)} m/s
                  <br />
                  Road: {vehicle.road_id}
                </div>
              </Popup>
            </Marker>
          );
        })}
    </MapContainer>
  );
}

// ─── Pure Cyber-Physical Digital Twin SVG Replica (SUMO XY metric space) ──────
function DigitalTwinCanvas({
  network,
  vehicles,
  roadMetrics,
  roadsideUnits,
  trafficLights = [],
  showRsuCircles,
  qosLinks,
  mobilityVehicles,
  sdnFlows,
  selected,
  onSelect,
  twinHealth,
  simulationTime,
  theme = "dark",
}) {
  const isLight = theme === "light";
  const svgRef = useRef(null);
  const [transform, setTransform] = useState({ x: 0, y: 0, scale: 1 });
  const [isDragging, setIsDragging] = useState(false);
  const dragging = useRef(false);
  const dragStart = useRef({ x: 0, y: 0, tx: 0, ty: 0 });

  const [showBuildings, setShowBuildings] = useState(true);
  const [showRsus, setShowRsus] = useState(true);
  const [showLinks, setShowLinks] = useState(true);
  const [showRoutes, setShowRoutes] = useState(true);
  const [showGhosts, setShowGhosts] = useState(true);

  const bounds = network?.bounds;
  const minX = bounds?.min_x ?? 0;
  const maxX = bounds?.max_x ?? 1000;
  const minY = bounds?.min_y ?? 0;
  const maxY = bounds?.max_y ?? 1000;

  const W = 960;
  const H = 560;
  const PAD = 38;

  // Preserve true aspect ratio so Grid and Bengaluru road geometry aren't distorted
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const baseScale = Math.min((W - PAD * 2) / spanX, (H - PAD * 2) / spanY);
  const offsetX = (W - spanX * baseScale) / 2;
  const offsetY = (H - spanY * baseScale) / 2;

  const mapX = useCallback(
    (x) => offsetX + (x - minX) * baseScale,
    [offsetX, minX, baseScale]
  );
  const mapY = useCallback(
    (y) => H - (offsetY + (y - minY) * baseScale),
    [offsetY, minY, baseScale]
  );

  const onWheel = useCallback((e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.14 : 0.88;
    setTransform((t) => ({
      ...t,
      scale: Math.min(Math.max(t.scale * factor, 0.4), 14),
    }));
  }, []);

  const onMouseDown = (e) => {
    dragging.current = true;
    setIsDragging(true);
    dragStart.current = {
      x: e.clientX,
      y: e.clientY,
      tx: transform.x,
      ty: transform.y,
    };
  };
  const onMouseMove = (e) => {
    if (!dragging.current) return;
    setTransform((t) => ({
      ...t,
      x: dragStart.current.tx + (e.clientX - dragStart.current.x),
      y: dragStart.current.ty + (e.clientY - dragStart.current.y),
    }));
  };
  const onMouseUp = () => {
    dragging.current = false;
    setIsDragging(false);
  };

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onWheel]);

  const zoomIn = () =>
    setTransform((t) => ({ ...t, scale: Math.min(t.scale * 1.3, 14) }));
  const zoomOut = () =>
    setTransform((t) => ({ ...t, scale: Math.max(t.scale / 1.3, 0.4) }));
  const resetView = () => setTransform({ x: 0, y: 0, scale: 1 });

  // Lookup maps for road congestion, nodes, LSTM predictions, and OpenFlow routes
  const roadColorMap = useMemo(() => {
    const map = {};
    for (const r of roadMetrics ?? []) {
      map[r.road_id] = ROAD_CONGESTION_COLORS[r.congestion_level] ?? "#3b82f6";
    }
    return map;
  }, [roadMetrics]);

  const nodeCoords = useMemo(() => {
    const map = {};
    for (const v of vehicles) {
      map[v.vehicle_id] = { x: v.x, y: v.y };
    }
    for (const rsu of roadsideUnits ?? []) {
      map[rsu.rsu_id] = { x: rsu.x, y: rsu.y };
    }
    return map;
  }, [vehicles, roadsideUnits]);

  const mobById = useMemo(() => {
    const map = {};
    for (const m of mobilityVehicles ?? []) {
      map[m.vehicle_id] = m;
    }
    return map;
  }, [mobilityVehicles]);

  const flows = sdnFlows?.flows ?? [];
  const buildings = network?.buildings ?? [];
  const signals = trafficLights?.length ? trafficLights : network?.traffic_lights ?? [];
  const strokeScale = 1 / Math.sqrt(Math.max(transform.scale, 1));
  const roadWidth = Math.max(1.8, Math.min(6, 10 * baseScale * 10));

  const bgFill = isLight ? "#f8fafc" : "#060e1c";
  const gridStroke = isLight ? "rgba(148, 163, 184, 0.3)" : "rgba(30, 58, 95, 0.35)";
  const roadCasingStroke = isLight ? "#cbd5e1" : "#13233d";
  const roadBaseStroke = isLight ? "#64748b" : "#26416b";
  const labelTextFill = isLight ? "#0f172a" : "#f8fafc";

  return (
    <div className="twin-canvas-wrap">
      {/* Top-left live synchronization HUD */}
      <div className="twin-hud">
        <div className="twin-hud__badge">
          <span className="twin-hud__dot" />
          <span>
            REPLICA v{twinHealth?.version ?? 0} · t={Number(simulationTime ?? 0).toFixed(1)}s
          </span>
        </div>
        <div className="twin-hud__badge" style={{ borderColor: "rgba(59,130,246,0.3)" }}>
          <span>
            {network?.edge_count ?? 0} roads · {buildings.length} blocks · {signals.length} signals ·{" "}
            {vehicles.length} vehicles · {(qosLinks ?? []).length} links · {flows.length} OF rules
          </span>
        </div>
      </div>

      {/* Top-right Zoom controls */}
      <div className="map-zoom-controls">
        <button className="zoom-btn twin-zoom-btn" onClick={zoomIn} title="Zoom in">+</button>
        <button className="zoom-btn twin-zoom-btn" onClick={resetView} title="Reset">⌖</button>
        <button className="zoom-btn twin-zoom-btn" onClick={zoomOut} title="Zoom out">−</button>
      </div>

      {/* Bottom-left Layer Toggles */}
      <div className="twin-layer-bar">
        {buildings.length > 0 && (
          <button
            className={`twin-layer-chip${showBuildings ? " twin-layer-chip--on" : ""}`}
            onClick={() => setShowBuildings((v) => !v)}
          >
            ● City Blocks ({buildings.length})
          </button>
        )}
        <button
          className={`twin-layer-chip${showRsus ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowRsus((v) => !v)}
        >
          ● RSUs ({(roadsideUnits ?? []).length})
        </button>
        <button
          className={`twin-layer-chip${showLinks ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowLinks((v) => !v)}
        >
          ● V2V/V2I Links ({(qosLinks ?? []).length})
        </button>
        <button
          className={`twin-layer-chip${showRoutes ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowRoutes((v) => !v)}
        >
          ● OpenFlow Paths ({flows.length})
        </button>
        <button
          className={`twin-layer-chip${showGhosts ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowGhosts((v) => !v)}
        >
          ● LSTM Ghosts (t+5s)
        </button>
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="map-svg"
        role="img"
        aria-label="Cyber-Physical Digital Twin Replica of City Blocks, Roads, Signals, Vehicles, RSUs, Links and Routes"
        style={{ cursor: isDragging ? "grabbing" : "grab" }}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
      >
        <defs>
          <pattern id="twin-grid" width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M 40 0 L 0 0 0 40" fill="none" stroke={gridStroke} strokeWidth="0.8" />
          </pattern>
          <filter id="twin-glow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="2.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Cyber-physical blueprint background */}
        <rect width={W} height={H} fill={bgFill} />
        <rect width={W} height={H} fill="url(#twin-grid)" />

        <g
          transform={`translate(${transform.x + W / 2},${transform.y + H / 2}) scale(${transform.scale}) translate(${-W / 2},${-H / 2})`}
        >
          {/* 0. Urban City Blocks (Buildings & Parks) */}
          {showBuildings &&
            buildings.map((b) => {
              const polyPts = (b.shape ?? [])
                .map(([x, y]) => `${mapX(x)},${mapY(y)}`)
                .join(" ");
              if (!polyPts) return null;
              const isPark = b.kind === "park";
              const fill = isPark
                ? isLight
                  ? "rgba(34, 197, 94, 0.22)"
                  : "rgba(16, 185, 129, 0.14)"
                : isLight
                ? "#e2e8f0"
                : "#0f1f3a";
              const stroke = isPark
                ? isLight
                  ? "rgba(22, 163, 74, 0.5)"
                  : "rgba(52, 211, 153, 0.35)"
                : isLight
                ? "#cbd5e1"
                : "#1e3a5f";
              return (
                <polygon
                  key={b.id}
                  points={polyPts}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={0.9 * strokeScale}
                >
                  <title>{b.id} ({isPark ? "Park" : `${Math.round(b.height ?? 12)}m building`})</title>
                </polygon>
              );
            })}

          {/* 1. SUMO Road Geometry Replica (base + live congestion coloring) */}
          {(network?.edges ?? []).map((edge) => {
            const pts = edge.shape.map(([x, y]) => `${mapX(x)},${mapY(y)}`).join(" ");
            const liveColor = roadColorMap[edge.id];
            return (
              <g key={edge.id}>
                <polyline
                  points={pts}
                  fill="none"
                  stroke={roadCasingStroke}
                  strokeWidth={(roadWidth + 2.4) * strokeScale}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <polyline
                  points={pts}
                  fill="none"
                  stroke={liveColor ?? roadBaseStroke}
                  strokeWidth={roadWidth * strokeScale}
                  strokeOpacity={liveColor ? 0.88 : 0.72}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <title>{edge.id}</title>
                </polyline>
              </g>
            );
          })}

          {/* 1b. Live Traffic Signal Heads at Junctions */}
          {signals.map((tl) => {
            const sx = mapX(tl.x);
            const sy = mapY(tl.y);
            const nsHex = tlsSignalHex(tl.ns_color);
            const ewHex = tlsSignalHex(tl.ew_color);
            return (
              <g key={`tls-${tl.tls_id}`}>
                {tl.sdn_optimized && (
                  <circle
                    cx={sx}
                    cy={sy}
                    r={7.5 * strokeScale}
                    fill="rgba(6, 182, 212, 0.14)"
                    stroke="#06b6d4"
                    strokeWidth={1.1 * strokeScale}
                  />
                )}
                <circle
                  cx={sx}
                  cy={sy}
                  r={4.2 * strokeScale}
                  fill={isLight ? "#0f172a" : "#020617"}
                  stroke={tl.sdn_optimized ? "#06b6d4" : isLight ? "#cbd5e1" : "#334155"}
                  strokeWidth={0.8 * strokeScale}
                />
                <circle cx={sx} cy={sy - 1.8 * strokeScale} r={1.35 * strokeScale} fill={nsHex} />
                <circle cx={sx + 1.8 * strokeScale} cy={sy + 1.4 * strokeScale} r={1.35 * strokeScale} fill={ewHex} />
                <title>
                  Signal {tl.tls_id} · NS: {tl.ns_color ?? "n/a"} · EW: {tl.ew_color ?? "n/a"}
                  {tl.sdn_optimized ? " · SDN Green-Wave Active" : ""}
                </title>
              </g>
            );
          })}

          {/* 2. Virtual RSU Infrastructure & Optional 350m Coverage Rings */}
          {showRsus &&
            (roadsideUnits ?? []).map((rsu) => {
              const cx = mapX(rsu.x);
              const cy = mapY(rsu.y);
              const radiusPx = (rsu.coverage_radius_m ?? 350) * baseScale;
              const active = (rsu.observed_vehicle_count ?? 0) > 0;
              return (
                <g key={rsu.rsu_id}>
                  {showRsuCircles && (
                    <circle
                      cx={cx}
                      cy={cy}
                      r={radiusPx}
                      fill={active ? "rgba(34, 197, 94, 0.06)" : "rgba(100, 116, 139, 0.04)"}
                      stroke={active ? "rgba(34, 197, 94, 0.45)" : "rgba(100, 116, 139, 0.3)"}
                      strokeWidth={1.2 * strokeScale}
                      strokeDasharray={`${5 * strokeScale} ${4 * strokeScale}`}
                    />
                  )}
                  <polygon
                    points={`${cx},${cy - 6 * strokeScale} ${cx + 5.5 * strokeScale},${cy + 4 * strokeScale} ${cx - 5.5 * strokeScale},${cy + 4 * strokeScale}`}
                    fill={active ? "#22c55e" : "#64748b"}
                    stroke={bgFill}
                    strokeWidth={1 * strokeScale}
                  />
                  <text
                    x={cx + 7 * strokeScale}
                    y={cy + 3 * strokeScale}
                    fill={active ? (isLight ? "#15803d" : "#86efac") : isLight ? "#475569" : "#94a3b8"}
                    fontSize={9.5 * strokeScale}
                    fontFamily="JetBrains Mono, monospace"
                    fontWeight="600"
                  >
                    {rsu.rsu_id} ({rsu.observed_vehicle_count ?? 0})
                  </text>
                </g>
              );
            })}

          {/* 3. Live V2V & V2I Wireless Links (highlighting ONCOMING & CROSSING V2V) */}
          {showLinks &&
            [...(qosLinks ?? [])]
              .sort((u, v) => {
                const rank = (lk) => {
                  const selTouch = selected && (lk.src_id === selected.vehicle_id || lk.dst_id === selected.vehicle_id);
                  if (lk.interaction_type === "ONCOMING" && selTouch) return 4;
                  if (selTouch) return 3;
                  if (lk.interaction_type === "ONCOMING") return 2;
                  if (lk.interaction_type === "CROSSING") return 1;
                  return 0;
                };
                return rank(u) - rank(v);
              })
              .map((link) => {
                const a = nodeCoords[link.src_id];
                const b = nodeCoords[link.dst_id];
                if (!a || !b) return null;
                const hmmState = link.hmm?.current_state ?? "GOOD";
                const isOncoming = link.interaction_type === "ONCOMING";
                const isCrossing = link.interaction_type === "CROSSING";
                const touchesSel =
                  selected && (link.src_id === selected.vehicle_id || link.dst_id === selected.vehicle_id);
                const color = isOncoming
                  ? "#fb923c"
                  : isCrossing
                  ? "#eab308"
                  : HMM_COLORS[hmmState] ?? "#3b82f6";
                const etaLabel =
                  link.time_to_pass_s != null ? ` · ETA ${Number(link.time_to_pass_s).toFixed(1)}s` : "";
                return (
                  <line
                    key={link.link_id}
                    x1={mapX(a.x)}
                    y1={mapY(a.y)}
                    x2={mapX(b.x)}
                    y2={mapY(b.y)}
                    stroke={color}
                    strokeWidth={
                      (isOncoming
                        ? touchesSel
                          ? 2.8
                          : 1.7
                        : isCrossing
                        ? touchesSel
                          ? 2.2
                          : 1.3
                        : link.link_type === "V2I"
                        ? 1.5
                        : 1.0) * strokeScale
                    }
                    strokeOpacity={touchesSel || isOncoming ? 0.92 : hmmState === "CRITICAL" ? 0.85 : 0.5}
                    strokeDasharray={
                      isOncoming
                        ? `${4.5 * strokeScale} ${3 * strokeScale}`
                        : isCrossing || hmmState === "DEGRADING" || hmmState === "CRITICAL"
                        ? `${3 * strokeScale} ${3 * strokeScale}`
                        : undefined
                    }
                  >
                    <title>
                      {link.link_id} ({link.link_type} · {link.interaction_type ?? "V2X"}) · Dist {link.distance_m}m
                      {etaLabel} · HMM: {hmmState} · PDR {(link.pdr * 100).toFixed(0)}% · ETX {link.etx}
                    </title>
                  </line>
                );
              })}

          {/* 4. Active OpenFlow / DQN Verified Multi-Hop Routing Paths */}
          {showRoutes &&
            flows.map((flow) => {
              const pts = (flow.path ?? [])
                .map((nid) => nodeCoords[nid])
                .filter(Boolean)
                .map((p) => `${mapX(p.x)},${mapY(p.y)}`)
                .join(" ");
              if (!pts) return null;
              const isSelFlow = selected?.vehicle_id === flow.vehicle_id;
              return (
                <polyline
                  key={`of-${flow.flow_id}`}
                  points={pts}
                  fill="none"
                  stroke={isSelFlow ? "#f472b6" : "#a855f7"}
                  strokeWidth={(isSelFlow ? 3.2 : 1.9) * strokeScale}
                  strokeOpacity={isSelFlow ? 0.95 : 0.72}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  filter={isSelFlow ? "url(#twin-glow)" : undefined}
                />
              );
            })}

          {/* 5. LSTM Future Ghost Vehicles (anchored relative offsets t+1..5s) */}
          {showGhosts &&
            vehicles.map((v) => {
              const m = mobById[v.vehicle_id];
              if (!m?.pred_5s) return null;
              const anchorPt = (p) => ({
                x: typeof p.dx === "number" ? v.x + p.dx : p.x,
                y: typeof p.dy === "number" ? v.y + p.dy : p.y,
              });
              const steps = [m.pred_1s, m.pred_2s, m.pred_3s, m.pred_4s, m.pred_5s].filter(Boolean).map(anchorPt);
              const tip = steps[steps.length - 1];
              const x5 = mapX(tip.x);
              const y5 = mapY(tip.y);
              const polyPts = [`${mapX(v.x)},${mapY(v.y)}`, ...steps.map((pt) => `${mapX(pt.x)},${mapY(pt.y)}`)].join(" ");
              const isSel = selected?.vehicle_id === v.vehicle_id;
              return (
                <g key={`ghost-${v.vehicle_id}`}>
                  <polyline
                    points={polyPts}
                    fill="none"
                    stroke="#06b6d4"
                    strokeWidth={(isSel ? 2.4 : 1.1) * strokeScale}
                    strokeDasharray={`${3 * strokeScale} ${2.5 * strokeScale}`}
                    strokeOpacity={isSel ? 0.95 : 0.6}
                  />
                  {isSel &&
                    steps.slice(0, -1).map((pt, idx) => (
                      <circle
                        key={`ms-${idx}`}
                        cx={mapX(pt.x)}
                        cy={mapY(pt.y)}
                        r={(2.1 + idx * 0.25) * strokeScale}
                        fill="#22d3ee"
                      />
                    ))}
                  <g transform={`translate(${x5},${y5}) rotate(${v.angle ?? 0})`} opacity={isSel ? 0.95 : 0.55}>
                    <rect
                      x={-3.8 * strokeScale}
                      y={-6.2 * strokeScale}
                      width={7.6 * strokeScale}
                      height={12.4 * strokeScale}
                      rx={2 * strokeScale}
                      fill="rgba(6, 182, 212, 0.28)"
                      stroke="#22d3ee"
                      strokeWidth={0.9 * strokeScale}
                      strokeDasharray={`${2 * strokeScale} ${1.5 * strokeScale}`}
                    />
                  </g>
                </g>
              );
            })}

          {/* 6. Live Synchronized Vehicles */}
          {vehicles.map((vehicle) => {
            const cx = mapX(vehicle.x);
            const cy = mapY(vehicle.y);
            const isSel = selected?.vehicle_id === vehicle.vehicle_id;
            const { fill, stroke } = vehicleColors(vehicle, isSel);
            const vType = vehicle.vehicle_type ?? "car";
            const sizeMulW = vType === "bus" ? 1.25 : vType === "suv" ? 1.15 : 1;
            const sizeMulH = vType === "bus" ? 1.55 : vType === "suv" ? 1.2 : 1;
            const cw = (isSel ? 11 : 8) * sizeMulW * strokeScale;
            const ch = (isSel ? 18 : 13.5) * sizeMulH * strokeScale;

            return (
              <g
                key={vehicle.vehicle_id}
                onClick={() => onSelect(vehicle)}
                style={{ cursor: "pointer" }}
              >
                {isSel && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={16 * strokeScale}
                    fill="rgba(59,130,246,0.16)"
                    stroke="#3b82f6"
                    strokeWidth={1.4 * strokeScale}
                    filter="url(#twin-glow)"
                  />
                )}
                <g transform={`translate(${cx},${cy}) rotate(${vehicle.angle ?? 0})`}>
                  <rect
                    x={-cw / 2}
                    y={-ch / 2}
                    width={cw}
                    height={ch}
                    rx={cw * 0.25}
                    fill={fill}
                    stroke={stroke}
                    strokeWidth={0.9 * strokeScale}
                  />
                  <rect
                    x={-cw / 2 + 1 * strokeScale}
                    y={-ch / 2 + 1.8 * strokeScale}
                    width={Math.max(1, cw - 2 * strokeScale)}
                    height={ch * 0.28}
                    rx={0.8 * strokeScale}
                    fill="rgba(255,255,255,0.65)"
                  />
                </g>
                {isSel && (
                  <text
                    x={cx + 10 * strokeScale}
                    y={cy - 8 * strokeScale}
                    fill={labelTextFill}
                    fontSize={10 * strokeScale}
                    fontFamily="JetBrains Mono, monospace"
                    fontWeight="700"
                  >
                    {vehicle.vehicle_id}
                  </text>
                )}
                <title>
                  {vehicle.vehicle_id} ({vType}) · {vehicle.speed.toFixed(2)} m/s · {vehicle.road_id}
                </title>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}

// ─── Main MapPage ─────────────────────────────────────────────────────────────
export default function MapPage({
  vehicles,
  network,
  selected,
  onSelect,
  scenarioName,
  simulationTime,
  twinHealth,
  roadMetrics,
  qosLinks,
  mobilityVehicles,
  mobilityGeoTrajectories,
  sdnFlows,
  trafficLights = [],
  apiUrl = "http://127.0.0.1:8000",
  theme = "dark",
}) {
  const [geoVehicles, setGeoVehicles] = useState([]);
  const [geoRsus, setGeoRsus] = useState([]);
  const [xyRsus, setXyRsus] = useState([]);
  const hasGeo = network?.has_geo === true && !!network?.geo_center;

  // 'perspective3d' | 'split' | 'twin' | 'street'
  const [viewMode, setViewMode] = useState("perspective3d");
  const [showRsuCircles, setShowRsuCircles] = useState(false);
  const activeMode =
    !hasGeo && (viewMode === "split" || viewMode === "street") ? "twin" : viewMode;
  const needsGeo = hasGeo && (activeMode === "split" || activeMode === "street");

  // Poll lat/lon vehicles when Street Map is visible
  useEffect(() => {
    if (!needsGeo) return;
    let alive = true;
    const poll = async () => {
      try {
        const res = await fetch(`${apiUrl}/api/vehicles/geo`);
        if (!res.ok) return;
        const data = await res.json();
        if (alive) {
          setGeoVehicles((data.vehicles ?? []).filter((v) => v.has_geo && v.lat && v.lon));
        }
      } catch (err) {
        console.debug("Geo poll error:", err);
      }
    };
    poll();
    const t = setInterval(poll, 500);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [needsGeo, network?.scenario, apiUrl]);

  // Fetch RSUs in XY space (for Digital Twin Canvas) and geo space (for Street Map)
  useEffect(() => {
    let alive = true;
    const fetchRSUs = async () => {
      try {
        const xyRes = await fetch(`${apiUrl}/api/twin/roadside-units`);
        if (xyRes.ok && alive) {
          const xyData = await xyRes.json();
          setXyRsus(xyData.units ?? []);
        }
        if (needsGeo) {
          const geoRes = await fetch(`${apiUrl}/api/twin/roadside-units/geo`);
          if (geoRes.ok && alive) {
            const geoData = await geoRes.json();
            setGeoRsus((geoData.units ?? []).filter((u) => u.has_geo && u.lat && u.lon));
          }
        }
      } catch (err) {
        console.debug("RSU fetch error:", err);
      }
    };
    fetchRSUs();
    const t = setInterval(fetchRSUs, 2500);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [needsGeo, network?.scenario, apiUrl]);

  const effectiveGeoVehicles = needsGeo ? geoVehicles : [];

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <p className="page__eyebrow">CYBER-PHYSICAL DIGITAL TWIN · LIVE REPLICA</p>
          <h1 className="page__title">Live Traffic & Digital Twin View</h1>
          <p className="page__desc">
            {scenarioName} · Synchronized virtual replica of SUMO roads, vehicles, RSUs, HMM links, LSTM future ghosts & OpenFlow paths
          </p>
        </div>

        <div className="map-header-actions">
          {(activeMode === "twin" || activeMode === "split" || activeMode === "street") && (
            <button
              className={`twin-layer-chip${showRsuCircles ? " twin-layer-chip--on" : ""}`}
              style={{ padding: "7px 12px", fontSize: 12 }}
              onClick={() => setShowRsuCircles((v) => !v)}
              role="switch"
              aria-checked={showRsuCircles}
              title="Show or hide RSU 350m dotted coverage circles"
            >
              ◌ RSU Circles: {showRsuCircles ? "On" : "Off"}
            </button>
          )}
          <div className="map-view-switcher" role="group" aria-label="Map view mode">
            <button
              className={`map-view-btn${activeMode === "perspective3d" ? " map-view-btn--active" : ""}`}
              onClick={() => setViewMode("perspective3d")}
            >
              3D Perspective
            </button>
            {hasGeo && (
              <button
                className={`map-view-btn${activeMode === "split" ? " map-view-btn--active" : ""}`}
                onClick={() => setViewMode("split")}
              >
                Split Compare
              </button>
            )}
            <button
              className={`map-view-btn${activeMode === "twin" ? " map-view-btn--active" : ""}`}
              onClick={() => setViewMode("twin")}
            >
              2D Twin Canvas
            </button>
            {hasGeo && (
              <button
                className={`map-view-btn${activeMode === "street" ? " map-view-btn--active" : ""}`}
                onClick={() => setViewMode("street")}
              >
                Street Map
              </button>
            )}
          </div>
          <span className="live-badge">● LIVE</span>
        </div>
      </div>

      <div className="panel map-panel-full">
        <div className="map-container">
          {vehicles.length === 0 ? (
            <div className="map-empty">
              <div className="map-empty__icon">⌖</div>
              <h3>No active vehicles</h3>
              <p>Start the simulation to synchronize the Digital Twin virtual replica.</p>
            </div>
          ) : activeMode === "perspective3d" ? (
            <PerspectiveTwin3D
              network={network}
              vehicles={vehicles}
              roadMetrics={roadMetrics}
              roadsideUnits={xyRsus}
              trafficLights={trafficLights}
              qosLinks={qosLinks}
              mobilityVehicles={mobilityVehicles}
              sdnFlows={sdnFlows}
              selected={selected}
              onSelect={onSelect}
              simulationTime={simulationTime}
              apiUrl={apiUrl}
              theme={theme}
            />
          ) : activeMode === "split" ? (
            <div className="twin-split-grid">
              <div className="twin-pane">
                <div className="twin-pane__bar">
                  <strong>PHYSICAL / STREET CONTEXT (OSM)</strong>
                  <span>{effectiveGeoVehicles.length} vehicles</span>
                </div>
                <div style={{ flex: 1, minHeight: 500 }}>
                  <LeafletMap
                    network={network}
                    vehicles={effectiveGeoVehicles}
                    selected={selected}
                    onSelect={onSelect}
                    roadsideUnits={geoRsus}
                    showRsuCircles={showRsuCircles}
                    mobilityGeoTrajectories={mobilityGeoTrajectories}
                    viewMode={activeMode}
                    theme={theme}
                  />
                </div>
              </div>

              <div className="twin-pane">
                <div className="twin-pane__bar twin-pane__bar--virtual">
                  <strong>VIRTUAL REPLICA · CYBER-PHYSICAL DIGITAL TWIN</strong>
                  <span>v{twinHealth?.version ?? 0}</span>
                </div>
                <DigitalTwinCanvas
                  key={`split-${network?.scenario ?? "default"}`}
                  network={network}
                  vehicles={vehicles}
                  roadMetrics={roadMetrics}
                  roadsideUnits={xyRsus}
                  trafficLights={trafficLights}
                  showRsuCircles={showRsuCircles}
                  qosLinks={qosLinks}
                  mobilityVehicles={mobilityVehicles}
                  sdnFlows={sdnFlows}
                  selected={selected}
                  onSelect={onSelect}
                  twinHealth={twinHealth}
                  simulationTime={simulationTime}
                  theme={theme}
                />
              </div>
            </div>
          ) : activeMode === "street" ? (
            <LeafletMap
              network={network}
              vehicles={effectiveGeoVehicles}
              selected={selected}
              onSelect={onSelect}
              roadsideUnits={geoRsus}
              showRsuCircles={showRsuCircles}
              mobilityGeoTrajectories={mobilityGeoTrajectories}
              viewMode={activeMode}
              theme={theme}
            />
          ) : (
            <DigitalTwinCanvas
              key={`twin-${network?.scenario ?? "default"}`}
              network={network}
              vehicles={vehicles}
              roadMetrics={roadMetrics}
              roadsideUnits={xyRsus}
              trafficLights={trafficLights}
              showRsuCircles={showRsuCircles}
              qosLinks={qosLinks}
              mobilityVehicles={mobilityVehicles}
              sdnFlows={sdnFlows}
              selected={selected}
              onSelect={onSelect}
              twinHealth={twinHealth}
              simulationTime={simulationTime}
              theme={theme}
            />
          )}
        </div>

        <div className="map-footer">
          <div className="map-legend">
            <span className="map-legend__item">
              <span className="map-legend__car" style={{ background: "#ef4444" }} /> Stopped
            </span>
            <span className="map-legend__item">
              <span className="map-legend__car" style={{ background: "#f59e0b" }} /> Slow (&lt;5 m/s)
            </span>
            <span className="map-legend__item">
              <span className="map-legend__car" style={{ background: "#22c55e" }} /> Moving
            </span>
            <span className="map-legend__item">
              <span className="map-legend__car" style={{ background: "#06b6d4" }} /> LSTM t+5s Ghost
            </span>
            <span className="map-legend__item">
              <span className="map-legend__car" style={{ background: "#fb923c" }} /> Oncoming V2V
            </span>
            <span className="map-legend__item">
              <span className="map-legend__car" style={{ background: "#eab308" }} /> Crossing V2V
            </span>
            <span className="map-legend__item">
              <span className="map-legend__car" style={{ background: "#a855f7" }} /> OpenFlow Path
            </span>
          </div>
          <div className="map-footer-right">
            <span className="map-type-tag">
              {activeMode === "perspective3d"
                ? "3D Perspective Twin (Painter's Z-Sort)"
                : activeMode === "split"
                ? "Split: OSM + Twin"
                : activeMode === "street"
                ? "Street Map"
                : "Cyber-Physical 2D Twin"}
            </span>
            <span className="map-footer__count">{vehicles.length} vehicles</span>
          </div>
        </div>
      </div>

      {/* Complete Per-Vehicle Digital Twin Inspector */}
      {selected && (
        <VehicleTwinPanel
          vehicle={selected}
          onClose={() => onSelect(null)}
          apiUrl={apiUrl}
          theme={theme}
        />
      )}
    </div>
  );
}
