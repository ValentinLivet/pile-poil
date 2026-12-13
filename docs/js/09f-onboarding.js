// Pile Poil — Prise en main : mini tuto à la première ouverture, liste « Bien démarrer » sur l'écran Trajet,
// écran d'aide, installation de l'appli et « Signaler un problème ».
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

// ---------- Installation (PWA) ----------
// Chrome (Android, ordinateur) propose l'installation via l'évènement beforeinstallprompt : on le garde
// pour afficher notre propre bouton « Installer ». Safari (iPhone) n'a pas ce mécanisme : on explique.

let installPrompt = null;

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault(); // pas de bandeau automatique : on propose l'installation au bon moment
  installPrompt = event;
  $("install-row").hidden = false;
  renderStartSteps();
  // Chrome peut donner l'autorisation quelques secondes après l'ouverture : on affiche alors le bouton du tuto
  if (!$("tuto").hidden) renderTuto(0);
});
window.addEventListener("appinstalled", () => {
  writeStorage("installed", true);
  installPrompt = null;
  $("install-row").hidden = true;
  renderStartSteps();
});

function isInstalled() {
  return window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true
    || readStorage("installed", false) === true;
}

function platform() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "desktop";
}

function installSteps() {
  if (isInstalled()) return "L'appli est déjà installée sur cet appareil.";
  if (platform() === "ios") {
    return "Dans <b>Safari</b> : touche le bouton <b>Partager</b> (le carré avec une flèche vers le haut), puis "
      + "<b>Sur l'écran d'accueil</b>. Fais-le <b>avant</b> de créer tes trajets : sur iPhone, ce que tu fais dans "
      + "Safari ne suit pas dans l'appli installée. Les alertes ne marchent aussi qu'avec l'appli installée.";
  }
  if (platform() === "android") {
    return "Dans <b>Chrome</b> : touche <b>⋮</b> en haut à droite, puis <b>Ajouter à l'écran d'accueil</b> "
      + "(ou <b>Installer l'application</b>).";
  }
  return "Dans Chrome ou Edge : icône d'installation à droite de la barre d'adresse.";
}

async function installApp() {
  if (installPrompt) {
    installPrompt.prompt();
    const choice = await installPrompt.userChoice.catch(() => null);
    if (choice && choice.outcome === "accepted") writeStorage("installed", true);
    installPrompt = null;
    $("install-row").hidden = true;
    renderStartSteps();
    return;
  }
  showHelp("help-install");
}

// ---------- Mini tuto ----------

const TUTO = [
  { icon: "i-bus", title: "Les bus de Belfort, en direct",
    text: "Vois où sont les bus sur la carte, les prochains passages à chaque arrêt et les itinéraires, avec les retards en temps réel." },
  { icon: "i-walk", title: "Pars pile à l'heure",
    text: "Crée ton trajet de tous les jours (par exemple Maison ⇄ Travail) : l'appli te donne l'heure limite pour partir de chez toi, marche jusqu'à l'arrêt comprise." },
  { icon: "i-bell", title: "Prévenu au bon moment",
    text: "Ajoute ton emploi du temps, ou importe-le depuis ton agenda : une notification te dit quand partir, même appli fermée, en tenant compte des retards." },
  { icon: "i-download", title: "Installe-la sur ton téléphone", install: true,
    text: "Elle s'ouvre alors comme une vraie appli, en plein écran, et peut t'envoyer des alertes." },
];

// Le carrousel sert au tuto de bienvenue et au guide d'import .ics : seules les pages (slides), le texte du
// dernier bouton et l'action de fin changent.
const tuto = { index: 0, slides: TUTO, lastLabel: "C'est parti", onClose: null };

// Petite maquette d'écran en HTML/CSS (pas de capture : aucune donnée personnelle, rien qui imite Outlook ou Google).
// rows : [texte, type] avec type "", "title", "field" ou "btn" ; target = index de la ligne à toucher (entourée).
function mock(rows, target = -1) {
  const lines = rows.map(([text, type], i) =>
    `<div class="mock-row ${type || ""}${i === target ? " target" : ""}">${escapeHtml(text)}${i === target ? '<span class="mock-tap"></span>' : ""}</div>`);
  return `<div class="mock" aria-hidden="true">${lines.join("")}</div>`;
}

const ICS_TUTO = [
  { mock: mock([["Sur ordinateur, c'est plus simple", "title"], ["Réglages de l'agenda", ""], ["Publier un calendrier", ""]], 2),
    title: "Le plus simple : sur un ordinateur",
    text: "Le lien se crée dans les réglages de ton agenda (Outlook, Google, ENT). Dans l'appli de l'agenda sur téléphone, ces réglages ne s'ouvrent pas : ouvre plutôt la page dans Chrome en cochant « Version pour ordinateur » dans son menu ⋮, ou fais-le sur un ordinateur." },
  { mock: mock([["Paramètres", "title"], ["Calendrier", ""], ["Calendriers partagés", ""]], 2),
    title: "Outlook : ouvre les paramètres",
    text: "Touche le lien ci-dessous et connecte-toi si besoin. Tu risques d'arriver sur ta boîte mail et pas directement dans les paramètres : dans ce cas, touche la roue dentée ⚙ en haut à droite, puis Calendrier › Calendriers partagés.",
    links: [{ label: "Compte perso (Outlook.com, Hotmail)", url: "https://outlook.live.com/mail/options/calendar/SharedCalendars" },
            { label: "Compte école ou travail (Microsoft 365)", url: "https://outlook.cloud.microsoft/mail/options/calendar/SharedCalendars" }] },
  { mock: mock([["Publier un calendrier", "title"], ["Sélectionner un calendrier", "field"], ["Sélectionner les autorisations", "field"], ["Publier", "btn"]], 2),
    title: "Choisis ton calendrier et publie",
    text: "Descends jusqu'à « Publier un calendrier ». Dans la première liste, choisis ton calendrier (par exemple « Cours »). Dans la seconde, choisis « Peut afficher les titres et les lieux », puis touche Publier." },
  { mock: mock([["Calendrier publié", "title"], ["HTML : https://…/calendar.html", ""], ["ICS : https://…/calendar.ics", "field"], ["Copier le lien", "btn"]], 2),
    title: "Copie le lien « ICS »",
    text: "Deux liens apparaissent : « HTML » (une page web, inutile ici) et « ICS ». Copie le lien ICS : appui dessus puis « Copier le lien ». Envoie-le ensuite sur ton téléphone (message à toi-même, e-mail)." },
  { mock: mock([["Google Agenda ou ENT", "title"], ["Google : Paramètres › ton agenda", ""], ["Adresse secrète au format iCal", "field"], ["ENT : Exporter, S'abonner, .ics", ""]], 2),
    title: "Google Agenda ou ENT",
    text: "Google Agenda (sur ordinateur) : roue dentée › Paramètres › ton calendrier › « Intégrer l'agenda », puis copie l'« adresse secrète au format iCal ». Sur l'ENT de l'école, cherche « Exporter », « S'abonner », « iCal » ou « .ics »." },
  { mock: mock([["Importer un emploi du temps", "title"], ["https://…  (colle le lien ici)", "field"], ["Importer", "btn"]], 1),
    title: "Colle le lien dans l'appli",
    text: "Reviens dans la fenêtre d'import : appuie dans le champ, colle le lien, puis touche Importer. Choisis ensuite le trajet et le lieu des cours, une couleur, et enregistre. L'emploi du temps se mettra à jour tout seul." },
];

// Ouvre le guide d'import .ics ; à sa fermeture, on revient à la fenêtre d'import
function openIcsGuide() {
  tuto.slides = ICS_TUTO;
  tuto.lastLabel = "Compris";
  tuto.onClose = () => openIcsImporter(null, true);
  tuto.index = 0;
  renderTuto(0);
  $("tuto").hidden = false;
}

// Les pages sont posées côte à côte dans une « piste » qui glisse : en tirant avec le doigt, on voit la page voisine arriver.
function tutoPanel(slide) {
  // Maquette et liens : du HTML écrit ici dans le code, jamais saisi par l'utilisateur
  const links = (slide.links || []).map((l) =>
    `<a class="settings-btn tuto-link" href="${l.url}" target="_blank" rel="noopener noreferrer">${escapeHtml(l.label)}</a>`).join("");
  return `<div class="tuto-panel">`
    + (slide.icon ? `<div class="tuto-icon"><svg class="ico"><use href="#${slide.icon}"/></svg></div>` : "")
    + (slide.mock ? `<div class="tuto-mock">${slide.mock}</div>` : "")
    + `<h2>${escapeHtml(slide.title)}</h2>`
    + `<p>${escapeHtml(slide.text)}${slide.install ? `<span class="tuto-install">${installSteps()}</span>` : ""}</p>`
    + (links ? `<div class="tuto-links">${links}</div>` : "")
    + (slide.install && installPrompt && !isInstalled() ? `<button class="settings-btn tuto-install-btn">Installer l'appli</button>` : "")
    + `</div>`;
}

// Place la piste sur la page courante ; dragPx = décalage du doigt en cours (0 sinon)
function placeTutoTrack(dragPx = 0, animate = true) {
  const track = $("tuto-track");
  track.style.transition = animate ? "transform .3s ease-out" : "none";
  track.style.transform = `translateX(calc(${-tuto.index * 100}% + ${dragPx}px))`;
}

// rebuild : reconstruit les pages (ouverture, ou installation devenue possible) ; sinon on ne fait que glisser
function renderTuto(direction = 1, rebuild = true) {
  const slides = tuto.slides;
  const last = tuto.index === slides.length - 1;
  if (direction === 0 || rebuild) $("tuto-track").innerHTML = slides.map(tutoPanel).join("");
  $("tuto-dots").innerHTML = slides.map((_, i) => `<span class="${i === tuto.index ? "on" : ""}"></span>`).join("");
  $("tuto-next").textContent = last ? tuto.lastLabel : "Suivant";
  $("tuto-skip").hidden = last;
  $("tuto-prev").hidden = tuto.index === 0;
  placeTutoTrack(0, !!direction && !rebuild);
}

// Page suivante (ou fin du tuto) / page précédente : boutons et glissement du doigt
function tutoGo(step) {
  const next = tuto.index + step;
  if (next < 0) return;
  if (next >= tuto.slides.length) { closeTuto(); return; }
  tuto.index = next;
  renderTuto(step, false);
}

function setupTutoSwipe() {
  const card = $("tuto").querySelector(".tuto-card");
  let start = null; // { x, y, locked : null | "h" | "v" }
  const dragOffset = (dx) => {
    // Aux deux bouts du tuto, la page résiste (on ne peut pas aller plus loin)
    const blocked = (dx > 0 && tuto.index === 0) || (dx < 0 && tuto.index === tuto.slides.length - 1);
    return blocked ? dx / 4 : dx;
  };
  card.addEventListener("touchstart", (e) => {
    const t = e.touches[0];
    start = { x: t.clientX, y: t.clientY, locked: null };
  }, { passive: true });
  card.addEventListener("touchmove", (e) => {
    if (!start) return;
    const t = e.touches[0];
    const dx = t.clientX - start.x, dy = t.clientY - start.y;
    // On décide du sens au premier mouvement : horizontal = on tire la page, vertical = on laisse le défilement
    if (!start.locked && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) start.locked = Math.abs(dx) > Math.abs(dy) * 1.2 ? "h" : "v";
    if (start.locked === "h") placeTutoTrack(dragOffset(dx), false);
  }, { passive: true });
  const end = (e) => {
    if (!start) return;
    const s = start;
    start = null;
    if (s.locked !== "h") return;
    const dx = e.changedTouches[0].clientX - s.x;
    // Page changée si on a tiré assez loin (50 px, ou un quart de la largeur) ; sinon elle revient en place.
    // Sur la dernière page, tirer ne ferme pas le tuto (il faut toucher le bouton final)
    const far = Math.abs(dx) >= Math.min(50, card.clientWidth / 4);
    if (far && dx < 0 && tuto.index < tuto.slides.length - 1) tutoGo(1);
    else if (far && dx > 0 && tuto.index > 0) tutoGo(-1);
    else placeTutoTrack(0, true);
  };
  card.addEventListener("touchend", end);
  card.addEventListener("touchcancel", end);
}

function openTuto() {
  tuto.slides = TUTO;
  tuto.lastLabel = "C'est parti";
  tuto.onClose = null;
  tuto.index = 0;
  renderTuto();
  $("tuto").hidden = false;
}

function closeTuto() {
  $("tuto").hidden = true;
  if (tuto.onClose) { const done = tuto.onClose; tuto.onClose = null; done(); return; }
  writeStorage("onboarded", true);
  showView("trip"); // la liste « Bien démarrer » y attend l'utilisateur
}

// ---------- Liste « Bien démarrer » (écran Trajet) ----------

function startSteps() {
  return [
    { done: trip.list.length > 0, title: "Crée ton trajet", text: "Par exemple Maison ⇄ Travail, avec tes temps de marche",
      action: () => openTripEditor(null) },
    { done: schedule.list.length > 0 || ics.sources.length > 0, title: "Ajoute ton emploi du temps",
      text: "Saisis tes horaires ou importe ton agenda (.ics)", action: () => showView("schedule") },
    { done: alerts.settings.on, title: "Active les alertes", text: "Une notification quand il faut partir",
      action: () => { showView("schedule"); setTimeout(() => $("set-alerts").scrollIntoView({ behavior: "smooth", block: "center" }), 100); } },
    { done: isInstalled(), title: "Installe l'appli", text: "Sur l'écran d'accueil de ton téléphone", action: installApp },
  ];
}

function renderStartSteps() {
  const box = $("start-steps");
  if (!box) return;
  const steps = startSteps();
  const left = steps.filter((s) => !s.done).length;
  box.hidden = left === 0 || readStorage("startHidden", false) === true;
  if (box.hidden) return;
  const list = $("start-list");
  list.innerHTML = "";
  steps.forEach((s, i) => {
    const li = document.createElement("li");
    li.className = s.done ? "done" : "";
    li.innerHTML = `<span class="step-num">${s.done ? `<svg class="ico"><use href="#i-check"/></svg>` : i + 1}</span>
      <span class="step-text"><b>${s.title}</b><small>${s.text}</small></span>
      ${s.done ? "" : `<svg class="ico step-go"><use href="#i-chevron-right"/></svg>`}`;
    if (!s.done) makeClickable(li, s.action);
    list.appendChild(li);
  });
  $("start-count").textContent = `${steps.length - left} sur ${steps.length}`;
}

// ---------- Aide ----------

function showHelp(sectionId = null) {
  showView("help");
  if (sectionId) {
    const d = $(sectionId);
    d.open = true;
    setTimeout(() => d.scrollIntoView({ behavior: "smooth", block: "start" }), 100);
  }
}

function renderHelp() {
  $("help-install-steps").innerHTML = installSteps();
  $("btn-help-install").hidden = !installPrompt || isInstalled();
}

// ---------- Signaler un problème ----------

function openFeedback() {
  $("feedback-text").value = "";
  $("feedback-contact").value = "";
  $("feedback-error").textContent = "";
  $("feedback-form").hidden = false;
  $("feedback-done").hidden = true;
  $("btn-send-feedback").hidden = false;
  $("feedback-dialog").showModal();
}

async function sendFeedback() {
  const message = $("feedback-text").value.trim();
  if (message.length < 5) { $("feedback-error").textContent = "Écris quelques mots sur le problème ou ton idée."; return; }
  const version = (document.querySelector('script[src*="10-main.js"]')?.getAttribute("src") || "").split("v=")[1] || "?";
  const info = `v${version} · ${platform()}${isInstalled() ? " installée" : ""} · ${window.innerWidth}×${window.innerHeight} · `
    + `${navigator.userAgent}`.slice(0, 300);
  const button = $("btn-send-feedback");
  button.disabled = true;
  try {
    const response = await fetch(`${ALERTS_API}/feedback`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, contact: $("feedback-contact").value.trim(), info }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error === "too-many" ? "Trop de messages : réessaie dans une heure." : "Envoi impossible pour l'instant.");
    $("feedback-form").hidden = true;
    $("feedback-done").hidden = false;
    button.hidden = true;
  } catch (err) {
    $("feedback-error").textContent = err.message.startsWith("Trop") ? err.message : "Envoi impossible : vérifie ta connexion et réessaie.";
  }
  button.disabled = false;
}

// ---------- Mise en place ----------

function setupOnboarding() {
  $("tuto-next").addEventListener("click", () => tutoGo(1));
  $("tuto-prev").addEventListener("click", () => tutoGo(-1));
  setupTutoSwipe();
  $("tuto-skip").addEventListener("click", closeTuto);
  $("btn-ics-help").addEventListener("click", () => { $("ics-editor").close(); openIcsGuide(); });
  $("tuto-track").addEventListener("click", (e) => { if (e.target.closest(".tuto-install-btn")) installApp(); });
  $("btn-start-hide").addEventListener("click", () => { writeStorage("startHidden", true); renderStartSteps(); });
  $("btn-help").addEventListener("click", () => showHelp());
  $("btn-help-back").addEventListener("click", () => showView("settings"));
  $("btn-tuto-again").addEventListener("click", openTuto);
  $("btn-help-install").addEventListener("click", installApp);
  for (const id of ["btn-feedback", "btn-help-feedback"]) $(id).addEventListener("click", openFeedback);
  $("btn-send-feedback").addEventListener("click", sendFeedback);
  $("btn-cancel-feedback").addEventListener("click", () => $("feedback-dialog").close());
  // Première ouverture (aucun trajet, tuto jamais vu) : le tuto s'affiche
  if (!readStorage("onboarded", false) && !trip.list.length) openTuto();
}
