"""
SDVN Step-3 Module: LSTM Vehicle Mobility & Trajectory Predictor.

Implements a batched, vectorized Long Short-Term Memory (LSTM) network with
exact Backpropagation Through Time (BPTT) and Adam optimization in NumPy.

Architecture:
  - Input window: W=5 consecutive SUMO steps of 7 translation-invariant
    kinematic features: [dx, dy, vx, vy, speed, acceleration, d_angle_rad].
  - Recurrent core: LSTM layer (hidden_dim=32) with forget-bias=1.0.
  - Output head: predicts H=5 future (t+1..t+5s) residual position offsets
    relative to a constant-velocity rollout, ensuring physical stability while
    learning urban braking, acceleration, and intersection turning dynamics.

Produces:
  - Per-vehicle predicted trajectories (x_{t+1..t+5}, y_{t+1..t+5})
  - Benchmark evaluation (ADE / FDE / RMSE vs Constant-Velocity baseline)
  - JSON model persistence under models/lstm_mobility_model.json
"""

from __future__ import annotations

import json
import math
from collections import deque
from pathlib import Path
from typing import Deque, Dict, Iterable, List, Optional, Tuple

import numpy as np

from src.qos_pipeline import velocity_components

WINDOW_SIZE = 5
HORIZON = 5
N_INPUT_FEATURES = 7
HIDDEN_DIM = 32
FEATURE_NAMES = ["dx", "dy", "vx", "vy", "speed", "acceleration", "d_angle_rad"]


def _sigmoid(x: np.ndarray) -> np.ndarray:
    x_clip = np.clip(x, -30.0, 30.0)
    return 1.0 / (1.0 + np.exp(-x_clip))


def _wrap_angle_diff_rad(curr_deg: float, prev_deg: float) -> float:
    diff = (curr_deg - prev_deg + 180.0) % 360.0 - 180.0
    return math.radians(diff)


def build_kinematic_step(curr: dict, prev: Optional[dict]) -> np.ndarray:
    """Build 7D translation-invariant kinematic feature vector for one vehicle step."""
    speed = float(curr.get("speed", 0.0))
    angle = float(curr.get("angle", 0.0))
    acc = float(curr.get("acceleration", 0.0))
    vx, vy = velocity_components(speed, angle)

    if prev is not None:
        dx = float(curr["x"]) - float(prev["x"])
        dy = float(curr["y"]) - float(prev["y"])
        d_angle = _wrap_angle_diff_rad(angle, float(prev.get("angle", angle)))
    else:
        dx, dy = vx, vy
        d_angle = 0.0

    return np.array([dx, dy, vx, vy, speed, acc, d_angle], dtype=np.float64)


class LSTMMobilityPredictor:
    """Vectorized NumPy LSTM for multi-horizon residual trajectory prediction."""

    def __init__(
        self,
        window_size: int = WINDOW_SIZE,
        horizon: int = HORIZON,
        input_dim: int = N_INPUT_FEATURES,
        hidden_dim: int = HIDDEN_DIM,
        seed: int = 42,
    ) -> None:
        self.window_size = window_size
        self.horizon = horizon
        self.input_dim = input_dim
        self.hidden_dim = hidden_dim
        self.output_dim = 2 * horizon

        rng = np.random.default_rng(seed)
        scale_ih = math.sqrt(2.0 / (input_dim + hidden_dim))
        scale_hh = 1.0 / math.sqrt(hidden_dim)

        self.W_ih = rng.normal(0.0, scale_ih, size=(input_dim, 4 * hidden_dim))
        self.W_hh = rng.normal(0.0, scale_hh, size=(hidden_dim, 4 * hidden_dim))
        self.b = np.zeros(4 * hidden_dim, dtype=np.float64)
        # Forget gate bias = 1.0 to preserve long-range gradient flow
        self.b[hidden_dim : 2 * hidden_dim] = 1.0

        self.W_out = np.zeros((hidden_dim, self.output_dim), dtype=np.float64)
        self.b_out = np.zeros(self.output_dim, dtype=np.float64)

        self.feat_mean = np.zeros(input_dim, dtype=np.float64)
        self.feat_std = np.ones(input_dim, dtype=np.float64)
        self.target_mean = np.zeros(self.output_dim, dtype=np.float64)
        self.target_std = np.ones(self.output_dim, dtype=np.float64)

        self.trained = False
        self.training_info: dict = {"source": "untrained_kinematic_prior"}

    def _standardize_x(self, X: np.ndarray) -> np.ndarray:
        return (X - self.feat_mean) / np.maximum(self.feat_std, 1e-4)

    def _forward(self, X_std: np.ndarray) -> Tuple[np.ndarray, list]:
        """Forward pass on X_std of shape (B, W, F). Returns (y_std (B, 2*H), caches)."""
        B, W, _ = X_std.shape
        H_dim = self.hidden_dim

        h = np.zeros((B, H_dim), dtype=np.float64)
        c = np.zeros((B, H_dim), dtype=np.float64)
        caches = []

        for t in range(W):
            x_t = X_std[:, t, :]
            gates = x_t @ self.W_ih + h @ self.W_hh + self.b
            i = _sigmoid(gates[:, :H_dim])
            f = _sigmoid(gates[:, H_dim : 2 * H_dim])
            g = np.tanh(gates[:, 2 * H_dim : 3 * H_dim])
            o = _sigmoid(gates[:, 3 * H_dim :])

            c_next = f * c + i * g
            tanh_c = np.tanh(c_next)
            h_next = o * tanh_c

            caches.append((x_t, h, c, i, f, g, o, c_next, tanh_c))
            h, c = h_next, c_next

        y_std = h @ self.W_out + self.b_out
        return y_std, caches

    def _backward(
        self, d_y: np.ndarray, caches: list
    ) -> Tuple[Dict[str, np.ndarray], np.ndarray]:
        """Exact BPTT backward pass returning parameter gradients."""
        H_dim = self.hidden_dim
        h_last = caches[-1][8] * caches[-1][6]  # o * tanh(c_next) at last step

        dW_out = h_last.T @ d_y
        db_out = np.sum(d_y, axis=0)
        dh_next = d_y @ self.W_out.T
        dc_next = np.zeros_like(dh_next)

        dW_ih = np.zeros_like(self.W_ih)
        dW_hh = np.zeros_like(self.W_hh)
        db = np.zeros_like(self.b)

        for t in range(len(caches) - 1, -1, -1):
            x_t, h_prev, c_prev, i, f, g, o, _, tanh_c = caches[t]

            do = dh_next * tanh_c
            dc = dc_next + dh_next * o * (1.0 - tanh_c * tanh_c)
            df = dc * c_prev
            di = dc * g
            dg = dc * i
            dc_prev = dc * f

            d_gi = di * i * (1.0 - i)
            d_gf = df * f * (1.0 - f)
            d_gg = dg * (1.0 - g * g)
            d_go = do * o * (1.0 - o)
            d_gates = np.concatenate([d_gi, d_gf, d_gg, d_go], axis=1)

            dW_ih += x_t.T @ d_gates
            dW_hh += h_prev.T @ d_gates
            db += np.sum(d_gates, axis=0)

            dh_next = d_gates @ self.W_hh.T
            dc_next = dc_prev

        grads = {
            "W_ih": dW_ih,
            "W_hh": dW_hh,
            "b": db,
            "W_out": dW_out,
            "b_out": db_out,
        }
        return grads, dh_next

    def predict_batch_offsets(
        self, X_windows: np.ndarray, cur_vx: np.ndarray, cur_vy: np.ndarray
    ) -> np.ndarray:
        """
        Predict future (dx_h, dy_h) offsets from current position for batch of windows.

        Returns:
            offsets of shape (B, H, 2)
        """
        X_std = self._standardize_x(X_windows)
        y_std, _ = self._forward(X_std)
        res = y_std * self.target_std + self.target_mean  # (B, 2*H)
        res = res.reshape(-1, self.horizon, 2)

        h_steps = np.arange(1, self.horizon + 1, dtype=np.float64)[None, :]
        cv_x = cur_vx[:, None] * h_steps
        cv_y = cur_vy[:, None] * h_steps
        cv = np.stack([cv_x, cv_y], axis=-1)  # (B, H, 2)
        return cv + res

    def fit(
        self,
        X_train: np.ndarray,
        Y_res_train: np.ndarray,
        epochs: int = 35,
        batch_size: int = 256,
        lr: float = 3e-3,
        seed: int = 42,
    ) -> dict:
        """Train LSTM with mini-batch Adam on standardized residual displacement targets."""
        if len(X_train) < 10:
            raise ValueError("Need at least 10 training windows to fit LSTM.")

        self.feat_mean = np.mean(X_train, axis=(0, 1))
        self.feat_std = np.maximum(np.std(X_train, axis=(0, 1)), 1e-3)
        self.target_mean = np.mean(Y_res_train, axis=0)
        self.target_std = np.maximum(np.std(Y_res_train, axis=0), 1e-3)

        X_std = self._standardize_x(X_train)
        Y_std = (Y_res_train - self.target_mean) / self.target_std

        params = {
            "W_ih": self.W_ih,
            "W_hh": self.W_hh,
            "b": self.b,
            "W_out": self.W_out,
            "b_out": self.b_out,
        }
        m = {k: np.zeros_like(v) for k, v in params.items()}
        v = {k: np.zeros_like(v) for k, v in params.items()}
        beta1, beta2, eps = 0.9, 0.999, 1e-8

        rng = np.random.default_rng(seed)
        N = len(X_std)
        step_num = 0
        loss_history: List[float] = []

        for epoch in range(epochs):
            perm = rng.permutation(N)
            epoch_loss = 0.0
            n_batches = 0

            for start in range(0, N, batch_size):
                idx = perm[start : start + batch_size]
                xb = X_std[idx]
                yb = Y_std[idx]

                pred, caches = self._forward(xb)
                diff = pred - yb
                # Smooth L1 / Huber loss for robustness to occasional abrupt lane/stop events
                abs_diff = np.abs(diff)
                delta = 1.5
                huber = np.where(
                    abs_diff <= delta,
                    0.5 * diff * diff,
                    delta * (abs_diff - 0.5 * delta),
                )
                loss = float(np.mean(huber))
                epoch_loss += loss
                n_batches += 1

                d_y = np.where(abs_diff <= delta, diff, delta * np.sign(diff)) / diff.size
                grads, _ = self._backward(d_y, caches)

                # Global gradient norm clipping
                total_norm = math.sqrt(sum(float(np.sum(g * g)) for g in grads.values()))
                if total_norm > 5.0:
                    scale = 5.0 / total_norm
                    for k in grads:
                        grads[k] *= scale

                step_num += 1
                lr_t = lr * (0.985 ** epoch)
                for k, p in params.items():
                    g = grads[k] + 1e-5 * p  # subtle L2 weight decay
                    m[k] = beta1 * m[k] + (1.0 - beta1) * g
                    v[k] = beta2 * v[k] + (1.0 - beta2) * (g * g)
                    m_hat = m[k] / (1.0 - beta1 ** step_num)
                    v_hat = v[k] / (1.0 - beta2 ** step_num)
                    p -= lr_t * m_hat / (np.sqrt(v_hat) + eps)

            loss_history.append(round(epoch_loss / max(n_batches, 1), 5))

        self.trained = True
        return {
            "train_windows": int(N),
            "epochs": epochs,
            "initial_loss": loss_history[0],
            "final_loss": loss_history[-1],
            "loss_history": loss_history,
        }

    def evaluate(
        self,
        X_test: np.ndarray,
        Y_abs_offsets_test: np.ndarray,
        cur_vx_test: np.ndarray,
        cur_vy_test: np.ndarray,
    ) -> dict:
        """Benchmark LSTM displacement errors (ADE / FDE / per-horizon RMSE) vs Constant-Velocity."""
        if len(X_test) == 0:
            return {"test_windows": 0}

        pred_offsets = self.predict_batch_offsets(X_test, cur_vx_test, cur_vy_test)
        h_steps = np.arange(1, self.horizon + 1, dtype=np.float64)[None, :]
        cv_offsets = np.stack(
            [cur_vx_test[:, None] * h_steps, cur_vy_test[:, None] * h_steps], axis=-1
        )

        lstm_err = np.linalg.norm(pred_offsets - Y_abs_offsets_test, axis=-1)  # (N, H)
        cv_err = np.linalg.norm(cv_offsets - Y_abs_offsets_test, axis=-1)      # (N, H)

        lstm_ade = float(np.mean(lstm_err))
        cv_ade = float(np.mean(cv_err))
        lstm_fde = float(np.mean(lstm_err[:, -1]))
        cv_fde = float(np.mean(cv_err[:, -1]))

        ade_gain_pct = ((cv_ade - lstm_ade) / max(cv_ade, 1e-6)) * 100.0
        fde_gain_pct = ((cv_fde - lstm_fde) / max(cv_fde, 1e-6)) * 100.0

        return {
            "test_windows": int(len(X_test)),
            "lstm_ade_m": round(lstm_ade, 3),
            "cv_baseline_ade_m": round(cv_ade, 3),
            "ade_improvement_pct": round(ade_gain_pct, 2),
            "lstm_fde_5s_m": round(lstm_fde, 3),
            "cv_baseline_fde_5s_m": round(cv_fde, 3),
            "fde_improvement_pct": round(fde_gain_pct, 2),
            "lstm_rmse_1s_m": round(float(np.sqrt(np.mean(lstm_err[:, 0] ** 2))), 3),
            "lstm_rmse_3s_m": round(float(np.sqrt(np.mean(lstm_err[:, 2] ** 2))), 3),
            "lstm_rmse_5s_m": round(float(np.sqrt(np.mean(lstm_err[:, 4] ** 2))), 3),
        }

    def to_dict(self) -> dict:
        return {
            "window_size": self.window_size,
            "horizon": self.horizon,
            "input_dim": self.input_dim,
            "hidden_dim": self.hidden_dim,
            "feature_names": FEATURE_NAMES,
            "trained": self.trained,
            "W_ih": np.round(self.W_ih, 6).tolist(),
            "W_hh": np.round(self.W_hh, 6).tolist(),
            "b": np.round(self.b, 6).tolist(),
            "W_out": np.round(self.W_out, 6).tolist(),
            "b_out": np.round(self.b_out, 6).tolist(),
            "feat_mean": np.round(self.feat_mean, 6).tolist(),
            "feat_std": np.round(self.feat_std, 6).tolist(),
            "target_mean": np.round(self.target_mean, 6).tolist(),
            "target_std": np.round(self.target_std, 6).tolist(),
            "training_info": self.training_info,
        }

    @classmethod
    def from_dict(cls, data: dict) -> "LSTMMobilityPredictor":
        model = cls(
            window_size=int(data.get("window_size", WINDOW_SIZE)),
            horizon=int(data.get("horizon", HORIZON)),
            input_dim=int(data.get("input_dim", N_INPUT_FEATURES)),
            hidden_dim=int(data.get("hidden_dim", HIDDEN_DIM)),
        )
        model.trained = bool(data.get("trained", True))
        model.W_ih = np.array(data["W_ih"], dtype=np.float64)
        model.W_hh = np.array(data["W_hh"], dtype=np.float64)
        model.b = np.array(data["b"], dtype=np.float64)
        model.W_out = np.array(data["W_out"], dtype=np.float64)
        model.b_out = np.array(data["b_out"], dtype=np.float64)
        model.feat_mean = np.array(data["feat_mean"], dtype=np.float64)
        model.feat_std = np.array(data["feat_std"], dtype=np.float64)
        model.target_mean = np.array(data["target_mean"], dtype=np.float64)
        model.target_std = np.array(data["target_std"], dtype=np.float64)
        model.training_info = data.get("training_info", {})
        return model

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(self.to_dict(), indent=2), encoding="utf-8")

    @classmethod
    def load(cls, path: Path) -> "LSTMMobilityPredictor":
        return cls.from_dict(json.loads(path.read_text(encoding="utf-8")))


class VehicleMobilityTracker:
    """Maintains sliding kinematic windows for active vehicles and predicts t+1..t+5s positions."""

    def __init__(self, model: Optional[LSTMMobilityPredictor] = None) -> None:
        self.model = model or LSTMMobilityPredictor()
        self._history: Dict[str, Deque[np.ndarray]] = {}
        self._last_raw: Dict[str, dict] = {}

    def set_model(self, model: LSTMMobilityPredictor) -> None:
        self.model = model
        self._history.clear()
        self._last_raw.clear()

    def reset(self) -> None:
        self._history.clear()
        self._last_raw.clear()

    def update_and_predict(
        self, vehicles: Iterable[dict]
    ) -> Tuple[Dict[str, List[dict]], dict]:
        """Update per-vehicle kinematic histories and forecast future positions (1..5s)."""
        veh_list = list(vehicles)
        W = self.model.window_size
        active_ids = set()

        batch_windows = []
        batch_vx = []
        batch_vy = []
        batch_vehs = []

        for v in veh_list:
            vid = v["vehicle_id"]
            active_ids.add(vid)
            prev = self._last_raw.get(vid)
            feat = build_kinematic_step(v, prev)
            self._last_raw[vid] = v

            if vid not in self._history:
                self._history[vid] = deque(maxlen=W)
            self._history[vid].append(feat)

            buf = list(self._history[vid])
            if len(buf) < W:
                buf = [buf[0]] * (W - len(buf)) + buf

            vx, vy = velocity_components(v.get("speed", 0.0), v.get("angle", 0.0))
            batch_windows.append(np.vstack(buf))
            batch_vx.append(vx)
            batch_vy.append(vy)
            batch_vehs.append(v)

        # Prune vehicles that exited the simulation
        for stale in [k for k in self._history.keys() if k not in active_ids]:
            self._history.pop(stale, None)
            self._last_raw.pop(stale, None)

        predictions: Dict[str, List[dict]] = {}
        disp_5s_list: List[float] = []
        pred_items: List[dict] = []

        if batch_vehs:
            X = np.stack(batch_windows, axis=0)
            vx_arr = np.array(batch_vx, dtype=np.float64)
            vy_arr = np.array(batch_vy, dtype=np.float64)
            offsets = self.model.predict_batch_offsets(X, vx_arr, vy_arr)  # (N, H, 2)

            for idx, v in enumerate(batch_vehs):
                vid = v["vehicle_id"]
                x0, y0 = float(v["x"]), float(v["y"])
                cur_speed = float(v.get("speed", 0.0))
                cur_angle = float(v.get("angle", 0.0))
                traj = []
                for h_idx in range(self.model.horizon):
                    dx_h = float(offsets[idx, h_idx, 0])
                    dy_h = float(offsets[idx, h_idx, 1])
                    prev_dx = 0.0 if h_idx == 0 else float(offsets[idx, h_idx - 1, 0])
                    prev_dy = 0.0 if h_idx == 0 else float(offsets[idx, h_idx - 1, 1])
                    step_spd = math.hypot(dx_h - prev_dx, dy_h - prev_dy)
                    traj.append({
                        "step_offset": h_idx + 1,
                        "x": round(x0 + dx_h, 3),
                        "y": round(y0 + dy_h, 3),
                        "dx": round(dx_h, 3),
                        "dy": round(dy_h, 3),
                        "speed_mps": round(step_spd, 2),
                    })
                predictions[vid] = traj
                d5 = math.hypot(traj[-1]["dx"], traj[-1]["dy"])
                disp_5s_list.append(d5)
                pred_3s_spd = traj[2]["speed_mps"] if len(traj) >= 3 else cur_speed
                pred_5s_spd = traj[-1]["speed_mps"] if traj else cur_speed

                # Classify upcoming maneuver from predicted heading & speed change
                step3_heading = (
                    math.degrees(math.atan2(traj[2]["dx"], traj[2]["dy"])) % 360.0
                    if math.hypot(traj[2]["dx"], traj[2]["dy"]) > 1.0
                    else cur_angle
                )
                turn_deg = ((step3_heading - cur_angle + 540.0) % 360.0) - 180.0
                if pred_3s_spd < 0.8:
                    maneuver = "STOPPING"
                elif cur_speed - pred_3s_spd >= 2.2:
                    maneuver = "BRAKING"
                elif turn_deg >= 18.0:
                    maneuver = "TURNING_RIGHT"
                elif turn_deg <= -18.0:
                    maneuver = "TURNING_LEFT"
                elif pred_3s_spd - cur_speed >= 2.0:
                    maneuver = "ACCELERATING"
                else:
                    maneuver = "CRUISING"

                pred_items.append({
                    "vehicle_id": vid,
                    "current_x": round(x0, 2),
                    "current_y": round(y0, 2),
                    "speed": round(cur_speed, 2),
                    "predicted_speed_3s_mps": pred_3s_spd,
                    "predicted_speed_5s_mps": pred_5s_spd,
                    "maneuver": maneuver,
                    "pred_1s": traj[0],
                    "pred_2s": traj[1],
                    "pred_3s": traj[2],
                    "pred_4s": traj[3],
                    "pred_5s": traj[4],
                    "predicted_travel_5s_m": round(d5, 2),
                })

        summary = {
            "model_trained": self.model.trained,
            "window_size": self.model.window_size,
            "horizon_steps": self.model.horizon,
            "tracked_vehicles": len(predictions),
            "avg_predicted_5s_travel_m": round(
                sum(disp_5s_list) / len(disp_5s_list), 2
            )
            if disp_5s_list
            else 0.0,
            "vehicles": pred_items[:200],
        }
        return predictions, summary


def build_trajectory_windows_from_csv(
    vehicle_csv: Path,
    window_size: int = WINDOW_SIZE,
    horizon: int = HORIZON,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, List[str]]:
    """
    Extract sliding-window mobility sequences grouped by vehicle_id from CSV.

    Returns:
        (X_windows, Y_res, Y_abs, cur_vx, cur_vy, vehicle_ids_per_sample)
    """
    import pandas as pd

    df = pd.read_csv(
        vehicle_csv,
        dtype={"vehicle_id": str, "road_id": str, "lane_id": str},
    )
    if df.empty:
        raise ValueError(f"{vehicle_csv} is empty.")

    df["vehicle_id"] = df["vehicle_id"].astype(str)
    df = df.sort_values(["vehicle_id", "simulation_time"])
    X_list, Y_res_list, Y_abs_list, vx_list, vy_list, vid_list = [], [], [], [], [], []

    for vid, group in df.groupby("vehicle_id", sort=False):
        rows = group.to_dict(orient="records")
        if len(rows) < window_size + horizon:
            continue

        # Split into valid contiguous dt=1s chunks so one gap doesn't discard the whole vehicle
        chunks = []
        cur_rows = []
        cur_feats = []
        prev = None
        for r in rows:
            if prev is not None and abs(float(r["simulation_time"]) - float(prev["simulation_time"]) - 1.0) > 0.25:
                if len(cur_rows) >= window_size + horizon:
                    chunks.append((cur_rows, cur_feats))
                cur_rows = []
                cur_feats = []
                prev = None
            cur_rows.append(r)
            cur_feats.append(build_kinematic_step(r, prev))
            prev = r
        if len(cur_rows) >= window_size + horizon:
            chunks.append((cur_rows, cur_feats))

        for chunk_rows, chunk_feats in chunks:
            feats_arr = np.vstack(chunk_feats)
            xs = np.array([float(r["x"]) for r in chunk_rows], dtype=np.float64)
            ys = np.array([float(r["y"]) for r in chunk_rows], dtype=np.float64)

            for t in range(window_size - 1, len(chunk_rows) - horizon):
                win = feats_arr[t - window_size + 1 : t + 1]
                vx_t = float(feats_arr[t, 2])
                vy_t = float(feats_arr[t, 3])

                abs_off = np.empty((horizon, 2), dtype=np.float64)
                res_off = np.empty((horizon, 2), dtype=np.float64)
                for h in range(1, horizon + 1):
                    dx_h = xs[t + h] - xs[t]
                    dy_h = ys[t + h] - ys[t]
                    abs_off[h - 1] = [dx_h, dy_h]
                    res_off[h - 1] = [dx_h - vx_t * h, dy_h - vy_t * h]

                X_list.append(win)
                Y_abs_list.append(abs_off)
                Y_res_list.append(res_off.reshape(-1))
                vx_list.append(vx_t)
                vy_list.append(vy_t)
                vid_list.append(str(vid))

    if not X_list:
        raise ValueError("Not enough contiguous vehicle trajectories to extract LSTM windows.")

    return (
        np.stack(X_list, axis=0),
        np.stack(Y_res_list, axis=0),
        np.stack(Y_abs_list, axis=0),
        np.array(vx_list, dtype=np.float64),
        np.array(vy_list, dtype=np.float64),
        vid_list,
    )


def train_and_save_lstm(
    vehicle_csv: Path,
    model_path: Path,
    epochs: int = 55,
    hidden_dim: int = 48,
) -> dict:
    """Extract trajectory windows, split 80/20 by vehicle ID, train LSTM, benchmark vs CV, and save."""
    X, Y_res, Y_abs, cur_vx, cur_vy, vids = build_trajectory_windows_from_csv(vehicle_csv)

    unique_vids = list(dict.fromkeys(vids))
    split_v = max(1, int(0.8 * len(unique_vids)))
    train_vid_set = set(unique_vids[:split_v])

    train_mask = np.array([v in train_vid_set for v in vids], dtype=bool)
    test_mask = ~train_mask
    if not np.any(test_mask):
        # Fallback split if dataset has very few vehicles
        idx_cut = max(1, int(0.8 * len(X)))
        train_mask = np.zeros(len(X), dtype=bool)
        train_mask[:idx_cut] = True
        test_mask = ~train_mask

    model = LSTMMobilityPredictor(hidden_dim=hidden_dim)
    train_stats = model.fit(X[train_mask], Y_res[train_mask], epochs=epochs, batch_size=256)
    eval_stats = model.evaluate(
        X[test_mask], Y_abs[test_mask], cur_vx[test_mask], cur_vy[test_mask]
    )

    model.training_info = {
        "source": str(vehicle_csv.name),
        "total_windows": int(len(X)),
        "unique_vehicles": len(unique_vids),
        "train_stats": train_stats,
        "eval_stats": eval_stats,
    }
    model.save(model_path)

    return {
        "model_path": str(model_path),
        "total_windows": int(len(X)),
        "unique_vehicles": len(unique_vids),
        "train_stats": {k: v for k, v in train_stats.items() if k != "loss_history"},
        "eval_stats": eval_stats,
    }
