import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import { KINDS, migrate, readAll, readPart, readVers, removeAll, writeParts, type Kind } from "./parts";

const MAX_DATA = 800_000;
const MAX_FAILS = 8;
const LOCK_MS = 15 * 60 * 1000;

type Fail = { ok: false; status: number };

function profileKey(name: string): string | null {
  const n = name.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!/^[\p{L}\p{N} _.-]{1,30}$/u.test(n)) return null;
  return n.toLowerCase();
}
function cleanName(name: string): string {
  return name.normalize("NFC").trim().replace(/\s+/g, " ");
}
function validPin(pin: string): boolean {
  return /^[0-9]{4}$/.test(pin);
}
function cleanData(raw: unknown): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const k of KINDS) {
    const v = raw && typeof raw === "object" ? (raw as Record<string, unknown>)[k] : undefined;
    out[k] = Array.isArray(v) ? v : [];
  }
  return out;
}
function hex(buf: ArrayBuffer | Uint8Array): string {
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return hex(a);
}
async function hashPin(pin: string, salt: string): Promise<string> {
  // PBKDF2 z solą: zwykły PIN rodzinny, ale nie trzymamy go jawnie.
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 20_000, hash: "SHA-256" },
    base,
    256,
  );
  return hex(bits);
}
async function profileOf(ctx: QueryCtx, key: string) {
  return await ctx.db.query("profiles").withIndex("by_key", (q) => q.eq("key", key)).unique();
}
async function newSession(ctx: MutationCtx, key: string): Promise<string> {
  const token = randomHex(24);
  await ctx.db.insert("sessions", { token, key, created: Date.now() });
  return token;
}
async function sessionKey(ctx: QueryCtx, token: string): Promise<string | null> {
  if (!/^[0-9a-f]{48}$/.test(token)) return null;
  const s = await ctx.db.query("sessions").withIndex("by_token", (q) => q.eq("token", token)).unique();
  return s ? s.key : null;
}
async function checkPin(ctx: MutationCtx, key: string, pin: string) {
  const p = await profileOf(ctx, key);
  if (!p) return { ok: false, status: 401 } as Fail;
  const now = Date.now();
  if (p.lockUntil > now) return { ok: false, status: 429 } as Fail;
  if ((await hashPin(pin, p.salt)) !== p.hash) {
    const fails = p.fails + 1;
    await ctx.db.patch(p._id, fails >= MAX_FAILS ? { fails: 0, lockUntil: now + LOCK_MS } : { fails });
    return { ok: false, status: 401 } as Fail;
  }
  if (p.fails || p.lockUntil) await ctx.db.patch(p._id, { fails: 0, lockUntil: 0 });
  return { ok: true as const, p };
}

/** Nowy profil. Z polem data: przeniesienie profilu ze starej bazy. */
export const create = mutation({
  args: { name: v.string(), pin: v.string(), data: v.optional(v.any()) },
  handler: async (ctx, { name, pin, data }) => {
    const key = profileKey(name);
    if (!key || !validPin(pin)) return { ok: false, status: 400 };
    if (await profileOf(ctx, key)) return { ok: false, status: 409 };
    const salt = randomHex(16);
    const clean = cleanData(data);
    if (JSON.stringify(clean).length > MAX_DATA) return { ok: false, status: 413 };
    await ctx.db.insert("profiles", { key, name: cleanName(name), salt, hash: await hashPin(pin, salt), fails: 0, lockUntil: 0, created: Date.now() });
    const vers = await writeParts(ctx, key, clean);
    return { ok: true, status: 200, name: cleanName(name), data: clean, v: vers, token: await newSession(ctx, key) };
  },
});

export const login = mutation({
  args: { name: v.string(), pin: v.string() },
  handler: async (ctx, { name, pin }) => {
    const key = profileKey(name);
    if (!key || !validPin(pin)) return { ok: false, status: 400 };
    const c = await checkPin(ctx, key, pin);
    if (!c.ok) return { ok: false, status: c.status, missing: c.status === 401 && !(await profileOf(ctx, key)) };
    await migrate(ctx, key);
    return { ok: true, status: 200, name: c.p.name, data: await readAll(ctx, key), v: await readVers(ctx, key), token: await newSession(ctx, key) };
  },
});

/** Wszystkie wpisy na żywo. Tylko dla stron otwartych przed podziałem na zakładki; nowe używają vers + parts. */
export const get = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const key = await sessionKey(ctx, token);
    if (!key) return null;
    return { data: await readAll(ctx, key), updated: 0 };
  },
});

/** Numery wersji zakładek (subskrypcja): telefon widzi, co się zmieniło. */
export const vers = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const key = await sessionKey(ctx, token);
    return key ? { v: await readVers(ctx, key) } : null;
  },
});

/** Wybrane zakładki razem z ich wersjami. */
export const parts = query({
  args: { token: v.string(), kinds: v.array(v.string()) },
  handler: async (ctx, { token, kinds }) => {
    const key = await sessionKey(ctx, token);
    if (!key) return null;
    const data: Record<string, unknown[]> = {};
    for (const k of KINDS) if (kinds.includes(k)) data[k] = await readPart(ctx, key, k as Kind);
    return { data, v: await readVers(ctx, key) };
  },
});

/** Zapis zmienionych zakładek; tych, których nie ma w data, nie rusza. */
export const save = mutation({
  args: { token: v.string(), data: v.any() },
  handler: async (ctx, { token, data }) => {
    const key = await sessionKey(ctx, token);
    if (!key) return { ok: false, status: 401 };
    if (JSON.stringify(data ?? {}).length > MAX_DATA) return { ok: false, status: 413 };
    return { ok: true, status: 200, v: await writeParts(ctx, key, data) };
  },
});

export const remove = mutation({
  args: { token: v.string(), pin: v.string() },
  handler: async (ctx, { token, pin }) => {
    const key = await sessionKey(ctx, token);
    if (!key) return { ok: false, status: 401 };
    const c = await checkPin(ctx, key, pin);
    if (!c.ok) return { ok: false, status: c.status };
    await ctx.db.delete(c.p._id);
    await removeAll(ctx, key);
    const ss = await ctx.db.query("sessions").withIndex("by_key", (q) => q.eq("key", key)).collect();
    for (const s of ss) await ctx.db.delete(s._id);
    const sh1 = await ctx.db.query("shares").withIndex("by_from", (q) => q.eq("from", key)).collect();
    const sh2 = await ctx.db.query("shares").withIndex("by_to", (q) => q.eq("to", key)).collect();
    for (const x of [...sh1, ...sh2]) await ctx.db.delete(x._id);
    const lc = await ctx.db.query("locs").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (lc) await ctx.db.delete(lc._id);
    const lm = await ctx.db.query("listMembers").withIndex("by_key", (q) => q.eq("key", key)).collect();
    for (const m of lm) {
      await ctx.db.delete(m._id);
      const rest = await ctx.db.query("listMembers").withIndex("by_lid", (q) => q.eq("lid", m.lid)).first();
      if (!rest) await ctx.db.delete(m.lid);
    }
    const tr = await ctx.db.query("trackers").withIndex("by_key", (q) => q.eq("key", key)).collect();
    for (const x of tr) await ctx.db.delete(x._id);
    return { ok: true, status: 200 };
  },
});
