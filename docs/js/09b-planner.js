// Pile Poil — Recherche d'itinéraire : bus (direct ou 1 correspondance), vélo en libre-service, autopartage, marche.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.
//
// Tout est calculé dans le téléphone, à partir des horaires théoriques (data/trips) corrigés par le temps
// réel quand le bus est suivi. Les adresses sont trouvées par la Base Adresse Nationale (api-adresse.data.gouv.fr,
// service public gratuit, sans clé) et les lieux (magasins, écoles, parcs…) par Photon (photon.komoot.io, données
// OpenStreetMap, gratuit, sans clé) ; seul le texte tapé leur est envoyé.
// Endroits enregistrés (Maison, Travail…) : localStorage "places" = [{ id, kind, label, name, lat, lon }].
// Chemins à pied / à vélo / en voiture par les rues : serveurs OSRM gratuits de FOSSGIS (données OpenStreetMap,
// routing.openstreetmap.de) ; sans réponse, on garde une estimation à vol d'oiseau. Bus : tracé de la ligne.

"use strict";

const PLAN = {
  walkSpeed: 75,          // m/min (4,5 km/h)
  detour: 1.3,            // les rues ne sont pas en ligne droite : distance réelle ≈ 1,3 × vol d'oiseau
  walkMax: 900,           // m à vol d'oiseau entre un lieu et un arrêt
  transferMax: 250,       // m à pied pour une correspondance
  transferMin: 2,         // min de battement minimum pour une correspondance
  transferWait: 30,       // min d'attente maximum à une correspondance
  window: 120,            // min : on cherche les bus qui partent dans les 2 h
  bikeSpeed: 280,         // m/min (~17 km/h, vélo électrique)
  carSpeed: 450,          // m/min (~27 km/h en ville, feux compris)
  bikeStationMax: 1000,   // m à pied jusqu'à une station de vélos
  carStationMax: 1500,    // m à pied jusqu'à une station d'autopartage
  results: 5,
};
const ADDRESS_API = "https://api-adresse.data.gouv.fr/search/";
const STREET_API = "https://routing.openstreetmap.de"; // + /routed-foot | routed-bike | routed-car
const STREET_PROFILES = { walk: "routed-foot", bike: "routed-bike", car: "routed-car" };
const PHOTON_API = "https://photon.komoot.io/api/";
const BELFORT_CENTER = { lat: 47.6387, lon: 6.8629 };
const ROUTE_BLUE = "#1A6FE0"; // couleur du tracé de l'itinéraire
const PLAN_MODES = ["all", "bus", "bike", "car", "walk"];

const planner = {
  from: null, // { name, lat, lon, current?: true (= ma position, relue à chaque recherche) }
  to: null,
  results: [],
  mode: PLAN_MODES.includes(localStorage.getItem("planMode")) ? localStorage.getItem("planMode") : "all",
  layer: L.layerGroup(),
};
const MY_POSITION = () => ({ name: "Ma position", current: true, lat: NaN, lon: NaN });

function metersBetween(a, b) {
  return Math.hypot((a.lat - b.lat) * LAT_M, (a.lon - b.lon) * LON_M);
}

function walkMinutes(meters) {
  return Math.max(1, Math.round((meters * PLAN.detour) / PLAN.walkSpeed));
}

// ---------- Endroits enregistrés (Maison, Travail, …) ----------

const PLACE_KINDS = { home: "Maison", work: "Travail", other: "Autre" };
const PLACE_ICONS = {
  home: `<svg class="ico"><use href="#i-home"/></svg>`,
  work: `<svg class="ico"><use href="#i-work"/></svg>`,
  other: `<svg class="ico"><use href="#i-star"/></svg>`,
};

function loadPlaces() {
  let list;
  try { list = JSON.parse(localStorage.getItem("places") || "[]"); } catch { list = []; }
  if (!Array.isArray(list)) return [];
  // On vérifie chaque entrée (le stockage peut être abîmé ou modifié à la main)
  return list.filter((p) => p && typeof p === "object" && Number.isFinite(p.lat) && Number.isFinite(p.lon)
    && typeof p.name === "string" && p.kind in PLACE_KINDS)
    .map((p) => ({ id: String(p.id || Math.random().toString(36).slice(2)), kind: p.kind,
      label: String(p.label || PLACE_KINDS[p.kind]).slice(0, 30), name: p.name.slice(0, 120), lat: p.lat, lon: p.lon }))
    .slice(0, 40);
}
let places = loadPlaces();

function savePlaces() {
  localStorage.setItem("places", JSON.stringify(places));
  renderPlaceChips();
  renderPlaceSettings();
}

function placeAt(point) {
  return point && !point.current && places.find((p) => metersBetween(p, point) < 30);
}

function placeTitle(place) {
  return place.kind === "other" ? place.label : PLACE_KINDS[place.kind];
}

// Pastilles sous les champs : Maison, Travail, puis les autres ; un appui = destination
function renderPlaceChips() {
  const box = $("plan-places");
  if (!box) return;
  box.innerHTML = "";
  const chip = (html, onClick, cls = "") => {
    const b = document.createElement("button");
    b.className = `plan-place ${cls}`;
    b.innerHTML = html;
    b.addEventListener("click", onClick);
    box.appendChild(b);
  };
  for (const kind of ["home", "work"]) {
    const place = places.find((p) => p.kind === kind);
    if (place) chip(`${PLACE_ICONS[kind]}${PLACE_KINDS[kind]}`, () => setPlannerPlace("to", place));
    else chip(`${PLACE_ICONS[kind]}${PLACE_KINDS[kind]} <small>· définir</small>`, () => openPlaceEditor(null, { kind }), "unset");
  }
  for (const place of places.filter((p) => p.kind === "other")) {
    chip(`${PLACE_ICONS.other}${escapeHtml(place.label)}`, () => setPlannerPlace("to", place));
  }
  chip(`+ Ajouter`, () => openPlaceEditor(null, {}), "add");
}

function renderPlaceSettings() {
  const list = $("place-settings-list");
  if (!list) return;
  list.innerHTML = places.length ? "" : `<p class="empty settings-about">Aucun lieu enregistré.</p>`;
  const order = { home: 0, work: 1, other: 2 };
  for (const place of [...places].sort((a, b) => order[a.kind] - order[b.kind])) {
    const row = document.createElement("button");
    row.className = "settings-row trip-row";
    row.innerHTML = `<span class="place-row">${PLACE_ICONS[place.kind]}<span>${escapeHtml(placeTitle(place))}
      <small>${escapeHtml(place.name)}</small></span></span><span class="trip-row-edit">Modifier</span>`;
    row.addEventListener("click", () => openPlaceEditor(place));
    list.appendChild(row);
  }
}

// Éditeur d'un lieu : type (Maison / Travail / Autre), nom, emplacement
const placeEditor = { place: null, point: null, kind: "other" };

function setPlaceKind(kind) {
  placeEditor.kind = kind;
  for (const b of document.querySelectorAll("#place-kinds button")) b.classList.toggle("on", b.dataset.kind === kind);
  $("place-label").hidden = kind !== "other";
}

function openPlaceEditor(existing, preset = {}) {
  placeEditor.place = existing;
  const p = existing || { kind: preset.kind || "other", label: preset.label || "", ...(preset.point || {}) };
  placeEditor.point = existing || preset.point ? { name: p.name, lat: p.lat, lon: p.lon } : null;
  setPlaceKind(p.kind);
  $("place-label").value = p.kind === "other" ? (p.label || "") : "";
  $("place-search").value = placeEditor.point ? placeEditor.point.name : "";
  $("place-search-results").innerHTML = "";
  $("place-editor-title").textContent = existing ? "Modifier le lieu" : "Enregistrer un lieu";
  $("btn-delete-place").hidden = !existing;
  $("place-editor-error").textContent = "";
  $("place-editor").showModal();
}

function savePlaceEditor() {
  const point = placeEditor.point;
  const kind = placeEditor.kind;
  const label = $("place-label").value.trim();
  if (!point) { $("place-editor-error").textContent = "Choisis l'emplacement dans la liste des suggestions."; return; }
  if (kind === "other" && !label) { $("place-editor-error").textContent = "Donne un nom à ce lieu."; return; }
  const id = placeEditor.place ? placeEditor.place.id : Math.random().toString(36).slice(2, 10);
  const entry = { id, kind, label: kind === "other" ? label.slice(0, 30) : PLACE_KINDS[kind],
    name: point.name.slice(0, 120), lat: point.lat, lon: point.lon };
  // Une seule Maison et un seul Travail : le nouveau remplace l'ancien
  places = places.filter((x) => x.id !== id && !(kind !== "other" && x.kind === kind));
  places.push(entry);
  savePlaces();
  $("place-editor").close();
  // Les champs qui pointent sur ce lieu prennent son nom (« Travail » plutôt que l'adresse)
  for (const side of ["from", "to"]) {
    if (planner[side] && !planner[side].current && placeAt(planner[side]) === entry) $(`plan-${side}`).value = placeTitle(entry);
  }
}

function deletePlace() {
  if (!placeEditor.place || !confirm(`Supprimer « ${placeTitle(placeEditor.place)} » ?`)) return;
  places = places.filter((x) => x.id !== placeEditor.place.id);
  savePlaces();
  $("place-editor").close();
}

// ---------- Trajets (écran Trajet) créés à partir des lieux enregistrés ----------
// Dans l'éditeur de trajet, chaque lieu a des pastilles (Maison, Travail…) : un appui remplit le nom,
// choisit l'arrêt et calcule le temps pour le rejoindre (marche par les rues + 2 min de marge).
// Si les deux lieux sont connus, on choisit une paire d'arrêts reliés par une même ligne.

const TRIP_WALK_MARGIN = 2; // min ajoutées à la marche (le bus peut passer un peu en avance)
const tripPlaces = { a: null, b: null };

function stopsAround(point, limit = 8) {
  return state.stops.map((stop) => ({ stop, d: metersBetween(stop, point) }))
    .filter((x) => x.d <= PLAN.walkMax).sort((x, y) => x.d - y.d).slice(0, limit);
}

// Paire d'arrêts (A, B) desservis par une même ligne, avec le moins de marche au total
function bestStopPair(pa, pb) {
  const near = { a: stopsAround(pa), b: stopsAround(pb) };
  let best = null;
  for (const x of near.a) for (const y of near.b) {
    if (x.stop.id === y.stop.id || !x.stop.lines.some((id) => y.stop.lines.includes(id))) continue;
    const cost = x.d + y.d;
    if (!best || cost < best.cost) best = { a: x.stop, b: y.stop, cost };
  }
  return best || { a: near.a[0]?.stop || null, b: near.b[0]?.stop || null };
}

async function tripWalkMinutes(place, stop) {
  const street = await streetRoute("walk", place, stop);
  const minutes = street ? Math.round(street.meters / PLAN.walkSpeed) : walkMinutes(metersBetween(place, stop));
  return Math.min(60, Math.max(1, minutes) + TRIP_WALK_MARGIN);
}

async function applyTripPlaces() {
  const sides = ["a", "b"].filter((side) => tripPlaces[side]);
  if (!sides.length) return;
  const pair = tripPlaces.a && tripPlaces.b ? bestStopPair(tripPlaces.a, tripPlaces.b) : null;
  await Promise.all(sides.map(async (side) => {
    const place = tripPlaces[side];
    const stop = pair ? pair[side] : stopsAround(place, 1)[0]?.stop;
    $(`trip-${side}-name`).value = placeTitle(place);
    if (!stop) { $("trip-editor-error").textContent = `Aucun arrêt à moins de ${PLAN.walkMax} m de « ${placeTitle(place)} ».`; return; }
    editor.stops[side] = stop;
    $(`trip-${side}-stop`).value = stop.name;
    $(`trip-${side}-walk`).value = "…";
    $(`trip-${side}-walk`).value = await tripWalkMinutes(place, stop);
  }));
}

function renderTripPlaceChips() {
  for (const side of ["a", "b"]) {
    const box = $(`trip-${side}-places`);
    box.innerHTML = "";
    box.hidden = !places.length;
    for (const place of places) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `trip-place${tripPlaces[side] === place ? " on" : ""}`;
      b.innerHTML = `${PLACE_ICONS[place.kind]}${escapeHtml(placeTitle(place))}`;
      b.addEventListener("click", () => {
        tripPlaces[side] = place;
        $("trip-editor-error").textContent = "";
        renderTripPlaceChips();
        applyTripPlaces();
      });
      box.appendChild(b);
    }
  }
}

// À l'ouverture de l'éditeur : un nouveau trajet est pré-rempli Maison ⇄ Travail si les deux existent
function prefillTripFromPlaces(isNew) {
  tripPlaces.a = tripPlaces.b = null;
  if (isNew) {
    const home = places.find((p) => p.kind === "home");
    const work = places.find((p) => p.kind === "work");
    if (home && work) { tripPlaces.a = home; tripPlaces.b = work; applyTripPlaces(); }
  }
  renderTripPlaceChips();
}

// ---------- Recherche d'un lieu : ma position, lieux enregistrés, arrêts, lieux, adresses ----------

const SEARCH_BOX = "6.55,47.40,7.15,47.85"; // secteur de Belfort (lon/lat min, lon/lat max)

async function searchAddresses(query) {
  const url = `${ADDRESS_API}?q=${encodeURIComponent(query)}&lat=${BELFORT_CENTER.lat}&lon=${BELFORT_CENTER.lon}&limit=5&autocomplete=1`;
  const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!response.ok) return [];
  const data = await response.json();
  return (data.features || [])
    .map((f) => ({ name: String(f.properties.label || ""), lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] }))
    // On ne garde que les adresses du secteur (moins de 30 km de Belfort)
    .filter((p) => metersBetween(p, BELFORT_CENTER) < 30000);
}

// Lieux nommés (magasins, écoles, parcs, salles…) d'OpenStreetMap
async function searchPois(query) {
  const url = `${PHOTON_API}?q=${encodeURIComponent(query)}&lat=${BELFORT_CENTER.lat}&lon=${BELFORT_CENTER.lon}`
    + `&bbox=${SEARCH_BOX}&limit=8&lang=fr`;
  const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!response.ok) return [];
  const data = await response.json();
  const skip = new Set(["highway", "place", "boundary", "railway", "landuse"]); // rues et villes : déjà dans les adresses
  return (data.features || [])
    .filter((f) => f.properties && f.properties.name && !skip.has(f.properties.osm_key))
    .map((f) => {
      const pr = f.properties;
      const where = [pr.street && `${pr.housenumber ? pr.housenumber + " " : ""}${pr.street}`, pr.city].filter(Boolean).join(", ");
      return { name: String(pr.name), detail: where, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] };
    })
    .filter((p) => metersBetween(p, BELFORT_CENTER) < 30000)
    .slice(0, 5);
}

function currentPosition() {
  if (userMarker) {
    const ll = userMarker.getLatLng();
    return Promise.resolve({ name: "Ma position", current: true, lat: ll.lat, lon: ll.lng });
  }
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) { reject(new Error("Géolocalisation indisponible")); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ name: "Ma position", current: true, lat: pos.coords.latitude, lon: pos.coords.longitude }),
      (err) => reject(err), { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
  });
}

// Champ de recherche de lieu avec suggestions (itinéraire et éditeur de lieu)
function attachPlaceSearch(input, list, onChoose, { position = true, saved = true } = {}) {
  let timer = null;
  let requestId = 0;
  const choose = (place) => {
    input.value = place.name;
    list.innerHTML = "";
    onChoose(place);
  };
  const option = (icon, html, onClick) => {
    const li = document.createElement("li");
    li.className = "place-option";
    li.innerHTML = `<span class="place-ico">${icon}</span><span class="place-text">${html}</span>`;
    li.addEventListener("click", onClick);
    list.appendChild(li);
  };
  const render = async () => {
    const query = input.value.trim();
    const q = normalize(query);
    const id = ++requestId;
    list.innerHTML = "";
    if (position && "Ma position".toLowerCase().includes(q.toLowerCase())) {
      option(`<svg class="ico"><use href="#i-locate"/></svg>`, "Ma position", () => choose(MY_POSITION()));
    }
    if (saved) {
      for (const place of places.filter((p) => !q || normalize(`${placeTitle(p)} ${p.name}`).includes(q))) {
        option(PLACE_ICONS[place.kind], `${escapeHtml(placeTitle(place))}<small>${escapeHtml(place.name)}</small>`,
          () => choose({ name: placeTitle(place), lat: place.lat, lon: place.lon }));
      }
    }
    if (query.length < 2) return;
    const stops = state.stops.filter((s) => normalize(s.name).includes(q))
      .sort((a, b) => b.departures - a.departures).slice(0, 3);
    for (const stop of stops) {
      option(`<span class="plan-kind">Arrêt</span>`, `${escapeHtml(stop.name)}<small>${escapeHtml(stop.city)}</small>`,
        () => choose({ name: stop.name, lat: stop.lat, lon: stop.lon }));
    }
    if (query.length < 3) return;
    // Lieux et adresses en parallèle ; si l'un ne répond pas, on affiche l'autre
    const [pois, addresses] = await Promise.all([
      searchPois(query).catch(() => []), searchAddresses(query).catch(() => [])]);
    if (id !== requestId) return; // l'utilisateur a continué à taper
    for (const poi of pois) {
      option(`<svg class="ico"><use href="#i-pin"/></svg>`, `${escapeHtml(poi.name)}<small>${escapeHtml(poi.detail)}</small>`,
        () => choose({ name: poi.name, lat: poi.lat, lon: poi.lon }));
    }
    for (const address of addresses) {
      option(`<svg class="ico"><use href="#i-home-outline"/></svg>`, escapeHtml(address.name), () => choose(address));
    }
    if (!list.children.length) list.innerHTML = `<li class="place-none">Aucun résultat</li>`;
  };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(render, 250); // on attend la fin de la frappe avant d'interroger les services
  });
  input.addEventListener("focus", () => { input.select(); render(); });
  // On ferme les suggestions quand on touche ailleurs (petit délai : laisser passer le clic sur une suggestion)
  input.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== input) list.innerHTML = ""; }, 200));
}

function setPlannerPlace(side, place) {
  planner[side] = place;
  $(`plan-${side}`).value = place.current ? "Ma position" : (placeAt(place) ? placeTitle(placeAt(place)) : place.name);
  $(`plan-${side}-results`).innerHTML = "";
  runPlanner();
}

function setupPlaceField(side) {
  attachPlaceSearch($(`plan-${side}`), $(`plan-${side}-results`), (place) => setPlannerPlace(side, place),
    { position: side === "from" }); // « Ma position » n'a de sens qu'au départ
}

// ---------- Calcul : bus ----------

function quaysNear(point, radius) {
  const result = [];
  for (const stop of state.stops) {
    if (metersBetween(stop, point) > radius + 200) continue;
    for (const q of stop.quays) {
      const d = metersBetween(q, point);
      if (d <= radius) result.push({ quayId: q.id, stop, walk: walkMinutes(d), meters: d });
    }
  }
  return result;
}

// Heure (Date) d'un passage : jour de service + secondes depuis minuit
function serviceTime(serviceDay, seconds) {
  return new Date(serviceDay.getTime() + seconds * 1000);
}

// Retard temps réel du voyage s'il est suivi (secondes), sinon null
function liveDelay(tripId, dayOffset) {
  const p = predictions.get(`${tripId}|${dayOffset}`);
  return p ? p.delay : null;
}

// Voyages en service autour de "when" (jour même et veille pour les horaires après minuit)
function activeTrips(route, when) {
  const list = [];
  for (const offset of [-1, 0]) {
    const day = new Date(when.getFullYear(), when.getMonth(), when.getDate() + offset);
    for (const t of route.trips) {
      if (serviceRunsOn(t.serviceId, day)) list.push({ route, trip: t, day, offset });
    }
  }
  return list;
}

function legTime(entry, index) {
  const delay = liveDelay(entry.trip.tripId, entry.offset) || 0;
  return serviceTime(entry.day, entry.trip.times[index][1] + delay);
}

// radius : distance de marche max autour du départ et de l'arrivée (plus petite pour un trajet entre deux arrêts)
async function busJourneys(from, to, when, radius = PLAN.walkMax) {
  const startQuays = quaysNear(from, radius);
  const endQuays = quaysNear(to, radius);
  if (!startQuays.length || !endQuays.length) return [];
  const startWalk = new Map(startQuays.map((q) => [q.quayId, q]));
  const endWalk = new Map(endQuays.map((q) => [q.quayId, q]));
  const routeIds = new Set([...startQuays, ...endQuays].flatMap((q) => q.stop.lines));
  const routes = (await Promise.allSettled([...routeIds].map(ensureRouteTrips)))
    .filter((r) => r.status === "fulfilled").map((r) => r.value);
  const limit = new Date(when.getTime() + PLAN.window * 60000);
  const journeys = [];

  // Voyages qui finissent près de l'arrivée : pour chaque arrêt de montée possible, l'arrivée au plus tôt
  const toEnd = []; // { entry, board: index, alight: index, arrive: Date }
  for (const route of routes) {
    for (const entry of activeTrips(route, when)) {
      const times = entry.trip.times;
      // dernier arrêt proche de l'arrivée le plus tôt sur le parcours
      let alight = -1;
      for (let j = 1; j < times.length; j++) {
        if (endWalk.has(route.stops[times[j][0]].id)) { alight = j; break; }
      }
      if (alight === -1) continue;
      const arrive = legTime(entry, alight);
      if (arrive < when) continue;
      toEnd.push({ entry, alight, arrive });
    }
  }

  // 1) Bus direct. Pour chaque voyage, on garde la montée qui permet de partir le plus tard
  // (ex. l'arrêt en bas de chez soi plutôt qu'un arrêt plus loin où le même bus passe plus tôt)
  for (const { entry, alight } of toEnd) {
    const { route, trip } = entry;
    let chosen = null;
    for (let i = 0; i < alight; i++) {
      const start = startWalk.get(route.stops[trip.times[i][0]].id);
      if (!start) continue;
      const depart = legTime(entry, i);
      const leave = new Date(depart - start.walk * 60000);
      if (leave < when || depart > limit) continue;
      // Descente : le meilleur arrêt proche de l'arrivée (marche la plus courte) après la montée
      let best = null;
      for (let j = i + 1; j < trip.times.length; j++) {
        const end = endWalk.get(route.stops[trip.times[j][0]].id);
        if (!end) continue;
        const arriveStop = legTime(entry, j);
        const arrival = new Date(arriveStop.getTime() + end.walk * 60000);
        if (!best || arrival < best.arrival) best = { j, end, arriveStop, arrival };
      }
      if (!best) continue;
      const journey = {
        mode: "bus", leave, arrival: best.arrival, transfers: 0,
        legs: [
          { type: "walk", minutes: start.walk, toName: start.stop.name, from, toPoint: start.stop },
          busLeg(entry, i, best.j, depart, best.arriveStop),
          { type: "walk", minutes: best.end.walk, fromPoint: best.end.stop, to },
        ],
      };
      if (!chosen || journey.arrival < chosen.arrival
        || (+journey.arrival === +chosen.arrival && journey.leave > chosen.leave)) chosen = journey;
    }
    if (chosen) journeys.push(chosen);
  }

  // 2) Une correspondance : 1er bus depuis le départ, 2e bus parmi ceux qui finissent près de l'arrivée
  // Index : quai -> passages des voyages "toEnd" avant leur descente
  const byQuay = new Map();
  for (const item of toEnd) {
    const { route, trip } = item.entry;
    for (let k = 0; k < item.alight; k++) {
      const quayId = route.stops[trip.times[k][0]].id;
      if (!byQuay.has(quayId)) byQuay.set(quayId, []);
      byQuay.get(quayId).push({ item, k, depart: legTime(item.entry, k) });
    }
  }
  const quayInfo = new Map();
  for (const stop of state.stops) for (const q of stop.quays) quayInfo.set(q.id, { ...q, stop });
  const neighbours = (quayId) => {
    const q = quayInfo.get(quayId);
    if (!q) return [];
    const list = [];
    for (const other of byQuay.keys()) {
      const o = quayInfo.get(other);
      if (!o) continue;
      const d = metersBetween(q, o);
      if (d <= PLAN.transferMax) list.push({ quayId: other, walk: d < 30 ? 0 : walkMinutes(d), stop: o.stop });
    }
    return list;
  };
  const neighbourCache = new Map();

  for (const route of routes) {
    for (const entry of activeTrips(route, when)) {
      const times = entry.trip.times;
      let chosen = null;
      for (let i = 0; i < times.length - 1; i++) {
        const start = startWalk.get(route.stops[times[i][0]].id);
        if (!start) continue;
        const depart = legTime(entry, i);
        const leave = new Date(depart - start.walk * 60000);
        if (leave < when || depart > limit) continue;
        let best = null;
        for (let k = i + 1; k < times.length; k++) {
          const quayId = route.stops[times[k][0]].id;
          const arriveK = legTime(entry, k);
          if (!neighbourCache.has(quayId)) neighbourCache.set(quayId, neighbours(quayId));
          for (const n of neighbourCache.get(quayId)) {
            const ready = arriveK.getTime() + (n.walk + PLAN.transferMin) * 60000;
            for (const c of byQuay.get(n.quayId)) {
              if (c.item.entry.route === route) continue; // même ligne : pas une vraie correspondance
              if (c.depart < ready || c.depart - ready > PLAN.transferWait * 60000) continue;
              const end = endWalk.get(c.item.entry.route.stops[c.item.entry.trip.times[c.item.alight][0]].id);
              const arrival = new Date(c.item.arrive.getTime() + end.walk * 60000);
              if (!best || arrival < best.arrival) best = { k, n, c, arriveK, end, arrival };
            }
          }
        }
        if (best) {
          const second = best.c.item;
          const journey = ({
            mode: "bus", leave, arrival: best.arrival, transfers: 1,
            legs: [
              { type: "walk", minutes: start.walk, toName: start.stop.name, from, toPoint: start.stop },
              busLeg(entry, i, best.k, depart, best.arriveK),
              ...(best.n.walk ? [{ type: "walk", minutes: best.n.walk, toName: best.n.stop.name, transfer: true,
                fromPoint: quayInfo.get(route.stops[times[best.k][0]].id), toPoint: quayInfo.get(best.n.quayId) }] : []),
              busLeg(second.entry, best.c.k, second.alight, best.c.depart, second.arrive),
              { type: "walk", minutes: best.end.walk, fromPoint: best.end.stop, to },
            ],
          });
          if (!chosen || journey.arrival < chosen.arrival
            || (+journey.arrival === +chosen.arrival && journey.leave > chosen.leave)) chosen = journey;
        }
      }
      if (chosen) journeys.push(chosen);
    }
  }
  return journeys;
}

// ---------- Bus avec 2 correspondances (recherche par tours, principe RAPTOR) ----------
// Tour 1 = un bus, tour 2 = + 1 correspondance, tour 3 = + 2 correspondances. À chaque tour, on regarde tous
// les voyages du réseau : on peut monter à un arrêt atteint au tour précédent (avec le battement minimum),
// et on note l'heure d'arrivée la plus tôt à chaque arrêt suivant. Puis on ajoute les correspondances à pied.
// Il faut les horaires de toutes les lignes (1,8 Mo la première fois, ensuite en cache).

let quayIndex = null;
function quayInfoMap() {
  if (!quayIndex) {
    quayIndex = new Map();
    for (const stop of state.stops) for (const q of stop.quays) quayIndex.set(q.id, { ...q, stop });
  }
  return quayIndex;
}

let footpaths = null; // quai -> [{ quayId, walk (min) }] à moins de PLAN.transferMax
function footpathMap() {
  if (footpaths) return footpaths;
  footpaths = new Map();
  const quays = [...quayInfoMap().values()];
  const cell = (q) => `${Math.floor(q.lat * 200)},${Math.floor(q.lon * 140)}`; // cases d'environ 550 × 530 m
  const grid = new Map();
  for (const q of quays) { const k = cell(q); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(q); }
  for (const q of quays) {
    const list = [];
    const [cy, cx] = cell(q).split(",").map(Number);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      for (const o of grid.get(`${cy + dy},${cx + dx}`) || []) {
        if (o.id === q.id) continue;
        const d = metersBetween(q, o);
        if (d <= PLAN.transferMax) list.push({ quayId: o.id, walk: d < 30 ? 0 : walkMinutes(d) });
      }
    }
    footpaths.set(q.id, list);
  }
  return footpaths;
}

async function twoTransferJourneys(from, to, when, radius = PLAN.walkMax) {
  const startQuays = quaysNear(from, radius);
  const endQuays = quaysNear(to, radius);
  if (!startQuays.length || !endQuays.length) return [];
  const routes = (await Promise.allSettled(state.routes.map((r) => ensureRouteTrips(r.id))))
    .filter((r) => r.status === "fulfilled").map((r) => r.value);
  const horizon = when.getTime() + (PLAN.window + 120) * 60000;
  // Voyages utiles : heures (ms) et quais de chaque passage, calculés une fois
  const trips = [];
  for (const route of routes) {
    for (const entry of activeTrips(route, when)) {
      const times = entry.trip.times;
      const delay = (liveDelay(entry.trip.tripId, entry.offset) || 0) * 1000;
      const base = entry.day.getTime() + delay;
      const last = base + times[times.length - 1][1] * 1000;
      const first = base + times[0][1] * 1000;
      if (last < when.getTime() || first > horizon) continue;
      trips.push({ entry, at: times.map(([, s]) => base + s * 1000), quays: times.map(([i]) => route.stops[i].id) });
    }
  }
  const walks = footpathMap();
  const endWalk = new Map(endQuays.map((q) => [q.quayId, q]));
  const transferMs = PLAN.transferMin * 60000;
  const results = [];
  let start = when.getTime();

  // Plusieurs départs successifs pour proposer plusieurs horaires
  for (let attempt = 0; attempt < 3 && start < when.getTime() + PLAN.window * 60000; attempt++) {
    // labels[k] : quai -> { time, ready, parent } (ready = heure à partir de laquelle on peut monter dans un bus)
    const labels = [new Map()];
    for (const q of startQuays) {
      const time = start + q.walk * 60000;
      labels[0].set(q.quayId, { time, ready: time, start: q });
    }
    for (let k = 1; k <= 3; k++) {
      const previous = labels[k - 1];
      const current = new Map();
      for (const trip of trips) {
        let board = -1;
        for (let i = 0; i < trip.quays.length; i++) {
          const q = trip.quays[i];
          if (board >= 0) {
            const best = current.get(q);
            if (!best || trip.at[i] < best.time) {
              current.set(q, { time: trip.at[i], ready: trip.at[i] + transferMs, bus: { trip, board, alight: i } });
            }
          }
          if (board < 0) {
            const label = previous.get(q);
            if (label && label.ready <= trip.at[i] && i < trip.quays.length - 1
              && !(label.bus && label.bus.trip.entry.route === trip.entry.route)) board = i; // pas de « 3 puis 3 »
          }
        }
      }
      // Correspondances à pied entre quais proches
      for (const [q, label] of [...current]) {
        if (!label.bus) continue;
        for (const n of walks.get(q) || []) {
          if (!n.walk) continue;
          const time = label.time + n.walk * 60000;
          const best = current.get(n.quayId);
          if (!best || time < best.time) current.set(n.quayId, { time, ready: time + transferMs, foot: { from: q, walk: n.walk } });
        }
      }
      labels.push(current);
    }
    // Meilleure arrivée avec exactement 3 bus
    let target = null;
    for (const [q, end] of endWalk) {
      const label = labels[3].get(q);
      if (!label || !label.bus) continue;
      const arrival = label.time + end.walk * 60000;
      if (!target || arrival < target.arrival) target = { q, arrival, end };
    }
    if (!target) break;
    const journey = rebuildJourney(labels, target, from, to);
    if (!journey) break;
    results.push(journey);
    start = journey.leave.getTime() + 60000; // départ suivant
  }
  return results;
}

// Remonte les étiquettes depuis l'arrivée pour reconstituer les étapes
function rebuildJourney(labels, target, from, to) {
  const quays = quayInfoMap();
  const legs = [{ type: "walk", minutes: target.end.walk, fromPoint: target.end.stop, to }];
  let q = target.q;
  let busCount = 0;
  for (let k = 3; k >= 1; k--) {
    let label = labels[k].get(q);
    if (!label) return null;
    if (label.foot) {
      legs.unshift({ type: "walk", minutes: label.foot.walk, toName: quays.get(q)?.stop.name || "", transfer: true,
        fromPoint: quays.get(label.foot.from), toPoint: quays.get(q) });
      q = label.foot.from;
      label = labels[k].get(q);
    }
    if (!label || !label.bus) return null;
    const { trip, board, alight } = label.bus;
    legs.unshift(busLeg(trip.entry, board, alight, new Date(trip.at[board]), new Date(trip.at[alight])));
    busCount++;
    q = trip.quays[board];
  }
  const start = labels[0].get(q);
  if (!start || busCount !== 3) return null;
  legs.unshift({ type: "walk", minutes: start.start.walk, toName: start.start.stop.name, from, toPoint: start.start.stop });
  const firstBus = legs.find((l) => l.type === "bus");
  return { mode: "bus", transfers: 2, legs, leave: new Date(firstBus.depart - start.start.walk * 60000),
    arrival: new Date(target.arrival) };
}

function busLeg(entry, from, to, depart, arrive) {
  const { route, trip } = entry;
  const stops = trip.times.slice(from, to + 1).map(([index]) => route.stops[index]);
  return {
    type: "bus", routeId: route.routeId, headsign: trip.headsign, depart, arrive,
    // Voyage, quai de montée et heure prévue (sans retard) : pour les trajets et les alertes avec correspondance
    tripId: trip.tripId, fromQuay: stops[0].id, scheduled: serviceTime(entry.day, trip.times[from][1]),
    toQuay: stops[stops.length - 1].id, scheduledArrive: serviceTime(entry.day, trip.times[to][1]),
    live: liveDelay(trip.tripId, entry.offset) !== null,
    fromName: stops[0].name, toName: stops[stops.length - 1].name, stopsCount: stops.length - 1,
    stopsPath: stops.map((s) => [s.y / LAT_M, s.x / LON_M]),
  };
}

// Tracé réel de la ligne entre les arrêts d'un tronçon de bus (sinon : arrêts reliés en ligne droite).
// On cherche le tracé de la ligne qui passe près de tous les arrêts, dans l'ordre.
function busShape(leg) {
  const points = leg.stopsPath;
  segmentsOf(leg.routeId);
  const paths = routePaths[leg.routeId] || [];
  let best = null;
  paths.forEach((list, p) => {
    if (!list.length) return;
    let total = 0;
    let previous = -Infinity;
    const along = [];
    for (const [lat, lon] of points) {
      const r = distanceAlong(leg.routeId, p, lon * LON_M, lat * LAT_M);
      if (!r || r.d > 80 || r.s < previous - 30) return; // arrêt loin du tracé ou dans le mauvais ordre
      previous = Math.max(r.s, previous);
      along.push(previous);
      total += r.d;
    }
    if (!best || total < best.total) best = { p, total, along };
  });
  if (!best) return points;
  const start = best.along[0];
  const end = best.along[best.along.length - 1];
  const at = (s) => { const pt = pointAt(leg.routeId, best.p, s); return [pt.lat, pt.lon]; };
  const shape = [at(start)];
  for (const seg of routePaths[leg.routeId][best.p]) {
    if (seg.s0 > start && seg.s0 < end) shape.push([seg.ay / LAT_M, seg.ax / LON_M]);
  }
  shape.push(at(end));
  return shape;
}

// ---------- Chemins par les rues (OSRM FOSSGIS) ----------

const streetCache = new Map(); // "profil|lat,lon|lat,lon" -> Promise({ path, meters, seconds } | null)

function streetRoute(kind, a, b) {
  const coord = (p) => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`;
  const key = `${kind}|${coord(a)}|${coord(b)}`;
  if (!streetCache.has(key)) {
    const url = `${STREET_API}/${STREET_PROFILES[kind]}/route/v1/driving/${coord(a)};${coord(b)}?overview=full&geometries=geojson`;
    streetCache.set(key, fetch(url, { signal: AbortSignal.timeout(8000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const route = data && data.code === "Ok" && data.routes[0];
        if (!route) return null;
        return { path: route.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
          meters: route.distance, seconds: route.duration };
      })
      .catch(() => { streetCache.delete(key); return null; })); // on réessaiera à la prochaine recherche
  }
  return streetCache.get(key);
}

// Longueur d'un tracé [[lat, lon], …] en mètres
function pathMeters(path) {
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += metersBetween({ lat: path[i - 1][0], lon: path[i - 1][1] }, { lat: path[i][0], lon: path[i][1] });
  }
  return total;
}

// Distance d'un tronçon : mesurée si on a le chemin, sinon estimée (vol d'oiseau × détour)
function legMeters(leg) {
  if (leg.meters) return leg.meters;
  if (leg.type === "bus") return pathMeters(leg.path || leg.stopsPath);
  const [a, b] = legEnds(leg);
  return a && b ? metersBetween(a, b) * (leg.type === "car" ? 1.4 : PLAN.detour) : 0;
}

function formatDistance(meters) {
  if (meters < 950) return `${Math.max(10, Math.round(meters / 10) * 10)} m`;
  return `${(meters / 1000).toFixed(meters < 9950 ? 1 : 0).replace(".", ",")} km`;
}

function journeyMeters(j) {
  return j.legs.reduce((sum, leg) => sum + legMeters(leg), 0);
}

function legEnds(leg) {
  return [leg.from || leg.fromPoint, leg.to || leg.toPoint];
}

// Remplace les estimations à vol d'oiseau par les vrais chemins (distance réelle par les rues),
// puis recalcule les heures. Les horaires des bus, eux, ne changent pas.
async function refineJourneys(journeys) {
  await Promise.all(journeys.flatMap((j) => j.legs.map(async (leg) => {
    if (leg.type === "bus") { leg.path = busShape(leg); leg.meters = pathMeters(leg.path); return; }
    const [a, b] = legEnds(leg);
    if (!a || !b || metersBetween(a, b) < 20) return;
    const street = await streetRoute(leg.type, a, b);
    if (!street) return;
    leg.path = street.path;
    leg.meters = street.meters;
    if (leg.type === "walk") leg.minutes = Math.max(1, Math.round(street.meters / PLAN.walkSpeed));
    if (leg.type === "bike") leg.minutes = Math.max(2, Math.round(street.meters / PLAN.bikeSpeed));
    if (leg.type === "car") {
      leg.km = street.meters / 1000;
      leg.minutes = Math.max(3, Math.round((street.seconds * 1.25) / 60)); // + feux et circulation en ville
    }
  })));
  for (const j of journeys) {
    const minutes = (types) => j.legs.filter((l) => types.includes(l.type)).reduce((sum, l) => sum + l.minutes, 0);
    if (j.mode === "bus") {
      const buses = j.legs.filter((l) => l.type === "bus");
      const first = j.legs[0];
      const last = j.legs[j.legs.length - 1];
      j.leave = new Date(buses[0].depart - (first.type === "walk" ? first.minutes : 0) * 60000);
      j.arrival = new Date(buses[buses.length - 1].arrive.getTime() + (last.type === "walk" ? last.minutes : 0) * 60000);
    } else {
      const extra = { bike: 2, car: 3, owncar: 2 }[j.mode] || 0; // décrocher/raccrocher, ouvrir la voiture, se garer
      j.arrival = new Date(j.leave.getTime() + (minutes(["walk", "bike", "car"]) + extra) * 60000);
    }
    if (j.mode === "bike") j.cost = j.legs.find((l) => l.type === "bike").minutes * currentPrices().bikePerMin;
    if (j.mode === "car") {
      const car = j.legs.find((l) => l.type === "car");
      const prices = currentPrices();
      j.cost = Math.max(1, Math.ceil((2 * car.minutes) / 60)) * prices.carPerHour + 2 * car.km * prices.carPerKm;
    }
    j.refined = true;
  }
}

// Lien Google Maps (gratuit, sans clé) : ouvre l'appli Maps avec le même départ et la même arrivée
function googleMapsUrl(j) {
  const mode = { bus: "transit", bike: "bicycling", ownbike: "bicycling", car: "driving", owncar: "driving", walk: "walking" }[j.mode];
  const pt = (p) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
  return `https://www.google.com/maps/dir/?api=1&origin=${pt(planner.from)}&destination=${pt(planner.to)}&travelmode=${mode}`;
}

// ---------- Calcul : vélo, voiture, marche ----------

async function bikeJourney(from, to, when) {
  try { await loadSharing("bikes"); } catch { return null; }
  const stations = Object.values(sharing.stations.bikes || {}).map((s) => ({ ...s, lat: s.info.lat, lon: s.info.lon }));
  const ok = (s, field) => s.status && s.status.is_installed && s.status.is_renting && s.status[field] > 0;
  const nearest = (point, field) => stations.filter((s) => ok(s, field) && metersBetween(s, point) <= PLAN.bikeStationMax)
    .sort((a, b) => metersBetween(a, point) - metersBetween(b, point))[0];
  const take = nearest(from, "num_bikes_available");
  const drop = nearest(to, "num_docks_available");
  if (!take || !drop || take === drop) return null;
  const walk1 = walkMinutes(metersBetween(from, take));
  const ride = Math.max(2, Math.round((metersBetween(take, drop) * PLAN.detour) / PLAN.bikeSpeed));
  const walk2 = walkMinutes(metersBetween(drop, to));
  const total = walk1 + 1 + ride + 1 + walk2; // 1 min pour décrocher et 1 pour raccrocher
  return {
    mode: "bike", leave: when, arrival: new Date(when.getTime() + total * 60000), transfers: 0,
    cost: ride * currentPrices().bikePerMin,
    legs: [
      { type: "walk", minutes: walk1, toName: `station ${take.info.name.trim()}`, from, toPoint: take },
      { type: "bike", minutes: ride, fromName: take.info.name.trim(), toName: drop.info.name.trim(),
        bikes: take.status.num_bikes_available, docks: drop.status.num_docks_available, fromPoint: take, toPoint: drop },
      { type: "walk", minutes: walk2, fromPoint: drop, to },
    ],
  };
}

async function carJourney(from, to, when) {
  try { await loadSharing("cars"); } catch { return null; }
  const stations = Object.values(sharing.stations.cars || {})
    .filter((s) => s.status && s.status.is_renting && s.status.num_bikes_available > 0)
    .map((s) => ({ ...s, lat: s.info.lat, lon: s.info.lon }))
    .filter((s) => metersBetween(s, from) <= PLAN.carStationMax)
    .sort((a, b) => metersBetween(a, from) - metersBetween(b, from));
  const station = stations[0];
  if (!station) return null;
  const walk1 = walkMinutes(metersBetween(from, station));
  const km = (metersBetween(station, to) * 1.4) / 1000;
  const drive = Math.max(3, Math.round((km * 1000) / PLAN.carSpeed));
  const prices = currentPrices();
  return {
    mode: "car", leave: when, arrival: new Date(when.getTime() + (walk1 + 3 + drive) * 60000), transfers: 0,
    // Estimation aller-retour (la voiture se rend à sa station), 1 h de location minimum
    cost: Math.max(1, Math.ceil((2 * drive) / 60)) * prices.carPerHour + 2 * km * prices.carPerKm,
    legs: [
      { type: "walk", minutes: walk1, toName: `station ${station.near || station.info.name}`, from, toPoint: station },
      { type: "car", minutes: drive, km, near: station.near || station.info.name, model:
        (station.status.vehicle_types_available || []).find((v) => v.count > 0)?.vehicle_type_name || "voiture",
        fromPoint: station, toPoint: to },
    ],
  };
}

// Mon vélo / ma voiture : de porte à porte
function ownJourney(kind, from, to, when) {
  const meters = metersBetween(from, to) * (kind === "car" ? 1.4 : PLAN.detour);
  const minutes = Math.max(2, Math.round(meters / (kind === "car" ? PLAN.carSpeed : PLAN.bikeSpeed)));
  return { mode: kind === "car" ? "owncar" : "ownbike", leave: when, arrival: new Date(when.getTime() + minutes * 60000),
    transfers: 0, legs: [{ type: kind, own: true, minutes, km: meters / 1000, from, to }] };
}

function walkJourney(from, to, when, maxMinutes = 45) {
  const minutes = walkMinutes(metersBetween(from, to));
  if (minutes > maxMinutes) return null;
  return { mode: "walk", leave: when, arrival: new Date(when.getTime() + minutes * 60000), transfers: 0,
    legs: [{ type: "walk", minutes, from, to }] };
}

// Garde les meilleurs trajets en bus : arrivée la plus tôt, puis départ le plus tard, sans doublons
function pickBusJourneys(list) {
  list.sort((a, b) => a.arrival - b.arrival || b.leave - a.leave || a.transfers - b.transfers);
  const kept = [];
  for (const j of list) {
    // Inutile s'il existe déjà un trajet qui part plus tard (ou en même temps) et arrive plus tôt (ou en même temps)
    if (kept.some((k) => k.leave >= j.leave && k.arrival <= j.arrival)) continue;
    kept.push(j);
    if (kept.length >= PLAN.results) break;
  }
  return kept;
}

// ---------- Affichage ----------

const WALK_SVG = `<svg class="ico walk-ico"><use href="#i-walk"/></svg>`;
const MODE_LABELS = { bus: "Bus", bike: "Vélo Optymo", car: "Autopartage", walk: "À pied", ownbike: "Mon vélo", owncar: "Ma voiture" };

// « 13 min · 1,0 km »
function legSize(leg) {
  return `${leg.minutes} min · ${formatDistance(legMeters(leg))}`;
}

function legHtml(leg) {
  if (leg.type === "walk") {
    const target = leg.toName ? ` jusqu'à ${escapeHtml(leg.toName)}` : leg.transfer ? "" : " jusqu'à l'arrivée";
    return `<li class="leg leg-walk"><span class="leg-ico">${WALK_SVG}</span><span>${leg.transfer ? "Correspondance : " : ""}À pied${target}
      <small>${legSize(leg)}</small></span></li>`;
  }
  if (leg.type === "bus") {
    return `<li class="leg leg-bus">${badgeHtml(state.routesById[leg.routeId])}<span>
      <b>${formatTime(leg.depart)}</b> ${escapeHtml(leg.fromName)} → <b>${formatTime(leg.arrive)}</b> ${escapeHtml(leg.toName)}
      <small>direction ${escapeHtml(leg.headsign)} · ${leg.stopsCount} arrêt${leg.stopsCount > 1 ? "s" : ""}
        · ${Math.round((leg.arrive - leg.depart) / 60000)} min · ${formatDistance(legMeters(leg))}${leg.live ? " · temps réel" : ""}</small></span></li>`;
  }
  if (leg.own) {
    return `<li class="leg"><span class="leg-ico">${leg.type === "bike" ? BIKE_SVG : CAR_SVG}</span><span>
      ${leg.type === "bike" ? "À vélo" : "En voiture"} jusqu'à l'arrivée<small>${legSize(leg)}</small></span></li>`;
  }
  if (leg.type === "bike") {
    return `<li class="leg leg-bike"><span class="leg-ico">${BIKE_SVG}</span><span>Vélo Optymo :
      ${escapeHtml(leg.fromName)} → ${escapeHtml(leg.toName)}
      <small>${legSize(leg)} · en ce moment : ${leg.bikes} vélo${leg.bikes > 1 ? "s" : ""} au départ · ${leg.docks} place${leg.docks > 1 ? "s" : ""} libre${leg.docks > 1 ? "s" : ""} à l'arrivée</small></span></li>`;
  }
  return `<li class="leg leg-car"><span class="leg-ico">${CAR_SVG}</span><span>Autopartage : ${escapeHtml(leg.model)}
    <small>${legSize(leg)} · station près de ${escapeHtml(leg.near)} · réservation obligatoire, à rendre à sa station</small></span></li>`;
}

function journeyHtml(j, index, now) {
  const duration = Math.round((j.arrival - j.leave) / 60000);
  const leaveIn = Math.round((j.leave - now) / 60000);
  const distance = formatDistance(journeyMeters(j));
  const modes = j.legs.filter((l) => l.type !== "walk").map((l) =>
    l.type === "bus" ? badgeHtml(state.routesById[l.routeId]) : `<span class="mode-pill">${l.type === "bike" ? BIKE_SVG : CAR_SVG}</span>`).join("›");
  const title = j.mode === "bus" ? (j.transfers ? `${j.transfers} correspondance${j.transfers > 1 ? "s" : ""}` : "Direct") : MODE_LABELS[j.mode];
  const showLeave = j.mode === "bus" && leaveIn >= 0 && leaveIn < 12 * 60; // pas de « partir dans 32 h »
  return `<li class="journey" data-index="${index}">
    <div class="journey-head">
      <span class="journey-modes">${modes || `<span class="mode-pill">${WALK_SVG}</span>`}</span>
      <span class="journey-duration">${duration} min <small>${distance}</small></span>
    </div>
    <div class="journey-times"><b>${dayLabel(j.leave) ? `${dayLabel(j.leave)} ` : ""}${formatTime(j.leave)} → ${formatTime(j.arrival)}</b> · ${title}
      ${showLeave ? ` · partir ${countdown(leaveIn)}` : ""}
      ${j.cost !== undefined ? ` · ≈ ${euros(j.cost)}` : ""}</div>
    <ul class="legs">${j.legs.filter((l) => l.minutes !== 0 || l.type !== "walk").map(legHtml).join("")}</ul>
    <div class="journey-actions">
      <span class="journey-hint"><svg class="ico"><use href="#i-map"/></svg>Voir sur la carte</span>
      <a class="journey-gmaps" href="${googleMapsUrl(j)}" target="_blank" rel="noopener"><svg class="ico"><use href="#i-pin"/></svg>Google Maps</a>
    </div>
  </li>`;
}

function showJourneyOnMap(j) {
  planner.layer.clearLayers();
  const bounds = [];
  // Liseré blanc sous chaque tronçon : l'itinéraire ressort au-dessus du réseau affiché
  const add = (layer, points) => {
    L.polyline(layer.getLatLngs(), { color: "#fff", weight: layer.options.weight + 6, opacity: 0.95 }).addTo(planner.layer);
    layer.addTo(planner.layer);
    bounds.push(...points);
  };
  const pt = (p) => [p.lat, p.lon];
  for (const leg of j.legs) {
    // Tout en bleu : trait plein pour bus / vélo / voiture, pointillés ronds pour la marche
    if (leg.type === "bus") {
      const path = leg.path || leg.stopsPath;
      add(L.polyline(path, { color: ROUTE_BLUE, weight: 7, opacity: 1 }), path);
      // Arrêts de montée et de descente
      for (const s of [path[0], path[path.length - 1]]) {
        L.circleMarker(s, { radius: 5, color: ROUTE_BLUE, weight: 3, fillColor: "#fff", fillOpacity: 1 }).addTo(planner.layer);
      }
    } else {
      const [a, b] = legEnds(leg);
      if (!a || !b) continue;
      const path = leg.path || [pt(a), pt(b)]; // vrai chemin si disponible, sinon ligne droite
      const style = leg.type === "walk"
        ? { color: ROUTE_BLUE, weight: 5, dashArray: "1 9", lineCap: "round" }
        : { color: ROUTE_BLUE, weight: 6, dashArray: leg.path ? null : "10 8" };
      if (leg.type === "walk") { // pas de liseré blanc : les pointillés restent nets
        L.polyline(path, style).addTo(planner.layer);
        bounds.push(...path);
      } else {
        add(L.polyline(path, style), path);
      }
    }
  }
  L.circleMarker(pt(j.legs[0].from || planner.from), { radius: 8, color: ROUTE_BLUE, weight: 4, fillColor: "#fff", fillOpacity: 1 })
    .bindTooltip("Départ").addTo(planner.layer);
  L.circleMarker(pt(planner.to), { radius: 9, color: "#fff", weight: 3, fillColor: "#D93025", fillOpacity: 1 })
    .bindTooltip("Arrivée").addTo(planner.layer);
  const minutes = Math.round((j.arrival - j.leave) / 60000);
  $("plan-clear").innerHTML = `<svg class="ico"><use href="#i-x"/></svg><b>${minutes} min</b> · ${formatDistance(journeyMeters(j))}
    · ${formatTime(j.leave)} → ${formatTime(j.arrival)}`;
  planner.layer.addTo(map);
  showView("map");
  closeSheet();
  if (bounds.length) map.fitBounds(bounds, { paddingTopLeft: [30, 190], paddingBottomRight: [30, 110] }) // place pour la barre du haut et les onglets;
  $("plan-clear").hidden = false;
}

function planWhen() {
  const now = new Date();
  const value = $("plan-when").value === "at" ? $("plan-time").value : ""; // "HH:MM", ou "" = maintenant
  if (!value) return now;
  const [h, m] = value.split(":").map(Number);
  const day = Number($("plan-day").value) || 0; // 0 = aujourd'hui, 1 = demain…
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, h, m);
}

// Liste des jours : Aujourd'hui, Demain, puis les 5 jours suivants (« lun. 14 déc. »)
function fillPlanDays() {
  const select = $("plan-day");
  const now = new Date();
  select.innerHTML = "";
  for (let i = 0; i < 7; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const label = i === 0 ? "Aujourd'hui" : i === 1 ? "Demain"
      : d.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
    select.add(new Option(label, String(i)));
  }
}

// « Demain », « lun. 14 déc. », ou rien si c'est aujourd'hui
function dayLabel(date) {
  const now = new Date();
  const days = Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate())
    - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  if (days === 0) return "";
  if (days === 1) return "Demain";
  return date.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
}

let plannerRun = 0;

async function runPlanner() {
  const out = $("plan-results");
  const run = ++plannerRun;
  if (!planner.from || !planner.to) {
    out.innerHTML = `<li class="empty">${planner.from ? "Où veux-tu aller ? Tape une adresse, un lieu ou un arrêt, ou touche un lieu enregistré." : "Choisis un départ."}</li>`;
    return;
  }
  // « Ma position » : relue à chaque recherche
  for (const side of ["from", "to"]) {
    if (!planner[side].current) continue;
    out.innerHTML = `<li class="empty">Localisation…</li>`;
    try { planner[side] = await currentPosition(); } catch {
      out.innerHTML = `<li class="empty">Position indisponible : autorise la localisation ou choisis un autre départ.</li>`;
      return;
    }
    if (run !== plannerRun) return;
  }
  if (metersBetween(planner.from, planner.to) < 50) {
    out.innerHTML = `<li class="empty">Le départ et l'arrivée sont au même endroit.</li>`;
    return;
  }
  out.innerHTML = `<li class="empty">Recherche…</li>`;
  const when = planWhen();
  const mode = planner.mode;
  const want = (m) => mode === "all" || mode === m;
  const { from, to } = planner;
  const [bus, bike, car] = await Promise.all([
    want("bus") ? Promise.all([busJourneys(from, to, when), twoTransferJourneys(from, to, when)])
      .then(([simple, more]) => simple.concat(more.filter((j) => !simple.some((s) =>
        s.leave >= j.leave && s.arrival - j.arrival <= 10 * 60000)))) // 2 correspondances : au moins 10 min gagnées
      .catch((err) => { console.error(err); return []; }) : [],
    want("bike") ? bikeJourney(from, to, when) : null,
    want("car") ? carJourney(from, to, when) : null,
  ]);
  if (run !== plannerRun) return; // une autre recherche a été lancée entre-temps
  const list = [...pickBusJourneys(bus), bike, car];
  if (mode === "bike") list.push(ownJourney("bike", from, to, when));
  if (mode === "car") list.push(ownJourney("car", from, to, when));
  if (want("walk")) list.push(walkJourney(from, to, when, mode === "walk" ? 300 : 45));
  planner.results = list.filter(Boolean);
  if (!planner.results.length) {
    out.innerHTML = `<li class="empty">${mode === "bus" || mode === "all"
      ? `Aucun bus dans les 2 prochaines heures (arrêts à plus de ${PLAN.walkMax} m, ou plus de bus à cette heure).`
      : mode === "bike" ? "Aucune station Vélo Optymo avec un vélo libre près du départ."
      : "Aucune voiture d'autopartage disponible près du départ."}</li>`;
    return;
  }
  const results = planner.results;
  const render = () => {
    if (planner.results !== results) return; // une autre recherche a été lancée entre-temps
    sortJourneys(results);
    const now = new Date();
    out.innerHTML = results.map((j, i) => journeyHtml(j, i, now)).join("");
    // Toute la carte du trajet est cliquable (sauf le lien Google Maps, qui garde son rôle)
    for (const card of out.querySelectorAll(".journey")) {
      card.addEventListener("click", (event) => {
        if (event.target.closest("a")) return;
        showJourneyOnMap(results[+card.dataset.index]);
      });
    }
  };
  render(); // tout de suite avec les estimations…
  await refineJourneys(results); // …puis avec les vrais chemins par les rues
  // Une fois mesurés par les rues, certains trajets ne valent plus la peine :
  //  - à pied au-delà de 45 min ;
  //  - en bus avec plus de 20 min de marche (rivière, voie ferrée… à contourner), s'il reste d'autres bus ;
  // et on re-trie les bus (les heures de départ ont pu changer).
  const tooLongWalk = (j) => j.mode === "bus" && j.legs.some((l) => l.type === "walk" && l.minutes > 20);
  const buses = results.filter((j) => j.mode === "bus");
  const goodBuses = buses.filter((j) => !tooLongWalk(j));
  const others = results.filter((j) => j.mode !== "bus"
    && !(j.mode === "walk" && mode !== "walk" && j.arrival - j.leave > 45 * 60000));
  results.splice(0, results.length, ...pickBusJourneys(goodBuses.length ? goodBuses : buses), ...others);
  render();
}

function renderModeTabs() {
  for (const b of document.querySelectorAll("#plan-modes button")) b.classList.toggle("on", b.dataset.mode === planner.mode);
}

// Ouvre l'écran : départ = ma position par défaut (comme dans une appli de cartes)
// Ordre d'affichage : le trajet le plus court d'abord, en avantageant le bus, puis la marche, le vélo, la voiture
// (ex. un bus de 20 min passe avant une voiture de 12 min, mais pas avant une voiture de 5 min)
const MODE_BONUS = { bus: 0, walk: 3, bike: 6, ownbike: 6, car: 10, owncar: 10 };
function sortJourneys(list) {
  const score = (j) => (j.arrival - j.leave) / 60000 + (MODE_BONUS[j.mode] ?? 10);
  list.sort((a, b) => score(a) - score(b) || a.leave - b.leave);
}

function openPlanner(to = null) {
  showView("plan");
  renderPlaceChips();
  if (!planner.from) setPlannerPlace("from", MY_POSITION());
  if (to) setPlannerPlace("to", to);
  else if (!planner.to) { $("plan-to").focus(); runPlanner(); }
}

function setupPlanner() {
  setupPlaceField("from");
  setupPlaceField("to");
  $("plan-swap").addEventListener("click", () => {
    [planner.from, planner.to] = [planner.to, planner.from];
    [$("plan-from").value, $("plan-to").value] = [$("plan-to").value, $("plan-from").value];
    runPlanner();
  });
  $("plan-time").addEventListener("change", runPlanner);
  $("plan-day").addEventListener("change", runPlanner);
  $("plan-when").addEventListener("change", () => {
    const at = $("plan-when").value === "at";
    if (at) fillPlanDays(); // les dates bougent d'un jour à l'autre
    $("plan-time").hidden = !at;
    $("plan-day").hidden = !at;
    if (at && !$("plan-time").value) {
      const now = new Date();
      $("plan-time").value = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    }
    runPlanner();
  });
  for (const b of document.querySelectorAll("#plan-modes button")) {
    b.addEventListener("click", () => {
      planner.mode = b.dataset.mode;
      localStorage.setItem("planMode", planner.mode);
      renderModeTabs();
      runPlanner();
    });
  }
  renderModeTabs();
  // Éditeur de lieu
  attachPlaceSearch($("place-search"), $("place-search-results"), (place) => {
    placeEditor.point = place.current ? null : place;
    if (place.current) {
      currentPosition().then((p) => { placeEditor.point = { ...p, name: "Position enregistrée", current: undefined };
        $("place-search").value = "Position enregistrée"; }).catch(() => alert("Position indisponible."));
    }
  }, { saved: false });
  for (const b of document.querySelectorAll("#place-kinds button")) b.addEventListener("click", () => setPlaceKind(b.dataset.kind));
  $("btn-save-place").addEventListener("click", savePlaceEditor);
  $("btn-delete-place").addEventListener("click", deletePlace);
  $("btn-cancel-place").addEventListener("click", () => $("place-editor").close());
  $("btn-add-place").addEventListener("click", () => openPlaceEditor(null, {}));
  // Fiche d'un arrêt : « Y aller » = itinéraire depuis ma position jusqu'à cet arrêt
  $("btn-go-stop").addEventListener("click", () => {
    const stop = state.currentStop;
    if (!stop) return;
    closeSheet();
    openPlanner({ name: stop.name, lat: stop.lat, lon: stop.lon });
  });
  renderPlaceChips();
  renderPlaceSettings();
  $("chip-plan").addEventListener("click", () => openPlanner());
  $("btn-plan-back").addEventListener("click", () => showView("map"));
  $("plan-clear").addEventListener("click", () => {
    planner.layer.clearLayers();
    map.removeLayer(planner.layer);
    $("plan-clear").hidden = true;
  });
}
