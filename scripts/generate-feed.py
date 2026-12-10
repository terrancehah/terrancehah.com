#!/usr/bin/env python3
"""Build feed.xml (RSS 2.0) from the BlogPosting JSON-LD in articles/*.html.

Run after publishing or editing an article:  python3 scripts/generate-feed.py
Each article's headline, description, url and datePublished come from its own
structured data, so the feed never drifts from what the page declares.
"""
import glob
import json
import os
import re
from datetime import datetime, timezone
from email.utils import format_datetime
from xml.sax.saxutils import escape

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = "https://terrancehah.com"


def blog_posting(path):
    with open(path, encoding="utf-8") as f:
        html = f.read()
    for block in re.findall(r'<script type="application/ld\+json">(.*?)</script>', html, re.S):
        data = json.loads(block)
        nodes = data.get("@graph", [data])
        for node in nodes:
            if node.get("@type") == "BlogPosting" and node.get("datePublished"):
                return node
    return None


def main():
    items = []
    for path in glob.glob(os.path.join(ROOT, "articles", "*.html")):
        post = blog_posting(path)
        if post:
            items.append(post)
    items.sort(key=lambda p: p["datePublished"], reverse=True)

    def rfc822(day):
        return format_datetime(datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=timezone.utc))

    out = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
        "  <channel>",
        "    <title>Terrance Hah: Articles</title>",
        f"    <link>{SITE}/articles</link>",
        "    <description>Personal writing by Terrance Hah on running, hiking, learning, writing and technology.</description>",
        "    <language>en</language>",
        f'    <atom:link href="{SITE}/feed.xml" rel="self" type="application/rss+xml" />',
        f"    <lastBuildDate>{rfc822(items[0]['datePublished'])}</lastBuildDate>",
    ]
    for post in items:
        out += [
            "    <item>",
            f"      <title>{escape(post['headline'])}</title>",
            f"      <link>{escape(post['url'])}</link>",
            f"      <guid isPermaLink=\"true\">{escape(post['url'])}</guid>",
            f"      <description>{escape(post.get('description', ''))}</description>",
            f"      <pubDate>{rfc822(post['datePublished'])}</pubDate>",
            "    </item>",
        ]
    out += ["  </channel>", "</rss>", ""]
    with open(os.path.join(ROOT, "feed.xml"), "w", encoding="utf-8") as f:
        f.write("\n".join(out))
    print(f"feed.xml: {len(items)} articles")


if __name__ == "__main__":
    main()
