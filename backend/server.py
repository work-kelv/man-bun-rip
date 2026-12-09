"""FastAPI app: JSON API + Server-Sent Events + static frontend."""
from __future__ import annotations

import asyncio
import json
import tempfile
import time
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import downloader as dl
from . import paths
from .stems import engines as stem_engines
from .stems import export as stem_export
from .stems.sessions import StudioError
from .stems.sessions import manager as studio

app = FastAPI(title=paths.APP_NAME, docs_url=None, redoc_url=None)

MAX_UPLOAD_BYTES = 1024 * 1024 * 1024


@app.middleware("http")
async def same_origin_only(request: Request, call_next):
    """Refuse state-changing requests from other websites (the server only listens on localhost,
    but a page in the user's browser could still post to it)."""
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        origin = request.headers.get("origin")
        if origin and origin != f"http://{request.headers.get('host', '')}":
            return JSONResponse({"detail": "Cross-origin request refused."}, status_code=403)
    return await call_next(request)


class DownloadRequest(BaseModel):
    video_id: str
    format: str = "mp3"
    speed: float = 1.0
    title: str = ""


class RevealRequest(BaseModel):
    path: str


class FolderRequest(BaseModel):
    path: str | None = None  # None resets to the Desktop


class StemsFromPath(BaseModel):
    path: str
    title: str | None = None


class AnalysisUpdate(BaseModel):
    key: Any = "keep"     # {"tonic": "E", "mode": "minor"}, None to clear, or "keep"
    tempo: Any = "keep"   # BPM, None to clear, or "keep"
    nudge_ms: Any = "keep"  # click/grid fine adjustment in ms (+ = later)
    offset: float | None = None  # with tempo: beat phase set by ear (skips automatic alignment)


# The pywebview window (set by main.py) so the API can open native dialogs.
_window = None


def set_window(window) -> None:
    global _window
    _window = window


def _folder_info() -> dict:
    folder = paths.downloads_dir()
    return {
        "download_dir": str(folder),
        "download_dir_display": paths.display_path(folder),
        "is_default": folder == paths.default_downloads_dir(),
        "can_pick_folder": _window is not None,
    }


def _fail(exc: Exception, status: int = 400) -> HTTPException:
    return HTTPException(status_code=status, detail=dl.clean_error(exc))


@app.get("/api/health")
def health() -> dict:
    return {
        "app": paths.APP_NAME,
        "edition": paths.edition(),
        "ytdlp_version": dl.ytdlp_version(),
        "ffmpeg": dl.ffmpeg_path(),
        "ffprobe": dl.ffprobe_path(),
        "deno": dl.deno_path(),
        **_folder_info(),
        "formats": {k: v["label"] for k, v in dl.FORMATS.items()},
        "speeds": list(dl.SPEEDS),
    }


@app.get("/api/search")
async def search(q: str = Query(..., min_length=1, max_length=500)) -> dict:
    try:
        results = await run_in_threadpool(dl.search, q)
    except dl.UserFacingError as exc:
        raise _fail(exc, 422) from exc
    except Exception as exc:
        raise _fail(exc, 502) from exc
    return {"query": q, "results": results}


@app.post("/api/download")
def start_download(req: DownloadRequest) -> dict:
    try:
        task = dl.manager.start(req.video_id, req.format, req.speed, req.title)
    except dl.UserFacingError as exc:
        raise _fail(exc, 422) from exc
    return {"task_id": task.id}


@app.get("/api/progress/{task_id}")
async def progress(task_id: str) -> StreamingResponse:
    task = dl.manager.get(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Unknown task.")

    async def events():
        last_rev = -1
        last_send = 0.0
        while True:
            snap = task.snapshot()
            if snap["rev"] != last_rev:
                last_rev = snap["rev"]
                last_send = time.monotonic()
                yield f"data: {json.dumps(snap)}\n\n"
                if task.finished:
                    return
            elif time.monotonic() - last_send > 15:
                last_send = time.monotonic()
                yield ": keep-alive\n\n"
            await asyncio.sleep(0.25)

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/cancel/{task_id}")
def cancel(task_id: str) -> dict:
    if dl.manager.get(task_id) is None:
        raise HTTPException(status_code=404, detail="Unknown task.")
    return {"cancelled": dl.manager.cancel(task_id)}


@app.post("/api/reveal")
def reveal(req: RevealRequest) -> dict:
    try:
        dl.reveal_in_file_manager(req.path)
    except dl.UserFacingError as exc:
        raise _fail(exc, 422) from exc
    return {"ok": True}


@app.get("/api/download-dir")
def get_download_dir() -> dict:
    return _folder_info()


@app.post("/api/download-dir")
def set_download_dir(req: FolderRequest) -> dict:
    try:
        paths.set_downloads_dir(req.path)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return _folder_info()


@app.post("/api/download-dir/choose")
async def choose_download_dir() -> dict:
    """Open the native folder picker (desktop window only)."""
    if _window is None:
        raise HTTPException(status_code=409, detail="No native window; send a path instead.")
    import webview

    dialog = webview.FileDialog.FOLDER if hasattr(webview, "FileDialog") else webview.FOLDER_DIALOG
    result = await run_in_threadpool(
        _window.create_file_dialog, dialog, directory=str(paths.downloads_dir())
    )
    if not result:
        return {**_folder_info(), "cancelled": True}
    chosen = result[0] if isinstance(result, (list, tuple)) else result
    try:
        paths.set_downloads_dir(chosen)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {**_folder_info(), "cancelled": False}


@app.post("/api/update")
async def update() -> dict:
    try:
        return await run_in_threadpool(dl.update_ytdlp)
    except dl.UserFacingError as exc:
        raise _fail(exc, 422) from exc
    except Exception as exc:
        raise _fail(exc, 500) from exc


# ---------------------------------------------------------------- UI preferences
# The window's own storage can't be relied on (private mode, and a new localhost port every launch),
# so anything the app should remember lives in settings.json.

@app.get("/api/prefs")
def prefs_get() -> dict:
    return paths.ui_prefs()


@app.post("/api/prefs")
def prefs_set(body: dict) -> dict:
    if len(json.dumps(body)) > 5000:
        raise HTTPException(status_code=413, detail="Too much to save.")
    if "theme" in body and body["theme"] not in ("light", "dark"):
        raise HTTPException(status_code=422, detail="Unknown theme.")
    if "metronome" in body and not isinstance(body["metronome"], dict):
        raise HTTPException(status_code=422, detail="Bad metronome settings.")
    return paths.set_ui_prefs(body)


# ---------------------------------------------------------------- Stem Studio

def _studio_fail(exc: Exception) -> HTTPException:
    return HTTPException(status_code=422, detail=str(exc))


@app.get("/api/studio/status")
def studio_status() -> dict:
    if paths.edition() == "basic":
        return {"available": False, "engine": None, "edition": "basic",
                "reason": "Stem Studio is in Man Bun Rip Advanced.", "model_ready": False,
                "model_size_mb": 0, "can_pick_file": False, "high_quality_export": False}
    engine = stem_engines.detect()
    return {
        "available": engine is not None,
        "engine": engine,
        "reason": None if engine else stem_engines.unavailable_reason(),
        "model_ready": stem_engines.model_ready(engine),
        "model_size_mb": stem_engines.MODEL_SIZE_MB.get(engine or "mlx", 160),
        "can_pick_file": _window is not None,
        "high_quality_export": stem_export.has_rubberband(),
    }


@app.get("/api/stems")
def stems_list() -> dict:
    return {"songs": studio.list()}


@app.post("/api/stems")
def stems_from_path(req: StemsFromPath) -> dict:
    try:
        return studio.create_from_path(req.path, req.title)
    except StudioError as exc:
        raise _studio_fail(exc) from exc


@app.post("/api/stems/open")
async def stems_open_dialog() -> dict:
    """Native 'open audio file' dialog (desktop window only)."""
    if _window is None:
        raise HTTPException(status_code=409, detail="No native window; drop a file instead.")
    import webview

    dialog = webview.FileDialog.OPEN if hasattr(webview, "FileDialog") else webview.OPEN_DIALOG
    types = ("Audio and video (*.mp3;*.wav;*.m4a;*.aac;*.flac;*.aif;*.aiff;*.ogg;*.opus;*.mp4;*.mov)",
             "All files (*.*)")
    result = await run_in_threadpool(_window.create_file_dialog, dialog, directory=str(paths.downloads_dir()),
                                     allow_multiple=False, file_types=types)
    if not result:
        return {"cancelled": True}
    chosen = result[0] if isinstance(result, (list, tuple)) else result
    try:
        return {"cancelled": False, **studio.create_from_path(chosen)}
    except StudioError as exc:
        raise _studio_fail(exc) from exc


@app.post("/api/stems/upload")
async def stems_upload(request: Request, filename: str = Query(..., min_length=1, max_length=255)) -> dict:
    """Raw-body upload of a dropped file (browsers don't expose dropped files' paths)."""
    fd, tmp_name = tempfile.mkstemp(prefix="manbunrip-upload-")
    tmp = Path(tmp_name)
    size = 0
    try:
        with open(fd, "wb") as fh:
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="That file is too big (over 1 GB).")
                fh.write(chunk)
        if size == 0:
            raise HTTPException(status_code=422, detail="That file is empty.")
        return await run_in_threadpool(studio.create_from_upload, tmp, Path(filename).name)
    except StudioError as exc:
        raise _studio_fail(exc) from exc
    finally:
        tmp.unlink(missing_ok=True)


@app.get("/api/stems/{session_id}")
def stems_get(session_id: str) -> dict:
    try:
        return studio.get(session_id)
    except StudioError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/stems/{session_id}/progress")
async def stems_progress(session_id: str) -> StreamingResponse:
    job = studio.job(session_id)
    if job is None:
        raise HTTPException(status_code=404, detail="This song isn't being split.")

    async def events():
        last_rev, last_send = -1, 0.0
        while True:
            snap = job.snapshot()
            if snap["rev"] != last_rev:
                last_rev, last_send = snap["rev"], time.monotonic()
                yield f"data: {json.dumps(snap)}\n\n"
                if job.finished:
                    return
            elif time.monotonic() - last_send > 15:
                last_send = time.monotonic()
                yield ": keep-alive\n\n"
            await asyncio.sleep(0.25)

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.post("/api/stems/{session_id}/cancel")
def stems_cancel(session_id: str) -> dict:
    return {"cancelled": studio.cancel(session_id)}


@app.post("/api/stems/{session_id}/retry")
def stems_retry(session_id: str) -> dict:
    try:
        return studio.retry(session_id)
    except StudioError as exc:
        raise _studio_fail(exc) from exc


@app.delete("/api/stems/{session_id}")
def stems_delete(session_id: str) -> dict:
    try:
        studio.delete(session_id)
    except StudioError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"deleted": True}


@app.get("/api/stems/{session_id}/audio/{stem}")
def stems_audio(session_id: str, stem: str) -> FileResponse:
    try:
        path = studio.stem_path(session_id, stem)
    except StudioError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return FileResponse(path, media_type="audio/flac", headers={"Cache-Control": "no-store"})


@app.patch("/api/stems/{session_id}/analysis")
def stems_confirm(session_id: str, req: AnalysisUpdate) -> dict:
    try:
        return {"confirmed": studio.set_confirmed(session_id, req.key, req.tempo, req.nudge_ms, offset=req.offset)}
    except (StudioError, TypeError, ValueError, AttributeError) as exc:
        raise _studio_fail(exc) from exc


@app.put("/api/stems/{session_id}/mix")
def stems_mix(session_id: str, body: dict) -> dict:
    try:
        studio.set_mix(session_id, body)
    except StudioError as exc:
        raise _studio_fail(exc) from exc
    return {"saved": True}


@app.get("/api/stems/{session_id}/onsets")
def stems_onsets(session_id: str, stem: str = Query("drums")) -> dict:
    try:
        return studio.onsets(session_id, stem)
    except StudioError as exc:
        raise _studio_fail(exc) from exc


@app.get("/api/stems/{session_id}/tempomap")
def stems_tempomap(session_id: str, bpm: float = Query(...)) -> dict:
    try:
        return studio.tempo_map(session_id, bpm)
    except StudioError as exc:
        raise _studio_fail(exc) from exc


@app.post("/api/stems/{session_id}/sync")
def stems_sync(session_id: str) -> dict:
    try:
        return {"confirmed": studio.sync_beats(session_id)}
    except StudioError as exc:
        raise _studio_fail(exc) from exc


@app.post("/api/stems/{session_id}/export")
def stems_export(session_id: str, body: dict) -> dict:
    try:
        if body.get("preview"):
            return stem_export.preview(session_id, body)
        task = stem_export.start(session_id, body)
    except (StudioError, TypeError, ValueError, KeyError) as exc:
        raise _studio_fail(exc) from exc
    return {"task_id": task.id}


@app.get("/")
def index() -> FileResponse:
    return FileResponse(paths.static_dir() / "index.html", headers={"Cache-Control": "no-store"})


app.mount("/static", StaticFiles(directory=str(paths.static_dir())), name="static")
