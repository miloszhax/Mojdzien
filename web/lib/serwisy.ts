/**
 * Przepisy z polskich serwisów: wyszukiwanie po nazwie i odczyt składników, czasu i porcji.
 * Kroków ani zdjęć celowo nie pobieramy (serwisy zabraniają kopiowania): aplikacja odsyła po nie na stronę autora.
 * Używamy tylko adresów, na które pozwala robots.txt danego serwisu.
 */
import SMAKER from "./smaker-spis";

/** Ocena 0–5 (0 = serwis jej nie podaje), liczba ocen i liczba komentarzy. */
export type Rate = { rating: number; votes: number; comments: number };
export type Hit = Rate & { title: string; url: string; site: string; full: boolean; recipe?: SiteRecipe };
export type Ing = { item: string; amount: string; g?: string };
export type SiteRecipe = Rate & { name: string; url: string; site: string; time: number; servings: number; yield: string; kcal100: number; ingredients: Ing[] };

const UA = "MojDzien/1.0 (wyszukiwarka przepisow)";
/** Tylu najlepiej pasującym przepisom z serwisu sprawdzamy oceny, a tyle najlepszych pokazujemy. */
const CHECK = 8, PER_SITE = 5;
/** Miejsce na liście: ocena ściągnięta do przeciętnej, gdy głosów jest mało, plus drobna premia za popularność. */
export function rank(r: Rate): number {
  const v = r.rating ? r.votes : 0;
  return (v * r.rating + 30 * 4.3) / (v + 30) + 0.1 * Math.log10(1 + (r.votes || r.comments));
}

/* ---------- pomocnicze ---------- */
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", oacute: "ó", Oacute: "Ó", frac12: "½", frac14: "¼", frac34: "¾", deg: "°", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", bdquo: "„", times: "×", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç", uuml: "ü", ouml: "ö", auml: "ä", ntilde: "ñ", shy: "" };
function decode(t: string): string {
  return t.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+\d*));/gi, (all, h, d, n) => {
    if (n) return ENT[n] ?? all;
    const c = h ? parseInt(h, 16) : +d;
    return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : "";
  });
}
const text = (h: string) => decode(h.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").replace(/ ([,.;:)])/g, "$1").trim();
const plain = (t: string) => t.toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const STOP = new Set(["z", "ze", "w", "we", "na", "i", "a", "do", "od", "po", "bez", "dla", "przepis", "przepisy", "jak", "zrobic"]);
const words = (t: string) => plain(t).split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w));

/** Czy to samo słowo w innej odmianie (kurczak / kurczakiem, kruszonka / kruszonką). */
function same(a: string, b: string): boolean {
  if (a === b) return true;
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n >= Math.max(3, Math.min(a.length, b.length) - 2) && n >= Math.max(a.length, b.length) * 0.65;
}
/** Ile słów zapytania jest w tytule (0–1). */
export function score(q: string, title: string): number {
  const Q = words(q), T = words(title);
  if (!Q.length || !T.length) return 0;
  return Q.filter((w) => T.some((t) => same(w, t))).length / Q.length;
}

async function get(url: string, host: string, ms = 8000): Promise<{ html: string; url: string } | null> {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html,application/xml", "Accept-Language": "pl" }, redirect: "follow", signal: AbortSignal.timeout(ms) });
  if (r.status === 404 || r.status === 410) return null;
  if (!r.ok) throw new Error(`${host} ${r.status}`);
  const u = new URL(r.url || url);
  if (u.hostname.replace(/^www\./, "") !== host) return null;
  return { html: await r.text(), url: u.href };
}

/* ---------- serwisy ---------- */
type Found = { title: string; url: string; rate?: Rate };
type Site = { host: string; path: RegExp; find: (q: string) => Promise<Found[]> };

/** Wyniki ze strony wyszukiwania serwisu: linki do przepisów z nazwą w środku. */
async function listed(host: string, url: string, link: RegExp, base: string, rate?: (after: string) => Rate): Promise<Found[]> {
  const p = await get(url, host);
  if (!p) return [];
  const out = new Map<string, Found>();
  const all = [...p.html.matchAll(link)];
  all.forEach((m, i) => {
    const title = text(m[2]).slice(0, 120);
    const u = base + m[1];
    if (title && !out.has(u)) out.set(u, { title, url: u, ...(rate ? { rate: rate(p.html.slice(m.index, all[i + 1]?.index)) } : {}) });
  });
  return [...out.values()];
}
const num = (v: unknown, max: number) => {
  const n = parseFloat(String(v ?? "").replace(",", "."));
  return n > 0 && n <= max ? n : 0;
};
const rated = (rating: unknown, votes: unknown, comments: unknown = 0): Rate => {
  const r = Math.round(num(rating, 5) * 10) / 10, v = Math.round(num(votes, 1e7));
  return { rating: v ? r : 0, votes: r ? v : 0, comments: Math.round(num(comments, 1e7)) };
};
/** Kilka zadań naraz, nie wszystkie od razu, żeby nie obciążać serwisu. */
async function pool<T, R>(list: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const k = i++; out[k] = await fn(list[k]); }
  }));
  return out;
}

/** Najlepiej pasujące wpisy spisu: wszystkie słowa zapytania, potem najkrótsza nazwa. */
function best(q: string, list: { slug: string; url: string }[]): Found[] {
  const n = words(q).length;
  if (!n) return [];
  return list
    .filter((x) => score(q, x.slug) === 1)
    .map((x) => ({ ...x, extra: words(x.slug).length - n }))
    .sort((a, b) => a.extra - b.extra)
    .slice(0, CHECK)
    .map((x) => ({ title: x.slug, url: x.url }));
}

let mwList: { at: number; list: { slug: string; url: string }[] } | null = null;
async function mojeWypieki(): Promise<{ slug: string; url: string }[]> {
  if (mwList && Date.now() - mwList.at < 86_400_000) return mwList.list;
  const host = "mojewypieki.com";
  const idx = await get(`https://${host}/sitemap_index.xml`, host);
  const maps = [...new Set((idx?.html || "").match(/https:\/\/mojewypieki\.com\/post-sitemap\d*\.xml/g) || [])].slice(0, 8);
  const xml = await Promise.all(maps.map((m) => get(m, host)));
  const list = xml.flatMap((x) => [...(x?.html || "").matchAll(/<loc>(https:\/\/mojewypieki\.com\/przepis\/([a-z0-9-]+))\/?<\/loc>/g)].map((m) => ({ slug: m[2], url: m[1] })));
  if (list.length) mwList = { at: Date.now(), list };
  return list;
}
let smList: { slug: string; url: string }[] | null = null;
function smaker(): { slug: string; url: string }[] {
  return (smList ||= SMAKER.split("\n").map((l) => {
    const [, cat, slug, id] = l.match(/^([^/]+)\/(.+),(\d+)$/) || ["", "", "", ""];
    return { slug, url: `https://smaker.pl/przepisy-${cat}/przepis-${slug},${id},smaker.html` };
  }));
}

export const SITES: Site[] = [
  {
    host: "aniagotuje.pl",
    path: /^\/przepis\/[a-z0-9-]+$/,
    find: (q) => listed("aniagotuje.pl", "https://aniagotuje.pl/szukaj?s=" + encodeURIComponent(q), /<a href="(\/przepis\/[a-z0-9-]+)"[^>]*>\s*<h2[^>]*>([\s\S]*?)<\/h2>/g, "https://aniagotuje.pl"),
  },
  {
    host: "kwestiasmaku.com",
    path: /^\/przepis\/[a-z0-9-]+$/,
    find: (q) => listed("kwestiasmaku.com", "https://www.kwestiasmaku.com/szukaj?search_api_views_fulltext=" + encodeURIComponent(q), /<h2><a href="(\/przepis\/[a-z0-9-]+)">([\s\S]*?)<\/a>/g, "https://www.kwestiasmaku.com",
      // oceny są już na liście wyników, więc nie otwieramy stron przepisów (robots.txt prosi o rzadkie wejścia)
      (h) => rated(h.match(/data-average-stars="([\d.]+)"/)?.[1], h.match(/fivestar_votes_count">\s*(\d+)/)?.[1])),
  },
  {
    host: "doradcasmaku.pl",
    path: /^\/przepis-[a-z0-9-]+-\d+$/,
    find: (q) => listed("doradcasmaku.pl", "https://www.doradcasmaku.pl/przepisy-polecane-" + encodeURIComponent(q.replace(/[^\p{L}\p{N} -]+/gu, " ").replace(/\s+/g, " ").trim()), /<a href="(\/przepis-[a-z0-9-]+-\d+)"[^>]*>([\s\S]*?)<\/a>/g, "https://www.doradcasmaku.pl"),
  },
  { host: "smaker.pl", path: /^\/przepisy-[a-z-]+\/przepis-[a-z0-9-]+,\d+,[\w.-]+\.html$/, find: async (q) => best(q, smaker()) },
  { host: "mojewypieki.com", path: /^\/przepis\/[a-z0-9-]+\/?$/, find: async (q) => best(q, await mojeWypieki()) },
];

export async function searchSites(q: string): Promise<{ results: Hit[]; failed: string[] }> {
  const failed: string[] = [];
  const n = words(q).length;
  const per = await Promise.all(
    SITES.map(async (site): Promise<Hit[]> => {
      try {
        // serwis sam podaje też luźno pasujące przepisy: zostaw te z co najmniej połową słów, najlepiej pasujące pierwsze
        const near = (await site.find(q))
          .map((h) => ({ h, s: score(q, h.title), extra: words(h.title).length - n }))
          .filter((x) => x.s >= 0.5)
          .sort((a, b) => b.s - a.s || (a.s === 1 ? a.extra - b.extra : 0))
          .slice(0, CHECK);
        let broken = 0;
        const hits = await pool(near, 4, async ({ h, s }): Promise<Hit | null> => {
          const base = { url: h.url, site: site.host, full: s === 1 };
          if (h.rate) return { ...base, title: h.title, ...h.rate };
          try {
            const r = await readRecipe(h.url);
            return r && { ...base, title: r.name, url: r.url, rating: r.rating, votes: r.votes, comments: r.comments, recipe: r };
          } catch {
            broken++;
            return null;
          }
        });
        if (broken && broken === near.length) throw new Error(site.host);
        return hits.filter((x): x is Hit => !!x).sort((a, b) => +b.full - +a.full || rank(b) - rank(a)).slice(0, PER_SITE);
      } catch {
        failed.push(site.host);
        return [];
      }
    }),
  );
  return { results: per.flat().sort((a, b) => +b.full - +a.full || rank(b) - rank(a)), failed };
}

/* ---------- odczyt przepisu ---------- */
const NUM = "(?:(?:ok(?:\\.|oło)|około|po)\\s+)?(?:\\d+(?:[.,]\\d+)?(?:\\s*(?:i\\s+)?\\d+\\/\\d+|\\/\\d+)?|[½¼¾⅓⅔]|pół)(?:\\s*[½¼¾⅓⅔])?(?:\\s*[-–]\\s*\\d+(?:[.,/]\\d+)?)?";
const UNIT =
  "(?:(?:pełn\\w+|płask\\w+|czubat\\w+|duż\\w+|mał\\w+)\\s+)?(?:kg|dag|dkg|g|gram\\w*|kilogram\\w*|ml|mililitr\\w*|l|litr\\w*|łyż\\w+|szklan\\w+|sztuk\\w*|szt\\.?|opakowa\\w+|pusz\\w+|słoi\\w+|ząb\\w+|pęcz\\w+|szczypt\\w*|garś\\w+|kost\\w+|plast\\w+|krom\\w+|gałąz\\w+|liś\\w+|torebk\\w+|torebek|główk\\w+|butelk\\w+|kropl\\w+|kawał\\w+|porcj\\w+)(?![\\p{L}])";
const LEAD = new RegExp(`^(${NUM}(?:\\s*${UNIT})?|${UNIT})\\s+(.+)$`, "iu");
const TRAIL = new RegExp(`^(.+?)\\s+(${NUM}\\s*${UNIT})$`, "iu");

/** „500 g mąki pszennej” -> ilość „500 g”, składnik „mąki pszennej”. */
export function splitIng(t: string, trailing = false): Ing {
  const s = t.replace(/\s+/g, " ").replace(/[;,]$/, "").trim();
  const a = s.match(LEAD);
  if (a && !trailing) return { item: a[2].slice(0, 120), amount: a[1].slice(0, 40) };
  const b = s.match(TRAIL);
  if (b) return { item: b[1].slice(0, 120), amount: b[2].slice(0, 40) };
  return { item: s.slice(0, 120), amount: "" };
}

/** Listy <ul> z fragmentu strony; tekst tuż przed listą to nazwa części (np. „Masa serowa”). */
function lists(h: string, only?: RegExp): Ing[] {
  const out: Ing[] = [];
  let from = 0;
  for (const m of h.matchAll(/<ul[^>]*>([\s\S]*?)<\/ul>/g)) {
    const before = h.slice(from, m.index).split(/<\/(?:p|div|h\d|button|ul)>/).map(text).filter(Boolean).pop() || "";
    from = (m.index || 0) + m[0].length;
    if (only && !only.test(before)) continue;
    const g = before.length <= 80 ? before.replace(/^składniki\s*/i, "").replace(/[:.\s]+$/, "").replace(/^\p{Ll}/u, (c) => c.toUpperCase()) : "";
    for (const li of m[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)) {
      const t = text(li[1]);
      if (t) out.push({ ...splitIng(t), ...(g ? { g: g.slice(0, 60) } : {}) });
    }
  }
  return out;
}
function between(h: string, start: string, end: string): string {
  const i = h.indexOf(start);
  if (i < 0) return "";
  const j = h.indexOf(end, i + start.length);
  return h.slice(h.indexOf(">", i) + 1, j < 0 ? i + 20_000 : j);
}
export function minutes(iso: unknown): number {
  const m = String(iso ?? "").match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/);
  const n = m ? +(m[1] || 0) * 1440 + +(m[2] || 0) * 60 + +(m[3] || 0) : 0;
  return n > 0 && n <= 2000 ? n : 0;
}
function portions(t: string): { servings: number; yield: string } {
  const s = text(t);
  const m = s.match(/^(?:dla\s+)?(\d{1,2})\+?(?:\s*[-–]\s*\d+)?\s*(?:porcj\w*|osob\w*|os[oó]b\w*|os\.)?$/i);
  return m && +m[1] ? { servings: Math.min(+m[1], 50), yield: "" } : { servings: 0, yield: s.slice(0, 60) };
}
type Ld = Record<string, unknown>;
function ldRecipe(html: string): Ld | null {
  const walk = (o: unknown): Ld | null => {
    if (Array.isArray(o)) {
      for (const x of o) { const r = walk(x); if (r) return r; }
    } else if (o && typeof o === "object") {
      const t = (o as Ld)["@type"];
      if (t === "Recipe" || (Array.isArray(t) && t.includes("Recipe"))) return o as Ld;
      return walk((o as Ld)["@graph"]);
    }
    return null;
  };
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const r = walk(JSON.parse(m[1].replace(/[\u0000-\u001f]+/g, " ")));
      if (r) return r;
    } catch { /* uszkodzony blok */ }
  }
  return null;
}
const metaProp = (h: string, p: string) => decode(h.match(new RegExp(`<meta itemprop="${p}" content="([^"]*)"`))?.[1] || "");

export function siteOf(raw: string): { site: Site; url: string } | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const host = u.hostname.replace(/^www\./, "");
  const site = SITES.find((s) => s.host === host);
  if (!site || u.protocol !== "https:" || u.port || u.username || !site.path.test(u.pathname)) return null;
  return { site, url: u.origin + u.pathname };
}

export function parseRecipe(host: string, url: string, html: string): SiteRecipe | null {
  const h1 = text(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] || "");
  const r: SiteRecipe = { name: h1, url, site: host, time: 0, servings: 0, yield: "", kcal100: 0, rating: 0, votes: 0, comments: 0, ingredients: [] };
  if (host === "aniagotuje.pl") {
    r.ingredients = lists(between(html, 'id="recipeIngredients"', 'id="recipe'));
    r.time = minutes(metaProp(html, "totalTime")) || minutes(metaProp(html, "prepTime")) + minutes(metaProp(html, "cookTime"));
    Object.assign(r, portions(metaProp(html, "recipeYield")));
    const k = html.match(/W 100 g[\s\S]{0,400}?itemprop="calories">\s*(\d+)/);
    r.kcal100 = k ? +k[1] : 0;
    Object.assign(r, rated(html.match(/itemprop="ratingValue"[^>]*>\s*([\d.,]+)/)?.[1], html.match(/itemprop="ratingCount"[^>]*>\s*(\d+)/)?.[1], metaProp(html, "userInteractionCount")));
  } else if (host === "kwestiasmaku.com") {
    r.ingredients = lists(between(html, "field-name-field-skladniki", "group-przepis"));
    Object.assign(r, portions(between(html, "field-name-field-ilosc-porcji", "</div>")));
    Object.assign(r, rated(html.match(/itemprop="ratingValue">\s*([\d.,]+)/)?.[1], html.match(/itemprop="reviewCount">\s*(\d+)/)?.[1]));
  } else if (host === "mojewypieki.com") {
    r.ingredients = lists(html, /^składniki/i);
    // Moje Wypieki nie mają ocen, tylko komentarze
    r.comments = Math.round(num(html.match(/article__comments-number">\s*Komentarze\s*\((\d+)\)/)?.[1], 1e7));
  } else {
    const ld = ldRecipe(html);
    if (!ld) return null;
    r.name = text(String(ld.name || "")) || h1;
    const list = Array.isArray(ld.recipeIngredient) ? ld.recipeIngredient : [];
    r.ingredients = list.map((x) => splitIng(text(String(x)), host === "doradcasmaku.pl")).filter((i) => i.item);
    r.time = minutes(ld.totalTime) || minutes(ld.prepTime) + minutes(ld.cookTime);
    const ar = (ld.aggregateRating || {}) as Ld;
    Object.assign(r, rated(ar.ratingValue, ar.ratingCount ?? ar.reviewCount));
    Object.assign(r, portions(String((Array.isArray(ld.recipeYield) ? ld.recipeYield[0] : ld.recipeYield) ?? "")));
  }
  r.name = r.name.slice(0, 80);
  r.ingredients = r.ingredients.slice(0, 40);
  return r.name ? r : null;
}

export async function readRecipe(raw: string): Promise<SiteRecipe | null> {
  const s = siteOf(raw);
  if (!s) return null;
  const p = await get(s.url, s.site.host);
  // skasowany przepis serwis przekierowuje na inną stronę
  if (!p || !siteOf(p.url)) return null;
  return parseRecipe(s.site.host, p.url, p.html);
}
