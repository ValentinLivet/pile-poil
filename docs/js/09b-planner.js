// Pile Poil — Recherche d'itinéraire : bus (direct ou 1 correspondance), vélo en libre-service, autopartage, marche.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.
//
// Tout est calculé dans le téléphone, à partir des horaires théoriques (data/trips) corrigés par le temps
// réel quand le bus est suivi. Les adresses sont trouvées par la Base Adresse Nationale (api-adresse.data.gouv.fr,
// service public gratuit, sans clé) ; seul le texte tapé lui est envoyé.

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
const BELFORT_CENTER = { lat: 47.6387, lon: 6.8629 };

const planner = {
  from: null, // { name, lat, lon }
  to: null,
  results: [],
  layer: L.layerGroup(),
};

function metersBetween(a, b) {
  return Math.hypot((a.lat - b.lat) * LAT_M, (a.lon - b.lon) * LON_M);
}

function walkMinutes(meters) {
  return Math.max(1, Math.round((meters * PLAN.detour) / PLAN.walkSpeed));
}

// ---------- Champs Départ / Arrivée (arrêts, adresses, ma position) ----------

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

function currentPosition() {
  if (userMarker) {
    const ll = userMarker.getLatLng();
    return Promise.resolve({ name: "Ma position", lat: ll.lat, lon: ll.lng });
  }
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) { reject(new Error("Géolocalisation indisponible")); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ name: "Ma position", lat: pos.coords.latitude, lon: pos.coords.longitude }),
      (err) => reject(err), { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
  });
}

function setupPlaceField(side) {
  const input = $(`plan-${side}`);
  const list = $(`plan-${side}-results`);
  let timer = null;
  let requestId = 0;

  const choose = (place) => {
    planner[side] = place;
    input.value = place.name;
    list.innerHTML = "";
  };
  const option = (html, onClick) => {
    const li = document.createElement("li");
    li.innerHTML = html;
    li.addEventListener("click", onClick);
    list.appendChild(li);
  };
  const render = async () => {
    const query = input.value.trim();
    const id = ++requestId;
    list.innerHTML = "";
    option(`<svg class="ico"><use href="#i-locate"/></svg> Ma position`, async () => {
      try { choose(await currentPosition()); } catch { alert("Position indisponible."); }
    });
    if (query.length < 2) return;
    const q = normalize(query);
    const stops = state.stops.filter((s) => normalize(s.name).includes(q))
      .sort((a, b) => b.departures - a.departures).slice(0, 4);
    for (const stop of stops) {
      option(`<span class="plan-kind">Arrêt</span> ${escapeHtml(stop.name)} <span class="city">· ${escapeHtml(stop.city)}</span>`,
        () => choose({ name: stop.name, lat: stop.lat, lon: stop.lon }));
    }
    if (query.length < 3) return;
    let addresses = [];
    try { addresses = await searchAddresses(query); } catch { /* hors ligne : arrêts seulement */ }
    if (id !== requestId) return; // l'utilisateur a continué à taper
    for (const address of addresses) {
      option(`<span class="plan-kind">Adresse</span> ${escapeHtml(address.name)}`, () => choose(address));
    }
  };
  input.addEventListener("input", () => {
    planner[side] = null;
    clearTimeout(timer);
    timer = setTimeout(render, 250); // on attend la fin de la frappe avant d'interroger les adresses
  });
  input.addEventListener("focus", render);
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

async function busJourneys(from, to, when) {
  const startQuays = quaysNear(from, PLAN.walkMax);
  const endQuays = quaysNear(to, PLAN.walkMax);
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
              ...(best.n.walk ? [{ type: "walk", minutes: best.n.walk, toName: best.n.stop.name, transfer: true }] : []),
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

function busLeg(entry, from, to, depart, arrive) {
  const { route, trip } = entry;
  const stops = trip.times.slice(from, to + 1).map(([index]) => route.stops[index]);
  return {
    type: "bus", routeId: route.routeId, headsign: trip.headsign, depart, arrive,
    live: liveDelay(trip.tripId, entry.offset) !== null,
    fromName: stops[0].name, toName: stops[stops.length - 1].name, stopsCount: stops.length - 1,
    path: stops.map((s) => [s.y / LAT_M, s.x / LON_M]),
  };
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

function walkJourney(from, to, when) {
  const minutes = walkMinutes(metersBetween(from, to));
  if (minutes > 45) return null;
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

const MODE_LABELS = { bus: "Bus", bike: "Vélo Optymo", car: "Autopartage", walk: "À pied" };

function legHtml(leg) {
  if (leg.type === "walk") {
    const target = leg.toName ? ` jusqu'à ${escapeHtml(leg.toName)}` : leg.transfer ? "" : " jusqu'à l'arrivée";
    return `<li class="leg leg-walk"><span class="leg-ico">🚶</span><span>${leg.transfer ? "Correspondance : " : ""}${leg.minutes} min à pied${target}</span></li>`;
  }
  if (leg.type === "bus") {
    return `<li class="leg leg-bus">${badgeHtml(state.routesById[leg.routeId])}<span>
      <b>${formatTime(leg.depart)}</b> ${escapeHtml(leg.fromName)} → <b>${formatTime(leg.arrive)}</b> ${escapeHtml(leg.toName)}
      <small>direction ${escapeHtml(leg.headsign)} · ${leg.stopsCount} arrêt${leg.stopsCount > 1 ? "s" : ""}${leg.live ? " · temps réel" : ""}</small></span></li>`;
  }
  if (leg.type === "bike") {
    return `<li class="leg leg-bike"><span class="leg-ico">${BIKE_SVG}</span><span>${leg.minutes} min à vélo :
      ${escapeHtml(leg.fromName)} → ${escapeHtml(leg.toName)}
      <small>en ce moment : ${leg.bikes} vélo${leg.bikes > 1 ? "s" : ""} au départ · ${leg.docks} place${leg.docks > 1 ? "s" : ""} libre${leg.docks > 1 ? "s" : ""} à l'arrivée</small></span></li>`;
  }
  return `<li class="leg leg-car"><span class="leg-ico">${CAR_SVG}</span><span>${leg.minutes} min en voiture (${leg.km.toFixed(1)} km)
    <small>${escapeHtml(leg.model)} · station près de ${escapeHtml(leg.near)} · réservation obligatoire, à rendre à sa station</small></span></li>`;
}

function journeyHtml(j, index, now) {
  const duration = Math.round((j.arrival - j.leave) / 60000);
  const leaveIn = Math.round((j.leave - now) / 60000);
  const modes = j.legs.filter((l) => l.type !== "walk").map((l) =>
    l.type === "bus" ? badgeHtml(state.routesById[l.routeId]) : `<span class="mode-pill">${l.type === "bike" ? BIKE_SVG : CAR_SVG}</span>`).join("›");
  const title = j.mode === "bus" ? (j.transfers ? "1 correspondance" : "Direct") : MODE_LABELS[j.mode];
  return `<li class="journey" data-index="${index}">
    <div class="journey-head">
      <span class="journey-modes">${modes || "🚶"}</span>
      <span class="journey-duration">${duration} min</span>
    </div>
    <div class="journey-times"><b>${formatTime(j.leave)} → ${formatTime(j.arrival)}</b> · ${title}
      ${j.mode === "bus" ? ` · partir ${countdown(leaveIn)}` : ""}
      ${j.cost !== undefined ? ` · ≈ ${euros(j.cost)}` : ""}</div>
    <ul class="legs">${j.legs.filter((l) => l.minutes !== 0 || l.type !== "walk").map(legHtml).join("")}</ul>
    <button class="journey-map">Voir sur la carte</button>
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
    if (leg.type === "bus") {
      const route = state.routesById[leg.routeId];
      add(L.polyline(leg.path, { color: route ? route.color : "#666", weight: 6, opacity: 0.9 }), leg.path);
    } else {
      const a = leg.from || leg.fromPoint;
      const b = leg.to || leg.toPoint;
      if (!a || !b) continue;
      const style = leg.type === "walk" ? { color: "#555", weight: 4, dashArray: "2 8" }
        : { color: leg.type === "bike" ? "#1E9E5A" : "#7B4FD6", weight: 5, dashArray: "10 8" };
      add(L.polyline([pt(a), pt(b)], style), [pt(a), pt(b)]);
    }
  }
  for (const [place, label] of [[planner.from, "Départ"], [planner.to, "Arrivée"]]) {
    L.circleMarker(pt(place), { radius: 8, color: "#fff", weight: 3, fillColor: label === "Départ" ? "#2E4A62" : "#C25A00",
      fillOpacity: 1 }).bindTooltip(label).addTo(planner.layer);
  }
  planner.layer.addTo(map);
  showView("map");
  closeSheet();
  if (bounds.length) map.fitBounds(bounds, { padding: [40, 40] });
  $("plan-clear").hidden = false;
}

function planWhen() {
  const value = $("plan-time").value; // "HH:MM" ou vide = maintenant
  const now = new Date();
  if (!value) return now;
  const [h, m] = value.split(":").map(Number);
  const when = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m);
  // Une heure déjà passée de plus de 30 min = demain
  if (when < now - 30 * 60000) when.setDate(when.getDate() + 1);
  return when;
}

async function runPlanner() {
  const out = $("plan-results");
  if (!planner.from || !planner.to) {
    out.innerHTML = `<li class="empty">Choisis un départ et une arrivée dans les suggestions.</li>`;
    return;
  }
  if (metersBetween(planner.from, planner.to) < 50) {
    out.innerHTML = `<li class="empty">Le départ et l'arrivée sont au même endroit.</li>`;
    return;
  }
  out.innerHTML = `<li class="empty">Recherche…</li>`;
  const when = planWhen();
  const [bus, bike, car] = await Promise.all([
    busJourneys(planner.from, planner.to, when).catch((err) => { console.error(err); return []; }),
    $("plan-bike").checked ? bikeJourney(planner.from, planner.to, when) : null,
    $("plan-car").checked ? carJourney(planner.from, planner.to, when) : null,
  ]);
  const walk = walkJourney(planner.from, planner.to, when);
  planner.results = [...pickBusJourneys(bus), bike, car, walk].filter(Boolean);
  if (!planner.results.length) {
    out.innerHTML = `<li class="empty">Aucun itinéraire trouvé dans les 2 prochaines heures
      (arrêts à plus de ${PLAN.walkMax} m, ou plus de bus à cette heure).</li>`;
    return;
  }
  const now = new Date();
  out.innerHTML = planner.results.map((j, i) => journeyHtml(j, i, now)).join("");
  for (const button of out.querySelectorAll(".journey-map")) {
    button.addEventListener("click", () => showJourneyOnMap(planner.results[+button.closest(".journey").dataset.index]));
  }
}

function openPlanner(to = null) {
  if (to) { planner.to = to; $("plan-to").value = to.name; }
  showView("plan");
}

function setupPlanner() {
  setupPlaceField("from");
  setupPlaceField("to");
  $("plan-swap").addEventListener("click", () => {
    [planner.from, planner.to] = [planner.to, planner.from];
    [$("plan-from").value, $("plan-to").value] = [$("plan-to").value, $("plan-from").value];
  });
  $("plan-go").addEventListener("click", runPlanner);
  $("chip-plan").addEventListener("click", () => openPlanner());
  $("btn-plan-back").addEventListener("click", () => showView("map"));
  $("plan-clear").addEventListener("click", () => {
    planner.layer.clearLayers();
    map.removeLayer(planner.layer);
    $("plan-clear").hidden = true;
  });
}
