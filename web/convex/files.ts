import { mutation } from "./_generated/server";
import { v } from "convex/values";

// Zdjęcia ubrań do zakładki Szafa (tylko dla zalogowanego profilu).
async function keyOf(ctx: any, token: string): Promise<string | null> {
  if (!/^[0-9a-f]{48}$/.test(token)) return null;
  const s = await ctx.db.query("sessions").withIndex("by_token", (q: any) => q.eq("token", token)).unique();
  return s ? s.key : null;
}

export const uploadUrl = mutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    if (!(await keyOf(ctx, token))) return { ok: false, status: 401 };
    return { ok: true, status: 200, url: await ctx.storage.generateUploadUrl() };
  },
});

export const saved = mutation({
  args: { token: v.string(), storageId: v.id("_storage") },
  handler: async (ctx, { token, storageId }) => {
    if (!(await keyOf(ctx, token))) return { ok: false, status: 401 };
    return { ok: true, status: 200, url: await ctx.storage.getUrl(storageId) };
  },
});

export const remove = mutation({
  args: { token: v.string(), storageId: v.id("_storage") },
  handler: async (ctx, { token, storageId }) => {
    if (!(await keyOf(ctx, token))) return { ok: false, status: 401 };
    await ctx.storage.delete(storageId);
    return { ok: true, status: 200 };
  },
});
