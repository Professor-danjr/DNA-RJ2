// Bump when this worker changes so the page can confirm WHICH worker is active.
const SW_VERSION = "sw7-img";
self.addEventListener("message", (e) => {
  if (e?.data?.type === "get-version") {
    const p = e.ports?.[0];
    if (p) p.postMessage({ swVersion: SW_VERSION });
  }
});
// Take over immediately on update — otherwise the old worker keeps showing
// notifications (without photo support) until all tabs are closed.
self.addEventListener("install", (e) => { self.skipWaiting(); });
self.addEventListener("activate", (e) => { e.waitUntil(self.clients.claim()); });
// Shows phone-bar notifications even when the site is closed.
// If the push payload carries an `image` (https URL, e.g. client's
// uploaded ticket photo), it is shown as the big notification picture.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch {}
  const opts = {
    body: d.body || "",
    icon: "./images/logo.png",
    badge: "./images/logo.png",
    tag: d.tag || "dna-rj2",
    renotify: true,
    data: { url: d.url || "/" },
  };
  if (d.image) opts.image = d.image;
  e.waitUntil(self.registration.showNotification(d.title || "DNA-RJ2 update", opts));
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
