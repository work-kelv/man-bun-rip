"""Separation engines behind one interface.

* ``mlx``   - demucs-mlx on Apple Silicon (no PyTorch; what the Mac app ships with).
* ``torch`` - Meta's demucs on PyTorch (CUDA/CPU), for developing on Windows/Linux.

Both run htdemucs and return {"bass", "drums", "vocals", "other"} as (2, samples) float32 at 44.1 kHz.
Engines are only imported inside the worker process, never in the app itself.
"""
from __future__ import annotations

import importlib.util
import os
import platform
import sys
from pathlib import Path

import numpy as np

from .. import paths

MODEL = "htdemucs"
# htdemucs was trained on ~7.8 s segments; 7 s keeps each step's memory small on an 8 GB Mac.
SEGMENT_SECONDS = 7.0
MODEL_SIZE_MB = {"mlx": 160, "torch": 80}


def models_dir() -> Path:
    path = paths.support_dir() / "models"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _apple_silicon() -> bool:
    return sys.platform == "darwin" and platform.machine() == "arm64"


def detect() -> str | None:
    """Which engine this computer can use, without importing it."""
    if _apple_silicon() and importlib.util.find_spec("demucs_mlx"):
        return "mlx"
    if importlib.util.find_spec("torch") and importlib.util.find_spec("demucs"):
        return "torch"
    return None


def unavailable_reason() -> str:
    if _apple_silicon():
        return "The stem splitter (demucs-mlx) isn't installed in this copy of Man Bun Rip."
    if getattr(sys, "frozen", False):
        return "Stem Studio is in Man Bun Rip Advanced."
    return "Install PyTorch and demucs to split stems on this computer: pip install -r requirements-torch.txt"


def model_ready(engine: str | None) -> bool:
    """True when the model weights are already downloaded."""
    if engine == "mlx":
        root = models_dir() / "demucs-mlx"
    elif engine == "torch":
        root = models_dir() / "torch"
    else:
        return False
    if not root.is_dir():
        return False
    return any(f.is_file() and f.stat().st_size > 10_000_000 for f in root.rglob("*"))


def _configure_cache_dirs() -> None:
    os.environ.setdefault("DEMUCS_MLX_CACHE_DIR", str(models_dir() / "demucs-mlx"))
    os.environ.setdefault("TORCH_HOME", str(models_dir() / "torch"))


class MlxEngine:
    name = "mlx"

    def __init__(self) -> None:
        _configure_cache_dirs()
        import mlx.core as mx
        from demucs_mlx import Separator

        self.mx = mx
        # Cap MLX's buffer cache so an 8 GB Mac doesn't swap. The worker process exits after each
        # song, which hands every byte back to the OS, so there is no need to clear it between chunks.
        mx.set_cache_limit(512 * 1024 * 1024)
        self.separator = Separator(
            model=MODEL, shifts=1, overlap=0.25, split=True, segment=SEGMENT_SECONDS, batch_size=1, progress=False,
        )

    def separate(self, chunk: np.ndarray) -> dict[str, np.ndarray]:
        _, stems = self.separator.separate_tensor(np.ascontiguousarray(chunk, dtype=np.float32))
        return {name: np.asarray(stems[name], dtype=np.float32) for name in ("bass", "drums", "vocals", "other")}

    def close(self) -> None:
        self.mx.clear_cache()


class TorchEngine:
    name = "torch"

    def __init__(self) -> None:
        _configure_cache_dirs()
        import torch
        from demucs.apply import apply_model
        from demucs.pretrained import get_model

        self.torch = torch
        self.apply_model = apply_model
        self.model = get_model(MODEL)
        self.model.eval()
        if torch.cuda.is_available():
            self.device = "cuda"
        elif _apple_silicon() and getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
            self.device = "mps"
        else:
            self.device = "cpu"

    def separate(self, chunk: np.ndarray) -> dict[str, np.ndarray]:
        torch = self.torch
        wav = torch.from_numpy(np.ascontiguousarray(chunk, dtype=np.float32))
        centre, scale = wav.mean(), wav.mean(0).std().clamp_min(1e-8)
        norm = ((wav - centre) / scale)[None]
        with torch.inference_mode():
            out = self.apply_model(self.model, norm, shifts=1, split=True, overlap=0.25,
                                   segment=SEGMENT_SECONDS, device=self.device)[0].cpu()
        out = out * scale + centre
        return {name: out[i].numpy() for i, name in enumerate(self.model.sources)}

    def close(self) -> None:
        if self.device == "cuda":
            self.torch.cuda.empty_cache()


def load(name: str):
    if name == "mlx":
        return MlxEngine()
    if name == "torch":
        return TorchEngine()
    raise RuntimeError(unavailable_reason())
