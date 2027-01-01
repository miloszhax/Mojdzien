// Odświeża lib/smaker-spis.ts: redakcyjne przepisy Smakera z jego publicznej mapy strony.
// (Wyszukiwarka Smakera jest w robots.txt wyłączona dla programów, mapa strony nie.)
// Uruchomienie ręczne: node scripts/smaker-spis.mjs
import { writeFileSync } from "node:fs";

const UA = "MojDzien/1.0 (wyszukiwarka przepisow)";
const get = async (u) => {
  const r = await fetch(u, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`${u}: ${r.status}`);
  return r.text();
};
const maps = [...new Set((await get("https://smaker.pl/sitemap.xml")).match(/https:\/\/smaker\.pl\/sitemap\.recipe(?:_\d+)?\.xml/g) || [])];
const out = new Set();
for (let i = 0; i < maps.length; i += 4) {
  for (const xml of await Promise.all(maps.slice(i, i + 4).map(get)))
    for (const m of xml.matchAll(/<loc>https:\/\/smaker\.pl\/przepisy-([a-z-]+)\/przepis-([a-z0-9-]+),(\d+),smaker\.html</g)) out.add(`${m[1]}/${m[2]},${m[3]}`);
}
if (out.size < 5000) throw new Error(`Podejrzanie mało przepisów: ${out.size}`);
writeFileSync(
  new URL("../lib/smaker-spis.ts", import.meta.url),
  `/** Plik tworzy scripts/smaker-spis.mjs. Wiersz: kategoria/nazwa,numer. */\nexport default \`${[...out].sort().join("\n")}\`;\n`,
);
console.log("Przepisy Smakera:", out.size);
