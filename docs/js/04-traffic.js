// Pile Poil — Info trafic : perturbations publiées par Optymo (flux RSS).
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

// ---------- Info trafic ----------
// Source : flux RSS "Infos trafic" du site optymo.fr (lisible depuis le navigateur, en-tête CORS *).
// Chaque perturbation : titre, date ("08 octobre, 09:35"), lignes concernées ("21,22,23") et une page
// de détail dont on ne garde que le texte des paragraphes. Pas de flux officiel pour les applis :
// si la source change ou ne répond pas, l'appli n'affiche simplement rien.
const TRAFFIC_FEED = "https://www.optymo.fr/infos_trafic/feed/";
const TRAFFIC_REFRESH = 10 * 60000;
const traffic = { alerts: [], details: {}, loadedAt: 0 };

async function refreshTraffic() {
  try {
    const response = await fetch(TRAFFIC_FEED, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const xml = new DOMParser().parseFromString(await response.text(), "application/xml");
    traffic.alerts = [...xml.querySelectorAll("item")].map((item) => {
      // La description est un petit morceau de HTML : on le lit sans jamais l'insérer dans la page
      const description = new DOMParser().parseFromString(item.querySelector("description")?.textContent || "", "text/html");
      const lines = (description.querySelector(".info-lignes strong")?.textContent || "")
        .split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
      return {
        title: item.querySelector("title")?.textContent.trim() || "Perturbation",
        link: item.querySelector("link")?.textContent.trim() || "",
        date: description.querySelector(".feed-description")?.textContent.trim() || "",
        lines,
      };
    });
    traffic.loadedAt = Date.now();
  } catch (err) {
    console.warn("Info trafic indisponible :", err);
    return; // on garde la dernière liste connue
  }
  renderTraffic();
}

// Numéros des lignes qui desservent les deux arrêts de trajets donnés
function tripLineIds(trips) {
  const ids = new Set();
  for (const x of trips) {
    for (const stopId of [x.a.stop, x.b.stop]) {
      const stop = state.stops.find((s) => s.id === stopId);
      if (stop) stop.lines.forEach((id) => ids.add(id));
    }
  }
  return ids;
}

function shortsOf(ids) {
  return new Set([...ids].map((id) => state.routesById[id]?.short).filter(Boolean));
}

// Lignes de l'utilisateur : celles de ses trajets et ses lignes favorites
function myLineShorts() {
  return shortsOf(new Set([...favorites.lines, ...tripLineIds(trip.list)]));
}

function alertsForShorts(shorts) {
  return traffic.alerts.filter((a) => a.lines.some((l) => shorts.has(l)));
}

// Pastille d'une ligne d'après son numéro ("21"), même si elle n'est pas dans nos données
function lineBadgeByShort(short) {
  const route = state.routes.find((r) => r.short === short);
  return route ? badgeHtml(route) : `<span class="badge" style="background:#888;color:#fff">${escapeHtml(short)}</span>`;
}

function bannerHtml(alerts, prefix = "") {
  const first = alerts[0];
  const more = alerts.length > 1 ? ` (+${alerts.length - 1})` : "";
  return `<svg class="ico"><use href="#i-alert"/></svg>
    <span>${prefix ? `<small class="banner-prefix">${prefix}</small>` : ""}<strong>${escapeHtml(first.title)}${more}</strong>Ligne${
      first.lines.length > 1 ? "s" : ""} ${escapeHtml(first.lines.join(", "))} · toucher pour les détails</span>`;
}

// Perturbations masquées par l'utilisateur sur la carte (une fois lues) : liens gardés dans le téléphone
const DISMISSED_KEY = "dismissedAlerts";

function dismissedAlerts() {
  try { return new Set(JSON.parse(localStorage.getItem(DISMISSED_KEY) || "[]")); } catch { return new Set(); }
}

function alertKey(alert) {
  return alert.link || alert.title;
}

function renderTraffic() {
  const chip = $("chip-traffic");
  const mine = alertsForShorts(myLineShorts());
  // Mes lignes touchées : bandeau orange sur la carte (tant qu'il n'est pas masqué),
  // bandeau dans Favoris et pastille sur l'onglet Favoris
  const dismissed = dismissedAlerts();
  const fresh = mine.filter((a) => !dismissed.has(alertKey(a)));
  $("map-alert").hidden = fresh.length === 0;
  if (fresh.length) $("map-alert-open").innerHTML = bannerHtml(fresh, "Sur tes lignes");
  $("fav-alert").hidden = mine.length === 0;
  if (mine.length) $("fav-alert").innerHTML = bannerHtml(mine, "Sur tes lignes");
  $("favs-dot").hidden = mine.length === 0;
  chip.hidden = traffic.alerts.length === 0;
  chip.classList.toggle("mine", mine.length > 0);
  chip.querySelector("span").textContent = traffic.alerts.length === 1 ? "1 info trafic" : `${traffic.alerts.length} infos trafic`;
  // Écran trajet : seulement les perturbations sur les lignes du trajet
  const current = activeTrip();
  const tripAlerts = current ? alertsForShorts(shortsOf(tripLineIds([current]))) : [];
  $("trip-alert").hidden = tripAlerts.length === 0;
  if (tripAlerts.length) $("trip-alert").innerHTML = bannerHtml(tripAlerts);
  renderSheetAlert();
  if ($("traffic-dialog").open) renderTrafficList();
  if (state.view === "favs") renderFavoriteLines(); // triangle sur les lignes favorites perturbées
}

// Fiche arrêt : perturbations sur les lignes qui desservent l'arrêt
function renderSheetAlert() {
  const banner = $("sheet-alert");
  const stop = state.currentStop;
  const alerts = stop ? alertsForShorts(new Set(stop.lines.map((id) => state.routesById[id]?.short))) : [];
  banner.hidden = alerts.length === 0;
  if (alerts.length) banner.innerHTML = bannerHtml(alerts);
}

function renderTrafficList() {
  const mine = myLineShorts();
  const list = $("traffic-list");
  if (traffic.alerts.length === 0) {
    list.innerHTML = `<li class="empty">Aucune perturbation signalée.</li>`;
    return;
  }
  // Les perturbations sur mes lignes d'abord
  const sorted = [...traffic.alerts].sort((a, b) =>
    Number(b.lines.some((l) => mine.has(l))) - Number(a.lines.some((l) => mine.has(l))));
  list.innerHTML = "";
  for (const alert of sorted) {
    const li = document.createElement("li");
    const isMine = alert.lines.some((l) => mine.has(l));
    li.classList.toggle("mine", isMine);
    li.innerHTML = `
      ${isMine ? `<span class="mine-tag">Tes lignes</span>` : ""}
      <div class="traffic-title">${escapeHtml(alert.title)}</div>
      <div class="traffic-meta">${escapeHtml(alert.date)} ${alert.lines.map(lineBadgeByShort).join("")}</div>
      <div class="traffic-text loading">Chargement du détail…</div>`;
    list.appendChild(li);
    loadTrafficDetail(alert).then((paragraphs) => {
      const box = li.querySelector(".traffic-text");
      box.classList.remove("loading");
      box.innerHTML = "";
      if (!paragraphs.length) {
        box.innerHTML = alert.link.startsWith("https://www.optymo.fr/") ? `<a href="${escapeHtml(alert.link)}" target="_blank" rel="noopener">Voir sur optymo.fr</a>` : "";
        return;
      }
      for (const text of paragraphs) {
        const p = document.createElement("p");
        p.textContent = text; // texte seul : rien du site n'est exécuté dans l'appli
        box.appendChild(p);
      }
    });
  }
}

// Détail d'une perturbation : paragraphes de texte de sa page (gardés en mémoire)
async function loadTrafficDetail(alert) {
  if (!alert.link || !alert.link.startsWith("https://www.optymo.fr/")) return [];
  if (traffic.details[alert.link]) return traffic.details[alert.link];
  try {
    const response = await fetch(alert.link);
    const doc = new DOMParser().parseFromString(await response.text(), "text/html");
    const content = doc.querySelector(".wysiwyg");
    const paragraphs = content ? [...content.querySelectorAll("p")]
      .map((p) => p.innerText || p.textContent)
      .map((s) => s.replace(/[ \t]+/g, " ").trim()).filter(Boolean) : [];
    traffic.details[alert.link] = paragraphs;
    return paragraphs;
  } catch {
    return [];
  }
}

function openTraffic() {
  renderTrafficList();
  $("traffic-dialog").showModal();
}

function setupTraffic() {
  $("chip-traffic").addEventListener("click", openTraffic);
  $("trip-alert").addEventListener("click", openTraffic);
  $("sheet-alert").addEventListener("click", openTraffic);
  $("fav-alert").addEventListener("click", openTraffic);
  $("map-alert-open").addEventListener("click", openTraffic);
  // Croix : masque le bandeau de la carte pour ces perturbations (il revient si une nouvelle arrive)
  $("map-alert-close").addEventListener("click", () => {
    const dismissed = dismissedAlerts();
    for (const a of alertsForShorts(myLineShorts())) dismissed.add(alertKey(a));
    // On ne garde que les perturbations encore publiées (la liste ne grossit pas indéfiniment)
    const current = new Set(traffic.alerts.map(alertKey));
    try { localStorage.setItem(DISMISSED_KEY, JSON.stringify([...dismissed].filter((k) => current.has(k)))); } catch { /* rien */ }
    renderTraffic();
  });
  $("btn-close-traffic").addEventListener("click", () => $("traffic-dialog").close());
  // Toucher le fond grisé ferme la fenêtre
  $("traffic-dialog").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  refreshTraffic();
  setInterval(() => { if (!document.hidden) refreshTraffic(); }, TRAFFIC_REFRESH);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && Date.now() - traffic.loadedAt > TRAFFIC_REFRESH) refreshTraffic();
  });
}
