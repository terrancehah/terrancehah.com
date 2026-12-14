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

TYPES = ["sword", "axe", "mace", "spear", "wand", "scythe", "bow", "gun", "oddity"]
# The game's own names: a mace is "blunt", a magic wand is "staff".
GAME_TYPE = {"mace": "blunt", "wand": "staff"}
MAX_BODY = 300_000  # a small drawing is a few tens of KB

PROMPT = (
    "This is a one-stroke hand drawing of a weapon, tip up. "
    "Answer with exactly one word, the weapon type: "
    "sword, axe, mace (also hammers and clubs), spear (a long shaft with a small pointed head), "
    "wand (a magic wand or staff: a rod or pole with no blade, maybe a knob, orb or star on top), "
    "scythe (a long handle with a curved blade hanging to one side), "
    "bow (a curved bow, with or without its string or an arrow), "
    "gun (a pistol, rifle or any firearm), "
    "or oddity (anything that is none of these)."
)


def classify(image):
    body = json.dumps({
        "model": "gpt-6-luna",
        "max_completion_tokens": 5,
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
        text = json.load(res)["choices"][0]["message"]["content"].strip().lower()
    word = next((t for t in TYPES if t in text), None)
    return GAME_TYPE.get(word, word)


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
            return self.reply(502, {"type": None, "error": f"model error {err.code}"})
        except Exception:  # noqa: BLE001 — the game falls back to its own reading
            return self.reply(502, {"type": None, "error": "could not classify"})
