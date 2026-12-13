// Pile Poil — Prédiction des passages (annoncé vs prédit) et mesure de leur fiabilité.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

// ---------- Prédiction : "annoncé vs prédit" ----------
// L'API ne dit pas quel horaire fait chaque bus. On le devine :
//  1. on prend les voyages théoriques de sa ligne qui roulent en ce moment, vers sa destination ;
//  2. on place le bus sur le parcours de chaque voyage (entre deux arrêts) ;
//  3. on compare l'heure réelle à l'heure théorique à cet endroit = retard ;
//  4. on garde le voyage le plus cohérent (bus proche du parcours, retard le plus faible).
// Heure prédite à un arrêt suivant = heure annoncée + retard.

const LAT_M = 111320;                                   // mètres par degré de latitude
const LON_M = 111320 * Math.cos((47.64 * Math.PI) / 180); // mètres par degré de longitude à Belfort
const POSITION_LAG = 25000;      // les positions de l'API ont ~20-30 s de retard
const MATCH_MAX_DISTANCE = 400;  // m : au-delà, le bus n'est pas sur ce parcours
const MAX_EARLY = -5 * 60;       // s : avance maximale plausible
const MAX_LATE = 30 * 60;        // s : retard maximal plausible

const routeTrips = {};           // id ligne -> Promise des voyages préparés (chargement en cours ou fini)
const loadedRoutes = {};         // id ligne -> voyages préparés, une fois chargés
const predictions = new Map();   // "tripId|jour" -> { delay, progress, trip, stops, vehicle }

function ensureRouteTrips(routeId) {
  if (!routeTrips[routeId]) {
    routeTrips[routeId] = loadJson(`data/trips/${routeId}.json`)
      .then((data) => {
        const stops = data.stops.map(([id, lat, lon]) => ({
          id, x: lon * LON_M, y: lat * LAT_M, name: state.quayNames[id] || "",
        }));
        const trips = data.trips.map(([tripId, serviceId, headsign, times]) => ({
          tripId, serviceId, headsign, times,
        }));
        loadedRoutes[routeId] = { routeId, stops, trips };
        return loadedRoutes[routeId];
      })
      .catch((err) => {
        delete routeTrips[routeId]; // on réessaiera plus tard
        throw err;
      });
  }
  return routeTrips[routeId];
}

// Le voyage va-t-il vers la destination affichée par le bus ? ("Valdoie Mairie" ~ "Valdoie")
function destinationMatches(trip, stops, destination) {
  const d = normalize(destination || "");
  const h = normalize(trip.headsign);
  const last = normalize(stops[trip.times[trip.times.length - 1][0]].name);
  return d !== "" && (d.includes(h) || h.includes(d) || d === last);
}

// Moment réel où la position a été relevée
function observedAt(vehicle, now) {
  if (vehicle.time && now - vehicle.time > 2 * 60000) return new Date(vehicle.time.getTime() + 30000);
  return new Date(now - POSITION_LAG);
}

// Cherche les voyages théoriques compatibles avec un bus : le meilleur placement pour chaque
// voyage, du plus cohérent au moins cohérent (score = |retard| en s + distance / 5)
function matchVehicle(vehicle, route, now) {
  const px = vehicle.lon * LON_M;
  const py = vehicle.lat * LAT_M;
  const seen = observedAt(vehicle, now);
  let candidates = route.trips.filter((t) => destinationMatches(t, route.stops, vehicle.destination));
  if (candidates.length === 0) candidates = route.trips; // destination inconnue : on essaie tout
  const found = [];

  for (const day of [-1, 0]) { // hier (bus après minuit) et aujourd'hui
    const serviceDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day);
    const seenSec = (seen - serviceBase(serviceDay)) / 1000;
    for (const trip of candidates) {
      const times = trip.times;
      if (seenSec < times[0][1] - 30 * 60 || seenSec > times[times.length - 1][1] + 30 * 60) continue;
      if (!serviceRunsOn(trip.serviceId, serviceDay)) continue;
      let best = null;
      for (let i = 0; i < times.length - 1; i++) {
        // Projection du bus sur le segment entre l'arrêt i et l'arrêt i+1
        const a = route.stops[times[i][0]];
        const b = route.stops[times[i + 1][0]];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len2));
        const dist = Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
        if (dist > MATCH_MAX_DISTANCE) continue;
        const scheduled = times[i][1] + t * (times[i + 1][1] - times[i][1]);
        const rawDelay = seenSec - scheduled;
        if (vehicle.waiting) {
          // Bus "T" (à l'arrêt au terminus) : il attend son PROCHAIN départ.
          // On n'accepte que le début d'un voyage qui part dans les 30 min (ou vient de partir).
          if (i !== 0 || t > 0.15 || rawDelay < -30 * 60 || rawDelay > 3 * 60) continue;
        } else if (rawDelay < MAX_EARLY || rawDelay > MAX_LATE) continue;
        const score = Math.abs(rawDelay) + dist / 5;
        if (!best || score < best.score) {
          // Bus en attente au départ du voyage, avant l'heure : il partira à l'heure
          const delay = i === 0 && t < 0.15 && rawDelay < 0 ? 0 : rawDelay;
          best = { trip, day, progress: i + t, delay, score, stops: route.stops };
        }
      }
      if (best) found.push(best);
    }
  }
  return found.sort((a, b) => a.score - b.score);
}

// Recalcule toutes les prédictions à partir des dernières positions
function updatePredictions() {
  const now = new Date();
  // Toutes les paires (bus, voyage possible), de la plus cohérente à la moins cohérente
  const pairs = [];
  for (const vehicle of lastVehicles) {
    vehicle.match = null;
    const route = loadedRoutes[vehicle.routeId];
    if (!route) continue; // horaires de cette ligne pas encore chargés
    for (const m of matchVehicle(vehicle, route, now)) pairs.push({ vehicle, m });
  }
  pairs.sort((a, b) => a.m.score - b.m.score);
  // Attribution : chaque bus reçoit un seul voyage, chaque voyage un seul bus.
  // Si le meilleur voyage d'un bus est déjà pris, il reçoit son meilleur voyage encore libre.
  predictions.clear();
  for (const { vehicle, m } of pairs) {
    const key = `${m.trip.tripId}|${m.day}`;
    if (vehicle.match || predictions.has(key)) continue;
    vehicle.match = m;
    predictions.set(key, { ...m, vehicle: vehicle.vehicle });
  }
}

// Prédiction pour un passage { tripId, day, quayId, time } ; null si aucun bus suivi
function predictionFor(dep) {
  const p = predictions.get(`${dep.tripId}|${dep.day}`);
  if (!p) return null;
  const index = p.trip.times.findIndex(([stopIndex]) => p.stops[stopIndex].id === dep.quayId);
  if (index === -1) return null;
  if (index < p.progress - 0.1) return { passed: true, delay: p.delay, time: dep.time };
  return { passed: false, delay: p.delay, time: new Date(dep.time.getTime() + p.delay * 1000) };
}

// "+3 min", "à l'heure", "-1 min"
function delayText(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes === 0) return "à l'heure";
  return minutes > 0 ? `+${minutes} min` : `${minutes} min`;
}

function delayClass(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes >= 2) return "late";
  if (minutes <= -1) return "early";
  return "ontime";
}

// Charge les horaires détaillés des lignes demandées puis recalcule
async function preparePredictions(routeIds) {
  await Promise.allSettled([...new Set(routeIds)].map(ensureRouteTrips));
  updatePredictions();
}
