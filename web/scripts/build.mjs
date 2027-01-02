// Składa stronę do folderu public/: pliki statyczne + klient Convexa + adres bazy.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";

const OUT = "public";
const STATIC = ["index.html", "manifest.webmanifest", "sw.js", "icon-192.png", "icon-512.png", "apple-touch-icon.png", "promo.json", "ex", "dania", "bg", "koronka.jpg", "rozowa-koronka.jpg", "badge-96.png"];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT);
for (const f of STATIC) if (existsSync(f)) cpSync(f, `${OUT}/${f}`, { recursive: true });

const url = process.env.CONVEX_URL || process.env.NEXT_PUBLIC_CONVEX_URL || process.env.VITE_CONVEX_URL || "";
if (url) {
  cpSync("node_modules/convex/dist/browser.bundle.js", `${OUT}/convex.js`);
  const html = readFileSync(`${OUT}/index.html`, "utf8");
  if (!html.includes("__MD_CONVEX_URL__")) throw new Error("index.html: brak miejsca na adres Convexa");
  writeFileSync(`${OUT}/index.html`, html.replace("__MD_CONVEX_URL__", url));
  console.log("Convex:", url);
} else {
  console.log("Convex: brak adresu, strona użyje starej bazy (Upstash).");
}
