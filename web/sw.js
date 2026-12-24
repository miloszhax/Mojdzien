// Mój dzień: działanie bez internetu. Strona: najpierw sieć, w razie braku kopia.
const CACHE = "mojdzien-v158";
const SHELL = ["/", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/apple-touch-icon.png"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && (req.mode === "navigate" || SHELL.includes(url.pathname) || url.pathname === "/convex.js")) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req.mode === "navigate" ? "/" : req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req.mode === "navigate" ? "/" : req).then((r) => r || Response.error()))
  );
});

// Powiadomienia push (przypomnienia godzinę wcześniej).
self.addEventListener("push", (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch (err) {
    d = { title: "Mój dzień", body: e.data ? e.data.text() : "" };
  }
  e.waitUntil(
    self.registration.showNotification(d.title || "Mój dzień", {
      body: d.body || "",
      icon: "/icon-192.png",
      badge: "/badge-96.png",
      // duża grafika (np. okładka darmowej gry); Android ją pokazuje, iPhone pomija
      image: /^https:\/\//.test(String(d.image || "")) ? d.image : undefined,
      tag: d.tag || undefined,
      renotify: !!d.tag,
      vibrate: [80, 40, 80],
      data: { url: d.url || "/" },
    })
  );
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/", self.location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
      for (const c of cs) if (new URL(c.url).origin === self.location.origin && "focus" in c) return c.focus().then(() => c.navigate && c.navigate(url).catch(() => {}));
      return self.clients.openWindow(url);
    })
  );
});
