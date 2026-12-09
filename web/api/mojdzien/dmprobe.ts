// tymczasowe: sprawdzenie, czy Difmark odpowiada z Vercela (gałąź testowa, nie do scalenia)
export async function GET(req: Request): Promise<Response> {
  const p = new URL(req.url).searchParams.get("p") || "/";
  if (!/^\/[\w\-/?=&%.+]*$/.test(p)) return new Response("bad", { status: 400 });
  const r = await fetch("https://www.difmark.com" + p, { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36", Accept: "text/html,application/json", "Accept-Language": "pl,en" }, redirect: "manual" });
  const t = await r.text();
  const links = [...new Set([...t.matchAll(/(?:href|action|src)="([^"]{1,200})"/g)].map((m) => m[1]))].slice(0, 120);
  return Response.json({ status: r.status, loc: r.headers.get("location"), ct: r.headers.get("content-type"), len: t.length, head: t.slice(0, 1500), links, api: [...new Set([...t.matchAll(/["'](\/?api\/[^"']{1,120})["']/g)].map((m) => m[1]))].slice(0, 40) });
}
