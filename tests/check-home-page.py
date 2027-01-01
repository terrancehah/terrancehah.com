"""Offline checks for the home page (index.html, styles/home, js/home, resources/home)."""
import json
import os
import re
import sys
from html.parser import HTMLParser

os.chdir(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FAILS = []
page = open("index.html").read()


def check(ok, message):
    if not ok:
        FAILS.append(message)


class Scan(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, dict(attrs)))

    handle_startendtag = handle_starttag


scan = Scan()
scan.feed(page)

# every file the page names is there, by its root address
paths = set()
for tag, a in scan.tags:
    if tag in ("script", "img") and a.get("src"):
        paths.add(a["src"])
    if tag == "link" and a.get("rel") in ("stylesheet", "icon", "apple-touch-icon"):
        paths.add(a["href"])
    for part in (a.get("srcset") or "").split(","):
        if part.strip():
            paths.add(part.split()[0])
code = {f: open(f"js/home/{f}").read() for f in sorted(os.listdir("js/home"))}
for text in code.values():
    paths.update(re.findall(r"'(/resources/[^']+)'", text))
for path in sorted(paths):
    if "://" not in path:
        check(path.startswith("/") and os.path.isfile(path[1:]), f"missing or not from the root: {path}")
for f in os.listdir("resources/home"):
    if f.endswith(".json"):
        json.load(open(f"resources/home/{f}"))

# links to the site's own pages lead somewhere
for tag, a in scan.tags:
    href = a.get("href") or ""
    if tag == "a" and href.startswith("/") and href != "/":
        name = href.strip("/")
        check(any(os.path.isfile(n) for n in (name + ".html", name + "/index.html")), f"dead link: {href}")

# photos keep their place while they load, and say what they show
for tag, a in scan.tags:
    if tag == "img":
        check(a.get("width") and a.get("height"), f"no size: {a.get('src')}")
        check(a.get("alt"), f"no alt text: {a.get('src')}")

check("noindex" not in page, "the home page asks not to be indexed")
check('<link rel="canonical" href="https://terrancehah.com/" />' in page, "canonical address")
check(page.count("<h1") == 1, "one h1")
for block in re.findall(r'<script type="application/ld\+json">(.*?)</script>', page, re.S):
    json.loads(block)
for f in os.listdir("styles/home"):
    css = open(f"styles/home/{f}").read()
    check(css.count("{") == css.count("}"), f"{f}: unbalanced braces")

# the page must never scroll by itself: only home-scroll.js may move it, and the browser may not
# (tests/home-scroll-browser.mjs tries it for real)
for f, text in code.items():
    if f != "home-scroll.js":
        check(not re.search(r"\bscroll(To|By|IntoView)?\(|\.scrollTop\s*=(?!\s*0)|scrollingElement|new Lenis|\.focus\((?!\{ preventScroll)", text), f"{f} scrolls the page: use homeScroll.to")
check("history.scrollRestoration = 'manual'" in page, "a refresh must start from the top")
check("naiveDimensions: true" in code["home-scroll.js"], "the smooth wheel must read the page's real height")
check("html, body { overflow-anchor: none; }" in open("styles/home/home.css").read(), "home.css: overflow-anchor")

# the old home page is kept, and not published
check(os.path.isfile("legacy/home/index.html"), "legacy/home/index.html is gone")
check("/legacy/" in open(".vercelignore").read().split(), ".vercelignore: legacy")

print(f"checked {len(paths)} files, {len(code)} scripts")
print("\n".join(["FAIL " + f for f in FAILS]) or "ALL PASS")
sys.exit(bool(FAILS))
