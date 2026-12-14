// Pile Poil — Emploi du temps : les horaires de l'utilisateur (cours, travail, sport…) reliés à ses trajets.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.
//
// Un horaire = un nom, un lieu (un des deux bouts d'un trajet), des jours, une heure de début et de fin,
// et une répétition : chaque semaine, ou 1 semaine sur 2 / 3 / 4 à partir d'une semaine donnée.
// L'appli en déduit, pour chaque jour : quand partir pour arriver à l'heure au premier horaire,
// et quel bus prendre pour rentrer après le dernier. Rien n'est envoyé : tout reste dans le téléphone.
//
// localStorage "schedule" = [{ id, title, tripId, side: "a"|"b", days: [1..7] (1 = lundi), start: "HH:MM",
//   end: "HH:MM", every: 1..4, anchor: "AAAA-MM-JJ" (un lundi où l'horaire a lieu), until: "" | "AAAA-MM-JJ", color }]
// localStorage "scheduleEarly" = minutes d'avance voulues à l'arrivée (5 par défaut)

"use strict";

const SCHEDULE_COLORS = ["#C0392B", "#2E7D32", "#5E35B1", "#0277BD", "#B7791F", "#546E7A"];
const COLOR_NAMES = { "#C0392B": "rouge", "#2E7D32": "vert", "#5E35B1": "violet", "#0277BD": "bleu", "#B7791F": "ocre", "#546E7A": "gris" };
const DAY_NAMES = ["", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];
const DAY_SHORT = ["", "L", "M", "M", "J", "V", "S", "D"];
const WEEK_MS = 7 * 86400000;

// ---------- Dates ----------

function isoDay(date) { return ((date.getDay() + 6) % 7) + 1; } // 1 = lundi … 7 = dimanche

function mondayOf(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - (isoDay(d) - 1));
  return d;
}

function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function parseDateKey(key) {
  const [y, m, d] = String(key).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function atTime(date, hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), h, m);
}

function shortDate(date) {
  return date.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
}

// ---------- Données ----------

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// Minutes d'avance voulues à l'arrivée pour cet horaire : la sienne si elle est réglée, sinon le réglage général
function earlyFor(event) {
  return event && Number.isFinite(event.early) ? event.early : schedule.early;
}

function loadSchedule() {
  const list = readStorage("schedule", []);
  if (!Array.isArray(list)) return [];
  return list.filter((e) => e && typeof e === "object" && TIME_RE.test(e.start) && TIME_RE.test(e.end)
    && Array.isArray(e.days) && typeof e.tripId === "string")
    .map((e) => ({
      id: String(e.id), title: String(e.title || "Horaire").slice(0, 40), tripId: e.tripId, side: e.side === "a" ? "a" : "b",
      days: e.days.map(Number).filter((d) => d >= 1 && d <= 7), start: e.start, end: e.end,
      every: [1, 2, 3, 4].includes(e.every) ? e.every : 1,
      anchor: /^\d{4}-\d{2}-\d{2}$/.test(e.anchor) ? e.anchor : dateKey(mondayOf(new Date())),
      until: /^\d{4}-\d{2}-\d{2}$/.test(e.until) ? e.until : "",
      color: SCHEDULE_COLORS.includes(e.color) ? e.color : SCHEDULE_COLORS[0],
      early: Number.isFinite(e.early) && e.early >= 0 ? Math.min(60, Math.round(e.early)) : null, // null = réglage général
    }))
    .slice(0, 80);
}

// Vacances / périodes sans cours : [{ id, from, to, label }] (dates "AAAA-MM-JJ", incluses).
// Ces jours-là, aucun horaire (saisi ou importé), donc aucune alerte. Les périodes finies sont oubliées.
function loadPauses() {
  const list = readStorage("schedulePauses", []);
  const today = dateKey(new Date());
  return (Array.isArray(list) ? list : [])
    .filter((p) => p && DATE_RE.test(p.from) && DATE_RE.test(p.to) && p.from <= p.to && p.to >= today)
    .map((p) => ({ id: String(p.id), from: p.from, to: p.to, label: String(p.label || "").slice(0, 40) }));
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const schedule = {
  list: loadSchedule(),
  pauses: loadPauses(),
  early: Math.max(0, Math.min(30, Number(readStorage("scheduleEarly", 5)) || 0)),
  weekOffset: 0, // semaine affichée dans l'écran (0 = cette semaine)
  editing: null,
};

function saveSchedule() {
  writeStorage("schedule", schedule.list);
  renderSchedule();
  renderScheduleCard();
  scheduleAlertSync(); // alertes (09d-alerts.js)
}

// L'horaire a-t-il lieu ce jour-là ? (jour de la semaine, alternance, date de fin)
function occursOn(event, date) {
  if (!event.days.includes(isoDay(date))) return false;
  if (event.until && date > parseDateKey(event.until)) return false;
  if (event.every === 1) return true;
  const weeks = Math.round((mondayOf(date) - parseDateKey(event.anchor)) / WEEK_MS);
  return ((weeks % event.every) + event.every) % event.every === 0;
}

function pauseOn(date) {
  const key = dateKey(date);
  return schedule.pauses.find((p) => p.from <= key && key <= p.to) || null;
}

function eventsOn(date) {
  if (pauseOn(date)) return []; // vacances : rien ce jour-là
  // Horaires saisis à la main + cours importés d'un calendrier .ics (09e-ics.js)
  return [...schedule.list.filter((e) => occursOn(e, date)), ...icsEventsOn(date)]
    .sort((a, b) => a.start.localeCompare(b.start));
}

function placeOf(event) {
  const t = trip.list.find((x) => x.id === event.tripId);
  return t ? { trip: t, here: t[event.side], other: t[event.side === "a" ? "b" : "a"] } : null;
}

// Déplacements d'une journée : pour chaque lieu, un aller avant le premier horaire et un retour après le dernier
function movesOn(date) {
  const groups = new Map();
  for (const e of eventsOn(date)) {
    const key = `${e.tripId}|${e.side}`;
    if (!placeOf(e)) continue;
    if (!groups.has(key)) groups.set(key, { first: e, last: e });
    const g = groups.get(key);
    if (e.end > g.last.end) g.last = e;
  }
  const moves = [];
  for (const g of groups.values()) {
    moves.push({ type: "go", event: g.first, time: atTime(date, g.first.start), date });
    moves.push({ type: "back", event: g.last, time: atTime(date, g.last.end), date });
  }
  return moves.sort((a, b) => a.time - b.time);
}

// Prochains déplacements (sur 8 jours) : un aller dont l'horaire n'a pas commencé, un retour pas encore fait
function upcomingMoves(now, count = 2) {
  const list = [];
  for (let i = 0; i < 8 && list.length < count; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    for (const m of movesOn(day)) {
      const stillUseful = m.type === "go" ? m.time > now : m.time.getTime() + 90 * 60000 > now.getTime();
      if (stillUseful && list.length < count) list.push(m);
    }
  }
  return list;
}

// ---------- Bus conseillé pour un déplacement ----------

async function busForMove(move, now) {
  const p = placeOf(move.event);
  if (!p) return null;
  if (move.type === "go") {
    // Dernier bus qui arrive assez tôt : arrivée à l'arrêt + marche jusqu'au lieu + avance voulue <= début
    const deadline = move.time.getTime() - (earlyFor(move.event) + p.here.walk) * 60000;
    const ref = new Date(Math.max(now.getTime(), move.time.getTime() - 3 * 3600000));
    const fits = (t) => t.arrival.getTime() <= deadline && t.departure.getTime() - p.other.walk * 60000 >= now.getTime() - 60000;
    let ok = (await findTrips(p.other.stop, p.here.stop, ref)).filter(fits);
    // Pas de bus direct : itinéraires avec correspondance. La recherche donne les premiers arrivés après l'heure
    // de départ : on part donc d'assez près de l'heure limite (75 min avant), puis de plus loin si rien ne convient.
    for (const span of [75, 150]) {
      if (ok.length) break;
      const from = new Date(Math.max(now.getTime(), deadline - span * 60000));
      ok = (await transferTrips(p.other.stop, p.here.stop, from)).filter(fits).sort((a, b) => a.departure - b.departure);
    }
    const t = ok[ok.length - 1];
    const bus = t ? { ...t, leave: new Date(t.departure - (p.other.walk + (t.walkFrom || 0)) * 60000), from: p.other, to: p.here }
      : { none: true, from: p.other, to: p.here };
    // À pied (arrêt à arrêt, plus les temps pour les rejoindre) : si ça permet de partir plus tard, ou s'il n'y a pas de bus
    const wb = walkBikeMinutes(p.other.stop, p.here.stop);
    if (wb && wb.walk <= 45) {
      const leave = new Date(deadline - (wb.walk + p.other.walk) * 60000);
      if (leave > now && (bus.none || leave >= bus.leave)) return { walkOnly: true, minutes: wb.walk, bike: wb.bike, leave, from: p.other, to: p.here, noBus: !!bus.none };
    }
    return bus;
  }
  // Retour : premier bus qu'on peut attraper en partant à la fin
  const ready = new Date(Math.max(move.time.getTime() + p.here.walk * 60000, now.getTime()));
  const trips = await tripBuses(p.here.stop, p.other.stop, ready); // avec correspondance si pas de direct
  const t = trips.find((x) => x.departure - (x.walkFrom || 0) * 60000 >= ready);
  const bus = t ? { ...t, leave: new Date(t.departure - (p.here.walk + (t.walkFrom || 0)) * 60000), from: p.here, to: p.other }
    : { none: true, from: p.here, to: p.other };
  // Retour à pied s'il fait arriver plus tôt que le bus (ou s'il n'y a plus de bus)
  const wb = walkBikeMinutes(p.here.stop, p.other.stop);
  const start = new Date(Math.max(move.time.getTime(), now.getTime()));
  if (wb && wb.walk <= 45 && (bus.none || start.getTime() + (p.here.walk + wb.walk) * 60000 <= bus.arrival.getTime())) {
    return { walkOnly: true, minutes: wb.walk, bike: wb.bike, leave: start, from: p.here, to: p.other, noBus: !!bus.none };
  }
  return bus;
}

// ---------- Carte sur l'écran Trajet ----------

let scheduleCardRun = 0;

async function renderScheduleCard() {
  const box = $("schedule-card");
  if (!box) return;
  const run = ++scheduleCardRun;
  if (!schedule.list.length && !ics.sources.length) {
    box.innerHTML = `<div class="sched-empty"><svg class="ico"><use href="#i-calendar"/></svg>
      <span><b>Ajoute ton emploi du temps</b><small>Cours, travail, sport… l'appli te dira quand partir et quand rentrer.</small></span></div>`;
    return;
  }
  const now = new Date();
  const moves = upcomingMoves(now);
  if (!moves.length) {
    box.innerHTML = `<div class="sched-empty"><svg class="ico"><use href="#i-calendar"/></svg>
      <span><b>Rien de prévu cette semaine</b><small>Touche pour voir ou modifier ton emploi du temps.</small></span></div>`;
    return;
  }
  const rows = await Promise.all(moves.map(async (m) => {
    let bus = null;
    try { bus = await busForMove(m, now); } catch { /* horaires indisponibles */ }
    const day = dayLabel(m.time) || "Aujourd'hui";
    const head = m.type === "go"
      ? `${escapeHtml(m.event.title)} à <b>${m.event.start}</b>`
      : `Fin à <b>${m.event.end}</b> · retour`;
    let detail = "";
    if (!bus) detail = `<small>Horaires indisponibles</small>`;
    else if (bus.walkOnly) {
      const leaveIn = minutesBetween(bus.leave, now);
      detail = `<span class="sched-leave">${m.type === "go" ? "Pars à pied avant" : "Rentre à pied à partir de"} <b>${formatTime(bus.leave)}</b>
        ${m.type === "go" && leaveIn >= 0 && leaveIn < 12 * 60 ? `<em>${countdown(leaveIn)}</em>` : ""}</span>
        <small>≈ ${bus.minutes} min à pied (${bus.bike} min à vélo) jusqu'à ${escapeHtml(bus.to.name)}
        · ${bus.noBus ? "aucun bus ne convient" : "plus rapide que le bus"}</small>`;
    } else if (bus.none) detail = `<small>${m.type === "go" ? "Aucun bus n'arrive à temps" : "Plus de bus ce jour-là"}</small>`;
    else {
      const leaveIn = minutesBetween(bus.leave, now);
      detail = `<span class="sched-leave">Pars de ${escapeHtml(bus.from.name)} avant <b>${formatTime(bus.leave)}</b>
        ${leaveIn >= 0 && leaveIn < 12 * 60 ? `<em>${countdown(leaveIn)}</em>` : ""}</span>
        <small>${tripBadges(bus)} ${formatTime(bus.departure)} → ${formatTime(bus.arrival)}${bus.legs ? ` · ${tripVia(bus)}` : ""}
        · arrivée ${escapeHtml(bus.to.name)}${bus.delay === null ? "" : " · temps réel"}</small>`;
    }
    return `<li class="sched-move" style="--c:${m.event.color}">
      <span class="sched-kind ${m.type}">${m.type === "go" ? "Aller" : "Retour"}</span>
      <div><div class="sched-head">${day} · ${head}</div>${detail}</div></li>`;
  }));
  if (run !== scheduleCardRun) return;
  box.innerHTML = `<ul class="sched-moves">${rows.join("")}</ul>`;
}

// ---------- Écran « Mon emploi du temps » (semaine) ----------

function repeatText(e) {
  if (e.every === 1) return "chaque semaine";
  return `1 semaine sur ${e.every}`;
}

function renderSchedule() {
  const box = $("schedule-week");
  if (!box) return;
  const monday = new Date(mondayOf(new Date()).getTime() + schedule.weekOffset * WEEK_MS);
  const sunday = new Date(monday.getTime() + 6 * 86400000);
  $("schedule-week-label").textContent = schedule.weekOffset === 0 ? "Cette semaine"
    : schedule.weekOffset === 1 ? "Semaine prochaine"
    : `Semaine du ${monday.toLocaleDateString("fr-FR", { day: "numeric", month: "short" })}`;
  $("schedule-week-dates").textContent = `${monday.toLocaleDateString("fr-FR", { day: "numeric", month: "short" })} – ${sunday.toLocaleDateString("fr-FR", { day: "numeric", month: "short" })}`;
  $("schedule-early").value = schedule.early;
  $("schedule-need-trip").hidden = trip.list.length > 0;
  renderIcsSources();
  box.innerHTML = "";
  if (!schedule.list.length && !ics.sources.length) {
    box.innerHTML = `<p class="empty sched-intro">Ajoute tes horaires (cours, travail, sport…). Pour chacun, choisis le lieu
      parmi tes trajets : l'appli calcule quand partir pour arriver à l'heure, et le bus pour rentrer après.</p>`;
  }
  for (let i = 0; i < 7; i++) {
    const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    const events = eventsOn(date);
    const pause = pauseOn(date);
    if (!events.length && i >= 5) continue; // week-end vide : on ne l'affiche pas
    const day = document.createElement("div");
    day.className = `sched-day${dateKey(date) === dateKey(new Date()) ? " today" : ""}`;
    day.innerHTML = `<div class="sched-day-name">${DAY_NAMES[i + 1]} <span>${date.getDate()}</span></div>`;
    const ul = document.createElement("ul");
    ul.className = "sched-events";
    if (pause) ul.innerHTML = `<li class="sched-none sched-pause">${escapeHtml(pause.label || "Vacances")} : pas d'alerte</li>`;
    else if (!events.length) ul.innerHTML = `<li class="sched-none">Rien</li>`;
    for (const e of events) {
      const p = placeOf(e);
      const li = document.createElement("li");
      li.className = "sched-event";
      li.style.setProperty("--c", e.color);
      li.innerHTML = `<span class="sched-time">${e.start}<small>${e.end}</small></span>
        <span class="sched-title">${escapeHtml(e.title)}<small>${p ? escapeHtml(p.here.name) : "trajet supprimé"}${e.every > 1 ? ` · ${repeatText(e)}` : ""}${e.where ? ` · ${escapeHtml(e.where)}` : ""}</small></span>`;
      makeClickable(li, () => {
        if (e.sourceId) openIcsImporter(ics.sources.find((s) => s.id === e.sourceId));
        else openScheduleEditor(e);
      });
      ul.appendChild(li);
    }
    day.appendChild(ul);
    box.appendChild(day);
  }
  renderPauses(monday, sunday);
}

// ---------- Vacances ----------

function renderPauses(monday, sunday) {
  const list = $("pause-list");
  list.innerHTML = "";
  const fmt = (key) => new Date(`${key}T12:00`).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
  for (const p of [...schedule.pauses].sort((a, b) => a.from.localeCompare(b.from))) {
    const li = document.createElement("li");
    li.innerHTML = `<span><b>${escapeHtml(p.label || "Vacances")}</b><small>${p.from === p.to ? `le ${fmt(p.from)}` : `du ${fmt(p.from)} au ${fmt(p.to)}`}</small></span>
      <button class="icon-btn" aria-label="Supprimer"><svg class="ico"><use href="#i-x"/></svg></button>`;
    li.querySelector("button").addEventListener("click", () => {
      schedule.pauses = schedule.pauses.filter((x) => x !== p);
      savePauses();
    });
    list.appendChild(li);
  }
  // Bouton rapide pour la semaine affichée (si elle n'est pas déjà entièrement en vacances)
  const weekKeys = [dateKey(monday), dateKey(sunday)];
  const covered = schedule.pauses.some((p) => p.from <= weekKeys[0] && weekKeys[1] <= p.to);
  $("btn-pause-week").hidden = covered;
  $("btn-pause-week").textContent = schedule.weekOffset === 0 ? "Pas de cours cette semaine"
    : schedule.weekOffset === 1 ? "Pas de cours la semaine prochaine" : "Pas de cours cette semaine-là";
}

function savePauses() {
  writeStorage("schedulePauses", schedule.pauses);
  renderSchedule();
  renderScheduleCard();
  scheduleAlertSync();
}

function addPause(from, to, label) {
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) return "Choisis les deux dates.";
  if (from > to) [from, to] = [to, from];
  if (to < dateKey(new Date())) return "Cette période est déjà passée.";
  schedule.pauses.push({ id: `p${Date.now()}`, from, to, label: label.trim().slice(0, 40) });
  savePauses();
  return "";
}

// ---------- Éditeur d'un horaire ----------

function fillScheduleSelects(event) {
  const where = $("sched-where");
  where.innerHTML = "";
  for (const t of trip.list) {
    for (const side of ["b", "a"]) {
      const other = t[side === "a" ? "b" : "a"];
      where.add(new Option(`${t[side].name} (depuis ${other.name})`, `${t.id}|${side}`));
    }
  }
  if (event) where.value = `${event.tripId}|${event.side}`;
  // Semaine de départ de l'alternance : cette semaine et les 3 suivantes (ou celle déjà choisie)
  const anchor = $("sched-anchor");
  anchor.innerHTML = "";
  const monday = mondayOf(new Date());
  for (let i = 0; i < 4; i++) {
    const m = new Date(monday.getTime() + i * WEEK_MS);
    const label = i === 0 ? "Cette semaine" : i === 1 ? "La semaine prochaine" : `La semaine du ${m.toLocaleDateString("fr-FR", { day: "numeric", month: "short" })}`;
    anchor.add(new Option(`${label} (${m.toLocaleDateString("fr-FR", { day: "numeric", month: "short" })})`, dateKey(m)));
  }
  if (event && ![...anchor.options].some((o) => o.value === event.anchor)) {
    // Ancienne semaine de référence : on la ramène à la prochaine semaine équivalente
    let m = parseDateKey(event.anchor);
    while (m < monday) m = new Date(m.getTime() + event.every * WEEK_MS);
    if (![...anchor.options].some((o) => o.value === dateKey(m))) anchor.add(new Option(`Semaine du ${shortDate(m)}`, dateKey(m)), 0);
    anchor.value = dateKey(m);
  } else if (event) {
    anchor.value = event.anchor;
  }
}

function renderDayChips(days) {
  const box = $("sched-days");
  box.innerHTML = "";
  for (let d = 1; d <= 7; d++) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = DAY_SHORT[d];
    b.title = DAY_NAMES[d];
    b.dataset.day = d;
    b.setAttribute("aria-label", DAY_NAMES[d]);
    setOn(b, days.includes(d));
    b.addEventListener("click", () => setOn(b, !b.classList.contains("on")));
    box.appendChild(b);
  }
}

function renderColorChips(color) {
  const box = $("sched-colors");
  box.innerHTML = "";
  for (const c of SCHEDULE_COLORS) {
    const b = document.createElement("button");
    b.type = "button";
    b.style.background = c;
    b.dataset.color = c;
    b.setAttribute("aria-label", `Couleur ${COLOR_NAMES[c] || ""}`.trim());
    setOn(b, c === color);
    b.addEventListener("click", () => {
      box.querySelectorAll("button").forEach((x) => setOn(x, x === b));
    });
    box.appendChild(b);
  }
}

function updateRepeatFields() {
  $("sched-anchor-row").hidden = $("sched-every").value === "1";
}

function openScheduleEditor(event = null, presetDay = null) {
  if (!trip.list.length) {
    alert("Crée d'abord un trajet (ex. Maison ⇄ Travail) : l'horaire se place à un bout de ce trajet.");
    return;
  }
  schedule.editing = event;
  const e = event || { title: "", days: presetDay ? [presetDay] : [], start: "08:00", end: "12:00", every: 1, until: "",
    color: SCHEDULE_COLORS[schedule.list.length % SCHEDULE_COLORS.length] };
  $("sched-title").value = e.title;
  fillScheduleSelects(event);
  renderDayChips(e.days);
  $("sched-start").value = e.start;
  $("sched-end").value = e.end;
  $("sched-every").value = String(e.every);
  $("sched-early").value = Number.isFinite(e.early) ? e.early : "";
  $("sched-until").value = e.until || "";
  renderColorChips(e.color);
  updateRepeatFields();
  $("sched-editor-title").textContent = event ? "Modifier l'horaire" : "Nouvel horaire";
  $("btn-delete-sched").hidden = !event;
  $("btn-copy-sched").hidden = !event;
  $("sched-error").textContent = "";
  $("schedule-editor").showModal();
}

function readScheduleEditor() {
  const days = [...document.querySelectorAll("#sched-days button.on")].map((b) => Number(b.dataset.day));
  const [tripId, side] = $("sched-where").value.split("|");
  const start = $("sched-start").value;
  const end = $("sched-end").value;
  const error = !$("sched-title").value.trim() ? "Donne un nom (ex. Cours de maths, Travail…)."
    : !days.length ? "Choisis au moins un jour."
    : !TIME_RE.test(start) || !TIME_RE.test(end) ? "Indique l'heure de début et de fin."
    : end <= start ? "L'heure de fin doit être après le début." : "";
  if (error) { $("sched-error").textContent = error; return null; }
  return {
    title: $("sched-title").value.trim().slice(0, 40), tripId, side, days, start, end,
    every: Number($("sched-every").value) || 1, anchor: $("sched-anchor").value || dateKey(mondayOf(new Date())),
    until: $("sched-until").value || "",
    early: $("sched-early").value.trim() === "" ? null : Math.max(0, Math.min(60, parseInt($("sched-early").value, 10) || 0)),
    color: document.querySelector("#sched-colors button.on")?.dataset.color || SCHEDULE_COLORS[0],
  };
}

function saveScheduleEditor() {
  const data = readScheduleEditor();
  if (!data) return;
  if (schedule.editing) Object.assign(schedule.editing, data);
  else schedule.list.push({ id: Math.random().toString(36).slice(2, 10), ...data });
  $("schedule-editor").close();
  saveSchedule();
}

// « Dupliquer » : même horaire, à modifier (ex. le TD qui suit le CM)
function copyScheduleEditor() {
  const data = readScheduleEditor();
  if (!data) return;
  schedule.editing = null;
  $("sched-title").value = `${data.title} (copie)`;
  $("sched-editor-title").textContent = "Nouvel horaire";
  $("btn-delete-sched").hidden = true;
  $("btn-copy-sched").hidden = true;
}

function deleteScheduleEvent() {
  if (!schedule.editing || !confirm(`Supprimer « ${schedule.editing.title} » ?`)) return;
  schedule.list = schedule.list.filter((x) => x !== schedule.editing);
  $("schedule-editor").close();
  saveSchedule();
}

function setupSchedule() {
  $("schedule-card").addEventListener("click", () => showView("schedule"));
  $("btn-open-schedule").addEventListener("click", () => showView("schedule"));
  $("btn-schedule-back").addEventListener("click", () => showView("trip"));
  $("btn-add-sched").addEventListener("click", () => openScheduleEditor());
  $("btn-pause-week").addEventListener("click", () => {
    const monday = new Date(mondayOf(new Date()).getTime() + schedule.weekOffset * WEEK_MS);
    addPause(dateKey(monday), dateKey(new Date(monday.getTime() + 6 * 86400000)), "Pas de cours");
  });
  $("btn-pause-add").addEventListener("click", () => {
    $("pause-error").textContent = addPause($("pause-from").value, $("pause-to").value || $("pause-from").value, $("pause-label").value);
    if (!$("pause-error").textContent) { $("pause-from").value = ""; $("pause-to").value = ""; $("pause-label").value = ""; }
  });
  $("btn-week-prev").addEventListener("click", () => { schedule.weekOffset--; renderSchedule(); });
  $("btn-week-next").addEventListener("click", () => { schedule.weekOffset++; renderSchedule(); });
  $("schedule-early").addEventListener("change", (e) => {
    schedule.early = Math.max(0, Math.min(30, parseInt(e.target.value, 10) || 0));
    e.target.value = schedule.early;
    writeStorage("scheduleEarly", schedule.early);
    renderScheduleCard();
    scheduleAlertSync();
  });
  $("sched-every").addEventListener("change", updateRepeatFields);
  $("btn-save-sched").addEventListener("click", saveScheduleEditor);
  $("btn-copy-sched").addEventListener("click", copyScheduleEditor);
  $("btn-delete-sched").addEventListener("click", deleteScheduleEvent);
  $("btn-cancel-sched").addEventListener("click", () => $("schedule-editor").close());
  $("btn-sched-new-trip").addEventListener("click", () => openTripEditor(null));
}
