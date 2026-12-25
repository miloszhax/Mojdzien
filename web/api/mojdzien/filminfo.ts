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

function json(body: unknown, status = 200, short = false): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      // short: Wikidata nie odpowiedziała (Kamil 2026-12-17: Jurassic Park bez serii przez tydzień w cache), więc tylko 10 min
      "Cache-Control": status !== 200 ? "no-store" : short ? "public, s-maxage=600" : "public, s-maxage=604800, stale-while-revalidate=604800",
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
const LOGO = /logo|title[_ ]?card|intertitle|wordmark|\.svg\b/i;

/** Obrazek strony o dokładnym tytule (np. „The Rookie season 1”). */
async function pageImg(lang: "en" | "pl", titles: string[]): Promise<string> {
  const sp = new URLSearchParams({ action: "query", format: "json", titles: titles.join("|"), prop: "pageimages", piprop: "thumbnail", pithumbsize: "342", pilicense: "any", redirects: "1" });
  const d = await getJson(`https://${lang}.wikipedia.org/w/api.php?${sp}`);
  const pages = Object.values(d?.query?.pages ?? {}) as any[];
  return String(pages.find((p) => p?.thumbnail?.source && !LOGO.test(p.thumbnail.source))?.thumbnail?.source || "");
}

/** Serial w TVmaze o dokładnie takiej nazwie (przy kilku: z roku premiery). */
async function tvShow(name: string, year: string): Promise<any> {
  const want = norm(name);
  if (!want) return null; // np. japoński tytuł oryginalny: TVmaze szukamy po polskim/angielskim
  const d = await getJson(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(name)}`);
  const hits = ((d ?? []) as any[]).map((x) => x?.show).filter((s) => s && norm(String(s.name || "")) === want);
  const show = hits.find((s) => !year || String(s.premiered || "").startsWith(year)) || hits[0];
  return show?.id ? show : null;
}

/** „44 min”, „1h 5min”, „1 h” → minuty. */
function minutes(s: unknown): number {
  const x = String(s ?? "").toLowerCase();
  const h = Number((/(\d+)\s*h/.exec(x) || [])[1]) || 0;
  const m = Number((/(\d+)\s*m/.exec(x) || [])[1]) || (h ? 0 : Number((/^\s*(\d+)\s*$/.exec(x) || [])[1]) || 0);
  const v = h * 60 + m;
  return v > 0 && v < 1000 ? v : 0;
}

/** Typowa długość odcinka bez reklam (IMDb przez Cinemeta). 0 = serial bez podanej długości; błąd sieci leci dalej. */
async function typicalRuntime(imdb: string, names: string[], year: string): Promise<number> {
  let id = /^tt\d+$/.test(imdb) ? imdb : "";
  for (const n of id ? [] : names) {
    const want = norm(n);
    if (!want) continue;
    const d = await getJson(`${CM}/catalog/series/top/search=${encodeURIComponent(n)}.json`);
    const m = ((d?.metas ?? []) as any[]).find((x) => norm(String(x?.name || "")) === want && (!year || String(x?.releaseInfo || x?.year || "").startsWith(year)));
    id = String(m?.imdb_id || m?.id || "");
    if (/^tt\d+$/.test(id)) break;
    id = "";
  }
  return id ? minutes((await getJson(`${CM}/meta/series/${id}.json`))?.meta?.runtime) : 0;
}

/**
 * Kamil 2026-12-25 („wpisuj tu minuty i godziny”): TVmaze przy serialach z telewizji podaje pasmo w ramówce razem
 * z reklamami (The Rookie: wszędzie 60 min, a odcinek ma ok. 44). Przeliczamy je według typowej długości z IMDb;
 * podwójny odcinek dostaje odpowiednio więcej. Wynik jest przybliżony (true), więc aplikacja pisze „ok.”.
 */
function realRuntime(slot: number, usual: number, typical: number): [number, boolean] {
  if (!slot || !usual || !typical || typical >= usual || typical < usual / 2) return [slot, false];
  if (slot <= typical * 1.1) return [slot, false]; // już dokładny czas
  return [Math.round((slot * typical) / usual), true];
}

/** Kamil 2026-12-19: po rozwinięciu sezonu nazwa i długość każdego odcinka. { "1": [[nr, nazwa, minuty, 1 = czas przybliżony], ...] } */
type Ep = [number, string, number, 1?];
async function tvEpisodes(names: string[], year: string): Promise<{ list: Record<string, Ep[]>; full: boolean } | null> {
  for (const n of names) {
    const show = await tvShow(n, year).catch(() => null);
    if (!show) continue;
    const out: Record<string, Ep[]> = {};
    for (const e of ((await getJson(`https://api.tvmaze.com/shows/${show.id}/episodes`)) ?? []) as any[]) {
      const sn = Number(e?.season);
      const nr = Number(e?.number);
      if (!(sn > 0) || !(nr > 0)) continue; // odcinki specjalne bez numeru pomijamy
      (out[sn] ||= []).push([nr, String(e?.name || "").slice(0, 150), Math.max(0, Math.min(999, Number(e?.runtime ?? show.averageRuntime) || 0))]);
    }
    const all = Object.values(out).flat();
    const cnt = new Map<number, number>();
    for (const e of all) if (e[2]) cnt.set(e[2], (cnt.get(e[2]) || 0) + 1);
    const usual = [...cnt].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;
    // serwisy streamingowe mają w TVmaze zwykle prawdziwe czasy; równe dla wszystkich odcinków to znów tylko zaokrąglenie
    let full = true;
    if (usual && (show.network || cnt.size === 1)) {
      const typical = await typicalRuntime(String(show.externals?.imdb || ""), names, year).catch(() => ((full = false), 0));
      for (const e of all) {
        const [m, approx] = realRuntime(e[2], usual, typical);
        e[2] = m;
        if (approx) e[3] = 1;
      }
    }
    return { list: out, full };
  }
  return null;
}

/** TVmaze (bez klucza): plakat serialu i liczba sezonów, które już wystartowały. */
async function tvmaze(name: string, year: string): Promise<{ img: string; seasons: number; eps: number[]; imdb: string } | null> {
  const show = await tvShow(name, year);
  if (!show) return null;
  const seasons = (await getJson(`https://api.tvmaze.com/shows/${show.id}/seasons`)) as any[];
  const today = new Date().toISOString().slice(0, 10);
  const started = (seasons ?? []).filter((x) => x?.premiereDate && String(x.premiereDate) <= today);
  // liczba odcinków w każdym sezonie (Kamil 2026-12-17: po rozwinięciu sezonów ile odcinków ma konkretny sezon)
  // TVmaze nie zawsze podaje episodeOrder (My Hero Academia: sezony 4, 5, 7, 8), więc liczymy z listy odcinków
  const per: Record<number, number> = {};
  try {
    for (const e of ((await getJson(`https://api.tvmaze.com/shows/${show.id}/episodes`)) ?? []) as any[]) {
      const n = Number(e?.season);
      if (n > 0 && e?.type !== "insignificant_special") per[n] = (per[n] || 0) + 1;
    }
  } catch {
    /* tylko episodeOrder */
  }
  const eps = started.map((x) => Number(x?.episodeOrder) > 0 ? Number(x.episodeOrder) : per[Number(x?.number)] || 0);
  const img = String(show.image?.original || show.image?.medium || "");
  return { img: /^https:\/\/static\.tvmaze\.com\//.test(img) ? img : "", seasons: started.length, eps, imdb: String(show.externals?.imdb || "") };
}

/** Liczba sezonów z infoboksu artykułu (num_seasons / liczba sezonów), aktualniejsza niż Wikidata i AI. */
async function infoboxSeasons(lang: "en" | "pl", title: string): Promise<number | null> {
  const sp = new URLSearchParams({ action: "query", format: "json", prop: "revisions", rvprop: "content", rvslots: "main", rvsection: "0", titles: title, redirects: "1" });
  const d = await getJson(`https://${lang}.wikipedia.org/w/api.php?${sp}`);
  const page = (Object.values(d?.query?.pages ?? {}) as any[])[0];
  const txt = String(page?.revisions?.[0]?.slots?.main?.["*"] ?? page?.revisions?.[0]?.["*"] ?? "");
  const m = /\|\s*(?:num_seasons|liczba sezonów|sezony)\s*=\s*(?:\{\{[^|}]*\|)?\s*(\d{1,3})/i.exec(txt);
  return m ? Number(m[1]) : null;
}

/** Strony, które nie są samym filmem/serialem: gry, książki, ścieżki dźwiękowe, całe serie (Kamil 2026-12-16: „Imperium kontratakuje” dostało grę na Atari, „Powrót Jedi” logo serii). */
const NOT_FILM =
  /\b(video ?game|game|soundtrack|score|novel|novelization|comic|comics|album|book|franchise|trilogy|saga|media|character|list of|gra( komputerowa| wideo)?|powiesc|komiks|sciezka|seria|trylogia|lista|postac)\b/;
const bare = (title: string) => norm(String(title || "").replace(/\s*\([^)]*\)\s*$/, ""));

async function searchPages(lang: "en" | "pl", q: string): Promise<any[]> {
  const sp = new URLSearchParams({
    action: "query",
    format: "json",
    generator: "search",
    gsrsearch: q,
    gsrlimit: "6",
    prop: "pageimages|pageprops",
    piprop: "thumbnail",
    pithumbsize: "342",
    pilicense: "any",
    ppprop: "wikibase_item",
  });
  const d = await getJson(`https://${lang}.wikipedia.org/w/api.php?${sp}`);
  const pages = Object.values(d?.query?.pages ?? {}) as any[];
  return pages.sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
}

async function wikiPage(lang: "en" | "pl", name: string, year: string, serial: boolean): Promise<{ img: string; qid: string; title: string } | null> {
  const kind = lang === "en" ? (serial ? "TV series" : "film") : serial ? "serial" : "film";
  const want = norm(name);
  const first = want.split(" ").slice(0, 2).join(" ");
  // podtytuł po „:” / „–” (np. „Star Wars: Episode V – The Empire Strikes Back” → „The Empire Strikes Back”), bo tak nazywa się artykuł
  const subRaw = name.split(/\s*[:–—]\s*|\s+-\s+/).pop() || "";
  const sub = subRaw !== name && norm(subRaw).length >= 4 ? norm(subRaw) : "";
  const SEASON = /\b(season|sezon)\b/;
  const score = (p: any): number => {
    const t = norm(String(p.title || "")), b = bare(p.title);
    const par = norm((/\(([^)]*)\)\s*$/.exec(String(p.title || "")) || ["", ""])[1]);
    if (SEASON.test(t) || NOT_FILM.test(par)) return -1;
    // serial nie bierze strony filmu i odwrotnie (Kamil 2026-12-18: Lost in Space 2018 dostawał plakat i oceny filmu z 1998)
    if (serial ? /\bfilm\b/.test(par) : /\b(tv|series|serial|miniseries|miniserial)\b/.test(par)) return -1;
    const img = p.thumbnail?.source && !LOGO.test(p.thumbnail.source) ? 0.5 : 0;
    const yr = year && par.includes(year) ? 1 : 0;
    if (b === want || (sub && b === sub) || (sub && b.endsWith(" " + sub))) return 3 + img + yr;
    if (NOT_FILM.test(t)) return -1;
    if (t.startsWith(first) || (sub && t.startsWith(sub))) return 1 + img;
    return -1;
  };
  let pages = await searchPages(lang, `${name} ${year} ${kind}`.trim());
  let best = pages.map((p) => ({ p, s: score(p) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s)[0];
  if (sub && (!best || best.s < 3)) {
    const more = await searchPages(lang, `${subRaw} ${year} ${kind}`.trim()).catch(() => []);
    pages = pages.concat(more);
    const b2 = more.map((p) => ({ p, s: score(p) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s)[0];
    if (b2 && (!best || b2.s > best.s)) best = b2;
  }
  const ok = best?.p;
  if (!ok) return null;
  const okImg = ok.thumbnail?.source && !LOGO.test(ok.thumbnail.source) ? String(ok.thumbnail.source) : "";
  // serial bez obrazka na stronie głównej (np. Suits): plakat pierwszego sezonu
  const seasonImg = okImg
    ? ""
    : String(
        pages
          .filter((p) => p.thumbnail?.source && norm(String(p.title || "")).startsWith(first) && SEASON.test(norm(String(p.title || ""))))
          .sort((a, b) => Number((norm(a.title).match(/\d+/) || [99])[0]) - Number((norm(b.title).match(/\d+/) || [99])[0]))[0]?.thumbnail?.source || "",
      );
  let img = okImg || seasonImg;
  // serial z logo zamiast plakatu (np. The Rookie): plakat pierwszego sezonu
  if (serial && !img) {
    const t = String(ok.title || "").replace(/\s*\((?:TV series|serial telewizyjny)\)$/i, "");
    const alt = await pageImg(lang, lang === "en" ? [`${t} season 1`, `${t} (season 1)`, `${ok.title} season 1`] : [`${t} (sezon 1)`]).catch(() => "");
    if (alt) img = alt;
  }
  return { img, qid: String(ok.pageprops?.wikibase_item || ""), title: String(ok.title || "") };
}

type Ser = { id: string; name: string };
/** Zbyt szerokie „serie” (całe uniwersum, fazy MCU), które skleiłyby różne filmy w jedną grupę. */
const WIDE_SER = /phase|faza|universe|uniwersum|cinematic|extended|franchise film|disney|pixar|marvel studios|dc films|animated|animowan|saga|lista|list of|productions?\b|entertainment|illumination|dreamworks|studio/i;

/** Oceny (P444) i serie (P179 „część serii”, Kamil 2026-12-16: „Szybko i wściekle” i „Za szybcy, za wściekli” mają być w grupie Szybcy i wściekli). */
/** Film animowany (Kamil 2026-12-18: osobna kategoria pojedynczych filmów animowanych): P31 „jest to” lub P136 „gatunek”. */
const ANIM = new Set(["Q202866", "Q29168811", "Q11425", "Q1361932", "Q20650540", "Q1107", "Q581714", "Q117467246"]);
function animOf(e: any): boolean {
  return [...((e?.claims?.P31 ?? []) as any[]), ...((e?.claims?.P136 ?? []) as any[])].some((c) => ANIM.has(String(c?.mainsnak?.datavalue?.value?.id || "")));
}

async function wikidata(qid: string): Promise<{ r: Record<string, string>; ser: Ser[]; ok: boolean; anim: boolean; imdb: string }> {
  if (!/^Q\d+$/.test(qid)) return { r: {}, ser: [], ok: true, anim: false, imdb: "" };
  let ok = true;
  const d = await getJson(`https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`);
  const e = d?.entities?.[qid];
  const ids = [...new Set(((e?.claims?.P179 ?? []) as any[]).map((c) => String(c?.mainsnak?.datavalue?.value?.id || "")).filter((x) => /^Q\d+$/.test(x)))].slice(0, 6);
  let ser: Ser[] = [];
  if (ids.length) {
    try {
      const sp = new URLSearchParams({ action: "wbgetentities", format: "json", ids: ids.join("|"), props: "labels", languages: "pl|en" });
      const L = await getJson(`https://www.wikidata.org/w/api.php?${sp}`);
      ser = ids
        .map((id) => ({ id, name: String(L?.entities?.[id]?.labels?.pl?.value || L?.entities?.[id]?.labels?.en?.value || "").slice(0, 80) }))
        .filter((x) => x.name && !WIDE_SER.test(x.name) && !WIDE_SER.test(String(L?.entities?.[x.id]?.labels?.en?.value || "")));
    } catch {
      // bez nazw: same identyfikatory też łączą filmy w grupę; odpowiedź krótko w cache, żeby nazwy doszły później
      ser = ids.map((id) => ({ id, name: "" }));
      ok = false;
    }
  }
  const imdb = String(((e?.claims?.P345 ?? []) as any[])[0]?.mainsnak?.datavalue?.value || "");
  return { r: ratingsOf(e), ser, ok, anim: animOf(e), imdb };
}

function ratingsOf(e: any): Record<string, string> {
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

/**
 * Ocena IMDb, gdy Wikidata jej nie ma (Kamil 2026-12-18: Mr. Robot i połowa seriali bez ocen; „spraw, aby każdy miał”).
 * Cinemeta (katalog Stremio, bez klucza) podaje imdbRating po identyfikatorze IMDb albo po wyszukaniu tytułu.
 */
const CM = "https://v3-cinemeta.strem.io";
async function cinemeta(imdb: string, names: string[], year: string, serial: boolean): Promise<string> {
  const type = serial ? "series" : "movie";
  const rate = (m: any) => {
    const v = Number(m?.imdbRating);
    return v > 0 && v <= 10 ? `${v.toFixed(1)}/10` : "";
  };
  if (/^tt\d+$/.test(imdb)) {
    const d = await getJson(`${CM}/meta/${type}/${imdb}.json`).catch(() => null);
    if (rate(d?.meta)) return rate(d.meta);
  }
  for (const n of names) {
    const want = norm(n);
    if (!want) continue;
    const d = await getJson(`${CM}/catalog/${type}/top/search=${encodeURIComponent(n)}.json`).catch(() => null);
    const hits = ((d?.metas ?? []) as any[]).filter((m) => norm(String(m?.name || "")) === want);
    const m = hits.find((x) => !year || String(x?.releaseInfo || x?.year || "").startsWith(year)) || hits[0];
    if (!m) continue;
    if (rate(m)) return rate(m);
    if (/^tt\d+$/.test(String(m.imdb_id || m.id || ""))) {
      const full = await getJson(`${CM}/meta/${type}/${m.imdb_id || m.id}.json`).catch(() => null);
      if (rate(full?.meta)) return rate(full.meta);
    }
  }
  return "";
}

/** Rotten Tomatoes i Metacritic z sekcji „Reception” angielskiej Wikipedii, gdy Wikidata ich nie ma. */
async function receptionScores(title: string): Promise<{ rt?: string; mc?: string }> {
  const sp = new URLSearchParams({ action: "query", format: "json", prop: "revisions", rvprop: "content", rvslots: "main", titles: title, redirects: "1" });
  const d = await getJson(`https://en.wikipedia.org/w/api.php?${sp}`);
  const page = (Object.values(d?.query?.pages ?? {}) as any[])[0];
  const txt = String(page?.revisions?.[0]?.slots?.main?.["*"] ?? "").replace(/<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>/g, "");
  const out: { rt?: string; mc?: string } = {};
  // tabela {{Television critical response}}: pierwszy sezon (RT1, MC1)
  const tr = /\|\s*RT1\s*=\s*(\d{1,3})\b/.exec(txt), tm = /\|\s*MC1\s*=\s*(\d{1,3})\b/.exec(txt);
  if (tr && +tr[1] <= 100) out.rt = `${+tr[1]}%`;
  if (tm && +tm[1] <= 100) out.mc = `${+tm[1]}/100`;
  if (out.rt && out.mc) return out;
  const rt = /Rotten Tomatoes[^.]{0,300}?\b(\d{1,3})\s*(?:%|percent)/i.exec(txt);
  if (!out.rt && rt && +rt[1] <= 100) out.rt = `${+rt[1]}%`;
  const mc = /Metacritic[^.]{0,300}?\b(?:score|rating)\b[^.]{0,60}?\b(\d{1,3})\s*(?:out of|\/)\s*100/i.exec(txt);
  if (!out.mc && mc && +mc[1] <= 100) out.mc = `${+mc[1]}/100`;
  return out;
}

export async function GET(req: Request): Promise<Response> {
  const u = new URL(req.url).searchParams;
  const t = (u.get("t") || "").trim().slice(0, 120);
  const o = (u.get("o") || "").trim().slice(0, 120);
  const y = (u.get("y") || "").replace(/\D/g, "").slice(0, 4);
  const serial = u.get("s") === "1";
  if (!t && !o) return json({ img: "", ratings: {} }, 400);
  if (u.get("ep") === "1") {
    try {
      const r = await tvEpisodes([...new Set([o, t, t.split(/\s*[:–—]\s*/)[0]].filter(Boolean))], y);
      return json({ list: r?.list || {} }, 200, !r?.full);
    } catch {
      return json({ list: {} }, 502);
    }
  }
  // angielska Wikipedia, a gdy tam brak plakatu albo strony: polska (plakat z jednej, oceny z drugiej)
  const page = { img: "", qid: "", title: "", lang: "" as "" | "en" | "pl" };
  for (const [lang, name] of [["en", o || t], ["pl", t]] as const) {
    if (!name || (page.img && page.qid)) continue;
    try {
      const p = await wikiPage(lang, name, y, serial);
      if (p) {
        page.img ||= p.img;
        page.qid ||= p.qid;
        if (!page.title) {
          page.title = p.title;
          page.lang = lang;
        }
      }
    } catch {
      /* następne źródło */
    }
  }
  if (!page.img && !page.qid && !serial) {
    const im = await cinemeta("", [...new Set([o, t].filter(Boolean))], y, false).catch(() => "");
    return json({ img: "", ratings: im ? { imdb: im } : {} });
  }
  // aktualna liczba sezonów (Kamil 2026-12-09: The Rookie ma 8, a pokazywało 6)
  let seasons: number | null = null;
  let eps: number[] = [];
  let tvImdb = "";
  if (serial) {
    try {
      let tm = null;
      for (const n of [...new Set([o, t, t.split(/\s*[:–—]\s*/)[0]].filter(Boolean))]) {
        tm = await tvmaze(n, y);
        if (tm) break;
      }
      if (tm) {
        if (tm.img && (!page.img || LOGO.test(page.img))) page.img = tm.img;
        if (tm.seasons > 0) seasons = tm.seasons;
        if (tm.eps.some((n) => n > 0)) eps = tm.eps;
        tvImdb = tm.imdb;
      }
    } catch {
      /* bez TVmaze */
    }
  }
  if (serial && !seasons && page.title && page.lang) {
    try {
      seasons = await infoboxSeasons(page.lang, page.title);
    } catch {
      /* bez sezonów */
    }
  }
  let r: Record<string, string> = {};
  let ser: Ser[] = [];
  let wd = true;
  let anim = false;
  let imdb = "";
  try {
    ({ r, ser, ok: wd, anim, imdb } = await wikidata(page.qid));
  } catch {
    wd = false; // bez ocen i serii; klient spróbuje jeszcze raz
  }
  // brakujące oceny z innych darmowych źródeł (Kamil 2026-12-18: każdy film i serial ma mieć oceny)
  const [im, rec] = await Promise.all([
    r.imdb ? Promise.resolve("") : cinemeta(imdb || tvImdb, [...new Set([o, t].filter(Boolean))], y, serial).catch(() => ""),
    (!r.rt || !r.mc) && page.lang === "en" && page.title ? receptionScores(page.title).catch(() => ({}) as { rt?: string; mc?: string }) : Promise.resolve({} as { rt?: string; mc?: string }),
  ]);
  if (im) r.imdb = im;
  if (!r.rt && rec.rt) r.rt = rec.rt;
  if (!r.mc && rec.mc) r.mc = rec.mc;
  console.log("filminfo", t || o, y, page.img ? "img" : "-", Object.keys(r).join(",") || "-", ser.map((x) => x.name).join("|"));
  return json({ img: page.img, ratings: r, ser, wd, anim, ...(seasons ? { seasons } : {}), ...(eps.length ? { eps } : {}) }, 200, !wd);
}
