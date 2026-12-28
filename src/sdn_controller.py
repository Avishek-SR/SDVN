"""
SDVN Step-5B Module: OpenFlow 1.3 SDN Flow-Rule Control Plane (with Ryu REST Bridge).

Replaces SUMO-only speed-cap control with a true Software-Defined Networking
flow-rule controller:
  - Assigns deterministic SDN datapath IDs (DPIDs), virtual IPv4s, and ports
    to vehicles and RSUs.
  - Compiles DQN + Digital-Twin verified routes into OpenFlow 1.3 flow entries
    (match fields, priority, timeouts, output/next-hop actions, byte/packet stats).
  - Performs stateful FLOW_ADD / FLOW_MOD / FLOW_DEL reconciliation at every step.
  - Supports optional live synchronization to a Ryu OpenFlow controller via
    ryu.app.ofctl_rest (/stats/flowentry/{add,modify,delete}) while operating
    natively in-process on macOS/Linux when Ryu/Mininet-WiFi is offline.
"""

from __future__ import annotations

import hashlib
import json
import time
import urllib.error
import urllib.request
from collections import deque
from datetime import datetime, timezone
from typing import Deque, Dict, List, Optional


def _deterministic_ipv4(node_id: str) -> str:
    """Assign deterministic SDN virtual IPv4 (10.255.0.x for RSUs, 10.0.x.y for vehicles)."""
    nid = str(node_id)
    if nid.startswith("RSU-"):
        try:
            num = int(nid.split("-")[1])
        except (IndexError, ValueError):
            num = 1
        return f"10.255.0.{max(1, min(254, num))}"
    digest = hashlib.md5(nid.encode("utf-8")).digest()
    return f"10.{1 + (digest[0] % 200)}.{digest[1]}.{1 + (digest[2] % 253)}"


def _deterministic_dpid(node_id: str) -> int:
    nid = str(node_id)
    if nid.startswith("RSU-"):
        try:
            return 0x1000 + int(nid.split("-")[1])
        except (IndexError, ValueError):
            return 0x1001
    digest = hashlib.md5(nid.encode("utf-8")).digest()
    return int.from_bytes(digest[:4], "big") & 0xFFFFFFFF


def _neighbor_port(node_id: str, next_hop: str) -> int:
    nid = str(node_id)
    hop = str(next_hop)
    if hop.startswith("RSU-"):
        try:
            return 100 + int(hop.split("-")[1])
        except (IndexError, ValueError):
            return 101
    digest = hashlib.md5(f"{nid}->{hop}".encode("utf-8")).digest()
    return 1 + (int.from_bytes(digest[:2], "big") % 64)


class SDNFlowController:
    """OpenFlow 1.3 flow-table manager & Ryu ofctl_rest controller bridge."""

    def __init__(self, ryu_base_url: str = "http://127.0.0.1:8080") -> None:
        self.enabled: bool = True
        self.ryu_base_url: str = ryu_base_url.rstrip("/")
        self.ryu_sync_enabled: bool = False
        self.ryu_reachable: bool = False
        self.ryu_last_error: Optional[str] = None
        self.ryu_last_latency_ms: Optional[float] = None
        self.ryu_last_sync_at: Optional[str] = None

        self.flow_table: Dict[str, dict] = {}
        self.event_log: Deque[dict] = deque(maxlen=150)
        self.stats = {
            "flows_added": 0,
            "flows_modified": 0,
            "flows_deleted": 0,
            "ryu_pushed": 0,
            "ryu_errors": 0,
            "of_control_bytes_total": 0,
            "last_step_ops": 0,
            "last_step_bytes": 0,
            "last_reconcile_ms": 0.0,
        }

    def reset(self) -> None:
        self.flow_table.clear()
        self.event_log.clear()
        self.ryu_last_latency_ms = None
        self.ryu_last_sync_at = None
        self.stats = {
            "flows_added": 0,
            "flows_modified": 0,
            "flows_deleted": 0,
            "ryu_pushed": 0,
            "ryu_errors": 0,
            "of_control_bytes_total": 0,
            "last_step_ops": 0,
            "last_step_bytes": 0,
            "last_reconcile_ms": 0.0,
        }

    def configure_ryu(self, enabled: bool, ryu_url: Optional[str] = None) -> dict:
        if ryu_url:
            self.ryu_base_url = ryu_url.rstrip("/")
        self.ryu_sync_enabled = bool(enabled)
        self.ryu_reachable = False
        self.ryu_last_error = None
        if self.ryu_sync_enabled:
            self._probe_ryu()
        return self.get_ryu_status()

    def _probe_ryu(self) -> bool:
        t0 = time.perf_counter()
        try:
            req = urllib.request.Request(f"{self.ryu_base_url}/stats/switches", method="GET")
            with urllib.request.urlopen(req, timeout=0.35) as resp:
                self.ryu_last_latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                self.ryu_reachable = resp.status == 200
                self.ryu_last_error = None
        except Exception as exc:
            self.ryu_last_latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            self.ryu_reachable = False
            self.ryu_last_error = str(exc)
        return self.ryu_reachable

    @staticmethod
    def build_ryu_payload(op: str, entry: dict) -> dict:
        """Build OpenFlow 1.3 JSON payload compliant with ryu.app.ofctl_rest."""
        return {
            "dpid": int(entry["dpid"]),
            "table_id": int(entry["table_id"]),
            "priority": int(entry["priority"]),
            "idle_timeout": int(entry["idle_timeout"]),
            "hard_timeout": int(entry["hard_timeout"]),
            "match": dict(entry["match"]),
            "actions": [
                {"type": "OUTPUT", "port": int(entry["actions"][0]["out_port"])}
            ],
            "_op": op,
        }

    def _push_ryu_entry(self, op: str, entry: dict) -> bool:
        """Push OpenFlow entry to Ryu ofctl_rest (/stats/flowentry/add|modify|delete)."""
        if not self.ryu_sync_enabled:
            return False
        raw = self.build_ryu_payload(op, entry)
        raw.pop("_op", None)
        payload = json.dumps(raw).encode("utf-8")
        url = f"{self.ryu_base_url}/stats/flowentry/{op}"
        req = urllib.request.Request(
            url, data=payload, headers={"Content-Type": "application/json"}, method="POST"
        )
        t0 = time.perf_counter()
        try:
            with urllib.request.urlopen(req, timeout=0.25) as resp:
                self.ryu_last_latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                if resp.status < 300:
                    self.ryu_reachable = True
                    self.ryu_last_error = None
                    self.ryu_last_sync_at = datetime.now(timezone.utc).isoformat()
                    self.stats["ryu_pushed"] += 1
                    return True
                self.stats["ryu_errors"] += 1
                return False
        except Exception as exc:
            self.ryu_last_latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            self.ryu_reachable = False
            self.ryu_last_error = str(exc)
            self.stats["ryu_errors"] += 1
            return False

    def sync_all_to_ryu(self) -> dict:
        """Probe Ryu REST endpoint and push all active OpenFlow 1.3 flow entries."""
        t0 = time.perf_counter()
        prev_sync = self.ryu_sync_enabled
        self.ryu_sync_enabled = True
        reachable = self._probe_ryu()
        pushed = 0
        failed = 0
        if reachable:
            for entry in self.flow_table.values():
                if self._push_ryu_entry("add", entry):
                    pushed += 1
                else:
                    failed += 1
        else:
            self.ryu_sync_enabled = prev_sync
        return {
            "reachable": reachable,
            "ryu_base_url": self.ryu_base_url,
            "active_flows": len(self.flow_table),
            "pushed": pushed,
            "failed": failed,
            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
            "error": self.ryu_last_error,
        }

    def get_openflow_dump(self) -> dict:
        """Export OpenFlow 1.3 flow table in ryu.app.ofctl_rest JSON format."""
        entries = []
        for entry in sorted(self.flow_table.values(), key=lambda f: (-f["priority"], f["vehicle_id"])):
            payload = self.build_ryu_payload("add", entry)
            payload.pop("_op", None)
            entries.append({
                "flow_id": entry["flow_id"],
                "vehicle_id": entry["vehicle_id"],
                "target_rsu": entry["target_rsu"],
                "path": entry["path"],
                "ryu_endpoint": f"{self.ryu_base_url}/stats/flowentry/add",
                "ofctl_rest_payload": payload,
            })
        return {
            "openflow_version": "1.3",
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "ryu": self.get_ryu_status(),
            "flow_count": len(entries),
            "entries": entries,
        }

    def get_ryu_status(self) -> dict:
        return {
            "mode": "ryu_ofctl_rest" if (self.ryu_sync_enabled and self.ryu_reachable) else "native_openflow_table",
            "openflow_version": "1.3",
            "ryu_sync_enabled": self.ryu_sync_enabled,
            "ryu_base_url": self.ryu_base_url,
            "ryu_reachable": self.ryu_reachable,
            "ryu_last_latency_ms": self.ryu_last_latency_ms,
            "ryu_last_sync_at": self.ryu_last_sync_at,
            "ryu_last_error": self.ryu_last_error,
        }

    def reconcile_routes(
        self,
        simulation_time: float,
        dqn_result: dict,
        baseline_routes: List[dict],
    ) -> dict:
        """
        Reconcile desired routes into OpenFlow 1.3 flow entries.

        When SDN flow control is enabled, installs DQN + Twin-verified routes.
        When disabled, installs unverified baseline shortest-ETX routes for comparison.
        """
        t0 = time.perf_counter()
        step_ops = 0
        step_bytes = 0
        timestamp = datetime.now(timezone.utc).isoformat()
        desired_flows: Dict[str, dict] = {}

        if self.enabled and dqn_result.get("selections"):
            for sel in dqn_result["selections"]:
                vid = sel["vehicle_id"]
                path = sel["selected_path"]
                if len(path) < 2:
                    continue
                desired_flows[vid] = {
                    "vehicle_id": vid,
                    "path": path,
                    "target_rsu": sel["target_rsu"],
                    "hops": sel["hops"],
                    "selected_by": sel["selection_policy"],
                    "q_value": sel["q_value"],
                    "twin_status": sel["twin_status"],
                    "sim_pdr": sel["sim_pdr"],
                    "sim_etx": sel["sim_etx"],
                    "sim_delay_ms": sel["sim_delay_ms"],
                    "sim_stability": sel["sim_stability"],
                    "priority": 200 if sel["twin_status"] == "VERIFIED" else 150,
                }
        else:
            for r in baseline_routes:
                vid = r["vehicle_id"]
                path = r["path"]
                if len(path) < 2:
                    continue
                desired_flows[vid] = {
                    "vehicle_id": vid,
                    "path": path,
                    "target_rsu": r["target_rsu"],
                    "hops": r["hops"],
                    "selected_by": "Baseline-ETX",
                    "q_value": None,
                    "twin_status": "UNVERIFIED",
                    "sim_pdr": r["pdr"],
                    "sim_etx": r["etx"],
                    "sim_delay_ms": r["delay_ms"],
                    "sim_stability": r["route_stability"],
                    "priority": 100,
                }

        active_vids = set(desired_flows.keys())

        # 1. Remove expired flows (FLOW_DEL)
        for vid in [k for k in self.flow_table.keys() if k not in active_vids]:
            old = self.flow_table.pop(vid)
            self.stats["flows_deleted"] += 1
            step_ops += 1
            step_bytes += 96  # OpenFlow 1.3 OFPT_FLOW_MOD (DELETE) ~96 bytes
            self._push_ryu_entry("delete", old)
            self.event_log.appendleft({
                "event": "FLOW_DEL",
                "flow_id": old["flow_id"],
                "vehicle_id": vid,
                "path": old["path"],
                "reason": "Vehicle exited or disconnected",
                "simulation_time": round(float(simulation_time), 2),
                "timestamp": timestamp,
            })

        # 2. Install new flows (FLOW_ADD) or modify rerouted flows (FLOW_MOD)
        for vid, spec in desired_flows.items():
            path = spec["path"]
            next_hop = path[1]
            out_port = _neighbor_port(vid, next_hop)
            rsu_ip = _deterministic_ipv4(spec["target_rsu"])
            veh_ip = _deterministic_ipv4(vid)
            dpid = _deterministic_dpid(spec["target_rsu"])

            existing = self.flow_table.get(vid)
            pdr_eff = max(0.05, float(spec["sim_pdr"]))
            pkts_this_step = max(1, int(round(20 * pdr_eff)))
            bytes_this_step = pkts_this_step * 1024

            if existing is None:
                entry = {
                    "flow_id": f"of-{vid}",
                    "vehicle_id": vid,
                    "dpid": dpid,
                    "table_id": 0,
                    "priority": spec["priority"],
                    "idle_timeout": 10,
                    "hard_timeout": 60,
                    "match": {
                        "eth_type": 2048,
                        "ipv4_src": veh_ip,
                        "ipv4_dst": rsu_ip,
                    },
                    "actions": [
                        {
                            "type": "OUTPUT",
                            "out_port": out_port,
                            "next_hop": next_hop,
                            "next_hop_ipv4": _deterministic_ipv4(next_hop),
                        }
                    ],
                    "path": path,
                    "target_rsu": spec["target_rsu"],
                    "hops": spec["hops"],
                    "selected_by": spec["selected_by"],
                    "q_value": spec["q_value"],
                    "twin_status": spec["twin_status"],
                    "sim_pdr": spec["sim_pdr"],
                    "sim_etx": spec["sim_etx"],
                    "sim_delay_ms": spec["sim_delay_ms"],
                    "sim_stability": spec["sim_stability"],
                    "packet_count": pkts_this_step,
                    "byte_count": bytes_this_step,
                    "mod_count": 0,
                    "status": "ACTIVE",
                    "installed_at": round(float(simulation_time), 2),
                    "last_updated": round(float(simulation_time), 2),
                }
                self.flow_table[vid] = entry
                self.stats["flows_added"] += 1
                step_ops += 1
                step_bytes += 128  # OpenFlow 1.3 OFPT_FLOW_MOD (ADD) ~128 bytes
                self._push_ryu_entry("add", entry)
                self.event_log.appendleft({
                    "event": "FLOW_ADD",
                    "flow_id": entry["flow_id"],
                    "vehicle_id": vid,
                    "path": path,
                    "reason": f"{spec['selected_by']} ({spec['twin_status']})",
                    "simulation_time": round(float(simulation_time), 2),
                    "timestamp": timestamp,
                })
            else:
                path_changed = existing["path"] != path
                existing["match"]["ipv4_dst"] = rsu_ip
                existing["dpid"] = dpid
                existing["priority"] = spec["priority"]
                existing["actions"] = [
                    {
                        "type": "OUTPUT",
                        "out_port": out_port,
                        "next_hop": next_hop,
                        "next_hop_ipv4": _deterministic_ipv4(next_hop),
                    }
                ]
                existing["path"] = path
                existing["target_rsu"] = spec["target_rsu"]
                existing["hops"] = spec["hops"]
                existing["selected_by"] = spec["selected_by"]
                existing["q_value"] = spec["q_value"]
                existing["twin_status"] = spec["twin_status"]
                existing["sim_pdr"] = spec["sim_pdr"]
                existing["sim_etx"] = spec["sim_etx"]
                existing["sim_delay_ms"] = spec["sim_delay_ms"]
                existing["sim_stability"] = spec["sim_stability"]
                existing["packet_count"] += pkts_this_step
                existing["byte_count"] += bytes_this_step
                existing["last_updated"] = round(float(simulation_time), 2)

                if path_changed:
                    existing["mod_count"] += 1
                    existing["status"] = "REROUTED"
                    self.stats["flows_modified"] += 1
                    step_ops += 1
                    step_bytes += 128  # OpenFlow 1.3 OFPT_FLOW_MOD (MODIFY) ~128 bytes
                    self._push_ryu_entry("modify", existing)
                    self.event_log.appendleft({
                        "event": "FLOW_MOD",
                        "flow_id": existing["flow_id"],
                        "vehicle_id": vid,
                        "path": path,
                        "reason": f"Rerouted via {spec['selected_by']}",
                        "simulation_time": round(float(simulation_time), 2),
                        "timestamp": timestamp,
                    })
                else:
                    existing["status"] = "ACTIVE"

        self.stats["last_step_ops"] = step_ops
        self.stats["last_step_bytes"] = step_bytes
        self.stats["of_control_bytes_total"] += step_bytes
        self.stats["last_reconcile_ms"] = round((time.perf_counter() - t0) * 1000.0, 3)

        return self.get_state()

    def get_state(self) -> dict:
        flows = sorted(
            self.flow_table.values(),
            key=lambda f: (-f["priority"], f["vehicle_id"]),
        )
        return {
            "enabled": self.enabled,
            "active_flows": len(flows),
            "ryu": self.get_ryu_status(),
            "stats": dict(self.stats),
            "flows": flows[:80],
            "recent_events": list(self.event_log)[:30],
        }
