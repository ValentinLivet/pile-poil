// Pile Poil — Alertes « pars maintenant », même appli fermée (Web Push).
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.
//
// Fonctionnement :
// 1. Le téléphone s'abonne au push du navigateur (Chrome demande la permission).
// 2. L'appli calcule ses alertes des 7 prochains jours à partir de l'emploi du temps (09c-schedule.js) :
//    une avant l'aller du matin, une avant le retour (pas une par bus).
// 3. Elle envoie ces heures au serveur d'alertes (push-worker/, Cloudflare). Rien d'autre : pas de nom ni de position.
// 4. À l'heure dite, le serveur réveille le téléphone ; le service worker (sw.js) récupère le texte et l'affiche.
// La liste est renvoyée à chaque ouverture de l'appli (au plus toutes les 30 min) et à chaque changement
// d'emploi du temps : il faut ouvrir l'appli au moins une fois par semaine.

"use strict";

const ALERTS_API = "https://pile-poil-alertes.pile-poil-collecteur.workers.dev";
const VAPID_PUBLIC = "BKWY93trQq3jtOb_bdFsObZJW8XXQy3yntlJf8as334rrs0C5Bmctho1TDp_3Obak4MEzNlr2ZU2_xq_T-U2dwE";
const ALERT_DAYS = 7;
const PUSH_CONFIG_CACHE = "pile-poil-push"; // lu par sw.js (le service worker n'a pas accès au localStorage)

const alerts = {
  settings: { on: false, before: 5, back: true, ...readStorage("alertSettings", {}) },
  timer: null,
  running: null,
};

function pushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function randomHex() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Identifiant + jeton secret de ce téléphone pour le serveur d'alertes (créés une seule fois)
function pushIdentity() {
  let x = readStorage("pushId", null);
  if (!x || !/^[a-f0-9]{32}$/.test(x.id) || !/^[a-f0-9]{32}$/.test(x.token)) {
    x = { id: randomHex(), token: randomHex() };
    writeStorage("pushId", x);
  }
  return x;
}

function vapidKeyBytes() {
  const s = atob(VAPID_PUBLIC.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function pushSubscription(create) {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub && create) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes() });
  return sub;
}

async function alertsPost(path, data) {
  const response = await fetch(ALERTS_API + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...pushIdentity(), ...data }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}

// ---------- Calcul des alertes ----------

// Parcours théorique du bus conseillé jusqu'à l'arrêt où on monte : [lat, lon, heure prévue (s)] par arrêt.
// Le serveur d'alertes s'en sert pour retrouver ce bus en temps réel et en déduire son retard.
async function busCheck(bus) {
  try {
    const route = await ensureRouteTrips(bus.routeId);
    const t = route.trips.find((x) => x.tripId === bus.tripId);
    if (!t) return null;
    const board = t.times.findIndex(([i]) => route.stops[i].id === bus.quayId);
    if (board < 0) return null;
    const base = bus.scheduled.getTime() - t.times[board][1] * 1000; // minuit du jour de service
    const from = Math.max(0, board - 30);
    return {
      route: bus.routeId,
      dest: [t.headsign, route.stops[t.times[t.times.length - 1][0]].name],
      first: from === 0,
      pts: t.times.slice(from, board + 1).map(([i, s]) => [
        +(route.stops[i].y / LAT_M).toFixed(5), +(route.stops[i].x / LON_M).toFixed(5), Math.round(base / 1000 + s)]),
    };
  } catch {
    return null; // pas de vérification : l'alerte partira avec l'horaire théorique
  }
}

async function computeAlerts(now) {
  const list = [];
  const before = alerts.settings.before * 60000;
  for (let i = 0; i < ALERT_DAYS; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    for (const move of movesOn(day)) {
      if (move.type === "back" && !alerts.settings.back) continue;
      if (move.type === "go" && move.time <= now) continue;
      let bus = null;
      try { bus = await busForMove(move, now); } catch { /* horaires indisponibles */ }
      // Aucun bus n'arrive à temps : on prévient une fois, 1 h avant la limite, pour prévoir autre chose
      if (bus && bus.none && move.type === "go") {
        const at = move.time.getTime() - (60 + schedule.early) * 60000;
        if (at > now.getTime()) {
          list.push({ at: Math.floor(at / 60000) * 60000,
            title: `Aucun bus ne t'amène à l'heure · ${move.event.title} à ${move.event.start}`,
            body: "Prévois un autre moyen (vélo, voiture…) : l'appli peut te proposer un itinéraire.",
            tag: `none-${dateKey(day)}-${move.event.tripId}-${move.event.side}` });
        }
        continue;
      }
      if (!bus || bus.none || bus.leave <= now) continue;
      const route = state.routesById[bus.routeId];
      const line = route ? `bus ${route.short}` : "bus";
      // Avec correspondance : « bus 3 puis 23 (changement à République) »
      const lines = bus.legs ? `bus ${bus.legs.map((l) => state.routesById[l.routeId]?.short || "?").join(" puis ")}` : line;
      const via = bus.legs ? ` (${tripVia(bus)})` : "";
      const path = await busCheck(bus);
      const check = path && {
        ...path, dep: bus.scheduled.getTime(), walk: bus.from.walk * 60000, before, kind: move.type,
        ev: move.event.title, evStart: move.event.start, line: route ? route.short : "", stop: stopById(bus.from.stop).name,
      };
      list.push({
        check,
        at: Math.floor(Math.max(bus.leave.getTime() - before, now.getTime() + 60000) / 60000) * 60000, // à la minute
        title: move.type === "go"
          ? `Pars avant ${formatTime(bus.leave)} · ${move.event.title} à ${move.event.start}`
          : `Pars avant ${formatTime(bus.leave)} pour rentrer`,
        body: `${lines} à ${formatTime(bus.departure)} à l'arrêt ${stopById(bus.from.stop).name}, arrivée à ${formatTime(bus.arrival)}${via}`,
        tag: `${move.type}-${dateKey(day)}-${move.event.tripId}-${move.event.side}`,
      });
    }
  }
  // Rappel si l'appli n'est pas rouverte : les alertes ne sont préparées que pour 7 jours. Chaque ouverture
  // repousse ce rappel ; il ne part donc que si on n'a pas ouvert l'appli depuis 6 jours.
  if (schedule.list.length || ics.sources.length) {
    const remind = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ALERT_DAYS - 1, 19, 0);
    list.push({ at: remind.getTime(), reminder: true, tag: "reminder",
      title: "Pile Poil : ouvre l'appli une seconde",
      body: "Pour préparer tes alertes de départ de la semaine prochaine." });
  }
  return list.sort((a, b) => a.at - b.at);
}

// ---------- Synchronisation avec le serveur ----------

function setAlertsStatus(text) {
  const el = $("alerts-status");
  if (el) el.textContent = text;
}

function describeSync() {
  const s = readStorage("alertSync", null);
  if (!alerts.settings.on) return "Une notification à l'heure de partir, même appli fermée";
  if (!s) return "En attente de synchronisation…";
  if (!s.count) return schedule.list.length ? "Aucune alerte dans les 7 prochains jours" : "Ajoute des horaires pour recevoir des alertes";
  const next = new Date(s.next);
  return `${s.count} alerte${s.count > 1 ? "s" : ""} prévue${s.count > 1 ? "s" : ""} · prochaine ${dayLabel(next) || "aujourd'hui"} à ${formatTime(next)}`;
}

async function syncAlerts(force = false) {
  if (!alerts.settings.on || !pushSupported()) return;
  const last = readStorage("alertSync", null);
  if (!force && last && Date.now() - last.at < 30 * 60000) return;
  if (alerts.running) return alerts.running;
  alerts.running = (async () => {
    try {
      const sub = await pushSubscription(false);
      if (!sub) { setAlertsStatus("Abonnement perdu : désactive puis réactive les alertes"); return; }
      const list = await computeAlerts(new Date());
      await alertsPost("/sync", { endpoint: sub.endpoint, alerts: list });
      // Le service worker a besoin de l'adresse du serveur et de l'identifiant pour lire les alertes
      const cache = await caches.open(PUSH_CONFIG_CACHE);
      await cache.put("push-config", new Response(JSON.stringify({ api: ALERTS_API, ...pushIdentity() })));
      const real = list.filter((a) => !a.reminder); // le rappel ne compte pas comme une alerte de départ
      writeStorage("alertSync", { at: Date.now(), count: real.length, next: real.length ? real[0].at : null });
      setAlertsStatus(describeSync());
    } catch (err) {
      setAlertsStatus(`Serveur d'alertes injoignable (${err.message}) : nouvel essai à la prochaine ouverture`);
    } finally {
      alerts.running = null;
    }
  })();
  return alerts.running;
}

// Appelée quand l'emploi du temps ou les trajets changent : on attend un peu (plusieurs changements d'affilée)
function scheduleAlertSync() {
  if (!alerts.settings.on) return;
  clearTimeout(alerts.timer);
  alerts.timer = setTimeout(() => syncAlerts(true), 1500);
}

function saveAlertSettings() {
  writeStorage("alertSettings", alerts.settings);
  renderAlertSettings();
}

async function enableAlerts() {
  if (!pushSupported()) {
    alert("Ce navigateur ne sait pas recevoir d'alertes. Sur Android, ouvre l'appli dans Chrome (ou installe-la).");
    return false;
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    alert("Les notifications sont bloquées pour ce site. Dans Chrome : cadenas à gauche de l'adresse → Autorisations → Notifications.");
    return false;
  }
  try {
    await pushSubscription(true);
  } catch (err) {
    alert(`Impossible d'activer les alertes : ${err.message}`);
    return false;
  }
  alerts.settings.on = true;
  saveAlertSettings();
  await syncAlerts(true);
  return true;
}

async function disableAlerts() {
  alerts.settings.on = false;
  saveAlertSettings();
  try {
    const sub = await pushSubscription(false);
    if (sub) await sub.unsubscribe();
    await alertsPost("/unsubscribe", {});
  } catch { /* le serveur oubliera l'abonnement de lui-même après 30 jours */ }
  try { localStorage.removeItem("alertSync"); } catch { /* rien */ }
}

function renderAlertSettings() {
  if (!$("set-alerts")) return;
  $("set-alerts").checked = alerts.settings.on;
  $("alerts-before").value = alerts.settings.before;
  $("set-alerts-back").checked = alerts.settings.back;
  for (const id of ["row-alert-before", "row-alert-back", "row-alert-test"]) $(id).hidden = !alerts.settings.on;
  setAlertsStatus(describeSync());
}

function setupAlerts() {
  renderAlertSettings();
  $("set-alerts").addEventListener("change", async (e) => {
    e.target.disabled = true;
    if (e.target.checked) { if (!await enableAlerts()) e.target.checked = false; } else await disableAlerts();
    e.target.disabled = false;
    renderAlertSettings();
  });
  $("alerts-before").addEventListener("change", (e) => {
    alerts.settings.before = Math.max(0, Math.min(30, parseInt(e.target.value, 10) || 0));
    saveAlertSettings();
    scheduleAlertSync();
  });
  $("set-alerts-back").addEventListener("change", (e) => {
    alerts.settings.back = e.target.checked;
    saveAlertSettings();
    scheduleAlertSync();
  });
  $("btn-alert-test").addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      await syncAlerts(true);
      await alertsPost("/test", {});
      setAlertsStatus("Alerte test envoyée : elle doit arriver dans quelques secondes");
    } catch (err) {
      setAlertsStatus(err.message === "too-many" ? "Trop d'essais : réessaie dans une heure" : `Échec de l'alerte test (${err.message})`);
    }
    e.target.disabled = false;
  });
  // À chaque ouverture de l'appli : renvoie la liste (les horaires de la semaine qui vient)
  syncAlerts(false);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) syncAlerts(false); });
}
