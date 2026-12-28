"""Offline check of moved workouts and of re-syncing to Garmin: a move is kept
in the saved plan and its per-week copies, and a changed or moved workout
replaces the one Pacey sent before. Uses a stand-in Garmin client and the
in-memory store.

Run:  venv/bin/python -P tests/check-pacey-plan-moves.py   (from repo root)
"""
import asyncio
import contextlib
import importlib.util
import io
import json
import os
import sys
from datetime import timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "api"))
for key in list(os.environ):
    if "REDIS" in key or key.startswith("KV_"):
        os.environ.pop(key)
import dotenv  # noqa: E402

dotenv.load_dotenv = lambda *a, **k: None
spec = importlib.util.spec_from_file_location("coach_plan", ROOT / "api" / "coach-plan.py")
cp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cp)
from lib import _shared as sh  # noqa: E402

assert sh._redis is None
EMAIL = "runner@example.com"
sh._local_sessions["t"] = {"email": EMAIL, "race_goal": {"purpose": "Marathon"}}

# A fixed Monday-to-Sunday week, so the check does not depend on today's date.
MONDAY = cp._calendar_week_start(cp._request_today(""))
cp._request_today = lambda client_today="": MONDAY
DAY = [(MONDAY + timedelta(days=i)).isoformat() for i in range(14)]


def workout(kind="Easy", km=5):
    raw = {"type": kind, "title": kind, "distance_km": km, "duration_min": 30,
           "target_pace_min_per_km": "6:30", "segments": []}
    return sh._compile_workout(raw, {"Easy": "6:30"}, workout_type="Easy")


class Garmin:
    """Records what is on the calendar; `fail` makes deletes fail."""
    def __init__(self):
        self.next_id, self.calendar, self.deleted, self.fail = 0, {}, [], None

    def upload_running_workout(self, w):
        self.next_id += 1
        return {"workoutId": self.next_id}

    def schedule_workout(self, workout_id, day):
        self.calendar[workout_id] = day
        return {"workoutScheduleId": workout_id + 100}

    def unschedule_workout(self, schedule_id):
        self.calendar.pop(schedule_id - 100, None)

    def delete_workout(self, workout_id):
        if self.fail:
            raise RuntimeError(self.fail)
        self.calendar.pop(workout_id, None)
        self.deleted.append(workout_id)


garmin = Garmin()
cp._get_garmin_client = lambda token: garmin


def post(**body):
    resp = asyncio.run(cp.coach_plan(cp.CoachPlanRequest(token="t", **body)))
    return resp.status_code, json.loads(resp.body)


def sync(*days):
    return post(action="schedule", days=list(days))[1]


# --- a changed workout replaces the one sent before
sync({"date": DAY[0], "workout": workout(km=5), "fingerprint": "a"})
sync({"date": DAY[0], "workout": workout(km=7), "fingerprint": "b"})
assert garmin.calendar == {2: DAY[0]} and garmin.deleted == [1], garmin.calendar

# --- a moved workout: sent for its new day, removed from the old one
out = sync({"date": DAY[2], "workout": workout(km=7), "fingerprint": "b"},
           {"date": DAY[0], "workout": None})
assert garmin.calendar == {3: DAY[2]}, garmin.calendar
assert list(out["sync_history"]) == [DAY[2]] and out["not_removed"] == []

# --- a rest day Pacey never sent anything for touches nothing
before = list(garmin.deleted)
sync({"date": DAY[4], "workout": None})
assert garmin.deleted == before

# --- already deleted in Garmin Connect counts as gone; another failure is reported
garmin.fail = "API Error 404 - Not found"
assert sync({"date": DAY[2], "workout": workout(km=8), "fingerprint": "c"})["not_removed"] == []
garmin.fail = "API Error 500 - workout 404"
with contextlib.redirect_stderr(io.StringIO()):  # the failure is logged
    out = sync({"date": DAY[2], "workout": None})
assert out["not_removed"] == [DAY[2]] and DAY[2] in out["sync_history"]

# --- one send is one week at most, and a repeated date is uploaded once
garmin.fail, uploads = None, garmin.next_id
status, out = post(action="schedule", days=[{"date": DAY[3], "workout": workout()}] * 8)
assert status == 400 and out["error"] == "Only one week can be sent at a time.", out
assert garmin.next_id == uploads
out = sync({"date": DAY[3], "workout": workout(km=5), "fingerprint": "d"},
           {"date": DAY[3], "workout": workout(km=9), "fingerprint": "e"})
assert garmin.next_id == uploads + 1 and [s["fingerprint"] for s in out["scheduled"]] == ["e"], out

# --- a move is saved, in the plan and in the per-week copies
prefs = {"days_per_week": 3}


def save_plan():
    days = [{"date": d, "is_rest": True, "workout": None} for d in DAY]
    for i, w in ((1, workout()), (5, workout("Long Run", 16)), (13, workout("Race", 42.2))):
        days[i].update(is_rest=False, workout=w)
    cp._save_persistent_coach_cache(EMAIL, {"plan": {"days": days}}, week_start=DAY[0],
                                    preferences=prefs, race_date=DAY[13], rebuild_id="r1")
    signature = cp._coach_chunk_signature(DAY[0], DAY[13], prefs, "r1")
    for start in (0, 7):
        cp._save_coach_chunk(EMAIL, signature, DAY[start], json.loads(json.dumps(days[start:start + 7])))
    return signature


def types(days):
    return {d["date"]: d["workout"]["type"] for d in days if d["workout"]}


signature = save_plan()
status, out = post(action="move", date=DAY[5], to_date=DAY[8])
assert status == 200 and out["moved_at"], out
entry = cp._get_persistent_coach_cache(EMAIL)
want = {DAY[1]: "Easy", DAY[8]: "Long Run", DAY[13]: "Race"}
assert types(entry["data"]["plan"]["days"]) == want
assert entry["data"]["plan"]["days"][5]["is_rest"] is True
assert (entry["week_start"], entry["race_date"], entry["preferences"], entry["rebuild_id"]) == \
    (DAY[0], DAY[13], prefs, "r1")
chunks = cp._get_coach_chunks(EMAIL, signature)
assert types([d for week in chunks.values() for d in week]) == want

# --- moves that must be refused leave the plan alone
for source, target, code in ((DAY[13], DAY[9], 400), (DAY[1], DAY[13], 400),
                             (DAY[3], DAY[4], 409), (DAY[1], "2001-01-01", 409)):
    assert post(action="move", date=source, to_date=target)[0] == code, (source, target)
assert types(cp._get_persistent_coach_cache(EMAIL)["data"]["plan"]["days"]) == want

# --- last week's plan is never changed
cp._request_today = lambda client_today="": MONDAY + timedelta(days=7)
assert post(action="move", date=DAY[8], to_date=DAY[9])[0] == 409

print("ok: moved workouts are kept and replaced on Garmin")
