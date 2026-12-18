"""
SDVN Step-4 Module: Digital-Twin Candidate-Route Simulation & Verification Gate.

Before committing any routing or SDN flow-rule decision, the Digital Twin:
  1. Generates up to K distinct loop-free candidate paths (Vehicle -> RSU)
     over the live V2V/V2I link graph.
  2. Rolls node positions forward over virtual horizon t+1..t+3s using Step-3
     LSTM mobility predictions and re-evaluates physical wireless geometry
     (distance, SNR, LET, PDR, ETX, delay, throughput).
  3. Fuses physical future link rollouts with Step-2 HMM state transition
     forecasts (predicted PDR, ETX, and link-break risk).
  4. Enforces SLA verification gates (horizon survival, min PDR, max delay,
     max break risk) and produces VERIFIED vs REJECTED decisions with reasons.
"""

from __future__ import annotations

import heapq
import math
from typing import Dict, List, Optional, Tuple

from src.qos_pipeline import (
    V2I_RANGE_M,
    V2V_RANGE_M,
    compute_link_expiration_time,
    compute_link_qos,
    velocity_components,
)

DEFAULT_HORIZON = 3
DEFAULT_K_CANDIDATES = 4


class TwinRouteVerifier:
    """Simulates candidate routes forward in virtual time and verifies SLA compliance."""

    def __init__(
        self,
        horizon: int = DEFAULT_HORIZON,
        k_candidates: int = DEFAULT_K_CANDIDATES,
        min_pdr_sla: float = 0.55,
        max_delay_sla_ms: float = 120.0,
        max_break_prob_sla: float = 0.45,
        v2v_range_m: float = V2V_RANGE_M,
        v2i_range_m: float = V2I_RANGE_M,
    ) -> None:
        self.horizon = horizon
        self.k_candidates = k_candidates
        self.min_pdr_sla = min_pdr_sla
        self.max_delay_sla_ms = max_delay_sla_ms
        self.max_break_prob_sla = max_break_prob_sla
        self.v2v_range_m = v2v_range_m
        self.v2i_range_m = v2i_range_m

    @staticmethod
    def _build_lookup(
        links: List[dict],
    ) -> Tuple[Dict[str, List[Tuple[str, dict]]], Dict[Tuple[str, str], dict]]:
        adj: Dict[str, List[Tuple[str, dict]]] = {}
        edge_map: Dict[Tuple[str, str], dict] = {}
        for link in links:
            u, v = link["src_id"], link["dst_id"]
            adj.setdefault(u, []).append((v, link))
            adj.setdefault(v, []).append((u, link))
            edge_map[(u, v)] = link
            edge_map[(v, u)] = link
        return adj, edge_map

    def find_k_candidate_paths(
        self,
        src_vehicle_id: str,
        adj: Dict[str, List[Tuple[str, dict]]],
        max_hops: int = 6,
    ) -> List[List[str]]:
        """
        Discover up to K diverse loop-free paths from src_vehicle_id to any online RSU
        using edge-penalized Dijkstra.
        """
        candidates: List[List[str]] = []
        seen_tuples = set()
        edge_penalties: Dict[Tuple[str, str], float] = {}

        for _ in range(self.k_candidates * 2):
            if len(candidates) >= self.k_candidates:
                break

            # Dijkstra from src_vehicle_id -> nearest RSU with accumulated diversity penalties
            dist_cost: Dict[str, float] = {src_vehicle_id: 0.0}
            parent: Dict[str, str] = {}
            pq: List[Tuple[float, int, str]] = [(0.0, 0, src_vehicle_id)]
            found_rsu: Optional[str] = None

            while pq:
                cost, hops, node = heapq.heappop(pq)
                if str(node).startswith("RSU-"):
                    found_rsu = node
                    break
                if hops >= max_hops or cost > dist_cost.get(node, float("inf")):
                    continue

                for nbr, link in adj.get(node, []):
                    # Do not transit through an intermediate RSU
                    if hops > 0 and str(node).startswith("RSU-"):
                        continue
                    key = (min(node, nbr), max(node, nbr))
                    penalty = edge_penalties.get(key, 0.0)
                    w = link["etx"] + 0.05 * link["delay_ms"] + penalty
                    nc = cost + w
                    if nc < dist_cost.get(nbr, float("inf")):
                        dist_cost[nbr] = nc
                        parent[nbr] = node
                        heapq.heappush(pq, (nc, hops + 1, nbr))

            if found_rsu is None:
                break

            # Reconstruct path
            path = [found_rsu]
            curr = found_rsu
            while curr != src_vehicle_id and curr in parent:
                curr = parent[curr]
                path.append(curr)
            path.reverse()

            if path[0] != src_vehicle_id or len(path) < 2:
                break

            path_t = tuple(path)
            if path_t not in seen_tuples:
                seen_tuples.add(path_t)
                candidates.append(path)

            # Penalize links in the discovered path to uncover alternate topologies
            for a, b in zip(path[:-1], path[1:]):
                key = (min(a, b), max(a, b))
                edge_penalties[key] = edge_penalties.get(key, 0.0) + 4.5

        return candidates

    def _node_state_at_step(
        self,
        node_id: str,
        step_h: int,
        vehicles_by_id: Dict[str, dict],
        rsus_by_id: Dict[str, dict],
        mobility_predictions: Dict[str, List[dict]],
    ) -> Optional[Tuple[float, float, float, float]]:
        """Return predicted (x, y, vx, vy) at future step offset step_h (0 = now)."""
        node_key = str(node_id)
        if node_key.startswith("RSU-"):
            rsu = rsus_by_id.get(node_key)
            if not rsu:
                return None
            return float(rsu["x"]), float(rsu["y"]), 0.0, 0.0

        v = vehicles_by_id.get(node_key) or vehicles_by_id.get(node_id)
        if not v:
            return None

        x0, y0 = float(v["x"]), float(v["y"])
        vx0, vy0 = velocity_components(v.get("speed", 0.0), v.get("angle", 0.0))
        if step_h == 0:
            return x0, y0, vx0, vy0

        traj = mobility_predictions.get(node_key) or mobility_predictions.get(node_id)
        if traj and len(traj) >= step_h:
            pt = traj[step_h - 1]
            x_h, y_h = float(pt["x"]), float(pt["y"])
            if step_h == 1:
                vx_h, vy_h = x_h - x0, y_h - y0
            else:
                prev_pt = traj[step_h - 2]
                vx_h = x_h - float(prev_pt["x"])
                vy_h = y_h - float(prev_pt["y"])
            return x_h, y_h, vx_h, vy_h

        # Fallback: constant-velocity rollout
        return x0 + vx0 * step_h, y0 + vy0 * step_h, vx0, vy0

    def simulate_and_verify_path(
        self,
        path: List[str],
        edge_map: Dict[Tuple[str, str], dict],
        vehicles_by_id: Dict[str, dict],
        rsus_by_id: Dict[str, dict],
        mobility_predictions: Dict[str, List[dict]],
    ) -> dict:
        """
        Simulate a candidate path forward across t+1..t+horizon and check Twin SLA gates.
        """
        if len(path) < 2:
            return {
                "path": path,
                "status": "REJECTED",
                "rejection_reasons": ["Path has fewer than 2 nodes"],
            }

        hop_links: List[dict] = []
        for a, b in zip(path[:-1], path[1:]):
            link = edge_map.get((a, b))
            if link is None:
                return {
                    "path": path,
                    "status": "REJECTED",
                    "rejection_reasons": [f"Missing active link {a} -> {b}"],
                }
            hop_links.append(link)

        # Current baseline QoS (at t=0)
        cur_etx = sum(l["etx"] for l in hop_links)
        cur_delay = sum(l["delay_ms"] for l in hop_links)
        cur_pdr = 1.0
        for l in hop_links:
            cur_pdr *= l["pdr"]

        # Virtual future rollout for h = 1..self.horizon
        step_pdrs: List[float] = []
        step_etxs: List[float] = []
        step_delays: List[float] = []
        step_tps: List[float] = []
        step_stabs: List[float] = []
        min_pred_let = float("inf")
        break_step: Optional[int] = None
        break_link: Optional[str] = None
        max_hmm_break_prob = 0.0
        max_hmm_risk_prob = 0.0

        for l in hop_links:
            h_pred = l.get("hmm", {}).get("horizons", {}).get(str(self.horizon))
            if h_pred:
                max_hmm_break_prob = max(max_hmm_break_prob, float(h_pred.get("break_prob", 0.0)))
                max_hmm_risk_prob = max(max_hmm_risk_prob, float(h_pred.get("risk_prob", 0.0)))

        for h in range(1, self.horizon + 1):
            hop_pdr_prod = 1.0
            hop_etx_sum = 0.0
            hop_delay_sum = 0.0
            hop_tp_min = float("inf")
            hop_stab_min = 1.0
            step_broken = False

            for a, b, orig_link in zip(path[:-1], path[1:], hop_links):
                st_a = self._node_state_at_step(
                    a, h, vehicles_by_id, rsus_by_id, mobility_predictions
                )
                st_b = self._node_state_at_step(
                    b, h, vehicles_by_id, rsus_by_id, mobility_predictions
                )
                if st_a is None or st_b is None:
                    step_broken = True
                    break

                ax, ay, avx, avy = st_a
                bx, by, bvx, bvy = st_b
                dist_h = math.hypot(ax - bx, ay - by)
                radio_range = (
                    self.v2i_range_m
                    if (str(a).startswith("RSU-") or str(b).startswith("RSU-"))
                    else self.v2v_range_m
                )

                if dist_h > radio_range:
                    step_broken = True
                    if break_step is None:
                        break_step = h
                        break_link = orig_link["link_id"]
                    break

                let_h, rel_v_h, close_h = compute_link_expiration_time(
                    ax, ay, avx, avy, bx, by, bvx, bvy, radio_range
                )
                min_pred_let = min(min_pred_let, let_h)
                density = int(orig_link.get("local_density", 1))
                phys_q = compute_link_qos(
                    distance_m=dist_h,
                    rel_speed_mps=rel_v_h,
                    closing_rate_mps=close_h,
                    let_s=let_h,
                    src_density=density,
                    dst_density=density,
                )

                # Blend LSTM physical rollout with HMM probabilistic state transition forecast
                hmm_h = orig_link.get("hmm", {}).get("horizons", {}).get(str(h))
                if hmm_h:
                    blended_pdr = 0.65 * phys_q["pdr"] + 0.35 * float(hmm_h["predicted_pdr"])
                    blended_etx = 0.65 * phys_q["etx"] + 0.35 * float(hmm_h["predicted_etx"])
                else:
                    blended_pdr = phys_q["pdr"]
                    blended_etx = phys_q["etx"]

                hop_pdr_prod *= max(0.01, min(0.999, blended_pdr))
                hop_etx_sum += blended_etx
                hop_delay_sum += phys_q["delay_ms"]
                hop_tp_min = min(hop_tp_min, phys_q["throughput_mbps"])
                hop_stab_min = min(hop_stab_min, phys_q["link_stability"])

            if step_broken:
                step_pdrs.append(0.0)
                step_etxs.append(50.0)
                step_delays.append(250.0)
                step_tps.append(0.0)
                step_stabs.append(0.0)
            else:
                step_pdrs.append(hop_pdr_prod)
                step_etxs.append(hop_etx_sum)
                step_delays.append(hop_delay_sum)
                step_tps.append(hop_tp_min / max(1.0, 0.65 * len(hop_links)))
                step_stabs.append(hop_stab_min)

        survives = break_step is None
        sim_pdr = sum(step_pdrs) / len(step_pdrs)
        sim_loss_pct = (1.0 - sim_pdr) * 100.0
        sim_etx = sum(step_etxs) / len(step_etxs)
        sim_delay = sum(step_delays) / len(step_delays)
        delay_series = [cur_delay] + step_delays
        sim_jitter = sum(
            abs(delay_series[idx] - delay_series[idx - 1])
            for idx in range(1, len(delay_series))
        ) / max(len(delay_series) - 1, 1)
        sim_tp = sum(step_tps) / len(step_tps)

        base_stab = sum(step_stabs) / len(step_stabs)
        survival_bonus = 1.0 if survives else 0.15
        sim_stability = max(
            0.0,
            min(1.0, (0.6 * base_stab + 0.4 * (1.0 - max_hmm_break_prob)) * survival_bonus),
        )

        # SLA verification gates
        rejection_reasons: List[str] = []
        if not survives:
            rejection_reasons.append(
                f"Predicted link break on {break_link} at t+{break_step}s"
            )
        if sim_pdr < self.min_pdr_sla:
            rejection_reasons.append(
                f"Predicted PDR {sim_pdr * 100:.1f}% < {self.min_pdr_sla * 100:.0f}% SLA"
            )
        if sim_delay > self.max_delay_sla_ms:
            rejection_reasons.append(
                f"Predicted delay {sim_delay:.1f} ms > {self.max_delay_sla_ms:.0f} ms SLA"
            )
        if max_hmm_break_prob > self.max_break_prob_sla:
            rejection_reasons.append(
                f"HMM 3s break risk {max_hmm_break_prob * 100:.0f}% > {self.max_break_prob_sla * 100:.0f}% cap"
            )

        verified = len(rejection_reasons) == 0

        # Multi-objective Twin verification score (higher is better)
        score = (
            0.35 * sim_pdr
            + 0.25 * sim_stability
            + 0.20 * min(1.0, sim_tp / 8.0)
            + 0.10 * min(1.0, len(hop_links) / max(sim_etx, 1.0))
            + 0.10 * max(0.0, 1.0 - sim_delay / 150.0)
        )
        if not verified:
            score *= 0.4

        return {
            "path": path,
            "target_rsu": path[-1],
            "hops": len(hop_links),
            "status": "VERIFIED" if verified else "REJECTED",
            "verified": verified,
            "rejection_reasons": rejection_reasons,
            "twin_score": round(score, 4),
            "survives_horizon": survives,
            "break_step": break_step,
            "current_pdr": round(cur_pdr, 4),
            "current_etx": round(cur_etx, 3),
            "current_delay_ms": round(cur_delay, 2),
            "sim_pdr": round(sim_pdr, 4),
            "sim_packet_loss_pct": round(sim_loss_pct, 2),
            "sim_etx": round(sim_etx, 3),
            "sim_delay_ms": round(sim_delay, 2),
            "sim_jitter_ms": round(sim_jitter, 2),
            "sim_throughput_mbps": round(sim_tp, 3),
            "sim_stability": round(sim_stability, 4),
            "min_pred_let_s": round(0.0 if min_pred_let == float("inf") else min_pred_let, 2),
            "max_hmm_break_prob": round(max_hmm_break_prob, 4),
            "max_hmm_risk_prob": round(max_hmm_risk_prob, 4),
        }

    def verify_active_routes(
        self,
        vehicles: List[dict],
        roadside_units: List[dict],
        links: List[dict],
        baseline_routes: List[dict],
        mobility_predictions: Dict[str, List[dict]],
    ) -> dict:
        """
        Evaluate K candidate routes per active vehicle and compare:
          - Unverified Baseline Shortest-ETX route (Step 1)
          - Digital-Twin Verified Optimal route (Step 4)
        """
        if not links or not vehicles:
            return {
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

        adj, edge_map = self._build_lookup(links)
        vehicles_by_id = {v["vehicle_id"]: v for v in vehicles}
        rsus_by_id = {r["rsu_id"]: r for r in roadside_units}
        baseline_by_vid = {r["vehicle_id"]: r for r in baseline_routes}

        decisions: List[dict] = []
        total_candidates = 0
        verified_candidates = 0
        rejected_candidates = 0
        baseline_failures_caught = 0
        reroutes_triggered = 0

        base_pdrs, ver_pdrs = [], []
        base_etxs, ver_etxs = [], []
        base_delays, ver_delays = [], []
        base_stabs, ver_stabs = [], []

        for vid, base_route in baseline_by_vid.items():
            base_path = list(base_route["path"])
            candidates = self.find_k_candidate_paths(vid, adj)
            if base_path not in candidates:
                candidates.insert(0, base_path)

            sim_results = []
            for p in candidates[: self.k_candidates]:
                res = self.simulate_and_verify_path(
                    p, edge_map, vehicles_by_id, rsus_by_id, mobility_predictions
                )
                sim_results.append(res)
                total_candidates += 1
                if res["verified"]:
                    verified_candidates += 1
                else:
                    rejected_candidates += 1

            # Baseline result (the first path matching base_path)
            base_eval = next(
                (r for r in sim_results if r["path"] == base_path), sim_results[0]
            )
            if not base_eval["verified"]:
                baseline_failures_caught += 1

            # Choose best VERIFIED candidate with hysteresis: keep baseline if it is already
            # VERIFIED unless an alternate verified path beats it by >= 0.05 twin_score.
            verified_pool = [r for r in sim_results if r["verified"]]
            pool = verified_pool if verified_pool else sim_results
            best_candidate = max(pool, key=lambda r: r["twin_score"])
            if (
                base_eval["verified"]
                and best_candidate["path"] != base_path
                and best_candidate["twin_score"] < base_eval["twin_score"] + 0.05
            ):
                chosen = base_eval
            else:
                chosen = best_candidate

            rerouted = chosen["path"] != base_path
            if rerouted:
                reroutes_triggered += 1

            base_pdrs.append(base_eval["sim_pdr"])
            ver_pdrs.append(chosen["sim_pdr"])
            base_etxs.append(base_eval["sim_etx"])
            ver_etxs.append(chosen["sim_etx"])
            base_delays.append(base_eval["sim_delay_ms"])
            ver_delays.append(chosen["sim_delay_ms"])
            base_stabs.append(base_eval["sim_stability"])
            ver_stabs.append(chosen["sim_stability"])

            decisions.append({
                "vehicle_id": vid,
                "baseline_path": base_path,
                "baseline_status": base_eval["status"],
                "baseline_rejection_reasons": base_eval["rejection_reasons"],
                "baseline_sim_pdr": base_eval["sim_pdr"],
                "baseline_sim_etx": base_eval["sim_etx"],
                "chosen_path": chosen["path"],
                "chosen_status": chosen["status"],
                "chosen_target_rsu": chosen["target_rsu"],
                "chosen_hops": chosen["hops"],
                "chosen_sim_pdr": chosen["sim_pdr"],
                "chosen_sim_etx": chosen["sim_etx"],
                "chosen_sim_delay_ms": chosen["sim_delay_ms"],
                "chosen_sim_jitter_ms": chosen["sim_jitter_ms"],
                "chosen_sim_throughput_mbps": chosen["sim_throughput_mbps"],
                "chosen_sim_stability": chosen["sim_stability"],
                "chosen_twin_score": chosen["twin_score"],
                "rerouted": rerouted,
                "candidate_count": len(sim_results),
                "candidates": sim_results,
            })

        def _mean(xs: List[float], digits: int = 4) -> float:
            return round(sum(xs) / len(xs), digits) if xs else 0.0

        b_pdr = _mean(base_pdrs, 4)
        v_pdr = _mean(ver_pdrs, 4)
        pdr_gain = round((v_pdr - b_pdr) * 100.0, 2)

        # Sort decisions so rerouted or caught-failure examples appear first for clear visibility
        decisions.sort(
            key=lambda d: (
                0 if d["rerouted"] else 1,
                0 if d["baseline_status"] == "REJECTED" else 1,
                -d["chosen_twin_score"],
            )
        )

        return {
            "vehicles_evaluated": len(decisions),
            "candidates_simulated": total_candidates,
            "verified_count": verified_candidates,
            "rejected_count": rejected_candidates,
            "baseline_failures_caught": baseline_failures_caught,
            "reroutes_triggered": reroutes_triggered,
            "sla_policy": {
                "horizon_s": self.horizon,
                "min_pdr": self.min_pdr_sla,
                "max_delay_ms": self.max_delay_sla_ms,
                "max_break_prob": self.max_break_prob_sla,
            },
            "comparison": {
                "baseline_sim_pdr": b_pdr,
                "verified_sim_pdr": v_pdr,
                "pdr_gain_pct": pdr_gain,
                "baseline_sim_etx": _mean(base_etxs, 3),
                "verified_sim_etx": _mean(ver_etxs, 3),
                "baseline_sim_delay_ms": _mean(base_delays, 2),
                "verified_sim_delay_ms": _mean(ver_delays, 2),
                "baseline_sim_stability": _mean(base_stabs, 4),
                "verified_sim_stability": _mean(ver_stabs, 4),
            },
            "decisions": decisions[:50],
        }
