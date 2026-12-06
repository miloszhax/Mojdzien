/**
 * Treningi: dopasowanie wpisanej nazwy ćwiczenia do obrazka z katalogu (ex/<id>_0.jpg).
 * AI: Gemini (lib/gemini). Klient wysyła nazwę i listę katalogu, serwer zwraca id z tej listy albo "".
 *
 * POST {name, list:[[id, nazwa po polsku]]} -> {id}
 */

import { askGemini, geminiKey } from "../../lib/gemini";

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
const s = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);

export async function POST(request: Request): Promise<Response> {
  if (!geminiKey()) return json({ error: "brak-klucza" }, 503);
  const text = await request.text();
  if (text.length > 20_000) return json({ error: "za-duzo" }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return json({ error: "zle-zadanie" }, 400);
  }
  const name = s(body.name, 60);
  const list = (Array.isArray(body.list) ? body.list : [])
    .slice(0, 120)
    .map((x) => (Array.isArray(x) ? [s(x[0], 60), s(x[1], 60)] : ["", ""]))
    .filter(([id]) => /^[A-Za-z0-9_\-]+$/.test(id));
  if (!name || !list.length) return json({ error: "zle-dane" }, 400);
  try {
    const v = (await askGemini([
      {
        text:
          `Użytkownik wpisał w dzienniku treningowym ćwiczenie: "${name.replace(/"/g, "'")}". ` +
          "Wybierz z listy ćwiczenie, które jest tym samym albo bardzo podobnym ruchem (id | nazwa):\n" +
          list.map(([id, pl]) => `${id} | ${pl}`).join("\n") +
          '\nZwróć wyłącznie JSON: {"id":"id z listy"} albo {"id":""}, jeśli nic nie pasuje.',
      },
    ])) as { id?: unknown };
    const id = s(v?.id, 60);
    return json({ id: list.some(([x]) => x === id) ? id : "" });
  } catch (e) {
    const es = (e as { status?: number }).status;
    const st = es === 429 ? 429 : es === 503 ? 503 : 502;
    return json({ error: st === 429 ? "limit" : "blad-ai" }, st);
  }
}
