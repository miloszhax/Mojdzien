import { mutation, query } from "./_generated/server";
import { v } from "convex/values";

// Kafelek Lokalizacja: profil sam wybiera, komu pokazuje swoje położenie. Bez udostępnień położenie nie jest zapisywane.
async function keyOf(ctx: any, token: string): Promise<string | null> {
  if (!/^[0-9a-f]{48}$/.test(token)) return null;
  const s = await ctx.db.query("sessions").withIndex("by_token", (q: any) => q.eq("token", token)).unique();
  return s ? s.key : null;
}
const keyFor = (name: string) => name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
async function profile(ctx: any, key: string) {
  return await ctx.db.query("profiles").withIndex("by_key", (q: any) => q.eq("key", key)).unique();
}
async function myLoc(ctx: any, key: string) {
  return await ctx.db.query("locs").withIndex("by_key", (q: any) => q.eq("key", key)).unique();
}

export const view = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const key = await keyOf(ctx, token);
    if (!key) return null;
    const mine = await ctx.db.query("shares").withIndex("by_from", (q) => q.eq("from", key)).collect();
    const toMe = await ctx.db.query("shares").withIndex("by_to", (q) => q.eq("to", key)).collect();
    const names: string[] = [];
    for (const s of mine) names.push((await profile(ctx, s.to))?.name || s.to);
    const others = [];
    for (const s of toMe) {
      const l = await myLoc(ctx, s.from);
      const p = await profile(ctx, s.from);
      others.push({ name: p?.name || s.from, lat: l?.lat ?? null, lon: l?.lon ?? null, acc: l?.acc ?? null, at: l?.at ?? null });
    }
    const me = await myLoc(ctx, key);
    return { sharingWith: names, others, me: me ? { lat: me.lat, lon: me.lon, acc: me.acc, at: me.at } : null };
  },
});

export const share = mutation({
  args: { token: v.string(), to: v.string() },
  handler: async (ctx, { token, to }) => {
    const key = await keyOf(ctx, token);
    if (!key) return { ok: false, status: 401 };
    const tk = keyFor(to).slice(0, 40);
    if (!tk || tk === key) return { ok: false, status: 400 };
    if (!(await profile(ctx, tk))) return { ok: false, status: 404 };
    const mine = await ctx.db.query("shares").withIndex("by_from", (q) => q.eq("from", key)).collect();
    if (mine.some((s) => s.to === tk)) return { ok: true, status: 200 };
    if (mine.length >= 20) return { ok: false, status: 429 };
    await ctx.db.insert("shares", { from: key, to: tk, created: Date.now() });
    return { ok: true, status: 200 };
  },
});

export const unshare = mutation({
  args: { token: v.string(), to: v.string() },
  handler: async (ctx, { token, to }) => {
    const key = await keyOf(ctx, token);
    if (!key) return { ok: false, status: 401 };
    const tk = keyFor(to);
    const mine = await ctx.db.query("shares").withIndex("by_from", (q) => q.eq("from", key)).collect();
    for (const s of mine) if (s.to === tk) await ctx.db.delete(s._id);
    if (mine.every((s) => s.to === tk)) {
      const l = await myLoc(ctx, key);
      if (l) await ctx.db.delete(l._id);
    }
    return { ok: true, status: 200 };
  },
});

export const set = mutation({
  args: { token: v.string(), lat: v.number(), lon: v.number(), acc: v.number() },
  handler: async (ctx, { token, lat, lon, acc }) => {
    const key = await keyOf(ctx, token);
    if (!key) return { ok: false, status: 401 };
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return { ok: false, status: 400 };
    const mine = await ctx.db.query("shares").withIndex("by_from", (q) => q.eq("from", key)).first();
    if (!mine) return { ok: false, status: 409 }; // nikomu nie udostępnia: nie zapisuj położenia
    const p = await profile(ctx, key);
    const row = { key, name: p?.name || key, lat, lon, acc: Math.min(Math.max(0, acc), 100000), at: Date.now() };
    const l = await myLoc(ctx, key);
    if (l) await ctx.db.patch(l._id, row);
    else await ctx.db.insert("locs", row);
    return { ok: true, status: 200 };
  },
});

export const stop = mutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const key = await keyOf(ctx, token);
    if (!key) return { ok: false, status: 401 };
    const l = await myLoc(ctx, key);
    if (l) await ctx.db.delete(l._id);
    return { ok: true, status: 200 };
  },
});
