/**
 * Lista sklepów, dla których Claude codziennie około 10:00 szuka
 * potwierdzonych promocji. GET zwraca {shops}, POST {shops:[...]} zapisuje
 * całą listę (najwyżej 30 nazw po 40 znaków). Wyniki leżą w /promo.json,
 * który zadanie Claude wgrywa do repo.
 */

import { ceneoPage, searchPath } from "../../lib/ceneo";

const MAX_SHOPS = 30;
const KEY = "md:shops";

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
  const j = (await res.json()) as { result?: unknown; error?: string };
  if (j.error) throw new Error(j.error);
  return j.result ?? null;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

export function cleanShops(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > MAX_SHOPS) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of v) {
    if (typeof x !== "string") return null;
    const n = x.normalize("NFC").trim().replace(/\s+/g, " ");
    if (!n || n.length > 40 || /[<>]/.test(n)) return null;
    const k = n.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      out.push(n);
    }
  }
  return out;
}

export async function GET(request: Request): Promise<Response> {
  const sp = new URL(request.url).searchParams;
  const cn = (sp.get("cn") || "").trim().slice(0, 100);
  if (cn.length >= 2) {
    try {
      const pid = /^\d{3,12}$/.test(sp.get("pid") || "") ? sp.get("pid")! : "";
      const r = await ceneoPage(pid ? "/" + pid : searchPath(cn));
      const o = Math.max(0, parseInt(sp.get("o") || "0", 10) || 0);
      return new Response(`${r.status} ${r.url} len=${r.html.length}\n` + r.html.slice(o, o + 50000), {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
      });
    } catch (e) {
      return json({ error: String(e) }, 502);
    }
  }
  const s = store();
  if (!s) return json({ error: "brak-bazy" }, 503);
  try {
    const raw = await redis(s, ["GET", KEY]);
    const list = typeof raw === "string" ? cleanShops(JSON.parse(raw)) : [];
    return json({ shops: list ?? [] });
  } catch {
    return json({ error: "blad" }, 500);
  }
}

export async function POST(request: Request): Promise<Response> {
  const s = store();
  if (!s) return json({ error: "brak-bazy" }, 503);
  const text = await request.text();
  if (text.length > 4_000) return json({ error: "za-duzo" }, 413);
  let body: { shops?: unknown };
  try {
    body = JSON.parse(text) as { shops?: unknown };
  } catch {
    return json({ error: "zle-zadanie" }, 400);
  }
  const list = cleanShops(body.shops);
  if (!list) return json({ error: "zle-dane" }, 400);
  try {
    await redis(s, ["SET", KEY, JSON.stringify(list)]);
    return json({ ok: true, shops: list });
  } catch {
    return json({ error: "blad" }, 500);
  }
}
