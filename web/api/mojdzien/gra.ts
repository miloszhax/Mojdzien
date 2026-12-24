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

/** Kurs EUR→PLN z NBP (funkcje działają we Frankfurcie, więc Difmark podaje ceny w EUR). */
let eurPln: { v: number; at: number } | null = null;
async function rateEurPln(): Promise<number> {
  if (eurPln && Date.now() - eurPln.at < 6 * 3600e3) return eurPln.v;
  try {
    const j = (await get("https://api.nbp.pl/api/exchangerates/rates/a/eur/?format=json")) as { rates?: { mid?: number }[] };
    const v = Number(j?.rates?.[0]?.mid);
    if (v > 1 && v < 10) eurPln = { v, at: Date.now() };
  } catch {
    /* zostaje stary kurs albo brak */
  }
  return eurPln?.v ?? 0;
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

/** Kod rabatowy Difmarka z GG.deals (Kamil 2026-12-14: kody z GG.deals pokazywać i liczyć w cenie).
 *  GG.deals pokazuje go przy KAŻDEJ ofercie Difmarka (sprawdzone 2026-12-14). Strony GG.deals nie da się
 *  czytać z serwera (403), więc kod jest tu wpisany na stałe: gdy przestanie działać, zmienić albo usunąć. */
const DM_CODE = { code: "GGDEALS", pct: 16, checked: "2026-12-14" };

const DM_OK = new Set("pc steam epic games gog ea app origin ubisoft uplay connect battle net battlenet xbox one series x s ps4 ps5 psn playstation nintendo switch key cd account global europe eu row gift standard edition".split(" "));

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
  // Kamil 2026-12-14: sprawdzamy do 5 ofert naraz i bierzemy NAJTAŃSZĄ (wcześniej pierwszą znalezioną),
  // a „Steam Gift” też się liczy (aktywuje się na Steamie; GG.deals pokazywał go jako najtańszy)
  cands.sort((a, b) => Number(b.keys) - Number(a.keys));
  const [rate, rateEur] = await Promise.all([rateUsdPln(), rateEurPln()]);
  const found = await Promise.all(
    cands.slice(0, 5).map(async (c) => {
      try {
        const page = await html("https://difmark.com" + c.path);
        // Kamil 2026-12-14 (BOMBANANA!): główna oferta strony to data_info.price, zawsze w EUR, i to jest
        // kwota z kasy (sprawdzone: JWE3 23,392 € → 104,4 zł, kasa 104,53; BOMBANANA 6,34 € → 28,3 zł, kasa 28,30).
        // lowPrice z JSON-LD (w walucie odwiedzającego) bywa ofertą z innego regionu, więc to tylko zapas.
        const info = /data_info\\?"\s*:\s*\{[^}]*?\\?"price\\?"\s*:\s*\\?"?([\d.]+)/.exec(page);
        const lowM = /"lowPrice"\s*:\s*"?([\d.]+)/.exec(page);
        const curM = /"priceCurrency"\s*:\s*"([A-Z]{3})"/.exec(page);
        const low = info && Number(info[1]) > 0 ? info : lowM;
        const cur = info && Number(info[1]) > 0 ? ["", "EUR"] : curM;
        if (!low) return null;
        if (c.check) {
          // okruszki strony: „Klucze do Gier › Steam” = .../buy-game-keys/steam-games
          const bi = page.indexOf("breadcrumbs");
          const crumbs = bi < 0 ? "" : page.slice(bi, bi + 800);
          const cats = [...crumbs.matchAll(/buy-game-keys\\?\/([a-z0-9-]+)/g)].map((m) => m[1]).join(" ");
          if (!lw || !lw.test(cats.replace(/ /g, "-"))) return null;
        }
        const price = Number(low[1]);
        const currency = cur ? cur[1] : "USD";
        const k = currency === "PLN" ? 1 : currency === "USD" ? rate : currency === "EUR" ? rateEur : 0;
        const pln = k ? Math.round(price * k * 100) / 100 : 0;
        if (!(price > 0)) return null;
        return { url: "https://difmark.com" + c.path, price, currency, pln, kind: !c.keys ? "konto" : /(^|-)gift(-|$)/.test(c.path) ? "gift" : "klucz" };
      } catch {
        return null; /* następny kandydat */
      }
    }),
  );
  const ok = found.filter((x): x is NonNullable<typeof x> => !!x);
  // klucze/gifty przed kontami, a wśród nich najtańsza oferta
  const pick = (ok.filter((x) => x.kind !== "konto").length ? ok.filter((x) => x.kind !== "konto") : ok).sort((a, b) => (a.pln || a.price) - (b.pln || b.price))[0];
  if (pick) {
    const codePln = pick.pln ? Math.round(pick.pln * (1 - DM_CODE.pct / 100) * 100) / 100 : 0;
    return { ...pick, code: DM_CODE.code, codePct: DM_CODE.pct, codePln };
  }
  return { url: `https://difmark.com/pl/products?name=${encodeURIComponent(title)}`, none: true };
}

/* ---------- GG.deals (Kamil 2026-12-14): najtańsza cena w keyshopach (G2A, Difmark, K4G, Kinguin…) ----------
 * Oficjalne API: https://gg.deals/api/prices/ (klucz w zmiennej GGDEALS_KEY, limit 100 gier/min, 1000/h).
 * Podaje tylko najniższą cenę keyshopów i link do strony gry z listą sklepów, bez nazwy sklepu. */
const ggCache = new Map<number, { at: number; v: { keyshops: number; retail: number; url: string } | null }>();

async function ggdeals(ids: number[]): Promise<Record<number, { keyshops: number; retail: number; url: string } | null>> {
  const key = process.env.GGDEALS_KEY || "";
  const out: Record<number, { keyshops: number; retail: number; url: string } | null> = {};
  if (!key) return out;
  const need = ids.filter((id) => {
    const c = ggCache.get(id);
    if (c && Date.now() - c.at < 30 * 60e3) {
      out[id] = c.v;
      return false;
    }
    return true;
  });
  if (!need.length) return out;
  try {
    const j = (await get(`https://api.gg.deals/v1/prices/by-steam-app-id/?ids=${need.join(",")}&key=${encodeURIComponent(key)}&region=pl`)) as {
      success?: boolean;
      data?: Record<string, { url?: string; prices?: { currentKeyshops?: string | null; currentRetail?: string | null; currency?: string } } | null>;
    };
    for (const id of need) {
      const d = j?.data?.[String(id)];
      const cur = d?.prices?.currency;
      const ks = Number(d?.prices?.currentKeyshops);
      const url = String(d?.url || "");
      const v = d && (!cur || cur === "PLN") && /^https:\/\/gg\.deals\//.test(url) ? { keyshops: ks > 0 ? ks : 0, retail: Number(d.prices?.currentRetail) || 0, url } : null;
      ggCache.set(id, { at: Date.now(), v });
      out[id] = v;
    }
  } catch (e) {
    console.log("ggdeals blad", String(e).replace(key, "***"));
  }
  return out;
}

/* ---------- DLC (Kamil 2026-12-09): lista dodatków ze Steama i ich ceny ---------- */
const NOT_DLC = /soundtrack|\bost\b|artbook|art book|wallpaper|tapet/i;

async function steamIdFor(title: string): Promise<number> {
  const s = (await get(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(title)}&cc=pl&l=english`)) as { items?: SteamItem[] };
  const L = (s.items || []).filter((x) => !x.type || x.type === "app");
  const n = (t: string) => t.toLowerCase().replace(/[™®©]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  return (L.find((x) => n(x.name) === n(title)) || L[0])?.id || 0;
}

async function dlcList(title: string, sid: number) {
  const id = sid || (await steamIdFor(title));
  if (!id) return { sid: 0, dlc: [] as { id: number; name: string }[] };
  let list: { id: number; name: string }[] = [];
  try {
    const d = (await get(`https://store.steampowered.com/api/dlcforapp/?appid=${id}&cc=pl&l=polish`)) as { dlc?: { id: number; name: string }[] };
    if (Array.isArray(d?.dlc)) list = d.dlc.filter((x) => Number.isInteger(x?.id) && x.name).map((x) => ({ id: x.id, name: String(x.name) }));
  } catch {
    /* zapas niżej */
  }
  if (!list.length) {
    try {
      const a = (await get(`https://store.steampowered.com/api/appdetails?appids=${id}&cc=pl&l=polish`)) as Record<string, { data?: { dlc?: number[] } }>;
      const ids = (a?.[id]?.data?.dlc || []).slice(0, 40);
      const names = await Promise.all(
        ids.map((x) =>
          (get(`https://store.steampowered.com/api/appdetails?appids=${x}&filters=basic&l=polish`) as Promise<Record<string, { data?: { name?: string } }>>)
            .then((r) => String(r?.[x]?.data?.name || ""))
            .catch(() => ""),
        ),
      );
      list = ids.map((x, i) => ({ id: x, name: names[i] })).filter((x) => x.name);
    } catch {
      /* brak DLC */
    }
  }
  return { sid: id, dlc: list.filter((x) => !NOT_DLC.test(x.name)).slice(0, 60) };
}

type BestOffer = { store: string; pln: number; url: string; code?: string; codePct?: number; full?: number };

async function dlcPrices(ids: number[], names: string[] = []) {
  const out: Record<string, { steam: { final: number; discount: number; url: string; until?: number } | null; free?: boolean; best: BestOffer | null }> = {};
  // Kamil 2026-12-14: przy DLC tak samo jak przy grach: keyshopy z GG.deals oraz Difmark z kodem rabatowym (ceny z opłatami)
  const ggP = ggdeals(ids).catch(() => ({}) as Record<number, { keyshops: number; retail: number; url: string } | null>);
  const dmP = Promise.all(
    ids.map((x, i) => (i < 10 && names[i] ? difmark(names[i], "PC", "Steam").catch(() => null) : Promise.resolve(null))),
  );
  let po: Record<string, { success?: boolean; data?: { price_overview?: { final: number; discount_percent: number } } | [] }> = {};
  try {
    po = (await get(`https://store.steampowered.com/api/appdetails?appids=${ids.join(",")}&filters=price_overview&cc=pl`)) as typeof po;
  } catch {
    /* bez cen Steama */
  }
  const disc = ids.filter((x) => { const d = po?.[x]?.data; return d && !Array.isArray(d) && (d.price_overview?.discount_percent || 0) > 0; });
  const endsP = steamEnds(disc);
  const dl = await Promise.all(ids.map((x, i) => (i < 20 ? deals(x) : Promise.resolve([]))));
  const ends = await endsP;
  const [gg, dm] = await Promise.all([ggP, dmP]);
  ids.forEach((x, i) => {
    const d = po?.[x]?.data;
    const p = d && !Array.isArray(d) ? d.price_overview : undefined;
    const best = (dl[i] as { store: string; drm: string; pln: number; url: string }[])
      .filter((o) => o.drm === "Steam" && !/^steam$/i.test(o.store) && o.pln > 0)
      .sort((a, b) => a.pln - b.pln)[0];
    const cand: BestOffer[] = best ? [{ store: best.store, pln: best.pln, url: best.url }] : [];
    const g = gg[x];
    if (g && g.keyshops > 0) cand.push({ store: "GG.deals", pln: g.keyshops, url: g.url });
    const m = dm[i];
    // Kamil 2026-12-14 (BOMBANANA!): Difmark bywa tańszy przez ofertę z innego regionu. GG.deals liczy tylko
    // oferty dla Polski, więc Difmark wyraźnie tańszy od najtańszego keyshopu GG.deals (albo < 25% ceny Steama) odpada.
    const steamReg = p ? p.final / 100 / Math.max(0.01, 1 - (p.discount_percent || 0) / 100) : 0;
    const dmOk = (pl: number) => !(g && g.keyshops > 0 && pl < g.keyshops * 0.9) && !(steamReg > 0 && pl < steamReg * 0.25);
    if (m && "codePln" in m && m.pln > 0 && dmOk(m.pln)) {
      const withCode = m.codePln > 0 && m.codePln < m.pln;
      cand.push(withCode ? { store: "Difmark", pln: m.codePln, url: m.url, code: m.code, codePct: m.codePct, full: m.pln } : { store: "Difmark", pln: m.pln, url: m.url });
    }
    cand.sort((a, b) => a.pln - b.pln);
    out[x] = {
      steam: p ? { final: p.final / 100, discount: p.discount_percent || 0, url: `https://store.steampowered.com/app/${x}/`, ...(ends[x] ? { until: ends[x] } : {}) } : null,
      free: po?.[x]?.success === true && !p ? true : undefined,
      best: cand[0] || null,
    };
  });
  return out;
}


/* ---------- Darmowe teraz (Kamil 2026-12-17): gry za darmo do zatrzymania na Steam, Epic, GOG i EA ----------
 * Źródła bez kluczy: Epic freeGamesPromotions, wyszukiwarka Steama (100% zniżki), katalog GOG (cena 0 po zniżce),
 * GamerPower (rozdawane gry GOG i EA app + daty końca). Każda gra ma twórców (Kamil 2026-12-09): gdy źródło ich
 * nie podaje, dociągamy ze Steama albo z katalogu GOG. Nic tu nie loguje się na konta: „Odbierz” otwiera sklep. */
type FreeGame = {
  id: string;
  store: "Epic Games" | "Steam" | "GOG" | "EA app" | "Ubisoft Connect" | "Battle.net" | "itch.io" | "Google Play" | "PC";
  title: string;
  dev: string;
  img: string;
  url: string;
  until: number; // ms, 0 = nieznane
  from?: number; // ms, tylko „Wkrótce za darmo”
  normal: number; // zwykła cena w zł, 0 = nieznana
  soon?: boolean;
  trial?: boolean; // tylko do przetestowania (darmowy weekend), nie zostaje na koncie
  beta?: boolean; // otwarta beta / playtest (wersja testowa przed premierą)
  sale?: number; // obecna cena w promocji (zł), gdy niższa od zwykłej
  salePct?: number;
};

async function getT(url: string, ms = 9000, headers: Record<string, string> = {}): Promise<unknown> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json", ...headers }, signal: ctl.signal });
    if (!r.ok) throw new Error(`${url} ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}
const normT = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const plPrice = (s: string) => {
  const m = /(\d[\d\s.]*)(?:,(\d{1,2}))?/.exec(String(s || "").replace(/\u00a0/g, " "));
  return m ? Number(m[1].replace(/[\s.]/g, "") + "." + (m[2] || "0")) || 0 : 0;
};

async function epicFree(): Promise<FreeGame[]> {
  type El = {
    title: string; id: string; offerType?: string; productSlug?: string | null; urlSlug?: string;
    keyImages?: { type: string; url: string }[]; seller?: { name?: string };
    customAttributes?: { key: string; value: string }[];
    catalogNs?: { mappings?: { pageSlug: string; pageType: string }[] | null };
    offerMappings?: { pageSlug: string; pageType: string }[] | null;
    price?: { totalPrice?: { originalPrice?: number; discountPrice?: number; currencyCode?: string; currencyInfo?: { decimals?: number } } };
    promotions?: { promotionalOffers?: { promotionalOffers?: { startDate: string; endDate: string; discountSetting?: { discountPercentage?: number } }[] }[];
      upcomingPromotionalOffers?: { promotionalOffers?: { startDate: string; endDate: string; discountSetting?: { discountPercentage?: number } }[] }[] } | null;
  };
  const j = (await getT("https://store-site-backend-static-ipv4.ak.epicgames.com/freeGamesPromotions?locale=pl&country=PL&allowCountries=PL")) as {
    data?: { Catalog?: { searchStore?: { elements?: El[] } } };
  };
  const out: FreeGame[] = [];
  for (const e of j?.data?.Catalog?.searchStore?.elements || []) {
    if (!e?.title || /mystery game|tajemnicza gra/i.test(e.title)) continue;
    const now = (e.promotions?.promotionalOffers || []).flatMap((x) => x.promotionalOffers || []).find((o) => o.discountSetting?.discountPercentage === 0);
    const next = (e.promotions?.upcomingPromotionalOffers || []).flatMap((x) => x.promotionalOffers || []).find((o) => o.discountSetting?.discountPercentage === 0);
    const tp = e.price?.totalPrice;
    const free = now && (!tp || tp.discountPrice === 0);
    if (!free && !next) continue;
    const attr = (k: string) => (e.customAttributes || []).find((a) => a.key === k)?.value || "";
    const slug = (e.offerMappings || []).find((m) => m.pageSlug)?.pageSlug || (e.catalogNs?.mappings || []).find((m) => m.pageSlug)?.pageSlug || (e.productSlug || "").replace(/\/home$/, "") || e.urlSlug || "";
    const img = (["OfferImageWide", "DieselStoreFrontWide", "Thumbnail", "OfferImageTall"].map((t) => (e.keyImages || []).find((k) => k.type === t)?.url).find(Boolean)) || "";
    const dec = tp?.currencyInfo?.decimals ?? 2;
    const o = free ? now! : next!;
    out.push({
      id: "epic-" + e.id,
      store: "Epic Games",
      title: e.title,
      dev: [attr("developerName"), attr("publisherName"), e.seller?.name || ""].find((x) => x && !/test account|^epic dev/i.test(x)) || "",
      img,
      url: slug ? `https://store.epicgames.com/pl/${e.offerType === "BUNDLE" ? "bundles" : "p"}/${slug}` : "https://store.epicgames.com/pl/free-games",
      until: Date.parse(o.endDate) || 0,
      ...(free ? {} : { from: Date.parse(o.startDate) || 0, soon: true }),
      normal: tp && tp.currencyCode === "PLN" && tp.originalPrice ? tp.originalPrice / 10 ** dec : 0,
    });
  }
  return out;
}

type SteamDetails = { name?: string; developers?: string[]; publishers?: string[]; header_image?: string; price_overview?: { initial: number; final: number; discount_percent: number } };
async function steamDetails(id: number): Promise<SteamDetails | null> {
  try {
    const j = (await getT(`https://store.steampowered.com/api/appdetails?appids=${id}&cc=pl&l=polish`, 7000)) as Record<string, { success?: boolean; data?: SteamDetails }>;
    return j?.[id]?.success ? j[id].data || null : null;
  } catch {
    return null;
  }
}
/** Koniec promocji Steama: licznik na stronie gry (InitDailyDealTimer / data-countdown). */
async function steamEnd(id: number): Promise<number> {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 7000);
    const r = await fetch(`https://store.steampowered.com/app/${id}/?cc=pl&l=polish`, {
      headers: { "User-Agent": BROWSER_UA, Accept: "text/html", Cookie: "birthtime=0; wants_mature_content=1; lastagecheckage=1-0-1990" },
      signal: ctl.signal,
    }).finally(() => clearTimeout(t));
    const h = await r.text();
    const m = /InitDailyDealTimer\(\s*\$DiscountCountdown\s*,\s*(\d{9,11})/.exec(h);
    return m ? +m[1] * 1000 : 0;
  } catch {
    return 0;
  }
}

/** Kamil 2026-12-20: „do kiedy jest promocja”. IStoreBrowseService/GetItems (bez klucza) podaje przy ofercie
 *  active_discounts[].discount_end_date (sekundy). Zwraca appid → koniec promocji w ms (brak = gra bez daty). */
async function steamEnds(ids: number[]): Promise<Record<number, number>> {
  const out: Record<number, number> = {};
  if (!ids.length) return out;
  type AD = { discount_end_date?: number | string };
  type PO = { active_discounts?: AD[]; discount_pct?: number };
  type SI = { appid?: number; id?: number; best_purchase_option?: PO; purchase_options?: PO[] };
  const chunks: number[][] = [];
  for (let i = 0; i < ids.length; i += 30) chunks.push(ids.slice(i, i + 30));
  try {
    const res = await Promise.all(chunks.map((c) => {
      const q = { ids: c.map((appid) => ({ appid })), context: { language: "polish", country_code: "PL" },
        data_request: { include_all_purchase_options: true } };
      return (getT("https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=" + encodeURIComponent(JSON.stringify(q)), 7000) as Promise<{ response?: { store_items?: SI[] } }>)
        .catch(() => ({}) as { response?: { store_items?: SI[] } });
    }));
    for (const it of res.flatMap((j) => j?.response?.store_items || [])) {
      const id = it.appid || it.id || 0;
      const opts = [it.best_purchase_option, ...(it.purchase_options || [])].filter(Boolean) as PO[];
      const ends = opts.flatMap((o) => (o.active_discounts || []).map((d) => Number(d.discount_end_date) || 0)).filter((x) => x > Date.now() / 1000);
      // koniec promocji najlepszej oferty (pierwsza), inaczej najwcześniejszy z pozostałych
      const best = (it.best_purchase_option?.active_discounts || []).map((d) => Number(d.discount_end_date) || 0).find((x) => x > Date.now() / 1000);
      const e = best || (ends.length ? Math.min(...ends) : 0);
      if (id && e) out[id] = e * 1000;
    }
  } catch {
    /* bez dat */
  }
  return out;
}

async function steamFree(): Promise<FreeGame[]> {
  const j = (await getT(
    "https://store.steampowered.com/search/results/?query&start=0&count=50&maxprice=free&specials=1&category1=998&infinite=1&cc=pl&l=polish",
    9000,
    { Cookie: "birthtime=0; wants_mature_content=1" },
  )) as { results_html?: string };
  const rows = String(j?.results_html || "").split(/<a\s+href=/).slice(1);
  const found: { id: number; title: string; normal: number }[] = [];
  for (const r of rows) {
    const id = +(/data-ds-appid="(\d+)"/.exec(r)?.[1] || 0);
    const disc = /data-discount="(\d+)"/.exec(r)?.[1];
    const fin = /data-price-final="(\d+)"/.exec(r)?.[1];
    if (!id || disc !== "100" || (fin && fin !== "0")) continue;
    const title = (/<span class="title">([^<]+)<\/span>/.exec(r)?.[1] || "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
    const orig = /discount_original_price">([^<]+)</.exec(r)?.[1] || "";
    found.push({ id, title, normal: plPrice(orig) });
  }
  const top = found.slice(0, 12);
  const [det, ends, api] = await Promise.all([Promise.all(top.map((x) => steamDetails(x.id))), Promise.all(top.map((x) => steamEnd(x.id))), steamEnds(top.map((x) => x.id))]);
  return top.map((x, i) => {
    const d = det[i];
    return {
      id: "steam-" + x.id,
      store: "Steam" as const,
      title: d?.name || x.title,
      dev: (d?.developers || []).join(", ") || (d?.publishers || []).join(", "),
      img: d?.header_image || `https://cdn.cloudflare.steamstatic.com/steam/apps/${x.id}/header.jpg`,
      url: `https://store.steampowered.com/app/${x.id}/`,
      until: api[x.id] || ends[i],
      normal: x.normal || (d?.price_overview ? d.price_overview.initial / 100 : 0),
    };
  });
}

/** Darmowe weekendy Steama (Kamil 2026-12-17: „gry, które można przetestować”, np. ARK).
 *  IStoreQueryService/Query (bez klucza) zwraca przy grze pole free_weekend {start_time, end_time};
 *  sprawdzamy 300 najpopularniejszych gier (sort 10 = bestsellery). */
async function steamTrials(): Promise<FreeGame[]> {
  type SI = { appid?: number; name?: string; free_weekend?: { start_time?: number; end_time?: number };
    basic_info?: { developers?: { name: string }[]; publishers?: { name: string }[] };
    best_purchase_option?: { final_price_in_cents?: string; original_price_in_cents?: string; discount_pct?: number } };
  const page = async (start: number): Promise<SI[]> => {
    const q = { query: { start, count: 100, sort: 10, filters: { released_only: true, type_filters: { include_games: true } } },
      context: { language: "polish", country_code: "PL" }, data_request: { include_basic_info: true } };
    const j = (await getT("https://api.steampowered.com/IStoreQueryService/Query/v1/?input_json=" + encodeURIComponent(JSON.stringify(q)), 12000)) as { response?: { store_items?: SI[] } };
    return j?.response?.store_items || [];
  };
  const all = (await Promise.all([0, 100, 200].map((x) => page(x).catch(() => [] as SI[])))).flat();
  const now = Date.now() / 1000, seen = new Set<number>();
  return all
    .filter((x) => x.appid && x.name && x.free_weekend && (x.free_weekend.end_time || 0) > now && (x.free_weekend.start_time || 0) <= now && !seen.has(x.appid) && seen.add(x.appid))
    .map((x) => {
      const b = x.best_purchase_option, fin = Number(b?.final_price_in_cents) / 100 || 0, orig = Number(b?.original_price_in_cents) / 100 || 0;
      const bi = x.basic_info;
      return {
        id: "trial-steam-" + x.appid, store: "Steam" as const, title: x.name!, trial: true,
        dev: (bi?.developers || []).map((d) => d.name).slice(0, 3).join(", ") || (bi?.publishers || []).map((d) => d.name).slice(0, 2).join(", "),
        img: `https://cdn.cloudflare.steamstatic.com/steam/apps/${x.appid}/header.jpg`,
        url: `https://store.steampowered.com/app/${x.appid}/`,
        until: (x.free_weekend!.end_time || 0) * 1000,
        normal: orig || fin,
        ...(orig && fin && fin < orig ? { sale: fin, salePct: b?.discount_pct || Math.round((1 - fin / orig) * 100) } : {}),
      };
    });
}

/** Bety i playtesty na różnych platformach (Kamil 2026-12-17: „do przetestowania niech bierze z innych platform”).
 *  GamerPower type=beta (u nich „Early Access”): klucze do playtestów Steama, otwarte bety na Epic itd. Tylko PC. */
const BETA_STORES: [RegExp, FreeGame["store"] | string][] = [
  [/\bsteam\b/i, "Steam"], [/epic games/i, "Epic Games"], [/\bgog\b/i, "GOG"], [/ea app|origin/i, "EA app"],
  [/ubisoft|uplay/i, "Ubisoft Connect"], [/battle\.?net/i, "Battle.net"], [/itch\.?io/i, "itch.io"],
];
async function betas(): Promise<FreeGame[]> {
  const j = await getT("https://www.gamerpower.com/api/giveaways?platform=pc&type=beta");
  const L = Array.isArray(j) ? (j as GP[]).filter((g) => g && g.title && (!g.status || /active/i.test(g.status))) : [];
  return L.filter((g) => /\bPC\b/.test(g.platforms || "") && !/mobile app|chrome extension/i.test(g.title)).slice(0, 10).map((g) => {
    const st = (BETA_STORES.find(([re]) => re.test(g.platforms || "")) || [null, "PC"])[1] as FreeGame["store"];
    const t = g.title.replace(/:\s*open beta has arrived!?/i, "").replace(/\s*\((?:steam|epic games|gog|beta)\)\s*/gi, " ").replace(/\s*(steam\s+)?(key\s+)?giveaway\s*$/i, "").replace(/\s+playtest$/i, "").replace(/\s+/g, " ").trim();
    return {
      id: "beta-gp" + g.id, store: st, title: t || g.title, trial: true, beta: true, dev: "",
      img: g.image || "", url: g.open_giveaway_url || g.gamerpower_url || "https://www.gamerpower.com/",
      until: gpEnd(g.end_date), normal: 0,
    };
  });
}

type GogProduct = { id: string; slug?: string; title: string; coverHorizontal?: string; developers?: string[]; publishers?: string[]; storeLink?: string;
  price?: { baseMoney?: { amount?: string }; finalMoney?: { amount?: string } } | null };
const GOG = "https://catalog.gog.com/v1/catalog?limit=48&countryCode=PL&currencyCode=PLN&locale=pl-PL&productType=in:game,pack";
async function gogFree(): Promise<FreeGame[]> {
  const j = (await getT(GOG + "&price=between:0,0&discounted=eq:true&order=desc:trending")) as { products?: GogProduct[] };
  return (j?.products || [])
    .filter((p) => Number(p.price?.finalMoney?.amount) === 0 && Number(p.price?.baseMoney?.amount) > 0)
    .map((p) => ({
      id: "gog-" + p.id,
      store: "GOG" as const,
      title: p.title,
      dev: (p.developers || []).join(", ") || (p.publishers || []).join(", "),
      img: p.coverHorizontal || "",
      url: p.storeLink || `https://www.gog.com/pl/game/${p.slug}`,
      until: 0,
      normal: Number(p.price?.baseMoney?.amount) || 0,
    }));
}
async function gogInfo(title: string): Promise<GogProduct | null> {
  try {
    const j = (await getT(GOG + "&query=like:" + encodeURIComponent(title), 7000)) as { products?: GogProduct[] };
    const n = normT(title);
    return (j?.products || []).find((p) => normT(p.title) === n) || null;
  } catch {
    return null;
  }
}
const baseT = (t: string) => t.replace(/\s*[-–—:]?\s*\b(deluxe|ultimate|gold|complete|definitive|standard|premium|game of the year|goty|digital|special|enhanced|remastered)?\s*edition\b.*$/i, "").replace(/\s*[-–—:]\s*(goty|deluxe)$/i, "").trim() || t;
async function steamInfo(title: string): Promise<SteamDetails | null> {
  try {
    const n = normT(title), b = normT(baseT(title));
    const s = (await getT(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(baseT(title))}&cc=pl&l=polish`, 7000)) as { items?: SteamItem[] };
    const L = s.items || [];
    const it = L.find((x) => normT(x.name) === n) || L.find((x) => normT(x.name) === b) || L.find((x) => normT(baseT(x.name)) === b);
    return it ? await steamDetails(it.id) : null;
  } catch {
    return null;
  }
}
/** Twórcy z Wikidata (gra wideo Q7889, twórca P178), gdy Steam nie zna gry. */
async function wikiDevs(title: string): Promise<string> {
  try {
    const t = baseT(title), n = normT(t);
    const s = (await getT(`https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(t)}&language=en&uselang=pl&type=item&limit=7&format=json`, 7000)) as { search?: { id: string; label?: string }[] };
    const ids = (s.search || []).filter((x) => normT(x.label || "") === n).map((x) => x.id).slice(0, 5);
    if (!ids.length) return "";
    type Cl = Record<string, { mainsnak?: { datavalue?: { value?: { id?: string } } } }[]>;
    const e = (await getT(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${ids.join("|")}&props=claims&format=json`, 7000)) as { entities?: Record<string, { claims?: Cl }> };
    const val = (c: Cl | undefined, p: string) => (c?.[p] || []).map((x) => x.mainsnak?.datavalue?.value?.id).filter((x): x is string => !!x);
    const game = ids.map((id) => e.entities?.[id]?.claims).find((c) => val(c, "P31").includes("Q7889") && (val(c, "P178").length || val(c, "P123").length));
    const dv = game ? (val(game, "P178").length ? val(game, "P178") : val(game, "P123")).slice(0, 3) : [];
    if (!dv.length) return "";
    const l = (await getT(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${dv.join("|")}&props=labels&languages=pl|en&format=json`, 7000)) as { entities?: Record<string, { labels?: Record<string, { value: string }> }> };
    return dv.map((id) => l.entities?.[id]?.labels?.pl?.value || l.entities?.[id]?.labels?.en?.value || "").filter(Boolean).join(", ");
  } catch {
    return "";
  }
}

type GP = { id: number; title: string; users?: number; worth?: string; image?: string; open_giveaway_url?: string; gamerpower_url?: string; end_date?: string; type?: string; status?: string; platforms?: string };
async function gamerpower(platform: string, extra = ""): Promise<GP[]> {
  try {
    const j = await getT(`https://www.gamerpower.com/api/giveaways?platform=${platform}&type=game${extra}`);
    return Array.isArray(j) ? (j as GP[]).filter((g) => g && g.title && (!g.status || /active/i.test(g.status))) : [];
  } catch {
    return [];
  }
}
const gpTitle = (t: string) => t.replace(/\s*\((?:GOG|Steam|Epic Games|EA app|Origin|PC|Android|Google Play|Play Store|iOS)[^)]*\)\s*/gi, " ").replace(/\s*(Giveaway|Free Game|Free)\s*$/i, "").replace(/\s+/g, " ").trim();
/** Data końca GamerPower ("2026-12-20 23:59:00", czas UTC). */
const gpEnd = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? Date.parse(s.replace(" ", "T") + "Z") || 0 : 0);

/* ---------- Google Play (Kamil 2026-12-19: „w darmowych grach bierzmy też pod uwagę popularne gry na Google Play”) ----------
 * Płatne gry na Androida rozdawane teraz za darmo (GamerPower platform=android, od najpopularniejszych).
 * Dane gry ze strony gry w Google Play (/store/apps/details nie jest zablokowane w robots.txt; wyszukiwarki Play nie używamy,
 * bo /store/search jest zablokowane): nazwa, twórca, ikona, liczba ocen i pobrań. Zostają tylko POPULARNE gry
 * (min. 100 tys. pobrań albo 1000 ocen), żeby nie zasypywać listy mało znanymi grami. */
type PlayInfo = { id: string; title: string; dev: string; img: string; installs: number; ratings: number };
const PLAY_ID = /play\.google\.com\/store\/apps\/details\?(?:[^"'\s<>]*&(?:amp;)?)?id=([A-Za-z0-9_.]+)/;
async function getHtml(url: string, ms = 8000): Promise<{ url: string; html: string } | null> {
  try {
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36", "Accept-Language": "en" }, redirect: "follow", signal: AbortSignal.timeout(ms) });
    if (!r.ok) return null;
    return { url: r.url, html: (await r.text()).slice(0, 1_500_000) };
  } catch {
    return null;
  }
}
/** „1M+”, „100K+”, „5,000+” → liczba. */
const playNum = (s: string) => {
  const m = /^([\d.,]+)\s*([KMB])?/i.exec(s.trim());
  if (!m) return 0;
  const v = Number(m[1].replace(/,/g, "")) || 0;
  const mul = ({ K: 1e3, M: 1e6, B: 1e9 } as Record<string, number>)[(m[2] || "").toUpperCase()] || 1;
  return Math.round(v * mul);
};
async function playDetails(id: string): Promise<PlayInfo | null> {
  const r = await getHtml(`https://play.google.com/store/apps/details?id=${encodeURIComponent(id)}&hl=en&gl=PL`);
  if (!r) return null;
  let ld: any = null;
  for (const m of r.html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    try {
      const j = JSON.parse(m[1]);
      if (j && (j["@type"] === "SoftwareApplication" || j.name)) {
        ld = j;
        break;
      }
    } catch {
      /* następny */
    }
  }
  const dec = (t: string) => t.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
  const title = dec(String(ld?.name || /<h1[^>]*>(?:<span[^>]*>)?([^<]+)</.exec(r.html)?.[1] || ""));
  if (!title) return null;
  const dev = dec(String(ld?.author?.name || /href="\/store\/apps\/dev(?:eloper)?\?id=[^"]*"[^>]*>(?:<span[^>]*>)?([^<]+)</.exec(r.html)?.[1] || ""));
  const inst = />([\d.,]+\s*[KMB]?)\+<\/div>\s*<div[^>]*>\s*Downloads/i.exec(r.html)?.[1] || "";
  const img = String(ld?.image || "");
  return {
    id, title, dev, installs: inst ? playNum(inst) : 0,
    ratings: Number(ld?.aggregateRating?.ratingCount) || 0,
    img: /^https:\/\/play-lh\.googleusercontent\.com\//.test(img) ? img.replace(/=[^/]*$/, "") + "=w480" : "",
  };
}
async function androidFree(usd: number): Promise<FreeGame[]> {
  // rozdania ze sklepu Epic na telefon (np. The Dark Meadow) to nie Google Play: pomijamy, jak w Epic Games
  const L = (await gamerpower("android", "&sort-by=popularity"))
    .filter((g) => /android/i.test(g.platforms || "android") && !/epic games/i.test(g.platforms || ""))
    .slice(0, 12);
  const rows = await Promise.all(
    L.map(async (g) => {
      // id gry w Google Play: z adresu rozdania (przekierowanie na stronę gry albo link w treści strony)
      let pid = "";
      for (const u of [g.open_giveaway_url, g.gamerpower_url]) {
        if (pid || !u) continue;
        const r = await getHtml(u, 7000);
        pid = (r && (PLAY_ID.exec(r.url)?.[1] || PLAY_ID.exec(r.html)?.[1])) || "";
      }
      return { g, info: pid ? await playDetails(pid) : null, pid };
    }),
  );
  const known = rows.filter((x) => x.info);
  const popular = (x: (typeof rows)[number]) => !!x.info && (x.info.installs >= 100_000 || x.info.ratings >= 1000);
  // gdy Google Play w ogóle nie odpowiada, zostaje 5 najpopularniejszych rozdań wg GamerPower
  const keep = known.length ? rows.filter(popular) : rows.slice(0, 5);
  return keep.map(({ g, info, pid }) => {
    const v = Number(String(g.worth || "").replace(/[^0-9.]/g, ""));
    return {
      id: "play-" + (pid || g.id),
      store: "Google Play" as const,
      title: info?.title || gpTitle(g.title),
      dev: info?.dev || "",
      img: info?.img || g.image || "",
      url: pid ? `https://play.google.com/store/apps/details?id=${pid}` : g.open_giveaway_url || "https://play.google.com/store/games",
      until: gpEnd(g.end_date),
      normal: v > 0 && usd ? Math.round(v * usd * 100) / 100 : 0,
    };
  });
}

async function freeAll(): Promise<{ items: FreeGame[]; failed: string[] }> {
  const failed: string[] = [];
  const safe = async (name: string, p: Promise<FreeGame[]>) => {
    try {
      return await p;
    } catch (e) {
      console.log("darmowe blad", name, String(e).slice(0, 160));
      failed.push(name);
      return [];
    }
  };
  const [epic, steam, gog, gpGog, gpEa, gpSteam, usd, gpEpic, trials, beta] = await Promise.all([
    safe("Epic Games", epicFree()),
    safe("Steam", steamFree()),
    safe("GOG", gogFree()),
    gamerpower("gog"),
    gamerpower("origin"),
    gamerpower("steam"),
    rateUsdPln(),
    gamerpower("epic-games-store"),
    safe("Steam (do przetestowania)", steamTrials()),
    safe("Bety i playtesty", betas()),
  ]);
  const play = await safe("Google Play", androidFree(usd));
  const worth = (w?: string) => {
    const v = Number(String(w || "").replace(/[^0-9.]/g, ""));
    return v > 0 && usd ? Math.round(v * usd * 100) / 100 : 0;
  };
  // Epic: zwykła cena z GamerPower, gdy Epic podaje 0
  for (const e of epic) if (!e.normal) e.normal = worth(gpEpic.find((g) => normT(gpTitle(g.title)) === normT(e.title))?.worth);
  // Steam: data końca z GamerPower, gdy strona gry jej nie pokazała
  for (const s of steam) if (!s.until) s.until = gpEnd(gpSteam.find((g) => normT(gpTitle(g.title)) === normT(s.title))?.end_date);
  // GOG: rozdawane z GamerPower (te ze strony głównej GOG) + data końca dla gier z katalogu
  const gogT = new Set(gog.map((g) => normT(g.title)));
  for (const g of gog) if (!g.until) g.until = gpEnd(gpGog.find((x) => normT(gpTitle(x.title)) === normT(g.title))?.end_date);
  const extraGog = await Promise.all(
    gpGog.filter((x) => !gogT.has(normT(gpTitle(x.title)))).slice(0, 6).map(async (x) => {
      const t = gpTitle(x.title), p = await gogInfo(t), s = p && (p.developers || []).length ? null : await steamInfo(t);
      return {
        id: "gog-gp" + x.id, store: "GOG" as const, title: p?.title || t,
        dev: (p?.developers || []).join(", ") || (s?.developers || []).join(", ") || (p?.publishers || []).join(", "),
        img: p?.coverHorizontal || x.image || "", url: x.open_giveaway_url || p?.storeLink || "https://www.gog.com/pl/",
        until: gpEnd(x.end_date), normal: Number(p?.price?.baseMoney?.amount) || worth(x.worth),
      };
    }),
  );
  // Epic: inne darmowe gry Epic (poza tygodniowymi), które zna GamerPower
  const epicT = new Set(epic.map((g) => normT(g.title)));
  const extraEpic = await Promise.all(
    gpEpic.filter((x) => !epicT.has(normT(gpTitle(x.title))) && /\bPC\b/.test(x.platforms || "PC") && !/\(mobile\)/i.test(x.title)).slice(0, 8).map(async (x) => {
      const t = gpTitle(x.title), s = await steamInfo(t);
      return {
        id: "epic-gp" + x.id, store: "Epic Games" as const, title: t,
        dev: (s?.developers || []).join(", ") || (s?.publishers || []).join(", "),
        img: x.image || s?.header_image || "", url: x.open_giveaway_url || "https://store.epicgames.com/pl/free-games",
        until: gpEnd(x.end_date), normal: s?.price_overview ? s.price_overview.initial / 100 : worth(x.worth),
      };
    }),
  );
  const ea = await Promise.all(
    gpEa.slice(0, 6).map(async (x) => {
      const t = gpTitle(x.title), s = await steamInfo(t);
      return {
        id: "ea-" + x.id, store: "EA app" as const, title: s?.name || t,
        dev: (s?.developers || []).join(", ") || (s?.publishers || []).join(", "),
        img: s?.header_image || x.image || "", url: x.open_giveaway_url || "https://www.ea.com/pl/ea-app",
        until: gpEnd(x.end_date), normal: s?.price_overview ? s.price_overview.initial / 100 : worth(x.worth),
      };
    }),
  );
  // Twórcy dla gier, których źródło ich nie podało (Kamil: każda gra ma mieć twórców)
  const items: FreeGame[] = [...epic, ...extraEpic, ...steam, ...gog, ...extraGog, ...ea, ...play, ...trials, ...beta];
  await Promise.all(
    items.filter((g) => !g.dev || !g.normal).map(async (g) => {
      const s = await steamInfo(g.title);
      if (!g.dev) g.dev = (s?.developers || []).join(", ") || (s?.publishers || []).join(", ");
      if (!g.dev) g.dev = await wikiDevs(g.title);
      if (!g.normal && s?.price_overview && g.store !== "Google Play") g.normal = s.price_overview.initial / 100;
    }),
  );
  const now = Date.now();
  return { items: items.filter((g) => g.soon || !g.until || g.until > now), failed };
}

// Fortnite (Kamil 2026-12-18): wyszukiwarka przedmiotów (skiny postaci, bronie, auta, buty, instrumenty…) z grafiką
// i datą ostatniego pojawienia się w sklepie + dzisiejszy sklep (do codziennego sprawdzania o 10:00). Źródło: fortnite-api.com (bez klucza).
type FnRaw = { id?: string; name?: string; title?: string; type?: { displayValue?: string; value?: string }; rarity?: { displayValue?: string }; set?: { value?: string }; images?: Record<string, any>; shopHistory?: string[]; added?: string };
const FN = "https://fortnite-api.com/v2/";
let fnShopC: { at: number; v: Record<string, { p: number; r: number; out: string }> } | null = null;
let fnOtherC: { at: number; v: (FnRaw & { cat: string })[] } | null = null;
async function fnGet(path: string): Promise<any> {
  const r = await fetch(FN + path, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  if (r.status === 404) return { data: [] };
  if (!r.ok) throw new Error(`fortnite ${r.status}`);
  return r.json();
}
async function fnShop(): Promise<Record<string, { p: number; r: number; out: string }>> {
  if (fnShopC && Date.now() - fnShopC.at < 15 * 60e3) return fnShopC.v;
  const j = await fnGet("shop?language=pl");
  const out: Record<string, { p: number; r: number; out: string }> = {};
  for (const e of j?.data?.entries || []) {
    for (const k of ["brItems", "cars", "instruments", "legoKits", "tracks"])
      for (const it of Array.isArray(e[k]) ? e[k] : [])
        if (it && typeof it.id === "string") {
          const id = it.id.toLowerCase();
          // ten sam przedmiot bywa osobno i w zestawie: zapamiętujemy najtańszą ofertę
          if (!out[id] || (+e.finalPrice || 0) < out[id].p) out[id] = { p: +e.finalPrice || 0, r: +e.regularPrice || 0, out: String(e.outDate || "") };
        }
  }
  fnShopC = { at: Date.now(), v: out };
  return out;
}
async function fnOther(): Promise<(FnRaw & { cat: string })[]> {
  if (fnOtherC && Date.now() - fnOtherC.at < 6 * 3600e3) return fnOtherC.v;
  const all: (FnRaw & { cat: string })[] = [];
  for (const [path, cat] of [["cosmetics/cars", "Auto"], ["cosmetics/instruments", "Instrument"]] as const) {
    try {
      const j = await fnGet(path + "?language=pl&responseFlags=4");
      for (const it of Array.isArray(j?.data) ? j.data : []) all.push({ ...it, cat });
    } catch {
      /* brak jednej kategorii nie psuje wyszukiwania */
    }
  }
  fnOtherC = { at: Date.now(), v: all };
  return all;
}
const fnNorm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").replace(/Ł/g, "l").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function fnItem(x: FnRaw & { cat?: string }, shop: Record<string, { p: number; r: number; out: string }>) {
  const id = String(x.id || "").toLowerCase();
  const im = x.images || {};
  const img = im.smallIcon || im.icon || im.small || im.large || im.featured || "";
  const H = (Array.isArray(x.shopHistory) ? x.shopHistory : []).filter((d) => typeof d === "string").sort();
  const s = shop[id];
  return {
    id,
    name: String(x.name || x.title || "").slice(0, 80),
    type: String(x.type?.displayValue || x.cat || "").slice(0, 40),
    rarity: String(x.rarity?.displayValue || "").slice(0, 30),
    set: String(x.set?.value || "").slice(0, 60),
    img: typeof img === "string" ? img : "",
    last: H.length ? H[H.length - 1].slice(0, 10) : "",
    times: H.length,
    added: String(x.added || "").slice(0, 10),
    now: s ? { p: s.p, r: s.r, out: s.out } : null,
  };
}
async function fnSearch(q: string) {
  const enc = encodeURIComponent(q);
  // po polsku i po angielsku (gracze znają często angielskie nazwy, np. Peely = Skórek)
  const [shop, pl, en, other] = await Promise.all([
    fnShop().catch(() => ({})),
    fnGet(`cosmetics/br/search/all?name=${enc}&matchMethod=contains&language=pl&searchLanguage=pl&responseFlags=4`),
    fnGet(`cosmetics/br/search/all?name=${enc}&matchMethod=contains&language=en&searchLanguage=en`).catch(() => ({ data: [] })),
    fnOther(),
  ]);
  const nq = fnNorm(q);
  const enName = new Map<string, string>();
  for (const x of en?.data || []) if (x && x.id && x.name) enName.set(String(x.id).toLowerCase(), String(x.name));
  const seen = new Set<string>();
  const raw: (FnRaw & { cat?: string })[] = [];
  const add = (x: any) => {
    if (x && x.id && !seen.has(String(x.id).toLowerCase())) {
      seen.add(String(x.id).toLowerCase());
      raw.push(x);
    }
  };
  for (const x of pl?.data || []) add(x);
  // przedmioty znalezione tylko po angielsku: polska nazwa i historia sklepu
  const miss = [...enName.keys()].filter((id) => !seen.has(id)).slice(0, 40);
  if (miss.length) {
    try {
      const j = await fnGet(`cosmetics/br/search/ids?language=pl&responseFlags=4&${miss.map((id) => "id=" + encodeURIComponent(id)).join("&")}`);
      for (const x of Array.isArray(j?.data) ? j.data : []) add(x);
    } catch {
      /* zostają bez nich */
    }
  }
  for (const o of other) if (fnNorm(String(o.name || o.title || "")).includes(nq)) add(o);
  const items = raw
    .map((x) => {
      const it = fnItem(x, shop);
      const e = enName.get(it.id) || "";
      return { ...it, en: e && fnNorm(e) !== fnNorm(it.name) ? e.slice(0, 80) : "" };
    })
    .filter((x) => x.name);
  const rank = (x: { name: string; en: string }) => {
    const r = (t: string) => {
      const n = fnNorm(t);
      return !n ? 3 : n === nq ? 0 : n.startsWith(nq) ? 1 : 2;
    };
    return Math.min(r(x.name), r(x.en));
  };
  items.sort((a, b) => rank(a) - rank(b) || (b.now ? 1 : 0) - (a.now ? 1 : 0) || b.last.localeCompare(a.last) || a.name.localeCompare(b.name, "pl"));
  return items.slice(0, 40);
}

export async function GET(request: Request): Promise<Response> {
  const sp = new URL(request.url).searchParams;
  const fq = (sp.get("fn") || "").trim().slice(0, 60);
  if (fq) {
    try {
      if (fq === "@sklep") {
        const shop = await fnShop();
        return Response.json({ updated: Date.now(), items: shop }, { headers: { "Cache-Control": "public, max-age=300, s-maxage=900", "X-Robots-Tag": "noindex" } });
      }
      if (fq.length < 2) return json({ items: [] });
      return Response.json({ items: await fnSearch(fq) }, { headers: { "Cache-Control": "public, max-age=600, s-maxage=1800", "X-Robots-Tag": "noindex" } });
    } catch {
      return json({ error: "blad" }, 502);
    }
  }
  if (sp.get("free")) {
    try {
      const r = await freeAll();
      return Response.json(
        { updated: Date.now(), ...r },
        { headers: { "Cache-Control": r.failed.length ? "public, max-age=300" : "public, max-age=600, s-maxage=3600, stale-while-revalidate=3600", "X-Robots-Tag": "noindex" } },
      );
    } catch {
      return json({ error: "blad" }, 502);
    }
  }
  const dlcT = (sp.get("dlc") || "").trim().slice(0, 100);
  if (dlcT) {
    try {
      return json(await dlcList(dlcT, Math.max(0, parseInt(sp.get("sid") || "0", 10) || 0)));
    } catch {
      return json({ error: "blad" }, 502);
    }
  }
  const dlcp = (sp.get("dlcp") || "").split(",").map((x) => parseInt(x, 10)).filter((x) => x > 0).slice(0, 40);
  if (dlcp.length) {
    try {
      const names = (sp.get("n") || "").split("\n").map((x) => x.trim().slice(0, 100));
      return json({ prices: await dlcPrices(dlcp, names) });
    } catch {
      return json({ error: "blad" }, 502);
    }
  }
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
    const [gg, ends] = await Promise.all([
      ggdeals(items.slice(0, 2).map((x) => x.id)),
      steamEnds(items.filter((x) => x.price && x.price.initial > x.price.final).map((x) => x.id)),
    ]);
    // promocja dnia (Daily Deal) bywa bez daty w API: licznik ze strony gry
    const noEnd = items.filter((x) => x.price && x.price.initial > x.price.final && !ends[x.id]).slice(0, 2);
    (await Promise.all(noEnd.map((x) => steamEnd(x.id)))).forEach((e, i) => { if (e > Date.now()) ends[noEnd[i].id] = e; });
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
              ...(ends[x.id] ? { until: ends[x.id] } : {}),
            }
          : { final: 0, initial: 0, discount: 0, currency: "PLN", url: `https://store.steampowered.com/app/${x.id}/`, none: true },
        deals: i < 2 ? await deals(x.id) : [],
        gg: gg[x.id] || null,
      })),
    );
    return json({ results });
  } catch {
    return json({ error: "blad" }, 502);
  }
}
