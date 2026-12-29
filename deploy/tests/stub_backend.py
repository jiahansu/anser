"""Stands in for the backend: shows what nginx passes on, streams, holds calls, takes and gives files, and plays a release that fails."""

import hashlib
import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

# run.sh makes a bad release by changing these two lines in its own copy.
MIGRATE_FAILS = False
UNHEALTHY = False


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def start(self, kind, length=None, status=200):
        self.send_response(status)
        if self.path == "/api/long-header":
            self.send_header("Set-Cookie", "state=" + "x" * 9000)
        if kind == "image/webp":
            # And a group's picture (backend/app/api/groups.py, PICTURE_HEADERS): kept, and asked for again each time.
            self.send_header("Cache-Control", "private, no-cache")
            self.send_header("ETag", '"0a1b"')
        if kind in ("application/octet-stream", "image/webp", "video/mp4"):
            # As the application sends file bytes (backend/app/file_routes.py, SAFE_HEADERS).
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'none'; sandbox")
        self.send_header("Content-Type", kind)
        if length is None:
            self.send_header("Transfer-Encoding", "chunked")
        else:
            self.send_header("Content-Length", str(length))
        self.end_headers()

    def chunk(self, text):
        data = text.encode()
        self.wfile.write(b"%x\r\n%s\r\n" % (len(data), data))
        self.wfile.flush()

    def silence(self):
        """?silent=N: nothing at all for N seconds, as a call held without keep-alives would be."""
        time.sleep(float(parse_qs(urlsplit(self.path).query).get("silent", ["0"])[0]))

    def do_GET(self):
        path = urlsplit(self.path).path
        query = parse_qs(urlsplit(self.path).query)
        if "mb" in query:
            # A file of that size, as fast as it is taken.
            self.silence()
            self.start("video/mp4" if path.endswith("/play") else "application/octet-stream", int(query["mb"][0]) * 1048576)
            for _ in range(int(query["mb"][0]) * 16):
                self.wfile.write(bytes(65536))
            return
        if "pieces" in query:
            # A file that comes slowly: a second between its pieces.
            pieces = int(query["pieces"][0])
            self.start("application/octet-stream", pieces * 1024)
            for _ in range(pieces):
                self.wfile.write(bytes(1024))
                self.wfile.flush()
                time.sleep(1)
            return
        if path == "/healthz" and UNHEALTHY:
            self.start("text/plain", 0, status=500)
            return
        if path == "/api/hang":
            time.sleep(3600)
        if path == "/api/events":
            self.silence()
            self.start("text/event-stream")
            for n in range(4):
                self.chunk(f"data: {n}\n\n")
                time.sleep(1)
            self.chunk("")
            return
        if path == "/api/auth/options":
            google = b"true" if os.environ.get("ANSER_AUTH_GOOGLE_CLIENT_ID") else b"false"
            body = b'{"microsoft": true, "google": ' + google + b', "dev": false}'
            self.start("application/json", len(body))
            self.wfile.write(body)
            return
        if path == "/api/agent/wake" and "Authorization" not in self.headers:
            self.start("text/plain", 0, status=401)
            return
        if "/pictures/" in path:
            if self.headers.get("If-None-Match") == '"0a1b"':
                self.start("image/webp", 0, status=304)
                return
            self.start("image/webp", 9)
            self.wfile.write(b"a picture")
            return
        if path == "/files/dl/status":
            self.start("text/plain", 0, status=404)
            return
        self.silence()
        body = json.dumps({"path": self.path, "peer": self.client_address[0], "headers": dict(self.headers)}).encode()
        self.start("application/json", len(body))
        self.wfile.write(body)

    def do_PUT(self):
        """An upload: says what arrived, and how long the body took to come. No time at all means somebody held it back."""
        left = int(self.headers.get("Content-Length", 0))
        digest = hashlib.sha256()
        size = 0
        begin = time.monotonic()
        while left:
            data = self.rfile.read(min(left, 65536))
            if not data:
                break
            digest.update(data)
            size += len(data)
            left -= len(data)
        took = time.monotonic() - begin
        self.silence()
        body = json.dumps({"path": self.path, "bytes": size, "sha256": digest.hexdigest(), "seconds": round(took, 1)}).encode()
        self.start("application/json", len(body))
        self.wfile.write(body)

    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        self.silence()
        self.start("text/event-stream")
        if "wait=3" in self.path:
            for _ in range(3):
                self.chunk(": ping\n\n")
                time.sleep(1)
        answer = {"jsonrpc": "2.0", "id": 1, "result": {"path": self.path, "headers": dict(self.headers)}}
        self.chunk(f"event: message\ndata: {json.dumps(answer)}\n\n")
        self.chunk("")


if sys.argv[1:] == ["migrate"]:
    sys.exit("stub: this migration fails" if MIGRATE_FAILS else 0)
ThreadingHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
