"""
SDVN Step-1 Data Pipeline: V2V / V2I Link Topology & Network QoS Feature Engine.

Derives physical wireless and network QoS metrics at every SUMO simulation step:
  - Link Expiration Time (LET) & relative velocity from SUMO position/speed/angle
  - SNR (5.9 GHz urban log-distance path loss + neighbor contention)
  - PDR (Packet Delivery Ratio) & Packet Loss (%)
  - ETX (Expected Transmission Count)
  - Delay (ms) & Jitter (ms, RFC-style EWMA across steps)
  - Effective Throughput (Mbps)
  - Multi-hop Vehicle-to-RSU Route QoS & Route Stability
"""

from __future__ import annotations

import csv
import heapq
import math
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple


# --------------------------------------------------
# WIRELESS & QOS MODEL CONSTANTS (IEEE 802.11p / V2X)
# --------------------------------------------------

V2V_RANGE_M = 300.0
V2I_RANGE_M = 350.0
MAX_LET_S = 120.0

TX_POWER_DBM = 27.0       # 23 dBm TX + 4 dBi combined V2X antenna gain
NOISE_FLOOR_DBM = -95.0
PATH_LOSS_REF_DB = 47.86  # Free-space path loss at 1 m, 5.9 GHz
PATH_LOSS_EXP = 2.25      # Urban V2X path-loss exponent (LOS/NLOS blend)
PACKET_BITS = 8192        # 1 KB control/data packet

LINK_QOS_CSV_FIELDS = [
    "timestamp",
    "simulation_time",
    "link_id",
    "link_type",
    "src_id",
    "dst_id",
    "distance_m",
    "relative_speed_mps",
    "closing_rate_mps",
    "let_s",
    "local_density",
    "snr_db",
    "pdr",
    "packet_loss_pct",
    "etx",
    "delay_ms",
    "jitter_ms",
    "throughput_mbps",
    "link_stability",
]


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def velocity_components(speed: float, angle_deg: float) -> Tuple[float, float]:
    """Convert SUMO speed (m/s) and heading angle (deg, 0=North/+Y, 90=East/+X) to (vx, vy)."""
    rad = math.radians(float(angle_deg))
    vx = float(speed) * math.sin(rad)
    vy = float(speed) * math.cos(rad)
    return vx, vy


def compute_link_expiration_time(
    x1: float,
    y1: float,
    vx1: float,
    vy1: float,
    x2: float,
    y2: float,
    vx2: float,
    vy2: float,
    radio_range: float,
) -> Tuple[float, float, float]:
    """
    Compute exact VANET Link Expiration Time (LET), relative speed, and radial closing rate.

    Returns:
        (let_s, rel_speed_mps, closing_rate_mps)
        closing_rate_mps < 0 means nodes are moving closer; > 0 means separating.
    """
    dx = x1 - x2
    dy = y1 - y2
    dvx = vx1 - vx2
    dvy = vy1 - vy2

    dist = math.hypot(dx, dy)
    rel_speed = math.hypot(dvx, dvy)
    closing_rate = (dx * dvx + dy * dvy) / max(dist, 1e-6)

    if dist >= radio_range:
        return 0.0, rel_speed, closing_rate

    a_sq_plus_c_sq = dvx * dvx + dvy * dvy
    if a_sq_plus_c_sq < 1e-6:
        return MAX_LET_S, rel_speed, closing_rate

    ab_plus_cd = dvx * dx + dvy * dy
    ad_minus_bc = dvx * dy - dvy * dx
    discriminant = a_sq_plus_c_sq * (radio_range * radio_range) - (ad_minus_bc * ad_minus_bc)

    if discriminant < 0.0:
        return 0.0, rel_speed, closing_rate

    let_s = (-ab_plus_cd + math.sqrt(discriminant)) / a_sq_plus_c_sq
    return _clamp(let_s, 0.0, MAX_LET_S), rel_speed, closing_rate


def _mac_rate_mbps(snr_db: float) -> float:
    """Adaptive IEEE 802.11p PHY bitrate selection based on SNR."""
    if snr_db >= 22.0:
        return 12.0
    if snr_db >= 16.0:
        return 9.0
    if snr_db >= 11.0:
        return 6.0
    if snr_db >= 6.0:
        return 4.5
    return 3.0


def compute_link_qos(
    distance_m: float,
    rel_speed_mps: float,
    closing_rate_mps: float,
    let_s: float,
    src_density: int,
    dst_density: int,
    prev_delay_ms: Optional[float] = None,
    prev_jitter_ms: float = 0.0,
) -> dict:
    """Compute wireless channel & QoS metrics for one active V2V/V2I link."""
    local_density = max(0, max(src_density, dst_density))
    avg_density = 0.5 * (max(0, src_density) + max(0, dst_density))

    # 1. Path loss & interference -> SNR
    d_eff = max(distance_m, 1.0)
    path_loss_db = PATH_LOSS_REF_DB + 10.0 * PATH_LOSS_EXP * math.log10(d_eff)
    interference_db = 10.0 * math.log10(1.0 + 0.55 * avg_density)
    # Near communication boundary, add smooth fading/border roll-off
    border_penalty_db = max(0.0, (distance_m - 200.0) / 25.0)
    snr_db = TX_POWER_DBM - path_loss_db - NOISE_FLOOR_DBM - interference_db - border_penalty_db

    # 2. Directional delivery probabilities (captures asymmetric contention)
    p_phy = 1.0 / (1.0 + math.exp(-0.42 * (snr_db - 8.5)))
    tau = 0.035
    p_col_fwd = 1.0 - (1.0 - tau) ** max(0, dst_density)
    p_col_rev = 1.0 - (1.0 - tau) ** max(0, src_density)
    let_factor = let_s / (let_s + 0.8) if let_s > 0 else 0.05

    pdr_fwd = _clamp(p_phy * (1.0 - 0.55 * p_col_fwd) * let_factor, 0.01, 0.999)
    pdr_rev = _clamp(p_phy * (1.0 - 0.55 * p_col_rev) * let_factor, 0.01, 0.999)

    pdr = pdr_fwd
    packet_loss_pct = (1.0 - pdr) * 100.0
    etx = min(50.0, 1.0 / max(pdr_fwd * pdr_rev, 0.02))

    # 3. Delay & Jitter
    rate_mbps = _mac_rate_mbps(snr_db)
    t_prop_ms = (distance_m / 3.0e8) * 1000.0
    t_tx_ms = (PACKET_BITS / (rate_mbps * 1.0e6)) * 1000.0
    t_mac_ms = 2.5 + 1.6 * avg_density
    delay_ms = t_prop_ms + (t_tx_ms + t_mac_ms) * etx

    if prev_delay_ms is not None:
        inst_jitter = abs(delay_ms - prev_delay_ms)
        jitter_ms = prev_jitter_ms + (inst_jitter - prev_jitter_ms) / 4.0
    else:
        jitter_ms = 0.0

    # 4. Effective throughput & link stability
    throughput_mbps = (rate_mbps * pdr) / (1.0 + 0.14 * avg_density)

    let_norm = let_s / (let_s + 10.0)
    speed_penalty = 1.0 - min(0.8, rel_speed_mps / 45.0)
    sep_penalty = 1.0 - min(0.25, max(0.0, closing_rate_mps) / 40.0)
    link_stability = _clamp(let_norm * speed_penalty * sep_penalty, 0.0, 1.0)

    return {
        "distance_m": round(distance_m, 2),
        "relative_speed_mps": round(rel_speed_mps, 3),
        "closing_rate_mps": round(closing_rate_mps, 3),
        "let_s": round(let_s, 2),
        "local_density": int(local_density),
        "snr_db": round(snr_db, 2),
        "pdr": round(pdr, 4),
        "packet_loss_pct": round(packet_loss_pct, 2),
        "etx": round(etx, 3),
        "delay_ms": round(delay_ms, 3),
        "jitter_ms": round(jitter_ms, 3),
        "throughput_mbps": round(throughput_mbps, 3),
        "link_stability": round(link_stability, 4),
    }


DEFAULT_LINK_QOS_MAX_BYTES = 40 * 1024 * 1024
DEFAULT_LINK_QOS_KEEP_BYTES = 20 * 1024 * 1024


def rotate_csv_if_needed(csv_file: Path, max_bytes: int, keep_bytes: int) -> bool:
    """Trim an oversized CSV in-place while preserving its header and newest rows."""
    if not csv_file.exists():
        return False
    size = csv_file.stat().st_size
    if size <= max_bytes:
        return False

    tmp_file = csv_file.with_suffix(".csv.tmp")
    with csv_file.open("rb") as src:
        header = src.readline()
        if not header:
            return False
        offset = max(len(header), size - keep_bytes)
        src.seek(offset)
        if offset > len(header):
            # Align to the next full row boundary after seeking into the file.
            src.readline()
        tail = src.read()

    with tmp_file.open("wb") as dst:
        dst.write(header)
        dst.write(tail)
    tmp_file.replace(csv_file)
    return True


def save_link_qos_history(
    records: List[dict],
    csv_file: Path,
    max_bytes: int = DEFAULT_LINK_QOS_MAX_BYTES,
    keep_bytes: int = DEFAULT_LINK_QOS_KEEP_BYTES,
) -> None:
    """Append derived per-link QoS rows to CSV with bounded size rotation."""
    if not records:
        return
    rotate_csv_if_needed(csv_file, max_bytes=max_bytes, keep_bytes=keep_bytes)
    file_exists = csv_file.exists() and csv_file.stat().st_size > 0
    with csv_file.open("a", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=LINK_QOS_CSV_FIELDS, extrasaction="ignore")
        if not file_exists:
            writer.writeheader()
        writer.writerows(records)


class QoSPipeline:
    """Stateful per-step link topology, QoS feature, and route-stability engine."""

    def __init__(
        self,
        v2v_range_m: float = V2V_RANGE_M,
        v2i_range_m: float = V2I_RANGE_M,
    ) -> None:
        self.v2v_range_m = v2v_range_m
        self.v2i_range_m = v2i_range_m
        self._prev_link_timing: Dict[str, Tuple[float, float]] = {}
        self._prev_routes: Dict[str, Tuple[str, ...]] = {}

    def reset(self) -> None:
        """Reset cross-step jitter & route-continuity state between runs."""
        self._prev_link_timing.clear()
        self._prev_routes.clear()

    def process_step(
        self,
        simulation_time: float,
        vehicles: Iterable[dict],
        roadside_units: Iterable[dict],
        timestamp: Optional[str] = None,
    ) -> Tuple[List[dict], List[dict], dict]:
        """
        Build V2V/V2I links, compute all QoS metrics, and evaluate multi-hop routes to RSUs.

        Returns:
            (links, routes, qos_summary)
        """
        veh_list = [
            {**v, "vehicle_id": str(v["vehicle_id"])}
            for v in vehicles
        ]
        rsu_list = [
            {**r, "rsu_id": str(r["rsu_id"])}
            for r in roadside_units
            if r.get("status", "online") == "online"
        ]

        # Precompute vehicle kinematics
        kin: Dict[str, Tuple[float, float, float, float]] = {}
        for v in veh_list:
            vx, vy = velocity_components(v.get("speed", 0.0), v.get("angle", 0.0))
            kin[v["vehicle_id"]] = (float(v["x"]), float(v["y"]), vx, vy)

        # 1. Discover V2V & V2I neighbors so we know local channel density at each node
        v2v_pairs: List[Tuple[dict, dict, float]] = []
        node_density: Dict[str, int] = {v["vehicle_id"]: 0 for v in veh_list}
        for r in rsu_list:
            node_density[r["rsu_id"]] = 0

        n_veh = len(veh_list)
        r_v2v_sq = self.v2v_range_m * self.v2v_range_m
        for i in range(n_veh):
            u = veh_list[i]
            uid = u["vehicle_id"]
            ux, uy, _, _ = kin[uid]
            for j in range(i + 1, n_veh):
                v = veh_list[j]
                vid = v["vehicle_id"]
                vx, vy, _, _ = kin[vid]
                dist_sq = (ux - vx) ** 2 + (uy - vy) ** 2
                if dist_sq <= r_v2v_sq:
                    v2v_pairs.append((u, v, math.sqrt(dist_sq)))
                    node_density[uid] += 1
                    node_density[vid] += 1

        v2i_pairs: List[Tuple[dict, dict, float]] = []
        r_v2i_sq = self.v2i_range_m * self.v2i_range_m
        for u in veh_list:
            uid = u["vehicle_id"]
            ux, uy, _, _ = kin[uid]
            for rsu in rsu_list:
                rid = rsu["rsu_id"]
                rx, ry = float(rsu["x"]), float(rsu["y"])
                dist_sq = (ux - rx) ** 2 + (uy - ry) ** 2
                if dist_sq <= r_v2i_sq:
                    v2i_pairs.append((u, rsu, math.sqrt(dist_sq)))
                    node_density[uid] += 1
                    node_density[rid] += 1

        # 2. Compute link-level QoS metrics & build routing graph
        links: List[dict] = []
        adj: Dict[str, List[Tuple[str, dict]]] = {}
        new_timing: Dict[str, Tuple[float, float]] = {}

        def _register_link(
            link_id: str,
            link_type: str,
            src_id: str,
            dst_id: str,
            dist_m: float,
            rel_speed: float,
            closing_rate: float,
            let_s: float,
            extra_meta: Optional[dict] = None,
        ) -> None:
            prev_delay, prev_jitter = self._prev_link_timing.get(link_id, (None, 0.0))
            metrics = compute_link_qos(
                distance_m=dist_m,
                rel_speed_mps=rel_speed,
                closing_rate_mps=closing_rate,
                let_s=let_s,
                src_density=node_density.get(src_id, 0),
                dst_density=node_density.get(dst_id, 0),
                prev_delay_ms=prev_delay,
                prev_jitter_ms=prev_jitter,
            )
            new_timing[link_id] = (metrics["delay_ms"], metrics["jitter_ms"])
            record = {
                "timestamp": timestamp or "",
                "simulation_time": round(float(simulation_time), 3),
                "link_id": link_id,
                "link_type": link_type,
                "src_id": src_id,
                "dst_id": dst_id,
                **metrics,
            }
            if extra_meta:
                record.update(extra_meta)
            links.append(record)
            adj.setdefault(src_id, []).append((dst_id, record))
            adj.setdefault(dst_id, []).append((src_id, record))

        veh_angle_by_id = {v["vehicle_id"]: float(v.get("angle", 0.0)) for v in veh_list}

        for u, v, dist_m in v2v_pairs:
            uid, vid = u["vehicle_id"], v["vehicle_id"]
            if uid > vid:
                uid, vid = vid, uid
            ux, uy, uvx, uvy = kin[uid]
            vx, vy, vvx, vvy = kin[vid]
            let_s, rel_speed, closing_rate = compute_link_expiration_time(
                ux, uy, uvx, uvy, vx, vy, vvx, vvy, self.v2v_range_m
            )
            a_diff = abs(((veh_angle_by_id[vid] - veh_angle_by_id[uid] + 540.0) % 360.0) - 180.0)
            if a_diff >= 120.0:
                interaction = "ONCOMING"
            elif a_diff >= 55.0:
                interaction = "CROSSING"
            else:
                interaction = "SAME_DIR"
            is_approaching = closing_rate > 0.5
            time_to_pass = round(dist_m / closing_rate, 1) if is_approaching else None
            _register_link(
                f"{uid}<->{vid}",
                "V2V",
                uid,
                vid,
                dist_m,
                rel_speed,
                closing_rate,
                let_s,
                extra_meta={
                    "heading_diff_deg": round(a_diff, 1),
                    "interaction_type": interaction,
                    "is_approaching": is_approaching,
                    "time_to_pass_s": time_to_pass,
                },
            )

        for u, rsu, dist_m in v2i_pairs:
            uid, rid = u["vehicle_id"], rsu["rsu_id"]
            ux, uy, uvx, uvy = kin[uid]
            rx, ry = float(rsu["x"]), float(rsu["y"])
            let_s, rel_speed, closing_rate = compute_link_expiration_time(
                ux, uy, uvx, uvy, rx, ry, 0.0, 0.0, self.v2i_range_m
            )
            _register_link(
                f"{uid}->{rid}",
                "V2I",
                uid,
                rid,
                dist_m,
                rel_speed,
                closing_rate,
                let_s,
                extra_meta={
                    "heading_diff_deg": 0.0,
                    "interaction_type": "V2I",
                    "is_approaching": closing_rate > 0.5,
                    "time_to_pass_s": round(dist_m / closing_rate, 1) if closing_rate > 0.5 else None,
                },
            )

        self._prev_link_timing = new_timing

        # 3. Multi-source Dijkstra from all online RSUs to compute baseline end-to-end routes
        # Edge cost blends ETX + normalized delay so minimum-cost routes represent realistic QoS paths.
        best_cost: Dict[str, float] = {}
        parent_link: Dict[str, Tuple[str, dict]] = {}
        pq: List[Tuple[float, str]] = []

        for rsu in rsu_list:
            rid = rsu["rsu_id"]
            best_cost[rid] = 0.0
            heapq.heappush(pq, (0.0, rid))

        while pq:
            cost, node = heapq.heappop(pq)
            if cost > best_cost.get(node, float("inf")):
                continue
            for nbr, link_rec in adj.get(node, []):
                # Only traverse vehicles (do not hop through another RSU)
                if str(nbr).startswith("RSU-"):
                    continue
                edge_weight = link_rec["etx"] + 0.05 * link_rec["delay_ms"]
                new_cost = cost + edge_weight
                if new_cost < best_cost.get(nbr, float("inf")):
                    best_cost[nbr] = new_cost
                    parent_link[nbr] = (node, link_rec)
                    heapq.heappush(pq, (new_cost, nbr))

        routes: List[dict] = []
        new_routes_map: Dict[str, Tuple[str, ...]] = {}

        for v in veh_list:
            vid = v["vehicle_id"]
            if vid not in parent_link:
                continue

            path_nodes = [vid]
            path_links: List[dict] = []
            curr = vid
            guard = 0
            while curr in parent_link and guard < 20:
                next_node, link_rec = parent_link[curr]
                path_nodes.append(next_node)
                path_links.append(link_rec)
                curr = next_node
                guard += 1

            path_tuple = tuple(path_nodes)
            new_routes_map[vid] = path_tuple

            route_etx = sum(l["etx"] for l in path_links)
            route_delay = sum(l["delay_ms"] for l in path_links)
            route_jitter = sum(l["jitter_ms"] for l in path_links)
            route_pdr = 1.0
            for l in path_links:
                route_pdr *= l["pdr"]
            route_loss_pct = (1.0 - route_pdr) * 100.0
            hop_count = len(path_links)
            min_tp = min(l["throughput_mbps"] for l in path_links)
            route_tp = min_tp / max(1.0, 0.65 * hop_count)
            min_link_stab = min(l["link_stability"] for l in path_links)
            min_let = min(l["let_s"] for l in path_links)

            prev_path = self._prev_routes.get(vid)
            if prev_path is None:
                continuity = 1.0
            elif prev_path == path_tuple:
                continuity = 1.0
            elif prev_path[-1] == path_tuple[-1]:
                continuity = 0.5
            else:
                continuity = 0.0

            route_stability = _clamp(0.65 * min_link_stab + 0.35 * continuity, 0.0, 1.0)

            routes.append({
                "vehicle_id": vid,
                "target_rsu": path_nodes[-1],
                "hops": hop_count,
                "path": path_nodes,
                "etx": round(route_etx, 3),
                "delay_ms": round(route_delay, 3),
                "jitter_ms": round(route_jitter, 3),
                "pdr": round(route_pdr, 4),
                "packet_loss_pct": round(route_loss_pct, 2),
                "throughput_mbps": round(route_tp, 3),
                "min_let_s": round(min_let, 2),
                "route_stability": round(route_stability, 4),
            })

        self._prev_routes = new_routes_map

        # 4. Aggregate network-wide QoS summary
        v2v_count = sum(1 for l in links if l["link_type"] == "V2V")
        v2i_count = sum(1 for l in links if l["link_type"] == "V2I")

        def _avg(items: List[dict], key: str, digits: int = 3) -> float:
            if not items:
                return 0.0
            return round(sum(item[key] for item in items) / len(items), digits)

        # Prefer end-to-end route QoS when routes exist, falling back to link averages
        metric_source = routes if routes else links
        qos_summary = {
            "simulation_time": round(float(simulation_time), 3),
            "total_links": len(links),
            "v2v_links": v2v_count,
            "v2i_links": v2i_count,
            "routed_vehicles": len(routes),
            "total_vehicles": len(veh_list),
            "rsu_reachability_pct": round((len(routes) / len(veh_list) * 100.0) if veh_list else 0.0, 1),
            "avg_hops": _avg(routes, "hops", 2),
            "etx": _avg(metric_source, "etx", 3),
            "delay_ms": _avg(metric_source, "delay_ms", 2),
            "jitter_ms": _avg(metric_source, "jitter_ms", 2),
            "packet_loss_pct": _avg(metric_source, "packet_loss_pct", 2),
            "throughput_mbps": _avg(metric_source, "throughput_mbps", 3),
            "pdr": _avg(metric_source, "pdr", 4),
            "route_stability": _avg(routes, "route_stability", 4)
            if routes
            else _avg(links, "link_stability", 4),
            "avg_link_snr_db": _avg(links, "snr_db", 2),
            "avg_link_let_s": _avg(links, "let_s", 2),
        }

        return links, routes, qos_summary
