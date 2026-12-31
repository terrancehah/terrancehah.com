"""Shared module for all race-goal API endpoints.

This file lives in api/lib/ so Vercel doesn't treat it as a serverless
function (only .py files directly in api/ become functions). It contains
the session store (backed by Upstash Redis), Garmin client helpers, and
Pydantic models used across all race-goal endpoint files.

Session storage architecture:
  In Vercel's file-based serverless mode, each api/*.py file is a separate
  function with its own isolated memory and /tmp directory. To share session
  state across functions, we use Upstash Redis as an external store. Only
  serializable data (credentials, race goal, profile info) is stored — the
  live Garmin client object is re-created from credentials on each request
  that needs it (see _get_garmin_client).

  For local development without Redis configured, an in-memory dict fallback
  is used automatically when UPSTASH env vars are not present.
"""

import os
import hashlib
import json
import re
import threading
import time
import uuid
import traceback
from datetime import datetime, date, timedelta, timezone
from typing import Dict, Optional
from urllib.parse import parse_qsl, urlencode
from pydantic import BaseModel
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from dotenv import load_dotenv
from openai import AsyncOpenAI
from garminconnect import (
    Garmin,
    GarminConnectConnectionError,
    GarminConnectAuthenticationError,
    GarminConnectTooManyRequestsError,
)
from lib._goal_suggestions import latest_race_reference


class _StripPrefixMiddleware:
    """ASGI middleware that strips path prefixes ending with the function name.

    In Vercel file-based mode, the full request path is passed to each
    function's ASGI app. For direct routes this is /api/<function_name>; for
    rewritten routes (e.g. /projects/pacey/api/<function_name>)
    Vercel passes the ORIGINAL pre-rewrite path. Both need to be stripped
    down to "/" so routes defined at @app.get("/") or @app.post("/") match.

    This middleware strips any prefix that ends with /<function_name>,
    handling both direct /api/<name> and rewritten /projects/.../api/<name>
    paths.
    """

    def __init__(self, app, function_name):
        self.app = app
        # The suffix to match: e.g. "/check-session"
        self.suffix = f"/{function_name}"

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            path = scope.get("path", "")
            # If the path ends with /<function_name>, strip the entire path
            # down to "/" so routes at @app.get("/") match. This handles both
            # direct /api/<name> and rewritten /projects/.../api/<name> paths
            # since Vercel passes the original pre-rewrite path to the function.
            if path.endswith(self.suffix):
                scope["path"] = "/"
                scope["raw_path"] = b"/"
        await self.app(scope, receive, send)


# The largest legitimate Pacey body is the distilled race-course record (200
# route points, a 180-bucket profile, the climbs): some tens of KB. 1 MiB leaves
# well over ten times that. The posture analyser takes photos and enforces its
# own 4 MiB, so it is let through to do that itself.
MAX_BODY_BYTES = 1024 * 1024
_BODY_LIMITS = {"analyse": 5 * 1024 * 1024}


class _RequestGuardMiddleware:
    """Keeps session tokens out of URLs and oversized bodies out of memory.

    An `Authorization: Bearer <token>` header is copied into the query string as
    `token` (replacing any there), so the GET/DELETE handlers need no change.
    The scope is copied first, so the outer request line never carries it.

    The body is counted as it streams in (Content-Length alone can lie or be
    absent), then replayed to the app.
    """

    def __init__(self, app, max_body):
        self.app = app
        self.max_body = max_body

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = dict(scope.get("headers") or [])
        scheme, _, token = headers.get(b"authorization", b"").decode("latin-1").partition(" ")
        if scheme.lower() == "bearer" and token.strip():
            pairs = [(k, v) for k, v in parse_qsl(scope.get("query_string", b"").decode("latin-1"),
                                                  keep_blank_values=True) if k != "token"]
            pairs.append(("token", token.strip()))
            scope = dict(scope, query_string=urlencode(pairs).encode("latin-1"))

        too_large = JSONResponse(status_code=413, content={"error": "That is too much data to send at once."})
        try:
            declared = int(headers.get(b"content-length", b"0"))
        except ValueError:
            declared = 0
        if declared > self.max_body:
            await too_large(scope, receive, send)
            return
        body = bytearray()
        while True:
            message = await receive()
            if message["type"] != "http.request":
                return  # the client went away
            body += message.get("body", b"")
            if len(body) > self.max_body:
                await too_large(scope, receive, send)
                return
            if not message.get("more_body"):
                break
        replayed = False

        async def replay():
            nonlocal replayed
            if replayed:
                return await receive()
            replayed = True
            return {"type": "http.request", "body": bytes(body), "more_body": False}

        await self.app(scope, replay, send)


class RateLimitExceeded(Exception):
    """A runner is over one of the limits below. Answered as a 429 by create_app.

    Deliberately not an HTTPException: handlers with a broad `except Exception`
    around an AI call must re-raise this one.
    """

    def __init__(self, message: str, retry_after: int):
        super().__init__(message)
        self.message = message
        self.retry_after = retry_after


def create_app(function_name: str) -> FastAPI:
    """Create a FastAPI app configured for Vercel file-based serverless mode.

    Wraps the app with two middlewares (CORS outermost, prefix-stripping inner):
    1. CORSMiddleware — handles cross-origin requests from the frontend.
    2. _StripPrefixMiddleware — strips any path prefix ending with
       /<function_name> so routes defined at "/" match what Vercel sends,
       whether from direct /api/<name> or rewritten /projects/.../api/<name>.

    Args:
        function_name: The filename without .py (e.g. "garmin-auth"). Used to
                       match the suffix to strip from the request path.
    """
    app = FastAPI()

    # Add prefix-stripping first (becomes inner middleware — runs after CORS,
    # before FastAPI's router sees the path).
    app.add_middleware(_StripPrefixMiddleware, function_name=function_name)

    # Header token and body size cap — inside CORS so a 413 still carries its
    # headers.
    app.add_middleware(_RequestGuardMiddleware,
                       max_body=_BODY_LIMITS.get(function_name, MAX_BODY_BYTES))

    # Add CORS second (becomes outer middleware — handles preflight OPTIONS
    # and injects CORS headers on all responses).
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "https://terrancehah.com",
        ],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # Any unhandled exception would otherwise surface as Vercel's opaque
    # non-JSON "Internal Server Error", which the client cannot parse (Safari
    # reports that as "The string did not match the expected pattern") and
    # which hides the cause. Log the traceback and answer with JSON instead.
    @app.exception_handler(RateLimitExceeded)
    async def _rate_limited(request, exc):
        return JSONResponse(
            status_code=429,
            headers={"Retry-After": str(exc.retry_after)},
            content={"error": exc.message, "rate_limited": True},
        )

    @app.exception_handler(Exception)
    async def _unhandled_exception(request, exc):
        print("".join(traceback.format_exception(type(exc), exc, exc.__traceback__)))
        return JSONResponse(
            status_code=500,
            content={"error": "Something went wrong on our side. Please try again."},
        )

    return app

# Load environment variables (from .env locally, from Vercel dashboard in production)
load_dotenv()

# --- Pydantic models ---

class GarminAuthRequest(BaseModel):
    """Credentials for a fresh login, or a code for the second step.

    Two-factor accounts take two calls: the password step answers with
    mfa_required plus an mfa_token, and the code step sends that token back with
    the code. Only one pair is used per request, so all four are optional and
    the endpoint validates.
    """
    email: str = ""
    password: str = ""
    mfa_token: str = ""
    mfa_code: str = ""

class RaceGoalRequest(BaseModel):
    purpose: str
    distance: str
    time_target: str
    race_date: str = ""
    experience: str = ""
    weekly_mileage: str = ""

class AnalysisRequest(BaseModel):
    session_token: str

# --- Redis-backed session store ---
#
# Upstash Redis is used as the shared session store so that all serverless
# functions can read/write session state. The Vercel KV / Upstash integration
# injects env vars — the exact names depend on the integration used and any
# custom prefix configured in the Vercel dashboard. We check all known names:
#   KV_REST_API_URL / KV_REST_API_TOKEN          (Vercel KV integration)
#   UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN  (Upstash direct)
#   STORAGE_REDIS_REST_URL / STORAGE_REDIS_REST_TOKEN  (custom STORAGE prefix)
_redis_url = (
    os.getenv("KV_REST_API_URL")
    or os.getenv("UPSTASH_REDIS_REST_URL")
    or os.getenv("STORAGE_REDIS_REST_URL")
)
_redis_token = (
    os.getenv("KV_REST_API_TOKEN")
    or os.getenv("UPSTASH_REDIS_REST_TOKEN")
    or os.getenv("STORAGE_REDIS_REST_TOKEN")
)

# Initialize Redis client if env vars are present (production / preview envs).
# Falls back to None for local dev — _local_sessions dict is used instead.
_redis = None
if _redis_url and _redis_token:
    from upstash_redis import Redis
    _redis = Redis(url=_redis_url, token=_redis_token)

# In-memory fallback for local development when Redis is not configured.
# This is NOT shared across processes — only use for local testing.
_local_sessions: Dict[str, dict] = {}

# Redis key prefix and session TTL (sliding expiration). Changing the version in
# the prefix signs every runner out at once: older sessions are never read again
# and expire on their own within SESSION_TTL. v2 ended all sessions from before
# the two-factor sign-in fix (December 2026).
SESSION_PREFIX = "race:session:v2:"
SESSION_TTL = 3600 * 24 * 7  # 7 days — refreshed on each successful access


# --- Recently deleted accounts ---
#
# A request still running when a runner deletes their data (a plan build takes
# up to a minute) would save its result afterwards and bring the data back, so
# every writer keyed by email skips these accounts. In memory is enough: the
# API is one process.
DELETED_MARK_TTL = 15 * 60
# normalised email -> monotonic expiry
_deleted_accounts: Dict[str, float] = {}
_deleted_accounts_lock = threading.Lock()


def _account_name(email: str) -> str:
    return str(email or "").strip().lower()


def _mark_deleted(emails) -> None:
    with _deleted_accounts_lock:
        for email in emails:
            if _account_name(email):
                _deleted_accounts[_account_name(email)] = time.monotonic() + DELETED_MARK_TTL


def _unmark_deleted(emails) -> None:
    with _deleted_accounts_lock:
        for email in emails:
            _deleted_accounts.pop(_account_name(email), None)


def _recently_deleted(email: str) -> bool:
    with _deleted_accounts_lock:
        now = time.monotonic()
        for name in [n for n, expires in _deleted_accounts.items() if expires <= now]:
            del _deleted_accounts[name]
        return _account_name(email) in _deleted_accounts


# --- Rate limits (fixed window, Redis or in-memory) ---

RATE_LIMIT_PREFIX = "race:limit:"
# key -> (count, expires_at), used without Redis or while it is failing.
_local_limits: Dict[str, tuple] = {}
# The Cloudflare server runs requests in threads of one process.
_local_limits_lock = threading.Lock()


def _hashed(value: str) -> str:
    """Emails and IP addresses never appear in a key as written."""
    return hashlib.sha256(str(value or "").strip().lower().encode()).hexdigest()[:32]


def _client_ip(request) -> str:
    if request is None:
        return "unknown"
    forwarded = (request.headers.get("x-forwarded-for") or "").split(",")[0]
    return ((request.headers.get("x-real-ip") or "").strip() or forwarded.strip()
            or (request.client.host if request.client else "unknown"))


def _over_limit(name: str, limit: int, window: int) -> int:
    """Count one use. Returns 0 when allowed, else the seconds until the window
    ends. Windows are aligned to the epoch, so an 86400 one is the UTC day.
    A Redis failure is logged and the use is counted in this process instead:
    the limit still holds per process, and a call under it is still allowed, so
    a failure never locks runners out.
    """
    now = int(time.time())
    key = f"{RATE_LIMIT_PREFIX}{name}:{now // window}"
    retry_after = window - now % window
    if _redis:
        try:
            count = _redis.incr(key)
            if count == 1:
                _redis.expire(key, window)
            return retry_after if count > limit else 0
        except Exception:
            traceback.print_exc()
    with _local_limits_lock:
        for stale in [k for k, v in _local_limits.items() if v[1] <= now]:
            _local_limits.pop(stale, None)
        count = _local_limits.get(key, (0, 0))[0] + 1
        _local_limits[key] = (count, now + retry_after)
    return retry_after if count > limit else 0


def _enforce_limit(name: str, limit: int, window: int, message: str):
    retry_after = _over_limit(name, limit, window)
    if retry_after:
        raise RateLimitExceeded(message, retry_after)


# --- AI spending limits ---
#
# A full rebuild of the longest block (182 days) is 27 week calls, 54 if every
# week needs its retry. 300 a day is about eight full rebuilds (216) plus the
# readiness, insight and recap calls.
AI_ACCOUNT_DAILY_LIMIT = 300
AI_DAILY_LIMIT = 3000
# The largest real prompts (the readiness read, or a plan week with two weeks of
# lap detail) are under 100,000 characters.
AI_PROMPT_MAX_CHARS = 400_000


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name) or default)
    except ValueError:
        return default


def _reserve_ai_call(prompt: str, account: str):
    """Call before every real OpenAI request made for a runner.

    `account` is the runner's email (the session token if there is none).
    Cached answers never reach this.
    """
    if len(prompt) > AI_PROMPT_MAX_CHARS:
        raise ValueError(f"AI prompt too large ({len(prompt)} characters)")
    _enforce_limit(f"ai:{_hashed(account)}",
                   _env_int("PACEY_AI_ACCOUNT_DAILY_LIMIT", AI_ACCOUNT_DAILY_LIMIT), 86400,
                   "You have used today's coaching requests. They reset at midnight UTC.")
    _enforce_limit("ai-all", _env_int("PACEY_AI_DAILY_LIMIT", AI_DAILY_LIMIT), 86400,
                   "The coach is fully booked for today. Please try again after midnight UTC.")


# --- Client text caps ---
#
# Free text from the browser is clipped before it is stored or put in a prompt.
# The fingerprint is the client's own copy of a whole workout, compared exactly.
_TEXT_LIMITS = {
    "name": 200, "race_name": 120, "title": 200, "description": 1000,
    "detail": 1000, "trajectory_note": 500, "fingerprint": 20_000,
}


def _clip_text(value, limit: int = 200):
    """Every string inside `value` cut to its field's cap, else to `limit`."""
    if isinstance(value, str):
        return value[:limit]
    if isinstance(value, dict):
        return {k: _clip_text(v, _TEXT_LIMITS.get(k, limit)) for k, v in value.items()}
    if isinstance(value, list):
        return [_clip_text(v, limit) for v in value]
    return value


def _save_session(token: str, data: dict, ttl: int = SESSION_TTL,
                  only_existing: bool = False):
    """Save a session to Redis (or local fallback).

    Strips the garmin_client field before saving since the Garmin client
    object is not JSON-serializable. The client is lazily re-created from the
    session's stored OAuth token bundle by _get_garmin_client when needed — a
    password is never part of a session.

    only_existing is for re-saving a session that was read earlier: a request
    still running after logout or data deletion must not bring it back.
    """
    # Remove any non-serializable fields before persisting
    clean = {k: v for k, v in data.items() if k != "garmin_client"}
    if not only_existing:
        # A new sign-in: the runner is back, so their data saves again.
        _unmark_deleted([data.get("email")])
    if _redis:
        _redis.set(f"{SESSION_PREFIX}{token}", json.dumps(clean), ex=ttl,
                   xx=only_existing)
    elif not only_existing or token in _local_sessions:
        _local_sessions[token] = clean


def _is_no_goal_marker(goal) -> bool:
    """Whether a stored persistent record is the explicit no-goal tombstone.

    The tombstone lives under the same email-keyed race-goal key as a real
    goal — it is a deliberate, account-wide "running without a goal" choice,
    NOT the absence of a goal. Missing data keeps the legacy meaning (the user
    simply has not set a goal yet), so only an explicit {"mode": "no_goal"}
    record counts.
    """
    return isinstance(goal, dict) and goal.get("mode") == "no_goal"


def _with_canonical_race_goal(sess: dict) -> dict:
    """Overlay the email-keyed race goal onto a loaded device session.

    Sessions keep a goal copy for compatibility, but the persistent email-keyed
    record is the cross-device source of truth. A copied dict keeps the local
    in-memory fallback from being mutated merely by reading it. When no
    persistent record exists, preserve the session value for legacy accounts.
    """
    email = sess.get("email", "") if isinstance(sess, dict) else ""
    if not email:
        return sess
    goal = _get_persistent_race_goal(email)
    if goal is None:
        return sess
    current = dict(sess)
    # A tombstone is an explicit opt-out, not a goal: callers get a null goal
    # plus a mode flag so the marker itself is never mistaken for race data.
    if _is_no_goal_marker(goal):
        current["race_goal"] = None
        current["goal_mode"] = "no_goal"
        return current
    current["race_goal"] = goal
    current["goal_mode"] = "race"
    return current


def _get_latest_race_reference(sess: dict) -> dict | None:
    """The runner's most recent completed race as a pace reference.

    Archived goals are supplied oldest-first with the current goal appended
    last, so a corrected result on the current goal wins a same-date tie —
    and the authored selector reads the actual finish, never the typed
    target. None when the account has no completed race at all.
    """
    if not isinstance(sess, dict):
        return None
    email = sess.get("email", "")
    goals = list(_get_race_history(email)) if email else []
    current = sess.get("race_goal")
    if isinstance(current, dict) and not _is_no_goal_marker(current):
        goals.append(current)
    return latest_race_reference(goals)


def _classification_pace_ms(sess: dict) -> float:
    """The m/s pace the UI's run tags compare against.

    An active goal's target pace wins; without one the latest completed
    race's ACTUAL finish pace stands in so history still reads sensibly
    across devices. 0 when there is neither. This is a display baseline only
    — AI race-goal, plan and readiness work keeps the real goal pace.
    """
    goal = sess.get("race_goal") if isinstance(sess, dict) else None
    goal_pace = _compute_goal_pace_ms(goal)
    if goal_pace > 0:
        return goal_pace
    ref = _get_latest_race_reference(sess)
    return ref["pace_ms"] if ref else 0


def _get_session(token: str) -> dict:
    """Retrieve a session from Redis (or local fallback).

    Raises HTTPException(401) if the token doesn't exist or has expired.
    Refreshes the TTL on each successful access (sliding expiration) so
    active sessions stay alive while inactive ones expire after 7 days.
    """
    if _redis:
        raw = _redis.get(f"{SESSION_PREFIX}{token}")
        if not raw:
            raise HTTPException(
                status_code=401,
                detail="Session expired or invalid. Please log in again."
            )
        # upstash-redis may return the value as a string or bytes
        if isinstance(raw, bytes):
            raw = raw.decode()
        sess = json.loads(raw)
        # Sliding expiration — refresh TTL on each successful access
        _redis.expire(f"{SESSION_PREFIX}{token}", SESSION_TTL)
        return _with_canonical_race_goal(sess)
    else:
        sess = _local_sessions.get(token)
        if not sess:
            raise HTTPException(
                status_code=401,
                detail="Session expired or invalid. Please log in again."
            )
        return _with_canonical_race_goal(sess)


def _update_session(token: str, updates: dict):
    """Merge updates into an existing session and re-save.

    Reads the current session, applies the updates dict, and saves back.
    Used by endpoints like onboarding that modify part of a session
    (e.g. setting race_goal after the session was created by garmin-auth).
    """
    sess = _get_session(token)
    sess.update({k: v for k, v in updates.items() if k != "garmin_client"})
    if _redis:
        # xx: a logout since the read above must not be undone.
        _redis.set(f"{SESSION_PREFIX}{token}", json.dumps(sess), ex=SESSION_TTL, xx=True)
    elif token in _local_sessions:
        _local_sessions[token] = sess


def _delete_session(token: str):
    """Remove a session from Redis (or local fallback)."""
    _token_email_memo.pop(token, None)
    if _redis:
        _redis.delete(f"{SESSION_PREFIX}{token}")
    else:
        _local_sessions.pop(token, None)


def _session_exists(token: str) -> bool:
    """Check if a session token exists without raising 401.

    Used by check-session which returns a JSON {valid: false} response
    instead of an error when the token is missing.
    """
    if _redis:
        return _redis.exists(f"{SESSION_PREFIX}{token}") > 0
    else:
        return token in _local_sessions


def _get_garmin_client(token: str) -> Garmin:
    """Re-create an authenticated Garmin client from stored session state.

    The Garmin client object cannot be serialized, so it is NOT stored in
    Redis. Sessions store the serialized OAuth token bundle (di_token +
    di_refresh_token) instead of the password; the client is re-created from
    tokens via login(tokenstore=...), which never sends the password and
    auto-refreshes the DI token.

    There is deliberately NO credential fallback here. A credential login is
    the only thing that can trigger Garmin's two-factor challenge, and this
    function runs on every background data fetch — so a fallback would mean a
    runner being asked for a code in the middle of a page refresh, for a fetch
    they never asked for. It also keeps us off Garmin's login-attempt rate
    limit. When the tokens cannot be used, this raises 401 and the runner logs
    in again through the modal, which is the one place a code is expected.

    Raises HTTPException(401) if session state is missing or login fails.
    """
    sess = _get_session(token)
    email = sess.get("email", "")
    tokens_json = sess.get("tokens")

    if not email:
        raise HTTPException(
            status_code=401,
            detail="Garmin session not found. Please log in again."
        )

    try:
        if not tokens_json:
            raise HTTPException(
                status_code=401,
                detail="Garmin session has no credentials. Please log in again."
            )
        # Token-based re-auth — no password involved. If the tokens are
        # rejected/expired, login() raises and the user re-logs in.
        client = Garmin(email)
        client.login(tokenstore=tokens_json)
        # Persist the rotated token bundle. garminconnect refreshes AND
        # rotates the DI refresh token on login, but only writes it back
        # when it was given a file path — we pass inline JSON, so without
        # this the stored refresh token would go stale and every later
        # request would fail re-auth. Best-effort, and only written when
        # it actually changed (avoids a Redis write on every request).
        try:
            refreshed = client.client.dumps()
            if refreshed and refreshed != tokens_json:
                sess["tokens"] = refreshed
                _save_session(token, sess, only_existing=True)
        except Exception:
            pass
        return client
    except HTTPException:
        raise
    except GarminConnectTooManyRequestsError:
        # Garmin is rate-limiting — a TRANSIENT condition, not an auth
        # failure. Surface 429 so callers can retry instead of prompting the
        # runner to log in again.
        raise HTTPException(
            status_code=429,
            detail="Garmin is temporarily rate-limiting requests. Please try again shortly."
        )
    except GarminConnectConnectionError:
        # Network / Garmin-side outage — also transient, not an auth failure.
        raise HTTPException(
            status_code=502,
            detail="Could not reach Garmin. Please try again shortly."
        )
    except GarminConnectAuthenticationError:
        raise HTTPException(
            status_code=401,
            detail="Garmin re-authentication failed. Please log in again."
        )
    except Exception:
        raise HTTPException(
            status_code=401,
            detail="Garmin re-authentication failed. Please log in again."
        )


# --- Garmin data cache (Redis) ---
#
# To avoid hitting Garmin's rate limits when multiple serverless functions
# (metrics.py, ai-radar.py) fire in the same page load, we cache the raw
# Garmin API responses in Redis. metrics.py fetches and caches; ai-radar.py,
# /activities, coach-plan and onboarding read from the cache instead of
# calling Garmin directly.
#
# This is separate from the session store — session stores auth/user state,
# while this cache stores Garmin data. Different keys, different lifecycles.
#
# The bundle belongs to the RUNNER, not the login: it is keyed by the Garmin
# account email, so a second device or a fresh login reads the same saved data
# instead of starting from scratch. Freshness is no longer a clock: /metrics
# stores a sync fingerprint (when the watch last uploaded + the newest activity
# id) with the bundle and only rebuilds when Garmin shows something new — see
# _garmin_sync_fingerprint. The TTL below is only housekeeping for runners who
# stop visiting.

# Cache version suffix — bump this when the cache shape changes (e.g. new
# fields, new tag logic, new filtering) so stale entries from older code
# are automatically ignored when the stored activity schema or tag rules change.
# v5: keyed by runner (email) and carries the sync fingerprint + metrics card.
GARMIN_CACHE_VERSION = "v5"
GARMIN_CACHE_PREFIX = f"race:garmin-cache:{GARMIN_CACHE_VERSION}:"
# 14 days — housekeeping only. The bundle is replaced whenever the watch syncs,
# and every dashboard load checks the fingerprint before serving it, so this
# just clears runners who stopped visiting.
GARMIN_CACHE_TTL = 3600 * 24 * 14

# token -> runner email, memoised per warm function instance. A token's email
# never changes, so this saves a Redis read on every cache access.
_token_email_memo: Dict[str, str] = {}


def _session_email(token: str) -> str:
    """The Garmin account email behind a session token, or "" when unknown.

    Reads the raw session (no race-goal overlay, no TTL refresh) because only
    the email is needed to find the runner's saved Garmin data.
    """
    if not token:
        return ""
    if token in _token_email_memo:
        return _token_email_memo[token]
    email = ""
    try:
        if _redis:
            raw = _redis.get(f"{SESSION_PREFIX}{token}")
            if raw:
                if isinstance(raw, bytes):
                    raw = raw.decode()
                email = (json.loads(raw) or {}).get("email", "") or ""
        else:
            email = (_local_sessions.get(token) or {}).get("email", "") or ""
    except Exception:
        email = ""
    if email:
        _token_email_memo[token] = email
    return email


def _garmin_cache_key(token: str, email: str = "") -> str:
    """Redis key of the runner's Garmin bundle.

    Keyed by the lower-cased account email so every login and device of the
    same runner shares one bundle. Falls back to the token only when the
    session carries no email (should not happen for a real login).
    """
    email = (email or _session_email(token) or "").strip().lower()
    if email:
        return f"{GARMIN_CACHE_PREFIX}runner:{email}"
    return f"{GARMIN_CACHE_PREFIX}token:{token}"


def _cache_garmin_data(token: str, data: dict, email: str = ""):
    """Store fetched Garmin data in Redis so other endpoints can reuse it.

    Used by metrics.py to cache activities + physiological trends so
    ai-radar.py can read them without making its own Garmin API calls.
    Falls back to in-memory dict for local dev without Redis.
    """
    email = email or _session_email(token)
    if _recently_deleted(email):
        return
    key = _garmin_cache_key(token, email)
    if _redis:
        _redis.set(key, json.dumps(data), ex=GARMIN_CACHE_TTL)
    else:
        _local_sessions[key] = data


def _get_cached_garmin_data(token: str, email: str = "") -> dict | None:
    """Read cached Garmin data from Redis. Returns None on miss.

    Does NOT raise on cache miss — callers should fall back to fetching
    directly from Garmin when this returns None.
    """
    key = _garmin_cache_key(token, email)
    if _redis:
        raw = _redis.get(key)
        if not raw:
            return None
        if isinstance(raw, bytes):
            raw = raw.decode()
        return json.loads(raw)
    else:
        return _local_sessions.get(key)


def _garmin_sync_fingerprint(client, synced_at: str | None = None) -> dict | None:
    """A cheap answer to "has Garmin got anything new since we last looked?".

    Two light calls instead of the 10-40 a full rebuild makes:
      * when the watch last uploaded (`get_device_last_used`), and
      * the id of the newest activity (`get_activities(0, 1)`), which also
        catches uploads from a second device, the phone app or manual entries.

    Pass `synced_at` when the caller already read the upload time. Returns
    None when neither signal could be read — the caller cannot tell, so it
    must not treat the saved bundle as current.
    """
    if synced_at is None:
        synced_at = _garmin_last_sync(client)
    latest_id = None
    try:
        newest = client.get_activities(0, 1) or []
        if newest and isinstance(newest[0], dict):
            latest_id = newest[0].get("activityId")
    except Exception:
        latest_id = None
    if synced_at is None and latest_id is None:
        return None
    return {"synced_at": synced_at, "latest_activity_id": latest_id}


# --- Saved lap data (Redis, per finished run) ---
#
# A finished run's laps never change, yet the dashboard used to re-download
# them for up to 60 runs on every load. Each run's laps are now saved once,
# keyed by the owning account AND Garmin's activity id, and read back in one
# MGET. The owner is essential: an activity id can arrive from the browser
# (POST /activities), so an id alone would hand one runner's paces and heart
# rates to another. With no known owner, laps are neither read nor saved.
# Three shapes are kept, one per consumer:
#   "tag"    — get_activity_splits lapDTOs trimmed to the classifier's fields
#   "laps"   — the same lapDTOs trimmed to what the coach's read of a run needs
#   "splits" — get_activity_split_summaries rows trimmed to the AI/plan fields.
#              These are totals per split type (all running, all walking, all
#              standing), not laps in order.
# Only a successful Garmin answer is saved (an empty lap list included); a
# failed call is retried next time.
# v1 entries carried no owner: they are never read again and expire on their own.
LAP_CACHE_PREFIX = "race:laps:v2:"
# One year — far beyond every window Pacey reads (60 runs, 8 weeks), so a run
# is fetched once in practice; the TTL just stops the store growing forever.
LAP_CACHE_TTL = 3600 * 24 * 365
# Process-level memo on top of Redis — laps are immutable, so a warm instance
# can keep them. Cleared wholesale if it ever grows large.
_lap_memo: Dict[str, object] = {}
_LAP_MEMO_LIMIT = 4000
_MISSING = object()


def _lap_owner(client) -> str:
    """The account a Garmin client belongs to (lower-cased email), or ""."""
    username = getattr(client, "username", None)
    return username.strip().lower() if isinstance(username, str) else ""


def _lap_key(owner: str, kind: str, activity_id) -> str:
    return f"{LAP_CACHE_PREFIX}{owner}:{kind}:{activity_id}"


def _prefetch_saved_laps(client, kind: str, activity_ids) -> None:
    """Load saved laps for many runs with one Redis MGET into the memo."""
    owner = _lap_owner(client)
    if not owner:
        return
    keys = []
    for activity_id in activity_ids:
        if activity_id is None:
            continue
        key = _lap_key(owner, kind, activity_id)
        if key not in _lap_memo and key not in keys:
            keys.append(key)
    if not keys:
        return
    if len(_lap_memo) > _LAP_MEMO_LIMIT:
        _lap_memo.clear()
    if _redis:
        try:
            values = _redis.mget(*keys)
        except Exception:
            return
        for key, raw in zip(keys, values or []):
            if raw is None:
                continue
            try:
                if isinstance(raw, bytes):
                    raw = raw.decode()
                _lap_memo[key] = json.loads(raw)
            except Exception:
                continue
    else:
        for key in keys:
            if key in _local_sessions:
                _lap_memo[key] = _local_sessions[key]


def _get_saved_laps(client, kind: str, activity_id):
    """Saved laps for one run, or _MISSING when this account has none saved."""
    owner = _lap_owner(client)
    if not owner:
        return _MISSING
    key = _lap_key(owner, kind, activity_id)
    if key in _lap_memo:
        return _lap_memo[key]
    _prefetch_saved_laps(client, kind, [activity_id])
    return _lap_memo.get(key, _MISSING)


def _save_laps(client, kind: str, activity_id, laps) -> None:
    """Save one run's laps for good (best-effort)."""
    owner = _lap_owner(client)
    if not owner or _recently_deleted(owner):
        return
    key = _lap_key(owner, kind, activity_id)
    _lap_memo[key] = laps
    try:
        if _redis:
            _redis.set(key, json.dumps(laps), ex=LAP_CACHE_TTL)
        else:
            _local_sessions[key] = laps
    except Exception:
        pass


# --- Persistent race goal store (Redis) ---
#
# Race goals are stored separately from sessions, keyed by Garmin account
# email rather than session token. This decouples the race goal from the
# session lifecycle so it survives logout, session expiry, and re-login.
# When a user logs back in, garmin-auth.py checks this store and loads the
# existing race goal into the new session, skipping onboarding.
#
# No TTL — the user explicitly set this goal and it persists indefinitely
# until they change it. A reminder popup on the frontend lets them review,
# edit, or replace it when they return.

RACE_GOAL_PREFIX = "race:goal:"


def _save_persistent_race_goal(email: str, goal: dict):
    """Store a race goal keyed by Garmin account email.

    Called by onboarding.py when the user sets or updates their race goal.
    Overwrites any previous goal for this email. No TTL — the goal persists
    until the user explicitly changes it.
    """
    if not email or _recently_deleted(email):
        return
    key = f"{RACE_GOAL_PREFIX}{email}"
    if _redis:
        _redis.set(key, json.dumps(goal))
    else:
        _local_sessions[key] = goal


def _get_persistent_race_goal(email: str) -> dict | None:
    """Read a persisted race goal by Garmin account email.

    Called by garmin-auth.py on login to check if the user already has a
    race goal from a previous session. Returns None if no goal exists.
    """
    if not email:
        return None
    key = f"{RACE_GOAL_PREFIX}{email}"
    if _redis:
        raw = _redis.get(key)
        if not raw:
            return None
        if isinstance(raw, bytes):
            raw = raw.decode()
        return json.loads(raw)
    else:
        return _local_sessions.get(key)


# --- Persistent race history (Redis, keyed by email) ---
#
# A finished race is archived here the moment a new goal replaces the old one,
# because the recap and the pre-race readiness live ON the goal and would
# otherwise be lost with it. Stored as one list under a single key rather than a
# key per race: the list is small, read whole, and capped, so a single key is
# simpler to keep in step than an index plus per-race entries.
#
# No TTL — a race the runner has run is theirs to keep.

RACE_HISTORY_PREFIX = "race:history:"
RACE_HISTORY_LIMIT = 20


def _race_history_key(goal: dict) -> str:
    """Stable identity for a race, so re-archiving never stacks duplicates."""
    goal = goal or {}
    result = goal.get("race_result") or {}
    if result:
        return "|".join([
            str(goal.get("race_date") or ""),
            str(result.get("date") or ""),
            str(result.get("duration_min") or ""),
        ])
    # A goal saved before the result was persisted can still carry a recap, whose
    # key is the result fingerprint (date|duration|distance) — use that instead.
    # Empty when there is no identity to match on at all.
    recap_key = (goal.get("race_recap") or {}).get("key") or ""
    return f"recap:{recap_key}" if recap_key else ""


def _save_race_history(email: str, history: list):
    """Write the whole history list back to Redis (or the local fallback)."""
    if not email or _recently_deleted(email):
        return
    key = f"{RACE_HISTORY_PREFIX}{email}"
    if _redis:
        _redis.set(key, json.dumps(history))
    else:
        _local_sessions[key] = history


def _get_race_history(email: str) -> list:
    """The runner's archived races, oldest first (the order they were run in)."""
    if not email:
        return []
    key = f"{RACE_HISTORY_PREFIX}{email}"
    if _redis:
        raw = _redis.get(key)
        if not raw:
            return []
        if isinstance(raw, bytes):
            raw = raw.decode()
        try:
            data = json.loads(raw)
        except (ValueError, TypeError):
            return []
        return data if isinstance(data, list) else []
    else:
        data = _local_sessions.get(key)
        return data if isinstance(data, list) else []


def _archive_race_goal(email: str, goal: dict | None):
    """File a finished race to the runner's history, newest last.

    Called just before a new goal overwrites the old one. Anything that shows the
    race was run and seen is archived — the result, the coach's read, or the
    readiness snapshot — because a goal the runner set but never raced has
    nothing to look back at. The whole goal is stored as it stood, so all three
    travel together.
    """
    if not email or not goal:
        return
    if not (goal.get("race_result") or goal.get("race_recap") or goal.get("race_readiness")):
        return
    entry = dict(goal)
    entry["archived_at"] = _now_iso()
    # Drop any entry with the same identity first, so re-archiving the same race
    # replaces it rather than stacking a duplicate. With no identity to match on
    # (a legacy goal carrying only a readiness snapshot), it is simply appended.
    key = _race_history_key(goal)
    history = _get_race_history(email)
    if key:
        history = [h for h in history if _race_history_key(h) != key]
    history.append(entry)
    # Trim from the front — the oldest races fall off the end of the log.
    if len(history) > RACE_HISTORY_LIMIT:
        history = history[-RACE_HISTORY_LIMIT:]
    _save_race_history(email, history)


# --- Activity insight cache (Redis hash, keyed by email, fielded by activity) ---
#
# The coach's read on one completed run, written on demand from the activities
# page. A finished run never changes, so the read only goes stale when Pacey's
# own way of reading runs does (ACTIVITY_INSIGHT_VERSION) — but what the run
# WAS can change: a run linked as the goal race's result needs a different read
# than the same run reviewed as training. Entries therefore carry optional
# context metadata (kind, key, snapshot) so the writer can accept a cached read
# only when it was written against the context that still resolves today, and
# there is no TTL and no blanket invalidation — a changed linkage refreshes the
# affected run's read alone.
#
# One hash per account with one field per run, rather than a key per run:
# HGET/HSET touch a single field, so a read is still O(1) and a write never has
# to read and rewrite the runner's whole history — which, with no TTL, would grow
# without bound. It also keeps the key space flat: a runner with 500 runs is one
# key, not 500.

ACTIVITY_INSIGHT_PREFIX = "race:activity-insight:"


def _now_iso() -> str:
    """The current time with its zone. The server runs in UTC, so a stamp
    without one is read by the browser as the runner's local time."""
    return datetime.now(timezone.utc).isoformat()


# Raise this when the read's data or instructions change: reads written under an
# older version are then rewritten the next time the runner asks for them.
ACTIVITY_INSIGHT_VERSION = 3


def _activity_insight_key(email: str) -> str:
    return f"{ACTIVITY_INSIGHT_PREFIX}{email}"


def _activity_insight_context_key(goal: dict | None, result: dict | None) -> str:
    """Deterministic fingerprint of the race context an insight was written
    against, for cache validation.

    Joins the goal's name/date/distance/target with the result's identity and
    headline figures — deliberately never timestamps like linked_at or
    archived_at, and never the context kind — so the same read stays valid when
    the goal moves to history or a matched race gets linked, while an edited
    target or a corrected result produces a different key and regenerates.
    Returns "" when there is no race context to fingerprint.
    """
    if not isinstance(goal, dict) or not isinstance(result, dict):
        return ""
    return "|".join([
        str(goal.get("race_name") or goal.get("purpose") or ""),
        str(goal.get("race_date") or ""),
        str(_race_distance_km(goal)),
        str(goal.get("time_target") or ""),
        str(result.get("activity_id") or ""),
        str(result.get("date") or ""),
        str(result.get("distance_km") or ""),
        str(result.get("duration_min") or ""),
        str(result.get("avg_pace_ms") or ""),
        str(result.get("avg_hr") or ""),
        str(result.get("elevation_gain") or ""),
    ])


def _save_activity_insight(email: str, activity_id, text: str, generated_at: str = "",
                           context_kind: str = "", context_key: str = "",
                           context: dict | None = None) -> str:
    """Store the coach's read on one activity. Returns the generated_at used.

    `context_kind`/`context_key`/`context` record what the read was written
    against — a training run, or the linked/matched goal race — so a later
    request can tell a still-current read from one a changed race linkage made
    obsolete. Entries written before context metadata simply lack the fields
    and are treated as legacy training reads.
    """
    if not email or not activity_id:
        return ""
    generated_at = generated_at or _now_iso()
    entry = {"text": text, "generated_at": generated_at, "version": ACTIVITY_INSIGHT_VERSION}
    if context_kind:
        entry["context_kind"] = context_kind
        entry["context_key"] = context_key
        entry["context"] = context or {}
    key = _activity_insight_key(email)
    field = str(activity_id)
    if _recently_deleted(email):
        return generated_at
    if _redis:
        # One field write — no read-modify-write, so two devices generating
        # different reads at the same moment cannot clobber each other.
        _redis.hset(key, field, json.dumps(entry))
    else:
        _local_sessions.setdefault(key, {})[field] = entry
    return generated_at


def _get_activity_insight(email: str, activity_id) -> dict | None:
    """The cached read for one activity, or None if there is not one yet."""
    if not email or not activity_id:
        return None
    key = _activity_insight_key(email)
    field = str(activity_id)
    if _redis:
        raw = _redis.hget(key, field)
        if not raw:
            return None
        if isinstance(raw, bytes):
            raw = raw.decode()
        try:
            return json.loads(raw)
        except (ValueError, TypeError):
            return None
    else:
        return (_local_sessions.get(key) or {}).get(field)


# --- Persistent AI radar cache (Redis, keyed by email) ---
#
# Stores the full AI response (six dimensions + overall insight) so it can be
# shared across devices and sessions for the same user. Invalidated when new
# activities are recorded — the reader compares the stored latest_activity_date
# against current Garmin data, so a read is always against the latest runs. No
# TTL: with that check in place the entry cannot go stale, and a runner who steps
# away for months finds their readiness intact rather than regenerated.
#
# The cache entry includes:
#   - data: the full AI response (dimensions + overall)
#   - generated_at: ISO timestamp of when the AI call was made
#   - latest_activity_date: the start time of the most recent Garmin activity at
#     generation time — used to detect new runs and invalidate the cache

AI_CACHE_PREFIX = "race:ai-cache:v3:"


def _save_persistent_ai_cache(email: str, data: dict, latest_activity_date: str = "",
                              generated_at: str = "") -> str:
    """Store AI radar results keyed by email so they sync across devices.

    Called by ai-radar.py after a successful AI call. Stores the full response
    along with metadata for activity-based invalidation — that check is what
    keeps the entry honest, so there is no TTL.

    Returns the generated_at timestamp stored with the entry (the caller passes
    it in, or it defaults to now) so the same value can be surfaced to the
    client for its "last updated" line.
    """
    if not email:
        return ""
    key = f"{AI_CACHE_PREFIX}{email}"
    generated_at = generated_at or _now_iso()
    entry = {
        "data": data,
        "generated_at": generated_at,
        "latest_activity_date": latest_activity_date,
    }
    if _recently_deleted(email):
        return generated_at
    if _redis:
        _redis.set(key, json.dumps(entry))
    else:
        _local_sessions[key] = entry
    return generated_at


def _get_persistent_ai_cache(email: str) -> dict | None:
    """Read a persisted AI radar cache by email. Returns None if no cache exists.

    Returns the full cache entry including metadata, not just the AI data.
    The caller is responsible for checking the latest_activity_date against
    current Garmin data to decide whether the cache is still valid.
    """
    if not email:
        return None
    key = f"{AI_CACHE_PREFIX}{email}"
    if _redis:
        raw = _redis.get(key)
        if not raw:
            return None
        if isinstance(raw, bytes):
            raw = raw.decode()
        return json.loads(raw)
    else:
        return _local_sessions.get(key)


def _delete_persistent_ai_cache(email: str):
    """Remove a persisted AI radar cache by email.

    Called when the user refreshes insights manually or when the race goal
    changes (a different goal means the old scores are no longer relevant).
    """
    if not email:
        return
    key = f"{AI_CACHE_PREFIX}{email}"
    if _redis:
        _redis.delete(key)
    else:
        _local_sessions.pop(key, None)


# --- Persistent coach plan cache (Redis, keyed by email) ---
#
# Stores the full coach plan so the same plan appears on every device. The
# plan is forward-looking and reviewed once per calendar week, so
# invalidation is based on the Monday of the week the plan was generated —
# a new Monday means a regenerated block, not a daily one. That check is
# self-contained (it does not depend on another cache), so there is no TTL: a
# runner who steps away for months keeps their plan rather than paying to have
# it rebuilt.
#
# The cache entry includes:
#   - data: the full coach plan response ({ history, plan })
#   - generated_at: ISO timestamp
#   - week_start: the Monday of the plan's review week (weekly invalidation)
#   - preferences: the prefs used to generate the plan (for comparison)
#   - race_date: the race date the plan targets (invalidates when it changes)

COACH_CACHE_PREFIX = "race:coach-cache:"

# Raise this when the plan rules change: blocks built under the old rules are
# then ignored everywhere (the plan page, sign-in, session checks) and rebuilt
# on the next visit instead of being served until Monday.
PLAN_VERSION = 4


# --- Persistent fitness snapshot (Redis, keyed by email) ---
#
# The trajectory verdict and the fitness summary are computed from the runner's
# recent activity history. That history lives in the Garmin data cache, which
# is keyed by SESSION TOKEN — so a second device (or one whose cache has
# expired) would show a stale fitness card and no trajectory at all.
#
# Mirroring the same activity history under an email key means every device
# computes the trajectory from identical inputs. We share the INPUTS, never the
# verdict: the verdict stays a single deterministic computation on each read, so
# it can't go stale (it reflects current fitness and days-to-race).
FITNESS_CACHE_PREFIX = "race:fitness:v4:"
# 6 hours — longer than the 1h Garmin cache so another device can use it, short
# enough that "current fitness" stays honest.
FITNESS_CACHE_TTL = 3600 * 6


def _save_fitness_snapshot(email: str, ui_activities: list, activities: list):
    """Store the recent-run history keyed by email for cross-device fitness.

    Mirrors the two activity lists the Garmin cache holds — the slim UI list
    (every recent run) and the lap-detailed AI list (laps merged by date) — so
    `_history_from_garmin_cache` can read the snapshot unchanged.
    """
    if not email or not ui_activities or _recently_deleted(email):
        return
    latest = ""
    for a in ui_activities:
        d = (a.get("start_time") or "")[:10]
        if d and d > latest:
            latest = d
    key = f"{FITNESS_CACHE_PREFIX}{email}"
    entry = {
        "ui_activities": ui_activities,
        "activities": activities or [],
        "generated_at": _now_iso(),
        "latest_activity_date": latest,
    }
    if _redis:
        _redis.set(key, json.dumps(entry), ex=FITNESS_CACHE_TTL)
    else:
        _local_sessions[key] = entry


def _get_fitness_snapshot(email: str) -> dict | None:
    """Read the email-keyed fitness snapshot, or None on a miss.

    Callers fall back to the token-scoped Garmin cache when this returns None.
    """
    if not email:
        return None
    key = f"{FITNESS_CACHE_PREFIX}{email}"
    if _redis:
        raw = _redis.get(key)
        if not raw:
            return None
        if isinstance(raw, bytes):
            raw = raw.decode()
        return json.loads(raw)
    else:
        return _local_sessions.get(key)


# --- Persistent race course (Redis, keyed by email) ---
#
# An uploaded GPX is parsed in the browser and the file itself is never sent
# anywhere. What we store is the distilled record the UI renders and the coach
# reads: distance, the hysteresis-filtered elevation gain/loss, the grade
# distribution, a downsampled elevation profile, and a simplified route outline.
#
# Keyed by email rather than session token so a course added on one device is
# available on the runner's other devices, matching the fitness snapshot.
COURSE_CACHE_PREFIX = "race:course:"
# No TTL — a race course does not change, and it is the runner's own upload: the
# GPX is parsed in the browser and never sent anywhere, so a course lost to
# expiry could only be restored by finding and re-uploading the file. The
# frontend clears it explicitly when the runner removes it.

# How much hillier than the runner's own training a course must be before the
# coach mentions the gap. The comparison is deliberately one-directional: a
# course hillier than their training is the case where they are underprepared
# and it matters; a course FLATTER than their training is good news and warning
# them about it is noise.
COURSE_TERRAIN_GAP = 1.5

# Gain per km at which a road course counts as hilly, matching
# HILLY_GAIN_PER_KM in pacey-course.js. Below this the coach is told not to
# prescribe hill work, because there is nothing on the course it would prepare
# the runner for.
COURSE_HILLY_GAIN_PER_KM = 10


def _save_persistent_course(email: str, course: dict | None):
    """Store (or clear) the runner's race course record, keyed by email.

    Passing None removes the stored course — the frontend calls this when the
    runner removes the course from the Race Goal card.
    """
    if not email or _recently_deleted(email):
        return
    key = f"{COURSE_CACHE_PREFIX}{email}"
    if course is None:
        if _redis:
            _redis.delete(key)
        else:
            _local_sessions.pop(key, None)
        return
    if _redis:
        _redis.set(key, json.dumps(course))
    else:
        _local_sessions[key] = course


def _get_persistent_course(email: str) -> dict | None:
    """Read the stored race course for an email, or None if there is none."""
    if not email:
        return None
    key = f"{COURSE_CACHE_PREFIX}{email}"
    if _redis:
        raw = _redis.get(key)
        if not raw:
            return None
        if isinstance(raw, bytes):
            raw = raw.decode()
        return json.loads(raw)
    else:
        return _local_sessions.get(key)


def _training_gain_per_km(activities: list) -> float | None:
    """Median metres of climb per kilometre across the runner's recent runs.

    This is what makes the course comparison land: a runner whose long runs
    average 5 m/km is not prepared for a 22 m/km course, and that is more
    useful to say than any description of the course on its own.
    """
    ratios = []
    for a in activities or []:
        if not isinstance(a, dict):
            continue
        # The slim UI list now carries trail runs too; their climb is terrain,
        # not the road training this ratio describes, so it stays out.
        if (a.get("type") or "").lower() in TRAIL_TYPES:
            continue
        gain = a.get("elevation_gain")
        # Two activity shapes reach this helper: the slim UI list uses
        # "distance", the AI activity list uses "distance_km". Reading only one
        # of them silently disables the comparison for the other.
        dist = a.get("distance")
        if dist is None:
            dist = a.get("distance_km")
        # Runs only, and long enough for the ratio to mean anything.
        if not gain or not dist or dist < 3:
            continue
        ratios.append(gain / dist)
    if not ratios:
        return None
    ratios.sort()
    mid = len(ratios) // 2
    return ratios[mid] if len(ratios) % 2 else (ratios[mid - 1] + ratios[mid]) / 2


def _course_prompt_block(course: dict | None, training_gain_per_km: float | None = None) -> str:
    """Format a stored race course for a coach prompt.

    The course tells the coach the terrain the runner will actually race on, so
    hill work and late-race advice can be specific instead of generic. The
    structure handed over is deliberately derived rather than raw: distance,
    filtered gain, where the climbing falls, how rolling the course is, what the
    hills cost in flat-equivalent terms, and the climbs with their position.

    It is advisory only — it must not change the goal time or the pace zones,
    which the runner set explicitly.

    Returns "" when no course has been uploaded, so prompts are unchanged for
    runners who have not used the feature.
    """
    if not course:
        return ""
    summary = course.get("aiSummary") or {}
    if not summary:
        return ""

    if not summary.get("has_elevation"):
        return (
            "RACE COURSE (the runner uploaded their race route):\n"
            f"- Distance: {summary.get('distance_km')} km.\n"
            "- The file carried NO elevation data, so do not comment on hills, grades or climbing."
        )

    lines = [
        "RACE COURSE (the runner uploaded their race route — this is the terrain they will race on):",
        f"- Distance: {summary.get('distance_km')} km.",
        f"- Climbing: {summary.get('elevation_gain_m')} m of gain and {summary.get('elevation_loss_m')} m of "
        f"loss ({summary.get('gain_per_km')} m per km — {summary.get('terrain')} terrain).",
        f"- Grades: average {summary.get('avg_grade_pct')}%, steepest sustained {summary.get('max_grade_pct')}%.",
    ]

    shape = summary.get("shape") or {}
    if shape.get("character"):
        lines.append(
            f"- Shape: {shape.get('character')}. {shape.get('gain_first_half_m')} m of the gain falls in the "
            f"first half and {shape.get('gain_last_third_m')} m ({shape.get('gain_last_third_pct')}% of the "
            f"course's climbing) in the last third. The course finishes "
            f"{shape.get('net_elevation_m')} m relative to the start."
        )
        # A late concentration is the thing most worth naming, and it matters
        # most on a course whose absolute numbers are small: 20 m in the final
        # kilometre of a flat half is over 40% of that course's total climbing.
        ltp = shape.get("gain_last_third_pct")
        if ltp is not None and ltp >= 45:
            lines.append(
                "- The climbing is concentrated late — most of it sits in the last third. Name that, with "
                "its numbers, as the stretch that will decide the race."
            )
        # A high point inside the closing few percent is an artefact of where
        # the trace ends, not a climb — on a closed loop it is the finish line,
        # and describing it as a "rise to watch" is nonsense.
        hp = shape.get("high_point_pct")
        if hp is not None and hp < 95:
            lines.append(
                f"- The high point is at {shape.get('high_point_km')} km, {hp}% of the way in."
            )

    # The hardest kilometre in each direction, found by a sliding window rather
    # than the climb thresholds — so a decisive rise is still named on a course
    # too flat to register any "climbs" at all.
    steepest = summary.get("steepest_km") or {}
    if steepest.get("gain_m"):
        lines.append(
            f"- Hardest kilometre: {steepest.get('start_km')}–{steepest.get('end_km')} km, climbing "
            f"{steepest.get('gain_m')} m at {steepest.get('avg_grade_pct')}% average. This is the steepest "
            "single kilometre anywhere on the course — if the runner should know about one stretch in "
            "particular, it is this one, so give it its numbers."
        )
    descent = summary.get("steepest_descent_km") or {}
    if descent.get("gain_m"):
        lines.append(
            f"- Fastest descent: {descent.get('start_km')}–{descent.get('end_km')} km, dropping "
            f"{descent.get('gain_m')} m at {descent.get('avg_grade_pct')}% — a stretch worth running."
        )

    alt = summary.get("altitude_m") or {}
    if alt.get("max") is not None:
        lines.append(
            f"- Altitude: starts at {alt.get('start')} m, ranges from {alt.get('min')} m to {alt.get('max')} m."
        )

    if summary.get("rolling_index_per_km") is not None:
        lines.append(
            f"- Rolling index: {summary.get('rolling_index_per_km')} direction changes per km. A high number "
            "means repeated rollers rather than one climb — rhythm-breaking, and harder than the raw gain "
            "figure suggests."
        )

    if summary.get("flat_equivalent_km") is not None:
        lines.append(
            f"- Flat-equivalent distance: {summary.get('flat_equivalent_km')} km, i.e. the hills make this "
            f"course cost roughly {summary.get('hill_penalty_pct')}% more effort than the same distance on "
            "the flat (Minetti energy-cost model)."
        )

    climbs = summary.get("climbs") or []
    if climbs:
        lines.append("- Climbs that will shape the race (each with where it falls):")
        for c in climbs:
            lines.append(
                f"    - {c.get('start_km')}–{c.get('end_km')} km ({c.get('position_pct')}% into the race): "
                f"{c.get('gain_m')} m over {c.get('length_km')} km at {c.get('avg_grade_pct')}% average, "
                f"steepest sustained {c.get('max_grade_pct')}%."
            )

    dist = summary.get("grade_distribution") or []
    if dist:
        lines.append("- Distance by gradient: " + ", ".join(
            f"{d.get('km')} km {str(d.get('band', '')).lower()}" for d in dist
        ) + ".")

    # The course against the terrain they actually train on. Deliberately
    # one-directional and only on a material gap: a course HILLIER than their
    # training is where they are underprepared and it matters; a course flatter
    # than their training is good news, and warning them about it is noise.
    # Phrased from the runner's side, in plain words — an earlier version said
    # "0.5x the climbing they train on" under a heading of "THE RUNNER'S OWN
    # TERRAIN", and the model echoed the heading straight back at the runner.
    course_gain_per_km = summary.get("gain_per_km")
    hillier_than_training = (
        training_gain_per_km is not None
        and training_gain_per_km > 0
        and course_gain_per_km
        and course_gain_per_km >= training_gain_per_km * COURSE_TERRAIN_GAP
    )
    if hillier_than_training:
        lines.append(
            f"- This course is noticeably hillier than the runner's recent training: their runs average "
            f"{round(training_gain_per_km, 1)} m of climb per km, this course is {course_gain_per_km}. Say "
            "that plainly, in those terms, and treat it as the one thing most likely to catch them out."
        )

    # Hill work is only worth prescribing when the course actually demands it.
    if course_gain_per_km and course_gain_per_km >= COURSE_HILLY_GAIN_PER_KM:
        lines.append(
            "- This course is hilly enough to reward hill work, so say what kind would help."
        )
    else:
        lines.append(
            "- This is a flat or rolling course. Do NOT suggest hill training — there is nothing on it that "
            "hill work would prepare them for."
        )

    lines.append(
        "- Where the climbing falls is what makes it matter: a climb at 30 km of a marathon is the decisive "
        "point of the race; the same climb at 5 km is not. Tie any pacing advice to that."
    )
    lines.append(
        "- Keep it readable. Quote a number only when it changes the advice — a course with 47 m of climbing "
        "does not need five figures to describe it."
    )
    lines.append(
        "- The course is ADVISORY. Do NOT change the goal time or the pace zones because of it."
    )
    return "\n".join(lines)


# --- Course insight cache (Redis, keyed by email) ---
#
# The coach's read on the uploaded race course. Cached so the card does not
# re-run the model on every page load, and keyed by a fingerprint of the course
# record (its savedAt) so re-uploading a course regenerates the read rather
# than serving the old one. That check is self-contained, so there is no TTL.
COURSE_INSIGHT_PREFIX = "race:course-insight:"


def _save_course_insight(email: str, insight: str, fingerprint: str):
    """Cache the coach's read on the course, keyed by email."""
    if not email or not insight or _recently_deleted(email):
        return
    key = f"{COURSE_INSIGHT_PREFIX}{email}"
    entry = {
        "insight": insight,
        "fingerprint": fingerprint or "",
        "generated_at": _now_iso(),
    }
    if _redis:
        _redis.set(key, json.dumps(entry))
    else:
        _local_sessions[key] = entry


def _get_course_insight(email: str, fingerprint: str) -> str | None:
    """Read the cached course insight, or None if absent or stale.

    A fingerprint mismatch means the course was replaced, so the cached read
    describes a course the runner no longer has.
    """
    if not email:
        return None
    key = f"{COURSE_INSIGHT_PREFIX}{email}"
    raw = _redis.get(key) if _redis else _local_sessions.get(key)
    if not raw:
        return None
    if isinstance(raw, bytes):
        raw = raw.decode()
    entry = json.loads(raw) if isinstance(raw, str) else raw
    if not isinstance(entry, dict) or entry.get("fingerprint") != (fingerprint or ""):
        return None
    return entry.get("insight")


def _save_persistent_coach_cache(email: str, data: dict, week_start: str = "", preferences: dict = None, race_date: str = "", rebuild_id: str = ""):
    """Store a coach plan keyed by email so it syncs across devices.

    Called by coach-plan.py after a successful plan generation. Stores the
    full response along with the review week's Monday (week_start), the race
    date it targets, and the preferences used.
    """
    if not email or _recently_deleted(email):
        return
    key = f"{COACH_CACHE_PREFIX}{email}"
    entry = {
        "data": data,
        "generated_at": _now_iso(),
        "week_start": week_start,
        "race_date": race_date,
        "preferences": preferences or {},
        # Which explicit rebuild produced these weeks ("" for an ordinary
        # build) — see _coach_chunk_signature.
        "rebuild_id": rebuild_id or "",
        "version": PLAN_VERSION,
    }
    if _redis:
        _redis.set(key, json.dumps(entry))
    else:
        _local_sessions[key] = entry


def _get_persistent_coach_cache(email: str) -> dict | None:
    """Read a persisted coach plan by email. Returns None if no cache exists.

    Returns the full cache entry including metadata. The caller compares
    week_start against the current calendar week's Monday to decide whether
    the plan still belongs to this review week.
    """
    if not email:
        return None
    key = f"{COACH_CACHE_PREFIX}{email}"
    if _redis:
        raw = _redis.get(key)
        if not raw:
            return None
        if isinstance(raw, bytes):
            raw = raw.decode()
        entry = json.loads(raw)
    else:
        entry = _local_sessions.get(key)
    return entry if entry and entry.get("version") == PLAN_VERSION else None


# --- Per-week coach plan chunks (Redis hash, keyed by email + block) ---
#
# The block is built one week per request, two requests at a time. Each week
# is written to its own field of a hash, which Redis updates atomically, so a
# parallel request can never drop another's week the way a read-modify-write
# of the single cache entry above can. The signature names the exact block
# (review week, race date and every preference), so a changed goal or a new
# week starts from an empty hash; old hashes expire on their own.

COACH_CHUNK_PREFIX = "race:coach-chunks:"
COACH_CHUNK_TTL = 8 * 24 * 60 * 60  # one review week plus a day of slack


def _coach_chunk_signature(review_week_start: str, race_date: str, preferences: dict,
                           rebuild_id: str = "") -> str:
    """Short stable id for one block: review week + race date + preferences,
    plus the explicit rebuild that made it. A rebuild gets its own id, so its
    weeks never mix with the weeks of the plan it replaces — even when it is
    interrupted and finished on a later visit."""
    raw = json.dumps({"week": review_week_start, "race_date": race_date,
                      "prefs": preferences or {}, "rebuild": rebuild_id or "",
                      "version": PLAN_VERSION}, sort_keys=True)
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def _get_coach_chunks(email: str, signature: str) -> dict:
    """Every stored week of a block, as {week_start: [day, ...]}."""
    if not email or not signature:
        return {}
    key = f"{COACH_CHUNK_PREFIX}{email}:{signature}"
    try:
        if _redis:
            raw = _redis.hgetall(key) or {}
        else:
            raw = _local_sessions.get(key) or {}
    except Exception:
        return {}
    chunks = {}
    for field, value in raw.items():
        if isinstance(field, bytes):
            field = field.decode()
        if isinstance(value, bytes):
            value = value.decode()
        try:
            days = json.loads(value) if isinstance(value, str) else value
        except (ValueError, TypeError):
            continue
        if isinstance(days, list):
            chunks[field] = days
    return chunks


def _save_coach_chunk(email: str, signature: str, week_start: str, days: list):
    """Store one generated week of a block. Best effort — a failed write only
    means the week is generated again next time."""
    if not email or not signature or not week_start or _recently_deleted(email):
        return
    key = f"{COACH_CHUNK_PREFIX}{email}:{signature}"
    try:
        if _redis:
            _redis.hset(key, week_start, json.dumps(days))
            _redis.expire(key, COACH_CHUNK_TTL)
        else:
            _local_sessions.setdefault(key, {})[week_start] = days
    except Exception:
        pass


# --- Account-wide plan preferences (Redis, keyed by email) ---
#
# Days per week, intensity and distance change shape the whole block. They
# used to live only in each device's localStorage, so two devices with
# different settings each regenerated the shared plan for their own settings.
# The last explicit Save & Rebuild now sets them for the account.

COACH_PREFS_PREFIX = "race:coach-prefs:"


def _get_persistent_coach_prefs(email: str) -> dict | None:
    """The account's plan preferences, or None if none were ever saved."""
    if not email:
        return None
    key = f"{COACH_PREFS_PREFIX}{email}"
    try:
        raw = _redis.get(key) if _redis else _local_sessions.get(key)
    except Exception:
        return None
    if not raw:
        return None
    if isinstance(raw, bytes):
        raw = raw.decode()
    try:
        prefs = json.loads(raw) if isinstance(raw, str) else raw
    except (ValueError, TypeError):
        return None
    return prefs if isinstance(prefs, dict) else None


def _save_persistent_coach_prefs(email: str, prefs: dict):
    """Store the account's plan preferences. Best effort."""
    if not email or not isinstance(prefs, dict) or _recently_deleted(email):
        return
    key = f"{COACH_PREFS_PREFIX}{email}"
    try:
        if _redis:
            _redis.set(key, json.dumps(prefs))
        else:
            _local_sessions[key] = prefs
    except Exception:
        pass


def _delete_persistent_coach_cache(email: str):
    """Remove a persisted coach plan by email.

    Called when the user changes preferences or manually regenerates the plan.
    """
    if not email:
        return
    key = f"{COACH_CACHE_PREFIX}{email}"
    if _redis:
        _redis.delete(key)
    else:
        _local_sessions.pop(key, None)


# --- Chinese for the coach's sentences (Redis hash, keyed by email) ---
#
# The coach writes, scores and saves everything in English. A runner reading in
# Chinese gets a second copy of each sentence from here, so nothing above ever
# changes with the language. One hash per account, one field per sentence: the
# field is a hash of the English, so an edited sentence simply misses. A field
# also carries the version, so raising it asks for fresh Chinese while the key,
# which account deletion removes, stays the same.

COACH_ZH_PREFIX = "race:coach-zh:"
COACH_ZH_VERSION = 2  # raise when the Chinese prompt or its checks change
COACH_ZH_TTL = 90 * 24 * 60 * 60  # since the last new sentence
# Many weeks of plans and reads. A full store starts again rather than growing.
COACH_ZH_LIMIT = 1500


def _coach_zh_field(text: str) -> str:
    return hashlib.sha256(f"{COACH_ZH_VERSION}\n{text}".encode()).hexdigest()[:32]


def _get_coach_zh(email: str, texts: list) -> dict:
    """The saved Chinese for these English sentences, as {english: chinese}."""
    if not email or not texts:
        return {}
    key = f"{COACH_ZH_PREFIX}{email}"
    fields = [_coach_zh_field(t) for t in texts]
    try:
        if _redis:
            values = _redis.hmget(key, *fields) or []
        else:
            saved = _local_sessions.get(key) or {}
            values = [saved.get(f) for f in fields]
    except Exception as e:
        print(f"coach-zh read failed: {type(e).__name__}")
        return {}
    values = [v.decode() if isinstance(v, bytes) else v for v in values]
    return {t: v for t, v in zip(texts, values) if v}


def _save_coach_zh(email: str, pairs: dict):
    """Remember the Chinese for some sentences. Best effort: a failed write only
    means they are written again next time."""
    if not email or not pairs or _recently_deleted(email):
        return
    key = f"{COACH_ZH_PREFIX}{email}"
    values = {_coach_zh_field(en): zh for en, zh in pairs.items()}
    try:
        if _redis:
            if (_redis.hlen(key) or 0) + len(values) > COACH_ZH_LIMIT:
                _redis.delete(key)
            _redis.hset(key, values=values)
            _redis.expire(key, COACH_ZH_TTL)
        else:
            if len(_local_sessions.get(key) or {}) + len(values) > COACH_ZH_LIMIT:
                _local_sessions.pop(key, None)
            _local_sessions.setdefault(key, {}).update(values)
    except Exception as e:
        print(f"coach-zh save failed: {type(e).__name__}")


# --- Coach chat ---
#
# The chat is not stored: the page holds it while Pacey is open (pacey.js) and
# sends back what the coach needs. For its first days it was kept here, for up
# to 90 days. Those copies are deleted as their owners open Pacey, and the last
# expires by the end of March 2027, when this can go.

COACH_CHAT_PREFIX = "race:coach-chat:"


def _drop_saved_coach_chat(email: str):
    if email and _redis:
        try:
            _redis.delete(f"{COACH_CHAT_PREFIX}{email}")
        except Exception as e:
            print(f"coach-chat drop failed: {type(e).__name__}")


# --- Persistent plan sync receipts (Redis, keyed by email) ---
#
# Successful Garmin schedule calls leave a receipt per workout date so the
# "Synced" badge survives reloads and second devices. One map per account —
# it is small and read whole. Deleted when the race goal is replaced, since a
# new block makes every old receipt meaningless.
#
# No TTL — a receipt says "this exact workout content reached Garmin"; that
# fact never expires.

PLAN_SYNC_PREFIX = "race:plan-sync:"
PLAN_SYNC_LIMIT = 100


def _get_persistent_plan_syncs(email: str) -> dict:
    """Return successful Garmin plan sync receipts keyed by workout date."""
    if not email:
        return {}
    key = f"{PLAN_SYNC_PREFIX}{email}"
    if _redis:
        raw = _redis.get(key)
        if not raw:
            return {}
        if isinstance(raw, bytes):
            raw = raw.decode()
        try:
            data = json.loads(raw)
        except (ValueError, TypeError):
            return {}
    else:
        data = _local_sessions.get(key)
    return data if isinstance(data, dict) else {}


def _save_persistent_plan_syncs(email: str, receipts: dict):
    """Persist the newest successful Garmin plan sync receipts for an account."""
    if not email or _recently_deleted(email):
        return
    ordered = sorted((receipts or {}).items(), key=lambda item: item[0])[-PLAN_SYNC_LIMIT:]
    data = dict(ordered)
    key = f"{PLAN_SYNC_PREFIX}{email}"
    if _redis:
        _redis.set(key, json.dumps(data))
    else:
        _local_sessions[key] = data


def _delete_persistent_plan_syncs(email: str):
    """Clear sync receipts when a race goal is replaced."""
    if not email:
        return
    key = f"{PLAN_SYNC_PREFIX}{email}"
    if _redis:
        _redis.delete(key)
    else:
        _local_sessions.pop(key, None)


def _garmin_last_sync(client) -> str | None:
    """When the watch last uploaded to Garmin, as a UTC ISO string.

    This is the only meaningful "sync" time for the vitals label: it is when the
    watch handed its data over to Garmin. Pacey's own fetch time says nothing
    about that — if the watch has not synced, checking again returns the same
    numbers, so showing our check time would be misleading.

    Reads `get_device_last_used()`, which hits
    `/device-service/deviceservice/mylastused` and returns a flat object whose
    `lastUsedDeviceUploadTime` is epoch milliseconds. Verified against three
    independent clients, not assumed: cyberjunky/python-garminconnect (the
    endpoint), arpanghosh8453/garmin-grafana (which reads that exact key from
    this same method and converts ms with `tz=UTC`), and abrander/garmin-connect
    (the same field over the sibling `userlastused` route).

    Returns None when the account exposes no upload time — e.g. no paired device
    — so the caller can fall back rather than state a time it does not have.
    """
    try:
        info = client.get_device_last_used() or {}
    except Exception:
        return None
    if not isinstance(info, dict):
        return None
    ms = info.get("lastUsedDeviceUploadTime")
    try:
        # Timezone-aware so the browser converts it to the runner's local time
        # rather than reading a naive stamp as local.
        return datetime.fromtimestamp(int(ms) / 1000, tz=timezone.utc).isoformat()
    except (TypeError, ValueError, OSError, OverflowError):
        return None


def _fetch_physio_trends(client, days: int = 60) -> dict:
    """Fetch 60-day physiological trend data from Garmin for AI analysis.

    Fetches VO2max, HRV, resting HR, sleep, lactate threshold, and endurance
    score. Each fetch is independently wrapped — one failure won't block the
    others. Returns a dict with None for any metric that couldn't be fetched.

    This is a shared helper used by both metrics.py (to populate the cache)
    and ai-radar.py (as a fallback when the cache is empty).
    """
    from datetime import date, timedelta

    today_str = date.today().isoformat()
    start_str = (date.today() - timedelta(days=days)).isoformat()
    physio = {}

    # VO2max trend — shows whether aerobic capacity is rising, plateauing,
    # or declining over the training block
    try:
        vo2_range = client.get_max_metrics_range(start_str, today_str)
        vo2_trend = []
        # The daily max-metrix endpoint returns a plain LIST of entries (one
        # per date), each shaped {"generic": {"vo2MaxValue": ..., "calendarDate": ...}}.
        # Some API revisions return a wrapped dict {"maxMetrics": [...]} or a
        # single unwrapped entry instead — handle all three shapes so the
        # trend is never silently empty (this mirrors metrics.py's parsing).
        if isinstance(vo2_range, list):
            entries = vo2_range
        elif isinstance(vo2_range, dict):
            entries = (
                vo2_range.get("maxMetrics")
                or vo2_range.get("maxMetricList")
                or vo2_range.get("values")
                or []
            )
            # Unwrapped single entry: {"generic": {"vo2MaxValue": ...}}
            if not entries and vo2_range.get("generic", {}).get("vo2MaxValue") is not None:
                entries = [vo2_range]
        else:
            entries = []
        for entry in entries:
            vo2_val = entry.get("generic", {}).get("vo2MaxValue")
            # Date may live at the top level or nested inside "generic"
            cal_date = entry.get("calendarDate") or entry.get("generic", {}).get("calendarDate", "")
            if vo2_val is not None:
                vo2_trend.append({"date": cal_date, "vo2max": vo2_val})
        physio["vo2max_trend"] = vo2_trend if vo2_trend else None
    except Exception:
        physio["vo2max_trend"] = None

    # HRV trend — nightly heart rate variability reveals recovery quality
    try:
        hrv_range = client.get_hrv_data_range(start_str, today_str)
        hrv_trend = []
        # The range endpoint (/hrv-service/hrv/daily/{start}/{end}, up to 90
        # days) returns {"hrvSummaries": [...]}. Reading only "hrvSummaryList"
        # left the trend empty, so the Recovery chart had no HRV line. Keep
        # the older keys, a plain list and a single "hrvSummary" dict as
        # fallbacks so shape differences never silently drop the trend.
        if isinstance(hrv_range, list):
            hrv_entries = hrv_range
        elif isinstance(hrv_range, dict):
            hrv_entries = (
                hrv_range.get("hrvSummaries")
                or hrv_range.get("hrvSummaryList")
                or hrv_range.get("values")
                or ([hrv_range["hrvSummary"]] if hrv_range.get("hrvSummary") else [])
            )
        else:
            hrv_entries = []
        if isinstance(hrv_entries, list):
            for entry in hrv_entries:
                if isinstance(entry, dict):
                    nightly = entry.get("lastNightAvg")
                    status = entry.get("status")
                    cal_date = entry.get("calendarDate", "")
                    if nightly is not None:
                        hrv_trend.append({
                            "date": cal_date,
                            "last_night_avg": nightly,
                            "status": status,
                        })
        physio["hrv_trend"] = hrv_trend if hrv_trend else None
    except Exception:
        physio["hrv_trend"] = None

    # Resting HR trend — declining RHR = improving fitness; rising = overtraining
    try:
        rhr_daily = client.get_rhr_daily(start_str, today_str)
        rhr_trend = []
        if isinstance(rhr_daily, list):
            for entry in rhr_daily:
                rhr_val = (
                    entry.get("restingHeartRate")
                    or entry.get("value")
                )
                cal_date = entry.get("calendarDate", "")
                if rhr_val is not None:
                    rhr_trend.append({"date": cal_date, "resting_hr": rhr_val})
        physio["rhr_trend"] = rhr_trend if rhr_trend else None
    except Exception:
        physio["rhr_trend"] = None

    # Sleep trend — sleep quality and duration impact recovery
    try:
        sleep_daily = client.get_sleep_daily(start_str, today_str)
        sleep_trend = []
        if isinstance(sleep_daily, list):
            for entry in sleep_daily:
                if not isinstance(entry, dict):
                    continue
                cal_date = entry.get("calendarDate", "")
                score = None
                # get_sleep_daily returns the sleep-stats "individualStats"
                # rows, which nest the night under "values" ({"sleepScore",
                # "totalSleepTimeInSeconds", ...}). Reading only top-level
                # keys left the trend empty, so the Recovery chart had no
                # sleep line. Top-level keys stay as fallbacks.
                values = entry.get("values")
                if isinstance(values, dict):
                    score = values.get("sleepScore")
                    duration_sec = values.get("totalSleepTimeInSeconds")
                else:
                    duration_sec = None
                duration_sec = duration_sec or entry.get("sleepTimeSeconds") or entry.get("sleepDuration")
                scores = entry.get("sleepScores", {})
                if score is None and isinstance(scores, dict):
                    overall = scores.get("overall", {})
                    score = overall.get("value") if isinstance(overall, dict) else overall
                if score is None:
                    score = entry.get("sleepScore") or entry.get("overallSleepScore")
                if cal_date and (score is not None or duration_sec is not None):
                    sleep_trend.append({
                        "date": cal_date,
                        "sleep_score": score,
                        "sleep_duration_hrs": round(duration_sec / 3600, 1) if duration_sec else None,
                    })
        physio["sleep_trend"] = sleep_trend if sleep_trend else None
    except Exception:
        physio["sleep_trend"] = None

    # Lactate Threshold — Garmin estimate (requires chest strap; null for most)
    try:
        lt_data = client.get_lactate_threshold(latest=True)
        lt_speed = None
        lt_hr = None
        if isinstance(lt_data, dict):
            sah = lt_data.get("speed_and_heart_rate", {})
            if isinstance(sah, dict):
                lt_speed = sah.get("speed")
                lt_hr = sah.get("heartRate")
        physio["lactate_threshold"] = {
            "speed_ms": lt_speed,
            "heart_rate_bpm": lt_hr,
        } if (lt_speed is not None or lt_hr is not None) else None
    except Exception:
        physio["lactate_threshold"] = None

    # Endurance Score — Garmin's composite aerobic endurance estimate
    try:
        endurance = client.get_endurance_score(start_str, today_str)
        endurance_trend = []
        # Stats endpoint returns a dict wrapping the entry list — also accept
        # a plain list response for API shape differences across revisions.
        if isinstance(endurance, list):
            entries = endurance
        elif isinstance(endurance, dict):
            entries = (
                endurance.get("enduranceScoreList")
                or endurance.get("values")
                or [endurance]
            )
        else:
            entries = []
        if isinstance(entries, list):
            for entry in entries:
                es_val = (
                    entry.get("enduranceScore")
                    or entry.get("value")
                    or entry.get("score")
                )
                cal_date = entry.get("calendarDate", "")
                if es_val is not None:
                    endurance_trend.append({"date": cal_date, "endurance_score": es_val})
        physio["endurance_trend"] = endurance_trend if endurance_trend else None
    except Exception:
        physio["endurance_trend"] = None

    # Heart Rate Profile — the runner's personalized zones + max/resting/
    # threshold HR from Garmin. This is the anchor the AI needs to interpret
    # heart-rate readings: a given bpm is only "high" or "low" relative to
    # the individual's zones, never by population averages.
    try:
        zones_data = client.get_heart_rate_zones()
        # Response is a list of per-sport profiles — prefer RUNNING, fall
        # back to the first available profile (or a single dict if present)
        if isinstance(zones_data, list) and zones_data:
            profile = next(
                (p for p in zones_data if isinstance(p, dict) and str(p.get("sport", "")).upper() == "RUNNING"),
                None,
            )
            if profile is None:
                profile = next((p for p in zones_data if isinstance(p, dict)), None)
        elif isinstance(zones_data, dict):
            profile = zones_data
        else:
            profile = None

        hr_profile = None
        if isinstance(profile, dict):
            # Garmin's current heartRateZones shape uses "XxxUsed" fields plus
            # flat zone floors, e.g. {"maxHeartRateUsed": 194,
            # "restingHeartRateUsed": 48, "lactateThresholdHeartRateUsed": 172,
            # "zone1Floor": 120, ..., "zone5Floor": 179}. Older revisions used
            # maxHeartRate/restingHeartRate/... with a zones list — parse both
            # so the profile is never silently dropped.
            max_hr = (
                profile.get("maxHeartRateUsed")
                or profile.get("maxHeartRate")
            )
            resting_hr = (
                profile.get("restingHeartRateUsed")
                or profile.get("restingHeartRate")
            )
            threshold_hr = (
                profile.get("lactateThresholdHeartRateUsed")
                or profile.get("thresholdHeartRate")
                or profile.get("lactateThresholdHeartRate")
            )

            # Build zones from the flat floor fields (current shape): each
            # zoneNFloor is the lower bound of zone N; zone 5's upper bound is
            # the max HR, so Z1 = [zone1Floor, zone2Floor), ..., Z5 = [zone5Floor, max].
            zones = []
            floors = [
                profile.get(f"zone{i}Floor") for i in range(1, 6)
            ]
            if all(isinstance(f, (int, float)) for f in floors):
                for i in range(5):
                    zmin = floors[i]
                    zmax = floors[i + 1] if i < 4 else max_hr
                    if zmax is not None and zmax > zmin:
                        zones.append({"zone": i + 1, "min": zmin, "max": zmax})
            else:
                # List shape (older revisions): [{"zone": n, "min": .., "max": ..}]
                zone_rows = (
                    profile.get("hrZones")
                    or profile.get("zones")
                    or profile.get("heartRateZones")
                    or []
                )
                if isinstance(zone_rows, list):
                    for z in zone_rows:
                        if not isinstance(z, dict):
                            continue
                        znum = z.get("zone")
                        zmin = z.get("min")
                        zmax = z.get("max")
                        # Some revisions nest the bounds under "heartRateZone"
                        nested = z.get("heartRateZone")
                        if (zmin is None or zmax is None) and isinstance(nested, dict):
                            zmin = zmin if zmin is not None else nested.get("min")
                            zmax = zmax if zmax is not None else nested.get("max")
                        if znum is not None and zmin is not None and zmax is not None:
                            zones.append({"zone": znum, "min": zmin, "max": zmax})
            zones.sort(key=lambda z: z["zone"])

            hr_profile = {
                "max_hr": max_hr,
                "resting_hr": resting_hr,
                "threshold_hr": threshold_hr,
                "zones": zones,
            }
        # Only keep the profile if it carries at least one usable anchor
        physio["heart_rate_profile"] = hr_profile if (
            hr_profile and (
                hr_profile.get("max_hr") is not None
                or hr_profile.get("threshold_hr") is not None
                or hr_profile.get("zones")
            )
        ) else None
    except Exception:
        physio["heart_rate_profile"] = None

    return physio


def _race_distance_km(goal: dict | None) -> float:
    """Race distance in km from a race_goal dict (purpose or explicit distance)."""
    if not goal:
        return 0
    distance_map = {
        "5K": 5, "10K": 10, "Half Marathon": 21.1,
        "Marathon": 42.2, "Ultra Marathon": 50, "Triathlon": 40,
    }
    return distance_map.get(goal.get("purpose")) or _parse_float(goal.get("distance")) or 0


def _compute_goal_pace_ms(goal: dict | None) -> float:
    """Compute the race goal pace in m/s from a race_goal dict.

    Mirrors the frontend's computeGoalPaceMs: distance from the race purpose
    (or explicit distance), time target parsed as H:MM:SS or MM:SS.
    Returns 0 when the goal is missing or unparseable.
    """
    if not goal or not goal.get("time_target"):
        return 0
    dist_km = _race_distance_km(goal)
    if not dist_km:
        return 0
    # Parse H:MM:SS or MM:SS
    total_sec = 0
    try:
        vals = [int(x) for x in str(goal["time_target"]).split(":")]
        if len(vals) == 3:
            total_sec = vals[0] * 3600 + vals[1] * 60 + vals[2]
        elif len(vals) == 2:
            total_sec = vals[0] * 60 + vals[1]
    except (ValueError, TypeError):
        return 0
    if total_sec <= 0:
        return 0
    return (dist_km * 1000) / total_sec


def _goal_target_seconds(goal: dict | None) -> int:
    """The goal's target time in seconds, from H:MM:SS or MM:SS.

    Shares its parsing with _compute_goal_pace_ms. Returns 0 when there is no
    usable target, so callers can treat "no target set" and "unparseable" alike
    and skip the comparison rather than report a bogus delta.
    """
    if not goal or not goal.get("time_target"):
        return 0
    try:
        vals = [int(x) for x in str(goal["time_target"]).split(":")]
    except (ValueError, TypeError):
        return 0
    if len(vals) == 3:
        return vals[0] * 3600 + vals[1] * 60 + vals[2]
    if len(vals) == 2:
        return vals[0] * 60 + vals[1]
    return 0


def _format_finish_time(duration_min) -> str:
    """A finish time as H:MM:SS (MM:SS under an hour) from stored minutes.

    Returns "" when the figure is missing or nonsense, so a prompt can drop the
    line instead of stating a time that was never run.
    """
    try:
        total = int(round(float(duration_min) * 60))
    except (TypeError, ValueError):
        return ""
    if total <= 0:
        return ""
    hours, rem = divmod(total, 3600)
    minutes, seconds = divmod(rem, 60)
    return f"{hours}:{minutes:02d}:{seconds:02d}" if hours else f"{minutes}:{seconds:02d}"


def _format_pace_per_km(pace_ms) -> str:
    """Average pace as M:SS per km from m/s. Empty when the figure is unusable."""
    try:
        ms = float(pace_ms)
    except (TypeError, ValueError):
        return ""
    if ms <= 0:
        return ""
    sec = int(round(1000 / ms))
    return f"{sec // 60}:{sec % 60:02d}"


def _parse_float(val) -> float | None:
    """Safely parse a value to float, returning None on failure."""
    try:
        if val is None or val == "":
            return None
        return float(val)
    except (ValueError, TypeError):
        return None


# Running activity types — shared across activities.py, _slim_activity,
# _fetch_recent_activities_with_laps, and the coach plan. Defined here so
# _slim_activity can reference it without forward-dependency concerns.
#
# These are Garmin's own typeKeys, taken from
# connect.garmin.com/activity-service/activity/activityTypes, where everything
# running sits under parentTypeId 1: running (1), trail_running (6),
# street_running (7), treadmill_running (18), virtual_run (153),
# indoor_running (156), ultra_run (181). Note the keys are NOT the tidy names
# third-party APIs use — Garmin says "virtual_run", not "virtual_running", and
# "ultra_run", not "ultra_running".
# Pacey excludes Garmin-tagged trail runs from road-race training data.
# They are listed in TRAIL_TYPES instead: shown in the activities list and
# counted as trail volume, but kept out of every road chart, pace baseline and
# run classifier, because terrain slows the pace and would skew all of them.
RUNNING_TYPES = {
    "running",
    "street_running",
    "track_running",
    "treadmill_running",
    "indoor_running",
    "virtual_run",
    "ultra_run",
    # Obstacle racing ships under both spellings depending on where Garmin
    # surfaces it; neither costs anything to list.
    "obstacle_run",
    "obstacle_course_racing",
}

# Activity types shown in the activities list. This is a running-focused app,
# so we include running plus cross-training that runners commonly do:
# strength training, hiking/rucking, and walking. Other sports (cycling,
# swimming, yoga, etc.) are excluded from the UI but may still appear in the
# AI radar prompt for context.
TRAIL_TYPES = {"trail_running"}

ALLOWED_ACTIVITY_TYPES = RUNNING_TYPES | TRAIL_TYPES | {
    "strength_training", "hiit", "indoor_cardio", "fitness_equipment",
    "hiking", "rucking", "walking",
}


def _slim_activity(a: dict, goal_pace_ms: float = 0) -> dict:
    """Convert a raw Garmin activity summary into the frontend's slim format.

    This is the single definition of the UI activity shape — /activities and
    the cached ui_activities bundle both use it. The run_tag is computed here
    by the single classifier (same one the AI lap-selection uses), so the UI
    tag and the AI selection can never disagree.

    Non-running activities (strength training, hiking, cycling, etc.) get a
    tag based on their Garmin typeKey rather than the pace-based run classifier.
    """
    type_key = a.get("activityType", {}).get("typeKey", "unknown")
    slim = {
        "id": a.get("activityId"),
        "name": a.get("activityName", "Unnamed"),
        "type": type_key,
        "start_time": a.get("startTimeLocal"),
        "distance": round(a.get("distance", 0) / 1000, 2),
        "duration": round(a.get("duration", 0) / 60, 1),
        "avg_pace": a.get("averageSpeed", 0),
        "max_pace": a.get("maxSpeed"),
        # Garmin sometimes sends heart rate with a long decimal tail.
        "avg_hr": round(a.get("averageHR") or 0) or None,
        "max_hr": round(a.get("maxHR") or 0) or None,
        "calories": a.get("calories"),
        "elevation_gain": round(a.get("elevationGain", 0), 1),
        "training_effect": a.get("aerobicTrainingEffect"),
        "anaerobic_training_effect": a.get("anaerobicTrainingEffect"),
        "avg_cadence": a.get("averageRunningCadenceInStepsPerMinute"),
        "elapsed_duration": round(a.get("elapsedDuration", 0) / 60, 1) if a.get("elapsedDuration") else None,
        # The same two times to the second, for display. The rounded minutes stay
        # as they are: saved race results are recognised by them.
        "duration_sec": round(a.get("duration") or 0) or None,
        "elapsed_sec": round(a.get("elapsedDuration") or 0) or None,
    }
    # Non-running activities get a type-based tag instead of the pace-based
    # run classifier. This ensures strength training shows as "Strength",
    # hiking as "Hike", etc., rather than getting a misleading run tag.
    if type_key.lower() in RUNNING_TYPES:
        slim["run_tag"] = _classify_run(a, goal_pace_ms)
    else:
        slim["run_tag"] = _classify_non_running(type_key)
    return slim


# Mapping from Garmin typeKey to display tags for non-running activities.
# Only covers the allowed cross-training types (strength, hiking, walking).
# Unmapped types fall back to a humanised version of the typeKey.
NON_RUNNING_TAGS = {
    "trail_running": "Trail",
    "strength_training": "Strength",
    "hiit": "HIIT",
    "indoor_cardio": "Cardio",
    "fitness_equipment": "Strength",
    "hiking": "Hike",
    "walking": "Walk",
    "rucking": "Ruck",
}


def _classify_non_running(type_key: str) -> str:
    """Return a display tag for a non-running activity type.

    Looks up the Garmin typeKey in NON_RUNNING_TAGS. Falls back to a
    humanised version of the key (e.g. "fitness_equipment" → "Fitness
    Equipment") so unmapped types still get a readable label.
    """
    key = (type_key or "other").lower()
    if key in NON_RUNNING_TAGS:
        return NON_RUNNING_TAGS[key]
    # Humanise: "strength_training" → "Strength Training"
    return key.replace("_", " ").title()


# Seconds per kilometre relative to the runner's reference pace.
QUALITY_PACE_MARGIN_SEC = 10
RACE_PACE_LONG_TOLERANCE_SEC = 15
REPETITION_NAME = re.compile(
    r"\b(?:intervals?|repeats?|reps|fartlek|speedwork)\b"
    r"|\b(?:[2-9]|[1-9]\d+)\s*[x×]\s*\d+(?:[.,]\d+)?\s*(?:km|m|mi|min|s)?\b", re.I)
WARMUP_NAME = re.compile(r"\bwarm[\s-]*up\b", re.I)


def _near_reference_pace(a, goal_pace_ms):
    speed = a.get("averageSpeed") or 0
    if min(speed, goal_pace_ms) <= 0:
        return False
    difference = 1000 / speed - 1000 / goal_pace_ms
    return -QUALITY_PACE_MARGIN_SEC < difference <= RACE_PACE_LONG_TOLERANCE_SEC


def _needs_tag_laps(a, goal_pace_ms):
    distance = a.get("distance") or 0
    short = 0 < distance < 2000 and not WARMUP_NAME.search(a.get("activityName") or "")
    return ("lapDTOs" not in a and a.get("activityId")
            and ((a.get("activityType") or {}).get("typeKey") or "").lower() in RUNNING_TYPES
            and (short or (distance >= 12000 and _near_reference_pace(a, goal_pace_ms))
                 or _is_interval_shaped(a) or (a.get("anaerobicTrainingEffect") or 0) >= 2.0))


def _with_tag_laps(client, a, goal_pace_ms):
    """Keep only the lap fields used by the classifier in the cached summary."""
    if not _needs_tag_laps(a, goal_pace_ms):
        return a
    # A finished run's laps never change — read the saved copy first and only
    # ask Garmin for runs we have never seen.
    saved = _get_saved_laps(client, "tag", a["activityId"])
    if saved is not _MISSING:
        return dict(a, lapDTOs=saved or [])
    try:
        splits = client.get_activity_splits(str(a["activityId"]))
        laps = [{key: lap[key] for key in ("averageSpeed", "duration", "movingDuration", "intensityType")
                 if key in lap} for lap in splits.get("lapDTOs", []) if isinstance(lap, dict)]
        _save_laps(client, "tag", a["activityId"], laps)
    except Exception:
        laps = []
    return dict(a, lapDTOs=laps)


def _prefetch_tag_laps(client, activities, goal_pace_ms) -> None:
    """One Redis MGET for every run in a list that the classifier needs laps for."""
    _prefetch_saved_laps(client, "tag", [a.get("activityId") for a in activities or []
                                         if isinstance(a, dict) and _needs_tag_laps(a, goal_pace_ms)])


def _has_quality_laps(laps, goal_pace_ms):
    # Five continuous minutes faster than the quality threshold, or two
    # distinct efforts of at least one minute separated by an easier lap.
    fast_seconds = 0
    bouts = 0
    for lap in laps:
        speed = lap.get("averageSpeed") or 0
        seconds = lap.get("movingDuration") or lap.get("duration") or 0
        if seconds <= 0 or speed <= 0:
            fast_seconds = 0
            continue
        if 1000 / speed <= 1000 / goal_pace_ms - QUALITY_PACE_MARGIN_SEC:
            fast_seconds += seconds
            if fast_seconds >= 300 or (bouts and fast_seconds >= 60):
                return True
        else:
            bouts += fast_seconds >= 60
            fast_seconds = 0
    return False


def _classify_run(a: dict, goal_pace_ms: float) -> str:
    """Classify from workout structure, Garmin benefit and observed pace, in that order."""
    avg_speed = a.get("averageSpeed") or 0
    dist_km = (a.get("distance") or 0) / 1000
    name = a.get("activityName") or ""
    laps = a.get("lapDTOs") or []
    if 0 < dist_km < 2:
        if WARMUP_NAME.search(name) or (laps and all(
            WARMUP_NAME.fullmatch(str(lap.get("intensityType") or "").replace("_", " ")) for lap in laps
        )):
            return "Warmup"
        return "Run"
    if avg_speed <= 0 or dist_km <= 0:
        return "Run"
    long_run = dist_km >= 12
    benefit = str(a.get("trainingEffectLabel") or "").upper()
    # ACTIVE is also used for ordinary automatic kilometre laps. Require a
    # recovery between work bouts before treating manual splits as intervals.
    work_seen = recovery_seen = False
    for lap in laps:
        stage = str(lap.get("intensityType") or "").upper()
        if stage in ("REST", "RECOVERY") and work_seen:
            recovery_seen = True
        elif stage in ("INTERVAL", "ACTIVE") and (lap.get("movingDuration") or lap.get("duration") or 0) > 0:
            if recovery_seen:
                return "Speedwork"
            work_seen = True
    if REPETITION_NAME.search(name):
        return "Speedwork"
    if benefit in ("TEMPO", "LACTATE_THRESHOLD", "THRESHOLD") or re.search(r"\b(?:tempo|threshold)\b", name, re.I):
        return "Tempo Long" if long_run else "Tempo"
    if _is_interval_shaped(a) and (a.get("anaerobicTrainingEffect") or 0) >= 2.0:
        return "Speedwork"
    if _near_reference_pace(a, goal_pace_ms):
        if long_run:
            return "Tempo Long" if _has_quality_laps(laps, goal_pace_ms) else "Race Pace Long"
        return "Race Pace"
    if benefit == "RECOVERY" or re.search(r"\brecovery\b", name, re.I):
        return "Recovery"
    if benefit in ("BASE", "AEROBIC_BASE") or re.search(r"\beasy\b", name, re.I):
        return "LSD" if long_run else "Easy"
    # Use recorded personal zones only when they cover most of the session.
    zones = [a.get(f"hrTimeInZone_{i}") or 0 for i in range(1, 6)]
    duration = a.get("movingDuration") or a.get("duration") or 0
    recorded = sum(zones)
    if duration > 0 and recorded >= duration * 0.8 and sum(zones[:2]) >= recorded * 0.8:
        return "LSD" if long_run else "Easy"
    return "Long Run" if long_run else "Run"


# How far back the readiness prompt looks for a runner's longest runs and races.
# Their half marathon or longest run of the season often falls outside the last
# 30 activities, and leaving it out makes the runner look less proven than they are.
LONG_EFFORT_WEEKS = 16
LONG_EFFORT_ROAD_RUNS = 6
LONG_EFFORT_TRAIL_RUNS = 3


def _this_monday() -> date:
    today = date.today()
    return today - timedelta(days=today.weekday())


def _fetch_run_window(client) -> list[dict] | None:
    """Garmin's activities from the last LONG_EFFORT_WEEKS finished weeks and
    the current one, or None when Garmin could not be reached. Weekly mileage and
    the longest efforts share this one call.
    """
    try:
        # No activitytype filter here on purpose. Garmin's semantics for that
        # parameter are ambiguous — the library docstring lists top-level groups
        # (running, cycling, …), but 'running' is also a concrete typeKey, and
        # the endpoint does not clearly say which it matches. It was silently
        # dropping treadmill runs from this chart while the activities list,
        # which has never used the filter, still showed them. Fetching the range
        # and filtering on typeKey below makes the chart and the list agree by
        # construction instead of by Garmin's interpretation.
        start = _this_monday() - timedelta(weeks=LONG_EFFORT_WEEKS)
        return client.get_activities_by_date(start.isoformat(), date.today().isoformat()) or []
    except Exception:
        return None


def _compute_weekly_mileage(activities, weeks: int = 12) -> list[dict]:
    """Group raw Garmin activities by week (Monday-start), matching the
    /weekly-mileage endpoint's response format, plus running hours."""
    start_date = _this_monday() - timedelta(weeks=weeks - 1)
    week_buckets = {}
    for i in range(weeks):
        week_start = (start_date + timedelta(weeks=i)).isoformat()
        week_buckets[week_start] = {
            "week_start": week_start,
            "mileage_km": 0.0,
            "run_count": 0,
            "trail_km": 0.0,
            "run_hours": 0.0,
            "trail_hours": 0.0,
        }

    for a in activities or []:
        type_key = ((a.get("activityType") or {}).get("typeKey") or "").lower()
        if type_key not in RUNNING_TYPES and type_key not in TRAIL_TYPES:
            continue
        start_time = a.get("startTimeLocal") or a.get("startTimeGMT") or ""
        try:
            day = datetime.strptime(start_time[:10], "%Y-%m-%d").date()
        except ValueError:
            continue
        bucket = week_buckets.get((day - timedelta(days=day.weekday())).isoformat())
        if not bucket:
            continue
        km, hours = (a.get("distance") or 0) / 1000, (a.get("duration") or 0) / 3600
        # Trail km ride alongside the road figure, never inside it: the chart
        # stacks them as a separate segment, and the plan's starting distance
        # reads mileage_km as road volume only.
        if type_key in TRAIL_TYPES:
            bucket["trail_km"] += km
            bucket["trail_hours"] += hours
        else:
            bucket["mileage_km"] += km
            bucket["run_hours"] += hours
            bucket["run_count"] += 1

    return [{
        **bucket,
        "mileage_km": round(bucket["mileage_km"], 1),
        "trail_km": round(bucket["trail_km"], 1),
        "run_hours": round(bucket["run_hours"], 2),
        "trail_hours": round(bucket["trail_hours"], 2),
    } for bucket in week_buckets.values()]


def _race_names(goal, history) -> dict:
    """Run id -> race name, for the runs that were a race's saved result."""
    names = {}
    for entry in [*(history or []), goal]:
        result = entry.get("race_result") if isinstance(entry, dict) else None
        if isinstance(result, dict) and result.get("activity_id") is not None:
            names[str(result["activity_id"])] = entry.get("race_name") or entry.get("purpose") or "race"
    return names


def _long_efforts(activities, race_names=None) -> list[dict]:
    """The longest runs and every race of the last LONG_EFFORT_WEEKS weeks.

    Takes raw Garmin activities. Road runs are ranked by distance and trail runs
    by time. Trail pace is left out, as it is in _trail_runs_for_ai.
    """
    since = (_this_monday() - timedelta(weeks=LONG_EFFORT_WEEKS)).isoformat()
    road, trail = [], []
    for a in activities or []:
        if (a.get("startTimeLocal") or "")[:10] < since:
            continue
        type_key = ((a.get("activityType") or {}).get("typeKey") or "").lower()
        if type_key in RUNNING_TYPES:
            road.append(a)
        elif type_key in TRAIL_TYPES:
            trail.append(a)

    def race(a):
        marked = ((a.get("eventType") or {}).get("typeKey") or "").lower() == "race"
        return (race_names or {}).get(str(a.get("activityId"))) or ("race" if marked else None)

    picked = (sorted(road, key=lambda a: a.get("distance") or 0, reverse=True)[:LONG_EFFORT_ROAD_RUNS]
              + sorted(trail, key=lambda a: a.get("duration") or 0, reverse=True)[:LONG_EFFORT_TRAIL_RUNS])
    picked += [a for a in road + trail if race(a) and a not in picked]

    rows = []
    for a in sorted(picked, key=lambda a: a["startTimeLocal"], reverse=True):
        row = {
            "name": a.get("activityName", ""),
            "date": a["startTimeLocal"][:10],
            "surface": "trail" if a in trail else "road",
            "distance_km": round((a.get("distance") or 0) / 1000, 2),
            "duration_min": round((a.get("duration") or 0) / 60, 1),
            "elevation_gain": round(a.get("elevationGain") or 0, 1),
            "avg_hr": a.get("averageHR"),
            "max_hr": a.get("maxHR"),
        }
        if row["surface"] == "road":
            row["avg_pace_ms"] = a.get("averageSpeed")
        if race(a):
            row["race"] = race(a)
        rows.append(row)
    return rows


def _long_efforts_prompt_block(efforts) -> str:
    """The readiness prompt's section for _long_efforts, or "" when there are none."""
    if not efforts:
        return ""
    return (
        f"LONGEST RUNS AND RACES (last {LONG_EFFORT_WEEKS} weeks; some also appear in the lists above):\n"
        "These show the distance and time on feet the runner has already handled. Weigh recent weeks more: "
        "an effort from months ago is proof of what they have done, not of today's form.\n"
        + json.dumps(efforts, indent=2)
    )


# How many recent weeks feed the mileage median handed to the coach prompts.
RECENT_MILEAGE_WEEKS = 6

# With this many finished weeks of running on record, the prompts go by the
# record alone and the mileage the runner typed is left out.
ENOUGH_MILEAGE_WEEKS = 3


def _week_rows(weekly_mileage=None, activities=None) -> list[dict]:
    """Weekly road and trail totals, oldest first.

    Uses the pre-bucketed `weekly_mileage` list from the Garmin cache, or
    buckets a flat activity list when that is all the caller has.
    """
    if weekly_mileage:
        return weekly_mileage
    rows = {}
    for a in activities or []:
        kind = (a.get("type") or "").lower()
        if kind and kind not in RUNNING_TYPES and kind not in TRAIL_TYPES:
            continue
        # Two activity shapes reach here: _fetch_activities_for_ai emits
        # date/distance_km, _slim_activity emits start_time/distance.
        day = (a.get("date") or a.get("start_time") or "")[:10]
        km = a.get("distance_km")
        if km is None:
            km = a.get("distance")
        if not day or km is None:
            continue
        try:
            d = datetime.strptime(day, "%Y-%m-%d").date()
        except ValueError:
            continue
        monday = (d - timedelta(days=d.weekday())).isoformat()
        row = rows.setdefault(monday, {"week_start": monday, "mileage_km": 0, "trail_km": 0})
        row["trail_km" if kind in TRAIL_TYPES else "mileage_km"] += km
    return [rows[k] for k in sorted(rows)]


def _finished_weeks(rows) -> list[dict]:
    """The weeks that are over. The current one is still filling up, so it would
    read as a drop in mileage every Monday."""
    monday = _this_monday().isoformat()
    return [r for r in rows if (r.get("week_start") or "") < monday]


def _recent_mileage_median(weekly_mileage=None, activities=None,
                           weeks: int = RECENT_MILEAGE_WEEKS):
    """Median weekly road distance over the most recent `weeks` finished weeks.

    Median rather than mean on purpose: a taper, an injury layoff or post-race
    down weeks all drag a mean below the runner's real base, and the coach would
    then be handed a figure they have already moved past. Weeks with no road
    running are skipped rather than counted as zero, for the same reason. The
    current week stands in only when no finished week has any road running.

    Trail km stay out: this is also the distance the plan starts from, and the
    plan is made of road runs. Returns None when there is nothing to measure.
    """
    def road(rows):
        return [r["mileage_km"] for r in rows if (r.get("mileage_km") or 0) > 0]

    rows = _week_rows(weekly_mileage, activities)
    nonzero = road(_finished_weeks(rows)) or road(rows)
    if not nonzero:
        return None
    recent = sorted(nonzero[-weeks:])
    mid = len(recent) // 2
    return recent[mid] if len(recent) % 2 else (recent[mid - 1] + recent[mid]) / 2


def _volume_text(rows, weeks: int = 1) -> str:
    """"18 km road, 8 km trail, 3.5 hours running", averaged over `weeks`.

    Hours are left out when a saved week predates them.
    """
    def total(*fields):
        return sum(r.get(f) or 0 for r in rows for f in fields) / weeks

    parts = [f"{total('mileage_km'):.1f} km road", f"{total('trail_km'):.1f} km trail"]
    if rows and all("run_hours" in r for r in rows):
        parts.append(f"{total('run_hours', 'trail_hours'):.1f} hours running")
    return ", ".join(parts)


def _mileage_prompt_lines(race_goal: dict | None, weekly_mileage=None, activities=None,
                          by_week: bool = False) -> list[str]:
    """The weekly-mileage lines handed to a coach prompt.

    What the runner's activities show comes first: a typical road week, then
    road km, trail km and hours apart. The mileage typed when setting the goal
    is used only while there are too few finished weeks to go by. Given beside a
    real record it invites the model to score the gap between the two, which
    says nothing about fitness.

    by_week adds the recent weeks one by one, for the readiness prompt.
    """
    goal = race_goal or {}
    rows = _week_rows(weekly_mileage, activities)
    finished = _finished_weeks(rows)
    recorded = sum(1 for r in finished if (r.get("mileage_km") or 0) + (r.get("trail_km") or 0) > 0)
    lines = []

    stated = goal.get("weekly_mileage")
    if stated and recorded < ENOUGH_MILEAGE_WEEKS:
        lines.append(
            f"- Typical weekly mileage the runner typed when setting the goal: {stated} "
            f"{goal.get('mileage_unit', 'km')}. Background only, because few finished weeks are recorded so far."
        )

    typical = _recent_mileage_median(weekly_mileage, activities)
    if typical is not None:
        lines.append(
            f"- Typical week on the road: {round(typical, 1)} km "
            f"(median of the last {RECENT_MILEAGE_WEEKS} finished weeks that had any road running)"
        )

    # A list that does not reach back four weeks would average in empty ones.
    four_ago = (_this_monday() - timedelta(weeks=4)).isoformat()
    last_four = [r for r in finished if (r.get("week_start") or "") >= four_ago]
    if last_four and (rows[0].get("week_start") or "") <= four_ago:
        lines.append(f"- Average of the last 4 finished weeks: {_volume_text(last_four, 4)}")

    if by_week:
        lines += [f"- Week from {r['week_start']}: {_volume_text([r])}"
                  for r in finished[-RECENT_MILEAGE_WEEKS:] if r.get("week_start")]
        lines += [f"- This week so far, not finished: {_volume_text([r])}" for r in rows if r not in finished]
    return lines


# How many speedwork sessions we fetch lap details for (keeps Garmin request
# count low — details are per-activity API calls)
LAP_DETAIL_CAP = 10


def _is_interval_shaped(a: dict) -> bool:
    """True when the session looks like interval reps rather than a continuous
    effort: the pace spiked well above the average AND the heart rate swung
    well above the average within the same run. Neither alone is enough (a
    fast finish or a hilly drift trips only one), so both must fire. This is
    what separates Speedwork from Tempo among short quality runs.
    """
    avg_speed = a.get("averageSpeed") or 0
    max_speed = a.get("maxSpeed") or 0
    avg_hr = a.get("averageHR") or 0
    max_hr = a.get("maxHR") or 0
    ratio = (max_speed / avg_speed) if (avg_speed > 0 and max_speed > 0) else 0
    spread = (max_hr - avg_hr) if (avg_hr > 0 and max_hr > 0) else 0
    return ratio >= 1.15 and spread >= 30


# The split-summary fields the lap readers below use — everything else Garmin
# returns is dropped before saving.
_SPLIT_SUMMARY_FIELDS = ("averageSpeed", "speed", "duration", "durationSec",
                         "distance", "averageHr", "averageHR", "maxHr", "maxHR")


def _split_summary_rows(client, activity_id) -> list | None:
    """A run's split-summary rows: the saved copy, else one Garmin call (saved).

    Returns None only when Garmin could not be reached, so the caller can tell
    "no laps" from "could not ask".
    """
    saved = _get_saved_laps(client, "splits", activity_id)
    if saved is not _MISSING:
        return saved or []
    try:
        data = client.get_activity_split_summaries(str(activity_id))
    except Exception:
        return None

    # Defensive: accept {"splitSummaries": [...]} or a bare list
    if isinstance(data, dict):
        splits = data.get("splitSummaries") or data.get("splits") or []
    elif isinstance(data, list):
        splits = data
    else:
        splits = []
    rows = [{k: s[k] for k in _SPLIT_SUMMARY_FIELDS if k in s}
            for s in splits if isinstance(s, dict)]
    _save_laps(client, "splits", activity_id, rows)
    return rows


# The lap fields the coach's read of one run uses.
_RUN_LAP_FIELDS = ("distance", "duration", "elapsedDuration",
                   "averageSpeed", "averageHR", "maxHR", "elevationGain", "intensityType")


def _run_laps(client, activity_id) -> list:
    """One run's real laps, in the order they were run: the saved copy, else
    one Garmin call (saved). Raises when Garmin could not be reached."""
    saved = _get_saved_laps(client, "laps", activity_id)
    if saved is not _MISSING:
        return saved or []
    data = client.get_activity_splits(str(activity_id))
    laps = [{k: lap[k] for k in _RUN_LAP_FIELDS if lap.get(k) is not None}
            for lap in (data or {}).get("lapDTOs") or [] if isinstance(lap, dict)]
    _save_laps(client, "laps", activity_id, laps)
    return laps


def _run_detail(client, activity_id) -> dict:
    """What only the full activity record carries: the runner's own note and
    effort rating. Not saved, because a note can be edited after the run.
    Raises when Garmin could not be reached."""
    data = client.get_activity(str(activity_id))
    data = data if isinstance(data, dict) else {}
    summary = data.get("summaryDTO")
    summary = summary if isinstance(summary, dict) else {}
    # Garmin stores the 1-10 effort rating as 10-100.
    rpe = _parse_float(summary.get("directWorkoutRpe"))
    note = data.get("description")
    return {
        "note": " ".join(note.split())[:500] if isinstance(note, str) else "",
        "rpe": round(rpe / 10) if rpe else None,
    }


def _fetch_lap_summaries(client, activity_id, goal_pace_ms: float = 0) -> dict | None:
    """Fetch compact lap-level data for one activity via split_summaries.

    Returns {"laps": [...], "work_lap_count", "rest_lap_count",
    "work_avg_pace_ms", "rest_avg_pace_ms"} where work laps are those at or
    faster than goal pace (the actual reps) and rest laps are the recovery
    between them. This surfaces the true session structure that blended
    averages hide.
    """
    splits = _split_summary_rows(client, activity_id)
    if splits is None:
        return None

    laps = []
    work_paces, rest_paces = [], []
    for s in splits:
        if not isinstance(s, dict):
            continue
        lap_speed = s.get("averageSpeed") or s.get("speed")
        if lap_speed is None or lap_speed <= 0:
            continue
        lap = {
            "duration_s": s.get("duration") or s.get("durationSec") or 0,
            "distance_m": s.get("distance") or 0,
            "avg_pace_ms": round(lap_speed, 2),
            "avg_hr": s.get("averageHr") or s.get("averageHR"),
            "max_hr": s.get("maxHr") or s.get("maxHR"),
        }
        laps.append(lap)
        # Work lap = at/faster than goal pace; rest = slower (recovery)
        if goal_pace_ms > 0 and lap_speed >= goal_pace_ms:
            work_paces.append(lap_speed)
        else:
            rest_paces.append(lap_speed)

    if not laps:
        return None

    def _avg(vals):
        return round(sum(vals) / len(vals), 2) if vals else None

    return {
        "laps": laps,
        "work_lap_count": len(work_paces),
        "rest_lap_count": len(rest_paces),
        "work_avg_pace_ms": _avg(work_paces),
        "rest_avg_pace_ms": _avg(rest_paces),
    }


def _fetch_activities_for_ai(client, limit: int = 30, goal_pace_ms: float = 0, summaries=None) -> list[dict]:
    """Fetch recent activities in the format ai-radar.py needs for its prompt.

    Returns a list of dicts with the same keys ai-radar.py uses:
    name, type, date, distance_km, duration_min, avg_hr, max_hr, calories,
    elevation_gain, avg_pace_ms, avg_cadence, training_effect.

    When goal_pace_ms is provided, sessions flagged as speedwork (tempo/
    interval) get lap-level details attached (capped at LAP_DETAIL_CAP) so the
    AI can see work/rest structure instead of rest-diluted averages.
    """
    activities_data = []
    acts = summaries[:limit] if summaries is not None else client.get_activities(0, limit)
    # Read every saved lap set in two MGETs up front; only runs never seen
    # before reach Garmin below.
    _prefetch_tag_laps(client, acts, goal_pace_ms)
    _prefetch_saved_laps(client, "splits", [a.get("activityId") for a in acts if isinstance(a, dict)])
    # Track how many lap fetches we've done to respect the cap
    lap_fetches = 0
    for a in acts:
        type_key = (a.get("activityType") or {}).get("typeKey") or ""
        if type_key.lower() == "trail_running":
            continue
        entry = {
            "name": a.get("activityName", ""),
            "type": type_key,
            "date": a.get("startTimeLocal", ""),
            "distance_km": round(a.get("distance", 0) / 1000, 2),
            "duration_min": round(a.get("duration", 0) / 60, 1),
            "avg_hr": a.get("averageHR"),
            "max_hr": a.get("maxHR"),
            "calories": a.get("calories"),
            "elevation_gain": round(a.get("elevationGain", 0), 1),
            "avg_pace_ms": a.get("averageSpeed"),
            "avg_cadence": a.get("averageRunningCadenceInStepsPerMinute"),
            "training_effect": a.get("aerobicTrainingEffect"),
        }
        # Attach lap details only for quality-tagged sessions (same single
        # classifier as the UI tag), up to the cap — each lap fetch is one
        # extra Garmin API call, so keep the count low
        if (
            goal_pace_ms > 0
            and type_key.lower() in RUNNING_TYPES
            and lap_fetches < LAP_DETAIL_CAP
            and _classify_run(_with_tag_laps(client, a, goal_pace_ms), goal_pace_ms) in ("Speedwork", "Tempo", "Tempo Long")
            and a.get("activityId")
        ):
            laps = _fetch_lap_summaries(client, a["activityId"], goal_pace_ms)
            if laps:
                entry["laps"] = laps
                lap_fetches += 1
        activities_data.append(entry)
    return activities_data


def _trail_runs_for_ai(activities, since: str = "") -> list[dict]:
    """Trail runs for the readiness prompt's own TRAIL RUNS block.

    Takes slim UI activities (the shape _slim_activity returns). Pace is left
    out on purpose: terrain slows it, so the model gets endurance, load and climbing
    (distance, time, ascent, heart rate, training effect) and nothing it could
    mistake for road fitness. `since` (YYYY-MM-DD) keeps the block to the same
    window as the road activities beside it.
    """
    runs = []
    for a in activities or []:
        if (a.get("type") or "").lower() not in TRAIL_TYPES:
            continue
        day = (a.get("start_time") or "")[:10]
        if not day or (since and day < since):
            continue
        runs.append({
            "name": a.get("name", ""),
            "date": a.get("start_time", ""),
            "distance_km": a.get("distance"),
            "duration_min": a.get("duration"),
            "elevation_gain": a.get("elevation_gain"),
            "avg_hr": a.get("avg_hr"),
            "max_hr": a.get("max_hr"),
            "training_effect": a.get("training_effect"),
        })
    return runs


def _trail_prompt_block(trail_runs) -> str:
    """The readiness prompt's TRAIL RUNS section, or "" when there are none."""
    if not trail_runs:
        return ""
    return (
        "TRAIL RUNS (same window, listed separately from the road activities above):\n"
        "Use these for Aerobic Endurance (distance, time on feet and heart rate), training load, "
        "back-to-back loading, climbing and durability. "
        "Terrain slows trail pace, so pace is deliberately left out: never use trail runs to judge "
        "pace, speed, lactate threshold, running economy or race pace, and never work a pace out from "
        "their distance and time. Name trail km as trail, not as road mileage. A trail run the day before an easy road run or an HRV dip is load "
        "that explains it.\n"
        + json.dumps(trail_runs, indent=2)
    )


# --- Coach plan helpers ---


def _phase_boundaries(race_distance_km, total_plan_days):
    """Return distance-aware phase lengths scaled to the available block."""
    distance = _parse_float(race_distance_km) or 42.2
    total_days = max(0, int(total_plan_days or 0))
    taper_days = 7
    if distance <= 10:
        specificity_min, specificity_max, sharpen_days = 21, 35, 7
    elif distance <= 21.1:
        specificity_min, specificity_max, sharpen_days = 28, 42, 7
    else:
        specificity_min, specificity_max, sharpen_days = 42, 56, 14

    development_days = max(0, total_days - taper_days - sharpen_days)
    scaled_specificity = int((development_days * 0.45 + 3.5) // 7) * 7
    specificity_days = min(
        development_days,
        max(specificity_min, min(specificity_max, scaled_specificity)),
    ) if development_days else 0
    return {
        "taper_days": taper_days,
        "sharpen_days": sharpen_days,
        "specificity_days": specificity_days,
    }


def _phase_for_days_left(days_left, boundaries=None):
    """Map days remaining to a phase using this plan's calculated boundaries."""
    if days_left < 0:
        return "post_race"
    phase_days = boundaries or {
        "taper_days": 7,
        "sharpen_days": 14,
        "specificity_days": 22,
    }
    taper_end = phase_days["taper_days"]
    sharpen_end = taper_end + phase_days["sharpen_days"]
    specificity_end = sharpen_end + phase_days["specificity_days"]
    if days_left < taper_end:
        return "taper"
    if days_left < sharpen_end:
        return "sharpen"
    if days_left < specificity_end:
        return "specificity"
    return "build"


async def _call_ai(prompt, api_key, account, effort="medium"):
    """One AI call returning parsed JSON (the chunk's days array).

    Raises RateLimitExceeded once `account` is over its daily cap.
    """
    _reserve_ai_call(prompt, account)
    ai_client = AsyncOpenAI(api_key=api_key)
    response = await ai_client.chat.completions.create(
        model="gpt-5.6-luna",
        messages=[
            {"role": "system", "content": "You are an expert running coach. Return only valid JSON."},
            {"role": "user", "content": prompt}
        ],
        response_format={"type": "json_object"},
        # gpt-5.6-luna only supports max_completion_tokens + reasoning_effort (no temperature)
        # The model's reasoning counts toward this too, so a full week needs
        # the room or the JSON arrives cut off.
        max_completion_tokens=8192,
        reasoning_effort=effort
    )
    content = response.choices[0].message.content if response.choices else None
    if not content:
        raise ValueError("AI returned empty response")
    parsed = json.loads(content)
    if not isinstance(parsed, dict):
        raise ValueError("AI returned a non-object JSON payload")
    return parsed


def _fetch_recent_activities_with_laps(client, days: int = 14, goal_pace_ms: float = 0) -> list[dict]:
    """Fetch the last `days` of running activities with lap detail for every run.

    Reuses _fetch_lap_summaries — the same per-activity lap fetcher ai-radar
    already uses — but applies it to ALL runs inside a date-bounded window
    (not just speedwork, and without ai-radar's 10-session cap). This powers
    the coach plan page's "Last 2 Weeks" history (expandable lap detail) and
    gives GPT full lap structure for plan generation.
    """
    from datetime import date, timedelta

    today = date.today()
    start_str = (today - timedelta(days=days - 1)).isoformat()
    end_str = today.isoformat()
    try:
        # No activitytype filter — see _compute_weekly_mileage. The typeKey
        # check in the loop below is the single source of truth for what counts
        # as a run, so a Garmin-side filter can only ever disagree with it.
        activities = client.get_activities_by_date(start_str, end_str)
    except Exception:
        return []

    # Saved laps for the whole window in two MGETs — see _prefetch_saved_laps.
    _prefetch_tag_laps(client, activities, goal_pace_ms)
    _prefetch_saved_laps(client, "splits", [a.get("activityId") for a in activities if isinstance(a, dict)])

    result = []
    for a in activities:
        type_key = (a.get("activityType") or {}).get("typeKey", "unknown")
        if type_key.lower() not in RUNNING_TYPES:
            continue
        # Reuse the shared slim shape (same UI fields + single run classifier)
        entry = _slim_activity(_with_tag_laps(client, a, goal_pace_ms), goal_pace_ms)
        entry["laps"] = (
            _fetch_lap_summaries(client, a["activityId"], goal_pace_ms)
            if a.get("activityId")
            else None
        )
        result.append(entry)

    # Newest first so the timeline reads most-recent at the top
    result.sort(key=lambda x: x.get("start_time") or "", reverse=True)
    return result


# ---------------------------------------------------------------------------
# Canonical workout model
# ---------------------------------------------------------------------------
# One structured object is shared by every consumer of a planned workout: the
# plan card, the detail sheet, the Garmin upload, and the coach insight. The
# AI proposes a session SHAPE (segments, each with a role and an effort); the
# compiler below resolves each segment's pace from the runner's CURRENT
# fitness zones (_compute_pace_zones — easy / long-run pace from recent easy
# runs, quality pace from recent fast work, ramped toward goal pace across the
# block) and computes every distance / duration / total exactly once. Because
# the totals are DERIVED from the segments, the consumers can never disagree:
# what the card shows is what the watch gets and what the insight describes.

# Segment role -> Garmin step type key
SEGMENT_STEP_TYPE = {
    "warmup": "warmup",
    "main": "interval",
    "recovery": "recovery",
    "cooldown": "cooldown",
    "rest": "rest",
}

# Garmin step type ids (mirrors garminconnect.workout.StepType)
_STEP_TYPE_IDS = {
    "warmup": 1, "cooldown": 2, "interval": 3, "recovery": 4,
    "rest": 5, "repeat": 6, "other": 7, "main": 8,
}

# Segment effort -> pace-zone name produced by _compute_pace_zones. This is
# how a segment inherits the runner's current fitness pace (easy, long-run,
# tempo, intervals, speedwork) or the race-goal pace — the paces come from
# the runner's recent training + the block ramp, not a fixed guess.
EFFORT_TO_ZONE = {
    "recovery": "Recovery",
    "easy": "Easy",
    "long_run": "Long Run",
    "tempo": "Tempo",
    "intervals": "Intervals",
    "speed": "Speedwork",
    "goal_pace": "Race",
}

# Display labels for the detail sheet
_STEP_KIND_LABEL = {
    "warmup": "Warm up", "main": "Run", "recovery": "Recover",
    "cooldown": "Cool down", "rest": "Rest", "interval": "Run",
}


def _segment_zone_pace(effort: str, zones: dict):
    """Return (pace_str, pace_sec) for a segment effort from the pace zones."""
    zone = EFFORT_TO_ZONE.get((effort or "").strip().lower())
    if not zone or not zones:
        return None, None
    pace_str = zones.get(zone)
    if not pace_str:
        return None, None
    return pace_str, _pace_str_sec(pace_str)


def _default_segments(spec: dict, wtype: str) -> list:
    """Synthesize a segment list for a spec with no explicit segments.

    Used for plans generated before the AI emitted segments (cached plans)
    and for legacy callers. The AI's distance_km/duration_min is treated as
    the SESSION TOTAL and split into warm-up / main / cool-down, so the main
    block is never inflated to the whole session (the old template bug).
    """
    total_km = _parse_float(spec.get("distance_km"))
    total_min = _parse_float(spec.get("duration_min"))
    t = (wtype or "Easy").strip().lower()
    desc = (spec.get("description") or "").lower()

    if t == "recovery":
        effort = "recovery"
    elif t == "long run":
        effort = "long_run"
    elif t == "race":
        effort = "goal_pace"
    elif t in ("tempo", "threshold"):
        effort = "goal_pace" if ("goal pace" in desc or "race pace" in desc) else "tempo"
    elif t in ("intervals", "interval", "fartlek"):
        effort = "intervals"
    elif t in ("speedwork", "speed"):
        effort = "speed"
    else:
        effort = "easy"

    # Steady types: the whole session is one block at the type's pace.
    if t in ("easy", "recovery", "long run", "race") or not total_km:
        seg = {"role": "main", "end": "distance", "effort": effort}
        if total_km:
            seg["distance_km"] = total_km
        elif total_min:
            seg["end"] = "time"
            seg["duration_min"] = total_min
        else:
            seg["distance_km"] = 5.0
        return [seg]

    # Quality types: split the total into warm-up / main / cool-down so the
    # main block is the remainder, never the whole distance.
    warm = min(2.0, round(total_km * 0.30, 2))
    cool = min(2.0, round(total_km * 0.20, 2))
    main_km = round(total_km - warm - cool, 2)
    if main_km <= 0:
        warm, cool, main_km = 0.0, 0.0, total_km
    segs = []
    if warm > 0:
        segs.append({"role": "warmup", "end": "distance", "distance_km": warm, "effort": "easy"})
    if effort in ("intervals", "speed"):
        # Nobody holds these paces for the whole block — split it into reps
        # with a jog between them.
        rep_km, jog_km = (1.0, 0.4) if effort == "intervals" else (0.4, 0.2)
        segs.append({"role": "main", "end": "distance", "distance_km": rep_km, "effort": effort,
                     "reps": max(2, round(main_km / (rep_km + jog_km))),
                     "recovery": {"distance_km": jog_km, "effort": "recovery"}})
    else:
        segs.append({"role": "main", "end": "distance", "distance_km": main_km, "effort": effort})
    if cool > 0:
        segs.append({"role": "cooldown", "end": "distance", "distance_km": cool, "effort": "easy"})
    return segs


def _resolve_segment(seg, zones: dict, order: int):
    """Resolve one raw segment into a concrete step: pace from its effort, and
    BOTH distance and duration filled in (whichever the segment did not
    declare is computed from its pace), so the totals always reconcile."""
    if not isinstance(seg, dict):
        return None
    role = (seg.get("role") or "main").strip().lower()
    if role not in SEGMENT_STEP_TYPE:
        role = "main"
    effort = (seg.get("effort") or "").strip().lower()
    pace_str, pace_sec = _segment_zone_pace(effort, zones)

    distance_km = _parse_float(seg.get("distance_km"))
    duration_min = _parse_float(seg.get("duration_min"))
    end = (seg.get("end") or "").strip().lower()
    if end not in ("distance", "time"):
        end = "time" if (duration_min and not distance_km) else "distance"

    # Fill the missing dimension from the resolved pace so every segment
    # carries both units and the session total is exact in distance and time.
    if pace_sec:
        if end == "distance" and distance_km and not duration_min:
            duration_min = round(distance_km * pace_sec / 60.0, 1)
        elif end == "time" and duration_min and not distance_km:
            distance_km = round(duration_min * 60.0 / pace_sec, 2)
    if distance_km is None and duration_min is None:
        return None

    reps = int(seg.get("reps") or 1)
    if reps < 1:
        reps = 1

    resolved = {
        "role": role,
        "step": SEGMENT_STEP_TYPE[role],
        "end": end,
        "distance_km": distance_km,
        "duration_min": duration_min,
        "effort": effort or None,
        "pace_min_per_km": pace_str,
        "pace_ms": round(1000.0 / pace_sec, 4) if pace_sec else None,
        "reps": reps,
        "order": order,
    }
    # Optional recovery between reps (interval sessions). Force a recovery
    # role/effort when the caller left them out.
    rec = seg.get("recovery")
    if reps > 1 and isinstance(rec, dict):
        rec = dict(rec)
        rec.setdefault("role", "recovery")
        rec.setdefault("effort", "recovery")
        resolved["recovery"] = _resolve_segment(rec, zones, order + 1)
    return resolved


def _segment_contribution(seg: dict) -> tuple:
    """Distance (km) and duration (min) a segment contributes to the total,
    accounting for reps and the recovery between them."""
    reps = seg.get("reps") or 1
    km = (seg.get("distance_km") or 0) * reps
    mins = (seg.get("duration_min") or 0) * reps
    rec = seg.get("recovery")
    if isinstance(rec, dict):
        km += (rec.get("distance_km") or 0) * reps
        mins += (rec.get("duration_min") or 0) * reps
    return km, mins


def _segment_detail(seg: dict) -> str:
    """Human detail for a step: distance in km (or m under 1 km) or a time."""
    if seg.get("end") == "distance":
        km = seg.get("distance_km")
        if km is None:
            return ""
        return f"{round(km * 1000)} m" if km < 1 else f"{km:g} km"
    mins = seg.get("duration_min")
    if mins is None:
        return ""
    if mins < 1:
        return f"{int(round(mins * 60))} s"
    return f"{mins:g} min"


def _segments_to_steps(segments: list) -> list:
    """Flatten resolved segments into the detail sheet's step rows, so the
    displayed breakdown IS the compiled structure (the same data the watch
    gets), not a re-derived approximation."""
    out = []
    for seg in segments:
        reps = seg.get("reps") or 1
        label = _STEP_KIND_LABEL.get(seg.get("role"), "Run")
        if reps > 1:
            out.append({"type": "Repeat", "detail": f"{reps}×", "level": 0, "pace": None})
            out.append({"type": label, "detail": _segment_detail(seg),
                        "level": 1, "pace": seg.get("pace_min_per_km")})
            rec = seg.get("recovery")
            if isinstance(rec, dict):
                out.append({"type": _STEP_KIND_LABEL.get(rec.get("role"), "Recover"),
                            "detail": _segment_detail(rec), "level": 1,
                            "pace": rec.get("pace_min_per_km")})
        else:
            out.append({"type": label, "detail": _segment_detail(seg),
                        "level": 0, "pace": seg.get("pace_min_per_km")})
    return out


def _compile_workout(spec: dict, pace_zones: dict, workout_type: str = "") -> dict:
    """Turn a workout spec into the canonical object every consumer reads.

    Resolves each segment's pace from the runner's current fitness zones,
    fills in both distance and duration per segment, and computes the session
    totals once. Also emits the flat `steps` rows for the detail sheet. The
    result carries the fields the frontend already renders (distance_km,
    duration_min, target_pace_min_per_km, steps) plus the new `segments` and
    `totals`, all derived from the same structure.
    """
    spec = dict(spec or {})
    zones = pace_zones or {}
    wtype = (workout_type or spec.get("type") or "Easy").strip()

    raw = spec.get("segments")
    if not isinstance(raw, list) or not raw:
        raw = _default_segments(spec, wtype)

    resolved = []
    for i, seg in enumerate(raw):
        r = _resolve_segment(seg, zones, i + 1)
        if r:
            resolved.append(r)
    if not resolved:
        resolved = [{
            "role": "main", "step": "interval", "end": "distance",
            "distance_km": _parse_float(spec.get("distance_km")) or 5.0,
            "duration_min": None, "effort": None, "pace_min_per_km": None,
            "pace_ms": None, "reps": 1, "order": 1,
        }]

    total_km = round(sum(_segment_contribution(s)[0] for s in resolved), 2)
    total_min = round(sum(_segment_contribution(s)[1] for s in resolved), 1)
    avg_pace = _format_pace_min_km((total_min * 60.0 / total_km) if total_km > 0 else None)

    # Headline pace = the main block's pace (what the session is "about"),
    # falling back to the first paced segment.
    main = next((s for s in resolved if s.get("role") == "main" and s.get("pace_min_per_km")), None)
    headline = (main or next((s for s in resolved if s.get("pace_min_per_km")), {})).get("pace_min_per_km")

    out = dict(spec)
    out["segments"] = resolved
    out["totals"] = {
        "distance_km": total_km or None,
        "duration_min": round(total_min) if total_min else None,
        "avg_pace_min_per_km": avg_pace,
    }
    if total_km:
        out["distance_km"] = total_km
    if total_min:
        out["duration_min"] = round(total_min)
    if headline:
        out["target_pace_min_per_km"] = headline
    out["steps"] = _segments_to_steps(resolved)
    return out


# Rep lengths a runner can find on a track or a watch.
_REP_LENGTHS_KM = (0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1.0, 1.2, 1.6, 2.0, 3.0)
_QUALITY_TYPES = ("tempo", "threshold", "intervals", "interval", "fartlek", "speedwork", "speed")


def _half_km(km) -> float:
    return round((km or 0) * 2) / 2


def _plain_km(km):
    """8.0 -> 8, so cards never print a trailing ".0"."""
    return int(km) if float(km).is_integer() else round(km, 1)


def _tidy_segment(seg: dict) -> dict:
    """One resolved segment with round numbers: whole or half kilometres for
    continuous running, standard rep lengths, and rests in half minutes or
    whole 100 m. Continuous running planned by time becomes a distance."""
    out = {"role": seg["role"], "effort": seg.get("effort"), "reps": seg.get("reps") or 1}
    km, mins = seg.get("distance_km"), seg.get("duration_min")
    by_time = seg.get("end") == "time"
    if out["reps"] > 1:
        if by_time and mins:
            out["duration_min"] = max(0.5, _half_km(mins)) if mins >= 1 else mins
        else:
            out["distance_km"] = (min(_REP_LENGTHS_KM, key=lambda r: abs(r - (km or 0)))
                                  if (km or 0) <= 3 else _half_km(km))
        rec = seg.get("recovery")
        if isinstance(rec, dict):
            rest = {"role": "recovery", "effort": rec.get("effort") or "recovery"}
            if rec.get("end") == "time" and rec.get("duration_min"):
                m = rec["duration_min"]
                rest["duration_min"] = max(0.5, _half_km(m)) if m >= 1 else m
            else:
                rest["distance_km"] = max(0.1, round(rec.get("distance_km") or 0.2, 1))
            out["recovery"] = rest
    elif km:
        out["distance_km"] = max(0.5, _half_km(km))
    else:
        out["duration_min"] = mins
    return out


def _tidy_workout(spec: dict, pace_zones: dict, workout_type: str = "", target_km=None,
                  hard_cap_km=None, step: float = 1.0) -> dict:
    """Compile a workout into a session a runner would write down.

    The total lands on a whole kilometre (`step`; 0.5 for the runner's own
    edits) and every step is a round number. The easy running soaks up the
    difference: the main block of a steady run, or the warm-up and cool-down
    of a quality session. `target_km` sets the total; `hard_cap_km` limits how
    much of a quality session is run hard. A timed jog between reps covers a
    slightly uneven distance, so those totals are rounded to the nearest step.
    """
    wtype = (workout_type or spec.get("type") or "Easy").strip()
    kind = wtype.lower()
    first = _compile_workout(spec, pace_zones, workout_type=wtype)
    if kind == "race":
        return first
    segs = [_tidy_segment(s) for s in first["segments"]]

    def km_of(items):
        return sum(_segment_contribution(_resolve_segment(s, pace_zones or {}, 1))[0] for s in items)

    def resize(seg, bigger):
        """Grow or shrink a block by one rep or half a kilometre."""
        if seg["reps"] > 1:
            if not bigger and seg["reps"] <= 2:
                return False
            seg["reps"] += 1 if bigger else -1
        elif seg.get("distance_km") and (bigger or seg["distance_km"] > 1):
            seg["distance_km"] += 0.5 if bigger else -0.5
        else:
            return False
        return True

    def fit(items, too_big):
        """Shrink the largest block until too_big() is satisfied."""
        while too_big():
            if not any(resize(s, False) for s in sorted(items, key=lambda s: -km_of([s]))):
                break

    def to_step(km):
        return round(km / step) * step

    total = target_km or first.get("distance_km") or 5
    if kind in _QUALITY_TYPES:
        # Quality never starts or ends cold: one warm-up and one cool-down,
        # added when missing, sized 1-3 km and 1-2 km.
        core = [s for s in segs if s["reps"] > 1 or s["role"] not in ("warmup", "cooldown")]
        hard = [s for s in core if s["effort"] not in ("easy", "recovery", "long_run")]
        if hard_cap_km:
            fit(hard, lambda: sum((s.get("distance_km") or 0) * s["reps"] for s in hard) > hard_cap_km)
        if target_km:
            fit(hard, lambda: km_of(core) > target_km - 2)
            while target_km - km_of(core) > 5.25 and hard and resize(hard[0], True):
                pass
        else:
            total = max(first.get("distance_km") or 0, km_of(core) + 2)
            total = min(total, km_of(core) + 5)
        total = to_step(total)
        ends = min(5.0, max(2.0, _half_km(total - km_of(core))))
        warm = min(3.0, max(1.0, _half_km(ends * 0.55)))
        segs = ([{"role": "warmup", "effort": "easy", "reps": 1, "distance_km": warm}] + core
                + [{"role": "cooldown", "effort": "easy", "reps": 1, "distance_km": ends - warm}])
    else:
        # Steady runs: the easy running is whatever is left of the total once
        # any faster blocks are in, and is always at least half of it.
        steady = [s for s in segs if s["reps"] == 1 and s["effort"] in ("easy", "recovery", "long_run", None)]
        main = max(steady, key=lambda s: s.get("distance_km") or 0) if steady else None
        if main is None:
            main = {"role": "main", "effort": "long_run" if kind == "long run" else "easy", "reps": 1}
            segs.insert(0, main)
        main.pop("duration_min", None)
        # An easy run is one run: a warm-up or cool-down at the same easy pace
        # right beside it is not a separate step.
        at = segs.index(main)
        start, end = at, at + 1
        while start > 0 and segs[start - 1] in steady:
            start -= 1
        while end < len(segs) and segs[end] in steady:
            end += 1
        main["role"] = "main"
        segs[start:end] = [main]
        total = max(step, to_step(total))
        others = [s for s in segs if s is not main]
        fit(others, lambda: km_of(others) > total / 2)
        main["distance_km"] = max(0.5, _half_km(total - km_of(others)))

    out = _compile_workout(dict(spec, segments=segs), pace_zones, workout_type=wtype)
    exact = out.get("distance_km") or total
    shown = _plain_km(total if abs(exact - total) <= 0.3 else to_step(exact))
    out["distance_km"] = shown
    out["totals"]["distance_km"] = shown
    return out


def _build_running_workout(workout: dict):
    """Build a Garmin running workout from a compiled coach-plan workout.

    Steps come straight from the workout's compiled `segments` — the same
    structure the card and detail sheet show — so the watch gets exactly what
    the runner saw. Warm-up / cool-down / recovery steps can end on distance
    OR time, per the segment, and every step carries a pace-zone target
    derived from the runner's current fitness (m/s range, so the pace shows
    on the watch during the run). Returns a RunningWorkout ready for
    client.upload_running_workout().
    """
    from garminconnect.workout import (
        RunningWorkout,
        WorkoutSegment,
        ExecutableStep,
        RepeatGroup,
    )

    title = workout.get("title") or "Run"
    description = workout.get("description") or ""
    segments = workout.get("segments")
    if not isinstance(segments, list) or not segments:
        # Legacy spec without compiled segments — compile it with no zones so
        # the structure is still internally consistent.
        segments = _compile_workout(workout, {}).get("segments") or []

    # Carry the headline pace in the description too, so the watch shows it as
    # text even before the run starts.
    headline = workout.get("target_pace_min_per_km")
    if headline:
        description = (f"{description} Target pace: {headline}/km." if description
                       else f"Target pace: {headline}/km.")

    def make_step(seg, order):
        """One ExecutableStep from a resolved segment. Distance-based steps
        are built directly (the library's warm-up/cool-down helpers only offer
        time), so any role can end on distance or time."""
        step_key = seg.get("step") or "interval"
        if seg.get("end") == "time":
            value = (seg.get("duration_min") or 0) * 60.0
            cond = {"conditionTypeId": 2, "conditionTypeKey": "time",
                    "displayOrder": 2, "displayable": True}
        else:
            value = (seg.get("distance_km") or 0) * 1000.0
            cond = {"conditionTypeId": 3, "conditionTypeKey": "distance",
                    "displayOrder": 3, "displayable": True}
        step = ExecutableStep(
            stepOrder=order,
            stepType={
                "stepTypeId": _STEP_TYPE_IDS.get(step_key, 3),
                "stepTypeKey": step_key,
                "displayOrder": _STEP_TYPE_IDS.get(step_key, 3),
            },
            endCondition=cond,
            endConditionValue=value,
        )
        # Pace target lives ON the step (targetValueOne/Two), not nested in
        # targetType — Garmin discards nested values. valueOne is the faster
        # bound, valueTwo the slower bound.
        pace_ms = seg.get("pace_ms")
        if pace_ms:
            step.targetType = {"workoutTargetTypeId": 6,
                               "workoutTargetTypeKey": "pace.zone", "displayOrder": 1}
            step.targetValueOne = round(pace_ms * 1.06, 4)
            step.targetValueTwo = round(pace_ms * 0.94, 4)
        return step

    steps = []
    order = 1
    for seg in segments:
        reps = seg.get("reps") or 1
        if reps > 1:
            children = [make_step(seg, 1)]
            rec = seg.get("recovery")
            if isinstance(rec, dict):
                children.append(make_step(rec, 2))
            steps.append(RepeatGroup(
                stepOrder=order,
                stepType={"stepTypeId": 6, "stepTypeKey": "repeat", "displayOrder": 6},
                numberOfIterations=reps,
                workoutSteps=children,
            ))
        else:
            steps.append(make_step(seg, order))
        order += 1

    est_min = (workout.get("totals") or {}).get("duration_min") or workout.get("duration_min")
    est_secs = int(est_min * 60) if est_min else 1800

    segment = WorkoutSegment(
        segmentOrder=1,
        sportType={"sportTypeId": 1, "sportTypeKey": "running", "displayOrder": 1},
        workoutSteps=steps,
    )
    return RunningWorkout(
        workoutName=title,
        estimatedDurationInSecs=est_secs,
        workoutSegments=[segment],
        description=description,
    )


def _median(vals: list) -> float | None:
    """Return the median of a numeric list, or None when empty."""
    if not vals:
        return None
    s = sorted(vals)
    n = len(s)
    mid = n // 2
    return s[mid] if n % 2 else (s[mid - 1] + s[mid]) / 2


def _format_pace_min_km(sec_per_km) -> str | None:
    """Format seconds-per-km as "M:SS", or None for an invalid value."""
    if sec_per_km is None or sec_per_km <= 0:
        return None
    mins = int(sec_per_km // 60)
    secs = int(round(sec_per_km % 60))
    if secs >= 60:
        mins += 1
        secs -= 60
    return f"{mins}:{secs:02d}"


def _race_equivalent_paces(race_sec_per_km, race_km) -> dict | None:
    """Training paces (sec/km) for a runner who races race_km at that pace.

    The result is converted to equivalent efforts with Riegel's formula
    (time grows with distance to the power 1.06), so the paces fit the race
    distance: threshold is the pace the runner could hold for one hour, which
    is slower than 5K pace but faster than marathon pace. One fixed offset
    from race pace cannot be right for both.
    - Tempo: one-hour race pace. Intervals: 5K pace. Speedwork: 1500 m pace.
    - Recovery / Easy / Long Run: 5K pace plus 42 / 32 / 30%, the middle of
      the usual conversational range.
    """
    if not race_sec_per_km or not race_km:
        return None
    total_sec = race_sec_per_km * race_km

    def pace_over(km):
        return total_sec * (km / race_km) ** 1.06 / km

    five_k = pace_over(5)
    one_hour_km = race_km * (3600 / total_sec) ** (1 / 1.06)
    return {
        "Recovery": five_k * 1.42,
        "Easy": five_k * 1.32,
        "Long Run": five_k * 1.30,
        "Tempo": 3600 / one_hour_km,
        "Intervals": five_k,
        "Speedwork": pace_over(1.5),
    }


def _race_result_paces(goal: dict | None) -> dict | None:
    """Derive training paces from the runner's latest race result — the
    fitness anchor used only when recent history is sparse (live Garmin
    data always wins). Returns a {workout_type: "M:SS"} map, or None when
    no usable race result is stored.

    Uses the same conversion as the goal fallback, but from the ACTUAL
    result instead of the aspirational goal.
    """
    if not goal:
        return None
    label = (goal.get("fitness_race_distance") or "").strip()
    dist_km = _parse_float(label)
    if not dist_km:
        dist_km = {
            "5K": 5, "10K": 10, "15K": 15, "21.1K": 21.1,
            "Half Marathon": 21.1, "Marathon": 42.2, "42.2K": 42.2,
        }.get(label, 0)
    if not dist_km:
        return None
    total_sec = 0
    try:
        vals = [int(x) for x in str(goal.get("fitness_race_time") or "").split(":")]
        if len(vals) == 3:
            total_sec = vals[0] * 3600 + vals[1] * 60 + vals[2]
        elif len(vals) == 2:
            total_sec = vals[0] * 60 + vals[1]
    except (ValueError, TypeError):
        return None
    if total_sec <= 0:
        return None
    paces = _race_equivalent_paces(total_sec / dist_km, dist_km)
    return {t: _format_pace_min_km(p) for t, p in paces.items()}


QUALITY_TAGS = ("Speedwork", "Tempo", "Tempo Long")
LONG_RUN_MIN_KM = 12


def _long_run_floor_km(history: list[dict]) -> float:
    """The distance from which a run is one of this runner's long runs.

    12 km, or half the longest recent run when that is further (never above
    16 km): a marathoner who runs 30 km on Sundays does 14 km tempo sessions
    midweek, and those are not long runs.
    """
    longest = max((a.get("distance") or 0 for a in history or []), default=0)
    return min(16, max(LONG_RUN_MIN_KM, longest / 2))


def _fitness_samples(history: list[dict]) -> tuple:
    """Bucket recent runs into easy and quality samples, each carrying the
    run itself (so the UI can show which runs produced a pace).

    Quality samples use the lap-level work-rep pace when available — immune
    to stops/pauses between sets dragging a blended average down and
    mis-tagging the session as easy. Returns (easy_samples, fast_samples),
    each a list of {"sec": seconds-per-km, "run": activity}.
    """
    easy, fast = [], []
    for a in history:
        tag = a.get("run_tag") or ""
        laps = a.get("laps")
        # A long run with a few kilometres at goal pace is still a long run:
        # those laps are not speedwork and must not set the interval pace.
        if (a.get("distance") or 0) >= LONG_RUN_MIN_KM and tag not in QUALITY_TAGS:
            laps = None
        if isinstance(laps, dict) and (laps.get("work_lap_count") or 0) > 0:
            work_pace_ms = laps.get("work_avg_pace_ms")
            if work_pace_ms and work_pace_ms > 0:
                fast.append({"sec": 1000 / work_pace_ms, "run": a})
                continue
        pace_ms = a.get("avg_pace") or 0
        if not pace_ms or pace_ms <= 0:
            continue
        sec = 1000 / pace_ms
        # Only supported easy or quality tags should anchor training paces.
        if tag in QUALITY_TAGS:
            fast.append({"sec": sec, "run": a})
        elif tag in ("Easy", "Recovery", "Warmup", "LSD"):
            easy.append({"sec": sec, "run": a})
    return easy, fast


def _long_run_samples(history: list[dict]) -> list:
    """Every long run, at whatever pace it was run.

    Distance decides first: a fast long run is still a long run, and holding
    pace over distance is the best endurance evidence there is. Returns []
    when there are none, so the caller can fall back to the easy runs.
    """
    floor = _long_run_floor_km(history)
    return [{"sec": 1000 / a["avg_pace"], "run": a} for a in history
            if (a.get("distance") or 0) >= floor and (a.get("avg_pace") or 0) > 0]


def _recent_pace_groups(history: list[dict]) -> tuple:
    """(long runs, speedwork) for the Recent paces card and its verdict.

    Long runs are taken out by distance before pace is looked at; only the
    shorter runs can be speedwork. No run is in both.
    """
    floor = _long_run_floor_km(history)
    return _long_run_samples(history), [
        s for s in _fitness_samples(history)[1] if (s["run"].get("distance") or 0) < floor]


def _cap_recent(samples: list, limit: int) -> list:
    """Keep only the most recent `limit` samples.

    History arrives newest-first from both the Garmin fetch and the cache, but
    sort defensively so the cap always drops the OLDEST runs rather than an
    arbitrary slice.
    """
    if not limit or len(samples) <= limit:
        return samples
    return sorted(
        samples,
        key=lambda s: ((s.get("run") or {}).get("start_time") or ""),
        reverse=True,
    )[:limit]


def _fitness_medians(history: list[dict]) -> tuple:
    """Median easy and quality paces (sec/km) from recent runs.

    Quality work uses the lap-level work-rep pace when available — immune to
    stops/pauses between sets dragging a blended average down and mis-tagging
    the session as easy. Returns (easy_sec, fast_sec); either may be None.
    """
    easy, fast = _fitness_samples(history)
    return _median([s["sec"] for s in easy]), _median([s["sec"] for s in fast])


def _pace_range_sec(secs) -> tuple | None:
    """(lo, hi) pace range in seconds-per-km for a sample list.

    Interquartile range (25th-75th percentile) for >= 5 samples so a single
    outlier run cannot stretch it; plain min-max for 2-4 samples (the whole
    spread is honest at that size); None below 2 samples.
    """
    s = sorted(secs)
    n = len(s)
    if n < 2:
        return None
    if n < 5:
        return s[0], s[-1]
    return s[(n - 1) // 4], s[(3 * (n - 1)) // 4]


def _pace_str_sec(pace_str) -> float | None:
    """Parse "M:SS" back to seconds-per-km (for ramp interpolation)."""
    try:
        parts = [int(x) for x in str(pace_str).split(":")]
        if len(parts) == 2:
            return parts[0] * 60 + parts[1]
    except (ValueError, TypeError):
        pass
    return None


def _compute_pace_zones(goal_pace_ms: float, history: list[dict], fitness_anchor: dict | None = None,
                        ramp_fraction: float = 0.0, race_distance_km: float | None = None) -> dict:
    """Derive per-workout-type target paces from recent fitness + race goal.

    Train at current fitness, not at a rigid goal time: recent paces are the
    primary anchor, and the paces the race goal implies (see
    _race_equivalent_paces) are only a fallback when recent data is sparse.
    Fast paces use the lap-level work-rep pace when available — immune to
    stops/pauses between sets dragging a session's blended average down and
    mis-tagging it as easy.

    ramp_fraction (0..1) moves the QUALITY paces linearly from current fitness
    (0) toward the goal-derived value (1) across the block, and never slow down
    for a goal the runner is already faster than. Easy, recovery and
    long-run paces never ramp: they have to stay conversational at today's
    fitness, whatever the goal is. Returns {workout_type: "M:SS"} for display;
    the numeric values are never user- or AI-editable.
    """
    goal_sec = 1000 / goal_pace_ms if (goal_pace_ms and goal_pace_ms > 0) else None
    goal = _race_equivalent_paces(goal_sec, race_distance_km or 21.1) if goal_sec else {}

    easy, fast = _fitness_samples(history)
    easy_sec = _median([s["sec"] for s in easy])
    is_tempo = lambda s: (s["run"].get("run_tag") or "") in ("Tempo", "Tempo Long")
    tempo_sec = _median([s["sec"] for s in fast if is_tempo(s)])
    reps_sec = _median([s["sec"] for s in fast if not is_tempo(s)])

    # Current-fitness values (seconds per km)
    fitness = {}
    if easy_sec:
        fitness.update({"Recovery": easy_sec + 15, "Easy": easy_sec, "Long Run": easy_sec})
    # Tempo and interval pace are different efforts, so each comes from its own
    # sessions; when only one kind was run, the other is worked out from it by
    # the usual gap between them. With both, intervals take the slower reading,
    # because a few very short reps would otherwise set the pace for long ones.
    gaps = goal or _race_equivalent_paces(300, 5)
    if tempo_sec or reps_sec:
        from_tempo = tempo_sec * gaps["Intervals"] / gaps["Tempo"] if tempo_sec else 0
        intervals = max(reps_sec or 0, from_tempo)
        fitness["Tempo"] = tempo_sec or reps_sec * gaps["Tempo"] / gaps["Intervals"]
        fitness["Intervals"] = intervals
        fitness["Speedwork"] = intervals * gaps["Speedwork"] / gaps["Intervals"]

    frac = min(1.0, max(0.0, ramp_fraction))
    zones = {}
    for wtype in ("Recovery", "Easy", "Long Run", "Tempo", "Intervals", "Speedwork"):
        g = goal.get(wtype)
        # No recent runs of this kind — the latest race result, then the goal.
        f = (fitness.get(wtype)
             or _pace_str_sec((fitness_anchor or {}).get(wtype))
             or g)
        if f and g and g < f and wtype in ("Tempo", "Intervals", "Speedwork"):
            f += (g - f) * frac
        zones[wtype] = _format_pace_min_km(f)
    # The race-day workout always targets the goal pace itself — a Race
    # workout is the goal effort by definition, never a derived zone.
    if goal_sec:
        zones["Race"] = _format_pace_min_km(goal_sec)
    return zones


def _flatten_workout_steps(workout_dict: dict, pace_zones: dict | None = None, workout_type: str = "", main_pace: str | None = None) -> list[dict]:
    """Flatten a native Garmin workout into readable steps for the UI.

    Garmin's native workout model is workoutSegments -> workoutSteps, where each
    step carries a stepType (warmup/interval/recovery/cooldown/repeat), an
    endCondition (time/distance), and a target. This walks that structure and
    returns a flat list of {type, detail, level} rows the detail sheet can
    render as a numbered procedure. Steps inside a repeat group get level 1 so
    the UI can indent them beneath the "Repeat N×" marker.

    Pace zones (optional) are used to append a target pace to each step's
    detail string, so the runner knows how fast each segment should be:
    - Warm up / Cool down → Easy pace
    - Run (main) → main_pace when given (goal-pace sessions / race day),
      otherwise the workout type's target pace
    - Recover → Recovery pace
    - Rest → no pace (complete rest)
    """
    out = []
    for segment in workout_dict.get("workoutSegments") or []:
        for step in segment.get("workoutSteps") or []:
            _append_workout_step(step, out, 0, pace_zones, workout_type, main_pace)
    return out


def _append_workout_step(step: dict, out: list, level: int, pace_zones: dict | None = None, workout_type: str = "", main_pace: str | None = None):
    step_type = (step.get("stepType") or {}).get("stepTypeKey", "")
    # Repeat groups carry nested workoutSteps and a number of iterations
    if step_type == "repeat":
        iterations = step.get("numberOfIterations", 1)
        out.append({"type": "Repeat", "detail": f"{iterations}×", "level": level, "pace": None})
        for child in step.get("workoutSteps") or []:
            _append_workout_step(child, out, level + 1, pace_zones, workout_type, main_pace)
        return

    cond = (step.get("endCondition") or {}).get("conditionTypeKey", "")
    value = step.get("endConditionValue")
    if cond == "distance":
        detail = f"{value / 1000:g} km"
    elif cond == "time":
        secs = int(value or 0)
        detail = f"{secs // 60} min" if secs >= 60 else f"{secs} s"
    else:
        detail = ""
    kind_map = {
        "warmup": "Warm up",
        "cooldown": "Cool down",
        "interval": "Run",
        "recovery": "Recover",
        "rest": "Rest",
        "main": "Run",
        "other": "Run",
    }
    kind = kind_map.get(step_type, step_type.title())

    # Determine the target pace for this step based on its type:
    # - Warm up / Cool down → Easy pace (always easy effort)
    # - Run (main interval) → the workout type's target pace
    # - Recover → Recovery pace
    # - Rest → no pace (complete rest)
    step_pace = None
    if pace_zones and kind != "Rest":
        if kind in ("Warm up", "Cool down"):
            step_pace = pace_zones.get("Easy")
        elif kind == "Recover":
            step_pace = pace_zones.get("Recovery")
        else:
            step_pace = main_pace or pace_zones.get(workout_type) or pace_zones.get("Easy")

    out.append({"type": kind, "detail": detail, "level": level, "pace": step_pace})


# --- Delete everything stored for one account ---
#
# Every store keyed by the runner's email must be listed here.

# One key per email. The unversioned AI and fitness keys are older formats;
# the AI one never expired.
_ACCOUNT_KEY_PREFIXES = (
    RACE_GOAL_PREFIX, RACE_HISTORY_PREFIX, ACTIVITY_INSIGHT_PREFIX,
    AI_CACHE_PREFIX, "race:ai-cache:", "race:ai-cache:v2:",
    COACH_CACHE_PREFIX, COACH_PREFS_PREFIX, PLAN_SYNC_PREFIX,
    FITNESS_CACHE_PREFIX, "race:fitness:",
    COURSE_CACHE_PREFIX, COURSE_INSIGHT_PREFIX, COACH_ZH_PREFIX, COACH_CHAT_PREFIX,
    f"{GARMIN_CACHE_PREFIX}runner:",
)


def _keys_with_prefix(prefix: str) -> list:
    """Stored keys that really start with `prefix`, whatever characters it has."""
    if not _redis:
        return [k for k in list(_local_sessions) if k.startswith(prefix)]
    pattern = re.sub(r"([\\*?\[\]])", r"\\\1", prefix) + "*"
    found, cursor = [], 0
    while True:
        cursor, keys = _redis.scan(cursor, match=pattern, count=500)
        for key in keys:
            if isinstance(key, bytes):
                key = key.decode()
            if key.startswith(prefix):
                found.append(key)
        if str(cursor) in ("0", "b'0'"):
            return found


def _account_sessions(email: str) -> dict:
    """{token: email as that session stored it} for every session of the account."""
    wanted = email.strip().lower()
    if _redis:
        keys = _keys_with_prefix(SESSION_PREFIX)
        records = []
        for i in range(0, len(keys), 100):
            batch = keys[i:i + 100]
            records += [(k[len(SESSION_PREFIX):], v) for k, v in zip(batch, _redis.mget(*batch))]
    else:
        records = [(k, v) for k, v in list(_local_sessions.items()) if not k.startswith("race:")]
    matches = {}
    for token, sess in records:
        try:
            if isinstance(sess, (str, bytes)):
                sess = json.loads(sess)
            stored = sess.get("email") or ""
        except (ValueError, AttributeError):
            continue
        if stored.strip().lower() == wanted:
            matches[token] = stored
    return matches


def _delete_account_data(email: str, token: str) -> bool:
    """Permanently remove everything Pacey stores for `email`, then its sessions.

    Returns False if anything could not be removed; the caller's session is
    then kept so the runner can try again. Rate-limit counters stay.
    """
    def delete(key):
        if _redis:
            _redis.delete(key)
        else:
            _local_sessions.pop(key, None)

    try:
        sessions = _account_sessions(email) if email else {}
    except Exception:
        traceback.print_exc()
        return False
    forms = set()
    for value in [email, *sessions.values()]:
        forms.update({value, value.lower(), value.strip().lower()})
    forms.discard("")
    # Marked before the first delete, so nothing can be written back in between.
    _mark_deleted(forms)

    ok = True
    keys = {f"{prefix}{form}" for prefix in _ACCOUNT_KEY_PREFIXES for form in forms}
    # Token-keyed Garmin data, saved when a session had no email.
    keys.update(f"{GARMIN_CACHE_PREFIX}token:{t}" for t in {token, *sessions})
    for form in forms:
        # Families with a suffix. The suffix is checked too, so one address can
        # never reach into another's keys.
        for prefix, suffix in ((f"{COACH_CHUNK_PREFIX}{form}:", r"[0-9a-f]{16}"),
                               (f"{LAP_CACHE_PREFIX}{form}:", r"(tag|laps|splits):.*")):
            try:
                keys.update(k for k in _keys_with_prefix(prefix)
                            if re.fullmatch(suffix, k[len(prefix):], re.S))
            except Exception:
                traceback.print_exc()
                ok = False
    for key in keys:
        try:
            delete(key)
        except Exception:
            traceback.print_exc()
            ok = False
    for memo_key in [k for k in list(_lap_memo)
                     if any(k.startswith(f"{LAP_CACHE_PREFIX}{form}:") for form in forms)]:
        _lap_memo.pop(memo_key, None)
    if not ok:
        # The session is kept for another try, so the app keeps working meanwhile.
        _unmark_deleted(forms)
        return False

    # The caller's own session goes last.
    for other in [*(t for t in sessions if t != token), token]:
        try:
            _delete_session(other)
        except Exception:
            traceback.print_exc()
            _unmark_deleted(forms)
            return False
    return True
