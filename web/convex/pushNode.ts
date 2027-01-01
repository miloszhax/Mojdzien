"use node";
import { action, internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import webpush from "web-push";

// Wysyłka powiadomień push (Web Push, klucze VAPID trzymane w tabeli config).
const TZ = "Europe/Warsaw";
const SUBJECT = "https://mojdzienn.vercel.app";

async function vapid(ctx: any): Promise<{ pub: string; priv: string }> {
  let pub = await ctx.runQuery(internal.push.getConfig, { name: "vapidPublic" });
  let priv = await ctx.runQuery(internal.push.getConfig, { name: "vapidPrivate" });
  if (!pub || !priv) {
    const k = webpush.generateVAPIDKeys();
    await ctx.runMutation(internal.push.setConfigOnce, { name: "vapidPrivate", value: k.privateKey });
    await ctx.runMutation(internal.push.setConfigOnce, { name: "vapidPublic", value: k.publicKey });
    pub = await ctx.runQuery(internal.push.getConfig, { name: "vapidPublic" });
    priv = await ctx.runQuery(internal.push.getConfig, { name: "vapidPrivate" });
  }
  return { pub, priv };
}

// Data i godzina w Warszawie -> znacznik czasu UTC.
function offsetMin(utcMs: number): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date(utcMs))
      .map((x) => [x.type, x.value])
  );
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return Math.round((asUtc - Math.floor(utcMs / 60000) * 60000) / 60000);
}
function warsaw(date: string, time: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date), t = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!m || !t) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +t[1], +t[2]);
  let ms = guess - offsetMin(guess) * 60000;
  ms = guess - offsetMin(ms) * 60000;
  return ms;
}
function todayWarsaw(now: number): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(new Date(now));
}
function monDay(date: string, y: number, m: number): string {
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return y + "-" + String(m).padStart(2, "0") + "-" + String(Math.min(+date.slice(8, 10), last)).padStart(2, "0");
}
function nextDate(d: { date: string; yearly: boolean; monthly?: boolean; weekly?: boolean }, today: string): string {
  if (d.weekly) {
    if (d.date >= today) return d.date;
    const from = Date.parse(d.date + "T00:00:00Z");
    const weeks = Math.ceil((Date.parse(today + "T00:00:00Z") - from) / (7 * 864e5));
    return new Date(from + weeks * 7 * 864e5).toISOString().slice(0, 10);
  }
  if (d.monthly && !d.yearly) {
    if (d.date >= today) return d.date;
    let y = +today.slice(0, 4), m = +today.slice(5, 7);
    let n = monDay(d.date, y, m);
    if (n < today) { m++; if (m > 12) { m = 1; y++; } n = monDay(d.date, y, m); }
    return n;
  }
  if (!d.yearly) return d.date;
  const y = +today.slice(0, 4);
  const md = d.date.slice(5);
  const mk = (yy: number) => {
    let mm = md;
    if (mm === "02-29" && !(yy % 4 === 0 && (yy % 100 !== 0 || yy % 400 === 0))) mm = "02-28";
    return yy + "-" + mm;
  };
  const n = mk(y);
  return n < today ? mk(y + 1) : n;
}

// until: do kiedy jeszcze warto wysłać (później przypomnienie traci sens).
type Msg = { item: string; fire: number; until: number; title: string; body: string; tag: string; url: string };

async function send(ctx: any, keys: { pub: string; priv: string }, sub: { endpoint: string; p256dh: string; auth: string }, payload: object) {
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
      vapidDetails: { subject: SUBJECT, publicKey: keys.pub, privateKey: keys.priv },
      TTL: 3600,
      urgency: "high",
    });
    return true;
  } catch (e: any) {
    const st = e && e.statusCode;
    console.log("push blad", st, String(e && e.body).slice(0, 200));
    if (st === 404 || st === 410) await ctx.runMutation(internal.push.dropSub, { endpoint: sub.endpoint });
    return false;
  }
}

// Klient pobiera klucz publiczny (tworzony przy pierwszym użyciu).
export const init = action({
  args: {},
  handler: async (ctx) => (await vapid(ctx)).pub,
});

// Powiadomienie próbne zaraz po włączeniu.
export const test = action({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const key = await ctx.runQuery(internal.push.keyFor, { token });
    if (!key) return { ok: false, sent: 0 };
    const keys = await vapid(ctx);
    const all = await ctx.runQuery(internal.push.plan, {});
    const me = all.find((x: any) => x.key === key);
    let sent = 0;
    for (const s of me?.subs || [])
      if (await send(ctx, keys, s, { title: "🔔 Powiadomienia włączone", body: "Dam znać godzinę przed zadaniem z godziną i o jego godzinie, a rano o ważnych datach.", tag: "test", url: "/" })) sent++;
    return { ok: sent > 0, sent };
  },
});

// Co 5 minut: zadania z godziną -> 60 min wcześniej (albo od razu, gdy dodane później) i drugi raz o czasie;
// Daty -> o 8:00 w dniu wydarzenia (albo przy pierwszej okazji tego dnia, do 22:00).
export const tick = internalAction({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    await ctx.runMutation(internal.push.migrateLegacy, {});
    const all = await ctx.runQuery(internal.push.plan, {});
    if (!all.length) return;
    const keys = await vapid(ctx);
    const today = todayWarsaw(now);
    for (const p of all) {
      const msgs: Msg[] = [];
      for (const t of p.tasks) {
        const at = warsaw(t.date, t.time);
        if (at === null) continue;
        const left = Math.ceil((at - now) / 60e3);
        const when = left >= 55 ? "Za godzinę" : "Za " + Math.max(1, left) + " min";
        // przed czasem: od godziny przed aż do samej godziny zadania (zadanie dodane na 20 minut przed też dostanie przypomnienie)
        msgs.push({ item: "t:" + t.id + ":" + t.date + "T" + t.time, fire: at - 3600e3, until: at, title: "⏰ " + when + ": " + t.t.slice(0, 80), body: (t.date !== today ? t.date + " o " : "Dziś o ") + t.time, tag: "t-" + t.id, url: "/#zadania" });
        // o czasie
        msgs.push({ item: "t:" + t.id + ":" + t.date + "T" + t.time + ":now", fire: at, until: at + 20 * 60e3, title: "🔔 Teraz: " + t.t.slice(0, 80), body: "Zadanie na " + t.time + ".", tag: "t-" + t.id, url: "/#zadania" });
      }
      for (const d of p.dates) {
        const n = nextDate(d, today);
        const fire = warsaw(n, "08:00");
        if (fire === null) continue;
        const yrs = d.yearly ? +n.slice(0, 4) - +d.date.slice(0, 4) : 0;
        const mos = d.monthly && !d.yearly ? (+n.slice(0, 4) - +d.date.slice(0, 4)) * 12 + +n.slice(5, 7) - +d.date.slice(5, 7) : 0;
        const pl = (k: number, a: string, b: string, c: string) => k === 1 ? a : k % 10 >= 2 && k % 10 <= 4 && !(k % 100 >= 12 && k % 100 <= 14) ? b : c;
        msgs.push({ item: "d:" + d.id + ":" + n, fire, until: warsaw(n, "22:00") ?? fire + 20 * 60e3, title: "📅 Dziś: " + d.name.slice(0, 80), body: mos > 0 ? "Mija " + mos + " " + pl(mos, "miesiąc", "miesiące", "miesięcy") + ". Nie zapomnij! 🎉" : yrs > 0 ? "Mija " + yrs + " " + (yrs === 1 ? "rok" : yrs % 10 >= 2 && yrs % 10 <= 4 && !(yrs % 100 >= 12 && yrs % 100 <= 14) ? "lata" : "lat") + ". Nie zapomnij! 🎉" : "Ważna data z kalendarza Mój dzień.", tag: "d-" + d.id, url: "/#daty" });
      }
      // wysyłamy, gdy pora minęła, ale przypomnienie wciąż ma sens
      const due = msgs.filter((m) => m.fire <= now && now < m.until);
      if (!due.length) continue;
      const done = new Set(await ctx.runQuery(internal.push.sentAlready, { key: p.key, items: due.map((m) => m.item) }));
      for (const m of due) {
        if (done.has(m.item)) continue;
        await ctx.runMutation(internal.push.markSent, { key: p.key, item: m.item });
        for (const s of p.subs) await send(ctx, keys, s, { title: m.title, body: m.body, tag: m.tag, url: m.url });
        console.log("push wyslane", p.key, m.item);
      }
    }
  },
});

// Kamil 2026-12-15: codziennie o 10:00 (Warszawa, razem z kodami) sprawdzamy obserwowane produkty.
// Kamil 2026-12-15: bez dziennego limitu, wszystkie obserwowane (niekupione) produkty; kilka kont SerpApi w Vercelu.
// Partiami po PRICE_BATCH (czas jednej akcji Convex jest ograniczony), następna partia od razu po poprzedniej.
// Gdy zmieni się najtańszy sklep albo cena, powiadomienie „Ceny”.
const PRICE_BATCH = 8;
// Kamil 2026-12-20: w powiadomieniu o promocji też do kiedy trwa (czas polski)
const endPl = (ms: number) => new Date(ms).toLocaleString("pl-PL", { timeZone: "Europe/Warsaw", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const zl = (n: number) => n.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " zł";
export const pricesTick = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const now = Date.now();
    const hour = +new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(new Date(now));
    const day = todayWarsaw(now);
    // jednorazowe odświeżenie wszystkich obserwowanych po zmianie filtrów (Kamil 2026-12-17: sztuki; 2026-12-20: przewodowe ≠ bezprzewodowe; 2027-01-01: długie tytuły, kolory)
    if ((await ctx.runQuery(internal.push.getConfig, { name: "pricesOnce" })) !== "kolory1") {
      await ctx.runMutation(internal.push.setConfig, { name: "pricesOnce", value: "kolory1" });
      await ctx.scheduler.runAfter(0, internal.pushNode.pricesBatch, { before: now });
      return;
    }
    if (hour !== 10 || (await ctx.runQuery(internal.push.getConfig, { name: "pricesDay" })) === day) return;
    await ctx.runMutation(internal.push.setConfig, { name: "pricesDay", value: day });
    await ctx.scheduler.runAfter(0, internal.pushNode.pricesBatch, {});
  },
});
export const pricesBatch = internalAction({
  args: { before: v.optional(v.number()) },
  handler: async (ctx, { before }): Promise<void> => {
    const todo = await ctx.runQuery(internal.push.stalePrices, { max: PRICE_BATCH, before });
    const got: { it: (typeof todo)[number]; stores: any[]; k?: string; none?: boolean }[] = [];
    let limit = false;
    for (const it of todo) {
      let stores: any[] = [], k: string | undefined, none = false;
      try {
        const r = await fetch(SUBJECT + "/api/mojdzien/promo?sklepy=" + encodeURIComponent(it.k) + "&q=" + encodeURIComponent(it.name) + (before ? "&f=" + before : ""), { signal: AbortSignal.timeout(60_000) });
        const j: any = await r.json().catch(() => ({}));
        if (j.error === "limit") { console.log("ceny: limit wyszukiwan"); limit = true; break; }
        stores = Array.isArray(j.stores) ? j.stores.filter((o: any) => o && typeof o.p === "number" && typeof o.u === "string") : [];
        none = j.none === true; // w żadnym sklepie go nie ma: stare oferty znikają
        if (stores.length && typeof j.k === "string" && j.k.length < 4000) k = j.k; // pełniejszy produkt Google
      } catch (e) {
        console.log("ceny blad", String(e).slice(0, 120));
      }
      got.push({ it, stores, k, none });
    }
    // zapis raz na profil, nie raz na produkt
    const results = new Map<string, { old: { s: string; t: number } | null; name: string } | null>();
    for (const key of new Set(got.map((g) => g.it.key))) {
      const mine = got.filter((g) => g.it.key === key);
      const r = await ctx.runMutation(internal.push.setPrices, { key, items: mine.map((g) => ({ id: g.it.id, offers: g.stores.length || g.none ? g.stores : undefined, ...(g.k ? { k: g.k } : {}) })) });
      mine.forEach((g, i) => results.set(key + "\n" + g.it.id, r[i]));
    }
    for (const { it, stores } of got) {
      const res = results.get(it.key + "\n" + it.id);
      if (!res || !stores.length) continue;
      const tot = (o: any) => o.p + (o.d || 0);
      const nb = [...stores].sort((a, b) => tot(a) - tot(b))[0];
      const o = res.old;
      if (!o || (o.s === String(nb.s || "") && Math.abs(o.t - tot(nb)) < 1)) continue;
      const subs = await ctx.runQuery(internal.push.subsFor, { key: it.key });
      if (!subs.length) continue;
      const keys = await vapid(ctx);
      const down = tot(nb) < o.t - 0.5;
      const title = "💰 Ceny: " + (down ? "taniej " : "zmiana ") + res.name.slice(0, 60);
      const body = zl(tot(nb)) + " w " + (nb.s || "sklepie") + " (było " + zl(o.t) + (o.s && o.s !== nb.s ? " w " + o.s : "") + ")" + (nb.op > nb.p && nb.e > Date.now() ? " · promocja do " + endPl(nb.e) : "");
      for (const s of subs) await send(ctx, keys, s, { title, body, tag: "c-" + it.id, url: "/#ceny" });
      console.log("ceny push", it.key, it.id);
    }
    if (!limit && todo.length >= PRICE_BATCH) await ctx.scheduler.runAfter(0, internal.pushNode.pricesBatch, { before });
  },
});

// Darmowe gry (Kamil 2026-12-17): co 2 godziny (8:00–22:00 w Warszawie) sprawdza listę darmowych gier
// i wysyła powiadomienie profilom, które je włączyły w Grach → „🎁 Darmowe teraz”. Pierwsze uruchomienie tylko zapamiętuje.
export const freeTick = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const hour = +new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(new Date());
    if (hour < 8 || hour >= 22) return;
    let items: any[] = [];
    try {
      const r = await fetch(SUBJECT + "/api/mojdzien/gra?free=1", { signal: AbortSignal.timeout(60_000) });
      const j: any = await r.json().catch(() => ({}));
      items = Array.isArray(j.items) ? j.items.filter((g: any) => g && !g.soon && typeof g.id === "string" && typeof g.title === "string") : [];
    } catch (e) {
      console.log("darmowe blad", String(e).slice(0, 120));
      return;
    }
    if (!items.length) return;
    const raw = await ctx.runQuery(internal.push.getConfig, { name: "freeSeen" });
    let seen: string[] = [];
    try { seen = raw ? JSON.parse(raw) : []; } catch { seen = []; }
    const fresh = items.filter((g) => !seen.includes(g.id));
    if (!fresh.length) return;
    await ctx.runMutation(internal.push.setConfig, { name: "freeSeen", value: JSON.stringify([...seen, ...fresh.map((g) => g.id)].slice(-300)) });
    if (raw === null) return;
    const keysP = await ctx.runQuery(internal.push.freeKeys, {});
    if (!keysP.length) return;
    const keys = await vapid(ctx);
    const day = (ms: number) => new Intl.DateTimeFormat("pl-PL", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
    const g0 = fresh[0];
    const title = fresh.length === 1 ? (g0.trial ? "🧪 Za darmo na próbę: " : "🎁 Za darmo: ") + String(g0.title).slice(0, 60) : "🎁 " + fresh.length + (fresh.length < 5 ? " nowe darmowe gry" : " nowych darmowych gier");
    const body = fresh.length === 1
      ? g0.store + (g0.normal > 0 ? " · zwykle " + zl(g0.normal) : "") + (g0.until ? " · do " + day(g0.until) : "")
      : fresh.slice(0, 4).map((g) => g.title + " (" + g.store + ")").join(", ").slice(0, 180);
    // Kamil 2026-12-19: przy darmowej grze jej grafika (pierwsza gra z obrazkiem)
    const image = String((fresh.find((g) => /^https:\/\//.test(String(g.img || ""))) || {}).img || "").slice(0, 500);
    for (const k of keysP) {
      const subs = await ctx.runQuery(internal.push.subsFor, { key: k });
      for (const s of subs) await send(ctx, keys, s, { title, body, tag: "free-" + g0.id, url: "/#gry", ...(image ? { image } : {}) });
    }
    console.log("darmowe push", fresh.map((g) => g.id).join(","));
  },
});

// Gry, promocje (Kamil 2026-12-17): co 2 godziny (8:00–22:00 w Warszawie) sprawdza ceny gier z „Chcę kupić”
// (Steam + najtańszy keyshop/sklep) i daje znać, gdy gra jest w promocji na Steamie albo jej cena jeszcze spadła.
// Zapamiętana najniższa cena per profil w config "gameSeen:<profil>"; koniec promocji czyści wpis (następna promocja = nowe powiadomienie).
export const gamesTick = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const hour = +new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(new Date());
    if (hour < 8 || hour >= 22) return;
    const all = await ctx.runQuery(internal.push.gameWatch, {});
    if (!all.length) return;
    const ids = [...new Set(all.flatMap((p) => p.games.map((g) => g.sid)))];
    const px: Record<string, any> = {};
    for (let i = 0; i < ids.length; i += 40) {
      try {
        const r = await fetch(SUBJECT + "/api/mojdzien/gra?dlcp=" + ids.slice(i, i + 40).join(","), { signal: AbortSignal.timeout(60_000) });
        const j: any = await r.json().catch(() => ({}));
        Object.assign(px, j.prices || {});
      } catch (e) {
        console.log("gry promo blad", String(e).slice(0, 120));
      }
    }
    if (!Object.keys(px).length) return;
    let keys: { pub: string; priv: string } | null = null;
    for (const p of all) {
      const name = "gameSeen:" + p.key;
      const raw = await ctx.runQuery(internal.push.getConfig, { name });
      let seen: Record<string, number> = {};
      try { seen = raw ? JSON.parse(raw) : {}; } catch { seen = {}; }
      const next: Record<string, number> = {};
      const hits: { title: string; disc: number; steam: number; min: number; store: string; off: number; until: number }[] = [];
      for (const g of p.games) {
        const q = px[String(g.sid)];
        if (!q) { if (seen[g.id]) next[g.id] = seen[g.id]; continue; }
        const st = q.steam;
        if (!st || !(st.discount > 0) || !(st.final > 0)) continue; // brak promocji na Steamie: zapominamy
        const best = q.best && q.best.pln > 0 && q.best.pln < st.final ? q.best : null;
        const min = best ? best.pln : st.final;
        const reg = st.final / (1 - Math.min(st.discount, 99) / 100);
        next[g.id] = seen[g.id] && seen[g.id] <= min ? seen[g.id] : min;
        if (seen[g.id] && min > seen[g.id] - 0.5) continue; // już powiadomione, cena nie spadła
        hits.push({ title: g.title, disc: st.discount, steam: st.final, min, store: best ? String(best.store) : "Steam", off: Math.round((1 - min / reg) * 100), until: Number(st.until) || 0 });
      }
      await ctx.runMutation(internal.push.setConfig, { name, value: JSON.stringify(next) });
      if (!hits.length) continue;
      const subs = await ctx.runQuery(internal.push.subsFor, { key: p.key });
      if (!subs.length) continue;
      keys = keys || (await vapid(ctx));
      hits.sort((a, b) => b.off - a.off);
      const h = hits[0];
      const title = hits.length === 1 ? "🔥 Promocja: " + h.title + " −" + h.disc + "%" : "🔥 " + hits.length + " gry z „Chcę kupić” w promocji";
      const body = hits.length === 1
        ? "Steam " + zl(h.steam) + (h.store !== "Steam" ? " · najtaniej " + zl(h.min) + " (" + h.store + ")" : "") + (h.until ? " · do " + endPl(h.until) : "")
        : hits.slice(0, 5).map((x) => x.title + " −" + x.disc + "%").join(", ").slice(0, 180);
      for (const s of subs) await send(ctx, keys, s, { title, body, tag: "gp-" + p.key, url: "/#gry" });
      console.log("gry promo push", p.key, hits.length);
    }
  },
});

// Fortnite (Kamil 2026-12-18): użytkownik wpisuje przedmiot (skin postaci, broni, auta, buty…) w Gry → „Chcę kupić”,
// a codziennie o 10:00 (Warszawa) sprawdzamy sklep Fortnite i dajemy znać, gdy któryś się pojawił.
export const fnTick = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const now = Date.now();
    const hour = +new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(new Date(now));
    const day = todayWarsaw(now);
    if (hour !== 10 || (await ctx.runQuery(internal.push.getConfig, { name: "fnDay" })) === day) return;
    let shop: Record<string, { p: number; r: number; out: string }> = {};
    try {
      const r = await fetch(SUBJECT + "/api/mojdzien/gra?fn=@sklep&d=" + day, { signal: AbortSignal.timeout(60_000) });
      const j: any = await r.json().catch(() => ({}));
      shop = j && j.items && typeof j.items === "object" ? j.items : {};
    } catch (e) {
      console.log("fortnite blad", String(e).slice(0, 120));
    }
    if (!Object.keys(shop).length) return; // sklep niedostępny: spróbujemy za godzinę (ale tylko do 10:59)
    await ctx.runMutation(internal.push.setConfig, { name: "fnDay", value: day });
    const all = await ctx.runQuery(internal.push.fnWatch, {});
    let keys: { pub: string; priv: string } | null = null;
    for (const p of all) {
      const hits: Record<string, { p: number; r: number; out: string }> = {};
      const names: { name: string; p: number }[] = [];
      for (const it of p.items) {
        const h = shop[it.fid];
        if (!h) continue;
        hits[it.fid] = h;
        names.push({ name: it.name, p: h.p });
      }
      await ctx.runMutation(internal.push.fnSet, { key: p.key, day, hits });
      if (!names.length) continue;
      const subs = await ctx.runQuery(internal.push.subsFor, { key: p.key });
      if (!subs.length) continue;
      keys = keys || (await vapid(ctx));
      const vb = (n: number) => n.toLocaleString("pl-PL") + " V-dolców";
      const title = names.length === 1 ? "🛍️ Fortnite: " + names[0].name + " jest w sklepie!" : "🛍️ Fortnite: " + names.length + " obserwowane przedmioty w sklepie";
      const body = names.length === 1 ? (names[0].p ? vb(names[0].p) + " · " : "") + "dziś w sklepie Fortnite" : names.slice(0, 5).map((x) => x.name).join(", ").slice(0, 180);
      for (const s of subs) await send(ctx, keys, s, { title, body, tag: "fn-" + p.key, url: "/#gry" });
      console.log("fortnite push", p.key, names.length);
    }
  },
});
