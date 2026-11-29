// 版を上げるときは、この番号だけ変える
const CACHE_NAME = "karada-v7";
const FILES = ["./", "./index.html", "./styles.css", "./core.js", "./app.js", "./manifest.webmanifest", "./icon.svg", "./icon-192.png", "./icon-512.png"];

// 全ファイルをサーバーから取り直す。1つでも失敗したら新版は使わず、今の版のまま
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" })))));
});

// 同じドメインの別アプリに触らないよう、karada- のキャッシュだけ片付ける
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("karada-") && key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "use-new-version") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const hit = request.mode === "navigate" ? await cache.match("./index.html") : await cache.match(request, { ignoreSearch: true });
      return hit || fetch(request);
    })
  );
});
