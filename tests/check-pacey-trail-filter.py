"""Offline checks for trail exclusion and activity pagination."""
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
    ai = shared._fetch_activities_for_ai(client, len(records), 2)
    assert len(ai) == len(expected) and all(a["type"] == "street_running" for a in ai)
    assert sum(w["run_count"] for w in shared._compute_weekly_mileage(client)) == len(expected)
    history = shared._fetch_recent_activities_with_laps(client)
    assert sorted(r["id"] for r in history) == expected
    assert all(int(c.args[0]) in expected for c in client.get_activity_split_summaries.call_args_list)

    first = [r for r in records[:60] if r["activityId"] in expected]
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
            assert found == expected
    print("Trail exclusion and cached/fresh pagination passed.")


if __name__ == "__main__":
    main()
