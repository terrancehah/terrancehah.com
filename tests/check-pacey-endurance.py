"""Offline checks for the evidence behind the Aerobic Endurance score.

Weekly volume comes from finished weeks, with road km, trail km and hours apart.
The mileage the runner typed is only a fallback. The longest runs and races
reach the prompt even when they are older than the last 30 activities.
"""
import asyncio
import importlib.util
import json
import os
import sys
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

# Force the in-memory store even if Redis credentials are in the environment.
for name in ("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "STORAGE_REDIS_REST_URL"):
    os.environ.pop(name, None)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
from lib import _shared as shared


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, Path(shared.__file__).parents[1] / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


radar, metrics = load("ai_radar", "ai-radar.py"), load("api_metrics", "metrics.py")
MONDAY = date.today() - timedelta(days=date.today().weekday())
GOAL = {"purpose": "Half Marathon", "race_date": "2099-01-24", "time_target": "1:44:50",
        "weekly_mileage": "25", "mileage_unit": "km"}


def raw(number, weeks_ago, km, minutes, kind="running", **more):
    """A Garmin activity on the Monday of a week, 0 being this one."""
    return {"activityId": number, "activityName": f"Run {number}", "activityType": {"typeKey": kind},
            "startTimeLocal": f"{MONDAY - timedelta(weeks=weeks_ago)} 07:00:00",
            "distance": km * 1000, "duration": minutes * 60, "averageSpeed": km * 1000 / (minutes * 60),
            "averageHR": 150, **more}


# This week, then four finished weeks: 18, 19, 6 and 34 km on road (oldest first).
RUNS = [
    raw(1, 0, 8, 42),
    raw(2, 1, 34, 180), raw(3, 1, 14, 136, "trail_running"),
    raw(4, 2, 6, 30), raw(5, 2, 14, 126, "trail_running"),
    raw(6, 3, 19, 100), raw(7, 3, 14, 153, "trail_running"),
    raw(8, 4, 18, 90), raw(9, 4, 8, 117, "trail_running"),
    raw(10, 4, 60, 150, "cycling"),
]


def check_weeks():
    weeks = shared._compute_weekly_mileage(RUNS)
    assert len(weeks) == 12 and weeks[-1]["week_start"] == MONDAY.isoformat()
    assert [w["mileage_km"] for w in weeks[-5:]] == [18, 19, 6, 34, 8], "a ride is not running"
    assert (weeks[-2]["trail_km"], weeks[-2]["run_hours"], weeks[-2]["trail_hours"]) == (14, 3, 2.27)

    # The unfinished week does not move the median: 18.5, not 18.
    assert shared._recent_mileage_median(weeks) == 18.5
    assert shared._recent_mileage_median(weeks[:-1]) == 18.5
    # It stands in only when there is nothing else, and a trail km never does.
    assert shared._recent_mileage_median(shared._compute_weekly_mileage(RUNS[:1])) == 8
    assert shared._recent_mileage_median(shared._compute_weekly_mileage([RUNS[2]])) is None

    # A flat activity list gives the same answer as the saved weeks.
    flat = [shared._slim_activity(a) for a in RUNS]
    assert shared._recent_mileage_median(activities=flat) == 18.5
    return weeks


def check_lines(weeks):
    text = "\n".join(shared._mileage_prompt_lines(GOAL, weeks, by_week=True))
    assert "typed" not in text and "25" not in text, "a real record leaves the typed mileage out"
    assert "Typical week on the road: 18.5 km" in text
    assert "Average of the last 4 finished weeks: 19.2 km road, 12.5 km trail, 3.9 hours running" in text
    assert f"Week from {MONDAY - timedelta(weeks=1)}: 34.0 km road, 14.0 km trail, 5.3 hours running" in text
    assert "This week so far, not finished: 8.0 km road" in text
    assert "Week from" not in "\n".join(shared._mileage_prompt_lines(GOAL, weeks))

    # Two finished weeks are too few to go by, three are enough. Trail weeks count.
    for runs, shown in ((RUNS[:5], True), (RUNS[:7], False), ([RUNS[2], RUNS[4], RUNS[6]], False), ([], True)):
        lines = shared._mileage_prompt_lines(GOAL, shared._compute_weekly_mileage(runs))
        assert any("typed when setting the goal: 25 km" in line for line in lines) is shown, len(runs)

    # Weeks saved before hours were, and lists that do not reach back four weeks.
    old = [{k: v for k, v in w.items() if "hours" not in k} for w in weeks]
    assert "19.2 km road, 12.5 km trail" in "\n".join(shared._mileage_prompt_lines(GOAL, old))
    assert "hours" not in "\n".join(shared._mileage_prompt_lines(GOAL, old, by_week=True))
    short = [shared._slim_activity(a) for a in RUNS[:5]]
    assert not any("last 4 finished" in line for line in shared._mileage_prompt_lines(GOAL, None, short))


def check_long_efforts():
    half = raw(50, 15, 21.2, 110)
    race = raw(51, 13, 5, 23, eventType={"typeKey": "race"})
    linked = raw(52, 12, 5.1, 25)
    many = [raw(100 + i, 1 + i % 6, 8 + i / 10, 45) for i in range(40)]
    trails = [raw(200 + i, 1, 14 - i, 100 + i, "trail_running") for i in range(5)]
    runs = [*many, *trails, half, race, linked, raw(53, 17, 30, 180), raw(54, 2, 90, 300, "cycling")]
    rows = shared._long_efforts(runs, {"52": "City 5K"})
    by_name = {r["name"]: r for r in rows}
    assert "Run 50" in by_name, "an old half marathon still counts"
    assert by_name["Run 51"]["race"] == "race" and by_name["Run 52"]["race"] == "City 5K"
    assert "Run 53" not in by_name and "Run 54" not in by_name
    trail = [r for r in rows if r["surface"] == "trail"]
    assert [r["duration_min"] for r in sorted(trail, key=lambda r: -r["duration_min"])] == [104, 103, 102]
    assert not any("avg_pace_ms" in r for r in trail) and all("avg_pace_ms" in r for r in rows if r not in trail)
    assert [r["date"] for r in rows] == sorted((r["date"] for r in rows), reverse=True)
    assert shared._long_efforts([]) == [] and shared._long_efforts_prompt_block([]) == ""


def prompt_for(bundle=None, client=None):
    """The readiness prompt for a saved bundle, or for a cold one read from Garmin."""
    sent = []

    class FakeOpenAI:
        def __init__(self, **_):
            self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.create))

        async def create(self, **kwargs):
            sent.append(kwargs["messages"][1]["content"])
            text = json.dumps({"dimensions": [{"name": n, "score": 7} for n in radar.EXPECTED_DIMENSIONS]})
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=text))])

    shared._local_sessions.clear()
    shared._token_email_memo.clear()
    shared._local_sessions["t"] = {"email": "a@example.com", "race_goal": GOAL}
    if bundle:
        shared._cache_garmin_data("t", bundle, "a@example.com")
    with patch.dict(os.environ, {"OPENAI_API_KEY": "fake"}), patch.object(radar, "AsyncOpenAI", FakeOpenAI), \
         patch.object(radar, "_get_garmin_client", return_value=client), \
         patch.object(radar, "_fetch_physio_trends", return_value={}):
        assert asyncio.run(radar.ai_radar(token="t", force="1")).status_code == 200
    return sent[0]


def check_prompt():
    half = raw(50, 15, 21.2, 110)
    everything = [*RUNS, half]
    client = Mock()
    client.get_activities.side_effect = lambda start, count: RUNS[start:start + count]
    client.get_activities_by_date.return_value = everything
    client.get_activity_split_summaries.return_value = []
    client.get_activity_splits.return_value = {}

    bundle = metrics._build_activity_cards(client, list(RUNS), 0)
    assert client.get_activities_by_date.call_count == 1, "one Garmin call serves both"
    assert client.get_activities_by_date.call_args.args[0] == (MONDAY - timedelta(weeks=16)).isoformat()
    bundle.update(activities=shared._fetch_activities_for_ai(client, summaries=list(RUNS)), physio={})
    older = {k: v for k, v in bundle.items() if k != "long_efforts"}

    for name, text in (("saved", prompt_for(bundle)), ("cold", prompt_for(client=client))):
        assert "Average of the last 4 finished weeks: 19.2 km road, 12.5 km trail" in text, name
        assert "typed when setting the goal" not in text, name
        assert "LONGEST RUNS AND RACES" in text and '"Run 50"' in text, name
    assert "LONGEST RUNS AND RACES" in prompt_for(older), "a bundle saved before this change still works"

    # Weeks missing from the bundle are rebuilt without counting a road run twice.
    assert "Typical week on the road: 18.5 km" in prompt_for({**bundle, "weekly_mileage": []})

    # Trail counts in Aerobic Endurance, and in no pace-based area.
    areas = text.split("\nDIMENSIONS\n")[1]
    assert "Trail running counts in full here" in areas.split("2. **")[1].split("3. **")[0]
    for number in (1, 3, 5):
        assert "rail" not in areas.split(f"{number}. **")[1].split(f"{number + 1}. **")[0]

    # Garmin down for the dates: no made-up weeks, and the list in hand still gives the long runs.
    client.get_activities_by_date.side_effect = RuntimeError("down")
    down = metrics._build_activity_cards(client, list(RUNS), 0)
    assert down["weekly_mileage"] == [] and down["long_efforts"]
    # No runs at all is an answer, not a failure: the empty weeks are saved.
    client.get_activities_by_date.side_effect = None
    client.get_activities_by_date.return_value = []
    assert len(metrics._build_activity_cards(client, [], 0)["weekly_mileage"]) == 12


def main():
    check_lines(check_weeks())
    check_long_efforts()
    check_prompt()
    print("Endurance evidence: finished weeks, trail volume, typed mileage and longest runs passed.")


if __name__ == "__main__":
    main()
