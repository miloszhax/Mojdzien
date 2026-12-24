import { mutation, query } from "./_generated/server";
import { v } from "convex/values";

// Wspólne listy zakupów: twórca dodaje profile po nazwie, każdy członek widzi i zmienia listę na żywo.
async function keyOf(ctx: any, token: string): Promise<string | null> {
  if (!/^[0-9a-f]{48}$/.test(token)) return null;
  const s = await ctx.db.query("sessions").withIndex("by_token", (q: any) => q.eq("token", token)).unique();
  return s ? s.key : null;
}
const keyFor = (name: string) => name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
async function profile(ctx: any, key: string) {
  return await ctx.db.query("profiles").withIndex("by_key", (q: any) => q.eq("key", key)).unique();
}
async function members(ctx: any, lid: any) {
  return await ctx.db.query("listMembers").withIndex("by_lid", (q: any) => q.eq("lid", lid)).collect();
}
// Zwraca listę, gdy profil jest jej członkiem.
async function access(ctx: any, token: string, lid: string) {
  const key = await keyOf(ctx, token);
  if (!key) return { err: 401 as const };
  const id = ctx.db.normalizeId("lists", lid);
  const l = id && (await ctx.db.get(id));
  if (!l) return { err: 404 as const };
  const ms = await members(ctx, l._id);
  if (!ms.some((m: any) => m.key === key)) return { err: 403 as const };
  return { key, l, ms };
}
const clean = (t: string) => t.replace(/\s+/g, " ").trim().slice(0, 120);
const MAX_ITEMS = 300;

export const mine = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const key = await keyOf(ctx, token);
    if (!key) return null;
    const my = await ctx.db.query("listMembers").withIndex("by_key", (q) => q.eq("key", key)).collect();
    const out = [];
    for (const m of my) {
      const l = await ctx.db.get(m.lid);
      if (!l) continue;
      const names = [];
      for (const x of await members(ctx, l._id)) names.push((await profile(ctx, x.key))?.name || x.key);
      out.push({ id: l._id, name: l.name, owner: (await profile(ctx, l.owner))?.name || l.owner, mine: l.owner === key, members: names, items: l.items });
    }
    out.sort((a, b) => a.name.localeCompare(b.name, "pl"));
    return out;
  },
});

export const create = mutation({
  args: { token: v.string(), name: v.string() },
  handler: async (ctx, { token, name }) => {
    const key = await keyOf(ctx, token);
    if (!key) return { ok: false, status: 401, id: "" };
    const n = clean(name).slice(0, 40);
    if (!n) return { ok: false, status: 400, id: "" };
    const my = await ctx.db.query("listMembers").withIndex("by_key", (q) => q.eq("key", key)).collect();
    if (my.length >= 20) return { ok: false, status: 429, id: "" };
    const id = await ctx.db.insert("lists", { owner: key, name: n, items: [], updated: Date.now() });
    await ctx.db.insert("listMembers", { lid: id, key });
    return { ok: true, status: 200, id: id as string };
  },
});

export const invite = mutation({
  args: { token: v.string(), lid: v.string(), to: v.string() },
  handler: async (ctx, { token, lid, to }) => {
    const a = await access(ctx, token, lid);
    if ("err" in a) return { ok: false, status: a.err };
    const tk = keyFor(to).slice(0, 40);
    if (!tk) return { ok: false, status: 400 };
    if (!(await profile(ctx, tk))) return { ok: false, status: 404 };
    if (a.ms.some((m: any) => m.key === tk)) return { ok: true, status: 200 };
    if (a.ms.length >= 20) return { ok: false, status: 429 };
    await ctx.db.insert("listMembers", { lid: a.l._id, key: tk });
    return { ok: true, status: 200 };
  },
});

// Wyjście z listy; gdy wychodzi ostatnia osoba, lista znika.
export const leave = mutation({
  args: { token: v.string(), lid: v.string() },
  handler: async (ctx, { token, lid }) => {
    const a = await access(ctx, token, lid);
    if ("err" in a) return { ok: false, status: a.err };
    for (const m of a.ms) if (m.key === a.key) await ctx.db.delete(m._id);
    if (a.ms.length <= 1) await ctx.db.delete(a.l._id);
    return { ok: true, status: 200 };
  },
});

const cpV = v.object({ n: v.string(), img: v.string(), s: v.string(), p: v.number(), d: v.optional(v.number()), u: v.string() });
const cpClean = (c: any) => ({ n: String(c.n).slice(0, 200), img: String(c.img).slice(0, 600), s: String(c.s).slice(0, 80), p: +c.p || 0, ...(c.d != null ? { d: +c.d } : {}), u: /^https?:\/\//.test(c.u) ? String(c.u).slice(0, 1000) : "" });
// Zmiany pozycji: add / toggle / edit / remove / clear (usuń kupione) / link / unlink (produkt z Cen).
export const change = mutation({
  args: { token: v.string(), lid: v.string(), op: v.string(), id: v.optional(v.string()), t: v.optional(v.string()), pid: v.optional(v.string()), cp: v.optional(cpV) },
  handler: async (ctx, { token, lid, op, id, t, pid, cp }) => {
    const a = await access(ctx, token, lid);
    if ("err" in a) return { ok: false, status: a.err };
    let items = a.l.items.slice();
    if (op === "add") {
      const tt = clean(t || "");
      if (!tt) return { ok: false, status: 400 };
      if (items.length >= MAX_ITEMS) return { ok: false, status: 429 };
      const ln = pid && cp ? { pid: pid.slice(0, 40), pk: a.key, cp: cpClean(cp) } : {};
      items.push({ id: (id || "").slice(0, 40) || "i" + Date.now().toString(36), t: tt, got: false, created: Date.now(), ...ln });
    } else if (op === "link") {
      if (!pid || !cp) return { ok: false, status: 400 };
      items = items.map((x) => (x.id === id ? { ...x, pid: pid.slice(0, 40), pk: a.key, cp: cpClean(cp) } : x));
    } else if (op === "unlink") {
      items = items.map((x) => {
        if (x.id !== id) return x;
        const { pid: _p, pk: _k, cp: _c, ...rest } = x as any;
        return rest;
      });
    } else if (op === "toggle") items = items.map((x) => (x.id === id ? { ...x, got: !x.got } : x));
    else if (op === "edit") {
      const tt = clean(t || "");
      if (!tt) return { ok: false, status: 400 };
      items = items.map((x) => (x.id === id ? { ...x, t: tt } : x));
    } else if (op === "remove") items = items.filter((x) => x.id !== id);
    else if (op === "clear") items = items.filter((x) => !x.got);
    else return { ok: false, status: 400 };
    await ctx.db.patch(a.l._id, { items, updated: Date.now() });
    return { ok: true, status: 200 };
  },
});
