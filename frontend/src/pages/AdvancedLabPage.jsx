import { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import "./pages.css";
import "./AdvancedLabPage.css";

const STAGE_COLORS = {
  security_ms: "#ef4444",
  qos_ms: "#3b82f6",
  hmm_ms: "#f59e0b",
  lstm_ms: "#06b6d4",
  twin_verify_ms: "#a855f7",
  dqn_ms: "#22c55e",
  openflow_ms: "#ec4899",
};

export default function AdvancedLabPage({
  apiUrl = "http://127.0.0.1:8000",
  sdnFlows,
  theme = "dark",
}) {
  const isLight = theme === "light";
  const gridCol = isLight ? "#e2e8f0" : "#1e3050";
  const tickCol = isLight ? "#475569" : "#8fa8c8";

  const [tab, setTab] = useState("scalability"); // 'scalability' | 'ryu' | 'security' | 'shadow'
  const [scalability, setScalability] = useState(null);
  const [security, setSecurity] = useState(null);
  const [shadowReport, setShadowReport] = useState(null);
  const [runningShadow, setRunningShadow] = useState(false);
  const [notice, setNotice] = useState(null);

  // Ryu controls
  const [ryuUrl, setRyuUrl] = useState("http://127.0.0.1:8080");
  const [ryuDump, setRyuDump] = useState(null);
  const [syncingRyu, setSyncingRyu] = useState(false);

  // Security attack injector controls
  const [targetVeh, setTargetVeh] = useState("");
  const [attackType, setAttackType] = useState("GPS_SPOOF");
  const [busySec, setBusySec] = useState(false);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const [scRes, secRes] = await Promise.all([
          fetch(`${apiUrl}/api/metrics/scalability`),
          fetch(`${apiUrl}/api/security/status`),
        ]);
        if (alive && scRes.ok) setScalability(await scRes.json());
        if (alive && secRes.ok) {
          const secJson = await secRes.json();
          setSecurity(secJson);
          if (secJson.active_vehicle_ids?.length > 0) {
            setTargetVeh((prev) =>
              prev && secJson.active_vehicle_ids.includes(prev)
                ? prev
                : secJson.active_vehicle_ids[0]
            );
          }
        }
      } catch (err) {
        console.debug("Tier 2 Lab poll failed:", err);
      }
    };
    const kick = setTimeout(() => {
      poll();
      fetch(`${apiUrl}/api/twin/replay-gate`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (alive && d) setShadowReport(d);
        })
        .catch((err) => {
          console.debug("Shadow replay gate fetch failed:", err);
        });
    }, 0);
    const t = setInterval(poll, 1200);
    return () => {
      alive = false;
      clearTimeout(kick);
      clearInterval(t);
    };
  }, [apiUrl]);

  async function toggleRyuSync(enabled) {
    setSyncingRyu(true);
    setNotice(null);
    try {
      const res = await fetch(`${apiUrl}/api/sdn/ryu`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, ryu_url: ryuUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Ryu config failed");
      setNotice({
        err: !data.ryu_reachable && enabled,
        msg: data.ryu_reachable
          ? `Connected to Ryu at ${data.ryu_base_url} (${data.ryu_last_latency_ms ?? 0} ms).`
          : enabled
          ? `Ryu unreachable at ${data.ryu_base_url} — operating in native OpenFlow 1.3 table mode.`
          : "Ryu REST sync disabled (native OpenFlow 1.3 table active).",
      });
    } catch (err) {
      setNotice({ err: true, msg: err.message });
    } finally {
      setSyncingRyu(false);
    }
  }

  async function syncAllRyu() {
    setSyncingRyu(true);
    setNotice(null);
    try {
      const res = await fetch(`${apiUrl}/api/sdn/ryu/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ryu_url: ryuUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Ryu sync failed");
      setNotice({
        err: !data.reachable,
        msg: data.reachable
          ? `Synced ${data.pushed}/${data.active_flows} OpenFlow 1.3 entries to Ryu in ${data.elapsed_ms} ms.`
          : `Ryu offline at ${data.ryu_base_url} (${data.error || "connection refused"}). Use ryu_docker/docker-compose.yml or verify_ryu_bridge.py --mock.`,
      });
    } catch (err) {
      setNotice({ err: true, msg: err.message });
    } finally {
      setSyncingRyu(false);
    }
  }

  async function loadRyuExport() {
    setNotice(null);
    try {
      const res = await fetch(`${apiUrl}/api/sdn/ryu/export`);
      if (!res.ok) throw new Error("Unable to export OpenFlow dump");
      const data = await res.json();
      setRyuDump(data);
      setNotice({
        err: false,
        msg: `Exported ${data.flow_count} ryu.app.ofctl_rest OpenFlow 1.3 flow entries.`,
      });
    } catch (err) {
      setNotice({ err: true, msg: err.message });
    }
  }

  function downloadRyuDump() {
    if (!ryuDump) return;
    const blob = new Blob([JSON.stringify(ryuDump, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "sdvn_openflow13_ryu_dump.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function injectAttack() {
    setBusySec(true);
    setNotice(null);
    try {
      const res = await fetch(`${apiUrl}/api/security/inject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vehicle_id: targetVeh || undefined, attack_type: attackType }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Attack injection failed");
      setNotice({ err: false, msg: data.message });
    } catch (err) {
      setNotice({ err: true, msg: err.message });
    } finally {
      setBusySec(false);
    }
  }

  async function runShadowGate() {
    setRunningShadow(true);
    setNotice(null);
    try {
      const res = await fetch(`${apiUrl}/api/twin/replay-gate`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Shadow Replay Gate failed");
      setShadowReport(data);
      setNotice({
        err: data.verdict !== "PROMOTE",
        msg: `Shadow Replay Gate complete — Verdict: ${data.verdict} (${data.scenarios_passed}/${data.scenarios_total} edge cases passed).`,
      });
    } catch (err) {
      setNotice({ err: true, msg: err.message });
    } finally {
      setRunningShadow(false);
    }
  }

  async function clearAttacks(vehicleId = null) {
    setBusySec(true);
    setNotice(null);
    try {
      const res = await fetch(`${apiUrl}/api/security/clear`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(vehicleId ? { vehicle_id: vehicleId } : {}),
      });
      if (!res.ok) throw new Error("Failed to clear attacks");
      setNotice({
        err: false,
        msg: vehicleId
          ? `Cleared attack & restored trust for vehicle ${vehicleId}.`
          : "Cleared all attacks and restored vehicle trust scores.",
      });
    } catch (err) {
      setNotice({ err: true, msg: err.message });
    } finally {
      setBusySec(false);
    }
  }

  const live = scalability?.live;
  const ofStats = scalability?.openflow_stats ?? sdnFlows?.stats ?? {};
  const ryuStatus = sdnFlows?.ryu ?? {};
  const benchScales = (scalability?.benchmark?.scales ?? []).map((s) => ({
    vehicles: s.vehicles,
    links: s.links,
    p50: s.total_ml_ms?.p50 ?? 0,
    p95: s.total_ml_ms?.p95 ?? 0,
    p99: s.total_ml_ms?.p99 ?? 0,
    of_ops: s.of_ops_per_sec,
    of_kb: Number(((s.of_bytes_per_sec ?? 0) / 1024).toFixed(2)),
    ...s.stages_p50_ms,
  }));

  const liveTotal = live?.stage_latency_ms?.total_ml_ms;
  const liveTimeline = live?.timeline ?? [];

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <p className="page__eyebrow">TIER 2 RESEARCH &amp; VALIDATION LAB</p>
          <h1 className="page__title">Scalability, OpenFlow/Ryu &amp; Zero-Trust Security</h1>
          <p className="page__desc">
            Real-time p50/p95/p99 latency profiling, RSU handovers, ryu.app.ofctl_rest OpenFlow 1.3 interoperability, and LSTM-powered spoofed-beacon defense
          </p>
        </div>

        <div className="t2-tabs" role="tablist" aria-label="Tier 2 modules">
          <button
            className={`t2-tab${tab === "scalability" ? " t2-tab--active" : ""}`}
            onClick={() => setTab("scalability")}
          >
            📈 Scalability &amp; Latency
          </button>
          <button
            className={`t2-tab${tab === "ryu" ? " t2-tab--active" : ""}`}
            onClick={() => setTab("ryu")}
          >
            🔌 Ryu / OpenFlow 1.3
          </button>
          <button
            className={`t2-tab${tab === "security" ? " t2-tab--active" : ""}`}
            onClick={() => setTab("security")}
          >
            🛡 Zero-Trust Security ({security?.quarantined_count ?? 0})
          </button>
          <button
            className={`t2-tab${tab === "shadow" ? " t2-tab--active" : ""}`}
            onClick={() => setTab("shadow")}
          >
            ☁ Shadow Gate
          </button>
        </div>
      </div>

      {notice && (
        <div className={`t2-notice${notice.err ? " t2-notice--err" : " t2-notice--ok"}`}>
          {notice.msg}
        </div>
      )}

      {/* TAB 1: SCALABILITY & LATENCY */}
      {tab === "scalability" && (
        <>
          <div className="t2-kpi-row">
            <div className="t2-kpi" style={{ "--t2-accent": "#06b6d4" }}>
              <span>Live AI Tick p50 / p95</span>
              <strong>{liveTotal?.samples ? `${liveTotal.p50.toFixed(1)} ms` : "—"}</strong>
              <small>
                {liveTotal?.samples
                  ? `p95: ${liveTotal.p95.toFixed(1)} ms · p99: ${liveTotal.p99.toFixed(1)} ms (${liveTotal.samples} ticks)`
                  : "Start simulation for live timing"}
              </small>
            </div>
            <div className="t2-kpi" style={{ "--t2-accent": "#a855f7" }}>
              <span>OpenFlow Control Overhead</span>
              <strong>{ofStats.last_step_ops ?? 0} ops/s</strong>
              <small>
                {ofStats.last_step_bytes ?? 0} B/tick · Total {((ofStats.of_control_bytes_total ?? 0) / 1024).toFixed(1)} KB
              </small>
            </div>
            <div className="t2-kpi" style={{ "--t2-accent": "#22c55e" }}>
              <span>V2I RSU Handovers</span>
              <strong>{live?.handovers_total ?? 0}</strong>
              <small>{live?.handovers_per_min ?? 0} handovers / min across RSUs</small>
            </div>
            <div className="t2-kpi" style={{ "--t2-accent": "#3b82f6" }}>
              <span>Active Fleet / V2X Links</span>
              <strong>{scalability?.vehicle_count ?? 0}</strong>
              <small>{scalability?.link_count ?? 0} live V2V/V2I links tracked</small>
            </div>
          </div>

          <div className="t2-grid-2">
            <div className="panel">
              <div className="panel__head">
                <h2 className="panel__title">Offline Scaling Curve (50 → 500 Vehicles)</h2>
                <p className="panel__sub">
                  Measured on city.net.xml · Red dashed line = 1000 ms (1 Hz real-time budget)
                </p>
              </div>
              <div className="t2-chart-box">
                {benchScales.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={benchScales} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke={gridCol} />
                      <XAxis dataKey="vehicles" stroke={tickCol} fontSize={11} unit=" v" />
                      <YAxis stroke={tickCol} fontSize={11} unit="ms" />
                      <Tooltip
                        contentStyle={{
                          background: isLight ? "#fff" : "#0c1628",
                          borderColor: gridCol,
                          fontSize: 12,
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <ReferenceLine y={1000} stroke="#ef4444" strokeDasharray="5 4" label={{ value: "1 Hz", fill: "#ef4444", fontSize: 10 }} />
                      <Line type="monotone" dataKey="p50" name="p50 (ms)" stroke="#22c55e" strokeWidth={2.4} dot={{ r: 4 }} />
                      <Line type="monotone" dataKey="p95" name="p95 (ms)" stroke="#f59e0b" strokeWidth={2.2} dot={{ r: 4 }} />
                      <Line type="monotone" dataKey="p99" name="p99 (ms)" stroke="#ef4444" strokeWidth={2.0} strokeDasharray="4 3" dot={{ r: 3 }} />
                    </LineChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="empty-state">
                    <p>Run <code>scripts/benchmark_scalability.py</code> to generate scaling data.</p>
                  </div>
                )}
              </div>
            </div>

            <div className="panel">
              <div className="panel__head">
                <h2 className="panel__title">Pipeline Stage Breakdown (p50 ms)</h2>
                <p className="panel__sub">Security · QoS · HMM · LSTM · Twin Gate · DQN · OpenFlow</p>
              </div>
              <div className="t2-chart-box">
                {benchScales.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={benchScales} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke={gridCol} />
                      <XAxis dataKey="vehicles" stroke={tickCol} fontSize={11} unit=" v" />
                      <YAxis stroke={tickCol} fontSize={11} unit="ms" />
                      <Tooltip
                        contentStyle={{
                          background: isLight ? "#fff" : "#0c1628",
                          borderColor: gridCol,
                          fontSize: 12,
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: 10 }} />
                      {Object.entries(STAGE_COLORS).map(([k, col]) => (
                        <Bar key={k} dataKey={k} stackId="s" fill={col} name={k.replace("_ms", "")} />
                      ))}
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="empty-state">
                    <p>No benchmark data yet.</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="t2-grid-2">
            <div className="panel">
              <div className="panel__head">
                <h2 className="panel__title">Live Rolling Decision Latency</h2>
                <p className="panel__sub">Per-tick end-to-end 1 Hz SDVN pipeline latency (ms)</p>
              </div>
              <div className="t2-chart-box" style={{ height: 220 }}>
                {liveTimeline.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={liveTimeline}>
                      <CartesianGrid strokeDasharray="3 3" stroke={gridCol} />
                      <XAxis dataKey="t" stroke={tickCol} fontSize={10} unit="s" />
                      <YAxis stroke={tickCol} fontSize={10} unit="ms" />
                      <Tooltip
                        contentStyle={{
                          background: isLight ? "#fff" : "#0c1628",
                          borderColor: gridCol,
                          fontSize: 11,
                        }}
                      />
                      <Line type="monotone" dataKey="total_ml_ms" name="Total ML ms" stroke="#06b6d4" strokeWidth={2} dot={false} />
                      <Line type="monotone" dataKey="qos_ms" name="QoS ms" stroke="#3b82f6" strokeWidth={1.5} dot={false} />
                      <Line type="monotone" dataKey="lstm_ms" name="LSTM ms" stroke="#a855f7" strokeWidth={1.5} dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="empty-state">
                    <p>Start the simulation to stream live latency samples.</p>
                  </div>
                )}
              </div>
            </div>

            <div className="panel">
              <div className="panel__head">
                <h2 className="panel__title">Recent V2I RSU Handovers</h2>
                <p className="panel__sub">Vehicles migrating seamlessly between RSU coverage zones</p>
              </div>
              <div className="table-wrap" style={{ maxHeight: 220, overflowY: "auto" }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Sim Time</th>
                      <th>Vehicle</th>
                      <th>From RSU</th>
                      <th>To RSU</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(live?.recent_handovers ?? []).map((ho, idx) => (
                      <tr key={`${ho.vehicle_id}-${idx}`}>
                        <td className="mono">{ho.simulation_time}s</td>
                        <td className="mono">{ho.vehicle_id}</td>
                        <td className="mono">{ho.from_rsu}</td>
                        <td><span className="t2-pill t2-pill--info">{ho.to_rsu}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {(live?.recent_handovers ?? []).length === 0 && (
                  <div className="empty-state" style={{ padding: 24 }}>
                    <p>No RSU boundary handovers recorded yet in this run.</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {benchScales.length > 0 && (
            <div className="panel">
              <div className="panel__head">
                <h2 className="panel__title">Measured Scalability Summary Table</h2>
                <p className="panel__sub">Generated by scripts/benchmark_scalability.py</p>
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Vehicles</th>
                      <th>V2V/V2I Links</th>
                      <th>p50 (ms)</th>
                      <th>p95 (ms)</th>
                      <th>p99 (ms)</th>
                      <th>OF Ops/s</th>
                      <th>OF Control KB/s</th>
                      <th>1 Hz Real-Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scalability.benchmark.scales.map((s) => (
                      <tr key={s.vehicles}>
                        <td className="mono"><strong>{s.vehicles}</strong></td>
                        <td className="mono">{s.links}</td>
                        <td className="mono">{s.total_ml_ms.p50}</td>
                        <td className="mono">{s.total_ml_ms.p95}</td>
                        <td className="mono">{s.total_ml_ms.p99}</td>
                        <td className="mono">{s.of_ops_per_sec}</td>
                        <td className="mono">{(s.of_bytes_per_sec / 1024).toFixed(2)}</td>
                        <td>
                          <span className={`t2-pill ${s.realtime_1hz_ok ? "t2-pill--ok" : "t2-pill--warn"}`}>
                            {s.realtime_1hz_ok ? "PASS (<1s)" : "OPTIMIZE (>1s)"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* TAB 2: RYU / OPENFLOW 1.3 */}
      {tab === "ryu" && (
        <>
          <div className="t2-kpi-row">
            <div className="t2-kpi" style={{ "--t2-accent": ryuStatus.ryu_reachable ? "#22c55e" : "#f59e0b" }}>
              <span>Controller Mode</span>
              <strong style={{ fontSize: 16 }}>
                {ryuStatus.ryu_reachable ? "Ryu Live" : "Native OF 1.3"}
              </strong>
              <small>OpenFlow v{ryuStatus.openflow_version ?? "1.3"}</small>
            </div>
            <div className="t2-kpi" style={{ "--t2-accent": "#3b82f6" }}>
              <span>Active Flow Entries</span>
              <strong>{sdnFlows?.active_flows ?? 0}</strong>
              <small>
                +{ofStats.flows_added ?? 0} add · ~{ofStats.flows_modified ?? 0} mod · -{ofStats.flows_deleted ?? 0} del
              </small>
            </div>
            <div className="t2-kpi" style={{ "--t2-accent": "#a855f7" }}>
              <span>Ryu REST Pushed / Errors</span>
              <strong>{ofStats.ryu_pushed ?? 0} / {ofStats.ryu_errors ?? 0}</strong>
              <small>
                Last RTT: {ryuStatus.ryu_last_latency_ms != null ? `${ryuStatus.ryu_last_latency_ms} ms` : "—"}
              </small>
            </div>
            <div className="t2-kpi" style={{ "--t2-accent": "#06b6d4" }}>
              <span>Control Plane Bytes</span>
              <strong>{((ofStats.of_control_bytes_total ?? 0) / 1024).toFixed(2)} KB</strong>
              <small>Last reconcile: {ofStats.last_reconcile_ms ?? 0} ms</small>
            </div>
          </div>

          <div className="panel">
            <div className="panel__head">
              <h2 className="panel__title">Ryu `ryu.app.ofctl_rest` Bridge Controls</h2>
              <p className="panel__sub">
                Start real Ryu via <code>cd ryu_docker &amp;&amp; docker compose up -d</code> or verify offline with <code>python3 ryu_docker/verify_ryu_bridge.py --mock</code>
              </p>
            </div>
            <div className="t2-controls-row">
              <input
                className="t2-input"
                value={ryuUrl}
                onChange={(e) => setRyuUrl(e.target.value)}
                placeholder="http://127.0.0.1:8080"
              />
              <button
                className="btn-primary btn-sm"
                disabled={syncingRyu}
                onClick={() => toggleRyuSync(!ryuStatus.ryu_sync_enabled)}
              >
                {ryuStatus.ryu_sync_enabled ? "Disable Ryu Sync" : "Enable Ryu Sync"}
              </button>
              <button className="btn-ghost btn-sm" disabled={syncingRyu} onClick={syncAllRyu}>
                ↻ Push All Active Flows
              </button>
              <button className="btn-ghost btn-sm" onClick={loadRyuExport}>
                ⤓ Inspect ofctl_rest JSON
              </button>
              {ryuDump && (
                <button className="btn-ghost btn-sm" onClick={downloadRyuDump}>
                  ⬇ Download Dump
                </button>
              )}
            </div>

            {ryuStatus.ryu_last_error && (
              <p style={{ marginTop: 10, fontSize: 12, color: "var(--accent-amber)" }}>
                Last probe message: <span className="mono">{ryuStatus.ryu_last_error}</span>
              </p>
            )}

            {ryuDump && (
              <pre className="t2-code-pre">
                {JSON.stringify(
                  {
                    openflow_version: ryuDump.openflow_version,
                    flow_count: ryuDump.flow_count,
                    sample_entries: ryuDump.entries.slice(0, 6),
                  },
                  null,
                  2
                )}
              </pre>
            )}
          </div>
        </>
      )}

      {/* TAB 3: ZERO-TRUST SECURITY */}
      {tab === "security" && (
        <>
          <div className="t2-kpi-row">
            <div className="t2-kpi" style={{ "--t2-accent": "#f59e0b" }}>
              <span>Active Attacks</span>
              <strong>{security?.active_attacks ?? 0}</strong>
              <small>Injected fault scenarios</small>
            </div>
            <div className="t2-kpi" style={{ "--t2-accent": "#ef4444" }}>
              <span>Quarantined Vehicles</span>
              <strong>{security?.quarantined_count ?? 0}</strong>
              <small>Excluded from DQN relay paths</small>
            </div>
            <div className="t2-kpi" style={{ "--t2-accent": "#22c55e" }}>
              <span>Precision / Recall</span>
              <strong>
                {((security?.precision ?? 1) * 100).toFixed(0)}% / {((security?.recall ?? 1) * 100).toFixed(0)}%
              </strong>
              <small>
                TP {security?.stats?.true_positives ?? 0} · FP {security?.stats?.false_positives ?? 0} · FN {security?.stats?.false_negatives ?? 0}
              </small>
            </div>
            <div className="t2-kpi" style={{ "--t2-accent": "#06b6d4" }}>
              <span>Anomalies Flagged</span>
              <strong>{security?.stats?.total_anomalies_flagged ?? 0}</strong>
              <small>
                GPS {security?.stats?.gps_spoof_detected ?? 0} · Spd {security?.stats?.speed_spoof_detected ?? 0} · Sybil {security?.stats?.sybil_jam_detected ?? 0}
              </small>
            </div>
          </div>

          <div className="panel">
            <div className="panel__head">
              <h2 className="panel__title">Live V2X Attack Injector (LSTM + Kinematic Defense)</h2>
              <p className="panel__sub">
                Inject spoofed GPS, impossible speed/braking, or Sybil beacon floods — watch the RSU detect the LSTM residual spike, decay trust, and quarantine the node automatically
              </p>
            </div>
            <div className="t2-controls-row">
              <select
                className="t2-select"
                value={targetVeh}
                onChange={(e) => setTargetVeh(e.target.value)}
                disabled={(security?.active_vehicle_ids ?? []).length === 0}
              >
                {(security?.active_vehicle_ids ?? []).length === 0 ? (
                  <option value="">Start simulation first</option>
                ) : (
                  security.active_vehicle_ids.map((vid) => (
                    <option key={vid} value={vid}>
                      Vehicle {vid}
                    </option>
                  ))
                )}
              </select>

              <select
                className="t2-select"
                value={attackType}
                onChange={(e) => setAttackType(e.target.value)}
              >
                <option value="GPS_SPOOF">GPS Spoof (Ghost Teleport +100m)</option>
                <option value="SPEED_SPOOF">Speed/Accel Spoof (±19.5 m/s²)</option>
                <option value="SYBIL_JAM">Sybil / Jamming Beacon Flood (&gt;14 Hz)</option>
              </select>

              <button
                className="btn-primary btn-sm"
                style={{ background: "var(--accent-red)", borderColor: "var(--accent-red)" }}
                disabled={busySec || !targetVeh}
                onClick={injectAttack}
              >
                ⚡ Inject Attack
              </button>

              <button className="btn-ghost btn-sm" disabled={busySec} onClick={() => clearAttacks(null)}>
                ✓ Clear All &amp; Restore Trust
              </button>
            </div>
          </div>

          <div className="t2-grid-2">
            <div className="panel">
              <div className="panel__head">
                <h2 className="panel__title">Vehicle Trust Scores &amp; Quarantine</h2>
                <p className="panel__sub">Quarantine threshold: trust &lt; 0.50 (excluded from DQN relays)</p>
              </div>
              <div className="table-wrap" style={{ maxHeight: 300, overflowY: "auto" }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Vehicle</th>
                      <th>Trust Score</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(security?.lowest_trust_vehicles ?? []).map((v) => {
                      const pct = Math.round(v.trust_score * 100);
                      const col =
                        v.status === "QUARANTINED"
                          ? "#ef4444"
                          : v.status === "SUSPECT"
                          ? "#f59e0b"
                          : "#22c55e";
                      return (
                        <tr key={v.vehicle_id}>
                          <td className="mono"><strong>{v.vehicle_id}</strong></td>
                          <td>
                            <span className="t2-trust-bar">
                              <span className="t2-trust-fill" style={{ width: `${pct}%`, background: col }} />
                            </span>
                            <span className="mono" style={{ fontSize: 12 }}>{pct}%</span>
                          </td>
                          <td>
                            <span
                              className={`t2-pill ${
                                v.status === "QUARANTINED"
                                  ? "t2-pill--danger"
                                  : v.status === "SUSPECT"
                                  ? "t2-pill--warn"
                                  : "t2-pill--ok"
                              }`}
                            >
                              {v.status}
                            </span>
                          </td>
                          <td>
                            {v.injected_attack ? (
                              <button className="btn-ghost btn-sm" onClick={() => clearAttacks(v.vehicle_id)}>
                                Clear
                              </button>
                            ) : (
                              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {(security?.lowest_trust_vehicles ?? []).length === 0 && (
                  <div className="empty-state" style={{ padding: 24 }}>
                    <p>Start the simulation to monitor per-vehicle trust scores.</p>
                  </div>
                )}
              </div>
            </div>

            <div className="panel">
              <div className="panel__head">
                <h2 className="panel__title">RSU Security Event Log</h2>
                <p className="panel__sub">Live LSTM residuals, kinematic jumps &amp; quarantine triggers</p>
              </div>
              <div className="t2-event-list">
                {(security?.recent_events ?? []).map((ev, idx) => (
                  <div key={`${ev.vehicle_id}-${ev.timestamp}-${idx}`} className="t2-event">
                    <div className="t2-event__top">
                      <span
                        className={`t2-pill ${
                          ev.event === "QUARANTINED"
                            ? "t2-pill--danger"
                            : ev.event === "ATTACK_INJECTED"
                            ? "t2-pill--warn"
                            : "t2-pill--info"
                        }`}
                      >
                        {ev.event} · {ev.attack_type}
                      </span>
                      <span className="mono" style={{ fontSize: 10.5, color: "var(--text-muted)" }}>
                        t={ev.simulation_time}s · V={ev.vehicle_id}
                      </span>
                    </div>
                    <div style={{ color: "var(--text-secondary)" }}>
                      {ev.reason} · Trust: <strong className="mono">{Math.round((ev.trust_score ?? 1) * 100)}%</strong>
                    </div>
                  </div>
                ))}
                {(security?.recent_events ?? []).length === 0 && (
                  <div className="empty-state" style={{ padding: 24 }}>
                    <p>All beacons clean — inject an attack above to test detection.</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* TAB 4: MINI CLOUD TWIN — SHADOW REPLAY GATE */}
      {tab === "shadow" && (
        <>
          <div className="panel">
            <div className="panel__head panel__head--row">
              <div>
                <h2 className="panel__title">Mini &ldquo;Cloud Twin&rdquo; Edge-Case Shadow Replay Gate</h2>
                <p className="panel__sub">
                  Replays 5 hazardous V2X edge cases (gridlock braking, oncoming plume, RSU blackout, GPS spoof, Sybil flood) before promoting policy weights
                </p>
              </div>
              <button className="btn-primary btn-sm" disabled={runningShadow} onClick={runShadowGate}>
                {runningShadow ? "Replaying 5 Scenarios…" : "▶ Run Shadow Replay Gate"}
              </button>
            </div>
          </div>

          {shadowReport?.scenarios?.length > 0 && (
            <>
              <div className="t2-kpi-row">
                <div
                  className="t2-kpi"
                  style={{ "--t2-accent": shadowReport.verdict === "PROMOTE" ? "#22c55e" : "#f59e0b" }}
                >
                  <span>Rollout Verdict</span>
                  <strong style={{ color: shadowReport.verdict === "PROMOTE" ? "var(--accent-green)" : "var(--accent-amber)" }}>
                    {shadowReport.verdict}
                  </strong>
                  <small>{shadowReport.scenarios_passed} / {shadowReport.scenarios_total} scenarios passed</small>
                </div>
                <div className="t2-kpi" style={{ "--t2-accent": "#06b6d4" }}>
                  <span>Avg PDR Delta</span>
                  <strong>{shadowReport.avg_pdr_delta >= 0 ? "+" : ""}{(shadowReport.avg_pdr_delta * 100).toFixed(2)}%</strong>
                  <small>Candidate vs Baseline ETX</small>
                </div>
                <div className="t2-kpi" style={{ "--t2-accent": "#a855f7" }}>
                  <span>Avg Stability Delta</span>
                  <strong>{shadowReport.avg_stability_delta >= 0 ? "+" : ""}{(shadowReport.avg_stability_delta * 100).toFixed(2)}%</strong>
                  <small>Multi-hop link continuity</small>
                </div>
                <div className="t2-kpi" style={{ "--t2-accent": "#ef4444" }}>
                  <span>Baseline Failures Caught</span>
                  <strong>{shadowReport.total_failures_caught}</strong>
                  <small>Blocked by Twin Verification Gate</small>
                </div>
              </div>

              <div className="panel">
                <div className="panel__head">
                  <h2 className="panel__title">Edge-Case Replay Results</h2>
                  <p className="panel__sub">Model candidate: <span className="mono">{shadowReport.model_version}</span></p>
                </div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Edge Case Scenario</th>
                        <th>Base PDR</th>
                        <th>Cand PDR</th>
                        <th>Base Stab</th>
                        <th>Cand Stab</th>
                        <th>Failures Caught</th>
                        <th>Attack Blocked</th>
                        <th>Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shadowReport.scenarios.map((s) => (
                        <tr key={s.scenario}>
                          <td>
                            <strong>{s.scenario}</strong>
                            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{s.description}</div>
                          </td>
                          <td className="mono">{(s.baseline_pdr * 100).toFixed(1)}%</td>
                          <td className="mono">{(s.candidate_pdr * 100).toFixed(1)}%</td>
                          <td className="mono">{(s.baseline_stability * 100).toFixed(1)}%</td>
                          <td className="mono">{(s.candidate_stability * 100).toFixed(1)}%</td>
                          <td className="mono">{s.baseline_failures_caught}</td>
                          <td className="mono">
                            {s.spoof_blocked === null ? "—" : s.spoof_blocked ? "YES" : "NO"}
                          </td>
                          <td>
                            <span className={`t2-pill ${s.status === "PASS" ? "t2-pill--ok" : "t2-pill--warn"}`}>
                              {s.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
