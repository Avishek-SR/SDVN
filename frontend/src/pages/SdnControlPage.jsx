import { useState, useMemo } from "react";
import SdvnFlowCanvas from "../components/SdvnFlowCanvas";
import "./pages.css";
import "./SdnControlPage.css";

const CATEGORY_META = {
  TRAFFIC_REROUTE: { label: "Vehicle Detour", color: "var(--accent-purple)" },
  SIGNAL_GREEN_WAVE: { label: "Signal Green-Wave", color: "var(--accent-cyan)" },
  SPEED_HARMONIZATION: { label: "Speed Cap", color: "var(--accent-amber)" },
  OPENFLOW: { label: "OpenFlow Rule", color: "var(--accent-blue)" },
};

const HMM_COLORS = {
  EXCELLENT: "#22c55e",
  GOOD: "#3b82f6",
  DEGRADING: "#f59e0b",
  CRITICAL: "#ef4444",
};

function HopChain({ path, isRejected = false }) {
  if (!path || path.length === 0) {
    return <span style={{ fontSize: 11, color: "var(--text-muted)" }}>No path assigned</span>;
  }
  return (
    <div className="sdvn-hop-chain">
      {path.map((node, i) => {
        const isSrc = i === 0;
        const isRsu = String(node).startsWith("RSU-");
        const cls = isSrc
          ? "sdvn-hop-pill sdvn-hop-pill--src"
          : isRsu
          ? "sdvn-hop-pill sdvn-hop-pill--rsu"
          : "sdvn-hop-pill";
        return (
          <span key={`${node}-${i}`} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span className={cls} style={isRejected && !isSrc ? { opacity: 0.78 } : undefined}>
              {node}
            </span>
            {i < path.length - 1 && <span className="sdvn-hop-arrow">→</span>}
          </span>
        );
      })}
    </div>
  );
}

function LstmMiniPlot({ mobVeh, theme }) {
  if (!mobVeh || !mobVeh.pred_1s || !mobVeh.pred_3s || !mobVeh.pred_5s) {
    return (
      <div className="sdvn-traj-box">
        <div className="sdvn-path-head" style={{ marginBottom: 0 }}>
          <span className="sdvn-path-title">LSTM Future Trajectory (t+1..5s)</span>
        </div>
        <div className="empty-state" style={{ padding: "1.6rem 0.5rem" }}>
          <p style={{ fontSize: 12 }}>Waiting for 5 consecutive 1 Hz samples to predict path…</p>
        </div>
      </div>
    );
  }

  const pts = [
    { label: "NOW", x: Number(mobVeh.current_x ?? 0), y: Number(mobVeh.current_y ?? 0) },
    { label: "t+1s", x: Number(mobVeh.pred_1s.x), y: Number(mobVeh.pred_1s.y) },
    { label: "t+3s", x: Number(mobVeh.pred_3s.x), y: Number(mobVeh.pred_3s.y) },
    { label: "t+5s", x: Number(mobVeh.pred_5s.x), y: Number(mobVeh.pred_5s.y) },
  ];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const span = Math.max(maxX - minX, maxY - minY, 6);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const W = 280;
  const H = 136;
  const pad = 26;
  const scale = Math.min((W - pad * 2) / span, (H - pad * 2) / span);
  const mx = (x) => W / 2 + (x - cx) * scale;
  const my = (y) => H / 2 - (y - cy) * scale;
  const lineStr = pts.map((p) => `${mx(p.x).toFixed(1)},${my(p.y).toFixed(1)}`).join(" ");
  const isLight = theme === "light";

  return (
    <div className="sdvn-traj-box">
      <div className="sdvn-path-head" style={{ marginBottom: 0 }}>
        <span className="sdvn-path-title">LSTM Future Trajectory (t+1..5s)</span>
        <span className="badge badge--blue">
          {Number(mobVeh.predicted_travel_5s_m ?? 0).toFixed(1)} m ahead
        </span>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="sdvn-traj-svg" role="img" aria-label="Predicted LSTM trajectory plot">
        <defs>
          <pattern id="lstm-mini-grid" width="20" height="20" patternUnits="userSpaceOnUse">
            <path d="M 20 0 L 0 0 0 20" fill="none" stroke={isLight ? "#e2e8f0" : "#1e3050"} strokeWidth="0.7" />
          </pattern>
        </defs>
        <rect width={W} height={H} fill="url(#lstm-mini-grid)" />
        <polyline
          points={lineStr}
          fill="none"
          stroke="#06b6d4"
          strokeWidth="2.4"
          strokeDasharray="5 4"
          strokeLinecap="round"
        />
        {pts.map((p, i) => {
          const sx = mx(p.x);
          const sy = my(p.y);
          const isNow = i === 0;
          return (
            <g key={p.label}>
              <circle
                cx={sx}
                cy={sy}
                r={isNow ? 5.5 : 4}
                fill={isNow ? "#22c55e" : "#06b6d4"}
                stroke={isLight ? "#ffffff" : "#060d18"}
                strokeWidth="1.5"
              />
              <text
                x={sx}
                y={sy - 9}
                textAnchor="middle"
                fontSize="8.5"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
                fill={isLight ? "#0f172a" : "#cbd5e1"}
              >
                {p.label}
              </text>
            </g>
          );
        })}
      </svg>

      <div className="sdvn-horizon-grid">
        {[
          { k: "t+1s", p: mobVeh.pred_1s },
          { k: "t+3s", p: mobVeh.pred_3s },
          { k: "t+5s", p: mobVeh.pred_5s },
        ].map(({ k, p }) => (
          <div key={k} className="sdvn-horizon-item">
            <span>{k}</span>
            <strong>
              ({Number(p.x).toFixed(0)}, {Number(p.y).toFixed(0)})
            </strong>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function SdnControlPage({
  status,
  sdnEnabled,
  sdnStatus,
  onToggleSdn,
  sdnFlows,
  routeVerification,
  vehicles = [],
  selected,
  onSelect,
  hmmData,
  mobilityData,
  dqnData,
  simulationTime,
  onNavigate,
  theme = "dark",
}) {
  const [filterCat, setFilterCat] = useState("ALL");
  const [rsuFilter, setRsuFilter] = useState(null);
  const [manualVehId, setManualVehId] = useState(null);

  const isLive = status === "running";
  const uplinks = useMemo(() => sdnStatus?.rsu_uplinks ?? [], [sdnStatus]);
  const uplinkStats = sdnStatus?.rsu_uplink_stats ?? {};
  const decisions = useMemo(() => sdnStatus?.recent_decisions ?? [], [sdnStatus]);
  const openflowEvents = useMemo(() => sdnFlows?.recent_events ?? [], [sdnFlows]);
  const openflowStats = sdnFlows?.stats ?? sdnStatus?.stats ?? {};
  const activeFlows = sdnStatus?.active_flows ?? sdnFlows?.active_flows ?? 0;
  const ryuStatus = sdnFlows?.ryu ?? {};

  const hmmSummary = hmmData?.summary ?? {};
  const hmmModel = hmmData?.model ?? {};
  const hmmEval = hmmModel.training_info?.eval_stats ?? null;
  const stateNames = hmmModel.state_names ?? ["EXCELLENT", "GOOD", "DEGRADING", "CRITICAL"];
  const stateCounts = hmmSummary.state_counts ?? {};
  const totalHmmStates = Math.max(
    1,
    stateNames.reduce((acc, s) => acc + (stateCounts[s] ?? 0), 0)
  );

  const mobSummary = mobilityData?.summary ?? {};
  const mobModel = mobilityData?.model ?? {};
  const mobEval = mobModel.training_info?.eval_stats ?? null;
  const mobVehicles = useMemo(() => mobilityData?.summary?.vehicles ?? [], [mobilityData]);

  const verComp = routeVerification?.comparison ?? {};
  const verCum = routeVerification?.cumulative ?? {};
  const verDecisions = useMemo(() => routeVerification?.decisions ?? [], [routeVerification]);

  const dqnRouting = dqnData?.routing ?? {};
  const dqnSelections = useMemo(() => dqnData?.routing?.selections ?? [], [dqnData]);
  const dqnBench = dqnData?.training_info?.eval_comparison ?? null;

  // Resolve focused vehicle cleanly (manual choice -> app selection -> first rerouted -> first active)
  const focusVehicleId = useMemo(() => {
    if (manualVehId && vehicles.some((v) => String(v.vehicle_id) === String(manualVehId))) {
      return String(manualVehId);
    }
    if (selected?.vehicle_id && vehicles.some((v) => String(v.vehicle_id) === String(selected.vehicle_id))) {
      return String(selected.vehicle_id);
    }
    const rerouted = dqnSelections.find((s) => s.rerouted);
    if (rerouted && vehicles.some((v) => String(v.vehicle_id) === String(rerouted.vehicle_id))) {
      return String(rerouted.vehicle_id);
    }
    return vehicles[0] ? String(vehicles[0].vehicle_id) : null;
  }, [manualVehId, selected, dqnSelections, vehicles]);

  const focusVehicle = useMemo(
    () => vehicles.find((v) => String(v.vehicle_id) === String(focusVehicleId)) ?? null,
    [vehicles, focusVehicleId]
  );

  const focusSelection = useMemo(
    () => dqnSelections.find((s) => String(s.vehicle_id) === String(focusVehicleId)) ?? null,
    [dqnSelections, focusVehicleId]
  );

  const focusVerification = useMemo(
    () => verDecisions.find((d) => String(d.vehicle_id) === String(focusVehicleId)) ?? null,
    [verDecisions, focusVehicleId]
  );

  const focusMobility = useMemo(
    () => mobVehicles.find((m) => String(m.vehicle_id) === String(focusVehicleId)) ?? null,
    [mobVehicles, focusVehicleId]
  );

  const focusRsu = useMemo(() => {
    if (!focusVehicleId) return null;
    return uplinks.find((u) => (u.vehicle_ids ?? []).map(String).includes(String(focusVehicleId))) ?? null;
  }, [uplinks, focusVehicleId]);

  const handleSelectVehicle = (veh) => {
    if (!veh) return;
    setManualVehId(String(veh.vehicle_id));
    onSelect?.(veh);
  };

  const handleToggleRsuFilter = (rsuId) => {
    setRsuFilter((prev) => (prev === rsuId ? null : rsuId));
  };

  // Merge controller decisions + OpenFlow events into unified filterable command feed
  const combinedFeed = useMemo(() => {
    const out = [];
    for (const d of decisions) {
      out.push({
        source_rsu: d.source_rsu ?? "RSU-SYNC",
        category: d.category ?? "SPEED_HARMONIZATION",
        target: d.vehicle_id ? `${d.vehicle_id} · ${d.road_id}` : d.road_id,
        trigger: d.trigger ?? d.congestion_level,
        action: d.action,
        timestamp: d.timestamp ?? "",
      });
    }
    for (const ev of openflowEvents.slice(0, 18)) {
      out.push({
        source_rsu: ev.path?.[ev.path.length - 1] ?? "OF-CTRL",
        category: "OPENFLOW",
        target: `${ev.vehicle_id ?? ev.flow_id} · ${ev.event}`,
        trigger: ev.reason ?? "OpenFlow reconciliation",
        action: `${ev.event} ${Array.isArray(ev.path) ? ev.path.join(" → ") : ""}`,
        timestamp: ev.timestamp ?? "",
      });
    }
    return out
      .filter((item) => (filterCat === "ALL" ? true : item.category === filterCat))
      .filter((item) => (!rsuFilter ? true : item.source_rsu === rsuFilter))
      .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))
      .slice(0, 40);
  }, [decisions, openflowEvents, filterCat, rsuFilter]);

  return (
    <div className="page">
      {/* ── Header ── */}
      <div className="sdvn-hero-bar">
        <div>
          <p className="page__eyebrow">REAL-TIME CYBER-PHYSICAL CONTROL PLANE · V2I → RSU → SDVN → AI</p>
          <h1 className="page__title">SDVN Master Controller</h1>
          <p className="page__desc">
            Live end-to-end orchestration: vehicles stream to RSUs, the centralized SDVN Controller runs HMM, LSTM, Digital Twin Verification &amp; DQN, then dispatches OpenFlow routes, vehicle detours, signal green-waves &amp; speed caps
          </p>
        </div>

        <div className="sdvn-hero-actions">
          <span className={`sdvn-live-pill ${isLive ? "sdvn-live-pill--active" : "sdvn-live-pill--idle"}`}>
            <span className="sdvn-pulse-dot" />
            {isLive ? `LIVE · t=${Number(simulationTime ?? 0).toFixed(1)}s` : "IDLE"}
          </span>
          <button className="btn-ghost btn-sm" onClick={() => onNavigate?.("qos")}>
            Train AI Models →
          </button>
          <button className="btn-ghost btn-sm" onClick={() => onNavigate?.("map")}>
            Open 3D Twin →
          </button>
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

      {/* ── Hero Live Animated Flow Diagram ── */}
      <section className="sdvn-flow-panel">
        <div className="sdvn-flow-panel__head">
          <div>
            <p className="twin-health__eyebrow">REAL-TIME PACKET &amp; DECISION FLOW</p>
            <h2 className="panel__title">Vehicles → RSUs → SDVN AI Brain (HMM · LSTM · Twin · DQN) → Actuation</h2>
          </div>
          <div className="sdvn-flow-legend">
            <span><i className="sdvn-legend-dot" style={{ background: "#38bdf8" }} /> V2I Telemetry</span>
            <span><i className="sdvn-legend-dot" style={{ background: "#22c55e" }} /> RSU Uplink (OK)</span>
            <span><i className="sdvn-legend-dot" style={{ background: "#f59e0b" }} /> Channel Risk</span>
            <span><i className="sdvn-legend-dot" style={{ background: "#ef4444" }} /> Jam Alert</span>
            <span><i className="sdvn-legend-dot" style={{ background: "#a855f7" }} /> OpenFlow / Feedback</span>
          </div>
        </div>
        <SdvnFlowCanvas
          isLive={isLive}
          sdnEnabled={sdnEnabled}
          vehicles={vehicles}
          uplinks={uplinks}
          hmmSummary={hmmSummary}
          mobilitySummary={mobSummary}
          routeVerification={routeVerification}
          dqnRouting={dqnRouting}
          sdnFlows={sdnFlows}
          sdnStatus={sdnStatus}
          focusVehicleId={focusVehicleId}
          focusSelection={focusSelection}
          activeRsuFilter={rsuFilter}
          onSelectVehicle={handleSelectVehicle}
          onSelectRsu={handleToggleRsuFilter}
          theme={theme}
        />
      </section>

      {/* ── 5-Column KPI Strip ── */}
      <div className="sdvn-kpi-grid">
        <div className="stat-card stat-card--cyan">
          <div className="stat-card__icon">📡</div>
          <div className="stat-card__body">
            <span className="stat-card__label">RSU Uplinks</span>
            <strong className="stat-card__value">
              {uplinkStats.active_rsus ?? 0}/{uplinkStats.total_rsus ?? uplinks.length}
            </strong>
            <small className="stat-card__sub">
              {uplinkStats.packets_sent ?? 0} pkts · {uplinkStats.total_kb ?? 0} KB
            </small>
          </div>
        </div>

        <div className="stat-card stat-card--purple">
          <div className="stat-card__icon">↪️</div>
          <div className="stat-card__body">
            <span className="stat-card__label">Vehicle Detours</span>
            <strong className="stat-card__value">{sdnStatus?.vehicle_reroute_count ?? 0}</strong>
            <small className="stat-card__sub">Proactive jam bypasses</small>
          </div>
        </div>

        <div className="stat-card stat-card--green">
          <div className="stat-card__icon">🚦</div>
          <div className="stat-card__body">
            <span className="stat-card__label">Green-Wave Signals</span>
            <strong className="stat-card__value">{sdnStatus?.signal_override_count ?? 0}</strong>
            <small className="stat-card__sub">Adaptive RSU junctions</small>
          </div>
        </div>

        <div className="stat-card stat-card--amber">
          <div className="stat-card__icon">🛡️</div>
          <div className="stat-card__body">
            <span className="stat-card__label">Speed Caps</span>
            <strong className="stat-card__value">{sdnStatus?.override_count ?? 0}</strong>
            <small className="stat-card__sub">RSU-monitored edges</small>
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

      {/* ── Live Vehicle Path & Prediction Inspector ── */}
      <div className="panel">
        <div className="panel__head panel__head--row">
          <div>
            <p className="twin-health__eyebrow">LIVE VEHICLE INSPECTOR · PATH + PREDICTION</p>
            <h2 className="panel__title">Assigned Vehicle Path &amp; Future Forecast</h2>
            <p className="panel__sub">
              Click any vehicle in the flow diagram above or pick one here to compare Baseline Shortest-ETX vs Twin-Verified DQN routing and LSTM trajectory prediction
            </p>
          </div>
          <select
            className="sdvn-veh-select"
            aria-label="Inspect vehicle"
            value={focusVehicleId ?? ""}
            onChange={(e) => {
              const found = vehicles.find((v) => String(v.vehicle_id) === e.target.value);
              if (found) handleSelectVehicle(found);
            }}
          >
            {vehicles.length === 0 ? (
              <option value="">No active vehicles</option>
            ) : (
              vehicles.slice(0, 80).map((v) => {
                const sel = dqnSelections.find((s) => String(s.vehicle_id) === String(v.vehicle_id));
                return (
                  <option key={v.vehicle_id} value={v.vehicle_id}>
                    {v.vehicle_id} ({(v.speed * 3.6).toFixed(0)} km/h){sel?.rerouted ? " ★ rerouted" : ""}
                  </option>
                );
              })
            )}
          </select>
        </div>

        {!focusVehicle ? (
          <div className="empty-state" style={{ padding: "2rem" }}>
            <p>Start the simulation to inspect live vehicle paths, Twin verification gates, and LSTM predictions.</p>
          </div>
        ) : (
          <>
            <div className="sdvn-veh-stats">
              <div className="sdvn-mini-stat">
                <span>Vehicle ID</span>
                <strong className="mono">{focusVehicle.vehicle_id}</strong>
              </div>
              <div className="sdvn-mini-stat">
                <span>Class / Road</span>
                <strong className="mono">
                  {(focusVehicle.vehicle_type ?? "car").toUpperCase()} · {focusVehicle.road_id}
                </strong>
              </div>
              <div className="sdvn-mini-stat">
                <span>Live Speed</span>
                <strong className="mono">
                  {(focusVehicle.speed * 3.6).toFixed(1)} km/h ({focusVehicle.speed.toFixed(1)} m/s)
                </strong>
              </div>
              <div className="sdvn-mini-stat">
                <span>Serving RSU</span>
                <strong className="mono" style={{ color: "var(--accent-cyan)" }}>
                  {focusRsu?.rsu_id ?? "Scanning…"}
                </strong>
              </div>
              <div className="sdvn-mini-stat">
                <span>Position (X, Y)</span>
                <strong className="mono">
                  ({Number(focusVehicle.x).toFixed(0)}, {Number(focusVehicle.y).toFixed(0)})
                </strong>
              </div>
            </div>

            <div className="sdvn-inspector-grid">
              <div>
                {/* Baseline Path Card */}
                <div
                  className={`sdvn-path-card${
                    focusVerification?.baseline_status === "REJECTED" ? " sdvn-path-card--rejected" : ""
                  }`}
                >
                  <div className="sdvn-path-head">
                    <span className="sdvn-path-title">1. Baseline Shortest-ETX Path</span>
                    <span
                      className="congestion-badge"
                      style={{
                        color: focusVerification?.baseline_status === "VERIFIED" ? "#22c55e" : "#ef4444",
                        borderColor: focusVerification?.baseline_status === "VERIFIED" ? "#22c55e" : "#ef4444",
                        background:
                          focusVerification?.baseline_status === "VERIFIED"
                            ? "rgba(34,197,94,0.12)"
                            : "rgba(239,68,68,0.12)",
                      }}
                    >
                      {focusVerification?.baseline_status ?? "EVALUATING"}
                    </span>
                  </div>
                  <HopChain
                    path={focusVerification?.baseline_path ?? focusSelection?.baseline_path}
                    isRejected={focusVerification?.baseline_status === "REJECTED"}
                  />
                  {focusVerification && (
                    <div className="sdvn-path-metrics">
                      <span>Sim PDR: <strong>{((focusVerification.baseline_sim_pdr ?? 0) * 100).toFixed(1)}%</strong></span>
                      <span>Sim ETX: <strong>{focusVerification.baseline_sim_etx}</strong></span>
                    </div>
                  )}
                  {focusVerification?.baseline_rejection_reasons?.length > 0 && (
                    <div className="sdvn-reasons">
                      ⚠ {focusVerification.baseline_rejection_reasons.join(" · ")}
                    </div>
                  )}
                </div>

                {/* Chosen SDVN DQN Path Card */}
                <div className="sdvn-path-card sdvn-path-card--chosen">
                  <div className="sdvn-path-head">
                    <span className="sdvn-path-title" style={{ color: "var(--accent-purple)" }}>
                      2. SDVN Chosen Path ({focusSelection?.selection_policy ?? "DQN+TwinGate"})
                      {focusSelection?.rerouted ? " · ★ REROUTED" : ""}
                    </span>
                    <span
                      className="congestion-badge"
                      style={{
                        color: focusSelection?.twin_status === "VERIFIED" ? "#22c55e" : "#f59e0b",
                        borderColor: focusSelection?.twin_status === "VERIFIED" ? "#22c55e" : "#f59e0b",
                        background:
                          focusSelection?.twin_status === "VERIFIED"
                            ? "rgba(34,197,94,0.14)"
                            : "rgba(245,158,11,0.14)",
                      }}
                    >
                      {focusSelection?.twin_status ?? "PENDING"}
                    </span>
                  </div>
                  <HopChain path={focusSelection?.selected_path ?? focusVerification?.chosen_path} />
                  {focusSelection && (
                    <div className="sdvn-path-metrics">
                      <span>Q-Value: <strong style={{ color: "var(--accent-purple)" }}>{Number(focusSelection.q_value).toFixed(3)}</strong></span>
                      <span>PDR: <strong>{(focusSelection.sim_pdr * 100).toFixed(1)}%</strong></span>
                      <span>ETX: <strong>{focusSelection.sim_etx}</strong></span>
                      <span>Delay: <strong>{focusSelection.sim_delay_ms} ms</strong></span>
                      <span>Jitter: <strong>{focusSelection.sim_jitter_ms} ms</strong></span>
                      <span>Stability: <strong>{(focusSelection.sim_stability * 100).toFixed(1)}%</strong></span>
                    </div>
                  )}
                </div>

                {/* Candidate Paths Evaluated by Twin Gate */}
                {focusVerification?.candidates?.length > 0 && (
                  <div className="table-wrap" style={{ marginTop: 10 }}>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Candidate Path (Twin Rollout)</th>
                          <th>Gate</th>
                          <th>PDR</th>
                          <th>ETX</th>
                          <th>Delay</th>
                          <th>Stability</th>
                        </tr>
                      </thead>
                      <tbody>
                        {focusVerification.candidates.map((cand, idx) => (
                          <tr key={idx}>
                            <td className="mono" style={{ fontSize: 11 }}>
                              {(cand.path ?? []).join(" → ")}
                              {cand.rejection_reasons?.length > 0 && (
                                <div style={{ color: "var(--accent-red)", fontSize: 10, marginTop: 2 }}>
                                  {cand.rejection_reasons[0]}
                                </div>
                              )}
                            </td>
                            <td>
                              <span
                                className="congestion-badge"
                                style={{
                                  color: cand.verified ? "#22c55e" : "#ef4444",
                                  borderColor: cand.verified ? "#22c55e" : "#ef4444",
                                  background: cand.verified ? "rgba(34,197,94,0.12)" : "rgba(239,68,68,0.12)",
                                }}
                              >
                                {cand.status}
                              </span>
                            </td>
                            <td className="mono">{((cand.sim_pdr ?? 0) * 100).toFixed(1)}%</td>
                            <td className="mono">{cand.sim_etx}</td>
                            <td className="mono">{cand.sim_delay_ms} ms</td>
                            <td className="mono">{((cand.sim_stability ?? 0) * 100).toFixed(1)}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <LstmMiniPlot mobVeh={focusMobility} theme={theme} />
            </div>
          </>
        )}
      </div>

      {/* ── 4-Model AI Brain Deep-Dive Grid ── */}
      <div className="sdvn-ai-grid">
        {/* HMM Card */}
        <div className="sdvn-ai-card" style={{ "--card-accent": "#22c55e" }}>
          <div className="sdvn-ai-card__head">
            <div>
              <div className="sdvn-ai-card__eyebrow">STAGE 2 · PROBABILISTIC</div>
              <div className="sdvn-ai-card__title">Gaussian HMM Link Model</div>
            </div>
            <span className="badge badge--green">{hmmModel.trained ? "Trained" : "Prior"}</span>
          </div>
          <div className="sdvn-stacked-bar" title="Live HMM link-state distribution">
            {stateNames.map((s) => (
              <div
                key={s}
                style={{
                  width: `${((stateCounts[s] ?? 0) / totalHmmStates) * 100}%`,
                  background: HMM_COLORS[s] ?? "#64748b",
                }}
              />
            ))}
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "var(--text-muted)", flexWrap: "wrap", gap: 4 }}>
            {stateNames.map((s) => (
              <span key={s} style={{ color: HMM_COLORS[s] }}>
                {s.slice(0, 3)}: {stateCounts[s] ?? 0}
              </span>
            ))}
          </div>
          <div className="sdvn-ai-kv-list">
            <div className="sdvn-ai-kv"><span>Tracked Links</span><strong>{hmmSummary.tracked_links ?? 0}</strong></div>
            <div className="sdvn-ai-kv"><span>t+3s At-Risk</span><strong style={{ color: "#f59e0b" }}>{hmmSummary.predicted_at_risk_3s ?? 0}</strong></div>
            <div className="sdvn-ai-kv"><span>t+1s Accuracy</span><strong>{hmmEval ? `${hmmEval.t1_state_accuracy_pct}%` : "—"}</strong></div>
            <div className="sdvn-ai-kv"><span>Risk F1 Score</span><strong>{hmmEval ? hmmEval.risk_warning_f1 : "—"}</strong></div>
          </div>
        </div>

        {/* LSTM Card */}
        <div className="sdvn-ai-card" style={{ "--card-accent": "#06b6d4" }}>
          <div className="sdvn-ai-card__head">
            <div>
              <div className="sdvn-ai-card__eyebrow">STAGE 3 · DEEP LEARNING</div>
              <div className="sdvn-ai-card__title">LSTM Trajectory Predictor</div>
            </div>
            <span className="badge badge--blue">{mobModel.trained ? "Trained" : "Prior"}</span>
          </div>
          {mobEval ? (
            <>
              <div className="sdvn-bar-row">
                <div className="sdvn-bar-label">
                  <span>LSTM ADE (t+1..5s)</span>
                  <strong className="mono">{mobEval.lstm_ade_m} m</strong>
                </div>
                <div className="sdvn-bar-track">
                  <div
                    className="sdvn-bar-fill"
                    style={{
                      width: `${Math.min(100, (mobEval.lstm_ade_m / Math.max(mobEval.cv_baseline_ade_m, 1)) * 100)}%`,
                      background: "#06b6d4",
                    }}
                  />
                </div>
              </div>
              <div className="sdvn-bar-row">
                <div className="sdvn-bar-label">
                  <span>CV Baseline ADE</span>
                  <strong className="mono">{mobEval.cv_baseline_ade_m} m</strong>
                </div>
                <div className="sdvn-bar-track">
                  <div className="sdvn-bar-fill" style={{ width: "100%", background: "var(--text-muted)" }} />
                </div>
              </div>
            </>
          ) : (
            <p style={{ fontSize: 12, color: "var(--text-muted)" }}>Train LSTM in QoS &amp; Twin AI to view held-out ADE/FDE comparison.</p>
          )}
          <div className="sdvn-ai-kv-list">
            <div className="sdvn-ai-kv"><span>Tracked Cars</span><strong>{mobSummary.tracked_vehicles ?? 0}</strong></div>
            <div className="sdvn-ai-kv"><span>5s Avg Travel</span><strong>{mobSummary.avg_predicted_5s_travel_m ?? 0} m</strong></div>
            <div className="sdvn-ai-kv"><span>ADE Gain</span><strong style={{ color: "#22c55e" }}>{mobEval ? `${mobEval.ade_improvement_pct}%` : "—"}</strong></div>
            <div className="sdvn-ai-kv"><span>5s FDE</span><strong>{mobEval ? `${mobEval.lstm_fde_5s_m} m` : "—"}</strong></div>
          </div>
        </div>

        {/* Digital Twin Gate Card */}
        <div className="sdvn-ai-card" style={{ "--card-accent": "#3b82f6" }}>
          <div className="sdvn-ai-card__head">
            <div>
              <div className="sdvn-ai-card__eyebrow">STAGE 4 · SIMULATION GATE</div>
              <div className="sdvn-ai-card__title">Digital Twin Verifier</div>
            </div>
            <span className="badge badge--blue">k ≤ 4 paths</span>
          </div>
          <div className="sdvn-bar-row">
            <div className="sdvn-bar-label">
              <span>Step Pass Rate</span>
              <strong className="mono">
                {routeVerification?.verified_count ?? 0} / {(routeVerification?.verified_count ?? 0) + (routeVerification?.rejected_count ?? 0)}
              </strong>
            </div>
            <div className="sdvn-stacked-bar">
              <div
                style={{
                  width: `${
                    ((routeVerification?.verified_count ?? 0) /
                      Math.max(1, (routeVerification?.verified_count ?? 0) + (routeVerification?.rejected_count ?? 0))) *
                    100
                  }%`,
                  background: "#22c55e",
                }}
              />
              <div
                style={{
                  width: `${
                    ((routeVerification?.rejected_count ?? 0) /
                      Math.max(1, (routeVerification?.verified_count ?? 0) + (routeVerification?.rejected_count ?? 0))) *
                    100
                  }%`,
                  background: "#ef4444",
                }}
              />
            </div>
          </div>
          <div className="sdvn-ai-kv-list">
            <div className="sdvn-ai-kv"><span>Total Simulated</span><strong>{verCum.candidates_simulated ?? 0}</strong></div>
            <div className="sdvn-ai-kv"><span>Failures Caught</span><strong style={{ color: "#ef4444" }}>{verCum.baseline_failures_caught ?? 0}</strong></div>
            <div className="sdvn-ai-kv"><span>PDR Gain</span><strong style={{ color: "#22c55e" }}>{verComp.pdr_gain_pct ?? 0}%</strong></div>
            <div className="sdvn-ai-kv"><span>Twin Stability</span><strong>{((verComp.verified_sim_stability ?? 0) * 100).toFixed(1)}%</strong></div>
          </div>
        </div>

        {/* DQN + OpenFlow Card */}
        <div className="sdvn-ai-card" style={{ "--card-accent": "#a855f7" }}>
          <div className="sdvn-ai-card__head">
            <div>
              <div className="sdvn-ai-card__eyebrow">STAGE 5 · RL + OPENFLOW 1.3</div>
              <div className="sdvn-ai-card__title">DQN Route Selector</div>
            </div>
            <span className="badge badge--blue">{dqnData?.trained ? "Trained" : "Prior"}</span>
          </div>
          {dqnBench?.baseline_shortest_etx && dqnBench?.sdvn_dqn_twin ? (
            <>
              <div className="sdvn-bar-row">
                <div className="sdvn-bar-label">
                  <span>DQN+Twin Stability</span>
                  <strong className="mono">{(dqnBench.sdvn_dqn_twin.route_stability * 100).toFixed(1)}%</strong>
                </div>
                <div className="sdvn-bar-track">
                  <div className="sdvn-bar-fill" style={{ width: `${dqnBench.sdvn_dqn_twin.route_stability * 100}%`, background: "#a855f7" }} />
                </div>
              </div>
              <div className="sdvn-bar-row">
                <div className="sdvn-bar-label">
                  <span>Shortest-ETX Stability</span>
                  <strong className="mono">{(dqnBench.baseline_shortest_etx.route_stability * 100).toFixed(1)}%</strong>
                </div>
                <div className="sdvn-bar-track">
                  <div className="sdvn-bar-fill" style={{ width: `${dqnBench.baseline_shortest_etx.route_stability * 100}%`, background: "var(--text-muted)" }} />
                </div>
              </div>
            </>
          ) : (
            <p style={{ fontSize: 12, color: "var(--text-muted)" }}>Train DQN in QoS &amp; Twin AI to view stability benchmark.</p>
          )}
          <div className="sdvn-ai-kv-list">
            <div className="sdvn-ai-kv"><span>Mean Q-Value</span><strong style={{ color: "#a855f7" }}>{Number(dqnRouting.avg_q_value ?? 0).toFixed(3)}</strong></div>
            <div className="sdvn-ai-kv"><span>DQN Reroutes</span><strong>{dqnRouting.dqn_reroutes ?? 0}</strong></div>
            <div className="sdvn-ai-kv"><span>OF Rules</span><strong>{activeFlows}</strong></div>
            <div className="sdvn-ai-kv"><span>Ryu Bridge</span><strong>{ryuStatus.ryu_reachable ? "Online" : "Native"}</strong></div>
          </div>
        </div>
      </div>

      {/* ── Bottom Split: RSU Uplink Matrix & Unified Decision Feed ── */}
      <div className="panel-grid panel-grid--2">
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 className="panel__title">RSU → SDVN Uplink Matrix</h2>
              <p className="panel__sub">Click any RSU row (or node in the diagram) to filter the controller log</p>
            </div>
            {rsuFilter && (
              <button className="btn-ghost btn-sm" onClick={() => setRsuFilter(null)}>
                Clear {rsuFilter} ✕
              </button>
            )}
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
                    <th>Veh</th>
                    <th>Jammed</th>
                    <th>Speed</th>
                    <th>HMM</th>
                    <th>LSTM/Twin</th>
                    <th>Payload</th>
                    <th>Status</th>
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
                      severe > 0 ? "Jam Alert" : degraded > 0 ? "Risk" : u.vehicle_count > 0 ? "Active" : "Idle";
                    const isSelected = rsuFilter === u.rsu_id;

                    return (
                      <tr
                        key={u.rsu_id}
                        className={`sdvn-rsu-row${isSelected ? " sdvn-rsu-row--active" : ""}`}
                        onClick={() => handleToggleRsuFilter(u.rsu_id)}
                      >
                        <td className="mono" style={{ fontWeight: 700, color: "var(--accent-cyan)" }}>{u.rsu_id}</td>
                        <td>{u.vehicle_count}</td>
                        <td>{u.congested_roads?.length ?? 0}{severe > 0 ? ` (${severe})` : ""}</td>
                        <td className="mono">{u.vehicle_count > 0 ? `${u.mean_speed_mps}` : "—"}</td>
                        <td>{degraded}</td>
                        <td className="mono">{u.lstm_inflow_alerts ?? 0}L/{u.twin_rejected_routes ?? 0}T</td>
                        <td className="mono">{u.payload_bytes ?? 0}B</td>
                        <td><span className="congestion-badge" style={badgeStyle}>{statusText}</span></td>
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
              <h2 className="panel__title">Live Controller Decision &amp; OpenFlow Feed</h2>
              <p className="panel__sub">
                {rsuFilter ? `Filtered to ${rsuFilter} sector` : "All RSU triggers, detours, signals, speed caps & OpenFlow events"}
              </p>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {[
                { id: "ALL", label: "All" },
                { id: "TRAFFIC_REROUTE", label: "Detours" },
                { id: "SIGNAL_GREEN_WAVE", label: "Signals" },
                { id: "SPEED_HARMONIZATION", label: "Speed" },
                { id: "OPENFLOW", label: "OpenFlow" },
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

          {combinedFeed.length === 0 ? (
            <div className="empty-state" style={{ padding: "2rem" }}>
              <h3>{sdnEnabled ? "No matching events yet" : "SDVN Actuation is Off"}</h3>
              <p>
                {sdnEnabled
                  ? "Adjust the category/RSU filter or wait for the next RSU trigger."
                  : "Enable SDVN Active above to emit detours, green-waves, and speed harmonization commands alongside OpenFlow updates."}
              </p>
            </div>
          ) : (
            <div className="sdvn-log-list">
              {combinedFeed.map((item, idx) => {
                const meta = CATEGORY_META[item.category] ?? { label: "SDVN", color: "var(--accent-blue)" };
                return (
                  <div
                    key={`${item.timestamp}-${item.target}-${idx}`}
                    className="sdvn-log-item"
                    style={{ "--item-accent": meta.color }}
                  >
                    <div className="sdvn-log-item__top">
                      <div className="sdvn-log-tags">
                        <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: "var(--accent-cyan)" }}>
                          {item.source_rsu}
                        </span>
                        <span className="sdvn-cat-tag" style={{ color: meta.color }}>
                          {meta.label}
                        </span>
                        <span className="mono" style={{ fontSize: 11, color: "var(--text-primary)" }}>
                          {item.target}
                        </span>
                      </div>
                      <small className="mono" style={{ color: "var(--text-muted)", fontSize: 10 }}>
                        {item.trigger}
                      </small>
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: item.action.includes("restored") ? "var(--accent-green)" : "var(--text-secondary)",
                      }}
                    >
                      → {item.action}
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
