"""Stands in for Cloudflare's API in the tests of zone_rules.sh: one zone, example.com. Prints its port. State in memory, dumped at /state."""
import json, re, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
S = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
SETS = {p: {"id": f"set-{p}", "rules": r} for p, r in S.get("rules", {}).items()}
ZONE = {"always_use_https": S.get("https", "off"), "fight": S.get("fight", False)}
CALLS = []
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def say(self, code, result=None, errors=()):
        raw = json.dumps({"success": code == 200, "result": result, "errors": list(errors)}).encode()
        self.send_response(code); self.send_header("Content-Length", str(len(raw))); self.end_headers(); self.wfile.write(raw)
    def do(self):
        n = int(self.headers.get("Content-Length") or 0); body = json.loads(self.rfile.read(n)) if n else None
        if self.path == "/state": return self.say(200, {"sets": SETS, "zone": ZONE, "calls": CALLS})
        CALLS.append(f"{self.command} {self.path}")
        if self.headers.get("Authorization") != "Bearer good-token": return self.say(403, None, [{"code": 9109, "message": "Invalid access token"}])
        if m := re.fullmatch(r"/zones\?name=(.+)", self.path): return self.say(200, [{"id": "z1"}] if m[1] == "example.com" else [])
        if m := re.fullmatch(r"/zones/z1/rulesets/phases/(\w+)/entrypoint", self.path):
            return self.say(200, SETS[m[1]]) if m[1] in SETS else self.say(404, None, [{"code": 10003, "message": "could not find entrypoint ruleset"}])
        if self.path == "/zones/z1/rulesets" and self.command == "POST":
            if body["phase"] in SETS or body["kind"] != "zone": return self.say(400, None, [{"code": 1, "message": "bad"}])
            SETS[body["phase"]] = {"id": f"set-{body['phase']}", "rules": body["rules"]}; return self.say(200, SETS[body["phase"]])
        if m := re.fullmatch(r"/zones/z1/rulesets/set-(\w+)/rules", self.path):
            SETS[m[1]]["rules"].append(body | {"enabled": True, "id": "r"}); return self.say(200, SETS[m[1]])
        if self.path == "/zones/z1/settings/always_use_https":
            if self.command == "PATCH": ZONE["always_use_https"] = body["value"]
            return self.say(200, {"id": "always_use_https", "value": ZONE["always_use_https"]})
        if self.path == "/zones/z1/bot_management": return self.say(200, {"fight_mode": ZONE["fight"]})
        self.say(404)
    do_GET = do_POST = do_PATCH = do_PUT = do_DELETE = do
server = HTTPServer(("127.0.0.1", 0), H); print(server.server_port, flush=True); server.serve_forever()
