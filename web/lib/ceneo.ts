/**
 * Ceneo: wyszukiwanie produktu i najtańsze oferty (z dostawą).
 * Czyta tylko strony www.ceneo.pl (wyszukiwarka i strona produktu).
 */

const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

export async function ceneoPage(path: string): Promise<{ status: number; url: string; html: string }> {
  const u = new URL(path, "https://www.ceneo.pl/");
  if (u.hostname !== "www.ceneo.pl") throw new Error("host");
  const r = await fetch(u.toString(), {
    headers: { "User-Agent": UA, "Accept-Language": "pl-PL,pl;q=0.9", Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
    redirect: "follow",
  });
  return { status: r.status, url: r.url, html: await r.text() };
}

export function searchPath(q: string): string {
  return "/szukaj-" + encodeURIComponent(q.trim().replace(/\s+/g, "+")).replace(/%2B/g, "+");
}
