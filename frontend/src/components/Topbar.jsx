import "./Topbar.css";

export default function Topbar({
  activePage,
  scenario,
  switchingScenario,
  onChangeScenario,
  simulationTime,
  onControl,
  status,
  theme,
  onToggleTheme,
}) {
  const PAGE_TITLES = {
    dashboard: "Dashboard",
    map: "Live Map",
    analytics: "Analytics",
    roads: "Road Monitor",
    qos: "QoS & Twin AI",
    sdn: "SDN Control",
    lab: "Tier 2 Lab",
    vehicles: "Vehicle Monitor",
    settings: "Settings",
  };

  const isRunning = status === "running";
  const isPaused = status === "paused";
  const isStopped = status === "stopped" || status === "finished" || status === "Disconnected" || status === "Connecting";

  return (
    <header className="topbar">
      <div className="topbar__left">
        <div className="topbar__breadcrumb">
          <span className="topbar__breadcrumb-root">SDVN</span>
          <span className="topbar__breadcrumb-sep">/</span>
          <span className="topbar__breadcrumb-page">{PAGE_TITLES[activePage] ?? activePage}</span>
        </div>
      </div>

      <div className="topbar__center">
        <div className="topbar__scenario">
          <label htmlFor="topbar-scenario" className="topbar__scenario-label">
            Scenario
          </label>
          <select
            id="topbar-scenario"
            className="topbar__scenario-select"
            value={scenario}
            onChange={onChangeScenario}
            disabled={switchingScenario}
          >
            <option value="city">Smart City Digital Twin (Metro)</option>
            <option value="grid">Grid Simulation</option>
            <option value="bengaluru">Bengaluru OpenStreetMap</option>
          </select>
          {switchingScenario && <span className="topbar__switching">Switching…</span>}
        </div>
      </div>

      <div className="topbar__right">
        <button
          className="topbar__theme-btn"
          onClick={onToggleTheme}
          title={theme === "light" ? "Switch to Dark theme" : "Switch to White (Light) theme"}
          aria-label="Toggle color theme"
        >
          {theme === "light" ? "🌙 Dark" : "☀️ White"}
        </button>

        <div className="topbar__sim-time">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" width="14" height="14">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
          <span className="mono">{simulationTime.toFixed(1)}s</span>
        </div>

        <div className="topbar__controls">
          <button
            id="btn-start"
            className={`topbar__ctrl-btn topbar__ctrl-btn--start${isRunning ? " active" : ""}`}
            onClick={() => onControl("start")}
            title="Start simulation"
            disabled={isRunning}
          >
            <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14">
              <polygon points="5 3 19 12 5 21 5 3" />
            </svg>
            <span>Start</span>
          </button>

          <button
            id="btn-pause"
            className={`topbar__ctrl-btn topbar__ctrl-btn--pause${isPaused ? " active" : ""}`}
            onClick={() => onControl("pause")}
            title="Pause simulation"
            disabled={!isRunning}
          >
            <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14">
              <rect x="6" y="4" width="4" height="16" rx="1" />
              <rect x="14" y="4" width="4" height="16" rx="1" />
            </svg>
            <span>Pause</span>
          </button>

          <button
            id="btn-resume"
            className="topbar__ctrl-btn topbar__ctrl-btn--resume"
            onClick={() => onControl("resume")}
            title="Resume simulation"
            disabled={!isPaused}
          >
            <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14">
              <polygon points="5 3 19 12 5 21 5 3" />
            </svg>
            <span>Resume</span>
          </button>

          <button
            id="btn-stop"
            className="topbar__ctrl-btn topbar__ctrl-btn--stop"
            onClick={() => onControl("stop")}
            title="Stop simulation"
            disabled={isStopped}
          >
            <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14">
              <rect x="3" y="3" width="18" height="18" rx="2" />
            </svg>
            <span>Stop</span>
          </button>
        </div>

        <div className={`topbar__status${isRunning ? " topbar__status--running" : ""}`}>
          <span className="topbar__status-dot" />
          <span className="topbar__status-text">{status.toUpperCase()}</span>
        </div>
      </div>
    </header>
  );
}
