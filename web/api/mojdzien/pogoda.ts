/**
 * Pogoda na dziś obok daty. Położenie: ?lat=&lon= z telefonu (gdy pozwolono),
 * inaczej przybliżone z adresu IP (nagłówki Vercela). Dane: Open-Meteo (bez klucza).
 *
 * GET -> {temp, code, day, max, min, city, precise, days:[{d, code, max, min, rain}] (7 dni)}
 */

function json(body: unknown, status = 200, cache = "no-store"): Response {
  return Response.json(body, { status, headers: { "Cache-Control": cache, "X-Robots-Tag": "noindex" } });
}
const coord = (v: string | null, max: number) => {
  const x = Number(v);
  return v !== null && v !== "" && Number.isFinite(x) && Math.abs(x) <= max ? Math.round(x * 100) / 100 : null;
};

export async function GET(request: Request): Promise<Response> {
  const q = new URL(request.url).searchParams;
  let lat = coord(q.get("lat"), 90);
  let lon = coord(q.get("lon"), 180);
  const precise = lat !== null && lon !== null;
  let city = "";
  if (!precise) {
    lat = coord(request.headers.get("x-vercel-ip-latitude"), 90);
    lon = coord(request.headers.get("x-vercel-ip-longitude"), 180);
    try {
      city = decodeURIComponent(request.headers.get("x-vercel-ip-city") || "");
    } catch {
      city = "";
    }
    if (lat === null || lon === null) {
      lat = 52.23; // Warszawa, gdy nie da się ustalić położenia
      lon = 21.01;
      city = "Warszawa";
    }
  }
  const u =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    "&current=temperature_2m,weather_code,is_day&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=7";
  try {
    const r = await fetch(u, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return json({ error: "pogoda" }, 502);
    const d = (await r.json()) as {
      current?: { temperature_2m?: number; weather_code?: number; is_day?: number };
      daily?: { time?: string[]; weather_code?: number[]; temperature_2m_max?: number[]; temperature_2m_min?: number[]; precipitation_probability_max?: (number | null)[] };
    };
    const c = d.current || {};
    if (typeof c.temperature_2m !== "number") return json({ error: "pogoda" }, 502);
    return json(
      {
        temp: Math.round(c.temperature_2m),
        code: Number(c.weather_code) || 0,
        day: c.is_day !== 0,
        max: Math.round(Number(d.daily?.temperature_2m_max?.[0] ?? c.temperature_2m)),
        min: Math.round(Number(d.daily?.temperature_2m_min?.[0] ?? c.temperature_2m)),
        city: city.slice(0, 60),
        days: (d.daily?.time || []).slice(0, 7).map((t, i) => ({
          d: String(t).slice(0, 10),
          code: Number(d.daily?.weather_code?.[i]) || 0,
          max: Math.round(Number(d.daily?.temperature_2m_max?.[i])),
          min: Math.round(Number(d.daily?.temperature_2m_min?.[i])),
          rain: d.daily?.precipitation_probability_max?.[i] ?? null,
        })),
        precise,
      },
      200,
      "private, max-age=600"
    );
  } catch {
    return json({ error: "pogoda" }, 502);
  }
}
