# Ryu OpenFlow 1.3 Integration Kit

This directory lets reviewers run and verify real **Ryu `ryu.app.ofctl_rest`** interoperability with the SDVN OpenFlow 1.3 control plane (`src/sdn_controller.py`).

## Option A — Real Ryu Container (Docker)
```bash
cd ryu_docker
docker compose up -d --build
python3 verify_ryu_bridge.py --target http://127.0.0.1:8080
```
Then in the **SDVN Dashboard → Tier 2 Lab** (or via `POST /api/sdn/ryu`):
- Set Ryu URL to `http://127.0.0.1:8080`
- Enable **Ryu REST Sync** and click **Sync Active Flows**

## Option B — Self-Contained Mock Loopback Verification (No Docker Required)
```bash
python3 ryu_docker/verify_ryu_bridge.py --mock
```
Spins up an in-process HTTP server implementing the exact `ryu.app.ofctl_rest` endpoints (`/stats/switches`, `/stats/flowentry/{add,modify,delete}`, `/stats/flow/<dpid>`) and verifies OpenFlow 1.3 JSON schema compliance, round-trip latency, and `FLOW_ADD` / `FLOW_MOD` / `FLOW_DEL` parity from `SDNFlowController`.
