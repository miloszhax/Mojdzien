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
});
