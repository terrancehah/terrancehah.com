"""POST /api/analyse — Running posture analysis via GPT-4o Vision."""

from fastapi import Request
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException
from PIL import Image
from datetime import datetime, timezone
from fastapi.responses import JSONResponse

import os
import base64
import json
from openai import AsyncOpenAI
# Add the api/ directory to Python's search path so lib._shared can be found
# when running as a Vercel serverless function (cwd is project root, not api/)
import sys, os
sys.path.append(os.path.dirname(os.path.abspath(__file__)))

from lib._shared import create_app, _redis, _over_limit, _client_ip, _hashed

# create_app() wraps the app with prefix-stripping + CORS middleware for
# Vercel file-based mode (strips /api/analyse so routes at "/" match)
app = create_app("analyse")

POSTURE_SYSTEM_INSTRUCTION = """You are an expert running coach and sports biomechanics analyst.
You analyse side-view running photographs to provide qualitative, actionable feedback on running form.
You base all observations strictly on what is visually evident in the provided images.
You never invent data and never output precise degree measurements.
You always return valid JSON exactly as instructed."""


def build_profile_text(profile: dict) -> str:
    """Convert the runner profile dict into a human-readable text block for the prompt."""
    lines = []
    h = profile.get('height', {})
    if h.get('cm'):
        lines.append(f"Height: {h['cm']} cm")
    w = profile.get('weight', {})
    if w.get('value'):
        lines.append(f"Weight: {w['value']} kg")
    if profile.get('age'):
        lines.append(f"Age: {profile['age']}")
    if profile.get('gender'):
        lines.append(f"Gender: {profile['gender']}")
    vol = profile.get('monthlyVolume', {})
    if vol.get('value'):
        lines.append(f"Monthly running volume: {vol['value']} {vol.get('unit', '')}")
    pace = profile.get('pace', {})
    if pace.get('value'):
        lines.append(f"Training pace: {pace['value']} per {pace.get('unit', '')}")
    if profile.get('experience'):
        lines.append(f"Running experience: {profile['experience']}")
    if profile.get('goal'):
        goal = profile['goal']
        if profile.get('raceDistance'):
            goal += f" ({profile['raceDistance'].upper()}"
            if profile.get('raceDate'):
                goal += f", {profile['raceDate']}"
            goal += ")"
        lines.append(f"Goal: {goal}")
    return "\n".join(lines) if lines else "No profile provided."


def build_posture_prompt(profile_text: str, n_images: int) -> str:
    """Build the structured analysis prompt sent to GPT-4o."""
    return f"""I am providing you with {n_images} side-view running photo(s).

RUNNER PROFILE:
{profile_text}

TASK:

Step 1 — Phase identification: Examine each photo and determine which phase of the running gait cycle it most closely represents:
  • Initial Ground Contact — lead foot first touches the ground
  • Full Stance — body weight directly over the planted foot
  • Toe-Off — trailing foot at maximum extension behind the body
  • Swing Phase — trailing leg swinging forward with the knee raised

Step 2 — Analysis: For each of the 6 elements below, write a qualitative observation based on the most relevant photo(s). Use plain English — no degree angle numbers.
  1. Head & Neck Alignment
  2. Overall Posture & Torso Lean
  3. Arm Swing Mechanics — check elbow angle, whether arms are compact and driving backwards, and specifically whether the hands are carried too high (toward the chest or chin) or crossing the body centreline, as these cause unnecessary shoulder tension.
  4. Hip Extension at Toe-Off
  5. Knee Drive in Swing Phase
  6. Foot Strike Pattern — foot strike type (forefoot / midfoot / heel) and overstriding are TWO SEPARATE findings. First identify the strike type from the ground-contact photo. Then separately assess whether the foot contacts ahead of the centre of mass. Do not automatically assign a worse status just because overstriding is present — a midfoot strike with minor overstriding is "fair", not "attention".

Step 3 — Status per element:
  "good" — efficient technique, no immediate action needed
  "fair" — minor issue worth noting, can be improved gradually
  "attention" — clear issue affecting performance or injury risk

Step 4 — Overall summary: 2–3 sentences covering the runner's main strength and primary area to improve.

Return ONLY valid JSON in exactly this structure. No markdown, no extra text:
{{
  "overall": "string",
  "elements": [
    {{
      "name": "Head & Neck Alignment",
      "status": "good|fair|attention",
      "observation": "2-4 sentences describing what you observe with specific detail",
      "insights": [
        {{ "title": "short label", "chip": "brief descriptor", "text": "1-2 sentences with specific detail" }},
        {{ "title": "short label", "chip": "brief descriptor", "text": "1-2 sentences with specific detail" }}
      ]
    }},
    {{ "name": "Overall Posture & Torso Lean", "status": "...", "observation": "...", "insights": [...] }},
    {{ "name": "Arm Swing Mechanics", "status": "...", "observation": "...", "insights": [...] }},
    {{ "name": "Hip Extension at Toe-Off", "status": "...", "observation": "...", "insights": [...] }},
    {{ "name": "Knee Drive in Swing Phase", "status": "...", "observation": "...", "insights": [...] }},
    {{ "name": "Foot Strike Pattern", "status": "...", "observation": "Must explicitly state forefoot / midfoot / heel strike. Note overstriding if present.", "insights": [...] }}
  ]
}}

If an element cannot be assessed from the available images, note this briefly in the observation field."""


# Added to the prompt when the page is Chinese. Names and statuses stay English:
# running-posture-analyser.js matches on them and shows them in Chinese itself.
CHINESE_OUTPUT = """

LANGUAGE:
Write "overall" and every "observation", "title", "chip" and "text" value in natural Simplified Chinese, not English. Write the way an experienced running coach in mainland China talks to a runner: short sentences, everyday running words (着地, 蹬地, 摆臂, 伸髋, 提膝, 步幅), addressing the runner as 你. Call forefoot / midfoot / heel strike 前脚掌着地 / 中足着地 / 脚跟着地, and overstriding 步幅过大. It must not read like a translation.
Keep all JSON keys, every "name" value and every "status" value in English, exactly as given above."""


MAX_BODY = 4 * 1024 * 1024
MAX_FILE = 3 * 1024 * 1024
MAX_PIXELS = 16_000_000
# So one visitor cannot use up the day everybody shares.
VISITOR_DAILY_LIMIT = 5


def error(status, message):
    return JSONResponse(status_code=status, content={"error": message})


def validated_image(upload):
    # Detect the format from the bytes and fully decode before forwarding.
    with Image.open(upload.file, formats=("JPEG", "PNG", "WEBP")) as image:
        if image.width * image.height > MAX_PIXELS or getattr(image, "is_animated", False):
            raise ValueError("Unsupported image dimensions or animation")
        image.load()
        mime = Image.MIME[image.format]
    upload.file.seek(0)
    encoded = base64.b64encode(upload.file.read()).decode("ascii")
    return {"type": "image_url", "image_url": {
        "url": f"data:{mime};base64,{encoded}", "detail": "high"
    }}


def reserve_analysis():
    limit = int(os.getenv("POSTURE_DAILY_LIMIT", "20"))
    if limit <= 0:
        return False
    day = datetime.now(timezone.utc).date().isoformat()
    key = f"posture:analyses:{day}"
    # INCR is atomic across workers. A failed provider attempt keeps its slot.
    count = _redis.incr(key)
    if count == 1:
        _redis.expire(key, 172800)
    return count <= limit


@app.post("/")
async def analyse_posture(request: Request):
    if request.headers.get("content-type", "").split(";")[0].lower() != "multipart/form-data":
        return error(415, "Send the photos as a multipart upload.")
    too_large = "Photos together must fit in a 4 MiB upload."
    try:
        if int(request.headers.get("content-length", "0")) > MAX_BODY:
            return error(413, too_large)
    except ValueError:
        return error(400, "Invalid upload length.")

    # Count actual bytes before giving the multipart parser any data.
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_BODY:
            return error(413, too_large)
        body.extend(chunk)

    async def receive():
        return {"type": "http.request", "body": bytes(body), "more_body": False}

    bounded = Request(request.scope, receive)
    try:
        async with bounded.form(max_files=4, max_fields=2, max_part_size=8192) as form:
            images = form.getlist("images")
            if not images or any(k not in ("images", "profile", "lang") for k in form):
                return error(400, "Upload one to four photos.")
            profile = json.loads(form.get("profile", "{}"))
            if not isinstance(profile, dict):
                return error(400, "Invalid runner profile.")
            profile_text = build_profile_text(profile)
            lang = form.get("lang")
            if lang not in (None, "zh"):
                return error(400, "Invalid upload or runner profile.")
            image_content = []
            for upload in images:
                if not isinstance(upload, UploadFile):
                    return error(400, "Choose a photo file.")
                if upload.size > MAX_FILE:
                    return error(413, "Each photo must be 3 MiB or smaller.")
                try:
                    image_content.append(validated_image(upload))
                except Exception:
                    return error(400, "Choose a valid, still JPG, PNG or WebP photo of up to 16 megapixels.")
    except (HTTPException, ValueError, TypeError, AttributeError, KeyError):
        return error(400, "Invalid upload or runner profile.")

    api_key = os.getenv("OPENAI_API_KEY")
    try:
        if not api_key or _redis is None:
            return error(503, "Analysis is temporarily unavailable.")
        # Checked first: a refused visitor must not take a shared slot.
        if _over_limit(f"posture:{_hashed(_client_ip(request))}", VISITOR_DAILY_LIMIT, 86400):
            return error(429, "You have reached today's limit of 5 analyses. Try again after midnight UTC.")
        if not reserve_analysis():
            return error(429, "Today's analysis limit has been reached. Try again after midnight UTC.")
    except Exception:
        return error(503, "Analysis is temporarily unavailable.")
    prompt_text = build_posture_prompt(profile_text, len(image_content))
    if lang == "zh":
        prompt_text += CHINESE_OUTPUT
    user_content = [{"type": "text", "text": prompt_text}] + image_content

    try:
        client = AsyncOpenAI(api_key=api_key, max_retries=0)
        response = await client.chat.completions.create(
            model="gpt-4o",
            messages=[
                {"role": "system", "content": POSTURE_SYSTEM_INSTRUCTION},
                {"role": "user", "content": user_content}
            ],
            response_format={"type": "json_object"},
            max_tokens=4096,
            temperature=0.3
        )
        result = json.loads(response.choices[0].message.content)
        return JSONResponse(content=result)
    except Exception:
        return error(502, "The analysis service could not complete this request.")
