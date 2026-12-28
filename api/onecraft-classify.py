"""POST /api/onecraft-classify — name the weapon in a OneCraft drawing.

One job only: the game sends the player's drawing as a small PNG data URL,
and this asks an OpenAI vision model which of OneCraft's weapon types it
is. The answer is one word. The key stays here on the server, read from the
ONECRAFT_OPENAI_KEY environment variable. Model: gpt-6-luna. Standard
library only.

Request:  {"image": "data:image/png;base64,..."}
Response: {"type": "sword"}  or  {"type": null, "error": "..."}

There is no sign-in, so calls are capped per IP and per day (counted in
Upstash Redis through its REST API, or in this process when Redis cannot
count). Over a cap the answer is 429 and the game keeps its own shape rules'
reading.
"""

import base64
import hashlib
import hmac
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler

# Guns are kept out of the game for now: a firearm drawing is read as a bow
# (the other ranged weapon). Random scribbles are no longer a type.
TYPES = ["sword", "axe", "mace", "spear", "wand", "scythe", "bow"]
# Words the model may use for one of the types, and the game's own names
# (a mace is "blunt", a magic wand is "staff").
SYNONYMS = {
    "staff": "wand", "rod": "wand", "crook": "wand", "sceptre": "wand", "scepter": "wand", "stick": "wand",
    "hammer": "mace", "club": "mace", "maul": "mace", "flail": "mace",
    "crossbow": "bow", "longbow": "bow",
    "gun": "bow", "pistol": "bow", "rifle": "bow", "musket": "bow", "firearm": "bow", "blaster": "bow",
    "lance": "spear", "trident": "spear", "halberd": "spear", "pike": "spear", "javelin": "spear",
    "sickle": "scythe", "blade": "sword", "dagger": "sword", "knife": "sword", "katana": "sword",
    "hatchet": "axe", "glaive": "axe",
}
GAME_TYPE = {"mace": "blunt", "wand": "staff"}
MAX_BODY = 300_000  # a small drawing is a few tens of KB
PNG_PREFIX = "data:image/png;base64,"

# A player makes one call per drawing read, and the smith's scene alone takes
# several seconds, so nobody playing reaches these.
IP_LIMIT = 60  # per IP address ...
IP_WINDOW = 600  # ... in each 10 minutes
DAILY_LIMIT = 3000  # everyone together, per UTC day (env: ONECRAFT_DAILY_LIMIT)
REDIS_TIMEOUT = 2

PROMPT = (
    "This is a one-stroke hand drawing of a weapon's outline, with the hand near the bottom. "
    "Because it is one stroke, thin parts are drawn as a narrow outlined strip.\n"
    "Check for a bow FIRST: look for a bow string, a thin straight line or very narrow strip that "
    "runs from one end of the drawing to the other, beside a separate curved body (the limb) "
    "that bows out away from it, the two meeting or nearly meeting at the ends, with an empty gap "
    "or a narrow sliver between them. The limb may be thick or thin and may have a bump or spur "
    "for the grip. If you see a string plus a curved body like that, it is a bow, even though "
    "the hand is drawn at one end.\n"
    "Reply with exactly one lowercase word from this list and nothing else: "
    "sword, axe, mace, spear, wand, scythe, bow.\n"
    "- sword: a long straight or curved blade, often with a crossguard.\n"
    "- axe: a handle with a broad blade on one side near the top.\n"
    "- mace: a handle with a big, heavy head: a ball, block, or spiked lump at least three times "
    "as wide as the handle (hammers and clubs too). A big round ball on a stick is a mace.\n"
    # "- spear: a long shaft ending in a small pointed blade.\n"
    "- spear: a long shaft ending in a pointed tip or blade, even a barbed, spiky or winged one.\n"
    "Judge the head's MASS against the whole weapon, not just its width: a mace's head is a big, "
    "heavy lump that makes up a large share of the drawing's area, usually on a short handle. "
    "If the shaft is long and thin and the head is a small part of the whole (under about a third "
    "of the length, little area), and it ends in a point, it is a spear, not a mace.\n"
    "- wand: a thin rod, staff or long pole with no blade. Its top is small, no more than about "
    "twice as wide as the rod (a little knob, gem or star), or a curl or hook like a shepherd's crook.\n"
    "- scythe: a long handle with a long curved blade hanging off to one side.\n"
    "- bow: a curved limb with a straight string joining its two ends (a D or half-moon shape, "
    "often hollow between string and limb), with or without an arrow. A sword's blade is one solid "
    "band: it never has a separate thin straight line running alongside a curve.\n"
    "- a firearm counts as bow.\n"
    "If unsure, choose the closest type from the list rather than any other word."
)


def to_type(text):
    """The game's type for the model's reply, or None."""
    words = [w.strip(".,!?:;\"'()[]*") for w in text.lower().split()]
    for w in words:
        w = SYNONYMS.get(w, w)
        if w in TYPES:
            return GAME_TYPE.get(w, w)
    return None


def is_png_data_url(image):
    """True for a base64 data URL that really holds a PNG."""
    if not isinstance(image, str) or not image.startswith(PNG_PREFIX):
        return False
    try:
        raw = base64.b64decode(image[len(PNG_PREFIX):], validate=True)
    except ValueError:
        return False
    return raw[:8] == b"\x89PNG\r\n\x1a\n" and raw[12:16] == b"IHDR"


def redis_config():
    """The Upstash REST address and token, under the names api/lib/_shared.py reads."""
    url = os.getenv("KV_REST_API_URL") or os.getenv("UPSTASH_REDIS_REST_URL") or os.getenv("STORAGE_REDIS_REST_URL")
    token = os.getenv("KV_REST_API_TOKEN") or os.getenv("UPSTASH_REDIS_REST_TOKEN") or os.getenv("STORAGE_REDIS_REST_TOKEN")
    return url, token


def count(url, token, key, ttl):
    """Add one to a counter that expires by itself, and return the new total."""
    req = urllib.request.Request(
        url.rstrip("/") + "/pipeline",
        data=json.dumps([["INCR", key], ["EXPIRE", key, ttl]]).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=REDIS_TIMEOUT) as res:
        return int(json.load(res)[0]["result"])


def daily_limit():
    try:
        return int(os.getenv("ONECRAFT_DAILY_LIMIT") or DAILY_LIMIT)
    except ValueError:
        return DAILY_LIMIT


# key -> (count, expires_at), used when Redis cannot count. The Cloudflare
# server runs requests in threads, hence the lock.
_local_counts = {}
_local_lock = threading.Lock()


def count_locally(key, ttl):
    """count() kept in this process. Expired entries are dropped on the way."""
    now = time.time()
    with _local_lock:
        for stale in [k for k, v in _local_counts.items() if v[1] <= now]:
            del _local_counts[stale]
        total, expires = _local_counts.get(key, (0, now + ttl))
        _local_counts[key] = (total + 1, expires)
    return total + 1


def passed_cap(add, who, now):
    """Count this call with add(key, ttl). A message if a cap is passed."""
    if add(f"onecraft:ip:{who}:{now // IP_WINDOW}", IP_WINDOW) > IP_LIMIT:
        return "too many drawings, try again in a few minutes"
    # Counted only after the IP check, so one blocked address cannot use
    # up everybody's day.
    day = time.strftime("%Y-%m-%d", time.gmtime(now))
    if add(f"onecraft:day:{day}", 2 * 86400) > daily_limit():
        return "daily drawing limit reached"
    return None


def over_limit(ip):
    """Count this call. A message if a cap is passed, else None.

    Without Redis, or if it fails, the same caps are counted in this process
    and it is logged: the game keeps working, and the paid model is never
    left without a limit.
    """
    now = int(time.time())
    url, token = redis_config()
    if url and token:
        try:
            who = hmac.new(token.encode(), ip.encode(), hashlib.sha256).hexdigest()[:24]
            return passed_cap(lambda key, ttl: count(url, token, key, ttl), who, now)
        except Exception as err:  # noqa: BLE001
            # The type only: the message can hold the Redis address.
            print(json.dumps({"onecraft_limit": f"not counted: {type(err).__name__} (limits held in this process)"}), flush=True)
    else:
        print(json.dumps({"onecraft_limit": "not counted: Redis is not configured (limits held in this process)"}), flush=True)
    return passed_cap(count_locally, ip, now)


def classify(image):
    body = json.dumps({
        "model": "gpt-6-luna",
        # Room to answer even if the model thinks first: a tiny cap can leave
        # the reply empty.
        "max_completion_tokens": 400,
        "messages": [{
            "role": "user",
            "content": [
                {"type": "text", "text": PROMPT},
                {"type": "image_url", "image_url": {"url": image, "detail": "high"}},
            ],
        }],
    }).encode()
    req = urllib.request.Request(
        "https://api.openai.com/v1/chat/completions",
        data=body,
        headers={"Authorization": f"Bearer {os.environ['ONECRAFT_OPENAI_KEY']}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=20) as res:
        data = json.load(res)
    choice = data["choices"][0]
    text = (choice["message"].get("content") or "").strip()
    found = to_type(text)
    # One line per call in the Vercel logs: the model's raw reply and what
    # the game was told (never the drawing itself).
    print(json.dumps({"onecraft_classify": {"reply": text[:80], "finish": choice.get("finish_reason"), "type": found, "usage": data.get("usage", {}).get("total_tokens")}}), flush=True)
    return found


# Local development only: a page served from localhost may call the live API.
LOCAL_ORIGIN = re.compile(r"^http://(localhost|127\.0\.0\.1)(:\d+)?$")


class handler(BaseHTTPRequestHandler):
    def cors(self):
        origin = self.headers.get("Origin") or ""
        if LOCAL_ORIGIN.match(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Max-Age", "600")

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def reply(self, status, data):
        out = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(out)))
        self.cors()
        self.end_headers()
        self.wfile.write(out)

    def client_ip(self):
        forwarded = (self.headers.get("x-forwarded-for") or "").split(",")[0]
        return (self.headers.get("x-real-ip") or forwarded).strip() or "unknown"

    def do_POST(self):
        try:
            size = int(self.headers.get("Content-Length") or 0)
            if size <= 0 or size > MAX_BODY:
                return self.reply(413, {"type": None, "error": "drawing too large"})
            image = json.loads(self.rfile.read(size)).get("image", "")
            if not is_png_data_url(image):
                return self.reply(400, {"type": None, "error": "expected a PNG data URL"})
            if not os.getenv("ONECRAFT_OPENAI_KEY"):
                return self.reply(503, {"type": None, "error": "not configured"})
            blocked = over_limit(self.client_ip())
            if blocked:
                return self.reply(429, {"type": None, "error": blocked})
            return self.reply(200, {"type": classify(image)})
        except urllib.error.HTTPError as err:
            print(json.dumps({"onecraft_classify": {"error": err.code, "detail": err.read()[:300].decode("utf-8", "replace")}}), flush=True)
            return self.reply(502, {"type": None, "error": f"model error {err.code}"})
        except Exception:  # noqa: BLE001 — the game falls back to its own reading
            return self.reply(502, {"type": None, "error": "could not classify"})
