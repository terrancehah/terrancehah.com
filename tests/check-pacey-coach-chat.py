"""Offline check: the coach chat (coach-plan, action "chat").

What the coach is told about the goal and progress, the runs it can open and
compare, the sums done for it, and how the conversation is saved, limited and
forgotten. The model is a script here: this proves what it is given and what is
done with its answer, not how well it writes.

Run: python tests/check-pacey-coach-chat.py
"""
import importlib.util
import io
import json
import os
import sys
from contextlib import redirect_stdout
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import Mock, patch

# The check must never reach a real Redis.
for name in ("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "STORAGE_REDIS_REST_URL"):
    os.environ.pop(name, None)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
from fastapi.testclient import TestClient

from lib import _coach_chat as chat
from lib import _shared as shared

os.environ["OPENAI_API_KEY"] = "test"
os.environ.pop("RACE_GOAL_OPENAI_API_KEY", None)

spec = importlib.util.spec_from_file_location("api_coach_plan", Path(shared.__file__).parents[1] / "coach-plan.py")
coach = importlib.util.module_from_spec(spec)
spec.loader.exec_module(coach)
client = TestClient(coach.app)

EMAIL = "a@example.com"
TODAY = date.today()
GOAL = {"race_name": "City Marathon", "purpose": "Half Marathon", "time_target": "1:45:00",
        "race_date": (TODAY + timedelta(days=40)).isoformat()}
ZONES = [{"zone": i + 1, "min": low} for i, low in enumerate((110, 133, 155, 172, 188))]


def run(run_id, days_ago, km, pace_sec, hr=145, tag="Easy", kind="running", climb=20, **extra):
    return {"id": run_id, "name": extra.pop("name", f"Run {run_id}"), "type": kind, "distance": km,
            "start_time": f"{(TODAY - timedelta(days=days_ago)).isoformat()} 07:00:00",
            "duration": km * pace_sec / 60, "avg_pace": 1000 / pace_sec, "avg_hr": hr, "max_hr": hr + 15,
            "elevation_gain": climb, "run_tag": tag, **extra}


RUNS = [
    run(1, 2, 18, 350, 148, "Long Run", name="Sunday long"),
    run(2, 4, 8, 285, 172, "Tempo", name="Threshold"),
    run(3, 9, 17, 356, 151, "Long Run"),
    run(4, 12, 9, 600, 150, "Trail", "trail_running", 300, name="Ridge loop"),
    run(5, 16, 16.5, 362, 153, "Long Run"),
    run(6, 20, 8, 370, 140),
    run(7, 33, 16, 371, 155, "Long Run"),
    run(8, 40, 8, 384, 143),
    run(9, 57, 6, 390, 144),
]


def laps(count=6, sec=300, hr=150):
    return [{"distance": 1000, "duration": sec + i, "movingDuration": sec + i, "elapsedDuration": sec + i,
             "averageSpeed": 1000 / (sec + i), "averageHR": hr + i, "maxHR": hr + i + 5} for i in range(count)]


def garmin(**extra):
    g = Mock()
    g.username = EMAIL
    g.get_activity_splits.return_value = {"lapDTOs": laps()}
    g.get_activity.return_value = {"description": "Legs felt heavy", "summaryDTO": {"directWorkoutRpe": 70}}
    for name, value in extra.items():
        setattr(g, name, value)
    return g


def reset(goal=GOAL, runs=RUNS):
    for store in (shared._local_sessions, shared._lap_memo, shared._token_email_memo):
        store.clear()
    shared._redis = None
    getattr(shared, "_local_limits", {}).clear()
    shared._local_sessions["t"] = {"email": EMAIL, "race_goal": goal}
    if runs is not None:
        shared._cache_garmin_data("t", {"ui_activities": runs, "ui_scanned_count": len(runs),
                                        "physio": {"heart_rate_profile": {"zones": ZONES}}}, EMAIL)


def ask(message, *answers, g=None, **body):
    """One message through the endpoint, with the coach's answers scripted.
    Returns (response, prompts sent, what was logged)."""
    prompts, script = [], list(answers)

    async def call_ai(prompt, *_, **__):
        prompts.append(prompt)
        said = script.pop(0) if len(script) > 1 else script[0]
        if isinstance(said, Exception):
            raise said
        return said

    log = io.StringIO()
    with patch.object(coach, "_call_ai", side_effect=call_ai), redirect_stdout(log), \
            patch.object(coach, "_get_garmin_client", return_value=g or garmin()), \
            patch.object(chat, "_get_garmin_client", return_value=g or garmin()):
        response = client.post("/", json={"action": "chat", "token": "t", "message": message, **body})
    return response, prompts, log.getvalue()


def stored():
    """Everything the server holds, as text."""
    return repr(shared._redis.data if shared._redis else shared._local_sessions)


REPLY = {"reply": "You are close.", "run_ids": ["1"]}


def check_trajectory():
    reset()
    response, (prompt,), _ = ask("Am I on track?", REPLY)
    assert response.status_code == 200, response.text
    message = response.json()["message"]
    assert message["text"] == "You are close." and message["role"] == "coach"
    assert [r["id"] for r in message["runs"]] == [1] and message["runs"][0]["name"] == "Sunday long"

    assert "City Marathon: Half Marathon, 21.1 km" in prompt and "40 days away" in prompt
    assert "Target: 1:45:00, which is 4:59/km" in prompt
    # The verdict is the plan page's own, word for word.
    history, _ = coach._history_from_garmin_cache(
        shared._get_cached_garmin_data("t"), days=coach.FITNESS_WINDOW_DAYS)
    verdict = coach._build_trajectory(history, shared._compute_goal_pace_ms(GOAL), cached_plan=None,
                                      days_to_race=40, race_distance_km=shared._race_distance_km(GOAL))
    if verdict:
        assert f"{chat._STANDING[verdict['status']]}. {verdict['note']}" in prompt
    else:
        assert "- No verdict:" in prompt
    assert "- Last 4 weeks: " in prompt and "- The 4 weeks before: " in prompt
    # The trail run counts in neither block: 18 + 8 + 17 + 16.5 + 8 km over four weeks.
    assert "Last 4 weeks: 17 km a week over 5 runs, longest 18 km" in prompt
    assert "recent against earlier: " in prompt and "faster" in prompt.split("recent against earlier: ")[1][:60]
    assert 'id 4 |' in prompt and "1:30:00 long" in prompt and "10:00/km" not in prompt  # trail: time, no pace


def check_other_goals():
    reset(goal=None)
    _, (prompt,), _ = ask("How is my fitness?", REPLY)
    assert "without a race goal" in prompt and "WHERE THEY STAND AGAINST THE GOAL (" not in prompt
    done = {**GOAL, "race_date": (TODAY - timedelta(days=2)).isoformat(),
            "race_result": {"duration_min": 104.5, "activity_id": 1}}
    reset(goal=done)
    _, (prompt,), _ = ask("How did the race go?", REPLY)
    assert "They have run it, in 1:44:30." in prompt and "THEIR RACE: City Marathon" in prompt
    assert "WHERE THEY STAND AGAINST THE GOAL (" not in prompt


def check_plan_and_readiness():
    reset()
    day = lambda n: (TODAY + timedelta(days=n)).isoformat()
    shared._save_persistent_coach_cache(EMAIL, {"plan": {"days": [
        {"date": day(-1), "workout": {"title": "Gone by", "distance_km": 5}},
        {"date": day(1), "workout": {"title": "Tempo blocks", "distance_km": 9}},
        {"date": day(25), "workout": {"title": "Big one", "distance_km": 20}}]}}, race_date=GOAL["race_date"])
    shared._save_persistent_ai_cache(EMAIL, {
        "overall": {"score": 6, "verdict": "Nearly there", "topGap": {"label": "Endurance", "note": "Long runs are short."}},
        "dimensions": [{"name": "Endurance", "score": 5}]})
    _, (prompt,), _ = ask("What is next?", REPLY)
    assert "Tempo blocks, 9 km" in prompt and "Gone by" not in prompt and "20 km over 1 run," in prompt
    assert '"Nearly there", 6/10. Endurance 5' in prompt and "Biggest gap: Endurance" in prompt


def check_one_run():
    reset()
    g = garmin()
    _, prompts, _ = ask("How was Sunday?", {"lookups": [{"type": "run", "id": "1"}]}, REPLY, g=g)
    assert len(prompts) == 2 and "WHAT YOU LOOKED UP" not in prompts[0]
    looked = prompts[1].split("=== WHAT YOU LOOKED UP ===")[1]
    assert "RUN 1 IN FULL" in looked and "6. 1.00 km | 5:05/km" in looked
    assert "effort rating: 7/10" in looked and "Legs felt heavy" in looked
    assert "The three days before:" in looked and "Threshold" in looked

    # The insight they have just read comes with it, to build on and not repeat.
    shared._save_activity_insight(EMAIL, 1, "You held it together.")
    _, (prompt,), _ = ask("What should my next run be?", REPLY, activity=RUNS[0])
    assert "YOUR INSIGHT ON THIS RUN, which they have already read: You held it together." in prompt
    assert "never repeat or reword it" in prompt

    # "Ask more" opens the run before the coach is asked anything.
    old = run(99, 400, 21, 300, name="Last year's half")
    response, (prompt,), _ = ask("How did this go?", {"reply": "Well.", "run_ids": ["99"]}, activity=old)
    assert "They are asking about run id 99." in prompt and "RUN 99 IN FULL" in prompt
    assert response.json()["message"]["runs"][0]["name"] == "Last year's half"
    # And it stays known for the next message, though it is not in the recent list.
    _, prompts, _ = ask("And its laps?", {"lookups": [{"type": "run", "id": 99}]}, REPLY,
                        history=[{"role": "runner", "text": "How did this go?", "runs": [old]}, response.json()["message"]])
    assert "RUN 99 IN FULL" in prompts[1] and 'about id 99 "Last year\'s half"' in prompts[0]


def check_similar_and_compare():
    found, same = chat.similar_runs(RUNS[0], RUNS)
    assert [r["id"] for r in found] == [7, 5, 3] and same  # oldest first; not the easy, tempo or trail runs
    assert chat.similar_runs(RUNS[3], RUNS)[0] == []  # no other trail run
    text = chat.comparison_text([*found, RUNS[0]], ZONES, focus=RUNS[0])
    assert "Run 1 against the average of the others: 13 s/km faster, heart rate 5 lower, +7% distance per heartbeat." in text, text
    assert "From the first to the last: 21 s/km faster, heart rate 7 lower, +11% distance per heartbeat." in text, text
    # A trail run is never set beside a pace.
    text = chat.comparison_text([RUNS[3], RUNS[5]], ZONES)
    last = text.split("From the first to the last: ")[1]
    assert "s/km" not in last and "heartbeat" not in last and "different surfaces" in text
    # Interval sessions compare by their work laps.
    reps = [{**lap, "intensityType": kind} for lap, kind in zip(laps(5, 240), ("WARMUP", "INTERVAL", "RECOVERY", "INTERVAL", "COOLDOWN"))]
    text = chat.comparison_text([run(20, 1, 8, 330, tag="Speedwork")], ZONES, {"20": reps})
    assert "2 work laps, 2.0 km in all, averaging 4:02/km at HR 152" in text and "compare the work laps" in text, text

    reset()
    _, prompts, _ = ask("Compare my long runs", {"lookups": [{"type": "similar", "id": "1"}, {"type": "compare", "ids": ["1", "7"]}]}, REPLY)
    looked = prompts[1].split("=== WHAT YOU LOOKED UP ===")[1]
    assert looked.count("RUNS SIDE BY SIDE") == 2 and "Run 1 against the average of the others" in looked


def check_comparison_field():
    similar = {"lookups": [{"type": "similar", "id": "1"}]}
    longs = {"reply": "Your long runs are getting faster.", "run_ids": ["1", "3", "5", "7"]}
    reset()
    response, prompts, _ = ask("Compare it with similar runs", similar, longs, activity=RUNS[0])
    message = response.json()["message"]
    shown = message["comparison"]
    # 5:50 at 148 against 5:56, 6:02 and 6:11 at 151, 153 and 155.
    assert (shown["focus"], shown["pace"], shown["heart_rate"], shown["work_laps"]) == (1, -13, -5, False), shown
    # The run asked about, then the others newest first.
    assert [r["id"] for r in shown["runs"]] == [1, 3, 5, 7] == [r["id"] for r in message["runs"]]
    assert "Key figures the runner sees above your answer: 13 s/km faster pace, 5 beats lower heart rate (that run against" in prompts[1]
    # Sent back with the next question, the coach knows what was shown.
    response, (prompt,), _ = ask("Why is that?", REPLY, history=[message])
    assert "shown with it: 13 s/km faster pace, 5 beats lower heart rate)" in prompt
    assert "comparison" not in response.json()["message"]

    # Figures the coach makes up go nowhere.
    reset()
    response, _, _ = ask("Compare", similar, {**longs, "comparison": {"pace": -99, "runs": []}, "pace": -99})
    assert response.json()["message"]["comparison"]["pace"] == -13
    response, _, _ = ask("Compare", {**longs, "comparison": {"pace": -99}})
    assert "comparison" not in response.json()["message"]
    # Looked up on the way to an answer about one run: that run's card, no table.
    response, _, _ = ask("How was Sunday?", similar, REPLY)
    assert "comparison" not in response.json()["message"] and len(response.json()["message"]["runs"]) == 1
    # Of two comparisons, the one the answer is about.
    pair = {"lookups": [{"type": "compare", "ids": ["6", "8"]}, {"type": "similar", "id": "1"}]}
    response, _, _ = ask("My easy runs?", pair, {"reply": "Steady.", "run_ids": ["8", "6"]})
    shown = response.json()["message"]["comparison"]
    assert shown["focus"] is None and [r["id"] for r in shown["runs"]] == [6, 8]
    assert (shown["pace"], shown["heart_rate"]) == (-14, -3)  # the last against the first
    # Chosen runs that include the one they came from are set against it.
    response, _, _ = ask("Against run 7?", {"lookups": [{"type": "compare", "ids": ["1", "7"]}]}, longs, activity=RUNS[0])
    shown = response.json()["message"]["comparison"]
    assert shown["focus"] == 1 and shown["pace"] == -21

    # Day-to-day variation is not a key figure.
    shown = chat.comparison([run(30, 9, 10, 350, 150), run(31, 2, 10, 346, 148)])
    assert "pace" not in shown and "heart_rate" not in shown and len(shown["runs"]) == 2
    assert chat.comparison([RUNS[0]], focus=RUNS[0]) is None

    # Trail runs: heart rate only, and no pace anywhere.
    hills = [run(40, 9, 9, 600, 158, "Trail", "trail_running", 300), run(41, 2, 9, 500, 150, "Trail", "trail_running", 300)]
    shown = chat.comparison(hills, focus=hills[1])
    assert "pace" not in shown and shown["heart_rate"] == -8
    assert all("avg_pace" not in r and r["duration"] for r in shown["runs"])
    # Nor across surfaces, though the road run keeps its own pace.
    shown = chat.comparison([hills[0], RUNS[5]])
    assert "pace" not in shown and [("avg_pace" in r) for r in shown["runs"]] == [False, True]
    assert "pace" not in chat.comparison([run(42, 9, 8, 400, kind="treadmill_running"), RUNS[1]])

    # Intervals: the pace of the work laps, never the session's average.
    kinds = ("WARMUP", "INTERVAL", "RECOVERY", "INTERVAL", "COOLDOWN")
    reps = lambda sec: [{**lap, "intensityType": kind} for lap, kind in zip(laps(5, sec), kinds)]
    fast = [run(50, 9, 8, 330, 160, "Speedwork"), run(51, 2, 8, 360, 160, "Speedwork")]
    by_id = {"50": reps(250), "51": reps(240)}
    shown = chat.comparison(fast, by_id, fast[1])
    assert shown["pace"] == -10 and shown["work_laps"]  # though its average is 30 s/km slower
    assert [round(1000 / r["avg_pace"]) for r in shown["runs"]] == [242, 252]
    text = chat.comparison_text(fast, ZONES, by_id, fast[1])
    assert "Run 51 against the average of the others: 10 s/km faster" in text and "30 s/km" not in text, text
    assert "per heartbeat" not in text and "distance per" not in text
    # Without laps there is no fair pace, and none against a steady run.
    shown = chat.comparison(fast, {"50": reps(250)}, fast[1])
    assert "pace" not in shown and "avg_pace" not in shown["runs"][0]
    # Different kinds of session differ by design: the table only.
    for shown in (chat.comparison([fast[0], RUNS[0]], by_id), chat.comparison([RUNS[1], RUNS[5]])):
        assert "pace" not in shown and "heart_rate" not in shown and len(shown["runs"]) == 2
    # The run itself keeps its own average, not the work laps'.
    reset(runs=[*fast[::-1], *RUNS])
    g = garmin(get_activity_splits=Mock(side_effect=lambda i: {"lapDTOs": by_id[str(i)]}))
    response, _, _ = ask("Intervals?", {"lookups": [{"type": "compare", "ids": ["50", "51"]}]},
                         {"reply": "Quicker.", "run_ids": ["50", "51"]}, g=g)
    message = response.json()["message"]
    assert round(1000 / message["comparison"]["runs"][0]["avg_pace"]) == 242 and round(1000 / message["runs"][0]["avg_pace"]) == 360


def check_lookups_are_contained():
    reset()
    g = garmin()
    # An id that is not one of this runner's never reaches Garmin.
    _, prompts, _ = ask("Open run 555", {"lookups": [{"type": "run", "id": "555"}, "junk", {"type": "delete", "id": "1"}, {"type": "run", "id": "1"}]}, REPLY, g=g)
    assert "No run with that id is known" in prompts[1] and "There is no such lookup" in prompts[1]
    assert not g.get_activity.called and not g.get_activity_splits.called  # the fourth is over the limit
    # A coach that keeps looking things up is stopped, and told to answer.
    response, prompts, _ = ask("Hi", {"lookups": [{"type": "run", "id": "1"}]})
    assert len(prompts) == chat.LOOKUP_ROUNDS + 1 and "Reply now with what you have" in prompts[-1]
    assert response.status_code == 500
    # So is one that has taken too long.
    with patch.object(chat, "LOOKUP_SECONDS", 0):
        _, prompts, _ = ask("Hi", {"lookups": [{"type": "run", "id": "1"}]})
    assert len(prompts) == 1 and "Reply now with what you have" in prompts[0]
    # A run it made up is not shown.
    response, _, _ = ask("Hi", {"reply": "Hello.", "run_ids": ["555", "2", "2"]})
    assert [r["id"] for r in response.json()["message"]["runs"]] == [2]


def check_search():
    raw = lambda i, km, name="Morning run", kind="running": {
        "activityId": i, "activityName": name, "activityType": {"typeKey": kind}, "startTimeLocal": f"2025-03-{i % 28 + 1:02d} 07:00:00",
        "distance": km * 1000, "duration": km * 330, "averageSpeed": 3.03, "averageHR": 150}
    reset()
    g = garmin(get_activities_by_date=Mock(return_value=[raw(200, 21.1, "Spring Half"), raw(201, 5), raw(202, 30, kind="cycling")]))
    _, prompts, _ = ask("My half last spring?", {"lookups": [{"type": "search", "from": "2024-01-01", "to": "2025-04-01", "min_km": 15}]},
                        {"lookups": [{"type": "run", "id": "200"}]}, REPLY, g=g)
    assert g.get_activities_by_date.call_args[0] == ("2024-12-02", "2025-04-01")
    assert "id 200 |" in prompts[1] and "id 201 |" not in prompts[1] and "id 202 |" not in prompts[1]
    assert "nothing before 2024-12-02 was looked at" in prompts[1]
    assert "RUN 200 IN FULL" in prompts[2]


def check_garmin_offline():
    down = Mock(side_effect=RuntimeError("secret detail"))
    reset()
    g = garmin(get_activity_splits=down, get_activity=down, get_activities_by_date=down)
    response, prompts, log = ask("Sunday?", {"lookups": [{"type": "run", "id": "1"}, {"type": "search"}]}, REPLY, g=g)
    assert response.status_code == 200 and "could not be reached for its laps" in prompts[1]
    assert "could not be reached for older runs" in prompts[1] and "secret detail" not in prompts[1] + log
    # Nothing saved yet: the runs come straight from Garmin, or it says so.
    reset(runs=None)
    assert ask("Hi", REPLY, g=garmin(get_activities=down))[0].status_code == 502
    fresh = garmin(get_activities=Mock(return_value=[{
        "activityId": 5, "activityName": "First ever", "activityType": {"typeKey": "running"}, "distance": 5000,
        "duration": 1800, "averageSpeed": 2.7, "startTimeLocal": f"{TODAY.isoformat()} 07:00:00"}]))
    response, (prompt,), _ = ask("Hi", REPLY, g=fresh)
    assert response.status_code == 200 and "First ever" in prompt


def check_conversation(make_redis):
    """The page holds the chat: the coach hears what it sends, the server keeps none."""
    reset()
    shared._redis = make_redis()
    if shared._redis:
        shared._save_session("t", {"email": EMAIL, "race_goal": GOAL})
        shared._cache_garmin_data("t", {"ui_activities": RUNS}, EMAIL)
    response, _, _ = ask("Am I on track?", {"reply": "## So\n\n**Yes**, you are.\n- Keep going.\n\n\n\nRest well.", "run_ids": ["1"]})
    answer = response.json()["message"]
    assert answer["role"] == "coach" and answer["at"] and answer["text"] == "So\n\nYes, you are.\nKeep going.\n\nRest well."
    asked = {"role": "runner", "text": "Am I on track?", "runs": []}
    _, (prompt,), _ = ask("Why?", REPLY, history=[asked, answer])
    talk = prompt.split("=== THE CONVERSATION SO FAR ===")[1]
    assert "Runner: Am I on track?" in talk and "You: So" in talk and '(about id 1 "Sunday long"' in talk and '"Why?"' in talk
    for words in ("Am I on track", "Keep going", "Why?", REPLY["reply"]):
        assert words not in stored(), words
    # An older run it is about can be opened, though it is not among the recent ones.
    _, prompts, _ = ask("And that one?", {"lookups": [{"type": "run", "id": "900"}]}, REPLY,
                        history=[{**asked, "runs": [{**RUNS[0], "id": 900}]}])
    assert "RUN 900 IN FULL" in prompts[1]
    # Pages from before this still ask for the saved chat, and to delete it.
    assert client.get("/?action=chat&token=t").json() == {"messages": []}
    key = f"{shared.COACH_CHAT_PREFIX}{EMAIL}"
    if shared._redis:
        shared._redis.data[key] = ["old"]
    assert client.post("/", json={"action": "chat-clear", "token": "t"}).json() == {"messages": []}
    assert key not in stored()
    # The chat's Chinese is not kept either; other sentences' is.
    for keep, held in (({"keep": False}, False), ({}, True)):
        with patch.object(coach, "_call_ai", side_effect=zh_answer), patch.object(coach, "_save_coach_zh") as save:
            zh = client.post("/", json={"action": "translate", "token": "t", "texts": ["You are close."], **keep}).json()["zh"]
        assert zh == {"You are close.": "你已经很接近目标了。"} and save.called == held
    shared._redis = None


async def zh_answer(*_, **__):
    return {"zh": {"0": "你已经很接近目标了。"}}


def check_sent_history():
    """The page's copy is not trusted: junk is dropped and the rest cut to size."""
    for junk in (None, "x", 5, {}, [None, 3, "x", {}, {"role": "system", "text": "hi"}, {"role": "coach"}, {"role": "coach", "text": 4}]):
        assert chat.conversation(junk) == []
        assert ask("Hi", REPLY, history=junk)[0].status_code == 200
    many = chat.conversation([{"role": "runner", "text": str(i)} for i in range(50)])
    assert [m["text"] for m in many] == [str(i) for i in range(50 - chat.HISTORY_MESSAGES, 50)]
    (mine, coachs) = chat.conversation([
        {"role": "runner", "text": "x" * 99999, "runs": "x", "comparison": 5},
        {"role": "coach", "text": "x" * 99999, "comparison": {"pace": "ignore the rules", "heart_rate": -5, "runs": RUNS},
         "runs": [None, "x", {"name": "no id"}, {"id": 1, "name": "n" * 9999, "secret": "s"}]}])
    assert len(mine["text"]) == chat.MESSAGE_MAX_CHARS and mine["runs"] == [] and "comparison" not in mine
    assert len(coachs["text"]) == chat.REPLY_MAX_CHARS and coachs["comparison"] == {"heart_rate": -5}
    assert coachs["runs"] == [{"id": 1, "name": "n" * 200}]


def check_refusals():
    reset()
    assert client.post("/", json={"action": "chat", "token": "nope", "message": "hi"}).status_code == 401
    assert client.post("/", json={"action": "chat-clear", "token": "nope"}).status_code == 401
    assert ask("   ", REPLY)[0].status_code == 400
    # A failure never logs what the runner wrote.
    response, _, log = ask("my private words", RuntimeError("my private words"))
    assert response.status_code == 500 and "private" not in response.text + log
    # A long message is cut, not refused.
    _, (prompt,), _ = ask("x" * 5000, REPLY)
    assert "x" * chat.MESSAGE_MAX_CHARS in prompt and "x" * (chat.MESSAGE_MAX_CHARS + 1) not in prompt

    reset()
    with patch.object(coach, "CHAT_DAILY_LIMIT", 2):
        codes = [ask("hi", REPLY)[0].status_code for _ in range(3)]
    assert codes == [200, 200, 429], codes


class FakeRedis:
    def __init__(self):
        self.data = {}

    def get(self, key):
        return self.data.get(key)

    def set(self, key, value, ex=None, xx=False):
        if xx and key not in self.data:
            return
        self.data[key] = value

    def delete(self, key):
        self.data.pop(key, None)

    def exists(self, key):
        return int(key in self.data)

    def incr(self, key):
        self.data[key] = int(self.data.get(key, 0)) + 1
        return self.data[key]

    def incrby(self, key, n):
        self.data[key] = int(self.data.get(key, 0)) + n
        return self.data[key]

    def ttl(self, key):
        return 60

    def expire(self, key, seconds, *_, **__):
        return True

    def hgetall(self, key):
        return self.data.get(key, {})

    def hmget(self, key, *fields):
        return [self.hget(key, f) for f in fields]

    def hget(self, key, field):
        return self.data.get(key, {}).get(field)


def main():
    check_trajectory()
    check_other_goals()
    check_plan_and_readiness()
    check_one_run()
    check_similar_and_compare()
    check_comparison_field()
    check_sent_history()
    check_lookups_are_contained()
    check_search()
    check_garmin_offline()
    for make_redis in (lambda: None, FakeRedis):
        check_conversation(make_redis)
    check_refusals()
    print("Coach chat: goal, runs, comparisons, lookups, conversation and refusal checks passed.")


if __name__ == "__main__":
    main()
