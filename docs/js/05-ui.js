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
const VIEW_SHADOW = "0 0 28px rgba(0, 0, 0, .28)";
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
    el.style.transform = "";
    if (key !== state.view) el.hidden = true;
  }
}

// Glissement façon « pousser / revenir » : l'écran qui arrive glisse par-dessus, celui qui part recule un peu
// (comme sur un téléphone). La carte n'est pas un écran : l'autre glisse alors sur toute la largeur.
// startT (0 à 1) : part déjà parcourue avec le doigt ; l'animation reprend à cet endroit.
function animateViews(fromName, toName, startT = 0) {
  if (!fromName || fromName === toName || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const dir = VIEW_DEPTH[toName] > VIEW_DEPTH[fromName] ? 1 : -1; // 1 = on avance (arrive par la droite)
  const from = VIEWS[fromName] ? $(VIEWS[fromName]) : null;
  const to = VIEWS[toName] ? $(VIEWS[toName]) : null;
  const t = Math.min(Math.max(startT, 0), 0.98);
  const opts = { duration: Math.max(120, VIEW_ANIM_MS * (1 - t)), easing: t > 0 ? "cubic-bezier(.2, .9, .3, 1)" : VIEW_EASE, fill: "both" };
  const run = (el, frames) => { const a = el.animate(frames, opts); viewAnimations.push(a); return a; };
  const topEl = dir > 0 ? to : from; // l'écran du dessus est celui qui est « plus loin »
  if (from) { from.hidden = false; from.style.zIndex = dir > 0 ? "1499" : "1501"; }
  if (to) to.style.zIndex = dir > 0 ? "1501" : "1499";
  if (topEl) topEl.style.boxShadow = VIEW_SHADOW;
  const px = (n) => `translateX(${n}%)`;
  if (to) {
    run(to, dir > 0
      ? [{ transform: px((1 - t) * 100) }, { transform: px(0) }]
      : [{ transform: px(-(from ? 25 : 100) * (1 - t)) }, { transform: px(0) }]);
  }
  if (from) {
    run(from, dir > 0
      ? [{ transform: px(-(to ? 25 : 100) * t) }, { transform: px(-(to ? 25 : 100)) }]
      : [{ transform: px(t * 100) }, { transform: px(100) }]);
  }
  settleAfter(viewAnimations.slice());
}

// Fin de transition : on range tout (l'ancien écran est caché). Si une autre navigation a commencé entre-temps,
// les animations ont été annulées et rien n'est fait.
function settleAfter(batch) {
  Promise.all(batch.map((a) => a.finished)).then(() => {
    if (viewAnimations[0] === batch[0]) finishViewTransitions();
  }).catch(() => {});
}

// Contenu d'un écran (rafraîchi à chaque ouverture)
function renderView(name) {
  if (name === "trip") renderTrip();
  if (name === "stops") renderStopSearch(); // affiche les arrêts favoris tant qu'on n'a rien tapé
  if (name === "favs") renderFavorites();
  if (name === "settings") renderSettings();
  if (name === "schedule") renderSchedule();
  if (name === "help") renderHelp();
  if (name === "fleet") renderFleet();
}

function showView(name, startT = 0) {
  const previous = state.view;
  finishViewTransitions();
  state.view = name;
  for (const [key, id] of Object.entries(VIEWS)) $(id).hidden = key !== name;
  document.querySelectorAll(".tabbar button").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === name));
  renderView(name);
  // Écrans secondaires : l'onglet de la barre du bas qui les contient reste en surbrillance
  if (name === "help" || name === "fleet") document.querySelector('.tabbar button[data-view="settings"]')?.classList.add("active");
  if (name === "schedule") document.querySelector('.tabbar button[data-view="trip"]')?.classList.add("active");
  if (name === "map") map.invalidateSize();
  animateViews(previous, name, startT);
}

// ---------- Glisser entre les écrans ----------
// L'écran suit le doigt (Trajet, Carte, Arrêts, Favoris, Réglages), comme les écrans du tuto : au relâchement il
// continue jusqu'au bout si on est assez loin ou assez rapide, sinon il revient. Pas sur la carte (le doigt sert à la
// déplacer) ni dans un champ, un curseur, une fenêtre ou une zone qui défile sur la largeur (puces de lignes, etc.).
const SWIPE_INTENT = 10;     // px avant de décider si le geste est horizontal ou vertical
const SWIPE_COMMIT = 0.33;   // part de la largeur au-delà de laquelle on change d'écran
const SWIPE_FLICK = 0.45;    // vitesse (px/ms) d'un coup de doigt rapide, qui suffit à changer d'écran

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
  let g = null; // geste en cours : { x, y, at, last, active, forward, from, to, next, width, t }

  // Place les deux écrans selon la part t (0 à 1) parcourue par le doigt
  const place = (t) => {
    const px = (n) => `translateX(${n}%)`;
    g.t = t;
    if (g.forward) {
      if (g.to) g.to.style.transform = px((1 - t) * 100);
      g.from.style.transform = px(-(g.to ? 25 : 100) * t);
    } else {
      g.from.style.transform = px(t * 100);
      if (g.to) g.to.style.transform = px(-25 * (1 - t));
    }
  };

  // Le doigt est parti : changer d'écran ou revenir, en reprenant l'animation là où elle en est
  const release = (commit) => {
    const { from, to, forward, t, next } = g;
    if (commit) { showView(next, t); return; }
    // Retour : on repart de la position actuelle vers l'écran de départ
    const t0 = t;
    for (const el of [from, to]) if (el) el.style.transform = "";
    const opts = { duration: Math.max(100, VIEW_ANIM_MS * t0), easing: "cubic-bezier(.2, .9, .3, 1)", fill: "both" };
    const px = (n) => `translateX(${n}%)`;
    const run = (el, frames) => { const a = el.animate(frames, opts); viewAnimations.push(a); };
    if (forward) {
      if (to) run(to, [{ transform: px((1 - t0) * 100) }, { transform: px(100) }]);
      run(from, [{ transform: px(-(to ? 25 : 100) * t0) }, { transform: px(0) }]);
    } else {
      run(from, [{ transform: px(t0 * 100) }, { transform: px(0) }]);
      if (to) run(to, [{ transform: px(-25 * (1 - t0)) }, { transform: px(-25) }]);
    }
    settleAfter(viewAnimations.slice());
  };

  document.addEventListener("touchstart", (event) => {
    const t = event.touches[0];
    const ok = event.touches.length === 1 && order.includes(state.view) && state.view !== "map" && !swipeBlocked(event.target)
      && !document.querySelector("dialog[open]");
    g = ok ? { x: t.clientX, y: t.clientY, at: Date.now(), last: t.clientX, active: false } : null;
  }, { passive: true });

  document.addEventListener("touchmove", (event) => {
    if (!g) return;
    const t = event.touches[0];
    const dx = t.clientX - g.x, dy = t.clientY - g.y;
    if (!g.active) {
      if (Math.abs(dx) < SWIPE_INTENT && Math.abs(dy) < SWIPE_INTENT) return;
      if (Math.abs(dy) > Math.abs(dx) * 0.8) { g = null; return; } // geste vertical : on laisse défiler
      const index = order.indexOf(state.view);
      const next = order[index + (dx < 0 ? 1 : -1)];
      if (!next) { g = null; return; } // bout de la barre : rien à glisser
      finishViewTransitions();
      g.active = true; g.forward = dx < 0; g.next = next;
      g.from = $(VIEWS[state.view]);
      g.to = VIEWS[next] ? $(VIEWS[next]) : null;
      g.width = g.from.offsetWidth || window.innerWidth;
      if (g.to) { renderView(next); g.to.hidden = false; }
      g.from.style.zIndex = g.forward ? "1499" : "1501";
      if (g.to) g.to.style.zIndex = g.forward ? "1501" : "1499";
      const topEl = g.forward ? g.to : g.from; // l'écran du dessus porte l'ombre
      if (topEl) topEl.style.boxShadow = VIEW_SHADOW;
    }
    if (event.cancelable) event.preventDefault();
    const moved = g.forward ? -dx : dx; // part du doigt dans le bon sens (jamais en arrière du départ)
    place(Math.min(Math.max(moved / g.width, 0), 1));
    g.last = t.clientX;
  }, { passive: false });

  const end = (event, cancelled) => {
    if (!g) return;
    const done = g; g = null;
    if (!done.active) return;
    const t = event.changedTouches[0];
    const dt = Math.max(1, Date.now() - done.at);
    const moved = Math.abs(t.clientX - done.x);
    const fast = moved / dt >= SWIPE_FLICK && moved >= 25;
    g = done; // release() lit le geste
    release(!cancelled && (done.t >= SWIPE_COMMIT || fast));
    g = null;
  };
  document.addEventListener("touchend", (event) => end(event, false), { passive: true });
  document.addEventListener("touchcancel", (event) => end(event, true), { passive: true });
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
