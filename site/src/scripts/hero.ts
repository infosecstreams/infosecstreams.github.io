import { SESSIONS } from './sessions';
import { makeConsole } from './console';
import { heatmap } from '../lib/streamer-render';
import { layoutRack, liveKey, type Chassis, type Slot } from './rack-layout';
import type { RiveGlobal, RvArtboard, RvFile, RvMat, RvNode, RvRenderer, RvRuntime, RvSM } from './rv';
// Home hero: the rack, drawn with Rive's low-level renderer (the rivekit route:
// RuntimeLoader -> rt.load -> artboardByName -> StateMachineInstance ->
// makeRenderer, and we draw every frame ourselves). The high-level Rive() API
// is never used. rive.js + rive.wasm (src/assets/rive/) are @rive-app/webgl2
// 2.51.0, vendored; rack.riv comes from scripts/rive/build_rack.py. All three
// ship with content-hashed URLs (data-rive), so browsers keep them across deploys.
//
// A 16U rack of mixed 1U-4U chassis: whoever is live first, then random active
// streamers (rack-layout.ts). live.ts sends the data in a 'streams' event;
// this script lays the rack out, draws one chassis artboard per slot, lights
// LEDs and meters, follows the cursor and prints the record for the chassis
// under it into the terminal (real text). Clicking a chassis slides it out of
// the rack as a console that fills most of the window (console.ts); the
// streamer's card shows on its screen.

interface Streamer {
  login: string; display_name?: string; status: 'online' | 'prelive' | 'offline';
  title?: string; category?: string; language?: string; viewers?: number; started_at?: string; hours_30d?: number; prelive_since?: string;
}
interface Geo {
  width: number; height: number; frame: number[]; x: number; y0: number; w: number; unit: number; budget: number; band: number;
  name: [number, number]; hours: [number, number]; led: [number, number]; seg: [number, number, number, number, number]; units: Record<Chassis, number>;
}
interface Rect { x: number; y: number; w: number; h: number }

const hero = document.getElementById('hero');
if (hero) startHero(hero);

function startHero(hero: HTMLElement) {
  const geo: Geo = JSON.parse(hero.dataset.geo!);
  const term = document.getElementById('term')!;
  const box = document.getElementById('rack-box')!;
  const canvas = document.getElementById('rack-c') as HTMLCanvasElement;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const esc = (s = '') => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  // ---- data ----
  // all: every streamer (the terminal, events). slots: the rack's layout;
  // list[i] is the streamer in slot i (none for blank panels and the +N
  // plate), rects[i] its box in artboard units.
  let all: Streamer[] = [];
  let slots: Slot<Streamer>[] = [];
  let list: (Streamer | undefined)[] = [];
  let rects: Rect[] = [];
  let maxH = 1;
  // Filler order: drawn once per page load, so the rack doesn't reshuffle on every poll.
  const ranks = new Map<string, number>();
  const rank = (l: string) => { const k = l.toLowerCase(); let r = ranks.get(k); if (r == null) { r = Math.random(); ranks.set(k, r); } return r; };
  // Pinned: a shared link (?s=) or `open` for someone not in the rack. Kept for the page visit.
  const pinned: string[] = [];
  let layoutKey = '', pendingLayout = false, statusOk = true;
  const indexOf = (login: string) => list.findIndex((s) => s?.login.toLowerCase() === login.toLowerCase());
  type Detail = { ok: boolean; streamers: Streamer[] };
  document.addEventListener('streams', (e) => onStreams((e as CustomEvent<Detail>).detail));
  // live.ts may have sent its first data before this script started listening.
  queueMicrotask(() => { const d = (window as unknown as { __streams?: Detail }).__streams; if (d && !list.length) onStreams(d); });
  // Lay the rack out again only when who is live (or pinned) changes, and
  // never under an open console: then it waits until the console closes.
  function relayout() {
    pendingLayout = false;
    layoutKey = liveKey(all, pinned, statusOk);
    slots = layoutRack(all, geo.budget, rank, pinned);
    list = slots.map((x) => x.s);
    rects = slots.map((x) => ({ x: geo.x, y: geo.y0 + x.at * geo.unit, w: geo.w, h: x.u * geo.unit - 2 }));
    sel = -1;
    buildPlates(); buildInstances(); paintNodes(); kick();
  }
  function pin(login: string) {
    const k = login.toLowerCase();
    if (pinned.includes(k) || !all.some((s) => s.login.toLowerCase() === k)) return;
    pinned.push(k);
    if (con.busy) pendingLayout = true; else relayout();
  }
  function onStreams(d: Detail) {
    all = d.streamers; statusOk = d.ok;
    maxH = Math.max(1, ...all.map((s) => s.hours_30d ?? 0));
    if (deep && all.some((s) => s.login.toLowerCase() === deep) && !pinned.includes(deep)) pinned.push(deep);
    if (!slots.length || liveKey(all, pinned, statusOk) !== layoutKey) {
      if (con.busy) pendingLayout = true; else relayout();
    }
    // the same streamers, new figures
    const by = new Map(all.map((s) => [s.login.toLowerCase(), s]));
    list = list.map((s) => (s ? by.get(s.login.toLowerCase()) ?? s : s));
    paintNodes();
    // the card on an open console follows the live data (not while a player runs)
    const s = con && con.index >= 0 ? list[con.index] : undefined;
    const key = s ? `${s.status}|${s.viewers}|${s.title}|${s.category}` : '';
    if (s && key !== conKey) { conKey = key; fill(con.index); }
    kick();
    // A shared link (?s=<login>) opens that streamer's console once the data is in.
    if (deep) {
      const i = indexOf(deep); deep = '';
      if (i >= 0) { go(); void Promise.race([riveReady, sleep(1500)]).then(() => { if (!con.busy) con.open(i); }); }
    }
  }
  let deep = (new URLSearchParams(location.search).get('s') ?? '').trim().toLowerCase();

  // ---- terminal (plain HTML; decorative: the list below carries the data) ----
  const MAX_LINES = 10;
  const PS = '<span class="ps">~&gt;</span> ';
  let lines: string[] = [];
  let job = 0;                       // bumping it cancels whatever is typing
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let interactive = false;            // the visitor is typing: the idle sessions stop
  const draw = (tail?: string) => {
    if (interactive) { term.innerHTML = lines.slice(-200).join(''); term.scrollTop = term.scrollHeight; return; }
    term.innerHTML = [...lines, tail ?? `<p class="cmd">${PS}<span class="caret"></span></p>`].slice(-MAX_LINES).join('');
  };
  const tone = (l: string) => (/\[\+\]|Cracked|ESTABLISHED/.test(l) ? 'ok' : /\[-\]|error/i.test(l) ? 'bad' : '');
  async function run(cmd: string, out: string[], gen: number, cps: number) {
    if (reduce.matches) {
      lines.push(`<p class="cmd">${PS}${esc(cmd)}</p>`, ...out); draw(); return gen === job;
    }
    for (let n = 1; n <= cmd.length; n++) {
      if (gen !== job) return false;
      draw(`<p class="cmd">${PS}${esc(cmd.slice(0, n))}<span class="caret"></span></p>`);
      await sleep(1000 / cps * (0.6 + Math.random() * 0.9));
    }
    lines.push(`<p class="cmd">${PS}${esc(cmd)}</p>`);
    draw('');
    await sleep(cps > 60 ? 60 : 380);    // the tool thinking
    for (const l of out) {
      if (gen !== job) return false;
      lines.push(l); draw('');
      await sleep(cps > 60 ? 12 : 45 + Math.random() * 110);
    }
    draw();
    return gen === job;
  }
  // Idle: the kind of work these streams show (sessions.ts).
  let si = 0;
  async function session() {
    const gen = ++job;
    while (gen === job) {
      for (const [cmd, out] of SESSIONS[si]) {
        if (!(await run(cmd, out.map((l) => `<p class="out ${tone(l)}">${esc(l)}</p>`), gen, 26))) return;
        if (reduce.matches) continue;
        await sleep(1500);
      }
      if (reduce.matches) return;
      await sleep(2200);
      if (gen !== job) return;
      lines = [];
      // between sessions: what actually happened lately (live status, raids)
      const ev = await events(6);
      if (gen !== job) return;
      if (ev.length) {
        if (!(await run('tail -n 6 /var/log/streams.log', ev, gen, 30))) return;
        await sleep(3200);
        if (gen !== job) return;
        lines = [];
      }
      si = (si + 1) % SESSIONS.length;
    }
  }
  // Pointing at a sled: that streamer's record from our own status.json, via jq.
  function json(s: Streamer) {
    const rec: [string, string | number | undefined][] = [
      ['login', s.login.toLowerCase()], ['status', s.status],
      ['title', s.status !== 'offline' ? s.title : undefined], ['category', s.status !== 'offline' ? s.category : undefined],
      ['language', s.status !== 'offline' ? s.language : undefined], ['viewers', s.status === 'online' ? s.viewers : undefined],
      ['started_at', s.status === 'online' ? s.started_at : undefined], ['hours_30d', s.hours_30d],
    ];
    const kept = rec.filter(([, v]) => v != null && v !== '');
    return ['<p class="out">{</p>', ...kept.map(([k, v], i) => {
      const val = typeof v === 'number' ? `<span class="n">${v}</span>`
        : `<span class="s">${esc(JSON.stringify(v))}</span>`;
      return `<p class="out">  <span class="k">"${k}"</span>: ${val}${i < kept.length - 1 ? ',' : ''}</p>`;
    }), '<p class="out">}</p>'];
  }
  let resume = 0;
  function showStreamer(s: Streamer) {
    clearTimeout(resume);
    const gen = ++job;
    lines = [];
    void run(`jq '.streamers[] | select(.login=="${s.login.toLowerCase()}")' status.json`, json(s), gen, 140);
  }
  function backToSession() {
    clearTimeout(resume);
    resume = window.setTimeout(() => { lines = []; void session(); }, 900);
  }
  void session();

  // ---- pointer: which sled is under the cursor ----
  let sel = -1;
  const toArt = (e: PointerEvent) => {
    const b = box.getBoundingClientRect(), s = Math.min(b.width / geo.width, b.height / geo.height);
    return [(e.clientX - b.left - (b.width - geo.width * s) / 2) / s, (e.clientY - b.top - (b.height - geo.height * s) / 2) / s];
  };
  const hit = (x: number, y: number) => rects.findIndex((r) => x >= r.x && x <= r.x + r.w && y >= r.y - 1 && y <= r.y + r.h + 1);
  const isMore = (i: number) => slots[i]?.type === 'more';
  // The +N plate: the rest of who's live is in the Live now panel.
  const toLive = () => document.getElementById('live-sec')?.scrollIntoView({ behavior: reduce.matches ? 'auto' : 'smooth', block: 'start' });
  function select(i: number) {
    if (i === sel) return;
    sel = i;
    kick();
    box.style.cursor = i >= 0 && (list[i] || isMore(i)) ? 'pointer' : '';
    if (interactive) return;               // typing in the terminal: pointing doesn't take it over
    if (i >= 0 && list[i]) showStreamer(list[i]!); else backToSession();
  }
  // ---- the console: click (or tap) a sled and it slides out ----
  const conEl = document.getElementById('con')!;
  const scr = conEl.querySelector<HTMLElement>('.con-scr')!;
  const app = document.getElementById('app')!;
  const API = app.dataset.api!, THUMB = app.dataset.thumb!;
  const ui: Record<string, string> = JSON.parse(conEl.dataset.ui!);
  const lang = document.documentElement.lang;
  const f = (k: string, v: Record<string, string | number> = {}) => (ui[k] ?? k).replace(/\{(\w+)\}/g, (_, x) => String(v[x] ?? ''));
  const numF = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const rel = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  let names: Intl.DisplayNames | undefined;
  try { names = new Intl.DisplayNames([lang], { type: 'language' }); } catch { /* old browser */ }
  const ago = (iso: string) => {
    const m = Math.round((Date.parse(iso) - Date.now()) / 60000);
    return Math.abs(m) < 60 ? rel.format(m, 'minute') : Math.abs(m) < 2880 ? rel.format(Math.round(m / 60), 'hour') : rel.format(Math.round(m / 1440), 'day');
  };
  const dur = (ms: number) => { const h = Math.floor(ms / 36e5), m = Math.floor((ms % 36e5) / 6e4); return h ? `${h}h ${m}m` : `${m}m`; };
  const hrs = (x?: number) => (x == null ? '—' : `${numF.format(x)} h`);
  const thumb = (login: string, w: number, h: number) =>
    THUMB.replace('{login}', encodeURIComponent(login)).replace('{w}', String(w)).replace('{h}', String(h))
    + (/^https:/.test(THUMB) ? `?t=${Math.floor(Date.now() / 300000)}` : '');
  const stats = new Map<string, Promise<Stats | null>>();
  const statsFor = (login: string) => {
    if (!stats.has(login)) stats.set(login, fetch(`${API}stats/${encodeURIComponent(login)}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
    return stats.get(login)!;
  };
  const pagePath = hero.dataset.page!;
  let conKey = '';
  interface Stats {
    last_live_at?: string; streams_30d?: number; median_stream_hours_30d?: number; avg_stream_hours_30d?: number;
    stream_days_per_week_30d?: number; avg_viewers_30d?: number; followers?: number; peak_viewers_30d?: number;
    recent_streams?: { started_at: string; ended_at?: string; hours: number; categories?: string[] }[];
    heatmap_90d?: number[][];
  }
  const day = new Intl.DateTimeFormat(lang, { weekday: 'short', month: 'short', day: 'numeric' });
  const n0 = (x?: number) => (x == null ? '—' : numF.format(x));
  const icon = (id: string) => `<svg class="ic" aria-hidden="true"><use href="#i-${id}"/></svg>`;

  // The screen: who it is, what they are doing now, and the last 30 days.
  function card(s: Streamer, st?: Stats | null) {
    const login = s.login.toLowerCase();
    const name = esc(s.display_name || s.login);
    const row = app.querySelector(`li[data-login="${CSS.escape(login)}"]`);
    const tw = row?.querySelector<HTMLAnchorElement>('a.tw'), yt = row?.querySelector<HTMLAnchorElement>('a.yt[href]');
    // tiles without a value are left out ("when unsure, show nothing")
    const kv = (k: string, v: string) => (v === '—' ? '' : `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`);
    const state = s.status === 'online'
      ? `<span class="con-st on"><i class="led"></i>${esc(f('live'))}</span>`
      : s.status === 'prelive' ? `<span class="con-st pre"><i class="led pre"></i>${esc(f('prelive'))}</span>`
        : `<span class="con-st">${esc(f('offline'))}</span>`;
    const recent = (st?.recent_streams ?? []).slice(0, 4).map((r) =>
      `<li><span>${esc(day.format(new Date(r.started_at)))}</span><span>${esc(dur(r.hours * 36e5))}</span><span>${esc(r.categories?.find((c) => !/backfill/i.test(c)) ?? '')}</span></li>`).join('');
    const rec = recent ? `<div class="con-rec"><h3>${esc(f('recent'))}</h3><ol>${recent}</ol></div>` : '';
    let now = '';
    if (s.status !== 'offline') {
      const meta = [s.category, s.language ? names?.of(s.language) ?? s.language : ''].filter(Boolean).map((x) => esc(x)).join(' · ');
      const live = s.status === 'online'
        ? [s.viewers != null ? esc(f('viewers', { n: numF.format(s.viewers) })) : '', s.started_at ? esc(f('upFor', { t: dur(Date.now() - Date.parse(s.started_at)) })) : ''].filter(Boolean).join(' · ')
        : '';
      now = `<div class="con-now">${s.status === 'online'
        ? `<div class="con-pl"><img src="${esc(thumb(login, 640, 360))}" srcset="${esc(thumb(login, 1280, 720))} 2x" width="640" height="360" alt="" decoding="async"></div>` : ''}
        <div class="con-d"><p class="con-t">${esc(s.title || '')}</p><p class="con-m">${meta}</p>${live ? `<p class="con-m">${live}</p>` : ''}${rec}</div></div>`;
    } else {
      const hm = heatmap(st?.heatmap_90d, lang, -new Date().getTimezoneOffset() / 60, f('usually'));
      now = `<p class="con-last">${st === undefined ? esc(f('loading')) : st?.last_live_at ? esc(f('lastLive', { t: ago(st.last_live_at) })) : esc(f('neverLive'))}</p>
        <div class="con-off">${rec}${hm ? `<div class="con-heat"><h3>${esc(f('usually'))} <small>${esc(f('localTime'))}</small></h3>${hm}</div>` : ''}</div>`;
    }
    const facts = `<dl class="con-kv">
        ${kv(f('h30'), hrs(s.hours_30d))}
        ${kv(f('streams30'), n0(st?.streams_30d))}
        ${kv(f('avgLen'), hrs(st?.median_stream_hours_30d ?? st?.avg_stream_hours_30d))}
        ${kv(f('daysWeek'), n0(st?.stream_days_per_week_30d))}
        ${kv(f('avgViewers'), n0(st?.avg_viewers_30d))}
        ${kv(f('followers'), n0(st?.followers))}
      </dl>`;
    return `<div class="con-top"><h2 class="con-n" id="con-n">${name}</h2>${state}
        <button class="con-x" type="button" aria-label="${esc(f('close'))}"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8"/></svg></button></div>
      <div class="con-body">${now}${facts}</div>
      <div class="con-ft"><a class="con-go" href="${pagePath}/${encodeURIComponent(login)}">${esc(f('allStats'))} <span aria-hidden="true">→</span></a>
        <button class="con-share" type="button"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 9.5l3-3M7 4.5l1.2-1.2a2.6 2.6 0 0 1 3.7 3.7L10.7 8.2M9 11.5l-1.2 1.2a2.6 2.6 0 0 1-3.7-3.7l1.2-1.2"/></svg><span>${esc(f('copyLink'))}</span></button>
        <span class="lk">${tw ? `<a class="tw" href="${esc(tw.href)}" target="_blank" rel="noopener" aria-label="${esc(tw.getAttribute('aria-label') || 'Twitch')}">${icon('twitch')}</a>` : ''}
        ${yt ? `<a class="yt" href="${esc(yt.href)}" target="_blank" rel="noopener" aria-label="${esc(yt.getAttribute('aria-label') || 'YouTube')}">${icon('youtube')}</a>` : ''}</span></div>`;
  }
  // The stream itself plays on the screen once the lid is up: Twitch's player,
  // muted (browsers only autoplay muted; its own controls unmute). Twitch
  // asks for at least 400 x 300, so smaller screens keep the preview image.
  function embed(i: number) {
    const s = list[i], pl = scr.querySelector<HTMLElement>('.con-pl');
    if (!s || s.status !== 'online' || !pl || pl.querySelector('iframe')) return;
    if (pl.offsetWidth < 400 || pl.offsetHeight < 300) return;
    const q = new URLSearchParams({ channel: s.login.toLowerCase(), parent: location.hostname, muted: 'true', autoplay: String(!reduce.matches) });
    const fr = document.createElement('iframe');
    fr.src = `https://player.twitch.tv/?${q}`;
    fr.title = f('livePlayer', { name: s.display_name || s.login });
    fr.allow = 'autoplay; fullscreen; picture-in-picture';
    fr.allowFullscreen = true;
    fr.addEventListener('load', () => pl.classList.add('playing'), { once: true });
    pl.appendChild(fr);
  }
  // New data while the console is open: swap the text parts, never the player.
  function patch(html: string) {
    const t = document.createElement('div'); t.innerHTML = html;
    for (const sel of ['.con-st', '.con-d', '.con-kv', '.con-last']) {
      const a = scr.querySelector(sel), b = t.querySelector(sel);
      if (a && b) a.replaceWith(b);
    }
  }
  const statsCache = new Map<string, Stats | null>();
  function fill(i: number) {
    const s = list[i];
    if (!s) return;
    const login = s.login.toLowerCase();
    const html = card(s, statsCache.get(login));
    // keep a running player while the stream is still live
    if (scr.querySelector('.con-pl iframe') && s.status === 'online') patch(html); else scr.innerHTML = html;
    if (statsCache.has(login)) return;
    void statsFor(login).then((st) => {
      statsCache.set(login, st);
      if (con.index !== i) return;
      const html = card(list[i] ?? s, st);
      if (scr.querySelector('.con-pl iframe')) patch(html); else scr.innerHTML = html;
    });
  }

  const sledRect = (i: number) => {
    const b = box.getBoundingClientRect(), s = Math.min(b.width / geo.width, b.height / geo.height);
    const ox = b.left + (b.width - geo.width * s) / 2, oy = b.top + (b.height - geo.height * s) / 2;
    const r = rects[i];
    return { x: ox + r.x * s, y: oy + r.y * s, w: r.w * s, h: r.h * s };
  };
  let slot = -1;   // the sled whose slot shows empty while it is out
  const con = makeConsole({
    el: conEl, reduce, sledRect,
    led: (i) => list[i]?.status ?? 'offline',
    share: (i) => (list[i]?.hours_30d ? Math.max(0.02, list[i]!.hours_30d! / maxH) : 0),
    chassis: (i) => ({
      kind: slots[i]?.type ?? 'pizza',
      name: list[i] ? list[i]!.display_name || list[i]!.login : '',
      font: getComputedStyle(namesEl.querySelector('.n') ?? namesEl).fontSize,
      plate: { x: geo.name[0] / geo.w, w: geo.name[1] / geo.w, band: geo.band / (rects[i]?.h ?? geo.band) },
    }),
    onOpen: (i) => { conKey = ''; select(-1); fill(i); conEl.querySelector('.con-tag')!.textContent = list[i]?.login ?? ''; },
    onShown: (i) => embed(i),
    onSlot: (i) => {
      slot = i; paintHole(); paintNames(); kick(); setUrl(i >= 0 ? list[i]?.login.toLowerCase() ?? null : null);
      if (i < 0 && pendingLayout) relayout();
    },
  });

  // The open console's address: ?s=<login>, so it can be shared (and Back/reload keeps it).
  function setUrl(login: string | null) {
    const u = new URL(location.href);
    if (login) u.searchParams.set('s', login); else u.searchParams.delete('s');
    history.replaceState(history.state, '', u.pathname + u.search + u.hash);
  }
  scr.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('.con-share');
    const s = list[con.index];
    if (!b || !s) return;
    // /s/<login>: a page whose link preview shows this streamer, then opens their console
    const url = `${location.origin}${location.pathname.replace(/\/?$/, '/')}s/${encodeURIComponent(s.login.toLowerCase())}`;
    const done = () => { const l = b.querySelector('span')!; l.textContent = f('linkCopied'); setTimeout(() => { l.textContent = f('copyLink'); }, 2000); };
    if (navigator.clipboard) navigator.clipboard.writeText(url).then(done, () => prompt('', url));
    else prompt('', url);
  });

  // ---- keyboard: the rack is one focusable control; arrows choose, Enter opens ----
  const say = document.getElementById('rack-say')!;
  const hoursF = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  function announce(i: number) {
    const s = list[i];
    if (!s) return;
    const st = s.status === 'online'
      ? [f('live'), s.viewers != null ? f('viewers', { n: numF.format(s.viewers) }) : ''].filter(Boolean).join(', ')
      : s.status === 'prelive' ? f('prelive') : f('offline');
    say.textContent = `${s.display_name || s.login}: ${st}. ${f('h30')}: ${f('hoursShort', { n: hoursF.format(s.hours_30d ?? 0) })}`;
  }
  function move(d: number) {
    const n = slots.length;
    let i = sel;
    if (i < 0) i = d > 0 ? -1 : n;
    do { i += d; } while (i >= 0 && i < n && !list[i]);
    if (i < 0 || i >= n) {
      // past the top or bottom: wrap to the first/last streamer
      i = d > 0 ? list.findIndex(Boolean) : n - 1 - [...list].reverse().findIndex(Boolean);
    }
    if (i < 0 || i >= n || !list[i]) return;
    select(i); announce(i); kick();
  }
  box.addEventListener('keydown', (e) => {
    if (con.busy) return;
    const d = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1 } as Record<string, number>)[e.key];
    if (d) { e.preventDefault(); go(); move(d); return; }
    if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); select(-1); move(e.key === 'Home' ? 1 : -1); return; }
    if ((e.key === 'Enter' || e.key === ' ') && sel >= 0 && list[sel]) { e.preventDefault(); con.open(sel); }
  });
  box.addEventListener('blur', () => { if (!con.busy) { select(-1); kick(); } });

  box.addEventListener('pointermove', (e) => {
    if (con.busy) return;
    kick();
    const [x, y] = toArt(e);
    const i = hit(x, y);
    if (e.pointerType === 'mouse') select(i >= 0 && list[i] ? i : -1);
  });
  box.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'mouse' || con.busy) return; select(-1); kick(); });
  box.addEventListener('click', (e) => {
    if (con.busy) return;
    const [x, y] = toArt(e as PointerEvent);
    const i = hit(x, y);
    if (isMore(i)) { toLive(); return; }
    if (i >= 0 && list[i]) {
      // the runtime is usually on its way by now (pointing at the rack starts it): give it a moment
      if (booting && !rt) void Promise.race([riveReady, sleep(400)]).then(() => { if (!con.busy) con.open(i); });
      else con.open(i);
    }
  });

  // ---- real events, for the idle terminal and `tail` ----
  // From what the bot reports: who is live and since when, who is getting
  // ready, and raids (raids.json, refreshed at most every 10 minutes).
  interface RaidsDoc { nodes: { id: string; login: string; display_name?: string }[]; edges: { from: string; to: string; raids: number; viewers?: number; last_at?: string }[] }
  let raidsDoc: RaidsDoc | null = null, raidsAt = 0;
  async function raidsData() {
    if (Date.now() - raidsAt > 600_000) {
      raidsAt = Date.now();
      raidsDoc = await fetch(`${API}raids.json`).then((r) => (r.ok ? (r.json() as Promise<RaidsDoc>) : null)).catch(() => null);
    }
    return raidsDoc;
  }
  const evTime = new Intl.DateTimeFormat('en', { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const who = (s: { display_name?: string; login: string }) => s.display_name || s.login;
  async function events(n: number): Promise<string[]> {
    const ev: [number, string, string][] = [];
    for (const s of all) {
      if (s?.status === 'online' && s.started_at) ev.push([Date.parse(s.started_at), `${who(s)} went live${s.title ? `: ${s.title}` : ''}`, 'ok']);
      if (s?.status === 'prelive' && s.prelive_since) ev.push([Date.parse(s.prelive_since), `${who(s)} is getting ready`, '']);
    }
    const r = await raidsData();
    const byId = new Map(r?.nodes.map((x) => [x.id, x]) ?? []);
    for (const e of r?.edges ?? []) {
      const a = byId.get(e.from), b = byId.get(e.to);
      if (a && b && e.last_at) ev.push([Date.parse(e.last_at), `${who(a)} raided ${who(b)}${e.viewers ? ` with ${e.viewers} viewers` : ''}`, '']);
    }
    return ev.filter(([t]) => t <= Date.now()).sort((a, b) => a[0] - b[0]).slice(-n)
      .map(([t, text, cls]) => `<p class="out ${cls}">${esc(evTime.format(new Date(t)).replace(',', ''))}  ${esc(text)}</p>`);
  }

  // ---- the terminal is a shell: type commands (help) ----
  const form = document.getElementById('term-in') as HTMLFormElement | null;
  const cmdIn = document.getElementById('term-cmd') as HTMLInputElement | null;
  const termSay = document.getElementById('term-say');
  const typed: string[] = [];
  let hpos = 0, idleBack = 0;
  const out = (l: string, cls = '') => `<p class="out ${cls}">${esc(l)}</p>`;
  const sayOut = (ls: string[]) => { if (termSay) termSay.textContent = ls.map((l) => l.replace(/<[^>]+>/g, '')).join('\n'); };
  const streamers = () => all;
  const rosterLogins = () => [...new Set([...app.querySelectorAll<HTMLElement>('li[data-login]')].map((li) => li.dataset.login!))];
  function find(q: string) {
    const k = q.trim().toLowerCase().replace(/^@/, '');
    if (!k) return undefined;
    const all = streamers();
    return all.find((s) => s.login.toLowerCase() === k) ?? all.find((s) => (s.display_name ?? '').toLowerCase() === k)
      ?? all.find((s) => s.login.toLowerCase().startsWith(k));
  }
  const pad = (s: string, n: number) => (s.length >= n ? `${s.slice(0, n - 1)} ` : s + ' '.repeat(n - s.length));
  const HELP: [string, string][] = [
    ['ls', "who's live, and who's getting ready"], ['top [n]', 'most hours streamed, last 30 days'],
    ['whois <name>', "a streamer's record"], ['open <name>', 'slide their server out of the rack'],
    ['page <name>', 'go to their stats page'], ['next', 'next streams on a proven schedule'],
    ['tail', 'recent events: went live, raids'], ['raids', 'raids, last 90 days'],
    ['stats', 'the community, last 30 days'], ['sort hours|name', 'sort the list below'],
    ['nmap, nxc, ffuf, …', 'replay a lab session'], ['clear, history', ''],
  ];
  const TOOLS = SESSIONS.flat().map(([cmd, o]) => [cmd.split(/\s+/)[0].replace(/\.py$/, ''), cmd, o] as const);
  const proven = (t?: { kept: number; total: number }) => !!t && t.kept >= 4 && t.kept / t.total >= 0.75;
  const fmtH = (h?: number) => `${Math.round((h ?? 0) * 10) / 10} h`;

  async function exec(line: string): Promise<string[]> {
    const [c0, ...args] = line.trim().split(/\s+/);
    const c = (c0 ?? '').toLowerCase(), arg = args.join(' ');
    switch (c) {
      case '': return [];
      case 'help': case '?': return [out('commands:'), ...HELP.map(([k, v]) => out(`  ${pad(k, 20)}${v}`))];
      case 'ls': case 'live': {
        const on = streamers().filter((s) => s.status === 'online').sort((a, b) => (b.viewers ?? 0) - (a.viewers ?? 0));
        const pre = streamers().filter((s) => s.status === 'prelive');
        if (!on.length && !pre.length) return [out('nobody is live right now. try: next')];
        return [...on.map((s) => out(`● ${pad(who(s), 20)}${pad(`${s.viewers ?? 0} viewers`, 13)}${s.title ?? ''}`, 'ok')),
          ...pre.map((s) => out(`◐ ${pad(who(s), 20)}getting ready`))];
      }
      case 'top': {
        const n = Math.min(20, Math.max(1, Number(args[0]) || 10));
        return streamers().filter((s) => s.hours_30d).sort((a, b) => (b.hours_30d ?? 0) - (a.hours_30d ?? 0)).slice(0, n)
          .map((s, i) => out(`${pad(String(i + 1), 4)}${pad(who(s), 22)}${fmtH(s.hours_30d)}`));
      }
      case 'whois': case 'finger': {
        const s = find(arg);
        return s ? json(s) : [out(`whois: ${arg || '<name>'}: no such streamer on the list`, 'bad')];
      }
      case 'open': case 'ssh': case 'console': {
        const s = find(arg);
        if (!s) return [out(`open: ${arg || '<name>'}: no such streamer on the list`, 'bad')];
        // not in the rack: they join it at the top for this visit
        if (indexOf(s.login) < 0) pin(s.login);
        const i = indexOf(s.login);
        if (i < 0) return [out(`${who(s)} has no sled in the rack right now. try: page ${s.login}`)];
        setTimeout(() => { cmdIn?.blur(); con.open(i); }, 250);
        return [out(`sliding out ${who(s)}…`, 'ok')];
      }
      case 'page': case 'cd': case 'man': {
        const k = (find(arg)?.login ?? arg).toLowerCase();
        if (!k || !rosterLogins().includes(k)) return [out(`page: ${arg || '<name>'}: no such streamer on the list`, 'bad')];
        setTimeout(() => { location.href = `${pagePath}/${encodeURIComponent(k)}`; }, 250);
        return [out(`opening ${pagePath}/${k}`)];
      }
      case 'tail': case 'events': case 'log': {
        const ev = await events(10);
        return ev.length ? ev : [out('no events yet')];
      }
      case 'raids': {
        const r = await raidsData();
        if (!r?.edges.length) return [out('no raids recorded')];
        const byId = new Map(r.nodes.map((x) => [x.id, x]));
        return [...r.edges].sort((a, b) => Date.parse(b.last_at ?? '') - Date.parse(a.last_at ?? '')).slice(0, 8).map((e) => {
          const a = byId.get(e.from), b = byId.get(e.to);
          return out(`${e.last_at ? evTime.format(new Date(e.last_at)).replace(',', '') : ''}  ${a ? who(a) : '?'} → ${b ? who(b) : '?'}${e.viewers ? `  (${e.viewers} viewers)` : ''}`);
        });
      }
      case 'stats': {
        const st = await fetch(`${API}stats.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { totals?: Record<string, number> } | null;
        const t = st?.totals;
        if (!t) return [out('stats: unavailable right now', 'bad')];
        return [out('last 30 days'), out(`  hours streamed   ${fmtH(t.hours_30d)}`), out(`  streams          ${t.streams_30d ?? 0}`),
          out(`  streamers live   ${t.active_streamers_30d ?? 0}`), out(`  hours, 7 days    ${fmtH(t.hours_7d)}`),
          `<p class="out">more: <a href="${esc(statsPath)}">${esc(statsPath)}</a></p>`];
      }
      case 'next': case 'schedule': case 'cal': {
        type Seg = { login: string; display_name?: string; start: string; title?: string; canceled?: boolean; track_record?: { kept: number; total: number } };
        const d = await fetch(`${API}schedule.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { segments?: Seg[] } | null;
        const now = Date.now(), live = new Set(streamers().filter((s) => s.status === 'online').map((s) => s.login.toLowerCase()));
        const segs = (d?.segments ?? []).filter((s) => proven(s.track_record) && !s.canceled && Date.parse(s.start) > now && Date.parse(s.start) - now < 7 * 864e5 && !live.has(s.login.toLowerCase()))
          .sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).slice(0, 5);
        if (!segs.length) return [out('nothing scheduled by anyone with a proven schedule in the next 7 days')];
        return segs.map((s) => out(`${evTime.format(new Date(s.start)).replace(',', '')}  ${pad(s.display_name || s.login, 20)}${s.title ?? ''}  (kept ${s.track_record!.kept}/${s.track_record!.total})`));
      }
      case 'sort': {
        const k = args[0] === 'name' ? 'name' : args[0] === 'hours' ? 'hours' : '';
        if (!k) return [out('usage: sort hours|name')];
        app.querySelector<HTMLButtonElement>(`#cols [data-sort="${k}"]`)?.click();
        return [out(`sorted by ${k}`)];
      }
      case 'clear': case 'cls': lines = []; return [];
      case 'history': return typed.map((h, i) => out(`${pad(String(i + 1), 5)}${h}`));
      case 'whoami': return [out('guest')];
      case 'pwd': return [out('/home/guest/infosec-streams')];
      case 'date': return [out(new Date().toString())];
      case 'echo': return [out(arg)];
      case 'uname': return [out('InfoSec Streams (Astro on GitHub Pages; status from StreamStatus)')];
      case 'sudo': return [out('guest is not in the sudoers file. This incident will be reported.', 'bad')];
      case 'exit': case 'logout': setTimeout(() => cmdIn?.blur(), 0); return [out('logout')];
      default: {
        const tool = TOOLS.find(([t]) => t.toLowerCase() === c.replace(/\.py$/, ''));
        if (tool) return tool[2].map((l) => out(l, tone(l)));
        return [out(`${c}: command not found (try help)`, 'bad')];
      }
    }
  }
  const statsPath = (pagePath.replace(/streamer$/, '') || '/') + 'stats';
  function enter() {
    if (interactive) return;
    interactive = true;
    clearTimeout(resume); clearTimeout(idleBack);
    job++;                                    // stops the idle session mid-line
    select(-1);
    lines = [out("guest@infosecstreams. type help for commands.", 'ok')];
    term.classList.add('live');
    draw();
  }
  function leave() {
    clearTimeout(idleBack);
    idleBack = window.setTimeout(() => {
      if (document.activeElement === cmdIn) return;
      interactive = false; term.classList.remove('live'); lines = []; void session();
    }, 30_000);
  }
  cmdIn?.addEventListener('focus', enter);
  cmdIn?.addEventListener('blur', leave);
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!cmdIn) return;
    const line = cmdIn.value; cmdIn.value = '';
    if (line.trim()) { typed.push(line.trim()); hpos = typed.length; }
    lines.push(`<p class="cmd">${PS}${esc(line)}</p>`);
    draw();
    const res = await exec(line);
    lines.push(...res); draw(); sayOut(res);
  });
  cmdIn?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      hpos = Math.max(0, Math.min(typed.length, hpos + (e.key === 'ArrowUp' ? -1 : 1)));
      cmdIn.value = typed[hpos] ?? '';
    } else if (e.key === 'Tab') {
      // complete a command, or a streamer's name after one
      const parts = cmdIn.value.split(/\s+/);
      const last = (parts.at(-1) ?? '').toLowerCase();
      if (!last && parts.length < 2) return;
      e.preventDefault();
      const pool = parts.length < 2 ? ['help', 'ls', 'top', 'whois', 'open', 'page', 'next', 'tail', 'raids', 'stats', 'sort', 'clear', 'history']
        : streamers().map((s) => s.login);
      const hits = pool.filter((p) => p.toLowerCase().startsWith(last));
      if (hits.length === 1) { parts[parts.length - 1] = hits[0]; cmdIn.value = parts.join(' ') + ' '; }
      else if (hits.length > 1) { lines.push(out(hits.slice(0, 24).join('  '))); draw(); }
    } else if (e.key === 'Escape') cmdIn.blur();
  });
  // Click anywhere on the terminal to type; "/" from anywhere on the page.
  document.querySelector('.term')?.addEventListener('click', (e) => { if (!(e.target as Element).closest('a')) cmdIn?.focus(); });
  addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable || con.busy) return;
    e.preventDefault(); cmdIn?.focus();
  });

  // ---- Rive (low-level) ----
  // Artboards: 'Rack' (the cabinet), one instance of a chassis artboard per
  // slot, and 'RackFx' over them (hole, scan line, selection).
  let rt: RvRuntime | null = null, file: RvFile | null = null, ab: RvArtboard | null = null, sm: RvSM | null = null, renderer: RvRenderer | null = null;
  let fx: RvArtboard | null = null, fxSm: RvSM | null = null, mat: RvMat | null = null;
  interface Inst { ab: RvArtboard; on?: RvNode; pre?: RvNode; mi: RvNode[] }
  let inst: Inst[] = [];
  const FX: Record<string, RvNode> = {};
  const FX_NAMES = ['sel', 'sT', 'sB', 'sL', 'sR', 'k0', 'k1', 'k2', 'k3', 'scan', 'holeG', 'hole', 'holeEdge'];
  const R = (n: string, x: number, y: number, w: number, h: number) => { const k = FX[n]; k.x = x; k.y = y; k.scaleX = w; k.scaleY = h; };
  function buildInstances() {
    if (!file) return;
    for (const x of inst) x.ab.delete?.();
    inst = slots.map((sl) => {
      const a = file!.artboardByName(sl.type);
      const live = sl.type !== 'blank' && sl.type !== 'more';
      return { ab: a, on: live ? a.node('on') : undefined, pre: live ? a.node('pre') : undefined, mi: live ? [...Array(10).keys()].map((k) => a.node(`mi${k}`)) : [] };
    });
  }
  // The selection bracket, around a w x h box (its origin is the box's corner).
  function selBox(w: number, h: number) {
    R('sT', -3, -3, w + 6, 1); R('sB', -3, h + 2, w + 6, 1); R('sL', -3, -3, 1, h + 6); R('sR', w + 2, -3, 1, h + 6);
    R('k0', -4.5, -4.5, 3, 3); R('k1', w + 1.5, -4.5, 3, 3); R('k2', -4.5, h + 1.5, 3, 3); R('k3', w + 1.5, h + 1.5, 3, 3);
  }
  // The slot a chassis left while it is out as the console: empty, in the
  // canvas and on the static rack.
  function paintHole() {
    if (fx) {
      FX.holeG.scaleX = FX.holeG.scaleY = slot >= 0 ? 1 : 0;
      if (slot >= 0) { const r = rects[slot]; R('holeEdge', r.x, r.y, r.w, r.h); R('hole', r.x + 1, r.y + 1, r.w - 2, r.h - 2); }
    }
    paintSvg();
  }
  // Frames are drawn only while something changes: a pointer move, new data, a
  // glide still settling, or the scan sweep. Otherwise the page is idle.
  let pending = false;
  function kick() { if (rt && !pending) { pending = true; prev = 0; rt.requestAnimationFrame(loop); } }
  const cur = { x: 0, y: 0, w: 0, h: 0, s: 0 };

  // Name plates (and the hours beside the meter) are HTML over the rack, so
  // they stay crisp and real text. One pair per slot, rebuilt with the layout.
  const namesEl = box.querySelector<HTMLElement>('.rack-names')!;
  let plates: { n: HTMLElement; h?: HTMLElement }[] = [];
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  function buildPlates() {
    namesEl.textContent = '';
    plates = rects.map((r, i) => {
      const at = (cls: string, x: number, w: number) => {
        const el = document.createElement('span');
        el.className = cls; el.dir = 'auto';
        Object.assign(el.style, { left: pct(r.x + x, geo.width), top: pct(r.y, geo.height), width: pct(w, geo.width), height: pct(geo.band, geo.height) });
        namesEl.appendChild(el);
        return el;
      };
      const t = slots[i].type;
      if (t === 'blank') return { n: document.createElement('span') };
      return { n: at('n', geo.name[0], geo.name[1]), h: t === 'more' ? undefined : at('h', geo.hours[0], geo.hours[1]) };
    });
    paintNames();
  }
  const hoursText = (h?: number) => (!h ? '' : `${h >= 10 ? Math.round(h) : Math.round(h * 10) / 10}h`);
  function paintNames() {
    plates.forEach((p, i) => {
      const sl = slots[i], s = i === slot ? undefined : list[i];
      const name = sl?.type === 'more' ? f('moreLive', { n: sl.more ?? 0 }) : s ? s.display_name || s.login : '';
      if (p.n.textContent !== name) p.n.textContent = name;
      const cls = `n ${sl?.type === 'more' || s?.status === 'online' ? 'on' : s?.status === 'prelive' ? 'pre' : ''}`;
      if (p.n.className !== cls) p.n.className = cls;
      if (p.h) { const h = s ? hoursText(s.hours_30d) : ''; if (p.h.textContent !== h) p.h.textContent = h; }
    });
  }
  const lit = (s?: Streamer) => (s?.hours_30d ? Math.max(1, Math.round((s.hours_30d / maxH) * 10)) : 0);
  // Before the runtime loads (or without it), the static SVG rack shows the
  // same chassis, LEDs and meters: <use> of each chassis symbol.
  function paintSvg() {
    paintNames();
    const g = box.querySelector('svg #r-slots');
    if (!g) return;
    const [lx, ly] = geo.led, [sx, sy, sw, sh, sg] = geo.seg;
    g.innerHTML = slots.map((sl, i) => {
      const r = rects[i];
      if (i === slot) return `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="#050608" stroke="#2a2d31"/>`;
      const s = list[i];
      let out = `<use href="#c-${sl.type}" x="${r.x}" y="${r.y}"/>`;
      if (s?.status === 'online') out += `<circle cx="${r.x + lx}" cy="${r.y + ly}" r="6" fill="#00d892" fill-opacity="0.235"/><circle cx="${r.x + lx}" cy="${r.y + ly}" r="2.5" fill="#00d892"/>`;
      if (s?.status === 'prelive') out += `<circle cx="${r.x + lx}" cy="${r.y + ly}" r="2.5" fill="#f5b83d"/>`;
      for (let k = 0; k < lit(s); k++) out += `<rect x="${r.x + sx + k * (sw + sg)}" y="${r.y + sy}" width="${sw}" height="${sh}" fill="#00d892" fill-opacity="0.51"/>`;
      return out;
    }).join('');
  }
  function paintNodes() {
    paintSvg();
    if (!ab) return;
    inst.forEach((n, i) => {
      const s = list[i];
      if (!n.on || !n.pre) return;
      n.on.scaleX = n.on.scaleY = s?.status === 'online' ? 1 : 0;
      n.pre.scaleX = n.pre.scaleY = s?.status === 'prelive' ? 1 : 0;
      const k = lit(s);
      n.mi.forEach((m, j) => { m.scaleX = m.scaleY = j < k ? 1 : 0; });
    });
  }

  let visible = true;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) kick(); }).observe(box);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });
  let prev = 0, lastDraw = 0, cost = 0, frames = 0, lean = false;
  // Ambient (scan sweep, live LEDs breathing) at ~30 fps while the rack is on
  // screen; full rate while the selection or the console is still moving. Nothing
  // at all while it is off screen, the tab is hidden, or motion is reduced.
  function loop(t: number) {
    pending = false;
    if (!rt || !ab || !renderer) return;
    if (!visible || document.hidden) return;   // kick() restarts it
    const tgt = sel >= 0 ? rects[sel] : null;
    const moving = Math.abs(cur.s - (tgt ? 1 : 0)) > 0.002
      || (!!tgt && (Math.abs(cur.x - tgt.x) > 0.1 || Math.abs(cur.y - tgt.y) > 0.1 || Math.abs(cur.h - tgt.h) > 0.1));
    // behind an open console the rack holds still
    const ambient = !reduce.matches && !lean && !con.busy;
    if (moving || t - lastDraw >= 33 || !lastDraw) {
      const t0 = performance.now();
      const dt = prev ? Math.min(0.05, (t - prev) / 1000) : 0; prev = t; lastDraw = t;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
      if (w && h) {
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        // the selection glides to its chassis, growing or shrinking to its height
        const k = 1 - Math.exp(-dt / 0.07);
        if (tgt) {
          const j = cur.s > 0.02 ? k : 1;
          cur.x += (tgt.x - cur.x) * j; cur.y += (tgt.y - cur.y) * j; cur.w += (tgt.w - cur.w) * j; cur.h += (tgt.h - cur.h) * j;
        }
        cur.s += ((tgt ? 1 : 0) - cur.s) * k;
        FX.sel.x = cur.x; FX.sel.y = cur.y; FX.sel.scaleX = FX.sel.scaleY = cur.s < 0.02 ? 0 : 1;
        selBox(cur.w, cur.h);
        FX.scan.scaleY = ambient ? 1 : 0;
        const pulse = ambient ? 0.88 + 0.14 * Math.sin(t / 420) : 1;
        if (ambient) {
          sm!.advance(dt); fxSm!.advance(dt);
          inst.forEach((n, i) => { if (n.on && list[i]?.status === 'online') n.on.scaleX = n.on.scaleY = pulse; });
        }
        ab.advance(dt); fx!.advance(dt);
        renderer.clear(); renderer.save();
        renderer.align(rt.Fit.contain, rt.Alignment.center, { minX: 0, minY: 0, maxX: w, maxY: h }, ab.bounds);
        ab.draw(renderer);
        // each chassis at its slot (the one out as the console leaves its hole)
        const rd = renderer, m = mat!;
        inst.forEach((n, i) => {
          if (i === slot) return;
          n.ab.advance(0);
          rd.save();
          m.xx = 1; m.xy = 0; m.yx = 0; m.yy = 1; m.tx = rects[i].x; m.ty = rects[i].y;
          rd.transform(m); n.ab.draw(rd); rd.restore();
        });
        fx!.draw(renderer);
        renderer.restore(); renderer.flush();
        if (!box.classList.contains('rive-on')) box.classList.add('rive-on');
      }
      // Keep it snappy on slow machines: a frame over ~16 ms on average drops
      // the ambient motion (frames only on interaction); over ~45 ms the
      // static rack takes over again.
      cost = cost ? cost * 0.8 + (performance.now() - t0) * 0.2 : performance.now() - t0;
      if (!force && ++frames > 8 && cost > 45) {
        box.classList.remove('rive-on'); rt = null; con.detach();
        return;
      }
      if (!force && frames > 8 && cost > 16) lean = true;
    }
    rt.resolveAnimationFrame?.();
    if (ambient || moving) { pending = true; rt.requestAnimationFrame(loop); }
  }

  function loadScript(src: string) {
    return new Promise<void>((res, rej) => {
      if ((window as unknown as { rive?: RiveGlobal }).rive) return res();
      const s = document.createElement('script'); s.src = src; s.async = true;
      s.onload = () => res(); s.onerror = () => rej(new Error('rive.js failed'));
      document.head.appendChild(s);
    });
  }
  // A software WebGL renderer (no GPU) would make every frame a long task: keep
  // the static rack there and skip the download.
  function softwareGL() {
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const r = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(r);
    } catch { return true; }
  }
  const force = new URLSearchParams(location.search).has('rive');
  let booting = false;
  let readyNow: () => void = () => {};
  const riveReady = new Promise<void>((r) => { readyNow = r; });
  async function boot() {
    if (booting) return; booting = true;
    // ?rive forces the runtime on (review and testing on machines without a GPU).
    if (!force && softwareGL()) return readyNow();
    try {
      const [jsUrl, wasmUrl, rivUrl] = JSON.parse(hero.dataset.rive!) as string[];
      const bytes = fetch(rivUrl).then((r) => r.arrayBuffer());
      await loadScript(jsUrl);
      const rive = (window as unknown as { rive: RiveGlobal }).rive;
      rive.RuntimeLoader.setWasmUrl(wasmUrl);
      rt = await new Promise<RvRuntime>((res) => rive.RuntimeLoader.getInstance(res));
      const rf = await rt.load(new Uint8Array(await bytes));
      file = rf;
      ab = rf.artboardByName('Rack');
      sm = new rt.StateMachineInstance(ab.stateMachineByName('Rack'), ab);
      fx = rf.artboardByName('RackFx');
      fxSm = new rt.StateMachineInstance(fx.stateMachineByName('Fx'), fx);
      for (const n of FX_NAMES) FX[n] = fx.node(n);
      mat = new rt.Mat2D();
      buildInstances(); paintNodes(); paintHole();
      con.attach(rt, rf);
      renderer = rt.makeRenderer(canvas, false);
      kick();
    } catch (e) {
      console.warn('Rive did not load; the static rack stays.', e);
    }
    readyNow();
  }
  // The runtime (~150 KB JS + ~1 MB WASM, gzipped; cached across deploys)
  // loads once the page has settled on a fast connection and a capable device,
  // or as soon as the visitor reaches for the rack (pointer over it, focus,
  // touch). Never when the browser asks to save data or the connection is slow:
  // the static rack and the CSS console do the same job there.
  const net = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  const lite = !force && (!!net?.saveData || /(^|-)2g|3g/.test(net?.effectiveType ?? ''));
  const weak = ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) < 4 || (navigator.hardwareConcurrency || 8) < 4;
  const go = () => { if (!lite) void boot(); };
  if (lite) readyNow();
  else {
    for (const ev of ['pointerenter', 'focus', 'touchstart'] as const) box.addEventListener(ev, go, { passive: true, once: true });
    if (!weak) {
      const settled = () => setTimeout(() => ('requestIdleCallback' in window ? requestIdleCallback(go, { timeout: 1500 }) : go()), 1200);
      if (document.readyState === 'complete') settled(); else addEventListener('load', settled, { once: true });
    }
  }
}
export {};
