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
| Share card, top-left corner: the same quench stamp, drawn on canvas | `powerStamp()` in `playground/onecraft-card.js`; keep it matching `.power-stamp` |

- The rarity sets the ink: common grey, rare blue, legendary purple, a relic
  ("1 of 1") gold.
- The quench stamp sits on a slip of paper over the dark smithy, and prints
  straight onto the cards. On a share card with a painted scene it gets the slip too.
  A grain mask gives it worn ink.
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

## The expanded weapon view

The corner button on the weapon view opens it nearly full screen (`.view-modal`).
The live stage itself moves into the dialog and back (`expandShowcase()`), so it
keeps its zoom and angle. The same button, a tap outside, Escape or Back closes it.

## Quench scenes

A power can have a painted scene (`QUENCH_SCENES` in `onecraft-icons.js`, pictures in
`onecraft-fx/quench-<power>.webp`), shown behind its weapons in the weapon view and in
a framed panel on the share card. The power's snow, embers or bubbles still move over
it. A power without one, or whose picture fails to load, keeps its drawn backdrop.

They must stay plainer than a relic's scene: an ordinary place anyone could walk to,
three or four colours, flat ground in the lower third, scenery only at the far edges,
an empty middle. No light beams, landmarks, buildings, sun or moon. Portrait 4:5.

## Relic music

A relic's weapon view plays its own tune (`scene.music` in `onecraft-oddities.js`,
started by `renderShowcase()`), loaded only when that view opens. The mute-music
button sits left of the zoom buttons, for relics only, and moves into the dialog with
them. A new relic needs an instrumental recording that is free of copyright (CC0 or
public domain, the performance as well as the piece) and suits its lore: no singing,
never a copy of the original soundtrack, never chiptune. Mono AAC, about 64 kbps, a clean loop
near -21 dB. Credit it in `CREDITS.txt` and in its own `data-relic-credit` line.
There is no music bar or outside player here: Terrance wants only the in-game tune and
its mute button.

## Characters

- The five fighters are KayKit models. The smith, the six blessers and most of the crowd
  are in `playground/onecraft-models/folk/`: Quaternius characters recoloured and re-fitted
  to the KayKit skeleton by `scripts/onecraft-build-characters.mjs`, so every clip works on
  them. No fighter's model doubles as the smith or a blesser. Credits go in `folk/CREDITS.txt`.
- `TOWNSFOLK` lists the crowd. Each crowd model is merged into one mesh to keep phones fast.
- Each fighter has their own wordless voice: `shout-`, `hurt-` and `fall-<fighter>`. Each
  blesser has their own `bless-<blesser>` sound. No spoken words.

## Where a power's particles start

`Ambient` starts them on the weapon's head part, or its whole surface for some powers.
A bow is the exception: its head part is the string, so its particles, strokes and aura
keep to the limbs and grip. Changing parts in the forge rebuilds the quench and blessing
scenes (`readyQuench()`), so the particles follow the new parts.

## The losing fall

- `Ragdoll` throws the loser the way the last weapon hits (`strike()` has one case per
  kind). `WeaponDrop` stabs swords and scythes into the ground and lays the rest flat.
- A loss on time keeps the plain fall and the weapon in hand. With reduced motion, the plain
  fall plays and the weapon is simply placed.

## Relics

A relic is a named weapon that unlocks when a drawing comes close enough. Its data
lives in `ODDITIES` in `playground/onecraft-oddities.js`. That file is shared with
the online server, so nothing about looks or timing goes in it beyond names.

### Every relic has its own signature animation

A signature has three beats, and all belong to the relic: the **trigger**, where the
arena darkens and its power wakes on the striker; the **eye close-up** that announces
it; and the **move** itself. **Never ship a relic that plays another
relic's trigger, close-up or move.** A new name and a new colour do not count as new.

| Relic | Trigger | Eye close-up | Move | What happens | The blow |
|---|---|---|---|---|---|
| Buster Sword | Green tongues of mako burst out and climb him, stones lift and hang, the blade is dragged back low | The eyes reflected in the flat of the huge steel blade, two glowing orbs in its holes, chiselled shout; swung away in one diagonal wipe | Braver | A crouch while green mako climbs off him, a very high leap, a breath of stillness, a heavy dive | One overhead cut that splits the ground, mako green and yellow petals |
| Kingdom Key | A pale disc of light opens under him, stars and embers spiral up into the raised tip | A round stained-glass window assembles round the eyes, then shatters; upright title below | Ragnarok | Three rising slashes, a drift back in the air while light gathers at the key's tip | A volley of light shots with ribbon tails that fan out and home in, white and pale blue; a stained-glass window lights up under the foe and bursts upward in light (no ground slam) |

Some relics have no row here because they are a surprise for Terrance too: read their
`CINES` entries before designing a new one, so it does not repeat them.

Before building one, write its row for this table. The close-up needs its own art
style: a different frame shape, material, lettering, and way in and out. Take it from
the relic's own world, keep the eyes easy to read, and keep the thick ink lines. It
should never sit still: it arrives, the eyes **light up** at about 0.95 seconds while the
picture pushes in, then it leaves in its own way. The
move must differ from every row above in at least three of these:

- **Path:** where the striker goes (leaps, dashes through, stays put, circles).
- **Rhythm:** one blow, a flurry, a long charge, a delayed cut.
- **How it lands:** blade, shots, the ground, the sky.
- **Colour and pieces:** its own inks and its own particle mix.
- **Camera:** its own move, but always wide, with both fighters in frame.

If the relic comes from a game or story, start from what the real move looks like
there, not from an animation already in the code.

### Where the animation lives

All in `ArenaView` in `playground/onecraft-3d.js`:

- `CINES`: one entry per move, keyed by the signature's name, with its timeline in
  seconds. A relic with no entry falls back to `CINE`, Braver's leap and cut, so a
  missing entry is a bug, not a default to rely on.
- `wake` and `dim` in the entry: how long the trigger lasts (0.45 to 0.6 seconds) and
  the colour and depth the arena sinks to. `stepWake()` draws the trigger and
  `wakePose()` poses it; the fight is held meanwhile. `stageDim()` keeps the arena dark
  through the move, lifts it at the blow and puts every colour back. Effects drawn on
  the bright sand get lost without it.
- `stepCine()` hands over to the move's own step function (`stepVolley()` is
  Ragnarok's): the path, the effects and the sounds.
- `cinePose()` picks the body clips. Only clips in
  `onecraft-models/animations.glb` exist.
- The `cin` block in `camUpdate()` holds the camera.

The close-up is `playCutIn()` in `playground/onecraft-cutin.js` (styles in
`onecraft-cutin.css`). `cutIn` in the move's `CINES` entry picks its style; with none
it is the plain torn black strip. It must finish within 2.2 seconds, because the fight moves
on at 2.5. A cloaked foe's relic always gets the torn strip with a blurred name, so
the close-up never gives the secret away. Its trigger is the dark and a little smoke.

What every move must keep:

- The fight rules see **one** hit. Extra slashes and shots are for show: no damage
  numbers and no HP change until the final blow.
- At the final blow, set `c.hit`, send the held event once with `cin: true`, then
  run `c.after`. The health bars and a knockout wait for exactly that.
- End by putting the striker back on the ground, clearing `cine` and returning to
  the wide shot. About 1.3 to 2.7 seconds after the cut-in.
- Effects follow the look above: many small inked pieces, and fewer on phones
  (`SPRITE_CAP`).
- Reduced motion skips the whole cinematic.

### The relic's own weapon view

`playground/onecraft-relic-view.js` draws what surrounds a relic in the weapon view: its
picture, the live beam, the pieces that drop through it and the art inside its ring.
`scene` in the relic's `ODDITIES` entry says which (`fall.kind`, `disc`) and where the
picture's floor, sea or flower bed are; `RECIPES` says how the pieces behave.

- Pieces come in three layers: small and pale behind the weapon, sharp beside it, a few
  large soft ones at the sides. Only three may cross in front of the weapon at once.
- Each relic's pieces behave in their own way: they land, pop, hang in the air or
  circle. Recolouring another relic's recipe does not count.
- Opening the view plays a short burst. Phones get fewer pieces, and reduced motion
  gets a few slow ones and no burst.

### The smith's hints

The sleeping smith in the Forge Hall mumbles about relics the player has not crafted
(`playground/onecraft-hints.js`). One relic per visit: the ones not yet found take
turns, and one the player has nearly drawn comes up every other visit. Each relic has
four lines, from vague to a near give-away. **Only crafting more weapons unlocks the
next line** (after 2, 5 and 8 weapons), never time, because it is a reason to keep
forging. A crafted relic gets no more hints, and its credit on the Smith page shows
only then.

### Steps for a new relic

1. **Entry** in `ODDITIES`: outline, materials, power, blessing, levels (up to 6),
   finer model, scene, and a signature with its own name and shout.
2. **Matching:** tune it so rough drawings unlock it and ordinary weapons never do.
   Add both cases to `tests/onecraft-oddities.test.mjs`.
3. **Words** in `onecraft-i18n.js`: the Chinese name and shout, and the smith's
   sleep-talk hints from vague to plain.
4. **Scene picture** in `playground/onecraft-fx/`, credited in its `CREDITS.txt`
   and on the Smith page, with its own falling pieces and ring art.
5. **Signature:** the table row first, then the trigger, the eye close-up in its own
   art style, then the move's `CINES` entry, step, pose and camera.
6. **Balance:** relics are meant to be overpowered. The best counters should still
   win about 35 to 50% of the time. Set the levels first, then fine-tune with the
   relic's own health (`fx: { hpAdd }`). Test with `oddity` set on the weapon, or the
   relic fights without its signature. A relic keeps closing in on a shooter while it
   winds up, so quick shots cannot hold it off for a whole fight.
7. **Checks** below. A new relic changes the fight rules, so it also needs a new
   `RULES_VERSION` and a server redeploy. An animation alone needs neither.

A relic meant to stay secret from Terrance too gets no table row, and its recipe is
kept out of docs, commit messages and summaries.

## Checks

```bash
for t in tests/onecraft-*.test.mjs; do node "$t"; done
python3 tests/check-onecraft-limit.py
```

These cover rules, shapes, relics and limits, not how the game looks. A change to
fight rules also needs a new `RULES_VERSION` and a redeploy of the online server.
