"""Offline check: deleting an account's data removes all of it and nothing else.

Run: python tests/check-pacey-delete-data.py
"""
import importlib.util
import json
import os
import re
import sys
from pathlib import Path
from unittest.mock import Mock, patch

# The check must never reach a real Redis.
for name in ("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "STORAGE_REDIS_REST_URL"):
    os.environ.pop(name, None)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
from fastapi.testclient import TestClient

from lib import _shared as shared

spec = importlib.util.spec_from_file_location("api_check_session", Path(shared.__file__).parents[1] / "check-session.py")
session_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(session_mod)
client = TestClient(session_mod.app)


def glob_regex(pattern):
    """Redis MATCH syntax, backslash escapes included."""
    out, i = "", 0
    while i < len(pattern):
        c = pattern[i]
        if c == "\\":
            i += 1
            out += re.escape(pattern[i])
        elif c == "*":
            out += ".*"
        elif c == "?":
            out += "."
        elif c == "[":
            end = pattern.index("]", i)
            out += "[" + pattern[i + 1:end] + "]"
            i = end
        else:
            out += re.escape(c)
        i += 1
    return out


class FakeRedis:
    def __init__(self):
        self.data, self.failing, self._scan = {}, None, []

    def get(self, key):
        return self.data.get(key)

    def set(self, key, value, ex=None):
        self.data[key] = value

    def delete(self, key):
        if self.failing and key.startswith(self.failing):
            raise RuntimeError("redis down")
        self.data.pop(key, None)

    def scan(self, cursor, match="*", count=None):
        if cursor == 0:
            self._scan = [k for k in self.data if re.fullmatch(glob_regex(match), k, re.S)]
        page = self._scan[cursor:cursor + 2]  # tiny pages exercise the cursor loop
        return (cursor + 2 if cursor + 2 < len(self._scan) else 0), page

    def mget(self, *keys):
        return [self.data.get(k) for k in keys]

    def incr(self, key):
        self.data[key] = int(self.data.get(key, 0)) + 1
        return self.data[key]

    def expire(self, key, seconds):
        return True

    def exists(self, key):
        return int(key in self.data)

    # Hashes, for the activity insight and coach chunk stores.
    def hset(self, key, field, value):
        self.data.setdefault(key, {})[field] = value

    def hget(self, key, field):
        return self.data.get(key, {}).get(field)

    def hgetall(self, key):
        return self.data.get(key, {})

    # Lists, for the coach chat.
    def rpush(self, key, *values):
        self.data[key] = [*self.data.get(key, []), *values]

    def ltrim(self, key, start, stop):
        self.data[key] = self.data[key][start:]


def put(key, value="x"):
    if shared._redis:
        shared._redis.set(key, json.dumps(value))
    else:
        shared._local_sessions[key] = value


def stored():
    return dict(shared._redis.data if shared._redis else shared._local_sessions)


def seed(email, token):
    """One entry in every store, through the real writers where there is one."""
    before = set(stored())
    lower = email.lower()
    shared._save_session(token, {"email": email, "race_goal": None})
    shared._save_persistent_race_goal(email, {"purpose": "10K"})
    shared._save_race_history(email, [{"purpose": "5K"}])
    shared._save_activity_insight(email, 1, "note")
    shared._save_persistent_ai_cache(email, {"overall": {}})
    shared._save_persistent_coach_cache(email, {"plan": {}})
    shared._save_coach_chunk(email, "0123456789abcdef", "2030-01-07", [])
    shared._save_persistent_coach_prefs(email, {"intensity": "easy"})
    shared._save_fitness_snapshot(email, [{"start_time": "2030-01-01"}], [])
    shared._save_persistent_course(email, {"aiSummary": {}})
    shared._save_course_insight(email, "hilly", "f")
    shared._save_persistent_plan_syncs(email, {"2030-01-07": {}})
    shared._cache_garmin_data(token, {"activities": []}, email)
    owner = Mock()
    owner.username = email
    shared._save_laps(owner, "tag", 1, [])
    shared._save_laps(owner, "splits", "2:odd", [])
    shared._save_laps(owner, "laps", 1, [])
    shared._add_coach_chat(email, [{"role": "runner", "text": "hello"}])
    put(f"race:ai-cache:{email}")  # older formats
    put(f"race:ai-cache:v2:{lower}")
    put(f"race:fitness:{email}")
    put(f"{shared.GARMIN_CACHE_PREFIX}token:{token}")
    return set(stored()) - before


def reset(redis):
    shared._redis = redis
    shared._local_sessions.clear()
    shared._lap_memo.clear()
    shared._token_email_memo.clear()


# (deleted account, accounts that must survive)
CASES = [
    ("Runner@Example.com", ["other@example.com"]),
    ("a@x.com", ["aa@x.com", "a@x.com.au", "ba@x.com"]),
    ("a*@x.com", ["ab@x.com", "abc@x.com"]),
    ("a?c@x.com", ["abc@x.com"]),
    ("a[bc]@x.com", ["ab@x.com", "ac@x.com"]),
    ("a\\b@x.com", ["ab@x.com"]),
]


def check_every_store(make_redis):
    for target, others in CASES:
        reset(make_redis())
        mine = seed(target, "mine") | seed(target, "mine-phone")
        if target != target.lower():
            # Another device typed the address in lower case.
            mine |= seed(target.lower(), "mine-lower")
        theirs = set()
        for i, other in enumerate(others):
            theirs |= seed(other, f"theirs-{i}")
        put("race:limit:kept")
        before = stored()
        assert theirs and not (mine & theirs)

        response = client.delete("/?all=1", headers={"Authorization": "Bearer mine"})
        assert response.status_code == 200 and response.json()["deleted"] is True, response.text
        left = stored()
        assert not (mine & set(left)), (target, sorted(mine & set(left)))
        for key in theirs | {"race:limit:kept"}:
            assert left[key] == before[key], (target, key)
        assert not any(k.startswith(f"{shared.LAP_CACHE_PREFIX}{target.lower()}:") for k in shared._lap_memo)
        # The token is gone, so a second attempt is refused.
        assert client.delete("/?all=1&token=mine").status_code == 401


def check_plain_logout_and_bad_session(make_redis):
    reset(make_redis())
    keys = seed("a@x.com", "mine") | seed("a@x.com", "mine-phone")
    assert client.delete("/?all=1&token=nope").status_code == 401
    assert client.delete("/?all=1").status_code == 401
    assert keys <= set(stored())
    assert client.delete("/", headers={"Authorization": "Bearer mine"}).json() == {"message": "Logged out."}
    session_key = f"{shared.SESSION_PREFIX}mine" if shared._redis else "mine"
    assert keys - set(stored()) == {session_key}


def check_failure_keeps_session():
    reset(FakeRedis())
    seed("a@x.com", "mine")
    seed("a@x.com", "mine-phone")
    for failing in (shared.RACE_GOAL_PREFIX, f"{shared.SESSION_PREFIX}mine-phone"):
        shared._redis.failing = failing
        response = client.delete("/?all=1&token=mine")
        assert response.status_code == 500 and "redis" not in response.text, response.text
        assert shared._session_exists("mine"), failing
    shared._redis.failing = None
    assert client.delete("/?all=1&token=mine").status_code == 200
    assert not [k for k in stored() if "a@x.com" in k or k.startswith(shared.SESSION_PREFIX)]


def check_no_store_is_missed():
    """A new race: prefix in _shared.py must be added to the deletion."""
    covered = set(shared._ACCOUNT_KEY_PREFIXES) | {
        shared.COACH_CHUNK_PREFIX, shared.LAP_CACHE_PREFIX, shared.SESSION_PREFIX,
        shared.RATE_LIMIT_PREFIX, f"{shared.GARMIN_CACHE_PREFIX}runner:"}
    for name, value in vars(shared).items():
        if name.endswith("_PREFIX") and str(value).startswith("race:"):
            assert any(c.startswith(value) for c in covered), name


def main():
    for make_redis in (lambda: None, FakeRedis):
        check_every_store(make_redis)
        check_plain_logout_and_bad_session(make_redis)
    check_failure_keeps_session()
    check_no_store_is_missed()
    reset(None)
    print("Account deletion: every store, lookalike and glob addresses, logout and failure checks passed.")


if __name__ == "__main__":
    main()
