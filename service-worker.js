/* Family Returns service worker.
   - Keeps the app's own files so it opens with no signal (stores often have none).
   - Receives screenshots sent from Android's Share menu and hands them to the app.
   - Shows an alert when the Sheet says a return was added for this phone's person (see PhoneAlerts.gs). */
"use strict";

const APP_CACHE_NAME = "family-returns-app-v19";
const SHARED_PICTURE_CACHE_NAME = "family-returns-shared";
const APP_FILES = ["./", "index.html", "ui-spec/dist/standard.css", "ui-spec/dist/apps.css", "styles.css", "app.js", "qrcode.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/badge-96.png"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(APP_CACHE_NAME).then(cache => cache.addAll(APP_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(names => Promise.all(names.filter(name => name.startsWith("family-returns-app-") && name !== APP_CACHE_NAME).map(name => caches.delete(name))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const requestUrl = new URL(event.request.url);

  // A screenshot shared to Returns arrives here as a form post (see share_target in the manifest).
  if (event.request.method === "POST" && requestUrl.origin === self.location.origin && requestUrl.pathname.endsWith("/share-target")) {
    event.respondWith(receiveSharedPicture(event.request));
    return;
  }

  // The app's own files: try the network first so updates arrive, fall back to the saved copy offline.
  // "no-cache" asks the server every time, so a new page never runs with an old stylesheet or script
  // from the browser's short-term cache (GitHub Pages lets browsers keep files for 10 minutes).
  if (event.request.method === "GET" && requestUrl.origin === self.location.origin) {
    const freshRequest = event.request.mode === "navigate" ? event.request : new Request(event.request, { cache: "no-cache" });
    event.respondWith(
      fetch(freshRequest)
        .then(response => {
          const copy = response.clone();
          if (response.ok) caches.open(APP_CACHE_NAME).then(cache => cache.put(event.request, copy));
          return response;
        })
        .catch(() => caches.match(event.request, { ignoreSearch: true }).then(saved => saved || caches.match("index.html")))
    );
  }
  // Everything else (the Google Sheet, fonts) goes straight to the network.
});

async function receiveSharedPicture(request) {
  try {
    const formData = await request.formData();
    const picture = formData.get("image");
    if (picture && picture.size) {
      const cache = await caches.open(SHARED_PICTURE_CACHE_NAME);
      await cache.put("shared-image", new Response(picture, { headers: { "Content-Type": picture.type || "image/png" } }));
    }
  } catch (error) {
    /* open the app anyway; it simply won't find a picture */
  }
  return Response.redirect(new URL("./#add-shared", self.registration.scope).href, 303);
}

/* -------------------------------------------------------------------------
   Phone alerts
   The Sheet's poke carries no words. On a poke, ask the Sheet which returns this person was alerted about,
   and show the ones this phone hasn't shown yet. The app keeps the Sheet's address, key and this phone's
   name in the "alert-settings" cache entry, because a service worker can't read the app's localStorage.
   ------------------------------------------------------------------------- */
const ALERT_SETTINGS_ADDRESS = "alert-settings";
const SHOWN_ALERTS_ADDRESS = "shown-alerts";
const ALERT_ICON = "icons/icon-192.png";
const ALERT_BADGE = "icons/badge-96.png";

self.addEventListener("push", event => {
  event.waitUntil(showNewAlerts());
});

async function readCachedJson(address, fallback) {
  try {
    const cache = await caches.open(SHARED_PICTURE_CACHE_NAME);
    const saved = await cache.match(address);
    return saved ? await saved.json() : fallback;
  } catch (error) {
    return fallback;
  }
}

async function writeCachedJson(address, value) {
  const cache = await caches.open(SHARED_PICTURE_CACHE_NAME);
  await cache.put(address, new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } }));
}

async function showNewAlerts() {
  const settings = await readCachedJson(ALERT_SETTINGS_ADDRESS, null);
  let alerts = null;
  if (settings && settings.scriptUrl) {
    try {
      const subscription = await self.registration.pushManager.getSubscription();
      const response = await fetch(settings.scriptUrl, {
        method: "POST",
        body: JSON.stringify({ key: settings.householdKey, action: "recentAlerts", person: settings.person, pushAddress: subscription ? subscription.endpoint : "" }),
        redirect: "follow"
      });
      const result = await response.json();
      if (result.ok) alerts = result.alerts;
    } catch (error) {
      alerts = null;
    }
  }

  // Android insists that every poke shows something. If the Sheet couldn't be reached, say so plainly.
  if (!alerts) {
    return self.registration.showNotification("Family Returns", {
      body: "A return was just added for you. Tap to see it.", icon: ALERT_ICON, badge: ALERT_BADGE, tag: "family-returns-new", data: { returnId: "" }
    });
  }

  const shownKeys = await readCachedJson(SHOWN_ALERTS_ADDRESS, []);
  const alertKey = alert => (alert.returnId || "test") + "@" + alert.sentAt;
  const freshAlerts = alerts.filter(alert => shownKeys.indexOf(alertKey(alert)) < 0);
  if (!freshAlerts.length) {
    return self.registration.showNotification("Family Returns", {
      body: "Your list changed. Tap to see it.", icon: ALERT_ICON, badge: ALERT_BADGE, tag: "family-returns-new", data: { returnId: "" }
    });
  }
  // Oldest first, so the newest ends up on top. At most five, in case the phone was off for a while.
  for (const alert of freshAlerts.slice(0, 5).reverse()) {
    await self.registration.showNotification(alertTitle(alert), {
      body: alertBody(alert, settings.person), icon: ALERT_ICON, badge: ALERT_BADGE,
      tag: "family-returns-" + alertKey(alert), data: { returnId: alert.returnId || "" }
    });
  }
  await writeCachedJson(SHOWN_ALERTS_ADDRESS, shownKeys.concat(freshAlerts.map(alertKey)).slice(-100));
}

function alertTitle(alert) {
  if (alert.isTest) return "Alerts are on";
  return (alert.isSurprise ? "New surprise return: " : "New return: ") + (alert.itemName || "an item");
}

function alertBody(alert, person) {
  if (alert.isTest) return "This phone will get an alert like this when a return is added for " + (person || "you") + ".";
  const parts = [];
  if (alert.storeName) parts.push(alert.storeName);
  if (alert.dropOffPlace) parts.push("drop off at " + alert.dropOffPlace);
  if (alert.deadlineDate) parts.push("by " + shortDate(alert.deadlineDate));
  let body = parts.join(", ");
  if (body) body = body.charAt(0).toUpperCase() + body.slice(1) + ".";
  if (alert.addedBy) body += (body ? " " : "") + alert.addedBy + " added it.";
  return body || "Tap to see it.";
}

/** "2026-12-12" becomes "Sat, Dec 12". */
function shortDate(dateText) {
  const [year, month, day] = String(dateText).split("-").map(Number);
  if (!year || !month || !day) return dateText;
  return new Date(year, month - 1, day).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

// Tapping an alert opens the app (or brings it forward) on that return.
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const returnId = event.notification.data && event.notification.data.returnId;
  const target = new URL("./" + (returnId ? "#return=" + encodeURIComponent(returnId) : ""), self.registration.scope).href;
  event.waitUntil((async () => {
    const openWindows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const appWindow = openWindows.find(client => client.url.startsWith(self.registration.scope));
    if (appWindow) {
      // The app is already open: ask it to show the return, rather than reloading it.
      if (returnId) appWindow.postMessage({ openReturn: returnId });
      return appWindow.focus();
    }
    return self.clients.openWindow(target);
  })());
});
