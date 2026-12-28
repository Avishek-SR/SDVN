import { useEffect, useRef, useState } from "react";
import Sidebar from "./components/Sidebar";
import Topbar from "./components/Topbar";
import DashboardPage from "./pages/DashboardPage";
import MapPage from "./pages/MapPage";
import AnalyticsPage from "./pages/AnalyticsPage";
import RoadsPage from "./pages/RoadsPage";
import QosHmmPage from "./pages/QosHmmPage";
import SdnControlPage from "./pages/SdnControlPage";
import AdvancedLabPage from "./pages/AdvancedLabPage";
import VehiclesPage from "./pages/VehiclesPage";
import SettingsPage from "./pages/SettingsPage";
import "./layout.css";

const API = "http://127.0.0.1:8000";
const WS_URL = "ws://127.0.0.1:8000/ws/twin";

export default function App() {
  const [activePage, setActivePage] = useState("dashboard");

  // Theme ('dark' | 'light')
  const [theme, setTheme] = useState(() => localStorage.getItem("sdvn_theme") || "dark");
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("sdvn_theme", theme);
  }, [theme]);
  const toggleTheme = () => setTheme((t) => (t === "dark" ? "light" : "dark"));

  // Simulation state
  const [status, setStatus] = useState("Connecting");
  const [vehicles, setVehicles] = useState([]);
  const [trafficLights, setTrafficLights] = useState([]);
  const [simulationTime, setSimulationTime] = useState(0);
  const [selected, setSelected] = useState(null);
  const selectedRef = useRef(null);
  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);
  const [error, setError] = useState("");
  const [twinHealth, setTwinHealth] = useState(null);
  const [roadside, setRoadside] = useState(null);

  // Network
  const [network, setNetwork] = useState(null);

  // Analytics
  const [analytics, setAnalytics] = useState(null);
  const [analyticsError, setAnalyticsError] = useState("");

  // Scenario
  const [scenario, setScenario] = useState("city");
  const [scenarioName, setScenarioName] = useState("Smart City Digital Twin");
  const [switchingScenario, setSwitchingScenario] = useState(false);
  const scenarioRef = useRef("city");
  useEffect(() => {
    scenarioRef.current = scenario;
  }, [scenario]);

  // Roads
  const [roadMetrics, setRoadMetrics] = useState([]);
  const [roadsLoading, setRoadsLoading] = useState(false);
  const [roadsError, setRoadsError] = useState("");

  // SDN controller
  const [sdnEnabled, setSdnEnabled] = useState(false);
  const [sdnStatus, setSdnStatus] = useState(null);

  // Step 1-5: QoS + HMM + LSTM + Twin Verification + DQN + OpenFlow SDN
  const [qosData, setQosData] = useState(null);
  const [qosLinks, setQosLinks] = useState([]);
  const [qosRoutes, setQosRoutes] = useState([]);
  const [hmmData, setHmmData] = useState(null);
  const [mobilityData, setMobilityData] = useState(null);
  const [routeVerification, setRouteVerification] = useState(null);
  const [dqnData, setDqnData] = useState(null);
  const [sdnFlows, setSdnFlows] = useState(null);
  const [trainingHmm, setTrainingHmm] = useState(false);
  const [trainingLstm, setTrainingLstm] = useState(false);
  const [trainingDqn, setTrainingDqn] = useState(false);
  const [trainNotice, setTrainNotice] = useState(null);

  // Configurable poll intervals (ms)
  const [vehiclePollInterval, setVehiclePollInterval] = useState(500);
  const [analyticsPollInterval, setAnalyticsPollInterval] = useState(5000);

  // ──── API helpers ────

  async function fetchScenario() {
    const response = await fetch(`${API}/api/simulation/scenario`);
    if (!response.ok) throw new Error("Unable to load selected scenario");
    const data = await response.json();
    setScenario(data.scenario);
    setScenarioName(data.name);
  }

  async function changeScenario(event) {
    const nextScenario = event.target.value;
    if (nextScenario === scenario) return;

    setSwitchingScenario(true);
    setError("");

    try {
      if (status !== "stopped" && status !== "finished") {
        const stopResponse = await fetch(`${API}/api/simulation/stop`, { method: "POST" });
        const stopData = await stopResponse.json();
        if (!stopResponse.ok) throw new Error(stopData.detail || "Unable to stop simulation");
      }

      const response = await fetch(`${API}/api/simulation/scenario`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario: nextScenario }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.detail || "Unable to change scenario");

      setScenario(result.scenario);
      setScenarioName(result.name);
      setSelected(null);

      await fetchNetwork();
      await fetchData();
      await fetchAnalytics();
    } catch (err) {
      setError(err.message || "Scenario switch failed");
      try { await fetchScenario(); } catch { /* keep original error */ }
    } finally {
      setSwitchingScenario(false);
    }
  }

  async function fetchData() {
    try {
      const [statusResponse, vehiclesResponse] = await Promise.all([
        fetch(`${API}/api/status`),
        fetch(`${API}/api/vehicles`),
      ]);

      if (!statusResponse.ok || !vehiclesResponse.ok) {
        throw new Error("Backend request failed");
      }

      const statusData = await statusResponse.json();
      const vehicleData = await vehiclesResponse.json();

      setStatus(statusData.status);
      setSimulationTime(statusData.simulation_time ?? 0);
      setTwinHealth(statusData.twin_health ?? null);
      setRoadside(statusData.roadside ?? null);
      setVehicles(vehicleData.vehicles ?? []);
      setError("");

      // Keep frontend scenario & network synced if backend restarted
      if (statusData.scenario && statusData.scenario !== scenarioRef.current) {
        scenarioRef.current = statusData.scenario;
        setScenario(statusData.scenario);
        setScenarioName(statusData.scenario_name || statusData.scenario);
        fetchNetwork();
      }

      setSelected((previous) => {
        if (!previous) return null;
        return (
          (vehicleData.vehicles ?? []).find(
            (v) => v.vehicle_id === previous.vehicle_id
          ) ?? null
        );
      });
    } catch {
      setError("Cannot connect to the backend. Is FastAPI running?");
      setStatus("Disconnected");
    }
  }

  async function controlSimulation(action) {
    try {
      const response = await fetch(`${API}/api/simulation/${action}`, { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.detail || "Simulation control failed");
      setError("");
      await fetchData();
    } catch (err) {
      setError(err.message || "Unable to control the simulation.");
    }
  }

  async function fetchNetwork() {
    try {
      const response = await fetch(`${API}/api/network`);
      if (!response.ok) throw new Error("Unable to load SUMO network");
      const data = await response.json();
      setNetwork(data);
    } catch (err) {
      console.error("Network loading error:", err);
    }
  }

  async function fetchAnalytics() {
    try {
      const response = await fetch(`${API}/api/analytics/traffic`);
      if (!response.ok) throw new Error("Unable to load traffic analytics");
      const data = await response.json();
      setAnalytics(data);
      setAnalyticsError("");
    } catch (err) {
      setAnalyticsError(err.message);
    }
  }

  async function fetchRoadMetrics() {
    try {
      setRoadsLoading(true);
      const response = await fetch(`${API}/api/analytics/roads`);
      if (!response.ok) throw new Error("Unable to load road congestion data");
      const data = await response.json();
      setRoadMetrics(data.roads ?? []);
      setRoadsError("");
    } catch (err) {
      setRoadsError(err.message || "Failed to load road metrics");
    } finally {
      setRoadsLoading(false);
    }
  }

  async function fetchSdnStatus() {
    try {
      const res = await fetch(`${API}/api/sdn/status`);
      if (!res.ok) return;
      const data = await res.json();
      setSdnEnabled(data.enabled);
      setSdnStatus(data);
    } catch (err) {
      console.debug("SDN status fetch failed:", err);
    }
  }

  async function toggleSdn() {
    const action = sdnEnabled ? "disable" : "enable";
    try {
      const res = await fetch(`${API}/api/sdn/${action}`, { method: "POST" });
      if (!res.ok) throw new Error("SDN toggle failed");
      await fetchSdnStatus();
    } catch (err) {
      setError(err.message);
    }
  }

  async function fetchQosAndHmm() {
    try {
      const selVid = selectedRef.current?.vehicle_id;
      const linksUrl = selVid
        ? `${API}/api/qos/links?limit=240&include_vehicle=${encodeURIComponent(selVid)}`
        : `${API}/api/qos/links?limit=240`;
      const [summaryRes, linksRes, routesRes, hmmRes, mobRes, verRes, dqnRes, flowRes] = await Promise.all([
        fetch(`${API}/api/qos/summary`),
        fetch(linksUrl),
        fetch(`${API}/api/qos/routes?limit=80`),
        fetch(`${API}/api/hmm/status`),
        fetch(`${API}/api/mobility/predictions?include_geo=true`),
        fetch(`${API}/api/twin/route-verification`),
        fetch(`${API}/api/dqn/status`),
        fetch(`${API}/api/sdn/flows`),
      ]);
      if (summaryRes.ok) setQosData(await summaryRes.json());
      if (linksRes.ok) setQosLinks((await linksRes.json()).links ?? []);
      if (routesRes.ok) setQosRoutes((await routesRes.json()).routes ?? []);
      if (hmmRes.ok) setHmmData(await hmmRes.json());
      if (mobRes.ok) setMobilityData(await mobRes.json());
      if (verRes.ok) setRouteVerification(await verRes.json());
      if (dqnRes.ok) setDqnData(await dqnRes.json());
      if (flowRes.ok) setSdnFlows(await flowRes.json());
    } catch (err) {
      console.debug("QoS/HMM poll failed:", err);
    }
  }

  async function trainDqn() {
    setTrainingDqn(true);
    setTrainNotice(null);
    try {
      const res = await fetch(`${API}/api/dqn/train`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "DQN training failed");
      await fetchQosAndHmm();
      const stab = data.eval_comparison?.sdvn_dqn_twin?.route_stability ?? "—";
      setTrainNotice({
        error: false,
        message: `DQN trained on ${data.replay_transitions} replay transitions — Held-out SDVN route stability: ${stab}.`,
      });
    } catch (err) {
      setTrainNotice({ error: true, message: err.message });
    } finally {
      setTrainingDqn(false);
    }
  }

  async function trainLstm() {
    setTrainingLstm(true);
    setTrainNotice(null);
    try {
      const res = await fetch(`${API}/api/mobility/train`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "LSTM training failed");
      await fetchQosAndHmm();
      const ade = data.eval_stats?.lstm_ade_m ?? "—";
      const gain = data.eval_stats?.ade_improvement_pct ?? "—";
      setTrainNotice({
        error: false,
        message: `LSTM trained on ${data.total_windows} windows — Test ADE: ${ade} m (${gain}% better than Constant-Velocity baseline).`,
      });
    } catch (err) {
      setTrainNotice({ error: true, message: err.message });
    } finally {
      setTrainingLstm(false);
    }
  }

  async function trainHmm() {
    setTrainingHmm(true);
    setTrainNotice(null);
    try {
      const res = await fetch(`${API}/api/hmm/train`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "HMM training failed");
      await fetchQosAndHmm();
      const acc = data.eval_stats?.t1_state_accuracy_pct ?? "—";
      const f1 = data.eval_stats?.risk_warning_f1 ?? "—";
      setTrainNotice({
        error: false,
        message: `HMM trained on ${data.total_sequences} link trajectories — t+1 state accuracy: ${acc}%, Risk warning F1: ${f1}.`,
      });
    } catch (err) {
      setTrainNotice({ error: true, message: err.message });
    } finally {
      setTrainingHmm(false);
    }
  }

  // ──── Polling ────
  const fetchersRef = useRef({});
  useEffect(() => {
    fetchersRef.current = {
      fetchScenario,
      fetchNetwork,
      fetchData,
      fetchAnalytics,
      fetchSdnStatus,
      fetchRoadMetrics,
      fetchQosAndHmm,
    };
  });

  useEffect(() => {
    const kick = setTimeout(() => {
      fetchersRef.current.fetchScenario?.();
      fetchersRef.current.fetchNetwork?.();
      fetchersRef.current.fetchData?.();
      fetchersRef.current.fetchAnalytics?.();
      fetchersRef.current.fetchSdnStatus?.();
    }, 0);

    const timer = setInterval(() => {
      fetchersRef.current.fetchData?.();
    }, vehiclePollInterval);
    const analyticsTimer = setInterval(() => {
      fetchersRef.current.fetchAnalytics?.();
    }, analyticsPollInterval);
    const sdnTimer = setInterval(() => {
      fetchersRef.current.fetchSdnStatus?.();
    }, 2000);

    return () => {
      clearTimeout(kick);
      clearInterval(timer);
      clearInterval(analyticsTimer);
      clearInterval(sdnTimer);
    };
  }, [vehiclePollInterval, analyticsPollInterval]);

  useEffect(() => {
    const kick = setTimeout(() => {
      fetchersRef.current.fetchRoadMetrics?.();
      fetchersRef.current.fetchQosAndHmm?.();
    }, 0);
    const interval = setInterval(() => {
      fetchersRef.current.fetchRoadMetrics?.();
      fetchersRef.current.fetchQosAndHmm?.();
    }, 1000);
    return () => {
      clearTimeout(kick);
      clearInterval(interval);
    };
  }, []);

  // ──── Real-Time WebSocket Twin Frame Stream (~6 Hz for smooth 3D Perspective Twin) ────
  useEffect(() => {
    let ws = null;
    let alive = true;
    let reconnectTimer = null;

    const connect = () => {
      if (!alive) return;
      try {
        ws = new WebSocket(WS_URL);
        ws.onmessage = (event) => {
          if (!alive) return;
          try {
            const msg = JSON.parse(event.data);
            if (msg.type !== "twin_frame") return;
            setStatus(msg.status);
            setSimulationTime(msg.simulation_time ?? 0);
            setTwinHealth(msg.twin_health ?? null);
            setRoadside(msg.roadside ?? null);
            setVehicles(msg.vehicles ?? []);
            setTrafficLights(msg.traffic_lights ?? []);
            setError("");
            if (msg.scenario && msg.scenario !== scenarioRef.current) {
              scenarioRef.current = msg.scenario;
              setScenario(msg.scenario);
              setScenarioName(msg.scenario_name || msg.scenario);
              fetchNetwork();
            }
          } catch (parseErr) {
            console.debug("WS frame parse error:", parseErr);
          }
        };
        ws.onclose = () => {
          if (alive) {
            reconnectTimer = setTimeout(connect, 1500);
          }
        };
        ws.onerror = () => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.close();
            } catch (closeErr) {
              console.debug("WS close error:", closeErr);
            }
          }
        };
      } catch (wsErr) {
        console.debug("WS connect error:", wsErr);
      }
    };

    // Defer initial connection by one tick so React StrictMode unmount cancels before handshake
    const connectTimer = setTimeout(connect, 0);
    return () => {
      alive = false;
      clearTimeout(connectTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.close();
          } catch (cleanupErr) {
            console.debug("WS cleanup close error:", cleanupErr);
          }
        } else if (ws.readyState === WebSocket.CONNECTING) {
          const closingWs = ws;
          closingWs.onopen = () => {
            try {
              closingWs.close();
            } catch (deferredErr) {
              console.debug("WS deferred close error:", deferredErr);
            }
          };
        }
      }
    };
  }, []);

  // ──── Derived values ────
  const stoppedVehicles = vehicles.filter((v) => v.speed < 0.5).length;
  const slowVehicles = vehicles.filter((v) => v.speed >= 0.5 && v.speed < 5).length;
  const movingVehicles = vehicles.filter((v) => v.speed >= 5).length;
  const stoppedPercentage = vehicles.length ? (stoppedVehicles / vehicles.length) * 100 : 0;
  const averageSpeed = vehicles.length
    ? vehicles.reduce((sum, v) => sum + (v.speed ?? 0), 0) / vehicles.length
    : 0;

  // ──── Page renderer ────
  function renderPage() {
    switch (activePage) {
      case "dashboard":
        return (
          <DashboardPage
            vehicles={vehicles}
            simulationTime={simulationTime}
            analytics={analytics}
            stoppedVehicles={stoppedVehicles}
            slowVehicles={slowVehicles}
            movingVehicles={movingVehicles}
            averageSpeed={averageSpeed}
            stoppedPercentage={stoppedPercentage}
            twinHealth={twinHealth}
            roadside={roadside}
            sdnEnabled={sdnEnabled}
            sdnStatus={sdnStatus}
            onToggleSdn={toggleSdn}
            onNavigate={setActivePage}
            theme={theme}
          />
        );
      case "map":
        return (
          <MapPage
            vehicles={vehicles}
            network={network}
            selected={selected}
            onSelect={setSelected}
            scenarioName={scenarioName}
            simulationTime={simulationTime}
            twinHealth={twinHealth}
            roadMetrics={roadMetrics}
            qosLinks={qosLinks}
            mobilityVehicles={mobilityData?.summary?.vehicles}
            mobilityGeoTrajectories={mobilityData?.geo_trajectories}
            sdnFlows={sdnFlows}
            trafficLights={trafficLights}
            apiUrl={API}
            theme={theme}
          />
        );
      case "analytics":
        return (
          <AnalyticsPage
            analytics={analytics}
            analyticsError={analyticsError}
            theme={theme}
          />
        );
      case "roads":
        return (
          <RoadsPage
            roadMetrics={roadMetrics}
            roadsLoading={roadsLoading}
            roadsError={roadsError}
          />
        );
      case "qos":
        return (
          <QosHmmPage
            qosData={qosData}
            qosLinks={qosLinks}
            qosRoutes={qosRoutes}
            hmmData={hmmData}
            mobilityData={mobilityData}
            routeVerification={routeVerification}
            dqnData={dqnData}
            sdnFlows={sdnFlows}
            onTrainHmm={trainHmm}
            trainingHmm={trainingHmm}
            onTrainLstm={trainLstm}
            trainingLstm={trainingLstm}
            onTrainDqn={trainDqn}
            trainingDqn={trainingDqn}
            trainNotice={trainNotice}
            apiUrl={API}
            theme={theme}
          />
        );
      case "sdn":
        return (
          <SdnControlPage
            status={status}
            sdnEnabled={sdnEnabled}
            sdnStatus={sdnStatus}
            onToggleSdn={toggleSdn}
            sdnFlows={sdnFlows}
            routeVerification={routeVerification}
            vehicles={vehicles}
            selected={selected}
            onSelect={setSelected}
            hmmData={hmmData}
            mobilityData={mobilityData}
            dqnData={dqnData}
            simulationTime={simulationTime}
            onNavigate={setActivePage}
            theme={theme}
          />
        );
      case "lab":
        return (
          <AdvancedLabPage
            apiUrl={API}
            sdnFlows={sdnFlows}
            theme={theme}
          />
        );
      case "vehicles":
        return (
          <VehiclesPage
            vehicles={vehicles}
            selected={selected}
            onSelect={setSelected}
            apiUrl={API}
            theme={theme}
            onNavigate={setActivePage}
          />
        );
      case "settings":
        return (
          <SettingsPage
            scenario={scenario}
            onChangeScenario={changeScenario}
            switchingScenario={switchingScenario}
            apiUrl={API}
            sdnEnabled={sdnEnabled}
            sdnStatus={sdnStatus}
            onToggleSdn={toggleSdn}
            vehiclePollInterval={vehiclePollInterval}
            onChangeVehiclePoll={(v) => setVehiclePollInterval(Number(v))}
            analyticsPollInterval={analyticsPollInterval}
            onChangeAnalyticsPoll={(v) => setAnalyticsPollInterval(Number(v))}
            theme={theme}
            onToggleTheme={toggleTheme}
          />
        );
      default:
        return null;
    }
  }

  return (
    <div className="app-shell">
      <Sidebar
        activePage={activePage}
        onNavigate={setActivePage}
        status={status}
      />

      <div className="main-layout">
        <Topbar
          activePage={activePage}
          scenario={scenario}
          switchingScenario={switchingScenario}
          onChangeScenario={changeScenario}
          simulationTime={simulationTime}
          onControl={controlSimulation}
          status={status}
          theme={theme}
          onToggleTheme={toggleTheme}
        />

        <main className="main-content">
          {error && (
            <div className="global-error-banner" role="alert">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="14" height="14">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              {error}
            </div>
          )}
          {renderPage()}
        </main>
      </div>
    </div>
  );
}
