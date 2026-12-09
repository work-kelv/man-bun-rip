"""Export a practice mix (or separate stem files) with key, speed and loop applied, through ffmpeg."""
from __future__ import annotations

import functools
import shutil
import subprocess
import tempfile
import time
import uuid
import wave
from pathlib import Path
from typing import Any

import numpy as np

from .. import downloader as dl
from .. import paths
from . import SAMPLE_RATE, STEMS
from .analysis import NOTES
from .audio import ffmpeg_exe, no_window
from .sessions import StudioError, manager

FORMATS = {"mp3": ["-c:a", "libmp3lame", "-b:a", "320k"], "wav": ["-c:a", "pcm_s16le"]}


@functools.lru_cache(maxsize=1)
def has_rubberband() -> bool:
    try:
        out = subprocess.run([ffmpeg_exe(), "-hide_banner", "-filters"], capture_output=True, text=True,
                             timeout=20, **no_window())
        return " rubberband " in out.stdout
    except (OSError, subprocess.SubprocessError, RuntimeError):
        return False


def _atempo_chain(factor: float) -> list[str]:
    parts = []
    while factor < 0.5:
        parts.append("atempo=0.5")
        factor /= 0.5
    while factor > 2.0:
        parts.append("atempo=2.0")
        factor /= 2.0
    if abs(factor - 1.0) > 1e-6:
        parts.append(f"atempo={factor:.6f}")
    return parts


def pitch_tempo_filters(semitones: int, speed: float, rubberband: bool) -> list[str]:
    """Filters that shift pitch by `semitones` and play at `speed`, keeping the other unchanged."""
    if semitones == 0 and abs(speed - 1.0) < 1e-6:
        return []
    if rubberband:
        return [f"rubberband=pitch={2 ** (semitones / 12):.6f}:tempo={speed:.6f}:pitchq=quality"]
    parts = []
    tempo = speed
    if semitones:
        ratio = 2 ** (semitones / 12)
        parts += [f"asetrate={SAMPLE_RATE * ratio:.3f}", f"aresample={SAMPLE_RATE}"]
        tempo = speed / ratio  # asetrate also speeds up by `ratio`; undo that
    return parts + _atempo_chain(tempo)


CLICK_SOUNDS = ("wood", "beep", "cowbell")


def _click_sample(sound: str, kind: str, sr: int) -> np.ndarray:
    """One click, synthesised exactly like the app's metronome (studio.js synthClick)."""
    level = {"accent": 1.0, "beat": 0.62, "sub": 0.36}[kind]
    up = kind == "accent"
    length = 0.28 if sound == "cowbell" else 0.09 if sound == "beep" else 0.06
    t = np.arange(int(round(length * sr))) / sr
    attack = np.minimum(1.0, t / 0.0015)
    tau = 2 * np.pi
    if sound == "beep":
        f = 1760 if up else 1320 if kind == "beat" else 1100
        v = np.sin(tau * f * t) * np.exp(-t / 0.025)
    elif sound == "cowbell":
        k = 1.19 if up else 1.0

        def sq(f: float) -> np.ndarray:
            return np.sin(tau * f * t) + np.sin(tau * 3 * f * t) / 3 + np.sin(tau * 5 * f * t) / 5

        v = (sq(545 * k) + sq(815 * k)) * 0.5 * (0.65 * np.exp(-t / 0.018) + 0.35 * np.exp(-t / 0.11))
    else:
        f = 1850 if up else 1350 if kind == "beat" else 1150
        v = (np.sin(tau * f * t) + 0.45 * np.sin(tau * f * 2.71 * t) * np.exp(-t / 0.004)) * np.exp(-t / 0.011)
    v = v * attack
    peak = float(np.abs(v).max()) or 1.0
    return (v * (0.9 * level / peak)).astype(np.float32)


def _click_times(click: dict, start: float, end: float):
    """(song time, click number counted from a beat 1) for every click in [start, end). A tempo map
    (`map`: beat times, the first one `map_first` beats after a beat 1) is followed beat by beat, with
    the subdivisions spread evenly inside each beat; otherwise the clicks are evenly spaced."""
    sub = click["sub"]
    beats = click.get("map")
    if beats:
        first = click.get("map_first", 0)
        for i in range(len(beats) - 1):
            a, b = beats[i], beats[i + 1]
            if b < start:
                continue
            if a >= end:
                break
            for j in range(sub):
                t = a + (b - a) * j / sub
                if start - 1e-9 <= t < end:
                    yield t, (first + i) * sub + j
        return
    step = 60.0 / click["bpm"] / sub
    k = int(np.ceil((start - click["offset"]) / step - 1e-9))
    while True:
        t = click["offset"] + k * step
        if t >= end:
            return
        yield t, k
        k += 1


def click_track(click: dict, start: float, end: float, speed: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    """The metronome for song time [start, end), placed in *output* time (after the speed change),
    at the app's click volume. Mono float32."""
    sub = click["sub"]
    out = np.zeros(int(np.ceil((end - start) / speed * sr)) + sr, np.float32)
    samples = {kind: _click_sample(click["sound"], kind, sr) for kind in ("accent", "beat", "sub")}
    gain = (click["volume"] / 100.0) ** 2 * 1.4
    for t, k in _click_times(click, start, end):
        if t < 0:
            continue
        sub_idx = k % sub
        beat_idx = ((k - sub_idx) // sub) % click["beats"]
        kind = "sub" if sub_idx else ("accent" if beat_idx in click["accent"] else "beat")
        i = int(round((t - start) / speed * sr))
        s = samples[kind]
        n = min(s.size, out.size - i)
        if n > 0:
            out[i:i + n] += s[:n] * gain
    return out[: int(np.ceil((end - start) / speed * sr))]


def write_wav(path: Path, mono: np.ndarray, sr: int = SAMPLE_RATE) -> None:
    pcm = (np.clip(mono, -1.0, 1.0) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())


def _validate_click(raw: Any) -> dict | None:
    if not raw:
        return None
    bpm = float(raw["bpm"])
    if not 30 <= bpm <= 300:
        raise StudioError("Set the tempo before exporting with the click.")
    sub = int(raw.get("sub", 1))
    sound = raw.get("sound", "wood")
    if sub not in (1, 2, 3, 4) or sound not in CLICK_SOUNDS:
        raise StudioError("Unknown click settings.")
    beats = int(raw.get("beats", 4))
    if not 1 <= beats <= 12:
        raise StudioError("Unknown time signature.")
    accent = sorted({int(a) for a in raw.get("accent", [0]) if 0 <= int(a) < beats})
    volume = max(0.0, min(100.0, float(raw.get("volume", 70))))
    tmap = raw.get("map")
    if tmap is not None:
        if not isinstance(tmap, list) or not 8 <= len(tmap) <= 20000:
            raise StudioError("Unknown click settings.")
        tmap = [float(t) for t in tmap]
        if any(b <= a for a, b in zip(tmap, tmap[1:])):
            raise StudioError("Unknown click settings.")
    return {"bpm": bpm, "offset": float(raw.get("offset", 0.0)), "sub": sub, "sound": sound,
            "accent": accent, "volume": volume, "beats": beats,
            "map": tmap, "map_first": int(raw.get("map_first", 0))}


def shifted_key(key: dict | None, semitones: int) -> str | None:
    if not key or not key.get("tonic"):
        return None
    tonic = NOTES[(NOTES.index(key["tonic"]) + semitones) % 12]
    return f"{tonic} {key['mode']}"


def _clock(seconds: float) -> str:
    seconds = int(round(seconds))
    return f"{seconds // 60}m{seconds % 60:02d}s"


def mix_label(gains: dict[str, float]) -> str:
    audible = [s for s in STEMS if gains.get(s, 0) > 0]
    silent = [s for s in STEMS if s not in audible]
    if not silent:
        return "full mix"
    if len(silent) == 1:
        return f"no {silent[0]}"
    if len(audible) == 1:
        return f"{audible[0]} only"
    return " + ".join(audible)


def plan_name(session: dict, req: dict) -> tuple[str, bool]:
    """(file or folder name, is_folder) for an export request."""
    parts = []
    st = int(req.get("semitones") or 0)
    if st:
        parts.append(f"{st:+d} st")
    speed = float(req.get("speed") or 1.0)
    if abs(speed - 1.0) > 1e-6:
        parts.append(f"{round(speed * 100)}%")
    rng = req.get("range")
    if rng:
        parts.append(f"{_clock(rng['start'])}-{_clock(rng['end'])}")
    if req.get("click"):
        parts.append("click")
    suffix = f" ({', '.join(parts)})" if parts else ""
    title = session["title"]
    ext = req.get("format", "mp3")
    if req.get("mode") == "stems":
        return dl.safe_filename(f"{title} - stems{suffix}"), True
    return dl.safe_filename(f"{title} - {mix_label(req.get('gains') or {})}{suffix}") + f".{ext}", False


def validate(req: dict, session: dict) -> dict:
    if session.get("status") != "done":
        raise StudioError("This song hasn't finished splitting yet.")
    mode = req.get("mode", "mix")
    if mode not in ("mix", "stems"):
        raise StudioError("Unknown export type.")
    if req.get("format", "mp3") not in FORMATS:
        raise StudioError("Unknown format.")
    st = int(req.get("semitones") or 0)
    if not -12 <= st <= 12:
        raise StudioError("Key change must be within one octave.")
    speed = float(req.get("speed") or 1.0)
    if not 0.25 <= speed <= 2.0:
        raise StudioError("Unsupported speed.")
    gains = {s: max(0.0, min(2.0, float(v))) for s, v in (req.get("gains") or {}).items() if s in STEMS}
    if mode == "mix" and not any(v > 0 for v in gains.values()):
        raise StudioError("Every track is muted, so there's nothing to export.")
    selected = [s for s in (req.get("stems") or []) if s in STEMS]
    if mode == "stems" and not selected:
        raise StudioError("Pick at least one track to export.")
    rng = req.get("range")
    duration = float(session.get("duration") or 0)
    if rng:
        start, end = float(rng["start"]), float(rng["end"])
        if not 0 <= start < end or end - start < 0.5:
            raise StudioError("The loop is too short to export.")
        rng = {"start": start, "end": min(end, duration or end)}
    return {"mode": mode, "format": req.get("format", "mp3"), "semitones": st, "speed": speed,
            "gains": gains, "stems": selected, "range": rng, "click": _validate_click(req.get("click"))}


def _run_ffmpeg(cmd: list[str], expected: float, task: dl.Task, base: float, share: float) -> None:
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, **no_window())
    task.proc = proc
    started = time.time()
    assert proc.stdout is not None
    for line in proc.stdout:
        if task.cancel_event.is_set():
            proc.terminate()
            break
        key, _, value = line.strip().partition("=")
        if key in ("out_time_us", "out_time_ms") and value.isdigit() and expected > 0:
            frac = min(1.0, int(value) / 1e6 / expected)
            elapsed = time.time() - started
            eta = elapsed / frac - elapsed if frac > 0.03 else None
            task.update(percent=(base + share * frac) * 100, eta_text=dl._human_eta(eta) if eta else "")
    err = proc.stderr.read() if proc.stderr else ""
    code = proc.wait()
    task.proc = None
    if task.cancel_event.is_set():
        raise dl.DownloadCancelled()
    if code != 0:
        raise StudioError(f"ffmpeg failed while exporting: {err.strip()[-300:] or code}")


def _input_args(path: Path, rng: dict | None) -> list[str]:
    if rng:
        return ["-ss", f"{rng['start']:.3f}", "-t", f"{rng['end'] - rng['start']:.3f}", "-i", str(path)]
    return ["-i", str(path)]


def _render(session_id: str, req: dict, task: dl.Task, out_dir: Path) -> Path:
    session = manager.get(session_id)
    rb = has_rubberband()
    span = (req["range"]["end"] - req["range"]["start"]) if req["range"] else float(session["duration"] or 0)
    expected = span / req["speed"]
    pt = pitch_tempo_filters(req["semitones"], req["speed"], rb)
    codec = FORMATS[req["format"]]
    base_cmd = [ffmpeg_exe(), "-y", "-hide_banner", "-nostdin", "-loglevel", "error"]
    tail = codec + ["-progress", "pipe:1", "-nostats"]
    name, is_folder = plan_name(session, req)
    start = req["range"]["start"] if req["range"] else 0.0
    end = req["range"]["end"] if req["range"] else float(session["duration"] or 0)
    click_wav = None
    if req["click"]:
        task.update(status="processing", stage="Adding the click…")
        click_wav = out_dir / "click-track.wav"
        write_wav(click_wav, click_track(req["click"], start, end, req["speed"]))

    if req["mode"] == "mix":
        stems = [s for s in STEMS if req["gains"].get(s, 0) > 0]
        cmd = list(base_cmd)
        for s in stems:
            cmd += _input_args(manager.stem_path(session_id, s), req["range"])
        chains = [f"[{i}:a]volume={req['gains'][s]:.4f}[a{i}]" for i, s in enumerate(stems)]
        if len(stems) > 1:
            chains.append("".join(f"[a{i}]" for i in range(len(stems)))
                          + f"amix=inputs={len(stems)}:normalize=0:dropout_transition=0[m0]")
        else:
            chains.append("[a0]anull[m0]")
        if click_wav:
            cmd += ["-i", str(click_wav)]
            chains.append("[m0]" + ",".join(pt or ["anull"]) + "[m1]")
            chains.append(f"[{len(stems)}:a]aformat=channel_layouts=stereo,aresample={SAMPLE_RATE}[clk]")
            chains.append("[m1][clk]amix=inputs=2:normalize=0:duration=first:dropout_transition=0,"
                          "alimiter=limit=0.97:level=0[out]")
        else:
            chains.append("[m0]" + ",".join(pt + ["alimiter=limit=0.97:level=0"]) + "[out]")
        dest = out_dir / name
        cmd += ["-filter_complex", ";".join(chains), "-map", "[out]"] + tail + [str(dest)]
        task.update(status="processing", stage="Mixing your practice track…", percent=0.0)
        _run_ffmpeg(cmd, expected, task, 0.0, 1.0)
        return dest

    folder = out_dir / name
    folder.mkdir(parents=True, exist_ok=True)
    stems = req["stems"]
    for i, s in enumerate(stems):
        task.update(status="processing", stage=f"Exporting {s} ({i + 1} of {len(stems)})…")
        cmd = list(base_cmd) + _input_args(manager.stem_path(session_id, s), req["range"])
        if pt:
            cmd += ["-af", ",".join(pt)]
        cmd += tail + [str(folder / f"{s}.{req['format']}")]
        _run_ffmpeg(cmd, expected, task, i / len(stems), 1 / len(stems))
    if click_wav:
        cmd = list(base_cmd) + ["-i", str(click_wav), "-ac", "2"] + tail + [str(folder / f"click.{req['format']}")]
        _run_ffmpeg(cmd, expected, task, 1.0, 0.0)
    return folder


def start(session_id: str, raw: dict) -> dl.Task:
    session = manager.get(session_id)
    req = validate(raw, session)
    dest_dir = paths.downloads_dir()
    task = dl.Task(id=uuid.uuid4().hex, video_id=session_id, fmt=req["format"], speed=req["speed"],
                   title=session["title"], dest_dir=str(dest_dir))
    dl.manager.tasks[task.id] = task

    def run() -> None:
        work = Path(tempfile.mkdtemp(prefix="manbunrip-export-"))
        try:
            produced = _render(session_id, req, task, work)
            final = dl.unique_path(dest_dir / produced.name)
            shutil.move(str(produced), final)
            dl.manager.saved_paths.add(str(final.resolve()))
            task.update(status="done", stage=f"Saved to {paths.display_path(dest_dir)}", percent=100.0,
                        eta_text="", filepath=str(final), filename=final.name)
        except dl.DownloadCancelled:
            task.update(status="cancelled", stage="Cancelled", percent=None)
        except (StudioError, OSError, RuntimeError) as exc:
            task.update(status="error", stage="Failed", error=str(exc))
        finally:
            shutil.rmtree(work, ignore_errors=True)

    dl.manager.pool.submit(run)
    return task


def preview(session_id: str, raw: dict) -> dict[str, Any]:
    session = manager.get(session_id)
    req = validate(raw, session)
    name, is_folder = plan_name(session, req)
    key = (session.get("confirmed") or {}).get("key") or (session.get("analysis") or {}).get("key")
    return {"name": name, "is_folder": is_folder, "folder": paths.display_path(paths.downloads_dir()),
            "shifted_key": shifted_key(key, req["semitones"]), "high_quality": has_rubberband()}
