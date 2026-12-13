import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { v } from "convex/values";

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
      const d = await ctx.db.query("data").withIndex("by_key", (q) => q.eq("key", key)).unique();
      const data = (d?.data || {}) as any;
      out.push({
        key,
        subs: subs.filter((s) => s.key === key).map((s) => ({ endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth })),
        tasks: (Array.isArray(data.tasks) ? data.tasks : []).filter((t: any) => t && !t.done && t.date && t.time).map((t: any) => ({ id: String(t.id), t: String(t.t || ""), date: String(t.date), time: String(t.time) })),
        dates: (Array.isArray(data.dates) ? data.dates : []).filter((x: any) => x && !x.ov).map((x: any) => ({ id: String(x.id), name: String(x.name || ""), date: String(x.date || ""), yearly: !!x.yearly, monthly: !!x.monthly })),
      });
    }
    return out;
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
