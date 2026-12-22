"""Offline checks for Pacey's saved Garmin data (no Redis, no network).

/metrics serves the runner's saved bundle while Garmin shows no new sync,
rebuilds when the watch upload time or the newest activity changes, shares
the bundle across logins of the same runner, and never re-downloads a
finished run's laps.
"""
import asyncio
import json
import os
import sys
from datetime import date
from pathlib import Path
from unittest.mock import Mock, patch

# Force the in-memory store even if Redis credentials are in the environment.
for name in ("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "STORAGE_REDIS_REST_URL"):
    os.environ.pop(name, None)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
import importlib.util

from lib import _shared as shared

spec = importlib.util.spec_from_file_location("api_metrics", Path(shared.__file__).parents[1] / "metrics.py")
metrics_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(metrics_mod)
spec = importlib.util.spec_from_file_location("api_activities", Path(shared.__file__).parents[1] / "activities.py")
activities_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(activities_mod)


def run(number, name="Morning Run"):
    # A short run always asks the classifier for its laps (_needs_tag_laps).
    return {
        "activityId": number, "activityName": name,
        "activityType": {"typeKey": "running"},
        "startTimeLocal": f"{date.today()} 07:00:00", "distance": 1500,
        "duration": 600, "averageSpeed": 2.5,
    }


def fake_client(state):
    client = Mock()
    client.username = "runner@example.com"
    client.get_device_last_used.side_effect = lambda: {"lastUsedDeviceUploadTime": state["upload_ms"]}
    client.get_activities.side_effect = lambda start, count: state["runs"][start:start + count]
    client.get_activities_by_date.side_effect = lambda a, b: state["runs"]
    client.get_activity_splits.return_value = {"lapDTOs": [{"averageSpeed": 2.5, "duration": 600}]}
    client.get_activity_split_summaries.return_value = {"splitSummaries": []}
    client.get_max_metrics.return_value = [{"generic": {"vo2MaxValue": 52}}]
    for name in ("get_fitnessage_data", "get_training_readiness", "get_hrv_data", "get_body_battery",
                 "get_sleep_data", "get_all_day_stress", "get_user_summary", "get_hrv_range",
                 "get_rhr_day", "get_sleep_daily", "get_endurance_score", "get_lactate_threshold"):
        getattr(client, name).return_value = {}
    return client


def call_metrics(client, token):
    with patch.object(metrics_mod, "_get_garmin_client", return_value=client):
        response = asyncio.run(metrics_mod.metrics(token=token))
    return json.loads(response.body)["metrics"]


def main():
    shared._local_sessions.clear()
    shared._lap_memo.clear()
    shared._token_email_memo.clear()
    shared._local_sessions["phone"] = {"email": "Runner@Example.com", "device_name": "Phone"}
    shared._local_sessions["laptop"] = {"email": "runner@example.com", "device_name": "Laptop"}

    state = {"upload_ms": 1_765_000_000_000, "runs": [run(3), run(2), run(1)]}
    client = fake_client(state)

    first = call_metrics(client, "phone")
    assert first["source"] == "garmin" and first["vo2max"] == 52
    assert client.get_activity_splits.call_count == 3  # every run's laps once

    # Same runner, other device, nothing new on Garmin: served from the saved
    # bundle without the vitals scans or any lap download.
    client.get_max_metrics.reset_mock()
    second = call_metrics(client, "laptop")
    assert second["source"] == "saved" and second["vo2max"] == 52
    assert second["device_name"] == "Laptop"
    assert client.get_max_metrics.call_count == 0
    assert client.get_activity_splits.call_count == 3

    # The bundle the readers use is the same one on both devices.
    assert shared._get_cached_garmin_data("phone") is not None
    assert shared._get_cached_garmin_data("phone") == shared._get_cached_garmin_data("laptop")
    with patch.object(activities_mod, "_get_session", return_value={}):
        page = json.loads(asyncio.run(activities_mod.activities(token="laptop", limit=5)).body)
    assert [a["id"] for a in page["activities"]] == [3, 2, 1]

    # A new run arrives: rebuild, and only the new run's laps are downloaded.
    state["runs"].insert(0, run(4))
    third = call_metrics(client, "phone")
    assert third["source"] == "garmin"
    assert client.get_max_metrics.call_count > 0
    assert client.get_activity_splits.call_count == 4

    # The watch syncs without a new activity (e.g. overnight HRV): rebuild.
    state["upload_ms"] += 3_600_000
    assert call_metrics(client, "phone")["source"] == "garmin"
    assert call_metrics(client, "phone")["source"] == "saved"

    # Laps survive a cold instance: drop the process memo, they come from the store.
    shared._lap_memo.clear()
    with patch.object(metrics_mod, "_get_garmin_client", return_value=client):
        asyncio.run(metrics_mod.metrics(token="phone", refresh="1"))
    assert client.get_activity_splits.call_count == 4

    # When Garmin cannot answer the light check, the saved bundle is not trusted.
    client.get_device_last_used.side_effect = Exception("down")
    client.get_activities.side_effect = Exception("down")
    assert call_metrics(client, "phone")["source"] == "garmin"

    print("Saved Garmin bundle, sync check, cross-device sharing and saved laps passed.")


if __name__ == "__main__":
    main()
