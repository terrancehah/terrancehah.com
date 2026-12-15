#!/usr/bin/env python3
"""Rebuild OneCraft's cut-down Chinese fonts from the game's own text.

Run again whenever the Chinese wording changes:

    python3 scripts/onecraft-fonts.py <folder with the two .ttf files>

Needs fonttools and brotli (pip install fonttools brotli). The sources are
ZCOOL KuaiLe (shouts) and Ma Shan Zheng (text), both SIL OFL 1.1, from
github.com/google/fonts. Only the characters the game uses are kept, so
each .woff2 is small; a character missing from them falls back to the
phone's own Chinese font.
"""
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
GAME = ROOT / "playground"
OUT = GAME / "onecraft-fonts"
FONTS = {
    "ZCOOLKuaiLe-Regular.ttf": "onecraft-zh-shout.woff2",
    "MaShanZheng-Regular.ttf": "onecraft-zh-text.woff2",
}


def game_text():
    """Every character in the game's pages and scripts, plus ASCII."""
    chars = {chr(c) for c in range(0x20, 0x7F)}
    for f in list(GAME.glob("onecraft*.js")) + list(GAME.glob("onecraft*.html")):
        chars |= set(f.read_text(encoding="utf-8"))
    # Full-width punctuation the copy uses, in case a line is added later.
    chars |= set("，。！？：；、「」『』（）——…·～《》“”‘’")
    return "".join(sorted(c for c in chars if c >= " "))


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    src = pathlib.Path(sys.argv[1])
    OUT.mkdir(exist_ok=True)
    text = OUT / ".chars.txt"
    text.write_text(game_text(), encoding="utf-8")
    for ttf, woff in FONTS.items():
        subprocess.run([
            "pyftsubset", str(src / ttf), f"--text-file={text}",
            "--flavor=woff2", "--layout-features=*", f"--output-file={OUT / woff}",
        ], check=True)
        print(woff, (OUT / woff).stat().st_size // 1024, "KB")
    text.unlink()


if __name__ == "__main__":
    main()
