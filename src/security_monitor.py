"""
SDVN Tier-2 Security Module: Zero-Trust RSU Beacon & Anomaly Defense.

Validates every vehicle's reported telemetry at the serving RSU BEFORE it
enters the Digital Twin, QoS graph, or DQN routing plane. Uses a dual
physics + ML verification stack:
  1. LSTM Prediction Residual Check: flags sudden position spoofing / ghost
     cars whose reported (x, y) diverges sharply from the trained LSTM t+1s
     trajectory forecast.
  2. Kinematic Consistency Check: flags physically impossible displacement,
     acceleration (|a| > 12 m/s^2), or speed-vs-displacement mismatch.
  3. Sybil / Beacon-Flood Anomaly Check: flags abnormal beacon burst rates
     (> 10 Hz) or high-frequency oscillatory spoofing/jamming signatures.

Compromised vehicles have their trust score decayed and are quarantined once
trust < 0.50, preventing poisoned telemetry from skewing DQN/OpenFlow routes.
"""

from __future__ import annotations

import math
from collections import deque
from datetime import datetime, timezone
from typing import Deque, Dict, List, Optional, Set, Tuple

ATTACK_TYPES = ("GPS_SPOOF", "SPEED_SPOOF", "SYBIL_JAM")

# Physical & ML detection thresholds
LSTM_POS_RESIDUAL_MAX_M = 22.0
KINEMATIC_ACCEL_MAX_MPS2 = 12.0
SPEED_DISPLACEMENT_ERR_MAX_MPS = 14.0
MAX_NORMAL_BEACON_HZ = 10.0
QUARANTINE_THRESHOLD = 0.50
TRUST_RECOVERY_PER_SEC = 0.06


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


class ZeroTrustBeaconMonitor:
    """RSU-side Zero-Trust telemetry verifier with live attack injection for demos."""

    def __init__(self) -> None:
        self._prev_obs: Dict[str, dict] = {}
        self.trust_scores: Dict[str, float] = {}
        self.quarantined_ids: Set[str] = set()
        self.active_attacks: Dict[str, dict] = {}
        self.event_log: Deque[dict] = deque(maxlen=120)
        self.stats = {
            "total_evaluated": 0,
            "total_anomalies_flagged": 0,
            "gps_spoof_detected": 0,
            "speed_spoof_detected": 0,
            "sybil_jam_detected": 0,
            "true_positives": 0,
            "false_positives": 0,
            "false_negatives": 0,
        }

    def reset(self) -> None:
        self._prev_obs.clear()
        self.trust_scores.clear()
        self.quarantined_ids.clear()
        self.active_attacks.clear()
        self.event_log.clear()
        self.stats = {
            "total_evaluated": 0,
            "total_anomalies_flagged": 0,
            "gps_spoof_detected": 0,
            "speed_spoof_detected": 0,
            "sybil_jam_detected": 0,
            "true_positives": 0,
            "false_positives": 0,
            "false_negatives": 0,
        }

    def inject_attack(
        self,
        vehicle_id: str,
        attack_type: str = "GPS_SPOOF",
        simulation_time: float = 0.0,
    ) -> dict:
        """Inject a synthetic V2X telemetry attack on a target vehicle."""
        vid = str(vehicle_id)
        atk = str(attack_type).upper()
        if atk not in ATTACK_TYPES:
            raise ValueError(f"attack_type must be one of {ATTACK_TYPES}")
        record = {
            "vehicle_id": vid,
            "attack_type": atk,
            "injected_at_sim_s": round(float(simulation_time), 2),
            "injected_at_utc": datetime.now(timezone.utc).isoformat(),
            "tick_count": 0,
        }
        self.active_attacks[vid] = record
        self.event_log.appendleft({
            "event": "ATTACK_INJECTED",
            "vehicle_id": vid,
            "attack_type": atk,
            "reason": f"Live demo fault injected ({atk})",
            "trust_score": round(self.trust_scores.get(vid, 1.0), 3),
            "simulation_time": round(float(simulation_time), 2),
            "timestamp": record["injected_at_utc"],
        })
        return dict(record)

    def clear_attacks(self, vehicle_id: Optional[str] = None) -> dict:
        """Clear one or all injected attacks and restore trust scores."""
        if vehicle_id:
            vid = str(vehicle_id)
            self.active_attacks.pop(vid, None)
            self.quarantined_ids.discard(vid)
            self.trust_scores[vid] = 1.0
        else:
            for vid in list(self.active_attacks.keys()):
                self.quarantined_ids.discard(vid)
                self.trust_scores[vid] = 1.0
            self.active_attacks.clear()
            self.quarantined_ids.clear()
            for vid in list(self.trust_scores.keys()):
                self.trust_scores[vid] = 1.0
        return self.get_status()

    def _apply_attack_perturbation(self, veh: dict, atk: dict) -> dict:
        """Apply realistic spoofed beacon values onto a shallow copy."""
        spoofed = dict(veh)
        atk["tick_count"] = atk.get("tick_count", 0) + 1
        tick = atk["tick_count"]
        atk_type = atk["attack_type"]

        if atk_type == "GPS_SPOOF":
            # Ghost-car position teleport (+95..+125 m off true trajectory)
            shift_x = 92.0 + 18.0 * math.sin(tick * 0.9)
            shift_y = -68.0 + 15.0 * math.cos(tick * 0.7)
            spoofed["x"] = round(float(veh["x"]) + shift_x, 3)
            spoofed["y"] = round(float(veh["y"]) + shift_y, 3)
            spoofed["beacon_rate_hz"] = 2.0
        elif atk_type == "SPEED_SPOOF":
            # Impossible speed & acceleration report (fake emergency brake / overspeed)
            sign = 1.0 if tick % 2 == 1 else -1.0
            spoofed["speed"] = round(max(0.0, float(veh["speed"]) + 28.0), 3)
            spoofed["acceleration"] = round(sign * 19.5, 3)
            spoofed["beacon_rate_hz"] = 3.0
        elif atk_type == "SYBIL_JAM":
            # Rapid beacon flood + alternating jitter + jamming flag
            jitter = 26.0 if tick % 2 == 1 else -26.0
            spoofed["x"] = round(float(veh["x"]) + jitter, 3)
            spoofed["y"] = round(float(veh["y"]) - jitter * 0.75, 3)
            spoofed["beacon_rate_hz"] = round(14.5 + (tick % 4) * 1.5, 1)
            spoofed["jamming_flag"] = True
        return spoofed

    def evaluate_batch(
        self,
        simulation_time: float,
        vehicles_by_id: Dict[str, dict],
        prev_mobility_preds: Optional[Dict[str, List[dict]]] = None,
    ) -> Tuple[Dict[str, dict], Set[str], dict]:
        """
        Verify every vehicle's telemetry at RSU ingestion.

        Returns:
          (sanitized_vehicles, quarantined_ids, security_summary)
        """
        preds_map = prev_mobility_preds or {}
        now_iso = datetime.now(timezone.utc).isoformat()
        sanitized: Dict[str, dict] = {}
        active_vids = set(str(k) for k in vehicles_by_id.keys())

        # Remove departed vehicles from tracking maps (keep stats/events)
        for departed in [k for k in self._prev_obs if k not in active_vids]:
            self._prev_obs.pop(departed, None)
            self.quarantined_ids.discard(departed)

        flagged_this_step: List[dict] = []

        for raw_vid, true_veh in vehicles_by_id.items():
            vid = str(raw_vid)
            atk = self.active_attacks.get(vid)
            reported = self._apply_attack_perturbation(true_veh, atk) if atk else dict(true_veh)
            rx = float(reported["x"])
            ry = float(reported["y"])
            r_spd = float(reported.get("speed", 0.0))
            r_acc = float(reported.get("acceleration", 0.0))
            beacon_hz = float(reported.get("beacon_rate_hz", 1.0))

            self.stats["total_evaluated"] += 1
            flags: List[str] = []
            lstm_residual_m: Optional[float] = None
            kinematic_err_m = 0.0

            # Check 1: LSTM t+1s trajectory forecast residual
            pred_seq = preds_map.get(vid)
            if pred_seq:
                p1 = pred_seq[0]
                px = float(p1.get("x", rx))
                py = float(p1.get("y", ry))
                lstm_residual_m = math.hypot(rx - px, ry - py)
                if lstm_residual_m > LSTM_POS_RESIDUAL_MAX_M:
                    flags.append("GPS_SPOOF")

            # Check 2: Physical kinematic displacement & acceleration consistency
            prev = self._prev_obs.get(vid)
            if prev is not None:
                dt = max(0.25, float(simulation_time) - float(prev["t"]))
                disp = math.hypot(rx - prev["x"], ry - prev["y"])
                max_plausible_disp = max(18.0, prev["speed"] * dt * 2.2 + 0.5 * KINEMATIC_ACCEL_MAX_MPS2 * dt * dt + 10.0)
                if disp > max_plausible_disp:
                    kinematic_err_m = disp - max_plausible_disp
                    if "GPS_SPOOF" not in flags:
                        flags.append("GPS_SPOOF")
                est_spd = disp / dt
                if abs(r_acc) > KINEMATIC_ACCEL_MAX_MPS2 or (dt >= 0.8 and abs(r_spd - est_spd) > SPEED_DISPLACEMENT_ERR_MAX_MPS):
                    flags.append("SPEED_SPOOF")

            elif abs(r_acc) > KINEMATIC_ACCEL_MAX_MPS2:
                flags.append("SPEED_SPOOF")

            # Check 3: Sybil / beacon flood / jamming signature
            if beacon_hz > MAX_NORMAL_BEACON_HZ or reported.get("jamming_flag"):
                flags.append("SYBIL_JAM")

            # Update trust score & quarantine status
            prev_trust = self.trust_scores.get(vid, 1.0)
            if flags:
                penalty = 0.45 if "GPS_SPOOF" in flags or "SYBIL_JAM" in flags else 0.35
                trust = _clamp(prev_trust - penalty, 0.0, 1.0)
                self.stats["total_anomalies_flagged"] += 1
                for fl in flags:
                    if fl == "GPS_SPOOF":
                        self.stats["gps_spoof_detected"] += 1
                    elif fl == "SPEED_SPOOF":
                        self.stats["speed_spoof_detected"] += 1
                    elif fl == "SYBIL_JAM":
                        self.stats["sybil_jam_detected"] += 1
                if atk is not None:
                    self.stats["true_positives"] += 1
                else:
                    self.stats["false_positives"] += 1
            else:
                trust = _clamp(prev_trust + TRUST_RECOVERY_PER_SEC, 0.0, 1.0)
                if atk is not None:
                    self.stats["false_negatives"] += 1

            self.trust_scores[vid] = trust
            was_quarantined = vid in self.quarantined_ids
            is_quarantined = trust < QUARANTINE_THRESHOLD
            if is_quarantined:
                self.quarantined_ids.add(vid)
            elif trust >= 0.72:
                self.quarantined_ids.discard(vid)

            if flags:
                detail_parts = []
                if lstm_residual_m is not None and lstm_residual_m > LSTM_POS_RESIDUAL_MAX_M:
                    detail_parts.append(f"LSTM err {lstm_residual_m:.1f}m")
                if kinematic_err_m > 0:
                    detail_parts.append(f"jump +{kinematic_err_m:.1f}m")
                if "SPEED_SPOOF" in flags:
                    detail_parts.append(f"a={r_acc:.1f}m/s², v={r_spd:.1f}m/s")
                if "SYBIL_JAM" in flags:
                    detail_parts.append(f"rate={beacon_hz:.1f}Hz")
                ev = {
                    "event": "QUARANTINED" if (is_quarantined and not was_quarantined) else "ANOMALY_FLAGGED",
                    "vehicle_id": vid,
                    "attack_type": flags[0],
                    "flags": flags,
                    "reason": " · ".join(detail_parts) or "Telemetry anomaly",
                    "trust_score": round(trust, 3),
                    "simulation_time": round(float(simulation_time), 2),
                    "timestamp": now_iso,
                }
                self.event_log.appendleft(ev)
                flagged_this_step.append(ev)

            # Store clean physical state as previous observation if quarantined (prevents poison loop)
            if is_quarantined:
                self._prev_obs[vid] = {
                    "t": float(simulation_time),
                    "x": float(true_veh["x"]),
                    "y": float(true_veh["y"]),
                    "speed": float(true_veh.get("speed", 0.0)),
                }
            else:
                self._prev_obs[vid] = {
                    "t": float(simulation_time),
                    "x": rx,
                    "y": ry,
                    "speed": r_spd,
                }

            # Keep true coordinates for Twin display while marking security metadata
            out_veh = dict(true_veh)
            out_veh["security"] = {
                "trust_score": round(trust, 3),
                "status": "QUARANTINED" if is_quarantined else ("SUSPECT" if flags or trust < 0.85 else "TRUSTED"),
                "attack_flags": flags,
                "injected_attack": atk["attack_type"] if atk else None,
                "lstm_residual_m": round(lstm_residual_m, 2) if lstm_residual_m is not None else None,
                "beacon_rate_hz": round(beacon_hz, 1),
            }
            sanitized[vid] = out_veh

        summary = self.get_summary()
        summary["flagged_this_step"] = len(flagged_this_step)
        return sanitized, set(self.quarantined_ids), summary

    def get_summary(self) -> dict:
        tp = self.stats["true_positives"]
        fp = self.stats["false_positives"]
        fn = self.stats["false_negatives"]
        precision = tp / (tp + fp) if (tp + fp) > 0 else 1.0
        recall = tp / (tp + fn) if (tp + fn) > 0 else 1.0
        return {
            "active_attacks": len(self.active_attacks),
            "quarantined_count": len(self.quarantined_ids),
            "quarantined_ids": sorted(self.quarantined_ids),
            "precision": round(precision, 4),
            "recall": round(recall, 4),
            "stats": dict(self.stats),
        }

    def get_status(self) -> dict:
        vehicles_view = [
            {
                "vehicle_id": vid,
                "trust_score": round(score, 3),
                "status": "QUARANTINED" if vid in self.quarantined_ids else ("SUSPECT" if score < 0.85 else "TRUSTED"),
                "injected_attack": self.active_attacks[vid]["attack_type"] if vid in self.active_attacks else None,
            }
            for vid, score in sorted(self.trust_scores.items(), key=lambda kv: (kv[1], kv[0]))
        ]
        return {
            **self.get_summary(),
            "thresholds": {
                "lstm_pos_residual_max_m": LSTM_POS_RESIDUAL_MAX_M,
                "kinematic_accel_max_mps2": KINEMATIC_ACCEL_MAX_MPS2,
                "speed_displacement_err_max_mps": SPEED_DISPLACEMENT_ERR_MAX_MPS,
                "max_normal_beacon_hz": MAX_NORMAL_BEACON_HZ,
                "quarantine_threshold": QUARANTINE_THRESHOLD,
            },
            "attack_targets": list(self.active_attacks.values()),
            "lowest_trust_vehicles": vehicles_view[:20],
            "recent_events": list(self.event_log)[:35],
        }
