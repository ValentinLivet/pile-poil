// Pile Poil — Démarrage de l'appli, service worker, installation. Chargé en dernier.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

// ---------- Démarrage ----------

async function loadJson(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path} : ${response.status}`);
  return response.json();
}

async function init() {
  setStatus("Chargement…");
  const [routes, stops, calendar, meta] = await Promise.all([
    loadJson("data/routes.json"),
    loadJson("data/stops.json"),
    loadJson("data/calendar.json"),
    loadJson("data/meta.json"),
  ]);
  state.routes = routes;
  state.routesById = Object.fromEntries(routes.map((r) => [r.id, r]));
  state.stops = stops;
  state.calendar = calendar;
  // Nom de l'arrêt de chaque quai (sert à reconnaître la destination d'un bus)
  state.quayNames = {};
  for (const stop of stops) for (const q of stop.quays) state.quayNames[q.id] = stop.name;

  // Lignes affichées au démarrage : les favorites s'il y en a, sinon toutes les urbaines
  const favoriteLines = routes.filter((r) => isFavorite("lines", r.id));
  for (const route of favoriteLines.length ? favoriteLines : routes) {
    if (favoriteLines.length || routeCategory(route) === "urbain") setRouteVisible(route.id, true);
  }
  renderLineList();
  renderStops();

  // Avertit si le fichier GTFS est périmé
  const today = gtfsDate(new Date());
  state.gtfsExpired = today > meta.end;
  const ymd = (s) => `${s.slice(6, 8)}/${s.slice(4, 6)}/${s.slice(0, 4)}`;
  // Jours restants avant la fin de validité (la tâche GitHub hebdomadaire propose la mise à jour)
  const endDate = new Date(+meta.end.slice(0, 4), +meta.end.slice(4, 6) - 1, +meta.end.slice(6, 8));
  const daysLeft = Math.ceil((endDate - new Date()) / 86400000);
  const expiresSoon = !state.gtfsExpired && daysLeft <= 21;
  $("gtfs-validity").textContent = state.gtfsExpired
    ? `Périmés depuis le ${ymd(meta.end)} : mise à jour nécessaire`
    : expiresSoon ? `Valables jusqu'au ${ymd(meta.end)} : plus que ${daysLeft} jour${daysLeft > 1 ? "s" : ""}`
    : `Valables du ${ymd(meta.start)} au ${ymd(meta.end)}`;
  if (state.gtfsExpired || expiresSoon) {
    $("gtfs-warning").hidden = false;
    $("gtfs-warning").textContent = state.gtfsExpired
      ? "⚠ Les horaires de l'appli sont périmés : les heures théoriques peuvent être fausses."
      : `⚠ Les horaires de l'appli expirent le ${ymd(meta.end)}. Une mise à jour sera proposée dès qu'Optymo publiera les nouveaux.`;
  }
  // Version de l'appli : affichée dans les Réglages, utile pour signaler un problème
  $("app-version").textContent = appVersionText();
  setupOwnerMode(); // réglage caché (7 appuis sur la version) : voir 09d-alerts.js
  setStatus("Recherche des bus…"); // l'API Optymo peut mettre plusieurs secondes à répondre
  if (!document.hidden) startRealtime();
  setupCredits();
  setupTheme();
  $("set-motion").addEventListener("change", (e) => setMotionEnabled(e.target.checked));
  // Ancienne mesure de fiabilité dans le téléphone (remplacée par le collecteur Cloudflare) : on libère la place
  try { localStorage.removeItem("predictionLog"); } catch { /* rien */ }
  setupSharing();
  setupTrip();
  setupPlanner();
  setupSchedule();
  setupIcs();
  setupOnboarding();
  setupBackup();
  setupAlerts();
  setupFleet();
  loadFleet();
  $("btn-open-plan").addEventListener("click", () => openPlanner());

  // Barre d'onglets + barre de recherche de la carte (ouvre l'onglet Arrêts)
  for (const button of document.querySelectorAll(".tabbar button")) {
    // Un nouvel appui sur l'onglet déjà ouvert referme l'écran (retour à la carte)
    button.addEventListener("click", () => {
      const name = button.dataset.view;
      showView(name === state.view && name !== "map" ? "map" : name);
    });
  }
  setupSwipe();
  $("map-search").addEventListener("click", () => {
    showView("stops");
    $("search").focus();
  });
  // L'appli s'ouvre sur la carte, centrée sur l'utilisateur
  // Raccourci "Mon trajet" de l'icône (appui long) : ouvre directement l'écran trajet
  const startView = new URLSearchParams(location.search).get("view");
  showView(startView === "trip" ? "trip" : "map");
  locateUser(true);

  // Événements
  $("btn-close-sheet").addEventListener("click", closeSheet);
  setupSheetDrag();
  setupTraffic();
  $("btn-fav-stop").addEventListener("click", () => {
    if (!state.currentStop) return;
    toggleFavorite("stops", state.currentStop.id);
    renderStopStar();
  });
  $("btn-locate").addEventListener("click", () => locateUser());
  $("search").addEventListener("input", renderStopSearch);
  for (const b of document.querySelectorAll("#stops-tabs button")) b.addEventListener("click", () => setStopsTab(b.dataset.tab));
  // Tri des lignes : un appui bascule entre numéro (1-9) et nom (A-Z)
  $("sort").addEventListener("click", () => {
    state.sort = state.sort === "name" ? "number" : "name";
    $("sort").querySelector("span").textContent = state.sort === "name" ? "A-Z" : "1-9";
    $("sort").setAttribute("aria-label", state.sort === "name" ? "Trier les lignes par numéro" : "Trier les lignes par nom");
    renderLineList();
  });
  // Partager l'application : menu de partage du téléphone, sinon copie du lien
  $("btn-share-app").addEventListener("click", async () => {
    const url = "https://valentinlivet.github.io/pile-poil/";
    const data = { title: "Pile Poil", text: "Pile Poil : les bus Optymo de Belfort en temps réel, et l'heure pour partir pile à l'heure.", url };
    if (navigator.share) {
      try { await navigator.share(data); } catch { /* partage annulé */ }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      alert("Lien copié ! Colle-le dans un message pour partager l'appli.");
    } catch {
      prompt("Copie ce lien pour partager l'appli :", url);
    }
  });
  for (const tab of document.querySelectorAll("#category-tabs button")) {
    tab.addEventListener("click", () => {
      state.category = tab.dataset.cat;
      document.querySelectorAll("#category-tabs button").forEach((b) =>
        b.classList.toggle("active", b === tab));
      renderLineList();
    });
  }
  $("btn-more").addEventListener("click", () => {
    state.shownCount += DEPARTURES_PAGE;
    renderDepartures();
  });
  // Rafraîchit les "dans X min" toutes les 30 s
  setInterval(() => {
    if (state.currentStop) {
      state.currentDepartures = state.currentDepartures.filter((d) => d.time > Date.now() - 30 * 60000);
      renderDepartures();
    }
  }, 30000);
}

// ---------- Installation (PWA) ----------

// Enregistre le service worker (sw.js) : permet l'installation et le mode hors ligne
if ("serviceWorker" in navigator) {
  // Une page déjà pilotée par un service worker qui change de pilote = une nouvelle version vient d'être installée :
  // on le dit (la page ouverte tourne encore avec les anciens fichiers jusqu'au rechargement)
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadController) showUpdateBanner(); });
  navigator.serviceWorker.register("sw.js").then((registration) => {
    // Dès que le navigateur commence à télécharger la nouvelle version, on le dit (avant, le bandeau n'arrivait
    // qu'à la fin du téléchargement, parfois plusieurs secondes après l'ouverture)
    registration.addEventListener("updatefound", () => { if (hadController) showUpdateBanner(false); });
    if (registration.installing && hadController) showUpdateBanner(false);
    // Cherche une nouvelle version quand on revient sur l'appli (sinon le navigateur ne regarde que de temps en temps)
    document.addEventListener("visibilitychange", () => { if (!document.hidden) registration.update().catch(() => {}); });
  }).catch((err) => console.warn("Service worker :", err));
}

// ready = false : téléchargement en cours (pas encore de bouton) ; true : prête, on peut recharger
function showUpdateBanner(ready = true) {
  const existing = $("update-banner");
  if (existing) {
    if (ready) {
      existing.querySelector("span").textContent = "Nouvelle version disponible";
      $("update-reload").hidden = false;
    }
    return;
  }
  const banner = document.createElement("div");
  banner.id = "update-banner";
  banner.setAttribute("role", "status");
  banner.innerHTML = `<span>${ready ? "Nouvelle version disponible" : "Mise à jour en cours…"}</span>
    <button type="button" id="update-reload"${ready ? "" : " hidden"}>Recharger</button>
    <button type="button" id="update-later" aria-label="Plus tard">×</button>`;
  document.body.appendChild(banner);
  $("update-reload").addEventListener("click", () => location.reload());
  $("update-later").addEventListener("click", () => banner.remove());
}

// Installation de l'appli (bouton des Réglages, tuto, Bien démarrer) : voir 09f-onboarding.js
$("btn-install").addEventListener("click", installApp);

// Prévient quand on est hors ligne (le temps réel et le fond de carte ne marchent plus)
window.addEventListener("offline", () => setStatus("Hors ligne · horaires théoriques"));
window.addEventListener("online", () => refreshRealtime());

init().catch((err) => {
  setStatus("Erreur de chargement");
  console.error(err);
  // Écran clair avec un bouton pour réessayer (sinon l'appli resterait vide, sans explication)
  if (!navigator.onLine) $("load-error-text").textContent = "Pas de connexion internet : la première ouverture en a besoin. "
    + "Ensuite, les horaires marchent aussi hors ligne.";
  $("load-error").hidden = false;
});
$("btn-load-retry").addEventListener("click", () => location.reload());
