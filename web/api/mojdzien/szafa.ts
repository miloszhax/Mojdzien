/**
 * Szafa na stronie (poza Claude): rozpoznawanie ubrań na zdjęciu i dobór strojów
 * przez Gemini (klucz GEMINI_API_KEY w Vercelu; opcjonalnie GEMINI_MODEL).
 *
 * GET                                        -> {ok} albo 503, gdy brak klucza
 * POST {action:"describe", image:"base64"}   -> {items:[{name,brand,cat,color,style,season}]}
 * POST {action:"find", image?:"base64", name?}  -> {name, results:[{title,url,image,site}]} (zdjęcia produktu ze sklepów)
 * POST {action:"page", url}                  -> {title,url,image,site} ze strony produktu (og:image)
 * POST {action:"locate", image, name}        -> {geo:{box,pts}} (gdzie na zdjęciu jest ta rzecz, 0–1000)
 * POST {action:"upright", image, n, name}     -> {pick} (który z n obróconych podglądów pokazuje rzecz prosto)
 * POST {action:"points", image, name}        -> {points:{kind,sleeves,worn,print,p:{neckL:[x,y]…}}} (punkty kroju na wyciętym ubraniu, 0–1000)
 * POST {action:"sizes", image, name, size}   -> {size, cm:{…}} (wymiary z tabeli rozmiarów na zdjęciu)
 * POST {action:"web", image:"https://…", name, brand} -> {same, data, mime, title, url, site, alts:[…]} (ta sama rzecz w sklepach: Google Lens przez SerpApi)
 * POST {action:"img", url}                   -> {data, mime} (zdjęcie produktu, żeby telefon mógł wyciąć tło)
 * GET ?find=opis                            -> to samo bez zdjęcia (do sprawdzania)
 * POST {action:"outfit", want, today, inventory:[{id,cat,name,color,style,season}]}
 *                                            -> {outfits:[{title,items,why}], missing}
 */

import { askGemini, askGeminiSearch, geminiKey } from "../../lib/gemini";
import { serp, serpKeys } from "../../lib/serp";

const CATS = ["Góra", "Dół", "Sukienka / kombinezon", "Okrycie", "Buty", "Dodatki"];
function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
const key = geminiKey;
const ask = askGemini;

const s = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);


/* ---------- Szukanie tej samej rzeczy w sklepach: Gemini + Google, potem og:image ze strony produktu ---------- */
const UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36";
function abs(u: string, base: string): string {
  try {
    return new URL(u.replace(/&amp;/g, "&"), base).href;
  } catch {
    return "";
  }
}
function meta(html: string, prop: string): string {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*>`, "i");
  const tag = html.match(re)?.[0] || "";
  return (tag.match(/content=["']([^"']+)["']/i) || [])[1] || "";
}
async function productOf(url: string): Promise<{ title: string; url: string; image: string; site: string } | null> {
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "pl-PL,pl;q=0.9,en;q=0.6", Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(7000) });
    if (!r.ok || !/html/i.test(r.headers.get("content-type") || "")) return null;
    const html = (await r.text()).slice(0, 600_000);
    const final = r.url || url;
    let image = meta(html, "og:image") || meta(html, "og:image:secure_url") || meta(html, "twitter:image");
    if (!image) {
      const ld = html.match(/"image"\s*:\s*(?:\[\s*)?"(https?:[^"]+)"/i);
      if (ld) image = ld[1];
    }
    image = image ? abs(image, final) : "";
    if (!/^https:\/\//.test(image) || /logo|favicon|placeholder/i.test(image)) return null;
    const title = (meta(html, "og:title") || (html.match(/<title[^>]*>([^<]{1,200})/i) || [])[1] || "").replace(/\s+/g, " ").trim().slice(0, 140);
    return { title, url: final, image, site: new URL(final).hostname.replace(/^www\./, "") };
  } catch {
    return null;
  }
}
async function findProduct(image: string, name: string) {
  const parts: unknown[] = [
    {
      text:
        (image ? "Na zdjęciu jest ubranie, buty albo dodatek" : `Szukam ubrania: "${name.replace(/"/g, "'")}"`) +
        (image && name ? ` (opis: ${name.replace(/"/g, "'")})` : "") +
        ". Rozpoznaj możliwie dokładnie markę i model (napisy, logo, krój, kolor). Wyszukaj w Google strony TEGO produktu w sklepach internetowych, najlepiej polskich (np. Zalando, Answear, Modivo, eobuwie, sklep marki), " +
        'a jeśli ich brak, podobnych produktów. Odpowiedz wyłącznie JSON: {"name":"marka i model albo opis","exact":true/false,"links":[{"title":"nazwa produktu","url":"pełny adres strony produktu"}]} (najwyżej 6 linków, tylko strony produktów, bez wyników wyszukiwania).',
    },
  ];
  if (image) parts.push({ inline_data: { mime_type: "image/jpeg", data: image } });
  let g: { text: string; links: { uri: string; title: string }[] };
  try {
    g = await askGeminiSearch(parts);
  } catch {
    // Wyszukiwarka Google w Gemini wymaga płatnego planu (darmowy limit = 0). Wtedy samo rozpoznanie + zapytanie do wyszukania.
    const idp: unknown[] = [
      {
        text:
          (image ? "Na zdjęciu jest ubranie, buty albo dodatek" : `Ubranie: "${name.replace(/"/g, "'")}"`) +
          (image && name ? ` (opis: ${name.replace(/"/g, "'")})` : "") +
          '. Rozpoznaj możliwie dokładnie markę i model. Zwróć wyłącznie JSON: {"name":"marka i model albo dokładny opis po polsku","query":"krótkie zapytanie do wyszukiwarki sklepów, np. Nike Air Force 1 07 białe"}.',
      },
    ];
    if (image) idp.push({ inline_data: { mime_type: "image/jpeg", data: image } });
    const v = (await askGemini(idp)) as { name?: unknown; query?: unknown };
    return { name: s(v?.name, 120), query: s(v?.query, 120) || s(v?.name, 120) || name, exact: false, results: [] as { title: string; url: string; image: string; site: string }[] };
  }
  let v: { name?: unknown; exact?: unknown; links?: unknown[] } = {};
  try {
    v = JSON.parse((g.text.match(/\{[\s\S]*\}/) || ["{}"])[0]);
  } catch {
    /* sam tekst */
  }
  const urls = [
    ...(Array.isArray(v.links) ? v.links : []).map((l) => s((l as Record<string, unknown>)?.url, 500)),
    ...g.links.map((l) => l.uri),
  ].filter((u) => /^https:\/\//.test(u));
  const uniq = [...new Set(urls)].slice(0, 8);
  const got = (await Promise.all(uniq.map(productOf))).filter(Boolean) as { title: string; url: string; image: string; site: string }[];
  const seen = new Set<string>();
  const results = got.filter((x) => (seen.has(x.image) || seen.has(x.url) ? false : (seen.add(x.image), seen.add(x.url), true))).slice(0, 6);
  return { name: s(v.name, 120), query: s(v.name, 120) || name, exact: v.exact === true, results };
}

/* ---------- Gdzie jest rzecz na zdjęciu (do wycinania i prostowania) ---------- */
const GEO =
  '"box":[ymin,xmin,ymax,xmax],"pts":[[y1,x1],[y2,x2],[y3,x3],[y4,x4]]';
const GEO_TXT =
  "Współrzędne to liczby całkowite 0–1000 względem wysokości i szerokości zdjęcia. box = ciasna ramka wokół całej rzeczy (z rękawami i nogawkami, bez dłoni, podłogi i innych ubrań). " +
  "pts = 4 punkty leżące na materiale tej rzeczy, w różnych miejscach, nie na tle ani na dłoni.";
type Geo = { box: number[]; pts: number[][] };
function geo(o: Record<string, unknown>): Geo | null {
  // model czasem podaje punkt jako {"y":…,"x":…} albo ramkę w polu box_2d
  const nums = (v: unknown, n: number): number[] | null => {
    const q = v && typeof v === "object" && !Array.isArray(v) && n === 2 ? [(v as any).y, (v as any).x] : Array.isArray(v) && v.length === 1 && Array.isArray(v[0]) ? v[0] : v;
    return Array.isArray(q) && q.length === n && q.every((x) => typeof x === "number" && x >= 0 && x <= 1000) ? (q as number[]) : null;
  };
  const box = nums(o.box ?? o.box_2d, 4);
  if (!box || box[2] - box[0] < 20 || box[3] - box[1] < 20) return null;
  const pts = (Array.isArray(o.pts) ? o.pts : []).map((p) => nums(p, 2)).filter((p): p is number[] => !!p && p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3]).slice(0, 5);
  return { box, pts };
}
async function locate(img: string, name: string, raw?: unknown[]): Promise<Geo | null> {
  const v = (await ask([
    { text: `Znajdź na zdjęciu tę rzecz: "${name.replace(/"/g, "'") || "główne ubranie, but albo dodatek"}". Jeśli opis nie pasuje idealnie, weź główną rzecz na zdjęciu. ${GEO_TXT} Zwróć wyłącznie JSON: {${GEO}}.` },
    { inline_data: { mime_type: "image/jpeg", data: img } },
  ])) as Record<string, unknown>;
  raw?.push(v);
  return geo((Array.isArray(v) ? v[0] : v) || {});
}

/* ---------- Punkty kroju: na nich opiera się prasowanie i przymierzanie ---------- */
const PTS: Record<string, string[]> = {
  top: ["neckL", "neckR", "neckFront", "shoulderL", "shoulderR", "armpitL", "armpitR", "hemL", "hemR", "sleeveOutL", "sleeveInL", "sleeveOutR", "sleeveInR"],
  bottom: ["waistL", "waistR", "crotch", "legOutL", "legInL", "legInR", "legOutR"],
  skirt: ["waistL", "waistR", "hemL", "hemR"],
};
async function points(img: string, name: string) {
  const v = (await ask(
    [
      {
        text:
          `Na zdjęciu jest jedna rzecz wycięta na białym tle (${name.replace(/"/g, "'") || "ubranie"}), ustawiona prosto. Podaj punkty kroju. L = lewa strona ZDJĘCIA, R = prawa strona ZDJĘCIA. ` +
          "Współrzędne [y,x] to liczby całkowite 0–1000 względem wysokości i szerokości zdjęcia. Punkty mają leżeć dokładnie na krawędzi materiału; gdy materiał jest pognieciony albo naciągnięty, wskaż, gdzie ten punkt kroju naprawdę jest. " +
          "kind: top (koszulka, bluza, koszula, kurtka, sukienka, kombinezon), bottom (spodnie, szorty), skirt (spódnica) albo other (buty, torby, czapki, dodatki). " +
          "Dla top: neckL i neckR = miejsca, gdzie kołnierz lub dekolt styka się ze szwem barku (najwyższe punkty barków); neckFront = najniższy punkt dekoltu z przodu na środku; shoulderL i shoulderR = koniec szwu barku, gdzie zaczyna się rękaw; armpitL i armpitR = pachy, gdzie spód rękawa styka się z bokiem tułowia; hemL i hemR = lewy i prawy dolny róg tułowia (nie rękawa); sleeveOutL, sleeveInL, sleeveOutR, sleeveInR = końce mankietów: Out to koniec zewnętrznej (górnej) krawędzi rękawa, In to koniec wewnętrznej (dolnej) krawędzi od strony tułowia. " +
          "Dla bottom: waistL, waistR = rogi pasa; crotch = krocze; legOutL, legInL, legInR, legOutR = zewnętrzne i wewnętrzne rogi końców nogawek. Dla skirt: waistL, waistR, hemL, hemR. " +
          "sleeves: short, long albo none. worn: true, gdy na zdjęciu widać człowieka lub manekin w tej rzeczy. print: plain (jeden kolor, najwyżej małe logo), graphic (jednolite tło z dużym nadrukiem) albo pattern (kratka, paski, wzór na całości). hood: true, gdy jest kaptur. open: true, gdy rozpięta z przodu. neck: crew (okrągły dekolt bez kołnierza), v (dekolt w szpic), polo, shirt (kołnierz koszulowy), hood, high (golf, stójka) albo other. " +
          'Zwróć wyłącznie JSON: {"kind":"…","sleeves":"…","worn":false,"print":"…","hood":false,"open":false,"neck":"…","points":{"nazwa":[y,x],…}}.',
      },
      { inline_data: { mime_type: "image/jpeg", data: img } },
    ],
    "low",
  )) as Record<string, any>;
  const o = (Array.isArray(v) ? v[0] : v) || {};
  const kind = ["top", "bottom", "skirt"].includes(o.kind) ? String(o.kind) : "other";
  const p: Record<string, number[]> = {};
  for (const k of PTS[kind] || []) {
    const q = o.points?.[k];
    if (Array.isArray(q) && q.length === 2 && q.every((n: unknown) => typeof n === "number" && n >= 0 && n <= 1000)) p[k] = [q[1], q[0]];
  }
  return { kind, sleeves: ["short", "long", "none"].includes(o.sleeves) ? o.sleeves : "", worn: o.worn === true, print: ["plain", "graphic", "pattern"].includes(o.print) ? o.print : "", hood: o.hood === true, open: o.open === true, neck: ["crew", "v", "polo", "shirt", "hood", "high"].includes(o.neck) ? o.neck : "", p };
}
/* ---------- Wymiary z tabeli rozmiarów ---------- */
const CM: Record<string, [number, number]> = { chest: [20, 110], len: [25, 190], sh: [20, 90], sleeve: [4, 100], hem: [20, 130], waist: [20, 90], hip: [25, 110], rise: [12, 55], inseam: [3, 110], thigh: [12, 60], cuff: [6, 60] };
async function sizes(img: string, name: string, size: string) {
  const v = (await ask(
    [
      {
        text:
          `Na zdjęciu jest tabela rozmiarów albo opis z wymiarami ubrania (${name.replace(/"/g, "'") || "ubranie"}). Odczytaj wymiary SAMEGO UBRANIA w centymetrach dla rozmiaru "${size.replace(/"/g, "'") || "jedynego podanego"}". Cale przelicz na centymetry. ` +
          "Szerokości podaj na płasko (pół obwodu): jeśli tabela podaje obwód ubrania, podziel przez 2. Jeśli tabela podaje wymiary CIAŁA, a nie ubrania, ustaw body na true. Niczego nie zgaduj: czego nie ma w tabeli, tego nie podawaj. " +
          "Pola: chest = szerokość pod pachami, len = długość całkowita, sh = szerokość w ramionach, sleeve = długość rękawa od szwu barku, hem = szerokość dołu, waist = szerokość w pasie, hip = szerokość w biodrach, rise = stan od krocza do pasa z przodu, inseam = długość nogawki po wewnętrznej stronie, thigh = szerokość uda, cuff = szerokość dołu nogawki. " +
          'Zwróć wyłącznie JSON: {"size":"odczytany rozmiar","body":false,"cm":{"chest":52.5}}. Gdy na zdjęciu nie ma tabeli lub tego rozmiaru, zwróć puste cm.',
      },
      { inline_data: { mime_type: "image/jpeg", data: img } },
    ],
    "low",
  )) as Record<string, any>;
  const cm: Record<string, number> = {};
  for (const [k, [a, b]] of Object.entries(CM)) {
    const n = Number(v?.cm?.[k]);
    if (Number.isFinite(n) && n >= a && n <= b) cm[k] = Math.round(n * 10) / 10;
  }
  return { size: s(v?.size, 20), body: v?.body === true, cm };
}

/* ---------- Ta sama rzecz w internecie: Google Lens (SerpApi), potem Gemini sprawdza, czy to na pewno ona ---------- */
function okUrl(u: string): boolean {
  try {
    const x = new URL(u);
    return x.protocol === "https:" && x.hostname.includes(".") && !/^[\d.]+$|^\[|(^|\.)(localhost|local|internal)$/i.test(x.hostname);
  } catch {
    return false;
  }
}
async function picture(u: string, max = 2_800_000): Promise<{ data: string; mime: string } | null> {
  if (!okUrl(u)) return null;
  try {
    const r = await fetch(u, { headers: { "User-Agent": UA, Accept: "image/jpeg,image/png,image/webp,image/*;q=0.8" }, signal: AbortSignal.timeout(8000) });
    const mime = (r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!r.ok || !/^image\/(jpeg|png|webp|avif)$/.test(mime) || Number(r.headers.get("content-length") || 0) > max) return null;
    const b = Buffer.from(await r.arrayBuffer());
    return b.length > 1500 && b.length <= max ? { data: b.toString("base64"), mime } : null;
  } catch {
    return null;
  }
}
type Match = { title: string; url: string; site: string; image: string; thumb: string };
async function webPhoto(image: string, name: string, brand: string) {
  const r = await serp("engine=google_lens&hl=pl&country=pl&url=" + encodeURIComponent(image), 30000);
  if (r.limit) throw { status: 429 };
  if (!r.ok) throw { status: 502 };
  const seen = new Set<string>();
  const all: (Match & { price: boolean })[] = (Array.isArray(r.j.visual_matches) ? r.j.visual_matches : [])
    .map((m: any) => ({ title: s(m.title, 140), url: s(m.link, 800), site: s(m.source, 60), image: s(m.image, 1200).replace(/^http:/, "https:"), thumb: s(m.thumbnail, 1200), price: !!m.price }))
    .filter((m: Match) => okUrl(m.url) && okUrl(m.thumb) && !/instagram|facebook|pinterest|tiktok|youtube/i.test(m.url) && !seen.has(m.url) && !!seen.add(m.url));
  const top = all.sort((a, b) => Number(b.price) - Number(a.price)).slice(0, 8);
  const alts = top.map(({ price: _p, ...m }) => m);
  if (!top.length) return { same: false, alts };
  const [mine, ...thumbs] = await Promise.all([picture(image), ...top.map((m) => picture(m.thumb, 400_000))]);
  const cand = top.map((m, i) => ({ m, p: thumbs[i] })).filter((c) => c.p);
  if (!mine || !cand.length) return { same: false, alts };
  const parts: unknown[] = [
    {
      text:
        `Zdjęcie 0 to ubranie użytkownika (${[brand, name].filter(Boolean).join(" ").replace(/"/g, "'")}). Dalej są zdjęcia ${cand.length} produktów ze sklepów. ` +
        "Wskaż ten, który jest TYM SAMYM produktem: ta sama marka i logo w tym samym miejscu, ten sam kolor, krój, wzór i długość rękawów. Kolor na zdjęciu 0 może być lekko zmieniony przez światło. Gdy pasuje kilka, wybierz zdjęcie samego ubrania z przodu, bez człowieka, na jednolitym tle. " +
        'Jeśli żaden nie jest tym samym produktem (inne logo, inny kolor, inny krój), zwróć pick 0. Zwróć wyłącznie JSON: {"pick":numer albo 0}.',
    },
    { text: "Zdjęcie 0:" },
    { inline_data: { mime_type: mine.mime, data: mine.data } },
  ];
  cand.forEach((c, i) => parts.push({ text: `Produkt ${i + 1}: ${c.m.title}` }, { inline_data: { mime_type: c.p!.mime, data: c.p!.data } }));
  const v = (await ask(parts)) as { pick?: unknown };
  const c = cand[Number(v?.pick) - 1];
  if (!c) return { same: false, alts };
  const full = (c.m.image && (await picture(c.m.image))) || c.p!;
  return { same: true, title: c.m.title, url: c.m.url, site: c.m.site, ...full, alts };
}

export async function GET(req: Request): Promise<Response> {
  if (!key()) return json({ error: "brak-klucza" }, 503);
  // tylko na podglądzie (nie na prawdziwej stronie): sprawdzenie całej drogi na zdjęciu z adresu
  const proba = new URL(req.url).searchParams.get("proba") || "";
  if (proba && process.env.VERCEL_ENV === "preview") {
    const p = await picture(proba);
    if (!p) return json({ error: "brak-zdjecia" }, 404);
    const nm = new URL(req.url).searchParams.get("nazwa") || "";
    const raw: unknown[] = [];
    const g = await locate(p.data, nm, raw).catch((e) => String(e?.status || e));
    if (new URL(req.url).searchParams.get("web") === "0") return json({ raw, g });
    const w = await webPhoto(proba, nm, "").catch((e) => ({ error: String(e?.status || e) }) as any);
    return json({ klucze: serpKeys().length, raw, g, w: { ...w, data: String(w.data || "").length } });
  }
  const q = (new URL(req.url).searchParams.get("find") || "").trim().slice(0, 120);
  if (!q) return json({ ok: true });
  try {
    return json(await findProduct("", q));
  } catch (e) {
    const es = (e as { status?: number }).status;
    return json({ error: "blad-ai" }, es === 429 ? 429 : 502);
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!key()) return json({ error: "brak-klucza" }, 503);
  const text = await request.text();
  if (text.length > 3_500_000) return json({ error: "za-duzo" }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return json({ error: "zle-zadanie" }, 400);
  }
  try {
    if (body.action === "describe") {
      const img = typeof body.image === "string" ? body.image.replace(/^data:image\/\w+;base64,/, "") : "";
      if (!img || !/^[A-Za-z0-9+/=]+$/.test(img)) return json({ error: "zle-dane" }, 400);
      const v = (await ask([
        {
          text:
            "To zdjęcie z szafy. Wypisz każde widoczne ubranie, buty lub dodatek osobno (najwyżej 25). Pomiń tło, wieszaki i meble. " +
            'Zwróć wyłącznie JSON: {"items":[{"name":"krótka nazwa po polsku z kolorem, np. granatowa bluza z kapturem","brand":"marka tylko wtedy, gdy widać logo, napis albo metkę, inaczej pusty tekst","cat":"jedna z: ' +
            CATS.join(", ") +
            '","color":"główny kolor","style":"styl, np. sportowy, elegancki, casual","season":"np. lato, zima, cały rok",' + GEO + "}]}. " + GEO_TXT + ' Jeśli nie ma ubrań, zwróć {"items":[]}.',
        },
        { inline_data: { mime_type: "image/jpeg", data: img } },
      ])) as { items?: unknown[] };
      const items = (Array.isArray(v?.items) ? v.items : []).slice(0, 25).map((x) => {
        const o = (x || {}) as Record<string, unknown>;
        return { name: s(o.name, 80) || "ubranie", brand: s(o.brand, 40), cat: CATS.includes(String(o.cat)) ? String(o.cat) : "Dodatki", color: s(o.color, 40), style: s(o.style, 60), season: s(o.season, 40), geo: geo(o) };
      });
      return json({ items });
    }
    if (body.action === "locate") {
      const img = typeof body.image === "string" ? body.image.replace(/^data:image\/\w+;base64,/, "") : "";
      if (!img || !/^[A-Za-z0-9+/=]+$/.test(img)) return json({ error: "zle-dane" }, 400);
      return json({ geo: await locate(img, s(body.name, 120)) });
    }
    if (body.action === "points" || body.action === "sizes") {
      const img = typeof body.image === "string" ? body.image : "";
      if (!img || !/^[A-Za-z0-9+/=]+$/.test(img)) return json({ error: "zle-dane" }, 400);
      return json(body.action === "points" ? { points: await points(img, s(body.name, 120)) } : await sizes(img, s(body.name, 120), s(body.size, 20)));
    }
    if (body.action === "upright") {
      const img = typeof body.image === "string" ? body.image : "";
      const n = Math.min(12, Math.max(1, Number(body.n) || 1));
      if (!img || !/^[A-Za-z0-9+/=]+$/.test(img)) return json({ error: "zle-dane" }, 400);
      const v = (await ask([
        {
          text:
            `To ta sama rzecz (${s(body.name, 120).replace(/"/g, "'") || "ubranie"}) pokazana ${n} razy w różnych obrotach, w polach z czerwonymi numerami 1–${n}. ` +
            "Wskaż pole, w którym rzecz jest ustawiona prosto, tak jak na zdjęciu w sklepie: koszulka, bluza, kurtka i sukienka mają dekolt lub kołnierz na górze, rękawy po lewej i prawej, a dół poziomo na dole; spodnie i spódnica mają pas na górze; buty stoją na podeszwie; torba ma uchwyt na górze; napisy i logo nie są do góry nogami. " +
            'Zwróć wyłącznie JSON: {"pick":numer}.',
        },
        { inline_data: { mime_type: "image/jpeg", data: img } },
      ])) as { pick?: unknown };
      const pick = Math.round(Number(v?.pick));
      return json({ pick: pick >= 1 && pick <= n ? pick : 0 });
    }
    if (body.action === "web") {
      if (!serpKeys().length) return json({ error: "brak-klucza" }, 503);
      const url = s(body.image, 800);
      // tylko zdjęcia z bazy aplikacji, żeby nikt nie zużywał limitu na obce adresy
      if (!okUrl(url) || !/\.convex\.cloud$/.test(new URL(url).hostname)) return json({ error: "zly-link" }, 400);
      return json(await webPhoto(url, s(body.name, 120), s(body.brand, 40)));
    }
    if (body.action === "img") {
      const p = await picture(s(body.url, 1200));
      return p ? json(p) : json({ error: "brak-zdjecia" }, 404);
    }
    if (body.action === "find") {
      const img = typeof body.image === "string" ? body.image.replace(/^data:image\/\w+;base64,/, "") : "";
      if (img && !/^[A-Za-z0-9+/=]+$/.test(img)) return json({ error: "zle-dane" }, 400);
      const name = s(body.name, 120);
      if (!img && !name) return json({ error: "zle-dane" }, 400);
      return json(await findProduct(img, name));
    }
    if (body.action === "page") {
      const url = s(body.url, 800);
      let u: URL;
      try {
        u = new URL(url);
      } catch {
        return json({ error: "zly-link" }, 400);
      }
      if (u.protocol !== "https:" || /^(localhost|\d+\.\d+\.\d+\.\d+|\[.*\])$/i.test(u.hostname) || !u.hostname.includes(".")) return json({ error: "zly-link" }, 400);
      const p = await productOf(u.href);
      return p ? json(p) : json({ error: "brak-zdjecia" }, 404);
    }
    if (body.action === "outfit") {
      const want = s(body.want, 300);
      const inv = (Array.isArray(body.inventory) ? body.inventory : []).slice(0, 400).map((x) => {
        const o = (x || {}) as Record<string, unknown>;
        return [s(o.id, 40), s(o.cat, 30), s(o.name, 80), s(o.color, 40), s(o.style, 60), s(o.season, 40)].join(" | ");
      });
      if (!want || inv.length < 2) return json({ error: "zle-dane" }, 400);
      const v = (await ask([
        {
          text:
            `Jesteś stylistą. Osoba chce się ubrać tak: "${want.replace(/"/g, "'")}". Dziś jest ${s(body.today, 10)} (Polska). ` +
            `Ubrania w szafie (id | kategoria | nazwa | kolor | styl | sezon):\n${inv.join("\n")}\n` +
            "Prośba osoby jest NAJWAŻNIEJSZA: kolor, styl i jej wyjątki od pogody mają pierwszeństwo. Dobierz DOKŁADNIE 3 różne, pasujące do siebie, kompletne zestawy (mniej tylko, gdy w szafie naprawdę brakuje rzeczy) WYŁĄCZNIE z tych ubrań (góra + dół albo sukienka, do tego buty, okrycie i dodatki, jeśli pasują i są). Kolory mają do siebie pasować. " +
            "NAJWAŻNIEJSZE: każda rzecz w każdym stroju musi spełniać prośbę. Gdy prośba mówi o cieple, zimnie, zimie lub mrozie, bierz tylko ciepłe rzeczy (swetry, bluzy, długie spodnie, kurtki, płaszcze, czapki, szaliki, zakryte buty) i nigdy nie dawaj krótkich rękawów bez okrycia, szortów, spódniczek mini, sandałów ani klapek. Gdy prośba mówi o upale lub lecie, odwrotnie. Stroje mogą się różnić stylem i kolorami, ale nie tym, czy spełniają prośbę. Lepiej mniej strojów (nawet 1) niż strój z rzeczą, która nie pasuje. " +
            "Przy każdej rzeczy w polu styl jest „ciepłość N/3”. Przy zimnie każdy strój MUSI mieć co najmniej jedną rzecz z ciepłością 2 lub 3 jako wierzchnią warstwę (najlepiej bluza z kapturem, kurtka, płaszcz), a najcieplejsze rzeczy mają pierwszeństwo. " +
            'Zwróć wyłącznie JSON: {"outfits":[{"title":"krótka nazwa stroju","items":["id"],"why":"jedno lub dwa zdania po polsku, dlaczego to pasuje"}],"missing":"czego brakuje w szafie do tego stylu albo pusty tekst"}.',
        },
      ])) as { outfits?: unknown[]; missing?: unknown };
      const outfits = (Array.isArray(v?.outfits) ? v.outfits : []).slice(0, 3).map((x) => {
        const o = (x || {}) as Record<string, unknown>;
        return { title: s(o.title, 80) || "Strój", why: s(o.why, 300), items: (Array.isArray(o.items) ? o.items : []).map((i) => s(i, 40)) };
      });
      return json({ outfits, missing: s(v?.missing, 300) });
    }
    return json({ error: "zle-zadanie" }, 400);
  } catch (e) {
    const es = (e as { status?: number }).status;
    const st = es === 429 ? 429 : es === 503 ? 503 : 502;
    return json({ error: st === 429 ? "limit" : "blad-ai" }, st);
  }
}
