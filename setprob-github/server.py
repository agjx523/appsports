"""SetProb dashboard server (stdlib only).

  python3 server.py            # http://localhost:8000

Serves the static dashboard + data JSON, and exposes:
  POST /api/refresh   -> run a data refresh in the background
  GET  /api/status    -> refresh job status
"""
from __future__ import annotations

import json
import os
import threading
import traceback
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, "data")
STATIC = os.path.join(ROOT, "static")
PORT = int(os.environ.get("PORT", "8000"))

import sys
sys.path.insert(0, ROOT)
import refresh as refresh_mod

_job = {"running": False, "log": [], "done": False, "error": None}


def _run_refresh():
    _job.update(running=True, done=False, error=None, log=[])
    try:
        refresh_mod.run_all(force=True, cb=lambda m: _job["log"].append(str(m)))
    except Exception as e:
        _job["error"] = f"{e}"
        _job["log"].append(traceback.format_exc())
    finally:
        _job["running"] = False
        _job["done"] = True


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=STATIC, **kw)

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj, default=str).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path.startswith("/data/"):
            fname = os.path.basename(path)
            fpath = os.path.join(DATA, fname)
            if os.path.exists(fpath):
                with open(fpath, "rb") as f:
                    body = f.read()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            return self._json({"error": "not found"}, 404)
        if path == "/api/status":
            return self._json(_job)
        if path in ("/", "/index.html"):
            self.path = "/index.html"
        return SimpleHTTPRequestHandler.do_GET(self)

    def do_POST(self):
        if self.path.split("?")[0] == "/api/refresh":
            if _job["running"]:
                return self._json({"running": True})
            t = threading.Thread(target=_run_refresh, daemon=True)
            t.start()
            return self._json({"started": True})
        return self._json({"error": "unknown"}, 404)


def main():
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"SetProb dashboard on http://localhost:{PORT}")
    srv.serve_forever()


if __name__ == "__main__":
    main()
