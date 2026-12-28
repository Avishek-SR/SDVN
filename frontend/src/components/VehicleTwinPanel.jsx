import { useEffect, useState } from "react";
import "./VehicleTwinPanel.css";

const HMM_COLOR = {
  EXCELLENT: "#22c55e",
  GOOD: "#3b82f6",
  DEGRADING: "#f59e0b",
  CRITICAL: "#ef4444",
};

const SIG_COLOR = {
  green: "#22c55e",
  yellow: "#f59e0b",
  red: "#ef4444",
};

const INTERACTION_CLS = {
  ONCOMING: "vt-pill-oncoming",
  CROSSING: "vt-pill-crossing",
  SAME_DIR: "vt-pill-same",
  V2I: "vt-pill-v2i",
};

function EgoMiniRadar({ twinCtx, theme }) {
  const isLight = theme === "light";
  const W = 264;
  const H = 264;
  const cx = W / 2;
  const cy = H / 2 + 12;
  const rangeM = 180;
  const scale = 104 / rangeM; // 180m radius -> 104px

  const ahead = twinCtx?.traffic_ahead?.vehicles ?? [];
  const behind = twinCtx?.vehicles_behind?.vehicles ?? [];
  const oncoming = twinCtx?.oncoming_vehicles?.vehicles ?? [];
  const crossing = twinCtx?.crossing_vehicles?.vehicles ?? [];
  const pred = twinCtx?.prediction?.horizon ?? [];
  const sig = twinCtx?.next_signal;

  const toPt = (latM, fwdM) => ({
    x: cx + Math.max(-114, Math.min(114, latM * scale)),
    y: cy - Math.max(-114, Math.min(118, fwdM * scale)),
  });

  const gridCol = isLight ? "#cbd5e1" : "#1e3a5f";
  const textCol = isLight ? "#475569" : "#64748b";

  return (
    <div className="vt-radar-card">
      <div className="vt-subcard__head" style={{ marginBottom: 0 }}>
        <span className="vt-subcard__title">Ego 360° Radar (UP = Forward)</span>
        <span className="mono" style={{ fontSize: 10, color: "var(--text-muted)" }}>
          ±180 m
        </span>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="vt-radar-svg" role="img" aria-label="Vehicle 360 degree radar">
        {/* Range rings */}
        {[60, 120, 180].map((r) => (
          <g key={r}>
            <circle cx={cx} cy={cy} r={r * scale} fill="none" stroke={gridCol} strokeWidth="0.9" strokeDasharray={r === 180 ? undefined : "3 4"} />
            <text x={cx + 3} y={cy - r * scale + 9} fontSize="8" fill={textCol} fontFamily="JetBrains Mono, monospace">
              {r}m
            </text>
          </g>
        ))}
        {/* Forward / lateral crosshairs */}
        <line x1={cx} y1={14} x2={cx} y2={H - 12} stroke={gridCol} strokeWidth="0.7" opacity="0.6" />
        <line x1={12} y1={cy} x2={W - 12} y2={cy} stroke={gridCol} strokeWidth="0.7" opacity="0.6" />

        {/* LSTM future trajectory ribbon in Ego-local coordinates */}
        {pred.length > 0 && (() => {
          const eRad = ((twinCtx?.vehicle?.angle ?? 0) * Math.PI) / 180;
          const fx = Math.sin(eRad);
          const fy = Math.cos(eRad);
          const pts = [{ x: cx, y: cy }];
          for (const h of pred) {
            const dx = Number(h.dx ?? 0);
            const dy = Number(h.dy ?? 0);
            const fwd = dx * fx + dy * fy;
            const lat = dx * fy - dy * fx;
            pts.push(toPt(lat, fwd));
          }
          return (
            <g>
              <polyline
                points={pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                fill="none"
                stroke="#06b6d4"
                strokeWidth="2.4"
                strokeDasharray="4 3"
              />
              <circle cx={pts[pts.length - 1].x} cy={pts[pts.length - 1].y} r="3.2" fill="#06b6d4" />
            </g>
          );
        })()}

        {/* Upcoming traffic light dot */}
        {sig && (() => {
          const sp = toPt(0, sig.distance_m);
          return (
            <g>
              <rect x={sp.x - 5} y={sp.y - 5} width="10" height="10" rx="2" fill={SIG_COLOR[sig.color] ?? "#64748b"} stroke="#ffffff" strokeWidth="1" />
            </g>
          );
        })()}

        {/* Ahead same-dir vehicles */}
        {ahead.map((v) => {
          const p = toPt(v.lateral_m, v.forward_m);
          return (
            <g key={`ah-${v.vehicle_id}`}>
              {v.has_v2v_link && (
                <line x1={cx} y1={cy} x2={p.x} y2={p.y} stroke="#38bdf8" strokeWidth="0.9" strokeOpacity="0.45" strokeDasharray="3 3" />
              )}
              <circle cx={p.x} cy={p.y} r="4" fill={v.speed_mps < 0.5 ? "#ef4444" : "#22c55e"} />
            </g>
          );
        })}

        {/* Behind vehicles */}
        {behind.map((v) => {
          const p = toPt(v.lateral_m, v.forward_m);
          return (
            <g key={`bh-${v.vehicle_id}`}>
              {v.has_v2v_link && (
                <line x1={cx} y1={cy} x2={p.x} y2={p.y} stroke="#60a5fa" strokeWidth="0.9" strokeOpacity="0.4" strokeDasharray="3 3" />
              )}
              <circle cx={p.x} cy={p.y} r="3.8" fill="#3b82f6" />
            </g>
          );
        })}

        {/* Crossing vehicles */}
        {crossing.map((v) => {
          const p = toPt(v.lateral_m, v.forward_m);
          return (
            <g key={`cr-${v.vehicle_id}`}>
              {v.has_v2v_link && (
                <line x1={cx} y1={cy} x2={p.x} y2={p.y} stroke="#eab308" strokeWidth="1.0" strokeOpacity="0.55" strokeDasharray="3 3" />
              )}
              <rect x={p.x - 3.5} y={p.y - 3.5} width="7" height="7" rx="1.5" fill="#eab308" />
            </g>
          );
        })}

        {/* Oncoming opposite-direction vehicles with glowing V2V interconnection beams */}
        {oncoming.map((v) => {
          const p = toPt(v.lateral_m, v.forward_m);
          return (
            <g key={`on-${v.vehicle_id}`}>
              {v.has_v2v_link && (
                <line x1={cx} y1={cy} x2={p.x} y2={p.y} stroke="#fb923c" strokeWidth="1.7" strokeOpacity="0.88" strokeDasharray="4 3" />
              )}
              <polygon
                points={`${p.x},${p.y + 5.2} ${p.x - 4.4},${p.y - 3.8} ${p.x + 4.4},${p.y - 3.8}`}
                fill="#fb923c"
                stroke={isLight ? "#0f172a" : "#ffffff"}
                strokeWidth="0.8"
              />
            </g>
          );
        })}

        {/* Ego car triangle pointing UP */}
        <polygon
          points={`${cx},${cy - 8} ${cx - 5.5},${cy + 6} ${cx + 5.5},${cy + 6}`}
          fill="#06b6d4"
          stroke={isLight ? "#0f172a" : "#ffffff"}
          strokeWidth="1.2"
        />
      </svg>

      <div className="vt-radar-legend">
        <span><i style={{ background: "#22c55e" }} /> Ahead</span>
        <span><i style={{ background: "#fb923c" }} /> Oncoming</span>
        <span><i style={{ background: "#3b82f6" }} /> Behind</span>
        <span><i style={{ background: "#eab308" }} /> Cross</span>
        <span><i style={{ background: "#06b6d4" }} /> LSTM Path</span>
      </div>
    </div>
  );
}

export default function VehicleTwinPanel({
  vehicle,
  onClose,
  apiUrl = "http://127.0.0.1:8000",
  theme = "dark",
  onTrackOnMap,
}) {
  const [twinCtx, setTwinCtx] = useState(null);
  const [fetchError, setFetchError] = useState(null);
  const vid = vehicle?.vehicle_id;

  useEffect(() => {
    if (!vid) return;
    let alive = true;
    const poll = async () => {
      try {
        const res = await fetch(`${apiUrl}/api/vehicles/${encodeURIComponent(vid)}/twin`);
        if (!res.ok) {
          let detail = "";
          try {
            const errBody = await res.json();
            detail = errBody?.detail ?? "";
          } catch {
            detail = "";
          }
          if (!alive) return;
          if (res.status === 404 && detail === "Not Found") {
            setFetchError(
              "Running backend is outdated (404 on /api/vehicles/{id}/twin). Stop uvicorn and restart it with --reload to load the new Digital Twin API and retrained models."
            );
          } else {
            setFetchError(detail || `Unable to load Digital Twin data (HTTP ${res.status}).`);
          }
          return;
        }
        const data = await res.json();
        if (alive) {
          setTwinCtx(data);
          setFetchError(null);
        }
      } catch (err) {
        if (alive) {
          setFetchError(`Backend unreachable: ${err?.message || "network error"}`);
        }
        console.debug("Vehicle twin fetch failed:", err);
      }
    };
    const kick = setTimeout(poll, 0);
    const t = setInterval(poll, 600);
    return () => {
      alive = false;
      clearTimeout(kick);
      clearInterval(t);
    };
  }, [vid, apiUrl]);

  if (!vehicle) return null;

  const ctx = twinCtx?.vehicle?.vehicle_id === vid ? twinCtx : null;
  const ahead = ctx?.traffic_ahead;
  const oncoming = ctx?.oncoming_vehicles;
  const behind = ctx?.vehicles_behind;
  const crossing = ctx?.crossing_vehicles;
  const pred = ctx?.prediction;
  const sig = ctx?.next_signal;
  const links = ctx?.v2x_links ?? [];
  const dqnSel = ctx?.routing?.dqn_selection;
  const ver = ctx?.routing?.verification;

  const congColor =
    ahead?.congestion_level === "gridlock" || ahead?.congestion_level === "heavy"
      ? "#ef4444"
      : ahead?.congestion_level === "moderate"
      ? "#f59e0b"
      : ahead?.congestion_level === "light"
      ? "#0284c7"
      : "#22c55e";

  return (
    <section className="vt-panel" aria-label={`Digital Twin Inspector for vehicle ${vid}`}>
      {/* Header */}
      <div className="vt-head">
        <div className="vt-title-group">
          <div className="vt-badge-icon">🚘</div>
          <div>
            <p className="twin-health__eyebrow">COMPLETE VEHICLE DIGITAL TWIN</p>
            <h2 className="panel__title" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span>Vehicle {vid}</span>
              <span className="badge badge--blue">{(vehicle.vehicle_type ?? "car").toUpperCase()}</span>
            </h2>
            <p className="panel__sub">
              Road <span className="mono">{vehicle.road_id}</span> · Lane <span className="mono">{vehicle.lane_id}</span> · Speed{" "}
              <strong className="mono">{(Number(vehicle.speed ?? 0) * 3.6).toFixed(1)} km/h</strong> ({Number(vehicle.speed ?? 0).toFixed(2)} m/s)
            </p>
          </div>
        </div>

        <div className="vt-head-chips">
          {ctx?.serving_rsu && (
            <span className="vt-chip" style={{ color: "var(--accent-cyan)", borderColor: "var(--accent-cyan)" }}>
              📡 {ctx.serving_rsu.rsu_id}
            </span>
          )}
          {sig && (
            <span
              className="vt-chip"
              style={{
                color: SIG_COLOR[sig.color] ?? "var(--text-primary)",
                borderColor: SIG_COLOR[sig.color] ?? "var(--border)",
              }}
            >
              🚦 {sig.color?.toUpperCase()} · {sig.distance_m}m
            </span>
          )}
          {pred?.maneuver && (
            <span className="vt-chip" style={{ color: "var(--accent-purple)", borderColor: "var(--accent-purple)" }}>
              LSTM: {pred.maneuver.replace("_", " ")}
            </span>
          )}
          {onTrackOnMap && (
            <button className="btn-primary btn-sm" onClick={() => onTrackOnMap(vehicle)}>
              3D View →
            </button>
          )}
          <button className="btn-ghost btn-sm" onClick={onClose}>
            ✕ Close
          </button>
        </div>
      </div>

      {fetchError && (
        <div
          style={{
            marginBottom: 12,
            padding: "10px 14px",
            borderRadius: 10,
            border: "1px solid rgba(245, 158, 11, 0.55)",
            background: "rgba(245, 158, 11, 0.12)",
            color: theme === "light" ? "#92400e" : "#fcd34d",
            fontSize: 12,
            lineHeight: 1.5,
          }}
        >
          <strong>⚠ {fetchError}</strong>
        </div>
      )}

      {/* 4-Way Live Situational Summary */}
      <div className="vt-radar-stats">
        <div className="vt-stat-box" style={{ "--vt-accent": congColor }}>
          <span>Traffic Ahead (Corridor)</span>
          <strong style={{ color: congColor }}>
            {ahead ? `${ahead.count} cars` : "…"}
          </strong>
          <small>
            {ahead
              ? `${ahead.congestion_level.toUpperCase()} · ${ahead.stopped_count} stopped · ${ahead.avg_speed_mps} m/s avg`
              : "Computing forward traffic…"}
          </small>
        </div>

        <div className="vt-stat-box" style={{ "--vt-accent": "#fb923c" }}>
          <span>Oncoming (Opposite Dir)</span>
          <strong style={{ color: oncoming?.count > 0 ? "#fb923c" : "var(--text-primary)" }}>
            {oncoming ? `${oncoming.count} cars` : "…"}
          </strong>
          <small>
            {oncoming?.nearest
              ? `${oncoming.nearest.vehicle_id} · ${oncoming.nearest.distance_m}m · ${oncoming.nearest.closing_speed_mps} m/s${
                  oncoming.nearest.eta_pass_s != null ? ` (ETA ${oncoming.nearest.eta_pass_s}s)` : ""
                }${oncoming.nearest.has_v2v_link ? " · V2V OK" : ""}`
              : "No oncoming vehicle within 300 m"}
          </small>
        </div>

        <div className="vt-stat-box" style={{ "--vt-accent": "#3b82f6" }}>
          <span>Vehicles Behind Me</span>
          <strong style={{ color: "#3b82f6" }}>
            {behind ? `${behind.count} cars` : "…"}
          </strong>
          <small>
            {behind?.nearest
              ? `Nearest: ${behind.nearest.vehicle_id} · gap ${behind.nearest.distance_m}m (${behind.nearest.speed_mps} m/s)`
              : "No trailing vehicle within 180 m"}
          </small>
        </div>

        <div className="vt-stat-box" style={{ "--vt-accent": "#a855f7" }}>
          <span>V2X Links / Cross-Traffic</span>
          <strong style={{ color: "#a855f7" }}>
            {links.length} links
          </strong>
          <small>
            {crossing ? `${crossing.count} crossing nearby` : "Loading…"} ·{" "}
            {dqnSel ? `DQN Q=${Number(dqnSel.q_value).toFixed(2)}` : "Route scanning"}
          </small>
        </div>
      </div>

      {/* Radar + Forecast & V2X Details */}
      <div className="vt-main-grid">
        <EgoMiniRadar twinCtx={ctx} theme={theme} />

        <div className="vt-detail-stack">
          {/* Next 5s LSTM prediction strip */}
          <div className="vt-subcard">
            <div className="vt-subcard__head">
              <span className="vt-subcard__title">LSTM Next-5s Position &amp; Speed Prediction</span>
              <span className="badge badge--blue">
                {pred?.available ? `${pred.predicted_travel_5s_m} m travel in 5s` : "Warming up (5 ticks)"}
              </span>
            </div>
            {pred?.horizon?.length > 0 ? (
              <div className="vt-horizon-row">
                {pred.horizon.slice(0, 5).map((h) => (
                  <div key={h.step_offset} className="vt-h-box">
                    <span>t+{h.step_offset}s</span>
                    <strong>{Number(h.speed_mps ?? 0).toFixed(1)} m/s</strong>
                    <small>({Number(h.x).toFixed(0)}, {Number(h.y).toFixed(0)})</small>
                  </div>
                ))}
              </div>
            ) : (
              <p style={{ fontSize: 12, color: "var(--text-muted)" }}>
                Waiting for 5 consecutive 1 Hz kinematics samples to forecast trajectory…
              </p>
            )}
          </div>

          {/* Assigned DQN / Twin Gate Route */}
          {(dqnSel || ver) && (
            <div className="vt-subcard">
              <div className="vt-subcard__head">
                <span className="vt-subcard__title">Assigned SDVN Route (Twin Gate → DQN)</span>
                <span
                  className="congestion-badge"
                  style={{
                    color: dqnSel?.twin_status === "VERIFIED" ? "#22c55e" : "#f59e0b",
                    borderColor: dqnSel?.twin_status === "VERIFIED" ? "#22c55e" : "#f59e0b",
                  }}
                >
                  {dqnSel?.selection_policy ?? "DQN+TwinGate"} · {dqnSel?.twin_status ?? ver?.chosen_status}
                </span>
              </div>
              <div className="mono" style={{ fontSize: 12, color: "var(--text-primary)", marginBottom: 4 }}>
                {(dqnSel?.selected_path ?? ver?.chosen_path ?? []).join(" → ")}
              </div>
              {ver?.baseline_rejection_reasons?.length > 0 && (
                <div style={{ fontSize: 11, color: "var(--accent-red)" }}>
                  ⚠ Baseline rejected: {ver.baseline_rejection_reasons.join(" · ")}
                </div>
              )}
              {dqnSel && (
                <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 11, color: "var(--text-secondary)", marginTop: 4 }}>
                  <span>PDR: <strong className="mono">{(dqnSel.sim_pdr * 100).toFixed(1)}%</strong></span>
                  <span>ETX: <strong className="mono">{dqnSel.sim_etx}</strong></span>
                  <span>Delay: <strong className="mono">{dqnSel.sim_delay_ms} ms</strong></span>
                  <span>Stability: <strong className="mono">{(dqnSel.sim_stability * 100).toFixed(1)}%</strong></span>
                </div>
              )}
            </div>
          )}

          {/* ALL V2V / V2I interconnections (Oncoming highlighted first!) */}
          <div className="vt-subcard">
            <div className="vt-subcard__head">
              <span className="vt-subcard__title">Active V2V &amp; V2I Interconnections ({links.length})</span>
              <span style={{ fontSize: 10, color: "#fb923c", fontWeight: 700 }}>
                Oncoming links shown first
              </span>
            </div>
            {links.length === 0 ? (
              <p style={{ fontSize: 12, color: "var(--text-muted)" }}>No active wireless V2V/V2I links yet.</p>
            ) : (
              <div className="table-wrap" style={{ maxHeight: 205, overflowY: "auto" }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Peer</th>
                      <th>Relation</th>
                      <th>Dist</th>
                      <th>Closing / ETA</th>
                      <th>PDR</th>
                      <th>Delay</th>
                      <th>HMM</th>
                    </tr>
                  </thead>
                  <tbody>
                    {links.slice(0, 16).map((lk) => {
                      const cls = INTERACTION_CLS[lk.interaction_type] ?? "vt-pill-same";
                      const hmmCol = HMM_COLOR[lk.hmm_state] ?? "#64748b";
                      return (
                        <tr key={lk.link_id}>
                          <td className="mono" style={{ fontWeight: 700 }}>{lk.peer_id}</td>
                          <td>
                            <span className={`congestion-badge ${cls}`}>
                              {lk.interaction_type}
                            </span>
                          </td>
                          <td className="mono">{Number(lk.distance_m ?? 0).toFixed(1)}m</td>
                          <td className="mono">
                            {lk.closing_rate_mps > 0.5
                              ? `${lk.closing_rate_mps} m/s · ${lk.time_to_pass_s}s`
                              : `${lk.closing_rate_mps ?? 0} m/s`}
                          </td>
                          <td className="mono">{((lk.pdr ?? 0) * 100).toFixed(0)}%</td>
                          <td className="mono">{lk.delay_ms}ms</td>
                          <td>
                            <span style={{ color: hmmCol, fontWeight: 700, fontSize: 11 }}>
                              {lk.hmm_state}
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
        </div>
      </div>
    </section>
  );
}
