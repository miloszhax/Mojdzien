import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Profile „Mój dzień”: nazwa + 4-cyfrowy PIN, wpisy widoczne na żywo na każdym urządzeniu.
export default defineSchema({
  profiles: defineTable({
    key: v.string(), // nazwa małymi literami
    name: v.string(),
    salt: v.string(),
    hash: v.string(),
    fails: v.number(),
    lockUntil: v.number(),
    created: v.number(),
  }).index("by_key", ["key"]),
  // Wpisy profilu, osobno dla każdej zakładki (parts.ts).
  parts: defineTable({
    key: v.string(),
    kind: v.string(),
    items: v.any(),
    updated: v.number(),
  })
    .index("by_key_kind", ["key", "kind"])
    .index("by_kind", ["kind"]),
  // Numery wersji zakładek profilu: { tasks: 12, shop: 40, ... }.
  vers: defineTable({
    key: v.string(),
    v: v.any(),
  }).index("by_key", ["key"]),
  // Stary format: wszystkie wpisy w jednym dokumencie. Po przeniesieniu tabela data jest pusta, a oryginał leży w backup.
  backup: defineTable({
    key: v.string(),
    data: v.any(),
    updated: v.number(),
  }).index("by_key", ["key"]),
  data: defineTable({
    key: v.string(),
    data: v.any(),
    updated: v.number(),
  }).index("by_key", ["key"]),
  sessions: defineTable({
    token: v.string(),
    key: v.string(),
    created: v.number(),
  })
    .index("by_token", ["token"])
    .index("by_key", ["key"]),
  // Lokalizacja: ostatnie położenie profilu (tylko gdy sam je udostępnia).
  locs: defineTable({
    key: v.string(),
    name: v.string(),
    lat: v.number(),
    lon: v.number(),
    acc: v.number(),
    at: v.number(),
    src: v.optional(v.string()),
  }).index("by_key", ["key"]),
  // from udostępnia swoje położenie profilowi to.
  shares: defineTable({
    from: v.string(),
    to: v.string(),
    created: v.number(),
  })
    .index("by_from", ["from"])
    .index("by_to", ["to"]),
  // Wspólne listy zakupów: lista + członkowie (profile, które ją widzą).
  lists: defineTable({
    owner: v.string(),
    name: v.string(),
    // pid/pk/cp: pozycja połączona z produktem z Cen (Kamil 2026-12-20); cp = konkretny model i najniższa cena dla wszystkich członków
    items: v.array(
      v.object({
        id: v.string(),
        t: v.string(),
        got: v.boolean(),
        created: v.number(),
        pid: v.optional(v.string()),
        pk: v.optional(v.string()),
        cp: v.optional(v.object({ n: v.string(), img: v.string(), s: v.string(), p: v.number(), d: v.optional(v.number()), u: v.string() })),
      }),
    ),
    updated: v.number(),
  }),
  listMembers: defineTable({
    lid: v.id("lists"),
    key: v.string(),
  })
    .index("by_key", ["key"])
    .index("by_lid", ["lid"]),
  // Zadania z godziną i daty w skrócie (JSON), tylko dla crona przypomnień (reminders.ts).
  reminders: defineTable({
    key: v.string(),
    json: v.string(),
  }).index("by_key", ["key"]),
  // Powiadomienia push: subskrypcje telefonów, wysłane przypomnienia, klucze VAPID (tylko serwer).
  pushSubs: defineTable({
    key: v.string(),
    endpoint: v.string(),
    p256dh: v.string(),
    auth: v.string(),
    created: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_endpoint", ["endpoint"]),
  pushSent: defineTable({
    key: v.string(),
    item: v.string(),
    at: v.number(),
  }).index("by_key_item", ["key", "item"]),
  config: defineTable({
    name: v.string(),
    value: v.string(),
  }).index("by_name", ["name"]),
  // Wysyłanie położenia w tle z aplikacji OwnTracks: tajny klucz w adresie.
  trackers: defineTable({
    key: v.string(),
    secret: v.string(),
    created: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_secret", ["secret"]),
});
