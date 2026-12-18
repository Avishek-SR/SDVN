import { useState } from "react";
import "./pages.css";

const CATEGORY_META = {
  TRAFFIC_REROUTE: { label: "Vehicle Reroute", color: "var(--accent-purple)" },
  SIGNAL_GREEN_WAVE: { label: "Signal Green-Wave", color: "var(--accent-cyan)" },
  SPEED_HARMONIZATION: { label: "Speed Harmonization", color: "var(--accent-amber)" },
};

export default function SdnControlPage({
  sdnEnabled,
  sdnStatus,
  onToggleSdn,
  sdnFlows,
  routeVerification,
  simulationTime,
  onNavigate,
}) {
  const [filterCat, setFilterCat] = useState("ALL");

  const uplinks = sdnStatus?.rsu_uplinks ?? [];
  const uplinkStats = sdnStatus?.rsu_uplink_stats ?? {};
  const decisions = sdnStatus?.recent_decisions ?? [];
  const openflowStats = sdnFlows?.stats ?? sdnStatus?.stats ?? {};
  const activeFlows = sdnStatus?.active_flows ?? sdnFlows?.active_flows ?? 0;

  const filteredDecisions =
    filterCat === "ALL"
      ? decisions
      : decisions.filter((d) => d.category === filterCat);

  const totalDegradedLinks = uplinks.reduce((s, u) => s + (u.degraded_links ?? 0), 0);
  const totalLstmAlerts = uplinks.reduce((s, u) => s + (u.lstm_inflow_alerts ?? 0), 0);

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <p className="page__eyebrow">CENTRALIZED SDVN CONTROL PLANE · RSU → CONTROLLER → SUMO</p>
          <h1 className="page__title">SDN Control Center</h1>
          <p className="page__desc">
            RSUs aggregate local vehicle, HMM channel &amp; LSTM trajectory telemetry and send uplink reports to the SDVN Controller to execute detours, signal green-waves, speed harmonization &amp; OpenFlow routing
          </p>
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <span className="badge badge--blue">
            t = {Number(simulationTime ?? 0).toFixed(1)}s
          </span>
          <button
            className={`toggle-btn${sdnEnabled ? " toggle-btn--on" : ""}`}
            onClick={onToggleSdn}
            role="switch"
            aria-checked={sdnEnabled}
          >
            <span className="toggle-btn__thumb" />
            <span>{sdnEnabled ? "SDVN Active" : "SDVN Off"}</span>
          </button>
        </div>
      </div>

      {/* Pipeline visual strip */}
      <section className="twin-architecture">
        <div className="panel__head">
          <div>
            <p className="twin-health__eyebrow">CLOSED-LOOP CONTROL PIPELINE</p>
            <h2 className="panel__title">RSU Sensor Ingestion → SDVN Controller → Network &amp; Road Actuation</h2>
          </div>
          <button className="btn-ghost btn-sm" onClick={() => onNavigate?.("map")}>
            View Live in 3D/2D Twin →
          </button>
        </div>
        <div className="twin-flow">
          <div className="twin-flow__node">
            <span className="twin-flow__icon">📡</span>
            <strong>1. RSU Edge Sensors</strong>
            <small>
              {uplinkStats.active_rsus ?? 0}/{uplinkStats.total_rsus ?? uplinks.length} RSUs observing local 350 m sectors
            </small>
          </div>
          <div className="twin-flow__arrow">→</div>
          <div className="twin-flow__node">
            <span className="twin-flow__icon">⬆️</span>
            <strong>2. RSU → SDVN Uplink</strong>
            <small>
              {uplinkStats.packets_sent ?? 0} packets ({uplinkStats.total_kb ?? 0} KB) uploaded
            </small>
          </div>
          <div className="twin-flow__arrow">→</div>
          <div className="twin-flow__node">
            <span className="twin-flow__icon">🧠</span>
            <strong>3. Twin + AI Correlation</strong>
            <small>
              {totalDegradedLinks} HMM link risks · {totalLstmAlerts} LSTM alerts · {routeVerification?.baseline_failures_caught ?? 0} Twin rejects
            </small>
          </div>
          <div className="twin-flow__arrow">→</div>
          <div className="twin-flow__node">
            <span className="twin-flow__icon">⚡</span>
            <strong>4. SDVN Controller</strong>
            <small>
              {sdnEnabled ? "Enforcing detours, signals & DQN OpenFlow" : "Monitor-only (Baseline Shortest-ETX)"}
            </small>
          </div>
        </div>
      </section>

      {/* KPI cards */}
      <div className="kpi-grid">
        <div className="stat-card stat-card--cyan">
          <div className="stat-card__icon">📡</div>
          <div className="stat-card__body">
            <span className="stat-card__label">RSU Uplinks Streaming</span>
            <strong className="stat-card__value">
              {uplinkStats.active_rsus ?? 0} / {uplinkStats.total_rsus ?? uplinks.length}
            </strong>
            <small className="stat-card__sub">
              {uplinkStats.packets_sent ?? 0} msgs · {uplinkStats.total_kb ?? 0} KB
            </small>
          </div>
        </div>

        <div className="stat-card stat-card--purple">
          <div className="stat-card__icon">↪️</div>
          <div className="stat-card__body">
            <span className="stat-card__label">Vehicle Detours</span>
            <strong className="stat-card__value">{sdnStatus?.vehicle_reroute_count ?? 0}</strong>
            <small className="stat-card__sub">SUMO cars rerouted from RSU jams</small>
          </div>
        </div>

        <div className="stat-card stat-card--green">
          <div className="stat-card__icon">🚦</div>
          <div className="stat-card__body">
            <span className="stat-card__label">Green-Wave Signals</span>
            <strong className="stat-card__value">{sdnStatus?.signal_override_count ?? 0}</strong>
            <small className="stat-card__sub">Adaptive RSU junction timing</small>
          </div>
        </div>

        <div className="stat-card stat-card--amber">
          <div className="stat-card__icon">🛡️</div>
          <div className="stat-card__body">
            <span className="stat-card__label">Speed Harmonization</span>
            <strong className="stat-card__value">{sdnStatus?.override_count ?? 0}</strong>
            <small className="stat-card__sub">RSU-monitored roads throttled</small>
          </div>
        </div>

        <div className="stat-card stat-card--blue">
          <div className="stat-card__icon">🔀</div>
          <div className="stat-card__body">
            <span className="stat-card__label">OpenFlow 1.3 Rules</span>
            <strong className="stat-card__value">{activeFlows}</strong>
            <small className="stat-card__sub">
              +{openflowStats.flows_added ?? 0} ADD · ~{openflowStats.flows_modified ?? 0} MOD
            </small>
          </div>
        </div>
      </div>

      {/* Live RSU Telemetry Uplinks + Controller Decisions */}
      <div className="panel-grid panel-grid--2">
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 className="panel__title">RSU → SDVN Uplink Telemetry</h2>
              <p className="panel__sub">Data collected inside each RSU 350 m sector and sent to controller</p>
            </div>
            <span className="badge badge--blue">{uplinks.length} RSUs</span>
          </div>

          {uplinks.length === 0 ? (
            <div className="empty-state" style={{ padding: "2rem" }}>
              <p>Start the simulation to stream live RSU sector uplink telemetry.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>RSU</th>
                    <th>Vehicles</th>
                    <th>Jammed Roads</th>
                    <th>Avg Speed</th>
                    <th>HMM Risks</th>
                    <th>LSTM / Twin</th>
                    <th>Sector Status</th>
                  </tr>
                </thead>
                <tbody>
                  {uplinks.map((u) => {
                    const severe = u.severe_road_count ?? 0;
                    const degraded = u.degraded_links ?? 0;
                    const badgeStyle =
                      severe > 0
                        ? { color: "var(--accent-red)", background: "var(--accent-red-glow)", borderColor: "var(--accent-red)" }
                        : degraded > 0
                        ? { color: "var(--accent-amber)", background: "var(--accent-amber-glow)", borderColor: "var(--accent-amber)" }
                        : u.vehicle_count > 0
                        ? { color: "var(--accent-green)", background: "var(--accent-green-glow)", borderColor: "var(--accent-green)" }
                        : { color: "var(--text-muted)", background: "var(--bg-elevated)", borderColor: "var(--border)" };

                    const statusText =
                      severe > 0
                        ? "Jam Alert"
                        : degraded > 0
                        ? "Channel Risk"
                        : u.vehicle_count > 0
                        ? "Streaming"
                        : "Idle";

                    return (
                      <tr key={u.rsu_id}>
                        <td className="mono" style={{ fontWeight: 700, color: "var(--accent-cyan)" }}>
                          {u.rsu_id}
                        </td>
                        <td>{u.vehicle_count}</td>
                        <td>
                          {u.congested_roads?.length ?? 0}
                          {severe > 0 ? ` (${severe} heavy)` : ""}
                        </td>
                        <td className="mono">
                          {u.vehicle_count > 0 ? `${u.mean_speed_mps} m/s` : "—"}
                        </td>
                        <td>
                          {degraded}
                          {(u.critical_links ?? 0) > 0 ? ` (${u.critical_links} crit)` : ""}
                        </td>
                        <td className="mono">
                          {u.lstm_inflow_alerts ?? 0}L / {u.twin_rejected_routes ?? 0}T
                        </td>
                        <td>
                          <span className="congestion-badge" style={badgeStyle}>
                            {statusText}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 className="panel__title">SDVN Controller Decision Log</h2>
              <p className="panel__sub">Decisions triggered from RSU telemetry &amp; Twin forecasts</p>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {[
                { id: "ALL", label: "All" },
                { id: "TRAFFIC_REROUTE", label: "Detours" },
                { id: "SIGNAL_GREEN_WAVE", label: "Signals" },
                { id: "SPEED_HARMONIZATION", label: "Speed" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  className={filterCat === tab.id ? "btn-primary btn-sm" : "btn-ghost btn-sm"}
                  onClick={() => setFilterCat(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {!sdnEnabled ? (
            <div className="empty-state" style={{ padding: "2rem" }}>
              <h3>SDVN Controller is currently Off</h3>
              <p>Enable the SDVN Active toggle above to let RSU telemetry trigger proactive vehicle detours, signal green-waves, and speed harmonization.</p>
            </div>
          ) : filteredDecisions.length === 0 ? (
            <div className="empty-state" style={{ padding: "2rem" }}>
              <p>Waiting for RSU sector triggers (congestion, queues, or bottleneck detours)...</p>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 420, overflowY: "auto" }}>
              {filteredDecisions.map((d, idx) => {
                const meta = CATEGORY_META[d.category] ?? {
                  label: "SDVN Action",
                  color: "var(--accent-blue)",
                };
                return (
                  <div
                    key={`${d.timestamp}-${d.road_id}-${idx}`}
                    style={{
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--border)",
                      borderRadius: 8,
                      padding: "8px 12px",
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: "var(--accent-cyan)" }}>
                          {d.source_rsu ?? "RSU-SYNC"}
                        </span>
                        <span style={{ fontSize: 11, fontWeight: 600, color: meta.color }}>
                          [{meta.label}]
                        </span>
                        <span className="mono" style={{ fontSize: 11, color: "var(--text-primary)" }}>
                          {d.vehicle_id ? `${d.vehicle_id} · ` : ""}
                          {d.road_id}
                        </span>
                      </div>
                      <small className="mono" style={{ color: "var(--text-muted)", fontSize: 10 }}>
                        {d.trigger ?? d.congestion_level}
                      </small>
                    </div>
                    <div style={{ fontSize: 12, color: d.action.includes("restored") ? "var(--accent-green)" : "var(--text-secondary)" }}>
                      → {d.action}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
