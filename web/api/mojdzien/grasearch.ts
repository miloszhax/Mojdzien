/* eslint-disable @typescript-eslint/no-explicit-any -- luźne odpowiedzi Wikipedii i Wikidata, czytane defensywnie */
/**
 * Wyszukiwarka w zakładce „Gry” (jak w Filmach): GET ?q=tytuł
 * → { list: [{ title, year, platforms[], img, ratings: { mc?: "86", oc?: "88" }, series, dev, qid }] }
 *
 * Bez kluczy: Wikidata (gry wideo P31=Q7889 pasujące do tekstu; rok P577, platformy P400,
 * seria P179, oceny P444 z P447: Metacritic, OpenCritic), okładka z angielskiej
 * (potem polskiej) Wikipedii przez pageimages (okładki gier mają licencje niewolne).
 * Gdy wyniki mają serię, dokładane są jej pozostałe gry (P179). Brak okładki w Wikipedii: okładka ze Steam.
 * Wyniki: najpierw pasujące tytułem, najpopularniejsze (liczba wersji językowych Wikipedii),
 * do 16, potem po kolei wg serii i roku wydania. Cache na CDN 7 dni.
 */

const UA = "mojdzien/1.0 (https://mojdzienn.vercel.app)";
const WD = "https://www.wikidata.org/w/api.php";
const BY: Record<string, "mc" | "oc"> = { Q150248: "mc", Q21039459: "oc" };
// krótkie nazwy platform z etykiet Wikidata
const SHORT: [RegExp, string][] = [
  [/windows|^pc$|personal computer/i, "PC"], [/macos|mac os|macintosh/i, "Mac"], [/android/i, "Android"], [/^ios$|iphone|ipados/i, "iOS"], [/java.*micro|j2me/i, "Telefon (Java)"], [/przeglądarka|web browser/i, "Przeglądarka"], [/playstation\s*(\d)/i, "PS$1"],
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
const isGame = (e: any) => ids(e, "P31").includes("Q7889") || ids(e, "P400").length > 0;
// Wikidata trzyma część nazw tylko jako etykietę „mul” (wspólną dla języków), np. Plants vs. Zombies 2
const label = (e: any) => String(e?.labels?.pl?.value || e?.labels?.en?.value || e?.labels?.mul?.value || "");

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

/** Okładka ze Steam dla gry o dokładnie tym tytule: pionowa (library_600x900), a gdy jej brak, pozioma (header). */
async function steamCover(title: string): Promise<string> {
  if (!title) return "";
  try {
    const s = await getJson(`https://store.steampowered.com/api/storesearch/?${new URLSearchParams({ term: title, cc: "pl", l: "english" })}`);
    // dokładny tytuł albo tytuł z dopiskiem Steama („Kingdom Rush Frontiers - Tower Defense”)
    const L = ((s?.items ?? []) as any[]).filter((x) => Number.isInteger(x?.id));
    const it = L.find((x) => norm(String(x?.name || "")) === norm(title)) || L.find((x) => steamBase(String(x?.name || "")) === dupKey(title));
    if (!it) return "";
    return steamImg(it.id);
  } catch {
    return "";
  }
}
// tytuł ze Steama bez dopisków: „ - Tower Defense”, ™/®, wydania (GOTY, Deluxe…)
const steamTitle = (n: string) =>
  n.split(/\s+[-–—]\s+/)[0].replace(/[™®©]/g, "").replace(/:?\s+(goty|game of the year|deluxe|standard|complete|definitive|gold|ultimate)( edition)?$/i, "").trim();
const steamBase = (n: string) => dupKey(steamTitle(n));
// klucz do porównań: bez dopisków typu „TD”, „HD” na końcu (Kingdom Rush 5: Alliance = Alliance TD)
const dupKey = (t: string) => norm(t).replace(/(\s(td|hd))+$/, "");
async function steamImg(id: number): Promise<string> {
  const base = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/`;
  const ok = async (u: string) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 4000);
    try {
      return (await fetch(u, { method: "HEAD", signal: ctl.signal })).ok;
    } catch {
      return false;
    } finally {
      clearTimeout(t);
    }
  };
  if (await ok(base + "library_600x900.jpg")) return base + "library_600x900.jpg";
  // nowsze gry (np. Kingdom Rush 6) mają grafiki pod adresem z hashem: bierzemy header_image ze Steama
  try {
    const d = await getJson(`https://store.steampowered.com/api/appdetails?appids=${id}&filters=basic`);
    const h = String(d?.[id]?.data?.header_image || "").replace(/^https:\/\/[a-z.]*steamstatic\.com\//, "https://shared.akamai.steamstatic.com/").replace(/\?.*$/, "");
    if (h.startsWith(base) && (await ok(h))) return h;
  } catch {
    /* zostaje zwykły header */
  }
  return (await ok(base + "header.jpg")) ? base + "header.jpg" : "";
}

/**
 * Sklep (launcher), w którym gra faktycznie jest (Kamil 2026-12-10: Lego Fortnite to Epic, nie Steam).
 * Steam: identyfikator Steam (P1733) albo ten sam tytuł w wyszukiwarce Steama (krok 3e).
 * Inaczej dystrybutor (P750) / wydawca (P123), GOG (P2725), a gra bez PC: sklep konsoli. "" = nie wiadomo.
 */
function storeOf(e: any, plats: string[], names: Record<string, string>): string {
  const has = (p: string) => ((e?.claims?.[p] ?? []) as any[]).length > 0;
  if (has("P1733")) return "Steam";
  const dist = ids(e, "P750").map((i) => names[i] || "").join(" | ");
  const pub = ids(e, "P123").map((i) => names[i] || "").join(" | ");
  if (/epic games/i.test(dist + " | " + pub)) return "Epic Games";
  if (has("P2725") || /\bgog\b/i.test(dist)) return "GOG";
  if (/\bea app\b|\borigin\b/i.test(dist)) return "EA app";
  if (/ubisoft connect|uplay/i.test(dist)) return "Ubisoft Connect";
  if (/battle\.net/i.test(dist)) return "Battle.net";
  if (/rockstar games launcher/i.test(dist)) return "Rockstar";
  if (/microsoft store|xbox app/i.test(dist)) return "Xbox app";
  if (plats.includes("PC")) return "";
  // Kamil 2026-12-19: gry z Google Play (identyfikator Google Play P3418 albo Android bez PC)
  if (has("P3418") || (plats.includes("Android") && !plats.some((p) => /^(PS\d|Switch|Xbox)/i.test(p)))) return "Google Play";
  if (plats.some((p) => /^PS\d/.test(p))) return "PlayStation Store";
  if (plats.some((p) => /^Switch/.test(p))) return "Nintendo eShop";
  if (plats.some((p) => /^Xbox/i.test(p))) return "Xbox Store";
  if (plats.some((p) => /android|ios/i.test(p))) return "Telefon (sklep z aplikacjami)";
  return "";
}

/** Pierwszy twórca gry ze Steama (appdetails.developers). */
async function steamDev(id: number): Promise<string> {
  try {
    const d = await getJson(`https://store.steampowered.com/api/appdetails?appids=${id}&l=english`);
    return String(d?.[id]?.data?.developers?.[0] || "").slice(0, 80);
  } catch {
    return "";
  }
}

export async function GET(req: Request): Promise<Response> {
  const q = (new URL(req.url).searchParams.get("q") || "").trim().slice(0, 100);
  if (q.length < 2) return json({ list: [] });
  try {
    // 1) gry wideo pasujące do tekstu (nazwy i aliasy, każdy język)
    // dwa wyszukiwania: gry wideo (P31=Q7889) i wszystko, co ma platformę (P400), bo część gier ma inny P31 (np. Plants vs. Zombies 2)
    const srch = (filter: string) =>
      getJson(`${WD}?${new URLSearchParams({ action: "query", format: "json", list: "search", srlimit: "25", srsearch: `${q} ${filter}` })}`)
        .then((d) => ((d?.query?.search ?? []) as any[]).map((x) => String(x.title)).filter((t) => /^Q\d+$/.test(t)))
        .catch(() => [] as string[]);
    // trzecie: gry z Google Play (P3418), żeby gry na telefon też się znajdowały (Kamil 2026-12-19)
    const [qa, qb, qc] = await Promise.all([srch("haswbstatement:P31=Q7889"), srch("haswbstatement:P400"), srch("haswbstatement:P3418")]);
    const qids = [...new Set([...qa, ...qc.slice(0, 10), ...qb])].slice(0, 50);
    if (!qids.length) return json({ list: [] });
    const ent = await getJson(
      `${WD}?${new URLSearchParams({ action: "wbgetentities", format: "json", ids: qids.join("|"), props: "labels|claims|sitelinks", languages: "pl|en|mul" })}`,
    );
    const E: any[] = qids.map((id) => ent?.entities?.[id]).filter((e) => e && label(e) && isGame(e));
    const nq = norm(q);
    const pop = (e: any) => Object.keys(e?.sitelinks ?? {}).filter((k) => k.endsWith("wiki")).length;
    const hit = (e: any) => (norm(label(e)).includes(nq) || norm(String(e?.labels?.en?.value || e?.labels?.mul?.value || "")).includes(nq) ? 0 : 1);
    // bez mało znanych pozycji, chyba że tytuł zawiera wpisany tekst (Kamil: Kingdom Rush ma pokazać wszystkie 6 części)
    const top = E.filter((e) => pop(e) >= 3 || hit(e) === 0 || E.length < 6)
      .sort((a, b) => hit(a) - hit(b) || pop(b) - pop(a))
      .slice(0, 16);
    // 1b) cała seria: pozostałe gry z tą samą serią (P179) dwóch najczęstszych serii wyników (każda seria, nie tylko Kingdom Rush), też te bez wpisanego tekstu w tytule
    const serCount: Record<string, number> = {};
    top.forEach((e) => ids(e, "P179").slice(0, 1).forEach((x) => (serCount[x] = (serCount[x] ?? 0) + 1)));
    const sers = Object.entries(serCount).sort((a, b) => b[1] - a[1]).slice(0, 2).map((x) => x[0]);
    await Promise.all(
      sers.map(async (ser) => {
        try {
          const ss = await getJson(
            `${WD}?${new URLSearchParams({ action: "query", format: "json", list: "search", srlimit: "30", srsearch: `haswbstatement:P179=${ser}` })}`,
          );
          const have = new Set(top.map((e) => e.id));
          const extra = ((ss?.query?.search ?? []) as any[]).map((x) => String(x.title)).filter((t) => /^Q\d+$/.test(t) && !have.has(t)).slice(0, 20);
          if (!extra.length) return;
          const ex = await getJson(
            `${WD}?${new URLSearchParams({ action: "wbgetentities", format: "json", ids: extra.join("|"), props: "labels|claims|sitelinks", languages: "pl|en|mul" })}`,
          );
          extra.forEach((id) => {
            const e = ex?.entities?.[id];
            if (e && label(e) && ids(e, "P179").includes(ser) && isGame(e) && !top.some((t) => t.id === id)) top.push(e);
          });
        } catch {
          /* bez rozszerzenia tej serii */
        }
      }),
    );
    // 2) nazwy platform i serii
    const more = [...new Set(top.flatMap((e) => [...ids(e, "P400"), ...ids(e, "P179").slice(0, 1), ...ids(e, "P178").slice(0, 1), ...ids(e, "P750").slice(0, 4), ...ids(e, "P123").slice(0, 2)]))].slice(0, 50);
    const names: Record<string, string> = {};
    if (more.length) {
      const m = await getJson(`${WD}?${new URLSearchParams({ action: "wbgetentities", format: "json", ids: more.join("|"), props: "labels", languages: "pl|en|mul" })}`);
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
    // 3b) brak okładki w Wikipedii (np. Kingdom Rush Frontiers): okładka ze Steam
    const steam = await Promise.all(
      top.map((e) => ((en[e.id] && ie[en[e.id]]) || (pl[e.id] && ip[pl[e.id]]) ? "" : steamCover(String(e?.labels?.en?.value || e?.labels?.mul?.value || label(e))))),
    );
    const list = top.map((e, i) => {
      const plats = [...new Set(ids(e, "P400").map((p) => short(names[p] || "")).filter(Boolean))].slice(0, 8);
      const ser = ids(e, "P179")[0];
      return {
        qid: e.id,
        title: label(e).slice(0, 120),
        year: year(e),
        platforms: plats,
        img: (en[e.id] && ie[en[e.id]]) || (pl[e.id] && ip[pl[e.id]]) || steam[i] || "",
        ratings: ratings(e),
        series: ser ? names[ser] || "" : "",
        dev: names[ids(e, "P178")[0]] || "",
        store: storeOf(e, plats, names),
      };
    });
    // ten sam tytuł dwa razy w Wikidata (np. Garden Warfare): zostaje pozycja z okładką i ocenami
    for (let i = list.length - 1; i >= 0; i--) {
      const j = list.findIndex((y) => norm(y.title) === norm(list[i].title));
      if (j === i) continue;
      const score = (x: (typeof list)[number]) => (x.img ? 2 : 0) + Object.keys(x.ratings).length + x.platforms.length / 100;
      if (score(list[i]) > score(list[j])) list[j] = list[i];
      list.splice(i, 1);
    }
    // 3c) części, których nie ma w Wikidata (np. Kingdom Rush 5: Alliance): gry ze Steama z wpisanym tekstem w tytule
    let stItems: any[] = [];
    try {
      const st = await getJson(`https://store.steampowered.com/api/storesearch/?${new URLSearchParams({ term: q, cc: "pl", l: "english" })}`);
      stItems = ((st?.items ?? []) as any[]).filter((x) => Number.isInteger(x?.id));
      const have = new Set(list.map((x) => dupKey(x.title)));
      const add = ((st?.items ?? []) as any[])
        .filter((x) => Number.isInteger(x?.id) && (!x.type || x.type === "app") && !/soundtrack|\bost\b|demo|artbook|upgrade|\bdlc\b|\bpack\b|bundle|season pass|expansion/i.test(String(x?.name || "")))
        .map((x) => ({ id: x.id as number, title: steamTitle(String(x.name)), k: steamBase(String(x.name)) }))
        .filter((x) => x.k.includes(nq) && !have.has(x.k))
        .slice(0, 6);
      const imgs = await Promise.all(add.map((x) => steamImg(x.id)));
      add.forEach((x, i) => {
        if (have.has(x.k)) return;
        have.add(x.k);
        const ser = list.find((y) => y.series && x.k.includes(norm(y.series)))?.series || "";
        list.push({ qid: "steam" + x.id, title: x.title.slice(0, 120), year: null, platforms: ["PC"], img: imgs[i], ratings: {}, series: ser, store: "Steam", dev: list.find((y) => y.series && y.series === ser && y.dev)?.dev || "" });
      });
    } catch {
      /* bez Steama */
    }
    // 3e) gra jest na Steamie (ten sam tytuł w wyszukiwarce Steama), to launcher Steam
    list.forEach((x) => {
      if (stItems.some((s) => steamBase(String(s?.name || "")) === dupKey(x.title))) x.store = "Steam";
    });
    // 3d) twórcy ze Steama, gdy Wikidata ich nie zna (Kamil 2026-12-09: Diner Bros bez twórców)
    await Promise.all(
      list
        .filter((x) => !x.dev)
        .sort((a, b) => Number(dupKey(b.title) === dupKey(q)) - Number(dupKey(a.title) === dupKey(q)))
        .slice(0, 6)
        .map(async (x) => {
          const id = x.qid.startsWith("steam") ? Number(x.qid.slice(5)) : stItems.find((s) => steamBase(String(s?.name || "")) === dupKey(x.title))?.id;
          if (id) x.dev = await steamDev(id);
        }),
    );
    // gra bez serii w Wikidata, a z nazwą serii w tytule (Kingdom Rush 6) trafia do tej serii
    const serNames = [...new Set(list.map((x) => x.series).filter(Boolean))].sort((a, b) => b.length - a.length);
    list.forEach((x) => {
      if (!x.series) x.series = serNames.find((n) => norm(x.title).includes(norm(n))) || "";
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
