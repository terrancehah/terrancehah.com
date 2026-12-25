#!/usr/bin/env python3
"""Generate the Simplified Chinese pages under zh/ from the English pages.

The English HTML is the only source for layout, scripts and images. The words
live in i18n/zh/<page>.json, one entry per piece of text, English -> Chinese.
Strings used on many pages sit in i18n/zh/_shared.json. Never edit zh/ by hand.

  --extract   add an empty entry for every piece of English text that has no
              entry yet, and drop entries whose English is gone
  --write     build zh/ (stops if anything is untranslated)
  --check     change nothing; fail on missing or unused entries, broken
              placeholders, leftover English, or zh/ being out of date

Entry values: "" is untranslated, "=" means deliberately kept as the English.
Inline tags that carry attributes appear as <a1>...</a1>, <span2>...</span2>:
keep each one, in whatever order Chinese needs. Plain tags such as <strong>
may be moved or dropped. Text only a script holds goes under a "script:" key.
"""

import argparse
import html
import json
import re
import sys
from pathlib import Path
from urllib.parse import urljoin

ROOT = Path(__file__).resolve().parents[1]
CATALOG = ROOT / "i18n" / "zh"
SITE = "https://terrancehah.com"

PAGES = sorted(
    ["index.html", "articles.html", "projects.html", "playground.html",
     "pacey/index.html", "projects/biwa-ride/privacy.html", "projects/biwa-ride/terms.html"]
    + [f"articles/{p.name}" for p in (ROOT / "articles").glob("*.html")]
    + [f"projects/{name}/index.html" for name in (
        "career-plan", "foodtracker", "form-a-story", "running-posture-analyser",
        "teaching-syllabus-template")])
SOURCES = PAGES + ["feed.xml"]

# Only Pacey is in Chinese for now. The other pages stay in zh/ and i18n/ as they
# were, unbuilt and unchecked; docs/chinese-style-guide.md says how to turn them on.
PAGES_ON = False
LIVE = SOURCES if PAGES_ON else ["pacey/index.html"]

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source",
        "track", "wbr"}
INLINE = {"a", "abbr", "b", "bdi", "br", "cite", "code", "del", "em", "i", "img", "ins", "kbd", "mark",
          "q", "s", "small", "span", "strong", "sub", "sup", "svg", "time", "u", "wbr"}
OPAQUE = {"script", "style", "svg", "pre"}
TEXT_ATTRS = {"alt", "aria-label", "title", "placeholder", "data-label", "data-caption", "aria-description",
              "aria-roledescription", "aria-valuetext"}
URL_ATTRS = {"href", "src", "poster", "action", "data-full-src", "data-src"}
META_TEXT = {"description", "twitter:title", "twitter:description", "twitter:image:alt", "og:title",
             "og:description", "og:image:alt", "og:site_name", "apple-mobile-web-app-title"}
META_URL = {"og:url", "twitter:url"}
LD_TEXT = {"name", "headline", "description", "text", "alternativeHeadline", "caption", "articleSection",
           "jobTitle", "keywords", "knowsAbout", "abstract", "about", "featureList", "disambiguatingDescription"}

TOKEN = re.compile(
    r"(?P<comment><!--.*?-->)|(?P<decl><[!?][^>]*>)"
    r"|(?P<raw><(?P<rawtag>script|style|svg|pre)\b(?:\"[^\"]*\"|'[^']*'|[^'\">])*>.*?</(?P=rawtag)\s*>)"
    r"|(?P<tag></?[a-zA-Z][^\s/>]*(?:\"[^\"]*\"|'[^']*'|[^'\">])*>)", re.S)
ATTR = re.compile(r"(?P<lead>\s)(?P<name>[^\s=/>\"']+)(?P<eq>\s*=\s*)(?P<q>[\"'])(?P<value>.*?)(?P=q)", re.S)
CJK = re.compile(r"[\u3400-\u9fff]")


class Node:
    def __init__(self, kind, text="", tag=""):
        self.kind, self.text, self.tag = kind, text, tag
        self.children, self.close = [], ""


def parse(source, name):
    void = VOID if name.endswith(".html") else set()
    root = Node("element")
    stack, pos = [root], 0
    for match in TOKEN.finditer(source):
        if match.start() > pos:
            stack[-1].children.append(Node("text", source[pos:match.start()]))
        pos = match.end()
        text = match.group(0)
        if match.group("raw"):
            stack[-1].children.append(Node("raw", text, match.group("rawtag").lower()))
        elif not match.group("tag"):
            stack[-1].children.append(Node("comment", text))
        elif text.startswith("</"):
            tag = re.match(r"</([^\s>]+)", text).group(1).lower()
            if len(stack) == 1 or stack[-1].tag != tag:
                line = source.count("\n", 0, match.start()) + 1
                sys.exit(f"{name}:{line}: </{tag}> closes <{stack[-1].tag}>")
            stack.pop().close = text
        else:
            tag = re.match(r"<([^\s/>]+)", text).group(1).lower()
            node = Node("element", text, tag)
            stack[-1].children.append(node)
            if tag not in void and not text.endswith("/>"):
                stack.append(node)
    stack[-1].children.append(Node("text", source[pos:]))
    if len(stack) > 1:
        sys.exit(f"{name}: <{stack[-1].tag}> is never closed")
    return root


def clean(text):
    return re.sub(r"\s+", " ", text).strip()


def wordy(text):
    """Has something to translate: a letter outside entities and tags."""
    return bool(re.search(r"[A-Za-z\u00c0-\u024f]", re.sub(r"&#?\w+;|</?[a-z]+\d*>", "", text)))


def clean_path(path):
    """/articles.html, /articles/ and /articles are one page."""
    path = re.sub(r"(/index)?\.html$", "", path)
    return re.sub(r"/index$", "", path).rstrip("/") or "/"


PAGE_PATHS = {clean_path("/" + page): page for page in PAGES if page in LIVE}


class Catalog:
    def __init__(self):
        self.files, self.used, self.problems, self.missing = {}, {}, [], {}

    def load(self, name):
        if name not in self.files:
            path = CATALOG / f"{name}.json"
            self.files[name] = json.loads(path.read_text()) if path.exists() else {}
        return self.files[name]

    def get(self, page, key):
        for name in (page, "_shared"):
            if key in self.load(name):
                self.used.setdefault(name, set()).add(key)
                value = self.files[name][key]
                if value == "":
                    break
                return key if value == "=" else value
        self.missing.setdefault(page, {})[key] = ""
        return key


class Page:
    def __init__(self, name, catalog):
        self.name, self.catalog = name, catalog
        self.source = (ROOT / name).read_text()
        self.canonical = SITE + ("" if clean_path("/" + name) == "/" else clean_path("/" + name))

    def tr(self, text):
        return self.catalog.get(self.name, text)

    def build(self):
        out = "".join(self.render(child) for child in parse(self.source, self.name).children)
        for key, value in self.catalog.load(self.name).items():
            if not key.startswith("script:"):
                continue
            self.catalog.used.setdefault(self.name, set()).add(key)
            literal = key[len("script:"):]
            if literal not in out:
                self.catalog.problems.append(f"{self.name}: script text is gone: {literal[:80]}")
            if not value:
                self.catalog.missing.setdefault(self.name, {})[key] = ""
            elif value != "=":
                out = out.replace(literal, value)
        if self.name == "feed.xml":
            out = re.sub(rf"(?<=>){SITE}[^<]*(?=<)", lambda m: self.link(m.group(0), page_link=True), out)
            out = out.replace(f'href="{SITE}/feed.xml"', f'href="{SITE}/zh/feed.xml"')
            out = out.replace("<language>en</language>", "<language>zh-Hans</language>")
        else:
            out = re.sub(r"(<!doctype html>)", r"\1\n<!-- Generated by scripts/build-zh-pages.py. Edit the "
                         r"English page or i18n/zh, not this file. -->", out, count=1, flags=re.I)
            out = out.replace("</head>", self.head_extras("og:locale" in out) + "</head>", 1)
        return out

    @staticmethod
    def head_extras(has_locale):
        return (("" if has_locale else '\t<meta property="og:locale" content="zh_CN" />\n') +
                '\t\t<link href="https://fonts.googleapis.com/css2?family=Long+Cang'
                '&family=Noto+Serif+SC:wght@400;600;700&display=swap" rel="stylesheet" />\n'
                '\t\t<link href="/styles/site-zh.css" rel="stylesheet" />\n\t')

    # ---- text -----------------------------------------------------------

    def render(self, node):
        if node.kind == "comment":
            return node.text
        if node.kind == "text":
            return node.text
        if node.kind == "raw":
            if node.tag == "script" and "application/ld+json" in node.text[:200]:
                return self.linked_data(node.text)
            if node.tag == "script":
                opening = re.match(r"<script\b(?:\"[^\"]*\"|'[^']*'|[^'\">])*>", node.text).group(0)
                return self.attrs(Node("element", opening, "script")) + node.text[len(opening):]
            return node.text
        if "data-site-lang" in node.text:
            return self.attrs(node) + "English" + node.close
        if 'translate="no"' in node.text or node.tag in ("language", "guid", "pubdate", "lastbuilddate") \
                or (node.tag == "link" and self.name == "feed.xml"):
            return self.attrs(node) + "".join(self.verbatim(c) for c in node.children) + node.close
        return self.attrs(node) + self.runs(node.children) + node.close

    def verbatim(self, node):
        if node.kind != "element":
            return node.text
        return self.attrs(node) + "".join(self.verbatim(c) for c in node.children) + node.close

    def inline(self, node):
        if node.kind in ("text", "comment"):
            return True
        return node.tag in INLINE and all(self.inline(c) for c in node.children)

    def runs(self, children):
        """Consecutive inline nodes with text of their own are one piece."""
        out, run = [], []

        def flush():
            if any(c.kind == "text" and wordy(c.text) for c in run):
                out.append(self.piece(run))
            else:
                out.extend(self.render(c) for c in run)
            run.clear()

        for child in children:
            if self.inline(child):
                run.append(child)
            else:
                flush()
                out.append(self.render(child))
        flush()
        return "".join(out)

    def piece(self, nodes):
        originals = {}

        def flatten(node):
            if node.kind == "comment":
                return ""
            if node.kind == "text":
                return node.text
            plain = node.kind == "element" and re.fullmatch(r"<[a-zA-Z]+\s*/?>", node.text)
            label = node.tag if plain else f"{node.tag}{len(originals) + 1}"
            if node.kind == "raw":
                originals[label] = (node.text, "")
                return f"<{label}>"
            if not plain:
                originals[label] = (self.attrs(node), node.close)
            inner = "".join(flatten(c) for c in node.children)
            return f"<{label}>{inner}" + (f"</{label}>" if node.close else "")

        raw = "".join(flatten(n) for n in nodes)
        key = clean(raw)
        value = self.tr(key)
        numbered = lambda text: sorted(re.findall(r"</?[a-z]+\d+>", text))
        if numbered(key) != numbered(value):
            self.catalog.problems.append(f"{self.name}: placeholders differ in: {key[:90]}")
            value = key

        def restore(match):
            closing, label = match.groups()
            return originals[label][1 if closing else 0] if label in originals else match.group(0)

        lead = re.match(r"\s*", raw).group(0)
        tail = re.search(r"\s*$", raw).group(0)
        return lead + re.sub(r"<(/?)([a-z]+\d*)>", restore, value) + tail

    # ---- attributes -----------------------------------------------------

    def attrs(self, node):
        found = {m["name"].lower(): m["value"] for m in ATTR.finditer(node.text)}
        meta = found.get("name") or found.get("property") or ""

        def swap(match):
            name, value = match["name"].lower(), match["value"]
            new = value
            if node.tag == "html" and name == "lang":
                new = "zh-Hans"
            elif name in TEXT_ATTRS or (node.tag == "meta" and name == "content" and meta in META_TEXT) \
                    or (node.tag == "input" and name == "value" and found.get("type") in ("submit", "button")):
                if wordy(value):
                    new = self.tr(clean(value))
                    if match["q"] == '"' and new != clean(value):
                        new = new.replace('"', "&quot;")
            elif node.tag == "meta" and name == "content" and meta == "og:locale":
                new = "zh_CN"
            elif node.tag == "meta" and name == "content" and meta in META_URL:
                new = self.link(value, page_link=True)
            elif node.tag == "link" and found.get("hreflang"):
                pass
            elif name in URL_ATTRS:
                rel = found.get("rel", "")
                new = self.link(value, page_link=node.tag == "a" or rel == "canonical")
                if rel == "alternate" and value.endswith("/feed.xml") and "feed.xml" in LIVE:
                    new = SITE + "/zh/feed.xml"
            elif name == "srcset":
                new = ", ".join(" ".join([self.link(part.split()[0]), *part.split()[1:]])
                                for part in value.split(",") if part.strip())
            return f"{match['lead']}{match['name']}{match['eq']}{match['q']}{new}{match['q']}"

        text = ATTR.sub(swap, node.text)
        # The switch on a Chinese page leads back to the English one.
        if "data-site-lang" in found:
            text = re.sub(r'href="[^"]*"', f'href="{clean_path("/" + self.name)}"', text)
            text = text.replace('hreflang="zh-Hans"', 'hreflang="en"').replace('lang="zh-Hans"', 'lang="en"')
            text = text.replace('data-site-lang="zh"', 'data-site-lang="en"')
        return text

    def link(self, value, page_link=False):
        if not value or re.match(r"(#|data:|mailto:|tel:|javascript:|//)", value):
            return value
        absolute = value.startswith(SITE)
        if re.match(r"[a-z]+:", value) and not absolute:
            return value
        rest = value[len(SITE):] if absolute else value
        path, tail = re.match(r"([^?#]*)(.*)", rest, re.S).groups()
        if not absolute and not path.startswith("/"):
            if not path:
                return value
            candidates = [urljoin("/" + self.name, path), urljoin(clean_path("/" + self.name), path)]
            path = next((c for c in candidates if (ROOT / c.lstrip("/")).exists()), candidates[0])
        if page_link and clean_path(path or "/") in PAGE_PATHS:
            path = "/zh" + ("" if (path or "/") == "/" else path)
        return (SITE if absolute else "") + path + tail

    # ---- JSON-LD --------------------------------------------------------

    def linked_data(self, text):
        start, body, end = re.match(r"(<script[^>]*>)(.*)(</script\s*>)$", text, re.S).groups()

        def walk(value, key="", kind=""):
            if isinstance(value, dict):
                kind = value.get("@type", "")
                return {k: walk(v, k, kind) for k, v in value.items()}
            if isinstance(value, list):
                return [walk(v, key, kind) for v in value]
            if not isinstance(value, str):
                return value
            if key == "inLanguage" and kind != "WebSite":
                return "zh-Hans"
            if key in LD_TEXT and wordy(value) and not value.startswith("http"):
                return html.unescape(self.tr(clean(value)))
            if key in ("@id", "url", "item", "mainEntityOfPage") and kind not in ("Person", "WebSite") \
                    and "#person" not in value and "#website" not in value:
                return self.link(value, page_link=True) if value.startswith(SITE) else value
            return value

        data = json.dumps(walk(json.loads(body)), ensure_ascii=False, indent="\t")
        return start + "\n" + data.replace("</", "<\\/") + "\n" + end


def build_all(catalog):
    return {f"zh/{name}": Page(name, catalog).build() for name in LIVE}


def extract(catalog):
    build_all(catalog)
    pages_with = {}
    for page, keys in catalog.missing.items():
        for key in keys:
            pages_with.setdefault(key, []).append(page)
    for key, pages in pages_with.items():
        target = "_shared" if len(pages) >= 3 else None
        for page in [target] if target else pages:
            catalog.load(page).setdefault(key, "")
    for name in ["_shared", *LIVE]:
        used = catalog.used.get(name, set())
        keep = name == "_shared" and not PAGES_ON  # the pages that are off use them
        entries = {k: v for k, v in catalog.load(name).items() if v == "" or k in used or keep}
        path = CATALOG / f"{name}.json"
        if not entries and not path.exists():
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(entries, ensure_ascii=False, indent=2) + "\n")
    print(f"{len(pages_with)} pieces waiting for a translation")


def verify(catalog, built, compare):
    problems = list(catalog.problems)
    for page, keys in catalog.missing.items():
        problems += [f"{page}: not translated: {key[:100]}" for key in keys]
    known = {f"{name}.json" for name in ["_shared", *SOURCES]}
    for path in sorted(CATALOG.rglob("*.json")):
        name = path.relative_to(CATALOG).as_posix()
        if name not in known:
            problems.append(f"i18n/zh/{name}: no such page")
    for name in ["_shared", *LIVE]:
        for key, value in catalog.load(name).items():
            if key not in catalog.used.get(name, set()) and (PAGES_ON or name != "_shared"):
                problems.append(f"{name}: unused entry: {key[:100]}")
            if value not in ("", "=") and not CJK.search(value):
                problems.append(f"{name}: no Chinese in: {value[:100]} (use \"=\" to keep the English)")
    if compare:
        for name, text in built.items():
            path = ROOT / name
            if not path.exists() or path.read_text() != text:
                problems.append(f"{name}: out of date, run scripts/build-zh-pages.py --write")
        for path in sorted((ROOT / "zh").rglob("*")):
            if path.is_file() and path.name != ".DS_Store" and path.relative_to(ROOT / "zh").as_posix() not in SOURCES:
                problems.append(f"{path.relative_to(ROOT)}: no English page behind it")
    return problems


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group(required=True)
    for flag in ("extract", "write", "check"):
        mode.add_argument(f"--{flag}", action="store_true")
    parser.add_argument("--draft", action="store_true", help="with --write: build even if text is missing")
    args = parser.parse_args()
    catalog = Catalog()
    if args.extract:
        return extract(catalog)
    built = build_all(catalog)
    problems = verify(catalog, built, compare=args.check)
    if problems and not args.draft:
        print("\n".join(problems[:60]))
        sys.exit(f"{len(problems)} problems")
    if args.write:
        for name, text in built.items():
            (ROOT / name).parent.mkdir(parents=True, exist_ok=True)
            (ROOT / name).write_text(text)
    print(f"{len(built)} Chinese files {'written' if args.write else 'up to date'}")


if __name__ == "__main__":
    main()
