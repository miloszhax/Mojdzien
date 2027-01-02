import type { MutationCtx, QueryCtx } from "./_generated/server";
import { putReminders } from "./reminders";

// Wpisy profilu leżą osobno dla każdej zakładki (tabela parts), a nie w jednym dużym dokumencie:
// zmiana w Zakupach czyta i zapisuje tylko Zakupy. Tabela vers trzyma numer wersji każdej zakładki,
// więc telefon obserwuje tylko ją i pobiera wyłącznie zakładki, które się zmieniły.
export const KINDS = ["tasks", "shop", "habits", "codes", "logins", "dates", "debts", "films", "gifts", "wardrobe", "meals", "games", "recipes", "workouts", "prices", "routine", "fortnite", "outfits"] as const;
export type Kind = (typeof KINDS)[number];
export type Vers = Record<string, number>;

// Porównanie niezależne od kolejności pól (Convex je sortuje).
function stable(x: any): string {
  if (Array.isArray(x)) return "[" + x.map(stable).join(",") + "]";
  if (x && typeof x === "object") return "{" + Object.keys(x).filter((k) => x[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + stable(x[k])).join(",") + "}";
  return JSON.stringify(x) ?? "null";
}
const versRow = (ctx: QueryCtx, key: string) => ctx.db.query("vers").withIndex("by_key", (q) => q.eq("key", key)).unique();
const partRow = (ctx: QueryCtx, key: string, kind: string) => ctx.db.query("parts").withIndex("by_key_kind", (q) => q.eq("key", key).eq("kind", kind)).unique();
const legacyRow = (ctx: QueryCtx, key: string) => ctx.db.query("data").withIndex("by_key", (q) => q.eq("key", key)).unique();

export async function readVers(ctx: QueryCtx, key: string): Promise<Vers> {
  return ((await versRow(ctx, key))?.v ?? {}) as Vers;
}
export async function readPart(ctx: QueryCtx, key: string, kind: Kind): Promise<any[]> {
  const p = await partRow(ctx, key, kind);
  return p && Array.isArray(p.items) ? p.items : [];
}
export async function readAll(ctx: QueryCtx, key: string): Promise<Record<string, unknown[]>> {
  const old = (await legacyRow(ctx, key))?.data as any; // profil jeszcze nie przeniesiony
  const out: Record<string, unknown[]> = {};
  for (const k of KINDS) out[k] = old && Array.isArray(old[k]) ? old[k] : [];
  if (!old) for (const p of await ctx.db.query("parts").withIndex("by_key_kind", (q) => q.eq("key", key)).collect()) if (p.kind in out && Array.isArray(p.items)) out[p.kind] = p.items;
  return out;
}

// Przenosi profil ze starego dużego dokumentu. Oryginał zostaje nietknięty w tabeli backup.
export async function migrate(ctx: MutationCtx, key: string) {
  const old = await legacyRow(ctx, key);
  if (!old) return;
  await ctx.db.insert("backup", { key, data: old.data, updated: old.updated });
  await ctx.db.delete(old._id);
  await writeParts(ctx, key, old.data);
}

// Zapisuje podane zakładki (tylko te, które naprawdę się zmieniły); pozostałych nie rusza.
export async function writeParts(ctx: MutationCtx, key: string, raw: unknown): Promise<Vers> {
  await migrate(ctx, key);
  const src = (raw || {}) as Record<string, unknown>;
  const row = await versRow(ctx, key);
  const v: Vers = { ...((row?.v ?? {}) as Vers) };
  const now = Date.now();
  const changed: Kind[] = [];
  for (const kind of KINDS) {
    const items = src[kind];
    if (!Array.isArray(items)) continue;
    const p = await partRow(ctx, key, kind);
    if (p ? stable(p.items) === stable(items) : !items.length) continue;
    if (p) await ctx.db.patch(p._id, { items, updated: now });
    else await ctx.db.insert("parts", { key, kind, items, updated: now });
    v[kind] = (v[kind] || 0) + 1;
    changed.push(kind);
  }
  if (!row) await ctx.db.insert("vers", { key, v });
  else if (changed.length) await ctx.db.patch(row._id, { v });
  if (changed.includes("tasks") || changed.includes("dates")) await putReminders(ctx, key, { tasks: await readPart(ctx, key, "tasks"), dates: await readPart(ctx, key, "dates") });
  return v;
}

export async function removeAll(ctx: MutationCtx, key: string) {
  for (const p of await ctx.db.query("parts").withIndex("by_key_kind", (q) => q.eq("key", key)).collect()) await ctx.db.delete(p._id);
  for (const b of await ctx.db.query("backup").withIndex("by_key", (q) => q.eq("key", key)).collect()) await ctx.db.delete(b._id);
  for (const r of [await versRow(ctx, key), await legacyRow(ctx, key), await ctx.db.query("reminders").withIndex("by_key", (q) => q.eq("key", key)).unique()]) if (r) await ctx.db.delete(r._id);
}
