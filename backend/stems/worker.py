"""The separation worker: a separate process per song.

Run as ``main.py --stems-worker job.json`` (or the frozen app binary with the same flag). It reports
progress as JSON lines on stdout. Running in its own process means:

* when it exits, every byte the model used goes back to the OS (important on an 8 GB Mac);
* if it runs out of memory or crashes, the app keeps running and shows the error;
* Cancel simply ends the process.

The song is separated in blocks of BLOCK_SECONDS with a crossfaded overlap. That gives real progress
(demucs-mlx has no progress callback), keeps peak memory flat for long songs, and lets each stem stream
straight to its FLAC file.
"""
from __future__ import annotations

import json
import sys
import time
import traceback
from pathlib import Path

import numpy as np

from . import SAMPLE_RATE, STEMS
from . import analysis
from .audio import FlacWriter, decode

BLOCK_SECONDS = 30.0
OVERLAP_SECONDS = 2.0


def emit(event: str, **data) -> None:
    sys.stdout.write(json.dumps({"event": event, **data}) + "\n")
    sys.stdout.flush()


def blocks(total: int, block: int, overlap: int) -> list[tuple[int, int]]:
    """(start, end) sample ranges; each block after the first starts `overlap` before the previous end."""
    spans, start = [], 0
    while True:
        end = min(start + block, total)
        spans.append((start, end))
        if end >= total:
            return spans
        start = end - overlap


def separate_to_files(audio: np.ndarray, engine, out_dir: Path) -> None:
    total = audio.shape[1]
    block = int(BLOCK_SECONDS * SAMPLE_RATE)
    overlap = int(OVERLAP_SECONDS * SAMPLE_RATE)
    spans = blocks(total, block, overlap)
    fade_in = np.linspace(0.0, 1.0, overlap, dtype=np.float32)[None, :]
    fade_out = 1.0 - fade_in

    writers = {name: FlacWriter(out_dir / f"{name}.flac", SAMPLE_RATE) for name in STEMS}
    tails: dict[str, np.ndarray] = {}
    started = time.time()
    try:
        for i, (start, end) in enumerate(spans):
            stems = engine.separate(audio[:, start:end])
            last = i == len(spans) - 1
            for name in STEMS:
                out = stems[name][:, : end - start]
                if i > 0:
                    out = out.copy()
                    out[:, :overlap] = out[:, :overlap] * fade_in + tails[name] * fade_out
                if last:
                    writers[name].write(out)
                else:
                    writers[name].write(out[:, : out.shape[1] - overlap])
                    tails[name] = out[:, out.shape[1] - overlap:].copy()
            done = end / total
            elapsed = time.time() - started
            emit("progress", stage="split", fraction=round(done, 4),
                 eta=round(elapsed / done - elapsed, 1) if done > 0.02 else None)
        for w in writers.values():
            w.close()
    except BaseException:
        for w in writers.values():
            w.abort()
        raise


def analyse(out_dir: Path) -> dict:
    stems_lo = {name: decode(out_dir / f"{name}.flac", analysis.KEY_SR, 1)[0] for name in STEMS}
    pitched = stems_lo["bass"] + stems_lo["other"] + 0.5 * stems_lo["vocals"]
    key = analysis.estimate_key(pitched)
    drums = decode(out_dir / "drums.flac", analysis.TEMPO_SR, 1)[0]
    tempo = analysis.estimate_tempo(drums)
    peaks = analysis.scaled_peaks({name: analysis.peaks(sig) for name, sig in stems_lo.items()})
    duration = len(stems_lo["bass"]) / analysis.KEY_SR
    return {"key": key, "tempo": tempo, "peaks": peaks, "duration": round(duration, 3)}


def run(job_path: str) -> int:
    try:
        job = json.loads(Path(job_path).read_text(encoding="utf-8"))
        out_dir = Path(job["out_dir"])
        out_dir.mkdir(parents=True, exist_ok=True)

        emit("progress", stage="decode")
        audio = decode(job["input"], SAMPLE_RATE, 2)
        if audio.shape[1] < SAMPLE_RATE:
            raise RuntimeError("This song is shorter than a second.")

        emit("progress", stage="model", downloading=not job.get("model_ready", True))
        from . import engines
        engine = engines.load(job["engine"])

        emit("progress", stage="split", fraction=0.0)
        separate_to_files(audio, engine, out_dir)
        engine.close()
        del audio

        emit("progress", stage="analyse")
        result = analyse(out_dir)
        emit("done", **result)
        return 0
    except MemoryError:
        emit("error", message="Your Mac ran out of memory while splitting. Close other apps and try again.")
        return 1
    except Exception as exc:  # report anything else to the app
        detail = str(exc) or exc.__class__.__name__
        emit("error", message=detail, trace=traceback.format_exc()[-2000:])
        return 1
