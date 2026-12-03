"""Man Bun Rip: desktop entry point.

Starts the FastAPI backend on a free localhost port in a background thread,
then opens it inside a native window via pywebview.

    python main.py            # desktop window
    python main.py --server   # backend only (open the printed URL in a browser)
    python main.py --stems-worker job.json   # internal: one Stem Studio split (see backend/stems/worker.py)
"""
from __future__ import annotations

import multiprocessing
import os
import socket
import sys
import threading
import time

# A windowed Windows app has no console: print() and logging would fail on a missing stdout/stderr.
# (When a parent passes pipes, e.g. to a split worker, they're real and kept.)
for _name in ("stdout", "stderr"):
    if getattr(sys, _name) is None:
        setattr(sys, _name, open(os.devnull, "w", encoding="utf-8"))

if __name__ == "__main__":
    # In the built app, helper processes that libraries start (multiprocessing's resource tracker,
    # worker pools) re-run this executable; this hands them off instead of starting a second app.
    multiprocessing.freeze_support()

if __name__ == "__main__" and len(sys.argv) > 2 and sys.argv[1] == "--stems-worker":
    # A separation worker: skip the server and the UI entirely.
    from backend import paths as _paths

    _paths.bootstrap()
    from backend.stems.worker import run as _run_worker

    sys.exit(_run_worker(sys.argv[2]))

import uvicorn  # noqa: E402

from backend.paths import APP_NAME  # noqa: E402
from backend.server import app, set_window  # noqa: E402


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start_server(port: int) -> uvicorn.Server:
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", access_log=False)
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, name="uvicorn", daemon=True)
    thread.start()
    deadline = time.time() + 15
    while not server.started:
        if not thread.is_alive() or time.time() > deadline:
            raise RuntimeError("The local server failed to start.")
        time.sleep(0.05)
    return server


def main() -> None:
    port = free_port()
    server = start_server(port)
    url = f"http://127.0.0.1:{port}/"
    from backend.paths import ui_prefs
    from backend.paths import edition
    params = []
    if ui_prefs().get("theme") == "dark":
        params.append("theme=dark")   # applied before first paint, so there's no white flash
    if edition() == "basic":
        params.append("edition=basic")
    if params:
        url += "?" + "&".join(params)

    if "--server" in sys.argv:
        print(f"{APP_NAME} running at {url}  (Ctrl+C to quit)", flush=True)
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            pass
    else:
        import webview

        window = webview.create_window(APP_NAME, url, width=1100, height=780, min_size=(900, 620),
                                       background_color="#FFFFFF")
        set_window(window)
        webview.start()

    server.should_exit = True


if __name__ == "__main__":
    main()
