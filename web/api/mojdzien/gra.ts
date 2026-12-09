/**
 * Ceny gier: GET ?q=tytuł -> {results:[{title, steamId, image, steam, deals}]}
 * steam: cena w Steam (Polska, PLN) z rabatem; deals: najtańsze oferty z CheapShark (USD, sklepy PC).
 */

const UA = "mojdzien/1.0 (https://mojdzienn.vercel.app)";
let stores: Record<string, string> | null = null;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "public, max-age=300", "X-Robots-Tag": "noindex" } });
}

async function get(url: string): Promise<unknown> {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  return r.json();
}

async function storeNames(): Promise<Record<string, string>> {
  if (stores) return stores;
  try {
    const list = (await get("https://www.cheapshark.com/api/1.0/stores")) as { storeID: string; storeName: string }[];
    stores = Object.fromEntries(list.map((x) => [x.storeID, x.storeName]));
  } catch {
    stores = {};
  }
  return stores;
}

type SteamItem = { type?: string; name: string; id: number; tiny_image?: string; price?: { currency: string; initial: number; final: number } };

/** Na jakim launcherze aktywuje się gra kupiona w sklepie z CheapShark (Kamil 2026-12-09).
 *  Sklepy wydawców/launcherów sprzedają na własny launcher; pozostałe (GameBillet, Gamesplanet,
 *  WinGameStore, GreenManGaming, Fanatical, Humble, IndieGala…) to sprzedawcy kluczy Steam,
 *  bo CheapShark szuka ofert po numerze gry na Steamie. */
function storeDrm(name: string): string {
  const n = name.toLowerCase();
  if (/^steam$/.test(n)) return "Steam";
  if (/gog/.test(n)) return "GOG";
  if (/epic/.test(n)) return "Epic Games";
  if (/origin|^ea\b|ea app|ea store/.test(n)) return "EA app";
  if (/uplay|ubisoft/.test(n)) return "Ubisoft Connect";
  if (/blizzard|battle\.?net/.test(n)) return "Battle.net";
  if (/microsoft|xbox/.test(n)) return "Xbox app";
  return "Steam";
}

async function deals(steamId: number) {
  try {
    const [list, names] = await Promise.all([
      get(`https://www.cheapshark.com/api/1.0/deals?steamAppID=${steamId}&sortBy=Price&pageSize=20`) as Promise<
        { dealID: string; storeID: string; salePrice: string; normalPrice: string; savings: string }[]
      >,
      storeNames(),
    ]);
    const rate = await rateUsdPln();
    return list.slice(0, 20).map((d) => ({
      store: names[d.storeID] || "sklep",
      drm: storeDrm(names[d.storeID] || ""),
      price: Number(d.salePrice),
      normal: Number(d.normalPrice),
      savings: Math.round(Number(d.savings)),
      currency: "USD",
      pln: rate ? Math.round(Number(d.salePrice) * rate * 100) / 100 : 0,
      url: `https://www.cheapshark.com/redirect?dealID=${encodeURIComponent(d.dealID)}`,
    }));
  } catch {
    return [];
  }
}

/* ---------- Difmark (Kamil 2026-12-09): najtańsza oferta klucza i link ---------- */
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36";
let usdPln: { v: number; at: number } | null = null;

async function html(url: string): Promise<string> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 9000);
  try {
    const r = await fetch(url, { headers: { "User-Agent": BROWSER_UA, Accept: "text/html", "Accept-Language": "pl,en;q=0.8" }, signal: ctl.signal });
    if (!r.ok) throw new Error(`${url} ${r.status}`);
    return await r.text();
  } finally {
    clearTimeout(t);
  }
}

/** Kurs USD→PLN z NBP (tabela A), w pamięci 6 h. */
async function rateUsdPln(): Promise<number> {
  if (usdPln && Date.now() - usdPln.at < 6 * 3600e3) return usdPln.v;
  try {
    const j = (await get("https://api.nbp.pl/api/exchangerates/rates/a/usd/?format=json")) as { rates?: { mid?: number }[] };
    const v = Number(j?.rates?.[0]?.mid);
    if (v > 1 && v < 10) usdPln = { v, at: Date.now() };
  } catch {
    /* zostaje stary kurs albo brak */
  }
  return usdPln?.v ?? 0;
}

const slugify = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Słowa platformy w adresie Difmarka (koniec sluga przed id). */
function platWords(p: string): RegExp {
  const x = p.toLowerCase();
  if (/xbox/.test(x)) return /^(xbox[-a-z0-9]*|xb1|xbox-one[-a-z]*)$/;
  if (/ps ?5|playstation ?5/.test(x)) return /^(ps5|psn[-a-z0-9]*|playstation[-a-z0-9]*)$/;
  if (/ps ?4|playstation/.test(x)) return /^(ps4|psn[-a-z0-9]*|playstation[-a-z0-9]*)$/;
  if (/switch|nintendo/.test(x)) return /^(nintendo[-a-z0-9]*|switch[-a-z0-9]*)$/;
  return /^(pc|steam|pc-steam|steam-key|pc-steam-key|epic[-a-z]*|gog|pc-gog)$/;
}

/** Słowo launchera, które musi być w adresie oferty Difmarka (Kamil: tylko oferty na ten launcher). */
function launcherWord(l: string): RegExp | null {
  const x = l.toLowerCase();
  if (/steam/.test(x)) return /(^|-)steam(-|$)/;
  if (/epic/.test(x)) return /(^|-)epic(-|$)/;
  if (/gog/.test(x)) return /(^|-)gog(-|$)/;
  if (/^ea|origin/.test(x)) return /(^|-)(ea|ea-app|origin)(-|$)/;
  if (/ubisoft|uplay/.test(x)) return /(^|-)(ubisoft|uplay|ubisoft-connect)(-|$)/;
  if (/battle/.test(x)) return /(^|-)(battle-net|battlenet)(-|$)/;
  if (/xbox/.test(x)) return /(^|-)xbox/;
  if (/playstation|psn/.test(x)) return /(^|-)(ps4|ps5|psn|playstation)/;
  if (/nintendo/.test(x)) return /(^|-)(nintendo|switch)/;
  return null;
}

const DM_OK = new Set("pc steam epic games gog ea app origin ubisoft uplay connect battle net battlenet xbox one series x s ps4 ps5 psn playstation nintendo switch key cd account global europe eu row".split(" "));

async function difmark(title: string, platform: string, launcher = "") {
  const want = slugify(title);
  if (!want) return null;
  const list = await html(`https://difmark.com/pl/products?name=${encodeURIComponent(title)}`);
  const re = /href="(\/pl\/(buy-cheap|buy-console-account)-([a-z0-9-]+)-(\d+))"/g;
  const lw = launcherWord(launcher);
  const pw = lw ? /^[a-z0-9-]+$/ : platWords(platform);
  type Cand = { path: string; keys: boolean; check: boolean };
  const cands: Cand[] = [];
  for (const m of list.matchAll(re)) {
    const slug = m[3];
    if (!slug.startsWith(want + "-") && slug !== want) continue;
    const rest = slug.slice(want.length + 1);
    // tylko ta gra (bez innych części i dodatków): po tytule zostaje sama platforma
    if (rest && !pw.test(rest) && !pw.test(rest.replace(/-(account|key|global|europe|eu|row)$/, ""))) continue;
    // z launcherem: oferta musi się na nim aktywować, a po tytule same słowa platformy/regionu
    // a launcher sprawdzamy w adresie albo (gdy jest samo „pc”) w kategorii produktu na jego stronie
    if (lw && !rest.split("-").every((w) => DM_OK.has(w))) continue;
    // na launcherach PC tylko klucze na własne konto (współdzielone „konta” Difmarka odpadają)
    if (lw && m[2] !== "buy-cheap" && !/xbox|ps|playstation|nintendo/.test(launcher.toLowerCase())) continue;
    if (cands.some((c) => c.path === m[1])) continue;
    cands.push({ path: m[1], keys: m[2] === "buy-cheap", check: !!lw && !lw.test(rest) });
  }
  // najpierw klucze (buy-cheap), potem konta
  cands.sort((a, b) => Number(b.keys) - Number(a.keys));
  for (const c of cands.slice(0, 3)) {
    try {
      const page = await html("https://difmark.com" + c.path);
      const low = /"lowPrice"\s*:\s*"?([\d.]+)/.exec(page);
      const cur = /"priceCurrency"\s*:\s*"([A-Z]{3})"/.exec(page);
      if (!low) continue;
      if (c.check) {
        // okruszki strony: „Klucze do Gier › Steam” = .../buy-game-keys/steam-games
        const bi = page.indexOf("breadcrumbs");
        const crumbs = bi < 0 ? "" : page.slice(bi, bi + 800);
        const cats = [...crumbs.matchAll(/buy-game-keys\\?\/([a-z0-9-]+)/g)].map((m) => m[1]).join(" ");
        if (!lw || !lw.test(cats.replace(/ /g, "-"))) continue;
      }
      const price = Number(low[1]);
      const currency = cur ? cur[1] : "USD";
      const rate = currency === "USD" ? await rateUsdPln() : 0;
      return {
        url: "https://difmark.com" + c.path,
        price,
        currency,
        pln: currency === "PLN" ? price : rate ? Math.round(price * rate * 100) / 100 : 0,
        kind: c.keys ? "klucz" : "konto",
      };
    } catch {
      /* następny kandydat */
    }
  }
  return { url: `https://difmark.com/pl/products?name=${encodeURIComponent(title)}`, none: true };
}

export async function GET(request: Request): Promise<Response> {
  const sp = new URL(request.url).searchParams;
  const dm = (sp.get("dm") || "").trim().slice(0, 100);
  if (dm) {
    try {
      const r = await difmark(dm, (sp.get("p") || "").slice(0, 40), (sp.get("l") || "").slice(0, 40));
      console.log("difmark", dm, r && "price" in r ? r.price : "-");
      return json({ difmark: r });
    } catch (e) {
      console.log("difmark blad", dm, String(e));
      return json({ difmark: null, error: "blad" }, 502);
    }
  }
  const q = (sp.get("q") || "").trim().slice(0, 100);
  if (q.length < 2) return json({ results: [] });
  try {
    const s = (await get(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(q)}&cc=pl&l=polish`)) as { items?: SteamItem[] };
    const items = (s.items || []).filter((x) => !x.type || x.type === "app").slice(0, 5);
    const results = await Promise.all(
      items.map(async (x, i) => ({
        title: x.name,
        steamId: x.id,
        image: x.tiny_image || "",
        steam: x.price
          ? {
              final: x.price.final / 100,
              initial: x.price.initial / 100,
              discount: x.price.initial > x.price.final ? Math.round((1 - x.price.final / x.price.initial) * 100) : 0,
              currency: x.price.currency,
              url: `https://store.steampowered.com/app/${x.id}/`,
            }
          : { final: 0, initial: 0, discount: 0, currency: "PLN", url: `https://store.steampowered.com/app/${x.id}/`, none: true },
        deals: i < 2 ? await deals(x.id) : [],
      })),
    );
    return json({ results });
  } catch {
    return json({ error: "blad" }, 502);
  }
}
