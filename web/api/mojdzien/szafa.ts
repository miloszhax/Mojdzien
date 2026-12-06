/**
 * Szafa na stronie (poza Claude): rozpoznawanie ubrań na zdjęciu i dobór strojów
 * przez Gemini (klucz GEMINI_API_KEY w Vercelu; opcjonalnie GEMINI_MODEL).
 *
 * GET                                        -> {ok} albo 503, gdy brak klucza
 * POST {action:"describe", image:"base64"}   -> {items:[{name,cat,color,style,season}]}
 * POST {action:"outfit", want, today, inventory:[{id,cat,name,color,style,season}]}
 *                                            -> {outfits:[{title,items,why}], missing}
 */

import { askGemini, geminiKey } from "../../lib/gemini";

const CATS = ["Góra", "Dół", "Sukienka / kombinezon", "Okrycie", "Buty", "Dodatki"];
function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
const key = geminiKey;
const ask = askGemini;

const s = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);

export async function GET(): Promise<Response> {
  return key() ? json({ ok: true }) : json({ error: "brak-klucza" }, 503);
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
            'Zwróć wyłącznie JSON: {"items":[{"name":"krótka nazwa po polsku z kolorem, np. granatowa bluza z kapturem","cat":"jedna z: ' +
            CATS.join(", ") +
            '","color":"główny kolor","style":"styl, np. sportowy, elegancki, casual","season":"np. lato, zima, cały rok"}]}. Jeśli nie ma ubrań, zwróć {"items":[]}.',
        },
        { inline_data: { mime_type: "image/jpeg", data: img } },
      ])) as { items?: unknown[] };
      const items = (Array.isArray(v?.items) ? v.items : []).slice(0, 25).map((x) => {
        const o = (x || {}) as Record<string, unknown>;
        return { name: s(o.name, 80) || "ubranie", cat: CATS.includes(String(o.cat)) ? String(o.cat) : "Dodatki", color: s(o.color, 40), style: s(o.style, 60), season: s(o.season, 40) };
      });
      return json({ items });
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
            "Dobierz do 3 różnych kompletnych strojów WYŁĄCZNIE z tych ubrań (góra + dół albo sukienka, do tego buty, okrycie i dodatki, jeśli pasują i są). Kolory mają do siebie pasować. " +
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
