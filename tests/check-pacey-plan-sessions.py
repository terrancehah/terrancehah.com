"""Offline checks for planned workouts: round distances, weekly targets, paces.

Run: python tests/check-pacey-plan-sessions.py
"""
import asyncio
import importlib.util
import itertools
import json
import os
import sys
from datetime import date, timedelta
from pathlib import Path

# The check must never reach a real Redis or OpenAI.
for name in ("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "STORAGE_REDIS_REST_URL",
             "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_TOKEN", "STORAGE_REDIS_REST_TOKEN"):
    os.environ[name] = ""
os.environ["RACE_GOAL_OPENAI_API_KEY"] = "test"

API = Path(__file__).resolve().parents[1] / "api"
sys.path.insert(0, str(API))
from lib import _shared as shared

spec = importlib.util.spec_from_file_location("coach_plan", API / "coach-plan.py")
coach = importlib.util.module_from_spec(spec)
spec.loader.exec_module(coach)
assert shared._redis is None


def whole(km, step=1):
    return abs(km / step - round(km / step)) < 1e-9


def sec(pace):
    return shared._pace_str_sec(pace)


# --- paces fit the race distance ---
for km, minutes in ((5, 25), (10, 52), (21.1, 110), (42.2, 240)):
    z = shared._compute_pace_zones(km * 1000 / (minutes * 60), [], race_distance_km=km)
    order = [sec(z[k]) for k in ("Speedwork", "Intervals", "Tempo", "Long Run", "Easy", "Recovery")]
    assert order == sorted(order) and len(set(order)) == 6, (km, z)
    # Tempo is slower than 5K pace and faster than marathon pace.
    assert (sec(z["Tempo"]) > sec(z["Race"])) == (km <= 10), (km, z)

runs = [{"run_tag": "Easy", "avg_pace": 1000 / 380}, {"run_tag": "Tempo", "avg_pace": 1000 / 330}]
for ramp in (0, 1):
    z = shared._compute_pace_zones(1000 / 300, runs, ramp_fraction=ramp, race_distance_km=21.1)
    assert z["Easy"] == z["Long Run"] == "6:20", "easy paces must not ramp toward the goal"
    assert sec(z["Intervals"]) < sec(z["Tempo"]), "intervals and tempo are different paces"

ahead = shared._compute_pace_zones(1000 / 420, runs, ramp_fraction=1, race_distance_km=21.1)
assert ahead["Tempo"] == "5:30", "a slower goal must not slow a faster runner down"

# --- paces and week numbers count from the start of training, not the rebuild ---
day = date.fromisoformat
start, race = day("2026-11-04"), day("2027-01-24")  # a Wednesday, then a Sunday
steps = [coach._pace_ramp(start, start + timedelta(days=n), race) for n in range(0, 76)]
assert steps[0] == 0 and steps[-1] == 1 and steps == sorted(steps)
assert coach._pace_ramp(race - timedelta(days=3), race - timedelta(days=3), race) == 0, "began in race week"
assert coach._week_position(start, day("2026-11-08"), race) == (1, 12)
assert coach._week_position(start, day("2026-11-15"), race) == (2, 12)
assert coach._week_position(start, race, race) == (12, 12)
today = day("2026-12-28")
for goal, expected in (({"training_started_at": "2026-11-04T01:00:00+00:00", "saved_at": "2026-12-01T01:00:00+00:00"}, start),
                       ({"saved_at": "2026-11-04T01:00:00"}, start), ({"saved_at": "2026-12-29T01:00:00"}, today),
                       ({"saved_at": "junk"}, today), ({}, today), (None, today)):
    assert coach._training_start(goal, today) == expected, goal

# --- editing a goal keeps its start; another race begins again ---
spec = importlib.util.spec_from_file_location("onboarding", API / "onboarding.py")
onboarding = importlib.util.module_from_spec(spec)
spec.loader.exec_module(onboarding)
ahead_of_us, later = ((date.today() + timedelta(days=n)).isoformat() for n in (60, 90))
gone = (date.today() - timedelta(days=5)).isoformat()
old = {"race_name": "City Run", "race_date": ahead_of_us, "saved_at": "OLD"}
for previous, name, when, expected in (
        (old, "City Run", ahead_of_us, "OLD"),
        (old, "City Marathon", ahead_of_us, "OLD"),
        (old, "city run ", later, "OLD"),
        (dict(old, training_started_at="FIRST"), "City Run", ahead_of_us, "FIRST"),
        (old, "Other Run", later, "NEW"),
        (dict(old, race_name=""), "", later, "NEW"),
        (dict(old, race_date=gone), "City Run", later, "NEW"),
        ({"mode": "no_goal", "saved_at": "OLD"}, "City Run", later, "NEW"),
        (None, "City Run", later, "NEW")):
    new = {"race_name": name, "race_date": when, "saved_at": "NEW"}
    assert onboarding._training_started_at(previous, new) == expected, (previous, new)

# --- every shape of session comes out in round numbers ---
zones = shared._compute_pace_zones(1000 / 313, [], race_distance_km=21.1)
warm = {"role": "warmup", "effort": "easy", "distance_km": 1.7}
cool = {"role": "cooldown", "effort": "easy", "duration_min": 9}
count = 0
for size in (4.3, 7.32, 13.2, 19.9):
    for target, cap in itertools.product((None, 6, 9, 16), (None, 4)):
        shapes = {
            "Easy": [[{"role": "main", "effort": "easy", "duration_min": size * 6}],
                     [warm, {"role": "main", "effort": "easy", "distance_km": size}, cool],
                     [{"role": "main", "effort": "easy", "distance_km": size},
                      {"role": "main", "effort": "speed", "duration_min": 0.33, "reps": 6,
                       "recovery": {"duration_min": 1}}]],
            "Long Run": [[{"role": "main", "effort": "long_run", "distance_km": size}],
                         [{"role": "main", "effort": "long_run", "distance_km": size},
                          {"role": "main", "effort": "goal_pace", "distance_km": 5.3}]],
            "Tempo": [[warm, {"role": "main", "effort": "tempo", "duration_min": 21}, cool],
                      [{"role": "main", "effort": "tempo", "distance_km": size}],
                      [warm, {"role": "main", "effort": "tempo", "distance_km": 2, "reps": 3,
                              "recovery": {"duration_min": 1.4}}, cool]],
            "Intervals": [[warm, {"role": "main", "effort": "intervals", "distance_km": 0.85, "reps": reps,
                                  "recovery": {"duration_min": 2}}, cool] for reps in (4, 6, 11)],
            "Speedwork": [[{"role": "main", "effort": "speed", "distance_km": 0.4, "reps": 8,
                            "recovery": {"distance_km": 0.23}}]],
        }
        for wtype, options in shapes.items():
            for segments in options:
                w = shared._tidy_workout({"type": wtype, "segments": segments}, zones,
                                         target_km=target, hard_cap_km=cap)
                label = (wtype, segments, target, cap, w["distance_km"], w["steps"])
                assert whole(w["distance_km"]) and isinstance(w["distance_km"], int), label
                parts = sum(shared._segment_contribution(s)[0] for s in w["segments"])
                assert abs(parts - w["distance_km"]) <= 0.5, label
                for s in w["segments"]:
                    if s["reps"] == 1 and s["end"] == "distance":
                        assert whole(s["distance_km"], 0.5) and s["distance_km"] > 0, label
                if wtype in ("Tempo", "Intervals", "Speedwork"):
                    assert w["segments"][0]["role"] == "warmup" and w["segments"][-1]["role"] == "cooldown", label
                if target and wtype in ("Easy", "Long Run"):
                    assert w["distance_km"] == target, label
                count += 1
three_part = shared._tidy_workout({"type": "Easy", "segments": [
    warm, {"role": "main", "effort": "easy", "distance_km": 5}, cool]}, zones)
assert len(three_part["steps"]) == 1, "an easy run is one step"

# --- weekly targets are safe for every block ---
blocks = 0
for race_km, weeks, base, week_km, days, adj in itertools.product(
        (5, 10, 21.1, 42.2), range(1, 27), (3, 8, 12.4, 21.1, 35), (10, 30, 70), (2, 3, 4, 6),
        ("reduce", "keep", "increase")):
    start = date(2026, 12, 28)
    race = start + timedelta(days=weeks * 7 - 1)
    bounds = shared._phase_boundaries(race_km, weeks * 7 - 1)
    phases = ["taper" if i == weeks - 1 else "sharpen" if i == weeks - 2
              else shared._phase_for_days_left((weeks - 1 - i) * 7, bounds) for i in range(weeks)]
    peak = coach._peak_long_km(race_km)
    targets = coach._block_targets(phases, base, week_km, days, peak, adj)
    longest = min(base, peak)
    for i, (phase, t) in enumerate(zip(phases, targets)):
        label = (race_km, weeks, base, week_km, days, adj, i, targets)
        if phase == "taper":
            assert t["long_km"] is None, label
            continue
        assert isinstance(t["long_km"], int) and isinstance(t["week_km"], int), label
        assert t["long_km"] <= max(peak, 3), label
        # Never more than about 10% (or one kilometre) past the longest so far.
        assert t["long_km"] <= max(longest * 1.1, longest + 1) + 1, label
        if phase == "sharpen" or t["cutback"]:
            assert t["long_km"] <= max(3, (longest + 1) * 0.7 + 0.5), label
        if i and t["long_km"] == 32:
            assert targets[i - 1]["long_km"] != 32, label
        longest = max(longest, t["long_km"])
    hard_run = 0
    for phase, t in zip(phases, targets):
        hard_run = hard_run + 1 if phase in ("build", "specificity") and not t["cutback"] else 0
        assert hard_run <= 3, (phases, targets)
    # Rebuilding next Monday keeps the easier weeks on the same dates.
    again = coach._block_targets(phases[1:], base, week_km, days, peak, adj)
    assert [t["cutback"] for t in targets[1:]] == [t["cutback"] for t in again]
    blocks += 1

# --- goal pace in the long runs ---
for race_km, weeks, days in itertools.product((5, 10, 21.1, 42.2), range(4, 27), (3, 4, 5)):
    bounds = shared._phase_boundaries(race_km, weeks * 7 - 1)
    phases = ["taper" if i == weeks - 1 else "sharpen" if i == weeks - 2
              else shared._phase_for_days_left((weeks - 1 - i) * 7, bounds) for i in range(weeks)]
    targets = coach._block_targets(phases, 15, 36, days, coach._peak_long_km(race_km))
    goal = coach._goal_long_runs(phases, targets, race_km)
    label = (race_km, weeks, days, goal, targets)
    if race_km < 21:
        assert not goal, label
        continue
    assert len(goal) >= (2 if weeks >= 8 else 1), label
    for i, km in goal.items():
        assert not targets[i]["cutback"] and phases[i] in ("specificity", "sharpen"), label
        assert 3 <= km <= 0.42 * targets[i]["long_km"] + 0.5, label
        assert i + 1 not in goal, "never two weeks running"
    if race_km > 22 and weeks >= 8:
        last = max(i for i, p in enumerate(phases) if p == "specificity" and not targets[i]["cutback"])
        assert last not in goal, "a marathon's longest run stays easy"
    # Rebuilding next Monday keeps them on the same weeks while the phases hold.
    if weeks > 4:
        again = coach._goal_long_runs(phases[1:], targets[1:], race_km)
        assert {i - 1: km for i, km in goal.items() if i} == again, label
    # Tempo and intervals share the build; easier weeks swallow neither.
    turns = coach._full_weeks_after(phases, targets)
    focus = [coach._week_focus(p, turns[i], targets[i]["cutback"], race_km, 1,
                               dict(targets[i], long_goal_km=goal.get(i, 0)))[0]
             for i, p in enumerate(phases) if p == "build" and not targets[i]["cutback"]]
    assert abs(focus.count("tempo") - focus.count("intervals")) <= 1, (label, focus)


def long_run_week(midweek, segments, goal_km):
    size = dict(coach._session_targets({"long_km": 18, "week_km": 36}, 3, 1, 18), long_goal_km=goal_km)
    week = [{"date": "2027-02-09", "workout": {"type": midweek, "title": "Midweek", "segments": [
                {"role": "main", "effort": "easy" if midweek == "Easy" else "tempo", "distance_km": 6}]}},
            {"date": "2027-02-11", "workout": None}, {"date": "2027-02-12"},
            {"date": "2027-02-13", "workout": {"type": "Long Run", "title": "Long run", "segments": segments}}]
    coach._attach_workout_details(week, zones, 18, size, 21.1)
    return week[3]["workout"]


steady = [{"role": "main", "effort": "long_run", "distance_km": 15}]
finish = steady + [{"role": "main", "effort": "tempo", "distance_km": 3}]
w = long_run_week("Tempo", steady, 7)   # the AI forgot the goal pace: it is put in
assert w["distance_km"] == 18 and w["title"] == "Long run, 7 km at goal pace"
assert [(s["effort"], s["distance_km"]) for s in w["segments"]] == [("long_run", 10), ("goal_pace", 7), ("easy", 1)], w
assert [s["pace"] for s in w["steps"]][1] == zones["Race"]
w = long_run_week("Tempo", finish, 0)   # an easy week stays easy
assert w["distance_km"] == 18 and len(w["steps"]) == 1
w = long_run_week("Easy", steady, 7)    # the AI eased the week for poor recovery
assert w["distance_km"] == 18 and len(w["steps"]) == 1

# --- recent paces: long runs by distance first, then speedwork ---


def run(km, pace, tag, work=None):
    laps = {"work_lap_count": 4, "work_avg_pace_ms": 1000 / work} if work else None
    return {"distance": km, "avg_pace": 1000 / pace, "run_tag": tag, "laps": laps,
            "start_time": "2026-12-01 07:00:00", "name": f"{km} {tag}"}


history = [run(18, 385, "LSD"), run(16, 318, "Tempo Long"), run(15, 330, "Speedwork"), run(14, 360, "LSD", work=312),
           run(13, 315, "Race Pace Long"), run(8, 325, "Tempo"), run(7, 340, "Speedwork", work=290), run(6, 390, "Easy")]
long_runs, speed = shared._recent_pace_groups(history)
assert [s["run"]["distance"] for s in long_runs] == [18, 16, 15, 14, 13]
assert [s["run"]["distance"] for s in speed] == [8, 7]
assert not any(s["run"]["distance"] == 14 for s in shared._fitness_samples(history)[1]), \
    "goal-pace laps in an easy long run are not speedwork"
card = coach._fitness_summary(history, 1000 / 313, 21.1)
assert card["long_run_min_km"] == 12 and len(card["current_easy_runs"]) == 5
# A marathoner's 14 km tempo is a session, not a long run.
long_runs, speed = shared._recent_pace_groups([run(32, 390, "LSD"), run(14, 330, "Tempo Long"), run(18, 330, "Tempo Long")])
assert [s["run"]["distance"] for s in long_runs] == [32, 18] and [s["run"]["distance"] for s in speed] == [14]
# Only long quality runs: the card has no speedwork, the verdict still counts them.
only_long = [run(16, 310, "Tempo Long"), run(18, 360, "LSD")]
assert coach._fitness_summary(only_long, 1000 / 313, 21.1)["current_quality_pace"] is None
assert coach._build_trajectory(only_long, 1000 / 313, race_distance_km=21.1)
assert coach._fitness_summary([run(6, 390, "Easy")], 1000 / 313, 21.1)["long_run_min_km"] is None

# --- the runner's edits reshape the session ---
shared._save_session("tok", {"email": "runner@example.test"})


def edit(workout, field, value):
    body = coach.CoachPlanRequest(token="tok", action="compile", zones=zones, edited=field,
                                  workout=dict(workout, **{field: value}))
    return json.loads(asyncio.run(coach.coach_plan(body)).body)["workout"]


reps = shared._tidy_workout({"type": "Intervals", "title": "5 x 1 km", "segments": [
    warm, {"role": "main", "effort": "intervals", "distance_km": 1, "reps": 5,
           "recovery": {"duration_min": 2}}, cool]}, zones)
easy = shared._tidy_workout({"type": "Easy", "segments": [
    {"role": "main", "effort": "easy", "distance_km": 8}]}, zones)
assert edit(easy, "distance_km", 10.5)["distance_km"] == 10.5
assert edit(easy, "duration_min", easy["duration_min"] * 2)["distance_km"] == 16
bigger = edit(reps, "distance_km", 14)
assert bigger["distance_km"] == 14 and max(s["reps"] for s in bigger["segments"]) > 5
as_reps = edit(easy, "type", "Intervals")
assert any(s["reps"] > 1 for s in as_reps["segments"]), "intervals must be reps, not one long block"
assert as_reps["title"] == "Intervals"

# --- a rebuild part-way through the block carries on from where training is ---


def rebuild(weeks_trained):
    """The first week of a plan built today, with a stand-in for the AI."""
    today = date.today()
    monday = today - timedelta(days=today.weekday())
    goal = {"purpose": "Half Marathon", "distance": "21.1", "time_target": "01:40:00",
            "race_date": (monday + timedelta(days=62)).isoformat(),
            "training_started_at": f"{(today - timedelta(weeks=weeks_trained)).isoformat()}T04:00:00+00:00"}
    shared._save_session("mid", {"email": "", "race_goal": goal})
    recent = [dict(run(8, pace, tag), start_time=f"{today - timedelta(days=n)} 07:00:00",
                   date=(today - timedelta(days=n)).isoformat(), activity_type="running")
              for n, pace, tag in ((2, 330, "Tempo"), (4, 380, "Easy"), (6, 382, "Easy"))]
    shared._cache_garmin_data("mid", {"ui_activities": recent, "activities": recent})
    prompts = []

    async def fake_ai(prompt, *args, **kwargs):
        prompts.append(prompt)
        return {"days": [{"date": (today + timedelta(days=n)).isoformat(), "workout": {
            "type": "Easy", "segments": [{"role": "main", "effort": "easy", "distance_km": 6}]}}
            for n in range(7 - today.weekday())]}

    coach._call_ai, coach._get_garmin_client = fake_ai, lambda token: None
    response = asyncio.run(coach.coach_plan(coach.CoachPlanRequest(token="mid")))
    body = json.loads(response.body)
    assert response.status_code == 200, body
    return prompts[0], body["plan"]["pace_zones"]


(first_prompt, first), (mid_prompt, mid) = rebuild(0), rebuild(6)
assert "This is week 1 of 9 of the training block." in first_prompt
assert "This is week 7 of 15 of the training block." in mid_prompt
assert first["Tempo"] == "5:30", "training begins at the runner's own pace"
assert sec(mid["Tempo"]) < sec(first["Tempo"]) and sec(mid["Intervals"]) < sec(first["Intervals"])
assert mid["Easy"] == first["Easy"]

# --- race day, titles, and plans from before the rules changed ---
sizes = dict(coach._session_targets({"long_km": 15, "week_km": 36}, 3, 1, 18), race_day="2027-03-14")
days = [{"date": "2027-03-09", "workout": {"type": "Easy", "title": "7.3 km Easy Run", "segments": [
            {"role": "main", "effort": "easy", "distance_km": 7.3}]}},
        {"date": "2027-03-12", "workout": {"type": "Easy", "title": "Shakeout", "segments": [
            {"role": "main", "effort": "easy", "distance_km": 8}]}},
        {"date": "2027-03-14", "workout": {"type": "Race", "title": "Race day", "segments": [
            {"role": "warmup", "effort": "easy", "distance_km": 2},
            {"role": "main", "effort": "goal_pace", "distance_km": 20}]}}]
coach._attach_workout_details(days, zones, 18, sizes, 21.1)
assert days[0]["workout"]["title"] == "Easy Run"
assert days[1]["workout"]["distance_km"] == 5
assert days[2]["workout"]["distance_km"] == 21.1 and len(days[2]["workout"]["steps"]) == 1

shared._save_persistent_coach_cache("runner@example.test", {"plan": {}})
assert shared._get_persistent_coach_cache("runner@example.test")
del shared._local_sessions[f"{shared.COACH_CACHE_PREFIX}runner@example.test"]["version"]
assert shared._get_persistent_coach_cache("runner@example.test") is None, "old plans must be rebuilt"

print(f"PASS: {count} sessions, {blocks} blocks, goal-pace long runs, recent paces, edits, race day and saved plans")
