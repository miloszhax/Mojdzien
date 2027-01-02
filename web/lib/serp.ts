/* Kamil 2026-12-15: kilka kont SerpApi (SERPAPI_KEY, SERPAPI_KEY2, SERPAPI_KEY3…). Gdy na jednym skończy się
 * miesięczny limit, bierzemy następny. Zwraca odpowiedź SerpApi albo { limit: true }, gdy wszystkie są wyczerpane. */
export function serpKeys(): string[] {
  return [process.env.SERPAPI_KEY, process.env.SERPAPI_KEY2, process.env.SERPAPI_KEY3, process.env.SERPAPI_KEY4, process.env.SERPAPI_KEY5]
    .map((k) => (k || "").trim())
    .filter(Boolean);
}
export async function serp(params: string, ms: number): Promise<{ ok: boolean; j: any; limit?: boolean }> {
  let last: { ok: boolean; j: any } = { ok: false, j: {} };
  for (const key of serpKeys()) {
    const res = await fetch("https://serpapi.com/search.json?" + params + "&api_key=" + encodeURIComponent(key), { cache: "no-store", signal: AbortSignal.timeout(ms) });
    const j = (await res.json().catch(() => ({}))) as any;
    if (j && typeof j.error === "string" && /run out|limit|exceed/i.test(j.error)) continue;
    return { ok: res.ok, j };
  }
  return { ...last, limit: true };
}
