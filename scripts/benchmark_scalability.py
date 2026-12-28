"""
SDVN Tier-2 Scalability & Control-Plane Latency Benchmark Runner.

Synthesizes realistic Smart City traffic snapshots at 50, 150, 300, and 500
vehicles using the actual city.net.xml geometry and RSU placements, then runs
the REAL SDVN pipeline engines for multiple 1 Hz ticks per scale:
  - ZeroTrustBeaconMonitor
  - QoSPipeline
  - LinkHMMTracker (trained model)
  - VehicleMobilityTracker (trained LSTM model)
  - TwinRouteVerifier
  - DQNRouteSelector (trained model)
  - SDNFlowController

Writes exact measured p50 / p95 / p99 latencies, link counts, OpenFlow ops/s,
control bytes/s, and RSU handover counts to results/scalability_benchmark.json.
"""

from __future__ import annotations

import json
import math
import random
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import numpy as np  # noqa: E402
import sumolib  # noqa: E402

from src.dqn_router import DQNRouteSelector  # noqa: E402
from src.hmm_predictor import LinkHMMTracker, LinkQualityHMM  # noqa: E402
from src.lstm_mobility import LSTMMobilityPredictor, VehicleMobilityTracker  # noqa: E402
from src.qos_pipeline import QoSPipeline  # noqa: E402
from src.scalability_profiler import ScalabilityProfiler  # noqa: E402
from src.sdn_controller import SDNFlowController  # noqa: E402
from src.security_monitor import ZeroTrustBeaconMonitor  # noqa: E402
from src.twin_verifier import TwinRouteVerifier  # noqa: E402

NET_FILE = ROOT / "simulation_city" / "city.net.xml"
MODELS_DIR = ROOT / "models"
OUT_FILE = ROOT / "results" / "scalability_benchmark.json"


def _load_city_geometry():
    net = sumolib.net.readNet(str(NET_FILE))
    edges = []
    for edge in net.getEdges():
        eid = edge.getID()
        if eid.startswith(":"):
            continue
        shape = edge.getShape()
        if len(shape) >= 2:
            edges.append((eid, shape, edge.getLength()))
    (xmin, ymin), (xmax, ymax) = net.getBBoxXY()
    # Deterministic 10-RSU layout spanning city grid
    rsus = []
    cols, rows = 5, 2
    for r in range(rows):
        for c in range(cols):
            rx = xmin + (c + 0.5) * (xmax - xmin) / cols
            ry = ymin + (r + 0.5) * (ymax - ymin) / rows
            rsus.append({
                "rsu_id": f"RSU-{len(rsus)+1:02d}",
                "x": round(rx, 2),
                "y": round(ry, 2),
                "coverage_radius_m": 350.0,
                "status": "online",
                "vehicle_ids": [],
                "observed_vehicle_count": 0,
            })
    return edges, rsus


def _spawn_fleet(n_vehicles: int, edges: list, seed: int = 42) -> list:
    rng = random.Random(seed + n_vehicles)
    fleet = []
    for i in range(n_vehicles):
        eid, shape, _ = rng.choice(edges)
        seg = rng.randrange(len(shape) - 1)
        x1, y1 = shape[seg]
        x2, y2 = shape[seg + 1]
        t = rng.random()
        dx, dy = x2 - x1, y2 - y1
        seg_len = max(1e-3, math.hypot(dx, dy))
        ux, uy = dx / seg_len, dy / seg_len
        ang = math.degrees(math.atan2(ux, uy)) % 360.0
        spd = rng.uniform(3.0, 14.0)
        fleet.append({
            "vehicle_id": f"v{i}",
            "road_id": eid,
            "lane_id": f"{eid}_0",
            "x": x1 + t * dx,
            "y": y1 + t * dy,
            "ux": ux,
            "uy": uy,
            "speed": spd,
            "angle": ang,
            "acceleration": rng.uniform(-0.8, 0.8),
        })
    return fleet


def _advance_fleet(fleet: list, dt: float = 1.0) -> dict:
    out = {}
    for v in fleet:
        v["x"] += v["ux"] * v["speed"] * dt
        v["y"] += v["uy"] * v["speed"] * dt
        out[v["vehicle_id"]] = {
            "vehicle_id": v["vehicle_id"],
            "vehicle_type": "car",
            "x": round(v["x"], 3),
            "y": round(v["y"], 3),
            "speed": round(v["speed"], 3),
            "angle": round(v["angle"], 3),
            "acceleration": round(v["acceleration"], 3),
            "road_id": v["road_id"],
            "lane_id": v["lane_id"],
        }
    return out


def _assign_rsus(rsus_template: list, vehicles_by_id: dict) -> list:
    units = [{**r, "vehicle_ids": [], "observed_vehicle_count": 0} for r in rsus_template]
    for vid, v in vehicles_by_id.items():
        best = None
        best_d = 350.0
        for u in units:
            d = math.hypot(v["x"] - u["x"], v["y"] - u["y"])
            if d <= best_d:
                best_d = d
                best = u
        if best is not None:
            best["vehicle_ids"].append(vid)
            best["observed_vehicle_count"] += 1
    return units


def run_scale_point(n_vehicles: int, edges: list, rsus_template: list, hmm_model, lstm_model, dqn_model, ticks: int = 8) -> dict:
    qos = QoSPipeline()
    hmm = LinkHMMTracker(model=hmm_model)
    mob = VehicleMobilityTracker(model=lstm_model)
    verifier = TwinRouteVerifier()
    sec = ZeroTrustBeaconMonitor()
    sdn = SDNFlowController()
    profiler = ScalabilityProfiler(window=60)
    fleet = _spawn_fleet(n_vehicles, edges)

    prev_preds = {}
    last_links = 0
    last_routes = 0
    total_of_ops = 0
    total_of_bytes = 0
    measured_ticks = 0

    for step in range(ticks):
        sim_t = float(step + 1)
        raw_vehs = _advance_fleet(fleet, dt=1.0)
        units = _assign_rsus(rsus_template, raw_vehs)
        profiler.track_handovers(sim_t, units)
        ts = datetime.now(timezone.utc).isoformat()

        t_start = time.perf_counter()

        t0 = time.perf_counter()
        sanitized, q_ids, _ = sec.evaluate_batch(sim_t, raw_vehs, prev_preds)
        sec_ms = (time.perf_counter() - t0) * 1000.0

        t0 = time.perf_counter()
        raw_links, routes, _ = qos.process_step(sim_t, sanitized.values(), units, ts)
        qos_ms = (time.perf_counter() - t0) * 1000.0

        t0 = time.perf_counter()
        ann_links, _ = hmm.update_and_predict(raw_links)
        hmm_ms = (time.perf_counter() - t0) * 1000.0

        t0 = time.perf_counter()
        mob_preds, _ = mob.update_and_predict(sanitized.values())
        lstm_ms = (time.perf_counter() - t0) * 1000.0
        prev_preds = mob_preds

        t0 = time.perf_counter()
        ver_vehs = [v for vid, v in sanitized.items() if vid not in q_ids]
        ver = verifier.verify_active_routes(
            vehicles=ver_vehs,
            roadside_units=units,
            links=ann_links,
            baseline_routes=routes,
            mobility_predictions=mob_preds,
        )
        ver_ms = (time.perf_counter() - t0) * 1000.0

        t0 = time.perf_counter()
        dqn_res = dqn_model.select_routes_for_step(ver, enforce_twin_gate=True)
        dqn_ms = (time.perf_counter() - t0) * 1000.0

        t0 = time.perf_counter()
        sdn.reconcile_routes(sim_t, dqn_res, routes)
        of_ms = (time.perf_counter() - t0) * 1000.0

        total_ms = (time.perf_counter() - t_start) * 1000.0

        last_links = len(ann_links)
        last_routes = len(routes)
        # Skip step 0 (cold flow table) for steady-state percentile reporting
        if step >= 1:
            profiler.record_ml_tick(
                simulation_time=sim_t,
                vehicle_count=n_vehicles,
                link_count=last_links,
                stage_ms={
                    "security_ms": sec_ms,
                    "qos_ms": qos_ms,
                    "hmm_ms": hmm_ms,
                    "lstm_ms": lstm_ms,
                    "twin_verify_ms": ver_ms,
                    "dqn_ms": dqn_ms,
                    "openflow_ms": of_ms,
                    "total_ml_ms": total_ms,
                },
                of_ops_this_tick=sdn.stats["last_step_ops"],
                of_bytes_this_tick=sdn.stats["last_step_bytes"],
            )
            total_of_ops += sdn.stats["last_step_ops"]
            total_of_bytes += sdn.stats["last_step_bytes"]
            measured_ticks += 1

    live = profiler.get_live_metrics()
    return {
        "vehicles": n_vehicles,
        "links": last_links,
        "routed_vehicles": last_routes,
        "ticks_measured": measured_ticks,
        "realtime_1hz_ok": live["stage_latency_ms"]["total_ml_ms"]["p95"] < 1000.0,
        "total_ml_ms": live["stage_latency_ms"]["total_ml_ms"],
        "stages_p50_ms": {k: v["p50"] for k, v in live["stage_latency_ms"].items() if k not in ("collect_ms", "total_ml_ms")},
        "stages_p95_ms": {k: v["p95"] for k, v in live["stage_latency_ms"].items() if k not in ("collect_ms", "total_ml_ms")},
        "of_ops_per_sec": round(total_of_ops / max(1, measured_ticks), 2),
        "of_bytes_per_sec": round(total_of_bytes / max(1, measured_ticks), 1),
        "handovers_observed": live["handovers_total"],
    }


def main() -> None:
    edges, rsus = _load_city_geometry()
    hmm_model = LinkQualityHMM.load(MODELS_DIR / "hmm_link_model.json")
    lstm_model = LSTMMobilityPredictor.load(MODELS_DIR / "lstm_mobility_model.json")
    dqn_model = DQNRouteSelector.load(MODELS_DIR / "dqn_router_model.json")

    scales = [50, 150, 300, 500]
    results = []
    for n in scales:
        print(f"Benchmarking N={n} vehicles...", flush=True)
        pt = run_scale_point(n, edges, rsus, hmm_model, lstm_model, dqn_model, ticks=8)
        results.append(pt)
        print(
            f"  links={pt['links']} p50={pt['total_ml_ms']['p50']}ms p95={pt['total_ml_ms']['p95']}ms "
            f"p99={pt['total_ml_ms']['p99']}ms of_ops/s={pt['of_ops_per_sec']}",
            flush=True,
        )

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "scenario": "city (sumo city.net.xml geometry, 10 RSUs)",
        "ticks_per_scale": 7,
        "scales": results,
    }
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"Saved {OUT_FILE}", flush=True)


if __name__ == "__main__":
    main()
