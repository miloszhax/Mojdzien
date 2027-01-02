/**
 * Szafa na stronie (poza Claude): rozpoznawanie ubrań na zdjęciu i dobór strojów
 * przez Gemini (klucz GEMINI_API_KEY w Vercelu; opcjonalnie GEMINI_MODEL).
 *
 * GET                                        -> {ok} albo 503, gdy brak klucza
 * POST {action:"describe", image:"base64"}   -> {items:[{name,brand,cat,color,style,season}]}
 * POST {action:"find", image?:"base64", name?}  -> {name, results:[{title,url,image,site}]} (zdjęcia produktu ze sklepów)
 * POST {action:"page", url}                  -> {title,url,image,site} ze strony produktu (og:image)
 * GET ?find=opis                            -> to samo bez zdjęcia (do sprawdzania)
 * POST {action:"outfit", want, today, inventory:[{id,cat,name,color,style,season}]}
 *                                            -> {outfits:[{title,items,why}], missing}
 */

import { askGemini, askGeminiSearch, geminiKey } from "../../lib/gemini";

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

export async function GET(req: Request): Promise<Response> {
  if (!key()) return json({ error: "brak-klucza" }, 503);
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
            '","color":"główny kolor","style":"styl, np. sportowy, elegancki, casual","season":"np. lato, zima, cały rok"}]}. Jeśli nie ma ubrań, zwróć {"items":[]}.',
        },
        { inline_data: { mime_type: "image/jpeg", data: img } },
      ])) as { items?: unknown[] };
      const items = (Array.isArray(v?.items) ? v.items : []).slice(0, 25).map((x) => {
        const o = (x || {}) as Record<string, unknown>;
        return { name: s(o.name, 80) || "ubranie", brand: s(o.brand, 40), cat: CATS.includes(String(o.cat)) ? String(o.cat) : "Dodatki", color: s(o.color, 40), style: s(o.style, 60), season: s(o.season, 40) };
      });
      return json({ items });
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
