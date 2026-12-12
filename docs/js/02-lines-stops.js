// Pile Poil — Lignes (liste, filtres, tracés), favoris et arrêts sur la carte.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

// ---------- Lignes ----------

// ---------- Favoris (gardés dans le téléphone) ----------

function loadFavorites() {
  try {
    const saved = JSON.parse(localStorage.getItem("favorites") || "{}");
    // Listes de textes seulement (protège contre des données abîmées)
    const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
    return { stops: list(saved.stops), lines: list(saved.lines) };
  } catch {
    return { stops: [], lines: [] };
  }
}

const favorites = loadFavorites();

function saveFavorites() {
  try {
    localStorage.setItem("favorites", JSON.stringify(favorites));
  } catch { /* stockage indisponible : favoris valables pour cette visite seulement */ }
}

function isFavorite(kind, id) {
  return favorites[kind].includes(id);
}

// kind : "stops" ou "lines"
function toggleFavorite(kind, id) {
  const list = favorites[kind];
  const index = list.indexOf(id);
  if (index >= 0) list.splice(index, 1);
  else list.push(id);
  saveFavorites();
  if (state.view === "favs") renderFavorites();
}

// Icône étoile (pleine si "on" grâce à la classe .on sur le bouton parent)
function starHtml() {
  return `<svg class="ico"><use href="#i-star"/></svg>`;
}

// ---------- Lignes ----------

function sortedRoutes() {
  const list = state.routes.filter((r) =>
    state.category === "favoris" ? isFavorite("lines", r.id) : routeCategory(r) === state.category);
  if (state.sort === "name") {
    list.sort((a, b) => a.long.localeCompare(b.long, "fr"));
  } else {
    list.sort((a, b) => a.short.localeCompare(b.short, "fr", { numeric: true }));
  }
  return list;
}

// Met à jour l'interrupteur « Toutes les lignes » sans redessiner la liste (l'animation reste fluide)
function updateLineAllSwitch(routes) {
  const head = document.querySelector("#line-list .line-all");
  if (!head) return;
  const shown = routes.filter((r) => state.visibleRoutes.has(r.id)).length;
  head.querySelector("input").checked = shown === routes.length;
  head.querySelector("small").textContent = `${shown} sur ${routes.length} affichées`;
}

function renderLineList() {
  const list = $("line-list");
  list.innerHTML = "";
  const query = stopsView.tab === "lines" ? normalize($("search").value.trim()) : "";
  // Avec une recherche : toutes catégories confondues
  const routes = query
    ? state.routes.filter((r) => /^\d+$/.test(query) ? normalize(r.short).startsWith(query) // « 3 » : lignes 3, 30…
      : normalize(r.short) === query || normalize(r.long).includes(query))
      .sort((a, b) => a.short.localeCompare(b.short, "fr", { numeric: true }))
    : sortedRoutes();
  $("line-none").hidden = !(query && !routes.length);
  if (routes.length === 0 && state.category === "favoris") {
    list.innerHTML = `<li class="empty">Touche l'étoile à côté d'une ligne pour l'ajouter à tes favoris.</li>`;
  }
  // En tête : un interrupteur pour afficher ou masquer d'un coup toutes les lignes de la catégorie
  if (routes.length > 1) {
    const allOn = routes.every((r) => state.visibleRoutes.has(r.id));
    const head = document.createElement("li");
    head.className = "line-all";
    head.innerHTML = `<label><input type="checkbox" class="switch" ${allOn ? "checked" : ""}>
      <span class="line-name">Toutes les lignes<small>${routes.filter((r) => state.visibleRoutes.has(r.id)).length} sur ${routes.length} affichées</small></span></label>`;
    head.querySelector("input").addEventListener("change", (e) => {
      routes.forEach((r) => setRouteVisible(r.id, e.target.checked));
      renderLineList();
      renderStops();
      renderBuses();
    });
    list.appendChild(head);
  }
  for (const route of routes) {
    const fav = isFavorite("lines", route.id);
    const li = document.createElement("li");
    li.innerHTML = `
      <label>
        <input type="checkbox" class="switch" aria-label="Afficher sur la carte" ${state.visibleRoutes.has(route.id) ? "checked" : ""}>
        ${badgeHtml(route)}
        <span class="line-name">${route.long}</span>
      </label>
      <button class="icon-btn star${fav ? " on" : ""}" aria-label="Ligne favorite">${starHtml(fav)}</button>`;
    li.querySelector("input").addEventListener("change", (e) => {
      setRouteVisible(route.id, e.target.checked);
      renderStops();
      renderBuses();
      updateLineAllSwitch(routes);
    });
    li.querySelector(".star").addEventListener("click", () => {
      toggleFavorite("lines", route.id);
      renderLineList();
    });
    list.appendChild(li);
  }
}

function setRouteVisible(routeId, visible) {
  if (visible) {
    state.visibleRoutes.add(routeId);
    if (!state.routeLayers[routeId]) {
      const route = state.routesById[routeId];
      state.routeLayers[routeId] = L.polyline(route.paths, {
        color: route.color, weight: 4, opacity: 0.8, renderer: canvas, interactive: false,
      });
    }
    state.routeLayers[routeId].addTo(map);
  } else {
    state.visibleRoutes.delete(routeId);
    if (state.routeLayers[routeId]) map.removeLayer(state.routeLayers[routeId]);
  }
}

// ---------- Arrêts ----------

// On affiche les arrêts desservis par au moins une ligne visible
function renderStops() {
  if (state.stopLayer) map.removeLayer(state.stopLayer);
  state.stopLayer = L.layerGroup();
  for (const stop of state.stops) {
    const servedLines = stop.lines.filter((id) => state.visibleRoutes.has(id));
    if (servedLines.length === 0) continue;
    const color = state.routesById[servedLines[0]].color;
    L.circleMarker([stop.lat, stop.lon], {
      renderer: canvas, radius: 5, weight: 2, color, fillColor: "#fff", fillOpacity: 1,
    })
      .bindTooltip(stop.name, { direction: "top", offset: [0, -4] })
      .on("click", () => openStop(stop))
      .addTo(state.stopLayer);
  }
  state.stopLayer.addTo(map);
}

// ---------- Écran « Arrêts et lignes » : deux onglets ----------
// Arrêts : favoris, arrêts proches (si la position est connue), puis tous les arrêts de A à Z.
// Lignes : interrupteurs d'affichage sur la carte. La barre de recherche filtre l'onglet ouvert.

const STOPS_PAGE = 40;
const stopsView = { tab: "lines", shown: STOPS_PAGE }; // Lignes à gauche, ouvert par défaut

function stopRow(stop, extra = "") {
  const li = document.createElement("li");
  const fav = isFavorite("stops", stop.id);
  li.innerHTML = `<div class="stop-info"><div>${escapeHtml(stop.name)} <span class="city">· ${escapeHtml(stop.city)}</span>${extra}</div>
    <div class="badges">${stop.lines.map((id) => badgeHtml(state.routesById[id])).join("")}</div></div>
    <button class="icon-btn star${fav ? " on" : ""}" aria-label="${fav ? "Retirer des" : "Ajouter aux"} arrêts favoris">${starHtml()}</button>`;
  li.querySelector(".stop-info").addEventListener("click", () => {
    showView("map");
    openStop(stop);
  });
  // Étoile : ajoute ou retire l'arrêt des favoris sans quitter la liste
  li.querySelector(".star").addEventListener("click", () => {
    toggleFavorite("stops", stop.id);
    if (state.currentStop === stop) renderStopStar();
    renderStopSearch();
  });
  return li;
}

function stopSection(title, stops, extra) {
  const box = document.createDocumentFragment();
  if (!stops.length) return box;
  const h = document.createElement("h3");
  h.className = "section-title";
  h.textContent = title;
  const ul = document.createElement("ul");
  ul.className = "card-list stop-results";
  for (const stop of stops) ul.appendChild(stopRow(stop, extra ? extra(stop) : ""));
  box.append(h, ul);
  return box;
}

function distanceText(meters) {
  return meters < 1000 ? `${Math.round(meters / 10) * 10} m` : `${(meters / 1000).toFixed(1).replace(".", ",")} km`;
}

function renderStopSearch() {
  if (stopsView.tab === "lines") { renderLineList(); return; }
  const query = normalize($("search").value.trim());
  const box = $("stop-sections");
  box.innerHTML = "";
  if (query.length >= 2) {
    const matches = state.stops.filter((s) => normalize(s.name).includes(query) || normalize(s.city || "").includes(query))
      .sort((a, b) => b.departures - a.departures).slice(0, 40);
    box.appendChild(stopSection(`${matches.length >= 40 ? "40 premiers" : matches.length} résultat${matches.length > 1 ? "s" : ""}`, matches));
    if (!matches.length) box.innerHTML = `<p class="empty">Aucun arrêt ne correspond.</p>`;
    return;
  }
  const favs = favorites.stops.map((id) => state.stops.find((s) => s.id === id)).filter(Boolean);
  box.appendChild(stopSection("Mes arrêts favoris", favs));
  if (userMarker) {
    const here = userMarker.getLatLng();
    const dist = (s) => Math.hypot((s.lat - here.lat) * LAT_M, (s.lon - here.lng) * LON_M);
    const near = [...state.stops].sort((a, b) => dist(a) - dist(b)).slice(0, 5);
    box.appendChild(stopSection("À proximité", near, (s) => ` <span class="stop-dist">${distanceText(dist(s))}</span>`));
  }
  const all = [...state.stops].sort((a, b) => a.name.localeCompare(b.name, "fr"));
  box.appendChild(stopSection(`Tous les arrêts (${all.length})`, all.slice(0, stopsView.shown)));
  if (all.length > stopsView.shown) {
    const more = document.createElement("button");
    more.className = "more";
    more.textContent = `Voir plus d'arrêts (${all.length - stopsView.shown} restants)`;
    more.addEventListener("click", () => { stopsView.shown += STOPS_PAGE * 2; renderStopSearch(); });
    box.appendChild(more);
  }
}

function setStopsTab(tab) {
  stopsView.tab = tab;
  for (const b of document.querySelectorAll("#stops-tabs button")) b.classList.toggle("on", b.dataset.tab === tab);
  $("stops-pane").hidden = tab !== "stops";
  $("lines-pane").hidden = tab !== "lines";
  $("search").placeholder = tab === "stops" ? "Chercher un arrêt ou une ville" : "Chercher une ligne (numéro ou nom)";
  renderStopSearch();
}
