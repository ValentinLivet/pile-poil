// Pile Poil — Thème clair/sombre, onglets de la barre du bas, position de l'utilisateur.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

// ---------- Thème clair / sombre ----------
// Réglage "theme" dans localStorage : "auto" (suit le téléphone), "light" ou "dark".
// Le thème est appliqué via l'attribut data-theme de <html> (lu par style.css).

const THEME_BAR_COLORS = { light: "#2E4A62", dark: "#1B2836" }; // barre d'état du téléphone

function themePreference() {
  return localStorage.getItem("theme") || "light"; // clair par défaut
}

function applyTheme() {
  const pref = themePreference();
  const theme = pref === "dark" || (pref === "auto" && darkScheme.matches) ? "dark" : "light";
  const changed = document.documentElement.dataset.theme !== theme;
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = THEME_BAR_COLORS[theme];
  document.querySelectorAll("#theme-choice button").forEach((b) => {
    b.classList.toggle("active", b.dataset.themeChoice === pref);
    b.setAttribute("aria-pressed", b.dataset.themeChoice === pref ? "true" : "false");
  });
  // Le fond de carte a son propre style clair ou sombre
  if (changed && baseMap) baseMap.getMaplibreMap().setStyle(mapStyleUrl());
}

function setupTheme() {
  for (const button of document.querySelectorAll("#theme-choice button")) {
    button.addEventListener("click", () => {
      localStorage.setItem("theme", button.dataset.themeChoice);
      applyTheme();
    });
  }
  // En mode automatique, on suit le téléphone quand il change de mode
  darkScheme.addEventListener("change", () => { if (themePreference() === "auto") applyTheme(); });
  applyTheme();
}

function renderSettings() {
  renderTripSettings();
  $("set-motion").checked = motionEnabled;
  applyTheme(); // met à jour le bouton actif
}

// ---------- Onglets (barre du bas) ----------
// La carte reste toujours en fond ; les autres onglets sont des écrans posés par-dessus.

const VIEWS = { trip: "view-trip", stops: "view-stops", favs: "view-favs", settings: "view-settings", plan: "view-plan", schedule: "view-schedule", help: "view-help", fleet: "view-fleet" };

// Profondeur de chaque écran : sert à choisir le sens de la transition (vers la droite ou vers la gauche).
// Les onglets suivent la barre du bas ; un écran secondaire se place juste après l'onglet qui le contient.
const VIEW_DEPTH = { trip: 0, schedule: 0.5, plan: 0.5, map: 1, stops: 2, favs: 3, settings: 4, help: 4.5, fleet: 4.5 };
const VIEW_ANIM_MS = 280;
const VIEW_EASE = "cubic-bezier(.22, .8, .24, 1)";
let viewAnimations = [];

// Termine tout de suite les transitions en cours (sinon un appui rapide laisserait un écran à moitié visible)
function finishViewTransitions() {
  for (const anim of viewAnimations) anim.cancel();
  viewAnimations = [];
  for (const [key, id] of Object.entries(VIEWS)) {
    const el = $(id);
    el.style.zIndex = "";
    el.style.boxShadow = "";
    if (key !== state.view) el.hidden = true;
  }
}

// Glissement façon « pousser / revenir » : l'écran qui arrive glisse par-dessus, celui qui part recule un peu
// (comme sur un téléphone). La carte n'est pas un écran : l'autre glisse alors sur toute la largeur.
function animateViews(fromName, toName) {
  if (!fromName || fromName === toName || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const dir = VIEW_DEPTH[toName] > VIEW_DEPTH[fromName] ? 1 : -1; // 1 = on avance (arrive par la droite)
  const from = VIEWS[fromName] ? $(VIEWS[fromName]) : null;
  const to = VIEWS[toName] ? $(VIEWS[toName]) : null;
  const opts = { duration: VIEW_ANIM_MS, easing: VIEW_EASE, fill: "both" };
  const run = (el, frames) => { const a = el.animate(frames, opts); viewAnimations.push(a); return a; };
  const topEl = dir > 0 ? to : from; // l'écran du dessus est celui qui est « plus loin »
  const shadow = "0 0 28px rgba(0, 0, 0, .28)";
  if (from) { from.hidden = false; from.style.zIndex = dir > 0 ? "1499" : "1501"; }
  if (to) to.style.zIndex = dir > 0 ? "1501" : "1499";
  if (topEl) topEl.style.boxShadow = shadow;
  if (to) {
    run(to, dir > 0
      ? [{ transform: "translateX(100%)" }, { transform: "translateX(0)" }]
      : [{ transform: from ? "translateX(-25%)" : "translateX(-100%)" }, { transform: "translateX(0)" }]);
  }
  if (from) {
    run(from, dir > 0
      ? [{ transform: "translateX(0)" }, { transform: to ? "translateX(-25%)" : "translateX(-100%)" }]
      : [{ transform: "translateX(0)" }, { transform: "translateX(100%)" }]);
  }
  // Fin de transition : on range tout (l'ancien écran est caché). Si une autre navigation a commencé entre-temps,
  // les animations ont été annulées et rien n'est fait.
  const batch = viewAnimations.slice();
  Promise.all(batch.map((a) => a.finished)).then(() => {
    if (viewAnimations[0] === batch[0]) finishViewTransitions();
  }).catch(() => {});
}

function showView(name) {
  const previous = state.view;
  finishViewTransitions();
  state.view = name;
  for (const [key, id] of Object.entries(VIEWS)) $(id).hidden = key !== name;
  document.querySelectorAll(".tabbar button").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === name));
  if (name === "trip") renderTrip();
  if (name === "stops") renderStopSearch(); // affiche les arrêts favoris tant qu'on n'a rien tapé
  if (name === "favs") renderFavorites();
  if (name === "settings") renderSettings();
  if (name === "schedule") renderSchedule();
  if (name === "help") renderHelp();
  if (name === "fleet") renderFleet();
  // Écrans secondaires : l'onglet de la barre du bas qui les contient reste en surbrillance
  if (name === "help" || name === "fleet") document.querySelector('.tabbar button[data-view="settings"]')?.classList.add("active");
  if (name === "schedule") document.querySelector('.tabbar button[data-view="trip"]')?.classList.add("active");
  if (name === "map") map.invalidateSize();
  animateViews(previous, name);
}

// ---------- Glisser entre les écrans ----------
// Un balayage horizontal change d'onglet (Trajet, Carte, Arrêts, Favoris, Réglages), comme les écrans du tuto.
// Pas sur la carte (le doigt sert à la déplacer) ni dans un champ, un curseur, une fenêtre ou une zone qui défile
// sur la largeur (puces de lignes, etc.).
const SWIPE_MIN = 70;      // px parcourus au minimum
const SWIPE_MAX_TIME = 600; // ms au maximum

function swipeBlocked(target) {
  for (let el = target; el && el !== document.body; el = el.parentElement) {
    if (el.matches("input, textarea, select, button[role='slider'], dialog, [role='dialog'], .leaflet-container, .no-swipe")) return true;
    const overflowX = getComputedStyle(el).overflowX;
    if ((overflowX === "auto" || overflowX === "scroll") && el.scrollWidth > el.clientWidth + 2) return true;
  }
  return false;
}

function setupSwipe() {
  const order = [...document.querySelectorAll(".tabbar button")].map((b) => b.dataset.view);
  let start = null;
  document.addEventListener("touchstart", (event) => {
    const t = event.touches[0];
    start = event.touches.length === 1 && state.view !== "map" && !swipeBlocked(event.target)
      && !document.querySelector("dialog[open], .modal:not([hidden])")
      ? { x: t.clientX, y: t.clientY, at: Date.now() } : null;
  }, { passive: true });
  document.addEventListener("touchend", (event) => {
    if (!start) return;
    const t = event.changedTouches[0];
    const dx = t.clientX - start.x, dy = t.clientY - start.y;
    const quick = Date.now() - start.at < SWIPE_MAX_TIME;
    start = null;
    if (!quick || Math.abs(dx) < SWIPE_MIN || Math.abs(dy) > Math.abs(dx) * 0.6) return;
    const index = order.indexOf(state.view); // écrans secondaires (aide, itinéraire…) : pas de balayage
    if (index < 0) return;
    const next = order[index + (dx < 0 ? 1 : -1)];
    if (!next) return;
    showView(next); // la transition est gérée par showView
  }, { passive: true });
}

// ---------- Position de l'utilisateur ----------

let userMarker = null;
let userCircle = null;
let watchId = null;
let centerOnNextFix = false;

// silent = true au lancement : pas de message d'erreur si la position est refusée
function locateUser(silent = false) {
  if (!("geolocation" in navigator)) {
    if (!silent) alert("La géolocalisation n'est pas disponible sur cet appareil.");
    return;
  }
  centerOnNextFix = true;
  if (userMarker) map.setView(userMarker.getLatLng(), 16);
  if (watchId !== null) return; // suivi déjà actif
  $("btn-locate").classList.add("active");
  // watchPosition : le navigateur nous redonne la position à chaque déplacement
  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const latlng = [pos.coords.latitude, pos.coords.longitude];
      if (!userMarker) {
        userCircle = L.circle(latlng, { radius: pos.coords.accuracy, color: "#2a7de1",
          weight: 1, fillOpacity: 0.1, interactive: false }).addTo(map);
        userMarker = L.circleMarker(latlng, { radius: 8, color: "#fff", weight: 3,
          fillColor: "#2a7de1", fillOpacity: 1, interactive: false }).addTo(map);
      } else {
        userMarker.setLatLng(latlng);
        userCircle.setLatLng(latlng).setRadius(pos.coords.accuracy);
      }
      if (centerOnNextFix) {
        map.setView(latlng, 16);
        centerOnNextFix = false;
      }
      autoTripDirection(latlng);
      if (typeof autoAckDeparture === "function") autoAckDeparture(latlng);
    },
    (err) => {
      $("btn-locate").classList.remove("active");
      watchId = null;
      if (!silent) alert("Position indisponible : " + err.message);
    },
    { enableHighAccuracy: true, maximumAge: 10000 },
  );
}
