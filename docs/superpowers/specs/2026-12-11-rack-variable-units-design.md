# Hero rack: readable, live-first, mixed chassis

Date: 2026-12-11 · Status: draft, awaiting approval

## Why

Community feedback on the home page: "The streamer names are too small to read,
so it ends up as decoration. I'd make each streamer a single U (keeping the KVM
console as that's sick). When few people are live, or nobody is, the rack could
show the most active streamers in order, using the 30-day hours you already track."

Today the rack (`site/src/scripts/hero.ts`, `site/scripts/rive/build_rack.py`)
gives every listed streamer a half-width sled in a 2 × 25 grid at a 17px unit
pitch. Names are `1.5cqw` (≈7px on desktop) and hidden below 440px. Slots are
random and every sled looks the same. The full roster already lives in the
"All streamers" table directly below, so the rack doesn't need to be a roster.

The rack should answer **"who's on right now?"** at a glance, and still look
like real equipment rather than a uniform grid.

## Goals

- Names are readable on desktop: one full-width unit per streamer, name text
  roughly 2× today's size.
- **Every live streamer is always in the rack**, at the top: online first, then
  getting ready (prelive).
- The remaining space is filled with **random active streamers** (any 30-day
  hours > 0), reshuffled on each page load.
- Visual variety: a small catalogue of chassis types and sizes (1U–4U), so the
  rack is not cookie-cutter. **Size is decoration only**; it carries no meaning.
- The KVM console keeps everything once it is open (springs, lid, screen,
  contents). Only its opening flight changes, so it starts from a chassis of
  any size (see Console coupling).

## Non-goals

- No backend or API change. `status.json` (`status`, `hours_30d`) is enough.
- No change to the console's screen or contents, the Live now panel or the table.
- No new meaning encoded in chassis size, type or position below the live block.

## Anti-goals (would be a failure even if it works)

- A live streamer missing from the rack, or hidden below the fold of it.
- Names still too small to read on a normal desktop.
- The rack visibly reshuffling every 30s poll (it must stay calm; the Stillness
  Rule holds: no layout shift, fixed aspect ratio, static SVG until Rive draws).
- Cheesy or "hacker costume" hardware. Chassis follow DESIGN.md's Rack at Night:
  flat near-black faces, 1px hairlines, colour only as status LEDs.

## Approaches considered

1. **Chassis artboards in Rive, laid out by the page (chosen).** `build_rack.py`
   emits one artboard per chassis type; hero.ts computes the slot layout from the
   data and draws each chassis instance at its position through the low-level
   renderer it already drives by hand (`hero.ts:690-696`), as the Console
   artboard already is. Keeps the Rive look and ambient motion; console untouched.
   Costs: per-slot node lookups move from one big artboard to per-instance
   artboards; the SVG fallback must be composed from the same templates.
2. **Rack in DOM/SVG, Rive only for the console.** Easiest to lay out, but loses
   the Rive scan/port animation or forces redoing it in CSS.
3. **One fixed pre-baked rack with mixed sizes.** Least work, but the layout never
   changes and live streamers land in arbitrary sizes: cookie-cutter with a
   different cutter.

The owner picked approach 1.

## Design

### Rack geometry

- Keep the artboard width (560) and the cabinet look (frame, rails with holes,
  top-of-rack switches, cable manager). Keep the overall aspect close to today's
  (≈560 × 522) so the hero layout (1fr / 1.12fr) is unchanged.
- Chassis are **full width** between the rails (no more two columns).
- Raise the unit pitch so a 1U face fits readable text. Target: **16 streamer U**
  below the top-of-rack gear (e.g. pitch ≈ 26px). Exact pitch is the builder's
  call, subject to: name text ≥ 2× today's on a 1024px-wide viewport, and the
  whole rack fits the hero without scrolling at 1280 × 800.
- The rack is fixed size at build time; it no longer scales with `streamers.csv`.

### Chassis catalogue

Four to six chassis types, generated in `build_rack.py`, e.g.:

| Type | U | Face details (flat, hairline, no glow) |
|------|---|----------------------------------------|
| `pizza` | 1 | vent slots, LED, name plate, 30-day bar |
| `pizza-b` | 1 | variant: drive slots instead of vents |
| `storage` | 2 | row of drive bays with tiny activity pips |
| `gpu` | 3 | fan grille panel |
| `tower` | 4 | blade/door panel with handles |

Every type shares the same **contract**: an LED (`on`, `pre` nodes), a 30-day bar
(`bar`), and a name plate area at the same left offset and a fixed text height
(the text size is the same in every chassis; bigger chassis don't get bigger
names). Bigger chassis put the name plate in their top 1U band. Each type is its
own Rive artboard; also emitted as an SVG `<symbol>` with the same ids for the
static fallback, and its geometry (U, name-plate box, bar box, LED position) in
`rack.json`.

Each streamer's preferred chassis comes from a **stable hash of their login**,
weighted toward small (roughly 1U 55%, 2U 25%, 3U 12%, 4U 8%), so a streamer
always gets the same box.

### Layout (pure function, unit-tested)

`layoutRack(streamers, budgetU, rng, pinned) → Slot[]` where
`Slot = { login, type, u, y }`, in a new module (e.g. `src/scripts/rack-layout.ts`):

1. **Live block:** pinned streamers (see below), in the order they were pinned,
   then `online`, then
   `prelive`, each ordered by `hours_30d` descending. Each gets its preferred
   chassis. If the live block's total U exceeds the budget, downgrade chassis to
   1U, biggest first, until it fits.
2. **Too many live for the rack** (more live than `budgetU` at 1U each): show the
   first `budgetU − 1` and make the last 1U a "+N more live" plate that scrolls to
   the Live now panel. (Rare, but "always show live" must degrade gracefully.)
3. **Filler:** active non-live streamers (`hours_30d > 0`) in a random order drawn
   once per page load. Take each in turn: preferred chassis if it fits the
   remaining U, else 1U, until the rack is full.
4. **Leftover U** (tiny roster, or nobody active): blank panels (a blanking-plate
   chassis with no name or LED).

### Pinned streamers

A streamer is **pinned** when they arrive through a `?s=` link, or when someone
asks for one who isn't in the rack (terminal `open <name>`, tab-completion, any
other "open this streamer" path). Pinning puts them at the top of the rack, even
when offline, bumping the last filler, and their chassis then slides out as the
console. A pin lasts **for the rest of the page visit** (decided). Closing the
console doesn't unpin or re-layout, so the drawer always has its slot to fly
home to. Pinned streamers count as live-block entries for the downgrade and
overflow rules. Opening a streamer who is already in the rack doesn't pin them.

### Keeping it calm across polls

`status.json` is polled every 30s. Re-layout only when the **set of live/prelive
logins changes** or someone is pinned. Filler order is fixed for the page's life. When someone goes
live they join the live block and the last filler drops off; when someone goes
offline they leave the live block and the next filler appears. The change
snaps (no slide animation) — builder may add a short crossfade if it stays
within the Stillness Rule (no page layout shift; the rack box never resizes).

### Drawing (Rive path)

- Artboards: `Rack` (cabinet, rails, switches, cable manager), one per chassis
  type, a `RackFx` overlay artboard (scan line, selection bracket, hole), and
  `Console` (unchanged).
- hero.ts creates one artboard instance per slot from the chassis type and draws:
  `Rack` → each chassis at its slot (renderer save/translate/restore inside the
  same `align` transform) → `RackFx`. Per-slot LED/bar values are set on each
  instance's `on`/`pre`/`bar` nodes; the live LED "breathe" keeps working.
- Selection bracket and hole scale to the slot's height (`u × pitch`).
- Ambient motion, frame budgeting, lean/abort thresholds, Save-Data and
  software-GL fallbacks are unchanged.

### Static SVG fallback and names

- `rack.svg` ships the cabinet plus a `<defs>` of chassis symbols. Before data
  arrives (and with JS off) it shows an **all-blank rack** (blank panels): no
  names to be wrong, nothing moves when data lands.
- When data arrives, hero.ts composes `<use>` elements for the slots and sets
  LED/bar visibility, mirroring the Rive path.
- Name plates stay a DOM overlay (`.rack-names`), rebuilt from the slot list: one
  span per slot, positioned from the chassis geometry in `rack.json`. Font size
  is a single value for all chassis (≈3cqw target), mono, colours unchanged
  (bone live, silver prelive, dim at rest).

### Console coupling

The console and `?s=` deep link currently refer to sleds by slot index
(`slotOf`, `con.index`). Switch them to the **slot's login** so a re-layout while
a console is open doesn't point it at someone else.

**Opening flight (decided: the whole chassis slides out, then becomes the
console).** Today console.ts flies one fixed 1U drawer front from `sledRect(i)`
to the console front, scaling by height, which would stretch from a 2U–4U slot.
New sequence:
1. The streamer's chassis slides out of its slot at its **own size and face**:
   the same chassis type's artwork, at its U height (the CSS 3D sled box takes
   the slot's height; its face is that chassis type's Rive artboard or SVG symbol).
2. Once clear of the rack, the chassis front **morphs into the console's
   drawer front**: height eases from `u × pitch` to the console front's height
   while the chassis face crossfades to the console face (ears, handles, plate,
   meter). For a 1U chassis this is just the crossfade.
3. From there the existing sequence runs unchanged (fly spring, lid unfold, screen).
Closing reverses it: lid folds, flies home, morphs back to the chassis, slides in.
The morph rides the existing fly spring (no new spring constants) and must stay
reversible mid-flight like the current motion. Without the Rive runtime the same
sequence runs with the SVG symbol as the face. Reduced motion: no slide or morph;
the console appears as it does today under reduced motion. While open, the whole slot shows
the hole (full chassis height); if a re-layout happens while open, the hole follows the
streamer's new slot or, if they dropped out of the rack, the console stays
open and closes back to where the slot was (builder's call on the exact flourish).

### Accessibility and mobile

- `#rack-say` / `rack` keyboard navigation keep working over the new slot list
  (arrow keys move by slot, not by grid cell).
- Mobile: rack is capped at 230px wide today; names are hidden there and stay
  hidden (the Live now panel and table carry the information). Chassis variety
  still shows.

### DESIGN.md

Update the Rack component spec (`site/DESIGN.md:288`), the overview line at 151,
and the hero header comment in `Hero.astro`: full-width mixed chassis, live
first then random active streamers, size is decoration.

## Testing

- `layoutRack` unit tests (node:test, no new dependency): 0 live, 1 live, live
  overflowing preferred sizes (downgrade), more live than budget (+N plate),
  tiny roster (blank panels), deep link precedence, stability of hash → chassis,
  filler stability across calls with the same rng, pinned offline streamer
  goes first and bumps the last filler.
- `npm run build:mock` and check the mock page in a browser at desktop and mobile
  widths: names readable, Rive and SVG paths match, console slides out and morphs
  from each chassis size and folds back home, `?s=` and terminal `open` of a
  streamer not in the rack pin and open them, `?rive` forced path draws.
- `npm run check` passes.

## Left to the builder

Exact unit pitch, chassis face artwork and count (4–6), hash and weights, the
"+N more live" plate's look, crossfade or not on re-layout, the console's
behaviour when its streamer leaves the rack mid-view (rare now: pinned streamers
never leave), timing split between slide-out and morph, and whether per-instance
Rive drawing uses `renderer.transform` or save/translate/restore.
