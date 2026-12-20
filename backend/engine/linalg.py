"""Correlation-matrix validation, repair and factorisation."""
from typing import Dict, Tuple

import numpy as np


def _proj_psd(a: np.ndarray) -> np.ndarray:
    vals, vecs = np.linalg.eigh((a + a.T) / 2)
    vals = np.clip(vals, 0.0, None)
    return (vecs * vals) @ vecs.T


def nearest_correlation(a: np.ndarray, tol: float = 1e-10, max_iter: int = 1000) -> np.ndarray:
    """Higham (2002) alternating projections with Dykstra's correction.

    Returns the nearest (Frobenius) symmetric positive semi-definite matrix with unit diagonal.
    """
    y = a.copy()
    ds = np.zeros_like(a)
    for _ in range(max_iter):
        r = y - ds
        x = _proj_psd(r)
        ds = x - r
        y_new = x.copy()
        np.fill_diagonal(y_new, 1.0)
        if np.linalg.norm(y_new - y, "fro") / max(np.linalg.norm(y_new, "fro"), 1e-16) < tol:
            y = y_new
            break
        y = y_new
    return (y + y.T) / 2


def make_positive_definite(c: np.ndarray, floor: float = 1e-8) -> np.ndarray:
    """Lift eigenvalues to `floor` and re-normalise to unit diagonal (strictly PD correlation)."""
    vals, vecs = np.linalg.eigh((c + c.T) / 2)
    vals = np.clip(vals, floor, None)
    out = (vecs * vals) @ vecs.T
    d = np.sqrt(np.diag(out))
    out = out / np.outer(d, d)
    np.fill_diagonal(out, 1.0)
    return (out + out.T) / 2


def validate_and_repair(c: np.ndarray) -> Tuple[np.ndarray, Dict]:
    """Ensure `c` is a valid correlation matrix. Repairs it if needed and reports what changed."""
    n = c.shape[0]
    diag = {"size": n, "repaired": False, "min_eigenvalue_before": None,
            "max_abs_adjustment": 0.0, "frobenius_adjustment": 0.0, "issues": []}
    if n == 0:
        return c, diag
    c = np.array(c, dtype=float)
    if not np.all(np.isfinite(c)):
        diag["issues"].append("Non-finite entries were replaced with 0.")
        c = np.where(np.isfinite(c), c, 0.0)
    c = (c + c.T) / 2
    clipped = np.clip(c, -1.0, 1.0)
    if np.any(clipped != c):
        diag["issues"].append("Entries outside [-1, 1] were clipped.")
    c = clipped
    np.fill_diagonal(c, 1.0)
    min_eig = float(np.linalg.eigvalsh(c).min())
    diag["min_eigenvalue_before"] = min_eig
    fixed = c
    if min_eig < 1e-8:
        fixed = nearest_correlation(c)
        fixed = make_positive_definite(fixed)
        diag["repaired"] = True
        diag["issues"].append(
            "Correlation matrix was not positive definite (min eigenvalue %.2e); replaced by the nearest "
            "valid correlation matrix (Higham 2002)." % min_eig)
    delta = fixed - c
    diag["max_abs_adjustment"] = float(np.abs(delta).max())
    diag["frobenius_adjustment"] = float(np.linalg.norm(delta, "fro"))
    diag["min_eigenvalue_after"] = float(np.linalg.eigvalsh(fixed).min())
    return fixed, diag


def factorize(c: np.ndarray) -> np.ndarray:
    """Lower-triangular L with L @ L.T == c (Cholesky); eigen-decomposition fallback for PSD input."""
    if c.size == 0:
        return c
    try:
        return np.linalg.cholesky(c)
    except np.linalg.LinAlgError:
        vals, vecs = np.linalg.eigh(c)
        vals = np.clip(vals, 0.0, None)
        return vecs * np.sqrt(vals)
