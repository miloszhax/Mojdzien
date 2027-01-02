/** Wspólne wywołanie Gemini (klucz GEMINI_API_KEY, opcjonalnie GEMINI_MODEL). */
const API = "https://generativelanguage.googleapis.com/v1beta";
let modelCache: string | null = null;
let noFast = false;

export function geminiKey(): string {
  return (process.env.GEMINI_API_KEY || "").trim();
}

/** Najnowszy szybki model dostępny dla klucza (nazwy zmieniają się co kilka miesięcy). */
async function model(k: string): Promise<string> {
  const fixed = (process.env.GEMINI_MODEL || "").trim();
  if (fixed) return fixed.replace(/^models\//, "");
  if (modelCache) return modelCache;
  const r = await fetch(`${API}/models?pageSize=200`, { cache: "no-store", headers: { "x-goog-api-key": k } });
  if (!r.ok) throw new Error(`models ${r.status}`);
  const j = (await r.json()) as { models?: { name: string; supportedGenerationMethods?: string[] }[] };
  const names = (j.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""));
  if (names.includes("gemini-flash-latest")) return (modelCache = "gemini-flash-latest");
  const gen = (n: string) => parseFloat((n.match(/^gemini-([\d.]+)/) || [])[1] || "0");
  const fast = names.filter((n) => /hydrogen/.test(n) && !/preview|image|tts|audio|live/.test(n)).sort((a, b) => gen(b) - gen(a));
  if (fast[0]) return (modelCache = fast[0]);
  const flash = names.filter((n) => /^gemini-[\d.]+-flash(-\d+)?$/.test(n)).sort((a, b) => gen(b) - gen(a));
  const any = flash[0] || names.find((n) => /^gemini-.*flash/.test(n) && !/image|tts|audio|live|lite/.test(n));
  if (!any) throw new Error("brak modelu");
  return (modelCache = any);
}

/** Pyta Gemini i zwraca odpowiedź jako JSON. parts: [{text}] i/lub [{inline_data:{mime_type,data}}].
 *  Gdy model jest przeciążony (503/500), ponawia raz, a potem próbuje lżejszego modelu. */
export async function askGemini(parts: unknown[], think: "minimal" | "low" | "medium" = "minimal"): Promise<unknown> {
  const k = geminiKey();
  const main = await model(k);
  // flash-lite odpowiada w kilka sekund; pełny flash bywa bardzo wolny (nawet minuty), więc jest zapasem
  const lite = "gemini-flash-lite-latest";
  const tries = process.env.GEMINI_MODEL ? [main, main] : [lite, lite, ...(main === lite ? [] : [main])];
  let last = 0;
  for (let i = 0; i < tries.length; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 700));
    const m = tries[i];
    const t0 = Date.now();
    const call = (fast: boolean) =>
      fetch(`${API}/models/${m}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": k },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          // szybko: bez długiego „myślenia” (Gemini 3: thinkingLevel; starsze modele odrzucają to pole, wtedy ponów bez niego)
          generationConfig: { responseMimeType: "application/json", temperature: 0.4, ...(fast && !noFast ? { thinkingConfig: { thinkingLevel: think } } : {}) },
        }),
        signal: AbortSignal.timeout(25000),
      });
    let r: Response;
    try {
      r = await call(true);
      if (r.status === 400 && !noFast) {
        noFast = true;
        r = await call(false);
      }
    } catch {
      console.log(`gemini ${m} timeout ${Date.now() - t0} ms`);
      last = 504;
      continue;
    }
    console.log(`gemini ${m} ${r.status} ${Date.now() - t0} ms`);
    if (r.status === 429 || r.status === 503 || r.status === 500 || r.status === 404) {
      if (r.status === 429 && tries[i + 1] === m) i++; // limit dotyczy modelu: od razu spróbuj innego
      last = r.status;
      continue;
    }
    if (!r.ok) throw new Error(`gemini ${r.status}`);
    const j = (await r.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    return JSON.parse(text.replace(/^```(json)?|```$/g, "").trim());
  }
  throw Object.assign(new Error(`gemini ${last}`), { status: last === 429 ? 429 : last === 503 ? 503 : 502 });
}

/** Gemini z wyszukiwarką Google (grounding). Zwraca tekst odpowiedzi i linki ze źródeł. */
export async function askGeminiSearch(parts: unknown[]): Promise<{ text: string; links: { uri: string; title: string }[] }> {
  const k = geminiKey();
  const models = ["gemini-flash-latest", "gemini-2.5-flash", "gemini-flash-lite-latest", "gemini-2.5-flash-lite"];
  let last = 0;
  for (const m of models) {
    const t0 = Date.now();
    let r: Response;
    try {
      r = await fetch(`${API}/models/${m}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": k },
        body: JSON.stringify({ contents: [{ role: "user", parts }], tools: [{ google_search: {} }], generationConfig: { temperature: 0.3 } }),
        signal: AbortSignal.timeout(40000),
      });
    } catch {
      console.log(`gemini-search ${m} timeout ${Date.now() - t0} ms`);
      last = 504;
      continue;
    }
    console.log(`gemini-search ${m} ${r.status} ${Date.now() - t0} ms`);
    if (!r.ok) {
      try {
        console.log(`gemini-search ${m} body ${(await r.text()).replace(/\s+/g, " ").slice(0, 300)}`);
      } catch {
        /* bez treści */
      }
      last = r.status;
      if (r.status === 429 || r.status >= 500 || r.status === 404 || r.status === 400) continue;
      break;
    }
    const j = (await r.json()) as any;
    const c = j.candidates?.[0];
    const text = ((c?.content?.parts || []) as { text?: string }[]).map((p) => p.text || "").join("");
    const links = ((c?.groundingMetadata?.groundingChunks || []) as any[])
      .map((g) => ({ uri: String(g?.web?.uri || ""), title: String(g?.web?.title || "") }))
      .filter((g) => /^https:\/\//.test(g.uri));
    return { text, links };
  }
  throw Object.assign(new Error(`gemini ${last}`), { status: last === 429 ? 429 : last === 503 ? 503 : 502 });
}
