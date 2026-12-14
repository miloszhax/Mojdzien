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
        // Kamil 2026-12-14 (BOMBANANA!: 6,43 zł zamiast 28,30 zł): lowPrice z JSON-LD bywa ofertą spoza
        // regionu, a nie tą z kasy. Główna oferta strony to data_info.price (bez opłaty Difmarka, ok. 7,4%);
        // kwota z kasy = data_info.price × opłata. Sprawdzone: JWE3 23,392 → 104,3 zł (kasa 104,53), BOMBANANA 6,34 → 28,3 zł (kasa 28,30).
        const info = /data_info\\?"\s*:\s*\{[^}]*?\\?"price\\?"\s*:\s*\\?"?([\d.]+)/.exec(page);
        const lowM = /"lowPrice"\s*:\s*"?([\d.]+)/.exec(page);
        const base = info ? Number(info[1]) : 0;
        const lowV = lowM ? Number(lowM[1]) : 0;
        // opłata: z lowPrice, gdy to ta sama oferta (lowPrice 3–12% wyżej), inaczej typowe 7,43%
        const feeK = base > 0 && lowV > base * 1.03 && lowV < base * 1.12 ? lowV / base : 1.0743;
        const total = base > 0 ? Math.round(base * feeK * 100) / 100 : 0;
        const low = total > 0 ? [String(total), String(total)] : lowM;
        const cur = /"priceCurrency"\s*:\s*"([A-Z]{3})"/.exec(page);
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
  const out: Record<string, { steam: { final: number; discount: number; url: string } | null; free?: boolean; best: BestOffer | null }> = {};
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
  const dl = await Promise.all(ids.map((x, i) => (i < 20 ? deals(x) : Promise.resolve([]))));
  const [gg, dm] = await Promise.all([ggP, dmP]);
  ids.forEach((x, i) => {
    const d = po?.[x]?.data;
    const p = d && !Array.isArray(d) ? d.price_overview : undefined;
    const best = (dl[i] as { store: string; drm: string; pln: number; url: string }[])
      .filter((o) => o.drm === "Steam" && !/^steam$/i.test(o.store) && o.pln > 0)
      .sort((a, b) => a.pln - b.pln)[0];
    const cand: BestOffer[] = best ? [{ store: best.store, pln: best.pln, url: best.url }] : [];
    const g = gg[x];
    if (g && g.keyshops > 0) cand.push({ store: "Keyshopy (GG.deals)", pln: g.keyshops, url: g.url });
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
      steam: p ? { final: p.final / 100, discount: p.discount_percent || 0, url: `https://store.steampowered.com/app/${x}/` } : null,
      free: po?.[x]?.success === true && !p ? true : undefined,
      best: cand[0] || null,
    };
  });
  return out;
}

export async function GET(request: Request): Promise<Response> {
  const sp = new URL(request.url).searchParams;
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
    const gg = await ggdeals(items.slice(0, 2).map((x) => x.id));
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
        gg: gg[x.id] || null,
      })),
    );
    return json({ results });
  } catch {
    return json({ error: "blad" }, 502);
  }
}
