// Dopisuje pole "added" w web/promo.json (Kamil 2026-12-14: plakietka „Nowa dziś” w zakładce Kody).
// added = dzień, w którym promocja pierwszy raz trafiła na listę. Porównuje z poprzednią wersją pliku.
// Użycie: node promo-added.mjs <poprzedni.json lub "-"> <obecny.json>
import { readFileSync, writeFileSync } from "node:fs";

const [prevPath, curPath] = process.argv.slice(2);
const read = (p) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } };
const prev = prevPath && prevPath !== "-" ? read(prevPath) : null;
const cur = read(curPath);
if (!cur || !Array.isArray(cur.items)) { console.log("brak items, nic do zrobienia"); process.exit(0); }

const n = (s) => String(s ?? "").normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
const day = /^\d{4}-\d{2}-\d{2}$/;
const today = day.test(String(cur.updated)) ? String(cur.updated) : new Date().toISOString().slice(0, 10);
const prevItems = prev && Array.isArray(prev.items) ? prev.items.filter((x) => x && typeof x === "object") : [];
const prevDay = prev && day.test(String(prev.updated)) ? String(prev.updated) : today;

function match(x) {
  const same = prevItems.filter((p) => n(p.shop) === n(x.shop));
  if (x.code) return same.find((p) => n(p.code) === n(x.code));
  const noCode = same.filter((p) => !p.code);
  return noCode.find((p) => n(p.what) === n(x.what))
    || (x.url ? (() => { const u = noCode.filter((p) => p.url === x.url); return u.length === 1 ? u[0] : null; })() : null);
}

let changed = 0;
for (const x of cur.items) {
  if (!x || typeof x !== "object") continue;
  const p = match(x);
  const want = p ? (day.test(String(p.added)) ? String(p.added) : prevDay) : (day.test(String(x.added)) ? String(x.added) : today);
  if (x.added !== want) { x.added = want; changed++; }
}
if (changed) writeFileSync(curPath, JSON.stringify(cur, null, 1) + "\n");
console.log(`added: zmieniono ${changed} z ${cur.items.length}`);
