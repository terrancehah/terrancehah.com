"""One run's laps, stops and zones as the lines the coach reads.

Shared by the coach's read of one run (activities.py) and the coach chat
(_coach_chat.py), so both see a run the same way.
"""

from datetime import datetime, timedelta

from lib._shared import RUNNING_TYPES, TRAIL_TYPES, _format_finish_time, _format_pace_per_km

# Garmin's name for a lap's part in a workout -> the coach's. ACTIVE is left out
# because ordinary automatic kilometre laps carry it too (see _lap_lines).
LAP_STAGES = {"WARMUP": "warm-up", "INTERVAL": "work", "RECOVERY": "recovery",
              "REST": "recovery", "COOLDOWN": "cooldown"}
# A shorter pause is a watch hiccup or a road crossing, not a stop worth reading.
MIN_STOP_SEC = 10


def _clock(seconds) -> str:
    return _format_finish_time((seconds or 0) / 60)


# A lap this few beats into a zone is on its edge, not a change of effort.
ZONE_EDGE_BPM = 5


def _zone_label(hr, zones) -> str:
    """" (Z2)" for a heart rate inside the runner's own zones, " (top of Z2)"
    for one only just past it, else ""."""
    reached = [z for z in zones if hr >= z["min"]]
    if not reached:
        return ""
    zone = max(reached, key=lambda z: z["zone"])
    if len(reached) > 1 and hr - zone["min"] < ZONE_EDGE_BPM:
        return f" (top of Z{zone['zone'] - 1})"
    return f" (Z{zone['zone']})"


def _lap_lines(laps, zones, is_trail: bool = False) -> list[str]:
    """The run's laps in order, one line each, with their stops worked out.

    Times are the watch's timer, as everywhere else in Pacey. Garmin's separate
    "moving" time also drops slow uphill walking, so it reads climbs as stops
    and gives paces that disagree with the run's own card.
    """
    stages = [LAP_STAGES.get(str(lap.get("intensityType") or "").upper().replace("_", "")) for lap in laps]
    is_workout = any(stages)
    lines = []
    for lap, stage in zip(laps, stages):
        distance = lap.get("distance") or 0
        running = lap.get("duration") or 0
        elapsed = lap.get("elapsedDuration") or running
        # The few metres left after the last full kilometre say nothing.
        if distance < 50 and max(running, elapsed) < 20:
            continue
        bits = [f"{distance / 1000:.2f} km"]
        if distance >= 100 and running > 0 and not is_trail:
            bits.append(f"{_format_pace_per_km(distance / running)}/km")
        else:
            bits.append(f"{_clock(running or elapsed)} long")
        if lap.get("averageHR"):
            hr = round(lap["averageHR"])
            peak = f", max {round(lap['maxHR'])}" if lap.get("maxHR") else ""
            bits.append(f"HR {hr}{_zone_label(hr, zones)}{peak}")
        if round(lap.get("elevationGain") or 0) > 0:
            bits.append(f"+{round(lap['elevationGain'])} m")
        if elapsed - running >= MIN_STOP_SEC:
            bits.append(f"stopped {_clock(elapsed - running)}")
        if is_workout:
            bits.append(stage or "work")
        lines.append(f"{len(lines) + 1}. " + " | ".join(bits))
    return lines


def _halves_line(laps) -> str:
    """How the first half of a run compared with the second, worked out here
    because the coach otherwise guesses at a fast or slow start."""
    laps = [lap for lap in laps if (lap.get("distance") or 0) >= 100 and (lap.get("duration") or 0) > 0]
    if len(laps) < 4:
        return ""
    middle = len(laps) // 2
    first, second = (_format_pace_per_km(sum(lap["distance"] for lap in half) / sum(lap["duration"] for lap in half))
                     for half in (laps[:middle], laps[middle:]))
    return f"Laps 1-{middle} averaged {first}/km, laps {middle + 1}-{len(laps)} averaged {second}/km."


def _runs_before(activity: dict, recent) -> list[dict]:
    """The runs of the three days before this one, newest first."""
    start = str(activity.get("start_time") or "")
    try:
        since = (datetime.strptime(start[:10], "%Y-%m-%d") - timedelta(days=3)).strftime("%Y-%m-%d")
    except ValueError:
        return []
    runs = [a for a in recent or []
            if (a.get("type") or "").lower() in RUNNING_TYPES | TRAIL_TYPES
            and str(a.get("id")) != str(activity.get("id"))
            and since <= str(a.get("start_time") or "") < start]
    return sorted(runs, key=lambda a: a["start_time"], reverse=True)[:4]
