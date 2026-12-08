/* eslint-disable @typescript-eslint/no-explicit-any -- luźne odpowiedzi Wikipedii i Wikidata, czytane defensywnie */
/**
 * Plakat i oceny publiczności dla jednego wyniku wyszukiwania w zakładce „Filmy”.
 * GET ?t=tytuł polski&o=tytuł oryginalny&y=rok&s=1 (serial)
 * → { img: url plakatu albo "", ratings: { imdb?: "7.9/10", rt?: "94%", mc?: "79/100" } }
 *
 * Bez kluczy: artykuł w angielskiej (potem polskiej) Wikipedii daje plakat
 * (pageimages, także licencje niewolne, jak plakaty filmów) i identyfikator Wikidata,
 * a Wikidata daje oceny (P444 „review score” z P447: IMDb, Rotten Tomatoes, Metacritic).
 * Cache na CDN 7 dni.
 */

const UA = "mojdzien/1.0 (https://mojdzienn.vercel.app)";
const BY: Record<string, "imdb" | "rt" | "mc"> = { Q37312: "imdb", Q105584: "rt", Q150248: "mc" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": status === 200 ? "public, s-maxage=604800, stale-while-revalidate=604800" : "no-store",
    },
  });
}

async function getJson(url: string): Promise<any> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 7000);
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

/** Strona Wikipedii, której tytuł zaczyna się jak szukany film (żeby nie wziąć przypadkowego artykułu). */
async function wikiPage(lang: "en" | "pl", name: string, year: string, serial: boolean): Promise<{ img: string; qid: string } | null> {
  const kind = lang === "en" ? (serial ? "TV series" : "film") : serial ? "serial" : "film";
  const sp = new URLSearchParams({
    action: "query",
    format: "json",
    generator: "search",
    gsrsearch: `${name} ${year} ${kind}`.trim(),
    gsrlimit: "5",
    prop: "pageimages|pageprops",
    piprop: "thumbnail",
    pithumbsize: "342",
    pilicense: "any",
    ppprop: "wikibase_item",
  });
  const d = await getJson(`https://${lang}.wikipedia.org/w/api.php?${sp}`);
  const pages = Object.values(d?.query?.pages ?? {}) as any[];
  pages.sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
  const want = norm(name);
  const first = want.split(" ").slice(0, 2).join(" ");
  // tylko strony o tym tytule, bez stron pojedynczych sezonów; najpierw te z obrazkiem
  const SEASON = /\b(season|sezon)\b/;
  const fit = pages.filter((p) => norm(String(p.title || "")).startsWith(first) && !SEASON.test(norm(String(p.title || ""))));
  const ok = fit.find((p) => p.thumbnail?.source) || fit[0];
  if (!ok) return null;
  // serial bez obrazka na stronie głównej (np. Suits): plakat pierwszego sezonu
  const seasonImg = ok.thumbnail?.source
    ? ""
    : String(
        pages
          .filter((p) => p.thumbnail?.source && norm(String(p.title || "")).startsWith(first) && SEASON.test(norm(String(p.title || ""))))
          .sort((a, b) => Number((norm(a.title).match(/\d+/) || [99])[0]) - Number((norm(b.title).match(/\d+/) || [99])[0]))[0]?.thumbnail?.source || "",
      );
  return { img: String(ok.thumbnail?.source || seasonImg), qid: String(ok.pageprops?.wikibase_item || "") };
}

async function ratings(qid: string): Promise<Record<string, string>> {
  if (!/^Q\d+$/.test(qid)) return {};
  const d = await getJson(`https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`);
  const e = d?.entities?.[qid];
  const best: Record<string, { v: string; t: string }> = {};
  for (const c of (e?.claims?.P444 ?? []) as any[]) {
    const v = String(c?.mainsnak?.datavalue?.value ?? "").trim();
    const by = ((c?.qualifiers?.P447 ?? []) as any[]).map((q) => q?.datavalue?.value?.id).find((id) => BY[id]);
    if (!v || !by || v.length > 12) continue;
    const t = String(((c?.qualifiers?.P585 ?? []) as any[])[0]?.datavalue?.value?.time ?? "");
    const k = BY[by];
    // Rotten Tomatoes ma też „średnią ocenę” (np. 7.7/10); bierzemy procent
    if (k === "rt" && !v.endsWith("%")) continue;
    if (!best[k] || t > best[k].t) best[k] = { v, t };
  }
  return Object.fromEntries(Object.entries(best).map(([k, x]) => [k, x.v]));
}

export async function GET(req: Request): Promise<Response> {
  const u = new URL(req.url).searchParams;
  const t = (u.get("t") || "").trim().slice(0, 120);
  const o = (u.get("o") || "").trim().slice(0, 120);
  const y = (u.get("y") || "").replace(/\D/g, "").slice(0, 4);
  const serial = u.get("s") === "1";
  if (!t && !o) return json({ img: "", ratings: {} }, 400);
  // angielska Wikipedia, a gdy tam brak plakatu albo strony: polska (plakat z jednej, oceny z drugiej)
  const page = { img: "", qid: "" };
  for (const [lang, name] of [["en", o || t], ["pl", t]] as const) {
    if (!name || (page.img && page.qid)) continue;
    try {
      const p = await wikiPage(lang, name, y, serial);
      if (p) {
        page.img ||= p.img;
        page.qid ||= p.qid;
      }
    } catch {
      /* następne źródło */
    }
  }
  if (!page.img && !page.qid) return json({ img: "", ratings: {} });
  let r: Record<string, string> = {};
  try {
    r = await ratings(page.qid);
  } catch {
    /* bez ocen */
  }
  console.log("filminfo", t || o, y, page.img ? "img" : "-", Object.keys(r).join(",") || "-");
  return json({ img: page.img, ratings: r });
}
