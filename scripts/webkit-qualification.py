#!/usr/bin/env python3
"""Exercise the production build in the installed WebKitGTK engine.

This verifies WebKitGTK locally. It is not a Safari-on-Apple-device test.
Requires system PyGObject, GTK 3, and WebKit2GTK 4.1 bindings.
"""

import json
import mimetypes
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2


ROOT = Path(__file__).resolve().parents[1] / "dist"
ERRORS = []


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        relative = unquote(urlsplit(self.path).path).removeprefix("/Browser-IDE/") or "index.html"
        target = (ROOT / relative).resolve()
        if target != ROOT and ROOT not in target.parents:
            self.send_error(404)
            return
        if target.is_dir():
            target /= "index.html"
        try:
            body = target.read_bytes()
        except OSError:
            self.send_error(404)
            return
        self.send_response(200)
        mime_type = "text/javascript" if target.suffix == ".mjs" else mimetypes.guess_type(target.name)[0]
        self.send_header("Content-Type", mime_type or "application/octet-stream")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, _format, *_args):
        pass


def evaluate(view, expression, timeout=8):
    loop = GLib.MainLoop()
    result_box = []

    def completed(webview, result, _user_data):
        try:
            js_result = webview.run_javascript_finish(result)
            result_box.append(json.loads(js_result.get_js_value().to_string()))
        except Exception as error:  # noqa: BLE001 - report browser-side evaluation failures
            result_box.append(error)
        if loop.is_running():
            loop.quit()

    view.run_javascript(f"JSON.stringify(({expression}))", None, completed, None)
    GLib.timeout_add_seconds(timeout, lambda: (loop.quit(), GLib.SOURCE_REMOVE)[1])
    loop.run()
    if not result_box:
        raise TimeoutError(f"WebKit evaluation timed out: {expression}")
    if isinstance(result_box[0], Exception):
        raise result_box[0]
    return result_box[0]


def pump_for(seconds=0.15):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        while Gtk.events_pending():
            Gtk.main_iteration_do(False)
        time.sleep(0.01)


def main():
    if not (ROOT / "index.html").is_file():
        raise RuntimeError("Build the production app first with `npm run build`.")
    Gtk.init([])
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    view = WebKit2.WebView()
    window = Gtk.Window()
    window.set_decorated(False)
    window.add(view)
    view.connect("web-process-terminated", lambda _view, reason: ERRORS.append(f"WebKit process terminated: {reason}"))
    view.connect("load-failed", lambda _view, _event, uri, error: ERRORS.append(f"load failed {uri}: {error.message}"))
    try:
        window.set_default_size(1440, 900)
        window.show_all()
        address = f"http://127.0.0.1:{server.server_port}/Browser-IDE/"
        view.load_uri(address)
        deadline = time.monotonic() + 30
        ready = False
        while time.monotonic() < deadline:
            pump_for(0.1)
            if not view.is_loading():
                try:
                    state = evaluate(view, "({path:location.pathname, ready:document.querySelector('#status-message')?.textContent === 'Ready', editor:!!document.querySelector('#editor .cm-editor'), files:document.querySelectorAll('#file-tree [role=treeitem]').length})", timeout=3)
                    ready = state["ready"] and state["editor"] and state["files"] > 0
                    if ready:
                        break
                except Exception:
                    pass
        if not ready:
            raise RuntimeError(f"WebKit app did not become ready; last state={locals().get('state')}; errors={ERRORS}")
        assert state["path"] == "/Browser-IDE/", state

        viewports = []
        for width, height in [(1920, 1080), (1440, 900), (1280, 720), (1024, 768), (768, 1024), (390, 844)]:
            window.resize(width, height)
            pump_for(0.2)
            metrics = evaluate(view, "({width:innerWidth,height:innerHeight,documentWidth:document.documentElement.scrollWidth,workspaceWidth:document.querySelector('.workspace').clientWidth,workspaceScrollWidth:document.querySelector('.workspace').scrollWidth})")
            assert metrics["documentWidth"] <= metrics["width"], f"WebKit page overflow at {width}x{height}: {metrics}"
            assert metrics["workspaceScrollWidth"] <= metrics["workspaceWidth"] + 2, f"WebKit workspace overflow at {width}x{height}: {metrics}"
            viewports.append(f"{metrics['width']}x{metrics['height']} (requested {width}x{height})")
        if ERRORS:
            raise RuntimeError("; ".join(ERRORS))
        print(json.dumps({
            "result": "PASS",
            "engine": f"WebKitGTK {WebKit2.get_major_version()}.{WebKit2.get_minor_version()}",
            "basePath": "/Browser-IDE/",
            "startup": state,
            "viewports": viewports,
            "checks": ["production-startup", "editor-mount", "workspace-tree", "responsive-horizontal-overflow"],
            "browserErrors": ERRORS,
            "limitation": "This is WebKitGTK, not Safari on an Apple device.",
        }, indent=2))
    finally:
        window.destroy()
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
