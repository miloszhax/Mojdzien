/* eslint-disable @typescript-eslint/no-explicit-any -- luźne odpowiedzi Wikipedii i Wikidata, czytane defensywnie */
/**
 * Wyszukiwarka w zakładce „Gry” (jak w Filmach): GET ?q=tytuł
 * → { list: [{ title, year, platforms[], img, ratings: { mc?: "86", oc?: "88" }, series, qid }] }
 *
 * Bez kluczy: Wikidata (gry wideo P31=Q7889 pasujące do tekstu; rok P577, platformy P400,
 * seria P179, oceny P444 z P447: Metacritic, OpenCritic), okładka z angielskiej
 * (potem polskiej) Wikipedii przez pageimages (okładki gier mają licencje niewolne).
 * Wyniki: najpierw pasujące tytułem, najpopularniejsze (liczba wersji językowych Wikipedii),
 * do 16, potem po kolei wg serii i roku wydania. Cache na CDN 7 dni.
 */

const UA = "mojdzien/1.0 (https://mojdzienn.vercel.app)";
const WD = "https://www.wikidata.org/w/api.php";
const BY: Record<string, "mc" | "oc"> = { Q150248: "mc", Q21039459: "oc" };
// krótkie nazwy platform z etykiet Wikidata
const SHORT: [RegExp, string][] = [
  [/windows|^pc$|personal computer/i, "PC"], [/macos|mac os|macintosh/i, "Mac"], [/java.*micro|j2me/i, "Telefon (Java)"], [/playstation\s*(\d)/i, "PS$1"],
  [/^playstation$/i, "PS1"], [/xbox series/i, "Xbox Series"], [/nintendo switch\s*2/i, "Switch 2"], [/nintendo switch/i, "Switch"],
];
const short = (n: string) => {
  for (const [r, v] of SHORT) {
    const m = r.exec(n);
    if (m) return v.replace("$1", m[1] || "");
  }
  return n;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": status === 200 ? "public, s-maxage=604800, stale-while-revalidate=604800" : "no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}

async function getJson(url: string): Promise<any> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: ctl.signal });
    if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

const norm = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l").replace(/[^a-z0-9]+/g, " ").trim();
const ids = (e: any, p: string): string[] => ((e?.claims?.[p] ?? []) as any[]).map((c) => c?.mainsnak?.datavalue?.value?.id).filter(Boolean);
const label = (e: any) => String(e?.labels?.pl?.value || e?.labels?.en?.value || "");

function year(e: any): number | null {
  let y: number | null = null;
  for (const c of (e?.claims?.P577 ?? []) as any[]) {
    const m = /^\+(\d{4})/.exec(String(c?.mainsnak?.datavalue?.value?.time ?? ""));
    if (m && (+m[1] > 1950) && (y === null || +m[1] < y)) y = +m[1];
  }
  return y;
}

/** Ocena: najwyższa z platform (Metacritic daje osobną ocenę dla każdej platformy). */
function ratings(e: any): Record<string, string> {
  const best: Record<string, number> = {};
  for (const c of (e?.claims?.P444 ?? []) as any[]) {
    const v = String(c?.mainsnak?.datavalue?.value ?? "").trim();
    const by = ((c?.qualifiers?.P447 ?? []) as any[]).map((q) => q?.datavalue?.value?.id).find((id) => BY[id]);
    const m = /^(\d{1,3})(?:\s*\/\s*100)?$/.exec(v);
    if (!by || !m || +m[1] > 100) continue;
    // pomijamy oceny graczy (P459 „user score”), gdy są oznaczone
    if (((c?.qualifiers?.P459 ?? []) as any[]).some((q) => q?.datavalue?.value?.id === "Q109548233")) continue;
    best[BY[by]] = Math.max(best[BY[by]] ?? 0, +m[1]);
  }
  return Object.fromEntries(Object.entries(best).map(([k, v]) => [k, String(v)]));
}

async function images(titles: string[], lang: "en" | "pl"): Promise<Record<string, string>> {
  if (!titles.length) return {};
  const sp = new URLSearchParams({
    action: "query", format: "json", titles: titles.join("|"), prop: "pageimages", piprop: "thumbnail",
    pithumbsize: "342", pilicense: "any", redirects: "1",
  });
  const d = await getJson(`https://${lang}.wikipedia.org/w/api.php?${sp}`);
  const back: Record<string, string> = {};
  for (const r of [...(d?.query?.normalized ?? []), ...(d?.query?.redirects ?? [])] as any[]) back[r.to] = back[r.from] ?? r.from;
  const out: Record<string, string> = {};
  for (const p of Object.values(d?.query?.pages ?? {}) as any[]) {
    const src = String(p?.thumbnail?.source || "");
    if (src) out[back[p.title] ?? p.title] = src;
  }
  return out;
}

export async function GET(req: Request): Promise<Response> {
  const q = (new URL(req.url).searchParams.get("q") || "").trim().slice(0, 100);
  if (q.length < 2) return json({ list: [] });
  try {
    // 1) gry wideo pasujące do tekstu (nazwy i aliasy, każdy język)
    const s = await getJson(
      `${WD}?${new URLSearchParams({ action: "query", format: "json", list: "search", srlimit: "40", srsearch: `${q} haswbstatement:P31=Q7889` })}`,
    );
    const qids: string[] = ((s?.query?.search ?? []) as any[]).map((x) => String(x.title)).filter((t) => /^Q\d+$/.test(t));
    if (!qids.length) return json({ list: [] });
    const ent = await getJson(
      `${WD}?${new URLSearchParams({ action: "wbgetentities", format: "json", ids: qids.join("|"), props: "labels|claims|sitelinks", languages: "pl|en" })}`,
    );
    const E = qids.map((id) => ent?.entities?.[id]).filter((e) => e && label(e));
    const nq = norm(q);
    const pop = (e: any) => Object.keys(e?.sitelinks ?? {}).filter((k) => k.endsWith("wiki")).length;
    const hit = (e: any) => (norm(label(e)).includes(nq) || norm(String(e?.labels?.en?.value || "")).includes(nq) ? 0 : 1);
    // bez dodatków i mało znanych pozycji, gdy są popularniejsze
    const top = E.filter((e) => pop(e) >= 3 || E.length < 6)
      .sort((a, b) => hit(a) - hit(b) || pop(b) - pop(a))
      .slice(0, 16);
    // 2) nazwy platform i serii
    const more = [...new Set(top.flatMap((e) => [...ids(e, "P400"), ...ids(e, "P179").slice(0, 1)]))].slice(0, 50);
    const names: Record<string, string> = {};
    if (more.length) {
      const m = await getJson(`${WD}?${new URLSearchParams({ action: "wbgetentities", format: "json", ids: more.join("|"), props: "labels", languages: "pl|en" })}`);
      for (const id of more) names[id] = label(m?.entities?.[id]);
    }
    // 3) okładki: angielska Wikipedia, potem polska
    const en: Record<string, string> = {}, pl: Record<string, string> = {};
    top.forEach((e) => {
      if (e?.sitelinks?.enwiki?.title) en[e.id] = e.sitelinks.enwiki.title;
      if (e?.sitelinks?.plwiki?.title) pl[e.id] = e.sitelinks.plwiki.title;
    });
    const [ie, ip] = await Promise.all([
      images(Object.values(en), "en").catch(() => ({}) as Record<string, string>),
      images(Object.values(pl), "pl").catch(() => ({}) as Record<string, string>),
    ]);
    const list = top.map((e) => {
      const plats = [...new Set(ids(e, "P400").map((p) => short(names[p] || "")).filter(Boolean))].slice(0, 8);
      const ser = ids(e, "P179")[0];
      return {
        qid: e.id,
        title: label(e).slice(0, 120),
        year: year(e),
        platforms: plats,
        img: (en[e.id] && ie[en[e.id]]) || (pl[e.id] && ip[pl[e.id]]) || "",
        ratings: ratings(e),
        series: ser ? names[ser] || "" : "",
      };
    });
    // 4) serie razem i chronologicznie (seria w kolejności jej najpopularniejszej gry)
    const first: Record<string, number> = {};
    list.forEach((x, i) => {
      const k = x.series || x.qid;
      if (!(k in first)) first[k] = i;
    });
    list.sort((a, b) => first[a.series || a.qid] - first[b.series || b.qid] || (a.year ?? 9999) - (b.year ?? 9999));
    console.log("grasearch", q, list.length);
    return json({ list });
  } catch (e) {
    console.log("grasearch blad", q, String(e));
    return json({ list: [], error: "blad" }, 502);
  }
}
