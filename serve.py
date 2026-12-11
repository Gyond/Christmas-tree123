#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
xmas-particle local static server.

Why it exists: getUserMedia (camera) is only allowed on a secure context.
Opening index.html by double-click is file:// -> the camera is blocked by the
browser. Serving from 127.0.0.1 (or localhost) counts as a secure context, so
the gesture sensor can request the camera here.

Usage:
    python serve.py            # 127.0.0.1:8188
    python serve.py 9000       # custom port
"""
import http.server
import os
import socket
import socketserver
import sys
import threading

ROOT = os.path.dirname(os.path.abspath(__file__))
DEFAULT_PORT = 8188
HOST = "0.0.0.0"  # LAN reachable so a phone on the same Wi-Fi can open it


class Handler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".webmanifest": "application/manifest+json",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        # no-store: always read the files you are editing, never a stale copy
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def do_GET(self):
        if self.path.split("?")[0] in ("/favicon.ico", "/apple-touch-icon.png"):
            # no icon file on purpose: zero external asset references
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        super().do_GET()

    def log_message(self, fmt, *args):
        sys.stdout.write("  %s\n" % (fmt % args))


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
        finally:
            s.close()
    except OSError:
        return None


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    port = DEFAULT_PORT
    if len(sys.argv) > 1:
        try:
            port = int(sys.argv[1])
        except ValueError:
            print("port must be a number, got %r" % sys.argv[1])
            return 2

    httpd = None
    for candidate in range(port, port + 8):
        try:
            httpd = Server((HOST, candidate), Handler)
            port = candidate
            break
        except OSError:
            continue
    if httpd is None:
        print("no free port in %d..%d" % (port, port + 7))
        return 1

    ip = lan_ip()
    bar = "-" * 52
    print(bar)
    print("  xmas-particle  ·  local static server")
    print(bar)
    print("  open:    http://127.0.0.1:%d/" % port)
    if ip:
        print("  phone:   http://%s:%d/   (same Wi-Fi)" % (ip, port))
    print("  root:    %s" % ROOT)
    print("  camera:  only works on 127.0.0.1 / localhost, not file://")
    print("  stop:    Ctrl+C")
    print(bar)

    t = threading.Thread(target=lambda: None)
    t.start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nbye.")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
