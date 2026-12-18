import { useState } from "react";
import "./pages.css";

export default function VehiclesPage({ vehicles, selected, onSelect }) {
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState("vehicle_id");
  const [sortDir, setSortDir] = useState("asc");

  const filtered = vehicles.filter((v) =>
    v.vehicle_id.toLowerCase().includes(search.toLowerCase()) ||
    (v.road_id ?? "").toLowerCase().includes(search.toLowerCase())
  );

  const sorted = [...filtered].sort((a, b) => {
    const av = a[sortKey] ?? "";
    const bv = b[sortKey] ?? "";
    if (typeof av === "number" && typeof bv === "number") {
      return sortDir === "asc" ? av - bv : bv - av;
    }
    return sortDir === "asc"
      ? String(av).localeCompare(String(bv))
      : String(bv).localeCompare(String(av));
  });

  function handleSort(key) {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  }

  function SortIcon({ colKey }) {
    if (colKey !== sortKey)
      return (
        <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <line x1="12" y1="5" x2="12" y2="19" />
          <polyline points="19 12 12 19 5 12" />
        </svg>
      );
    return sortDir === "asc" ? (
      <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="#3b82f6" strokeWidth="2.5" strokeLinecap="round">
        <line x1="12" y1="19" x2="12" y2="5" />
        <polyline points="5 12 12 5 19 12" />
      </svg>
    ) : (
      <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="#3b82f6" strokeWidth="2.5" strokeLinecap="round">
        <line x1="12" y1="5" x2="12" y2="19" />
        <polyline points="19 12 12 19 5 12" />
      </svg>
    );
  }

  const COLS = [
    { key: "vehicle_id", label: "Vehicle ID" },
    { key: "speed", label: "Speed (m/s)" },
    { key: "acceleration", label: "Accel (m/s²)" },
    { key: "road_id", label: "Road" },
    { key: "lane_id", label: "Lane" },
    { key: "x", label: "X" },
    { key: "y", label: "Y" },
  ];

  function speedColor(speed) {
    if (speed < 0.5) return "#ef4444";
    if (speed < 5) return "#f59e0b";
    return "#22c55e";
  }

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <p className="page__eyebrow">FLEET MONITORING</p>
          <h1 className="page__title">Vehicle Monitor</h1>
          <p className="page__desc">Live vehicle states from the Digital Twin backend</p>
        </div>
        <span className="badge badge--blue">{vehicles.length} vehicles</span>
      </div>

      <div className="panel">
        <div className="panel__head panel__head--row">
          <div className="search-box">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="14" height="14">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="text"
              id="vehicle-search"
              className="search-input"
              placeholder="Search by ID or road…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button className="search-clear" onClick={() => setSearch("")}>
                ✕
              </button>
            )}
          </div>
          <span className="panel__sub">
            {filtered.length} of {vehicles.length} shown
          </span>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                {COLS.map((col) => (
                  <th
                    key={col.key}
                    className="th--sortable"
                    onClick={() => handleSort(col.key)}
                  >
                    <span>{col.label}</span>
                    <SortIcon colKey={col.key} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map((vehicle) => (
                <tr
                  key={vehicle.vehicle_id}
                  onClick={() => onSelect(vehicle)}
                  className={
                    selected?.vehicle_id === vehicle.vehicle_id
                      ? "tr--selected"
                      : ""
                  }
                >
                  <td>
                    <span className="vehicle-id-pill">{vehicle.vehicle_id}</span>
                  </td>
                  <td>
                    <span
                      className="speed-badge"
                      style={{ color: speedColor(vehicle.speed) }}
                    >
                      {vehicle.speed}
                    </span>
                  </td>
                  <td className="mono">{vehicle.acceleration}</td>
                  <td className="mono td--road">{vehicle.road_id}</td>
                  <td className="mono">{vehicle.lane_id}</td>
                  <td className="mono">{vehicle.x}</td>
                  <td className="mono">{vehicle.y}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {vehicles.length === 0 && (
            <div className="empty-state">
              <div className="empty-state__icon">🚗</div>
              <h3>No vehicles detected</h3>
              <p>Start the simulation to monitor vehicle states.</p>
            </div>
          )}

          {vehicles.length > 0 && filtered.length === 0 && (
            <div className="empty-state">
              <div className="empty-state__icon">🔍</div>
              <h3>No results found</h3>
              <p>Try a different search term.</p>
            </div>
          )}
        </div>
      </div>

      {/* Selected vehicle detail card */}
      {selected && (
        <div className="panel">
          <div className="panel__head">
            <div className="vehicle-badge">
              <span className="vehicle-badge__icon">V</span>
              <div>
                <h2 className="panel__title">{selected.vehicle_id}</h2>
                <p className="panel__sub">{selected.road_id}</p>
              </div>
            </div>
            <button className="btn-ghost btn-sm" onClick={() => onSelect(null)}>
              ✕ Deselect
            </button>
          </div>
          <div className="details-grid">
            <div className="detail-item">
              <span>Speed</span>
              <strong className="mono" style={{ color: speedColor(selected.speed) }}>
                {selected.speed} m/s
              </strong>
            </div>
            <div className="detail-item">
              <span>Acceleration</span>
              <strong className="mono">{selected.acceleration} m/s²</strong>
            </div>
            <div className="detail-item">
              <span>Position X</span>
              <strong className="mono">{selected.x}</strong>
            </div>
            <div className="detail-item">
              <span>Position Y</span>
              <strong className="mono">{selected.y}</strong>
            </div>
            <div className="detail-item">
              <span>Road ID</span>
              <strong className="mono">{selected.road_id}</strong>
            </div>
            <div className="detail-item">
              <span>Lane ID</span>
              <strong className="mono">{selected.lane_id}</strong>
            </div>
            <div className="detail-item">
              <span>Angle</span>
              <strong className="mono">{selected.angle}°</strong>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
