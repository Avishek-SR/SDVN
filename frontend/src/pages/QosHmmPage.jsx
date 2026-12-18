import { useState } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import "./pages.css";
import { getChartTheme } from "../utils/chartTheme";

const HMM_STATE_COLORS = {
  EXCELLENT: "#22c55e",
  GOOD: "#3b82f6",
  DEGRADING: "#f59e0b",
  CRITICAL: "#ef4444",
};

function QosCard({ label, value, sub, accent }) {
  return (
    <div className={`stat-card stat-card--${accent ?? "blue"}`}>
      <div className="stat-card__body">
        <span className="stat-card__label">{label}</span>
        <strong className="stat-card__value">{value}</strong>
        <small className="stat-card__sub">{sub}</small>
      </div>
    </div>
  );
}

export default function QosHmmPage({
  qosData,
  qosLinks,
  qosRoutes,
  hmmData,
  mobilityData,
  routeVerification,
  dqnData,
  sdnFlows,
  onTrainHmm,
  trainingHmm,
  onTrainLstm,
  trainingLstm,
  onTrainDqn,
  trainingDqn,
  trainNotice,
  apiUrl,
  theme = "dark",
}) {
  const [activeTab, setActiveTab] = useState("links");
  const { isLight, gridStroke, tickFill, legendColor, tooltipProps } = getChartTheme(theme);

  const summary = qosData?.summary ?? {};
  const history = qosData?.history ?? [];
  const hmmSummary = hmmData?.summary ?? {};
  const hmmModel = hmmData?.model ?? {};
  const stateCounts = hmmSummary.state_counts ?? {};
  const stateNames = hmmModel.state_names ?? ["EXCELLENT", "GOOD", "DEGRADING", "CRITICAL"];
  const transMatrix = hmmModel.transition_matrix ?? [];
  const evalStats = hmmModel.training_info?.eval_stats ?? null;

  const mobSummary = mobilityData?.summary ?? {};
  const mobModel = mobilityData?.model ?? {};
  const mobEval = mobModel.training_info?.eval_stats ?? null;
  const mobVehicles = mobSummary.vehicles ?? [];

  const verDecisions = routeVerification?.decisions ?? [];
  const verComp = routeVerification?.comparison ?? {};
  const verCum = routeVerification?.cumulative ?? {};

  const dqnRouting = dqnData?.routing ?? {};
  const dqnBench = dqnData?.training_info?.eval_comparison ?? null;
  const openflowEntries = sdnFlows?.flows ?? [];
  const openflowStats = sdnFlows?.stats ?? {};
  const openflowEvents = sdnFlows?.recent_events ?? [];
  const ryuStatus = sdnFlows?.ryu ?? {};

  const chartData = history.map((h) => ({
    ...h,
    pdr_pct: Number(((h.pdr ?? 0) * 100).toFixed(1)),
    stability_pct: Number(((h.route_stability ?? 0) * 100).toFixed(1)),
  }));

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <p className="page__eyebrow">STEPS 1–5 · SDVN QOS · HMM · LSTM · TWIN GATE · DQN + OPENFLOW</p>
          <h1 className="page__title">SDVN Intelligence & OpenFlow Control Plane</h1>
          <p className="page__desc">
            Per-step V2V/V2I QoS, HMM link-quality forecasting, LSTM mobility prediction, Twin candidate verification, and DQN OpenFlow routing
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            className="btn btn--primary btn-sm"
            onClick={onTrainHmm}
            disabled={trainingHmm}
          >
            {trainingHmm ? "Training HMM…" : "Train / Retrain HMM"}
          </button>
          <button
            className="btn btn--primary btn-sm"
            onClick={onTrainLstm}
            disabled={trainingLstm}
            style={{ background: "#0ea5e9", borderColor: "#0ea5e9" }}
          >
            {trainingLstm ? "Training LSTM…" : "Train / Retrain LSTM"}
          </button>
          <button
            className="btn btn--primary btn-sm"
            onClick={onTrainDqn}
            disabled={trainingDqn}
            style={{ background: "#8b5cf6", borderColor: "#8b5cf6" }}
          >
            {trainingDqn ? "Training DQN…" : "Train / Retrain DQN"}
          </button>
          <a
            href={`${apiUrl}/api/data/qos/export`}
            download="sdvn_link_qos_data.csv"
            className="btn-ghost btn-sm"
            style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}
          >
            Export Link QoS CSV
          </a>
        </div>
      </div>

      {trainNotice && (
        <div
          className={trainNotice.error ? "alert alert--error" : "alert"}
          style={
            trainNotice.error
              ? undefined
              : {
                background: "rgba(34, 197, 94, 0.12)",
                border: "1px solid rgba(34, 197, 94, 0.35)",
                color: isLight ? "#15803d" : "#86efac",
              }
          }
        >
          {trainNotice.message}
        </div>
      )}

      {/* ── All 7 Research QoS KPIs ── */}
      <div className="kpi-grid">
        <QosCard
          accent="blue"
          label="ETX (Expected Tx)"
          value={(summary.etx ?? 0).toFixed(2)}
          sub={`Avg hops: ${(summary.avg_hops ?? 0).toFixed(2)} · Links: ${summary.total_links ?? 0} (${summary.v2v_links ?? 0} V2V / ${summary.v2i_links ?? 0} V2I)`}
        />
        <QosCard
          accent="amber"
          label="Delay / Jitter"
          value={`${(summary.delay_ms ?? 0).toFixed(1)} ms`}
          sub={`Jitter: ${(summary.jitter_ms ?? 0).toFixed(2)} ms · SNR: ${(summary.avg_link_snr_db ?? 0).toFixed(1)} dB`}
        />
        <QosCard
          accent={(summary.pdr ?? 0) >= 0.8 ? "green" : (summary.pdr ?? 0) >= 0.6 ? "amber" : "red"}
          label="PDR / Packet Loss"
          value={`${((summary.pdr ?? 0) * 100).toFixed(1)}%`}
          sub={`Loss: ${(summary.packet_loss_pct ?? 0).toFixed(1)}% · RSU Reach: ${summary.rsu_reachability_pct ?? 0}%`}
        />
        <QosCard
          accent="green"
          label="Throughput / Stability"
          value={`${(summary.throughput_mbps ?? 0).toFixed(2)} Mbps`}
          sub={`Route stability: ${((summary.route_stability ?? 0) * 100).toFixed(1)}% · Avg LET: ${(summary.avg_link_let_s ?? 0).toFixed(1)}s`}
        />
      </div>

      {/* ── QoS Time-Series Charts ── */}
      <div className="panel-grid panel-grid--2">
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 className="panel__title">PDR & Route Stability (%)</h2>
              <p className="panel__sub">Packet Delivery Ratio and end-to-end stability across simulation steps</p>
            </div>
          </div>
          <div style={{ height: 220 }}>
            {chartData.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                  <XAxis dataKey="simulation_time" tickFormatter={(v) => `${v}s`} tick={{ fill: tickFill, fontSize: 10 }} />
                  <YAxis domain={[0, 100]} tickFormatter={(v) => `${v}%`} tick={{ fill: tickFill, fontSize: 10 }} />
                  <Tooltip {...tooltipProps} />
                  <Legend wrapperStyle={{ fontSize: 11, color: legendColor }} />
                  <Line type="monotone" dataKey="pdr_pct" name="PDR (%)" stroke="#22c55e" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="stability_pct" name="Route Stability (%)" stroke="#3b82f6" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty-chart">Start the simulation to stream live QoS telemetry.</div>
            )}
          </div>
        </div>

        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 className="panel__title">Delay, Jitter & ETX</h2>
              <p className="panel__sub">Latency dynamics and expected retransmissions</p>
            </div>
          </div>
          <div style={{ height: 220 }}>
            {chartData.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                  <XAxis dataKey="simulation_time" tickFormatter={(v) => `${v}s`} tick={{ fill: tickFill, fontSize: 10 }} />
                  <YAxis yAxisId="left" tickFormatter={(v) => `${v}ms`} tick={{ fill: tickFill, fontSize: 10 }} />
                  <YAxis yAxisId="right" orientation="right" tick={{ fill: tickFill, fontSize: 10 }} />
                  <Tooltip {...tooltipProps} />
                  <Legend wrapperStyle={{ fontSize: 11, color: legendColor }} />
                  <Line yAxisId="left" type="monotone" dataKey="delay_ms" name="Delay (ms)" stroke="#f59e0b" strokeWidth={2} dot={false} />
                  <Line yAxisId="left" type="monotone" dataKey="jitter_ms" name="Jitter (ms)" stroke="#a855f7" strokeWidth={2} dot={false} />
                  <Line yAxisId="right" type="monotone" dataKey="etx" name="ETX" stroke="#ef4444" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty-chart">Start the simulation to stream delay & ETX telemetry.</div>
            )}
          </div>
        </div>
      </div>

      {/* ── HMM Predictor Overview + Transition Matrix ── */}
      <div className="panel-grid panel-grid--2">
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 className="panel__title">HMM Link-State Distribution</h2>
              <p className="panel__sub">
                {hmmModel.trained ? "Trained Baum-Welch Gaussian HMM active" : "Using calibrated prior HMM (train on CSV for dataset tuning)"}
              </p>
            </div>
            <span className="badge badge--blue">{hmmSummary.tracked_links ?? 0} tracked</span>
          </div>

          <div className="congestion-summary" style={{ marginBottom: 14 }}>
            {stateNames.map((state) => {
              const color = HMM_STATE_COLORS[state] ?? "#8fa8c8";
              return (
                <div
                  key={state}
                  className="congestion-chip"
                  style={{ borderColor: color + "40", background: color + "14" }}
                >
                  <span style={{ color }}>{state}</span>
                  <strong style={{ color }}>{stateCounts[state] ?? 0}</strong>
                </div>
              );
            })}
          </div>

          <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 12, color: "var(--text-muted)" }}>
            <span>
              At-risk in t+3s:{" "}
              <strong style={{ color: "#f59e0b" }}>{hmmSummary.predicted_at_risk_3s ?? 0}</strong>
            </span>
            <span>
              Likely break in t+5s:{" "}
              <strong style={{ color: "#ef4444" }}>{hmmSummary.predicted_break_5s ?? 0}</strong>
            </span>
          </div>

          {evalStats && evalStats.evaluated_sequences > 0 && (
            <div className="summary-stats" style={{ marginTop: 14 }}>
              <div className="summary-stat">
                <span>t+1 State Acc</span>
                <strong>{evalStats.t1_state_accuracy_pct}%</strong>
              </div>
              <div className="summary-stat">
                <span>t+3 State Acc</span>
                <strong>{evalStats.t3_state_accuracy_pct}%</strong>
              </div>
              <div className="summary-stat">
                <span>t+1 PDR MAE</span>
                <strong>{evalStats.t1_pdr_mae}</strong>
              </div>
              <div className="summary-stat">
                <span>Risk F1</span>
                <strong>{evalStats.risk_warning_f1}</strong>
              </div>
            </div>
          )}
        </div>

        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 className="panel__title">HMM Transition Matrix P(zₜ₊₁ | zₜ)</h2>
              <p className="panel__sub">State transition probabilities & per-state mean PDR / ETX</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>From \ To</th>
                  {stateNames.map((s) => (
                    <th key={s}>{s.slice(0, 4)}</th>
                  ))}
                  <th>μ PDR</th>
                  <th>μ ETX</th>
                </tr>
              </thead>
              <tbody>
                {stateNames.map((rowName, i) => (
                  <tr key={rowName}>
                    <td>
                      <span
                        className="congestion-badge"
                        style={{
                          color: HMM_STATE_COLORS[rowName],
                          background: HMM_STATE_COLORS[rowName] + "18",
                          borderColor: HMM_STATE_COLORS[rowName] + "45",
                        }}
                      >
                        {rowName}
                      </span>
                    </td>
                    {(transMatrix[i] ?? []).map((p, j) => (
                      <td key={j} className="mono" style={{ opacity: 0.45 + Math.min(0.55, p) }}>
                        {(p * 100).toFixed(1)}%
                      </td>
                    ))}
                    <td className="mono">{((hmmModel.state_pdr_means?.[i] ?? 0) * 100).toFixed(1)}%</td>
                    <td className="mono">{(hmmModel.state_etx_means?.[i] ?? 0).toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* ── Step 3: LSTM Vehicle Mobility Prediction Summary ── */}
      <div className="panel">
        <div className="panel__head panel__head--row">
          <div>
            <h2 className="panel__title">Step 3 · LSTM Vehicle Mobility Prediction (t+1..t+5s)</h2>
            <p className="panel__sub">
              {mobModel.trained
                ? `Trained Residual LSTM (W=${mobModel.window_size ?? 5}, H=${mobModel.horizon ?? 5}, hidden=${mobModel.hidden_dim ?? 32}) active`
                : "Kinematic prior active — click Train / Retrain LSTM to learn urban turning & acceleration"}
            </p>
          </div>
          <span className="badge badge--blue">
            {mobSummary.tracked_vehicles ?? 0} tracked · avg 5s travel {(mobSummary.avg_predicted_5s_travel_m ?? 0).toFixed(1)} m
          </span>
        </div>

        {mobEval && mobEval.test_windows > 0 && (
          <div className="summary-stats">
            <div className="summary-stat">
              <span>LSTM ADE (1–5s)</span>
              <strong style={{ color: "#22c55e" }}>{mobEval.lstm_ade_m} m</strong>
            </div>
            <div className="summary-stat">
              <span>CV Baseline ADE</span>
              <strong>{mobEval.cv_baseline_ade_m} m</strong>
            </div>
            <div className="summary-stat">
              <span>ADE Gain vs CV</span>
              <strong style={{ color: "#38bdf8" }}>+{mobEval.ade_improvement_pct}%</strong>
            </div>
            <div className="summary-stat">
              <span>LSTM 5s FDE</span>
              <strong>{mobEval.lstm_fde_5s_m} m</strong>
            </div>
          </div>
        )}
      </div>

      {/* ── Step 4: Digital-Twin Candidate-Route Simulation & Verification Gate ── */}
      <div className="panel">
        <div className="panel__head panel__head--row">
          <div>
            <h2 className="panel__title">Step 4 · Digital-Twin Candidate-Route Simulation & Verification</h2>
            <p className="panel__sub">
              Simulates up to 4 candidate paths across t+1..t+3s (LSTM positions + HMM states) before committing routing decisions
            </p>
          </div>
          <span className="badge badge--blue">
            {verCum.candidates_simulated ?? 0} total simulated · {verCum.baseline_failures_caught ?? 0} failures caught · {verCum.reroutes_triggered ?? 0} reroutes
          </span>
        </div>

        <div className="summary-stats">
          <div className="summary-stat">
            <span>Step Verified / Rejected</span>
            <strong>
              <span style={{ color: "#22c55e" }}>{routeVerification?.verified_count ?? 0}</span>
              {" / "}
              <span style={{ color: "#ef4444" }}>{routeVerification?.rejected_count ?? 0}</span>
            </strong>
          </div>
          <div className="summary-stat">
            <span>Baseline → Twin PDR</span>
            <strong>
              {((verComp.baseline_sim_pdr ?? 0) * 100).toFixed(1)}% →{" "}
              <span style={{ color: "#22c55e" }}>
                {((verComp.verified_sim_pdr ?? 0) * 100).toFixed(1)}%
              </span>
            </strong>
          </div>
          <div className="summary-stat">
            <span>Baseline → Twin ETX</span>
            <strong>
              {(verComp.baseline_sim_etx ?? 0).toFixed(2)} →{" "}
              <span style={{ color: "#38bdf8" }}>{(verComp.verified_sim_etx ?? 0).toFixed(2)}</span>
            </strong>
          </div>
          <div className="summary-stat">
            <span>Twin Route Stability</span>
            <strong style={{ color: "#22c55e" }}>
              {((verComp.verified_sim_stability ?? 0) * 100).toFixed(1)}%
            </strong>
          </div>
        </div>
      </div>

      {/* ── Step 5: DQN Route Selection + OpenFlow 1.3 SDN Flow Plane ── */}
      <div className="panel">
        <div className="panel__head panel__head--row">
          <div>
            <h2 className="panel__title">Step 5 · DQN Route Selection & OpenFlow 1.3 SDN Flow Plane</h2>
            <p className="panel__sub">
              {dqnData?.trained
                ? `Trained DQN (replay=${dqnData?.training_info?.replay_size ?? 0}) · Mode: ${ryuStatus.mode ?? "native_openflow_table"}`
                : "Prior Q-policy active · Mode: native_openflow_table"}
            </p>
          </div>
          <span className="badge badge--blue">
            {sdnFlows?.active_flows ?? 0} active OpenFlow rules · +{openflowStats.flows_added ?? 0} ADD · ~{openflowStats.flows_modified ?? 0} MOD · -{openflowStats.flows_deleted ?? 0} DEL
          </span>
        </div>

        <div className="summary-stats" style={{ marginBottom: dqnBench ? 14 : 0 }}>
          <div className="summary-stat">
            <span>SDN Flow Routing</span>
            <strong style={{ color: sdnFlows?.enabled ? "#22c55e" : "#f59e0b" }}>
              {sdnFlows?.enabled ? "DQN + TwinGate" : "Baseline-ETX"}
            </strong>
          </div>
          <div className="summary-stat">
            <span>Mean Q-Value</span>
            <strong style={{ color: "#a855f7" }}>{(dqnRouting.avg_q_value ?? 0).toFixed(3)}</strong>
          </div>
          <div className="summary-stat">
            <span>DQN Reroutes</span>
            <strong>{dqnRouting.dqn_reroutes ?? 0}</strong>
          </div>
          <div className="summary-stat">
            <span>Ryu OF Bridge</span>
            <strong style={{ color: ryuStatus.ryu_reachable ? "#22c55e" : "#8fa8c8" }}>
              {ryuStatus.ryu_reachable ? "Connected" : "Native OF 1.3"}
            </strong>
          </div>
        </div>

        {dqnBench?.baseline_shortest_etx && dqnBench?.sdvn_dqn_twin && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Held-Out Benchmark ({dqnBench.test_steps} steps)</th>
                  <th>Survival %</th>
                  <th>PDR</th>
                  <th>Loss %</th>
                  <th>ETX</th>
                  <th>Delay (ms)</th>
                  <th>Throughput</th>
                  <th>Route Stability</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>Baseline Shortest-ETX</strong></td>
                  <td className="mono">{dqnBench.baseline_shortest_etx.route_survival_pct}%</td>
                  <td className="mono">{(dqnBench.baseline_shortest_etx.pdr * 100).toFixed(2)}%</td>
                  <td className="mono">{dqnBench.baseline_shortest_etx.packet_loss_pct}%</td>
                  <td className="mono">{dqnBench.baseline_shortest_etx.etx}</td>
                  <td className="mono">{dqnBench.baseline_shortest_etx.delay_ms}</td>
                  <td className="mono">{dqnBench.baseline_shortest_etx.throughput_mbps} Mbps</td>
                  <td className="mono">{(dqnBench.baseline_shortest_etx.route_stability * 100).toFixed(2)}%</td>
                </tr>
                <tr>
                  <td><strong style={{ color: "#38bdf8" }}>SDVN (HMM+LSTM+Twin+DQN)</strong></td>
                  <td className="mono" style={{ color: "#22c55e" }}>{dqnBench.sdvn_dqn_twin.route_survival_pct}%</td>
                  <td className="mono">{(dqnBench.sdvn_dqn_twin.pdr * 100).toFixed(2)}%</td>
                  <td className="mono">{dqnBench.sdvn_dqn_twin.packet_loss_pct}%</td>
                  <td className="mono">{dqnBench.sdvn_dqn_twin.etx}</td>
                  <td className="mono">{dqnBench.sdvn_dqn_twin.delay_ms}</td>
                  <td className="mono">{dqnBench.sdvn_dqn_twin.throughput_mbps} Mbps</td>
                  <td className="mono" style={{ color: "#22c55e" }}>{(dqnBench.sdvn_dqn_twin.route_stability * 100).toFixed(2)}%</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── Live Links (with HMM Forecasts), Active Routes, LSTM Mobility, Twin Verification & OpenFlow ── */}
      <div className="panel">
        <div className="panel__head panel__head--row">
          <div>
            <h2 className="panel__title">
              {activeTab === "links"
                ? "Live V2V / V2I Links & HMM Predictions"
                : activeTab === "routes"
                  ? "Active Vehicle-to-RSU Routes"
                  : activeTab === "mobility"
                    ? "LSTM Predicted Vehicle Positions (t+1s, t+3s, t+5s)"
                    : activeTab === "verification"
                      ? "Digital-Twin Candidate Route Verification Gate"
                      : "OpenFlow 1.3 SDN Flow Table & Events"}
            </h2>
            <p className="panel__sub">
              {activeTab === "links"
                ? `${qosLinks.length} active wireless links sorted by ETX`
                : activeTab === "routes"
                  ? `${qosRoutes.length} end-to-end routes computed over the dynamic V2V/V2I graph`
                  : activeTab === "mobility"
                    ? `${mobVehicles.length} vehicles with 5-second trajectory forecasts`
                    : activeTab === "verification"
                      ? `${verDecisions.length} vehicles verified against 3s survival, PDR ≥ 55%, Delay ≤ 120ms, Break Risk ≤ 45%`
                      : `${openflowEntries.length} installed OpenFlow 1.3 entries (${ryuStatus.mode ?? "native_openflow_table"})`}
            </p>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button
              className={activeTab === "links" ? "btn btn--primary btn-sm" : "btn-ghost btn-sm"}
              onClick={() => setActiveTab("links")}
            >
              Links & HMM ({qosLinks.length})
            </button>
            <button
              className={activeTab === "routes" ? "btn btn--primary btn-sm" : "btn-ghost btn-sm"}
              onClick={() => setActiveTab("routes")}
            >
              Routes ({qosRoutes.length})
            </button>
            <button
              className={activeTab === "mobility" ? "btn btn--primary btn-sm" : "btn-ghost btn-sm"}
              onClick={() => setActiveTab("mobility")}
            >
              LSTM Mobility ({mobVehicles.length})
            </button>
            <button
              className={activeTab === "verification" ? "btn btn--primary btn-sm" : "btn-ghost btn-sm"}
              onClick={() => setActiveTab("verification")}
            >
              Twin Verification ({verDecisions.length})
            </button>
            <button
              className={activeTab === "openflow" ? "btn btn--primary btn-sm" : "btn-ghost btn-sm"}
              onClick={() => setActiveTab("openflow")}
            >
              OpenFlow Rules ({openflowEntries.length})
            </button>
          </div>
        </div>

        {activeTab === "links" && (
          qosLinks.length === 0 ? (
            <div className="empty-state">
              <h3>No active V2V/V2I links</h3>
              <p>Start the simulation to observe live links and HMM forecasts.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Link</th>
                    <th>Type</th>
                    <th>Dist (m)</th>
                    <th>LET (s)</th>
                    <th>SNR (dB)</th>
                    <th>PDR</th>
                    <th>ETX</th>
                    <th>Delay (ms)</th>
                    <th>Jitter (ms)</th>
                    <th>HMM State</th>
                    <th>t+3s Forecast</th>
                    <th>3s Risk</th>
                  </tr>
                </thead>
                <tbody>
                  {qosLinks.slice(0, 40).map((link) => {
                    const cur = link.hmm?.current_state ?? "GOOD";
                    const h3 = link.hmm?.horizons?.["3"];
                    const pred3 = h3?.predicted_state ?? cur;
                    const risk3 = h3?.risk_prob ?? 0;
                    const curColor = HMM_STATE_COLORS[cur] ?? "#8fa8c8";
                    const predColor = HMM_STATE_COLORS[pred3] ?? "#8fa8c8";
                    return (
                      <tr key={link.link_id}>
                        <td className="mono">{link.link_id}</td>
                        <td>{link.link_type}</td>
                        <td className="mono">{link.distance_m}</td>
                        <td className="mono">{link.let_s}</td>
                        <td className="mono">{link.snr_db}</td>
                        <td className="mono">{(link.pdr * 100).toFixed(1)}%</td>
                        <td className="mono">{link.etx}</td>
                        <td className="mono">{link.delay_ms}</td>
                        <td className="mono">{link.jitter_ms}</td>
                        <td>
                          <span
                            className="congestion-badge"
                            style={{ color: curColor, background: curColor + "18", borderColor: curColor + "40" }}
                          >
                            {cur}
                          </span>
                        </td>
                        <td>
                          <span
                            className="congestion-badge"
                            style={{ color: predColor, background: predColor + "18", borderColor: predColor + "40" }}
                          >
                            {pred3}
                          </span>
                        </td>
                        <td className="mono" style={{ color: risk3 >= 0.5 ? "#ef4444" : "#8fa8c8" }}>
                          {(risk3 * 100).toFixed(0)}%
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        )}

        {activeTab === "routes" && (
          qosRoutes.length === 0 ? (
            <div className="empty-state">
              <h3>No active multi-hop routes</h3>
              <p>Start the simulation to compute vehicle-to-RSU paths.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Vehicle</th>
                    <th>Target RSU</th>
                    <th>Hops</th>
                    <th>Path</th>
                    <th>ETX</th>
                    <th>Delay (ms)</th>
                    <th>Jitter (ms)</th>
                    <th>Loss %</th>
                    <th>Throughput</th>
                    <th>PDR</th>
                    <th>Stability</th>
                  </tr>
                </thead>
                <tbody>
                  {qosRoutes.slice(0, 40).map((r) => (
                    <tr key={r.vehicle_id}>
                      <td className="mono">{r.vehicle_id}</td>
                      <td className="mono">{r.target_rsu}</td>
                      <td>{r.hops}</td>
                      <td className="mono" style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis" }}>
                        {r.path.join(" → ")}
                      </td>
                      <td className="mono">{r.etx}</td>
                      <td className="mono">{r.delay_ms}</td>
                      <td className="mono">{r.jitter_ms}</td>
                      <td className="mono">{r.packet_loss_pct}%</td>
                      <td className="mono">{r.throughput_mbps} Mbps</td>
                      <td className="mono">{(r.pdr * 100).toFixed(1)}%</td>
                      <td className="mono">{(r.route_stability * 100).toFixed(1)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}

        {activeTab === "mobility" && (
          mobVehicles.length === 0 ? (
            <div className="empty-state">
              <h3>No vehicle mobility forecasts yet</h3>
              <p>Start the simulation to stream LSTM trajectory predictions.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Vehicle</th>
                    <th>Speed (m/s)</th>
                    <th>Current (x, y)</th>
                    <th>Pred t+1s (x, y)</th>
                    <th>Pred t+3s (x, y)</th>
                    <th>Pred t+5s (x, y)</th>
                    <th>5s Travel (m)</th>
                  </tr>
                </thead>
                <tbody>
                  {mobVehicles.slice(0, 40).map((m) => (
                    <tr key={m.vehicle_id}>
                      <td className="mono">{m.vehicle_id}</td>
                      <td className="mono">{Number(m.speed ?? 0).toFixed(2)}</td>
                      <td className="mono">({m.current_x}, {m.current_y})</td>
                      <td className="mono">({m.pred_1s?.x?.toFixed(1)}, {m.pred_1s?.y?.toFixed(1)})</td>
                      <td className="mono">({m.pred_3s?.x?.toFixed(1)}, {m.pred_3s?.y?.toFixed(1)})</td>
                      <td className="mono">({m.pred_5s?.x?.toFixed(1)}, {m.pred_5s?.y?.toFixed(1)})</td>
                      <td className="mono" style={{ color: "#38bdf8" }}>{m.predicted_travel_5s_m} m</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}

        {activeTab === "verification" && (
          verDecisions.length === 0 ? (
            <div className="empty-state">
              <h3>No candidate routes verified yet</h3>
              <p>Start the simulation to run Digital-Twin pre-deployment route verification.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Vehicle</th>
                    <th>Baseline Path</th>
                    <th>Base Gate</th>
                    <th>Twin-Verified Path</th>
                    <th>Twin Gate</th>
                    <th>Sim PDR</th>
                    <th>Sim ETX</th>
                    <th>Sim Delay</th>
                    <th>Stability</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {verDecisions.slice(0, 40).map((d) => {
                    const baseColor = d.baseline_status === "VERIFIED" ? "#22c55e" : "#ef4444";
                    const chosenColor = d.chosen_status === "VERIFIED" ? "#22c55e" : "#f59e0b";
                    return (
                      <tr key={d.vehicle_id}>
                        <td className="mono">{d.vehicle_id}</td>
                        <td className="mono">{d.baseline_path.join(" → ")}</td>
                        <td>
                          <span
                            className="congestion-badge"
                            style={{ color: baseColor, background: baseColor + "18", borderColor: baseColor + "40" }}
                          >
                            {d.baseline_status}
                          </span>
                        </td>
                        <td className="mono" style={{ color: d.rerouted ? "#38bdf8" : "inherit" }}>
                          {d.chosen_path.join(" → ")}
                        </td>
                        <td>
                          <span
                            className="congestion-badge"
                            style={{ color: chosenColor, background: chosenColor + "18", borderColor: chosenColor + "40" }}
                          >
                            {d.chosen_status}
                          </span>
                        </td>
                        <td className="mono">{(d.chosen_sim_pdr * 100).toFixed(1)}%</td>
                        <td className="mono">{d.chosen_sim_etx}</td>
                        <td className="mono">{d.chosen_sim_delay_ms} ms</td>
                        <td className="mono">{(d.chosen_sim_stability * 100).toFixed(1)}%</td>
                        <td style={{ fontSize: 11, color: d.rerouted ? "#38bdf8" : "var(--text-muted)" }}>
                          {d.rerouted
                            ? `Rerouted (${d.baseline_rejection_reasons?.[0] || "higher Twin score"})`
                            : d.baseline_rejection_reasons?.[0] || `${d.candidate_count} candidates checked`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        )}

        {activeTab === "openflow" && (
          openflowEntries.length === 0 ? (
            <div className="empty-state">
              <h3>No OpenFlow entries installed</h3>
              <p>Start the simulation to reconcile DQN-selected routes into OpenFlow 1.3 flow rules.</p>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Flow ID</th>
                      <th>DPID</th>
                      <th>Match (Src → Dst IP)</th>
                      <th>Action (Next Hop / Port)</th>
                      <th>Priority</th>
                      <th>Controller Policy</th>
                      <th>Q-Value</th>
                      <th>Packets</th>
                      <th>State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {openflowEntries.slice(0, 40).map((f) => {
                      const act = f.actions?.[0] ?? {};
                      const stColor = f.status === "REROUTED" ? "#38bdf8" : "#22c55e";
                      return (
                        <tr key={f.flow_id}>
                          <td className="mono">{f.flow_id}</td>
                          <td className="mono">0x{Number(f.dpid ?? 0).toString(16)}</td>
                          <td className="mono">{f.match?.ipv4_src} → {f.match?.ipv4_dst}</td>
                          <td className="mono">{act.next_hop} (port {act.out_port})</td>
                          <td className="mono">{f.priority}</td>
                          <td>{f.selected_by}</td>
                          <td className="mono">{f.q_value ?? "—"}</td>
                          <td className="mono">{f.packet_count}</td>
                          <td>
                            <span
                              className="congestion-badge"
                              style={{ color: stColor, background: stColor + "18", borderColor: stColor + "40" }}
                            >
                              {f.status}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {openflowEvents.length > 0 && (
                <div>
                  <p style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6 }}>
                    RECENT OPENFLOW CONTROLLER EVENTS
                  </p>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {openflowEvents.slice(0, 8).map((ev, idx) => (
                      <div
                        key={idx}
                        style={{
                          fontSize: 11,
                          fontFamily: "monospace",
                          background: "var(--bg-elevated)",
                          borderRadius: 6,
                          padding: "5px 10px",
                          display: "flex",
                          gap: 10,
                          color: "var(--text-muted)",
                        }}
                      >
                        <span style={{
                          color: ev.event === "FLOW_ADD" ? "#22c55e" : ev.event === "FLOW_MOD" ? "#38bdf8" : "#ef4444",
                          minWidth: 72,
                        }}>
                          {ev.event}
                        </span>
                        <span style={{ color: "var(--text-primary)" }}>{ev.flow_id}</span>
                        <span>{ev.path?.join(" → ")}</span>
                        <span style={{ marginLeft: "auto" }}>t={ev.simulation_time}s · {ev.reason}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )
        )}
      </div>
    </div>
  );
}
