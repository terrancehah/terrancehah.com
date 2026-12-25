#!/usr/bin/env python3
"""Offline checks for the security headers in vercel.json.

The Content-Security-Policy on the Pacey pages must allow every external host
those pages load, so this walks their HTML, the local CSS and JS they pull in,
and compares. Run it after adding a script, stylesheet, font or image source.

    python3 tests/check-site-security-headers.py
"""

import json
import re
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
config = json.loads((ROOT / "vercel.json").read_text())
failures = []


def check(ok, message):
    if not ok:
        failures.append(message)


def headers_for(path):
    found = {}
    for rule in config.get("headers", []):
        # The sources used here are plain regular expressions.
        if re.fullmatch(rule["source"], path):
            found.update({h["key"]: h["value"] for h in rule["headers"]})
    return found


# Everything but the headers is as committed.
committed = json.loads(subprocess.check_output(["git", "show", "HEAD:vercel.json"], cwd=ROOT))
for key in set(committed) | set(config):
    if key != "headers":
        check(config.get(key) == committed.get(key), f"vercel.json '{key}' changed")

BASE = {"X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin",
        "X-Frame-Options": "SAMEORIGIN"}
PACEY = ["/pacey", "/pacey/", "/pacey/index.html", "/pacey/app", "/pacey/app/", "/pacey/app.html",
         "/pacey/demo", "/pacey/demo/", "/zh/pacey", "/zh/pacey/", "/zh/pacey/index.html"]
for path in PACEY + ["/", "/articles", "/playground/onecraft", "/api/metrics"]:
    for key, value in BASE.items():
        check(headers_for(path).get(key) == value, f"{path}: {key} should be {value}")
for path in PACEY:
    got = headers_for(path)
    check("Content-Security-Policy" in got, f"{path}: no Content-Security-Policy")
    check(got.get("Permissions-Policy") == "camera=(), microphone=(), geolocation=(), payment=()",
          f"{path}: Permissions-Policy")
for path in ["/", "/articles", "/projects/biwa-ride/", "/playground/onecraft", "/zh/articles"]:
    check("Content-Security-Policy" not in headers_for(path), f"{path}: the Pacey policy leaked here")
for path in ["/api/check-session", "/pacey/api/check-session", "/projects/pacey/api/metrics"]:
    check(headers_for(path).get("Cache-Control") == "no-store", f"{path}: not no-store")
check("Cache-Control" not in headers_for("/pacey/pacey.js"), "static files should keep default caching")

policy = {}
for part in headers_for("/pacey").get("Content-Security-Policy", "").split(";"):
    name, *sources = part.split()
    policy[name] = sources
for name, value in {"object-src": "'none'", "base-uri": "'self'", "form-action": "'self'",
                    "frame-ancestors": "'self'", "default-src": "'self'"}.items():
    check(policy.get(name) == [value], f"CSP {name} should be {value}")
for name in ["script-src", "connect-src", "img-src", "default-src"]:
    for loose in ["*", "https:", "http:"]:
        check(loose not in policy.get(name, []), f"CSP {name} must name its hosts, not {loose}")
check("blob:" in policy.get("worker-src", []), "MapLibre needs worker-src blob:")


def allows(directive, url):
    for source in policy.get(directive, policy.get("default-src", [])):
        if source.startswith("https://"):
            allowed, got = urlsplit(source), urlsplit(url)
            if got.netloc == allowed.netloc and (allowed.path in ("", "/") or got.path.startswith(allowed.path)):
                return True
    return False


seen, hosts = set(), set()


def need(directive, url, where):
    if url.startswith("https://"):
        hosts.add(urlsplit(url).netloc)
        check(allows(directive, url), f"{where}: {directive} does not allow {url[:90]}")


def local(ref, base):
    ref = ref.split("?")[0].split("#")[0]
    if not ref or ref.startswith(("data:", "http:", "https:", "//", "/_vercel/")):
        return None
    path = ROOT / ref.lstrip("/") if ref.startswith("/") else base.parent / ref
    return path if path.is_file() else None


def scan_css(text, path):
    text = re.sub(r"/\*[\s\S]*?\*/", "", text)
    for ref in re.findall(r"""@import\s+(?:url\()?\s*["']([^"']+)["']""", text):
        need("style-src", ref, path.name)
        scan(local(ref, path))
    for ref in re.findall(r"""(?<!@import )url\(\s*["']?(https://[^"')]+)""", text):
        if "fonts.googleapis.com" not in ref:
            need("img-src", ref, path.name)


def scan_js(text, path):
    text = re.sub(r"/\*[\s\S]*?\*/|(?m:^\s*//.*$)", "", text)
    for ref in re.findall(r"""\bimport\s*\(?\s*["']([^"']+)["']""", text):
        need("script-src", ref, path.name)
        scan(local(ref, path))
    # Any other address written as a string is something the script reaches
    # for. Links out of the page are written in markup, not here.
    # A link inside a sentence (href=\"…\" in pacey-zh.js) is followed, not fetched.
    for url in re.findall(r"""(?<!href=\\)["'`](https://[^"'`\s<>]+)""", text):
        if urlsplit(url).netloc not in ("cdn.jsdelivr.net", "terrancehah.com"):
            need("connect-src", url, path.name)


def scan(path):
    if path is None or path in seen:
        return
    seen.add(path)
    text = path.read_text(errors="replace")
    if path.suffix == ".css":
        return scan_css(text, path)
    if path.suffix == ".js":
        return scan_js(text, path)
    if path.suffix != ".html":
        return
    text = re.sub(r"<!--[\s\S]*?-->", "", text)
    for attrs, body in re.findall(r"<script\b([^>]*)>([\s\S]*?)</script>", text):
        src = re.search(r'\bsrc="([^"]+)"', attrs)
        if src:
            need("script-src", src[1], path.name)
            scan(local(src[1], path))
        elif "importmap" in attrs:
            for ref in json.loads(body)["imports"].values():
                need("script-src", ref, path.name)
                scan(local(ref, path))
        elif "ld+json" not in attrs:
            check("'unsafe-inline'" in policy.get("script-src", []), f"{path.name}: inline script is blocked")
            scan_js(body, path)
    for tag in re.findall(r"<link\b[^>]*>", text):
        rel, href = re.search(r'\brel="([^"]+)"', tag), re.search(r'\bhref="([^"]+)"', tag)
        if rel and href and rel[1] == "stylesheet":
            need("style-src", href[1], path.name)
            scan(local(href[1], path))
    for tag, directive in [("img", "img-src"), ("iframe", "frame-src"), ("audio", "media-src"),
                           ("video", "media-src"), ("source", "media-src")]:
        for ref in re.findall(rf'<{tag}\b[^>]*?\bsrc="([^"]+)"', text):
            need(directive, ref, path.name)
    for body in re.findall(r"<style\b[^>]*>([\s\S]*?)</style>", text):
        scan_css(body, path)


for page in ["pacey/app.html", "pacey/index.html", "zh/pacey/index.html"]:
    scan(ROOT / page)
for path in (ROOT / "pacey").rglob("*"):
    if path.suffix in (".js", ".css"):
        scan(path)

check({"cdn.jsdelivr.net", "fonts.googleapis.com", "tiles.openfreemap.org"} <= hosts,
      f"the scan found too little: {sorted(hosts)}")
# Not visible in the files: the font files Google's CSS points to, and the
# runner's Garmin photo, whose address comes from the API.
check(allows("font-src", "https://fonts.gstatic.com/s/a.woff2"), "Google font files blocked")
check(allows("img-src", "https://s3.amazonaws.com/garmin-connect-prod/profile_images/a.png"),
      "Garmin profile photos blocked")

# Internal notes stay off the live site, and Vercel still gets what it builds from.
ignored = (ROOT / ".vercelignore").read_text().splitlines()
for name in ["/AGENTS.md", "/README.md", "/.impeccable.md", "/.claude/", "/docs/", "/pacey/PRODUCT.md",
             "/pacey/.impeccable.md", "/pacey/pacey-writing-style.md"]:
    check(name in ignored, f".vercelignore: missing {name}")
for name in ["requirements.txt", "llms.txt", "robots.txt", "sitemap.xml", "feed.xml", "*.md", "*.txt"]:
    check(name not in ignored and "/" + name not in ignored, f".vercelignore must not list {name}")

if failures:
    print("\n".join(failures))
    raise SystemExit(f"FAILED ({len(failures)})")
print(f"files scanned: {len(seen)}, external hosts: {', '.join(sorted(hosts))}")
print("ALL PASS")
