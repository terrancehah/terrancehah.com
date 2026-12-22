"""Offline check: the two-factor step keeps the email that passed the password step.

Run: python tests/check-pacey-mfa-identity.py
"""

import asyncio
import json
import os
import sys
from pathlib import Path

# The check must never reach a real Redis, even when the variables are in the
# environment.
for name in ("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "STORAGE_REDIS_REST_URL"):
    os.environ.pop(name, None)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
import importlib.util

from lib import _shared as shared

spec = importlib.util.spec_from_file_location("api_garmin_auth", Path(shared.__file__).parents[1] / "garmin-auth.py")
auth_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(auth_mod)

ATTACKER = "attacker@example.com"
VICTIM = "victim@example.com"


class FakeTokens:
    def dumps(self):
        return json.dumps({"fake": "tokens"})


class FakeGarmin:
    needs_mfa = True

    def __init__(self, *args, **kwargs):
        self.client = FakeTokens()

    def login(self):
        return ("needs_mfa" if self.needs_mfa else None), None

    def resume_login(self, *args):
        return None

    def connectapi(self, *args):
        return {}

    def get_devices(self):
        return []


def call(**fields):
    response = asyncio.run(auth_mod.garmin_auth(shared.GarminAuthRequest(**fields)))
    return response.status_code, json.loads(response.body)


def password_step(email):
    status, body = call(email=email, password="not-a-real-password")
    assert status == 409 and body["mfa_required"]
    return body["mfa_token"]


def main():
    auth_mod.Garmin = FakeGarmin
    shared._local_sessions.clear()
    auth_mod._MFA_PENDING.clear()
    shared._save_persistent_race_goal(VICTIM, {"race_name": "Victim Marathon", "target_time": "3:30:00"})
    assert shared._get_persistent_race_goal(VICTIM)

    # A victim's email sent with the code must not change who the session is.
    status, body = call(mfa_token=password_step(ATTACKER), mfa_code="123456", email=VICTIM)
    assert status == 200
    assert shared._get_session(body["session_token"])["email"] == ATTACKER
    assert body["race_goal"] is None and not body["has_race_goal"]
    assert "Victim Marathon" not in json.dumps(body)

    # An ordinary two-factor login, with the email repeated or left out.
    for extra in ({"email": VICTIM}, {}):
        token = password_step(VICTIM)
        status, body = call(mfa_token=token, mfa_code="123456", **extra)
        assert status == 200
        assert shared._get_session(body["session_token"])["email"] == VICTIM
        assert body["race_goal"]["race_name"] == "Victim Marathon"

        # The token is spent once the login has succeeded.
        status, body = call(mfa_token=token, mfa_code="123456", **extra)
        assert status == 409 and body["mfa_expired"]

    # Without two-factor, one call still signs in.
    FakeGarmin.needs_mfa = False
    status, body = call(email=VICTIM, password="not-a-real-password")
    assert status == 200
    assert shared._get_session(body["session_token"])["email"] == VICTIM

    print("Two-factor session identity, single-use token and one-step login passed.")


if __name__ == "__main__":
    main()
