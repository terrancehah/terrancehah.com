"""Offline check: deleting an account's data removes all of it and nothing else.

Run: python tests/check-pacey-delete-data.py
"""
import importlib.util
import inspect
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

    def set(self, key, value, ex=None, xx=False):
        if xx and key not in self.data:
            return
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
    def hset(self, key, field=None, value=None, values=None):
        self.data.setdefault(key, {}).update(values or {field: value})

    def hmget(self, key, *fields):
        return [self.data.get(key, {}).get(f) for f in fields]

    def hlen(self, key):
        return len(self.data.get(key, {}))

    def hget(self, key, field):
        return self.data.get(key, {}).get(field)

    def hgetall(self, key):
        return self.data.get(key, {})


def put(key, value="x"):
    if shared._redis:
        shared._redis.set(key, json.dumps(value))
    else:
        shared._local_sessions[key] = value


def stored():
    data = shared._redis.data if shared._redis else shared._local_sessions
    # Hashes are copied too, so a later write shows up against an earlier look.
    return {k: dict(v) if isinstance(v, dict) else v for k, v in data.items()}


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
    put(f"{shared.COACH_CHAT_PREFIX}{email}")  # older formats
    put(f"race:ai-cache:{email}")
    put(f"race:ai-cache:v2:{lower}")
    put(f"race:fitness:{email}")
    put(f"{shared.GARMIN_CACHE_PREFIX}token:{token}")
    return set(stored()) - before


def reset(redis):
    shared._redis = redis
    shared._local_sessions.clear()
    shared._lap_memo.clear()
    shared._token_email_memo.clear()
    shared._deleted_accounts.clear()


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
        assert not shared._recently_deleted("a@x.com"), failing
        shared._save_persistent_coach_prefs("a@x.com", {"intensity": "hard"})
        assert shared._get_persistent_coach_prefs("a@x.com") == {"intensity": "hard"}, failing
    shared._redis.failing = None
    assert client.delete("/?all=1&token=mine").status_code == 200
    assert not [k for k in stored() if "a@x.com" in k or k.startswith(shared.SESSION_PREFIX)]


def lap_owner(email):
    owner = Mock()
    owner.username = email
    return owner


# Every function that writes data under an account's email, called for `email`.
WRITERS = {
    "_cache_garmin_data": lambda email: shared._cache_garmin_data("old", {"activities": []}, email),
    "_save_laps": lambda email: shared._save_laps(lap_owner(email), "laps", 1, []),
    "_save_persistent_race_goal": lambda email: shared._save_persistent_race_goal(email, {"purpose": "10K"}),
    "_save_race_history": lambda email: shared._save_race_history(email, [{"purpose": "5K"}]),
    "_save_activity_insight": lambda email: shared._save_activity_insight(email, 1, "note"),
    "_save_persistent_ai_cache": lambda email: shared._save_persistent_ai_cache(email, {"overall": {}}),
    "_save_fitness_snapshot": lambda email: shared._save_fitness_snapshot(email, [{"start_time": "2030-01-01"}], []),
    "_save_persistent_course": lambda email: shared._save_persistent_course(email, {"aiSummary": {}}),
    "_save_course_insight": lambda email: shared._save_course_insight(email, "hilly", "f"),
    "_save_persistent_coach_cache": lambda email: shared._save_persistent_coach_cache(email, {"plan": {}}),
    "_save_coach_chunk": lambda email: shared._save_coach_chunk(email, "0123456789abcdef", "2030-01-07", []),
    "_save_persistent_coach_prefs": lambda email: shared._save_persistent_coach_prefs(email, {"intensity": "easy"}),
    "_save_coach_zh": lambda email: shared._save_coach_zh(email, {"Run.": "跑。"}),
    "_save_persistent_plan_syncs": lambda email: shared._save_persistent_plan_syncs(email, {"2030-01-07": {}}),
}


def check_writer_table_is_complete():
    """A new writer in _shared.py must be guarded and added to WRITERS."""
    writes = re.compile(r"_redis\.h?set\(|_local_sessions(\[[^\]]*\] = |\.setdefault\()")
    found = {name for name, value in vars(shared).items()
             if inspect.isfunction(value) and value.__module__ == shared.__name__
             and writes.search(inspect.getsource(value))}
    # Sessions are written under their token and have their own guard (xx).
    assert found - {"_save_session", "_update_session"} == set(WRITERS), found ^ set(WRITERS)


def account_keys():
    keys = [k for k in stored() if "a@x.com" in k.lower()]
    keys += [k for k in shared._lap_memo if "a@x.com" in k]
    return keys + [k for k in stored() if k.startswith(f"{shared.GARMIN_CACHE_PREFIX}token:")]


def check_late_writes(make_redis):
    """A request still running after the deletion saves nothing."""
    reset(make_redis())
    seed("A@x.com", "mine")
    assert client.delete("/?all=1&token=mine").status_code == 200
    for email in ("A@x.com", "a@x.com", " a@X.com "):
        for name, write in WRITERS.items():
            write(email)
            assert not account_keys(), (name, email, account_keys())
    # Without an email, the runner is found from the token they signed in with.
    shared._token_email_memo["mine"] = "A@x.com"
    shared._cache_garmin_data("mine", {"activities": []})
    assert not account_keys(), account_keys()
    for name, write in WRITERS.items():
        before = stored()
        write("other@x.com")
        assert stored() != before, name
    # Signing in again lifts the block.
    shared._save_session("again", {"email": "a@x.com"})
    for name, write in WRITERS.items():
        before = stored()
        write("a@x.com")
        assert stored() != before, name
    # Re-saving an old session is not a sign-in, and the block runs out.
    assert client.delete("/?all=1&token=again").status_code == 200
    shared._save_session("again", {"email": "a@x.com"}, only_existing=True)
    assert shared._recently_deleted("a@x.com")
    with patch.object(shared.time, "monotonic", return_value=shared.time.monotonic() + shared.DELETED_MARK_TTL + 1):
        assert not shared._recently_deleted("a@x.com")
    assert not shared._deleted_accounts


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
        check_late_writes(make_redis)
    check_failure_keeps_session()
    check_no_store_is_missed()
    check_writer_table_is_complete()
    reset(None)
    print("Account deletion: every store, lookalike and glob addresses, logout and failure checks passed.")


if __name__ == "__main__":
    main()
