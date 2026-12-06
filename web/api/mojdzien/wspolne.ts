import { randomInt } from "node:crypto";

/**
 * Wspólna lista zakupów dla rodziny. Lista ma 6-znakowy kod: kto zna kod,
 * ten widzi i zmienia listę. Każda pozycja to osobne pole w haszu Redis,
 * więc dwie osoby mogą odhaczać naraz bez nadpisywania się nawzajem.
 *
 * GET  ?code=ABC123                     -> {items}
 * POST {action:"create"}                -> {code}
 * POST {action:"put", code, item}       -> {ok}
 * POST {action:"del", code, ids:[...]}  -> {ok}
 */

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_ITEMS = 300;

type Store = { url: string; token: string };
type Item = { id: string; t: string; got: boolean; created: number; by: string };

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
  const j = (await res.json()) as { result?: unknown; error?: string };
  if (j.error) throw new Error(j.error);
  return j.result ?? null;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

export function cleanCode(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const c = v.trim().toUpperCase().replace(/[\s-]/g, "");
  return /^[A-Z0-9]{6}$/.test(c) ? c : null;
}

export function cleanItem(v: unknown): Item | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(o.id)) return null;
  if (typeof o.t !== "string") return null;
  const t = o.t.trim().slice(0, 120);
  if (!t) return null;
  const by = typeof o.by === "string" ? o.by.trim().slice(0, 30) : "";
  const created = typeof o.created === "number" && Number.isFinite(o.created) ? o.created : Date.now();
  return { id: o.id, t, got: o.got === true, created, by };
}

async function exists(s: Store, code: string): Promise<boolean> {
  return Number(await redis(s, ["EXISTS", `md:sc:${code}`])) === 1;
}

export async function GET(request: Request): Promise<Response> {
  const s = store();
  if (!s) return json({ error: "brak-bazy" }, 503);
  const code = cleanCode(new URL(request.url).searchParams.get("code"));
  if (!code) return json({ error: "zly-kod" }, 400);
  try {
    if (!(await exists(s, code))) return json({ error: "brak-listy" }, 404);
    const flat = (await redis(s, ["HGETALL", `md:s:${code}`])) as string[] | null;
    const items: Item[] = [];
    for (let i = 0; flat && i + 1 < flat.length; i += 2) {
      try {
        const it = cleanItem(JSON.parse(flat[i + 1]));
        if (it) items.push(it);
      } catch {
        /* pomiń uszkodzony wpis */
      }
    }
    return json({ items });
  } catch {
    return json({ error: "blad" }, 500);
  }
}

export async function POST(request: Request): Promise<Response> {
  const s = store();
  if (!s) return json({ error: "brak-bazy" }, 503);
  const text = await request.text();
  if (text.length > 8_000) return json({ error: "za-duzo" }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return json({ error: "zle-zadanie" }, 400);
  }
  try {
    if (body.action === "create") {
      for (let n = 0; n < 5; n++) {
        let code = "";
        for (let i = 0; i < 6; i++) code += ALPHABET[randomInt(ALPHABET.length)];
        const ok = await redis(s, ["SET", `md:sc:${code}`, String(Date.now()), "NX"]);
        if (ok === "OK") return json({ code });
      }
      return json({ error: "blad" }, 500);
    }
    const code = cleanCode(body.code);
    if (!code) return json({ error: "zly-kod" }, 400);
    if (!(await exists(s, code))) return json({ error: "brak-listy" }, 404);
    if (body.action === "put") {
      const it = cleanItem(body.item);
      if (!it) return json({ error: "zle-dane" }, 400);
      const key = `md:s:${code}`;
      const has = Number(await redis(s, ["HEXISTS", key, it.id])) === 1;
      if (!has && Number(await redis(s, ["HLEN", key])) >= MAX_ITEMS) return json({ error: "za-duzo" }, 413);
      await redis(s, ["HSET", key, it.id, JSON.stringify(it)]);
      return json({ ok: true });
    }
    if (body.action === "del") {
      const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(x)) : [];
      if (!ids.length || ids.length > MAX_ITEMS) return json({ error: "zle-dane" }, 400);
      await redis(s, ["HDEL", `md:s:${code}`, ...ids]);
      return json({ ok: true });
    }
    return json({ error: "zle-zadanie" }, 400);
  } catch {
    return json({ error: "blad" }, 500);
  }
}
