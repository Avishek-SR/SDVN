import { useState } from "react";
import "./pages.css";

function SettingRow({ label, desc, children }) {
  return (
    <div className="setting-row">
      <div className="setting-row__info">
        <span className="setting-row__label">{label}</span>
        {desc && <small className="setting-row__desc">{desc}</small>}
      </div>
      <div className="setting-row__control">{children}</div>
    </div>
  );
}

function SettingSection({ title, children }) {
  return (
    <div className="panel setting-section">
      <div className="panel__head">
        <h2 className="panel__title">{title}</h2>
      </div>
      <div className="setting-rows">{children}</div>
    </div>
  );
}

export default function SettingsPage({
  scenario,
  onChangeScenario,
  switchingScenario,
  apiUrl,
  sdnEnabled,
  sdnStatus,
  onToggleSdn,
  vehiclePollInterval,
  onChangeVehiclePoll,
  analyticsPollInterval,
  onChangeAnalyticsPoll,
  theme,
  onToggleTheme,
}) {
  const [showRoadIds, setShowRoadIds] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");

  async function handleExport() {
    setExporting(true);
    setExportError("");
    try {
      const res = await fetch(`${apiUrl}/api/data/export`);
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.detail || "Export failed");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "sdvn_vehicle_history.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(err.message);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <p className="page__eyebrow">CONFIGURATION</p>
          <h1 className="page__title">Settings</h1>
          <p className="page__desc">Customize simulation and display preferences</p>
        </div>
      </div>

      {/* ── SDN Control Plane ── */}
      <SettingSection title="SDN Control Plane">
        <SettingRow
          label="SDN Traffic Controller"
          desc="When active, the controller adjusts road speed limits via TraCI to relieve congestion automatically"
        >
          <button
            className={`toggle-btn${sdnEnabled ? " toggle-btn--on" : ""}`}
            onClick={onToggleSdn}
            role="switch"
            aria-checked={sdnEnabled}
          >
            <span className="toggle-btn__thumb" />
            <span>{sdnEnabled ? "Active" : "Off"}</span>
          </button>
        </SettingRow>

        {sdnEnabled && sdnStatus && (
          <SettingRow label="Active Overrides" desc="Roads currently being throttled by the SDN controller">
            <span className="settings-badge" style={{ color: "#f59e0b" }}>
              {sdnStatus.override_count} road{sdnStatus.override_count !== 1 ? "s" : ""}
            </span>
          </SettingRow>
        )}

        {sdnEnabled && sdnStatus?.recent_decisions?.length > 0 && (
          <div style={{ padding: "0 1.25rem 1rem" }}>
            <p style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6 }}>
              RECENT SDN DECISIONS
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {sdnStatus.recent_decisions.slice(0, 5).map((d, i) => (
                <div key={i} style={{
                  fontSize: 11, fontFamily: "monospace",
                  background: "var(--surface-2)", borderRadius: 6,
                  padding: "4px 8px", color: "var(--text-muted)"
                }}>
                  <span style={{ color: "var(--accent-blue)" }}>{d.road_id}</span>
                  {" → "}{d.action}
                </div>
              ))}
            </div>
          </div>
        )}
      </SettingSection>

      {/* ── Simulation ── */}
      <SettingSection title="Simulation">
        <SettingRow
          label="Active Scenario"
          desc="Choose the SUMO road network for the simulation"
        >
          <select
            id="settings-scenario"
            className="settings-select"
            value={scenario}
            onChange={onChangeScenario}
            disabled={switchingScenario}
          >
            <option value="city">Smart City Digital Twin (Metro)</option>
            <option value="grid">Grid Simulation</option>
            <option value="bengaluru">Bengaluru OpenStreetMap</option>
          </select>
          {switchingScenario && (
            <span style={{ fontSize: 11, color: "var(--accent-amber)" }}>
              Switching…
            </span>
          )}
        </SettingRow>

        <SettingRow
          label="Vehicle Poll Interval"
          desc="How often the frontend fetches live vehicle data"
        >
          <select
            id="settings-poll"
            className="settings-select"
            value={vehiclePollInterval ?? 500}
            onChange={(e) => onChangeVehiclePoll?.(e.target.value)}
          >
            <option value="250">250 ms (fast)</option>
            <option value="500">500 ms (default)</option>
            <option value="1000">1000 ms (slow)</option>
            <option value="2000">2000 ms (very slow)</option>
          </select>
        </SettingRow>

        <SettingRow
          label="Analytics Poll Interval"
          desc="How often traffic history is refreshed"
        >
          <select
            id="settings-analytics-poll"
            className="settings-select"
            value={analyticsPollInterval ?? 5000}
            onChange={(e) => onChangeAnalyticsPoll?.(e.target.value)}
          >
            <option value="2000">2000 ms</option>
            <option value="5000">5000 ms (default)</option>
            <option value="10000">10000 ms</option>
          </select>
        </SettingRow>
      </SettingSection>

      {/* ── Display ── */}
      <SettingSection title="Display">
        <SettingRow
          label="Show Road IDs on Map"
          desc="Display SUMO road segment identifiers in the live map"
        >
          <button
            id="toggle-road-ids"
            className={`toggle-btn${showRoadIds ? " toggle-btn--on" : ""}`}
            onClick={() => setShowRoadIds((v) => !v)}
            role="switch"
            aria-checked={showRoadIds}
          >
            <span className="toggle-btn__thumb" />
            <span>{showRoadIds ? "On" : "Off"}</span>
          </button>
        </SettingRow>

        <SettingRow
          label="Theme"
          desc="Switch between Dark Night Mode and White Day Mode across the dashboard & 3D view"
        >
          <button
            id="toggle-theme"
            className={`toggle-btn${theme === "light" ? " toggle-btn--on" : ""}`}
            onClick={onToggleTheme}
            role="switch"
            aria-checked={theme === "light"}
          >
            <span className="toggle-btn__thumb" />
            <span>{theme === "light" ? "☀️ White" : "🌙 Dark"}</span>
          </button>
        </SettingRow>
      </SettingSection>

      {/* ── Data Export ── */}
      <SettingSection title="Data & Export">
        <SettingRow
          label="Download Vehicle History"
          desc="Export the full CSV dataset collected during this simulation run"
        >
          <button
            className="btn btn--primary btn-sm"
            onClick={handleExport}
            disabled={exporting}
          >
            {exporting ? "Downloading…" : "⬇ Export CSV"}
          </button>
        </SettingRow>
        {exportError && (
          <div style={{ padding: "0 1.25rem 0.75rem" }}>
            <span style={{ fontSize: 12, color: "#ef4444" }}>{exportError}</span>
          </div>
        )}
      </SettingSection>

      {/* ── Connection ── */}
      <SettingSection title="Connection">
        <SettingRow
          label="Backend API URL"
          desc="The FastAPI server endpoint"
        >
          <code className="settings-code">{apiUrl}</code>
        </SettingRow>

        <SettingRow
          label="Stack"
          desc="Technologies powering the SDVN Digital Twin"
        >
          <div className="tech-chips">
            {["FastAPI", "TraCI", "SUMO", "React", "Leaflet", "Recharts"].map((t) => (
              <span key={t} className="tech-chip">{t}</span>
            ))}
          </div>
        </SettingRow>
      </SettingSection>

      <div className="panel setting-section">
        <div className="panel__head">
          <h2 className="panel__title">About</h2>
        </div>
        <div className="about-block">
          <div className="about-block__logo">SDVN</div>
          <div>
            <p className="about-block__title">Software-Defined Vehicular Network Digital Twin</p>
            <p className="about-block__sub">Capstone Project · CSE AIML · 7th Semester</p>
            <p className="about-block__desc">
              A real-time vehicular network monitoring and control dashboard powered by SUMO traffic
              simulation and TraCI protocol, wrapped in a FastAPI backend and a React frontend.
              The SDN control plane dynamically adjusts road parameters to ease congestion.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
