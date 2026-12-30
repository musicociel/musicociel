/// <reference lib="webworker" />

import { version } from "$app/env";
import { assets, immutable, prerendered } from "$app/manifest";

const cacheName = `musicociel-${version}`;
const appBase = new URL(".", self.location.href).pathname;
const indexPath = new URL("index.html", self.location.href).pathname;
const apiPath = new URL("api/", self.location.href).pathname;
const assetPath = (path: string) =>
  new URL(path.replace(/^\/+/, ""), self.location.href).pathname;
const shell = [
  ...new Set([
    ...immutable
      .map(({ path }) => path)
      .filter((path) => !path.toLowerCase().endsWith(".sf2"))
      .map((path) => assetPath(path)),
    ...assets.map(({ path }) => assetPath(path)),
    ...prerendered.map(({ path }) => assetPath(path)),
    appBase,
    indexPath,
  ]),
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(cacheName).then((cache) => cache.addAll(shell)),
      self.skipWaiting(),
    ]),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter(
                (key) => key.startsWith("musicociel-") && key !== cacheName,
              )
              .map((key) => caches.delete(key)),
          ),
        ),
      self.clients.claim(),
    ]),
  );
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
            (await caches.match(indexPath)) ??
            new Response("Offline", { status: 503 })
          );
        }),
    ),
  );
});
