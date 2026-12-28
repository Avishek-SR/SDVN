"""
SDVN Tier-2 Profiler: Real-Time Scalability, Latency & RSU Handover Telemetry.

Records bounded rolling wall-clock latency distributions (p50 / p95 / p99 ms)
for every stage of the cyber-physical pipeline:
  - collect_ms      (TraCI read + vehicle normalization)
  - security_ms     (Zero-Trust beacon anomaly validation)
  - qos_ms          (V2V/V2I topology + SNR/PDR/ETX/LET)
  - hmm_ms          (Online HMM filtering + multi-horizon risk)
  - lstm_ms         (Multi-horizon LSTM trajectory inference)
  - twin_verify_ms  (Digital-Twin SLA verification gate)
  - dqn_ms          (DQN candidate Q-scoring & selection)
  - openflow_ms     (OpenFlow 1.3 flow-table reconciliation)
  - total_ml_ms     (End-to-end 1 Hz SDVN AI decision time)

Also tracks V2I RSU-boundary handovers and OpenFlow control-plane overhead.
"""

from __future__ import annotations

from collections import deque
from datetime import datetime, timezone
from typing import Deque, Dict, List

import numpy as np

STAGE_KEYS = (
    "collect_ms",
    "security_ms",
    "qos_ms",
    "hmm_ms",
    "lstm_ms",
    "twin_verify_ms",
    "dqn_ms",
    "openflow_ms",
    "total_ml_ms",
)


def _percentiles(values: Deque[float]) -> dict:
    if not values:
        return {"samples": 0, "mean": 0.0, "p50": 0.0, "p95": 0.0, "p99": 0.0, "max": 0.0}
    arr = np.asarray(values, dtype=np.float64)
    return {
        "samples": int(arr.size),
        "mean": round(float(np.mean(arr)), 3),
        "p50": round(float(np.percentile(arr, 50)), 3),
        "p95": round(float(np.percentile(arr, 95)), 3),
        "p99": round(float(np.percentile(arr, 99)), 3),
        "max": round(float(np.max(arr)), 3),
    }


class ScalabilityProfiler:
    """Tracks live Digital Twin latency percentiles, OpenFlow overhead, and V2I handovers."""

    def __init__(self, window: int = 120) -> None:
        self.window = int(window)
        self.stages: Dict[str, Deque[float]] = {k: deque(maxlen=self.window) for k in STAGE_KEYS}
        self.timeline: Deque[dict] = deque(maxlen=80)
        self._last_serving_rsu: Dict[str, str] = {}
        self.handovers_total: int = 0
        self.handover_events: Deque[dict] = deque(maxlen=40)
        self._first_sim_time: float = -1.0
        self._last_sim_time: float = 0.0

    def reset(self) -> None:
        for dq in self.stages.values():
            dq.clear()
        self.timeline.clear()
        self._last_serving_rsu.clear()
        self.handovers_total = 0
        self.handover_events.clear()
        self._first_sim_time = -1.0
        self._last_sim_time = 0.0

    def record_collect(self, collect_ms: float) -> None:
        self.stages["collect_ms"].append(max(0.0, float(collect_ms)))

    def record_ml_tick(
        self,
        simulation_time: float,
        vehicle_count: int,
        link_count: int,
        stage_ms: Dict[str, float],
        of_ops_this_tick: int,
        of_bytes_this_tick: int,
    ) -> None:
        if self._first_sim_time < 0:
            self._first_sim_time = float(simulation_time)
        self._last_sim_time = float(simulation_time)

        total = 0.0
        for key in STAGE_KEYS:
            if key in stage_ms:
                val = max(0.0, float(stage_ms[key]))
                self.stages[key].append(val)
                if key not in ("collect_ms", "total_ml_ms"):
                    total += val
        if "total_ml_ms" in stage_ms:
            total = float(stage_ms["total_ml_ms"])
        else:
            self.stages["total_ml_ms"].append(total)

        self.timeline.append({
            "t": round(float(simulation_time), 1),
            "vehicles": int(vehicle_count),
            "links": int(link_count),
            "total_ml_ms": round(total, 2),
            "qos_ms": round(float(stage_ms.get("qos_ms", 0.0)), 2),
            "hmm_ms": round(float(stage_ms.get("hmm_ms", 0.0)), 2),
            "lstm_ms": round(float(stage_ms.get("lstm_ms", 0.0)), 2),
            "twin_verify_ms": round(float(stage_ms.get("twin_verify_ms", 0.0)), 2),
            "dqn_ms": round(float(stage_ms.get("dqn_ms", 0.0)), 2),
            "openflow_ms": round(float(stage_ms.get("openflow_ms", 0.0)), 2),
            "of_ops": int(of_ops_this_tick),
            "of_bytes": int(of_bytes_this_tick),
        })

    def track_handovers(self, simulation_time: float, observed_units: List[dict]) -> int:
        """Count vehicle migrations between nearest/serving RSUs."""
        current_map: Dict[str, str] = {}
        for unit in observed_units:
            rid = str(unit.get("rsu_id", ""))
            for vid in unit.get("vehicle_ids", []):
                svid = str(vid)
                if svid not in current_map:
                    current_map[svid] = rid

        now_iso = datetime.now(timezone.utc).isoformat()
        new_handovers = 0
        for vid, new_rsu in current_map.items():
            old_rsu = self._last_serving_rsu.get(vid)
            if old_rsu and old_rsu != new_rsu:
                self.handovers_total += 1
                new_handovers += 1
                self.handover_events.appendleft({
                    "vehicle_id": vid,
                    "from_rsu": old_rsu,
                    "to_rsu": new_rsu,
                    "simulation_time": round(float(simulation_time), 2),
                    "timestamp": now_iso,
                })
        self._last_serving_rsu = current_map
        return new_handovers

    def get_live_metrics(self) -> dict:
        elapsed_min = max(1.0 / 60.0, (self._last_sim_time - max(0.0, self._first_sim_time)) / 60.0) if self._first_sim_time >= 0 else 1.0
        return {
            "stage_latency_ms": {k: _percentiles(dq) for k, dq in self.stages.items()},
            "handovers_total": self.handovers_total,
            "handovers_per_min": round(self.handovers_total / elapsed_min, 2) if self._first_sim_time >= 0 else 0.0,
            "recent_handovers": list(self.handover_events)[:15],
            "timeline": list(self.timeline),
        }
