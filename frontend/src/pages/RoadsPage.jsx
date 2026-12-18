import "./pages.css";

const CONGESTION_COLORS = {
  free: "#22c55e",
  light: "#0284c7",
  moderate: "#d97706",
  heavy: "#ef4444",
  gridlock: "#b91c1c",
};

export default function RoadsPage({ roadMetrics, roadsLoading, roadsError }) {
  const sortedRoads = [...roadMetrics].sort(
    (a, b) => b.vehicle_count - a.vehicle_count
  );

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <p className="page__eyebrow">INFRASTRUCTURE MONITORING</p>
          <h1 className="page__title">Road Monitor</h1>
          <p className="page__desc">Live congestion levels per road segment from the Digital Twin</p>
        </div>
        <span className="badge badge--blue">{roadMetrics.length} active roads</span>
      </div>

      {roadsError && <div className="alert alert--error">{roadsError}</div>}

      {roadsLoading && roadMetrics.length === 0 && (
        <div className="skeleton-rows">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="skeleton-row" />
          ))}
        </div>
      )}

      {!roadsLoading && !roadsError && roadMetrics.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__icon">🛣️</div>
          <h3>No road data yet</h3>
          <p>Start the simulation to collect road congestion data.</p>
        </div>
      )}

      {roadMetrics.length > 0 && (
        <>
          {/* Congestion summary */}
          <div className="congestion-summary">
            {Object.entries(CONGESTION_COLORS).map(([level, color]) => {
              const count = roadMetrics.filter(
                (r) => r.congestion_level === level
              ).length;
              return (
                <div key={level} className="congestion-chip" style={{ borderColor: color + "40", background: color + "10" }}>
                  <span style={{ color }}>{level.charAt(0).toUpperCase() + level.slice(1)}</span>
                  <strong style={{ color }}>{count}</strong>
                </div>
              );
            })}
          </div>

          <div className="panel">
            <div className="panel__head">
              <h2 className="panel__title">Road Segments</h2>
              <p className="panel__sub">Sorted by vehicle density</p>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Road ID</th>
                    <th>Vehicles</th>
                    <th>Avg Speed</th>
                    <th>Stopped</th>
                    <th>Density Bar</th>
                    <th>Congestion</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedRoads.map((road) => {
                    const color =
                      CONGESTION_COLORS[road.congestion_level] ?? "#8fa8c8";
                    const maxCount = Math.max(
                      ...roadMetrics.map((r) => r.vehicle_count),
                      1
                    );
                    return (
                      <tr key={road.road_id}>
                        <td className="mono td--road">{road.road_id}</td>
                        <td>{road.vehicle_count}</td>
                        <td className="mono">{road.average_speed.toFixed(2)} m/s</td>
                        <td>{road.stopped_vehicles}</td>
                        <td>
                          <div className="density-bar-wrap">
                            <div
                              className="density-bar"
                              style={{
                                width: `${(road.vehicle_count / maxCount) * 100}%`,
                                background: color,
                              }}
                            />
                          </div>
                        </td>
                        <td>
                          <span
                            className="congestion-badge"
                            style={{
                              color,
                              background: color + "15",
                              borderColor: color + "40",
                            }}
                          >
                            {road.congestion_level}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
