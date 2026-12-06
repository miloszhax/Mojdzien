/**
 * Szafa na stronie (poza Claude): rozpoznawanie ubrań na zdjęciu i dobór strojów
 * przez Gemini (klucz GEMINI_API_KEY w Vercelu; opcjonalnie GEMINI_MODEL).
 *
 * GET                                        -> {ok} albo 503, gdy brak klucza
 * POST {action:"describe", image:"base64"}   -> {items:[{name,cat,color,style,season}]}
 * POST {action:"outfit", want, today, inventory:[{id,cat,name,color,style,season}]}
 *                                            -> {outfits:[{title,items,why}], missing}
 */

const CATS = ["Góra", "Dół", "Sukienka / kombinezon", "Okrycie", "Buty", "Dodatki"];
const API = "https://generativelanguage.googleapis.com/v1beta";
let modelCache: string | null = null;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

function key(): string {
  return (process.env.GEMINI_API_KEY || "").trim();
}

/** Najnowszy model Flash dostępny dla klucza (nazwy modeli zmieniają się co kilka miesięcy). */
async function model(k: string): Promise<string> {
  const fixed = (process.env.GEMINI_MODEL || "").trim();
  if (fixed) return fixed.replace(/^models\//, "");
  if (modelCache) return modelCache;
  const r = await fetch(`${API}/models?pageSize=200&key=${encodeURIComponent(k)}`, { cache: "no-store" });
  if (!r.ok) throw new Error(`models ${r.status}`);
  const j = (await r.json()) as { models?: { name: string; supportedGenerationMethods?: string[] }[] };
  const names = (j.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""));
  if (names.includes("gemini-flash-latest")) return (modelCache = "gemini-flash-latest");
  // Modele „szybkie” w kolejnych generacjach (np. gemini-4-hydrogen), najnowsza generacja pierwsza.
  const gen = (n: string) => parseFloat((n.match(/^gemini-([\d.]+)/) || [])[1] || "0");
  const fast = names.filter((n) => /hydrogen/.test(n) && !/preview|image|tts|audio|live/.test(n)).sort((a, b) => gen(b) - gen(a));
  if (fast[0]) return (modelCache = fast[0]);
  const flash = names
    .filter((n) => /^gemini-[\d.]+-flash(-\d+)?$/.test(n))
    .sort((a, b) => parseFloat(b.split("-")[1]) - parseFloat(a.split("-")[1]));
  const any = flash[0] || names.find((n) => /^gemini-.*flash/.test(n) && !/image|tts|audio|live|lite/.test(n));
  if (!any) throw new Error("brak modelu");
  return (modelCache = any);
}

async function ask(parts: unknown[]): Promise<unknown> {
  const k = key();
  const m = await model(k);
  const r = await fetch(`${API}/models/${m}:generateContent?key=${encodeURIComponent(k)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json", temperature: 0.4 } }),
  });
  if (r.status === 429) throw Object.assign(new Error("limit"), { status: 429 });
  if (!r.ok) throw new Error(`gemini ${r.status}`);
  const j = (await r.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  return JSON.parse(text.replace(/^```(json)?|```$/g, "").trim());
}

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
    const st = (e as { status?: number }).status === 429 ? 429 : 502;
    return json({ error: st === 429 ? "limit" : "blad-ai" }, st);
  }
}
