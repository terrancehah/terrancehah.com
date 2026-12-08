"""Run with the project's Python environment. No Garmin connection required."""
from pathlib import Path
import sys
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
from lib import _shared as shared

goal = 1000 / 313


def run(name, km=8, pace=390, **extra):
    return {"activityId": 1, "activityType": {"typeKey": "running"},
            "activityName": name, "distance": km * 1000, "averageSpeed": 1000 / pace, **extra}


def tag(activity, reference=goal):
    return shared._slim_activity(activity, reference)["run_tag"]


def lap(seconds, pace, intensity="ACTIVE"):
    return {"duration": seconds, "averageSpeed": 1000 / pace, "intensityType": intensity}


assert tag(run("Easy 400m elevation")) == "Easy"
for name in ("Route 800", "200 km milestone", "Speedway loop"):
    assert tag(run(name)) == "Run", name
for name in ("6 × 400m", "10x400", "400m repeats"):
    assert tag(run(name)) == "Speedwork", name
assert tag(run("Tempo session")) == "Tempo"
assert tag(run("Track race", 1.5, 260)) == "Run"
assert tag(run("Pre-race warm-up", 1.5)) == "Warmup"
assert tag(run("Track", 1.5, lapDTOs=[lap(240, 390, "WARM_UP")])) == "Warmup"
assert tag(run("Track", 1.5, lapDTOs=[lap(180, 390, "WARMUP"), lap(180, 300)])) == "Run"
assert tag(run("Easy", 11.999)) == "Easy"
assert tag(run("Easy", 12)) == "LSD"
steady = run("Long steady", 15, 313, anaerobicTrainingEffect=1.5)
assert tag(steady) == "Race Pace Long"
assert tag(run("Long", 12, 328)) == "Race Pace Long"
assert tag(run("Long", 12, 329)) == "Long Run"
assert tag(run("Long", 12, 303)) == "Long Run"
assert tag(run("Long tempo", 12, 303)) == "Tempo Long"
assert tag(run("Long", 12), 0) == "Long Run"

client = Mock()
for laps, expected in [
    ([lap(299, 295)], "Race Pace Long"),
    ([lap(180, 295), lap(120, 301)], "Tempo Long"),
    ([lap(65, 296), lap(90, 400), lap(65, 296)], "Tempo Long"),
    ([lap(35, 296), lap(90, 400), lap(35, 296)], "Race Pace Long"),
]:
    client.get_activity_splits.return_value = {"lapDTOs": laps}
    enriched = shared._with_tag_laps(client, steady, goal)
    assert tag(enriched) == expected
    assert shared._with_tag_laps(client, enriched, goal) is enriched
client.get_activity_splits.side_effect = TimeoutError
assert tag(shared._with_tag_laps(client, steady, goal)) == "Race Pace Long"
assert tag(shared._with_tag_laps(client, run("Track race", 1.5), goal)) == "Run"
print("Activity tag conditions and Garmin lap fallbacks passed.")

# Screenshot-like summaries: the runner's goal is 4:58/km.
for distance, pace, hr in [(5.18, 293, 169), (6.01, 295, 168), (7.03, 293, 174)]:
    assert tag(run("Cheras Running", distance, pace, averageHR=hr), 1000 / 298) == "Race Pace"
assert tag(run("Cheras Running", 5, 349), 1000 / 298) == "Run"
assert tag(run("Running", trainingEffectLabel="LACTATE_THRESHOLD")) == "Tempo"
assert tag(run("Running", trainingEffectLabel="RECOVERY")) == "Recovery"
assert tag(run("Running", duration=1800, hrTimeInZone_2=1600)) == "Easy"
assert tag(run("Running", duration=1800, hrTimeInZone_2=60)) == "Run"
assert tag(run("Running", lapDTOs=[lap(120, 285), lap(60, 400, "RECOVERY"), lap(120, 285)])) == "Speedwork"
assert tag(run("Running", lapDTOs=[lap(300, 330), lap(300, 330)])) == "Run"
