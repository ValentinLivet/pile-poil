// Service worker : un petit programme que le navigateur garde en arrière-plan.
// Il intercepte les téléchargements de l'appli pour la faire marcher sans réseau
// (carte des lignes, arrêts et horaires théoriques ; pas le fond de carte ni le temps réel).

// À augmenter quand on change la liste APP_SHELL ou la stratégie ci-dessous
const CACHE = "pile-poil-v25";
const PUSH_CONFIG = "pile-poil-push"; // adresse du serveur d'alertes + identifiant (écrit par js/09d-alerts.js)

// Fichiers indispensables, téléchargés dès l'installation
const APP_SHELL = [
  "./",
  "index.html",
  "manifest.webmanifest?v=5",
  "icons/icon-192.png",
  "icons/badge-96.png",
  "icons/blank-96.png",
  "icons/logo.svg",
  "data/routes.json",
  "data/stops.json",
  "data/calendar.json",
  "data/meta.json",
  "data/fleet.json",
  "data/map-light.json",
  "data/map-dark.json",
  // Bibliothèques de carte, hébergées avec l'appli (version dans le nom du dossier)
  "vendor/leaflet-1.9.4/leaflet.css",
  "vendor/leaflet-1.9.4/leaflet.js",
  "vendor/maplibre-gl-5.24.1/maplibre-gl.css",
  "vendor/maplibre-gl-5.24.1/maplibre-gl.js",
  "vendor/maplibre-gl-leaflet-0.1.4/leaflet-maplibre-gl.js",
];

// Fichiers de l'appli cités dans index.html avec leur version (js/…?v=N, style.css?v=N) :
// lus directement dans la page, pour ne pas avoir à tenir une deuxième liste ici.
async function versionedFiles() {
  const html = await (await fetch("index.html", { cache: "reload" })).text();
  return [...html.matchAll(/(?:src|href)="([^":]+\?v=\d+)"/g)].map((m) => m[1]);
}

self.addEventListener("install", (event) => {
  // cache: "reload" : on prend les fichiers sur le serveur, pas dans le cache du navigateur
  // (sinon on pouvait mettre en mémoire une ancienne version, ex. l'ancien nom dans le manifeste)
  event.waitUntil(caches.open(CACHE).then(async (cache) => {
    const files = [...new Set([...APP_SHELL, ...(await versionedFiles())])];
    // Les bibliothèques (vendor/) ne changent jamais sous le même nom : on les reprend du cache précédent
    // au lieu de les retélécharger (maplibre pèse lourd), ce qui accélère la mise à jour
    await Promise.all(files.map(async (url) => {
      const old = url.startsWith("vendor/") ? await caches.match(url) : null;
      if (old) return cache.put(url, old);
      const res = await fetch(new Request(url, { cache: "reload" }));
      if (!res.ok) throw new Error(url + " : " + res.status);
      return cache.put(url, res);
    }));
  }));
  self.skipWaiting(); // la nouvelle version prend la main sans attendre
});

// Un fichier versionné (?v=N) remplace ses anciennes versions dans le cache (sinon elles s'accumulent)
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

  // Données en direct (bus, vélos, autopartage) et fond de carte : toujours le réseau, jamais de cache.
  // Seuls nos propres fichiers (appli, données, bibliothèques de carte) passent par le cache.
  if (url.origin !== self.location.origin) return;

  // Page principale : réseau d'abord (pour avoir les mises à jour), cache si hors ligne
  if (request.mode === "navigate") {
    event.respondWith(
      // cache: "no-cache" : on redemande toujours au serveur si la page a changé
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

  // Le reste (JS, CSS, icônes, données) : réponse immédiate depuis le cache,
  // et mise à jour du cache en arrière-plan ("stale-while-revalidate")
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
    await Promise.all(list.map((a) => {
      // Alertes de départ : « -l2 » = presse-toi, « -l3 » = cours (vibrations plus fortes) ; bouton « Je pars »
      // qui annule les rappels suivants. Les autres alertes (test, changement…) restent simples.
      const leaving = /^(go|back)-/.test(a.tag || "");
      const level = /-l([23])$/.exec(a.tag || "");
      const vibrate = level ? (level[1] === "3" ? [500, 150, 500, 150, 500, 150, 500] : [300, 120, 300]) : [200];
      return self.registration.showNotification(a.title, {
        body: a.body, tag: a.tag, renotify: true, icon: "icons/blank-96.png", badge: "icons/badge-96.png",
        timestamp: a.at || Date.now(), data: { url: "./?view=trip", tag: a.tag }, vibrate,
        requireInteraction: Boolean(level),
        actions: leaving ? [{ action: "left", title: "Je pars" }] : [],
      });
    }));
  })());
});

// Toucher la notification : ouvre l'appli sur l'écran Trajet (ou la ramène au premier plan)
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // « Je pars » : le serveur supprime les rappels pressants qui n'ont pas encore été envoyés
  if (event.action === "left") {
    event.waitUntil((async () => {
      try {
        const config = await (await caches.open(PUSH_CONFIG)).match("push-config");
        const { api, id, token } = await config.json();
        await fetch(`${api}/ack`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, token }),
        });
      } catch { /* hors ligne : les rappels partiront, sans gravité */ }
    })());
    return;
  }
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) { await client.focus(); if ("navigate" in client) client.navigate(event.notification.data.url); return; }
    }
    await self.clients.openWindow(event.notification.data.url);
  })());
});
