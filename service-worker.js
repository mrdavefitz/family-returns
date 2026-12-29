/* Family Returns service worker.
   - Keeps the app's own files so it opens with no signal (stores often have none).
   - Receives screenshots sent from Android's Share menu and hands them to the app.
   - Shows an alert when the Sheet says a return was added for this phone's person (see PhoneAlerts.gs). */
"use strict";

const APP_VERSION = "33";   // the same number as ?v= in index.html
const APP_CACHE_NAME = "family-returns-app-v" + APP_VERSION;
const SHARED_PICTURE_CACHE_NAME = "family-returns-shared";
const VERSIONED_FILES = ["ui-spec/dist/standard.css", "ui-spec/dist/apps.css", "styles.css", "qrcode.js", "app.js"].map(file => file + "?v=" + APP_VERSION);
const APP_FILES = ["./", ...VERSIONED_FILES, "manifest.webmanifest", "icons/box-192.png", "icons/box-512.png", "icons/box-badge-96.png"];
/** Weak signal can hang for a minute. After this long the copy on the phone opens. */
const WAIT_FOR_PAGE_MILLISECONDS = 3000;
const WAIT_FOR_FONTS_MILLISECONDS = 1500;
const WAIT_FOR_FILE_MILLISECONDS = 15000;
const FONT_CACHE_NAME = "family-returns-fonts";

self.addEventListener("install", event => {
  // "reload" goes past the browser's short-term cache: GitHub Pages lets browsers keep files for 10 minutes.
  event.waitUntil(caches.open(APP_CACHE_NAME).then(cache => cache.addAll(APP_FILES.map(file => new Request(file, { cache: "reload" })))).then(() => self.skipWaiting()));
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

  if (event.request.method === "GET" && /^fonts\.(googleapis|gstatic)\.com$/.test(requestUrl.hostname)) { event.respondWith(answerFont(event)); return; }
  if (event.request.method !== "GET" || requestUrl.origin !== self.location.origin) return;   // the Google Sheet goes straight to the network
  event.respondWith(event.request.mode === "navigate" ? answerPage(event.request) : answerFile(event.request));
});

function nothingAfter(milliseconds) { return new Promise(resolve => setTimeout(resolve, milliseconds, null)); }

/**
 * The browser shows nothing until the list of fonts has come, so that must never wait for weak signal. The copy on the
 * phone is used at once and renewed behind the scenes; without one the app soon opens in the phone's own font.
 */
async function answerFont(event) {
  const { url } = event.request;
  const isList = new URL(url).hostname === "fonts.googleapis.com";
  const cache = await caches.open(FONT_CACHE_NAME);
  const saved = await cache.match(url);
  // A font file never changes under the same address.
  if (saved && !isList) return saved;
  const fresh = fetch(url).then(async response => {
    if (response.ok) await cache.put(url, response.clone()).catch(() => { /* the phone is full: it still shows */ });
    return response;
  }).catch(() => null);
  event.waitUntil(fresh);
  if (saved) return saved;
  const response = await (isList ? Promise.race([fresh, nothingAfter(WAIT_FOR_FONTS_MILLISECONDS)]) : fresh);
  return response || (isList ? new Response("", { headers: { "Content-Type": "text/css" } }) : Response.error());
}

/** The page itself: the newest one when it comes quickly, otherwise the one on the phone. */
async function answerPage(request) {
  const saved = await caches.match("./");
  const fresh = fetch(request, { cache: "no-cache" }).catch(() => null);
  const response = await (saved ? Promise.race([fresh, nothingAfter(WAIT_FOR_PAGE_MILLISECONDS)]) : fresh);
  return response && response.ok ? response : saved || response || Response.error();
}

/**
 * Its files carry the version in their address, so the copy on the phone is always the right one and opens at once.
 * A page that is newer than this copy asks for addresses that aren't here yet, and those come from the network.
 */
async function answerFile(request) {
  const saved = await caches.match(request);
  if (saved) return saved;
  const older = await caches.match(request, { ignoreSearch: true });
  const fresh = fetch(request, { cache: "no-cache" }).catch(() => null);
  return (await (older ? Promise.race([fresh, nothingAfter(WAIT_FOR_FILE_MILLISECONDS)]) : fresh)) || older || Response.error();
}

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
const ALERT_ICON = "icons/box-192.png";
const ALERT_BADGE = "icons/box-badge-96.png";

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
  if (alert.isCharged) return "The store charged you for " + (alert.itemName || "an item");
  if (alert.isTurnedDown) return "The store turned down " + (alert.itemName || "a return");
  if (alert.isWarning) return "The store hasn't got this back: " + (alert.itemName || "an item");
  return (alert.isSurprise ? "New surprise return: " : "New return: ") + (alert.itemName || "an item");
}

function alertBody(alert, person) {
  if (alert.isTest) return "This phone will get an alert like this when a return is added for " + (person || "you") + ".";
  if (alert.isCharged) return "It says it never got it back. If you handed it over, ask for the money back with your receipt.";
  if (alert.isTurnedDown) return "No money is coming for it. Ask the store why, and what happens to the item.";
  if (alert.isWarning) return "It will charge you" + (alert.deadlineDate ? " after " + shortDate(alert.deadlineDate) : "") + ". Send it back, or show the store your receipt.";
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
