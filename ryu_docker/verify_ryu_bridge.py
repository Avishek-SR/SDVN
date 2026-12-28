"""
Verify SDVN OpenFlow 1.3 REST Bridge compatibility against either:
  1. A real Ryu controller running ryu.app.ofctl_rest (--target http://127.0.0.1:8080)
  2. An in-process loopback mock implementing exact ofctl_rest routes (--mock)
"""

from __future__ import annotations

import argparse
import json
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from src.sdn_controller import SDNFlowController  # noqa: E402


REQUIRED_KEYS = {"dpid", "table_id", "priority", "idle_timeout", "hard_timeout", "match", "actions"}


class MockOfctlHandler(BaseHTTPRequestHandler):
    flows: dict = {}
    ops_log: list = []

    def _send_json(self, code: int, obj) -> None:
        raw = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):  # noqa: N802
        if self.path == "/stats/switches":
            dpids = sorted(self.flows.keys()) or [0x1001, 0x1002]
            return self._send_json(200, dpids)
        if self.path.startswith("/stats/flow/"):
            dpid = self.path.rsplit("/", 1)[-1]
            return self._send_json(200, {dpid: list(self.flows.get(int(dpid), {}).values())})
        return self._send_json(404, {"error": "unknown endpoint"})

    def do_POST(self):  # noqa: N802
        if not self.path.startswith("/stats/flowentry/"):
            return self._send_json(404, {"error": "unknown endpoint"})
        op = self.path.rsplit("/", 1)[-1]
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8"))
        missing = REQUIRED_KEYS - set(body.keys())
        if missing:
            return self._send_json(400, {"error": f"missing keys: {sorted(missing)}"})

        dpid = int(body["dpid"])
        key = (body["match"].get("ipv4_src"), body["match"].get("ipv4_dst"))
        bucket = self.flows.setdefault(dpid, {})
        if op in ("add", "modify"):
            bucket[key] = body
        elif op == "delete":
            bucket.pop(key, None)
        else:
            return self._send_json(400, {"error": f"invalid op {op}"})
        self.ops_log.append((op, dpid, key))
        return self._send_json(200, {"ok": True, "op": op})

    def log_message(self, fmt, *args):
        return  # quiet output


def run_verification(target_url: str, is_mock: bool = False) -> dict:
    ctrl = SDNFlowController(ryu_base_url=target_url)
    status = ctrl.configure_ryu(enabled=True, ryu_url=target_url)
    assert status["ryu_reachable"], f"Cannot reach Ryu endpoint at {target_url}: {status['ryu_last_error']}"

    # Step 1: Install 3 DQN+Twin verified flows (FLOW_ADD)
    t0 = time.perf_counter()
    dqn_step1 = {
        "selections": [
            {
                "vehicle_id": "v0",
                "selected_path": ["v0", "v1", "RSU-1"],
                "target_rsu": "RSU-1",
                "hops": 2,
                "selection_policy": "DQN+Twin",
                "q_value": 1.42,
                "twin_status": "VERIFIED",
                "sim_pdr": 0.91,
                "sim_etx": 1.15,
                "sim_delay_ms": 22.4,
                "sim_stability": 0.93,
            },
            {
                "vehicle_id": "v1",
                "selected_path": ["v1", "RSU-1"],
                "target_rsu": "RSU-1",
                "hops": 1,
                "selection_policy": "DQN+Twin",
                "q_value": 1.65,
                "twin_status": "VERIFIED",
                "sim_pdr": 0.96,
                "sim_etx": 1.05,
                "sim_delay_ms": 14.2,
                "sim_stability": 0.97,
            },
            {
                "vehicle_id": "v2",
                "selected_path": ["v2", "RSU-2"],
                "target_rsu": "RSU-2",
                "hops": 1,
                "selection_policy": "DQN+Twin",
                "q_value": 1.28,
                "twin_status": "VERIFIED",
                "sim_pdr": 0.88,
                "sim_etx": 1.24,
                "sim_delay_ms": 28.0,
                "sim_stability": 0.86,
            },
        ]
    }
    ctrl.reconcile_routes(1.0, dqn_step1, [])

    # Step 2: Reroute v0 (FLOW_MOD) and remove v2 (FLOW_DEL)
    dqn_step2 = {
        "selections": [
            {**dqn_step1["selections"][0], "selected_path": ["v0", "RSU-2"], "target_rsu": "RSU-2", "hops": 1},
            dqn_step1["selections"][1],
        ]
    }
    ctrl.reconcile_routes(2.0, dqn_step2, [])
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    dump = ctrl.get_openflow_dump()
    assert dump["flow_count"] == 2
    assert ctrl.stats["flows_added"] == 3
    assert ctrl.stats["flows_modified"] == 1
    assert ctrl.stats["flows_deleted"] == 1
    assert ctrl.stats["ryu_pushed"] == 5, f"Expected 5 Ryu pushes, got {ctrl.stats['ryu_pushed']}"
    assert ctrl.stats["ryu_errors"] == 0, f"Unexpected Ryu errors: {ctrl.stats['ryu_errors']}"

    # Read back switches endpoint
    with urllib.request.urlopen(f"{target_url}/stats/switches", timeout=1.0) as resp:
        switches = json.loads(resp.read().decode("utf-8"))

    return {
        "mode": "mock_ofctl_rest" if is_mock else "live_ryu_ofctl_rest",
        "target_url": target_url,
        "switches": switches,
        "stats": dict(ctrl.stats),
        "last_latency_ms": ctrl.ryu_last_latency_ms,
        "total_roundtrip_ms": elapsed_ms,
        "active_flows_exported": dump["flow_count"],
        "sample_payload": dump["entries"][0]["ofctl_rest_payload"],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Verify SDVN Ryu OpenFlow 1.3 REST bridge")
    parser.add_argument("--target", default="http://127.0.0.1:8080", help="Ryu ofctl_rest base URL")
    parser.add_argument("--mock", action="store_true", help="Run loopback mock ofctl_rest server")
    args = parser.parse_args()

    if args.mock:
        server = HTTPServer(("127.0.0.1", 0), MockOfctlHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            report = run_verification(f"http://127.0.0.1:{port}", is_mock=True)
        finally:
            server.shutdown()
    else:
        report = run_verification(args.target.rstrip("/"), is_mock=False)

    print(json.dumps(report, indent=2))
    print("RYU_BRIDGE_VERIFY_OK")


if __name__ == "__main__":
    main()
