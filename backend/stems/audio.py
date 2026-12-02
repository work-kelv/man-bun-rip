"""Audio I/O through ffmpeg, so the app needs no extra audio libraries."""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

import numpy as np

from .. import paths


def no_window() -> dict[str, Any]:
    """Hide console windows for child processes on Windows (no-op elsewhere)."""
    if os.name == "nt":
        return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)}
    return {}


def ffmpeg_exe() -> str:
    bundled = paths.bundled_binary("ffmpeg")
    exe = str(bundled) if bundled else shutil.which("ffmpeg")
    if not exe:
        raise RuntimeError("ffmpeg was not found. Run setup_bins.sh (or install ffmpeg) and restart.")
    return exe


def decode(path: str | Path, sample_rate: int, channels: int) -> np.ndarray:
    """Decode any audio/video file to float32, shape (channels, samples)."""
    cmd = [
        ffmpeg_exe(), "-hide_banner", "-nostdin", "-loglevel", "error", "-i", str(path),
        "-vn", "-f", "f32le", "-acodec", "pcm_f32le", "-ac", str(channels), "-ar", str(sample_rate), "pipe:1",
    ]
    proc = subprocess.run(cmd, capture_output=True, **no_window())
    if proc.returncode != 0:
        msg = proc.stderr.decode(errors="replace").strip().splitlines()
        raise RuntimeError("Couldn't read this file as audio. " + (msg[-1] if msg else ""))
    data = np.frombuffer(proc.stdout, dtype=np.float32)
    if data.size == 0:
        raise RuntimeError("This file has no audio in it.")
    return data.reshape(-1, channels).T.copy()


def duration_of(path: str | Path) -> float:
    """Length in seconds of a file the app wrote (FLAC stems)."""
    probe = shutil.which("ffprobe")
    bundled = paths.bundled_binary("ffprobe")
    exe = str(bundled) if bundled else probe
    if exe:
        out = subprocess.run(
            [exe, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)],
            capture_output=True, text=True, **no_window(),
        )
        try:
            return float(out.stdout.strip())
        except ValueError:
            pass
    return decode(path, 8000, 1).shape[1] / 8000


class FlacWriter:
    """Streams float32 stereo audio into a FLAC file through an ffmpeg process."""

    def __init__(self, path: Path, sample_rate: int) -> None:
        self.path = path
        self.proc = subprocess.Popen(
            [
                ffmpeg_exe(), "-y", "-hide_banner", "-nostdin", "-loglevel", "error",
                "-f", "f32le", "-ar", str(sample_rate), "-ac", "2", "-i", "pipe:0",
                "-c:a", "flac", "-sample_fmt", "s16", str(path),
            ],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, **no_window(),
        )

    def write(self, stereo: np.ndarray) -> None:
        """stereo: (2, n) float array."""
        assert self.proc.stdin is not None
        self.proc.stdin.write(np.ascontiguousarray(stereo.T, dtype=np.float32).tobytes())

    def close(self) -> None:
        assert self.proc.stdin is not None
        self.proc.stdin.close()
        err = self.proc.stderr.read().decode(errors="replace") if self.proc.stderr else ""
        if self.proc.wait() != 0:
            raise RuntimeError(f"ffmpeg couldn't write {self.path.name}: {err.strip()[-200:]}")

    def abort(self) -> None:
        if self.proc.poll() is None:
            self.proc.kill()
