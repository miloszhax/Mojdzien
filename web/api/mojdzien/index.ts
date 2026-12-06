import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * Profile aplikacji „Mój dzień”: nazwa + 4-cyfrowy PIN,
 * dane profilu wspólne na wszystkich urządzeniach.
 *
 * Magazyn: Upstash Redis przez REST (bez dodatkowej paczki). Zmienne środowiskowe
 * KV_REST_API_URL i KV_REST_API_TOKEN (albo UPSTASH_REDIS_REST_URL i
 * UPSTASH_REDIS_REST_TOKEN) dodaje integracja Vercel Storage. Bez nich trasa
 * zwraca 503, a aplikacja zapisuje profile tylko w przeglądarce.
 *
 * Bezpieczeństwo w skali rodzinnej: PIN trzymany jako hash scrypt z solą,
 * po 8 błędnych PIN-ach profil blokuje się na 15 minut. Nie dotyka danych sklepu.
 */


const MAX_DATA = 800_000;
const MAX_FAILS = 8;
const LOCK_SECONDS = 900;
const KINDS = ["tasks", "shop", "habits", "codes", "logins", "dates", "debts", "films", "gifts", "wardrobe", "meals", "games", "recipes", "workouts"] as const;

type Store = { url: string; token: string };

function store(): Store | null {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").trim();
  const token = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  return url && token ? { url, token } : null;
}

async function redis(s: Store, cmd: (string | number)[]): Promise<unknown> {
  const res = await fetch(s.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${s.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`redis ${res.status}`);
  const json = (await res.json()) as { result?: unknown; error?: string };
  if (json.error) throw new Error(json.error);
  return json.result ?? null;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

function profileKey(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const n = name.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!/^[\p{L}\p{N} _.-]{1,30}$/u.test(n)) return null;
  return encodeURIComponent(n.toLowerCase());
}

function validPin(pin: unknown): pin is string {
  return typeof pin === "string" && /^[0-9]{4}$/.test(pin);
}

function hashPin(pin: string, salt: string): string {
  return scryptSync(pin, salt, 32).toString("hex");
}

function cleanData(raw: unknown): Record<string, unknown[]> | null {
  if (!raw || typeof raw !== "object") return null;
  const out: Record<string, unknown[]> = {};
  for (const k of KINDS) {
    const v = (raw as Record<string, unknown>)[k];
    out[k] = Array.isArray(v) ? v : [];
  }
  return out;
}

type Profile = { name: string; salt: string; hash: string; created: number };

async function checkPin(s: Store, key: string, pin: string): Promise<Profile | Response> {
  const fails = Number((await redis(s, ["GET", `md:f:${key}`])) ?? 0);
  if (fails >= MAX_FAILS) return json({ error: "zablokowany" }, 429);
  const raw = await redis(s, ["GET", `md:p:${key}`]);
  if (typeof raw !== "string") return json({ error: "zle-dane" }, 401);
  const p = JSON.parse(raw) as Profile;
  const a = Buffer.from(hashPin(pin, p.salt), "hex");
  const b = Buffer.from(p.hash, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    await redis(s, ["INCR", `md:f:${key}`]);
    await redis(s, ["EXPIRE", `md:f:${key}`, LOCK_SECONDS]);
    return json({ error: "zle-dane" }, 401);
  }
  if (fails > 0) await redis(s, ["DEL", `md:f:${key}`]);
  return p;
}

export async function POST(request: Request): Promise<Response> {
  const s = store();
  if (!s) return json({ error: "brak-bazy" }, 503);

  const text = await request.text();
  if (text.length > MAX_DATA + 2_000) return json({ error: "za-duzo" }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return json({ error: "zle-zadanie" }, 400);
  }

  const key = profileKey(body.name);
  if (!key || !validPin(body.pin)) return json({ error: "zle-dane" }, 400);
  const pin = body.pin;

  try {
    switch (body.action) {
      case "create": {
        const salt = randomBytes(16).toString("hex");
        const profile: Profile = {
          name: String(body.name).normalize("NFC").trim().replace(/\s+/g, " "),
          salt,
          hash: hashPin(pin, salt),
          created: Date.now(),
        };
        const ok = await redis(s, ["SET", `md:p:${key}`, JSON.stringify(profile), "NX"]);
        if (ok !== "OK") return json({ error: "zajety" }, 409);
        const empty = cleanData({});
        await redis(s, ["SET", `md:d:${key}`, JSON.stringify(empty)]);
        return json({ ok: true, name: profile.name, data: empty });
      }
      case "login": {
        const p = await checkPin(s, key, pin);
        if (p instanceof Response) return p;
        const raw = await redis(s, ["GET", `md:d:${key}`]);
        const data = typeof raw === "string" ? cleanData(JSON.parse(raw)) : cleanData({});
        return json({ ok: true, name: p.name, data });
      }
      case "save": {
        const data = cleanData(body.data);
        if (!data) return json({ error: "zle-dane" }, 400);
        const serialized = JSON.stringify(data);
        if (serialized.length > MAX_DATA) return json({ error: "za-duzo" }, 413);
        const p = await checkPin(s, key, pin);
        if (p instanceof Response) return p;
        await redis(s, ["SET", `md:d:${key}`, serialized]);
        return json({ ok: true });
      }
      case "delete": {
        const p = await checkPin(s, key, pin);
        if (p instanceof Response) return p;
        await redis(s, ["DEL", `md:p:${key}`, `md:d:${key}`, `md:f:${key}`]);
        return json({ ok: true });
      }
      default:
        return json({ error: "zle-zadanie" }, 400);
    }
  } catch {
    return json({ error: "blad-bazy" }, 502);
  }
}
