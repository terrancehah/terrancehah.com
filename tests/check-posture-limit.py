#!/usr/bin/env python3
"""Offline checks for the daily limits on api/analyse.py. Redis and OpenAI are
faked, so nothing leaves the machine.

Run:  python3 tests/check-posture-limit.py
"""
import importlib.util
import io
import json
import os
import sys
from pathlib import Path
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "api"))
for key in list(os.environ):
    if "REDIS" in key or key.startswith("KV_") or key.startswith("POSTURE_"):
        os.environ.pop(key)
os.environ["OPENAI_API_KEY"] = "test"
import dotenv  # noqa: E402

dotenv.load_dotenv = lambda *a, **k: None
from fastapi.testclient import TestClient  # noqa: E402
from PIL import Image  # noqa: E402

from lib import _shared as shared  # noqa: E402

spec = importlib.util.spec_from_file_location("analyse", ROOT / "api" / "analyse.py")
analyse = importlib.util.module_from_spec(spec)
spec.loader.exec_module(analyse)


class Redis(dict):
    def __bool__(self):  # an empty store is still a configured Redis
        return True

    def incr(self, key):
        self[key] = self.get(key, 0) + 1
        return self[key]

    def expire(self, key, ttl):
        pass


redis = shared._redis = analyse._redis = Redis()
ai_calls = []


class FakeOpenAI:
    def __init__(self, **kwargs):
        self.chat = self
        self.completions = self

    async def create(self, **kwargs):
        ai_calls.append(kwargs)
        return Mock(choices=[Mock(message=Mock(content=json.dumps({"overall": "ok"})))])


analyse.AsyncOpenAI = FakeOpenAI
photo = io.BytesIO()
Image.new("RGB", (8, 8)).save(photo, "PNG")
client = TestClient(analyse.app)


def post(ip):
    return client.post("/", files={"images": ("a.png", photo.getvalue(), "image/png")},
                       headers={"x-real-ip": ip})


def shared_slots():
    return sum(v for k, v in redis.items() if k.startswith("posture:analyses:"))


for _ in range(5):
    assert post("203.0.113.7").status_code == 200
response = post("203.0.113.7")
assert response.status_code == 429, response.text
assert response.json()["error"] == \
    "You have reached today's limit of 5 analyses. Try again after midnight UTC."
assert shared_slots() == 5 and len(ai_calls) == 5, "a refused visitor takes no shared slot"
assert post("203.0.113.8").status_code == 200 and shared_slots() == 6
assert not any("203.0.113" in k for k in redis), "the IP must be hashed"
print("ok: posture analyses are limited per visitor")
