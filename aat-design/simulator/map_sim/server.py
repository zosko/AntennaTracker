#!/usr/bin/env python3
"""
Local web server for the map simulator + a bridge to the Nano's serial port.

    pip install pyserial
    python3 server.py                 # then open the printed http://127.0.0.1:8765/ address

Use this when your browser has no Web Serial (Safari, Firefox) or you prefer Python to talk to
the port. With Chrome/Edge you can also just open index.html or run `python3 -m http.server`
and choose "Browser serial" in the page.

The server only listens on 127.0.0.1 and rejects requests from other web sites.
"""
import argparse
import json
import os
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
state = {"ser": None, "lock": threading.Lock()}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=HERE, **kw)

    # ---- helpers
    def _origin_ok(self):
        origin = self.headers.get("Origin")
        if not origin:
            return True
        host = self.headers.get("Host", "")
        return origin in ("http://" + host,)

    def _reply(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length", 0) or 0)
        return self.rfile.read(n) if n else b""

    # ---- API
    def do_GET(self):
        if self.path.startswith("/api/ports"):
            try:
                from serial.tools import list_ports
            except ImportError:
                return self._reply(500, {"error": "pyserial missing: pip install pyserial", "ports": []})
            ports = [{"device": p.device, "description": p.description} for p in list_ports.comports()]
            return self._reply(200, {"ports": ports})
        return super().do_GET()

    def do_POST(self):
        if not self._origin_ok():
            return self._reply(403, {"error": "bad origin"})
        raw = self._body()
        if self.path == "/api/connect":
            try:
                import serial
                req = json.loads(raw or b"{}")
                with state["lock"]:
                    if state["ser"]:
                        state["ser"].close()
                    state["ser"] = serial.Serial(req["port"], int(req.get("baud", 57600)), timeout=0, write_timeout=1)
                print("opened", req["port"], req.get("baud"))
                return self._reply(200, {"ok": True})
            except Exception as e:
                return self._reply(500, {"error": str(e)})
        if self.path == "/api/send":
            with state["lock"]:
                ser = state["ser"]
                if not ser:
                    return self._reply(409, {"error": "not connected"})
                try:
                    ser.write(raw)
                except Exception as e:
                    return self._reply(500, {"error": str(e)})
            return self._reply(200, {"ok": True})
        if self.path == "/api/disconnect":
            with state["lock"]:
                if state["ser"]:
                    state["ser"].close()
                    state["ser"] = None
            return self._reply(200, {"ok": True})
        return self._reply(404, {"error": "unknown endpoint"})

    def log_message(self, format, *args):      # keep the console quiet during streaming
        if "/api/send" not in (args[0] if args else ""):
            super().log_message(format, *args)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    a = ap.parse_args()
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    print("Map simulator: http://127.0.0.1:%d/   (Ctrl+C to stop)" % a.port)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if state["ser"]:
            state["ser"].close()


if __name__ == "__main__":
    main()
