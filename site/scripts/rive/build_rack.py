#!/usr/bin/env python3
"""Write rack.riv: the hero's server rack, without the Rive editor or CLI.

Type and property keys come from rive-runtime's generated headers (MIT),
frozen into defs.json (pinned commit in its "source"). Import rules followed (rive-runtime
src/file.cpp + importers):
  - Backboard, then each Artboard; the artboard is object 0 of its own list and
    every Component after it takes the next index (parentId = that index);
  - animations follow the components; KeyedObject.objectId = component index;
  - state machines follow animations; AnimationState.animationId = index into
    the artboard's animations; StateTransition.stateToId = index of the state
    in its layer.
No manifest is written, so nothing plays before the scene.

Artboards (the page draws them with the low-level API, in this order):
  Rack     the cabinet (560 wide): rails, two top-of-rack switches cabled into
           a cable manager, then 16 empty server units. State machine 'Rack'
           flickers the switch port LEDs.
  pizza, pizzab, storage, gpu, tower, blank, more
           one per chassis type, 1U to 4U, full width. hero.ts draws one per
           slot of the layout rack-layout.ts picks. Streamer chassis have
           named nodes on / pre (status LEDs, scale 0 = off) and mi0..mi9
           (30-day meter segments, scale 0 = unlit).
  RackFx   drawn over the chassis: holeG (the empty slot a chassis leaves
           while it is out as the console), scan (a slow scan line, state
           machine 'Fx') and sel (the selection bracket), sized by the page.
  Console  the rack console a clicked chassis becomes, built from unit pieces
           console.ts lays out at any size.
Also writes the same rack as a static SVG (a <symbol> per chassis) and its
geometry as JSON.
usage: build_rack.py <out.riv> <out.svg> <out.json>
  run from site/: python3 scripts/rive/build_rack.py src/assets/rive/rack.riv src/assets/rack.svg src/assets/rack.json
"""
import json, os, struct, sys

# Frozen from rive-runtime's generated headers (see defs.json "source").
_DEFS = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'defs.json')))['classes']
class defs:  # noqa: N801 — same shape as the header parser this was frozen from
    @staticmethod
    def cls(name):
        c = _DEFS[name]
        return {'typeKey': c['typeKey'], 'props': {k: tuple(v) for k, v in c['props'].items()}}

FALLBACK = {'cornerRadiusTL': 'Double', 'linkCornerRadius': 'Bool', 'name': 'String', 'parentId': 'Uint', 'objectId': 'Uint', 'animationId': 'Uint', 'stateToId': 'Uint',
            'defaultStateMachineId': 'Uint', 'interpolatorId': 'Uint'}

def varuint(n):
    n = int(n); out = bytearray()
    while True:
        b = n & 0x7F; n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n: return bytes(out)

def enc(t, v):
    if t == 'Double': return struct.pack('<f', float(v))
    if t == 'Uint': return varuint(v)
    if t == 'Bool': return bytes([1 if v else 0])
    if t == 'Color': return struct.pack('<I', v)
    if t == 'String': b = str(v).encode(); return varuint(len(b)) + b
    raise ValueError(t)

class Out:
    def __init__(self):
        self.buf = bytearray(b'RIVE') + varuint(7) + varuint(0) + varuint(0) + varuint(0)
    def obj(self, typ, **props):
        c = defs.cls(typ)
        self.buf += varuint(c['typeKey'])
        for k, v in props.items():
            if v is None: continue
            key, t = c['props'][k]
            t = t or FALLBACK[k]
            self.buf += varuint(key) + enc(t, v)
        self.buf += varuint(0)

def argb(hexrgb, a=255):
    return (a << 24) | int(hexrgb.lstrip('#'), 16)

# ---- scene ----
# A 42U-style cabinet: two top-of-rack switches cabled into a cable manager,
# then 16 units of servers. The page lays the servers out from live data
# (rack-layout.ts) and draws one chassis artboard per slot, so the rack
# itself is fixed: it no longer grows with the roster.
import random
BUDGET = 16                    # streamer units
U = 26                         # pitch per server unit
TOP_U, TU, TOP_H = 3, 17, 15   # switch, switch, cable manager: their own (denser) pitch
W = 560
FRAME_X, FRAME_Y, FRAME_W = 40, 14, 480
FRAME_H = 10 + TOP_U * TU + BUDGET * U - 2 + 10
H = FRAME_Y * 2 + FRAME_H
RAIL = 22                      # rail width each side, with mounting holes
GAP = 6
CX, CW = FRAME_X + RAIL + GAP, FRAME_W - 2 * RAIL - 2 * GAP   # chassis x, width
TOP_Y = FRAME_Y + 10                     # first unit
SLEDS_Y = TOP_Y + TOP_U * TU             # first server unit
BAND = U - 2                             # every chassis's top band (a 1U face): LED, name, meter
# Inside a chassis (its own coordinates). The page writes the name and the
# hours over the plate areas (.rack-names).
LED_X = 16
NAME_X, NAME_W = 28, 196
SEG_X, SEG_Y, SEG_W, SEG_H, SEG_GAP = 236, 9, 7, 6, 2
HOURS_X, HOURS_W = 326, 40
DETAIL_X = 372
CHASSIS_U = {'pizza': 1, 'pizzab': 1, 'storage': 2, 'gpu': 3, 'tower': 4, 'blank': 1, 'more': 1}

VOID, CARBON, GRAPHITE, LINE, LINE_HI = '#0b0e12', '#121519', '#1a1d21', '#2a2d31', '#3a3d42'
LED, LED_DIM, AMBER = '#00d892', '#0f3d30', '#f5b83d'

comps = []   # (type, props, parentIndex) of the artboard being built
def add(typ, parent, **props):
    comps.append((typ, props, parent)); return len(comps)  # artboard is 0

def rect_shape(parent, name, x, y, w, h, fill=None, stroke=None, thick=1, origin=(0, 0), fill_a=255, stroke_a=255):
    s = add('Shape', parent, name=name, x=x, y=y)
    add('Rectangle', s, width=w, height=h, originX=origin[0], originY=origin[1])
    if fill:
        f = add('Fill', s); add('SolidColor', f, colorValue=argb(fill, fill_a))
    if stroke:
        k = add('Stroke', s, thickness=thick); add('SolidColor', k, colorValue=argb(stroke, stroke_a))
    return s

def dot(parent, name, x, y, d, color, a=255, **kw):
    s = add('Shape', parent, name=name, x=x, y=y, **kw)
    add('Ellipse', s, width=d, height=d)
    f = add('Fill', s); add('SolidColor', f, colorValue=argb(color, a))
    return s

def unit(parent, name, color, a=255):
    sh = add('Shape', parent, name=name, x=0, y=0)
    add('Rectangle', sh, width=1, height=1, originX=0, originY=0)
    f = add('Fill', sh); add('SolidColor', f, colorValue=argb(color, a))
    return sh
def unit_dot(parent, name, color, a=255):
    sh = add('Shape', parent, name=name, x=0, y=0)
    add('Ellipse', sh, width=1, height=1)
    f = add('Fill', sh); add('SolidColor', f, colorValue=argb(color, a))
    return sh
def box(parent, name, x, y, w, h, color, a=255, r=0):
    """A fixed-size rect in a design-space group (scaled as a whole)."""
    sh = add('Shape', parent, name=name, x=x, y=y)
    add('Rectangle', sh, width=w, height=h, originX=0, originY=0, linkCornerRadius=True if r else None, cornerRadiusTL=r or None)
    f = add('Fill', sh); add('SolidColor', f, colorValue=argb(color, a))
    return sh
def circ(parent, name, x, y, d, color, a=255):
    sh = add('Shape', parent, name=name, x=x, y=y)
    add('Ellipse', sh, width=d, height=d)
    f = add('Fill', sh); add('SolidColor', f, colorValue=argb(color, a))
    return sh

def begin():
    """Start a new artboard's component list."""
    global comps
    comps = []
    return comps

# ---- artboard 'Rack': the cabinet, rails, switches, cables, manager ----
RACK = begin()
frame = add('Node', 0, name='frame', x=0, y=0)
rect_shape(frame, 'cabinet', FRAME_X, FRAME_Y, FRAME_W, FRAME_H, fill=CARBON, stroke=LINE_HI)
holes = [TOP_Y + u * TU + TOP_H / 2 - 1.5 for u in range(TOP_U)] + [SLEDS_Y + v * U + BAND / 2 - 1.5 for v in range(BUDGET)]
for side in (0, 1):
    rx = FRAME_X + (0 if side == 0 else FRAME_W - RAIL)
    rect_shape(frame, f'rail{side}', rx, FRAME_Y, RAIL, FRAME_H, fill=GRAPHITE, stroke=LINE)
    for u, hy in enumerate(holes):
        rect_shape(frame, f'hole{side}_{u}', rx + RAIL / 2 - 2, hy, 4, 3, fill=VOID)

rng = random.Random(7)                    # same picture on every build
TX, TW = CX, CW
PORT_W, PORT_H, PITCH = 6, 4.5, 8
tor = add('Node', 0, name='tor', x=0, y=0)
flicker = []                              # port LEDs that flicker: (group, name, x, y, colour)
ports = []                                # (x, y, switch) of patched ports
for k in range(2):
    sy = TOP_Y + k * TU
    sw = add('Node', tor, name=f'switch{k}', x=TX, y=sy)
    rect_shape(sw, f'swface{k}', 0, 0, TW, TOP_H, fill=VOID, stroke=LINE)
    dot(sw, f'swpwr{k}', 8, 4.5, 3, LED_DIM)
    dot(sw, f'swsys{k}', 8, 10.5, 3, LED, 160)
    for b in range(3):                    # three blocks of 12 x 2 copper ports
        bx = 18 + b * (12 * PITCH + 10)
        for c in range(12):
            for r in range(2):
                px, py = bx + c * PITCH, 2.5 + r * (PORT_H + 1.5)
                rect_shape(sw, f'p{k}_{b}_{c}_{r}', px, py, PORT_W, PORT_H, fill='#050608', stroke=LINE)
                if rng.random() < 0.62:
                    ports.append((TX + px + PORT_W / 2, sy + py + PORT_H, k))
                    col = AMBER if rng.random() < 0.06 else LED
                    if rng.random() < 0.55:
                        flicker.append((rng.randrange(4), f'pl{k}_{b}_{c}_{r}', TX + px + PORT_W - 2, sy + py + 0.6, col))
                    else:
                        rect_shape(sw, f'pl{k}_{b}_{c}_{r}', px + PORT_W - 2, py + 0.6, 1.6, 1.2, fill=col)
    sx0 = 18 + 3 * (12 * PITCH + 10) + 4
    for f in range(4):                    # SFP uplinks
        rect_shape(sw, f'sfp{k}_{f}', sx0 + f * 13, 3.5, 11, 8, fill='#050608', stroke=LINE_HI)
        ports.append((TX + sx0 + f * 13 + 5.5, sy + 11.5, k + 2))
    rect_shape(sw, f'swvent{k}', TW - 14, 3, 8, TOP_H - 6, fill=GRAPHITE)
blink = [add('Node', 0, name=f'blink{k}', x=0, y=0) for k in range(4)]  # keyed by the 'ports' animation
for g, name, x, y, col in flicker:
    rect_shape(blink[g], name, x, y, 1.6, 1.2, fill=col)
# patch cables: from each patched port straight down into the manager
cab = add('Node', 0, name='cables', x=0, y=0)
MAN_Y = TOP_Y + 2 * TU
CABLE = ['#2b3138', '#343b44', '#262b31', '#30363d']
for i, (cx, cy, k) in enumerate(ports):
    col = '#1f4d45' if k >= 2 else CABLE[i % len(CABLE)]
    rect_shape(cab, f'cab{i}', cx - 0.8, cy, 1.6, MAN_Y + 6 - cy, fill=col)
man = add('Node', 0, name='manager', x=TX, y=MAN_Y)
rect_shape(man, 'manface', 0, 0, TW, TOP_H, fill=GRAPHITE, stroke=LINE)
for f in range(16):
    rect_shape(man, f'finger{f}', 10 + f * ((TW - 20) / 16), 3, 2, TOP_H - 6, fill=CARBON)
rect_shape(man, 'brush', 6, TOP_H / 2 - 1, TW - 12, 2, fill='#07090b')

# ---- one artboard per chassis type ----
# Every type shares the top band: status LED, the name plate area, a
# 10-segment 30-day meter and an hours plate, then its own detail at the
# right. Bigger chassis add a lower panel. Named nodes the page drives:
#   on / pre   LED halo (live) / amber (getting ready); scale 0 = off
#   mi0..mi9   meter segments; scale 0 = unlit
# Size is decoration only (rack-layout.ts picks it from the login).
CHASSIS = {}
def chassis(kind):
    c = begin()
    u = CHASSIS_U[kind]; h = u * U - 2
    root = add('Node', 0, name='chassis', x=0, y=0)
    rect_shape(root, 'face', 0, 0, CW, h, fill=VOID, stroke=LINE)
    if kind == 'blank':
        rect_shape(root, 'groove', 14, BAND / 2 - 0.5, CW - 28, 1, fill=GRAPHITE)
        for sx in (7, CW - 7):
            dot(root, f'screw{sx}', sx, BAND / 2, 4, '#07090b')
        CHASSIS[kind] = c
        return
    for hx in (4, CW - 6.5):                 # pull handles
        rect_shape(root, f'handle{hx}', hx, 4, 2.5, h - 8, fill=GRAPHITE)
    if kind == 'more':                       # "+N more live": a lit LED and the page's label
        halo = dot(root, 'moreon', LED_X, BAND / 2, 12, LED, 60)
        dot(halo, 'morecore', 0, 0, 5, LED)
        CHASSIS[kind] = c
        return
    dot(root, 'led', LED_X, BAND / 2, 5, LINE_HI)
    halo = dot(root, 'on', LED_X, BAND / 2, 12, LED, 60, scaleX=0, scaleY=0)
    dot(halo, 'oncore', 0, 0, 5, LED)
    dot(root, 'pre', LED_X, BAND / 2, 5, AMBER, scaleX=0, scaleY=0)
    for k in range(10):
        sx = SEG_X + k * (SEG_W + SEG_GAP)
        rect_shape(root, f'mo{k}', sx, SEG_Y, SEG_W, SEG_H, fill=GRAPHITE)
        s = rect_shape(root, f'mi{k}', sx, SEG_Y, SEG_W, SEG_H, fill=LED, fill_a=130)
        comps[s - 1][1].update(scaleX=0, scaleY=0)
    if kind == 'pizza':                      # vent slits
        for j in range(8):
            rect_shape(root, f'vent{j}', DETAIL_X + 6 + j * 4.5, 6, 1.5, BAND - 12, fill=GRAPHITE)
    elif kind == 'pizzab':                   # three drive slots
        for j in range(3):
            rect_shape(root, f'slot{j}', DETAIL_X + j * 13, 6, 11, BAND - 12, fill='#050608', stroke=LINE)
            rect_shape(root, f'pip{j}', DETAIL_X + j * 13 + 7.5, BAND - 9, 2, 1.5, fill=LINE_HI)
    else:                                    # power button; the lower panel below the band
        dot(root, 'pwrRing', DETAIL_X + 28, BAND / 2, 10, LINE_HI)
        dot(root, 'pwrFace', DETAIL_X + 28, BAND / 2, 7.5, VOID)
        dot(root, 'pwrLed', DETAIL_X + 28, BAND / 2, 3, LED_DIM)
        rect_shape(root, 'band', 10, BAND + 0.5, CW - 20, 1, fill=LINE)
    inner = CW - 28
    if kind == 'storage':                    # a row of drive bays
        bw = (inner - 11 * 3) / 12
        for j in range(12):
            bx = 14 + j * (bw + 3)
            rect_shape(root, f'bay{j}', bx, BAND + 4, bw, h - BAND - 8, fill=CARBON, stroke=LINE)
            rect_shape(root, f'bayh{j}', bx + 4, BAND + 8, bw - 14, 1.5, fill=GRAPHITE)
            rect_shape(root, f'bayp{j}', bx + bw - 6, h - 9, 3, 2, fill=LINE_HI)
    elif kind == 'gpu':                      # four fans behind a grille
        rect_shape(root, 'grille', 12, BAND + 3, CW - 24, h - BAND - 6, stroke=LINE)
        cy = BAND + (h - BAND) / 2
        for j in range(4):
            fx = 14 + inner / 4 * (j + 0.5)
            for n, (d, col) in enumerate(((42, LINE_HI), (40, VOID), (32, GRAPHITE), (30, VOID), (22, GRAPHITE), (20, VOID), (12, GRAPHITE), (6, LINE_HI))):
                dot(root, f'fan{j}_{n}', fx, cy, d, col)
    elif kind == 'tower':                    # two doors with vents and handles
        dw, dy, dh = (inner - 6) / 2, BAND + 4, h - BAND - 9
        for j in range(2):
            dx = 14 + j * (dw + 6)
            rect_shape(root, f'door{j}', dx, dy, dw, dh, fill=CARBON, stroke=LINE)
            for r in range(int((dh - 8) // 5)):
                rect_shape(root, f'dv{j}_{r}', dx + (22 if j else 10), dy + 5 + r * 5, dw - 32, 1.5, fill=GRAPHITE)
            rect_shape(root, f'dh{j}', dx + (8 if j else dw - 11), dy + dh * 0.25, 3, dh * 0.5, fill=LINE_HI)
    CHASSIS[kind] = c
for kind in CHASSIS_U:
    chassis(kind)

# ---- artboard 'RackFx': drawn over the chassis ----
# hole: the empty slot a chassis leaves while it is out as the console;
# scan: a slow scan line (animation 'idle'); sel: the selection bracket.
# hole and sel are unit pieces the page places and sizes to the slot.
FX = begin()
holeg = add('Node', 0, name='holeG', x=0, y=0, scaleX=0, scaleY=0)
unit(holeg, 'holeEdge', LINE)
unit(holeg, 'hole', '#050608')
scan = add('Node', 0, name='scan', x=0, y=FRAME_Y + 10)
rect_shape(scan, 'scanglow', FRAME_X + RAIL, -6, FRAME_W - 2 * RAIL, 12, fill=LED, fill_a=14)
rect_shape(scan, 'scanline', FRAME_X + RAIL, 0, FRAME_W - 2 * RAIL, 1, fill=LED, fill_a=60)
sel = add('Node', 0, name='sel', x=0, y=0, scaleX=0, scaleY=0)
for n in ('sT', 'sB', 'sL', 'sR'):
    unit(sel, n, LED, 200)
for n in ('k0', 'k1', 'k2', 'k3'):
    unit(sel, n, LED)

# ---- artboard 'Console' ----
# Clicking a chassis slides it out as a rack-mount console that leaves the
# rack and fills most of the window (console.ts). The Console artboard is
# built from unit squares and unit circles with fills only (no strokes,
# hairlines are 1-unit rects), so console.ts can lay it out at any size by
# setting each named piece's x, y and scale. Units are CSS pixels. Nodes:
#   deck  keyboard tray; scaleY 0..1 pulls it out
#   front the drawer front: a sled at console size (LED, 30-day bar, handles)
# The screen lid is not here: it flips open in 3D, which a 2D renderer can't
# do, so the page draws it as a CSS 3D panel hinged at the deck.
CON = begin()
KEY_BASE, KEY_CAP, KEY_TOP = '#050608', '#262b31', '#363c44'
croot = add('Node', 0, name='console', x=0, y=0)

# Deck: the keyboard tray, seen from the front and a little above, so it is
# foreshortened. Unit pieces (placed by hero's console.ts) plus two design-
# space groups: 'keys' (1000 x 200) and 'pad' (300 x 200).
cdeck = add('Node', croot, name='deck', x=0, y=0, scaleY=0)
unit(cdeck, 'dk', '#14171b')
unit(cdeck, 'dkGlow', LED, 9)          # the screen's light on the deck
unit(cdeck, 'dkShade', '#000000', 110)  # under the lid's hinge
unit(cdeck, 'dkLip', '#20242a')         # the tray's front lip
unit(cdeck, 'dkLipHi', LINE_HI)
for n in ('dkL', 'dkR'): unit(cdeck, n, LINE)
keys = add('Node', cdeck, name='keys', x=0, y=0)
KU = 1000 / 15.5            # one key unit on the console keyboard
rows = [  # (height, [key widths in units; negative = gap])
    (22, [1, -.5, 1, 1, 1, 1, -.25, 1, 1, 1, 1, -.25, 1, 1, 1, 1, -.25, 1.25]),
    (30, [1] * 13 + [2.5]),
    (30, [1.5] + [1] * 12 + [2]),
    (30, [1.75] + [1] * 11 + [2.75]),
    (30, [2.25] + [1] * 10 + [3.25]),
    (30, [1.25, 1.25, 1.25, 6.25, 1.25, 1.25, 1, 1, 1]),
]
y = 0
for r, (h, ws) in enumerate(rows):
    x = 0
    for k, w in enumerate(ws):
        if w < 0: x += -w * KU; continue
        kw = w * KU
        box(keys, f'kb{r}_{k}', x + 2, y, kw - 4, h, KEY_BASE, r=3)
        box(keys, f'kc{r}_{k}', x + 4, y + 1, kw - 8, h - 6, KEY_CAP, r=3)
        box(keys, f'kt{r}_{k}', x + 5, y + 1, kw - 10, 3, KEY_TOP, r=1)
        x += kw
    y += h + 4
pad = add('Node', cdeck, name='pad', x=0, y=0)
box(pad, 'padEdge', 0, 0, 300, 150, LINE, r=8)
box(pad, 'padFace', 3, 3, 294, 144, '#171a1e', r=6)
box(pad, 'padHi', 6, 4, 288, 4, '#22262b', r=2)
for b_ in range(2):
    box(pad, f'padB{b_}', b_ * 152, 160, 148, 36, LINE, r=5)
    box(pad, f'padBf{b_}', b_ * 152 + 2, 162, 144, 32, '#171a1e', r=4)

# Front: the 1U drawer face. Rack ears with screws at both ends, pull
# handles, power and status LEDs, a recessed label plate (the page writes
# the name on it), a 10-segment 30-day meter like the list's, and a
# perforated vent panel. Groups: ear0/ear1 (40 x 100), hd0/hd1 (16 x 100),
# vents (240 x 100); everything else is a unit piece.
cfront = add('Node', croot, name='front', x=0, y=0)
for e in range(2):
    ear = add('Node', cfront, name=f'ear{e}', x=0, y=0)
    box(ear, f'earPlate{e}', 0, 0, 40, 100, '#1b1f24', r=3)
    box(ear, f'earHi{e}', 0, 0, 40, 2, LINE_HI)
    box(ear, f'earSh{e}', 0, 96, 40, 4, '#0b0d10')
    for k, sy_ in enumerate((24, 76)):
        circ(ear, f'scr{e}{k}', 20, sy_, 15, '#07090b')
        circ(ear, f'scrr{e}{k}', 20, sy_, 11, '#2b3036')
        box(ear, f'scrs{e}{k}', 15, sy_ - 1, 10, 2, '#07090b')
unit(cfront, 'fc', '#111418')
unit(cfront, 'fcHi', '#ffffff', 9)      # light from above on the upper half
unit(cfront, 'fcT', LINE_HI)
unit(cfront, 'fcB', '#050607')
for n in ('fcL', 'fcR'): unit(cfront, n, LINE)
for h_ in range(2):
    hd = add('Node', cfront, name=f'hd{h_}', x=0, y=0)
    box(hd, f'hdBase{h_}', 0, 6, 16, 88, '#07090b', r=4)
    box(hd, f'hdBar{h_}', 2, 10, 12, 80, '#2a2f35', r=3)
    box(hd, f'hdHi{h_}', 3, 12, 3, 76, '#3c4249', r=1)
unit(cfront, 'plateEdge', LINE)
unit(cfront, 'plate', '#090b0e')
for k in range(10):
    unit(cfront, f'mo{k}', '#1c2025')
    unit(cfront, f'mi{k}', LED)
vents = add('Node', cfront, name='vents', x=0, y=0)
for r in range(4):
    for c in range(16):
        circ(vents, f'vh{r}_{c}', 8 + c * 15 + (r % 2) * 7.5, 14 + r * 24, 7, '#050607')
unit_dot(cfront, 'pwr', '#0f3d30')
unit_dot(cfront, 'pwrCore', LED)
unit_dot(cfront, 'led', LINE_HI)
halo = unit_dot(cfront, 'on', LED, 60)
sh = add('Shape', halo, name='oncore', x=0, y=0)
add('Ellipse', sh, width=0.45, height=0.45)
f = add('Fill', sh); add('SolidColor', f, colorValue=argb(LED))
unit_dot(cfront, 'pre', AMBER)


def emit(o, comps):
    """Emit one artboard's components. Rive paints earlier drawables on top;
    scenes here are built back to front, so sibling Nodes/Shapes are emitted
    in reverse (paths and paints keep their order) and parents re-indexed."""
    kids = {}
    for i, (typ, props, parent) in enumerate(comps, start=1):
        kids.setdefault(parent, []).append(i)
    order = []
    def visit(idx):
        ch = kids.get(idx, [])
        nodes = [c for c in ch if comps[c - 1][0] in ('Node', 'Shape')]
        rest = [c for c in ch if comps[c - 1][0] not in ('Node', 'Shape')]
        for c in rest + nodes[::-1]:
            order.append(c); visit(c)
    visit(0)
    newidx = {old: n for n, old in enumerate(order, start=1)}; newidx[0] = 0
    for old in order:
        typ, props, parent = comps[old - 1]
        o.obj(typ, parentId=newidx[parent], **props)
    return newidx

def machine(o, name, n_anims):
    """A state machine with one layer per animation: entry -> that animation."""
    o.obj('StateMachine', name=name)
    for a in range(n_anims):
        o.obj('StateMachineLayer', name=f'Layer {a + 1}')
        o.obj('EntryState')                       # state 0
        o.obj('StateTransition', stateToId=3)     #   -> the animation
        o.obj('AnyState')                         # state 1
        o.obj('ExitState')                        # state 2
        o.obj('AnimationState', animationId=a)    # state 3

def write(path):
    o = Out()
    o.obj('Backboard')
    fps = 60
    # Rack: the switch port LEDs flicker with traffic, 4 groups on their own
    # irregular rhythms (holds made with paired keyframes), 4 s loop
    o.obj('Artboard', name='Rack', width=W, height=H, originX=0, originY=0, clip=True, defaultStateMachineId=0)
    newidx = emit(o, RACK)
    pdur = 240
    o.obj('LinearAnimation', name='ports', fps=fps, duration=pdur, loopValue=1)
    prng = random.Random(11)
    for g in blink:
        o.obj('KeyedObject', objectId=newidx[g])
        o.obj('KeyedProperty', propertyKey=defs.cls('Node')['props']['opacity'][0])
        f, on = 0, True
        while f < pdur:
            o.obj('KeyFrameDouble', frame=f, value=1 if on else 0.15, interpolationType=0)
            f += prng.choice((3, 4, 6, 9, 14, 22))
            on = not on
        o.obj('KeyFrameDouble', frame=pdur, value=1, interpolationType=0)
    machine(o, 'Rack', 1)
    # One artboard per chassis type: no timeline; the page sets its LEDs and meter.
    for kind, c in CHASSIS.items():
        o.obj('Artboard', name=kind, width=CW, height=CHASSIS_U[kind] * U - 2, originX=0, originY=0, clip=False)
        emit(o, c)
    # RackFx: the scan line sweeps the rack top to bottom and back, 12 s
    o.obj('Artboard', name='RackFx', width=W, height=H, originX=0, originY=0, clip=True, defaultStateMachineId=0)
    newidx = emit(o, FX)
    dur = 720
    o.obj('LinearAnimation', name='idle', fps=fps, duration=dur, loopValue=1)
    o.obj('KeyedObject', objectId=newidx[scan])
    o.obj('KeyedProperty', propertyKey=defs.cls('Node')['props']['y'][0])
    o.obj('KeyFrameDouble', frame=0, value=FRAME_Y + 10, interpolationType=1)
    o.obj('KeyFrameDouble', frame=dur // 2, value=FRAME_Y + FRAME_H - 10, interpolationType=1)
    o.obj('KeyFrameDouble', frame=dur, value=FRAME_Y + 10, interpolationType=1)
    machine(o, 'Fx', 1)
    # The console: no timeline; console.ts lays it out and moves it with springs.
    o.obj('Artboard', name='Console', width=1, height=1, originX=0, originY=0, clip=False)
    emit(o, CON)
    open(path, 'wb').write(bytes(o.buf))
    return len(o.buf)

# The page lights these from live data, so the static drawing leaves them out.
DYNAMIC = ('on', 'pre', 'oncore') + tuple(f'mi{k}' for k in range(10))

def svg_of(comps, skip=()):
    """An artboard's shapes as SVG elements, in its own coordinates."""
    kids = {}
    for i, (typ, props, parent) in enumerate(comps, start=1): kids.setdefault(parent, []).append(i)
    out = []
    def rgba(c):
        a = (c >> 24) & 255; rgb = '#%06x' % (c & 0xffffff)
        return rgb, round(a / 255, 3)
    def visit(idx, ox, oy):
        for c in kids.get(idx, []):
            typ, props, _ = comps[c - 1]
            if typ not in ('Node', 'Shape') or props.get('name', '') in skip: continue
            x, y = ox + props.get('x', 0), oy + props.get('y', 0)
            if typ == 'Shape':
                parts = {comps[k - 1][0]: (k, comps[k - 1][1]) for k in kids.get(c, [])}
                fill = stroke = None
                for k in kids.get(c, []):
                    t2 = comps[k - 1][0]
                    if t2 in ('Fill', 'Stroke'):
                        col = comps[kids[k][0] - 1][1]['colorValue']
                        if t2 == 'Fill': fill = rgba(col)
                        else: stroke = (rgba(col), comps[k - 1][1].get('thickness', 1))
                attrs = f'fill="{fill[0]}"' + (f' fill-opacity="{fill[1]}"' if fill and fill[1] < 1 else '') if fill else 'fill="none"'
                if stroke: attrs += f' stroke="{stroke[0][0]}" stroke-width="{stroke[1]}"' + (f' stroke-opacity="{stroke[0][1]}"' if stroke[0][1] < 1 else '')
                if 'Rectangle' in parts:
                    r = parts['Rectangle'][1]
                    out.append(f'<rect x="{x:g}" y="{y:g}" width="{r["width"]:g}" height="{r["height"]:g}" {attrs}/>')
                elif 'Ellipse' in parts:
                    e = parts['Ellipse'][1]
                    out.append(f'<circle cx="{x:g}" cy="{y:g}" r="{e["width"] / 2:g}" {attrs}/>')
            visit(c, x, y)
    visit(0, 0, 0)
    return ''.join(out)

def write_svg(path):
    """The rack as a static SVG: the poster the page shows before the runtime
    has drawn (and without JS). One <symbol> per chassis type (without its
    LEDs and meter); #r-slots starts as blank panels, and hero.ts fills it
    from live data with <use> elements plus their LEDs and meters."""
    syms = ''.join(f'<symbol id="c-{k}" overflow="visible">{svg_of(c, DYNAMIC)}</symbol>' for k, c in CHASSIS.items())
    blanks = ''.join(f'<use href="#c-blank" x="{CX:g}" y="{SLEDS_Y + v * U:g}"/>' for v in range(BUDGET))
    svg = (f'<svg viewBox="0 0 {W} {H}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">'
           f'<defs>{syms}</defs>{svg_of(RACK)}<g id="r-slots">{blanks}</g></svg>')
    open(path, 'w').write(svg + '\n')
    return len(svg)

def write_geometry(path):
    """The rack's geometry in artboard units, for layout, hit-testing and the name plates."""
    json.dump({'width': W, 'height': H, 'frame': [FRAME_X, FRAME_Y, FRAME_W, FRAME_H],
               'x': CX, 'y0': SLEDS_Y, 'w': CW, 'unit': U, 'budget': BUDGET, 'band': BAND,
               'name': [NAME_X, NAME_W], 'hours': [HOURS_X, HOURS_W], 'led': [LED_X, BAND / 2],
               'seg': [SEG_X, SEG_Y, SEG_W, SEG_H, SEG_GAP], 'units': CHASSIS_U}, open(path, 'w'))

if __name__ == '__main__':
    riv, svg, geo = sys.argv[1], sys.argv[2], sys.argv[3]
    n = write(riv); m = write_svg(svg); write_geometry(geo)
    print(f'wrote {riv} ({n} bytes; artboards Rack, {", ".join(CHASSIS)}, RackFx, Console), {svg} ({m} bytes), {geo}')
