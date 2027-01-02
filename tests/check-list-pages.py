"""Offline checks for Articles, Projects and Playground (styles/site-lists.css, js/site-lists.js)."""
import json
import os
import re
import sys
from html.parser import HTMLParser

os.chdir(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FAILS = []


class Scan(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, dict(attrs)))

    handle_startendtag = handle_starttag


for name in ("articles", "projects", "playground"):
    def check(ok, message):
        if not ok:
            FAILS.append(f"{name}.html: {message}")

    page = open(f"{name}.html").read()
    scan = Scan()
    scan.feed(page)
    tags = scan.tags

    # every file the page names is there, by its root address
    for tag, a in tags:
        named = [a.get("src")] if tag in ("script", "img") else []
        if tag == "link" and a.get("rel") in ("stylesheet", "icon", "apple-touch-icon"):
            named.append(a["href"])
        named += [part.split()[0] for part in (a.get("srcset") or "").split(",") if part.strip()]
        for path in filter(None, named):
            if "://" not in path:
                check(path.startswith("/") and os.path.isfile(path[1:]), f"missing or not from the root: {path}")
        href = a.get("href") or ""
        if tag == "a" and href.startswith("/") and href != "/":
            p = href.strip("/")
            check(any(os.path.isfile(n) for n in (p, p + ".html", p + "/index.html")), f"dead link: {href}")

    # photos keep their place and say what they show; only the first entry's load at once
    images = [a for tag, a in tags if tag == "img"]
    for i, a in enumerate(images):
        check(a.get("width") and a.get("height") and a.get("alt"), f"no size or alt text: {a.get('src')}")
        lead = i == 0 or a.get("fetchpriority") == "high"
        check(a.get("loading") == ("eager" if lead else "lazy"), f"loading: {a.get('src')}")

    check("noindex" not in page, "asks not to be indexed")
    check(f'<link rel="canonical" href="https://terrancehah.com/{name}" />' in page, "canonical address")
    check(page.count("<h1") == 1, "one h1")
    current = [a["href"] for tag, a in tags if tag == "a" and a.get("aria-current")]
    check(current == [f"/{name}"] * 2, f"current page in both menus: {current}")
    for block in re.findall(r'<script type="application/ld\+json">(.*?)</script>', page, re.S):
        json.loads(block)

    # one trail, a dot and a date for every stop, newest first
    stops = [a for _, a in tags if "stop" in a.get("class", "").split()]
    dots = [a for _, a in tags if a.get("class") == "dot"]
    dates = [a["datetime"] for tag, a in tags if tag == "time"]
    check(len(re.findall(r'<svg class="trail[ "]', page)) == 1, "one trail")
    check(len(stops) == len(dots) == len(dates), f"{len(stops)} stops, {len(dots)} dots, {len(dates)} dates")
    check(dates == sorted(dates, reverse=True), "newest first")

    check(os.path.isfile(f"legacy/{name}.html"), "the old page is gone from legacy/")

css = open("styles/site-lists.css").read()
if css.count("{") != css.count("}"):
    FAILS.append("site-lists.css: unbalanced braces")
if re.search(r"\bscroll(To|By|IntoView)?\(|\.scrollTop\s*=", open("js/site-lists.js").read()):
    FAILS.append("site-lists.js: the page must never scroll by itself")

# every article is listed
listed = open("articles.html").read()
for f in sorted(os.listdir("articles")):
    if f.endswith(".html") and f"/articles/{f[:-5]}\"" not in listed:
        FAILS.append(f"articles.html: {f} is not listed")

if FAILS:
    print("\n".join(FAILS))
    sys.exit(1)
print("checked 3 pages\nALL PASS")
