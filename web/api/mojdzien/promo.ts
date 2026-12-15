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
 * idą z Google Zakupów przez SerpApi (klucz w zmiennej SERPAPI_KEY, darmowo 250 wyszukiwań/mies.).
 * GET ?ceny=<produkt> zwraca {offers:[{t,s,p,d,u,img}]}: t tytuł, s sklep, p cena, d dostawa
 * (0 = darmowa, null = nieznana), u link. Wynik trzyma CDN Vercela 12 h, żeby oszczędzać limit.
 */
type Offer = { t: string; s: string; p: number; d: number | null; u: string; img: string };

const fold = (x: string) => x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l");

export function parseDelivery(v: unknown): number | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = fold(v);
  if (/bezplatn|darmow|gratis|free/.test(t)) return 0;
  const m = t.match(/(\d[\d\s\u00a0]*(?:[.,]\d{1,2})?)\s*(?:zl|pln)/);
  if (!m) return null;
  const n = parseFloat(m[1].replace(/[\s\u00a0]/g, "").replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

/** Używane i z lombardów/komisów pomijamy (Kamil chce cen nowych produktów; lombardy zaniżały ceny o 2/3). */
const USED_SHOPS = /loombard|lombard|komis|cex|olx|vinted|sprzedajemy|second ?hand/;
const USED_WORDS = /uzywan|odnowion|refurb|powystawow|poleasing|outlet|second|b\/u|po zwrocie|uszkodzon/;
export function isUsed(o: Record<string, unknown>): boolean {
  if (o.second_hand_condition) return true;
  const src = fold(typeof o.source === "string" ? o.source : "");
  if (USED_SHOPS.test(src)) return true;
  const txt = fold([o.title, o.tag, o.snippet, ...(Array.isArray(o.extensions) ? o.extensions : [])].filter((x) => typeof x === "string").join(" "));
  return USED_WORDS.test(txt);
}

/** Akcesoria (etui, nauszniki „do …”, kable) i oferty pasujące do wielu modeli naraz, chyba że ktoś ich szuka. */
const ACC = /\b(etui|pokrowi\w*|case|nausznik\w*|gabk\w*|poduszk\w*|pady?|kabel|kable|ladowark\w*|folia|szklo|uchwyt|stojak|zamiennik|do|for)\b/;
export function isAccessory(q: string, title: string): boolean {
  const fq = fold(q), ft = fold(title);
  if ((title.match(/\//g) || []).length >= 3) return true;
  if (ACC.test(fq)) return false;
  return ACC.test(ft);
}

/** Odrzuca wyniki, które nie pasują do wpisanej nazwy (np. etui zamiast telefonu, gdy Google doda „podobne”). */
export function pickOffers(q: string, raw: unknown[]): Offer[] {
  const words = fold(q).split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
  const out: (Offer & { sc: number })[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const t = typeof o.title === "string" ? o.title.slice(0, 160) : "";
    const p = typeof o.extracted_price === "number" ? o.extracted_price : NaN;
    const u = typeof o.product_link === "string" ? o.product_link : typeof o.link === "string" ? o.link : "";
    if (!t || !(p > 0) || !/^https:\/\//.test(u) || isUsed(o) || isAccessory(q, t)) continue;
    if (typeof o.source === "string" && /[\u3040-\u9fff\uac00-\ud7af]/.test(o.source)) continue; // sklepy z Azji
    const ft = fold(t);
    const sc = words.length ? words.filter((w) => ft.includes(w)).length / words.length : 1;
    const img = typeof o.thumbnail === "string" && /^https:\/\//.test(o.thumbnail) ? o.thumbnail : "";
    out.push({ t, s: typeof o.source === "string" ? o.source.slice(0, 60) : "", p, d: parseDelivery(o.delivery), u, img, sc });
  }
  const best = out.length ? Math.max(...out.map((o) => o.sc)) : 0;
  const min = Math.min(best, 0.6);
  return out
    .filter((o) => o.sc >= min)
    .sort((a, b) => a.p + (a.d ?? 0) - (b.p + (b.d ?? 0)))
    .slice(0, 8)
    .map(({ sc: _sc, ...o }) => o);
}

async function ceny(q: string): Promise<Response> {
  const key = (process.env.SERPAPI_KEY || "").trim();
  if (!key) return json({ error: "brak-klucza" }, 503);
  const url =
    "https://serpapi.com/search.json?engine=google_shopping&gl=pl&hl=pl&google_domain=google.pl&location=Poland&q=" +
    encodeURIComponent(q) +
    "&api_key=" +
    encodeURIComponent(key);
  try {
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    const j = (await res.json().catch(() => ({}))) as { shopping_results?: unknown[]; error?: string };
    if (j.error && /run out|limit|exceed/i.test(j.error)) return json({ error: "limit" }, 429);
    if (!res.ok && !j.shopping_results) return json({ error: "blad" }, 502);
    const offers = pickOffers(q, Array.isArray(j.shopping_results) ? j.shopping_results : []);
    return Response.json(
      { offers, checked: Date.now() },
      { headers: { "Cache-Control": "public, s-maxage=43200, stale-while-revalidate=3600", "X-Robots-Tag": "noindex" } },
    );
  } catch {
    return json({ error: "blad" }, 502);
  }
}

export async function GET(request: Request): Promise<Response> {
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
