"""GET /api/metrics — Fetch aggregated performance metrics from Garmin."""

from fastapi.responses import JSONResponse
from datetime import datetime, date, timedelta
import math
# Add the api/ directory to Python's search path so lib._shared can be found
# when running as a Vercel serverless function (cwd is project root, not api/)
import sys, os
sys.path.append(os.path.dirname(os.path.abspath(__file__)))

from lib._shared import (
    _with_tag_laps, _get_garmin_client, _get_session, create_app,
    _fetch_physio_trends, _fetch_activities_for_ai, _cache_garmin_data,
    _get_cached_garmin_data, _compute_goal_pace_ms, _slim_activity,
    _classification_pace_ms,
    _compute_weekly_mileage, _save_fitness_snapshot, ALLOWED_ACTIVITY_TYPES,
    _garmin_last_sync,
)

# create_app() wraps the app with prefix-stripping + CORS middleware for
# Vercel file-based mode (strips /api/metrics so routes at "/" match)
app = create_app("metrics")


def _dashboard_trends(physio: dict) -> dict:
    """Slim the physio trends to what the dashboard charts draw.

    Each series is a date-sorted list of [YYYY-MM-DD, value] pairs; a series
    Garmin did not return is an empty list, so the UI can hide that line.
    """
    def series(key, field):
        rows = (physio or {}).get(key) or []
        pairs = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            value = row.get(field)
            day = str(row.get("date") or "")[:10]
            if value is None or not day:
                continue
            try:
                pairs.append([day, round(float(value), 1)])
            except (TypeError, ValueError):
                continue
        pairs.sort(key=lambda p: p[0])
        return pairs

    return {
        "hrv": series("hrv_trend", "last_night_avg"),
        "resting_hr": series("rhr_trend", "resting_hr"),
        "sleep_score": series("sleep_trend", "sleep_score"),
        "vo2max": series("vo2max_trend", "vo2max"),
        "endurance_score": series("endurance_trend", "endurance_score"),
    }


@app.get("/")
async def metrics(token: str = ""):
    """Fetch aggregated performance metrics — Bodily patterns for Garmin data."""
    client = _get_garmin_client(token)
    today = date.today().isoformat()
    # How far back each metric scans for its latest available value (newest
    # first). Garmin often has no data for today yet (e.g. before the watch
    # syncs) or for rest days, so we search recent history rather than only
    # today/yesterday — each metric shows the newest value it can find.
    LOOKBACK_DAYS = 7
    recent_dates = [
        (date.today() - timedelta(days=i)).isoformat()
        for i in range(LOOKBACK_DAYS)
    ]

    metrics = {
        "vo2max": None, "vo2max_date": None, "fitness_age": None,
        "training_readiness_score": None, "training_readiness_level": None,
        "recovery_time_hrs": None, "hrv_status": None, "hrv_last_night_avg": None,
        "hrv_weekly_avg": None, "resting_hr": None, "body_battery": None,
        "sleep_score": None, "stress_level": None,
        "weekly_distance": 0, "weekly_duration": 0, "weekly_runs": 0,
        "total_activities": 0, "device_name": "",
        # Date of the most recent data across all metrics. Fallback for the
        # vitals label when Garmin exposes no device upload time.
        "metrics_date": None,
        # When the watch last uploaded to Garmin (ISO, UTC) — the vitals label's
        # primary source. Read up front, below.
        "synced_at": None,
    }

    # When the watch last uploaded to Garmin — the only meaningful "sync" time
    # for the vitals label. Deliberately not our own fetch time: if the watch has
    # not synced, checking again returns the same numbers, so when Pacey checked
    # says nothing about how fresh the readings are. Read before the heavy scans
    # below so a rate-limited metric call cannot rob the label of its value.
    metrics["synced_at"] = _garmin_last_sync(client)

    # VO2max — scans the lookback window (newest → oldest), shows the latest value found
    try:
        for qdate in recent_dates:
            # Isolate each date: Garmin may error on dates with no data, and
            # one bad date must not abort the scan of older dates
            try:
                mm = client.get_max_metrics(qdate)
            except Exception:
                continue
            vo2_val = None
            if isinstance(mm, list) and mm:
                vo2_val = mm[0].get("generic", {}).get("vo2MaxValue")
            elif isinstance(mm, dict):
                vo2_val = mm.get("generic", {}).get("vo2MaxValue")
            if vo2_val is not None:
                metrics["vo2max"] = vo2_val
                metrics["vo2max_date"] = qdate
                break
    except Exception:
        pass

    # Fitness Age — floored to nearest 0.5; scans lookback window (newest first)
    try:
        for qdate in recent_dates:
            # Isolate each date so an error on one date doesn't skip older dates
            try:
                age_data = client.get_fitnessage_data(qdate)
            except Exception:
                continue
            if isinstance(age_data, dict):
                fitness_age = age_data.get("fitnessAge")
                if fitness_age is not None:
                    metrics["fitness_age"] = math.floor(fitness_age * 2) / 2
                    break
    except Exception:
        pass

    # Training readiness — scans lookback window (newest first)
    try:
        for qdate in recent_dates:
            # Isolate each date so an error on one date doesn't skip older dates
            try:
                tr = client.get_training_readiness(qdate)
            except Exception:
                continue
            if isinstance(tr, list) and tr:
                score = tr[0].get("score")
                if score is not None:
                    metrics["training_readiness_score"] = score
                    metrics["training_readiness_level"] = tr[0].get("level")
                    # Garmin's training readiness API returns recoveryTime
                    # in MINUTES (not seconds), so divide by 60 to get hours.
                    # Dividing by 3600 would under-report by 60x.
                    recovery_min = tr[0].get("recoveryTime", 0)
                    metrics["recovery_time_hrs"] = round(recovery_min / 60, 1) if recovery_min else None
                    break
    except Exception:
        pass

    # HRV — scans lookback window (newest first)
    try:
        for qdate in recent_dates:
            # Isolate each date so an error on one date doesn't skip older dates
            try:
                hrv = client.get_hrv_data(qdate)
            except Exception:
                continue
            if isinstance(hrv, dict) and "hrvSummary" in hrv:
                s = hrv["hrvSummary"]
                avg = s.get("lastNightAvg") or s.get("weeklyAvg")
                if avg is not None:
                    metrics["hrv_last_night_avg"] = s.get("lastNightAvg")
                    metrics["hrv_weekly_avg"] = s.get("weeklyAvg")
                    metrics["hrv_status"] = s.get("status")
                    break
    except Exception:
        pass

    # Body Battery — scans lookback window (newest first)
    try:
        for qdate in recent_dates:
            # Isolate each date so an error on one date doesn't skip older dates
            try:
                bb = client.get_body_battery(qdate)
            except Exception:
                continue
            if isinstance(bb, list) and bb:
                values = bb[0].get("bodyBatteryValuesArray", [])
                for pair in reversed(values):
                    if len(pair) >= 2 and pair[1] is not None:
                        metrics["body_battery"] = pair[1]
                        break
                if metrics["body_battery"] is not None:
                    break
    except Exception:
        pass

    # Sleep Score — scans lookback window (newest first)
    try:
        for qdate in recent_dates:
            # Isolate each date so an error on one date doesn't skip older dates
            try:
                sleep = client.get_sleep_data(qdate)
            except Exception:
                continue
            if isinstance(sleep, dict):
                overall = sleep.get("sleepScores", {}).get("overall")
                if isinstance(overall, dict):
                    score = overall.get("value")
                elif isinstance(overall, (int, float)):
                    score = overall
                else:
                    dto = sleep.get("dailySleepDTO", {})
                    overall = dto.get("sleepScores", {}).get("overall", {})
                    score = overall.get("value") if isinstance(overall, dict) else overall
                if score is not None:
                    metrics["sleep_score"] = score
                    break
    except Exception:
        pass

    # Stress Level — scans lookback window (newest first)
    try:
        for qdate in recent_dates:
            # Isolate each date so an error on one date doesn't skip older dates
            try:
                stress = client.get_all_day_stress(qdate)
            except Exception:
                continue
            if isinstance(stress, dict):
                avg = stress.get("avgStressLevel")
                if avg is not None and avg > 0:
                    metrics["stress_level"] = avg
                    break
    except Exception:
        pass

    # Resting HR — scans the lookback window (newest first)
    try:
        for qdate in recent_dates:
            # Isolate each date: get_user_summary raises when a date has no
            # data, so without this, one error would skip the older dates
            try:
                summary = client.get_user_summary(qdate)
            except Exception:
                continue
            rhr = summary.get("restingHeartRate")
            if rhr is not None:
                metrics["resting_hr"] = rhr
                break
    except Exception:
        pass

    # Device name from session
    sess = _get_session(token)
    metrics["device_name"] = sess.get("device_name", "")
    # Account email — used below to mirror the activity history under an
    # email key so every device computes the trajectory from the same inputs.
    email = sess.get("email", "")

    # Determine metrics_date — the most recent date that data was
    # successfully fetched from. Each metric scans the lookback window
    # (newest first), so the label is metric-wise: it reflects that SOME
    # metric found data today, even if individual values came from older
    # dates within the window. VO2max has its own date field (vo2max_date).
    if metrics["vo2max_date"]:
        metrics["metrics_date"] = metrics["vo2max_date"]
    # For all other metrics, they were fetched from within the lookback
    # window. If any metric has a value, we know at least one date worked.
    has_any_metric = any([
        metrics["fitness_age"], metrics["training_readiness_score"],
        metrics["hrv_last_night_avg"], metrics["body_battery"],
        metrics["sleep_score"], metrics["stress_level"],
        metrics["resting_hr"],
    ])
    if has_any_metric:
        # Simplest approach: use today if any metric has data, since the
        # fallback loop scans newest first and breaks on success.
        metrics["metrics_date"] = today
    elif metrics["metrics_date"] is None:
        # No metrics found at all — leave as None
        pass

    # Weekly stats
    try:
        activities = [a for a in client.get_activities(0, 30)
                      if ((a.get("activityType") or {}).get("typeKey") or "").lower() != "trail_running"]
        metrics["total_activities"] = len(activities)
        now = datetime.now()
        week_ago = now.timestamp() - 7 * 86400
        weekly_acts = []
        for a in activities:
            start_str = a.get("startTimeLocal") or a.get("startTimeGMT") or ""
            try:
                act_dt = datetime.strptime(start_str[:19], "%Y-%m-%d %H:%M:%S")
                if act_dt.timestamp() > week_ago:
                    weekly_acts.append(a)
            except (ValueError, IndexError):
                continue
        metrics["weekly_runs"] = len(weekly_acts)
        metrics["weekly_distance"] = round(sum(a.get("distance", 0) for a in weekly_acts) / 1000, 1)
        metrics["weekly_duration"] = round(sum(a.get("duration", 0) for a in weekly_acts) / 3600, 1)
    except Exception:
        pass

    # Fetch and cache physiological trends + activities for ai-radar.py.
    # This runs inside the same Garmin session as the metrics above, so we
    # avoid triggering additional rate-limit counters when ai-radar.py,
    # /activities, or /weekly-mileage fire later in the same page load —
    # they read from Redis instead of making their own Garmin calls.
    # The bundle now also caches the UI activity list and weekly mileage so
    # those endpoints serve from cache (0 extra logins / Garmin calls).
    # Cache the UI activity list + weekly mileage FIRST, independently of the
    # fragile physiological/AI fetches below. /activities and mode=mileage read
    # these straight from the cache, so they must be present even when the AI
    # payload fails — otherwise those endpoints log into Garmin themselves,
    # which is exactly the concurrent-login race this ordering avoids.
    goal_pace_ms = _compute_goal_pace_ms(sess.get("race_goal"))
    # The UI's easy/steady tags compare against the goal pace when a race is
    # set and against the latest actual finish once there is none — the same
    # baseline /activities reports, kept in the bundle so readers can spot a
    # changed reference and re-tag from raw data.
    classification_pace_ms = _classification_pace_ms(sess)
    summaries = None
    try:
        # Slim UI list — filtered to allowed activity types (running +
        # cross-training) so the activities page only shows relevant sports.
        # The classification pace is passed so each activity carries its
        # run_tag (computed by the same single classifier the AI lap-selection
        # uses).
        # Fetch well past the 20 the UI page shows: coach-plan reads this list
        # over an 8-week fitness window (FITNESS_WINDOW_DAYS) so the endurance
        # verdict rests on several long runs, not just the last couple.
        summaries = client.get_activities(0, 60)
        raw_activities = []
        source_offsets = []
        for position, activity in enumerate(summaries, start=1):
            type_key = ((activity.get("activityType") or {}).get("typeKey") or "").lower()
            if type_key in ALLOWED_ACTIVITY_TYPES:
                activity = _with_tag_laps(client, activity, classification_pace_ms)
                summaries[position - 1] = activity
                raw_activities.append(activity)
                source_offsets.append(position)
        ui_activities = [_slim_activity(a, classification_pace_ms) for a in raw_activities]
        weekly_mileage = _compute_weekly_mileage(client, weeks=12)
        _cache_garmin_data(token, {
            "ui_activities": ui_activities,
            # The unrounded Garmin summaries the tags were built from —
            # /activities re-classifies these when the pace baseline moves
            # instead of re-deriving tags from already-rounded values.
            "ui_activity_summaries": raw_activities,
            "ui_source_offsets": source_offsets,
            "ui_scanned_count": len(summaries),
            # The baseline the cached tags were computed against.
            "classification_pace_ms": classification_pace_ms,
            "structured_run_tags": True,
            "weekly_mileage": weekly_mileage,
        })
    except Exception:
        # Best-effort — on failure /activities and mode=mileage fall back to
        # fetching directly from Garmin.
        pass

    # Then fetch and cache the AI payload (physiological trends + lap-detailed
    # activities) for ai-radar.py, merging into the entry written above.
    # Best-effort: a failure here degrades the AI radar but must not clear the
    # UI data already cached.
    try:
        physio = _fetch_physio_trends(client, days=60)
        # The same 60-day trends, slimmed to [date, value] pairs, for the
        # dashboard's Body & Recovery cards. Already fetched for the AI, so
        # showing them costs no extra Garmin call.
        metrics["trends"] = _dashboard_trends(physio)
        # Fetch the AI activities (with lap details for speedwork sessions)
        ai_activities = _fetch_activities_for_ai(client, limit=30, goal_pace_ms=goal_pace_ms, summaries=summaries)
        cached = _get_cached_garmin_data(token) or {}
        cached.update({"activities": ai_activities, "physio": physio})
        _cache_garmin_data(token, cached)
        # Mirror the same activity history under an email key. The Garmin cache
        # above is keyed by session token, so without this a second device (or
        # one whose cache expired) would show a stale fitness card and no
        # trajectory at all. Sharing the inputs keeps the trajectory identical
        # across devices without ever storing the (transient) verdict itself.
        _save_fitness_snapshot(email, cached.get("ui_activities") or [], ai_activities)
    except Exception:
        # Cache population is best-effort — if it fails, ai-radar.py will
        # fall back to fetching directly from Garmin
        pass

    # Pacey's own fetch time. Kept for diagnostics only — it answers "did the
    # check run", not "when did Garmin last hear from the watch", and must never
    # be shown as the sync time.
    metrics["fetched_at"] = datetime.now().isoformat()

    return JSONResponse(content={"metrics": metrics})
