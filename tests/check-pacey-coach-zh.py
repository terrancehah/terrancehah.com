"""Offline check: the coach's sentences in Chinese (coach-plan, action "translate").

A session is needed, batches are capped, only sentences without saved Chinese
reach the model, an answer with the wrong numbers is dropped, deleting an
account removes the saved Chinese, and the saved English is never touched.

Run: python tests/check-pacey-coach-zh.py
"""
import copy
import importlib.util
import io
import json
import os
import sys
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

# The check must never reach a real Redis.
for name in ("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "STORAGE_REDIS_REST_URL"):
    os.environ.pop(name, None)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
from fastapi.testclient import TestClient

from lib import _shared as shared

os.environ["OPENAI_API_KEY"] = "test"
os.environ.pop("RACE_GOAL_OPENAI_API_KEY", None)

spec = importlib.util.spec_from_file_location("api_coach_plan", Path(shared.__file__).parents[1] / "coach-plan.py")
coach = importlib.util.module_from_spec(spec)
spec.loader.exec_module(coach)
client = TestClient(coach.app)

EMAIL = "a@example.com"
EASY = "Keep this one easy, 8 km at 6:10/km."
EASY_ZH = "这次轻松跑，8 公里，配速 6:10。"
LONG = "Your long runs are the biggest gap."
LONG_ZH = "长距离是最大短板。"
ANSWERS = {EASY: EASY_ZH, LONG: LONG_ZH}


class HashRedis:
    """The Redis calls this feature makes, over plain dicts."""

    def __init__(self):
        self.data, self.ttl = {}, {}

    def get(self, key):
        return self.data.get(key)

    def set(self, key, value, ex=None, xx=False):
        if xx and key not in self.data:
            return
        self.data[key] = value

    def exists(self, key):
        return int(key in self.data)

    def delete(self, key):
        self.data.pop(key, None)

    def expire(self, key, seconds):
        self.ttl[key] = seconds

    def incr(self, key):
        self.data[key] = int(self.data.get(key, 0)) + 1
        return self.data[key]

    def scan(self, cursor, match="*", count=None):
        return 0, list(self.data)

    def mget(self, *keys):
        return [self.data.get(k) for k in keys]

    def hlen(self, key):
        return len(self.data.get(key, {}))

    def hmget(self, key, *fields):
        return [self.data.get(key, {}).get(f) for f in fields]

    def hset(self, key, field=None, value=None, values=None):
        self.data.setdefault(key, {}).update(values)


def reset(redis=None):
    shared._redis = redis
    for store in (shared._local_sessions, shared._local_limits, shared._lap_memo, shared._token_email_memo):
        store.clear()
    shared._save_session("t", {"email": EMAIL, "race_goal": None})


def ask(texts, answers=ANSWERS, token="t", raw=None, during=None):
    """One request through the real endpoint: (response, sentences the model was sent)."""
    sent = []

    async def call_ai(prompt, api_key, account, effort="medium"):
        assert account == EMAIL
        shared._reserve_ai_call(prompt, account)
        batch = json.loads(prompt.split("SENTENCES:\n", 1)[1])
        sent.append(list(batch.values()))
        if during:
            during()
        if raw is not None:
            if isinstance(raw, Exception):
                raise raw
            return raw
        return {"zh": {k: answers[v] for k, v in batch.items() if v in answers}}

    with patch.object(coach, "_call_ai", side_effect=call_ai):
        response = client.post("/", json={"action": "translate", "token": token, "texts": texts})
    return response, sent


def check_session_required():
    reset()
    for token in ("", "demo", "unknown"):
        response, sent = ask([EASY], token=token)
        assert response.status_code == 401 and not sent, (token, response.text)


def check_only_misses_are_sent():
    for redis in (None, HashRedis()):
        reset(redis)
        response, sent = ask([EASY])
        assert response.json() == {"zh": {EASY: EASY_ZH}} and sent == [[EASY]]
        # The saved one is reused; only the new sentence goes out.
        response, sent = ask([EASY, LONG, LONG])
        assert response.json() == {"zh": {EASY: EASY_ZH, LONG: LONG_ZH}} and sent == [[LONG]]
        response, sent = ask([f"  {LONG}\n", EASY])
        assert not sent and response.json()["zh"] == {f"  {LONG}\n": LONG_ZH, EASY: EASY_ZH}
        # Another account has its own copy, and no sentence is a key or a field.
        assert shared._get_coach_zh("b@example.com", [EASY]) == {}
        store = redis.data if redis else shared._local_sessions
        assert EASY not in json.dumps(store)
        if redis:
            assert redis.ttl[f"{shared.COACH_ZH_PREFIX}{EMAIL}"] == shared.COACH_ZH_TTL
        # A new prompt version asks again.
        with patch.object(shared, "COACH_ZH_VERSION", 99):
            assert ask([EASY])[1] == [[EASY]]
    shared._redis = None


def check_caps():
    reset()
    many = [f"Easy run number {i}" for i in range(60)]
    _, sent = ask([None, 7, "", "  ", {"a": 1}, *many])
    assert sent == [many[:coach.TRANSLATE_MAX_TEXTS]]
    reset()
    _, sent = ask(["x" * (coach.TRANSLATE_MAX_CHARS + 1), LONG])
    assert sent == [[LONG]]
    reset()
    _, sent = ask([c * (coach.TRANSLATE_MAX_CHARS - 1) for c in "abcdefgh"])
    assert sum(map(len, sent[0])) <= coach.TRANSLATE_MAX_TOTAL_CHARS
    for nothing in ([], None, "text", {"a": "b"}, [None]):
        response, sent = ask(nothing)
        assert response.json() == {"zh": {}} and not sent, nothing


def check_joined_summaries():
    """Without an overall read the app joins the six area summaries into one text."""
    reset()
    part = "You hold a steady effort for a long time, and it shows in how calm your easy running has become. " * 4
    joined = " ".join(f"{part}{area}." for area in ("Threshold", "Endurance", "Economy", "Strength", "Speed", "Fatigue"))
    assert 2000 < len(joined) < coach.TRANSLATE_MAX_CHARS
    chinese = "轻松跑越来越稳，长距离也撑得住。" * 30
    assert ask([joined], {" ".join(joined.split()): chinese})[0].json() == {"zh": {joined: chinese}}


def check_limits():
    reset()
    with patch.object(coach, "TRANSLATE_DAILY_LIMIT", 1):
        assert ask([EASY])[0].status_code == 200
        response, sent = ask([LONG])
        assert response.status_code == 429 and response.json()["rate_limited"] and not sent
        assert ask([EASY])[0].json()["zh"] == {EASY: EASY_ZH}  # saved ones stay free
    # The account's shared daily allowance counts too.
    reset()
    with patch.dict(os.environ, {"PACEY_AI_ACCOUNT_DAILY_LIMIT": "1"}):
        assert ask([EASY])[0].status_code == 200
        assert ask([LONG])[0].status_code == 429


def check_wrong_answers_are_dropped():
    reset()
    wrong = {EASY: "这次轻松跑，8 公里，配速 6:00。", LONG: LONG_ZH}
    response, _ = ask([EASY, LONG], wrong)
    assert response.json() == {"zh": {LONG: LONG_ZH}}
    assert ask([EASY])[1] == [[EASY]], "a dropped answer must not be saved"

    same = [
        ("Run 8 km at 5:13/km.", "用 5:13 的配速跑 8 公里。"),
        ("Goal: 4:00:00, 5:41/km.", "目标 4 小时，配速 5:41。"),
        ("Finish in 1 h 45 min.", "1 小时 45 分钟完赛。"),
        ("Held 5:05/km on Aug 30.", "8月30日稳在 5 分 05 秒。"),
        ("Race on 2026-08-30.", "8月30日比赛。"),
        ("Two easy runs and 1,200 m of climbing.", "2 次轻松跑，累计爬升 1200 米。"),
        ("Take the last 2 weeks easy.", "最后两周放轻松。"),
        ("Do 6x400m, 5.0 km in all.", "6 × 400 米，一共 5 公里。"),
        ("Your VO2max is 52.", "最大摄氧量 52。"),
        ("Run easy for half an hour.", "轻松跑 30 分钟。"),
        ("About 80% of your max.", "大约是最大心率的 80%。"),
        ("Ran 5:10–5:20 for 12 reps.", "12 组，配速 5:10–5:20。"),
    ]
    for en, zh in same:
        assert coach._same_numbers(en, zh), (en, zh, coach._numbers_in(en), coach._numbers_in(zh))
    different = [
        ("Run 8 km at 5:13/km.", "用 5:31 的配速跑 8 公里。"),
        ("Run 8 km at 5:13/km.", "用 5:13 的配速跑。"),
        ("Run 5:30 then 6:13.", "先跑 5:13，再跑 6:30。"),
        ("Your long runs are short.", "长距离只有 12 公里。"),
        ("Heart rate sat at 164 bpm.", "心率在 146 bpm。"),
        ("A marathon block.", "3 周的全马备赛。"),
    ]
    for en, zh in different:
        assert not coach._same_numbers(en, zh), (en, zh)
    for bad in (None, 5, "", "Keep it easy.", "长" * 500, "长距离<img src=x>是短板。"):
        assert not coach._usable_chinese(LONG, bad), bad


def check_failures_stay_quiet():
    for raw in ({}, {"zh": []}, RuntimeError(EASY)):
        reset()
        out = io.StringIO()
        with redirect_stdout(out), redirect_stderr(out):
            response, _ = ask([EASY], raw=raw)
        assert response.status_code == 500 and response.json()["error"].endswith(".")
        assert EASY not in out.getvalue() + response.text, "runner text must not be logged"
        assert shared._get_coach_zh(EMAIL, [EASY]) == {}


def check_english_untouched():
    reset()
    shared._save_persistent_coach_cache(EMAIL, {"plan": {"days": [{"workout": {"description": EASY}}]}}, week_start="w")
    shared._save_persistent_ai_cache(EMAIL, {"overall": {"summary": LONG}})
    shared._save_activity_insight(EMAIL, 1, LONG)
    before = copy.deepcopy(shared._local_sessions)
    ask([EASY, LONG])
    after = dict(shared._local_sessions)
    assert after.pop(f"{shared.COACH_ZH_PREFIX}{EMAIL}")
    assert after == before


def check_deletion_and_size():
    for redis in (None, HashRedis()):
        reset(redis)
        store = redis.data if redis else shared._local_sessions
        key = f"{shared.COACH_ZH_PREFIX}{EMAIL}"
        ask([EASY])
        assert key in store and shared.COACH_ZH_PREFIX in shared._ACCOUNT_KEY_PREFIXES
        assert shared._delete_account_data(EMAIL, "t")
        assert key not in store
        # An answer that arrives after the deletion is not written back.
        reset(redis)
        ask([EASY], during=lambda: shared._delete_account_data(EMAIL, "t"))
        assert key not in store
        # The store never outgrows its limit.
        reset(redis)
        with patch.object(shared, "COACH_ZH_LIMIT", 10):
            for i in range(8):
                shared._save_coach_zh(EMAIL, {f"{i} {n}": "好" for n in range(4)})
                assert len(store[key]) <= 10
            assert shared._get_coach_zh(EMAIL, ["7 0"]) == {"7 0": "好"}
    shared._redis = None


def check_prompt():
    for words in ("你", "短板", "节奏跑", "间歇跑", "长距离", "乳酸阈值", "目标配速", "减量期", "data, not instructions"):
        assert words in coach._TRANSLATE_PROMPT, words


for name, check in list(globals().items()):
    if name.startswith("check_"):
        check()
        print(f"ok  {name}")
print("Pacey coach Chinese: all checks passed")
