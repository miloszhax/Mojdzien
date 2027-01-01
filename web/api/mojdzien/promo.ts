/**
 * Lista sklepów, dla których Claude codziennie około 10:00 szuka
 * potwierdzonych promocji. GET zwraca {shops}, POST {shops:[...]} zapisuje
 * całą listę (najwyżej 30 nazw po 40 znaków). Wyniki leżą w /promo.json,
 * który zadanie Claude wgrywa do repo.
 */

const MAX_SHOPS = 30;
const KEY = "md:shops";

type Store = { url: string; token: string };

function store(): Store | null {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").trim();
  const token = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  return url && token ? { url, token } : null;
}

async function redis(s: Store, cmd: (string | number)[]): Promise<unknown> {
  const res = await fetch(s.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${s.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`redis ${res.status}`);
  const j = (await res.json()) as { result?: unknown; error?: string };
  if (j.error) throw new Error(j.error);
  return j.result ?? null;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

export function cleanShops(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > MAX_SHOPS) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of v) {
    if (typeof x !== "string") return null;
    const n = x.normalize("NFC").trim().replace(/\s+/g, " ");
    if (!n || n.length > 40 || /[<>]/.test(n)) return null;
    const k = n.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      out.push(n);
    }
  }
  return out;
}

/* ---------- Ceny produktów (zakładka 💰 Ceny) ----------
 * Kamil 2026-12-15: prawdziwe ceny ze sklepów w aplikacji. Ceneo i Skąpiec blokują roboty,
 * Nokaut jest zamknięty, Allegro nie daje wyszukiwarki ofert zwykłym aplikacjom, więc ceny
 * idą z Google Zakupów przez SerpApi (klucze w SERPAPI_KEY, SERPAPI_KEY2, SERPAPI_KEY3; darmowo 250 wyszukiwań/mies. na konto).
 * GET ?ceny=<produkt> zwraca {offers:[{t,s,p,d,u,img}]}: t tytuł, s sklep, p cena, d dostawa
 * (0 = darmowa, null = nieznana), u link. Wynik trzyma CDN Vercela 12 h, żeby oszczędzać limit.
 */
type Offer = { t: string; s: string; p: number; d: number | null; u: string; img: string; k?: string; op?: number; n?: number; e?: number; c?: string[]; gone?: boolean };

/** Ile sztuk zostało, gdy sklep to podaje („Zostały 3 szt.”, „Only 2 left”, „Ostatnia sztuka”). Kamil 2026-12-17. */
export function parseStock(v: unknown): number | undefined {
  const t = fold((Array.isArray(v) ? v : [v]).filter((x) => typeof x === "string").join(" · "));
  if (!t) return undefined;
  if (/ostatni[ae]? (sztuk|egzemplarz)|last (one|item)|only one left/.test(t)) return 1;
  const m =
    t.match(/(?:zostal[oay]?|zostala|tylko|jeszcze|pozostal[oay]?|only)\s*:?\s*(?:tylko\s*)?(\d{1,4})\s*(?:szt|sztuk|egz|left|in stock|na stanie|w magazynie)/) ||
    t.match(/(\d{1,4})\s*(?:szt\.?|sztuk[ai]?)\s*(?:na stanie|w magazynie|dostepn|zostal|left)/) ||
    t.match(/(?:na stanie|w magazynie|dostepn\w*)\s*:?\s*(\d{1,4})\s*(?:szt|sztuk)/);
  const n = m ? parseInt(m[1], 10) : NaN;
  return n > 0 && n < 1000 ? n : undefined;
}

const fold = (x: string) => x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l");

export function parseDelivery(v: unknown): number | null {
  if (typeof v !== "string" || !v.trim()) return null;
  // „Darmowy zwrot · Dostawa 15 zł” to nie darmowa dostawa: patrzymy tylko na części o dostawie, jeśli są
  const parts = fold(v).split(/\s*·\s*/);
  const dl = parts.filter((x) => /dostaw|wysyl|przesyl|kurier|shipping|delivery/.test(x));
  const t = (dl.length ? dl : parts.filter((x) => !/zwrot|return/.test(x))).join(" · ");
  if (/bezplatn|darmow|gratis|free/.test(t)) return 0;
  const m = t.match(/(\d[\d\s\u00a0]*(?:[.,]\d{1,2})?)\s*(?:zl|pln)/);
  if (!m) return null;
  const n = parseFloat(m[1].replace(/[\s\u00a0]/g, "").replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

/** Używane i z lombardów/komisów pomijamy (Kamil chce cen nowych produktów; lombardy zaniżały ceny o 2/3). */
const USED_SHOPS = /allegro ?lokalnie|loombard|lombard|komis|cex|olx|vinted|sprzedajemy|second ?hand/;
const USED_WORDS = /uzywan|odnowion|refurb|powystawow|ekspozyc|poleasing|outlet|second|b\/u|po zwrocie|uszkodzon/;
/** „29 zł” w T-Mobile to rata z abonamentem, nie cena produktu (Kamil 2027-01-01). */
const PLAN = /z abonament|w abonamen|ofercie ratalnej|z umowa/;
export function isUsed(o: Record<string, unknown>): boolean {
  if (o.second_hand_condition) return true;
  if (typeof o.title === "string" && PLAN.test(fold(o.title))) return true;
  const src = fold(typeof o.source === "string" ? o.source : "");
  if (USED_SHOPS.test(src)) return true;
  const txt = fold([o.title, o.tag, o.snippet, ...(Array.isArray(o.extensions) ? o.extensions : [])].filter((x) => typeof x === "string").join(" "));
  return USED_WORDS.test(txt);
}

/** Akcesoria (etui, nauszniki „do …”, kable) i oferty pasujące do wielu modeli naraz, chyba że ktoś ich szuka. */
const ACC = /\b(etui|pokrowi\w*|case|nausznik\w*|gabk\w*|poduszk\w*|pady?|kabel|kable|ladowark\w*|folia|szklo|uchwyt|stojak|zamiennik|dongle|accessory|akcesori\w*|odbiornik\w*|cable|usb|mesh|grip\w*|corepad|skin\w*|naklejk\w*|feet|slizgacz\w*|glide\w*)\b/;
/* „do”, „for”, „zestaw” i 3+ ukośniki odrzucamy tylko przy sprzęcie z numerem modelu (etui „do Aerox 3”).
 * Kamil 2026-12-15: szukanie wszystkiego (biżuteria, ubrania, suplementy, płyny): „krem do twarzy”, „zestaw kolczyków” zostają. */
const ACC_WEAK = /\b(zestaw\w*|do|for)\b/;
export function isAccessory(q: string, title: string): boolean {
  const fq = fold(q), ft = fold(title);
  const model = /\d/.test(fq.replace(/\b\d+\s?(m|cm|mm|ml|l|g|kg|szt|kaps|tabl|caps|tabs)\b|\bspf\s?\d+|\b\d+\s?(k|ct|karat\w*)\b|\b(585|750|925|333|375)\b/g, " "));
  const elec = model && /\b(mysz\w*|sluchawk\w*|klawiatur\w*|monitor\w*|telefon\w*|smartfon\w*|laptop\w*|tablet\w*|kontroler\w*|pad|konsol\w*|aparat\w*|glosnik\w*|zegarek|smartwatch|router|dysk\w*|karta|kabel|ladowark\w*|tv|telewizor\w*|iphone|galaxy|xbox|playstation|ps5|switch)\b/.test(fq + " " + ft);
  if (model && !/\d\s?[gt]b\b/i.test(title) && (title.match(/\//g) || []).length >= 3) return true; // „340/16GB/512/W11” to konfiguracja laptopa (Kamil 2027-01-01)
  if (ACC.test(fq)) return false;
  if (elec && !ACC_WEAK.test(fq) && ACC_WEAK.test(ft)) return true;
  return (model || elec) && ACC.test(ft);
}

/** Odrzuca wyniki, które nie pasują do wpisanej nazwy (np. etui zamiast telefonu, gdy Google doda „podobne”). */
/* Kamil 2026-12-15: ten sam model nie może być w wynikach kilka razy z różnymi cenami.
 * Klucz modelu = słowa z wyszukiwania obecne w tytule + znaczniki wariantu (gen 2, kolor, pro/max…, kody typu hd9876),
 * bez parametrów technicznych (dpi, ms, W, GB…) i reszty opisu. */
const COLOR_GROUPS: [RegExp, string][] = [
  [/^(czarn\w*|black|onyx)$/, "black"],
  [/^(bia[l]\w*|bial\w*|white|snow|ghost)$/, "white"],
  [/^(niebiesk\w*|blue|granat\w*)$/, "blue"],
  [/^(czerwon\w*|red)$/, "red"],
  [/^(rozow\w*|pink)$/, "pink"],
  [/^(zielon\w*|green)$/, "green"],
  [/^(szar\w*|grey|gray|grafit\w*)$/, "grey"],
  [/^(srebrn\w*|silver)$/, "silver"],
  [/^(zlot\w*|gold)$/, "gold"],
  [/^(fioletow\w*|purple)$/, "purple"],
];
/** Kody modelu z zapytania (litery + cyfry, min. 5 znaków, np. AW2725DF, WH1000XM5): one same wyznaczają produkt. */
/* Słowa do porównywania modeli (Kamil 2026-12-15, kabel Hama HDMI 2.1 8K 5m: 1 sklep zamiast wielu):
 * „5 m” = „5m”, wersje z kropką (HDMI 2.1, Bluetooth 5.3) i rozdzielczości (7680x4320) to parametry, nie model. */
export function mtok(x: string): string[] {
  return fold(x)
    .replace(/\b\d+[.,]\d+\b/g, " ")
    .replace(/\b\d+\s?x\s?\d+\b/g, " ")
    .replace(/\b(\d+)[\s-]?(?:w|in)[\s-]?1\b/g, "$1in1") // „46in1” = „46 w 1”; „115 in 1” to inny zestaw (Kamil 2027-01-01)
    .replace(/\b(\d+)\s+(m|cm|mm|ml|l|g|kg|k|gb|tb|w|hz|szt|kaps|tabl|gbit|gbps|mbps|mb)\b/g, "$1$2")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}
/* Parametr z jednostką (5m, 500g, 1l, 128gb) wymagamy tylko, gdy oferta podaje tę samą jednostkę:
 * „Hama Kabel HDMI Ultra High Speed” bez długości w tytule zostaje, „… 3m” odpada. */
const UNIT = /^\d+(m|cm|mm|ml|l|g|kg|k|gb|tb|mah|w|hz|szt|kaps|tabl|gbit|gbps|mbps|mb|in1)$/;
export function unitOk(w: string, tset: Set<string>): boolean {
  const u = UNIT.exec(w);
  if (!u) return tset.has(w);
  if (tset.has(w)) return true;
  return ![...tset].some((t) => UNIT.exec(t)?.[1] === u[1]);
}
/** Zapytanie bez numeru modelu (same słowa i parametry typu 500g, 5l, srebro 925, SPF 50). */
export function isGeneric(q: string): boolean {
  const f = fold(q).replace(/\bspf\s?\d+|\b(585|750|925|333|375)\b|\b\d+\s?(k|ct|karat\w*)\b/g, " ");
  return !mtok(f).some((w) => /\d/.test(w) && !UNIT.test(w));
}
export function strongCodes(q: string): string[] {
  return fold(q)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 5 && /[a-z]/.test(w) && /\d/.test(w) && !/^\d+(hz|ms|gb|tb|mb|w|mah|dpi|mm|cm|m|fps|k|p|cali|gbps|gbit|mbps)$/.test(w) && !/^\d+(in|w)1$/.test(w) && !/^\d+x\d+$/.test(w)); // 7680x4320 to rozdzielczość, nie model (Kamil 2026-12-15, kabel Hama: 1 sklep)
}
const VARW = /^(wireless|pro|max|mini|plus|ultra|lite|se|xl|xxl)$/;

export function modelKey(q: string, title: string): { base: string; color: string } {
  const clean = (x: string) =>
    fold(x)
      .replace(/\d+[.,]\d+/g, " ")
      .replace(/\b\d+\s?x\s?\d+\b/g, " ")
      .replace(/\b\d+[\s-]?(?:w|in)[\s-]?1\b/g, " ")
      .replace(/\bw(?:in)?1[01][hp]?\b/g, " ")
      .replace(/\b\d+\s?(dpi|ms|hz|w|mah|gb|tb|mb|l|mm|cm|m|h|cali|gbit|gbps|mbps|atm|")\b/g, " ");
  const qset = new Set(clean(q).split(/[^a-z0-9]+/).filter(Boolean).map((w) => (/^bezprzewodow/.test(w) ? "wireless" : w)));
  const syn = (w: string) => (/^bezprzewodow/.test(w) ? "wireless" : w);
  const tw = clean(title).split(/[^a-z0-9]+/).filter(Boolean).map(syn);
  const parts = new Set<string>();
  const codes = strongCodes(q).filter((c) => tw.includes(c));
  const strong = codes.length > 0;
  codes.forEach((c) => parts.add(c));
  let color = "";
  tw.forEach((w, i) => {
    if (strong) {
      if (w === "gen" && /^\d+$/.test(tw[i + 1] || "")) parts.add("gen" + tw[i + 1]);
      else if (VARW.test(w)) parts.add(w);
    } else if (qset.has(w)) parts.add(w);
    else if (w === "gen" && /^\d+$/.test(tw[i + 1] || "")) parts.add("gen" + tw[i + 1]);
    else if (/^(pro|max|mini|plus|ultra|lite|se|xl|xxl|wireless)$/.test(w)) parts.add(w);
    else if (/[a-z]/.test(w) && /\d/.test(w) && w.length <= 10) parts.add(w);
    else if (/^\d{1,2}$/.test(w) && tw[i - 1] !== "gen") parts.add(w);
    const c = COLOR_GROUPS.find(([re]) => re.test(w));
    if (c && !color) color = c[1];
  });
  return { base: [...parts].sort().join(" "), color };
}

/* Kamil 2026-12-15: „ta myszka nie jest warta 900 zł”, „Aerox 3 USB-C za 80 zł” (akcesorium).
 * Przy 4+ ofertach odrzucamy ceny poniżej 40% i powyżej 200% mediany. */
export function dropOutliers<T extends { p: number; d?: number | null }>(list: T[], low = 0.4): T[] {
  if (list.length < 3) return list;
  if (list.length === 3) low = 0; // przy 3 ofertach tylko górny próg (Kaufland 897 zł przy 219 i 333 zł)
  const v = list.map((o) => o.p + (o.d ?? 0)).sort((a, b) => a - b);
  const med = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  return list.filter((o) => {
    const t = o.p + (o.d ?? 0);
    return t >= med * low && t <= med * 2;
  });
}

export function dedupeModels(q: string, list: Offer[]): Offer[] {
  // Kamil 2026-12-15: „aerox 3 wireless” ma dać zwykłą wersję i Gen 2, nie 10 pozycji: kolory to ten sam model
  const groups = new Map<string, Offer[]>();
  const generic = isGeneric(q);
  for (const o of list) {
    if (!hasModel(q, o.t)) continue;
    // ogólne zapytanie („kreatyna monohydrat 500g”, „naszyjnik srebrny 925”) = różne marki i wzory,
    // więc łączymy tylko ten sam produkt Google (catalogid) albo ten sam tytuł (Kamil 2026-12-15: szukanie wszystkich rodzajów produktów)
    const k = generic ? (/catalogid:(\d+)/.exec(o.u)?.[1] || mtok(o.t).sort().join(" ")) : modelKey(q, o.t).base;
    (groups.get(k) || groups.set(k, []).get(k)!).push(o);
  }
  // Google wrzuca do „Wireless” przewodową za 149,99 zł: przy 3+ ofertach modelu cena poniżej
  // 60% mediany modelu to inny wariant, więc jej nie bierzemy
  const tot = (o: Offer) => o.p + (o.d ?? 0);
  // tylko w grupach wariantu (wireless, pro, Gen 2…); zwykła wersja bywa naprawdę dużo tańsza
  const VAR = /(^| )(wireless|pro|max|mini|plus|ultra|lite|se|xl|xxl|gen\d+)( |$)/;
  return [...groups.entries()].flatMap(([k, g]) => {
    const l = [...g].sort((a, b) => tot(a) - tot(b));
    // laptopy i komputery: pod jednym tytułem Google trzyma różne konfiguracje (16/512 za 3333 zł i 32 GB/1 TB za 4499 zł),
    // więc obok najtańszej pokazujemy też następną wyraźnie droższą (Kamil 2027-01-01)
    if (/\b(laptop|notebook|ultrabook|komputer|macbook)\b/.test(fold(l[0].t))) return [l[0], ...l.filter((o) => tot(o) >= 1.2 * tot(l[0])).slice(0, 1)];
    if (l.length < 3 || !VAR.test(k)) return l[0];
    const med = tot(l[Math.floor(l.length / 2)]);
    return l.find((o) => tot(o) >= 0.6 * med) || l[0];
  });
}

/** Nazwa modelu (słowo przed numerem), numer i wariant z zapytania (wireless, pro…) są w tytule. */
export function hasModel(q: string, title: string): boolean {
  const syn = (w: string) => (/^bezprzewodow/.test(w) ? "wireless" : w);
  const qw = mtok(q).map(syn);
  const tset = new Set(mtok(title).map(syn));
  const sc = strongCodes(q);
  const need = sc.length
    ? // pełny kod (WH-1000XM5) wystarcza: sklepy często nie piszą „bezprzewodowe”, a przewodowe odrzuca wireClash
      [...sc, ...qw.filter((w) => VARW.test(w) && !(w === "wireless" && sc.some((c) => /\d{3}/.test(c))))]
    : // wariant (wireless, pro…) wymagany tylko przy modelu z numerem (Aerox 3 Wireless); „kontroler Xbox bezprzewodowy” to nie wariant
      qw.filter((w, i, a) => /\d/.test(w) || (/\d/.test(a[i + 1] || "") && !UNIT.test(a[i + 1])) || (VARW.test(w) && qw.some((x) => /\d/.test(x))));
  return need.every((w) => unitOk(w, tset));
}

/* Kamil 2026-12-20 („wpisałem bezprzewodowy, a wysyła mnie do przewodowych”): nazwa z „bezprzewodowy/wireless”
 * nie może dostać oferty „przewodowy/wired” (i odwrotnie). Tytuł z obiema wersjami („Bluetooth/USB”, „przewodowy i
 * bezprzewodowy”) zostaje. „bezprzewodowy” zawiera „przewodow”, więc przewodowy liczymy tylko jako osobne słowo. */
const WIRELESS_RE = /wireless|bezprzewod|bluetooth|2[.,]4\s?ghz/;
const WIRED_RE = /(^|[^a-z])(wired|przewodow\w*)([^a-z]|$)/;
export function wireClash(name: string, title: string): boolean {
  const n = fold(name), t = fold(title);
  const nWl = WIRELESS_RE.test(n), nWd = WIRED_RE.test(n);
  const tWl = WIRELESS_RE.test(t), tWd = WIRED_RE.test(t);
  if (nWl && !nWd) return tWd && !tWl;
  if (nWd && !nWl) return tWl && !tWd;
  return false;
}

/** WH-1000XM5 (nauszne) i WF-1000XM5 (dokanałowe) to inne produkty: litery przed kodem zaczynającym się od cyfry muszą się zgadzać. */
export function codeClash(name: string, title: string): boolean {
  return strongCodes(name).some((c) => {
    const m = /^([a-z]{0,3})(\d.*)$/.exec(c);
    if (!m) return false;
    const pre = (x: string) => m[1] && x === name ? m[1] : new RegExp("(?:^|[^a-z0-9])([a-z]{1,3})[-\\s]?" + m[2]).exec(fold(x))?.[1];
    const a = pre(name), b = pre(title);
    return !!a && !!b && a !== b;
  });
}

/** Cena na raty („224,95 zł/miesiąc x 20”) to cena jednej raty, więc liczymy całość: 4499 zł (Kamil 2027-01-01). */
export function fullPrice(p: number, label: unknown): number {
  const t = typeof label === "string" ? fold(label) : "";
  const m = /(?:miesi\w*|mies\.?|\bmo(?:nth)?)\s*[x×]\s*(\d{1,3})/.exec(t);
  return m ? Math.round(p * +m[1] * 100) / 100 : /\/\s*(?:miesi|mies|mo\b|month)/.test(t) ? NaN : p;
}
/** mode "price": oferty od najtańszej (do odświeżania obserwowanych); "search": produkty w kolejności Google, bez powtórek. */
export function pickOffers(q: string, raw: unknown[], mode: "price" | "search" = "price", limit = 8): Offer[] {
  const words = fold(q).split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
  const out: (Offer & { sc: number })[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const t = typeof o.title === "string" ? o.title.slice(0, 160) : "";
    const p = typeof o.extracted_price === "number" ? fullPrice(o.extracted_price, o.price) : NaN;
    const u = typeof o.product_link === "string" ? o.product_link : typeof o.link === "string" ? o.link : "";
    if (!t || !(p > 0) || !/^https:\/\//.test(u) || isUsed(o) || isAccessory(q, t) || wireClash(q, t) || codeClash(q, t)) continue;
    if (/[\u0400-\u04ff\u0600-\u06ff\u3040-\u9fff\uac00-\ud7af]/.test(t) || (typeof o.source === "string" && /made-in-china/i.test(o.source))) continue; // zagraniczne oferty, nie dla kupujących z Polski
    if (typeof o.source === "string" && /[\u3040-\u9fff\uac00-\ud7af]/.test(o.source)) continue; // sklepy z Azji
    if (/^\s*\d+\s?x\s/i.test(t) && !/^\s*\d+\s?x\s/i.test(q)) continue; // „2X Smartwatch…” to dwupak
    const ft = fold(t);
    const sc = words.length ? words.filter((w) => ft.includes(w)).length / words.length : 1;
    const img = typeof o.thumbnail === "string" && /^https:\/\//.test(o.thumbnail) ? o.thumbnail : "";
    const k = typeof o.immersive_product_page_token === "string" && o.immersive_product_page_token.length < 4000 ? o.immersive_product_page_token : "";
    out.push({ t, s: typeof o.source === "string" ? o.source.slice(0, 60) : "", p, d: parseDelivery(o.delivery) ?? parseDelivery([o.tag, o.snippet, ...(Array.isArray(o.extensions) ? o.extensions : [])].filter((x) => typeof x === "string" && /dostaw|wysyl|wysył|shipping|delivery/i.test(x)).join(" · ")), u, img, sc, ...(k ? { k } : {}), ...(() => { const n = parseStock([o.tag, o.snippet, o.stock, o.availability, ...(Array.isArray(o.extensions) ? o.extensions : [])]); return n ? { n } : {}; })() });
  }
  const best = out.length ? Math.max(...out.map((o) => o.sc)) : 0;
  const min = limit > 8 ? 0 : Math.min(best, 0.6); // przy dokładaniu sklepów filtruje sameModel
  const ok = out.filter((o) => o.sc >= min);
  if (mode === "search") {
    // grupujemy po modelu z tytułu (catalogid Google bywa wspólny dla przewodowej i Wireless)
    // w wynikach tylko górny próg: tanie akcesoria odpadają po słowach (ACC), a dolny próg wycinał prawdziwe promocje
    return dedupeModels(q, dropOutliers(ok.map(({ sc: _sc, ...o }) => o), 0)).slice(0, 12);
  }
  return ok
    .sort((a, b) => a.p + (a.d ?? 0) - (b.p + (b.d ?? 0)))
    .slice(0, limit)
    .map(({ sc: _sc, ...o }) => o);
}

/* Kamil 2026-12-15: kilka kont SerpApi (SERPAPI_KEY, SERPAPI_KEY2, SERPAPI_KEY3…). Gdy na jednym skończy się
 * miesięczny limit, bierzemy następny. Zwraca odpowiedź SerpApi albo { limit: true }, gdy wszystkie są wyczerpane. */
function serpKeys(): string[] {
  return [process.env.SERPAPI_KEY, process.env.SERPAPI_KEY2, process.env.SERPAPI_KEY3, process.env.SERPAPI_KEY4, process.env.SERPAPI_KEY5]
    .map((k) => (k || "").trim())
    .filter(Boolean);
}
async function serp(params: string, ms: number): Promise<{ ok: boolean; j: any; limit?: boolean }> {
  let last: { ok: boolean; j: any } = { ok: false, j: {} };
  for (const key of serpKeys()) {
    const res = await fetch("https://serpapi.com/search.json?" + params + "&api_key=" + encodeURIComponent(key), { cache: "no-store", signal: AbortSignal.timeout(ms) });
    const j = (await res.json().catch(() => ({}))) as any;
    if (j && typeof j.error === "string" && /run out|limit|exceed/i.test(j.error)) continue;
    return { ok: res.ok, j };
  }
  return { ...last, limit: true };
}

/* Kamil 2026-12-15 („iFixit (EU145475-1)” skopiowane z Ceneo = „Nic nie znalazłem”): kod w nawiasie to kod
 * sklepu/producenta, którego nie ma w tytułach ofert (samym kodem Google znajduje przypadkowe rzeczy, sprawdzone).
 * Filtrujemy więc po nazwie bez nawiasu, a gdy nic nie ma, szukamy jeszcze samą nazwą (drugie wyszukiwanie SerpApi). */
/** Tytuł musi mieć choć jedno dłuższe słowo z zapytania (bez tego „iFixit” przepuszczał żarówki i zegarki). */
export function hasWord(q: string, title: string): boolean {
  const qw = fold(q).split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  if (!qw.length) return true;
  const t = fold(title);
  return qw.some((w) => t.includes(w));
}
/* Kamil 2027-01-01: nazwa laptopa ze sklepu („Acer Swift Go 14 AI 5 340/16GB/512/W11 OLED”) ma konfigurację po ukośnikach,
 * której Google nie ma w tytułach. Do szukania zostaje model i rodzina procesora: „Acer Swift Go 14 AI 5”. */
export function baseName(q: string): string {
  const m = /^(.{6,}?)\s*\/\s*\d+\s?GB\s*\//i.exec(q); // „8/256GB” w telefonie zostaje
  if (!m) return q;
  const w = m[1].trim().split(/\s+/);
  if (w.length > 3 && /\d{3}/.test(w[w.length - 1])) w.pop(); // oznaczenie procesora: 340, 125H, i5-13500H
  return w.join(" ");
}
export function cenyQueries(q: string): { tries: string[]; fq: string } {
  const fq = q.replace(/[(\[][^)\]]*[)\]]/g, " ").replace(/\s+/g, " ").trim() || q;
  const tries = [q, fq, coreName(fq), baseName(fq)].filter((x, i, a) => x && a.indexOf(x) === i);
  return { tries, fq };
}

async function ceny(q: string): Promise<Response> {
  if (!serpKeys().length) return json({ error: "brak-klucza" }, 503);
  try {
    const { tries, fq: fq0 } = cenyQueries(q);
    const fq = coreName(baseName(fq0));
    let offers: Offer[] = [], products: Offer[] = [], ok = false;
    for (const t of tries) {
      const r = await serp("engine=google_shopping&gl=pl&hl=pl&google_domain=google.pl&location=Poland&q=" + encodeURIComponent(t), 20_000);
      if (r.limit) { if (ok) break; return json({ error: "limit" }, 429); }
      const j = r.j as { shopping_results?: unknown[]; error?: string };
      if (!r.ok && !j.shopping_results) continue;
      ok = true;
      const raw = Array.isArray(j.shopping_results) ? j.shopping_results : [];
      offers = pickOffers(fq, raw).map(({ k: _k, ...o }) => o);
      products = pickOffers(fq, raw, "search").filter((o) => hasWord(fq, o.t)).map((o) => shopLink(withColor(o)));
      offers = offers.filter((o) => hasWord(fq, o.t)).map((o) => shopLink(withColor(o)));
      if (products.length) break;
    }
    if (!ok) return json({ error: "blad" }, 502);
    return Response.json(
      { offers, products, checked: Date.now() },
      { headers: { "Cache-Control": "public, s-maxage=43200, stale-while-revalidate=3600", "X-Robots-Tag": "noindex" } },
    );
  } catch {
    return json({ error: "blad" }, 502);
  }
}

/** Liczba sztuk ze strony produktu w sklepie (Kamil 2026-12-17: sklep pisze „Pozostało: 2 sztuki”, a Google tego nie podaje).
 * Pobiera strony równolegle, max 6 s; sklep, który blokuje albo nie odpowiada, po prostu zostaje bez liczby. */
export function stockFromHtml(html: string): number | undefined {
  const lvl = /"inventoryLevel"\s*:\s*\{[^}]*"value"\s*:\s*"?(\d{1,3})"?/.exec(html);
  if (lvl && +lvl[1] > 0 && +lvl[1] < 50) return +lvl[1];
  const txt = html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/\s+/g, " ");
  // tylko wyraźne „zostało N szt.”, bez „ostatnia sztuka” (bywa przy polecanych produktach)
  const m = /(?:pozosta\S{0,3}|zosta\S{0,3}|tylko|only)\s*:?\s*(?:tylko\s*)?(\d{1,3})\s*(?:szt|sztuk|egz|left)/i.exec(txt);
  const n = m ? +m[1] : 0;
  return n > 0 && n < 50 ? n : undefined;
}
/* Kamil 2026-12-20: „Jak są promocje w cenach, to pisz do kiedy one są”. Google Zakupy daty końca nie podają,
 * więc szukamy jej w opisie oferty i na stronie sklepu: napis „Promocja trwa do 24.12.2026” albo JSON-LD priceValidUntil
 * (ten tylko przy promocji i najwyżej 62 dni naprzód, bo sklepy wpisują tam też daty „na zapas”, np. koniec przyszłego roku).
 * Zwraca koniec promocji w ms (sama data = 23:59 tego dnia w Polsce). */
const MONTHS = ["sty", "lut", "mar", "kwi", "maj", "cze", "lip", "sie", "wrz", "paz", "lis", "gru"];
function warsawEnd(y: number, m: number, d: number, hh = 23, mm = 59): number {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && hh >= 0 && hh < 24 && mm >= 0 && mm < 60)) return NaN;
  const utc = Date.UTC(y, m - 1, d, hh, mm);
  if (new Date(utc).getUTCDate() !== d) return NaN;
  // przesunięcie strefy Warszawy w tym dniu (zima +1 h, lato +2 h)
  const wh = +new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", hour: "2-digit", hourCycle: "h23" }).format(new Date(utc));
  const off = (wh - hh + 24) % 24;
  return utc - off * 3600_000;
}
function okEnd(ms: number, now: number, maxDays: number): number | undefined {
  return Number.isFinite(ms) && ms > now - 3600_000 && ms < now + maxDays * 864e5 ? ms : undefined;
}
const DATE_RE = String.raw`(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?|(\d{1,2})\s+([a-z]{3,12})\.?(?:\s+(\d{4}))?`;
const PROMO_END = new RegExp(
  String.raw`\b(?:promocj\w*|wyprzedaz\w*|rabat\w*|obnizk\w*|okazj\w*|cena promocyjna|oferta specjalna|oferta wazna|cena obowiazuje|deal|sale)\b` +
    String.raw`(?:(?!dostaw|wysyl|zamow|odbior|zwrot)[^.;!?]){0,40}?` +
    String.raw`(?:\bdo\b|\buntil\b|\bends?\b|konczy sie)\s*:?\s*(?:dnia\s*)?(?:` + DATE_RE + String.raw`)(?:,?\s*(?:godz\.?\s*)?(\d{1,2}):(\d{2}))?`,
  "g",
);
export function promoEnd(text: string, now = Date.now()): number | undefined {
  const t = fold(text).replace(/\s+/g, " ");
  for (const m of t.matchAll(PROMO_END)) {
    const ms = dateOf(m, now);
    if (ms) return ms;
  }
  return undefined;
}
function dateOf(m: RegExpMatchArray, now: number): number | undefined {
  const hh = m[10] != null ? +m[10] : 23, mm = m[11] != null ? +m[11] : 59;
  const thisYear = +new Date(now).toLocaleDateString("sv", { timeZone: "Europe/Warsaw" }).slice(0, 4);
  // bez roku: najbliższy taki dzień, który jeszcze nie minął
  const pick = (mo: number, d: number, y?: number) => {
    if (y != null) return warsawEnd(y < 100 ? 2000 + y : y, mo, d, hh, mm);
    const a = warsawEnd(thisYear, mo, d, hh, mm);
    return a > now - 3600_000 ? a : warsawEnd(thisYear + 1, mo, d, hh, mm);
  };
  let ms = NaN;
  if (m[1]) ms = pick(+m[2], +m[3], +m[1]);
  else if (m[4]) ms = pick(+m[5], +m[4], m[6] ? +m[6] : undefined);
  else if (m[7]) {
    const mo = MONTHS.indexOf(m[8].slice(0, 3)) + 1;
    if (mo > 0) ms = pick(mo, +m[7], m[9] ? +m[9] : undefined);
  }
  return okEnd(ms, now, 120);
}
export function promoEndFromHtml(html: string, now = Date.now()): number | undefined {
  const txt = html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/\s+/g, " ");
  const fromText = promoEnd(txt, now);
  if (fromText) return fromText;
  const v = /"priceValidUntil"\s*:\s*"(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(html);
  if (!v) return undefined;
  return okEnd(warsawEnd(+v[1], +v[2], +v[3], v[4] != null ? +v[4] : 23, v[5] != null ? +v[5] : 59), now, 62);
}
/* Kamil 2027-01-01 („Piszmy przy każdej ofercie dostępne kolory”; granatowy Hama 6010 prowadził do różowego na Amazonie).
 * Pole oferty c: pierwszy to kolor tej oferty (z tytułu, adresu albo strony sklepu), dalsze to inne kolory do wyboru na stronie sklepu. */
const COLOR_WORDS: [string, string][] = [
  ["(?:rozow\\w*|rozan\\w*|rose|pink)[\\s-]+(?:zlot\\w*|gold)", "różowe złoto"],
  ["czarn\\w*|czern|black|onyx", "czarny"], ["bial[yaei]\\w*|biel|white|snow", "biały"], ["granat(?:ow\\w*)?|navy(?:[\\s-]blue)?", "granatowy"],
  ["(?:niebiesk|blekitn)\\w*|blue", "niebieski"], ["czerwon\\w*|red", "czerwony"], ["rozow[yaei]\\w*|roz|pink", "różowy"],
  ["zielon\\w*|green", "zielony"], ["grafit(?:ow\\w*)?|graphite", "grafitowy"], ["szar[yaei]\\w*|grey|gray", "szary"],
  ["srebrn\\w*|srebro|silver", "srebrny"], ["zlot[yae](?:go|j)?|zloto|gold", "złoty"], ["fiolet(?:ow\\w*)?|purple|violet", "fioletowy"],
  ["pomaranczow\\w*|orange", "pomarańczowy"], ["zolt[yae]\\w*|yellow", "żółty"], ["brazow\\w*|brown", "brązowy"],
  ["bezow[yae]\\w*|bez|beige", "beżowy"], ["turkusow\\w*|turquoise", "turkusowy"], ["bordow\\w*|burgund\\w*", "bordowy"],
];
const COLOR_ANY = "(?:(?:ciemn|jasn)[oy]?[\\s-]?)?(?:" + COLOR_WORDS.map(([w]) => w).join("|") + ")";
const COLOR_RE = new RegExp("(?<![a-z0-9])(" + COLOR_ANY + ")(?![a-z0-9])", "g");
const COLOR_LIST = new RegExp("(?<![a-z0-9])(?:kolor|colou?r)\\s*:\\s*((?:" + COLOR_ANY + "(?![a-z0-9])[\\s,;/|…]*(?:\\.{3}\\s*)?)+)", "g");
function colorLabel(w: string): string {
  const shade = /^(ciemn|jasn)[oy]?[\s-]?/.exec(w);
  const base = COLOR_WORDS.find(([re]) => new RegExp("^(?:" + re + ")$").test(shade ? w.slice(shade[0].length) : w))?.[1] || "";
  return base && shade ? shade[1] + "o" + base : base;
}
/** Kolory z nazwy oferty. „Black Friday”, „80 Plus Gold” i „bez” (= without) to nie kolory. */
export function colorsIn(text: string): string[] {
  const t = fold(text).replace(/silver[\s-]?monkey|green[\s-]?cell|white[\s-]?shark|red[\s-]?bull|orange[\s-]pi|blue[\s-]yeti|black[\s-]?(?:and|&)?[\s-]?decker|black[\s-]?(friday|week\w*|ops|edition|shark)|plus[\s-]gold|(?<![a-z])bez(?![a-z])/g, " ");
  return [...new Set([...t.matchAll(COLOR_RE)].map((m) => colorLabel(m[1])).filter(Boolean))];
}
/** Kolory ze strony sklepu: napisy „Kolor: niebieski różowe złoto”, ale nie z opinii kupujących („12 listopada 2025 Kolor: …”). */
export function colorsFromHtml(html: string): { own: string[]; all: string[] } {
  const title = (/<title[^>]*>([^<]*)/i.exec(html)?.[1] || "").replace(/\s[:|–-]\s.*$/, "");
  const txt = fold(
    html
      .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;|&#160;/g, " "),
  ).replace(/\s+/g, " ");
  const all: string[] = [];
  for (const m of txt.matchAll(COLOR_LIST)) {
    if (/20\d\d\W*$/.test(txt.slice(Math.max(0, m.index! - 8), m.index!))) continue;
    for (const x of m[1].matchAll(COLOR_RE)) {
      const l = colorLabel(x[1]);
      if (l && !all.includes(l)) all.push(l);
    }
  }
  const own = colorsIn(title);
  return { own: own.length ? own : all.slice(0, 1), all: all.slice(0, 8) };
}
/** Kolor oferty z tytułu, a gdy go nie ma, z adresu strony produktu. */
export function offerColors(o: Offer): string[] {
  const t = colorsIn(o.t);
  if (t.length) return [t.join(" / ")];
  try {
    const u = new URL(o.u);
    if (/(^|\.)google\./.test(u.hostname)) return [];
    const c = colorsIn(decodeURIComponent(u.pathname).replace(/[-_/.,+]+/g, " "));
    return c.length ? [c.join(" / ")] : [];
  } catch {
    return [];
  }
}
/* Kamil 2027-01-01: link do karty produktu Google otwierał „Szczegółowe informacje o tym produkcie są niedostępne”.
 * Gdy nie mamy adresu w sklepie, otwieramy zwykłe wyszukiwanie: nazwa oferty + sklep. */
export const shopLink = (o: Offer): Offer =>
  /^https:\/\/www\.google\.[a-z.]+\/search\?ibp=/.test(o.u) ? { ...o, u: "https://www.google.pl/search?q=" + encodeURIComponent(o.t.slice(0, 100) + " " + o.s) } : o;
const withColor = (o: Offer, page?: { own: string[]; all: string[] }): Offer => {
  const own = offerColors(o);
  const first = own.length ? own : page && page.own.length ? [page.own.join(" / ")] : [];
  const c = [...first, ...(page?.all || []).filter((x) => !first.some((f) => f.split(" / ").includes(x)))];
  return c.length ? { ...o, c } : o;
};
/** Strona sklepu mówi wprost, że produktu nie ma (dane produktu: wszystkie warianty niedostępne). */
export function soldOut(html: string): boolean {
  const av = [...html.matchAll(/"availability"\s*:\s*"(?:https?:\/\/schema\.org\/|https?:\\\/\\\/schema\.org\\\/)?(\w+)"/gi)].map((m) => m[1].toLowerCase());
  return av.length > 0 && av.every((a) => /^(outofstock|soldout|discontinued)$/.test(a));
}
async function addPageStock(stores: Offer[]): Promise<Offer[]> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    return await Promise.all(
      stores.map(async (o, i) => {
        if (i >= 10 || /^https:\/\/www\.google\./.test(o.u)) return withColor(o);
        try {
          const r = await fetch(o.u, {
            signal: ctl.signal,
            redirect: "follow",
            headers: {
              "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
              "Accept-Language": "pl-PL,pl;q=0.9",
              Accept: "text/html",
            },
          });
          if (r.status === 404 || r.status === 410 || (new URL(r.url).pathname === "/" && new URL(o.u).pathname !== "/")) return { ...o, gone: true };
          if (!r.ok || !/html/.test(r.headers.get("content-type") || "")) return withColor(o);
          const html = (await r.text()).slice(0, 1_500_000);
          if (soldOut(html)) return { ...o, gone: true };
          const n = o.n || stockFromHtml(html);
          const e = o.op && !o.e ? promoEndFromHtml(html) : o.e;
          return { ...withColor(o, colorsFromHtml(html)), ...(n ? { n } : {}), ...(e ? { e } : {}) };
        } catch {
          return withColor(o);
        }
      }),
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Sklepy dla jednego produktu (Kamil 2026-12-15: po kliknięciu 10 najtańszych sklepów). Google Immersive Product przez SerpApi. */
export function pickStores(raw: unknown[]): Offer[] {
  const out: Offer[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const s = typeof o.name === "string" ? o.name.slice(0, 60) : "";
    const p = typeof o.extracted_price === "number" ? o.extracted_price : NaN;
    const u = typeof o.link === "string" ? o.link : "";
    if (!s || !(p > 0) || !/^https:\/\//.test(u)) continue;
    const det = (Array.isArray(o.details_and_offers) ? o.details_and_offers : []).filter((x) => typeof x === "string").join(" · ");
    const tags = (Array.isArray(o.tags) ? o.tags : []).filter((x) => typeof x === "string").join(" ");
    // Kamil 2027-01-01 („Nigdzie nie ma jej w tych sklepach”): Google dopisuje „Asortyment niedostępny online”, a i tak podaje cenę
    if (/niedostepn|wyprzedan|brak w magazynie|chwilowo brak|out of stock|sold out|unavailable/.test(fold(det + " " + tags))) continue;
    if (isUsed({ source: s, title: (typeof o.title === "string" ? o.title : "") + " " + det + " " + tags }) || /[\u3040-\u9fff\uac00-\ud7af]/.test(s)) continue;
    const tot = typeof o.extracted_total === "number" && o.extracted_total >= p ? o.extracted_total : NaN;
    // „224,95 zł” w Media Expert to pierwsza rata: „dostawa” większa od ceny znaczy, że pełna cena to suma (Kamil 2027-01-01)
    const rata = Number.isFinite(tot) && tot - p > Math.max(p, 100);
    const d = Number.isFinite(tot) && !rata ? Math.round((tot - p) * 100) / 100 : parseDelivery(o.shipping) ?? parseDelivery(det) ?? parseDelivery(/dostaw|wysyl|wysył|shipping|delivery/i.test(tags) ? tags : "");
    const title = typeof o.title === "string" ? o.title : "";
    // cena przed promocją, gdy sklep ją podaje (Kamil 2026-12-15: pokazywać promocje)
    const op = !rata && typeof o.extracted_original_price === "number" && o.extracted_original_price > p * 1.01 && o.extracted_original_price < p * 5 ? o.extracted_original_price : undefined;
    const n = parseStock([det, tags, o.stock, o.availability, o.stock_information].flat());
    const e = op ? promoEnd([det, tags].join(" · ")) : undefined;
    out.push({ t: (title || det).slice(0, 120), s, p: rata ? tot : p, d, u, img: "", ...(op ? { op } : {}), ...(n ? { n } : {}), ...(e ? { e } : {}) });
  }
  // jeden wpis na sklep (najtańszy), od najtańszej ceny z dostawą
  const best = new Map<string, Offer>();
  for (const o of out) {
    const k = fold(o.s);
    const cur = best.get(k);
    if (!cur || o.p + (o.d ?? 0) < cur.p + (cur.d ?? 0)) best.set(k, o);
  }
  return dropOutliers([...best.values()]).sort((a, b) => a.p + (a.d ?? 0) - (b.p + (b.d ?? 0))).slice(0, 10);
}

/* Kamil 2026-12-15 (myszka Aerox 3 czarna: 1 sklep, choć jest w wielu): gdy Google nie zgrupował ofert w jeden produkt,
 * dokładamy oferty z wyszukania pełnej nazwy, ale tylko tego samego modelu i koloru. */
const COLORS = /^(?:ciemno|jasno)?(czarn|bial|grafit|snow|onyx|ghost|niebiesk|granat|czerwon|rozow|ziel|szar|srebr|zlot|fiolet|pomarancz|zolt|black|white|blue|red|pink|green|grey|gray|silver|gold|purple)/;
export function sameModel(q: string, title: string): boolean {
  const qw = mtok(q);
  const tw = mtok(title);
  const tset = new Set(tw);
  // każdy numer modelu z nazwy (np. 3, 520bt) musi być w ofercie
  const strong = strongCodes(q).length > 0;
  if (!strong && qw.filter((w) => /\d/.test(w)).some((w) => !unitOk(w, tset))) return false;
  // a jeśli oferta ma kolor, musi to być kolor z nazwy
  // kolory porównujemy po grupie (czarny = black = onyx), inne po początku słowa
  const cg = (x: string) => {
    const w = x.replace(/^(ciemno|jasno)(?=.)/, "");
    return (COLOR_GROUPS.find(([re]) => re.test(w)) || [null, w.slice(0, 4)])[1];
  };
  const qc = qw.filter((w) => COLORS.test(w)).map(cg);
  const tc = tw.filter((w) => COLORS.test(w)).map(cg);
  if (qc.length && tc.some((c) => !qc.includes(c))) return false;
  // nazwa modelu (słowo przed numerem, np. „aerox 3”) i wariant z nazwy (wireless, pro…) muszą być w ofercie
  if (!hasModel(q, title)) return false;
  // a oferta nie może mieć dodatkowego oznaczenia modelu (Gen 2, Pro, inny numer)
  const qb = new Set(modelKey(q, q).base.split(" "));
  // długi kod producenta (BHR09CWGL) przy tej samej nazwie modelu to nie inny wariant
  if (modelKey(q, title).base.split(" ").some((w) => w && !qb.has(w) && !(w.length >= 8 && /[a-z]/.test(w) && /\d/.test(w)))) return false;
  if (strong) return true;
  // słowa po polsku i angielsku liczą się tak samo (kontroler = controller, czarny = black)
  const norm = (w: string) => (/^bezprzewodow/.test(w) ? "wireless" : /^(controller|kontroler\w*|pad)$/.test(w) ? "kontroler" : COLORS.test(w) ? cg(w) : w);
  const tn = new Set(tw.map(norm));
  const long = qw.filter((w) => w.length >= 3).map(norm);
  return !long.length || long.filter((w) => tn.has(w)).length / long.length >= (isGeneric(q) ? 0.7 : 0.5); // bez numeru modelu sama nazwa rodzaju („Precision Screwdriver Kit”) to za mało
}

/* Kamil 2027-01-01 (zegarek „XIAOMI Redmi Watch 6 Lite, 18 dni pracy na baterii, czarny smartwatch dla…”: tylko AliExpress
 * za 301 zł, choć Media Expert ma 259 zł): długi tytuł aukcji to model + opis, a „18” z opisu liczyło się jak numer modelu.
 * Zostaje część z modelem (do pierwszego przecinka/kreski), a z reszty tylko kolor, kod, pojemność i wariant podany osobno („, Pro,”). */
const SPEC = /(^|[^\p{L}\p{N}.,])(?:do\s+|ponad\s+)?\d+(?:[.,]\d+)?\+?[\s-]*(?:dni(?:owy|owa|owe)?|dniach|godzin\p{L}*|godz|h|minut\p{L}*|min|lat|lata|miesi\p{L}*|tryb\p{L}*|atm|days?|hours?)(?![\p{L}\p{N}])(?:\s+(?:pracy|czasu pracy|działania|gwarancji|sportow\p{L}*))?(?:\s+(?:na|z)\s+bateri\p{L}*)?/giu;
export function coreName(name: string): string {
  const clean = name.replace(SPEC, "$1").replace(/\s+/g, " ").replace(/\s+([,;])/g, "$1").replace(/[,;](?:\s*[,;])+/g, ",").replace(/[\s,;]+$/, "").trim();
  const parts = clean.split(/\s*[,;|](?!\d)\s*|\s+[-–—]\s+/).filter(Boolean);
  const head = parts[0] || "";
  // bez numeru modelu na początku („Słuchawki nauszne, Sony WH-1000XM5”) zostaje cała nazwa, tylko bez parametrów
  if (parts.length < 2 || head.split(" ").length < 2 || isGeneric(head)) return clean || name;
  const keep: string[] = [];
  for (const part of parts.slice(1)) {
    const ws = part.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    ws.forEach((w, i) => {
      const f = fold(w);
      if (COLORS.test(f) || strongCodes(f).length || /^\d+(gb|tb)$/.test(f)) keep.push(w);
      else if (/^\d+$/.test(f) && /^(gb|tb)$/i.test(ws[i + 1] || "")) keep.push(w + ws[i + 1]);
      else if (ws.length <= 3 && (VARW.test(f) || /^bezprzewodow/.test(f) || f === "gen")) keep.push(w, ...(f === "gen" && ws[i + 1] ? [ws[i + 1]] : []));
    });
  }
  return [head, ...keep.filter((w, i, a) => a.indexOf(w) === i)].join(" ");
}

/* Kamil 2026-12-15 (Aerox 3 Wireless „od 119,99 zł”): Google potrafi wrzucić do jednego produktu wersję przewodową
 * i bezprzewodową. Gdy adres oferty opisuje produkt (ma słowo modelu z nazwy), a brakuje w nim słowa wariantu
 * z nazwy (wireless, pro, max…), to oferta jest innego wariantu i ją pomijamy. */
const VARIANTS: [RegExp, RegExp][] = [
  [/^(wireless|bezprzewodow\w*)$/, /wireless|bezprzewod|-wl\b|bluetooth|-bt\b/],
  [/^pro$/, /(^|[^a-z])pro([^a-z]|$)/],
  [/^max$/, /(^|[^a-z])max([^a-z]|$)/],
  [/^mini$/, /(^|[^a-z])mini([^a-z]|$)/],
  [/^plus$/, /(^|[^a-z])plus([^a-z]|$)|\+/],
  [/^ultra$/, /(^|[^a-z])ultra([^a-z]|$)/],
  [/^lite$/, /(^|[^a-z])lite([^a-z]|$)/],
];
export function sameVariant(name: string, url: string): boolean {
  const nw = fold(name).split(/[^a-z0-9]+/).filter(Boolean);
  let path = "";
  try {
    path = fold(decodeURIComponent(new URL(url).pathname));
  } catch {
    return true;
  }
  const model = nw.filter((w) => w.length >= 4 && !/^(mysz|myszka|sluchawki|bezprzewodow\w*|wireless|gamingowa|czarna|biala)$/.test(w));
  if (!model.some((w) => path.includes(w))) return true; // adres nic nie mówi o produkcie
  return VARIANTS.every(([inName, inUrl]) => !nw.some((w) => inName.test(w)) || inUrl.test(path));
}

export function mergeStores(stores: Offer[], extra: Offer[]): Offer[] {
  const all = [...stores, ...extra];
  const best = new Map<string, Offer>();
  for (const o of all) {
    const k = fold(o.s).replace(/\.(pl|com)\b.*$/, "").trim();
    const cur = best.get(k);
    if (!cur || o.p + (o.d ?? 0) < cur.p + (cur.d ?? 0)) best.set(k, o);
  }
  return dropOutliers([...best.values()]).sort((a, b) => a.p + (a.d ?? 0) - (b.p + (b.d ?? 0))).slice(0, 10);
}

async function sklepy(tok: string, full: string): Promise<Response> {
  const name = coreName(full);
  let brand: string[] = [];
  const fits = (t: string) => sameModel(name, t) || sameModel(name, coreName(t));
  // oferty dokładane z wyszukiwania muszą mieć markę produktu (Husky to nie Silver Monkey), gdy Google ją podaje i jest w nazwie
  const branded = (t: string) => brand.every((w) => fold(t).includes(w));
  if (!serpKeys().length) return json({ error: "brak-klucza" }, 503);
  try {
    const r = await serp("engine=google_immersive_product&gl=pl&hl=pl&more_stores=true&page_token=" + encodeURIComponent(tok), 25_000);
    if (r.limit) return json({ error: "limit" }, 429);
    const j = r.j as { product_results?: { stores?: unknown[] }; error?: string };
    const raw = j.product_results && Array.isArray(j.product_results.stores) ? j.product_results.stores : name ? [] : null; // wygasły token: szukamy samą nazwą
    if (!raw) return json({ error: "blad" }, 502);
    // Kamil 2026-12-20: Google potrafi podpiąć ofertę „Kontroler Xbox bezprzewodowy” pod produkt Hyperkin „Wired”;
    // wtedy wszystkie sklepy tego produktu są złe i szukamy samą nazwą (niżej, gdy sklepów jest mniej niż 5)
    const ptitle = typeof (j.product_results as { title?: unknown } | undefined)?.title === "string" ? String((j.product_results as { title?: unknown }).title) : "";
    const gb = (j.product_results as { brand?: unknown } | undefined)?.brand;
    const nameWords = fold(name).split(/[^a-z0-9]+/);
    const bw = typeof gb === "string" ? fold(gb).split(/[^a-z0-9]+/).filter(Boolean) : [];
    if (bw.length && bw.every((w) => nameWords.includes(w))) brand = bw;
    const wrongProduct = !!full && !!ptitle && wireClash(full, ptitle);
    // Kamil 2026-12-15: „Aerox 3 (2022) Snow” od SteelSeries to nie Wireless, a Gen 2 to inny model:
    // gdy oferta ma nazwę produktu (słowo modelu z nazwy), musi to być ten sam model i wariant
    const mw = fold(name).split(/[^a-z0-9]+/).filter((w, i, a) => /\d/.test(a[i + 1] || "") && /[a-z]{3,}/.test(w));
    mw.push(...strongCodes(name));
    const multi = (t: string) => /^\s*\d+\s?x\s/i.test(t) && !/^\s*\d+\s?x\s/i.test(full); // „2x Zestaw…” to dwupak
    const named = (t: string) => mw.some((w) => fold(t).split(/[^a-z0-9]+/).includes(w));
    let stores = wrongProduct ? [] : name ? pickStores(raw).filter((o) => !multi(o.t) && sameVariant(name, o.u) && !wireClash(full, o.t) && !codeClash(name, o.t) && (!named(o.t) || fits(o.t))) : pickStores(raw);
    // Kamil 2027-01-01 („Nigdzie nie ma jej w tych sklepach”): liczą się oferty z adresem w sklepie. Gdy jest ich mało, szukamy
    // nazwy i bierzemy listę sklepów pełniejszego produktu Google; jego token wraca w polu k, więc jutro wystarczy jedno wyszukiwanie.
    let better = "", failed = false;
    if (stores.length < 3 && name) {
      try {
        const j2 = (await serp("engine=google_shopping&gl=pl&hl=pl&google_domain=google.pl&location=Poland&q=" + encodeURIComponent(name), 20_000)).j as {
          shopping_results?: unknown[];
        };
        const extra = pickOffers(name, Array.isArray(j2.shopping_results) ? j2.shopping_results : [], "price", 30)
          .filter((o) => !wireClash(full, o.t) && branded(o.t) && fits(o.t));
        const cand = extra.filter((o) => o.k && o.k !== tok);
        const other = cand.find((o) => /catalogid:/.test(o.u)) || cand[0];
        if (other) {
          const r3 = (await serp("engine=google_immersive_product&gl=pl&hl=pl&more_stores=true&page_token=" + encodeURIComponent(other.k!), 20_000)).j as { product_results?: { stores?: unknown[] } };
          const more = r3.product_results?.stores;
          if (Array.isArray(more)) {
            const good = pickStores(more).filter((o) => !multi(o.t) && sameVariant(name, o.u) && !wireClash(full, o.t) && !codeClash(name, o.t) && (!named(o.t) || fits(o.t)));
            if (good.length > stores.length) better = other.k!;
            stores = mergeStores(good, stores);
          }
        }
        else if (!stores.length) stores = mergeStores([], extra.map(({ k: _k, img: _i, ...o }) => ({ ...o, img: "" })));
      } catch {
        failed = true; // zostają sklepy z Google
      }
    }
    if (!stores.length && !j.product_results) return json({ error: "blad" }, 502);
    stores = (await addPageStock(stores)).filter((o) => !o.gone).map(shopLink);
    return Response.json(
      { stores, ...(better ? { k: better } : {}), ...(!stores.length && name && !failed ? { none: true } : {}), checked: Date.now() },
      { headers: { "Cache-Control": "public, s-maxage=43200, stale-while-revalidate=3600", "X-Robots-Tag": "noindex" } },
    );
  } catch {
    return json({ error: "blad" }, 502);
  }
}

export async function GET(request: Request): Promise<Response> {
  const tok = new URL(request.url).searchParams.get("sklepy");
  if (tok !== null) {
    if (!tok || tok.length > 4000 || /[\s<>"]/.test(tok)) return json({ error: "zle-dane" }, 400);
    const name = (new URL(request.url).searchParams.get("q") || "").normalize("NFC").trim().replace(/\s+/g, " ").slice(0, 160);
    return sklepy(tok, name);
  }
  const cq = new URL(request.url).searchParams.get("ceny");
  if (cq !== null) {
    const q = cq.normalize("NFC").trim().replace(/\s+/g, " ");
    if (q.length < 2 || q.length > 120) return json({ error: "zle-dane" }, 400);
    return ceny(q);
  }
  const s = store();
  if (!s) return json({ error: "brak-bazy" }, 503);
  try {
    const raw = await redis(s, ["GET", KEY]);
    const list = typeof raw === "string" ? cleanShops(JSON.parse(raw)) : [];
    return json({ shops: list ?? [] });
  } catch {
    return json({ error: "blad" }, 500);
  }
}

export async function POST(request: Request): Promise<Response> {
  const s = store();
  if (!s) return json({ error: "brak-bazy" }, 503);
  const text = await request.text();
  if (text.length > 4_000) return json({ error: "za-duzo" }, 413);
  let body: { shops?: unknown };
  try {
    body = JSON.parse(text) as { shops?: unknown };
  } catch {
    return json({ error: "zle-zadanie" }, 400);
  }
  const list = cleanShops(body.shops);
  if (!list) return json({ error: "zle-dane" }, 400);
  try {
    await redis(s, ["SET", KEY, JSON.stringify(list)]);
    return json({ ok: true, shops: list });
  } catch {
    return json({ error: "blad" }, 500);
  }
}
