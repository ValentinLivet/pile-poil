// Pile Poil — Écran « Trajet » : trajets choisis par l'utilisateur (A <-> B) et heure limite pour partir.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

// ---------- Écran "Trajet" ----------
// Rien n'est préconfiguré : l'utilisateur crée ses trajets (ex. Maison <-> Travail).
// Un trajet = deux lieux A et B, chacun avec un nom, son arrêt et le temps de marche jusqu'à l'arrêt.
// L'écran montre A -> B ou B -> A (bouton ⇄, sinon selon la position ou l'heure).

const TRIP_SHOWN = 6;      // nombre de bus listés
const DEFAULT_SETTINGS = { margin: 0 }; // ancienne marge de sécurité : désormais incluse dans le temps de marche

function readStorage(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return value === null ? fallback : value;
  } catch {
    return fallback; // localStorage indisponible (navigation privée…) ou données abîmées
  }
}

function writeStorage(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* tant pis : vaut pour cette visite */ }
}

function loadSettings() {
  const saved = readStorage("tripSettings", {});
  return { ...DEFAULT_SETTINGS, margin: Number.isFinite(saved.margin) ? saved.margin : DEFAULT_SETTINGS.margin };
}

function saveSettings() {
  writeStorage("tripSettings", trip.settings);
}

// Durées saisies : « 3:20 » (minutes:secondes), « 3,5 » ou « 5 » (minutes) -> minutes (décimales), ou null si illisible
function parseDuration(text) {
  const t = String(text ?? "").trim().replace(",", ".").replace(/\s*(min|m)\s*/i, ":").replace(/\s*s$/i, "");
  if (t === "" || t === ":") return null;
  const clock = /^(\d{1,2}):(\d{1,2})$/.exec(t);
  const minutes = clock ? Number(clock[1]) + Number(clock[2]) / 60 : /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
  return Number.isFinite(minutes) && minutes <= 60 ? Math.round(minutes * 60) / 60 : null;
}

// Minutes -> « 3 min 20 s » (affichage) ; formatClock -> « 3:20 » ou « 5 » (champs de saisie)
function formatDuration(minutes) {
  const total = Math.round(minutes * 60);
  const m = Math.floor(total / 60), sec = total % 60;
  return sec ? (m ? `${m} min ${sec} s` : `${sec} s`) : `${m} min`;
}

// Champs « min » + « s » (éditeur de trajet) : setDuration remplit (vide si 0), readDuration lit ->
// { minutes, empty, valid }
function setDuration(id, minutes) {
  const total = minutes > 0 ? Math.round(minutes * 60) : null;
  $(id).querySelector(".dur-m").value = total === null ? "" : Math.floor(total / 60);
  $(id).querySelector(".dur-s").value = total === null ? "" : total % 60;
}
function readDuration(id) {
  const mText = $(id).querySelector(".dur-m").value.trim(), sText = $(id).querySelector(".dur-s").value.trim();
  if (mText === "" && sText === "") return { minutes: 0, empty: true, valid: true };
  const m = Number(mText || 0), s = Number(sText || 0);
  const valid = Number.isInteger(m) && Number.isInteger(s) && m >= 0 && s >= 0 && s <= 59 && m * 60 + s <= 3600;
  return { minutes: valid ? Math.round(m * 60 + s) / 60 : 0, empty: false, valid };
}

// Lieu valide = nom texte + arrêt texte + temps pour rejoindre l'arrêt (minutes, secondes possibles) :
// walk = tranquillement (marge comprise), run = en courant, fast = d'un bon pas (0 = pas mesuré, calculé)
function cleanPlace(place, fallbackName) {
  const minutes = (value) => {
    const n = typeof value === "number" ? value : parseDuration(value);
    return Number.isFinite(n) ? Math.max(0, Math.min(60, Math.round(n * 60) / 60)) : 0;
  };
  return {
    name: typeof place?.name === "string" && place.name.trim() ? place.name.trim().slice(0, 30) : fallbackName,
    stop: typeof place?.stop === "string" ? place.stop : "",
    walk: minutes(place?.walk),
    run: minutes(place?.run),
    fast: minutes(place?.fast),
  };
}

// Les 3 niveaux pour rejoindre l'arrêt (en minutes) : tranquille (calm) >= bon pas (fast) >= course (run).
// Course non mesurée : 65 % du temps tranquille ; bon pas non mesuré : milieu entre les deux.
// extra = marche en plus (arrêt voisin pour une correspondance), augmentée dans la même proportion.
const RUN_RATIO = 0.65;
function walkLevels(place, extra = 0) {
  const calm = place.walk;
  const run = place.run > 0 ? Math.min(place.run, calm) : calm * RUN_RATIO;
  const fast = place.fast > 0 ? Math.max(run, Math.min(place.fast, calm)) : (calm + run) / 2;
  const grow = (value) => value + (calm > 0 ? extra * (value / calm) : extra);
  return { calm: calm + extra, fast: grow(fast), run: grow(run), measured: place.run > 0 };
}

// Dernier moment pour partir à chaque niveau (Date) : level = "calm", "fast" ou "run"
function levelTime(bus, level) {
  return new Date(bus.departure.getTime() - bus.levels[level] * 60000);
}

// Les 3 niveaux sous l'heure limite, celui du moment en évidence (« Course » en pointillés si le temps n'est pas mesuré)
function levelsBar(bus, level) {
  const item = (n, label, key) =>
    `<span class="lv-item lv${n}${level === n ? " on" : ""}">${label} <b>${formatTime(levelTime(bus, key))}</b></span>`;
  return `<div class="levels" aria-label="Heures limites selon l'allure">${item(1, "Tranquille", "calm")}${item(2, "Bon pas", "fast")}${item(3, "Course", "run")}</div>`;
}

// Niveau de départ à l'instant now pour un bus : 1 tranquille, 2 d'un bon pas, 3 en courant, 4 trop tard
function leaveLevel(bus, now) {
  const left = bus.departure.getTime() - now.getTime();
  const lv = bus.levels;
  if (left >= lv.calm * 60000) return 1;
  if (left >= lv.fast * 60000) return 2;
  if (left >= lv.run * 60000) return 3;
  return 4;
}

function loadTrips() {
  let trips = readStorage("trips", null);
  if (!Array.isArray(trips)) trips = []; // nouveau téléphone : aucun trajet, l'utilisateur crée les siens
  return trips.filter((x) => x && typeof x.id === "string")
    .map((x) => ({ id: x.id, a: cleanPlace(x.a, "Départ"), b: cleanPlace(x.b, "Arrivée") }));
}

// 2026-12-13 : la marge de sécurité séparée disparaît. Pour ne rien changer aux heures conseillées,
// on l'ajoute une fois au temps pour rejoindre l'arrêt de chaque trajet existant.
function foldMargin(list) {
  if (readStorage("marginFolded", false)) return list;
  const saved = readStorage("tripSettings", {});
  const margin = Number.isFinite(saved.margin) ? saved.margin : 2; // 2 = ancienne valeur par défaut
  if (margin > 0) {
    for (const x of list) for (const side of ["a", "b"]) x[side].walk = Math.min(60, x[side].walk + margin);
    writeStorage("trips", list);
  }
  writeStorage("tripSettings", { ...saved, margin: 0 });
  writeStorage("marginFolded", true);
  return list;
}

function saveTrips() {
  writeStorage("trips", trip.list);
  writeStorage("activeTrip", trip.activeId);
  if (typeof scheduleAlertSync === "function") scheduleAlertSync(); // temps de marche changés → alertes
}

const trip = {
  settings: loadSettings(),
  list: foldMargin(loadTrips()),
  activeId: readStorage("activeTrip", null),
  // Sens : "aller" = A -> B. Par défaut le matin A -> B, l'après-midi B -> A ;
  // dès que la position est connue, autoTripDirection part du lieu le plus proche.
  direction: new Date().getHours() < 12 ? "aller" : "retour",
  directionByUser: false, // true si l'utilisateur a inversé lui-même le sens : on ne le change plus
  lastPosition: null,
  rawCache: {}, // id arrêt -> horaires bruts déjà téléchargés
};

function activeTrip() {
  return trip.list.find((x) => x.id === trip.activeId) || trip.list[0] || null;
}

function stopById(id) {
  return state.stops.find((s) => s.id === id);
}

// Horaires bruts d'un arrêt, téléchargés une seule fois (partagé par la fiche arrêt et l'écran trajet).
// On garde la promesse : deux demandes simultanées ne déclenchent qu'un seul téléchargement.
function loadStopDepartures(stopId) {
  if (!trip.rawCache[stopId]) {
    trip.rawCache[stopId] = loadJson(`data/departures/${stopId}.json`)
      .catch((err) => { delete trip.rawCache[stopId]; throw err; }); // on pourra réessayer
  }
  return trip.rawCache[stopId];
}

// Trouve les bus qui passent à l'arrêt de départ PUIS à l'arrêt d'arrivée (même voyage),
// quelle que soit la ligne, en tenant compte du temps réel quand le bus est suivi.
// Renvoie [{ departure, arrival, scheduled, delay, routeId, headsign }] trié par départ attendu
async function findTrips(fromId, toId, now) {
  const [fromRaw, toRaw] = await Promise.all([loadStopDepartures(fromId), loadStopDepartures(toId)]);
  const arrivals = new Map();
  for (const d of upcomingDepartures(toRaw, now)) arrivals.set(`${d.tripId}|${d.day}`, d.time);
  const fromDeps = upcomingDepartures(fromRaw, now);
  // Un terminus (ou un arrêt « descente seulement ») n'a pas de départ pour ce bus : l'heure d'arrivée
  // se lit alors dans l'horaire complet de la ligne (data/trips/<ligne>.json, comme pour l'itinéraire)
  const toStop = stopById(toId);
  const toQuays = new Set((toStop?.quays || []).map((q) => q.id));
  const needed = new Set(fromDeps.filter((d) => !arrivals.has(`${d.tripId}|${d.day}`) && toStop?.lines.includes(d.routeId))
    .map((d) => d.routeId));
  const routes = new Map();
  for (const r of await Promise.allSettled([...needed].map(ensureRouteTrips))) {
    if (r.status === "fulfilled") routes.set(r.value.routeId, r.value);
  }
  const arrivalFromRoute = (d) => {
    const route = routes.get(d.routeId);
    const t = route && route.trips.find((x) => x.tripId === d.tripId);
    if (!t) return null;
    const i = t.times.findIndex(([s]) => route.stops[s].id === d.quayId);
    if (i < 0) return null;
    for (let j = i + 1; j < t.times.length; j++) {
      if (toQuays.has(route.stops[t.times[j][0]].id)) return new Date(d.time.getTime() + (t.times[j][1] - t.times[i][1]) * 1000);
    }
    return null;
  };
  const trips = [];
  for (const d of fromDeps) {
    const arrivalTime = arrivals.get(`${d.tripId}|${d.day}`) || arrivalFromRoute(d);
    if (!arrivalTime || arrivalTime <= d.time) continue;
    const dep = resolveDeparture(d, now); // null si le bus est déjà passé
    if (!dep) continue;
    const delay = dep.prediction ? dep.prediction.delay : null;
    trips.push({
      departure: dep.expected,
      scheduled: d.time,
      arrival: new Date(arrivalTime.getTime() + (delay || 0) * 1000),
      delay,
      routeId: d.routeId,
      headsign: d.headsign,
      tripId: d.tripId,   // pour retrouver le parcours du bus (alertes avec retard en direct)
      quayId: d.quayId,
    });
  }
  trips.sort((a, b) => a.departure - b.departure);
  // Charge en arrière-plan les horaires détaillés des lignes concernées (pour les prédictions)
  const missing = [...new Set(trips.map((t) => t.routeId))].filter((id) => !routeTrips[id]);
  if (missing.length) preparePredictions(missing).then(() => { if (state.view === "trip") renderTrip(); });
  return trips;
}

// Bus d'un trajet : directs (même bus de bout en bout) ; s'il n'y en a pas dans les 90 prochaines minutes,
// on ajoute les trajets avec 1 ou 2 correspondances (calcul de l'itinéraire, 09b-planner.js), y compris en
// marchant jusqu'à un arrêt voisin. Même format que findTrips, plus :
//   legs (les bus successifs, avec walkBefore = minutes à pied pour changer), transfers,
//   walkFrom / walkTo (minutes à pied en plus si on monte / descend à un arrêt voisin), fromName / toName.
const TRIP_NEAR_RADIUS = 400; // m autour des arrêts du trajet (≈ 6 min à pied)

async function tripBuses(fromId, toId, now) {
  const direct = await findTrips(fromId, toId, now);
  if (direct.some((t) => t.departure - now < 90 * 60000)) return direct;
  let withTransfers = [];
  try { withTransfers = await transferTrips(fromId, toId, now); } catch (err) { console.warn("Correspondances :", err); }
  return [...direct, ...withTransfers].sort((a, b) => a.departure - b.departure);
}

async function transferTrips(fromId, toId, now) {
  const a = stopById(fromId);
  const b = stopById(toId);
  if (!a || !b || a === b) return [];
  const [one, two] = await Promise.all([busJourneys(a, b, now, TRIP_NEAR_RADIUS),
    twoTransferJourneys(a, b, now, TRIP_NEAR_RADIUS)]);
  const items = [...one, ...two].map((j) => {
    // Bus successifs, chacun avec la marche qui le précède (changement d'arrêt)
    const legs = [];
    let walked = 0;
    for (const l of j.legs) {
      if (l.type === "walk") walked += l.minutes;
      else { legs.push({ ...l, walkBefore: legs.length ? walked : 0 }); walked = 0; }
    }
    const first = legs[0];
    const last = legs[legs.length - 1];
    // Marche en plus seulement si on monte (ou descend) ailleurs qu'à l'arrêt du trajet
    const startWalk = j.legs[0].type === "walk" ? j.legs[0].minutes : 0;
    const walkFrom = first.fromName === a.name ? 0 : startWalk;
    const walkTo = last.toName === b.name ? 0 : walked;
    if (legs.length === 1 && !walkFrom && !walkTo) return null; // bus direct : déjà donné par findTrips
    return {
      leave: new Date(first.depart - walkFrom * 60000), // pour trier (pickBusJourneys)
      departure: first.depart, scheduled: first.scheduled, arrival: new Date(last.arrive.getTime() + walkTo * 60000),
      delay: first.live ? (first.depart - first.scheduled) / 1000 : null,
      routeId: first.routeId, headsign: first.headsign, tripId: first.tripId, quayId: first.fromQuay,
      legs, transfers: legs.length - 1, walkFrom, walkTo, fromName: first.fromName, toName: last.toName,
    };
  }).filter(Boolean);
  return pickBusJourneys(items);
}

// Pastilles des lignes d'un trajet : « 3 » ou « 3 › 23 »
function tripBadges(t) {
  const legs = t.legs || [{ routeId: t.routeId }];
  return legs.map((l) => badgeHtml(state.routesById[l.routeId])).join(`<span class="leg-sep">›</span>`);
}

// « → Gare TGV » ou « 3 min à pied jusqu'à Foch · changement à République »
function tripVia(t) {
  return escapeHtml(tripViaText(t));
}

function tripViaText(t) {
  if (!t.legs) return `→ ${t.headsign}`;
  const parts = [];
  if (t.walkFrom) parts.push(`${t.walkFrom} min à pied jusqu'à ${t.fromName}`);
  const changes = t.legs.slice(1).map((l, i) => `${t.legs[i].toName}${l.walkBefore ? ` (${l.walkBefore} min à pied)` : ""}`);
  parts.push(changes.length ? `changement à ${changes.join(" puis ")}` : `→ ${t.headsign}`);
  if (t.walkTo) parts.push(`descente à ${t.toName}, puis ${t.walkTo} min à pied`);
  return parts.join(" · ");
}

// Marche et vélo entre les deux arrêts (estimation à vol d'oiseau × détour des rues)
function walkBikeMinutes(fromId, toId) {
  const a = stopById(fromId);
  const b = stopById(toId);
  if (!a || !b) return null;
  const meters = metersBetween(a, b) * PLAN.detour;
  return { walk: Math.max(1, Math.round(meters / PLAN.walkSpeed)), bike: Math.max(2, Math.round(meters / PLAN.bikeSpeed)) };
}

function walkBikeHtml(wb, busArrival, now) {
  if (!wb) return "";
  const faster = wb.walk <= 45 && (!busArrival || now.getTime() + wb.walk * 60000 <= busArrival.getTime());
  return `<div class="leave-alt${faster ? " faster" : ""}">
    <span><svg class="ico"><use href="#i-walk"/></svg>${faster ? "<b>Plus rapide à pied</b> : " : "À pied "}≈ ${wb.walk} min</span>
    <span><svg class="ico"><use href="#i-bike"/></svg>à vélo ≈ ${wb.bike} min</span></div>`;
}

// "annoncé 14:37 · +3 min" ou "horaire théorique"
function tripDelayHtml(t) {
  if (t.delay === null) return `<span class="theoretical">horaire théorique</span>`;
  return `<span class="delay ${delayClass(t.delay)}">temps réel · ${delayText(t.delay)}</span>`
    + (Math.round(t.delay / 60) !== 0 ? ` · annoncé ${formatTime(t.scheduled)}` : "");
}

function minutesBetween(later, earlier) {
  return Math.round((later - earlier) / 60000);
}

function countdown(minutes) {
  if (minutes <= 0) return "maintenant";
  // Espaces insécables : « 11 h 52 » ne se coupe jamais en fin de ligne
  if (minutes < 60) return `dans\u00a0${minutes}\u00a0min`;
  return `dans\u00a0${Math.floor(minutes / 60)}\u00a0h\u00a0${String(minutes % 60).padStart(2, "0")}`;
}

// Onglets des trajets (affichés s'il y en a plusieurs)
function renderTripTabs() {
  const tabs = $("trip-tabs");
  tabs.hidden = trip.list.length < 2;
  const current = activeTrip();
  tabs.innerHTML = "";
  for (const x of trip.list) {
    const button = document.createElement("button");
    button.textContent = `${x.a.name} ⇄ ${x.b.name}`;
    button.classList.toggle("active", x === current);
    button.addEventListener("click", () => {
      trip.activeId = x.id;
      trip.directionByUser = false;
      saveTrips();
      if (trip.lastPosition) autoTripDirection(trip.lastPosition, false);
      renderTrip();
    });
    tabs.appendChild(button);
  }
}

async function renderTrip() {
  renderStartSteps(); // liste « Bien démarrer » (09f-onboarding.js)
  renderTripTabs();
  renderTraffic(); // bandeau info trafic : dépend du trajet affiché
  const current = activeTrip();
  const ready = current && stopById(current.a.stop) && stopById(current.b.stop);
  $("trip-empty").hidden = Boolean(ready);
  $("trip-content").hidden = !ready;
  $("btn-swap").hidden = !ready;
  $("btn-edit-trip").hidden = !ready;
  if (!ready) {
    $("trip-route").textContent = "Trajet";
    $("trip-main").innerHTML = "";
    return;
  }
  renderScheduleCard(); // emploi du temps : prochain aller / retour (09c-schedule.js)
  const aller = trip.direction === "aller";
  const from = aller ? current.a : current.b;
  const to = aller ? current.b : current.a;
  const fromId = from.stop;
  const toId = to.stop;
  const fromName = stopById(fromId).name;

  $("trip-route").textContent = `${from.name} → ${to.name}`;

  const now = new Date();
  let trips;
  try {
    trips = await tripBuses(fromId, toId, now);
  } catch (err) {
    console.error(err);
    $("trip-main").innerHTML = `<p class="leave leave-label">Impossible de charger les horaires.</p>`;
    return;
  }

  // Heure limite pour partir = départ du bus - temps pour rejoindre l'arrêt (marge comprise)
  const withLeave = trips.map((t) => {
    const levels = walkLevels(from, t.walkFrom || 0);
    return { ...t, levels, leave: new Date(t.departure - levels.calm * 60000), leaveRun: new Date(t.departure - levels.run * 60000) };
  });
  // Le prochain bus qu'on peut encore attraper en partant maintenant, même en courant
  const catchable = withLeave.filter((t) => t.leaveRun >= now - 30000);
  const next = catchable[0];

  const wb = walkBikeMinutes(fromId, toId);
  if (!next) {
    $("trip-main").innerHTML = `<div class="leave"><p class="leave-label">${trips.length || fromId === toId
      ? "Aucun bus prévu d'ici demain."
      : "Aucun bus entre ces deux arrêts, même avec correspondance."}</p>${walkBikeHtml(wb, null, now)}</div>`;
    $("trip-list").innerHTML = "";
    return;
  }

  const leaveIn = minutesBetween(next.leave, now);
  const level = leaveLevel(next, now);
  $("trip-main").innerHTML = `
    <div class="leave lv${level}">
      <div class="leave-label">Pars de « ${escapeHtml(from.name)} » avant</div>
      <div class="leave-time">${formatTime(next.leave)}</div>
      <span class="leave-chip">${level === 1 ? (leaveIn <= 1 ? "Pars maintenant !" : countdown(leaveIn))
        : level === 2 ? "Presse-toi : d'un bon pas !" : "Cours ! Dernier moment"}</span>
      ${levelsBar(next, level)}
      <div class="leave-bus">
        ${tripBadges(next)}
        <span>${tripVia(next)}</span>
      </div>
      <div class="leave-detail">
        Bus à <strong>${formatTime(next.departure)}</strong> à ${next.fromName ? escapeHtml(next.fromName) : fromName}
        · arrivée <strong>${formatTime(next.arrival)}</strong>
        (${minutesBetween(next.arrival, next.departure)} min)
      </div>
      <div class="leave-live">${tripDelayHtml(next)}</div>
      ${walkBikeHtml(wb, next.arrival, now)}
    </div>`;

  // Bus suivants
  const list = $("trip-list");
  list.innerHTML = "";
  for (const t of catchable.slice(1, TRIP_SHOWN)) {
    const lv = leaveLevel(t, now);
    const late = lv > 1; // seulement attrapable d'un bon pas ou en courant
    const li = document.createElement("li");
    li.className = late ? "late" : "";
    li.innerHTML = `
      <span class="trip-badges">${tripBadges(t)}</span>
      <span class="trip-times">
        <strong class="${t.delay === null ? "" : `live ${delayClass(t.delay)}`}">${formatTime(t.departure)}</strong>
        → ${formatTime(t.arrival)}
        <small>${t.legs ? `${tripVia(t)} · ` : ""}${lv === 3 ? `en courant, avant ${formatTime(levelTime(t, "run"))}` : lv === 2 ? `d'un bon pas, avant ${formatTime(levelTime(t, "fast"))}` : `partir avant ${formatTime(t.leave)}`}
          · ${tripDelayHtml(t)}</small>
      </span>
      <span class="trip-in">${countdown(minutesBetween(t.departure, now))}</span>`;
    makeClickable(li, () => openTripBus(fromId, t.routeId));
    list.appendChild(li);
  }
}

// Toucher un bus de la liste : fiche de l'arrêt de départ sur la carte, limitée à la ligne de ce bus
async function openTripBus(stopId, routeId) {
  const stop = stopById(stopId);
  if (!stop) return;
  showView("map");
  await openStop(stop);
  if (state.currentStop === stop && stop.lines.length > 1) {
    state.lineFilter = routeId;
    renderFilters();
    renderDepartures();
  }
}

// Prochains passages à chaque arrêt favori (3 par arrêt, limités aux lignes favorites
// si l'arrêt en dessert au moins une)
const FAV_STOP_SHOWN = 3;

async function renderFavoriteStops() {
  const container = $("fav-stops");
  const stops = favorites.stops.map((id) => state.stops.find((s) => s.id === id)).filter(Boolean);
  if (stops.length === 0) {
    container.innerHTML = `<p class="card empty fav-empty">Touche l'étoile dans la fiche d'un arrêt pour voir ici ses prochains passages.</p>`;
    return;
  }
  const now = new Date();
  const missing = [...new Set(stops.flatMap((s) => s.lines))].filter((id) => !routeTrips[id]);
  if (missing.length) preparePredictions(missing).then(() => { if (state.view === "favs") renderFavoriteStops(); });

  const cards = await Promise.all(stops.map(async (stop) => {
    let raw;
    try {
      raw = await loadStopDepartures(stop.id);
    } catch {
      return `<div class="fav-card"><strong>${escapeHtml(stop.name)}</strong><p class="empty">Horaires indisponibles</p></div>`;
    }
    const favLines = stop.lines.filter((id) => isFavorite("lines", id));
    const deps = upcomingDepartures(raw, now)
      .filter((d) => favLines.length === 0 || favLines.includes(d.routeId))
      .map((d) => resolveDeparture(d, now))
      .filter(Boolean)
      .sort((a, b) => a.expected - b.expected)
      .slice(0, FAV_STOP_SHOWN);
    const rows = deps.map((d) => {
      const minutes = Math.round((d.expected - now) / 60000);
      const relative = minutes <= 0 ? "maintenant" : countdown(minutes);
      return `<li>${badgeHtml(state.routesById[d.routeId])}
        <span class="dest">→ ${escapeHtml(d.headsign)}</span>
        <span class="time">${timeHtml(d, relative)}</span></li>`;
    }).join("");
    return `<div class="fav-card" data-stop="${stop.id}">
      <div class="fav-card-head"><strong>${escapeHtml(stop.name)}</strong>
        <span class="city">${favLines.length ? "lignes favorites" : "toutes lignes"}</span></div>
      <ul class="departures">${rows || `<li><span class="empty">Aucun passage prévu.</span></li>`}</ul>
    </div>`;
  }));
  container.innerHTML = cards.join("");
  // Toucher une carte ouvre l'arrêt sur la carte
  for (const card of container.querySelectorAll(".fav-card[data-stop]")) {
    makeClickable(card, () => {
      showView("map");
      openStop(state.stops.find((s) => s.id === card.dataset.stop));
    });
  }
}

// Lignes favorites : toucher une ligne l'affiche sur la carte et cadre son tracé
function renderFavoriteLines() {
  const list = $("fav-lines");
  const routes = state.routes.filter((r) => isFavorite("lines", r.id))
    .sort((a, b) => a.short.localeCompare(b.short, "fr", { numeric: true }));
  if (routes.length === 0) {
    list.innerHTML = `<li class="empty">Touche l'étoile d'une ligne (onglet Arrêts › Lignes) pour la suivre ici.</li>`;
    return;
  }
  list.innerHTML = "";
  for (const route of routes) {
    const li = document.createElement("li");
    const disrupted = alertsForShorts(new Set([route.short])).length > 0;
    li.innerHTML = `
      <div class="line-row">${badgeHtml(route)}<span class="line-name">${escapeHtml(route.long)}</span>
        ${disrupted ? `<span class="line-alert" title="Perturbation en cours"><svg class="ico"><use href="#i-alert"/></svg></span>` : ""}</div>
      <button class="icon-btn star on" aria-label="Retirer des favoris">${starHtml()}</button>`;
    li.querySelector(".line-row").addEventListener("click", () => {
      setRouteVisible(route.id, true);
      renderStops();
      renderBuses();
      renderLineList();
      showView("map");
      closeSheet();
      map.fitBounds(state.routeLayers[route.id].getBounds(), { padding: [30, 30] });
    });
    li.querySelector(".star").addEventListener("click", () => {
      toggleFavorite("lines", route.id);
      renderLineList();
    });
    list.appendChild(li);
  }
}

function renderFavorites() {
  renderFavoriteStops();
  renderFavoriteLines();
}

// ---------- Réglages des trajets ----------

function renderTripSettings() {
  const list = $("trip-settings-list");
  list.innerHTML = "";
  if (!trip.list.length) {
    list.innerHTML = `<p class="empty settings-about">Aucun trajet pour l'instant.</p>`;
  }
  for (const x of trip.list) {
    const row = document.createElement("button");
    row.className = "settings-row trip-row";
    const stopName = (id) => escapeHtml(stopById(id)?.name || "arrêt ?");
    row.innerHTML = `<span>${escapeHtml(x.a.name)} ⇄ ${escapeHtml(x.b.name)}
      <small>${stopName(x.a.stop)} ⇄ ${stopName(x.b.stop)} · arrêt à ${formatDuration(x.a.walk)} / ${formatDuration(x.b.walk)}</small></span>
      <span class="trip-row-edit">Modifier</span>`;
    row.addEventListener("click", () => openTripEditor(x));
    list.appendChild(row);
  }
}

// Champ de recherche d'arrêt avec suggestions (éditeur de trajet)
function setupStopPicker(input, results, onPick) {
  const show = () => {
    const query = normalize(input.value.trim());
    results.innerHTML = "";
    if (query.length < 2) return;
    const matches = state.stops.filter((s) => normalize(s.name).includes(query))
      .sort((x, y) => y.departures - x.departures).slice(0, 6);
    for (const stop of matches) {
      const li = document.createElement("li");
      li.innerHTML = `${escapeHtml(stop.name)} <span class="city">· ${escapeHtml(stop.city)}</span>
        <span class="badges">${stop.lines.map((id) => badgeHtml(state.routesById[id])).join("")}</span>`;
      makeClickable(li, () => {
        input.value = stop.name;
        results.innerHTML = "";
        onPick(stop);
      });
      results.appendChild(li);
    }
  };
  input.addEventListener("input", () => { onPick(null); show(); });
  input.addEventListener("focus", show);
}

const editor = { trip: null, stops: { a: null, b: null } };

function openTripEditor(existing) {
  editor.trip = existing;
  const x = existing || { a: { name: "", stop: "", walk: 5 }, b: { name: "", stop: "", walk: 5 } };
  for (const side of ["a", "b"]) {
    const stop = stopById(x[side].stop) || null;
    editor.stops[side] = stop;
    $(`trip-${side}-name`).value = x[side].name;
    $(`trip-${side}-stop`).value = stop ? stop.name : "";
    setDuration(`trip-${side}-walk`, x[side].walk);
    setDuration(`trip-${side}-run`, x[side].run);
    setDuration(`trip-${side}-fast`, x[side].fast);
    $(`trip-${side}-levels`).open = Boolean(x[side].run || x[side].fast);
    $(`trip-${side}-results`).innerHTML = "";
  }
  $("trip-editor-title").textContent = existing ? "Modifier le trajet" : "Nouveau trajet";
  $("btn-delete-trip").hidden = !existing;
  $("trip-editor-error").textContent = "";
  $("trip-editor").showModal();
  prefillTripFromPlaces(!existing); // lieux enregistrés : pastilles + Maison ⇄ Travail pré-rempli (09b-planner.js)
}

function saveTripEditor() {
  const places = {};
  for (const side of ["a", "b"]) {
    const name = $(`trip-${side}-name`).value.trim();
    const stop = editor.stops[side];
    if (!stop) {
      $("trip-editor-error").textContent = "Choisis un arrêt dans la liste pour chaque lieu.";
      return;
    }
    // Temps saisis en minutes et secondes ; vide = non mesuré (marche : 0, course et bon pas : calculés)
    const times = {};
    for (const key of ["walk", "run", "fast"]) {
      const value = readDuration(`trip-${side}-${key}`);
      if (!value.valid) {
        $("trip-editor-error").textContent = "Temps illisible : minutes entre 0 et 60, secondes entre 0 et 59.";
        return;
      }
      times[key] = value.minutes;
    }
    if (times.run && times.run > times.walk && times.walk) {
      $("trip-editor-error").textContent = "En courant, tu vas plus vite qu'en marchant : le temps de course doit être plus court.";
      return;
    }
    places[side] = cleanPlace({ name: name || stop.name, stop: stop.id, ...times }, stop.name);
  }
  if (places.a.stop === places.b.stop) {
    $("trip-editor-error").textContent = "Les deux arrêts doivent être différents.";
    return;
  }
  if (editor.trip) Object.assign(editor.trip, places);
  else {
    const created = { id: `t${Date.now()}`, ...places };
    trip.list.push(created);
    trip.activeId = created.id;
    trip.direction = "aller";
    trip.directionByUser = false;
  }
  saveTrips();
  $("trip-editor").close();
  renderTripSettings();
  renderTrip();
}

function deleteTrip() {
  if (!editor.trip || !confirm(`Supprimer le trajet « ${editor.trip.a.name} ⇄ ${editor.trip.b.name} » ?`)) return;
  trip.list = trip.list.filter((x) => x !== editor.trip);
  saveTrips();
  $("trip-editor").close();
  renderTripSettings();
  renderTrip();
}

function setupTrip() {
  renderTripSettings();
  // Bouton ⇄ : inverse le sens (A -> B / B -> A)
  $("btn-swap").addEventListener("click", () => {
    trip.direction = trip.direction === "aller" ? "retour" : "aller";
    trip.directionByUser = true;
    renderTrip();
  });
  for (const side of ["a", "b"]) {
    setupStopPicker($(`trip-${side}-stop`), $(`trip-${side}-results`), (stop) => { editor.stops[side] = stop; });
  }
  $("btn-new-trip").addEventListener("click", () => openTripEditor(null));
  $("btn-add-trip").addEventListener("click", () => openTripEditor(null));
  $("btn-edit-trip").addEventListener("click", () => openTripEditor(activeTrip()));
  $("btn-save-trip").addEventListener("click", saveTripEditor);
  $("btn-cancel-trip").addEventListener("click", () => $("trip-editor").close());
  $("btn-delete-trip").addEventListener("click", deleteTrip);
  $("btn-trip-map").addEventListener("click", () => {
    const current = activeTrip();
    if (!current) return;
    showView("map");
    openStop(stopById(trip.direction === "aller" ? current.a.stop : current.b.stop));
  });
  // Met à jour le compte à rebours toutes les 30 s
  setInterval(() => { if (state.view === "trip" && !document.hidden) renderTrip(); }, 30000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && state.view === "trip") renderTrip(); });
}

// Choisit le sens du trajet selon la position : on part du lieu dont l'arrêt est le plus proche
function autoTripDirection([lat, lon], render = true) {
  trip.lastPosition = [lat, lon];
  if (trip.directionByUser) return;
  const current = activeTrip();
  const a = current && stopById(current.a.stop);
  const b = current && stopById(current.b.stop);
  if (!a || !b) return;
  const distance = (s) => Math.hypot((s.lat - lat) * LAT_M, (s.lon - lon) * LON_M);
  const direction = distance(b) < distance(a) ? "retour" : "aller";
  if (direction !== trip.direction) {
    trip.direction = direction;
    if (render && state.view === "trip") renderTrip();
  }
}
