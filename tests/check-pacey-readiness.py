"""Offline checks for when saved readiness is served and when it is rewritten.

The saved copy is handed back while there is no newer run, a new run (even the
second of the day, or a trail run) or a forced refresh writes a new one, and
every stamp names its time zone so the browser shows the right hour.
"""
import asyncio
import importlib.util
import json
import os
import sys
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

# Force the in-memory store even if Redis credentials are in the environment.
for name in ("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "STORAGE_REDIS_REST_URL"):
    os.environ.pop(name, None)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
from lib import _shared as shared

spec = importlib.util.spec_from_file_location("ai_radar", Path(shared.__file__).parents[1] / "ai-radar.py")
radar = importlib.util.module_from_spec(spec)
spec.loader.exec_module(radar)

EMAIL = "a@example.com"
calls = []


class FakeOpenAI:
    def __init__(self, **_):
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.create))

    async def create(self, **kwargs):
        calls.append(kwargs)
        dims = [{"name": n, "score": 7, "summary": f"Read {len(calls)}"} for n in radar.EXPECTED_DIMENSIONS]
        text = json.dumps({"dimensions": dims, "overall": {"verdict": "On track", "score": 7}})
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=text))])


def garmin_has(*runs):
    """Fill the saved Garmin data with (type, start) runs."""
    road = [{"name": "Run", "date": start, "distance_km": 8, "duration_min": 45} for kind, start in runs if kind == "road"]
    trail = [{"name": "Hill", "type": "trail_running", "start_time": start, "distance": 7} for kind, start in runs if kind == "trail"]
    shared._cache_garmin_data("t", {"activities": road, "physio": {}, "ui_activities": trail, "weekly_mileage": []}, EMAIL)


def ask(force=""):
    """One request. Returns (reply, whether it was newly written)."""
    before = len(calls)
    with patch.dict(os.environ, {"OPENAI_API_KEY": "fake"}), patch.object(radar, "AsyncOpenAI", FakeOpenAI):
        response = asyncio.run(radar.ai_radar(token="t", force=force))
    assert response.status_code == 200, response.body
    return json.loads(response.body), len(calls) > before


def main():
    shared._local_sessions["t"] = {"email": EMAIL, "race_goal": {
        "purpose": "Half Marathon", "race_date": "2027-01-24", "time_target": "1:44:50"}}
    garmin_has(("road", "2026-12-24 07:00:00"))
    first, written = ask()
    assert written
    stamp = datetime.fromisoformat(first["generated_at"])
    assert stamp.utcoffset() == timedelta(0), "a stamp with no zone is shown hours off"

    again, written = ask()
    assert not written and again["generated_at"] == first["generated_at"]

    # An evening run after a morning one is still a new run.
    garmin_has(("road", "2026-12-24 07:00:00"), ("road", "2026-12-24 19:40:49"))
    evening, written = ask()
    assert written and evening["generated_at"] > first["generated_at"]
    assert not ask()[1]

    # So is a trail run.
    garmin_has(("road", "2026-12-24 19:40:49"), ("trail", "2026-12-25 08:00:00"))
    assert ask()[1] and not ask()[1]

    # Refresh always writes, and the next visit gets that copy.
    forced, written = ask(force="1")
    assert written
    served, written = ask()
    assert not written and served["generated_at"] == forced["generated_at"]

    # An entry saved with only the day is rewritten once, then served.
    shared._get_persistent_ai_cache(EMAIL)["latest_activity_date"] = "2026-12-25"
    assert ask()[1] and not ask()[1]
    print("Readiness: saved copy, new runs, refresh and time zone checks passed.")


if __name__ == "__main__":
    main()
