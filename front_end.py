"""Front-end: local server for the planning web interface.

Start with ``python front_end.py`` then open http://127.0.0.1:8000 (opened
automatically). The interface (``static/``) performs no computation: every
parameter change is sent to ``back_end.compute`` through the JSON API.

API:
  GET  /api/schema   parameter schema, presets, valid cluster sizes
  GET  /api/params   contents of params.json
  POST /api/compute  {params} → full results (not saved)
  PUT  /api/params   {params} → validation then write to params.json
  POST /api/export   {params} → annotated PNG of the plan (also written to exports/)
"""

from __future__ import annotations

import argparse
import io
import json
import mimetypes
import shutil
import subprocess
import sys
import threading
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import back_end


def open_browser(url: str) -> None:
    """Open the UI in the default browser without letting the browser's own log lines
    (e.g. Chromium "zygote" messages) clutter this terminal."""
    opener = shutil.which("xdg-open") if sys.platform.startswith("linux") else None
    if opener:
        subprocess.Popen([opener, url], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True)
    else:
        webbrowser.open(url)


ROOT = Path(__file__).resolve().parent
STATIC_DIR = ROOT / "static"
EXPORT_DIR = ROOT / "exports"


class Handler(BaseHTTPRequestHandler):
    server_version = "PlanifRadio/1.0"

    # -- helpers    -------------------------------------------------------
    def _send(self, status: int, body: bytes, content_type: str,
              headers: dict[str, str] | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, payload: Any, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8")

    def _body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        data = json.loads(self.rfile.read(length) or b"{}")
        if not isinstance(data, dict):
            raise ValueError("JSON object expected")
        return data.get("params", data)

    def log_message(self, fmt: str, *args: Any) -> None:  # silence successful requests
        if args and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)

    # -- routes ------------------------------------------------------------
    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path == "/api/schema":
            return self._json(back_end.schema())
        if path == "/api/params":
            try:
                return self._json({"params": back_end.load_params()})
            except (back_end.ParamsError, json.JSONDecodeError) as exc:
                return self._json({"params": back_end.DEFAULT_PARAMS,
                                   "warning": f"invalid params.json, defaults loaded ({exc})"})
        if path == "/":
            return self._static("index.html")
        if path.startswith("/static/"):
            return self._static(path.removeprefix("/static/"))
        self._json({"error": "not found"}, HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch({"/api/compute": self._compute, "/api/export": self._export})

    def do_PUT(self) -> None:  # noqa: N802
        self._dispatch({"/api/params": self._save})

    def _dispatch(self, routes: dict[str, Any]) -> None:
        handler = routes.get(self.path.split("?", 1)[0])
        if handler is None:
            return self._json({"error": "unknown route"}, HTTPStatus.NOT_FOUND)
        try:
            handler(self._body())
        except back_end.ParamsError as exc:
            self._json({"error": "invalid parameters", "fields": exc.errors},
                       HTTPStatus.UNPROCESSABLE_ENTITY)
        except (ValueError, json.JSONDecodeError) as exc:
            self._json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

    def _compute(self, params: dict[str, Any]) -> None:
        self._json(back_end.compute(params))

    def _save(self, params: dict[str, Any]) -> None:
        saved = back_end.save_params(params)
        self._json({"params": saved, "path": str(back_end.PARAMS_PATH.name)})

    def _export(self, params: dict[str, Any]) -> None:
        from figures import render_cell_plan  # lazy import: matplotlib is heavy

        res = back_end.compute(params)
        p = res["params"]
        name = f"cell_plan_N{p['N']}_{p['grid_rows']}x{p['grid_cols']}_{p['allocation']}.png"
        buf = io.BytesIO()
        render_cell_plan(res, buf)
        png = buf.getvalue()
        EXPORT_DIR.mkdir(exist_ok=True)
        (EXPORT_DIR / name).write_bytes(png)
        self._send(HTTPStatus.OK, png, "image/png", {
            "Content-Disposition": f'attachment; filename="{name}"',
            "X-Export-Path": f"exports/{name}",
        })

    def _static(self, rel: str) -> None:
        target = (STATIC_DIR / rel).resolve()
        if STATIC_DIR not in target.parents or not target.is_file():
            return self._json({"error": "not found"}, HTTPStatus.NOT_FOUND)
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith("javascript"):
            ctype += "; charset=utf-8"
        self._send(HTTPStatus.OK, target.read_bytes(), ctype)


def main() -> None:
    parser = argparse.ArgumentParser(description="GSM radio-planning interface")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--no-browser", action="store_true", help="do not open the browser")
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    url = f"http://{args.host}:{server.server_port}"
    print(f"Interface available at {url}  (Ctrl+C to stop)")
    if not args.no_browser:
        threading.Timer(0.4, open_browser, (url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
