import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from "recharts";
import "./pages.css";
import { getChartTheme } from "../utils/chartTheme";

function StatCard({ icon, label, value, sub, accent }) {
  return (
    <div className={`stat-card stat-card--${accent ?? "blue"}`}>
      <div className="stat-card__icon">{icon}</div>
      <div className="stat-card__body">
        <span className="stat-card__label">{label}</span>
        <strong className="stat-card__value">{value}</strong>
        <small className="stat-card__sub">{sub}</small>
      </div>
    </div>
  );
}

export default function DashboardPage({
  vehicles,
  simulationTime,
  analytics,
  stoppedVehicles,
  slowVehicles,
  movingVehicles,
  averageSpeed,
  stoppedPercentage,
  twinHealth,
  roadside,
  sdnEnabled,
  sdnStatus,
  onToggleSdn,
  onNavigate,
  theme = "dark",
}) {
  const { gridStroke, tickFill, tooltipStyle } = getChartTheme(theme);
  const congestionScore = vehicles.length
    ? Math.round(stoppedPercentage)
    : 0;

  const congestionLabel =
    congestionScore > 60 ? "Heavy" : congestionScore > 30 ? "Moderate" : "Light";

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <p className="page__eyebrow">CAPSTONE PROJECT · CSE AIML</p>
          <h1 className="page__title">SDVN Digital Twin</h1>
          <p className="page__desc">Intelligent vehicular network monitoring & simulation</p>
        </div>
      </div>

      {/* KPIs */}
      <div className="kpi-grid">
        <StatCard
          accent="blue"
          label="Active Vehicles"
          value={vehicles.length}
          sub="Currently detected by SUMO"
          icon={
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="1" y="3" width="15" height="13" rx="2" />
              <path d="M16 8h4l3 4v3h-7V8z" />
              <circle cx="5.5" cy="18.5" r="2.5" />
              <circle cx="18.5" cy="18.5" r="2.5" />
            </svg>
          }
        />
        <StatCard
          accent="green"
          label="Average Speed"
          value={`${averageSpeed.toFixed(2)} m/s`}
          sub="Across all active vehicles"
          icon={
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12h14M12 5l7 7-7 7" />
            </svg>
          }
        />
        <StatCard
          accent="amber"
          label="Simulation Time"
          value={`${simulationTime.toFixed(1)}s`}
          sub="SUMO simulation clock"
          icon={
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
          }
        />
        <StatCard
          accent={congestionScore > 60 ? "red" : congestionScore > 30 ? "amber" : "green"}
          label="Congestion"
          value={congestionLabel}
          sub={`${stoppedPercentage.toFixed(1)}% vehicles stopped`}
          icon={
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <line x1="8" y1="6" x2="21" y2="6" />
              <line x1="8" y1="12" x2="21" y2="12" />
              <line x1="8" y1="18" x2="21" y2="18" />
              <line x1="3" y1="6" x2="3.01" y2="6" />
              <line x1="3" y1="12" x2="3.01" y2="12" />
              <line x1="3" y1="18" x2="3.01" y2="18" />
            </svg>
          }
        />
      </div>

      <section className={`twin-health twin-health--${twinHealth?.level ?? "offline"}`} aria-live="polite">
        <div className="twin-health__signal"><span /></div>
        <div className="twin-health__copy">
          <p className="twin-health__eyebrow">DIGITAL TWIN SYNCHRONIZATION</p>
          <h2>{(twinHealth?.level ?? "offline").replace("-", " ")}</h2>
          <p>{twinHealth?.message ?? "Connecting to the Digital Twin backend."}</p>
        </div>
        <div className="twin-health__facts">
          <div><span>Snapshot version</span><strong>v{twinHealth?.version ?? 0}</strong></div>
          <div><span>State age</span><strong>{twinHealth?.snapshot_age_ms == null ? "—" : `${twinHealth.snapshot_age_ms} ms`}</strong></div>
          <div><span>Recent snapshots</span><strong>{twinHealth ? `${twinHealth.history_size}/${twinHealth.history_capacity}` : "—"}</strong></div>
        </div>
      </section>

      {/* SDN Control Plane Panel */}
      <div className="panel">
        <div className="panel__head">
          <div>
            <p className="twin-health__eyebrow">SOFTWARE-DEFINED NETWORKING</p>
            <h2 className="panel__title">SDN Control Plane</h2>
            <p className="panel__sub">
              RSUs send sector telemetry &amp; AI risks to the SDVN Controller to coordinate vehicle detours, signal green-waves, speed caps &amp; OpenFlow routes
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {onNavigate && (
              <button className="btn-ghost btn-sm" onClick={() => onNavigate("sdn")}>
                SDN Control Center →
              </button>
            )}
            <button
              className={`toggle-btn${sdnEnabled ? " toggle-btn--on" : ""}`}
              onClick={onToggleSdn}
              role="switch"
              aria-checked={sdnEnabled}
              style={{ flexShrink: 0 }}
            >
              <span className="toggle-btn__thumb" />
              <span>{sdnEnabled ? "Active" : "Off"}</span>
            </button>
          </div>
        </div>

        {sdnEnabled && (
          <div style={{ padding: "0 1.25rem 1.25rem", display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
              <div>
                <small style={{ color: "var(--text-muted)", fontSize: 11 }}>RSU UPLINKS</small>
                <p style={{ margin: 0, fontSize: 22, fontWeight: 700, color: "var(--accent-blue)" }}>
                  {sdnStatus?.rsu_uplink_stats?.active_rsus ?? 0}/{sdnStatus?.rsu_uplink_stats?.total_rsus ?? 0}
                </p>
                <small style={{ color: "var(--text-muted)" }}>
                  {sdnStatus?.rsu_uplink_stats?.packets_sent ?? 0} msgs sent
                </small>
              </div>
              <div>
                <small style={{ color: "var(--text-muted)", fontSize: 11 }}>VEHICLE DETOURS</small>
                <p style={{ margin: 0, fontSize: 22, fontWeight: 700, color: "var(--accent-purple)" }}>
                  {sdnStatus?.vehicle_reroute_count ?? 0}
                </p>
                <small style={{ color: "var(--text-muted)" }}>SUMO reroutes</small>
              </div>
              <div>
                <small style={{ color: "var(--text-muted)", fontSize: 11 }}>GREEN-WAVE SIGNALS</small>
                <p style={{ margin: 0, fontSize: 22, fontWeight: 700, color: "#06b6d4" }}>
                  {sdnStatus?.signal_override_count ?? 0}
                </p>
                <small style={{ color: "var(--text-muted)" }}>adaptive junctions</small>
              </div>
              <div>
                <small style={{ color: "var(--text-muted)", fontSize: 11 }}>SPEED OVERRIDES</small>
                <p style={{ margin: 0, fontSize: 22, fontWeight: 700, color: "#f59e0b" }}>
                  {sdnStatus?.override_count ?? 0}
                </p>
                <small style={{ color: "var(--text-muted)" }}>roads throttled</small>
              </div>
              <div>
                <small style={{ color: "var(--text-muted)", fontSize: 11 }}>CONTROLLER</small>
                <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: "#22c55e" }}>
                  ● RSU-Driven SDVN + DQN
                </p>
                <small style={{ color: "var(--text-muted)" }}>Reroutes + Green-Wave + OpenFlow</small>
              </div>
            </div>

            {sdnStatus?.recent_decisions?.length > 0 && (
              <div>
                <p style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6 }}>RECENT RSU → SDVN DECISIONS</p>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {sdnStatus.recent_decisions.slice(0, 5).map((d, i) => (
                    <div key={i} style={{
                      fontSize: 11, fontFamily: "monospace",
                      background: "var(--bg-elevated)", borderRadius: 6,
                      padding: "4px 10px", color: "var(--text-muted)",
                      display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap"
                    }}>
                      <span style={{ color: "var(--accent-cyan)", fontWeight: 700 }}>{d.source_rsu ?? "RSU"}</span>
                      <span style={{ color: "var(--accent-blue)", minWidth: 96 }}>{d.vehicle_id || d.road_id}</span>
                      <span style={{
                        color: d.action.includes("restored")
                          ? "#22c55e"
                          : d.category === "TRAFFIC_REROUTE"
                          ? "var(--accent-purple)"
                          : d.category === "SIGNAL_GREEN_WAVE"
                          ? "#06b6d4"
                          : "#f59e0b"
                      }}>
                        {d.action}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {!sdnEnabled && (
          <p style={{ padding: "0 1.25rem 1.25rem", fontSize: 13, color: "var(--text-muted)" }}>
            Enable the SDN controller to let the system automatically manage road speed limits
            and reduce congestion in real time. Toggle above or go to Settings.
          </p>
        )}
      </div>

      <section className="twin-architecture">
        <div className="panel__head">
          <div>
            <p className="twin-health__eyebrow">PHYSICAL ROADSIDE MODEL + DIGITAL TWIN</p>
            <h2 className="panel__title">How this Digital Twin works</h2>
            <p className="panel__sub">A transparent architecture view for demonstration and review</p>
          </div>
        </div>
        <div className="twin-flow">
          <div className="twin-flow__node">
            <span className="twin-flow__icon">🚗</span>
            <strong>Traffic environment</strong>
            <small>SUMO Bengaluru vehicles and roads</small>
          </div>
          <div className="twin-flow__arrow">→<small>telemetry</small></div>
          <div className="twin-flow__node twin-flow__node--roadside">
            <span className="twin-flow__icon">📡</span>
            <strong>Virtual roadside units</strong>
            <small>{roadside?.online_units ?? 0}/{roadside?.unit_count ?? 0} online · {roadside?.coverage_percent ?? 0}% vehicle coverage</small>
          </div>
          <div className="twin-flow__arrow">→<small>synchronized state</small></div>
          <div className="twin-flow__node twin-flow__node--twin">
            <span className="twin-flow__icon">◈</span>
            <strong>Digital Twin</strong>
            <small>Versioned vehicle, road, and health snapshots</small>
          </div>
          <div className="twin-flow__arrow">→<small>visualize</small></div>
          <div className="twin-flow__node">
            <span className="twin-flow__icon">▥</span>
            <strong>SDVN dashboard</strong>
            <small>Live monitoring and congestion insight</small>
          </div>
        </div>
        <p className="twin-architecture__note">Current data source: <strong>{roadside?.data_source ?? "waiting for simulation"}</strong>. Connect a real RSU, camera, or GPS adapter later to replace this source without changing the Twin snapshot API.</p>
      </section>

      {/* Traffic breakdown */}
      <div className="panel-grid panel-grid--3">
        <div className="panel">
          <div className="panel__head">
            <h2 className="panel__title">Vehicle Status</h2>
          </div>
          <div className="breakdown">
            <div className="breakdown__item">
              <div className="breakdown__dot" style={{ background: "#ef4444" }} />
              <div className="breakdown__info">
                <span>Stopped</span>
                <strong>{stoppedVehicles}</strong>
              </div>
              <div className="breakdown__bar-wrap">
                <div
                  className="breakdown__bar"
                  style={{
                    width: vehicles.length ? `${(stoppedVehicles / vehicles.length) * 100}%` : "0%",
                    background: "#ef4444",
                  }}
                />
              </div>
            </div>
            <div className="breakdown__item">
              <div className="breakdown__dot" style={{ background: "#f59e0b" }} />
              <div className="breakdown__info">
                <span>Slow</span>
                <strong>{slowVehicles}</strong>
              </div>
              <div className="breakdown__bar-wrap">
                <div
                  className="breakdown__bar"
                  style={{
                    width: vehicles.length ? `${(slowVehicles / vehicles.length) * 100}%` : "0%",
                    background: "#f59e0b",
                  }}
                />
              </div>
            </div>
            <div className="breakdown__item">
              <div className="breakdown__dot" style={{ background: "#22c55e" }} />
              <div className="breakdown__info">
                <span>Moving</span>
                <strong>{movingVehicles}</strong>
              </div>
              <div className="breakdown__bar-wrap">
                <div
                  className="breakdown__bar"
                  style={{
                    width: vehicles.length ? `${(movingVehicles / vehicles.length) * 100}%` : "0%",
                    background: "#22c55e",
                  }}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="panel" style={{ gridColumn: "span 2" }}>
          <div className="panel__head">
            <h2 className="panel__title">Traffic History</h2>
            <p className="panel__sub">Vehicle count over simulation time</p>
          </div>
          <div style={{ height: 180 }}>
            {analytics?.history?.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={analytics.history}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                  <XAxis
                    dataKey="simulation_time"
                    tickFormatter={(v) => `${v}s`}
                    tick={{ fill: tickFill, fontSize: 10 }}
                  />
                  <YAxis tick={{ fill: tickFill, fontSize: 10 }} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Line
                    type="monotone"
                    dataKey="vehicle_count"
                    name="Vehicles"
                    stroke="#3b82f6"
                    strokeWidth={2}
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty-chart">No data yet — start the simulation</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
