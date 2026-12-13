// Pile Poil — Import d'emploi du temps au format .ics (iCalendar : ENT, Outlook, Google Agenda, Apple…).
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.
//
// Deux façons d'importer :
// - un fichier .ics (exporté depuis l'ENT ou l'agenda) : lu dans le téléphone, rien n'est envoyé ;
// - un lien d'abonnement (https://… ou webcal://…) : l'appli le télécharge via le serveur d'alertes
//   (les ENT n'autorisent pas un autre site à lire le calendrier directement) et le remet à jour
//   chaque jour à l'ouverture. Le lien reste dans le téléphone ; le serveur ne garde rien.
//
// Un calendrier importé = une source : son nom, le lieu des cours (un bout d'un trajet), une couleur,
// les cours masqués, et la liste des cours datés (on garde 6 mois). Ils s'ajoutent aux horaires saisis
// à la main (09c-schedule.js) dans l'écran semaine, la carte de l'écran Trajet et les alertes.
//
// localStorage "icsSources" = [{ id, name, url, tripId, side, color, hidden: [titres], updated,
//   events: [{ title, date: "AAAA-MM-JJ", start: "HH:MM", end: "HH:MM", where }] }]

"use strict";

const ICS_MAX_EVENTS = 1500;
const ICS_PAST_DAYS = 7;
const ICS_FUTURE_DAYS = 183;
const ICS_REFRESH = 20 * 3600000; // lien d'abonnement : remis à jour au plus une fois par jour

// ---------- Lecture du format iCalendar ----------

// Les lignes longues sont coupées : une ligne qui commence par un espace continue la précédente
function icsLines(text) {
  return text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n").filter(Boolean);
}

function icsUnescape(value) {
  return value.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").trim();
}

// "DTSTART;TZID=Europe/Paris:20261214T101500" → { name, params, value }
function icsProperty(line) {
  const colon = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  const head = colon < 0 ? line : line.slice(0, colon);
  const [name, ...params] = head.split(";");
  return { name: name.toUpperCase(), params: params.join(";").toUpperCase(), value: colon < 0 ? "" : line.slice(colon + 1) };
}

// Date iCalendar → Date JS (heure locale du téléphone). "…Z" = heure universelle, sinon heure locale
// (avec ou sans TZID : on suppose que les cours ont lieu dans le fuseau du téléphone).
function icsDate(value, params = "") {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (h === undefined || params.includes("VALUE=DATE")) return { date: new Date(+y, mo - 1, +d), allDay: true };
  const date = z ? new Date(Date.UTC(+y, mo - 1, +d, +h, +mi, +(s || 0))) : new Date(+y, mo - 1, +d, +h, +mi, +(s || 0));
  return { date, allDay: false };
}

// Durée iCalendar ("PT1H30M", "P1D") → millisecondes
function icsDuration(value) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!m) return null;
  const [, , w, d, h, mi, s] = m.map((x) => +x || 0);
  return ((((w * 7 + d) * 24 + h) * 60 + mi) * 60 + s) * 1000;
}

const ICS_DAYS = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };

// Répétitions (RRULE) : quotidiennes ou hebdomadaires, les plus courantes pour un emploi du temps
function icsExpand(start, rule, until) {
  const r = Object.fromEntries(rule.split(";").map((p) => p.split("=")).map(([k, v]) => [k.toUpperCase(), v || ""]));
  if (!["WEEKLY", "DAILY"].includes(r.FREQ)) return [start];
  const interval = Math.max(1, parseInt(r.INTERVAL, 10) || 1);
  const count = parseInt(r.COUNT, 10) || Infinity;
  const end = r.UNTIL ? (icsDate(r.UNTIL)?.date || until) : until;
  const limit = end < until ? end : until;
  const byDay = (r.BYDAY || "").split(",").map((x) => ICS_DAYS[x.replace(/^[+-]?\d+/, "")]).filter(Boolean);
  const out = [];
  if (r.FREQ === "DAILY") {
    for (let i = 0, d = new Date(start); d <= limit && i < count && out.length < ICS_MAX_EVENTS; i++) {
      out.push(new Date(d));
      d.setDate(d.getDate() + interval);
    }
    return out;
  }
  const days = byDay.length ? byDay : [isoDay(start)];
  const week = mondayOf(start);
  let n = 0;
  for (let w = 0; out.length < ICS_MAX_EVENTS; w += interval) {
    const monday = new Date(week.getFullYear(), week.getMonth(), week.getDate() + w * 7);
    if (monday > limit) break;
    for (const day of [...days].sort()) {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + day - 1,
        start.getHours(), start.getMinutes(), start.getSeconds());
      if (d < start || d > limit) continue;
      if (n++ >= count) return out;
      out.push(d);
    }
  }
  return out;
}

function hhmm(date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

// Texte .ics → { name, events: [{ title, date, start, end, where }] } (cours des 6 prochains mois)
function parseIcs(text) {
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error("Ce fichier n'est pas un calendrier (.ics).");
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ICS_PAST_DAYS);
  const until = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ICS_FUTURE_DAYS);
  let name = "";
  const raw = [];
  let current = null;
  for (const line of icsLines(text)) {
    const p = icsProperty(line);
    if (p.name === "BEGIN" && p.value.toUpperCase() === "VEVENT") current = { exdates: [] };
    else if (p.name === "END" && p.value.toUpperCase() === "VEVENT") { if (current) raw.push(current); current = null; }
    else if (!current) { if (p.name === "X-WR-CALNAME") name = icsUnescape(p.value); }
    else if (p.name === "SUMMARY") current.title = icsUnescape(p.value);
    else if (p.name === "LOCATION") current.where = icsUnescape(p.value);
    else if (p.name === "DTSTART") current.start = icsDate(p.value, p.params);
    else if (p.name === "DTEND") current.end = icsDate(p.value, p.params);
    else if (p.name === "DURATION") current.duration = icsDuration(p.value);
    else if (p.name === "RRULE") current.rrule = p.value;
    else if (p.name === "EXDATE") current.exdates.push(...p.value.split(",").map((v) => icsDate(v, p.params)?.date).filter(Boolean));
    else if (p.name === "RECURRENCE-ID") current.recurrenceId = icsDate(p.value, p.params)?.date;
    else if (p.name === "UID") current.uid = p.value;
    else if (p.name === "STATUS") current.cancelled = p.value.toUpperCase() === "CANCELLED";
  }
  // Occurrences modifiées (RECURRENCE-ID) : remplacent l'occurrence d'origine de la même série
  const overridden = new Set(raw.filter((e) => e.recurrenceId && e.uid).map((e) => `${e.uid}|${e.recurrenceId.getTime()}`));
  const events = [];
  for (const e of raw) {
    if (!e.start || e.start.allDay) continue; // journées entières (vacances, fériés…) : pas un horaire
    const length = e.end && !e.end.allDay ? e.end.date - e.start.date : e.duration ?? 3600000;
    if (!(length > 0) || length > 14 * 3600000) continue;
    const starts = e.rrule && !e.recurrenceId ? icsExpand(e.start.date, e.rrule, until) : [e.start.date];
    const excluded = new Set(e.exdates.map((d) => d.getTime()));
    for (const start of starts) {
      if (start < from || start > until || excluded.has(start.getTime())) continue;
      if (!e.recurrenceId && e.uid && overridden.has(`${e.uid}|${start.getTime()}`)) continue;
      if (e.cancelled) continue;
      const end = new Date(start.getTime() + length);
      if (dateKey(end) !== dateKey(start)) continue; // cours de nuit sur deux jours : ignoré
      events.push({ title: (e.title || "Cours").slice(0, 60), date: dateKey(start), start: hhmm(start), end: hhmm(end),
        where: (e.where || "").slice(0, 60) });
      if (events.length >= ICS_MAX_EVENTS) break;
    }
  }
  events.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  return { name: name.slice(0, 40), events };
}

// ---------- Sources importées ----------

function loadIcsSources() {
  const list = readStorage("icsSources", []);
  if (!Array.isArray(list)) return [];
  return list.filter((s) => s && typeof s.id === "string" && Array.isArray(s.events)).map((s) => ({
    id: s.id, name: String(s.name || "Calendrier").slice(0, 40), url: typeof s.url === "string" ? s.url : "",
    tripId: String(s.tripId || ""), side: s.side === "a" ? "a" : "b",
    color: SCHEDULE_COLORS.includes(s.color) ? s.color : SCHEDULE_COLORS[3],
    hidden: Array.isArray(s.hidden) ? s.hidden.map(String) : [], updated: Number(s.updated) || 0,
    events: s.events.filter((e) => e && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && TIME_RE.test(e.start) && TIME_RE.test(e.end)),
  }));
}

const ics = { sources: loadIcsSources(), draft: null };

function saveIcsSources() {
  writeStorage("icsSources", ics.sources);
}

// Cours importés d'un jour, au même format que les horaires saisis à la main (pour eventsOn)
function icsEventsOn(date) {
  const key = dateKey(date);
  const out = [];
  for (const s of ics.sources) {
    for (const e of s.events) {
      if (e.date !== key || s.hidden.includes(e.title)) continue;
      out.push({ id: `${s.id}|${e.date}|${e.start}`, title: e.title, tripId: s.tripId, side: s.side, start: e.start,
        end: e.end, color: s.color, every: 1, days: [isoDay(date)], sourceId: s.id, where: e.where });
    }
  }
  return out;
}

async function fetchIcs(url) {
  const response = await fetch(`${ALERTS_API}/ics`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error({ "not-ics": "Ce lien ne renvoie pas un calendrier .ics.", "too-big": "Calendrier trop gros.",
      "bad-url": "Lien invalide (il doit commencer par https:// ou webcal://).",
      "too-many": "Trop de téléchargements d'affilée : réessaie dans une heure." }[body.error]
      || `Téléchargement impossible (${body.error || response.status}).`);
  }
  return body.text;
}

// Remet à jour les calendriers abonnés (à l'ouverture de l'appli, au plus une fois par jour)
async function refreshIcsSources(force = false) {
  let changed = false;
  for (const s of ics.sources) {
    if (!s.url || (!force && Date.now() - s.updated < ICS_REFRESH)) continue;
    try {
      s.events = parseIcs(await fetchIcs(s.url)).events;
      s.updated = Date.now();
      changed = true;
    } catch { /* hors ligne ou ENT en panne : on garde l'ancienne version */ }
  }
  if (changed) { saveIcsSources(); saveSchedule(); }
}

// ---------- Fenêtre d'import ----------

function icsSummary(events) {
  if (!events.length) return "Aucun cours trouvé dans les 6 prochains mois.";
  const first = parseDateKey(events[0].date);
  const last = parseDateKey(events[events.length - 1].date);
  const fmt = (d) => d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
  return `${events.length} cours du ${fmt(first)} au ${fmt(last)}`;
}

function renderIcsTitles() {
  const box = $("ics-titles");
  box.innerHTML = "";
  const counts = new Map();
  for (const e of ics.draft.events) counts.set(e.title, (counts.get(e.title) || 0) + 1);
  for (const [title, n] of [...counts].sort((a, b) => a[0].localeCompare(b[0], "fr"))) {
    const label = document.createElement("label");
    label.className = "ics-title";
    label.innerHTML = `<input type="checkbox" class="switch"${ics.draft.hidden.includes(title) ? "" : " checked"}>
      <span>${escapeHtml(title)}<small>${n} fois</small></span>`;
    label.querySelector("input").addEventListener("change", (ev) => {
      ics.draft.hidden = ev.target.checked ? ics.draft.hidden.filter((t) => t !== title) : [...ics.draft.hidden, title];
    });
    box.appendChild(label);
  }
}

function showIcsStep(step) {
  $("ics-step-source").hidden = step !== "source";
  $("ics-step-setup").hidden = step !== "setup";
  $("btn-save-ics").hidden = step !== "setup";
  $("btn-delete-ics").hidden = step !== "setup" || !ics.draft?.existing;
  $("btn-refresh-ics").hidden = step !== "setup" || !ics.draft?.existing || !ics.draft.url;
}

function openIcsImporter(source = null, skipGuide = false) {
  if (!trip.list.length) {
    alert("Crée d'abord un trajet (ex. Maison ⇄ Travail) : les cours se placent à un bout de ce trajet.");
    return;
  }
  // On montre d'abord le guide en images, à chaque nouvel import (« Passer » pour l'ignorer ; il revient ici à sa fermeture)
  if (!source && !skipGuide) { openIcsGuide(); return; }
  $("ics-error").textContent = "";
  $("ics-url").value = "";
  $("ics-file").value = "";
  if (source) {
    ics.draft = { ...source, hidden: [...source.hidden], existing: source };
    fillIcsSetup();
    showIcsStep("setup");
  } else {
    ics.draft = null;
    showIcsStep("source");
  }
  $("ics-editor-title").textContent = source ? "Calendrier importé" : "Importer un emploi du temps";
  $("ics-editor").showModal();
}

function fillIcsSetup() {
  const d = ics.draft;
  $("ics-name").value = d.name;
  $("ics-summary").textContent = icsSummary(d.events) + (d.url ? " · mis à jour chaque jour" : "");
  const where = $("ics-where");
  where.innerHTML = "";
  for (const t of trip.list) {
    for (const side of ["b", "a"]) {
      where.add(new Option(`${t[side].name} (depuis ${t[side === "a" ? "b" : "a"].name})`, `${t.id}|${side}`));
    }
  }
  if (d.tripId) where.value = `${d.tripId}|${d.side}`;
  const colors = $("ics-colors");
  colors.innerHTML = "";
  for (const c of SCHEDULE_COLORS) {
    const b = document.createElement("button");
    b.type = "button";
    b.style.background = c;
    b.setAttribute("aria-label", `Couleur ${COLOR_NAMES[c] || ""}`.trim());
    setOn(b, c === d.color);
    b.addEventListener("click", () => {
      d.color = c;
      colors.querySelectorAll("button").forEach((x) => setOn(x, x === b));
    });
    colors.appendChild(b);
  }
  renderIcsTitles();
}

// Calendrier lu (fichier ou lien) → étape 2 (nom, lieu, cours à garder)
function useIcsText(text, url = "") {
  const parsed = parseIcs(text);
  if (!parsed.events.length) throw new Error("Aucun cours trouvé dans les 6 prochains mois de ce calendrier.");
  ics.draft = { id: Math.random().toString(36).slice(2, 10), name: parsed.name || "Mon emploi du temps", url,
    tripId: "", side: "b", color: SCHEDULE_COLORS[(ics.sources.length + 3) % SCHEDULE_COLORS.length], hidden: [],
    updated: Date.now(), events: parsed.events, existing: null };
  fillIcsSetup();
  showIcsStep("setup");
}

async function importIcsFile(file) {
  $("ics-error").textContent = "";
  if (!file) return;
  if (file.size > 3 * 1024 * 1024) { $("ics-error").textContent = "Fichier trop gros (3 Mo maximum)."; return; }
  try { useIcsText(await file.text()); } catch (err) { $("ics-error").textContent = err.message; }
}

async function importIcsUrl() {
  const url = $("ics-url").value.trim();
  $("ics-error").textContent = "";
  if (!url) { $("ics-error").textContent = "Colle le lien d'abonnement de ton calendrier."; return; }
  const button = $("btn-ics-url");
  button.disabled = true;
  button.textContent = "Téléchargement…";
  try { useIcsText(await fetchIcs(url), url); } catch (err) { $("ics-error").textContent = err.message; }
  button.disabled = false;
  button.textContent = "Importer";
}

function saveIcsImport() {
  const d = ics.draft;
  const [tripId, side] = $("ics-where").value.split("|");
  const data = { id: d.id, name: $("ics-name").value.trim().slice(0, 40) || "Mon emploi du temps", url: d.url, tripId, side,
    color: d.color, hidden: d.hidden, updated: d.updated, events: d.events };
  if (d.existing) Object.assign(d.existing, data);
  else ics.sources.push(data);
  saveIcsSources();
  $("ics-editor").close();
  saveSchedule();
}

function deleteIcsImport() {
  const d = ics.draft;
  if (!d?.existing || !confirm(`Supprimer le calendrier « ${d.existing.name} » et ses cours ?`)) return;
  ics.sources = ics.sources.filter((s) => s !== d.existing);
  saveIcsSources();
  $("ics-editor").close();
  saveSchedule();
}

async function refreshIcsNow() {
  const d = ics.draft;
  $("ics-error").textContent = "";
  try {
    d.events = parseIcs(await fetchIcs(d.url)).events;
    d.updated = Date.now();
    fillIcsSetup();
  } catch (err) { $("ics-error").textContent = err.message; }
}

// Liste des calendriers importés (écran Emploi du temps)
function renderIcsSources() {
  const box = $("ics-sources");
  if (!box) return;
  box.innerHTML = "";
  box.hidden = !ics.sources.length;
  for (const s of ics.sources) {
    const p = trip.list.find((t) => t.id === s.tripId);
    const li = document.createElement("li");
    li.className = "ics-source";
    li.style.setProperty("--c", s.color);
    li.innerHTML = `<svg class="ico"><use href="#i-calendar"/></svg><span>${escapeHtml(s.name)}
      <small>${escapeHtml(icsSummary(s.events.filter((e) => !s.hidden.includes(e.title))))} · ${p ? escapeHtml(p[s.side].name) : "lieu à choisir"}${s.url ? " · mis à jour chaque jour" : ""}</small></span>`;
    makeClickable(li, () => openIcsImporter(s));
    box.appendChild(li);
  }
}

function setupIcs() {
  $("btn-import-ics").addEventListener("click", () => openIcsImporter());
  $("ics-file").addEventListener("change", (e) => importIcsFile(e.target.files[0]));
  $("btn-ics-url").addEventListener("click", importIcsUrl);
  $("btn-save-ics").addEventListener("click", saveIcsImport);
  $("btn-delete-ics").addEventListener("click", deleteIcsImport);
  $("btn-refresh-ics").addEventListener("click", refreshIcsNow);
  $("btn-cancel-ics").addEventListener("click", () => $("ics-editor").close());
  refreshIcsSources(false);
}
