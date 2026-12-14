"""POST /api/onecraft-classify — name the weapon in a OneCraft drawing.

One job only: the game sends the player's drawing as a small PNG data URL,
and this asks an OpenAI vision model which of OneCraft's weapon types it
is. The answer is one word. The key stays here on the server, read from the
ONECRAFT_OPENAI_KEY environment variable. Model: gpt-6-luna. Standard
library only.

Request:  {"image": "data:image/png;base64,..."}
Response: {"type": "sword"}  or  {"type": null, "error": "..."}
"""

import json
import os
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler

# Guns are kept out of the game for now: a firearm drawing is an oddity.
TYPES = ["sword", "axe", "mace", "spear", "wand", "scythe", "bow", "oddity"]
# Words the model may use for one of the types, and the game's own names
# (a mace is "blunt", a magic wand is "staff").
SYNONYMS = {
    "staff": "wand", "rod": "wand", "crook": "wand", "sceptre": "wand", "scepter": "wand", "stick": "wand",
    "hammer": "mace", "club": "mace", "maul": "mace", "flail": "mace",
    "crossbow": "bow", "longbow": "bow",
    "gun": "oddity", "pistol": "oddity", "rifle": "oddity", "musket": "oddity", "firearm": "oddity", "blaster": "oddity",
    "lance": "spear", "trident": "spear", "halberd": "spear", "pike": "spear", "javelin": "spear",
    "sickle": "scythe", "blade": "sword", "dagger": "sword", "knife": "sword", "katana": "sword",
    "hatchet": "axe", "glaive": "axe",
}
GAME_TYPE = {"mace": "blunt", "wand": "staff"}
MAX_BODY = 300_000  # a small drawing is a few tens of KB

PROMPT = (
    "This is a one-stroke hand drawing of a weapon, with its handle at the bottom. "
    "Reply with exactly one lowercase word from this list and nothing else: "
    "sword, axe, mace, spear, wand, scythe, bow, oddity.\n"
    "- sword: a long straight or curved blade, often with a crossguard.\n"
    "- axe: a handle with a broad blade on one side near the top.\n"
    "- mace: a handle with a big, heavy head: a ball, block, or spiked lump at least three times "
    "as wide as the handle (hammers and clubs too). A big round ball on a stick is a mace.\n"
    "- spear: a long shaft ending in a small pointed blade.\n"
    "- wand: a thin rod, staff or long pole with no blade. Its top is small, no more than about "
    "twice as wide as the rod (a little knob, gem or star), or a curl or hook like a shepherd's crook.\n"
    "- scythe: a long handle with a long curved blade hanging off to one side.\n"
    "- bow: a curved bow, with or without its string or an arrow.\n"
    "- oddity: only if it is clearly none of these (firearms count as oddity).\n"
    "If unsure, choose the closest type from the list rather than oddity or any other word."
)


def to_type(text):
    """The game's type for the model's reply, or None."""
    words = [w.strip(".,!?:;\"'()[]*") for w in text.lower().split()]
    for w in words:
        w = SYNONYMS.get(w, w)
        if w in TYPES:
            return GAME_TYPE.get(w, w)
    return None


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
                {"type": "image_url", "image_url": {"url": image, "detail": "low"}},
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


class handler(BaseHTTPRequestHandler):
    def reply(self, status, data):
        out = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def do_POST(self):
        try:
            size = int(self.headers.get("Content-Length") or 0)
            if size <= 0 or size > MAX_BODY:
                return self.reply(413, {"type": None, "error": "drawing too large"})
            image = json.loads(self.rfile.read(size)).get("image", "")
            if not isinstance(image, str) or not image.startswith("data:image/png;base64,"):
                return self.reply(400, {"type": None, "error": "expected a PNG data URL"})
            if not os.getenv("ONECRAFT_OPENAI_KEY"):
                return self.reply(503, {"type": None, "error": "not configured"})
            return self.reply(200, {"type": classify(image)})
        except urllib.error.HTTPError as err:
            print(json.dumps({"onecraft_classify": {"error": err.code, "detail": err.read()[:300].decode("utf-8", "replace")}}), flush=True)
            return self.reply(502, {"type": None, "error": f"model error {err.code}"})
        except Exception:  # noqa: BLE001 — the game falls back to its own reading
            return self.reply(502, {"type": None, "error": "could not classify"})
