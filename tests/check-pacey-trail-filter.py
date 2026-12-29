"""Offline checks for trail handling and activity pagination.

Trail runs are listed (tagged Trail) but stay out of road mileage, the AI
road list and the plan history; their km ride in trail_km instead. In the
readiness prompt they count towards endurance, never towards pace.
"""
import asyncio
import json
import sys
from datetime import date
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
import activities
from lib import _shared as shared


def activity(number, kind):
    return {
        "activityId": number, "activityType": {"typeKey": kind},
        "startTimeLocal": f"{date.today()} 08:00:00", "distance": 6000,
        "averageSpeed": 3, "duration": 2000,
    }


def main():
    records = [activity(i, "trail_running" if i < 32 or i % 2 else "street_running")
               for i in range(65)]
    client = Mock()
    client.get_activities.side_effect = lambda start, count: records[start:start + count]
    client.get_activities_by_date.return_value = records
    client.get_activity_split_summaries.return_value = []
    expected = [r["activityId"] for r in records if r["activityType"]["typeKey"] == "street_running"]
    listed = [r["activityId"] for r in records]
    trail_count = len(listed) - len(expected)
    ai = shared._fetch_activities_for_ai(client, len(records), 2)
    assert len(ai) == len(expected) and all(a["type"] == "street_running" for a in ai)
    weeks = shared._compute_weekly_mileage(shared._fetch_run_window(client))
    assert sum(w["run_count"] for w in weeks) == len(expected)
    assert round(sum(w["mileage_km"] for w in weeks)) == 6 * len(expected)
    assert round(sum(w["trail_km"] for w in weeks)) == 6 * trail_count
    history = shared._fetch_recent_activities_with_laps(client)
    assert sorted(r["id"] for r in history) == expected
    assert all(int(c.args[0]) in expected for c in client.get_activity_split_summaries.call_args_list)

    slim = [shared._slim_activity(r) for r in records]
    assert all(a["run_tag"] == "Trail" for a in slim if a["type"] == "trail_running")
    trail_ai = shared._trail_runs_for_ai(slim)
    assert len(trail_ai) == trail_count and all("avg_pace_ms" not in t and "avg_pace" not in t for t in trail_ai)
    block = shared._trail_prompt_block(trail_ai)
    assert "Use these for Aerobic Endurance (distance, time on feet and heart rate)" in block
    banned = block.split("never use trail runs to judge")[1].split(".")[0]
    assert all(word in banned for word in ("pace", "speed", "lactate threshold", "running economy"))
    assert shared._trail_prompt_block([]) == ""
    assert shared._training_gain_per_km([{"type": "trail_running", "distance": 10, "elevation_gain": 500}]) is None

    first = list(records[:60])
    bundle = {"ui_source_offsets": [r["activityId"] + 1 for r in first],
              "ui_scanned_count": 60, "ui_activity_summaries": first,
              "ui_activities": [shared._slim_activity(r) for r in first],
              "classification_pace_ms": 0}
    for cached in (None, bundle):
        with patch.object(activities, "_get_garmin_client", return_value=client), \
             patch.object(activities, "_get_session", return_value={}), \
             patch.object(activities, "_get_cached_garmin_data", return_value=cached):
            offset, found = 0, []
            while offset is not None:
                response = asyncio.run(activities.activities(limit=3, offset=offset))
                page = json.loads(response.body)
                found.extend(r["id"] for r in page["activities"])
                next_offset = page["next_offset"]
                assert next_offset is None or next_offset > offset
                offset = next_offset
            assert found == listed
    print("Trail listing, road-only mileage/AI and cached/fresh pagination passed.")


if __name__ == "__main__":
    main()
