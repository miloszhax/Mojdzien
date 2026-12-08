/* eslint-disable @typescript-eslint/no-explicit-any -- luźne odpowiedzi zewnętrznych API (TMDB, Wikidata), czytane defensywnie */
/**
 * Wyszukiwarka filmów i seriali dla zakładki „Filmy” w „Mój dzień”
 * (mojdzien-xi.vercel.app). GET ?q=tytuł zwraca do 6 pozycji:
 * tytuł, rodzaj, rok, reżyser (twórca serialu), czas trwania i platformy.
 *
 * Źródła:
 * - TMDB, jeśli ustawiono TMDB_API_KEY (klucz v3 albo token v4). Daje też
 *   aktualne platformy streamingowe w Polsce (dane JustWatch przez TMDB).
 * - Bez klucza: Wikidata (bez klucza). Rok, reżyser i czas są, a platformą
 *   jest tylko serwis, który film wydał (np. Netflix przy produkcjach Netflixa).
 *
 * Nie dotyka danych sklepu. Odpowiedzi są cache'owane na dobę.
 */


export type Film = {
  title: string;
  original?: string;
  type: "film" | "serial";
  year?: number | null;
  director?: string;
  runtime?: number | null;
  seasons?: number | null;
  platforms: string[];
};

import { askGemini, geminiKey } from "../../lib/gemini";

const UA = "mojdzien/1.0 (https://mojdzien-xi.vercel.app)";
const LIMIT = 8; // TMDB
const WD_LIMIT = 30; // Wikidata: cała seria (np. James Bond ma ok. 25 filmów)

function json(body: unknown, status = 200, cache = true): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cache ? "public, s-maxage=86400, stale-while-revalidate=86400" : "no-store",
    },
  });
}

async function getJson(url: string, headers: Record<string, string> = {}): Promise<any> {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json", ...headers }, cache: "no-store" });
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  return res.json();
}

/* ---------- TMDB ---------- */

async function tmdb(q: string, key: string): Promise<Film[]> {
  const bearer = key.startsWith("eyJ");
  const auth: Record<string, string> = bearer ? { Authorization: `Bearer ${key}` } : {};
  const u = (path: string, params: Record<string, string>) => {
    const sp = new URLSearchParams({ language: "pl-PL", ...params, ...(bearer ? {} : { api_key: key }) });
    return `https://api.themoviedb.org/3${path}?${sp}`;
  };
  const search = await getJson(u("/search/multi", { query: q, include_adult: "false" }), auth);
  const hits = ((search?.results ?? []) as any[]).filter((r) => r.media_type === "movie" || r.media_type === "tv").slice(0, LIMIT);
  const out = await Promise.all(
    hits.map(async (h): Promise<Film | null> => {
      try {
        const d = await getJson(u(`/${h.media_type}/${h.id}`, { append_to_response: "credits,watch/providers" }), auth);
        const pl = d?.["watch/providers"]?.results?.PL ?? {};
        const platforms = [...new Set(((pl.flatrate ?? []) as any[]).map((p) => String(p.provider_name)))];
        if (h.media_type === "movie") {
          const dirs = ((d?.credits?.crew ?? []) as any[]).filter((c) => c.job === "Director").map((c) => c.name);
          return {
            title: d.title || h.title,
            original: d.original_title,
            type: "film",
            year: d.release_date ? Number(String(d.release_date).slice(0, 4)) : null,
            director: dirs.slice(0, 2).join(", "),
            runtime: d.runtime || null,
            seasons: null,
            platforms,
          };
        }
        return {
          title: d.name || h.name,
          original: d.original_name,
          type: "serial",
          year: d.first_air_date ? Number(String(d.first_air_date).slice(0, 4)) : null,
          director: ((d.created_by ?? []) as any[]).map((c) => c.name).slice(0, 2).join(", "),
          runtime: (d.episode_run_time ?? [])[0] || d.last_episode_to_air?.runtime || null,
          seasons: d.number_of_seasons || null,
          platforms,
        };
      } catch {
        return null;
      }
    }),
  );
  return out.filter((f): f is Film => !!f);
}

/* ---------- Wikidata ---------- */

const FILM = new Set(["Q11424", "Q24869", "Q506240", "Q202866", "Q229390", "Q93204", "Q20650540", "Q18011172"]);
const SERIES = new Set(["Q5398426", "Q581714", "Q1259759", "Q526877", "Q63952888", "Q117467246", "Q21191270", "Q15416"]);
const STREAMING = /netflix|disney\+|prime video|amazon studios|apple tv|hbo|\bmax\b|skyshowtime|canal\+|player|viaplay|paramount\+|hulu|peacock/i;
const WD = "https://www.wikidata.org/w/api.php";

function ids(claims: any, prop: string): string[] {
  return ((claims?.[prop] ?? []) as any[]).map((c) => c?.mainsnak?.datavalue?.value?.id).filter(Boolean);
}
function year(claims: any, prop: string): number | null {
  const ys = ((claims?.[prop] ?? []) as any[])
    .map((c) => Number(String(c?.mainsnak?.datavalue?.value?.time ?? "").slice(1, 5)))
    .filter((y) => y > 1800);
  return ys.length ? Math.min(...ys) : null;
}
function minutes(claims: any): number | null {
  for (const c of (claims?.P2047 ?? []) as any[]) {
    const v = c?.mainsnak?.datavalue?.value;
    const n = Number(v?.amount);
    if (!(n > 0)) continue;
    const unit = String(v?.unit ?? "");
    if (unit.endsWith("/Q25235")) return Math.round(n * 60); // godziny
    if (unit.endsWith("/Q11574")) return Math.round(n / 60); // sekundy
    return Math.round(n);
  }
  return null;
}
function label(e: any): string {
  return e?.labels?.pl?.value || e?.labels?.en?.value || "";
}
async function entities(list: string[]): Promise<Record<string, any>> {
  const chunks: string[][] = [];
  for (let i = 0; i < Math.min(list.length, 150); i += 50) chunks.push(list.slice(i, i + 50));
  const parts = await Promise.all(
    chunks.map(async (c) => {
      const sp = new URLSearchParams({ action: "wbgetentities", ids: c.join("|"), props: "claims|labels", languages: "pl|en", format: "json" });
      return ((await getJson(`${WD}?${sp}`))?.entities ?? {}) as Record<string, any>;
    }),
  );
  return Object.assign({}, ...parts);
}
/** Pozycje, które mają „część serii” (P179) = seria. */
async function partsOf(seriesId: string): Promise<string[]> {
  const sp = new URLSearchParams({ action: "query", list: "search", srsearch: `haswbstatement:P179=${seriesId}`, srnamespace: "0", srlimit: "50", format: "json" });
  try {
    return (((await getJson(`${WD}?${sp}`))?.query?.search ?? []) as any[]).map((s) => String(s.title)).filter((t) => /^Q\d+$/.test(t));
  } catch {
    return [];
  }
}

function norm(t: string): string {
  return t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}
function kindOf(e: any): Film["type"] | null {
  const kinds = ids(e.claims, "P31");
  if (kinds.includes("Q5")) return null; // osoba
  if (kinds.some((k) => SERIES.has(k))) return "serial";
  if (kinds.some((k) => FILM.has(k))) return "film";
  // Wikidata często podaje węższy rodzaj (np. „film o superbohaterach”): rozpoznaj po cechach.
  if (e.claims?.P2437 || (e.claims?.P580 && e.claims?.P449)) return "serial";
  if (e.claims?.P57 && (e.claims?.P577 || e.claims?.P2047)) return "film";
  return null;
}
function score(e: any, q: string): number {
  const nq = norm(q);
  const names = [e?.labels?.pl?.value, e?.labels?.en?.value, ((e.claims?.P1476 ?? []) as any[])[0]?.mainsnak?.datavalue?.value?.text]
    .filter(Boolean)
    .map((t: string) => norm(t));
  if (names.includes(nq)) return 0;
  if (names.some((n) => n.startsWith(nq))) return 1;
  if (names.some((n) => n.includes(nq))) return 2;
  return 3;
}

async function wikidata(q: string): Promise<Film[]> {
  const search = async (language: string) => {
    const sp = new URLSearchParams({ action: "wbsearchentities", search: q, language, uselang: language, type: "item", limit: "20", format: "json" });
    return ((await getJson(`${WD}?${sp}`))?.search ?? []) as any[];
  };
  const [pl, en] = await Promise.all([search("pl"), search("en").catch(() => [])]);
  const order = [...new Set([...pl, ...en].map((s) => String(s.id)))].slice(0, 40);
  const ents = await entities(order);
  type Pick = { id: string; e: any; i: number; type: Film["type"]; s: number; y: number; inSeries: boolean };
  const yearOf = (e: any) => year(e.claims, "P577") ?? year(e.claims, "P580") ?? 9999;
  const found: Pick[] = [];
  // Serie pasujące do zapytania: „James Bond” to seria, a nie tytuł filmu, więc dobieramy jej części.
  const seriesCand = new Set<string>();
  order.forEach((id, i) => {
    const e = ents[id];
    if (!e) return;
    const s = score(e, q);
    const type = kindOf(e);
    if (type) {
      if (s < 3) found.push({ id, e, i, type, s, y: yearOf(e), inSeries: false });
      if (s < 2) for (const sid of ids(e.claims, "P179")) seriesCand.add(sid);
    } else if (s < 2 && !ids(e.claims, "P31").includes("Q5")) {
      seriesCand.add(id);
      for (const sid of [...ids(e.claims, "P179"), ...ids(e.claims, "P8345")]) seriesCand.add(sid);
    }
  });
  const missing = [...seriesCand].filter((id) => !ents[id]);
  Object.assign(ents, await entities(missing));
  // Tylko serie, których nazwa pasuje (bez tego „Iron Man” wciągnąłby całą fazę MCU).
  const series = [...seriesCand].filter((id) => ents[id] && !kindOf(ents[id]) && score(ents[id], q) < 3).slice(0, 4);
  const memberIds = new Set<string>();
  const lists = await Promise.all(series.map(partsOf));
  series.forEach((sid, k) => {
    for (const id of [...ids(ents[sid].claims, "P527"), ...lists[k]]) memberIds.add(id);
  });
  const known = new Set(found.map((f) => f.id));
  const extra = [...memberIds].filter((id) => !known.has(id)).slice(0, 100);
  const extraEnts = await entities(extra.filter((id) => !ents[id]));
  Object.assign(ents, extraEnts);
  for (const f of found) if (memberIds.has(f.id)) f.inSeries = true;
  extra.forEach((id, k) => {
    const e = ents[id];
    const type = e && kindOf(e);
    if (type) found.push({ id, e, i: 1000 + k, type, s: score(e, q), y: yearOf(e), inSeries: true });
  });
  const rank = (p: Pick) => (p.inSeries ? 0 : p.s < 2 ? 1 : 2);
  const picked = found
    .sort((a, b) => rank(a) - rank(b) || (a.type === b.type ? 0 : a.type === "film" ? -1 : 1) || a.y - b.y || a.i - b.i)
    .slice(0, WD_LIMIT);
  const people = new Set<string>();
  for (const { e, type } of picked) {
    for (const id of ids(e.claims, type === "serial" ? "P170" : "P57").slice(0, 2)) people.add(id);
    if (type === "serial" && !ids(e.claims, "P170").length) for (const id of ids(e.claims, "P57").slice(0, 2)) people.add(id);
    for (const id of [...ids(e.claims, "P750"), ...ids(e.claims, "P449")]) people.add(id);
  }
  const names = await entities([...people]);
  return picked.map(({ e, type }) => {
    let dirIds = ids(e.claims, type === "serial" ? "P170" : "P57");
    if (!dirIds.length) dirIds = ids(e.claims, "P57");
    const orig = ((e.claims?.P1476 ?? []) as any[])[0]?.mainsnak?.datavalue?.value?.text;
    const platforms = [...new Set([...ids(e.claims, "P750"), ...ids(e.claims, "P449")].map((id) => label(names[id])).filter((n) => STREAMING.test(n)))];
    return {
      title: label(e) || orig || "",
      original: orig || e?.labels?.en?.value || "",
      type,
      year: year(e.claims, "P577") ?? year(e.claims, "P580"),
      director: dirIds.slice(0, 2).map((id) => label(names[id])).filter(Boolean).join(", "),
      runtime: minutes(e.claims),
      seasons: type === "serial" ? ((e.claims?.P2437 ?? []) as any[])[0]?.mainsnak?.datavalue?.value?.amount ? Number(e.claims.P2437[0].mainsnak.datavalue.value.amount) : null : null,
      platforms,
    };
  });
}

/* ---------- Gemini: zna całe serie i polskie tytuły części (np. Batman, Avengers, James Bond) ---------- */
export function filmPrompt(q: string): string {
  return (
    `Kamil wpisał tytuł filmu lub serialu: "${q.replace(/"/g, "'")}". Podaj tylko POPULARNE, szeroko znane pasujące filmy lub seriale (najwyżej 12). ` +
    "Jeśli to seria, franczyza albo postać (np. Batman, Avengers, James Bond, Harry Potter, Szybcy i wściekli), podaj jej główne, popularne części po kolei według roku; pomiń mało znane wersje, stare seriale, animacje telewizyjne i niszowe spin-offy (chyba że wpisano je wprost), " +
    "każdą z jej PEŁNYM, rozróżniającym tytułem (np. „Batman: Powrót”, „Batman Forever”, „Mroczny Rycerz”), nigdy kilka razy sam ten sam tytuł bez rozróżnienia; najpierw filmy kinowe, potem najpopularniejsze seriale. " +
    'Zwróć wyłącznie JSON: {"results":[{"title":"tytuł używany w Polsce","original":"tytuł oryginalny","type":"film" albo "serial","year":rok premiery (liczba),' +
    '"director":"reżyser (dla serialu twórca)","runtime":czas w minutach (dla serialu typowa długość odcinka),"seasons":liczba sezonów albo null,' +
    '"platforms":["serwisy streamingowe w Polsce, na których jest w abonamencie, np. Netflix, Disney+, Max, Prime Video, SkyShowtime, Canal+, Player, Apple TV+; pusta lista, jeśli nie wiesz"]}]}. ' +
    "Pomiń pozycje, których nie jesteś pewien. Nie wymyślaj tytułów."
  );
}

async function gemini(q: string): Promise<Film[]> {
  const v = (await askGemini([{ text: filmPrompt(q) }])) as { results?: unknown[] };
  const s = (x: unknown, n: number) => String(x ?? "").trim().slice(0, n);
  const n = (x: unknown) => {
    const v2 = parseInt(String(x), 10);
    return v2 > 0 ? v2 : null;
  };
  const seen = new Set<string>();
  return (Array.isArray(v?.results) ? v.results : [])
    .slice(0, 12)
    .map((r) => {
      const o = (r || {}) as Record<string, unknown>;
      return {
        title: s(o.title, 120),
        original: s(o.original, 120),
        type: o.type === "serial" ? "serial" : "film",
        year: n(o.year),
        director: s(o.director, 120),
        runtime: n(o.runtime),
        seasons: n(o.seasons),
        platforms: (Array.isArray(o.platforms) ? o.platforms : []).map((x) => s(x, 40)).filter(Boolean).slice(0, 8),
      } as Film;
    })
    .filter((f) => {
      const k = `${f.title.toLowerCase()}|${f.year}|${f.type}`;
      if (!f.title || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

/** Dokłada z Wikidata pozycje nowsze niż najnowsza znana AI (te same serie), których AI nie podało. */
function addNewer(ai: Film[], wd: Film[]): Film[] {
  const maxY = Math.max(0, ...ai.map((f) => f.year || 0));
  if (!maxY || !wd.length) return ai;
  const key = (t?: string) => norm(String(t || "")).replace(/[^a-z0-9ąćęłńóśźż]/g, "");
  const have = new Set(ai.flatMap((f) => [key(f.title), key(f.original)]).filter(Boolean));
  const add = wd.filter((f) => (f.year || 0) > maxY && f.title && !have.has(key(f.title)) && !have.has(key(f.original))).slice(0, 4);
  return add.length ? [...ai, ...add].sort((a, b) => (a.type === b.type ? 0 : a.type === "film" ? -1 : 1) || (a.year || 9999) - (b.year || 9999)) : ai;
}

/** Pojedyncze sezony seriali (Wikidata ma je jako osobne pozycje, np. „Suits, season 2”) nie są wynikami. */
const SEASON_RX = /(^|[\s,:(-])(season|sezon)\s*(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b|\b(season|sezon)\s*\d+/i;
const noSeasons = (l: Film[]) => l.filter((f) => !SEASON_RX.test(f.title) && !SEASON_RX.test(f.original || ""));

export async function GET(req: Request): Promise<Response> {
  const q = (new URL(req.url).searchParams.get("q") || "").trim().slice(0, 100);
  if (q.length < 2) return json({ results: [] }, 400, false);
  const key = (process.env.TMDB_API_KEY || "").trim();
  if (key) {
    try {
      const results = await tmdb(q, key);
      if (results.length) return json({ source: "tmdb", results: noSeasons(results) });
    } catch {
      /* spróbuj Wikidata */
    }
  }
  if (geminiKey()) {
    // Wikidata równolegle: AI nie zna części z ostatnich miesięcy (np. Igrzyska śmierci: Słoneczny poranek żniw, 2026).
    const wdP = Promise.race([wikidata(q), new Promise<Film[]>((ok) => setTimeout(() => ok([]), 9000))]).catch(() => [] as Film[]);
    try {
      const results = await gemini(q);
      if (results.length) return json({ source: "ai", results: noSeasons(addNewer(results, await wdP)) });
    } catch {
      /* spróbuj Wikidata */
    }
  }
  try {
    return json({ source: "wikidata", results: noSeasons(await wikidata(q)) });
  } catch {
    return json({ results: [], error: "Nie udało się wyszukać" }, 502, false);
  }
}
