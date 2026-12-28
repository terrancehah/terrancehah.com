"""Offline checks for rate limits, size caps, header tokens and error text.

Run: python tests/check-pacey-limits.py
"""
import asyncio
import contextlib
import importlib.util
import io
import json
import os
import sys
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import Mock, patch

# The check must never reach a real Redis or OpenAI.
for name in ("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "STORAGE_REDIS_REST_URL",
             "PACEY_AI_ACCOUNT_DAILY_LIMIT", "PACEY_AI_DAILY_LIMIT", "RACE_GOAL_OPENAI_API_KEY"):
    os.environ.pop(name, None)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
from fastapi.testclient import TestClient

from lib import _shared as shared


def load(name):
    spec = importlib.util.spec_from_file_location(
        f"api_{name.replace('-', '_')}", Path(shared.__file__).parents[1] / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


auth = load("garmin-auth")
activities = load("activities")
radar = load("ai-radar")
coach = load("coach-plan")
metrics = load("metrics")
onboarding = load("onboarding")
sessions = load("check-session")

SECRET = "SECRET-internal-detail"
ai_calls = []


class FakeOpenAI:
    reply = {"insight": "ok", "days": [{"workout": None}]}

    def __init__(self, **kwargs):
        self.chat = self
        self.completions = self

    async def create(self, **kwargs):
        ai_calls.append(kwargs)
        message = Mock(content=json.dumps(self.reply))
        return Mock(choices=[Mock(message=message)])


shared.AsyncOpenAI = radar.AsyncOpenAI = FakeOpenAI


def reset():
    shared._redis = None
    shared._local_sessions.clear()
    shared._local_limits.clear()
    shared._lap_memo.clear()
    shared._token_email_memo.clear()
    auth._MFA_PENDING.clear()
    ai_calls.clear()
    os.environ.pop("PACEY_AI_ACCOUNT_DAILY_LIMIT", None)
    os.environ.pop("PACEY_AI_DAILY_LIMIT", None)


def login(token, email, goal=None):
    shared._local_sessions[token] = {"email": email, "race_goal": goal}


def future_goal():
    return {"purpose": "Marathon", "time_target": "4:00:00",
            "race_date": (date.today() + timedelta(days=60)).isoformat()}


def assert_limited(response):
    assert response.status_code == 429, (response.status_code, response.text)
    body = response.json()
    assert body["rate_limited"] is True and body["error"].endswith(".")
    assert int(response.headers["retry-after"]) > 0


def check_counter_and_redis_failure():
    reset()
    with patch.object(shared.time, "time", return_value=900_000):
        assert [bool(shared._over_limit("k", 3, 900)) for _ in range(4)] == [False, False, False, True]
    with patch.object(shared.time, "time", return_value=900_900):
        assert not shared._over_limit("k", 3, 900)  # the next window
        assert len(shared._local_limits) == 1  # the old one was dropped
    broken = Mock()
    broken.incr.side_effect = RuntimeError("down")
    shared._redis = broken
    shared._local_limits.clear()
    with contextlib.redirect_stderr(io.StringIO()):  # each failure is logged
        # Redis down: the first call is allowed and the limit still holds.
        assert [bool(shared._over_limit("k", 3, 900)) for _ in range(4)] == [False, False, False, True]
    shared._redis = None


def check_sign_in_limits():
    reset()
    garmin = Mock(side_effect=auth.GarminConnectTooManyRequestsError("x"))
    client = TestClient(auth.app)

    def sign_in(email, ip):
        return client.post("/", json={"email": email, "password": "test"}, headers={"x-real-ip": ip})

    with patch.object(auth, "Garmin", garmin):
        # Same address and email: 8 reach Garmin, the 9th does not.
        for _ in range(8):
            assert "rate_limited" not in sign_in("a@x.com", "1.1.1.1").json()
        assert_limited(sign_in("A@x.com", "1.1.1.1"))
        assert garmin.call_count == 8
        # Same address, any email: 20.
        shared._local_limits.clear()
        for i in range(20):
            assert "rate_limited" not in sign_in(f"{i}@x.com", "2.2.2.2").json()
        assert_limited(sign_in("z@x.com", "2.2.2.2"))
        # Same email, any address: 40.
        shared._local_limits.clear()
        for i in range(40):
            assert "rate_limited" not in sign_in("v@x.com", f"10.0.0.{i}").json()
        assert_limited(sign_in("v@x.com", "10.0.1.1"))
    keys = " ".join(shared._local_limits)
    assert "v@x.com" not in keys and "10.0.0" not in keys
    # x-forwarded-for's first entry stands in for x-real-ip.
    request = Mock(headers={"x-forwarded-for": "3.3.3.3, 4.4.4.4"})
    assert auth._client_ip(request) == "3.3.3.3"


def check_two_factor_codes():
    reset()
    pending = Mock()
    pending.resume_login.side_effect = auth.GarminConnectAuthenticationError("MFA verification failed")
    token = auth._stash_mfa_client(pending, "a@x.com")
    client = TestClient(auth.app)

    def code(ip="1.1.1.1", mfa=token):
        return client.post("/", json={"mfa_token": mfa, "mfa_code": "000000"}, headers={"x-real-ip": ip})

    for _ in range(4):
        assert code().json()["mfa_required"]
    assert code().json()["mfa_expired"] and token not in auth._MFA_PENDING
    assert code().json()["mfa_expired"] and pending.resume_login.call_count == 5
    # The code step counts against the address too (6 used).
    for _ in range(14):
        assert code(mfa="none").status_code == 409
    assert_limited(code(mfa="none"))


def check_ai_caps():
    reset()
    os.environ["OPENAI_API_KEY"] = "test"
    os.environ["PACEY_AI_ACCOUNT_DAILY_LIMIT"] = "2"

    def ask(account, prompt="hi"):
        return asyncio.run(shared._call_ai(prompt, "test", account))

    def refused(account):
        try:
            ask(account)
        except shared.RateLimitExceeded:
            return True
        return False

    assert not refused("a@x.com") and not refused("A@x.com") and refused("a@x.com")
    assert not refused("b@x.com")
    assert len(ai_calls) == 3
    os.environ["PACEY_AI_DAILY_LIMIT"] = "3"
    shared._local_limits.clear()
    assert not refused("c") and not refused("d") and not refused("e") and refused("f")
    # An absurd prompt is refused without counting.
    shared._local_limits.clear()
    try:
        ask("a", "x" * (shared.AI_PROMPT_MAX_CHARS + 1))
        raise AssertionError("accepted")
    except ValueError:
        pass
    assert not shared._local_limits


def check_ai_routes():
    """429 (never 500) from each route, cached answers free, saved data kept."""
    reset()
    os.environ["OPENAI_API_KEY"] = "test"
    os.environ["PACEY_AI_ACCOUNT_DAILY_LIMIT"] = "1"
    login("t", "a@x.com", future_goal())
    shared._cache_garmin_data("t", {"ui_activities": [{"start_time": date.today().isoformat(),
                                                       "type": "running", "distance": 5}],
                                    "activities": []}, "a@x.com")
    plan = TestClient(coach.app)
    weeks = coach._split_windows(date.today(), date.today() + timedelta(days=60))

    def week(i):
        return plan.post("/", json={"token": "t", "week_start": weeks[i][0].isoformat()})

    assert week(0).status_code == 200 and len(ai_calls) == 1
    saved = json.dumps(shared._get_persistent_coach_cache("a@x.com"), sort_keys=True)
    assert_limited(week(1))
    assert json.dumps(shared._get_persistent_coach_cache("a@x.com"), sort_keys=True) == saved
    assert week(0).status_code == 200 and len(ai_calls) == 1  # the stored week is free

    for body in ({"action": "insight", "workout": {"type": "Easy"}},
                 {"action": "insight", "kind": "plan"},
                 {"action": "course-insight", "course": {"aiSummary": {"distance_km": 42}}},
                 {"action": "race-recap", "race_result": {"duration_min": 240}}):
        assert_limited(plan.post("/", json=dict(body, token="t")))

    shared._save_persistent_ai_cache("a@x.com", {"overall": {"verdict": "kept"}}, "2000-01-01")
    assert_limited(TestClient(radar.app).get("/?force=1&token=t"))
    assert shared._get_persistent_ai_cache("a@x.com")["data"]["overall"]["verdict"] == "kept"

    insight = TestClient(activities.app)
    body = {"token": "t", "activity": {"id": 1, "name": "Run"}}
    with patch.object(activities, "_get_garmin_client", side_effect=Exception("offline")):
        assert_limited(insight.post("/", json=body))
        shared._save_activity_insight("a@x.com", 1, "cached note", context_kind="training")
        assert insight.post("/", json=body).json() == {"insight": "cached note", "cached": True}
    assert len(ai_calls) == 1
    # The optional onboarding prose just goes missing.
    response = TestClient(onboarding.app).get("/?explain=true&token=t")
    assert response.status_code == 200 and response.json()["explanation_status"] == "unavailable"


def check_header_token():
    reset()
    login("good", "a@x.com")
    client = TestClient(sessions.app)
    header = {"Authorization": "Bearer good"}
    assert client.get("/", headers=header).json()["valid"] is True
    assert client.get("/?token=good").json()["valid"] is True
    assert client.get("/?token=stale", headers=header).json()["valid"] is True
    assert client.get("/?token=good", headers={"Authorization": "Bearer stale"}).json()["valid"] is False
    assert client.delete("/", headers=header).status_code == 200
    assert "good" not in shared._local_sessions
    login("good", "a@x.com")
    assert client.delete("/?token=good").status_code == 200 and not shared._local_sessions


def check_body_cap():
    reset()
    client = TestClient(sessions.app)
    big = TestClient(coach.app)
    over = b"x" * (shared.MAX_BODY_BYTES + 1)
    response = big.post("/", content=over, headers={"Origin": "https://terrancehah.com"})
    assert response.status_code == 413 and response.headers["access-control-allow-origin"]
    chunks = (over[i:i + 65536] for i in range(0, len(over), 65536))  # no Content-Length
    assert big.post("/", content=chunks).status_code == 413
    assert client.request("DELETE", "/", content=over).status_code == 413
    # A large course record still saves whole.
    login("t", "a@x.com", future_goal())
    course = {"route": {"d": "M1 1 " * 20_000}, "meta": {"name": "n" * 500}, "aiSummary": {}}
    assert big.post("/", json={"token": "t", "action": "course", "course": course}).status_code == 200
    stored = shared._get_persistent_course("a@x.com")
    assert stored["route"] == course["route"] and len(stored["meta"]["name"]) == 200


def check_text_caps():
    reset()
    login("t", "a@x.com")
    form = {"token": "t", "race_name": "n" * 500, "purpose": "p" * 500, "age": "9" * 500}
    goal = TestClient(onboarding.app).post("/", data=form).json()["goal"]
    assert (len(goal["race_name"]), len(goal["purpose"]), len(goal["age"])) == (120, 60, 60)


def check_clamps_and_logout():
    reset()
    login("t", "a@x.com")
    garmin = Mock()
    garmin.get_activities.return_value = []
    garmin.get_activities_by_date.return_value = []
    client = TestClient(activities.app)
    with patch.object(activities, "_get_garmin_client", return_value=garmin):
        for query, expected in (("limit=999&offset=5", (5, 150)), ("limit=0&offset=-3", (0, 30)),
                                ("limit=20&offset=20", (20, 60))):
            assert client.get(f"/?token=t&{query}").status_code == 200
            assert garmin.get_activities.call_args.args == expected, query
        for weeks, expected in ((999999, 52), (-4, 1), (12, 12)):
            response = client.get(f"/?token=t&mode=mileage&weeks={weeks}")
            assert len(response.json()["weeks"]) == expected
    # A warm memo and saved data must not serve a logged-out token.
    shared._cache_garmin_data("t", {"weekly_mileage": [{"mileage_km": 1}]}, "a@x.com")
    assert client.get("/?token=t&mode=mileage").status_code == 200
    assert shared._token_email_memo
    shared._delete_session("t")
    assert not shared._token_email_memo
    shared._token_email_memo["t"] = "a@x.com"  # another instance's memo
    assert client.get("/?token=t&mode=mileage").status_code == 401
    assert client.get("/?token=t").status_code == 401


def check_late_saves_stay_deleted():
    """A request still running at logout must not bring the session back."""
    reset()

    class Store(dict):
        def __bool__(self):  # an empty store is still a configured Redis
            return True

        def set(self, key, value, ex=None, xx=False):
            if xx and key not in self:
                return None
            self[key] = value

        def expire(self, key, ttl):
            pass

        def delete(self, key):
            self.pop(key, None)

    session = {"email": "a@x.com", "tokens": "old"}
    key = f"{shared.SESSION_PREFIX}t"
    for redis in (Store(), None):
        shared._redis = redis
        store = redis if redis is not None else shared._local_sessions

        def read_then_log_out(token):
            sess = dict(session)
            shared._delete_session(token)
            return sess

        with patch.object(shared, "_get_session", read_then_log_out):
            shared._save_session("t", session)
            shared._update_session("t", {"display_name": "A"})
            assert key not in store and "t" not in store
            shared._save_session("t", session)
            garmin = Mock()
            garmin.return_value.client.dumps.return_value = "new"
            with patch.object(shared, "Garmin", garmin):
                shared._get_garmin_client("t")
            assert key not in store and "t" not in store
        # A live session is still updated.
        shared._save_session("t", session)
        with patch.object(shared, "_get_session", return_value=dict(session)):
            shared._update_session("t", {"display_name": "A"})
        saved = json.loads(redis[key]) if redis is not None else shared._local_sessions["t"]
        assert saved["display_name"] == "A"
    shared._redis = None


def check_error_text():
    reset()
    login("t", "a@x.com", future_goal())
    garmin = Mock()
    garmin.get_activities.side_effect = RuntimeError(SECRET)
    garmin.get_activities_by_date.side_effect = RuntimeError(SECRET)
    garmin.upload_running_workout.side_effect = RuntimeError(SECRET)
    client = TestClient(activities.app)
    with patch.object(activities, "_get_garmin_client", return_value=garmin), \
         patch.object(radar, "_get_garmin_client", return_value=garmin), \
         patch.dict(os.environ, {"OPENAI_API_KEY": "test"}):
        for response in (client.get("/?token=t"), client.get("/?token=t&mode=mileage"),
                         TestClient(radar.app).get("/?token=t")):
            assert response.status_code == 502 and SECRET not in response.text, response.text
    plan = TestClient(coach.app)
    with patch.object(coach, "_get_garmin_client", return_value=garmin), \
         patch.object(coach, "_compile_workout", side_effect=RuntimeError(SECRET)):
        day = {"date": date.today().isoformat(), "workout": {"type": "Easy"}}
        response = plan.post("/", json={"token": "t", "action": "schedule", "days": [day]})
        assert response.json()["errors"] and SECRET not in response.text
        response = plan.post("/", json={"token": "t", "action": "compile", "workout": {"type": "Easy"}})
        assert response.status_code == 500 and SECRET not in response.text
    # Anything unhandled.
    with patch.object(sessions, "_session_exists", side_effect=RuntimeError(SECRET)):
        response = TestClient(sessions.app, raise_server_exceptions=False).get("/?token=t")
        assert response.status_code == 500 and SECRET not in response.text and response.json()["error"]


def check_forced_refresh():
    reset()
    login("t", "a@x.com")
    shared._cache_garmin_data("t", {"metrics_card": {"marker": "saved"}}, "a@x.com")
    rebuilt = []
    with patch.object(metrics, "_get_garmin_client", return_value=Mock()), \
         patch.object(metrics, "_garmin_last_sync", return_value=None), \
         patch.object(metrics, "_garmin_sync_fingerprint", return_value=None), \
         patch.object(metrics, "_fetch_vitals", side_effect=lambda *a: rebuilt.append(1) or {}), \
         patch.object(metrics, "_cache_garmin_data"), \
         patch.object(metrics, "_build_ai_payload", side_effect=Exception("offline")):
        client = TestClient(metrics.app)
        for _ in range(30):
            assert client.get("/?token=t&refresh=1").json()["metrics"]["source"] == "garmin"
        assert client.get("/?token=t&refresh=1").json()["metrics"]["source"] == "saved"
    assert len(rebuilt) == 30


def main():
    check_counter_and_redis_failure()
    check_sign_in_limits()
    check_two_factor_codes()
    check_ai_caps()
    check_ai_routes()
    check_header_token()
    check_body_cap()
    check_text_caps()
    check_clamps_and_logout()
    check_late_saves_stay_deleted()
    check_error_text()
    check_forced_refresh()
    reset()
    print("Sign-in, two-factor, AI and refresh limits, size caps, header token, logout and error text passed.")


if __name__ == "__main__":
    main()
