/**
 * Położenie w tle z aplikacji OwnTracks (Android/iPhone), tryb HTTP.
 * Adres: https://mojdzienn.vercel.app/api/mojdzien/owntracks?k=<tajny klucz z kafelka Lokalizacja>
 * OwnTracks wysyła POST {"_type":"location","lat":..,"lon":..,"acc":..}; odpowiadamy [] (tak oczekuje aplikacja).
 */
const CONVEX = (process.env.CONVEX_URL || process.env.NEXT_PUBLIC_CONVEX_URL || "https://capable-dolphin-114.convex.cloud").replace(/\/$/, "");

const out = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

export async function POST(request: Request): Promise<Response> {
  const k = new URL(request.url).searchParams.get("k") || "";
  if (!/^[0-9a-f]{48}$/.test(k)) return out({ error: "Brak klucza" }, 401);
  let m: any;
  try {
    m = await request.json();
  } catch {
    return out([]);
  }
  if (!m || m._type !== "location") return out([]); // inne wiadomości (np. stan baterii) pomijamy
  const lat = Number(m.lat), lon = Number(m.lon), acc = Number(m.acc) || 0;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return out([]);
  // Zaległe położenia (telefon wysyła je seriami po przerwie) pomijamy: liczy się tylko aktualne, a każde kosztuje ruch bazy.
  const tst = Number(m.tst) || 0;
  if (tst && Date.now() / 1000 - tst > 15 * 60) return out([]);
  try {
    const r = await fetch(CONVEX + "/api/mutation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "locs:track", args: { secret: k, lat, lon, acc }, format: "json" }),
    });
    const j: any = await r.json().catch(() => null);
    const st = j?.value?.status;
    console.log("owntracks", r.status, st, j?.value?.name || "-", "dokl." + Math.round(acc) + "m");
    if (st === 401) return out({ error: "Zły klucz" }, 401);
  } catch (e) {
    console.log("owntracks blad", String(e));
    return out({ error: "Baza niedostępna" }, 503);
  }
  return out([]);
}

export async function GET(): Promise<Response> {
  return out({ ok: true, info: "Adres dla aplikacji OwnTracks (tryb HTTP). Wysyła POST z położeniem." });
}
