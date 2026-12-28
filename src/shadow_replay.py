"""
SDVN Mini "Cloud Twin": Edge-Case Scenario Replay & Shadow Model Promotion Gate.

Inspired by fleet-scale shadow simulation before OTA policy rollout:
Replays 5 rare/hazardous traffic & V2X edge cases through the real SDVN
pipeline engines (ZeroTrustBeaconMonitor, QoSPipeline, LinkHMMTracker,
VehicleMobilityTracker, TwinRouteVerifier, DQNRouteSelector) comparing:
  - Baseline Policy: Shortest-ETX unverified routing (no Twin Gate, no Zero-Trust)
  - Candidate Policy: Active DQN + Twin SLA Verification Gate + Zero-Trust RSU

Returns per-scenario pass/fail metrics and an explicit PROMOTE / HOLD verdict
so reviewers can verify whether updated model weights actually improve safety
and reliability before deployment.
"""

from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Dict, List

from src.dqn_router import DQNRouteSelector
from src.hmm_predictor import LinkHMMTracker
from src.lstm_mobility import VehicleMobilityTracker
from src.qos_pipeline import QoSPipeline
from src.security_monitor import ZeroTrustBeaconMonitor
from src.twin_verifier import TwinRouteVerifier


def _make_rsus() -> List[dict]:
    return [
        {"rsu_id": "RSU-01", "x": 120.0, "y": 120.0, "coverage_radius_m": 350.0, "vehicle_ids": [], "observed_vehicle_count": 0},
        {"rsu_id": "RSU-02", "x": 420.0, "y": 120.0, "coverage_radius_m": 350.0, "vehicle_ids": [], "observed_vehicle_count": 0},
        {"rsu_id": "RSU-03", "x": 270.0, "y": 320.0, "coverage_radius_m": 350.0, "vehicle_ids": [], "observed_vehicle_count": 0},
    ]


def _assign_rsus(rsus: List[dict], vehicles: Dict[str, dict]) -> List[dict]:
    out = [{**r, "vehicle_ids": [], "observed_vehicle_count": 0} for r in rsus]
    for vid, v in vehicles.items():
        best, bd = None, 350.0
        for u in out:
            d = math.hypot(v["x"] - u["x"], v["y"] - u["y"])
            if d <= bd:
                bd, best = d, u
        if best is not None:
            best["vehicle_ids"].append(vid)
            best["observed_vehicle_count"] += 1
    return out


def _eval_scenario(
    name: str,
    description: str,
    frames: List[Dict[str, dict]],
    rsus_per_frame: List[List[dict]],
    hmm_model,
    lstm_model,
    dqn_model: DQNRouteSelector,
    inject_spoof_vid: str | None = None,
    attack_type: str = "GPS_SPOOF",
) -> dict:
    qos = QoSPipeline()
    hmm = LinkHMMTracker(model=hmm_model)
    mob = VehicleMobilityTracker(model=lstm_model)
    verifier = TwinRouteVerifier()
    sec = ZeroTrustBeaconMonitor()

    base_pdrs, cand_pdrs = [], []
    base_stabs, cand_stabs = [], []
    failures_caught = 0
    quarantined_seen = set()
    prev_preds = {}

    for idx, veh_map in enumerate(frames):
        sim_t = float(idx + 1)
        if inject_spoof_vid and idx == 2 and inject_spoof_vid in veh_map:
            sec.inject_attack(inject_spoof_vid, attack_type, simulation_time=sim_t)

        sanitized, q_ids, _ = sec.evaluate_batch(sim_t, veh_map, prev_preds)
        quarantined_seen |= q_ids
        units = _assign_rsus(rsus_per_frame[idx], sanitized)
        ts = datetime.now(timezone.utc).isoformat()

        raw_links, routes, qos_summary = qos.process_step(sim_t, sanitized.values(), units, ts)
        ann_links, _ = hmm.update_and_predict(raw_links)
        mob_preds, _ = mob.update_and_predict(sanitized.values())
        prev_preds = mob_preds

        trusted_vehs = [v for vid, v in sanitized.items() if vid not in q_ids]
        trusted_links = [lk for lk in ann_links if lk["src_id"] not in q_ids and lk["dst_id"] not in q_ids]
        trusted_routes = [r for r in routes if r["vehicle_id"] not in q_ids]

        ver = verifier.verify_active_routes(
            vehicles=trusted_vehs,
            roadside_units=units,
            links=trusted_links,
            baseline_routes=trusted_routes,
            mobility_predictions=mob_preds,
        )
        dqn_res = dqn_model.select_routes_for_step(ver, enforce_twin_gate=True)

        if idx >= 2:
            # Apples-to-apples comparison: both Baseline ETX and Candidate DQN+Twin
            # are evaluated under the same HMM+LSTM future simulated channel horizon.
            comp = ver.get("comparison") or {}
            base_pdrs.append(float(comp.get("baseline_sim_pdr", qos_summary.get("pdr", 0.0))))
            base_stabs.append(float(comp.get("baseline_sim_stability", qos_summary.get("route_stability", 0.0))))
            cand_pdrs.append(float(dqn_res.get("dqn_avg_pdr", comp.get("verified_sim_pdr", 0.0))))
            cand_stabs.append(float(dqn_res.get("dqn_avg_stability", comp.get("verified_sim_stability", 0.0))))
            failures_caught += int(ver.get("baseline_failures_caught", 0))

    avg = lambda xs: round(sum(xs) / len(xs), 4) if xs else 0.0
    b_pdr, c_pdr = avg(base_pdrs), avg(cand_pdrs)
    b_stab, c_stab = avg(base_stabs), avg(cand_stabs)
    spoof_blocked = (inject_spoof_vid in quarantined_seen) if inject_spoof_vid else None
    passed = (c_pdr >= b_pdr - 0.03) and (c_stab >= b_stab - 0.03) and (spoof_blocked is not False)

    return {
        "scenario": name,
        "description": description,
        "baseline_pdr": b_pdr,
        "candidate_pdr": c_pdr,
        "pdr_delta": round(c_pdr - b_pdr, 4),
        "baseline_stability": b_stab,
        "candidate_stability": c_stab,
        "stability_delta": round(c_stab - b_stab, 4),
        "baseline_failures_caught": failures_caught,
        "spoof_blocked": spoof_blocked,
        "status": "PASS" if passed else "WARN",
    }


def _gen_linear_frames(n_frames: int, builder) -> List[Dict[str, dict]]:
    return [builder(t) for t in range(n_frames)]


def run_shadow_replay_gate(hmm_model, lstm_model, dqn_model: DQNRouteSelector) -> dict:
    """Execute 5 rare edge-case scenarios and return PROMOTE/HOLD rollout verdict."""
    base_rsus = _make_rsus()
    rsus_normal = [base_rsus for _ in range(7)]

    # 1. Sudden gridlock braking platoon
    def gridlock_builder(t: int) -> Dict[str, dict]:
        out = {}
        for i in range(14):
            spd = 11.0 if t < 2 else max(0.0, 2.0 - (t - 2) * 0.8)
            x = 90.0 + i * 24.0 + min(t, 2) * 11.0 + max(0, t - 2) * spd
            out[f"g{i}"] = {"vehicle_id": f"g{i}", "vehicle_type": "car", "x": x, "y": 120.0 + (i % 2) * 3.5, "speed": spd, "acceleration": -4.5 if t == 2 else 0.0, "angle": 90.0, "road_id": "E_0", "lane_id": "E_0_0"}
        return out

    # 2. High-speed oncoming opposite-direction plume (fast link decay)
    def oncoming_builder(t: int) -> Dict[str, dict]:
        out = {}
        for i in range(6):
            out[f"east{i}"] = {"vehicle_id": f"east{i}", "vehicle_type": "car", "x": 60.0 + i * 28.0 + t * 14.0, "y": 118.0, "speed": 14.0, "acceleration": 0.0, "angle": 90.0, "road_id": "E_1", "lane_id": "E_1_0"}
            out[f"west{i}"] = {"vehicle_id": f"west{i}", "vehicle_type": "car", "x": 480.0 - i * 28.0 - t * 14.0, "y": 124.0, "speed": 14.0, "acceleration": 0.0, "angle": 270.0, "road_id": "W_1", "lane_id": "W_1_0"}
        return out

    # 3. RSU-01 blackout failover (drop RSU-01 at t>=3)
    rsus_blackout = [base_rsus if t < 3 else base_rsus[1:] for t in range(7)]

    def blackout_builder(t: int) -> Dict[str, dict]:
        out = {}
        for i in range(12):
            out[f"b{i}"] = {"vehicle_id": f"b{i}", "vehicle_type": "car", "x": 110.0 + i * 26.0 + t * 6.0, "y": 130.0 + (i % 3) * 18.0, "speed": 6.0, "acceleration": 0.0, "angle": 90.0, "road_id": "E_2", "lane_id": "E_2_0"}
        return out

    # 4. GPS spoofing ghost-car attack
    # 5. Sybil / jamming beacon flood attack
    def clean_corridor(t: int) -> Dict[str, dict]:
        out = {}
        for i in range(10):
            out[f"s{i}"] = {"vehicle_id": f"s{i}", "vehicle_type": "car", "x": 100.0 + i * 32.0 + t * 9.0, "y": 140.0, "speed": 9.0, "acceleration": 0.1, "angle": 90.0, "road_id": "E_3", "lane_id": "E_3_0"}
        return out

    results = [
        _eval_scenario("Sudden Gridlock Braking", "14-car platoon slams brakes from 11 m/s to standstill", _gen_linear_frames(7, gridlock_builder), rsus_normal, hmm_model, lstm_model, dqn_model),
        _eval_scenario("Oncoming High-Speed Plume", "Opposite-direction 28 m/s closing rate stress test", _gen_linear_frames(7, oncoming_builder), rsus_normal, hmm_model, lstm_model, dqn_model),
        _eval_scenario("RSU-01 Blackout Failover", "Primary RSU drops offline at t=3s; multi-hop V2V reroute", _gen_linear_frames(7, blackout_builder), rsus_blackout, hmm_model, lstm_model, dqn_model),
        _eval_scenario("GPS Spoof Ghost Attack", "Malicious relay teleports +100m off true trajectory", _gen_linear_frames(7, clean_corridor), rsus_normal, hmm_model, lstm_model, dqn_model, inject_spoof_vid="s3", attack_type="GPS_SPOOF"),
        _eval_scenario("Sybil / Jamming Flood", "Abnormal >14 Hz beacon flood injected at relay s4", _gen_linear_frames(7, clean_corridor), rsus_normal, hmm_model, lstm_model, dqn_model, inject_spoof_vid="s4", attack_type="SYBIL_JAM"),
    ]

    passed_count = sum(1 for r in results if r["status"] == "PASS")
    verdict = "PROMOTE" if passed_count >= 4 else "HOLD"
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "model_version": "dqn-v2-twin-gate",
        "scenarios_total": len(results),
        "scenarios_passed": passed_count,
        "verdict": verdict,
        "avg_pdr_delta": round(sum(r["pdr_delta"] for r in results) / len(results), 4),
        "avg_stability_delta": round(sum(r["stability_delta"] for r in results) / len(results), 4),
        "total_failures_caught": sum(r["baseline_failures_caught"] for r in results),
        "scenarios": results,
    }
