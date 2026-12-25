# OneCraft design reference

How OneCraft (`/playground/onecraft`) looks and moves, and where each part lives.
It is a self-contained playground experiment: it does not use the site's shared
header, footer or type scale. The online duel server has its own guide in
[`onecraft-online/README.md`](../onecraft-online/README.md).

## Look

Heavy-ink comic on warm paper: thick ink outlines, flat colour, hard offset
shadows, slightly wobbly boxes. Colours, line widths and type sizes are the
`--craft-*` and `--rarity-*` variables at the top of `playground/onecraft.css`.

Effects are many small ink-outlined pieces, never one icon-like shape. Music and
sound are never chiptune. Outside art and audio must be free to use and credited
in the `CREDITS.txt` beside it.

## The stamp

"The stamp" is an ink rubber stamp on paper: a double frame, tilted, in one ink.
It is one of the game's distinct features. **Do not change its look without
Terrance's approval.**

| Where | Class |
|---|---|
| Armory cards and the weapon view: rarity | `.armory-rarity`, `.showcase-rarity` |
| Victory and defeat | `.result-stamp` |
| Quench scene, result card, re-quench choice: power icon, name and rarity | `.power-stamp`, built by `stampHtml()` |

- The rarity sets the ink: common grey, rare blue, legendary purple, a relic
  ("1 of 1") gold.
- The quench stamp sits on a slip of paper over the dark smithy, and prints
  straight onto the cards. A grain mask gives it worn ink.
- Duel and ranking lists use the small flat label instead (`.rarity-badge`).

## Icons

`playground/onecraft-icons.js` holds the 12 power icons and 8 blessing icons, all
drawn for the game: 32 x 32, one ink line (`inkIcon()`), flat colour with one
shaded side and one highlight. The stamp reuses the power icons in a single ink
through CSS, so a new icon needs no second version. Material icons are
`MATERIAL_ICON` in `playground/onecraft.js`.

## Quench strength

Players see a rarity and what the power really does, not a multiplier. The
strength bar (`zoneBar()`) shows common, rare and legendary zones with a pin where
the roll landed. Its zones come from `RARITY` and `STRENGTH` in
`onecraft-rules.js`. A re-quench says "Stronger roll" or "Weaker roll".

## Moving between screens

- `show()` slides a screen in from the side it sits on: deeper screens and later
  tabs from the right. The arena and result screens only fade in.
- **Draw to forge:** the drawing is one sheet of paper all the way (`flyPaper()`).
  It flies to the smith's hands, then into the forge, where the weapon peels off it.
- **Forge to quench:** the weapon heats, the screen fades to black, the film plays,
  then a warm flash cuts to the red-hot weapon being lowered over the tub.
- **The film:** seen from behind the smith with the weapon hidden, 16:9 with black
  bars, camera moving left to right, three heard hammer blows, about 3.7 seconds,
  ending on the last blow. No door or panel wipes here.
- A tap on the scene or Back skips the sequence. `prefers-reduced-motion` is
  respected throughout.

## Checks

```bash
for t in tests/onecraft-*.test.mjs; do node "$t"; done
python3 tests/check-onecraft-limit.py
```

These cover rules, shapes, relics and limits, not how the game looks. A change to
fight rules also needs a new `RULES_VERSION` and a redeploy of the online server.
