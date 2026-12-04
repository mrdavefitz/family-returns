/* Family Returns service worker.
   - Keeps the app's own files so it opens with no signal (stores often have none).
   - Receives screenshots sent from Android's Share menu and hands them to the app. */
"use strict";

const APP_CACHE_NAME = "family-returns-app-v9";
const SHARED_PICTURE_CACHE_NAME = "family-returns-shared";
const APP_FILES = ["./", "index.html", "styles.css", "app.js", "qrcode.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png"];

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
  if (event.request.method === "GET" && requestUrl.origin === self.location.origin) {
    event.respondWith(
      fetch(event.request)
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
