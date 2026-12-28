"""
SDVN Digital Twin Backend
Connects SUMO to Python using TraCI and exposes a REST API.
"""
import sumolib
import asyncio
import csv
import json
import math
import os
import shutil
import threading
import time
from collections import defaultdict, deque

from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import traci

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

try:
    from src.qos_pipeline import QoSPipeline, rotate_csv_if_needed, save_link_qos_history
    from src.hmm_predictor import (
        LinkHMMTracker,
        LinkQualityHMM,
        STATE_NAMES as HMM_STATE_NAMES,
        train_and_save_hmm,
    )
    from src.lstm_mobility import (
        LSTMMobilityPredictor,
        VehicleMobilityTracker,
        train_and_save_lstm,
    )
    from src.twin_verifier import TwinRouteVerifier
    from src.dqn_router import DQNRouteSelector, train_and_benchmark_dqn
    from src.sdn_controller import SDNFlowController
    from src.security_monitor import ZeroTrustBeaconMonitor
    from src.scalability_profiler import ScalabilityProfiler
    from src.shadow_replay import run_shadow_replay_gate
except ImportError:
    from qos_pipeline import QoSPipeline, rotate_csv_if_needed, save_link_qos_history
    from hmm_predictor import (
        LinkHMMTracker,
        LinkQualityHMM,
        STATE_NAMES as HMM_STATE_NAMES,
        train_and_save_hmm,
    )
    from lstm_mobility import (
        LSTMMobilityPredictor,
        VehicleMobilityTracker,
        train_and_save_lstm,
    )
    from twin_verifier import TwinRouteVerifier
    from dqn_router import DQNRouteSelector, train_and_benchmark_dqn
    from sdn_controller import SDNFlowController
    from security_monitor import ZeroTrustBeaconMonitor
    from scalability_profiler import ScalabilityProfiler
    from shadow_replay import run_shadow_replay_gate


# --------------------------------------------------
# 1. PROJECT CONFIGURATION
# --------------------------------------------------

PROJECT_DIR = Path(__file__).resolve().parent.parent

SIMULATION_DIR = PROJECT_DIR / "simulation"
CONFIG_FILE = SIMULATION_DIR / "simulation.sumocfg"

# Available SUMO scenarios. Smart City Digital Twin is the default.
SCENARIOS = {
    "city": {
        "name": "Smart City Digital Twin (Bengaluru Metro)",
        "directory": PROJECT_DIR / "simulation_city",
        "config": PROJECT_DIR / "simulation_city" / "city.sumocfg",
        "network": PROJECT_DIR / "simulation_city" / "city.net.xml",
        "buildings": PROJECT_DIR / "simulation_city" / "city_buildings.json",
    },
    "grid": {
        "name": "Grid Simulation",
        "directory": PROJECT_DIR / "simulation",
        "config": PROJECT_DIR / "simulation" / "simulation.sumocfg",
        "network": PROJECT_DIR / "simulation" / "network.net.xml",
    },
    "bengaluru": {
        "name": "Bengaluru OpenStreetMap",
        "directory": PROJECT_DIR / "2026-10-14-08-28-44",
        "config": PROJECT_DIR / "2026-10-14-08-28-44" / "osm.sumocfg",
        "network": PROJECT_DIR / "2026-10-14-08-28-44" / "osm.net.xml.gz",
    },
}

active_scenario = "city"

DATA_DIR = PROJECT_DIR / "data"
MODELS_DIR = PROJECT_DIR / "models"
RESULTS_DIR = PROJECT_DIR / "results"
CSV_FILE = DATA_DIR / "vehicle_data.csv"
LINK_QOS_CSV_FILE = DATA_DIR / "link_qos_data.csv"
VEHICLE_CSV_MAX_BYTES = 20 * 1024 * 1024
VEHICLE_CSV_KEEP_BYTES = 10 * 1024 * 1024
HMM_MODEL_FILE = MODELS_DIR / "hmm_link_model.json"
LSTM_MODEL_FILE = MODELS_DIR / "lstm_mobility_model.json"
DQN_MODEL_FILE = MODELS_DIR / "dqn_router_model.json"
BENCHMARK_FILE = RESULTS_DIR / "sdvn_benchmark.json"
SCALABILITY_BENCHMARK_FILE = RESULTS_DIR / "scalability_benchmark.json"
SHADOW_GATE_FILE = RESULTS_DIR / "shadow_replay_gate.json"
SNAPSHOT_HISTORY_LIMIT = 120
RSU_COUNT = 10
RSU_COVERAGE_RADIUS_METERS = 350.0

DATA_DIR.mkdir(parents=True, exist_ok=True)
MODELS_DIR.mkdir(parents=True, exist_ok=True)
RESULTS_DIR.mkdir(parents=True, exist_ok=True)

SUMO_HOME = os.environ.get("SUMO_HOME")

if SUMO_HOME:
    SUMO_HOME_PATH = Path(SUMO_HOME)
else:
    SUMO_HOME_PATH = None

# Locate SUMO without assuming its executable is inside SUMO_HOME/bin.
sumo_binary = shutil.which("sumo")

if not sumo_binary and SUMO_HOME_PATH:
    candidate = (
        SUMO_HOME_PATH.parent.parent
        / "bin"
        / "sumo"
    )

    if candidate.is_file():
        sumo_binary = str(candidate)

if not sumo_binary:
    raise RuntimeError(
        "SUMO executable not found. Activate your environment "
        "using source activate_sumo.sh and verify that sumo is available."
    )

for scenario_id, scenario in SCENARIOS.items():
    if not scenario["config"].is_file():
        raise RuntimeError(
            f"SUMO configuration for {scenario_id!r} not found: "
            f"{scenario['config']}"
        )
    if not scenario["network"].is_file():
        raise RuntimeError(
            f"SUMO network for {scenario_id!r} not found: "
            f"{scenario['network']}"
        )


# --------------------------------------------------
# 2. FASTAPI APPLICATION
# --------------------------------------------------

app = FastAPI(
    title="SDVN Digital Twin API",
    description=(
        "Backend for monitoring simulated vehicles "
        "in a Software Defined Vehicular Network."
    ),
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://localhost:5173",
        "http://127.0.0.1:3000",
        "http://127.0.0.1:5173",
    ],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


# --------------------------------------------------
# 3. DIGITAL TWIN STATE
# --------------------------------------------------

_net_cache: dict = {}
_tls_layout_cache: dict = {}
_last_ml_sim_time: float = -10.0


def get_sumo_net(scenario_id: str):
    """Return a cached sumolib Net object for the given scenario."""
    if scenario_id not in _net_cache:
        _net_cache[scenario_id] = sumolib.net.readNet(str(SCENARIOS[scenario_id]["network"]))
    return _net_cache[scenario_id]


def get_traffic_light_layout(scenario_id: str) -> list:
    """Return cached (tls_id, x, y) centers for all traffic light junctions in scenario."""
    if scenario_id not in _tls_layout_cache:
        net = get_sumo_net(scenario_id)
        layout = []
        for tls in net.getTrafficLights():
            tid = tls.getID()
            try:
                node = net.getNode(tid)
                x, y = node.getCoord()
            except Exception:
                conns = tls.getConnections()
                if not conns:
                    continue
                lane_in = conns[0][0]
                x, y = lane_in.getShape()[-1]
            layout.append({"tls_id": tid, "x": round(float(x), 2), "y": round(float(y), 2)})
        _tls_layout_cache[scenario_id] = layout
    return _tls_layout_cache[scenario_id]

state_lock = threading.RLock()

stop_event = threading.Event()
run_event = threading.Event()

simulation_thread = None

# --------------------------------------------------
# SDN CONTROL PLANE STATE
# --------------------------------------------------

# When True the SDN controller runs each simulation step and issues
# TraCI commands to manage speed limits and routing decisions.
sdn_enabled = False

# Per-road max-speed overrides issued by the SDN controller (m/s).
# Key: road_id  Value: speed cap applied via traci.edge.setMaxSpeed
sdn_overrides: dict = {}

# Adaptive green-wave traffic signal overrides (tls_id -> metadata & cooldown sim_time).
sdn_signal_overrides: dict = {}
sdn_signal_cooldowns: dict = {}

# Proactive RSU-driven vehicle detour rerouting & RSU->SDVN uplink packet telemetry.
sdn_vehicle_reroute_cooldowns: dict = {}
sdn_vehicle_reroutes_total: int = 0
rsu_uplink_stats: dict = {"packets_sent": 0, "total_bytes": 0, "packet_seq": 0}
pending_vehicle_reroutes: deque = deque(maxlen=40)

# Log of the last SDN decisions for the dashboard.
SDN_LOG_LIMIT = 100
sdn_log: deque = deque(maxlen=SDN_LOG_LIMIT)

# SDN tuning constants
SDN_HEAVY_SPEED_CAP   = 5.0   # m/s – applied on heavy/gridlock roads
SDN_MODERATE_SPEED_CAP = 10.0 # m/s – applied on moderate roads
SDN_FREE_SPEED_RESTORE = 50.0 / 3.6  # ~13.9 m/s – restore when clear

# Step-1 & Step-2 Engines: QoS Data Pipeline + HMM Link-Quality Predictor
qos_pipeline = QoSPipeline()
if HMM_MODEL_FILE.is_file():
    try:
        _initial_hmm = LinkQualityHMM.load(HMM_MODEL_FILE)
    except Exception:
        _initial_hmm = LinkQualityHMM()
else:
    _initial_hmm = LinkQualityHMM()
hmm_tracker = LinkHMMTracker(model=_initial_hmm)

# Step-3 Engine: LSTM Vehicle Mobility Predictor
if LSTM_MODEL_FILE.is_file():
    try:
        _initial_lstm = LSTMMobilityPredictor.load(LSTM_MODEL_FILE)
    except Exception:
        _initial_lstm = LSTMMobilityPredictor()
else:
    _initial_lstm = LSTMMobilityPredictor()
mobility_tracker = VehicleMobilityTracker(model=_initial_lstm)

# Step-4 Engine: Digital-Twin Candidate-Route Simulation & Verification Gate
twin_verifier = TwinRouteVerifier()
twin_verifier_totals = {
    "candidates_simulated": 0,
    "baseline_failures_caught": 0,
    "reroutes_triggered": 0,
}

# Step-5A & Step-5B Engines: DQN Route Selector + OpenFlow SDN Flow Controller
if DQN_MODEL_FILE.is_file():
    try:
        dqn_router = DQNRouteSelector.load(DQN_MODEL_FILE)
    except Exception:
        dqn_router = DQNRouteSelector()
else:
    dqn_router = DQNRouteSelector()
sdn_flow_controller = SDNFlowController()
security_monitor = ZeroTrustBeaconMonitor()
scalability_profiler = ScalabilityProfiler(window=120)

DEFAULT_DQN_ROUTING = {
    "vehicles_routed": 0,
    "dqn_reroutes": 0,
    "avg_q_value": 0.0,
    "dqn_avg_pdr": 0.0,
    "dqn_avg_etx": 0.0,
    "dqn_avg_delay_ms": 0.0,
    "dqn_avg_stability": 0.0,
    "selections": [],
}

DEFAULT_ROUTE_VERIFICATION = {
    "vehicles_evaluated": 0,
    "candidates_simulated": 0,
    "verified_count": 0,
    "rejected_count": 0,
    "baseline_failures_caught": 0,
    "reroutes_triggered": 0,
    "comparison": {
        "baseline_sim_pdr": 0.0,
        "verified_sim_pdr": 0.0,
        "pdr_gain_pct": 0.0,
        "baseline_sim_etx": 0.0,
        "verified_sim_etx": 0.0,
        "baseline_sim_delay_ms": 0.0,
        "verified_sim_delay_ms": 0.0,
        "baseline_sim_stability": 0.0,
        "verified_sim_stability": 0.0,
    },
    "decisions": [],
}

DEFAULT_QOS_SUMMARY = {
    "simulation_time": 0.0,
    "total_links": 0,
    "v2v_links": 0,
    "v2i_links": 0,
    "routed_vehicles": 0,
    "total_vehicles": 0,
    "rsu_reachability_pct": 0.0,
    "avg_hops": 0.0,
    "etx": 0.0,
    "delay_ms": 0.0,
    "jitter_ms": 0.0,
    "packet_loss_pct": 0.0,
    "throughput_mbps": 0.0,
    "pdr": 0.0,
    "route_stability": 0.0,
    "avg_link_snr_db": 0.0,
    "avg_link_let_s": 0.0,
}

DEFAULT_HMM_SUMMARY = {
    "model_trained": _initial_hmm.trained,
    "tracked_links": 0,
    "state_counts": {name: 0 for name in HMM_STATE_NAMES},
    "predicted_at_risk_3s": 0,
    "predicted_break_5s": 0,
    "at_risk_links": [],
}

DEFAULT_MOBILITY_SUMMARY = {
    "model_trained": _initial_lstm.trained,
    "window_size": _initial_lstm.window_size,
    "horizon_steps": _initial_lstm.horizon,
    "tracked_vehicles": 0,
    "avg_predicted_5s_travel_m": 0.0,
    "vehicles": [],
}

twin = {
    "status": "stopped",
    "simulation_time": 0.0,
    "vehicle_count": 0,
    "vehicles": {},
    "roads": [],
    "roadside_units": [],
    "roadside_summary": {
        "unit_count": 0,
        "online_units": 0,
        "observed_vehicle_count": 0,
        "coverage_percent": 0.0,
    },
    "links": [],
    "routes": [],
    "traffic_lights": [],
    "rsu_uplinks": [],
    "qos_summary": dict(DEFAULT_QOS_SUMMARY),
    "hmm_summary": dict(DEFAULT_HMM_SUMMARY),
    "mobility_predictions": {},
    "mobility_summary": dict(DEFAULT_MOBILITY_SUMMARY),
    "route_verification": dict(DEFAULT_ROUTE_VERIFICATION),
    "dqn_routing": dict(DEFAULT_DQN_ROUTING),
    "sdn_flows": sdn_flow_controller.get_state(),
    "security_summary": security_monitor.get_summary(),
    "version": 0,
    "last_snapshot_at": None,
    "last_sync_at": None,
    "started_at": None,
    "last_updated": None,
    "error": None,
}

# A bounded timeline makes the twin inspectable without turning live telemetry
# into an unbounded in-memory data store. CSV remains the full run history.
snapshot_history = deque(maxlen=SNAPSHOT_HISTORY_LIMIT)
qos_history = deque(maxlen=SNAPSHOT_HISTORY_LIMIT)


def get_twin_health(now=None):
    """Build an honest health view from the latest synchronized snapshot."""
    now = now or datetime.now(timezone.utc)
    last_snapshot_at = twin.get("last_snapshot_at")
    age_ms = None

    if last_snapshot_at:
        try:
            age_ms = max(
                0,
                round((now - datetime.fromisoformat(last_snapshot_at)).total_seconds() * 1000),
            )
        except ValueError:
            pass

    status = twin["status"]
    if status == "error":
        level, message = "error", "SUMO or TraCI reported an error."
    elif status == "running" and age_ms is None:
        level, message = "starting", "Waiting for the first SUMO observation."
    elif status == "running" and age_ms is not None and age_ms > 3000:
        level, message = "stale", "The latest twin snapshot is over 3 seconds old."
    elif status == "running":
        level, message = "healthy", "Twin state is synchronized from the latest SUMO step."
    elif status == "paused":
        level, message = "paused", "Twin state is intentionally frozen while SUMO is paused."
    else:
        level, message = "offline", "Start the simulation to synchronize the twin."

    return {
        "level": level,
        "message": message,
        "snapshot_age_ms": age_ms,
        "last_sync_at": twin.get("last_sync_at"),
        "version": twin["version"],
        "history_size": len(snapshot_history),
        "history_capacity": SNAPSHOT_HISTORY_LIMIT,
    }


def build_roadside_units(scenario_id):
    """Place virtual roadside units on real edges of the selected SUMO network.

    These are a dashboard model of physical RSUs/cameras/gateways. Their input
    is deliberately the SUMO simulation until a real sensor adapter is added.
    """
    net = sumolib.net.readNet(str(SCENARIOS[scenario_id]["network"]))
    candidates = []
    for edge in net.getEdges():
        if edge.getFunction() == "internal":
            continue
        shape = edge.getShape()
        if len(shape) >= 2:
            candidates.append((edge.getID(), shape[len(shape) // 2]))

    if not candidates:
        return []

    # Evenly sample real road geometry for stable, repeatable RSU placement.
    step = max(1, len(candidates) // RSU_COUNT)
    selected = candidates[::step][:RSU_COUNT]
    return [
        {
            "rsu_id": f"RSU-{index + 1:02d}",
            "edge_id": edge_id,
            "x": round(float(point[0]), 3),
            "y": round(float(point[1]), 3),
            "coverage_radius_m": RSU_COVERAGE_RADIUS_METERS,
            "status": "online",
            "observed_vehicle_count": 0,
            "observed_road_count": 0,
            "last_observed_at": None,
        }
        for index, (edge_id, point) in enumerate(selected)
    ]


def observe_roadside_units(units, vehicles, timestamp):
    """Assign each simulated vehicle to its nearest in-range virtual RSU."""
    observed_by_unit = {unit["rsu_id"]: [] for unit in units}

    for vehicle in vehicles.values():
        closest_unit = None
        closest_distance_squared = None
        for unit in units:
            distance_squared = (
                (vehicle["x"] - unit["x"]) ** 2
                + (vehicle["y"] - unit["y"]) ** 2
            )
            if closest_distance_squared is None or distance_squared < closest_distance_squared:
                closest_unit = unit
                closest_distance_squared = distance_squared

        if (
            closest_unit is not None
            and closest_distance_squared <= closest_unit["coverage_radius_m"] ** 2
        ):
            observed_by_unit[closest_unit["rsu_id"]].append(vehicle)

    observed_vehicle_count = 0
    observed_units = []
    for unit in units:
        observations = observed_by_unit[unit["rsu_id"]]
        copied = dict(unit)
        copied["observed_vehicle_count"] = len(observations)
        copied["observed_vehicle_ids"] = [v["vehicle_id"] for v in observations]
        copied["observed_road_ids"] = sorted(
            {
                v["road_id"]
                for v in observations
                if v.get("road_id") and not str(v["road_id"]).startswith(":")
            }
        )
        copied["observed_road_count"] = len(copied["observed_road_ids"])
        copied["last_observed_at"] = timestamp if observations else unit.get("last_observed_at")
        observed_vehicle_count += len(observations)
        observed_units.append(copied)

    summary = {
        "unit_count": len(observed_units),
        "online_units": sum(unit["status"] == "online" for unit in observed_units),
        "observed_vehicle_count": observed_vehicle_count,
        "coverage_percent": round(
            (observed_vehicle_count / len(vehicles) * 100) if vehicles else 0.0,
            1,
        ),
        "data_source": "SUMO simulation (virtual roadside units)",
    }
    return observed_units, summary


def build_rsu_telemetry_uplinks(
    observed_units,
    vehicles_by_id,
    road_metrics,
    links,
    mobility_predictions,
    route_verification,
    timestamp,
):
    """
    Package edge telemetry at each RSU into structured uplink reports sent to
    the centralized SDVN Controller (sector congestion, HMM alerts, LSTM inflow, Twin rejects).
    """
    road_by_id = {r["road_id"]: r for r in (road_metrics or [])}
    degraded_by_node = defaultdict(int)
    critical_by_node = defaultdict(int)
    for link in links or []:
        state = (link.get("hmm") or {}).get("current_state", "GOOD")
        if state in ("DEGRADING", "CRITICAL"):
            degraded_by_node[str(link.get("src_id"))] += 1
            degraded_by_node[str(link.get("dst_id"))] += 1
        if state == "CRITICAL":
            critical_by_node[str(link.get("src_id"))] += 1
            critical_by_node[str(link.get("dst_id"))] += 1

    rejected_vids = {
        str(d.get("vehicle_id"))
        for d in (route_verification or {}).get("decisions", [])
        if d.get("baseline_status") == "REJECTED"
    }

    uplinks = []
    batch_bytes = 0
    rsu_uplink_stats["packet_seq"] = rsu_uplink_stats.get("packet_seq", 0) + 1
    seq = rsu_uplink_stats["packet_seq"]

    for unit in observed_units:
        rid = str(unit["rsu_id"])
        vids = [str(v) for v in unit.get("observed_vehicle_ids", [])]
        rids = [str(r) for r in unit.get("observed_road_ids", [])]
        congested = [
            road_by_id[edge_id]
            for edge_id in rids
            if edge_id in road_by_id
            and road_by_id[edge_id]["congestion_level"] in ("gridlock", "heavy", "moderate")
        ]
        severe_count = sum(
            1 for r in congested if r["congestion_level"] in ("gridlock", "heavy")
        )

        # Count HMM warnings & Twin baseline rejects inside this RSU sector.
        degraded_cnt = degraded_by_node[rid] + sum(degraded_by_node[v] for v in vids)
        critical_cnt = critical_by_node[rid] + sum(critical_by_node[v] for v in vids)
        twin_reject_cnt = sum(1 for v in vids if v in rejected_vids)

        # Count LSTM-predicted slowdown / bottleneck inflow inside this RSU sector.
        lstm_alerts = 0
        for v in vids:
            cur_v = vehicles_by_id.get(v)
            preds = (mobility_predictions or {}).get(v)
            if cur_v and preds and len(preds) >= 3:
                cur_spd = float(cur_v.get("speed", 0.0))
                p3_spd = math.hypot(
                    float(preds[2].get("dx", 0.0)) - float(preds[1].get("dx", 0.0)),
                    float(preds[2].get("dy", 0.0)) - float(preds[1].get("dy", 0.0)),
                )
                if (cur_spd >= 4.0 and p3_spd < 2.2) or cur_spd - p3_spd >= 4.5:
                    lstm_alerts += 1

        # Also inspect average speed across vehicles inside RSU sector
        sector_speeds = [
            float(vehicles_by_id[v]["speed"])
            for v in vids
            if v in vehicles_by_id
        ]
        mean_sector_speed = round(
            sum(sector_speeds) / len(sector_speeds), 2
        ) if sector_speeds else 0.0

        payload_bytes = 96 + 44 * len(vids) + 56 * len(congested)
        if vids:
            batch_bytes += payload_bytes

        uplinks.append({
            "rsu_id": rid,
            "edge_id": unit.get("edge_id"),
            "x": unit.get("x"),
            "y": unit.get("y"),
            "vehicle_count": len(vids),
            "vehicle_ids": vids,
            "road_ids": rids,
            "congested_roads": congested,
            "severe_road_count": severe_count,
            "mean_speed_mps": mean_sector_speed,
            "degraded_links": degraded_cnt,
            "critical_links": critical_cnt,
            "lstm_inflow_alerts": lstm_alerts,
            "twin_rejected_routes": twin_reject_cnt,
            "payload_bytes": payload_bytes,
            "packet_seq": seq,
            "sent_at": timestamp,
        })

    if any(u["vehicle_count"] > 0 for u in uplinks):
        rsu_uplink_stats["packets_sent"] = rsu_uplink_stats.get("packets_sent", 0) + sum(
            1 for u in uplinks if u["vehicle_count"] > 0
        )
        rsu_uplink_stats["total_bytes"] = rsu_uplink_stats.get("total_bytes", 0) + batch_bytes

    return uplinks


# --------------------------------------------------
# 4. CSV HISTORY
# --------------------------------------------------

CSV_FIELDS = [
    "timestamp",
    "simulation_time",
    "vehicle_id",
    "x",
    "y",
    "speed",
    "angle",
    "acceleration",
    "road_id",
    "lane_id",
]


def save_vehicle_history(records):
    """Append vehicle states to the historical CSV dataset with bounded size rotation."""

    if not records:
        return

    rotate_csv_if_needed(
        CSV_FILE,
        max_bytes=VEHICLE_CSV_MAX_BYTES,
        keep_bytes=VEHICLE_CSV_KEEP_BYTES,
    )
    file_exists = CSV_FILE.exists() and CSV_FILE.stat().st_size > 0

    with CSV_FILE.open(
        "a",
        newline="",
        encoding="utf-8",
    ) as file:

        writer = csv.DictWriter(
            file,
            fieldnames=CSV_FIELDS,
        )

        if not file_exists:
            writer.writeheader()

        writer.writerows(records)


# --------------------------------------------------
# 5. READ VEHICLE DATA FROM SUMO
# --------------------------------------------------

def collect_vehicle_states(connection):
    """
    Read the current vehicle states & traffic signals from SUMO.

    Positions use SUMO network coordinates.
    Angle is SUMO's vehicle angle in degrees.
    Sub-second steps update vehicles & traffic signals immediately for smooth
    real-time 3D streaming, while the 1.0s ML/QoS/CSV pipeline executes at 1 Hz.
    """
    global _last_ml_sim_time

    t_collect_start = time.perf_counter()
    simulation_time = connection.simulation.getTime()

    vehicle_ids = connection.vehicle.getIDList()

    current_vehicles = {}
    history_records = []
    road_groups = {}

    timestamp = datetime.now(timezone.utc).isoformat()

    for vehicle_id in vehicle_ids:

        x, y = connection.vehicle.getPosition(vehicle_id)

        speed = connection.vehicle.getSpeed(vehicle_id)

        angle = connection.vehicle.getAngle(vehicle_id)

        acceleration = connection.vehicle.getAcceleration(
            vehicle_id
        )

        road_id = connection.vehicle.getRoadID(vehicle_id)

        lane_id = connection.vehicle.getLaneID(vehicle_id)

        try:
            vehicle_type = connection.vehicle.getTypeID(vehicle_id)
        except Exception:
            vehicle_type = "car"

        # Group live vehicle observations by road.
        if road_id and not road_id.startswith(":"):
            if road_id not in road_groups:
                road_groups[road_id] = {
                    "vehicle_count": 0,
                    "speed_sum": 0.0,
                    "stopped_vehicles": 0,
                }
            road_groups[road_id]["vehicle_count"] += 1
            road_groups[road_id]["speed_sum"] += float(speed)
            if speed < 0.5:
                road_groups[road_id]["stopped_vehicles"] += 1

        vehicle = {
            "vehicle_id": vehicle_id,
            "vehicle_type": vehicle_type,
            "x": round(float(x), 3),
            "y": round(float(y), 3),
            "speed": round(float(speed), 3),
            "angle": round(float(angle), 3),
            "acceleration": round(float(acceleration), 3),
            "road_id": road_id,
            "lane_id": lane_id,
            "simulation_time": simulation_time,
            "last_updated": timestamp,
        }

        current_vehicles[vehicle_id] = vehicle

        history_records.append({
            "timestamp": timestamp,
            "simulation_time": simulation_time,
            "vehicle_id": vehicle_id,
            "x": vehicle["x"],
            "y": vehicle["y"],
            "speed": vehicle["speed"],
            "angle": vehicle["angle"],
            "acceleration": vehicle["acceleration"],
            "road_id": road_id,
            "lane_id": lane_id,
        })

    # Read live traffic light signal states for 3D intersection rendering
    traffic_lights = []
    with state_lock:
        scenario_id = active_scenario
        active_sig_overrides = set(sdn_signal_overrides.keys()) if sdn_enabled else set()
    try:
        tls_layout = get_traffic_light_layout(scenario_id)
        for item in tls_layout:
            tid = item["tls_id"]
            try:
                ryg = connection.trafficlight.getRedYellowGreenState(tid)
                # Summarize N-S / E-W signal phases from signal string
                first = ryg[0].lower() if ryg else "g"
                mid = ryg[len(ryg) // 2].lower() if ryg else "r"
                def _col(ch):
                    return "green" if ch == "g" else ("yellow" if ch == "y" else "red")
                traffic_lights.append({
                    "tls_id": tid,
                    "x": item["x"],
                    "y": item["y"],
                    "state": ryg,
                    "ns_color": _col(first),
                    "ew_color": _col(mid),
                    "sdn_optimized": tid in active_sig_overrides,
                })
            except Exception:
                pass
    except Exception:
        pass

    # Calculate current congestion metrics for each road.
    road_metrics = []

    for road_id, values in road_groups.items():
        vehicle_count = values["vehicle_count"]

        average_speed = (
            values["speed_sum"] / vehicle_count
            if vehicle_count
            else 0.0
        )

        stopped_count = values["stopped_vehicles"]

        if average_speed < 1.0:
            congestion_level = "gridlock"
        elif average_speed < 2.5:
            congestion_level = "heavy"
        elif average_speed < 5.0:
            congestion_level = "moderate"
        elif average_speed < 8.0:
            congestion_level = "light"
        else:
            congestion_level = "free"

        road_metrics.append({
            "road_id": road_id,
            "vehicle_count": vehicle_count,
            "average_speed": round(average_speed, 3),
            "stopped_vehicles": stopped_count,
            "congestion_level": congestion_level,
        })

    # Show the most congested roads first.
    LEVEL_ORDER = {"gridlock": 0, "heavy": 1, "moderate": 2, "light": 3, "free": 4}
    road_metrics.sort(
        key=lambda road: (
            LEVEL_ORDER.get(road["congestion_level"], 5),
            road["average_speed"],
        )
    )

    with state_lock:
        configured_units = [dict(unit) for unit in twin["roadside_units"]]
        prev_mob_preds = dict(twin.get("mobility_predictions", {}))
    observed_units, roadside_summary = observe_roadside_units(
        configured_units, current_vehicles, timestamp
    )
    scalability_profiler.track_handovers(simulation_time, observed_units)
    scalability_profiler.record_collect((time.perf_counter() - t_collect_start) * 1000.0)

    run_ml_tick = (simulation_time - _last_ml_sim_time) >= 0.99 or _last_ml_sim_time < 0
    if run_ml_tick:
        _last_ml_sim_time = simulation_time
        t_ml_start = time.perf_counter()
        # Tier-2 Security: Zero-Trust RSU beacon validation (LSTM residual + kinematics + Sybil/jam)
        t0 = time.perf_counter()
        sanitized_vehicles, quarantined_ids, security_summary = security_monitor.evaluate_batch(
            simulation_time=simulation_time,
            vehicles_by_id=current_vehicles,
            prev_mobility_preds=prev_mob_preds,
        )
        sec_ms = (time.perf_counter() - t0) * 1000.0
        current_vehicles = sanitized_vehicles

        # Step 1 & Step 2: derive V2V/V2I link QoS features & run online HMM prediction.
        t0 = time.perf_counter()
        raw_links, routes, qos_summary = qos_pipeline.process_step(
            simulation_time=simulation_time,
            vehicles=current_vehicles.values(),
            roadside_units=observed_units,
            timestamp=timestamp,
        )
        qos_ms = (time.perf_counter() - t0) * 1000.0

        t0 = time.perf_counter()
        annotated_links, hmm_summary = hmm_tracker.update_and_predict(raw_links)
        hmm_ms = (time.perf_counter() - t0) * 1000.0

        # Step 3: LSTM multi-horizon vehicle trajectory prediction (t+1..t+5s).
        t0 = time.perf_counter()
        mobility_preds, mobility_summary = mobility_tracker.update_and_predict(
            current_vehicles.values()
        )
        lstm_ms = (time.perf_counter() - t0) * 1000.0

        # Step 4: Digital-Twin candidate-route simulation & SLA verification gate
        # (exclude quarantined vehicles so compromised nodes cannot poison relays).
        t0 = time.perf_counter()
        trusted_vehicles = [
            v for vid, v in current_vehicles.items() if str(vid) not in quarantined_ids
        ]
        trusted_links = [
            lk for lk in annotated_links
            if str(lk.get("src_id")) not in quarantined_ids and str(lk.get("dst_id")) not in quarantined_ids
        ]
        route_verification = twin_verifier.verify_active_routes(
            vehicles=trusted_vehicles,
            roadside_units=observed_units,
            links=trusted_links,
            baseline_routes=[r for r in routes if str(r.get("vehicle_id")) not in quarantined_ids],
            mobility_predictions=mobility_preds,
        )
        twin_verify_ms = (time.perf_counter() - t0) * 1000.0

        # Step 5A & Step 5B: DQN route selection + OpenFlow 1.3 SDN flow-rule reconciliation.
        t0 = time.perf_counter()
        dqn_routing = dqn_router.select_routes_for_step(
            route_verification, enforce_twin_gate=True
        )
        dqn_ms = (time.perf_counter() - t0) * 1000.0

        t0 = time.perf_counter()
        sdn_flows = sdn_flow_controller.reconcile_routes(
            simulation_time=simulation_time,
            dqn_result=dqn_routing,
            baseline_routes=routes,
        )
        openflow_ms = (time.perf_counter() - t0) * 1000.0
        total_ml_ms = (time.perf_counter() - t_ml_start) * 1000.0

        scalability_profiler.record_ml_tick(
            simulation_time=simulation_time,
            vehicle_count=len(current_vehicles),
            link_count=len(annotated_links),
            stage_ms={
                "security_ms": sec_ms,
                "qos_ms": qos_ms,
                "hmm_ms": hmm_ms,
                "lstm_ms": lstm_ms,
                "twin_verify_ms": twin_verify_ms,
                "dqn_ms": dqn_ms,
                "openflow_ms": openflow_ms,
                "total_ml_ms": total_ml_ms,
            },
            of_ops_this_tick=sdn_flow_controller.stats.get("last_step_ops", 0),
            of_bytes_this_tick=sdn_flow_controller.stats.get("last_step_bytes", 0),
        )

    # Publish one coherent Digital Twin snapshot per SUMO step & send RSU telemetry uplinks.
    with state_lock:
        links_for_rsu = annotated_links if run_ml_tick else list(twin.get("links", []))
        mob_for_rsu = mobility_preds if run_ml_tick else dict(twin.get("mobility_predictions", {}))
        ver_for_rsu = route_verification if run_ml_tick else dict(twin.get("route_verification", {}))
        rsu_uplinks = build_rsu_telemetry_uplinks(
            observed_units=observed_units,
            vehicles_by_id=current_vehicles,
            road_metrics=road_metrics,
            links=links_for_rsu,
            mobility_predictions=mob_for_rsu,
            route_verification=ver_for_rsu,
            timestamp=timestamp,
        )

        next_version = twin["version"] + 1
        twin["vehicles"] = current_vehicles
        twin["vehicle_count"] = len(current_vehicles)
        twin["simulation_time"] = simulation_time
        twin["last_updated"] = timestamp
        twin["last_snapshot_at"] = timestamp
        twin["last_sync_at"] = timestamp
        twin["version"] = next_version
        twin["roads"] = road_metrics
        twin["roadside_units"] = observed_units
        twin["roadside_summary"] = roadside_summary
        twin["traffic_lights"] = traffic_lights
        twin["rsu_uplinks"] = rsu_uplinks

        if run_ml_tick:
            twin_verifier_totals["candidates_simulated"] += route_verification["candidates_simulated"]
            twin_verifier_totals["baseline_failures_caught"] += route_verification["baseline_failures_caught"]
            twin_verifier_totals["reroutes_triggered"] += route_verification["reroutes_triggered"]
            snapshot = {
                "version": next_version,
                "timestamp": timestamp,
                "simulation_time": round(float(simulation_time), 3),
                "scenario": active_scenario,
                "vehicle_count": len(current_vehicles),
                "vehicles": list(current_vehicles.values()),
                "roads": road_metrics,
                "roadside_units": observed_units,
                "roadside_summary": roadside_summary,
                "qos_summary": qos_summary,
                "hmm_summary": hmm_summary,
                "mobility_summary": {
                    k: v for k, v in mobility_summary.items() if k != "vehicles"
                },
                "route_verification_summary": {
                    k: v for k, v in route_verification.items() if k != "decisions"
                },
                "sdn_flow_summary": {
                    "active_flows": sdn_flows["active_flows"],
                    "stats": sdn_flows["stats"],
                    "dqn_reroutes": dqn_routing["dqn_reroutes"],
                },
            }
            twin["links"] = annotated_links
            twin["routes"] = routes
            twin["qos_summary"] = qos_summary
            twin["hmm_summary"] = hmm_summary
            twin["mobility_predictions"] = mobility_preds
            twin["mobility_summary"] = mobility_summary
            twin["route_verification"] = route_verification
            twin["dqn_routing"] = dqn_routing
            twin["sdn_flows"] = sdn_flows
            twin["security_summary"] = security_summary
            snapshot_history.append(snapshot)
            qos_history.append(qos_summary)

    # Save 1 Hz telemetry for ML training & offline analytics.
    if run_ml_tick:
        save_vehicle_history(history_records)
        save_link_qos_history(raw_links, LINK_QOS_CSV_FILE)


# --------------------------------------------------
# 6. SDN CONTROLLER
# --------------------------------------------------

def _build_tls_to_rsu_map(scenario_id: str, rsu_uplinks: list) -> dict:
    """Associate each traffic light junction with its nearest RSU within 450 m."""
    if not rsu_uplinks:
        return {}
    mapping = {}
    try:
        layout = get_traffic_light_layout(scenario_id)
    except Exception:
        return {}
    max_d_sq = 450.0 * 450.0
    for item in layout:
        tx, ty = float(item["x"]), float(item["y"])
        best_id = None
        best_d_sq = max_d_sq
        for u in rsu_uplinks:
            ux, uy = float(u.get("x", 0.0)), float(u.get("y", 0.0))
            d_sq = (tx - ux) ** 2 + (ty - uy) ** 2
            if d_sq <= best_d_sq:
                best_d_sq = d_sq
                best_id = u["rsu_id"]
        if best_id:
            mapping[item["tls_id"]] = best_id
    return mapping


def _run_rsu_vehicle_rerouting(
    connection,
    sim_time: float,
    timestamp: str,
    rsu_uplinks: list,
    max_reroutes_per_step: int = 3,
) -> list:
    """
    Use RSU sector congestion & LSTM/Twin alerts to proactively detour approaching
    vehicles around jammed RSU roads via TraCI rerouteTraveltime.
    """
    global sdn_vehicle_reroutes_total

    jammed_roads = {}
    veh_to_rsu = {}
    for u in rsu_uplinks or []:
        rid = str(u["rsu_id"])
        for v in u.get("vehicle_ids", []):
            veh_to_rsu[str(v)] = rid
        for r in u.get("congested_roads", []):
            if r.get("congestion_level") in ("heavy", "gridlock") or r.get("stopped_vehicles", 0) >= 2:
                jammed_roads[str(r["road_id"])] = rid

    if not jammed_roads or not veh_to_rsu:
        return []

    decisions = []
    reroutes_now = 0

    for vid, src_rsu in veh_to_rsu.items():
        if sim_time - sdn_vehicle_reroute_cooldowns.get(vid, -20.0) < 12.0:
            continue
        try:
            route = list(connection.vehicle.getRoute(vid))
            r_idx = int(connection.vehicle.getRouteIndex(vid))
            if r_idx < 0 or r_idx >= len(route) - 1:
                continue
            upcoming = route[r_idx + 1 : r_idx + 5]
            jammed_hit = next((e for e in upcoming if e in jammed_roads), None)
            if not jammed_hit:
                continue

            for j_edge in jammed_roads:
                connection.vehicle.setAdaptedTraveltime(
                    vid, j_edge, 240.0, sim_time, sim_time + 25.0
                )
            connection.vehicle.rerouteTraveltime(vid, currentTravelTimes=True)
            new_route = list(connection.vehicle.getRoute(vid))
            sdn_vehicle_reroute_cooldowns[vid] = sim_time

            if new_route != route:
                reroutes_now += 1
                sdn_vehicle_reroutes_total += 1
                reporting_rsu = jammed_roads[jammed_hit]
                decisions.append({
                    "road_id": jammed_hit,
                    "vehicle_id": vid,
                    "source_rsu": reporting_rsu,
                    "category": "TRAFFIC_REROUTE",
                    "congestion_level": "heavy",
                    "average_speed": 0.0,
                    "trigger": f"{src_rsu} -> {reporting_rsu} jam alert",
                    "action": f"rerouted {vid} bypassing jammed {jammed_hit}",
                    "timestamp": timestamp,
                })
                if reroutes_now >= max_reroutes_per_step:
                    break
        except Exception:
            pass

    return decisions


def _run_signal_green_wave(
    connection,
    sim_time: float,
    timestamp: str,
    tls_to_rsu: Optional[dict] = None,
) -> tuple:
    """
    Adaptive SDN traffic-signal controller (green-wave extension & early phase switch).
    Driven by RSU sector mapping & TraCI per-lane halting queues.
    """
    active_signals = {}
    signal_decisions = []
    tls_to_rsu = tls_to_rsu or {}

    try:
        tls_ids = connection.trafficlight.getIDList()
    except Exception:
        return active_signals, signal_decisions

    for tid in tls_ids:
        src_rsu = tls_to_rsu.get(tid, "RSU-CORE")
        if sim_time - sdn_signal_cooldowns.get(tid, -10.0) < 4.0:
            if tid in sdn_signal_overrides:
                active_signals[tid] = sdn_signal_overrides[tid]
            continue

        try:
            ryg = connection.trafficlight.getRedYellowGreenState(tid)
            if not ryg or "y" in ryg.lower():
                continue

            next_switch = float(connection.trafficlight.getNextSwitch(tid))
            remaining = next_switch - sim_time
            ctrl_links = connection.trafficlight.getControlledLinks(tid)

            green_lanes = set()
            red_lanes = set()
            for idx, ch in enumerate(ryg):
                if idx >= len(ctrl_links):
                    break
                for link_tuple in ctrl_links[idx]:
                    if not link_tuple:
                        continue
                    in_lane = link_tuple[0]
                    if ch in ("G", "g"):
                        green_lanes.add(in_lane)
                    elif ch in ("r", "R"):
                        red_lanes.add(in_lane)

            green_halted = sum(
                connection.lane.getLastStepHaltingNumber(lid) for lid in green_lanes
            )
            green_vehs = sum(
                connection.lane.getLastStepVehicleNumber(lid) for lid in green_lanes
            )
            red_halted = sum(
                connection.lane.getLastStepHaltingNumber(lid) for lid in red_lanes
            )

            mode = None
            action = None
            if green_vehs == 0 and red_halted >= 2 and remaining > 2.0:
                connection.trafficlight.setPhaseDuration(tid, 0.5)
                mode = "early_switch"
                action = (
                    f"signal {tid}: early switch (green empty, {red_halted} red halted)"
                )
            elif green_halted >= 3 and green_halted > red_halted and remaining <= 2.5:
                new_dur = min(12.0, remaining + 3.0)
                connection.trafficlight.setPhaseDuration(tid, new_dur)
                mode = "green_extend"
                action = (
                    f"signal {tid}: green extended +3.0s "
                    f"({green_halted} green halted vs {red_halted} red)"
                )

            if mode:
                sdn_signal_cooldowns[tid] = sim_time
                meta = {
                    "mode": mode,
                    "source_rsu": src_rsu,
                    "green_halted": green_halted,
                    "red_halted": red_halted,
                    "simulation_time": round(sim_time, 2),
                }
                active_signals[tid] = meta
                signal_decisions.append({
                    "road_id": tid,
                    "source_rsu": src_rsu,
                    "category": "SIGNAL_GREEN_WAVE",
                    "congestion_level": "heavy" if max(green_halted, red_halted) >= 3 else "moderate",
                    "average_speed": 0.0,
                    "trigger": f"{src_rsu} queue ({green_halted}G / {red_halted}R)",
                    "action": action,
                    "timestamp": timestamp,
                })
        except Exception:
            pass

    return active_signals, signal_decisions


def run_sdn_controller(
    connection,
    road_metrics,
    rsu_uplinks: Optional[list] = None,
    sim_time: Optional[float] = None,
):
    """
    Centralized SDVN Control Plane.

    Ingests localized telemetry uplink packets from roadside units (RSU-01..RSU-10)
    plus Digital Twin predictions, then coordinates:
      1. Proactive vehicle rerouting around RSU-detected bottlenecks
      2. RSU-guided adaptive traffic signal green-waves
      3. RSU-scoped edge speed harmonization
    """
    global sdn_overrides, sdn_signal_overrides

    if not sdn_enabled:
        return

    with state_lock:
        if rsu_uplinks is None:
            rsu_uplinks = list(twin.get("rsu_uplinks", []))
        scenario_id = active_scenario

    if sim_time is None:
        try:
            sim_time = float(connection.simulation.getTime())
        except Exception:
            sim_time = 0.0

    # Index which RSU observed each road segment and traffic junction.
    road_to_rsu = {}
    for u in rsu_uplinks or []:
        rid = str(u["rsu_id"])
        for edge_id in u.get("road_ids", []):
            road_to_rsu[str(edge_id)] = rid

    tls_to_rsu = _build_tls_to_rsu_map(scenario_id, rsu_uplinks or [])

    timestamp = datetime.now(timezone.utc).isoformat()
    new_overrides = {}
    decisions = []

    for road in road_metrics:
        road_id = road["road_id"]
        level = road["congestion_level"]
        avg_speed = road["average_speed"]
        src_rsu = road_to_rsu.get(road_id)

        # Control decisions act on RSU-observed roads (or restore previously overridden ones).
        if not src_rsu and road_id not in sdn_overrides:
            continue

        try:
            prev_cap = sdn_overrides.get(road_id)
            if level in ("heavy", "gridlock"):
                cap = SDN_HEAVY_SPEED_CAP
                new_overrides[road_id] = cap
                if prev_cap == cap:
                    continue
                action = f"speed capped to {cap} m/s (congestion: {level})"
                connection.edge.setMaxSpeed(road_id, cap)

            elif level == "moderate":
                cap = SDN_MODERATE_SPEED_CAP
                new_overrides[road_id] = cap
                if prev_cap == cap:
                    continue
                action = f"speed capped to {cap} m/s (congestion: moderate)"
                connection.edge.setMaxSpeed(road_id, cap)

            else:
                if road_id in sdn_overrides:
                    connection.edge.setMaxSpeed(road_id, SDN_FREE_SPEED_RESTORE)
                    action = f"speed restored to {SDN_FREE_SPEED_RESTORE:.1f} m/s (road clear)"
                else:
                    continue

            decisions.append({
                "road_id": road_id,
                "source_rsu": src_rsu or "RSU-SYNC",
                "category": "SPEED_HARMONIZATION",
                "congestion_level": level,
                "average_speed": avg_speed,
                "trigger": f"{src_rsu or 'RSU-SYNC'} ({road['vehicle_count']} vehs, {avg_speed:.1f} m/s)",
                "action": action,
                "timestamp": timestamp,
            })

        except Exception:
            pass

    reroute_decisions = _run_rsu_vehicle_rerouting(
        connection, sim_time, timestamp, rsu_uplinks or []
    )
    sig_overrides, sig_decisions = _run_signal_green_wave(
        connection, sim_time, timestamp, tls_to_rsu=tls_to_rsu
    )

    # Drain interactive "Tap-to-Go" 3D destination reroute commands on the SUMO thread
    tap_decisions = []
    with state_lock:
        queued_cmds = list(pending_vehicle_reroutes)
        pending_vehicle_reroutes.clear()
    for cmd in queued_cmds:
        vid = cmd["vehicle_id"]
        target_edge = cmd["target_edge"]
        try:
            active_ids = connection.vehicle.getIDList()
            if vid in active_ids:
                connection.vehicle.changeTarget(vid, target_edge)
                tap_decisions.append({
                    "road_id": target_edge,
                    "source_rsu": "3D-TAP-TO-GO",
                    "category": "TAP_TO_GO_REROUTE",
                    "congestion_level": "command",
                    "average_speed": 0.0,
                    "trigger": f"Interactive 3D click -> edge {target_edge}",
                    "action": f"vehicle {vid} rerouted to destination edge {target_edge}",
                    "timestamp": timestamp,
                })
        except Exception as exc:
            tap_decisions.append({
                "road_id": target_edge,
                "source_rsu": "3D-TAP-TO-GO",
                "category": "TAP_TO_GO_FAILED",
                "congestion_level": "warn",
                "average_speed": 0.0,
                "trigger": f"vehicle {vid} -> {target_edge}",
                "action": f"reroute failed: {exc}",
                "timestamp": timestamp,
            })

    with state_lock:
        sdn_overrides = new_overrides
        sdn_signal_overrides = sig_overrides
        for d in decisions + sig_decisions + reroute_decisions + tap_decisions:
            sdn_log.appendleft(d)


# --------------------------------------------------
# 7. SIMULATION WORKER
# --------------------------------------------------

def simulation_worker():
    """Run SUMO in a background thread."""

    connection = None

    try:
        label = f"sdvn_{os.getpid()}_{time.time_ns()}"

        # Capture the selected scenario before starting SUMO.
        with state_lock:
            scenario = SCENARIOS[active_scenario]
            scenario_id = active_scenario

        # Roadside units are positioned from the selected network's real road
        # geometry, while their observations remain simulation-backed.
        try:
            roadside_units = build_roadside_units(scenario_id)
        except Exception:
            roadside_units = []

        with state_lock:
            twin["roadside_units"] = roadside_units

        command = [
            sumo_binary,
            "-c",
            str(scenario["config"]),
            "--no-step-log",
            "true",
        ]

        # Run SUMO from its scenario directory so relative file paths work.
        previous_dir = os.getcwd()

        try:
            os.chdir(scenario["directory"])

            traci.start(
                command,
                label=label,
            )
        finally:
            os.chdir(previous_dir)

        connection = traci.getConnection(label)

        with state_lock:
            twin["status"] = "running"
            twin["started_at"] = datetime.now(
                timezone.utc
            ).isoformat()
            twin["error"] = None

        while not stop_event.is_set():

            # Pause without advancing SUMO simulation time.
            run_event.wait()

            if stop_event.is_set():
                break

            # Advance SUMO and update the Digital Twin.
            connection.simulationStep()

            collect_vehicle_states(connection)

            # Run the centralized SDVN controller using the latest RSU uplink packets.
            with state_lock:
                current_roads = list(twin.get("roads", []))
                current_uplinks = list(twin.get("rsu_uplinks", []))
            run_sdn_controller(connection, current_roads, rsu_uplinks=current_uplinks)

            # Check whether all expected vehicles have finished.
            if connection.simulation.getMinExpectedNumber() == 0:
                with state_lock:
                    twin["status"] = "finished"
                break

            # Limit simulation stepping speed (0.16s per 0.25s city tick -> ~1.5x real time at 6Hz).
            time.sleep(0.16 if scenario_id == "city" else 0.12)

    except Exception as exc:

        with state_lock:
            twin["status"] = "error"
            twin["error"] = str(exc)

    finally:

        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass

        with state_lock:
            if twin["status"] not in ("finished", "error"):
                twin["status"] = "stopped"


# --------------------------------------------------
# 7. API ENDPOINTS
# --------------------------------------------------

@app.get("/")
def home():
    return {
        "project": "SDVN Digital Twin",
        "message": "Backend is running",
        "api_docs": "/docs",
        "health": "/api/health",
    }


@app.get("/api/health")
def health():
    with state_lock:
        twin_health = get_twin_health()
    return {
        "status": "healthy",
        "sumo_executable": sumo_binary,
        "simulation_config": str(SCENARIOS[active_scenario]["config"]),
        "configuration_exists": SCENARIOS[active_scenario]["config"].is_file(),
        "scenario": active_scenario,
        "scenario_name": SCENARIOS[active_scenario]["name"],
        "twin": twin_health,
    }


@app.get("/api/status")
def simulation_status():

    with state_lock:
        return {
            "status": twin["status"],
            "scenario": active_scenario,
            "scenario_name": SCENARIOS[active_scenario]["name"],
            "simulation_time": twin["simulation_time"],
            "vehicle_count": twin["vehicle_count"],
            "started_at": twin["started_at"],
            "last_updated": twin["last_updated"],
            "error": twin["error"],
            "version": twin["version"],
            "twin_health": get_twin_health(),
            "roadside": dict(twin["roadside_summary"]),
        }


@app.get("/api/simulation/scenario")
def get_scenario():
    """Return the currently selected SUMO scenario."""
    with state_lock:
        scenario_id = active_scenario
        scenario = SCENARIOS[scenario_id]

    return {
        "scenario": scenario_id,
        "name": scenario["name"],
        "config": str(scenario["config"]),
        "network": str(scenario["network"]),
        "available_scenarios": [
            {"id": key, "name": value["name"]}
            for key, value in SCENARIOS.items()
        ],
    }


@app.post("/api/simulation/scenario")
def select_scenario(payload: dict):
    """Select a scenario while the simulation is stopped."""
    global active_scenario

    scenario_id = payload.get("scenario")

    if not isinstance(scenario_id, str) or scenario_id not in SCENARIOS:
        raise HTTPException(
            status_code=400,
            detail="Invalid scenario. Choose 'city', 'grid', or 'bengaluru'.",
        )

    with state_lock:
        if simulation_thread is not None and simulation_thread.is_alive():
            raise HTTPException(
                status_code=409,
                detail="Stop the simulation before changing scenarios.",
            )

        active_scenario = scenario_id

    scenario = SCENARIOS[scenario_id]
    return {
        "message": "Scenario selected.",
        "scenario": scenario_id,
        "name": scenario["name"],
        "config": str(scenario["config"]),
    }


@app.post("/api/simulation/start")
def start_simulation():

    global simulation_thread, _last_ml_sim_time

    with state_lock:

        if (
            simulation_thread is not None
            and simulation_thread.is_alive()
        ):
            raise HTTPException(
                status_code=409,
                detail="Simulation is already active.",
            )

        stop_event.clear()
        run_event.set()

        twin["status"] = "starting"
        twin["simulation_time"] = 0.0
        twin["vehicle_count"] = 0
        twin["vehicles"] = {}
        twin["roads"] = []
        twin["roadside_units"] = []
        twin["roadside_summary"] = {
            "unit_count": 0,
            "online_units": 0,
            "observed_vehicle_count": 0,
            "coverage_percent": 0.0,
        }
        twin["links"] = []
        twin["routes"] = []
        twin["traffic_lights"] = []
        _last_ml_sim_time = -10.0
        twin["qos_summary"] = dict(DEFAULT_QOS_SUMMARY)
        twin["hmm_summary"] = dict(DEFAULT_HMM_SUMMARY)
        twin["hmm_summary"]["model_trained"] = hmm_tracker.model.trained
        twin["mobility_predictions"] = {}
        twin["mobility_summary"] = dict(DEFAULT_MOBILITY_SUMMARY)
        twin["mobility_summary"]["model_trained"] = mobility_tracker.model.trained
        twin["route_verification"] = dict(DEFAULT_ROUTE_VERIFICATION)
        twin["dqn_routing"] = dict(DEFAULT_DQN_ROUTING)
        sdn_flow_controller.reset()
        security_monitor.reset()
        scalability_profiler.reset()
        twin["sdn_flows"] = sdn_flow_controller.get_state()
        twin["security_summary"] = security_monitor.get_summary()
        twin_verifier_totals["candidates_simulated"] = 0
        twin_verifier_totals["baseline_failures_caught"] = 0
        twin_verifier_totals["reroutes_triggered"] = 0
        twin["version"] = 0
        twin["last_snapshot_at"] = None
        twin["last_sync_at"] = None
        twin["started_at"] = None
        twin["last_updated"] = None
        twin["error"] = None
        snapshot_history.clear()
        qos_history.clear()
        qos_pipeline.reset()
        hmm_tracker.reset()
        mobility_tracker.reset()

        # Reset SDN controller state for the new run.
        sdn_overrides.clear()
        sdn_signal_overrides.clear()
        sdn_signal_cooldowns.clear()
        sdn_vehicle_reroute_cooldowns.clear()
        pending_vehicle_reroutes.clear()
        globals()["sdn_vehicle_reroutes_total"] = 0
        rsu_uplink_stats["packets_sent"] = 0
        rsu_uplink_stats["total_bytes"] = 0
        rsu_uplink_stats["packet_seq"] = 0
        twin["rsu_uplinks"] = []
        sdn_log.clear()

        # Start a fresh CSV for each simulation run.
        if CSV_FILE.exists():
            CSV_FILE.unlink()
        if LINK_QOS_CSV_FILE.exists():
            LINK_QOS_CSV_FILE.unlink()

        simulation_thread = threading.Thread(
            target=simulation_worker,
            daemon=True,
        )

        simulation_thread.start()

    return {
        "message": "Simulation start requested.",
        "status": "starting",
    }


@app.post("/api/simulation/pause")
def pause_simulation():

    with state_lock:

        if twin["status"] != "running":
            raise HTTPException(
                status_code=409,
                detail="Only a running simulation can be paused.",
            )

        run_event.clear()
        twin["status"] = "paused"

    return {"message": "Simulation paused."}


@app.post("/api/simulation/resume")
def resume_simulation():

    with state_lock:

        if twin["status"] != "paused":
            raise HTTPException(
                status_code=409,
                detail="Simulation is not paused.",
            )

        twin["status"] = "running"
        run_event.set()

    return {"message": "Simulation resumed."}


@app.post("/api/simulation/stop")
def stop_simulation():

    stop_event.set()
    run_event.set()

    thread = simulation_thread

    if thread is not None and thread.is_alive():
        thread.join(timeout=3)

    with state_lock:
        status = twin["status"]

    return {
        "message": "Stop requested.",
        "status": status,
    }


@app.get("/api/vehicles")
def get_vehicles():

    with state_lock:
        vehicles = list(twin["vehicles"].values())
        version = twin["version"]

    return {
        "count": len(vehicles),
        "version": version,
        "vehicles": vehicles,
    }


@app.get("/api/twin/state")
def get_twin_state():
    """Return the latest coherent vehicle-and-road Digital Twin snapshot."""
    with state_lock:
        latest = snapshot_history[-1] if snapshot_history else None
        return {
            "snapshot": latest,
            "health": get_twin_health(),
        }


@app.get("/api/twin/health")
def get_twin_health_endpoint():
    """Expose synchronization/freshness for dashboard status cues."""
    with state_lock:
        return get_twin_health()


@app.get("/api/twin/roadside-units")
def get_roadside_units():
    """Return virtual physical-roadside infrastructure and its live coverage."""
    with state_lock:
        return {
            "scenario": active_scenario,
            "units": list(twin["roadside_units"]),
            "summary": dict(twin["roadside_summary"]),
            "version": twin["version"],
            "note": (
                "RSU positions use SUMO road geometry; observations are "
                "simulation-backed until physical sensor adapters are connected."
            ),
        }


@app.get("/api/twin/roadside-units/geo")
def get_roadside_units_geo():
    """Return RSUs with lat/lon coordinates for the Leaflet tile map."""
    with state_lock:
        units = list(twin["roadside_units"])
        scenario_id = active_scenario
        network_file = SCENARIOS[scenario_id]["network"]

    try:
        net = get_sumo_net(scenario_id)
        geo_units = []
        for unit in units:
            entry = dict(unit)
            try:
                lon, lat = net.convertXY2LonLat(float(unit["x"]), float(unit["y"]))
                entry["lon"] = round(lon, 7)
                entry["lat"] = round(lat, 7)
                entry["has_geo"] = True
            except Exception:
                entry["has_geo"] = False
            geo_units.append(entry)
        return {
            "scenario": scenario_id,
            "units": geo_units,
            "summary": dict(twin["roadside_summary"]),
            "version": twin["version"],
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"RSU geo conversion failed: {exc}")


@app.get("/api/twin/snapshots")
def get_twin_snapshots(limit: int = 30):
    """Return a bounded recent timeline of coherent state snapshots."""
    if limit < 1 or limit > SNAPSHOT_HISTORY_LIMIT:
        raise HTTPException(
            status_code=400,
            detail=f"limit must be between 1 and {SNAPSHOT_HISTORY_LIMIT}.",
        )
    with state_lock:
        snapshots = list(snapshot_history)[-limit:]
        return {
            "snapshots": snapshots,
            "count": len(snapshots),
            "latest_version": twin["version"],
        }


@app.get("/api/vehicles/geo")
def get_vehicles_geo():
    """Return vehicles with lat/lon coordinates if the network has geo projection."""
    with state_lock:
        vehicles = list(twin["vehicles"].values())
        scenario_id = active_scenario
        network_file = SCENARIOS[scenario_id]["network"]

    try:
        net = get_sumo_net(scenario_id)
        geo_vehicles = []
        for v in vehicles:
            entry = dict(v)
            try:
                lon, lat = net.convertXY2LonLat(float(v["x"]), float(v["y"]))
                entry["lon"] = round(lon, 7)
                entry["lat"] = round(lat, 7)
                entry["has_geo"] = True
            except Exception:
                entry["has_geo"] = False
            geo_vehicles.append(entry)
        return {"count": len(geo_vehicles), "vehicles": geo_vehicles}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Geo conversion failed: {exc}")


@app.get("/api/vehicles/{vehicle_id}")
def get_vehicle(vehicle_id: str):

    with state_lock:
        vehicle = twin["vehicles"].get(vehicle_id)

    if vehicle is None:
        raise HTTPException(
            status_code=404,
            detail=f"Vehicle '{vehicle_id}' not found.",
        )

    return vehicle


@app.get("/api/vehicles/{vehicle_id}/twin")
def get_vehicle_twin_context(vehicle_id: str):
    """
    Return the full situational Digital Twin view for one selected vehicle:
      - Traffic ahead on current corridor & upcoming route
      - Approaching oncoming (opposite-direction) vehicles + V2V link quality
      - Trailing vehicles behind the vehicle + gap distance
      - Cross-traffic near upcoming junction
      - Nearest upcoming traffic signal phase & distance
      - Full LSTM t+1..t+5s trajectory & maneuver prediction
      - ALL live V2V/V2I links touching this vehicle (never truncated)
      - Twin-verified DQN route, baseline comparison & OpenFlow flow entry
    """
    with state_lock:
        ego = twin["vehicles"].get(vehicle_id)
        if ego is None:
            raise HTTPException(
                status_code=404,
                detail=f"Vehicle '{vehicle_id}' not found.",
            )
        ego = dict(ego)
        all_vehs = {str(k): dict(v) for k, v in twin["vehicles"].items()}
        all_links = list(twin.get("links", []))
        all_tls = list(twin.get("traffic_lights", []))
        all_roads = {r["road_id"]: dict(r) for r in twin.get("roads", [])}
        uplinks = list(twin.get("rsu_uplinks", []))
        mob_preds = dict(twin.get("mobility_predictions", {}))
        mob_items = {
            str(m["vehicle_id"]): m
            for m in (twin.get("mobility_summary") or {}).get("vehicles", [])
        }
        ver_decisions = {
            str(d["vehicle_id"]): d
            for d in (twin.get("route_verification") or {}).get("decisions", [])
        }
        dqn_selections = {
            str(s["vehicle_id"]): s
            for s in (twin.get("dqn_routing") or {}).get("selections", [])
        }
        flows_by_vid = {
            str(f["vehicle_id"]): f
            for f in (twin.get("sdn_flows") or {}).get("flows", [])
        }
        sim_time = float(twin.get("simulation_time", 0.0))

    vid = str(vehicle_id)
    ex, ey = float(ego["x"]), float(ego["y"])
    e_spd = float(ego.get("speed", 0.0))
    e_ang = float(ego.get("angle", 0.0))
    e_rad = math.radians(e_ang)
    fx, fy = math.sin(e_rad), math.cos(e_rad)
    evx, evy = e_spd * fx, e_spd * fy

    # Gather ALL V2V / V2I links touching this vehicle
    my_links = []
    link_by_peer = {}
    for lk in all_links:
        src = str(lk.get("src_id"))
        dst = str(lk.get("dst_id"))
        if src == vid or dst == vid:
            peer = dst if src == vid else src
            hmm = lk.get("hmm") or {}
            h3 = (hmm.get("horizons") or {}).get("3") or {}
            enriched = {
                "link_id": lk.get("link_id"),
                "link_type": lk.get("link_type"),
                "peer_id": peer,
                "interaction_type": lk.get("interaction_type", lk.get("link_type")),
                "distance_m": lk.get("distance_m"),
                "rel_speed_mps": lk.get("rel_speed_mps"),
                "closing_rate_mps": lk.get("closing_rate_mps"),
                "time_to_pass_s": lk.get("time_to_pass_s"),
                "heading_diff_deg": lk.get("heading_diff_deg"),
                "let_s": lk.get("let_s"),
                "snr_db": lk.get("snr_db"),
                "pdr": lk.get("pdr"),
                "etx": lk.get("etx"),
                "delay_ms": lk.get("delay_ms"),
                "hmm_state": hmm.get("current_state", "GOOD"),
                "break_risk_3s": h3.get("break_prob", 0.0),
            }
            my_links.append(enriched)
            link_by_peer[peer] = enriched

    ahead_list = []
    behind_list = []
    oncoming_list = []
    crossing_list = []

    for oid, other in all_vehs.items():
        if oid == vid:
            continue
        ox, oy = float(other["x"]), float(other["y"])
        dx, dy = ox - ex, oy - ey
        dist = math.hypot(dx, dy)
        if dist > 300.0:
            continue
        o_spd = float(other.get("speed", 0.0))
        o_ang = float(other.get("angle", 0.0))
        o_rad = math.radians(o_ang)
        ovx, ovy = o_spd * math.sin(o_rad), o_spd * math.cos(o_rad)

        fwd_proj = dx * fx + dy * fy
        lat_proj = dx * fy - dy * fx
        ang_diff = abs(((o_ang - e_ang + 540.0) % 360.0) - 180.0)
        closing = -((ovx - evx) * dx + (ovy - evy) * dy) / max(dist, 0.1)
        eta_s = round(dist / closing, 1) if closing > 0.5 else None
        lk_info = link_by_peer.get(oid)

        entry = {
            "vehicle_id": oid,
            "vehicle_type": other.get("vehicle_type", "car"),
            "road_id": other.get("road_id"),
            "distance_m": round(dist, 1),
            "forward_m": round(fwd_proj, 1),
            "lateral_m": round(lat_proj, 1),
            "speed_mps": round(o_spd, 2),
            "angle": round(o_ang, 1),
            "heading_diff_deg": round(ang_diff, 1),
            "closing_speed_mps": round(closing, 2),
            "eta_pass_s": eta_s,
            "has_v2v_link": lk_info is not None,
            "v2v_pdr": lk_info["pdr"] if lk_info else None,
            "v2v_delay_ms": lk_info["delay_ms"] if lk_info else None,
            "v2v_hmm_state": lk_info["hmm_state"] if lk_info else None,
            "v2v_etx": lk_info["etx"] if lk_info else None,
        }

        if ang_diff >= 120.0 and fwd_proj > -18.0:
            oncoming_list.append(entry)
        elif 55.0 <= ang_diff < 120.0 and fwd_proj > -22.0 and dist <= 180.0:
            crossing_list.append(entry)
        elif ang_diff < 55.0 and fwd_proj > 2.0 and (other.get("road_id") == ego.get("road_id") or abs(lat_proj) <= 22.0):
            ahead_list.append(entry)
        elif ang_diff < 55.0 and fwd_proj < -2.0 and dist <= 180.0 and (other.get("road_id") == ego.get("road_id") or abs(lat_proj) <= 22.0):
            behind_list.append(entry)

    ahead_list.sort(key=lambda item: item["distance_m"])
    behind_list.sort(key=lambda item: item["distance_m"])
    oncoming_list.sort(key=lambda item: item["distance_m"])
    crossing_list.sort(key=lambda item: item["distance_m"])

    # Traffic summary ahead
    ahead_speeds = [a["speed_mps"] for a in ahead_list]
    stopped_ahead = sum(1 for s in ahead_speeds if s < 0.5)
    avg_ahead_spd = round(sum(ahead_speeds) / len(ahead_speeds), 2) if ahead_speeds else round(e_spd, 2)
    cur_road_metric = all_roads.get(ego.get("road_id"))
    if stopped_ahead >= 3 or (ahead_list and avg_ahead_spd < 1.5):
        cong_ahead = "gridlock"
    elif stopped_ahead >= 2 or (ahead_list and avg_ahead_spd < 3.0):
        cong_ahead = "heavy"
    elif len(ahead_list) >= 4 or (ahead_list and avg_ahead_spd < 6.0):
        cong_ahead = "moderate"
    elif ahead_list:
        cong_ahead = "light"
    else:
        cong_ahead = cur_road_metric["congestion_level"] if cur_road_metric else "free"

    # Nearest upcoming traffic light ahead
    next_signal = None
    best_sig_dist = 260.0
    for tl in all_tls:
        dx = float(tl["x"]) - ex
        dy = float(tl["y"]) - ey
        fwd_p = dx * fx + dy * fy
        lat_p = abs(dx * fy - dy * fx)
        d = math.hypot(dx, dy)
        if fwd_p > 3.0 and lat_p <= 28.0 and d < best_sig_dist:
            best_sig_dist = d
            # Use NS color if moving roughly N/S, else EW color
            ns_aligned = abs(fy) >= abs(fx)
            next_signal = {
                "tls_id": tl["tls_id"],
                "distance_m": round(d, 1),
                "color": tl.get("ns_color") if ns_aligned else tl.get("ew_color"),
                "sdn_optimized": bool(tl.get("sdn_optimized", False)),
            }

    serving_rsu = next(
        (
            {
                "rsu_id": u["rsu_id"],
                "vehicle_count": u.get("vehicle_count", 0),
                "degraded_links": u.get("degraded_links", 0),
                "severe_road_count": u.get("severe_road_count", 0),
            }
            for u in uplinks
            if vid in [str(x) for x in u.get("vehicle_ids", [])]
        ),
        None,
    )

    my_traj = mob_preds.get(vid, [])
    my_mob_item = mob_items.get(vid)
    pred_payload = {
        "available": len(my_traj) > 0,
        "maneuver": my_mob_item.get("maneuver", "CRUISING") if my_mob_item else "SCANNING",
        "predicted_travel_5s_m": my_mob_item.get("predicted_travel_5s_m", 0.0) if my_mob_item else 0.0,
        "predicted_speed_3s_mps": my_mob_item.get("predicted_speed_3s_mps", round(e_spd, 2)) if my_mob_item else round(e_spd, 2),
        "predicted_speed_5s_mps": my_mob_item.get("predicted_speed_5s_mps", round(e_spd, 2)) if my_mob_item else round(e_spd, 2),
        "horizon": my_traj,
    }

    my_links.sort(
        key=lambda l: (
            0 if l["interaction_type"] == "ONCOMING" else (1 if l["interaction_type"] == "CROSSING" else 2),
            l.get("distance_m") if l.get("distance_m") is not None else 9999.0,
        )
    )

    return {
        "simulation_time": round(sim_time, 2),
        "vehicle": ego,
        "serving_rsu": serving_rsu,
        "next_signal": next_signal,
        "traffic_ahead": {
            "count": len(ahead_list),
            "stopped_count": stopped_ahead,
            "avg_speed_mps": avg_ahead_spd,
            "congestion_level": cong_ahead,
            "nearest": ahead_list[0] if ahead_list else None,
            "vehicles": ahead_list[:6],
        },
        "vehicles_behind": {
            "count": len(behind_list),
            "nearest": behind_list[0] if behind_list else None,
            "vehicles": behind_list[:6],
        },
        "oncoming_vehicles": {
            "count": len(oncoming_list),
            "nearest": oncoming_list[0] if oncoming_list else None,
            "vehicles": oncoming_list[:6],
        },
        "crossing_vehicles": {
            "count": len(crossing_list),
            "vehicles": crossing_list[:4],
        },
        "prediction": pred_payload,
        "v2x_links": my_links,
        "routing": {
            "verification": ver_decisions.get(vid),
            "dqn_selection": dqn_selections.get(vid),
            "openflow_rule": flows_by_vid.get(vid),
        },
    }


@app.get("/api/data/history")
def get_history_info():

    return {
        "file": str(CSV_FILE),
        "exists": CSV_FILE.exists(),
        "message": (
            "Vehicle history is saved to CSV."
            if CSV_FILE.exists()
            else "No history recorded yet. Start the simulation first."
        ),
    }


@app.get("/api/network")
def get_network():
    """Return road geometry from the existing SUMO network."""

    with state_lock:
        scenario_id = active_scenario
        network_file = SCENARIOS[scenario_id]["network"]

    if not network_file.exists():
        raise HTTPException(
            status_code=404,
            detail="SUMO network file not found.",
        )

    try:
        net = get_sumo_net(scenario_id)

        # Check whether the network has a real geographic projection.
        try:
            has_geo = bool(net.hasGeoProj())
        except Exception:
            has_geo = False

        def xy_to_lonlat(x, y):
            """Convert SUMO network XY to (lon, lat) if available."""
            if has_geo:
                try:
                    lon, lat = net.convertXY2LonLat(float(x), float(y))
                    return [round(lon, 7), round(lat, 7)]
                except Exception:
                    pass
            return None

        edges = []

        for edge in net.getEdges():
            # Skip internal junction connections.
            if edge.getFunction() == "internal":
                continue

            shape = edge.getShape()

            if len(shape) < 2:
                continue

            xy_shape = [
                [round(float(x), 3), round(float(y), 3)]
                for x, y in shape
            ]

            # Build lat/lon shape for Leaflet tile-based rendering.
            lonlat_shape = None
            if has_geo:
                converted = [xy_to_lonlat(x, y) for x, y in shape]
                if all(p is not None for p in converted):
                    lonlat_shape = converted

            lane_count = edge.getLaneNumber()
            road_width = sum(float(l.getWidth()) for l in edge.getLanes())
            edge_data = {
                "id": edge.getID(),
                "from": edge.getFromNode().getID(),
                "to": edge.getToNode().getID(),
                "shape": xy_shape,
                "length": round(float(edge.getLength()), 3),
                "lanes": int(lane_count),
                "width": round(road_width if road_width > 0 else 3.2 * max(lane_count, 1), 2),
                "speed_limit": round(float(edge.getSpeed()), 2),
            }

            if lonlat_shape:
                edge_data["shape_lonlat"] = lonlat_shape

            edges.append(edge_data)

        all_x = [x for edge in edges for x, y in edge["shape"]]
        all_y = [y for edge in edges for x, y in edge["shape"]]

        # Compute geo center for Leaflet initial view.
        geo_center = None
        if has_geo:
            cx = (min(all_x) + max(all_x)) / 2
            cy = (min(all_y) + max(all_y)) / 2
            geo_center = xy_to_lonlat(cx, cy)

        # Load architectural buildings/parks if scenario provides them
        buildings = []
        bldg_file = SCENARIOS[scenario_id].get("buildings")
        if bldg_file and bldg_file.is_file():
            try:
                raw_bldgs = json.loads(bldg_file.read_text(encoding="utf-8"))
                for b in raw_bldgs:
                    b_entry = dict(b)
                    if has_geo and b.get("shape"):
                        conv = [xy_to_lonlat(px, py) for px, py in b["shape"]]
                        if all(p is not None for p in conv):
                            b_entry["shape_lonlat"] = conv
                    buildings.append(b_entry)
            except Exception:
                pass

        return {
            "scenario": scenario_id,
            "scenario_name": SCENARIOS[scenario_id]["name"],
            "edge_count": len(edges),
            "edges": edges,
            "buildings": buildings,
            "traffic_lights": get_traffic_light_layout(scenario_id),
            "has_geo": has_geo,
            "geo_center": geo_center,  # [lon, lat] or None
            "bounds": {
                "min_x": min(all_x),
                "max_x": max(all_x),
                "min_y": min(all_y),
                "max_y": max(all_y),
            },
        }

    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Could not read SUMO network: {exc}",
        )

@app.get("/api/analytics/traffic")
def get_traffic_analytics():
    csv_file = DATA_DIR / "vehicle_data.csv"

    if not csv_file.exists():
        return {
            "total_records": 0,
            "unique_vehicles": 0,
            "history": []
        }

    grouped = defaultdict(list)
    unique_vehicles = set()
    total_records = 0

    with open(csv_file, "r", newline="") as file:
        reader = csv.DictReader(file)

        for row in reader:
            try:
                sim_time = float(row["simulation_time"])
                speed = float(row["speed"])
                vehicle_id = row["vehicle_id"]
            except (KeyError, ValueError, TypeError):
                continue

            grouped[sim_time].append(speed)
            unique_vehicles.add(vehicle_id)
            total_records += 1

    history = []

    for sim_time in sorted(grouped):
        speeds = grouped[sim_time]

        history.append({
            "simulation_time": sim_time,
            "vehicle_count": len(speeds),
            "average_speed": round(
                sum(speeds) / len(speeds), 2
            )
        })

    return {
        "total_records": total_records,
        "unique_vehicles": len(unique_vehicles),
        "history": history
    }


@app.get("/api/analytics/roads")
def get_road_congestion():
    with state_lock:
        return {
            "simulation_time": twin.get("simulation_time", 0),
            "roads": list(twin.get("roads", [])),
        }


# --------------------------------------------------
# SDN CONTROL PLANE ENDPOINTS
# --------------------------------------------------

@app.get("/api/sdn/status")
def get_sdn_status():
    """Return the centralized SDVN controller state, RSU uplink telemetry, and actuations."""
    with state_lock:
        flows_state = dict(twin.get("sdn_flows") or sdn_flow_controller.get_state())
        uplinks = list(twin.get("rsu_uplinks", []))
        active_rsus = sum(1 for u in uplinks if u.get("vehicle_count", 0) > 0)
        return {
            "enabled": sdn_flow_controller.enabled,
            "speed_control_enabled": sdn_enabled,
            "active_overrides": dict(sdn_overrides),
            "override_count": len(sdn_overrides),
            "signal_overrides": dict(sdn_signal_overrides),
            "signal_override_count": len(sdn_signal_overrides),
            "vehicle_reroute_count": sdn_vehicle_reroutes_total,
            "rsu_uplinks": uplinks,
            "rsu_uplink_stats": {
                "active_rsus": active_rsus,
                "total_rsus": len(uplinks),
                "packets_sent": rsu_uplink_stats.get("packets_sent", 0),
                "total_kb": round(rsu_uplink_stats.get("total_bytes", 0) / 1024.0, 1),
                "total_vehicle_reroutes": sdn_vehicle_reroutes_total,
            },
            "recent_decisions": list(sdn_log)[:30],
            **flows_state,
        }


@app.post("/api/sdn/enable")
def enable_sdn():
    """Activate the SDN flow-rule routing controller (DQN + TwinGate) and traffic controller."""
    global sdn_enabled
    with state_lock:
        sdn_enabled = True
        sdn_flow_controller.enabled = True
    return {
        "enabled": True,
        "message": "SDN OpenFlow routing (DQN + TwinGate) & traffic controller activated.",
    }


@app.post("/api/sdn/disable")
def disable_sdn():
    """Switch SDN flow plane back to baseline Shortest-ETX routing & disable speed overrides."""
    global sdn_enabled
    with state_lock:
        sdn_enabled = False
        sdn_flow_controller.enabled = False
        sdn_signal_overrides.clear()
    return {
        "enabled": False,
        "message": "SDN controller switched to baseline unverified Shortest-ETX routing.",
    }


# --------------------------------------------------
# DATA EXPORT ENDPOINT
# --------------------------------------------------

@app.get("/api/data/export")
def export_csv():
    """Stream the vehicle history CSV for download."""
    from fastapi.responses import FileResponse

    if not CSV_FILE.exists() or CSV_FILE.stat().st_size == 0:
        raise HTTPException(
            status_code=404,
            detail="No vehicle history recorded yet. Start the simulation first.",
        )
    return FileResponse(
        path=str(CSV_FILE),
        media_type="text/csv",
        filename="sdvn_vehicle_history.csv",
    )


@app.get("/api/data/stats")
def get_data_stats():
    """Return basic statistics about the saved CSV dataset."""
    if not CSV_FILE.exists():
        return {"exists": False, "rows": 0, "size_kb": 0, "file": str(CSV_FILE)}

    size_kb = round(CSV_FILE.stat().st_size / 1024, 1)
    rows = 0
    with CSV_FILE.open("r", newline="", encoding="utf-8") as f:
        rows = sum(1 for _ in f) - 1  # subtract header

    return {
        "exists": True,
        "rows": max(rows, 0),
        "size_kb": size_kb,
        "file": str(CSV_FILE),
    }


# --------------------------------------------------
# STEP-1 & STEP-2 ENDPOINTS: QOS PIPELINE + HMM
# --------------------------------------------------

@app.get("/api/qos/summary")
def get_qos_summary():
    """Return latest step-level QoS metrics (ETX, delay, jitter, loss, throughput, PDR, stability) + history."""
    with state_lock:
        return {
            "version": twin["version"],
            "simulation_time": twin["simulation_time"],
            "summary": dict(twin["qos_summary"]),
            "history": list(qos_history),
        }


@app.get("/api/qos/links")
def get_qos_links(limit: int = 240, include_vehicle: Optional[str] = None):
    """Return balanced live V2V/V2I links (prioritizing selected vehicle, oncoming & crossing links)."""
    if limit < 1 or limit > 500:
        raise HTTPException(status_code=400, detail="limit must be between 1 and 500.")
    with state_lock:
        all_links = list(twin["links"])

    chosen = []
    seen = set()

    def _add(link_rec):
        lid = link_rec.get("link_id")
        if lid in seen or len(chosen) >= limit:
            return
        seen.add(lid)
        chosen.append(link_rec)

    # 1. Always include links touching the user-selected vehicle
    if include_vehicle:
        inc = str(include_vehicle)
        for lk in sorted(all_links, key=lambda l: l.get("distance_m", 9999.0)):
            if str(lk.get("src_id")) == inc or str(lk.get("dst_id")) == inc:
                _add(lk)

    # 2. Prioritize closest oncoming opposite-direction V2V links (never starved by low-ETX same-dir)
    oncoming = sorted(
        [l for l in all_links if l.get("interaction_type") == "ONCOMING"],
        key=lambda l: (0 if l.get("is_approaching") else 1, l.get("distance_m", 9999.0)),
    )
    for lk in oncoming[: min(85, max(20, limit // 3))]:
        _add(lk)

    # 3. Include closest crossing intersection V2V links
    crossing = sorted(
        [l for l in all_links if l.get("interaction_type") == "CROSSING"],
        key=lambda l: l.get("distance_m", 9999.0),
    )
    for lk in crossing[: min(45, max(10, limit // 6))]:
        _add(lk)

    # 4. Fill remaining budget with best low-ETX links
    for lk in sorted(all_links, key=lambda l: (l.get("etx", 99.0), -l.get("snr_db", 0.0))):
        _add(lk)
        if len(chosen) >= limit:
            break

    return {
        "version": twin["version"],
        "simulation_time": twin["simulation_time"],
        "count": len(all_links),
        "oncoming_count": len(oncoming),
        "crossing_count": len(crossing),
        "links": chosen,
    }


@app.get("/api/qos/routes")
def get_qos_routes(limit: int = 100):
    """Return active baseline Vehicle-to-RSU multi-hop routes with end-to-end QoS metrics."""
    if limit < 1 or limit > 500:
        raise HTTPException(status_code=400, detail="limit must be between 1 and 500.")
    with state_lock:
        routes = sorted(twin["routes"], key=lambda r: (r.get("etx", 99.0), r.get("hops", 9)))
        return {
            "version": twin["version"],
            "simulation_time": twin["simulation_time"],
            "count": len(twin["routes"]),
            "routes": routes[:limit],
        }


@app.get("/api/hmm/status")
def get_hmm_status():
    """Return HMM model parameters, transition matrix, validation metrics, and live state summary."""
    with state_lock:
        model = hmm_tracker.model
        return {
            "summary": dict(twin["hmm_summary"]),
            "model": {
                "trained": model.trained,
                "state_names": HMM_STATE_NAMES,
                "transition_matrix": model.A.round(4).tolist(),
                "state_pdr_means": model.state_pdr_means.round(4).tolist(),
                "state_etx_means": model.state_etx_means.round(3).tolist(),
                "training_info": model.training_info,
            },
        }


@app.post("/api/hmm/train")
def train_hmm_endpoint():
    """Train/retrain the link-quality HMM from the recorded vehicle_data.csv trace."""
    if not CSV_FILE.exists() or CSV_FILE.stat().st_size == 0:
        raise HTTPException(
            status_code=404,
            detail="vehicle_data.csv not found or empty. Run a simulation first.",
        )

    with state_lock:
        scenario_id = active_scenario
        units = list(twin["roadside_units"]) or build_roadside_units(scenario_id)

    try:
        result = train_and_save_hmm(
            vehicle_csv=CSV_FILE,
            roadside_units=units,
            model_path=HMM_MODEL_FILE,
            n_iter=30,
        )
        reloaded = LinkQualityHMM.load(HMM_MODEL_FILE)
        with state_lock:
            hmm_tracker.set_model(reloaded)
            twin["hmm_summary"]["model_trained"] = reloaded.trained
        return {"message": "HMM trained and activated.", **result}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"HMM training failed: {exc}")


@app.get("/api/data/qos/export")
def export_link_qos_csv():
    """Stream the derived per-link QoS dataset CSV for offline ML (LSTM/DQN) & reporting."""
    from fastapi.responses import FileResponse

    if not LINK_QOS_CSV_FILE.exists() or LINK_QOS_CSV_FILE.stat().st_size == 0:
        raise HTTPException(
            status_code=404,
            detail="No link QoS data recorded yet. Start the simulation first.",
        )
    return FileResponse(
        path=str(LINK_QOS_CSV_FILE),
        media_type="text/csv",
        filename="sdvn_link_qos_data.csv",
    )


# --------------------------------------------------
# STEP-3 ENDPOINTS: LSTM VEHICLE MOBILITY PREDICTION
# --------------------------------------------------

@app.get("/api/mobility/predictions")
def get_mobility_predictions(include_geo: bool = False):
    """Return LSTM t+1..t+5s vehicle trajectory predictions and benchmark metrics."""
    with state_lock:
        summary = dict(twin["mobility_summary"])
        preds = dict(twin["mobility_predictions"])
        scenario_id = active_scenario
        version = twin["version"]
        sim_time = twin["simulation_time"]
        model = mobility_tracker.model

    geo_trajectories = {}
    if include_geo and preds:
        try:
            net = get_sumo_net(scenario_id)
            if net.hasGeoProj():
                for vid, pts in list(preds.items())[:50]:
                    geo_pts = []
                    for p in pts:
                        lon, lat = net.convertXY2LonLat(float(p["x"]), float(p["y"]))
                        geo_pts.append({
                            "step_offset": p["step_offset"],
                            "lat": round(lat, 7),
                            "lon": round(lon, 7),
                        })
                    geo_trajectories[vid] = geo_pts
        except Exception:
            pass

    return {
        "version": version,
        "simulation_time": sim_time,
        "summary": summary,
        "geo_trajectories": geo_trajectories,
        "model": {
            "trained": model.trained,
            "window_size": model.window_size,
            "horizon": model.horizon,
            "hidden_dim": model.hidden_dim,
            "training_info": model.training_info,
        },
    }


@app.post("/api/mobility/train")
def train_lstm_endpoint():
    """Train/retrain the LSTM mobility model from recorded vehicle_data.csv."""
    if not CSV_FILE.exists() or CSV_FILE.stat().st_size == 0:
        raise HTTPException(
            status_code=404,
            detail="vehicle_data.csv not found or empty. Run a simulation first.",
        )

    try:
        result = train_and_save_lstm(
            vehicle_csv=CSV_FILE,
            model_path=LSTM_MODEL_FILE,
            epochs=55,
            hidden_dim=48,
        )
        reloaded = LSTMMobilityPredictor.load(LSTM_MODEL_FILE)
        with state_lock:
            mobility_tracker.set_model(reloaded)
            twin["mobility_summary"]["model_trained"] = reloaded.trained
        return {"message": "LSTM mobility model trained and activated.", **result}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"LSTM training failed: {exc}")


# --------------------------------------------------
# STEP-4 ENDPOINTS: DIGITAL TWIN ROUTE VERIFICATION
# --------------------------------------------------

@app.get("/api/twin/route-verification")
def get_twin_route_verification():
    """Return latest Digital-Twin candidate-route simulation & SLA verification results."""
    with state_lock:
        return {
            "version": twin["version"],
            "simulation_time": twin["simulation_time"],
            "cumulative": dict(twin_verifier_totals),
            **twin["route_verification"],
        }


@app.post("/api/twin/verify-route")
def verify_candidate_route(payload: dict):
    """Simulate and verify a user/controller-supplied candidate route [src_veh, ..., rsu]."""
    path = payload.get("path")
    if not isinstance(path, list) or len(path) < 2:
        raise HTTPException(
            status_code=400,
            detail="Provide 'path' as a list of at least 2 node IDs, e.g. ['veh0', 'RSU-04'].",
        )

    with state_lock:
        vehicles_by_id = dict(twin["vehicles"])
        rsus_by_id = {r["rsu_id"]: r for r in twin["roadside_units"]}
        links = list(twin["links"])
        mob_preds = dict(twin["mobility_predictions"])

    _, edge_map = twin_verifier._build_lookup(links)
    result = twin_verifier.simulate_and_verify_path(
        path=[str(n) for n in path],
        edge_map=edge_map,
        vehicles_by_id=vehicles_by_id,
        rsus_by_id=rsus_by_id,
        mobility_predictions=mob_preds,
    )
    return result


# --------------------------------------------------
# STEP-5 ENDPOINTS: DQN ROUTE SELECTION + OPENFLOW SDN
# --------------------------------------------------

@app.get("/api/dqn/status")
def get_dqn_status():
    """Return DQN training status, held-out benchmark vs baseline, and live selections."""
    with state_lock:
        return {
            "version": twin["version"],
            "simulation_time": twin["simulation_time"],
            "trained": dqn_router.trained,
            "training_info": dqn_router.training_info,
            "routing": dict(twin["dqn_routing"]),
        }


@app.post("/api/dqn/train")
def train_dqn_endpoint():
    """Train/retrain the DQN route selector on recorded vehicle_data.csv and benchmark vs baseline."""
    if not CSV_FILE.exists() or CSV_FILE.stat().st_size == 0:
        raise HTTPException(
            status_code=404,
            detail="vehicle_data.csv not found or empty. Run a simulation first.",
        )

    with state_lock:
        scenario_id = active_scenario
        units = list(twin["roadside_units"]) or build_roadside_units(scenario_id)

    try:
        result = train_and_benchmark_dqn(
            vehicle_csv=CSV_FILE,
            roadside_units=units,
            hmm_model_path=HMM_MODEL_FILE,
            lstm_model_path=LSTM_MODEL_FILE,
            dqn_model_path=DQN_MODEL_FILE,
            benchmark_out_path=BENCHMARK_FILE,
        )
        reloaded = DQNRouteSelector.load(DQN_MODEL_FILE)
        with state_lock:
            globals()["dqn_router"] = reloaded
        return {"message": "DQN route selector trained and activated.", **result}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"DQN training failed: {exc}")


@app.get("/api/sdn/flows")
def get_sdn_flows():
    """Return active OpenFlow 1.3 flow table entries, counters, Ryu status, and events."""
    with state_lock:
        return {
            "version": twin["version"],
            "simulation_time": twin["simulation_time"],
            **dict(twin.get("sdn_flows") or sdn_flow_controller.get_state()),
        }


@app.post("/api/sdn/ryu")
def configure_ryu_bridge(payload: dict):
    """Enable/disable live OpenFlow REST sync to an external Ryu controller."""
    enabled = bool(payload.get("enabled", False))
    ryu_url = payload.get("ryu_url")
    with state_lock:
        return sdn_flow_controller.configure_ryu(enabled=enabled, ryu_url=ryu_url)


@app.get("/api/sdn/ryu/export")
def export_ryu_openflow_dump():
    """Export active OpenFlow 1.3 flow table in ryu.app.ofctl_rest JSON format."""
    with state_lock:
        return sdn_flow_controller.get_openflow_dump()


@app.post("/api/sdn/ryu/sync")
def sync_ryu_openflow_flows(payload: Optional[dict] = None):
    """Probe Ryu ofctl_rest and push all active OpenFlow 1.3 flow entries."""
    with state_lock:
        if payload and payload.get("ryu_url"):
            sdn_flow_controller.ryu_base_url = str(payload["ryu_url"]).rstrip("/")
        return sdn_flow_controller.sync_all_to_ryu()


@app.get("/api/metrics/scalability")
def get_scalability_metrics():
    """Return live rolling p50/p95/p99 latency telemetry, RSU handovers, and offline benchmark."""
    benchmark = None
    if SCALABILITY_BENCHMARK_FILE.is_file():
        try:
            benchmark = json.loads(SCALABILITY_BENCHMARK_FILE.read_text(encoding="utf-8"))
        except Exception:
            benchmark = None
    with state_lock:
        live = scalability_profiler.get_live_metrics()
        of_stats = dict(sdn_flow_controller.stats)
        veh_count = twin["vehicle_count"]
        link_count = len(twin.get("links", []))
    return {
        "vehicle_count": veh_count,
        "link_count": link_count,
        "openflow_stats": of_stats,
        "live": live,
        "benchmark": benchmark,
    }


@app.get("/api/security/status")
def get_security_status():
    """Return Zero-Trust beacon monitor trust scores, quarantined nodes, and attack events."""
    with state_lock:
        st = security_monitor.get_status()
        active_ids = sorted(twin["vehicles"].keys())[:50]
    return {**st, "active_vehicle_ids": active_ids}


@app.post("/api/security/inject")
def inject_security_attack(payload: dict):
    """Inject a live spoofed/Sybil/jamming attack on a vehicle for Zero-Trust demo."""
    vehicle_id = payload.get("vehicle_id")
    attack_type = str(payload.get("attack_type", "GPS_SPOOF")).upper()
    with state_lock:
        if not vehicle_id:
            if not twin["vehicles"]:
                raise HTTPException(status_code=400, detail="No active vehicles to target. Start the simulation first.")
            vehicle_id = sorted(twin["vehicles"].keys())[0]
        sim_t = float(twin.get("simulation_time", 0.0))
        try:
            atk = security_monitor.inject_attack(str(vehicle_id), attack_type, simulation_time=sim_t)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    return {"message": f"Injected {attack_type} on vehicle {vehicle_id}.", "attack": atk}


@app.post("/api/security/clear")
def clear_security_attacks(payload: Optional[dict] = None):
    """Clear one or all injected telemetry attacks and restore trust scores."""
    vid = payload.get("vehicle_id") if payload else None
    with state_lock:
        return security_monitor.clear_attacks(vehicle_id=str(vid) if vid else None)


@app.post("/api/vehicles/{vehicle_id}/reroute")
def reroute_vehicle_tap_to_go(vehicle_id: str, payload: dict):
    """Queue an interactive Tap-to-Go destination edge reroute for a live SUMO vehicle."""
    target_edge = str(payload.get("target_edge", "")).strip()
    if not target_edge:
        raise HTTPException(status_code=400, detail="target_edge is required.")
    with state_lock:
        if twin["status"] not in ("running", "paused"):
            raise HTTPException(status_code=409, detail="Simulation must be running to reroute a vehicle.")
        if vehicle_id not in twin["vehicles"]:
            raise HTTPException(status_code=404, detail=f"Vehicle '{vehicle_id}' not found.")
        pending_vehicle_reroutes.append({
            "vehicle_id": str(vehicle_id),
            "target_edge": target_edge,
            "requested_at": datetime.now(timezone.utc).isoformat(),
        })
    return {
        "message": f"Queued Tap-to-Go reroute for vehicle {vehicle_id} → {target_edge}.",
        "vehicle_id": str(vehicle_id),
        "target_edge": target_edge,
    }


@app.get("/api/twin/replay-gate")
def get_shadow_replay_gate():
    """Return latest Mini Cloud Twin edge-case shadow replay gate result."""
    if SHADOW_GATE_FILE.is_file():
        return json.loads(SHADOW_GATE_FILE.read_text(encoding="utf-8"))
    return {"verdict": "NOT_RUN", "scenarios": []}


@app.post("/api/twin/replay-gate")
def trigger_shadow_replay_gate():
    """Run 5 edge-case shadow replay scenarios comparing Candidate vs Baseline policy."""
    report = run_shadow_replay_gate(
        hmm_model=hmm_tracker.model,
        lstm_model=mobility_tracker.model,
        dqn_model=dqn_router,
    )
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    SHADOW_GATE_FILE.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


@app.get("/api/benchmark")
def get_sdvn_benchmark():
    """Return latest comparative QoS benchmark (Baseline Shortest-ETX vs SDVN DQN+Twin)."""
    if BENCHMARK_FILE.is_file():
        return json.loads(BENCHMARK_FILE.read_text(encoding="utf-8"))
    return dqn_router.training_info.get("eval_comparison", {})


@app.get("/api/traffic-lights")
def get_traffic_lights():
    """Return live traffic light signal states for intersections."""
    with state_lock:
        return {
            "version": twin["version"],
            "simulation_time": twin["simulation_time"],
            "traffic_lights": list(twin.get("traffic_lights", [])),
        }


@app.websocket("/ws/twin")
async def websocket_twin_stream(websocket: WebSocket):
    """Push real-time vehicle, signal, and sync state frames (~6 Hz) for smooth 3D Tesla view."""
    await websocket.accept()
    last_sent_version = -1
    try:
        while True:
            payload = None
            with state_lock:
                cur_ver = twin["version"]
                if cur_ver != last_sent_version or last_sent_version == -1:
                    last_sent_version = cur_ver
                    payload = {
                        "type": "twin_frame",
                        "status": twin["status"],
                        "scenario": active_scenario,
                        "scenario_name": SCENARIOS[active_scenario]["name"],
                        "simulation_time": twin["simulation_time"],
                        "version": cur_ver,
                        "vehicles": list(twin["vehicles"].values()),
                        "traffic_lights": list(twin.get("traffic_lights", [])),
                        "twin_health": get_twin_health(),
                        "roadside": dict(twin["roadside_summary"]),
                    }
            if payload is not None:
                await websocket.send_json(payload)
            await asyncio.sleep(0.08)
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
