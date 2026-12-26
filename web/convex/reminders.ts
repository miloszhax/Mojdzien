import type { MutationCtx } from "./_generated/server";

// Mała kopia tego, co potrzebne do przypomnień (zadania z godziną i daty).
// Cron co 5 minut czyta tylko ją, a nie wszystkie wpisy profilu: darmowy plan Convexa ma 1 GB ruchu bazy miesięcznie.
export type Reminders = {
  tasks: { id: string; t: string; date: string; time: string }[];
  dates: { id: string; name: string; date: string; yearly: boolean; monthly: boolean; weekly: boolean }[];
};

export function remindersOf(raw: unknown): Reminders {
  const data = (raw || {}) as any;
  return {
    tasks: (Array.isArray(data.tasks) ? data.tasks : []).filter((t: any) => t && !t.done && t.date && t.time).map((t: any) => ({ id: String(t.id), t: String(t.t || ""), date: String(t.date), time: String(t.time) })),
    dates: (Array.isArray(data.dates) ? data.dates : []).filter((x: any) => x && !x.ov).map((x: any) => ({ id: String(x.id), name: String(x.name || ""), date: String(x.date || ""), yearly: !!x.yearly, monthly: !!x.monthly, weekly: !!x.weekly })),
  };
}

// Wołać przy każdej zmianie zadań lub dat profilu. Zapisuje tylko, gdy coś się zmieniło.
export async function putReminders(ctx: MutationCtx, key: string, data: unknown) {
  const json = JSON.stringify(remindersOf(data));
  const old = await ctx.db.query("reminders").withIndex("by_key", (q) => q.eq("key", key)).unique();
  if (!old) await ctx.db.insert("reminders", { key, json });
  else if (old.json !== json) await ctx.db.patch(old._id, { json });
}
