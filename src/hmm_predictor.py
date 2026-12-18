"""
SDVN Step-2 Module: Hidden Markov Model (HMM) Link-Quality & Future State Predictor.

Models each V2V / V2I wireless link over time as evolving through 4 latent
quality regimes:
    0: EXCELLENT  (high SNR, high PDR, low ETX, long LET)
    1: GOOD       (stable connectivity, moderate-high PDR)
    2: DEGRADING  (rising distance / interference / negative margin)
    3: CRITICAL   (imminent link breakage / high packet loss)

Supports:
  - Log-space Forward-Backward (Baum-Welch EM) training on link QoS sequences
  - Exact Viterbi path decoding
  - Online per-step Bayesian filtering across active SUMO links
  - Multi-step ahead state & QoS prediction (t+1s, t+3s, t+5s)
  - JSON persistence under models/hmm_link_model.json
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np
from scipy.special import logsumexp

from src.qos_pipeline import QoSPipeline

STATE_NAMES = ["EXCELLENT", "GOOD", "DEGRADING", "CRITICAL"]
N_STATES = len(STATE_NAMES)
FEATURE_NAMES = ["snr_db", "pdr", "log_etx", "closing_rate_mps", "log_let_s"]
N_FEATURES = len(FEATURE_NAMES)


def extract_link_features(link: dict) -> np.ndarray:
    """Convert a QoS link record into the 5D continuous HMM observation vector."""
    snr_db = float(link.get("snr_db", 15.0))
    pdr = float(link.get("pdr", 0.8))
    etx = max(1.0, float(link.get("etx", 1.25)))
    closing_rate = float(link.get("closing_rate_mps", 0.0))
    let_s = max(0.0, float(link.get("let_s", 10.0)))
    return np.array(
        [
            snr_db,
            pdr,
            math.log(etx),
            closing_rate,
            math.log1p(let_s),
        ],
        dtype=np.float64,
    )


def _heuristic_state_label(link_or_feat: np.ndarray) -> int:
    """Deterministic quality regime proxy for initialization and evaluation reference."""
    pdr = float(link_or_feat[1])
    if pdr >= 0.86:
        return 0  # EXCELLENT
    if pdr >= 0.70:
        return 1  # GOOD
    if pdr >= 0.45:
        return 2  # DEGRADING
    return 3      # CRITICAL


class LinkQualityHMM:
    """4-State Diagonal-Covariance Gaussian HMM for V2V/V2I link quality."""

    def __init__(self) -> None:
        # Physically calibrated defaults before data-driven Baum-Welch training
        self.pi = np.array([0.35, 0.35, 0.20, 0.10], dtype=np.float64)
        self.A = np.array(
            [
                [0.82, 0.14, 0.03, 0.01],
                [0.10, 0.76, 0.12, 0.02],
                [0.02, 0.14, 0.68, 0.16],
                [0.01, 0.04, 0.17, 0.78],
            ],
            dtype=np.float64,
        )
        # Standardization stats: [snr_db, pdr, log_etx, closing_rate_mps, log_let_s]
        self.feat_mean = np.array([18.0, 0.75, 0.65, 0.0, 2.9], dtype=np.float64)
        self.feat_std = np.array([9.5, 0.22, 0.85, 10.0, 1.1], dtype=np.float64)

        # Standardized emission means ordered from EXCELLENT (0) -> CRITICAL (3)
        self.means = np.array(
            [
                [1.15, 0.82, -0.62, -0.25, 0.75],
                [0.25, 0.30, -0.25, 0.00, 0.20],
                [-0.55, -0.45, 0.35, 0.25, -0.35],
                [-1.25, -1.65, 1.45, 0.55, -0.95],
            ],
            dtype=np.float64,
        )
        self.vars = np.full((N_STATES, N_FEATURES), 0.55, dtype=np.float64)

        # Unstandardized representative QoS per state for expectation forecasts
        self.state_pdr_means = np.array([0.92, 0.80, 0.60, 0.28], dtype=np.float64)
        self.state_etx_means = np.array([1.18, 1.56, 2.85, 14.0], dtype=np.float64)
        self.trained = False
        self.training_info: dict = {"source": "prior_default"}

    def standardize(self, X: np.ndarray) -> np.ndarray:
        return (X - self.feat_mean) / np.maximum(self.feat_std, 1e-6)

    def _emission_log_probs(self, X_std: np.ndarray) -> np.ndarray:
        """Compute log N(x_t | mu_s, var_s) of shape (T, N_STATES)."""
        # X_std: (T, F), means: (S, F), vars: (S, F)
        vars_safe = np.maximum(self.vars, 1e-3)
        diff = X_std[:, None, :] - self.means[None, :, :]
        log_det = np.sum(np.log(2.0 * np.pi * vars_safe), axis=1)  # (S,)
        quad = np.sum((diff * diff) / vars_safe[None, :, :], axis=2)  # (T, S)
        return -0.5 * (log_det[None, :] + quad)

    def _forward_log(self, log_emit: np.ndarray) -> Tuple[np.ndarray, float]:
        """Log-space forward pass returning (log_alpha (T, S), total_log_likelihood)."""
        T = log_emit.shape[0]
        log_A = np.log(np.maximum(self.A, 1e-12))
        log_pi = np.log(np.maximum(self.pi, 1e-12))

        log_alpha = np.empty((T, N_STATES), dtype=np.float64)
        log_alpha[0] = log_pi + log_emit[0]
        for t in range(1, T):
            prev = log_alpha[t - 1][:, None] + log_A
            m = np.max(prev, axis=0)
            log_alpha[t] = m + np.log(np.sum(np.exp(prev - m), axis=0)) + log_emit[t]

        m_end = float(np.max(log_alpha[-1]))
        total_ll = m_end + float(np.log(np.sum(np.exp(log_alpha[-1] - m_end))))
        return log_alpha, total_ll

    def _backward_log(self, log_emit: np.ndarray) -> np.ndarray:
        """Log-space backward pass returning log_beta (T, S)."""
        T = log_emit.shape[0]
        log_A = np.log(np.maximum(self.A, 1e-12))
        log_beta = np.zeros((T, N_STATES), dtype=np.float64)

        for t in range(T - 2, -1, -1):
            nxt = log_A + (log_emit[t + 1] + log_beta[t + 1])[None, :]
            m = np.max(nxt, axis=1)
            log_beta[t] = m + np.log(np.sum(np.exp(nxt - m[:, None]), axis=1))

        return log_beta

    def forward_filter_step(
        self, prev_posterior: Optional[np.ndarray], raw_obs: np.ndarray
    ) -> np.ndarray:
        """Single online Bayesian filtering update P(z_t | o_{1:t})."""
        obs_std = self.standardize(raw_obs.reshape(1, -1))
        log_emit = self._emission_log_probs(obs_std)[0]  # (S,)

        if prev_posterior is None:
            prior = np.maximum(self.pi, 1e-12)
        else:
            prior = np.maximum(prev_posterior @ self.A, 1e-12)

        log_post = np.log(prior) + log_emit
        log_post -= float(logsumexp(log_post))
        post = np.exp(log_post)
        return post / np.sum(post)

    def filter_sequence(self, raw_seq: np.ndarray) -> np.ndarray:
        """Compute posterior state probabilities (T, N_STATES) across an entire sequence."""
        X_std = self.standardize(raw_seq)
        log_emit = self._emission_log_probs(X_std)
        log_alpha, _ = self._forward_log(log_emit)
        norm = logsumexp(log_alpha, axis=1, keepdims=True)
        return np.exp(log_alpha - norm)

    def viterbi(self, raw_seq: np.ndarray) -> List[int]:
        """Find most likely hidden state sequence using Viterbi decoding."""
        X_std = self.standardize(raw_seq)
        log_emit = self._emission_log_probs(X_std)
        T = log_emit.shape[0]
        log_A = np.log(np.maximum(self.A, 1e-12))
        log_pi = np.log(np.maximum(self.pi, 1e-12))

        dp = np.empty((T, N_STATES), dtype=np.float64)
        back = np.zeros((T, N_STATES), dtype=np.int32)
        dp[0] = log_pi + log_emit[0]

        for t in range(1, T):
            scores = dp[t - 1][:, None] + log_A
            best_prev = np.argmax(scores, axis=0)
            back[t] = best_prev
            dp[t] = scores[best_prev, np.arange(N_STATES)] + log_emit[t]

        path = [0] * T
        path[-1] = int(np.argmax(dp[-1]))
        for t in range(T - 2, -1, -1):
            path[t] = int(back[t + 1, path[t + 1]])
        return path

    def predict_from_posterior(
        self, posterior: np.ndarray, horizons: Sequence[int] = (1, 3, 5)
    ) -> dict:
        """Roll the state belief forward h steps via P(z_{t+h}) = posterior @ A^h."""
        cur_idx = int(np.argmax(posterior))
        out: dict = {
            "current_state": STATE_NAMES[cur_idx],
            "current_state_idx": cur_idx,
            "confidence": round(float(posterior[cur_idx]), 4),
            "state_probs": {
                STATE_NAMES[i]: round(float(posterior[i]), 4)
                for i in range(N_STATES)
            },
            "horizons": {},
        }

        for h in horizons:
            A_h = np.linalg.matrix_power(self.A, int(h))
            future_p = posterior @ A_h
            future_p = future_p / np.sum(future_p)
            f_idx = int(np.argmax(future_p))
            pred_pdr = float(np.dot(future_p, self.state_pdr_means))
            pred_etx = float(np.dot(future_p, self.state_etx_means))
            break_prob = float(future_p[3])
            risk_prob = float(future_p[2] + future_p[3])

            out["horizons"][str(h)] = {
                "step_offset": int(h),
                "predicted_state": STATE_NAMES[f_idx],
                "confidence": round(float(future_p[f_idx]), 4),
                "state_probs": {
                    STATE_NAMES[i]: round(float(future_p[i]), 4)
                    for i in range(N_STATES)
                },
                "predicted_pdr": round(pred_pdr, 4),
                "predicted_etx": round(pred_etx, 3),
                "break_prob": round(break_prob, 4),
                "risk_prob": round(risk_prob, 4),
            }

        return out

    def fit(
        self,
        raw_sequences: List[np.ndarray],
        n_iter: int = 18,
        tol: float = 0.5,
        max_train_seqs: int = 1200,
    ) -> dict:
        """
        Train HMM parameters on real link observation sequences using Baum-Welch EM.

        Sequences are standardized, quantile-initialized (so states align cleanly
        from EXCELLENT=0 to CRITICAL=3), refined via EM, and post-sorted by mean PDR.
        """
        valid_seqs = [np.asarray(s, dtype=np.float64) for s in raw_sequences if len(s) >= 3]
        if not valid_seqs:
            raise ValueError("Need at least one sequence of length >= 3 to train HMM.")

        if max_train_seqs and len(valid_seqs) > max_train_seqs:
            step = len(valid_seqs) / max_train_seqs
            valid_seqs = [valid_seqs[int(i * step)] for i in range(max_train_seqs)]

        stacked = np.vstack(valid_seqs)
        self.feat_mean = np.mean(stacked, axis=0)
        self.feat_std = np.maximum(np.std(stacked, axis=0), 1e-3)

        std_seqs = [self.standardize(s) for s in valid_seqs]
        stacked_std = np.vstack(std_seqs)

        # Quantile initialization using PDR (index 1) so states start meaningfully ordered
        pdr_vals = stacked[:, 1]
        q75, q50, q25 = np.quantile(pdr_vals, [0.75, 0.50, 0.25])
        init_labels = np.where(
            pdr_vals >= q75,
            0,
            np.where(pdr_vals >= q50, 1, np.where(pdr_vals >= q25, 2, 3)),
        )
        for s in range(N_STATES):
            mask = init_labels == s
            if np.sum(mask) >= 5:
                self.means[s] = np.mean(stacked_std[mask], axis=0)
                self.vars[s] = np.maximum(np.var(stacked_std[mask], axis=0), 0.08)

        # Empirical initial transition counts from quantile labels
        trans_counts = np.full((N_STATES, N_STATES), 1.0, dtype=np.float64)
        init_counts = np.full(N_STATES, 1.0, dtype=np.float64)
        for seq in valid_seqs:
            p = seq[:, 1]
            lbl = np.where(
                p >= q75, 0, np.where(p >= q50, 1, np.where(p >= q25, 2, 3))
            )
            init_counts[lbl[0]] += 1.0
            for t in range(len(lbl) - 1):
                trans_counts[lbl[t], lbl[t + 1]] += 1.0
        self.pi = init_counts / np.sum(init_counts)
        self.A = trans_counts / np.sum(trans_counts, axis=1, keepdims=True)

        # Baum-Welch EM iterations
        prev_ll = -float("inf")
        ll_history: List[float] = []

        for _ in range(n_iter):
            pi_acc = np.full(N_STATES, 0.5, dtype=np.float64)
            A_num = np.full((N_STATES, N_STATES), 0.5, dtype=np.float64)
            A_den = np.full((N_STATES, 1), 0.5 * N_STATES, dtype=np.float64)
            gamma_sum = np.zeros(N_STATES, dtype=np.float64)
            x_acc = np.zeros((N_STATES, N_FEATURES), dtype=np.float64)
            x2_acc = np.zeros((N_STATES, N_FEATURES), dtype=np.float64)

            total_ll = 0.0
            log_A = np.log(np.maximum(self.A, 1e-12))

            for X_std in std_seqs:
                log_emit = self._emission_log_probs(X_std)
                log_alpha, seq_ll = self._forward_log(log_emit)
                log_beta = self._backward_log(log_emit)
                total_ll += seq_ll

                # Posterior state responsibilities gamma (T, S)
                log_gamma = log_alpha + log_beta
                mg = np.max(log_gamma, axis=1, keepdims=True)
                log_gamma -= mg + np.log(np.sum(np.exp(log_gamma - mg), axis=1, keepdims=True))
                gamma = np.exp(log_gamma)

                pi_acc += gamma[0]
                g_sum = np.sum(gamma, axis=0)
                gamma_sum += g_sum
                x_acc += gamma.T @ X_std
                x2_acc += gamma.T @ (X_std * X_std)

                # Pairwise transition expectations xi (T-1, S, S)
                T = X_std.shape[0]
                if T > 1:
                    log_xi = (
                        log_alpha[:-1, :, None]
                        + log_A[None, :, :]
                        + (log_emit[1:, None, :] + log_beta[1:, None, :])
                    )
                    mx = np.max(log_xi, axis=(1, 2), keepdims=True)
                    log_xi -= mx + np.log(np.sum(np.exp(log_xi - mx), axis=(1, 2), keepdims=True))
                    xi = np.exp(log_xi)
                    A_num += np.sum(xi, axis=0)
                    A_den += np.sum(gamma[:-1], axis=0)[:, None]

            self.pi = pi_acc / np.sum(pi_acc)
            self.A = A_num / np.maximum(A_den, 1e-9)
            self.A /= np.sum(self.A, axis=1, keepdims=True)

            safe_gs = np.maximum(gamma_sum[:, None], 1e-6)
            self.means = x_acc / safe_gs
            second_moment = x2_acc / safe_gs
            self.vars = np.maximum(second_moment - self.means * self.means, 0.05)

            ll_history.append(round(total_ll, 2))
            if abs(total_ll - prev_ll) < tol:
                break
            prev_ll = total_ll

        # Enforce canonical state ordering: 0=EXCELLENT (highest unstandardized PDR) -> 3=CRITICAL
        unstd_pdr = self.means[:, 1] * self.feat_std[1] + self.feat_mean[1]
        order = np.argsort(-unstd_pdr)
        self.pi = self.pi[order]
        self.A = self.A[np.ix_(order, order)]
        self.means = self.means[order]
        self.vars = self.vars[order]

        # Compute representative PDR & ETX per state in original scale
        self.state_pdr_means = np.clip(
            self.means[:, 1] * self.feat_std[1] + self.feat_mean[1], 0.05, 0.99
        )
        unstd_log_etx = self.means[:, 2] * self.feat_std[2] + self.feat_mean[2]
        self.state_etx_means = np.clip(np.exp(unstd_log_etx), 1.0, 50.0)

        self.trained = True
        return {
            "num_sequences": len(valid_seqs),
            "total_observations": int(stacked.shape[0]),
            "em_iterations": len(ll_history),
            "final_log_likelihood": ll_history[-1],
        }

    def evaluate(self, test_sequences: List[np.ndarray]) -> dict:
        """Evaluate next-step (t+1) and 3-step (t+3) state/QoS prediction on held-out sequences."""
        valid = [np.asarray(s, dtype=np.float64) for s in test_sequences if len(s) >= 5]
        if not valid:
            return {"evaluated_sequences": 0}

        A1 = self.A
        A3 = self.A @ self.A @ self.A

        n_t1 = 0
        correct_t1 = 0
        pdr_errors_t1: List[float] = []
        etx_errors_t1: List[float] = []
        n_t3 = 0
        correct_t3 = 0
        pdr_errors_t3: List[float] = []
        risk_tp = risk_fp = risk_fn = 0
        total_ll = 0.0

        for seq in valid:
            X_std = self.standardize(seq)
            _, seq_ll = self._forward_log(self._emission_log_probs(X_std))
            total_ll += seq_ll

            viterbi_states = self.viterbi(seq)
            posteriors = self.filter_sequence(seq)

            # Vectorized future distributions across all timesteps in this sequence
            fut1 = posteriors @ A1
            fut3 = posteriors @ A3
            pred_s1_all = np.argmax(fut1, axis=1)
            pred_s3_all = np.argmax(fut3, axis=1)
            pred_pdr1_all = fut1 @ self.state_pdr_means
            pred_etx1_all = fut1 @ self.state_etx_means
            pred_pdr3_all = fut3 @ self.state_pdr_means
            risk1_all = fut1[:, 2] + fut1[:, 3]

            for t in range(len(seq) - 1):
                if int(pred_s1_all[t]) == viterbi_states[t + 1]:
                    correct_t1 += 1
                pdr_errors_t1.append(abs(float(pred_pdr1_all[t]) - float(seq[t + 1, 1])))
                etx_errors_t1.append(abs(float(pred_etx1_all[t]) - math.exp(float(seq[t + 1, 2]))))
                n_t1 += 1

                pred_risk = float(risk1_all[t]) >= 0.5
                actual_risk = _heuristic_state_label(seq[t + 1]) >= 2
                if pred_risk and actual_risk:
                    risk_tp += 1
                elif pred_risk and not actual_risk:
                    risk_fp += 1
                elif not pred_risk and actual_risk:
                    risk_fn += 1

                if t + 3 < len(seq):
                    if int(pred_s3_all[t]) == viterbi_states[t + 3]:
                        correct_t3 += 1
                    pdr_errors_t3.append(abs(float(pred_pdr3_all[t]) - float(seq[t + 3, 1])))
                    n_t3 += 1

        prec = risk_tp / max(risk_tp + risk_fp, 1)
        rec = risk_tp / max(risk_tp + risk_fn, 1)
        f1 = (2 * prec * rec / max(prec + rec, 1e-9)) if (prec + rec) > 0 else 0.0

        return {
            "evaluated_sequences": len(valid),
            "t1_steps": n_t1,
            "t1_state_accuracy_pct": round((correct_t1 / max(n_t1, 1)) * 100.0, 2),
            "t1_pdr_mae": round(float(np.mean(pdr_errors_t1)) if pdr_errors_t1 else 0.0, 4),
            "t1_etx_mae": round(float(np.mean(etx_errors_t1)) if etx_errors_t1 else 0.0, 3),
            "t3_steps": n_t3,
            "t3_state_accuracy_pct": round((correct_t3 / max(n_t3, 1)) * 100.0, 2),
            "t3_pdr_mae": round(float(np.mean(pdr_errors_t3)) if pdr_errors_t3 else 0.0, 4),
            "risk_warning_precision": round(prec, 3),
            "risk_warning_recall": round(rec, 3),
            "risk_warning_f1": round(f1, 3),
            "test_log_likelihood": round(total_ll, 2),
        }

    def to_dict(self) -> dict:
        return {
            "state_names": STATE_NAMES,
            "feature_names": FEATURE_NAMES,
            "trained": self.trained,
            "pi": np.round(self.pi, 6).tolist(),
            "A": np.round(self.A, 6).tolist(),
            "feat_mean": np.round(self.feat_mean, 6).tolist(),
            "feat_std": np.round(self.feat_std, 6).tolist(),
            "means": np.round(self.means, 6).tolist(),
            "vars": np.round(self.vars, 6).tolist(),
            "state_pdr_means": np.round(self.state_pdr_means, 5).tolist(),
            "state_etx_means": np.round(self.state_etx_means, 4).tolist(),
            "training_info": self.training_info,
        }

    @classmethod
    def from_dict(cls, data: dict) -> "LinkQualityHMM":
        model = cls()
        model.trained = bool(data.get("trained", True))
        model.pi = np.array(data["pi"], dtype=np.float64)
        model.A = np.array(data["A"], dtype=np.float64)
        model.feat_mean = np.array(data["feat_mean"], dtype=np.float64)
        model.feat_std = np.array(data["feat_std"], dtype=np.float64)
        model.means = np.array(data["means"], dtype=np.float64)
        model.vars = np.array(data["vars"], dtype=np.float64)
        model.state_pdr_means = np.array(data["state_pdr_means"], dtype=np.float64)
        model.state_etx_means = np.array(data["state_etx_means"], dtype=np.float64)
        model.training_info = data.get("training_info", {})
        return model

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(self.to_dict(), indent=2), encoding="utf-8")

    @classmethod
    def load(cls, path: Path) -> "LinkQualityHMM":
        return cls.from_dict(json.loads(path.read_text(encoding="utf-8")))


class LinkHMMTracker:
    """Maintains online HMM belief states across live SUMO steps for every active link."""

    def __init__(self, model: Optional[LinkQualityHMM] = None) -> None:
        self.model = model or LinkQualityHMM()
        self._beliefs: Dict[str, np.ndarray] = {}

    def set_model(self, model: LinkQualityHMM) -> None:
        self.model = model
        self._beliefs.clear()

    def reset(self) -> None:
        self._beliefs.clear()

    def update_and_predict(self, links: List[dict]) -> Tuple[List[dict], dict]:
        """Run online filtering + (1s, 3s, 5s) prediction for all active links in a step."""
        new_beliefs: Dict[str, np.ndarray] = {}
        state_counts = {name: 0 for name in STATE_NAMES}
        predicted_at_risk_3s = 0
        predicted_break_5s = 0
        at_risk_links: List[dict] = []
        annotated: List[dict] = []

        for link in links:
            lid = link["link_id"]
            obs = extract_link_features(link)
            prev_post = self._beliefs.get(lid)
            post = self.model.forward_filter_step(prev_post, obs)
            new_beliefs[lid] = post

            pred = self.model.predict_from_posterior(post, horizons=(1, 3, 5))
            cur_state = pred["current_state"]
            state_counts[cur_state] += 1

            h1 = pred["horizons"]["1"]
            h3 = pred["horizons"]["3"]
            h5 = pred["horizons"]["5"]

            if h3["risk_prob"] >= 0.5:
                predicted_at_risk_3s += 1
            if h5["break_prob"] >= 0.35:
                predicted_break_5s += 1

            enriched = dict(link)
            enriched["hmm"] = pred
            annotated.append(enriched)

            if h3["risk_prob"] >= 0.45 or cur_state in ("DEGRADING", "CRITICAL"):
                at_risk_links.append({
                    "link_id": lid,
                    "link_type": link["link_type"],
                    "current_state": cur_state,
                    "pdr": link["pdr"],
                    "etx": link["etx"],
                    "let_s": link["let_s"],
                    "pred_state_3s": h3["predicted_state"],
                    "pred_pdr_3s": h3["predicted_pdr"],
                    "risk_prob_3s": h3["risk_prob"],
                    "break_prob_5s": h5["break_prob"],
                })

        self._beliefs = new_beliefs
        at_risk_links.sort(key=lambda x: x["risk_prob_3s"], reverse=True)

        summary = {
            "model_trained": self.model.trained,
            "tracked_links": len(annotated),
            "state_counts": state_counts,
            "predicted_at_risk_3s": predicted_at_risk_3s,
            "predicted_break_5s": predicted_break_5s,
            "at_risk_links": at_risk_links[:10],
        }
        return annotated, summary


def build_link_sequences_from_vehicle_csv(
    vehicle_csv: Path,
    roadside_units: List[dict],
    min_seq_len: int = 4,
    max_steps: Optional[int] = None,
) -> List[np.ndarray]:
    """
    Replay recorded SUMO vehicle telemetry through QoSPipeline to build
    contiguous per-link observation sequences for HMM training/evaluation.
    """
    import pandas as pd

    df = pd.read_csv(
        vehicle_csv,
        dtype={"vehicle_id": str, "road_id": str, "lane_id": str},
    )
    if df.empty:
        return []

    df["vehicle_id"] = df["vehicle_id"].astype(str)
    df = df.sort_values("simulation_time")
    pipe = QoSPipeline()

    # Track contiguous runs per link_id (split sequence if a link disappears for >=2 steps)
    active_runs: Dict[str, List[np.ndarray]] = {}
    last_seen_step: Dict[str, int] = {}
    finished_seqs: List[np.ndarray] = []

    step_idx = 0
    for sim_time, group in df.groupby("simulation_time", sort=True):
        if max_steps is not None and step_idx >= max_steps:
            break
        vehs = group.to_dict(orient="records")
        links, _, _ = pipe.process_step(float(sim_time), vehs, roadside_units)

        seen_now = set()
        for link in links:
            lid = link["link_id"]
            seen_now.add(lid)
            feat = extract_link_features(link)
            if lid in active_runs and step_idx - last_seen_step[lid] <= 2:
                active_runs[lid].append(feat)
            else:
                if lid in active_runs and len(active_runs[lid]) >= min_seq_len:
                    finished_seqs.append(np.vstack(active_runs[lid]))
                active_runs[lid] = [feat]
            last_seen_step[lid] = step_idx

        # Flush links that vanished for > 2 steps
        to_flush = [
            lid for lid in list(active_runs.keys())
            if lid not in seen_now and step_idx - last_seen_step[lid] > 2
        ]
        for lid in to_flush:
            seq = active_runs.pop(lid)
            last_seen_step.pop(lid, None)
            if len(seq) >= min_seq_len:
                finished_seqs.append(np.vstack(seq))

        step_idx += 1

    for seq in active_runs.values():
        if len(seq) >= min_seq_len:
            finished_seqs.append(np.vstack(seq))

    return finished_seqs


def train_and_save_hmm(
    vehicle_csv: Path,
    roadside_units: List[dict],
    model_path: Path,
    min_seq_len: int = 5,
    n_iter: int = 18,
) -> dict:
    """Extract sequences from CSV, split 80/20, train Baum-Welch HMM, evaluate, and save."""
    sequences = build_link_sequences_from_vehicle_csv(
        vehicle_csv=vehicle_csv,
        roadside_units=roadside_units,
        min_seq_len=min_seq_len,
    )
    if len(sequences) < 5:
        raise ValueError(
            f"Not enough link sequences ({len(sequences)}) in {vehicle_csv}. "
            "Run the simulation longer to collect more multi-step link traces."
        )

    split_idx = max(1, int(0.8 * len(sequences)))
    train_seqs = sequences[:split_idx]
    test_seqs = sequences[split_idx:] if split_idx < len(sequences) else sequences[-5:]

    model = LinkQualityHMM()
    train_stats = model.fit(train_seqs, n_iter=n_iter)
    eval_stats = model.evaluate(test_seqs)

    model.training_info = {
        "source": str(vehicle_csv.name),
        "total_sequences": len(sequences),
        "train_stats": train_stats,
        "eval_stats": eval_stats,
    }
    model.save(model_path)

    return {
        "model_path": str(model_path),
        "total_sequences": len(sequences),
        "train_stats": train_stats,
        "eval_stats": eval_stats,
        "transition_matrix": np.round(model.A, 4).tolist(),
        "state_pdr_means": np.round(model.state_pdr_means, 4).tolist(),
        "state_etx_means": np.round(model.state_etx_means, 3).tolist(),
    }
