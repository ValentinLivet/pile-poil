// Service worker : un petit programme que le navigateur garde en arriÃ¨re-plan.
// Il intercepte les tÃ©lÃ©chargements de l'appli pour la faire marcher sans rÃ©seau
// (carte des lignes, arrÃªts et horaires thÃ©oriques ; pas le fond de carte ni le temps rÃ©el).

// Ã€ augmenter quand on change la liste APP_SHELL ou la stratÃ©gie ci-dessous
const CACHE = "bus-belfort-v10";
const PUSH_CONFIG = "pile-poil-push"; // adresse du serveur d'alertes + identifiant (écrit par js/09d-alerts.js)

// Fichiers indispensables, tÃ©lÃ©chargÃ©s dÃ¨s l'installation
const APP_SHELL = [
  "./",
  "index.html",
  "manifest.webmanifest?v=3",
  "icons/icon-192.png",
  "icons/logo.svg",
  "data/routes.json",
  "data/stops.json",
  "data/calendar.json",
  "data/meta.json",
  "data/departures/00000.json", // arrêt de la maison
  "data/departures/00000.json", // arrêt du travail
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css",
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
  "data/map-light.json",
  "data/map-dark.json",
  "https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.css",
  "https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.js",
  "https://unpkg.com/@maplibre/maplibre-gl-leaflet@0.1.4/leaflet-maplibre-gl.js",
];

// Fichiers de l'appli citÃ©s dans index.html avec leur version (js/â€¦?v=N, style.css?v=N) :
// lus directement dans la page, pour ne pas avoir Ã  tenir une deuxiÃ¨me liste ici.
async function versionedFiles() {
  const html = await (await fetch("index.html", { cache: "reload" })).text();
  return [...html.matchAll(/(?:src|href)="([^":]+\?v=\d+)"/g)].map((m) => m[1]);
}

self.addEventListener("install", (event) => {
  // cache: "reload" : on prend les fichiers sur le serveur, pas dans le cache du navigateur
  // (sinon on pouvait mettre en mÃ©moire une ancienne version, ex. l'ancien nom dans le manifeste)
  event.waitUntil(caches.open(CACHE).then(async (cache) => {
    const files = [...new Set([...APP_SHELL, ...(await versionedFiles())])];
    await cache.addAll(files.map((url) => new Request(url, { cache: "reload" })));
  }));
  self.skipWaiting(); // la nouvelle version prend la main sans attendre
});

// Un fichier versionnÃ© (?v=N) remplace ses anciennes versions dans le cache (sinon elles s'accumulent)
async function dropOldVersions(cache, url) {
  if (!url.searchParams.has("v")) return;
  for (const old of await cache.keys()) {
    const oldUrl = new URL(old.url);
    if (oldUrl.pathname === url.pathname && oldUrl.search !== url.search) await cache.delete(old);
  }
}

self.addEventListener("activate", (event) => {
  // Supprime les caches des anciennes versions
  event.waitUntil(
    caches.keys()
      // (sauf la configuration des alertes, qui n'est pas un cache de fichiers)
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== PUSH_CONFIG).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  // DonnÃ©es en direct (bus, vÃ©los, autopartage) et fond de carte : toujours le rÃ©seau, jamais de cache.
  // Seuls nos propres fichiers et la bibliothÃ¨que Leaflet (unpkg) passent par le cache.
  if (url.origin !== self.location.origin && url.hostname !== "unpkg.com") return;

  // Page principale : rÃ©seau d'abord (pour avoir les mises Ã  jour), cache si hors ligne
  if (request.mode === "navigate") {
    event.respondWith(
      // cache: "no-cache" : on redemande toujours au serveur si la page a changÃ©
      fetch(request, { cache: "no-cache" })
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put("index.html", copy));
          return response;
        })
        .catch(() => caches.match("index.html")),
    );
    return;
  }

  // Le reste (JS, CSS, icÃ´nes, donnÃ©es) : rÃ©ponse immÃ©diate depuis le cache,
  // et mise Ã  jour du cache en arriÃ¨re-plan ("stale-while-revalidate")
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            cache.put(request, response.clone());
            if (url.origin === self.location.origin) dropOldVersions(cache, url);
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});

// ---------- Alertes « pars maintenant » ----------
// Le serveur d'alertes envoie un push SANS contenu (rien à chiffrer, le service de push ne voit rien) :
// on va chercher ici le texte des alertes arrivées à l'heure, puis on les affiche.
self.addEventListener("push", (event) => {
  event.waitUntil((async () => {
    let list = [];
    try {
      const config = await (await caches.open(PUSH_CONFIG)).match("push-config");
      const { api, id, token } = await config.json();
      const response = await fetch(`${api}/pending`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, token }),
      });
      list = (await response.json()).alerts || [];
    } catch { /* réseau indisponible : message générique ci-dessous */ }
    if (!list.length) {
      list = [{ title: "Pile Poil", body: "C'est bientôt l'heure de partir : ouvre l'appli pour voir ton bus.", tag: "pile-poil" }];
    }
    await Promise.all(list.map((a) => self.registration.showNotification(a.title, {
      body: a.body, tag: a.tag, renotify: true, icon: "icons/icon-192.png", badge: "icons/icon-192.png",
      timestamp: a.at || Date.now(), data: { url: "./?view=trip" },
    })));
  })());
});

// Toucher la notification : ouvre l'appli sur l'écran Trajet (ou la ramène au premier plan)
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) { await client.focus(); if ("navigate" in client) client.navigate(event.notification.data.url); return; }
    }
    await self.clients.openWindow(event.notification.data.url);
  })());
});
