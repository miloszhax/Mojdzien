/**
 * Ceny gier: GET ?q=tytuł -> {results:[{title, steamId, image, steam, deals}]}
 * steam: cena w Steam (Polska, PLN) z rabatem; deals: najtańsze oferty z CheapShark (USD, sklepy PC).
 */

const UA = "mojdzien/1.0 (https://mojdzienn.vercel.app)";
let stores: Record<string, string> | null = null;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "public, max-age=1800", "X-Robots-Tag": "noindex" } });
}

async function get(url: string): Promise<unknown> {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  return r.json();
}

async function storeNames(): Promise<Record<string, string>> {
  if (stores) return stores;
  try {
    const list = (await get("https://www.cheapshark.com/api/1.0/stores")) as { storeID: string; storeName: string }[];
    stores = Object.fromEntries(list.map((x) => [x.storeID, x.storeName]));
  } catch {
    stores = {};
  }
  return stores;
}

type SteamItem = { type?: string; name: string; id: number; tiny_image?: string; price?: { currency: string; initial: number; final: number } };

async function deals(steamId: number) {
  try {
    const [list, names] = await Promise.all([
      get(`https://www.cheapshark.com/api/1.0/deals?steamAppID=${steamId}&sortBy=Price&pageSize=5`) as Promise<
        { dealID: string; storeID: string; salePrice: string; normalPrice: string; savings: string }[]
      >,
      storeNames(),
    ]);
    return list.slice(0, 3).map((d) => ({
      store: names[d.storeID] || "sklep",
      price: Number(d.salePrice),
      normal: Number(d.normalPrice),
      savings: Math.round(Number(d.savings)),
      currency: "USD",
      url: `https://www.cheapshark.com/redirect?dealID=${encodeURIComponent(d.dealID)}`,
    }));
  } catch {
    return [];
  }
}

export async function GET(request: Request): Promise<Response> {
  const q = (new URL(request.url).searchParams.get("q") || "").trim().slice(0, 100);
  if (q.length < 2) return json({ results: [] });
  try {
    const s = (await get(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(q)}&cc=pl&l=polish`)) as { items?: SteamItem[] };
    const items = (s.items || []).filter((x) => !x.type || x.type === "app").slice(0, 5);
    const results = await Promise.all(
      items.map(async (x, i) => ({
        title: x.name,
        steamId: x.id,
        image: x.tiny_image || "",
        steam: x.price
          ? {
              final: x.price.final / 100,
              initial: x.price.initial / 100,
              discount: x.price.initial > x.price.final ? Math.round((1 - x.price.final / x.price.initial) * 100) : 0,
              currency: x.price.currency,
              url: `https://store.steampowered.com/app/${x.id}/`,
            }
          : { final: 0, initial: 0, discount: 0, currency: "PLN", url: `https://store.steampowered.com/app/${x.id}/`, none: true },
        deals: i < 2 ? await deals(x.id) : [],
      })),
    );
    return json({ results });
  } catch {
    return json({ error: "blad" }, 502);
  }
}
