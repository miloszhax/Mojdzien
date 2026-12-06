/**
 * Jedzenie na stronie (poza Claude): wartości odżywcze posiłku ze zdjęcia lub opisu
 * i podpowiedź, czego brakuje do dziennego bilansu. AI: Gemini (lib/gemini).
 *
 * GET                                              -> {ok} albo 503, gdy brak klucza
 * POST {action:"analyze", image?:"base64", text?}  -> {meal:{name,grams,kcal,protein,fat,carbs,fiber,sugar,note}}
 * POST {action:"advice", eaten, goals, meals}      -> {advice, ideas:[...]}
 */

import { askGemini, geminiKey } from "../../lib/gemini";

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
const s = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);
const num = (v: unknown) => {
  const x = Math.round(Number(v) * 10) / 10;
  return Number.isFinite(x) && x >= 0 && x < 100000 ? x : 0;
};

export const MEAL_PROMPT =
  "Oszacuj wartości odżywcze całego posiłku (dla porcji widocznej na zdjęciu lub opisanej). Jeśli to etykieta produktu, przeczytaj wartości z etykiety dla typowej porcji. " +
  'Zwróć wyłącznie JSON: {"meal":{"name":"krótka nazwa po polsku","grams":waga porcji w gramach,"kcal":liczba,"protein":białko g,"fat":tłuszcz g,"carbs":węglowodany g,"fiber":błonnik g,"sugar":cukry g,"note":"krótka uwaga po polsku albo pusty tekst"}}. ' +
  'Jeśli to nie jest jedzenie ani napój, zwróć {"meal":null}.';

const DIETS: Record<string, string> = { zb: "zbilansowana", wb: "wysokobiałkowa", nw: "niskowęglowodanowa", keto: "keto", wege: "wegetariańska", vegan: "wegańska", sr: "śródziemnomorska" };

export function adviceText(eaten: string, goals: string, meals: string[], time: string, diet = ""): string {
  const d = Object.prototype.hasOwnProperty.call(DIETS, diet) ? `Dieta: ${DIETS[diet]}, propozycje muszą do niej pasować. ` : "";
  return (
    `Jesteś dietetykiem. Jest godzina ${time || "nieznana"}. Dziś zjedzono: ${meals.join("; ") || "nic"}. ` +
    `Suma dnia (g, kcal): ${eaten}. Cele dzienne: ${goals}. ${d}` +
    "Napisz krótko po polsku (2 do 4 zdań), czego jeszcze dziś brakuje do dobrego bilansu, a czego jest za dużo. Bez form zależnych od płci. " +
    'Podaj 2 do 4 konkretnych propozycji na resztę dnia (np. „jogurt naturalny z orzechami”). Zwróć wyłącznie JSON: {"advice":"tekst","ideas":["propozycja"]}.'
  );
}

export async function GET(): Promise<Response> {
  return geminiKey() ? json({ ok: true }) : json({ error: "brak-klucza" }, 503);
}

export async function POST(request: Request): Promise<Response> {
  if (!geminiKey()) return json({ error: "brak-klucza" }, 503);
  const text = await request.text();
  if (text.length > 3_500_000) return json({ error: "za-duzo" }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return json({ error: "zle-zadanie" }, 400);
  }
  try {
    if (body.action === "analyze") {
      const img = typeof body.image === "string" ? body.image.replace(/^data:image\/\w+;base64,/, "") : "";
      const desc = s(body.text, 300);
      if (!img && !desc) return json({ error: "zle-dane" }, 400);
      if (img && !/^[A-Za-z0-9+/=]+$/.test(img)) return json({ error: "zle-dane" }, 400);
      const parts: unknown[] = [{ text: (desc ? `Opis posiłku: "${desc.replace(/"/g, "'")}". ` : "") + MEAL_PROMPT }];
      if (img) parts.push({ inline_data: { mime_type: "image/jpeg", data: img } });
      const v = (await askGemini(parts)) as { meal?: Record<string, unknown> | null };
      const m = v?.meal;
      if (!m) return json({ meal: null });
      return json({
        meal: { name: s(m.name, 80) || "posiłek", grams: num(m.grams), kcal: num(m.kcal), protein: num(m.protein), fat: num(m.fat), carbs: num(m.carbs), fiber: num(m.fiber), sugar: num(m.sugar), note: s(m.note, 200) },
      });
    }
    if (body.action === "advice") {
      const K = ["kcal", "protein", "fat", "carbs", "fiber", "sugar"];
      const pick = (o: unknown) => K.map((k) => `${k}: ${num((o as Record<string, unknown> | null)?.[k])}`).join(", ");
      const meals = (Array.isArray(body.meals) ? body.meals : []).slice(0, 30).map((m) => s((m as Record<string, unknown>)?.name, 80)).filter(Boolean);
      const v = (await askGemini([{ text: adviceText(pick(body.eaten), pick(body.goals), meals, s(body.time, 5), typeof body.diet === "string" ? body.diet : "") }])) as { advice?: unknown; ideas?: unknown[] };
      return json({ advice: s(v?.advice, 800), ideas: (Array.isArray(v?.ideas) ? v.ideas : []).slice(0, 5).map((x) => s(x, 160)) });
    }
    return json({ error: "zle-zadanie" }, 400);
  } catch (e) {
    const es = (e as { status?: number }).status;
    const st = es === 429 ? 429 : es === 503 ? 503 : 502;
    return json({ error: st === 429 ? "limit" : "blad-ai" }, st);
  }
}
