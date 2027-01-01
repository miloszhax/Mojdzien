/**
 * Przepisy na stronie (poza Claude): z nazwy dania, własnego tekstu albo zdjęcia
 * AI (Gemini, lib/gemini) układa przepis: składniki i kroki.
 *
 * GET                                                   -> {ok} albo 503, gdy brak klucza
 * GET ?szukaj=nazwa                                     -> {results:[{title,url,site}], failed:[...]} z 5 polskich serwisów (lib/serwisy)
 * GET ?strona=adres                                     -> {recipe:{name,url,site,time,servings,yield,kcal100,ingredients}} bez kroków
 * POST {action:"search", name}                         -> {recipes:[recipe, ...]} (4 propozycje do wyboru)
 * POST {action:"recipe", name?, text?, image?:"base64"} -> {recipe:{name,emoji,time,servings,ingredients:[{item,amount}],steps:[...],tip}}
 */

import { askGemini, geminiKey } from "../../lib/gemini";
import { readRecipe, searchSites, siteOf } from "../../lib/serwisy";

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
const s = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);

export function recipePrompt(name: string, text: string, hasImage: boolean): string {
  return (
    "Jesteś kucharzem. " +
    (name ? `Danie: "${name.replace(/"/g, "'")}". ` : "") +
    (text ? `Kamil podał swój przepis, zachowaj go wiernie i tylko uporządkuj:\n"""${text.replace(/"""/g, "'")}"""\n` : "") +
    (hasImage && !text ? "Na zdjęciu jest danie: rozpoznaj je i podaj przepis na nie. " : "") +
    (!text ? "Podaj sprawdzony, domowy przepis z produktów dostępnych w polskim sklepie. " : "") +
    "Makro policz starannie z ilości składników i podziel przez liczbę porcji. " +
    'Zwróć wyłącznie JSON po polsku: {"recipe":{"name":"nazwa dania","emoji":"jedno emoji pasujące do dania","time":czas przygotowania w minutach (liczba),"servings":liczba porcji,' +
    '"ingredients":[{"item":"składnik, np. mąka pszenna","amount":"ilość, np. 200 g"}],"macro":{"kcal":kcal na 1 porcję,"protein":białko g,"fat":tłuszcz g,"carbs":węglowodany g,"fiber":błonnik g,"sugar":cukry g},"steps":["krok 1","krok 2"],"tip":"krótka rada albo pusty tekst"}}. ' +
    'Jeśli to nie jest jedzenie ani napój, zwróć {"recipe":null}.'
  );
}

export function searchPrompt(name: string): string {
  return (
    `Kamil szuka przepisu: "${name.replace(/"/g, "'")}". Podaj 4 różne, sprawdzone przepisy pasujące do tego hasła (np. klasyczny, szybki, fit, wariant regionalny), z produktów dostępnych w polskim sklepie. ` +
    "Kroki krótkie i konkretne (najwyżej 8). Makro policz starannie z ilości składników i podziel przez liczbę porcji. " +
    'Zwróć wyłącznie JSON po polsku: {"recipes":[{"name":"nazwa dania","desc":"jedno krótkie zdanie, czym się wyróżnia","emoji":"jedno emoji","time":minuty (liczba),"servings":liczba porcji,' +
    '"ingredients":[{"item":"składnik","amount":"ilość"}],"macro":{"kcal":kcal na 1 porcję,"protein":białko g,"fat":tłuszcz g,"carbs":węglowodany g,"fiber":błonnik g,"sugar":cukry g},"steps":["krok"],"tip":"krótka rada albo pusty tekst"}]}. Jeśli hasło nie dotyczy jedzenia ani napojów, zwróć {"recipes":[]}.'
  );
}

export function cleanRecipe(r: unknown) {
  if (!r || typeof r !== "object") return null;
  const o = r as Record<string, unknown>;
  const n = (v: unknown, max: number) => {
    const x = Math.round(Number(v));
    return Number.isFinite(x) && x > 0 && x <= max ? x : 0;
  };
  const ingredients = (Array.isArray(o.ingredients) ? o.ingredients : [])
    .slice(0, 40)
    .map((i) => ({ item: s((i as Record<string, unknown>)?.item, 80), amount: s((i as Record<string, unknown>)?.amount, 40) }))
    .filter((i) => i.item);
  const steps = (Array.isArray(o.steps) ? o.steps : []).slice(0, 30).map((x) => s(x, 400)).filter(Boolean);
  if (!ingredients.length && !steps.length) return null;
  const mo = (o.macro && typeof o.macro === "object" ? o.macro : {}) as Record<string, unknown>;
  const mn = (v: unknown) => {
    const x = Math.round(Number(v));
    return Number.isFinite(x) && x >= 0 && x < 20000 ? x : 0;
  };
  const macro = { kcal: mn(mo.kcal), protein: mn(mo.protein), fat: mn(mo.fat), carbs: mn(mo.carbs), fiber: mn(mo.fiber), sugar: mn(mo.sugar) };
  return { name: s(o.name, 80) || "Przepis", desc: s(o.desc, 200), macro: macro.kcal ? macro : null, emoji: s(o.emoji, 8), time: n(o.time, 2000), servings: n(o.servings, 50), ingredients, steps, tip: s(o.tip, 300) };
}

/** Odpowiedź trzymana w pamięci Vercela, żeby nie odpytywać serwisów w kółko o to samo. */
const cached = (body: unknown, sec: number) =>
  Response.json(body, { headers: { "Cache-Control": "public, max-age=0", "CDN-Cache-Control": `public, s-maxage=${sec}`, "X-Robots-Tag": "noindex" } });

export async function GET(request: Request): Promise<Response> {
  const sp = new URL(request.url).searchParams;
  if (sp.has("szukaj")) {
    const q = s(sp.get("szukaj"), 80).replace(/\s+/g, " ");
    if (q.length < 2) return json({ error: "zle-dane" }, 400);
    const r = await searchSites(q);
    return r.failed.length ? json(r) : cached(r, 86_400);
  }
  if (sp.has("strona")) {
    const u = siteOf(s(sp.get("strona"), 400));
    if (!u) return json({ error: "zly-link" }, 400);
    try {
      const recipe = await readRecipe(u.url);
      return recipe ? cached({ recipe }, 604_800) : json({ error: "brak-przepisu" }, 404);
    } catch {
      return json({ error: "serwis-nie-odpowiada" }, 502);
    }
  }
  return geminiKey() ? json({ ok: true }) : json({ error: "brak-klucza" }, 503);
}

export async function POST(request: Request): Promise<Response> {
  if (!geminiKey()) return json({ error: "brak-klucza" }, 503);
  const raw = await request.text();
  if (raw.length > 3_500_000) return json({ error: "za-duzo" }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return json({ error: "zle-zadanie" }, 400);
  }
  if (body.action === "search") {
    const q = s(body.name, 120);
    if (!q) return json({ error: "zle-dane" }, 400);
    try {
      const v = (await askGemini([{ text: searchPrompt(q) }])) as { recipes?: unknown[] };
      return json({ recipes: (Array.isArray(v?.recipes) ? v.recipes : []).slice(0, 5).map(cleanRecipe).filter(Boolean) });
    } catch (e) {
      const es = (e as { status?: number }).status;
      const st = es === 429 ? 429 : es === 503 ? 503 : 502;
      return json({ error: st === 429 ? "limit" : "blad-ai" }, st);
    }
  }
  if (body.action !== "recipe") return json({ error: "zle-zadanie" }, 400);
  const img = typeof body.image === "string" ? body.image.replace(/^data:image\/\w+;base64,/, "") : "";
  const name = s(body.name, 120);
  const text = s(body.text, 6000);
  if (!img && !name && !text) return json({ error: "zle-dane" }, 400);
  if (img && !/^[A-Za-z0-9+/=]+$/.test(img)) return json({ error: "zle-dane" }, 400);
  try {
    const parts: unknown[] = [{ text: recipePrompt(name, text, !!img) }];
    if (img) parts.push({ inline_data: { mime_type: "image/jpeg", data: img } });
    const v = (await askGemini(parts)) as { recipe?: unknown };
    return json({ recipe: cleanRecipe(v?.recipe) });
  } catch (e) {
    const es = (e as { status?: number }).status;
      const st = es === 429 ? 429 : es === 503 ? 503 : 502;
    return json({ error: st === 429 ? "limit" : "blad-ai" }, st);
  }
}
