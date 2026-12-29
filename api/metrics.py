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
    _compute_weekly_mileage, _fetch_run_window, _long_efforts, _race_names, _get_race_history,
    _save_fitness_snapshot, ALLOWED_ACTIVITY_TYPES,
    _garmin_last_sync, _garmin_sync_fingerprint, _prefetch_tag_laps,
    _over_limit, _hashed,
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


def _fetch_vitals(client, synced_at: str | None) -> dict:
    """Rebuild step 1: the Today's Metrics card from Garmin's daily endpoints.

    One step of the rebuild, kept separate so it can later run on its own.
    `synced_at` is the watch upload time the caller already read.
    """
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
    metrics["synced_at"] = synced_at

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

    return metrics


def _add_weekly_stats(metrics: dict, summaries) -> None:
    """Rebuild step 2a: last-7-days totals on the vitals card.

    Reads the newest 30 of the activity summaries the rebuild already fetched,
    instead of asking Garmin for the same list a second time.
    """
    # Weekly stats
    try:
        activities = [a for a in (summaries or [])[:30]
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


def _build_activity_cards(client, summaries, classification_pace_ms: float, race_names=None) -> dict:
    """Rebuild step 2b: the finished activity list and weekly mileage cards.

    Returns the bundle fields /activities and mode=mileage serve as-is.
    Raises on failure so the caller can leave the bundle unmarked.
    """
    # Slim UI list — filtered to allowed activity types (running +
    # cross-training) so the activities page only shows relevant sports.
    # The classification pace is passed so each activity carries its
    # run_tag (computed by the same single classifier the AI lap-selection
    # uses).
    raw_activities = []
    source_offsets = []
    # Saved laps for every run in one MGET — a finished run's laps never
    # change, so only runs Pacey has never seen reach Garmin below.
    _prefetch_tag_laps(client, summaries, classification_pace_ms)
    for position, activity in enumerate(summaries, start=1):
        type_key = ((activity.get("activityType") or {}).get("typeKey") or "").lower()
        if type_key in ALLOWED_ACTIVITY_TYPES:
            activity = _with_tag_laps(client, activity, classification_pace_ms)
            summaries[position - 1] = activity
            raw_activities.append(activity)
            source_offsets.append(position)
    ui_activities = [_slim_activity(a, classification_pace_ms) for a in raw_activities]
    run_window = _fetch_run_window(client)
    return {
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
        "weekly_mileage": [] if run_window is None else _compute_weekly_mileage(run_window),
        # The longest runs and races the 30-activity AI list may no longer hold.
        "long_efforts": _long_efforts(raw_activities if run_window is None else run_window, race_names),
    }


def _build_ai_payload(client, summaries, goal_pace_ms: float) -> dict:
    """Rebuild step 3: physiological trends + lap-detailed activities for the AI.

    Raises on failure; the caller keeps the UI cards already saved.
    """
    physio = _fetch_physio_trends(client, days=60)
    # Fetch the AI activities (with lap details for speedwork sessions)
    ai_activities = _fetch_activities_for_ai(client, limit=30, goal_pace_ms=goal_pace_ms, summaries=summaries)
    return {"activities": ai_activities, "physio": physio}


def _saved_bundle_is_current(saved, fingerprint) -> bool:
    """Whether the saved bundle can be served without asking Garmin again.

    Only a complete bundle (finished metrics card + AI payload) built against
    the very same sync fingerprint counts. An unknown fingerprint (Garmin could
    not answer the light check) never matches, so it rebuilds as before.
    """
    return bool(
        fingerprint
        and isinstance(saved, dict)
        and saved.get("fingerprint") == fingerprint
        and isinstance(saved.get("metrics_card"), dict)
        and saved.get("activities") is not None
    )


@app.get("/")
async def metrics(token: str = "", refresh: str = ""):
    """Fetch aggregated performance metrics — Bodily patterns for Garmin data.

    Serves the runner's saved Garmin bundle when Garmin shows nothing new since
    it was built, and rebuilds it otherwise. `refresh=1` forces a rebuild.
    """
    client = _get_garmin_client(token)

    # Device name + account email from the session. The email keys the
    # runner's saved Garmin data, so every login and device shares it.
    sess = _get_session(token)
    email = sess.get("email", "")
    goal_pace_ms = _compute_goal_pace_ms(sess.get("race_goal"))
    # The UI's easy/steady tags compare against the goal pace when a race is
    # set and against the latest actual finish once there is none — the same
    # baseline /activities reports, kept in the bundle so readers can spot a
    # changed reference and re-tag from raw data.
    classification_pace_ms = _classification_pace_ms(sess)

    # When the watch last uploaded to Garmin — the only meaningful "sync" time
    # for the vitals label. Deliberately not our own fetch time: if the watch has
    # not synced, checking again returns the same numbers, so when Pacey checked
    # says nothing about how fresh the readings are. Read before the heavy scans
    # below so a rate-limited metric call cannot rob the label of its value.
    synced_at = _garmin_last_sync(client)

    # The light "anything new?" check: watch upload time + newest activity id,
    # plus the inputs that change what the bundle holds — the server day (the
    # 7-day lookback, weekly buckets and 60-day trends all slide with it) and
    # the two pace baselines the tags and AI lap selection are built against.
    sync = _garmin_sync_fingerprint(client, synced_at)
    fingerprint = None
    if sync:
        fingerprint = dict(
            sync,
            day=date.today().isoformat(),
            goal_pace_ms=round(goal_pace_ms or 0, 4),
            classification_pace_ms=round(classification_pace_ms or 0, 4),
        )

    force = refresh in ("1", "true", "yes")
    saved = _get_cached_garmin_data(token, email)
    # Forced rebuilds cost 10-40 Garmin calls each. Past the hourly limit the
    # saved card is served, current or not; with none, this rebuilds as usual.
    over_limit = (force and _over_limit(f"refresh:{_hashed(email or token)}", 30, 3600)
                  and isinstance((saved or {}).get("metrics_card"), dict))
    if over_limit or (not force and _saved_bundle_is_current(saved, fingerprint)):
        # Nothing new on Garmin: hand back the finished card as it was built.
        card = dict(saved["metrics_card"])
        card["device_name"] = sess.get("device_name", "")
        card["synced_at"] = synced_at or card.get("synced_at")
        card["source"] = "saved"
        return JSONResponse(content={"metrics": card})

    # --- Rebuild: something changed on Garmin (or nothing was saved yet). ---
    metrics = _fetch_vitals(client, synced_at)
    metrics["device_name"] = sess.get("device_name", "")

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
    summaries = None
    bundle = None
    try:
        # Fetch well past the 20 the UI page shows: coach-plan reads this list
        # over an 8-week fitness window (FITNESS_WINDOW_DAYS) so the endurance
        # verdict rests on several long runs, not just the last couple. The
        # vitals card's weekly totals read the newest 30 of the same list.
        summaries = client.get_activities(0, 60)
        _add_weekly_stats(metrics, summaries)
        bundle = _build_activity_cards(client, summaries, classification_pace_ms,
                                       _race_names(sess.get("race_goal"), _get_race_history(email)))
        _cache_garmin_data(token, bundle, email)
    except Exception:
        # Best-effort — on failure /activities and mode=mileage fall back to
        # fetching directly from Garmin.
        bundle = None

    # Then fetch and cache the AI payload (physiological trends + lap-detailed
    # activities) for ai-radar.py, merging into the entry written above.
    # Best-effort: a failure here degrades the AI radar but must not clear the
    # UI data already cached.
    try:
        ai_payload = _build_ai_payload(client, summaries, goal_pace_ms)
        # The same 60-day trends, slimmed to [date, value] pairs, for the
        # dashboard's Body & Recovery cards. Already fetched for the AI, so
        # showing them costs no extra Garmin call.
        metrics["trends"] = _dashboard_trends(ai_payload["physio"])
        # Pacey's own fetch time. Kept for diagnostics only — it answers "did
        # the check run", not "when did Garmin last hear from the watch", and
        # must never be shown as the sync time.
        metrics["fetched_at"] = datetime.now().isoformat()
        cached = bundle if bundle is not None else (_get_cached_garmin_data(token, email) or {})
        cached.update(ai_payload)
        if bundle is not None:
            # Every step succeeded: save the finished card with its sync
            # fingerprint so the next visit (any device) can hand it straight
            # back while Garmin has nothing new.
            cached["metrics_card"] = {k: v for k, v in metrics.items() if k != "device_name"}
            cached["fingerprint"] = fingerprint
        else:
            # The activity cards failed, so whatever list is saved is older
            # than this rebuild — leave it unmarked and rebuild next visit.
            cached.pop("fingerprint", None)
        _cache_garmin_data(token, cached, email)
        # Mirror the same activity history under an email key. The fitness
        # snapshot predates the runner-keyed bundle; coach-plan and onboarding
        # still read it first. Sharing the inputs keeps the trajectory
        # identical across devices without ever storing the (transient)
        # verdict itself.
        _save_fitness_snapshot(email, cached.get("ui_activities") or [], ai_payload["activities"])
    except Exception:
        # Cache population is best-effort — if it fails, ai-radar.py will
        # fall back to fetching directly from Garmin
        pass

    # Pacey's own fetch time (diagnostics only, never shown) — see above.
    metrics.setdefault("fetched_at", datetime.now().isoformat())

    metrics["source"] = "garmin"
    return JSONResponse(content={"metrics": metrics})
