/**
 * Real-time animated SDVN architectural flow canvas (SVG).
 * Visualizes: Vehicles -> RSUs -> Centralized SDVN Master Controller
 * (HMM | LSTM | Digital Twin Gate | DQN) -> Actuations -> Closed-Loop Feedback.
 */
export default function SdvnFlowCanvas({
  isLive,
  sdnEnabled,
  vehicles,
  uplinks,
  hmmSummary,
  mobilitySummary,
  routeVerification,
  dqnRouting,
  sdnFlows,
  sdnStatus,
  focusVehicleId,
  focusSelection,
  activeRsuFilter,
  onSelectVehicle,
  onSelectRsu,
  theme = "dark",
}) {
  const isLight = theme === "light";

  // Palette tuned for crisp contrast in both Dark and White themes
  const surface = isLight ? "#ffffff" : "#0c1628";
  const elevated = isLight ? "#f1f5f9" : "#111f35";
  const stroke = isLight ? "#cbd5e1" : "#1e3a5f";
  const textPri = isLight ? "#0f172a" : "#e8f0fe";
  const textSub = isLight ? "#475569" : "#8fa8c8";
  const textMute = isLight ? "#64748b" : "#4d6b8a";

  // Pick up to 6 active RSUs (prioritize busiest / alerted sectors)
  const displayRsus = [...(uplinks ?? [])]
    .sort(
      (a, b) =>
        (b.severe_road_count ?? 0) * 100 +
        (b.degraded_links ?? 0) * 2 +
        (b.vehicle_count ?? 0) -
        ((a.severe_road_count ?? 0) * 100 +
          (a.degraded_links ?? 0) * 2 +
          (a.vehicle_count ?? 0))
    )
    .slice(0, 6);

  // Build vehicle -> serving RSU map for connecting edges
  const vehToRsu = {};
  for (const u of uplinks ?? []) {
    for (const vid of u.vehicle_ids ?? []) {
      vehToRsu[String(vid)] = u.rsu_id;
    }
  }

  // Pick up to 6 vehicles ensuring focusVehicleId is always included
  const vehPool = [...(vehicles ?? [])];
  const focusVehObj = vehPool.find((v) => String(v.vehicle_id) === String(focusVehicleId));
  const others = vehPool.filter((v) => String(v.vehicle_id) !== String(focusVehicleId));
  const displayVehs = (focusVehObj ? [focusVehObj, ...others] : others).slice(0, 6);

  const W = 1140;
  const H = 376;

  // Vertical slot calculators
  const vehY = (i, n) => 66 + (n <= 1 ? 112 : (i * 224) / (n - 1));
  const rsuY = (i, n) => 66 + (n <= 1 ? 112 : (i * 224) / (n - 1));

  const rsuPosMap = {};
  displayRsus.forEach((u, i) => {
    rsuPosMap[u.rsu_id] = { x: 280, y: rsuY(i, displayRsus.length) };
  });

  // Central SDVN Master Controller coordinates
  const brain = { x: 422, y: 40, w: 300, h: 274 };
  const brainInX = brain.x;
  const brainOutX = brain.x + brain.w;

  // 4 actuation output boxes
  const actuators = [
    {
      id: "openflow",
      label: "OpenFlow 1.3 Rules",
      value: `${sdnFlows?.active_flows ?? sdnStatus?.active_flows ?? 0} flows`,
      sub: sdnEnabled ? "DQN+TwinGate" : "Baseline-ETX",
      color: "#a855f7",
      y: 52,
    },
    {
      id: "detour",
      label: "Vehicle Detours",
      value: `${sdnStatus?.vehicle_reroute_count ?? 0} rerouted`,
      sub: "Bypass RSU jams",
      color: "#06b6d4",
      y: 120,
    },
    {
      id: "signals",
      label: "Signal Green-Wave",
      value: `${sdnStatus?.signal_override_count ?? 0} active TLS`,
      sub: "Extend / early switch",
      color: "#22c55e",
      y: 188,
    },
    {
      id: "speed",
      label: "Speed Harmonization",
      value: `${sdnStatus?.override_count ?? 0} edges`,
      sub: "RSU congestion caps",
      color: "#f59e0b",
      y: 256,
    },
  ];

  // Live packet animation classes
  const v2iCls = isLive ? "sdvn-wire-anim" : "sdvn-wire-paused";
  const upCls = isLive ? "sdvn-wire-anim--fast" : "sdvn-wire-paused";
  const cmdCls = isLive && sdnEnabled ? "sdvn-wire-anim--fast" : "sdvn-wire-paused";
  const fbCls = isLive && sdnEnabled ? "sdvn-wire-anim--feedback" : "sdvn-wire-paused";

  const focusPathText = focusSelection?.selected_path?.length
    ? focusSelection.selected_path.join(" → ")
    : "Waiting for path…";

  return (
    <div className="sdvn-canvas-wrap">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="sdvn-flow-svg"
        role="img"
        aria-label="Real-time SDVN architecture flow from vehicles through RSUs and AI models to OpenFlow and traffic actuation"
      >
        <defs>
          <linearGradient id="sdvnBrainBorder" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#06b6d4" />
            <stop offset="50%" stopColor="#3b82f6" />
            <stop offset="100%" stopColor="#a855f7" />
          </linearGradient>
          <linearGradient id="sdvnBrainBg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={isLight ? "#eff6ff" : "#0e1d36"} />
            <stop offset="100%" stopColor={isLight ? "#f5f3ff" : "#0b1426"} />
          </linearGradient>
          <filter id="sdvnGlow" x="-25%" y="-25%" width="150%" height="150%">
            <feGaussianBlur stdDeviation="3" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Column Headers */}
        <text x="86" y="22" textAnchor="middle" fill={textMute} fontSize="10" fontWeight="700" letterSpacing="1">
          1. VEHICLES (V2I)
        </text>
        <text x="280" y="22" textAnchor="middle" fill={textMute} fontSize="10" fontWeight="700" letterSpacing="1">
          2. RSU EDGE (350m)
        </text>
        <text x={brain.x + brain.w / 2} y="22" textAnchor="middle" fill="#3b82f6" fontSize="10" fontWeight="800" letterSpacing="1.2">
          3. MAIN SDVN CONTROLLER + AI BRAIN
        </text>
        <text x="875" y="22" textAnchor="middle" fill={textMute} fontSize="10" fontWeight="700" letterSpacing="1">
          4. ACTUATIONS
        </text>
        <text x="1055" y="22" textAnchor="middle" fill={textMute} fontSize="10" fontWeight="700" letterSpacing="1">
          5. VEHICLE PATH
        </text>

        {/* ── Wires: Vehicles -> RSUs ── */}
        {displayVehs.map((v, idx) => {
          const y1 = vehY(idx, displayVehs.length);
          const targetRsuId = vehToRsu[String(v.vehicle_id)];
          const rsuPt = rsuPosMap[targetRsuId] ?? (displayRsus.length ? rsuPosMap[displayRsus[idx % displayRsus.length].rsu_id] : null);
          if (!rsuPt) return null;
          const isFocus = String(v.vehicle_id) === String(focusVehicleId);
          return (
            <path
              key={`vw-${v.vehicle_id}`}
              d={`M 148 ${y1} C 185 ${y1}, 190 ${rsuPt.y}, 216 ${rsuPt.y}`}
              fill="none"
              stroke={isFocus ? "#06b6d4" : "#38bdf8"}
              strokeWidth={isFocus ? 2.4 : 1.3}
              strokeOpacity={isFocus ? 0.95 : 0.48}
              className={v2iCls}
            />
          );
        })}

        {/* ── Wires: RSUs -> Main SDVN Controller ── */}
        {displayRsus.map((u, idx) => {
          const y1 = rsuY(idx, displayRsus.length);
          const targetY = 92 + (idx * 170) / Math.max(displayRsus.length - 1, 1);
          const severe = (u.severe_road_count ?? 0) > 0;
          const degraded = (u.degraded_links ?? 0) > 0;
          const wireColor = severe ? "#ef4444" : degraded ? "#f59e0b" : "#22c55e";
          return (
            <path
              key={`uw-${u.rsu_id}`}
              d={`M 344 ${y1} C 382 ${y1}, 386 ${targetY}, ${brainInX} ${targetY}`}
              fill="none"
              stroke={u.vehicle_count > 0 ? wireColor : textMute}
              strokeWidth={severe ? 2.2 : 1.5}
              strokeOpacity={u.vehicle_count > 0 ? 0.85 : 0.28}
              className={u.vehicle_count > 0 ? upCls : "sdvn-wire-paused"}
            />
          );
        })}

        {/* ── Wires: Controller -> Actuators ── */}
        {actuators.map((act) => {
          const cy = act.y + 24;
          const srcY = Math.max(brain.y + 58, Math.min(brain.y + brain.h - 32, cy));
          return (
            <path
              key={`aw-${act.id}`}
              d={`M ${brainOutX} ${srcY} C ${brainOutX + 36} ${srcY}, 758 ${cy}, 790 ${cy}`}
              fill="none"
              stroke={act.color}
              strokeWidth={sdnEnabled ? 2.0 : 1.1}
              strokeOpacity={sdnEnabled ? 0.88 : 0.35}
              className={cmdCls}
            />
          );
        })}

        {/* ── Wires: Actuators -> Live Vehicle Path Card ── */}
        {actuators.slice(0, 2).map((act) => (
          <path
            key={`pw-${act.id}`}
            d={`M 960 ${act.y + 24} C 978 ${act.y + 24}, 976 175, 988 175`}
            fill="none"
            stroke={act.color}
            strokeWidth="1.6"
            strokeOpacity={sdnEnabled ? 0.85 : 0.3}
            className={cmdCls}
          />
        ))}

        {/* ── Closed-Loop Feedback Return Arc (Actuation -> Vehicles) ── */}
        <path
          d="M 875 304 L 875 344 Q 875 354 865 354 L 96 354 Q 86 354 86 344 L 86 306"
          fill="none"
          stroke={sdnEnabled ? "#a855f7" : textMute}
          strokeWidth={sdnEnabled ? 1.8 : 1.1}
          strokeOpacity={sdnEnabled ? 0.72 : 0.3}
          className={fbCls}
        />
        <polygon
          points="86,298 81,308 91,308"
          fill={sdnEnabled ? "#a855f7" : textMute}
        />
        <rect
          x="398"
          y="343"
          width="344"
          height="22"
          rx="11"
          fill={surface}
          stroke={sdnEnabled ? "rgba(168,85,247,0.45)" : stroke}
          strokeWidth="1"
        />
        <text x="570" y="357.5" textAnchor="middle" fill={sdnEnabled ? "#a855f7" : textSub} fontSize="10" fontWeight="700" letterSpacing="0.4">
          {sdnEnabled
            ? "CLOSED-LOOP FEEDBACK → TRAF-SIM & VEHICLES UPDATED"
            : "MONITOR-ONLY MODE · ENABLE SDVN TO ACTUATE"}
        </text>

        {/* ── Column 1: Vehicle Nodes ── */}
        {displayVehs.length === 0 ? (
          <g>
            <rect x="24" y="148" width="124" height="58" rx="10" fill={surface} stroke={stroke} strokeDasharray="4 4" />
            <text x="86" y="174" textAnchor="middle" fill={textMute} fontSize="11" fontWeight="600">No vehicles</text>
            <text x="86" y="191" textAnchor="middle" fill={textMute} fontSize="9.5">Start simulation</text>
          </g>
        ) : (
          displayVehs.map((v, idx) => {
            const y = vehY(idx, displayVehs.length);
            const isFocus = String(v.vehicle_id) === String(focusVehicleId);
            const spdCol = v.speed < 0.5 ? "#ef4444" : v.speed < 5 ? "#f59e0b" : "#22c55e";
            return (
              <g
                key={`vn-${v.vehicle_id}`}
                className="sdvn-node-click"
                onClick={() => onSelectVehicle?.(v)}
              >
                <rect
                  x="24"
                  y={y - 17}
                  width="124"
                  height="34"
                  rx="8"
                  fill={isFocus ? (isLight ? "#ecfeff" : "#082f49") : surface}
                  stroke={isFocus ? "#06b6d4" : stroke}
                  strokeWidth={isFocus ? 2 : 1.1}
                />
                <circle cx="38" cy={y} r="4.5" fill={spdCol} />
                <text x="49" y={y - 2} fill={textPri} fontSize="10.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">
                  {String(v.vehicle_id).slice(0, 10)}
                </text>
                <text x="49" y={y + 10.5} fill={textSub} fontSize="9" fontFamily="JetBrains Mono, monospace">
                  {Number(v.speed ?? 0).toFixed(1)} m/s · {(v.vehicle_type ?? "car").toUpperCase()}
                </text>
              </g>
            );
          })
        )}

        {/* ── Column 2: RSU Nodes ── */}
        {displayRsus.map((u, idx) => {
          const y = rsuY(idx, displayRsus.length);
          const severe = (u.severe_road_count ?? 0) > 0;
          const degraded = (u.degraded_links ?? 0) > 0;
          const statusCol = severe ? "#ef4444" : degraded ? "#f59e0b" : u.vehicle_count > 0 ? "#22c55e" : textMute;
          const isActive = activeRsuFilter === u.rsu_id;
          return (
            <g
              key={`rn-${u.rsu_id}`}
              className="sdvn-node-click"
              onClick={() => onSelectRsu?.(u.rsu_id)}
            >
              <rect
                x="216"
                y={y - 18}
                width="128"
                height="36"
                rx="8"
                fill={isActive ? (isLight ? "#eff6ff" : "#172554") : surface}
                stroke={isActive ? "#3b82f6" : severe ? "#ef4444" : stroke}
                strokeWidth={isActive ? 2 : 1.2}
              />
              <circle cx="230" cy={y} r="4.5" fill={statusCol} />
              <text x="241" y={y - 2} fill={isLight ? "#0369a1" : "#38bdf8"} fontSize="10.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">
                {u.rsu_id}
              </text>
              <text x="241" y={y + 10.5} fill={textSub} fontSize="9" fontFamily="JetBrains Mono, monospace">
                {u.vehicle_count} veh · {u.degraded_links ?? 0} risk
              </text>
            </g>
          );
        })}

        {/* ── Column 3: Main SDVN Controller Brain ── */}
        <g>
          <rect
            x={brain.x}
            y={brain.y}
            width={brain.w}
            height={brain.h}
            rx="16"
            fill="url(#sdvnBrainBg)"
            stroke="url(#sdvnBrainBorder)"
            strokeWidth="2.2"
            filter={isLive ? "url(#sdvnGlow)" : undefined}
            className={isLive ? "sdvn-brain-glow" : ""}
          />
          <text
            x={brain.x + brain.w / 2}
            y={brain.y + 22}
            textAnchor="middle"
            fill={textPri}
            fontSize="11.5"
            fontWeight="800"
            letterSpacing="0.6"
          >
            SDVN MASTER CONTROLLER
          </text>
          <text
            x={brain.x + brain.w / 2}
            y={brain.y + 36}
            textAnchor="middle"
            fill={textSub}
            fontSize="9.2"
            fontFamily="JetBrains Mono, monospace"
          >
            {(sdnStatus?.rsu_uplink_stats?.packets_sent ?? 0)} uplinks · {sdnStatus?.rsu_uplink_stats?.total_kb ?? 0} KB
          </text>

          {/* HMM Sub-Block */}
          <rect x={brain.x + 16} y={brain.y + 48} width="128" height="72" rx="10" fill={elevated} stroke="#22c55e" strokeWidth="1.2" />
          <text x={brain.x + 26} y={brain.y + 66} fill="#22c55e" fontSize="9.5" fontWeight="800">HMM MODEL</text>
          <text x={brain.x + 26} y={brain.y + 82} fill={textPri} fontSize="12" fontWeight="700" fontFamily="JetBrains Mono, monospace">
            {hmmSummary?.tracked_links ?? 0} links
          </text>
          <text x={brain.x + 26} y={brain.y + 98} fill={textSub} fontSize="9">
            t+3s risk: {hmmSummary?.predicted_at_risk_3s ?? 0}
          </text>
          <text x={brain.x + 26} y={brain.y + 111} fill="#ef4444" fontSize="9">
            t+5s break: {hmmSummary?.predicted_break_5s ?? 0}
          </text>

          {/* LSTM Sub-Block */}
          <rect x={brain.x + 156} y={brain.y + 48} width="128" height="72" rx="10" fill={elevated} stroke="#06b6d4" strokeWidth="1.2" />
          <text x={brain.x + 166} y={brain.y + 66} fill="#06b6d4" fontSize="9.5" fontWeight="800">LSTM MODEL</text>
          <text x={brain.x + 166} y={brain.y + 82} fill={textPri} fontSize="12" fontWeight="700" fontFamily="JetBrains Mono, monospace">
            {mobilitySummary?.tracked_vehicles ?? 0} cars
          </text>
          <text x={brain.x + 166} y={brain.y + 98} fill={textSub} fontSize="9">
            t+5s avg travel:
          </text>
          <text x={brain.x + 166} y={brain.y + 111} fill="#06b6d4" fontSize="9" fontWeight="700" fontFamily="JetBrains Mono, monospace">
            {mobilitySummary?.avg_predicted_5s_travel_m ?? 0} m
          </text>

          {/* Internal arrows HMM/LSTM -> Twin Gate */}
          <line x1={brain.x + 80} y1={brain.y + 120} x2={brain.x + 110} y2={brain.y + 140} stroke="#22c55e" strokeWidth="1.6" className={v2iCls} />
          <line x1={brain.x + 220} y1={brain.y + 120} x2={brain.x + 190} y2={brain.y + 140} stroke="#06b6d4" strokeWidth="1.6" className={v2iCls} />

          {/* Digital Twin Gate */}
          <rect x={brain.x + 22} y={brain.y + 140} width="256" height="50" rx="10" fill={elevated} stroke="#3b82f6" strokeWidth="1.3" />
          <text x={brain.x + 34} y={brain.y + 158} fill="#3b82f6" fontSize="9.5" fontWeight="800">
            DIGITAL TWIN VERIFICATION GATE (t+1..3s)
          </text>
          <text x={brain.x + 34} y={brain.y + 176} fill={textPri} fontSize="10.5" fontFamily="JetBrains Mono, monospace" fontWeight="700">
            {routeVerification?.verified_count ?? 0} OK · {routeVerification?.rejected_count ?? 0} REJ · {routeVerification?.baseline_failures_caught ?? 0} caught
          </text>

          {/* Internal arrow Twin -> DQN */}
          <line x1={brain.x + 150} y1={brain.y + 190} x2={brain.x + 150} y2={brain.y + 206} stroke="#a855f7" strokeWidth="1.8" className={cmdCls} />

          {/* DQN Decision Core */}
          <rect x={brain.x + 22} y={brain.y + 206} width="256" height="52" rx="10" fill={isLight ? "#faf5ff" : "#1e1038"} stroke="#a855f7" strokeWidth="1.5" />
          <text x={brain.x + 34} y={brain.y + 224} fill="#a855f7" fontSize="9.5" fontWeight="800">
            DQN ROUTE SELECTOR (POLICY)
          </text>
          <text x={brain.x + 34} y={brain.y + 243} fill={textPri} fontSize="10.5" fontFamily="JetBrains Mono, monospace" fontWeight="700">
            Q={Number(dqnRouting?.avg_q_value ?? 0).toFixed(3)} · {dqnRouting?.dqn_reroutes ?? 0} reroutes · {sdnEnabled ? "ACTIVE" : "OFF"}
          </text>
        </g>

        {/* ── Column 4: Actuation Boxes ── */}
        {actuators.map((act) => (
          <g key={`ab-${act.id}`}>
            <rect
              x="790"
              y={act.y}
              width="170"
              height="48"
              rx="10"
              fill={surface}
              stroke={sdnEnabled ? act.color : stroke}
              strokeWidth={sdnEnabled ? 1.5 : 1.1}
            />
            <rect x="790" y={act.y} width="5" height="48" rx="2.5" fill={act.color} />
            <text x="804" y={act.y + 17} fill={textSub} fontSize="9.3" fontWeight="700">
              {act.label}
            </text>
            <text x="804" y={act.y + 33} fill={textPri} fontSize="12" fontWeight="800" fontFamily="JetBrains Mono, monospace">
              {act.value}
            </text>
            <text x="952" y={act.y + 33} textAnchor="end" fill={textMute} fontSize="8.5">
              {act.sub}
            </text>
          </g>
        ))}

        {/* ── Column 5: Focused Vehicle Path Card ── */}
        <g>
          <rect
            x="988"
            y="84"
            width="138"
            height="182"
            rx="12"
            fill={isLight ? "#f0f9ff" : "#0b1e34"}
            stroke="#06b6d4"
            strokeWidth="1.6"
          />
          <text x="1057" y="106" textAnchor="middle" fill="#06b6d4" fontSize="9.5" fontWeight="800">
            ASSIGNED PATH
          </text>
          <text x="1057" y="128" textAnchor="middle" fill={textPri} fontSize="13" fontWeight="800" fontFamily="JetBrains Mono, monospace">
            {focusVehicleId ? `veh ${focusVehicleId}` : "—"}
          </text>
          <line x1="1002" y1="140" x2="1112" y2="140" stroke={stroke} strokeWidth="1" />
          <text x="1057" y="160" textAnchor="middle" fill={textSub} fontSize="9">
            {focusSelection?.selection_policy ?? "DQN+TwinGate"}
          </text>
          <text x="1057" y="179" textAnchor="middle" fill="#22c55e" fontSize="9.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">
            {focusPathText.slice(0, 20)}
          </text>
          {focusPathText.length > 20 && (
            <text x="1057" y="193" textAnchor="middle" fill="#22c55e" fontSize="9" fontWeight="700" fontFamily="JetBrains Mono, monospace">
              {focusPathText.slice(20, 40)}
            </text>
          )}
          <line x1="1002" y1="208" x2="1112" y2="208" stroke={stroke} strokeWidth="1" />
          <text x="1057" y="226" textAnchor="middle" fill={textSub} fontSize="9">
            PDR: {focusSelection ? `${(focusSelection.sim_pdr * 100).toFixed(0)}%` : "—"} · ETX: {focusSelection ? focusSelection.sim_etx : "—"}
          </text>
          <text x="1057" y="242" textAnchor="middle" fill="#a855f7" fontSize="9.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">
            Q: {focusSelection ? Number(focusSelection.q_value ?? 0).toFixed(2) : "—"}
          </text>
          <text x="1057" y="256" textAnchor="middle" fill={focusSelection?.twin_status === "VERIFIED" ? "#22c55e" : "#f59e0b"} fontSize="8.5" fontWeight="800">
            {focusSelection?.twin_status ?? "SCANNING"}
          </text>
        </g>
      </svg>
    </div>
  );
}
