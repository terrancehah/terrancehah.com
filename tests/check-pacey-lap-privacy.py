"""Offline checks that saved laps stay with the account that owns them.

An activity id can arrive from the browser, so a saved lap set must only ever
be read back by the runner whose Garmin account produced it.
"""
import asyncio
import json
import os
import sys
from pathlib import Path
from unittest.mock import Mock, patch

# Force the in-memory store even if Redis credentials are in the environment.
for name in ("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "STORAGE_REDIS_REST_URL"):
    os.environ.pop(name, None)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
import importlib.util

from lib import _shared as shared

spec = importlib.util.spec_from_file_location("api_activities", Path(shared.__file__).parents[1] / "activities.py")
activities_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(activities_mod)

ROW = {"averageSpeed": 3.21, "duration": 300, "distance": 963, "averageHr": 171}
READERS = {
    "tag": "get_activity_splits",
    "laps": "get_activity_splits",
    "splits": "get_activity_split_summaries",
}


def fake_client(username):
    client = Mock()
    client.username = username
    client.get_activity_splits.return_value = {"lapDTOs": [dict(ROW), dict(ROW)]}
    client.get_activity_split_summaries.return_value = {"splitSummaries": [dict(ROW)]}
    return client


def read(client, kind, activity_id):
    """The laps one client gets for one run, through the real readers."""
    if kind == "splits":
        return shared._split_summary_rows(client, activity_id)
    if kind == "laps":
        try:
            return shared._run_laps(client, activity_id)
        except Exception:
            return []
    run = {"activityId": activity_id, "activityType": {"typeKey": "running"},
           "activityName": "Morning Run", "distance": 1500}
    return shared._with_tag_laps(client, run, 0)["lapDTOs"]


def reset():
    shared._local_sessions.clear()
    shared._lap_memo.clear()
    shared._token_email_memo.clear()


def check_other_account_gets_nothing():
    for kind, method in READERS.items():
        reset()
        owner = fake_client("a@example.com")
        assert read(owner, kind, 7)
        for cold in (False, True):
            if cold:
                shared._lap_memo.clear()
            other = fake_client("b@example.com")
            getattr(other, method).side_effect = Exception("not your activity")
            assert not read(other, kind, 7), (kind, cold)
            assert getattr(other, method).call_count == 1, (kind, cold)


def check_insight_prompt_has_no_foreign_laps():
    reset()
    shared._local_sessions["a"] = {"email": "a@example.com"}
    shared._local_sessions["b"] = {"email": "b@example.com"}
    owner = fake_client("a@example.com")
    other = fake_client("b@example.com")
    other.get_activity_splits.side_effect = Exception("not your activity")
    prompts = []

    def call_ai(*args, **kwargs):
        prompts.append(json.dumps([args, kwargs], default=str))
        return {"insight": "Coach note."}

    body = {"id": 7, "distance": 8, "duration": 40, "type": "running"}
    with patch.dict(os.environ, {"OPENAI_API_KEY": "fake"}), \
         patch.object(activities_mod, "_call_ai", side_effect=call_ai):
        for token, client in (("a", owner), ("b", other)):
            with patch.object(activities_mod, "_get_garmin_client", return_value=client):
                request = activities_mod.ActivityInsightRequest(token=token, activity=body)
                response = asyncio.run(activities_mod.activity_insight(request))
            assert response.status_code == 200
    assert len(prompts) == 2
    assert "LAPS, in order" in prompts[0]  # the owner's prompt proves the check can see laps
    assert "LAPS, in order" not in prompts[1]
    assert other.get_activity_splits.call_count == 1


def check_owner_reuses_saved_laps():
    for kind, method in READERS.items():
        reset()
        owner = fake_client("Runner@Example.com")
        first = read(owner, kind, 7)
        again = fake_client(" runner@example.com ")
        for cold in (False, True):
            if cold:
                shared._lap_memo.clear()
            assert read(again, kind, 7) == first, (kind, cold)
        assert getattr(again, method).call_count == 0, kind


def check_no_owner_saves_nothing():
    for kind, method in READERS.items():
        for username in (None, "", "   ", Mock()):
            reset()
            client = fake_client(username)
            assert read(client, kind, 7) and read(client, kind, 7)
            assert getattr(client, method).call_count == 2, (kind, username)
            assert not shared._lap_memo and not shared._local_sessions, (kind, username)


def check_old_entries_ignored():
    for kind, method in READERS.items():
        reset()
        old = f"race:laps:v1:{kind}:7"
        shared._local_sessions[old] = [{"averageSpeed": 9.99}]
        shared._lap_memo[old] = [{"averageSpeed": 9.99}]
        client = fake_client("a@example.com")
        assert read(client, kind, 7)[0]["averageSpeed"] == ROW["averageSpeed"], kind
        assert getattr(client, method).call_count == 1, kind


def main():
    check_other_account_gets_nothing()
    check_insight_prompt_has_no_foreign_laps()
    check_owner_reuses_saved_laps()
    check_no_owner_saves_nothing()
    check_old_entries_ignored()
    print("Saved laps stay with their owner: cross-account, insight prompt, reuse and v1 checks passed.")


if __name__ == "__main__":
    main()
