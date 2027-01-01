#!/usr/bin/env python3
"""Offline checks for the Simplified Chinese site.

Every page that is on in Chinese (LIVE in scripts/build-zh-pages.py) has a twin
that is complete and up to date, the two point at each other, the switch is in
the header, and the sitemap lists both. A page that is off offers no way into
Chinese, and its /zh/ address leads to the English one.

    python3 tests/check-zh-pages.py
"""

import importlib.util
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SITE = "https://terrancehah.com"
APP_PAGES = {"playground/edtech-knowledge-canvas.html", "playground/philosophy-sphere.html"}
FAILS = []


def check(ok, message):
    if not ok:
        FAILS.append(message)


spec = importlib.util.spec_from_file_location("build_zh", ROOT / "scripts/build-zh-pages.py")
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)

# Nothing untranslated, unused, broken or out of date.
result = subprocess.run([sys.executable, "scripts/build-zh-pages.py", "--check"], cwd=ROOT,
                        capture_output=True, text=True)
check(result.returncode == 0, (result.stdout + result.stderr).strip())

# No written page was forgotten.
tracked = subprocess.check_output(["git", "ls-files", "-co", "--exclude-standard", "*.html"], cwd=ROOT,
                                  text=True).split()
for name in tracked:
    if not name.startswith(("zh/", "legacy/")) and "footer.js" in (ROOT / name).read_text():
        check(name in build.PAGES or name in APP_PAGES, f"{name}: has no Chinese version")

sitemap = (ROOT / "sitemap.xml").read_text()
listed = set(re.findall(r"<loc>([^<]+)</loc>", sitemap))
listed = set(re.findall(r"<loc>([^<]+)</loc>", re.sub(r"<!--.*?-->", "", sitemap, flags=re.S)))
live = [name for name in build.PAGES if name in build.LIVE]
for name in build.PAGES:
    path = build.clean_path("/" + name)
    url = SITE + "/zh" + ("" if path == "/" else path)
    if name in live:
        check(url in listed or "biwa-ride" in name, f"sitemap: no {url}")
        continue
    check(url not in listed, f"sitemap: {url} is off")
    text = re.sub(r"<!--.*?-->", "", (ROOT / name).read_text(), flags=re.S)
    check("data-site-lang" not in text and "hreflang" not in text and "/zh" not in text,
          f"{name}: still offers Chinese")
flag = "true" if build.PAGES_ON else "false"
check(f"PAGES_ON = {flag};" in (ROOT / "js/site-lang.js").read_text(), "js/site-lang.js: PAGES_ON differs")
check(f"TWINS_ON = {flag};" in (ROOT / "projects/biwa-ride/biwa-i18n.js").read_text(), "biwa-i18n.js: TWINS_ON differs")
redirects = {r["source"]: r for r in json.loads((ROOT / "vercel.json").read_text())["redirects"]}
for source in ("/zh", "/zh/", "/zh/:path((?!pacey(?:/|$)).+)"):
    check((source in redirects) != build.PAGES_ON, f"vercel.json: redirect from {source}")
    check(not redirects.get(source, {}).get("permanent"), f"vercel.json: {source} must stay temporary")

for name in live:
    path = build.clean_path("/" + name)
    english, chinese = SITE + path, SITE + "/zh" + ("" if path == "/" else path)
    for file, lang in ((name, "en"), (f"zh/{name}", "zh-Hans")):
        if not (ROOT / file).exists():
            check(False, f"{file}: missing")
            continue
        text = (ROOT / file).read_text()
        head = text[:text.index("</head>")]
        check(re.search(rf'<html\b[^>]*\blang="{lang}"', text), f"{file}: <html lang> should be {lang}")
        for code, href in (("en", english), ("zh-Hans", chinese), ("x-default", english)):
            check(f'hreflang="{code}" href="{href}"' in head, f"{file}: hreflang {code}")
        check("/js/site-lang.js" in head and "defer" not in re.search(r"<script[^>]*site-lang\.js[^>]*>", head).group(0),
              f"{file}: site-lang.js must load in the head, not deferred")
        own = chinese if lang == "zh-Hans" else english
        canonical = re.search(r'rel="canonical"\s+href="([^"]+)"', head)
        if canonical:
            check(canonical.group(1) == own, f"{file}: canonical is {canonical.group(1)}")
        if "biwa-ride" not in name:
            switch = re.search(r"<a\b[^>]*data-site-lang=\"(\w+)\"[^>]*>", text)
            check(switch and switch.group(1) == ("en" if lang == "zh-Hans" else "zh"), f"{file}: language switch")

    if not (ROOT / f"zh/{name}").exists():
        continue
    text = re.sub(r"<!--.*?-->", "", (ROOT / f"zh/{name}").read_text(), flags=re.S)
    # A Chinese page keeps its reader in Chinese.
    for tag in re.findall(r"<a\b[^>]*>", text):
        href = re.search(r'\bhref="(/[^"#?]*)', tag)
        if href and "data-site-lang" not in tag:
            check(build.clean_path(href.group(1)) not in build.PAGE_PATHS, f"zh/{name}: links to English {href.group(1)}")
    # Every local file it names exists.
    for ref in re.findall(r'\b(?:src|data-full-src)="(/[^"?#]+)', text):
        check(ref.startswith("/_vercel/") or (ROOT / ref.lstrip("/")).exists(), f"zh/{name}: no file {ref}")
    for ref in re.findall(r'\b(?:src|href|data-full-src)="(\.[^"]*)"', text):
        check(False, f"zh/{name}: relative address {ref}")

if FAILS:
    print("\n".join(FAILS[:60]))
    sys.exit(f"{len(FAILS)} FAILURES")
print(f"{len(live)} of {len(build.PAGES)} pages on in Chinese\nALL PASS")
