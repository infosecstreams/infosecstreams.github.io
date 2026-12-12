# Hero rack: readable, live-first, mixed chassis — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the 2 × 25 half-width rack with a 16U rack of full-width, mixed 1U–4U chassis that shows live streamers first, fills the rest with random active streamers, and slides a chassis out (at its own size) into the existing KVM console.

**Architecture:** A pure `layoutRack()` decides slots from the status data. `build_rack.py` writes a `.riv` with a `Rack` backdrop, one artboard per chassis type, a `RackFx` overlay and the unchanged `Console`, plus a static SVG with a `<symbol>` per chassis and a `rack.json` of geometry. `hero.ts` instantiates one chassis artboard per slot and draws Rack → chassis → Fx in its existing low-level loop; `console.ts` gains a chassis layer that crossfades into the drawer front during the existing fly spring.

**Tech Stack:** Astro 7, TypeScript, Rive low-level WebGL2 runtime (vendored), Python 3 generator, `node --test` with type stripping.

**Spec:** `docs/superpowers/specs/2026-12-11-rack-variable-units-design.md`

## Global Constraints

- 16 streamer U; unit pitch 26 artboard px; artboard 560 wide; top-of-rack gear (2 switches + cable manager) keeps its 17 px pitch.
- Chassis types and U: `pizza` 1, `pizzab` 1, `storage` 2, `gpu` 3, `tower` 4, `blank` 1, `more` 1.
- Preferred chassis = FNV-1a 32 of lower-cased login `% 100`: <28 pizza, <55 pizzab, <80 storage, <92 gpu, else tower. 1U fallback: hash odd → pizzab, even → pizza.
- Order: pinned (in pin order) → online by `hours_30d` desc → prelive by `hours_30d` desc. Filler = `hours_30d > 0`, non-live, ordered by a per-page random rank. Leftover U = blank panels.
- More live than 16: first 15 at 1U, then one `more` plate (`+N`), which scrolls to `#live-sec`.
- Pins last the page visit; closing the console never re-lays out. Re-layout only when the live/prelive set or the pins change; while a console is open it is deferred until it closes.
- Colour only as status LEDs (green online, amber prelive). Static SVG until Rive draws; fixed aspect; CLS 0.
- Names: DOM overlay, mono, one size for every chassis (3cqw), hidden when the rack box is under 320px.

## Review Focus

- A streamer pinned via `?s=` who is not in `status.json` at all → ignored, no crash, no empty slot.
- Console open while someone goes live → rack doesn't move under the drawer; the new layout applies after close.
- `status.json` with zero streamers or all `hours_30d` 0 → all blank panels, no division by zero in the meter.
- Rive fails / Save-Data / software GL → the SVG rack shows the same slots, LEDs and meters; console CSS fallback opens.
- Terminal `open`/`whois`/`top`/tab-completion work for streamers who aren't in the rack (they used to read the rack's list).

---

### Task 1: Layout module (pure, tested)

**Files:**
- Create: `site/src/scripts/rack-layout.ts`
- Test: `site/tests/rack-layout.test.ts`
- Modify: `site/package.json` (add `"test": "node --experimental-strip-types --test tests/"`), `.github/workflows/site-astro.yaml` (run `npm test` after type-check)

**Interfaces:**
- Produces:
  - `type Chassis = 'pizza'|'pizzab'|'storage'|'gpu'|'tower'|'blank'|'more'`
  - `const UNITS: Record<Chassis, number>`
  - `preferred(login: string): Chassis`, `small(login: string): Chassis`
  - `interface Rackable { login: string; status: 'online'|'prelive'|'offline'; hours_30d?: number }`
  - `interface Slot<T> { s?: T; type: Chassis; u: number; at: number; more?: number }` (`at` = first unit index, 0-based from the top)
  - `layoutRack<T extends Rackable>(all: T[], budget: number, rank: (login: string) => number, pinned: string[]): Slot<T>[]`
  - `liveKey(all: Rackable[], pinned: string[]): string` (changes iff live/prelive set or pins change)

- [ ] Tests (names → assertions): `sums to budget` (every scenario: Σu === 16); `nobody live is all filler, highest rank first`; `live first, online before prelive, by hours`; `downgrades biggest live chassis until it fits`; `overflow: 15 at 1U then more with n`; `pinned offline goes first and filler shrinks`; `unknown pinned login is ignored`; `tiny roster pads with blank`; `preferred is stable and matches the weights' buckets`; `liveKey ignores hours changes`.
- [ ] Run `npm test` → fail; implement; → pass. Commit.

### Task 2: Generator — chassis artboards, Fx overlay, SVG symbols, geometry

**Files:** Modify `site/scripts/rive/build_rack.py`; regenerate `site/src/assets/rive/rack.riv`, `site/src/assets/rack.svg`, `site/src/assets/rack.json`.

**Interfaces:**
- Produces in `.riv`: artboards `Rack` (cabinet, rails, switches, cables, manager; animation `ports`, state machine `Rack`), `pizza` `pizzab` `storage` `gpu` `tower` `blank` `more` (each `424 × (u*26-2)`, nodes `on`, `pre`, `mi0..mi9`), `RackFx` (560 × H; nodes `scan`, `sel` with unit pieces `sT sB sL sR`, `hole`, `holeEdge`; animation `idle`, state machine `Fx`), `Console` (unchanged).
- Produces `rack.json`: `{width, height, frame:[x,y,w,h], x, y0, w, unit, budget, band, name:[x,w], led:[x,y], seg:[x,y,w,h,gap], units:{<type>:u}}`.
- Produces `rack.svg`: cabinet + `<defs>` with `<symbol id="c-<type>">` per chassis (no dynamic LEDs/segments) + `<g id="r-slots">` pre-filled with 16 blank panels.

- [ ] Rewrite geometry constants; build each chassis face per the spec table; Fx overlay; split emit per artboard (animations/state machines per artboard); SVG writer renders a subtree to a symbol.
- [ ] Run `python3 scripts/rive/build_rack.py …` → prints artboard list; `rack.json` has `budget: 16`. Commit.

### Task 3: hero.ts — slots, drawing, SVG fallback, names, input

**Files:** Modify `site/src/scripts/hero.ts`, `site/src/scripts/rv.ts` (`RvArtboard.delete()`), `site/src/components/Hero.astro` (empty `.rack-names`), `site/src/styles/global.css` (name plate CSS).

**Interfaces:** Consumes Task 1 + Task 2 outputs. Produces for Task 4: `makeConsole` options `kind(i): Chassis`, `name(i): string`, and `sledRect(i)` returning the slot's real height.

- [ ] Keep `all` (every streamer, for terminal/events) and `slots` (layout). Pin `?s=` on first data and on terminal `open` of a streamer with no slot. Defer re-layout while `con.busy`.
- [ ] Rive: one instance per slot, deleted on re-layout; draw Rack → instances (translate) → Fx. Selection/hole as unit pieces sized to the slot.
- [ ] SVG: `#r-slots` rebuilt per paint with `<use>` + LED + 10 segments.
- [ ] Names rebuilt per layout; `more` plate click scrolls to `#live-sec`.
- [ ] Keyboard: arrows move ±1 slot. Commit.

### Task 4: console.ts — chassis slides out, then morphs

**Files:** Modify `site/src/scripts/console.ts`, `site/src/components/Hero.astro` (`.con-ch` with canvas + name), `site/src/styles/global.css`.

- [ ] `.con-ch` layer at the interpolated front rect (no scale transform), `translateZ(dz)`, canvas drawn once per open from a fresh chassis instance at slot resolution; opacity `1 - smooth(0.25, 0.65, u)`; the drawer front canvas and tag fade in with the inverse. Closing reverses via the same springs. Reduced motion / no runtime: no chassis layer.
- [ ] Commit.

### Task 5: Docs, build and browser check

- [ ] Update `site/DESIGN.md` (overview line, Rack component spec), `Hero.astro` header comment, `build_rack.py` docstring.
- [ ] `npm test`, `npx astro check`, `npm run build:mock`; headless Chromium screenshots of the mock home page (`?rive`) at 1280 and 390 wide, and with `?s=<login>`; fix what's wrong. Commit, push, open PR.
