#!/usr/bin/env python3
"""Offline checks for the spending caps on api/onecraft-classify.py.

Redis and OpenAI are both faked at urllib.request.urlopen, so nothing leaves
the machine.

    python3 tests/check-onecraft-limit.py
"""

import base64
import contextlib
import importlib.util
import io
import json
import os
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("onecraft_classify", ROOT / "api" / "onecraft-classify.py")
oc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(oc)

PNG = "data:image/png;base64," + base64.b64encode(
    base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
).decode()

counters, ttls, openai_calls, redis_down = {}, {}, [], False


class Reply(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def fake_urlopen(req, timeout=None):
    if req.full_url == "https://redis.example.test/pipeline":
        assert timeout and timeout <= 5, "Redis calls need a short timeout"
        assert req.get_header("Authorization") == "Bearer fake-token"
        if redis_down:
            raise TimeoutError("redis")
        incr, expire = json.loads(req.data)
        counters[incr[1]] = counters.get(incr[1], 0) + 1
        ttls[expire[1]] = expire[2]
        return Reply(json.dumps([{"result": counters[incr[1]]}, {"result": 1}]).encode())
    assert req.full_url == "https://api.openai.com/v1/chat/completions", f"unexpected request: {req.full_url}"
    openai_calls.append(req)
    return Reply(json.dumps({"choices": [{"message": {"content": "sword"}}]}).encode())


urllib.request.urlopen = fake_urlopen


def post(image=PNG, ip="203.0.113.7", headers=None):
    body = json.dumps({"image": image}).encode()
    h = oc.handler.__new__(oc.handler)
    h.headers = {"Content-Length": str(len(body)), "Origin": "http://localhost:8000",
                 **(headers if headers is not None else {"x-real-ip": ip})}
    h.rfile, h.wfile = io.BytesIO(body), io.BytesIO()
    sent = {"headers": {}}
    h.send_response = lambda code: sent.update(status=code)
    h.send_header = lambda k, v: sent["headers"].update({k: v})
    h.end_headers = lambda: None
    log = io.StringIO()
    with contextlib.redirect_stdout(log):
        h.do_POST()
    return sent["status"], json.loads(h.wfile.getvalue()), sent["headers"], log.getvalue()


def reset():
    global redis_down
    counters.clear()
    ttls.clear()
    openai_calls.clear()
    oc._local_counts.clear()
    redis_down = False


for name in list(os.environ):
    if name.endswith(("REST_API_URL", "REST_API_TOKEN", "REDIS_REST_URL", "REDIS_REST_TOKEN")) or name.startswith("ONECRAFT_"):
        del os.environ[name]
os.environ.update(ONECRAFT_OPENAI_KEY="fake-key", KV_REST_API_URL="https://redis.example.test",
                  KV_REST_API_TOKEN="fake-token")

# Per IP: the first 60 pass, the 61st is refused without spending anything.
reset()
oc.time.time = lambda: 1_800_000_000.0
for _ in range(oc.IP_LIMIT):
    status, data, _, _ = post()
    assert (status, data) == (200, {"type": "sword"}), (status, data)
status, data, headers, _ = post()
assert status == 429 and data["type"] is None and data["error"], (status, data)
assert headers["Access-Control-Allow-Origin"] == "http://localhost:8000"
assert headers["Cache-Control"] == "no-store"
assert len(openai_calls) == oc.IP_LIMIT
day_key = next(k for k in counters if k.startswith("onecraft:day:"))
assert counters[day_key] == oc.IP_LIMIT, "a refused IP must not use up the daily count"
assert not any("203.0.113.7" in k for k in counters), "the IP must be hashed"
assert all(ttls[k] > 0 for k in counters)
assert post(ip="203.0.113.8")[0] == 200
oc.time.time = lambda: 1_800_000_000.0 + oc.IP_WINDOW
assert post()[0] == 200, "a new window starts afresh"
print("per-IP limit ok")

# x-forwarded-for: the first value is the caller.
reset()
post(headers={"x-forwarded-for": "198.51.100.1, 10.0.0.1"})
post(headers={"x-real-ip": "198.51.100.1", "x-forwarded-for": "192.0.2.9"})
assert sorted(counters.values()) == [2, 2], counters
print("caller address ok")

# Daily: everyone together, with the env override.
reset()
os.environ["ONECRAFT_DAILY_LIMIT"] = "3"
assert [post(ip=f"192.0.2.{i}")[0] for i in range(5)] == [200, 200, 200, 429, 429]
assert len(openai_calls) == 3
os.environ["ONECRAFT_DAILY_LIMIT"] = "not-a-number"
assert oc.daily_limit() == 3000
del os.environ["ONECRAFT_DAILY_LIMIT"]
assert (oc.IP_LIMIT, oc.IP_WINDOW, oc.daily_limit()) == (60, 600, 3000)
print("daily limit ok")

# Redis failing or missing allows the call, and says so in the log.
reset()
redis_down = True
status, _, _, log = post()
assert status == 200 and "not counted: TimeoutError" in log and len(openai_calls) == 1
assert "203.0.113.7" not in log and "redis.example" not in log
del os.environ["KV_REST_API_URL"]
status, _, _, log = post()
assert status == 200 and "not configured" in log
os.environ["STORAGE_REDIS_REST_URL"] = "https://redis.example.test"
redis_down = False
assert post()[0] == 200 and counters, "the other env names work too"
print("Redis failure allows ok")

# Without a working Redis the same caps hold in this process.
for configured in (True, False):
    reset()
    redis_down = True
    if not configured:
        del os.environ["STORAGE_REDIS_REST_URL"]
    oc.time.time = lambda: 1_800_000_000.0
    assert [post()[0] for _ in range(oc.IP_LIMIT + 1)] == [200] * oc.IP_LIMIT + [429]
    assert len(openai_calls) == oc.IP_LIMIT
    assert post(ip="203.0.113.8")[0] == 200
    oc.time.time = lambda: 1_800_000_000.0 + oc.IP_WINDOW
    assert post()[0] == 200, "a new window starts afresh"
    assert not any(f":203.0.113.8:" in k for k in oc._local_counts), "expired entries are dropped"
    os.environ["ONECRAFT_DAILY_LIMIT"] = str(oc.IP_LIMIT + 2)
    assert post(ip="192.0.2.1")[0] == 429, "the daily total holds too"
    del os.environ["ONECRAFT_DAILY_LIMIT"]
print("limits without Redis ok")

# A bad image is refused before Redis or OpenAI is touched.
reset()
for bad in (None, 5, "hello", "data:image/jpeg;base64,AAAA", "data:image/png;base64,",
            "data:image/png;base64,not base64!", "data:image/png;base64,QUJDREVGR0g=",
            "https://example.com/a.png"):
    status, data, _, _ = post(image=bad)
    assert status == 400 and data["type"] is None, (bad, status, data)
assert not openai_calls and not counters
print("bad images refused ok")

# The game keeps its shape rules' reading when the type is null.
game = (ROOT / "playground" / "onecraft.js").read_text()
assert "!TYPES[type]" in game
print("ALL PASS")
