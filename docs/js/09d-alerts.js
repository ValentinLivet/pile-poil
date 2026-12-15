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

function loadAlertSettings() {
  const saved = readStorage("alertSettings", {});
  const s = saved && typeof saved === "object" ? saved : {};
  return {
    on: s.on === true,
    before: Number.isFinite(s.before) ? Math.max(0, Math.min(30, Math.round(s.before))) : 5,
    back: s.back !== false,
    urgent: s.urgent !== false, // 2e et 3e notification (« Presse-toi », « Cours ! ») si on n'est pas parti
    quiet: s.quiet === true,    // heures calmes : aucune alerte entre quietFrom et quietTo
    quietFrom: /^([01]\d|2[0-3]):[0-5]\d$/.test(s.quietFrom) ? s.quietFrom : "22:00",
    quietTo: /^([01]\d|2[0-3]):[0-5]\d$/.test(s.quietTo) ? s.quietTo : "07:00",
  };
}

const alerts = {
  settings: loadAlertSettings(),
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

// ---------- Mode propriétaire (caché) ----------
// 7 appuis sur « Version de l'appli » (Réglages) : on tape le code secret du propriétaire, et ce téléphone reçoit une
// notification à chaque « Signaler un problème » envoyé par quelqu'un. Un nouvel appui sur 7 fois propose de l'arrêter.
function setupOwnerMode() {
  const row = $("app-version") && $("app-version").closest(".settings-row");
  if (!row) return;
  let taps = 0, timer = null;
  row.addEventListener("click", async () => {
    taps += 1;
    clearTimeout(timer);
    timer = setTimeout(() => { taps = 0; }, 2500);
    if (taps < 7) return;
    taps = 0;
    const on = localStorage.getItem("ownerMode") === "1";
    try {
      if (on) {
        if (!confirm("Arrêter les notifications « nouveau retour » sur ce téléphone ?")) return;
        await alertsPost("/owner", { off: true });
        localStorage.removeItem("ownerMode");
        alert("Notifications des retours arrêtées.");
      } else {
        const code = prompt("Code propriétaire :");
        if (!code) return;
        await alertsPost("/owner", { code: code.trim() });
        localStorage.setItem("ownerMode", "1");
        alert("C'est noté : ce téléphone sera prévenu à chaque nouveau retour.");
      }
    } catch (err) {
      alert(err.message === "forbidden" ? "Code incorrect." : err.message === "unknown"
        ? "Active d'abord les alertes (Mon emploi du temps › Alertes), puis recommence." : "Impossible pour l'instant : " + err.message);
    }
  });
}

// ---------- Calcul des alertes ----------

// Parcours théorique d'un bus jusqu'à un arrêt (quai) : [lat, lon, heure prévue (s)] pour les « max » arrêts d'avant.
// Le serveur d'alertes s'en sert pour retrouver ce bus en temps réel et en déduire son retard.
async function busCheck(bus, max = 30) {
  return busPath(bus.routeId, bus.tripId, bus.quayId, bus.scheduled, max);
}

async function busPath(routeId, tripId, quayId, scheduled, max) {
  try {
    const route = await ensureRouteTrips(routeId);
    const t = route.trips.find((x) => x.tripId === tripId);
    if (!t) return null;
    const board = t.times.findIndex(([i]) => route.stops[i].id === quayId);
    if (board < 0) return null;
    const base = scheduled.getTime() - t.times[board][1] * 1000; // origine des heures du jour de service (voir serviceBase)
    const from = Math.max(0, board - max);
    return {
      route: routeId,
      dest: [t.headsign, route.stops[t.times[t.times.length - 1][0]].name],
      first: from === 0,
      pts: t.times.slice(from, board + 1).map(([i, s]) => [
        +(route.stops[i].y / LAT_M).toFixed(5), +(route.stops[i].x / LON_M).toFixed(5), Math.round(base / 1000 + s)]),
    };
  } catch {
    return null; // pas de vérification : l'alerte partira avec l'horaire théorique
  }
}

// Prochain passage (théorique) du même bus (ligne + direction) à un quai, après « after »
async function nextBusAfter(routeId, quayId, headsign, after) {
  const route = await ensureRouteTrips(routeId);
  let best = null;
  for (const e of activeTrips(route, after)) {
    if (e.trip.headsign !== headsign) continue;
    const i = e.trip.times.findIndex(([s]) => route.stops[s].id === quayId);
    if (i < 0 || i === e.trip.times.length - 1) continue;
    const at = serviceTime(e.day, e.trip.times[i][1]).getTime();
    if (at > after.getTime() + 30000 && (best === null || at < best)) best = at;
  }
  return best;
}

// Correspondance k (entre le bus k et le bus k+1) : de quoi vérifier sur le serveur que le changement tient
async function transferCheck(legs, k) {
  const prev = legs[k];
  const next = legs[k + 1];
  const [prevPath, nextPath, alt] = await Promise.all([
    busPath(prev.routeId, prev.tripId, prev.toQuay, prev.scheduledArrive, 15),
    busPath(next.routeId, next.tripId, next.fromQuay, next.scheduled, 15),
    nextBusAfter(next.routeId, next.fromQuay, next.headsign, next.scheduled).catch(() => null),
  ]);
  if (!prevPath || !nextPath) return null;
  return { prev: prevPath, next: nextPath, arr: prev.scheduledArrive.getTime(), dep: next.scheduled.getTime(),
    gap: (next.walkBefore || 0) * 60000, stop: next.fromName, from: prev.toName,
    line: state.routesById[next.routeId]?.short || "", alt };
}

async function computeAlerts(now) {
  const list = [];
  const before = alerts.settings.before * 60000;
  for (let i = 0; i < ALERT_DAYS; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    for (const move of movesOn(day)) {
      if (move.type === "back" && !alerts.settings.back) continue;
      if (move.type === "go" && move.time <= now) continue;
      // Retour dont le cours est fini : on ne refait l'alerte que si elle n'était pas encore due à l'heure prévue
      // (calculée comme à la fin du cours). Sinon, ouvrir l'appli le soir recréerait « Pars avant… pour rentrer »
      // pour le prochain bus venu, des heures après le cours.
      if (move.type === "back" && move.time <= now) {
        let planned = null;
        try { planned = await busForMove(move, move.time); } catch { /* horaires indisponibles */ }
        if (!planned || planned.none || planned.walkOnly || planned.leave.getTime() - before < now.getTime() - 60000) continue;
      }
      let bus = null;
      try { bus = await busForMove(move, now); } catch { /* horaires indisponibles */ }
      // Aucun bus n'arrive à temps : on prévient une fois, 1 h avant la limite, pour prévoir autre chose
      if (bus && bus.none && move.type === "go") {
        const at = move.time.getTime() - (60 + earlyFor(move.event)) * 60000;
        if (at > now.getTime()) {
          list.push({ at: Math.floor(at / 60000) * 60000,
            title: `Aucun bus ne t'amène à l'heure · ${move.event.title} à ${move.event.start}`,
            body: "Prévois un autre moyen (vélo, voiture…) : l'appli peut te proposer un itinéraire.",
            tag: `none-${dateKey(day)}-${move.event.tripId}-${move.event.side}` });
        }
        continue;
      }
      // Plus rapide (ou seul possible) à pied : alerte simple, sans suivi de bus (seulement à l'aller)
      if (bus && bus.walkOnly) {
        if (move.type === "go" && bus.leave > now) {
          list.push({ at: Math.floor(Math.max(bus.leave.getTime() - before, now.getTime() + 60000) / 60000) * 60000,
            title: `Pars à pied avant ${formatTime(bus.leave)} · ${move.event.title} à ${move.event.start}`,
            body: `≈ ${bus.minutes} min à pied (${bus.bike} min à vélo) jusqu'à ${bus.to.name}`
              + (bus.noBus ? " · aucun bus n'arrive à temps" : " · plus rapide que le bus"),
            tag: `${move.type}-${dateKey(day)}-${move.event.tripId}-${move.event.side}` });
        }
        continue;
      }
      if (!bus || bus.none || bus.leave <= now) continue;
      const route = state.routesById[bus.routeId];
      const line = route ? `bus ${route.short}` : "bus";
      // Avec correspondance : « bus 3 puis 23 (changement à République) »
      const lines = bus.legs ? `bus ${bus.legs.map((l) => state.routesById[l.routeId]?.short || "?").join(" puis ")}` : line;
      const via = bus.legs ? ` (${tripViaText(bus)})` : "";
      // Les 3 niveaux : dernier moment pour partir tranquillement (leave), d'un bon pas, en courant
      const lv = walkLevels(bus.from, bus.walkFrom || 0);
      const leaveFast = new Date(bus.leave.getTime() + (lv.calm - lv.fast) * 60000);
      const leaveRun = new Date(bus.leave.getTime() + (lv.calm - lv.run) * 60000);
      const path = await busCheck(bus);
      const boardName = bus.fromName || stopById(bus.from.stop).name;
      const transfers = bus.legs ? await Promise.all(bus.legs.slice(1).map((_, k) => transferCheck(bus.legs, k))) : [];
      const check = path && {
        ...path, dep: bus.scheduled.getTime(), walk: (bus.from.walk + (bus.walkFrom || 0)) * 60000, before, kind: move.type,
        ev: move.event.title, evStart: move.event.start, line: route ? route.short : "", stop: boardName,
        xfer: transfers[0] || null, level: 1, fast: lv.fast * 60000, run: lv.run * 60000,
      };
      // Une alerte juste avant chaque changement : le serveur vérifie alors les deux bus en direct
      transfers.forEach((x, k) => {
        if (!x || x.arr - 4 * 60000 <= now.getTime()) return;
        list.push({ check: { kind: "transfer", xfer: x }, at: Math.floor((x.arr - 4 * 60000) / 60000) * 60000,
          title: `Changement à ${x.from} : bus ${x.line} à ${formatTime(new Date(x.dep))}`,
          body: `Descends à ${x.from}`
            + (x.stop !== x.from ? `, marche ${bus.legs[k + 1].walkBefore || 1} min jusqu'à ${x.stop}` : "")
            + ` et prends le bus ${x.line} → ${bus.legs[k + 1].headsign}`,
          tag: `x${k}-${move.type}-${dateKey(day)}-${move.event.tripId}-${move.event.side}` });
      });
      list.push({
        check,
        at: Math.floor(Math.max(bus.leave.getTime() - before, now.getTime() + 60000) / 60000) * 60000, // à la minute
        title: move.type === "go"
          ? `Pars avant ${formatTime(bus.leave)} · ${move.event.title} à ${move.event.start}`
          : `Pars avant ${formatTime(bus.leave)} pour rentrer`,
        body: `${lines} à ${formatTime(bus.departure)} à l'arrêt ${boardName}, arrivée à ${formatTime(bus.arrival)}${via}`
          + `\nTranquille avant ${formatTime(bus.leave)} · bon pas ${formatTime(leaveFast)} · en courant ${formatTime(leaveRun)}`,
        tag: `${move.type}-${dateKey(day)}-${move.event.tripId}-${move.event.side}`,
      });
      // Rappels pressants si on n'est pas parti (« Je pars » sur la notification les annule) :
      // 2e au dernier moment pour partir tranquillement, 3e au dernier moment pour partir d'un bon pas
      if (alerts.settings.urgent && check) {
        const base = `${move.type}-${dateKey(day)}-${move.event.tripId}-${move.event.side}`;
        const at2 = Math.floor(bus.leave.getTime() / 60000) * 60000;
        const at3 = Math.floor(leaveFast.getTime() / 60000) * 60000;
        const after = (at) => at > now.getTime() + 60000;
        const firstAt = Math.floor(Math.max(bus.leave.getTime() - before, now.getTime() + 60000) / 60000) * 60000;
        const spaced2 = at2 - firstAt >= 60000;
        if (after(at2) && spaced2) {
          list.push({ check: { ...check, level: 2, before: 0 }, at: at2,
            title: `Presse-toi : pars maintenant · ${lines} à ${formatTime(bus.departure)}`,
            body: `D'un bon pas jusqu'à l'arrêt ${boardName}. En courant, dernier moment à ${formatTime(leaveRun)}.`,
            tag: `${base}-l2` });
        }
        if (after(at3) && at3 - (spaced2 && after(at2) ? at2 : firstAt) >= 60000) {
          list.push({ check: { ...check, level: 3, before: 0, walk: lv.fast * 60000 }, at: at3,
            title: `Cours ! Dernier moment · ${lines} à ${formatTime(bus.departure)}`,
            body: `Il faut courir jusqu'à l'arrêt ${boardName} (≈ ${formatDuration(lv.run)}).`,
            tag: `${base}-l3` });
        }
      }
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
  return list.filter((a) => !inQuietHours(a.at)).sort((a, b) => a.at - b.at);
}

// Heures calmes : l'alerte dont l'heure tombe dans la plage (qui peut passer minuit, ex. 22:00 -> 07:00) n'est pas envoyée
function inQuietHours(timestamp) {
  const { quiet, quietFrom, quietTo } = alerts.settings;
  if (!quiet || quietFrom === quietTo) return false;
  const date = new Date(timestamp);
  const hhmm = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  return quietFrom < quietTo ? hhmm >= quietFrom && hhmm < quietTo : hhmm >= quietFrom || hhmm < quietTo;
}

// ---------- Arrêt automatique des rappels pressants ----------
// Appli ouverte : dès qu'on voit que tu t'es mis en route (tu t'es rapproché de l'arrêt où tu prends le bus de plus de 80 m
// depuis la première position vue, ou tu es à moins de 120 m), les rappels « Presse-toi » / « Cours ! » ne servent plus :
// on prévient le serveur, comme avec « Je pars ». (Une appli web ne lit pas la position en arrière-plan : appli fermée,
// c'est le bouton « Je pars » de la notification qui sert.)
let lastAutoAck = 0;
let walkRef = null; // { stopId, meters } : première distance à l'arrêt vue pendant cette fenêtre
function autoAckDeparture(latlng) {
  const now = Date.now();
  if (!alerts.settings.on || !alerts.settings.urgent || now - lastAutoAck < 120000) return;
  const next = upcomingMoves(new Date(now), 1)[0];
  if (!next || next.time.getTime() - now > 100 * 60000) { walkRef = null; return; }
  const place = placeOf(next.event);
  const board = place && stopById((next.type === "go" ? place.other : place.here).stop);
  if (!board) return;
  const meters = metersBetween({ lat: latlng[0], lon: latlng[1] }, board);
  if (!walkRef || walkRef.stopId !== board.id) walkRef = { stopId: board.id, meters };
  if (meters > 120 && meters > walkRef.meters - 80) return;
  lastAutoAck = now;
  alertsPost("/ack", {}).catch(() => { lastAutoAck = 0; });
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
      const why = { "too-many": "trop de mises à jour d'affilée", "too-big": "emploi du temps trop chargé",
        server: "erreur du serveur", "Failed to fetch": "pas de connexion" }[err.message] || err.message;
      setAlertsStatus(`Alertes non mises à jour (${why}) : nouvel essai à la prochaine ouverture`);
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
  $("set-alerts-urgent").checked = alerts.settings.urgent;
  $("set-alerts-quiet").checked = alerts.settings.quiet;
  $("alerts-quiet-from").value = alerts.settings.quietFrom;
  $("alerts-quiet-to").value = alerts.settings.quietTo;
  $("row-alert-quiet-times").hidden = !alerts.settings.on || !alerts.settings.quiet;
  for (const id of ["row-alert-before", "row-alert-back", "row-alert-urgent", "row-alert-quiet", "row-alert-test"]) $(id).hidden = !alerts.settings.on;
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
  $("set-alerts-quiet").addEventListener("change", (e) => {
    alerts.settings.quiet = e.target.checked;
    $("row-alert-quiet-times").hidden = !alerts.settings.quiet;
    saveAlertSettings();
    scheduleAlertSync();
  });
  for (const [id, key] of [["alerts-quiet-from", "quietFrom"], ["alerts-quiet-to", "quietTo"]]) {
    $(id).addEventListener("change", (e) => {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(e.target.value)) { e.target.value = alerts.settings[key]; return; }
      alerts.settings[key] = e.target.value;
      saveAlertSettings();
      scheduleAlertSync();
    });
  }
  $("set-alerts-urgent").addEventListener("change", (e) => {
    alerts.settings.urgent = e.target.checked;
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
