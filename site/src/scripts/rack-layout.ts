// Which streamer goes in which chassis of the hero rack (hero.ts draws it).
//
// Whoever is live comes first: anyone pinned (a shared ?s= link, or `open`
// in the terminal for someone not in the rack), then online, then getting
// ready, each by 30-day hours. The rest of the rack is filler: streamers with
// any hours in the last 30 days, in an order drawn once per page load. Space
// left over gets blank panels.
//
// Chassis size is decoration: each login hashes to a preferred type, so a
// streamer always gets the same box. When the live streamers' boxes don't
// fit, the biggest shrink to 1U first; when even 1U each doesn't fit, the
// last unit becomes a "+N more live" plate.

export type Chassis = 'pizza' | 'pizzab' | 'storage' | 'gpu' | 'tower' | 'blank' | 'more';
export const UNITS: Record<Chassis, number> = { pizza: 1, pizzab: 1, storage: 2, gpu: 3, tower: 4, blank: 1, more: 1 };
export const CHASSIS = Object.keys(UNITS) as Chassis[];

export interface Rackable { login: string; status: 'online' | 'prelive' | 'offline'; hours_30d?: number }
/** One chassis in the rack. `at` is its first unit, counted from the top (0). */
export interface Slot<T> { s?: T; type: Chassis; u: number; at: number; more?: number }

const key = (l: string) => l.toLowerCase();
function hash(s: string) {
  let h = 2166136261;
  for (const c of key(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
/** The chassis a login gets when there is room: about 55% 1U, 25% 2U, 12% 3U, 8% 4U. */
export function preferred(login: string): Chassis {
  const r = hash(login) % 100;
  return r < 28 ? 'pizza' : r < 55 ? 'pizzab' : r < 80 ? 'storage' : r < 92 ? 'gpu' : 'tower';
}
/** Its 1U box, for when space is short. */
export const small = (login: string): Chassis => (hash(login) % 2 ? 'pizzab' : 'pizza');

const hours = (s: Rackable) => s.hours_30d ?? 0;

export function layoutRack<T extends Rackable>(all: T[], budget: number, rank: (login: string) => number, pinned: string[]): Slot<T>[] {
  const by = new Map(all.map((s) => [key(s.login), s]));
  const seen = new Set<string>();
  const once = (s: T | undefined): s is T => !!s && !seen.has(key(s.login)) && !!seen.add(key(s.login));
  const desc = (a: T, b: T) => hours(b) - hours(a);
  const live = [
    ...pinned.map((l) => by.get(key(l))),
    ...all.filter((s) => s.status === 'online').sort(desc),
    ...all.filter((s) => s.status === 'prelive').sort(desc),
  ].filter(once);

  const items: { s?: T; type: Chassis; more?: number }[] = [];
  if (live.length > budget) {
    for (const s of live.slice(0, budget - 1)) items.push({ s, type: small(s.login) });
    items.push({ type: 'more', more: live.length - (budget - 1) });
  } else {
    for (const s of live) items.push({ s, type: preferred(s.login) });
    let used = items.reduce((a, it) => a + UNITS[it.type], 0);
    while (used > budget) {
      // the biggest box shrinks first; among equals, the lowest in the rack
      let bi = -1;
      items.forEach((it, i) => { if (UNITS[it.type] > 1 && (bi < 0 || UNITS[it.type] >= UNITS[items[bi].type])) bi = i; });
      used -= UNITS[items[bi].type] - 1;
      items[bi].type = small(items[bi].s!.login);
    }
    const pool = all.filter((s) => hours(s) > 0 && !seen.has(key(s.login))).sort((a, b) => rank(a.login) - rank(b.login));
    for (const s of pool) {
      const room = budget - used;
      if (room <= 0) break;
      let t = preferred(s.login);
      if (UNITS[t] > room) t = small(s.login);
      items.push({ s, type: t }); used += UNITS[t];
    }
    while (used < budget) { items.push({ type: 'blank' }); used++; }
  }
  let at = 0;
  return items.map((it) => { const sl: Slot<T> = { ...it, u: UNITS[it.type], at }; at += sl.u; return sl; });
}

/** Changes only when who is live or getting ready changes, someone is pinned,
 * or the status data comes back after a failed fetch (ok: whether it was
 * real; a failed one lists everyone offline without hours): when to lay the
 * rack out again. */
export function liveKey(all: Rackable[], pinned: string[], ok = true): string {
  const on = all.filter((s) => s.status !== 'offline').map((s) => `${key(s.login)}:${s.status}`).sort();
  return `${ok ? 1 : 0}|${pinned.map(key).join(',')}|${on.join(',')}`;
}
