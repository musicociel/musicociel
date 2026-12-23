/// <reference lib="webworker" />

import { version } from "$app/env";
import { assets, immutable, prerendered } from "$app/manifest";
import { resolve } from "$app/paths";

const cacheName = `musicociel-${version}`;
const shell = [
  ...new Set([
    ...immutable.map(({ path }) => path),
    ...assets.map(({ path }) => resolve(path)),
    ...prerendered.map(({ path }) => path),
    resolve("/"),
    resolve("index.html"),
  ]),
];
const apiPath = new URL(resolve("api/"), self.location.origin).pathname;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(shell)));
  void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("musicociel-") && key !== cacheName)
            .map((key) => caches.delete(key)),
        ),
      ),
  );
  void self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (
    request.method !== "GET" ||
    new URL(request.url).origin !== self.location.origin ||
    new URL(request.url).pathname.startsWith(apiPath)
  )
    return;
  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ??
        fetch(request).catch(async () => {
          if (request.mode !== "navigate") throw new Error("Offline");
          return (
            (await caches.match(resolve("index.html"))) ??
            new Response("Offline", { status: 503 })
          );
        }),
    ),
  );
});
