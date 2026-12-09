"""Stem Studio sessions: one folder per split song, a queue that runs one worker at a time."""
from __future__ import annotations

import hashlib
import json
import os
import queue
import shutil
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .. import paths
from . import STEMS, engines
from .audio import no_window

ID_LEN = 12


class StudioError(Exception):
    """A message safe to show in the UI."""


def studio_dir() -> Path:
    path = paths.support_dir() / "Stem Studio"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _dir_size(path: Path) -> int:
    return sum(f.stat().st_size for f in path.rglob("*") if f.is_file())


@dataclass
class Job:
    session_id: str
    status: str = "queued"  # queued | running | done | error | cancelled
    stage: str = "queued"   # queued | decode | model | split | analyse | done
    fraction: float | None = None
    eta: float | None = None
    downloading_model: bool = False
    error: str | None = None
    rev: int = 0
    proc: subprocess.Popen | None = None
    cancelled: bool = False
    lock: threading.Lock = field(default_factory=threading.Lock)

    def update(self, **changes: Any) -> None:
        with self.lock:
            for k, v in changes.items():
                setattr(self, k, v)
            self.rev += 1

    def snapshot(self) -> dict:
        with self.lock:
            return {
                "session_id": self.session_id, "status": self.status, "stage": self.stage,
                "fraction": self.fraction, "eta": self.eta, "downloading_model": self.downloading_model,
                "error": self.error, "rev": self.rev,
            }

    @property
    def finished(self) -> bool:
        return self.status in ("done", "error", "cancelled")


class SessionManager:
    def __init__(self) -> None:
        self.jobs: dict[str, Job] = {}
        self.queue: queue.Queue[str] = queue.Queue()
        self.lock = threading.Lock()
        self.meta_lock = threading.RLock()   # read-modify-write of session.json
        self._worker: threading.Thread | None = None
        self._recover()

    # ------------------------------------------------------------ storage
    def _dir(self, session_id: str) -> Path:
        if not session_id.isalnum() or len(session_id) != ID_LEN:
            raise StudioError("Unknown song.")
        return studio_dir() / session_id

    def _read(self, session_id: str) -> dict:
        try:
            return json.loads((self._dir(session_id) / "session.json").read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise StudioError("That song is no longer in Stem Studio.") from exc

    def _write(self, data: dict) -> None:
        target = self._dir(data["id"]) / "session.json"
        tmp = target.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
        os.replace(tmp, target)

    def _recover(self) -> None:
        """Songs that were mid-split when the app quit are marked so they can be retried."""
        for meta in studio_dir().glob("*/session.json"):
            try:
                data = json.loads(meta.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if data.get("status") in ("queued", "running"):
                if _alive(data.get("owner_pid")):
                    continue   # another copy of the app is still splitting it
                data["status"] = "error"
                data["error"] = "Man Bun Rip was closed before this song finished splitting."
                self._write(data)

    # ------------------------------------------------------------ creating
    def _find_existing(self, fingerprint: str) -> dict | None:
        for meta in studio_dir().glob("*/session.json"):
            try:
                data = json.loads(meta.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if data.get("fingerprint") == fingerprint and data.get("status") in ("done", "queued", "running"):
                return data
        return None

    def _new(self, title: str, fingerprint: str, source: dict) -> dict:
        engine = engines.detect()
        if not engine:
            raise StudioError(engines.unavailable_reason())
        session_id = uuid.uuid4().hex[:ID_LEN]
        self._dir(session_id).mkdir(parents=True)
        data = {
            "id": session_id, "title": title, "fingerprint": fingerprint, "source": source,
            "created": _now(), "status": "queued", "error": None, "engine": engine, "model": engines.MODEL,
            "duration": None, "stems": list(STEMS), "analysis": None,
            "confirmed": {"key": None, "tempo": None},
        }
        self._write(data)
        self._enqueue(session_id)
        return data

    def create_from_path(self, path: str, title: str | None = None) -> dict:
        src = Path(path)
        if not src.is_file():
            raise StudioError("That file can't be found. Was it moved or deleted?")
        st = src.stat()
        fingerprint = f"path:{src.resolve()}:{st.st_size}:{st.st_mtime_ns}"
        existing = self._find_existing(fingerprint)
        if existing:
            return existing
        return self._new(title or src.stem, fingerprint, {"path": str(src.resolve())})

    def create_from_upload(self, temp_file: Path, filename: str) -> dict:
        digest = hashlib.sha1()
        with temp_file.open("rb") as fh:
            for chunk in iter(lambda: fh.read(1 << 20), b""):
                digest.update(chunk)
        fingerprint = f"sha1:{digest.hexdigest()}"
        existing = self._find_existing(fingerprint)
        if existing:
            temp_file.unlink(missing_ok=True)
            return existing
        ext = Path(filename).suffix.lower()[:8] or ".audio"
        title = Path(filename).stem or "Untitled"
        data = None
        try:
            engine = engines.detect()
            if not engine:
                raise StudioError(engines.unavailable_reason())
            session_id = uuid.uuid4().hex[:ID_LEN]
            folder = self._dir(session_id)
            folder.mkdir(parents=True)
            dest = folder / f"source{ext}"
            shutil.move(str(temp_file), dest)
            data = {
                "id": session_id, "title": title, "fingerprint": fingerprint,
                "source": {"path": str(dest), "uploaded": True}, "created": _now(), "status": "queued",
                "error": None, "engine": engine, "model": engines.MODEL, "duration": None,
                "stems": list(STEMS), "analysis": None, "confirmed": {"key": None, "tempo": None},
            }
            self._write(data)
            self._enqueue(session_id)
            return data
        finally:
            temp_file.unlink(missing_ok=True)

    def retry(self, session_id: str) -> dict:
        data = self._read(session_id)
        if data["status"] not in ("error", "cancelled"):
            raise StudioError("This song doesn't need retrying.")
        if not Path(data["source"]["path"]).is_file():
            raise StudioError("The original file is gone, so this song can't be split again. Delete it and add the song again.")
        data.update(status="queued", error=None)
        self._write(data)
        self._enqueue(session_id)
        return data

    # ------------------------------------------------------------ queue + worker
    def _enqueue(self, session_id: str) -> None:
        with self.lock:
            self.jobs[session_id] = Job(session_id)
            self.queue.put(session_id)
            if self._worker is None or not self._worker.is_alive():
                self._worker = threading.Thread(target=self._loop, name="stem-queue", daemon=True)
                self._worker.start()

    def _loop(self) -> None:
        while True:
            try:
                session_id = self.queue.get(timeout=5)
            except queue.Empty:
                with self.lock:
                    if self.queue.empty():
                        self._worker = None
                        return
                continue
            job = self.jobs.get(session_id)
            if job is None or job.cancelled:
                continue
            try:
                self._run(job)
            except Exception as exc:  # never let the queue thread die
                job.update(status="error", error=f"Unexpected error: {exc}")
                self._mark(session_id, status="error", error=job.error)

    def _mark(self, session_id: str, **changes: Any) -> None:
        try:
            data = self._read(session_id)
        except StudioError:
            return
        data.update(changes)
        self._write(data)

    @staticmethod
    def _worker_cmd(job_file: Path) -> list[str]:
        if getattr(sys, "frozen", False):
            return [sys.executable, "--stems-worker", str(job_file)]
        return [sys.executable, str(paths.resource_root() / "main.py"), "--stems-worker", str(job_file)]

    def _run(self, job: Job) -> None:
        data = self._read(job.session_id)
        folder = self._dir(job.session_id)
        engine = data.get("engine") or engines.detect()
        ready = engines.model_ready(engine)
        job_file = folder / "job.json"
        job_file.write_text(json.dumps({
            "input": data["source"]["path"], "out_dir": str(folder / "stems"),
            "engine": engine, "model_ready": ready,
        }), encoding="utf-8")
        job.update(status="running", stage="decode", downloading_model=not ready)
        self._mark(job.session_id, status="running", error=None, owner_pid=os.getpid())

        env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONIOENCODING="utf-8")
        with (folder / "worker.log").open("w", encoding="utf-8") as log:
            proc = subprocess.Popen(
                self._worker_cmd(job_file), stdout=subprocess.PIPE, stderr=log, text=True,
                encoding="utf-8", errors="replace", cwd=str(paths.resource_root()), env=env, **no_window(),
            )
            job.proc = proc
            result: dict | None = None
            error: str | None = None
            assert proc.stdout is not None
            for line in proc.stdout:
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue  # a library printed something
                event = msg.get("event")
                if event == "progress":
                    stage = msg.get("stage", job.stage)
                    job.update(stage=stage, fraction=msg.get("fraction"), eta=msg.get("eta"),
                               downloading_model=bool(msg.get("downloading", job.downloading_model))
                               if stage == "model" else job.downloading_model)
                elif event == "done":
                    result = msg
                elif event == "error":
                    error = msg.get("message") or "Splitting failed."
            code = proc.wait()
            job.proc = None

        if job.cancelled:
            shutil.rmtree(folder, ignore_errors=True)
            job.update(status="cancelled", stage="cancelled")
            return
        if result is None:
            if not error:
                error = (f"The splitter stopped unexpectedly (code {code}). "
                         "If your Mac is low on memory, close other apps and try again.")
            shutil.rmtree(folder / "stems", ignore_errors=True)
            job.update(status="error", error=error)
            self._mark(job.session_id, status="error", error=error)
            return

        (folder / "peaks.json").write_text(json.dumps(result["peaks"]), encoding="utf-8")
        job_file.unlink(missing_ok=True)
        data = self._read(job.session_id)
        if data["source"].get("uploaded"):
            Path(data["source"]["path"]).unlink(missing_ok=True)
        data.update(status="done", error=None, duration=result["duration"],
                    analysis={"key": result["key"], "tempo": result["tempo"]}, finished=_now())
        self._write(data)
        job.update(status="done", stage="done", fraction=1.0, eta=None)

    # ------------------------------------------------------------ public queries
    def job(self, session_id: str) -> Job | None:
        return self.jobs.get(session_id)

    def cancel(self, session_id: str) -> bool:
        job = self.jobs.get(session_id)
        if not job or job.finished:
            return False
        job.cancelled = True
        if job.proc and job.proc.poll() is None:
            job.proc.terminate()
        elif job.status == "queued":
            shutil.rmtree(self._dir(session_id), ignore_errors=True)
            job.update(status="cancelled", stage="cancelled")
        return True

    def get(self, session_id: str) -> dict:
        data = self._read(session_id)
        if data["status"] == "done":
            try:
                data["peaks"] = json.loads((self._dir(session_id) / "peaks.json").read_text(encoding="utf-8"))
            except (OSError, ValueError):
                data["peaks"] = None
        job = self.jobs.get(session_id)
        if job and not job.finished:
            data["job"] = job.snapshot()
        return data

    def list(self) -> list[dict]:
        items = []
        for meta in studio_dir().glob("*/session.json"):
            try:
                data = json.loads(meta.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            job = self.jobs.get(data["id"])
            items.append({
                "id": data["id"], "title": data["title"], "status": data["status"], "error": data.get("error"),
                "created": data["created"], "duration": data.get("duration"),
                "analysis": data.get("analysis"), "confirmed": data.get("confirmed"),
                "size_bytes": _dir_size(meta.parent),
                "job": job.snapshot() if job and not job.finished else None,
            })
        items.sort(key=lambda d: d["created"], reverse=True)
        return items

    def set_mix(self, session_id: str, mix: dict) -> None:
        """The editor's per-song state (faders, mutes, loop, key/speed, time signature, beat 1...)."""
        if not isinstance(mix, dict) or len(json.dumps(mix)) > 200000:
            raise StudioError("Couldn't save the mix.")
        with self.meta_lock:
            data = self._read(session_id)
            data["mix"] = mix
            self._write(data)

    def _align(self, session_id: str, bpm: float) -> float:
        """Beat phase for `bpm`, measured on the drums stem."""
        from . import analysis
        from .audio import decode
        drums = decode(self.stem_path(session_id, "drums"), analysis.TEMPO_SR, 1)[0]
        return analysis.align_beats(drums, bpm, analysis.TEMPO_SR)["offset"]

    def onsets(self, session_id: str, stem: str) -> dict:
        """Attacks in the drums or bass stem (cached next to the stems)."""
        from . import analysis
        if stem not in ("drums", "bass"):
            raise StudioError("Groove timing works on the drums or the bass.")
        self._read(session_id)  # exists?
        cache = self._dir(session_id) / f"onsets-{stem}.json"
        try:
            data = json.loads(cache.read_text(encoding="utf-8"))
            if data.get("v") == analysis.ONSET_VERSION:
                return data
        except (OSError, ValueError):
            pass
        from .audio import decode
        try:
            mono = decode(self.stem_path(session_id, stem), analysis.TEMPO_SR, 1)[0]
        except Exception as exc:  # noqa: BLE001 - surface as a friendly error
            raise StudioError("Couldn't read that track.") from exc
        data = analysis.detect_onsets(mono, analysis.TEMPO_SR)
        tmp = cache.with_suffix(".tmp")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        os.replace(tmp, cache)
        return data

    def tempo_map(self, session_id: str, bpm: float) -> dict:
        """Beat times that follow the band's tempo, read from the drums (see analysis.tempo_map)."""
        from . import analysis
        if not 30 <= bpm <= 300:
            raise StudioError("Set the tempo first.")
        data = self._read(session_id)
        onsets = self.onsets(session_id, "drums")
        beats = analysis.tempo_map(onsets["times"], onsets["strength"], float(data.get("duration") or 0), bpm,
                                   onsets.get("loud"), onsets.get("loud_hop", analysis.LOUD_HOP))
        if not beats:
            raise StudioError("Couldn't follow the drums in this song.")
        return {"bpm": bpm, "beats": beats, "v": analysis.MAP_VERSION}

    def sync_beats(self, session_id: str) -> dict:
        """Confirm the current tempo (confirmed, else estimated) and line the beat grid up with the drums."""
        data = self._read(session_id)
        confirmed = data.get("confirmed") or {}
        bpm = confirmed.get("tempo") or ((data.get("analysis") or {}).get("tempo") or {}).get("bpm")
        if not bpm:
            raise StudioError("Set the tempo first.")
        if not confirmed.get("tempo"):
            # Only an estimate so far: also fine-tune it so the click doesn't drift over the song.
            from . import analysis
            from .audio import decode
            drums = decode(self.stem_path(session_id, "drums"), analysis.TEMPO_SR, 1)[0]
            bpm = analysis.refine_tempo(drums, bpm, analysis.TEMPO_SR)
        return self.set_confirmed(session_id, "keep", bpm, force_align=True)

    def set_confirmed(self, session_id: str, key: dict | None | str, tempo: float | None | str,
                      nudge_ms: float | str = "keep", force_align: bool = False,
                      offset: float | None = None) -> dict:
        """key/tempo/nudge_ms: a value to confirm, None to clear, or "keep" to leave unchanged.
        Setting a tempo also re-aligns the beat grid to the drums (and resets the nudge)."""
        with self.meta_lock:
            return self._set_confirmed(session_id, key, tempo, nudge_ms, force_align, offset)

    def _set_confirmed(self, session_id: str, key: Any, tempo: Any, nudge_ms: Any, force_align: bool,
                       offset: float | None) -> dict:
        data = self._read(session_id)
        confirmed = {"key": None, "tempo": None, "offset": None, "nudge_ms": 0, **(data.get("confirmed") or {})}
        if key != "keep":
            if key is not None:
                from .analysis import NOTES
                if key.get("tonic") not in NOTES or key.get("mode") not in ("major", "minor"):
                    raise StudioError("Unknown key.")
                key = {"tonic": key["tonic"], "mode": key["mode"]}
            confirmed["key"] = key
        if tempo != "keep":
            if tempo is not None:
                tempo = float(tempo)
                if not 30 <= tempo <= 300:
                    raise StudioError("Tempo must be between 30 and 300 BPM.")
                tempo = round(tempo, 2)
            if tempo is None:
                confirmed.update(offset=None, nudge_ms=0)
            elif offset is not None:  # set by ear in the app: trust it
                confirmed.update(offset=round(float(offset) % (60.0 / tempo), 4), nudge_ms=0)
            elif force_align or tempo != confirmed.get("tempo") or confirmed.get("offset") is None:
                confirmed.update(offset=self._align(session_id, tempo), nudge_ms=0)
            confirmed["tempo"] = tempo
        if nudge_ms != "keep":
            nudge_ms = float(nudge_ms or 0)
            if not -500 <= nudge_ms <= 500:
                raise StudioError("Nudge must be within half a second.")
            confirmed["nudge_ms"] = round(nudge_ms, 1)
        data["confirmed"] = confirmed
        self._write(data)
        return confirmed

    def delete(self, session_id: str) -> None:
        job = self.jobs.get(session_id)
        if job and not job.finished:
            self.cancel(session_id)
            for _ in range(50):
                if job.finished:
                    break
                time.sleep(0.1)
        shutil.rmtree(self._dir(session_id), ignore_errors=True)

    def stem_path(self, session_id: str, stem: str) -> Path:
        if stem not in STEMS:
            raise StudioError("Unknown track.")
        path = self._dir(session_id) / "stems" / f"{stem}.flac"
        if not path.is_file():
            raise StudioError("This track isn't ready yet.")
        return path


def _alive(pid: Any) -> bool:
    if not isinstance(pid, int) or pid <= 0 or pid == os.getpid():
        return False
    if os.name == "nt":
        return False   # os.kill(pid, 0) would terminate it on Windows; dev only, so don't guess
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except OSError:
        return True    # exists, owned by someone else
    return True


manager = SessionManager()
