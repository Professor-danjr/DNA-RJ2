// DNA-RJ2 push service worker (ships as src/sw.js, scope /src/).
// Shows phone-bar notifications even when the site is closed.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch {}
  e.waitUntil(self.registration.showNotification(d.title || "DNA-RJ2 update", {
    body: d.body || "",
    icon: "./images/logo.png",
    badge: "./images/logo.png",
    tag: d.tag || "dna-rj2",
    renotify: true,
    data: { url: d.url || "/" },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/";
  e.waitUntil((async () => {
    try {
      const wins = await clients.matchAll({ type: "window", includeUncontrolled: true });
      if (wins.length) { try { await wins[0].focus(); } catch {} return; }
      await clients.openWindow(url);
    } catch {}
  })());
});
