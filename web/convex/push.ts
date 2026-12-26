import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { putReminders, remindersOf, type Reminders } from "./reminders";

// Powiadomienia: zapis subskrypcji telefonu i pomocnicze funkcje dla pushNode.ts (wysyłka co 5 minut).
async function keyOf(ctx: any, token: string): Promise<string | null> {
  if (!/^[0-9a-f]{48}$/.test(token)) return null;
  const s = await ctx.db.query("sessions").withIndex("by_token", (q: any) => q.eq("token", token)).unique();
  return s ? s.key : null;
}

export const keyFor = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => await keyOf(ctx, token),
});

// Klucz publiczny VAPID (prywatny nigdy nie wychodzi z serwera).
export const vapidPublic = query({
  args: {},
  handler: async (ctx) => {
    const c = await ctx.db.query("config").withIndex("by_name", (q) => q.eq("name", "vapidPublic")).unique();
    return c ? c.value : null;
  },
});
export const getConfig = internalQuery({
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    const c = await ctx.db.query("config").withIndex("by_name", (q) => q.eq("name", name)).unique();
    return c ? c.value : null;
  },
});
export const setConfigOnce = internalMutation({
  args: { name: v.string(), value: v.string() },
  handler: async (ctx, { name, value }) => {
    const c = await ctx.db.query("config").withIndex("by_name", (q) => q.eq("name", name)).unique();
    if (!c) await ctx.db.insert("config", { name, value });
  },
});

export const status = query({
  args: { token: v.string(), endpoint: v.string() },
  handler: async (ctx, { token, endpoint }) => {
    const key = await keyOf(ctx, token);
    if (!key) return false;
    const s = await ctx.db.query("pushSubs").withIndex("by_endpoint", (q) => q.eq("endpoint", endpoint)).first();
    return !!s && s.key === key;
  },
});

export const subscribe = mutation({
  args: { token: v.string(), endpoint: v.string(), p256dh: v.string(), auth: v.string() },
  handler: async (ctx, { token, endpoint, p256dh, auth }) => {
    const key = await keyOf(ctx, token);
    if (!key) return { ok: false, status: 401 };
    if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || p256dh.length > 200 || auth.length > 100) return { ok: false, status: 400 };
    const old = await ctx.db.query("pushSubs").withIndex("by_endpoint", (q) => q.eq("endpoint", endpoint)).collect();
    for (const o of old) await ctx.db.delete(o._id);
    const mine = await ctx.db.query("pushSubs").withIndex("by_key", (q) => q.eq("key", key)).collect();
    if (mine.length >= 10) await ctx.db.delete(mine[0]._id);
    await ctx.db.insert("pushSubs", { key, endpoint, p256dh, auth, created: Date.now() });
    return { ok: true, status: 200 };
  },
});

export const unsubscribe = mutation({
  args: { token: v.string(), endpoint: v.string() },
  handler: async (ctx, { token, endpoint }) => {
    const key = await keyOf(ctx, token);
    if (!key) return { ok: false, status: 401 };
    const old = await ctx.db.query("pushSubs").withIndex("by_endpoint", (q) => q.eq("endpoint", endpoint)).collect();
    for (const o of old) if (o.key === key) await ctx.db.delete(o._id);
    return { ok: true, status: 200 };
  },
});

// Dla wysyłki: wszystkie subskrypcje z danymi profili.
export const plan = internalQuery({
  args: {},
  handler: async (ctx) => {
    const subs = await ctx.db.query("pushSubs").collect();
    const keys = [...new Set(subs.map((s) => s.key))];
    const out = [];
    for (const key of keys) {
      const r = await ctx.db.query("reminders").withIndex("by_key", (q) => q.eq("key", key)).unique();
      // profil sprzed tabeli reminders: pierwszy raz z pełnych wpisów, tick zaraz uzupełni kopię (fillReminders)
      const rem = r
        ? (JSON.parse(r.json) as Reminders)
        : remindersOf((await ctx.db.query("data").withIndex("by_key", (q) => q.eq("key", key)).unique())?.data);
      out.push({
        key,
        missing: !r,
        subs: subs.filter((s) => s.key === key).map((s) => ({ endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth })),
        ...rem,
      });
    }
    return out;
  },
});
export const fillReminders = internalMutation({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const d = await ctx.db.query("data").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (d) await putReminders(ctx, key, d.data);
  },
});
export const sentAlready = internalQuery({
  args: { key: v.string(), items: v.array(v.string()) },
  handler: async (ctx, { key, items }) => {
    const done: string[] = [];
    for (const item of items) {
      const s = await ctx.db.query("pushSent").withIndex("by_key_item", (q) => q.eq("key", key).eq("item", item)).first();
      if (s) done.push(item);
    }
    return done;
  },
});
export const markSent = internalMutation({
  args: { key: v.string(), item: v.string() },
  handler: async (ctx, { key, item }) => {
    await ctx.db.insert("pushSent", { key, item, at: Date.now() });
    // sprzątanie starszych niż 3 dni
    const old = await ctx.db.query("pushSent").withIndex("by_key_item", (q) => q.eq("key", key)).collect();
    const lim = Date.now() - 3 * 864e5;
    for (const o of old) if (o.at < lim) await ctx.db.delete(o._id);
  },
});
export const dropSub = internalMutation({
  args: { endpoint: v.string() },
  handler: async (ctx, { endpoint }) => {
    const old = await ctx.db.query("pushSubs").withIndex("by_endpoint", (q) => q.eq("endpoint", endpoint)).collect();
    for (const o of old) await ctx.db.delete(o._id);
  },
});

// Ceny (Kamil 2026-12-15): serwer sam odświeża obserwowane produkty i daje znać o nowej najniższej cenie / sklepie.
const PRICE_EVERY = 20 * 3600e3; // raz dziennie (Kamil 2026-12-15: codziennie o 10:00)
export const stalePrices = internalQuery({
  args: { max: v.number(), before: v.optional(v.number()) },
  handler: async (ctx, { max, before }) => {
    const docs = await ctx.db.query("data").collect();
    const now = Date.now();
    const out: { key: string; id: string; name: string; k: string; chk: number }[] = [];
    for (const d of docs) {
      const P = (d.data as any)?.prices;
      if (!Array.isArray(P)) continue;
      for (const p of P)
        if (p && !p.bought && typeof p.k === "string" && p.k && typeof p.name === "string" && (+p.chk || 0) <= (before ?? now - PRICE_EVERY))
          out.push({ key: d.key, id: String(p.id), name: p.name.slice(0, 160), k: p.k, chk: +p.chk || 0 });
    }
    return out.sort((a, b) => a.chk - b.chk).slice(0, max);
  },
});
export const subsFor = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, { key }) =>
    (await ctx.db.query("pushSubs").withIndex("by_key", (q) => q.eq("key", key)).collect()).map((s) => ({ endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth })),
});
// Zapisuje nowe oferty (kilka produktów jednego profilu jednym zapisem, bo każdy zapis przepisuje wszystkie wpisy)
// i zwraca dla każdego poprzednią najtańszą (do porównania); null = produktu już nie ma.
export const setPrices = internalMutation({
  args: { key: v.string(), items: v.array(v.object({ id: v.string(), offers: v.optional(v.array(v.any())) })) },
  handler: async (ctx, { key, items }) => {
    const d = await ctx.db.query("data").withIndex("by_key", (q) => q.eq("key", key)).unique();
    const data = (d?.data || {}) as any;
    const next = Array.isArray(data.prices) ? [...data.prices] : [];
    let gifts: any[] | null = Array.isArray(data.gifts) ? data.gifts : null;
    const tot = (o: any) => (+o.p || 0) + (+o.d || 0);
    const best = (L: any[]) => (Array.isArray(L) ? [...L].sort((a, b) => tot(a) - tot(b))[0] : null) || null;
    const day = new Date().toLocaleDateString("sv", { timeZone: "Europe/Warsaw" });
    const out: ({ old: { s: string; t: number } | null; name: string } | null)[] = [];
    const cps: { id: string; cp: any }[] = [];
    for (const { id, offers } of items) {
      const i = next.findIndex((p: any) => p && String(p.id) === id);
      if (!d || i < 0) { out.push(null); continue; }
      const old = best(next[i].offers);
      const p = { ...next[i], chk: Date.now(), ...(offers && offers.length ? { offers: offers.slice(0, 10) } : {}) };
      // historia najniższej ceny, jeden wpis na dzień (do „Taniej niż zwykle”)
      const nb = best(p.offers);
      if (nb) {
        const h = (Array.isArray(p.h) ? p.h : []).filter((e: any) => Array.isArray(e) && e[0] !== day);
        p.h = [...h, [day, Math.round(tot(nb) * 100) / 100]].slice(-60);
        // Kamil 2026-12-19: prezenty połączone z tym produktem (pid) dostają nową najniższą cenę (Prezenty i Daty)
        const val = Math.round(tot(nb) * 100) / 100;
        if (gifts) gifts = gifts.map((g: any) => (g && String(g.pid || "") === id && !g.given && +g.price !== val ? { ...g, price: val } : g));
        cps.push({ id, cp: { n: String(p.name || "").slice(0, 200), img: String(p.img || "").slice(0, 600), s: String(nb.s || "").slice(0, 80), p: +nb.p || 0, ...(nb.d != null ? { d: +nb.d } : {}), u: /^https?:\/\//.test(String(nb.u || "")) ? String(nb.u).slice(0, 1000) : "" } });
      }
      next[i] = p;
      out.push({ old: old ? { s: String(old.s || ""), t: tot(old) } : null, name: String(p.name || "") });
    }
    if (d && out.some((x) => x)) await ctx.db.patch(d._id, { data: { ...data, prices: next, ...(gifts ? { gifts } : {}) }, updated: Date.now() });
    // Kamil 2026-12-20: pozycje wspólnych list zakupów połączone z tym produktem dostają nową najniższą cenę
    if (cps.length) {
      const ms = await ctx.db.query("listMembers").withIndex("by_key", (q) => q.eq("key", key)).collect();
      for (const m of ms) {
        const l = await ctx.db.get(m.lid);
        const cpOf = (x: { pid?: string; pk?: string }) => (x.pk === key ? cps.find((c) => c.id === x.pid)?.cp : undefined);
        if (!l || !l.items.some((x) => cpOf(x))) continue;
        await ctx.db.patch(l._id, { items: l.items.map((x) => { const cp = cpOf(x); return cp ? { ...x, cp } : x; }), updated: Date.now() });
      }
    }
    return out;
  },
});
export const setConfig = internalMutation({
  args: { name: v.string(), value: v.string() },
  handler: async (ctx, { name, value }) => {
    const c = await ctx.db.query("config").withIndex("by_name", (q) => q.eq("name", name)).unique();
    if (c) await ctx.db.patch(c._id, { value });
    else await ctx.db.insert("config", { name, value });
  },
});

// Darmowe gry (Kamil 2026-12-17): kto chce powiadomień o nowych darmowych grach (lista profili w config freeKeys).
async function freeList(ctx: any): Promise<string[]> {
  const c = await ctx.db.query("config").withIndex("by_name", (q: any) => q.eq("name", "freeKeys")).unique();
  try {
    const l = c ? JSON.parse(c.value) : [];
    return Array.isArray(l) ? l.filter((x: unknown) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
export const freeWatching = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const key = await keyOf(ctx, token);
    return !!key && (await freeList(ctx)).includes(key);
  },
});
export const freeWatch = mutation({
  args: { token: v.string(), on: v.boolean() },
  handler: async (ctx, { token, on }) => {
    const key = await keyOf(ctx, token);
    if (!key) return { ok: false, status: 401 };
    const l = (await freeList(ctx)).filter((k) => k !== key);
    if (on) l.push(key);
    const value = JSON.stringify(l.slice(-50));
    const c = await ctx.db.query("config").withIndex("by_name", (q) => q.eq("name", "freeKeys")).unique();
    if (c) await ctx.db.patch(c._id, { value });
    else await ctx.db.insert("config", { name: "freeKeys", value });
    return { ok: true, status: 200 };
  },
});
export const freeKeys = internalQuery({
  args: {},
  handler: async (ctx) => await freeList(ctx),
});

// Gry, promocje (Kamil 2026-12-17: „czemu nie dostałem powiadomienia o tych zniżkach”):
// gry z „Chcę kupić” (Steam) u profili z włączonymi powiadomieniami.
export const gameWatch = internalQuery({
  args: {},
  handler: async (ctx) => {
    const subs = await ctx.db.query("pushSubs").collect();
    const keys = [...new Set(subs.map((s) => s.key))];
    const out: { key: string; games: { id: string; title: string; sid: number }[] }[] = [];
    for (const key of keys) {
      const d = await ctx.db.query("data").withIndex("by_key", (q) => q.eq("key", key)).unique();
      const G = Array.isArray((d?.data as any)?.games) ? (d!.data as any).games : [];
      const games: { id: string; title: string; sid: number }[] = G.filter((g: any) => g && g.buy && !g.done && (!g.launcher || g.launcher === "Steam"))
        .map((g: any): { id: string; title: string; sid: number } => {
          const m = /store\.steampowered\.com\/app\/(\d+)/.exec(String(g.price?.steam?.url || ""));
          return { id: String(g.id), title: String(g.title || "").slice(0, 80), sid: +g.sid || (m ? +m[1] : 0) };
        })
        .filter((g: { sid: number }) => g.sid > 0)
        .slice(0, 40);
      if (games.length) out.push({ key: String(key), games });
    }
    return out;
  },
});

// Fortnite (Kamil 2026-12-18): obserwowane przedmioty ze sklepu Fortnite (data.fortnite) u wszystkich profili.
export const fnWatch = internalQuery({
  args: {},
  handler: async (ctx) => {
    const docs = await ctx.db.query("data").collect();
    const out: { key: string; items: { id: string; fid: string; name: string }[] }[] = [];
    for (const d of docs) {
      const F = (d.data as any)?.fortnite;
      if (!Array.isArray(F)) continue;
      const items = F.filter((f: any) => f && typeof f.fid === "string" && f.fid).map((f: any) => ({ id: String(f.id), fid: String(f.fid).toLowerCase(), name: String(f.name || "").slice(0, 80) }));
      if (items.length) out.push({ key: d.key, items });
    }
    return out;
  },
});
// Zapisuje wynik sprawdzenia: przedmioty w sklepie dostają shop {day,p,out} i last = dziś; reszta traci shop.
export const fnSet = internalMutation({
  args: { key: v.string(), day: v.string(), hits: v.any() },
  handler: async (ctx, { key, day, hits }) => {
    const d = await ctx.db.query("data").withIndex("by_key", (q) => q.eq("key", key)).unique();
    const data = (d?.data || {}) as any;
    if (!d || !Array.isArray(data.fortnite)) return;
    const H = (hits || {}) as Record<string, { p: number; r: number; out: string }>;
    const next = data.fortnite.map((f: any) => {
      if (!f || typeof f.fid !== "string") return f;
      const h = H[f.fid.toLowerCase()];
      const g = { ...f, chk: day };
      if (h) return { ...g, shop: { day, p: +h.p || 0, r: +h.r || 0, out: String(h.out || "") }, last: day > String(f.last || "") ? day : f.last };
      delete g.shop;
      return g;
    });
    await ctx.db.patch(d._id, { data: { ...data, fortnite: next }, updated: Date.now() });
  },
});
