/*
 * 行政区划图册 Service Worker
 * - 应用壳（首页、带哈希的 JS/CSS、图标）缓存后离线可打开；
 * - 数据分片网络优先，成功即写入缓存供离线回退，限制条数避免无限膨胀；
 * - 不预缓存任何省/县/乡镇/村数据，按需加载，控制内存与流量。
 */
const VERSION = "v1";
const SHELL_CACHE = `region-map-shell-${VERSION}`;
const DATA_CACHE = `region-map-data-${VERSION}`;
const SCOPE = new URL(self.registration.scope).pathname || "/";
const MAX_DATA_ENTRIES = 160;

const SHELL = [
  SCOPE,
  `${SCOPE}index.html`,
  `${SCOPE}manifest.webmanifest`,
  `${SCOPE}favicon.svg`,
  `${SCOPE}icons/icon-192.png`,
  `${SCOPE}icons/icon-512.png`,
  `${SCOPE}icons/icon-maskable-512.png`,
  `${SCOPE}icons/apple-touch-icon.png`,
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await Promise.allSettled(SHELL.map((url) => cache.add(new Request(url, { cache: "reload" }))));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith("region-map-") && k !== SHELL_CACHE && k !== DATA_CACHE)
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

const isDataFile = (url) => url.pathname.startsWith(`${SCOPE}data/`) && url.pathname.endsWith(".json.gz");
const isHashedAsset = (url) => url.pathname.startsWith(`${SCOPE}assets/`);

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE)) return;

  // 页面导航：网络优先，离线回退缓存的首页（?code= 深链也能离线打开壳）
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          if (res.ok) {
            const cache = await caches.open(SHELL_CACHE);
            await cache.put(SCOPE, res.clone());
          }
          return res;
        } catch {
          const cache = await caches.open(SHELL_CACHE);
          return (await cache.match(SCOPE)) || (await cache.match(`${SCOPE}index.html`)) || Response.error();
        }
      })(),
    );
    return;
  }

  // 数据分片：网络优先（正常情况下交给 HTTP 缓存），失败/离线回退，缓存条数封顶
  if (isDataFile(url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(DATA_CACHE);
        try {
          const res = await fetch(req);
          if (res.ok) {
            await cache.put(req, res.clone());
            const keys = await cache.keys();
            if (keys.length > MAX_DATA_ENTRIES) {
              await Promise.all(keys.slice(0, keys.length - MAX_DATA_ENTRIES).map((k) => cache.delete(k)));
            }
          }
          return res;
        } catch (err) {
          const hit = await cache.match(req);
          if (hit) return hit;
          throw err;
        }
      })(),
    );
    return;
  }

  // 带内容哈希的构建产物：缓存优先
  if (isHashedAsset(url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) await cache.put(req, res.clone());
        return res;
      })(),
    );
    return;
  }

  // 其他同源静态资源（favicon / manifest / icons 等）：缓存优先 + 后台更新
  const cachePromise = caches.open(SHELL_CACHE);
  const netPromise = fetch(req)
    .then(async (res) => {
      if (res.ok) await (await cachePromise).put(req, res.clone());
      return res;
    })
    .catch(() => null);
  event.waitUntil(netPromise.then(() => undefined, () => undefined));
  event.respondWith(
    (async () => {
      const cache = await cachePromise;
      const hit = await cache.match(req);
      if (hit) return hit;
      return (await netPromise) || Response.error();
    })(),
  );
});
